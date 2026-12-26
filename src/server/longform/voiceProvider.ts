import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  SUPPORTED_NARRATION_LANGUAGES,
  type LongFormVisualStyle,
  type LongFormVoiceName,
  type NarrationLanguageCode,
  type VoiceEmotionTone,
} from '../../types/longForm';
import { LONG_PROJECTS_DIR, resolveSafePath } from '../db';
import { getGeminiClient, withModelFallback } from '../geminiClient';

const execFileAsync = promisify(execFile);

const TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
];

function ensureWavBuffer(buf: Buffer, mimeType?: string): Buffer {
  // Already a valid RIFF/WAV container
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    return buf;
  }
  const mt = (mimeType || '').toLowerCase();
  const rateMatch = mt.match(/rate=(\d+)/);
  const chanMatch = mt.match(/channels=(\d+)/);
  const sampleRate = rateMatch ? Math.max(8000, Number(rateMatch[1])) : 24000;
  const numChannels = chanMatch ? Math.max(1, Number(chanMatch[1])) : 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = buf.length;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, buf]);
}

export function getLanguageSpec(code: NarrationLanguageCode) {
  return (
    SUPPORTED_NARRATION_LANGUAGES.find((l) => l.code === code) ??
    SUPPORTED_NARRATION_LANGUAGES[0]
  );
}

export function detectSceneEmotion(
  text: string,
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>
): Exclude<VoiceEmotionTone, 'auto'> {
  const lower = text.toLowerCase();
  if (
    /[؟?]/.test(text) &&
    /(سر|غموض|حقيقة|لغز|ماذا|كيفاش|إزاي|تخيل|secret|mystery|what if|why|hidden|never knew|unexplained)/i.test(
      lower
    )
  ) {
    return 'dramatic-suspense';
  }
  if (
    /(مفاجأ|خطر|تحذير|صادم|سقط|انهار|حرب|كارث|خوف|ظلام|no signal|danger|warning|shocking|collapse|fear|war|dark|lost|tragedy|deadly|crisis)/i.test(
      lower
    )
  ) {
    return 'dramatic-suspense';
  }
  if (
    /(أعظم|إنجاز|حلم|انتصر|فخر|تاريخ|مذهل|ثورة|أمل|معجز|مستقبل|legend|empire|greatest|dream|triumph|amazing|breakthrough|future|inspire|proud)/i.test(
      lower
    )
  ) {
    return 'inspiring-epic';
  }
  if (
    /(تخيل|قصة|حكاية|يوم|الناس|إحساس|قلب|ذكريات|تونس|أهلنا|عائلة|imagine|remember|story|heart|people|felt|moment|life|memories|friend)/i.test(
      lower
    )
  ) {
    return 'warm-storyteller';
  }
  if (
    /(درس|خلاصة|تفكر|هدوء|حكمة|زمن|معنى|lesson|reflect|peace|meaning|legacy|quiet|wisdom|still lives)/i.test(
      lower
    )
  ) {
    return 'calm-reflective';
  }
  if (/[!]/.test(text) || /(اكتشف|تابع|اشترك|يلا|سريع|discover|follow|subscribe|next|fast)/i.test(lower)) {
    return 'energetic-viral';
  }
  if (visualStyle === 'news') return 'journalistic-serious';
  if (visualStyle === 'educational' || visualStyle === 'motion-graphics') return 'conversational-friendly';
  if (visualStyle === 'cinematic' || visualStyle === 'storytelling') return 'warm-storyteller';
  return 'warm-storyteller';
}

function getEmotionDirection(emotion: Exclude<VoiceEmotionTone, 'auto'>): string {
  switch (emotion) {
    case 'warm-storyteller':
      return 'Speak with deep human warmth, empathy, and emotional intimacy—like a gifted storyteller sharing an unforgettable true story face-to-face. Vary your pitch gently, smile subtly on hopeful words, soften your voice on tender moments, and take natural thoughtful breaths between phrases.';
    case 'dramatic-suspense':
      return 'Deliver with cinematic suspense, hushed intrigue, and rising emotional tension. Slow slightly before key reveals, pause naturally for dramatic weight, emphasize turning-point words with real conviction, and keep it deeply human—never stiff or theatrical.';
    case 'inspiring-epic':
      return 'Speak with genuine passion, heartfelt admiration, and uplifting energy. Let your voice swell naturally with awe and pride on pivotal moments while keeping grounded, authentic human cadence.';
    case 'conversational-friendly':
      return 'Sound completely natural, approachable, and relaxed—like a smart, warm human creator talking directly to a close friend. Keep light expressive rhythm, natural hesitations at commas, and zero robotic stiffness.';
    case 'calm-reflective':
      return 'Speak gently with reflective depth, calm presence, and sincere emotional resonance. Use unhurried pacing, soft falling endings, and meaningful quiet pauses that let ideas sink in.';
    case 'energetic-viral':
      return 'Deliver with bright, contagious human enthusiasm and crisp expressive inflection. Hook attention immediately, emphasize surprising details dynamically, and keep momentum lively yet natural.';
    case 'journalistic-serious':
      return 'Speak with grounded credibility, calm authority, and human empathy. Articulate every word cleanly with controlled gravity and natural broadcast phrasing—never monotone.';
  }
}

