import { ThinkingLevel, Type } from '@google/genai';
import fs from 'fs';
import type {
  BgmVibe,
  BriefAnalysisPlan,
  CategoryConfig,
  ContentAnalysis,
  CropFocusMode,
  EditingProfileId,
  JumpCutPacing,
  ProjectRecord,
  ProjectSourceVideo,
  SceneKeyframe,
  SfxMode,
  SubtitleStylePreset,
  TranscriptSegment,
  VideoMetadata,
} from '../../types/studio';
import {
  extractDeterministicBriefSignals,
  findForbiddenTermViolations,
} from '../../utils/briefSignals';
import { EDITING_PROFILES, findCategoryByIdOrName, getAllCategories } from '../categories';
import { PROJECTS_DIR, resolveSafePath } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';

const VALID_PROFILES = Object.keys(EDITING_PROFILES) as EditingProfileId[];
const VALID_CROP_OPTIONS = new Set<string>([
  'auto',
  'ai-dynamic-focus',
  'split-screen',
  'pip-focus',
  'auto-speaker',
  'center',
  'left-subject',
  'right-subject',
  'fit-blur',
]);
const VALID_PACING_OPTIONS = new Set<JumpCutPacing>(['auto', 'off', 'tight', 'aggressive']);
const VALID_BGM_OPTIONS = new Set<BgmVibe>([
  'auto',
  'none',
  'upbeat-pop',
  'lofi-warm',
  'hype-beat',
  'cinematic-warm',
]);
const VALID_SFX_OPTIONS = new Set<SfxMode>([
  'auto',
  'none',
  'playful-viral',
  'dramatic-impact',
  'smart-ui',
  'subtle-clean',
]);
const VALID_SUB_OPTIONS = new Set<string>([
  'auto',
  'karaoke-pop',
  'bold-highlight',
  'clean',
  'minimal-caption',
]);

function dedupeStrings(items: Array<string | undefined | null>, max = 12): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = (raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
      if (out.length >= max) break;
    }
  }
  return out;
}

