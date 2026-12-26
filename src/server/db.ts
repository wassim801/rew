import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AudioAssetRecord,
  BriefComplianceAudit,
  CameraFocusKeyframe,
  CommentStrategy,
  ContentAnalysis,
  ExportRecord,
  GrowthWorkspaceSnapshot,
  HighlightRecord,
  HighlightYoutubeIntelligence,
  HookOverlayStyle,
  PipelineStage,
  ProductionReport,
  ProjectLogoConfig,
  ProjectRecord,
  ProjectSourceVideo,
  RemixSegment,
  SceneKeyframe,
  StudioSettings,
  ThumbnailVibeStyle,
  TranscriptSegment,
  VideoMetadata,
} from '../types/studio';
import type {
  LongFormAspectRatio,
  LongFormAsset,
  LongFormBgmMood,
  LongFormChapter,
  LongFormExportPack,
  LongFormJob,
  LongFormProject,
  LongFormProjectDetail,
  LongFormQCReport,
  LongFormResolution,
  LongFormScene,
  LongFormStatus,
  LongFormVisualStyle,
  VoiceEmotionTone,
  LongFormVoiceName,
  NarrationLanguageCode,
  ProjectRetentionSummary,
  ResearchBrief,
  RetentionAnalyticsEntry,
  RetentionPlan,
  RetentionStrategyId,
  SceneRetentionScore,
  SceneVisualBeat,
  SceneVisualData,
  SubTaskStatus,
  VideoProjectPlan,
} from '../types/longForm';
import { DEFAULT_STUDIO_SETTINGS } from './categories';

export const DATA_ROOT = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.join(DATA_ROOT, 'uploads');
export const LOGOS_DIR = path.join(DATA_ROOT, 'logos');
export const PROJECTS_DIR = path.join(DATA_ROOT, 'projects');
export const EXPORTS_DIR = path.join(DATA_ROOT, 'exports');
export const AUDIO_LIBRARY_DIR = path.join(DATA_ROOT, 'audio_library');
export const LONG_PROJECTS_DIR = path.join(DATA_ROOT, 'long_projects');
export const LONG_EXPORTS_DIR = path.join(DATA_ROOT, 'long_exports');

for (const dir of [
  DATA_ROOT,
  UPLOADS_DIR,
  LOGOS_DIR,
  PROJECTS_DIR,
  EXPORTS_DIR,
  AUDIO_LIBRARY_DIR,
  LONG_PROJECTS_DIR,
  LONG_EXPORTS_DIR,
]) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Ensures resolved file paths stay strictly inside an intended base directory.
 */
export function resolveSafePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...segments);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new Error('Unsafe path outside permitted workspace directory');
  }
  return candidate;
}

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'clip'
  );
}

const DB_PATH = path.join(DATA_ROOT, 'clipper.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source_filename TEXT NOT NULL,
    source_path TEXT NOT NULL,
    source_url TEXT NOT NULL,
    audio_path TEXT,
    status TEXT NOT NULL DEFAULT 'processing',
    current_stage TEXT NOT NULL DEFAULT 'queued',
    stage_progress INTEGER NOT NULL DEFAULT 0,
    stage_message TEXT NOT NULL DEFAULT '',
    error_message TEXT,
    metadata_json TEXT,
    transcript_json TEXT NOT NULL DEFAULT '[]',
    scenes_json TEXT NOT NULL DEFAULT '[]',
    analysis_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS highlights (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    start_time REAL NOT NULL,
    end_time REAL NOT NULL,
    duration REAL NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    category_id TEXT NOT NULL,
    category_name TEXT NOT NULL,
    secondary_category_name TEXT,
    selection_explanation TEXT NOT NULL,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    criteria_breakdown_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'candidate',
    editing_profile TEXT NOT NULL,
    subtitle_style TEXT NOT NULL,
    highlight_color TEXT NOT NULL,
    crop_mode TEXT NOT NULL,
    dynamic_zoom INTEGER NOT NULL DEFAULT 0,
    normalize_audio INTEGER NOT NULL DEFAULT 1,
    watermark_enabled INTEGER NOT NULL DEFAULT 0,
    rendered_video_path TEXT,
    rendered_video_url TEXT,
    qc_report_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS exports (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    project_title TEXT NOT NULL,
    highlight_id TEXT NOT NULL,
    clip_title TEXT NOT NULL,
    category_id TEXT NOT NULL,
    category_name TEXT NOT NULL,
    editing_profile TEXT NOT NULL,
    video_path TEXT NOT NULL,
    video_url TEXT NOT NULL,
    metadata_json_path TEXT NOT NULL,
    metadata_json_url TEXT NOT NULL,
    output_dir TEXT NOT NULL,
    resolution TEXT NOT NULL,
    duration REAL NOT NULL,
    file_size INTEGER NOT NULL,
    platforms_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (highlight_id) REFERENCES highlights(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audio_assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    cue_or_vibe TEXT,
    filename TEXT NOT NULL,
    file_path TEXT NOT NULL,
    file_url TEXT NOT NULL,
    duration REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS long_projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    language_code TEXT NOT NULL DEFAULT 'en',
    voice_name TEXT NOT NULL DEFAULT 'Charon',
    target_duration_minutes REAL NOT NULL DEFAULT 10,
    visual_style TEXT NOT NULL DEFAULT 'auto',
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    resolution TEXT NOT NULL DEFAULT '1920x1080',
    bgm_mood TEXT NOT NULL DEFAULT 'auto',
    research_mode INTEGER NOT NULL DEFAULT 1,
    burn_subtitles INTEGER NOT NULL DEFAULT 1,
    comfyui_url TEXT,
    ollama_url TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    current_stage TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    stage_message TEXT NOT NULL DEFAULT '',
    error_message TEXT,
    plan_json TEXT,
    research_json TEXT,
    qc_report_json TEXT,
    export_pack_json TEXT,
    final_video_path TEXT,
    final_video_url TEXT,
    thumbnail_path TEXT,
    thumbnail_url TEXT,
    actual_duration_sec REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS long_chapters (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    script_text TEXT NOT NULL DEFAULT '',
    target_duration_sec REAL NOT NULL DEFAULT 60,
    actual_duration_sec REAL NOT NULL DEFAULT 0,
    bgm_mood TEXT NOT NULL DEFAULT 'lofi-warm',
    script_status TEXT NOT NULL DEFAULT 'pending',
    storyboard_status TEXT NOT NULL DEFAULT 'pending',
    assembly_status TEXT NOT NULL DEFAULT 'pending',
    chapter_video_path TEXT,
    chapter_video_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES long_projects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS long_scenes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    chapter_index INTEGER NOT NULL,
    order_index INTEGER NOT NULL,
    narration_text TEXT NOT NULL,
    subtitle_text TEXT NOT NULL,
    headline TEXT NOT NULL DEFAULT '',
    subtext TEXT NOT NULL DEFAULT '',
    visual_prompt TEXT NOT NULL DEFAULT '',
    visual_method TEXT NOT NULL DEFAULT 'editorial-graphic',
    visual_data_json TEXT,
    camera_motion TEXT NOT NULL DEFAULT 'zoom-in',
    transition TEXT NOT NULL DEFAULT 'dissolve',
    user_asset_id TEXT,
    audio_status TEXT NOT NULL DEFAULT 'pending',
    audio_path TEXT,
    audio_url TEXT,
    audio_duration_sec REAL NOT NULL DEFAULT 0,
    visual_status TEXT NOT NULL DEFAULT 'pending',
    visual_asset_path TEXT,
    visual_asset_url TEXT,
    render_status TEXT NOT NULL DEFAULT 'pending',
    render_path TEXT,
    render_url TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES long_projects(id) ON DELETE CASCADE,
    FOREIGN KEY (chapter_id) REFERENCES long_chapters(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS long_assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_path TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES long_projects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS long_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    completed_at TEXT,
    FOREIGN KEY (project_id) REFERENCES long_projects(id) ON DELETE CASCADE
  );
`);

const projectCols = (
  db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>
).map((c) => c.name);
if (!projectCols.includes('youtube_video_id')) {
  db.exec(`ALTER TABLE projects ADD COLUMN youtube_video_id TEXT`);
}
if (!projectCols.includes('has_local_video')) {
  db.exec(`ALTER TABLE projects ADD COLUMN has_local_video INTEGER NOT NULL DEFAULT 1`);
}
if (!projectCols.includes('brief')) {
  db.exec(`ALTER TABLE projects ADD COLUMN brief TEXT`);
}
if (!projectCols.includes('sources_json')) {
  db.exec(`ALTER TABLE projects ADD COLUMN sources_json TEXT`);
}
if (!projectCols.includes('logo_path')) {
  db.exec(`ALTER TABLE projects ADD COLUMN logo_path TEXT`);
}
if (!projectCols.includes('logo_json')) {
  db.exec(`ALTER TABLE projects ADD COLUMN logo_json TEXT`);
}

const highlightCols = (
  db.prepare(`PRAGMA table_info(highlights)`).all() as Array<{ name: string }>
).map((c) => c.name);
if (!highlightCols.includes('hook_headline')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN hook_headline TEXT`);
}
if (!highlightCols.includes('edit_segments_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN edit_segments_json TEXT`);
}
if (!highlightCols.includes('bgm_vibe')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN bgm_vibe TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('transition_style')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN transition_style TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('camera_energy')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN camera_energy TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('sfx_mode')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN sfx_mode TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('hook_sfx')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN hook_sfx TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('thumbnail_path')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_path TEXT`);
}
if (!highlightCols.includes('thumbnail_url')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_url TEXT`);
}
if (!highlightCols.includes('thumbnail_text')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_text TEXT`);
}
if (!highlightCols.includes('thumbnail_emojis_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_emojis_json TEXT`);
}
if (!highlightCols.includes('thumbnail_style')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_style TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('thumbnail_timestamp')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN thumbnail_timestamp REAL`);
}
if (!highlightCols.includes('focus_keyframes_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN focus_keyframes_json TEXT`);
}
if (!highlightCols.includes('jump_cut_pacing')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN jump_cut_pacing TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('hook_style')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN hook_style TEXT DEFAULT 'auto'`);
}
if (!highlightCols.includes('custom_bgm_id')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN custom_bgm_id TEXT`);
}
if (!highlightCols.includes('custom_sfx_id')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN custom_sfx_id TEXT`);
}
if (!highlightCols.includes('compliance_audit_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN compliance_audit_json TEXT`);
}
if (!highlightCols.includes('parent_highlight_id')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN parent_highlight_id TEXT`);
}
if (!highlightCols.includes('variant_label')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN variant_label TEXT`);
}
if (!highlightCols.includes('youtube_intelligence_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN youtube_intelligence_json TEXT`);
}
if (!highlightCols.includes('logo_enabled')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN logo_enabled INTEGER NOT NULL DEFAULT 1`);
}
if (!highlightCols.includes('cta_overlay_enabled')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN cta_overlay_enabled INTEGER NOT NULL DEFAULT 1`);
}
if (!highlightCols.includes('comment_strategy_json')) {
  db.exec(`ALTER TABLE highlights ADD COLUMN comment_strategy_json TEXT`);
}

