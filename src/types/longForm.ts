import type { CommentStrategy } from './studio';

export type LongFormStatus =
  | 'draft'
  | 'queued'
  | 'planning'
  | 'retention_planning'
  | 'researching'
  | 'scripting'
  | 'storyboarding'
  | 'retention_scoring'
  | 'producing_audio'
  | 'producing_visuals'
  | 'rendering_scenes'
  | 'assembling'
  | 'qc_checking'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type LongFormVisualStyle =
  | 'auto'
  | 'documentary'
  | 'cinematic'
  | 'educational'
  | 'storytelling'
  | 'minimalist'
  | 'motion-graphics'
  | 'historical'
  | 'news';

export type VisualAssetMethod =
  | 'editorial-graphic'
  | 'chart-diagram'
  | 'timeline-card'
  | 'quote-slide'
  | 'comfyui-image'
  | 'user-asset';

export type LongFormCameraMotion =
  | 'zoom-in'
  | 'zoom-out'
  | 'pan-left'
  | 'pan-right'
  | 'static';

export type LongFormTransition = 'dissolve' | 'fade' | 'cut';

export type SceneImageTransition =
  | 'fade'
  | 'dissolve'
  | 'smoothleft'
  | 'smoothright'
  | 'wipeleft'
  | 'wiperight'
  | 'circleopen'
  | 'circlecrop';

export interface SceneVisualBeat {
  id: string;
  captionText: string;
  searchQuery: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  transition: SceneImageTransition;
  cameraMotion: LongFormCameraMotion;
  imageUrl: string | null;
  imagePath?: string | null;
  sourceCredit?: string | null;
}

export type LongFormBgmMood =
  | 'auto'
  | 'none'
  | 'lofi-warm'
  | 'cinematic-warm'
  | 'upbeat-pop'
  | 'hype-beat';

export type LongFormAspectRatio = '16:9' | '9:16';
export type LongFormResolution = '1920x1080' | '1280x720' | '1080x1920';

export type LongFormVoiceName = 'Kore' | 'Charon' | 'Puck' | 'Fenrir' | 'Zephyr';

export type VoiceEmotionTone =
  | 'auto'
  | 'warm-storyteller'
  | 'dramatic-suspense'
  | 'inspiring-epic'
  | 'conversational-friendly'
  | 'calm-reflective'
  | 'energetic-viral'
  | 'journalistic-serious';

export const VOICE_EMOTION_PRESETS: ReadonlyArray<{
  id: VoiceEmotionTone;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (Follow Story Sentiment)',
    description: 'Adapts emotion per scene—curiosity, warmth, suspense, awe, and heartfelt payoff.',
  },
  {
    id: 'warm-storyteller',
    label: 'Warm & Human Storyteller',
    description: 'Empathetic, intimate, natural pauses and genuine human warmth.',
  },
  {
    id: 'dramatic-suspense',
    label: 'Dramatic & Suspenseful',
    description: 'Hushed intrigue, emotional tension, and impactful pauses.',
  },
  {
    id: 'inspiring-epic',
    label: 'Inspiring & Passionate',
    description: 'Rising emotion, heartfelt conviction, and moving climax.',
  },
  {
    id: 'conversational-friendly',
    label: 'Conversational & Friendly',
    description: 'Relaxed, relatable real-person voice like speaking to a friend.',
  },
  {
    id: 'calm-reflective',
    label: 'Calm & Reflective',
    description: 'Gentle, thoughtful pacing with soft emotional depth.',
  },
  {
    id: 'energetic-viral',
    label: 'Energetic & Engaging',
    description: 'Lively hook, expressive inflection, and dynamic rhythm.',
  },
  {
    id: 'journalistic-serious',
    label: 'Serious & Authoritative',
    description: 'Grounded, trustworthy, composed documentary gravitas.',
  },
];

export type NarrationLanguageCode =
  | 'en'
  | 'fr'
  | 'ar'
  | 'ar-TN'
  | 'ar-EG'
  | 'ar-SA'
  | 'ar-LB'
  | 'ar-MA'
  | 'es'
  | 'de'
  | 'it'
  | 'pt';

export interface NarrationLanguageOption {
  code: NarrationLanguageCode;
  label: string;
  nativeLabel: string;
  rtl: boolean;
  defaultWpm: number;
  recommendedVoice: LongFormVoiceName;
  dialectNote: string;
  geminiTtsSupported: boolean;
}

