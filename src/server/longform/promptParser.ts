import type {
  ExplicitSceneSpec,
  LongFormAspectRatio,
  LongFormResolution,
  LongFormVisualStyle,
  NarrationLanguageCode,
  ParsedPromptDetection,
  StoryContinuitySheet,
  VoiceEmotionTone,
} from '../../types/longForm';

function cleanInline(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/^[\s:–—-]+|[\s.;,]+$/g, '').trim();
}

function detectAspectAndResolution(raw: string): {
  aspectRatio: LongFormAspectRatio | null;
  resolution: LongFormResolution | null;
} {
  if (
    /\b9\s*[:x/]\s*16\b/i.test(raw) ||
    /\b(vertical|portrait|youtube\s+shorts?|reels?|tiktok|yt\s+shorts?)\b/i.test(raw)
  ) {
    return { aspectRatio: '9:16', resolution: '1080x1920' };
  }
  if (/\b16\s*[:x/]\s*9\b/i.test(raw) || /\b(horizontal|landscape|widescreen)\b/i.test(raw)) {
    return { aspectRatio: '16:9', resolution: '1920x1080' };
  }
  return { aspectRatio: null, resolution: null };
}

function detectDurationMinutes(raw: string): number | null {
  // Range in seconds: "50–60 seconds", "45-60 sec", "30 to 45 s"
  const secRange = raw.match(/\b(\d{1,3})\s*(?:–|—|-|to)\s*(\d{1,3})\s*(?:seconds?|secs?|s)\b/i);
  if (secRange) {
    const hi = Number(secRange[2]);
    if (Number.isFinite(hi) && hi >= 10 && hi <= 3600) {
      return Number(Math.max(0.5, Math.min(90, hi / 60)).toFixed(2));
    }
  }
  // Single seconds value: "60 seconds", "45 sec", "30s"
  const secSingle = raw.match(/\b(\d{1,3})\s*(?:seconds?|secs?)\b/i);
  if (secSingle) {
    const secs = Number(secSingle[1]);
    if (Number.isFinite(secs) && secs >= 15 && secs <= 3600) {
      return Number(Math.max(0.5, Math.min(90, secs / 60)).toFixed(2));
    }
  }
  // Range in minutes: "8–10 minutes"
  const minRange = raw.match(/\b(\d{1,2})\s*(?:–|—|-|to)\s*(\d{1,2})\s*(?:minutes?|mins?)\b/i);
  if (minRange) {
    const hi = Number(minRange[2]);
    if (Number.isFinite(hi) && hi >= 1 && hi <= 90) return hi;
  }
  // Single minutes value: "10-minute", "5 min", "12 minutes"
  const minSingle = raw.match(/\b(\d{1,2}(?:\.\d)?)\s*[-\s]?(?:minutes?|mins?)\b/i);
  if (minSingle) {
    const mins = Number(minSingle[1]);
    if (Number.isFinite(mins) && mins >= 0.5 && mins <= 90) {
      return Number(mins.toFixed(2));
    }
  }
  return null;
}

function detectBurnSubtitles(raw: string): boolean | null {
  if (
    /\b(no\s+(?:embedded|burned|burn-in|on-screen)?\s*(?:subtitles?|captions?)|without\s+(?:embedded\s+)?(?:subtitles?|captions?)|disable\s+subtitles?|subtitles?\s*:\s*(?:off|no|false))\b/i.test(
      raw
    )
  ) {
    return false;
  }
  if (
    /\b(with\s+(?:embedded|burned)?\s*(?:subtitles?|captions?)|burn(?:ed)?\s+subtitles?|include\s+(?:subtitles?|captions?)|subtitles?\s*:\s*(?:on|yes|true))\b/i.test(
      raw
    )
  ) {
    return true;
  }
  return null;
}

function detectVisualStyle(raw: string): LongFormVisualStyle | null {
  if (/\b(cinematic|short\s+film|photorealistic|film\s+look|movie)\b/i.test(raw)) return 'cinematic';
  if (/\b(historical|history|ancient|period-accurate|archive|archival)\b/i.test(raw)) {
    return 'historical';
  }
  if (/\b(documentary|docu-style|docuseries|investigative)\b/i.test(raw)) return 'documentary';
  if (/\b(news|breaking|journalism|broadcast|report)\b/i.test(raw)) return 'news';
  if (/\b(educational|explainer|tutorial|lesson|how\s+to)\b/i.test(raw)) return 'educational';
  if (/\b(motion\s+graphics?|infographic|animated\s+charts?)\b/i.test(raw)) {
    return 'motion-graphics';
  }
  if (/\b(minimalist|minimal|clean\s+aesthetic)\b/i.test(raw)) return 'minimalist';
  if (/\b(storytelling|story-driven|narrative)\b/i.test(raw)) return 'storytelling';
  return null;
}

