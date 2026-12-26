import type { LogoPosition, ProjectRecord, HighlightRecord, ProjectLogoConfig } from '../types/studio';

const MAX_LOGO_BYTES = 10 * 1024 * 1024;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function parseLogoJsonSafe<T>(res: Response, fallbackMsg: string): Promise<T> {
  const text = await res.text();
  if (!text) {
    if (!res.ok) throw new Error(`${fallbackMsg} (HTTP ${res.status})`);
    return {} as T;
  }
  try {
    const data = JSON.parse(text) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `${fallbackMsg} (HTTP ${res.status})`);
    }
    return data;
  } catch (err) {
    if (err instanceof Error && !/Unexpected token|JSON/i.test(err.message)) {
      throw err;
    }
    const cleaned = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    throw new Error(
      `${fallbackMsg} (HTTP ${res.status}${cleaned ? `: ${cleaned.slice(0, 140)}` : ''})`
    );
  }
}

function inferMimeType(filename: string, rawType?: string): string {
  if (rawType && /^image\/(png|jpeg|webp)$/i.test(rawType)) return rawType;
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return 'image/png';
}

async function postLogoWithResilience<T>(params: {
  url: string;
  file: File;
  position?: LogoPosition;
  sizePct?: number;
  opacity?: number;
  fallbackError: string;
}): Promise<T> {
  const { url, file, position, sizePct, opacity, fallbackError } = params;

  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    throw new Error('Unsupported logo format. Please upload a PNG, JPG, or WEBP image.');
  }
  if (file.size > MAX_LOGO_BYTES) {
    throw new Error('Logo image must be 10 MB or smaller.');
  }

  // Materialize file bytes in memory first so resetting <input type="file"> never invalidates the upload stream
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) {
    throw new Error('Selected logo file is empty.');
  }

  const mime = inferMimeType(file.name, file.type);
  const buildFormData = () => {
    const fd = new FormData();
    fd.append('logo', new Blob([bytes], { type: mime }), file.name);
    if (position !== undefined) fd.append('position', position);
    if (sizePct !== undefined) fd.append('sizePct', String(sizePct));
    if (opacity !== undefined) fd.append('opacity', String(opacity));
    return fd;
  };

  let lastNetworkErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: buildFormData(),
      });
      return await parseLogoJsonSafe<T>(res, fallbackError);
    } catch (err) {
      if (err instanceof TypeError) {
        lastNetworkErr = err;
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }

  // Fallback to JSON base64 payload if multipart upload was blocked by a browser extension or proxy
  try {
    const dataBase64 = arrayBufferToBase64(bytes);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        dataBase64,
        position,
        sizePct,
        opacity,
      }),
    });
    return await parseLogoJsonSafe<T>(res, fallbackError);
  } catch (fallbackErr) {
    if (fallbackErr instanceof TypeError) {
      const msg =
        (lastNetworkErr instanceof Error ? lastNetworkErr.message : '') || fallbackErr.message;
      throw new Error(
        `Could not reach the local server to upload logo (${msg || 'network error'}). Please wait a moment and try again.`
      );
    }
    throw fallbackErr;
  }
}

export async function uploadStandaloneLogo(params: {
  file: File;
  position: LogoPosition;
  sizePct: number;
  opacity: number;
}): Promise<ProjectLogoConfig> {
  const data = await postLogoWithResilience<{ logo?: ProjectLogoConfig }>({
    url: '/api/logos/upload',
    file: params.file,
    position: params.position,
    sizePct: params.sizePct,
    opacity: params.opacity,
    fallbackError: 'Failed to upload brand logo',
  });
  if (!data.logo) {
    throw new Error('Server did not return uploaded logo metadata.');
  }
  return data.logo;
}

export async function uploadProjectLogoAsset(params: {
  projectId: string;
  file: File;
  position?: LogoPosition;
  sizePct?: number;
  opacity?: number;
}): Promise<{ project?: ProjectRecord; highlights?: HighlightRecord[] }> {
  return postLogoWithResilience<{ project?: ProjectRecord; highlights?: HighlightRecord[] }>({
    url: `/api/projects/${encodeURIComponent(params.projectId)}/logo`,
    file: params.file,
    position: params.position,
    sizePct: params.sizePct,
    opacity: params.opacity,
    fallbackError: 'Failed to upload project logo',
  });
}
