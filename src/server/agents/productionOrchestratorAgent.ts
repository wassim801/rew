import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GrowthWorkspaceSnapshot,
  HighlightRecord,
  OrchestratedClipPlan,
  ProductionReport,
  ProductionReportClipItem,
  ProjectProductionPlan,
  TranscriptSegment,
} from '../../types/studio';
import { EXPORTS_DIR, PROJECTS_DIR, resolveSafePath, slugify, store } from '../db';
import { buildHighlightYoutubeIntelligence } from './youtubeIntelligenceAgent';

/**
 * Converts Phase 2 Growth & Strategy learnings (yt-retention, yt-audit, yt-viral, yt-comment)
 * into concrete directives injected into Phase 1/3 highlight scoring and orchestration.
 */
export function buildGrowthFeedbackDirectives(workspace: GrowthWorkspaceSnapshot): string[] {
  const directives: string[] = [];

  if (workspace.retention) {
    const ret = workspace.retention;
    if (ret.openingLeakSeverity !== 'low') {
      directives.push(
        `RETENTION LEARNING (${ret.openingLeakSeverity.toUpperCase()} intro leak -${ret.openingLeakPct}%): Start clips immediately at peak stakes/reaction with zero verbal preamble.`
      );
    }
    if (ret.dropOffs.length > 0) {
      directives.push(
        `PACING FIX (cliff -${ret.dropOffs[0].dropPct}% detected): Prefer tight segments without slow exposition or dead air pauses.`
      );
    }
  }

  if (workspace.channelAudit) {
    const audit = workspace.channelAudit;
    directives.push(
      `CHANNEL AUDIT FOCUS (${audit.primaryBottleneck}): ${audit.nextClipDirective}`
    );
  }

  if (workspace.nicheResearch && workspace.nicheResearch.items.length > 0) {
    const topOutlier = workspace.nicheResearch.items[0];
    if (topOutlier.isOutlier) {
      directives.push(
        `NICHE OUTLIER SIGNAL (${topOutlier.outlierMultiplier}x): Favor ${topOutlier.hookFormula} hooks similar to "${topOutlier.title}".`
      );
    }
  }

  if (workspace.comments && workspace.comments.topVideoRequests.length > 0) {
    directives.push(
      `AUDIENCE DEMAND: Prioritize moments addressing viewer requests (${workspace.comments.topVideoRequests.slice(0, 2).join('; ')}).`
    );
  }

  return directives;
}

function titleTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

/**
 * Detects duplicate or overlapping clips across a project's candidate list:
 * - Time-window overlap >= 45% of shorter clip duration
 * - Near-identical title/hook wording (>= 65% Jaccard similarity)
 */
export function detectHighlightDuplicates(
  highlights: HighlightRecord[]
): Map<string, { overlapWithId: string; overlapWithTitle: string; reason: string }> {
  const sorted = [...highlights].sort(
    (a, b) => b.criteriaBreakdown.totalScore - a.criteriaBreakdown.totalScore
  );
  const duplicates = new Map<
    string,
    { overlapWithId: string; overlapWithTitle: string; reason: string }
  >();

  for (let i = 0; i < sorted.length; i++) {
    const higher = sorted[i];
    if (duplicates.has(higher.id)) continue;
    const higherTokens = titleTokens(higher.title);

    for (let j = i + 1; j < sorted.length; j++) {
      const lower = sorted[j];
      if (duplicates.has(lower.id)) continue;

      const overlapStart = Math.max(higher.startTime, lower.startTime);
      const overlapEnd = Math.min(higher.endTime, lower.endTime);
      const intersection = Math.max(0, overlapEnd - overlapStart);
      const minLen = Math.max(1, Math.min(higher.duration, lower.duration));
      const timeOverlapRatio = intersection / minLen;

      const lowerTokens = titleTokens(lower.title);
      const common = [...higherTokens].filter((t) => lowerTokens.has(t)).length;
      const union = new Set([...higherTokens, ...lowerTokens]).size || 1;
      const titleSim = common / union;

      if (timeOverlapRatio >= 0.45) {
        duplicates.set(lower.id, {
          overlapWithId: higher.id,
          overlapWithTitle: higher.title,
          reason: `${Math.round(timeOverlapRatio * 100)}% time-window overlap`,
        });
      } else if (titleSim >= 0.65) {
        duplicates.set(lower.id, {
          overlapWithId: higher.id,
          overlapWithTitle: higher.title,
          reason: `${Math.round(titleSim * 100)}% title overlap`,
        });
      }
    }
  }

  return duplicates;
}

