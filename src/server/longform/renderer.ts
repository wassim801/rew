import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  LongFormCameraMotion,
  LongFormChapter,
  LongFormExportPack,
  LongFormProject,
  LongFormQCReport,
  LongFormResolution,
  LongFormScene,
  SceneImageTransition,
} from '../../types/longForm';
import { ensureBgmTrack } from '../audio/bgmGenerator';
import {
  LONG_EXPORTS_DIR,
  LONG_PROJECTS_DIR,
  resolveSafePath,
  slugify,
  type LongFormChapterInternal,
  type LongFormSceneInternal,
} from '../db';
import { probeVideoMetadata } from '../agents/videoIngestionAgent';
import {
  normalizeChaptersText,
  validateYouTubeChapters,
} from '../agents/youtubeIntelligenceAgent';

const execFileAsync = promisify(execFile);

const VALID_XFADE_NAMES = new Set<string>([
  'fade',
  'dissolve',
  'smoothleft',
  'smoothright',
  'wipeleft',
  'wiperight',
  'circleopen',
  'circlecrop',
]);

function normalizeXfadeName(name?: string | null): SceneImageTransition {
  if (name === 'zoomin') return 'circlecrop';
  if (name && VALID_XFADE_NAMES.has(name)) {
    return name as SceneImageTransition;
  }
  return 'fade';
}

function getDims(resolution: LongFormResolution): { width: number; height: number } {
  if (resolution === '1280x720') return { width: 1280, height: 720 };
  if (resolution === '1080x1920') return { width: 1080, height: 1920 };
  return { width: 1920, height: 1080 };
}

function buildMotionFilter(params: {
  motion: LongFormCameraMotion;
  width: number;
  height: number;
  durationSec: number;
  addFades?: boolean;
}): string {
  const { motion, width, height, durationSec, addFades = true } = params;
  const fps = 30;
  const totalFrames = Math.max(30, Math.ceil(durationSec * fps));
  const fadeOutStart = Math.max(0.2, durationSec - 0.25).toFixed(2);
  const fadeFilter = addFades
    ? `fade=t=in:st=0:d=0.22,fade=t=out:st=${fadeOutStart}:d=0.22,format=yuv420p,setsar=1,settb=AVTB`
    : `format=yuv420p,setsar=1,settb=AVTB`;

  if (motion === 'pan-left' || motion === 'pan-right') {
    const overW = Math.round(width * 1.14);
    const overH = Math.round(height * 1.14);
    const travel = overW - width;
    const xExpr =
      motion === 'pan-right'
        ? `round(${travel}*(n/${totalFrames}))`
        : `round(${travel}*(1-n/${totalFrames}))`;
    return `scale=${overW}:${overH}:flags=bicubic,crop=${width}:${height}:x='${xExpr}':y='(ih-oh)/2',${fadeFilter}`;
  }

  if (motion === 'zoom-in') {
    return `scale=${Math.round(width * 1.16)}:${Math.round(
      height * 1.16
    )}:flags=bicubic,zoompan=z='min(1.0+0.11*(on/${totalFrames}),1.13)':d=${totalFrames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${fps},${fadeFilter}`;
  }

  if (motion === 'zoom-out') {
    return `scale=${Math.round(width * 1.16)}:${Math.round(
      height * 1.16
    )}:flags=bicubic,zoompan=z='max(1.11-0.11*(on/${totalFrames}),1.0)':d=${totalFrames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${fps},${fadeFilter}`;
  }

  return `scale=${width}:${height}:flags=bicubic,${fadeFilter}`;
}