function normalizeBriefPlan(
  rawPlan: Partial<BriefAnalysisPlan> | undefined,
  brief: string | undefined,
  fallbackTopics: string[]
): BriefAnalysisPlan {
  const cleanBrief = (brief || '').trim();
  const det = extractDeterministicBriefSignals(cleanBrief);

  const rawDirs: Partial<BriefAnalysisPlan['editingDirectives']> =
    rawPlan?.editingDirectives ?? {};
  const rawSocial: Partial<BriefAnalysisPlan['socialTags']> = rawPlan?.socialTags ?? {};

  const bannedTags = dedupeStrings(
    [...(rawSocial.bannedTags ?? []), ...det.bannedTags],
    10
  );
  const bannedLower = new Set(bannedTags.map((b) => b.toLowerCase()));

  const excludedDisclosureLower = new Set(
    det.disclosureHashtagOptions
      .filter((h) => h.toLowerCase() !== det.requiredDisclosureHashtag?.toLowerCase())
      .map((h) => h.toLowerCase())
  );

  const filterTagList = (
    aiTags: string[] | undefined,
    detTags: string[],
    prefix: '@' | '#',
    excludeSet?: Set<string>
  ) =>
    dedupeStrings([...(detTags ?? []), ...(aiTags ?? [])], 10)
      .map((t) => {
        const cleaned = t.replace(/[.,;:!?)]+$/, '').trim();
        if (!cleaned) return '';
        return cleaned.startsWith(prefix) ? cleaned : `${prefix}${cleaned.replace(/^[@#]+/, '')}`;
      })
      .filter(
        (t) =>
          t.length > 1 &&
          !bannedLower.has(t.toLowerCase()) &&
          !(excludeSet && excludeSet.has(t.toLowerCase()))
      );

  const rawCrop =
    det.preferredCropMode ??
    (rawDirs.preferredCropMode && VALID_CROP_OPTIONS.has(rawDirs.preferredCropMode)
      ? rawDirs.preferredCropMode
      : 'auto');
  const crop = det.noBlurBackground && rawCrop === 'fit-blur' ? 'split-screen' : rawCrop;

  const pacing =
    det.preferredJumpCutPacing ??
    (rawDirs.preferredJumpCutPacing &&
    VALID_PACING_OPTIONS.has(rawDirs.preferredJumpCutPacing as JumpCutPacing)
      ? (rawDirs.preferredJumpCutPacing as JumpCutPacing)
      : 'auto');

  const bgm =
    det.preferredBgmVibe ??
    (rawDirs.preferredBgmVibe && VALID_BGM_OPTIONS.has(rawDirs.preferredBgmVibe as BgmVibe)
      ? (rawDirs.preferredBgmVibe as BgmVibe)
      : 'auto');

  const sfx =
    det.preferredSfxMode ??
    (rawDirs.preferredSfxMode && VALID_SFX_OPTIONS.has(rawDirs.preferredSfxMode as SfxMode)
      ? (rawDirs.preferredSfxMode as SfxMode)
      : 'auto');

  const sub =
    det.preferredSubtitleStyle ??
    (rawDirs.preferredSubtitleStyle && VALID_SUB_OPTIONS.has(rawDirs.preferredSubtitleStyle)
      ? rawDirs.preferredSubtitleStyle
      : 'auto');

  const minDur =
    det.targetMinDurationSec ??
    (typeof rawDirs.targetMinDurationSec === 'number' &&
    rawDirs.targetMinDurationSec >= 3 &&
    rawDirs.targetMinDurationSec <= 120
      ? Math.round(rawDirs.targetMinDurationSec)
      : undefined);

  const maxDur =
    det.targetMaxDurationSec ??
    (typeof rawDirs.targetMaxDurationSec === 'number' &&
    rawDirs.targetMaxDurationSec >= 6 &&
    rawDirs.targetMaxDurationSec <= 180
      ? Math.round(rawDirs.targetMaxDurationSec)
      : undefined);

  const hexColor =
    det.preferredHighlightColor ??
    (typeof rawDirs.highlightColor === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(rawDirs.highlightColor.trim())
      ? rawDirs.highlightColor.trim().toUpperCase()
      : undefined);

  const forbiddenRules = dedupeStrings(
    [
      ...(rawPlan?.forbiddenRules ?? []),
      ...(det.forbiddenTerms.length > 0
        ? [`NEVER use forbidden terms anywhere: ${det.forbiddenTerms.map((t) => `"${t}"`).join(', ')}`]
        : []),
      ...(det.approvedCopyOnly
        ? ['Use ONLY approved on-screen text and approved captions — never invent, paraphrase, or modify wording']
        : []),
      ...(det.requiresProductInteraction
        ? ['Reject passive wearing, robots, sculptures, or talking heads without meaningful product interaction']
        : []),
      ...(det.noRawReposts ? ['No raw single-clip reposts without original commentary/remix value'] : []),
      ...(det.noBlurBackground ? ['No blurred backgrounds — crisp full-bleed framing only'] : []),
      ...(det.preserveVoiceIntegrity ? ['Preserve natural voice speed and pitch (no sped-up audio)'] : []),
      ...(det.noExternalMusic ? ['Do not add external music or unrelated trending sounds — preserve original footage audio'] : []),
      ...(det.noAiVoice ? ['No AI voiceovers, AI narration, or cloned voices'] : []),
      ...(det.noExcessiveEffects ? ['Avoid excessive or distracting visual/sound effects'] : []),
      ...(det.neverMislabelAsGameplay ? ['Never mislabel non-gameplay or orchestra footage as gameplay'] : []),
      ...(det.noOtherTitleComparisons ? ['Do not compare with other franchise/publisher titles'] : []),
      ...(det.noExaggeratedHooks ? ['No exaggerated/misleading hooks, clickbait, rage bait, or unsupported claims'] : []),
      ...(det.noInventedHashtags ? ['Do not invent unapproved hashtags — use only brief-specified tags'] : []),
      ...(det.noLinksInCaptions ? ['Do not include URLs or links inside social captions'] : []),
      ...(det.noLeaksOrSpeculation ? ['No leaks, spoilers, or unconfirmed matchups/results'] : []),
      ...(det.requiresLogoWatermark ? ['Every exported clip must include the official campaign logo watermark'] : []),
      ...det.hardNoRestrictions,
    ],
    18
  );

  let mergedHashtags = filterTagList(
    det.noInventedHashtags ? [] : rawSocial.requiredHashtags,
    det.requiredHashtags,
    '#',
    excludedDisclosureLower
  ).filter((h) => findForbiddenTermViolations(h, det.forbiddenTerms).length === 0);
  if (det.requiredDisclosureHashtag) {
    const discLower = det.requiredDisclosureHashtag.toLowerCase();
    const rest = mergedHashtags.filter((h) => h.toLowerCase() !== discLower);
    const cappedRest =
      typeof det.maxAdditionalHashtags === 'number'
        ? rest.slice(0, det.maxAdditionalHashtags)
        : rest;
    mergedHashtags = [det.requiredDisclosureHashtag, ...cappedRest];
  }

  const captionLanguageOverride =
    det.captionLanguageOverride || rawSocial.captionLanguageOverride?.trim() || undefined;

  const ctaParts = dedupeStrings(
    [
      det.requiredCta,
      det.requiredCampaignLine ? `Mandatory line: "${det.requiredCampaignLine}"` : undefined,
      det.requiredDomain && det.requiredCta !== det.requiredDomain
        ? `Link/direct to: ${det.requiredDomain}`
        : undefined,
      det.noLinksInCaptions ? 'No links in captions' : undefined,
      det.requiredReleaseDate ? `Release date: ${det.requiredReleaseDate}` : undefined,
      rawSocial.ctaInstruction,
    ],
    5
  );
  const ctaInstruction = ctaParts.length > 0 ? ctaParts.join(' · ') : undefined;

  return {
    hasUserBrief: Boolean(cleanBrief),
    campaignGoal:
      rawPlan?.campaignGoal?.trim() ||
      (cleanBrief
        ? cleanBrief.slice(0, 180)
        : `Maximize short-form retention around ${fallbackTopics.slice(0, 2).join(' & ') || 'key moments'}.`),
    mustShowOnScreen: dedupeStrings(
      [
        ...(rawPlan?.mustShowOnScreen ?? []),
        ...(det.requiresProductInteraction
          ? ['Someone actively holding, trying on, demonstrating, or reacting to the featured product']
          : []),
        ...(det.requireEntityEventOnScreen
          ? ['Featured fighter/talent name and event name displayed clearly on screen']
          : []),
        ...(det.requiresLogoWatermark ? ['Official campaign logo watermark (supplied asset)'] : []),
      ],
      6
    ),
    mustIncludeTopics: dedupeStrings(rawPlan?.mustIncludeTopics ?? [], 6),
    forbiddenRules,
    hookAngles: dedupeStrings(rawPlan?.hookAngles ?? [], 5),
    editingDirectives: {
      preferredCropMode: crop as CropFocusMode | 'auto',
      preferredJumpCutPacing: pacing,
      preferredBgmVibe: bgm,
      preferredSfxMode: sfx,
      preferredSubtitleStyle: sub as SubtitleStylePreset | 'auto',
      ...(hexColor ? { highlightColor: hexColor } : {}),
      ...(minDur !== undefined ? { targetMinDurationSec: minDur } : {}),
      ...(maxDur !== undefined ? { targetMaxDurationSec: maxDur } : {}),
      preserveVoiceIntegrity: det.preserveVoiceIntegrity && rawDirs.preserveVoiceIntegrity !== false,
      ...(det.noExternalMusic ? { noExternalMusic: true } : {}),
      ...(det.noExcessiveEffects ? { noExcessiveEffects: true } : {}),
      ...(det.requiresLogoWatermark ? { requiresLogoWatermark: true } : {}),
      ...(det.requiresOriginalCommentary ? { requiresOriginalCommentary: true } : {}),
      ...(det.requiresProductInteraction ? { requiresProductInteraction: true } : {}),
      ...(det.requireEntityEventOnScreen ? { requireEntityEventOnScreen: true } : {}),
      ...(det.whiteOutlineText ? { whiteOutlineText: true } : {}),
      ...(det.protectProductAndFaceSafeZone ? { protectProductAndFaceSafeZone: true } : {}),
      ...(det.minUsAudiencePct !== undefined ? { minUsAudiencePct: det.minUsAudiencePct } : {}),
      ...(det.minEngagementPct !== undefined ? { minEngagementPct: det.minEngagementPct } : {}),
      ...(det.minPublicDays !== undefined ? { minPublicDays: det.minPublicDays } : {}),
    },
    socialTags: {
      tiktokMentions: filterTagList(rawSocial.tiktokMentions, det.tiktokMentions, '@'),
      reelsMentions: filterTagList(rawSocial.reelsMentions, det.reelsMentions, '@'),
      shortsMentions: filterTagList(rawSocial.shortsMentions, det.shortsMentions, '@'),
      ...(det.xMentions.length > 0 ? { xMentions: det.xMentions } : {}),
      ...(det.facebookMentions.length > 0 ? { facebookMentions: det.facebookMentions } : {}),
      requiredHashtags: mergedHashtags,
      bannedTags,
      ...(det.forbiddenTerms.length > 0 ? { forbiddenTerms: det.forbiddenTerms } : {}),
      ...(det.requiredBrandTerms.length > 0 ? { requiredBrandTerms: det.requiredBrandTerms } : {}),
      ...(det.requiredCampaignLine ? { requiredCampaignLine: det.requiredCampaignLine } : {}),
      ...(det.requiredDomain ? { requiredDomain: det.requiredDomain } : {}),
      ...(det.noLinksInCaptions ? { noLinksInCaptions: true } : {}),
      ...(det.approvedCopyOnly ? { approvedCopyOnly: true } : {}),
      ...(det.approvedLines.length > 0 ? { approvedLines: det.approvedLines } : {}),
      ...(det.approvedCaptions.length > 0 ? { approvedCaptions: det.approvedCaptions } : {}),
      ...(det.approvedCreators.length > 0 ? { approvedCreators: det.approvedCreators } : {}),
      ...(det.approvedPlatforms.length > 0 ? { approvedPlatforms: det.approvedPlatforms } : {}),
      ...(det.noInventedHashtags ? { noInventedHashtags: true } : {}),
      ...(captionLanguageOverride ? { captionLanguageOverride } : {}),
      ...(ctaInstruction ? { ctaInstruction } : {}),
      ...(det.requiredDisclosureHashtag ? { requiredDisclosureHashtag: det.requiredDisclosureHashtag } : {}),
      ...(det.disclosureOnOwnLine ? { disclosureOnOwnLine: true } : {}),
      ...(det.disclosureFirstHashtag ? { disclosureFirstHashtag: true } : {}),
      ...(typeof det.maxAdditionalHashtags === 'number'
        ? { maxAdditionalHashtags: det.maxAdditionalHashtags }
        : {}),
      ...(det.requiredReleaseDate ? { requiredReleaseDate: det.requiredReleaseDate } : {}),
      ...(det.requiredCta ? { requiredCta: det.requiredCta } : {}),
      ...(det.firstLineTagRequired ? { firstLineTagRequired: true } : {}),
      ...(det.optionalOfficialTags ? { optionalOfficialTags: true } : {}),
    },
  };
}

