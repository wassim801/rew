import { AlertCircle, Check, Copy, Download, FileJson, FileText, FolderOpen, Image as ImageIcon, Loader2, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ExportRecord } from '../types/studio';
import { downloadFileSafely } from '../utils/downloadFile';
import { formatBytes, formatDuration, isArabicText } from '../utils/format';

interface ExportLibraryPageProps {
  exportsList: ExportRecord[];
}

export function ExportLibraryPage({ exportsList }: ExportLibraryPageProps) {
  const [projectFilter, setProjectFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [platformTab, setPlatformTab] = useState<
    Record<string, 'tiktok' | 'reels' | 'shorts' | 'x' | 'facebook'>
  >({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    exportsList.forEach((e) => map.set(e.projectId, e.projectTitle));
    return Array.from(map.entries());
  }, [exportsList]);

  const categoryOptions = useMemo(() => {
    const map = new Map<string, string>();
    exportsList.forEach((e) => map.set(e.categoryId, e.categoryName));
    return Array.from(map.entries());
  }, [exportsList]);

  const filtered = exportsList.filter((exp) => {
    if (projectFilter !== 'all' && exp.projectId !== projectFilter) return false;
    if (categoryFilter !== 'all' && exp.categoryId !== categoryFilter) return false;
    return true;
  });

  const handleCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-slate-50">
            Export Library
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Local H.264 MP4 + AAC exports organized by project and category, paired with custom 9:16 cover JPGs and social copy.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All Projects</option>
            {projectOptions.map(([id, title]) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All Categories</option>
            {categoryOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          {projectOptions.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                const targetProjectId =
                  projectFilter !== 'all' ? projectFilter : projectOptions[0][0];
                setDownloadingKey(`report-${targetProjectId}`);
                setDownloadError(null);
                try {
                  await downloadFileSafely(
                    `/api/projects/${encodeURIComponent(targetProjectId)}/production-report/download?format=md`,
                    `${targetProjectId}-production-report.md`
                  );
                } catch (err) {
                  setDownloadError(
                    err instanceof Error ? err.message : 'Failed to download production report.'
                  );
                } finally {
                  setDownloadingKey(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
              title="Download full Markdown Production Report for selected or latest project"
            >
              <FileText className="h-3.5 w-3.5 text-blue-400" />
              <span>Production Report (.md)</span>
            </button>
          )}
        </div>
      </div>

      {downloadError && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{downloadError}</span>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111827] px-6 py-16 text-center">
          <FolderOpen className="mx-auto h-10 w-10 text-slate-600" />
          <h3 className="mt-4 text-base font-medium text-slate-200">No Exported Clips Yet</h3>
          <p className="mt-1 text-sm text-slate-400">
            Approve and export highlights from AI Highlights or Clip Preview & Editor to build your local export library.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {filtered.map((exp) => {
            const rawTab = platformTab[exp.id] ?? 'tiktok';
            const activeTab =
              (rawTab === 'x' && !exp.platforms.x) ||
              (rawTab === 'facebook' && !exp.platforms.facebook)
                ? 'tiktok'
                : rawTab;
            const copyObj =
              (activeTab === 'x'
                ? exp.platforms.x
                : activeTab === 'facebook'
                ? exp.platforms.facebook
                : exp.platforms[activeTab]) ?? exp.platforms.tiktok;
            const fullSocialText = `${copyObj.title}\n\n${copyObj.description}\n\n${copyObj.hashtags.join(' ')}`;
            const rtl = isArabicText(copyObj.title) || isArabicText(copyObj.description);
            const exportTabs: Array<readonly ['tiktok' | 'reels' | 'shorts' | 'x' | 'facebook', string]> = [
              ['tiktok', 'TikTok'],
              ['reels', 'Instagram Reels'],
              ['shorts', 'YouTube Shorts'],
              ...(exp.platforms.facebook ? ([['facebook', 'Facebook Reels']] as const) : []),
              ...(exp.platforms.x ? ([['x', 'X']] as const) : []),
            ];

            return (
              <article
                key={exp.id}
                className="grid gap-6 rounded-xl border border-slate-800 bg-[#111827] p-6 lg:grid-cols-12"
              >
                <div className="lg:col-span-3 flex justify-center">
                  <div className="w-44 aspect-[9/16] overflow-hidden rounded-xl border border-slate-700 bg-black">
                    <video
                      src={exp.videoUrl}
                      poster={exp.thumbnailUrl || undefined}
                      preload="metadata"
                      controls
                      playsInline
                      className="h-full w-full object-cover"
                    />
                  </div>
                </div>

                <div className="lg:col-span-9 flex flex-col justify-between space-y-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="text-xs text-slate-400">
                        <span className="text-blue-400 font-medium">{exp.categoryName}</span>
                        {' · '}
                        <span>{exp.projectTitle}</span>
                        {' · '}
                        <span>{exp.editingProfile}</span>
                        {exp.complianceAudit && (
                          <>
                            {' · '}
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                exp.complianceAudit.passed ? 'text-emerald-400' : 'text-amber-400'
                              }`}
                            >
                              <ShieldCheck className="h-3 w-3" />
                              Compliance {exp.complianceAudit.score}/100
                            </span>
                          </>
                        )}
                      </p>
                      <h3 className="mt-1 text-lg font-semibold text-slate-50">{exp.clipTitle}</h3>
                      <p className="mt-1 font-mono text-xs tabular-nums text-slate-400">
                        {exp.resolution} · {formatDuration(exp.duration)} · {formatBytes(exp.fileSize)} ·{' '}
                        {exp.outputDir}
                      </p>
                      {exp.complianceAudit?.summary && (
                        <p className="mt-1 text-xs text-slate-400">{exp.complianceAudit.summary}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={downloadingKey === `${exp.id}-mp4`}
                        onClick={async () => {
                          setDownloadingKey(`${exp.id}-mp4`);
                          setDownloadError(null);
                          try {
                            await downloadFileSafely(exp.videoUrl, `${exp.highlightId}.mp4`);
                          } catch (err) {
                            setDownloadError(
                              err instanceof Error ? err.message : 'Failed to download MP4.'
                            );
                          } finally {
                            setDownloadingKey(null);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
                      >
                        {downloadingKey === `${exp.id}-mp4` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {downloadingKey === `${exp.id}-mp4` ? 'Downloading...' : 'Download MP4'}
                        </span>
                      </button>
                      {exp.thumbnailUrl && (
                        <button
                          type="button"
                          disabled={downloadingKey === `${exp.id}-jpg`}
                          onClick={async () => {
                            setDownloadingKey(`${exp.id}-jpg`);
                            setDownloadError(null);
                            try {
                              await downloadFileSafely(
                                exp.thumbnailUrl!,
                                `${exp.highlightId}-cover.jpg`
                              );
                            } catch (err) {
                              setDownloadError(
                                err instanceof Error ? err.message : 'Failed to download Cover JPG.'
                              );
                            } finally {
                              setDownloadingKey(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          {downloadingKey === `${exp.id}-jpg` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5" />
                          )}
                          <span>Cover JPG</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={downloadingKey === `${exp.id}-json`}
                        onClick={async () => {
                          setDownloadingKey(`${exp.id}-json`);
                          setDownloadError(null);
                          try {
                            await downloadFileSafely(
                              exp.metadataJsonUrl,
                              `${exp.highlightId}-metadata.json`
                            );
                          } catch (err) {
                            setDownloadError(
                              err instanceof Error
                                ? err.message
                                : 'Failed to download Metadata JSON.'
                            );
                          } finally {
                            setDownloadingKey(null);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        {downloadingKey === `${exp.id}-json` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileJson className="h-3.5 w-3.5" />
                        )}
                        <span>Metadata JSON</span>
                      </button>
                    </div>
                  </div>

                  {/* Platform Social Copy */}
                  <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 rounded-md bg-slate-900 p-0.5 border border-slate-800">
                        {exportTabs.map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() =>
                              setPlatformTab((prev) => ({ ...prev, [exp.id]: key }))
                            }
                            className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                              activeTab === key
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
                        onClick={() => handleCopy(`${exp.id}_${activeTab}`, fullSocialText)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                      >
                        {copiedId === `${exp.id}_${activeTab}` ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy Caption & Tags</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div dir={rtl ? 'rtl' : 'ltr'} className="space-y-1.5 text-sm">
                      <p className="font-semibold text-slate-100">{copyObj.title}</p>
                      <p className="whitespace-pre-line text-xs leading-relaxed text-slate-300">{copyObj.description}</p>
                      <p className="text-xs text-blue-400">{copyObj.hashtags.join(' ')}</p>
                    </div>

                    {((exp.seoQueries && exp.seoQueries.length > 0) ||
                      (exp.seoTags && exp.seoTags.length > 0)) && (
                      <div className="border-t border-slate-800 pt-3 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="space-y-1 text-[11px] text-slate-400">
                          {exp.seoQueries && exp.seoQueries.length > 0 && (
                            <p>
                              <span className="font-medium text-slate-300">Search Queries:</span>{' '}
                              {exp.seoQueries.join(' · ')}
                            </p>
                          )}
                          {exp.seoTags && exp.seoTags.length > 0 && (
                            <p>
                              <span className="font-medium text-slate-300">YouTube Tags:</span>{' '}
                              {exp.seoTags.join(', ')}
                            </p>
                          )}
                        </div>
                        {exp.seoTags && exp.seoTags.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleCopy(`${exp.id}_seo`, exp.seoTags!.join(', '))}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 shrink-0"
                          >
                            <Copy className="h-3 w-3" />
                            <span>{copiedId === `${exp.id}_seo` ? 'Copied Tags' : 'Copy SEO Tags'}</span>
                          </button>
                        )}
                      </div>
                    )}

                    {exp.commentStrategy && (
                      <div className="border-t border-slate-800 pt-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-blue-300">
                            Pinned Comment Strategy
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(`${exp.id}_pinned`, exp.commentStrategy!.pinnedComment)
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 shrink-0"
                          >
                            <Copy className="h-3 w-3" />
                            <span>
                              {copiedId === `${exp.id}_pinned` ? 'Copied Pinned' : 'Copy Pinned'}
                            </span>
                          </button>
                        </div>
                        <p className="text-xs text-slate-200 leading-relaxed">
                          &ldquo;{exp.commentStrategy.pinnedComment}&rdquo;
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
