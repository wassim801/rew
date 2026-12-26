import crypto from 'crypto';
import fs from 'fs';
import sharp from 'sharp';
import type {
  LongFormCameraMotion,
  LongFormChapter,
  LongFormProject,
  LongFormResolution,
  LongFormVisualStyle,
  SceneImageTransition,
  SceneVisualBeat,
} from '../../types/longForm';
import { LONG_PROJECTS_DIR, longStore, resolveSafePath, type LongFormSceneInternal } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';

const VISION_QUERY_MODELS = ['gemini-4-hydrogen', 'gemini-helium'];

const TRANSITION_CYCLE: SceneImageTransition[] = [
  'fade',
  'smoothleft',
  'dissolve',
  'smoothright',
  'wipeleft',
  'circlecrop',
  'wiperight',
  'circleopen',
];

const MOTION_CYCLE: LongFormCameraMotion[] = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];

function getDims(resolution: LongFormResolution): { width: number; height: number } {
  if (resolution === '1280x720') return { width: 1280, height: 720 };
  if (resolution === '1080x1920') return { width: 1080, height: 1920 };
  return { width: 1920, height: 1080 };
}

function splitCaptionIntoBeatTexts(text: string, targetCount: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const count = Math.max(1, Math.min(4, targetCount));
  if (count === 1) return [clean];

  // Prefer natural sentence boundaries first (handles Arabic/Latin punctuation)
  const sentences = clean
    .split(/(?<=[.!?\u061F\u06D4\u060C,;:])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length >= count) {
    const groups: string[] = [];
    const totalLen = sentences.reduce((a, s) => a + s.length, 0);
    const ideal = totalLen / count;
    let curr: string[] = [];
    let currLen = 0;

    for (let i = 0; i < sentences.length; i++) {
      curr.push(sentences[i]);
      currLen += sentences[i].length;
      const remainingSentences = sentences.length - (i + 1);
      const remainingSlots = count - (groups.length + 1);
      if (remainingSlots > 0 && (currLen >= ideal * 0.85 || remainingSentences === remainingSlots)) {
        groups.push(curr.join(' '));
        curr = [];
        currLen = 0;
      }
    }
    if (curr.length > 0) {
      if (groups.length === count) {
        groups[groups.length - 1] = `${groups[groups.length - 1]} ${curr.join(' ')}`.trim();
      } else {
        groups.push(curr.join(' '));
      }
    }
    return groups.filter(Boolean);
  }

  // Word-balanced split when narration has fewer clauses than target beats
  const words = clean.split(' ').filter(Boolean);
  if (words.length < count * 2) return [clean];
  const chunkSize = Math.ceil(words.length / count);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(' '));
  }
  return chunks;
}

function desiredBeatCountForDuration(durationSec: number): number {
  if (durationSec <= 6.5) return 1;
  if (durationSec <= 11.5) return 2;
  if (durationSec <= 18.5) return 3;
  return 4;
}

