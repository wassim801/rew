import { ThinkingLevel, Type } from '@google/genai';
import crypto from 'node:crypto';
import type {
  AnalyzedCommentItem,
  ChannelAuditReport,
  ChannelAuditVideoInput,
  ChannelBottleneck,
  CommentCategory,
  CommentIntelligenceReport,
  ContentCalendarSlot,
  FutureVideoIdea,
  HighlightRecord,
  HookFormulaVariant,
  NicheOutlierItem,
  NicheResearchReport,
  NicheVideoEntry,
  ProjectRecord,
  PublishingPlanReport,
  RetentionAnalysisReport,
  RetentionDropOff,
  RetentionPoint,
  ScriptBeat,
  ScriptLabPlan,
} from '../../types/studio';
import { getGeminiClient, withModelFallback } from '../geminiClient';
import { deriveFutureVideoIdeasDeterministic } from './commentEngagementAgent';
import { evaluateOpeningHook } from './youtubeIntelligenceAgent';

// ============================================================================
// Helpers
// ============================================================================

function computeMedian(values: number[]): number {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (clean.length === 0) return 0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

function parseCompactNumber(raw: string | number | undefined | null): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (!raw) return 0;
  const cleaned = String(raw).trim().replace(/,/g, '').replace(/\s+/g, '');
  const match = /^([\d.]+)\s*([kmb])?$/i.exec(cleaned);
  if (!match) {
    const num = Number(cleaned.replace(/[^\d.]/g, ''));
    return Number.isFinite(num) ? num : 0;
  }
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return 0;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') return Math.round(base * 1_000);
  if (suffix === 'm') return Math.round(base * 1_000_000);
  if (suffix === 'b') return Math.round(base * 1_000_000_000);
  return Math.round(base);
}

function parseTimeTokenToSec(token: string): number {
  const trimmed = token.trim().replace(/s$/i, '');
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(trimmed)) {
    const parts = trimmed.split(':').map(Number);
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  const num = Number(trimmed.replace(/%$/, ''));
  return Number.isFinite(num) ? num : NaN;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function splitCsvRow(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

// ============================================================================
// 1. yt-retention + retention.py -> Audience Retention CSV Analyzer
// ============================================================================

export function parseAndAnalyzeRetentionCsv(params: {
  rawCsvOrText: string;
  durationHintSec?: number;
  sourceLabel?: string;
}): RetentionAnalysisReport {
  const raw = params.rawCsvOrText.trim();
  if (!raw) {
    throw new Error('Paste a YouTube Studio retention CSV export or time/percentage table first.');
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 2) {
    throw new Error('Need at least 2 retention data rows to analyze the audience curve.');
  }

  const firstLine = lines[0];
  const delimiter = firstLine.includes('\t')
    ? '\t'
    : firstLine.includes(';')
    ? ';'
    : firstLine.includes('|')
    ? '|'
    : ',';

  const firstCells = splitCsvRow(firstLine, delimiter).map((c) => c.toLowerCase());
  const looksLikeHeader = firstCells.some((c) =>
    /(position|time|timestamp|second|retention|audience|relative|pct|%)/i.test(c)
  );

  let posCol = 0;
  let retCol = 1;
  let positionIsPercent = false;

  if (looksLikeHeader) {
    const foundTimeIdx = firstCells.findIndex((c) =>
      /(time|timestamp|second|position|frame|progress)/i.test(c)
    );
    const foundRetIdx = firstCells.findIndex((c) =>
      /(absolute|audience retention|retention|watched)/i.test(c)
    );
    posCol = foundTimeIdx >= 0 ? foundTimeIdx : 0;
    retCol = foundRetIdx >= 0 ? foundRetIdx : posCol === 0 ? 1 : 0;
    const headerPos = firstCells[posCol] || '';
    if (/(position|%|percent|progress)/i.test(headerPos) && !/(sec|time|stamp)/i.test(headerPos)) {
      positionIsPercent = true;
    }
  }

  const startIdx = looksLikeHeader ? 1 : 0;
  const rawEntries: Array<{ posRaw: string; posNum: number; retPct: number }> = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i], delimiter);
    if (cells.length < 2) continue;
    const posRaw = cells[posCol] ?? cells[0];
    const retRaw = cells[retCol] ?? cells[1];
    const posNum = parseTimeTokenToSec(posRaw);
    const retNum = Number(String(retRaw).replace(/[%\s,]/g, ''));
    if (!Number.isFinite(posNum) || !Number.isFinite(retNum)) continue;
    // Normalize fractional retention (0.68 -> 68%)
    const retPct = retNum > 0 && retNum <= 1.25 && !String(retRaw).includes('%')
      ? Number((retNum * 100).toFixed(2))
      : Number(Math.max(0, Math.min(200, retNum)).toFixed(2));
    rawEntries.push({ posRaw, posNum, retPct });
  }

  if (rawEntries.length < 2) {
    throw new Error(
      'Could not parse retention rows. Expected columns like "Time, Retention %" or YouTube Studio CSV.'
    );
  }

  const maxPos = Math.max(...rawEntries.map((e) => e.posNum));
  const hasColonTimestamps = rawEntries.some((e) => e.posRaw.includes(':'));
  if (!hasColonTimestamps && !positionIsPercent && maxPos === 100 && rawEntries.length >= 20) {
    // Standard 0..100 YouTube Studio Video Position (%) export
    positionIsPercent = true;
  }

  const fallbackDuration =
    params.durationHintSec && params.durationHintSec > 5
      ? params.durationHintSec
      : positionIsPercent
      ? 600
      : Math.max(30, maxPos);

  const points: RetentionPoint[] = rawEntries
    .map((entry) => {
      if (positionIsPercent) {
        const positionPct = Number(Math.max(0, Math.min(100, entry.posNum)).toFixed(2));
        const timeSec = Number(((positionPct / 100) * fallbackDuration).toFixed(1));
        return { timeSec, positionPct, retentionPct: entry.retPct };
      }
      const denom = Math.max(fallbackDuration, maxPos || 1);
      const timeSec = Number(Math.max(0, entry.posNum).toFixed(1));
      const positionPct = Number(Math.min(100, (timeSec / denom) * 100).toFixed(2));
      return { timeSec, positionPct, retentionPct: entry.retPct };
    })
    .sort((a, b) => a.timeSec - b.timeSec);

  const estimatedDurationSec = Math.max(
    fallbackDuration,
    points[points.length - 1]?.timeSec ?? fallbackDuration
  );

  const avgRetentionPct = Number(
    (points.reduce((acc, p) => acc + p.retentionPct, 0) / points.length).toFixed(1)
  );

  const startRetention = points[0].retentionPct;
  const targetIntroSec = estimatedDurationSec <= 75 ? Math.min(10, estimatedDurationSec * 0.25) : 30;
  const introPoint =
    points.find((p) => p.timeSec >= targetIntroSec) ??
    points[Math.min(points.length - 1, Math.max(1, Math.floor(points.length * 0.1)))];

  const hook30sRetentionPct = Number(introPoint.retentionPct.toFixed(1));
  const openingLeakPct = Number(Math.max(0, startRetention - hook30sRetentionPct).toFixed(1));
  const openingLeakSeverity: RetentionAnalysisReport['openingLeakSeverity'] =
    openingLeakPct >= 30 || hook30sRetentionPct < 55
      ? 'critical'
      : openingLeakPct >= 18 || hook30sRetentionPct < 68
      ? 'moderate'
      : 'low';

  const dropOffs: RetentionDropOff[] = [];
  const replayPeaks: Array<{ timeSec: number; gainPct: number; retentionPct: number }> = [];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const delta = prev.retentionPct - curr.retentionPct;
    if (delta >= 4) {
      const severity: RetentionDropOff['severity'] = delta >= 8 ? 'high' : 'medium';
      const isOpening = curr.timeSec <= 35;
      const diagnosis = isOpening
        ? `Early ${delta.toFixed(1)}% audience drop right after the intro (${formatClock(prev.timeSec)}–${formatClock(curr.timeSec)}).`
        : `Sharp ${delta.toFixed(1)}% viewer cliff at ${formatClock(curr.timeSec)} — likely slow pacing, dead air, or topic drift.`;
      const editingFix = isOpening
        ? 'Cut spoken throat-clearing, start in-media-res at peak visual motion, and tighten hook banner to 3–6 words.'
        : 'Insert a B-roll / camera framing switch 2s earlier, trim pauses >0.4s via EDL, or bridge directly to the payoff.';
      dropOffs.push({
        startSec: prev.timeSec,
        endSec: curr.timeSec,
        fromPct: prev.retentionPct,
        toPct: curr.retentionPct,
        dropPct: Number(delta.toFixed(1)),
        severity,
        diagnosis,
        editingFix,
      });
    } else if (delta <= -2) {
      replayPeaks.push({
        timeSec: curr.timeSec,
        gainPct: Number(Math.abs(delta).toFixed(1)),
        retentionPct: curr.retentionPct,
      });
    }
  }

  // Post-intro gradual decline slope (% lost per minute)
  const postIntroPoints = points.filter((p) => p.timeSec >= targetIntroSec);
  let declineSlopePerMin = 0;
  if (postIntroPoints.length >= 2) {
    const firstPost = postIntroPoints[0];
    const lastPost = postIntroPoints[postIntroPoints.length - 1];
    const spanMin = Math.max(0.25, (lastPost.timeSec - firstPost.timeSec) / 60);
    declineSlopePerMin = Number(
      Math.max(0, (firstPost.retentionPct - lastPost.retentionPct) / spanMin).toFixed(2)
    );
  }

  const editingDirectives: string[] = [];
  if (openingLeakSeverity !== 'low') {
    editingDirectives.push(
      `Hook Fix (${openingLeakSeverity.toUpperCase()}): Opening leaked ${openingLeakPct}% by ${Math.round(targetIntroSec)}s (at ${hook30sRetentionPct}%). Open immediately on stakes or a 2-second visual payoff.`
    );
  } else {
    editingDirectives.push(
      `Strong Hook Hold: ${hook30sRetentionPct}% retained through ${Math.round(targetIntroSec)}s (only ${openingLeakPct}% leak). Keep this opener structure.`
    );
  }

  if (dropOffs.length > 0) {
    const topCliff = [...dropOffs].sort((a, b) => b.dropPct - a.dropPct)[0];
    editingDirectives.push(
      `Worst Drop-Off Cliff: -${topCliff.dropPct}% at ${formatClock(topCliff.startSec)}–${formatClock(topCliff.endSec)}. ${topCliff.editingFix}`
    );
  }

  if (declineSlopePerMin >= 4.5) {
    editingDirectives.push(
      `Mid-Video Pacing: Retention decays at ${declineSlopePerMin}%/min after intro. Enable Tight Dead-Air Removal + Dynamic Zoom punches every 4–6 seconds.`
    );
  }

  if (replayPeaks.length > 0) {
    const topPeak = [...replayPeaks].sort((a, b) => b.gainPct - a.gainPct)[0];
    editingDirectives.push(
      `Best Replay / Short Candidate: +${topPeak.gainPct}% viewer spike at ${formatClock(topPeak.timeSec)} (${topPeak.retentionPct}%). Extract this segment as a dedicated Short.`
    );
  }

  const peakHint =
    replayPeaks.length > 0
      ? `Prioritize moments around ${replayPeaks
          .slice(0, 2)
          .map((p) => formatClock(p.timeSec))
          .join(', ')} where viewers rewatched.`
      : 'Start immediately at peak conflict/payoff.';

  const recommendedShortBrief = [
    `Opening 2-second hook must deliver immediate stakes (previous video leaked ${openingLeakPct}% in first ${Math.round(targetIntroSec)}s).`,
    'No throat-clearing or slow setup; strip all dead-air pauses >0.35s.',
    dropOffs.length > 0
      ? `Avoid pacing drag similar to ${formatClock(dropOffs[0].startSec)} drop-off (-${dropOffs[0].dropPct}%): use fast jump cuts & dynamic subtitles.`
      : 'Maintain punchy 2-4 word rhythmic captions and pattern interrupts every 4s.',
    peakHint,
  ].join(' ');

  const summary = `Analyzed ${points.length} retention points (${formatClock(estimatedDurationSec)}). Avg retention ${avgRetentionPct}%, ${Math.round(targetIntroSec)}s hold ${hook30sRetentionPct}% (${openingLeakSeverity} intro leak), ${dropOffs.length} sharp cliff(s), and ${replayPeaks.length} replay spike(s).`;

  return {
    id: `ret_${crypto.randomUUID().slice(0, 8)}`,
    analyzedAt: new Date().toISOString(),
    sourceLabel: params.sourceLabel || 'Uploaded Retention Curve',
    estimatedDurationSec: Math.round(estimatedDurationSec),
    pointCount: points.length,
    avgRetentionPct,
    hook30sRetentionPct,
    openingLeakPct,
    openingLeakSeverity,
    declineSlopePerMin,
    points,
    dropOffs: dropOffs.slice(0, 12),
    replayPeaks: replayPeaks.slice(0, 8),
    editingDirectives,
    recommendedShortBrief,
    summary,
  };
}

