import crypto from 'crypto';
import type {
  CommentDebatableMoment,
  CommentPlatformPrompts,
  CommentPlacementSlot,
  CommentQuestionCandidate,
  CommentQuestionScore,
  CommentStrategy,
  CommentTechniqueId,
  FutureVideoIdea,
} from '../../types/studio';
import {
  extractDeterministicBriefSignals,
  findForbiddenTermViolations,
  sanitizeTextAgainstForbiddenTerms,
} from '../../utils/briefSignals';
import { getGeminiClient, withModelFallback } from '../geminiClient';

export interface CommentTechniqueMeta {
  id: CommentTechniqueId;
  label: string;
  shortLabel: string;
  description: string;
  bestPlacement: CommentPlacementSlot;
  example: string;
}

export const COMMENT_TECHNIQUES: CommentTechniqueMeta[] = [
  {
    id: 'unanswered-question',
    label: 'Ask an Unanswered Question',
    shortLabel: 'Unanswered Question',
    description: 'Make viewers curious enough to share their own theories about what happened.',
    bestPlacement: 'ending',
    example: 'What do you think really caused that turning point?',
  },
  {
    id: 'forced-choice',
    label: 'Force an Interesting Choice (A or B)',
    shortLabel: 'Choice (A or B)',
    description: 'Offer two clear, compelling options so commenting takes one second.',
    bestPlacement: 'middle',
    example: 'Would you investigate the noise or leave immediately? A or B?',
  },
  {
    id: 'prediction',
    label: 'Invite Predictions',
    shortLabel: 'Prediction',
    description: 'Ask viewers to predict the outcome before the reveal lands.',
    bestPlacement: 'opening',
    example: 'Before the reveal, what do you think they discovered?',
  },
  {
    id: 'belief-challenge',
    label: 'Challenge Their Beliefs',
    shortLabel: 'Belief Challenge',
    description: 'Present a grounded fact or dilemma and invite viewers to explain their view.',
    bestPlacement: 'middle',
    example: 'Does that result change what you originally assumed—and why?',
  },
  {
    id: 'notice-detail',
    label: 'Ask Viewers to Notice a Detail',
    shortLabel: 'Spot the Detail',
    description: 'Point attention toward a genuine clue, reaction, or moment in the footage.',
    bestPlacement: 'middle',
    example: 'Did you catch the subtle shift right before the ending? Tell me what you noticed.',
  },
  {
    id: 'personal-experience',
    label: 'Encourage Personal Experiences',
    shortLabel: 'Personal Experience',
    description: 'Invite viewers to share a real moment or takeaway from their own life.',
    bestPlacement: 'ending',
    example: 'Have you ever run into a situation like this yourself?',
  },
  {
    id: 'respectful-debate',
    label: 'Create a Respectful Debate',
    shortLabel: 'Respectful Debate',
    description: 'Frame two plausible interpretations cleanly without anger bait.',
    bestPlacement: 'ending',
    example: 'Was that pure coincidence, or is there a more logical explanation?',
  },
];

export const COMMENT_TECHNIQUE_MAP: Record<CommentTechniqueId, CommentTechniqueMeta> =
  Object.fromEntries(COMMENT_TECHNIQUES.map((t) => [t.id, t])) as Record<
    CommentTechniqueId,
    CommentTechniqueMeta
  >;

const VALID_TECHNIQUES = new Set<CommentTechniqueId>(COMMENT_TECHNIQUES.map((t) => t.id));
const VALID_PLACEMENTS = new Set<CommentPlacementSlot>(['opening', 'middle', 'ending']);

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'your',
  'you',
  'about',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'how',
  'have',
  'has',
  'had',
  'was',
  'were',
  'are',
  'is',
  'be',
  'been',
  'being',
  'would',
  'could',
  'should',
  'will',
  'just',
  'into',
  'more',
  'most',
  'some',
  'such',
  'than',
  'then',
  'them',
  'they',
  'their',
  'there',
  'here',
  'really',
  'think',
  'actually',
  'video',
  'clip',
  'watch',
  'watching',
  'before',
  'after',
  'tell',
  'share',
  'comment',
  'comments',
  'below',
]);

