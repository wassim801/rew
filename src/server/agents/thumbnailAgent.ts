import { execFile } from 'child_process';
import fs from 'fs';
import sharp, { type OverlayOptions } from 'sharp';
import { promisify } from 'util';
import type {
  CropFocusMode,
  HighlightRecord,
  ProjectSourceVideo,
  SceneKeyframe,
  ThumbnailVibeStyle,
} from '../../types/studio';
import { PROJECTS_DIR, resolveSafePath } from '../db';

const execFileAsync = promisify(execFile);

const THUMB_W = 720;
const THUMB_H = 1280;

export const VALID_THUMBNAIL_STYLES: ReadonlyArray<Exclude<ThumbnailVibeStyle, 'auto'>> = [
  'viral-pop',
  'lifestyle-warm',
  'cinematic-editorial',
  'comedy-sticker',
  'tech-neon',
  'podcast-quote',
];

interface ResolvedFraming {
  fx: number;
  fy: number;
  fz: number;
  sx: number;
  sy: number;
  sz: number;
  isGamingSplit: boolean;
  seamY: number;
  topH: number;
  botH: number;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function escapePango(input: string): string {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXml(input: string): string {
  return escapePango(input);
}

function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export function splitGraphemeEmojis(input: string | string[] | undefined): string[] {
  const raw = Array.isArray(input) ? input.join(' ') : String(input || '');
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const emojiRe = /\p{Extended_Pictographic}/u;
  const out: string[] = [];

  try {
    const Seg = (
      Intl as unknown as {
        Segmenter?: new (
          loc: string,
          opts: { granularity: string }
        ) => { segment: (s: string) => Iterable<{ segment: string }> };
      }
    ).Segmenter;
    if (Seg) {
      const segmenter = new Seg('en', { granularity: 'grapheme' });
      for (const { segment } of segmenter.segment(trimmed)) {
        const s = segment.trim();
        if (s && emojiRe.test(s) && !out.includes(s)) {
          out.push(s);
        }
      }
      return out.slice(0, 3);
    }
  } catch {
    // Fallback below
  }

  for (const ch of Array.from(trimmed)) {
    if (emojiRe.test(ch) && !out.includes(ch)) {
      out.push(ch);
    }
  }
  return out.slice(0, 3);
}

function normalizeHexColor(hex: string | undefined, fallback: string): string {
  if (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim())) {
    return hex.trim().toUpperCase();
  }
  return fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16) || 250,
    g: parseInt(clean.slice(2, 4), 16) || 204,
    b: parseInt(clean.slice(4, 6), 16) || 21,
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function resolveThumbnailStyle(
  highlight: Pick<
    HighlightRecord,
    'thumbnailStyle' | 'editingProfile' | 'categoryId' | 'categoryName' | 'bgmVibe' | 'sfxMode' | 'title' | 'description'
  >,
  projectBrief?: string
): Exclude<ThumbnailVibeStyle, 'auto'> {
  if (
    highlight.thumbnailStyle &&
    highlight.thumbnailStyle !== 'auto' &&
    VALID_THUMBNAIL_STYLES.includes(highlight.thumbnailStyle)
  ) {
    return highlight.thumbnailStyle;
  }

  if (highlight.editingProfile === 'Gaming' || highlight.editingProfile === 'Educational') {
    return 'tech-neon';
  }
  if (highlight.editingProfile === 'Comedy') {
    return 'comedy-sticker';
  }
  if (highlight.editingProfile === 'Podcast') {
    return 'podcast-quote';
  }
  if (highlight.editingProfile === 'Travel') {
    return 'lifestyle-warm';
  }
  if (highlight.editingProfile === 'Cinematic' || highlight.editingProfile === 'Minimal') {
    return 'cinematic-editorial';
  }

  const hay = `${highlight.categoryId} ${highlight.categoryName} ${highlight.title} ${highlight.description} ${projectBrief ?? ''}`.toLowerCase();

  if (
    /\b(holiday|christmas|santa|gift|kitsch|beauty|hair|makeup|skincare|fashion|lifestyle|family|mom|sister|travel|vlog|aesthetic)\b/.test(
      hay
    ) ||
    highlight.bgmVibe === 'cinematic-warm'
  ) {
    return 'lifestyle-warm';
  }

  if (/\b(comedy|funny|meme|fail|roast|prank|joke|hilarious|blooper)\b/.test(hay)) {
    return 'comedy-sticker';
  }

  if (
    /\b(tech|code|coding|software|ai|tutorial|hack|gaming|game|app|crypto|science|howto|streamer|facecam|clutch|valorant|fortnite|gta|minecraft|warzone)\b/.test(
      hay
    )
  ) {
    return 'tech-neon';
  }

  if (/\b(podcast|interview|debate|speech|motivation|business|mindset|quote|founder|money)\b/.test(hay)) {
    return 'podcast-quote';
  }

  if (/\b(cinematic|documentary|story|emotional|film)\b/.test(hay)) {
    return 'cinematic-editorial';
  }

  return 'viral-pop';
}

export function deriveFallbackThumbnailCopy(
  highlight: Pick<
    HighlightRecord,
    'thumbnailText' | 'thumbnailEmojis' | 'hookHeadline' | 'title' | 'description' | 'categoryName' | 'keywords'
  >,
  style: Exclude<ThumbnailVibeStyle, 'auto'>,
  projectBrief?: string
): { text: string; emojis: string[] } {
  const existingText = (highlight.thumbnailText || '').trim();
  const baseSource = existingText || (highlight.hookHeadline || '').trim() || highlight.title.trim();

  // Keep cover writing tight & bold (2 to 5 punchy words)
  const words = baseSource.replace(/[“”"']/g, '').split(/\s+/).filter(Boolean);
  let text = existingText ? words.slice(0, 6).join(' ') : words.slice(0, 4).join(' ');
  if (!text) text = 'WATCH THIS MOMENT';
  if (!hasArabicScript(text) && style !== 'cinematic-editorial' && style !== 'podcast-quote') {
    text = text.toUpperCase();
  }

  const existingEmojis = splitGraphemeEmojis(highlight.thumbnailEmojis);
  if (existingEmojis.length >= 2) {
    return { text, emojis: existingEmojis };
  }

  const hay = `${highlight.title} ${highlight.hookHeadline ?? ''} ${highlight.description} ${
    highlight.keywords?.join(' ') ?? ''
  } ${projectBrief ?? ''}`.toLowerCase();

  const picked: string[] = [...existingEmojis];
  const add = (e: string) => {
    if (!picked.includes(e) && picked.length < 3) picked.push(e);
  };

  if (/\b(santa|christmas|holiday|xmas|december)\b/.test(hay)) add('🎅');
  if (/\b(gift|present|drop|haul|advent|box|surprise)\b/.test(hay)) add('🎁');
  if (/\b(hair|curl|kitsch|beauty|glow|glam|skincare)\b/.test(hay)) add('✨');
  if (/\b(steal|tax|stole|funny|hilarious|laugh|comedy|cry|lol)\b/.test(hay)) add('😭');
  if (/\b(secret|mystery|cliffhanger|who is|wait|shock|omg|no way|insane|wild)\b/.test(hay)) add('👀');
  if (/\b(mistake|wrong|stop|never|warning|fail|avoid)\b/.test(hay)) add('🚨');
  if (/\b(money|rich|cash|dollar|100k|profit|business|sale)\b/.test(hay)) add('💰');
  if (/\b(mom|sister|family|love|sweet|heart)\b/.test(hay)) add('💖');
  if (/\b(tech|ai|code|hack|tip|smart|brain|learn)\b/.test(hay)) add('⚡');
  if (/\b(podcast|talk|truth|mic|real|debate)\b/.test(hay)) add('🎙️');
  if (/\b(game|gaming|win|clutch|pro|streamer|facecam|gta|valorant|fortnite)\b/.test(hay)) add('🎮');

  const styleDefaults: Record<Exclude<ThumbnailVibeStyle, 'auto'>, string[]> = {
    'viral-pop': ['🔥', '👀', '⚡'],
    'lifestyle-warm': ['✨', '💖', '🎁'],
    'cinematic-editorial': ['🎬', '✨'],
    'comedy-sticker': ['😂', '💀', '🔥'],
    'tech-neon': ['⚡', '🎮', '🔥'],
    'podcast-quote': ['🎙️', '💯', '🔥'],
  };

  for (const fallbackEmoji of styleDefaults[style]) {
    if (picked.length >= 3) break;
    add(fallbackEmoji);
  }

  return { text, emojis: picked.slice(0, 3) };
}

function resolveBestThumbnailFrame(params: {
  highlight: HighlightRecord;
  sourcePath?: string | null;
  sources?: ProjectSourceVideo[];
  scenes?: SceneKeyframe[];
  durationFallback?: number;
}): {
  videoPath: string | null;
  timestamp: number;
  sceneFallbackUrl?: string;
} {
  const { highlight, sourcePath, sources, scenes, durationFallback } = params;

  if (highlight.editSegments && highlight.editSegments.length > 0) {
    const segs = highlight.editSegments;
    const chosen =
      segs.find((s) => s.isThumbnailFrame) ??
      segs.find((s) => s.role === 'product') ??
      segs.find((s) => s.role === 'hook') ??
      segs.find((s) => s.role === 'payoff') ??
      segs[0];

    const segSrc = sources?.[chosen.sourceIndex];
    const segVideoPath =
      segSrc?.sourcePath && fs.existsSync(segSrc.sourcePath)
        ? segSrc.sourcePath
        : sourcePath && fs.existsSync(sourcePath)
        ? sourcePath
        : null;

    const segDur = Math.max(1, chosen.endTime - chosen.startTime);
    const ts =
      typeof highlight.thumbnailTimestamp === 'number' &&
      highlight.thumbnailTimestamp >= chosen.startTime &&
      highlight.thumbnailTimestamp <= chosen.endTime
        ? highlight.thumbnailTimestamp
        : Number((chosen.startTime + Math.min(2.2, segDur * 0.35)).toFixed(2));

    const segScene = (segSrc?.scenes ?? scenes ?? []).find(
      (sc) =>
        (sc.sourceIndex === undefined || sc.sourceIndex === chosen.sourceIndex) &&
        sc.timestamp >= chosen.startTime &&
        sc.timestamp <= chosen.endTime
    );

    return {
      videoPath: segVideoPath,
      timestamp: ts,
      sceneFallbackUrl: segScene?.thumbnailUrl ?? scenes?.[0]?.thumbnailUrl,
    };
  }

  const validSource = sourcePath && fs.existsSync(sourcePath) ? sourcePath : null;
  const clipDur = Math.max(2, highlight.endTime - highlight.startTime);

  if (typeof highlight.thumbnailTimestamp === 'number' && highlight.thumbnailTimestamp >= 0) {
    const clamped = Math.min(
      durationFallback ? Math.max(0.5, durationFallback - 0.5) : highlight.endTime,
      Math.max(0, highlight.thumbnailTimestamp)
    );
    return {
      videoPath: validSource,
      timestamp: Number(clamped.toFixed(2)),
      sceneFallbackUrl: scenes?.[0]?.thumbnailUrl,
    };
  }

  const matchingScenes = (scenes ?? []).filter(
    (sc) => sc.timestamp >= highlight.startTime + 0.4 && sc.timestamp <= highlight.endTime - 0.4
  );
  if (matchingScenes.length > 0) {
    const bestScene = [...matchingScenes].sort((a, b) => b.sceneScore - a.sceneScore)[0];
    return {
      videoPath: validSource,
      timestamp: Number(bestScene.timestamp.toFixed(2)),
      sceneFallbackUrl: bestScene.thumbnailUrl,
    };
  }

  const defaultTs = Number((highlight.startTime + Math.min(3.5, clipDur * 0.32)).toFixed(2));
  return {
    videoPath: validSource,
    timestamp: defaultTs,
    sceneFallbackUrl: scenes?.[0]?.thumbnailUrl,
  };
}

function resolveCoverFraming(
  highlight: HighlightRecord,
  frameTimestamp: number,
  projectBrief?: string
): ResolvedFraming {
  const relTime = Math.max(0, frameTimestamp - (highlight.startTime || 0));
  const keyframes = Array.isArray(highlight.focusKeyframes) ? highlight.focusKeyframes : [];

  let picked = keyframes[0];
  let bestDist = picked ? Math.abs(picked.timeOffset - relTime) : Infinity;
  for (const kf of keyframes) {
    const d = Math.abs(kf.timeOffset - relTime);
    if (d < bestDist) {
      bestDist = d;
      picked = kf;
    }
  }

  const hay = `${highlight.categoryId} ${highlight.categoryName} ${highlight.title} ${highlight.description} ${projectBrief ?? ''}`.toLowerCase();
  const hasTightCamKeyframe = keyframes.some((k) => (k.zoom ?? 1) >= 1.85);
  const isGamingContext =
    highlight.editingProfile === 'Gaming' ||
    highlight.categoryId === 'gaming' ||
    hasTightCamKeyframe ||
    /(gaming|streamer|twitch|gameplay|facecam|clutch|valorant|fortnite|gta|minecraft|warzone|apex|cs2)/.test(
      hay
    );

  const isGamingSplit = highlight.cropMode === 'split-screen' && isGamingContext;
  const topH = isGamingSplit ? 520 : 640; // exact 2/3 ratio of 1080x780 / 1080x960
  const botH = THUMB_H - topH;

  if (isGamingSplit) {
    const rawFx = picked?.focusX ?? 0.11;
    const rawFy = picked?.focusY ?? 0.12;
    const rawZoom = picked?.zoom ?? 4.55;
    const isCornerHint =
      (rawFx < 0.24 || rawFx > 0.76) && (rawFy < 0.26 || rawFy > 0.74);

    const fx = picked ? clampNum(rawFx, 0.04, 0.96) : 0.11;
    const fy = picked ? clampNum(rawFy, 0.04, 0.96) : 0.12;
    const fz =
      rawZoom >= 1.85
        ? clampNum(rawZoom, isCornerHint ? 3.8 : 2.6, 5.5)
        : isCornerHint
        ? 4.45
        : 3.4;

    const sx = clampNum(picked?.secondaryFocusX ?? 0.5, 0.1, 0.9);
    const sy = clampNum(picked?.secondaryFocusY ?? 0.54, 0.1, 0.9);
    const sz = Math.max(1.0, Math.min(2.2, picked?.secondaryZoom ?? 1.08));

    return { fx, fy, fz, sx, sy, sz, isGamingSplit: true, seamY: topH, topH, botH };
  }

  if (highlight.cropMode === 'split-screen') {
    const fx = clampNum(picked?.focusX ?? 0.28, 0.06, 0.94);
    const fy = clampNum(picked?.focusY ?? 0.46, 0.06, 0.94);
    const fz = clampNum(picked?.zoom ?? 1.28, 1.0, 3.2);
    const sx = clampNum(picked?.secondaryFocusX ?? (fx < 0.45 ? 0.74 : 0.26), 0.06, 0.94);
    const sy = clampNum(picked?.secondaryFocusY ?? 0.52, 0.06, 0.94);
    const sz = clampNum(picked?.secondaryZoom ?? 1.32, 1.0, 3.2);
    return { fx, fy, fz, sx, sy, sz, isGamingSplit: false, seamY: topH, topH, botH };
  }

  if (highlight.cropMode === 'pip-focus') {
    const fx = clampNum(picked?.focusX ?? 0.5, 0.06, 0.94);
    const fy = clampNum(picked?.focusY ?? 0.46, 0.06, 0.94);
    const fz = clampNum(picked?.zoom ?? 1.18, 1.0, 2.4);
    const sx = clampNum(picked?.secondaryFocusX ?? (fx < 0.45 ? 0.76 : 0.24), 0.06, 0.94);
    const sy = clampNum(picked?.secondaryFocusY ?? 0.46, 0.06, 0.94);
    const sz = clampNum(picked?.secondaryZoom ?? 1.55, 1.05, 3.5);
    return { fx, fy, fz, sx, sy, sz, isGamingSplit: false, seamY: 640, topH: 640, botH: 640 };
  }

  const fxDefault =
    highlight.cropMode === 'left-subject'
      ? 0.22
      : highlight.cropMode === 'right-subject'
      ? 0.78
      : 0.5;
  const fx = clampNum(picked?.focusX ?? fxDefault, 0.06, 0.94);
  const fy = clampNum(picked?.focusY ?? 0.46, 0.06, 0.94);
  const fz = clampNum(picked?.zoom ?? (highlight.dynamicZoom ? 1.16 : 1.0), 1.0, 2.2);

  return {
    fx,
    fy,
    fz,
    sx: 0.5,
    sy: 0.5,
    sz: 1.0,
    isGamingSplit: false,
    seamY: 640,
    topH: 640,
    botH: 640,
  };
}

function buildSingleFrameScaleCropFilter(
  outW: number,
  outH: number,
  focusX: number,
  focusY: number,
  zoom: number
): string {
  const fx = clampNum(focusX, 0.03, 0.97).toFixed(3);
  const fy = clampNum(focusY, 0.03, 0.97).toFixed(3);
  const z = clampNum(zoom, 1.0, 5.6).toFixed(3);
  const halfW = Math.round(outW / 2);
  const halfH = Math.round(outH / 2);
  const scaledW = `max(${outW},trunc(max(${outW},${outH}*iw/ih)*${z}/2)*2)`;
  const scaledH = `max(${outH},trunc(max(${outH},${outW}*ih/iw)*${z}/2)*2)`;

  return (
    `scale=w='${scaledW}':h='${scaledH}':flags=bicubic,` +
    `crop=${outW}:${outH}:x='max(0,min(iw-${outW},iw*${fx}-${halfW}))':y='max(0,min(ih-${outH},ih*${fy}-${halfH}))'`
  );
}

function buildThumbnailVideoFilter(
  cropMode: CropFocusMode,
  style: Exclude<ThumbnailVibeStyle, 'auto'>,
  framing: ResolvedFraming,
  accentHex: string
): { filter: string; isComplex: boolean } {
  const gradeByStyle: Record<Exclude<ThumbnailVibeStyle, 'auto'>, string> = {
    'viral-pop': 'eq=contrast=1.10:saturation=1.26:brightness=0.02,unsharp=5:5:0.5:3:3:0.0',
    'lifestyle-warm':
      'eq=contrast=1.05:saturation=1.18:brightness=0.03:gamma_r=1.04:gamma_b=0.96,unsharp=5:5:0.42:3:3:0.0',
    'cinematic-editorial':
      'eq=contrast=1.14:saturation=0.96:brightness=-0.01:gamma=0.98,unsharp=5:5:0.48:3:3:0.0',
    'comedy-sticker': 'eq=contrast=1.11:saturation=1.28:brightness=0.03,unsharp=5:5:0.52:3:3:0.0',
    'tech-neon':
      'eq=contrast=1.12:saturation=1.16:brightness=-0.01:gamma_b=1.05,unsharp=5:5:0.54:3:3:0.0',
    'podcast-quote': 'eq=contrast=1.09:saturation=1.08:brightness=-0.01,unsharp=5:5:0.44:3:3:0.0',
  };
  const grade = gradeByStyle[style];
  const cleanHex = accentHex.replace('#', '');

  if (cropMode === 'fit-blur') {
    return {
      isComplex: true,
      filter: `[0:v]split=2[bg][fg];[bg]scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_H},boxblur=24:4,eq=brightness=-0.14[bgb];[fg]scale=${THUMB_W}:-2:force_original_aspect_ratio=decrease[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,${grade},setsar=1`,
    };
  }

  if (cropMode === 'split-screen') {
    const topChain = buildSingleFrameScaleCropFilter(
      THUMB_W,
      framing.topH,
      framing.fx,
      framing.fy,
      framing.fz
    );
    const botChain = buildSingleFrameScaleCropFilter(
      THUMB_W,
      framing.botH,
      framing.sx,
      framing.sy,
      framing.sz
    );
    return {
      isComplex: true,
      filter:
        `[0:v]split=2[sptop][spbot];` +
        `[sptop]${topChain},setsar=1[sptop_o];` +
        `[spbot]${botChain},setsar=1[spbot_o];` +
        `[sptop_o][spbot_o]vstack=inputs=2,${grade},setsar=1`,
    };
  }

  if (cropMode === 'pip-focus') {
    const mainChain = buildSingleFrameScaleCropFilter(
      THUMB_W,
      THUMB_H,
      framing.fx,
      framing.fy,
      framing.fz
    );
    const pipChain = buildSingleFrameScaleCropFilter(236, 288, framing.sx, framing.sy, framing.sz);
    return {
      isComplex: true,
      filter:
        `[0:v]split=2[pipmain][pipinset];` +
        `[pipmain]${mainChain},setsar=1[pipmain_o];` +
        `[pipinset]${pipChain},pad=w=244:h=296:x=4:y=4:color=0x${cleanHex}@0.96,setsar=1[pipinset_o];` +
        `[pipmain_o][pipinset_o]overlay=x=452:y=198,${grade},setsar=1`,
    };
  }

  if (cropMode === 'ai-dynamic-focus' || cropMode === 'auto-speaker' || framing.fz > 1.02) {
    const single = buildSingleFrameScaleCropFilter(THUMB_W, THUMB_H, framing.fx, framing.fy, framing.fz);
    return {
      isComplex: false,
      filter: `${single},${grade},setsar=1`,
    };
  }

  const cropX =
    cropMode === 'left-subject'
      ? `(iw-${THUMB_W})*0.18`
      : cropMode === 'right-subject'
      ? `(iw-${THUMB_W})*0.82`
      : `(iw-${THUMB_W})/2`;

  return {
    isComplex: false,
    filter: `scale=${THUMB_W}:${THUMB_H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${THUMB_W}:${THUMB_H}:${cropX}:(ih-${THUMB_H})/2,${grade},setsar=1`,
  };
}

async function renderSceneFallbackBuffer(params: {
  scenePath: string;
  cropMode: CropFocusMode;
  framing: ResolvedFraming;
  accentHex: string;
}): Promise<Buffer> {
  const { scenePath, cropMode, framing, accentHex } = params;
  const meta = await sharp(scenePath).metadata();
  const srcW = meta.width ?? 1280;
  const srcH = meta.height ?? 720;

  const extractPanel = async (
    outW: number,
    outH: number,
    fx: number,
    fy: number,
    zoom: number
  ): Promise<Buffer> => {
    const baseScale = Math.max(outW / srcW, outH / srcH);
    const scaledW = Math.max(outW, Math.round(srcW * baseScale * zoom));
    const scaledH = Math.max(outH, Math.round(srcH * baseScale * zoom));
    const left = Math.max(0, Math.min(scaledW - outW, Math.round(scaledW * fx - outW / 2)));
    const top = Math.max(0, Math.min(scaledH - outH, Math.round(scaledH * fy - outH / 2)));
    return sharp(scenePath)
      .resize(scaledW, scaledH, { fit: 'fill' })
      .extract({ left, top, width: outW, height: outH })
      .modulate({ saturation: 1.16, brightness: 1.0 })
      .png()
      .toBuffer();
  };

  if (cropMode === 'split-screen') {
    const [topBuf, botBuf] = await Promise.all([
      extractPanel(THUMB_W, framing.topH, framing.fx, framing.fy, framing.fz),
      extractPanel(THUMB_W, framing.botH, framing.sx, framing.sy, framing.sz),
    ]);
    return sharp({
      create: { width: THUMB_W, height: THUMB_H, channels: 3, background: { r: 6, g: 10, b: 20 } },
    })
      .composite([
        { input: topBuf, top: 0, left: 0 },
        { input: botBuf, top: framing.topH, left: 0 },
      ])
      .png()
      .toBuffer();
  }

  if (cropMode === 'pip-focus') {
    const [mainBuf, insetBuf] = await Promise.all([
      extractPanel(THUMB_W, THUMB_H, framing.fx, framing.fy, framing.fz),
      extractPanel(236, 288, framing.sx, framing.sy, framing.sz),
    ]);
    const borderColor = hexToRgb(accentHex);
    const framedInset = await sharp({
      create: { width: 244, height: 296, channels: 3, background: borderColor },
    })
      .composite([{ input: insetBuf, top: 4, left: 4 }])
      .png()
      .toBuffer();
    return sharp(mainBuf)
      .composite([{ input: framedInset, top: 198, left: 452 }])
      .png()
      .toBuffer();
  }

  return extractPanel(THUMB_W, THUMB_H, framing.fx, framing.fy, framing.fz);
}

async function extractCleanVerticalFrameBuffer(params: {
  projectId: string;
  highlightId: string;
  videoPath: string | null;
  timestamp: number;
  cropMode: CropFocusMode;
  style: Exclude<ThumbnailVibeStyle, 'auto'>;
  framing: ResolvedFraming;
  sceneFallbackUrl?: string;
  accentHex: string;
}): Promise<Buffer> {
  const {
    projectId,
    highlightId,
    videoPath,
    timestamp,
    cropMode,
    style,
    framing,
    sceneFallbackUrl,
    accentHex,
  } = params;
  const thumbsDir = resolveSafePath(PROJECTS_DIR, projectId, 'thumbnails');
  fs.mkdirSync(thumbsDir, { recursive: true });
  const tmpRawPng = resolveSafePath(thumbsDir, `_raw_${highlightId}_${Date.now()}.png`);

  try {
    if (videoPath && fs.existsSync(videoPath)) {
      const preSeek = Math.max(0, Number((timestamp - 3).toFixed(2)));
      const fineSeek = Math.max(0, Number((timestamp - preSeek).toFixed(2)));
      const { filter, isComplex } = buildThumbnailVideoFilter(cropMode, style, framing, accentHex);
      const args = [
        '-y',
        '-nostats',
        '-loglevel',
        'error',
        '-ss',
        String(preSeek),
        '-i',
        videoPath,
        '-ss',
        String(fineSeek),
        isComplex ? '-filter_complex' : '-vf',
        filter,
        '-frames:v',
        '1',
        tmpRawPng,
      ];

      try {
        await execFileAsync('ffmpeg', args, { maxBuffer: 6 * 1024 * 1024 });
        if (fs.existsSync(tmpRawPng) && fs.statSync(tmpRawPng).size > 2048) {
          return fs.readFileSync(tmpRawPng);
        }
      } catch {
        // Fallback smoothly to scene JPEG or atmospheric canvas below
      }
    }

    if (sceneFallbackUrl) {
      const fn = sceneFallbackUrl.split('/').pop()?.split('?')[0];
      if (fn) {
        try {
          const scenePath = resolveSafePath(PROJECTS_DIR, projectId, 'scenes', fn);
          if (fs.existsSync(scenePath)) {
            return await renderSceneFallbackBuffer({
              scenePath,
              cropMode,
              framing,
              accentHex,
            });
          }
        } catch {
          // Fall through to stylized gradient canvas
        }
      }
    }

    // Stylish gradient backdrop when no local video/scene frame exists yet
    const splitBandSvg =
      cropMode === 'split-screen'
        ? `<rect x="0" y="0" width="${THUMB_W}" height="${framing.topH}" fill="rgba(255,255,255,0.03)"/>
           <rect x="0" y="${framing.topH}" width="${THUMB_W}" height="${framing.botH}" fill="rgba(0,0,0,0.22)"/>`
        : '';
    const bgSvg = `<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0B1120"/>
          <stop offset="52%" stop-color="#1E293B"/>
          <stop offset="100%" stop-color="#060A14"/>
        </linearGradient>
        <radialGradient id="glow" cx="0.5" cy="0.38" r="0.58">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.38)}"/>
          <stop offset="100%" stop-color="rgba(15,23,42,0)"/>
        </radialGradient>
      </defs>
      <rect width="${THUMB_W}" height="${THUMB_H}" fill="url(#bg)"/>
      ${splitBandSvg}
      <rect width="${THUMB_W}" height="${THUMB_H}" fill="url(#glow)"/>
    </svg>`;
    return await sharp(Buffer.from(bgSvg)).png().toBuffer();
  } finally {
    if (fs.existsSync(tmpRawPng)) {
      try {
        fs.unlinkSync(tmpRawPng);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

function buildSplitSeamSvg(params: {
  seamY: number;
  isGamingSplit: boolean;
  accentHex: string;
}): string {
  const { seamY, isGamingSplit, accentHex } = params;
  const badgeLabel = isGamingSplit ? 'CAM + GAME' : 'DUAL FOCUS';
  const badgeW = isGamingSplit ? 168 : 172;
  const badgeX = THUMB_W - badgeW - 26;
  const badgeY = seamY - 17;

  return `
    <!-- Protective Seam Contrast Halo -->
    <rect x="0" y="${seamY - 14}" width="${THUMB_W}" height="28" fill="rgba(4,7,16,0.58)"/>
    <rect x="0" y="${seamY - 7}" width="${THUMB_W}" height="14" fill="${hexToRgba(accentHex, 0.38)}"/>
    <!-- Neon Core Bar -->
    <rect x="0" y="${seamY - 2.5}" width="${THUMB_W}" height="5" fill="${accentHex}"/>
    <rect x="0" y="${seamY - 1}" width="${THUMB_W}" height="2" fill="rgba(255,255,255,0.88)"/>
    <!-- Skewed Dual-Focus Tag -->
    <g>
      <polygon points="${badgeX + 12},${badgeY + 3} ${badgeX + badgeW + 3},${badgeY + 3} ${badgeX + badgeW - 9},${badgeY + 35} ${badgeX + 2},${badgeY + 35}" fill="rgba(0,0,0,0.82)"/>
      <polygon points="${badgeX + 10},${badgeY} ${badgeX + badgeW},${badgeY} ${badgeX + badgeW - 12},${badgeY + 32} ${badgeX},${badgeY + 32}" fill="#070B16" stroke="${accentHex}" stroke-width="2.5"/>
      <circle cx="${badgeX + 24}" cy="${badgeY + 16}" r="4.5" fill="${accentHex}"/>
      <text x="${badgeX + 36}" y="${badgeY + 21.5}" font-family="Noto Sans Display, sans-serif" font-size="14" font-weight="900" letter-spacing="1.6" fill="#FFFFFF">${badgeLabel}</text>
    </g>
  `;
}

function buildPipCalloutSvg(accentHex: string): string {
  const x = 452;
  const y = 198;
  const w = 244;
  const h = 296;
  return `
    <!-- PiP Inset Shadow + Corner Ticks -->
    <rect x="${x - 6}" y="${y - 6}" width="${w + 12}" height="${h + 12}" rx="8" fill="none" stroke="${hexToRgba(accentHex, 0.4)}" stroke-width="4"/>
    <path d="M ${x - 10} ${y + 22} L ${x - 10} ${y - 10} L ${x + 22} ${y - 10}" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-linecap="square"/>
    <path d="M ${x + w - 22} ${y + h + 10} L ${x + w + 10} ${y + h + 10} L ${x + w + 10} ${y + h - 22}" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-linecap="square"/>
    <rect x="${x + 56}" y="${y + h + 12}" width="132" height="28" rx="6" fill="#070B16" stroke="${accentHex}" stroke-width="2"/>
    <text x="${x + 122}" y="${y + h + 30.5}" text-anchor="middle" font-family="Noto Sans Display, sans-serif" font-size="13" font-weight="800" letter-spacing="1.5" fill="#FFFFFF">DUAL VIEW</text>
  `;
}

function buildVibeSvgOverlay(params: {
  style: Exclude<ThumbnailVibeStyle, 'auto'>;
  accentHex: string;
  categoryLabel: string;
  textBoxHeight: number;
  headlineTopY: number;
  cropMode: CropFocusMode;
  framing: ResolvedFraming;
}): Buffer {
  const { style, accentHex, categoryLabel, textBoxHeight, headlineTopY, cropMode, framing } = params;
  const isSplitScreen = cropMode === 'split-screen';
  const isPipFocus = cropMode === 'pip-focus';
  const safeKicker = escapeXml(categoryLabel.toUpperCase().slice(0, 24));
  const boxTop = Math.max(765, headlineTopY - 22);
  const boxH = Math.min(THUMB_H - boxTop - 68, textBoxHeight + 44);
  const spotCy = ((boxTop + boxH / 2) / THUMB_H).toFixed(2);

  const splitSeamMarkup = isSplitScreen
    ? buildSplitSeamSvg({
        seamY: framing.seamY,
        isGamingSplit: framing.isGamingSplit,
        accentHex,
      })
    : '';
  const pipMarkup = isPipFocus ? buildPipCalloutSvg(accentHex) : '';

  const topGradEnd = isSplitScreen ? 115 : 220;
  const botGradStart = isSplitScreen ? Math.max(framing.seamY + 24, 610) : 660;

  if (style === 'lifestyle-warm') {
    return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topWarm" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(24,14,12,0.68)"/>
          <stop offset="100%" stop-color="rgba(24,14,12,0)"/>
        </linearGradient>
        <linearGradient id="botWarm" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(16,10,10,0)"/>
          <stop offset="36%" stop-color="rgba(16,10,10,0.66)"/>
          <stop offset="100%" stop-color="rgba(10,6,8,0.95)"/>
        </linearGradient>
        <radialGradient id="spotWarm" cx="0.5" cy="${spotCy}" r="0.5">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.28)}"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topWarm)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botWarm)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotWarm)"/>
      ${splitSeamMarkup}
      ${pipMarkup}
      <rect x="24" y="24" width="${THUMB_W - 48}" height="${THUMB_H - 48}" rx="26" fill="none" stroke="rgba(255,245,235,0.28)" stroke-width="2"/>
      <rect x="44" y="42" width="${Math.min(340, 88 + safeKicker.length * 14)}" height="36" rx="18" fill="rgba(18,10,12,0.72)" stroke="${hexToRgba(accentHex, 0.72)}" stroke-width="1.5"/>
      <circle cx="66" cy="60" r="5" fill="${accentHex}"/>
      <text x="82" y="66" font-family="Noto Sans Display, sans-serif" font-size="17" font-weight="800" letter-spacing="2.2" fill="#FFF7ED">${safeKicker.slice(0, 18)}</text>
      <rect x="275" y="${boxTop - 12}" width="170" height="5" rx="2.5" fill="${accentHex}"/>
    </svg>`);
  }

  if (style === 'comedy-sticker') {
    return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topCom" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(6,8,15,0.58)"/>
          <stop offset="100%" stop-color="rgba(6,8,15,0)"/>
        </linearGradient>
        <linearGradient id="botCom" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(6,8,15,0)"/>
          <stop offset="45%" stop-color="rgba(6,8,15,0.68)"/>
          <stop offset="100%" stop-color="rgba(6,8,15,0.92)"/>
        </linearGradient>
        <radialGradient id="spotCom" cx="0.5" cy="${spotCy}" r="0.52">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.34)}"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topCom)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botCom)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotCom)"/>
      ${splitSeamMarkup}
      ${pipMarkup}
      <!-- Neo-Brutalist Double-Layer Comic Card -->
      <g transform="rotate(-1.8 ${THUMB_W / 2} ${boxTop + boxH / 2})">
        <rect x="48" y="${boxTop + 10}" width="${THUMB_W - 88}" height="${boxH}" rx="20" fill="${accentHex}" stroke="#09090B" stroke-width="5"/>
        <rect x="38" y="${boxTop}" width="${THUMB_W - 88}" height="${boxH}" rx="20" fill="#0B0F1A" stroke="#FFFFFF" stroke-width="4"/>
      </g>
      <g transform="rotate(-2.5 160 66)">
        <rect x="36" y="42" width="248" height="42" rx="10" fill="#09090B"/>
        <rect x="32" y="38" width="248" height="42" rx="10" fill="${accentHex}" stroke="#09090B" stroke-width="4"/>
        <text x="156" y="65" text-anchor="middle" font-family="Noto Sans Display, sans-serif" font-size="19" font-weight="900" letter-spacing="1.2" fill="#09090B">${safeKicker.slice(0, 16)}</text>
      </g>
    </svg>`);
  }

  if (style === 'tech-neon') {
    const tagW = Math.min(340, 80 + safeKicker.slice(0, 18).length * 14);
    const cardTop = boxTop - 12;
    const cardH = boxH + 24;
    const cardLeft = 36;
    const cardRight = THUMB_W - 36;
    const cut = 22;

    return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topTech" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(2,6,23,0.74)"/>
          <stop offset="100%" stop-color="rgba(2,6,23,0)"/>
        </linearGradient>
        <linearGradient id="botTech" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(2,6,23,0)"/>
          <stop offset="32%" stop-color="rgba(2,6,23,0.72)"/>
          <stop offset="100%" stop-color="rgba(2,6,23,0.96)"/>
        </linearGradient>
        <radialGradient id="spotTech" cx="0.5" cy="${spotCy}" r="0.55">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.34)}"/>
          <stop offset="100%" stop-color="rgba(2,6,23,0)"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topTech)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botTech)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotTech)"/>
      ${splitSeamMarkup}
      ${pipMarkup}
      <!-- Outer HUD Frame Corners -->
      <path d="M 24 78 L 24 24 L 78 24 M ${THUMB_W - 78} 24 L ${THUMB_W - 24} 24 L ${THUMB_W - 24} 78 M 24 ${THUMB_H - 78} L 24 ${THUMB_H - 24} L 78 ${THUMB_H - 24} M ${THUMB_W - 78} ${THUMB_H - 24} L ${THUMB_W - 24} ${THUMB_H - 24} L ${THUMB_W - 24} ${THUMB_H - 78}" fill="none" stroke="${accentHex}" stroke-width="4" stroke-linecap="square"/>
      <!-- Top-Left Cyber Kicker Pill -->
      <polygon points="40,40 ${40 + tagW},40 ${40 + tagW - 14},76 40,76" fill="rgba(4,9,22,0.88)" stroke="${accentHex}" stroke-width="2.5"/>
      <rect x="48" y="49" width="8" height="18" fill="${accentHex}"/>
      <text x="66" y="64" font-family="Noto Sans Display, sans-serif" font-size="18" font-weight="900" letter-spacing="1.8" fill="#F8FAFC">${safeKicker.slice(0, 18)}</text>
      <!-- Chamfered Neon Glass Headline Frame -->
      <polygon points="${cardLeft + cut},${cardTop} ${cardRight},${cardTop} ${cardRight},${cardTop + cardH - cut} ${cardRight - cut},${cardTop + cardH} ${cardLeft},${cardTop + cardH} ${cardLeft},${cardTop + cut}" fill="rgba(5,10,24,0.82)" stroke="${hexToRgba(accentHex, 0.45)}" stroke-width="7"/>
      <polygon points="${cardLeft + cut},${cardTop} ${cardRight},${cardTop} ${cardRight},${cardTop + cardH - cut} ${cardRight - cut},${cardTop + cardH} ${cardLeft},${cardTop + cardH} ${cardLeft},${cardTop + cut}" fill="none" stroke="${accentHex}" stroke-width="2.5"/>
      <rect x="${THUMB_W / 2 - 110}" y="${cardTop + cardH - 3}" width="220" height="6" rx="3" fill="#FFFFFF"/>
    </svg>`);
  }

  if (style === 'cinematic-editorial') {
    return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topCin" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(0,0,0,0.74)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </linearGradient>
        <linearGradient id="botCin" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(0,0,0,0)"/>
          <stop offset="34%" stop-color="rgba(0,0,0,0.68)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0.96)"/>
        </linearGradient>
        <radialGradient id="spotCin" cx="0.5" cy="${spotCy}" r="0.48">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.22)}"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topCin)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botCin)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotCin)"/>
      ${splitSeamMarkup}
      ${pipMarkup}
      <rect x="26" y="26" width="${THUMB_W - 52}" height="${THUMB_H - 52}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
      <line x1="64" y1="78" x2="${THUMB_W - 64}" y2="78" stroke="rgba(255,255,255,0.28)" stroke-width="1.2"/>
      <text x="${THUMB_W / 2}" y="62" text-anchor="middle" font-family="Noto Serif Display, serif" font-size="19" font-weight="700" letter-spacing="5.5" fill="${accentHex}">${safeKicker.slice(0, 22)}</text>
      <line x1="210" y1="${boxTop - 14}" x2="${THUMB_W - 210}" y2="${boxTop - 14}" stroke="${accentHex}" stroke-width="2.5"/>
    </svg>`);
  }

  if (style === 'podcast-quote') {
    const waveBars = [12, 22, 16, 28, 18, 24, 14]
      .map(
        (h, i) =>
          `<rect x="${THUMB_W - 108 + i * 9}" y="${58 - h / 2}" width="5" height="${h}" rx="2.5" fill="${accentHex}" opacity="0.9"/>`
      )
      .join('');
    return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="topPod" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(6,10,20,0.7)"/>
          <stop offset="100%" stop-color="rgba(6,10,20,0)"/>
        </linearGradient>
        <linearGradient id="botPod" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(6,10,20,0)"/>
          <stop offset="30%" stop-color="rgba(6,10,20,0.74)"/>
          <stop offset="100%" stop-color="rgba(6,10,20,0.97)"/>
        </linearGradient>
        <radialGradient id="spotPod" cx="0.5" cy="${spotCy}" r="0.5">
          <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.25)}"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topPod)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botPod)"/>
      <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotPod)"/>
      ${splitSeamMarkup}
      ${pipMarkup}
      <rect x="38" y="42" width="6" height="32" rx="3" fill="${accentHex}"/>
      <text x="56" y="65" font-family="Noto Sans Display, sans-serif" font-size="20" font-weight="800" letter-spacing="2.4" fill="#F8FAFC">${safeKicker.slice(0, 18)}</text>
      ${waveBars}
      <rect x="36" y="${boxTop - 10}" width="${THUMB_W - 72}" height="${boxH + 20}" rx="18" fill="rgba(8,13,26,0.78)" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
      <rect x="36" y="${boxTop - 10}" width="7" height="${boxH + 20}" rx="3.5" fill="${accentHex}"/>
      <text x="52" y="${boxTop + 42}" font-family="Noto Serif Display, serif" font-size="96" font-weight="700" fill="${accentHex}" opacity="0.92">“</text>
    </svg>`);
  }

  // 'viral-pop' (Creator Power Banner + Spotlight + Skewed Accent Ribbons)
  const ribbonW = Math.min(390, 96 + safeKicker.slice(0, 18).length * 16);
  return Buffer.from(`<svg width="${THUMB_W}" height="${THUMB_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="topViral" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(5,8,20,0.7)"/>
        <stop offset="100%" stop-color="rgba(5,8,20,0)"/>
      </linearGradient>
      <linearGradient id="botViral" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(5,8,20,0)"/>
        <stop offset="30%" stop-color="rgba(5,8,20,0.72)"/>
        <stop offset="100%" stop-color="rgba(5,8,20,0.97)"/>
      </linearGradient>
      <radialGradient id="spotViral" cx="0.5" cy="${spotCy}" r="0.54">
        <stop offset="0%" stop-color="${hexToRgba(accentHex, 0.36)}"/>
        <stop offset="100%" stop-color="rgba(5,8,20,0)"/>
      </radialGradient>
    </defs>
    <rect x="0" y="0" width="${THUMB_W}" height="${topGradEnd}" fill="url(#topViral)"/>
    <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#botViral)"/>
    <rect x="0" y="${botGradStart}" width="${THUMB_W}" height="${THUMB_H - botGradStart}" fill="url(#spotViral)"/>
    ${splitSeamMarkup}
    ${pipMarkup}
    <!-- Bold Skewed Top Banner with Drop Shadow -->
    <polygon points="0,0 ${ribbonW + 10},0 ${ribbonW - 36},68 0,68" fill="rgba(0,0,0,0.65)"/>
    <polygon points="0,0 ${ribbonW},0 ${ribbonW - 44},62 0,62" fill="${accentHex}"/>
    <text x="26" y="40" font-family="Noto Sans Display, sans-serif" font-size="22" font-weight="900" letter-spacing="1.6" fill="#060913">${safeKicker.slice(0, 18)}</text>
    <!-- Glowing Accent Pill Behind Headline Lower Edge -->
    <rect x="160" y="${boxTop + boxH + 6}" width="${THUMB_W - 320}" height="8" rx="4" fill="${accentHex}"/>
    <rect x="220" y="${boxTop + boxH + 8}" width="${THUMB_W - 440}" height="4" rx="2" fill="#FFFFFF" opacity="0.88"/>
  </svg>`);
}

function splitHeadlineIntoTwoLines(text: string): { line1: string; line2: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 2) {
    return { line1: words.join(' '), line2: '' };
  }
  const mid = Math.ceil(words.length / 2);
  return {
    line1: words.slice(0, mid).join(' '),
    line2: words.slice(mid).join(' '),
  };
}

async function renderHeadlineLayer(params: {
  text: string;
  style: Exclude<ThumbnailVibeStyle, 'auto'>;
  accentHex: string;
}): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  textWidth: number;
  textHeight: number;
  pad: number;
}> {
  const { text, style, accentHex } = params;
  const rtl = hasArabicScript(text);
  const { line1, line2 } = splitHeadlineIntoTwoLines(text);

  const fontFamily = rtl
    ? 'Noto Kufi Arabic Bold'
    : style === 'cinematic-editorial'
    ? 'Noto Serif Display Bold'
    : 'Noto Sans Display Heavy';

  const fontSize = line2 ? 43 : 49;
  const primaryFg = '#FFFFFF';
  const secondaryFg = accentHex;

  const buildMarkup = (c1: string, c2: string): string =>
    line2
      ? `<span font="${fontFamily} ${fontSize}" foreground="${c1}">${escapePango(
          line1
        )}</span>\n<span font="${fontFamily} ${fontSize + 4}" foreground="${c2}">${escapePango(
          line2
        )}</span>`
      : `<span font="${fontFamily} ${fontSize}" foreground="${c1}">${escapePango(line1)}</span>`;

  const maxW = 610;
  const renderTextPng = async (
    markup: string,
    maxH = 265,
    targetW = maxW
  ): Promise<{ buf: Buffer; w: number; h: number }> => {
    let img = sharp({
      text: {
        text: markup,
        rgba: true,
        dpi: 150,
        width: maxW,
        align: 'center',
      },
    });
    const meta = await img.metadata();
    const rawW = Math.max(1, meta.width ?? 560);
    const rawH = Math.max(1, meta.height ?? 140);
    if (rawW > targetW || rawH > maxH) {
      const scale = Math.min(targetW / rawW, maxH / rawH);
      const fitW = Math.max(1, Math.floor(rawW * scale));
      const fitH = Math.max(1, Math.floor(rawH * scale));
      img = img.resize(fitW, fitH, { fit: 'inside' });
    }
    const buf = await img.png().toBuffer();
    const finalMeta = await sharp(buf).metadata();
    return {
      buf,
      w: Math.max(1, finalMeta.width ?? targetW),
      h: Math.max(1, finalMeta.height ?? maxH),
    };
  };

  const fg = await renderTextPng(buildMarkup(primaryFg, secondaryFg));
  const [ink, glow] = await Promise.all([
    renderTextPng(buildMarkup('#05070E', '#05070E'), fg.h, fg.w),
    renderTextPng(buildMarkup(accentHex, accentHex), fg.h, fg.w),
  ]);

  const ensureSameSize = async (layer: { buf: Buffer; w: number; h: number }): Promise<Buffer> => {
    if (layer.w === fg.w && layer.h === fg.h) return layer.buf;
    return sharp(layer.buf).resize(fg.w, fg.h, { fit: 'fill' }).png().toBuffer();
  };

  const [inkBuf, glowBuf] = await Promise.all([ensureSameSize(ink), ensureSameSize(glow)]);

  const pad = 36;
  const w = fg.w;
  const h = fg.h;
  const canvasW = w + pad * 2;
  const canvasH = h + pad * 2;

  // Ambient colored glow + soft heavy drop shadow
  const [glowBlurred, dropBlurred] = await Promise.all([
    sharp(glowBuf)
      .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .blur(13)
      .png()
      .toBuffer(),
    sharp(inkBuf)
      .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .blur(8)
      .png()
      .toBuffer(),
  ]);

  const outlineRadius = style === 'cinematic-editorial' || style === 'lifestyle-warm' ? 2 : 4;
  const strokeOffsets: Array<[number, number]> = [
    [-outlineRadius, -outlineRadius],
    [0, -outlineRadius],
    [outlineRadius, -outlineRadius],
    [-outlineRadius, 0],
    [outlineRadius, 0],
    [-outlineRadius, outlineRadius],
    [0, outlineRadius],
    [outlineRadius, outlineRadius],
  ];

  // Solid 3D extrusion steps below the stroke
  const extrudeSteps: Array<[number, number]> =
    style === 'cinematic-editorial'
      ? [[2, 3]]
      : [
          [2, 3],
          [4, 5],
          [6, 7],
        ];

  const layers: OverlayOptions[] = [
    { input: glowBlurred, top: 0, left: 0 },
    { input: dropBlurred, top: 7, left: 3 },
    ...extrudeSteps.map(([dx, dy]) => ({ input: inkBuf, top: pad + dy, left: pad + dx })),
    ...strokeOffsets.map(([dx, dy]) => ({ input: inkBuf, top: pad + dy, left: pad + dx })),
    { input: fg.buf, top: pad, left: pad },
  ];

  const combined = await sharp({
    create: { width: canvasW, height: canvasH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(layers)
    .png()
    .toBuffer();

  return {
    buffer: combined,
    width: canvasW,
    height: canvasH,
    textWidth: w,
    textHeight: h,
    pad,
  };
}

async function renderEmojiSticker(
  emoji: string,
  sizePt: number,
  angleDeg: number
): Promise<{ buffer: Buffer; width: number; height: number }> {
  let rendered = await sharp({
    text: {
      text: `<span font="Noto Color Emoji ${sizePt}">${escapePango(emoji)}</span>`,
      rgba: true,
      dpi: 150,
    },
  })
    .rotate(angleDeg, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  let meta = await sharp(rendered).metadata();
  let ew = meta.width ?? 90;
  let eh = meta.height ?? 90;
  if (ew > 220 || eh > 220) {
    rendered = await sharp(rendered).resize(220, 220, { fit: 'inside' }).png().toBuffer();
    meta = await sharp(rendered).metadata();
    ew = meta.width ?? 90;
    eh = meta.height ?? 90;
  }
  const pad = 16;
  const cw = ew + pad * 2;
  const ch = eh + pad * 2;

  const alpha = await sharp(rendered).ensureAlpha().extractChannel('alpha').toBuffer();
  const [whiteSil, blackSil] = await Promise.all([
    sharp({ create: { width: ew, height: eh, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .joinChannel(alpha)
      .png()
      .toBuffer(),
    sharp({ create: { width: ew, height: eh, channels: 3, background: { r: 6, g: 9, b: 19 } } })
      .joinChannel(alpha)
      .png()
      .toBuffer(),
  ]);

  const dropShadow = await sharp(blackSil)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .blur(7)
    .png()
    .toBuffer();

  const ring = 4;
  const ringOffsets: Array<[number, number]> = [
    [-ring, -ring],
    [0, -ring],
    [ring, -ring],
    [-ring, 0],
    [ring, 0],
    [-ring, ring],
    [0, ring],
    [ring, ring],
  ];

  const buffer = await sharp({
    create: { width: cw, height: ch, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      { input: dropShadow, top: 5, left: 3 },
      ...ringOffsets.map(([dx, dy]) => ({ input: whiteSil, top: pad + dy, left: pad + dx })),
      { input: rendered, top: pad, left: pad },
    ])
    .png()
    .toBuffer();

  return { buffer, width: cw, height: ch };
}

export async function generateHighlightThumbnail(params: {
  projectId: string;
  highlight: HighlightRecord;
  sourcePath?: string | null;
  sources?: ProjectSourceVideo[];
  scenes?: SceneKeyframe[];
  projectBrief?: string;
  durationFallback?: number;
}): Promise<{
  thumbnailPath: string;
  thumbnailUrl: string;
  thumbnailText: string;
  thumbnailEmojis: string[];
  thumbnailStyle: Exclude<ThumbnailVibeStyle, 'auto'>;
  thumbnailTimestamp: number;
}> {
  const { projectId, highlight, sourcePath, sources, scenes, projectBrief, durationFallback } = params;

  const resolvedStyle = resolveThumbnailStyle(highlight, projectBrief);
  const fallbackAccentByStyle: Record<Exclude<ThumbnailVibeStyle, 'auto'>, string> = {
    'viral-pop': '#FACC15',
    'lifestyle-warm': '#FB7185',
    'cinematic-editorial': '#F59E0B',
    'comedy-sticker': '#FACC15',
    'tech-neon': '#38BDF8',
    'podcast-quote': '#38BDF8',
  };
  const accentHex = normalizeHexColor(highlight.highlightColor, fallbackAccentByStyle[resolvedStyle]);
  const { text: coverText, emojis } = deriveFallbackThumbnailCopy(
    highlight,
    resolvedStyle,
    projectBrief
  );

  const framePick = resolveBestThumbnailFrame({
    highlight,
    sourcePath,
    sources,
    scenes,
    durationFallback,
  });

  const framing = resolveCoverFraming(highlight, framePick.timestamp, projectBrief);

  const rawBaseFrame = await extractCleanVerticalFrameBuffer({
    projectId,
    highlightId: highlight.id,
    videoPath: framePick.videoPath,
    timestamp: framePick.timestamp,
    cropMode: highlight.cropMode,
    style: resolvedStyle,
    framing,
    sceneFallbackUrl: framePick.sceneFallbackUrl,
    accentHex,
  });

  const baseMeta = await sharp(rawBaseFrame).metadata();
  const baseFrame =
    baseMeta.width === THUMB_W && baseMeta.height === THUMB_H
      ? rawBaseFrame
      : await sharp(rawBaseFrame).resize(THUMB_W, THUMB_H, { fit: 'cover' }).png().toBuffer();

  const headlineLayer = await renderHeadlineLayer({
    text: coverText,
    style: resolvedStyle,
    accentHex,
  });

  const fittedHeadlineBuf =
    headlineLayer.width <= THUMB_W && headlineLayer.height <= THUMB_H
      ? headlineLayer.buffer
      : await sharp(headlineLayer.buffer)
          .resize(THUMB_W - 24, THUMB_H - 24, { fit: 'inside' })
          .png()
          .toBuffer();
  const fittedHeadlineMeta =
    fittedHeadlineBuf === headlineLayer.buffer
      ? { width: headlineLayer.width, height: headlineLayer.height }
      : await sharp(fittedHeadlineBuf).metadata();
  const finalHeadlineW = Math.min(THUMB_W, fittedHeadlineMeta.width ?? headlineLayer.width);
  const finalHeadlineH = Math.min(THUMB_H, fittedHeadlineMeta.height ?? headlineLayer.height);

  const headlineTextTopY = Math.max(820, Math.min(1065, THUMB_H - headlineLayer.textHeight - 130));
  const headlineLeft = Math.max(
    0,
    Math.min(THUMB_W - finalHeadlineW, Math.round((THUMB_W - finalHeadlineW) / 2))
  );
  const headlineTop = Math.max(
    0,
    Math.min(THUMB_H - finalHeadlineH, headlineTextTopY - headlineLayer.pad)
  );

  const svgOverlay = buildVibeSvgOverlay({
    style: resolvedStyle,
    accentHex,
    categoryLabel: highlight.categoryName || 'HIGHLIGHT',
    textBoxHeight: headlineLayer.textHeight,
    headlineTopY: headlineTextTopY,
    cropMode: highlight.cropMode,
    framing,
  });

  const composites: OverlayOptions[] = [
    { input: svgOverlay, top: 0, left: 0 },
    {
      input: fittedHeadlineBuf,
      top: headlineTop,
      left: headlineLeft,
    },
  ];

  // Place 1-3 die-cut sticker emojis cleanly outside facecam & PiP zones
  const isSplitScreen = highlight.cropMode === 'split-screen';
  const isPipFocus = highlight.cropMode === 'pip-focus';
  const emojiPlacements = isSplitScreen
    ? [
        { top: 28, left: THUMB_W - 126, size: 46, angle: 12 },
        { top: Math.max(framing.seamY + 26, headlineTextTopY - 78), left: 32, size: 46, angle: -12 },
        { top: Math.min(THUMB_H - 130, headlineTextTopY + headlineLayer.textHeight - 16), left: THUMB_W - 132, size: 44, angle: 10 },
      ]
    : isPipFocus
    ? [
        { top: 36, left: THUMB_W - 126, size: 46, angle: 11 },
        { top: Math.max(745, headlineTextTopY - 76), left: 36, size: 46, angle: -12 },
        { top: Math.min(THUMB_H - 130, headlineTextTopY + headlineLayer.textHeight - 16), left: THUMB_W - 132, size: 44, angle: 10 },
      ]
    : [
        { top: 96, left: THUMB_W - 144, size: 50, angle: 12 },
        { top: Math.max(750, headlineTextTopY - 76), left: 40, size: 48, angle: -12 },
        { top: Math.min(THUMB_H - 130, headlineTextTopY + headlineLayer.textHeight - 16), left: THUMB_W - 136, size: 44, angle: 10 },
      ];

  const stickerCount =
    resolvedStyle === 'cinematic-editorial' ? Math.min(2, emojis.length) : emojis.length;

  for (let i = 0; i < stickerCount; i++) {
    const slot = emojiPlacements[i];
    if (!slot) break;
    try {
      const renderedEmoji = await renderEmojiSticker(emojis[i], slot.size, slot.angle);
      const safeLeft = Math.max(12, Math.min(THUMB_W - renderedEmoji.width - 12, slot.left));
      const safeTop = Math.max(18, Math.min(THUMB_H - renderedEmoji.height - 18, slot.top));
      composites.push({ input: renderedEmoji.buffer, top: safeTop, left: safeLeft });
    } catch {
      // Skip individual emoji on unexpected font glitch without failing whole thumbnail
    }
  }

  const thumbsDir = resolveSafePath(PROJECTS_DIR, projectId, 'thumbnails');
  fs.mkdirSync(thumbsDir, { recursive: true });
  const filename = `${highlight.id}.jpg`;
  const outPath = resolveSafePath(thumbsDir, filename);

  await sharp(baseFrame)
    .composite(composites)
    .jpeg({ quality: 92, mozjpeg: true })
    .toFile(outPath);

  return {
    thumbnailPath: outPath,
    thumbnailUrl: `/api/projects/${encodeURIComponent(projectId)}/thumbnails/${encodeURIComponent(
      filename
    )}?v=${Date.now()}`,
    thumbnailText: coverText,
    thumbnailEmojis: emojis,
    thumbnailStyle: resolvedStyle,
    thumbnailTimestamp: framePick.timestamp,
  };
}

export async function generateProjectHighlightThumbnails(params: {
  projectId: string;
  highlights: HighlightRecord[];
  sourcePath?: string | null;
  sources?: ProjectSourceVideo[];
  scenes?: SceneKeyframe[];
  projectBrief?: string;
  durationFallback?: number;
  onEachComplete?: (
    highlightId: string,
    result: Awaited<ReturnType<typeof generateHighlightThumbnail>>
  ) => void;
}): Promise<HighlightRecord[]> {
  const {
    projectId,
    highlights,
    sourcePath,
    sources,
    scenes,
    projectBrief,
    durationFallback,
    onEachComplete,
  } = params;

  const updated = [...highlights];
  const CONCURRENCY = 3;
  let cursor = 0;

  const workers = Array.from({ length: Math.min(CONCURRENCY, updated.length) }, async () => {
    while (cursor < updated.length) {
      const idx = cursor++;
      const hl = updated[idx];
      try {
        const res = await generateHighlightThumbnail({
          projectId,
          highlight: hl,
          sourcePath,
          sources,
          scenes,
          projectBrief,
          durationFallback,
        });
        updated[idx] = {
          ...hl,
          thumbnailUrl: res.thumbnailUrl,
          thumbnailText: res.thumbnailText,
          thumbnailEmojis: res.thumbnailEmojis,
          thumbnailStyle: res.thumbnailStyle,
          thumbnailTimestamp: res.thumbnailTimestamp,
        };
        onEachComplete?.(hl.id, res);
      } catch (err) {
        console.warn(`[ThumbnailAgent] Failed for highlight ${hl.id}:`, err);
      }
    }
  });

  await Promise.all(workers);
  return updated;
}
