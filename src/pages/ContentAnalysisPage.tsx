import { ArrowRight, RefreshCw, Save, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  CategoryConfig,
  EditingProfileId,
  EditingProfileSpec,
  ProjectRecord,
} from '../types/studio';
import { formatBytes, formatDuration, formatTimecode, isArabicText } from '../utils/format';
import type { StudioPage } from '../components/Sidebar';

interface ContentAnalysisPageProps {
  project: ProjectRecord | null;
  categories: CategoryConfig[];
  editingProfiles: EditingProfileSpec[];
  onOverrideAnalysis: (
    projectId: string,
    primaryCategoryId: string,
    recommendedProfile: EditingProfileId,
    brief?: string
  ) => Promise<void>;
  onReanalyzeHighlights: (projectId: string) => Promise<void>;
  onRetryProject: (projectId: string) => Promise<void>;
  onNavigate: (page: StudioPage) => void;
}

export function ContentAnalysisPage({
  project,
  categories,
  editingProfiles,
  onOverrideAnalysis,
  onReanalyzeHighlights,
  onRetryProject,
  onNavigate,
}: ContentAnalysisPageProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedProfile, setSelectedProfile] = useState<EditingProfileId>('Minimal');
  const [editedBrief, setEditedBrief] = useState('');
  const [saving, setSaving] = useState(false);
  const [rescoring, setRescoring] = useState(false);

  useEffect(() => {
    if (project?.analysis) {
      setSelectedCategoryId(project.analysis.primaryCategoryId);
      setSelectedProfile(project.analysis.recommendedProfile);
    }
    setEditedBrief(project?.brief ?? '');
  }, [
    project?.id,
    project?.brief,
    project?.analysis?.primaryCategoryId,
    project?.analysis?.recommendedProfile,
  ]);

  if (!project) {
    return (
      <div className="mx-auto max-w-4xl p-8 text-center">
        <h2 className="text-xl font-semibold text-slate-100">No Active Project Selected</h2>
        <p className="mt-2 text-sm text-slate-400">
          Import or select a video project to review its AI content understanding and transcript.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('new-video')}
          className="mt-5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          Go to New Video
        </button>
      </div>
    );
  }

  if (project.status === 'processing' || !project.analysis) {
    return (
      <div className="mx-auto max-w-4xl p-8">
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">{project.title}</h2>
              <p className={`mt-1 text-sm ${project.status === 'error' ? 'text-rose-300' : 'text-slate-400'}`}>
                {project.status === 'error'
                  ? `Pipeline error: ${project.errorMessage}`
                  : project.stageMessage || 'Analyzing video content...'}
              </p>
            </div>
            {project.status === 'error' && (
              <button
                type="button"
                onClick={() => onRetryProject(project.id)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry Pipeline</span>
              </button>
            )}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${project.status === 'error' ? 'bg-rose-500' : 'bg-blue-500'}`}
              style={{ width: `${project.stageProgress}%` }}
            />
          </div>
        </div>
      </div>
    );
  }

  const { analysis, metadata, scenes, transcript } = project;
  const briefPlan = analysis.briefPlan;
  const quickBriefPresets = [
    {
      label: 'Gaming Split-Screen',
      text: 'Create a Viral Gaming Split-Screen Short with streamer facecam on top, gameplay on bottom, dynamic white-and-yellow subtitles, fast-paced editing, and a strong opening hook. No blurred backgrounds or generic gaming templates.',
    },
    {
      label: 'Brand & @Tags',
      text: 'NO RAW REPOSTS: Mix & match across clips into 5+ viral edits. Show the product clearly in EVERY clip, keep voice natural (never alter speed/pitch), use tight jump cuts, and tag @brand on TikTok & Instagram Reels with #BrandCampaign.',
    },
    {
      label: 'Split / PiP Reaction',
      text: 'Prioritize dual reactions and product reveals using split-screen or picture-in-picture focus, energetic zoom punches, and bold karaoke captions.',
    },
    {
      label: 'Clean Edu / Slides',
      text: 'Extract complete 20-45s actionable steps, keep slides uncropped (fit-blur), clean subtitles, and calm background groove.',
    },
  ];

  const handleSaveOverride = async () => {
    setSaving(true);
    try {
      await onOverrideAnalysis(project.id, selectedCategoryId, selectedProfile, editedBrief);
    } finally {
      setSaving(false);
    }
  };

  const handleRescore = async () => {
    setRescoring(true);
    try {
      await onOverrideAnalysis(project.id, selectedCategoryId, selectedProfile, editedBrief);
      await onReanalyzeHighlights(project.id);
      onNavigate('highlights');
    } finally {
      setRescoring(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-blue-400">
            {analysis.detectedLanguage} · {analysis.videoFormat}
            {analysis.isMixedContent ? ' · Mixed-Category Content' : ''}
            {analysis.userOverriddenCategory ? ' · Manually Verified' : ''}
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight text-slate-50">
            {project.title}
          </h2>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('highlights')}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 whitespace-nowrap shrink-0"
        >
          <span>Review AI Highlights</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* Classification & Technical Specs */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Automatic Category Detection
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Multi-label classification across transcript, speaker dynamics, and visual keyframes.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <span className="text-xs text-slate-400">Primary Category</span>
              <p className="mt-1 text-sm font-semibold text-slate-100">
                {analysis.primaryCategoryName}
              </p>
            </div>
            <div>
              <span className="text-xs text-slate-400">Recommended Editing Profile</span>
              <p className="mt-1 text-sm font-semibold text-blue-400">
                {analysis.recommendedProfile}
              </p>
            </div>
            <div>
              <span className="text-xs text-slate-400">Target Audience</span>
              <p className="mt-1 text-sm text-slate-200">{analysis.targetAudience}</p>
            </div>
            <div>
              <span className="text-xs text-slate-400">Emotional & Structural Arc</span>
              <p className="mt-1 text-sm text-slate-200">{analysis.emotionalArc}</p>
            </div>
          </div>

          {analysis.secondaryCategories.length > 0 && (
            <div className="border-t border-slate-800 pt-4 space-y-2.5">
              <h4 className="text-xs font-medium text-slate-300">
                Secondary & Overlapping Categories
              </h4>
              <div className="divide-y divide-slate-800/80">
                {Array.from(
                  analysis.secondaryCategories
                    .reduce((map, sc) => {
                      const prev = map.get(sc.categoryId);
                      if (!prev) {
                        map.set(sc.categoryId, { ...sc });
                      } else {
                        prev.confidence = Math.max(prev.confidence, sc.confidence);
                        if (sc.rationale && !prev.rationale?.includes(sc.rationale)) {
                          prev.rationale = prev.rationale
                            ? `${prev.rationale} ${sc.rationale}`
                            : sc.rationale;
                        }
                      }
                      return map;
                    }, new Map<string, (typeof analysis.secondaryCategories)[number]>())
                    .values()
                ).map((sc, idx) => (
                  <div key={`${sc.categoryId}-${idx}`} className="py-2 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-200">{sc.categoryName}</span>
                      <span className="font-mono tabular-nums text-slate-400">
                        {sc.confidence > 0 && sc.confidence <= 1
                          ? sc.confidence * 100
                          : sc.confidence}
                        % match
                      </span>
                    </div>
                    {sc.rationale && (
                      <p className="mt-0.5 text-xs text-slate-400">{sc.rationale}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-slate-800 pt-4 space-y-3">
            {(project.brief || analysis.briefInterpretation || briefPlan) && (
              <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-4 space-y-3 mb-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI Consigne &amp; Campaign Brief Breakdown</span>
                  </span>
                  {briefPlan?.editingDirectives?.preserveVoiceIntegrity && (
                    <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-300">
                      Voice Integrity Locked
                    </span>
                  )}
                </div>

                {project.brief && (
                  <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs text-slate-300 leading-relaxed">
                    <span className="font-medium text-slate-200">Brief Input: </span>
                    {project.brief}
                  </div>
                )}

                {analysis.briefInterpretation && (
                  <p className="text-xs text-slate-200 leading-relaxed">
                    <span className="font-semibold text-emerald-300">AI Strategy: </span>
                    {analysis.briefInterpretation}
                  </p>
                )}

                {briefPlan && (
                  <div className="grid gap-3 pt-1 sm:grid-cols-2 text-xs">
                    {(briefPlan.mustShowOnScreen.length > 0 || briefPlan.mustIncludeTopics.length > 0) && (
                      <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-200">
                          Selection &amp; Visual Requirements
                        </div>
                        {briefPlan.mustShowOnScreen.length > 0 && (
                          <p className="text-[11px] text-slate-300">
                            <span className="text-blue-300 font-medium">Must Show: </span>
                            {briefPlan.mustShowOnScreen.join(' · ')}
                          </p>
                        )}
                        {briefPlan.mustIncludeTopics.length > 0 && (
                          <p className="text-[11px] text-slate-300">
                            <span className="text-blue-300 font-medium">Topics: </span>
                            {briefPlan.mustIncludeTopics.join(' · ')}
                          </p>
                        )}
                      </div>
                    )}

                    {briefPlan.forbiddenRules.length > 0 && (
                      <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-2.5 space-y-1">
                        <div className="text-[11px] font-semibold text-rose-300">
                          Compliance &amp; Forbidden Rules
                        </div>
                        <ul className="space-y-0.5 text-[11px] text-slate-300">
                          {briefPlan.forbiddenRules.map((rule, idx) => (
                            <li key={idx}>• {rule}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 space-y-1">
                      <div className="text-[11px] font-semibold text-slate-200">
                        Auto Editing &amp; Pacing Directives
                      </div>
                      <p className="font-mono text-[11px] text-slate-300 leading-relaxed">
                        Framing: {briefPlan.editingDirectives.preferredCropMode || 'auto'} · Pacing:{' '}
                        {briefPlan.editingDirectives.preferredJumpCutPacing || 'auto'} · Music:{' '}
                        {briefPlan.editingDirectives.preferredBgmVibe || 'auto'} · SFX:{' '}
                        {briefPlan.editingDirectives.preferredSfxMode || 'auto'}
                        {(briefPlan.editingDirectives.targetMinDurationSec ||
                          briefPlan.editingDirectives.targetMaxDurationSec) && (
                          <>
                            {' '}
                            · Length:{' '}
                            {briefPlan.editingDirectives.targetMinDurationSec ?? 15}–
                            {briefPlan.editingDirectives.targetMaxDurationSec ?? 45}s
                          </>
                        )}
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 space-y-1">
                      <div className="text-[11px] font-semibold text-slate-200">
                        Social Tagging &amp; Caption Rules
                      </div>
                      <div className="space-y-0.5 text-[11px] text-slate-300">
                        {briefPlan.socialTags.requiredDisclosureHashtag && (
                          <p>
                            <span className="text-slate-400">FTC Disclosure: </span>
                            <span className="font-mono tabular-nums text-amber-300">
                              {briefPlan.socialTags.requiredDisclosureHashtag}
                              {briefPlan.socialTags.disclosureOnOwnLine ? ' (own line' : ' ('}
                              {typeof briefPlan.socialTags.maxAdditionalHashtags === 'number'
                                ? `${briefPlan.socialTags.disclosureOnOwnLine ? ', ' : ''}max +${briefPlan.socialTags.maxAdditionalHashtags} tags`
                                : ''}
                              {')'}
                            </span>
                          </p>
                        )}
                        {(briefPlan.socialTags.requiredCta || briefPlan.socialTags.requiredReleaseDate) && (
                          <p>
                            <span className="text-slate-400">Required Copy: </span>
                            <span className="text-slate-200">
                              {[briefPlan.socialTags.requiredCta, briefPlan.socialTags.requiredReleaseDate]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.captionLanguageOverride && (
                          <p>
                            <span className="text-slate-400">Caption Language: </span>
                            <span className="text-slate-200">{briefPlan.socialTags.captionLanguageOverride}</span>
                          </p>
                        )}
                        {briefPlan.socialTags.tiktokMentions.length > 0 && (
                          <p>
                            <span className="text-slate-400">
                              TikTok{briefPlan.socialTags.optionalOfficialTags ? ' (Optional)' : ''}:{' '}
                            </span>
                            <span className="font-mono text-blue-300">
                              {briefPlan.socialTags.tiktokMentions.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.reelsMentions.length > 0 && (
                          <p>
                            <span className="text-slate-400">
                              IG Reels{briefPlan.socialTags.optionalOfficialTags ? ' (Optional)' : ''}:{' '}
                            </span>
                            <span className="font-mono text-blue-300">
                              {briefPlan.socialTags.reelsMentions.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.shortsMentions.length > 0 && (
                          <p>
                            <span className="text-slate-400">
                              YT Shorts{briefPlan.socialTags.optionalOfficialTags ? ' (Optional)' : ''}:{' '}
                            </span>
                            <span className="font-mono text-blue-300">
                              {briefPlan.socialTags.shortsMentions.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.xMentions && briefPlan.socialTags.xMentions.length > 0 && (
                          <p>
                            <span className="text-slate-400">
                              X{briefPlan.socialTags.optionalOfficialTags ? ' (Optional)' : ''}:{' '}
                            </span>
                            <span className="font-mono text-blue-300">
                              {briefPlan.socialTags.xMentions.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.facebookMentions && briefPlan.socialTags.facebookMentions.length > 0 && (
                          <p>
                            <span className="text-slate-400">
                              FB Reels{briefPlan.socialTags.optionalOfficialTags ? ' (Optional)' : ''}:{' '}
                            </span>
                            <span className="font-mono text-blue-300">
                              {briefPlan.socialTags.facebookMentions.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.requiredHashtags.length > 0 && (
                          <p>
                            <span className="text-slate-400">Hashtags: </span>
                            <span className="font-mono text-emerald-300">
                              {briefPlan.socialTags.requiredHashtags.join(' ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.requiredCampaignLine && (
                          <p>
                            <span className="text-slate-400">Campaign Line: </span>
                            <span className="font-mono text-emerald-300">
                              &ldquo;{briefPlan.socialTags.requiredCampaignLine}&rdquo;
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.requiredBrandTerms && briefPlan.socialTags.requiredBrandTerms.length > 0 && (
                          <p>
                            <span className="text-slate-400">Required Terms: </span>
                            <span className="font-mono text-emerald-300">
                              {briefPlan.socialTags.requiredBrandTerms.map((t) => `"${t}"`).join(', ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.forbiddenTerms && briefPlan.socialTags.forbiddenTerms.length > 0 && (
                          <p>
                            <span className="text-rose-300">Forbidden Terms: </span>
                            <span className="font-mono text-rose-200">
                              {briefPlan.socialTags.forbiddenTerms.map((t) => `"${t}"`).join(', ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.noLinksInCaptions ? (
                          <p>
                            <span className="text-slate-400">Caption Links: </span>
                            <span className="font-mono text-amber-300">No links allowed</span>
                          </p>
                        ) : briefPlan.socialTags.requiredDomain ? (
                          <p>
                            <span className="text-slate-400">Website Direct: </span>
                            <span className="font-mono text-blue-300">{briefPlan.socialTags.requiredDomain}</span>
                          </p>
                        ) : null}
                        {briefPlan.socialTags.approvedCopyOnly && (
                          <p>
                            <span className="text-slate-400">Copy Mode: </span>
                            <span className="font-mono text-amber-300">Approved Lists Only</span>
                          </p>
                        )}
                        {briefPlan.socialTags.bannedTags.length > 0 && (
                          <p>
                            <span className="text-rose-300">Banned: </span>
                            <span className="font-mono text-rose-200">
                              {briefPlan.socialTags.bannedTags.join(', ')}
                            </span>
                          </p>
                        )}
                        {briefPlan.socialTags.tiktokMentions.length === 0 &&
                          briefPlan.socialTags.reelsMentions.length === 0 &&
                          briefPlan.socialTags.shortsMentions.length === 0 &&
                          briefPlan.socialTags.requiredHashtags.length === 0 &&
                          !briefPlan.socialTags.requiredDisclosureHashtag &&
                          !briefPlan.socialTags.requiredReleaseDate &&
                          !briefPlan.socialTags.requiredCta &&
                          !briefPlan.socialTags.requiredCampaignLine &&
                          !briefPlan.socialTags.requiredDomain &&
                          !(briefPlan.socialTags.forbiddenTerms && briefPlan.socialTags.forbiddenTerms.length > 0) &&
                          briefPlan.socialTags.bannedTags.length === 0 && (
                            <p className="text-slate-400">
                              Auto-matched platform titles, descriptions, and topic hashtags on export.
                            </p>
                          )}
                      </div>
                    </div>

                    {briefPlan.hookAngles.length > 0 && (
                      <div className="sm:col-span-2 rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 space-y-1">
                        <div className="text-[11px] font-semibold text-slate-200">
                          AI Hook &amp; Clip Angles Extracted from Footage + Brief
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {briefPlan.hookAngles.map((angle, idx) => (
                            <span
                              key={idx}
                              className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300"
                            >
                              {angle}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="text-xs text-slate-400">
              Main Topics: <span className="text-slate-200">{analysis.mainTopics.join(' · ') || 'General'}</span>
            </div>
            <div className="text-xs text-slate-400">
              Structure &amp; Confidence Notes:{' '}
              <span className="text-slate-300">{analysis.uncertaintyNotes}</span>
            </div>
          </div>
        </div>

        {/* Manual Override & Re-Scoring Controls */}
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-5">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Review or Override Classification
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Correct the detected category or editing profile and optionally re-score highlights with the new rubric.
            </p>
          </div>

          <div className="space-y-4">
            <label className="block text-xs font-medium text-slate-300">
              Primary Category
              <select
                value={selectedCategoryId}
                onChange={(e) => setSelectedCategoryId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-300">
              Default Editing Profile
              <select
                value={selectedProfile}
                onChange={(e) => setSelectedProfile(e.target.value as EditingProfileId)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {editingProfiles.map((prof) => (
                  <option key={prof.id} value={prof.id}>
                    {prof.label} — {prof.description.slice(0, 48)}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-300">
                AI Consigne / Campaign Brief (Rules, Edits &amp; Social Tags)
                <textarea
                  rows={4}
                  value={editedBrief}
                  onChange={(e) => setEditedBrief(e.target.value)}
                  placeholder="Instructions for clip selection, visual rules, pacing, TikTok @tags, IG @tags, banned tags..."
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {quickBriefPresets.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => setEditedBrief(tpl.text)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-blue-500/60 hover:text-slate-100"
                  >
                    + {tpl.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveOverride}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Analyzing Brief...' : 'Save & Analyze Brief'}</span>
            </button>

            <button
              type="button"
              disabled={rescoring}
              onClick={handleRescore}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${rescoring ? 'animate-spin' : ''}`} />
              <span>{rescoring ? 'Re-scoring...' : 'Apply & Re-score Highlights'}</span>
            </button>
          </div>

          {metadata && (
            <div className="border-t border-slate-800 pt-4 text-xs text-slate-400 space-y-1">
              <p className="font-medium text-slate-300">FFprobe Source Stream Spec</p>
              <p className="font-mono tabular-nums">
                {metadata.width}×{metadata.height} · {metadata.fps} fps · {metadata.videoCodec.toUpperCase()} /{' '}
                {metadata.audioCodec?.toUpperCase() || 'No Audio'}
              </p>
              <p className="font-mono tabular-nums">
                Duration {formatDuration(metadata.duration)} · {formatBytes(metadata.fileSize)}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Extracted Scene Keyframes */}
      {scenes.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-100">Extracted Scene Keyframes</h3>
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {scenes.length} frames
            </span>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {scenes.map((scene, idx) => (
              <div key={idx} className="overflow-hidden rounded-lg border border-slate-800 bg-slate-900">
                <img
                  src={scene.thumbnailUrl}
                  alt={`Scene frame at ${formatTimecode(scene.timestamp)}`}
                  referrerPolicy="no-referrer"
                  className="aspect-video w-full object-cover"
                />
                <div className="px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-300">
                  {formatTimecode(scene.timestamp)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Timestamped Transcript */}
      <section className="rounded-xl border border-slate-800 bg-[#111827] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-100">Timestamped Transcript</h3>
            <p className="text-xs text-slate-400">
              Sentence-aligned segments preserved locally with speaker attribution.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {transcript.length} segments
          </span>
        </div>

        {transcript.length === 0 ? (
          <p className="text-sm text-slate-400 py-6 text-center">
            No spoken transcript segments detected for this media file.
          </p>
        ) : (
          <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/70 pr-2">
            {transcript.map((seg) => {
              const rtl = isArabicText(seg.text);
              return (
                <div key={seg.id} className="flex flex-col gap-1.5 py-3 sm:flex-row sm:gap-5">
                  <div className="w-40 shrink-0 font-mono text-xs tabular-nums text-slate-400">
                    <span>{formatTimecode(seg.start)}</span>
                    <span className="mx-1">→</span>
                    <span>{formatTimecode(seg.end)}</span>
                    <div className="mt-0.5 font-sans text-blue-400">{seg.speaker}</div>
                  </div>
                  <p
                    dir={rtl ? 'rtl' : 'ltr'}
                    className="flex-1 text-sm leading-relaxed text-slate-200"
                  >
                    {seg.text}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