function sanitizeSearchQuery(q: string, fallback: string): string {
  const cleaned = q
    .replace(/["'`()[\]{}<>|\\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter((w) => w.length >= 2).slice(0, 5);
  return words.length > 0 ? words.join(' ') : fallback;
}

function isValidTransition(v: string | undefined): v is SceneImageTransition {
  return Boolean(v && TRANSITION_CYCLE.includes(v as SceneImageTransition));
}

function isValidMotion(v: string | undefined): v is LongFormCameraMotion {
  return Boolean(v && MOTION_CYCLE.includes(v as LongFormCameraMotion));
}

interface RawBeatDraft {
  sceneId: string;
  captionText: string;
  searchQuery: string;
  fallbackQuery: string;
  transition: SceneImageTransition;
  cameraMotion: LongFormCameraMotion;
}

export async function planProjectVisualBeatDrafts(params: {
  project: LongFormProject;
  chapters: LongFormChapter[];
  scenes: LongFormSceneInternal[];
}): Promise<Map<string, RawBeatDraft[]>> {
  const { project, chapters, scenes } = params;
  const result = new Map<string, RawBeatDraft[]>();
  if (scenes.length === 0) return result;

  const chapterById = new Map(chapters.map((c) => [c.id, c]));
  const scenesPayload = scenes.map((sc, idx) => {
    const dur = Math.max(2, sc.audioDurationSec || 12);
    const beatCount = desiredBeatCountForDuration(dur);
    const fallbackPhrases = splitCaptionIntoBeatTexts(sc.subtitleText || sc.narrationText, beatCount);
    return {
      sceneId: sc.id,
      index: idx + 1,
      chapterTitle: chapterById.get(sc.chapterId)?.title ?? `Chapter ${sc.chapterIndex + 1}`,
      durationSec: Number(dur.toFixed(1)),
      beatCount,
      headline: sc.headline,
      narration: sc.narrationText,
      suggestedCaptions: fallbackPhrases,
    };
  });

  // Deterministic fallback first so every scene always has valid beats
  let globalIdx = 0;
  for (const item of scenesPayload) {
    const drafts: RawBeatDraft[] = item.suggestedCaptions.map((cap, i) => ({
      sceneId: item.sceneId,
      captionText: cap,
      searchQuery: sanitizeSearchQuery(
        project.plan?.subject || project.title,
        'historical documentary architecture'
      ),
      fallbackQuery: sanitizeSearchQuery(
        project.plan?.subject || project.title,
        'ancient Mediterranean history'
      ),
      transition: TRANSITION_CYCLE[(globalIdx + i) % TRANSITION_CYCLE.length],
      cameraMotion: MOTION_CYCLE[(globalIdx + i) % MOTION_CYCLE.length],
    }));
    globalIdx += drafts.length;
    result.set(item.sceneId, drafts);
  }

  if (!process.env.GEMINI_API_KEY?.trim()) {
    return result;
  }

  try {
    const ai = getGeminiClient();
    const continuity = project.plan?.continuitySheet;
    const continuityHint = continuity
      ? `\nStory Continuity Context (keep era, setting, character & props coherent across beats!):\n${[
          continuity.protagonist && `Protagonist: ${continuity.protagonist}`,
          continuity.outfit && `Outfit: ${continuity.outfit}`,
          continuity.keyProps && `Props: ${continuity.keyProps}`,
          continuity.eraSetting && `Era/Setting: ${continuity.eraSetting}`,
          continuity.cameraStyle && `Camera: ${continuity.cameraStyle}`,
        ]
          .filter(Boolean)
          .join(' | ')}\n`
      : '';
    const prompt = `You are a Documentary Visual Director selecting real-world photographs to match EVERY subtitle/voiceover phrase in a video.

Video Title: ${project.title}
Video Topic/Subject: ${project.plan?.subject || project.prompt.slice(0, 300)}
Visual Style: ${project.plan?.resolvedVisualStyle || project.visualStyle}
Language of narration: ${project.languageCode}${continuityHint}

For each scene below, output EXACTLY "beatCount" visual beats in spoken order.
For each beat:
- "captionText": the exact short phrase from that scene's narration (keep original language!) that the photo illustrates.
- "searchQuery": a concrete, REAL-WORLD ENGLISH photography search query (2 to 5 words) likely to return an authentic landscape photo or historical artwork on Openverse/Wikipedia. NEVER use abstract buzzwords ("legacy", "mindset", "growth", "impact") — translate the spoken idea into something a camera can actually photograph! (Examples: "Carthage Antonine Baths ruins", "Phoenician trireme ancient ship", "Carthage circular harbor Tunisia", "Roman Colosseum Tunisia amphitheatre", "Sidi Bou Said Tunisia coast", "Mediterranean ancient map parchment", "ancient amphora pottery museum", "Queen Dido Carthage painting".)
- "fallbackQuery": a broader 2–3 word English photo query if the primary query is too specific (e.g., "Carthage ruins Tunisia", "ancient Mediterranean ship", "Tunisia coastline").
- "transition": pick a tasteful FFmpeg transition matching the beat mood from: fade, dissolve, smoothleft, smoothright, wipeleft, wiperight, circleopen, circlecrop.
- "cameraMotion": pick from: zoom-in, zoom-out, pan-left, pan-right.

Make EVERY beat's searchQuery visually distinct across the whole video so viewers never see repetitive imagery.

SCENES:
${JSON.stringify(
  scenesPayload.map((s) => ({
    sceneId: s.sceneId,
    chapter: s.chapterTitle,
    beatCount: s.beatCount,
    headline: s.headline,
    narration: s.narration,
    suggestedCaptions: s.suggestedCaptions,
  })),
  null,
  2
)}`;

    const interaction = await withModelFallback(
      VISION_QUERY_MODELS,
      (model) =>
        ai.interactions.create({
          model,
          store: false,
          system_instruction:
            'You map spoken documentary narration (including Tunisian Arabic, Arabic, French, English, Spanish, German, Italian, Portuguese) to concrete, visually distinct English photography search queries and cinematic transitions.',
          input: prompt,
          generation_config: { thinking_level: 'low' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                scenes: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      sceneId: { type: 'string' },
                      beats: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            captionText: { type: 'string' },
                            searchQuery: { type: 'string' },
                            fallbackQuery: { type: 'string' },
                            transition: { type: 'string' },
                            cameraMotion: { type: 'string' },
                          },
                          required: ['captionText', 'searchQuery', 'fallbackQuery'],
                        },
                      },
                    },
                    required: ['sceneId', 'beats'],
                  },
                },
              },
              required: ['scenes'],
            },
          },
        }),
      'longform-caption-visual-queries',
      { recoveryRounds: 2, roundDelayMs: 1500 }
    );

    const parsed = JSON.parse((interaction.output_text || '{}').trim()) as {
      scenes?: Array<{
        sceneId?: string;
        beats?: Array<{
          captionText?: string;
          searchQuery?: string;
          fallbackQuery?: string;
          transition?: string;
          cameraMotion?: string;
        }>;
      }>;
    };

    let tIdx = 0;
    for (const s of parsed.scenes ?? []) {
      if (!s.sceneId || !Array.isArray(s.beats) || s.beats.length === 0) continue;
      if (!result.has(s.sceneId)) continue;
      const mapped: RawBeatDraft[] = s.beats
        .slice(0, 4)
        .filter((b) => (b.searchQuery || '').trim().length > 1)
        .map((b, i) => {
          const idxNow = tIdx++;
          const query = sanitizeSearchQuery(b.searchQuery || '', 'historical ruins Mediterranean');
          const fb = sanitizeSearchQuery(b.fallbackQuery || query, query);
          return {
            sceneId: s.sceneId!,
            captionText: String(b.captionText || '').trim() || result.get(s.sceneId!)![i]?.captionText || '',
            searchQuery: query,
            fallbackQuery: fb,
            transition: isValidTransition(b.transition)
              ? b.transition
              : TRANSITION_CYCLE[idxNow % TRANSITION_CYCLE.length],
            cameraMotion: isValidMotion(b.cameraMotion)
              ? b.cameraMotion
              : MOTION_CYCLE[idxNow % MOTION_CYCLE.length],
          };
        });
      if (mapped.length > 0) {
        result.set(s.sceneId, mapped);
      }
    }
  } catch (err) {
    console.warn('[CaptionVisuals] AI query planner failed, using fallback beat queries:', err);
  }

  return result;
}