export const SUPPORTED_NARRATION_LANGUAGES: ReadonlyArray<NarrationLanguageOption> = [
  {
    code: 'en',
    label: 'English',
    nativeLabel: 'English',
    rtl: false,
    defaultWpm: 140,
    recommendedVoice: 'Charon',
    dialectNote: 'Neutral natural documentary / YouTube narration',
    geminiTtsSupported: true,
  },
  {
    code: 'fr',
    label: 'French',
    nativeLabel: 'Français',
    rtl: false,
    defaultWpm: 135,
    recommendedVoice: 'Kore',
    dialectNote: 'Standard clear French studio narration',
    geminiTtsSupported: true,
  },
  {
    code: 'ar',
    label: 'Arabic (MSA)',
    nativeLabel: 'العربية الفصحى',
    rtl: true,
    defaultWpm: 120,
    recommendedVoice: 'Charon',
    dialectNote: 'Clear Modern Standard Arabic with RTL subtitle shaping',
    geminiTtsSupported: true,
  },
  {
    code: 'ar-TN',
    label: 'Arabic (Tunisian Dialect)',
    nativeLabel: 'الدارجة التونسية',
    rtl: true,
    defaultWpm: 125,
    recommendedVoice: 'Puck',
    dialectNote: 'Natural, expressive Tunisian Arabic (Derja) with warm human storytelling',
    geminiTtsSupported: true,
  },
  {
    code: 'ar-EG',
    label: 'Arabic (Egyptian Dialect)',
    nativeLabel: 'العامية المصرية',
    rtl: true,
    defaultWpm: 128,
    recommendedVoice: 'Puck',
    dialectNote: 'Warm, lively Egyptian Arabic phrasing with natural conversational flow',
    geminiTtsSupported: true,
  },
  {
    code: 'ar-SA',
    label: 'Arabic (Gulf Dialect)',
    nativeLabel: 'اللهجة الخليجية',
    rtl: true,
    defaultWpm: 122,
    recommendedVoice: 'Charon',
    dialectNote: 'Authentic Gulf Arabic cadence with rich, grounded warmth',
    geminiTtsSupported: true,
  },
  {
    code: 'ar-LB',
    label: 'Arabic (Levantine Dialect)',
    nativeLabel: 'اللهجة الشامية',
    rtl: true,
    defaultWpm: 126,
    recommendedVoice: 'Zephyr',
    dialectNote: 'Soft, melodic Levantine Arabic with heartfelt human expression',
    geminiTtsSupported: true,
  },
  {
    code: 'ar-MA',
    label: 'Arabic (Moroccan Dialect)',
    nativeLabel: 'الدارجة المغربية',
    rtl: true,
    defaultWpm: 124,
    recommendedVoice: 'Kore',
    dialectNote: 'Authentic Moroccan Darija storytelling with natural rhythm',
    geminiTtsSupported: true,
  },
  {
    code: 'es',
    label: 'Spanish',
    nativeLabel: 'Español',
    rtl: false,
    defaultWpm: 138,
    recommendedVoice: 'Kore',
    dialectNote: 'Neutral international Spanish narration',
    geminiTtsSupported: true,
  },
  {
    code: 'de',
    label: 'German',
    nativeLabel: 'Deutsch',
    rtl: false,
    defaultWpm: 130,
    recommendedVoice: 'Fenrir',
    dialectNote: 'Crisp documentary German narration',
    geminiTtsSupported: true,
  },
  {
    code: 'it',
    label: 'Italian',
    nativeLabel: 'Italiano',
    rtl: false,
    defaultWpm: 135,
    recommendedVoice: 'Zephyr',
    dialectNote: 'Warm expressive Italian storytelling',
    geminiTtsSupported: true,
  },
  {
    code: 'pt',
    label: 'Portuguese',
    nativeLabel: 'Português',
    rtl: false,
    defaultWpm: 135,
    recommendedVoice: 'Kore',
    dialectNote: 'Clear natural Portuguese narration',
    geminiTtsSupported: true,
  },
];

export const LONG_FORM_VOICES: ReadonlyArray<{
  name: LongFormVoiceName;
  tone: string;
  recommendedFor: string;
}> = [
  { name: 'Charon', tone: 'Deep, authoritative, warm', recommendedFor: 'Documentary & history' },
  { name: 'Kore', tone: 'Clear, articulate, balanced', recommendedFor: 'Educational & explainers' },
  { name: 'Puck', tone: 'Energetic, engaging, lively', recommendedFor: 'Storytelling & commentary' },
  { name: 'Fenrir', tone: 'Bold, resonant, dramatic', recommendedFor: 'Deep dives & suspense' },
  { name: 'Zephyr', tone: 'Calm, smooth, intimate', recommendedFor: 'Essays & lifestyle' },
];

