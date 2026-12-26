import { ThinkingLevel, Type } from '@google/genai';
import type {
  LongFormAsset,
  LongFormBgmMood,
  LongFormCameraMotion,
  LongFormProject,
  LongFormTransition,
  LongFormVisualStyle,
  NarrationLanguageCode,
  ResearchBrief,
  ResearchSourceItem,
  RetentionPlan,
  SceneVisualData,
  VideoProjectPlan,
  VisualAssetMethod,
} from '../../types/longForm';
import { getGeminiClient, withModelFallback } from '../geminiClient';
import { parseVideoPrompt } from './promptParser';
import { formatRetentionPlanForScriptPrompt } from './retentionEngine';
import { getLanguageSpec } from './voiceProvider';

const TEXT_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];

function resolveDefaultChapterCount(durationMinutes: number, shortsMode?: boolean): number {
  if (shortsMode || durationMinutes <= 1.25) return 1;
  if (durationMinutes <= 3) return 3;
  if (durationMinutes <= 8) return 4;
  if (durationMinutes <= 15) return 5;
  if (durationMinutes <= 25) return 7;
  if (durationMinutes <= 40) return 9;
  return 11;
}

function clampVisualStyle(
  requested: LongFormVisualStyle,
  candidate?: string
): Exclude<LongFormVisualStyle, 'auto'> {
  const valid: Array<Exclude<LongFormVisualStyle, 'auto'>> = [
    'documentary',
    'cinematic',
    'educational',
    'storytelling',
    'minimalist',
    'motion-graphics',
    'historical',
    'news',
  ];
  if (requested !== 'auto' && valid.includes(requested)) {
    return requested;
  }
  if (candidate && valid.includes(candidate as Exclude<LongFormVisualStyle, 'auto'>)) {
    return candidate as Exclude<LongFormVisualStyle, 'auto'>;
  }
  return 'documentary';
}

function clampBgmMood(
  requested: LongFormBgmMood,
  candidate?: string
): Exclude<LongFormBgmMood, 'auto'> {
  const valid: Array<Exclude<LongFormBgmMood, 'auto'>> = [
    'none',
    'lofi-warm',
    'cinematic-warm',
    'upbeat-pop',
    'hype-beat',
  ];
  if (requested !== 'auto' && valid.includes(requested)) {
    return requested;
  }
  if (candidate && valid.includes(candidate as Exclude<LongFormBgmMood, 'auto'>)) {
    return candidate as Exclude<LongFormBgmMood, 'auto'>;
  }
  return 'lofi-warm';
}

