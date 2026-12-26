import { AlertCircle, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Sidebar, type StudioPage } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ClipEditorPage } from './pages/ClipEditorPage';
import { ContentAnalysisPage } from './pages/ContentAnalysisPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExportLibraryPage } from './pages/ExportLibraryPage';
import { GrowthHubPage } from './pages/GrowthHubPage';
import { HighlightsPage } from './pages/HighlightsPage';
import { LongFormStudioPage } from './pages/LongFormStudioPage';
import { NewVideoPage } from './pages/NewVideoPage';
import { SettingsPage } from './pages/SettingsPage';
import { uploadProjectLogoAsset } from './utils/uploadLogo';
import { uploadVideoInChunks } from './utils/uploadVideo';
import type {
  AudioAssetRecord,
  BriefComplianceAudit,
  CategoryConfig,
  EditingProfileId,
  EditingProfileSpec,
  ExportRecord,
  HighlightRecord,
  LogoPosition,
  ProjectRecord,
  StudioSettings,
} from './types/studio';

interface SamplePresetInfo {
  id: 'business_podcast_en' | 'tech_tutorial_fr' | 'motivation_ar';
  title: string;
  languageLabel: string;
  categoryHint: string;
}

async function parseJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const raw = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const serverErr = parsed && typeof parsed.error === 'string' ? parsed.error : null;
    if (res.status === 429) {
      throw new Error(
        serverErr || 'Too many requests right now (HTTP 429). Please wait a few seconds and retry.'
      );
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      throw new Error(
        serverErr || 'Server gateway timed out or restarted while processing. Please retry.'
      );
    }
    throw new Error(serverErr || `${fallbackError} (HTTP ${res.status})`);
  }
  if (!parsed) {
    const looksHtml = raw.trimStart().startsWith('<');
    throw new Error(
      looksHtml
        ? `${fallbackError}: server returned an HTML page instead of JSON (HTTP ${res.status}).`
        : `${fallbackError}: empty or invalid JSON response (HTTP ${res.status}).`
    );
  }
  return parsed as T;
}

async function fetchWithTransientRetry(
  url: string,
  init?: RequestInit,
  maxRetries = 4
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, init);
    if (
      (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
      attempt < maxRetries
    ) {
      const retryAfterSec = Number(res.headers.get('Retry-After'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(20000, retryAfterSec * 1000)
          : Math.min(15000, 2200 * Math.pow(1.65, attempt));
      attempt++;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return res;
  }
}

async function pollUntilDone<T extends { status?: string; error?: string }>(
  statusUrl: string,
  activeStates: string[],
  fallbackError: string,
  intervalMs = 4500,
  maxWaitMs = 10 * 60 * 1000
): Promise<T> {
  const deadline = Date.now() + maxWaitMs;
  let transientErrors = 0;
  let nextDelayMs = intervalMs;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, nextDelayMs));
    let res: Response;
    try {
      res = await fetch(statusUrl);
    } catch {
      transientErrors++;
      if (transientErrors >= 8) {
        throw new Error(`${fallbackError}: lost connection while checking status.`);
      }
      nextDelayMs = Math.min(20000, intervalMs * (1 + transientErrors));
      continue;
    }

    if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
      transientErrors++;
      if (transientErrors >= 10) {
        return parseJsonResponse<T>(res, fallbackError);
      }
      const retryAfterSec = Number(res.headers.get('Retry-After'));
      nextDelayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(25000, retryAfterSec * 1000)
          : Math.min(20000, 5000 + transientErrors * 3000);
      continue;
    }

    transientErrors = 0;
    nextDelayMs = intervalMs;

    const data = await parseJsonResponse<T>(res, fallbackError);
    if (data.status === 'error') {
      throw new Error(data.error || fallbackError);
    }
    if (!data.status || !activeStates.includes(data.status)) {
      return data;
    }
  }
  throw new Error('Processing took too long. Please refresh or check the highlight status.');
}

