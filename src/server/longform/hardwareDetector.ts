import { execFile } from 'child_process';
import os from 'os';
import { promisify } from 'util';
import type { SystemHardwareStats } from '../../types/longForm';
import { DATA_ROOT } from '../db';

const execFileAsync = promisify(execFile);

async function probeDiskSpaceGb(targetDir: string): Promise<{ totalGb: number; freeGb: number }> {
  try {
    const { stdout } = await execFileAsync('df', ['-k', targetDir], { timeout: 2500 });
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const cols = lines[lines.length - 1].trim().split(/\s+/);
      // POSIX df -k: Filesystem 1024-blocks Used Available Capacity Mounted
      const totalKb = Number(cols[1]);
      const availKb = Number(cols[3]);
      if (Number.isFinite(totalKb) && Number.isFinite(availKb)) {
        return {
          totalGb: Number((totalKb / (1024 * 1024)).toFixed(1)),
          freeGb: Number((availKb / (1024 * 1024)).toFixed(1)),
        };
      }
    }
  } catch {
    // Fallback if df fails
  }
  return { totalGb: 0, freeGb: 0 };
}

async function probeFfmpeg(): Promise<{ available: boolean; version: string }> {
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], { timeout: 2500 });
    const firstLine = stdout.split('\n')[0]?.trim() || 'ffmpeg available';
    const match = firstLine.match(/ffmpeg version ([^\s]+)/i);
    return { available: true, version: match ? match[1] : firstLine };
  } catch {
    return { available: false, version: 'unavailable' };
  }
}

async function probeNvidiaGpu(): Promise<{ name: string | null; vramMb: number | null }> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 1800 }
    );
    const first = stdout.trim().split('\n')[0];
    if (!first) return { name: null, vramMb: null };
    const [namePart, vramPart] = first.split(',').map((s) => s.trim());
    const vramMb = Number(vramPart);
    return {
      name: namePart || null,
      vramMb: Number.isFinite(vramMb) ? vramMb : null,
    };
  } catch {
    return { name: null, vramMb: null };
  }
}

function normalizeHttpUrl(raw?: string | null, fallback = ''): string {
  const candidate = (raw || fallback).trim().replace(/\/+$/, '');
  if (!candidate) return '';
  if (!/^https?:\/\//i.test(candidate)) return '';
  return candidate;
}

async function probeOllama(baseUrl?: string | null): Promise<{ available: boolean; models: string[] }> {
  const url = normalizeHttpUrl(baseUrl, process.env.OLLAMA_URL || 'http://127.0.0.1:11434');
  if (!url) return { available: false, models: [] };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const res = await fetch(`${url}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: false, models: [] };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map((m) => String(m.name || '').trim())
      .filter(Boolean)
      .slice(0, 12);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

async function probeComfyUi(baseUrl?: string | null): Promise<boolean> {
  const url = normalizeHttpUrl(baseUrl, process.env.COMFYUI_URL || 'http://127.0.0.1:8188');
  if (!url) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const res = await fetch(`${url}/system_stats`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function detectSystemHardware(options?: {
  ollamaUrl?: string | null;
  comfyuiUrl?: string | null;
}): Promise<SystemHardwareStats> {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.trim() || 'Unknown CPU';
  const cpuCores = cpus.length || 1;
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMb = Math.round(os.freemem() / (1024 * 1024));
  const usedPct = totalMb > 0 ? Math.round(((totalMb - freeMb) / totalMb) * 100) : 0;
  const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));

  const [disk, ffmpeg, gpu, ollama, comfyuiAvailable] = await Promise.all([
    probeDiskSpaceGb(DATA_ROOT),
    probeFfmpeg(),
    probeNvidiaGpu(),
    probeOllama(options?.ollamaUrl),
    probeComfyUi(options?.comfyuiUrl),
  ]);

  const gpuAccelerated = Boolean(gpu.name && (gpu.vramMb ?? 0) >= 4000);
  const recommendedProfile = gpuAccelerated ? 'gpu-accelerated' : 'cpu-hybrid';
  const recommendedProfileNote = gpuAccelerated
    ? `GPU detected (${gpu.name}, ${gpu.vramMb} MB VRAM). Local ComfyUI & parallel FFmpeg encoding supported.`
    : `CPU-safe hybrid studio (${cpuCores} cores, ${(totalMb / 1024).toFixed(
        1
      )} GB RAM). Uses Gemini reasoning/TTS + Sharp/SVG motion-graphic scenes + local FFmpeg assembly.`;

  return {
    cpuModel,
    cpuCores,
    loadAvg1m,
    ramTotalMb: totalMb,
    ramFreeMb: freeMb,
    ramUsedPct: usedPct,
    diskTotalGb: disk.totalGb,
    diskFreeGb: disk.freeGb,
    ffmpegAvailable: ffmpeg.available,
    ffmpegVersion: ffmpeg.version,
    gpuName: gpu.name,
    gpuVramMb: gpu.vramMb,
    ollamaAvailable: ollama.available,
    ollamaModels: ollama.models,
    comfyuiAvailable,
    recommendedProfile,
    recommendedProfileNote,
    checkedAt: new Date().toISOString(),
  };
}