export async function runPromptUnderstandingAgent(project: LongFormProject): Promise<VideoProjectPlan> {
  const langSpec = getLanguageSpec(project.languageCode);
  const detected = parseVideoPrompt(project.prompt);
  const isShortsMode = Boolean(project.shortsMode || detected.shortsMode);
  const lockVerbatim = Boolean(project.lockVerbatim || detected.lockVerbatim);
  const desiredChapters = resolveDefaultChapterCount(project.targetDurationMinutes, isShortsMode);
  const totalTargetWords = isShortsMode
    ? Math.max(70, Math.round(project.targetDurationMinutes * langSpec.defaultWpm))
    : Math.max(180, Math.round(project.targetDurationMinutes * langSpec.defaultWpm));

  const ai = getGeminiClient();
  const prompt = `You are the Lead Showrunner & Prompt Understanding Agent for an AI Video Production Studio.

Analyze the user's video request and produce a concrete, cohesive production plan.
User Prompt:
"""
${project.prompt}
"""

Constraints:
- Language: ${langSpec.label} (${langSpec.code}) — ${langSpec.dialectNote}
- Target Total Duration: ${project.targetDurationMinutes} minutes (~${totalTargetWords} spoken words total at ${langSpec.defaultWpm} WPM)
- Mode: ${isShortsMode ? 'Single-chapter Vertical Short (30s–60s punchy story)' : 'Multi-chapter documentary / explainer'}
- Lock Verbatim Scenes/Narration: ${lockVerbatim ? 'YES — preserve the user’s exact scene sequence and narration cues!' : 'NO'}
- Target Chapter Count: EXACTLY ${desiredChapters} chapter(s) (ordered 0..${desiredChapters - 1})
- Requested Visual Style: ${project.visualStyle}
- Requested BGM Mood: ${project.bgmMood}
${detected.explicitScenes.length > 0 ? `- User Explicit Scenes (${detected.explicitScenes.length}): ${detected.explicitScenes.map((s) => `${s.label}: ${s.visualDescription}`).join(' | ')}` : ''}

Instructions:
1. Write all chapter titles and goals in ${langSpec.label}.
2. Ensure chapter targetMinutes sum cleanly to ~${project.targetDurationMinutes} minutes.
3. Choose the most suitable resolvedVisualStyle from: documentary, cinematic, educational, storytelling, minimalist, motion-graphics, historical, news.
4. Pick a harmonious dark-studio visualThemePalette (hex colors).`;

  const response = await withModelFallback(
    TEXT_MODELS,
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              workingTitle: { type: Type.STRING },
              subject: { type: Type.STRING },
              format: { type: Type.STRING },
              tone: { type: Type.STRING },
              resolvedVisualStyle: { type: Type.STRING },
              targetAudience: { type: Type.STRING },
              visualThemePalette: {
                type: Type.OBJECT,
                properties: {
                  primaryHex: { type: Type.STRING },
                  accentHex: { type: Type.STRING },
                  surfaceHex: { type: Type.STRING },
                },
                required: ['primaryHex', 'accentHex', 'surfaceHex'],
              },
              chapters: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    goal: { type: Type.STRING },
                    keyBeats: { type: Type.ARRAY, items: { type: Type.STRING } },
                    targetMinutes: { type: Type.NUMBER },
                    suggestedBgmMood: { type: Type.STRING },
                  },
                  required: ['title', 'goal', 'keyBeats', 'targetMinutes', 'suggestedBgmMood'],
                },
              },
            },
            required: [
              'workingTitle',
              'subject',
              'format',
              'tone',
              'resolvedVisualStyle',
              'targetAudience',
              'visualThemePalette',
              'chapters',
            ],
          },
        },
      }),
    'longform-plan',
    { recoveryRounds: 2, roundDelayMs: 1500 }
  );

  const parsed = JSON.parse(response.text || '{}') as {
    workingTitle?: string;
    subject?: string;
    format?: string;
    tone?: string;
    resolvedVisualStyle?: string;
    targetAudience?: string;
    visualThemePalette?: { primaryHex?: string; accentHex?: string; surfaceHex?: string };
    chapters?: Array<{
      title?: string;
      goal?: string;
      keyBeats?: string[];
      targetMinutes?: number;
      suggestedBgmMood?: string;
    }>;
  };

  const rawChapters = Array.isArray(parsed.chapters) && parsed.chapters.length > 0
    ? parsed.chapters
    : Array.from({ length: desiredChapters }, (_, idx) => ({
        title: `Chapter ${idx + 1}`,
        goal: `Explore part ${idx + 1} of ${project.title}`,
        keyBeats: ['Context', 'Key evidence', 'Takeaway'],
        targetMinutes: project.targetDurationMinutes / desiredChapters,
        suggestedBgmMood: 'lofi-warm',
      }));

  const clampedRawChapters = isShortsMode ? rawChapters.slice(0, 1) : rawChapters;
  const rawSum = clampedRawChapters.reduce((acc, c) => acc + Math.max(0.4, Number(c.targetMinutes || 1)), 0) || 1;
  const chapters = clampedRawChapters.map((c, idx) => {
    const normalizedMin = Number(
      ((Math.max(0.4, Number(c.targetMinutes || 1)) / rawSum) * project.targetDurationMinutes).toFixed(2)
    );
    const words = isShortsMode
      ? Math.max(60, Math.round(normalizedMin * langSpec.defaultWpm))
      : Math.max(60, Math.round(normalizedMin * langSpec.defaultWpm));
    return {
      orderIndex: idx,
      title: String(c.title || `Chapter ${idx + 1}`).trim(),
      goal: String(c.goal || '').trim(),
      keyBeats:
        isShortsMode && detected.explicitScenes.length >= 2
          ? detected.explicitScenes.map((s) => `${s.label}: ${s.visualDescription}`).slice(0, 8)
          : Array.isArray(c.keyBeats)
          ? c.keyBeats.map(String).slice(0, 6)
          : [],
      targetMinutes: normalizedMin,
      targetWords: words,
      suggestedBgmMood: clampBgmMood(project.bgmMood, c.suggestedBgmMood),
    };
  });

  return {
    workingTitle: String(detected.suggestedTitle || parsed.workingTitle || project.title).trim(),
    subject: String(parsed.subject || project.prompt.slice(0, 120)).trim(),
    format: String(parsed.format || (isShortsMode ? 'Vertical Cinematic Short' : 'Long-Form Documentary Essay')).trim(),
    tone: String(parsed.tone || 'Informative, engaging, clear').trim(),
    resolvedVisualStyle: clampVisualStyle(project.visualStyle, parsed.resolvedVisualStyle),
    targetAudience: String(parsed.targetAudience || 'General curious YouTube & streaming viewers').trim(),
    languageCode: project.languageCode,
    targetDurationMinutes: project.targetDurationMinutes,
    targetWpm: langSpec.defaultWpm,
    totalTargetWords,
    chapters,
    visualThemePalette: {
      primaryHex: /^#[0-9a-fA-F]{6}$/.test(parsed.visualThemePalette?.primaryHex || '')
        ? parsed.visualThemePalette!.primaryHex!
        : '#F8FAFC',
      accentHex: /^#[0-9a-fA-F]{6}$/.test(parsed.visualThemePalette?.accentHex || '')
        ? parsed.visualThemePalette!.accentHex!
        : '#38BDF8',
      surfaceHex: /^#[0-9a-fA-F]{6}$/.test(parsed.visualThemePalette?.surfaceHex || '')
        ? parsed.visualThemePalette!.surfaceHex!
        : '#0B1120',
    },
    isShortsMode,
    lockVerbatim,
    continuitySheet: detected.continuitySheet,
  };
}

