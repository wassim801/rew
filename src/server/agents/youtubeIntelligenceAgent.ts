import { ThinkingLevel, Type } from '@google/genai';
import type { ChapterValidationItem, ChapterValidationReport } from '../../types/longForm';
import type {
  EditDecisionItem,
  EditDecisionPlan,
  HighlightRecord,
  HighlightYoutubeIntelligence,
  HookEvaluation,
  TitlePackageAudit,
  TranscriptSegment,
} from '../../types/studio';
import { getGeminiClient, withModelFallback } from '../geminiClient';
import {
  extractDeterministicBriefSignals,
  findForbiddenTermViolations,
  sanitizeTextAgainstForbiddenTerms,
} from '../../utils/briefSignals';

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'this',
  'that',
  'it',
  'its',
  'you',
  'your',
  'my',
  'we',
  'they',
  'he',
  'she',
  'le',
  'la',
  'les',
  'un',
  'une',
  'des',
  'de',
  'du',
  'et',
  'pour',
  'dans',
]);

function tokenizeMeaningful(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function tokenizeAll(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * yt-shorts + hookscore.py:
 * Classifies opening hook formula & scores 0-100 deterministically.
 */
export function evaluateOpeningHook(params: {
  title: string;
  hookHeadline?: string;
  openingTranscriptText?: string;
  categoryName?: string;
  keywords?: string[];
}): HookEvaluation {
  const { title, hookHeadline, openingTranscriptText = '', categoryName = '', keywords = [] } = params;
  const candidateHook = (hookHeadline || title || openingTranscriptText).trim();
  const combinedOpening = `${candidateHook} ${openingTranscriptText}`.trim();
  const lower = combinedOpening.toLowerCase();
  const hookWords = candidateHook.split(/\s+/).filter(Boolean);

  // 1. Classify into proven YouTube Hook Formulas
  let formula = 'Direct Value Hook';
  if (/(\bwhy\b|\bsecret\b|\btruth\b|\bno one\b|\bwhat happened\b|\bwait until\b|\buntil you\b|\?)/i.test(combinedOpening)) {
    formula = 'Curiosity Gap / Open Loop';
  } else if (/(\bstop\b|\bwrong\b|\bnever\b|\bactually\b|\bmyth\b|\blie\b|\bdon'?t\b|\bunpopular\b)/i.test(combinedOpening)) {
    formula = 'Contrarian / Pattern Interrupt';
  } else if (/(\$|%|\b\d+x\b|\b\d+hp\b|\bclutch\b|\binsane\b|\bimpossible\b|\bbroke\b|\bseconds?\b|\b0 to\b)/i.test(combinedOpening)) {
    formula = 'High-Stakes / Extreme Proof';
  } else if (/(\bmistake\b|\bavoid\b|\bruined\b|\bwarning\b|\bcareful\b|\bcost me\b|\bfail\b)/i.test(combinedOpening)) {
    formula = 'Mistake / Risk Callout';
  } else if (/(\bif you\b|\beveryone\b|\banyone who\b|\bcreators\b|\bgamers\b|\blisten\b)/i.test(combinedOpening)) {
    formula = 'Direct Audience Callout';
  } else if (/(\bwhen i\b|\bsuddenly\b|\bright when\b|\bthe moment\b|\bwatch this\b)/i.test(combinedOpening)) {
    formula = 'Story In-Media-Res';
  }

  let score = 58;
  const strengths: string[] = [];
  const weaknesses: string[] = [];

  // Banner / hook conciseness (3-7 words hits fastest in vertical feed)
  if (hookWords.length >= 3 && hookWords.length <= 7) {
    score += 14;
    strengths.push(`Punchy ${hookWords.length}-word opening hook reads in <0.5s.`);
  } else if (hookWords.length > 9) {
    score -= 10;
    weaknesses.push(`Opening banner is ${hookWords.length} words — trim to 3–7 words for instant scroll-stop.`);
  } else if (hookWords.length <= 2) {
    score -= 8;
    weaknesses.push('Hook is too short to establish stakes or curiosity.');
  }

  // Specificity / numbers / proper nouns
  if (/(\d+|[$%€£])/.test(combinedOpening)) {
    score += 10;
    strengths.push('Includes concrete numbers or measurable stakes.');
  }

  // Open loop / contrast / urgency
  if (formula !== 'Direct Value Hook') {
    score += 11;
    strengths.push(`Uses ${formula} trigger.`);
  } else {
    weaknesses.push('No clear curiosity gap, contrast, or stakes trigger detected.');
  }

  // Emotional / active verbs
  if (/\b(clutch|insane|secret|truth|finally|never|stop|ruined|unbelievable|shocking|hack|genius|mistake|exposed|revealed)\b/i.test(combinedOpening)) {
    score += 7;
    strengths.push('High-arousal anchor word boosts retention.');
  }

  // Dangling filler opener check on spoken start
  if (/^(and so|so yeah|anyway|basically|like i said|um+|uh+|well,?\s+so)\b/i.test(openingTranscriptText.trim())) {
    score -= 14;
    weaknesses.push('Spoken opening starts with dangling filler ("And so / Basically") — trim to the punch.');
  }

  // Generic boilerplate penalty
  if (/^(gaming clip|podcast clip|highlight|part \d+|cool moment)$/i.test(candidateHook)) {
    score -= 20;
    weaknesses.push('Generic label detected — replace with story stakes or tension.');
  }

  score = Math.max(25, Math.min(98, Math.round(score)));
  const grade: HookEvaluation['grade'] =
    score >= 86 ? 'S' : score >= 74 ? 'A' : score >= 60 ? 'B' : 'C';

  // Build deterministic alternative hook suggestions anchored to real topic/keywords
  const topicAnchor =
    keywords.find((k) => k.trim().length > 2)?.trim() ||
    tokenizeMeaningful(title).slice(0, 2).join(' ') ||
    categoryName ||
    'this';
  const cleanAnchor = topicAnchor.toUpperCase();
  const shortTitleCore = tokenizeMeaningful(title).slice(0, 4).join(' ').toUpperCase() || cleanAnchor;

  const suggestedHooks = [
    `WHY ${cleanAnchor} CHANGED EVERYTHING`,
    `DON'T MISS THIS ${shortTitleCore}`,
    `THE ${cleanAnchor} MOMENT NOBODY SAW`,
  ]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s, idx, arr) => s !== candidateHook.toUpperCase() && arr.indexOf(s) === idx)
    .slice(0, 3);

  return {
    score,
    grade,
    formula,
    openingExcerpt: openingTranscriptText.trim().slice(0, 140) || candidateHook,
    strengths: strengths.length > 0 ? strengths : ['Clear topic anchor in opening frame.'],
    weaknesses,
    suggestedHooks,
  };
}

/**
 * yt-package + title.py:
 * Validates Title + Cover Thumbnail Text + Hook synergy to eliminate word duplication & truncation.
 */
export function evaluateTitleThumbnailPackage(params: {
  title: string;
  coverText?: string;
  hookHeadline?: string;
  keywords?: string[];
}): TitlePackageAudit {
  const title = (params.title || '').trim();
  const coverText = (params.coverText || params.hookHeadline || '').trim();
  const titleWords = tokenizeMeaningful(title);
  const coverWords = tokenizeMeaningful(coverText);
  const coverWordCount = coverText ? coverText.split(/\s+/).filter(Boolean).length : 0;

  // Calculate duplication overlap (percentage of cover meaningful words repeated verbatim in title)
  let overlapRatio = 0;
  if (titleWords.length > 0 && coverWords.length > 0) {
    const titleSet = new Set(titleWords);
    const shared = coverWords.filter((w) => titleSet.has(w)).length;
    overlapRatio = shared / Math.min(titleWords.length, coverWords.length);
  }
  const duplicationOverlap = Math.round(overlapRatio * 100);

  let score = 88;
  const issues: string[] = [];

  if (title.length === 0) {
    score -= 35;
    issues.push('Title is empty.');
  } else if (title.length > 62) {
    score -= 14;
    issues.push(`Title is ${title.length} chars — YouTube/Shorts mobile feeds truncate past ~55 chars.`);
  } else if (title.length < 14) {
    score -= 8;
    issues.push('Title is very short — add stakes or context for better search & browse CTR.');
  }

  if (coverWordCount === 0) {
    score -= 18;
    issues.push('Cover thumbnail text is missing.');
  } else if (coverWordCount > 5) {
    score -= 14;
    issues.push(`Cover text has ${coverWordCount} words — keep to 2–4 words for instant glance readability.`);
  }

  if (duplicationOverlap >= 60 && coverWordCount > 0) {
    score -= 22;
    issues.push(
      `Title & Cover repeat ${duplicationOverlap}% of the same words — let the cover spark emotion while the title explains context.`
    );
  } else if (duplicationOverlap >= 45 && coverWordCount > 0) {
    score -= 10;
    issues.push(`Moderate overlap (${duplicationOverlap}%) between Title and Cover text.`);
  }

  if (/\b(video|clip|highlight|episode|part \d+|misc|stuff)\b/i.test(title)) {
    score -= 8;
    issues.push('Title contains vague filler wording ("clip / highlight / video").');
  }

  score = Math.max(20, Math.min(99, Math.round(score)));

  // Suggest non-duplicative title/cover pair if issues exist
  const kw = params.keywords?.filter((k) => k.trim().length > 2) ?? [];
  let improvedTitle: string | undefined;
  let improvedCoverText: string | undefined;

  if (issues.length > 0) {
    if (title.length > 58) {
      improvedTitle = `${title.slice(0, 52).replace(/\s+\S*$/, '').trim()}...`;
    } else if (duplicationOverlap >= 55 && kw.length > 0) {
      improvedTitle = title;
      improvedCoverText = `${kw[0].toUpperCase()} SHOCK!`;
    } else if (coverWordCount > 5) {
      improvedCoverText = coverText.split(/\s+/).slice(0, 4).join(' ').toUpperCase();
    }
  }

  return {
    score,
    duplicationOverlap,
    titleLength: title.length,
    coverWordCount,
    issues,
    ...(improvedTitle ? { improvedTitle } : {}),
    ...(improvedCoverText ? { improvedCoverText } : {}),
  };
}

/**
 * yt-edit + deadair.py:
 * Detects dead air pauses, filler retakes, reaction peaks, and pacing zoom-punches from transcript.
 */
export function buildClipEditDecisionPlan(params: {
  startTime: number;
  endTime: number;
  transcript: TranscriptSegment[];
  editingProfile?: string;
}): EditDecisionPlan {
  const { startTime, endTime, transcript, editingProfile = 'Dynamic' } = params;
  const clipDuration = Math.max(1, Number((endTime - startTime).toFixed(2)));
  const overlapping = transcript
    .filter((s) => s.end > startTime + 0.05 && s.start < endTime - 0.05)
    .map((s) => ({
      ...s,
      relStart: Math.max(0, Number((s.start - startTime).toFixed(2))),
      relEnd: Math.min(clipDuration, Number((s.end - startTime).toFixed(2))),
    }))
    .sort((a, b) => a.relStart - b.relStart);

  const decisions: EditDecisionItem[] = [];
  let idx = 1;

  if (overlapping.length > 0) {
    // 1. Leading dead air before first spoken word
    const leadGap = overlapping[0].relStart;
    if (leadGap >= 0.45 && leadGap < clipDuration - 2) {
      decisions.push({
        id: `edl_${idx++}`,
        startOffset: 0,
        endOffset: Number(Math.max(0.1, leadGap - 0.08).toFixed(2)),
        duration: Number(Math.max(0.1, leadGap - 0.08).toFixed(2)),
        action: 'cut-dead-air',
        reason: `Trim ${leadGap.toFixed(2)}s opening dead air before first word`,
        enabled: true,
      });
    }

    // 2. Inter-segment pauses & filler/retake detection
    let lastPunchOffset = -10;
    for (let i = 0; i < overlapping.length; i++) {
      const seg = overlapping[i];
      const textClean = seg.text.trim();
      const segWords = tokenizeAll(textClean);

      // Filler / false start check
      const isFillerOnly =
        segWords.length <= 3 &&
        /^(um+|uh+|er+|ah+|hmm+|wait hold on|let me restart|so yeah|like)$/i.test(
          segWords.join(' ')
        );
      if (isFillerOnly && seg.relEnd - seg.relStart >= 0.45 && seg.relEnd - seg.relStart <= 2.5) {
        decisions.push({
          id: `edl_${idx++}`,
          startOffset: seg.relStart,
          endOffset: seg.relEnd,
          duration: Number((seg.relEnd - seg.relStart).toFixed(2)),
          action: 'cut-dead-air',
          reason: `Cut filler/false-start: "${textClean.slice(0, 32)}"`,
          enabled: true,
        });
      }

      // Reaction / emphasis punch detection
      const isReaction =
        /[!?]$/.test(textClean) ||
        /\b(no way|oh my god|clutch|insane|let'?s go|what|boom|secret|wrong|crazy|wtf|bro)\b/i.test(
          textClean
        );
      if (isReaction && seg.relStart >= 1.0 && seg.relStart - lastPunchOffset >= 5.5) {
        decisions.push({
          id: `edl_${idx++}`,
          startOffset: seg.relStart,
          endOffset: Number(Math.min(clipDuration, seg.relStart + 1.2).toFixed(2)),
          duration: 1.2,
          action: /\b(laugh|haha|no way|oh my|clutch|let'?s go|scream)\b/i.test(textClean)
            ? 'preserve-reaction'
            : 'zoom-punch',
          reason: `Emphasis beat: "${textClean.slice(0, 42)}${textClean.length > 42 ? '...' : ''}"`,
          enabled: true,
        });
        lastPunchOffset = seg.relStart;
      }

      // Dead-air gap to next segment
      if (i + 1 < overlapping.length) {
        const nextSeg = overlapping[i + 1];
        const gap = Number((nextSeg.relStart - seg.relEnd).toFixed(2));
        const minGapTrigger =
          editingProfile === 'Cinematic' || editingProfile === 'Travel' ? 0.95 : 0.65;
        if (gap >= minGapTrigger) {
          const trimStart = Number((seg.relEnd + 0.09).toFixed(2));
          const trimEnd = Number((nextSeg.relStart - 0.08).toFixed(2));
          if (trimEnd - trimStart >= 0.35) {
            decisions.push({
              id: `edl_${idx++}`,
              startOffset: trimStart,
              endOffset: trimEnd,
              duration: Number((trimEnd - trimStart).toFixed(2)),
              action: 'cut-dead-air',
              reason: `Dead-air silence (${gap.toFixed(2)}s pause between lines)`,
              enabled: true,
            });
          }
        }
      }
    }

    // 3. Trailing dead air
    const lastSeg = overlapping[overlapping.length - 1];
    const tailGap = Number((clipDuration - lastSeg.relEnd).toFixed(2));
    if (tailGap >= 0.85 && lastSeg.relEnd > 2.5) {
      const trimStart = Number((lastSeg.relEnd + 0.14).toFixed(2));
      if (clipDuration - trimStart >= 0.45) {
        decisions.push({
          id: `edl_${idx++}`,
          startOffset: trimStart,
          endOffset: clipDuration,
          duration: Number((clipDuration - trimStart).toFixed(2)),
          action: 'cut-dead-air',
          reason: `Trim ${tailGap.toFixed(2)}s trailing dead air after payoff`,
          enabled: true,
        });
      }
    }
  }

  decisions.sort((a, b) => a.startOffset - b.startOffset);
  const deadAirSec = Number(
    decisions
      .filter((d) => d.enabled && d.action === 'cut-dead-air')
      .reduce((acc, d) => acc + d.duration, 0)
      .toFixed(2)
  );
  const cutCount = decisions.filter((d) => d.enabled && d.action === 'cut-dead-air').length;
  const punchCount = decisions.filter(
    (d) => d.enabled && (d.action === 'zoom-punch' || d.action === 'preserve-reaction')
  ).length;

  return {
    generatedAt: new Date().toISOString(),
    deadAirSec,
    cutCount,
    punchCount,
    decisions: decisions.slice(0, 18),
  };
}

/**
 * Converts enabled 'cut-dead-air' EDL items into contiguous keep spans [start, end] in absolute source time.
 */
export function deriveKeepSpansFromEditPlan(params: {
  rangeStart: number;
  rangeEnd: number;
  plan?: EditDecisionPlan | null;
}): Array<{ start: number; end: number }> {
  const { rangeStart, rangeEnd, plan } = params;
  const clipDur = Math.max(0.5, rangeEnd - rangeStart);
  if (!plan || !Array.isArray(plan.decisions) || plan.decisions.length === 0) {
    return [{ start: rangeStart, end: rangeEnd }];
  }

  const cuts = plan.decisions
    .filter((d) => d.enabled && d.action === 'cut-dead-air' && d.endOffset > d.startOffset + 0.15)
    .map((d) => ({
      start: Math.max(0, Math.min(clipDur, d.startOffset)),
      end: Math.max(0, Math.min(clipDur, d.endOffset)),
    }))
    .filter((c) => c.end - c.start >= 0.2)
    .sort((a, b) => a.start - b.start);

  if (cuts.length === 0) {
    return [{ start: rangeStart, end: rangeEnd }];
  }

  // Merge overlapping cuts
  const mergedCuts: Array<{ start: number; end: number }> = [];
  for (const c of cuts) {
    if (mergedCuts.length > 0 && c.start <= mergedCuts[mergedCuts.length - 1].end + 0.08) {
      mergedCuts[mergedCuts.length - 1].end = Math.max(mergedCuts[mergedCuts.length - 1].end, c.end);
    } else {
      mergedCuts.push({ ...c });
    }
  }

  const keeps: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const cut of mergedCuts) {
    if (cut.start - cursor >= 0.45) {
      keeps.push({
        start: Number((rangeStart + cursor).toFixed(3)),
        end: Number((rangeStart + cut.start).toFixed(3)),
      });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (clipDur - cursor >= 0.45) {
    keeps.push({
      start: Number((rangeStart + cursor).toFixed(3)),
      end: Number((rangeStart + clipDur).toFixed(3)),
    });
  }

  const keptSum = keeps.reduce((acc, k) => acc + (k.end - k.start), 0);
  if (keeps.length === 0 || keptSum < 2.0 || keptSum < clipDur * 0.4) {
    return [{ start: rangeStart, end: rangeEnd }];
  }
  return keeps;
}

/**
 * yt-seo deterministic search query & tag generator.
 */
export function buildDeterministicSeoSuggestions(params: {
  title: string;
  description?: string;
  categoryName?: string;
  keywords?: string[];
  forbiddenTerms?: string[];
  requiredBrandTerms?: string[];
}): { targetQueries: string[]; tags: string[] } {
  const {
    title,
    description = '',
    categoryName = '',
    keywords = [],
    forbiddenTerms = [],
    requiredBrandTerms = [],
  } = params;
  const cleanStr = (s: string) =>
    forbiddenTerms.length > 0
      ? sanitizeTextAgainstForbiddenTerms(s, forbiddenTerms, requiredBrandTerms)
      : s.trim();

  const coreKeywords = keywords
    .map((k) => cleanStr(k))
    .filter((k) => k && findForbiddenTermViolations(k, forbiddenTerms).length === 0);
  const titleTerms = tokenizeMeaningful(cleanStr(title)).slice(0, 4);
  const primarySubject = coreKeywords[0] || titleTerms.slice(0, 2).join(' ') || categoryName || 'video highlight';
  const catClean = categoryName.toLowerCase().trim();

  const targetQueries = Array.from(
    new Set(
      [
        cleanStr(title),
        `${primarySubject} ${catClean}`.trim(),
        `${primarySubject} shorts`.trim(),
        coreKeywords.length >= 2 ? `${coreKeywords[0]} ${coreKeywords[1]}`.trim() : '',
        titleTerms.length >= 2 ? `how to ${titleTerms.slice(0, 3).join(' ')}`.trim() : '',
      ]
        .map((q) => cleanStr(q))
        .filter((q) => q.length >= 4 && findForbiddenTermViolations(q, forbiddenTerms).length === 0)
    )
  ).slice(0, 5);

  const descTerms = tokenizeMeaningful(cleanStr(description)).slice(0, 4);
  const tags = Array.from(
    new Set(
      [
        ...coreKeywords,
        ...titleTerms,
        catClean,
        'shorts',
        'youtubeshorts',
        ...descTerms,
      ]
        .map((t) => cleanStr(t).toLowerCase().replace(/^#/, '').trim())
        .filter(
          (t) =>
            t.length >= 2 &&
            t.length <= 32 &&
            findForbiddenTermViolations(t, forbiddenTerms).length === 0
        )
    )
  ).slice(0, 10);

  return { targetQueries, tags };
}

/**
 * Orchestrates all Phase 1 deterministic YouTube intelligence metrics for a highlight.
 */
export function buildHighlightYoutubeIntelligence(params: {
  highlight: Pick<
    HighlightRecord,
    'startTime' | 'endTime' | 'title' | 'hookHeadline' | 'description' | 'categoryName' | 'keywords' | 'editingProfile' | 'thumbnailText'
  >;
  transcript: TranscriptSegment[];
  existingPlan?: EditDecisionPlan | null;
  brief?: string;
}): HighlightYoutubeIntelligence {
  const { highlight, transcript, existingPlan, brief } = params;
  const clipSegments = transcript
    .filter((s) => s.end > highlight.startTime && s.start < highlight.endTime)
    .sort((a, b) => a.start - b.start);
  const openingTranscriptText = clipSegments
    .slice(0, 2)
    .map((s) => s.text.trim())
    .join(' ');

  const hookEvaluation = evaluateOpeningHook({
    title: highlight.title,
    hookHeadline: highlight.hookHeadline,
    openingTranscriptText,
    categoryName: highlight.categoryName,
    keywords: highlight.keywords,
  });

  const packageAudit = evaluateTitleThumbnailPackage({
    title: highlight.title,
    coverText: highlight.thumbnailText || highlight.hookHeadline,
    hookHeadline: highlight.hookHeadline,
    keywords: highlight.keywords,
  });

  // Preserve user-toggled EDL disabled states if matching decisions exist
  const freshPlan = buildClipEditDecisionPlan({
    startTime: highlight.startTime,
    endTime: highlight.endTime,
    transcript,
    editingProfile: highlight.editingProfile,
  });
  if (existingPlan && existingPlan.decisions.length > 0) {
    const disabledKeys = new Set(
      existingPlan.decisions
        .filter((d) => !d.enabled)
        .map((d) => `${d.action}:${d.startOffset.toFixed(1)}`)
    );
    freshPlan.decisions = freshPlan.decisions.map((d) =>
      disabledKeys.has(`${d.action}:${d.startOffset.toFixed(1)}`)
        ? { ...d, enabled: false }
        : d
    );
    freshPlan.deadAirSec = Number(
      freshPlan.decisions
        .filter((d) => d.enabled && d.action === 'cut-dead-air')
        .reduce((acc, d) => acc + d.duration, 0)
        .toFixed(2)
    );
    freshPlan.cutCount = freshPlan.decisions.filter(
      (d) => d.enabled && d.action === 'cut-dead-air'
    ).length;
    freshPlan.punchCount = freshPlan.decisions.filter(
      (d) => d.enabled && (d.action === 'zoom-punch' || d.action === 'preserve-reaction')
    ).length;
  }

  const briefSignals = brief ? extractDeterministicBriefSignals(brief) : null;
  const seoSuggestions = buildDeterministicSeoSuggestions({
    title: highlight.title,
    description: highlight.description,
    categoryName: highlight.categoryName,
    keywords: highlight.keywords,
    forbiddenTerms: briefSignals?.forbiddenTerms,
    requiredBrandTerms: briefSignals?.requiredBrandTerms,
  });

  return {
    evaluatedAt: new Date().toISOString(),
    hookEvaluation,
    packageAudit,
    editDecisionPlan: freshPlan,
    seoSuggestions,
  };
}

function parseTimestampToSeconds(ts: string): number {
  const parts = ts.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return -1;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return -1;
}

export function formatSecondsToYouTubeTimestamp(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * yt-chapters + chapters.py:
 * Validates YouTube chapter lines against official YouTube formatting rules:
 * - At least 3 chapters
 * - First chapter starts at 00:00
 * - Strictly ascending timestamps
 * - Minimum 10 seconds per chapter
 * - Concise readable chapter titles
 */
export function validateYouTubeChapters(
  chaptersText: string,
  totalDurationSec?: number
): ChapterValidationReport {
  const lines = chaptersText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const chapters: ChapterValidationItem[] = [];
  const issues: string[] = [];

  for (const line of lines) {
    const match = line.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s+[-–—:]?\s*(.+)$/);
    if (!match) {
      issues.push(`Unrecognized chapter format: "${line.slice(0, 48)}"`);
      continue;
    }
    const ts = match[1];
    const title = match[2].trim();
    const seconds = parseTimestampToSeconds(ts);
    if (seconds < 0) {
      issues.push(`Invalid timestamp "${ts}"`);
      continue;
    }
    chapters.push({
      timestamp: formatSecondsToYouTubeTimestamp(seconds),
      seconds,
      title,
    });
  }

  if (chapters.length < 3) {
    issues.push(`YouTube requires at least 3 chapters (found ${chapters.length}).`);
  }

  if (chapters.length > 0 && chapters[0].seconds !== 0) {
    issues.push(`First chapter must start at 00:00 (currently ${chapters[0].timestamp}).`);
  }

  for (let i = 0; i < chapters.length; i++) {
    const cur = chapters[i];
    if (cur.title.length === 0) {
      issues.push(`Chapter ${i + 1} is missing a title.`);
    } else if (cur.title.length > 65) {
      issues.push(`Chapter ${i + 1} title exceeds 65 chars (${cur.title.length} chars).`);
    }
    if (i > 0) {
      const prev = chapters[i - 1];
      const gap = cur.seconds - prev.seconds;
      if (cur.seconds <= prev.seconds) {
        issues.push(
          `Timestamps must be strictly ascending: "${cur.timestamp}" <= "${prev.timestamp}".`
        );
      } else if (gap < 10) {
        issues.push(
          `Chapter "${prev.title}" is only ${gap}s long (YouTube requires >= 10s per chapter).`
        );
      }
    }
  }

  if (totalDurationSec && totalDurationSec > 0 && chapters.length > 0) {
    const lastGap = totalDurationSec - chapters[chapters.length - 1].seconds;
    if (lastGap < 10) {
      issues.push(
        `Final chapter "${chapters[chapters.length - 1].title}" is ${lastGap.toFixed(1)}s (<10s YouTube minimum).`
      );
    }
  }

  return {
    passed: issues.length === 0,
    checkedAt: new Date().toISOString(),
    chapterCount: chapters.length,
    issues,
    chapters,
  };
}

/**
 * Normalizes raw chapter lines so chapter #1 begins at 00:00 and timestamps are formatted cleanly.
 */
export function normalizeChaptersText(chaptersText: string): string {
  const lines = chaptersText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsed: ChapterValidationItem[] = [];
  for (const line of lines) {
    const match = line.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s+[-–—:]?\s*(.+)$/);
    if (!match) continue;
    const sec = parseTimestampToSeconds(match[1]);
    if (sec < 0) continue;
    parsed.push({
      timestamp: formatSecondsToYouTubeTimestamp(sec),
      seconds: sec,
      title: match[2].trim().slice(0, 62),
    });
  }
  if (parsed.length === 0) return chaptersText;
  if (parsed[0].seconds !== 0) {
    parsed[0].seconds = 0;
    parsed[0].timestamp = '00:00';
  }
  return parsed.map((c) => `${c.timestamp} ${c.title}`).join('\n');
}

/**
 * Optional on-demand Gemini AI enhancement for Hook + Title/Cover Package + Search SEO.
 * Grounded by deterministic re-evaluation afterwards and safe against API rate limits.
 */
export async function optimizeClipPackagingWithAi(params: {
  highlight: HighlightRecord;
  transcript: TranscriptSegment[];
  languageName?: string;
}): Promise<{
  suggestedTitle: string;
  suggestedCoverText: string;
  suggestedHookHeadline: string;
  suggestedHooks: string[];
  targetQueries: string[];
  tags: string[];
}> {
  const { highlight, transcript, languageName = 'English' } = params;
  const excerpt = transcript
    .filter((s) => s.end > highlight.startTime && s.start < highlight.endTime)
    .slice(0, 12)
    .map((s) => s.text.trim())
    .join(' ');

  const ai = getGeminiClient();
  try {
    const resp = await withModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      (model) =>
        ai.models.generateContent({
          model,
          contents: `You are a YouTube Packaging & Shorts Hook Strategist (yt-script + yt-package + yt-seo).
Language: ${languageName}
Category: ${highlight.categoryName}
Current Title: "${highlight.title}"
Current Opening Hook Banner: "${highlight.hookHeadline || ''}"
Current Cover Text: "${highlight.thumbnailText || ''}"
Description: "${highlight.description}"
Spoken Excerpt: "${excerpt.slice(0, 1200)}"

Generate a cohesive, high-CTR packaging upgrade:
1. suggestedTitle: punchy <54 char title with curiosity & context.
2. suggestedCoverText: 2-4 uppercase cover words that DO NOT repeat the exact words of suggestedTitle (complementary curiosity).
3. suggestedHookHeadline: ultra-punchy 3-6 word opening 2-second visual hook using a strong formula (Curiosity Gap, Contrarian, Stakes, or Mistake).
4. suggestedHooks: 3 distinct opening hook alternatives (3-7 words each).
5. targetQueries: 4 realistic YouTube search queries viewers type.
6. tags: 8 concise SEO tags.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                suggestedTitle: { type: Type.STRING },
                suggestedCoverText: { type: Type.STRING },
                suggestedHookHeadline: { type: Type.STRING },
                suggestedHooks: { type: Type.ARRAY, items: { type: Type.STRING } },
                targetQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: [
                'suggestedTitle',
                'suggestedCoverText',
                'suggestedHookHeadline',
                'suggestedHooks',
                'targetQueries',
                'tags',
              ],
            },
          },
        }),
      'youtube-intelligence-polish',
      { recoveryRounds: 1, roundDelayMs: 1200 }
    );

    const parsed = JSON.parse((resp.text ?? '{}').trim()) as Partial<{
      suggestedTitle: string;
      suggestedCoverText: string;
      suggestedHookHeadline: string;
      suggestedHooks: string[];
      targetQueries: string[];
      tags: string[];
    }>;

    const detSeo = buildDeterministicSeoSuggestions({
      title: parsed.suggestedTitle || highlight.title,
      description: highlight.description,
      categoryName: highlight.categoryName,
      keywords: highlight.keywords,
    });

    return {
      suggestedTitle: (parsed.suggestedTitle || highlight.title).trim().slice(0, 62),
      suggestedCoverText: (parsed.suggestedCoverText || highlight.thumbnailText || highlight.title)
        .trim()
        .split(/\s+/)
        .slice(0, 4)
        .join(' ')
        .toUpperCase(),
      suggestedHookHeadline: (parsed.suggestedHookHeadline || highlight.hookHeadline || highlight.title)
        .trim()
        .slice(0, 56),
      suggestedHooks: Array.isArray(parsed.suggestedHooks)
        ? parsed.suggestedHooks.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
        : [],
      targetQueries: Array.isArray(parsed.targetQueries) && parsed.targetQueries.length > 0
        ? parsed.targetQueries.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
        : detSeo.targetQueries,
      tags: Array.isArray(parsed.tags) && parsed.tags.length > 0
        ? parsed.tags.map((s) => String(s).trim()).filter(Boolean).slice(0, 10)
        : detSeo.tags,
    };
  } catch {
    const det = buildHighlightYoutubeIntelligence({ highlight, transcript });
    return {
      suggestedTitle: det.packageAudit.improvedTitle || highlight.title,
      suggestedCoverText:
        det.packageAudit.improvedCoverText ||
        (highlight.thumbnailText || highlight.title.split(/\s+/).slice(0, 3).join(' ')).toUpperCase(),
      suggestedHookHeadline:
        det.hookEvaluation.suggestedHooks[0] || highlight.hookHeadline || highlight.title,
      suggestedHooks: det.hookEvaluation.suggestedHooks,
      targetQueries: det.seoSuggestions.targetQueries,
      tags: det.seoSuggestions.tags,
    };
  }
}
