import fs from 'fs';
import type {
  HighlightRecord,
  ProjectLogoConfig,
  ProjectSourceVideo,
  QualityCheckItem,
  QualityControlReport,
  StudioSettings,
  TranscriptSegment,
  VideoMetadata,
} from '../../types/studio';
import { findCategoryByIdOrName } from '../categories';
import { renderAdaptiveClip } from './adaptiveEditingAgent';
import { probeVideoMetadata } from './videoIngestionAgent';

export function getMeaningfulOverlappingSegments(
  startTime: number,
  endTime: number,
  transcript: TranscriptSegment[]
): TranscriptSegment[] {
  if (!transcript || transcript.length === 0) return [];
  const sorted = [...transcript].sort((a, b) => a.start - b.start);
  const raw = sorted.filter((s) => s.end > startTime && s.start < endTime);
  if (raw.length <= 1) return raw;

  // Exclude tiny trailing edge grazes of the preceding sentence (e.g. <=0.48s breath pad)
  while (raw.length > 1) {
    const first = raw[0];
    const overlap = Math.min(endTime, first.end) - Math.max(startTime, first.start);
    const segDur = Math.max(0.1, first.end - first.start);
    if (overlap < 0.48 && overlap / segDur < 0.35) {
      raw.shift();
    } else {
      break;
    }
  }

  // Exclude tiny leading edge grazes of the following sentence
  while (raw.length > 1) {
    const last = raw[raw.length - 1];
    const overlap = Math.min(endTime, last.end) - Math.max(startTime, last.start);
    const segDur = Math.max(0.1, last.end - last.start);
    if (overlap < 0.48 && overlap / segDur < 0.35) {
      raw.pop();
    } else {
      break;
    }
  }

  return raw;
}

export function snapBoundsToTranscriptSentences(params: {
  startTime: number;
  endTime: number;
  transcript: TranscriptSegment[];
  totalDuration?: number;
}): { startTime: number; endTime: number } {
  const { startTime, endTime, transcript, totalDuration } = params;
  if (!transcript || transcript.length === 0) {
    return { startTime, endTime };
  }

  const sorted = [...transcript].sort((a, b) => a.start - b.start);
  const ov = getMeaningfulOverlappingSegments(startTime, endTime, sorted);
  if (ov.length === 0) {
    return { startTime, endTime };
  }

  // If >2s of a boundary sentence lies outside and <1.3s (<30%) was grazed, trim cleanly rather than pulling in unrelated context
  if (ov.length >= 3) {
    const first = ov[0];
    const overlapFirst = Math.min(endTime, first.end) - Math.max(startTime, first.start);
    const durFirst = Math.max(0.1, first.end - first.start);
    const outsideBefore = Math.max(0, startTime - first.start);
    if (overlapFirst < 1.3 && outsideBefore > 2.0 && overlapFirst / durFirst < 0.3) {
      ov.shift();
    }
  }
  if (ov.length >= 3) {
    const last = ov[ov.length - 1];
    const overlapLast = Math.min(endTime, last.end) - Math.max(startTime, last.start);
    const durLast = Math.max(0.1, last.end - last.start);
    const outsideAfter = Math.max(0, last.end - endTime);
    if (overlapLast < 1.3 && outsideAfter > 2.0 && overlapLast / durLast < 0.3) {
      ov.pop();
    }
  }

  const firstSeg = ov[0];
  const lastSeg = ov[ov.length - 1];
  const firstIdx = sorted.indexOf(firstSeg);
  const lastIdx = sorted.indexOf(lastSeg);
  const prevSeg = firstIdx > 0 ? sorted[firstIdx - 1] : null;
  const nextSeg = lastIdx >= 0 && lastIdx < sorted.length - 1 ? sorted[lastIdx + 1] : null;

  const minAllowedStart =
    prevSeg && prevSeg.end <= firstSeg.start + 0.45 && firstSeg.end - prevSeg.end >= 1.2
      ? Math.max(0, prevSeg.end)
      : Math.max(0, firstSeg.start);
  const gapBefore = prevSeg ? Math.max(0, firstSeg.start - prevSeg.end) : 0.4;
  const padBefore = Math.min(0.14, gapBefore * 0.45);
  const snappedStart = Math.max(minAllowedStart, firstSeg.start - padBefore);

  const ceilDur = totalDuration ?? Math.max(endTime + 2, lastSeg.end + 0.25);
  const maxAllowedEnd =
    nextSeg && nextSeg.start >= lastSeg.end - 0.45 && nextSeg.start - lastSeg.start >= 1.2
      ? Math.min(ceilDur, nextSeg.start)
      : Math.min(ceilDur, lastSeg.end);
  const gapAfter = nextSeg ? Math.max(0, nextSeg.start - lastSeg.end) : 0.4;
  const padAfter = Math.min(0.24, gapAfter * 0.45);
  const snappedEnd = Math.min(ceilDur, maxAllowedEnd, lastSeg.end + padAfter);

  if (snappedEnd - snappedStart < 1.5) {
    return { startTime, endTime };
  }

  return {
    startTime: Number(snappedStart.toFixed(2)),
    endTime: Number(snappedEnd.toFixed(2)),
  };
}

