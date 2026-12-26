import type {
  ApprovedPlatformKey,
  BgmVibe,
  CropFocusMode,
  JumpCutPacing,
  SfxMode,
  SubtitleStylePreset,
} from '../types/studio';

export interface DeterministicBriefSignals {
  tiktokMentions: string[];
  reelsMentions: string[];
  shortsMentions: string[];
  xMentions: string[];
  facebookMentions: string[];
  optionalOfficialTags: boolean;
  firstLineTagRequired: boolean;
  requiredHashtags: string[];
  disclosureHashtagOptions: string[];
  requiredDisclosureHashtag?: string;
  disclosureOnOwnLine: boolean;
  disclosureFirstHashtag: boolean;
  maxAdditionalHashtags?: number;
  requiredReleaseDate?: string;
  requiredCta?: string;
  requiredCampaignLine?: string;
  requiredDomain?: string;
  noLinksInCaptions: boolean;
  captionLanguageOverride?: string;
  bannedTags: string[];
  forbiddenTerms: string[];
  requiredBrandTerms: string[];
  approvedCopyOnly: boolean;
  approvedLines: string[];
  approvedCaptions: string[];
  approvedCreators: string[];
  approvedPlatforms: ApprovedPlatformKey[];
  noInventedHashtags: boolean;
  targetMinDurationSec?: number;
  targetMaxDurationSec?: number;
  preferredCropMode?: CropFocusMode | 'auto';
  preferredJumpCutPacing?: JumpCutPacing;
  preferredBgmVibe?: BgmVibe;
  preferredSfxMode?: SfxMode;
  preferredSubtitleStyle?: SubtitleStylePreset | 'auto';
  preferredHighlightColor?: string;
  whiteOutlineText: boolean;
  protectProductAndFaceSafeZone: boolean;
  requireEntityEventOnScreen: boolean;
  preserveVoiceIntegrity: boolean;
  noExternalMusic: boolean;
  originalAudioOnly: boolean;
  noAiVoice: boolean;
  noExcessiveEffects: boolean;
  requiresLogoWatermark: boolean;
  requiresOriginalCommentary: boolean;
  requiresProductInteraction: boolean;
  neverMislabelAsGameplay: boolean;
  noOtherTitleComparisons: boolean;
  noExaggeratedHooks: boolean;
  noLeaksOrSpeculation: boolean;
  noRawReposts: boolean;
  noBlurBackground: boolean;
  isGamingSplitBrief: boolean;
  hardNoRestrictions: string[];
  minUsAudiencePct?: number;
  minEngagementPct?: number;
  minPublicDays?: number;
}

function dedupeCaseInsensitive(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim().replace(/[.,;:!?)]+$/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

const WORD_COUNT_MAP: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};

const KNOWN_DISCLOSURE_HASHTAGS = new Set([
  '#ad',
  '#advertisement',
  '#sponsored',
  '#paidpartnership',
  '#sponsoredpost',
  '#publicite',
  '#publicité',
  '#partenariat',
  '#collab',
  '#sponsorise',
  '#sponsorisé',
]);

