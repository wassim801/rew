import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CopyPlus,
  Crosshair,
  Download,
  Film,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  Wand2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AudioAssetRecord,
  BgmVibe,
  CameraEnergy,
  CameraFocusKeyframe,
  CameraShotMotion,
  CropFocusMode,
  EditDecisionPlan,
  EditingProfileId,
  EditingProfileSpec,
  HighlightRecord,
  HookOverlayStyle,
  JumpCutPacing,
  LogoPosition,
  ProjectRecord,
  RemixSegment,
  SfxCueType,
  SfxMode,
  SubtitleStylePreset,
  ThumbnailVibeStyle,
  TransitionStyle,
  WordTimestamp,
} from '../types/studio';
import { formatTimecode, isArabicText } from '../utils/format';
import { downloadFileSafely } from '../utils/downloadFile';
import { CommentStrategyPanel } from '../components/CommentStrategyPanel';
import type { StudioPage } from '../components/Sidebar';

interface ClipEditorPageProps {
  project: ProjectRecord | null;
  highlights: HighlightRecord[];
  selectedHighlightId: string | null;
  editingProfiles: EditingProfileSpec[];
  audioAssets: AudioAssetRecord[];
  ctaOverlayText?: string;
  onSelectHighlight: (id: string) => void;
  onSaveHighlight: (id: string, patch: Partial<HighlightRecord>) => Promise<HighlightRecord>;
  onRegenerateThumbnail: (
    id: string,
    overrides?: Partial<HighlightRecord>
  ) => Promise<HighlightRecord>;
  onAiCameraTrack: (id: string) => Promise<HighlightRecord>;
  onRenderClip: (id: string) => Promise<void>;
  onAutoHealClip: (id: string) => Promise<void>;
  onComplianceAudit: (id: string) => Promise<HighlightRecord>;
  onRefreshYoutubeIntel: (
    id: string,
    opts?: { optimizeWithAi?: boolean; refreshEdl?: boolean }
  ) => Promise<HighlightRecord>;
  onGenerateCommentStrategy: (
    id: string,
    opts?: { useAi?: boolean }
  ) => Promise<HighlightRecord>;
  onGenerateAbVariants: (id: string) => Promise<HighlightRecord[]>;
  onExportClip: (id: string) => Promise<void>;
  onAttachLocalVideo: (projectId: string, file: File) => Promise<void>;
  onRetryYouTubeDownload: (projectId: string, cookie: string) => Promise<void>;
  onUploadProjectLogo: (
    projectId: string,
    file: File,
    opts?: { position?: LogoPosition; sizePct?: number; opacity?: number }
  ) => Promise<void>;
  onUpdateProjectLogo: (
    projectId: string,
    patch: { position?: LogoPosition; sizePct?: number; opacity?: number }
  ) => Promise<void>;
  onRemoveProjectLogo: (projectId: string) => Promise<void>;
  onNavigate: (page: StudioPage) => void;
}