function extractSuggestedTitle(raw: string): string | null {
  // Look for "short film: Title?" or "title: Title"
  const colonTitle = raw.match(
    /(?:title|short\s+film|video|documentary|story)\s*:\s*([^\n.!?]{6,110}[!?]?)/i
  );
  if (colonTitle) {
    const cleaned = cleanInline(colonTitle[1]);
    if (cleaned.length >= 6 && cleaned.length <= 120) return cleaned;
  }
  const whatIf = raw.match(/\b(What\s+If\s+[^?\n]{6,95}\?)/i);
  if (whatIf) return cleanInline(whatIf[1]);
  return null;
}

function extractExplicitScenes(raw: string): ExplicitSceneSpec[] {
  // Matches "Scene 1:", "Scene 2:", "Final scene:", "Ending scene:", "Closing scene:"
  const sceneRegex =
    /\b(Scene\s+\d+|Final\s+scene|Ending\s+scene|Closing\s+scene|Outro\s+scene)\s*:\s*([\s\S]*?)(?=(?:\b(?:Scene\s+\d+|Final\s+scene|Ending\s+scene|Closing\s+scene|Outro\s+scene|Narration|Voiceover|Script|End|CTA|Ending|Style|Camera)\s*:)|$)/gi;

  const scenes: ExplicitSceneSpec[] = [];
  let match: RegExpExecArray | null;
  while ((match = sceneRegex.exec(raw)) !== null) {
    const label = cleanInline(match[1]);
    const body = match[2].replace(/\s+/g, ' ').trim();
    if (!body) continue;
    scenes.push({
      orderIndex: scenes.length,
      label,
      visualDescription: body.replace(/[.]+$/, '').trim(),
    });
  }
  return scenes;
}

function extractExplicitNarration(raw: string): string | null {
  const m = raw.match(
    /\b(?:Narration|Voiceover|Voice-over|Exact\s+script|Script)\s*:\s*([\s\S]*?)(?=(?:\b(?:End|CTA|Ending|Style|Camera|Smooth\s+cinematic|Every\s+scene|Period-accurate|No\s+slideshow|No\s+embedded|Note|Rules)\b\s*[:.]?)|$)/i
  );
  if (!m) return null;
  const text = m[1].replace(/\s+/g, ' ').replace(/^["“]+|["”]+$/g, '').trim();
  return text.length >= 12 ? text : null;
}

function extractEndingCta(raw: string): string | null {
  const m = raw.match(
    /\b(?:End|Ending|CTA|Closing\s+line|Call\s+to\s+action)\s*:\s*([^\n.!?]{4,140}[!?]?)/i
  );
  if (!m) return null;
  const cleaned = cleanInline(m[1]).replace(/^["“]+|["”]+$/g, '').trim();
  return cleaned.length >= 4 ? cleaned : null;
}

