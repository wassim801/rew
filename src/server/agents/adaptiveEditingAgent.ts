import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  CameraEnergy,
  CameraFocusKeyframe,
  EditingProfileId,
  HighlightRecord,
  HookOverlayStyle,
  JumpCutPacing,
  ProjectLogoConfig,
  ProjectSourceVideo,
  StudioSettings,
  TranscriptSegment,
  TransitionStyle,
  VideoMetadata,
  WordTimestamp,
} from '../../types/studio';
import {
  extractDeterministicBriefSignals,
  sanitizeTextAgainstForbiddenTerms,
} from '../../utils/briefSignals';
import { resolveHighlightBgmSource } from '../audio/bgmGenerator';
import {
  inferSceneSfxCue,
  renderCompositeSfxTrack,
  resolveCustomSfxPath,
  resolveHighlightSfxMode,
  type SfxEvent,
} from '../audio/sfxGenerator';
import { EDITING_PROFILES } from '../categories';
import { PROJECTS_DIR, resolveSafePath } from '../db';
import {
  buildFallbackDynamicKeyframes,
  buildGamingSplitKeyframes,
  normalizeCameraKeyframes,
} from './cameraDirectorAgent';
import {
  type AlignedSubtitleCue,
  alignClipSubtitlesWithAudio,
} from './transcriptionAgent';
import { probeVideoMetadata } from './videoIngestionAgent';
import { deriveKeepSpansFromEditPlan } from './youtubeIntelligenceAgent';

const execFileAsync = promisify(execFile);

interface ResolvedLogoOverlay {
  path: string;
  widthPx: number;
  xExpr: string;
  yExpr: string;
  opacity: number;
}

function resolveLogoOverlayParams(
  logo?: ProjectLogoConfig | null,
  logoPath?: string | null,
  logoEnabled?: boolean
): ResolvedLogoOverlay | null {
  if (logoEnabled === false || !logo || !logoPath) return null;
  if (!fs.existsSync(logoPath)) return null;
  const sizePct = Math.max(8, Math.min(35, Number(logo.sizePct) || 16));
  const widthPx = Math.max(64, Math.min(440, Math.round((1080 * sizePct) / 100)));
  const opacity = Math.max(0.2, Math.min(1, Number(logo.opacity) || 0.92));
  let xExpr = 'W-w-44';
  let yExpr = '52';
  switch (logo.position) {
    case 'top-left':
      xExpr = '44';
      yExpr = '52';
      break;
    case 'top-right':
      xExpr = 'W-w-44';
      yExpr = '52';
      break;
    case 'bottom-left':
      xExpr = '44';
      yExpr = 'H-h-130';
      break;
    case 'bottom-right':
      xExpr = 'W-w-44';
      yExpr = 'H-h-130';
      break;
  }
  return {
    path: logoPath,
    widthPx,
    xExpr,
    yExpr,
    opacity,
  };
}

function hexToAssColor(hex: string): string {
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return '&H00F6823B'; // Studio blue in BGR
  }
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
}

function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped % 1) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\n/g, '\\N');
}

interface RenderSubtitleChunk {
  start: number;
  end: number;
  speaker: string;
  text: string;
  words?: WordTimestamp[];
}

/**
 * Splits voice-aligned cues into crisp 2-to-4 word beats, preserving exact
 * word-level timestamps when available so karaoke & SFX lock to spoken syllables.
 */
function buildRhythmicSubtitleChunks(
  alignedCues: AlignedSubtitleCue[],
  clipDuration: number
): RenderSubtitleChunk[] {
  const chunks: RenderSubtitleChunk[] = [];

  for (const cue of alignedCues) {
    const cStart = Math.max(0, cue.start);
    const cEnd = Math.min(clipDuration, cue.end);
    if (cEnd - cStart < 0.15) continue;

    const cueWords =
      Array.isArray(cue.words) && cue.words.length > 0
        ? cue.words
        : cue.text
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((w) => ({ word: w, start: -1, end: -1 }));
    if (cueWords.length === 0) continue;

    // Group words cleanly: max 4 words or ~22 characters per subtitle screen
    const groups: Array<Array<{ word: string; start: number; end: number }>> = [];
    let current: Array<{ word: string; start: number; end: number }> = [];
    for (const item of cueWords) {
      const candidateLen = [...current.map((c) => c.word), item.word].join(' ').length;
      if (current.length >= 4 || (current.length >= 2 && candidateLen > 22)) {
        groups.push(current);
        current = [item];
      } else {
        current.push(item);
      }
    }
    if (current.length > 0) {
      groups.push(current);
    }
    // Rebalance single-word trailing orphan when previous group has >=3 words
    if (
      groups.length >= 2 &&
      groups[groups.length - 1].length === 1 &&
      groups[groups.length - 2].length >= 3
    ) {
      const moved = groups[groups.length - 2].pop();
      if (moved) {
        groups[groups.length - 1].unshift(moved);
      }
    }

    const totalWeight =
      groups.reduce((acc, grp) => acc + Math.max(2, grp.map((w) => w.word).join('').length), 0) || 1;
    const totalDur = Math.max(0.25, cEnd - cStart);
    let cursor = cStart;

    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i];
      const hasExactWords = grp.every((w) => w.start >= 0 && w.end > w.start);
      let gStart: number;
      let gEnd: number;
      let chunkWordTimings: WordTimestamp[];

      if (hasExactWords) {
        gStart = Math.max(0, Math.min(clipDuration - 0.12, grp[0].start));
        gEnd = Math.min(clipDuration, Math.max(gStart + 0.18, grp[grp.length - 1].end));
        chunkWordTimings = grp.map((w) => ({
          word: w.word,
          start: Math.max(gStart, Math.min(gEnd, w.start)),
          end: Math.min(gEnd, Math.max(w.start + 0.04, w.end)),
        }));
      } else {
        const weight = Math.max(2, grp.map((w) => w.word).join('').length);
        const fracDur = i === groups.length - 1 ? cEnd - cursor : (totalDur * weight) / totalWeight;
        gStart = Math.max(0, cursor);
        gEnd = Math.min(clipDuration, Math.max(gStart + 0.2, gStart + fracDur));
        const charSum = grp.reduce((acc, w) => acc + Math.max(2, w.word.length), 0) || 1;
        let wCursor = gStart;
        chunkWordTimings = grp.map((w, wIdx) => {
          const wDur = ((gEnd - gStart) * Math.max(2, w.word.length)) / charSum;
          const ws = wCursor;
          const we = wIdx === grp.length - 1 ? gEnd : Math.min(gEnd, ws + wDur);
          wCursor = we;
          return { word: w.word, start: ws, end: Math.max(ws + 0.04, we) };
        });
      }

      chunks.push({
        start: gStart,
        end: gEnd,
        speaker: cue.speaker || 'Speaker 1',
        text: grp.map((w) => w.word).join(' '),
        words: chunkWordTimings,
      });
      cursor = gEnd;
    }
  }

  return chunks;
}