function getLanguageDeliveryDirection(languageCode: NarrationLanguageCode): string {
  switch (languageCode) {
    case 'ar-TN':
      return 'Speak authentically in natural Tunisian Arabic (الدارجة التونسية) with warm native Tunisian melody, realistic vowels, smooth rhythm, and heartfelt everyday expression—never stiff textbook Arabic and never robotic.';
    case 'ar-EG':
      return 'Speak authentically in warm Egyptian Arabic (العامية المصرية) with lively natural Cairo cadence, genuine human feeling, and effortless conversational flow—never robotic.';
    case 'ar-SA':
      return 'Speak authentically in natural Gulf Arabic (اللهجة الخليجية) with dignified warmth, smooth native rhythm, and heartfelt human storytelling tone.';
    case 'ar-LB':
      return 'Speak authentically in soft, melodic Levantine Arabic (اللهجة الشامية) with expressive warmth, natural intimacy, and graceful human intonation.';
    case 'ar-MA':
      return 'Speak authentically in natural Moroccan Arabic (الدارجة المغربية) with warm native rhythm, genuine expression, and clear conversational flow.';
    case 'ar':
      return 'Speak in eloquent, deeply human Modern Standard Arabic (العربية الفصحى) with authentic vowelization, rich documentary emotion, natural breathing, and expressive pitch variation—like a beloved Arabic documentary narrator, NOT a flat news machine.';
    case 'fr':
      return 'Speak in clear, natural, emotionally expressive French with organic phrasing and gentle pauses.';
    case 'es':
      return 'Speak in clear, warm, natural Spanish with authentic emotional inflection.';
    case 'de':
      return 'Speak in clear, natural, warmly articulated German with steady human rhythm.';
    case 'it':
      return 'Speak in expressive, melodic, natural Italian with heartfelt warmth.';
    case 'pt':
      return 'Speak in warm, clear, natural Portuguese with organic conversational cadence.';
    default:
      return 'Speak in natural, deeply human, emotionally expressive English with authentic breathing and dynamic cadence.';
  }
}

function buildVoiceDirectionStyle(
  languageCode: NarrationLanguageCode,
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>,
  voiceEmotion: VoiceEmotionTone = 'auto',
  sceneText = ''
): string {
  const resolvedEmotion =
    voiceEmotion === 'auto' ? detectSceneEmotion(sceneText, visualStyle) : voiceEmotion;
  const emotionCue = getEmotionDirection(resolvedEmotion);
  const langCue = getLanguageDeliveryDirection(languageCode);
  return `${emotionCue} ${langCue} Avoid flat monotone delivery; sound unmistakably like a real human voice recorded in a warm studio microphone.`;
}

export const VOICE_WARMTH_AF =
  'highpass=f=75,equalizer=f=210:t=q:w=1.1:g=1.4,equalizer=f=3200:t=q:w=1.4:g=1.1,acompressor=threshold=-20dB:ratio=2.2:attack=15:release=140,apad=pad_dur=0.30,aresample=48000';