export async function runResearchAgent(params: {
  project: LongFormProject;
  plan: VideoProjectPlan;
}): Promise<ResearchBrief> {
  const { project, plan } = params;
  const langSpec = getLanguageSpec(project.languageCode);
  const ai = getGeminiClient();

  let fellBackFromSearchRateLimit = false;
  let fellBackFromSearchError = false;

  if (project.researchMode) {
    // Use Google Search grounding WITHOUT responseSchema/responseMimeType per Gemini SDK rules
    const searchPrompt = `You are a meticulous Fact-Checking & Documentary Research Agent.
Research verified background facts, dates, milestones, and real statistics for this long-form video:
Title: ${plan.workingTitle}
Subject: ${plan.subject}
Original Prompt: ${project.prompt}
Chapters planned: ${plan.chapters.map((c) => c.title).join('; ')}

Output concise plain-text sections in ${langSpec.label}:
SUMMARY: (3-5 sentence synthesis)
FACTS:
- (bullet list of 6-10 verified, concrete facts with real numbers or context)
CHRONOLOGY:
- <date or phase> | <event detail>`;

    try {
      const response = await withModelFallback(
        TEXT_MODELS,
        (model) =>
          ai.models.generateContent({
            model,
            contents: searchPrompt,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
        'longform-research-web',
        { recoveryRounds: 2, roundDelayMs: 1500 }
      );

      const text = response.text || '';
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const seenUris = new Set<string>();
      const researchedSources: ResearchSourceItem[] = [];
      for (const chunk of chunks) {
        const uri = chunk.web?.uri;
        const title = chunk.web?.title;
        if (uri && !seenUris.has(uri)) {
          seenUris.add(uri);
          researchedSources.push({
            uri,
            title: title || uri,
          });
        }
      }

      const facts: string[] = [];
      const chronology: Array<{ dateOrPhase: string; detail: string }> = [];
      let summary = '';
      let mode: 'none' | 'summary' | 'facts' | 'chrono' = 'none';

      for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^SUMMARY:/i.test(line)) {
          mode = 'summary';
          const rest = line.replace(/^SUMMARY:\s*/i, '').trim();
          if (rest) summary = rest;
          continue;
        }
        if (/^FACTS:/i.test(line)) {
          mode = 'facts';
          continue;
        }
        if (/^CHRONOLOGY:/i.test(line)) {
          mode = 'chrono';
          continue;
        }
        if (mode === 'summary') {
          summary = summary ? `${summary} ${line}` : line;
        } else if (mode === 'facts') {
          const cleaned = line.replace(/^[-*•\d.]+\s*/, '').trim();
          if (cleaned) facts.push(cleaned);
        } else if (mode === 'chrono') {
          const cleaned = line.replace(/^[-*•]+\s*/, '').trim();
          const [dateOrPhase, detail] = cleaned.split('|').map((s) => s.trim());
          if (dateOrPhase && detail) {
            chronology.push({ dateOrPhase, detail });
          } else if (cleaned) {
            chronology.push({ dateOrPhase: 'Milestone', detail: cleaned });
          }
        }
      }

      return {
        researchModeEnabled: true,
        summary: summary || text.slice(0, 500),
        verifiedFacts: facts.slice(0, 12),
        keyChronology: chronology.slice(0, 8),
        researchedSources,
        knowledgeDisclaimer:
          researchedSources.length > 0
            ? `Grounded with ${researchedSources.length} live Google Search web source(s).`
            : 'Live Google Search grounding ran; verify specialized claims before publishing.',
        generatedAt: new Date().toISOString(),
      };
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      fellBackFromSearchRateLimit =
        msg.includes('429') ||
        msg.includes('resource_exhausted') ||
        msg.includes('quota') ||
        msg.includes('rate limit') ||
        msg.includes('too many requests');
      fellBackFromSearchError = true;
      console.warn(
        `[LongForm Research] Google Search grounding failed (${fellBackFromSearchRateLimit ? '429 rate-limit' : 'tool error'}); degrading gracefully to structured model background knowledge:`,
        msg.slice(0, 240)
      );
    }
  }

  // Offline/Prompt-only Knowledge Mode: explicitly separates background knowledge & never fabricates sources
  const kbPrompt = `Organize accurate background context and narrative chronology strictly from general knowledge for this video plan (DO NOT invent URLs or fake citations):
Title: ${plan.workingTitle}
Subject: ${plan.subject}
Language: ${langSpec.label}`;

  const response = await withModelFallback(
    TEXT_MODELS,
    (model) =>
      ai.models.generateContent({
        model,
        contents: kbPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              verifiedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              keyChronology: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    dateOrPhase: { type: Type.STRING },
                    detail: { type: Type.STRING },
                  },
                  required: ['dateOrPhase', 'detail'],
                },
              },
            },
            required: ['summary', 'verifiedFacts', 'keyChronology'],
          },
        },
      }),
    'longform-research-local',
    { recoveryRounds: 2, roundDelayMs: 1500 }
  );

  const parsed = JSON.parse(response.text || '{}') as {
    summary?: string;
    verifiedFacts?: string[];
    keyChronology?: Array<{ dateOrPhase?: string; detail?: string }>;
  };

  return {
    researchModeEnabled: false,
    summary: String(parsed.summary || plan.subject).trim(),
    verifiedFacts: Array.isArray(parsed.verifiedFacts) ? parsed.verifiedFacts.map(String) : [],
    keyChronology: Array.isArray(parsed.keyChronology)
      ? parsed.keyChronology.map((c) => ({
          dateOrPhase: String(c.dateOrPhase || 'Phase'),
          detail: String(c.detail || ''),
        }))
      : [],
    researchedSources: [],
    knowledgeDisclaimer: fellBackFromSearchRateLimit
      ? 'Live Google Search hit rate limit (429); structured from model background knowledge without external web citations.'
      : fellBackFromSearchError
      ? 'Live Google Search grounding was unavailable; structured from model background knowledge without external web citations.'
      : 'Generated from prompt framing and model background knowledge (Live Web Research Mode was disabled).',
    generatedAt: new Date().toISOString(),
  };
}