const exportCols = (
  db.prepare(`PRAGMA table_info(exports)`).all() as Array<{ name: string }>
).map((c) => c.name);
if (!exportCols.includes('thumbnail_url')) {
  db.exec(`ALTER TABLE exports ADD COLUMN thumbnail_url TEXT`);
}
if (!exportCols.includes('compliance_audit_json')) {
  db.exec(`ALTER TABLE exports ADD COLUMN compliance_audit_json TEXT`);
}
if (!exportCols.includes('seo_meta_json')) {
  db.exec(`ALTER TABLE exports ADD COLUMN seo_meta_json TEXT`);
}
if (!exportCols.includes('comment_strategy_json')) {
  db.exec(`ALTER TABLE exports ADD COLUMN comment_strategy_json TEXT`);
}

const longProjectCols = (
  db.prepare(`PRAGMA table_info(long_projects)`).all() as Array<{ name: string }>
).map((c) => c.name);
if (!longProjectCols.includes('retention_strategy')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN retention_strategy TEXT DEFAULT 'auto'`);
}
if (!longProjectCols.includes('retention_plan_json')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN retention_plan_json TEXT`);
}
if (!longProjectCols.includes('retention_summary_json')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN retention_summary_json TEXT`);
}
if (!longProjectCols.includes('shorts_mode')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN shorts_mode INTEGER DEFAULT 0`);
}
if (!longProjectCols.includes('lock_verbatim')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN lock_verbatim INTEGER DEFAULT 0`);
}
if (!longProjectCols.includes('voice_emotion')) {
  db.exec(`ALTER TABLE long_projects ADD COLUMN voice_emotion TEXT DEFAULT 'auto'`);
}

const longSceneCols = (
  db.prepare(`PRAGMA table_info(long_scenes)`).all() as Array<{ name: string }>
).map((c) => c.name);
if (!longSceneCols.includes('retention_score_json')) {
  db.exec(`ALTER TABLE long_scenes ADD COLUMN retention_score_json TEXT`);
}
if (!longSceneCols.includes('visual_beats_json')) {
  db.exec(`ALTER TABLE long_scenes ADD COLUMN visual_beats_json TEXT`);
}

export interface AudioAssetRowInternal extends AudioAssetRecord {
  filePath: string;
}

export interface ProjectRowInternal extends ProjectRecord {
  sourcePath: string;
  audioPath: string | null;
  logoPath?: string | null;
}

export interface HighlightRowInternal extends HighlightRecord {
  renderedVideoPath: string | null;
  thumbnailPath: string | null;
}

function mapProjectRow(row: Record<string, unknown>): ProjectRowInternal {
  let sources: ProjectSourceVideo[] | undefined;
  if (row.sources_json) {
    try {
      const parsed = JSON.parse(String(row.sources_json)) as ProjectSourceVideo[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        sources = parsed;
      }
    } catch {
      sources = undefined;
    }
  }
  let logo: ProjectLogoConfig | null = null;
  if (row.logo_json) {
    try {
      logo = JSON.parse(String(row.logo_json)) as ProjectLogoConfig;
    } catch {
      logo = null;
    }
  }
  return {
    id: String(row.id),
    title: String(row.title),
    brief: row.brief ? String(row.brief) : undefined,
    sourceFilename: String(row.source_filename),
    sourcePath: String(row.source_path),
    sourceUrl: String(row.source_url),
    youtubeVideoId: row.youtube_video_id ? String(row.youtube_video_id) : null,
    hasLocalVideoFile: row.has_local_video === undefined ? true : Boolean(row.has_local_video),
    logoPath: row.logo_path ? String(row.logo_path) : null,
    logo,
    audioPath: row.audio_path ? String(row.audio_path) : null,
    status: row.status as ProjectRecord['status'],
    currentStage: row.current_stage as PipelineStage,
    stageProgress: Number(row.stage_progress ?? 0),
    stageMessage: String(row.stage_message ?? ''),
    errorMessage: row.error_message ? String(row.error_message) : null,
    metadata: row.metadata_json ? (JSON.parse(String(row.metadata_json)) as VideoMetadata) : null,
    transcript: JSON.parse(String(row.transcript_json || '[]')) as TranscriptSegment[],
    scenes: JSON.parse(String(row.scenes_json || '[]')) as SceneKeyframe[],
    analysis: row.analysis_json ? (JSON.parse(String(row.analysis_json)) as ContentAnalysis) : null,
    sources,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function sanitizeProjectForPublic(row: ProjectRowInternal): ProjectRecord {
  const { sourcePath: _sp, audioPath: _ap, logoPath: _lp, sources, ...pub } = row;
  if (!sources) return pub;
  return {
    ...pub,
    sources: sources.map(({ sourcePath: _ssp, audioPath: _sap, ...rest }) => rest),
  };
}

function mapHighlightRow(row: Record<string, unknown>): HighlightRowInternal {
  let editSegments: RemixSegment[] | undefined;
  if (row.edit_segments_json) {
    try {
      const parsed = JSON.parse(String(row.edit_segments_json)) as RemixSegment[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        editSegments = parsed;
      }
    } catch {
      editSegments = undefined;
    }
  }
  let thumbnailEmojis: string[] | undefined;
  if (row.thumbnail_emojis_json) {
    try {
      const parsed = JSON.parse(String(row.thumbnail_emojis_json)) as string[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        thumbnailEmojis = parsed.map(String);
      }
    } catch {
      thumbnailEmojis = undefined;
    }
  }
  let focusKeyframes: CameraFocusKeyframe[] | undefined;
  if (row.focus_keyframes_json) {
    try {
      const parsed = JSON.parse(String(row.focus_keyframes_json)) as CameraFocusKeyframe[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        focusKeyframes = parsed;
      }
    } catch {
      focusKeyframes = undefined;
    }
  }
  let complianceAudit: BriefComplianceAudit | null = null;
  if (row.compliance_audit_json) {
    try {
      complianceAudit = JSON.parse(String(row.compliance_audit_json)) as BriefComplianceAudit;
    } catch {
      complianceAudit = null;
    }
  }
  let youtubeIntelligence: HighlightYoutubeIntelligence | null = null;
  if (row.youtube_intelligence_json) {
    try {
      youtubeIntelligence = JSON.parse(
        String(row.youtube_intelligence_json)
      ) as HighlightYoutubeIntelligence;
    } catch {
      youtubeIntelligence = null;
    }
  }
  let commentStrategy: CommentStrategy | null = null;
  if (row.comment_strategy_json) {
    try {
      commentStrategy = JSON.parse(String(row.comment_strategy_json)) as CommentStrategy;
    } catch {
      commentStrategy = null;
    }
  }
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    startTime: Number(row.start_time),
    endTime: Number(row.end_time),
    duration: Number(row.duration),
    title: String(row.title),
    hookHeadline: row.hook_headline ? String(row.hook_headline) : undefined,
    hookStyle: (row.hook_style ? String(row.hook_style) : 'auto') as HookOverlayStyle,
    description: String(row.description),
    categoryId: String(row.category_id),
    categoryName: String(row.category_name),
    secondaryCategoryName: row.secondary_category_name ? String(row.secondary_category_name) : null,
    selectionExplanation: String(row.selection_explanation),
    keywords: JSON.parse(String(row.keywords_json || '[]')),
    criteriaBreakdown: JSON.parse(String(row.criteria_breakdown_json)),
    status: row.status as HighlightRecord['status'],
    editingProfile: row.editing_profile as HighlightRecord['editingProfile'],
    subtitleStyle: row.subtitle_style as HighlightRecord['subtitleStyle'],
    highlightColor: String(row.highlight_color),
    cropMode: row.crop_mode as HighlightRecord['cropMode'],
    dynamicZoom: Boolean(row.dynamic_zoom),
    normalizeAudio: Boolean(row.normalize_audio),
    watermarkEnabled: Boolean(row.watermark_enabled),
    logoEnabled: row.logo_enabled === undefined ? true : Boolean(row.logo_enabled),
    ctaOverlayEnabled:
      row.cta_overlay_enabled === undefined || row.cta_overlay_enabled === null
        ? true
        : Boolean(row.cta_overlay_enabled),
    renderedVideoPath: row.rendered_video_path ? String(row.rendered_video_path) : null,
    renderedVideoUrl: row.rendered_video_url ? String(row.rendered_video_url) : null,
    qcReport: row.qc_report_json ? JSON.parse(String(row.qc_report_json)) : null,
    complianceAudit,
    youtubeIntelligence,
    commentStrategy,
    editSegments,
    bgmVibe: (row.bgm_vibe ? String(row.bgm_vibe) : 'auto') as HighlightRecord['bgmVibe'],
    customBgmId: row.custom_bgm_id ? String(row.custom_bgm_id) : null,
    transitionStyle: (row.transition_style ? String(row.transition_style) : 'auto') as HighlightRecord['transitionStyle'],
    cameraEnergy: (row.camera_energy ? String(row.camera_energy) : 'auto') as HighlightRecord['cameraEnergy'],
    jumpCutPacing: (row.jump_cut_pacing ? String(row.jump_cut_pacing) : 'auto') as HighlightRecord['jumpCutPacing'],
    sfxMode: (row.sfx_mode ? String(row.sfx_mode) : 'auto') as HighlightRecord['sfxMode'],
    hookSfx: (row.hook_sfx ? String(row.hook_sfx) : 'auto') as HighlightRecord['hookSfx'],
    customSfxId: row.custom_sfx_id ? String(row.custom_sfx_id) : null,
    focusKeyframes,
    parentHighlightId: row.parent_highlight_id ? String(row.parent_highlight_id) : null,
    variantLabel: row.variant_label ? String(row.variant_label) : null,
    thumbnailPath: row.thumbnail_path ? String(row.thumbnail_path) : null,
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    thumbnailText: row.thumbnail_text ? String(row.thumbnail_text) : undefined,
    thumbnailEmojis,
    thumbnailStyle: (row.thumbnail_style ? String(row.thumbnail_style) : 'auto') as ThumbnailVibeStyle,
    thumbnailTimestamp:
      row.thumbnail_timestamp !== null && row.thumbnail_timestamp !== undefined
        ? Number(row.thumbnail_timestamp)
        : undefined,
  };
}

function mapExportRow(row: Record<string, unknown>): ExportRecord {
  let complianceAudit: BriefComplianceAudit | null = null;
  if (row.compliance_audit_json) {
    try {
      complianceAudit = JSON.parse(String(row.compliance_audit_json)) as BriefComplianceAudit;
    } catch {
      complianceAudit = null;
    }
  }
  let seoQueries: string[] | undefined;
  let seoTags: string[] | undefined;
  if (row.seo_meta_json) {
    try {
      const parsed = JSON.parse(String(row.seo_meta_json)) as {
        seoQueries?: string[];
        seoTags?: string[];
      };
      if (Array.isArray(parsed.seoQueries)) seoQueries = parsed.seoQueries.map(String);
      if (Array.isArray(parsed.seoTags)) seoTags = parsed.seoTags.map(String);
    } catch {
      // Ignore malformed SEO metadata
    }
  }
  let commentStrategy: CommentStrategy | null = null;
  if (row.comment_strategy_json) {
    try {
      commentStrategy = JSON.parse(String(row.comment_strategy_json)) as CommentStrategy;
    } catch {
      commentStrategy = null;
    }
  }
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    projectTitle: String(row.project_title),
    highlightId: String(row.highlight_id),
    clipTitle: String(row.clip_title),
    categoryId: String(row.category_id),
    categoryName: String(row.category_name),
    editingProfile: row.editing_profile as ExportRecord['editingProfile'],
    videoUrl: String(row.video_url),
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    metadataJsonUrl: String(row.metadata_json_url),
    outputDir: String(row.output_dir),
    resolution: String(row.resolution),
    duration: Number(row.duration),
    fileSize: Number(row.file_size),
    platforms: JSON.parse(String(row.platforms_json)),
    complianceAudit,
    commentStrategy,
    seoQueries,
    seoTags,
    createdAt: String(row.created_at),
  };
}

function mapAudioAssetRow(row: Record<string, unknown>): AudioAssetRowInternal {
  return {
    id: String(row.id),
    name: String(row.name),
    kind: row.kind === 'sfx' ? 'sfx' : 'bgm',
    cueOrVibe: row.cue_or_vibe ? String(row.cue_or_vibe) : undefined,
    filename: String(row.filename),
    filePath: String(row.file_path),
    fileUrl: String(row.file_url),
    duration: Number(row.duration ?? 0),
    createdAt: String(row.created_at),
  };
}

export const store = {
  createProject(params: {
    id: string;
    title: string;
    brief?: string;
    sourceFilename: string;
    sourcePath: string;
    sourceUrl: string;
    youtubeVideoId?: string | null;
    hasLocalVideoFile?: boolean;
    sources?: ProjectSourceVideo[];
    logoPath?: string | null;
    logo?: ProjectLogoConfig | null;
  }): ProjectRowInternal {
    const now = new Date().toISOString();
    const cleanBrief = params.brief?.trim() ? params.brief.trim().slice(0, 40000) : null;
    const sourcesJson =
      params.sources && params.sources.length > 0 ? JSON.stringify(params.sources) : null;
    const logoJson = params.logo ? JSON.stringify(params.logo) : null;
    db.prepare(
      `INSERT INTO projects (
        id, title, brief, source_filename, source_path, source_url, youtube_video_id, has_local_video,
        sources_json, logo_path, logo_json, status, current_stage, stage_progress, stage_message, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', 'queued', 0, 'Queued for ingestion', ?, ?)`
    ).run(
      params.id,
      params.title,
      cleanBrief,
      params.sourceFilename,
      params.sourcePath,
      params.sourceUrl,
      params.youtubeVideoId ?? null,
      params.hasLocalVideoFile === false ? 0 : 1,
      sourcesJson,
      params.logoPath ?? null,
      logoJson,
      now,
      now
    );
    return this.getProjectInternal(params.id)!;
  },

  updateProjectLogo(
    id: string,
    logoPath: string | null,
    logo: ProjectLogoConfig | null
  ): ProjectRecord | null {
    const existing = this.getProjectInternal(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE projects SET logo_path = ?, logo_json = ?, updated_at = ? WHERE id = ?`
      ).run(logoPath, logo ? JSON.stringify(logo) : null, now, id);
      // Invalidate previously rendered highlight MP4s so next render/export burns the updated logo
      db.prepare(
        `UPDATE highlights SET rendered_video_path = NULL, rendered_video_url = NULL, qc_report_json = NULL, updated_at = ? WHERE project_id = ?`
      ).run(now, id);
    });
    tx();
    return this.getProject(id);
  },

  listProjects(): ProjectRecord[] {
    const rows = db.prepare(`SELECT * FROM projects ORDER BY created_at DESC`).all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => sanitizeProjectForPublic(mapProjectRow(r)));
  },

  getProject(id: string): ProjectRecord | null {
    const row = this.getProjectInternal(id);
    if (!row) return null;
    return sanitizeProjectForPublic(row);
  },

  getProjectInternal(id: string): ProjectRowInternal | null {
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapProjectRow(row) : null;
  },

  updateProjectStage(
    id: string,
    stage: PipelineStage,
    progress: number,
    message: string,
    status: ProjectRecord['status'] = 'processing',
    errorMessage: string | null = null
  ): void {
    db.prepare(
      `UPDATE projects SET current_stage = ?, stage_progress = ?, stage_message = ?, status = ?, error_message = ?, updated_at = ? WHERE id = ?`
    ).run(stage, progress, message, status, errorMessage, new Date().toISOString(), id);
  },

  recoverInterruptedProjects(): void {
    const msg = 'Pipeline was interrupted by a server restart. Click Retry to resume.';
    db.prepare(
      `UPDATE projects SET status = 'error', current_stage = 'failed', stage_progress = 0, stage_message = ?, error_message = ?, updated_at = ? WHERE status = 'processing'`
    ).run(msg, msg, new Date().toISOString());
  },

  updateProjectTitle(id: string, title: string): void {
    db.prepare(`UPDATE projects SET title = ?, updated_at = ? WHERE id = ?`).run(
      title,
      new Date().toISOString(),
      id
    );
  },

  updateProjectBrief(id: string, brief: string): void {
    const cleanBrief = brief.trim() ? brief.trim().slice(0, 40000) : null;
    db.prepare(`UPDATE projects SET brief = ?, updated_at = ? WHERE id = ?`).run(
      cleanBrief,
      new Date().toISOString(),
      id
    );
  },

  updateProjectLocalMedia(
    id: string,
    params: {
      sourceFilename: string;
      sourcePath: string;
      sourceUrl: string;
      hasLocalVideoFile: boolean;
    }
  ): void {
    db.prepare(
      `UPDATE projects SET source_filename = ?, source_path = ?, source_url = ?, has_local_video = ?, updated_at = ? WHERE id = ?`
    ).run(
      params.sourceFilename,
      params.sourcePath,
      params.sourceUrl,
      params.hasLocalVideoFile ? 1 : 0,
      new Date().toISOString(),
      id
    );
  },

  saveIngestionData(
    id: string,
    metadata: VideoMetadata,
    audioPath: string | null,
    scenes: SceneKeyframe[]
  ): void {
    db.prepare(
      `UPDATE projects SET metadata_json = ?, audio_path = ?, scenes_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      JSON.stringify(metadata),
      audioPath,
      JSON.stringify(scenes),
      new Date().toISOString(),
      id
    );
  },

  saveTranscript(id: string, transcript: TranscriptSegment[]): void {
    db.prepare(`UPDATE projects SET transcript_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(transcript),
      new Date().toISOString(),
      id
    );
  },

  saveMultiSourceIngestion(
    id: string,
    sources: ProjectSourceVideo[],
    mergedMetadata: VideoMetadata,
    mergedScenes: SceneKeyframe[]
  ): void {
    db.prepare(
      `UPDATE projects SET sources_json = ?, metadata_json = ?, scenes_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      JSON.stringify(sources),
      JSON.stringify(mergedMetadata),
      JSON.stringify(mergedScenes),
      new Date().toISOString(),
      id
    );
  },

  saveMultiSourceTranscript(
    id: string,
    sources: ProjectSourceVideo[],
    mergedTranscript: TranscriptSegment[]
  ): void {
    db.prepare(
      `UPDATE projects SET sources_json = ?, transcript_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      JSON.stringify(sources),
      JSON.stringify(mergedTranscript),
      new Date().toISOString(),
      id
    );
  },

  saveAnalysis(id: string, analysis: ContentAnalysis): void {
    db.prepare(`UPDATE projects SET analysis_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(analysis),
      new Date().toISOString(),
      id
    );
  },

  deleteProject(id: string): void {
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
  },

  replaceProjectHighlights(projectId: string, highlights: HighlightRecord[]): void {
    const del = db.prepare(`DELETE FROM highlights WHERE project_id = ?`);
    const ins = db.prepare(
      `INSERT INTO highlights (
        id, project_id, start_time, end_time, duration, title, hook_headline, hook_style, description,
        category_id, category_name, secondary_category_name, selection_explanation,
        keywords_json, criteria_breakdown_json, status, editing_profile,
        subtitle_style, highlight_color, crop_mode, dynamic_zoom, normalize_audio,
        watermark_enabled, logo_enabled, cta_overlay_enabled, rendered_video_path, rendered_video_url, qc_report_json, compliance_audit_json,
        youtube_intelligence_json, comment_strategy_json,
        edit_segments_json, bgm_vibe, custom_bgm_id, transition_style, camera_energy, jump_cut_pacing,
        sfx_mode, hook_sfx, custom_sfx_id, focus_keyframes_json, parent_highlight_id, variant_label,
        thumbnail_path, thumbnail_url, thumbnail_text, thumbnail_emojis_json, thumbnail_style, thumbnail_timestamp,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      const parent = db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(projectId);
      if (!parent) return;
      del.run(projectId);
      for (const h of highlights) {
        ins.run(
          h.id,
          projectId,
          h.startTime,
          h.endTime,
          h.duration,
          h.title,
          h.hookHeadline ?? null,
          h.hookStyle ?? 'auto',
          h.description,
          h.categoryId,
          h.categoryName,
          h.secondaryCategoryName,
          h.selectionExplanation,
          JSON.stringify(h.keywords),
          JSON.stringify(h.criteriaBreakdown),
          h.status,
          h.editingProfile,
          h.subtitleStyle,
          h.highlightColor,
          h.cropMode,
          h.dynamicZoom ? 1 : 0,
          h.normalizeAudio ? 1 : 0,
          h.watermarkEnabled ? 1 : 0,
          h.logoEnabled !== false ? 1 : 0,
          h.ctaOverlayEnabled !== false ? 1 : 0,
          null,
          h.renderedVideoUrl,
          h.qcReport ? JSON.stringify(h.qcReport) : null,
          h.complianceAudit ? JSON.stringify(h.complianceAudit) : null,
          h.youtubeIntelligence ? JSON.stringify(h.youtubeIntelligence) : null,
          h.commentStrategy ? JSON.stringify(h.commentStrategy) : null,
          h.editSegments && h.editSegments.length > 0 ? JSON.stringify(h.editSegments) : null,
          h.bgmVibe ?? 'auto',
          h.customBgmId ?? null,
          h.transitionStyle ?? 'auto',
          h.cameraEnergy ?? 'auto',
          h.jumpCutPacing ?? 'auto',
          h.sfxMode ?? 'auto',
          h.hookSfx ?? 'auto',
          h.customSfxId ?? null,
          h.focusKeyframes && h.focusKeyframes.length > 0 ? JSON.stringify(h.focusKeyframes) : null,
          h.parentHighlightId ?? null,
          h.variantLabel ?? null,
          null,
          h.thumbnailUrl ?? null,
          h.thumbnailText ?? null,
          h.thumbnailEmojis && h.thumbnailEmojis.length > 0
            ? JSON.stringify(h.thumbnailEmojis)
            : null,
          h.thumbnailStyle ?? 'auto',
          h.thumbnailTimestamp ?? null,
          now,
          now
        );
      }
    });
    tx();
  },

  createHighlight(h: HighlightRecord): HighlightRecord {
    const parent = db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(h.projectId);
    if (!parent) {
      throw new Error('Parent project no longer exists.');
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO highlights (
        id, project_id, start_time, end_time, duration, title, hook_headline, hook_style, description,
        category_id, category_name, secondary_category_name, selection_explanation,
        keywords_json, criteria_breakdown_json, status, editing_profile,
        subtitle_style, highlight_color, crop_mode, dynamic_zoom, normalize_audio,
        watermark_enabled, logo_enabled, cta_overlay_enabled, rendered_video_path, rendered_video_url, qc_report_json, compliance_audit_json,
        youtube_intelligence_json, comment_strategy_json,
        edit_segments_json, bgm_vibe, custom_bgm_id, transition_style, camera_energy, jump_cut_pacing,
        sfx_mode, hook_sfx, custom_sfx_id, focus_keyframes_json, parent_highlight_id, variant_label,
        thumbnail_path, thumbnail_url, thumbnail_text, thumbnail_emojis_json, thumbnail_style, thumbnail_timestamp,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      h.id,
      h.projectId,
      h.startTime,
      h.endTime,
      h.duration,
      h.title,
      h.hookHeadline ?? null,
      h.hookStyle ?? 'auto',
      h.description,
      h.categoryId,
      h.categoryName,
      h.secondaryCategoryName,
      h.selectionExplanation,
      JSON.stringify(h.keywords),
      JSON.stringify(h.criteriaBreakdown),
      h.status,
      h.editingProfile,
      h.subtitleStyle,
      h.highlightColor,
      h.cropMode,
      h.dynamicZoom ? 1 : 0,
      h.normalizeAudio ? 1 : 0,
      h.watermarkEnabled ? 1 : 0,
      h.logoEnabled !== false ? 1 : 0,
      h.ctaOverlayEnabled !== false ? 1 : 0,
      null,
      h.renderedVideoUrl,
      h.qcReport ? JSON.stringify(h.qcReport) : null,
      h.complianceAudit ? JSON.stringify(h.complianceAudit) : null,
      h.youtubeIntelligence ? JSON.stringify(h.youtubeIntelligence) : null,
      h.commentStrategy ? JSON.stringify(h.commentStrategy) : null,
      h.editSegments && h.editSegments.length > 0 ? JSON.stringify(h.editSegments) : null,
      h.bgmVibe ?? 'auto',
      h.customBgmId ?? null,
      h.transitionStyle ?? 'auto',
      h.cameraEnergy ?? 'auto',
      h.jumpCutPacing ?? 'auto',
      h.sfxMode ?? 'auto',
      h.hookSfx ?? 'auto',
      h.customSfxId ?? null,
      h.focusKeyframes && h.focusKeyframes.length > 0 ? JSON.stringify(h.focusKeyframes) : null,
      h.parentHighlightId ?? null,
      h.variantLabel ?? null,
      null,
      h.thumbnailUrl ?? null,
      h.thumbnailText ?? null,
      h.thumbnailEmojis && h.thumbnailEmojis.length > 0 ? JSON.stringify(h.thumbnailEmojis) : null,
      h.thumbnailStyle ?? 'auto',
      h.thumbnailTimestamp ?? null,
      now,
      now
    );
    const created = this.getHighlightInternal(h.id)!;
    const { renderedVideoPath: _rvp, thumbnailPath: _tp, ...pub } = created;
    return pub;
  },

  listHighlights(projectId?: string): HighlightRecord[] {
    const rows = projectId
      ? (db
          .prepare(`SELECT * FROM highlights WHERE project_id = ? ORDER BY start_time ASC, created_at ASC`)
          .all(projectId) as Record<string, unknown>[])
      : (db.prepare(`SELECT * FROM highlights ORDER BY created_at DESC`).all() as Record<
          string,
          unknown
        >[]);
    return rows.map((r) => {
      const { renderedVideoPath: _rvp, thumbnailPath: _tp, ...pub } = mapHighlightRow(r);
      return pub;
    });
  },

  getHighlightInternal(id: string): HighlightRowInternal | null {
    const row = db.prepare(`SELECT * FROM highlights WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapHighlightRow(row) : null;
  },

  updateHighlight(
    id: string,
    patch: Partial<{
      startTime: number;
      endTime: number;
      duration: number;
      title: string;
      hookHeadline: string;
      hookStyle: HookOverlayStyle;
      description: string;
      status: HighlightRecord['status'];
      editingProfile: HighlightRecord['editingProfile'];
      subtitleStyle: HighlightRecord['subtitleStyle'];
      highlightColor: string;
      cropMode: HighlightRecord['cropMode'];
      dynamicZoom: boolean;
      normalizeAudio: boolean;
      watermarkEnabled: boolean;
      logoEnabled: boolean;
      ctaOverlayEnabled: boolean;
      renderedVideoPath: string | null;
      renderedVideoUrl: string | null;
      qcReport: HighlightRecord['qcReport'];
      complianceAudit: BriefComplianceAudit | null;
      youtubeIntelligence: HighlightYoutubeIntelligence | null;
      commentStrategy: CommentStrategy | null;
      editSegments: HighlightRecord['editSegments'];
      bgmVibe: HighlightRecord['bgmVibe'];
      customBgmId: string | null;
      transitionStyle: HighlightRecord['transitionStyle'];
      cameraEnergy: HighlightRecord['cameraEnergy'];
      jumpCutPacing: HighlightRecord['jumpCutPacing'];
      sfxMode: HighlightRecord['sfxMode'];
      hookSfx: HighlightRecord['hookSfx'];
      customSfxId: string | null;
      focusKeyframes: HighlightRecord['focusKeyframes'] | null;
      thumbnailPath: string | null;
      thumbnailUrl: string | null;
      thumbnailText: string;
      thumbnailEmojis: string[];
      thumbnailStyle: ThumbnailVibeStyle;
      thumbnailTimestamp: number;
    }>
  ): HighlightRecord | null {
    const existing = this.getHighlightInternal(id);
    if (!existing) return null;

    const startTime = patch.startTime ?? existing.startTime;
    const endTime = patch.endTime ?? existing.endTime;
    const duration = patch.duration ?? Math.max(1, Number((endTime - startTime).toFixed(2)));
    const nextEditSegments =
      patch.editSegments !== undefined ? patch.editSegments : existing.editSegments;
    const nextFocusKeyframes =
      patch.focusKeyframes !== undefined ? patch.focusKeyframes : existing.focusKeyframes;
    const nextThumbEmojis =
      patch.thumbnailEmojis !== undefined ? patch.thumbnailEmojis : existing.thumbnailEmojis;

    db.prepare(
      `UPDATE highlights SET
        start_time = ?, end_time = ?, duration = ?, title = ?, hook_headline = ?, hook_style = ?, description = ?,
        status = ?, editing_profile = ?, subtitle_style = ?, highlight_color = ?,
        crop_mode = ?, dynamic_zoom = ?, normalize_audio = ?, watermark_enabled = ?, logo_enabled = ?, cta_overlay_enabled = ?,
        rendered_video_path = ?, rendered_video_url = ?, qc_report_json = ?, compliance_audit_json = ?,
        youtube_intelligence_json = ?, comment_strategy_json = ?,
        edit_segments_json = ?, bgm_vibe = ?, custom_bgm_id = ?, transition_style = ?, camera_energy = ?,
        jump_cut_pacing = ?, sfx_mode = ?, hook_sfx = ?, custom_sfx_id = ?, focus_keyframes_json = ?,
        thumbnail_path = ?, thumbnail_url = ?, thumbnail_text = ?, thumbnail_emojis_json = ?,
        thumbnail_style = ?, thumbnail_timestamp = ?, updated_at = ?
      WHERE id = ?`
    ).run(
      startTime,
      endTime,
      duration,
      patch.title ?? existing.title,
      patch.hookHeadline !== undefined ? patch.hookHeadline : existing.hookHeadline ?? null,
      patch.hookStyle ?? existing.hookStyle ?? 'auto',
      patch.description ?? existing.description,
      patch.status ?? existing.status,
      patch.editingProfile ?? existing.editingProfile,
      patch.subtitleStyle ?? existing.subtitleStyle,
      patch.highlightColor ?? existing.highlightColor,
      patch.cropMode ?? existing.cropMode,
      (patch.dynamicZoom ?? existing.dynamicZoom) ? 1 : 0,
      (patch.normalizeAudio ?? existing.normalizeAudio) ? 1 : 0,
      (patch.watermarkEnabled ?? existing.watermarkEnabled) ? 1 : 0,
      (patch.logoEnabled ?? existing.logoEnabled ?? true) ? 1 : 0,
      (patch.ctaOverlayEnabled ?? existing.ctaOverlayEnabled ?? true) ? 1 : 0,
      patch.renderedVideoPath !== undefined ? patch.renderedVideoPath : existing.renderedVideoPath,
      patch.renderedVideoUrl !== undefined ? patch.renderedVideoUrl : existing.renderedVideoUrl,
      patch.qcReport !== undefined
        ? patch.qcReport
          ? JSON.stringify(patch.qcReport)
          : null
        : existing.qcReport
        ? JSON.stringify(existing.qcReport)
        : null,
      patch.complianceAudit !== undefined
        ? patch.complianceAudit
          ? JSON.stringify(patch.complianceAudit)
          : null
        : existing.complianceAudit
        ? JSON.stringify(existing.complianceAudit)
        : null,
      patch.youtubeIntelligence !== undefined
        ? patch.youtubeIntelligence
          ? JSON.stringify(patch.youtubeIntelligence)
          : null
        : existing.youtubeIntelligence
        ? JSON.stringify(existing.youtubeIntelligence)
        : null,
      patch.commentStrategy !== undefined
        ? patch.commentStrategy
          ? JSON.stringify(patch.commentStrategy)
          : null
        : existing.commentStrategy
        ? JSON.stringify(existing.commentStrategy)
        : null,
      nextEditSegments && nextEditSegments.length > 0 ? JSON.stringify(nextEditSegments) : null,
      patch.bgmVibe ?? existing.bgmVibe ?? 'auto',
      patch.customBgmId !== undefined ? patch.customBgmId : existing.customBgmId ?? null,
      patch.transitionStyle ?? existing.transitionStyle ?? 'auto',
      patch.cameraEnergy ?? existing.cameraEnergy ?? 'auto',
      patch.jumpCutPacing ?? existing.jumpCutPacing ?? 'auto',
      patch.sfxMode ?? existing.sfxMode ?? 'auto',
      patch.hookSfx ?? existing.hookSfx ?? 'auto',
      patch.customSfxId !== undefined ? patch.customSfxId : existing.customSfxId ?? null,
      nextFocusKeyframes && nextFocusKeyframes.length > 0
        ? JSON.stringify(nextFocusKeyframes)
        : null,
      patch.thumbnailPath !== undefined ? patch.thumbnailPath : existing.thumbnailPath,
      patch.thumbnailUrl !== undefined ? patch.thumbnailUrl : existing.thumbnailUrl ?? null,
      patch.thumbnailText !== undefined ? patch.thumbnailText : existing.thumbnailText ?? null,
      nextThumbEmojis && nextThumbEmojis.length > 0 ? JSON.stringify(nextThumbEmojis) : null,
      patch.thumbnailStyle ?? existing.thumbnailStyle ?? 'auto',
      patch.thumbnailTimestamp !== undefined
        ? patch.thumbnailTimestamp
        : existing.thumbnailTimestamp ?? null,
      new Date().toISOString(),
      id
    );

    const updated = this.getHighlightInternal(id);
    if (!updated) return null;
    const { renderedVideoPath: _rvp, thumbnailPath: _tp, ...pub } = updated;
    return pub;
  },

  createExport(params: ExportRecord & { videoPath: string; metadataJsonPath: string }): ExportRecord {
    const parentProject = db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(params.projectId);
    const parentHighlight = db
      .prepare(`SELECT 1 FROM highlights WHERE id = ? AND project_id = ?`)
      .get(params.highlightId, params.projectId);
    if (!parentProject || !parentHighlight) {
      throw new Error('Source project or highlight was removed before export finished.');
    }
    const seoMetaJson =
      (params.seoQueries && params.seoQueries.length > 0) ||
      (params.seoTags && params.seoTags.length > 0)
        ? JSON.stringify({
            seoQueries: params.seoQueries ?? [],
            seoTags: params.seoTags ?? [],
          })
        : null;
    db.prepare(
      `INSERT INTO exports (
        id, project_id, project_title, highlight_id, clip_title, category_id, category_name,
        editing_profile, video_path, video_url, thumbnail_url, metadata_json_path, metadata_json_url,
        output_dir, resolution, duration, file_size, platforms_json, compliance_audit_json, seo_meta_json, comment_strategy_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.id,
      params.projectId,
      params.projectTitle,
      params.highlightId,
      params.clipTitle,
      params.categoryId,
      params.categoryName,
      params.editingProfile,
      params.videoPath,
      params.videoUrl,
      params.thumbnailUrl ?? null,
      params.metadataJsonPath,
      params.metadataJsonUrl,
      params.outputDir,
      params.resolution,
      params.duration,
      params.fileSize,
      JSON.stringify(params.platforms),
      params.complianceAudit ? JSON.stringify(params.complianceAudit) : null,
      seoMetaJson,
      params.commentStrategy ? JSON.stringify(params.commentStrategy) : null,
      params.createdAt
    );
    return params;
  },

  getRecentChannelQuestions(excludeId?: string, limit = 40): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const addText = (val: unknown) => {
      const clean = typeof val === 'string' ? val.trim() : '';
      if (!clean || clean.length < 8) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };

    try {
      const hlRows = db
        .prepare(
          `SELECT id, comment_strategy_json FROM highlights WHERE comment_strategy_json IS NOT NULL ORDER BY updated_at DESC LIMIT 30`
        )
        .all() as Array<{ id: string; comment_strategy_json: string }>;
      for (const r of hlRows) {
        if (excludeId && r.id === excludeId) continue;
        try {
          const cs = JSON.parse(r.comment_strategy_json) as CommentStrategy;
          addText(cs.placementPlan?.opening?.text);
          addText(cs.placementPlan?.middle?.text);
          addText(cs.placementPlan?.ending?.text);
          addText(cs.pinnedComment);
          for (const c of cs.candidates ?? []) addText(c?.text);
        } catch {
          // skip invalid JSON
        }
        if (out.length >= limit) break;
      }
    } catch {
      // ignore if table missing
    }

    if (out.length < limit) {
      try {
        const longRows = db
          .prepare(
            `SELECT id, export_pack_json FROM long_projects WHERE export_pack_json IS NOT NULL ORDER BY updated_at DESC LIMIT 20`
          )
          .all() as Array<{ id: string; export_pack_json: string }>;
        for (const r of longRows) {
          if (excludeId && r.id === excludeId) continue;
          try {
            const ep = JSON.parse(r.export_pack_json) as LongFormExportPack;
            const cs = ep.commentStrategy;
            if (!cs) continue;
            addText(cs.placementPlan?.opening?.text);
            addText(cs.placementPlan?.middle?.text);
            addText(cs.placementPlan?.ending?.text);
            addText(cs.pinnedComment);
            for (const c of cs.candidates ?? []) addText(c?.text);
          } catch {
            // skip invalid JSON
          }
          if (out.length >= limit) break;
        }
      } catch {
        // ignore
      }
    }

    return out.slice(0, limit);
  },

  listExports(): ExportRecord[] {
    const rows = db.prepare(`SELECT * FROM exports ORDER BY created_at DESC`).all() as Record<
      string,
      unknown
    >[];
    return rows.map(mapExportRow);
  },

  listAudioAssets(kind?: 'bgm' | 'sfx'): AudioAssetRecord[] {
    const rows = kind
      ? (db
          .prepare(`SELECT * FROM audio_assets WHERE kind = ? ORDER BY created_at DESC`)
          .all(kind) as Record<string, unknown>[])
      : (db.prepare(`SELECT * FROM audio_assets ORDER BY created_at DESC`).all() as Record<
          string,
          unknown
        >[]);
    return rows.map((r) => {
      const { filePath: _fp, ...pub } = mapAudioAssetRow(r);
      return pub;
    });
  },

  getAudioAssetInternal(id: string): AudioAssetRowInternal | null {
    const row = db.prepare(`SELECT * FROM audio_assets WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapAudioAssetRow(row) : null;
  },

  createAudioAsset(params: AudioAssetRowInternal): AudioAssetRecord {
    db.prepare(
      `INSERT INTO audio_assets (id, name, kind, cue_or_vibe, filename, file_path, file_url, duration, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.id,
      params.name,
      params.kind,
      params.cueOrVibe ?? null,
      params.filename,
      params.filePath,
      params.fileUrl,
      params.duration,
      params.createdAt
    );
    const { filePath: _fp, ...pub } = params;
    return pub;
  },

  deleteAudioAsset(id: string): AudioAssetRowInternal | null {
    const existing = this.getAudioAssetInternal(id);
    if (!existing) return null;
    db.prepare(`DELETE FROM audio_assets WHERE id = ?`).run(id);
    return existing;
  },

  getSettings(): StudioSettings {
    const row = db
      .prepare(`SELECT value_json FROM settings WHERE key = 'studio_settings'`)
      .get() as { value_json: string } | undefined;
    if (!row) {
      return DEFAULT_STUDIO_SETTINGS;
    }
    try {
      const parsed = JSON.parse(row.value_json) as Partial<StudioSettings>;
      return {
        ...DEFAULT_STUDIO_SETTINGS,
        ...parsed,
        customCategories: Array.isArray(parsed.customCategories) ? parsed.customCategories : [],
      };
    } catch {
      return DEFAULT_STUDIO_SETTINGS;
    }
  },

  saveSettings(settings: StudioSettings): StudioSettings {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('studio_settings', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(settings), new Date().toISOString());
    return this.getSettings();
  },

  getGrowthWorkspace(): GrowthWorkspaceSnapshot {
    const empty: GrowthWorkspaceSnapshot = {
      retention: null,
      nicheResearch: null,
      scriptLab: null,
      comments: null,
      publishingPlan: null,
      channelAudit: null,
      updatedAt: null,
    };
    const row = db
      .prepare(`SELECT value_json FROM settings WHERE key = 'growth_workspace'`)
      .get() as { value_json: string } | undefined;
    if (!row) return empty;
    try {
      const parsed = JSON.parse(row.value_json) as Partial<GrowthWorkspaceSnapshot>;
      return {
        ...empty,
        ...parsed,
      };
    } catch {
      return empty;
    }
  },

  saveGrowthWorkspacePatch(patch: Partial<GrowthWorkspaceSnapshot>): GrowthWorkspaceSnapshot {
    const current = this.getGrowthWorkspace();
    const merged: GrowthWorkspaceSnapshot = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('growth_workspace', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(merged), merged.updatedAt);
    return merged;
  },

  getProjectProductionReport(projectId: string): ProductionReport | null {
    const row = db
      .prepare(`SELECT value_json FROM settings WHERE key = ?`)
      .get(`production_report_${projectId}`) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as ProductionReport;
    } catch {
      return null;
    }
  },

  saveProjectProductionReport(projectId: string, report: ProductionReport): ProductionReport {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(`production_report_${projectId}`, JSON.stringify(report), report.generatedAt);
    return report;
  },
};

export interface LongFormProjectInternal extends LongFormProject {
  finalVideoPath: string | null;
  thumbnailPath: string | null;
}

export interface LongFormChapterInternal extends LongFormChapter {
  chapterVideoPath: string | null;
}

export interface LongFormSceneInternal extends LongFormScene {
  audioPath: string | null;
  visualAssetPath: string | null;
  renderPath: string | null;
}

export interface LongFormAssetInternal extends LongFormAsset {
  filePath: string;
}

function safeParseJson<T>(raw: unknown): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return null;
  }
}

function mapLongProjectRow(row: Record<string, unknown>): LongFormProjectInternal {
  return {
    id: String(row.id),
    title: String(row.title),
    prompt: String(row.prompt),
    languageCode: String(row.language_code || 'en') as NarrationLanguageCode,
    voiceName: String(row.voice_name || 'Charon') as LongFormVoiceName,
    voiceEmotion: (row.voice_emotion ? String(row.voice_emotion) : 'auto') as VoiceEmotionTone,
    targetDurationMinutes: Number(row.target_duration_minutes ?? 10),
    visualStyle: String(row.visual_style || 'auto') as LongFormVisualStyle,
    aspectRatio: String(row.aspect_ratio || '16:9') as LongFormAspectRatio,
    resolution: String(row.resolution || '1920x1080') as LongFormResolution,
    bgmMood: String(row.bgm_mood || 'auto') as LongFormBgmMood,
    researchMode: Boolean(row.research_mode),
    burnSubtitles: Boolean(row.burn_subtitles),
    shortsMode: Boolean(row.shorts_mode),
    lockVerbatim: Boolean(row.lock_verbatim),
    comfyuiUrl: row.comfyui_url ? String(row.comfyui_url) : null,
    ollamaUrl: row.ollama_url ? String(row.ollama_url) : null,
    status: String(row.status || 'queued') as LongFormStatus,
    currentStage: String(row.current_stage || 'queued'),
    progress: Number(row.progress ?? 0),
    stageMessage: String(row.stage_message ?? ''),
    errorMessage: row.error_message ? String(row.error_message) : null,
    plan: safeParseJson<VideoProjectPlan>(row.plan_json),
    retentionStrategy: (row.retention_strategy ? String(row.retention_strategy) : 'auto') as RetentionStrategyId,
    retentionPlan: safeParseJson<RetentionPlan>(row.retention_plan_json),
    retentionSummary: safeParseJson<ProjectRetentionSummary>(row.retention_summary_json),
    research: safeParseJson<ResearchBrief>(row.research_json),
    qcReport: safeParseJson<LongFormQCReport>(row.qc_report_json),
    exportPack: safeParseJson<LongFormExportPack>(row.export_pack_json),
    finalVideoPath: row.final_video_path ? String(row.final_video_path) : null,
    finalVideoUrl: row.final_video_url ? String(row.final_video_url) : null,
    thumbnailPath: row.thumbnail_path ? String(row.thumbnail_path) : null,
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    actualDurationSec: Number(row.actual_duration_sec ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function sanitizeLongProject(row: LongFormProjectInternal): LongFormProject {
  const { finalVideoPath: _fvp, thumbnailPath: _tp, ...pub } = row;
  return pub;
}

function mapLongChapterRow(row: Record<string, unknown>): LongFormChapterInternal {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    orderIndex: Number(row.order_index),
    title: String(row.title),
    summary: String(row.summary ?? ''),
    scriptText: String(row.script_text ?? ''),
    targetDurationSec: Number(row.target_duration_sec ?? 60),
    actualDurationSec: Number(row.actual_duration_sec ?? 0),
    bgmMood: String(row.bgm_mood || 'lofi-warm') as LongFormChapter['bgmMood'],
    scriptStatus: String(row.script_status || 'pending') as SubTaskStatus,
    storyboardStatus: String(row.storyboard_status || 'pending') as SubTaskStatus,
    assemblyStatus: String(row.assembly_status || 'pending') as SubTaskStatus,
    chapterVideoPath: row.chapter_video_path ? String(row.chapter_video_path) : null,
    chapterVideoUrl: row.chapter_video_url ? String(row.chapter_video_url) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function sanitizeLongChapter(row: LongFormChapterInternal): LongFormChapter {
  const { chapterVideoPath: _cvp, ...pub } = row;
  return pub;
}

function mapLongSceneRow(row: Record<string, unknown>): LongFormSceneInternal {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    chapterId: String(row.chapter_id),
    chapterIndex: Number(row.chapter_index),
    orderIndex: Number(row.order_index),
    narrationText: String(row.narration_text),
    subtitleText: String(row.subtitle_text),
    headline: String(row.headline ?? ''),
    subtext: String(row.subtext ?? ''),
    visualPrompt: String(row.visual_prompt ?? ''),
    visualMethod: String(row.visual_method || 'editorial-graphic') as LongFormScene['visualMethod'],
    visualData: safeParseJson<SceneVisualData>(row.visual_data_json),
    cameraMotion: String(row.camera_motion || 'zoom-in') as LongFormScene['cameraMotion'],
    transition: String(row.transition || 'dissolve') as LongFormScene['transition'],
    userAssetId: row.user_asset_id ? String(row.user_asset_id) : null,
    audioStatus: String(row.audio_status || 'pending') as SubTaskStatus,
    audioPath: row.audio_path ? String(row.audio_path) : null,
    audioUrl: row.audio_url ? String(row.audio_url) : null,
    audioDurationSec: Number(row.audio_duration_sec ?? 0),
    visualStatus: String(row.visual_status || 'pending') as SubTaskStatus,
    visualAssetPath: row.visual_asset_path ? String(row.visual_asset_path) : null,
    visualAssetUrl: row.visual_asset_url ? String(row.visual_asset_url) : null,
    renderStatus: String(row.render_status || 'pending') as SubTaskStatus,
    renderPath: row.render_path ? String(row.render_path) : null,
    renderUrl: row.render_url ? String(row.render_url) : null,
    visualBeats: safeParseJson<SceneVisualBeat[]>(row.visual_beats_json),
    retentionScore: safeParseJson<SceneRetentionScore>(row.retention_score_json),
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function sanitizeLongScene(row: LongFormSceneInternal): LongFormScene {
  const { audioPath: _ap, visualAssetPath: _vap, renderPath: _rp, visualBeats, ...pub } = row;
  return {
    ...pub,
    visualBeats: Array.isArray(visualBeats)
      ? visualBeats.map(({ imagePath: _ip, ...rest }) => rest)
      : null,
  };
}

function mapLongAssetRow(row: Record<string, unknown>): LongFormAssetInternal {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    filename: String(row.filename),
    originalName: String(row.original_name),
    kind: String(row.kind) as LongFormAsset['kind'],
    mimeType: String(row.mime_type),
    filePath: String(row.file_path),
    url: String(row.url),
    createdAt: String(row.created_at),
  };
}

function mapLongJobRow(row: Record<string, unknown>): LongFormJob {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    stage: String(row.stage),
    status: String(row.status) as LongFormJob['status'],
    detail: String(row.detail ?? ''),
    startedAt: String(row.started_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

export const longStore = {
  createProject(params: {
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
    comfyuiUrl?: string | null;
    ollamaUrl?: string | null;
    retentionStrategy?: RetentionStrategyId;
  }): LongFormProject {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO long_projects (
        id, title, prompt, language_code, voice_name, voice_emotion, target_duration_minutes,
        visual_style, aspect_ratio, resolution, bgm_mood, research_mode, burn_subtitles,
        shorts_mode, lock_verbatim, comfyui_url, ollama_url, retention_strategy, status, current_stage, progress, stage_message,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', 0, 'Queued for retention-first long-form production', ?, ?)`
    ).run(
      params.id,
      params.title,
      params.prompt,
      params.languageCode,
      params.voiceName,
      params.voiceEmotion || 'auto',
      params.targetDurationMinutes,
      params.visualStyle,
      params.aspectRatio,
      params.resolution,
      params.bgmMood,
      params.researchMode ? 1 : 0,
      params.burnSubtitles ? 1 : 0,
      params.shortsMode ? 1 : 0,
      params.lockVerbatim ? 1 : 0,
      params.comfyuiUrl?.trim() || null,
      params.ollamaUrl?.trim() || null,
      params.retentionStrategy || 'auto',
      now,
      now
    );
    return this.getProject(params.id)!;
  },

  listProjects(): LongFormProject[] {
    const rows = db
      .prepare(`SELECT * FROM long_projects ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => sanitizeLongProject(mapLongProjectRow(r)));
  },

  getProjectInternal(id: string): LongFormProjectInternal | null {
    const row = db
      .prepare(`SELECT * FROM long_projects WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapLongProjectRow(row) : null;
  },

  getProject(id: string): LongFormProject | null {
    const row = this.getProjectInternal(id);
    return row ? sanitizeLongProject(row) : null;
  },

  getProjectDetail(id: string): LongFormProjectDetail | null {
    const project = this.getProject(id);
    if (!project) return null;
    const chapters = this.listChapters(id).map(sanitizeLongChapter);
    const scenes = this.listScenesByProject(id).map(sanitizeLongScene);
    const assets = this.listAssets(id).map(({ filePath: _fp, ...pub }) => pub);
    const jobs = this.listJobs(id);
    return { project, chapters, scenes, assets, jobs };
  },

  updateProject(
    id: string,
    patch: Partial<{
      title: string;
      status: LongFormStatus;
      currentStage: string;
      progress: number;
      stageMessage: string;
      errorMessage: string | null;
      plan: VideoProjectPlan | null;
      retentionStrategy: RetentionStrategyId;
      retentionPlan: RetentionPlan | null;
      retentionSummary: ProjectRetentionSummary | null;
      research: ResearchBrief | null;
      qcReport: LongFormQCReport | null;
      exportPack: LongFormExportPack | null;
      finalVideoPath: string | null;
      finalVideoUrl: string | null;
      thumbnailPath: string | null;
      thumbnailUrl: string | null;
      actualDurationSec: number;
      comfyuiUrl: string | null;
      ollamaUrl: string | null;
    }>
  ): LongFormProject | null {
    const existing = this.getProjectInternal(id);
    if (!existing) return null;
    db.prepare(
      `UPDATE long_projects SET
        title = ?, status = ?, current_stage = ?, progress = ?, stage_message = ?,
        error_message = ?, plan_json = ?, retention_strategy = ?, retention_plan_json = ?, retention_summary_json = ?,
        research_json = ?, qc_report_json = ?,
        export_pack_json = ?, final_video_path = ?, final_video_url = ?,
        thumbnail_path = ?, thumbnail_url = ?, actual_duration_sec = ?,
        comfyui_url = ?, ollama_url = ?, updated_at = ?
      WHERE id = ?`
    ).run(
      patch.title ?? existing.title,
      patch.status ?? existing.status,
      patch.currentStage ?? existing.currentStage,
      patch.progress ?? existing.progress,
      patch.stageMessage ?? existing.stageMessage,
      patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
      patch.plan !== undefined
        ? patch.plan
          ? JSON.stringify(patch.plan)
          : null
        : existing.plan
        ? JSON.stringify(existing.plan)
        : null,
      patch.retentionStrategy ?? existing.retentionStrategy ?? 'auto',
      patch.retentionPlan !== undefined
        ? patch.retentionPlan
          ? JSON.stringify(patch.retentionPlan)
          : null
        : existing.retentionPlan
        ? JSON.stringify(existing.retentionPlan)
        : null,
      patch.retentionSummary !== undefined
        ? patch.retentionSummary
          ? JSON.stringify(patch.retentionSummary)
          : null
        : existing.retentionSummary
        ? JSON.stringify(existing.retentionSummary)
        : null,
      patch.research !== undefined
        ? patch.research
          ? JSON.stringify(patch.research)
          : null
        : existing.research
        ? JSON.stringify(existing.research)
        : null,
      patch.qcReport !== undefined
        ? patch.qcReport
          ? JSON.stringify(patch.qcReport)
          : null
        : existing.qcReport
        ? JSON.stringify(existing.qcReport)
        : null,
      patch.exportPack !== undefined
        ? patch.exportPack
          ? JSON.stringify(patch.exportPack)
          : null
        : existing.exportPack
        ? JSON.stringify(existing.exportPack)
        : null,
      patch.finalVideoPath !== undefined ? patch.finalVideoPath : existing.finalVideoPath,
      patch.finalVideoUrl !== undefined ? patch.finalVideoUrl : existing.finalVideoUrl,
      patch.thumbnailPath !== undefined ? patch.thumbnailPath : existing.thumbnailPath,
      patch.thumbnailUrl !== undefined ? patch.thumbnailUrl : existing.thumbnailUrl,
      patch.actualDurationSec ?? existing.actualDurationSec,
      patch.comfyuiUrl !== undefined ? patch.comfyuiUrl : existing.comfyuiUrl,
      patch.ollamaUrl !== undefined ? patch.ollamaUrl : existing.ollamaUrl,
      new Date().toISOString(),
      id
    );
    return this.getProject(id);
  },

  listRetentionAnalytics(): RetentionAnalyticsEntry[] {
    const row = db
      .prepare(`SELECT value_json FROM settings WHERE key = 'retention_learning_entries'`)
      .get() as { value_json: string } | undefined;
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.value_json) as RetentionAnalyticsEntry[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  saveRetentionAnalytics(entries: RetentionAnalyticsEntry[]): RetentionAnalyticsEntry[] {
    db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('retention_learning_entries', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(JSON.stringify(entries), new Date().toISOString());
    return entries;
  },

  addRetentionAnalyticsEntry(entry: RetentionAnalyticsEntry): RetentionAnalyticsEntry[] {
    const list = this.listRetentionAnalytics();
    const next = [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, 100);
    return this.saveRetentionAnalytics(next);
  },

  deleteRetentionAnalyticsEntry(entryId: string): RetentionAnalyticsEntry[] {
    const next = this.listRetentionAnalytics().filter((e) => e.id !== entryId);
    return this.saveRetentionAnalytics(next);
  },

  deleteProject(id: string): void {
    db.prepare(`DELETE FROM long_projects WHERE id = ?`).run(id);
  },

  recoverInterruptedLongProjects(): void {
    const activeStatuses = [
      'queued',
      'planning',
      'retention_planning',
      'researching',
      'scripting',
      'storyboarding',
      'retention_scoring',
      'producing_audio',
      'producing_visuals',
      'rendering_scenes',
      'assembling',
      'qc_checking',
    ];
    const placeholders = activeStatuses.map(() => '?').join(',');
    const msg =
      'Pipeline paused after server restart. All completed chapters and scenes are preserved—click Resume to continue.';
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE long_projects
       SET status = 'paused', stage_message = ?, error_message = NULL, updated_at = ?
       WHERE status IN (${placeholders})`
    ).run(msg, now, ...activeStatuses);

    // Reset any mid-flight sub-tasks from 'running' back to 'pending' so Resume re-runs them cleanly
    db.prepare(`UPDATE long_chapters SET script_status = 'pending' WHERE script_status = 'running'`).run();
    db.prepare(
      `UPDATE long_chapters SET storyboard_status = 'pending' WHERE storyboard_status = 'running'`
    ).run();
    db.prepare(`UPDATE long_chapters SET assembly_status = 'pending' WHERE assembly_status = 'running'`).run();
    db.prepare(`UPDATE long_scenes SET audio_status = 'pending' WHERE audio_status = 'running'`).run();
    db.prepare(`UPDATE long_scenes SET visual_status = 'pending' WHERE visual_status = 'running'`).run();
    db.prepare(`UPDATE long_scenes SET render_status = 'pending' WHERE render_status = 'running'`).run();
  },

  replaceChapters(
    projectId: string,
    chapters: Array<{
      id: string;
      orderIndex: number;
      title: string;
      summary: string;
      targetDurationSec: number;
      bgmMood: LongFormChapter['bgmMood'];
    }>
  ): LongFormChapterInternal[] {
    const now = new Date().toISOString();
    const del = db.prepare(`DELETE FROM long_chapters WHERE project_id = ?`);
    const ins = db.prepare(
      `INSERT INTO long_chapters (
        id, project_id, order_index, title, summary, script_text,
        target_duration_sec, actual_duration_sec, bgm_mood,
        script_status, storyboard_status, assembly_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, 0, ?, 'pending', 'pending', 'pending', ?, ?)`
    );
    const tx = db.transaction(() => {
      const parent = db.prepare(`SELECT 1 FROM long_projects WHERE id = ?`).get(projectId);
      if (!parent) return;
      del.run(projectId);
      for (const ch of chapters) {
        ins.run(
          ch.id,
          projectId,
          ch.orderIndex,
          ch.title,
          ch.summary,
          ch.targetDurationSec,
          ch.bgmMood,
          now,
          now
        );
      }
    });
    tx();
    return this.listChapters(projectId);
  },

  listChapters(projectId: string): LongFormChapterInternal[] {
    const rows = db
      .prepare(`SELECT * FROM long_chapters WHERE project_id = ? ORDER BY order_index ASC`)
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapLongChapterRow);
  },

  getChapter(chapterId: string): LongFormChapterInternal | null {
    const row = db
      .prepare(`SELECT * FROM long_chapters WHERE id = ?`)
      .get(chapterId) as Record<string, unknown> | undefined;
    return row ? mapLongChapterRow(row) : null;
  },

  updateChapter(
    chapterId: string,
    patch: Partial<{
      title: string;
      summary: string;
      scriptText: string;
      actualDurationSec: number;
      bgmMood: LongFormChapter['bgmMood'];
      scriptStatus: SubTaskStatus;
      storyboardStatus: SubTaskStatus;
      assemblyStatus: SubTaskStatus;
      chapterVideoPath: string | null;
      chapterVideoUrl: string | null;
    }>
  ): LongFormChapterInternal | null {
    const existing = this.getChapter(chapterId);
    if (!existing) return null;
    db.prepare(
      `UPDATE long_chapters SET
        title = ?, summary = ?, script_text = ?, actual_duration_sec = ?, bgm_mood = ?,
        script_status = ?, storyboard_status = ?, assembly_status = ?,
        chapter_video_path = ?, chapter_video_url = ?, updated_at = ?
      WHERE id = ?`
    ).run(
      patch.title ?? existing.title,
      patch.summary ?? existing.summary,
      patch.scriptText ?? existing.scriptText,
      patch.actualDurationSec ?? existing.actualDurationSec,
      patch.bgmMood ?? existing.bgmMood,
      patch.scriptStatus ?? existing.scriptStatus,
      patch.storyboardStatus ?? existing.storyboardStatus,
      patch.assemblyStatus ?? existing.assemblyStatus,
      patch.chapterVideoPath !== undefined ? patch.chapterVideoPath : existing.chapterVideoPath,
      patch.chapterVideoUrl !== undefined ? patch.chapterVideoUrl : existing.chapterVideoUrl,
      new Date().toISOString(),
      chapterId
    );
    return this.getChapter(chapterId);
  },

  replaceChapterScenes(
    projectId: string,
    chapterId: string,
    chapterIndex: number,
    scenes: Array<{
      id: string;
      orderIndex: number;
      narrationText: string;
      subtitleText: string;
      headline: string;
      subtext: string;
      visualPrompt: string;
      visualMethod: LongFormScene['visualMethod'];
      visualData: SceneVisualData | null;
      cameraMotion: LongFormScene['cameraMotion'];
      transition: LongFormScene['transition'];
      userAssetId?: string | null;
    }>
  ): LongFormSceneInternal[] {
    const now = new Date().toISOString();
    const del = db.prepare(`DELETE FROM long_scenes WHERE chapter_id = ?`);
    const ins = db.prepare(
      `INSERT INTO long_scenes (
        id, project_id, chapter_id, chapter_index, order_index,
        narration_text, subtitle_text, headline, subtext, visual_prompt,
        visual_method, visual_data_json, camera_motion, transition, user_asset_id,
        audio_status, visual_status, render_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 'pending', ?, ?)`
    );
    const tx = db.transaction(() => {
      const parentChapter = db
        .prepare(`SELECT 1 FROM long_chapters WHERE id = ? AND project_id = ?`)
        .get(chapterId, projectId);
      if (!parentChapter) return;
      del.run(chapterId);
      for (const sc of scenes) {
        ins.run(
          sc.id,
          projectId,
          chapterId,
          chapterIndex,
          sc.orderIndex,
          sc.narrationText,
          sc.subtitleText,
          sc.headline,
          sc.subtext,
          sc.visualPrompt,
          sc.visualMethod,
          sc.visualData ? JSON.stringify(sc.visualData) : null,
          sc.cameraMotion,
          sc.transition,
          sc.userAssetId ?? null,
          now,
          now
        );
      }
    });
    tx();
    return this.listScenesByChapter(chapterId);
  },

  listScenesByChapter(chapterId: string): LongFormSceneInternal[] {
    const rows = db
      .prepare(`SELECT * FROM long_scenes WHERE chapter_id = ? ORDER BY order_index ASC`)
      .all(chapterId) as Record<string, unknown>[];
    return rows.map(mapLongSceneRow);
  },

  listScenesByProject(projectId: string): LongFormSceneInternal[] {
    const rows = db
      .prepare(
        `SELECT * FROM long_scenes WHERE project_id = ? ORDER BY chapter_index ASC, order_index ASC`
      )
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapLongSceneRow);
  },

  getScene(sceneId: string): LongFormSceneInternal | null {
    const row = db
      .prepare(`SELECT * FROM long_scenes WHERE id = ?`)
      .get(sceneId) as Record<string, unknown> | undefined;
    return row ? mapLongSceneRow(row) : null;
  },

  updateScene(
    sceneId: string,
    patch: Partial<{
      narrationText: string;
      subtitleText: string;
      headline: string;
      subtext: string;
      visualPrompt: string;
      visualMethod: LongFormScene['visualMethod'];
      visualData: SceneVisualData | null;
      cameraMotion: LongFormScene['cameraMotion'];
      transition: LongFormScene['transition'];
      userAssetId: string | null;
      audioStatus: SubTaskStatus;
      audioPath: string | null;
      audioUrl: string | null;
      audioDurationSec: number;
      visualStatus: SubTaskStatus;
      visualAssetPath: string | null;
      visualAssetUrl: string | null;
      renderStatus: SubTaskStatus;
      renderPath: string | null;
      renderUrl: string | null;
      visualBeats: SceneVisualBeat[] | null;
      retentionScore: SceneRetentionScore | null;
      errorMessage: string | null;
    }>
  ): LongFormSceneInternal | null {
    const existing = this.getScene(sceneId);
    if (!existing) return null;
    db.prepare(
      `UPDATE long_scenes SET
        narration_text = ?, subtitle_text = ?, headline = ?, subtext = ?, visual_prompt = ?,
        visual_method = ?, visual_data_json = ?, camera_motion = ?, transition = ?, user_asset_id = ?,
        audio_status = ?, audio_path = ?, audio_url = ?, audio_duration_sec = ?,
        visual_status = ?, visual_asset_path = ?, visual_asset_url = ?,
        render_status = ?, render_path = ?, render_url = ?, visual_beats_json = ?, retention_score_json = ?, error_message = ?, updated_at = ?
      WHERE id = ?`
    ).run(
      patch.narrationText ?? existing.narrationText,
      patch.subtitleText ?? existing.subtitleText,
      patch.headline ?? existing.headline,
      patch.subtext ?? existing.subtext,
      patch.visualPrompt ?? existing.visualPrompt,
      patch.visualMethod ?? existing.visualMethod,
      patch.visualData !== undefined
        ? patch.visualData
          ? JSON.stringify(patch.visualData)
          : null
        : existing.visualData
        ? JSON.stringify(existing.visualData)
        : null,
      patch.cameraMotion ?? existing.cameraMotion,
      patch.transition ?? existing.transition,
      patch.userAssetId !== undefined ? patch.userAssetId : existing.userAssetId,
      patch.audioStatus ?? existing.audioStatus,
      patch.audioPath !== undefined ? patch.audioPath : existing.audioPath,
      patch.audioUrl !== undefined ? patch.audioUrl : existing.audioUrl,
      patch.audioDurationSec ?? existing.audioDurationSec,
      patch.visualStatus ?? existing.visualStatus,
      patch.visualAssetPath !== undefined ? patch.visualAssetPath : existing.visualAssetPath,
      patch.visualAssetUrl !== undefined ? patch.visualAssetUrl : existing.visualAssetUrl,
      patch.renderStatus ?? existing.renderStatus,
      patch.renderPath !== undefined ? patch.renderPath : existing.renderPath,
      patch.renderUrl !== undefined ? patch.renderUrl : existing.renderUrl,
      patch.visualBeats !== undefined
        ? patch.visualBeats
          ? JSON.stringify(patch.visualBeats)
          : null
        : existing.visualBeats
        ? JSON.stringify(existing.visualBeats)
        : null,
      patch.retentionScore !== undefined
        ? patch.retentionScore
          ? JSON.stringify(patch.retentionScore)
          : null
        : existing.retentionScore
        ? JSON.stringify(existing.retentionScore)
        : null,
      patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
      new Date().toISOString(),
      sceneId
    );
    return this.getScene(sceneId);
  },

  createAsset(params: LongFormAssetInternal): LongFormAssetInternal {
    const parent = db.prepare(`SELECT 1 FROM long_projects WHERE id = ?`).get(params.projectId);
    if (!parent) {
      throw new Error('Long-form project no longer exists.');
    }
    db.prepare(
      `INSERT INTO long_assets (id, project_id, filename, original_name, kind, mime_type, file_path, url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.id,
      params.projectId,
      params.filename,
      params.originalName,
      params.kind,
      params.mimeType,
      params.filePath,
      params.url,
      params.createdAt
    );
    return params;
  },

  listAssets(projectId: string): LongFormAssetInternal[] {
    const rows = db
      .prepare(`SELECT * FROM long_assets WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapLongAssetRow);
  },

  getAsset(assetId: string): LongFormAssetInternal | null {
    const row = db
      .prepare(`SELECT * FROM long_assets WHERE id = ?`)
      .get(assetId) as Record<string, unknown> | undefined;
    return row ? mapLongAssetRow(row) : null;
  },

  upsertJob(job: LongFormJob): void {
    const parent = db.prepare(`SELECT 1 FROM long_projects WHERE id = ?`).get(job.projectId);
    if (!parent) return;
    db.prepare(
      `INSERT INTO long_jobs (id, project_id, stage, status, detail, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         detail = excluded.detail,
         completed_at = excluded.completed_at`
    ).run(
      job.id,
      job.projectId,
      job.stage,
      job.status,
      job.detail,
      job.startedAt,
      job.completedAt
    );
  },

  listJobs(projectId: string): LongFormJob[] {
    const rows = db
      .prepare(`SELECT * FROM long_jobs WHERE project_id = ? ORDER BY started_at ASC`)
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapLongJobRow);
  },
};

