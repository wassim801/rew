export type EditingProfileId =
  | 'Cinematic'
  | 'Podcast'
  | 'Educational'
  | 'Comedy'
  | 'Dynamic'
  | 'Minimal'
  | 'Gaming'
  | 'Travel';

export type SubtitleStylePreset = 'clean' | 'bold-highlight' | 'karaoke-pop' | 'minimal-caption';

export type CropFocusMode =
  | 'ai-dynamic-focus'
  | 'split-screen'
  | 'pip-focus'
  | 'auto-speaker'
  | 'center'
  | 'left-subject'
  | 'right-subject'
  | 'fit-blur';

export type JumpCutPacing = 'auto' | 'off' | 'tight' | 'aggressive';

export type CameraShotMotion =
  | 'snap-zoom-in'
  | 'smooth-zoom-in'
  | 'zoom-out-reveal'
  | 'rack-pan'
  | 'hold-punch';

export interface CameraFocusKeyframe {
  timeOffset: number;
  duration?: number;
  focusX: number;
  focusY: number;
  zoom: number;
  motion: CameraShotMotion;
  targetLabel: string;
  secondaryFocusX?: number;
  secondaryFocusY?: number;
  secondaryZoom?: number;
  secondaryLabel?: string;
}

export type BgmVibe = 'auto' | 'none' | 'upbeat-pop' | 'lofi-warm' | 'hype-beat' | 'cinematic-warm';

export type TransitionStyle = 'auto' | 'whip-slide' | 'zoom-punch' | 'dissolve' | 'flash-cut' | 'hard-cut';

export type CameraEnergy = 'auto' | 'calm' | 'dynamic' | 'viral-shake';

export type SfxMode =
  | 'auto'
  | 'none'
  | 'playful-viral'
  | 'dramatic-impact'
  | 'smart-ui'
  | 'subtle-clean';

export type ThumbnailVibeStyle =
  | 'auto'
  | 'viral-pop'
  | 'lifestyle-warm'
  | 'cinematic-editorial'
  | 'comedy-sticker'
  | 'tech-neon'
  | 'podcast-quote';

export type SfxCueType =
  | 'mouse-click'
  | 'clever-ding'
  | 'shock-boom'
  | 'buzz-zap'
  | 'whoosh-swish'
  | 'pop-bubble'
  | 'cash-sparkle'
  | 'riser-hit';

export type HookOverlayStyle =
  | 'auto'
  | 'kinetic-impact'
  | 'marker-highlight'
  | 'floating-badge'
  | 'blurred-callout';

export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface AudioAssetRecord {
  id: string;
  name: string;
  kind: 'bgm' | 'sfx';
  cueOrVibe?: string;
  filename: string;
  fileUrl: string;
  duration: number;
  createdAt: string;
}

export interface CriteriaWeights {
  hookStrength: number;
  standaloneContext: number;
  audienceInterest: number;
  emotionalOrInfoValue: number;
  contentCompleteness: number;
  audioVisualQuality: number;
}

export interface CategoryConfig {
  id: string;
  name: string;
  description: string;
  highlightStrategy: string;
  defaultEditingProfile: EditingProfileId;
  avoidEffects: boolean;
  criteriaWeights: CriteriaWeights;
  isCustom?: boolean;
}

export interface EditingProfileSpec {
  id: EditingProfileId;
  label: string;
  description: string;
  subtitlePreset: SubtitleStylePreset;
  highlightColorHex: string;
  allowDynamicZoom: boolean;
  fadeTransitionSec: number;
  cropMode: CropFocusMode;
  normalizeAudio: boolean;
  paceNote: string;
}

export interface VideoMetadata {
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  bitrate: number;
  fileSize: number;
  formatName: string;
  hasAudio: boolean;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker: string;
  language?: string;
  sourceIndex?: number;
  sourceFilename?: string;
}

export interface SceneKeyframe {
  timestamp: number;
  thumbnailUrl: string;
  sceneScore: number;
  sourceIndex?: number;
  sourceFilename?: string;
}

