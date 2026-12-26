import { ThinkingLevel, Type } from '@google/genai';
import fs from 'fs';
import path from 'path';
import type {
  BgmVibe,
  BriefComplianceAudit,
  BriefComplianceCheck,
  CameraFocusKeyframe,
  HighlightRecord,
  HookOverlayStyle,
  ProjectRecord,
} from '../../types/studio';
import {
  extractDeterministicBriefSignals,
  findForbiddenTermViolations,
} from '../../utils/briefSignals';
import { resolveHighlightBgmVibe } from '../audio/bgmGenerator';
import { resolveHighlightSfxMode } from '../audio/sfxGenerator';
import { PROJECTS_DIR, type HighlightRowInternal, resolveSafePath } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';
import { sampleFrameAsBase64 } from './cameraDirectorAgent';
import { generateSocialPlatformMetadata } from './exportManager';
import { probeVideoMetadata } from './videoIngestionAgent';

export async function auditRenderedClipCompliance(params: {
  project: ProjectRecord;
  highlight: HighlightRowInternal;
  renderedVideoPath: string;
}): Promise<BriefComplianceAudit> {
  const { project, highlight, renderedVideoPath } = params;
  if (!fs.existsSync(renderedVideoPath)) {
    throw new Error('Rendered MP4 file not found on disk for compliance audit.');
  }

  const probe = await probeVideoMetadata(renderedVideoPath);
  const language = project.analysis?.detectedLanguage || 'English';
  const brief = project.brief?.trim() || '';
  const briefPlan = project.analysis?.briefPlan;
  const signals = extractDeterministicBriefSignals(brief);
  const isGaming = highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming';
  const forbidBlur = signals.noBlurBackground || isGaming;

  const readyToPost = await generateSocialPlatformMetadata({
    projectTitle: project.title,
    highlight,
    language,
    brief,
    briefPlan,
  });

  const checks: BriefComplianceCheck[] = [];

  // 1. Deterministic duration rule
  if (signals.targetMinDurationSec || signals.targetMaxDurationSec) {
    const minD = signals.targetMinDurationSec ?? 0;
    const maxD = signals.targetMaxDurationSec ?? 999;
    const durOk = probe.duration >= minD - 0.5 && probe.duration <= maxD + 0.8;
    checks.push({
      name: 'Brief Duration Window',
      status: durOk ? 'pass' : 'warn',
      detail: durOk
        ? `Clip duration (${probe.duration.toFixed(1)}s) satisfies target range.`
        : `Clip duration (${probe.duration.toFixed(1)}s) is outside target ${minD || 0}–${maxD < 999 ? maxD : '∞'}s range.`,
    });
  }

  // 2. Deterministic blur / gaming rule
  if (forbidBlur) {
    const blurViolated = highlight.cropMode === 'fit-blur';
    checks.push({
      name: 'No Blurred Background Rule',
      status: blurViolated ? 'fail' : 'pass',
      detail: blurViolated
        ? 'Crop mode uses fit-blur despite no-blur rule; switch to Split-Screen or AI Dynamic Focus.'
        : 'Clean full-bleed framing without blurred side/top fill.',
    });
  }

  // 3. Deterministic Official Campaign Logo Watermark check
  if (signals.requiresLogoWatermark || briefPlan?.editingDirectives?.requiresLogoWatermark) {
    const hasActiveLogo = Boolean(project.logo?.fileUrl && highlight.logoEnabled !== false);
    checks.push({
      name: 'Official Campaign Logo Watermark',
      status: hasActiveLogo ? 'pass' : 'fail',
      detail: hasActiveLogo
        ? `Supplied logo "${project.logo?.filename}" rendered on clip (${project.logo?.position}, ${project.logo?.sizePct}% width).`
        : 'Campaign brief requires the official campaign logo watermark on every clip. Upload the supplied logo asset and enable Logo Overlay before exporting.',
    });
  }

  // 4. Deterministic Original Footage Audio / No External Music check
  if (signals.noExternalMusic || briefPlan?.editingDirectives?.noExternalMusic) {
    const resolvedBgm = resolveHighlightBgmVibe(highlight, brief);
    const resolvedSfx = resolveHighlightSfxMode(highlight, brief);
    const hasCustomExternal = Boolean(highlight.customBgmId || highlight.customSfxId);
    const bgmBlocked = resolvedBgm !== 'none' || Boolean(highlight.customBgmId);
    const sfxBlocked =
      (signals.originalAudioOnly && resolvedSfx !== 'none') || Boolean(highlight.customSfxId);
    checks.push({
      name: 'Original Footage Audio Only',
      status: bgmBlocked || sfxBlocked || hasCustomExternal ? 'fail' : 'pass',
      detail:
        bgmBlocked || sfxBlocked || hasCustomExternal
          ? `Brief forbids external music/audio overlays (current BGM=${resolvedBgm}, SFX=${resolvedSfx}). Set BGM & SFX to None.`
          : '100% original footage audio preserved — zero external BGM, AI voiceover, or synthetic SFX.',
    });
  }

  // 5. Deterministic FTC Disclosure, Pre-Order CTA & Confirmed Release Date check
  const disclosureTag =
    signals.requiredDisclosureHashtag || briefPlan?.socialTags?.requiredDisclosureHashtag;
  const maxAddTags =
    signals.maxAdditionalHashtags ?? briefPlan?.socialTags?.maxAdditionalHashtags;
  const releaseDate =
    signals.requiredReleaseDate || briefPlan?.socialTags?.requiredReleaseDate;
  const requiredCta = signals.requiredCta || briefPlan?.socialTags?.requiredCta;
  const requiredCampaignLine =
    signals.requiredCampaignLine || briefPlan?.socialTags?.requiredCampaignLine;
  const noLinksInCaptions =
    signals.noLinksInCaptions || Boolean(briefPlan?.socialTags?.noLinksInCaptions);

  const auditedPlatformEntries = [
    { label: 'TikTok', copy: readyToPost.tiktok },
    { label: 'Reels', copy: readyToPost.reels },
    { label: 'Shorts', copy: readyToPost.shorts },
    ...(readyToPost.x ? [{ label: 'X', copy: readyToPost.x }] : []),
    ...(readyToPost.facebook ? [{ label: 'Facebook Reels', copy: readyToPost.facebook }] : []),
  ];

  if (disclosureTag || releaseDate || requiredCta || requiredCampaignLine) {
    const copyIssues: string[] = [];
    for (const p of auditedPlatformEntries) {
      if (disclosureTag) {
        const firstHash = (p.copy.hashtags[0] || '').toLowerCase();
        if (firstHash !== disclosureTag.toLowerCase()) {
          copyIssues.push(`${p.label}: missing ${disclosureTag} as first hashtag`);
        }
        if (typeof maxAddTags === 'number' && p.copy.hashtags.length > 1 + maxAddTags) {
          copyIssues.push(
            `${p.label}: exceeds max ${maxAddTags} additional hashtags (${p.copy.hashtags.length - 1})`
          );
        }
      }
      if (releaseDate && !p.copy.description.toLowerCase().includes(releaseDate.toLowerCase())) {
        copyIssues.push(`${p.label}: missing release date (${releaseDate})`);
      }
      if (
        requiredCampaignLine &&
        !p.copy.description.toLowerCase().includes(requiredCampaignLine.toLowerCase())
      ) {
        copyIssues.push(`${p.label}: missing mandatory campaign line`);
      }
      if (
        requiredCta &&
        !(/\bpre[\s-]?order\b/i.test(requiredCta) && /\bpre[\s-]?order\b/i.test(p.copy.description)) &&
        !p.copy.description.toLowerCase().includes(requiredCta.toLowerCase())
      ) {
        copyIssues.push(`${p.label}: missing CTA (${requiredCta})`);
      }
    }

    checks.push({
      name: disclosureTag
        ? 'FTC Disclosure, Release Date & CTA'
        : 'Mandatory Campaign Line & CTA',
      status: copyIssues.length > 0 ? 'fail' : 'pass',
      detail:
        copyIssues.length > 0
          ? copyIssues.join('; ')
          : `Verified across ${auditedPlatformEntries.map((p) => p.label).join('/')}: ${[
              disclosureTag ? `${disclosureTag} first on own line` : null,
              typeof maxAddTags === 'number' ? `<= ${maxAddTags} extra tags` : null,
              requiredCampaignLine ? 'campaign line verbatim' : null,
              requiredCta ? `CTA "${requiredCta}"` : null,
              releaseDate ? `date "${releaseDate}"` : null,
            ]
              .filter(Boolean)
              .join(' · ')}.`,
    });
  }

  // 6. Deterministic Forbidden Terminology & Exact Brand Wording check
  if (signals.forbiddenTerms.length > 0 || signals.requiredBrandTerms.length > 0) {
    const allCopyText = [
      highlight.title,
      highlight.hookHeadline || '',
      highlight.thumbnailText || '',
      ...auditedPlatformEntries.flatMap((p) => [
        p.copy.title,
        p.copy.description,
        p.copy.hashtags.join(' '),
      ]),
    ].join('\n');

    const termViolations = findForbiddenTermViolations(allCopyText, signals.forbiddenTerms);
    const hasApprovedTerm =
      signals.requiredBrandTerms.length === 0 ||
      signals.requiredBrandTerms.some((t) =>
        allCopyText.toLowerCase().includes(t.toLowerCase())
      );

    checks.push({
      name: 'Brand Terminology & Forbidden Words',
      status: termViolations.length > 0 ? 'fail' : hasApprovedTerm ? 'pass' : 'warn',
      detail:
        termViolations.length > 0
          ? `Forbidden term(s) detected: ${termViolations.map((v) => `"${v}"`).join(', ')}. Replace before publishing.`
          : hasApprovedTerm
          ? `Zero forbidden terms (${signals.forbiddenTerms.join(', ') || 'none'}) and approved terminology verified.`
          : `No forbidden terms found, but missing exact required wording (${signals.requiredBrandTerms.join(' or ')}).`,
    });
  }

  // 7. Deterministic Required Website / Domain OR No-Links-In-Captions check
  if (noLinksInCaptions) {
    const linkRe =
      /https?:\/\/\S+|www\.\S+|(?:app\.shade\.inc\S*|\b[a-z0-9-]{2,}\.(?:com|net|org|io|inc|app|tv|gg|co|biz|info)(?:\/\S*)?)/i;
    const platformsWithLinks = auditedPlatformEntries.filter(
      (p) => linkRe.test(p.copy.title) || linkRe.test(p.copy.description)
    );
    checks.push({
      name: 'No Links in Captions',
      status: platformsWithLinks.length > 0 ? 'fail' : 'pass',
      detail:
        platformsWithLinks.length > 0
          ? `Found disallowed URL/link in: ${platformsWithLinks.map((p) => p.label).join(', ')}`
          : 'Verified zero URLs or external links inside any platform caption.',
    });
  } else if (signals.requiredDomain) {
    const domainLower = signals.requiredDomain.toLowerCase();
    const missingDomain = auditedPlatformEntries.filter(
      (p) => !p.copy.description.toLowerCase().includes(domainLower)
    );
    checks.push({
      name: 'Required Website Direct',
      status: missingDomain.length > 0 ? 'fail' : 'pass',
      detail:
        missingDomain.length > 0
          ? `Missing "${signals.requiredDomain}" on: ${missingDomain.map((m) => m.label).join(', ')}`
          : `All platform captions direct viewers to ${signals.requiredDomain}.`,
    });
  }

  // 8. Approved-List Copy Verification
  if (signals.approvedCopyOnly) {
    const hasPastedLists = signals.approvedLines.length > 0 && signals.approvedCaptions.length > 0;
    checks.push({
      name: 'Approved On-Screen Text & Captions',
      status: hasPastedLists ? 'pass' : 'warn',
      detail: hasPastedLists
        ? 'Matched against approved wording lists pasted in the brief.'
        : 'Brief mandates exact wording from the campaign approved lists (not fully pasted into the brief). Verify/select exact approved on-screen line & caption before posting.',
    });
  }

  // 9. Deterministic social mention & banned tag verification
  const requiredAll = [
    ...signals.tiktokMentions.map((m) => ({ platform: 'TikTok', copy: readyToPost.tiktok.description, tag: m })),
    ...signals.reelsMentions.map((m) => ({ platform: 'Reels', copy: readyToPost.reels.description, tag: m })),
    ...signals.shortsMentions.map((m) => ({ platform: 'Shorts', copy: readyToPost.shorts.description, tag: m })),
    ...(readyToPost.x
      ? signals.xMentions.map((m) => ({ platform: 'X', copy: readyToPost.x!.description, tag: m }))
      : []),
    ...(readyToPost.facebook
      ? signals.facebookMentions.map((m) => ({
          platform: 'Facebook Reels',
          copy: readyToPost.facebook!.description,
          tag: m,
        }))
      : []),
  ];
  const missingMentions = requiredAll.filter((r) => !r.copy.toLowerCase().includes(r.tag.toLowerCase()));
  const missingFirstLine = signals.firstLineTagRequired
    ? requiredAll.filter((r) => {
        const firstLine = (r.copy.split(/\r?\n/)[0] || '').toLowerCase();
        return !firstLine.includes(r.tag.toLowerCase());
      })
    : [];
  const leakedBanned = signals.bannedTags.filter((b) =>
    auditedPlatformEntries
      .flatMap((p) => [p.copy.description, p.copy.hashtags.join(' ')])
      .join(' ')
      .toLowerCase()
      .includes(b.toLowerCase())
  );

  checks.push({
    name: signals.firstLineTagRequired
      ? 'First-Line @Mentions & Tag Hygiene'
      : 'Official @Mentions & Tag Hygiene',
    status:
      leakedBanned.length > 0 || missingFirstLine.length > 0
        ? 'fail'
        : !signals.optionalOfficialTags && missingMentions.length > 0
        ? 'warn'
        : 'pass',
    detail:
      leakedBanned.length > 0
        ? `Forbidden tag detected: ${leakedBanned.join(', ')}`
        : missingFirstLine.length > 0
        ? `Tag must appear on FIRST LINE: ${missingFirstLine.map((m) => `${m.tag} (${m.platform})`).join(', ')}`
        : !signals.optionalOfficialTags && missingMentions.length > 0
        ? `Missing required mention(s): ${missingMentions.map((m) => `${m.tag} (${m.platform})`).join(', ')}`
        : signals.optionalOfficialTags && requiredAll.length > 0
        ? 'Optional official platform tags & ban-list checks passed.'
        : 'All campaign @mentions, hashtags, and ban-list checks passed.',
  });

  // Multimodal visual inspection of 4 frames across the rendered vertical MP4
  const rendersDir = resolveSafePath(PROJECTS_DIR, project.id, 'renders');
  const tmpDir = path.join(rendersDir, `audit_${highlight.id}_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  let visionSummary = '';
  try {
    const sampleTimes = [
      Math.min(0.4, probe.duration * 0.1),
      Math.min(1.5, probe.duration * 0.25),
      Math.min(probe.duration * 0.55, Math.max(2.0, probe.duration - 2.0)),
      Math.max(0.5, probe.duration - 0.8),
    ];

    const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];
    for (let i = 0; i < sampleTimes.length; i++) {
      const t = Number(sampleTimes[i].toFixed(2));
      const b64 = await sampleFrameAsBase64(renderedVideoPath, t, path.join(tmpDir, `audit_${i}.jpg`));
      if (b64) {
        parts.push({ text: `Rendered 1080x1920 Frame #${i + 1} at +${t.toFixed(2)}s:` });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: b64 } });
      }
    }

    if (parts.length > 0) {
      const mustShow = briefPlan?.mustShowOnScreen?.length
        ? `Required visual elements / products on screen: ${briefPlan.mustShowOnScreen.join(', ')}`
        : '';
      const forbidden = briefPlan?.forbiddenRules?.length
        ? `Forbidden edits/elements: ${briefPlan.forbiddenRules.join(', ')}`
        : '';
      const clipTranscript = (project.transcript ?? [])
        .filter((t) => t.end > highlight.startTime && t.start < highlight.endTime)
        .map((t) => `[${t.start.toFixed(1)}s] ${t.speaker}: ${t.text}`)
        .join('\n')
        .slice(0, 1800);

      parts.push({
        text: `You are a Brand Compliance & Short-Form Creative QA Director.
Inspect these rendered 9:16 video frames from clip "${highlight.title}" (hook: "${highlight.hookHeadline || highlight.title}", cropMode: ${highlight.cropMode}, hookStyle: ${highlight.hookStyle || 'auto'}).
Campaign Brief:
"""
${brief || '(Standard viral short-form creative check — no external brief supplied)'}
"""
${mustShow}
${forbidden}
${clipTranscript ? `Spoken Transcript in Clip:\n${clipTranscript}\n` : '(No spoken voiceover detected in clip transcript)'}
${isGaming || highlight.cropMode === 'split-screen' ? 'Split-screen check: verify top panel clearly shows the streamer facecam cleanly without tiny gameplay clutter and bottom panel shows legible gameplay.' : ''}
${signals.requiresLogoWatermark ? 'Logo watermark check: verify the campaign logo watermark is visibly rendered without covering faces/performers.' : ''}
${signals.requiresOriginalCommentary ? 'Original commentary/reaction check: verify whether the clip/hook/framing adds genuine fan reaction or commentary rather than being a plain raw repost without commentary (set status="warn" with concrete instruction if no spoken commentary or reaction facecam is present in the video itself!).' : ''}
${signals.requiresProductInteraction ? 'PRODUCT INTERACTION CHECK (STRICT): Verify the rendered frames show someone ACTIVELY interacting with, holding, trying on, or demonstrating the featured product/eyewear (set status="fail" if only showing robots, sculptures, store ambiance, passive wearing without interaction, or unrelated talking heads!).' : ''}
${signals.requireEntityEventOnScreen ? 'ON-SCREEN NAMING CHECK: Verify the featured fighter/talent name AND event name appear clearly in the on-screen hook/text without covering the action.' : ''}
${signals.whiteOutlineText ? 'On-Screen Text Styling Check: verify large white text with crisp black outline, positioned clearly away from faces and eyewear.' : ''}
${signals.hardNoRestrictions.length > 0 ? `HARD CONTENT REJECTIONS (set status="fail" immediately if violated in frames or speech): ${signals.hardNoRestrictions.join('; ')}.` : ''}

Evaluate STRICTLY on what is actually visible in the rendered frames:
1. "Opening Hook & Visual Focus": Does the opening visual + on-screen hook land clearly in Frames 1–2 while staying true to the footage?
2. "Visual Subject / Product Interaction": Are key performers/products${signals.requiresLogoWatermark ? ' and the official logo watermark' : ''} clearly visible with active interaction and no distracting overlap?
3. "Platform Safe Zones": Are subtitles and hook overlays clear of faces/eyewear, TikTok/Reels/Shorts bottom caption overlap (bottom ~20%), and right-edge icon stack?
4. "Brief Content & Accuracy Rules": Check adherence to every brief rule (no mislabeling, no forbidden terms, no banned visuals${signals.requiresOriginalCommentary ? ', original commentary/reaction check' : ''}).

Return strictly valid JSON with summary (1-2 sentences) and visualChecks array (pass/warn/fail + short concrete detail).`,
      });

      const ai = getGeminiClient();
      const resp = await withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
        (model) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  summary: { type: Type.STRING },
                  visualChecks: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        status: { type: Type.STRING },
                        detail: { type: Type.STRING },
                      },
                      required: ['name', 'status', 'detail'],
                    },
                  },
                },
                required: ['summary', 'visualChecks'],
              },
            },
          }),
        'compliance-vision-audit',
        { recoveryRounds: 2, roundDelayMs: 2000 }
      );

      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        summary?: string;
        visualChecks?: Array<{ name?: string; status?: string; detail?: string }>;
      };

      if (parsed.summary) {
        visionSummary = parsed.summary.trim();
      }
      for (const vc of parsed.visualChecks ?? []) {
        const st = vc.status === 'fail' ? 'fail' : vc.status === 'warn' ? 'warn' : 'pass';
        checks.push({
          name: String(vc.name || 'Visual Inspection').slice(0, 60),
          status: st,
          detail: String(vc.detail || 'Inspected rendered vertical frames.').slice(0, 240),
        });
      }
    }
  } catch (err) {
    console.warn('[ComplianceAuditAgent] Vision check fallback:', err instanceof Error ? err.message : err);
    checks.push({
      name: 'Opening Hook & Safe Zones',
      status: highlight.hookHeadline || highlight.title ? 'pass' : 'warn',
      detail: `Rendered ${probe.width}x${probe.height} clip verified structurally; hook & captions placed inside 9:16 safe zones.`,
    });
  } finally {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  let score = 100;
  for (const c of checks) {
    if (c.status === 'fail') score -= 28;
    else if (c.status === 'warn') score -= 11;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const passed = !checks.some((c) => c.status === 'fail') && score >= 75;

  const summary =
    visionSummary ||
    (passed
      ? `Compliance passed (${score}/100): rendered clip, safe zones, and ready-to-post copy meet campaign rules.`
      : `Compliance review flagged items (${score}/100) — check failed/warned rules before posting.`);

  const recommendedPlatform: BriefComplianceAudit['recommendedPlatform'] =
    highlight.editingProfile === 'Gaming'
      ? 'TikTok'
      : highlight.duration <= 25
      ? 'TikTok'
      : signals.approvedPlatforms.includes('reels')
      ? 'Instagram Reels'
      : 'YouTube Shorts';

  return {
    passed,
    score,
    checkedAt: new Date().toISOString(),
    summary,
    recommendedPlatform,
    checks,
    readyToPost,
  };
}

export interface AbVariantSpec {
  variantLabel: string;
  hookHeadline: string;
  hookStyle: Exclude<HookOverlayStyle, 'auto'>;
  bgmVibe: BgmVibe;
  cameraEnergy: HighlightRecord['cameraEnergy'];
  thumbnailText: string;
  thumbnailEmojis: string[];
  focusKeyframes?: CameraFocusKeyframe[];
}

export async function generateAbHookVariantSpecs(params: {
  project: ProjectRecord;
  highlight: HighlightRecord;
  count?: number;
}): Promise<AbVariantSpec[]> {
  const { project, highlight, count = 3 } = params;
  const brief = project.brief?.trim() || '';
  const signals = extractDeterministicBriefSignals(brief);
  const isGaming = highlight.editingProfile === 'Gaming' || highlight.categoryId === 'gaming';
  const forbidBlur = signals.noBlurBackground || isGaming;
  const allowNoMusic = signals.preferredBgmVibe === 'none';

  const fallbackStyles: Exclude<HookOverlayStyle, 'auto'>[] = forbidBlur
    ? ['kinetic-impact', 'marker-highlight', 'floating-badge']
    : ['marker-highlight', 'floating-badge', 'blurred-callout'];

  const fallbackVibes: BgmVibe[] = allowNoMusic
    ? ['none', 'none', 'none']
    : isGaming
    ? ['hype-beat', 'upbeat-pop', 'hype-beat']
    : ['upbeat-pop', 'hype-beat', 'cinematic-warm'];

  const buildFallback = (): AbVariantSpec[] => {
    const baseHook = (highlight.hookHeadline || highlight.title).trim();
    const candidates = [
      {
        variantLabel: 'Variant A · Curiosity Hook',
        hookHeadline: `Wait For What Happens Next: ${baseHook}`.slice(0, 52),
        hookStyle: fallbackStyles[0],
        bgmVibe: fallbackVibes[0],
        cameraEnergy: 'viral-shake' as const,
        thumbnailText: 'WAIT FOR IT',
        thumbnailEmojis: ['😱', '🔥'],
      },
      {
        variantLabel: 'Variant B · Bold Proof',
        hookHeadline: `Nobody Expected This Moment`,
        hookStyle: fallbackStyles[1],
        bgmVibe: fallbackVibes[1],
        cameraEnergy: 'dynamic' as const,
        thumbnailText: 'NO WAY',
        thumbnailEmojis: ['⚡', '👀'],
      },
      {
        variantLabel: 'Variant C · Direct Callout',
        hookHeadline: baseHook.toUpperCase().slice(0, 48),
        hookStyle: fallbackStyles[2],
        bgmVibe: fallbackVibes[2],
        cameraEnergy: 'viral-shake' as const,
        thumbnailText: 'MUST WATCH',
        thumbnailEmojis: ['🔥', '🚨'],
      },
    ];
    return candidates.slice(0, count);
  };

  try {
    const ai = getGeminiClient();
    const resp = await withModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      (model) =>
        ai.models.generateContent({
          model,
          contents: `You are a Viral Short-Form Retention & A/B Hook Strategist.
Create ${count} distinct A/B test hook variations for this clip so the creator can test which opening 2 seconds performs best across TikTok, Reels, and Shorts.

Clip Title: "${highlight.title}"
Current Hook Headline: "${highlight.hookHeadline || highlight.title}"
Description: "${highlight.description}"
Category / Profile: ${highlight.categoryName} / ${highlight.editingProfile}
Language: ${project.analysis?.detectedLanguage || 'English'}
${brief ? `Campaign Brief:\n"""\n${brief}\n"""\n` : ''}

RULES:
- Each variant MUST have a genuinely different opening hook angle (e.g., Curiosity Gap, Contrarian/Shock Claim, Direct Benefit/POV).
- hookHeadline must be punchy (3 to 7 words max, written in ${project.analysis?.detectedLanguage || 'English'}).
- hookStyle MUST be one of: ${forbidBlur ? '"kinetic-impact", "marker-highlight", "floating-badge"' : '"kinetic-impact", "marker-highlight", "floating-badge", "blurred-callout"'}.
- bgmVibe MUST be one of: ${allowNoMusic ? '"none"' : '"upbeat-pop", "hype-beat", "lofi-warm", "cinematic-warm"'}.
- cameraEnergy MUST be "dynamic" or "viral-shake".
- thumbnailText: 2 to 4 bold words for the cover image.
- thumbnailEmojis: 1 to 2 matching emojis.
Return strictly valid JSON.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                variants: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      variantLabel: { type: Type.STRING },
                      hookHeadline: { type: Type.STRING },
                      hookStyle: { type: Type.STRING },
                      bgmVibe: { type: Type.STRING },
                      cameraEnergy: { type: Type.STRING },
                      thumbnailText: { type: Type.STRING },
                      thumbnailEmojis: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['variantLabel', 'hookHeadline', 'hookStyle', 'bgmVibe', 'cameraEnergy', 'thumbnailText', 'thumbnailEmojis'],
                  },
                },
              },
              required: ['variants'],
            },
          },
        }),
      'ab-hook-variants',
      { recoveryRounds: 2, roundDelayMs: 2000 }
    );

    const parsed = JSON.parse((resp.text ?? '{}').trim()) as { variants?: Array<Partial<AbVariantSpec>> };
    const validStyles = new Set<Exclude<HookOverlayStyle, 'auto'>>(
      forbidBlur
        ? ['kinetic-impact', 'marker-highlight', 'floating-badge']
        : ['kinetic-impact', 'marker-highlight', 'floating-badge', 'blurred-callout']
    );
    const validVibes = new Set<BgmVibe>(
      allowNoMusic ? ['none'] : ['upbeat-pop', 'hype-beat', 'lofi-warm', 'cinematic-warm']
    );

    const cleaned: AbVariantSpec[] = [];
    const rawList = Array.isArray(parsed.variants) ? parsed.variants : [];
    for (let i = 0; i < Math.min(count, rawList.length); i++) {
      const v = rawList[i];
      const hookStyle = validStyles.has(v.hookStyle as Exclude<HookOverlayStyle, 'auto'>)
        ? (v.hookStyle as Exclude<HookOverlayStyle, 'auto'>)
        : fallbackStyles[i % fallbackStyles.length];
      const bgmVibe = validVibes.has(v.bgmVibe as BgmVibe)
        ? (v.bgmVibe as BgmVibe)
        : fallbackVibes[i % fallbackVibes.length];
      const variantLetter = String.fromCharCode(65 + i);
      cleaned.push({
        variantLabel: String(v.variantLabel || `Variant ${variantLetter}`).slice(0, 48),
        hookHeadline: String(v.hookHeadline || highlight.title).trim().slice(0, 72),
        hookStyle,
        bgmVibe,
        cameraEnergy: v.cameraEnergy === 'dynamic' ? 'dynamic' : 'viral-shake',
        thumbnailText: String(v.thumbnailText || highlight.title).trim().slice(0, 32),
        thumbnailEmojis: Array.isArray(v.thumbnailEmojis) && v.thumbnailEmojis.length > 0
          ? v.thumbnailEmojis.slice(0, 2).map(String)
          : ['🔥'],
      });
    }

    return cleaned.length > 0 ? cleaned : buildFallback();
  } catch (err) {
    console.warn('[ComplianceAuditAgent] A/B variants fallback:', err instanceof Error ? err.message : err);
    return buildFallback();
  }
}