export async function runChapterScriptAgent(params: {
  project: LongFormProject;
  plan: VideoProjectPlan;
  research: ResearchBrief | null;
  chapterIndex: number;
  previousChapterEnding: string;
}): Promise<string> {
  const { project, plan, research, chapterIndex, previousChapterEnding } = params;
  const chapter = plan.chapters[chapterIndex];
  const langSpec = getLanguageSpec(project.languageCode);
  const isFirst = chapterIndex === 0;
  const isLast = chapterIndex === plan.chapters.length - 1;

  const ai = getGeminiClient();
  const prompt = `You are the Long-Form Documentary Scriptwriter writing Chapter ${chapterIndex + 1} of ${plan.chapters.length}.

Video Title: ${plan.workingTitle}
Subject: ${plan.subject}
Tone & Format: ${plan.tone} · ${plan.format}
Target Audience: ${plan.targetAudience}
Narration Language: ${langSpec.label} (${langSpec.code}) — ${langSpec.dialectNote}

Chapter Title: ${chapter.title}
Chapter Goal: ${chapter.goal}
Key Beats to Cover: ${chapter.keyBeats.join('; ')}
Target Word Count: ~${chapter.targetWords} words (spoken naturally at ${plan.targetWpm} WPM for ~${chapter.targetMinutes} minutes).

Research Context:
${research?.summary || plan.subject}
Key Points: ${(research?.verifiedFacts ?? []).slice(0, 6).join(' | ')}

${previousChapterEnding ? `Previous Chapter Ended With:\n"${previousChapterEnding}"\nTransition smoothly without repeating.` : ''}

Rules:
- Output ONLY clean spoken narration text ready for a human voiceover / TTS narrator.
- NO markdown headings, NO bracketed stage directions like [B-ROLL] or [MUSIC], NO speaker labels.
- ${isFirst ? 'Open with an immediate compelling narrative hook in the first 2 sentences.' : ''}
- ${isLast ? 'Close with a memorable synthesis and natural concluding thought.' : 'End with a smooth narrative bridge into the next chapter.'}
- Write entirely in ${langSpec.label}${
  project.languageCode.startsWith('ar')
    ? ` (${langSpec.nativeLabel}) using deeply natural, human spoken cadence with warm emotion, expressive punctuation (commas, ellipses "...", rhetorical questions) for lifelike breathing and pauses—never stiff literal translation`
    : ' with natural human pacing and expressive punctuation for lifelike voiceover delivery'
}.`;

  const response = await withModelFallback(
    TEXT_MODELS,
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      }),
    `longform-script-ch${chapterIndex + 1}`,
    { recoveryRounds: 2, roundDelayMs: 1500 }
  );

  const cleanScript = (response.text || '')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/^\s*#+\s.*$/gm, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanScript) {
    throw new Error(`Scriptwriter returned empty script for Chapter ${chapterIndex + 1}.`);
  }
  return cleanScript;
}

export function fallbackSplitScriptIntoScenes(scriptText: string): Array<{
  narrationText: string;
  headline: string;
  subtext: string;
  visualPrompt: string;
  visualMethod: VisualAssetMethod;
  visualData: SceneVisualData | null;
  cameraMotion: LongFormCameraMotion;
  transition: LongFormTransition;
}> {
  const sentences = scriptText
    .split(/(?<=[.!?\u061F\u06D4])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current: string[] = [];
  let wordCount = 0;

  for (const s of sentences) {
    const w = s.split(/\s+/).length;
    if (current.length > 0 && wordCount + w > 46) {
      chunks.push(current.join(' '));
      current = [s];
      wordCount = w;
    } else {
      current.push(s);
      wordCount += w;
    }
  }
  if (current.length > 0) chunks.push(current.join(' '));

  const motions: LongFormCameraMotion[] = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];
  return chunks.map((text, idx) => {
    const words = text.split(/\s+/);
    const headline = words.slice(0, Math.min(7, words.length)).join(' ').replace(/[.,!?]+$/, '');
    return {
      narrationText: text,
      headline,
      subtext: words.slice(0, Math.min(18, words.length)).join(' '),
      visualPrompt: headline,
      visualMethod: idx % 5 === 3 ? 'quote-slide' : 'editorial-graphic',
      visualData:
        idx % 5 === 3
          ? { quoteText: text.slice(0, 120), quoteAuthor: 'Narration Highlight' }
          : null,
      cameraMotion: motions[idx % motions.length],
      transition: idx === 0 ? 'fade' : 'dissolve',
    };
  });
}

export async function runChapterStoryboardAgent(params: {
  project: LongFormProject;
  plan: VideoProjectPlan;
  chapterIndex: number;
  chapterTitle: string;
  scriptText: string;
  assets: LongFormAsset[];
}): Promise<
  Array<{
    narrationText: string;
    subtitleText: string;
    headline: string;
    subtext: string;
    visualPrompt: string;
    visualMethod: VisualAssetMethod;
    visualData: SceneVisualData | null;
    cameraMotion: LongFormCameraMotion;
    transition: LongFormTransition;
    userAssetId: string | null;
  }>
