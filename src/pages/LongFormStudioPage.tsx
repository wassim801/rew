import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Film,
  HardDrive,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LONG_FORM_VISUAL_STYLES,
  LONG_FORM_VOICES,
  RETENTION_STRATEGIES,
  SUPPORTED_NARRATION_LANGUAGES,
  VOICE_EMOTION_PRESETS,
  type LongFormAspectRatio,
  type LongFormBgmMood,
  type LongFormCameraMotion,
  type LongFormProject,
  type LongFormProjectDetail,
  type LongFormResolution,
  type LongFormScene,
  type LongFormVisualStyle,
  type LongFormVoiceName,
  type NarrationLanguageCode,
  type ParsedPromptDetection,
  type RetentionStrategyId,
  type SystemHardwareStats,
  type ThumbnailLayoutStyle,
  type VisualAssetMethod,
  type VoiceEmotionTone,
} from '../types/longForm';
import { downloadFileSafely } from '../utils/downloadFile';
import { CommentStrategyPanel } from '../components/CommentStrategyPanel';
import { RetentionEnginePanel } from '../components/RetentionEnginePanel';

interface LongFormStudioPageProps {
  onError: (msg: string | null) => void;
  draftSeed?: { nonce: number; title: string; prompt: string; targetMinutes?: number } | null;
}

const DURATION_PRESETS = [
  { label: '30s', minutes: 0.5 },
  { label: '60s', minutes: 1 },
  { label: '2m Test', minutes: 2 },
  { label: '5 min', minutes: 5 },
  { label: '10 min', minutes: 10 },
  { label: '15 min', minutes: 15 },
  { label: '20 min', minutes: 20 },
  { label: '30 min', minutes: 30 },
  { label: '45 min', minutes: 45 },
  { label: '60 min', minutes: 60 },
];

const STARTER_PROMPTS: Array<{
  label: string;
  lang: NarrationLanguageCode;
  style: LongFormVisualStyle;
  duration: number;
  title: string;
  prompt: string;
}> = [
  {
    label: 'Documentary (EN)',
    lang: 'en',
    style: 'documentary',
    duration: 10,
    title: 'How Subsea Cables Quietly Power the Modern Internet',
    prompt:
      'Create a gripping 10-minute documentary exploring how 99% of global internet traffic travels through hair-thin glass fibers at the bottom of the ocean—covering early telegraph failures, modern optical amplification, ship repair crews, geopolitical chokepoints, and future AI data demand.',
  },
  {
    label: 'Histoire & Tech (FR)',
    lang: 'fr',
    style: 'cinematic',
    duration: 10,
    title: "L'histoire secrète de la compression audio et du MP3",
    prompt:
      'Raconte en détail comment des ingénieurs européens ont utilisé la psychoacoustique pour inventer le MP3, pourquoi cette révolution a transformé l’industrie musicale mondiale, et comment le streaming moderne fonctionne aujourd’hui.',
  },
  {
    label: 'توثيقي بالدارجة التونسية',
    lang: 'ar-TN',
    style: 'storytelling',
    duration: 5,
    title: 'حكاية قرطاج وكيفاش بدلت تاريخ البحر المتوسط',
    prompt:
      'أحكي بأسلوب توثيقي مشوق بالدارجة التونسية كيفاش تأسست قرطاج، كيفاش ولات قوة بحرية وتجارية عالمية، وأهم الدروس التاريخية والثقافية اللي مازالت عايشة لتوا في تونس.',
  },
  {
    label: 'وثائقي بالعربية الفصحى',
    lang: 'ar',
    style: 'cinematic',
    duration: 5,
    title: 'أسرار مكتبة الإسكندرية وكيف ضاعت أعظم معرفة في التاريخ',
    prompt:
      'اروِ بأسلوب إنساني دافئ ومشوق بالعربية الفصحى قصة مكتبة الإسكندرية، كيف جمعت علوم العالم القديم، واللحظة الدرامية التي تغير فيها مصير المعرفة الإنسانية.',
  },
];

function formatDurationClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function isRunningStatus(status: LongFormProject['status']): boolean {
  return [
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
  ].includes(status);
}

function formatStatusLabel(status: LongFormProject['status']): string {
  const map: Record<LongFormProject['status'], string> = {
    draft: 'Draft',
    queued: 'Queued',
    planning: 'Planning',
    retention_planning: 'Retention Plan',
    researching: 'Researching',
    scripting: 'Scriptwriting',
    storyboarding: 'Storyboarding',
    retention_scoring: 'Retention Audit',
    producing_audio: 'Voice TTS',
    producing_visuals: 'Generating Visuals',
    rendering_scenes: 'Rendering Clips',
    assembling: 'Assembling MP4',
    qc_checking: 'Quality Control',
    paused: 'Paused',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
  };
  return map[status] || status;
}