// ============================================================================
// 2. yt-viral + swipe.py -> Niche Research & Channel-Relative Outlier Ranker
// ============================================================================

async function resolveChannelIdFromUrlOrHandle(input: string): Promise<string> {
  const trimmed = input.trim();
  if (/^UC[\w-]{20,}$/.test(trimmed)) return trimmed;

  const directMatch = /youtube\.com\/channel\/(UC[\w-]{20,})/i.exec(trimmed);
  if (directMatch) return directMatch[1];

  const feedMatch = /feeds\/videos\.xml\?channel_id=(UC[\w-]{20,})/i.exec(trimmed);
  if (feedMatch) return feedMatch[1];

  const normalizedUrl = trimmed.startsWith('http')
    ? trimmed
    : trimmed.startsWith('@')
    ? `https://www.youtube.com/${trimmed}`
    : `https://www.youtube.com/@${trimmed.replace(/^@/, '')}`;

  const res = await fetch(normalizedUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch public YouTube channel page (HTTP ${res.status}).`);
  }
  const html = await res.text();
  const idPatterns = [
    /"externalId":"(UC[\w-]{20,})"/,
    /"channelId":"(UC[\w-]{20,})"/,
    /<meta\s+itemprop="channelId"\s+content="(UC[\w-]{20,})"/i,
    /feeds\/videos\.xml\?channel_id=(UC[\w-]{20,})/i,
  ];
  for (const rx of idPatterns) {
    const m = rx.exec(html);
    if (m?.[1]) return m[1];
  }
  throw new Error(
    'Could not resolve a YouTube channel ID from that URL/handle. Try pasting the channel /channel/UC... URL or paste video listings directly.'
  );
}

export async function fetchPublicChannelVideos(channelUrlOrHandle: string): Promise<NicheVideoEntry[]> {
  const channelId = await resolveChannelIdFromUrlOrHandle(channelUrlOrHandle);
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const feedRes = await fetch(feedUrl, {
    headers: { 'User-Agent': 'ClipForgeStudio/1.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!feedRes.ok) {
    throw new Error(`YouTube public RSS feed unavailable (HTTP ${feedRes.status}).`);
  }
  const xml = await feedRes.text();
  const entries: NicheVideoEntry[] = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  while ((match = entryRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = decodeXmlEntities((/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '').trim());
    const videoId = (/<yt:videoId>([\s\S]*?)<\/yt:videoId>/i.exec(block)?.[1] ?? '').trim();
    const channel = decodeXmlEntities(
      (/<author>\s*<name>([\s\S]*?)<\/name>/i.exec(block)?.[1] ?? 'YouTube Channel').trim()
    );
    const publishedAt = (/<published>([\s\S]*?)<\/published>/i.exec(block)?.[1] ?? '').trim();
    const viewsAttr = /<media:statistics[^>]*views="(\d+)"/i.exec(block)?.[1];
    const views = viewsAttr ? Number(viewsAttr) : 0;
    if (title) {
      entries.push({
        title,
        channel,
        views: Number.isFinite(views) ? views : 0,
        url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined,
        publishedAt: publishedAt || undefined,
      });
    }
  }
  if (entries.length === 0) {
    throw new Error('Public YouTube feed returned 0 videos for this channel.');
  }
  return entries;
}

export function parseNicheListingsText(rawInput: string): NicheVideoEntry[] {
  const trimmed = rawInput.trim();
  if (!trimmed) return [];

  // JSON array support
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed) as Array<Record<string, unknown>>;
    return arr
      .map((item) => ({
        title: String(item.title ?? '').trim(),
        channel: String(item.channel ?? 'Creator').trim() || 'Creator',
        views: parseCompactNumber(item.views as string | number),
        channelMedianViews: item.channelMedianViews
          ? parseCompactNumber(item.channelMedianViews as string | number)
          : undefined,
        durationLabel: item.duration ? String(item.duration) : undefined,
        url: item.url ? String(item.url) : undefined,
      }))
      .filter((e) => e.title.length > 0);
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length === 0) return [];

  const first = lines[0];
  const delimiter = first.includes('|')
    ? '|'
    : first.includes('\t')
    ? '\t'
    : first.includes(';')
    ? ';'
    : ',';

  const headerCells = splitCsvRow(first, delimiter).map((c) => c.toLowerCase());
  const hasHeader =
    headerCells.some((c) => /(title|video|headline)/i.test(c)) &&
    headerCells.some((c) => /(view|median|channel)/i.test(c));

  const titleIdx = hasHeader
    ? Math.max(0, headerCells.findIndex((c) => /(title|video|headline)/i.test(c)))
    : 0;
  const channelIdx = hasHeader
    ? headerCells.findIndex((c) => /(channel|creator|author)/i.test(c))
    : -1;
  const viewsIdx = hasHeader
    ? headerCells.findIndex((c) => /^views?$|view count/i.test(c))
    : -1;
  const medianIdx = hasHeader
    ? headerCells.findIndex((c) => /(median|baseline|avg)/i.test(c))
    : -1;
  const durationIdx = hasHeader
    ? headerCells.findIndex((c) => /(duration|length|time)/i.test(c))
    : -1;
  const urlIdx = hasHeader ? headerCells.findIndex((c) => /(url|link)/i.test(c)) : -1;

  const entries: NicheVideoEntry[] = [];
  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i], delimiter);
    if (cells.length === 0) continue;

    if (hasHeader) {
      const title = (cells[titleIdx] ?? '').trim();
      if (!title) continue;
      const channel = channelIdx >= 0 ? (cells[channelIdx] || 'Creator').trim() : 'Creator';
      const views = viewsIdx >= 0 ? parseCompactNumber(cells[viewsIdx]) : 0;
      const channelMedianViews =
        medianIdx >= 0 && cells[medianIdx] ? parseCompactNumber(cells[medianIdx]) : undefined;
      entries.push({
        title,
        channel,
        views,
        channelMedianViews,
        durationLabel: durationIdx >= 0 ? cells[durationIdx] : undefined,
        url: urlIdx >= 0 ? cells[urlIdx] : undefined,
      });
    } else {
      // Flexible positional parsing: Title | Channel | Views | MedianViews | URL
      const title = (cells[0] ?? '').trim();
      if (!title) continue;
      let channel = 'Creator';
      let views = 0;
      let channelMedianViews: number | undefined;
      let url: string | undefined;

      if (cells.length === 2) {
        views = parseCompactNumber(cells[1]);
      } else if (cells.length >= 3) {
        // Check if cell[1] is numeric views or channel name
        if (/^[\d.,]+[kmb]?$/i.test(cells[1])) {
          views = parseCompactNumber(cells[1]);
          channelMedianViews = parseCompactNumber(cells[2]) || undefined;
        } else {
          channel = cells[1] || 'Creator';
          views = parseCompactNumber(cells[2]);
          if (cells[3]) {
            if (/^https?:\/\//i.test(cells[3])) {
              url = cells[3];
            } else {
              channelMedianViews = parseCompactNumber(cells[3]) || undefined;
            }
          }
          if (cells[4] && /^https?:\/\//i.test(cells[4])) url = cells[4];
        }
      }
      entries.push({ title, channel, views, channelMedianViews, url });
    }
  }
  return entries;
}

export async function rankNicheOutliers(params: {
  rawInput?: string;
  channelUrl?: string;
  synthesizeWithAi?: boolean;
}): Promise<NicheResearchReport> {
  const pastedEntries = params.rawInput?.trim() ? parseNicheListingsText(params.rawInput) : [];
  let rssEntries: NicheVideoEntry[] = [];
  if (params.channelUrl?.trim()) {
    rssEntries = await fetchPublicChannelVideos(params.channelUrl.trim());
  }

  const combined = [...rssEntries, ...pastedEntries];
  if (combined.length === 0) {
    throw new Error(
      'Provide a public YouTube channel URL/@handle or paste at least 1 video listing row (Title | Channel | Views | MedianViews).'
    );
  }

  // Group views per channel so each video is scored against its OWN channel median (swipe.py)
  const channelGroups = new Map<string, number[]>();
  for (const item of combined) {
    const key = item.channel.toLowerCase();
    const list = channelGroups.get(key) ?? [];
    if (item.views > 0) list.push(item.views);
    channelGroups.set(key, list);
  }

  const globalMedian = computeMedian(combined.map((c) => c.views).filter((v) => v > 0)) || 1;

  const rankedItems: NicheOutlierItem[] = combined.map((entry) => {
    const chViews = channelGroups.get(entry.channel.toLowerCase()) ?? [];
    const computedMedian =
      entry.channelMedianViews && entry.channelMedianViews > 0
        ? entry.channelMedianViews
        : chViews.length >= 2
        ? computeMedian(chViews)
        : globalMedian;
    const safeMedian = Math.max(1, computedMedian);
    const multiplier = Number((entry.views / safeMedian).toFixed(2));
    const hookEval = evaluateOpeningHook({ title: entry.title });

    const angleTakeaway =
      multiplier >= 2.0
        ? `Breakout ${multiplier}x outlier on ${entry.channel} using ${hookEval.formula}. Re-angle this premise with a faster 2s opener.`
        : multiplier >= 1.5
        ? `Strong ${multiplier}x topic demand on ${entry.channel}; pair with a tighter contrasting cover text.`
        : `Baseline performer (${multiplier}x channel median); use only if combined with stronger stakes.`;

    return {
      id: `out_${crypto.randomUUID().slice(0, 8)}`,
      title: entry.title,
      channel: entry.channel,
      views: entry.views,
      channelMedianViews: Math.round(safeMedian),
      outlierMultiplier: multiplier,
      isOutlier: multiplier >= 1.5,
      hookFormula: hookEval.formula,
      hookScore: hookEval.score,
      durationLabel: entry.durationLabel,
      url: entry.url,
      publishedAt: entry.publishedAt,
      angleTakeaway,
    };
  });

  // Sort by channel-relative multiplier first, then hook score & views
  rankedItems.sort((a, b) => {
    if (b.outlierMultiplier !== a.outlierMultiplier) {
      return b.outlierMultiplier - a.outlierMultiplier;
    }
    return b.views - a.views;
  });

  const outliers = rankedItems.filter((i) => i.isOutlier);
  const formulaCounts = new Map<string, number>();
  for (const item of outliers.length > 0 ? outliers : rankedItems.slice(0, 5)) {
    formulaCounts.set(item.hookFormula, (formulaCounts.get(item.hookFormula) ?? 0) + 1);
  }
  const topFormulas = [...formulaCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, cnt]) => `${name} (${cnt} top clip${cnt > 1 ? 's' : ''})`);

  const winningPatterns: string[] = [
    `Channel-relative median baseline: ${Math.round(globalMedian).toLocaleString()} views (${outliers.length}/${rankedItems.length} videos exceeded 1.5x channel median).`,
    topFormulas.length > 0
      ? `Dominant hook patterns among winners: ${topFormulas.join(' · ')}.`
      : 'Pair clear numeric proof with curiosity-gap framing.',
    rankedItems[0]
      ? `Top outlier (#1 at ${rankedItems[0].outlierMultiplier}x): "${rankedItems[0].title}" on ${rankedItems[0].channel}.`
      : '',
  ].filter(Boolean);

  let aiSynthesis: string | null = null;
  if (params.synthesizeWithAi && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getGeminiClient();
      const topSummary = rankedItems
        .slice(0, 10)
        .map(
          (i, idx) =>
            `${idx + 1}. "${i.title}" (${i.channel}) — ${i.views.toLocaleString()} views (${i.outlierMultiplier}x channel median, ${i.hookFormula})`
        )
        .join('\n');
      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: `You are a YouTube Niche Research Strategist (yt-viral / swipe.py).
Analyze these channel-relative outlier results and give 3 crisp sentences explaining (1) the winning topic framing, (2) why the top outlier outperformed its channel baseline, and (3) one high-leverage Short or Long-Form angle to produce next:

${topSummary}`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          }),
        'growth-niche-synthesis',
        { recoveryRounds: 1, roundDelayMs: 1200 }
      );
      aiSynthesis = resp.text?.trim() || null;
    } catch {
      aiSynthesis = null;
    }
  }

  const sourceMode: NicheResearchReport['sourceMode'] =
    rssEntries.length > 0 && pastedEntries.length > 0
      ? 'mixed'
      : rssEntries.length > 0
      ? 'rss'
      : 'pasted';

  return {
    analyzedAt: new Date().toISOString(),
    sourceMode,
    channelQuery: params.channelUrl?.trim() || undefined,
    channelMedianBaseline: Math.round(globalMedian),
    itemCount: rankedItems.length,
    outlierCount: outliers.length,
    items: rankedItems,
    winningPatterns,
    aiSynthesis,
  };
}