export const LONG_FORM_VISUAL_STYLES: ReadonlyArray<{
  id: LongFormVisualStyle;
  label: string;
  description: string;
}> = [
  { id: 'auto', label: 'Auto (Smart Match)', description: 'Matches artwork & pacing to your topic' },
  { id: 'documentary', label: 'Documentary', description: 'Editorial photography feel, archival plates, deep slate' },
  { id: 'cinematic', label: 'Cinematic Essay', description: 'Atmospheric gradients, high-contrast film framing' },
  { id: 'educational', label: 'Educational / Explainer', description: 'Structured diagrams, stat bars, clean visual cards' },
  { id: 'storytelling', label: 'Storytelling', description: 'Warm narrative scenes, quote highlights, expressive rhythm' },
  { id: 'minimalist', label: 'Minimalist Studio', description: 'Refined typography, generous negative space' },
  { id: 'motion-graphics', label: 'Motion Graphics', description: 'Data-forward charts, timelines, kinetic callouts' },
  { id: 'historical', label: 'Historical Archive', description: 'Parchment/sepia-gold accents, chronological timelines' },
  { id: 'news', label: 'News & Briefing', description: 'Sharp broadcast lower-thirds, crisp data cards' },
];

export type RetentionStrategyId =
  | 'auto'
  | 'mystery'
  | 'science'
  | 'history'
  | 'psychology'
  | 'gaming'
  | 'documentary'
  | 'educational'
  | 'ugc-story';

export type RetentionTechniqueId =
  | 'curiosity-gap'
  | 'open-loops'
  | 'strong-hooks'
  | 'story-escalation'
  | 'pattern-interrupts'
  | 'micro-reveals'
  | 'information-gaps'
  | 'emotional-connection'
  | 'visual-storytelling'
  | 'strategic-pacing'
  | 'payoff'
  | 'seamless-transitions';

export const RETENTION_STRATEGIES: ReadonlyArray<{
  id: RetentionStrategyId;
  label: string;
  description: string;
  coreLevers: string[];
}> = [
  {
    id: 'auto',
    label: 'Auto (Match Topic)',
    description: 'Selects the best channel retention formula for your topic and format.',
    coreLevers: ['Adaptive pacing', 'Story-driven curiosity', 'Grounded payoff'],
  },
  {
    id: 'mystery',
    label: 'Mystery & Unexplained',
    description: 'Suspense, clues, theories, contradictions, and delayed revelations.',
    coreLevers: ['Clue drops', 'Conflicting evidence', 'Delayed reveal'],
  },
  {
    id: 'science',
    label: 'Science & Space',
    description: 'Surprising questions, thought experiments, explanations, and escalating discoveries.',
    coreLevers: ['Thought experiments', 'Visual proof', 'Escalating scale'],
  },
  {
    id: 'history',
    label: 'History',
    description: 'Historical conflicts, forgotten details, unexpected consequences, and evidence.',
    coreLevers: ['Forgotten details', 'Turning points', 'Real consequences'],
  },
  {
    id: 'psychology',
    label: 'Psychology',
    description: 'Relatable situations, dilemmas, surprising explanations, and practical takeaways.',
    coreLevers: ['Human dilemmas', 'Mirror moments', 'Actionable insight'],
  },
  {
    id: 'gaming',
    label: 'Gaming Stories',
    description: 'High stakes, tactical turning points, rivalries, and climax payoff.',
    coreLevers: ['Stakes upfront', 'Rivalry tension', 'Climax replay'],
  },
  {
    id: 'documentary',
    label: 'Documentary',
    description: 'Human stakes, progressive discoveries, archival contrast, and resonant payoff.',
    coreLevers: ['Progressive clues', 'Emotional anchor', 'Synthesis ending'],
  },
  {
    id: 'educational',
    label: 'Educational & Explainer',
    description: 'Clear problem framing, intuitive visual models, and rewarding takeaways.',
    coreLevers: ['Clear promise', 'Visual diagrams', 'Step-by-step clarity'],
  },
  {
    id: 'ugc-story',
    label: 'Creator / UGC Story',
    description: 'Fast authentic hook, hands-on moment, genuine reaction, and tight payoff.',
    coreLevers: ['0–3s personal hook', 'Authentic reaction', 'Quick takeaway'],
  },
];

