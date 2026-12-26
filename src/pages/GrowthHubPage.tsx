import {
  Activity,
  ArrowRight,
  BarChart3,
  Calendar,
  Check,
  Copy,
  FileSpreadsheet,
  Flame,
  Loader2,
  MessageSquare,
  Search,
  Sparkles,
  Target,
  TrendingUp,
  Upload,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudioPage } from '../components/Sidebar';
import type {
  CommentCategory,
  GrowthWorkspaceSnapshot,
  RetentionPoint,
} from '../types/studio';

interface GrowthHubPageProps {
  onNavigate: (page: StudioPage) => void;
  onLaunchShortBrief: (title: string, brief: string) => void;
  onLaunchLongForm: (title: string, prompt: string, targetMinutes?: number) => void;
  onError: (msg: string | null) => void;
}

type GrowthTab = 'retention' | 'outliers' | 'script-lab' | 'comments' | 'planner-audit';

const SAMPLE_RETENTION_CSV = `Video position (%),Absolute audience retention (%)
0,100
5,88
10,73
15,61
20,58
25,55
30,45
35,44
40,43
45,46
50,49
55,44
60,34
65,33
70,32
75,35
80,31
85,29
90,28
95,27
100,24`;

const SAMPLE_NICHE_LISTINGS = `Title | Channel | Views | Channel Median | URL
Why 90% of AI Video Pipelines Fail at Retention | CreatorLab | 42000 | 6500 | https://www.youtube.com/watch?v=sample1
Stop Using Slow Intros — The 2s Hook Rule | FrameCraft | 18500 | 3200 | https://www.youtube.com/watch?v=sample2
Weekly Studio Gear Tour 2026 | BigTechDaily | 48000 | 55000 | https://www.youtube.com/watch?v=sample3
I Cut Every Pause From My Podcast — 3x Watch Time | AudioPulse | 29000 | 4800 | https://www.youtube.com/watch?v=sample4
Basic Editing Workflow Part 4 | CreatorLab | 5900 | 6500 | https://www.youtube.com/watch?v=sample5`;

const SAMPLE_COMMENTS = `@AlexEdits: How do you get the captions to pop right on the beat without overlapping?
@StudioNerd: Please make a video on automating vertical split-screen edits for gaming streams!
@MarkR: The intro dragged a bit too fast and audio was slightly hot at 0:18, good breakdown otherwise.
@SamiClips: Can you cover how to export chapters cleanly for 45 minute documentaries?
@DanaCreates: That dead-air EDL cut literally doubled my average view duration on Shorts, huge help!`;

const SAMPLE_AUDIT_VIDEOS = `Title | Views | CTR % | Avg Retention % | Format
Studio Setup Tour | 2400 | 3.1 | 44 | long-form
How I Automated Vertical Gaming Clips | 14800 | 6.8 | 63 | shorts
Editing Breakdown Episode 12 | 1900 | 2.9 | 39 | long-form
Why Your 30-Second Hook Leaks Viewers | 19200 | 7.4 | 71 | shorts
Podcast Highlights Compilation | 3100 | 3.6 | 42 | long-form`;

function RetentionCurveSvg({ points }: { points: RetentionPoint[] }) {
  if (points.length < 2) return null;
  const width = 760;
  const height = 180;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxRet = Math.max(100, ...points.map((p) => p.retentionPct));
  const maxPos = Math.max(100, ...points.map((p) => p.positionPct));

  const coords = points.map((p) => {
    const x = padL + (p.positionPct / maxPos) * innerW;
    const y = padT + innerH - (p.retentionPct / maxRet) * innerH;
    return { x, y, p };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full min-w-[480px] h-44 select-none">
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = padT + innerH - (tick / maxRet) * innerH;
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#1E293B"
                strokeWidth="1"
              />
              <text x={4} y={y + 4} fill="#64748B" fontSize="10" fontFamily="monospace">
                {tick}%
              </text>
            </g>
          );
        })}
        <path d={areaPath} fill="#3B82F6" fillOpacity="0.14" />
        <path d={linePath} fill="none" stroke="#3B82F6" strokeWidth="2.2" />
        {coords.map((c, idx) => {
          const prev = coords[idx - 1];
          const isDrop = prev && prev.p.retentionPct - c.p.retentionPct >= 4;
          const isPeak = prev && c.p.retentionPct - prev.p.retentionPct >= 2;
          return (
            <circle
              key={`${c.p.positionPct}-${idx}`}
              cx={c.x}
              cy={c.y}
              r={isDrop || isPeak ? 4 : 2}
              fill={isDrop ? '#DC2626' : isPeak ? '#16A34A' : '#60A5FA'}
            />
          );
        })}
        <text x={padL} y={height - 6} fill="#64748B" fontSize="10" fontFamily="monospace">
          0%
        </text>
        <text
          x={padL + innerW / 2 - 12}
          y={height - 6}
          fill="#64748B"
          fontSize="10"
          fontFamily="monospace"
        >
          50%
        </text>
        <text x={width - padR - 28} y={height - 6} fill="#64748B" fontSize="10" fontFamily="monospace">
          100%
        </text>
      </svg>
    </div>
  );
}

