import crypto from 'crypto';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import sharp, { type OverlayOptions } from 'sharp';
import { promisify } from 'util';
import type {
  LongFormResolution,
  LongFormScene,
  LongFormVisualStyle,
  NarrationLanguageCode,
} from '../../types/longForm';
import { LONG_PROJECTS_DIR, longStore, resolveSafePath } from '../db';
import { splitGraphemeEmojis } from '../agents/thumbnailAgent';

const execFileAsync = promisify(execFile);

interface StylePalette {
  bgDeep: string;
  bgMid: string;
  accent: string;
  accentSecondary: string;
  textPrimary: string;
  textMuted: string;
  gridStroke: string;
  fontSans: string;
  fontSerif: string;
}

function escapeXml(input: string): string {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function getResolutionDimensions(res: LongFormResolution): { width: number; height: number } {
  if (res === '1280x720') return { width: 1280, height: 720 };
  if (res === '1080x1920') return { width: 1080, height: 1920 };
  return { width: 1920, height: 1080 };
}

function resolvePalette(
  style: Exclude<LongFormVisualStyle, 'auto'>,
  languageCode: NarrationLanguageCode,
  sceneAccent?: string
): StylePalette {
  const isArabicLang = languageCode.startsWith('ar');
  const fontSans = isArabicLang ? 'Noto Sans Arabic' : 'Noto Sans Display';
  const fontSerif = isArabicLang ? 'Noto Kufi Arabic' : 'Noto Serif Display';

  const base: Record<Exclude<LongFormVisualStyle, 'auto'>, StylePalette> = {
    documentary: {
      bgDeep: '#090E1A',
      bgMid: '#132038',
      accent: '#38BDF8',
      accentSecondary: '#F59E0B',
      textPrimary: '#F8FAFC',
      textMuted: '#94A3B8',
      gridStroke: 'rgba(148,163,184,0.09)',
      fontSans,
      fontSerif,
    },
    cinematic: {
      bgDeep: '#07090F',
      bgMid: '#1A1625',
      accent: '#F59E0B',
      accentSecondary: '#FB7185',
      textPrimary: '#F8FAFC',
      textMuted: '#CBD5E1',
      gridStroke: 'rgba(245,158,11,0.08)',
      fontSans,
      fontSerif,
    },
    educational: {
      bgDeep: '#0A1220',
      bgMid: '#0F2537',
      accent: '#2DD4BF',
      accentSecondary: '#60A5FA',
      textPrimary: '#F8FAFC',
      textMuted: '#94A3B8',
      gridStroke: 'rgba(45,212,191,0.09)',
      fontSans,
      fontSerif,
    },
    storytelling: {
      bgDeep: '#120D18',
      bgMid: '#24182E',
      accent: '#F472B6',
      accentSecondary: '#FBBF24',
      textPrimary: '#FDF4FF',
      textMuted: '#D8B4FE',
      gridStroke: 'rgba(244,114,182,0.08)',
      fontSans,
      fontSerif,
    },
    minimalist: {
      bgDeep: '#0B0F17',
      bgMid: '#151B26',
      accent: '#E2E8F0',
      accentSecondary: '#60A5FA',
      textPrimary: '#F8FAFC',
      textMuted: '#94A3B8',
      gridStroke: 'rgba(226,232,240,0.06)',
      fontSans,
      fontSerif,
    },
    'motion-graphics': {
      bgDeep: '#070C1B',
      bgMid: '#111E3E',
      accent: '#6366F1',
      accentSecondary: '#22D3EE',
      textPrimary: '#F8FAFC',
      textMuted: '#A5B4FC',
      gridStroke: 'rgba(99,102,241,0.12)',
      fontSans,
      fontSerif,
    },
    historical: {
      bgDeep: '#120E0B',
      bgMid: '#261D14',
      accent: '#D97706',
      accentSecondary: '#FDE68A',
      textPrimary: '#FEF3C7',
      textMuted: '#D6C3A5',
      gridStroke: 'rgba(217,119,6,0.10)',
      fontSans,
      fontSerif,
    },
    news: {
      bgDeep: '#090D16',
      bgMid: '#17223B',
      accent: '#EF4444',
      accentSecondary: '#38BDF8',
      textPrimary: '#F8FAFC',
      textMuted: '#CBD5E1',
      gridStroke: 'rgba(56,189,248,0.09)',
      fontSans,
      fontSerif,
    },
  };

  const p = { ...base[style] };
  if (sceneAccent && /^#[0-9a-fA-F]{6}$/.test(sceneAccent.trim())) {
    p.accent = sceneAccent.trim();
  }
  return p;
}

async function renderPangoBlock(params: {
  text: string;
  font: string;
  fontSize: number;
  color: string;
  width: number;
  align?: 'left' | 'centre' | 'right';
  bold?: boolean;
  italic?: boolean;
  rtl?: boolean;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const safe = escapeXml(params.text || ' ');
  const weight = params.bold ? 'bold' : 'normal';
  const style = params.italic ? 'italic' : 'normal';
  const markup = `<span foreground="${params.color}" font_weight="${weight}" font_style="${style}">${safe}</span>`;

  const { data, info } = await sharp({
    text: {
      text: markup,
      font: `${params.font} ${params.fontSize}`,
      width: params.width,
      align: params.rtl ? 'right' : params.align ?? 'left',
      rgba: true,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });

  return { buffer: data, width: info.width, height: info.height };
}

function buildAtmosphereSvg(params: {
  width: number;
  height: number;
  palette: StylePalette;
  seed: number;
  motifType: 'editorial' | 'chart' | 'timeline' | 'quote';
}): string {
  const { width, height, palette, seed, motifType } = params;
  const cx1 = Math.round(width * (0.2 + ((seed % 5) * 0.14)));
  const cy1 = Math.round(height * (0.25 + ((seed % 3) * 0.16)));
  const cx2 = Math.round(width * (0.78 - ((seed % 4) * 0.12)));
  const cy2 = Math.round(height * (0.72 - ((seed % 3) * 0.1)));

  const gridLines: string[] = [];
  const stepX = Math.round(width / 12);
  const stepY = Math.round(height / 7);
  for (let x = stepX; x < width; x += stepX) {
    gridLines.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${palette.gridStroke}" stroke-width="1"/>`
    );
  }
  for (let y = stepY; y < height; y += stepY) {
    gridLines.push(
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${palette.gridStroke}" stroke-width="1"/>`
    );
  }

  let motifMarkup = '';
  if (motifType === 'editorial') {
    const rOuter = Math.round(height * 0.34);
    const rInner = Math.round(height * 0.21);
    const mx = Math.round(width * 0.78);
    const my = Math.round(height * 0.48);
    motifMarkup = `
      <circle cx="${mx}" cy="${my}" r="${rOuter}" fill="none" stroke="${palette.accent}" stroke-opacity="0.14" stroke-width="2" stroke-dasharray="10 14"/>
      <circle cx="${mx}" cy="${my}" r="${rInner}" fill="none" stroke="${palette.accentSecondary}" stroke-opacity="0.18" stroke-width="1.5"/>
      <line x1="${mx - rOuter - 40}" y1="${my}" x2="${mx + rOuter + 40}" y2="${my}" stroke="${palette.accent}" stroke-opacity="0.10" stroke-width="1"/>
      <line x1="${mx}" y1="${my - rOuter - 40}" x2="${mx}" y2="${my + rOuter + 40}" stroke="${palette.accent}" stroke-opacity="0.10" stroke-width="1"/>
    `;
  } else if (motifType === 'quote') {
    motifMarkup = `
      <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.14)}" width="${Math.round(
      width * 0.84
    )}" height="${Math.round(height * 0.72)}" rx="28" fill="rgba(15,23,42,0.45)" stroke="${
      palette.accent
    }" stroke-opacity="0.28" stroke-width="2"/>
    `;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${palette.bgDeep}"/>
        <stop offset="55%" stop-color="${palette.bgMid}"/>
        <stop offset="100%" stop-color="${palette.bgDeep}"/>
      </linearGradient>
      <radialGradient id="glow1" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.24"/>
        <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glow2" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${palette.accentSecondary}" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="${palette.accentSecondary}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="vignette" cx="50%" cy="50%" r="72%">
        <stop offset="55%" stop-color="#000000" stop-opacity="0"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0.58"/>
      </radialGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#bgGrad)"/>
    <circle cx="${cx1}" cy="${cy1}" r="${Math.round(width * 0.38)}" fill="url(#glow1)"/>
    <circle cx="${cx2}" cy="${cy2}" r="${Math.round(width * 0.34)}" fill="url(#glow2)"/>
    ${gridLines.join('')}
    ${motifMarkup}
    <rect width="100%" height="100%" fill="url(#vignette)"/>
  </svg>`;
}

async function renderChartSceneVisual(params: {
  width: number;
  height: number;
  palette: StylePalette;
  scene: LongFormScene;
  chapterTitle: string;
  rtl: boolean;
  seed: number;
  outPath: string;
}): Promise<void> {
  const { width, height, palette, scene, chapterTitle, rtl, seed, outPath } = params;
  const bgSvg = buildAtmosphereSvg({ width, height, palette, seed, motifType: 'chart' });
  const composites: OverlayOptions[] = [];

  const padX = Math.round(width * 0.08);
  const badgeText = scene.visualData?.badgeLabel || `CHAPTER ${scene.chapterIndex + 1} · ${chapterTitle}`;
  const badgeBlock = await renderPangoBlock({
    text: badgeText.toUpperCase(),
    font: palette.fontSans,
    fontSize: Math.round(height * 0.022),
    color: palette.accent,
    width: Math.round(width * 0.78),
    bold: true,
    rtl,
  });
  composites.push({
    input: badgeBlock.buffer,
    left: rtl ? width - padX - badgeBlock.width : padX,
    top: Math.round(height * 0.09),
  });

  const headBlock = await renderPangoBlock({
    text: scene.headline || chapterTitle,
    font: palette.fontSerif,
    fontSize: Math.round(height * 0.052),
    color: palette.textPrimary,
    width: Math.round(width * 0.82),
    bold: true,
    rtl,
  });
  composites.push({
    input: headBlock.buffer,
    left: rtl ? width - padX - headBlock.width : padX,
    top: Math.round(height * 0.14),
  });

  const metrics =
    scene.visualData?.metrics && scene.visualData.metrics.length > 0
      ? scene.visualData.metrics.slice(0, 5)
      : [
          { label: 'Core Impact Factor', value: 84, unit: '%' },
          { label: 'Adoption Velocity', value: 68, unit: '%' },
          { label: 'Efficiency Gain', value: 91, unit: '%' },
        ];
  const maxVal = Math.max(...metrics.map((m) => Math.abs(m.value) || 1), 1);

  const chartLeft = padX;
  const chartTop = Math.round(height * 0.34);
  const chartWidth = Math.round(width * 0.84);
  const rowHeight = Math.round(height * 0.1);
  const barTrackWidth = Math.round(chartWidth * 0.62);

  const barsSvgParts: string[] = [];
  for (let i = 0; i < metrics.length; i++) {
    const m = metrics[i];
    const y = chartTop + i * rowHeight;
    const ratio = Math.max(0.08, Math.min(1, Math.abs(m.value) / maxVal));
    const fillW = Math.round(barTrackWidth * ratio);
    const trackX = rtl ? chartLeft : chartLeft + Math.round(chartWidth * 0.32);
    barsSvgParts.push(
      `<rect x="${trackX}" y="${y + 10}" width="${barTrackWidth}" height="28" rx="14" fill="rgba(255,255,255,0.07)"/>`
    );
    barsSvgParts.push(
      `<rect x="${
        rtl ? trackX + barTrackWidth - fillW : trackX
      }" y="${y + 10}" width="${fillW}" height="28" rx="14" fill="${
        i === 0 ? palette.accent : palette.accentSecondary
      }" fill-opacity="0.9"/>`
    );

    const lblBlock = await renderPangoBlock({
      text: m.label,
      font: palette.fontSans,
      fontSize: Math.round(height * 0.025),
      color: palette.textPrimary,
      width: Math.round(chartWidth * 0.3),
      bold: true,
      rtl,
    });
    composites.push({
      input: lblBlock.buffer,
      left: rtl ? chartLeft + barTrackWidth + 24 : chartLeft,
      top: y + 6,
    });

    const valBlock = await renderPangoBlock({
      text: `${m.value}${m.unit ?? ''}`,
      font: 'JetBrains Mono',
      fontSize: Math.round(height * 0.024),
      color: palette.accent,
      width: 140,
      bold: true,
      align: rtl ? 'left' : 'right',
    });
    composites.push({
      input: valBlock.buffer,
      left: rtl ? trackX - 150 : trackX + barTrackWidth + 18,
      top: y + 7,
    });
  }

  const barsSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${barsSvgParts.join(
    ''
  )}</svg>`;

  if (scene.subtext) {
    const subBlock = await renderPangoBlock({
      text: scene.subtext,
      font: palette.fontSans,
      fontSize: Math.round(height * 0.025),
      color: palette.textMuted,
      width: Math.round(width * 0.8),
      rtl,
    });
    composites.push({
      input: subBlock.buffer,
      left: rtl ? width - padX - subBlock.width : padX,
      top: Math.round(height * 0.83),
    });
  }

  await sharp(Buffer.from(bgSvg))
    .composite([{ input: Buffer.from(barsSvg), left: 0, top: 0 }, ...composites])
    .png()
    .toFile(outPath);
}

async function renderTimelineSceneVisual(params: {
  width: number;
  height: number;
  palette: StylePalette;
  scene: LongFormScene;
  chapterTitle: string;
  rtl: boolean;
  seed: number;
  outPath: string;
}): Promise<void> {
  const { width, height, palette, scene, chapterTitle, rtl, seed, outPath } = params;
  const bgSvg = buildAtmosphereSvg({ width, height, palette, seed, motifType: 'editorial' });
  const composites: OverlayOptions[] = [];
  const padX = Math.round(width * 0.08);

  const badgeBlock = await renderPangoBlock({
    text: (scene.visualData?.badgeLabel || `TIMELINE · ${chapterTitle}`).toUpperCase(),
    font: palette.fontSans,
    fontSize: Math.round(height * 0.022),
    color: palette.accent,
    width: Math.round(width * 0.78),
    bold: true,
    rtl,
  });
  composites.push({
    input: badgeBlock.buffer,
    left: rtl ? width - padX - badgeBlock.width : padX,
    top: Math.round(height * 0.09),
  });

  const headBlock = await renderPangoBlock({
    text: scene.headline || chapterTitle,
    font: palette.fontSerif,
    fontSize: Math.round(height * 0.05),
    color: palette.textPrimary,
    width: Math.round(width * 0.82),
    bold: true,
    rtl,
  });
  composites.push({
    input: headBlock.buffer,
    left: rtl ? width - padX - headBlock.width : padX,
    top: Math.round(height * 0.14),
  });

  const milestones =
    scene.visualData?.milestones && scene.visualData.milestones.length > 0
      ? scene.visualData.milestones.slice(0, 4)
      : [
          { label: 'Phase 01', detail: scene.headline || 'Origins & context', active: false },
          { label: 'Phase 02', detail: scene.subtext || 'Turning point', active: true },
          { label: 'Phase 03', detail: 'Long-term impact', active: false },
        ];

  const lineY = Math.round(height * 0.48);
  const startX = Math.round(width * 0.12);
  const endX = Math.round(width * 0.88);
  const span = endX - startX;
  const svgParts: string[] = [
    `<line x1="${startX}" y1="${lineY}" x2="${endX}" y2="${lineY}" stroke="${palette.accent}" stroke-opacity="0.35" stroke-width="4"/>`,
  ];

  for (let i = 0; i < milestones.length; i++) {
    const m = milestones[i];
    const frac = milestones.length === 1 ? 0.5 : i / (milestones.length - 1);
    const cx = Math.round(rtl ? endX - span * frac : startX + span * frac);
    const active = Boolean(m.active) || (milestones.every((x) => !x.active) && i === milestones.length - 1);
    const radius = active ? 20 : 13;
    svgParts.push(
      `<circle cx="${cx}" cy="${lineY}" r="${radius + 10}" fill="${palette.accent}" fill-opacity="${
        active ? '0.25' : '0.08'
      }"/>`
    );
    svgParts.push(
      `<circle cx="${cx}" cy="${lineY}" r="${radius}" fill="${
        active ? palette.accent : palette.bgMid
      }" stroke="${palette.accent}" stroke-width="3"/>`
    );

    const cardWidth = Math.round(span / Math.max(2.6, milestones.length) - 18);
    const cardLeft = Math.max(
      padX,
      Math.min(width - padX - cardWidth, cx - Math.round(cardWidth / 2))
    );

    const dateBlock = await renderPangoBlock({
      text: m.label,
      font: 'JetBrains Mono',
      fontSize: Math.round(height * 0.024),
      color: active ? palette.accent : palette.textMuted,
      width: cardWidth,
      align: 'centre',
      bold: true,
    });
    composites.push({
      input: dateBlock.buffer,
      left: cardLeft,
      top: lineY - 76,
    });

    const detailBlock = await renderPangoBlock({
      text: m.detail,
      font: palette.fontSans,
      fontSize: Math.round(height * 0.022),
      color: active ? palette.textPrimary : palette.textMuted,
      width: cardWidth,
      align: 'centre',
      bold: active,
    });
    composites.push({
      input: detailBlock.buffer,
      left: cardLeft,
      top: lineY + 42,
    });
  }

  const timelineSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svgParts.join(
    ''
  )}</svg>`;

  await sharp(Buffer.from(bgSvg))
    .composite([{ input: Buffer.from(timelineSvg), left: 0, top: 0 }, ...composites])
    .png()
    .toFile(outPath);
}

async function renderQuoteSceneVisual(params: {
  width: number;
  height: number;
  palette: StylePalette;
  scene: LongFormScene;
  chapterTitle: string;
  rtl: boolean;
  seed: number;
  outPath: string;
}): Promise<void> {
  const { width, height, palette, scene, chapterTitle, rtl, seed, outPath } = params;
  const bgSvg = buildAtmosphereSvg({ width, height, palette, seed, motifType: 'quote' });
  const composites: OverlayOptions[] = [];

  const quoteMark = await renderPangoBlock({
    text: '“',
    font: palette.fontSerif,
    fontSize: Math.round(height * 0.14),
    color: palette.accent,
    width: 200,
    align: 'centre',
    bold: true,
  });
  composites.push({
    input: quoteMark.buffer,
    left: Math.round(width / 2 - quoteMark.width / 2),
    top: Math.round(height * 0.17),
  });

  const quoteBody = scene.visualData?.quoteText || scene.headline || scene.narrationText.slice(0, 140);
  const quoteBlock = await renderPangoBlock({
    text: quoteBody,
    font: palette.fontSerif,
    fontSize: Math.round(height * 0.045),
    color: palette.textPrimary,
    width: Math.round(width * 0.68),
    align: 'centre',
    italic: !rtl,
    bold: true,
    rtl,
  });
  composites.push({
    input: quoteBlock.buffer,
    left: Math.round(width / 2 - quoteBlock.width / 2),
    top: Math.round(height * 0.35),
  });

  const attribution = scene.visualData?.quoteAuthor || scene.subtext || chapterTitle;
  const attrBlock = await renderPangoBlock({
    text: `— ${attribution}`,
    font: palette.fontSans,
    fontSize: Math.round(height * 0.026),
    color: palette.accent,
    width: Math.round(width * 0.6),
    align: 'centre',
    bold: true,
  });
  composites.push({
    input: attrBlock.buffer,
    left: Math.round(width / 2 - attrBlock.width / 2),
    top: Math.round(height * 0.72),
  });

  await sharp(Buffer.from(bgSvg)).composite(composites).png().toFile(outPath);
}

async function renderEditorialSceneVisual(params: {
  width: number;
  height: number;
  palette: StylePalette;
  scene: LongFormScene;
  chapterTitle: string;
  rtl: boolean;
  seed: number;
  outPath: string;
}): Promise<void> {
  const { width, height, palette, scene, chapterTitle, rtl, seed, outPath } = params;
  const bgSvg = buildAtmosphereSvg({ width, height, palette, seed, motifType: 'editorial' });
  const composites: OverlayOptions[] = [];

  const padX = Math.round(width * 0.085);
  const textWidth = Math.round(width * 0.64);
  const accentBarX = rtl ? width - padX - 8 : padX;

  const accentBarSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="${accentBarX}" y="${Math.round(height * 0.25)}" width="7" height="${Math.round(
    height * 0.42
  )}" rx="3.5" fill="${palette.accent}"/>
  </svg>`;
  composites.push({ input: Buffer.from(accentBarSvg), left: 0, top: 0 });

  const contentX = rtl ? width - padX - 28 - textWidth : padX + 28;
  const badgeText =
    scene.visualData?.badgeLabel || `CHAPTER ${scene.chapterIndex + 1} · ${chapterTitle}`;

  const badgeBlock = await renderPangoBlock({
    text: badgeText.toUpperCase(),
    font: palette.fontSans,
    fontSize: Math.round(height * 0.021),
    color: palette.accent,
    width: textWidth,
    bold: true,
    rtl,
  });
  composites.push({
    input: badgeBlock.buffer,
    left: contentX,
    top: Math.round(height * 0.25),
  });

  const headBlock = await renderPangoBlock({
    text: scene.headline || chapterTitle,
    font: palette.fontSerif,
    fontSize: Math.round(height * 0.058),
    color: palette.textPrimary,
    width: textWidth,
    bold: true,
    rtl,
  });
  composites.push({
    input: headBlock.buffer,
    left: contentX,
    top: Math.round(height * 0.31),
  });

  const subText = scene.subtext || scene.narrationText.slice(0, 120);
  if (subText) {
    const subBlock = await renderPangoBlock({
      text: subText,
      font: palette.fontSans,
      fontSize: Math.round(height * 0.027),
      color: palette.textMuted,
      width: Math.round(textWidth * 0.92),
      rtl,
    });
    composites.push({
      input: subBlock.buffer,
      left: contentX,
      top: Math.min(Math.round(height * 0.74), Math.round(height * 0.34) + headBlock.height + 24),
    });
  }

  await sharp(Buffer.from(bgSvg)).composite(composites).png().toFile(outPath);
}