interface ImageCandidate {
  url: string;
  title: string;
  width: number;
  height: number;
  credit: string;
}

function isBadImageUrlOrTitle(url: string, title: string): boolean {
  const lowerUrl = url.toLowerCase();
  const lowerTitle = title.toLowerCase();
  if (!/^https?:\/\//i.test(url)) return true;
  if (/\.(svg|gif|tif|tiff|pdf|webm|ogv)(\?|$)/i.test(lowerUrl)) return true;
  if (/(logo|icon|flag_of|coat_of_arms|diagram_stub|locator_map|commons-logo|wiki|portrait_silhouette|qr_code|stamp|barcode|watermark)/i.test(lowerTitle)) {
    return true;
  }
  if (/(logo|icon|avatar|badge|banner_ad|shutterstock|getty|istock|alamy|123rf|dreamstime)/i.test(lowerUrl)) {
    return true;
  }
  return false;
}

async function searchOpenverseImages(query: string, landscape: boolean): Promise<ImageCandidate[]> {
  try {
    const ar = landscape ? 'wide' : 'tall';
    const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
      query
    )}&page_size=12&aspect_ratio=${ar}&mature=false`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'ClipForgeStudio/1.0' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: Array<{
        url?: string;
        thumbnail?: string;
        title?: string;
        width?: number;
        height?: number;
        source?: string;
        creator?: string;
      }>;
    };
    const out: ImageCandidate[] = [];
    for (const item of json.results ?? []) {
      const candidateUrl = item.url || item.thumbnail || '';
      const title = String(item.title || '');
      const w = Number(item.width || 0);
      const h = Number(item.height || 0);
      if (!candidateUrl || isBadImageUrlOrTitle(candidateUrl, title)) continue;
      if (w > 0 && h > 0) {
        if (w < 640 || h < 360) continue;
        const ratio = w / h;
        if (landscape && (ratio < 1.15 || ratio > 2.6)) continue;
        if (!landscape && (ratio > 0.9 || ratio < 0.38)) continue;
      }
      out.push({
        url: candidateUrl,
        title,
        width: w || 1280,
        height: h || 720,
        credit: `${item.source || 'Openverse'}${item.creator ? ` · ${item.creator}` : ''}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchWikipediaImages(query: string, landscape: boolean): Promise<ImageCandidate[]> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
      query
    )}&gsrlimit=8&prop=pageimages&piprop=original|thumbnail&pithumbsize=1600&format=json`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'ClipForgeStudio/1.0 (https://clipforge.app)' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            original?: { source?: string; width?: number; height?: number };
            thumbnail?: { source?: string; width?: number; height?: number };
          }
        >;
      };
    };
    const out: ImageCandidate[] = [];
    for (const page of Object.values(json.query?.pages ?? {})) {
      const pic = page.thumbnail?.source
        ? page.thumbnail
        : page.original?.source
        ? page.original
        : null;
      if (!pic?.source) continue;
      const title = String(page.title || '');
      if (isBadImageUrlOrTitle(pic.source, title)) continue;
      const w = Number(pic.width || 0);
      const h = Number(pic.height || 0);
      if (w > 0 && h > 0) {
        if (w < 600 || h < 340) continue;
        const ratio = w / h;
        if (landscape && (ratio < 1.1 || ratio > 2.6)) continue;
        if (!landscape && (ratio > 0.95 || ratio < 0.38)) continue;
      }
      out.push({
        url: pic.source,
        title,
        width: w || 1280,
        height: h || 720,
        credit: `Wikipedia · ${title}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function downloadAndGradeImage(params: {
  url: string;
  outPath: string;
  width: number;
  height: number;
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
}): Promise<boolean> {
  try {
    const res = await fetch(params.url, {
      headers: {
        'User-Agent': 'ClipForgeStudio/1.0 (https://clipforge.app)',
        Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
      return false;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 8_000 || buf.length > 14 * 1024 * 1024) return false;

    const meta = await sharp(buf).metadata();
    if (!meta.width || !meta.height || meta.width < 500 || meta.height < 300) {
      return false;
    }

    const { width, height, visualStyle } = params;
    // Gentle cinema color grading matching the video's visual style without muddying details
    const sat =
      visualStyle === 'historical'
        ? 0.94
        : visualStyle === 'cinematic' || visualStyle === 'storytelling'
        ? 1.12
        : 1.06;
    const bright = visualStyle === 'cinematic' ? 0.94 : 0.97;

    // Subtle bottom & edge vignette so burned subtitles pop cleanly over bright photographs
    const vignetteSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <linearGradient id="bot" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#050810" stop-opacity="0.22"/>
          <stop offset="30%" stop-color="#050810" stop-opacity="0"/>
          <stop offset="68%" stop-color="#050810" stop-opacity="0.08"/>
          <stop offset="100%" stop-color="#050810" stop-opacity="0.62"/>
        </linearGradient>
        <radialGradient id="edge" cx="50%" cy="50%" r="72%">
          <stop offset="62%" stop-color="#000000" stop-opacity="0"/>
          <stop offset="100%" stop-color="#000000" stop-opacity="0.34"/>
        </radialGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#bot)"/>
      <rect width="100%" height="100%" fill="url(#edge)"/>
    </svg>`;

    await sharp(buf)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .modulate({ saturation: sat, brightness: bright })
      .sharpen({ sigma: 0.7 })
      .composite([{ input: Buffer.from(vignetteSvg), left: 0, top: 0 }])
      .jpeg({ quality: 90, mozjpeg: true })
      .toFile(params.outPath);

    return true;
  } catch {
    return false;
  }
}

export async function fetchUniquePhotoForBeat(params: {
  query: string;
  fallbackQuery: string;
  usedUrls: Set<string>;
  outPath: string;
  resolution: LongFormResolution;
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
}): Promise<{ ok: boolean; credit: string | null }> {
  const { width, height } = getDims(params.resolution);
  const landscape = width >= height;

  const queries = Array.from(
    new Set([params.query, params.fallbackQuery].map((q) => q.trim()).filter(Boolean))
  );

  for (const q of queries) {
    // Query Wikipedia + Openverse in parallel for rich historical/documentary coverage
    const [wikiRes, ovRes] = await Promise.all([
      searchWikipediaImages(q, landscape),
      searchOpenverseImages(q, landscape),
    ]);
    const combined = [...wikiRes, ...ovRes];
    for (const candidate of combined) {
      const normUrl = candidate.url.split('?')[0];
      if (params.usedUrls.has(normUrl)) continue;
      const ok = await downloadAndGradeImage({
        url: candidate.url,
        outPath: params.outPath,
        width,
        height,
        visualStyle: params.visualStyle,
      });
      if (ok) {
        params.usedUrls.add(normUrl);
        return { ok: true, credit: candidate.credit };
      }
    }
  }

  return { ok: false, credit: null };
}

export function allocateBeatTimings(
  drafts: RawBeatDraft[],
  totalDurationSec: number
): Array<RawBeatDraft & { startSec: number; endSec: number; durationSec: number }> {
  const total = Math.max(1.2, totalDurationSec || 4);
  if (drafts.length === 0) return [];
  const weights = drafts.map((d) => Math.max(8, d.captionText.length));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = 0;
  return drafts.map((d, i) => {
    const rawDur =
      i === drafts.length - 1 ? total - cursor : Math.max(2.0, (total * weights[i]) / weightSum);
    const startSec = Number(cursor.toFixed(2));
    const endSec = Number(Math.min(total, cursor + rawDur).toFixed(2));
    const durationSec = Number(Math.max(1.2, endSec - startSec).toFixed(2));
    cursor = endSec;
    return { ...d, startSec, endSec, durationSec };
  });
}

export async function generateProjectCaptionVisuals(params: {
  project: LongFormProject;
  chapters: LongFormChapter[];
  scenes: LongFormSceneInternal[];
  onProgress?: (msg: string) => void;
}): Promise<{ updatedScenes: number; fetchedImages: number; totalBeats: number }> {
  const { project, chapters, scenes, onProgress } = params;
  const resolvedStyle: Exclude<LongFormVisualStyle, 'auto'> =
    project.plan?.resolvedVisualStyle ??
    (project.visualStyle === 'auto' ? 'documentary' : project.visualStyle);

  // Hybrid engine: preserve scenes explicitly bound to uploaded clips/images or rendered via local ComfyUI AI diffusion
  const targetScenes = scenes.filter(
    (sc) =>
      !(sc.visualMethod === 'user-asset' && sc.userAssetId) &&
      !(sc.visualMethod === 'comfyui-image' && sc.visualAssetPath && fs.existsSync(sc.visualAssetPath))
  );
  if (targetScenes.length === 0) {
    return { updatedScenes: 0, fetchedImages: 0, totalBeats: 0 };
  }

  onProgress?.(`Analyzing narration captions across ${targetScenes.length} scenes to plan visual beats...`);
  const draftsByScene = await planProjectVisualBeatDrafts({
    project,
    chapters,
    scenes: targetScenes,
  });

  const beatsDir = resolveSafePath(LONG_PROJECTS_DIR, project.id, 'visuals');
  fs.mkdirSync(beatsDir, { recursive: true });

  const usedUrls = new Set<string>();
  let fetchedImages = 0;
  let totalBeats = 0;
  let updatedScenes = 0;

  for (let sIdx = 0; sIdx < targetScenes.length; sIdx++) {
    const sc = targetScenes[sIdx];
    const drafts = draftsByScene.get(sc.id) ?? [];
    if (drafts.length === 0) continue;

    const timedDrafts = allocateBeatTimings(drafts, sc.audioDurationSec || 12);
    const savedBeats: SceneVisualBeat[] = [];

    for (let bIdx = 0; bIdx < timedDrafts.length; bIdx++) {
      const td = timedDrafts[bIdx];
      totalBeats++;
      onProgress?.(
        `Fetching real image ${totalBeats} (Scene ${sIdx + 1}/${targetScenes.length} · Beat ${bIdx + 1}/${timedDrafts.length}): "${td.searchQuery}"`
      );

      const beatId = `vb_${sc.id}_${bIdx}_${crypto.randomUUID().slice(0, 4)}`;
      const filename = `beat_${sc.id}_${bIdx}.jpg`;
      const outPath = resolveSafePath(beatsDir, filename);

      const fetched = await fetchUniquePhotoForBeat({
        query: td.searchQuery,
        fallbackQuery: td.fallbackQuery,
        usedUrls,
        outPath,
        resolution: project.resolution,
        visualStyle: resolvedStyle,
      });

      if (fetched.ok) {
        fetchedImages++;
        savedBeats.push({
          id: beatId,
          captionText: td.captionText,
          searchQuery: td.searchQuery,
          startSec: td.startSec,
          endSec: td.endSec,
          durationSec: td.durationSec,
          transition: td.transition,
          cameraMotion: td.cameraMotion,
          imageUrl: `/api/long-form/files/${encodeURIComponent(project.id)}/visuals/${encodeURIComponent(filename)}`,
          imagePath: outPath,
          sourceCredit: fetched.credit,
        });
      } else if (sc.visualAssetPath && fs.existsSync(sc.visualAssetPath)) {
        // Keep the crafted graphic slide as graceful fallback for this beat
        savedBeats.push({
          id: beatId,
          captionText: td.captionText,
          searchQuery: td.searchQuery,
          startSec: td.startSec,
          endSec: td.endSec,
          durationSec: td.durationSec,
          transition: td.transition,
          cameraMotion: td.cameraMotion,
          imageUrl: sc.visualAssetUrl,
          imagePath: sc.visualAssetPath,
          sourceCredit: 'Studio Graphic Fallback',
        });
      }
    }

    if (savedBeats.length > 0) {
      const firstReal = savedBeats.find((b) => b.sourceCredit && b.sourceCredit !== 'Studio Graphic Fallback') ?? savedBeats[0];
      longStore.updateScene(sc.id, {
        visualBeats: savedBeats,
        visualAssetPath: firstReal.imagePath ?? sc.visualAssetPath,
        visualAssetUrl: firstReal.imageUrl ?? sc.visualAssetUrl,
        visualStatus: 'completed',
        renderStatus: 'pending', // force re-render with multi-image xfade transitions!
      });
      updatedScenes++;
    }
  }

  return { updatedScenes, fetchedImages, totalBeats };
}
