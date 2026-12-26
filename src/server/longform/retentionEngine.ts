import crypto from 'node:crypto';
import type {
  LongFormProject,
  LongFormScene,
  LongFormVisualStyle,
  ProjectRetentionSummary,
  ResearchBrief,
  RetentionAnalyticsEntry,
  RetentionLearningInsight,
  RetentionLearningReport,
  RetentionOpenLoop,
  RetentionPlan,
  RetentionStrategyId,
  RetentionTechniqueId,
  RetentionTimelineBeat,
  SceneRetentionScore,
  SceneRetentionScoreBreakdown,
  VideoProjectPlan,
  VisualAssetMethod,
} from '../../types/longForm';
import { RETENTION_STRATEGIES, RETENTION_TECHNIQUES } from '../../types/longForm';
import type { RetentionAnalysisReport } from '../../types/studio';
import { getGeminiClient, withModelFallback } from '../geminiClient';

const RETENTION_MODELS = ['gemini-4-hydrogen', 'gemini-helium'];

const STRATEGY_RULES: Record<
  Exclude<RetentionStrategyId, 'auto'>,
  {
    label: string;
    phaseLabels: [string, string, string, string, string, string, string];
    guidance: string;
    defaultPayoffQuestion: string;
  }
> = {
  mystery: {
    label: 'Mystery & Unexplained',
    phaseLabels: [
      'The Hook',
      'The Mystery',
      'First Discovery',
      'Unexpected Development',
      'Escalation',
      'Major Revelation',
      'Payoff',
    ],
    guidance:
      'Lead with an unexplained detail, plant conflicting evidence early, delay the strongest clue until the final quarter, and invite grounded theories at the end.',
    defaultPayoffQuestion: 'Which explanation fits the evidence better to you—and what detail stood out most?',
  },
  science: {
    label: 'Science & Space',
    phaseLabels: [
      'The Surprising Question',
      'Why It Matters',
      'Thought Experiment',
      'First Evidence',
      'Escalating Scale',
      'The Breakthrough',
      'What Comes Next',
    ],
    guidance:
      'Open with a counterintuitive question, ground it in a vivid mental model, escalate scale or complexity each chapter, and show evidence visually with charts and diagrams.',
    defaultPayoffQuestion: 'Does this discovery change how you picture this phenomenon—and what should we explore next?',
  },
  history: {
    label: 'History',
    phaseLabels: [
      'The Pivotal Moment',
      'Historical Stakes',
      'The Forgotten Detail',
      'Conflict & Friction',
      'Turning Point',
      'Unexpected Consequence',
      'Legacy & Payoff',
    ],
    guidance:
      'Anchor in a real human decision, reveal an overlooked detail that shifted outcomes, trace cause and consequence chronologically, and tie the lesson back to today.',
    defaultPayoffQuestion: 'If you had been in that moment, which decision would have changed history more?',
  },
  psychology: {
    label: 'Psychology',
    phaseLabels: [
      'The Relatable Hook',
      'The Everyday Dilemma',
      'What Most People Miss',
      'The Hidden Mechanism',
      'Real-World Example',
      'The Reframe',
      'Practical Takeaway',
    ],
    guidance:
      'Mirror a situation viewers recognize immediately, challenge a common assumption gently, explain the psychological mechanism with relatable dilemmas, and end with one practical insight.',
    defaultPayoffQuestion: 'Have you noticed this pattern in your own daily life—and how did you handle it?',
  },
  gaming: {
    label: 'Gaming Stories',
    phaseLabels: [
      'The Clutch Hook',
      'Rivalry & Stakes',
      'Early Momentum',
      'The Twist / Counterplay',
      'Escalation',
      'The Climax',
      'Aftermath & Takeaway',
    ],
    guidance:
      'Start right at the highest-stakes decision, introduce rivals and win conditions fast, highlight turning points cleanly, and land on the decisive climax.',
    defaultPayoffQuestion: 'Was that the smartest play in the moment, or did you see a better option?',
  },
  documentary: {
    label: 'Documentary',
    phaseLabels: [
      'The Hook',
      'The Premise & Stakes',
      'First Discovery',
      'Unexpected Development',
      'Escalation',
      'Major Revelation',
      'Payoff',
    ],
    guidance:
      'Build human curiosity in the first 5 seconds, layer facts progressively so each chapter earns the next, refresh attention with purposeful visual shifts, and deliver a satisfying synthesis.',
    defaultPayoffQuestion: 'After seeing all the evidence, what part of this story surprised you the most?',
  },
  educational: {
    label: 'Educational & Explainer',
    phaseLabels: [
      'The Hook & Promise',
      'The Core Problem',
      'Foundation Insight',
      'The Twist / Common Trap',
      'Deep Breakdown',
      'Aha Synthesis',
      'Actionable Payoff',
    ],
    guidance:
      'State the payoff clearly upfront, strip redundant jargon, reward curiosity with bite-sized aha moments, and pair complex concepts with charts, timelines, or visual proof.',
    defaultPayoffQuestion: 'Which part cleared things up the most—and what question should the next deep dive answer?',
  },
  'ugc-story': {
    label: 'Creator / UGC Story',
    phaseLabels: [
      '0–5s Hook',
      'Setup & Goal',
      'First Hands-On Test',
      'Unexpected Reaction',
      'Real Test / Escalation',
      'Key Discovery',
      'Honest Takeaway',
    ],
    guidance:
      'Keep the opening direct and personal, show real interaction early, cut dead air between beats, and close on an authentic verdict plus a specific viewer prompt.',
    defaultPayoffQuestion: 'Would you try this yourself or stick with what you already use?',
  },
};