function extractContinuitySheet(raw: string): StoryContinuitySheet | null {
  const sheet: StoryContinuitySheet = {};

  // Protagonist + outfit (e.g. "consistent 25-year-old male protagonist wearing a black hoodie and dark jeans")
  const protagMatch = raw.match(
    /(?:consistent\s+)?(\d{1,2}-year-old\s+(?:male|female|man|woman|boy|girl|person|protagonist|character)[^.,;\n]{0,90})/i
  );
  if (protagMatch) {
    const full = cleanInline(protagMatch[1]);
    const wearSplit = full.split(/\bwearing\b/i);
    sheet.protagonist = cleanInline(wearSplit[0]);
    if (wearSplit[1]) sheet.outfit = cleanInline(wearSplit[1]);
  } else {
    const charMatch = raw.match(/\b(?:protagonist|main\s+character)\s*:\s*([^\n.;]{4,100})/i);
    if (charMatch) sheet.protagonist = cleanInline(charMatch[1]);
  }

  if (!sheet.outfit) {
    const outfitMatch = raw.match(/\bwearing\s+(?:a\s+|an\s+)?([^.,;\n]{4,70})/i);
    if (outfitMatch) sheet.outfit = cleanInline(outfitMatch[1]);
  }

  // Key consistent props (e.g. "same smartphone throughout", "2026 smartphone")
  const propsMatch = raw.match(/\b(same\s+[a-z0-9\s-]{3,40}\s+throughout)\b/i);
  if (propsMatch) {
    sheet.keyProps = cleanInline(propsMatch[1]);
  } else {
    const explicitProps = raw.match(/\b(?:key\s+props?|props?)\s*:\s*([^\n.;]{4,90})/i);
    if (explicitProps) sheet.keyProps = cleanInline(explicitProps[1]);
  }

  // Era / setting (e.g. "period-accurate 1996 details", "1996 American street")
  const eraMatches: string[] = [];
  const periodAcc = raw.match(/\b(period-accurate\s+[^.,;\n]{3,45})/i);
  if (periodAcc) eraMatches.push(cleanInline(periodAcc[1]));
  const yearStreet = raw.match(/\b((?:18|19|20)\d{2}\s+[A-Za-z][A-Za-z\s-]{3,35}(?:street|city|store|town|era|world|setting))/i);
  if (yearStreet) eraMatches.push(cleanInline(yearStreet[1]));
  if (eraMatches.length > 0) {
    sheet.eraSetting = Array.from(new Set(eraMatches)).join(', ');
  }

  // Camera style
  const camMatch = raw.match(/\b((?:smooth\s+cinematic|handheld|steadycam|tracking|drone|documentary)\s+camera[^.,;\n]{0,45})/i);
  if (camMatch) {
    sheet.cameraStyle = cleanInline(camMatch[1]);
  }

  // Extra visual cues
  const notes: string[] = [];
  if (/\bphotorealistic\b/i.test(raw)) notes.push('Photorealistic photography');
  if (/\bno\s+slideshow\b/i.test(raw)) notes.push('Dynamic motion & fast beat cuts (avoid static slides)');
  if (/\brealistic\s+expressions\b/i.test(raw)) notes.push('Authentic human expressions');
  if (/\bnatural\s+movement\b/i.test(raw)) notes.push('Natural movement');
  if (notes.length > 0) sheet.visualNotes = notes.join(' · ');

  return Object.keys(sheet).length > 0 ? sheet : null;
}

function detectLanguageCode(raw: string): NarrationLanguageCode | null {
  if (/[\u0600-\u06FF]/.test(raw)) {
    if (/(الدارجة التونسية|بالدارجة التونسية|تونسي|تونس|كيفاش|متاعو|لتوا|برشا|ملا|باش|شنوة|باهي)/.test(raw)) {
      return 'ar-TN';
    }
    if (/(المصرية|بالمصري|إزاي|ازاي|عشان|دلوقتي|النهاردة|بتاع|كده|أوي|اوي|مصر)/.test(raw)) {
      return 'ar-EG';
    }
    if (/(المغربية|بالدارجة المغربية|ديال|بزاف|دابا|واش|زوين|المغرب)/.test(raw)) {
      return 'ar-MA';
    }
    if (/(الخليجية|بالخليجي|شلون|وش|هالحين|مره|وايد|السعودية|الإمارات|الكويت|قطر)/.test(raw)) {
      return 'ar-SA';
    }
    if (/(الشامية|بالشامي|لبناني|سوري|أردني|فلسطيني|هلق|كتير|منيح|شو|بدي)/.test(raw)) {
      return 'ar-LB';
    }
    return 'ar';
  }
  if (/\b(tunisian\s+arabic|derja|darija\s+tunisienne)\b/i.test(raw)) return 'ar-TN';
  if (/\b(egyptian\s+arabic|masri)\b/i.test(raw)) return 'ar-EG';
  if (/\b(gulf\s+arabic|khaleeji)\b/i.test(raw)) return 'ar-SA';
  if (/\b(levantine\s+arabic|shami)\b/i.test(raw)) return 'ar-LB';
  if (/\b(moroccan\s+arabic|moroccan\s+darija)\b/i.test(raw)) return 'ar-MA';
  if (/\b(arabic|fusha|modern\s+standard\s+arabic)\b/i.test(raw)) return 'ar';
  return null;
}