const BRIEF_PLAN_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    campaignGoal: { type: Type.STRING },
    mustShowOnScreen: { type: Type.ARRAY, items: { type: Type.STRING } },
    mustIncludeTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
    forbiddenRules: { type: Type.ARRAY, items: { type: Type.STRING } },
    hookAngles: { type: Type.ARRAY, items: { type: Type.STRING } },
    editingDirectives: {
      type: Type.OBJECT,
      properties: {
        preferredCropMode: { type: Type.STRING },
        preferredJumpCutPacing: { type: Type.STRING },
        preferredBgmVibe: { type: Type.STRING },
        preferredSfxMode: { type: Type.STRING },
        preferredSubtitleStyle: { type: Type.STRING },
        highlightColor: { type: Type.STRING },
        targetMinDurationSec: { type: Type.NUMBER },
        targetMaxDurationSec: { type: Type.NUMBER },
        preserveVoiceIntegrity: { type: Type.BOOLEAN },
      },
      required: ['preferredCropMode', 'preferredJumpCutPacing', 'preserveVoiceIntegrity'],
    },
    socialTags: {
      type: Type.OBJECT,
      properties: {
        tiktokMentions: { type: Type.ARRAY, items: { type: Type.STRING } },
        reelsMentions: { type: Type.ARRAY, items: { type: Type.STRING } },
        shortsMentions: { type: Type.ARRAY, items: { type: Type.STRING } },
        requiredHashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
        bannedTags: { type: Type.ARRAY, items: { type: Type.STRING } },
        captionLanguageOverride: { type: Type.STRING },
        ctaInstruction: { type: Type.STRING },
      },
      required: ['tiktokMentions', 'reelsMentions', 'shortsMentions', 'requiredHashtags', 'bannedTags'],
    },
  },
  required: [
    'campaignGoal',
    'mustShowOnScreen',
    'mustIncludeTopics',
    'forbiddenRules',
    'hookAngles',
    'editingDirectives',
    'socialTags',
  ],
};