export function formatTimeLabel(sec: number): string {
  const clamped = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function resolveRetentionStrategy(
  requested: RetentionStrategyId | undefined,
  prompt: string,
  visualStyle: LongFormVisualStyle
): Exclude<RetentionStrategyId, 'auto'> {
  if (requested && requested !== 'auto' && requested in STRATEGY_RULES) {
    return requested;
  }
  const lower = prompt.toLowerCase();
  if (/(disappear|mystery|unexplained|cold case|missing|conspiracy|enigma|secret of)/i.test(lower)) {
    return 'mystery';
  }
  if (/(space|planet|quantum|physics|science|galaxy|biology|subsea|fiber|engine|algorithm|tech)/i.test(lower)) {
    return 'science';
  }
  if (/(history|empire|ancient|war|century|carthage|قرطاج|تاريخ|histoire|rome|revolution)/i.test(lower)) {
    return 'history';
  }
  if (/(psychology|brain|habit|mindset|behavior|emotion|dilemma|anxiety|attention|decision)/i.test(lower)) {
    return 'psychology';
  }
  if (/(game|gaming|esports|match|fighter|tournament|boss|speedrun|rival|play)/i.test(lower)) {
    return 'gaming';
  }
  if (/(review|unbox|try|tested|eyewear|ugc|vlog|hands-on|first impression)/i.test(lower)) {
    return 'ugc-story';
  }
  if (visualStyle === 'educational' || visualStyle === 'motion-graphics') return 'educational';
  if (visualStyle === 'historical') return 'history';
  return 'documentary';
}

export function buildRetentionTimelineBeats(
  totalDurationSec: number,
  strategyId: Exclude<RetentionStrategyId, 'auto'>,
  phasePurposes?: string[]
): RetentionTimelineBeat[] {
  const dur = Math.max(60, Math.round(totalDurationSec || 480));
  const hookEnd = Math.min(8, Math.max(5, Math.round(dur * 0.012)));
  // Matches the 8-min reference cadence: 0:00–0:05, 0:05–1:00, 1:00–2:30, 2:30–4:00, 4:00–6:00, 6:00–7:30, 7:30–8:00
  const cuts = [
    0,
    hookEnd,
    Math.round(dur * 0.125),
    Math.round(dur * 0.3125),
    Math.round(dur * 0.5),
    Math.round(dur * 0.75),
    Math.round(dur * 0.9375),
    dur,
  ];
  const labels = STRATEGY_RULES[strategyId].phaseLabels;
  const defaultPurposes = [
    'Open on the most intriguing detail or question to spark instant curiosity.',
    'Establish the premise, people involved, and why the outcome matters.',
    'Present the first concrete discovery or clue and open a fresh question.',
    'Introduce conflicting evidence, a surprising wrinkle, or unexpected turn.',
    'Deepen the stakes by comparing the strongest explanations and contradictions.',
    'Deliver the core revelation backed by the strongest visual evidence.',
    'Resolve the main loop with a grounded conclusion and a specific discussion question.',
  ];
  const phaseTechniques: RetentionTechniqueId[][] = [
    ['strong-hooks', 'curiosity-gap'],
    ['open-loops', 'emotional-connection'],
    ['micro-reveals', 'information-gaps', 'visual-storytelling'],
    ['pattern-interrupts', 'story-escalation'],
    ['story-escalation', 'strategic-pacing', 'seamless-transitions'],
    ['payoff', 'micro-reveals', 'visual-storytelling'],
    ['payoff', 'emotional-connection'],
  ];
  const interruptNotes = [
    'Immediate visual contrast & crisp opening headline within 2s.',
    'Shift framing from hook plate to establishing context visual.',
    'Introduce evidence card, timeline, or diagram to prove the first clue.',
    'Audio mood shift or narrative pivot signaling a new contradiction.',
    'Rhythm change pairing key metric/chart with concise narration.',
    'Clean visual reveal frame with uncluttered focus and breath before payoff.',
    'Calm synthesis frame inviting viewers into a specific story question.',
  ];

  return labels.map((phase, idx) => ({
    phase,
    startSec: cuts[idx],
    endSec: Math.max(cuts[idx] + 1, cuts[idx + 1]),
    timeRangeLabel: `${formatTimeLabel(cuts[idx])}–${formatTimeLabel(Math.max(cuts[idx] + 1, cuts[idx + 1]))}`,
    purpose: phasePurposes?.[idx]?.trim() || defaultPurposes[idx],
    techniques: phaseTechniques[idx],
    patternInterruptNote: interruptNotes[idx],
  }));
}

export function analyzeRetentionLearnings(
  entries: RetentionAnalyticsEntry[],
  growthHubRetention?: RetentionAnalysisReport | null
): RetentionLearningReport {
  const insights: RetentionLearningInsight[] = [];
  const directives: string[] = [];

  const avgOf = (vals: number[]) =>
    vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;

  const avgPercentageViewedAll = avgOf(entries.map((e) => e.avgPercentageViewed));
  const avgIntroDropPct = avgOf(entries.map((e) => e.firstSecondsDropOffPct));

  const formatGroups = new Map<RetentionAnalyticsEntry['format'], RetentionAnalyticsEntry[]>();
  for (const e of entries) {
    const arr = formatGroups.get(e.format) ?? [];
    arr.push(e);
    formatGroups.set(e.format, arr);
  }
  const formatComparison = Array.from(formatGroups.entries()).map(([format, list]) => ({
    format,
    count: list.length,
    avgPercentageViewed: avgOf(list.map((x) => x.avgPercentageViewed)) ?? 0,
    avgIntroDropPct: avgOf(list.map((x) => x.firstSecondsDropOffPct)) ?? 0,
  }));

  // Growth Hub imported retention curve learning
  if (growthHubRetention) {
    if (growthHubRetention.openingLeakPct >= 18) {
      insights.push({
        id: 'gh_intro_leak',
        pattern: 'Early introduction drop-off detected on real retention curve',
        actionableRule:
          'Tighten the 0–5s hook: cut preamble, start on the highest-curiosity detail, and defer background setup until after the first loop opens.',
        sourceEvidence: `Growth Hub curve (${growthHubRetention.sourceLabel}): ${growthHubRetention.openingLeakPct}% opening leak, ${growthHubRetention.hook30sRetentionPct}% hold at 30s.`,
        priority: 'high',
      });
      directives.push(
        `Real analytics show ${growthHubRetention.openingLeakPct}% opening leak: lead directly with the most compelling detail in sentence 1 and trim introductory context.`
      );
    }
    if (growthHubRetention.dropOffs.length >= 2) {
      insights.push({
        id: 'gh_mid_drops',
        pattern: 'Mid-video drop-offs during sustained sections',
        actionableRule:
          'Break explanations longer than 30–40s with visual evidence (charts, timelines, quotes) and mini-revelations.',
        sourceEvidence: `Growth Hub curve flagged ${growthHubRetention.dropOffs.length} sharp drop-off window(s).`,
        priority: 'high',
      });
      directives.push(
        'Break long explanation blocks every ~30s with a visual change (chart, timeline, or quote slide) and a micro-reveal.'
      );
    }
    if (growthHubRetention.replayPeaks.length > 0) {
      insights.push({
        id: 'gh_replays',
        pattern: 'Viewer rewatch spike identified',
        actionableRule:
          'Replicate the visual density, concrete clue, or concise payoff framing around your rewatched peak moments.',
        sourceEvidence: `${growthHubRetention.replayPeaks.length} replay peak(s) observed around ${growthHubRetention.replayPeaks
          .slice(0, 2)
          .map((p) => formatTimeLabel(p.timeSec))
          .join(', ')}.`,
        priority: 'medium',
      });
      directives.push('Mirror high-clarity visual clues and crisp reveals that previously earned viewer rewatches.');
    }
  }

  // Recorded post-publish video analytics learning
  if (avgIntroDropPct !== null && avgIntroDropPct >= 28) {
    insights.push({
      id: 'rec_intro',
      pattern: 'High first-seconds drop-off across published videos',
      actionableRule:
        'Open immediately on tension or a specific question within 0–5 seconds instead of slow throat-clearing intros.',
      sourceEvidence: `Average intro drop-off: ${avgIntroDropPct}% across ${entries.length} logged video(s).`,
      priority: 'high',
    });
    directives.push(`Keep opening hook punchy (real average intro drop is ${avgIntroDropPct}%).`);
  }

  const explanationDips = entries.filter((e) => e.explanationDropNote?.trim());
  if (explanationDips.length > 0) {
    insights.push({
      id: 'rec_explainer',
      pattern: 'Viewers leave during long explanations',
      actionableRule:
        'Convert dense verbal explanations into shorter sentences paired with visual storytelling plates and micro-reveals.',
      sourceEvidence: `${explanationDips.length} video(s) noted dips: "${explanationDips[0].explanationDropNote}"`,
      priority: 'high',
    });
    directives.push(
      `Improve pacing during explanations (observed dip: "${explanationDips[0].explanationDropNote?.slice(0, 80)}").`
    );
  }

  const rewatches = entries.filter((e) => e.rewatchMoment?.trim());
  if (rewatches.length > 0) {
    insights.push({
      id: 'rec_rewatch',
      pattern: 'Specific moments drove rewatches',
      actionableRule: 'Identify and echo the visual proof or reveal pacing that rewarded replays.',
      sourceEvidence: `Rewatch highlight: "${rewatches[0].rewatchMoment}" (${rewatches[0].videoTitle})`,
      priority: 'medium',
    });
    directives.push(
      `Replicate elements that drove rewatches: "${rewatches[0].rewatchMoment?.slice(0, 80)}".`
    );
  }

  const shortsStats = formatComparison.find((f) => f.format === 'shorts');
  const longStats = formatComparison.find((f) => f.format === 'long-form');
  if (shortsStats && longStats && shortsStats.avgPercentageViewed >= longStats.avgPercentageViewed + 15) {
    insights.push({
      id: 'rec_format_gap',
      pattern: 'Shorts retain stronger than long-form videos',
      actionableRule:
        'Tighten the bridge between the teaser/hook promise and the first documentary chapter so viewers feel immediate momentum.',
      sourceEvidence: `Shorts avg ${shortsStats.avgPercentageViewed}% viewed vs Long-Form avg ${longStats.avgPercentageViewed}% viewed.`,
      priority: 'high',
    });
    directives.push(
      `Long-form trails Shorts (${longStats.avgPercentageViewed}% vs ${shortsStats.avgPercentageViewed}%): strengthen the bridge from hook to Chapter 1.`
    );
  }

  if (insights.length === 0) {
    insights.push({
      id: 'baseline_rule',
      pattern: 'No real channel retention analytics logged yet',
      actionableRule:
        'Log real post-publish metrics (AVD, APV, intro drop-off, rewatches) or analyze a YouTube retention CSV in Growth Hub so future plans learn from your actual audience.',
      sourceEvidence: 'Using conservative story-first retention defaults until real data is recorded.',
      priority: 'medium',
    });
  }

  return {
    updatedAt: new Date().toISOString(),
    entryCount: entries.length,
    hasGrowthHubCurve: Boolean(growthHubRetention),
    avgPercentageViewedAll,
    avgIntroDropPct,
    formatComparison,
    insights,
    promptDirectives: Array.from(new Set(directives)).slice(0, 6),
    entries: [...entries].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, 20),
  };
}