// ============================================================================
// 3. yt-script -> 21-Formula Hook & Structured Script Lab
// ============================================================================

const HOOK_FORMULAS_21: Array<{
  id: string;
  name: string;
  whyItWorks: string;
  template: (topic: string, cleanTopic: string) => string;
}> = [
  {
    id: 'curiosity-gap',
    name: '1. Curiosity Gap',
    whyItWorks: 'Opens an unanswered information loop viewers feel compelled to close.',
    template: (_t, c) => `Why 90% of people completely misunderstand ${c} until it's too late`,
  },
  {
    id: 'contrarian',
    name: '2. Contrarian Claim',
    whyItWorks: 'Interrupts feed autopilot by challenging accepted niche wisdom.',
    template: (_t, c) => `Stop doing ${c} the traditional way — it is actively ruining your results`,
  },
  {
    id: 'high-stakes-proof',
    name: '3. High-Stakes Proof',
    whyItWorks: 'Anchors immediate credibility with concrete numbers or risk.',
    template: (_t, c) => `I spent 30 days stress-testing ${c} and the 3x difference shocked me`,
  },
  {
    id: 'mistake-reveal',
    name: '4. Mistake Reveal',
    whyItWorks: 'Loss aversion drives faster clicks than generic tips.',
    template: (_t, c) => `The $1,000 mistake almost everyone makes on step one of ${c}`,
  },
  {
    id: 'negative-framing',
    name: '5. Negative Framing / Warning',
    whyItWorks: 'Urgency warning triggers protective attention in the first 1.5 seconds.',
    template: (_t, c) => `Never try ${c} again until you fix this hidden bottleneck`,
  },
  {
    id: 'secret-method',
    name: '6. Secret / Unfair Method',
    whyItWorks: 'Signals insider workflow leverage not covered in surface tutorials.',
    template: (_t, c) => `The quiet ${c} trick top creators use that nobody talks about`,
  },
  {
    id: 'timeframe-challenge',
    name: '7. Timeframe Challenge',
    whyItWorks: 'Creates a tight story clock with a clear finish line.',
    template: (_t, c) => `Can we master ${c} in just 60 seconds without shortcuts?`,
  },
  {
    id: 'in-media-res',
    name: '8. Story In-Media-Res',
    whyItWorks: 'Drops viewers straight into tension with zero throat-clearing.',
    template: (_t, c) => `The exact moment ${c} broke down — and how a 5-second pivot saved it`,
  },
  {
    id: 'cost-breakdown',
    name: '9. Real Cost / ROI Breakdown',
    whyItWorks: 'Concrete economics pull practical, high-intent viewers.',
    template: (_t, c) => `What ${c} actually costs after 100 hours (no fluff breakdown)`,
  },
  {
    id: 'before-after',
    name: '10. Before → After Transformation',
    whyItWorks: 'Visualizes immediate contrast between broken state and winning state.',
    template: (_t, c) => `From dead flatline to 2.4x retention: fixing ${c} in one pass`,
  },
  {
    id: 'myth-busting',
    name: '11. Myth Busting',
    whyItWorks: 'Creates satisfying tension by proving a popular rule false live.',
    template: (_t, c) => `Everyone swears this ${c} rule works — here is why the data says no`,
  },
  {
    id: 'direct-callout',
    name: '12. Direct Audience Callout',
    whyItWorks: 'Qualifies the exact target viewer in the first five words.',
    template: (_t, c) => `If you are struggling with ${c} right now, watch the next 30 seconds`,
  },
  {
    id: 'hidden-cost',
    name: '13. Hidden Trap',
    whyItWorks: 'Exposes subtle drag viewers blame on the wrong problem.',
    template: (_t, c) => `The silent trap killing your ${c} before minute one`,
  },
  {
    id: 'extreme-comparison',
    name: '14. Extreme A vs B Comparison',
    whyItWorks: 'Side-by-side contrast makes abstract value instantly tangible.',
    template: (_t, c) => `$0 amateur ${c} vs 10x pro setup — which actually holds viewers?`,
  },
  {
    id: 'counter-intuitive-stat',
    name: '15. Counter-Intuitive Stat',
    whyItWorks: 'Surprising data forces cognitive re-evaluation.',
    template: (_t, c) => `78% of ${c} fails happen in the first 3 seconds — not the ending`,
  },
  {
    id: 'unspoken-truth',
    name: '16. Unspoken Industry Truth',
    whyItWorks: 'Builds creator authority through candid transparency.',
    template: (_t, c) => `The honest truth about ${c} most tutorials skip over`,
  },
  {
    id: 'single-variable',
    name: '17. Single-Variable Test',
    whyItWorks: 'Clean scientific framing promises an unambiguous takeaway.',
    template: (_t, c) => `I changed ONE detail in ${c} — look what happened to watch time`,
  },
  {
    id: 'regret-warning',
    name: '18. Regret / Wish-I-Knew',
    whyItWorks: 'Borrowed hindsight saves viewers months of trial and error.',
    template: (_t, c) => `3 things about ${c} I wish someone forced me to learn day one`,
  },
  {
    id: 'speedrun',
    name: '19. Speedrun Walkthrough',
    whyItWorks: 'Promises maximum density per second for time-strapped viewers.',
    template: (_t, c) => `Everything you actually need for ${c} in 45 rapid-fire seconds`,
  },
  {
    id: 'open-question',
    name: '20. Open Question Loop',
    whyItWorks: 'Prompts immediate mental participation and comment debate.',
    template: (_t, c) => `Wait — does ${c} actually outperform the classic method? Let's check`,
  },
  {
    id: 'listicle-tease',
    name: '21. Ranked Payoff Tease',
    whyItWorks: 'Numbered structure keeps viewers watching for #1.',
    template: (_t, c) => `3 ${c} upgrades ranked — and #1 saves hours every single week`,
  },
];