const GENERIC_BAIT_PATTERNS: RegExp[] = [
  /\blike[, ]+(and\s+)?subscribe\b/i,
  /\bsmash\s+(that|the)\s+like\b/i,
  /\bhit\s+(that|the)\s+(bell|subscribe|like)\b/i,
  /\bcomment\s+below\b/i,
  /\bdrop\s+a\s+comment\b/i,
  /\bleave\s+a\s+comment\b/i,
  /\blet\s+me\s+know\s+what\s+you\s+think\b/i,
  /\bwhat\s+do\s+you\s+think\??\s*$/i,
  /\bthoughts\?\s*$/i,
  /\btag\s+(\d+|a)\s+friend/i,
  /\btype\s+["']?(yes|no|amen|1|fire)["']?\s+if\b/i,
  /\blike\s+if\s+you\s+agree\b/i,
  /\bfollow\s+for\s+part\s*\d+/i,
  /\bdon'?t\s+forget\s+to\s+(like|subscribe|comment)/i,
  /\bcomment\s+["']?\w+["']?\s+for\s+the\s+link\b/i,
];

function tokenizeMeaningful(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^['-]+|['-]+$/g, ''))
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

export function formatMmSs(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function hasEngagementBait(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return GENERIC_BAIT_PATTERNS.some((re) => re.test(trimmed));
}

export function computeQuestionSimilarity(
  candidateText: string,
  historyQuestions: string[]
): { maxSimilarity: number; matchedQuestion: string | null } {
  const candNorm = candidateText.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
  const candTokens = tokenizeMeaningful(candidateText);
  let maxSimilarity = 0;
  let matchedQuestion: string | null = null;

  for (const prev of historyQuestions) {
    const prevClean = prev.trim();
    if (!prevClean) continue;
    const prevNorm = prevClean.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
    if (candNorm && prevNorm && candNorm === prevNorm) {
      return { maxSimilarity: 1, matchedQuestion: prevClean };
    }
    const prevTokens = tokenizeMeaningful(prevClean);
    if (candTokens.size === 0 || prevTokens.size === 0) continue;
    let inter = 0;
    for (const t of candTokens) {
      if (prevTokens.has(t)) inter++;
    }
    const union = candTokens.size + prevTokens.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    if (jaccard > maxSimilarity) {
      maxSimilarity = jaccard;
      matchedQuestion = prevClean;
    }
  }

  return { maxSimilarity, matchedQuestion };
}

export function sanitizeCommentText(
  text: string,
  forbiddenTerms: string[],
  requiredBrandTerms: string[],
  noLinks: boolean
): string {
  let out = String(text ?? '').trim();
  if (noLinks) {
    out = out.replace(/https?:\/\/\S+/gi, '').replace(/\s{2,}/g, ' ').trim();
  }
  if (forbiddenTerms.length > 0 && findForbiddenTermViolations(out, forbiddenTerms).length > 0) {
    out = sanitizeTextAgainstForbiddenTerms(out, forbiddenTerms, requiredBrandTerms);
  }
  return out;
}

export function scoreCommentQuestion(params: {
  text: string;
  technique: CommentTechniqueId;
  contextText: string;
  recentHistory?: string[];
  modelRelevanceHint?: number;
  modelSimplicityHint?: number;
  modelDiscussionHint?: number;
}): { scores: CommentQuestionScore; similarityScore: number; similarityWarning: boolean } {
  const text = params.text.trim();
  const isBait = hasEngagementBait(text);
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  // Relevance: overlap between meaningful question words and video context
  const qTokens = tokenizeMeaningful(text);
  const cTokens = tokenizeMeaningful(params.contextText);
  let overlapCount = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) overlapCount++;
  }
  const overlapRatio = qTokens.size > 0 ? overlapCount / Math.min(qTokens.size, 6) : 0;
  let relevanceDet = Math.round(52 + Math.min(46, overlapRatio * 46));
  if (isBait) relevanceDet = Math.min(relevanceDet, 38);

  // Simplicity: crisp 1-sentence questions (7–22 words) are easiest to reply to
  let simplicityDet = 78;
  if (wordCount >= 7 && wordCount <= 22) simplicityDet = 94;
  else if (wordCount >= 5 && wordCount <= 28) simplicityDet = 84;
  else if (wordCount > 32) simplicityDet = Math.max(40, 82 - (wordCount - 32) * 3);
  else simplicityDet = 62;
  const questionMarks = (text.match(/\?/g) ?? []).length;
  if (questionMarks === 1) simplicityDet = Math.min(100, simplicityDet + 4);
  if (questionMarks >= 3) simplicityDet -= 12;

  // Discussion potential: open opinion, choice, theory, detail, personal story, or debate triggers
  let discussionDet = 64;
  const lower = text.toLowerCase();
  if (/\b(a or b|option a|which one|which side|rather)\b/i.test(lower)) discussionDet += 20;
  if (/\b(why|how do you think|what do you think really|what caused|predict|bet|guess)\b/i.test(lower))
    discussionDet += 18;
  if (/\b(notice|spot|catch|detail|clue|subtle|moment|frame|background)\b/i.test(lower))
    discussionDet += 15;
  if (/\b(ever experienced|happened to you|your own|first time|personally|in your experience)\b/i.test(lower))
    discussionDet += 16;
  if (/\b(coincidence|logical|fair|justified|overrated|underrated|or is there|agree or)\b/i.test(lower))
    discussionDet += 15;
  if (params.technique === 'forced-choice' || params.technique === 'respectful-debate') {
    discussionDet += 6;
  }
  if (/^(do you|is it|are you|did you)\b/i.test(lower) && !/\b(why|or|which|what|tell me)\b/i.test(lower)) {
    discussionDet -= 16; // Bare yes/no invites low-effort replies
  }
  if (isBait) {
    discussionDet = Math.min(discussionDet, 28);
  }
  discussionDet = Math.max(10, Math.min(100, discussionDet));

  const blend = (det: number, hint?: number) => {
    if (typeof hint === 'number' && Number.isFinite(hint)) {
      const clampedHint = Math.max(1, Math.min(100, Math.round(hint)));
      return Math.round(det * 0.6 + clampedHint * 0.4);
    }
    return Math.max(1, Math.min(100, det));
  };

  const relevance = blend(relevanceDet, params.modelRelevanceHint);
  const simplicity = blend(simplicityDet, params.modelSimplicityHint);
  const discussionPotential = isBait
    ? Math.min(30, blend(discussionDet, params.modelDiscussionHint))
    : blend(discussionDet, params.modelDiscussionHint);

  const { maxSimilarity } = computeQuestionSimilarity(text, params.recentHistory ?? []);
  const similarityScore = Math.round(maxSimilarity * 100);
  const similarityWarning = maxSimilarity >= 0.52;
  const repetitionPenalty = similarityWarning ? Math.round((maxSimilarity - 0.45) * 35) : 0;

  let totalScore = Math.round(
    relevance * 0.35 + simplicity * 0.25 + discussionPotential * 0.4 - repetitionPenalty
  );
  if (isBait) totalScore = Math.min(totalScore, 42);
  totalScore = Math.max(1, Math.min(100, totalScore));

  return {
    scores: {
      relevance,
      simplicity,
      discussionPotential,
      totalScore,
      antiBaitPassed: !isBait,
    },
    similarityScore,
    similarityWarning,
  };
}