export function buildDeterministicRetentionPlan(params: {
  project: LongFormProject;
  plan?: VideoProjectPlan | null;
  learningReport?: RetentionLearningReport | null;
}): RetentionPlan {
  const strategyId = resolveRetentionStrategy(
    params.project.retentionStrategy,
    `${params.project.title} ${params.project.prompt}`,
    params.plan?.resolvedVisualStyle ?? params.project.visualStyle
  );
  const meta = STRATEGY_RULES[strategyId];
  const durSec = Math.max(60, Math.round((params.plan?.targetDurationMinutes ?? params.project.targetDurationMinutes) * 60));
  const timelineBeats = buildRetentionTimelineBeats(durSec, strategyId);
  const subject = params.plan?.subject || params.project.title;
  const format: RetentionPlan['format'] =
    strategyId === 'gaming'
      ? 'gaming'
      : strategyId === 'ugc-story'
      ? 'ugc'
      : durSec <= 90
      ? 'shorts'
      : 'long-form';

  const openLoops: RetentionOpenLoop[] = [
    {
      id: 'loop_main',
      question: `What really explains the turning point behind ${subject}?`,
      openedAtLabel: '00:05',
      resolvedAtLabel: formatTimeLabel(durSec * 0.88),
      payoffSummary: `Resolve the central question with concrete evidence before closing.`,
    },
    {
      id: 'loop_mid',
      question: `Which overlooked clue changed everything midway through the story?`,
      openedAtLabel: formatTimeLabel(durSec * 0.25),
      resolvedAtLabel: formatTimeLabel(durSec * 0.68),
      payoffSummary: 'Connect earlier evidence to the unexpected consequence.',
    },
  ];

  return {
    generatedAt: new Date().toISOString(),
    usedAi: false,
    strategyId,
    strategyLabel: meta.label,
    format,
    openingHook0to5s: `Open directly on the most surprising verified fact or unresolved question about ${subject}—no generic greeting.`,
    coreCuriosityQuestion: `Why did ${subject} unfold the way it did when most assumptions pointed elsewhere?`,
    stakesStatement: `Show why the outcome of ${subject} still matters right now to the viewer.`,
    climaxAndPayoff: `Bring every clue together into one clear, grounded answer before the final synthesis.`,
    finalEngagementQuestion: meta.defaultPayoffQuestion,
    editorialGuardrailNote:
      'Techniques must serve the story. No random SFX, artificial suspense, or constant cuts just to manipulate attention.',
    timelineBeats,
    openLoops,
    miniRevelations: [
      { timestampLabel: formatTimeLabel(durSec * 0.18), discovery: 'First concrete piece of evidence that reframes the setup.' },
      { timestampLabel: formatTimeLabel(durSec * 0.45), discovery: 'Unexpected wrinkle or contradiction that deepens curiosity.' },
      { timestampLabel: formatTimeLabel(durSec * 0.72), discovery: 'Key turning point connecting earlier clues to the final reveal.' },
    ],
    patternInterruptSchedule: [
      { timestampLabel: formatTimeLabel(durSec * 0.15), shiftType: 'visual', action: 'Introduce timeline or diagram card to anchor chronology.' },
      { timestampLabel: formatTimeLabel(durSec * 0.42), shiftType: 'narrative', action: 'Pivot from background to conflicting evidence or counter-argument.' },
      { timestampLabel: formatTimeLabel(durSec * 0.7), shiftType: 'audio', action: 'Subtle pacing pause before the major revelation.' },
    ],
    techniqueChecklist: RETENTION_TECHNIQUES.map((t) => ({
      id: t.id,
      label: t.label,
      planNote: t.application,
      active: true,
    })),
    appliedLearnings: params.learningReport?.promptDirectives ?? [],
  };
}

