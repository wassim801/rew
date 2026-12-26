import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Wand2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  RETENTION_STRATEGIES,
  type LongFormProject,
  type LongFormProjectDetail,
  type LongFormScene,
  type RetentionAnalyticsEntry,
  type RetentionLearningReport,
  type RetentionStrategyId,
} from '../types/longForm';

interface RetentionEnginePanelProps {
  project: LongFormProject;
  scenes: LongFormScene[];
  onProjectDetailUpdated: (detail: LongFormProjectDetail) => void;
  onProjectUpdated: (project: LongFormProject) => void;
  onError: (msg: string | null) => void;
}

function gradeBadge(score: number): string {
  if (score >= 84) return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
  if (score >= 72) return 'border-sky-500/40 bg-sky-500/10 text-sky-300';
  if (score >= 58) return 'border-amber-500/40 bg-amber-500/10 text-amber-300';
  return 'border-rose-500/40 bg-rose-500/10 text-rose-300';
}

export function RetentionEnginePanel({
  project,
  scenes,
  onProjectDetailUpdated,
  onProjectUpdated,
  onError,
}: RetentionEnginePanelProps) {
  const [selectedStrategy, setSelectedStrategy] = useState<RetentionStrategyId>(
    project.retentionStrategy ?? 'auto'
  );
  const [planBusy, setPlanBusy] = useState(false);
  const [scoreBusy, setScoreBusy] = useState(false);
  const [optimizingSceneId, setOptimizingSceneId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const [learnings, setLearnings] = useState<RetentionLearningReport | null>(null);
  const [showLogForm, setShowLogForm] = useState(false);
  const [savingLog, setSavingLog] = useState(false);

  // Analytics entry form
  const [logTitle, setLogTitle] = useState(project.title);
  const [logFormat, setLogFormat] = useState<RetentionAnalyticsEntry['format']>('long-form');
  const [logDurationSec, setLogDurationSec] = useState(
    Math.max(60, Math.round(project.actualDurationSec || project.targetDurationMinutes * 60))
  );
  const [logAvdSec, setLogAvdSec] = useState(180);
  const [logApvPct, setLogApvPct] = useState(48);
  const [logIntroDropPct, setLogIntroDropPct] = useState(28);
  const [logShares, setLogShares] = useState(0);
  const [logComments, setLogComments] = useState(0);
  const [logRewatch, setLogRewatch] = useState('');
  const [logExpDip, setLogExpDip] = useState('');

  useEffect(() => {
    setSelectedStrategy(project.retentionStrategy ?? 'auto');
    setLogTitle(project.title);
    setLogDurationSec(
      Math.max(60, Math.round(project.actualDurationSec || project.targetDurationMinutes * 60))
    );
  }, [project.id, project.retentionStrategy, project.title, project.actualDurationSec, project.targetDurationMinutes]);

  const fetchLearnings = useCallback(async () => {
    try {
      const res = await fetch('/api/long-form/retention-learnings');
      if (!res.ok) return;
      const data = (await res.json()) as { report: RetentionLearningReport };
      setLearnings(data.report);
    } catch {
      // Ignore background fetch failures
    }
  }, []);

  useEffect(() => {
    void fetchLearnings();
  }, [fetchLearnings]);

  const handleGeneratePlan = async () => {
    setPlanBusy(true);
    setPanelError(null);
    try {
      const res = await fetch(
        `/api/long-form/projects/${encodeURIComponent(project.id)}/retention-plan`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retentionStrategy: selectedStrategy, useAi: true }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        project?: LongFormProject;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to build retention plan.');
      if (data.project) onProjectUpdated(data.project);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build retention plan.';
      setPanelError(msg);
      onError(msg);
    } finally {
      setPlanBusy(false);
    }
  };

  const handleScoreScenes = async () => {
    setScoreBusy(true);
    setPanelError(null);
    try {
      const res = await fetch(
        `/api/long-form/projects/${encodeURIComponent(project.id)}/retention-score`,
        { method: 'POST' }
      );
      const data = (await res.json().catch(() => ({}))) as LongFormProjectDetail & {
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to score scenes.');
      onProjectDetailUpdated(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to score scenes.';
      setPanelError(msg);
    } finally {
      setScoreBusy(false);
    }
  };

  const handleOptimizeScene = async (sceneId: string) => {
    setOptimizingSceneId(sceneId);
    setPanelError(null);
    try {
      const res = await fetch(
        `/api/long-form/scenes/${encodeURIComponent(sceneId)}/optimize-retention`,
        { method: 'POST' }
      );
      const data = (await res.json().catch(() => ({}))) as LongFormProjectDetail & {
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to optimize scene.');
      onProjectDetailUpdated(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to optimize scene.';
      setPanelError(msg);
    } finally {
      setOptimizingSceneId(null);
    }
  };

  const handleLogAnalytics = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingLog(true);
    setPanelError(null);
    try {
      const res = await fetch('/api/long-form/retention-learnings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoTitle: logTitle,
          projectId: project.id,
          format: logFormat,
          strategyId: selectedStrategy === 'auto' ? project.retentionPlan?.strategyId ?? 'documentary' : selectedStrategy,
          durationSec: logDurationSec,
          avgViewDurationSec: logAvdSec,
          avgPercentageViewed: logApvPct,
          firstSecondsDropOffPct: logIntroDropPct,
          shares: logShares,
          comments: logComments,
          rewatchMoment: logRewatch,
          explanationDropNote: logExpDip,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        report?: RetentionLearningReport;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to save analytics.');
      if (data.report) setLearnings(data.report);
      setLogRewatch('');
      setLogExpDip('');
      setShowLogForm(false);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to save analytics.');
    } finally {
      setSavingLog(false);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    const res = await fetch(`/api/long-form/retention-learnings/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = (await res.json()) as { report: RetentionLearningReport };
      setLearnings(data.report);
    }
  };

  const plan = project.retentionPlan;
  const summary = project.retentionSummary;

  return (
    <div className="space-y-5">
      {/* Control Header */}
      <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-400" />
                <span>Audience Retention Engine</span>
              </h3>
              {plan && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  Plan Locked · {plan.strategyLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Retention plans are built <strong>before scripting and rendering</strong> to shape your 0–5s hook, open loops, pacing, visual changes, mini-revelations, and payoff.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedStrategy}
              onChange={(e) => setSelectedStrategy(e.target.value as RetentionStrategyId)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              {RETENTION_STRATEGIES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={planBusy}
              onClick={() => void handleGeneratePlan()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
            >
              {planBusy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Building Plan...</span>
                </>
              ) : plan ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Rebuild Retention Plan</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Generate Retention Plan</span>
                </>
              )}
            </button>
          </div>
        </div>

        {panelError && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
            <span>{panelError}</span>
          </div>
        )}

        {!plan ? (
          <p className="text-xs text-slate-400">
            No retention plan yet. Click &ldquo;Generate Retention Plan&rdquo; (or resume production—the pipeline enforces generating a retention plan before scripting and rendering).
          </p>
        ) : (
          <div className="space-y-4">
            {/* Core Retention Spine */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3.5 space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  Opening Hook (0–5 Seconds)
                </p>
                <p className="text-xs text-slate-100 leading-relaxed">{plan.openingHook0to5s}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3.5 space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                  Core Curiosity Question
                </p>
                <p className="text-xs text-slate-100 leading-relaxed">{plan.coreCuriosityQuestion}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3.5 space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  Climax &amp; Payoff
                </p>
                <p className="text-xs text-slate-100 leading-relaxed">{plan.climaxAndPayoff}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                {plan.editorialGuardrailNote}
              </span>
              {plan.appliedLearnings.length > 0 && (
                <span className="text-sky-300 font-medium">
                  Applied {plan.appliedLearnings.length} real channel learning
                  {plan.appliedLearnings.length === 1 ? '' : 's'}
                </span>
              )}
            </div>

            {/* 7-Phase Retention Timeline */}
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                7-Phase Retention Timeline
              </p>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
                {plan.timelineBeats.map((beat, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100">{beat.phase}</span>
                      <span className="font-mono text-[10px] text-sky-300">
                        {beat.timeRangeLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-snug">{beat.purpose}</p>
                    <p className="text-[10px] text-slate-500">{beat.patternInterruptNote}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Open Loops & Mini-Revelations */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Curiosity Loops (Open → Payoff)
                </p>
                <div className="space-y-2">
                  {plan.openLoops.map((loop) => (
                    <div
                      key={loop.id}
                      className="rounded border border-slate-800 bg-slate-950/70 px-3 py-2 space-y-1"
                    >
                      <p className="font-mono text-[10px] text-amber-300">
                        Open {loop.openedAtLabel} → Resolve {loop.resolvedAtLabel}
                      </p>
                      <p className="text-xs font-medium text-slate-100">{loop.question}</p>
                      <p className="text-[11px] text-slate-400">{loop.payoffSummary}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Mini-Revelations &amp; Pattern Interrupts
                </p>
                <div className="space-y-1.5">
                  {plan.miniRevelations.map((rev, idx) => (
                    <p key={idx} className="text-xs text-slate-300">
                      <span className="font-mono text-[11px] text-emerald-300 mr-2">
                        {rev.timestampLabel}
                      </span>
                      {rev.discovery}
                    </p>
                  ))}
                  {plan.patternInterruptSchedule.length > 0 && (
                    <div className="border-t border-slate-800 pt-2 mt-2 space-y-1">
                      {plan.patternInterruptSchedule.map((pi, idx) => (
                        <p key={idx} className="text-[11px] text-slate-400">
                          <span className="font-mono text-sky-300 mr-1.5">{pi.timestampLabel}</span>
                          <span className="uppercase text-[10px] text-slate-500 mr-1.5">
                            [{pi.shiftType}]
                          </span>
                          {pi.action}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 12 Retention Techniques Checklist */}
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                12 Retention Techniques Applied
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {plan.techniqueChecklist.map((tech) => (
                  <div
                    key={tech.id}
                    className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-[11px] font-semibold text-slate-200">{tech.label}</p>
                      <p className="text-[10px] text-slate-400 leading-snug">{tech.planNote}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Intelligent Pre-Render Scene Retention Scoring */}
      <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-sky-400" />
              <span>Pre-Render Scene Retention Scoring (0–100)</span>
            </h4>
            <p className="text-xs text-slate-400">
              Weighted model: Curiosity 20% · Progression 20% · Emotion 15% · Info 15% · Visual 10% · Pacing 10% · Next Scene 10%.
            </p>
          </div>
          <button
            type="button"
            disabled={scoreBusy || scenes.length === 0}
            onClick={() => void handleScoreScenes()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {scoreBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Re-Score All Scenes</span>
          </button>
        </div>

        {summary && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
              <p className="text-[11px] text-slate-400">Average Score</p>
              <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
                {summary.averageScore}/100
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
              <p className="text-[11px] text-slate-400">Lowest Scene</p>
              <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
                {summary.lowestSceneScore}/100
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
              <p className="text-[11px] text-slate-400">Needs Polish (&lt;72)</p>
              <p className="font-mono text-lg font-semibold text-amber-300 tabular-nums">
                {summary.weakSceneCount}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
              <p className="text-[11px] text-slate-400">Total Scenes</p>
              <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
                {summary.totalScenes}
              </p>
            </div>
          </div>
        )}

        {scenes.length === 0 ? (
          <p className="text-xs text-slate-400">
            Scenes will be scored automatically once scripting and storyboarding finish—before audio synthesis and video rendering.
          </p>
        ) : (
          <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950/40 max-h-[420px] overflow-y-auto">
            {scenes.map((sc, idx) => {
              const rs = sc.retentionScore;
              return (
                <div
                  key={sc.id}
                  className="p-3.5 flex flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-slate-500">
                        Ch{sc.chapterIndex + 1} · S{idx + 1}
                      </span>
                      <span className="font-semibold text-slate-100">
                        {sc.headline || `Scene ${idx + 1}`}
                      </span>
                      {rs && (
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${gradeBadge(
                            rs.overallScore
                          )}`}
                        >
                          {rs.overallScore}/100 ({rs.grade})
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-2">{sc.narrationText}</p>
                    {rs && (
                      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400 tabular-nums">
                        <span>Cur {rs.breakdown.curiosity}</span>
                        <span>Prog {rs.breakdown.narrativeProgression}</span>
                        <span>Emo {rs.breakdown.emotionalImpact}</span>
                        <span>Info {rs.breakdown.informationValue}</span>
                        <span>Vis {rs.breakdown.visualInterest}</span>
                        <span>Pace {rs.breakdown.pacing}</span>
                        <span>Next {rs.breakdown.connectionToNext}</span>
                      </div>
                    )}
                    {rs?.suggestions && rs.suggestions.length > 0 && (
                      <p className="text-[11px] text-amber-300/90">
                        Tip: {rs.suggestions[0]}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={optimizingSceneId === sc.id}
                    onClick={() => void handleOptimizeScene(sc.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 shrink-0"
                  >
                    {optimizingSceneId === sc.id ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Refining...</span>
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-3 w-3" />
                        <span>Optimize Scene (AI)</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Audience Analytics & Learning Loop */}
      <div className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-amber-400" />
              <span>Audience Analytics &amp; Learning Loop</span>
            </h4>
            <p className="text-xs text-slate-400">
              Uses real published metrics (and Growth Hub retention curves) to improve future retention plans—never guessing retention in a vacuum.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowLogForm((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            {showLogForm ? 'Hide Form' : 'Log Published Metrics'}
          </button>
        </div>

        {showLogForm && (
          <form
            onSubmit={handleLogAnalytics}
            className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-4 sm:grid-cols-2 lg:grid-cols-4"
          >
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] text-slate-400">Video Title</span>
              <input
                type="text"
                required
                value={logTitle}
                onChange={(e) => setLogTitle(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Format</span>
              <select
                value={logFormat}
                onChange={(e) => setLogFormat(e.target.value as RetentionAnalyticsEntry['format'])}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="long-form">Long-Form</option>
                <option value="shorts">Shorts</option>
                <option value="gaming">Gaming Story</option>
                <option value="ugc">UGC / Creator</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Duration (sec)</span>
              <input
                type="number"
                min={5}
                value={logDurationSec}
                onChange={(e) => setLogDurationSec(Number(e.target.value))}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Avg View Duration (sec)</span>
              <input
                type="number"
                min={0}
                value={logAvdSec}
                onChange={(e) => setLogAvdSec(Number(e.target.value))}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Avg % Viewed</span>
              <input
                type="number"
                min={0}
                max={100}
                value={logApvPct}
                onChange={(e) => setLogApvPct(Number(e.target.value))}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">First-Seconds Drop %</span>
              <input
                type="number"
                min={0}
                max={100}
                value={logIntroDropPct}
                onChange={(e) => setLogIntroDropPct(Number(e.target.value))}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Shares</span>
                <input
                  type="number"
                  min={0}
                  value={logShares}
                  onChange={(e) => setLogShares(Number(e.target.value))}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Comments</span>
                <input
                  type="number"
                  min={0}
                  value={logComments}
                  onChange={(e) => setLogComments(Number(e.target.value))}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>
            </div>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] text-slate-400">Rewatched Scene / Moment (optional)</span>
              <input
                type="text"
                placeholder="e.g., 04:12 clue comparison chart"
                value={logRewatch}
                onChange={(e) => setLogRewatch(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] text-slate-400">Long Explanation Drop Note (optional)</span>
              <input
                type="text"
                placeholder="e.g., Dip at 02:40 during technical background"
                value={logExpDip}
                onChange={(e) => setLogExpDip(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
              <button
                type="submit"
                disabled={savingLog}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {savingLog && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save &amp; Update Learnings</span>
              </button>
            </div>
          </form>
        )}

        {learnings && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {learnings.insights.map((ins) => (
                <div
                  key={ins.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1"
                >
                  <p className="text-xs font-semibold text-slate-100">{ins.pattern}</p>
                  <p className="text-[11px] text-emerald-300/90">{ins.actionableRule}</p>
                  <p className="text-[10px] text-slate-500">{ins.sourceEvidence}</p>
                </div>
              ))}
            </div>

            {learnings.entries.length > 0 && (
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950/40">
                {learnings.entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-100">{entry.videoTitle}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-400">
                        {entry.format} · {entry.avgPercentageViewed}% viewed · {entry.firstSecondsDropOffPct}% intro drop · {entry.comments} comments
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteEntry(entry.id)}
                      className="text-slate-500 hover:text-rose-400"
                      title="Remove analytics entry"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