export interface ProjectSourceVideo {
  id: string;
  index: number;
  filename: string;
  sourceUrl: string;
  sourcePath?: string;
  audioPath?: string | null;
  metadata?: VideoMetadata | null;
  transcript?: TranscriptSegment[];
  scenes?: SceneKeyframe[];
}

export interface RemixSegment {
  id: string;
  sourceIndex: number;
  sourceFilename: string;
  startTime: number;
  endTime: number;
  role: 'hook' | 'story' | 'product' | 'payoff' | 'cutaway';
  visualNote?: string;
  sfxCue?: SfxCueType | 'none';
  isThumbnailFrame?: boolean;
  focusKeyframes?: CameraFocusKeyframe[];
}

export interface CategoryScore {
  categoryId: string;
  categoryName: string;
  confidence: number;
  rationale: string;
}

export type ApprovedPlatformKey = 'tiktok' | 'reels' | 'shorts' | 'x' | 'facebook';

export interface BriefSocialTagRules {
  tiktokMentions: string[];
  reelsMentions: string[];
  shortsMentions: string[];
  xMentions?: string[];
  facebookMentions?: string[];
  requiredHashtags: string[];
  bannedTags: string[];
  forbiddenTerms?: string[];
  requiredBrandTerms?: string[];
  requiredCampaignLine?: string;
  requiredDomain?: string;
  noLinksInCaptions?: boolean;
  approvedCopyOnly?: boolean;
  approvedLines?: string[];
  approvedCaptions?: string[];
  approvedCreators?: string[];
  approvedPlatforms?: ApprovedPlatformKey[];
  noInventedHashtags?: boolean;
  captionLanguageOverride?: string;
  ctaInstruction?: string;
  requiredDisclosureHashtag?: string;
  disclosureOnOwnLine?: boolean;
  disclosureFirstHashtag?: boolean;
  maxAdditionalHashtags?: number;
  requiredReleaseDate?: string;
  requiredCta?: string;
  firstLineTagRequired?: boolean;
  optionalOfficialTags?: boolean;
}

export interface BriefEditingDirectives {
  preferredCropMode?: CropFocusMode | 'auto';
  preferredJumpCutPacing?: JumpCutPacing;
  preferredBgmVibe?: BgmVibe;
  preferredSfxMode?: SfxMode;
  preferredSubtitleStyle?: SubtitleStylePreset | 'auto';
  highlightColor?: string;
  targetMinDurationSec?: number;
  targetMaxDurationSec?: number;
  preserveVoiceIntegrity: boolean;
  noExternalMusic?: boolean;
  noExcessiveEffects?: boolean;
  requiresLogoWatermark?: boolean;
  requiresOriginalCommentary?: boolean;
  requiresProductInteraction?: boolean;
  requireEntityEventOnScreen?: boolean;
  whiteOutlineText?: boolean;
  protectProductAndFaceSafeZone?: boolean;
  minUsAudiencePct?: number;
  minEngagementPct?: number;
  minPublicDays?: number;
}

export interface BriefAnalysisPlan {
  hasUserBrief: boolean;
  campaignGoal: string;
  mustShowOnScreen: string[];
  mustIncludeTopics: string[];
  forbiddenRules: string[];
  hookAngles: string[];
  editingDirectives: BriefEditingDirectives;
  socialTags: BriefSocialTagRules;
}

export interface ContentAnalysis {
  primaryCategoryId: string;
  primaryCategoryName: string;
  secondaryCategories: CategoryScore[];
  isMixedContent: boolean;
  uncertaintyNotes: string;
  mainTopics: string[];
  targetAudience: string;
  detectedLanguage: string;
  languageCode: 'en' | 'fr' | 'ar' | string;
  videoFormat: string;
  recommendedProfile: EditingProfileId;
  emotionalArc: string;
  structureNotes: string;
  briefInterpretation?: string;
  briefPlan?: BriefAnalysisPlan;
  userOverriddenCategory?: boolean;
}