export async function generateRetentionPlan(params: {
  project: LongFormProject;
  plan?: VideoProjectPlan | null;
  research?: ResearchBrief | null;
  learningReport?: RetentionLearningReport | null;
  useAi?: boolean;
}): Promise<RetentionPlan> {
  const strategyId = resolveRetentionStrategy(
    params.project.retentionStrategy,
    `${params.project.title} ${params.project.prompt}`,
    params.plan?.resolvedVisualStyle ?? params.project.visualStyle
  );
  const meta = STRATEGY_RULES[strategyId];
  const durSec = Math.max(60, Math.round((params.plan?.targetDurationMinutes ?? params.project.targetDurationMinutes) * 60));
  const format: RetentionPlan['format'] =
    strategyId === 'gaming'
      ? 'gaming'
      : strategyId === 'ugc-story'
      ? 'ugc'
      : durSec <= 90
      ? 'shorts'
      : 'long-form';

  if (params.useAi === false) {
    return buildDeterministicRetentionPlan(params);
  }

  const ai = getGeminiClient();
  const learnings = params.learningReport?.promptDirectives ?? [];
  const chapterSummary = params.plan?.chapters
    ? params.plan.chapters
        .map((c, i) => `${i + 1}. ${c.title} (${c.targetMinutes}m) — ${c.goal}`)
        .join('\n')
    : '(Chapters not finalized yet — design the narrative arc cleanly from the prompt.)';

  const systemInstruction = [
    'You are the Audience Retention Engine for a long-form documentary and storytelling studio.',
    'Core Rule: NEVER design a video script or render before locking its Retention Plan.',
    'Objective: Keep viewers genuinely curious until the end through honest, compelling narrative craft.',
    'Strict Editorial Guardrail: Every technique MUST serve the story. Do NOT recommend random sound effects, fake suspense, clickbait lies, or constant manipulative cuts.',
    `Channel Strategy (${meta.label}): ${meta.guidance}`,
    'Integrate the 12 retention techniques purposefully: curiosity-gap, open-loops, strong-hooks, story-escalation, pattern-interrupts, micro-reveals, information-gaps, emotional-connection, visual-storytelling, strategic-pacing, payoff, seamless-transitions.',
    learnings.length > 0
      ? `\nREAL CHANNEL LEARNINGS TO APPLY (from actual published analytics):\n${learnings.map((l) => `- ${l}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = `Build a complete pre-production Retention Plan for this ${format} video.

TITLE: ${params.plan?.workingTitle || params.project.title}
PROMPT: ${params.project.prompt}
LANGUAGE: ${params.project.languageCode}
DURATION: ${formatTimeLabel(durSec)} (${Math.round(durSec / 60)} min)
VISUAL STYLE: ${params.plan?.resolvedVisualStyle ?? params.project.visualStyle}

PLANNED CHAPTERS:
${chapterSummary}

${params.research?.summary ? `RESEARCH CONTEXT:\n${params.research.summary.slice(0, 1200)}\n` : ''}

Return:
1. openingHook0to5s: exact 0–5 second curiosity hook (grounded, crisp, zero preamble).
2. coreCuriosityQuestion: the central question viewers want resolved.
3. stakesStatement: why viewers should care about the people/outcome.
4. climaxAndPayoff: how the promised answer lands cleanly at the climax.
5. finalEngagementQuestion: one specific question tied directly to the actual story (no generic "comment below").
6. phasePurposes: exactly 7 short sentences describing what happens in each of these 7 phases: ${meta.phaseLabels.join(' → ')}.
7. openLoops: 2–3 specific questions opened early and resolved later with timestamp labels inside 00:00–${formatTimeLabel(durSec)}.
8. miniRevelations: 3–4 bite-sized discoveries spread across the video with timestamps.
9. patternInterruptSchedule: 3–4 purposeful shifts (visual, audio, or narrative) that refresh attention naturally.
10. techniqueNotes: brief 1-line plan notes for each of the 12 retention technique IDs.`;

  const interaction = await withModelFallback(
    RETENTION_MODELS,
    (model) =>
      ai.interactions.create({
        model,
        store: false,
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              openingHook0to5s: { type: 'string' },
              coreCuriosityQuestion: { type: 'string' },
              stakesStatement: { type: 'string' },
              climaxAndPayoff: { type: 'string' },
              finalEngagementQuestion: { type: 'string' },
              phasePurposes: { type: 'array', items: { type: 'string' } },
              openLoops: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    question: { type: 'string' },
                    openedAtLabel: { type: 'string' },
                    resolvedAtLabel: { type: 'string' },
                    payoffSummary: { type: 'string' },
                  },
                  required: ['question', 'openedAtLabel', 'resolvedAtLabel', 'payoffSummary'],
                },
              },
              miniRevelations: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestampLabel: { type: 'string' },
                    discovery: { type: 'string' },
                  },
                  required: ['timestampLabel', 'discovery'],
                },
              },
              patternInterruptSchedule: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestampLabel: { type: 'string' },
                    shiftType: { type: 'string' },
                    action: { type: 'string' },
                  },
                  required: ['timestampLabel', 'shiftType', 'action'],
                },
              },
              techniqueNotes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    planNote: { type: 'string' },
                  },
                  required: ['id', 'planNote'],
                },
              },
            },
            required: [
              'openingHook0to5s',
              'coreCuriosityQuestion',
              'stakesStatement',
              'climaxAndPayoff',
              'finalEngagementQuestion',
              'phasePurposes',
              'openLoops',
              'miniRevelations',
              'patternInterruptSchedule',
            ],
          },
        },
      }),
    'longform-retention-plan',
    { recoveryRounds: 2, roundDelayMs: 1800 }
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response while generating the retention plan.');
  }

  const parsed = JSON.parse(rawText) as {
    openingHook0to5s?: string;
    coreCuriosityQuestion?: string;
    stakesStatement?: string;
    climaxAndPayoff?: string;
    finalEngagementQuestion?: string;
    phasePurposes?: string[];
    openLoops?: Array<{ question?: string; openedAtLabel?: string; resolvedAtLabel?: string; payoffSummary?: string }>;
    miniRevelations?: Array<{ timestampLabel?: string; discovery?: string }>;
    patternInterruptSchedule?: Array<{ timestampLabel?: string; shiftType?: string; action?: string }>;
    techniqueNotes?: Array<{ id?: string; planNote?: string }>;
  };

  const timelineBeats = buildRetentionTimelineBeats(durSec, strategyId, parsed.phasePurposes);
  const noteById = new Map<string, string>();
  for (const tn of parsed.techniqueNotes ?? []) {
    if (tn.id && tn.planNote) noteById.set(String(tn.id).trim().toLowerCase(), String(tn.planNote).trim());
  }

  const fallback = buildDeterministicRetentionPlan(params);
  return {
    generatedAt: new Date().toISOString(),
    usedAi: true,
    strategyId,
    strategyLabel: meta.label,
    format,
    openingHook0to5s: parsed.openingHook0to5s?.trim() || fallback.openingHook0to5s,
    coreCuriosityQuestion: parsed.coreCuriosityQuestion?.trim() || fallback.coreCuriosityQuestion,
    stakesStatement: parsed.stakesStatement?.trim() || fallback.stakesStatement,
    climaxAndPayoff: parsed.climaxAndPayoff?.trim() || fallback.climaxAndPayoff,
    finalEngagementQuestion: parsed.finalEngagementQuestion?.trim() || fallback.finalEngagementQuestion,
    editorialGuardrailNote: fallback.editorialGuardrailNote,
    timelineBeats,
    openLoops:
      parsed.openLoops && parsed.openLoops.length > 0
        ? parsed.openLoops.slice(0, 4).map((l, idx) => ({
            id: `loop_${idx + 1}_${crypto.randomUUID().slice(0, 4)}`,
            question: String(l.question ?? '').trim(),
            openedAtLabel: String(l.openedAtLabel ?? '00:10').trim(),
            resolvedAtLabel: String(l.resolvedAtLabel ?? formatTimeLabel(durSec * 0.85)).trim(),
            payoffSummary: String(l.payoffSummary ?? '').trim(),
          }))
        : fallback.openLoops,
    miniRevelations:
      parsed.miniRevelations && parsed.miniRevelations.length > 0
        ? parsed.miniRevelations.slice(0, 5).map((r) => ({
            timestampLabel: String(r.timestampLabel ?? '01:00').trim(),
            discovery: String(r.discovery ?? '').trim(),
          }))
        : fallback.miniRevelations,
    patternInterruptSchedule:
      parsed.patternInterruptSchedule && parsed.patternInterruptSchedule.length > 0
        ? parsed.patternInterruptSchedule.slice(0, 5).map((p) => ({
            timestampLabel: String(p.timestampLabel ?? '01:30').trim(),
            shiftType:
              p.shiftType === 'audio' || p.shiftType === 'narrative' ? p.shiftType : 'visual',
            action: String(p.action ?? '').trim(),
          }))
        : fallback.patternInterruptSchedule,
    techniqueChecklist: RETENTION_TECHNIQUES.map((t) => ({
      id: t.id,
      label: t.label,
      planNote: noteById.get(t.id) || t.application,
      active: true,
    })),
    appliedLearnings: learnings,
  };
}

