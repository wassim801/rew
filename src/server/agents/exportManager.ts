import { ThinkingLevel, Type } from '@google/genai';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  BriefAnalysisPlan,
  ExportPlatformPack,
  ExportRecord,
  PlatformSocialCopy,
  ProjectRecord,
} from '../../types/studio';
import {
  extractDeterministicBriefSignals,
  findForbiddenTermViolations,
  sanitizeTextAgainstForbiddenTerms,
} from '../../utils/briefSignals';
import { EXPORTS_DIR, type HighlightRowInternal, resolveSafePath, slugify } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';
import { generateHighlightThumbnail } from './thumbnailAgent';
import { probeVideoMetadata } from './videoIngestionAgent';
import { buildDeterministicSeoSuggestions } from './youtubeIntelligenceAgent';

export interface CopyComplianceOptions {
  requiredMentions: string[];
  optionalOfficialTags?: boolean;
  firstLineTagRequired?: boolean;
  requiredHashtags: string[];
  bannedTags: string[];
  forbiddenTerms?: string[];
  requiredBrandTerms?: string[];
  requiredCampaignLine?: string;
  requiredDomain?: string;
  noLinksInCaptions?: boolean;
  approvedCopyOnly?: boolean;
  approvedCaptions?: string[];
  noInventedHashtags?: boolean;
  requiredDisclosureHashtag?: string;
  disclosureAlternatives?: string[];
  maxAdditionalHashtags?: number;
  requiredReleaseDate?: string;
  requiredCta?: string;
}