export async function generate21FormulaScriptPlan(params: {
  topic: string;
  format: 'shorts' | 'long-form';
  targetDurationSec?: number;
  nicheAngle?: string;
  retentionAdvice?: string;
  useAi?: boolean;
}): Promise<ScriptLabPlan> {
  const topic = params.topic.trim();
  if (topic.length < 4) {
    throw new Error('Enter a clear video topic or outlier angle (at least 4 characters).');
  }
  const format = params.format === 'long-form' ? 'long-form' : 'shorts';
  const targetDurationSec =
    params.targetDurationSec && params.targetDurationSec >= 15
      ? params.targetDurationSec
      : format === 'shorts'
      ? 45
      : 480;

  const cleanTopic = topic.replace(/[.!?]+$/g, '').slice(0, 80);

  let hookVariants: HookFormulaVariant[] = HOOK_FORMULAS_21.map((f) => {
    const hookText = f.template(topic, cleanTopic);
    const evalRes = evaluateOpeningHook({
      title: topic,
      hookHeadline: hookText,
      openingTranscriptText: hookText,
    });
    return {
      formulaId: f.id,
      formulaName: f.name,
      hookText,
      score: evalRes.score,
      grade: evalRes.grade,
      strengths: evalRes.strengths,
      whyItWorks: f.whyItWorks,
    };
  });

  let recommendedTitle = `${cleanTopic}: What Actually Moves the Needle`;
  let beats: ScriptBeat[] =
    format === 'shorts'
      ? [
          {
            beatIndex: 1,
            section: 'hook',
            timeWindow: '0:00–0:04',
            spokenLine: '',
            visualCue: 'Tight close-up or high-contrast visual proof + 4-word top banner.',
            editingNote: 'Cut dead air immediately before syllable 1; punch-in 108% zoom.',
          },
          {
            beatIndex: 2,
            section: 'setup',
            timeWindow: '0:04–0:14',
            spokenLine: `Most creators burn hours on "${cleanTopic}" because they optimize the wrong part first.`,
            visualCue: 'Split-screen comparison showing common flat baseline vs target state.',
            editingNote: 'Jump cut every pause >0.35s; rhythmic 2-4 word captions.',
          },
          {
            beatIndex: 3,
            section: 'escalation',
            timeWindow: '0:14–0:32',
            spokenLine: params.nicheAngle
              ? `Here is the exact shift behind the breakout outlier: ${params.nicheAngle}`
              : `Here is the exact 2-step adjustment that fixes the drop-off immediately.`,
            visualCue: 'Step-by-step screen capture or concrete B-roll demonstration.',
            editingNote: 'Pattern interrupt at 0:18 (angle/framing switch + subtle SFX accent).',
          },
          {
            beatIndex: 4,
            section: 'payoff',
            timeWindow: '0:32–0:41',
            spokenLine: `Once those two pieces lock together, viewers actually stay through the reveal instead of swiping at second 8.`,
            visualCue: 'Final result metric / before-after reveal with clean caption highlight.',
            editingNote: 'Hold reaction 1.2s without rushed cut.',
          },
          {
            beatIndex: 5,
            section: 'cta',
            timeWindow: '0:41–0:45',
            spokenLine: `Test this on your very next upload and tell me which step gave the biggest lift.`,
            visualCue: 'Loop back visually to opening frame for seamless Shorts replay.',
            editingNote: 'Keep CTA under 4s so completion rate stays high.',
          },
        ]
      : [
          {
            beatIndex: 1,
            section: 'hook',
            timeWindow: '0:00–0:30',
            spokenLine: '',
            visualCue: 'Cold open visual stakes + concise 3-word thumbnail companion title.',
            editingNote: 'Target >72% 30-second retention; zero channel intro logos.',
          },
          {
            beatIndex: 2,
            section: 'setup',
            timeWindow: '0:30–1:45',
            spokenLine: `Why "${cleanTopic}" feels harder than it looks — and the single root bottleneck holding performance back.`,
            visualCue: 'Clean visual timeline diagram + real data points.',
            editingNote: 'Trim pauses; introduce open question loop for Act 2.',
          },
          {
            beatIndex: 3,
            section: 'escalation',
            timeWindow: '1:45–5:30',
            spokenLine: `Breaking down the 3 core mechanics step by step${params.nicheAngle ? ` (${params.nicheAngle})` : ''}.`,
            visualCue: 'Alternating B-roll, screen evidence, and annotated key moments.',
            editingNote: 'Insert visual reset / mini-cliffhanger every 90 seconds.',
          },
          {
            beatIndex: 4,
            section: 'payoff',
            timeWindow: '5:30–7:15',
            spokenLine: `Side-by-side final comparison showing the complete before/after transformation and repeatability.`,
            visualCue: 'Full summary matrix + concrete result showcase.',
            editingNote: 'Deliver clear emotional & practical resolution.',
          },
          {
            beatIndex: 5,
            section: 'cta',
            timeWindow: '7:15–8:00',
            spokenLine: `Put this checklist into play on your next video and jump into the next breakdown right here.`,
            visualCue: 'Direct verbal bridge to next relevant video (end screen card).',
            editingNote: 'Bridge naturally without saying "thanks for watching".',
          },
        ];

  let usedAi = false;
  if (params.useAi && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getGeminiClient();
      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: `You are a YouTube Script Strategist using yt-script (21 hook formulas).
Topic: "${topic}"
Format: ${format} (target ~${targetDurationSec}s)
${params.nicheAngle ? `Winning Niche Angle: ${params.nicheAngle}` : ''}
${params.retentionAdvice ? `Retention Feedback to Fix: ${params.retentionAdvice}` : ''}

Produce:
1. recommendedTitle: crisp <55 char YouTube title.
2. top8Hooks: 8 sharp, natural spoken opening hooks mapped to formulaIds from: ${HOOK_FORMULAS_21.slice(0, 10).map((f) => f.id).join(', ')} (3-14 words each, high curiosity/stakes, zero fluff).
3. beats: 5 production beats (hook, setup, escalation, payoff, cta) with spokenLine, visualCue, editingNote.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  recommendedTitle: { type: Type.STRING },
                  top8Hooks: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        formulaId: { type: Type.STRING },
                        hookText: { type: Type.STRING },
                      },
                      required: ['formulaId', 'hookText'],
                    },
                  },
                  beats: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        section: { type: Type.STRING },
                        timeWindow: { type: Type.STRING },
                        spokenLine: { type: Type.STRING },
                        visualCue: { type: Type.STRING },
                        editingNote: { type: Type.STRING },
                      },
                      required: ['section', 'timeWindow', 'spokenLine', 'visualCue', 'editingNote'],
                    },
                  },
                },
                required: ['recommendedTitle', 'top8Hooks', 'beats'],
              },
            },
          }),
        'growth-script-lab',
        { recoveryRounds: 1, roundDelayMs: 1200 }
      );
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        recommendedTitle?: string;
        top8Hooks?: Array<{ formulaId: string; hookText: string }>;
        beats?: Array<{
          section: string;
          timeWindow: string;
          spokenLine: string;
          visualCue: string;
          editingNote: string;
        }>;
      };
      if (parsed.recommendedTitle?.trim()) {
        recommendedTitle = parsed.recommendedTitle.trim().slice(0, 72);
      }
      if (Array.isArray(parsed.top8Hooks) && parsed.top8Hooks.length > 0) {
        const aiHookMap = new Map(
          parsed.top8Hooks.map((h) => [h.formulaId, h.hookText.trim()])
        );
        hookVariants = hookVariants.map((hv) => {
          const override = aiHookMap.get(hv.formulaId);
          if (!override) return hv;
          const reScored = evaluateOpeningHook({
            title: recommendedTitle,
            hookHeadline: override,
            openingTranscriptText: override,
          });
          return {
            ...hv,
            hookText: override,
            score: reScored.score,
            grade: reScored.grade,
            strengths: reScored.strengths,
          };
        });
      }
      if (Array.isArray(parsed.beats) && parsed.beats.length >= 3) {
        const validSections = new Set(['hook', 'setup', 'escalation', 'payoff', 'cta']);
        beats = parsed.beats.slice(0, 6).map((b, idx) => ({
          beatIndex: idx + 1,
          section: (validSections.has(b.section)
            ? b.section
            : idx === 0
            ? 'hook'
            : idx === parsed.beats!.length - 1
            ? 'cta'
            : 'escalation') as ScriptBeat['section'],
          timeWindow: b.timeWindow || `Beat ${idx + 1}`,
          spokenLine: b.spokenLine || '',
          visualCue: b.visualCue || '',
          editingNote: b.editingNote || '',
        }));
      }
      usedAi = true;
    } catch {
      usedAi = false;
    }
  }

  hookVariants.sort((a, b) => b.score - a.score);
  const topHook = hookVariants[0];
  if (beats[0] && !beats[0].spokenLine.trim()) {
    beats[0].spokenLine = topHook.hookText;
  }

  const fullScriptText = beats
    .map(
      (b) =>
        `[${b.section.toUpperCase()} · ${b.timeWindow}]\nSpoken: ${b.spokenLine}\nVisual: ${b.visualCue}\nEdit: ${b.editingNote}`
    )
    .join('\n\n');

  const longFormPromptSeed = `${recommendedTitle}\n\nOpening Hook (${topHook.formulaName}): "${topHook.hookText}"\n\nProduction Structure:\n${beats
    .map((b) => `- ${b.section.toUpperCase()} (${b.timeWindow}): ${b.spokenLine}`)
    .join('\n')}`;

  return {
    generatedAt: new Date().toISOString(),
    topic,
    format,
    targetDurationSec,
    usedAi,
    recommendedTitle,
    topHook,
    hookVariants,
    beats,
    fullScriptText,
    longFormPromptSeed,
  };
}

// ============================================================================
// 4. yt-comment -> 4-Bucket Comment Intelligence & Reply Drafter
// ============================================================================

function classifyCommentDeterministic(text: string): {
  category: CommentCategory;
  sentiment: 'positive' | 'neutral' | 'critical';
  extractedTopic?: string;
  suggestedReply: string;
} {
  const lower = text.toLowerCase();

  if (
    /(\bmake a video\b|\bcan you cover\b|\bnext video\b|\bplease do\b|\bpart 2\b|\btutorial on\b|\bepisode on\b|\bshow us how\b|\bdo one on\b|\bwould love to see\b)/i.test(
      lower
    )
  ) {
    const topicMatch = /(?:about|on|for|cover)\s+([^.!?\n]{4,60})/i.exec(text);
    const extractedTopic = topicMatch?.[1]?.trim() || text.slice(0, 56).trim();
    return {
      category: 'request',
      sentiment: 'positive',
      extractedTopic,
      suggestedReply: `Added "${extractedTopic}" to our upcoming production slate — appreciate the specific request!`,
    };
  }

  if (
    /(\bwrong\b|\bdisagree\b|\bmisleading\b|\bclickbait\b|\btoo fast\b|\baudio\b|\bbad\b|\bdoesn'?t work\b|\boverrated\b|\bwaste\b|\bwhy did you skip\b|\bnoise\b)/i.test(
      lower
    )
  ) {
    return {
      category: 'objection',
      sentiment: 'critical',
      suggestedReply:
        'Fair pushback — appreciate you calling that out directly. Here is the context behind that call, and we will tighten this in the next breakdown.',
    };
  }

  if (
    text.includes('?') ||
    /^(how|what|why|where|which|when|does|can|is there)\b/i.test(lower) ||
    /\bconfused\b|\bwhat tool\b|\bwhich mic\b|\bhow do i\b/i.test(lower)
  ) {
    return {
      category: 'question',
      sentiment: 'neutral',
      extractedTopic: text.replace(/\?+$/, '').slice(0, 64),
      suggestedReply:
        'Great question — the short answer is to lock the setup step first before tuning pacing. Happy to break this down step-by-step in a follow-up Short!',
    };
  }

  return {
    category: 'praise',
    sentiment: 'positive',
    suggestedReply:
      'Thank you! Glad that moment landed cleanly — more focused breakdowns coming right up.',
  };
}

export async function analyzeCommentsAndDraftReplies(params: {
  rawComments: string;
  creatorVoice?: string;
  useAi?: boolean;
}): Promise<CommentIntelligenceReport> {
  const raw = params.rawComments.trim();
  if (!raw) {
    throw new Error('Paste YouTube comments (one per line, or "Author: Comment") to analyze.');
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error('No readable comments found.');
  }

  const parsedItems = lines.slice(0, 80).map((line) => {
    const authorMatch = /^(@?[\w.\-\s]{2,28}):\s+(.+)$/.exec(line);
    if (authorMatch && !/^https?/i.test(authorMatch[1])) {
      return { author: authorMatch[1].trim(), text: authorMatch[2].trim() };
    }
    return { author: undefined, text: line };
  });

  let comments: AnalyzedCommentItem[] = parsedItems.map((item, idx) => {
    const det = classifyCommentDeterministic(item.text);
    return {
      id: `cmt_${idx + 1}_${crypto.randomUUID().slice(0, 5)}`,
      author: item.author,
      text: item.text,
      category: det.category,
      sentiment: det.sentiment,
      extractedTopic: det.extractedTopic,
      suggestedReply: det.suggestedReply,
    };
  });

  let usedAi = false;
  if (params.useAi && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getGeminiClient();
      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: `You are a YouTube Creator Community Strategist (yt-comment).
Creator Voice / Tone: ${params.creatorVoice?.trim() || 'Direct, helpful, concise, grounded'}

Classify each numbered comment into one of exactly 4 categories:
- "question" (viewer confusion or how-to question)
- "request" (video topic request / part 2 demand)
- "objection" (critique, pushback, audio/pacing complaint)
- "praise" (positive feedback / appreciation)

And draft a natural 1-2 sentence reply in the creator's voice.

Comments:
${comments.map((c, i) => `${i + 1}. ${c.text}`).join('\n')}`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  items: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        index: { type: Type.INTEGER },
                        category: { type: Type.STRING },
                        sentiment: { type: Type.STRING },
                        extractedTopic: { type: Type.STRING },
                        suggestedReply: { type: Type.STRING },
                      },
                      required: ['index', 'category', 'sentiment', 'suggestedReply'],
                    },
                  },
                },
                required: ['items'],
              },
            },
          }),
        'growth-comment-intel',
        { recoveryRounds: 1, roundDelayMs: 1200 }
      );
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        items?: Array<{
          index: number;
          category: string;
          sentiment: string;
          extractedTopic?: string;
          suggestedReply: string;
        }>;
      };
      const validCats = new Set(['question', 'request', 'objection', 'praise']);
      const validSents = new Set(['positive', 'neutral', 'critical']);
      if (Array.isArray(parsed.items)) {
        for (const row of parsed.items) {
          const target = comments[row.index - 1];
          if (!target) continue;
          if (validCats.has(row.category)) {
            target.category = row.category as CommentCategory;
          }
          if (validSents.has(row.sentiment)) {
            target.sentiment = row.sentiment as AnalyzedCommentItem['sentiment'];
          }
          if (row.extractedTopic?.trim()) {
            target.extractedTopic = row.extractedTopic.trim();
          }
          if (row.suggestedReply?.trim()) {
            target.suggestedReply = row.suggestedReply.trim();
          }
        }
        usedAi = true;
      }
    } catch {
      usedAi = false;
    }
  }

  const counts: Record<CommentCategory, number> = {
    question: 0,
    request: 0,
    objection: 0,
    praise: 0,
  };
  for (const c of comments) {
    counts[c.category]++;
  }

  const topVideoRequests = comments
    .filter((c) => c.category === 'request')
    .map((c) => c.extractedTopic || c.text)
    .slice(0, 5);
  const topAudienceQuestions = comments
    .filter((c) => c.category === 'question')
    .map((c) => c.extractedTopic || c.text)
    .slice(0, 5);

  let futureVideoIdeas: FutureVideoIdea[] = deriveFutureVideoIdeasDeterministic(
    topAudienceQuestions,
    topVideoRequests
  );

  if (params.useAi && process.env.GEMINI_API_KEY?.trim() && (topAudienceQuestions.length > 0 || topVideoRequests.length > 0)) {
    try {
      const ai = getGeminiClient();
      const ideaInteraction = await withModelFallback(
        ['gemini-helium', 'gemini-4-hydrogen'],
        (model) =>
          ai.interactions.create({
            model,
            store: false,
            system_instruction:
              'You turn recurring viewer questions and requests from YouTube comments into concrete, non-clickbait future video ideas (mixing Shorts and Long-Form where appropriate).',
            input: `Turn these recurring audience comments into up to 4 sharp future video ideas.

Video Requests:
${topVideoRequests.map((r, i) => `${i + 1}. ${r}`).join('\n') || '(none)'}

Audience Questions:
${topAudienceQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n') || '(none)'}

Return title, format ("shorts" or "long-form"), sourceQuestion, hookAngle (1 crisp opening idea), and rationale (why viewers will watch).`,
            generation_config: { thinking_level: 'low' },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  ideas: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        title: { type: 'string' },
                        format: { type: 'string' },
                        sourceQuestion: { type: 'string' },
                        hookAngle: { type: 'string' },
                        rationale: { type: 'string' },
                      },
                      required: ['title', 'format', 'sourceQuestion', 'hookAngle', 'rationale'],
                    },
                  },
                },
                required: ['ideas'],
              },
            },
          }),
        'growth-future-video-ideas',
        { recoveryRounds: 1, roundDelayMs: 1200 }
      );
      const parsedIdeas = JSON.parse((ideaInteraction.output_text ?? '{}').trim()) as {
        ideas?: Array<{
          title?: string;
          format?: string;
          sourceQuestion?: string;
          hookAngle?: string;
          rationale?: string;
        }>;
      };
      if (Array.isArray(parsedIdeas.ideas) && parsedIdeas.ideas.length > 0) {
        futureVideoIdeas = parsedIdeas.ideas
          .filter((it) => it.title?.trim() && it.sourceQuestion?.trim())
          .slice(0, 4)
          .map((it) => ({
            title: String(it.title).trim(),
            format: it.format === 'long-form' ? 'long-form' : 'shorts',
            sourceQuestion: String(it.sourceQuestion).trim(),
            hookAngle: String(it.hookAngle ?? '').trim() || 'Open on the viewer question and answer it immediately.',
            rationale: String(it.rationale ?? '').trim() || 'Directly inspired by audience comments.',
          }));
      }
    } catch {
      // Keep deterministic future video ideas when optional enrichment call fails
    }
  }

  return {
    analyzedAt: new Date().toISOString(),
    usedAi,
    totalCount: comments.length,
    counts,
    topVideoRequests,
    topAudienceQuestions,
    futureVideoIdeas,
    comments,
  };
}

// ============================================================================
// 5. yt-plan -> Capacity-Aware Weekly Publishing Plan
// ============================================================================

export function buildPublishingPlan(params: {
  hoursPerWeek: number;
  shortsPerWeek: number;
  longFormPerMonth: number;
  projects: ProjectRecord[];
  highlights: HighlightRecord[];
  nicheResearch?: NicheResearchReport | null;
  comments?: CommentIntelligenceReport | null;
}): PublishingPlanReport {
  const hoursPerWeek = Math.max(1, Math.min(80, Number(params.hoursPerWeek) || 8));
  const shortsPerWeek = Math.max(0, Math.min(14, Math.round(Number(params.shortsPerWeek) || 3)));
  const longFormPerMonth = Math.max(
    0,
    Math.min(12, Math.round(Number(params.longFormPerMonth) || 2))
  );

  const longPerWeekFloat = longFormPerMonth / 4;
  const estShortHours = 1.25; // Using AI Video Factory automation
  const estLongHours = 4.5;
  const requiredHours = Number(
    (shortsPerWeek * estShortHours + longPerWeekFloat * estLongHours).toFixed(1)
  );

  const capacityStatus: PublishingPlanReport['capacityStatus'] =
    requiredHours > hoursPerWeek * 1.15
      ? 'stretched'
      : requiredHours < hoursPerWeek * 0.65
      ? 'underutilized'
      : 'balanced';

  const unexportedHighlights = params.highlights
    .filter((h) => h.status !== 'exported' && h.status !== 'rejected')
    .sort((a, b) => b.criteriaBreakdown.totalScore - a.criteriaBreakdown.totalScore);

  const topOutliers = params.nicheResearch?.items.filter((i) => i.isOutlier) ?? [];
  const topRequests = params.comments?.topVideoRequests ?? [];
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const slots: ContentCalendarSlot[] = [];

  // Schedule weekly Shorts (prioritizing ready highlights -> repurposing -> new outliers)
  const step = shortsPerWeek > 0 ? Math.max(1, Math.floor(7 / Math.min(7, shortsPerWeek))) : 7;
  for (let i = 0; i < shortsPerWeek; i++) {
    const day = days[(i * step) % 7];
    const hl = unexportedHighlights[i];
    if (hl) {
      slots.push({
        day,
        format: 'repurpose',
        title: hl.title,
        sourceContext: `Ready workspace highlight (${hl.criteriaBreakdown.totalScore}/100 · ${hl.duration.toFixed(0)}s)`,
        estHours: 0.75,
        hookGoal: hl.hookHeadline || 'Open on 2s peak reaction',
        actionPage: 'highlights',
      });
    } else if (topOutliers[i]) {
      slots.push({
        day,
        format: 'short',
        title: topOutliers[i].title,
        sourceContext: `Niche Outlier (${topOutliers[i].outlierMultiplier}x median)`,
        estHours: 1.5,
        hookGoal: topOutliers[i].hookFormula,
        actionPage: 'new-video',
      });
    } else if (topRequests[i]) {
      slots.push({
        day,
        format: 'short',
        title: `Answer: ${topRequests[i]}`,
        sourceContext: 'Audience comment request',
        estHours: 1.25,
        hookGoal: 'Direct Audience Callout',
        actionPage: 'new-video',
      });
    } else {
      const refProject = params.projects[i % Math.max(1, params.projects.length)];
      slots.push({
        day,
        format: 'short',
        title: refProject
          ? `Repurpose clip from "${refProject.title}"`
          : `Short #${i + 1}: High-Stakes Hook Test`,
        sourceContext: refProject ? 'Existing workspace video' : 'Fresh Short slot',
        estHours: 1.25,
        hookGoal: 'Curiosity Gap (3–6 word banner)',
        actionPage: 'new-video',
      });
    }
  }

  // Add Long-Form Anchor slot if monthly quota > 0
  if (longFormPerMonth > 0) {
    const anchorTitle =
      topOutliers[0]?.title ||
      topRequests[0] ||
      (params.projects[0]?.title
        ? `Deep-Dive Follow-Up: ${params.projects[0].title}`
        : 'Flagship Long-Form Breakdown');
    slots.push({
      day: 'Friday',
      format: 'long-form',
      title: anchorTitle,
      sourceContext:
        longFormPerMonth >= 4
          ? 'Weekly flagship upload'
          : `Bi-weekly / ${longFormPerMonth}x per month cadence`,
      estHours: Number((longPerWeekFloat * estLongHours).toFixed(1)),
      hookGoal: '30s Cold Open + Validated YouTube Chapters',
      actionPage: 'long-form',
    });
  }

  const weeklyMixSummary =
    capacityStatus === 'stretched'
      ? `Needs ~${requiredHours}h/wk for ${shortsPerWeek} Shorts + ${longFormPerMonth} Long-Form/mo against your ${hoursPerWeek}h budget.Lean on ready Highlights repurposing (${unexportedHighlights.length} queued) to stay sustainable.`
      : `Fits cleanly inside ${hoursPerWeek}h/wk (~${requiredHours}h/wk estimated): ${shortsPerWeek} Shorts/wk + ${longFormPerMonth} Long-Form/mo with ${unexportedHighlights.length} ready workspace highlights available.`;

  return {
    generatedAt: new Date().toISOString(),
    hoursPerWeek,
    shortsPerWeek,
    longFormPerMonth,
    totalAllocatedHours: requiredHours,
    capacityStatus,
    weeklyMixSummary,
    slots,
  };
}