export function formatRetentionPlanForScriptPrompt(plan: RetentionPlan | null | undefined, chapterIndex: number, totalChapters: number): string {
  if (!plan) return '';
  const isFirst = chapterIndex === 0;
  const isLast = chapterIndex === totalChapters - 1;
  const loopsList = plan.openLoops
    .map((l) => `- [${l.openedAtLabel} → ${l.resolvedAtLabel}] ${l.question}`)
    .join('\n');
  const lines = [
    `RETENTION PLAN (${plan.strategyLabel}) — FOLLOW STRICTLY:`,
    `- Core Curiosity Question: ${plan.coreCuriosityQuestion}`,
    `- Stakes: ${plan.stakesStatement}`,
    isFirst
      ? `- OPENING HOOK (0–5s MANDATORY): Start immediately with: ${plan.openingHook0to5s}`
      : `- Keep building progression toward: ${plan.climaxAndPayoff}`,
    isLast
      ? `- PAYOFF & ENDING: Resolve the open loops cleanly (${plan.climaxAndPayoff}) and close with a thought aligned to: ${plan.finalEngagementQuestion}`
      : `- End with a seamless curiosity bridge leading naturally into the next chapter.`,
    loopsList ? `Open Loops:\n${loopsList}` : '',
    plan.appliedLearnings.length > 0
      ? `Learned from real channel data:\n${plan.appliedLearnings.map((l) => `- ${l}`).join('\n')}`
      : '',
    'Guardrail: Never add artificial suspense, clickbait lies, or filler just to stretch duration.',
  ];
  return lines.filter(Boolean).join('\n');
}

