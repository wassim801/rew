import { ThinkingLevel, Type } from '@google/genai';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  CameraFocusKeyframe,
  CameraShotMotion,
  HighlightRecord,
  ProjectSourceVideo,
  RemixSegment,
  TranscriptSegment,
  VideoMetadata,
} from '../../types/studio';
import { PROJECTS_DIR, resolveSafePath } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';

const execFileAsync = promisify(execFile);

const VALID_MOTIONS: CameraShotMotion[] = [
  'snap-zoom-in',
  'smooth-zoom-in',
  'zoom-out-reveal',
  'rack-pan',
  'hold-punch',
];

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function normalizeMotion(raw: unknown, idx: number, prevZoom: number, nextZoom: number): CameraShotMotion {
  const s = String(raw || '').trim() as CameraShotMotion;
  if (VALID_MOTIONS.includes(s)) return s;
  if (idx === 0) return 'snap-zoom-in';
  if (nextZoom < prevZoom - 0.08) return 'zoom-out-reveal';
  if (nextZoom > prevZoom + 0.08) return 'smooth-zoom-in';
  return idx % 2 === 1 ? 'rack-pan' : 'hold-punch';
}

export function normalizeCameraKeyframes(
  rawList: Array<Partial<CameraFocusKeyframe>> | undefined,
  clipDuration: number
): CameraFocusKeyframe[] {
  const safeDur = Math.max(1.2, clipDuration);
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return buildFallbackDynamicKeyframes(safeDur);
  }

  const cleaned: CameraFocusKeyframe[] = [];
  const sorted = [...rawList]
    .map((k) => ({
      timeOffset: clampNum(Number(k.timeOffset ?? 0), 0, Math.max(0, safeDur - 0.35)),
      duration: k.duration ? clampNum(Number(k.duration), 0.25, 2.5) : undefined,
      focusX: clampNum(Number(k.focusX ?? 0.5), 0.05, 0.95),
      focusY: clampNum(Number(k.focusY ?? 0.5), 0.06, 0.94),
      zoom: clampNum(Number(k.zoom ?? 1.18), 1.0, 5.5),
      motion: k.motion,
      targetLabel: String(k.targetLabel || '').trim() || 'Main subject',
      secondaryFocusX: k.secondaryFocusX,
      secondaryFocusY: k.secondaryFocusY,
      secondaryZoom: k.secondaryZoom,
      secondaryLabel: k.secondaryLabel,
    }))
    .sort((a, b) => a.timeOffset - b.timeOffset);

  for (const item of sorted) {
    if (cleaned.length === 0) {
      item.timeOffset = 0;
    } else {
      const prev = cleaned[cleaned.length - 1];
      if (item.timeOffset - prev.timeOffset < 0.65) {
        continue;
      }
    }

    // Ensure off-center item targets actually have enough zoom overscan to shift cleanly even on 9:16
    const offCenter =
      Math.abs(item.focusX - 0.5) > 0.11 || Math.abs(item.focusY - 0.5) > 0.11;
    let zoom = item.zoom;
    if (offCenter && zoom < 1.24) {
      zoom = 1.28;
    }

    const prevZ = cleaned.length > 0 ? cleaned[cleaned.length - 1].zoom : 1.04;
    const motion = normalizeMotion(item.motion, cleaned.length, prevZ, zoom);
    const primX = Number(zoom <= 1.05 ? 0.5 : item.focusX.toFixed(2));
    const primY = Number(zoom <= 1.05 ? 0.5 : item.focusY.toFixed(2));

    const hasSec =
      typeof kSrcVal(rawList, item.timeOffset, 'secondaryFocusX') === 'number' ||
      typeof (item as CameraFocusKeyframe).secondaryFocusX === 'number';
    const rawSecX = (item as Partial<CameraFocusKeyframe>).secondaryFocusX;
    const rawSecY = (item as Partial<CameraFocusKeyframe>).secondaryFocusY;
    const rawSecZ = (item as Partial<CameraFocusKeyframe>).secondaryZoom;
    const rawSecL = (item as Partial<CameraFocusKeyframe>).secondaryLabel;

    const isFacecamLock = zoom >= 1.85;
    const secX =
      typeof rawSecX === 'number' && Number.isFinite(rawSecX)
        ? Number(clampNum(rawSecX, 0.05, 0.95).toFixed(2))
        : isFacecamLock
        ? 0.5
        : primX < 0.45
        ? 0.74
        : primX > 0.55
        ? 0.26
        : 0.52;
    const secY =
      typeof rawSecY === 'number' && Number.isFinite(rawSecY)
        ? Number(clampNum(rawSecY, 0.06, 0.94).toFixed(2))
        : isFacecamLock
        ? 0.52
        : primY < 0.45
        ? 0.64
        : 0.46;
    const secZoom =
      typeof rawSecZ === 'number' && Number.isFinite(rawSecZ)
        ? Number(clampNum(rawSecZ, 1.0, 3.8).toFixed(2))
        : isFacecamLock
        ? 1.06
        : 1.44;
    const secLabel =
      typeof rawSecL === 'string' && rawSecL.trim()
        ? rawSecL.trim().slice(0, 48)
        : isFacecamLock
        ? 'Gameplay action'
        : hasSec
        ? 'Secondary subject'
        : 'Detail / Reaction';

    cleaned.push({
      timeOffset: Number(item.timeOffset.toFixed(2)),
      ...(item.duration ? { duration: Number(item.duration.toFixed(2)) } : {}),
      focusX: primX,
      focusY: primY,
      zoom: Number(zoom.toFixed(2)),
      motion,
      targetLabel: item.targetLabel.slice(0, 48),
      secondaryFocusX: secX,
      secondaryFocusY: secY,
      secondaryZoom: secZoom,
      secondaryLabel: secLabel,
    });

    if (cleaned.length >= 8) break;
  }

  if (cleaned.length === 0) {
    return buildFallbackDynamicKeyframes(safeDur);
  }

  // Ensure perceptible dynamic zoom contrast rather than flat zooms (without breaking corner facecam locks)
  const minZ = Math.min(...cleaned.map((k) => k.zoom));
  const maxZ = Math.max(...cleaned.map((k) => k.zoom));
  if (cleaned.length >= 2 && maxZ - minZ < 0.14) {
    const isTightCamLock = minZ >= 1.85;
    cleaned.forEach((kf, i) => {
      if (isTightCamLock) {
        kf.zoom = i % 2 === 1 ? Number(Math.min(5.45, kf.zoom + 0.22).toFixed(2)) : kf.zoom;
        kf.motion = i === 0 ? 'snap-zoom-in' : i % 2 === 1 ? 'smooth-zoom-in' : 'zoom-out-reveal';
      } else if (i === 0) {
        kf.zoom = 1.28;
        kf.motion = 'snap-zoom-in';
      } else if (i % 2 === 1) {
        kf.zoom = 1.4;
      } else {
        kf.zoom = 1.06;
        kf.focusX = 0.5;
        kf.focusY = 0.5;
        kf.motion = 'zoom-out-reveal';
      }
    });
  }

  return cleaned;
}