function buildBriefInstructionGuidelines(): string {
  return `CONSIGNE / CAMPAIGN BRIEF STRUCTURING RULES (populate both "briefInterpretation" and "briefPlan"):
- "briefInterpretation": 2-4 sentence executive editorial & compliance plan covering clip selection, visual compliance, pacing/audio edits, and social caption/tag requirements.
- "briefPlan.campaignGoal": concise 1-sentence core goal of the clips/campaign.
- "briefPlan.mustShowOnScreen": concrete visual elements/products/subjects/faces required on screen (e.g. "Streamer facecam on top + gameplay on bottom" if gaming live clip, empty [] if none).
- "briefPlan.mustIncludeTopics": required themes, product names, talking points, or story beats to prioritize.
- "briefPlan.forbiddenRules": hard "DO NOT" rules (e.g., no blurred backgrounds, no generic gaming templates, banned topics, voice alteration bans, no raw reposts).
- "briefPlan.hookAngles": 3-5 specific viral clip/hook ideas tailored directly to BOTH the attached footage/transcript AND the consigne.
- "briefPlan.editingDirectives":
  * preferredCropMode: choose from ["auto", "ai-dynamic-focus", "split-screen", "pip-focus", "fit-blur", "auto-speaker", "center", "left-subject", "right-subject"] (use "split-screen" for streamer facecam + gameplay VODs; NEVER pick "fit-blur" if brief bans blurred backgrounds!)
  * preferredJumpCutPacing: choose from ["auto", "tight", "aggressive", "off"] (use "aggressive" for fast-paced gaming/viral edits, "tight" for dead-air pauses, "off" if brief wants natural continuous pacing)
  * preferredBgmVibe: choose from ["auto", "none", "upbeat-pop", "lofi-warm", "hype-beat", "cinematic-warm"] (MUST be "none" if brief bans external music or requires only original footage audio!)
  * preferredSfxMode: choose from ["auto", "none", "playful-viral", "dramatic-impact", "smart-ui", "subtle-clean"] (MUST be "none" if brief requires original audio only or bans SFX; "subtle-clean" if avoiding excessive effects)
  * preferredSubtitleStyle: choose from ["auto", "karaoke-pop", "bold-highlight", "clean", "minimal-caption"] (use "karaoke-pop" for dynamic white-and-yellow viral captions)
  * highlightColor: optional high-contrast #RRGGBB accent color matching the brief vibe (use "#FACC15" for white-and-yellow gaming/viral captions)
  * targetMinDurationSec / targetMaxDurationSec: numeric clip duration bounds if implied or stated in brief (e.g. 15 and 45; ignore opening hook window like "first 1-3 seconds")
  * preserveVoiceIntegrity: true unless brief asks to alter/speed up speech
- "briefPlan.socialTags":
  * tiktokMentions, reelsMentions, shortsMentions: exact @handles from brief (if general @handle without platform restriction, include on all three!)
  * requiredHashtags: ONLY required hashtags — if brief says "Use one of these disclosure hashtags: #Ad, #Advertisement, #Sponsored", put ONLY "#Ad" (not all three!)
  * bannedTags: exact @handles, #hashtags, or names explicitly forbidden ("DO NOT tag ...")
  * captionLanguageOverride: language name if brief mandates a specific language for content/captions/text (e.g. "English")
  * ctaInstruction: required call-to-action, confirmed release date, and FTC disclosure placement rule if present in brief.`;
}