export default function App() {
  const [activePage, setActivePage] = useState<StudioPage>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [highlights, setHighlights] = useState<HighlightRecord[]>([]);
  const [exportsList, setExportsList] = useState<ExportRecord[]>([]);
  const [audioAssets, setAudioAssets] = useState<AudioAssetRecord[]>([]);
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [builtinCategories, setBuiltinCategories] = useState<CategoryConfig[]>([]);
  const [editingProfiles, setEditingProfiles] = useState<EditingProfileSpec[]>([]);
  const [samplePresets, setSamplePresets] = useState<SamplePresetInfo[]>([]);

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);
  const [draftBrief, setDraftBrief] = useState<{
    nonce: number;
    title?: string;
    brief: string;
  } | null>(null);
  const [draftLongSeed, setDraftLongSeed] = useState<{
    nonce: number;
    title: string;
    prompt: string;
    targetMinutes?: number;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchBootstrap = useCallback(async () => {
    try {
      const res = await fetchWithTransientRetry('/api/bootstrap', undefined, 2);
      const data = await parseJsonResponse<{
        projects?: ProjectRecord[];
        highlights?: HighlightRecord[];
        exports?: ExportRecord[];
        audioAssets?: AudioAssetRecord[];
        settings?: StudioSettings | null;
        builtinCategories?: CategoryConfig[];
        editingProfiles?: EditingProfileSpec[];
        samplePresets?: SamplePresetInfo[];
      }>(res, 'Failed to load studio workspace');
      setProjects(data.projects ?? []);
      setHighlights(data.highlights ?? []);
      setExportsList(data.exports ?? []);
      setAudioAssets(data.audioAssets ?? []);
      setSettings(data.settings ?? null);
      setBuiltinCategories(data.builtinCategories ?? []);
      setEditingProfiles(data.editingProfiles ?? []);
      setSamplePresets(data.samplePresets ?? []);

      setActiveProjectId((prev) => {
        if (prev && (data.projects ?? []).some((p: ProjectRecord) => p.id === prev)) {
          return prev;
        }
        return data.projects?.[0]?.id ?? null;
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to reach studio server');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBootstrap();
  }, [fetchBootstrap]);

  // Poll while any project is processing
  const hasProcessing = projects.some((p) => p.status === 'processing');
  useEffect(() => {
    if (!hasProcessing) return;
    const timer = setInterval(() => {
      void fetchBootstrap();
    }, 5000);
    return () => clearInterval(timer);
  }, [hasProcessing, fetchBootstrap]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId]
  );

  const allCategories = useMemo(
    () => [...builtinCategories, ...(settings?.customCategories ?? [])],
    [builtinCategories, settings?.customCategories]
  );

  const handleProjectCreated = (project: ProjectRecord) => {
    setProjects((prev) => [project, ...prev]);
    setActiveProjectId(project.id);
    setErrorBanner(null);
  };

  const handleDeleteProject = async (id: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      setErrorBanner('Failed to delete project');
      return;
    }
    setProjects((prev) => prev.filter((p) => p.id !== id));
    setHighlights((prev) => prev.filter((h) => h.projectId !== id));
    setExportsList((prev) => prev.filter((e) => e.projectId !== id));
    if (activeProjectId === id) {
      setActiveProjectId(null);
    }
  };

  const handleOverrideAnalysis = async (
    projectId: string,
    primaryCategoryId: string,
    recommendedProfile: EditingProfileId,
    brief?: string
  ) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/analysis`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ primaryCategoryId, recommendedProfile, brief }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || 'Failed to update category');
      return;
    }
    setProjects((prev) =>
      prev.map((p) =>
        p.id === projectId
          ? {
              ...p,
              analysis: data.analysis,
              brief: data.brief !== undefined ? data.brief : p.brief,
            }
          : p
      )
    );
  };

  const handleReanalyzeHighlights = async (projectId: string) => {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/reanalyze-highlights`,
      { method: 'POST' }
    );
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || 'Failed to re-score highlights');
      return;
    }
    setHighlights((prev) => [
      ...prev.filter((h) => h.projectId !== projectId),
      ...(data.highlights ?? []),
    ]);
  };

  const handleRetryProject = async (projectId: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/retry`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || 'Failed to retry pipeline');
      return;
    }
    if (data.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project : p)));
    }
  };

  const handleSaveHighlight = async (
    id: string,
    patch: Partial<HighlightRecord>
  ): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(`/api/highlights/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await parseJsonResponse<{ highlight: HighlightRecord }>(
        res,
        'Failed to save highlight edits'
      );
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight : h)));
      return data.highlight;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save highlight edits';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleUpdateHighlightStatus = async (
    id: string,
    status: HighlightRecord['status']
  ) => {
    await handleSaveHighlight(id, { status });
  };

  const handleRegenerateThumbnail = async (
    id: string,
    overrides?: Partial<HighlightRecord>
  ): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/regenerate-thumbnail`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(overrides ?? {}),
        }
      );
      const data = await parseJsonResponse<{ highlight: HighlightRecord }>(
        res,
        'Failed to regenerate highlight thumbnail'
      );
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight : h)));
      return data.highlight;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to regenerate highlight thumbnail';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleAiCameraTrack = async (id: string): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/ai-camera-track`,
        {
          method: 'POST',
        }
      );
      const data = await parseJsonResponse<{ highlight: HighlightRecord }>(
        res,
        'Failed to run AI subject & camera focus tracking'
      );
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight : h)));
      return data.highlight;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to run AI subject & camera focus tracking';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleRenderClip = async (id: string) => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(`/api/highlights/${encodeURIComponent(id)}/render`, {
        method: 'POST',
      });
      let data = await parseJsonResponse<{
        status?: string;
        highlight?: HighlightRecord;
        error?: string;
      }>(res, 'Failed to render clip');
      if (res.status === 202 || data.status === 'rendering' || !data.highlight) {
        data = await pollUntilDone<{
          status?: string;
          highlight?: HighlightRecord;
          error?: string;
        }>(
          `/api/highlights/${encodeURIComponent(id)}/render-status`,
          ['rendering'],
          'Failed to render clip'
        );
      }
      if (!data.highlight) {
        throw new Error('Render finished without returning highlight metadata.');
      }
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight! : h)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to render clip';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleAutoHealClip = async (id: string) => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(`/api/highlights/${encodeURIComponent(id)}/auto-heal`, {
        method: 'POST',
      });
      let data = await parseJsonResponse<{
        status?: string;
        highlight?: HighlightRecord;
        error?: string;
      }>(res, 'Failed to auto-regenerate clip');
      if (res.status === 202 || data.status === 'rendering' || !data.highlight) {
        data = await pollUntilDone<{
          status?: string;
          highlight?: HighlightRecord;
          error?: string;
        }>(
          `/api/highlights/${encodeURIComponent(id)}/render-status`,
          ['rendering'],
          'Failed to auto-regenerate clip'
        );
      }
      if (!data.highlight) {
        throw new Error('Auto-regeneration finished without returning highlight metadata.');
      }
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight! : h)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to auto-regenerate clip';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleExportClip = async (id: string) => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(`/api/highlights/${encodeURIComponent(id)}/export`, {
        method: 'POST',
      });
      let data = await parseJsonResponse<{
        status?: string;
        highlight?: HighlightRecord;
        exportRecord?: ExportRecord;
        error?: string;
      }>(res, 'Failed to export clip');
      if (res.status === 202 || data.status === 'exporting') {
        data = await pollUntilDone<{
          status?: string;
          highlight?: HighlightRecord;
          exportRecord?: ExportRecord;
          error?: string;
        }>(
          `/api/highlights/${encodeURIComponent(id)}/export-status`,
          ['exporting'],
          'Failed to export clip'
        );
      }
      if (data.highlight) {
        setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight! : h)));
      }
      if (data.exportRecord) {
        setExportsList((prev) => [data.exportRecord!, ...prev]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export clip';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleBatchExport = async (highlightIds: string[]) => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry('/api/exports/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ highlightIds }),
      });
      await parseJsonResponse(res, 'Batch export failed');
      await fetchBootstrap();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Batch export failed';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleComplianceAudit = async (id: string): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/compliance-audit`,
        {
          method: 'POST',
        }
      );
      let data = await parseJsonResponse<{
        status?: string;
        highlight?: HighlightRecord;
        complianceAudit?: BriefComplianceAudit;
        error?: string;
      }>(res, 'Failed to run AI compliance audit');
      if (res.status === 202 || data.status === 'auditing' || !data.highlight) {
        data = await pollUntilDone<{
          status?: string;
          highlight?: HighlightRecord;
          complianceAudit?: BriefComplianceAudit;
          error?: string;
        }>(
          `/api/highlights/${encodeURIComponent(id)}/compliance-audit-status`,
          ['auditing'],
          'Failed to run AI compliance audit'
        );
      }
      if (!data.highlight) {
        throw new Error('Compliance audit finished without returning highlight metadata.');
      }
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight! : h)));
      return data.highlight;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to run AI compliance audit';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleGenerateAbVariants = async (id: string): Promise<HighlightRecord[]> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/ab-variants`,
        {
          method: 'POST',
        }
      );
      let data = await parseJsonResponse<{
        status?: string;
        variants?: HighlightRecord[];
        error?: string;
      }>(res, 'Failed to generate A/B hook variants');
      if (res.status === 202 || data.status === 'generating') {
        data = await pollUntilDone<{
          status?: string;
          variants?: HighlightRecord[];
          error?: string;
        }>(
          `/api/highlights/${encodeURIComponent(id)}/ab-variants-status`,
          ['generating'],
          'Failed to generate A/B hook variants'
        );
      }
      const variants = data.variants ?? [];
      if (variants.length > 0) {
        setHighlights((prev) => {
          const ids = new Set(variants.map((v) => v.id));
          return [...prev.filter((h) => !ids.has(h.id)), ...variants];
        });
      }
      return variants;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate A/B hook variants';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleRefreshYoutubeIntel = async (
    id: string,
    opts?: { optimizeWithAi?: boolean; refreshEdl?: boolean }
  ): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/youtube-intel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts ?? {}),
        }
      );
      const data = await parseJsonResponse<{ highlight: HighlightRecord }>(
        res,
        'Failed to evaluate YouTube intelligence'
      );
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight : h)));
      return data.highlight;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to evaluate YouTube intelligence';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleGenerateCommentStrategy = async (
    id: string,
    opts?: { useAi?: boolean }
  ): Promise<HighlightRecord> => {
    setErrorBanner(null);
    try {
      const res = await fetchWithTransientRetry(
        `/api/highlights/${encodeURIComponent(id)}/comment-strategy`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts ?? {}),
        }
      );
      const data = await parseJsonResponse<{ highlight: HighlightRecord }>(
        res,
        'Failed to generate comment strategy'
      );
      setHighlights((prev) => prev.map((h) => (h.id === id ? data.highlight : h)));
      return data.highlight;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to generate comment strategy';
      setErrorBanner(msg);
      throw err;
    }
  };

  const handleUploadAudioAsset = async (formData: FormData): Promise<AudioAssetRecord> => {
    setErrorBanner(null);
    const res = await fetch('/api/audio-library', {
      method: 'POST',
      body: formData,
    });
    const data = await parseJsonResponse<{ asset: AudioAssetRecord }>(
      res,
      'Failed to upload audio asset'
    );
    setAudioAssets((prev) => [data.asset, ...prev]);
    return data.asset;
  };

  const handleDeleteAudioAsset = async (id: string): Promise<void> => {
    const res = await fetch(`/api/audio-library/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      setErrorBanner('Failed to delete audio asset');
      return;
    }
    setAudioAssets((prev) => prev.filter((a) => a.id !== id));
  };

  const handleSaveSettings = async (next: StudioSettings) => {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || 'Failed to save settings');
      return;
    }
    setSettings(data.settings);
  };

  const handleAttachLocalVideo = async (projectId: string, file: File) => {
    try {
      const project = await uploadVideoInChunks({
        file,
        attachProjectId: projectId,
      });
      setProjects((prev) => prev.map((p) => (p.id === projectId ? project : p)));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to attach video');
    }
  };

  const handleRetryYouTubeDownload = async (projectId: string, cookie: string) => {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/retry-youtube-download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookie }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || 'Failed to download YouTube MP4');
      return;
    }
    if (data.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project : p)));
    }
  };

  const handleUploadProjectLogo = async (
    projectId: string,
    file: File,
    opts?: { position?: LogoPosition; sizePct?: number; opacity?: number }
  ) => {
    setErrorBanner(null);
    const data = await uploadProjectLogoAsset({
      projectId,
      file,
      position: opts?.position,
      sizePct: opts?.sizePct,
      opacity: opts?.opacity,
    });
    if (data.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project! : p)));
    }
    if (Array.isArray(data.highlights)) {
      setHighlights((prev) => [
        ...prev.filter((h) => h.projectId !== projectId),
        ...data.highlights!,
      ]);
    }
  };

  const handleUpdateProjectLogo = async (
    projectId: string,
    patch: { position?: LogoPosition; sizePct?: number; opacity?: number }
  ) => {
    setErrorBanner(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/logo`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await parseJsonResponse<{ project?: ProjectRecord; highlights?: HighlightRecord[] }>(
      res,
      'Failed to update project logo settings'
    );
    if (data.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project! : p)));
    }
    if (Array.isArray(data.highlights)) {
      setHighlights((prev) => [
        ...prev.filter((h) => h.projectId !== projectId),
        ...data.highlights!,
      ]);
    }
  };

  const handleRemoveProjectLogo = async (projectId: string) => {
    setErrorBanner(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/logo`, {
      method: 'DELETE',
    });
    const data = await parseJsonResponse<{ project?: ProjectRecord; highlights?: HighlightRecord[] }>(
      res,
      'Failed to remove project logo'
    );
    if (data.project) {
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project! : p)));
    }
    if (Array.isArray(data.highlights)) {
      setHighlights((prev) => [
        ...prev.filter((h) => h.projectId !== projectId),
        ...data.highlights!,
      ]);
    }
  };

  return (
    <div className="flex min-h-screen bg-[#0B1120] text-slate-100">
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        counts={{
          projects: projects.length,
          highlights: highlights.length,
          exports: exportsList.length,
        }}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activePage={activePage}
          projects={projects}
          activeProjectId={activeProject?.id ?? null}
          onSelectProject={(id) => {
            setActiveProjectId(id);
            setSelectedHighlightId(null);
          }}
          onNewVideo={() => setActivePage('new-video')}
          onOpenMobileNav={() => setMobileNavOpen(true)}
        />

        {errorBanner && (
          <div className="flex items-center justify-between gap-4 border-b border-rose-500/30 bg-rose-500/10 px-6 py-3 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded p-1 text-rose-300 hover:bg-rose-500/20"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="mx-auto max-w-6xl p-8 space-y-4">
              <div className="h-8 w-64 animate-pulse rounded bg-slate-800" />
              <div className="grid grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-800/60" />
                ))}
              </div>
            </div>
          ) : (
            <>
              {activePage === 'dashboard' && (
                <DashboardPage
                  projects={projects}
                  highlights={highlights}
                  exportsList={exportsList}
                  onSelectProject={(id) => {
                    setActiveProjectId(id);
                    setSelectedHighlightId(null);
                  }}
                  onNavigate={setActivePage}
                  onRetryProject={handleRetryProject}
                  onDeleteProject={handleDeleteProject}
                />
              )}

              {activePage === 'new-video' && (
                <NewVideoPage
                  samplePresets={samplePresets}
                  activeProject={activeProject}
                  draftBrief={draftBrief}
                  onProjectCreated={handleProjectCreated}
                  onRetryProject={handleRetryProject}
                  onNavigate={setActivePage}
                  onError={setErrorBanner}
                />
              )}

              {activePage === 'long-form' && (
                <LongFormStudioPage
                  onError={setErrorBanner}
                  draftSeed={draftLongSeed}
                />
              )}

              {activePage === 'growth-hub' && (
                <GrowthHubPage
                  onNavigate={setActivePage}
                  onError={setErrorBanner}
                  onLaunchShortBrief={(title, brief) => {
                    setDraftBrief({ nonce: Date.now(), title, brief });
                    setActivePage('new-video');
                  }}
                  onLaunchLongForm={(title, prompt, targetMinutes) => {
                    setDraftLongSeed({ nonce: Date.now(), title, prompt, targetMinutes });
                    setActivePage('long-form');
                  }}
                />
              )}

              {activePage === 'analysis' && (
                <ContentAnalysisPage
                  project={activeProject}
                  categories={allCategories}
                  editingProfiles={editingProfiles}
                  onOverrideAnalysis={handleOverrideAnalysis}
                  onReanalyzeHighlights={handleReanalyzeHighlights}
                  onRetryProject={handleRetryProject}
                  onNavigate={setActivePage}
                />
              )}

              {activePage === 'highlights' && (
                <HighlightsPage
                  project={activeProject}
                  highlights={highlights}
                  onUpdateHighlightStatus={handleUpdateHighlightStatus}
                  onRegenerateThumbnail={handleRegenerateThumbnail}
                  onGenerateAbVariants={handleGenerateAbVariants}
                  onOpenInEditor={(id) => {
                    setSelectedHighlightId(id);
                    setActivePage('editor');
                  }}
                  onBatchExport={handleBatchExport}
                  onRefreshWorkspace={fetchBootstrap}
                  onNavigate={setActivePage}
                />
              )}

              {activePage === 'editor' && (
                <ClipEditorPage
                  project={activeProject}
                  highlights={highlights}
                  selectedHighlightId={selectedHighlightId}
                  editingProfiles={editingProfiles}
                  audioAssets={audioAssets}
                  ctaOverlayText={settings?.ctaOverlayText}
                  onSelectHighlight={setSelectedHighlightId}
                  onSaveHighlight={handleSaveHighlight}
                  onRegenerateThumbnail={handleRegenerateThumbnail}
                  onAiCameraTrack={handleAiCameraTrack}
                  onRenderClip={handleRenderClip}
                  onAutoHealClip={handleAutoHealClip}
                  onComplianceAudit={handleComplianceAudit}
                  onRefreshYoutubeIntel={handleRefreshYoutubeIntel}
                  onGenerateCommentStrategy={handleGenerateCommentStrategy}
                  onGenerateAbVariants={handleGenerateAbVariants}
                  onExportClip={handleExportClip}
                  onAttachLocalVideo={handleAttachLocalVideo}
                  onRetryYouTubeDownload={handleRetryYouTubeDownload}
                  onUploadProjectLogo={handleUploadProjectLogo}
                  onUpdateProjectLogo={handleUpdateProjectLogo}
                  onRemoveProjectLogo={handleRemoveProjectLogo}
                  onNavigate={setActivePage}
                />
              )}

              {activePage === 'exports' && (
                <ExportLibraryPage exportsList={exportsList} />
              )}

              {activePage === 'settings' && settings && (
                <SettingsPage
                  settings={settings}
                  builtinCategories={builtinCategories}
                  editingProfiles={editingProfiles}
                  audioAssets={audioAssets}
                  onUploadAudioAsset={handleUploadAudioAsset}
                  onDeleteAudioAsset={handleDeleteAudioAsset}
                  onSaveSettings={handleSaveSettings}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