function selectPlacementPlan(candidates: CommentQuestionCandidate[]): {
  opening: CommentQuestionCandidate;
  middle: CommentQuestionCandidate;
  ending: CommentQuestionCandidate;
} {
  const sorted = [...candidates].sort((a, b) => b.scores.totalScore - a.scores.totalScore);
  const usedIds = new Set<string>();

  const pickFor = (slot: CommentPlacementSlot): CommentQuestionCandidate => {
    const preferred = sorted.find((c) => c.placement === slot && !usedIds.has(c.id));
    if (preferred) {
      usedIds.add(preferred.id);
      return preferred;
    }
    const nextBest = sorted.find((c) => !usedIds.has(c.id));
    if (nextBest) {
      usedIds.add(nextBest.id);
      return { ...nextBest, placement: slot };
    }
    return { ...(sorted[0] ?? candidates[0]), placement: slot };
  };

  return {
    opening: pickFor('opening'),
    middle: pickFor('middle'),
    ending: pickFor('ending'),
  };
}

function normalizeTechnique(raw: unknown): CommentTechniqueId {
  const val = String(raw ?? '').trim().toLowerCase() as CommentTechniqueId;
  if (VALID_TECHNIQUES.has(val)) return val;
  if (val.includes('choice') || val.includes('a or b') || val.includes('option')) return 'forced-choice';
  if (val.includes('predict')) return 'prediction';
  if (val.includes('belief') || val.includes('challenge')) return 'belief-challenge';
  if (val.includes('detail') || val.includes('notice') || val.includes('clue')) return 'notice-detail';
  if (val.includes('personal') || val.includes('experience')) return 'personal-experience';
  if (val.includes('debate') || val.includes('coincidence')) return 'respectful-debate';
  return 'unanswered-question';
}

