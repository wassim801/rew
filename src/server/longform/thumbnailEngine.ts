import fs from 'fs';
import path from 'path';
import sharp, { type OverlayOptions } from 'sharp';
import type {
  LongFormResolution,
  LongFormVisualStyle,
  NarrationLanguageCode,
  RetentionPlan,
  ThumbnailConcept,
  ThumbnailInsights,
  ThumbnailLayoutStyle,
  ThumbnailRetentionTip,
} from '../../types/longForm';
import {
  LONG_PROJECTS_DIR,
  resolveSafePath,
  type LongFormSceneInternal,
} from '../db';
import { splitGraphemeEmojis } from '../agents/thumbnailAgent';
import { fetchUniquePhotoForBeat } from './captionVisuals';

interface ThumbPalette {
  accent: string;
  accentHot: string;
  highlight: string;
  badgeBg: string;
  badgeText: string;
  bgDeep: string;
  bgMid: string;
  fontDisplay: string;
  fontSans: string;
}

function escapeXml(input: string): string {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function resolveThumbPalette(
  style: Exclude<LongFormVisualStyle, 'auto'>,
  languageCode: NarrationLanguageCode
): ThumbPalette {
  const isArabic = languageCode.startsWith('ar');
  const fontDisplay = isArabic ? 'Noto Kufi Arabic' : 'Noto Sans Display';
  const fontSans = isArabic ? 'Noto Sans Arabic' : 'Noto Sans Display';

  const map: Record<Exclude<LongFormVisualStyle, 'auto'>, Omit<ThumbPalette, 'fontDisplay' | 'fontSans'>> = {
    documentary: {
      accent: '#38BDF8',
      accentHot: '#EF4444',
      highlight: '#FFE500',
      badgeBg: '#EF4444',
      badgeText: '#FFFFFF',
      bgDeep: '#060A14',
      bgMid: '#112240',
    },
    cinematic: {
      accent: '#F59E0B',
      accentHot: '#FF3B30',
      highlight: '#FFE500',
      badgeBg: '#DC2626',
      badgeText: '#FFFFFF',
      bgDeep: '#08060D',
      bgMid: '#241428',
    },
    educational: {
      accent: '#2DD4BF',
      accentHot: '#F97316',
      highlight: '#FFE500',
      badgeBg: '#0EA5E9',
      badgeText: '#FFFFFF',
      bgDeep: '#07131E',
      bgMid: '#0F2E3D',
    },
    storytelling: {
      accent: '#F472B6',
      accentHot: '#F59E0B',
      highlight: '#FFE500',
      badgeBg: '#E11D48',
      badgeText: '#FFFFFF',
      bgDeep: '#100816',
      bgMid: '#2B1536',
    },
    minimalist: {
      accent: '#38BDF8',
      accentHot: '#FACC15',
      highlight: '#FFE500',
      badgeBg: '#111827',
      badgeText: '#FFE500',
      bgDeep: '#0A0D12',
      bgMid: '#1A2230',
    },
    'motion-graphics': {
      accent: '#22D3EE',
      accentHot: '#EC4899',
      highlight: '#FFE500',
      badgeBg: '#7C3AED',
      badgeText: '#FFFFFF',
      bgDeep: '#06091A',
      bgMid: '#1A1C4B',
    },
    historical: {
      accent: '#F59E0B',
      accentHot: '#DC2626',
      highlight: '#FFD60A',
      badgeBg: '#B91C1C',
      badgeText: '#FFFFFF',
      bgDeep: '#140C07',
      bgMid: '#331F0E',
    },
    news: {
      accent: '#EF4444',
      accentHot: '#FACC15',
      highlight: '#FFE500',
      badgeBg: '#DC2626',
      badgeText: '#FFFFFF',
      bgDeep: '#0B0D14',
      bgMid: '#23131A',
    },
  };

  return { ...map[style], fontDisplay, fontSans };
}

function getLangFamily(languageCode: NarrationLanguageCode): 'ar' | 'fr' | 'en' {
  if (languageCode.startsWith('ar')) return 'ar';
  if (languageCode.startsWith('fr')) return 'fr';
  return 'en';
}

function cleanWords(text: string): string[] {
  return text
    .replace(/[^\p{L}\p{N}\s?!%'’\-]/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'into', 'this', 'your', 'about', 'have', 'been',
  'will', 'would', 'what', 'when', 'where', 'they', 'their', 'back', 'took', 'more', 'just',
  'of', 'in', 'to', 'a', 'an', 'on', 'at', 'by', 'is', 'it', 'as', 'be', 'or', 'if',
  'de', 'la', 'le', 'les', 'des', 'du', 'un', 'une', 'et', 'en', 'pour', 'dans', 'sur', 'avec',
  'qui', 'que', 'plus', 'est', 'sont', 'pas', 'ce', 'cette', 'ces',
  'في', 'من', 'على', 'إلى', 'الى', 'عن', 'مع', 'هذا', 'هذه', 'اللي', 'على', 'كان', 'كيف',
]);

const CURIOSITY_PATTERNS: RegExp[] = [
  /\?/,
  /!/,
  /\b\d{1,4}(?:%|x|k|m|b|\+)?\b/i,
  /\b(secret|hidden|truth|never|impossible|warning|mistake|nobody|why|what if|how|shocking|banned|real|wait|changed|lost|end|zero|vs|before|after|first|last)\b/i,
  /\b(secret|cach[ée]|v[ée]rit[ée]|jamais|impossible|pourquoi|comment|erreur|personne|choc|interdit|fin|avant|apr[èe]s|vs)\b/i,
  /(سر|السر|حقيقة|الحقيقة|مستحيل|كيفاش|كيف|لماذا|علاش|ماذا لو|ضاع|ضاعت|خطر|تحذير|النهاية|صدمة|لا أحد|تاريخ|ممنوع|الأول|الأخير|ضد|قبل|بعد|أسرار|خفي|مدهش)/,
];

function countCuriosityHits(text: string): number {
  let hits = 0;
  for (const rx of CURIOSITY_PATTERNS) {
    if (rx.test(text)) hits++;
  }
  return hits;
}

export function pickPowerWord(text: string, explicitAccent?: string): string | undefined {
  const words = cleanWords(text);
  if (words.length === 0) return undefined;
  if (explicitAccent && explicitAccent.trim()) {
    const cleanExp = explicitAccent.trim().toLowerCase();
    const matched = words.find((w) => w.toLowerCase().includes(cleanExp));
    if (matched) return matched;
  }
  // 1. Prefer numbers/years/percentages or punctuation-carrying power tokens
  const numWord = words.find((w) => /\d/.test(w));
  if (numWord) return numWord;
  // 2. Prefer curiosity trigger words
  const triggerWord = words.find((w) =>
    CURIOSITY_PATTERNS.some((rx) => rx.test(w) && w.length >= 2)
  );
  if (triggerWord) return triggerWord;
  // 3. Otherwise pick the longest meaningful non-stop word (skipping first word if multi-word for contrast)
  const candidates = words
    .map((w, idx) => ({ w, idx, score: w.length + (idx === words.length - 1 ? 2 : 0) }))
    .filter((c) => !STOP_WORDS.has(c.w.toLowerCase()));
  if (candidates.length === 0) return words[words.length - 1];
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].w;
}

function buildCompactHook(title: string, maxWords = 5): string {
  const cleaned = title.replace(/[«»"“”()[\]]/g, '').trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return cleaned;
  // Keep strong ending or beginning depending on question/number
  const hasNum = words.findIndex((w) => /\d/.test(w));
  if (hasNum >= 0 && hasNum <= words.length - 2) {
    return words.slice(Math.max(0, hasNum - 1), Math.min(words.length, hasNum + maxWords - 1)).join(' ');
  }
  return words.slice(0, maxWords).join(' ');
}

function defaultBadgeForLang(lang: 'ar' | 'fr' | 'en', variant: 'curiosity' | 'stakes' | 'reveal'): string {
  if (lang === 'ar') {
    if (variant === 'stakes') return 'لا تفوت النهاية';
    if (variant === 'reveal') return 'السر الحقيقي';
    return 'ماذا حدث فعلاً؟';
  }
  if (lang === 'fr') {
    if (variant === 'stakes') return 'JUSQU’À LA FIN';
    if (variant === 'reveal') return 'LA VÉRITÉ';
    return 'INCROYABLE MAIS VRAI';
  }
  if (variant === 'stakes') return 'WAIT FOR THE END';
  if (variant === 'reveal') return 'THE HIDDEN TRUTH';
  return 'WHAT HAPPENS NEXT?';
}

function computeThumbnailScore(params: {
  caption: string;
  title: string;
  badgeText: string;
  imageCount: number;
  hasAccent: boolean;
  isVertical: boolean;
  layout: ThumbnailLayoutStyle;
}): { score: number; wordCount: number; tips: ThumbnailRetentionTip[] } {
  const words = cleanWords(params.caption);
  const wordCount = words.length;
  const titleWords = new Set(cleanWords(params.title).map((w) => w.toLowerCase()));
  const captionLowerWords = words.map((w) => w.toLowerCase());
  const overlapCount = captionLowerWords.filter((w) => titleWords.has(w) && !STOP_WORDS.has(w)).length;
  const overlapRatio =
    captionLowerWords.length > 0 ? overlapCount / Math.max(1, captionLowerWords.length) : 1;
  const curiosityHits = countCuriosityHits(`${params.caption} ${params.badgeText}`);

  let score = 46;
  const tips: ThumbnailRetentionTip[] = [];

  // 1. Word count (sweet spot 2-5 words)
  if (wordCount >= 2 && wordCount <= 5) {
    score += 18;
    tips.push({
      id: 'word-count',
      category: 'readability',
      label: `${wordCount}-Word Punchy Caption`,
      detail: 'Viewers can read 2–5 bold words in under 0.4 seconds on mobile feeds.',
      status: 'pass',
    });
  } else if (wordCount === 1 || wordCount === 6) {
    score += 10;
    tips.push({
      id: 'word-count',
      category: 'readability',
      label: wordCount === 1 ? 'Add 1–2 Context Words' : 'Trim Slightly (6 Words)',
      detail: '2–5 words is the sweet spot so captions stay huge and readable on phones.',
      status: 'tip',
    });
  } else {
    score += 3;
    tips.push({
      id: 'word-count',
      category: 'readability',
      label: 'Caption Too Long',
      detail: `Shorten from ${wordCount} words to 3–5 words so the headline stays massive.`,
      status: 'warn',
    });
  }

  // 2. Curiosity / Stakes Hook
  if (curiosityHits >= 2) {
    score += 16;
    tips.push({
      id: 'curiosity',
      category: 'curiosity',
      label: 'Strong Curiosity Gap',
      detail: 'Uses trigger words, numbers, or tension that make viewers click to resolve the question.',
      status: 'pass',
    });
  } else if (curiosityHits === 1) {
    score += 11;
    tips.push({
      id: 'curiosity',
      category: 'curiosity',
      label: 'Good Hook Trigger',
      detail: 'Try pairing a number, contrast (VS), or unanswered question for even higher CTR.',
      status: 'tip',
    });
  } else {
    score += 4;
    tips.push({
      id: 'curiosity',
      category: 'curiosity',
      label: 'Add a Curiosity Trigger',
      detail: 'Include stakes, a secret, a number, or "?" so the viewer feels a need to click.',
      status: 'warn',
    });
  }

  // 3. Multi-Image Visual Storytelling
  if (params.imageCount >= 2) {
    score += 14;
    tips.push({
      id: 'multi-image',
      category: 'visual',
      label: `${params.imageCount} Scene Images Layered`,
      detail: 'Showing multiple story moments creates instant intrigue before reading a word.',
      status: 'pass',
    });
  } else if (params.imageCount === 1) {
    score += 8;
    tips.push({
      id: 'multi-image',
      category: 'visual',
      label: 'Single Hero Image',
      detail: 'Switch to Collage or Hero Split after generating scene images to show more visual tension.',
      status: 'tip',
    });
  } else {
    tips.push({
      id: 'multi-image',
      category: 'visual',
      label: 'No Scene Photos Yet',
      detail: 'Match real images to your captions or upload hero photos to dramatically boost CTR.',
      status: 'warn',
    });
  }

  // 4. Title Complementarity (don't duplicate the full title!)
  if (overlapRatio < 0.72 || wordCount < cleanWords(params.title).length) {
    score += 8;
    tips.push({
      id: 'complement',
      category: 'hook',
      label: 'Complements Video Title',
      detail: 'Thumbnail hook sparks emotion while the title explains the topic—avoiding wasted words.',
      status: 'pass',
    });
  } else {
    score += 2;
    tips.push({
      id: 'complement',
      category: 'hook',
      label: 'Avoid Repeating Full Title',
      detail: 'Use a shorter emotional reaction or cliffhanger phrase instead of mirroring the title.',
      status: 'tip',
    });
  }

  // 5. High-Contrast Stroke & Accent Word
  if (params.hasAccent) {
    score += 5;
    tips.push({
      id: 'contrast',
      category: 'contrast',
      label: 'High-Contrast Pop & Stroke',
      detail: 'Thick black outline + bright yellow accent word keeps captions sharp at small sizes.',
      status: 'pass',
    });
  }

  // 6. Platform Safe Zone
  tips.push({
    id: 'safe-zone',
    category: 'readability',
    label: params.isVertical ? '9:16 Reels/Shorts Safe Zone' : '16:9 YouTube Safe Zone',
    detail: params.isVertical
      ? 'Headline stays clear of bottom captions and right-side engagement buttons.'
      : 'Caption and badge avoid YouTube’s bottom-right duration timestamp.',
    status: 'pass',
  });

  const clamped = Math.max(35, Math.min(99, Math.round(score)));
  return { score: clamped, wordCount, tips };
}

function buildRetentionConcepts(params: {
  title: string;
  hookText: string;
  badgeText: string;
  emojis: string[];
  languageCode: NarrationLanguageCode;
  alternatives?: Array<{ caption: string; badgeText?: string; technique?: string; rationale?: string }>;
  imageCount: number;
  retentionPlan?: RetentionPlan | null;
  isVertical: boolean;
}): ThumbnailConcept[] {
  const lang = getLangFamily(params.languageCode);
  const baseEmojis = splitGraphemeEmojis(params.emojis).slice(0, 2);
  const emojiA = baseEmojis[0] ? [baseEmojis[0]] : ['🔥'];
  const emojiB = baseEmojis[1] ? [baseEmojis[1]] : ['😱'];

  const rawConcepts: ThumbnailConcept[] = [];
  const usedCaptions = new Set<string>();

  const pushConcept = (
    id: string,
    layout: ThumbnailLayoutStyle,
    caption: string,
    badge: string,
    emojis: string[],
    technique: string,
    rationale: string
  ) => {
    const cleanCap = caption.replace(/\s+/g, ' ').trim();
    if (!cleanCap) return;
    const key = cleanCap.toLowerCase();
    if (usedCaptions.has(key)) return;
    usedCaptions.add(key);

    const accentWord = pickPowerWord(cleanCap);
    const evaluated = computeThumbnailScore({
      caption: cleanCap,
      title: params.title,
      badgeText: badge,
      imageCount: params.imageCount,
      hasAccent: Boolean(accentWord),
      isVertical: params.isVertical,
      layout,
    });
    rawConcepts.push({
      id,
      layout,
      caption: cleanCap,
      accentWord,
      badgeText: badge,
      emojis,
      ctrScore: evaluated.score,
      technique,
      rationale,
    });
  };

  // Add AI-suggested alternatives first when provided
  if (Array.isArray(params.alternatives)) {
    const layouts: ThumbnailLayoutStyle[] = ['impact-collage', 'hero-split', 'cinematic-duo'];
    params.alternatives.slice(0, 3).forEach((alt, idx) => {
      pushConcept(
        `ai-${idx}`,
        layouts[idx % layouts.length],
        alt.caption,
        alt.badgeText || defaultBadgeForLang(lang, idx === 0 ? 'curiosity' : idx === 1 ? 'stakes' : 'reveal'),
        idx === 0 ? emojiA : emojiB,
        alt.technique || (idx === 0 ? 'Curiosity Gap' : idx === 1 ? 'Contrast & Stakes' : 'Micro-Reveal'),
        alt.rationale ||
          (lang === 'ar'
            ? 'عنوان قصير يثير الفضول ويدفع المشاهد للنقر فوراً.'
            : lang === 'fr'
            ? 'Accroche courte qui ouvre une boucle de curiosité.'
            : 'Short high-contrast hook that opens a curiosity gap without giving away the ending.')
      );
    });
  }

  // Always guarantee 3 distinct retention-engineered fallback concepts
  const compact = buildCompactHook(params.hookText || params.title, 4);
  const openingLoop = params.retentionPlan?.coreCuriosityQuestion
    ? buildCompactHook(params.retentionPlan.coreCuriosityQuestion, 5)
    : '';

  if (lang === 'ar') {
    pushConcept(
      'curiosity-ar',
      params.imageCount >= 2 ? 'impact-collage' : 'bold-poster',
      compact,
      defaultBadgeForLang('ar', 'curiosity'),
      emojiA,
      'فجوة الفضول',
      'نص كبير وواضح مع شارة مثيرة للفضول تلفت الانتباه من أول ثانية.'
    );
    pushConcept(
      'reveal-ar',
      params.imageCount >= 2 ? 'hero-split' : 'bold-poster',
      openingLoop || `الحقيقة وراء ${buildCompactHook(params.title, 3)}`,
      defaultBadgeForLang('ar', 'reveal'),
      ['🤯'],
      'كشف السر',
      'يعد المشاهد بمعلومة غير متوقعة لزيادة نسبة النقر (CTR).'
    );
    pushConcept(
      'stakes-ar',
      params.imageCount >= 2 ? 'cinematic-duo' : 'bold-poster',
      `كيف غيّر ${buildCompactHook(params.title, 3)}؟`,
      defaultBadgeForLang('ar', 'stakes'),
      ['⚡'],
      'مقارنة وتصعيد',
      'تصميم مقسم يبرز التحول الدرامي في القصة.'
    );
  } else if (lang === 'fr') {
    pushConcept(
      'curiosity-fr',
      params.imageCount >= 2 ? 'impact-collage' : 'bold-poster',
      compact,
      defaultBadgeForLang('fr', 'curiosity'),
      emojiA,
      'Boucle de curiosité',
      'Mots courts et percutants qui donnent envie de connaître la réponse.'
    );
    pushConcept(
      'reveal-fr',
      params.imageCount >= 2 ? 'hero-split' : 'bold-poster',
      openingLoop || `La VRAIE Histoire !`,
      defaultBadgeForLang('fr', 'reveal'),
      ['🤯'],
      'Révélation',
      'Ouvre un contraste immédiat entre ce que les gens croient et la vérité.'
    );
    pushConcept(
      'stakes-fr',
      params.imageCount >= 2 ? 'cinematic-duo' : 'bold-poster',
      `Avant vs Après…`,
      defaultBadgeForLang('fr', 'stakes'),
      ['⚡'],
      'Contraste visuel',
      'Double image face-à-face qui crée une tension visuelle instantanée.'
    );
  } else {
    pushConcept(
      'curiosity-en',
      params.imageCount >= 2 ? 'impact-collage' : 'bold-poster',
      compact,
      defaultBadgeForLang('en', 'curiosity'),
      emojiA,
      'Curiosity Gap',
      'Massive 2–5 word hook paired with bold contrast stops the scroll instantly.'
    );
    pushConcept(
      'reveal-en',
      params.imageCount >= 2 ? 'hero-split' : 'bold-poster',
      openingLoop || `Nobody Tells You This!`,
      defaultBadgeForLang('en', 'reveal'),
      ['🤯'],
      'Hidden Reveal',
      'Signals an unexpected insight inside the video to earn the click.'
    );
    pushConcept(
      'stakes-en',
      params.imageCount >= 2 ? 'cinematic-duo' : 'bold-poster',
      `Everything Changed Here`,
      defaultBadgeForLang('en', 'stakes'),
      ['⚡'],
      'Visual Contrast',
      'Side-by-side tension frames spark instant before-vs-after curiosity.'
    );
  }

  return rawConcepts.slice(0, 3);
}

/**
 * Collects unique, valid, crisp image files across project scenes and visual beats,
 * spread across beginning, middle, and ending scenes for rich storytelling variety.
 */
export async function collectProjectThumbnailImages(params: {
  scenes?: Array<
    Pick<LongFormSceneInternal, 'visualBeats'> & {
      visualAssetPath?: string | null;
      userAssetPath?: string | null;
    }
  >;
  preferredPaths?: Array<string | null | undefined>;
  maxImages?: number;
}): Promise<string[]> {
  const maxImages = params.maxImages ?? 3;
  const candidates: Array<{ filePath: string; priority: number }> = [];
  const seen = new Set<string>();

  const pushCandidate = (p: string | null | undefined, priority: number) => {
    if (!p || typeof p !== 'string') return;
    const ext = path.extname(p).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) return;
    const resolved = path.resolve(p);
    if (seen.has(resolved)) return;
    if (!fs.existsSync(resolved)) return;
    seen.add(resolved);
    candidates.push({ filePath: resolved, priority });
  };

  for (const p of params.preferredPaths || []) {
    pushCandidate(p, 10);
  }

  const sceneList = params.scenes || [];
  if (sceneList.length > 0) {
    // Spread selection across opening, midpoint, climax/end scenes so images feel varied
    const orderedIndices: number[] = [];
    if (sceneList.length === 1) {
      orderedIndices.push(0);
    } else if (sceneList.length === 2) {
      orderedIndices.push(0, 1);
    } else {
      orderedIndices.push(0, Math.floor(sceneList.length * 0.5), sceneList.length - 1);
      for (let i = 1; i < sceneList.length - 1; i++) {
        if (!orderedIndices.includes(i)) orderedIndices.push(i);
      }
    }

    orderedIndices.forEach((scIdx, rank) => {
      const sc = sceneList[scIdx];
      if (!sc) return;
      // Prefer real photo beats first (most visually rich!)
      const beats = sc.visualBeats || [];
      const firstRealBeat = beats.find((b) => Boolean(b.imagePath));
      if (firstRealBeat?.imagePath) {
        pushCandidate(firstRealBeat.imagePath, 100 - rank * 5);
      }
      // User uploaded images get very high priority
      if (sc.userAssetPath) {
        pushCandidate(sc.userAssetPath, 98 - rank * 5);
      }
      // Scene visual asset (stock/comfy/editorial)
      if (sc.visualAssetPath) {
        const hasPhotoBeats = beats.some((b) => Boolean(b.imagePath));
        pushCandidate(sc.visualAssetPath, (hasPhotoBeats ? 70 : 88) - rank * 5);
      }
      // Extra beat images from the same scene if we still need variety
      for (const b of beats) {
        if (b.imagePath) {
          pushCandidate(b.imagePath, 65 - rank * 4);
        }
      }
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);

  const valid: string[] = [];
  for (const c of candidates) {
    if (valid.length >= maxImages) break;
    try {
      const meta = await sharp(c.filePath).metadata();
      if ((meta.width ?? 0) >= 320 && (meta.height ?? 0) >= 240) {
        valid.push(c.filePath);
      }
    } catch {
      // skip corrupt or non-image file
    }
  }
  return valid;
}

async function gradeCoverImage(
  filePath: string,
  width: number,
  height: number,
  position: string | number = 'centre'
): Promise<Buffer> {
  return sharp(filePath)
    .resize(width, height, { fit: 'cover', position })
    .modulate({ brightness: 1.07, saturation: 1.32 })
    .linear(1.08, -10)
    .sharpen({ sigma: 1.05 })
    .png()
    .toBuffer();
}

async function applyMaskAndBorder(params: {
  imageBuf: Buffer;
  width: number;
  height: number;
  svgMask: string;
}): Promise<Buffer> {
  return sharp(params.imageBuf)
    .resize(params.width, params.height, { fit: 'cover' })
    .composite([{ input: Buffer.from(params.svgMask), blend: 'dest-in' }])
    .png()
    .toBuffer();
}

/**
 * Renders Pango/HarfBuzz-shaped caption with a razor-sharp multi-pass thick black outline
 * and soft drop shadow — works identically for Latin AND connected Arabic RTL script.
 */
async function renderStrokedCaptionLayer(params: {
  text: string;
  accentWord?: string;
  font: string;
  maxWidth: number;
  maxHeight: number;
  initialFontSize: number;
  minFontSize: number;
  align: 'left' | 'centre' | 'right';
  rtl: boolean;
  highlightColor: string;
  strokeWidth: number;
}): Promise<{ buffer: Buffer; width: number; height: number; fontSize: number }> {
  const safeFull = params.text.trim() || 'WAIT FOR THIS';
  const buildMarkup = (solidBlack: boolean): string => {
    const cleanTarget = params.accentWord?.trim();
    if (!cleanTarget || solidBlack) {
      return `<span foreground="${solidBlack ? '#000000' : '#FFFFFF'}" font_weight="heavy">${escapeXml(
        safeFull
      )}</span>`;
    }

    // Highlight power word inside a single Pango markup string so RTL Arabic ligatures stay intact
    const escapedTarget = cleanTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`(${escapedTarget})`, 'i');
    const parts = safeFull.split(rx);
    if (parts.length < 3) {
      return `<span foreground="#FFFFFF" font_weight="heavy">${escapeXml(safeFull)}</span>`;
    }
    let highlightedOnce = false;
    return parts
      .map((part) => {
        if (!part) return '';
        if (!highlightedOnce && part.toLowerCase() === cleanTarget.toLowerCase()) {
          highlightedOnce = true;
          return `<span foreground="${params.highlightColor}" font_weight="heavy">${escapeXml(
            part
          )}</span>`;
        }
        return `<span foreground="#FFFFFF" font_weight="heavy">${escapeXml(part)}</span>`;
      })
      .join('');
  };

  let fontSize = params.initialFontSize;
  let fgBuf: Buffer | null = null;
  let fgW = 0;
  let fgH = 0;

  while (fontSize >= params.minFontSize) {
    const rendered = await sharp({
      text: {
        text: buildMarkup(false),
        font: `${params.font} ${fontSize}`,
        width: params.maxWidth,
        align: params.rtl ? 'right' : params.align,
        rgba: true,
        spacing: params.rtl ? -14 : -8,
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });

    fgBuf = rendered.data;
    fgW = rendered.info.width;
    fgH = rendered.info.height;
    if (fgH <= params.maxHeight || fontSize <= params.minFontSize) break;
    fontSize -= 8;
  }

  const blackRendered = await sharp({
    text: {
      text: buildMarkup(true),
      font: `${params.font} ${fontSize}`,
      width: params.maxWidth,
      align: params.rtl ? 'right' : params.align,
      rgba: true,
      spacing: params.rtl ? -14 : -8,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });

  const s = Math.max(4, Math.round(params.strokeWidth));
  const shadowOff = Math.round(s * 1.1);
  const pad = s + shadowOff + 14;
  const outW = Math.max(fgW, blackRendered.info.width) + pad * 2;
  const outH = Math.max(fgH, blackRendered.info.height) + pad * 2;

  // Soft dark drop shadow behind everything
  const shadowBuf = await sharp({
    create: {
      width: outW,
      height: outH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: blackRendered.data, left: pad + Math.round(shadowOff * 0.55), top: pad + shadowOff }])
    .blur(8)
    .modulate({ brightness: 0.2 })
    .png()
    .toBuffer();

  // 12-direction radial stroke using the exact HarfBuzz-shaped black glyph silhouette
  const angles = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  const strokeComposites: OverlayOptions[] = [{ input: shadowBuf, left: 0, top: 0 }];
  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    strokeComposites.push({
      input: blackRendered.data,
      left: Math.round(pad + Math.cos(rad) * s),
      top: Math.round(pad + Math.sin(rad) * s),
    });
  }
  // Inner fill ring for extra thick seamless corners
  const innerAngles = [0, 60, 120, 180, 240, 300];
  for (const deg of innerAngles) {
    const rad = (deg * Math.PI) / 180;
    strokeComposites.push({
      input: blackRendered.data,
      left: Math.round(pad + Math.cos(rad) * (s * 0.5)),
      top: Math.round(pad + Math.sin(rad) * (s * 0.5)),
    });
  }
  strokeComposites.push({ input: fgBuf!, left: pad, top: pad });

  const finalBuf = await sharp({
    create: {
      width: outW,
      height: outH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(strokeComposites)
    .png()
    .toBuffer();

  return { buffer: finalBuf, width: outW, height: outH, fontSize };
}

async function renderBadgePill(params: {
  text: string;
  font: string;
  fontSize: number;
  bgColor: string;
  textColor: string;
  rtl: boolean;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const safeText = params.text.trim().slice(0, 34);
  const { data: txtBuf, info: txtInfo } = await sharp({
    text: {
      text: `<span foreground="${params.textColor}" font_weight="heavy">${escapeXml(
        params.rtl ? safeText : safeText.toUpperCase()
      )}</span>`,
      font: `${params.font} ${params.fontSize}`,
      align: 'centre',
      rgba: true,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });

  const padX = Math.round(params.fontSize * 0.85);
  const padY = Math.round(params.fontSize * 0.42);
  const bw = txtInfo.width + padX * 2;
  const bh = txtInfo.height + padY * 2;
  const margin = 10;
  const rx = Math.round(bh * 0.28);

  const pillSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bw + margin * 2}" height="${
    bh + margin * 2
  }">
    <defs>
      <filter id="pShadow" x="-15%" y="-15%" width="130%" height="140%">
        <feDropShadow dx="0" dy="5" stdDeviation="6" flood-color="#000000" flood-opacity="0.55"/>
      </filter>
    </defs>
    <rect x="${margin}" y="${margin}" width="${bw}" height="${bh}" rx="${rx}" fill="${
    params.bgColor
  }" stroke="#FFFFFF" stroke-width="3" stroke-opacity="0.9" filter="url(#pShadow)"/>
  </svg>`;

  const buffer = await sharp(Buffer.from(pillSvg))
    .composite([{ input: txtBuf, left: margin + padX, top: margin + padY }])
    .png()
    .toBuffer();

  return { buffer, width: bw + margin * 2, height: bh + margin * 2 };
}

function buildFallbackBackdropSvg(W: number, H: number, palette: ThumbPalette): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <linearGradient id="fbBg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${palette.bgDeep}"/>
        <stop offset="52%" stop-color="${palette.bgMid}"/>
        <stop offset="100%" stop-color="#070A12"/>
      </linearGradient>
      <radialGradient id="fbGlowA" cx="25%" cy="30%" r="55%">
        <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.38"/>
        <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="fbGlowB" cx="78%" cy="68%" r="50%">
        <stop offset="0%" stop-color="${palette.accentHot}" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="${palette.accentHot}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#fbBg)"/>
    <rect width="100%" height="100%" fill="url(#fbGlowA)"/>
    <rect width="100%" height="100%" fill="url(#fbGlowB)"/>
    <g stroke="${palette.accent}" stroke-opacity="0.14" stroke-width="2">
      <line x1="0" y1="${Math.round(H * 0.25)}" x2="${W}" y2="${Math.round(H * 0.08)}"/>
      <line x1="0" y1="${Math.round(H * 0.78)}" x2="${W}" y2="${Math.round(H * 0.62)}"/>
    </g>
  </svg>`;
}

export async function generateHighCtrThumbnail(params: {
  projectId: string;
  title: string;
  hookText: string;
  badgeText?: string;
  accentWord?: string;
  emojis: string[];
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
  languageCode: NarrationLanguageCode;
  durationLabel: string;
  aspectRatio?: '16:9' | '9:16';
  resolution?: LongFormResolution;
  layout?: ThumbnailLayoutStyle;
  backgroundVisualPath?: string | null;
  scenes?: Array<
    Pick<LongFormSceneInternal, 'visualBeats'> & {
      visualAssetPath?: string | null;
      userAssetPath?: string | null;
    }
  >;
  preferredImages?: string[];
  alternatives?: Array<{ caption: string; badgeText?: string; technique?: string; rationale?: string }>;
  retentionPlan?: RetentionPlan | null;
  fetchStockIfNeeded?: boolean;
}): Promise<{
  thumbnailPath: string;
  thumbnailUrl: string;
  insights: ThumbnailInsights;
}> {
  const thumbDir = resolveSafePath(LONG_PROJECTS_DIR, params.projectId, 'thumbnails');
  fs.mkdirSync(thumbDir, { recursive: true });
  const isVertical = params.aspectRatio === '9:16';
  const filename = 'youtube_cover.jpg';
  const outPath = resolveSafePath(thumbDir, filename);

  const W = isVertical ? 1080 : 1280;
  const H = isVertical ? 1920 : 720;
  const palette = resolveThumbPalette(params.visualStyle, params.languageCode);
  const lang = getLangFamily(params.languageCode);

  const rawCaption = (params.hookText || buildCompactHook(params.title, 4)).trim();
  const caption = rawCaption.length > 64 ? buildCompactHook(rawCaption, 5) : rawCaption;
  const rtl = params.languageCode.startsWith('ar') || hasArabic(caption || params.title);
  const badgeText = (params.badgeText?.trim() || defaultBadgeForLang(lang, 'curiosity')).slice(0, 32);
  const accentWord = pickPowerWord(caption, params.accentWord);

  // 1. Harvest up to 3 vivid real images from the project
  let imagePaths = await collectProjectThumbnailImages({
    scenes: params.scenes,
    preferredPaths: [
      ...(params.preferredImages || []),
      params.backgroundVisualPath,
    ],
    maxImages: 3,
  });

  // Optionally fetch 1-2 free stock photos if explicitly requested and project lacks images
  if (params.fetchStockIfNeeded && imagePaths.length < 2) {
    const usedUrls = new Set<string>();
    const queryBase = (params.title || caption).slice(0, 60);
    for (let i = imagePaths.length; i < 2; i++) {
      const stockOut = resolveSafePath(thumbDir, `stock_thumb_${i}.jpg`);
      const res = await fetchUniquePhotoForBeat({
        query: i === 0 ? queryBase : `${queryBase} dramatic`,
        fallbackQuery: params.visualStyle,
        usedUrls,
        outPath: stockOut,
        resolution: params.resolution || (isVertical ? '1080x1920' : '1920x1080'),
        visualStyle: params.visualStyle,
      });
      if (res.ok && fs.existsSync(stockOut)) {
        imagePaths.push(stockOut);
      }
    }
  }

  // Pick smart default layout based on available real images
  const requestedLayout = params.layout;
  let activeLayout: ThumbnailLayoutStyle =
    requestedLayout || (imagePaths.length >= 2 ? 'impact-collage' : 'bold-poster');
  if (imagePaths.length < 2 && activeLayout !== 'bold-poster') {
    activeLayout = 'bold-poster';
  }

  // 2. Composite vivid multi-image backdrop according to layout
  const bgComposites: OverlayOptions[] = [];
  let canvas = sharp(Buffer.from(buildFallbackBackdropSvg(W, H, palette)));

  if (imagePaths.length > 0) {
    if (activeLayout === 'impact-collage' && imagePaths.length >= 3) {
      if (isVertical) {
        // 3 dramatic horizontal-slanted bands stacking top -> bottom
        const img0 = await gradeCoverImage(imagePaths[0], W, H, 'attention');
        const img1 = await gradeCoverImage(imagePaths[1], W, H, 'attention');
        const img2 = await gradeCoverImage(imagePaths[2], W, H, 'attention');

        const mask0 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="0,0 ${W},0 ${W},${Math.round(H * 0.34)} 0,${Math.round(H * 0.42)}" fill="#fff"/></svg>`;
        const mask1 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="0,${Math.round(H * 0.42)} ${W},${Math.round(H * 0.34)} ${W},${Math.round(H * 0.68)} 0,${Math.round(H * 0.76)}" fill="#fff"/></svg>`;
        const mask2 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="0,${Math.round(H * 0.76)} ${W},${Math.round(H * 0.68)} ${W},${H} 0,${H}" fill="#fff"/></svg>`;

        bgComposites.push(
          { input: await applyMaskAndBorder({ imageBuf: img0, width: W, height: H, svgMask: mask0 }), left: 0, top: 0 },
          { input: await applyMaskAndBorder({ imageBuf: img1, width: W, height: H, svgMask: mask1 }), left: 0, top: 0 },
          { input: await applyMaskAndBorder({ imageBuf: img2, width: W, height: H, svgMask: mask2 }), left: 0, top: 0 },
          {
            input: Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
                <line x1="0" y1="${Math.round(H * 0.42)}" x2="${W}" y2="${Math.round(H * 0.34)}" stroke="#FFFFFF" stroke-width="10"/>
                <line x1="0" y1="${Math.round(H * 0.42)}" x2="${W}" y2="${Math.round(H * 0.34)}" stroke="${palette.highlight}" stroke-width="4"/>
                <line x1="0" y1="${Math.round(H * 0.76)}" x2="${W}" y2="${Math.round(H * 0.68)}" stroke="#FFFFFF" stroke-width="10"/>
              </svg>`
            ),
            left: 0,
            top: 0,
          }
        );
      } else {
        // 3 dramatic diagonal vertical panels across 1280x720
        const img0 = await gradeCoverImage(imagePaths[0], Math.round(W * 0.48), H, 'attention');
        const img1 = await gradeCoverImage(imagePaths[1], Math.round(W * 0.48), H, 'attention');
        const img2 = await gradeCoverImage(imagePaths[2], Math.round(W * 0.48), H, 'attention');

        const p0 = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: img0, left: 0, top: 0 }]).png().toBuffer();
        const p1 = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: img1, left: Math.round(W * 0.27), top: 0 }]).png().toBuffer();
        const p2 = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: img2, left: W - Math.round(W * 0.48), top: 0 }]).png().toBuffer();

        const mask0 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="0,0 ${Math.round(W * 0.39)},0 ${Math.round(W * 0.30)},${H} 0,${H}" fill="#fff"/></svg>`;
        const mask1 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="${Math.round(W * 0.39)},0 ${Math.round(W * 0.72)},0 ${Math.round(W * 0.63)},${H} ${Math.round(W * 0.30)},${H}" fill="#fff"/></svg>`;
        const mask2 = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="${Math.round(W * 0.72)},0 ${W},0 ${W},${H} ${Math.round(W * 0.63)},${H}" fill="#fff"/></svg>`;

        bgComposites.push(
          { input: await applyMaskAndBorder({ imageBuf: p0, width: W, height: H, svgMask: mask0 }), left: 0, top: 0 },
          { input: await applyMaskAndBorder({ imageBuf: p1, width: W, height: H, svgMask: mask1 }), left: 0, top: 0 },
          { input: await applyMaskAndBorder({ imageBuf: p2, width: W, height: H, svgMask: mask2 }), left: 0, top: 0 },
          {
            input: Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
                <line x1="${Math.round(W * 0.39)}" y1="0" x2="${Math.round(W * 0.30)}" y2="${H}" stroke="#FFFFFF" stroke-width="10"/>
                <line x1="${Math.round(W * 0.72)}" y1="0" x2="${Math.round(W * 0.63)}" y2="${H}" stroke="#FFFFFF" stroke-width="10"/>
                <line x1="${Math.round(W * 0.39)}" y1="0" x2="${Math.round(W * 0.30)}" y2="${H}" stroke="${palette.highlight}" stroke-width="3"/>
                <line x1="${Math.round(W * 0.72)}" y1="0" x2="${Math.round(W * 0.63)}" y2="${H}" stroke="${palette.highlight}" stroke-width="3"/>
              </svg>`
            ),
            left: 0,
            top: 0,
          }
        );
      }
    } else if ((activeLayout === 'cinematic-duo' || activeLayout === 'impact-collage') && imagePaths.length >= 2) {
      if (isVertical) {
        const halfH = Math.round(H * 0.5);
        const topImg = await gradeCoverImage(imagePaths[0], W, halfH, 'attention');
        const botImg = await gradeCoverImage(imagePaths[1], W, H - halfH, 'attention');
        bgComposites.push(
          { input: topImg, left: 0, top: 0 },
          { input: botImg, left: 0, top: halfH },
          {
            input: Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
                <line x1="0" y1="${halfH}" x2="${W}" y2="${halfH}" stroke="#FFFFFF" stroke-width="12"/>
                <line x1="0" y1="${halfH}" x2="${W}" y2="${halfH}" stroke="${palette.highlight}" stroke-width="4"/>
              </svg>`
            ),
            left: 0,
            top: 0,
          }
        );
      } else {
        const splitTop = Math.round(W * 0.55);
        const splitBot = Math.round(W * 0.45);
        const leftImg = await gradeCoverImage(imagePaths[0], Math.round(W * 0.62), H, 'attention');
        const rightImg = await gradeCoverImage(imagePaths[1], Math.round(W * 0.62), H, 'attention');

        const pLeft = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: leftImg, left: 0, top: 0 }]).png().toBuffer();
        const pRight = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: rightImg, left: W - Math.round(W * 0.62), top: 0 }]).png().toBuffer();

        const maskL = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="0,0 ${splitTop},0 ${splitBot},${H} 0,${H}" fill="#fff"/></svg>`;
        const maskR = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><polygon points="${splitTop},0 ${W},0 ${W},${H} ${splitBot},${H}" fill="#fff"/></svg>`;

        bgComposites.push(
          { input: await applyMaskAndBorder({ imageBuf: pLeft, width: W, height: H, svgMask: maskL }), left: 0, top: 0 },
          { input: await applyMaskAndBorder({ imageBuf: pRight, width: W, height: H, svgMask: maskR }), left: 0, top: 0 },
          {
            input: Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
                <line x1="${splitTop}" y1="0" x2="${splitBot}" y2="${H}" stroke="#FFFFFF" stroke-width="12"/>
                <line x1="${splitTop}" y1="0" x2="${splitBot}" y2="${H}" stroke="${palette.highlight}" stroke-width="4"/>
              </svg>`
            ),
            left: 0,
            top: 0,
          }
        );
      }
    } else if (activeLayout === 'hero-split' && imagePaths.length >= 2) {
      // Full vibrant hero + crisp glowing tilted secondary card inset
      const hero = await gradeCoverImage(imagePaths[0], W, H, 'attention');
      bgComposites.push({ input: hero, left: 0, top: 0 });

      const cardW = isVertical ? Math.round(W * 0.64) : Math.round(W * 0.36);
      const cardH = isVertical ? Math.round(H * 0.25) : Math.round(H * 0.56);
      const insetRaw = await gradeCoverImage(imagePaths[1], cardW, cardH, 'attention');
      const cardRadius = 26;
      const border = 8;

      const cardMask = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}"><rect x="0" y="0" width="${cardW}" height="${cardH}" rx="${cardRadius}" fill="#fff"/></svg>`
      );
      const roundedInset = await sharp(insetRaw)
        .composite([{ input: cardMask, blend: 'dest-in' }])
        .png()
        .toBuffer();

      const unrotatedCardBuf = await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW + border * 2 + 24}" height="${
            cardH + border * 2 + 24
          }">
            <defs>
              <filter id="cShad" x="-15%" y="-15%" width="140%" height="140%">
                <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#000000" flood-opacity="0.72"/>
              </filter>
            </defs>
            <rect x="12" y="12" width="${cardW + border * 2}" height="${cardH + border * 2}" rx="${
            cardRadius + border
          }" fill="#FFFFFF" filter="url(#cShad)"/>
          </svg>`
        )
      )
        .composite([{ input: roundedInset, left: 12 + border, top: 12 + border }])
        .png()
        .toBuffer();

      const framedCard = await sharp(unrotatedCardBuf)
        .rotate(isVertical ? -4 : rtl ? -4 : 4, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer({ resolveWithObject: true });

      const cardLeft = isVertical
        ? Math.round((W - framedCard.info.width) / 2)
        : rtl
        ? 44
        : W - framedCard.info.width - 42;
      const cardTop = isVertical
        ? Math.round(H * 0.08)
        : Math.round((H - framedCard.info.height) * 0.42);

      bgComposites.push({ input: framedCard.data, left: Math.max(0, cardLeft), top: Math.max(0, cardTop) });

      // Bold attention-grabbing curved arrow pointing toward the inset image (non-vertical)
      if (!isVertical) {
        const ax1 = rtl ? Math.round(W * 0.49) : Math.round(W * 0.51);
        const ay1 = Math.round(H * 0.23);
        const ax2 = rtl ? Math.round(W * 0.39) : Math.round(W * 0.61);
        const ay2 = Math.round(H * 0.30);
        const arrowSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
          <path d="M ${ax1} ${ay1} Q ${Math.round((ax1 + ax2) / 2)} ${ay1 - 55} ${ax2} ${ay2}" fill="none" stroke="#000000" stroke-width="18" stroke-linecap="round"/>
          <path d="M ${ax1} ${ay1} Q ${Math.round((ax1 + ax2) / 2)} ${ay1 - 55} ${ax2} ${ay2}" fill="none" stroke="${palette.highlight}" stroke-width="10" stroke-linecap="round"/>
          <circle cx="${ax2}" cy="${ay2}" r="14" fill="${palette.highlight}" stroke="#000000" stroke-width="5"/>
        </svg>`;
        bgComposites.push({ input: Buffer.from(arrowSvg), left: 0, top: 0 });
      }
    } else {
      // Bold Poster: full vibrant single hero photo
      const hero = await gradeCoverImage(imagePaths[0], W, H, 'attention');
      bgComposites.push({ input: hero, left: 0, top: 0 });
    }
  }

  // 3. Smart targeted dark readability scrim (leaves image vivid on focal zone!)
  const scrimSvg = isVertical
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs>
          <linearGradient id="vTop" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#05070D" stop-opacity="0.58"/>
            <stop offset="28%" stop-color="#05070D" stop-opacity="0.06"/>
            <stop offset="50%" stop-color="#05070D" stop-opacity="0.18"/>
            <stop offset="72%" stop-color="#05070D" stop-opacity="0.72"/>
            <stop offset="100%" stop-color="#05070D" stop-opacity="0.92"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#vTop)"/>
        <rect x="6" y="6" width="${W - 12}" height="${H - 12}" rx="0" fill="none" stroke="${palette.highlight}" stroke-width="8" stroke-opacity="0.75"/>
      </svg>`
    : activeLayout === 'impact-collage' || activeLayout === 'cinematic-duo'
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs>
          <linearGradient id="hBot" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#05070D" stop-opacity="0.22"/>
            <stop offset="40%" stop-color="#05070D" stop-opacity="0.06"/>
            <stop offset="68%" stop-color="#05070D" stop-opacity="0.68"/>
            <stop offset="100%" stop-color="#05070D" stop-opacity="0.92"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#hBot)"/>
        <rect x="5" y="5" width="${W - 10}" height="${H - 10}" fill="none" stroke="${palette.highlight}" stroke-width="8" stroke-opacity="0.78"/>
      </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
        <defs>
          <linearGradient id="hSide" x1="${rtl ? '100%' : '0%'}" y1="0%" x2="${rtl ? '0%' : '100%'}" y2="0%">
            <stop offset="0%" stop-color="#05070D" stop-opacity="0.88"/>
            <stop offset="52%" stop-color="#05070D" stop-opacity="0.56"/>
            <stop offset="85%" stop-color="#05070D" stop-opacity="0.12"/>
            <stop offset="100%" stop-color="#05070D" stop-opacity="0.04"/>
          </linearGradient>
          <linearGradient id="hEdge" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="65%" stop-color="#05070D" stop-opacity="0"/>
            <stop offset="100%" stop-color="#05070D" stop-opacity="0.55"/>
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#hSide)"/>
        <rect width="100%" height="100%" fill="url(#hEdge)"/>
        <rect x="5" y="5" width="${W - 10}" height="${H - 10}" fill="none" stroke="${palette.highlight}" stroke-width="8" stroke-opacity="0.75"/>
      </svg>`;

  bgComposites.push({ input: Buffer.from(scrimSvg), left: 0, top: 0 });

  // 4. High-CTR Retention Hook Badge Pill
  const badgeLayer = await renderBadgePill({
    text: badgeText,
    font: palette.fontSans,
    fontSize: isVertical ? 36 : 28,
    bgColor: palette.badgeBg,
    textColor: palette.badgeText,
    rtl,
  });

  // 5. Giant Ultra-Readable Stroked Caption
  const captionMaxW = isVertical
    ? Math.round(W * 0.86)
    : activeLayout === 'impact-collage' || activeLayout === 'cinematic-duo'
    ? Math.round(W * 0.86)
    : Math.round(W * 0.57);
  const captionMaxH = isVertical ? Math.round(H * 0.34) : Math.round(H * 0.52);

  const captionLayer = await renderStrokedCaptionLayer({
    text: caption,
    accentWord,
    font: palette.fontDisplay,
    maxWidth: captionMaxW,
    maxHeight: captionMaxH,
    initialFontSize: isVertical ? 116 : activeLayout === 'impact-collage' || activeLayout === 'cinematic-duo' ? 104 : 96,
    minFontSize: 48,
    align:
      isVertical || activeLayout === 'impact-collage' || activeLayout === 'cinematic-duo'
        ? 'centre'
        : rtl
        ? 'right'
        : 'left',
    rtl,
    highlightColor: palette.highlight,
    strokeWidth: isVertical ? 10 : 9,
  });

  // Place caption & badge inside strict YouTube/Shorts safe zones
  const padX = isVertical ? 56 : 54;
  const centeredHorizontal =
    isVertical || activeLayout === 'impact-collage' || activeLayout === 'cinematic-duo';

  const capLeft = centeredHorizontal
    ? Math.round((W - captionLayer.width) / 2)
    : rtl
    ? W - padX - captionLayer.width
    : padX;
  const capTop = isVertical
    ? Math.round(H * 0.62) - Math.round(captionLayer.height * 0.32)
    : centeredHorizontal
    ? H - captionLayer.height - 46
    : Math.round((H - captionLayer.height) / 2) + 28;

  const badgeLeft = isVertical
    ? Math.round((W - badgeLayer.width) / 2)
    : rtl
    ? W - padX - badgeLayer.width
    : padX;
  const badgeTop = isVertical
    ? Math.max(76, capTop - badgeLayer.height - 18)
    : centeredHorizontal
    ? 36
    : Math.max(36, capTop - badgeLayer.height - 10);

  bgComposites.push(
    {
      input: captionLayer.buffer,
      left: Math.max(8, Math.min(W - captionLayer.width - 8, capLeft)),
      top: Math.max(12, Math.min(H - captionLayer.height - 12, capTop)),
    },
    {
      input: badgeLayer.buffer,
      left: Math.max(16, Math.min(W - badgeLayer.width - 16, badgeLeft)),
      top: Math.max(18, Math.min(H - badgeLayer.height - 18, badgeTop)),
    }
  );

  // 6. Optional expressive emoji stamp (adds emotional face/symbol anchor)
  const cleanEmojis = splitGraphemeEmojis(params.emojis).slice(0, 1);
  if (cleanEmojis.length > 0) {
    try {
      const { data: emojiBuf, info: emojiInfo } = await sharp({
        text: {
          text: escapeXml(cleanEmojis[0]),
          font: isVertical ? 'Noto Color Emoji 124' : 'Noto Color Emoji 108',
          rgba: true,
        },
      })
        .png()
        .toBuffer({ resolveWithObject: true });

      const emLeft = isVertical
        ? Math.round((W - emojiInfo.width) / 2)
        : centeredHorizontal
        ? rtl
          ? 52
          : W - emojiInfo.width - 52
        : rtl
        ? 56
        : Math.max(W - emojiInfo.width - 56, padX + captionLayer.width - 40);
      const emTop = isVertical
        ? Math.max(40, badgeTop - emojiInfo.height - 20)
        : centeredHorizontal
        ? 28
        : 40;

      if (emLeft >= 8 && emLeft + emojiInfo.width <= W - 8 && emTop >= 8 && emTop + emojiInfo.height <= H - 8) {
        bgComposites.push({ input: emojiBuf, left: emLeft, top: emTop });
      }
    } catch {
      // Skip emoji if font glyph unavailable
    }
  }

  await canvas.composite(bgComposites).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toFile(outPath);

  // 7. Compute CTR score, actionable tips, and 3 retention concept alternatives
  const scoreRes = computeThumbnailScore({
    caption,
    title: params.title,
    badgeText,
    imageCount: imagePaths.length,
    hasAccent: Boolean(accentWord),
    isVertical,
    layout: activeLayout,
  });

  const concepts = buildRetentionConcepts({
    title: params.title,
    hookText: caption,
    badgeText,
    emojis: params.emojis,
    languageCode: params.languageCode,
    alternatives: params.alternatives,
    imageCount: imagePaths.length,
    retentionPlan: params.retentionPlan,
    isVertical,
  });

  return {
    thumbnailPath: outPath,
    thumbnailUrl: `/api/long-form/files/${encodeURIComponent(
      params.projectId
    )}/thumbnails/${encodeURIComponent(filename)}`,
    insights: {
      ctrScore: scoreRes.score,
      activeLayout,
      activeCaption: caption,
      activeBadge: badgeText,
      activeAccentWord: accentWord,
      imageCount: imagePaths.length,
      wordCount: scoreRes.wordCount,
      concepts,
      tips: scoreRes.tips,
      generatedAt: new Date().toISOString(),
    },
  };
}