// ============================================================================
// 6. yt-audit -> Single-Bottleneck Focused Channel Audit
// ============================================================================

export function parseAuditVideosText(rawText: string): ChannelAuditVideoInput[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  if (lines.length === 0) return [];

  const delimiter = lines[0].includes('|')
    ? '|'
    : lines[0].includes('\t')
    ? '\t'
    : ',';
  const firstCells = splitCsvRow(lines[0], delimiter).map((c) => c.toLowerCase());
  const hasHeader = firstCells.some((c) => /(title|views|ctr|retention)/i.test(c));

  const out: ChannelAuditVideoInput[] = [];
  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i], delimiter);
    if (!cells[0]) continue;
    const title = cells[0].trim();
    const views = cells[1] ? parseCompactNumber(cells[1]) : 0;
    const ctrPct = cells[2] ? Number(String(cells[2]).replace(/%/g, '').trim()) : undefined;
    const avgRetentionPct = cells[3]
      ? Number(String(cells[3]).replace(/%/g, '').trim())
      : undefined;
    out.push({
      title,
      views,
      ctrPct: Number.isFinite(ctrPct) ? ctrPct : undefined,
      avgRetentionPct: Number.isFinite(avgRetentionPct) ? avgRetentionPct : undefined,
      format: cells[4]?.trim(),
    });
  }
  return out;
}