async function tryGenerateComfyUiImage(params: {
  comfyuiUrl: string;
  prompt: string;
  width: number;
  height: number;
  outPath: string;
}): Promise<boolean> {
  const baseUrl = params.comfyuiUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) return false;

  try {
    const statsRes = await fetch(`${baseUrl}/system_stats`, { signal: AbortSignal.timeout(1200) });
    if (!statsRes.ok) return false;

    const workflow = {
      prompt: {
        '3': {
          class_type: 'KSampler',
          inputs: {
            seed: Math.floor(Math.random() * 1_000_000_000),
            steps: 20,
            cfg: 7,
            sampler_name: 'euler',
            scheduler: 'normal',
            denoise: 1,
            model: ['4', 0],
            positive: ['6', 0],
            negative: ['7', 0],
            latent_image: ['5', 0],
          },
        },
        '4': {
          class_type: 'CheckpointLoaderSimple',
          inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
        },
        '5': {
          class_type: 'EmptyLatentImage',
          inputs: { width: Math.min(1280, params.width), height: Math.min(720, params.height), batch_size: 1 },
        },
        '6': {
          class_type: 'CLIPTextEncode',
          inputs: {
            text: `${params.prompt}, cinematic lighting, ultra detailed, no text, no watermark`,
            clip: ['4', 1],
          },
        },
        '7': {
          class_type: 'CLIPTextEncode',
          inputs: {
            text: 'blurry, low quality, text, watermark, distorted',
            clip: ['4', 1],
          },
        },
        '8': {
          class_type: 'VAEDecode',
          inputs: { samples: ['3', 0], vae: ['4', 2] },
        },
        '9': {
          class_type: 'SaveImage',
          inputs: { filename_prefix: 'clipforge_lf', images: ['8', 0] },
        },
      },
    };

    const submitRes = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(workflow),
      signal: AbortSignal.timeout(5000),
    });
    if (!submitRes.ok) return false;
    const submitted = (await submitRes.json()) as { prompt_id?: string };
    const promptId = submitted.prompt_id;
    if (!promptId) return false;

    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      const histRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`);
      if (!histRes.ok) continue;
      const hist = (await histRes.json()) as Record<
        string,
        { outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }> }
      >;
      const outputs = hist[promptId]?.outputs;
      if (!outputs) continue;
      for (const nodeOut of Object.values(outputs)) {
        const img = nodeOut.images?.[0];
        if (img?.filename) {
          const viewUrl = `${baseUrl}/view?filename=${encodeURIComponent(
            img.filename
          )}&subfolder=${encodeURIComponent(img.subfolder || '')}&type=${encodeURIComponent(
            img.type || 'output'
          )}`;
          const imgRes = await fetch(viewUrl);
          if (!imgRes.ok) return false;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          await sharp(buf)
            .resize(params.width, params.height, { fit: 'cover', position: 'centre' })
            .png()
            .toFile(params.outPath);
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function prepareUserUploadedAsset(params: {
  assetPath: string;
  assetKind: 'image' | 'video';
  width: number;
  height: number;
  outPath: string;
}): Promise<void> {
  if (params.assetKind === 'image') {
    await sharp(params.assetPath)
      .resize(params.width, params.height, { fit: 'cover', position: 'centre' })
      .modulate({ saturation: 1.06, brightness: 0.96 })
      .png()
      .toFile(params.outPath);
    return;
  }

  // Extract representative frame from user-uploaded video asset
  await execFileAsync('ffmpeg', [
    '-y',
    '-nostats',
    '-loglevel',
    'error',
    '-ss',
    '1',
    '-i',
    params.assetPath,
    '-frames:v',
    '1',
    '-vf',
    `scale=${params.width}:${params.height}:force_original_aspect_ratio=increase,crop=${params.width}:${params.height}`,
    params.outPath,
  ]);
}

export async function generateSceneVisualAsset(params: {
  projectId: string;
  scene: LongFormScene;
  chapterTitle: string;
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
  languageCode: NarrationLanguageCode;
  resolution: LongFormResolution;
  comfyuiUrl?: string | null;
}): Promise<{ visualAssetPath: string; visualAssetUrl: string }> {
  const visualsDir = resolveSafePath(LONG_PROJECTS_DIR, params.projectId, 'visuals');
  fs.mkdirSync(visualsDir, { recursive: true });

  const filename = `scene_${params.scene.id}.png`;
  const outPath = resolveSafePath(visualsDir, filename);
  const { width, height } = getResolutionDimensions(params.resolution);
  const palette = resolvePalette(
    params.visualStyle,
    params.languageCode,
    params.scene.visualData?.accentHex
  );
  const rtl =
    params.languageCode.startsWith('ar') ||
    hasArabic(params.scene.headline + params.scene.narrationText);

  const hashHex = crypto.createHash('md5').update(params.scene.id).digest('hex');
  const seed = parseInt(hashHex.slice(0, 6), 16);

  // 1. User-uploaded asset takes priority if linked
  if (params.scene.userAssetId) {
    const asset = longStore.getAsset(params.scene.userAssetId);
    if (asset && fs.existsSync(asset.filePath)) {
      await prepareUserUploadedAsset({
        assetPath: asset.filePath,
        assetKind: asset.kind,
        width,
        height,
        outPath,
      });
      return {
        visualAssetPath: outPath,
        visualAssetUrl: `/api/long-form/files/${encodeURIComponent(
          params.projectId
        )}/visuals/${encodeURIComponent(filename)}`,
      };
    }
  }

  // 2. Optional local ComfyUI if requested and reachable
  if (params.scene.visualMethod === 'comfyui-image' && params.comfyuiUrl) {
    const ok = await tryGenerateComfyUiImage({
      comfyuiUrl: params.comfyuiUrl,
      prompt: params.scene.visualPrompt || params.scene.headline,
      width,
      height,
      outPath,
    });
    if (ok) {
      return {
        visualAssetPath: outPath,
        visualAssetUrl: `/api/long-form/files/${encodeURIComponent(
          params.projectId
        )}/visuals/${encodeURIComponent(filename)}`,
      };
    }
  }

  // 3. Free-first local high-craft Sharp/SVG visual generator by visualMethod
  if (params.scene.visualMethod === 'chart-diagram') {
    await renderChartSceneVisual({
      width,
      height,
      palette,
      scene: params.scene,
      chapterTitle: params.chapterTitle,
      rtl,
      seed,
      outPath,
    });
  } else if (params.scene.visualMethod === 'timeline-card') {
    await renderTimelineSceneVisual({
      width,
      height,
      palette,
      scene: params.scene,
      chapterTitle: params.chapterTitle,
      rtl,
      seed,
      outPath,
    });
  } else if (params.scene.visualMethod === 'quote-slide') {
    await renderQuoteSceneVisual({
      width,
      height,
      palette,
      scene: params.scene,
      chapterTitle: params.chapterTitle,
      rtl,
      seed,
      outPath,
    });
  } else {
    await renderEditorialSceneVisual({
      width,
      height,
      palette,
      scene: params.scene,
      chapterTitle: params.chapterTitle,
      rtl,
      seed,
      outPath,
    });
  }

  return {
    visualAssetPath: outPath,
    visualAssetUrl: `/api/long-form/files/${encodeURIComponent(
      params.projectId
    )}/visuals/${encodeURIComponent(filename)}`,
  };
}

export async function generateLongFormThumbnail(params: {
  projectId: string;
  title: string;
  hookText: string;
  emojis: string[];
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
  languageCode: NarrationLanguageCode;
  durationLabel: string;
  aspectRatio?: '16:9' | '9:16';
  backgroundVisualPath?: string | null;
}): Promise<{ thumbnailPath: string; thumbnailUrl: string }> {
  const thumbDir = resolveSafePath(LONG_PROJECTS_DIR, params.projectId, 'thumbnails');
  fs.mkdirSync(thumbDir, { recursive: true });
  const isVertical = params.aspectRatio === '9:16';
  const filename = 'youtube_cover.jpg';
  const outPath = resolveSafePath(thumbDir, filename);

  const W = isVertical ? 1080 : 1280;
  const H = isVertical ? 1920 : 720;
  const palette = resolvePalette(params.visualStyle, params.languageCode);
  const rtl =
    params.languageCode.startsWith('ar') ||
    hasArabic(params.hookText || params.title);

  let baseComposite: ReturnType<typeof sharp>;
  if (params.backgroundVisualPath && fs.existsSync(params.backgroundVisualPath)) {
    baseComposite = sharp(params.backgroundVisualPath)
      .resize(W, H, { fit: 'cover', position: 'centre' })
      .modulate({ brightness: 0.72, saturation: 1.15 });
  } else {
    const bgSvg = buildAtmosphereSvg({
      width: W,
      height: H,
      palette,
      seed: 42,
      motifType: 'editorial',
    });
    baseComposite = sharp(Buffer.from(bgSvg));
  }

  const overlaySvg = isVertical
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <linearGradient id="tShade" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#040710" stop-opacity="0.32"/>
        <stop offset="45%" stop-color="#040710" stop-opacity="0.58"/>
        <stop offset="100%" stop-color="#040710" stop-opacity="0.92"/>
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#tShade)"/>
    <rect x="0" y="${H - 16}" width="${W}" height="16" fill="${palette.accent}"/>
  </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <linearGradient id="tShade" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#040710" stop-opacity="0.88"/>
        <stop offset="65%" stop-color="#040710" stop-opacity="0.48"/>
        <stop offset="100%" stop-color="#040710" stop-opacity="0.25"/>
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#tShade)"/>
    <rect x="0" y="${H - 12}" width="${W}" height="12" fill="${palette.accent}"/>
  </svg>`;

  const composites: OverlayOptions[] = [{ input: Buffer.from(overlaySvg), left: 0, top: 0 }];

  const hookBlock = await renderPangoBlock({
    text: (params.hookText || params.title).slice(0, 72),
    font: palette.fontSerif,
    fontSize: isVertical ? 78 : 64,
    color: '#FFFFFF',
    width: Math.round(W * (isVertical ? 0.84 : 0.72)),
    bold: true,
    rtl,
  });
  const padX = isVertical ? 84 : 80;
  composites.push({
    input: hookBlock.buffer,
    left: isVertical
      ? Math.max(padX, Math.round((W - hookBlock.width) / 2))
      : rtl
      ? W - padX - hookBlock.width
      : padX,
    top: isVertical ? Math.round(H * 0.56) : Math.round(H * 0.3),
  });

  const subBlock = await renderPangoBlock({
    text: `${params.visualStyle.toUpperCase()} · ${params.durationLabel}`,
    font: 'JetBrains Mono',
    fontSize: isVertical ? 30 : 24,
    color: palette.accent,
    width: isVertical ? Math.round(W * 0.84) : 600,
    bold: true,
    rtl,
  });
  composites.push({
    input: subBlock.buffer,
    left: isVertical
      ? Math.max(padX, Math.round((W - subBlock.width) / 2))
      : rtl
      ? W - padX - subBlock.width
      : padX,
    top: isVertical ? Math.round(H * 0.49) : Math.round(H * 0.2),
  });

  const cleanEmojis = splitGraphemeEmojis(params.emojis).slice(0, 2);
  if (cleanEmojis.length > 0) {
    const { data: emojiBuf, info: emojiInfo } = await sharp({
      text: {
        text: escapeXml(cleanEmojis.join(' ')),
        font: isVertical ? 'Noto Color Emoji 108' : 'Noto Color Emoji 88',
        rgba: true,
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });

    composites.push({
      input: emojiBuf,
      left: isVertical
        ? Math.max(padX, Math.round((W - emojiInfo.width) / 2))
        : rtl
        ? 90
        : Math.max(80, W - 90 - emojiInfo.width),
      top: isVertical ? Math.round(H * 0.39) : Math.round(H * 0.62),
    });
  }

  await baseComposite.composite(composites).jpeg({ quality: 92 }).toFile(outPath);

  return {
    thumbnailPath: outPath,
    thumbnailUrl: `/api/long-form/files/${encodeURIComponent(
      params.projectId
    )}/thumbnails/${encodeURIComponent(filename)}`,
  };
}