function kSrcVal(
  list: Array<Partial<CameraFocusKeyframe>>,
  _t: number,
  field: keyof CameraFocusKeyframe
): unknown {
  return list[0]?.[field];
}

export function buildGamingSplitKeyframes(
  clipDuration: number,
  seed = 0,
  hint?: { focusX: number; focusY: number; zoom: number }
): CameraFocusKeyframe[] {
  const dur = Math.max(1.5, clipDuration);
  const camX = hint ? clampNum(hint.focusX, 0.05, 0.95) : 0.11;
  const camY = hint ? clampNum(hint.focusY, 0.06, 0.94) : 0.12;
  const isCornerHint =
    hint &&
    (hint.focusX < 0.24 || hint.focusX > 0.76) &&
    (hint.focusY < 0.26 || hint.focusY > 0.74);
  const minZoom = isCornerHint ? 4.25 : 3.2;
  const baseZoom = hint ? clampNum(hint.zoom, minZoom, 5.4) : 4.55;
  const count = Math.min(6, Math.max(3, Math.round(dur / 3.4)));
  const out: CameraFocusKeyframe[] = [];
  for (let i = 0; i < count; i++) {
    const t = i === 0 ? 0 : Number(((i / count) * dur).toFixed(2));
    const camZoom =
      i === 0
        ? baseZoom
        : i % 2 === 1
        ? Number(Math.min(5.45, baseZoom + 0.26).toFixed(2))
        : Number(Math.max(minZoom, baseZoom - 0.05).toFixed(2));
    const gameZoom = i % 2 === 1 ? 1.14 : 1.04;
    out.push({
      timeOffset: t,
      focusX: camX,
      focusY: camY,
      zoom: camZoom,
      motion: i === 0 ? 'snap-zoom-in' : i % 2 === 1 ? 'smooth-zoom-in' : 'zoom-out-reveal',
      targetLabel: i % 2 === 1 ? 'Streamer reaction cam' : 'Streamer facecam',
      secondaryFocusX: 0.5,
      secondaryFocusY: 0.54,
      secondaryZoom: gameZoom,
      secondaryLabel: i % 2 === 1 ? 'Gameplay action focus' : 'Wide gameplay view',
    });
  }
  return out;
}