function normalizeLanguageName(raw: string): string {
  const lower = raw.trim().toLowerCase();
  switch (lower) {
    case 'english':
    case 'anglais':
      return 'English';
    case 'french':
    case 'français':
    case 'francais':
      return 'French';
    case 'arabic':
    case 'arabe':
      return 'Arabic';
    case 'spanish':
    case 'español':
    case 'espagnol':
      return 'Spanish';
    case 'german':
    case 'deutsch':
      return 'German';
    case 'japanese':
      return 'Japanese';
    default:
      return raw.trim().charAt(0).toUpperCase() + raw.trim().slice(1).toLowerCase();
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildForbiddenTermRegex(term: string): RegExp | null {
  const clean = term.trim();
  if (!clean) return null;
  const escaped = escapeRegExp(clean).replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
}

/**
 * Checks text (titles, hooks, captions, hashtags) for any forbidden terminology extracted from the brief.
 * Also catches hashtag equivalents like #AI or #SmartGlasses when "AI" or "smart glasses" is forbidden.
 */
export function findForbiddenTermViolations(text: string, forbiddenTerms: string[]): string[] {
  if (!text || !forbiddenTerms.length) return [];
  const hits: string[] = [];
  for (const term of forbiddenTerms) {
    const clean = term.trim();
    if (!clean) continue;
    const re = buildForbiddenTermRegex(clean);
    const compact = clean.replace(/[^a-zA-Z0-9]+/g, '');
    const hashRe = compact
      ? new RegExp(`#${escapeRegExp(compact)}(?![\\p{L}\\p{N}_])`, 'iu')
      : null;
    if ((re && re.test(text)) || (hashRe && hashRe.test(text))) {
      hits.push(clean);
    }
  }
  return dedupeCaseInsensitive(hits);
}

/**
 * Deterministically removes or swaps forbidden brand/terminology phrases (e.g. "smart glasses", "AI glasses", "AI")
 * with approved terms (e.g. "intelligent eyewear", "powered by Gemini") when present.
 */
export function sanitizeTextAgainstForbiddenTerms(
  text: string,
  forbiddenTerms: string[],
  requiredBrandTerms: string[] = []
): string {
  if (!text || !forbiddenTerms.length) return text;
  let out = text;

  const preferredEyewear =
    requiredBrandTerms.find((t) => /eyewear|glasses|product/i.test(t)) || 'intelligent eyewear';
  const preferredPowered =
    requiredBrandTerms.find((t) => /gemini|powered/i.test(t)) || 'powered by Gemini';

  // Sort longest phrases first so "AI glasses" is replaced before standalone "AI"
  const sortedTerms = [...forbiddenTerms].sort((a, b) => b.length - a.length);
  const forbidsAi = sortedTerms.some((t) => t.trim().toLowerCase() === 'ai');

  if (forbidsAi) {
    out = out
      .replace(/\bpowered\s+by\s+ai\b/gi, preferredPowered)
      .replace(/\bgoogle\s+gemini\s+ai\b/gi, 'Google Gemini')
      .replace(/\bgemini\s+ai\b/gi, 'Gemini')
      .replace(/\bai[\s-]+powered\b/gi, preferredPowered)
      .replace(/\bai[\s-]+(?:smart\s+)?(?:glasses|eyewear)\b/gi, preferredEyewear)
      .replace(/#ai(?:glasses|eyewear)?\b/gi, '');
  }

  for (const term of sortedTerms) {
    const clean = term.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    const compact = clean.replace(/[^a-zA-Z0-9]+/g, '');
    if (compact) {
      out = out.replace(new RegExp(`#${escapeRegExp(compact)}(?![\\p{L}\\p{N}_])`, 'giu'), '');
    }

    const re = buildForbiddenTermRegex(clean);
    if (!re) continue;
    if (/\bglasses\b/i.test(lower)) {
      out = out.replace(re, preferredEyewear);
    } else if (lower === 'ai') {
      out = out.replace(re, '');
    } else {
      out = out.replace(re, '');
    }
  }

  return out
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}

/**
 * Deterministically parses explicit @mentions, #hashtags, FTC disclosure rules,
 * forbidden terminology, approved copy rules, audio/music restrictions, logo watermark mandates,
 * release dates/CTAs, banned tags, duration bounds, and editing directives from an AI Consigne / Campaign Brief.
 * Shared across the frontend preview and server-side Gemini brief synthesis/enforcement.
 */
export function extractDeterministicBriefSignals(brief?: string): DeterministicBriefSignals {
  const text = (brief || '').trim();
  const empty: DeterministicBriefSignals = {
    tiktokMentions: [],
    reelsMentions: [],
    shortsMentions: [],
    xMentions: [],
    facebookMentions: [],
    optionalOfficialTags: false,
    firstLineTagRequired: false,
    requiredHashtags: [],
    disclosureHashtagOptions: [],
    disclosureOnOwnLine: false,
    disclosureFirstHashtag: false,
    noLinksInCaptions: false,
    bannedTags: [],
    forbiddenTerms: [],
    requiredBrandTerms: [],
    approvedCopyOnly: false,
    approvedLines: [],
    approvedCaptions: [],
    approvedCreators: [],
    approvedPlatforms: [],
    noInventedHashtags: false,
    whiteOutlineText: false,
    protectProductAndFaceSafeZone: false,
    requireEntityEventOnScreen: false,
    preserveVoiceIntegrity: true,
    noExternalMusic: false,
    originalAudioOnly: false,
    noAiVoice: false,
    noExcessiveEffects: false,
    requiresLogoWatermark: false,
    requiresOriginalCommentary: false,
    requiresProductInteraction: false,
    neverMislabelAsGameplay: false,
    noOtherTitleComparisons: false,
    noExaggeratedHooks: false,
    noLeaksOrSpeculation: false,
    noRawReposts: false,
    noBlurBackground: false,
    isGamingSplitBrief: false,
    hardNoRestrictions: [],
  };
  if (!text) return empty;

  const plainText = text.replace(/\*{1,2}/g, '').replace(/`+/g, '');

  const tiktokMentions: string[] = [];
  const reelsMentions: string[] = [];
  const shortsMentions: string[] = [];
  const xMentions: string[] = [];
  const facebookMentions: string[] = [];
  const generalMentions: string[] = [];
  const bannedTags: string[] = [];
  const forbiddenTerms: string[] = [];
  const requiredBrandTerms: string[] = [];
  const approvedLines: string[] = [];
  const approvedCaptions: string[] = [];
  const hardNoRestrictionsRaw: string[] = [];

  const approvedCreatorsRaw: string[] = [];
  let headingCampaignLine: string | undefined;
  let headingCtaLine: string | undefined;

  let inOptionalTagsSection = false;
  let sawOptionalTaggedLine = false;
  let sawMandatoryTaggedLine = false;
  let inApprovedLinesSection = false;
  let inApprovedCaptionsSection = false;
  let inCreatorsSection = false;
  let creatorsFoundInSection = false;
  let inRequiredNamingSection = false;
  let namingFoundInSection = false;
  let inMandatoryCampaignLineSection = false;
  let inMandatoryCtaSection = false;
  let inHardNoSection = false;
  let hardNoFoundInSection = false;

  const lines = plainText.split(/\r?\n/);
  for (const rawLine of lines) {
    const lineTrim = rawLine.trim();
    if (!lineTrim) {
      inOptionalTagsSection = false;
      inApprovedLinesSection = false;
      inApprovedCaptionsSection = false;
      if (creatorsFoundInSection) inCreatorsSection = false;
      if (namingFoundInSection) inRequiredNamingSection = false;
      if (hardNoFoundInSection) inHardNoSection = false;
      continue;
    }

    const headingText = lineTrim.replace(/^#{1,4}\s+/, '').trim();
    const isMarkdownHeading = /^#{1,4}\s+/.test(lineTrim);

    if (isMarkdownHeading) {
      inRequiredNamingSection = false;
      inMandatoryCampaignLineSection = false;
      inMandatoryCtaSection = false;
      inHardNoSection = false;
      if (
        !/\b(?:main|additional|priority|featured|other)?\s*(?:fighters?|athletes?|creators?|talent|cast|roster)\b/i.test(
          headingText
        )
      ) {
        inCreatorsSection = false;
      }
    }

    if (/^optional\s+(?:official\s+)?tags?\b[:\s]*$/i.test(headingText)) {
      inOptionalTagsSection = true;
      continue;
    }
    if (
      inOptionalTagsSection &&
      !/^[-*•]?\s*(?:tiktok|tik\s*tok|tt|ig|insta|instagram|reels?|yt|youtube|shorts?|x|twitter|fb|facebook|@)/i.test(
        lineTrim
      )
    ) {
      inOptionalTagsSection = false;
    }

    if (
      /^(?:(?:\d+\.\s*)?(?:main|additional|priority|featured)?\s*(?:fighters?|athletes?|creators?|talent|roster)(?:\s+to\s+prioritize)?)$/i.test(
        headingText
      ) ||
      /\b(?:features?\s+(?:\w+\s+)?(?:creators?|fighters?|athletes?)|(?:creators?|fighters?|athletes?)\s*(?:list|include|are|to\s+prioritize)|featuring)\b[^.\n]*:?$/i.test(
        headingText
      )
    ) {
      inCreatorsSection = true;
      creatorsFoundInSection = false;
      if (isMarkdownHeading || /:$/.test(lineTrim)) continue;
    }

    if (
      /\b(?:always\s+use|approved\s+(?:product\s+)?naming|exact\s+(?:product\s+)?terms?)\b[^.\n]*:$/i.test(
        headingText
      )
    ) {
      inRequiredNamingSection = true;
      namingFoundInSection = false;
      continue;
    }

    if (
      /^(?:mandatory\s+(?:approved\s+)?campaign\s+line|approved\s+campaign\s+line)\b(?:\s*[—:-]\s*.*)?$/i.test(
        headingText
      )
    ) {
      inMandatoryCampaignLineSection = true;
      continue;
    }

    if (/^mandatory\s+cta\b(?:\s*[—:-]\s*.*)?$/i.test(headingText)) {
      inMandatoryCtaSection = true;
      continue;
    }

    if (
      /^(?:(?:\d+\.\s*)?hard\s+no(?:'s|s)?(?:\s+list)?|strict\s+rejections?|prohibited\s+content)\b(?:\s*[—:-]\s*.*)?$/i.test(
        headingText
      ) ||
      /\breject\s+any\s+(?:footage|clip|edit)(?:\s+or\s+edit)?\s+containing\b[:\s]*$/i.test(headingText)
    ) {
      inHardNoSection = true;
      hardNoFoundInSection = false;
      if (isMarkdownHeading || /:$/.test(lineTrim)) continue;
    }

    // Track explicit pasted Approved On-Screen Lines or Approved Captions sections if present
    if (/^(?:approved\s+(?:on[\s-]?screen\s+)?(?:lines?|hooks?|text)|approved\s+wording\s+list)\b[:\s—-]*$/i.test(headingText)) {
      inApprovedLinesSection = true;
      inApprovedCaptionsSection = false;
      continue;
    }
    if (/^(?:approved\s+(?:post\s+)?captions?(?:\s+list)?|catch[\s-]?all\s+captions?|name[\s-]?specific\s+captions?|longer\s+captions?)\b[:\s—-]*$/i.test(headingText)) {
      inApprovedCaptionsSection = true;
      inApprovedLinesSection = false;
      continue;
    }
    if (/^\*\*[A-Z\s—-]{4,}\*\*$|^#{1,3}\s+/.test(rawLine.trim()) || /^[A-Z][A-Z\s&—-]{5,}:$/.test(lineTrim)) {
      inApprovedLinesSection = false;
      inApprovedCaptionsSection = false;
    }

    const isBulletLine = /^[-*•]\s+/.test(lineTrim);
    const strippedBullet = lineTrim.replace(/^[-*•]\s*/, '').replace(/^["“]|["”]$/g, '').trim();

    if (inMandatoryCampaignLineSection && !isMarkdownHeading) {
      if (
        !headingCampaignLine &&
        strippedBullet.length >= 6 &&
        strippedBullet.length <= 160 &&
        !/^(?:use\s+the|always|never|every\s+clip|do\s+not)\b/i.test(strippedBullet)
      ) {
        headingCampaignLine = strippedBullet;
        requiredBrandTerms.push(strippedBullet);
      }
      if (/^(?:use\s+the|always|never|every\s+clip|do\s+not)\b/i.test(strippedBullet)) {
        inMandatoryCampaignLineSection = false;
      }
    }

    if (inMandatoryCtaSection && !isMarkdownHeading) {
      if (
        !headingCtaLine &&
        strippedBullet.length >= 6 &&
        strippedBullet.length <= 160 &&
        !/^(?:never|every\s+clip\s+must|always\s+include|do\s+not)\b/i.test(strippedBullet)
      ) {
        headingCtaLine = strippedBullet;
      }
      inMandatoryCtaSection = false;
    }

    if (inHardNoSection) {
      if (isBulletLine && strippedBullet.length >= 3 && strippedBullet.length <= 140) {
        hardNoRestrictionsRaw.push(strippedBullet.replace(/[.]+$/, '').trim());
        hardNoFoundInSection = true;
      } else if (hardNoFoundInSection) {
        inHardNoSection = false;
      }
    }

    if (inCreatorsSection) {
      if (isBulletLine && strippedBullet.length >= 2 && strippedBullet.length <= 48) {
        const parenMatch = strippedBullet.match(/^([^(]+?)\s*\(([^)]+)\)\s*$/);
        const primaryName = (parenMatch ? parenMatch[1] : strippedBullet).replace(/[.]+$/, '').trim();
        if (/^[A-Z][A-Za-z0-9_.'-]{1,22}(?:\s+[A-Z][A-Za-z0-9_.'-]{1,18}){0,2}$/.test(primaryName)) {
          approvedCreatorsRaw.push(primaryName);
          creatorsFoundInSection = true;
        }
        if (parenMatch?.[2]) {
          const alias = parenMatch[2].trim();
          if (/^[A-Z][A-Za-z0-9_.-]{2,24}$/.test(alias)) {
            approvedCreatorsRaw.push(alias);
          }
        }
      } else if (creatorsFoundInSection) {
        inCreatorsSection = false;
      }
    }

    if (inRequiredNamingSection) {
      if (isBulletLine && strippedBullet.length >= 2 && strippedBullet.length <= 60) {
        const cleanTerm = strippedBullet.replace(/[.]+$/, '').trim();
        if (cleanTerm) {
          requiredBrandTerms.push(cleanTerm);
          namingFoundInSection = true;
        }
      } else if (namingFoundInSection) {
        inRequiredNamingSection = false;
      }
    }

    if (
      inApprovedLinesSection &&
      strippedBullet.length >= 8 &&
      !/^(?:for lines|choose|never|available|refer to|select)\b/i.test(strippedBullet)
    ) {
      approvedLines.push(strippedBullet);
    } else if (
      /^[-*•]\s*["“]?[^"”\n]{8,140}\[NAME\][^"”\n]{0,80}["”]?$/i.test(lineTrim) &&
      !/\b(?:replace|placeholder|example|for lines containing)\b/i.test(lineTrim)
    ) {
      approvedLines.push(strippedBullet);
    }

    if (
      inApprovedCaptionsSection &&
      strippedBullet.length >= 16 &&
      !/^(?:select one|copy the|never|match the|include the|every caption)\b/i.test(strippedBullet)
    ) {
      approvedCaptions.push(strippedBullet);
    }

    // Parse forbidden terminology lines (e.g. NEVER use the terms "smart glasses", "AI glasses", or the word "AI")
    if (
      /\b(?:never\s+use|do\s+not\s+use|don't\s+use|forbidden\s+(?:terms?|terminology|words?))\b/i.test(
        lineTrim
      ) &&
      /["“][^"”]{1,50}["”]/.test(lineTrim)
    ) {
      const quoted = lineTrim.match(/["“]([^"”]{1,50})["”]/g) ?? [];
      for (const q of quoted) {
        const inner = q.replace(/^["“]|["”]$/g, '').trim();
        if (inner) forbiddenTerms.push(inner);
      }
    }

    // Parse required exact terminology lines (e.g. Always use the exact terms "intelligent eyewear" or "powered by Gemini")
    if (
      /\b(?:always\s+use|exact\s+terms?|approved\s+(?:product\s+)?terminology)\b/i.test(lineTrim) &&
      /["“][^"”]{2,60}["”]/.test(lineTrim)
    ) {
      const quoted = lineTrim.match(/["“]([^"”]{2,60})["”]/g) ?? [];
      for (const q of quoted) {
        const inner = q.replace(/^["“]|["”]$/g, '').trim();
        if (inner) requiredBrandTerms.push(inner);
      }
    }

    const clauses = lineTrim.split(/[;]+/);
    for (const clause of clauses) {
      const lower = clause.toLowerCase();
      const mentions = clause.match(/@[A-Za-z0-9_.]{2,40}/g) ?? [];
      for (const m of mentions) {
        const idx = clause.indexOf(m);
        const before = lower.slice(Math.max(0, idx - 42), idx);
        const isNegated =
          /\b(do not|don't|dont|never|avoid|exclude|sans|ne pas|interdit|no)\b[^.!?\n]{0,25}(tag|mention|handle|@)?$/i.test(
            before
          ) || /\b(ban|forbidden|banned)\b/i.test(before);
        if (isNegated) {
          bannedTags.push(m);
          continue;
        }

        if (inOptionalTagsSection || /\boptional\b/i.test(before)) {
          sawOptionalTaggedLine = true;
        } else {
          sawMandatoryTaggedLine = true;
        }

        const rawAfter = lower.slice(idx + m.length, Math.min(lower.length, idx + m.length + 26));
        const afterBound = rawAfter.split(/(?:,|;|\.|\/|\||\band\b|@[a-z0-9_.]+)/)[0] ?? rawAfter;
        const rawBefore = lower.slice(Math.max(0, idx - 28), idx);
        const beforeSegments = rawBefore.split(/(?:,|;|\.|\/|\||\band\b|@[a-z0-9_.]+)/);
        const beforeBound = beforeSegments[beforeSegments.length - 1] ?? rawBefore;

        const afterTt = /^\s*(?:on|for|in|\(|-|–)?\s*\b(tiktok|tik\s*tok|tt)\b/.test(afterBound);
        const afterIg = /^\s*(?:on|for|in|\(|-|–)?\s*\b(ig|insta|instagram|reels?)\b/.test(afterBound);
        const afterYt = /^\s*(?:on|for|in|\(|-|–)?\s*\b(yt|youtube|shorts?)\b/.test(afterBound);
        const afterX = /^\s*(?:on|for|in|\(|-|–)?\s*\b(x|twitter)\b/.test(afterBound);
        const afterFb = /^\s*(?:on|for|in|\(|-|–)?\s*\b(fb|facebook(?:\s+reels?)?)\b/.test(afterBound);

        const beforeTt = /\b(tiktok|tik\s*tok|tt)\b/.test(beforeBound);
        const beforeIg = /\b(ig|insta|instagram|reels?)\b/.test(beforeBound);
        const beforeYt = /\b(yt|youtube|shorts?)\b/.test(beforeBound);
        const beforeX = /(?:^|\s)\b(x|twitter)\b(?:\s*[:\-])?/.test(beforeBound);
        const beforeFb = /\b(fb|facebook(?:\s+reels?)?)\b/.test(beforeBound);

        const hasAfterPlatform = afterTt || afterIg || afterYt || afterX || afterFb;
        const mentionsTt = hasAfterPlatform ? afterTt : beforeTt;
        const mentionsIg = hasAfterPlatform ? afterIg : beforeIg;
        const mentionsYt = hasAfterPlatform ? afterYt : beforeYt;
        const mentionsX = hasAfterPlatform ? afterX : beforeX;
        const mentionsFb = hasAfterPlatform ? afterFb : beforeFb;

        if (mentionsTt) tiktokMentions.push(m);
        if (mentionsIg) reelsMentions.push(m);
        if (mentionsYt) shortsMentions.push(m);
        if (mentionsX) xMentions.push(m);
        if (mentionsFb) facebookMentions.push(m);
        if (!mentionsTt && !mentionsIg && !mentionsYt && !mentionsX && !mentionsFb) {
          generalMentions.push(m);
        }
      }

      // Catch "do not tag Name" without @ symbol
      const noTagMatch = clause.match(
        /(?:do not|don't|never|avoid)\s+(?:tag|mention)\s+([A-Z][A-Za-z0-9_.\s]{1,28})/gi
      );
      if (noTagMatch) {
        for (const seg of noTagMatch) {
          const cleaned = seg.replace(/^(?:do not|don't|never|avoid)\s+(?:tag|mention)\s+/i, '').trim();
          if (cleaned && !/^(@?anyone|@?others)$/i.test(cleaned)) {
            bannedTags.push(cleaned);
          }
        }
      }
    }
  }

  // General mentions apply to all platforms if not platform-scoped
  const finalTt = dedupeCaseInsensitive([...tiktokMentions, ...generalMentions]).filter(
    (m) => !bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );
  const finalIg = dedupeCaseInsensitive([...reelsMentions, ...generalMentions]).filter(
    (m) => !bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );
  const finalYt = dedupeCaseInsensitive([...shortsMentions, ...generalMentions]).filter(
    (m) => !bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );
  const finalX = dedupeCaseInsensitive([...xMentions, ...generalMentions]).filter(
    (m) => !bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );
  const finalFb = dedupeCaseInsensitive([...facebookMentions, ...generalMentions]).filter(
    (m) => !bannedTags.some((b) => b.toLowerCase() === m.toLowerCase())
  );

  const optionalOfficialTags = sawOptionalTaggedLine && !sawMandatoryTaggedLine;
  const firstLineTagRequired =
    /\bfirst\s+line\b[^.\n]{0,60}\b(?:tag|mention|handle|@)\b/i.test(plainText);

  // Extract explicit #hashtags and distinguish mutually exclusive FTC disclosure alternatives
  const rawHashtags = dedupeCaseInsensitive(plainText.match(/#[\p{L}\p{N}_]{2,45}/gu) ?? []).filter(
    (h) => !bannedTags.some((b) => b.toLowerCase() === h.toLowerCase())
  );

  const hasDisclosureDirective =
    /\b(?:use one of(?: these)?\s+disclosure\s+hashtags?|mandatory\s+ftc\s+disclosure|disclosure\s+hashtags?|pick one[^.\n]{0,30}disclosure)\b/i.test(
      plainText
    );
  const foundDisclosureTags = rawHashtags.filter((h) => KNOWN_DISCLOSURE_HASHTAGS.has(h.toLowerCase()));
  const disclosureHashtagOptions =
    foundDisclosureTags.length > 0 && (hasDisclosureDirective || foundDisclosureTags.length > 1)
      ? foundDisclosureTags
      : foundDisclosureTags.length === 1 && /\b(?:ftc|disclosure)\b/i.test(plainText)
      ? foundDisclosureTags
      : [];

  let requiredDisclosureHashtag: string | undefined;
  if (disclosureHashtagOptions.length > 0) {
    requiredDisclosureHashtag =
      disclosureHashtagOptions.find((h) => h.toLowerCase() === '#ad') ?? disclosureHashtagOptions[0];
  }

  const excludedDisclosureLower = new Set(
    disclosureHashtagOptions
      .filter((h) => h.toLowerCase() !== requiredDisclosureHashtag?.toLowerCase())
      .map((h) => h.toLowerCase())
  );

  const cleanForbiddenTerms = dedupeCaseInsensitive(forbiddenTerms);
  const nonDisclosureHashtags = rawHashtags.filter(
    (h) =>
      !excludedDisclosureLower.has(h.toLowerCase()) &&
      h.toLowerCase() !== requiredDisclosureHashtag?.toLowerCase() &&
      findForbiddenTermViolations(h, cleanForbiddenTerms).length === 0
  );

  const requiredHashtags = requiredDisclosureHashtag
    ? [requiredDisclosureHashtag, ...nonDisclosureHashtags]
    : nonDisclosureHashtags;

  const disclosureOnOwnLine =
    /\bdisclosure\b[^.\n]{0,80}\b(?:own\s+(?:separate\s+)?line|separate\s+line)\b/i.test(plainText);
  const disclosureFirstHashtag =
    /\bdisclosure\b[^.\n]{0,80}\bfirst\s+hashtag\b/i.test(plainText);

  let maxAdditionalHashtags: number | undefined;
  const maxAddMatch = plainText.match(
    /\b(?:up to|max(?:imum)?(?: of)?|at most)\s+(zero|one|two|three|four|five|six|seven|eight|\d+)\s+additional(?:\s+relevant)?\s+hashtags?\b/i
  );
  if (maxAddMatch) {
    const token = maxAddMatch[1].toLowerCase();
    const n = token in WORD_COUNT_MAP ? WORD_COUNT_MAP[token] : Number(token);
    if (Number.isFinite(n) && n >= 0 && n <= 12) {
      maxAdditionalHashtags = n;
    }
  }

  // Extract confirmed release date & pre-order / explicit CTA / required website domain
  let requiredReleaseDate: string | undefined;
  const dateMatch = plainText.match(
    /(?:confirmed\s+)?release\s+date\s*[:\-]?\s*([A-Za-z]+\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i
  );
  if (dateMatch?.[1]) {
    requiredReleaseDate = dateMatch[1].trim().replace(/[.,;]+$/, '');
  }

  const noLinksInCaptions =
    /\b(?:do\s+not|don't|never|no)\s+(?:include\s+)?links?\s+in\s+(?:the\s+)?captions?\b|\bno\s+urls?\s+in\s+captions?\b/i.test(
      plainText
    );

  let requiredDomain: string | undefined;
  if (!noLinksInCaptions) {
    const domainMatch = plainText.match(
      /\b(?:direct\s+viewers\s+to|direct\s+to|visit|link\s+to|mention)\s+(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z]{2,})+)\b/i
    );
    if (domainMatch?.[1]) {
      requiredDomain = domainMatch[1].toLowerCase();
    }
  }

  let requiredCta: string | undefined = headingCtaLine;
  if (!requiredCta) {
    const quotedCtaMatch = plainText.match(
      /(?:pre-?order\s+(?:call\s+to\s+action|cta)|call\s+to\s+action)\s*(?:,?\s*such\s+as|:)?\s*["“]([^"”]{3,50})["”]/i
    );
    if (quotedCtaMatch?.[1]) {
      requiredCta = quotedCtaMatch[1].trim();
    } else if (/\bpre-?order\s+(?:call\s+to\s+action|cta|now)\b/i.test(plainText)) {
      requiredCta = 'Pre-order now.';
    } else if (requiredDomain) {
      requiredCta = requiredDomain;
    }
  }

  // Extract approved creators / fighters list (inline OR collected from bullet list above)
  const creatorMatches = [
    ...plainText.matchAll(/(?:creator(?:'s)?\s+name|reactions?\s+from|featuring\s+[^(.\n]+)\s*[:(]\s*([A-Z][^.\n)]+)/gi),
  ];
  for (const cm of creatorMatches) {
    const body = cm[1] || '';
    const tokens = body
      .split(/,|\band\b|\bor\b/gi)
      .map((s) => s.trim().replace(/[.)]+$/, ''))
      .filter((s) => /^[A-Z][A-Za-z0-9_-]{1,20}$/.test(s));
    if (tokens.length >= 2) {
      approvedCreatorsRaw.push(...tokens);
    }
  }
  const approvedCreators = dedupeCaseInsensitive(approvedCreatorsRaw);

  // Approved platforms (including X and Facebook Reels)
  const approvedPlatforms: ApprovedPlatformKey[] = [];
  if (/\btiktok\b/i.test(plainText)) approvedPlatforms.push('tiktok');
  if (/\b(?:instagram\s+reels?|reels?)\b/i.test(plainText)) approvedPlatforms.push('reels');
  if (/\b(?:youtube\s+shorts?|shorts)\b/i.test(plainText)) approvedPlatforms.push('shorts');
  if (/\b(?:facebook\s+reels?|facebook|fb\s+reels?)\b/i.test(plainText)) approvedPlatforms.push('facebook');
  if (
    /(?:platforms?|optimize\s+for|prepare\s+clips\s+for|reels?,|shorts?,)\s*(?:and\s+)?\bx\b\.?|^[-*•]\s*x(?:\s*\(twitter\))?\.?\s*$/im.test(
      plainText
    )
  ) {
    approvedPlatforms.push('x');
  }

  // Extract explicit language mandate
  let captionLanguageOverride: string | undefined;
  const langMatch = plainText.match(
    /(?:all\s+content[^.\n]{0,80}|commentary[^.\n]{0,60}|captions?[^.\n]{0,60}|on-screen\s+text[^.\n]{0,40})\bmust\s+be\s+in\s+(english|french|français|francais|arabic|spanish|german|japanese)\b/i
  );
  if (langMatch?.[1]) {
    captionLanguageOverride = normalizeLanguageName(langMatch[1]);
  }

  // Extract clip duration ranges (skip hook-window phrases like "first 1-3 seconds")
  let targetMinDurationSec: number | undefined;
  let targetMaxDurationSec: number | undefined;
  const rangeRegex = /(\d{1,3})\s*(?:-|to|–)\s*(\d{1,3})\s*(?:s|sec|secs|seconds|secondes)\b/gi;
  let rm: RegExpExecArray | null;
  while ((rm = rangeRegex.exec(plainText)) !== null) {
    const a = Number(rm[1]);
    const b = Number(rm[2]);
    const beforeRange = plainText.slice(Math.max(0, rm.index - 36), rm.index).toLowerCase();
    if (/\b(?:first|opening|hook|intro|initial)\b/.test(beforeRange) || b < 10) {
      continue;
    }
    if (a >= 5 && b > a && b <= 180) {
      targetMinDurationSec = a;
      targetMaxDurationSec = b;
      break;
    }
  }
  if (!targetMaxDurationSec) {
    const underMatch = plainText.match(
      /\b(?:under|max|maximum|<=)\s*(\d{1,3})\s*(?:s|sec|secs|seconds|secondes)\b/i
    );
    if (underMatch) {
      const m = Number(underMatch[1]);
      if (m >= 10 && m <= 180) targetMaxDurationSec = m;
    }
  }

  const lowerAll = plainText.toLowerCase();

  const noBlurBackground =
    /\b(no blurred backgrounds?|no blur(?:red)?|without blur(?:red)?|never blur)\b/.test(lowerAll);
  const isGamingSplitBrief =
    /\b(facecam.*gameplay|gameplay.*facecam|streamer.*gameplay|cam on top|viral gaming split[\s-]?screen|reaction\s*\+\s*gameplay|streamer reaction)\b/.test(
      lowerAll
    );

  let preferredCropMode: CropFocusMode | 'auto' | undefined;
  if (
    isGamingSplitBrief ||
    /\b(split[\s-]?screen|dual[\s-]?panel|side[\s-]?by[\s-]?side stack)\b/.test(lowerAll)
  ) {
    preferredCropMode = 'split-screen';
  } else if (/\b(picture[\s-]?in[\s-]?picture|pip\b|corner inset)\b/.test(lowerAll)) {
    preferredCropMode = 'pip-focus';
  } else if (
    !noBlurBackground &&
    /\b(fit[\s-]?blur|uncropped|keep slides|full screen|no crop|show full slide)\b/.test(lowerAll)
  ) {
    preferredCropMode = 'fit-blur';
  } else if (/\b(speaker[\s-]?switching|auto[\s-]?speaker)\b/.test(lowerAll)) {
    preferredCropMode = 'auto-speaker';
  } else if (
    /\b(dynamic zoom|dynamic reframing|zoom in|item tracking|track product|follow subject|product[\s-]?focused|clearly visible throughout|keep\s+(?:the\s+)?(?:eyewear|product|action)\b[^.\n]{0,40}\bvisible)\b/.test(
      lowerAll
    )
  ) {
    preferredCropMode = 'ai-dynamic-focus';
  }

  let preferredJumpCutPacing: JumpCutPacing | undefined;
  if (/\b(no jump[\s-]?cuts?|keep pauses|natural full timing|no dead[\s-]?air trim)\b/.test(lowerAll)) {
    preferredJumpCutPacing = 'off';
  } else if (
    /\b(aggressive jump[\s-]?cuts?|super fast cuts|fast[\s-]?paced(?:\s+editing)?|fast[\s-]?paced jump)\b/.test(
      lowerAll
    )
  ) {
    preferredJumpCutPacing = 'aggressive';
  } else if (
    /\b(jump[\s-]?cuts?|remove dead air|remove\s+(?:unnecessary\s+)?pauses|dead\s+time|trim silence|cut pauses|tight pacing|fast pacing|clean cuts)\b/.test(
      lowerAll
    )
  ) {
    preferredJumpCutPacing = 'tight';
  }

  const originalAudioOnly =
    /\b(?:use\s+)?only\s+(?:the\s+)?(?:music|audio)\s+(?:and\s+audio\s+)?from\s+(?:the\s+)?(?:provided|official|original)|\bpreserve\s+(?:the\s+)?(?:original|official)\s+footage(?:'s|s)?\s+(?:audio|music)\b|\braw\s+audio\s+only\b/.test(
      lowerAll
    );

  const noExternalMusic =
    originalAudioOnly ||
    /\b(no background music|no music|no external music|without external music|do not add external music|don't add external music|never add external music|do not add[^.\n]{0,30}trending sounds?|no unrelated[^.\n]{0,30}sounds?|voice only|no bgm|sans musique)\b/.test(
      lowerAll
    );

  const noAiVoice =
    /\b(no ai voiceovers?|no ai narration|no ai-generated voices?|no cloned voices?|no ai voices?)\b/.test(
      lowerAll
    );

  const noExcessiveEffects =
    /\b(avoid excessive effects|no excessive effects|avoid flashy effects|avoid unnecessary effects|without excessive effects|effects?\s+that\s+hide\s+the\s+(?:fighters?|action|subject)|keep edits clean|distracting effects)\b/.test(
      lowerAll
    );

  let preferredBgmVibe: BgmVibe | undefined;
  if (noExternalMusic) {
    preferredBgmVibe = 'none';
  } else if (/\b(upbeat|holiday|happy|pop music|cheerful)\b/.test(lowerAll)) {
    preferredBgmVibe = 'upbeat-pop';
  } else if (/\b(lo[\s-]?fi|chill|warm groove)\b/.test(lowerAll)) {
    preferredBgmVibe = 'lofi-warm';
  } else if (
    /\b(hype\s+(?:beat|music|bgm|audio|track)|energetic\s+(?:beat|music|bgm)|trap\s+(?:beat|music)|intense\s+beat|gaming\s+(?:music|bgm))\b/.test(
      lowerAll
    )
  ) {
    preferredBgmVibe = 'hype-beat';
  } else if (/\b(cinematic|emotional pad|orchestral)\b/.test(lowerAll)) {
    preferredBgmVibe = 'cinematic-warm';
  }

  const explicitNoSfx =
    /\b(no sound effects|no sfx|without sound effects|voice only|raw audio only|sans bruitage|sans effets sonores|do not add[^.\n]{0,30}trending sounds?|no unrelated[^.\n]{0,30}sounds?)\b/.test(
      lowerAll
    );

  let preferredSfxMode: SfxMode | undefined;
  if (explicitNoSfx || originalAudioOnly || noExternalMusic) {
    preferredSfxMode = 'none';
  } else if (noExcessiveEffects) {
    preferredSfxMode = 'subtle-clean';
  } else if (/\b(playful sfx|viral sfx|memes? sfx|pop sound effects?|cartoon pops?)\b/.test(lowerAll)) {
    preferredSfxMode = 'playful-viral';
  } else if (/\b(dramatic sfx|shock boom|cinematic sfx)\b/.test(lowerAll)) {
    preferredSfxMode = 'dramatic-impact';
  }

  const whiteOutlineText =
    /\bwhite\s+(?:on[\s-]?screen\s+)?(?:text|captions?|subtitles?)\s+with\s+(?:a\s+)?black\s+outline\b/.test(
      lowerAll
    );

  const protectProductAndFaceSafeZone =
    /\b(?:away\s+from|clear\s+of)\s+(?:the\s+)?(?:eyewear|product|faces?)\b|\bkeep\s+(?:the\s+)?(?:eyewear|product|action)\b[^.\n]{0,45}\b(?:clearly\s+)?visible\b|\beffects?\s+that\s+hide\s+the\s+(?:fighters?|action|subject)\b/.test(
      lowerAll
    );

  const requireEntityEventOnScreen =
    /\b(?:name|show|put|display)\s+(?:the\s+)?(?:fighter|player|creator|artist|performer|speaker)\s+and\s+(?:the\s+)?(?:event|match|show|game)\s+on\s+screen\b|\bname\s+the\s+fighter\s+and\s+event\b/.test(
      lowerAll
    );

  let preferredSubtitleStyle: SubtitleStylePreset | 'auto' | undefined;
  let preferredHighlightColor: string | undefined;
  if (whiteOutlineText) {
    preferredSubtitleStyle = 'clean';
    preferredHighlightColor = '#FFFFFF';
  } else if (
    /\b(white[\s-]*(?:and|&|\/)[\s-]*yellow|yellow[\s-]*(?:and|&|\/)[\s-]*white|yellow\s+(?:subtitles?|captions?))\b/.test(
      lowerAll
    )
  ) {
    preferredSubtitleStyle = 'karaoke-pop';
    preferredHighlightColor = '#FACC15';
  } else if (/\b(minimal captions?|subtle subtitles?)\b/.test(lowerAll)) {
    preferredSubtitleStyle = 'minimal-caption';
  } else if (/\b(karaoke|word[\s-]?by[\s-]?word|pop captions?|dynamic.*subtitles?)\b/.test(lowerAll)) {
    preferredSubtitleStyle = 'karaoke-pop';
  } else if (/\b(bold highlight|bold captions?)\b/.test(lowerAll)) {
    preferredSubtitleStyle = 'bold-highlight';
  } else if (
    /\b(clean subtitles?|clean captions?|readable subtitles?|readable\s+(?:on[\s-]?screen\s+)?captions?|readable english on-screen text|concise,?\s+readable.*on-screen text)\b/.test(
      lowerAll
    )
  ) {
    preferredSubtitleStyle = 'clean';
  }

  const explicitlyForbidsVoiceAlter =
    /\b(no|never|do not|don't|dont|preserve)\s+(?:voice\s+)?(?:alter|altering|pitch|speed\s*up|chipmunk|modify)\b|\b(?:never|do not|don't)\s+alter\s+(?:the\s+)?voice\b/.test(
      lowerAll
    );
  const preserveVoiceIntegrity =
    explicitlyForbidsVoiceAlter || !/\b(speed up voice|chipmunk|alter voice)\b/.test(lowerAll);

  const requiresLogoWatermark =
    /\b(?:must\s+include|include)\b[^.\n]{0,60}\b(?:campaign|official|brand)?\s*logo\b[^.\n]{0,40}\bwatermark\b|\buse\s+the\s+supplied\s+logo\b|\bofficial\b[^.\n]{0,40}\blogo\s+watermark\b/.test(
      lowerAll
    );

  const requiresOriginalCommentary =
    /\b(add\s+your\s+own\s+original\s+(?:reaction|commentary)|every\s+clip\s+must\s+contain\s+original\s+(?:personal\s+)?commentary|simply\s+reposting[^.\n]{0,40}not\s+allowed|rather\s+than\s+exporting\s+a\s+simple\s+repost)\b/.test(
      lowerAll
    );

  const requiresProductInteraction =
    /\b(?:interacting\s+with|holding,\s+trying|product[\s-]?focused|without\s+(?:meaningful\s+)?eyewear\s+interaction|wearing[^.\n]{0,40}without\s+interacting[^.\n]{0,30}not\s+sufficient|main\s+focus\s+of\s+every\s+clip)\b/.test(
      lowerAll
    );

  const approvedCopyOnly =
    /\b(?:selected\s+from\s+(?:the\s+)?approved\s+lists?|approved\s+lines?\s+only|approved\s+captions?\s+only|never\s+(?:invent|write\s+original|paraphrase|modify)\s+[^.\n]{0,40}(?:approved\s+wording|captions?)|copy\s+the\s+(?:selected\s+)?(?:approved\s+line|caption)\s+exactly|copied\s+exactly\s+from\s+(?:the\s+)?(?:uploaded\s+)?campaign\s+brief|use\s+only\s+approved\s+on-screen\s+lines?|never\s+write\s+your\s+own\s+caption)\b/.test(
      lowerAll
    );

  const noInventedHashtags =
    /\b(?:do\s+not|don't|never)\s+invent\s+(?:extra\s+)?hashtags?\b|\bno\s+(?:invented|unapproved)\s+hashtags?\b/.test(
      lowerAll
    );

  const neverMislabelAsGameplay =
    /\bnever\s+mislabel\b[^.\n]{0,60}\bgameplay\b|\bnot\s+gameplay\b/.test(lowerAll);

  const noOtherTitleComparisons =
    /\b(?:do\s+not|don't|never|no)\s+compare\b[^.\n]{0,80}\b(?:other|titles?|games?)\b/.test(lowerAll);

  const noExaggeratedHooks =
    /\b(?:no|never\s+use|do\s+not\s+use|don't\s+use)\s+(?:exaggerated|misleading|clickbait)\s+hooks?\b|\bno\s+(?:rage\s+bait|clickbait)\b|\bengagement\s+bait\b|\b(?:misleading\s+narratives?|fabricated\s+statements?)\b|\b(?:do\s+not|don't|never)\s+(?:invent|fabricate)\s+(?:technical\s+)?(?:claims?|statistics?|quotes?)\b/.test(
      lowerAll
    );

  const noLeaksOrSpeculation =
    /\bno\s+(?:leaks?|spoilers?|speculation)\b|\bbefore\s+they\s+are\s+officially\s+confirmed\b|\bpotential\s+matchup\s+as\s+officially\s+confirmed\b|\bunconfirmed\s+(?:matchups?|results?|fights?)\b/.test(
      lowerAll
    );

  const noRawReposts =
    /\b(?:no|never(?:\s+post|\s+upload)?|do not|don't|dont|avoid)\s+(?:raw\s+reposts?|reposting\s+raw|raw\s+unopened\s+clips?|simple\s+repost|stolen\s+clips?)\b|\bmix\s*(?:&|and)\s*match\b|\bsimply\s+reposting\b[^.\n]{0,30}\bnot\s+allowed\b/.test(
      lowerAll
    );

  if (/\b(?:children|minors)\s+in\s+(?:any\s+)?footage\b/i.test(plainText)) {
    hardNoRestrictionsRaw.push('No children/minors in any footage');
  }
  if (/\bviolence\s+outside\s+(?:the\s+)?ring\b/i.test(plainText)) {
    hardNoRestrictionsRaw.push('No violence outside the ring');
  }
  if (/\b(?:gambling|betting\s+odds|betting\s+picks?)\b/i.test(plainText)) {
    hardNoRestrictionsRaw.push('No gambling, betting odds, or betting picks');
  }
  if (/\bmedical\s+claims?\b/i.test(plainText)) {
    hardNoRestrictionsRaw.push('No medical claims');
  }

  // Audience & performance gates
  let minUsAudiencePct: number | undefined;
  const usMatch = plainText.match(
    /\bat\s+least\s+(\d{1,3})\s*%\s+of\s+views\s+must\s+come\s+from\s+(?:the\s+)?united\s+states\b/i
  );
  if (usMatch?.[1]) minUsAudiencePct = Number(usMatch[1]);

  let minEngagementPct: number | undefined;
  const engMatch = plainText.match(
    /(?:minimum\s+engagement\s+rate\s*[:\-]?\s*|achieve\s+at\s+least\s+)(\d+(?:\.\d+)?)\s*%|\bat\s+least\s+(\d+(?:\.\d+)?)\s*%\s+(?:actual\s+)?engagement\b/i
  );
  if (engMatch?.[1] || engMatch?.[2]) minEngagementPct = Number(engMatch[1] || engMatch[2]);

  let minPublicDays: number | undefined;
  const pubMatch = plainText.match(/\bpublic\s+for\s+at\s+least\s+(\d{1,3})\s+days\b/i);
  if (pubMatch?.[1]) minPublicDays = Number(pubMatch[1]);

  return {
    tiktokMentions: finalTt,
    reelsMentions: finalIg,
    shortsMentions: finalYt,
    xMentions: finalX,
    facebookMentions: finalFb,
    optionalOfficialTags,
    firstLineTagRequired,
    requiredHashtags,
    disclosureHashtagOptions,
    requiredDisclosureHashtag,
    disclosureOnOwnLine,
    disclosureFirstHashtag,
    maxAdditionalHashtags,
    requiredReleaseDate,
    requiredCta,
    requiredCampaignLine: headingCampaignLine,
    requiredDomain,
    noLinksInCaptions,
    captionLanguageOverride,
    bannedTags: dedupeCaseInsensitive(bannedTags),
    forbiddenTerms: cleanForbiddenTerms,
    requiredBrandTerms: dedupeCaseInsensitive(requiredBrandTerms),
    approvedCopyOnly,
    approvedLines: dedupeCaseInsensitive(approvedLines),
    approvedCaptions: dedupeCaseInsensitive(approvedCaptions),
    approvedCreators,
    approvedPlatforms,
    noInventedHashtags,
    targetMinDurationSec,
    targetMaxDurationSec,
    preferredCropMode,
    preferredJumpCutPacing,
    preferredBgmVibe,
    preferredSfxMode,
    preferredSubtitleStyle,
    preferredHighlightColor,
    whiteOutlineText,
    protectProductAndFaceSafeZone,
    requireEntityEventOnScreen,
    preserveVoiceIntegrity,
    noExternalMusic,
    originalAudioOnly,
    noAiVoice,
    noExcessiveEffects,
    requiresLogoWatermark,
    requiresOriginalCommentary,
    requiresProductInteraction,
    neverMislabelAsGameplay,
    noOtherTitleComparisons,
    noExaggeratedHooks,
    noLeaksOrSpeculation,
    noRawReposts,
    noBlurBackground,
    isGamingSplitBrief,
    hardNoRestrictions: dedupeCaseInsensitive(hardNoRestrictionsRaw),
    minUsAudiencePct,
    minEngagementPct,
    minPublicDays,
  };
}