export function enforcePlatformCopyCompliance(
  copy: PlatformSocialCopy,
  optionsOrMentions: string[] | CopyComplianceOptions,
  legacyRequiredHashtags?: string[],
  legacyBannedTags?: string[]
): PlatformSocialCopy {
  const opts: CopyComplianceOptions = Array.isArray(optionsOrMentions)
    ? {
        requiredMentions: optionsOrMentions,
        requiredHashtags: legacyRequiredHashtags ?? [],
        bannedTags: legacyBannedTags ?? [],
      }
    : optionsOrMentions;

  let title = (copy?.title || '').trim();
  let description = (copy?.description || '').trim();
  let hashtags = Array.isArray(copy?.hashtags)
    ? copy.hashtags.map((h) => h.trim()).filter(Boolean)
    : [];

  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Strip/replace forbidden terminology (e.g. "smart glasses", "AI glasses", "AI")
  if (opts.forbiddenTerms && opts.forbiddenTerms.length > 0) {
    title = sanitizeTextAgainstForbiddenTerms(title, opts.forbiddenTerms, opts.requiredBrandTerms);
    description = sanitizeTextAgainstForbiddenTerms(
      description,
      opts.forbiddenTerms,
      opts.requiredBrandTerms
    );
    hashtags = hashtags
      .map((h) =>
        findForbiddenTermViolations(h, opts.forbiddenTerms!).length > 0 ? '' : h
      )
      .filter(Boolean);
  }

  // Strip any banned tags/mentions from title, description, and hashtags
  for (const banned of opts.bannedTags) {
    const cleanBan = banned.trim();
    if (!cleanBan) continue;
    const escaped = escapeRegex(cleanBan);
    const re = new RegExp(`(^|\\s)${escaped}(?=\\s|$|[.,!?;:])`, 'gi');
    title = title.replace(re, ' ').replace(/\s{2,}/g, ' ').trim();
    description = description.replace(re, ' ').replace(/[ \t]{2,}/g, ' ').trim();
    hashtags = hashtags.filter(
      (h) =>
        h.toLowerCase() !== cleanBan.toLowerCase() &&
        h.toLowerCase() !== `#${cleanBan.replace(/^[@#]/, '').toLowerCase()}`
    );
  }

  // Strip all FTC disclosure tags from description & unused alternatives from hashtags
  // so only ONE chosen disclosure sits cleanly on its own separate line as hashtags[0].
  const allDisclosureTags = new Set<string>(
    [
      ...(opts.disclosureAlternatives ?? []),
      ...(opts.requiredDisclosureHashtag ? [opts.requiredDisclosureHashtag] : []),
    ].map((t) => (t.startsWith('#') ? t.toLowerCase() : `#${t.toLowerCase()}`))
  );

  if (allDisclosureTags.size > 0) {
    for (const dTag of allDisclosureTags) {
      const escaped = escapeRegex(dTag);
      const descRe = new RegExp(`(^|\\s)${escaped}(?=\\s|$|[.,!?;:])`, 'gi');
      description = description.replace(descRe, ' ').replace(/[ \t]{2,}/g, ' ').trim();
    }
    hashtags = hashtags.filter((h) => {
      const norm = (h.startsWith('#') ? h : `#${h}`).toLowerCase();
      return !allDisclosureTags.has(norm);
    });
  }

  // Strip URLs / links from title and description when brief forbids links in captions
  if (opts.noLinksInCaptions) {
    const urlPattern =
      /https?:\/\/\S+|www\.\S+|(?:app\.shade\.inc\S*|\b[a-z0-9-]{2,}\.(?:com|net|org|io|inc|app|tv|gg|co|biz|info)(?:\/\S*)?)/gi;
    title = title.replace(urlPattern, '').replace(/[ \t]{2,}/g, ' ').trim();
    description = description
      .replace(urlPattern, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Ensure confirmed release date is included in caption text if mandated by brief
  if (opts.requiredReleaseDate) {
    const cleanDate = opts.requiredReleaseDate.trim();
    if (cleanDate && !description.toLowerCase().includes(cleanDate.toLowerCase())) {
      description = description
        ? `${description.replace(/[.\s]+$/, '')}. Releases ${cleanDate}.`
        : `Releases ${cleanDate}.`;
    }
  }

  // Ensure mandatory approved campaign line is preserved word for word if mandated
  if (opts.requiredCampaignLine) {
    const cleanCampaignLine = opts.requiredCampaignLine.trim();
    if (cleanCampaignLine && !description.toLowerCase().includes(cleanCampaignLine.toLowerCase())) {
      description = description ? `${description.replace(/\s+$/, '')}\n\n${cleanCampaignLine}` : cleanCampaignLine;
    }
  }

  // Ensure pre-order / required CTA / required website domain is included in caption text if mandated by brief
  if (opts.requiredDomain && !opts.noLinksInCaptions) {
    const cleanDomain = opts.requiredDomain.trim().toLowerCase();
    if (cleanDomain && !description.toLowerCase().includes(cleanDomain)) {
      description = description
        ? `${description.replace(/[.\s]+$/, '')}. Explore more at ${cleanDomain}.`
        : `Explore more at ${cleanDomain}.`;
    }
  } else if (opts.requiredCta) {
    const cleanCta = opts.requiredCta.trim();
    const hasPreorder = /\bpre[\s-]?order\b/i.test(description);
    const hasExactCta = description.toLowerCase().includes(cleanCta.toLowerCase());
    if (cleanCta && !hasExactCta && !(/\bpre[\s-]?order\b/i.test(cleanCta) && hasPreorder)) {
      description = description ? `${description}\n\n${cleanCta}` : cleanCta;
    }
  }

  // Handle @mentions: either strictly on Line 1, or appended if missing
  const cleanMentions = opts.requiredMentions.filter(
    (m) => !opts.bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );
  if (cleanMentions.length > 0) {
    if (opts.firstLineTagRequired) {
      const lines = description ? description.split(/\r?\n/) : [];
      const firstLine = (lines[0] || '').trim();
      const missingOnFirstLine = cleanMentions.filter(
        (m) => !firstLine.toLowerCase().includes(m.toLowerCase())
      );
      if (missingOnFirstLine.length > 0) {
        // Strip duplicate occurrences from body if we're hoisting them to line 1
        let body = description;
        for (const m of cleanMentions) {
          const re = new RegExp(`(^|\\s)${escapeRegex(m)}(?=\\s|$|[.,!?;:])`, 'gi');
          body = body.replace(re, ' ').replace(/[ \t]{2,}/g, ' ').trim();
        }
        description = body ? `${cleanMentions.join(' ')}\n${body}` : cleanMentions.join(' ');
      }
    } else {
      const missingMentions = cleanMentions.filter(
        (m) => !description.toLowerCase().includes(m.toLowerCase())
      );
      if (missingMentions.length > 0) {
        description = description
          ? `${description} ${missingMentions.join(' ')}`
          : missingMentions.join(' ');
      }
    }
  }

  // Normalize hashtags, dedupe, preserve required tags & enforce FTC disclosure first + max additional cap
  const normalizedInputTags: string[] = [];
  const seenTagLower = new Set<string>();
  const addTag = (raw: string, atFront = false) => {
    const norm = raw.startsWith('#') ? raw : `#${raw}`;
    const lower = norm.toLowerCase();
    if (norm.length < 2 || seenTagLower.has(lower)) return;
    if (allDisclosureTags.has(lower) && lower !== opts.requiredDisclosureHashtag?.toLowerCase()) {
      return;
    }
    seenTagLower.add(lower);
    if (atFront) normalizedInputTags.unshift(norm);
    else normalizedInputTags.push(norm);
  };

  for (const reqTag of opts.requiredHashtags) {
    if (
      opts.requiredDisclosureHashtag &&
      reqTag.toLowerCase() === opts.requiredDisclosureHashtag.toLowerCase()
    ) {
      continue;
    }
    addTag(reqTag);
  }
  for (const h of opts.noInventedHashtags ? [] : hashtags) {
    if (
      opts.requiredDisclosureHashtag &&
      (h.startsWith('#') ? h : `#${h}`).toLowerCase() === opts.requiredDisclosureHashtag.toLowerCase()
    ) {
      continue;
    }
    addTag(h);
  }

  let finalHashtags: string[];
  if (opts.noInventedHashtags) {
    finalHashtags = opts.requiredDisclosureHashtag
      ? [opts.requiredDisclosureHashtag, ...normalizedInputTags]
      : normalizedInputTags;
  } else if (opts.requiredDisclosureHashtag) {
    const maxExtra =
      typeof opts.maxAdditionalHashtags === 'number' ? Math.max(0, opts.maxAdditionalHashtags) : 7;
    finalHashtags = [opts.requiredDisclosureHashtag, ...normalizedInputTags.slice(0, maxExtra)];
  } else {
    const maxTotal =
      typeof opts.maxAdditionalHashtags === 'number' ? Math.max(1, opts.maxAdditionalHashtags) : 8;
    finalHashtags = normalizedInputTags.slice(0, maxTotal);
  }

  return {
    title,
    description: description.trim(),
    hashtags: finalHashtags,
  };
}

export async function generateSocialPlatformMetadata(params: {
  projectTitle: string;
  highlight: HighlightRowInternal;
  language: string;
  brief?: string;
  briefPlan?: BriefAnalysisPlan;
}): Promise<ExportPlatformPack> {
  const { projectTitle, highlight, language, brief, briefPlan } = params;
  const ai = getGeminiClient();

  const cleanBrief = brief?.trim() || '';
  const det = extractDeterministicBriefSignals(cleanBrief);
  const tiktokMentions = briefPlan?.socialTags.tiktokMentions.length
    ? briefPlan.socialTags.tiktokMentions
    : det.tiktokMentions;
  const reelsMentions = briefPlan?.socialTags.reelsMentions.length
    ? briefPlan.socialTags.reelsMentions
    : det.reelsMentions;
  const shortsMentions = briefPlan?.socialTags.shortsMentions.length
    ? briefPlan.socialTags.shortsMentions
    : det.shortsMentions;
  const xMentions = briefPlan?.socialTags.xMentions?.length
    ? briefPlan.socialTags.xMentions
    : det.xMentions;
  const facebookMentions = briefPlan?.socialTags.facebookMentions?.length
    ? briefPlan.socialTags.facebookMentions
    : det.facebookMentions;
  const requiredHashtags = briefPlan?.socialTags.requiredHashtags.length
    ? briefPlan.socialTags.requiredHashtags
    : det.requiredHashtags;
  const bannedTags = briefPlan?.socialTags.bannedTags.length
    ? briefPlan.socialTags.bannedTags
    : det.bannedTags;
  const forbiddenTerms =
    det.forbiddenTerms.length > 0
      ? det.forbiddenTerms
      : briefPlan?.socialTags.forbiddenTerms ?? [];
  const requiredBrandTerms =
    det.requiredBrandTerms.length > 0
      ? det.requiredBrandTerms
      : briefPlan?.socialTags.requiredBrandTerms ?? [];
  const requiredCampaignLine =
    det.requiredCampaignLine || briefPlan?.socialTags.requiredCampaignLine;
  const noLinksInCaptions =
    det.noLinksInCaptions || Boolean(briefPlan?.socialTags.noLinksInCaptions);
  const requiredDomain = noLinksInCaptions
    ? undefined
    : det.requiredDomain || briefPlan?.socialTags.requiredDomain;
  const approvedCaptions =
    det.approvedCaptions.length > 0
      ? det.approvedCaptions
      : briefPlan?.socialTags.approvedCaptions ?? [];
  const approvedCopyOnly = det.approvedCopyOnly || Boolean(briefPlan?.socialTags.approvedCopyOnly);
  const noInventedHashtags =
    det.noInventedHashtags || Boolean(briefPlan?.socialTags.noInventedHashtags);
  const includeX =
    det.approvedPlatforms.includes('x') ||
    Boolean(briefPlan?.socialTags.approvedPlatforms?.includes('x'));
  const includeFacebook =
    det.approvedPlatforms.includes('facebook') ||
    Boolean(briefPlan?.socialTags.approvedPlatforms?.includes('facebook'));
  const targetLanguage =
    det.captionLanguageOverride || briefPlan?.socialTags.captionLanguageOverride || language;

  const requiredDisclosureHashtag =
    det.requiredDisclosureHashtag || briefPlan?.socialTags.requiredDisclosureHashtag;
  const maxAdditionalHashtags =
    det.maxAdditionalHashtags ?? briefPlan?.socialTags.maxAdditionalHashtags;
  const requiredReleaseDate =
    det.requiredReleaseDate || briefPlan?.socialTags.requiredReleaseDate;
  const requiredCta = det.requiredCta || briefPlan?.socialTags.requiredCta;
  const firstLineTagRequired =
    det.firstLineTagRequired || Boolean(briefPlan?.socialTags.firstLineTagRequired);
  const optionalOfficialTags =
    det.optionalOfficialTags || Boolean(briefPlan?.socialTags.optionalOfficialTags);

  const hashtagGuidance = noInventedHashtags
    ? requiredHashtags.length > 0
      ? `DO NOT invent extra hashtags. Output ONLY these brief-specified hashtags: ${requiredHashtags.join(' ')}`
      : 'DO NOT invent hashtags. Return an EMPTY hashtags array ([]).'
    : requiredDisclosureHashtag
    ? `Put ONLY ONE FTC disclosure tag ("${requiredDisclosureHashtag}") as hashtags[0] (NEVER include ${
        det.disclosureHashtagOptions
          .filter((h) => h.toLowerCase() !== requiredDisclosureHashtag.toLowerCase())
          .join(' / ') || 'multiple disclosure tags'
      }), followed by ${
        typeof maxAdditionalHashtags === 'number'
          ? `at most ${maxAdditionalHashtags}`
          : '2 to 4'
      } relevant hashtags.`
    : 'Include relevant niche hashtags (never including any forbidden words).';

  const structuredSocialSummary =
    cleanBrief || briefPlan
      ? `\nSTRUCTURED CAMPAIGN & SOCIAL TAGGING CONSIGNE (STRICT COMPLIANCE REQUIRED):
${cleanBrief ? `Raw Brief:\n"""\n${cleanBrief}\n"""\n` : ''}${
          briefPlan?.campaignGoal ? `Campaign Goal: ${briefPlan.campaignGoal}\n` : ''
        }${
          forbiddenTerms.length
            ? `CRITICAL FORBIDDEN TERMINOLOGY (NEVER use in title, description, or hashtags): ${forbiddenTerms
                .map((t) => `"${t}"`)
                .join(', ')}\n`
            : ''
        }${
          requiredBrandTerms.length
            ? `REQUIRED EXACT PRODUCT TERMINOLOGY (use verbatim): ${requiredBrandTerms
                .map((t) => `"${t}"`)
                .join(', ')}\n`
            : ''
        }${
          approvedCaptions.length
            ? `APPROVED CAPTIONS LIST (Pick ONE matching caption VERBATIM, substituting [NAME] only if needed):\n${approvedCaptions
                .slice(0, 35)
                .map((c, idx) => `  ${idx + 1}. ${c}`)
                .join('\n')}\n`
            : approvedCopyOnly
            ? 'Approved Wording Mode: Match the exact clip content with factual, unexaggerated copy using exact approved product terms (zero clickbait).\n'
            : ''
        }${noInventedHashtags ? `Hashtag Rule: ${hashtagGuidance}\n` : ''}${
          tiktokMentions.length
            ? `${optionalOfficialTags ? 'Optional Official' : 'Mandatory'} TikTok @mentions: ${tiktokMentions.join(', ')}\n`
            : ''
        }${
          reelsMentions.length
            ? `${optionalOfficialTags ? 'Optional Official' : 'Mandatory'} Instagram Reels @mentions: ${reelsMentions.join(', ')}\n`
            : ''
        }${
          shortsMentions.length
            ? `${optionalOfficialTags ? 'Optional Official' : 'Mandatory'} YouTube Shorts @mentions: ${shortsMentions.join(', ')}\n`
            : ''
        }${
          includeX && xMentions.length
            ? `${optionalOfficialTags ? 'Optional Official' : 'Mandatory'} X @mentions: ${xMentions.join(', ')}\n`
            : ''
        }${
          includeFacebook && facebookMentions.length
            ? `${optionalOfficialTags ? 'Optional Official' : 'Mandatory'} Facebook Reels @mentions: ${facebookMentions.join(', ')}\n`
            : ''
        }${firstLineTagRequired ? 'CRITICAL: The FIRST LINE of description MUST start with that platform @mention!\n' : ''}${
          requiredHashtags.length ? `Required Campaign Hashtags: ${requiredHashtags.join(' ')}\n` : ''
        }${requiredDisclosureHashtag ? `FTC Disclosure Rule: ${hashtagGuidance}\n` : ''}${
          requiredCampaignLine ? `Mandatory Approved Campaign Line (copy word-for-word): "${requiredCampaignLine}"\n` : ''
        }${requiredDomain ? `Mandatory Website Domain inside caption: "${requiredDomain}"\n` : ''}${
          noLinksInCaptions ? 'CRITICAL: Do NOT include any URLs or links anywhere in titles or descriptions.\n' : ''
        }${
          requiredCta && requiredCta !== requiredDomain ? `Mandatory CTA inside caption: Include "${requiredCta}"\n` : ''
        }${requiredReleaseDate ? `Mandatory Confirmed Release Date inside caption: "${requiredReleaseDate}"\n` : ''}${
          det.requiresOriginalCommentary
            ? 'Commentary Perspective: Every caption MUST reflect genuine original fan reaction/commentary about the exact footage (no generic promo copy).\n'
            : ''
        }${
          det.noOtherTitleComparisons
            ? 'Forbidden Comparison Rule: Do NOT mention or compare any other Atlus/franchise titles.\n'
            : ''
        }${
          det.neverMislabelAsGameplay
            ? 'Accuracy Rule: NEVER call a live orchestra performance "gameplay".\n'
            : ''
        }${
          bannedTags.length ? `BANNED / FORBIDDEN TAGS (NEVER include): ${bannedTags.join(', ')}\n` : ''
        }${
          briefPlan?.socialTags.ctaInstruction ? `CTA / Tone Rule: ${briefPlan.socialTags.ctaInstruction}\n` : ''
        }Caption Language: ${targetLanguage} (STRICT — write ALL copy strictly in ${targetLanguage})\n`
      : '';

  const platformCopySchema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      description: { type: Type.STRING },
      hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['title', 'description', 'hashtags'],
  };

  const response = await withModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: `Generate platform-ready, unique original titles, descriptions, and hashtags for a short vertical video clip.
Clip Title: "${highlight.title}"
Hook Headline: "${highlight.hookHeadline || highlight.title}"
Clip Description: "${highlight.description}"
Source Project: "${projectTitle}"
Category: "${highlight.categoryName}"
Keywords: ${highlight.keywords.join(', ')}
Detected Video Language: ${language}
${structuredSocialSummary}
Tailor copy uniquely and natively for each platform:
1. TikTok (punchy hook title, genuine description + required line/CTA/domain/date/mentions, hashtags following rules)
2. Instagram Reels (clean title, engaging description + required line/CTA/domain/date/mentions, hashtags following rules)
3. YouTube Shorts (searchable crisp title under 70 chars, concise description + required line/CTA/domain/date/mentions, hashtags following rules)
${includeX ? '4. X (crisp post under 260 chars, approved wording + required line/CTA/hashtags)\n' : ''}${includeFacebook ? '5. Facebook Reels (engaging hook title + shareable community description + required line/CTA/mentions, hashtags following rules)\n' : ''}
CRITICAL: Do NOT put #hashtags inside the "description" field — keep all hashtags strictly in the "hashtags" JSON array so disclosure sits on its own separate line after description.
Write all social copy strictly in ${targetLanguage}. Return valid JSON only.`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tiktok: platformCopySchema,
              reels: platformCopySchema,
              shorts: platformCopySchema,
              ...(includeX ? { x: platformCopySchema } : {}),
              ...(includeFacebook ? { facebook: platformCopySchema } : {}),
            },
            required: [
              'tiktok',
              'reels',
              'shorts',
              ...(includeX ? ['x'] : []),
              ...(includeFacebook ? ['facebook'] : []),
            ],
          },
        },
      }),
    'export-metadata'
  );

  const rawPack = JSON.parse((response.text ?? '{}').trim()) as ExportPlatformPack;
  const sharedCompliance: Omit<CopyComplianceOptions, 'requiredMentions'> = {
    optionalOfficialTags,
    firstLineTagRequired,
    requiredHashtags,
    bannedTags,
    forbiddenTerms,
    requiredBrandTerms,
    requiredCampaignLine,
    requiredDomain,
    noLinksInCaptions,
    approvedCopyOnly,
    approvedCaptions,
    noInventedHashtags,
    requiredDisclosureHashtag,
    disclosureAlternatives: det.disclosureHashtagOptions,
    maxAdditionalHashtags,
    requiredReleaseDate,
    requiredCta,
  };
  const resultPack: ExportPlatformPack = {
    tiktok: enforcePlatformCopyCompliance(rawPack.tiktok, {
      ...sharedCompliance,
      requiredMentions: tiktokMentions,
    }),
    reels: enforcePlatformCopyCompliance(rawPack.reels, {
      ...sharedCompliance,
      requiredMentions: reelsMentions,
    }),
    shorts: enforcePlatformCopyCompliance(rawPack.shorts, {
      ...sharedCompliance,
      requiredMentions: shortsMentions,
    }),
  };
  if (includeX && rawPack.x) {
    resultPack.x = enforcePlatformCopyCompliance(rawPack.x, {
      ...sharedCompliance,
      requiredMentions: xMentions,
    });
  }
  if (includeFacebook && rawPack.facebook) {
    resultPack.facebook = enforcePlatformCopyCompliance(rawPack.facebook, {
      ...sharedCompliance,
      requiredMentions: facebookMentions,
    });
  }
  return resultPack;
}