function splitTextForTts(text: string, maxChars = 520): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences = clean
    .split(/(?<=[.!?\u061F\u06D4])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  for (const s of sentences) {
    if ((current ? `${current} ${s}` : s).length <= maxChars) {
      current = current ? `${current} ${s}` : s;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (s.length <= maxChars) {
      current = s;
    } else {
      // Split long run-on sentence on commas/spaces
      const words = s.split(/\s+/);
      let part = '';
      for (const w of words) {
        if ((part ? `${part} ${w}` : w).length > maxChars && part) {
          chunks.push(part);
          part = w;
        } else {
          part = part ? `${part} ${w}` : w;
        }
      }
      if (part) current = part;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function probeAudioDurationSec(audioPath: string): Promise<number> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    audioPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ duration?: string }>;
  };
  const d = Number(parsed.format?.duration ?? parsed.streams?.[0]?.duration ?? 0);
  return Number.isFinite(d) && d > 0 ? Number(d.toFixed(3)) : 0;
}

async function synthesizeTtsChunkWav(params: {
  text: string;
  voiceName: LongFormVoiceName;
  styleInstruction: string;
  outWavPath: string;
}): Promise<void> {
  const ai = getGeminiClient();
  const response = await withModelFallback(
    TTS_MODELS,
    (model) => {
      const supportsSpeechMetadata = !model.includes('3.1-flash-tts');
      return ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              supportsSpeechMetadata
                ? {
                    text: params.text,
                    speechMetadata: {
                      style: params.styleInstruction,
                    },
                  }
                : {
                    text: params.text,
                  },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: params.voiceName },
            },
          },
        },
      });
    },
    'longform-tts',
    { recoveryRounds: 1, roundDelayMs: 2000 }
  );

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  const base64Audio = audioPart?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Gemini TTS returned an empty audio payload.');
  }

  const rawBuffer = Buffer.from(base64Audio, 'base64');
  if (rawBuffer.length < 100) {
    throw new Error('Gemini TTS returned an unexpectedly small WAV buffer.');
  }

  const wavBuffer = ensureWavBuffer(rawBuffer, audioPart?.inlineData?.mimeType);
  fs.mkdirSync(path.dirname(params.outWavPath), { recursive: true });
  fs.writeFileSync(params.outWavPath, wavBuffer);
}