> {
  const { project, plan, chapterIndex, chapterTitle, scriptText, assets } = params;
  const langSpec = getLanguageSpec(project.languageCode);
  const useComfy = Boolean(project.comfyuiUrl);
  const allowedMethods: VisualAssetMethod[] = useComfy
    ? ['editorial-graphic', 'chart-diagram', 'timeline-card', 'quote-slide', 'comfyui-image']
    : ['editorial-graphic', 'chart-diagram', 'timeline-card', 'quote-slide'];

  const ai = getGeminiClient();
  const prompt = `You are the Storyboard & Visual Director for a long-form video.
Split this chapter's narration script into sequential visual scenes (28 to 50 spoken words per scene, ~12-20s each) so every word of the script appears in exact order without omissions.

Video Style: ${plan.resolvedVisualStyle}
Chapter ${chapterIndex + 1}: ${chapterTitle}
Language: ${langSpec.label}

Chapter Script:
"""
${scriptText}
"""

Available Visual Methods: ${allowedMethods.join(', ')}
- Use "editorial-graphic" for evocative documentary/story scenes with bold headline + subtext.
- Use "chart-diagram" when numbers, growth, scale, or comparisons appear (populate metrics array with 2-4 items).
- Use "timeline-card" when chronology, eras, or step-by-step progression appears (populate milestones array with 3-4 items).
- Use "quote-slide" for impactful insights or memorable statements (populate quoteText).
${useComfy ? '- Use "comfyui-image" selectively for rich photographic/cinematic scenery prompts (English visualPrompt).' : ''}

Rules:
- Concatenate all scene narrationText fields in order and it MUST cover the full chapter script faithfully.
- Keep headline concise (3-8 words) in ${langSpec.label}.`;

  try {
    const response = await withModelFallback(
      TEXT_MODELS,
      (model) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                scenes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      narrationText: { type: Type.STRING },
                      headline: { type: Type.STRING },
                      subtext: { type: Type.STRING },
                      visualPrompt: { type: Type.STRING },
                      visualMethod: { type: Type.STRING },
                      cameraMotion: { type: Type.STRING },
                      transition: { type: Type.STRING },
                      metrics: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            label: { type: Type.STRING },
                            value: { type: Type.NUMBER },
                            unit: { type: Type.STRING },
                          },
                          required: ['label', 'value'],
                        },
                      },
                      milestones: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            label: { type: Type.STRING },
                            detail: { type: Type.STRING },
                            active: { type: Type.BOOLEAN },
                          },
                          required: ['label', 'detail'],
                        },
                      },
                      quoteText: { type: Type.STRING },
                      quoteAuthor: { type: Type.STRING },
                    },
                    required: ['narrationText', 'headline', 'visualPrompt', 'visualMethod', 'cameraMotion'],
                  },
                },
              },
              required: ['scenes'],
            },
          },
        }),
      `longform-storyboard-ch${chapterIndex + 1}`,
      { recoveryRounds: 2, roundDelayMs: 1500 }
    );

    const parsed = JSON.parse(response.text || '{}') as {
      scenes?: Array<{
        narrationText?: string;
        headline?: string;
        subtext?: string;
        visualPrompt?: string;
        visualMethod?: string;
        cameraMotion?: string;
        transition?: string;
        metrics?: Array<{ label: string; value: number; unit?: string }>;
        milestones?: Array<{ label: string; detail: string; active?: boolean }>;
        quoteText?: string;
        quoteAuthor?: string;
      }>;
    };

    const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes.filter((s) => s.narrationText?.trim()) : [];
    const totalRawWords = rawScenes.reduce(
      (acc, s) => acc + String(s.narrationText || '').trim().split(/\s+/).length,
      0
    );
    const scriptWords = scriptText.trim().split(/\s+/).length;

    // If LLM drastically truncated narration (>35% missing), fall back to faithful sentence splitter
    if (rawScenes.length === 0 || totalRawWords < scriptWords * 0.65) {
      return fallbackSplitScriptIntoScenes(scriptText).map((s, idx) => ({
        ...s,
        subtitleText: s.narrationText,
        userAssetId:
          assets.length > 0 && idx === 0 && assets[chapterIndex % assets.length]
            ? assets[chapterIndex % assets.length].id
            : null,
      }));
    }

    const validMotions: LongFormCameraMotion[] = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'static'];
    const validTransitions: LongFormTransition[] = ['dissolve', 'fade', 'cut'];

    return rawScenes.map((s, idx) => {
      const narrationText = String(s.narrationText || '').trim();
      const method = allowedMethods.includes(s.visualMethod as VisualAssetMethod)
        ? (s.visualMethod as VisualAssetMethod)
        : 'editorial-graphic';
      const motion = validMotions.includes(s.cameraMotion as LongFormCameraMotion)
        ? (s.cameraMotion as LongFormCameraMotion)
        : validMotions[idx % 4];
      const transition = validTransitions.includes(s.transition as LongFormTransition)
        ? (s.transition as LongFormTransition)
        : idx === 0
        ? 'fade'
        : 'dissolve';

      const visualData: SceneVisualData = {};
      if (s.metrics && s.metrics.length > 0) visualData.metrics = s.metrics.slice(0, 5);
      if (s.milestones && s.milestones.length > 0) visualData.milestones = s.milestones.slice(0, 4);
      if (s.quoteText) visualData.quoteText = s.quoteText;
      if (s.quoteAuthor) visualData.quoteAuthor = s.quoteAuthor;
      visualData.accentHex = plan.visualThemePalette.accentHex;

      // Distribute user-uploaded assets tastefully onto opening scenes when supplied
      const assignedAsset =
        assets.length > 0 && idx === 0 ? assets[(chapterIndex + idx) % assets.length] : null;

      return {
        narrationText,
        subtitleText: narrationText,
        headline: String(s.headline || chapterTitle).trim(),
        subtext: String(s.subtext || '').trim(),
        visualPrompt: String(s.visualPrompt || s.headline || chapterTitle).trim(),
        visualMethod: assignedAsset ? 'user-asset' : method,
        visualData: Object.keys(visualData).length > 0 ? visualData : null,
        cameraMotion: motion,
        transition,
        userAssetId: assignedAsset?.id ?? null,
      };
    });
  } catch {
    return fallbackSplitScriptIntoScenes(scriptText).map((s) => ({
      ...s,
      subtitleText: s.narrationText,
      userAssetId: null,
    }));
  }
}

export interface StoryboardedSceneDraft {
  narrationText: string;
  subtitleText: string;
  headline: string;
  subtext: string;
  visualPrompt: string;
  visualMethod: VisualAssetMethod;
  visualData: SceneVisualData | null;
  cameraMotion: LongFormCameraMotion;
  transition: LongFormTransition;
  userAssetId: string | null;
}