function clamp100(n: number): number {
  return Math.max(1, Math.min(100, Math.round(n)));
}

export function scoreSingleSceneRetention(params: {
  scene: LongFormScene;
  index: number;
  totalScenes: number;
  prevVisualMethod?: VisualAssetMethod | null;
  nextScene?: LongFormScene | null;
  retentionPlan?: RetentionPlan | null;
}): SceneRetentionScore {
  const { scene, index, totalScenes, prevVisualMethod, nextScene } = params;
  const text = scene.narrationText.trim();
  const lower = text.toLowerCase();
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const isOpening = index === 0;
  const isClosing = index === totalScenes - 1;

  // 1. Curiosity (20%)
  let curiosity = 62;
  if (/\?/.test(text)) curiosity += 14;
  if (/\b(but|yet|however|suddenly|mystery|secret|hidden|nobody|actually|turns out|why|what if|clue|revealed|discovered|unexpected)\b/i.test(lower)) {
    curiosity += 14;
  }
  if (isOpening && !/\b(welcome|hello|hey guys|today we|in this video)\b/i.test(lower)) curiosity += 10;
  if (isOpening && /\b(welcome back|hey guys|today we are going to|in this video i will)\b/i.test(lower)) curiosity -= 22;
  curiosity = clamp100(curiosity);

  // 2. Narrative progression (20%)
  let narrativeProgression = 66;
  if (/\b(then|next|later|soon|because|therefore|which led|meanwhile|finally|before long|by \d{4}|as a result|consequently)\b/i.test(lower)) {
    narrativeProgression += 16;
  }
  if (scene.headline && scene.headline.trim().split(/\s+/).length >= 3) narrativeProgression += 6;
  if (wordCount < 14) narrativeProgression -= 12;
  if (wordCount > 75) narrativeProgression -= 10;
  narrativeProgression = clamp100(narrativeProgression);

  // 3. Emotional impact (15%)
  let emotionalImpact = 60;
  if (/\b(fear|hope|loss|dream|risk|danger|shock|quiet|alone|struggle|family|human|life|never|forever|betray|triumph|wonder|heart|trust)\b/i.test(lower)) {
    emotionalImpact += 22;
  }
  if (/\b(you|your|we|imagine)\b/i.test(lower)) emotionalImpact += 10;
  emotionalImpact = clamp100(emotionalImpact);

  // 4. Information value (15%)
  let informationValue = 64;
  if (/\d/.test(text)) informationValue += 14; // specific numbers/dates/quantities
  if (scene.visualMethod === 'chart-diagram' || scene.visualMethod === 'timeline-card') informationValue += 12;
  if (scene.visualMethod === 'quote-slide') informationValue += 8;
  if (wordCount >= 22 && wordCount <= 58) informationValue += 8;
  informationValue = clamp100(informationValue);

  // 5. Visual interest (10%)
  let visualInterest = 68;
  if (scene.userAssetId) visualInterest += 20;
  else if (scene.visualMethod === 'comfyui-image') visualInterest += 16;
  else if (scene.visualMethod !== 'editorial-graphic') visualInterest += 14;
  if (prevVisualMethod && prevVisualMethod !== scene.visualMethod) visualInterest += 10;
  if (prevVisualMethod && prevVisualMethod === scene.visualMethod && scene.visualMethod === 'editorial-graphic') {
    visualInterest -= 14; // consecutive plain text slides risk visual fatigue
  }
  if (scene.cameraMotion !== 'static') visualInterest += 4;
  visualInterest = clamp100(visualInterest);

  // 6. Pacing (10%)
  let pacing = 86;
  if (wordCount >= 24 && wordCount <= 52) pacing = 94;
  else if (wordCount > 62) pacing = Math.max(40, 88 - (wordCount - 62) * 2);
  else if (wordCount < 16) pacing = 66;
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 2);
  const avgSentenceWords = sentences.length > 0 ? wordCount / sentences.length : wordCount;
  if (avgSentenceWords > 26) pacing -= 14;
  pacing = clamp100(pacing);

  // 7. Connection to next scene (10%)
  let connectionToNext = isClosing ? 84 : 68;
  if (!isClosing) {
    const ending = text.slice(-110).toLowerCase();
    if (/\b(\?|but|yet|until|next|what happened|everything changed|only one|still|soon)\b/i.test(ending)) {
      connectionToNext += 18;
    }
    if (scene.transition !== 'cut') connectionToNext += 6;
    if (nextScene?.narrationText) {
      const aTokens = new Set(lower.split(/\W+/).filter((w) => w.length >= 4));
      const bTokens = nextScene.narrationText.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
      if (bTokens.some((w) => aTokens.has(w))) connectionToNext += 6;
    }
  }
  connectionToNext = clamp100(connectionToNext);

  const breakdown: SceneRetentionScoreBreakdown = {
    curiosity,
    narrativeProgression,
    emotionalImpact,
    informationValue,
    visualInterest,
    pacing,
    connectionToNext,
  };

  // Weighted total (20 / 20 / 15 / 15 / 10 / 10 / 10 = 100%)
  const overallScore = clamp100(
    curiosity * 0.2 +
      narrativeProgression * 0.2 +
      emotionalImpact * 0.15 +
      informationValue * 0.15 +
      visualInterest * 0.1 +
      pacing * 0.1 +
      connectionToNext * 0.1
  );

  const grade: SceneRetentionScore['grade'] =
    overallScore >= 84 ? 'A' : overallScore >= 72 ? 'B' : overallScore >= 58 ? 'C' : 'D';

  const strengths: string[] = [];
  const issues: string[] = [];
  const suggestions: string[] = [];

  if (curiosity >= 80) strengths.push('Strong curiosity trigger');
  else if (curiosity < 66) {
    issues.push('Low curiosity tension');
    suggestions.push('Rewrite the narration to open a question or hint at why the next detail matters.');
  }

  if (narrativeProgression >= 80) strengths.push('Advances the story cleanly');
  else if (narrativeProgression < 66) {
    issues.push('Flat story progression');
    suggestions.push('Trim redundant context and clarify how this scene moves toward the reveal.');
  }

  if (emotionalImpact >= 78) strengths.push('Clear human/emotional resonance');
  if (informationValue >= 78) strengths.push('Concrete evidence or high info density');
  else if (informationValue < 64) {
    suggestions.push('Anchor the line in a concrete fact, date, example, or comparison without removing context.');
  }

  if (visualInterest < 65) {
    issues.push('Repetitive visual plate');
    suggestions.push('Switch visual method (chart-diagram, timeline-card, or quote-slide) to refresh attention.');
  }

  if (pacing < 70) {
    issues.push(wordCount > 60 ? 'Scene runs slightly long' : 'Long sentence pacing');
    suggestions.push('Shorten sentences and split into tighter visual beats.');
  }

  if (!isClosing && connectionToNext < 70) {
    issues.push('Soft bridge to next scene');
    suggestions.push('End with a forward-looking transition linking directly into the next scene.');
  }

  return {
    sceneId: scene.id,
    overallScore,
    grade,
    breakdown,
    strengths: strengths.slice(0, 3),
    issues: issues.slice(0, 3),
    suggestions: suggestions.slice(0, 3),
    needsOptimization: overallScore < 72,
    scoredAt: new Date().toISOString(),
    usedAi: false,
  };
}