export function buildFallbackDynamicKeyframes(
  clipDuration: number,
  seed = 0
): CameraFocusKeyframe[] {
  const dur = Math.max(1.5, clipDuration);
  if (dur < 3.6) {
    return [
      {
        timeOffset: 0,
        focusX: 0.5,
        focusY: 0.42,
        zoom: 1.24,
        motion: 'snap-zoom-in',
        targetLabel: 'Opening subject',
        secondaryFocusX: 0.68,
        secondaryFocusY: 0.62,
        secondaryZoom: 1.46,
        secondaryLabel: 'Product / Detail',
      },
      {
        timeOffset: Number((dur * 0.52).toFixed(2)),
        focusX: seed % 2 === 0 ? 0.38 : 0.62,
        focusY: 0.52,
        zoom: 1.38,
        motion: 'rack-pan',
        targetLabel: 'Detail focus',
        secondaryFocusX: seed % 2 === 0 ? 0.7 : 0.3,
        secondaryFocusY: 0.44,
        secondaryZoom: 1.42,
        secondaryLabel: 'Reaction',
      },
    ];
  }

  const count = Math.min(6, Math.max(3, Math.round(dur / 3.2)));
  const targets = [
    { x: 0.5, y: 0.4, z: 1.28, m: 'snap-zoom-in' as const, label: 'Hook subject', sx: 0.68, sy: 0.62, sz: 1.46, sl: 'Item / Product' },
    { x: 0.34, y: 0.56, z: 1.38, m: 'rack-pan' as const, label: 'Left subject / item', sx: 0.72, sy: 0.44, sz: 1.42, sl: 'Co-host reaction' },
    { x: 0.5, y: 0.5, z: 1.06, m: 'zoom-out-reveal' as const, label: 'Wide reaction', sx: 0.5, sy: 0.66, sz: 1.48, sl: 'Detail close-up' },
    { x: 0.66, y: 0.54, z: 1.42, m: 'smooth-zoom-in' as const, label: 'Right detail / object', sx: 0.32, sy: 0.42, sz: 1.36, sl: 'Speaker face' },
    { x: 0.48, y: 0.42, z: 1.24, m: 'rack-pan' as const, label: 'Speaker reaction', sx: 0.64, sy: 0.64, sz: 1.48, sl: 'Hero detail' },
    { x: 0.5, y: 0.5, z: 1.04, m: 'zoom-out-reveal' as const, label: 'Closing reveal', sx: 0.5, sy: 0.62, sz: 1.4, sl: 'Closing item' },
  ];

  const keyframes: CameraFocusKeyframe[] = [];
  for (let i = 0; i < count; i++) {
    const t = i === 0 ? 0 : Number(((i / count) * dur).toFixed(2));
    const preset = targets[(i + seed) % targets.length];
    keyframes.push({
      timeOffset: t,
      focusX: preset.x,
      focusY: preset.y,
      zoom: preset.z,
      motion: i === 0 ? 'snap-zoom-in' : preset.m,
      targetLabel: preset.label,
      secondaryFocusX: preset.sx,
      secondaryFocusY: preset.sy,
      secondaryZoom: preset.sz,
      secondaryLabel: preset.sl,
    });
  }
  return keyframes;
}

export async function sampleFrameAsBase64(
  videoPath: string,
  timestampSec: number,
  outPath: string
): Promise<string | null> {
  const ssVal = String(Math.max(0, Number(timestampSec.toFixed(2))));
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-nostats',
        '-loglevel',
        'error',
        '-ss',
        ssVal,
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-vf',
        'scale=426:-2',
        '-q:v',
        '5',
        outPath,
      ],
      { maxBuffer: 4 * 1024 * 1024 }
    );
    if (fs.existsSync(outPath) && fs.statSync(outPath).size >= 200) {
      return fs.readFileSync(outPath).toString('base64');
    }
  } catch {
    // Retry below with accurate post-input seek for mpegts / sparse-keyframe streams
  }

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-nostats',
        '-loglevel',
        'error',
        '-err_detect',
        'ignore_err',
        '-i',
        videoPath,
        '-ss',
        ssVal,
        '-frames:v',
        '1',
        '-vf',
        'scale=426:-2',
        '-q:v',
        '5',
        outPath,
      ],
      { maxBuffer: 6 * 1024 * 1024 }
    );
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 200) {
      return null;
    }
    return fs.readFileSync(outPath).toString('base64');
  } catch {
    return null;
  }
}