export async function analyzeVideoContent(params: {
  projectId: string;
  title: string;
  brief?: string;
  metadata: VideoMetadata;
  transcript: TranscriptSegment[];
  scenes: SceneKeyframe[];
  customCategories: CategoryConfig[];
  sources?: ProjectSourceVideo[];
}): Promise<ContentAnalysis> {
  const { projectId, title, brief, metadata, transcript, scenes, customCategories, sources } = params;
  const allCategories = getAllCategories(customCategories);
  const ai = getGeminiClient();

  const categoryCatalogText = allCategories
    .map((c) => `- id: "${c.id}" | name: "${c.name}" | description: ${c.description}`)
    .join('\n');

  const isMultiSource = Boolean(sources && sources.length > 1);
  let formattedTranscript = '';
  if (isMultiSource && sources) {
    formattedTranscript = sources
      .map((src) => {
        const lines = (src.transcript ?? []).map(
          (s) => `[${s.start.toFixed(1)}s - ${s.end.toFixed(1)}s] ${s.speaker}: ${s.text}`
        );
        return `=== SOURCE CLIP #${src.index}: "${src.filename}" (${(src.metadata?.duration ?? 0).toFixed(1)}s) ===\n${
          lines.join('\n') || '(No spoken dialogue detected in this clip — check visual keyframes)'
        }`;
      })
      .join('\n\n');
  } else {
    const transcriptLines = transcript.map(
      (s) => `[${s.start.toFixed(1)}s - ${s.end.toFixed(1)}s] ${s.speaker}: ${s.text}`
    );
    formattedTranscript = transcriptLines.join('\n');
    if (formattedTranscript.length > 120000 && transcriptLines.length > 200) {
      const stride = Math.ceil(formattedTranscript.length / 110000);
      const sampled = transcriptLines.filter(
        (_, idx) => idx < 40 || idx >= transcriptLines.length - 40 || idx % stride === 0
      );
      formattedTranscript = sampled.join('\n');
    }
  }

  // Include real extracted scene keyframes across all source clips so the model sees every clip's visuals
  const parts: Array<
    { inlineData: { mimeType: string; data: string } } | { text: string }
  > = [];

  const scenesDir = resolveSafePath(PROJECTS_DIR, projectId, 'scenes');
  const selectedScenes = isMultiSource ? scenes.slice(0, 10) : scenes.slice(0, 4);
  for (const scene of selectedScenes) {
    const filename = scene.thumbnailUrl.split('/').pop();
    if (filename) {
      const framePath = resolveSafePath(scenesDir, filename);
      if (fs.existsSync(framePath)) {
        if (isMultiSource && scene.sourceIndex !== undefined) {
          parts.push({
            text: `Keyframe from Source Clip #${scene.sourceIndex} (${scene.sourceFilename || 'clip'}) at ${scene.timestamp.toFixed(1)}s:`,
          });
        }
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: fs.readFileSync(framePath).toString('base64'),
          },
        });
      }
    }
  }

  const cleanBrief = brief?.trim() || '';
  const briefSection = cleanBrief
    ? `\nUSER CONSIGNE / CAMPAIGN BRIEF (MANDATORY — extract every rule, edit preference, and social tag):\n"""\n${cleanBrief}\n"""\n`
    : '\nUSER CONSIGNE / CAMPAIGN BRIEF: (None provided — infer optimal viral short-form strategy, hook angles, editing directives, and hashtag strategy automatically from video content and visuals.)\n';

  const sourceInventoryNote =
    isMultiSource && sources
      ? `\nMULTI-CLIP REMIX PROJECT (${sources.length} raw source videos to mix & match):\n${sources
          .map(
            (s) =>
              `- Clip #${s.index}: "${s.filename}" (${(s.metadata?.duration ?? 0).toFixed(1)}s, ${s.metadata?.width ?? 0}x${s.metadata?.height ?? 0})`
          )
          .join('\n')}\n`
      : '';

  parts.push({
    text: `You are the Content Understanding, Category Classification & Campaign Consigne Strategist Agent for a local AI video clipping studio.