export function ClipEditorPage({
  project,
  highlights,
  selectedHighlightId,
  editingProfiles,
  audioAssets,
  ctaOverlayText,
  onSelectHighlight,
  onSaveHighlight,
  onRegenerateThumbnail,
  onAiCameraTrack,
  onRenderClip,
  onAutoHealClip,
  onComplianceAudit,
  onRefreshYoutubeIntel,
  onGenerateCommentStrategy,
  onGenerateAbVariants,
  onExportClip,
  onAttachLocalVideo,
  onRetryYouTubeDownload,
  onUploadProjectLogo,
  onUpdateProjectLogo,
  onRemoveProjectLogo,
  onNavigate,
}: ClipEditorPageProps) {
  const projectHighlights = useMemo(
    () => (project ? highlights.filter((h) => h.projectId === project.id) : highlights),
    [project, highlights]
  );

  const activeHighlight = useMemo(() => {
    if (selectedHighlightId) {
      const found = projectHighlights.find((h) => h.id === selectedHighlightId);
      if (found) return found;
    }
    return projectHighlights[0] ?? null;
  }, [projectHighlights, selectedHighlightId]);

  const [title, setTitle] = useState('');
  const [hookHeadline, setHookHeadline] = useState('');
  const [hookStyle, setHookStyle] = useState<HookOverlayStyle>('auto');
  const [description, setDescription] = useState('');
  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(15);
  const [editingProfile, setEditingProfile] = useState<EditingProfileId>('Minimal');
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStylePreset>('clean');
  const [highlightColor, setHighlightColor] = useState('#3B82F6');
  const [cropMode, setCropMode] = useState<CropFocusMode>('center');
  const [dynamicZoom, setDynamicZoom] = useState(false);
  const [jumpCutPacing, setJumpCutPacing] = useState<JumpCutPacing>('auto');
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [logoEnabled, setLogoEnabled] = useState(true);
  const [ctaOverlayEnabled, setCtaOverlayEnabled] = useState(true);
  const [logoBusy, setLogoBusy] = useState(false);
  const [draftLogoPos, setDraftLogoPos] = useState<LogoPosition>('top-right');
  const [draftLogoSize, setDraftLogoSize] = useState(16);
  const [draftLogoOpacity, setDraftLogoOpacity] = useState(0.92);
  const [bgmVibe, setBgmVibe] = useState<BgmVibe>('auto');
  const [customBgmId, setCustomBgmId] = useState<string | null>(null);
  const [transitionStyle, setTransitionStyle] = useState<TransitionStyle>('auto');
  const [cameraEnergy, setCameraEnergy] = useState<CameraEnergy>('auto');
  const [sfxMode, setSfxMode] = useState<SfxMode>('auto');
  const [hookSfx, setHookSfx] = useState<SfxCueType | 'auto' | 'none'>('auto');
  const [customSfxId, setCustomSfxId] = useState<string | null>(null);
  const [thumbnailText, setThumbnailText] = useState('');
  const [thumbnailEmojisInput, setThumbnailEmojisInput] = useState('');
  const [thumbnailStyle, setThumbnailStyle] = useState<ThumbnailVibeStyle>('auto');
  const [editSegments, setEditSegments] = useState<RemixSegment[]>([]);
  const [focusKeyframes, setFocusKeyframes] = useState<CameraFocusKeyframe[]>([]);
  const [selectedKfIdx, setSelectedKfIdx] = useState<number | null>(null);
  const [activeSegIdx, setActiveSegIdx] = useState(0);
  const [previewMode, setPreviewMode] = useState<'rendered' | 'source' | 'thumbnail'>('rendered');
  const [currentPlayTime, setCurrentPlayTime] = useState(0);

  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [regeneratingThumb, setRegeneratingThumb] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [trackingCamera, setTrackingCamera] = useState(false);
  const [healing, setHealing] = useState(false);
  const [auditingCompliance, setAuditingCompliance] = useState(false);
  const [refreshingIntel, setRefreshingIntel] = useState(false);
  const [polishingIntel, setPolishingIntel] = useState(false);
  const [edlPlan, setEdlPlan] = useState<EditDecisionPlan | null>(null);
  const [generatingVariants, setGeneratingVariants] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copyTab, setCopyTab] = useState<'tiktok' | 'reels' | 'shorts' | 'x' | 'facebook'>('tiktok');
  const [copiedCopyKey, setCopiedCopyKey] = useState<string | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [retryCookie, setRetryCookie] = useState('');
  const [upgradingSource, setUpgradingSource] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [videoBuffering, setVideoBuffering] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [alignedCues, setAlignedCues] = useState<
    Array<{ start: number; end: number; speaker: string; text: string; words?: WordTimestamp[] }>
  >([]);
  const [aligningCues, setAligningCues] = useState(false);

  const sourceVideoRef = useRef<HTMLVideoElement | null>(null);
  const secondaryVideoRef = useRef<HTMLVideoElement | null>(null);
  const renderedVideoRef = useRef<HTMLVideoElement | null>(null);
  const attachFileRef = useRef<HTMLInputElement | null>(null);
  const logoUploadRef = useRef<HTMLInputElement | null>(null);
  const resumeAutoPlayRef = useRef(false);

  useEffect(() => {
    if (!project?.logo) return;
    setDraftLogoPos(project.logo.position);
    setDraftLogoSize(project.logo.sizePct);
    setDraftLogoOpacity(project.logo.opacity);
  }, [project?.id, project?.logo]);

  useEffect(() => {
    if (!activeHighlight) return;
    setTitle(activeHighlight.title);
    setHookHeadline(activeHighlight.hookHeadline ?? '');
    setHookStyle(activeHighlight.hookStyle ?? 'auto');
    setDescription(activeHighlight.description);
    setStartTime(activeHighlight.startTime);
    setEndTime(activeHighlight.endTime);
    setEditingProfile(activeHighlight.editingProfile);
    setSubtitleStyle(activeHighlight.subtitleStyle);
    setHighlightColor(activeHighlight.highlightColor);
    setCropMode(activeHighlight.cropMode);
    setDynamicZoom(activeHighlight.dynamicZoom);
    setJumpCutPacing(activeHighlight.jumpCutPacing ?? 'auto');
    setNormalizeAudio(activeHighlight.normalizeAudio);
    setWatermarkEnabled(activeHighlight.watermarkEnabled);
    setLogoEnabled(activeHighlight.logoEnabled !== false);
    setCtaOverlayEnabled(activeHighlight.ctaOverlayEnabled !== false);
    setBgmVibe(activeHighlight.bgmVibe ?? 'auto');
    setCustomBgmId(activeHighlight.customBgmId ?? null);
    setTransitionStyle(activeHighlight.transitionStyle ?? 'auto');
    setCameraEnergy(activeHighlight.cameraEnergy ?? 'auto');
    setSfxMode(activeHighlight.sfxMode ?? 'auto');
    setHookSfx(activeHighlight.hookSfx ?? 'auto');
    setCustomSfxId(activeHighlight.customSfxId ?? null);
    setThumbnailText(activeHighlight.thumbnailText ?? '');
    setThumbnailEmojisInput((activeHighlight.thumbnailEmojis ?? []).join(' '));
    setThumbnailStyle(activeHighlight.thumbnailStyle ?? 'auto');
    setEditSegments(activeHighlight.editSegments ? activeHighlight.editSegments.map((s) => ({ ...s })) : []);
    setFocusKeyframes(
      activeHighlight.focusKeyframes ? activeHighlight.focusKeyframes.map((k) => ({ ...k })) : []
    );
    setEdlPlan(
      activeHighlight.youtubeIntelligence?.editDecisionPlan
        ? {
            ...activeHighlight.youtubeIntelligence.editDecisionPlan,
            decisions: activeHighlight.youtubeIntelligence.editDecisionPlan.decisions.map((d) => ({
              ...d,
            })),
          }
        : null
    );
    setSelectedKfIdx(null);
    setActiveSegIdx(0);
    setPreviewMode(activeHighlight.renderedVideoUrl ? 'rendered' : 'source');
    setCurrentPlayTime(
      activeHighlight.renderedVideoUrl || (activeHighlight.editSegments?.length ?? 0) > 0
        ? 0
        : activeHighlight.startTime
    );
    setIsPlaying(false);
    setVideoError(null);
  }, [activeHighlight?.id, activeHighlight?.renderedVideoUrl]);

  useEffect(() => {
    if (!activeHighlight?.youtubeIntelligence?.editDecisionPlan) return;
    setEdlPlan({
      ...activeHighlight.youtubeIntelligence.editDecisionPlan,
      decisions: activeHighlight.youtubeIntelligence.editDecisionPlan.decisions.map((d) => ({
        ...d,
      })),
    });
  }, [activeHighlight?.youtubeIntelligence?.evaluatedAt]);

  // Fetch voice-aligned subtitle cues for exact Live Source Preview sync
  useEffect(() => {
    if (!activeHighlight || !project || project.hasLocalVideoFile === false) {
      setAlignedCues([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setAligningCues(true);
      try {
        const res = await fetch(
          `/api/highlights/${encodeURIComponent(
            activeHighlight.id
          )}/aligned-subtitles?start=${startTime.toFixed(2)}&end=${endTime.toFixed(2)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          cues?: Array<{
            start: number;
            end: number;
            speaker: string;
            text: string;
            words?: WordTimestamp[];
          }>;
        };
        if (!cancelled && Array.isArray(data.cues)) {
          setAlignedCues(data.cues);
        }
      } catch {
        // Fallback smoothly to project.transcript chunks
      } finally {
        if (!cancelled) setAligningCues(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeHighlight?.id, project?.id, project?.hasLocalVideoFile, startTime, endTime]);

  const isRemix = editSegments.length > 0;
  const activeSeg = isRemix ? editSegments[Math.min(activeSegIdx, editSegments.length - 1)] : null;
  const segStart = activeSeg ? activeSeg.startTime : startTime;
  const segEnd = activeSeg ? activeSeg.endTime : endTime;

  // Keep source preview synced to startTime once video metadata is ready
  useEffect(() => {
    const el = sourceVideoRef.current;
    if (previewMode === 'source' && el && activeHighlight && el.readyState >= 1) {
      if (Math.abs(el.currentTime - segStart) > 0.25) {
        el.currentTime = segStart;
      }
      if (!isRemix) {
        setCurrentPlayTime(segStart);
      }
    }
  }, [previewMode, segStart, activeHighlight?.id, activeSegIdx, isRemix]);

  // Build rhythmic 2-4 word display phrases preserving word-level timestamps when available
  const previewSubtitlePhrases = useMemo(() => {
    const clipDur = Math.max(1, endTime - startTime);
    const sourceCues: Array<{
      start: number;
      end: number;
      speaker: string;
      text: string;
      words?: WordTimestamp[];
    }> =
      alignedCues.length > 0
        ? alignedCues
        : (project?.transcript ?? [])
            .filter((s) => s.end > startTime && s.start < endTime)
            .map((s) => ({
              start: Math.max(0, s.start - startTime),
              end: Math.min(clipDur, s.end - startTime),
              speaker: s.speaker,
              text: s.text,
            }));

    const out: Array<{ start: number; end: number; text: string; words?: WordTimestamp[] }> = [];
    for (const cue of sourceCues) {
      const cStart = Math.max(0, cue.start);
      const cEnd = Math.min(clipDur, cue.end);
      if (cEnd - cStart < 0.15) continue;
      const cueWords =
        Array.isArray(cue.words) && cue.words.length > 0
          ? cue.words
          : cue.text
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .map((w) => ({ word: w, start: -1, end: -1 }));
      if (!cueWords.length) continue;

      const groups: Array<Array<{ word: string; start: number; end: number }>> = [];
      let cur: Array<{ word: string; start: number; end: number }> = [];
      for (const item of cueWords) {
        const len = [...cur.map((c) => c.word), item.word].join(' ').length;
        if (cur.length >= 4 || (cur.length >= 2 && len > 22)) {
          groups.push(cur);
          cur = [item];
        } else {
          cur.push(item);
        }
      }
      if (cur.length) groups.push(cur);

      const totalW =
        groups.reduce((acc, g) => acc + Math.max(2, g.map((w) => w.word).join('').length), 0) || 1;
      const dur = Math.max(0.25, cEnd - cStart);
      let cursor = cStart;
      for (let i = 0; i < groups.length; i++) {
        const grp = groups[i];
        const hasExact = grp.every((w) => w.start >= 0 && w.end > w.start);
        let gStart: number;
        let gEnd: number;
        let wordsOut: WordTimestamp[] | undefined;
        if (hasExact) {
          gStart = Math.max(0, grp[0].start);
          gEnd = Math.min(clipDur, Math.max(gStart + 0.18, grp[grp.length - 1].end));
          wordsOut = grp;
        } else {
          const w = Math.max(2, grp.map((x) => x.word).join('').length);
          const fDur = i === groups.length - 1 ? cEnd - cursor : (dur * w) / totalW;
          gStart = cursor;
          gEnd = Math.min(clipDur, Math.max(gStart + 0.2, gStart + fDur));
        }
        out.push({
          start: gStart,
          end: gEnd,
          text: grp.map((x) => x.word).join(' '),
          words: wordsOut,
        });
        cursor = gEnd;
      }
    }
    return out;
  }, [alignedCues, project?.transcript, startTime, endTime]);

  const previewReactions = useMemo(() => {
    const clipDur = Math.max(1, endTime - startTime);
    const rules: Array<{ re: RegExp; emoji: string }> = [
      { re: /\b(shock|shocked|omg|what|crazy|insane|unbelievable|no way|scream|wait)\b/i, emoji: '😱' },
      { re: /\b(fire|clutch|win|winner|best|lit|insane|goat|amazing|incredible)\b/i, emoji: '🔥' },
      { re: /\b(tip|hack|smart|idea|secret|genius|learned|truth|reason)\b/i, emoji: '💡' },
      { re: /\b(gift|present|unbox|prize|free|deal|kitsch|love|cute)\b/i, emoji: '🎁' },
      { re: /\b(wrong|mistake|fail|warning|never|stop|oops|alert|avoid)\b/i, emoji: '🚨' },
      { re: /\b(lol|haha|funny|laugh|joke|comedy|hilarious)\b/i, emoji: '😂' },
      { re: /\b(boom|fast|instant|power|boost|zap|energy)\b/i, emoji: '⚡' },
    ];
    const pops: Array<{ emoji: string; timeSec: number }> = [];
    let lastTime = -10;
    for (const phrase of previewSubtitlePhrases) {
      const list = phrase.words?.length
        ? phrase.words
        : [{ word: phrase.text, start: phrase.start, end: phrase.end }];
      for (const w of list) {
        if (w.start < 0.8 || w.start > clipDur - 1.2) continue;
        if (w.start - lastTime < 2.8) continue;
        const hit = rules.find((r) => r.re.test(w.word));
        if (hit) {
          pops.push({ emoji: hit.emoji, timeSec: w.start });
          lastTime = w.start;
          break;
        }
      }
      if (pops.length >= 3) break;
    }
    return pops;
  }, [previewSubtitlePhrases, startTime, endTime]);

  if (!project || !activeHighlight) {
    return (
      <div className="mx-auto max-w-4xl p-8 text-center">
        <Film className="mx-auto h-10 w-10 text-slate-600" />
        <h2 className="mt-4 text-xl font-semibold text-slate-100">No Clip Loaded in Editor</h2>
        <p className="mt-1 text-sm text-slate-400">
          Import a video and select a scored highlight to preview, adjust framing, and render 9:16 MP4s.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('highlights')}
          className="mt-5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          Browse AI Highlights
        </button>
      </div>
    );
  }

  const maxSourceDuration = project.metadata?.duration ?? Math.max(endTime, 60);
  const remixTotalDuration = isRemix
    ? Math.max(
        1,
        Number(editSegments.reduce((acc, s) => acc + Math.max(0.5, s.endTime - s.startTime), 0).toFixed(2))
      )
    : Math.max(1, endTime - startTime);
  const clipDuration = remixTotalDuration;

  const segOffsetBefore = isRemix
    ? editSegments
        .slice(0, activeSegIdx)
        .reduce((acc, s) => acc + Math.max(0.5, s.endTime - s.startTime), 0)
    : 0;

  const relativePlayTime =
    previewMode === 'rendered' && activeHighlight.renderedVideoUrl
      ? currentPlayTime
      : isRemix
      ? Math.max(0, segOffsetBefore + Math.max(0, currentPlayTime - segStart))
      : Math.max(0, currentPlayTime - startTime);

  const activeSourceUrl =
    isRemix && activeSeg && project.sources?.[activeSeg.sourceIndex]?.sourceUrl
      ? project.sources[activeSeg.sourceIndex].sourceUrl
      : project.sourceUrl;

  const activeSubtitleCue =
    previewSubtitlePhrases.find((c) => relativePlayTime >= c.start && relativePlayTime <= c.end) ??
    previewSubtitlePhrases[0] ??
    null;

  const handleProfileChange = (nextId: EditingProfileId) => {
    setEditingProfile(nextId);
    const spec = editingProfiles.find((p) => p.id === nextId);
    if (spec) {
      setSubtitleStyle(spec.subtitlePreset);
      setHighlightColor(spec.highlightColorHex);
      setCropMode(spec.cropMode);
      setDynamicZoom(spec.allowDynamicZoom);
      setNormalizeAudio(spec.normalizeAudio);
    }
  };

  const parseEmojiTokens = (val: string): string[] => {
    const tokens = val
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return tokens.slice(0, 3);
  };

  const persistCurrentSettings = async () => {
    setSaving(true);
    try {
      await onSaveHighlight(activeHighlight.id, {
        title,
        hookHeadline: hookHeadline.trim() || undefined,
        hookStyle,
        description,
        startTime: isRemix ? 0 : startTime,
        endTime: isRemix ? remixTotalDuration : endTime,
        duration: isRemix
          ? remixTotalDuration
          : Math.max(1, Number((endTime - startTime).toFixed(2))),
        editingProfile,
        subtitleStyle,
        highlightColor,
        cropMode,
        dynamicZoom,
        jumpCutPacing,
        normalizeAudio,
        watermarkEnabled,
        logoEnabled,
        ctaOverlayEnabled,
        bgmVibe,
        customBgmId,
        transitionStyle,
        cameraEnergy,
        sfxMode,
        hookSfx,
        customSfxId,
        thumbnailText: thumbnailText.trim() || undefined,
        thumbnailEmojis: parseEmojiTokens(thumbnailEmojisInput),
        thumbnailStyle,
        focusKeyframes: focusKeyframes.length > 0 ? focusKeyframes : undefined,
        ...(edlPlan && activeHighlight.youtubeIntelligence
          ? {
              youtubeIntelligence: {
                ...activeHighlight.youtubeIntelligence,
                editDecisionPlan: edlPlan,
              },
            }
          : {}),
        ...(isRemix ? { editSegments } : {}),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshIntel = async (opts?: { optimizeWithAi?: boolean; refreshEdl?: boolean }) => {
    if (opts?.optimizeWithAi) {
      setPolishingIntel(true);
    } else {
      setRefreshingIntel(true);
    }
    try {
      await persistCurrentSettings();
      await onRefreshYoutubeIntel(activeHighlight.id, opts);
    } catch {
      // Error banner handled in App
    } finally {
      setRefreshingIntel(false);
      setPolishingIntel(false);
    }
  };

  const handleToggleEdlDecision = (decisionId: string) => {
    setEdlPlan((prev) => {
      if (!prev) return prev;
      const decisions = prev.decisions.map((d) =>
        d.id === decisionId ? { ...d, enabled: !d.enabled } : d
      );
      const deadAirSec = Number(
        decisions
          .filter((d) => d.enabled && d.action === 'cut-dead-air')
          .reduce((acc, d) => acc + d.duration, 0)
          .toFixed(2)
      );
      return {
        ...prev,
        decisions,
        deadAirSec,
        cutCount: decisions.filter((d) => d.enabled && d.action === 'cut-dead-air').length,
        punchCount: decisions.filter(
          (d) => d.enabled && (d.action === 'zoom-punch' || d.action === 'preserve-reaction')
        ).length,
      };
    });
  };

  const handleAiCameraTrack = async () => {
    setTrackingCamera(true);
    try {
      const updated = await onAiCameraTrack(activeHighlight.id);
      setCropMode(updated.cropMode);
      setDynamicZoom(updated.dynamicZoom);
      setFocusKeyframes(updated.focusKeyframes ? updated.focusKeyframes.map((k) => ({ ...k })) : []);
      if (updated.editSegments) {
        setEditSegments(updated.editSegments.map((s) => ({ ...s })));
      }
      setSelectedKfIdx(0);
      setPreviewMode('source');
    } catch {
      // Error banner handled in App
    } finally {
      setTrackingCamera(false);
    }
  };

  const seekPreviewToRelativeTime = (relSec: number) => {
    setPreviewMode('source');
    if (isRemix && editSegments.length > 0) {
      let acc = 0;
      for (let i = 0; i < editSegments.length; i++) {
        const seg = editSegments[i];
        const segDur = Math.max(0.5, seg.endTime - seg.startTime);
        if (relSec <= acc + segDur || i === editSegments.length - 1) {
          const localOff = Math.max(0, Math.min(segDur - 0.1, relSec - acc));
          setActiveSegIdx(i);
          const targetT = Number((seg.startTime + localOff).toFixed(2));
          setCurrentPlayTime(targetT);
          if (sourceVideoRef.current && activeSeg?.sourceIndex === seg.sourceIndex) {
            sourceVideoRef.current.currentTime = targetT;
          }
          return;
        }
        acc += segDur;
      }
    } else {
      const targetT = Math.min(endTime - 0.1, startTime + Math.max(0, relSec));
      setCurrentPlayTime(targetT);
      if (sourceVideoRef.current) {
        sourceVideoRef.current.currentTime = targetT;
      }
    }
  };

  const handleRegenerateCover = async () => {
    setRegeneratingThumb(true);
    try {
      const updated = await onRegenerateThumbnail(activeHighlight.id, {
        thumbnailText: thumbnailText.trim() || undefined,
        thumbnailEmojis: parseEmojiTokens(thumbnailEmojisInput),
        thumbnailStyle,
        cropMode,
        focusKeyframes,
        highlightColor,
        editingProfile,
        hookHeadline: hookHeadline.trim() || undefined,
      });
      setThumbnailText(updated.thumbnailText ?? thumbnailText);
      setThumbnailEmojisInput((updated.thumbnailEmojis ?? []).join(' '));
      if (updated.thumbnailStyle) setThumbnailStyle(updated.thumbnailStyle);
      setPreviewMode('thumbnail');
    } catch {
      // Error banner handled in App
    } finally {
      setRegeneratingThumb(false);
    }
  };

  const handleRender = async () => {
    setRendering(true);
    try {
      await persistCurrentSettings();
      await onRenderClip(activeHighlight.id);
      setPreviewMode('rendered');
      setVideoError(null);
    } catch {
      // Error banner handled in App
    } finally {
      setRendering(false);
    }
  };

  const handleAutoHeal = async () => {
    setHealing(true);
    try {
      await onAutoHealClip(activeHighlight.id);
      setPreviewMode('rendered');
      setVideoError(null);
    } catch {
      // Error banner handled in App
    } finally {
      setHealing(false);
    }
  };

  const handleRunComplianceAudit = async () => {
    setAuditingCompliance(true);
    try {
      await persistCurrentSettings();
      await onComplianceAudit(activeHighlight.id);
      setPreviewMode('rendered');
    } catch {
      // Error banner handled in App
    } finally {
      setAuditingCompliance(false);
    }
  };

  const handleGenerateVariants = async () => {
    setGeneratingVariants(true);
    try {
      await persistCurrentSettings();
      const created = await onGenerateAbVariants(activeHighlight.id);
      if (created.length > 0) {
        onSelectHighlight(created[0].id);
        setPreviewMode('rendered');
      }
    } catch {
      // Error banner handled in App
    } finally {
      setGeneratingVariants(false);
    }
  };

  const handleCopyComplianceCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedCopyKey(key);
    setTimeout(() => setCopiedCopyKey(null), 1800);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await persistCurrentSettings();
      await onExportClip(activeHighlight.id);
      onNavigate('exports');
    } catch {
      // Stay on editor page; error banner handled in App
    } finally {
      setExporting(false);
    }
  };

  const handleTogglePlay = async () => {
    const isRendered = previewMode === 'rendered' && Boolean(activeHighlight.renderedVideoUrl);
    const el = isRendered ? renderedVideoRef.current : sourceVideoRef.current;
    if (!el) return;
    setVideoError(null);

    if (!el.paused) {
      resumeAutoPlayRef.current = false;
      el.pause();
      return;
    }

    if (!isRendered && (el.currentTime < segStart - 0.5 || el.currentTime >= segEnd - 0.15)) {
      el.currentTime = segStart;
    }

    try {
      await el.play();
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : 'Unable to start video playback.');
    }
  };

  const handleRestartSegment = async () => {
    const isRendered = previewMode === 'rendered' && Boolean(activeHighlight.renderedVideoUrl);
    if (!isRendered && isRemix) {
      setActiveSegIdx(0);
      resumeAutoPlayRef.current = true;
    }
    const el = isRendered ? renderedVideoRef.current : sourceVideoRef.current;
    if (!el) return;
    setVideoError(null);
    const targetStart = isRendered ? 0 : isRemix ? editSegments[0]?.startTime ?? 0 : startTime;
    el.currentTime = targetStart;
    setCurrentPlayTime(targetStart);
    try {
      await el.play();
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : 'Unable to start video playback.');
    }
  };

  const objectPositionClass =
    cropMode === 'left-subject'
      ? 'object-[25%_50%]'
      : cropMode === 'right-subject'
      ? 'object-[75%_50%]'
      : 'object-center';

  const liveCameraPose = (() => {
    if (cropMode === 'fit-blur') {
      return {
        focusX: 0.5,
        focusY: 0.5,
        zoom: 1,
        secFocusX: 0.74,
        secFocusY: 0.48,
        secZoom: 1.24,
        activeKfIdx: -1,
      };
    }
    const useDynamicPreview =
      focusKeyframes.length > 0 &&
      (cropMode === 'ai-dynamic-focus' ||
        cropMode === 'split-screen' ||
        cropMode === 'pip-focus' ||
        cropMode === 'auto-speaker' ||
        (cropMode === 'center' && dynamicZoom));
    if (!useDynamicPreview) {
      const staticX = cropMode === 'left-subject' ? 0.22 : cropMode === 'right-subject' ? 0.78 : 0.5;
      const dualDefaultX = cropMode === 'split-screen' || cropMode === 'pip-focus' ? 0.26 : staticX;
      return {
        focusX: dualDefaultX,
        focusY: 0.5,
        zoom: dynamicZoom || cropMode === 'split-screen' || cropMode === 'pip-focus' ? 1.12 : 1,
        secFocusX: 0.74,
        secFocusY: 0.48,
        secZoom: 1.24,
        activeKfIdx: -1,
      };
    }

    const sorted = [...focusKeyframes].sort((a, b) => a.timeOffset - b.timeOffset);
    let idx = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (relativePlayTime >= sorted[i].timeOffset) idx = i;
    }
    const cur = sorted[idx];
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const tNext = idx < sorted.length - 1 ? sorted[idx + 1].timeOffset : clipDuration;
    const segLen = Math.max(0.35, tNext - cur.timeOffset);
    const transDur =
      cur.motion === 'snap-zoom-in' || cur.motion === 'hold-punch'
        ? Math.min(segLen * 0.65, 0.34)
        : cur.motion === 'rack-pan'
        ? Math.min(segLen * 0.72, 0.68)
        : Math.min(segLen * 0.9, Math.max(0.75, segLen * 0.8));

    const pRaw = Math.max(0, Math.min(1, (relativePlayTime - cur.timeOffset) / Math.max(0.08, transDur)));
    const ease = 0.5 * (1 - Math.cos(Math.PI * pRaw));

    const isTightOpeningLock = cur.zoom >= 1.85;
    const fromX = prev ? prev.focusX : !isTightOpeningLock && cur.motion === 'snap-zoom-in' ? 0.5 : cur.focusX;
    const fromY = prev ? prev.focusY : !isTightOpeningLock && cur.motion === 'snap-zoom-in' ? 0.5 : cur.focusY;
    const fromZ = prev
      ? prev.zoom
      : isTightOpeningLock
      ? cur.zoom
      : cur.motion === 'snap-zoom-in'
      ? Math.max(1.02, cur.zoom - 0.18)
      : Math.max(1.0, cur.zoom - 0.12);

    const resolveSec = (kf: CameraFocusKeyframe) => ({
      x: kf.secondaryFocusX ?? (kf.focusX < 0.5 ? 0.74 : 0.26),
      y: kf.secondaryFocusY ?? kf.focusY,
      z: kf.secondaryZoom ?? Math.max(1.16, Math.min(1.55, kf.zoom + 0.08)),
    });
    const curSec = resolveSec(cur);
    const prevSec = prev ? resolveSec(prev) : curSec;

    return {
      focusX: fromX + (cur.focusX - fromX) * ease,
      focusY: fromY + (cur.focusY - fromY) * ease,
      zoom: fromZ + (cur.zoom - fromZ) * ease,
      secFocusX: prevSec.x + (curSec.x - prevSec.x) * ease,
      secFocusY: prevSec.y + (curSec.y - prevSec.y) * ease,
      secZoom: prevSec.z + (curSec.z - prevSec.z) * ease,
      activeKfIdx: idx,
    };
  })();

  const qc = activeHighlight.qcReport;
  const complianceAudit = activeHighlight.complianceAudit ?? null;
  const rtl = isArabicText(activeSubtitleCue?.text || hookHeadline || title);
  const bgmAssets = audioAssets.filter((a) => a.kind === 'bgm');
  const sfxAssets = audioAssets.filter((a) => a.kind === 'sfx');

  const variantFamilyId = activeHighlight.parentHighlightId || activeHighlight.id;
  const variantSiblings = projectHighlights.filter(
    (h) => h.id === variantFamilyId || h.parentHighlightId === variantFamilyId
  );

  const isGamingClip = editingProfile === 'Gaming' || activeHighlight.categoryId === 'gaming';
  const effectiveHookStyle: Exclude<HookOverlayStyle, 'auto'> = (() => {
    if (hookStyle !== 'auto') {
      if (hookStyle === 'blurred-callout' && isGamingClip) return 'marker-highlight';
      return hookStyle;
    }
    if (isGamingClip) return 'kinetic-impact';
    if (editingProfile === 'Comedy' || activeHighlight.categoryId === 'comedy') return 'floating-badge';
    return 'marker-highlight';
  })();

  const activeReaction = previewReactions.find(
    (rx) => relativePlayTime >= rx.timeSec && relativePlayTime <= rx.timeSec + 1.05
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6 lg:p-8">
      {/* Top Clip Selector Strip */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight text-slate-50 truncate">
              Clip Preview & Adaptive Editor
            </h2>
            {activeHighlight.variantLabel && (
              <span className="rounded border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-300">
                {activeHighlight.variantLabel}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            {activeHighlight.categoryName} · Score{' '}
            <span className="font-mono tabular-nums text-slate-200">
              {activeHighlight.criteriaBreakdown.totalScore}/100
            </span>{' '}
            · Duration{' '}
            <span className="font-mono tabular-nums text-slate-200">
              {(endTime - startTime).toFixed(1)}s
            </span>
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-400">
          <span className="whitespace-nowrap">Switch clip</span>
          <select
            value={activeHighlight.id}
            onChange={(e) => onSelectHighlight(e.target.value)}
            className="max-w-xs truncate rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
          >
            {projectHighlights.map((h) => (
              <option key={h.id} value={h.id}>
                {h.variantLabel ? `[${h.variantLabel}] ` : `[${h.criteriaBreakdown.totalScore}] `}
                {h.title}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* A/B Hook Variant Switcher Bar */}
      {variantSiblings.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-purple-500/30 bg-purple-500/5 px-4 py-2.5">
          <span className="text-xs font-semibold text-purple-300 mr-1">A/B Hook Variants:</span>
          {variantSiblings.map((sib) => {
            const isCurr = sib.id === activeHighlight.id;
            return (
              <button
                key={sib.id}
                type="button"
                onClick={() => onSelectHighlight(sib.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                  isCurr
                    ? 'bg-purple-600 text-white'
                    : 'border border-slate-700 bg-slate-900 text-slate-300 hover:border-purple-400/50'
                }`}
              >
                {sib.variantLabel || 'Original Clip'}
              </button>
            );
          })}
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-12 items-start">
        {/* Left: 9:16 Vertical Preview */}
        <div className="lg:col-span-5 flex flex-col items-center space-y-4">
          <div className="flex flex-wrap items-center justify-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
            <button
              type="button"
              disabled={!activeHighlight.renderedVideoUrl}
              onClick={() => setPreviewMode('rendered')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-40 ${
                previewMode === 'rendered'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Rendered MP4
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode('source')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                previewMode === 'source'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Source
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode('thumbnail')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                previewMode === 'thumbnail'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Cover Thumbnail
            </button>
          </div>

          <div className="relative w-full max-w-[320px] aspect-[9/16] overflow-hidden rounded-2xl border border-slate-700 bg-black">
            {previewMode === 'thumbnail' ? (
              activeHighlight.thumbnailUrl ? (
                <img
                  key={activeHighlight.thumbnailUrl}
                  src={activeHighlight.thumbnailUrl}
                  alt={`Cover thumbnail for ${activeHighlight.title}`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <ImageIcon className="h-9 w-9 text-slate-600" />
                  <p className="text-xs text-slate-400">
                    No cover thumbnail generated for this highlight yet.
                  </p>
                  <button
                    type="button"
                    disabled={regeneratingThumb}
                    onClick={handleRegenerateCover}
                    className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {regeneratingThumb ? 'Designing Cover...' : 'Generate Cover Thumbnail'}
                  </button>
                </div>
              )
            ) : previewMode === 'rendered' && activeHighlight.renderedVideoUrl ? (
              <video
                key={activeHighlight.renderedVideoUrl}
                ref={renderedVideoRef}
                src={activeHighlight.renderedVideoUrl}
                preload="metadata"
                controls
                playsInline
                onLoadedMetadata={() => {
                  setVideoError(null);
                  setVideoBuffering(false);
                }}
                onCanPlay={() => setVideoBuffering(false)}
                onWaiting={() => setVideoBuffering(true)}
                onPlaying={() => {
                  setVideoBuffering(false);
                  setIsPlaying(true);
                  setVideoError(null);
                }}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onTimeUpdate={(e) => setCurrentPlayTime(e.currentTarget.currentTime)}
                onError={(e) => {
                  const mediaErr = e.currentTarget.error;
                  const reasonMap: Record<number, string> = {
                    1: 'Playback aborted.',
                    2: 'Network stream interrupted.',
                    3: 'Browser video decode error.',
                    4: 'Video stream format or source unavailable.',
                  };
                  const detail = mediaErr ? reasonMap[mediaErr.code] || `Code ${mediaErr.code}` : '';
                  setIsPlaying(false);
                  setVideoBuffering(false);
                  setVideoError(
                    `Rendered MP4 could not be loaded${detail ? ` (${detail})` : ''}. Switch to Live Source Preview or re-render.`
                  );
                }}
                className="h-full w-full object-cover"
              />
            ) : project.hasLocalVideoFile === false && project.youtubeVideoId ? (
              <iframe
                key={`${project.youtubeVideoId}_${Math.floor(startTime)}_${Math.ceil(endTime)}`}
                src={`https://www.youtube.com/embed/${encodeURIComponent(
                  project.youtubeVideoId
                )}?start=${Math.floor(startTime)}&end=${Math.ceil(endTime)}&rel=0`}
                title={activeHighlight.title}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="h-full w-full border-0"
              />
            ) : (
              <>
                <div className={cropMode === 'split-screen' ? 'h-full w-full flex flex-col bg-black' : 'h-full w-full'}>
                  <div
                    className={
                      cropMode === 'split-screen'
                        ? `relative w-full overflow-hidden ${
                            editingProfile === 'Gaming' || activeHighlight.categoryId === 'gaming'
                              ? 'h-[40.625%]'
                              : 'h-1/2'
                          }`
                        : 'h-full w-full'
                    }
                  >
                    <video
                      key={`${activeSourceUrl}_${activeSegIdx}`}
                      ref={sourceVideoRef}
                      src={activeSourceUrl}
                      preload="metadata"
                      controls
                      playsInline
                      onLoadedMetadata={(e) => {
                        setVideoError(null);
                        setVideoBuffering(false);
                        if (Math.abs(e.currentTarget.currentTime - segStart) > 0.25) {
                          e.currentTarget.currentTime = segStart;
                        }
                        if (secondaryVideoRef.current) {
                          secondaryVideoRef.current.currentTime = segStart;
                        }
                        setCurrentPlayTime(segStart);
                        if (resumeAutoPlayRef.current) {
                          resumeAutoPlayRef.current = false;
                          void e.currentTarget.play().catch(() => undefined);
                        }
                      }}
                      onCanPlay={() => setVideoBuffering(false)}
                      onWaiting={() => setVideoBuffering(true)}
                      onPlay={(e) => {
                        if (
                          e.currentTarget.currentTime < segStart - 0.5 ||
                          e.currentTarget.currentTime >= segEnd - 0.15
                        ) {
                          e.currentTarget.currentTime = segStart;
                        }
                        if (secondaryVideoRef.current) {
                          secondaryVideoRef.current.currentTime = e.currentTarget.currentTime;
                          void secondaryVideoRef.current.play().catch(() => undefined);
                        }
                        setIsPlaying(true);
                        setVideoError(null);
                      }}
                      onPlaying={() => {
                        setVideoBuffering(false);
                        setIsPlaying(true);
                      }}
                      onPause={() => {
                        secondaryVideoRef.current?.pause();
                        setIsPlaying(false);
                      }}
                      onEnded={() => {
                        secondaryVideoRef.current?.pause();
                        setIsPlaying(false);
                      }}
                      onSeeked={(e) => {
                        if (secondaryVideoRef.current) {
                          secondaryVideoRef.current.currentTime = e.currentTarget.currentTime;
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const t = e.currentTarget.currentTime;
                        setCurrentPlayTime(t);
                        if (
                          secondaryVideoRef.current &&
                          Math.abs(secondaryVideoRef.current.currentTime - t) > 0.2
                        ) {
                          secondaryVideoRef.current.currentTime = t;
                        }
                        if (t >= segEnd) {
                          if (isRemix && activeSegIdx + 1 < editSegments.length) {
                            const nextIdx = activeSegIdx + 1;
                            const nextSeg = editSegments[nextIdx];
                            if (nextSeg.sourceIndex === activeSeg?.sourceIndex) {
                              setActiveSegIdx(nextIdx);
                              e.currentTarget.currentTime = nextSeg.startTime;
                              if (secondaryVideoRef.current) {
                                secondaryVideoRef.current.currentTime = nextSeg.startTime;
                              }
                            } else {
                              resumeAutoPlayRef.current = true;
                              setActiveSegIdx(nextIdx);
                            }
                          } else {
                            e.currentTarget.pause();
                            secondaryVideoRef.current?.pause();
                            if (isRemix) setActiveSegIdx(0);
                            const resetT = isRemix ? editSegments[0]?.startTime ?? 0 : startTime;
                            e.currentTarget.currentTime = resetT;
                            if (secondaryVideoRef.current) {
                              secondaryVideoRef.current.currentTime = resetT;
                            }
                            setIsPlaying(false);
                          }
                        }
                      }}
                      onError={() => {
                        setIsPlaying(false);
                        setVideoBuffering(false);
                        setVideoError(
                          'Source video failed to stream in browser. Ensure the uploaded MP4 is H.264/AAC or render 9:16 MP4 directly.'
                        );
                      }}
                      className={`h-full w-full ${
                        cropMode === 'fit-blur'
                          ? 'object-contain bg-slate-950'
                          : `object-cover ${objectPositionClass}`
                      }`}
                      style={
                        cropMode === 'fit-blur'
                          ? undefined
                          : {
                              objectPosition: `${(liveCameraPose.focusX * 100).toFixed(1)}% ${(
                                liveCameraPose.focusY * 100
                              ).toFixed(1)}%`,
                              transformOrigin: `${(liveCameraPose.focusX * 100).toFixed(1)}% ${(
                                liveCameraPose.focusY * 100
                              ).toFixed(1)}%`,
                              transform: `scale(${liveCameraPose.zoom.toFixed(3)})`,
                              transition: 'transform 140ms linear, object-position 140ms linear',
                            }
                      }
                    />
                  </div>

                  {cropMode === 'split-screen' && (
                    <>
                      <div className="h-[3px] w-full shrink-0" style={{ backgroundColor: highlightColor }} />
                      <div
                        className={`relative w-full overflow-hidden bg-slate-950 ${
                          editingProfile === 'Gaming' || activeHighlight.categoryId === 'gaming'
                            ? 'h-[59.375%]'
                            : 'h-1/2'
                        }`}
                      >
                        <video
                          key={`sec_split_${activeSourceUrl}_${activeSegIdx}`}
                          ref={secondaryVideoRef}
                          src={activeSourceUrl}
                          preload="metadata"
                          muted
                          playsInline
                          className="h-full w-full object-cover"
                          style={{
                            objectPosition: `${(liveCameraPose.secFocusX * 100).toFixed(1)}% ${(
                              liveCameraPose.secFocusY * 100
                            ).toFixed(1)}%`,
                            transformOrigin: `${(liveCameraPose.secFocusX * 100).toFixed(1)}% ${(
                              liveCameraPose.secFocusY * 100
                            ).toFixed(1)}%`,
                            transform: `scale(${liveCameraPose.secZoom.toFixed(3)})`,
                            transition: 'transform 140ms linear, object-position 140ms linear',
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>

                {cropMode === 'pip-focus' && (
                  <div
                    className="pointer-events-none absolute right-2.5 top-16 w-[34%] aspect-[360/440] overflow-hidden rounded-xl border-2 bg-slate-950 shadow-2xl"
                    style={{ borderColor: highlightColor }}
                  >
                    <video
                      key={`sec_pip_${activeSourceUrl}_${activeSegIdx}`}
                      ref={secondaryVideoRef}
                      src={activeSourceUrl}
                      preload="metadata"
                      muted
                      playsInline
                      className="h-full w-full object-cover"
                      style={{
                        objectPosition: `${(liveCameraPose.secFocusX * 100).toFixed(1)}% ${(
                          liveCameraPose.secFocusY * 100
                        ).toFixed(1)}%`,
                        transformOrigin: `${(liveCameraPose.secFocusX * 100).toFixed(1)}% ${(
                          liveCameraPose.secFocusY * 100
                        ).toFixed(1)}%`,
                        transform: `scale(${liveCameraPose.secZoom.toFixed(3)})`,
                        transition: 'transform 140ms linear, object-position 140ms linear',
                      }}
                    />
                  </div>
                )}
                {/* Opening Hook Card Preview (0.0s - 3.2s) */}
                {subtitleStyle !== 'minimal-caption' &&
                  relativePlayTime <= 3.2 &&
                  (hookHeadline || title).trim() && (
                    <div className="pointer-events-none absolute inset-x-4 top-5 text-center space-y-1.5">
                      {effectiveHookStyle === 'floating-badge' && !isGamingClip && (
                        <div>
                          <span
                            className="inline-block rounded px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-widest text-[#090e1a] shadow"
                            style={{ backgroundColor: highlightColor }}
                          >
                            {activeHighlight.categoryName}
                          </span>
                        </div>
                      )}
                      {effectiveHookStyle === 'blurred-callout' && !isGamingClip && (
                        <div>
                          <span
                            className="inline-block rounded px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-widest text-[#090e1a] shadow"
                            style={{ backgroundColor: highlightColor }}
                          >
                            SPOTLIGHT
                          </span>
                        </div>
                      )}
                      {effectiveHookStyle === 'marker-highlight' ? (
                        <div
                          dir={rtl ? 'rtl' : 'ltr'}
                          className="inline-block -skew-x-6 rounded-sm px-3 py-1 text-xs font-black uppercase tracking-tight leading-snug text-[#080d1a] shadow-lg"
                          style={{ backgroundColor: highlightColor }}
                        >
                          {(hookHeadline || title).trim().split(/\s+/).slice(0, 7).join(' ')}
                        </div>
                      ) : isGamingClip || effectiveHookStyle === 'kinetic-impact' ? (
                        <div
                          dir={rtl ? 'rtl' : 'ltr'}
                          className="inline-block px-2 py-1 text-sm font-black uppercase tracking-tight leading-tight text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]"
                        >
                          {(hookHeadline || title)
                            .trim()
                            .split(/\s+/)
                            .slice(0, 7)
                            .map((w, idx, arr) => (
                              <span
                                key={idx}
                                style={idx === 0 || idx === arr.length - 1 ? { color: highlightColor } : undefined}
                              >
                                {w}{' '}
                              </span>
                            ))}
                        </div>
                      ) : (
                        <div
                          dir={rtl ? 'rtl' : 'ltr'}
                          className={`inline-block rounded-lg px-3 py-1.5 text-xs font-bold leading-snug text-white shadow-lg border border-white/10 ${
                            effectiveHookStyle === 'blurred-callout'
                              ? 'bg-slate-900/75 backdrop-blur-md'
                              : 'bg-slate-950/85'
                          }`}
                        >
                          {(hookHeadline || title).trim().split(/\s+/).slice(0, 7).join(' ')}
                        </div>
                      )}
                    </div>
                  )}

                {/* Keyword-Synced Emoji Reaction Pop inside Safe Zone */}
                {subtitleStyle !== 'minimal-caption' && activeReaction && (
                  <div
                    className={`pointer-events-none absolute text-3xl drop-shadow-[0_3px_8px_rgba(0,0,0,0.9)] animate-bounce ${
                      cropMode === 'split-screen' && isGamingClip
                        ? 'right-4 top-[42%]'
                        : 'left-1/2 -translate-x-1/2 top-20'
                    }`}
                  >
                    {activeReaction.emoji}
                  </div>
                )}

                {/* Voice-Synced Live Caption Overlay with Exact Word-Level Active Pop */}
                {activeSubtitleCue && (
                  <div
                    className={`pointer-events-none absolute inset-x-4 text-center ${
                      cropMode === 'split-screen' && isGamingClip
                        ? 'top-[42.5%]'
                        : 'bottom-16'
                    }`}
                  >
                    <span
                      dir={rtl ? 'rtl' : 'ltr'}
                      className={`inline-block rounded-lg px-3 py-1.5 text-sm leading-snug text-white shadow-lg ${
                        subtitleStyle === 'clean' || subtitleStyle === 'minimal-caption'
                          ? 'bg-slate-950/80 border border-white/10'
                          : subtitleStyle === 'karaoke-pop'
                          ? 'bg-transparent drop-shadow-[0_2px_6px_rgba(0,0,0,0.98)] uppercase'
                          : 'bg-black/55 drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]'
                      } ${
                        subtitleStyle === 'bold-highlight' || subtitleStyle === 'karaoke-pop'
                          ? 'font-extrabold tracking-tight'
                          : 'font-semibold'
                      }`}
                    >
                      {(() => {
                        const words = activeSubtitleCue.text.split(/\s+/).filter(Boolean);
                        const wordTimings = activeSubtitleCue.words;
                        let activeWordIdx = 0;
                        if (wordTimings && wordTimings.length === words.length) {
                          const foundIdx = wordTimings.findIndex(
                            (wt) => relativePlayTime >= wt.start && relativePlayTime <= wt.end
                          );
                          if (foundIdx !== -1) {
                            activeWordIdx = foundIdx;
                          } else {
                            let passed = 0;
                            for (let i = 0; i < wordTimings.length; i++) {
                              if (relativePlayTime >= wordTimings[i].start) passed = i;
                            }
                            activeWordIdx = passed;
                          }
                        } else {
                          const cueDur = Math.max(0.25, activeSubtitleCue.end - activeSubtitleCue.start);
                          const frac = Math.max(
                            0,
                            Math.min(1, (relativePlayTime - activeSubtitleCue.start) / cueDur)
                          );
                          activeWordIdx = Math.min(words.length - 1, Math.floor(frac * words.length));
                        }
                        return words.map((word, idx) => {
                          const isKw = activeHighlight.keywords.some((k) =>
                            word.toLowerCase().includes(k.toLowerCase())
                          );
                          const isHighlighted =
                            !rtl &&
                            (subtitleStyle === 'karaoke-pop'
                              ? idx === activeWordIdx
                              : subtitleStyle === 'bold-highlight' && idx <= activeWordIdx);
                          const colorStyle =
                            subtitleStyle !== 'minimal-caption' && (isHighlighted || isKw)
                              ? { color: highlightColor }
                              : undefined;
                          return (
                            <span
                              key={idx}
                              style={colorStyle}
                              className={
                                subtitleStyle === 'karaoke-pop' && idx === activeWordIdx
                                  ? 'inline-block scale-105 transition-transform duration-75'
                                  : undefined
                              }
                            >
                              {word}{' '}
                            </span>
                          );
                        });
                      })()}
                    </span>
                  </div>
                )}

                {/* Live Brand Logo Overlay Preview (mirrors 1080x1920 FFmpeg overlay placement) */}
                {project.logo && logoEnabled && (
                  <img
                    src={project.logo.fileUrl}
                    alt={project.logo.filename}
                    className="pointer-events-none absolute z-20 object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]"
                    style={{
                      width: `${draftLogoSize}%`,
                      opacity: draftLogoOpacity,
                      ...(draftLogoPos === 'top-left' ? { left: '4.1%', top: '2.7%' } : {}),
                      ...(draftLogoPos === 'top-right' ? { right: '4.1%', top: '2.7%' } : {}),
                      ...(draftLogoPos === 'bottom-left' ? { left: '4.1%', bottom: '6.8%' } : {}),
                      ...(draftLogoPos === 'bottom-right' ? { right: '4.1%', bottom: '6.8%' } : {}),
                    }}
                  />
                )}

                {/* Live Like & Subscribe CTA Overlay Preview */}
                {ctaOverlayEnabled && (
                  <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex justify-center">
                    <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-slate-950/85 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-white shadow-lg">
                      {(() => {
                        const label = (ctaOverlayText || 'LIKE & SUBSCRIBE').trim() || 'LIKE & SUBSCRIBE';
                        const ampIdx = label.indexOf('&');
                        if (ampIdx > 0 && ampIdx < label.length - 1) {
                          return (
                            <>
                              <span>{label.slice(0, ampIdx).trim()}</span>
                              <span style={{ color: highlightColor }}>&amp;</span>
                              <span>{label.slice(ampIdx + 1).trim()}</span>
                            </>
                          );
                        }
                        return label;
                      })()}
                    </span>
                  </div>
                )}

                {/* Sleek Live Bottom Progress Bar */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/45">
                  <div
                    className="h-full transition-[width] duration-75"
                    style={{
                      width: `${Math.max(2, Math.min(100, (relativePlayTime / clipDuration) * 100))}%`,
                      backgroundColor: highlightColor,
                    }}
                  />
                </div>
              </>
            )}

            {videoBuffering && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45">
                <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
              </div>
            )}
          </div>

          {/* Segment Playback Controls or Thumbnail Cover Controls */}
          {previewMode === 'thumbnail' ? (
            <div className="w-full max-w-[320px] flex items-center gap-2">
              <button
                type="button"
                disabled={regeneratingThumb}
                onClick={handleRegenerateCover}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-blue-400 ${regeneratingThumb ? 'animate-spin' : ''}`} />
                <span>{regeneratingThumb ? 'Designing...' : 'Regenerate Cover'}</span>
              </button>
              {activeHighlight.thumbnailUrl && (
                <button
                  type="button"
                  disabled={downloadingKey === 'cover'}
                  onClick={async () => {
                    setDownloadingKey('cover');
                    setVideoError(null);
                    try {
                      await downloadFileSafely(
                        activeHighlight.thumbnailUrl!,
                        `${activeHighlight.id}-cover.jpg`
                      );
                    } catch (err) {
                      setVideoError(
                        err instanceof Error ? err.message : 'Failed to download cover image.'
                      );
                    } finally {
                      setDownloadingKey(null);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
                >
                  {downloadingKey === 'cover' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>JPG</span>
                </button>
              )}
            </div>
          ) : !(project.hasLocalVideoFile === false && project.youtubeVideoId && previewMode === 'source') && (
            <div className="w-full max-w-[320px] space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5 text-blue-400" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 text-blue-400" />
                      <span>Play Highlight</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleRestartSegment}
                  title="Jump back to highlight start and play"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Restart</span>
                </button>
                {previewMode === 'rendered' && activeHighlight.renderedVideoUrl && (
                  <button
                    type="button"
                    disabled={downloadingKey === 'mp4'}
                    onClick={async () => {
                      setDownloadingKey('mp4');
                      setVideoError(null);
                      try {
                        await downloadFileSafely(
                          activeHighlight.renderedVideoUrl!,
                          `${activeHighlight.id}.mp4`
                        );
                      } catch (err) {
                        setVideoError(
                          err instanceof Error ? err.message : 'Failed to download rendered MP4.'
                        );
                      } finally {
                        setDownloadingKey(null);
                      }
                    }}
                    title="Download rendered 9:16 MP4"
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {downloadingKey === 'mp4' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>MP4</span>
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-slate-400">
                <span>
                  {formatTimecode(
                    previewMode === 'rendered' && activeHighlight.renderedVideoUrl
                      ? currentPlayTime
                      : Math.max(0, currentPlayTime - startTime)
                  )}
                </span>
                <span>
                  {formatTimecode(startTime)} – {formatTimecode(endTime)}
                </span>
                <span>{formatTimecode(Math.max(1, endTime - startTime))}</span>
              </div>
            </div>
          )}

          {videoError && (
            <div className="w-full max-w-[320px] rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-2">
              <p>{videoError}</p>
              {previewMode === 'rendered' && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('source');
                    setVideoError(null);
                  }}
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-800"
                >
                  Switch to Live Source Preview
                </button>
              )}
            </div>
          )}

          <p className="text-center text-xs text-slate-400 max-w-xs">
            {previewMode === 'thumbnail'
              ? '720×1280 9:16 stylized cover artwork matched to this highlight scene, hook writing, emojis, and overall video vibe.'
              : previewMode === 'rendered' && activeHighlight.renderedVideoUrl
              ? 'Playing actual FFmpeg-rendered 1080×1920 montage with voice-synced karaoke subtitles, hook card, and EBU R128 audio.'
              : project.hasLocalVideoFile === false && project.youtubeVideoId
              ? 'Previewing YouTube segment directly. Attach local MP4 or download with cookies below to unlock FFmpeg 9:16 rendering.'
              : aligningCues
              ? 'Synchronizing live captions with the voice track...'
              : 'Previewing live montage & voice-synced captions. Click "Render 9:16 MP4" to export dynamic cuts, color grade, and broadcast audio.'}
          </p>

          {project.hasLocalVideoFile === false && (
            <div className="w-full max-w-[320px] rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
              <p className="text-xs font-medium text-amber-200">
                Local MP4 Required for 9:16 Export
              </p>
              <p className="text-xs text-slate-400">
                YouTube blocked direct MP4 download from this cloud IP. Attach the MP4 file from your device or paste YouTube cookies to download it.
              </p>

              <input
                ref={attachFileRef}
                type="file"
                accept=".mp4,.mov,.mkv,video/mp4,video/quicktime,video/x-matroska"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setUpgradingSource(true);
                  try {
                    await onAttachLocalVideo(project.id, f);
                  } finally {
                    setUpgradingSource(false);
                  }
                }}
              />

              <button
                type="button"
                disabled={upgradingSource}
                onClick={() => attachFileRef.current?.click()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{upgradingSource ? 'Attaching...' : 'Attach Local MP4 / MOV'}</span>
              </button>

              {project.youtubeVideoId && (
                <div className="space-y-2 border-t border-slate-800 pt-2.5">
                  <input
                    type="text"
                    value={retryCookie}
                    onChange={(e) => setRetryCookie(e.target.value)}
                    placeholder="Paste YouTube Cookie header..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!retryCookie.trim() || upgradingSource}
                    onClick={async () => {
                      setUpgradingSource(true);
                      try {
                        await onRetryYouTubeDownload(project.id, retryCookie);
                      } finally {
                        setUpgradingSource(false);
                      }
                    }}
                    className="w-full rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {upgradingSource ? 'Downloading MP4...' : 'Retry YouTube Download'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Adaptive Editing Controls & QC */}
        <div className="lg:col-span-7 space-y-6">
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-300 sm:col-span-2">
                Clip Title
                <input
                  type="text"
                  dir={rtl ? 'rtl' : 'ltr'}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-300 sm:col-span-2">
                On-Screen Hook Banner (first 3s)
                <input
                  type="text"
                  dir={rtl ? 'rtl' : 'ltr'}
                  value={hookHeadline}
                  onChange={(e) => setHookHeadline(e.target.value)}
                  placeholder={title.split(/\s+/).slice(0, 5).join(' ') || 'Punchy 3–5 word opening hook...'}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-300 sm:col-span-2">
                Description
                <textarea
                  rows={2}
                  dir={rtl ? 'rtl' : 'ltr'}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </label>

              {isRemix ? (
                <div className="sm:col-span-2 space-y-2.5 border-t border-slate-800 pt-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200">
                      Mix-and-Match Remix Cuts ({editSegments.length} segments · {remixTotalDuration.toFixed(1)}s)
                    </span>
                    <span className="text-slate-400">Click a cut to preview in player</span>
                  </div>
                  <div className="space-y-2">
                    {editSegments.map((seg, sIdx) => {
                      const srcDur = project.sources?.[seg.sourceIndex]?.metadata?.duration ?? 180;
                      return (
                        <div
                          key={seg.id || sIdx}
                          onClick={() => {
                            if (previewMode === 'source') {
                              setActiveSegIdx(sIdx);
                            }
                          }}
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs transition-colors ${
                            previewMode === 'source' && activeSegIdx === sIdx
                              ? 'border-blue-500/60 bg-blue-500/10'
                              : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-blue-400">
                              {seg.role}
                            </span>
                            <span className="font-medium text-slate-200 truncate">
                              Clip #{seg.sourceIndex + 1}: {seg.sourceFilename}
                            </span>
                          </div>
                          <div
                            className="flex items-center gap-2 font-mono"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <label className="flex items-center gap-1 text-slate-400">
                              <span>In</span>
                              <input
                                type="number"
                                min={0}
                                max={Math.max(0, seg.endTime - 1.5)}
                                step={0.2}
                                value={seg.startTime}
                                onChange={(e) => {
                                  const v = Math.max(0, Math.min(seg.endTime - 1.5, Number(e.target.value) || 0));
                                  setEditSegments((prev) =>
                                    prev.map((item, i) => (i === sIdx ? { ...item, startTime: Number(v.toFixed(2)) } : item))
                                  );
                                }}
                                className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-slate-100"
                              />
                            </label>
                            <label className="flex items-center gap-1 text-slate-400">
                              <span>Out</span>
                              <input
                                type="number"
                                min={seg.startTime + 1.5}
                                max={srcDur}
                                step={0.2}
                                value={seg.endTime}
                                onChange={(e) => {
                                  const v = Math.min(srcDur, Math.max(seg.startTime + 1.5, Number(e.target.value) || seg.startTime + 2));
                                  setEditSegments((prev) =>
                                    prev.map((item, i) => (i === sIdx ? { ...item, endTime: Number(v.toFixed(2)) } : item))
                                  );
                                }}
                                className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-slate-100"
                              />
                            </label>
                            <select
                              aria-label="Segment Sound Effect"
                              value={seg.sfxCue ?? 'auto'}
                              onChange={(e) => {
                                const val = e.target.value as SfxCueType | 'auto' | 'none';
                                setEditSegments((prev) =>
                                  prev.map((item, i) =>
                                    i === sIdx
                                      ? { ...item, sfxCue: val === 'auto' ? undefined : val }
                                      : item
                                  )
                                );
                              }}
                              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] font-sans text-slate-200"
                            >
                              <option value="auto">SFX: Auto Scene</option>
                              <option value="shock-boom">Shock Boom</option>
                              <option value="buzz-zap">Buzz / Zap</option>
                              <option value="clever-ding">Clever Ding</option>
                              <option value="mouse-click">Mouse Click</option>
                              <option value="pop-bubble">Pop Bubble</option>
                              <option value="cash-sparkle">Sparkle Reveal</option>
                              <option value="whoosh-swish">Whoosh Cut</option>
                              <option value="riser-hit">Riser Hit</option>
                              <option value="none">No SFX</option>
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <>
                  {/* Trim Start / End */}
                  <div>
                    <div className="flex justify-between text-xs text-slate-300">
                      <span>Start Time</span>
                      <span className="font-mono tabular-nums text-blue-400">
                        {formatTimecode(startTime)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, endTime - 2)}
                      step={0.1}
                      value={startTime}
                      onChange={(e) => setStartTime(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-500"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-xs text-slate-300">
                      <span>End Time</span>
                      <span className="font-mono tabular-nums text-blue-400">
                        {formatTimecode(endTime)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={Math.min(maxSourceDuration, startTime + 2)}
                      max={maxSourceDuration}
                      step={0.1}
                      value={endTime}
                      onChange={(e) => setEndTime(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-500"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Adaptive Editing Profile & Framing */}
            <div className="grid gap-4 border-t border-slate-800 pt-5 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-300">
                Adaptive Editing Profile
                <select
                  value={editingProfile}
                  onChange={(e) => handleProfileChange(e.target.value as EditingProfileId)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {editingProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Smart Crop &amp; Framing
                <select
                  value={cropMode}
                  onChange={(e) => setCropMode(e.target.value as CropFocusMode)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="ai-dynamic-focus">AI Dynamic Focus (Zoom + Item Tracking)</option>
                  <option value="split-screen">Split-Screen Dual Focus (Top + Bottom)</option>
                  <option value="pip-focus">Picture-in-Picture (Main + Detail Inset)</option>
                  <option value="auto-speaker">Auto Speaker Framing</option>
                  <option value="center">Center Crop (9:16)</option>
                  <option value="left-subject">Left Subject Focus</option>
                  <option value="right-subject">Right Subject Focus</option>
                  <option value="fit-blur">Fit Frame + Blur Fill (Slides/Edu)</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Subtitle Animation Style
                <select
                  value={subtitleStyle}
                  onChange={(e) => setSubtitleStyle(e.target.value as SubtitleStylePreset)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="clean">Clean Editorial</option>
                  <option value="bold-highlight">Bold Keyword Highlight</option>
                  <option value="karaoke-pop">Dynamic Pop Captions</option>
                  <option value="minimal-caption">Minimal Subtle Captions</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Keyword Highlight Color
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    type="color"
                    value={highlightColor}
                    onChange={(e) => setHighlightColor(e.target.value)}
                    className="h-9 w-12 cursor-pointer rounded border border-slate-700 bg-slate-900 p-1"
                  />
                  <span className="font-mono text-xs text-slate-300">{highlightColor}</span>
                </div>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Visual Hook Template Style
                <select
                  value={hookStyle}
                  onChange={(e) => setHookStyle(e.target.value as HookOverlayStyle)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto Match Profile &amp; Brief</option>
                  <option value="kinetic-impact">Kinetic Impact Bold Headline</option>
                  <option value="marker-highlight">Marker Highlight Swipe Bar</option>
                  <option value="floating-badge">Creator Floating Badge + Card</option>
                  <option value="blurred-callout" disabled={isGamingClip}>
                    Blurred Spotlight Callout {isGamingClip ? '(Disabled for Gaming)' : ''}
                  </option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Background Music (Auto-Ducked)
                <select
                  value={bgmVibe}
                  onChange={(e) => setBgmVibe(e.target.value as BgmVibe)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto Match Vibe &amp; Brief</option>
                  <option value="upbeat-pop">Upbeat Lifestyle / Holiday Pop</option>
                  <option value="lofi-warm">Warm Lo-Fi Chill Groove</option>
                  <option value="hype-beat">Energetic Hype Beat</option>
                  <option value="cinematic-warm">Cinematic Warm Emotional Pad</option>
                  <option value="none">Voice Only (No Music)</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Custom BGM Track (from Library)
                <select
                  value={customBgmId ?? ''}
                  onChange={(e) => setCustomBgmId(e.target.value || null)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="">Use Built-in Studio Loop ({bgmVibe})</option>
                  {bgmAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.duration.toFixed(1)}s)
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Cut Transitions
                <select
                  value={transitionStyle}
                  onChange={(e) => setTransitionStyle(e.target.value as TransitionStyle)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto Match Editing Profile</option>
                  <option value="whip-slide">Whip Slide &amp; Smooth Push</option>
                  <option value="zoom-punch">Circle Open &amp; Radial Blur</option>
                  <option value="dissolve">Smooth Dissolve &amp; Fade</option>
                  <option value="flash-cut">Flash Cut &amp; Motion Blur</option>
                  <option value="hard-cut">Clean Snap Hard Cut</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Camera Motion &amp; Impact Vibration
                <select
                  value={cameraEnergy}
                  onChange={(e) => setCameraEnergy(e.target.value as CameraEnergy)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto Match Profile</option>
                  <option value="viral-shake">Viral Impact Shake + Fast Zoom In/Out</option>
                  <option value="dynamic">Dynamic Zoom In / Zoom Out Pullback</option>
                  <option value="calm">Steady / Gentle Framing</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Scene Sound Effects (SFX)
                <select
                  value={sfxMode}
                  onChange={(e) => setSfxMode(e.target.value as SfxMode)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto Match Scene &amp; Brief</option>
                  <option value="playful-viral">Playful Viral (Pops, Buzz, Sparkle, Ding)</option>
                  <option value="dramatic-impact">Dramatic Impact (Shock Boom, Riser, Whoosh)</option>
                  <option value="smart-ui">Smart &amp; Clever (Mouse Click, Lightbulb Ding)</option>
                  <option value="subtle-clean">Subtle Pro Transitions</option>
                  <option value="none">No Sound Effects</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Opening Hook Sound Effect
                <select
                  value={hookSfx}
                  onChange={(e) => setHookSfx(e.target.value as SfxCueType | 'auto' | 'none')}
                  disabled={sfxMode === 'none'}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none disabled:opacity-45"
                >
                  <option value="auto">Auto Match Hook Emotion</option>
                  <option value="shock-boom">Shock / Dramatic Boom</option>
                  <option value="clever-ding">Clever Lightbulb Ding</option>
                  <option value="buzz-zap">Electric Buzz / Zap</option>
                  <option value="mouse-click">Mouse Click / UI Pop</option>
                  <option value="pop-bubble">Playful Bubble Pop</option>
                  <option value="cash-sparkle">Gift / Reveal Sparkle</option>
                  <option value="whoosh-swish">Fast Air Whoosh</option>
                  <option value="riser-hit">Suspense Riser Hit</option>
                  <option value="none">No Opening Sound</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Custom Hook / Accent SFX (from Library)
                <select
                  value={customSfxId ?? ''}
                  disabled={sfxMode === 'none'}
                  onChange={(e) => setCustomSfxId(e.target.value || null)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none disabled:opacity-45"
                >
                  <option value="">Use Built-in Studio SFX Pack</option>
                  {sfxAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.duration.toFixed(1)}s)
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300 sm:col-span-2">
                Jump-Cut Dead-Air Pacing
                <select
                  value={jumpCutPacing}
                  onChange={(e) => setJumpCutPacing(e.target.value as JumpCutPacing)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="auto">Auto (Profile-Matched Trim)</option>
                  <option value="tight">Tight (Trim Pauses &gt; 0.34s)</option>
                  <option value="aggressive">Aggressive Viral Jump-Cuts (&gt; 0.25s)</option>
                  <option value="off">Off (Natural Full Timing)</option>
                </select>
              </label>

              {/* AI Dynamic Camera Focus & Subject Tracking */}
              <div className="sm:col-span-2 border-t border-slate-800 pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-100">
                      AI Dynamic Camera &amp; Item Focus Choreography
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      Tracks people, products, and objects across timestamps with eased zoom-in, zoom-out, and rack-pans.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const nextTime = Number(Math.min(Math.max(0, clipDuration - 1), relativePlayTime).toFixed(2));
                        const nextKf: CameraFocusKeyframe = {
                          timeOffset: focusKeyframes.length === 0 ? 0 : nextTime,
                          focusX: cropMode === 'split-screen' || cropMode === 'pip-focus' ? 0.28 : 0.5,
                          focusY: 0.48,
                          zoom: 1.32,
                          motion: focusKeyframes.length === 0 ? 'snap-zoom-in' : 'rack-pan',
                          targetLabel: `Focus point #${focusKeyframes.length + 1}`,
                          ...(cropMode === 'split-screen' || cropMode === 'pip-focus'
                            ? {
                                secondaryFocusX: 0.74,
                                secondaryFocusY: 0.48,
                                secondaryZoom: 1.26,
                                secondaryLabel: 'Secondary subject',
                              }
                            : {}),
                        };
                        const updated = [...focusKeyframes, nextKf].sort((a, b) => a.timeOffset - b.timeOffset);
                        setFocusKeyframes(updated);
                        setSelectedKfIdx(updated.indexOf(nextKf));
                        if (cropMode !== 'split-screen' && cropMode !== 'pip-focus') {
                          setCropMode('ai-dynamic-focus');
                        }
                        setDynamicZoom(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add Beat</span>
                    </button>
                    <button
                      type="button"
                      disabled={trackingCamera}
                      onClick={handleAiCameraTrack}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Crosshair className={`h-3.5 w-3.5 ${trackingCamera ? 'animate-spin' : ''}`} />
                      <span>{trackingCamera ? 'AI Tracking...' : 'AI Track Subjects & Zoom'}</span>
                    </button>
                  </div>
                </div>

                {focusKeyframes.length > 0 ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-2">
                      {focusKeyframes.map((kf, kIdx) => {
                        const isActiveLive = previewMode === 'source' && liveCameraPose.activeKfIdx === kIdx;
                        const isSelected = selectedKfIdx === kIdx;
                        return (
                          <button
                            key={`${kf.timeOffset}_${kIdx}`}
                            type="button"
                            onClick={() => {
                              setSelectedKfIdx(kIdx);
                              seekPreviewToRelativeTime(kf.timeOffset);
                            }}
                            className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                              isSelected
                                ? 'border-blue-500 bg-blue-500/15 text-slate-100'
                                : isActiveLive
                                ? 'border-emerald-500/60 bg-emerald-500/10 text-slate-100'
                                : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 font-mono text-[10px]">
                              <span className="text-blue-400">{kf.timeOffset.toFixed(1)}s</span>
                              <span className="text-slate-500">·</span>
                              <span className="text-slate-200">{kf.zoom.toFixed(2)}×</span>
                              <span className="text-slate-500">·</span>
                              <span className="text-slate-400">{kf.motion}</span>
                            </div>
                            <div className="mt-0.5 truncate max-w-[160px] font-medium text-slate-200">
                              {kf.targetLabel}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {selectedKfIdx !== null && focusKeyframes[selectedKfIdx] && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-200">
                            Edit Focus Beat #{selectedKfIdx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setFocusKeyframes((prev) => prev.filter((_, idx) => idx !== selectedKfIdx));
                              setSelectedKfIdx(null);
                            }}
                            className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Remove</span>
                          </button>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-3 text-[11px]">
                          <label className="block text-slate-400">
                            Target Item / Person
                            <input
                              type="text"
                              value={focusKeyframes[selectedKfIdx].targetLabel}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, targetLabel: val } : item
                                  )
                                );
                              }}
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                            />
                          </label>

                          <label className="block text-slate-400">
                            Motion Style
                            <select
                              value={focusKeyframes[selectedKfIdx].motion}
                              onChange={(e) => {
                                const val = e.target.value as CameraShotMotion;
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, motion: val } : item
                                  )
                                );
                              }}
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                            >
                              <option value="snap-zoom-in">Snap Zoom In</option>
                              <option value="smooth-zoom-in">Smooth Zoom In</option>
                              <option value="rack-pan">Rack Pan (Shift Item)</option>
                              <option value="zoom-out-reveal">Zoom Out Reveal</option>
                              <option value="hold-punch">Impact Hold Punch</option>
                            </select>
                          </label>

                          <label className="block text-slate-400">
                            Zoom ({focusKeyframes[selectedKfIdx].zoom.toFixed(2)}×)
                            <input
                              type="range"
                              min={1.0}
                              max={5.5}
                              step={0.05}
                              value={focusKeyframes[selectedKfIdx].zoom}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, zoom: val } : item
                                  )
                                );
                              }}
                              className="mt-2 w-full accent-blue-500"
                            />
                          </label>

                          <label className="block text-slate-400">
                            Focus X ({Math.round(focusKeyframes[selectedKfIdx].focusX * 100)}%)
                            <input
                              type="range"
                              min={0.08}
                              max={0.92}
                              step={0.02}
                              value={focusKeyframes[selectedKfIdx].focusX}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, focusX: val } : item
                                  )
                                );
                              }}
                              className="mt-2 w-full accent-blue-500"
                            />
                          </label>

                          <label className="block text-slate-400">
                            Focus Y ({Math.round(focusKeyframes[selectedKfIdx].focusY * 100)}%)
                            <input
                              type="range"
                              min={0.1}
                              max={0.9}
                              step={0.02}
                              value={focusKeyframes[selectedKfIdx].focusY}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, focusY: val } : item
                                  )
                                );
                              }}
                              className="mt-2 w-full accent-blue-500"
                            />
                          </label>

                          <label className="block text-slate-400">
                            Timestamp (s)
                            <input
                              type="number"
                              min={0}
                              max={Math.max(0, clipDuration - 0.3)}
                              step={0.2}
                              value={focusKeyframes[selectedKfIdx].timeOffset}
                              onChange={(e) => {
                                const val = Math.max(0, Math.min(clipDuration - 0.3, Number(e.target.value) || 0));
                                setFocusKeyframes((prev) =>
                                  prev.map((item, idx) =>
                                    idx === selectedKfIdx ? { ...item, timeOffset: Number(val.toFixed(2)) } : item
                                  )
                                );
                              }}
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100"
                            />
                          </label>
                        </div>

                        {(cropMode === 'split-screen' ||
                          cropMode === 'pip-focus' ||
                          focusKeyframes[selectedKfIdx].secondaryFocusX !== undefined) && (
                          <div className="grid gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-4 text-[11px]">
                            <label className="block text-slate-400">
                              {cropMode === 'pip-focus' ? 'PiP Inset Label' : 'Bottom Panel Label'}
                              <input
                                type="text"
                                value={focusKeyframes[selectedKfIdx].secondaryLabel ?? ''}
                                placeholder="Secondary target"
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setFocusKeyframes((prev) =>
                                    prev.map((item, idx) =>
                                      idx === selectedKfIdx ? { ...item, secondaryLabel: val } : item
                                    )
                                  );
                                }}
                                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                              />
                            </label>

                            <label className="block text-slate-400">
                              Secondary X ({Math.round((focusKeyframes[selectedKfIdx].secondaryFocusX ?? 0.74) * 100)}%)
                              <input
                                type="range"
                                min={0.08}
                                max={0.92}
                                step={0.02}
                                value={focusKeyframes[selectedKfIdx].secondaryFocusX ?? 0.74}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setFocusKeyframes((prev) =>
                                    prev.map((item, idx) =>
                                      idx === selectedKfIdx ? { ...item, secondaryFocusX: val } : item
                                    )
                                  );
                                }}
                                className="mt-2 w-full accent-blue-500"
                              />
                            </label>

                            <label className="block text-slate-400">
                              Secondary Y ({Math.round((focusKeyframes[selectedKfIdx].secondaryFocusY ?? 0.48) * 100)}%)
                              <input
                                type="range"
                                min={0.1}
                                max={0.9}
                                step={0.02}
                                value={focusKeyframes[selectedKfIdx].secondaryFocusY ?? 0.48}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setFocusKeyframes((prev) =>
                                    prev.map((item, idx) =>
                                      idx === selectedKfIdx ? { ...item, secondaryFocusY: val } : item
                                    )
                                  );
                                }}
                                className="mt-2 w-full accent-blue-500"
                              />
                            </label>

                            <label className="block text-slate-400">
                              Sec. Zoom ({(focusKeyframes[selectedKfIdx].secondaryZoom ?? 1.26).toFixed(2)}×)
                              <input
                                type="range"
                                min={1.0}
                                max={3.8}
                                step={0.02}
                                value={focusKeyframes[selectedKfIdx].secondaryZoom ?? 1.26}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setFocusKeyframes((prev) =>
                                    prev.map((item, idx) =>
                                      idx === selectedKfIdx ? { ...item, secondaryZoom: val } : item
                                    )
                                  );
                                }}
                                className="mt-2 w-full accent-blue-500"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Click “AI Track Subjects &amp; Zoom” to analyze video frames and automatically generate focus-shifting zoom-in/zoom-out beats.
                  </p>
                )}
              </div>

              {/* Cover Thumbnail & Vibe Controls */}
              <div className="sm:col-span-2 border-t border-slate-800 pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-100">
                      Cover Thumbnail &amp; Vibe Design
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      Custom 9:16 cover writing, expressive emojis, and graphic art direction matched to this clip.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={regeneratingThumb}
                    onClick={handleRegenerateCover}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regeneratingThumb ? 'animate-spin' : ''}`} />
                    <span>{regeneratingThumb ? 'Designing Cover...' : 'Apply & Regenerate Cover'}</span>
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Thumbnail Design Vibe
                    <select
                      value={thumbnailStyle}
                      onChange={(e) => setThumbnailStyle(e.target.value as ThumbnailVibeStyle)}
                      className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      <option value="auto">Auto Match Video Vibe</option>
                      <option value="viral-pop">Viral Pop (Diagonal Accent &amp; Glow)</option>
                      <option value="lifestyle-warm">Lifestyle / Holiday Warm (Editorial Blush)</option>
                      <option value="comedy-sticker">Comedy Sticker Card (Bold Pop Outline)</option>
                      <option value="cinematic-editorial">Cinematic Editorial (Serif &amp; Hairline)</option>
                      <option value="tech-neon">Tech &amp; Gaming Neon (HUD Brackets)</option>
                      <option value="podcast-quote">Podcast Quote (Studio Statement)</option>
                    </select>
                  </label>

                  <label className="block text-xs font-medium text-slate-300">
                    Cover Writing (2–5 punchy words)
                    <input
                      type="text"
                      dir={rtl ? 'rtl' : 'ltr'}
                      value={thumbnailText}
                      onChange={(e) => setThumbnailText(e.target.value)}
                      placeholder="SAINT NIC TAX"
                      className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                    />
                  </label>

                  <div className="sm:col-span-2 space-y-2">
                    <label className="block text-xs font-medium text-slate-300">
                      Cover Emojis (space-separated, up to 3)
                      <input
                        type="text"
                        value={thumbnailEmojisInput}
                        onChange={(e) => setThumbnailEmojisInput(e.target.value)}
                        placeholder="🎅 🎁 ✨"
                        className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-[11px] text-slate-400">Quick packs:</span>
                      {[
                        '🎅 🎁 ✨',
                        '😭 💀 🔥',
                        '😱 🚨 👀',
                        '💖 ✨ 💁‍♀️',
                        '🎙️ 💯 🔥',
                        '⚡ 🧠 🚀',
                      ].map((pack) => (
                        <button
                          key={pack}
                          type="button"
                          onClick={() => setThumbnailEmojisInput(pack)}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-200 hover:border-slate-500"
                        >
                          {pack}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-6 border-t border-slate-800 pt-4 text-xs text-slate-200">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={normalizeAudio}
                  onChange={(e) => setNormalizeAudio(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-blue-500"
                />
                <span>EBU R128 Audio Normalization</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dynamicZoom}
                  onChange={(e) => setDynamicZoom(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-blue-500"
                />
                <span>Subtle Dynamic Zoom</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={watermarkEnabled}
                  onChange={(e) => setWatermarkEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-blue-500"
                />
                <span>Include Watermark</span>
              </label>

              {project.logo && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={logoEnabled}
                    onChange={(e) => setLogoEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-600 accent-blue-500"
                  />
                  <span>Show Project Logo</span>
                </label>
              )}

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ctaOverlayEnabled}
                  onChange={(e) => setCtaOverlayEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-blue-500"
                />
                <span>Show &ldquo;Like &amp; Subscribe&rdquo; CTA</span>
              </label>
            </div>

            {/* Project Brand Logo Overlay Controls */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/45 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
                    <ImageIcon className="h-3.5 w-3.5 text-blue-400" />
                    <span>Project Brand Logo Overlay</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {project.logo
                      ? 'Burned automatically into rendered 9:16 highlights when "Show Project Logo" is enabled.'
                      : 'Attach a PNG, JPG, or WEBP logo to display it on every highlight for this video.'}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={logoUploadRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setLogoBusy(true);
                      try {
                        await onUploadProjectLogo(project.id, file, {
                          position: draftLogoPos,
                          sizePct: draftLogoSize,
                          opacity: draftLogoOpacity,
                        });
                      } catch {
                        // Error banner handled in App
                      } finally {
                        setLogoBusy(false);
                        if (logoUploadRef.current) {
                          logoUploadRef.current.value = '';
                        }
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={logoBusy}
                    onClick={() => logoUploadRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/60 hover:text-white disabled:opacity-50 whitespace-nowrap"
                  >
                    {logoBusy ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                        <span>Updating...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="h-3.5 w-3.5 text-blue-400" />
                        <span>{project.logo ? 'Replace Logo' : 'Upload Brand Logo'}</span>
                      </>
                    )}
                  </button>
                  {project.logo && (
                    <button
                      type="button"
                      disabled={logoBusy}
                      onClick={async () => {
                        setLogoBusy(true);
                        try {
                          await onRemoveProjectLogo(project.id);
                        } finally {
                          setLogoBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-400 hover:border-rose-500/50 hover:text-rose-400 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {project.logo && (
                <div className="grid gap-4 border-t border-slate-800/80 pt-3 sm:grid-cols-[72px_1fr] items-center">
                  <div
                    className="flex h-16 w-[72px] items-center justify-center overflow-hidden rounded-lg border border-slate-700 p-1.5"
                    style={{
                      backgroundColor: '#0f172a',
                      backgroundImage:
                        'linear-gradient(45deg, #1e293b 25%, transparent 25%), linear-gradient(-45deg, #1e293b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1e293b 75%), linear-gradient(-45deg, transparent 75%, #1e293b 75%)',
                      backgroundSize: '10px 10px',
                      backgroundPosition: '0 0, 0 5px, 5px -5px, -5px 0',
                    }}
                  >
                    <img
                      src={project.logo.fileUrl}
                      alt={project.logo.filename}
                      className="max-h-full max-w-full object-contain"
                      style={{ opacity: draftLogoOpacity }}
                    />
                  </div>

                  <div className="space-y-2.5 min-w-0">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: 'top-left', label: 'Top Left' },
                          { id: 'top-right', label: 'Top Right' },
                          { id: 'bottom-left', label: 'Bottom Left' },
                          { id: 'bottom-right', label: 'Bottom Right' },
                        ] as const
                      ).map((pos) => (
                        <button
                          key={pos.id}
                          type="button"
                          disabled={logoBusy}
                          onClick={async () => {
                            setDraftLogoPos(pos.id);
                            setLogoBusy(true);
                            try {
                              await onUpdateProjectLogo(project.id, {
                                position: pos.id,
                                sizePct: draftLogoSize,
                                opacity: draftLogoOpacity,
                              });
                            } finally {
                              setLogoBusy(false);
                            }
                          }}
                          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                            draftLogoPos === pos.id
                              ? 'border-blue-500 bg-blue-500/15 text-blue-300'
                              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                      <label className="flex flex-1 min-w-[140px] items-center gap-2">
                        <span className="shrink-0 text-slate-400">Size</span>
                        <input
                          type="range"
                          min={8}
                          max={32}
                          step={1}
                          value={draftLogoSize}
                          onChange={(e) => setDraftLogoSize(Number(e.target.value))}
                          className="w-full accent-blue-500"
                        />
                        <span className="w-8 text-right font-mono tabular-nums">{draftLogoSize}%</span>
                      </label>

                      <label className="flex flex-1 min-w-[140px] items-center gap-2">
                        <span className="shrink-0 text-slate-400">Opacity</span>
                        <input
                          type="range"
                          min={30}
                          max={100}
                          step={5}
                          value={Math.round(draftLogoOpacity * 100)}
                          onChange={(e) => setDraftLogoOpacity(Number(e.target.value) / 100)}
                          className="w-full accent-blue-500"
                        />
                        <span className="w-9 text-right font-mono tabular-nums">
                          {Math.round(draftLogoOpacity * 100)}%
                        </span>
                      </label>

                      {(draftLogoSize !== project.logo.sizePct ||
                        Math.abs(draftLogoOpacity - project.logo.opacity) > 0.005 ||
                        draftLogoPos !== project.logo.position) && (
                        <button
                          type="button"
                          disabled={logoBusy}
                          onClick={async () => {
                            setLogoBusy(true);
                            try {
                              await onUpdateProjectLogo(project.id, {
                                position: draftLogoPos,
                                sizePct: draftLogoSize,
                                opacity: draftLogoOpacity,
                              });
                            } finally {
                              setLogoBusy(false);
                            }
                          }}
                          className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          Apply Logo Changes
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-3 border-t border-slate-800 pt-5">
              <button
                type="button"
                disabled={saving}
                onClick={persistCurrentSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? 'Saving...' : 'Save Edits'}</span>
              </button>

              <button
                type="button"
                disabled={rendering}
                onClick={handleRender}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {rendering ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Rendering 1080×1920...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="h-3.5 w-3.5" />
                    <span>Render 9:16 MP4 (FFmpeg)</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={generatingVariants}
                onClick={handleGenerateVariants}
                className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-500/10 px-3.5 py-2 text-xs font-medium text-purple-300 hover:bg-purple-500/20 disabled:opacity-50"
              >
                {generatingVariants ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Rendering 3 Variants...</span>
                  </>
                ) : (
                  <>
                    <CopyPlus className="h-3.5 w-3.5" />
                    <span>Generate 3 A/B Hook Variants</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={exporting}
                onClick={handleExport}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                {exporting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Exporting...</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>Export Locally</span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* YouTube Production Intelligence: Hook Scorer, Package Audit, Dead-Air EDL, SEO */}
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  YouTube Production Intelligence (Hook · Package · EDL · SEO)
                </h3>
                <p className="text-xs text-slate-400">
                  Evaluates opening hook formula, title/cover synergy, dead-air cut decisions (applied directly in FFmpeg render), and search queries.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={refreshingIntel || polishingIntel}
                  onClick={() => handleRefreshIntel({ refreshEdl: true })}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingIntel ? 'animate-spin' : ''}`} />
                  <span>{refreshingIntel ? 'Evaluating...' : 'Analyze / Re-Scan EDL'}</span>
                </button>
                <button
                  type="button"
                  disabled={polishingIntel || refreshingIntel}
                  onClick={() => handleRefreshIntel({ optimizeWithAi: true })}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 whitespace-nowrap"
                >
                  {polishingIntel ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Polishing Copy...</span>
                    </>
                  ) : (
                    <>
                      <Wand2 className="h-3.5 w-3.5" />
                      <span>Polish Hook &amp; Package (AI)</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {!activeHighlight.youtubeIntelligence ? (
              <p className="text-xs text-slate-400">
                Click “Analyze / Re-Scan EDL” to score this clip’s opening hook, check title vs. cover duplication, and map dead-air trim cuts.
              </p>
            ) : (
              (() => {
                const yt = activeHighlight.youtubeIntelligence!;
                const hk = yt.hookEvaluation;
                const pkg = yt.packageAudit;
                const activeEdl = edlPlan ?? yt.editDecisionPlan;

                return (
                  <div className="space-y-5">
                    <div className="grid gap-4 sm:grid-cols-2">
                      {/* Hook Evaluation */}
                      <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-200">
                            Opening Hook Formula
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-xs font-semibold ${
                              hk.grade === 'S' || hk.grade === 'A'
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                : hk.grade === 'B'
                                ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                            }`}
                          >
                            Grade {hk.grade} · {hk.score}/100
                          </span>
                        </div>
                        <p className="text-xs font-medium text-sky-300">{hk.formula}</p>
                        {hk.strengths.length > 0 && (
                          <ul className="space-y-1 text-[11px] text-slate-300">
                            {hk.strengths.map((s, idx) => (
                              <li key={idx}>• {s}</li>
                            ))}
                          </ul>
                        )}
                        {hk.weaknesses.length > 0 && (
                          <ul className="space-y-1 text-[11px] text-amber-300">
                            {hk.weaknesses.map((w, idx) => (
                              <li key={idx}>! {w}</li>
                            ))}
                          </ul>
                        )}
                        {hk.suggestedHooks.length > 0 && (
                          <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                            <span className="text-[11px] font-medium text-slate-400">
                              Click to apply alternative opening hook:
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {hk.suggestedHooks.map((sug) => (
                                <button
                                  key={sug}
                                  type="button"
                                  onClick={() => setHookHeadline(sug)}
                                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-500/50 hover:text-sky-200 text-left"
                                >
                                  {sug}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Title & Cover Package Audit */}
                      <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-200">
                            Title + Cover Synergy
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-xs font-semibold ${
                              pkg.score >= 80
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                : pkg.score >= 60
                                ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                            }`}
                          >
                            {pkg.score}/100
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-300">
                          <span>Title: {pkg.titleLength} chars</span>
                          <span>Cover: {pkg.coverWordCount} words</span>
                          <span>Overlap: {pkg.duplicationOverlap}%</span>
                        </div>
                        {pkg.issues.length === 0 ? (
                          <p className="text-[11px] text-emerald-300">
                            Title and Cover complement each other with clean length and zero word duplication.
                          </p>
                        ) : (
                          <ul className="space-y-1 text-[11px] text-amber-300">
                            {pkg.issues.map((iss, idx) => (
                              <li key={idx}>! {iss}</li>
                            ))}
                          </ul>
                        )}
                        {(pkg.improvedTitle || pkg.improvedCoverText) && (
                          <div className="space-y-2 border-t border-slate-800 pt-2.5">
                            <div className="text-[11px] text-slate-300 space-y-0.5">
                              {pkg.improvedTitle && (
                                <p>
                                  <span className="text-slate-400">Suggested Title:</span>{' '}
                                  {pkg.improvedTitle}
                                </p>
                              )}
                              {pkg.improvedCoverText && (
                                <p>
                                  <span className="text-slate-400">Suggested Cover:</span>{' '}
                                  {pkg.improvedCoverText}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (pkg.improvedTitle) setTitle(pkg.improvedTitle);
                                if (pkg.improvedCoverText) setThumbnailText(pkg.improvedCoverText);
                              }}
                              className="rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                            >
                              Apply Title &amp; Cover Pair
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Interactive Edit Decision List (EDL) */}
                    <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-semibold text-slate-200">
                            Edit Decision List (EDL) · Dead-Air &amp; Pacing Cuts
                          </span>
                          <p className="text-[11px] text-slate-400">
                            Checked “cut-dead-air” items are automatically trimmed during FFmpeg 9:16 render (save or re-render after toggling).
                          </p>
                        </div>
                        <span className="font-mono text-xs text-sky-300">
                          {activeEdl.cutCount} cut(s) · -{activeEdl.deadAirSec.toFixed(1)}s dead air ·{' '}
                          {activeEdl.punchCount} emphasis beat(s)
                        </span>
                      </div>

                      {activeEdl.decisions.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          No long dead-air gaps detected in this clip’s transcript — pacing is already tight.
                        </p>
                      ) : (
                        <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 pr-1">
                          {activeEdl.decisions.map((dec) => (
                            <div
                              key={dec.id}
                              className="flex items-center justify-between gap-3 py-2 text-xs"
                            >
                              <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                                <input
                                  type="checkbox"
                                  checked={dec.enabled}
                                  onChange={() => handleToggleEdlDecision(dec.id)}
                                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 accent-sky-500"
                                />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                        dec.action === 'cut-dead-air'
                                          ? 'bg-rose-500/15 text-rose-300'
                                          : dec.action === 'preserve-reaction'
                                          ? 'bg-emerald-500/15 text-emerald-300'
                                          : 'bg-sky-500/15 text-sky-300'
                                      }`}
                                    >
                                      {dec.action}
                                    </span>
                                    <span className="font-mono text-[11px] text-slate-300">
                                      +{dec.startOffset.toFixed(2)}s → +{dec.endOffset.toFixed(2)}s (
                                      {dec.duration.toFixed(2)}s)
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-400 truncate">{dec.reason}</p>
                                </div>
                              </label>
                              <button
                                type="button"
                                onClick={() => seekPreviewToRelativeTime(dec.startOffset)}
                                className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-500 shrink-0"
                              >
                                Jump
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Target Search Queries & SEO Tags */}
                    {(yt.seoSuggestions.targetQueries.length > 0 ||
                      yt.seoSuggestions.tags.length > 0) && (
                      <div className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="space-y-1 text-xs">
                          <p className="text-slate-300">
                            <span className="font-medium text-slate-200">Target Search Queries:</span>{' '}
                            {yt.seoSuggestions.targetQueries.join(' · ')}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            <span className="font-medium text-slate-300">SEO Tags:</span>{' '}
                            {yt.seoSuggestions.tags.join(', ')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyComplianceCopy(
                              'yt_seo',
                              `${yt.seoSuggestions.targetQueries.join('\n')}\n\nTags: ${yt.seoSuggestions.tags.join(', ')}`
                            )
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 shrink-0"
                        >
                          {copiedCopyKey === 'yt_seo' ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              <span>Copied SEO</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy Queries &amp; Tags</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </section>

          {/* Comment Engagement Engine */}
          <CommentStrategyPanel
            strategy={activeHighlight.commentStrategy}
            titleLabel="Comment Engagement Strategy"
            busy={commentBusy}
            error={commentError}
            onGenerate={async () => {
              setCommentBusy(true);
              setCommentError(null);
              try {
                await onGenerateCommentStrategy(activeHighlight.id, { useAi: true });
              } catch (err) {
                setCommentError(
                  err instanceof Error ? err.message : 'Failed to generate comment strategy.'
                );
              } finally {
                setCommentBusy(false);
              }
            }}
            onUpdateStrategy={async (nextStrategy) => {
              setCommentError(null);
              try {
                await onSaveHighlight(activeHighlight.id, { commentStrategy: nextStrategy });
              } catch (err) {
                setCommentError(
                  err instanceof Error ? err.message : 'Failed to update comment placement.'
                );
              }
            }}
          />

          {/* AI Campaign Brief Compliance Audit + Ready-to-Post Copy */}
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  AI Campaign Brief Compliance &amp; Ready-to-Post Copy
                </h3>
                <p className="text-xs text-slate-400">
                  Gemini Vision inspects rendered frames against your brief rules, opening hook, and safe zones, and prepares TikTok, Reels, and Shorts captions.
                </p>
              </div>
              <button
                type="button"
                disabled={auditingCompliance}
                onClick={handleRunComplianceAudit}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3.5 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap"
              >
                {auditingCompliance ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Auditing Frames...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{complianceAudit ? 'Re-run Compliance Audit' : 'Run AI Compliance Audit'}</span>
                  </>
                )}
              </button>
            </div>

            {!complianceAudit ? (
              <p className="text-xs text-slate-400">
                Click “Run AI Compliance Audit” to verify brief rules on rendered frames and generate ready-to-copy platform captions.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-4 py-3">
                  <div className="space-y-0.5">
                    <span
                      className={`text-xs font-semibold ${
                        complianceAudit.passed ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {complianceAudit.passed ? 'Ready to Post' : 'Review Flagged Checks'} · Score{' '}
                      <span className="font-mono">{complianceAudit.score}/100</span>
                      {complianceAudit.recommendedPlatform && (
                        <span className="text-slate-300 font-normal">
                          {' '}
                          · Suggested: {complianceAudit.recommendedPlatform}
                        </span>
                      )}
                    </span>
                    <p className="text-xs text-slate-300">{complianceAudit.summary}</p>
                  </div>
                </div>

                <div className="divide-y divide-slate-800/80">
                  {complianceAudit.checks.map((chk, cIdx) => (
                    <div
                      key={`${chk.name}_${cIdx}`}
                      className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div className="flex items-start gap-2.5">
                        {chk.status === 'pass' ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        ) : chk.status === 'warn' ? (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                        )}
                        <div>
                          <p className="text-xs font-medium text-slate-200">{chk.name}</p>
                          <p className="text-xs text-slate-400">{chk.detail}</p>
                        </div>
                      </div>
                      <span className="font-mono text-xs uppercase text-slate-400 shrink-0">
                        {chk.status}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Ready-to-Post Platform Copy */}
                {(() => {
                  const activeCopyTab =
                    (copyTab === 'x' && !complianceAudit.readyToPost.x) ||
                    (copyTab === 'facebook' && !complianceAudit.readyToPost.facebook)
                      ? 'tiktok'
                      : copyTab;
                  const copyObj =
                    (activeCopyTab === 'x'
                      ? complianceAudit.readyToPost.x
                      : activeCopyTab === 'facebook'
                      ? complianceAudit.readyToPost.facebook
                      : complianceAudit.readyToPost[activeCopyTab]) ??
                    complianceAudit.readyToPost.tiktok;
                  const fullText = `${copyObj.title}\n\n${copyObj.description}\n\n${copyObj.hashtags.join(' ')}`;
                  const copyRtl = isArabicText(copyObj.title) || isArabicText(copyObj.description);
                  const tabs: Array<readonly ['tiktok' | 'reels' | 'shorts' | 'x' | 'facebook', string]> = [
                    ['tiktok', 'TikTok'],
                    ['reels', 'Instagram Reels'],
                    ['shorts', 'YouTube Shorts'],
                    ...(complianceAudit.readyToPost.facebook ? ([['facebook', 'Facebook Reels']] as const) : []),
                    ...(complianceAudit.readyToPost.x ? ([['x', 'X']] as const) : []),
                  ];
                  return (
                    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 p-0.5">
                          {tabs.map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setCopyTab(key)}
                              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                                activeCopyTab === key
                                  ? 'bg-slate-800 text-slate-50'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        <button
                          type="button"
                          onClick={() => handleCopyComplianceCopy(`editor_${copyTab}`, fullText)}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                        >
                          {copiedCopyKey === `editor_${copyTab}` ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy Caption &amp; Tags</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div dir={copyRtl ? 'rtl' : 'ltr'} className="space-y-1.5 text-sm">
                        <p className="font-semibold text-slate-100">{copyObj.title}</p>
                        <p className="whitespace-pre-line text-xs leading-relaxed text-slate-300">{copyObj.description}</p>
                        <p className="text-xs text-blue-400">{copyObj.hashtags.join(' ')}</p>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </section>

          {/* Quality Control Agent Panel */}
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Quality Control Agent Report
                </h3>
                <p className="text-xs text-slate-400">
                  Validates FFprobe resolution, codec integrity, complete speech framing, and category fit.
                </p>
              </div>
              {qc && (
                <span
                  className={`text-xs font-semibold ${
                    qc.passed ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {qc.passed ? 'Passed All Checks' : `${qc.fixableIssues.length} Fixable Issue(s)`}
                </span>
              )}
            </div>

            {!qc ? (
              <p className="text-xs text-slate-400">
                Render this clip to execute automated Quality Control validation.
              </p>
            ) : (
              <>
                <div className="divide-y divide-slate-800/80">
                  {qc.checks.map((chk) => (
                    <div key={chk.name} className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                      <div className="flex items-start gap-2.5">
                        {chk.status === 'pass' ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        ) : chk.status === 'warn' ? (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                        )}
                        <div>
                          <p className="text-xs font-medium text-slate-200">{chk.name}</p>
                          <p className="text-xs text-slate-400">{chk.detail}</p>
                        </div>
                      </div>
                      <span className="font-mono text-xs uppercase text-slate-400 shrink-0">
                        {chk.status}
                      </span>
                    </div>
                  ))}
                </div>

                {qc.fixableIssues.length > 0 && (
                  <div className="flex items-center justify-between gap-4 border-t border-slate-800 pt-4">
                    <p className="text-xs text-amber-300">
                      Fixable: {qc.fixableIssues.join(' · ')}
                    </p>
                    <button
                      type="button"
                      disabled={healing}
                      onClick={handleAutoHeal}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${healing ? 'animate-spin' : ''}`} />
                      <span>{healing ? 'Regenerating...' : 'Auto-Regenerate Clip'}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
