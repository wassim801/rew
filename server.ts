import 'dotenv/config';
import { execFile } from 'child_process';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import sharp from 'sharp';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import { renderAdaptiveClip } from './src/server/agents/adaptiveEditingAgent';
import {
  analyzeClipCameraChoreography,
  normalizeCameraKeyframes,
} from './src/server/agents/cameraDirectorAgent';
import {
  auditRenderedClipCompliance,
  generateAbHookVariantSpecs,
} from './src/server/agents/complianceAuditAgent';
import { generateCommentStrategy } from './src/server/agents/commentEngagementAgent';
import { reanalyzeProjectBrief } from './src/server/agents/contentUnderstandingAgent';
import { exportClipLocally } from './src/server/agents/exportManager';
import { generateAndScoreHighlights } from './src/server/agents/highlightAgent';
import { runProjectPipeline, runYouTubePipeline } from './src/server/agents/orchestrator';
import {
  autoHealAndRegenerateClip,
  snapBoundsToTranscriptSentences,
  validateRenderedClip,
} from './src/server/agents/qualityControlAgent';
import {
  generateHighlightThumbnail,
  generateProjectHighlightThumbnails,
  splitGraphemeEmojis,
  VALID_THUMBNAIL_STYLES,
} from './src/server/agents/thumbnailAgent';
import {
  SAMPLE_PRESETS,
  SUPPORTED_EXTENSIONS,
  synthesizeSampleVideo,
} from './src/server/agents/videoIngestionAgent';
import {
  downloadYouTubeVideo,
  fetchYouTubeMetadata,
} from './src/server/agents/youtubeIngestionAgent';
import {
  buildHighlightYoutubeIntelligence,
  optimizeClipPackagingWithAi,
} from './src/server/agents/youtubeIntelligenceAgent';
import {
  analyzeCommentsAndDraftReplies,
  buildPublishingPlan,
  generate21FormulaScriptPlan,
  parseAndAnalyzeRetentionCsv,
  rankNicheOutliers,
  runFocusedChannelAudit,
} from './src/server/agents/youtubeGrowthAgent';
import {
  autoUpgradeHighlightPackaging,
  buildAndPersistProjectProductionReport,
  generateProjectProductionPlan,
} from './src/server/agents/productionOrchestratorAgent';
import type { AutoProduceJobState } from './src/types/studio';
import { probeVideoMetadata } from './src/server/agents/videoIngestionAgent';
import {
  BUILTIN_CATEGORIES,
  EDITING_PROFILES,
  findCategoryByIdOrName,
} from './src/server/categories';
import {
  AUDIO_LIBRARY_DIR,
  EXPORTS_DIR,
  LOGOS_DIR,
  LONG_EXPORTS_DIR,
  LONG_PROJECTS_DIR,
  PROJECTS_DIR,
  UPLOADS_DIR,
  longStore,
  resolveSafePath,
  store,
} from './src/server/db';
import { formatGeminiError } from './src/server/geminiClient';
import { detectSystemHardware } from './src/server/longform/hardwareDetector';
import { parseVideoPrompt } from './src/server/longform/promptParser';
import { generateHighCtrThumbnail } from './src/server/longform/thumbnailEngine';
import { synthesizeVoicePreviewWav } from './src/server/longform/voiceProvider';
import {
  VOICE_EMOTION_PRESETS,
  type ThumbnailLayoutStyle,
  type VoiceEmotionTone,
} from './src/types/longForm';
import {
  deleteLongProjectWorkspace,
  regenerateSingleScene,
  requestCancelLongProject,
  requestPauseLongProject,
  startOrResumeLongProject,
} from './src/server/longform/orchestrator';
import {
  analyzeRetentionLearnings,
  evaluateAllScenesRetention,
  generateRetentionPlan,
  optimizeWeakSceneForRetention,
} from './src/server/longform/retentionEngine';
import {
  LONG_FORM_VISUAL_STYLES,
  LONG_FORM_VOICES,
  RETENTION_STRATEGIES,
  SUPPORTED_NARRATION_LANGUAGES,
  type LongFormAspectRatio,
  type LongFormBgmMood,
  type LongFormCameraMotion,
  type LongFormResolution,
  type LongFormVisualStyle,
  type LongFormVoiceName,
  type NarrationLanguageCode,
  type RetentionAnalyticsEntry,
  type RetentionStrategyId,
  type VisualAssetMethod,
} from './src/types/longForm';
import type {
  BriefComplianceAudit,
  CameraFocusKeyframe,
  CropFocusMode,
  EditingProfileId,
  ExportRecord,
  HighlightRecord,
  HookOverlayStyle,
  LogoPosition,
  ProjectLogoConfig,
  ProjectSourceVideo,
  RemixSegment,
  StudioSettings,
  ThumbnailVibeStyle,
} from './src/types/studio';