export function GrowthHubPage({
  onNavigate,
  onLaunchShortBrief,
  onLaunchLongForm,
  onError,
}: GrowthHubPageProps) {
  const [activeTab, setActiveTab] = useState<GrowthTab>('retention');
  const [workspace, setWorkspace] = useState<GrowthWorkspaceSnapshot | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 1. Retention state
  const csvFileRef = useRef<HTMLInputElement | null>(null);
  const [retentionCsv, setRetentionCsv] = useState('');
  const [retentionLabel, setRetentionLabel] = useState('YouTube Studio Retention CSV');
  const [retentionDurationSec, setRetentionDurationSec] = useState('480');
  const [retentionBusy, setRetentionBusy] = useState(false);

  // 2. Niche Outliers state
  const [channelUrlInput, setChannelUrlInput] = useState('');
  const [nicheRawInput, setNicheRawInput] = useState('');
  const [nicheUseAi, setNicheUseAi] = useState(true);
  const [nicheBusy, setNicheBusy] = useState(false);

  // 3. Script Lab state
  const [scriptTopic, setScriptTopic] = useState('');
  const [scriptFormat, setScriptFormat] = useState<'shorts' | 'long-form'>('shorts');
  const [scriptDurationSec, setScriptDurationSec] = useState('45');
  const [scriptAngle, setScriptAngle] = useState('');
  const [scriptUseAi, setScriptUseAi] = useState(true);
  const [scriptBusy, setScriptBusy] = useState(false);
  const [hookFilter, setHookFilter] = useState('');

  // 4. Comments state
  const [commentsRaw, setCommentsRaw] = useState('');
  const [creatorVoice, setCreatorVoice] = useState('Direct, tactical, encouraging creator voice');
  const [commentsUseAi, setCommentsUseAi] = useState(true);
  const [commentsBusy, setCommentsBusy] = useState(false);
  const [commentCategoryFilter, setCommentCategoryFilter] = useState<'all' | CommentCategory>('all');

  // 5. Planner & Audit state
  const [hoursPerWeek, setHoursPerWeek] = useState('8');
  const [shortsPerWeek, setShortsPerWeek] = useState('3');
  const [longFormPerMonth, setLongFormPerMonth] = useState('2');
  const [planBusy, setPlanBusy] = useState(false);

  const [auditChannelName, setAuditChannelName] = useState('My Creator Channel');
  const [auditVideosText, setAuditVideosText] = useState('');
  const [auditUseAi, setAuditUseAi] = useState(true);
  const [auditBusy, setAuditBusy] = useState(false);

  const fetchWorkspace = useCallback(async () => {
    try {
      const res = await fetch('/api/growth/workspace');
      if (!res.ok) return;
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot };
      if (data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      // ignore initial load miss
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  useEffect(() => {
    void fetchWorkspace();
  }, [fetchWorkspace]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onError('Clipboard copy failed in this browser context.');
    }
  };

  const handleCsvFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRetentionCsv(text);
    setRetentionLabel(file.name);
    e.target.value = '';
  };

  const handleAnalyzeRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setRetentionBusy(true);
    try {
      const res = await fetch('/api/growth/retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csvText: retentionCsv,
          durationSec: Number(retentionDurationSec) || undefined,
          sourceLabel: retentionLabel.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Retention analysis failed');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Retention analysis failed');
    } finally {
      setRetentionBusy(false);
    }
  };

  const handleRunNicheResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setNicheBusy(true);
    try {
      const res = await fetch('/api/growth/niche-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelUrl: channelUrlInput,
          rawInput: nicheRawInput,
          synthesizeWithAi: nicheUseAi,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Niche outlier scan failed');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Niche outlier scan failed');
    } finally {
      setNicheBusy(false);
    }
  };

  const handleRunScriptLab = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setScriptBusy(true);
    try {
      const res = await fetch('/api/growth/script-lab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: scriptTopic,
          format: scriptFormat,
          targetDurationSec: Number(scriptDurationSec) || undefined,
          nicheAngle: scriptAngle.trim() || undefined,
          retentionAdvice: workspace?.retention?.recommendedShortBrief || undefined,
          useAi: scriptUseAi,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Script generation failed');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Script generation failed');
    } finally {
      setScriptBusy(false);
    }
  };

  const handleAnalyzeComments = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setCommentsBusy(true);
    try {
      const res = await fetch('/api/growth/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawComments: commentsRaw,
          creatorVoice,
          useAi: commentsUseAi,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Comment analysis failed');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Comment analysis failed');
    } finally {
      setCommentsBusy(false);
    }
  };

  const handleGeneratePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setPlanBusy(true);
    try {
      const res = await fetch('/api/growth/publishing-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hoursPerWeek: Number(hoursPerWeek) || 8,
          shortsPerWeek: Number(shortsPerWeek) || 3,
          longFormPerMonth: Number(longFormPerMonth) || 2,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to build publishing plan');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to build publishing plan');
    } finally {
      setPlanBusy(false);
    }
  };

  const handleRunChannelAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    setAuditBusy(true);
    try {
      const res = await fetch('/api/growth/channel-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelName: auditChannelName,
          videosText: auditVideosText,
          useAi: auditUseAi,
        }),
      });
      const data = (await res.json()) as { workspace?: GrowthWorkspaceSnapshot; error?: string };
      if (!res.ok) throw new Error(data.error || 'Channel audit failed');
      if (data.workspace) setWorkspace(data.workspace);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Channel audit failed');
    } finally {
      setAuditBusy(false);
    }
  };

  const filteredHookVariants = useMemo(() => {
    const list = workspace?.scriptLab?.hookVariants ?? [];
    const q = hookFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (v) =>
        v.formulaName.toLowerCase().includes(q) ||
        v.hookText.toLowerCase().includes(q) ||
        v.whyItWorks.toLowerCase().includes(q)
    );
  }, [workspace?.scriptLab, hookFilter]);

  const filteredComments = useMemo(() => {
    const list = workspace?.comments?.comments ?? [];
    if (commentCategoryFilter === 'all') return list;
    return list.filter((c) => c.category === commentCategoryFilter);
  }, [workspace?.comments, commentCategoryFilter]);

  const TABS: Array<{
    id: GrowthTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'retention', label: 'Retention Analyzer', icon: Activity },
    { id: 'outliers', label: 'Niche Outliers', icon: Flame },
    { id: 'script-lab', label: '21-Hook Script Lab', icon: Sparkles },
    { id: 'comments', label: 'Comment Intel', icon: MessageSquare },
    { id: 'planner-audit', label: 'Planner & Channel Audit', icon: Calendar },
  ];

  return (
    <div className="mx-auto max-w-7xl px-6 py-6 space-y-6">
      {/* Header & Segmented Workflow Switcher */}
      <div className="flex flex-col gap-4 border-b border-slate-800 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-50 tracking-tight">
            YouTube Growth & Strategy Hub
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Retention diagnostics, channel-relative outlier research, 21-formula script scoring, comment triage, and focused channel audits.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-800 bg-[#0F172A] p-1">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {loadingWorkspace ? (
        <div className="space-y-4">
          <div className="h-24 animate-pulse rounded-lg border border-slate-800 bg-[#111827]" />
          <div className="h-64 animate-pulse rounded-lg border border-slate-800 bg-[#111827]" />
        </div>
      ) : (
        <>
          {/* ================================================================
              TAB 1: yt-retention / retention.py -> Audience Retention Analyzer
             ================================================================ */}
          {activeTab === 'retention' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <form
                onSubmit={handleAnalyzeRetention}
                className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      YouTube Studio Retention CSV
                    </h3>
                    <p className="text-xs text-slate-400">
                      Upload or paste a retention export to detect 30s leaks and sharp drop-off cliffs.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRetentionCsv(SAMPLE_RETENTION_CSV);
                      setRetentionLabel('Sample 8-Min Retention Export');
                      setRetentionDurationSec('480');
                    }}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                  >
                    Load Sample CSV
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Source label</span>
                    <input
                      type="text"
                      value={retentionLabel}
                      onChange={(e) => setRetentionLabel(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Video duration (sec)</span>
                    <input
                      type="number"
                      min={10}
                      max={14400}
                      value={retentionDurationSec}
                      onChange={(e) => setRetentionDurationSec(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">
                    Format: <span className="font-mono">Position %, Retention %</span> or{' '}
                    <span className="font-mono">MM:SS, Retention %</span>
                  </span>
                  <input
                    ref={csvFileRef}
                    type="file"
                    accept=".csv,.tsv,.txt"
                    className="hidden"
                    onChange={handleCsvFileUpload}
                  />
                  <button
                    type="button"
                    onClick={() => csvFileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload CSV
                  </button>
                </div>

                <textarea
                  rows={9}
                  value={retentionCsv}
                  onChange={(e) => setRetentionCsv(e.target.value)}
                  placeholder={`Video position (%),Absolute audience retention (%)\n0,100\n10,74\n30,48\n...`}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                />

                <button
                  type="submit"
                  disabled={retentionBusy || !retentionCsv.trim()}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {retentionBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="h-4 w-4" />
                  )}
                  <span>Analyze Retention Curve</span>
                </button>
              </form>

              <div className="lg:col-span-7 space-y-4">
                {workspace?.retention ? (
                  <div className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
                      <div>
                        <p className="text-xs font-medium text-slate-400">
                          {workspace.retention.sourceLabel}
                        </p>
                        <p className="mt-0.5 text-sm text-slate-200">
                          {workspace.retention.summary}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onLaunchShortBrief(
                            `Retention-Optimized Cut (${workspace.retention!.sourceLabel})`,
                            workspace.retention!.recommendedShortBrief
                          )
                        }
                        className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap"
                      >
                        <span>Use Editing Brief in New Short</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Metric Strip */}
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 border-b border-slate-800 pb-4">
                      <div>
                        <p className="text-xs text-slate-400">Avg Retention</p>
                        <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-100">
                          {workspace.retention.avgRetentionPct}%
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">Intro Hold</p>
                        <p
                          className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                            workspace.retention.hook30sRetentionPct >= 68
                              ? 'text-emerald-400'
                              : workspace.retention.hook30sRetentionPct >= 55
                              ? 'text-amber-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {workspace.retention.hook30sRetentionPct}%
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">Opening Leak</p>
                        <p
                          className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                            workspace.retention.openingLeakSeverity === 'low'
                              ? 'text-emerald-400'
                              : workspace.retention.openingLeakSeverity === 'moderate'
                              ? 'text-amber-400'
                              : 'text-rose-400'
                          }`}
                        >
                          -{workspace.retention.openingLeakPct}%
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-400">Decay Slope</p>
                        <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-100">
                          {workspace.retention.declineSlopePerMin}%/m
                        </p>
                      </div>
                    </div>

                    <RetentionCurveSvg points={workspace.retention.points} />

                    {/* Editing Directives */}
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Actionable Editing Directives
                      </h4>
                      <ul className="space-y-1.5 text-sm text-slate-200">
                        {workspace.retention.editingDirectives.map((dir, i) => (
                          <li
                            key={i}
                            className="rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs leading-relaxed"
                          >
                            {dir}
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* Drop-Off Cliff Table */}
                    {workspace.retention.dropOffs.length > 0 && (
                      <div className="overflow-x-auto">
                        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Sharp Drop-Off Cliffs (&ge;4% drop)
                        </h4>
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-800 text-slate-400">
                            <tr>
                              <th className="py-2 pr-3 font-medium">Window</th>
                              <th className="py-2 pr-3 font-medium text-right">Drop</th>
                              <th className="py-2 pr-3 font-medium">Diagnosis &amp; Fix</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/80">
                            {workspace.retention.dropOffs.map((d, idx) => (
                              <tr key={idx} className="hover:bg-slate-900/40">
                                <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                                  {Math.floor(d.startSec / 60)}:
                                  {String(Math.round(d.startSec % 60)).padStart(2, '0')} &rarr;{' '}
                                  {Math.floor(d.endSec / 60)}:
                                  {String(Math.round(d.endSec % 60)).padStart(2, '0')}
                                </td>
                                <td
                                  className={`py-2.5 pr-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                                    d.severity === 'high' ? 'text-rose-400' : 'text-amber-400'
                                  }`}
                                >
                                  -{d.dropPct}%
                                </td>
                                <td className="py-2.5 text-slate-300">
                                  <span className="font-medium text-slate-100">{d.diagnosis}</span>{' '}
                                  <span className="text-slate-400">{d.editingFix}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex min-h-[340px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#111827] p-8 text-center">
                    <Activity className="h-8 w-8 text-slate-500" />
                    <h3 className="mt-3 text-sm font-medium text-slate-200">
                      No Retention Curve Analyzed Yet
                    </h3>
                    <p className="mt-1 max-w-md text-xs text-slate-400">
                      Paste or upload a YouTube Studio retention CSV on the left to pinpoint intro leaks, sharp cliffs, and replay spikes — then turn those fixes directly into your next Short brief.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setRetentionCsv(SAMPLE_RETENTION_CSV);
                        setRetentionLabel('Sample 8-Min Retention Export');
                      }}
                      className="mt-4 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                    >
                      Load Sample Retention CSV
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================================================================
              TAB 2: yt-viral + swipe.py -> Niche Research & Outlier Ranker
             ================================================================ */}
          {activeTab === 'outliers' && (
            <div className="space-y-6">
              <form
                onSubmit={handleRunNicheResearch}
                className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Channel-Relative Outlier Scanner
                    </h3>
                    <p className="text-xs text-slate-400">
                      Fetches public YouTube channel RSS feeds and/or parses pasted listings, ranking videos by views relative to each creator&apos;s own median (1.5x+ = outlier).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNicheRawInput(SAMPLE_NICHE_LISTINGS)}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800"
                  >
                    Load Sample Listings
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <label className="lg:col-span-5 block space-y-1">
                    <span className="text-xs text-slate-400">
                      Public YouTube Channel URL or @Handle (optional)
                    </span>
                    <input
                      type="text"
                      value={channelUrlInput}
                      onChange={(e) => setChannelUrlInput(e.target.value)}
                      placeholder="https://www.youtube.com/@mkbhd or UC..."
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                    />
                  </label>

                  <div className="lg:col-span-7 flex flex-col justify-end gap-2 sm:flex-row sm:items-center">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={nicheUseAi}
                        onChange={(e) => setNicheUseAi(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-900 text-blue-600"
                      />
                      <span>Synthesize winning format patterns with Gemini</span>
                    </label>
                    <button
                      type="submit"
                      disabled={nicheBusy || (!channelUrlInput.trim() && !nicheRawInput.trim())}
                      className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
                    >
                      {nicheBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Search className="h-4 w-4" />
                      )}
                      <span>Rank Niche Outliers</span>
                    </button>
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-400">
                    Paste Video Listings (CSV / TSV / Pipe:{' '}
                    <span className="font-mono">Title | Channel | Views | Channel Median | URL</span>)
                  </span>
                  <textarea
                    rows={4}
                    value={nicheRawInput}
                    onChange={(e) => setNicheRawInput(e.target.value)}
                    placeholder="Why 90% of Shorts Die at 0:04 | CreatorLab | 42000 | 6500 | https://youtube.com/watch?v=..."
                    className="w-full rounded-md border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </form>

              {workspace?.nicheResearch ? (
                <div className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                    <div className="flex flex-wrap items-center gap-6 text-xs text-slate-400">
                      <span>
                        Videos Scanned:{' '}
                        <strong className="font-mono tabular-nums text-slate-100">
                          {workspace.nicheResearch.itemCount}
                        </strong>
                      </span>
                      <span>
                        1.5x+ Outliers:{' '}
                        <strong className="font-mono tabular-nums text-emerald-400">
                          {workspace.nicheResearch.outlierCount}
                        </strong>
                      </span>
                      <span>
                        Baseline Median:{' '}
                        <strong className="font-mono tabular-nums text-slate-100">
                          {workspace.nicheResearch.channelMedianBaseline.toLocaleString()}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <ul className="space-y-1.5 text-xs text-slate-300">
                    {workspace.nicheResearch.winningPatterns.map((p, i) => (
                      <li key={i} className="text-slate-300">
                        &bull; {p}
                      </li>
                    ))}
                  </ul>

                  {workspace.nicheResearch.aiSynthesis && (
                    <div className="rounded-md border border-slate-800 bg-slate-900/70 p-3 text-xs leading-relaxed text-slate-200">
                      <span className="font-semibold text-blue-400">Pattern Synthesis: </span>
                      {workspace.nicheResearch.aiSynthesis}
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-slate-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Multiplier</th>
                          <th className="py-2 pr-3 font-medium">Title &amp; Hook Formula</th>
                          <th className="py-2 pr-3 font-medium">Channel</th>
                          <th className="py-2 pr-3 font-medium text-right">Views</th>
                          <th className="py-2 pr-3 font-medium text-right">Median</th>
                          <th className="py-2 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {workspace.nicheResearch.items.map((item) => (
                          <tr key={item.id} className="hover:bg-slate-900/40">
                            <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  item.outlierMultiplier >= 2
                                    ? 'text-emerald-400'
                                    : item.outlierMultiplier >= 1.5
                                    ? 'text-amber-400'
                                    : 'text-slate-400'
                                }`}
                              >
                                {item.outlierMultiplier.toFixed(2)}x
                              </span>
                            </td>
                            <td className="py-2.5 pr-3">
                              <p className="font-medium text-slate-100">{item.title}</p>
                              <p className="mt-0.5 text-slate-400">
                                {item.hookFormula} &middot;{' '}
                                <span className="font-mono tabular-nums">
                                  Hook {item.hookScore}/100
                                </span>
                              </p>
                            </td>
                            <td className="py-2.5 pr-3 text-slate-300 whitespace-nowrap">
                              {item.channel}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                              {item.views.toLocaleString()}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                              {item.channelMedianViews.toLocaleString()}
                            </td>
                            <td className="py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setScriptTopic(item.title);
                                    setScriptAngle(item.angleTakeaway);
                                    setActiveTab('script-lab');
                                  }}
                                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800"
                                >
                                  Script Lab
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onLaunchLongForm(
                                      item.title,
                                      `Adapt this ${item.outlierMultiplier}x niche outlier topic into an original high-retention video:\nTitle angle: ${item.title}\nHook formula: ${item.hookFormula}\nStrategic takeaway: ${item.angleTakeaway}`,
                                      10
                                    )
                                  }
                                  className="rounded bg-blue-600/20 px-2 py-1 text-xs font-medium text-blue-300 hover:bg-blue-600/30"
                                >
                                  Long-Form
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="flex min-h-[240px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#111827] p-8 text-center">
                  <TrendingUp className="h-8 w-8 text-slate-500" />
                  <h3 className="mt-3 text-sm font-medium text-slate-200">
                    No Niche Outliers Ranked Yet
                  </h3>
                  <p className="mt-1 max-w-md text-xs text-slate-400">
                    Enter a public YouTube channel URL/@handle or load sample niche listings above to see why smaller-channel breakouts beat raw view counts.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ================================================================
              TAB 3: yt-script -> 21-Formula Hook & Structured Script Lab
             ================================================================ */}
          {activeTab === 'script-lab' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <form
                onSubmit={handleRunScriptLab}
                className="lg:col-span-4 rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4 h-fit"
              >
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    21-Formula Script &amp; Hook Lab
                  </h3>
                  <p className="text-xs text-slate-400">
                    Scores 21 proven YouTube opening hook formulas for your topic and builds a 5-beat production script.
                  </p>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-400">Video Topic or Premise</span>
                  <textarea
                    rows={3}
                    value={scriptTopic}
                    onChange={(e) => setScriptTopic(e.target.value)}
                    placeholder="e.g., How cutting 0.4s dead air doubled my Shorts watch time"
                    className="w-full rounded-md border border-slate-700 bg-slate-900 p-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Format</span>
                    <select
                      value={scriptFormat}
                      onChange={(e) => {
                        const fmt = e.target.value === 'long-form' ? 'long-form' : 'shorts';
                        setScriptFormat(fmt);
                        setScriptDurationSec(fmt === 'shorts' ? '45' : '480');
                      }}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      <option value="shorts">Vertical Short</option>
                      <option value="long-form">Long-Form Video</option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Target duration (sec)</span>
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={scriptDurationSec}
                      onChange={(e) => setScriptDurationSec(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-400">Optional Outlier / Angle Context</span>
                  <input
                    type="text"
                    value={scriptAngle}
                    onChange={(e) => setScriptAngle(e.target.value)}
                    placeholder="Optional angle from Niche Outliers or Comments"
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={scriptUseAi}
                    onChange={(e) => setScriptUseAi(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-blue-600"
                  />
                  <span>Polish top hooks &amp; beat lines with Gemini AI</span>
                </label>

                <button
                  type="submit"
                  disabled={scriptBusy || scriptTopic.trim().length < 4}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {scriptBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  <span>Generate 21 Hooks &amp; Beat Sheet</span>
                </button>
              </form>

              <div className="lg:col-span-8 space-y-5">
                {workspace?.scriptLab ? (
                  <>
                    {/* Top Packaging & Beat Sheet */}
                    <div className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                        <div>
                          <p className="text-xs text-slate-400">
                            Recommended Title &middot;{' '}
                            {workspace.scriptLab.format === 'shorts' ? 'Vertical Short' : 'Long-Form'}{' '}
                            &middot;{' '}
                            <span className="font-mono tabular-nums">
                              {workspace.scriptLab.targetDurationSec}s
                            </span>
                          </p>
                          <h3 className="mt-1 text-base font-semibold text-slate-50">
                            {workspace.scriptLab.recommendedTitle}
                          </h3>
                          <p className="mt-1 text-xs text-emerald-400">
                            Top Hook ({workspace.scriptLab.topHook.formulaName} &middot;{' '}
                            <span className="font-mono">
                              {workspace.scriptLab.topHook.score}/100 {workspace.scriptLab.topHook.grade}
                            </span>
                            ): &ldquo;{workspace.scriptLab.topHook.hookText}&rdquo;
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy('full-script', workspace.scriptLab!.fullScriptText)
                            }
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                          >
                            {copiedKey === 'full-script' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Copy Script</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onLaunchLongForm(
                                workspace.scriptLab!.recommendedTitle,
                                workspace.scriptLab!.longFormPromptSeed,
                                Math.max(
                                  2,
                                  Math.round(workspace.scriptLab!.targetDurationSec / 60) || 5
                                )
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                          >
                            <span>Open in Long-Form Studio</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Production Beats */}
                      <div className="divide-y divide-slate-800">
                        {workspace.scriptLab.beats.map((b) => (
                          <div key={b.beatIndex} className="py-3 first:pt-0 last:pb-0 space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold uppercase tracking-wider text-blue-400">
                                {b.beatIndex}. {b.section}
                              </span>
                              <span className="font-mono tabular-nums text-slate-400">
                                {b.timeWindow}
                              </span>
                            </div>
                            <p className="text-sm text-slate-100">{b.spokenLine}</p>
                            <p className="text-xs text-slate-400">
                              Visual: {b.visualCue} &middot; Edit: {b.editingNote}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* All 21 Hook Formulas Scored Matrix */}
                    <div className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <h4 className="text-sm font-semibold text-slate-100">
                          All 21 Scored Opening Hooks
                        </h4>
                        <input
                          type="search"
                          value={hookFilter}
                          onChange={(e) => setHookFilter(e.target.value)}
                          placeholder="Filter formulas or wording..."
                          className="w-60 rounded-md border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                        />
                      </div>

                      <div className="max-h-96 overflow-y-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="sticky top-0 border-b border-slate-800 bg-[#111827] text-slate-400">
                            <tr>
                              <th className="py-2 pr-3 font-medium">Score</th>
                              <th className="py-2 pr-3 font-medium">Formula</th>
                              <th className="py-2 pr-3 font-medium">Generated Hook Line</th>
                              <th className="py-2 text-right font-medium">Copy</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/80">
                            {filteredHookVariants.map((hv) => (
                              <tr key={hv.formulaId} className="hover:bg-slate-900/40">
                                <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">
                                  <span
                                    className={`font-semibold ${
                                      hv.grade === 'S'
                                        ? 'text-emerald-400'
                                        : hv.grade === 'A'
                                        ? 'text-blue-400'
                                        : hv.grade === 'B'
                                        ? 'text-amber-400'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {hv.score} ({hv.grade})
                                  </span>
                                </td>
                                <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">
                                  {hv.formulaName}
                                </td>
                                <td className="py-2 pr-3 text-slate-100">{hv.hookText}</td>
                                <td className="py-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => void handleCopy(hv.formulaId, hv.hookText)}
                                    className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                                  >
                                    {copiedKey === hv.formulaId ? 'Copied' : 'Copy'}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="flex min-h-[340px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#111827] p-8 text-center">
                    <Sparkles className="h-8 w-8 text-slate-500" />
                    <h3 className="mt-3 text-sm font-medium text-slate-200">
                      Generate 21 Scored Hooks &amp; Beat Sheet
                    </h3>
                    <p className="mt-1 max-w-md text-xs text-slate-400">
                      Enter a video idea on the left (or click &ldquo;Script Lab&rdquo; from any Niche Outlier) to rank 21 hook formulas and build a production script ready for Long-Form Studio.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================================================================
              TAB 4: yt-comment -> 4-Bucket Comment Intelligence & Reply Drafter
             ================================================================ */}
          {activeTab === 'comments' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <form
                onSubmit={handleAnalyzeComments}
                className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4 h-fit"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Comment Triage &amp; Reply Engine
                    </h3>
                    <p className="text-xs text-slate-400">
                      Groups pasted comments into Questions, Requests, Objections, and Praise with creator-voice replies.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCommentsRaw(SAMPLE_COMMENTS)}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                  >
                    Load Sample
                  </button>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-400">Creator Voice / Reply Tone</span>
                  <input
                    type="text"
                    value={creatorVoice}
                    onChange={(e) => setCreatorVoice(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-400">
                    Paste Comments (one per line, optionally <span className="font-mono">@Author: comment</span>)
                  </span>
                  <textarea
                    rows={9}
                    value={commentsRaw}
                    onChange={(e) => setCommentsRaw(e.target.value)}
                    placeholder="@Viewer: Can you make a video on..."
                    className="w-full rounded-md border border-slate-700 bg-slate-950 p-3 text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={commentsUseAi}
                    onChange={(e) => setCommentsUseAi(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-blue-600"
                  />
                  <span>Draft tailored creator replies with Gemini AI</span>
                </label>

                <button
                  type="submit"
                  disabled={commentsBusy || !commentsRaw.trim()}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {commentsBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <MessageSquare className="h-4 w-4" />
                  )}
                  <span>Analyze Comments &amp; Draft Replies</span>
                </button>
              </form>

              <div className="lg:col-span-7 space-y-4">
                {workspace?.comments ? (
                  <div className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
                    {/* 4-Bucket Summary Filter Strip */}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 border-b border-slate-800 pb-4">
                      <button
                        type="button"
                        onClick={() => setCommentCategoryFilter('all')}
                        className={`rounded-md border px-3 py-2 text-left transition-colors ${
                          commentCategoryFilter === 'all'
                            ? 'border-blue-500 bg-blue-600/10'
                            : 'border-slate-800 bg-slate-900/50 hover:bg-slate-900'
                        }`}
                      >
                        <p className="text-xs text-slate-400">All</p>
                        <p className="font-mono text-lg font-semibold tabular-nums text-slate-100">
                          {workspace.comments.totalCount}
                        </p>
                      </button>
                      {(
                        [
                          { id: 'request', label: 'Video Requests' },
                          { id: 'question', label: 'Questions' },
                          { id: 'objection', label: 'Objections' },
                          { id: 'praise', label: 'Praise' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCommentCategoryFilter(cat.id)}
                          className={`rounded-md border px-3 py-2 text-left transition-colors ${
                            commentCategoryFilter === cat.id
                              ? 'border-blue-500 bg-blue-600/10'
                              : 'border-slate-800 bg-slate-900/50 hover:bg-slate-900'
                          }`}
                        >
                          <p className="text-xs text-slate-400">{cat.label}</p>
                          <p className="font-mono text-lg font-semibold tabular-nums text-slate-100">
                            {workspace.comments!.counts[cat.id]}
                          </p>
                        </button>
                      ))}
                    </div>

                    {workspace.comments.topVideoRequests.length > 0 && (
                      <div className="rounded-md border border-slate-800 bg-slate-900/60 p-3 space-y-2">
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Top Audience Video Requests
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {workspace.comments.topVideoRequests.map((reqTopic, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setScriptTopic(reqTopic);
                                setScriptAngle('Requested directly in YouTube comments');
                                setActiveTab('script-lab');
                              }}
                              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-blue-300 hover:bg-slate-800"
                            >
                              <span>{reqTopic}</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {workspace.comments.futureVideoIdeas &&
                      workspace.comments.futureVideoIdeas.length > 0 && (
                        <div className="rounded-md border border-blue-500/30 bg-blue-500/5 p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                              Future Video Ideas from Recurring Questions
                            </p>
                            <span className="text-[11px] text-slate-400">
                              {workspace.comments.futureVideoIdeas.length} ready concepts
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {workspace.comments.futureVideoIdeas.map((idea, idx) => (
                              <div
                                key={idx}
                                className="flex flex-col justify-between gap-2 rounded-md border border-slate-800 bg-slate-950/70 p-3"
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                                      {idea.format === 'long-form' ? 'Long-Form' : 'Short'}
                                    </span>
                                  </div>
                                  <p className="text-xs font-semibold text-slate-100">
                                    {idea.title}
                                  </p>
                                  <p className="text-[11px] text-slate-400">
                                    From: &ldquo;{idea.sourceQuestion}&rdquo;
                                  </p>
                                  <p className="text-[11px] text-slate-300">{idea.hookAngle}</p>
                                </div>
                                <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (idea.format === 'long-form') {
                                        onLaunchLongForm(
                                          idea.title,
                                          `${idea.title}\n\nAudience question: ${idea.sourceQuestion}\nOpening angle: ${idea.hookAngle}\n${idea.rationale}`,
                                          10
                                        );
                                      } else {
                                        onLaunchShortBrief(
                                          idea.title,
                                          `Create a high-retention Short answering this viewer question: "${idea.sourceQuestion}".\nHook angle: ${idea.hookAngle}\nKeep commentary grounded and invite a specific follow-up opinion.`
                                        );
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20"
                                  >
                                    <span>
                                      {idea.format === 'long-form'
                                        ? 'Open in Long-Form'
                                        : 'Create Short Brief'}
                                    </span>
                                    <ArrowRight className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    <div className="divide-y divide-slate-800">
                      {filteredComments.map((cmt) => (
                        <div key={cmt.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-300">
                              {cmt.author || 'Viewer'}{' '}
                              <span className="text-slate-500">
                                &middot; {cmt.category.toUpperCase()} &middot; {cmt.sentiment}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopy(cmt.id, cmt.suggestedReply)}
                              className="rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800"
                            >
                              {copiedKey === cmt.id ? 'Copied Reply' : 'Copy Reply'}
                            </button>
                          </div>
                          <p className="text-sm text-slate-100">{cmt.text}</p>
                          <p className="rounded bg-slate-900/80 px-2.5 py-1.5 text-xs text-slate-300">
                            <span className="font-medium text-blue-400">Draft Reply: </span>
                            {cmt.suggestedReply}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-[340px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#111827] p-8 text-center">
                    <MessageSquare className="h-8 w-8 text-slate-500" />
                    <h3 className="mt-3 text-sm font-medium text-slate-200">
                      No Comments Triaged Yet
                    </h3>
                    <p className="mt-1 max-w-md text-xs text-slate-400">
                      Paste viewer comments on the left to extract recurring video requests, surface viewer objections, and draft replies in your voice.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================================================================
              TAB 5: yt-plan + yt-audit -> Planner & Focused Channel Audit
             ================================================================ */}
          {activeTab === 'planner-audit' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left: Capacity Publishing Planner (yt-plan) */}
              <div className="lg:col-span-6 rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
                <div className="border-b border-slate-800 pb-3">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Capacity-Aware Publishing Planner (yt-plan)
                  </h3>
                  <p className="text-xs text-slate-400">
                    Allocates ready workspace highlights, niche outliers, and comment requests across your weekly hours.
                  </p>
                </div>

                <form onSubmit={handleGeneratePlan} className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Hours / week</span>
                    <input
                      type="number"
                      min={1}
                      max={80}
                      value={hoursPerWeek}
                      onChange={(e) => setHoursPerWeek(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Shorts / week</span>
                    <input
                      type="number"
                      min={0}
                      max={14}
                      value={shortsPerWeek}
                      onChange={(e) => setShortsPerWeek(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Long / month</span>
                    <input
                      type="number"
                      min={0}
                      max={12}
                      value={longFormPerMonth}
                      onChange={(e) => setLongFormPerMonth(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100"
                    />
                  </label>
                  <div className="col-span-3">
                    <button
                      type="submit"
                      disabled={planBusy}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {planBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Calendar className="h-4 w-4" />
                      )}
                      <span>Build Weekly Publishing Plan</span>
                    </button>
                  </div>
                </form>

                {workspace?.publishingPlan ? (
                  <div className="space-y-3 pt-2">
                    <div className="rounded-md border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-200">
                      <span
                        className={`font-semibold uppercase mr-2 ${
                          workspace.publishingPlan.capacityStatus === 'stretched'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {workspace.publishingPlan.capacityStatus}
                      </span>
                      {workspace.publishingPlan.weeklyMixSummary}
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-800 text-slate-400">
                          <tr>
                            <th className="py-2 pr-3 font-medium">Day</th>
                            <th className="py-2 pr-3 font-medium">Deliverable</th>
                            <th className="py-2 pr-3 font-medium text-right">Est.</th>
                            <th className="py-2 text-right font-medium">Open</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          {workspace.publishingPlan.slots.map((slot, idx) => (
                            <tr key={idx} className="hover:bg-slate-900/40">
                              <td className="py-2.5 pr-3 font-medium text-slate-300 whitespace-nowrap">
                                {slot.day}
                                <span className="block text-[11px] uppercase text-slate-500">
                                  {slot.format}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3">
                                <p className="font-medium text-slate-100">{slot.title}</p>
                                <p className="text-slate-400">{slot.sourceContext}</p>
                              </td>
                              <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                                {slot.estHours}h
                              </td>
                              <td className="py-2.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => onNavigate(slot.actionPage)}
                                  className="rounded border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-800"
                                >
                                  Studio
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <p className="py-6 text-center text-xs text-slate-400">
                    Click &ldquo;Build Weekly Publishing Plan&rdquo; to schedule your Shorts &amp; Long-Form cadence using ready workspace highlights.
                  </p>
                )}
              </div>

              {/* Right: Focused Single-Bottleneck Channel Audit (yt-audit) */}
              <div className="lg:col-span-6 rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Single-Bottleneck Channel Audit (yt-audit)
                    </h3>
                    <p className="text-xs text-slate-400">
                      Diagnoses the ONE highest-leverage bottleneck instead of overwhelming checklists.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAuditVideosText(SAMPLE_AUDIT_VIDEOS)}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                  >
                    Load Sample Metrics
                  </button>
                </div>

                <form onSubmit={handleRunChannelAudit} className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">Channel Name</span>
                    <input
                      type="text"
                      value={auditChannelName}
                      onChange={(e) => setAuditChannelName(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-400">
                      Recent Videos (<span className="font-mono">Title | Views | CTR% | Retention% | Format</span>)
                    </span>
                    <textarea
                      rows={5}
                      value={auditVideosText}
                      onChange={(e) => setAuditVideosText(e.target.value)}
                      placeholder="Video Title | 12500 | 5.2 | 61 | shorts"
                      className="w-full rounded-md border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={auditUseAi}
                      onChange={(e) => setAuditUseAi(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-blue-600"
                    />
                    <span>Synthesize targeted 3-step fix with Gemini AI</span>
                  </label>
                  <button
                    type="submit"
                    disabled={auditBusy}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {auditBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Target className="h-4 w-4" />
                    )}
                    <span>Run Focused Channel Audit</span>
                  </button>
                </form>

                {workspace?.channelAudit ? (
                  <div className="space-y-3 border-t border-slate-800 pt-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs text-slate-400">Primary #1 Bottleneck</p>
                        <p className="text-base font-semibold text-rose-400">
                          {workspace.channelAudit.primaryBottleneck}
                        </p>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-slate-300">
                        Priority {workspace.channelAudit.bottleneckScore}/100 ({workspace.channelAudit.severity})
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-3 border-y border-slate-800 py-3 text-xs">
                      <div>
                        <span className="text-slate-400">Median Views</span>
                        <p className="font-mono font-semibold tabular-nums text-slate-100">
                          {workspace.channelAudit.metricSummary.medianViews.toLocaleString()}
                        </p>
                      </div>
                      <div>
                        <span className="text-slate-400">Avg CTR</span>
                        <p className="font-mono font-semibold tabular-nums text-slate-100">
                          {workspace.channelAudit.metricSummary.avgCtrPct !== null
                            ? `${workspace.channelAudit.metricSummary.avgCtrPct}%`
                            : 'N/A'}
                        </p>
                      </div>
                      <div>
                        <span className="text-slate-400">Avg Retention</span>
                        <p className="font-mono font-semibold tabular-nums text-slate-100">
                          {workspace.channelAudit.metricSummary.avgRetentionPct !== null
                            ? `${workspace.channelAudit.metricSummary.avgRetentionPct}%`
                            : 'N/A'}
                        </p>
                      </div>
                    </div>

                    <p className="text-xs leading-relaxed text-slate-200">
                      {workspace.channelAudit.diagnosis}
                    </p>

                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        3 Prioritized Actions
                      </p>
                      <ol className="space-y-1.5 text-xs text-slate-200">
                        {workspace.channelAudit.prioritizedActions.map((act, idx) => (
                          <li
                            key={idx}
                            className="rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2"
                          >
                            <span className="font-mono text-blue-400 mr-1.5">{idx + 1}.</span>
                            {act}
                          </li>
                        ))}
                      </ol>
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-md border border-slate-800 bg-slate-900/60 p-3 text-xs">
                      <span className="text-slate-300">
                        <strong className="text-slate-100">Next Upload Directive: </strong>
                        {workspace.channelAudit.nextClipDirective}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onLaunchShortBrief(
                            `${workspace.channelAudit!.channelName} Fix`,
                            workspace.channelAudit!.nextClipDirective
                          )
                        }
                        className="shrink-0 rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500"
                      >
                        Apply Brief
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-center py-6 text-xs text-slate-400">
                    <BarChart3 className="h-4 w-4 mr-2 text-slate-500" />
                    <span>Run an audit to isolate the #1 highest-leverage fix.</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