export const RETENTION_TECHNIQUES: ReadonlyArray<{
  id: RetentionTechniqueId;
  label: string;
  application: string;
}> = [
  { id: 'curiosity-gap', label: 'Curiosity gap', application: 'Introduce a question without immediately answering it.' },
  { id: 'open-loops', label: 'Open loops', application: 'Promise a relevant discovery later.' },
  { id: 'strong-hooks', label: 'Strong hooks', application: 'Start with the most intriguing element.' },
  { id: 'story-escalation', label: 'Story escalation', application: 'Increase stakes or complexity progressively.' },
  { id: 'pattern-interrupts', label: 'Pattern interrupts', application: 'Change visuals, sound or narrative rhythm.' },
  { id: 'micro-reveals', label: 'Micro-reveals', application: 'Deliver small discoveries throughout.' },
  { id: 'information-gaps', label: 'Information gaps', application: 'Give viewers a reason to seek the next piece of information.' },
  { id: 'emotional-connection', label: 'Emotional connection', application: 'Make viewers care about the people or outcome.' },
  { id: 'visual-storytelling', label: 'Visual storytelling', application: 'Show evidence instead of explaining everything.' },
  { id: 'strategic-pacing', label: 'Strategic pacing', application: 'Remove unnecessary pauses and repetition.' },
  { id: 'payoff', label: 'Payoff', application: 'Resolve the questions raised earlier.' },
  { id: 'seamless-transitions', label: 'Seamless transitions', application: 'Make each scene naturally lead into the next.' },
];

export interface RetentionTimelineBeat {
  phase: string;
  startSec: number;
  endSec: number;
  timeRangeLabel: string;
  purpose: string;
  techniques: RetentionTechniqueId[];
  patternInterruptNote: string;
}

export interface RetentionOpenLoop {
  id: string;
  question: string;
  openedAtLabel: string;
  resolvedAtLabel: string;
  payoffSummary: string;
}

export interface RetentionPlan {
  generatedAt: string;
  usedAi: boolean;
  strategyId: Exclude<RetentionStrategyId, 'auto'>;
  strategyLabel: string;
  format: 'long-form' | 'shorts' | 'gaming' | 'ugc';
  openingHook0to5s: string;
  coreCuriosityQuestion: string;
  stakesStatement: string;
  climaxAndPayoff: string;
  finalEngagementQuestion: string;
  editorialGuardrailNote: string;
  timelineBeats: RetentionTimelineBeat[];
  openLoops: RetentionOpenLoop[];
  miniRevelations: Array<{ timestampLabel: string; discovery: string }>;
  patternInterruptSchedule: Array<{ timestampLabel: string; shiftType: 'visual' | 'audio' | 'narrative'; action: string }>;
  techniqueChecklist: Array<{ id: RetentionTechniqueId; label: string; planNote: string; active: boolean }>;
  appliedLearnings: string[];
}

export interface SceneRetentionScoreBreakdown {
  curiosity: number; // 20%
  narrativeProgression: number; // 20%
  emotionalImpact: number; // 15%
  informationValue: number; // 15%
  visualInterest: number; // 10%
  pacing: number; // 10%
  connectionToNext: number; // 10%
}

export interface SceneRetentionScore {
  sceneId: string;
  overallScore: number;
  grade: 'A' | 'B' | 'C' | 'D';
  breakdown: SceneRetentionScoreBreakdown;
  strengths: string[];
  issues: string[];
  suggestions: string[];
  needsOptimization: boolean;
  scoredAt: string;
  usedAi: boolean;
}

export interface ProjectRetentionSummary {
  scoredAt: string;
  averageScore: number;
  lowestSceneScore: number;
  weakSceneCount: number;
  totalScenes: number;
  weakSceneIds: string[];
  topRecommendation: string;
}

export interface RetentionAnalyticsEntry {
  id: string;
  recordedAt: string;
  videoTitle: string;
  projectId?: string;
  format: 'long-form' | 'shorts' | 'gaming' | 'ugc';
  strategyId: Exclude<RetentionStrategyId, 'auto'>;
  durationSec: number;
  avgViewDurationSec: number;
  avgPercentageViewed: number;
  firstSecondsDropOffPct: number;
  rewatchMoment?: string;
  explanationDropNote?: string;
  shares: number;
  comments: number;
  notes?: string;
}

export interface RetentionLearningInsight {
  id: string;
  pattern: string;
  actionableRule: string;
  sourceEvidence: string;
  priority: 'high' | 'medium';
}