async function raceWithinMs<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ done: true; value: T } | { done: false }> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), timeoutMs);
  });
  try {
    return await Promise.race([
      promise.then((value) => ({ done: true as const, value })),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const execFileAsync = promisify(execFile);

function resolveServerPort(): number {
  const portIdx = process.argv.findIndex((a) => a === '--port' || a === '-p');
  if (portIdx !== -1 && process.argv[portIdx + 1]) {
    const cliPort = Number(process.argv[portIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const eqPort = process.argv.find((a) => a.startsWith('--port='));
  if (eqPort) {
    const cliPort = Number(eqPort.split('=')[1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  return Number(process.env.PORT) || 3000;
}

function resolveServerHost(): string {
  const hostIdx = process.argv.findIndex((a) => a === '--host' || a === '-h');
  if (hostIdx !== -1 && process.argv[hostIdx + 1]) {
    return process.argv[hostIdx + 1];
  }
  const eqHost = process.argv.find((a) => a.startsWith('--host='));
  if (eqHost) {
    return eqHost.split('=')[1] || '0.0.0.0';
  }
  return process.env.HOST || '0.0.0.0';
}

const PORT = resolveServerPort();
const HOST = resolveServerHost();

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeId = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${ext}`;
    cb(null, safeId);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2 GB local file support
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) {
      cb(new Error('Unsupported format. Import MP4, MOV, or MKV files.'));
      return;
    }
    cb(null, true);
  },
});

const LONG_ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.mkv']);
const longAssetUpload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 512 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!LONG_ASSET_EXTS.has(ext)) {
      cb(new Error('Unsupported asset format. Upload PNG, JPG, WEBP, MP4, MOV, or MKV.'));
      return;
    }
    cb(null, true);
  },
});

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac']);
const audioUpload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 25 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!AUDIO_EXTS.has(ext)) {
      cb(new Error('Unsupported audio format. Upload MP3, WAV, M4A, OGG, or AAC files.'));
      return;
    }
    cb(null, true);
  },
});

const LOGO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const logoUpload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB brand logo limit
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!LOGO_EXTS.has(ext)) {
      cb(new Error('Unsupported logo format. Upload PNG, JPG, or WEBP images.'));
      return;
    }
    cb(null, true);
  },
});

const VALID_LOGO_POSITIONS = new Set<LogoPosition>([
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);

function normalizeLogoConfigFields(
  raw: Record<string, unknown>,
  base?: Partial<ProjectLogoConfig>
): { position: LogoPosition; sizePct: number; opacity: number } {
  const rawPos = typeof raw.position === 'string' ? raw.position : base?.position || 'top-right';
  const position: LogoPosition = VALID_LOGO_POSITIONS.has(rawPos as LogoPosition)
    ? (rawPos as LogoPosition)
    : 'top-right';
  const sizePctRaw = Number(raw.sizePct ?? base?.sizePct ?? 16);
  const sizePct = Number.isFinite(sizePctRaw)
    ? Math.max(8, Math.min(35, Math.round(sizePctRaw)))
    : 16;
  const opacityRaw = Number(raw.opacity ?? base?.opacity ?? 0.92);
  const opacity = Number.isFinite(opacityRaw)
    ? Math.max(0.2, Math.min(1, Number(opacityRaw.toFixed(2))))
    : 0.92;
  return { position, sizePct, opacity };
}

function resolveValidatedLogoPayload(raw: unknown): {
  logo: ProjectLogoConfig;
  logoPath: string;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const storedRaw = typeof obj.storedFilename === 'string' ? obj.storedFilename.trim() : '';
  if (!storedRaw) return null;
  const storedFilename = path.basename(storedRaw);
  if (!/^logo_[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i.test(storedFilename)) {
    throw new Error('Invalid brand logo filename.');
  }
  const logoPath = resolveSafePath(LOGOS_DIR, storedFilename);
  if (!fs.existsSync(logoPath)) {
    throw new Error('Uploaded brand logo file was not found on disk. Please re-upload it.');
  }
  const { position, sizePct, opacity } = normalizeLogoConfigFields(obj);
  const origName =
    typeof obj.filename === 'string' && obj.filename.trim()
      ? path.basename(obj.filename.trim()).slice(0, 120)
      : storedFilename;

  return {
    logoPath,
    logo: {
      filename: origName,
      storedFilename,
      fileUrl: `/api/logos/${encodeURIComponent(storedFilename)}`,
      position,
      sizePct,
      opacity,
    },
  };
}

async function ingestLogoBuffer(
  buf: Buffer,
  originalName: string,
  opts?: Record<string, unknown>
): Promise<{ logo: ProjectLogoConfig; logoPath: string }> {
  const meta = await sharp(buf).metadata();
  const formatExtMap: Record<string, string> = {
    png: '.png',
    jpeg: '.jpg',
    webp: '.webp',
  };
  const verifiedExt = meta.format ? formatExtMap[meta.format] : undefined;
  if (!verifiedExt || !meta.width || !meta.height) {
    throw new Error('Uploaded logo is not a valid PNG, JPG, or WEBP image.');
  }
  fs.mkdirSync(LOGOS_DIR, { recursive: true });
  const storedFilename = `logo_${Date.now()}_${crypto.randomUUID().slice(0, 8)}${verifiedExt}`;
  const destPath = resolveSafePath(LOGOS_DIR, storedFilename);
  fs.writeFileSync(destPath, buf);

  const { position, sizePct, opacity } = normalizeLogoConfigFields(opts ?? {});
  return {
    logoPath: destPath,
    logo: {
      filename: path.basename(originalName || storedFilename).slice(0, 120) || storedFilename,
      storedFilename,
      fileUrl: `/api/logos/${encodeURIComponent(storedFilename)}`,
      position,
      sizePct,
      opacity,
    },
  };
}

function decodeBase64LogoPayload(rawBody: unknown): {
  buffer: Buffer;
  filename: string;
  opts: Record<string, unknown>;
} | null {
  if (!rawBody || typeof rawBody !== 'object') return null;
  const obj = rawBody as Record<string, unknown>;
  const rawB64 = typeof obj.dataBase64 === 'string' ? obj.dataBase64.trim() : '';
  if (!rawB64) return null;
  const cleanB64 = rawB64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const buffer = Buffer.from(cleanB64, 'base64');
  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
    throw new Error('Uploaded logo image is empty or exceeds the 10 MB limit.');
  }
  const filename =
    typeof obj.filename === 'string' && obj.filename.trim()
      ? obj.filename.trim()
      : 'logo.png';
  return { buffer, filename, opts: obj };
}

async function ingestUploadedLogoFile(
  file: Express.Multer.File,
  opts?: Record<string, unknown>
): Promise<{ logo: ProjectLogoConfig; logoPath: string }> {
  const tmpPath = file.path;
  try {
    const buf = fs.readFileSync(tmpPath);
    return await ingestLogoBuffer(buf, file.originalname, opts);
  } finally {
    if (tmpPath && fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

const MAX_HTTP_RANGE_CHUNK_BYTES = 4 * 1024 * 1024; // Keep every HTTP chunk <= 4 MiB (well under Cloud Run 32 MiB cap)

function getMediaMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.m4v': 'video/x-m4v',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.json': 'application/json; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function sendMediaFileWithRangeCap(
  req: express.Request,
  res: express.Response,
  filePath: string
): void {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const mime = getMediaMimeType(filePath);
  const filename = path.basename(filePath);

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  if (req.query.download === '1') {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename.replace(/"/g, '')}"`
    );
  }

  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(total));
    res.status(200).end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const spec = rangeHeader.slice('bytes='.length).split(',')[0].trim();
    const match = /^(\d*)-(\d*)$/.exec(spec);
    if (!match) {
      res.setHeader('Content-Range', `bytes */${total}`);
      res.status(416).end();
      return;
    }

    let start: number;
    let requestedEnd: number;
    if (match[1] === '' && match[2] !== '') {
      const suffix = Number(match[2]);
      start = Math.max(0, total - suffix);
      requestedEnd = total - 1;
    } else {
      start = Number(match[1]);
      requestedEnd = match[2] !== '' ? Math.min(total - 1, Number(match[2])) : total - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(requestedEnd) ||
      start < 0 ||
      start >= total ||
      requestedEnd < start
    ) {
      res.setHeader('Content-Range', `bytes */${total}`);
      res.status(416).end();
      return;
    }

    const cappedEnd = Math.min(requestedEnd, start + MAX_HTTP_RANGE_CHUNK_BYTES - 1);
    const chunkLen = cappedEnd - start + 1;

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${cappedEnd}/${total}`);
    res.setHeader('Content-Length', String(chunkLen));

    const stream = fs.createReadStream(filePath, { start, end: cappedEnd });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  if (req.query.download === '1' || total <= 16 * 1024 * 1024) {
    res.status(200);
    res.setHeader('Content-Length', String(total));
    const stream = fs.createReadStream(filePath);
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  // Large streamable media without Range header: send first bounded 206 chunk so proxies
  // with a 32 MiB cap never truncate and HTML5 <video> immediately pulls remaining Range slices.
  const firstEnd = Math.min(total - 1, MAX_HTTP_RANGE_CHUNK_BYTES - 1);
  res.status(206);
  res.setHeader('Content-Range', `bytes 0-${firstEnd}/${total}`);
  res.setHeader('Content-Length', String(firstEnd + 1));
  const stream = fs.createReadStream(filePath, { start: 0, end: firstEnd });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) res.status(500);
    res.end();
  });
  stream.pipe(res);
}

async function startServer() {
  store.recoverInterruptedProjects();
  longStore.recoverInterruptedLongProjects();
  const app = express();
  app.use(['/api/logos/upload', '/api/projects/:id/logo'], express.json({ limit: '16mb' }));
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Bootstrap studio state
  app.get('/api/bootstrap', (_req, res) => {
    const settings = store.getSettings();
    res.json({
      projects: store.listProjects(),
      highlights: store.listHighlights(),
      exports: store.listExports(),
      audioAssets: store.listAudioAssets(),
      settings,
      builtinCategories: BUILTIN_CATEGORIES,
      editingProfiles: Object.values(EDITING_PROFILES),
      samplePresets: SAMPLE_PRESETS.map((p) => ({
        id: p.id,
        title: p.title,
        languageLabel: p.languageLabel,
        categoryHint: p.categoryHint,
      })),
    });
  });

  // Custom BGM & SFX Audio Library
  app.get('/api/audio-library', (req, res) => {
    const kind =
      req.query.kind === 'bgm' || req.query.kind === 'sfx' ? req.query.kind : undefined;
    res.json({ assets: store.listAudioAssets(kind) });
  });

  app.post('/api/audio-library', audioUpload.single('audio'), async (req, res) => {
    const tmpPath = req.file?.path;
    try {
      if (!req.file) {
        res.status(400).json({ error: 'No audio file uploaded.' });
        return;
      }

      const kind: 'bgm' | 'sfx' = req.body?.kind === 'sfx' ? 'sfx' : 'bgm';
      const fallbackBase = path.basename(req.file.originalname, path.extname(req.file.originalname));
      const name =
        typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name.trim().slice(0, 80)
          : fallbackBase.slice(0, 80) || (kind === 'bgm' ? 'Custom BGM Track' : 'Custom SFX');
      const cueOrVibe =
        typeof req.body?.cueOrVibe === 'string' && req.body.cueOrVibe.trim()
          ? req.body.cueOrVibe.trim().slice(0, 48)
          : undefined;

      fs.mkdirSync(AUDIO_LIBRARY_DIR, { recursive: true });
      const assetId = `aud_${crypto.randomUUID().slice(0, 8)}`;
      const filename = `${assetId}.wav`;
      const destPath = resolveSafePath(AUDIO_LIBRARY_DIR, filename);

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-nostats',
          '-loglevel',
          'error',
          '-i',
          req.file.path,
          '-ar',
          '44100',
          '-ac',
          '2',
          '-c:a',
          'pcm_s16le',
          destPath,
        ],
        { timeout: 60000 }
      );

      let duration = 0;
      try {
        const { stdout } = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'format=duration',
            '-of',
            'default=noprint_wrappers=1:nokey=1',
            destPath,
          ],
          { timeout: 15000 }
        );
        const parsed = Number(stdout.trim());
        if (Number.isFinite(parsed) && parsed > 0) {
          duration = parsed;
        }
      } catch {
        const stat = fs.statSync(destPath);
        duration = Math.max(0.1, (stat.size - 44) / (44100 * 2 * 2));
      }

      const asset = store.createAudioAsset({
        id: assetId,
        name,
        kind,
        cueOrVibe,
        filename,
        filePath: destPath,
        fileUrl: `/api/audio-library/files/${encodeURIComponent(filename)}`,
        duration: Number(duration.toFixed(2)),
        createdAt: new Date().toISOString(),
      });

      res.status(201).json({ asset });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process uploaded audio file';
      res.status(400).json({ error: msg });
    } finally {
      if (tmpPath && fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  });

  app.get('/api/audio-library/files/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(AUDIO_LIBRARY_DIR, path.basename(req.params.filename));
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.delete('/api/audio-library/:id', (req, res) => {
    const deleted = store.deleteAudioAsset(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Audio asset not found.' });
      return;
    }
    try {
      if (deleted.filePath && fs.existsSync(deleted.filePath)) {
        fs.unlinkSync(deleted.filePath);
      }
    } catch {
      // best effort cleanup
    }
    res.json({ ok: true });
  });

  // Upload and serve reusable brand logos (PNG/JPG/WEBP with transparent PNG support)
  app.post('/api/logos/upload', logoUpload.single('logo'), async (req, res) => {
    try {
      if (req.file) {
        const { logo } = await ingestUploadedLogoFile(
          req.file,
          (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
        );
        res.status(201).json({ logo });
        return;
      }
      const b64Payload = decodeBase64LogoPayload(req.body);
      if (b64Payload) {
        const { logo } = await ingestLogoBuffer(
          b64Payload.buffer,
          b64Payload.filename,
          b64Payload.opts
        );
        res.status(201).json({ logo });
        return;
      }
      res.status(400).json({ error: 'No logo image uploaded.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process uploaded logo';
      res.status(400).json({ error: msg });
    }
  });

  app.get('/api/logos/:filename', (req, res) => {
    try {
      const safeName = path.basename(req.params.filename);
      if (!/^logo_[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i.test(safeName)) {
        res.status(404).end();
        return;
      }
      const filePath = resolveSafePath(LOGOS_DIR, safeName);
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  // Upload a local MP4, MOV, or MKV file
  app.post('/api/projects/upload', upload.single('video'), (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'No video file uploaded.' });
        return;
      }

      const projectId = `prj_${crypto.randomUUID().slice(0, 8)}`;
      const rawTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : path.basename(req.file.originalname, path.extname(req.file.originalname));

      const rawBrief =
        typeof req.body?.brief === 'string' && req.body.brief.trim()
          ? req.body.brief.trim().slice(0, 40000)
          : undefined;

      const sourcePath = resolveSafePath(UPLOADS_DIR, req.file.filename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(req.file.filename)}`;

      const project = store.createProject({
        id: projectId,
        title: rawTitle,
        brief: rawBrief,
        sourceFilename: req.file.originalname,
        sourcePath,
        sourceUrl,
      });

      // Run central orchestrator asynchronously
      void runProjectPipeline(projectId);

      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      res.status(400).json({ error: msg });
    }
  });

  // Resumable, parallel-safe chunked local video upload endpoints (up to 10 GB across 32 MB proxy limits)
  const uploadChunkSets = new Map<string, Set<number>>();

  app.post('/api/projects/upload/init', (req, res) => {
    try {
      const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
      const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const rawBrief =
        typeof req.body?.brief === 'string' && req.body.brief.trim()
          ? req.body.brief.trim().slice(0, 40000)
          : '';
      const fileSize = Number(req.body?.fileSize ?? 0);
      const totalChunks = Number(req.body?.totalChunks ?? 0);
      const chunkSize = Number(req.body?.chunkSize ?? 14 * 1024 * 1024);
      const fingerprint = typeof req.body?.fingerprint === 'string' ? req.body.fingerprint.trim() : '';
      const attachProjectId =
        typeof req.body?.attachProjectId === 'string' ? req.body.attachProjectId.trim() : undefined;
      const stageOnly = Boolean(req.body?.stageOnly);
      const validatedLogo = resolveValidatedLogoPayload(req.body?.logo);

      const ext = path.extname(filename).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        res.status(400).json({ error: 'Unsupported format. Import MP4, MOV, or MKV files.' });
        return;
      }
      if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > 10 * 1024 * 1024 * 1024) {
        res.status(400).json({ error: 'File size must be between 1 byte and 10 GB.' });
        return;
      }
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || chunkSize <= 0 || chunkSize > 20 * 1024 * 1024) {
        res.status(400).json({ error: 'Invalid chunk parameters.' });
        return;
      }
      if (attachProjectId && !store.getProjectInternal(attachProjectId)) {
        res.status(404).json({ error: 'Target project not found.' });
        return;
      }

      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      const uploadId = fingerprint
        ? `up_${crypto.createHash('sha256').update(fingerprint).digest('hex').slice(0, 16)}`
        : `up_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const partPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.part`);
      const metaPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.meta.json`);
      const chunksPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.chunks.json`);

      if (fingerprint && fs.existsSync(metaPath) && fs.existsSync(partPath)) {
        try {
          const existingMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
            title?: string;
            fileSize: number;
            chunkSize: number;
            totalChunks: number;
            logo?: ProjectLogoConfig | null;
          };
          if (
            existingMeta.fileSize === fileSize &&
            existingMeta.chunkSize === chunkSize &&
            existingMeta.totalChunks === totalChunks
          ) {
            if (rawBrief || validatedLogo) {
              fs.writeFileSync(
                metaPath,
                JSON.stringify({
                  ...existingMeta,
                  title: rawTitle || existingMeta.title || path.basename(filename, ext),
                  brief: rawBrief || undefined,
                  logo: validatedLogo ? validatedLogo.logo : existingMeta.logo ?? null,
                }),
                'utf-8'
              );
            }
            let uploadedChunks: number[] = [];
            if (uploadChunkSets.has(uploadId)) {
              uploadedChunks = Array.from(uploadChunkSets.get(uploadId)!);
            } else if (fs.existsSync(chunksPath)) {
              const saved = JSON.parse(fs.readFileSync(chunksPath, 'utf-8')) as number[];
              if (Array.isArray(saved)) {
                uploadChunkSets.set(uploadId, new Set(saved));
                uploadedChunks = saved;
              }
            }
            res.status(200).json({ uploadId, chunkSize, uploadedChunks });
            return;
          }
        } catch {
          // Fall through and recreate clean session
        }
      }

      fs.writeFileSync(partPath, Buffer.alloc(0));
      fs.writeFileSync(
        metaPath,
        JSON.stringify({
          uploadId,
          filename: path.basename(filename),
          title: rawTitle || path.basename(filename, ext),
          brief: rawBrief,
          ext,
          fileSize,
          totalChunks,
          chunkSize,
          attachProjectId: attachProjectId || null,
          stageOnly,
          logo: validatedLogo ? validatedLogo.logo : null,
        }),
        'utf-8'
      );
      uploadChunkSets.set(uploadId, new Set());
      fs.writeFileSync(chunksPath, '[]', 'utf-8');

      res.status(201).json({ uploadId, chunkSize, uploadedChunks: [] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize upload';
      res.status(400).json({ error: msg });
    }
  });

  app.post(
    '/api/projects/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    (req, res) => {
      try {
        const uploadId = String(req.header('x-upload-id') || '').trim();
        const chunkIndex = Number(req.header('x-chunk-index'));
        if (!/^up_[a-f0-9]+$/i.test(uploadId)) {
          res.status(400).json({ error: 'Invalid upload ID.' });
          return;
        }
        const metaPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.meta.json`);
        const partPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.part`);
        const chunksPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.chunks.json`);
        if (!fs.existsSync(metaPath) || !fs.existsSync(partPath)) {
          res.status(404).json({ error: 'Upload session expired or not found.' });
          return;
        }
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
          totalChunks: number;
          chunkSize: number;
        };
        if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= meta.totalChunks) {
          res.status(400).json({ error: 'Invalid chunk index.' });
          return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'Empty upload chunk.' });
          return;
        }

        const fd = fs.openSync(partPath, 'r+');
        try {
          fs.writeSync(fd, req.body, 0, req.body.length, chunkIndex * meta.chunkSize);
        } finally {
          fs.closeSync(fd);
        }

        let set = uploadChunkSets.get(uploadId);
        if (!set) {
          set = new Set<number>();
          if (fs.existsSync(chunksPath)) {
            try {
              const prev = JSON.parse(fs.readFileSync(chunksPath, 'utf-8')) as number[];
              prev.forEach((n) => set!.add(n));
            } catch {
              // ignore
            }
          }
          uploadChunkSets.set(uploadId, set);
        }
        set.add(chunkIndex);
        fs.writeFileSync(chunksPath, JSON.stringify(Array.from(set)), 'utf-8');

        res.json({ ok: true, chunkIndex });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Chunk write failed';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.post('/api/projects/upload/complete', async (req, res) => {
    try {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
      if (!/^up_[a-f0-9]+$/i.test(uploadId)) {
        res.status(400).json({ error: 'Invalid upload ID.' });
        return;
      }

      const metaPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.meta.json`);
      const partPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.part`);
      const chunksPath = resolveSafePath(UPLOADS_DIR, `${uploadId}.chunks.json`);
      if (!fs.existsSync(metaPath) || !fs.existsSync(partPath)) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
        filename: string;
        title: string;
        brief?: string;
        ext: string;
        fileSize: number;
        totalChunks: number;
        attachProjectId: string | null;
        stageOnly?: boolean;
        logo?: ProjectLogoConfig | null;
      };

      const stat = fs.statSync(partPath);
      if (stat.size !== meta.fileSize) {
        res.status(400).json({
          error: `Uploaded file size mismatch (received ${stat.size} bytes, expected ${meta.fileSize} bytes).`,
        });
        return;
      }

      const finalFilename = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${meta.ext}`;
      const finalPath = resolveSafePath(UPLOADS_DIR, finalFilename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(finalFilename)}`;
      fs.renameSync(partPath, finalPath);
      fs.unlinkSync(metaPath);
      if (fs.existsSync(chunksPath)) {
        fs.unlinkSync(chunksPath);
      }
      uploadChunkSets.delete(uploadId);

      if (meta.stageOnly) {
        res.json({
          stagedFile: {
            filename: meta.filename,
            storedFilename: finalFilename,
            sourceUrl,
          },
        });
        return;
      }

      if (meta.attachProjectId) {
        const existing = store.getProjectInternal(meta.attachProjectId);
        if (!existing) {
          res.status(404).json({ error: 'Target project not found.' });
          return;
        }
        const probe = await probeVideoMetadata(finalPath);
        store.updateProjectLocalMedia(existing.id, {
          sourceFilename: meta.filename,
          sourcePath: finalPath,
          sourceUrl,
          hasLocalVideoFile: true,
        });
        store.saveIngestionData(existing.id, probe, null, existing.scenes);
        store.updateProjectStage(
          existing.id,
          'completed',
          100,
          'Local MP4 attached. Ready for 9:16 FFmpeg rendering and export.',
          'ready',
          null
        );
        res.json({ project: store.getProject(existing.id) });
        return;
      }

      const validatedLogo = resolveValidatedLogoPayload(meta.logo);
      const projectId = `prj_${crypto.randomUUID().slice(0, 8)}`;
      const project = store.createProject({
        id: projectId,
        title: meta.title,
        brief: meta.brief,
        sourceFilename: meta.filename,
        sourcePath: finalPath,
        sourceUrl,
        logoPath: validatedLogo?.logoPath ?? null,
        logo: validatedLogo?.logo ?? null,
      });

      void runProjectPipeline(projectId);
      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to finalize upload';
      res.status(400).json({ error: msg });
    }
  });

  // Create a Multi-Video Mix-and-Match Remix Project from staged uploaded files
  app.post('/api/projects/remix', (req, res) => {
    try {
      const stagedFiles = Array.isArray(req.body?.stagedFiles)
        ? (req.body.stagedFiles as Array<{ filename?: string; storedFilename?: string }>)
        : [];
      if (stagedFiles.length < 2) {
        res.status(400).json({ error: 'Upload at least 2 source videos to create a multi-clip remix project.' });
        return;
      }

      const rawTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : `Multi-Clip Remix (${stagedFiles.length} videos)`;
      const rawBrief =
        typeof req.body?.brief === 'string' && req.body.brief.trim()
          ? req.body.brief.trim().slice(0, 40000)
          : undefined;
      const validatedLogo = resolveValidatedLogoPayload(req.body?.logo);

      const sources: ProjectSourceVideo[] = stagedFiles.map((sf, index) => {
        const stored = path.basename(String(sf.storedFilename || ''));
        if (!stored) {
          throw new Error(`Missing stored filename for source video #${index + 1}.`);
        }
        const filePath = resolveSafePath(UPLOADS_DIR, stored);
        if (!fs.existsSync(filePath)) {
          throw new Error(`Uploaded file not found for source video #${index + 1}.`);
        }
        return {
          id: `src_${index}_${crypto.randomUUID().slice(0, 6)}`,
          index,
          filename: String(sf.filename || stored),
          sourceUrl: `/api/uploads/${encodeURIComponent(stored)}`,
          sourcePath: filePath,
        };
      });

      const projectId = `prj_${crypto.randomUUID().slice(0, 8)}`;
      const primary = sources[0];
      const project = store.createProject({
        id: projectId,
        title: rawTitle,
        brief: rawBrief,
        sourceFilename: `${sources.length} clips (${primary.filename}…)`,
        sourcePath: primary.sourcePath!,
        sourceUrl: primary.sourceUrl,
        sources,
        logoPath: validatedLogo?.logoPath ?? null,
        logo: validatedLogo?.logo ?? null,
      });

      void runProjectPipeline(projectId);
      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create multi-video remix project';
      res.status(400).json({ error: msg });
    }
  });

  // Import a video directly from a YouTube link (with automatic Gemini URL fallback if cloud IP hits bot check)
  app.post('/api/projects/youtube', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
      const customTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : '';
      const rawBrief =
        typeof req.body?.brief === 'string' && req.body.brief.trim()
          ? req.body.brief.trim().slice(0, 40000)
          : undefined;
      const cookie = typeof req.body?.cookie === 'string' ? req.body.cookie : undefined;
      const validatedLogo = resolveValidatedLogoPayload(req.body?.logo);

      const meta = await fetchYouTubeMetadata({ rawUrl, cookie });
      const projectId = `prj_${crypto.randomUUID().slice(0, 8)}`;
      const storedFilename = `${Date.now()}_yt_${meta.videoId}.mp4`;
      const sourcePath = resolveSafePath(UPLOADS_DIR, storedFilename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(storedFilename)}`;
      const sourceFilename = `youtube_${meta.videoId}.mp4`;

      const project = store.createProject({
        id: projectId,
        title: customTitle || meta.title,
        brief: rawBrief,
        sourceFilename,
        sourcePath,
        sourceUrl,
        youtubeVideoId: meta.videoId,
        hasLocalVideoFile: false,
        logoPath: validatedLogo?.logoPath ?? null,
        logo: validatedLogo?.logo ?? null,
      });

      void runYouTubePipeline({
        projectId,
        canonicalUrl: meta.canonicalUrl,
        videoId: meta.videoId,
        outputMp4Path: sourcePath,
        sourceUrl,
        sourceFilename,
        cookie,
        hasCustomTitle: Boolean(customTitle),
      });

      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import YouTube video';
      res.status(400).json({ error: msg });
    }
  });

  // Attach a local MP4/MOV/MKV file to an existing YouTube-analyzed project to unlock FFmpeg rendering
  app.post('/api/projects/:id/attach-video', upload.single('video'), async (req, res) => {
    try {
      const project = store.getProjectInternal(req.params.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No video file uploaded.' });
        return;
      }

      const sourcePath = resolveSafePath(UPLOADS_DIR, req.file.filename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(req.file.filename)}`;
      const metadata = await probeVideoMetadata(sourcePath);

      store.updateProjectLocalMedia(project.id, {
        sourceFilename: req.file.originalname,
        sourcePath,
        sourceUrl,
        hasLocalVideoFile: true,
      });
      store.saveIngestionData(project.id, metadata, null, project.scenes);
      store.updateProjectStage(
        project.id,
        'completed',
        100,
        'Local MP4 attached. Ready for 9:16 FFmpeg rendering and export.',
        'ready',
        null
      );

      res.json({ project: store.getProject(project.id) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to attach local video';
      res.status(400).json({ error: msg });
    }
  });

  // Retry downloading the MP4 for a YouTube-analyzed project using user cookies
  app.post('/api/projects/:id/retry-youtube-download', async (req, res) => {
    try {
      const project = store.getProjectInternal(req.params.id);
      if (!project || !project.youtubeVideoId) {
        res.status(404).json({ error: 'YouTube project not found.' });
        return;
      }
      const cookie = typeof req.body?.cookie === 'string' ? req.body.cookie.trim() : '';
      if (!cookie) {
        res.status(400).json({ error: 'Please paste your YouTube Cookie header first.' });
        return;
      }

      const storedFilename = `${Date.now()}_yt_${project.youtubeVideoId}.mp4`;
      const sourcePath = resolveSafePath(UPLOADS_DIR, storedFilename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(storedFilename)}`;

      await downloadYouTubeVideo({
        canonicalUrl: `https://www.youtube.com/watch?v=${project.youtubeVideoId}`,
        outputMp4Path: sourcePath,
        cookie,
      });

      const metadata = await probeVideoMetadata(sourcePath);
      store.updateProjectLocalMedia(project.id, {
        sourceFilename: `youtube_${project.youtubeVideoId}.mp4`,
        sourcePath,
        sourceUrl,
        hasLocalVideoFile: true,
      });
      store.saveIngestionData(project.id, metadata, null, project.scenes);
      store.updateProjectStage(
        project.id,
        'completed',
        100,
        'YouTube MP4 downloaded. Ready for 9:16 FFmpeg rendering and export.',
        'ready',
        null
      );

      res.json({ project: store.getProject(project.id) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'YouTube download retry failed';
      res.status(400).json({ error: msg });
    }
  });

  // Synthesize a genuine local MP4 sample video (English, French, or Arabic) and run full pipeline
  app.post('/api/projects/sample', async (req, res) => {
    try {
      const presetId = req.body?.presetId as
        | 'business_podcast_en'
        | 'tech_tutorial_fr'
        | 'motivation_ar';

      const projectId = `prj_${crypto.randomUUID().slice(0, 8)}`;
      const storedFilename = `${Date.now()}_${projectId}.mp4`;
      const sourcePath = resolveSafePath(UPLOADS_DIR, storedFilename);
      const sourceUrl = `/api/uploads/${encodeURIComponent(storedFilename)}`;

      const synth = await synthesizeSampleVideo(presetId, sourcePath);

      const project = store.createProject({
        id: projectId,
        title: synth.title,
        sourceFilename: synth.filename,
        sourcePath,
        sourceUrl,
      });

      void runProjectPipeline(projectId);
      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to synthesize sample video';
      res.status(500).json({ error: msg });
    }
  });

  // Upload or attach a brand logo to an existing project
  app.post('/api/projects/:id/logo', logoUpload.single('logo'), async (req, res) => {
    try {
      const existing = store.getProjectInternal(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      let resolved: { logo: ProjectLogoConfig; logoPath: string };
      if (req.file) {
        resolved = await ingestUploadedLogoFile(
          req.file,
          (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
        );
      } else {
        const b64Payload = decodeBase64LogoPayload(req.body);
        if (b64Payload) {
          resolved = await ingestLogoBuffer(
            b64Payload.buffer,
            b64Payload.filename,
            b64Payload.opts
          );
        } else {
          const fromBody = resolveValidatedLogoPayload(req.body?.logo);
          if (!fromBody) {
            res.status(400).json({ error: 'Provide a PNG, JPG, or WEBP logo file.' });
            return;
          }
          resolved = fromBody;
        }
      }

      const updated = store.updateProjectLogo(existing.id, resolved.logoPath, resolved.logo);
      res.json({
        project: updated,
        highlights: store.listHighlights(existing.id),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update project logo';
      res.status(400).json({ error: msg });
    }
  });

  // Update brand logo placement, size, or opacity on an existing project
  app.patch('/api/projects/:id/logo', (req, res) => {
    try {
      const existing = store.getProjectInternal(req.params.id);
      if (!existing || !existing.logo || !existing.logoPath) {
        res.status(404).json({ error: 'Project does not have a brand logo yet.' });
        return;
      }
      const nextFields = normalizeLogoConfigFields(
        (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
        existing.logo
      );
      const nextLogo: ProjectLogoConfig = {
        ...existing.logo,
        ...nextFields,
      };
      const updated = store.updateProjectLogo(existing.id, existing.logoPath, nextLogo);
      res.json({
        project: updated,
        highlights: store.listHighlights(existing.id),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update logo settings';
      res.status(400).json({ error: msg });
    }
  });

  // Remove brand logo from a project
  app.delete('/api/projects/:id/logo', (req, res) => {
    const existing = store.getProjectInternal(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const updated = store.updateProjectLogo(existing.id, null, null);
    res.json({
      project: updated,
      highlights: store.listHighlights(existing.id),
    });
  });

  // Get single project + highlights
  app.get('/api/projects/:id', (req, res) => {
    const project = store.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const highlights = store.listHighlights(project.id);
    res.json({ project, highlights });
  });

  // Delete project and local artifacts
  app.delete('/api/projects/:id', (req, res) => {
    const internal = store.getProjectInternal(req.params.id);
    if (!internal) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    store.deleteProject(internal.id);
    try {
      if (internal.sourcePath && fs.existsSync(internal.sourcePath)) {
        fs.unlinkSync(internal.sourcePath);
      }
      for (const s of internal.sources ?? []) {
        if (s.sourcePath && s.sourcePath !== internal.sourcePath && fs.existsSync(s.sourcePath)) {
          fs.unlinkSync(s.sourcePath);
        }
      }
      const pDir = resolveSafePath(PROJECTS_DIR, internal.id);
      if (fs.existsSync(pDir)) {
        fs.rmSync(pDir, { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup
    }
    res.json({ ok: true });
  });

  // Retry a failed or stalled pipeline
  app.post('/api/projects/:id/retry', (req, res) => {
    const project = store.getProjectInternal(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    store.updateProjectStage(project.id, 'queued', 0, 'Retrying pipeline...', 'processing', null);

    if (project.youtubeVideoId && !project.hasLocalVideoFile) {
      void runYouTubePipeline({
        projectId: project.id,
        canonicalUrl: `https://www.youtube.com/watch?v=${project.youtubeVideoId}`,
        videoId: project.youtubeVideoId,
        outputMp4Path: project.sourcePath,
        sourceUrl: project.sourceUrl,
        sourceFilename: project.sourceFilename,
        hasCustomTitle: true,
      });
    } else {
      void runProjectPipeline(project.id);
    }

    res.json({ project: store.getProject(project.id) });
  });

  // Review or override automatic category detection, editing profile, & AI Consigne brief
  app.patch('/api/projects/:id/analysis', async (req, res) => {
    const project = store.getProjectInternal(req.params.id);
    if (!project || !project.analysis) {
      res.status(404).json({ error: 'Project analysis not found' });
      return;
    }

    const settings = store.getSettings();
    const { primaryCategoryId, recommendedProfile, brief, analyzeBrief } = req.body as {
      primaryCategoryId?: string;
      recommendedProfile?: EditingProfileId;
      brief?: string;
      analyzeBrief?: boolean;
    };

    const previousBrief = (project.brief ?? '').trim();
    const hasBriefInput = typeof brief === 'string';
    const nextBriefText = hasBriefInput ? brief.trim() : previousBrief;
    const briefChanged = hasBriefInput && nextBriefText !== previousBrief;

    if (hasBriefInput) {
      store.updateProjectBrief(project.id, brief);
    }

    const nextCategory = primaryCategoryId
      ? findCategoryByIdOrName(primaryCategoryId, settings.customCategories)
      : findCategoryByIdOrName(project.analysis.primaryCategoryId, settings.customCategories);

    let nextProfile: EditingProfileId =
      recommendedProfile && EDITING_PROFILES[recommendedProfile]
        ? recommendedProfile
        : nextCategory.defaultEditingProfile;

    let nextBriefInterpretation = project.analysis.briefInterpretation;
    let nextBriefPlan = project.analysis.briefPlan;

    if (briefChanged || analyzeBrief) {
      try {
        const refreshedProject = store.getProjectInternal(project.id) ?? project;
        const reanalyzed = await reanalyzeProjectBrief({
          project: refreshedProject,
          brief: nextBriefText,
          primaryCategoryName: nextCategory.name,
          recommendedProfile: nextProfile,
        });
        nextBriefInterpretation = reanalyzed.briefInterpretation;
        nextBriefPlan = reanalyzed.briefPlan;
        const profileExplicitlyChanged =
          recommendedProfile && recommendedProfile !== project.analysis.recommendedProfile;
        if (!profileExplicitlyChanged && reanalyzed.suggestedProfile) {
          nextProfile = reanalyzed.suggestedProfile;
        }
      } catch (err) {
        console.warn('[PATCH /api/projects/:id/analysis] Brief re-analysis fallback:', err);
      }
    }

    const updatedAnalysis = {
      ...project.analysis,
      primaryCategoryId: nextCategory.id,
      primaryCategoryName: nextCategory.name,
      recommendedProfile: nextProfile,
      briefInterpretation: nextBriefInterpretation,
      briefPlan: nextBriefPlan,
      userOverriddenCategory: true,
    };

    store.saveAnalysis(project.id, updatedAnalysis);
    res.json({ analysis: updatedAnalysis, brief: store.getProject(project.id)?.brief });
  });

  // Re-run Highlight Agent with updated category/settings/brief
  app.post('/api/projects/:id/reanalyze-highlights', async (req, res) => {
    try {
      const project = store.getProjectInternal(req.params.id);
      if (!project || !project.analysis || !project.metadata) {
        res.status(404).json({ error: 'Project is not ready for highlight extraction.' });
        return;
      }

      const settings = store.getSettings();
      const highlights = await generateAndScoreHighlights({
        projectId: project.id,
        title: project.title,
        brief: project.brief,
        metadata: project.metadata,
        transcript: project.transcript,
        analysis: project.analysis,
        settings,
        sourcePath: project.hasLocalVideoFile ? project.sourcePath : undefined,
        sources: project.sources,
        scenes: project.scenes,
      });

      store.replaceProjectHighlights(project.id, highlights);
      await generateProjectHighlightThumbnails({
        projectId: project.id,
        highlights,
        sourcePath: project.hasLocalVideoFile ? project.sourcePath : undefined,
        sources: project.sources,
        scenes: project.scenes,
        projectBrief: project.brief,
        durationFallback: project.metadata?.duration,
        onEachComplete: (hlId, resThumb) => {
          store.updateHighlight(hlId, {
            thumbnailPath: resThumb.thumbnailPath,
            thumbnailUrl: resThumb.thumbnailUrl,
            thumbnailText: resThumb.thumbnailText,
            thumbnailEmojis: resThumb.thumbnailEmojis,
            thumbnailStyle: resThumb.thumbnailStyle,
            thumbnailTimestamp: resThumb.thumbnailTimestamp,
          });
        },
      });
      res.json({ highlights: store.listHighlights(project.id) });
    } catch (err) {
      const msg = formatGeminiError(err) || 'Highlight re-analysis failed';
      res.status(500).json({ error: msg });
    }
  });

  // Update highlight selection, trim boundaries, or editing controls
  app.patch('/api/highlights/:id', async (req, res) => {
    const existing = store.getHighlightInternal(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Highlight not found' });
      return;
    }

    const body = req.body as Partial<HighlightRecord>;
    const patch: Parameters<typeof store.updateHighlight>[1] = {};

    if (typeof body.startTime === 'number' && body.startTime >= 0) {
      patch.startTime = Number(body.startTime.toFixed(2));
    }
    if (typeof body.endTime === 'number' && body.endTime > (patch.startTime ?? existing.startTime)) {
      patch.endTime = Number(body.endTime.toFixed(2));
    }
    if (typeof body.title === 'string' && body.title.trim()) {
      patch.title = body.title.trim();
    }
    if (typeof body.hookHeadline === 'string') {
      patch.hookHeadline = body.hookHeadline.trim();
    }
    if (
      body.hookStyle &&
      ['auto', 'kinetic-impact', 'marker-highlight', 'floating-badge', 'blurred-callout'].includes(
        body.hookStyle
      )
    ) {
      patch.hookStyle = body.hookStyle as HookOverlayStyle;
    }
    if (typeof body.description === 'string') {
      patch.description = body.description.trim();
    }
    if (body.status && ['candidate', 'selected', 'rejected', 'rendered', 'exported'].includes(body.status)) {
      patch.status = body.status;
    }
    if (body.editingProfile && EDITING_PROFILES[body.editingProfile]) {
      patch.editingProfile = body.editingProfile;
      // Also apply profile defaults when explicitly switching profile unless overridden in same request
      if (body.subtitleStyle === undefined) {
        patch.subtitleStyle = EDITING_PROFILES[body.editingProfile].subtitlePreset;
      }
      if (body.highlightColor === undefined) {
        patch.highlightColor = EDITING_PROFILES[body.editingProfile].highlightColorHex;
      }
      if (body.cropMode === undefined) {
        patch.cropMode = EDITING_PROFILES[body.editingProfile].cropMode;
      }
      if (body.dynamicZoom === undefined) {
        patch.dynamicZoom = EDITING_PROFILES[body.editingProfile].allowDynamicZoom;
      }
    }
    if (body.subtitleStyle) patch.subtitleStyle = body.subtitleStyle;
    if (body.highlightColor) patch.highlightColor = body.highlightColor;
    if (
      body.cropMode &&
      [
        'ai-dynamic-focus',
        'split-screen',
        'pip-focus',
        'auto-speaker',
        'center',
        'left-subject',
        'right-subject',
        'fit-blur',
      ].includes(body.cropMode)
    ) {
      patch.cropMode = body.cropMode as CropFocusMode;
    }
    if (typeof body.dynamicZoom === 'boolean') patch.dynamicZoom = body.dynamicZoom;
    if (
      body.jumpCutPacing &&
      ['auto', 'off', 'tight', 'aggressive'].includes(body.jumpCutPacing)
    ) {
      patch.jumpCutPacing = body.jumpCutPacing;
    }
    if (typeof body.normalizeAudio === 'boolean') patch.normalizeAudio = body.normalizeAudio;
    if (typeof body.watermarkEnabled === 'boolean') patch.watermarkEnabled = body.watermarkEnabled;
    if (typeof body.logoEnabled === 'boolean') patch.logoEnabled = body.logoEnabled;
    if (typeof body.ctaOverlayEnabled === 'boolean') patch.ctaOverlayEnabled = body.ctaOverlayEnabled;
    if (body.bgmVibe && ['auto', 'none', 'upbeat-pop', 'lofi-warm', 'hype-beat', 'cinematic-warm'].includes(body.bgmVibe)) {
      patch.bgmVibe = body.bgmVibe;
    }
    if (body.customBgmId === null || typeof body.customBgmId === 'string') {
      patch.customBgmId = body.customBgmId && body.customBgmId.trim() ? body.customBgmId.trim() : null;
    }
    if (body.transitionStyle && ['auto', 'whip-slide', 'zoom-punch', 'dissolve', 'flash-cut', 'hard-cut'].includes(body.transitionStyle)) {
      patch.transitionStyle = body.transitionStyle;
    }
    if (body.cameraEnergy && ['auto', 'calm', 'dynamic', 'viral-shake'].includes(body.cameraEnergy)) {
      patch.cameraEnergy = body.cameraEnergy;
    }
    if (body.sfxMode && ['auto', 'none', 'playful-viral', 'dramatic-impact', 'smart-ui', 'subtle-clean'].includes(body.sfxMode)) {
      patch.sfxMode = body.sfxMode;
    }
    if (
      body.hookSfx &&
      [
        'auto',
        'none',
        'mouse-click',
        'clever-ding',
        'shock-boom',
        'buzz-zap',
        'whoosh-swish',
        'pop-bubble',
        'cash-sparkle',
        'riser-hit',
      ].includes(body.hookSfx)
    ) {
      patch.hookSfx = body.hookSfx;
    }
    if (body.customSfxId === null || typeof body.customSfxId === 'string') {
      patch.customSfxId = body.customSfxId && body.customSfxId.trim() ? body.customSfxId.trim() : null;
    }
    if (Array.isArray(body.editSegments) && body.editSegments.length > 0) {
      const cleanedSegs = (body.editSegments as RemixSegment[]).filter(
        (s) =>
          typeof s.sourceIndex === 'number' &&
          typeof s.startTime === 'number' &&
          typeof s.endTime === 'number' &&
          s.endTime > s.startTime
      );
      if (cleanedSegs.length > 0) {
        patch.editSegments = cleanedSegs;
        const totalDur = Number(
          cleanedSegs.reduce((acc, s) => acc + (s.endTime - s.startTime), 0).toFixed(2)
        );
        patch.startTime = 0;
        patch.endTime = totalDur;
        patch.duration = totalDur;
      }
    }
    if (body.focusKeyframes !== undefined) {
      if (Array.isArray(body.focusKeyframes) && body.focusKeyframes.length > 0) {
        const targetDur = patch.duration ?? existing.duration;
        patch.focusKeyframes = normalizeCameraKeyframes(
          body.focusKeyframes as CameraFocusKeyframe[],
          targetDur
        );
      } else {
        patch.focusKeyframes = null;
      }
    }

    if (typeof body.thumbnailText === 'string') {
      patch.thumbnailText = body.thumbnailText.trim();
    }
    if (body.thumbnailEmojis !== undefined) {
      patch.thumbnailEmojis = splitGraphemeEmojis(body.thumbnailEmojis);
    }
    if (
      body.thumbnailStyle &&
      (body.thumbnailStyle === 'auto' ||
        VALID_THUMBNAIL_STYLES.includes(body.thumbnailStyle as Exclude<ThumbnailVibeStyle, 'auto'>))
    ) {
      patch.thumbnailStyle = body.thumbnailStyle;
    }
    if (typeof body.thumbnailTimestamp === 'number' && body.thumbnailTimestamp >= 0) {
      patch.thumbnailTimestamp = Number(body.thumbnailTimestamp.toFixed(2));
    }

    const edlSignature = (hlIntel?: HighlightRecord['youtubeIntelligence']) =>
      (hlIntel?.editDecisionPlan?.decisions ?? [])
        .filter((d) => d.action === 'cut-dead-air' && d.enabled)
        .map((d) => `${d.startOffset.toFixed(2)}-${d.endOffset.toFixed(2)}`)
        .join('|');

    let edlCutsChanged = false;
    if (body.youtubeIntelligence && typeof body.youtubeIntelligence === 'object') {
      const incoming = body.youtubeIntelligence;
      const incomingEdl = incoming.editDecisionPlan;
      if (incomingEdl && Array.isArray(incomingEdl.decisions)) {
        const cleanedDecisions = incomingEdl.decisions.map((d) => ({
          ...d,
          enabled: Boolean(d.enabled),
        }));
        const deadAirSec = Number(
          cleanedDecisions
            .filter((d) => d.enabled && d.action === 'cut-dead-air')
            .reduce((acc, d) => acc + d.duration, 0)
            .toFixed(2)
        );
        const nextIntel = {
          ...(existing.youtubeIntelligence ?? incoming),
          ...incoming,
          editDecisionPlan: {
            ...incomingEdl,
            deadAirSec,
            cutCount: cleanedDecisions.filter((d) => d.enabled && d.action === 'cut-dead-air').length,
            punchCount: cleanedDecisions.filter(
              (d) => d.enabled && (d.action === 'zoom-punch' || d.action === 'preserve-reaction')
            ).length,
            decisions: cleanedDecisions,
          },
        };
        patch.youtubeIntelligence = nextIntel;
        edlCutsChanged =
          edlSignature(nextIntel) !== edlSignature(existing.youtubeIntelligence);
      }
    }

    if (body.commentStrategy && typeof body.commentStrategy === 'object') {
      patch.commentStrategy = body.commentStrategy;
    }

    const affectsRender =
      edlCutsChanged ||
      (patch.startTime !== undefined && patch.startTime !== existing.startTime) ||
      (patch.endTime !== undefined && patch.endTime !== existing.endTime) ||
      patch.editSegments !== undefined ||
      patch.focusKeyframes !== undefined ||
      (patch.hookHeadline !== undefined && patch.hookHeadline !== (existing.hookHeadline ?? '')) ||
      (patch.hookStyle !== undefined && patch.hookStyle !== (existing.hookStyle ?? 'auto')) ||
      (patch.editingProfile !== undefined && patch.editingProfile !== existing.editingProfile) ||
      (patch.subtitleStyle !== undefined && patch.subtitleStyle !== existing.subtitleStyle) ||
      (patch.highlightColor !== undefined && patch.highlightColor !== existing.highlightColor) ||
      (patch.cropMode !== undefined && patch.cropMode !== existing.cropMode) ||
      (patch.dynamicZoom !== undefined && patch.dynamicZoom !== existing.dynamicZoom) ||
      (patch.jumpCutPacing !== undefined && patch.jumpCutPacing !== (existing.jumpCutPacing ?? 'auto')) ||
      (patch.normalizeAudio !== undefined && patch.normalizeAudio !== existing.normalizeAudio) ||
      (patch.watermarkEnabled !== undefined && patch.watermarkEnabled !== existing.watermarkEnabled) ||
      (patch.logoEnabled !== undefined && patch.logoEnabled !== (existing.logoEnabled ?? true)) ||
      (patch.ctaOverlayEnabled !== undefined &&
        patch.ctaOverlayEnabled !== (existing.ctaOverlayEnabled ?? true)) ||
      (patch.bgmVibe !== undefined && patch.bgmVibe !== (existing.bgmVibe ?? 'auto')) ||
      (patch.customBgmId !== undefined && patch.customBgmId !== (existing.customBgmId ?? null)) ||
      (patch.transitionStyle !== undefined && patch.transitionStyle !== (existing.transitionStyle ?? 'auto')) ||
      (patch.cameraEnergy !== undefined && patch.cameraEnergy !== (existing.cameraEnergy ?? 'auto')) ||
      (patch.sfxMode !== undefined && patch.sfxMode !== (existing.sfxMode ?? 'auto')) ||
      (patch.hookSfx !== undefined && patch.hookSfx !== (existing.hookSfx ?? 'auto')) ||
      (patch.customSfxId !== undefined && patch.customSfxId !== (existing.customSfxId ?? null));

    const affectsThumbnail =
      (patch.thumbnailText !== undefined && patch.thumbnailText !== (existing.thumbnailText ?? '')) ||
      patch.thumbnailEmojis !== undefined ||
      (patch.thumbnailStyle !== undefined && patch.thumbnailStyle !== (existing.thumbnailStyle ?? 'auto')) ||
      (patch.thumbnailTimestamp !== undefined && patch.thumbnailTimestamp !== existing.thumbnailTimestamp) ||
      (patch.cropMode !== undefined && patch.cropMode !== existing.cropMode) ||
      patch.focusKeyframes !== undefined ||
      (patch.hookHeadline !== undefined && patch.hookHeadline !== (existing.hookHeadline ?? '')) ||
      (patch.highlightColor !== undefined && patch.highlightColor !== existing.highlightColor) ||
      (patch.editingProfile !== undefined && patch.editingProfile !== existing.editingProfile);

    if (affectsRender) {
      patch.renderedVideoPath = null;
      patch.renderedVideoUrl = null;
      patch.qcReport = null;
      patch.complianceAudit = null;
    }

    // Keep deterministic hook/package scores fresh when copy or timing edits are saved
    if (
      patch.title !== undefined ||
      patch.hookHeadline !== undefined ||
      patch.thumbnailText !== undefined ||
      patch.startTime !== undefined ||
      patch.endTime !== undefined
    ) {
      const projForIntel = store.getProjectInternal(existing.projectId);
      if (projForIntel) {
        const mergedForIntel = {
          ...existing,
          ...patch,
          title: patch.title ?? existing.title,
          hookHeadline: patch.hookHeadline !== undefined ? patch.hookHeadline : existing.hookHeadline,
          thumbnailText: patch.thumbnailText !== undefined ? patch.thumbnailText : existing.thumbnailText,
          startTime: patch.startTime ?? existing.startTime,
          endTime: patch.endTime ?? existing.endTime,
        };
        patch.youtubeIntelligence = buildHighlightYoutubeIntelligence({
          highlight: mergedForIntel,
          transcript: projForIntel.transcript,
          existingPlan: (patch.youtubeIntelligence ?? existing.youtubeIntelligence)?.editDecisionPlan,
        });
      }
    }

    let updated = store.updateHighlight(existing.id, patch);

    if (updated && affectsThumbnail) {
      const project = store.getProjectInternal(existing.projectId);
      if (project) {
        try {
          const thumbRes = await generateHighlightThumbnail({
            projectId: project.id,
            highlight: updated,
            sourcePath: project.hasLocalVideoFile ? project.sourcePath : null,
            sources: project.sources,
            scenes: project.scenes,
            projectBrief: project.brief,
            durationFallback: project.metadata?.duration,
          });
          updated = store.updateHighlight(updated.id, {
            thumbnailPath: thumbRes.thumbnailPath,
            thumbnailUrl: thumbRes.thumbnailUrl,
            thumbnailText: thumbRes.thumbnailText,
            thumbnailEmojis: thumbRes.thumbnailEmojis,
            thumbnailStyle: thumbRes.thumbnailStyle,
            thumbnailTimestamp: thumbRes.thumbnailTimestamp,
          });
        } catch (err) {
          console.warn('[PATCH /api/highlights] Thumbnail update failed:', err);
        }
      }
    }

    res.json({ highlight: updated });
  });

  // Regenerate a highlight's 9:16 stylized cover thumbnail on demand
  app.post('/api/highlights/:id/regenerate-thumbnail', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }

      const body = (req.body || {}) as Partial<HighlightRecord>;
      const candidatePatch: Parameters<typeof store.updateHighlight>[1] = {};
      if (typeof body.thumbnailText === 'string') {
        candidatePatch.thumbnailText = body.thumbnailText.trim();
      }
      if (body.thumbnailEmojis !== undefined) {
        candidatePatch.thumbnailEmojis = splitGraphemeEmojis(body.thumbnailEmojis);
      }
      if (
        body.thumbnailStyle &&
        (body.thumbnailStyle === 'auto' ||
          VALID_THUMBNAIL_STYLES.includes(body.thumbnailStyle as Exclude<ThumbnailVibeStyle, 'auto'>))
      ) {
        candidatePatch.thumbnailStyle = body.thumbnailStyle;
      }
      if (typeof body.thumbnailTimestamp === 'number' && body.thumbnailTimestamp >= 0) {
        candidatePatch.thumbnailTimestamp = Number(body.thumbnailTimestamp.toFixed(2));
      }
      if (
        body.cropMode &&
        [
          'ai-dynamic-focus',
          'split-screen',
          'pip-focus',
          'auto-speaker',
          'center',
          'left-subject',
          'right-subject',
          'fit-blur',
        ].includes(body.cropMode)
      ) {
        candidatePatch.cropMode = body.cropMode as CropFocusMode;
      }
      if (body.editingProfile && EDITING_PROFILES[body.editingProfile]) {
        candidatePatch.editingProfile = body.editingProfile;
      }
      if (typeof body.highlightColor === 'string' && body.highlightColor.trim()) {
        candidatePatch.highlightColor = body.highlightColor.trim();
      }
      if (typeof body.hookHeadline === 'string') {
        candidatePatch.hookHeadline = body.hookHeadline.trim();
      }
      if (body.focusKeyframes !== undefined) {
        if (Array.isArray(body.focusKeyframes) && body.focusKeyframes.length > 0) {
          candidatePatch.focusKeyframes = normalizeCameraKeyframes(
            body.focusKeyframes as CameraFocusKeyframe[],
            hl.duration
          );
        } else {
          candidatePatch.focusKeyframes = null;
        }
      }

      const framingChanged =
        (candidatePatch.cropMode !== undefined && candidatePatch.cropMode !== hl.cropMode) ||
        (candidatePatch.editingProfile !== undefined && candidatePatch.editingProfile !== hl.editingProfile) ||
        (candidatePatch.highlightColor !== undefined && candidatePatch.highlightColor !== hl.highlightColor) ||
        (candidatePatch.hookHeadline !== undefined && candidatePatch.hookHeadline !== (hl.hookHeadline ?? '')) ||
        candidatePatch.focusKeyframes !== undefined;

      if (framingChanged) {
        candidatePatch.renderedVideoPath = null;
        candidatePatch.renderedVideoUrl = null;
        candidatePatch.qcReport = null;
        candidatePatch.complianceAudit = null;
      }

      const preUpdated =
        Object.keys(candidatePatch).length > 0
          ? store.updateHighlight(hl.id, candidatePatch) ?? hl
          : hl;

      const thumbRes = await generateHighlightThumbnail({
        projectId: project.id,
        highlight: preUpdated,
        sourcePath: project.hasLocalVideoFile ? project.sourcePath : null,
        sources: project.sources,
        scenes: project.scenes,
        projectBrief: project.brief,
        durationFallback: project.metadata?.duration,
      });

      const updated = store.updateHighlight(hl.id, {
        thumbnailPath: thumbRes.thumbnailPath,
        thumbnailUrl: thumbRes.thumbnailUrl,
        thumbnailText: thumbRes.thumbnailText,
        thumbnailEmojis: thumbRes.thumbnailEmojis,
        thumbnailStyle: thumbRes.thumbnailStyle,
        thumbnailTimestamp: thumbRes.thumbnailTimestamp,
      });

      res.json({ highlight: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate highlight thumbnail';
      res.status(500).json({ error: msg });
    }
  });

  // Analyze video frames via Gemini Vision to generate/refresh AI dynamic camera zoom & item-focus keyframes
  app.post('/api/highlights/:id/ai-camera-track', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }

      const choreography = await analyzeClipCameraChoreography({
        projectId: project.id,
        highlight: hl,
        sourcePath: project.hasLocalVideoFile ? project.sourcePath : null,
        sources: project.sources,
        metadata: project.metadata,
        transcript: project.transcript,
        brief: project.brief,
        recoveryRounds: 3,
      });

      const nextSegments =
        choreography.segmentKeyframes && hl.editSegments
          ? hl.editSegments.map((seg, sIdx) => ({
              ...seg,
              focusKeyframes: choreography.segmentKeyframes?.[sIdx] ?? seg.focusKeyframes,
            }))
          : hl.editSegments;

      const nextCropMode: CropFocusMode =
        hl.cropMode === 'split-screen' || hl.cropMode === 'pip-focus'
          ? hl.cropMode
          : choreography.recommendedCropMode ?? 'ai-dynamic-focus';

      const updated = store.updateHighlight(hl.id, {
        cropMode: nextCropMode,
        dynamicZoom: true,
        focusKeyframes: choreography.focusKeyframes,
        ...(nextSegments ? { editSegments: nextSegments } : {}),
        renderedVideoPath: null,
        renderedVideoUrl: null,
        qcReport: null,
      });

      res.json({ highlight: updated });
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'AI subject tracking failed');
      res.status(500).json({ error: msg });
    }
  });

  // Evaluate/refresh YouTube Production Intelligence (Hook Score, Title/Cover Audit, Dead-Air EDL, SEO)
  app.post('/api/highlights/:id/youtube-intel', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }

      const body = (req.body || {}) as { optimizeWithAi?: boolean; refreshEdl?: boolean };
      let intel = buildHighlightYoutubeIntelligence({
        highlight: hl,
        transcript: project.transcript,
        existingPlan: body.refreshEdl ? null : hl.youtubeIntelligence?.editDecisionPlan,
      });

      let aiSuggestions: Awaited<ReturnType<typeof optimizeClipPackagingWithAi>> | null = null;
      if (body.optimizeWithAi) {
        aiSuggestions = await optimizeClipPackagingWithAi({
          highlight: hl,
          transcript: project.transcript,
          languageName: project.analysis?.detectedLanguage,
        });
        intel = {
          ...intel,
          hookEvaluation: {
            ...intel.hookEvaluation,
            suggestedHooks:
              aiSuggestions.suggestedHooks.length > 0
                ? aiSuggestions.suggestedHooks
                : intel.hookEvaluation.suggestedHooks,
          },
          packageAudit: {
            ...intel.packageAudit,
            improvedTitle: aiSuggestions.suggestedTitle,
            improvedCoverText: aiSuggestions.suggestedCoverText,
          },
          seoSuggestions: {
            targetQueries: aiSuggestions.targetQueries,
            tags: aiSuggestions.tags,
          },
        };
      }

      const updated = store.updateHighlight(hl.id, {
        youtubeIntelligence: intel,
      });
      res.json({ highlight: updated, aiSuggestions });
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to evaluate YouTube intelligence');
      res.status(500).json({ error: msg });
    }
  });

  // Generate or regenerate Comment Engagement Strategy for a highlight clip
  app.post('/api/highlights/:id/comment-strategy', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }

      const body = (req.body || {}) as { useAi?: boolean };
      const clipTranscript = project.transcript
        .filter((seg) => seg.end >= hl.startTime - 1 && seg.start <= hl.endTime + 1)
        .map((seg) => {
          const rel = Math.max(0, Math.round(seg.start - hl.startTime));
          const m = Math.floor(rel / 60);
          const s = rel % 60;
          return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}] ${seg.text}`;
        })
        .join('\n');

      const strategy = await generateCommentStrategy({
        title: hl.title,
        description: hl.description,
        transcriptText: clipTranscript,
        durationSec: hl.duration,
        categoryName: hl.categoryName,
        format: 'short',
        brief: project.brief,
        recentChannelQuestions: store.getRecentChannelQuestions(hl.id, 40),
        useAi: body.useAi !== false,
      });

      const updated = store.updateHighlight(hl.id, {
        commentStrategy: strategy,
      });
      res.json({ highlight: updated, commentStrategy: strategy });
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to generate comment strategy');
      res.status(500).json({ error: msg });
    }
  });

  // Deduplicate concurrent FFmpeg renders per highlightId so duplicate clicks/exports never corrupt output
  type LockedRenderResult = {
    highlight: HighlightRecord;
    renderedPath: string;
    qcReport: NonNullable<HighlightRecord['qcReport']>;
  };
  const activeRenderJobs = new Map<string, Promise<LockedRenderResult>>();
  const renderJobStatus = new Map<
    string,
    {
      status: 'rendering' | 'done' | 'error';
      highlight?: HighlightRecord;
      qcReport?: HighlightRecord['qcReport'];
      error?: string;
      updatedAt: number;
    }
  >();
  const auditJobs = new Map<
    string,
    {
      status: 'auditing' | 'done' | 'error';
      highlight?: HighlightRecord;
      complianceAudit?: BriefComplianceAudit;
      error?: string;
      updatedAt: number;
    }
  >();
  const abVariantJobs = new Map<
    string,
    {
      status: 'generating' | 'done' | 'error';
      variants?: HighlightRecord[];
      error?: string;
      updatedAt: number;
    }
  >();
  const exportJobs = new Map<
    string,
    {
      status: 'exporting' | 'done' | 'error';
      exportRecord?: ExportRecord;
      highlight?: HighlightRecord | null;
      error?: string;
      updatedAt: number;
    }
  >();
  const autoProduceJobs = new Map<string, AutoProduceJobState>();

  const renderHighlightWithLock = async (highlightId: string): Promise<LockedRenderResult> => {
    const existingJob = activeRenderJobs.get(highlightId);
    if (existingJob) {
      return existingJob;
    }

    renderJobStatus.set(highlightId, { status: 'rendering', updatedAt: Date.now() });

    const job = (async () => {
      const hl = store.getHighlightInternal(highlightId);
      if (!hl) {
        throw Object.assign(new Error('Highlight not found'), { statusCode: 404 });
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        throw Object.assign(new Error('Parent project not found'), { statusCode: 404 });
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        throw Object.assign(
          new Error(
            'This project does not have a local MP4 file on disk. Attach a local MP4 or retry YouTube download with cookies before rendering or exporting.'
          ),
          { statusCode: 400 }
        );
      }

      const settings = store.getSettings();
      const rendered = await renderAdaptiveClip({
        projectId: project.id,
        projectBrief: project.brief,
        sourcePath: project.sourcePath,
        metadata: project.metadata,
        highlight: hl,
        transcript: project.transcript,
        settings,
        languageCode: project.analysis?.languageCode || 'en',
        sources: project.sources,
        logo: project.logo,
        logoPath: project.logoPath,
      });

      const qcReport = await validateRenderedClip({
        renderedPath: rendered.outputPath,
        highlight: hl,
        transcript: project.transcript,
        sourceMetadata: project.metadata,
        settings,
        sources: project.sources,
      });

      const updated = store.updateHighlight(hl.id, {
        status: hl.status === 'exported' ? 'exported' : 'rendered',
        renderedVideoPath: rendered.outputPath,
        renderedVideoUrl: rendered.outputUrl,
        qcReport,
      });

      if (!updated) {
        throw new Error('Failed to save rendered highlight metadata.');
      }

      const result: LockedRenderResult = {
        highlight: updated,
        renderedPath: rendered.outputPath,
        qcReport,
      };
      renderJobStatus.set(highlightId, {
        status: 'done',
        highlight: updated,
        qcReport,
        updatedAt: Date.now(),
      });
      return result;
    })().catch((err) => {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'FFmpeg clip rendering failed');
      renderJobStatus.set(highlightId, {
        status: 'error',
        error: msg,
        updatedAt: Date.now(),
      });
      throw err;
    });

    activeRenderJobs.set(highlightId, job);
    try {
      return await job;
    } finally {
      activeRenderJobs.delete(highlightId);
    }
  };

  // Voice-aligned 2-4 word subtitle cues for exact live preview & rendering sync
  app.get('/api/highlights/:id/aligned-subtitles', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }

      if (hl.editSegments && hl.editSegments.length > 0 && project.sources) {
        const ts = hl.transitionStyle && hl.transitionStyle !== 'auto'
          ? hl.transitionStyle
          : hl.editingProfile === 'Dynamic' || hl.editingProfile === 'Gaming'
          ? 'zoom-punch'
          : hl.editingProfile === 'Comedy' || hl.editingProfile === 'Travel'
          ? 'whip-slide'
          : hl.editingProfile === 'Cinematic'
          ? 'dissolve'
          : 'hard-cut';
        const segHash = crypto
          .createHash('sha1')
          .update(
            `${ts}|` +
              hl.editSegments.map((s) => `${s.sourceIndex}:${s.startTime.toFixed(2)}-${s.endTime.toFixed(2)}`).join('|')
          )
          .digest('hex')
          .slice(0, 10);
        const cacheFile = resolveSafePath(
          PROJECTS_DIR,
          project.id,
          'renders',
          `subalign_${hl.id}_remix_${segHash}.json`
        );
        if (fs.existsSync(cacheFile)) {
          try {
            const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
            if (Array.isArray(cached) && cached.length > 0) {
              res.json({ cues: cached });
              return;
            }
          } catch {
            // Fall through to live segment computation
          }
        }

        const cues: Array<{ start: number; end: number; speaker: string; text: string }> = [];
        let cursor = 0;
        for (const seg of hl.editSegments) {
          const segDur = Math.max(0.5, seg.endTime - seg.startTime);
          const srcLines = project.sources[seg.sourceIndex]?.transcript ?? [];
          for (const s of srcLines) {
            if (s.end <= seg.startTime || s.start >= seg.endTime) continue;
            const localStart = Math.max(0, s.start - seg.startTime);
            const localEnd = Math.min(segDur, s.end - seg.startTime);
            if (localEnd - localStart < 0.15) continue;
            cues.push({
              start: Number((cursor + localStart).toFixed(2)),
              end: Number((cursor + localEnd).toFixed(2)),
              speaker: s.speaker,
              text: s.text,
            });
          }
          cursor += segDur;
        }
        res.json({ cues });
        return;
      }

      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath) || project.metadata?.hasAudio === false) {
        const clipDur = Math.max(1, hl.endTime - hl.startTime);
        const cues = project.transcript
          .filter((s) => s.end > hl.startTime && s.start < hl.endTime)
          .map((s) => ({
            start: Number(Math.max(0, s.start - hl.startTime).toFixed(2)),
            end: Number(Math.min(clipDur, s.end - hl.startTime).toFixed(2)),
            speaker: s.speaker,
            text: s.text,
          }));
        res.json({ cues });
        return;
      }

      const startQ = Number(req.query.start);
      const endQ = Number(req.query.end);
      const startTime = Number.isFinite(startQ) && startQ >= 0 ? startQ : hl.startTime;
      const endTime = Number.isFinite(endQ) && endQ > startTime ? endQ : hl.endTime;

      const { alignClipSubtitlesWithAudio } = await import('./src/server/agents/transcriptionAgent');
      const cues = await alignClipSubtitlesWithAudio({
        projectId: project.id,
        sourcePath: project.sourcePath,
        highlightId: hl.id,
        startTime,
        endTime,
        fallbackTranscript: project.transcript,
        languageHint: project.analysis?.languageCode || 'en',
      });
      res.json({ cues });
    } catch (err) {
      const msg = formatGeminiError(err) || 'Failed to align clip subtitles';
      res.status(500).json({ error: msg });
    }
  });

  // Render vertical 9:16 1080x1920 clip with FFmpeg & run Quality Control Agent
  app.post('/api/highlights/:id/render', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({
          error:
            'This project does not have a local MP4 file on disk. Attach a local MP4 or retry YouTube download with cookies before rendering or exporting.',
        });
        return;
      }

      const job = renderHighlightWithLock(hl.id);
      job.catch(() => {});

      const raced = await raceWithinMs(job, 8000);
      if (raced.done) {
        res.json({
          status: 'done',
          highlight: raced.value.highlight,
          qcReport: raced.value.qcReport,
        });
      } else {
        res.status(202).json({ status: 'rendering', highlightId: hl.id });
      }
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'FFmpeg clip rendering failed');
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/highlights/:id/render-status', (req, res) => {
    const id = req.params.id;
    const entry = renderJobStatus.get(id);
    if (activeRenderJobs.has(id) || entry?.status === 'rendering') {
      res.json({ status: 'rendering', highlightId: id });
      return;
    }
    if (entry?.status === 'error') {
      res.json({ status: 'error', highlightId: id, error: entry.error || 'FFmpeg clip rendering failed' });
      return;
    }
    if (entry?.status === 'done' && entry.highlight) {
      res.json({
        status: 'done',
        highlight: entry.highlight,
        qcReport: entry.qcReport ?? entry.highlight.qcReport ?? null,
      });
      return;
    }
    const hlInternal = store.getHighlightInternal(id);
    if (!hlInternal) {
      res.status(404).json({ error: 'Highlight not found' });
      return;
    }
    const { renderedVideoPath: _rp, thumbnailPath: _tp, ...pub } = hlInternal;
    res.json({
      status: pub.renderedVideoUrl ? 'done' : 'idle',
      highlight: pub,
      qcReport: pub.qcReport ?? null,
    });
  });

  // Auto-regenerate clip when Quality Control detects a fixable issue
  app.post('/api/highlights/:id/auto-heal', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({ error: 'Local source video file is required to regenerate clip.' });
        return;
      }

      const existing = activeRenderJobs.get(hl.id);
      const settings = store.getSettings();
      renderJobStatus.set(hl.id, { status: 'rendering', updatedAt: Date.now() });

      const healJob = (async () => {
        if (existing) {
          await existing.catch(() => {});
        }
        const healed = await autoHealAndRegenerateClip({
          projectId: project.id,
          projectBrief: project.brief,
          sourcePath: project.sourcePath,
          sourceMetadata: project.metadata,
          highlight: store.getHighlightInternal(hl.id) ?? hl,
          transcript: project.transcript,
          settings,
          languageCode: project.analysis?.languageCode || 'en',
          sources: project.sources,
          logo: project.logo,
          logoPath: project.logoPath,
        });
        const updated = store.updateHighlight(hl.id, {
          ...healed.patchedHighlight,
          status: 'rendered',
          renderedVideoPath: healed.renderedPath,
          renderedVideoUrl: healed.renderedUrl,
          qcReport: healed.qcReport,
        });
        if (!updated) throw new Error('Failed to persist regenerated highlight.');
        const result: LockedRenderResult = {
          highlight: updated,
          renderedPath: healed.renderedPath,
          qcReport: healed.qcReport,
        };
        renderJobStatus.set(hl.id, {
          status: 'done',
          highlight: updated,
          qcReport: healed.qcReport,
          updatedAt: Date.now(),
        });
        return result;
      })().catch((err) => {
        const msg = err instanceof Error ? err.message : 'Auto-regeneration failed';
        renderJobStatus.set(hl.id, { status: 'error', error: msg, updatedAt: Date.now() });
        throw err;
      });

      activeRenderJobs.set(hl.id, healJob);
      healJob
        .finally(() => {
          if (activeRenderJobs.get(hl.id) === healJob) {
            activeRenderJobs.delete(hl.id);
          }
        })
        .catch(() => {});

      const raced = await raceWithinMs(healJob, 8000);
      if (raced.done) {
        res.json({ status: 'done', highlight: raced.value.highlight, qcReport: raced.value.qcReport });
      } else {
        res.status(202).json({ status: 'rendering', highlightId: hl.id });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Auto-regeneration failed';
      res.status(500).json({ error: msg });
    }
  });

  // AI Campaign Brief & Brand Compliance Audit + Ready-to-Post Copy
  app.post('/api/highlights/:id/compliance-audit', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({ error: 'Local MP4 video file is required before running AI compliance audit.' });
        return;
      }

      auditJobs.set(hl.id, { status: 'auditing', updatedAt: Date.now() });
      const job = (async () => {
        const inFlight = activeRenderJobs.get(hl.id);
        if (inFlight) {
          await inFlight;
        }
        let latest = store.getHighlightInternal(hl.id)!;
        if (
          !latest.renderedVideoPath ||
          !fs.existsSync(latest.renderedVideoPath) ||
          fs.statSync(latest.renderedVideoPath).size <= 1024
        ) {
          await renderHighlightWithLock(hl.id);
          latest = store.getHighlightInternal(hl.id)!;
        }

        const complianceAudit = await auditRenderedClipCompliance({
          project,
          highlight: latest,
          renderedVideoPath: latest.renderedVideoPath!,
        });

        const updated = store.updateHighlight(hl.id, { complianceAudit })!;
        auditJobs.set(hl.id, {
          status: 'done',
          highlight: updated,
          complianceAudit,
          updatedAt: Date.now(),
        });
        return { highlight: updated, complianceAudit };
      })().catch((err) => {
        const msg =
          formatGeminiError(err) ||
          (err instanceof Error ? err.message : 'Compliance audit failed');
        auditJobs.set(hl.id, { status: 'error', error: msg, updatedAt: Date.now() });
        throw err;
      });
      job.catch(() => {});

      const raced = await raceWithinMs(job, 8000);
      if (raced.done) {
        res.json({
          status: 'done',
          highlight: raced.value.highlight,
          complianceAudit: raced.value.complianceAudit,
        });
      } else {
        res.status(202).json({ status: 'auditing', highlightId: hl.id });
      }
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Compliance audit failed');
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/highlights/:id/compliance-audit-status', (req, res) => {
    const entry = auditJobs.get(req.params.id);
    if (!entry) {
      const hlInternal = store.getHighlightInternal(req.params.id);
      if (!hlInternal) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const { renderedVideoPath: _rp, thumbnailPath: _tp, ...pub } = hlInternal;
      res.json({
        status: pub.complianceAudit ? 'done' : 'idle',
        highlight: pub,
        complianceAudit: pub.complianceAudit ?? null,
      });
      return;
    }
    res.json(entry);
  });

  // One-click A/B Hook Variant Generator (creates & renders 3 distinct hook variants)
  app.post('/api/highlights/:id/ab-variants', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({ error: 'Local MP4 video file is required to render A/B variants.' });
        return;
      }

      const jobKey = hl.id;
      abVariantJobs.set(jobKey, { status: 'generating', updatedAt: Date.now() });

      const job = (async () => {
        const parentId = hl.parentHighlightId || hl.id;
        const specs = await generateAbHookVariantSpecs({ project, highlight: hl, count: 3 });
        const createdVariants: HighlightRecord[] = [];

        for (let i = 0; i < specs.length; i++) {
          const spec = specs[i];
          const variantId = `${parentId}_var_${i + 1}_${crypto.randomUUID().slice(0, 4)}`;

          const variantRecord: HighlightRecord = {
            id: variantId,
            projectId: hl.projectId,
            startTime: hl.startTime,
            endTime: hl.endTime,
            duration: hl.duration,
            title: hl.title,
            hookHeadline: spec.hookHeadline,
            hookStyle: spec.hookStyle,
            description: hl.description,
            categoryId: hl.categoryId,
            categoryName: hl.categoryName,
            secondaryCategoryName: hl.secondaryCategoryName,
            selectionExplanation: hl.selectionExplanation,
            keywords: hl.keywords,
            criteriaBreakdown: hl.criteriaBreakdown,
            status: 'selected',
            editingProfile: hl.editingProfile,
            subtitleStyle: hl.subtitleStyle,
            highlightColor: hl.highlightColor,
            cropMode: hl.cropMode,
            dynamicZoom: hl.dynamicZoom,
            normalizeAudio: hl.normalizeAudio,
            watermarkEnabled: hl.watermarkEnabled,
            logoEnabled: hl.logoEnabled !== false,
            ctaOverlayEnabled: hl.ctaOverlayEnabled !== false,
            renderedVideoUrl: null,
            qcReport: null,
            complianceAudit: null,
            editSegments: hl.editSegments,
            bgmVibe: spec.bgmVibe,
            customBgmId: hl.customBgmId ?? null,
            transitionStyle: hl.transitionStyle ?? 'auto',
            cameraEnergy: spec.cameraEnergy || 'viral-shake',
            jumpCutPacing: hl.jumpCutPacing ?? 'auto',
            sfxMode: hl.sfxMode ?? 'auto',
            hookSfx: hl.hookSfx ?? 'auto',
            customSfxId: hl.customSfxId ?? null,
            focusKeyframes: hl.focusKeyframes,
            parentHighlightId: parentId,
            variantLabel: spec.variantLabel,
            thumbnailText: spec.thumbnailText,
            thumbnailEmojis: spec.thumbnailEmojis,
            thumbnailStyle: hl.thumbnailStyle ?? 'auto',
            thumbnailTimestamp: hl.thumbnailTimestamp,
            thumbnailUrl: null,
          };

          store.createHighlight(variantRecord);
          const rendered = await renderHighlightWithLock(variantId);

          try {
            const thumbRes = await generateHighlightThumbnail({
              projectId: project.id,
              highlight: rendered.highlight,
              sourcePath: project.hasLocalVideoFile ? project.sourcePath : null,
              sources: project.sources,
              scenes: project.scenes,
              projectBrief: project.brief,
              durationFallback: project.metadata?.duration,
            });
            const withThumb = store.updateHighlight(variantId, {
              thumbnailPath: thumbRes.thumbnailPath,
              thumbnailUrl: thumbRes.thumbnailUrl,
              thumbnailText: thumbRes.thumbnailText,
              thumbnailEmojis: thumbRes.thumbnailEmojis,
              thumbnailStyle: thumbRes.thumbnailStyle,
              thumbnailTimestamp: thumbRes.thumbnailTimestamp,
            });
            createdVariants.push(withThumb ?? rendered.highlight);
          } catch {
            createdVariants.push(rendered.highlight);
          }
        }

        abVariantJobs.set(jobKey, {
          status: 'done',
          variants: createdVariants,
          updatedAt: Date.now(),
        });
        return createdVariants;
      })().catch((err) => {
        const msg =
          formatGeminiError(err) ||
          (err instanceof Error ? err.message : 'Failed to generate A/B hook variants');
        abVariantJobs.set(jobKey, { status: 'error', error: msg, updatedAt: Date.now() });
        throw err;
      });
      job.catch(() => {});

      const raced = await raceWithinMs(job, 8000);
      if (raced.done) {
        res.status(201).json({ status: 'done', variants: raced.value });
      } else {
        res.status(202).json({ status: 'generating', highlightId: jobKey });
      }
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to generate A/B hook variants');
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/highlights/:id/ab-variants-status', (req, res) => {
    const entry = abVariantJobs.get(req.params.id);
    if (!entry) {
      res.json({ status: 'idle', variants: [] });
      return;
    }
    res.json(entry);
  });

  // Export single clip locally with platform titles/descriptions/hashtags and metadata.json
  app.post('/api/highlights/:id/export', async (req, res) => {
    try {
      const hl = store.getHighlightInternal(req.params.id);
      if (!hl) {
        res.status(404).json({ error: 'Highlight not found' });
        return;
      }
      const project = store.getProjectInternal(hl.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({
          error:
            'Attach a local MP4 or retry YouTube download with cookies before exporting rendered MP4 files.',
        });
        return;
      }

      exportJobs.set(hl.id, { status: 'exporting', updatedAt: Date.now() });
      const job = (async () => {
        const inFlight = activeRenderJobs.get(hl.id);
        if (inFlight) {
          await inFlight;
        }
        let latest = store.getHighlightInternal(hl.id)!;
        let renderedPath = latest.renderedVideoPath;
        const hasValidRender =
          renderedPath && fs.existsSync(renderedPath) && fs.statSync(renderedPath).size > 1024;

        if (!hasValidRender) {
          const rendered = await renderHighlightWithLock(hl.id);
          renderedPath = rendered.renderedPath;
          latest = store.getHighlightInternal(hl.id)!;
        }

        if (!latest.commentStrategy) {
          try {
            const clipTranscript = project.transcript
              .filter((seg) => seg.end >= latest.startTime - 1 && seg.start <= latest.endTime + 1)
              .map((seg) => seg.text)
              .join(' ');
            const strategy = await generateCommentStrategy({
              title: latest.title,
              description: latest.description,
              transcriptText: clipTranscript,
              durationSec: latest.duration,
              categoryName: latest.categoryName,
              format: 'short',
              brief: project.brief,
              recentChannelQuestions: store.getRecentChannelQuestions(latest.id, 40),
              useAi: Boolean(process.env.GEMINI_API_KEY?.trim()),
            });
            store.updateHighlight(latest.id, { commentStrategy: strategy });
            latest = store.getHighlightInternal(hl.id)!;
          } catch (csErr) {
            console.warn('[Export] Optional comment strategy auto-gen skipped:', csErr);
          }
        }

        const exportData = await exportClipLocally({
          project,
          highlight: latest,
          renderedVideoPath: renderedPath!,
          sourcePath: project.sourcePath,
          sources: project.sources,
        });

        const savedExport = store.createExport(exportData);
        const updatedHighlight = store.updateHighlight(hl.id, { status: 'exported' });
        exportJobs.set(hl.id, {
          status: 'done',
          exportRecord: savedExport,
          highlight: updatedHighlight,
          updatedAt: Date.now(),
        });
        return { exportRecord: savedExport, highlight: updatedHighlight };
      })().catch((err) => {
        const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Export failed');
        exportJobs.set(hl.id, { status: 'error', error: msg, updatedAt: Date.now() });
        throw err;
      });
      job.catch(() => {});

      const raced = await raceWithinMs(job, 8000);
      if (raced.done) {
        res.json({
          status: 'done',
          exportRecord: raced.value.exportRecord,
          highlight: raced.value.highlight,
        });
      } else {
        res.status(202).json({ status: 'exporting', highlightId: hl.id });
      }
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      const msg = formatGeminiError(err) || 'Export failed';
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/highlights/:id/export-status', (req, res) => {
    const entry = exportJobs.get(req.params.id);
    if (!entry) {
      res.json({ status: 'idle' });
      return;
    }
    res.json(entry);
  });

  // Batch export multiple highlights
  app.post('/api/exports/batch', async (req, res) => {
    try {
      const highlightIds = Array.isArray(req.body?.highlightIds)
        ? (req.body.highlightIds as string[])
        : [];
      if (highlightIds.length === 0) {
        res.status(400).json({ error: 'Select at least one highlight to export.' });
        return;
      }

      const createdExports = [];

      for (const id of highlightIds) {
        let hl = store.getHighlightInternal(id);
        if (!hl) continue;
        const project = store.getProjectInternal(hl.projectId);
        if (!project) continue;
        if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
          throw Object.assign(
            new Error(`Project "${project.title}" has no local video file on disk for rendering.`),
            { statusCode: 400 }
          );
        }

        const inFlight = activeRenderJobs.get(hl.id);
        if (inFlight) {
          await inFlight;
          hl = store.getHighlightInternal(hl.id)!;
        }

        let renderedPath = hl.renderedVideoPath;
        const hasValidRender =
          renderedPath && fs.existsSync(renderedPath) && fs.statSync(renderedPath).size > 1024;

        if (!hasValidRender) {
          const rendered = await renderHighlightWithLock(hl.id);
          renderedPath = rendered.renderedPath;
          hl = store.getHighlightInternal(hl.id)!;
        }

        const exportData = await exportClipLocally({
          project,
          highlight: hl,
          renderedVideoPath: renderedPath!,
          sourcePath: project.sourcePath,
          sources: project.sources,
        });
        createdExports.push(store.createExport(exportData));
        store.updateHighlight(hl.id, { status: 'exported' });
      }

      res.json({ exports: createdExports });
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode || 500;
      const msg = formatGeminiError(err) || 'Batch export failed';
      res.status(status).json({ error: msg });
    }
  });

  // Save Studio Settings & Custom Categories
  app.put('/api/settings', (req, res) => {
    try {
      const incoming = (req.body || {}) as Partial<StudioSettings>;
      const current = store.getSettings();
      const next: StudioSettings = {
        ...current,
        ...incoming,
        ctaOverlayText:
          typeof incoming.ctaOverlayText === 'string'
            ? incoming.ctaOverlayText.trim().slice(0, 48) || 'LIKE & SUBSCRIBE'
            : current.ctaOverlayText ?? 'LIKE & SUBSCRIBE',
        enableCtaOverlayByDefault:
          typeof incoming.enableCtaOverlayByDefault === 'boolean'
            ? incoming.enableCtaOverlayByDefault
            : current.enableCtaOverlayByDefault ?? true,
        customCategories: Array.isArray(incoming.customCategories)
          ? incoming.customCategories
          : current.customCategories,
      };
      const saved = store.saveSettings(next);
      res.json({ settings: saved });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save settings';
      res.status(400).json({ error: msg });
    }
  });

  // ============================================================================
  // Phase 2: YouTube Growth & Strategy Hub Routes
  // ============================================================================

  app.get('/api/growth/workspace', (_req, res) => {
    const workspace = store.getGrowthWorkspace();
    res.json({ workspace });
  });

  app.post('/api/growth/retention', (req, res) => {
    try {
      const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
      const durationHintSec =
        req.body?.durationSec !== undefined ? Number(req.body.durationSec) : undefined;
      const sourceLabel =
        typeof req.body?.sourceLabel === 'string' && req.body.sourceLabel.trim()
          ? req.body.sourceLabel.trim()
          : undefined;
      const report = parseAndAnalyzeRetentionCsv({
        rawCsvOrText: csvText,
        durationHintSec: Number.isFinite(durationHintSec) ? durationHintSec : undefined,
        sourceLabel,
      });
      const workspace = store.saveGrowthWorkspacePatch({ retention: report });
      res.json({ report, workspace });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to analyze retention curve';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/growth/niche-research', async (req, res) => {
    try {
      const rawInput = typeof req.body?.rawInput === 'string' ? req.body.rawInput : '';
      const channelUrl = typeof req.body?.channelUrl === 'string' ? req.body.channelUrl : '';
      const synthesizeWithAi = Boolean(req.body?.synthesizeWithAi);
      const report = await rankNicheOutliers({
        rawInput,
        channelUrl,
        synthesizeWithAi,
      });
      const workspace = store.saveGrowthWorkspacePatch({ nicheResearch: report });
      res.json({ report, workspace });
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Niche research failed');
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/growth/script-lab', async (req, res) => {
    try {
      const topic = typeof req.body?.topic === 'string' ? req.body.topic : '';
      const format = req.body?.format === 'long-form' ? 'long-form' : 'shorts';
      const targetDurationSec =
        req.body?.targetDurationSec !== undefined ? Number(req.body.targetDurationSec) : undefined;
      const nicheAngle = typeof req.body?.nicheAngle === 'string' ? req.body.nicheAngle : undefined;
      const retentionAdvice =
        typeof req.body?.retentionAdvice === 'string' ? req.body.retentionAdvice : undefined;
      const useAi = Boolean(req.body?.useAi);
      const plan = await generate21FormulaScriptPlan({
        topic,
        format,
        targetDurationSec: Number.isFinite(targetDurationSec) ? targetDurationSec : undefined,
        nicheAngle,
        retentionAdvice,
        useAi,
      });
      const workspace = store.saveGrowthWorkspacePatch({ scriptLab: plan });
      res.json({ plan, workspace });
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Script generation failed');
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/growth/comments', async (req, res) => {
    try {
      const rawComments = typeof req.body?.rawComments === 'string' ? req.body.rawComments : '';
      const creatorVoice =
        typeof req.body?.creatorVoice === 'string' ? req.body.creatorVoice : undefined;
      const useAi = Boolean(req.body?.useAi);
      const report = await analyzeCommentsAndDraftReplies({
        rawComments,
        creatorVoice,
        useAi,
      });
      const workspace = store.saveGrowthWorkspacePatch({ comments: report });
      res.json({ report, workspace });
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Comment analysis failed');
      res.status(400).json({ error: msg });
    }
  });

  app.get('/api/comments/history', (_req, res) => {
    const recentQuestions = store.getRecentChannelQuestions(undefined, 40);
    res.json({ count: recentQuestions.length, recentQuestions });
  });

  app.post('/api/growth/publishing-plan', (req, res) => {
    try {
      const hoursPerWeek = Number(req.body?.hoursPerWeek ?? 8);
      const shortsPerWeek = Number(req.body?.shortsPerWeek ?? 3);
      const longFormPerMonth = Number(req.body?.longFormPerMonth ?? 2);
      const current = store.getGrowthWorkspace();
      const plan = buildPublishingPlan({
        hoursPerWeek,
        shortsPerWeek,
        longFormPerMonth,
        projects: store.listProjects(),
        highlights: store.listHighlights(),
        nicheResearch: current.nicheResearch,
        comments: current.comments,
      });
      const workspace = store.saveGrowthWorkspacePatch({ publishingPlan: plan });
      res.json({ plan, workspace });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Publishing plan generation failed';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/growth/channel-audit', async (req, res) => {
    try {
      const channelName =
        typeof req.body?.channelName === 'string' ? req.body.channelName : undefined;
      const videosText = typeof req.body?.videosText === 'string' ? req.body.videosText : undefined;
      const useAi = Boolean(req.body?.useAi);
      const current = store.getGrowthWorkspace();
      const report = await runFocusedChannelAudit({
        channelName,
        videosText,
        retentionReport: current.retention,
        highlights: store.listHighlights(),
        useAi,
      });
      const workspace = store.saveGrowthWorkspacePatch({ channelAudit: report });
      res.json({ report, workspace });
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Channel audit failed');
      res.status(400).json({ error: msg });
    }
  });

  // ============================================================================
  // Phase 3: Unified AI Production Orchestrator & Final Production Report Routes
  // ============================================================================

  app.get('/api/projects/:id/production-plan', (req, res) => {
    try {
      const plan = generateProjectProductionPlan(req.params.id);
      res.json({ plan });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build production plan';
      res.status(404).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/auto-produce-status', (req, res) => {
    const job = autoProduceJobs.get(req.params.id);
    if (!job) {
      res.json({ status: 'idle', projectId: req.params.id });
      return;
    }
    res.json({ job });
  });

  app.post('/api/projects/:id/auto-produce', async (req, res) => {
    try {
      const projectId = req.params.id;
      const project = store.getProjectInternal(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      if (!project.hasLocalVideoFile || !fs.existsSync(project.sourcePath)) {
        res.status(400).json({
          error: 'Local MP4 source video is required before running automated clip production.',
        });
        return;
      }

      const existing = autoProduceJobs.get(projectId);
      if (existing && existing.status === 'running') {
        res.status(202).json({ job: existing });
        return;
      }

      const maxClips = Math.max(1, Math.min(6, Math.round(Number(req.body?.maxClips ?? 3))));
      const autoFixPackaging = req.body?.autoFixPackaging !== false;
      const autoExport = req.body?.autoExport !== false;

      const plan = generateProjectProductionPlan(projectId);
      const targets = plan.clips
        .filter((c) => c.tier !== 'duplicate-risk' && c.status !== 'rejected')
        .slice(0, maxClips);

      if (targets.length === 0) {
        res.status(400).json({
          error: 'No eligible non-duplicate clips available to auto-produce for this project.',
        });
        return;
      }

      const jobState: AutoProduceJobState = {
        jobId: `auto_${crypto.randomUUID().slice(0, 8)}`,
        projectId,
        status: 'running',
        step: 'Prioritizing & upgrading clip packaging...',
        completedClips: 0,
        totalClips: targets.length,
        logs: [
          `Orchestrator prioritized ${targets.length} non-duplicate clip(s) from ${plan.clips.length} candidates.`,
        ],
        updatedAt: new Date().toISOString(),
      };
      autoProduceJobs.set(projectId, jobState);

      const updateJob = (patch: Partial<AutoProduceJobState>, logLine?: string) => {
        if (logLine) jobState.logs.push(logLine);
        Object.assign(jobState, patch, { updatedAt: new Date().toISOString() });
        autoProduceJobs.set(projectId, { ...jobState, logs: [...jobState.logs] });
      };

      const runTask = (async () => {
        const settings = store.getSettings();
        const existingExports = store.listExports().filter((e) => e.projectId === projectId);
        const exportedHlSet = new Set(existingExports.map((e) => e.highlightId));

        for (let i = 0; i < targets.length; i++) {
          const item = targets[i];
          let hl = store.getHighlightInternal(item.highlightId);
          if (!hl) continue;

          if (autoFixPackaging) {
            updateJob({
              step: `Clip ${i + 1}/${targets.length}: Upgrading hook & cover package ("${hl.title}")...`,
            });
            autoUpgradeHighlightPackaging(hl.id, project.transcript);
            hl = store.getHighlightInternal(hl.id)!;
          }

          if (
            !hl.renderedVideoPath ||
            !fs.existsSync(hl.renderedVideoPath) ||
            fs.statSync(hl.renderedVideoPath).size <= 1024
          ) {
            // Pre-snap sentence boundaries & category zoom rules before first render so QC passes in 1 pass
            const isRemix = Boolean(hl.editSegments && hl.editSegments.length > 0);
            const cat = findCategoryByIdOrName(hl.categoryId, settings.customCategories);
            const prePatch: Partial<typeof hl> = {};
            if (!isRemix && project.transcript.length > 0) {
              const snapped = snapBoundsToTranscriptSentences({
                startTime: hl.startTime,
                endTime: hl.endTime,
                transcript: project.transcript,
                totalDuration: project.metadata?.duration,
              });
              if (snapped.startTime !== hl.startTime || snapped.endTime !== hl.endTime) {
                prePatch.startTime = snapped.startTime;
                prePatch.endTime = snapped.endTime;
                prePatch.duration = Math.max(1, Number((snapped.endTime - snapped.startTime).toFixed(2)));
              }
            }
            if (cat.avoidEffects && hl.dynamicZoom) {
              prePatch.dynamicZoom = false;
            }
            if (Object.keys(prePatch).length > 0) {
              store.updateHighlight(hl.id, prePatch);
              hl = store.getHighlightInternal(hl.id) ?? hl;
            }

            updateJob({
              step: `Clip ${i + 1}/${targets.length}: Rendering 9:16 MP4 with EDL dead-air trim...`,
            });
            const rendered = await renderHighlightWithLock(hl.id);
            if (!rendered.qcReport.passed && rendered.qcReport.fixableIssues.length > 0) {
              updateJob(
                { step: `Clip ${i + 1}/${targets.length}: Auto-healing QC issue...` },
                `Auto-healing QC check for "${hl.title}"...`
              );
              const healed = await autoHealAndRegenerateClip({
                projectId: project.id,
                projectBrief: project.brief,
                sourcePath: project.sourcePath,
                sourceMetadata: project.metadata,
                highlight: store.getHighlightInternal(hl.id) ?? hl,
                transcript: project.transcript,
                settings,
                languageCode: project.analysis?.languageCode || 'en',
                sources: project.sources,
                logo: project.logo,
                logoPath: project.logoPath,
              });
              store.updateHighlight(hl.id, {
                ...healed.patchedHighlight,
                status: 'rendered',
                renderedVideoPath: healed.renderedPath,
                renderedVideoUrl: healed.renderedUrl,
                qcReport: healed.qcReport,
              });
            }
            hl = store.getHighlightInternal(hl.id)!;
          }

          if (autoExport && !exportedHlSet.has(hl.id) && hl.renderedVideoPath) {
            updateJob({
              step: `Clip ${i + 1}/${targets.length}: Exporting MP4, Thumbnail & SEO Pack...`,
            });
            const exportData = await exportClipLocally({
              project,
              highlight: hl,
              renderedVideoPath: hl.renderedVideoPath,
              sourcePath: project.sourcePath,
              sources: project.sources,
            });
            store.createExport(exportData);
            store.updateHighlight(hl.id, { status: 'exported' });
            exportedHlSet.add(hl.id);
          }

          updateJob(
            { completedClips: i + 1 },
            `Completed #${i + 1}: "${hl.title}" (Hook ${item.hookGrade} ${item.hookScore}/100).`
          );
        }

        updateJob({ step: 'Compiling Final Production Report...' });
        const report = buildAndPersistProjectProductionReport(projectId);
        updateJob(
          {
            status: 'completed',
            step: 'Automated production complete',
            reportId: report.id,
          },
          `Saved Final Production Report (${report.id}).`
        );
        return report;
      })().catch((err) => {
        const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Auto-produce failed');
        updateJob({ status: 'error', step: 'Failed', error: msg }, `Error: ${msg}`);
        throw err;
      });

      runTask.catch(() => {});

      const raced = await raceWithinMs(runTask, 4000);
      if (raced.done) {
        res.json({ job: autoProduceJobs.get(projectId), report: raced.value });
      } else {
        res.status(202).json({ job: autoProduceJobs.get(projectId) });
      }
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Auto-produce failed');
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/production-report', (req, res) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      let report = !refresh ? store.getProjectProductionReport(req.params.id) : null;
      if (!report) {
        report = buildAndPersistProjectProductionReport(req.params.id);
      }
      res.json({ report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build production report';
      res.status(404).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/production-report/download', (req, res) => {
    try {
      const format = req.query.format === 'json' ? 'json' : 'md';
      const report =
        store.getProjectProductionReport(req.params.id) ??
        buildAndPersistProjectProductionReport(req.params.id);
      const safeName = report.projectTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'project';
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeName}-production-report.json"`
        );
        res.send(JSON.stringify(report, null, 2));
      } else {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeName}-production-report.md"`
        );
        res.send(report.markdownSummary);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Production report unavailable';
      res.status(404).json({ error: msg });
    }
  });

  // Safe local file streaming routes with strict path confinement + bounded HTTP Range chunks
  app.get('/api/uploads/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(UPLOADS_DIR, path.basename(req.params.filename));
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.get('/api/projects/:id/scenes/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(
        PROJECTS_DIR,
        path.basename(req.params.id),
        'scenes',
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.get('/api/projects/:id/renders/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(
        PROJECTS_DIR,
        path.basename(req.params.id),
        'renders',
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.get('/api/projects/:id/thumbnails/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(
        PROJECTS_DIR,
        path.basename(req.params.id),
        'thumbnails',
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.get('/api/exports/files/:projectSlug/:categorySlug/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(
        EXPORTS_DIR,
        path.basename(req.params.projectSlug),
        path.basename(req.params.categorySlug),
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  // ============================================================================
  // Long-Form AI Video Studio Routes
  // ============================================================================

  app.get('/api/long-form/system', async (req, res) => {
    try {
      const comfyuiUrl = typeof req.query.comfyuiUrl === 'string' ? req.query.comfyuiUrl : null;
      const ollamaUrl = typeof req.query.ollamaUrl === 'string' ? req.query.ollamaUrl : null;
      const hardware = await detectSystemHardware({ comfyuiUrl, ollamaUrl });
      res.json({
        hardware,
        languages: SUPPORTED_NARRATION_LANGUAGES,
        voices: LONG_FORM_VOICES,
        visualStyles: LONG_FORM_VISUAL_STYLES,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to probe system hardware';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/long-form/projects', (_req, res) => {
    res.json({ projects: longStore.listProjects() });
  });

  app.post('/api/long-form/parse-prompt', (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
    const detected = parseVideoPrompt(prompt);
    res.json({ detected });
  });

  app.post('/api/long-form/voice-preview', async (req, res) => {
    try {
      const validLangs = new Set(SUPPORTED_NARRATION_LANGUAGES.map((l) => l.code));
      const languageCode: NarrationLanguageCode = validLangs.has(req.body?.languageCode)
        ? (req.body.languageCode as NarrationLanguageCode)
        : 'ar';
      const validVoices = new Set(LONG_FORM_VOICES.map((v) => v.name));
      const voiceName: LongFormVoiceName = validVoices.has(req.body?.voiceName)
        ? (req.body.voiceName as LongFormVoiceName)
        : 'Charon';
      const validEmotions = new Set(VOICE_EMOTION_PRESETS.map((e) => e.id));
      const voiceEmotion: VoiceEmotionTone = validEmotions.has(req.body?.voiceEmotion)
        ? (req.body.voiceEmotion as VoiceEmotionTone)
        : 'auto';
      const customText =
        typeof req.body?.text === 'string' && req.body.text.trim()
          ? req.body.text.trim().slice(0, 220)
          : undefined;

      const result = await synthesizeVoicePreviewWav({
        languageCode,
        voiceName,
        voiceEmotion,
        customText,
      });
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('X-Resolved-Emotion', result.resolvedEmotion);
      res.setHeader('Cache-Control', 'no-store');
      res.send(result.wavBuffer);
    } catch (err) {
      res.status(500).json({ error: formatGeminiError(err) });
    }
  });

  app.post('/api/long-form/projects', (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (prompt.length < 10) {
        res.status(400).json({
          error: 'Please enter a descriptive video prompt or idea (at least 10 characters).',
        });
        return;
      }

      const rawTitle =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 140)
          : 'Untitled Long-Form Video';

      const validLangs = new Set(SUPPORTED_NARRATION_LANGUAGES.map((l) => l.code));
      const languageCode = validLangs.has(req.body?.languageCode)
        ? (req.body.languageCode as NarrationLanguageCode)
        : 'en';

      const validVoices = new Set(LONG_FORM_VOICES.map((v) => v.name));
      const voiceName = validVoices.has(req.body?.voiceName)
        ? (req.body.voiceName as LongFormVoiceName)
        : 'Charon';

      const validEmotions = new Set(VOICE_EMOTION_PRESETS.map((e) => e.id));
      const voiceEmotion: VoiceEmotionTone = validEmotions.has(req.body?.voiceEmotion)
        ? (req.body.voiceEmotion as VoiceEmotionTone)
        : 'auto';

      const durationRaw = Number(req.body?.targetDurationMinutes ?? 10);
      const targetDurationMinutes = Number.isFinite(durationRaw)
        ? Math.max(0.5, Math.min(90, Number(durationRaw.toFixed(2))))
        : 10;

      const validStyles = new Set(LONG_FORM_VISUAL_STYLES.map((s) => s.id));
      const visualStyle = validStyles.has(req.body?.visualStyle)
        ? (req.body.visualStyle as LongFormVisualStyle)
        : 'auto';

      const aspectRatio: LongFormAspectRatio =
        req.body?.aspectRatio === '9:16' ? '9:16' : '16:9';

      const resolution: LongFormResolution =
        aspectRatio === '9:16'
          ? '1080x1920'
          : req.body?.resolution === '1280x720'
          ? '1280x720'
          : '1920x1080';

      const validMoods = new Set([
        'auto',
        'none',
        'lofi-warm',
        'cinematic-warm',
        'upbeat-pop',
        'hype-beat',
      ]);
      const bgmMood = validMoods.has(req.body?.bgmMood)
        ? (req.body.bgmMood as LongFormBgmMood)
        : 'auto';

      const researchMode = req.body?.researchMode !== false;
      const burnSubtitles = req.body?.burnSubtitles !== false;
      const shortsMode = Boolean(req.body?.shortsMode);
      const lockVerbatim = Boolean(req.body?.lockVerbatim);
      const comfyuiUrl =
        typeof req.body?.comfyuiUrl === 'string' && /^https?:\/\//i.test(req.body.comfyuiUrl.trim())
          ? req.body.comfyuiUrl.trim()
          : null;
      const ollamaUrl =
        typeof req.body?.ollamaUrl === 'string' && /^https?:\/\//i.test(req.body.ollamaUrl.trim())
          ? req.body.ollamaUrl.trim()
          : null;

      const validRetentionStrategies = new Set(RETENTION_STRATEGIES.map((s) => s.id));
      const retentionStrategy = validRetentionStrategies.has(req.body?.retentionStrategy)
        ? (req.body.retentionStrategy as RetentionStrategyId)
        : 'auto';

      const projectId = `lf_${crypto.randomUUID().slice(0, 8)}`;
      const project = longStore.createProject({
        id: projectId,
        title: rawTitle,
        prompt: prompt.slice(0, 12000),
        languageCode,
        voiceName,
        voiceEmotion,
        targetDurationMinutes,
        visualStyle,
        aspectRatio,
        resolution,
        bgmMood,
        researchMode,
        burnSubtitles,
        shortsMode,
        lockVerbatim,
        comfyuiUrl,
        ollamaUrl,
        retentionStrategy,
      });

      const deferStart = Boolean(req.body?.deferStart);
      if (!deferStart) {
        void startOrResumeLongProject(projectId);
      }

      res.status(201).json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create long-form project';
      res.status(400).json({ error: msg });
    }
  });

  app.get('/api/long-form/projects/:id', (req, res) => {
    const detail = longStore.getProjectDetail(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    res.json(detail);
  });

  app.delete('/api/long-form/projects/:id', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    requestCancelLongProject(existing.id);
    longStore.deleteProject(existing.id);
    try {
      deleteLongProjectWorkspace(existing.id);
      if (existing.exportPack?.exportDir && fs.existsSync(existing.exportPack.exportDir)) {
        fs.rmSync(existing.exportPack.exportDir, { recursive: true, force: true });
      }
    } catch {
      // best effort cleanup
    }
    res.json({ ok: true });
  });

  app.post('/api/long-form/projects/:id/pause', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    requestPauseLongProject(existing.id);
    res.json({ project: longStore.getProject(existing.id) });
  });

  app.post('/api/long-form/projects/:id/resume', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    longStore.updateProject(existing.id, {
      status: 'queued',
      errorMessage: null,
      stageMessage: 'Resuming pipeline from last saved checkpoint...',
    });
    void startOrResumeLongProject(existing.id);
    res.json({ project: longStore.getProject(existing.id) });
  });

  app.post('/api/long-form/projects/:id/cancel', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    requestCancelLongProject(existing.id);
    res.json({ project: longStore.getProject(existing.id) });
  });

  app.post('/api/long-form/projects/:id/assemble', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    longStore.updateProject(existing.id, {
      status: 'assembling',
      errorMessage: null,
      stageMessage: 'Re-assembling edited scenes into final video...',
    });
    void startOrResumeLongProject(existing.id, { assembleOnly: true });
    res.json({ project: longStore.getProject(existing.id) });
  });

  app.post('/api/long-form/projects/:id/generate-caption-images', (req, res) => {
    const existing = longStore.getProject(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Long-form project not found' });
      return;
    }
    longStore.updateProject(existing.id, {
      status: 'producing_visuals',
      currentStage: 'producing_visuals',
      progress: 72,
      errorMessage: null,
      stageMessage: 'Matching real images & smooth transitions to every subtitle caption...',
    });
    void startOrResumeLongProject(existing.id, { refreshCaptionImages: true });
    res.json({ project: longStore.getProject(existing.id) });
  });

  app.post('/api/long-form/projects/:id/comment-strategy', async (req, res) => {
    try {
      const detail = longStore.getProjectDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: 'Long-form project not found' });
        return;
      }
      const { project, chapters } = detail;
      const body = (req.body || {}) as { useAi?: boolean };
      const scriptExcerpt = chapters
        .map((ch) => `## ${ch.title}\n${ch.scriptText || ''}`)
        .join('\n\n')
        .slice(0, 5500);
      const strategy = await generateCommentStrategy({
        title: project.exportPack?.youtubeTitle || project.title,
        description: project.exportPack?.description || project.prompt,
        transcriptText: scriptExcerpt,
        durationSec: project.actualDurationSec || project.targetDurationMinutes * 60,
        categoryName: project.plan?.resolvedVisualStyle ?? project.visualStyle,
        format: 'long-form',
        brief: project.prompt,
        recentChannelQuestions: store.getRecentChannelQuestions(project.id, 40),
        useAi: body.useAi !== false,
      });

      const nextExportPack = project.exportPack
        ? { ...project.exportPack, commentStrategy: strategy }
        : {
            youtubeTitle: project.title,
            alternativeTitles: [project.title],
            description: project.prompt,
            tags: [],
            chaptersText: '',
            thumbnailText: project.title,
            thumbnailEmojis: [],
            commentStrategy: strategy,
            finalVideoUrl: project.finalVideoUrl,
            thumbnailUrl: project.thumbnailUrl,
            srtUrl: null,
            vttUrl: null,
            scriptMdUrl: null,
            metadataJsonUrl: null,
            reportJsonUrl: null,
            exportDir: null,
            fileSizeBytes: 0,
          };

      const updated = longStore.updateProject(project.id, {
        exportPack: nextExportPack,
      });
      res.json({ project: updated, commentStrategy: strategy });
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to generate comment strategy');
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/long-form/projects/:id/regenerate-thumbnail', async (req, res) => {
    try {
      const detail = longStore.getProjectDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: 'Long-form project not found' });
        return;
      }
      const { project } = detail;
      const internalScenes = longStore.listScenesByProject(project.id);
      const body = (req.body || {}) as {
        layout?: ThumbnailLayoutStyle;
        caption?: string;
        badgeText?: string;
        accentWord?: string;
        emojis?: string[];
        fetchStockIfNeeded?: boolean;
      };

      const validLayouts: ThumbnailLayoutStyle[] = [
        'impact-collage',
        'hero-split',
        'cinematic-duo',
        'bold-poster',
      ];
      const layout =
        body.layout && validLayouts.includes(body.layout) ? body.layout : undefined;

      const resolvedStyle =
        project.plan?.resolvedVisualStyle ??
        (project.visualStyle === 'auto' ? 'documentary' : project.visualStyle);

      const durSec = project.actualDurationSec || project.targetDurationMinutes * 60;
      const durLabel =
        durSec < 90
          ? `${Math.round(durSec)} SEC`
          : `${Math.max(1, Math.round(durSec / 60))} MIN`;

      const existingConcepts = project.exportPack?.thumbnailInsights?.concepts || [];
      const caption = (
        body.caption ??
        project.exportPack?.thumbnailInsights?.activeCaption ??
        project.exportPack?.thumbnailText ??
        project.title.split(' ').slice(0, 4).join(' ')
      ).trim();
      const badgeText =
        body.badgeText !== undefined
          ? body.badgeText.trim()
          : project.exportPack?.thumbnailInsights?.activeBadge ??
            project.exportPack?.thumbnailBadge;
      const emojis =
        Array.isArray(body.emojis) && body.emojis.length > 0
          ? body.emojis.map(String)
          : project.exportPack?.thumbnailEmojis?.length
          ? project.exportPack.thumbnailEmojis
          : ['🔥'];

      const thumbRes = await generateHighCtrThumbnail({
        projectId: project.id,
        title: project.exportPack?.youtubeTitle || project.title,
        hookText: caption,
        badgeText,
        accentWord: body.accentWord,
        emojis,
        visualStyle: resolvedStyle,
        languageCode: project.languageCode,
        durationLabel: durLabel,
        aspectRatio: project.aspectRatio,
        resolution: project.resolution,
        layout,
        scenes: internalScenes,
        backgroundVisualPath: internalScenes[0]?.visualAssetPath,
        alternatives: existingConcepts.map((c) => ({
          caption: c.caption,
          badgeText: c.badgeText,
          technique: c.technique,
          rationale: c.rationale,
        })),
        retentionPlan: project.retentionPlan ?? null,
        fetchStockIfNeeded: body.fetchStockIfNeeded !== false,
      });

      // Keep exported thumbnail.jpg in sync so Download button serves the latest cover
      if (project.exportPack?.exportDir && fs.existsSync(project.exportPack.exportDir)) {
        try {
          fs.copyFileSync(
            thumbRes.thumbnailPath,
            path.join(project.exportPack.exportDir, 'thumbnail.jpg')
          );
          const metaPath = path.join(project.exportPack.exportDir, 'youtube-metadata.json');
          if (fs.existsSync(metaPath)) {
            const rawMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
            rawMeta.thumbnailText = thumbRes.insights.activeCaption;
            rawMeta.thumbnailBadge = thumbRes.insights.activeBadge;
            rawMeta.thumbnailEmojis = emojis;
            rawMeta.thumbnailInsights = thumbRes.insights;
            fs.writeFileSync(metaPath, JSON.stringify(rawMeta, null, 2), 'utf-8');
          }
        } catch {
          // non-fatal copy error
        }
      }

      const nextExportPack = project.exportPack
        ? {
            ...project.exportPack,
            thumbnailText: thumbRes.insights.activeCaption,
            thumbnailBadge: thumbRes.insights.activeBadge,
            thumbnailEmojis: emojis,
            thumbnailInsights: thumbRes.insights,
          }
        : undefined;

      const updated = longStore.updateProject(project.id, {
        thumbnailPath: thumbRes.thumbnailPath,
        thumbnailUrl: thumbRes.thumbnailUrl,
        ...(nextExportPack ? { exportPack: nextExportPack } : {}),
      });

      res.json({
        project: updated,
        thumbnailUrl: thumbRes.thumbnailUrl,
        insights: thumbRes.insights,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to regenerate thumbnail';
      res.status(500).json({ error: msg });
    }
  });

  // Audience Retention Engine routes
  app.post('/api/long-form/projects/:id/retention-plan', async (req, res) => {
    try {
      const project = longStore.getProject(req.params.id);
      if (!project) {
        res.status(404).json({ error: 'Long-form project not found' });
        return;
      }
      const requestedStrategy = req.body?.retentionStrategy as RetentionStrategyId | undefined;
      const validStrategies = new Set(RETENTION_STRATEGIES.map((s) => s.id));
      const strategyToUse =
        requestedStrategy && validStrategies.has(requestedStrategy)
          ? requestedStrategy
          : project.retentionStrategy ?? 'auto';

      const learningReport = analyzeRetentionLearnings(
        longStore.listRetentionAnalytics(),
        store.getGrowthWorkspace().retention
      );
      const retentionPlan = await generateRetentionPlan({
        project: { ...project, retentionStrategy: strategyToUse },
        plan: project.plan,
        research: project.research,
        learningReport,
        useAi: req.body?.useAi !== false,
      });
      const updated = longStore.updateProject(project.id, {
        retentionStrategy: strategyToUse,
        retentionPlan,
      });
      res.json({ project: updated, retentionPlan });
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to generate retention plan');
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/long-form/projects/:id/retention-score', (req, res) => {
    try {
      const detail = longStore.getProjectDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: 'Long-form project not found' });
        return;
      }
      const evalResult = evaluateAllScenesRetention(
        detail.scenes,
        detail.project.retentionPlan
      );
      for (const [sceneId, score] of evalResult.scores.entries()) {
        longStore.updateScene(sceneId, { retentionScore: score });
      }
      longStore.updateProject(detail.project.id, {
        retentionSummary: evalResult.summary,
      });
      res.json(longStore.getProjectDetail(detail.project.id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to score scenes for retention';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/long-form/scenes/:sceneId/optimize-retention', async (req, res) => {
    try {
      const scene = longStore.getScene(req.params.sceneId);
      if (!scene) {
        res.status(404).json({ error: 'Scene not found' });
        return;
      }
      const project = longStore.getProject(scene.projectId);
      if (!project) {
        res.status(404).json({ error: 'Parent project not found' });
        return;
      }
      const allScenes = longStore.listScenesByProject(project.id);
      const idx = allScenes.findIndex((s) => s.id === scene.id);
      const nextScene = idx >= 0 && idx < allScenes.length - 1 ? allScenes[idx + 1] : null;

      const improved = await optimizeWeakSceneForRetention({
        project,
        scene,
        nextScene,
        retentionPlan: project.retentionPlan,
      });

      // Updating narration invalidates audio/render so re-assembly uses the improved voiceover cleanly
      const narrationChanged = improved.narrationText.trim() !== scene.narrationText.trim();
      longStore.updateScene(scene.id, {
        narrationText: improved.narrationText,
        subtitleText: improved.narrationText,
        headline: improved.headline,
        subtext: improved.subtext,
        visualMethod: improved.visualMethod,
        cameraMotion: improved.cameraMotion,
        transition: improved.transition,
        audioStatus: narrationChanged ? 'pending' : scene.audioStatus,
        visualStatus: 'pending',
        renderStatus: 'pending',
      });

      const refreshedScenes = longStore.listScenesByProject(project.id);
      const evalResult = evaluateAllScenesRetention(refreshedScenes, project.retentionPlan);
      for (const [scId, score] of evalResult.scores.entries()) {
        longStore.updateScene(scId, { retentionScore: score });
      }
      longStore.updateProject(project.id, { retentionSummary: evalResult.summary });
      res.json(longStore.getProjectDetail(project.id));
    } catch (err) {
      const msg =
        formatGeminiError(err) ||
        (err instanceof Error ? err.message : 'Failed to optimize scene retention');
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/long-form/retention-learnings', (_req, res) => {
    const report = analyzeRetentionLearnings(
      longStore.listRetentionAnalytics(),
      store.getGrowthWorkspace().retention
    );
    res.json({ report });
  });

  app.post('/api/long-form/retention-learnings', (req, res) => {
    try {
      const body = (req.body || {}) as Partial<RetentionAnalyticsEntry>;
      const videoTitle = typeof body.videoTitle === 'string' ? body.videoTitle.trim() : '';
      if (!videoTitle) {
        res.status(400).json({ error: 'Enter the published video title.' });
        return;
      }
      const validFormats = new Set(['long-form', 'shorts', 'gaming', 'ugc']);
      const format = validFormats.has(String(body.format))
        ? (body.format as RetentionAnalyticsEntry['format'])
        : 'long-form';
      const validStrategies = new Set(
        RETENTION_STRATEGIES.map((s) => s.id).filter((id): id is Exclude<typeof id, 'auto'> => id !== 'auto')
      );
      const strategyId =
        body.strategyId && validStrategies.has(body.strategyId)
          ? body.strategyId
          : 'documentary';
      const entry: RetentionAnalyticsEntry = {
        id: `ra_${crypto.randomUUID().slice(0, 8)}`,
        recordedAt: new Date().toISOString(),
        videoTitle: videoTitle.slice(0, 140),
        projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
        format,
        strategyId,
        durationSec: Math.max(5, Number(body.durationSec) || 480),
        avgViewDurationSec: Math.max(0, Number(body.avgViewDurationSec) || 0),
        avgPercentageViewed: Math.max(0, Math.min(100, Number(body.avgPercentageViewed) || 0)),
        firstSecondsDropOffPct: Math.max(0, Math.min(100, Number(body.firstSecondsDropOffPct) || 0)),
        rewatchMoment: typeof body.rewatchMoment === 'string' ? body.rewatchMoment.trim() : undefined,
        explanationDropNote:
          typeof body.explanationDropNote === 'string' ? body.explanationDropNote.trim() : undefined,
        shares: Math.max(0, Math.round(Number(body.shares) || 0)),
        comments: Math.max(0, Math.round(Number(body.comments) || 0)),
        notes: typeof body.notes === 'string' ? body.notes.trim() : undefined,
      };
      const entries = longStore.addRetentionAnalyticsEntry(entry);
      const report = analyzeRetentionLearnings(entries, store.getGrowthWorkspace().retention);
      res.status(201).json({ entry, report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to log retention analytics';
      res.status(400).json({ error: msg });
    }
  });

  app.delete('/api/long-form/retention-learnings/:entryId', (req, res) => {
    const entries = longStore.deleteRetentionAnalyticsEntry(req.params.entryId);
    const report = analyzeRetentionLearnings(entries, store.getGrowthWorkspace().retention);
    res.json({ report });
  });

  app.post(
    '/api/long-form/projects/:id/assets',
    longAssetUpload.array('files', 16),
    (req, res) => {
      try {
        const project = longStore.getProject(req.params.id);
        if (!project) {
          res.status(404).json({ error: 'Long-form project not found' });
          return;
        }
        const files = (req.files as Express.Multer.File[]) || [];
        if (files.length === 0) {
          res.status(400).json({ error: 'No asset files uploaded.' });
          return;
        }

        const assetsDir = resolveSafePath(LONG_PROJECTS_DIR, project.id, 'user_assets');
        fs.mkdirSync(assetsDir, { recursive: true });

        const created = files.map((file) => {
          const ext = path.extname(file.originalname).toLowerCase();
          const kind: 'image' | 'video' = ['.mp4', '.mov', '.mkv'].includes(ext) ? 'video' : 'image';
          const assetId = `lfa_${crypto.randomUUID().slice(0, 8)}`;
          const storedName = `${assetId}${ext}`;
          const destPath = resolveSafePath(assetsDir, storedName);
          const srcPath = resolveSafePath(UPLOADS_DIR, path.basename(file.filename));
          fs.renameSync(srcPath, destPath);

          return longStore.createAsset({
            id: assetId,
            projectId: project.id,
            filename: storedName,
            originalName: file.originalname,
            kind,
            mimeType: file.mimetype,
            filePath: destPath,
            url: `/api/long-form/files/${encodeURIComponent(
              project.id
            )}/user_assets/${encodeURIComponent(storedName)}`,
            createdAt: new Date().toISOString(),
          });
        });

        res.status(201).json({
          assets: created.map(({ filePath: _fp, ...pub }) => pub),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Asset upload failed';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.patch('/api/long-form/scenes/:sceneId', (req, res) => {
    const existing = longStore.getScene(req.params.sceneId);
    if (!existing) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }

    const body = req.body as Partial<{
      narrationText: string;
      subtitleText: string;
      headline: string;
      subtext: string;
      visualPrompt: string;
      visualMethod: VisualAssetMethod;
      cameraMotion: LongFormCameraMotion;
      userAssetId: string | null;
    }>;

    const patch: Parameters<typeof longStore.updateScene>[1] = {};
    let audioDirty = false;
    let visualDirty = false;

    if (typeof body.narrationText === 'string' && body.narrationText.trim()) {
      const next = body.narrationText.trim();
      if (next !== existing.narrationText) {
        patch.narrationText = next;
        if (body.subtitleText === undefined) {
          patch.subtitleText = next;
        }
        audioDirty = true;
      }
    }
    if (typeof body.subtitleText === 'string' && body.subtitleText.trim()) {
      patch.subtitleText = body.subtitleText.trim();
    }
    if (typeof body.headline === 'string') {
      patch.headline = body.headline.trim();
      visualDirty = true;
    }
    if (typeof body.subtext === 'string') {
      patch.subtext = body.subtext.trim();
      visualDirty = true;
    }
    if (typeof body.visualPrompt === 'string') {
      patch.visualPrompt = body.visualPrompt.trim();
      visualDirty = true;
    }
    if (body.visualMethod) {
      patch.visualMethod = body.visualMethod;
      visualDirty = true;
    }
    if (body.cameraMotion) {
      patch.cameraMotion = body.cameraMotion;
      patch.renderStatus = 'pending';
    }
    if (body.userAssetId !== undefined) {
      patch.userAssetId = body.userAssetId;
      if (body.userAssetId) {
        patch.visualMethod = 'user-asset';
      }
      visualDirty = true;
    }

    if (audioDirty) {
      patch.audioStatus = 'pending';
      patch.renderStatus = 'pending';
    }
    if (visualDirty) {
      patch.visualStatus = 'pending';
      patch.renderStatus = 'pending';
    }

    const updated = longStore.updateScene(existing.id, patch);
    if (!updated) {
      res.status(404).json({ error: 'Scene not found' });
      return;
    }
    const { audioPath: _ap, visualAssetPath: _vap, renderPath: _rp, ...pub } = updated;
    res.json({ scene: pub });
  });

  app.post('/api/long-form/scenes/:sceneId/regenerate', async (req, res) => {
    try {
      const regenAudio = Boolean(req.body?.regenAudio);
      const regenVisual = bodyFlagOrDefault(req.body?.regenVisual, true);
      const updated = await regenerateSingleScene({
        sceneId: req.params.sceneId,
        regenAudio,
        regenVisual,
      });
      const { audioPath: _ap, visualAssetPath: _vap, renderPath: _rp, ...pub } = updated;
      res.json({ scene: pub });
    } catch (err) {
      const msg = formatGeminiError(err) || (err instanceof Error ? err.message : 'Scene regeneration failed');
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/long-form/files/:projectId/:folder/:filename', (req, res) => {
    try {
      const allowedFolders = new Set([
        'audio',
        'visuals',
        'scene_renders',
        'chapters',
        'master',
        'thumbnails',
        'user_assets',
      ]);
      const folder = path.basename(req.params.folder);
      if (!allowedFolders.has(folder)) {
        res.status(403).end();
        return;
      }
      const filePath = resolveSafePath(
        LONG_PROJECTS_DIR,
        path.basename(req.params.projectId),
        folder,
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  app.get('/api/long-form/exports/:folder/:filename', (req, res) => {
    try {
      const filePath = resolveSafePath(
        LONG_EXPORTS_DIR,
        path.basename(req.params.folder),
        path.basename(req.params.filename)
      );
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      sendMediaFileWithRangeCap(req, res, filePath);
    } catch {
      res.status(403).end();
    }
  });

  // API error handler (e.g. Multer upload validation errors)
  app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(400).json({ error: err.message || 'Request failed' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const hmrEnabled = process.env.DISABLE_HMR === 'false';
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrEnabled ? undefined : false,
        watch: hmrEnabled ? {} : null,
      },
      appType: 'spa',
    });
    vitePromise.catch((err) => {
      console.error('Vite middleware initialization failed:', err);
    });
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`ClipForge Local Studio listening on http://${HOST}:${PORT}`);
  });
  server.on('error', (err) => {
    console.error(`Failed to bind server on ${HOST}:${PORT}:`, err);
    process.exit(1);
  });
}

function bodyFlagOrDefault(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

startServer();