/**
 * Generates an orchestrated ProjectProductionPlan combining Phase 1 clip intelligence,
 * Phase 2 Growth learnings, and duplicate/overlap QA checks.
 */
export function generateProjectProductionPlan(projectId: string): ProjectProductionPlan {
  const project = store.getProjectInternal(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  const highlights = store.listHighlights(projectId);
  const growth = store.getGrowthWorkspace();
  const growthContextSummary = buildGrowthFeedbackDirectives(growth);
  const dupMap = detectHighlightDuplicates(highlights);

  const enriched: OrchestratedClipPlan[] = [];
  let packagingAlertsCount = 0;

  for (const hl of highlights) {
    const intel =
      hl.youtubeIntelligence ??
      buildHighlightYoutubeIntelligence({
        highlight: hl,
        transcript: project.transcript,
      });

    const dup = dupMap.get(hl.id);
    const hasPkgIssue =
      intel.hookEvaluation.score < 72 || intel.packageAudit.duplicationOverlap >= 50;
    if (hasPkgIssue && hl.status !== 'rejected') {
      packagingAlertsCount++;
    }

    // Growth alignment bonus/note
    let growthBonus = 0;
    let growthAlignmentNote = 'Standard scoring alignment';
    if (growth.channelAudit?.primaryBottleneck === 'Opening Hook & Packaging') {
      if (intel.hookEvaluation.score >= 82 && intel.packageAudit.duplicationOverlap < 40) {
        growthBonus += 5;
        growthAlignmentNote = 'Addresses Channel Audit (#1 Hook & Packaging) cleanly';
      } else {
        growthBonus -= 4;
        growthAlignmentNote = 'Upgrade hook/cover to fix Channel Audit bottleneck';
      }
    } else if (growth.retention?.openingLeakSeverity === 'critical') {
      if (intel.hookEvaluation.score >= 78) {
        growthBonus += 4;
        growthAlignmentNote = 'Strong hook counters previous retention leak';
      } else {
        growthAlignmentNote = 'Trim opening filler to stop intro leak';
      }
    }

    if (intel.editDecisionPlan.deadAirSec >= 2.5) {
      growthAlignmentNote += ` · EDL trims ${intel.editDecisionPlan.deadAirSec}s dead air`;
    }

    const compositeScore = Math.max(
      1,
      Math.min(
        100,
        Math.round(
          hl.criteriaBreakdown.totalScore * 0.52 +
            intel.hookEvaluation.score * 0.28 +
            intel.packageAudit.score * 0.2 +
            growthBonus -
            (dup ? 22 : 0)
        )
      )
    );

    const tier: OrchestratedClipPlan['tier'] = dup
      ? 'duplicate-risk'
      : compositeScore >= 76
      ? 'must-produce'
      : 'backup';

    const recommendedAction = dup
      ? `Skip or re-cut (${dup.reason} with "${dup.overlapWithTitle}")`
      : hl.status === 'exported'
      ? 'Exported and ready for publishing'
      : hasPkgIssue
      ? 'Auto-upgrade hook/cover before 9:16 render'
      : hl.renderedVideoUrl
      ? 'Ready to export MP4 + SEO pack'
      : 'Approve, trim dead air, and render 9:16 MP4';

    enriched.push({
      highlightId: hl.id,
      title: hl.title,
      priorityRank: 0,
      compositeScore,
      tier,
      status: hl.status,
      hookScore: intel.hookEvaluation.score,
      hookGrade: intel.hookEvaluation.grade,
      packageScore: intel.packageAudit.score,
      duplicationOverlap: intel.packageAudit.duplicationOverlap,
      deadAirSec: intel.editDecisionPlan.deadAirSec,
      overlapWithTitle: dup?.overlapWithTitle,
      growthAlignmentNote,
      recommendedAction,
    });
  }

  enriched.sort((a, b) => b.compositeScore - a.compositeScore);
  enriched.forEach((c, idx) => {
    c.priorityRank = idx + 1;
  });

  return {
    generatedAt: new Date().toISOString(),
    projectId: project.id,
    projectTitle: project.title,
    primaryCategory: project.analysis?.primaryCategoryName || 'General',
    editingProfile: project.analysis?.recommendedProfile || 'Dynamic',
    growthContextSummary,
    duplicatePairsCount: dupMap.size,
    packagingAlertsCount,
    clips: enriched,
  };
}

/**
 * Deterministically upgrades weak opening hooks or high title/cover duplication
 * prior to automated batch rendering.
 */
export function autoUpgradeHighlightPackaging(
  highlightId: string,
  transcript: TranscriptSegment[]
): HighlightRecord | null {
  const existing = store.getHighlightInternal(highlightId);
  if (!existing) return null;

  const intel =
    existing.youtubeIntelligence ??
    buildHighlightYoutubeIntelligence({ highlight: existing, transcript });

  let nextTitle = existing.title;
  let nextHook = existing.hookHeadline || '';
  let nextThumbText = existing.thumbnailText || '';

  if (intel.hookEvaluation.score < 74 && intel.hookEvaluation.suggestedHooks.length > 0) {
    nextHook = intel.hookEvaluation.suggestedHooks[0];
  }
  if (intel.packageAudit.duplicationOverlap >= 50 || intel.packageAudit.issues.length > 0) {
    if (intel.packageAudit.improvedTitle) {
      nextTitle = intel.packageAudit.improvedTitle;
    }
    if (intel.packageAudit.improvedCoverText) {
      nextThumbText = intel.packageAudit.improvedCoverText;
    }
  }

  const refreshedIntel = buildHighlightYoutubeIntelligence({
    highlight: {
      ...existing,
      title: nextTitle,
      hookHeadline: nextHook,
      thumbnailText: nextThumbText,
    },
    transcript,
  });

  return store.updateHighlight(highlightId, {
    title: nextTitle,
    hookHeadline: nextHook || existing.hookHeadline,
    thumbnailText: nextThumbText || existing.thumbnailText,
    status: existing.status === 'candidate' ? 'selected' : existing.status,
    youtubeIntelligence: refreshedIntel,
  });
}

/**
 * Compiles & persists the Final Production Report (Stage 07) for a project,
 * saving both SQLite state and local `.json` / `.md` artifacts.
 */
export function buildAndPersistProjectProductionReport(projectId: string): ProductionReport {
  const project = store.getProjectInternal(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const highlights = store.listHighlights(projectId);
  const exportsForProject = store
    .listExports()
    .filter((e) => e.projectId === projectId);
  const exportByHighlightId = new Map(exportsForProject.map((e) => [e.highlightId, e]));

  const growth = store.getGrowthWorkspace();
  const growthFeedbackApplied = buildGrowthFeedbackDirectives(growth);
  const dupMap = detectHighlightDuplicates(highlights);

  const activeHighlights = highlights.filter((h) => h.status !== 'rejected');
  const clips: ProductionReportClipItem[] = activeHighlights.map((hl) => {
    const intel =
      hl.youtubeIntelligence ??
      buildHighlightYoutubeIntelligence({
        highlight: hl,
        transcript: project.transcript,
      });
    const exp = exportByHighlightId.get(hl.id);
    return {
      highlightId: hl.id,
      title: hl.title,
      status: hl.status,
      hookHeadline: hl.hookHeadline || hl.title,
      hookScore: intel.hookEvaluation.score,
      hookGrade: intel.hookEvaluation.grade,
      coverText: hl.thumbnailText || '',
      duplicationOverlap: intel.packageAudit.duplicationOverlap,
      deadAirTrimmedSec: intel.editDecisionPlan.deadAirSec,
      durationSec: Number((exp?.duration ?? hl.duration).toFixed(2)),
      qcPassed: hl.qcReport ? hl.qcReport.passed : false,
      renderedVideoUrl: hl.renderedVideoUrl,
      exportedVideoUrl: exp?.videoUrl ?? null,
      seoQueries: exp?.seoQueries ?? intel.seoSuggestions.targetQueries,
      seoTags: exp?.seoTags ?? intel.seoSuggestions.tags,
      youtubeShortsTitle: exp?.platforms.shorts.title ?? hl.title,
      youtubeShortsDescription:
        exp?.platforms.shorts.description ?? hl.description,
    };
  });

  const exportedCount = clips.filter((c) => Boolean(c.exportedVideoUrl)).length;
  const renderedCount = clips.filter((c) => Boolean(c.renderedVideoUrl)).length;
  const avgHookScore =
    clips.length > 0
      ? Math.round(clips.reduce((acc, c) => acc + c.hookScore, 0) / clips.length)
      : 0;
  const duplicateCheckPassed =
    activeHighlights.filter((h) => dupMap.has(h.id) && h.status !== 'candidate').length === 0;

  const summary = `${project.title}: ${clips.length} active clip(s), ${renderedCount} rendered 9:16 MP4(s), ${exportedCount} exported package(s), avg hook score ${avgHookScore}/100, duplicate check ${duplicateCheckPassed ? 'passed' : 'needs review'}.`;

  const lines: string[] = [
    `# Production Report — ${project.title}`,
    ``,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Primary Category:** ${project.analysis?.primaryCategoryName || 'General'}`,
    `- **Editing Profile:** ${project.analysis?.recommendedProfile || 'Dynamic'}`,
    `- **Duplicate / Overlap QA:** ${duplicateCheckPassed ? 'PASSED' : 'REVIEW FLAGGED'}`,
    `- **Summary:** ${summary}`,
    ``,
  ];

  if (growthFeedbackApplied.length > 0) {
    lines.push(`## Applied Growth Strategy Directives`);
    for (const d of growthFeedbackApplied) {
      lines.push(`- ${d}`);
    }
    lines.push('');
  }

  lines.push(`## Produced Clips (${clips.length})`);
  lines.push('');
  for (const c of clips) {
    lines.push(`### ${c.title} (${c.status.toUpperCase()})`);
    lines.push(`- **Hook (${c.hookGrade} · ${c.hookScore}/100):** ${c.hookHeadline}`);
    lines.push(`- **Cover Text:** ${c.coverText || 'N/A'} (Overlap: ${c.duplicationOverlap}%)`);
    lines.push(`- **Duration:** ${c.durationSec}s · **Dead-Air Trimmed:** ${c.deadAirTrimmedSec}s · **QC Passed:** ${c.qcPassed ? 'Yes' : 'Pending'}`);
    lines.push(`- **YouTube Shorts Title:** ${c.youtubeShortsTitle}`);
    lines.push(`- **YouTube Shorts Description:** ${c.youtubeShortsDescription}`);
    if (c.seoQueries.length > 0) {
      lines.push(`- **Target Queries:** ${c.seoQueries.join(' | ')}`);
    }
    if (c.seoTags.length > 0) {
      lines.push(`- **SEO Tags:** ${c.seoTags.join(', ')}`);
    }
    if (c.exportedVideoUrl) {
      lines.push(`- **Exported MP4 URL:** ${c.exportedVideoUrl}`);
    }
    lines.push('');
  }

  const markdownSummary = lines.join('\n');
  const report: ProductionReport = {
    id: `rep_${crypto.randomUUID().slice(0, 8)}`,
    generatedAt: new Date().toISOString(),
    projectId: project.id,
    projectTitle: project.title,
    primaryCategory: project.analysis?.primaryCategoryName || 'General',
    editingProfile: project.analysis?.recommendedProfile || 'Dynamic',
    growthFeedbackApplied,
    duplicateCheckPassed,
    summary,
    clips,
    markdownSummary,
  };

  store.saveProjectProductionReport(projectId, report);

  // Also persist local report files into exports/<projectSlug>/ and projects/<projectId>/
  try {
    const projectSlug = slugify(project.title);
    const expFolder = resolveSafePath(EXPORTS_DIR, projectSlug);
    fs.mkdirSync(expFolder, { recursive: true });
    fs.writeFileSync(
      path.join(expFolder, 'production-report.json'),
      JSON.stringify(report, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(expFolder, 'production-report.md'),
      markdownSummary,
      'utf-8'
    );

    const prjDir = resolveSafePath(PROJECTS_DIR, path.basename(projectId));
    if (fs.existsSync(prjDir)) {
      fs.writeFileSync(
        path.join(prjDir, 'production-report.json'),
        JSON.stringify(report, null, 2),
        'utf-8'
      );
    }
  } catch {
    // Non-fatal if disk export dir write is skipped
  }

  return report;
}