export interface RetentionLearningReport {
  updatedAt: string;
  entryCount: number;
  hasGrowthHubCurve: boolean;
  avgPercentageViewedAll: number | null;
  avgIntroDropPct: number | null;
  formatComparison: Array<{
    format: RetentionAnalyticsEntry['format'];
    count: number;
    avgPercentageViewed: number;
    avgIntroDropPct: number;
  }>;
  insights: RetentionLearningInsight[];
  promptDirectives: string[];
  entries: RetentionAnalyticsEntry[];
}

export interface PlannedChapterOutline {
  orderIndex: number;
  title: string;
  goal: string;
  keyBeats: string[];
  targetMinutes: number;
  targetWords: number;
  suggestedBgmMood: Exclude<LongFormBgmMood, 'auto'>;
}

export interface StoryContinuitySheet {
  protagonist?: string;
  outfit?: string;
  keyProps?: string;
  eraSetting?: string;
  cameraStyle?: string;
  visualNotes?: string;
}

export interface ExplicitSceneSpec {
  orderIndex: number;
  label: string;
  visualDescription: string;
  narrationText?: string;
}

export interface ParsedPromptDetection {
  suggestedTitle: string | null;
  targetDurationMinutes: number | null;
  aspectRatio: LongFormAspectRatio | null;
  resolution: LongFormResolution | null;
  visualStyle: LongFormVisualStyle | null;
  languageCode?: NarrationLanguageCode | null;
  voiceEmotion?: VoiceEmotionTone | null;
  burnSubtitles: boolean | null;
  shortsMode: boolean;
  lockVerbatim: boolean;
  explicitScenes: ExplicitSceneSpec[];
  explicitNarration: string | null;
  endingCta: string | null;
  continuitySheet: StoryContinuitySheet | null;
  detectedSummary: string[];
}

export interface VideoProjectPlan {
  workingTitle: string;
  subject: string;
  format: string;
  tone: string;
  resolvedVisualStyle: Exclude<LongFormVisualStyle, 'auto'>;
  targetAudience: string;
  languageCode: NarrationLanguageCode;
  targetDurationMinutes: number;
  targetWpm: number;
  totalTargetWords: number;
  chapters: PlannedChapterOutline[];
  visualThemePalette: {
    primaryHex: string;
    accentHex: string;
    surfaceHex: string;
  };
  isShortsMode?: boolean;
  lockVerbatim?: boolean;
  continuitySheet?: StoryContinuitySheet | null;
}

export interface ResearchSourceItem {
  title: string;
  uri: string;
}

export interface ResearchBrief {
  researchModeEnabled: boolean;
  summary: string;
  verifiedFacts: string[];
  keyChronology: Array<{ dateOrPhase: string; detail: string }>;
  researchedSources: ResearchSourceItem[];
  knowledgeDisclaimer: string;
  generatedAt: string;
}

export interface SceneVisualData {
  metrics?: Array<{ label: string; value: number; unit?: string }>;
  milestones?: Array<{ label: string; detail: string; active?: boolean }>;
  quoteText?: string;
  quoteAuthor?: string;
  badgeLabel?: string;
  accentHex?: string;
}