function normalizePlacement(raw: unknown, tech: CommentTechniqueId): CommentPlacementSlot {
  const val = String(raw ?? '').trim().toLowerCase() as CommentPlacementSlot;
  if (VALID_PLACEMENTS.has(val)) return val;
  if (val.includes('open') || val.includes('start') || val.includes('hook')) return 'opening';
  if (val.includes('mid')) return 'middle';
  if (val.includes('end') || val.includes('outro') || val.includes('close')) return 'ending';
  return COMMENT_TECHNIQUE_MAP[tech].bestPlacement;
}

function extractTopicKeywords(title: string, categoryName?: string): { primary: string; secondary: string } {
  const tokens = Array.from(tokenizeMeaningful(`${title} ${categoryName ?? ''}`));
  const primary = tokens.slice(0, 3).join(' ') || title.split(/\s+/).slice(0, 3).join(' ') || 'this story';
  const secondary = tokens.slice(3, 6).join(' ') || 'that key moment';
  return { primary, secondary };
}

export function buildDeterministicCommentStrategy(params: {
  title: string;
  description: string;
  transcriptText: string;
  durationSec: number;
  categoryName?: string;
  format: 'short' | 'long-form';
  brief?: string;
  recentChannelQuestions?: string[];
}): CommentStrategy {
  const signals = extractDeterministicBriefSignals(params.brief);
  const { primary, secondary } = extractTopicKeywords(params.title, params.categoryName);
  const dur = Math.max(10, Math.round(params.durationSec || (params.format === 'short' ? 45 : 360)));
  const openingTs = '00:02';
  const midTs = formatMmSs(dur * 0.48);
  const lateTs = formatMmSs(dur * 0.72);
  const endTs = formatMmSs(Math.max(4, dur - (params.format === 'short' ? 4 : 20)));
  const recentHistory = params.recentChannelQuestions ?? [];
  const contextText = `${params.title} ${params.description} ${params.categoryName ?? ''} ${params.transcriptText.slice(0, 1800)}`;

  const clean = (s: string) =>
    sanitizeCommentText(s, signals.forbiddenTerms, signals.requiredBrandTerms, signals.noLinksInCaptions);

  const rawCandidates: Array<{
    text: string;
    technique: CommentTechniqueId;
    placement: CommentPlacementSlot;
    momentTimestamp: string;
    momentNote: string;
    rationale: string;
  }> = [
    {
      text: clean(
        `Before seeing how "${primary}" unfolds, what outcome would you bet on right now?`
      ),
      technique: 'prediction',
      placement: 'opening',
      momentTimestamp: openingTs,
      momentNote: 'Hook viewers before the payoff so they watch to confirm their guess.',
      rationale: 'Opening predictions turn passive scrolling into invested curiosity.',
    },
    {
      text: clean(
        `At ${midTs}, what choice makes more sense here: trust ${primary} or rethink ${secondary}? A or B?`
      ),
      technique: 'forced-choice',
      placement: 'middle',
      momentTimestamp: midTs,
      momentNote: 'Midpoint tension where two clear options exist.',
      rationale: 'A clear A/B choice lowers the friction to leave a quick comment.',
    },
    {
      text: clean(
        `Did you catch the subtle turning point around ${lateTs} involving ${primary}? Tell me what stood out to you.`
      ),
      technique: 'notice-detail',
      placement: 'middle',
      momentTimestamp: lateTs,
      momentNote: 'Encourages replays and close observation of the footage.',
      rationale: 'Spot-the-detail prompts increase both comments and watch time.',
    },
    {
      text: clean(
        `After watching the whole story on ${primary}, was the outcome inevitable or pure coincidence?`
      ),
      technique: 'respectful-debate',
      placement: 'ending',
      momentTimestamp: endTs,
      momentNote: 'Specific closing question tied directly to the narrative payoff.',
      rationale: 'Two reasonable interpretations spark thoughtful replies instead of flame wars.',
    },
    {
      text: clean(
        `Have you ever seen a moment like ${primary} play out firsthand—and how would you have handled it?`
      ),
      technique: 'personal-experience',
      placement: 'ending',
      momentTimestamp: endTs,
      momentNote: 'Alternate ending prompt for story-driven or relatable audiences.',
      rationale: 'Personal stories create deeper, longer comment threads.',
    },
  ];

  const candidates: CommentQuestionCandidate[] = rawCandidates.map((c, idx) => {
    const scored = scoreCommentQuestion({
      text: c.text,
      technique: c.technique,
      contextText,
      recentHistory,
    });
    return {
      id: `cq_${idx + 1}_${crypto.randomUUID().slice(0, 5)}`,
      text: c.text,
      technique: c.technique,
      techniqueLabel: COMMENT_TECHNIQUE_MAP[c.technique].shortLabel,
      placement: c.placement,
      momentTimestamp: c.momentTimestamp,
      momentNote: c.momentNote,
      rationale: c.rationale,
      scores: scored.scores,
      similarityScore: scored.similarityScore,
      similarityWarning: scored.similarityWarning,
    };
  });

  const placementPlan = selectPlacementPlan(candidates);
  const pinnedComment = clean(placementPlan.ending.text);
  const debatableMoments: CommentDebatableMoment[] = [
    {
      timestamp: openingTs,
      summary: `Opening setup introducing ${primary} before the reveal.`,
      suggestedTechnique: 'prediction',
    },
    {
      timestamp: midTs,
      summary: `Mid-video decision point weighing ${primary} against ${secondary}.`,
      suggestedTechnique: 'forced-choice',
    },
    {
      timestamp: endTs,
      summary: `Final takeaway where viewers can interpret what really mattered.`,
      suggestedTechnique: 'respectful-debate',
    },
  ];

  const platformPrompts: CommentPlatformPrompts = {
    tiktok: clean(placementPlan.middle.text),
    youtube: clean(placementPlan.ending.text),
    instagram: clean(placementPlan.opening.text),
    x: clean(placementPlan.ending.text),
    facebook: clean(placementPlan.middle.text),
  };

  return {
    generatedAt: new Date().toISOString(),
    usedAi: false,
    topicAngle: clean(`Audience discussion framed around ${primary} without clickbait or empty asks.`),
    antiBaitChecked: candidates.every((c) => c.scores.antiBaitPassed),
    debatableMoments,
    candidates,
    placementPlan,
    pinnedComment,
    platformPrompts,
    avoidedRepetitionCount: recentHistory.length,
  };
}