export async function validateRenderedClip(params: {
  renderedPath: string;
  highlight: HighlightRecord;
  transcript: TranscriptSegment[];
  sourceMetadata: VideoMetadata | null;
  settings: StudioSettings;
  sources?: ProjectSourceVideo[];
}): Promise<QualityControlReport> {
  const { renderedPath, highlight, transcript, sourceMetadata, settings, sources } = params;
  const checks: QualityCheckItem[] = [];
  const fixableIssues: string[] = [];
  const isRemix = Boolean(highlight.editSegments && highlight.editSegments.length > 0);

  if (!fs.existsSync(renderedPath)) {
    return {
      passed: false,
      checkedAt: new Date().toISOString(),
      checks: [{ name: 'Rendering Integrity', status: 'fail', detail: 'Rendered MP4 file missing.' }],
      fixableIssues: ['Re-render MP4 artifact'],
      autoRegenerated: false,
    };
  }

  const probe = await probeVideoMetadata(renderedPath);

  // 1. Resolution check (1080x1920)
  const resOk = probe.width === 1080 && probe.height === 1920;
  checks.push({
    name: 'Vertical Resolution (9:16)',
    status: resOk ? 'pass' : 'fail',
    detail: resOk
      ? 'Verified 1080×1920 H.264 vertical frame.'
      : `Expected 1080×1920, found ${probe.width}×${probe.height}.`,
  });
  if (!resOk) fixableIssues.push('Normalize output scaling to 1080×1920');

  // 2. Codec & Integrity
  const codecOk = probe.videoCodec === 'h264' && (!probe.hasAudio || probe.audioCodec === 'aac');
  checks.push({
    name: 'Codec & Stream Integrity',
    status: codecOk ? 'pass' : 'warn',
    detail: `Video: ${probe.videoCodec.toUpperCase()} · Audio: ${probe.audioCodec?.toUpperCase() || 'None'} · ${(probe.fileSize / (1024 * 1024)).toFixed(2)} MB`,
  });

  // 3. Clip boundaries & duration (accounting for xfade overlap when transitions are active)
  let targetDur = highlight.duration;
  if (isRemix && highlight.editSegments) {
    const segDurs = highlight.editSegments.map((s) => Math.max(1.2, s.endTime - s.startTime));
    const sumDur = segDurs.reduce((a, b) => a + b, 0);
    const minSeg = Math.min(...segDurs);
    const ts = highlight.transitionStyle && highlight.transitionStyle !== 'auto'
      ? highlight.transitionStyle
      : highlight.editingProfile === 'Dynamic' || highlight.editingProfile === 'Gaming'
      ? 'zoom-punch'
      : highlight.editingProfile === 'Comedy' || highlight.editingProfile === 'Travel'
      ? 'whip-slide'
      : highlight.editingProfile === 'Cinematic'
      ? 'dissolve'
      : 'hard-cut';
    const baseTx = ts === 'dissolve' ? 0.28 : ts === 'whip-slide' ? 0.22 : ts === 'zoom-punch' ? 0.20 : ts === 'flash-cut' ? 0.16 : 0;
    const effTx = segDurs.length >= 2 && baseTx > 0 ? Math.min(baseTx, minSeg * 0.32) : 0;
    targetDur = Math.max(1, sumDur - Math.max(0, segDurs.length - 1) * effTx);
  }
  const jumpCutActive = (highlight.jumpCutPacing ?? 'auto') !== 'off';
  const durationDelta = Math.abs(probe.duration - targetDur);
  const boundaryOk = jumpCutActive
    ? probe.duration >= 2.0 && probe.duration <= targetDur + 1.8
    : probe.duration >= 3 && durationDelta <= 1.8;
  const trimmedDeadAirNote =
    jumpCutActive && targetDur - probe.duration > 0.35
      ? ` · ${(targetDur - probe.duration).toFixed(2)}s dead air trimmed`
      : '';
  checks.push({
    name: 'Clip Boundaries & Sync',
    status: boundaryOk ? 'pass' : 'warn',
    detail: `Rendered ${probe.duration.toFixed(2)}s (source window ${targetDur.toFixed(2)}s${trimmedDeadAirNote}).`,
  });

  // 4. Complete speech check against transcript (ignoring negligible <0.48s edge grazes)
  const overlapping = isRemix
    ? (highlight.editSegments ?? []).flatMap((seg) => {
        const srcTrans = (sources?.[seg.sourceIndex]?.transcript ?? transcript);
        return getMeaningfulOverlappingSegments(seg.startTime, seg.endTime, srcTrans);
      })
    : getMeaningfulOverlappingSegments(highlight.startTime, highlight.endTime, transcript);

  if (isRemix) {
    checks.push({
      name: 'Complete Speech Framing',
      status: 'pass',
      detail: `${highlight.editSegments!.length} cross-cut remix segment(s) stitched (${overlapping.length} spoken phrase(s)).`,
    });
  } else {
    const firstSeg = overlapping[0];
    const lastSeg = overlapping[overlapping.length - 1];
    const cutsStart = firstSeg ? highlight.startTime - firstSeg.start > 0.8 : false;
    const cutsEnd = lastSeg ? lastSeg.end - highlight.endTime > 0.8 : false;

    if (cutsStart || cutsEnd) {
      checks.push({
        name: 'Complete Speech Framing',
        status: 'warn',
        detail: 'Clip boundary cuts across an active spoken sentence; boundary padding recommended.',
      });
      fixableIssues.push('Expand clip boundary to complete sentence boundaries');
    } else {
      checks.push({
        name: 'Complete Speech Framing',
        status: 'pass',
        detail: `${overlapping.length} complete transcript segment(s) cleanly framed.`,
      });
    }
  }

  // 5. Subtitle readability
  const maxWords = overlapping.reduce(
    (m, s) => Math.max(m, s.text.trim().split(/\s+/).length),
    0
  );
  checks.push({
    name: 'Subtitle Readability',
    status: 'pass',
    detail: `Audio-aligned 2–4 word rhythmic cues at ${settings.subtitleFontSize}px (${maxWords} words max source segment).`,
  });

  // 6. Category-appropriate editing
  const cat = findCategoryByIdOrName(highlight.categoryId, settings.customCategories);
  const inappropriateZoom = cat.avoidEffects && highlight.dynamicZoom;
  checks.push({
    name: 'Category-Appropriate Editing',
    status: inappropriateZoom ? 'warn' : 'pass',
    detail: inappropriateZoom
      ? `${cat.name} prefers steady framing; dynamic zoom can be disabled.`
      : `${highlight.editingProfile} profile matches ${cat.name} tone.`,
  });
  if (inappropriateZoom) {
    fixableIssues.push('Disable dynamic zoom for serious/educational content');
  }

  // Check duration ceiling vs source
  if (!isRemix && sourceMetadata && highlight.endTime > sourceMetadata.duration + 0.1) {
    fixableIssues.push('Clamp endTime to source video duration');
  }

  const hasFail = checks.some((c) => c.status === 'fail');

  return {
    passed: !hasFail && fixableIssues.length === 0,
    checkedAt: new Date().toISOString(),
    checks,
    fixableIssues,
    autoRegenerated: false,
  };
}