Analyze the video title, user creative brief (consigne), technical metadata, scene frames, and timestamped transcript below.

Video Title: "${title}"
Total Footage Duration: ${metadata.duration.toFixed(1)}s | Resolution: ${metadata.width}x${metadata.height} | FPS: ${metadata.fps}
${sourceInventoryNote}${briefSection}
Supported Categories:
${categoryCatalogText}

Available Editing Profiles: ${VALID_PROFILES.join(', ')}

Rules:
1. Automatically determine the primary category AND any relevant secondary categories (with confidence 0-100).
2. Support mixed-category content honestly: never force a video into a single category if multiple domains apply; set isMixedContent=true and explain in uncertaintyNotes if classification spans multiple themes or is ambiguous.
3. Recommend the most suitable editing profile from the list, aligning with BOTH the video's true nature AND the user's consigne (never forcing flashy effects onto serious or educational material unless requested).
4. Detect primary spoken language and format (e.g., Multi-Clip Brand Campaign Remix, Two-Person Podcast, Solo Tutorial, Keynote Talk, Gameplay Commentary, Travel Vlog).
5. ${buildBriefInstructionGuidelines()}

Transcript:
${formattedTranscript || '(No spoken dialogue detected — classify from visual frames and title)'}`,
  });

  const response = await withModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              primaryCategoryId: { type: Type.STRING },
              secondaryCategories: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    categoryId: { type: Type.STRING },
                    confidence: { type: Type.NUMBER },
                    rationale: { type: Type.STRING },
                  },
                  required: ['categoryId', 'confidence', 'rationale'],
                },
              },
              isMixedContent: { type: Type.BOOLEAN },
              uncertaintyNotes: { type: Type.STRING },
              mainTopics: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              targetAudience: { type: Type.STRING },
              detectedLanguage: { type: Type.STRING },
              languageCode: { type: Type.STRING },
              videoFormat: { type: Type.STRING },
              recommendedProfile: { type: Type.STRING },
              emotionalArc: { type: Type.STRING },
              structureNotes: { type: Type.STRING },
              briefInterpretation: { type: Type.STRING },
              briefPlan: BRIEF_PLAN_SCHEMA,
            },
            required: [
              'primaryCategoryId',
              'secondaryCategories',
              'isMixedContent',
              'uncertaintyNotes',
              'mainTopics',
              'targetAudience',
              'detectedLanguage',
              'languageCode',
              'videoFormat',
              'recommendedProfile',
              'emotionalArc',
              'structureNotes',
              'briefInterpretation',
              'briefPlan',
            ],
          },
        },
      }),
    'content-understanding'
  );

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    primaryCategoryId: string;
    secondaryCategories: Array<{ categoryId: string; confidence: number; rationale: string }>;
    isMixedContent: boolean;
    uncertaintyNotes: string;
    mainTopics: string[];
    targetAudience: string;
    detectedLanguage: string;
    languageCode: string;
    videoFormat: string;
    recommendedProfile: string;
    emotionalArc: string;
    structureNotes: string;
    briefInterpretation?: string;
    briefPlan?: Partial<BriefAnalysisPlan>;
  };

  const primaryCat = findCategoryByIdOrName(parsed.primaryCategoryId || 'general', customCategories);
  const recommendedProfile = VALID_PROFILES.includes(parsed.recommendedProfile as EditingProfileId)
    ? (parsed.recommendedProfile as EditingProfileId)
    : primaryCat.defaultEditingProfile;

  const secondaryMap = new Map<
    string,
    { categoryId: string; categoryName: string; confidence: number; rationale: string }
  >();
  for (const sc of parsed.secondaryCategories || []) {
    const matched = findCategoryByIdOrName(sc.categoryId, customCategories);
    if (matched.id === primaryCat.id) continue;
    const rawConf = typeof sc.confidence === 'number' && Number.isFinite(sc.confidence) ? sc.confidence : 0;
    const normalizedConf = rawConf > 0 && rawConf <= 1 ? Math.round(rawConf * 100) : Math.round(rawConf);
    const confidence = Math.max(0, Math.min(100, normalizedConf));
    const rationale = (sc.rationale || '').trim();
    const existing = secondaryMap.get(matched.id);
    if (!existing) {
      secondaryMap.set(matched.id, {
        categoryId: matched.id,
        categoryName: matched.name,
        confidence,
        rationale,
      });
    } else {
      existing.confidence = Math.max(existing.confidence, confidence);
      if (rationale && !existing.rationale.includes(rationale)) {
        existing.rationale = existing.rationale ? `${existing.rationale} ${rationale}` : rationale;
      }
    }
  }
  const secondaryCategories = Array.from(secondaryMap.values());

  const mainTopics = Array.isArray(parsed.mainTopics) ? parsed.mainTopics.slice(0, 8) : [];

  return {
    primaryCategoryId: primaryCat.id,
    primaryCategoryName: primaryCat.name,
    secondaryCategories,
    isMixedContent: Boolean(parsed.isMixedContent || secondaryCategories.length > 0),
    uncertaintyNotes: parsed.uncertaintyNotes || 'High confidence classification.',
    mainTopics,
    targetAudience: parsed.targetAudience || 'General short-form viewers',
    detectedLanguage: parsed.detectedLanguage || 'English',
    languageCode: parsed.languageCode || transcript[0]?.language || 'en',
    videoFormat: parsed.videoFormat || 'Long-form Video',
    recommendedProfile,
    emotionalArc: parsed.emotionalArc || 'Steady informational pacing',
    structureNotes: parsed.structureNotes || 'Structured spoken segments',
    briefInterpretation: parsed.briefInterpretation?.trim() || undefined,
    briefPlan: normalizeBriefPlan(parsed.briefPlan, cleanBrief, mainTopics),
    userOverriddenCategory: false,
  };
}

/**
 * Re-synthesizes structured briefInterpretation, briefPlan (rules, edits, social tags, hook angles)
 * whenever the user updates or pastes a new AI Consigne / Campaign Brief in Content Analysis.
 */
export async function reanalyzeProjectBrief(params: {
  project: ProjectRecord;
  brief: string;
  primaryCategoryName: string;
  recommendedProfile: EditingProfileId;
}): Promise<{
  briefInterpretation: string;
  briefPlan: BriefAnalysisPlan;
  suggestedProfile?: EditingProfileId;
}> {
  const { project, brief, primaryCategoryName, recommendedProfile } = params;
  const cleanBrief = brief.trim();
  const analysis = project.analysis;
  const topics = analysis?.mainTopics ?? [];

  if (!cleanBrief) {
    const emptyPlan = normalizeBriefPlan(undefined, '', topics);
    return {
      briefInterpretation:
        'No custom campaign brief provided — selecting highlights purely on hook strength, standalone narrative payoff, and adaptive framing.',
      briefPlan: emptyPlan,
    };
  }

  const ai = getGeminiClient();
  const transcriptSnippet = (project.transcript ?? [])
    .slice(0, 60)
    .map((t) => `[${t.start.toFixed(1)}s] ${t.speaker}: ${t.text}`)
    .join('\n')
    .slice(0, 12000);

  const response = await withModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: `You are the Senior AI Campaign Consigne & Short-Form Editorial Strategist.