export async function analyzeClipCameraChoreography(params: {
  projectId: string;
  highlight: HighlightRecord;
  sourcePath?: string | null;
  sources?: ProjectSourceVideo[];
  metadata?: VideoMetadata | null;
  transcript: TranscriptSegment[];
  brief?: string;
  recoveryRounds?: number;
}): Promise<{
  focusKeyframes: CameraFocusKeyframe[];
  segmentKeyframes?: Record<number, CameraFocusKeyframe[]>;
  recommendedCropMode?: 'ai-dynamic-focus' | 'split-screen' | 'pip-focus';
}> {
  const {
    projectId,
    highlight,
    sourcePath,
    sources,
    transcript,
    brief,
    recoveryRounds = 3,
  } = params;

  const isRemix = Boolean(
    highlight.editSegments &&
      highlight.editSegments.length > 0 &&
      sources &&
      sources.length > 0
  );

  const rendersDir = resolveSafePath(PROJECTS_DIR, projectId, 'renders');
  fs.mkdirSync(rendersDir, { recursive: true });
  const tmpDir = path.join(rendersDir, `cam_dir_${highlight.id}_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const ai = getGeminiClient();

  try {
    if (isRemix && highlight.editSegments && sources) {
      const segments = highlight.editSegments;
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];
      let totalFrames = 0;

      const segmentDescs: string[] = [];

      for (let sIdx = 0; sIdx < segments.length; sIdx++) {
        const seg = segments[sIdx];
        const src = sources[seg.sourceIndex] ?? sources[0];
        const segDur = Math.max(1.2, seg.endTime - seg.startTime);
        const sampleCount = segDur >= 4.2 ? 3 : 2;
        const srcTranscript = (src?.transcript ?? [])
          .filter((t) => t.end > seg.startTime && t.start < seg.endTime)
          .map((t) => `[+${Math.max(0, t.start - seg.startTime).toFixed(1)}s] ${t.speaker}: ${t.text}`)
          .join(' | ');

        segmentDescs.push(
          `Segment #${sIdx} (role="${seg.role}", duration=${segDur.toFixed(
            2
          )}s, source="${seg.sourceFilename}")${
            seg.visualNote ? ` Note: ${seg.visualNote}` : ''
          }${srcTranscript ? ` | Speech: ${srcTranscript}` : ''}`
        );

        if (src?.sourcePath && fs.existsSync(src.sourcePath)) {
          for (let fIdx = 0; fIdx < sampleCount; fIdx++) {
            const frac = sampleCount === 2 ? (fIdx === 0 ? 0.22 : 0.72) : (fIdx + 0.4) / sampleCount;
            const localSec = Number((segDur * frac).toFixed(2));
            const absSec = Number((seg.startTime + localSec).toFixed(2));
            const outPath = path.join(tmpDir, `seg_${sIdx}_f_${fIdx}.jpg`);
            const b64 = await sampleFrameAsBase64(src.sourcePath, absSec, outPath);
            if (b64) {
              totalFrames++;
              parts.push({
                text: `Segment #${sIdx} Frame at local offset +${localSec.toFixed(2)}s (out of ${segDur.toFixed(2)}s):`,
              });
              parts.push({
                inlineData: { mimeType: 'image/jpeg', data: b64 },
              });
            }
          }
        }
      }

      if (totalFrames === 0) {
        const segmentKeyframes: Record<number, CameraFocusKeyframe[]> = {};
        const flattened: CameraFocusKeyframe[] = [];
        let cursor = 0;
        segments.forEach((seg, idx) => {
          const segDur = Math.max(1.2, seg.endTime - seg.startTime);
          const kfs = buildFallbackDynamicKeyframes(segDur, idx);
          segmentKeyframes[idx] = kfs;
          for (const kf of kfs) {
            flattened.push({
              ...kf,
              timeOffset: Number((cursor + kf.timeOffset).toFixed(2)),
            });
          }
          cursor += segDur;
        });
        return { focusKeyframes: flattened, segmentKeyframes };
      }

      const isGamingOrSplit =
        highlight.editingProfile === 'Gaming' ||
        highlight.categoryId === 'gaming' ||
        highlight.cropMode === 'split-screen' ||
        /\b(facecam|webcam|streamer|gameplay|twitch|kick|gaming|split[\s-]?screen)\b/i.test(
          `${brief || ''} ${highlight.title} ${highlight.description}`
        );
      const briefLine = brief?.trim() ? `\nUser Brief / Consigne:\n${brief.trim().slice(0, 1200)}\n` : '';
      parts.push({
        text: `You are an elite Short-Form AI Cinematographer & Dynamic Reframing Director.
Analyze the timestamped frames for each remix cut segment of "${highlight.title}" (${highlight.editingProfile} profile).
${briefLine}
Coordinate convention on EVERY frame image:
- focusX: 0.00 = far left edge, 0.50 = horizontal center, 1.00 = far right edge.
- focusY: 0.00 = top edge, 0.50 = vertical middle, 1.00 = bottom edge.
- zoom: 1.00 = full wide framing, 1.25–1.55 = standard close-up, 4.20–5.20 = tight crop onto a small corner streamer facecam overlay box!

${
  isGamingOrSplit
    ? `STREAMER FACECAM + GAMEPLAY SPLIT-SCREEN DETECTION (CRITICAL PRIORITY):
Check EVERY frame for a streamer facecam box (usually a small webcam rectangle in top-left, bottom-left, top-right, or bottom-right corner) overlaid on gameplay:
- If a streamer facecam + gameplay appear in the frame:
  * Set recommendedCropMode = "split-screen"!
  * TOP PANEL = STREAMER FACECAM: Set focusX, focusY to the EXACT center of the streamer's face inside the webcam box (e.g., top-left ~0.09-0.14, 0.10-0.18; bottom-left ~0.09-0.14, 0.80-0.90; top-right ~0.86-0.91, 0.10-0.18; bottom-right ~0.86-0.91, 0.80-0.90), and set zoom tightly between 4.20 and 5.20 so ONLY the facecam fills the 1080x780 top panel cleanly with ZERO surrounding gameplay HUD borders leaking in! Pulse zoom +0.20 on peak shock/laugh beats.
  * BOTTOM PANEL = GAMEPLAY: Set secondaryFocusX, secondaryFocusY onto the main gameplay action/crosshair (usually ~0.48-0.54, ~0.48-0.56) and set secondaryZoom between 1.02 and 1.15 so gameplay stays wide, crisp, and legible!
  * Label targetLabel = "Streamer facecam" and secondaryLabel = "Gameplay action".\n`
    : ''
}YOUR MISSION:
Inside EACH segment, direct 2 to 3 camera keyframes (timeOffset relative to 0.0s..segmentDuration) that create genuinely exciting, pro-grade motion:
- Track real subjects and items visible in the frames! Vary zoom levels clearly between beats.
- Choose accurate motion from: "snap-zoom-in", "smooth-zoom-in", "zoom-out-reveal", "rack-pan", "hold-punch".
- Give each keyframe a short concrete targetLabel describing what you see in that part of the frame.
- ALSO provide secondaryFocusX, secondaryFocusY, secondaryZoom, and secondaryLabel whenever two elements exist (facecam + gameplay, speaker + product, or co-host reaction) so Split-Screen or Picture-in-Picture mode can frame both cleanly!
- Set recommendedCropMode to "split-screen" (streamer facecam top + gameplay bottom, or 2 equal co-stars), "pip-focus" (speaker + close-up inset), or "ai-dynamic-focus" (dynamic full-screen zoom + rack-pans).

Segments:
${segmentDescs.join('\n')}`,
      });

      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  recommendedCropMode: { type: Type.STRING },
                  segmentPlans: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        segmentIndex: { type: Type.INTEGER },
                        keyframes: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              timeOffset: { type: Type.NUMBER },
                              focusX: { type: Type.NUMBER },
                              focusY: { type: Type.NUMBER },
                              zoom: { type: Type.NUMBER },
                              motion: { type: Type.STRING },
                              targetLabel: { type: Type.STRING },
                              secondaryFocusX: { type: Type.NUMBER },
                              secondaryFocusY: { type: Type.NUMBER },
                              secondaryZoom: { type: Type.NUMBER },
                              secondaryLabel: { type: Type.STRING },
                            },
                            required: ['timeOffset', 'focusX', 'focusY', 'zoom', 'motion', 'targetLabel'],
                          },
                        },
                      },
                      required: ['segmentIndex', 'keyframes'],
                    },
                  },
                },
                required: ['segmentPlans'],
              },
            },
          }),
        'ai-camera-director-remix',
        { recoveryRounds, roundDelayMs: 2500 }
      );

      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        recommendedCropMode?: string;
        segmentPlans?: Array<{
          segmentIndex: number;
          keyframes?: Array<Partial<CameraFocusKeyframe>>;
        }>;
      };

      const planMap = new Map<number, Array<Partial<CameraFocusKeyframe>>>();
      for (const p of parsed.segmentPlans ?? []) {
        planMap.set(Number(p.segmentIndex), p.keyframes ?? []);
      }

      const segmentKeyframes: Record<number, CameraFocusKeyframe[]> = {};
      const flattened: CameraFocusKeyframe[] = [];
      let cursor = 0;

      segments.forEach((seg, idx) => {
        const segDur = Math.max(1.2, seg.endTime - seg.startTime);
        const kfs = normalizeCameraKeyframes(planMap.get(idx), segDur);
        segmentKeyframes[idx] = kfs;
        for (const kf of kfs) {
          flattened.push({
            ...kf,
            timeOffset: Number((cursor + kf.timeOffset).toFixed(2)),
          });
        }
        cursor += segDur;
      });

      const recCrop =
        parsed.recommendedCropMode === 'split-screen' || parsed.recommendedCropMode === 'pip-focus'
          ? parsed.recommendedCropMode
          : 'ai-dynamic-focus';

      return { focusKeyframes: flattened, segmentKeyframes, recommendedCropMode: recCrop };
    }

    // Single-clip highlight mode
    const clipDuration = Math.max(2, highlight.endTime - highlight.startTime);
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return { focusKeyframes: buildFallbackDynamicKeyframes(clipDuration) };
    }

    const sampleCount = Math.max(4, Math.min(6, Math.round(clipDuration / 2.6)));
    const parts: Array<
      { inlineData: { mimeType: string; data: string } } | { text: string }
    > = [];

    const frameResults = await Promise.all(
      Array.from({ length: sampleCount }, async (_, i) => {
        const relSec =
          i === 0
            ? Math.min(0.45, clipDuration * 0.08)
            : Number((((i + 0.35) / sampleCount) * clipDuration).toFixed(2));
        const absSec = Number((highlight.startTime + relSec).toFixed(2));
        const outPath = path.join(tmpDir, `clip_f_${i}.jpg`);
        const b64 = await sampleFrameAsBase64(sourcePath, absSec, outPath);
        return { relSec, b64 };
      })
    );

    for (const fr of frameResults) {
      if (!fr.b64) continue;
      parts.push({
        text: `Clip Frame at +${fr.relSec.toFixed(2)}s (out of ${clipDuration.toFixed(2)}s):`,
      });
      parts.push({
        inlineData: { mimeType: 'image/jpeg', data: fr.b64 },
      });
    }

    if (parts.length === 0) {
      return { focusKeyframes: buildFallbackDynamicKeyframes(clipDuration) };
    }

    const clipTranscript = transcript
      .filter((t) => t.end > highlight.startTime && t.start < highlight.endTime)
      .map(
        (t) =>
          `[+${Math.max(0, t.start - highlight.startTime).toFixed(1)}s] ${t.speaker}: ${t.text}`
      )
      .join('\n');

    const isGamingOrSplit =
      highlight.editingProfile === 'Gaming' ||
      highlight.categoryId === 'gaming' ||
      highlight.cropMode === 'split-screen' ||
      /\b(facecam|webcam|streamer|gameplay|twitch|kick|gaming|split[\s-]?screen)\b/i.test(
        `${brief || ''} ${highlight.title} ${highlight.description}`
      );
    const briefLine = brief?.trim()
      ? `\nUser Brief / Consigne:\n${brief.trim().slice(0, 1200)}\n`
      : '';

    parts.push({
      text: `You are an elite Short-Form AI Cinematographer & Subject-Tracking Director.
Inspect these ${sampleCount} sequential frames from highlight "${highlight.title}" (duration ${clipDuration.toFixed(
        2
      )}s, profile: ${highlight.editingProfile}).
${briefLine}
Transcript timeline:
${clipTranscript || '(No dialogue — pure visual action)'}

Coordinate convention on EVERY frame image:
- focusX: 0.00 = far left edge, 0.50 = center, 1.00 = far right edge.
- focusY: 0.00 = top edge, 0.50 = middle, 1.00 = bottom edge.
- zoom: 1.00 = wide full view, 1.25–1.55 = tight zoom-in onto a person/object, 4.20–5.20 = tight corner crop onto a small streamer webcam/facecam overlay box!

${
  isGamingOrSplit
    ? `STREAMER FACECAM + GAMEPLAY SPLIT-SCREEN DETECTION (CRITICAL PRIORITY):
Check EVERY frame carefully for a streamer facecam box (typically a small rectangle in top-left, bottom-left, top-right, or bottom-right corner) overlaid over gameplay:
- Whenever a streamer facecam + gameplay are both visible:
  1. Set recommendedCropMode = "split-screen"!
  2. TOP PANEL (focusX, focusY, zoom) = STREAMER FACECAM ONLY: Locate the streamer's face inside the corner webcam box (e.g., top-left ~0.09-0.14, 0.10-0.18; bottom-left ~0.09-0.14, 0.80-0.90; top-right ~0.86-0.91, 0.10-0.18; bottom-right ~0.86-0.91, 0.80-0.90). Set zoom tightly between 4.20 and 5.20 so ONLY the facecam fills the 1080x780 top panel with ZERO surrounding gameplay HUD edges leaking in! Pulse zoom +0.20 to +0.30 on big reactions/shouts/laughs.
  3. BOTTOM PANEL (secondaryFocusX, secondaryFocusY, secondaryZoom) = GAMEPLAY ONLY: Point secondaryFocusX/secondaryFocusY at the main gameplay crosshair/action (~0.48-0.54, ~0.48-0.56) with wide crisp secondaryZoom between 1.02 and 1.15 (gently punching to ~1.14 on clutch moments and pulling back to 1.02).
  4. Keep targetLabel = "Streamer facecam" (or "Streamer hype reaction") and secondaryLabel = "Gameplay action".\n`
    : ''
}YOUR MISSION:
Produce 4 to 7 rich camera keyframes starting at timeOffset=0.0 that actively MOVE, ZOOM IN, ZOOM OUT, and SHIFT FOCUS between real subjects/items you see across the frames:
1. Start at 0.0s with an attention-grabbing "snap-zoom-in" aimed at the opening focal face (or streamer facecam if gaming split-screen).
2. For standard single-frame clips, track any second speaker, product/item, or detail via "rack-pan" / "smooth-zoom-in" and alternate with "zoom-out-reveal" (1.02–1.10). For gaming streamer + gameplay split-screen clips, KEEP focusX/focusY locked on the streamer facecam (zoom 4.20–5.20) and secondaryFocusX/secondaryFocusY on gameplay (1.02–1.15)!
3. Keep keyframes at least ~1.2s apart with concrete targetLabel & secondaryLabel.
4. Set recommendedCropMode to "split-screen", "pip-focus", or "ai-dynamic-focus".`,
    });

    const resp = await withModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      (model) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                recommendedCropMode: { type: Type.STRING },
                keyframes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      timeOffset: { type: Type.NUMBER },
                      focusX: { type: Type.NUMBER },
                      focusY: { type: Type.NUMBER },
                      zoom: { type: Type.NUMBER },
                      motion: { type: Type.STRING },
                      targetLabel: { type: Type.STRING },
                      secondaryFocusX: { type: Type.NUMBER },
                      secondaryFocusY: { type: Type.NUMBER },
                      secondaryZoom: { type: Type.NUMBER },
                      secondaryLabel: { type: Type.STRING },
                    },
                    required: ['timeOffset', 'focusX', 'focusY', 'zoom', 'motion', 'targetLabel'],
                  },
                },
              },
              required: ['keyframes'],
            },
          },
        }),
      'ai-camera-director-single',
      { recoveryRounds, roundDelayMs: 2500 }
    );

    const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
      recommendedCropMode?: string;
      keyframes?: Array<Partial<CameraFocusKeyframe>>;
    };
    const recCrop =
      parsed.recommendedCropMode === 'split-screen' || parsed.recommendedCropMode === 'pip-focus'
        ? parsed.recommendedCropMode
        : 'ai-dynamic-focus';
    return {
      focusKeyframes: normalizeCameraKeyframes(parsed.keyframes, clipDuration),
      recommendedCropMode: recCrop,
    };
  } finally {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export async function enrichHighlightsWithAiCameraFocus(params: {
  projectId: string;
  highlights: HighlightRecord[];
  sourcePath?: string | null;
  sources?: ProjectSourceVideo[];
  metadata?: VideoMetadata | null;
  transcript: TranscriptSegment[];
  brief?: string;
}): Promise<HighlightRecord[]> {
  const { projectId, highlights, sourcePath, sources, metadata, transcript, brief } = params;
  const maxAiTracked = 8;
  let aiCalls = 0;
  let dualLayoutCount = 0;
  let detectedFacecamHint: { focusX: number; focusY: number; zoom: number } | undefined;

  for (let i = 0; i < highlights.length; i++) {
    const hl = highlights[i];
    if (hl.cropMode === 'fit-blur') continue;

    const isRemix = Boolean(hl.editSegments && hl.editSegments.length > 0);
    const hasLocalMedia = isRemix
      ? Boolean(sources?.some((s) => s.sourcePath && fs.existsSync(s.sourcePath)))
      : Boolean(sourcePath && fs.existsSync(sourcePath));

    if (hasLocalMedia && aiCalls < maxAiTracked) {
      try {
        if (aiCalls > 0) {
          await new Promise((r) => setTimeout(r, 450));
        }
        aiCalls++;
        const choreography = await analyzeClipCameraChoreography({
          projectId,
          highlight: hl,
          sourcePath,
          sources,
          metadata,
          transcript,
          brief,
          recoveryRounds: 2,
        });
        hl.focusKeyframes = choreography.focusKeyframes;
        if (choreography.segmentKeyframes && hl.editSegments) {
          hl.editSegments = hl.editSegments.map((seg, sIdx): RemixSegment => ({
            ...seg,
            focusKeyframes: choreography.segmentKeyframes?.[sIdx] ?? seg.focusKeyframes,
          }));
        }

        // Capture reusable corner facecam coordinates for any sibling highlights
        const tightCam = hl.focusKeyframes.find(
          (k) =>
            k.zoom >= 1.85 ||
            /\b(facecam|webcam|streamer)\b/i.test(k.targetLabel || '')
        );
        if (tightCam && !detectedFacecamHint) {
          detectedFacecamHint = {
            focusX: tightCam.focusX,
            focusY: tightCam.focusY,
            zoom: Math.max(3.2, tightCam.zoom),
          };
        }

        const wantsSplitLock =
          hl.editingProfile === 'Gaming' ||
          hl.categoryId === 'gaming' ||
          hl.cropMode === 'split-screen';
        if (
          (choreography.recommendedCropMode === 'split-screen' ||
            choreography.recommendedCropMode === 'pip-focus') &&
          (wantsSplitLock || dualLayoutCount < 2) &&
          hl.cropMode !== 'split-screen' &&
          hl.cropMode !== 'pip-focus'
        ) {
          hl.cropMode = choreography.recommendedCropMode;
          hl.dynamicZoom = true;
          dualLayoutCount++;
        } else if (hl.cropMode === 'center' || hl.cropMode === 'auto-speaker') {
          hl.cropMode = 'ai-dynamic-focus';
          hl.dynamicZoom = true;
        }
        continue;
      } catch (err) {
        console.warn(
          `[CameraDirectorAgent] AI focus tracking skipped for highlight ${hl.id}, using dynamic beat choreography:`,
          err instanceof Error ? err.message : err
        );
      }
    }

    // Fallback choreography if non-local or rate-limited
    if (
      hl.dynamicZoom ||
      hl.cropMode === 'ai-dynamic-focus' ||
      hl.cropMode === 'split-screen' ||
      hl.cropMode === 'pip-focus' ||
      hl.cropMode === 'auto-speaker'
    ) {
      const useGamingSplitFallback =
        (hl.editingProfile === 'Gaming' || hl.categoryId === 'gaming') &&
        hl.cropMode === 'split-screen';
      if (isRemix && hl.editSegments) {
        let cursor = 0;
        const flattened: CameraFocusKeyframe[] = [];
        hl.editSegments = hl.editSegments.map((seg, sIdx) => {
          const segDur = Math.max(1.2, seg.endTime - seg.startTime);
          const kfs = useGamingSplitFallback
            ? buildGamingSplitKeyframes(segDur, sIdx, detectedFacecamHint)
            : buildFallbackDynamicKeyframes(segDur, sIdx);
          for (const kf of kfs) {
            flattened.push({ ...kf, timeOffset: Number((cursor + kf.timeOffset).toFixed(2)) });
          }
          cursor += segDur;
          return { ...seg, focusKeyframes: kfs };
        });
        hl.focusKeyframes = flattened;
      } else {
        hl.focusKeyframes = useGamingSplitFallback
          ? buildGamingSplitKeyframes(hl.duration, i, detectedFacecamHint)
          : buildFallbackDynamicKeyframes(hl.duration, i);
      }
      if (hl.cropMode === 'center' || hl.cropMode === 'auto-speaker') {
        hl.cropMode = 'ai-dynamic-focus';
      }
    }
  }

  return highlights;
}