export async function exportClipLocally(params: {
  project: ProjectRecord;
  highlight: HighlightRowInternal;
  renderedVideoPath: string;
  sourcePath?: string;
  sources?: ProjectRecord['sources'];
}): Promise<ExportRecord & { videoPath: string; metadataJsonPath: string }> {
  const { project, highlight, renderedVideoPath, sourcePath, sources } = params;

  if (!fs.existsSync(renderedVideoPath)) {
    throw new Error('Clip must be rendered before exporting.');
  }

  const probe = await probeVideoMetadata(renderedVideoPath);
  const language = project.analysis?.detectedLanguage || 'English';
  const platforms = await generateSocialPlatformMetadata({
    projectTitle: project.title,
    highlight,
    language,
    brief: project.brief,
    briefPlan: project.analysis?.briefPlan,
  });

  const projectSlug = slugify(project.title);
  const categorySlug = slugify(highlight.categoryName);
  const clipSlug = `${slugify(highlight.title)}_${highlight.id.slice(-4)}`;

  const exportFolder = resolveSafePath(EXPORTS_DIR, projectSlug, categorySlug);
  fs.mkdirSync(exportFolder, { recursive: true });

  const mp4Filename = `${clipSlug}.mp4`;
  const thumbFilename = `${clipSlug}.thumbnail.jpg`;
  const jsonFilename = `${clipSlug}.metadata.json`;
  const videoPath = resolveSafePath(exportFolder, mp4Filename);
  const exportThumbPath = resolveSafePath(exportFolder, thumbFilename);
  const metadataJsonPath = resolveSafePath(exportFolder, jsonFilename);

  fs.copyFileSync(renderedVideoPath, videoPath);

  let exportedThumbnailUrl: string | null = null;
  let sourceThumbPath = highlight.thumbnailPath;
  if (!sourceThumbPath || !fs.existsSync(sourceThumbPath)) {
    try {
      const gen = await generateHighlightThumbnail({
        projectId: project.id,
        highlight,
        sourcePath: sourcePath ?? renderedVideoPath,
        sources: sources ?? project.sources,
        scenes: project.scenes,
        projectBrief: project.brief,
        durationFallback: project.metadata?.duration,
      });
      sourceThumbPath = gen.thumbnailPath;
    } catch {
      sourceThumbPath = null;
    }
  }
  if (sourceThumbPath && fs.existsSync(sourceThumbPath)) {
    fs.copyFileSync(sourceThumbPath, exportThumbPath);
    exportedThumbnailUrl = `${`/api/exports/files/${encodeURIComponent(
      projectSlug
    )}/${encodeURIComponent(categorySlug)}`}/${encodeURIComponent(thumbFilename)}`;
  }

  const exportId = `exp_${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();
  const relDir = path.relative(process.cwd(), exportFolder);

  const urlBase = `/api/exports/files/${encodeURIComponent(projectSlug)}/${encodeURIComponent(
    categorySlug
  )}`;

  const exportDet = extractDeterministicBriefSignals(project.brief);
  const rawSeoSuggestions =
    highlight.youtubeIntelligence?.seoSuggestions ??
    buildDeterministicSeoSuggestions({
      title: highlight.title,
      description: highlight.description,
      categoryName: highlight.categoryName,
      keywords: highlight.keywords,
      forbiddenTerms: exportDet.forbiddenTerms,
      requiredBrandTerms: exportDet.requiredBrandTerms,
    });
  const seoSuggestions = {
    targetQueries: rawSeoSuggestions.targetQueries
      .map((q) =>
        exportDet.forbiddenTerms.length > 0
          ? sanitizeTextAgainstForbiddenTerms(q, exportDet.forbiddenTerms, exportDet.requiredBrandTerms)
          : q
      )
      .filter((q) => q && findForbiddenTermViolations(q, exportDet.forbiddenTerms).length === 0),
    tags: rawSeoSuggestions.tags.filter(
      (t) => findForbiddenTermViolations(t, exportDet.forbiddenTerms).length === 0
    ),
  };

  const metadataPayload = {
    exportId,
    projectId: project.id,
    projectTitle: project.title,
    highlightId: highlight.id,
    title: highlight.title,
    description: highlight.description,
    category: highlight.categoryName,
    secondaryCategory: highlight.secondaryCategoryName,
    editingProfile: highlight.editingProfile,
    thumbnailUrl: exportedThumbnailUrl,
    thumbnailStyle: highlight.thumbnailStyle ?? 'auto',
    thumbnailText: highlight.thumbnailText ?? null,
    thumbnailEmojis: highlight.thumbnailEmojis ?? [],
    timestamps: {
      start: highlight.startTime,
      end: highlight.endTime,
      duration: probe.duration,
    },
    technicalSpec: {
      resolution: `${probe.width}x${probe.height}`,
      videoCodec: probe.videoCodec,
      audioCodec: probe.audioCodec,
      fps: probe.fps,
      fileSizeBytes: probe.fileSize,
    },
    criteriaBreakdown: highlight.criteriaBreakdown,
    selectionExplanation: highlight.selectionExplanation,
    complianceAudit: highlight.complianceAudit ?? null,
    youtubeIntelligence: highlight.youtubeIntelligence ?? null,
    commentStrategy: highlight.commentStrategy ?? null,
    seoQueries: seoSuggestions.targetQueries,
    seoTags: seoSuggestions.tags,
    platforms,
    createdAt,
  };

  fs.writeFileSync(metadataJsonPath, JSON.stringify(metadataPayload, null, 2), 'utf-8');

  return {
    id: exportId,
    projectId: project.id,
    projectTitle: project.title,
    highlightId: highlight.id,
    clipTitle: highlight.title,
    categoryId: highlight.categoryId,
    categoryName: highlight.categoryName,
    editingProfile: highlight.editingProfile,
    videoPath,
    videoUrl: `${urlBase}/${encodeURIComponent(mp4Filename)}`,
    thumbnailUrl: exportedThumbnailUrl,
    metadataJsonPath,
    metadataJsonUrl: `${urlBase}/${encodeURIComponent(jsonFilename)}`,
    outputDir: relDir,
    resolution: `${probe.width}×${probe.height}`,
    duration: probe.duration,
    fileSize: probe.fileSize,
    platforms,
    complianceAudit: highlight.complianceAudit ?? null,
    commentStrategy: highlight.commentStrategy ?? null,
    seoQueries: seoSuggestions.targetQueries,
    seoTags: seoSuggestions.tags,
    createdAt,
  };
}
