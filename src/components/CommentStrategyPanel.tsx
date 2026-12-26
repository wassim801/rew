import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  MessageCircle,
  Pin,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import React, { useState } from 'react';
import type {
  CommentPlacementSlot,
  CommentQuestionCandidate,
  CommentStrategy,
} from '../types/studio';

interface CommentStrategyPanelProps {
  strategy: CommentStrategy | null | undefined;
  titleLabel?: string;
  onGenerate: () => Promise<void>;
  onUpdateStrategy?: (next: CommentStrategy) => Promise<void> | void;
  busy?: boolean;
  error?: string | null;
}

type PlatformKey = 'tiktok' | 'youtube' | 'instagram' | 'x' | 'facebook';

const PLATFORM_LABELS: Array<{ id: PlatformKey; label: string }> = [
  { id: 'tiktok', label: 'TikTok' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'x', label: 'X' },
  { id: 'facebook', label: 'Facebook' },
];

const PLACEMENT_META: Record<
  CommentPlacementSlot,
  { label: string; hint: string; accent: string }
> = {
  opening: {
    label: 'Opening',
    hint: 'Prediction or intriguing question',
    accent: 'text-sky-300 border-sky-500/30 bg-sky-500/10',
  },
  middle: {
    label: 'Middle',
    hint: 'Dilemma, A/B choice, or detail clue',
    accent: 'text-amber-300 border-amber-500/30 bg-amber-500/10',
  },
  ending: {
    label: 'Ending',
    hint: 'Specific story question',
    accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
  },
};

function scoreColor(score: number): string {
  if (score >= 82) return 'text-emerald-300';
  if (score >= 68) return 'text-sky-300';
  return 'text-amber-300';
}