export async function runFocusedChannelAudit(params: {
  channelName?: string;
  videosText?: string;
  retentionReport?: RetentionAnalysisReport | null;
  highlights?: HighlightRecord[];
  useAi?: boolean;
}): Promise<ChannelAuditReport> {
  const channelName = params.channelName?.trim() || 'Creator Channel';
  const videos = params.videosText?.trim() ? parseAuditVideosText(params.videosText) : [];
  const highlights = params.highlights ?? [];

  if (videos.length === 0 && !params.retentionReport && highlights.length === 0) {
    throw new Error(
      'Provide recent video rows (Title | Views | CTR% | Retention%) or analyze a retention curve / workspace highlight first.'
    );
  }

  const medianViews = computeMedian(videos.map((v) => v.views));
  const ctrVals = videos.map((v) => v.ctrPct).filter((v): v is number => v !== undefined);
  const retVals = videos.map((v) => v.avgRetentionPct).filter((v): v is number => v !== undefined);

  const avgCtrPct = ctrVals.length > 0 ? Number((ctrVals.reduce((a, b) => a + b, 0) / ctrVals.length).toFixed(1)) : null;
  const avgRetentionPct =
    retVals.length > 0
      ? Number((retVals.reduce((a, b) => a + b, 0) / retVals.length).toFixed(1))
      : params.retentionReport?.avgRetentionPct ?? null;
  const hook30sRetentionPct = params.retentionReport?.hook30sRetentionPct ?? null;

  const evaluatedTitles =
    videos.length > 0
      ? videos.map((v) => evaluateOpeningHook({ title: v.title }))
      : highlights.map((h) =>
          evaluateOpeningHook({ title: h.title, hookHeadline: h.hookHeadline })
        );
  const weakHookCount = evaluatedTitles.filter((e) => e.score < 70).length;
  const lowHookSharePct =
    evaluatedTitles.length > 0
      ? Math.round((weakHookCount / evaluatedTitles.length) * 100)
      : null;

  // Score each of the 4 possible channel bottlenecks and pick ONE decisive winner
  const scores: Record<ChannelBottleneck, number> = {
    'Opening Hook & Packaging': 0,
    '30s Retention Leak': 0,
    'Mid-Video Pacing & Dead Air': 0,
    'Publishing Consistency & Format Focus': 0,
  };

  if (avgCtrPct !== null && avgCtrPct < 4.5) scores['Opening Hook & Packaging'] += (5.5 - avgCtrPct) * 20;
  if (lowHookSharePct !== null && lowHookSharePct >= 40) scores['Opening Hook & Packaging'] += lowHookSharePct * 0.6;

  if (hook30sRetentionPct !== null && hook30sRetentionPct < 68) {
    scores['30s Retention Leak'] += (75 - hook30sRetentionPct) * 2.2;
  }
  if (params.retentionReport && params.retentionReport.openingLeakPct >= 20) {
    scores['30s Retention Leak'] += params.retentionReport.openingLeakPct;
  }

  if (avgRetentionPct !== null && avgRetentionPct < 46) {
    scores['Mid-Video Pacing & Dead Air'] += (55 - avgRetentionPct) * 1.9;
  }
  if (params.retentionReport && params.retentionReport.dropOffs.length >= 2) {
    scores['Mid-Video Pacing & Dead Air'] += params.retentionReport.dropOffs.length * 10;
  }

  if (videos.length > 0 && videos.length < 4) {
    scores['Publishing Consistency & Format Focus'] += 25;
  }
  const uniqueFormats = new Set(videos.map((v) => v.format).filter(Boolean));
  if (uniqueFormats.size >= 3) {
    scores['Publishing Consistency & Format Focus'] += 20;
  }

  const ranked = (Object.entries(scores) as Array<[ChannelBottleneck, number]>).sort(
    (a, b) => b[1] - a[1]
  );
  const [primaryBottleneck, topScore] = ranked[0];
  const bottleneckScore = Math.min(99, Math.max(20, Math.round(topScore || 35)));
  const severity: ChannelAuditReport['severity'] =
    bottleneckScore >= 65 ? 'high' : bottleneckScore >= 40 ? 'medium' : 'low';

  const defaultPlanMap: Record<
    ChannelBottleneck,
    { diagnosis: string; actions: string[]; directive: string }
  > = {
    'Opening Hook & Packaging': {
      diagnosis: `Viewers are not clicking or locking into the premise fast enough (${avgCtrPct !== null ? `avg CTR ${avgCtrPct}%` : `${lowHookSharePct ?? 0}% titles scored <70 on hook evaluation`}).`,
      actions: [
        'Run every title + cover banner through Title/Cover Duplication Check so thumbnail text adds tension instead of repeating the title.',
        'Upgrade opening hooks with the 21-Formula Script Lab (prioritize Curiosity Gap or High-Stakes Proof).',
        'Render 3 A/B Hook Variants on your top highlight and standardize on S/A-grade openers.',
      ],
      directive:
        'Next upload focus: pair a <52-char curiosity title with 2–4 complementary cover words and an instant 2-second visual hook.',
    },
    '30s Retention Leak': {
      diagnosis: `The intro is losing viewers before the main story engages (${hook30sRetentionPct !== null ? `30s hold ${hook30sRetentionPct}%` : 'steep early drop detected'}).`,
      actions: [
        'Eliminate verbal preambles ("So guys today...") and cut straight to the highest-energy reaction or proof frame.',
        'Use the EDL editor to trim intro pauses and lock a 3–6 word Hook Banner across the first 2.5 seconds.',
        'Match visual scene pacing to match the promise in the title within 5 seconds.',
      ],
      directive:
        'Next upload focus: open in-media-res at peak stakes in frame 1 and deliver the title promise within 10 seconds.',
    },
    'Mid-Video Pacing & Dead Air': {
      diagnosis: `Viewers click and survive the intro, but drift out mid-video (${avgRetentionPct !== null ? `avg retention ${avgRetentionPct}%` : 'multiple mid-video cliffs'}).`,
      actions: [
        'Enable Tight Dead-Air Removal + Smart Zoom punches in Clip Editor EDL on all speaking sections.',
        'Insert a B-roll / framing switch (e.g. Split-Screen or Dual Focus) every 4–6 seconds during explanations.',
        'Cut any tangent segment that does not escalate the central payoff.',
      ],
      directive:
        'Next upload focus: strip every pause >0.35s and add rhythmic visual shifts before every explanation.',
    },
    'Publishing Consistency & Format Focus': {
      diagnosis:
        'Topic/format scatter or low cadence is preventing audience expectations from compounding.',
      actions: [
        'Lock a realistic weekly mix in the Content Planner targeting 1 core audience persona.',
        'Replicate your top 1.5x+ channel-relative outlier format twice before testing a new format.',
        'Repurpose existing workspace highlights into steady Shorts between flagship long-form drops.',
      ],
      directive:
        'Next upload focus: double down on your highest channel-relative outlier format for the next 3 consecutive uploads.',
    },
  };

  let chosen = defaultPlanMap[primaryBottleneck];
  let usedAi = false;

  if (params.useAi && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getGeminiClient();
      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: `You are a disciplined YouTube Channel Auditor (yt-audit). Rule: identify ONLY ONE highest-leverage bottleneck and give 3 concrete studio actions—never a noisy laundry list.
Channel: ${channelName}
Detected Primary Bottleneck: ${primaryBottleneck}
Metrics: medianViews=${Math.round(medianViews)}, avgCtr=${avgCtrPct ?? 'n/a'}%, avgRetention=${avgRetentionPct ?? 'n/a'}%, hook30s=${hook30sRetentionPct ?? 'n/a'}%, weakHookShare=${lowHookSharePct ?? 'n/a'}%
Sample Videos:
${videos.slice(0, 8).map((v) => `- ${v.title} (${v.views} views, CTR ${v.ctrPct ?? '?'}%, Ret ${v.avgRetentionPct ?? '?'}%)`).join('\n')}

Write:
1. diagnosis (2 sharp sentences citing the exact numbers)
2. prioritizedActions (exactly 3 concrete steps)
3. nextClipDirective (1 crisp production directive for the next video)`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  diagnosis: { type: Type.STRING },
                  prioritizedActions: { type: Type.ARRAY, items: { type: Type.STRING } },
                  nextClipDirective: { type: Type.STRING },
                },
                required: ['diagnosis', 'prioritizedActions', 'nextClipDirective'],
              },
            },
          }),
        'growth-channel-audit',
        { recoveryRounds: 1, roundDelayMs: 1200 }
      );
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        diagnosis?: string;
        prioritizedActions?: string[];
        nextClipDirective?: string;
      };
      if (parsed.diagnosis && Array.isArray(parsed.prioritizedActions) && parsed.prioritizedActions.length > 0) {
        chosen = {
          diagnosis: parsed.diagnosis.trim(),
          actions: parsed.prioritizedActions.slice(0, 3).map((s) => s.trim()),
          directive: (parsed.nextClipDirective || chosen.directive).trim(),
        };
        usedAi = true;
      }
    } catch {
      usedAi = false;
    }
  }

  return {
    auditedAt: new Date().toISOString(),
    channelName,
    usedAi,
    primaryBottleneck,
    bottleneckScore,
    severity,
    diagnosis: chosen.diagnosis,
    metricSummary: {
      videoCount: videos.length,
      medianViews: Math.round(medianViews),
      avgCtrPct,
      avgRetentionPct,
      hook30sRetentionPct,
      lowHookSharePct,
    },
    prioritizedActions: chosen.actions,
    nextClipDirective: chosen.directive,
  };
}