export function evaluateAllScenesRetention(
  scenes: LongFormScene[],
  retentionPlan?: RetentionPlan | null
): { scores: Map<string, SceneRetentionScore>; summary: ProjectRetentionSummary } {
  const ordered = [...scenes].sort(
    (a, b) => a.chapterIndex - b.chapterIndex || a.orderIndex - b.orderIndex
  );
  const scores = new Map<string, SceneRetentionScore>();
  let total = 0;
  let lowest = 100;
  const weakIds: string[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const sc = ordered[i];
    const prev = i > 0 ? ordered[i - 1] : null;
    const next = i < ordered.length - 1 ? ordered[i + 1] : null;
    const scored = scoreSingleSceneRetention({
      scene: sc,
      index: i,
      totalScenes: ordered.length,
      prevVisualMethod: prev?.visualMethod ?? null,
      nextScene: next,
      retentionPlan,
    });
    scores.set(sc.id, scored);
    total += scored.overallScore;
    if (scored.overallScore < lowest) lowest = scored.overallScore;
    if (scored.needsOptimization) weakIds.push(sc.id);
  }

  const avg = ordered.length > 0 ? Math.round(total / ordered.length) : 0;
  const topRecommendation =
    weakIds.length > 0
      ? `Optimize ${weakIds.length} scene${weakIds.length === 1 ? '' : 's'} scoring below 72/100 before rendering (focus on visuals, pacing, and forward transitions without cutting vital context).`
      : 'All scenes meet retention readiness (72+/100). Ready for voice synthesis and rendering.';

  return {
    scores,
    summary: {
      scoredAt: new Date().toISOString(),
      averageScore: avg,
      lowestSceneScore: ordered.length > 0 ? lowest : 0,
      weakSceneCount: weakIds.length,
      totalScenes: ordered.length,
      weakSceneIds: weakIds,
      topRecommendation,
    },
  };
}