A creator updated the AI Consigne / Campaign Brief for an analyzed video project.
Synthesize a clear, enforceable structured plan covering clip selection, compliance rules, editing directives, and platform social tagging.

Project Title: "${project.title}"
Category: ${primaryCategoryName} | Current Editing Profile: ${recommendedProfile}
Detected Language: ${analysis?.detectedLanguage ?? 'English'}
Topics: ${topics.join(', ') || 'General'}
Multi-Clip Sources: ${project.sources?.length ?? 1}

UPDATED USER CONSIGNE / CAMPAIGN BRIEF:
"""
${cleanBrief}
"""

Available Editing Profiles: ${VALID_PROFILES.join(', ')}

${buildBriefInstructionGuidelines()}
Also output "suggestedProfile" from [${VALID_PROFILES.join(', ')}] matching the updated consigne (or keep "${recommendedProfile}").

Transcript Context:
${transcriptSnippet || '(Visual-first footage)'}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              briefInterpretation: { type: Type.STRING },
              suggestedProfile: { type: Type.STRING },
              briefPlan: BRIEF_PLAN_SCHEMA,
            },
            required: ['briefInterpretation', 'briefPlan'],
          },
        },
      }),
    'brief-reanalysis'
  );

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    briefInterpretation?: string;
    suggestedProfile?: string;
    briefPlan?: Partial<BriefAnalysisPlan>;
  };

  const suggestedProfile = VALID_PROFILES.includes(parsed.suggestedProfile as EditingProfileId)
    ? (parsed.suggestedProfile as EditingProfileId)
    : undefined;

  return {
    briefInterpretation:
      parsed.briefInterpretation?.trim() ||
      `Campaign strategy aligned to brief: ${cleanBrief.slice(0, 180)}`,
    briefPlan: normalizeBriefPlan(parsed.briefPlan, cleanBrief, topics),
    suggestedProfile,
  };
}