export type SubTaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface LongFormScene {
  id: string;
  projectId: string;
  chapterId: string;
  chapterIndex: number;
  orderIndex: number;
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
  audioStatus: SubTaskStatus;
  audioUrl: string | null;
  audioDurationSec: number;
  visualStatus: SubTaskStatus;
  visualAssetUrl: string | null;
  renderStatus: SubTaskStatus;
  renderUrl: string | null;
  visualBeats?: SceneVisualBeat[] | null;
  retentionScore?: SceneRetentionScore | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LongFormChapter {
  id: string;
  projectId: string;
  orderIndex: number;
  title: string;
  summary: string;
  scriptText: string;
  targetDurationSec: number;
  actualDurationSec: number;
  bgmMood: Exclude<LongFormBgmMood, 'auto'>;
  scriptStatus: SubTaskStatus;
  storyboardStatus: SubTaskStatus;
  assemblyStatus: SubTaskStatus;
  chapterVideoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LongFormAsset {
  id: string;
  projectId: string;
  filename: string;
  originalName: string;
  kind: 'image' | 'video';
  mimeType: string;
  url: string;
  createdAt: string;
}

export interface LongFormJob {
  id: string;
  projectId: string;
  stage: string;
  status: SubTaskStatus | 'paused' | 'cancelled';
  detail: string;
  startedAt: string;
  completedAt: string | null;
}

export interface LongFormQCReport {
  passed: boolean;
  checkedAt: string;
  totalDurationSec: number;
  expectedDurationSec: number;
  chapterCount: number;
  sceneCount: number;
  resolution: string;
  hasAudioStream: boolean;
  hasVideoStream: boolean;
  checks: Array<{
    name: string;
    status: 'pass' | 'warn' | 'fail';
    detail: string;
  }>;
}

export interface ChapterValidationItem {
  timestamp: string;
  seconds: number;
  title: string;
}

export interface ChapterValidationReport {
  passed: boolean;
  checkedAt: string;
  chapterCount: number;
  issues: string[];
  chapters: ChapterValidationItem[];
}

export type ThumbnailLayoutStyle =
  | 'impact-collage'
  | 'hero-split'
  | 'cinematic-duo'
  | 'bold-poster';

export interface ThumbnailRetentionTip {
  id: string;
  category: 'hook' | 'visual' | 'contrast' | 'curiosity' | 'readability';
  label: string;
  detail: string;
  status: 'pass' | 'tip' | 'warn';
}

export interface ThumbnailConcept {
  id: string;
  layout: ThumbnailLayoutStyle;
  caption: string;
  accentWord?: string;
  badgeText: string;
  emojis: string[];
  ctrScore: number;
  technique: string;
  rationale: string;
}

export interface ThumbnailInsights {
  ctrScore: number;
  activeLayout: ThumbnailLayoutStyle;
  activeCaption: string;
  activeBadge: string;
  activeAccentWord?: string;
  imageCount: number;
  wordCount: number;
  concepts: ThumbnailConcept[];
  tips: ThumbnailRetentionTip[];
  generatedAt: string;
}

export interface LongFormExportPack {
  youtubeTitle: string;
  alternativeTitles: string[];
  description: string;
  tags: string[];
  chaptersText: string;
  chapterValidation?: ChapterValidationReport;
  thumbnailText: string;
  thumbnailEmojis: string[];
  thumbnailBadge?: string;
  thumbnailInsights?: ThumbnailInsights | null;
  commentStrategy?: CommentStrategy | null;
  finalVideoUrl: string | null;
  thumbnailUrl: string | null;
  srtUrl: string | null;
  vttUrl: string | null;
  scriptMdUrl: string | null;
  metadataJsonUrl: string | null;
  reportJsonUrl: string | null;
  exportDir: string | null;
  fileSizeBytes: number;
}

export interface LongFormProject {
  id: string;
  title: string;
  prompt: string;
  languageCode: NarrationLanguageCode;
  voiceName: LongFormVoiceName;
  voiceEmotion?: VoiceEmotionTone;
  targetDurationMinutes: number;
  visualStyle: LongFormVisualStyle;
  aspectRatio: LongFormAspectRatio;
  resolution: LongFormResolution;
  bgmMood: LongFormBgmMood;
  researchMode: boolean;
  burnSubtitles: boolean;
  shortsMode?: boolean;
  lockVerbatim?: boolean;
  comfyuiUrl: string | null;
  ollamaUrl: string | null;
  status: LongFormStatus;
  currentStage: string;
  progress: number;
  stageMessage: string;
  errorMessage: string | null;
  plan: VideoProjectPlan | null;
  retentionStrategy?: RetentionStrategyId;
  retentionPlan?: RetentionPlan | null;
  retentionSummary?: ProjectRetentionSummary | null;
  research: ResearchBrief | null;
  qcReport: LongFormQCReport | null;
  exportPack: LongFormExportPack | null;
  finalVideoUrl: string | null;
  thumbnailUrl: string | null;
  actualDurationSec: number;
  createdAt: string;
  updatedAt: string;
}

export interface LongFormProjectDetail {
  project: LongFormProject;
  chapters: LongFormChapter[];
  scenes: LongFormScene[];
  assets: LongFormAsset[];
  jobs: LongFormJob[];
}

export interface SystemHardwareStats {
  cpuModel: string;
  cpuCores: number;
  loadAvg1m: number;
  ramTotalMb: number;
  ramFreeMb: number;
  ramUsedPct: number;
  diskTotalGb: number;
  diskFreeGb: number;
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  gpuName: string | null;
  gpuVramMb: number | null;
  ollamaAvailable: boolean;
  ollamaModels: string[];
  comfyuiAvailable: boolean;
  recommendedProfile: 'gpu-accelerated' | 'cpu-hybrid';
  recommendedProfileNote: string;
  checkedAt: string;
}