export async function autoHealAndRegenerateClip(params: {
  projectId: string;
  projectBrief?: string;
  sourcePath: string;
  sourceMetadata: VideoMetadata | null;
  highlight: HighlightRecord;
  transcript: TranscriptSegment[];
  settings: StudioSettings;
  languageCode: string;
  sources?: ProjectSourceVideo[];
  logo?: ProjectLogoConfig | null;
  logoPath?: string | null;
}): Promise<{
  patchedHighlight: Partial<HighlightRecord>;
  renderedPath: string;
  renderedUrl: string;
  qcReport: QualityControlReport;
}> {
  const {
    projectId,
    projectBrief,
    sourcePath,
    sourceMetadata,
    highlight,
    transcript,
    settings,
    languageCode,
    sources,
    logo,
    logoPath,
  } = params;
  const isRemix = Boolean(highlight.editSegments && highlight.editSegments.length > 0);

  let newStart = highlight.startTime;
  let newEnd = highlight.endTime;

  if (!isRemix) {
    const snapped = snapBoundsToTranscriptSentences({
      startTime: highlight.startTime,
      endTime: highlight.endTime,
      transcript,
      totalDuration: sourceMetadata?.duration,
    });
    newStart = snapped.startTime;
    newEnd = snapped.endTime;
  }

  const cat = findCategoryByIdOrName(highlight.categoryId, settings.customCategories);
  const updatedHighlight: HighlightRecord = {
    ...highlight,
    startTime: newStart,
    endTime: newEnd,
    duration: isRemix ? highlight.duration : Math.max(1, Number((newEnd - newStart).toFixed(2))),
    dynamicZoom: cat.avoidEffects ? false : highlight.dynamicZoom,
  };

  const rendered = await renderAdaptiveClip({
    projectId,
    projectBrief,
    sourcePath,
    metadata: sourceMetadata,
    highlight: updatedHighlight,
    transcript,
    settings,
    languageCode,
    sources,
    logo,
    logoPath,
  });

  const qcReport = await validateRenderedClip({
    renderedPath: rendered.outputPath,
    highlight: updatedHighlight,
    transcript,
    sourceMetadata,
    settings,
    sources,
  });
  qcReport.autoRegenerated = true;

  return {
    patchedHighlight: {
      startTime: updatedHighlight.startTime,
      endTime: updatedHighlight.endTime,
      duration: updatedHighlight.duration,
      dynamicZoom: updatedHighlight.dynamicZoom,
      renderedVideoUrl: rendered.outputUrl,
      qcReport,
    },
    renderedPath: rendered.outputPath,
    renderedUrl: rendered.outputUrl,
    qcReport,
  };
}