export async function optimizeWeakSceneForRetention(params: {
  project: LongFormProject;
  scene: LongFormScene;
  nextScene?: LongFormScene | null;
  retentionPlan?: RetentionPlan | null;
}): Promise<{
  narrationText: string;
  headline: string;
  subtext: string;
  visualMethod: VisualAssetMethod;
  cameraMotion: LongFormScene['cameraMotion'];
  transition: LongFormScene['transition'];
}> {
  const ai = getGeminiClient();
  const prompt = `Improve this single video scene for higher audience retention WITHOUT removing important factual context or adding fake suspense/clickbait.

Language: ${params.project.languageCode}
Video Title: ${params.project.title}
Strategy: ${params.retentionPlan?.strategyLabel ?? 'Documentary'}
Current Score Issues: ${(params.scene.retentionScore?.issues ?? []).join('; ') || 'Needs tighter pacing and curiosity'}
Current Suggestions: ${(params.scene.retentionScore?.suggestions ?? []).join('; ') || 'Improve hook, visual variety, and bridge'}

CURRENT SCENE:
- Narration: ${params.scene.narrationText}
- Headline: ${params.scene.headline}
- Subtext: ${params.scene.subtext}
- Visual Method: ${params.scene.visualMethod}
- Camera Motion: ${params.scene.cameraMotion}
- Transition: ${params.scene.transition}

NEXT SCENE (for seamless bridge):
${params.nextScene ? params.nextScene.narrationText.slice(0, 200) : '(This is the final scene — end cleanly with synthesis / reflection.)'}

Rules:
1. Keep narration strictly spoken-ready TTS text (NO brackets or stage cues), 26–50 words, preserving every essential fact.
2. Keep the same language (${params.project.languageCode}).
3. Pick visualMethod from: "editorial-graphic", "chart-diagram", "timeline-card", "quote-slide".
4. Pick cameraMotion from: "zoom-in", "zoom-out", "pan-left", "pan-right", "static".
5. Pick transition from: "dissolve", "fade", "cut".`;

  const interaction = await withModelFallback(
    RETENTION_MODELS,
    (model) =>
      ai.interactions.create({
        model,
        store: false,
        system_instruction:
          'You refine weak documentary/story scenes to strengthen curiosity, pacing, visual storytelling, and transitions while strictly preserving factual context.',
        input: prompt,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              narrationText: { type: 'string' },
              headline: { type: 'string' },
              subtext: { type: 'string' },
              visualMethod: { type: 'string' },
              cameraMotion: { type: 'string' },
              transition: { type: 'string' },
            },
            required: ['narrationText', 'headline', 'subtext', 'visualMethod', 'cameraMotion', 'transition'],
          },
        },
      }),
    'longform-scene-retention-opt',
    { recoveryRounds: 1, roundDelayMs: 1400 }
  );

  const parsed = JSON.parse((interaction.output_text ?? '{}').trim()) as Partial<{
    narrationText: string;
    headline: string;
    subtext: string;
    visualMethod: string;
    cameraMotion: string;
    transition: string;
  }>;

  const validMethods = new Set<VisualAssetMethod>([
    'editorial-graphic',
    'chart-diagram',
    'timeline-card',
    'quote-slide',
  ]);
  const validMotions = new Set<LongFormScene['cameraMotion']>([
    'zoom-in',
    'zoom-out',
    'pan-left',
    'pan-right',
    'static',
  ]);
  const validTrans = new Set<LongFormScene['transition']>(['dissolve', 'fade', 'cut']);

  return {
    narrationText: parsed.narrationText?.trim() || params.scene.narrationText,
    headline: parsed.headline?.trim() || params.scene.headline,
    subtext: parsed.subtext?.trim() || params.scene.subtext,
    visualMethod: validMethods.has(parsed.visualMethod as VisualAssetMethod)
      ? (parsed.visualMethod as VisualAssetMethod)
      : params.scene.visualMethod,
    cameraMotion: validMotions.has(parsed.cameraMotion as LongFormScene['cameraMotion'])
      ? (parsed.cameraMotion as LongFormScene['cameraMotion'])
      : params.scene.cameraMotion,
    transition: validTrans.has(parsed.transition as LongFormScene['transition'])
      ? (parsed.transition as LongFormScene['transition'])
      : params.scene.transition,
  };
}

export function getRetentionStrategyCatalog() {
  return RETENTION_STRATEGIES;
}