export async function generateSceneNarrationAudio(params: {
  projectId: string;
  sceneId: string;
  text: string;
  languageCode: NarrationLanguageCode;
  voiceName: LongFormVoiceName;
  visualStyle: Exclude<LongFormVisualStyle, 'auto'>;
  voiceEmotion?: VoiceEmotionTone;
}): Promise<{
  audioPath: string;
  audioUrl: string;
  durationSec: number;
  resolvedEmotion: Exclude<VoiceEmotionTone, 'auto'>;
}> {
  const audioDir = resolveSafePath(LONG_PROJECTS_DIR, params.projectId, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });

  const finalFilename = `scene_${params.sceneId}.wav`;
  const finalWavPath = resolveSafePath(audioDir, finalFilename);
  const chunks = splitTextForTts(params.text, 520);
  if (chunks.length === 0) {
    throw new Error('Scene narration text is empty.');
  }

  const requestedEmotion = params.voiceEmotion ?? 'auto';
  const resolvedEmotion =
    requestedEmotion === 'auto'
      ? detectSceneEmotion(params.text, params.visualStyle)
      : requestedEmotion;
  const styleInstruction = buildVoiceDirectionStyle(
    params.languageCode,
    params.visualStyle,
    resolvedEmotion,
    params.text
  );
  const rawChunkPaths: string[] = [];

  try {
    for (let i = 0; i < chunks.length; i++) {
      const chunkPath = resolveSafePath(audioDir, `tmp_${params.sceneId}_${i}.wav`);
      await synthesizeTtsChunkWav({
        text: chunks[i],
        voiceName: params.voiceName,
        styleInstruction,
        outWavPath: chunkPath,
      });
      rawChunkPaths.push(chunkPath);
    }

    if (rawChunkPaths.length === 1) {
      // Normalize to 48kHz stereo PCM WAV with gentle studio voice leveling & trailing 0.28s breath
      await execFileAsync('ffmpeg', [
        '-y',
        '-nostats',
        '-loglevel',
        'error',
        '-i',
        rawChunkPaths[0],
        '-af',
        VOICE_WARMTH_AF,
        '-ac',
        '2',
        '-ar',
        '48000',
        '-c:a',
        'pcm_s16le',
        finalWavPath,
      ]);
    } else {
      const concatListPath = resolveSafePath(audioDir, `tmp_${params.sceneId}_concat.txt`);
      const listContent = rawChunkPaths
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(concatListPath, listContent, 'utf-8');
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-nostats',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatListPath,
          '-af',
          VOICE_WARMTH_AF,
          '-ac',
          '2',
          '-ar',
          '48000',
          '-c:a',
          'pcm_s16le',
          finalWavPath,
        ]);
      } finally {
        if (fs.existsSync(concatListPath)) fs.unlinkSync(concatListPath);
      }
    }
  } finally {
    for (const tmp of rawChunkPaths) {
      if (fs.existsSync(tmp)) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  const durationSec = await probeAudioDurationSec(finalWavPath);
  if (durationSec <= 0.1) {
    throw new Error('Normalized scene narration audio has invalid zero duration.');
  }

  return {
    audioPath: finalWavPath,
    audioUrl: `/api/long-form/files/${encodeURIComponent(params.projectId)}/audio/${encodeURIComponent(
      finalFilename
    )}`,
    durationSec,
    resolvedEmotion,
  };
}

export function getVoicePreviewSampleText(languageCode: NarrationLanguageCode): string {
  switch (languageCode) {
    case 'ar-TN':
      return 'تخيل معايا لحظة... حكاية صغيرة بدلت تاريخ كامل، ومازال أثرها عايش بيناتنا لتوا.';
    case 'ar-EG':
      return 'تخيل معايا كده لحظة واحدة... قصة حقيقية غيّرت مجرى التاريخ، ولسه تأثيرها عايش معانا لحد النهاردة.';
    case 'ar-SA':
      return 'تخيّل معي لحظة وحدة... قصة غيرت مجرى التاريخ، ولا زال أثرها حي في حياتنا لين اليوم.';
    case 'ar-LB':
      return 'تخيّل معي للحظة... حكاية حقيقية غيّرت كل شي، وبعدو أثرها عايش بقلوبنا لهلق.';
    case 'ar-MA':
      return 'تخيل معايا غير لحظة وحدة... قصة حقيقية بدلات التاريخ، ومازال الأثر ديالها باين حتى ليوم.';
    case 'ar':
      return 'تخيل معي للحظة... حكاية استثنائية غيرت مجرى التاريخ، وما زال صداها حياً بيننا حتى اليوم.';
    case 'fr':
      return "Imaginez un instant... une seule histoire vraie qui a changé le cours du temps, et dont l'écho résonne encore aujourd'hui.";
    case 'es':
      return 'Imagina por un momento... una historia real que cambió el rumbo de la historia y todavía hoy nos sorprende.';
    case 'de':
      return 'Stell dir einen Moment vor... eine wahre Geschichte, die alles veränderte und bis heute nachhallt.';
    case 'it':
      return 'Immagina per un istante... una storia vera che ha cambiato per sempre il corso del tempo.';
    case 'pt':
      return 'Imagine por um instante... uma história real que mudou tudo e ainda ecoa nos dias de hoje.';
    default:
      return 'Imagine for a single moment... one unforgettable story that quietly changed history forever, and still shapes our world today.';
  }
}

export async function synthesizeVoicePreviewWav(params: {
  languageCode: NarrationLanguageCode;
  voiceName: LongFormVoiceName;
  voiceEmotion: VoiceEmotionTone;
  customText?: string;
}): Promise<{ wavBuffer: Buffer; sampleText: string; resolvedEmotion: Exclude<VoiceEmotionTone, 'auto'> }> {
  const sampleText =
    params.customText?.trim().slice(0, 220) || getVoicePreviewSampleText(params.languageCode);
  const resolvedEmotion =
    params.voiceEmotion === 'auto'
      ? detectSceneEmotion(sampleText, 'storytelling')
      : params.voiceEmotion;
  const styleInstruction = buildVoiceDirectionStyle(
    params.languageCode,
    'storytelling',
    resolvedEmotion,
    sampleText
  );

  const tmpDir = path.join(LONG_PROJECTS_DIR, '_voice_previews');
  fs.mkdirSync(tmpDir, { recursive: true });
  const key = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const rawPath = path.join(tmpDir, `raw_${key}.wav`);
  const warmPath = path.join(tmpDir, `warm_${key}.wav`);

  try {
    await synthesizeTtsChunkWav({
      text: sampleText,
      voiceName: params.voiceName,
      styleInstruction,
      outWavPath: rawPath,
    });
    await execFileAsync('ffmpeg', [
      '-y',
      '-nostats',
      '-loglevel',
      'error',
      '-i',
      rawPath,
      '-af',
      VOICE_WARMTH_AF,
      '-ac',
      '2',
      '-ar',
      '48000',
      '-c:a',
      'pcm_s16le',
      warmPath,
    ]);
    const wavBuffer = fs.readFileSync(warmPath);
    return { wavBuffer, sampleText, resolvedEmotion };
  } finally {
    for (const p of [rawPath, warmPath]) {
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
  }
}