async function renderMultiBeatVisualTrack(params: {
  beats: Array<{
    imagePath: string;
    durationSec: number;
    cameraMotion: LongFormCameraMotion;
    transition: SceneImageTransition;
  }>;
  totalDurationSec: number;
  width: number;
  height: number;
  audioPath: string;
  outPath: string;
}): Promise<void> {
  const { beats, totalDurationSec, width, height, audioPath, outPath } = params;
  const n = beats.length;
  // Normalize beat durations to match totalDurationSec exactly
  const rawSum = beats.reduce((acc, b) => acc + Math.max(1.2, b.durationSec), 0) || totalDurationSec;
  const scaledDurs = beats.map((b) => Math.max(1.2, (Math.max(1.2, b.durationSec) / rawSum) * totalDurationSec));
  const minDur = Math.min(...scaledDurs);
  const transDur = Number(Math.min(0.55, Math.max(0.22, minDur * 0.25)).toFixed(3));

  const inputs: string[] = [];
  const filterParts: string[] = [];

  for (let i = 0; i < n; i++) {
    const b = beats[i];
    const clipLen = Number((scaledDurs[i] + (i < n - 1 ? transDur : 0)).toFixed(3));
    const usesZoompan = b.cameraMotion === 'zoom-in' || b.cameraMotion === 'zoom-out';
    if (usesZoompan) {
      inputs.push('-i', b.imagePath);
    } else {
      inputs.push('-loop', '1', '-framerate', '30', '-t', clipLen.toFixed(3), '-i', b.imagePath);
    }
    const motion = buildMotionFilter({
      motion: b.cameraMotion,
      width,
      height,
      durationSec: clipLen,
      addFades: false,
    });
    filterParts.push(`[${i}:v]${motion},trim=duration=${clipLen.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
  }

  let currentLabel = '[v0]';
  let cumulativeOffset = 0;
  for (let i = 1; i < n; i++) {
    cumulativeOffset += scaledDurs[i - 1];
    const offsetStr = Math.max(0.1, cumulativeOffset).toFixed(3);
    const txName = normalizeXfadeName(beats[i].transition);
    const nextLabel = i === n - 1 ? '[vfinal]' : `[vx${i}]`;
    filterParts.push(
      `${currentLabel}[v${i}]xfade=transition=${txName}:duration=${transDur.toFixed(3)}:offset=${offsetStr}${nextLabel}`
    );
    currentLabel = nextLabel;
  }

  // Audio input is at index n
  inputs.push('-i', audioPath);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-nostats',
      '-loglevel',
      'error',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      n === 1 ? '[v0]' : '[vfinal]',
      '-map',
      `${n}:a`,
      '-af',
      `aresample=48000,apad=whole_dur=${totalDurationSec.toFixed(3)}`,
      '-t',
      totalDurationSec.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '21',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { maxBuffer: 40 * 1024 * 1024 }
  );
}

export async function renderLongSceneClip(params: {
  projectId: string;
  scene: LongFormSceneInternal;
  resolution: LongFormResolution;
}): Promise<{ renderPath: string; renderUrl: string; clipDurationSec: number }> {
  const { projectId, scene, resolution } = params;
  if (!scene.audioPath || !fs.existsSync(scene.audioPath)) {
    throw new Error(`Missing narration audio for scene ${scene.id}`);
  }

  const rendersDir = resolveSafePath(LONG_PROJECTS_DIR, projectId, 'scene_renders');
  fs.mkdirSync(rendersDir, { recursive: true });
  const filename = `scene_${scene.id}.mp4`;
  const outPath = resolveSafePath(rendersDir, filename);

  const { width, height } = getDims(resolution);
  const durationSec = Math.max(1.2, scene.audioDurationSec || 4);

  // Use multi-image caption-synced beats with smooth FFmpeg xfade transitions when available!
  const validBeats = (scene.visualBeats ?? []).filter(
    (b) => b.imagePath && fs.existsSync(b.imagePath)
  ) as Array<{
    imagePath: string;
    durationSec: number;
    cameraMotion: LongFormCameraMotion;
    transition: SceneImageTransition;
  }>;

  if (validBeats.length >= 2) {
    try {
      await renderMultiBeatVisualTrack({
        beats: validBeats,
        totalDurationSec: durationSec,
        width,
        height,
        audioPath: scene.audioPath,
        outPath,
      });
      const meta = await probeVideoMetadata(outPath);
      return {
        renderPath: outPath,
        renderUrl: `/api/long-form/files/${encodeURIComponent(
          projectId
        )}/scene_renders/${encodeURIComponent(filename)}`,
        clipDurationSec: meta.duration,
      };
    } catch (err) {
      console.warn(`[LongForm] Multi-beat xfade render fallback on ${scene.id}:`, err);
    }
  }

  const singleVisualPath =
    validBeats[0]?.imagePath ||
    (scene.visualAssetPath && fs.existsSync(scene.visualAssetPath) ? scene.visualAssetPath : null);
  if (!singleVisualPath) {
    throw new Error(`Missing visual asset for scene ${scene.id}`);
  }

  const vf = buildMotionFilter({
    motion: scene.cameraMotion,
    width,
    height,
    durationSec,
    addFades: validBeats.length === 0,
  });

  const usesZoompan = scene.cameraMotion === 'zoom-in' || scene.cameraMotion === 'zoom-out';
  const videoInputArgs = usesZoompan
    ? ['-i', singleVisualPath]
    : ['-loop', '1', '-framerate', '30', '-t', durationSec.toFixed(3), '-i', singleVisualPath];

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-nostats',
      '-loglevel',
      'error',
      ...videoInputArgs,
      '-i',
      scene.audioPath,
      '-vf',
      vf,
      '-af',
      `aresample=48000,apad=whole_dur=${durationSec.toFixed(3)}`,
      '-t',
      durationSec.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '21',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { maxBuffer: 25 * 1024 * 1024 }
  );

  const meta = await probeVideoMetadata(outPath);
  return {
    renderPath: outPath,
    renderUrl: `/api/long-form/files/${encodeURIComponent(
      projectId
    )}/scene_renders/${encodeURIComponent(filename)}`,
    clipDurationSec: meta.duration,
  };
}

interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function splitSubtitleLines(text: string, maxChars = 64): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const cues: string[] = [];
  let curr: string[] = [];
  for (const w of words) {
    const next = [...curr, w].join(' ');
    if (curr.length >= 4 && next.length > maxChars) {
      cues.push(curr.join(' '));
      curr = [w];
    } else {
      curr.push(w);
    }
  }
  if (curr.length > 0) cues.push(curr.join(' '));
  return cues;
}

function formatSrtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const secInt = Math.floor(s % 60);
  const ms = Math.floor((s % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(secInt).padStart(
    2,
    '0'
  )},${String(ms).padStart(3, '0')}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

function formatAssTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const secInt = Math.floor(s % 60);
  const cs = Math.floor((s % 1) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(secInt).padStart(2, '0')}.${String(cs).padStart(
    2,
    '0'
  )}`;
}

function formatChapterTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(
      2,
      '0'
    )}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildSubtitleTracks(params: {
  scenes: LongFormSceneInternal[];
  sceneDurations: Map<string, number>;
  sceneStartOffsets?: Map<string, number>;
  languageCode: string;
  resolution: LongFormResolution;
}): {
  cues: SubtitleCue[];
  srt: string;
  vtt: string;
  ass: string;
} {
  const { scenes, sceneDurations, sceneStartOffsets, languageCode, resolution } = params;
  const cues: SubtitleCue[] = [];
  let cursor = 0;

  for (const sc of scenes) {
    const dur = Math.max(1, sceneDurations.get(sc.id) ?? sc.audioDurationSec ?? 4);
    const startBase = sceneStartOffsets?.get(sc.id) ?? cursor;
    const parts = splitSubtitleLines(sc.subtitleText || sc.narrationText, 62);
    const activeStart = startBase + 0.08;
    const activeEnd = startBase + Math.max(0.5, dur - 0.18);
    const activeSpan = Math.max(0.4, activeEnd - activeStart);
    const totalWeight = parts.reduce((acc, p) => acc + Math.max(3, p.length), 0) || 1;

    let innerCursor = activeStart;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const w = Math.max(3, p.length);
      const pieceDur = i === parts.length - 1 ? activeEnd - innerCursor : (activeSpan * w) / totalWeight;
      const start = Number(innerCursor.toFixed(3));
      const end = Number(Math.max(start + 0.35, innerCursor + pieceDur).toFixed(3));
      cues.push({ start, end, text: p });
      innerCursor = end;
    }
    cursor = startBase + dur;
  }

  const srt = cues
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`)
    .join('\n');

  const vtt = `WEBVTT\n\n${cues
    .map((c) => `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${c.text}\n`)
    .join('\n')}`;

  const { width, height } = getDims(resolution);
  const isArabic = languageCode.startsWith('ar');
  const fontName = isArabic ? 'Noto Sans Arabic' : 'Noto Sans';
  const fontSize = Math.round(height * 0.037);
  const marginV = Math.round(height * 0.06);

  const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&HCC090E1A,&HCC090E1A,-1,0,0,0,100,100,0,0,3,14,0,2,90,90,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const assEvents = cues.map((c) => {
    const esc = c.text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
    return `Dialogue: 0,${formatAssTime(c.start)},${formatAssTime(c.end)},Default,,0,0,0,,${esc}`;
  });

  return {
    cues,
    srt,
    vtt,
    ass: `${assHeader}\n${assEvents.join('\n')}\n`,
  };
}

async function concatMp4Files(inputPaths: string[], outPath: string): Promise<void> {
  if (inputPaths.length === 0) {
    throw new Error('No rendered clips available to concatenate.');
  }
  if (inputPaths.length === 1) {
    fs.copyFileSync(inputPaths[0], outPath);
    return;
  }

  const listPath = `${outPath}.concat.txt`;
  const lines = inputPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n');
  fs.writeFileSync(listPath, lines, 'utf-8');
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-nostats',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        outPath,
      ],
      { maxBuffer: 20 * 1024 * 1024 }
    );
  } finally {
    if (fs.existsSync(listPath)) fs.unlinkSync(listPath);
  }
}

async function concatMp4WithXfade(params: {
  inputPaths: string[];
  durations: number[];
  transitions?: SceneImageTransition[];
  outPath: string;
  overlapSec?: number;
}): Promise<{ usedXfade: boolean; overlapSec: number }> {
  const { inputPaths, durations, transitions, outPath, overlapSec = 0.42 } = params;
  if (inputPaths.length <= 1 || inputPaths.length > 16) {
    await concatMp4Files(inputPaths, outPath);
    return { usedXfade: false, overlapSec: 0 };
  }

  const minDur = Math.min(...durations.map((d) => Math.max(0.8, d)));
  const effOverlap = Number(Math.min(overlapSec, Math.max(0.18, minDur * 0.22)).toFixed(3));

  try {
    const args: string[] = ['-y', '-nostats', '-loglevel', 'error'];
    const filters: string[] = [];

    for (let i = 0; i < inputPaths.length; i++) {
      args.push('-i', inputPaths[i]);
      filters.push(`[${i}:v]format=yuv420p,setsar=1,settb=AVTB,fps=30[v${i}]`);
      filters.push(`[${i}:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`);
    }

    let curV = '[v0]';
    let curA = '[a0]';
    let accDur = durations[0];

    for (let i = 1; i < inputPaths.length; i++) {
      const offset = Math.max(0.1, accDur - effOverlap).toFixed(3);
      const txName = normalizeXfadeName(transitions?.[i - 1] ?? (i % 2 === 0 ? 'dissolve' : 'smoothleft'));
      const nextV = i === inputPaths.length - 1 ? '[vout]' : `[vx${i}]`;
      const nextA = i === inputPaths.length - 1 ? '[aout]' : `[ax${i}]`;
      filters.push(`${curV}[v${i}]xfade=transition=${txName}:duration=${effOverlap}:offset=${offset}${nextV}`);
      filters.push(`${curA}[a${i}]acrossfade=d=${effOverlap}:c1=tri:c2=tri${nextA}`);
      curV = nextV;
      curA = nextA;
      accDur = accDur + durations[i] - effOverlap;
    }

    args.push(
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outPath
    );

    await execFileAsync('ffmpeg', args, { maxBuffer: 45 * 1024 * 1024 });
    return { usedXfade: true, overlapSec: effOverlap };
  } catch (err) {
    console.warn('[LongForm] xfade concat fallback to stream copy:', err);
    await concatMp4Files(inputPaths, outPath);
    return { usedXfade: false, overlapSec: 0 };
  }
}

export async function assembleLongFormProject(params: {
  project: LongFormProject;
  chapters: LongFormChapterInternal[];
  scenes: LongFormSceneInternal[];
  onProgress?: (msg: string) => void;
}): Promise<{
  finalVideoPath: string;
  finalVideoUrl: string;
  srtPath: string;
  vttPath: string;
  chaptersText: string;
  chapterDurations: Map<string, { durationSec: number; videoPath: string; videoUrl: string }>;
  totalDurationSec: number;
}> {
  const { project, chapters, scenes, onProgress } = params;
  const projectDir = resolveSafePath(LONG_PROJECTS_DIR, project.id);
  const chaptersDir = resolveSafePath(projectDir, 'chapters');
  const masterDir = resolveSafePath(projectDir, 'master');
  fs.mkdirSync(chaptersDir, { recursive: true });
  fs.mkdirSync(masterDir, { recursive: true });

  const sceneDurations = new Map<string, number>();
  const sceneStartOffsets = new Map<string, number>();
  const chapterDurations = new Map<
    string,
    { durationSec: number; videoPath: string; videoUrl: string }
  >();
  const chapterPaths: string[] = [];
  const chapterActualDurs: number[] = [];
  const chapterTimestampLines: string[] = [];
  const chapterSceneLocalOffsets: Array<{ chScenes: LongFormSceneInternal[]; localStarts: number[] }> = [];
  const sceneTransitionsCycle: SceneImageTransition[] = ['fade', 'smoothleft', 'dissolve', 'smoothright', 'wipeleft'];
  let runningTimeSec = 0;

  for (const ch of chapters) {
    const chScenes = scenes.filter((s) => s.chapterId === ch.id);
    if (chScenes.length === 0) continue;

    const chScenePaths: string[] = [];
    const chSceneDurs: number[] = [];
    const chSceneTx: SceneImageTransition[] = [];
    for (let sIdx = 0; sIdx < chScenes.length; sIdx++) {
      const sc = chScenes[sIdx];
      if (!sc.renderPath || !fs.existsSync(sc.renderPath)) {
        throw new Error(`Missing rendered clip for scene ${sc.id} in chapter "${ch.title}"`);
      }
      const meta = await probeVideoMetadata(sc.renderPath);
      sceneDurations.set(sc.id, meta.duration);
      chScenePaths.push(sc.renderPath);
      chSceneDurs.push(meta.duration);
      const preferred =
        sc.transition === 'cut'
          ? 'fade'
          : sc.transition === 'dissolve'
          ? sceneTransitionsCycle[(ch.orderIndex + sIdx) % sceneTransitionsCycle.length]
          : 'fade';
      chSceneTx.push(preferred);
    }

    onProgress?.(`Blending Chapter ${ch.orderIndex + 1} with smooth transitions: ${ch.title}`);
    const chFilename = `chapter_${ch.orderIndex + 1}.mp4`;
    const chPath = resolveSafePath(chaptersDir, chFilename);
    const xfRes = await concatMp4WithXfade({
      inputPaths: chScenePaths,
      durations: chSceneDurs,
      transitions: chSceneTx,
      outPath: chPath,
      overlapSec: 0.42,
    });

    const localStarts: number[] = [];
    let chCursor = 0;
    for (let sIdx = 0; sIdx < chScenes.length; sIdx++) {
      localStarts.push(chCursor);
      chCursor += chSceneDurs[sIdx] - (sIdx < chScenes.length - 1 ? xfRes.overlapSec : 0);
    }
    chapterSceneLocalOffsets.push({ chScenes, localStarts });

    const chMeta = await probeVideoMetadata(chPath);
    const chDur = chMeta.duration;

    chapterPaths.push(chPath);
    chapterActualDurs.push(chDur);
    chapterDurations.set(ch.id, {
      durationSec: Number(chDur.toFixed(2)),
      videoPath: chPath,
      videoUrl: `/api/long-form/files/${encodeURIComponent(
        project.id
      )}/chapters/${encodeURIComponent(chFilename)}`,
    });
  }

  onProgress?.('Merging chapters into master timeline with cinematic crossfades');
  const masterVoicePath = resolveSafePath(masterDir, 'master_voice.mp4');
  const masterXf = await concatMp4WithXfade({
    inputPaths: chapterPaths,
    durations: chapterActualDurs,
    transitions: ['fade', 'dissolve', 'smoothleft', 'fade'],
    outPath: masterVoicePath,
    overlapSec: 0.45,
  });

  // Compute exact global start offsets accounting for inter-chapter AND inter-scene xfade overlaps
  let chIdxRendered = 0;
  for (const ch of chapters) {
    const chScenes = scenes.filter((s) => s.chapterId === ch.id);
    if (chScenes.length === 0) continue;
    const chStart = Math.max(0, runningTimeSec);
    chapterTimestampLines.push(`${formatChapterTimestamp(chStart)} ${ch.title}`);
    const localInfo = chapterSceneLocalOffsets[chIdxRendered];
    if (localInfo) {
      for (let i = 0; i < localInfo.chScenes.length; i++) {
        sceneStartOffsets.set(localInfo.chScenes[i].id, Number((chStart + localInfo.localStarts[i]).toFixed(3)));
      }
    }
    runningTimeSec +=
      chapterActualDurs[chIdxRendered] - (chIdxRendered < chapterPaths.length - 1 ? masterXf.overlapSec : 0);
    chIdxRendered++;
  }

  const masterVoiceMeta = await probeVideoMetadata(masterVoicePath);
  const masterDurStr = Math.max(1, masterVoiceMeta.duration).toFixed(3);

  // Build synchronized SRT, VTT, and ASS subtitle files locked to the xfade-adjusted timeline
  const tracks = buildSubtitleTracks({
    scenes,
    sceneDurations,
    sceneStartOffsets,
    languageCode: project.languageCode,
    resolution: project.resolution,
  });
  const srtPath = resolveSafePath(masterDir, 'subtitles.srt');
  const vttPath = resolveSafePath(masterDir, 'subtitles.vtt');
  const assPath = resolveSafePath(masterDir, 'subtitles.ass');
  fs.writeFileSync(srtPath, tracks.srt, 'utf-8');
  fs.writeFileSync(vttPath, tracks.vtt, 'utf-8');
  fs.writeFileSync(assPath, tracks.ass, 'utf-8');

  // Resolve BGM track (free procedural stereo loop)
  const resolvedMood =
    project.bgmMood !== 'auto'
      ? project.bgmMood
      : project.plan?.chapters[0]?.suggestedBgmMood ?? 'lofi-warm';
  const bgmPath = await ensureBgmTrack(resolvedMood);

  const finalFilename = 'final_video.mp4';
  const finalVideoPath = resolveSafePath(masterDir, finalFilename);

  onProgress?.('Mixing ducked background music, subtitles, and -14 LUFS loudness mastering');

  const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

  if (bgmPath && fs.existsSync(bgmPath)) {
    const filterParts: string[] = [
      // Duck BGM gently beneath spoken narration and normalize loudness
      `[1:a]atrim=0:${masterDurStr},volume=0.18,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[bgm_scaled]`,
      '[0:a]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=2[voice_main][voice_sc]',
      '[bgm_scaled][voice_sc]sidechaincompress=threshold=0.025:ratio=5:attack=35:release=320[bgm_ducked]',
      '[voice_main][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=2,loudnorm=I=-14:TP=-1.5:LRA=11[aout]',
    ];

    const args = ['-y', '-nostats', '-loglevel', 'error', '-i', masterVoicePath, '-stream_loop', '-1', '-i', bgmPath];

    if (project.burnSubtitles) {
      filterParts.push(`[0:v]subtitles='${escapedAss}'[vout]`);
      args.push(
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-t',
        masterDurStr,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        finalVideoPath
      );
    } else {
      args.push(
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '0:v',
        '-map',
        '[aout]',
        '-t',
        masterDurStr,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        finalVideoPath
      );
    }

    await execFileAsync('ffmpeg', args, { maxBuffer: 30 * 1024 * 1024 });
  } else {
    const args = ['-y', '-nostats', '-loglevel', 'error', '-i', masterVoicePath];
    if (project.burnSubtitles) {
      args.push(
        '-vf',
        `subtitles='${escapedAss}'`,
        '-af',
        'loudnorm=I=-14:TP=-1.5:LRA=11',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p'
      );
    } else {
      args.push('-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11');
    }
    args.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalVideoPath);
    await execFileAsync('ffmpeg', args, { maxBuffer: 30 * 1024 * 1024 });
  }

  const finalMeta = await probeVideoMetadata(finalVideoPath);
  return {
    finalVideoPath,
    finalVideoUrl: `/api/long-form/files/${encodeURIComponent(
      project.id
    )}/master/${encodeURIComponent(finalFilename)}`,
    srtPath,
    vttPath,
    chaptersText: chapterTimestampLines.join('\n'),
    chapterDurations,
    totalDurationSec: finalMeta.duration,
  };
}

export async function validateLongFormOutput(params: {
  finalVideoPath: string;
  chapters: LongFormChapter[];
  scenes: LongFormScene[];
  resolution: LongFormResolution;
}): Promise<LongFormQCReport> {
  const { finalVideoPath, chapters, scenes, resolution } = params;
  const checks: LongFormQCReport['checks'] = [];

  if (!fs.existsSync(finalVideoPath)) {
    return {
      passed: false,
      checkedAt: new Date().toISOString(),
      totalDurationSec: 0,
      expectedDurationSec: 0,
      chapterCount: chapters.length,
      sceneCount: scenes.length,
      resolution,
      hasAudioStream: false,
      hasVideoStream: false,
      checks: [{ name: 'Final File Integrity', status: 'fail', detail: 'Final MP4 file missing on disk.' }],
    };
  }

  const meta = await probeVideoMetadata(finalVideoPath);
  const expectedDurationSec = scenes.reduce((acc, s) => acc + (s.audioDurationSec || 0), 0);
  const dims = getDims(resolution);

  checks.push({
    name: 'Video Stream & Resolution',
    status: meta.width === dims.width && meta.height === dims.height ? 'pass' : 'warn',
    detail: `${meta.width}×${meta.height} (${meta.videoCodec} @ ${meta.fps} fps)`,
  });

  checks.push({
    name: 'Audio Track Presence',
    status: meta.hasAudio ? 'pass' : 'fail',
    detail: meta.hasAudio ? `Stereo AAC (${meta.audioCodec})` : 'No audio stream detected.',
  });

  const drift = Math.abs(meta.duration - expectedDurationSec);
  checks.push({
    name: 'Narration & Visual Sync',
    status: meta.duration > 1 && drift <= Math.max(4, scenes.length * 0.5) ? 'pass' : 'fail',
    detail: `Final duration ${meta.duration.toFixed(1)}s vs scene sum ${expectedDurationSec.toFixed(1)}s`,
  });

  const missingScenes = scenes.filter(
    (s) => s.audioStatus !== 'completed' || s.visualStatus !== 'completed' || s.renderStatus !== 'completed'
  ).length;
  checks.push({
    name: 'Scene Completeness',
    status: missingScenes === 0 ? 'pass' : 'fail',
    detail:
      missingScenes === 0
        ? `All ${scenes.length} scenes across ${chapters.length} chapters verified.`
        : `${missingScenes} scene(s) incomplete.`,
  });

  const passed = checks.every((c) => c.status !== 'fail');
  return {
    passed,
    checkedAt: new Date().toISOString(),
    totalDurationSec: meta.duration,
    expectedDurationSec: Number(expectedDurationSec.toFixed(2)),
    chapterCount: chapters.length,
    sceneCount: scenes.length,
    resolution: `${meta.width}x${meta.height}`,
    hasAudioStream: meta.hasAudio,
    hasVideoStream: true,
    checks,
  };
}

export async function packageLongFormExports(params: {
  project: LongFormProject;
  chapters: LongFormChapter[];
  scenes: LongFormScene[];
  finalVideoPath: string;
  thumbnailPath: string | null;
  srtPath: string;
  vttPath: string;
  chaptersText: string;
  qcReport: LongFormQCReport;
  seo: {
    youtubeTitle: string;
    alternativeTitles: string[];
    description: string;
    tags: string[];
    thumbnailText: string;
    thumbnailBadge?: string;
    thumbnailEmojis: string[];
    thumbnailInsights?: import('../../types/longForm').ThumbnailInsights | null;
  };
  commentStrategy?: import('../../types/studio').CommentStrategy | null;
}): Promise<LongFormExportPack> {
  const { project, chapters, scenes, finalVideoPath, thumbnailPath, srtPath, vttPath, chaptersText, qcReport, seo, commentStrategy } =
    params;

  const folderName = `${slugify(seo.youtubeTitle || project.title)}_${project.id}`;
  const outDir = resolveSafePath(LONG_EXPORTS_DIR, folderName);
  fs.mkdirSync(outDir, { recursive: true });

  const outMp4 = resolveSafePath(outDir, 'final-video.mp4');
  const outSrt = resolveSafePath(outDir, 'subtitles.srt');
  const outVtt = resolveSafePath(outDir, 'subtitles.vtt');
  const outThumb = resolveSafePath(outDir, 'thumbnail.jpg');
  const outScriptMd = resolveSafePath(outDir, 'script.md');
  const outMetaJson = resolveSafePath(outDir, 'youtube-metadata.json');
  const outReportJson = resolveSafePath(outDir, 'production-report.json');

  fs.copyFileSync(finalVideoPath, outMp4);
  fs.copyFileSync(srtPath, outSrt);
  fs.copyFileSync(vttPath, outVtt);

  let hasThumb = false;
  if (thumbnailPath && fs.existsSync(thumbnailPath)) {
    fs.copyFileSync(thumbnailPath, outThumb);
    hasThumb = true;
  }

  const normalizedChaptersText = normalizeChaptersText(chaptersText);
  const chapterValidation = validateYouTubeChapters(
    normalizedChaptersText,
    qcReport.totalDurationSec
  );

  const scriptMarkdown = [
    `# ${seo.youtubeTitle}`,
    ``,
    `- Language: ${project.languageCode}`,
    `- Voice: ${project.voiceName}`,
    `- Style: ${project.plan?.resolvedVisualStyle ?? project.visualStyle}`,
    `- Duration: ${qcReport.totalDurationSec.toFixed(1)}s`,
    ``,
    `## Chapters`,
    normalizedChaptersText,
    ``,
    ...chapters.map((ch) => {
      const chScenes = scenes.filter((s) => s.chapterId === ch.id);
      return [
        `## Chapter ${ch.orderIndex + 1}: ${ch.title}`,
        ch.summary ? `> ${ch.summary}` : '',
        '',
        ch.scriptText || chScenes.map((s) => s.narrationText).join(' '),
        '',
      ].join('\n');
    }),
  ].join('\n');
  fs.writeFileSync(outScriptMd, scriptMarkdown, 'utf-8');

  const metaPayload = {
    youtubeTitle: seo.youtubeTitle,
    alternativeTitles: seo.alternativeTitles,
    description: seo.description,
    tags: seo.tags,
    chaptersText: normalizedChaptersText,
    chapterValidation,
    thumbnailText: seo.thumbnailText,
    thumbnailBadge: seo.thumbnailBadge ?? seo.thumbnailInsights?.activeBadge ?? undefined,
    thumbnailEmojis: seo.thumbnailEmojis,
    thumbnailInsights: seo.thumbnailInsights ?? null,
    commentStrategy: commentStrategy ?? null,
    researchSources: project.research?.researchedSources ?? [],
    knowledgeDisclaimer: project.research?.knowledgeDisclaimer ?? '',
  };
  fs.writeFileSync(outMetaJson, JSON.stringify(metaPayload, null, 2), 'utf-8');

  const reportPayload = {
    projectId: project.id,
    title: project.title,
    plan: project.plan,
    retentionStrategy: project.retentionStrategy ?? 'auto',
    retentionPlan: project.retentionPlan ?? null,
    retentionSummary: project.retentionSummary ?? null,
    captionImageBeatsCount: scenes.reduce((acc, s) => acc + (s.visualBeats?.length ?? 0), 0),
    research: project.research,
    qcReport,
    chapterValidation,
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(outReportJson, JSON.stringify(reportPayload, null, 2), 'utf-8');

  const stat = fs.statSync(outMp4);
  const baseUrl = `/api/long-form/exports/${encodeURIComponent(folderName)}`;

  return {
    youtubeTitle: seo.youtubeTitle,
    alternativeTitles: seo.alternativeTitles,
    description: seo.description,
    tags: seo.tags,
    chaptersText: normalizedChaptersText,
    chapterValidation,
    thumbnailText: seo.thumbnailText,
    thumbnailBadge: seo.thumbnailBadge ?? seo.thumbnailInsights?.activeBadge ?? undefined,
    thumbnailEmojis: seo.thumbnailEmojis,
    thumbnailInsights: seo.thumbnailInsights ?? null,
    commentStrategy: commentStrategy ?? null,
    finalVideoUrl: `${baseUrl}/final-video.mp4`,
    thumbnailUrl: hasThumb ? `${baseUrl}/thumbnail.jpg` : null,
    srtUrl: `${baseUrl}/subtitles.srt`,
    vttUrl: `${baseUrl}/subtitles.vtt`,
    scriptMdUrl: `${baseUrl}/script.md`,
    metadataJsonUrl: `${baseUrl}/youtube-metadata.json`,
    reportJsonUrl: `${baseUrl}/production-report.json`,
    exportDir: outDir,
    fileSizeBytes: stat.size,
  };
}