function detectVoiceEmotion(raw: string): VoiceEmotionTone | null {
  if (/(غموض|تشويق|سر|مفاجأ|خطر|رعب|suspense|mystery|dramatic|thriller|tension|cliffhanger)/i.test(raw)) {
    return 'dramatic-suspense';
  }
  if (/(ملهم|عظيم|فخر|حلم|انتصار|إنساني|مؤثر|inspiring|epic|passionate|emotional|heartfelt|powerful)/i.test(raw)) {
    return 'inspiring-epic';
  }
  if (/(حكاية|قصة|دافئ|بشري|أحاسيس|مشاعر|مشوق|storytelling|warm|human\s+voice|intimate|sentiment)/i.test(raw)) {
    return 'warm-storyteller';
  }
  if (/(هادئ|تأمل|فلسف|حكمة|calm|reflective|peaceful|gentle|thoughtful)/i.test(raw)) {
    return 'calm-reflective';
  }
  if (/(حماس|سريع|طاقة|فيرال|energetic|viral|exciting|upbeat|lively)/i.test(raw)) {
    return 'energetic-viral';
  }
  if (/(وثائقي|أخبار|جدّي|جدي|تقرير|serious|journalistic|broadcast|investigative)/i.test(raw)) {
    return 'journalistic-serious';
  }
  return null;
}

export function parseVideoPrompt(rawPrompt: string): ParsedPromptDetection {
  const raw = String(rawPrompt || '').trim();
  const { aspectRatio, resolution } = detectAspectAndResolution(raw);
  const targetDurationMinutes = detectDurationMinutes(raw);
  const burnSubtitles = detectBurnSubtitles(raw);
  const visualStyle = detectVisualStyle(raw);
  const languageCode = detectLanguageCode(raw);
  const voiceEmotion = detectVoiceEmotion(raw);
  const suggestedTitle = extractSuggestedTitle(raw);
  const explicitScenes = extractExplicitScenes(raw);
  const explicitNarration = extractExplicitNarration(raw);
  const endingCta = extractEndingCta(raw);
  const continuitySheet = extractContinuitySheet(raw);

  const shortsMode = Boolean(
    (targetDurationMinutes !== null && targetDurationMinutes <= 1.25) ||
      (aspectRatio === '9:16' && (targetDurationMinutes === null || targetDurationMinutes <= 1.5)) ||
      /\b(youtube\s+shorts?|yt\s+shorts?|tiktok|instagram\s+reels?)\b/i.test(raw)
  );

  const lockVerbatim = Boolean(explicitScenes.length >= 2 || explicitNarration);

  const detectedSummary: string[] = [];
  if (languageCode) detectedSummary.push(`Language: ${languageCode}`);
  if (voiceEmotion) detectedSummary.push(`Emotion: ${voiceEmotion}`);
  if (aspectRatio === '9:16') detectedSummary.push('9:16 Vertical (1080×1920)');
  else if (aspectRatio === '16:9') detectedSummary.push('16:9 Landscape');
  if (targetDurationMinutes !== null) {
    detectedSummary.push(
      targetDurationMinutes < 1
        ? `${Math.round(targetDurationMinutes * 60)}s target`
        : `${targetDurationMinutes} min target`
    );
  }
  if (shortsMode) detectedSummary.push('Single-chapter Shorts mode');
  if (burnSubtitles === false) detectedSummary.push('Embedded subtitles OFF');
  else if (burnSubtitles === true) detectedSummary.push('Embedded subtitles ON');
  if (visualStyle) detectedSummary.push(`Style: ${visualStyle}`);
  if (explicitScenes.length >= 2) detectedSummary.push(`${explicitScenes.length} explicit scenes`);
  if (explicitNarration) detectedSummary.push('Verbatim narration detected');
  if (endingCta) detectedSummary.push(`CTA: "${endingCta}"`);
  if (continuitySheet) detectedSummary.push('Continuity sheet extracted');

  return {
    suggestedTitle,
    targetDurationMinutes,
    aspectRatio,
    resolution,
    visualStyle,
    languageCode,
    voiceEmotion,
    burnSubtitles,
    shortsMode,
    lockVerbatim,
    explicitScenes,
    explicitNarration,
    endingCta,
    continuitySheet,
    detectedSummary,
  };
}