export async function runChapterScriptAndStoryboardAgent(params: {
  project: LongFormProject;
  plan: VideoProjectPlan;
  research: ResearchBrief | null;
  retentionPlan?: RetentionPlan | null;
  chapterIndex: number;
  previousChapterEnding: string;
  assets: LongFormAsset[];
}): Promise<{
  scriptText: string;
  scenes: StoryboardedSceneDraft[];
}> {
  const { project, plan, research, retentionPlan, chapterIndex, previousChapterEnding, assets } = params;
  const chapter = plan.chapters[chapterIndex];
  const langSpec = getLanguageSpec(project.languageCode);
  const isFirst = chapterIndex === 0;
  const isLast = chapterIndex === plan.chapters.length - 1;
  const useComfy = Boolean(project.comfyuiUrl);
  const allowedMethods: VisualAssetMethod[] = useComfy
    ? ['editorial-graphic', 'chart-diagram', 'timeline-card', 'quote-slide', 'comfyui-image']
    : ['editorial-graphic', 'chart-diagram', 'timeline-card', 'quote-slide'];

  const detected = parseVideoPrompt(project.prompt);
  const continuity = plan.continuitySheet;
  const continuityBlock = continuity
    ? `
CHARACTER, PROPS & ERA CONTINUITY SHEET (apply consistently in every scene's visualPrompt!):
${continuity.protagonist ? `- Protagonist: ${continuity.protagonist}` : ''}
${continuity.outfit ? `- Outfit: ${continuity.outfit}` : ''}
${continuity.keyProps ? `- Key Props: ${continuity.keyProps}` : ''}
${continuity.eraSetting ? `- Era / Setting: ${continuity.eraSetting}` : ''}
${continuity.cameraStyle ? `- Camera Style: ${continuity.cameraStyle}` : ''}
${continuity.visualNotes ? `- Visual Notes: ${continuity.visualNotes}` : ''}
`
    : '';
  const lockVerbatimBlock =
    plan.lockVerbatim && (detected.explicitScenes.length >= 2 || detected.explicitNarration)
      ? `
STRICT VERBATIM SCENE & NARRATION LOCK (MANDATORY):
${detected.explicitScenes.length >= 2 ? `Output EXACTLY ${detected.explicitScenes.length} scenes matching this exact order and visual descriptions:\n${detected.explicitScenes.map((s, i) => `${i + 1}. ${s.label}: ${s.visualDescription}`).join('\n')}` : ''}
${detected.explicitNarration ? `MUST include this exact spoken narration wording verbatim (you may add concise connecting lines between scenes so every scene matches its narration cleanly):\n"${detected.explicitNarration}"` : ''}
${detected.endingCta ? `End the final scene narration with this exact CTA line verbatim: "${detected.endingCta}"` : ''}
`
      : '';

  const ai = getGeminiClient();
  const prompt = `You are both the Lead Scriptwriter AND Storyboard Visual Director for Chapter ${
    chapterIndex + 1
  } of ${plan.chapters.length}.
Write the full spoken chapter narration AND break it cleanly into sequential visual scenes in ONE JSON response.

Video Title: ${plan.workingTitle}
Subject: ${plan.subject}
Tone & Format: ${plan.tone} · ${plan.format}
Visual Style: ${plan.resolvedVisualStyle}
Target Audience: ${plan.targetAudience}
Narration Language: ${langSpec.label} (${langSpec.code}) — ${langSpec.dialectNote}

Chapter Title: ${chapter.title}
Chapter Goal: ${chapter.goal}
Key Beats to Cover: ${chapter.keyBeats.join('; ')}
Target Word Count: ~${chapter.targetWords} words (spoken naturally at ${plan.targetWpm} WPM for ~${
    chapter.targetMinutes
  } minutes).

Research Context:
${research?.summary || plan.subject}
Key Points: ${(research?.verifiedFacts ?? []).slice(0, 6).join(' | ')}
${continuityBlock}${lockVerbatimBlock}
${
  previousChapterEnding
    ? `Previous Chapter Ended With:\n"${previousChapterEnding}"\nTransition smoothly without repeating.`
    : ''
}

${formatRetentionPlanForScriptPrompt(retentionPlan, chapterIndex, plan.chapters.length)}

Script & Scene Rules:
1. "scriptText" must contain ONLY clean spoken narration ready for TTS — NO markdown headings, NO bracketed cues like [B-ROLL] or [MUSIC], NO speaker labels.
2. ${isFirst ? 'Open with an immediate compelling hook in the first 2 sentences.' : ''}
3. ${
    isLast
      ? 'Close with a memorable synthesis and natural concluding thought.'
      : 'End with a smooth narrative bridge into the next chapter.'
  }
4. Write all spoken narration and headlines in ${langSpec.label}${
    project.languageCode.startsWith('ar')
      ? ` (${langSpec.nativeLabel}) using authentic, warm, human spoken phrasing with expressive punctuation (commas, ellipses "...", natural questions) so the narrator breathes and speaks with genuine sentiment—never robotic or stiff textbook Arabic`
      : ' using warm, natural, human spoken phrasing with expressive punctuation'
  }.
5. ${
    plan.isShortsMode
      ? `Split the narration into tight, punchy sequential "scenes" (${detected.explicitScenes.length >= 2 ? `EXACTLY ${detected.explicitScenes.length} scenes` : '4 to 6 scenes'}, ~8-12 seconds each). Every scene MUST match its spoken narration directly.`
      : `Split the narration into sequential "scenes" of 28 to 50 spoken words per scene (~12-20 seconds each).`
  } Concatenating every scene's "narrationText" in order MUST match "scriptText" faithfully without omitting sentences.
6. Available visualMethod values: ${allowedMethods.join(', ')}:
   - "editorial-graphic": evocative documentary/story scene with crisp 3-8 word headline + subtext.
   - "chart-diagram": when numbers, growth, scale, or comparisons appear (populate metrics with 2-4 items).
   - "timeline-card": when chronology, eras, or sequential milestones appear (populate milestones with 3-4 items).
   - "quote-slide": for impactful insights or memorable statements (populate quoteText).
${useComfy ? '   - "comfyui-image": selectively for photographic/cinematic scenery (English visualPrompt with full continuity details).' : ''}`;

  const response = await withModelFallback(
    TEXT_MODELS,
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scriptText: { type: Type.STRING },
              scenes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    narrationText: { type: Type.STRING },
                    headline: { type: Type.STRING },
                    subtext: { type: Type.STRING },
                    visualPrompt: { type: Type.STRING },
                    visualMethod: { type: Type.STRING },
                    cameraMotion: { type: Type.STRING },
                    transition: { type: Type.STRING },
                    metrics: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          value: { type: Type.NUMBER },
                          unit: { type: Type.STRING },
                        },
                        required: ['label', 'value'],
                      },
                    },
                    milestones: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          detail: { type: Type.STRING },
                          active: { type: Type.BOOLEAN },
                        },
                        required: ['label', 'detail'],
                      },
                    },
                    quoteText: { type: Type.STRING },
                    quoteAuthor: { type: Type.STRING },
                  },
                  required: ['narrationText', 'headline', 'visualPrompt', 'visualMethod', 'cameraMotion'],
                },
              },
            },
            required: ['scriptText', 'scenes'],
          },
        },
      }),
    `longform-chapter-combined-ch${chapterIndex + 1}`,
    { recoveryRounds: 2, roundDelayMs: 1500 }
  );

  const parsed = JSON.parse(response.text || '{}') as {
    scriptText?: string;
    scenes?: Array<{
      narrationText?: string;
      headline?: string;
      subtext?: string;
      visualPrompt?: string;
      visualMethod?: string;
      cameraMotion?: string;
      transition?: string;
      metrics?: Array<{ label: string; value: number; unit?: string }>;
      milestones?: Array<{ label: string; detail: string; active?: boolean }>;
      quoteText?: string;
      quoteAuthor?: string;
    }>;
  };

  const sanitizeNarration = (raw: string) =>
    raw
      .replace(/\[[^\]]+\]/g, ' ')
      .replace(/^\s*#+\s.*$/gm, ' ')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

  const rawScenes = Array.isArray(parsed.scenes)
    ? parsed.scenes
        .map((s) => ({ ...s, narrationText: sanitizeNarration(String(s.narrationText || '')) }))
        .filter((s) => s.narrationText.length > 0)
    : [];

  let cleanScript = sanitizeNarration(String(parsed.scriptText || ''));
  const joinedSceneText = rawScenes.map((s) => s.narrationText).join(' ').trim();
  if (!cleanScript && joinedSceneText) {
    cleanScript = joinedSceneText;
  }
  if (!cleanScript) {
    throw new Error(`Scriptwriter returned empty script for Chapter ${chapterIndex + 1}.`);
  }

  const totalRawWords = rawScenes.reduce(
    (acc, s) => acc + s.narrationText.split(/\s+/).length,
    0
  );
  const scriptWords = cleanScript.split(/\s+/).length;

  if (rawScenes.length === 0 || totalRawWords < scriptWords * 0.65) {
    return {
      scriptText: cleanScript,
      scenes: fallbackSplitScriptIntoScenes(cleanScript).map((s, idx) => ({
        ...s,
        subtitleText: s.narrationText,
        userAssetId:
          assets.length > 0 && idx === 0 && assets[chapterIndex % assets.length]
            ? assets[chapterIndex % assets.length].id
            : null,
      })),
    };
  }

  const validMotions: LongFormCameraMotion[] = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'static'];
  const validTransitions: LongFormTransition[] = ['dissolve', 'fade', 'cut'];

  const scenes: StoryboardedSceneDraft[] = rawScenes.map((s, idx) => {
    const narrationText = s.narrationText;
    const method = allowedMethods.includes(s.visualMethod as VisualAssetMethod)
      ? (s.visualMethod as VisualAssetMethod)
      : 'editorial-graphic';
    const motion = validMotions.includes(s.cameraMotion as LongFormCameraMotion)
      ? (s.cameraMotion as LongFormCameraMotion)
      : validMotions[idx % 4];
    const transition = validTransitions.includes(s.transition as LongFormTransition)
      ? (s.transition as LongFormTransition)
      : idx === 0
      ? 'fade'
      : 'dissolve';

    const visualData: SceneVisualData = {};
    if (s.metrics && s.metrics.length > 0) visualData.metrics = s.metrics.slice(0, 5);
    if (s.milestones && s.milestones.length > 0) visualData.milestones = s.milestones.slice(0, 4);
    if (s.quoteText) visualData.quoteText = s.quoteText;
    if (s.quoteAuthor) visualData.quoteAuthor = s.quoteAuthor;
    visualData.accentHex = plan.visualThemePalette.accentHex;

    // In single-chapter Shorts / hybrid mode, distribute uploaded clips 1:1 across sequential scenes
    const assignedAsset =
      assets.length > 0
        ? plan.isShortsMode && idx < assets.length
          ? assets[idx]
          : idx === 0
          ? assets[(chapterIndex + idx) % assets.length]
          : null
        : null;

    return {
      narrationText,
      subtitleText: narrationText,
      headline: String(s.headline || chapter.title).trim(),
      subtext: String(s.subtext || '').trim(),
      visualPrompt: String(s.visualPrompt || s.headline || chapter.title).trim(),
      visualMethod: assignedAsset ? 'user-asset' : method,
      visualData: Object.keys(visualData).length > 0 ? visualData : null,
      cameraMotion: motion,
      transition,
      userAssetId: assignedAsset?.id ?? null,
    };
  });

  return {
    scriptText: joinedSceneText.length >= cleanScript.length * 0.85 ? joinedSceneText : cleanScript,
    scenes,
  };
}