export function CommentStrategyPanel({
  strategy,
  titleLabel = 'Comment Engagement Strategy',
  onGenerate,
  onUpdateStrategy,
  busy = false,
  error = null,
}: CommentStrategyPanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [platformTab, setPlatformTab] = useState<PlatformKey>('youtube');

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      // Ignore clipboard failures in restricted iframes
    }
  };

  const assignToSlot = (slot: CommentPlacementSlot, candidate: CommentQuestionCandidate) => {
    if (!strategy || !onUpdateStrategy) return;
    const next: CommentStrategy = {
      ...strategy,
      placementPlan: {
        ...strategy.placementPlan,
        [slot]: { ...candidate, placement: slot },
      },
      pinnedComment: slot === 'ending' ? candidate.text : strategy.pinnedComment,
    };
    void onUpdateStrategy(next);
  };

  const activePlatformPrompt =
    strategy?.platformPrompts?.[platformTab] ??
    strategy?.platformPrompts?.youtube ??
    '';

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <MessageCircle className="h-4 w-4 text-blue-400" />
              <span>{titleLabel}</span>
            </h3>
            {strategy && (
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                  strategy.antiBaitChecked
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                <ShieldCheck className="h-3 w-3" />
                {strategy.antiBaitChecked ? 'No Empty Bait' : 'Review Bait Flag'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            3-position comment placement, pinned comment, platform prompts, and 5 scored discussion questions—checked against recent channel questions to prevent repetition.
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void onGenerate()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3.5 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap"
        >
          {busy ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Building Strategy...</span>
            </>
          ) : strategy ? (
            <>
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Regenerate Strategy</span>
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" />
              <span>Generate Comment Strategy</span>
            </>
          )}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
          <span>{error}</span>
        </div>
      )}

      {!strategy ? (
        <p className="text-xs text-slate-400">
          No comment strategy yet. Click &ldquo;Generate Comment Strategy&rdquo; to find the most debatable moments, score 5 audience questions, and craft your Opening, Middle, Ending, and Pinned comments.
        </p>
      ) : (
        <div className="space-y-5">
          {/* Angle + anti-repetition summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs">
            <p className="text-slate-200">
              <span className="font-semibold text-slate-400">Angle: </span>
              {strategy.topicAngle}
            </p>
            <span className="font-mono text-[11px] text-slate-400 shrink-0">
              {strategy.usedAi ? 'AI Crafted' : 'Structured Draft'} · Checked vs{' '}
              {strategy.avoidedRepetitionCount} prior question
              {strategy.avoidedRepetitionCount === 1 ? '' : 's'}
            </span>
          </div>

          {/* 3-Position Comment Placement */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {(['opening', 'middle', 'ending'] as CommentPlacementSlot[]).map((slot) => {
              const meta = PLACEMENT_META[slot];
              const item = strategy.placementPlan[slot];
              if (!item) return null;
              const copyId = `slot_${slot}`;
              return (
                <div
                  key={slot}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.accent}`}
                      >
                        {meta.label}
                        {item.momentTimestamp ? ` · ${item.momentTimestamp}` : ''}
                      </span>
                      <span className={`font-mono text-xs font-semibold ${scoreColor(item.scores.totalScore)}`}>
                        {item.scores.totalScore}/100
                      </span>
                    </div>
                    <p className="text-xs font-medium text-slate-100 leading-relaxed">
                      &ldquo;{item.text}&rdquo;
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {item.techniqueLabel} — {meta.hint}
                    </p>
                  </div>
                  <div className="flex items-center justify-between border-t border-slate-800 pt-2">
                    <span className="text-[10px] text-slate-500 line-clamp-1">
                      {item.momentNote}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(copyId, item.text)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 shrink-0 ml-2"
                    >
                      {copiedKey === copyId ? (
                        <>
                          <Check className="h-3 w-3" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pinned Comment + Platform Prompts */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-300">
                  <Pin className="h-3.5 w-3.5" />
                  Pinned Comment Strategy
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy('pinned', strategy.pinnedComment)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  {copiedKey === 'pinned' ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Pinned</span>
                    </>
                  )}
                </button>
              </div>
              <p className="text-sm text-slate-100 leading-relaxed">
                {strategy.pinnedComment}
              </p>
              <p className="text-[11px] text-slate-400">
                Post immediately after publishing and pin to seed the first wave of thoughtful replies.
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5">
                  {PLATFORM_LABELS.filter((p) => Boolean(strategy.platformPrompts[p.id])).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPlatformTab(p.id)}
                      className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                        platformTab === p.id
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(`plat_${platformTab}`, activePlatformPrompt)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  {copiedKey === `plat_${platformTab}` ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                {activePlatformPrompt}
              </p>
            </div>
          </div>

          {/* Debatable Moments */}
          {strategy.debatableMoments.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Most Debatable / Intriguing Moments
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {strategy.debatableMoments.map((m, idx) => (
                  <div
                    key={idx}
                    className="rounded border border-slate-800 bg-slate-950/70 px-3 py-2 space-y-1"
                  >
                    <p className="font-mono text-[11px] text-sky-300">
                      {m.timestamp} · {m.suggestedTechnique.replace(/-/g, ' ')}
                    </p>
                    <p className="text-[11px] text-slate-300 leading-snug">{m.summary}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 5 Scored Candidate Questions */}
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              All {strategy.candidates.length} Scored Audience Questions
            </p>
            <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-900/40">
              {strategy.candidates.map((cand) => {
                const isAssignedOpening = strategy.placementPlan.opening?.id === cand.id;
                const isAssignedMiddle = strategy.placementPlan.middle?.id === cand.id;
                const isAssignedEnding = strategy.placementPlan.ending?.id === cand.id;
                return (
                  <div
                    key={cand.id}
                    className="p-3.5 flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="font-medium text-sky-300">{cand.techniqueLabel}</span>
                        {cand.momentTimestamp && (
                          <span className="font-mono text-slate-500">@{cand.momentTimestamp}</span>
                        )}
                        {cand.similarityWarning && (
                          <span className="inline-flex items-center gap-1 text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            Similar to prior question ({cand.similarityScore}%)
                          </span>
                        )}
                        {!cand.scores.antiBaitPassed && (
                          <span className="text-rose-300 font-medium">Bait flagged</span>
                        )}
                      </div>
                      <p className="text-xs font-medium text-slate-100">{cand.text}</p>
                      <p className="text-[11px] text-slate-400">{cand.rationale}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums">
                        <span className="text-slate-400">
                          Rel <strong className="text-slate-200">{cand.scores.relevance}</strong>
                        </span>
                        <span className="text-slate-400">
                          Simple <strong className="text-slate-200">{cand.scores.simplicity}</strong>
                        </span>
                        <span className="text-slate-400">
                          Disc <strong className="text-slate-200">{cand.scores.discussionPotential}</strong>
                        </span>
                        <span className={`font-semibold ${scoreColor(cand.scores.totalScore)}`}>
                          {cand.scores.totalScore}
                        </span>
                      </div>

                      {onUpdateStrategy && (
                        <div className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-950 p-0.5">
                          {(
                            [
                              ['opening', 'Open', isAssignedOpening],
                              ['middle', 'Mid', isAssignedMiddle],
                              ['ending', 'End', isAssignedEnding],
                            ] as const
                          ).map(([slot, label, active]) => (
                            <button
                              key={slot}
                              type="button"
                              onClick={() => assignToSlot(slot, cand)}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                                active
                                  ? 'bg-blue-600 text-white'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