function buildKaraokeWordTags(
  text: string,
  chunkStartSec: number,
  durationSec: number,
  keywords: string[],
  highlightAssColor: string,
  stylePreset: HighlightRecord['subtitleStyle'],
  isArabic: boolean,
  wordTimings?: WordTimestamp[]
): string {
  const safe = escapeAssText(text);
  const words = safe.split(' ').filter(Boolean);
  if (words.length === 0) return safe;

  const lowerKeywords = (keywords ?? [])
    .flatMap((k) => k.toLowerCase().split(/\s+/))
    .filter((w) => w.length >= 3);

  // Preserve connected RTL glyph shaping in HarfBuzz for Arabic text without mid-line \k splits
  if (isArabic || stylePreset === 'minimal-caption') {
    return words.join(' ');
  }

  const hasExactTimings = Boolean(wordTimings && wordTimings.length === words.length);
  const totalWeight = words.reduce((acc, w) => acc + Math.max(2, w.length), 0) || 1;
  const totalCs = Math.max(20, Math.round(durationSec * 100));

  if (stylePreset === 'karaoke-pop') {
    let usedCs = 0;
    return words
      .map((tok, idx) => {
        let startMs: number;
        let endMs: number;
        if (hasExactTimings && wordTimings) {
          const wt = wordTimings[idx];
          startMs = Math.max(0, Math.round((wt.start - chunkStartSec) * 1000));
          endMs = Math.max(startMs + 60, Math.round((wt.end - chunkStartSec) * 1000));
        } else {
          const wWeight = Math.max(2, tok.length);
          const cs =
            idx === words.length - 1
              ? Math.max(8, totalCs - usedCs)
              : Math.max(8, Math.round((totalCs * wWeight) / totalWeight));
          startMs = usedCs * 10;
          usedCs += cs;
          endMs = usedCs * 10;
        }
        const popInMs = Math.min(endMs, startMs + 50);
        const popOutMs = endMs + 60;
        const cleanTok = tok.replace(/[.,!?;:"'()«»؟،]/g, '').toLowerCase();
        const isKw = lowerKeywords.includes(cleanTok);
        const displayTok = isKw ? tok.toUpperCase() : tok;
        if (isKw) {
          return `{\\r\\c${highlightAssColor}&\\fscx108\\fscy108\\t(${startMs},${popInMs},\\fscx120\\fscy120)\\t(${endMs},${popOutMs},\\fscx110\\fscy110)}${displayTok}{\\r}`;
        }
        return `{\\r\\t(${startMs},${popInMs},\\c${highlightAssColor}&\\fscx114\\fscy114)\\t(${endMs},${popOutMs},\\c&H00FFFFFF&\\fscx100\\fscy100)}${displayTok}{\\r}`;
      })
      .join(' ');
  }

  if (stylePreset === 'bold-highlight') {
    let usedCs = 0;
    return words
      .map((tok, idx) => {
        let cs: number;
        if (hasExactTimings && wordTimings) {
          const wt = wordTimings[idx];
          cs = Math.max(6, Math.round((wt.end - wt.start) * 100));
        } else {
          const wWeight = Math.max(2, tok.length);
          cs =
            idx === words.length - 1
              ? Math.max(8, totalCs - usedCs)
              : Math.max(8, Math.round((totalCs * wWeight) / totalWeight));
          usedCs += cs;
        }
        const cleanTok = tok.replace(/[.,!?;:"'()«»؟،]/g, '').toLowerCase();
        const isKw = lowerKeywords.includes(cleanTok);
        const displayTok = tok;
        return `{\\k${cs}}${isKw ? `{\\fscx112\\fscy112}${displayTok}{\\fscx100\\fscy100}` : displayTok}`;
      })
      .join(' ');
  }

  // 'clean' style: crisp keyword color pop without changing unread base styling
  return words
    .map((tok) => {
      const cleanTok = tok.replace(/[.,!?;:"'()«»؟،]/g, '').toLowerCase();
      if (lowerKeywords.includes(cleanTok)) {
        return `{\\c${highlightAssColor}\\b1}${tok}{\\c&H00FFFFFF&\\b0}`;
      }
      return tok;
    })
    .join(' ');
}

function buildHookHeadline(title: string): string {
  const cleaned = title.replace(/\s+/g, ' ').trim();
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length <= 7) return cleaned;
  return `${words.slice(0, 6).join(' ')}…`;
}

export function resolveEffectiveHookStyle(
  highlight: Pick<HighlightRecord, 'hookStyle' | 'editingProfile' | 'categoryId' | 'title' | 'description'>,
  projectBrief?: string
): Exclude<HookOverlayStyle, 'auto'> {
  const signals = extractDeterministicBriefSignals(projectBrief || '');
  const isGaming = highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming';
  const forbidBlur = signals.noBlurBackground || isGaming;

  if (highlight.hookStyle && highlight.hookStyle !== 'auto') {
    if (highlight.hookStyle === 'blurred-callout' && forbidBlur) {
      return 'marker-highlight';
    }
    return highlight.hookStyle;
  }

  if (signals.noExcessiveEffects || signals.originalAudioOnly) {
    return highlight.editingProfile === 'Comedy' ? 'floating-badge' : 'marker-highlight';
  }
  if (isGaming) return 'kinetic-impact';
  if (highlight.editingProfile === 'Comedy' || highlight.categoryId === 'comedy') {
    return 'floating-badge';
  }
  if (
    !forbidBlur &&
    /\b(product|unbox|item|review|show|kitsch|detail|close-up|showcase)\b/i.test(
      `${projectBrief || ''} ${highlight.title} ${highlight.description}`
    )
  ) {
    return 'blurred-callout';
  }
  if (highlight.editingProfile === 'Educational' || highlight.editingProfile === 'Podcast') {
    return 'marker-highlight';
  }
  return 'marker-highlight';
}

interface ReactionPopCue {
  emoji: string;
  timeSec: number;
}

function detectKeywordReactionPops(
  alignedCues: AlignedSubtitleCue[],
  clipDuration: number
): ReactionPopCue[] {
  const rules: Array<{ re: RegExp; emoji: string }> = [
    { re: /\b(shock|shocked|omg|what|crazy|insane|unbelievable|no way|scream|wait)\b/i, emoji: '😱' },
    { re: /\b(fire|clutch|win|winner|best|lit|insane|goat|amazing|incredible)\b/i, emoji: '🔥' },
    { re: /\b(tip|hack|smart|idea|secret|genius|learned|truth|reason)\b/i, emoji: '💡' },
    { re: /\b(gift|present|unbox|prize|free|deal|kitsch|love|cute)\b/i, emoji: '🎁' },
    { re: /\b(wrong|mistake|fail|warning|never|stop|oops|alert|avoid)\b/i, emoji: '🚨' },
    { re: /\b(lol|haha|funny|laugh|joke|comedy|hilarious)\b/i, emoji: '😂' },
    { re: /\b(boom|fast|instant|power|boost|zap|energy)\b/i, emoji: '⚡' },
  ];

  const pops: ReactionPopCue[] = [];
  let lastTime = -10;

  for (const cue of alignedCues) {
    const wordList =
      Array.isArray(cue.words) && cue.words.length > 0
        ? cue.words
        : [{ word: cue.text, start: cue.start, end: cue.end }];

    for (const w of wordList) {
      if (w.start < 0.8 || w.start > clipDuration - 1.2) continue;
      if (w.start - lastTime < 2.8) continue;
      const hit = rules.find((r) => r.re.test(w.word));
      if (hit) {
        pops.push({ emoji: hit.emoji, timeSec: Number(w.start.toFixed(2)) });
        lastTime = w.start;
        break;
      }
    }
    if (pops.length >= 3) break;
  }

  return pops;
}

export function generateAssSubtitleFile(params: {
  outAssPath: string;
  highlight: HighlightRecord;
  alignedCues: AlignedSubtitleCue[];
  clipDuration: number;
  settings: StudioSettings;
  languageCode: string;
  projectBrief?: string;
}): { chunks: RenderSubtitleChunk[] } {
  const { outAssPath, highlight, alignedCues, clipDuration, settings, languageCode, projectBrief } = params;
  const briefSig = extractDeterministicBriefSignals(projectBrief || '');
  const isArabic = languageCode === 'ar' || /[\u0600-\u06FF]/.test(alignedCues.map((c) => c.text).join(' '));
  const fontName = isArabic ? 'Noto Sans Arabic' : 'Noto Sans';
  const baseFontSize = Math.max(38, Math.min(72, settings.subtitleFontSize || 54));
  const assHighlightColor = hexToAssColor(
    briefSig.whiteOutlineText ? '#FFFFFF' : highlight.highlightColor || settings.defaultHighlightColor
  );

  const subFontSize = briefSig.whiteOutlineText
    ? Math.max(56, Math.min(72, baseFontSize + 6))
    : highlight.subtitleStyle === 'karaoke-pop'
    ? Math.min(72, baseFontSize + 8)
    : highlight.subtitleStyle === 'bold-highlight'
    ? Math.min(68, baseFontSize + 4)
    : highlight.subtitleStyle === 'minimal-caption'
    ? Math.max(38, baseFontSize - 8)
    : baseFontSize;

  const isGamingStyle = highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming';
  const isGamingSplit = highlight.cropMode === 'split-screen' && isGamingStyle;
  const hookStyle = resolveEffectiveHookStyle(highlight, projectBrief);

  // In karaoke-pop, base text stays crisp white while spoken word & keywords pop yellow;
  // in bold-highlight, \k sweeps from white to accent color.
  const primaryColor =
    briefSig.whiteOutlineText
      ? '&H00FFFFFF'
      : highlight.subtitleStyle === 'bold-highlight'
      ? assHighlightColor
      : '&H00FFFFFF';
  const secondaryColor = '&H00FFFFFF';

  const useBoxCaption =
    !isArabic &&
    !briefSig.whiteOutlineText &&
    (highlight.subtitleStyle === 'clean' || highlight.subtitleStyle === 'minimal-caption');
  const borderStyle = useBoxCaption ? 3 : 1;
  const outlineColour = briefSig.whiteOutlineText
    ? '&H00000000'
    : useBoxCaption
    ? '&HAA080D1A'
    : '&H0005070D';
  const backColour = briefSig.whiteOutlineText
    ? '&H88000000'
    : useBoxCaption
    ? '&HAA080D1A'
    : '&HB004060B';
  const outlineWidth = briefSig.whiteOutlineText
    ? 6.4
    : useBoxCaption
    ? 14
    : highlight.subtitleStyle === 'karaoke-pop'
    ? 5.6
    : 4.0;
  const shadowDepth = useBoxCaption ? 0 : briefSig.whiteOutlineText ? 2.4 : 3.2;
  const subAlignment = isGamingSplit ? 8 : 2;
  const marginV = isGamingSplit
    ? 815
    : highlight.cropMode === 'split-screen'
    ? 240
    : briefSig.protectProductAndFaceSafeZone
    ? 275
    : highlight.subtitleStyle === 'minimal-caption'
    ? 250
    : 360;
  const boldFlag = highlight.subtitleStyle === 'minimal-caption' && !briefSig.whiteOutlineText ? 0 : -1;

  const ctaBorderStyle = briefSig.whiteOutlineText ? 1 : 3;
  const ctaOutlineColour = briefSig.whiteOutlineText ? '&H00000000' : '&HC80A1020';
  const ctaBackColour = briefSig.whiteOutlineText ? '&H88000000' : '&HC80A1020';
  const ctaOutlineWidth = briefSig.whiteOutlineText ? 4.8 : 11;
  const ctaShadowDepth = briefSig.whiteOutlineText ? 2.2 : 0;
  const ctaFontSize = briefSig.whiteOutlineText ? 30 : 28;
  const ctaFontName = isArabic ? 'Noto Sans' : fontName;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${subFontSize},${primaryColor},${secondaryColor},${outlineColour},${backColour},${boldFlag},0,0,0,100,100,0,0,${borderStyle},${outlineWidth},${shadowDepth},${subAlignment},64,64,${marginV},1
Style: HookCard,${fontName},40,&H00FFFFFF,&H00FFFFFF,&HD8080D1A,&HD8080D1A,-1,0,0,0,100,100,0.4,0,3,18,0,8,76,76,178,1
Style: HookWhiteOutline,${fontName},48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H88000000,-1,0,0,0,100,100,0.2,0,1,6.4,2.4,8,72,72,118,1
Style: HookMarker,${fontName},42,&H00080D1A,&H00080D1A,&H00080D1A,&H00000000,-1,0,0,0,100,100,0.2,0,1,0,0,8,84,84,186,1
Style: HookMarkerSwipe,Noto Sans,10,${assHighlightColor},${assHighlightColor},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: HookCallout,${fontName},38,&H00FFFFFF,&H00FFFFFF,&HC80A1020,&HC80A1020,-1,0,0,0,100,100,0.3,0,3,22,0,8,80,80,192,1
Style: HookGaming,${fontName},46,&H00FFFFFF,&H00FFFFFF,&H0005070D,&HB004060B,-1,0,0,0,100,100,0.2,0,1,5.2,3,8,64,64,58,1
Style: HookAccent,${fontName},23,&H00090E1A,&H00090E1A,${assHighlightColor},${assHighlightColor},-1,0,0,0,100,100,1.4,0,3,8,0,8,76,76,132,1
Style: ReactionPop,Noto Color Emoji,76,&H00FFFFFF,&H00FFFFFF,&H0005070D,&H00000000,0,0,0,0,100,100,0,0,1,2,2,5,20,20,20,1
Style: ProgressTrack,Noto Sans,10,&H66000000,&H66000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: ProgressFill,Noto Sans,10,${assHighlightColor},${assHighlightColor},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: CtaBanner,${ctaFontName},${ctaFontSize},&H00FFFFFF,&H00FFFFFF,${ctaOutlineColour},${ctaBackColour},-1,0,0,0,100,100,1.0,0,${ctaBorderStyle},${ctaOutlineWidth},${ctaShadowDepth},2,80,80,148,1
Style: Watermark,Noto Sans,25,&HA8E2E8F0,&H000000FF,&H90080C16,&H00000000,-1,0,0,0,100,100,0.5,0,1,2,0,9,40,48,54,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const chunks = buildRhythmicSubtitleChunks(alignedCues, clipDuration);
  const lines: string[] = [];

  for (const chunk of chunks) {
    const startStr = formatAssTime(chunk.start);
    const endStr = formatAssTime(Math.min(clipDuration, chunk.end));
    const styled = buildKaraokeWordTags(
      chunk.text,
      chunk.start,
      chunk.end - chunk.start,
      highlight.keywords,
      assHighlightColor,
      briefSig.whiteOutlineText ? 'clean' : highlight.subtitleStyle,
      isArabic,
      chunk.words
    );
    const animTag =
      briefSig.whiteOutlineText
        ? '{\\fad(45,45)}'
        : highlight.subtitleStyle === 'karaoke-pop'
        ? '{\\fscx110\\fscy110\\t(0,90,\\fscx100\\fscy100)}'
        : highlight.subtitleStyle === 'bold-highlight'
        ? '{\\fscx105\\fscy105\\t(0,80,\\fscx100\\fscy100)}'
        : '{\\fad(45,45)}';
    lines.push(`Dialogue: 0,${startStr},${endStr},Default,,0,0,0,,${animTag}${styled}`);
  }

  // Animated Visual Hook Templates inside TikTok/Reels/Shorts safe zones
  const rawHookHeadline = sanitizeTextAgainstForbiddenTerms(
    (highlight.hookHeadline || highlight.title).trim(),
    briefSig.forbiddenTerms,
    briefSig.requiredBrandTerms
  );
  if (highlight.subtitleStyle !== 'minimal-caption' && clipDuration >= 3.2 && rawHookHeadline) {
    const hookDur = Math.min(isGamingStyle ? 2.8 : 3.2, clipDuration * 0.45);
    const hookEndStr = formatAssTime(hookDur);
    const hookText = escapeAssText(buildHookHeadline(rawHookHeadline));

    if (briefSig.whiteOutlineText) {
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookWhiteOutline,,0,0,0,,{\\fad(60,180)}${hookText}`
      );
    } else if (isGamingStyle) {
      const hookWords = hookText.split(' ').filter(Boolean);
      const formattedHook = hookWords
        .map((w, idx) =>
          idx === hookWords.length - 1 || idx === 0
            ? `{\\c${assHighlightColor}&}${w.toUpperCase()}{\\c&H00FFFFFF&}`
            : w.toUpperCase()
        )
        .join(' ');
      if (hookStyle === 'marker-highlight') {
        lines.push(
          `Dialogue: 1,0:00:00.00,${hookEndStr},HookMarkerSwipe,,0,0,0,,{\\an7\\pos(130,52)\\org(130,52)\\fscx1\\fscy100\\t(0,220,\\fscx100)\\fad(30,180)\\p1}m 0 0 l 820 0 l 806 68 l -14 68{\\p0}`
        );
        lines.push(
          `Dialogue: 2,0:00:00.00,${hookEndStr},HookGaming,,0,0,0,,{\\c&H00080D1A&\\outline0\\shad0\\fad(40,180)}${hookText.toUpperCase()}`
        );
      } else {
        lines.push(
          `Dialogue: 2,0:00:00.00,${hookEndStr},HookGaming,,0,0,0,,{\\fscx112\\fscy112\\t(0,110,\\fscx100\\fscy100)\\fad(60,180)}${formattedHook}`
        );
      }
    } else if (hookStyle === 'marker-highlight') {
      lines.push(
        `Dialogue: 1,0:00:00.00,${hookEndStr},HookMarkerSwipe,,0,0,0,,{\\an7\\pos(110,168)\\org(110,168)\\fscx1\\fscy100\\t(0,250,\\fscx100)\\fad(35,200)\\p1}m 0 0 l 860 0 l 842 94 l -18 94{\\p0}`
      );
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookMarker,,0,0,0,,{\\fad(60,200)}${hookText}`
      );
    } else if (hookStyle === 'floating-badge') {
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookAccent,,0,0,0,,{\\move(540,115,540,145,0,200)\\fad(80,200)}${escapeAssText(
          highlight.categoryName.toUpperCase()
        )}`
      );
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookCard,,0,0,0,,{\\move(540,165,540,205,0,220)\\fad(80,200)}${hookText}`
      );
    } else if (hookStyle === 'blurred-callout') {
      lines.push(
        `Dialogue: 1,0:00:00.00,${hookEndStr},HookAccent,,0,0,0,,{\\fad(90,200)}SPOTLIGHT`
      );
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookCallout,,0,0,0,,{\\fscx108\\fscy108\\t(0,140,\\fscx100\\fscy100)\\fad(90,220)}${hookText}`
      );
    } else {
      // 'kinetic-impact'
      const hookWords = hookText.split(' ').filter(Boolean);
      const impactText = hookWords
        .map((w, idx) =>
          idx === 0 || idx === hookWords.length - 1
            ? `{\\c${assHighlightColor}&}${w}{\\c&H00FFFFFF&}`
            : w
        )
        .join(' ');
      lines.push(
        `Dialogue: 2,0:00:00.00,${hookEndStr},HookCard,,0,0,0,,{\\fscx114\\fscy114\\t(0,130,\\fscx100\\fscy100)\\fad(70,200)}${impactText}`
      );
    }
  }

  // Keyword-synced reaction pops in clean TikTok/Reels/Shorts safe zone (disabled when brief avoids excessive effects)
  if (
    highlight.subtitleStyle !== 'minimal-caption' &&
    clipDuration >= 4.0 &&
    !briefSig.noExcessiveEffects &&
    !briefSig.originalAudioOnly
  ) {
    const reactions = detectKeywordReactionPops(alignedCues, clipDuration);
    const rxX = isGamingSplit ? 880 : 540;
    const rxY = isGamingSplit ? 855 : 390;
    for (const rx of reactions) {
      const rxStart = formatAssTime(rx.timeSec);
      const rxEnd = formatAssTime(Math.min(clipDuration - 0.1, rx.timeSec + 1.05));
      lines.push(
        `Dialogue: 2,${rxStart},${rxEnd},ReactionPop,,0,0,0,,{\\an5\\pos(${rxX},${rxY})\\fscx20\\fscy20\\t(0,110,\\fscx122\\fscy122)\\t(110,200,\\fscx100\\fscy100)\\fad(40,220)}${rx.emoji}`
      );
    }
  }

  // Smooth Animated Progress Bar across bottom edge
  const endClipStr = formatAssTime(clipDuration);
  const totalMs = Math.max(500, Math.round(clipDuration * 1000));
  lines.push(
    `Dialogue: 3,0:00:00.00,${endClipStr},ProgressTrack,,0,0,0,,{\\an7\\pos(0,1911)\\p1}m 0 0 l 1080 0 l 1080 9 l 0 9{\\p0}`
  );
  lines.push(
    `Dialogue: 4,0:00:00.00,${endClipStr},ProgressFill,,0,0,0,,{\\an7\\pos(0,1911)\\org(0,1911)\\fscx1\\fscy100\\t(0,${totalMs},\\fscx100)\\p1}m 0 0 l 1080 0 l 1080 9 l 0 9{\\p0}`
  );

  if (highlight.ctaOverlayEnabled !== false) {
    const rawCtaText =
      sanitizeTextAgainstForbiddenTerms(
        (settings.ctaOverlayText || 'LIKE & SUBSCRIBE').trim() || 'LIKE & SUBSCRIBE',
        briefSig.forbiddenTerms,
        briefSig.requiredBrandTerms
      ) || 'LIKE & SUBSCRIBE';
    const isArabicCta = /[\u0600-\u06FF]/.test(rawCtaText);
    const ctaStartSec = Math.min(0.2, Math.max(0, clipDuration * 0.08));
    const ctaEndSec = Math.max(ctaStartSec + 0.25, clipDuration - 0.05);
    const ctaStartStr = formatAssTime(ctaStartSec);
    const ctaEndStr = formatAssTime(ctaEndSec);

    let styledCta = escapeAssText(rawCtaText);
    if (!isArabicCta && !briefSig.whiteOutlineText) {
      const ampIdx = rawCtaText.indexOf('&');
      if (ampIdx > 0 && ampIdx < rawCtaText.length - 1) {
        const leftPart = escapeAssText(rawCtaText.slice(0, ampIdx).trim());
        const rightPart = escapeAssText(rawCtaText.slice(ampIdx + 1).trim());
        styledCta = `${leftPart} {\\c${assHighlightColor}&}&{\\c&H00FFFFFF&} ${rightPart}`;
      }
    }

    let pulseTag = '';
    if (clipDuration >= 5.0) {
      const pulseStartMs = Math.max(1500, Math.round((clipDuration - 3.6 - ctaStartSec) * 1000));
      pulseTag = `\\t(${pulseStartMs},${pulseStartMs + 160},\\fscx110\\fscy110)\\t(${
        pulseStartMs + 160
      },${pulseStartMs + 340},\\fscx100\\fscy100)`;
    }

    lines.push(
      `Dialogue: 5,${ctaStartStr},${ctaEndStr},CtaBanner,,0,0,0,,{\\fad(160,160)\\fscx92\\fscy92\\t(0,180,\\fscx100\\fscy100)${pulseTag}}${styledCta}`
    );
  }

  if (highlight.watermarkEnabled && settings.watermarkText.trim()) {
    const wmText = escapeAssText(settings.watermarkText.trim());
    lines.push(`Dialogue: 5,0:00:00.00,${endClipStr},Watermark,,0,0,0,,${wmText}`);
  }

  fs.writeFileSync(outAssPath, header + lines.join('\n') + '\n', 'utf-8');
  return { chunks };
}

interface MontageShot {
  start: number;
  end: number;
  zoomExpr: string;
  focusXExpr: string;
  focusYExpr: string;
  secZoomExpr: string;
  secFocusXExpr: string;
  secFocusYExpr: string;
  shakeXExpr: string;
  shakeYExpr: string;
  hasShake: boolean;
}

function resolveEffectiveJumpCutPacing(highlight: HighlightRecord): Exclude<JumpCutPacing, 'auto'> {
  if (highlight.jumpCutPacing && highlight.jumpCutPacing !== 'auto') {
    return highlight.jumpCutPacing;
  }
  switch (highlight.editingProfile) {
    case 'Gaming':
      return 'aggressive';
    case 'Dynamic':
    case 'Comedy':
    case 'Podcast':
    case 'Educational':
      return 'tight';
    case 'Cinematic':
    case 'Travel':
    case 'Minimal':
    default:
      return 'off';
  }
}

async function computeJumpCutKeepSegments(params: {
  sourcePath: string;
  rangeStart: number;
  rangeEnd: number;
  mode: Exclude<JumpCutPacing, 'auto'>;
  hasAudio: boolean;
}): Promise<Array<{ start: number; end: number }>> {
  const { sourcePath, rangeStart, rangeEnd, mode, hasAudio } = params;
  const totalSpan = Math.max(0.5, rangeEnd - rangeStart);
  if (mode === 'off' || !hasAudio || totalSpan < 2.2) {
    return [{ start: rangeStart, end: rangeEnd }];
  }

  const minSilenceDur = mode === 'aggressive' ? 0.34 : 0.52;
  const noiseDb = mode === 'aggressive' ? '-36dB' : '-35dB';
  const padSec = mode === 'aggressive' ? 0.09 : 0.13;
  const mergeGapSec = mode === 'aggressive' ? 0.22 : 0.36;
  const maxSubCuts = mode === 'aggressive' ? 12 : 8;

  try {
    const preSeek = Math.max(0, Number((rangeStart - 2.0).toFixed(3)));
    const fineSeek = Number((rangeStart - preSeek).toFixed(3));
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-nostats',
        '-ss',
        String(preSeek),
        '-i',
        sourcePath,
        '-ss',
        String(fineSeek),
        '-t',
        String(totalSpan.toFixed(3)),
        '-vn',
        '-af',
        `silencedetect=noise=${noiseDb}:d=${minSilenceDur}`,
        '-f',
        'null',
        '-',
      ],
      { maxBuffer: 5 * 1024 * 1024 }
    );

    const silences: Array<{ start: number; end: number }> = [];
    let pendingStart: number | null = null;
    for (const line of stderr.split(/\r?\n/)) {
      const sm = line.match(/silence_start:\s*([0-9.]+)/);
      if (sm) pendingStart = Number(sm[1]);
      const em = line.match(/silence_end:\s*([0-9.]+)/);
      if (em) {
        const sEnd = Number(em[1]);
        silences.push({ start: pendingStart ?? 0, end: sEnd });
        pendingStart = null;
      }
    }
    if (pendingStart !== null && pendingStart < totalSpan) {
      silences.push({ start: pendingStart, end: totalSpan });
    }

    if (silences.length === 0) {
      return [{ start: rangeStart, end: rangeEnd }];
    }

    // Derive active speech bursts inside [0, totalSpan]
    const speech: Array<{ start: number; end: number }> = [];
    let cursor = 0;
    for (const sil of silences) {
      const sStart = Math.max(0, Math.min(totalSpan, sil.start));
      const sEnd = Math.max(sStart, Math.min(totalSpan, sil.end));
      if (sStart - cursor >= 0.24) {
        speech.push({ start: cursor, end: sStart });
      }
      cursor = Math.max(cursor, sEnd);
    }
    if (totalSpan - cursor >= 0.24) {
      speech.push({ start: cursor, end: totalSpan });
    }

    if (speech.length === 0) {
      return [{ start: rangeStart, end: rangeEnd }];
    }

    // Add natural breath pad and merge adjacent spans
    const merged: Array<{ start: number; end: number }> = [];
    for (const sp of speech) {
      const pStart = Math.max(0, sp.start - padSec);
      const pEnd = Math.min(totalSpan, sp.end + padSec);
      if (merged.length > 0 && pStart - merged[merged.length - 1].end <= mergeGapSec) {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, pEnd);
      } else {
        merged.push({ start: pStart, end: pEnd });
      }
    }

    // Filter out tiny blips & cap sub-cuts by merging closest gaps
    const filtered = merged.filter((m) => m.end - m.start >= 0.45);
    while (filtered.length > maxSubCuts) {
      let bestGapIdx = 0;
      let smallestGap = Infinity;
      for (let i = 0; i < filtered.length - 1; i++) {
        const gap = filtered[i + 1].start - filtered[i].end;
        if (gap < smallestGap) {
          smallestGap = gap;
          bestGapIdx = i;
        }
      }
      filtered[bestGapIdx].end = filtered[bestGapIdx + 1].end;
      filtered.splice(bestGapIdx + 1, 1);
    }

    if (filtered.length === 0) {
      return [{ start: rangeStart, end: rangeEnd }];
    }

    const keptTotal = filtered.reduce((acc, s) => acc + (s.end - s.start), 0);
    const saved = totalSpan - keptTotal;

    // Preserve visual-only / B-roll clips instead of deleting >58% of duration
    if (keptTotal < 2.0 || keptTotal < totalSpan * 0.42 || saved < 0.35) {
      return [{ start: rangeStart, end: rangeEnd }];
    }

    return filtered.map((s) => ({
      start: Number((rangeStart + s.start).toFixed(3)),
      end: Number((rangeStart + s.end).toFixed(3)),
    }));
  } catch {
    return [{ start: rangeStart, end: rangeEnd }];
  }
}

function remapOriginalTimeToJumpTimeline(
  origAbsSec: number,
  keepSpans: Array<{ start: number; end: number }>
): number {
  let cursor = 0;
  for (let i = 0; i < keepSpans.length; i++) {
    const sp = keepSpans[i];
    const spanDur = Math.max(0.05, sp.end - sp.start);
    if (origAbsSec <= sp.start) return Number(cursor.toFixed(2));
    if (origAbsSec <= sp.end) {
      return Number((cursor + (origAbsSec - sp.start)).toFixed(2));
    }
    cursor += spanDur;
  }
  return Number(Math.max(0, cursor - 0.1).toFixed(2));
}

function buildJumpCutRemappedKeyframes(params: {
  keyframes: CameraFocusKeyframe[] | undefined;
  rangeStart: number;
  keepSpans: Array<{ start: number; end: number }>;
  totalJumpDur: number;
  punchOnJumpCuts: boolean;
}): CameraFocusKeyframe[] | undefined {
  const { keyframes, rangeStart, keepSpans, totalJumpDur, punchOnJumpCuts } = params;
  if ((!keyframes || keyframes.length === 0) && (!punchOnJumpCuts || keepSpans.length < 2)) {
    return keyframes;
  }

  const remapped: CameraFocusKeyframe[] = (keyframes ?? []).map((kf) => ({
    ...kf,
    timeOffset: remapOriginalTimeToJumpTimeline(rangeStart + kf.timeOffset, keepSpans),
  }));

  if (punchOnJumpCuts && keepSpans.length >= 2) {
    let cursor = 0;
    for (let i = 0; i < keepSpans.length - 1; i++) {
      cursor += keepSpans[i].end - keepSpans[i].start;
      const nearExisting = remapped.some((k) => Math.abs(k.timeOffset - cursor) < 0.72);
      if (!nearExisting && cursor < totalJumpDur - 0.45) {
        const prev = remapped.filter((k) => k.timeOffset <= cursor).pop() ?? remapped[0];
        const baseZ = prev ? prev.zoom : 1.18;
        const nextZ = i % 2 === 0 ? Math.min(1.48, baseZ + 0.14) : Math.max(1.06, baseZ - 0.14);
        remapped.push({
          timeOffset: Number(cursor.toFixed(2)),
          focusX: prev?.focusX ?? 0.5,
          focusY: prev?.focusY ?? 0.46,
          zoom: Number(nextZ.toFixed(2)),
          motion: nextZ > baseZ ? 'snap-zoom-in' : 'zoom-out-reveal',
          targetLabel: prev?.targetLabel || 'Jump cut punch',
          secondaryFocusX: prev?.secondaryFocusX,
          secondaryFocusY: prev?.secondaryFocusY,
          secondaryZoom: prev?.secondaryZoom,
          secondaryLabel: prev?.secondaryLabel,
        });
      }
    }
  }

  return normalizeCameraKeyframes(remapped, totalJumpDur);
}

async function buildJumpCutStitchedSource(params: {
  sourcePath: string;
  keepSpans: Array<{ start: number; end: number }>;
  hasAudio: boolean;
  outMovPath: string;
}): Promise<{ path: string; duration: number }> {
  const { sourcePath, keepSpans, hasAudio, outMovPath } = params;
  const minStart = keepSpans[0].start;
  const maxEnd = keepSpans[keepSpans.length - 1].end;
  const preSeek = Math.max(0, Number((minStart - 3.5).toFixed(3)));
  const totalSpanWindow = Number((maxEnd - preSeek + 1.0).toFixed(3));

  const filterParts: string[] = [];
  const vSplits = keepSpans.map((_, i) => `[vs${i}]`).join('');
  filterParts.push(`[0:v]split=${keepSpans.length}${vSplits}`);

  if (hasAudio) {
    const aSplits = keepSpans.map((_, i) => `[as${i}]`).join('');
    filterParts.push(`[0:a]asplit=${keepSpans.length}${aSplits}`);
  }

  const concatInputs: string[] = [];
  let totalExactDur = 0;

  for (let i = 0; i < keepSpans.length; i++) {
    const sp = keepSpans[i];
    const fineStart = Math.max(0, Number((sp.start - preSeek).toFixed(3)));
    const exactFrames = Math.max(12, Math.round((sp.end - sp.start) * 30));
    const exactDur = Number((exactFrames / 30).toFixed(4));
    totalExactDur += exactDur;

    filterParts.push(
      `[vs${i}]trim=start=${fineStart}:duration=${exactDur},setpts=PTS-STARTPTS,fps=30,setsar=1[vo${i}]`
    );

    if (hasAudio) {
      const fadeOutSt = Math.max(0.02, exactDur - 0.014).toFixed(3);
      filterParts.push(
        `[as${i}]atrim=start=${fineStart}:duration=${exactDur},asetpts=PTS-STARTPTS,aresample=44100:async=1:first_pts=0,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${exactDur},afade=t=in:st=0:d=0.012,afade=t=out:st=${fadeOutSt}:d=0.012[ao${i}]`
      );
      concatInputs.push(`[vo${i}][ao${i}]`);
    } else {
      concatInputs.push(`[vo${i}]`);
    }
  }

  if (hasAudio) {
    filterParts.push(`${concatInputs.join('')}concat=n=${keepSpans.length}:v=1:a=1[vcat][acat]`);
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${keepSpans.length}:v=1:a=0[vcat]`);
  }

  const args = [
    '-y',
    '-ss',
    String(preSeek),
    '-t',
    String(totalSpanWindow),
    '-i',
    sourcePath,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vcat]',
  ];

  if (hasAudio) {
    args.push('-map', '[acat]', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '17',
    '-threads',
    '0',
    '-pix_fmt',
    'yuv420p',
    outMovPath
  );

  await execFileAsync('ffmpeg', args, { maxBuffer: 15 * 1024 * 1024 });
  const probed = await probeVideoMetadata(outMovPath);
  return {
    path: outMovPath,
    duration: Number((probed.duration || totalExactDur).toFixed(3)),
  };
}

function resolveEffectiveTransitionStyle(highlight: HighlightRecord): Exclude<TransitionStyle, 'auto'> {
  if (highlight.transitionStyle && highlight.transitionStyle !== 'auto') {
    return highlight.transitionStyle;
  }
  switch (highlight.editingProfile) {
    case 'Dynamic':
    case 'Gaming':
      return 'zoom-punch';
    case 'Comedy':
    case 'Travel':
      return 'whip-slide';
    case 'Cinematic':
      return 'dissolve';
    case 'Podcast':
    case 'Minimal':
    case 'Educational':
    default:
      return 'hard-cut';
  }
}

function resolveEffectiveCameraEnergy(highlight: HighlightRecord): Exclude<CameraEnergy, 'auto'> {
  if (highlight.cameraEnergy && highlight.cameraEnergy !== 'auto') {
    return highlight.cameraEnergy;
  }
  if (highlight.editingProfile === 'Minimal' || highlight.editingProfile === 'Educational') {
    return highlight.dynamicZoom ? 'dynamic' : 'calm';
  }
  if (
    highlight.editingProfile === 'Dynamic' ||
    highlight.editingProfile === 'Gaming' ||
    highlight.editingProfile === 'Comedy'
  ) {
    return highlight.dynamicZoom ? 'viral-shake' : 'dynamic';
  }
  return highlight.dynamicZoom ? 'dynamic' : 'calm';
}

function getXfadePlan(style: Exclude<TransitionStyle, 'auto'>): {
  duration: number;
  transitions: string[];
} {
  switch (style) {
    case 'whip-slide':
      return { duration: 0.22, transitions: ['smoothleft', 'smoothup', 'smoothright', 'slideleft'] };
    case 'zoom-punch':
      return { duration: 0.20, transitions: ['circleopen', 'radial', 'hblur', 'smoothleft'] };
    case 'dissolve':
      return { duration: 0.28, transitions: ['dissolve', 'fade', 'fadeblack'] };
    case 'flash-cut':
      return { duration: 0.16, transitions: ['fadewhite', 'hblur', 'fadewhite'] };
    case 'hard-cut':
    default:
      return { duration: 0, transitions: [] };
  }
}

function buildCosineEaseExpr(
  fromVal: number,
  toVal: number,
  tStart: number,
  transDur: number,
  holdDrift = 0,
  holdDur = 0
): string {
  const delta = toVal - fromVal;
  let core: string;
  if (Math.abs(delta) < 0.004 || transDur <= 0.05) {
    core = toVal.toFixed(3);
  } else {
    core = `(${fromVal.toFixed(3)}+(${delta.toFixed(3)})*0.5*(1-cos(PI*clip((t-${tStart.toFixed(
      2
    )})/${transDur.toFixed(2)},0,1))))`;
  }
  if (Math.abs(holdDrift) >= 0.005 && holdDur >= 0.25) {
    const holdStart = tStart + transDur;
    return `(${core}+(${holdDrift.toFixed(3)})*clip((t-${holdStart.toFixed(2)})/${holdDur.toFixed(
      2
    )},0,1))`;
  }
  return core;
}

function buildPiecewiseExpr(shots: MontageShot[], getter: (s: MontageShot) => string): string {
  if (shots.length === 1) {
    return getter(shots[0]);
  }
  let expr = getter(shots[shots.length - 1]);
  for (let i = shots.length - 2; i >= 0; i--) {
    const s = shots[i];
    expr = `if(lt(t,${s.end.toFixed(2)}),${getter(s)},${expr})`;
  }
  return expr;
}

function buildCameraShotsFromKeyframes(params: {
  keyframes: CameraFocusKeyframe[];
  duration: number;
  cameraEnergy: Exclude<CameraEnergy, 'auto'>;
}): { shots: MontageShot[]; anyShake: boolean } {
  const kfs = normalizeCameraKeyframes(params.keyframes, params.duration);
  const { duration, cameraEnergy } = params;
  const shots: MontageShot[] = [];
  let anyShake = false;

  // Continuous camera state across keyframes so motion flows effortlessly without jumps
  const first = kfs[0];
  const isTightOpeningLock = first.zoom >= 1.85;
  let curX = !isTightOpeningLock && first.motion === 'snap-zoom-in' ? 0.5 : first.focusX;
  let curY = !isTightOpeningLock && first.motion === 'snap-zoom-in' ? 0.5 : first.focusY;
  let curZ = isTightOpeningLock
    ? first.motion === 'zoom-out-reveal'
      ? Math.min(5.5, first.zoom + 0.12)
      : first.zoom
    : first.motion === 'snap-zoom-in'
    ? Math.max(1.02, first.zoom - 0.18)
    : first.motion === 'zoom-out-reveal'
    ? Math.min(1.56, first.zoom + 0.18)
    : Math.max(1.0, first.zoom - 0.12);

  let curSecX = first.secondaryFocusX ?? (curX < 0.45 ? 0.72 : 0.34);
  let curSecY = first.secondaryFocusY ?? 0.56;
  let curSecZ = first.secondaryZoom ?? 1.44;

  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i];
    const start = i === 0 ? 0 : kf.timeOffset;
    const end = i < kfs.length - 1 ? kfs[i + 1].timeOffset : duration;
    const segLen = Math.max(0.35, end - start);

    const hasShake =
      cameraEnergy === 'viral-shake'
        ? i === 0 || kf.motion === 'snap-zoom-in' || kf.motion === 'hold-punch'
        : cameraEnergy === 'dynamic'
        ? i === 0 && kf.motion === 'snap-zoom-in'
        : false;
    if (hasShake) anyShake = true;

    const minZoomForShake = hasShake ? 1.055 : 1.0;
    const targetZ = Math.max(minZoomForShake, Math.min(5.5, kf.zoom));
    const targetX = kf.focusX;
    const targetY = kf.focusY;

    const targetSecX =
      typeof kf.secondaryFocusX === 'number'
        ? kf.secondaryFocusX
        : targetZ >= 1.85
        ? 0.5
        : targetX < 0.45
        ? 0.74
        : targetX > 0.55
        ? 0.26
        : 0.52;
    const targetSecY =
      typeof kf.secondaryFocusY === 'number'
        ? kf.secondaryFocusY
        : targetZ >= 1.85
        ? 0.52
        : targetY < 0.45
        ? 0.64
        : 0.48;
    const targetSecZ = Math.max(
      1.0,
      Math.min(3.8, kf.secondaryZoom ?? (targetZ >= 1.85 ? 1.06 : 1.44))
    );

    let transDur: number;
    if (kf.motion === 'snap-zoom-in' || kf.motion === 'hold-punch') {
      transDur = Math.min(segLen * 0.65, 0.34);
    } else if (kf.motion === 'rack-pan') {
      transDur = Math.min(segLen * 0.72, 0.68);
    } else {
      transDur = Math.min(segLen * 0.9, Math.max(0.75, segLen * 0.8));
    }

    const holdDur = Math.max(0, segLen - transDur);
    let holdDrift = 0;
    if (holdDur >= 0.3) {
      if (kf.motion === 'zoom-out-reveal') {
        holdDrift = -Math.min(0.035, Math.max(0, targetZ - minZoomForShake));
      } else {
        holdDrift = Math.min(0.035, 5.5 - targetZ);
      }
    }

    const zoomExpr = buildCosineEaseExpr(curZ, targetZ, start, transDur, holdDrift, holdDur);
    const focusXExpr = buildCosineEaseExpr(curX, targetX, start, transDur);
    const focusYExpr = buildCosineEaseExpr(curY, targetY, start, transDur);
    const secZoomExpr = buildCosineEaseExpr(curSecZ, targetSecZ, start, Math.min(segLen * 0.75, 0.65));
    const secFocusXExpr = buildCosineEaseExpr(curSecX, targetSecX, start, Math.min(segLen * 0.75, 0.65));
    const secFocusYExpr = buildCosineEaseExpr(curSecY, targetSecY, start, Math.min(segLen * 0.75, 0.65));

    let shakeXExpr = '0';
    let shakeYExpr = '0';
    if (hasShake) {
      const localT = `(t-${start.toFixed(2)})`;
      shakeXExpr = `if(lt(${localT},0.34),13*exp(-8.5*${localT})*sin(${localT}*54),0)`;
      shakeYExpr = `if(lt(${localT},0.34),10*exp(-8.5*${localT})*cos(${localT}*46),0)`;
    }

    shots.push({
      start,
      end,
      zoomExpr,
      focusXExpr,
      focusYExpr,
      secZoomExpr,
      secFocusXExpr,
      secFocusYExpr,
      shakeXExpr,
      shakeYExpr,
      hasShake,
    });

    curX = targetX;
    curY = targetY;
    curZ = targetZ + holdDrift;
    curSecX = targetSecX;
    curSecY = targetSecY;
    curSecZ = targetSecZ;
  }

  return { shots, anyShake };
}

function buildDynamicCameraScaleCropFilter(
  shots: MontageShot[],
  anyShake: boolean,
  srcWidth: number,
  srcHeight: number,
  outW = 1080,
  outH = 1920,
  useSecondary = false
): string {
  const zoomExpr = buildPiecewiseExpr(shots, (s) => (useSecondary ? s.secZoomExpr : s.zoomExpr));
  const focusXExpr = buildPiecewiseExpr(shots, (s) => (useSecondary ? s.secFocusXExpr : s.focusXExpr));
  const focusYExpr = buildPiecewiseExpr(shots, (s) => (useSecondary ? s.secFocusYExpr : s.focusYExpr));
  const shakeXExpr = !useSecondary && anyShake ? buildPiecewiseExpr(shots, (s) => s.shakeXExpr) : '0';
  const shakeYExpr = !useSecondary && anyShake ? buildPiecewiseExpr(shots, (s) => s.shakeYExpr) : '0';

  const safeW = Math.max(16, Number(srcWidth) || 1920);
  const safeH = Math.max(16, Number(srcHeight) || 1080);
  const baseScale = Math.max(outW / safeW, outH / safeH);
  const baseW = (safeW * baseScale).toFixed(2);
  const baseH = (safeH * baseScale).toFixed(2);
  const halfW = Math.round(outW / 2);
  const halfH = Math.round(outH / 2);

  const rawZoomVals = shots.map((s) => (useSecondary ? s.secZoomExpr : s.zoomExpr));
  const parsedStaticZoom =
    rawZoomVals.length > 0 && rawZoomVals.every((v) => v === rawZoomVals[0] && !/\bt\b/.test(v))
      ? Number(rawZoomVals[0])
      : null;

  if (parsedStaticZoom !== null && Number.isFinite(parsedStaticZoom)) {
    const staticW = Math.max(outW, Math.floor((safeW * baseScale * parsedStaticZoom) / 2) * 2);
    const staticH = Math.max(outH, Math.floor((safeH * baseScale * parsedStaticZoom) / 2) * 2);
    return (
      `scale=${staticW}:${staticH}:flags=bilinear,` +
      `crop=${outW}:${outH}:x='max(0,min(${staticW}-${outW},${staticW}*(${focusXExpr})-${halfW}+(${shakeXExpr})))':` +
      `y='max(0,min(${staticH}-${outH},${staticH}*(${focusYExpr})-${halfH}+(${shakeYExpr})))'`
    );
  }

  // FFmpeg 4.x crop caches iw/ih at frame 0 when upstream scale uses eval=frame;
  // computing curW/curH identically inside crop keeps panning locked to zoomed dimensions.
  const curWExpr = `max(${outW},trunc(${baseW}*(${zoomExpr})/2)*2)`;
  const curHExpr = `max(${outH},trunc(${baseH}*(${zoomExpr})/2)*2)`;

  return (
    `scale=w='${curWExpr}':h='${curHExpr}':eval=frame:flags=bilinear,` +
    `crop=${outW}:${outH}:x='max(0,min((${curWExpr})-${outW},(${curWExpr})*(${focusXExpr})-${halfW}+(${shakeXExpr})))':` +
    `y='max(0,min((${curHExpr})-${outH},(${curHExpr})*(${focusYExpr})-${halfH}+(${shakeYExpr})))'`
  );
}

function sanitizeFfmpegHex(hexColor: string | undefined): string {
  const clean = (hexColor || '#38BDF8').replace('#', '').replace(/[^0-9a-fA-F]/g, '').slice(0, 6);
  return clean.length === 6 ? clean.toUpperCase() : '38BDF8';
}

function buildSplitScreenFilter(
  shots: MontageShot[],
  anyShake: boolean,
  srcWidth: number,
  srcHeight: number,
  highlightColor: string,
  gamingLayout = false
): string {
  const cleanHex = sanitizeFfmpegHex(highlightColor);
  const topH = gamingLayout ? 780 : 960;
  const botH = 1920 - topH;
  const dividerY = gamingLayout ? 779 : 958;
  const topChain = buildDynamicCameraScaleCropFilter(shots, anyShake, srcWidth, srcHeight, 1080, topH, false);
  const botChain = buildDynamicCameraScaleCropFilter(shots, false, srcWidth, srcHeight, 1080, botH, true);
  return (
    `setpts=PTS-STARTPTS,split[sptop][spbot];` +
    `[sptop]${topChain},setsar=1[sptop_o];` +
    `[spbot]${botChain},setsar=1[spbot_o];` +
    `[sptop_o][spbot_o]vstack=inputs=2,drawbox=x=0:y=${dividerY}:w=1080:h=3:color=0x${cleanHex}@0.92:t=fill`
  );
}

function buildPipFocusFilter(
  shots: MontageShot[],
  anyShake: boolean,
  srcWidth: number,
  srcHeight: number,
  highlightColor: string
): string {
  const cleanHex = sanitizeFfmpegHex(highlightColor);
  const mainChain = buildDynamicCameraScaleCropFilter(shots, anyShake, srcWidth, srcHeight, 1080, 1920, false);
  const pipChain = buildDynamicCameraScaleCropFilter(shots, false, srcWidth, srcHeight, 360, 440, true);
  return (
    `setpts=PTS-STARTPTS,split[pipmain][pipinset];` +
    `[pipmain]${mainChain},setsar=1[pipmain_o];` +
    `[pipinset]${pipChain},pad=w=372:h=452:x=6:y=6:color=0x${cleanHex}@0.95,setsar=1[pipinset_o];` +
    `[pipmain_o][pipinset_o]overlay=x=682:y=340:shortest=1`
  );
}

function sliceFocusKeyframesForSegment(
  clipKeyframes: CameraFocusKeyframe[] | undefined,
  segOffsetSec: number,
  segDur: number
): CameraFocusKeyframe[] | null {
  if (!clipKeyframes || clipKeyframes.length === 0) return null;
  const segEnd = segOffsetSec + segDur;
  const inside = clipKeyframes
    .filter((k) => k.timeOffset >= segOffsetSec - 0.3 && k.timeOffset < segEnd - 0.2)
    .map((k) => ({
      ...k,
      timeOffset: Math.max(0, Number((k.timeOffset - segOffsetSec).toFixed(2))),
    }));
  if (inside.length >= 2) return inside;
  return null;
}

function buildMontageShotPlan(params: {
  chunks: RenderSubtitleChunk[];
  clipDuration: number;
  highlight: HighlightRecord;
  profileId: EditingProfileId;
  allowDynamicZoom: boolean;
  isLandscapeSource: boolean;
}): { shots: MontageShot[]; useSmooth2DCamera: boolean; anyShake: boolean } {
  const { chunks, clipDuration, highlight, profileId, allowDynamicZoom, isLandscapeSource } = params;

  const energy = resolveEffectiveCameraEnergy(highlight);
  const useAiKeyframes =
    highlight.cropMode !== 'fit-blur' &&
    Boolean(highlight.focusKeyframes && highlight.focusKeyframes.length > 0) &&
    (highlight.cropMode === 'ai-dynamic-focus' ||
      highlight.cropMode === 'split-screen' ||
      highlight.cropMode === 'pip-focus' ||
      highlight.cropMode === 'auto-speaker' ||
      (highlight.cropMode === 'center' && highlight.dynamicZoom));

  if (useAiKeyframes && highlight.focusKeyframes) {
    const { shots, anyShake } = buildCameraShotsFromKeyframes({
      keyframes: highlight.focusKeyframes,
      duration: clipDuration,
      cameraEnergy: energy,
    });
    return { shots, useSmooth2DCamera: true, anyShake };
  }

  // If user chose AI Dynamic Focus / Split-Screen / PiP without stored keyframes, synthesize choreography
  if (
    highlight.cropMode === 'ai-dynamic-focus' ||
    highlight.cropMode === 'split-screen' ||
    highlight.cropMode === 'pip-focus'
  ) {
    const isGamingSplit =
      highlight.cropMode === 'split-screen' &&
      (highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming');
    const synthetic = isGamingSplit
      ? buildGamingSplitKeyframes(clipDuration)
      : buildFallbackDynamicKeyframes(clipDuration);
    const { shots, anyShake } = buildCameraShotsFromKeyframes({
      keyframes: synthetic,
      duration: clipDuration,
      cameraEnergy: energy === 'calm' ? 'dynamic' : energy,
    });
    return { shots, useSmooth2DCamera: true, anyShake };
  }

  const isRestrained = (profileId === 'Minimal' || profileId === 'Educational') && energy === 'calm';
  const enablePunchCuts =
    highlight.cropMode !== 'fit-blur' && (!isRestrained || highlight.dynamicZoom || energy !== 'calm');

  // Merge voice chunks into deliberate camera shots (>= 2.2s each, max 10 shots per clip)
  const rawBeats: Array<{ start: number; end: number; speaker: string; hasKeyword: boolean }> = [];
  const lowerKws = (highlight.keywords ?? []).map((k) => k.toLowerCase());

  if (chunks.length === 0) {
    rawBeats.push({ start: 0, end: clipDuration, speaker: 'Speaker 1', hasKeyword: false });
  } else {
    let cur = {
      start: 0,
      end: chunks[0].end,
      speaker: chunks[0].speaker,
      hasKeyword: lowerKws.some((k) => chunks[0].text.toLowerCase().includes(k)),
    };

    for (let i = 1; i < chunks.length; i++) {
      const ch = chunks[i];
      const speakerChanged = ch.speaker !== cur.speaker;
      const curLen = cur.end - cur.start;
      const chHasKw = lowerKws.some((k) => ch.text.toLowerCase().includes(k));

      if ((speakerChanged && curLen >= 2.0) || curLen >= 4.0) {
        cur.end = ch.start;
        rawBeats.push(cur);
        cur = {
          start: ch.start,
          end: ch.end,
          speaker: ch.speaker,
          hasKeyword: chHasKw,
        };
      } else {
        cur.end = ch.end;
        cur.hasKeyword = cur.hasKeyword || chHasKw;
      }
    }
    cur.end = clipDuration;
    rawBeats.push(cur);
  }

  while (rawBeats.length > 10) {
    let shortestIdx = 0;
    let shortestDur = Infinity;
    for (let i = 0; i < rawBeats.length; i++) {
      const d = rawBeats[i].end - rawBeats[i].start;
      if (d < shortestDur) {
        shortestDur = d;
        shortestIdx = i;
      }
    }
    const targetIdx = shortestIdx === rawBeats.length - 1 ? shortestIdx - 1 : shortestIdx;
    rawBeats[targetIdx].end = rawBeats[targetIdx + 1].end;
    rawBeats[targetIdx].hasKeyword = rawBeats[targetIdx].hasKeyword || rawBeats[targetIdx + 1].hasKeyword;
    rawBeats.splice(targetIdx + 1, 1);
  }

  const speakers = Array.from(new Set(rawBeats.map((b) => b.speaker))).filter(Boolean);
  const hasMultiSpeakerSwitching =
    highlight.cropMode === 'auto-speaker' && isLandscapeSource && speakers.length >= 2;

  const baseX =
    highlight.cropMode === 'left-subject'
      ? 0.22
      : highlight.cropMode === 'right-subject'
      ? 0.78
      : 0.5;

  let anyShake = false;
  let prevX = baseX;
  let prevZ = 1.04;

  const shots: MontageShot[] = rawBeats.map((beat, idx) => {
    let focusX = baseX;
    if (hasMultiSpeakerSwitching) {
      const spkIdx = speakers.indexOf(beat.speaker);
      focusX = spkIdx % 2 === 0 ? 0.28 : 0.72;
    }

    const dur = Math.max(0.5, beat.end - beat.start);
    const allowSmoothPush = (highlight.dynamicZoom && allowDynamicZoom) || energy !== 'calm';
    const triggerImpactShake =
      highlight.cropMode !== 'fit-blur' &&
      ((idx === 0 && energy !== 'calm') ||
        (energy === 'viral-shake' && (beat.hasKeyword || idx % 2 === 1)));

    const minZ = triggerImpactShake ? 1.045 : 1.0;
    let targetZ = minZ;
    if (enablePunchCuts) {
      if (idx === 0) {
        targetZ = Math.max(minZ, allowSmoothPush ? 1.24 : 1.12);
      } else if (idx % 2 === 1) {
        targetZ = Math.max(minZ, allowSmoothPush ? 1.28 : 1.15);
      } else {
        targetZ = Math.max(minZ, 1.04);
      }
    }

    const transDur = Math.min(dur * 0.78, idx === 0 ? 0.42 : 0.68);
    const zoomExpr = enablePunchCuts
      ? buildCosineEaseExpr(idx === 0 ? 1.02 : prevZ, targetZ, beat.start, transDur)
      : minZ.toFixed(3);
    const focusXExpr = buildCosineEaseExpr(prevX, focusX, beat.start, Math.min(dur * 0.65, 0.55));
    const focusYExpr = '0.500';
    const secX = focusX < 0.45 ? '0.740' : focusX > 0.55 ? '0.260' : '0.540';
    const secY = '0.580';
    const secZ = '1.440';

    prevX = focusX;
    prevZ = targetZ;

    let shakeXExpr = '0';
    let shakeYExpr = '0';
    if (triggerImpactShake) {
      anyShake = true;
      const localT = `(t-${beat.start.toFixed(2)})`;
      shakeXExpr = `if(lt(${localT},0.36),14*exp(-8.5*${localT})*sin(${localT}*54),0)`;
      shakeYExpr = `if(lt(${localT},0.36),11*exp(-8.5*${localT})*cos(${localT}*46),0)`;
    }

    return {
      start: beat.start,
      end: beat.end,
      zoomExpr,
      focusXExpr,
      focusYExpr,
      secZoomExpr: secZ,
      secFocusXExpr: secX,
      secFocusYExpr: secY,
      shakeXExpr,
      shakeYExpr,
      hasShake: triggerImpactShake,
    };
  });

  const useSmooth2DCamera =
    highlight.cropMode !== 'fit-blur' &&
    (hasMultiSpeakerSwitching || shots.some((s) => s.zoomExpr !== '1.000') || anyShake);

  return { shots, useSmooth2DCamera, anyShake };
}

function getProfileColorFilters(profileId: EditingProfileId): string[] {
  switch (profileId) {
    case 'Cinematic':
    case 'Travel':
      return ['eq=contrast=1.06:saturation=1.10:brightness=0.01'];
    case 'Gaming':
      return ['eq=contrast=1.06:saturation=1.12:brightness=0.01'];
    case 'Podcast':
    case 'Dynamic':
    case 'Comedy':
      return ['eq=contrast=1.05:saturation=1.11:brightness=0.01'];
    case 'Educational':
    case 'Minimal':
    default:
      return ['eq=contrast=1.02:saturation=1.04'];
  }
}

function buildStitchedFallbackTranscript(
  highlight: HighlightRecord,
  sources: ProjectSourceVideo[],
  transitionDurSec = 0
): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  const segs = highlight.editSegments ?? [];
  let cursor = 0;
  for (let idx = 0; idx < segs.length; idx++) {
    const seg = segs[idx];
    const segDur = Math.max(0.5, seg.endTime - seg.startTime);
    const src = sources[seg.sourceIndex] ?? sources[0];
    const srcLines = (src?.transcript ?? []).filter(
      (t) => t.end > seg.startTime && t.start < seg.endTime
    );
    for (const line of srcLines) {
      const localStart = Math.max(0, line.start - seg.startTime);
      const localEnd = Math.min(segDur, line.end - seg.startTime);
      if (localEnd - localStart < 0.15) continue;
      out.push({
        ...line,
        start: Number(Math.max(0, cursor + localStart).toFixed(2)),
        end: Number(Math.max(0.2, cursor + localEnd).toFixed(2)),
      });
    }
    cursor += segDur - (idx < segs.length - 1 ? transitionDurSec : 0);
  }
  return out;
}

function buildAudioMixFilterGraph(params: {
  hasVoice: boolean;
  voiceInput: string;
  bgmInputIdx: number | null;
  sfxInputIdx: number | null;
  normalizeAudio: boolean;
  targetLufs: number;
  clipDuration: number;
  beatDropTimes?: number[];
}): { filterStr: string; mapAudio: boolean } {
  const {
    hasVoice,
    voiceInput,
    bgmInputIdx,
    sfxInputIdx,
    normalizeAudio,
    targetLufs,
    clipDuration,
    beatDropTimes = [],
  } = params;
  const hasBgm = bgmInputIdx !== null;
  const hasSfx = sfxInputIdx !== null;
  const audioFadeOut = Math.max(0.2, clipDuration - 0.14).toFixed(2);
  const bgmFadeOut = Math.max(0.2, clipDuration - 0.55).toFixed(2);

  // Build transition beat-drop volume automation expression so BGM swells subtly at scene cuts
  const validDrops = beatDropTimes
    .filter((t) => Number.isFinite(t) && t >= 0.9 && t <= clipDuration - 0.6)
    .slice(0, 6);
  const bgmVolFilter =
    validDrops.length > 0
      ? `volume='${`0.24+0.13*(${validDrops
          .map((bt) => `between(t,${bt.toFixed(2)},${(bt + 0.45).toFixed(2)})`)
          .join('+')})`}:eval=frame'`
      : 'volume=0.25';

  if (hasVoice && (hasBgm || hasSfx)) {
    const parts: string[] = [];
    const baseVoice = normalizeAudio
      ? `${voiceInput}aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,highpass=f=75,acompressor=threshold=-18dB:ratio=2.5:attack=15:release=180`
      : `${voiceInput}aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo`;

    if (hasBgm && hasSfx) {
      parts.push(`${baseVoice}[vnorm];[vnorm]asplit=3[vsc_bgm][vsc_sfx][vmix]`);
    } else if (hasBgm) {
      parts.push(`${baseVoice}[vnorm];[vnorm]asplit=2[vsc_bgm][vmix]`);
    } else {
      parts.push(`${baseVoice}[vnorm];[vnorm]asplit=2[vsc_sfx][vmix]`);
    }

    const mixInputs = ['[vmix]'];

    if (hasBgm && bgmInputIdx !== null) {
      parts.push(
        `[${bgmInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,${bgmVolFilter},lowpass=f=3600,afade=t=in:st=0:d=0.30,afade=t=out:st=${bgmFadeOut}:d=0.55[bgm0];[bgm0][vsc_bgm]sidechaincompress=threshold=0.012:ratio=9:attack=12:release=240:makeup=1[bgmd]`
      );
      mixInputs.push('[bgmd]');
    }

    if (hasSfx && sfxInputIdx !== null) {
      parts.push(
        `[${sfxInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.66[sfx0];[sfx0][vsc_sfx]sidechaincompress=threshold=0.055:ratio=2.2:attack=8:release=160:makeup=1[sfxd]`
      );
      mixInputs.push('[sfxd]');
    }

    parts.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOut}:d=0.14[aout]`
    );
    return { filterStr: parts.join(';'), mapAudio: true };
  }

  if (hasVoice) {
    const chain = normalizeAudio
      ? `${voiceInput}aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,highpass=f=75,acompressor=threshold=-18dB:ratio=2.5:attack=15:release=180,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOut}:d=0.14[aout]`
      : `${voiceInput}aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOut}:d=0.14[aout]`;
    return { filterStr: chain, mapAudio: true };
  }

  if (hasBgm && hasSfx && bgmInputIdx !== null && sfxInputIdx !== null) {
    return {
      filterStr: `[${bgmInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.35,afade=t=in:st=0:d=0.35,afade=t=out:st=${bgmFadeOut}:d=0.55[bgm0];[${sfxInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.68[sfx0];[bgm0][sfx0]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11[aout]`,
      mapAudio: true,
    };
  }

  if (hasBgm && bgmInputIdx !== null) {
    return {
      filterStr: `[${bgmInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.35,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.35,afade=t=out:st=${bgmFadeOut}:d=0.55[aout]`,
      mapAudio: true,
    };
  }

  if (hasSfx && sfxInputIdx !== null) {
    return {
      filterStr: `[${sfxInputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.68,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11[aout]`,
      mapAudio: true,
    };
  }

  return { filterStr: '', mapAudio: false };
}

async function renderMultiSegmentRemixClip(params: {
  projectId: string;
  projectBrief?: string;
  sources: ProjectSourceVideo[];
  highlight: HighlightRecord;
  settings: StudioSettings;
  languageCode: string;
  outputPath: string;
  assPath: string;
  tmpOutputPath: string;
  outFilename: string;
  logo?: ProjectLogoConfig | null;
  logoPath?: string | null;
}): Promise<{ outputPath: string; outputUrl: string }> {
  const {
    projectId,
    projectBrief,
    sources,
    highlight,
    settings,
    languageCode,
    outputPath,
    assPath,
    tmpOutputPath,
    outFilename,
    logo,
    logoPath,
  } = params;
  const profile = EDITING_PROFILES[highlight.editingProfile] ?? EDITING_PROFILES.Minimal;
  const segments = highlight.editSegments ?? [];
  const projectDir = resolveSafePath(PROJECTS_DIR, projectId);
  const rendersDir = resolveSafePath(projectDir, 'renders');
  const workDir = resolveSafePath(rendersDir, `remix_work_${highlight.id}_${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });

  const transitionStyle = resolveEffectiveTransitionStyle(highlight);
  const cameraEnergy = resolveEffectiveCameraEnergy(highlight);
  const jumpCutMode = resolveEffectiveJumpCutPacing(highlight);
  const xfadePlan = getXfadePlan(transitionStyle);

  try {
    const segFiles: Array<{ path: string; duration: number }> = [];
    let hasAnyAudio = false;
    let segTimeCursor = 0;

    for (let idx = 0; idx < segments.length; idx++) {
      const seg = segments[idx];
      const src = sources[seg.sourceIndex] ?? sources[0];
      if (!src?.sourcePath || !fs.existsSync(src.sourcePath)) {
        throw new Error(`Missing source video file for remix segment #${idx + 1} (${seg.sourceFilename}).`);
      }

      const rawOrigDur = Math.max(1.2, seg.endTime - seg.startTime);
      const segOutPath = path.join(workDir, `seg_${String(idx).padStart(2, '0')}.mov`);
      const srcMeta =
        src.metadata && src.metadata.width > 0 && src.metadata.height > 0
          ? src.metadata
          : await probeVideoMetadata(src.sourcePath);
      const srcHasAudio = srcMeta.hasAudio !== false;
      if (srcHasAudio) hasAnyAudio = true;

      // Optional auto jump-cut trimming inside this remix segment (preserves 100% voice pitch/speed)
      const segKeepSpans =
        jumpCutMode !== 'off' && srcHasAudio && rawOrigDur >= 2.6
          ? await computeJumpCutKeepSegments({
              sourcePath: src.sourcePath,
              rangeStart: seg.startTime,
              rangeEnd: seg.endTime,
              mode: jumpCutMode,
              hasAudio: srcHasAudio,
            })
          : [{ start: seg.startTime, end: seg.endTime }];

      let effectiveInputPath = src.sourcePath;
      let effectiveSegStart = seg.startTime;
      let exactDur: number;
      const origSegKeyframes =
        seg.focusKeyframes && seg.focusKeyframes.length > 0
          ? seg.focusKeyframes
          : sliceFocusKeyframesForSegment(highlight.focusKeyframes, segTimeCursor, rawOrigDur);

      if (segKeepSpans.length >= 2) {
        const stitchedSegRawPath = path.join(workDir, `seg_jc_${String(idx).padStart(2, '0')}.mov`);
        const stitchedSeg = await buildJumpCutStitchedSource({
          sourcePath: src.sourcePath,
          keepSpans: segKeepSpans,
          hasAudio: srcHasAudio,
          outMovPath: stitchedSegRawPath,
        });
        effectiveInputPath = stitchedSeg.path;
        effectiveSegStart = 0;
        const exactFrames = Math.max(36, Math.round(stitchedSeg.duration * 30));
        exactDur = Number((exactFrames / 30).toFixed(4));
      } else {
        const singleSpanDur = Math.max(1.2, segKeepSpans[0].end - segKeepSpans[0].start);
        effectiveSegStart = segKeepSpans[0].start;
        const exactFrames = Math.max(36, Math.round(singleSpanDur * 30));
        exactDur = Number((exactFrames / 30).toFixed(4));
      }

      const remappedSegKeyframes =
        segKeepSpans.length >= 2 || effectiveSegStart > seg.startTime + 0.05
          ? buildJumpCutRemappedKeyframes({
              keyframes: origSegKeyframes ?? undefined,
              rangeStart: seg.startTime,
              keepSpans: segKeepSpans,
              totalJumpDur: exactDur,
              punchOnJumpCuts: highlight.dynamicZoom || cameraEnergy !== 'calm',
            })
          : origSegKeyframes;

      // IMPORTANT: NEVER alter voice speed or pitch (no setpts multiplier / atempo)
      let vf: string;
      const useFitBlur = highlight.cropMode === 'fit-blur';
      const useSplitScreen = highlight.cropMode === 'split-screen';
      const usePipFocus = highlight.cropMode === 'pip-focus';
      const useMultiStreamFilter = useFitBlur || useSplitScreen || usePipFocus;

      if (useFitBlur) {
        vf =
          `setpts=PTS-STARTPTS,` +
          `split[bg][fg];` +
          `[bg]crop=w='trunc(min(iw,ih*9/16)/2)*2':h='trunc(min(ih,iw*16/9)/2)*2':x='(iw-ow)/2':y='(ih-oh)/2',scale=270:480:flags=bilinear,boxblur=8:2,scale=1080:1920:flags=bilinear[bgb];` +
          `[fg]scale=1080:1920:force_original_aspect_ratio=decrease:flags=lanczos,scale='trunc(iw/2)*2':'trunc(ih/2)*2'[fgs];` +
          `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,fps=30,trim=duration=${exactDur},setpts=PTS-STARTPTS,format=yuv420p,setsar=1`;
      } else if (useSplitScreen || usePipFocus) {
        const isGamingSplit =
          useSplitScreen &&
          (highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming');
        const effectiveKfs =
          remappedSegKeyframes && remappedSegKeyframes.length > 0
            ? remappedSegKeyframes
            : isGamingSplit
            ? buildGamingSplitKeyframes(exactDur, idx)
            : buildFallbackDynamicKeyframes(exactDur, idx);
        const { shots, anyShake } = buildCameraShotsFromKeyframes({
          keyframes: effectiveKfs,
          duration: exactDur,
          cameraEnergy: cameraEnergy === 'calm' ? 'dynamic' : cameraEnergy,
        });
        const layoutChain = useSplitScreen
          ? buildSplitScreenFilter(shots, anyShake, srcMeta.width, srcMeta.height, highlight.highlightColor, isGamingSplit)
          : buildPipFocusFilter(shots, anyShake, srcMeta.width, srcMeta.height, highlight.highlightColor);
        vf = `${layoutChain},fps=30,trim=duration=${exactDur},setpts=PTS-STARTPTS,format=yuv420p,setsar=1`;
      } else {
        const allowMotion =
          highlight.cropMode === 'ai-dynamic-focus' ||
          highlight.dynamicZoom ||
          cameraEnergy !== 'calm';

        const shouldUseSmooth2D =
          (remappedSegKeyframes && remappedSegKeyframes.length > 0 && allowMotion) ||
          highlight.cropMode === 'ai-dynamic-focus' ||
          allowMotion;

        if (shouldUseSmooth2D) {
          const effectiveKfs =
            remappedSegKeyframes && remappedSegKeyframes.length > 0
              ? remappedSegKeyframes
              : buildFallbackDynamicKeyframes(exactDur, idx);
          const { shots, anyShake } = buildCameraShotsFromKeyframes({
            keyframes: effectiveKfs,
            duration: exactDur,
            cameraEnergy: cameraEnergy === 'calm' ? 'dynamic' : cameraEnergy,
          });
          vf =
            `setpts=PTS-STARTPTS,` +
            buildDynamicCameraScaleCropFilter(shots, anyShake, srcMeta.width, srcMeta.height) +
            `,fps=30,trim=duration=${exactDur},setpts=PTS-STARTPTS,format=yuv420p,setsar=1`;
        } else {
          let cropX = '(iw-ow)/2';
          if (highlight.cropMode === 'left-subject') cropX = '(iw-ow)*0.22';
          if (highlight.cropMode === 'right-subject') cropX = '(iw-ow)*0.78';
          vf =
            `setpts=PTS-STARTPTS,` +
            `crop=w='trunc(min(iw,ih*9/16)/2)*2':h='trunc(min(ih,iw*16/9)/2)*2':x='${cropX}':y='(ih-oh)/2',` +
            `scale=1080:1920:flags=lanczos,fps=30,trim=duration=${exactDur},setpts=PTS-STARTPTS,format=yuv420p,setsar=1`;
        }
      }
      segTimeCursor += rawOrigDur;

      const preSeek = Math.max(0, Number((effectiveSegStart - 3.5).toFixed(3)));
      const fineSeek = Number((effectiveSegStart - preSeek).toFixed(3));
      const fadeOutSt = Math.max(0.04, exactDur - 0.025).toFixed(3);

      const trimPrefix = `trim=start=${fineSeek}:duration=${exactDur},fps=30,setpts=PTS-STARTPTS`;
      const vfTrimmed = vf.replace(/^setpts=PTS-STARTPTS,/, `${trimPrefix},`);

      const args: string[] = [
        '-y',
        '-ss',
        String(preSeek),
        '-i',
        effectiveInputPath,
      ];

      if (!srcHasAudio) {
        args.push('-f', 'lavfi', '-t', String(exactDur), '-i', 'anullsrc=r=44100:cl=stereo');
      }

      if (useMultiStreamFilter) {
        const fcInput = vfTrimmed.startsWith('[') ? vfTrimmed : `[0:v]${vfTrimmed}`;
        args.push('-filter_complex', `${fcInput}[vout]`, '-map', '[vout]');
        args.push('-map', srcHasAudio ? '0:a:0' : '1:a:0');
      } else {
        args.push('-vf', vfTrimmed);
        args.push('-map', '0:v:0');
        args.push('-map', srcHasAudio ? '0:a:0' : '1:a:0');
      }

      const audioTrimStart = srcHasAudio ? fineSeek : 0;
      // Use uncompressed pcm_s16le with exact atrim/apad so AAC priming frames never desync cuts
      args.push(
        '-af',
        `atrim=start=${audioTrimStart}:duration=${exactDur},asetpts=PTS-STARTPTS,aresample=44100:async=1:first_pts=0,aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${exactDur},afade=t=in:st=0:d=0.015,afade=t=out:st=${fadeOutSt}:d=0.020`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '17',
        '-threads',
        '0',
        '-g',
        '15',
        '-c:a',
        'pcm_s16le',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-t',
        String(exactDur),
        segOutPath
      );

      await execFileAsync('ffmpeg', args, { maxBuffer: 10 * 1024 * 1024 });
      const segProbe = await probeVideoMetadata(segOutPath);
      segFiles.push({
        path: segOutPath,
        duration: Math.max(0.5, segProbe.duration || exactDur),
      });
    }

    const stitchedVideoPath = path.join(workDir, 'stitched_video.mov');
    const stitchedDialogueWav = path.join(workDir, 'stitched_dialogue.wav');

    const minSegDur = segFiles.reduce((m, s) => Math.min(m, s.duration), Infinity);
    const effectiveTransDur =
      segFiles.length >= 2 && xfadePlan.duration > 0
        ? Number(Math.min(xfadePlan.duration, minSegDur * 0.32).toFixed(3))
        : 0;

    if (segFiles.length === 1) {
      fs.copyFileSync(segFiles[0].path, stitchedVideoPath);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', stitchedVideoPath, '-vn', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', stitchedDialogueWav],
        { maxBuffer: 10 * 1024 * 1024 }
      );
    } else {
      const stitchArgs: string[] = ['-y'];
      for (const sf of segFiles) {
        stitchArgs.push('-i', sf.path);
      }

      const filterParts: string[] = [];
      if (effectiveTransDur > 0.04) {
        // Chain xfade (video) and acrossfade (audio) with identical overlap duration so A/V remain 100% locked
        let curV = '[0:v]';
        let curA = '[0:a]';
        let cumDur = segFiles[0].duration;

        for (let i = 1; i < segFiles.length; i++) {
          const offset = Math.max(0.1, Number((cumDur - effectiveTransDur).toFixed(4)));
          const txName = xfadePlan.transitions[(i - 1) % xfadePlan.transitions.length];
          const nextV = i === segFiles.length - 1 ? '[vout]' : `[vx${i}]`;
          const nextA = i === segFiles.length - 1 ? '[aout]' : `[ax${i}]`;

          filterParts.push(
            `${curV}[${i}:v]xfade=transition=${txName}:duration=${effectiveTransDur}:offset=${offset}${nextV}`
          );
          filterParts.push(
            `${curA}[${i}:a]acrossfade=d=${effectiveTransDur}:c1=tri:c2=tri${nextA}`
          );

          curV = nextV;
          curA = nextA;
          cumDur = cumDur + segFiles[i].duration - effectiveTransDur;
        }
      } else {
        const inputs = segFiles.map((_, idx) => `[${idx}:v][${idx}:a]`).join('');
        filterParts.push(`${inputs}concat=n=${segFiles.length}:v=1:a=1[vout][aout]`);
      }

      stitchArgs.push(
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '[vout]',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '17',
        '-threads',
        '0',
        '-pix_fmt',
        'yuv420p',
        stitchedVideoPath,
        '-map',
        '[aout]',
        '-c:a',
        'pcm_s16le',
        '-ar',
        '44100',
        '-ac',
        '2',
        stitchedDialogueWav
      );

      await execFileAsync('ffmpeg', stitchArgs, { maxBuffer: 15 * 1024 * 1024 });
    }

    const stitchedProbe = await probeVideoMetadata(stitchedVideoPath);
    const clipDuration = Math.max(1, Number(stitchedProbe.duration.toFixed(2)));
    const fallbackTranscript = buildStitchedFallbackTranscript(highlight, sources, effectiveTransDur);
    const segHash = crypto
      .createHash('sha1')
      .update(
        `${transitionStyle}|` +
          segments.map((s) => `${s.sourceIndex}:${s.startTime.toFixed(2)}-${s.endTime.toFixed(2)}`).join('|')
      )
      .digest('hex')
      .slice(0, 10);

    // Align subtitles directly against the CLEAN stitched dialogue stem BEFORE mixing background music
    const alignedCues: AlignedSubtitleCue[] = hasAnyAudio
      ? await alignClipSubtitlesWithAudio({
          projectId,
          sourcePath: stitchedDialogueWav,
          highlightId: highlight.id,
          startTime: 0,
          endTime: clipDuration,
          fallbackTranscript,
          languageHint: languageCode,
          overrideCacheKey: `${highlight.id}_remix_${segHash}`,
        })
      : fallbackTranscript.map((s) => ({
          start: s.start,
          end: Math.min(clipDuration, s.end),
          speaker: s.speaker,
          text: s.text,
        }));

    generateAssSubtitleFile({
      outAssPath: assPath,
      highlight,
      alignedCues,
      clipDuration,
      settings,
      languageCode,
      projectBrief,
    });

    const { wavPath: bgmWavPath } = await resolveHighlightBgmSource(highlight, projectBrief);
    const customSfxPath = resolveCustomSfxPath(highlight.customSfxId);

    const sfxMode = resolveHighlightSfxMode(highlight, projectBrief);
    const sfxEvents: SfxEvent[] = [];
    const beatDropTimes: number[] = [];
    if (sfxMode !== 'none') {
      let prevCue: SfxEvent['cue'] | null = null;
      let segCursor = 0;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const segDur = segFiles[i]?.duration ?? Math.max(1.2, seg.endTime - seg.startTime);
        const src = sources[seg.sourceIndex] ?? sources[0];
        const segText = (src?.transcript ?? [])
          .filter((t) => t.end > seg.startTime && t.start < seg.endTime)
          .map((t) => t.text)
          .join(' ');

        const cue = inferSceneSfxCue({
          explicitCue: i === 0 ? highlight.hookSfx ?? seg.sfxCue : seg.sfxCue,
          mode: sfxMode,
          text: `${i === 0 ? highlight.hookHeadline || highlight.title : ''} ${segText}`,
          visualNote: seg.visualNote,
          role: seg.role,
          keywords: highlight.keywords,
          categoryId: highlight.categoryId,
          transitionStyle,
          isHook: i === 0,
          previousCue: prevCue,
          seedIdx: i,
        });

        if (i > 0) {
          beatDropTimes.push(Number(segCursor.toFixed(2)));
        }

        if (cue) {
          const eventTime = i === 0 ? 0.08 : Math.max(0.25, Number((segCursor - 0.08).toFixed(3)));
          sfxEvents.push({
            cue,
            timeSec: eventTime,
            gain: i === 0 ? 0.78 : cue === 'whoosh-swish' ? 0.65 : 0.72,
          });
          prevCue = cue;
        }
        segCursor += segDur - (i < segments.length - 1 ? effectiveTransDur : 0);
      }

      // Word-level mid-clip reaction cue when spoken trigger word occurs
      for (const ac of alignedCues) {
        const wordCandidates =
          Array.isArray(ac.words) && ac.words.length > 0
            ? ac.words
            : [{ word: ac.text, start: ac.start, end: ac.end }];
        let matchedWord: { word: string; start: number } | null = null;
        for (const w of wordCandidates) {
          if (w.start < 2.0 || w.start > clipDuration - 1.3) continue;
          if (sfxEvents.some((e) => Math.abs(e.timeSec - w.start) < 2.0)) continue;
          if (/\b(wrong|mistake|never|shock|omg|what|clever|smart|tip|gift|kitsch|click|look|fire|boom|crazy)\b/i.test(w.word)) {
            matchedWord = w;
            break;
          }
        }
        if (matchedWord) {
          const midCue = inferSceneSfxCue({
            mode: sfxMode,
            text: matchedWord.word,
            keywords: highlight.keywords,
            categoryId: highlight.categoryId,
            previousCue: prevCue,
            seedIdx: sfxEvents.length + 3,
          });
          if (midCue) {
            sfxEvents.push({ cue: midCue, timeSec: Number(matchedWord.start.toFixed(3)), gain: 0.68 });
            prevCue = midCue;
            break;
          }
        }
      }
    }

    const sfxTrackPath = await renderCompositeSfxTrack({
      clipDuration,
      events: sfxEvents,
      outWavPath: path.join(workDir, 'sfx_track.wav'),
      customSfxPath,
    });

    const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
    const preOverlayFilters: string[] = [...getProfileColorFilters(profile.id)];
    if (profile.fadeTransitionSec > 0 && clipDuration > 2.5) {
      const fade = profile.fadeTransitionSec;
      const fadeOutStart = Math.max(0.5, clipDuration - fade).toFixed(2);
      preOverlayFilters.push(`fade=t=in:st=0:d=${fade},fade=t=out:st=${fadeOutStart}:d=${fade}`);
    }
    const postFilters: string[] = [...preOverlayFilters, `ass='${escapedAss}'`];

    const logoOverlay = resolveLogoOverlayParams(logo, logoPath, highlight.logoEnabled);
    const hasBgm = Boolean(bgmWavPath && fs.existsSync(bgmWavPath));
    const hasSfx = Boolean(sfxTrackPath && fs.existsSync(sfxTrackPath));
    const finalArgs: string[] = ['-y', '-i', stitchedVideoPath];
    let nextInputIdx = 1;
    let voiceInputIdx: number | null = null;
    let bgmInputIdx: number | null = null;
    let sfxInputIdx: number | null = null;
    let logoInputIdx: number | null = null;

    if (hasAnyAudio) {
      finalArgs.push('-i', stitchedDialogueWav);
      voiceInputIdx = nextInputIdx++;
    }
    if (hasBgm && bgmWavPath) {
      finalArgs.push('-stream_loop', '-1', '-t', String(clipDuration), '-i', bgmWavPath);
      bgmInputIdx = nextInputIdx++;
    }
    if (hasSfx && sfxTrackPath) {
      finalArgs.push('-i', sfxTrackPath);
      sfxInputIdx = nextInputIdx++;
    }
    if (logoOverlay) {
      finalArgs.push('-i', logoOverlay.path);
      logoInputIdx = nextInputIdx++;
    }

    const buildVideoChain = (): string => {
      if (logoOverlay && logoInputIdx !== null) {
        const prePart = preOverlayFilters.length > 0 ? preOverlayFilters.join(',') : 'null';
        return (
          `[0:v]${prePart}[vbase];` +
          `[${logoInputIdx}:v]scale=${logoOverlay.widthPx}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa=${logoOverlay.opacity.toFixed(
            2
          )}[vlogo];` +
          `[vbase][vlogo]overlay=${logoOverlay.xExpr}:${logoOverlay.yExpr}:eof_action=repeat,ass='${escapedAss}'[vout]`
        );
      }
      return `[0:v]${postFilters.join(',')}[vout]`;
    };

    const targetLufs = settings.audioTargetLufs || -14;
    const { filterStr, mapAudio } = buildAudioMixFilterGraph({
      hasVoice: hasAnyAudio && voiceInputIdx !== null,
      voiceInput: voiceInputIdx !== null ? `[${voiceInputIdx}:a]` : '[1:a]',
      bgmInputIdx,
      sfxInputIdx,
      normalizeAudio: highlight.normalizeAudio,
      targetLufs,
      clipDuration,
      beatDropTimes,
    });

    if (mapAudio) {
      finalArgs.push(
        '-filter_complex',
        `${buildVideoChain()};${filterStr}`,
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '44100'
      );
    } else if (logoOverlay && logoInputIdx !== null) {
      finalArgs.push('-filter_complex', buildVideoChain(), '-map', '[vout]', '-an');
    } else {
      finalArgs.push('-vf', postFilters.join(','), '-an');
    }

    finalArgs.push(
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-level:v',
      '4.1',
      '-preset',
      'superfast',
      '-crf',
      '22',
      '-maxrate',
      '4000k',
      '-bufsize',
      '8000k',
      '-threads',
      '0',
      '-max_muxing_queue_size',
      '1024',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      tmpOutputPath
    );

    await execFileAsync('ffmpeg', finalArgs, { maxBuffer: 10 * 1024 * 1024 });
    fs.renameSync(tmpOutputPath, outputPath);

    return {
      outputPath,
      outputUrl: `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(
        outFilename
      )}?v=${Date.now()}`,
    };
  } catch (err) {
    if (fs.existsSync(tmpOutputPath)) {
      try {
        fs.unlinkSync(tmpOutputPath);
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    if (fs.existsSync(workDir)) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}

export async function renderAdaptiveClip(params: {
  projectId: string;
  projectBrief?: string;
  sourcePath: string;
  metadata: VideoMetadata | null;
  highlight: HighlightRecord;
  transcript: TranscriptSegment[];
  settings: StudioSettings;
  languageCode: string;
  sources?: ProjectSourceVideo[];
  logo?: ProjectLogoConfig | null;
  logoPath?: string | null;
}): Promise<{ outputPath: string; outputUrl: string }> {
  const {
    projectId,
    projectBrief,
    sourcePath,
    metadata,
    highlight,
    transcript,
    settings,
    languageCode,
    sources,
    logo,
    logoPath,
  } = params;

  const projectDir = resolveSafePath(PROJECTS_DIR, projectId);
  const rendersDir = resolveSafePath(projectDir, 'renders');
  fs.mkdirSync(rendersDir, { recursive: true });

  const outFilename = `${highlight.id}.mp4`;
  const outputPath = resolveSafePath(rendersDir, outFilename);
  const assPath = resolveSafePath(rendersDir, `${highlight.id}.ass`);

  const tmpFilename = `${highlight.id}.tmp.${Date.now()}.mp4`;
  const tmpOutputPath = resolveSafePath(rendersDir, tmpFilename);

  if (highlight.editSegments && highlight.editSegments.length > 0 && sources && sources.length > 0) {
    return renderMultiSegmentRemixClip({
      projectId,
      projectBrief,
      sources,
      highlight,
      settings,
      languageCode,
      outputPath,
      assPath,
      tmpOutputPath,
      outFilename,
      logo,
      logoPath,
    });
  }

  const profile = EDITING_PROFILES[highlight.editingProfile] ?? EDITING_PROFILES.Minimal;
  const resolvedMeta =
    metadata && metadata.width > 0 && metadata.height > 0
      ? metadata
      : await probeVideoMetadata(sourcePath);
  const hasVoice = resolvedMeta.hasAudio !== false;

  const jumpCutMode = resolveEffectiveJumpCutPacing(highlight);
  const edlPlan = highlight.youtubeIntelligence?.editDecisionPlan;
  const edlHasAnyCutDecisions = Boolean(
    edlPlan?.decisions?.some((d) => d.action === 'cut-dead-air')
  );
  const edlEnabledCuts =
    edlPlan?.decisions?.filter((d) => d.enabled && d.action === 'cut-dead-air') ?? [];

  let keepSpans: Array<{ start: number; end: number }>;
  if (highlight.jumpCutPacing === 'off') {
    keepSpans = [{ start: highlight.startTime, end: highlight.endTime }];
  } else if (edlEnabledCuts.length > 0) {
    keepSpans = deriveKeepSpansFromEditPlan({
      rangeStart: highlight.startTime,
      rangeEnd: highlight.endTime,
      plan: edlPlan,
    });
  } else if (edlHasAnyCutDecisions && (highlight.jumpCutPacing ?? 'auto') === 'auto') {
    keepSpans = [{ start: highlight.startTime, end: highlight.endTime }];
  } else {
    keepSpans =
      jumpCutMode !== 'off' && hasVoice
        ? await computeJumpCutKeepSegments({
            sourcePath,
            rangeStart: highlight.startTime,
            rangeEnd: highlight.endTime,
            mode: jumpCutMode,
            hasAudio: hasVoice,
          })
        : [{ start: highlight.startTime, end: highlight.endTime }];
  }

  const isJumpCut =
    keepSpans.length >= 2 ||
    keepSpans[0].start > highlight.startTime + 0.08 ||
    keepSpans[0].end < highlight.endTime - 0.08;

  let activeSourcePath = sourcePath;
  let activeStartTime = highlight.startTime;
  let activeEndTime = highlight.endTime;
  let activeHighlight = highlight;
  let activeTranscript = transcript;
  let tmpJumpCutMov: string | null = null;

  if (keepSpans.length >= 2) {
    tmpJumpCutMov = resolveSafePath(rendersDir, `${highlight.id}.jc.${Date.now()}.mov`);
    const stitched = await buildJumpCutStitchedSource({
      sourcePath,
      keepSpans,
      hasAudio: hasVoice,
      outMovPath: tmpJumpCutMov,
    });
    activeSourcePath = stitched.path;
    activeStartTime = 0;
    activeEndTime = stitched.duration;

    const remappedKfs = buildJumpCutRemappedKeyframes({
      keyframes: highlight.focusKeyframes,
      rangeStart: highlight.startTime,
      keepSpans,
      totalJumpDur: stitched.duration,
      punchOnJumpCuts: highlight.dynamicZoom || resolveEffectiveCameraEnergy(highlight) !== 'calm',
    });
    activeHighlight = {
      ...highlight,
      startTime: 0,
      endTime: stitched.duration,
      duration: stitched.duration,
      ...(remappedKfs ? { focusKeyframes: remappedKfs } : {}),
    };
    activeTranscript = transcript
      .filter((t) => t.end > highlight.startTime && t.start < highlight.endTime)
      .map((t) => ({
        ...t,
        start: remapOriginalTimeToJumpTimeline(t.start, keepSpans),
        end: Math.max(
          remapOriginalTimeToJumpTimeline(t.start, keepSpans) + 0.25,
          remapOriginalTimeToJumpTimeline(t.end, keepSpans)
        ),
      }));
  } else if (isJumpCut) {
    activeStartTime = keepSpans[0].start;
    activeEndTime = keepSpans[0].end;
  }

  const clipDuration = Math.max(1, Number((activeEndTime - activeStartTime).toFixed(2)));
  const alignCacheSuffix = isJumpCut
    ? `${highlight.id}_jc_${keepSpans.map((s) => `${s.start.toFixed(2)}-${s.end.toFixed(2)}`).join('_')}`
    : undefined;
  const alignCacheKey = alignCacheSuffix
    ? `${highlight.id}_jc_${crypto.createHash('sha1').update(alignCacheSuffix).digest('hex').slice(0, 10)}`
    : undefined;

  const tmpSfxWavPath = resolveSafePath(rendersDir, `${highlight.id}.sfx.${Date.now()}.wav`);

  try {
    const bgmPromise = resolveHighlightBgmSource(activeHighlight, projectBrief);
    // Step 1: Align subtitles directly to the tightened [activeStartTime, activeEndTime] voice audio
    const alignedCues: AlignedSubtitleCue[] = hasVoice
      ? await alignClipSubtitlesWithAudio({
          projectId,
          sourcePath: activeSourcePath,
          highlightId: highlight.id,
          startTime: activeStartTime,
          endTime: activeEndTime,
          fallbackTranscript: activeTranscript,
          languageHint: languageCode,
          overrideCacheKey: alignCacheKey,
        })
      : activeTranscript
          .filter((s) => s.end > activeStartTime && s.start < activeEndTime)
          .map((s) => ({
            start: Math.max(0, s.start - activeStartTime),
            end: Math.min(clipDuration, s.end - activeStartTime),
            speaker: s.speaker,
            text: s.text,
          }));

    // Step 2: Generate karaoke + hook template + reaction pops + progress bar ASS script
    const { chunks } = generateAssSubtitleFile({
      outAssPath: assPath,
      highlight: activeHighlight,
      alignedCues,
      clipDuration,
      settings,
      languageCode,
      projectBrief,
    });

    const srcWidth = resolvedMeta.width || 1920;
    const srcHeight = resolvedMeta.height || 1080;
    const isLandscapeSource = srcWidth / Math.max(1, srcHeight) > 1.15;

    const { shots, useSmooth2DCamera, anyShake } = buildMontageShotPlan({
      chunks,
      clipDuration,
      highlight: activeHighlight,
      profileId: profile.id,
      allowDynamicZoom: profile.allowDynamicZoom,
      isLandscapeSource,
    });

    const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');

    // Step 3: Build smooth 2D pan + zoom-in/zoom-out + split-screen/PiP + damped shake video filtergraph
    let baseVideoFilter: string;
    const useFitBlur = activeHighlight.cropMode === 'fit-blur';
    const useSplitScreen = activeHighlight.cropMode === 'split-screen';
    const usePipFocus = activeHighlight.cropMode === 'pip-focus';
    const useComplex = useFitBlur || useSplitScreen || usePipFocus;

    if (useFitBlur) {
      baseVideoFilter =
        `setpts=PTS-STARTPTS,split[bg][fg];` +
        `[bg]crop=w='trunc(min(iw,ih*9/16)/2)*2':h='trunc(min(ih,iw*16/9)/2)*2':x='(iw-ow)/2':y='(ih-oh)/2',scale=270:480:flags=bilinear,boxblur=8:2,scale=1080:1920:flags=bilinear[bgb];` +
        `[fg]scale=1080:1920:force_original_aspect_ratio=decrease:flags=lanczos,scale='trunc(iw/2)*2':'trunc(ih/2)*2'[fgs];` +
        `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,fps=30,setsar=1`;
    } else if (useSplitScreen) {
      const isGamingSplit =
        activeHighlight.editingProfile === 'Gaming' || activeHighlight.categoryId === 'gaming';
      baseVideoFilter =
        buildSplitScreenFilter(shots, anyShake, srcWidth, srcHeight, activeHighlight.highlightColor, isGamingSplit) +
        `,fps=30,setsar=1`;
    } else if (usePipFocus) {
      baseVideoFilter =
        buildPipFocusFilter(shots, anyShake, srcWidth, srcHeight, activeHighlight.highlightColor) +
        `,fps=30,setsar=1`;
    } else if (useSmooth2DCamera) {
      baseVideoFilter =
        `setpts=PTS-STARTPTS,` +
        buildDynamicCameraScaleCropFilter(shots, anyShake, srcWidth, srcHeight) +
        `,fps=30,setsar=1`;
    } else {
      let cropX = '(iw-ow)/2';
      if (activeHighlight.cropMode === 'left-subject') cropX = '(iw-ow)*0.22';
      if (activeHighlight.cropMode === 'right-subject') cropX = '(iw-ow)*0.78';

      baseVideoFilter =
        `setpts=PTS-STARTPTS,` +
        `crop=w='trunc(min(iw,ih*9/16)/2)*2':h='trunc(min(ih,iw*16/9)/2)*2':x='${cropX}':y='(ih-oh)/2',` +
        `scale=1080:1920:flags=lanczos,fps=30,setsar=1`;
    }

    const preOverlayFilters: string[] = [...getProfileColorFilters(profile.id)];
    if (profile.fadeTransitionSec > 0 && clipDuration > 2.5) {
      const fade = profile.fadeTransitionSec;
      const fadeOutStart = Math.max(0.5, clipDuration - fade).toFixed(2);
      preOverlayFilters.push(`fade=t=in:st=0:d=${fade},fade=t=out:st=${fadeOutStart}:d=${fade}`);
    }
    const postFilters: string[] = [...preOverlayFilters, `ass='${escapedAss}'`];

    const { wavPath: bgmWavPath } = await bgmPromise;
    const hasBgm = Boolean(bgmWavPath && fs.existsSync(bgmWavPath));
    const customSfxPath = resolveCustomSfxPath(activeHighlight.customSfxId);

    const sfxMode = resolveHighlightSfxMode(activeHighlight, projectBrief);
    const transitionStyle = resolveEffectiveTransitionStyle(activeHighlight);
    const sfxEvents: SfxEvent[] = [];
    const beatDropTimes: number[] = [];
    if (sfxMode !== 'none') {
      let prevCue: SfxEvent['cue'] | null = null;
      const hookText = `${activeHighlight.hookHeadline || activeHighlight.title} ${chunks[0]?.text || ''}`;
      const hookCue = inferSceneSfxCue({
        explicitCue: activeHighlight.hookSfx,
        mode: sfxMode,
        text: hookText,
        keywords: activeHighlight.keywords,
        categoryId: activeHighlight.categoryId,
        transitionStyle,
        isHook: true,
        previousCue: null,
        seedIdx: 0,
      });
      if (hookCue) {
        sfxEvents.push({ cue: hookCue, timeSec: 0.08, gain: 0.78 });
        prevCue = hookCue;
      }

      for (let sIdx = 1; sIdx < shots.length; sIdx++) {
        const sh = shots[sIdx];
        if (sh.start < 1.6 || sh.start > clipDuration - 0.6) continue;
        beatDropTimes.push(Number(sh.start.toFixed(2)));
        const nearbyText = chunks
          .filter((c) => c.end >= sh.start - 0.4 && c.start <= sh.end)
          .map((c) => c.text)
          .join(' ');
        const shotCue = inferSceneSfxCue({
          mode: sfxMode,
          text: nearbyText,
          keywords: activeHighlight.keywords,
          categoryId: activeHighlight.categoryId,
          transitionStyle,
          previousCue: prevCue,
          seedIdx: sIdx,
        });
        if (shotCue) {
          sfxEvents.push({
            cue: shotCue,
            timeSec: Math.max(0.25, Number((sh.start - 0.05).toFixed(3))),
            gain: shotCue === 'whoosh-swish' ? 0.64 : 0.72,
          });
          prevCue = shotCue;
        }
      }

      // Exact word-level spoken trigger SFX hit
      for (const ac of alignedCues) {
        const wordCandidates =
          Array.isArray(ac.words) && ac.words.length > 0
            ? ac.words
            : [{ word: ac.text, start: ac.start, end: ac.end }];
        for (const w of wordCandidates) {
          if (w.start < 1.5 || w.start > clipDuration - 0.9) continue;
          if (sfxEvents.some((e) => Math.abs(e.timeSec - w.start) < 1.75)) continue;
          if (/\b(wrong|mistake|never|shock|omg|what|clever|smart|tip|gift|kitsch|click|look|fire|boom|crazy)\b/i.test(w.word)) {
            const wordCue = inferSceneSfxCue({
              mode: sfxMode,
              text: w.word,
              keywords: activeHighlight.keywords,
              categoryId: activeHighlight.categoryId,
              previousCue: prevCue,
              seedIdx: sfxEvents.length + 1,
            });
            if (wordCue) {
              sfxEvents.push({ cue: wordCue, timeSec: Number(w.start.toFixed(3)), gain: 0.68 });
              prevCue = wordCue;
              break;
            }
          }
        }
      }
    }

    const sfxTrackPath = await renderCompositeSfxTrack({
      clipDuration,
      events: sfxEvents,
      outWavPath: tmpSfxWavPath,
      customSfxPath,
    });
    const hasSfx = Boolean(sfxTrackPath && fs.existsSync(sfxTrackPath));

    // Hybrid seek: keyframe pre-seek before -i + exact filtergraph trim/atrim for millisecond A/V sync
    const preSeek = Math.max(0, Number((activeStartTime - 4).toFixed(3)));
    const fineSeek = Number((activeStartTime - preSeek).toFixed(3));
    const singleTrimPrefix = `trim=start=${fineSeek}:duration=${clipDuration},fps=30,setpts=PTS-STARTPTS`;
    const trimmedBaseVideoFilter = baseVideoFilter.replace(/^setpts=PTS-STARTPTS,/, `${singleTrimPrefix},`);

    const args: string[] = [
      '-y',
      '-ss',
      String(preSeek),
      '-i',
      activeSourcePath,
    ];

    const logoOverlay = resolveLogoOverlayParams(logo, logoPath, activeHighlight.logoEnabled);
    const hasLogo = Boolean(logoOverlay);

    let nextInputIdx = 1;
    let bgmInputIdx: number | null = null;
    let sfxInputIdx: number | null = null;
    let logoInputIdx: number | null = null;
    if (hasBgm && bgmWavPath) {
      args.push('-stream_loop', '-1', '-t', String(clipDuration), '-i', bgmWavPath);
      bgmInputIdx = nextInputIdx++;
    }
    if (hasSfx && sfxTrackPath) {
      args.push('-i', sfxTrackPath);
      sfxInputIdx = nextInputIdx++;
    }
    if (logoOverlay) {
      args.push('-i', logoOverlay.path);
      logoInputIdx = nextInputIdx++;
    }

    const targetLufs = settings.audioTargetLufs || -14;

    if (useComplex || hasBgm || hasSfx || hasLogo) {
      let videoChain: string;
      if (logoOverlay && logoInputIdx !== null) {
        const baseAndPre =
          preOverlayFilters.length > 0
            ? `${trimmedBaseVideoFilter},${preOverlayFilters.join(',')}`
            : trimmedBaseVideoFilter;
        videoChain =
          `[0:v]${baseAndPre}[vbase];` +
          `[${logoInputIdx}:v]scale=${logoOverlay.widthPx}:-1:flags=lanczos,format=rgba,colorchannelmixer=aa=${logoOverlay.opacity.toFixed(
            2
          )}[vlogo];` +
          `[vbase][vlogo]overlay=${logoOverlay.xExpr}:${logoOverlay.yExpr}:eof_action=repeat,ass='${escapedAss}'[vout]`;
      } else {
        videoChain = `[0:v]${trimmedBaseVideoFilter},${postFilters.join(',')}[vout]`;
      }
      const { filterStr, mapAudio } = buildAudioMixFilterGraph({
        hasVoice,
        voiceInput: `[0:a]atrim=start=${fineSeek}:duration=${clipDuration},asetpts=PTS-STARTPTS,`,
        bgmInputIdx,
        sfxInputIdx,
        normalizeAudio: activeHighlight.normalizeAudio,
        targetLufs,
        clipDuration,
        beatDropTimes,
      });
      if (mapAudio) {
        args.push('-filter_complex', `${videoChain};${filterStr}`, '-map', '[vout]', '-map', '[aout]');
        args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '44100');
      } else {
        args.push('-filter_complex', videoChain, '-map', '[vout]', '-an');
      }
    } else {
      args.push('-vf', `${trimmedBaseVideoFilter},${postFilters.join(',')}`);
      if (hasVoice) {
        const audioFadeOut = Math.max(0.2, clipDuration - 0.14).toFixed(2);
        const audioChain = activeHighlight.normalizeAudio
          ? `atrim=start=${fineSeek}:duration=${clipDuration},asetpts=PTS-STARTPTS,aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,highpass=f=75,acompressor=threshold=-18dB:ratio=2.5:attack=15:release=180,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOut}:d=0.14`
          : `atrim=start=${fineSeek}:duration=${clipDuration},asetpts=PTS-STARTPTS,aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOut}:d=0.14`;
        args.push('-af', audioChain, '-c:a', 'aac', '-b:a', '192k', '-ar', '44100');
      } else {
        args.push('-an');
      }
    }

    args.push(
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-level:v',
      '4.1',
      '-preset',
      'superfast',
      '-crf',
      '22',
      '-maxrate',
      '4000k',
      '-bufsize',
      '8000k',
      '-threads',
      '0',
      '-max_muxing_queue_size',
      '1024',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      tmpOutputPath
    );

    await execFileAsync('ffmpeg', args, { maxBuffer: 10 * 1024 * 1024 });
    fs.renameSync(tmpOutputPath, outputPath);
  } catch (err) {
    if (fs.existsSync(tmpOutputPath)) {
      try {
        fs.unlinkSync(tmpOutputPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  } finally {
    if (fs.existsSync(tmpSfxWavPath)) {
      try {
        fs.unlinkSync(tmpSfxWavPath);
      } catch {
        // ignore cleanup error
      }
    }
    if (tmpJumpCutMov && fs.existsSync(tmpJumpCutMov)) {
      try {
        fs.unlinkSync(tmpJumpCutMov);
      } catch {
        // ignore cleanup error
      }
    }
  }

  return {
    outputPath,
    outputUrl: `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(
      outFilename
    )}?v=${Date.now()}`,
  };
}