export function LongFormStudioPage({ onError, draftSeed }: LongFormStudioPageProps) {
  const [projects, setProjects] = useState<LongFormProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LongFormProjectDetail | null>(null);
  const [hardware, setHardware] = useState<SystemHardwareStats | null>(null);
  const [mode, setMode] = useState<'create' | 'workspace'>('create');
  const [activeTab, setActiveTab] = useState<'scenes' | 'retention' | 'export' | 'plan'>('scenes');
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingAssetKey, setDownloadingAssetKey] = useState<string | null>(null);

  // Create form state
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [languageCode, setLanguageCode] = useState<NarrationLanguageCode>('en');
  const [voiceName, setVoiceName] = useState<LongFormVoiceName>('Charon');
  const [voiceEmotion, setVoiceEmotion] = useState<VoiceEmotionTone>('auto');
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState<string | null>(null);
  const [voicePreviewEmotion, setVoicePreviewEmotion] = useState<string | null>(null);
  const [targetDurationMinutes, setTargetDurationMinutes] = useState<number>(10);
  const [customMinutes, setCustomMinutes] = useState<string>('10');
  const [visualStyle, setVisualStyle] = useState<LongFormVisualStyle>('auto');
  const [retentionStrategy, setRetentionStrategy] = useState<RetentionStrategyId>('auto');
  const [aspectRatio, setAspectRatio] = useState<LongFormAspectRatio>('16:9');
  const [resolution, setResolution] = useState<LongFormResolution>('1920x1080');
  const [bgmMood, setBgmMood] = useState<LongFormBgmMood>('auto');
  const [researchMode, setResearchMode] = useState(true);
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [shortsMode, setShortsMode] = useState(false);
  const [lockVerbatim, setLockVerbatim] = useState(false);
  const [detectingPrompt, setDetectingPrompt] = useState(false);
  const [detectedInfo, setDetectedInfo] = useState<ParsedPromptDetection | null>(null);
  const [showAdvancedProviders, setShowAdvancedProviders] = useState(false);
  const [comfyuiUrl, setComfyuiUrl] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState('');
  const [pendingAssetFiles, setPendingAssetFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!draftSeed) return;
    setMode('create');
    setTitle(draftSeed.title);
    setPrompt(draftSeed.prompt);
    if (draftSeed.targetMinutes && draftSeed.targetMinutes >= 1) {
      setTargetDurationMinutes(draftSeed.targetMinutes);
      setCustomMinutes(String(draftSeed.targetMinutes));
    }
  }, [draftSeed]);

  // Per-scene draft edits and loading states
  const [sceneDrafts, setSceneDrafts] = useState<
    Record<
      string,
      {
        narrationText: string;
        headline: string;
        subtext: string;
        visualPrompt: string;
        visualMethod: VisualAssetMethod;
        cameraMotion: LongFormCameraMotion;
        userAssetId: string | null;
      }
    >
  >({});
  const [busyScenes, setBusyScenes] = useState<Record<string, boolean>>({});
  const [uploadingAssets, setUploadingAssets] = useState(false);
  const [lifecycleBusy, setLifecycleBusy] = useState<string | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [thumbBusy, setThumbBusy] = useState(false);
  const [thumbCaptionDraft, setThumbCaptionDraft] = useState('');
  const [thumbBadgeDraft, setThumbBadgeDraft] = useState('');
  const [thumbLayoutDraft, setThumbLayoutDraft] = useState<ThumbnailLayoutStyle>('impact-collage');
  const [showThumbTips, setShowThumbTips] = useState(true);

  const selectedLangSpec = useMemo(
    () => SUPPORTED_NARRATION_LANGUAGES.find((l) => l.code === languageCode) ?? SUPPORTED_NARRATION_LANGUAGES[0],
    [languageCode]
  );

  const fetchSystemStats = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (comfyuiUrl.trim()) qs.set('comfyuiUrl', comfyuiUrl.trim());
      if (ollamaUrl.trim()) qs.set('ollamaUrl', ollamaUrl.trim());
      const res = await fetch(`/api/long-form/system?${qs.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as { hardware: SystemHardwareStats };
      setHardware(data.hardware);
    } catch {
      // ignore hardware probe error
    }
  }, [comfyuiUrl, ollamaUrl]);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch('/api/long-form/projects');
      if (!res.ok) return;
      const data = (await res.json()) as { projects: LongFormProject[] };
      const list = data.projects ?? [];
      setProjects(list);
      setSelectedProjectId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch {
      // ignore
    }
  }, []);

  const fetchProjectDetail = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/long-form/projects/${encodeURIComponent(id)}`);
      if (!res.ok) return;
      const data = (await res.json()) as LongFormProjectDetail;
      setDetail(data);

      // Expand first chapter automatically when chapters arrive
      if (data.chapters.length > 0) {
        setExpandedChapters((prev) => {
          if (Object.keys(prev).length > 0) return prev;
          return { [data.chapters[0].id]: true };
        });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void fetchSystemStats();
    void fetchProjects();
  }, [fetchSystemStats, fetchProjects]);

  useEffect(() => {
    if (projects.length > 0 && !selectedProjectId && mode === 'workspace') {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId, mode]);

  useEffect(() => {
    if (selectedProjectId) {
      void fetchProjectDetail(selectedProjectId);
    } else {
      setDetail(null);
    }
  }, [selectedProjectId, fetchProjectDetail]);

  const hasActivePipeline = useMemo(
    () =>
      projects.some((p) => isRunningStatus(p.status)) ||
      (detail ? isRunningStatus(detail.project.status) : false),
    [projects, detail]
  );

  useEffect(() => {
    if (!hasActivePipeline) return;
    const timer = setInterval(() => {
      void fetchProjects();
      if (selectedProjectId) {
        void fetchProjectDetail(selectedProjectId);
      }
    }, 1800);
    return () => clearInterval(timer);
  }, [hasActivePipeline, selectedProjectId, fetchProjects, fetchProjectDetail]);

  const handleLanguageChange = (nextCode: NarrationLanguageCode) => {
    setLanguageCode(nextCode);
    const spec = SUPPORTED_NARRATION_LANGUAGES.find((l) => l.code === nextCode);
    if (spec) {
      setVoiceName(spec.recommendedVoice);
    }
  };

  const handleAspectChange = (nextAr: LongFormAspectRatio) => {
    setAspectRatio(nextAr);
    setResolution(nextAr === '9:16' ? '1080x1920' : '1920x1080');
  };

  const handleAutoDetectPrompt = async () => {
    if (prompt.trim().length < 10) {
      onError('Paste your video prompt first so settings can be auto-detected.');
      return;
    }
    onError(null);
    setDetectingPrompt(true);
    try {
      const res = await fetch('/api/long-form/parse-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = (await res.json()) as { detected?: ParsedPromptDetection; error?: string };
      if (!res.ok || !data.detected) {
        throw new Error(data.error || 'Could not analyze prompt');
      }
      const d = data.detected;
      setDetectedInfo(d);
      if (d.suggestedTitle && !title.trim()) setTitle(d.suggestedTitle);
      if (d.targetDurationMinutes !== null) {
        setTargetDurationMinutes(d.targetDurationMinutes);
        setCustomMinutes(String(d.targetDurationMinutes));
      }
      if (d.aspectRatio) {
        setAspectRatio(d.aspectRatio);
        setResolution(d.resolution ?? (d.aspectRatio === '9:16' ? '1080x1920' : '1920x1080'));
      }
      if (d.visualStyle) setVisualStyle(d.visualStyle);
      if (d.languageCode) setLanguageCode(d.languageCode);
      if (d.voiceEmotion) setVoiceEmotion(d.voiceEmotion);
      if (d.burnSubtitles !== null) setBurnSubtitles(d.burnSubtitles);
      setShortsMode(d.shortsMode);
      setLockVerbatim(d.lockVerbatim);
      if (d.shortsMode && d.lockVerbatim) setResearchMode(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Prompt auto-detect failed');
    } finally {
      setDetectingPrompt(false);
    }
  };

  useEffect(() => {
    return () => {
      if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
    };
  }, [voicePreviewUrl]);

  const handlePreviewVoice = async () => {
    onError(null);
    setPreviewingVoice(true);
    try {
      const res = await fetch('/api/long-form/voice-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          languageCode,
          voiceName,
          voiceEmotion,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Voice preview failed');
      }
      const resolved = res.headers.get('X-Resolved-Emotion');
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      setVoicePreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setVoicePreviewEmotion(resolved);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not preview voice');
    } finally {
      setPreviewingVoice(false);
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    if (prompt.trim().length < 10) {
      onError('Please enter a descriptive video prompt (at least 10 characters).');
      return;
    }

    setSubmitting(true);
    try {
      const hasAssets = pendingAssetFiles.length > 0;
      const res = await fetch('/api/long-form/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || undefined,
          prompt: prompt.trim(),
          languageCode,
          voiceName,
          voiceEmotion,
          targetDurationMinutes,
          visualStyle,
          retentionStrategy,
          aspectRatio,
          resolution,
          bgmMood,
          researchMode,
          burnSubtitles,
          shortsMode,
          lockVerbatim,
          comfyuiUrl: comfyuiUrl.trim() || undefined,
          ollamaUrl: ollamaUrl.trim() || undefined,
          deferStart: hasAssets,
        }),
      });
      const data = (await res.json()) as { project?: LongFormProject; error?: string };
      if (!res.ok || !data.project) {
        throw new Error(data.error || 'Failed to create long-form project');
      }

      const created = data.project;

      if (hasAssets) {
        const fd = new FormData();
        for (const f of pendingAssetFiles) {
          fd.append('files', f);
        }
        const upRes = await fetch(`/api/long-form/projects/${encodeURIComponent(created.id)}/assets`, {
          method: 'POST',
          body: fd,
        });
        if (!upRes.ok) {
          const upErr = await upRes.json();
          throw new Error(upErr.error || 'Failed to upload user visual assets');
        }
        await fetch(`/api/long-form/projects/${encodeURIComponent(created.id)}/resume`, {
          method: 'POST',
        });
      }

      setPendingAssetFiles([]);
      await fetchProjects();
      setSelectedProjectId(created.id);
      setMode('workspace');
      setActiveTab('scenes');
      setExpandedChapters({});
      await fetchProjectDetail(created.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to start long-form video');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLifecycleAction = async (
    projectId: string,
    action: 'pause' | 'resume' | 'cancel' | 'assemble' | 'generate-caption-images'
  ) => {
    onError(null);
    setLifecycleBusy(action);
    try {
      const res = await fetch(`/api/long-form/projects/${encodeURIComponent(projectId)}/${action}`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        onError(data.error || `Failed to ${action} project`);
        return;
      }
      await fetchProjects();
      await fetchProjectDetail(projectId);
    } catch (err) {
      onError(err instanceof Error ? err.message : `Failed to ${action} project`);
    } finally {
      setLifecycleBusy(null);
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    const res = await fetch(`/api/long-form/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      onError('Failed to delete project');
      return;
    }
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    if (selectedProjectId === projectId) {
      setSelectedProjectId(null);
      setDetail(null);
      setMode('create');
    }
  };

  const handleUploadMoreAssets = async (projectId: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingAssets(true);
    onError(null);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      const res = await fetch(`/api/long-form/projects/${encodeURIComponent(projectId)}/assets`, {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Asset upload failed');
      await fetchProjectDetail(projectId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Asset upload failed');
    } finally {
      setUploadingAssets(false);
    }
  };

  const getSceneDraft = (sc: LongFormScene) =>
    sceneDrafts[sc.id] ?? {
      narrationText: sc.narrationText,
      headline: sc.headline,
      subtext: sc.subtext,
      visualPrompt: sc.visualPrompt,
      visualMethod: sc.visualMethod,
      cameraMotion: sc.cameraMotion,
      userAssetId: sc.userAssetId,
    };

  const updateSceneDraft = (
    sc: LongFormScene,
    patch: Partial<ReturnType<typeof getSceneDraft>>
  ) => {
    const current = getSceneDraft(sc);
    setSceneDrafts((prev) => ({
      ...prev,
      [sc.id]: { ...current, ...patch },
    }));
  };

  const handleSaveAndRegenerateScene = async (
    sc: LongFormScene,
    opts: { saveOnly?: boolean; regenAudio: boolean; regenVisual: boolean }
  ) => {
    setBusyScenes((prev) => ({ ...prev, [sc.id]: true }));
    onError(null);
    try {
      const draft = getSceneDraft(sc);
      const patchRes = await fetch(`/api/long-form/scenes/${encodeURIComponent(sc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      if (!patchRes.ok) {
        const err = await patchRes.json();
        throw new Error(err.error || 'Failed to save scene changes');
      }

      if (!opts.saveOnly) {
        const regenRes = await fetch(
          `/api/long-form/scenes/${encodeURIComponent(sc.id)}/regenerate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              regenAudio: opts.regenAudio,
              regenVisual: opts.regenVisual,
            }),
          }
        );
        if (!regenRes.ok) {
          const err = await regenRes.json();
          throw new Error(err.error || 'Scene regeneration failed');
        }
      }

      if (selectedProjectId) {
        await fetchProjectDetail(selectedProjectId);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Scene update failed');
    } finally {
      setBusyScenes((prev) => ({ ...prev, [sc.id]: false }));
    }
  };

  const handleCopyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const activeProject = detail?.project ?? null;
  const activeChapters = detail?.chapters ?? [];
  const activeScenes = detail?.scenes ?? [];
  const activeAssets = detail?.assets ?? [];
  const activeJobs = detail?.jobs ?? [];

  useEffect(() => {
    if (!activeProject) return;
    const ins = activeProject.exportPack?.thumbnailInsights;
    setThumbCaptionDraft(
      ins?.activeCaption ||
        activeProject.exportPack?.thumbnailText ||
        activeProject.title.split(' ').slice(0, 4).join(' ')
    );
    setThumbBadgeDraft(
      ins?.activeBadge ||
        activeProject.exportPack?.thumbnailBadge ||
        (activeProject.languageCode.startsWith('ar')
          ? 'لا تفوت النهاية'
          : activeProject.languageCode.startsWith('fr')
          ? 'JUSQU’À LA FIN'
          : 'WAIT FOR THIS')
    );
    if (ins?.activeLayout) {
      setThumbLayoutDraft(ins.activeLayout);
    }
  }, [activeProject?.id, activeProject?.exportPack?.thumbnailInsights?.generatedAt]);

  const handleRegenerateThumbnail = async (override?: {
    layout?: ThumbnailLayoutStyle;
    caption?: string;
    badgeText?: string;
    accentWord?: string;
    emojis?: string[];
  }) => {
    if (!activeProject) return;
    setThumbBusy(true);
    try {
      const nextLayout = override?.layout ?? thumbLayoutDraft;
      const nextCaption = (override?.caption ?? thumbCaptionDraft).trim();
      const nextBadge = (override?.badgeText ?? thumbBadgeDraft).trim();
      const res = await fetch(
        `/api/long-form/projects/${encodeURIComponent(activeProject.id)}/regenerate-thumbnail`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            layout: nextLayout,
            caption: nextCaption || undefined,
            badgeText: nextBadge || undefined,
            accentWord: override?.accentWord,
            emojis: override?.emojis,
            fetchStockIfNeeded: true,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Thumbnail generation failed.');
      if (data.insights) {
        setThumbCaptionDraft(data.insights.activeCaption);
        setThumbBadgeDraft(data.insights.activeBadge);
        setThumbLayoutDraft(data.insights.activeLayout);
      }
      await fetchProjectDetail(activeProject.id);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Thumbnail generation failed.');
    } finally {
      setThumbBusy(false);
    }
  };

  const completedAudioCount = activeScenes.filter((s) => s.audioStatus === 'completed').length;
  const completedVisualCount = activeScenes.filter((s) => s.visualStatus === 'completed').length;
  const totalVisualBeatsCount = activeScenes.reduce(
    (acc, s) => acc + (s.visualBeats ? s.visualBeats.length : 0),
    0
  );
  const totalSpokenSec = activeScenes.reduce((acc, s) => acc + (s.audioDurationSec || 0), 0);

  return (
    <div className="mx-auto max-w-[1440px] p-6 space-y-6">
      {/* Studio Header & System Telemetry Bar */}
      <div className="flex flex-col gap-4 border-b border-slate-800 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <Film className="h-5 w-5 text-blue-400" />
            <h2 className="text-xl font-semibold tracking-tight text-slate-50">
              Long-Form AI Video Studio
            </h2>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            One prompt to a complete chaptered, voice-narrated, subtitled 16:9 documentary or explainer MP4.
          </p>
        </div>

        {hardware && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-800 bg-[#0F172A] px-4 py-2.5 text-xs text-slate-300">
            <span className="flex items-center gap-1.5 font-mono tabular-nums">
              <Cpu className="h-3.5 w-3.5 text-blue-400" />
              {hardware.cpuCores} cores · RAM {hardware.ramUsedPct}% (
              {(hardware.ramFreeMb / 1024).toFixed(1)} GB free)
            </span>
            <span className="flex items-center gap-1.5 font-mono tabular-nums">
              <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
              Disk {hardware.diskFreeGb} GB free
            </span>
            <span className="text-slate-400">
              FFmpeg {hardware.ffmpegAvailable ? hardware.ffmpegVersion : 'Missing'}
              {' · '}
              {hardware.gpuName ? `GPU: ${hardware.gpuName}` : 'CPU Hybrid Mode'}
              {hardware.comfyuiAvailable ? ' · ComfyUI Ready' : ''}
              {hardware.ollamaAvailable ? ` · Ollama (${hardware.ollamaModels.length})` : ''}
            </span>
            <button
              type="button"
              onClick={() => void fetchSystemStats()}
              className="text-slate-400 hover:text-slate-100"
              title="Refresh hardware status"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Long-Form Projects Queue */}
        <div className="space-y-4 lg:col-span-3">
          <button
            type="button"
            onClick={() => {
              setMode('create');
              onError(null);
            }}
            className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium transition-colors ${
              mode === 'create'
                ? 'bg-blue-600 text-white'
                : 'border border-slate-700 bg-[#0F172A] text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Plus className="h-4 w-4" />
            <span>New Long-Form Video</span>
          </button>

          <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-3 space-y-2">
            <div className="flex items-center justify-between px-1 pb-1">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Productions ({projects.length})
              </span>
            </div>

            {projects.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-slate-500">
                No long-form productions yet. Write a prompt to generate your first full video.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[620px] overflow-y-auto pr-1">
                {projects.map((p) => {
                  const selected = mode === 'workspace' && selectedProjectId === p.id;
                  const running = isRunningStatus(p.status);
                  return (
                    <div
                      key={p.id}
                      className={`group rounded-lg border p-3 transition-colors cursor-pointer ${
                        selected
                          ? 'border-blue-500/60 bg-blue-950/25'
                          : 'border-slate-800/80 bg-[#0B1120]/60 hover:border-slate-700'
                      }`}
                      onClick={() => {
                        setSelectedProjectId(p.id);
                        setMode('workspace');
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="line-clamp-2 text-sm font-medium text-slate-100">
                          {p.title}
                        </h3>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteProject(p.id);
                          }}
                          className="rounded p-1 text-slate-500 opacity-0 transition-opacity hover:bg-slate-800 hover:text-rose-400 group-hover:opacity-100"
                          title="Delete project"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mt-2 flex items-center justify-between text-xs text-slate-400 tabular-nums">
                        <span>
                          {p.targetDurationMinutes}m · {p.languageCode.toUpperCase()} · {p.voiceName}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            p.status === 'completed'
                              ? 'text-emerald-400'
                              : p.status === 'failed'
                              ? 'text-rose-400'
                              : p.status === 'paused'
                              ? 'text-amber-400'
                              : 'text-blue-400'
                          }`}
                        >
                          {running && <Loader2 className="h-3 w-3 animate-spin" />}
                          {formatStatusLabel(p.status)}
                        </span>
                      </div>

                      {running && (
                        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full bg-blue-500 transition-all duration-300"
                            style={{ width: `${Math.max(4, p.progress)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Creation Form or Project Studio */}
        <div className="lg:col-span-9">
          {mode === 'create' || !activeProject ? (
            <form
              onSubmit={handleCreateProject}
              className="rounded-xl border border-slate-800 bg-[#0F172A] p-6 space-y-6"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-lg font-semibold text-slate-50">
                    Create Complete Long-Form Video
                  </h3>
                  <p className="text-xs text-slate-400">
                    Autonomous multi-agent pipeline: Plan · Research · Chapter Scripts · Voice TTS · Caption-Synced Images &amp; Smooth Transitions · FFmpeg Master
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {STARTER_PROMPTS.map((sp) => (
                    <button
                      key={sp.label}
                      type="button"
                      onClick={() => {
                        setTitle(sp.title);
                        setPrompt(sp.prompt);
                        handleLanguageChange(sp.lang);
                        setVisualStyle(sp.style);
                        setTargetDurationMinutes(sp.duration);
                        setCustomMinutes(String(sp.duration));
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-blue-500/60 hover:text-white"
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label className="text-xs font-medium text-slate-300">
                      Video Idea / Full Prompt *
                    </label>
                    <button
                      type="button"
                      disabled={detectingPrompt || prompt.trim().length < 10}
                      onClick={() => void handleAutoDetectPrompt()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-40"
                      title="Automatically detect duration, aspect ratio, subtitles, Shorts mode, verbatim scenes, and character continuity from your prompt (free, instant)"
                    >
                      {detectingPrompt ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3" />
                      )}
                      Auto-Detect Settings
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Describe your topic, story angle, or paste a full scene-by-scene script (e.g., 9:16, 60s, Scene 1..., Narration..., no embedded subtitles)..."
                    className="w-full rounded-xl border border-slate-700 bg-[#0B1120] px-4 py-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                    required
                  />
                  {detectedInfo && (
                    <div className="mt-2 rounded-lg border border-blue-500/25 bg-blue-950/20 px-3 py-2 text-[11px] text-slate-300 space-y-1">
                      <p className="font-medium text-blue-200">
                        Detected: {detectedInfo.detectedSummary.join(' · ') || 'Standard documentary settings'}
                      </p>
                      {detectedInfo.continuitySheet && (
                        <p className="text-slate-400">
                          Continuity Sheet:{' '}
                          {[
                            detectedInfo.continuitySheet.protagonist,
                            detectedInfo.continuitySheet.outfit && `wearing ${detectedInfo.continuitySheet.outfit}`,
                            detectedInfo.continuitySheet.keyProps,
                            detectedInfo.continuitySheet.eraSetting,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                      {detectedInfo.explicitScenes.length >= 2 && (
                        <p className="text-slate-400">
                          Exact Scenes Locked: {detectedInfo.explicitScenes.map((s) => s.label).join(' → ')}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Working Title (Optional — AI refines if blank)
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g., How Subsea Cables Power the Internet"
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3.5 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Target Duration
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {DURATION_PRESETS.map((preset) => (
                        <button
                          key={preset.minutes}
                          type="button"
                          onClick={() => {
                            setTargetDurationMinutes(preset.minutes);
                            setCustomMinutes(String(preset.minutes));
                          }}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                            targetDurationMinutes === preset.minutes
                              ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                              : 'border-slate-700 bg-[#0B1120] text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                      <input
                        type="number"
                        min={1}
                        max={90}
                        step={1}
                        value={customMinutes}
                        onChange={(e) => {
                          setCustomMinutes(e.target.value);
                          const n = Number(e.target.value);
                          if (Number.isFinite(n) && n >= 0.5 && n <= 90) {
                            setTargetDurationMinutes(n);
                          }
                        }}
                        className="w-16 rounded-lg border border-slate-700 bg-[#0B1120] px-2 py-1.5 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                        title="Custom minutes (1-90)"
                      />
                    </div>
                  </div>
                </div>

                {/* Language, Voice, Sentiment, Style, Retention, Format */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Narration Language / Dialect
                    </label>
                    <select
                      value={languageCode}
                      onChange={(e) => handleLanguageChange(e.target.value as NarrationLanguageCode)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {SUPPORTED_NARRATION_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label} ({l.nativeLabel})
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {selectedLangSpec.dialectNote}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label className="text-xs font-medium text-slate-300">
                        Narrator Voice (Human TTS)
                      </label>
                      <button
                        type="button"
                        disabled={previewingVoice}
                        onClick={() => void handlePreviewVoice()}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                        title="Listen to a short sample with the selected language, voice, and sentiment"
                      >
                        {previewingVoice ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Volume2 className="h-3 w-3" />
                        )}
                        {previewingVoice ? 'Generating...' : 'Preview'}
                      </button>
                    </div>
                    <select
                      value={voiceName}
                      onChange={(e) => setVoiceName(e.target.value as LongFormVoiceName)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {LONG_FORM_VOICES.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name} — {v.tone}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Best for: {LONG_FORM_VOICES.find((v) => v.name === voiceName)?.recommendedFor}
                    </p>
                    {voicePreviewUrl && (
                      <div className="mt-2 space-y-1">
                        <audio controls autoPlay src={voicePreviewUrl} className="h-8 w-full" />
                        {voicePreviewEmotion && (
                          <p className="text-[10px] text-emerald-400">
                            Preview emotion: {voicePreviewEmotion}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Voice Sentiment &amp; Delivery
                    </label>
                    <select
                      value={voiceEmotion}
                      onChange={(e) => setVoiceEmotion(e.target.value as VoiceEmotionTone)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {VOICE_EMOTION_PRESETS.map((em) => (
                        <option key={em.id} value={em.id}>
                          {em.label}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {VOICE_EMOTION_PRESETS.find((e) => e.id === voiceEmotion)?.description}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Visual Direction Style
                    </label>
                    <select
                      value={visualStyle}
                      onChange={(e) => setVisualStyle(e.target.value as LongFormVisualStyle)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {LONG_FORM_VISUAL_STYLES.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.label}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {LONG_FORM_VISUAL_STYLES.find((s) => s.id === visualStyle)?.description}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Audience Retention Strategy
                    </label>
                    <select
                      value={retentionStrategy}
                      onChange={(e) => setRetentionStrategy(e.target.value as RetentionStrategyId)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {RETENTION_STRATEGIES.map((rs) => (
                        <option key={rs.id} value={rs.id}>
                          {rs.label}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {RETENTION_STRATEGIES.find((r) => r.id === retentionStrategy)?.description}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Format & Background Music
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={`${aspectRatio}|${resolution}`}
                        onChange={(e) => {
                          const [ar, resVal] = e.target.value.split('|');
                          handleAspectChange(ar as LongFormAspectRatio);
                          setResolution(resVal as LongFormResolution);
                        }}
                        className="rounded-lg border border-slate-700 bg-[#0B1120] px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                      >
                        <option value="16:9|1920x1080">16:9 · 1080p</option>
                        <option value="16:9|1280x720">16:9 · 720p</option>
                        <option value="9:16|1080x1920">9:16 · 1080p</option>
                      </select>

                      <select
                        value={bgmMood}
                        onChange={(e) => setBgmMood(e.target.value as LongFormBgmMood)}
                        className="rounded-lg border border-slate-700 bg-[#0B1120] px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                      >
                        <option value="auto">BGM: Auto</option>
                        <option value="cinematic-warm">Cinematic Pad</option>
                        <option value="lofi-warm">Lo-Fi Warm</option>
                        <option value="upbeat-pop">Upbeat Pop</option>
                        <option value="hype-beat">Hype Drive</option>
                        <option value="none">Voice Only</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Research, Subtitles, User Visual Assets */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <label className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0B1120] p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={researchMode}
                      onChange={(e) => setResearchMode(e.target.checked)}
                      className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-500"
                    />
                    <div>
                      <p className="text-xs font-medium text-slate-100 flex items-center gap-1.5">
                        <Search className="h-3.5 w-3.5 text-blue-400" />
                        Live Web Research Mode
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Grounds facts via Google Search & records real source URLs. When off, uses prompt framing honestly without fabricating citations.
                      </p>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0B1120] p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={burnSubtitles}
                      onChange={(e) => setBurnSubtitles(e.target.checked)}
                      className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-500"
                    />
                    <div>
                      <p className="text-xs font-medium text-slate-100">
                        Burn Clean Subtitles into MP4
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Always exports .SRT & .VTT files; toggle on to also burn RTL-safe captions into video.
                      </p>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0B1120] p-3.5 cursor-pointer hover:border-slate-700">
                    <ImagePlus className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-slate-100">
                        Hybrid AI / Custom Clips (Optional)
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                        {pendingAssetFiles.length > 0
                          ? `${pendingAssetFiles.length} clip(s)/image(s) mapped 1:1 to scenes`
                          : 'Free stock B-roll fills unmatched scenes'}
                      </p>
                      <input
                        type="file"
                        multiple
                        accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.mkv"
                        onChange={(e) => setPendingAssetFiles(Array.from(e.target.files || []))}
                        className="sr-only"
                      />
                    </div>
                  </label>
                </div>

                {/* Shorts Mode & Verbatim Script Lock (Multi-chapter documentaries remain default) */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <label className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0B1120] p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shortsMode}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setShortsMode(checked);
                        if (checked && targetDurationMinutes > 1.5) {
                          setTargetDurationMinutes(1);
                          setCustomMinutes('1');
                        }
                        if (checked) {
                          setAspectRatio('9:16');
                          setResolution('1080x1920');
                        }
                      }}
                      className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-500"
                    />
                    <div>
                      <p className="text-xs font-medium text-slate-100">
                        Single-Chapter Shorts Mode (30s–60s)
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Uses 1 tight vertical chapter instead of 3+ documentary chapters. Maps uploaded clips 1:1 onto Scene 1, Scene 2, etc.
                      </p>
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0B1120] p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lockVerbatim}
                      onChange={(e) => setLockVerbatim(e.target.checked)}
                      className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-500"
                    />
                    <div>
                      <p className="text-xs font-medium text-slate-100">
                        Lock Exact Scenes &amp; Narration Verbatim
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Preserves your Scene 1..N list, Narration text, Ending CTA, and extracted character/props continuity sheet.
                      </p>
                    </div>
                  </label>
                </div>

                {/* Optional Local Providers (ComfyUI / Ollama) */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedProviders((v) => !v)}
                    className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
                  >
                    {showAdvancedProviders ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    <span>Optional Local AI Endpoints (ComfyUI Image / Ollama)</span>
                  </button>
                  {showAdvancedProviders && (
                    <div className="mt-3 grid grid-cols-1 gap-4 rounded-xl border border-slate-800 bg-[#0B1120] p-4 md:grid-cols-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          ComfyUI Server URL (Optional GPU Image Diffusion)
                        </label>
                        <input
                          type="url"
                          value={comfyuiUrl}
                          onChange={(e) => setComfyuiUrl(e.target.value)}
                          placeholder="http://127.0.0.1:8188"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                        <p className="mt-1 text-[11px] text-slate-500">
                          Falls back automatically to crisp local Sharp/SVG infographics & editorial plates when offline.
                        </p>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Ollama Server URL (Optional Local Check)
                        </label>
                        <input
                          type="url"
                          value={ollamaUrl}
                          onChange={(e) => setOllamaUrl(e.target.value)}
                          placeholder="http://127.0.0.1:11434"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-slate-800 pt-4">
                <p className="text-xs text-slate-400 tabular-nums">
                  Est. {Math.round(targetDurationMinutes * selectedLangSpec.defaultWpm)} words ·{' '}
                  {aspectRatio} {resolution} · Pause & resume anytime
                </p>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  <span>{submitting ? 'Starting Production...' : 'Generate Long-Form Video'}</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-5">
              {/* Project Monitor & Lifecycle Controls */}
              <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-4">
                <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
                      <span
                        className={`font-semibold ${
                          activeProject.status === 'completed'
                            ? 'text-emerald-400'
                            : activeProject.status === 'failed'
                            ? 'text-rose-400'
                            : activeProject.status === 'paused'
                            ? 'text-amber-400'
                            : 'text-blue-400'
                        }`}
                      >
                        {formatStatusLabel(activeProject.status)}
                      </span>
                      <span>·</span>
                      <span>{activeProject.progress}%</span>
                      <span>·</span>
                      <span>
                        {activeProject.languageCode.toUpperCase()} · {activeProject.voiceName}
                      </span>
                      <span>·</span>
                      <span>
                        {activeProject.resolution} ({activeProject.aspectRatio})
                      </span>
                      {(activeProject.shortsMode || activeProject.plan?.isShortsMode) && (
                        <>
                          <span>·</span>
                          <span className="text-blue-300 font-medium">Shorts Mode</span>
                        </>
                      )}
                      {(activeProject.lockVerbatim || activeProject.plan?.lockVerbatim) && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-300 font-medium">Verbatim Locked</span>
                        </>
                      )}
                      {activeChapters.length > 0 && (
                        <>
                          <span>·</span>
                          <span>
                            {activeChapters.length} chapters · {activeScenes.length} scenes
                          </span>
                        </>
                      )}
                      {totalSpokenSec > 0 && (
                        <>
                          <span>·</span>
                          <span>Spoken {formatDurationClock(totalSpokenSec)}</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-lg font-semibold text-slate-50 truncate">
                      {activeProject.title}
                    </h3>
                    <p className="text-xs text-slate-300">{activeProject.stageMessage}</p>
                    {activeProject.errorMessage && (
                      <p className="flex items-center gap-1.5 text-xs text-rose-400">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{activeProject.errorMessage}</span>
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isRunningStatus(activeProject.status) ? (
                      <>
                        <button
                          type="button"
                          disabled={lifecycleBusy !== null}
                          onClick={() => void handleLifecycleAction(activeProject.id, 'pause')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                        >
                          {lifecycleBusy === 'pause' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" />
                          )}
                          Pause
                        </button>
                        <button
                          type="button"
                          disabled={lifecycleBusy !== null}
                          onClick={() => void handleLifecycleAction(activeProject.id, 'cancel')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          {lifecycleBusy === 'cancel' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Square className="h-3.5 w-3.5" />
                          )}
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        {activeProject.status !== 'completed' && (
                          <button
                            type="button"
                            disabled={lifecycleBusy !== null}
                            onClick={() => void handleLifecycleAction(activeProject.id, 'resume')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                          >
                            {lifecycleBusy === 'resume' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            {lifecycleBusy === 'resume'
                              ? 'Resuming...'
                              : activeProject.status === 'failed'
                              ? 'Retry / Resume'
                              : 'Resume'}
                          </button>
                        )}
                        {activeScenes.length > 0 && (
                          <button
                            type="button"
                            disabled={lifecycleBusy !== null}
                            onClick={() =>
                              void handleLifecycleAction(activeProject.id, 'generate-caption-images')
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                            title="Match real documentary photography to every subtitle caption and re-render with smooth xfade transitions"
                          >
                            {lifecycleBusy === 'generate-caption-images' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5" />
                            )}
                            {lifecycleBusy === 'generate-caption-images'
                              ? 'Matching Images...'
                              : totalVisualBeatsCount > 0
                              ? `Refresh Images & Transitions (${totalVisualBeatsCount})`
                              : 'Match Images & Transitions'}
                          </button>
                        )}
                        {activeScenes.length > 0 && (
                          <button
                            type="button"
                            disabled={lifecycleBusy !== null}
                            onClick={() => void handleLifecycleAction(activeProject.id, 'assemble')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            {lifecycleBusy === 'assemble' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3.5 w-3.5" />
                            )}
                            {lifecycleBusy === 'assemble' ? 'Re-Assembling...' : 'Re-Assemble Final MP4'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-1.5">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all duration-300 ${
                        activeProject.status === 'completed'
                          ? 'bg-emerald-500'
                          : activeProject.status === 'failed'
                          ? 'bg-rose-500'
                          : activeProject.status === 'paused'
                          ? 'bg-amber-500'
                          : 'bg-blue-500'
                      }`}
                      style={{ width: `${Math.max(2, activeProject.progress)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-400 tabular-nums">
                    <span>
                      Audio: {completedAudioCount}/{activeScenes.length} · Visuals:{' '}
                      {completedVisualCount}/{activeScenes.length}
                      {totalVisualBeatsCount > 0
                        ? ` · Image Beats: ${totalVisualBeatsCount}`
                        : ''}
                    </span>
                    <span>
                      Target {activeProject.targetDurationMinutes}m · Visual Style:{' '}
                      {activeProject.plan?.resolvedVisualStyle ?? activeProject.visualStyle}
                    </span>
                  </div>
                </div>

                {/* Workspace Tabs */}
                <div className="flex items-center gap-2 border-t border-slate-800 pt-3">
                  {[
                    {
                      id: 'retention' as const,
                      label: `Retention Engine${
                        activeProject.retentionSummary
                          ? ` · ${activeProject.retentionSummary.averageScore}/100`
                          : ''
                      }`,
                    },
                    { id: 'scenes' as const, label: `Chapters & Scenes (${activeScenes.length})` },
                    {
                      id: 'export' as const,
                      label: `Final Video & Export${activeProject.finalVideoUrl ? ' · Ready' : ''}`,
                    },
                    { id: 'plan' as const, label: 'Plan, Research & Logs' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        activeTab === tab.id
                          ? 'bg-blue-600/20 text-blue-300'
                          : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}

                  <label className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-600 cursor-pointer">
                    {uploadingAssets ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    <span>Add Images/Clips ({activeAssets.length})</span>
                    <input
                      type="file"
                      multiple
                      accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.mkv"
                      onChange={(e) => void handleUploadMoreAssets(activeProject.id, e.target.files)}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              {/* TAB 0: Audience Retention Engine (Retention Plan + Scene Scoring + Real Analytics Loop) */}
              {activeTab === 'retention' && (
                <RetentionEnginePanel
                  project={activeProject}
                  scenes={activeScenes}
                  onProjectDetailUpdated={(updatedDetail) => setDetail(updatedDetail)}
                  onProjectUpdated={(updatedProject) =>
                    setDetail((prev) => (prev ? { ...prev, project: updatedProject } : prev))
                  }
                  onError={onError}
                />
              )}

              {/* TAB 1: Chapters & Scenes Review & Single-Scene Regeneration */}
              {activeTab === 'scenes' && (
                <div className="space-y-3">
                  {activeChapters.length === 0 ? (
                    <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
                      {isRunningStatus(activeProject.status)
                        ? 'AI agents are planning your chapters and generating narration scripts...'
                        : 'No chapters generated yet.'}
                    </div>
                  ) : (
                    activeChapters.map((ch) => {
                      const chScenes = activeScenes.filter((s) => s.chapterId === ch.id);
                      const isExpanded = Boolean(expandedChapters[ch.id]);
                      const chDur =
                        ch.actualDurationSec ||
                        chScenes.reduce((acc, s) => acc + (s.audioDurationSec || 0), 0);
                      return (
                        <div
                          key={ch.id}
                          className="rounded-xl border border-slate-800 bg-[#0F172A] overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedChapters((prev) => ({ ...prev, [ch.id]: !isExpanded }))
                            }
                            className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left hover:bg-slate-800/40"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                              ) : (
                                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                              )}
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-slate-100 truncate">
                                  Chapter {ch.orderIndex + 1}: {ch.title}
                                </p>
                                {ch.summary && (
                                  <p className="text-xs text-slate-400 truncate">{ch.summary}</p>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0 text-xs text-slate-400 tabular-nums">
                              <span>{chScenes.length} scenes</span>
                              <span>·</span>
                              <span>{formatDurationClock(chDur)}</span>
                            </div>
                          </button>

                          {isExpanded && (
                            <div className="border-t border-slate-800 p-4 space-y-4 bg-[#0B1120]/50">
                              {chScenes.length === 0 ? (
                                <p className="text-xs text-slate-400 px-2 py-3">
                                  {ch.scriptText
                                    ? `Script written (${ch.scriptText.split(/\s+/).length} words). Storyboard pending...`
                                    : 'Chapter script pending...'}
                                </p>
                              ) : (
                                chScenes.map((sc) => {
                                  const draft = getSceneDraft(sc);
                                  const isBusy = Boolean(busyScenes[sc.id]);
                                  return (
                                    <div
                                      key={sc.id}
                                      className="grid grid-cols-1 gap-4 rounded-xl border border-slate-800 bg-[#0F172A] p-4 xl:grid-cols-12"
                                    >
                                      {/* Visual Preview & Audio */}
                                      <div className="space-y-2.5 xl:col-span-4">
                                        <div className="aspect-video w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center">
                                          {sc.visualAssetUrl ? (
                                            <img
                                              src={`${sc.visualAssetUrl}?t=${encodeURIComponent(
                                                sc.updatedAt
                                              )}`}
                                              alt={sc.headline}
                                              className="h-full w-full object-cover"
                                            />
                                          ) : (
                                            <span className="text-xs text-slate-500">
                                              Visual {sc.visualStatus}
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                                          <span>
                                            Scene {sc.orderIndex + 1} · {sc.visualMethod} ·{' '}
                                            {sc.cameraMotion}
                                          </span>
                                          <span>
                                            {sc.audioDurationSec > 0
                                              ? `${sc.audioDurationSec.toFixed(1)}s`
                                              : sc.audioStatus}
                                          </span>
                                        </div>

                                        {sc.audioUrl && (
                                          <audio
                                            controls
                                            preload="none"
                                            src={`${sc.audioUrl}?t=${encodeURIComponent(
                                              sc.updatedAt
                                            )}`}
                                            className="h-8 w-full"
                                          />
                                        )}
                                      </div>

                                      {/* Editable Script & Scene Controls */}
                                      <div className="space-y-3 xl:col-span-8">
                                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                          <div>
                                            <label className="block text-[11px] text-slate-400 mb-1">
                                              Visual Headline
                                            </label>
                                            <input
                                              type="text"
                                              value={draft.headline}
                                              onChange={(e) =>
                                                updateSceneDraft(sc, { headline: e.target.value })
                                              }
                                              className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-2.5 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                                            />
                                          </div>
                                          <div className="grid grid-cols-2 gap-2">
                                            <div>
                                              <label className="block text-[11px] text-slate-400 mb-1">
                                                Visual Method
                                              </label>
                                              <select
                                                value={draft.visualMethod}
                                                onChange={(e) =>
                                                  updateSceneDraft(sc, {
                                                    visualMethod: e.target.value as VisualAssetMethod,
                                                  })
                                                }
                                                className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-2 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                                              >
                                                <option value="editorial-graphic">
                                                  Editorial Graphic
                                                </option>
                                                <option value="chart-diagram">Chart / Stats</option>
                                                <option value="timeline-card">Timeline Card</option>
                                                <option value="quote-slide">Quote Slide</option>
                                                <option value="comfyui-image">
                                                  ComfyUI AI Image
                                                </option>
                                                {activeAssets.length > 0 && (
                                                  <option value="user-asset">User Upload</option>
                                                )}
                                              </select>
                                            </div>
                                            <div>
                                              <label className="block text-[11px] text-slate-400 mb-1">
                                                Camera Motion
                                              </label>
                                              <select
                                                value={draft.cameraMotion}
                                                onChange={(e) =>
                                                  updateSceneDraft(sc, {
                                                    cameraMotion: e.target
                                                      .value as LongFormCameraMotion,
                                                  })
                                                }
                                                className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-2 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                                              >
                                                <option value="zoom-in">Slow Zoom In</option>
                                                <option value="zoom-out">Slow Zoom Out</option>
                                                <option value="pan-right">Pan Right</option>
                                                <option value="pan-left">Pan Left</option>
                                                <option value="static">Static Hold</option>
                                              </select>
                                            </div>
                                          </div>
                                        </div>

                                        {activeAssets.length > 0 && (
                                          <div>
                                            <label className="block text-[11px] text-slate-400 mb-1">
                                              Assign Uploaded Visual Asset (Optional)
                                            </label>
                                            <select
                                              value={draft.userAssetId ?? ''}
                                              onChange={(e) =>
                                                updateSceneDraft(sc, {
                                                  userAssetId: e.target.value || null,
                                                  visualMethod: e.target.value
                                                    ? 'user-asset'
                                                    : draft.visualMethod,
                                                })
                                              }
                                              className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-2.5 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                                            >
                                              <option value="">None (Use AI/Graphic Scene)</option>
                                              {activeAssets.map((a) => (
                                                <option key={a.id} value={a.id}>
                                                  {a.originalName} ({a.kind})
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                        )}

                                        <div>
                                          <label className="block text-[11px] text-slate-400 mb-1">
                                            Spoken Narration & Subtitle Text
                                          </label>
                                          <textarea
                                            rows={3}
                                            value={draft.narrationText}
                                            onChange={(e) =>
                                              updateSceneDraft(sc, {
                                                narrationText: e.target.value,
                                              })
                                            }
                                            className="w-full rounded-lg border border-slate-700 bg-[#0B1120] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                                          />
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2 pt-1">
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() =>
                                              void handleSaveAndRegenerateScene(sc, {
                                                saveOnly: true,
                                                regenAudio: false,
                                                regenVisual: false,
                                              })
                                            }
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                                          >
                                            <Save className="h-3.5 w-3.5" />
                                            Save Edits
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() =>
                                              void handleSaveAndRegenerateScene(sc, {
                                                regenAudio: false,
                                                regenVisual: true,
                                              })
                                            }
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                                          >
                                            {isBusy ? (
                                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                              <Wand2 className="h-3.5 w-3.5" />
                                            )}
                                            Regenerate Visual
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() =>
                                              void handleSaveAndRegenerateScene(sc, {
                                                regenAudio: true,
                                                regenVisual: false,
                                              })
                                            }
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                                          >
                                            <Volume2 className="h-3.5 w-3.5" />
                                            Regenerate Voice + Clip
                                          </button>
                                        </div>
                                      </div>

                                      {/* Caption-Synced Visual Beats & Transitions Strip */}
                                      {sc.visualBeats && sc.visualBeats.length > 0 && (
                                        <div className="xl:col-span-12 border-t border-slate-800/80 pt-3 space-y-2">
                                          <div className="flex items-center justify-between text-[11px] text-slate-400">
                                            <span className="font-medium text-slate-300 flex items-center gap-1.5">
                                              <Sparkles className="h-3.5 w-3.5 text-blue-400" />
                                              Caption-Synced Image Beats ({sc.visualBeats.length})
                                            </span>
                                            <span>Smooth xfade transitions synced to voice timing</span>
                                          </div>
                                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                                            {sc.visualBeats.map((beat, bIdx) => (
                                              <div
                                                key={beat.id || `${sc.id}-beat-${bIdx}`}
                                                className="overflow-hidden rounded-lg border border-slate-800 bg-[#0B1120] flex flex-col"
                                              >
                                                <div className="relative aspect-video w-full bg-slate-950 overflow-hidden">
                                                  {beat.imageUrl ? (
                                                    <img
                                                      src={`${beat.imageUrl}?t=${encodeURIComponent(
                                                        sc.updatedAt
                                                      )}`}
                                                      alt={beat.searchQuery || beat.captionText}
                                                      referrerPolicy="no-referrer"
                                                      className="h-full w-full object-cover"
                                                    />
                                                  ) : (
                                                    <div className="flex h-full w-full items-center justify-center text-[10px] text-slate-500">
                                                      Graphic fallback
                                                    </div>
                                                  )}
                                                  <div className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-slate-100 tabular-nums">
                                                    {beat.startSec.toFixed(1)}s–{beat.endSec.toFixed(1)}s
                                                  </div>
                                                  <div className="absolute top-1 right-1 rounded bg-blue-950/85 border border-blue-500/40 px-1.5 py-0.5 text-[10px] text-blue-200">
                                                    {beat.transition}
                                                  </div>
                                                </div>
                                                <div className="p-2 space-y-1 flex-1 flex flex-col justify-between">
                                                  <p
                                                    className="line-clamp-2 text-[11px] leading-snug text-slate-200"
                                                    dir="auto"
                                                    title={beat.captionText}
                                                  >
                                                    {beat.captionText}
                                                  </p>
                                                  <p
                                                    className="truncate text-[10px] text-slate-500"
                                                    title={
                                                      beat.sourceCredit
                                                        ? `${beat.searchQuery} · ${beat.sourceCredit}`
                                                        : beat.searchQuery
                                                    }
                                                  >
                                                    {beat.searchQuery}
                                                    {beat.sourceCredit ? ` · ${beat.sourceCredit}` : ''}
                                                  </p>
                                                </div>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB 2: Final Video Player, Thumbnail, QC & Export Downloads */}
              {activeTab === 'export' && (
                <div className="space-y-6">
                  {!activeProject.finalVideoUrl ? (
                    <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-8 text-center text-sm text-slate-400">
                      {isRunningStatus(activeProject.status)
                        ? 'Final MP4 will appear here once scene production and FFmpeg assembly finish.'
                        : 'Final MP4 not assembled yet. Resume production or click Re-Assemble Final MP4.'}
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                        <div className="space-y-3 xl:col-span-8">
                          <div className="overflow-hidden rounded-xl border border-slate-800 bg-black">
                            <video
                              controls
                              poster={activeProject.thumbnailUrl || undefined}
                              src={`${activeProject.finalVideoUrl}?t=${encodeURIComponent(
                                activeProject.updatedAt
                              )}`}
                              className={
                                activeProject.aspectRatio === '9:16'
                                  ? 'aspect-[9/16] max-h-[540px] mx-auto'
                                  : 'aspect-video w-full'
                              }
                            />
                          </div>

                          {activeProject.exportPack && (
                            <div className="flex flex-wrap gap-2">
                              {activeProject.exportPack.finalVideoUrl && (
                                <button
                                  type="button"
                                  disabled={downloadingAssetKey === 'lf-mp4'}
                                  onClick={async () => {
                                    setDownloadingAssetKey('lf-mp4');
                                    try {
                                      await downloadFileSafely(
                                        activeProject.exportPack!.finalVideoUrl!,
                                        `${activeProject.id}-master.mp4`
                                      );
                                    } catch (err) {
                                      onError?.(
                                        err instanceof Error ? err.message : 'Download failed.'
                                      );
                                    } finally {
                                      setDownloadingAssetKey(null);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                                >
                                  {downloadingAssetKey === 'lf-mp4' ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5" />
                                  )}
                                  Download Master MP4 (
                                  {(activeProject.exportPack.fileSizeBytes / (1024 * 1024)).toFixed(
                                    1
                                  )}{' '}
                                  MB)
                                </button>
                              )}
                              {[
                                {
                                  key: 'lf-thumb',
                                  url: activeProject.exportPack.thumbnailUrl,
                                  label:
                                    activeProject.aspectRatio === '9:16'
                                      ? '9:16 Thumbnail JPG'
                                      : '16:9 Thumbnail JPG',
                                  name: `${activeProject.id}-thumbnail.jpg`,
                                },
                                {
                                  key: 'lf-srt',
                                  url: activeProject.exportPack.srtUrl,
                                  label: 'Subtitles .SRT',
                                  name: `${activeProject.id}.srt`,
                                },
                                {
                                  key: 'lf-vtt',
                                  url: activeProject.exportPack.vttUrl,
                                  label: 'Subtitles .VTT',
                                  name: `${activeProject.id}.vtt`,
                                },
                                {
                                  key: 'lf-md',
                                  url: activeProject.exportPack.scriptMdUrl,
                                  label: 'Full Script .MD',
                                  name: `${activeProject.id}-script.md`,
                                },
                                {
                                  key: 'lf-json',
                                  url: activeProject.exportPack.metadataJsonUrl,
                                  label: 'YouTube Metadata JSON',
                                  name: `${activeProject.id}-metadata.json`,
                                },
                              ]
                                .filter((item) => Boolean(item.url))
                                .map((item) => (
                                  <button
                                    key={item.key}
                                    type="button"
                                    disabled={downloadingAssetKey === item.key}
                                    onClick={async () => {
                                      setDownloadingAssetKey(item.key);
                                      try {
                                        await downloadFileSafely(item.url!, item.name);
                                      } catch (err) {
                                        onError?.(
                                          err instanceof Error ? err.message : 'Download failed.'
                                        );
                                      } finally {
                                        setDownloadingAssetKey(null);
                                      }
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                                  >
                                    {downloadingAssetKey === item.key ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Download className="h-3.5 w-3.5" />
                                    )}
                                    {item.label}
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>

                        {/* Cover Thumbnail + Quality Control */}
                        <div className="space-y-4 xl:col-span-4">
                          {activeProject.thumbnailUrl && (() => {
                            const thumbIns = activeProject.exportPack?.thumbnailInsights;
                            const ctrScore = thumbIns?.ctrScore ?? null;
                            const layoutOptions: Array<{ id: ThumbnailLayoutStyle; label: string }> = [
                              { id: 'impact-collage', label: 'Collage' },
                              { id: 'hero-split', label: 'Hero Split' },
                              { id: 'cinematic-duo', label: 'Duo' },
                              { id: 'bold-poster', label: 'Poster' },
                            ];
                            return (
                              <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-3.5 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-slate-200">
                                    {activeProject.aspectRatio === '9:16'
                                      ? 'High-CTR 9:16 Cover (1080×1920)'
                                      : 'High-CTR 16:9 Cover (1280×720)'}
                                  </span>
                                  {ctrScore !== null && (
                                    <span
                                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                                        ctrScore >= 82
                                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                          : ctrScore >= 65
                                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                          : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                      }`}
                                    >
                                      <Sparkles className="h-3 w-3" />
                                      CTR {ctrScore}/100
                                    </span>
                                  )}
                                </div>

                                <img
                                  src={`${activeProject.thumbnailUrl}?t=${encodeURIComponent(
                                    activeProject.updatedAt
                                  )}`}
                                  alt={
                                    activeProject.aspectRatio === '9:16'
                                      ? 'Vertical Cover Thumbnail'
                                      : 'YouTube Cover'
                                  }
                                  className={
                                    activeProject.aspectRatio === '9:16'
                                      ? 'aspect-[9/16] max-h-[420px] mx-auto rounded-lg border border-slate-700/80 object-cover'
                                      : 'aspect-video w-full rounded-lg border border-slate-700/80 object-cover'
                                  }
                                />

                                {thumbIns && (
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                                    <span>{thumbIns.imageCount} images composited</span>
                                    <span>·</span>
                                    <span>{thumbIns.wordCount} caption words</span>
                                    {thumbIns.activeAccentWord && (
                                      <>
                                        <span>·</span>
                                        <span className="text-amber-300">
                                          Pop: “{thumbIns.activeAccentWord}”
                                        </span>
                                      </>
                                    )}
                                  </div>
                                )}

                                {/* Layout Picker */}
                                <div className="grid grid-cols-4 gap-1.5">
                                  {layoutOptions.map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      disabled={thumbBusy}
                                      onClick={() => {
                                        setThumbLayoutDraft(opt.id);
                                        void handleRegenerateThumbnail({ layout: opt.id });
                                      }}
                                      className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition ${
                                        thumbLayoutDraft === opt.id
                                          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                                          : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
                                      } disabled:opacity-50`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>

                                {/* Editable Big Caption & Top Retention Badge */}
                                <div className="space-y-2">
                                  <div>
                                    <label className="mb-1 block text-[11px] font-medium text-slate-400">
                                      Big Caption (2–5 punchy words work best)
                                    </label>
                                    <input
                                      type="text"
                                      value={thumbCaptionDraft}
                                      onChange={(e) => setThumbCaptionDraft(e.target.value)}
                                      placeholder="e.g. NO SIGNAL IN 1996?"
                                      dir="auto"
                                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                                    />
                                  </div>
                                  <div className="flex items-end gap-2">
                                    <div className="flex-1">
                                      <label className="mb-1 block text-[11px] font-medium text-slate-400">
                                        Hook Badge
                                      </label>
                                      <input
                                        type="text"
                                        value={thumbBadgeDraft}
                                        onChange={(e) => setThumbBadgeDraft(e.target.value)}
                                        placeholder="WAIT FOR END"
                                        dir="auto"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      disabled={thumbBusy}
                                      onClick={() => void handleRegenerateThumbnail()}
                                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                                    >
                                      {thumbBusy ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="h-3.5 w-3.5" />
                                      )}
                                      Upgrade Cover
                                    </button>
                                  </div>
                                </div>

                                {/* One-Click Retention Concept Suggestions */}
                                {thumbIns?.concepts && thumbIns.concepts.length > 0 && (
                                  <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                                    <p className="text-[11px] font-medium text-slate-300">
                                      High-CTR Hook Ideas (Click to Apply)
                                    </p>
                                    <div className="space-y-1.5">
                                      {thumbIns.concepts.map((concept) => (
                                        <button
                                          key={concept.id}
                                          type="button"
                                          disabled={thumbBusy}
                                          onClick={() => {
                                            setThumbCaptionDraft(concept.caption);
                                            setThumbBadgeDraft(concept.badgeText);
                                            setThumbLayoutDraft(concept.layout);
                                            void handleRegenerateThumbnail({
                                              layout: concept.layout,
                                              caption: concept.caption,
                                              badgeText: concept.badgeText,
                                              accentWord: concept.accentWord,
                                              emojis: concept.emojis,
                                            });
                                          }}
                                          className="w-full rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-left transition hover:border-amber-500/50 hover:bg-slate-800/80 disabled:opacity-50"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span
                                              dir="auto"
                                              className="truncate text-xs font-semibold text-slate-100"
                                            >
                                              {concept.caption}
                                            </span>
                                            <span className="shrink-0 text-[10px] font-semibold text-emerald-300">
                                              {concept.ctrScore}
                                            </span>
                                          </div>
                                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                                            <span className="text-amber-300">{concept.technique}</span>
                                            <span>·</span>
                                            <span className="truncate">{concept.rationale}</span>
                                          </div>
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Retention & CTR Tips Checklist */}
                                {thumbIns?.tips && thumbIns.tips.length > 0 && (
                                  <div className="border-t border-slate-800 pt-2">
                                    <button
                                      type="button"
                                      onClick={() => setShowThumbTips((prev) => !prev)}
                                      className="flex w-full items-center justify-between text-[11px] font-medium text-slate-300 hover:text-slate-100"
                                    >
                                      <span>Retention & Click Tips ({thumbIns.tips.length})</span>
                                      {showThumbTips ? (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                      ) : (
                                        <ChevronRight className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                    {showThumbTips && (
                                      <div className="mt-2 space-y-1.5">
                                        {thumbIns.tips.map((tip) => (
                                          <div
                                            key={tip.id}
                                            className="flex items-start gap-1.5 text-[11px]"
                                          >
                                            {tip.status === 'pass' ? (
                                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                            ) : tip.status === 'warn' ? (
                                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                                            ) : (
                                              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                                            )}
                                            <div>
                                              <p className="font-medium text-slate-200">{tip.label}</p>
                                              <p className="text-slate-400">{tip.detail}</p>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {activeProject.qcReport && (
                            <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-4 space-y-2.5">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-slate-200">
                                  Quality Control Report
                                </span>
                                <span
                                  className={`text-xs font-medium ${
                                    activeProject.qcReport.passed
                                      ? 'text-emerald-400'
                                      : 'text-amber-400'
                                  }`}
                                >
                                  {activeProject.qcReport.passed ? 'Passed' : 'Needs Review'}
                                </span>
                              </div>
                              <div className="space-y-2">
                                {activeProject.qcReport.checks.map((chk) => (
                                  <div
                                    key={chk.name}
                                    className="flex items-start gap-2 text-xs text-slate-300"
                                  >
                                    <CheckCircle2
                                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                        chk.status === 'pass'
                                          ? 'text-emerald-400'
                                          : chk.status === 'warn'
                                          ? 'text-amber-400'
                                          : 'text-rose-400'
                                      }`}
                                    />
                                    <div>
                                      <p className="font-medium text-slate-200">{chk.name}</p>
                                      <p className="text-slate-400">{chk.detail}</p>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* YouTube SEO & Chapters Packaging */}
                      {activeProject.exportPack && (
                        <div className="grid grid-cols-1 gap-5 rounded-xl border border-slate-800 bg-[#0F172A] p-5 lg:grid-cols-2">
                          <div className="space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                                YouTube Title & Description
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyText(
                                    'desc',
                                    `${activeProject.exportPack!.youtubeTitle}\n\n${
                                      activeProject.exportPack!.description
                                    }`
                                  )
                                }
                                className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                              >
                                <Copy className="h-3.5 w-3.5" />
                                {copiedKey === 'desc' ? 'Copied' : 'Copy Title & Desc'}
                              </button>
                            </div>
                            <p className="text-sm font-semibold text-slate-100">
                              {activeProject.exportPack.youtubeTitle}
                            </p>
                            <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#0B1120] p-3 text-xs text-slate-300 font-sans">
                              {activeProject.exportPack.description}
                            </pre>
                          </div>

                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                                  Chapter Timestamps &amp; Tags
                                </span>
                                {activeProject.exportPack.chapterValidation && (
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                      activeProject.exportPack.chapterValidation.passed
                                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                        : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                    }`}
                                  >
                                    {activeProject.exportPack.chapterValidation.passed
                                      ? `YouTube Valid (${activeProject.exportPack.chapterValidation.chapterCount})`
                                      : `${activeProject.exportPack.chapterValidation.issues.length} Chapter Issue(s)`}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyText(
                                    'chapters',
                                    activeProject.exportPack!.chaptersText
                                  )
                                }
                                className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                              >
                                <Copy className="h-3.5 w-3.5" />
                                {copiedKey === 'chapters' ? 'Copied' : 'Copy Chapters'}
                              </button>
                            </div>
                            <pre className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#0B1120] p-3 font-mono text-xs text-slate-200">
                              {activeProject.exportPack.chaptersText}
                            </pre>
                            {activeProject.exportPack.chapterValidation &&
                              activeProject.exportPack.chapterValidation.issues.length > 0 && (
                                <p className="text-[11px] text-amber-300">
                                  {activeProject.exportPack.chapterValidation.issues.join(' · ')}
                                </p>
                              )}
                            <p className="text-xs text-slate-400">
                              Tags: {activeProject.exportPack.tags.join(' · ')}
                            </p>
                          </div>
                        </div>
                      )}

                      {/* Comment Engagement Engine for Long-Form Video */}
                      <CommentStrategyPanel
                        strategy={activeProject.exportPack?.commentStrategy}
                        titleLabel="Comment Engagement Strategy (Long-Form)"
                        busy={commentBusy}
                        error={commentError}
                        onGenerate={async () => {
                          setCommentBusy(true);
                          setCommentError(null);
                          try {
                            const res = await fetch(
                              `/api/long-form/projects/${encodeURIComponent(activeProject.id)}/comment-strategy`,
                              {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ useAi: true }),
                              }
                            );
                            const payload = (await res.json().catch(() => ({}))) as {
                              project?: LongFormProject;
                              error?: string;
                            };
                            if (!res.ok) {
                              throw new Error(payload.error || 'Failed to generate comment strategy.');
                            }
                            if (payload.project) {
                              setDetail((prev) =>
                                prev ? { ...prev, project: payload.project! } : prev
                              );
                            }
                          } catch (err) {
                            const msg =
                              err instanceof Error
                                ? err.message
                                : 'Failed to generate comment strategy.';
                            setCommentError(msg);
                          } finally {
                            setCommentBusy(false);
                          }
                        }}
                      />
                    </>
                  )}
                </div>
              )}

              {/* TAB 3: Plan, Research Sources & Job Logs */}
              {activeTab === 'plan' && (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-3">
                    <h4 className="text-sm font-semibold text-slate-100">
                      Production Plan & Word Budget
                    </h4>
                    {activeProject.plan ? (
                      <div className="space-y-2 text-xs text-slate-300">
                        <p>
                          <span className="text-slate-400">Format:</span>{' '}
                          {activeProject.plan.format} · {activeProject.plan.tone}
                        </p>
                        <p>
                          <span className="text-slate-400">Target Audience:</span>{' '}
                          {activeProject.plan.targetAudience}
                        </p>
                        <p className="tabular-nums">
                          <span className="text-slate-400">Budget:</span>{' '}
                          {activeProject.plan.totalTargetWords} words @{' '}
                          {activeProject.plan.targetWpm} WPM across{' '}
                          {activeProject.plan.chapters.length} chapters
                        </p>
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          {activeProject.plan.chapters.map((c) => (
                            <div key={c.orderIndex} className="text-xs">
                              <p className="font-medium text-slate-200">
                                {c.orderIndex + 1}. {c.title} ({c.targetMinutes}m · {c.targetWords}{' '}
                                words)
                              </p>
                              <p className="text-slate-400">{c.goal}</p>
                            </div>
                          ))}
                        </div>
                        {activeProject.plan.continuitySheet && (
                          <div className="mt-3 space-y-1.5 border-t border-slate-800 pt-3">
                            <p className="font-semibold text-blue-300">
                              Story Continuity Sheet (Character, Props &amp; Era)
                            </p>
                            {activeProject.plan.continuitySheet.protagonist && (
                              <p>
                                <span className="text-slate-400">Protagonist:</span>{' '}
                                {activeProject.plan.continuitySheet.protagonist}
                              </p>
                            )}
                            {activeProject.plan.continuitySheet.outfit && (
                              <p>
                                <span className="text-slate-400">Outfit:</span>{' '}
                                {activeProject.plan.continuitySheet.outfit}
                              </p>
                            )}
                            {activeProject.plan.continuitySheet.keyProps && (
                              <p>
                                <span className="text-slate-400">Key Props:</span>{' '}
                                {activeProject.plan.continuitySheet.keyProps}
                              </p>
                            )}
                            {activeProject.plan.continuitySheet.eraSetting && (
                              <p>
                                <span className="text-slate-400">Era / Setting:</span>{' '}
                                {activeProject.plan.continuitySheet.eraSetting}
                              </p>
                            )}
                            {activeProject.plan.continuitySheet.cameraStyle && (
                              <p>
                                <span className="text-slate-400">Camera Style:</span>{' '}
                                {activeProject.plan.continuitySheet.cameraStyle}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">Plan pending...</p>
                    )}
                  </div>

                  <div className="space-y-5">
                    <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-3">
                      <h4 className="text-sm font-semibold text-slate-100">
                        Research Brief & Source Grounding
                      </h4>
                      {activeProject.research ? (
                        <div className="space-y-2.5 text-xs text-slate-300">
                          <p className="text-slate-400">
                            {activeProject.research.knowledgeDisclaimer}
                          </p>
                          <p>{activeProject.research.summary}</p>
                          {activeProject.research.researchedSources.length > 0 && (
                            <div className="space-y-1 border-t border-slate-800 pt-2">
                              <p className="font-medium text-slate-200">Verified Web Sources:</p>
                              {activeProject.research.researchedSources.map((src) => (
                                <a
                                  key={src.uri}
                                  href={src.uri}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex items-center gap-1.5 text-blue-400 hover:underline truncate"
                                >
                                  <ExternalLink className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{src.title || src.uri}</span>
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500">Research brief pending...</p>
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-2.5">
                      <h4 className="text-sm font-semibold text-slate-100">Agent Stage History</h4>
                      {activeJobs.length === 0 ? (
                        <p className="text-xs text-slate-500">No stage logs recorded yet.</p>
                      ) : (
                        <div className="space-y-1.5 text-xs">
                          {activeJobs.map((j) => (
                            <div
                              key={j.id}
                              className="flex items-center justify-between gap-3 border-b border-slate-800/70 pb-1.5"
                            >
                              <span className="font-mono text-slate-300">{j.stage}</span>
                              <span className="text-slate-400 truncate flex-1">{j.detail}</span>
                              <span
                                className={
                                  j.status === 'completed'
                                    ? 'text-emerald-400'
                                    : j.status === 'failed'
                                    ? 'text-rose-400'
                                    : 'text-blue-400'
                                }
                              >
                                {j.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