export async function runMetadataPackagingAgent(params: {
  project: LongFormProject;
  plan: VideoProjectPlan;
  chaptersText: string;
}): Promise<{
  youtubeTitle: string;
  alternativeTitles: string[];
  description: string;
  tags: string[];
  thumbnailText: string;
  thumbnailBadge: string;
  thumbnailEmojis: string[];
  thumbnailAlternatives: Array<{
    caption: string;
    badgeText: string;
    technique: string;
    rationale: string;
  }>;
}> {
  const { project, plan, chaptersText } = params;
  const langSpec = getLanguageSpec(project.languageCode);
  const ai = getGeminiClient();

  const fallbackBadge = project.languageCode.startsWith('ar')
    ? 'لا تفوت النهاية'
    : project.languageCode.startsWith('fr')
    ? 'JUSQU’À LA FIN'
    : 'WAIT FOR THIS';

  try {
    const response = await withModelFallback(
      TEXT_MODELS,
      (model) =>
        ai.models.generateContent({
          model,
          contents: `Create a high-CTR YouTube SEO & Thumbnail Packaging Strategy in ${langSpec.label} for this ${project.aspectRatio} video:
Working Title: ${plan.workingTitle}
Subject: ${plan.subject}
Visual Style: ${plan.resolvedVisualStyle}
Chapters:
${chaptersText}

CRITICAL THUMBNAIL RETENTION RULES:
- NEVER copy the full video title onto the thumbnail. Complement the title instead!
- Keep thumbnailText to 2–5 HUGE, ultra-punchy, mobile-readable words that create a curiosity gap, high stakes, or shock contrast.
- Keep thumbnailBadge to 2–3 urgent retention words (e.g., "WAIT FOR END", "HIDDEN TRUTH", "1996 VS 2026", or natural equivalent in ${langSpec.label}).
- Provide 3 distinct thumbnailAlternatives using: (1) Curiosity Gap, (2) Contrast & Stakes, (3) Micro-Reveal / Number.

Provide:
- youtubeTitle: compelling main title (<85 chars)
- alternativeTitles: 3 CTR title variations
- description: clear engaging YouTube description (include summary + chapter section)
- tags: 8-12 concise SEO tags
- thumbnailText: 2–5 word huge scroll-stopping cover caption
- thumbnailBadge: 2–3 word urgent top badge hook
- thumbnailEmojis: 1-2 expressive emojis matching the emotion
- thumbnailAlternatives: 3 alternative { caption, badgeText, technique, rationale } options`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                youtubeTitle: { type: Type.STRING },
                alternativeTitles: { type: Type.ARRAY, items: { type: Type.STRING } },
                description: { type: Type.STRING },
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                thumbnailText: { type: Type.STRING },
                thumbnailBadge: { type: Type.STRING },
                thumbnailEmojis: { type: Type.ARRAY, items: { type: Type.STRING } },
                thumbnailAlternatives: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      caption: { type: Type.STRING },
                      badgeText: { type: Type.STRING },
                      technique: { type: Type.STRING },
                      rationale: { type: Type.STRING },
                    },
                    required: ['caption', 'badgeText', 'technique', 'rationale'],
                  },
                },
              },
              required: [
                'youtubeTitle',
                'alternativeTitles',
                'description',
                'tags',
                'thumbnailText',
                'thumbnailBadge',
                'thumbnailEmojis',
                'thumbnailAlternatives',
              ],
            },
          },
        }),
      'longform-metadata',
      { recoveryRounds: 2, roundDelayMs: 1500 }
    );

    const parsed = JSON.parse(response.text || '{}') as {
      youtubeTitle?: string;
      alternativeTitles?: string[];
      description?: string;
      tags?: string[];
      thumbnailText?: string;
      thumbnailBadge?: string;
      thumbnailEmojis?: string[];
      thumbnailAlternatives?: Array<{
        caption?: string;
        badgeText?: string;
        technique?: string;
        rationale?: string;
      }>;
    };

    const descBase = String(parsed.description || plan.subject).trim();
    const fullDescription = descBase.includes('00:00')
      ? descBase
      : `${descBase}\n\nChapters:\n${chaptersText}`;

    return {
      youtubeTitle: String(parsed.youtubeTitle || plan.workingTitle).trim(),
      alternativeTitles: Array.isArray(parsed.alternativeTitles)
        ? parsed.alternativeTitles.map(String).slice(0, 3)
        : [plan.workingTitle],
      description: fullDescription,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 12) : [plan.subject],
      thumbnailText: String(parsed.thumbnailText || plan.workingTitle.split(' ').slice(0, 4).join(' ')).trim(),
      thumbnailBadge: String(parsed.thumbnailBadge || fallbackBadge).trim().slice(0, 32),
      thumbnailEmojis: Array.isArray(parsed.thumbnailEmojis)
        ? parsed.thumbnailEmojis.map(String).slice(0, 2)
        : ['🔥'],
      thumbnailAlternatives: Array.isArray(parsed.thumbnailAlternatives)
        ? parsed.thumbnailAlternatives
            .map((a) => ({
              caption: String(a.caption || '').trim(),
              badgeText: String(a.badgeText || fallbackBadge).trim().slice(0, 32),
              technique: String(a.technique || 'Curiosity Gap').trim(),
              rationale: String(a.rationale || '').trim(),
            }))
            .filter((a) => Boolean(a.caption))
            .slice(0, 3)
        : [],
    };
  } catch {
    return {
      youtubeTitle: plan.workingTitle,
      alternativeTitles: [plan.workingTitle],
      description: `${plan.subject}\n\nChapters:\n${chaptersText}`,
      tags: [plan.resolvedVisualStyle, plan.format],
      thumbnailText: plan.workingTitle.split(' ').slice(0, 4).join(' '),
      thumbnailBadge: fallbackBadge,
      thumbnailEmojis: ['🔥'],
      thumbnailAlternatives: [],
    };
  }
}