export async function generateCommentStrategy(params: {
  title: string;
  description: string;
  transcriptText: string;
  durationSec: number;
  categoryName?: string;
  format: 'short' | 'long-form';
  brief?: string;
  recentChannelQuestions?: string[];
  useAi?: boolean;
}): Promise<CommentStrategy> {
  const recentHistory = (params.recentChannelQuestions ?? [])
    .map((q) => q.trim())
    .filter(Boolean)
    .slice(0, 40);

  if (params.useAi === false) {
    return buildDeterministicCommentStrategy({
      ...params,
      recentChannelQuestions: recentHistory,
    });
  }

  const signals = extractDeterministicBriefSignals(params.brief);
  const ai = getGeminiClient();
  const durationSec = Math.max(5, Math.round(params.durationSec || (params.format === 'short' ? 45 : 300)));
  const transcriptSnippet = params.transcriptText.trim().slice(0, 5500);
  const briefSnippet = (params.brief ?? '').trim().slice(0, 2200);

  const briefGuardrails: string[] = [];
  if (signals.forbiddenTerms.length > 0) {
    briefGuardrails.push(
      `FORBIDDEN TERMS (never use anywhere): ${signals.forbiddenTerms.join(', ')}.`
    );
  }
  if (signals.requiredBrandTerms.length > 0) {
    briefGuardrails.push(
      `Use accurate brand/product terminology where natural: ${signals.requiredBrandTerms.join(', ')}.`
    );
  }
  if (signals.captionLanguageOverride) {
    briefGuardrails.push(`Write ALL questions and prompts strictly in: ${signals.captionLanguageOverride}.`);
  }
  if (signals.noLinksInCaptions) {
    briefGuardrails.push('Never include URLs or links in any prompt or pinned comment.');
  }
  if (signals.noExaggeratedHooks) {
    briefGuardrails.push('Avoid exaggerated hype, rage bait, speculation, or false claims.');
  }

  const historyBlock =
    recentHistory.length > 0
      ? `RECENT CHANNEL QUESTIONS (DO NOT REPEAT OR PARAPHRASE THESE — write fresh angles and different sentence stems):\n${recentHistory
          .slice(0, 25)
          .map((q, i) => `${i + 1}. ${q}`)
          .join('\n')}`
      : 'RECENT CHANNEL QUESTIONS: None yet.';

  const systemInstruction = [
    'You are the Comment Engagement Engine inside a professional video production studio.',
    'Goal: Make viewers feel "I have an opinion about this. I want to share it."',
    'Never write empty engagement bait ("Like, subscribe and comment below!", "Comment below!", "Thoughts?", "Drop a comment", "Tag 3 friends").',
    'Never invent facts or evidence not present in the transcript/context. Never manufacture toxic controversy, rage bait, or misleading claims.',
    'Use the 7 discussion techniques accurately:',
    ...COMMENT_TECHNIQUES.map((t) => `- "${t.id}": ${t.description} (e.g., "${t.example}")`),
    'Comment placement discipline: exactly ONE sharp question per position — opening (prediction/intriguing question), middle (dilemma/A-or-B/detail clue), ending (one specific question about the story).',
    'Every question should be concise (ideally 7–22 words), natural, easy to answer in seconds, and strictly grounded in the video content.',
    briefGuardrails.length > 0 ? `\nCAMPAIGN BRIEF RULES:\n${briefGuardrails.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = `Design a complete Comment Strategy for this ${params.format === 'short' ? 'short-form vertical clip' : 'long-form YouTube video'}.

VIDEO TITLE: ${params.title}
CATEGORY / GENRE: ${params.categoryName || 'General'}
DURATION: ${durationSec} seconds (${formatMmSs(durationSec)})
DESCRIPTION / CONTEXT: ${params.description || '(none)'}

TRANSCRIPT / NARRATION EXCERPT:
${transcriptSnippet || '(No transcript text provided — base questions tightly on title, description, and category.)'}

${briefSnippet ? `CAMPAIGN BRIEF EXCERPT:\n${briefSnippet}\n` : ''}
${historyBlock}

Return:
1. topicAngle: 1 crisp sentence explaining the core opinion/curiosity angle of this video.
2. debatableMoments: 3 specific timestamps (MM:SS within 00:00–${formatMmSs(durationSec)}) with what happens and which technique fits best.
3. candidates: exactly 5 distinct, high-quality audience questions using varied techniques from the 7 listed IDs. Distribute preferred placement across "opening", "middle", and "ending" so at least one strong question fits each slot. Score each question 1–100 for relevance, simplicity, and discussionPotential.
4. pinnedComment: 1 deliberately written pinned comment tailored to this video's genre/story (invites genuine theories, A/B picks, or personal perspectives—zero generic bait).
5. platformPrompts:
   - tiktok: punchy, fast-to-answer prompt (works with scrollers; A/B or quick detail)
   - youtube: thoughtful, story-specific prompt inviting longer replies
   - instagram: conversational prompt built for relatable/visual replies
   - x: crisp debate/take prompt
   - facebook: clear, accessible community question`;

  const interaction = await withModelFallback(
    ['gemini-helium', 'gemini-4-hydrogen'],
    (model) =>
      ai.interactions.create({
        model,
        store: false,
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              topicAngle: { type: 'string' },
              debatableMoments: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestamp: { type: 'string' },
                    summary: { type: 'string' },
                    suggestedTechnique: { type: 'string' },
                  },
                  required: ['timestamp', 'summary', 'suggestedTechnique'],
                },
              },
              candidates: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    text: { type: 'string' },
                    technique: { type: 'string' },
                    placement: { type: 'string' },
                    momentTimestamp: { type: 'string' },
                    momentNote: { type: 'string' },
                    rationale: { type: 'string' },
                    relevance: { type: 'integer' },
                    simplicity: { type: 'integer' },
                    discussionPotential: { type: 'integer' },
                  },
                  required: [
                    'text',
                    'technique',
                    'placement',
                    'momentTimestamp',
                    'momentNote',
                    'rationale',
                    'relevance',
                    'simplicity',
                    'discussionPotential',
                  ],
                },
              },
              pinnedComment: { type: 'string' },
              platformPrompts: {
                type: 'object',
                properties: {
                  tiktok: { type: 'string' },
                  youtube: { type: 'string' },
                  instagram: { type: 'string' },
                  x: { type: 'string' },
                  facebook: { type: 'string' },
                },
                required: ['tiktok', 'youtube', 'instagram'],
              },
            },
            required: [
              'topicAngle',
              'debatableMoments',
              'candidates',
              'pinnedComment',
              'platformPrompts',
            ],
          },
        },
      }),
    'comment-engagement-strategy',
    { recoveryRounds: 2, roundDelayMs: 1800 }
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response while generating the comment strategy.');
  }

  const parsed = JSON.parse(rawText) as {
    topicAngle?: string;
    debatableMoments?: Array<{ timestamp?: string; summary?: string; suggestedTechnique?: string }>;
    candidates?: Array<{
      text?: string;
      technique?: string;
      placement?: string;
      momentTimestamp?: string;
      momentNote?: string;
      rationale?: string;
      relevance?: number;
      simplicity?: number;
      discussionPotential?: number;
    }>;
    pinnedComment?: string;
    platformPrompts?: {
      tiktok?: string;
      youtube?: string;
      instagram?: string;
      x?: string;
      facebook?: string;
    };
  };

  const clean = (s: string) =>
    sanitizeCommentText(s, signals.forbiddenTerms, signals.requiredBrandTerms, signals.noLinksInCaptions);

  const contextText = `${params.title} ${params.description} ${params.categoryName ?? ''} ${transcriptSnippet}`;
  const rawList = Array.isArray(parsed.candidates) ? parsed.candidates.filter((c) => c?.text?.trim()) : [];
  if (rawList.length === 0) {
    throw new Error('Gemini did not return valid comment question candidates.');
  }

  const candidates: CommentQuestionCandidate[] = rawList.slice(0, 5).map((item, idx) => {
    const technique = normalizeTechnique(item.technique);
    const placement = normalizePlacement(item.placement, technique);
    const text = clean(String(item.text ?? ''));
    const scored = scoreCommentQuestion({
      text,
      technique,
      contextText,
      recentHistory,
      modelRelevanceHint: item.relevance,
      modelSimplicityHint: item.simplicity,
      modelDiscussionHint: item.discussionPotential,
    });
    return {
      id: `cq_${idx + 1}_${crypto.randomUUID().slice(0, 5)}`,
      text,
      technique,
      techniqueLabel: COMMENT_TECHNIQUE_MAP[technique].shortLabel,
      placement,
      momentTimestamp: item.momentTimestamp?.trim() || formatMmSs((durationSec / 4) * (idx + 0.5)),
      momentNote: clean(item.momentNote?.trim() || 'Key viewer reaction moment.'),
      rationale: clean(item.rationale?.trim() || COMMENT_TECHNIQUE_MAP[technique].description),
      scores: scored.scores,
      similarityScore: scored.similarityScore,
      similarityWarning: scored.similarityWarning,
    };
  });

  // Ensure at least 3 candidates exist for distinct placement slots
  const placementPlan = selectPlacementPlan(candidates);
  const debatableMoments: CommentDebatableMoment[] = (parsed.debatableMoments ?? [])
    .filter((m) => m?.summary?.trim())
    .slice(0, 4)
    .map((m) => ({
      timestamp: m.timestamp?.trim() || '00:00',
      summary: clean(String(m.summary)),
      suggestedTechnique: normalizeTechnique(m.suggestedTechnique),
    }));

  const pinnedComment = clean(parsed.pinnedComment?.trim() || placementPlan.ending.text);
  const platformPrompts: CommentPlatformPrompts = {
    tiktok: clean(parsed.platformPrompts?.tiktok?.trim() || placementPlan.middle.text),
    youtube: clean(parsed.platformPrompts?.youtube?.trim() || placementPlan.ending.text),
    instagram: clean(parsed.platformPrompts?.instagram?.trim() || placementPlan.opening.text),
    x: parsed.platformPrompts?.x?.trim() ? clean(parsed.platformPrompts.x) : clean(placementPlan.ending.text),
    facebook: parsed.platformPrompts?.facebook?.trim()
      ? clean(parsed.platformPrompts.facebook)
      : clean(placementPlan.middle.text),
  };

  return {
    generatedAt: new Date().toISOString(),
    usedAi: true,
    topicAngle: clean(parsed.topicAngle?.trim() || `Discussion built around ${params.title}.`),
    antiBaitChecked: candidates.every((c) => c.scores.antiBaitPassed),
    debatableMoments,
    candidates,
    placementPlan,
    pinnedComment,
    platformPrompts,
    avoidedRepetitionCount: recentHistory.length,
  };
}

export function deriveFutureVideoIdeasDeterministic(
  questions: string[],
  requests: string[]
): FutureVideoIdea[] {
  const combined = [
    ...requests.map((q) => ({ text: q, kind: 'request' as const })),
    ...questions.map((q) => ({ text: q, kind: 'question' as const })),
  ];
  const seen = new Set<string>();
  const ideas: FutureVideoIdea[] = [];

  for (const item of combined) {
    const cleanText = item.text.trim();
    const key = cleanText.toLowerCase();
    if (!cleanText || seen.has(key)) continue;
    seen.add(key);

    const isDeep =
      cleanText.length > 52 || /\b(documentary|breakdown|full guide|chapters|deep|history|why)\b/i.test(cleanText);
    const shortTopic = cleanText.replace(/\?+$/, '').trim();
    ideas.push({
      title: isDeep
        ? `Deep Dive: ${shortTopic}`
        : `Answered: ${shortTopic}`,
      format: isDeep ? 'long-form' : 'shorts',
      sourceQuestion: cleanText,
      hookAngle: isDeep
        ? 'Open on the viewer question, then prove the answer step by step.'
        : 'Read the viewer question in frame 1 and deliver the payoff inside 30 seconds.',
      rationale:
        item.kind === 'request'
          ? 'Directly requested by your audience in recent comments.'
          : 'Recurring viewer confusion/curiosity that turns cleanly into a follow-up video.',
    });
    if (ideas.length >= 4) break;
  }

  return ideas;
}