export interface HighlightScoreBreakdown {
  hookStrength: number;
  standaloneContext: number;
  audienceInterest: number;
  emotionalOrInfoValue: number;
  contentCompleteness: number;
  audioVisualQuality: number;
  totalScore: number;
}

export interface QualityCheckItem {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface QualityControlReport {
  passed: boolean;
  checkedAt: string;
  checks: QualityCheckItem[];
  fixableIssues: string[];
  autoRegenerated: boolean;
}

export interface PlatformSocialCopy {
  title: string;
  description: string;
  hashtags: string[];
}

export interface ExportPlatformPack {
  tiktok: PlatformSocialCopy;
  reels: PlatformSocialCopy;
  shorts: PlatformSocialCopy;
  x?: PlatformSocialCopy;
  facebook?: PlatformSocialCopy;
}

export interface BriefComplianceCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface BriefComplianceAudit {
  passed: boolean;
  score: number;
  checkedAt: string;
  summary: string;
  recommendedPlatform?: 'TikTok' | 'Instagram Reels' | 'YouTube Shorts' | 'X' | 'Facebook Reels';
  checks: BriefComplianceCheck[];
  readyToPost: ExportPlatformPack;
}

export interface HookEvaluation {
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  formula: string;
  openingExcerpt: string;
  strengths: string[];
  weaknesses: string[];
  suggestedHooks: string[];
}

export interface TitlePackageAudit {
  score: number;
  duplicationOverlap: number;
  titleLength: number;
  coverWordCount: number;
  issues: string[];
  improvedTitle?: string;
  improvedCoverText?: string;
}

export type EditDecisionAction = 'keep' | 'cut-dead-air' | 'zoom-punch' | 'preserve-reaction';

export interface EditDecisionItem {
  id: string;
  startOffset: number;
  endOffset: number;
  duration: number;
  action: EditDecisionAction;
  reason: string;
  enabled: boolean;
}

export interface EditDecisionPlan {
  generatedAt: string;
  deadAirSec: number;
  cutCount: number;
  punchCount: number;
  decisions: EditDecisionItem[];
}

export interface HighlightYoutubeIntelligence {
  evaluatedAt: string;
  hookEvaluation: HookEvaluation;
  packageAudit: TitlePackageAudit;
  editDecisionPlan: EditDecisionPlan;
  seoSuggestions: {
    targetQueries: string[];
    tags: string[];
  };
}

export type CommentTechniqueId =
  | 'unanswered-question'
  | 'forced-choice'
  | 'prediction'
  | 'belief-challenge'
  | 'notice-detail'
  | 'personal-experience'
  | 'respectful-debate';

export type CommentPlacementSlot = 'opening' | 'middle' | 'ending';

export interface CommentQuestionScore {
  relevance: number;
  simplicity: number;
  discussionPotential: number;
  totalScore: number;
  antiBaitPassed: boolean;
}

export interface CommentQuestionCandidate {
  id: string;
  text: string;
  technique: CommentTechniqueId;
  techniqueLabel: string;
  placement: CommentPlacementSlot;
  momentTimestamp?: string;
  momentNote: string;
  rationale: string;
  scores: CommentQuestionScore;
  similarityScore?: number;
  similarityWarning?: boolean;
}

export interface CommentPlatformPrompts {
  tiktok: string;
  youtube: string;
  instagram: string;
  x?: string;
  facebook?: string;
}

export interface CommentDebatableMoment {
  timestamp: string;
  summary: string;
  suggestedTechnique: CommentTechniqueId;
}

export interface CommentStrategy {
  generatedAt: string;
  usedAi: boolean;
  topicAngle: string;
  antiBaitChecked: boolean;
  debatableMoments: CommentDebatableMoment[];
  candidates: CommentQuestionCandidate[];
  placementPlan: {
    opening: CommentQuestionCandidate;
    middle: CommentQuestionCandidate;
    ending: CommentQuestionCandidate;
  };
  pinnedComment: string;
  platformPrompts: CommentPlatformPrompts;
  avoidedRepetitionCount: number;
}

export interface FutureVideoIdea {
  title: string;
  format: 'shorts' | 'long-form';
  sourceQuestion: string;
  hookAngle: string;
  rationale: string;
}

export interface HighlightRecord {
  id: string;
  projectId: string;
  startTime: number;
  endTime: number;
  duration: number;
  title: string;
  hookHeadline?: string;
  hookStyle?: HookOverlayStyle;
  description: string;
  categoryId: string;
  categoryName: string;
  secondaryCategoryName: string | null;
  selectionExplanation: string;
  keywords: string[];
  criteriaBreakdown: HighlightScoreBreakdown;
  status: 'candidate' | 'selected' | 'rejected' | 'rendered' | 'exported';
  editingProfile: EditingProfileId;
  subtitleStyle: SubtitleStylePreset;
  highlightColor: string;
  cropMode: CropFocusMode;
  dynamicZoom: boolean;
  normalizeAudio: boolean;
  watermarkEnabled: boolean;
  logoEnabled?: boolean;
  ctaOverlayEnabled?: boolean;
  renderedVideoUrl: string | null;
  qcReport: QualityControlReport | null;
  complianceAudit?: BriefComplianceAudit | null;
  youtubeIntelligence?: HighlightYoutubeIntelligence | null;
  commentStrategy?: CommentStrategy | null;
  editSegments?: RemixSegment[];
  bgmVibe?: BgmVibe;
  customBgmId?: string | null;
  transitionStyle?: TransitionStyle;
  cameraEnergy?: CameraEnergy;
  jumpCutPacing?: JumpCutPacing;
  sfxMode?: SfxMode;
  hookSfx?: SfxCueType | 'auto' | 'none';
  customSfxId?: string | null;
  focusKeyframes?: CameraFocusKeyframe[];
  parentHighlightId?: string | null;
  variantLabel?: string | null;
  thumbnailText?: string;
  thumbnailEmojis?: string[];
  thumbnailStyle?: ThumbnailVibeStyle;
  thumbnailTimestamp?: number;
  thumbnailUrl?: string | null;
}

export interface ExportRecord {
  id: string;
  projectId: string;
  projectTitle: string;
  highlightId: string;
  clipTitle: string;
  categoryId: string;
  categoryName: string;
  editingProfile: EditingProfileId;
  videoUrl: string;
  thumbnailUrl?: string | null;
  metadataJsonUrl: string;
  outputDir: string;
  resolution: string;
  duration: number;
  fileSize: number;
  platforms: ExportPlatformPack;
  complianceAudit?: BriefComplianceAudit | null;
  commentStrategy?: CommentStrategy | null;
  seoQueries?: string[];
  seoTags?: string[];
  createdAt: string;
}

export type PipelineStage =
  | 'queued'
  | 'downloading'
  | 'ingesting'
  | 'transcribing'
  | 'analyzing'
  | 'extracting_highlights'
  | 'completed'
  | 'failed';

export type LogoPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface ProjectLogoConfig {
  filename: string;
  storedFilename: string;
  fileUrl: string;
  position: LogoPosition;
  sizePct: number;
  opacity: number;
}

export interface ProjectRecord {
  id: string;
  title: string;
  brief?: string;
  sourceFilename: string;
  sourceUrl: string;
  youtubeVideoId?: string | null;
  hasLocalVideoFile?: boolean;
  logo?: ProjectLogoConfig | null;
  status: 'processing' | 'ready' | 'error';
  currentStage: PipelineStage;
  stageProgress: number;
  stageMessage: string;
  errorMessage: string | null;
  metadata: VideoMetadata | null;
  transcript: TranscriptSegment[];
  scenes: SceneKeyframe[];
  analysis: ContentAnalysis | null;
  sources?: ProjectSourceVideo[];
  createdAt: string;
  updatedAt: string;
}

export interface StudioSettings {
  minClipDuration: number;
  maxClipDuration: number;
  targetResolution: '1080x1920';
  audioTargetLufs: number;
  subtitleFontSize: number;
  defaultHighlightColor: string;
  watermarkText: string;
  enableWatermarkByDefault: boolean;
  ctaOverlayText?: string;
  enableCtaOverlayByDefault?: boolean;
  defaultLanguageHint: 'auto' | 'en' | 'fr' | 'ar';
  customCategories: CategoryConfig[];
}

// ============================================================================
// Phase 2: YouTube Growth & Strategy Hub Types
// (yt-retention / retention.py, yt-viral / swipe.py, yt-script, yt-comment,
//  yt-plan, yt-audit)
// ============================================================================

export interface RetentionPoint {
  timeSec: number;
  positionPct: number;
  retentionPct: number;
}

export interface RetentionDropOff {
  startSec: number;
  endSec: number;
  fromPct: number;
  toPct: number;
  dropPct: number;
  severity: 'high' | 'medium';
  diagnosis: string;
  editingFix: string;
}

export interface RetentionAnalysisReport {
  id: string;
  analyzedAt: string;
  sourceLabel: string;
  estimatedDurationSec: number;
  pointCount: number;
  avgRetentionPct: number;
  hook30sRetentionPct: number;
  openingLeakPct: number;
  openingLeakSeverity: 'low' | 'moderate' | 'critical';
  declineSlopePerMin: number;
  points: RetentionPoint[];
  dropOffs: RetentionDropOff[];
  replayPeaks: Array<{ timeSec: number; gainPct: number; retentionPct: number }>;
  editingDirectives: string[];
  recommendedShortBrief: string;
  summary: string;
}

export interface NicheVideoEntry {
  title: string;
  channel: string;
  views: number;
  channelMedianViews?: number;
  durationLabel?: string;
  url?: string;
  publishedAt?: string;
}

export interface NicheOutlierItem {
  id: string;
  title: string;
  channel: string;
  views: number;
  channelMedianViews: number;
  outlierMultiplier: number;
  isOutlier: boolean;
  hookFormula: string;
  hookScore: number;
  durationLabel?: string;
  url?: string;
  publishedAt?: string;
  angleTakeaway: string;
}

export interface NicheResearchReport {
  analyzedAt: string;
  sourceMode: 'rss' | 'pasted' | 'mixed';
  channelQuery?: string;
  channelMedianBaseline: number;
  itemCount: number;
  outlierCount: number;
  items: NicheOutlierItem[];
  winningPatterns: string[];
  aiSynthesis?: string | null;
}

export interface HookFormulaVariant {
  formulaId: string;
  formulaName: string;
  hookText: string;
  score: number;
  grade: 'S' | 'A' | 'B' | 'C';
  strengths: string[];
  whyItWorks: string;
}

export interface ScriptBeat {
  beatIndex: number;
  section: 'hook' | 'setup' | 'escalation' | 'payoff' | 'cta';
  timeWindow: string;
  spokenLine: string;
  visualCue: string;
  editingNote: string;
}

export interface ScriptLabPlan {
  generatedAt: string;
  topic: string;
  format: 'shorts' | 'long-form';
  targetDurationSec: number;
  usedAi: boolean;
  recommendedTitle: string;
  topHook: HookFormulaVariant;
  hookVariants: HookFormulaVariant[];
  beats: ScriptBeat[];
  fullScriptText: string;
  longFormPromptSeed: string;
}

export type CommentCategory = 'question' | 'request' | 'objection' | 'praise';

export interface AnalyzedCommentItem {
  id: string;
  author?: string;
  text: string;
  category: CommentCategory;
  sentiment: 'positive' | 'neutral' | 'critical';
  extractedTopic?: string;
  suggestedReply: string;
}

export interface CommentIntelligenceReport {
  analyzedAt: string;
  usedAi: boolean;
  totalCount: number;
  counts: Record<CommentCategory, number>;
  topVideoRequests: string[];
  topAudienceQuestions: string[];
  futureVideoIdeas?: FutureVideoIdea[];
  comments: AnalyzedCommentItem[];
}

export interface ContentCalendarSlot {
  day: string;
  format: 'short' | 'long-form' | 'repurpose';
  title: string;
  sourceContext: string;
  estHours: number;
  hookGoal: string;
  actionPage: 'new-video' | 'long-form' | 'highlights';
}

export interface PublishingPlanReport {
  generatedAt: string;
  hoursPerWeek: number;
  shortsPerWeek: number;
  longFormPerMonth: number;
  totalAllocatedHours: number;
  capacityStatus: 'balanced' | 'stretched' | 'underutilized';
  weeklyMixSummary: string;
  slots: ContentCalendarSlot[];
}

export interface ChannelAuditVideoInput {
  title: string;
  views: number;
  ctrPct?: number;
  avgRetentionPct?: number;
  format?: string;
}

export type ChannelBottleneck =
  | 'Opening Hook & Packaging'
  | '30s Retention Leak'
  | 'Mid-Video Pacing & Dead Air'
  | 'Publishing Consistency & Format Focus';

export interface ChannelAuditReport {
  auditedAt: string;
  channelName: string;
  usedAi: boolean;
  primaryBottleneck: ChannelBottleneck;
  bottleneckScore: number;
  severity: 'high' | 'medium' | 'low';
  diagnosis: string;
  metricSummary: {
    videoCount: number;
    medianViews: number;
    avgCtrPct: number | null;
    avgRetentionPct: number | null;
    hook30sRetentionPct: number | null;
    lowHookSharePct: number | null;
  };
  prioritizedActions: string[];
  nextClipDirective: string;
}

export interface GrowthWorkspaceSnapshot {
  retention: RetentionAnalysisReport | null;
  nicheResearch: NicheResearchReport | null;
  scriptLab: ScriptLabPlan | null;
  comments: CommentIntelligenceReport | null;
  publishingPlan: PublishingPlanReport | null;
  channelAudit: ChannelAuditReport | null;
  updatedAt: string | null;
}

// ============================================================================
// Phase 3: Unified AI Production Orchestrator & Final Production Report Types
// ============================================================================

export interface OrchestratedClipPlan {
  highlightId: string;
  title: string;
  priorityRank: number;
  compositeScore: number;
  tier: 'must-produce' | 'backup' | 'duplicate-risk';
  status: HighlightRecord['status'];
  hookScore: number;
  hookGrade: 'S' | 'A' | 'B' | 'C';
  packageScore: number;
  duplicationOverlap: number;
  deadAirSec: number;
  overlapWithTitle?: string;
  growthAlignmentNote: string;
  recommendedAction: string;
}

export interface ProjectProductionPlan {
  generatedAt: string;
  projectId: string;
  projectTitle: string;
  primaryCategory: string;
  editingProfile: EditingProfileId;
  growthContextSummary: string[];
  duplicatePairsCount: number;
  packagingAlertsCount: number;
  clips: OrchestratedClipPlan[];
}

export interface AutoProduceJobState {
  jobId: string;
  projectId: string;
  status: 'running' | 'completed' | 'error';
  step: string;
  completedClips: number;
  totalClips: number;
  logs: string[];
  reportId?: string;
  error?: string;
  updatedAt: string;
}

export interface ProductionReportClipItem {
  highlightId: string;
  title: string;
  status: HighlightRecord['status'];
  hookHeadline: string;
  hookScore: number;
  hookGrade: 'S' | 'A' | 'B' | 'C';
  coverText: string;
  duplicationOverlap: number;
  deadAirTrimmedSec: number;
  durationSec: number;
  qcPassed: boolean;
  renderedVideoUrl: string | null;
  exportedVideoUrl: string | null;
  seoQueries: string[];
  seoTags: string[];
  youtubeShortsTitle: string;
  youtubeShortsDescription: string;
}

export interface ProductionReport {
  id: string;
  generatedAt: string;
  projectId: string;
  projectTitle: string;
  primaryCategory: string;
  editingProfile: EditingProfileId;
  growthFeedbackApplied: string[];
  duplicateCheckPassed: boolean;
  summary: string;
  clips: ProductionReportClipItem[];
  markdownSummary: string;
}


