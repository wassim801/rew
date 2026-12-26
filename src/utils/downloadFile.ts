const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // Match server 4 MiB cap to avoid proxy >32 MiB truncation

async function fetchWithRangeRetry(url: string, headers?: HeadersInit): Promise<Response> {
  let attempt = 0;
  const maxRetries = 3;

  while (true) {
    const res = await fetch(url, { credentials: 'same-origin', headers });
    if (
      (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
      attempt < maxRetries
    ) {
      const retryAfterSec = Number(res.headers.get('Retry-After'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(15000, retryAfterSec * 1000)
          : Math.min(12000, 1800 * Math.pow(1.6, attempt));
      attempt++;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return res;
  }
}

export async function downloadFileSafely(
  rawUrl: string,
  fallbackFilename: string
): Promise<void> {
  const cleanUrl = rawUrl.trim();
  if (!cleanUrl) {
    throw new Error('Download URL is missing.');
  }

  const firstRes = await fetchWithRangeRetry(cleanUrl, {
    Range: `bytes=0-${DOWNLOAD_CHUNK_BYTES - 1}`,
  });

  if (!firstRes.ok && firstRes.status !== 206) {
    if (firstRes.status === 404) {
      throw new Error('File not found on server yet. Please render or export again.');
    }
    if (firstRes.status === 429) {
      throw new Error('Too many requests right now (HTTP 429). Please wait a few seconds and retry.');
    }
    throw new Error(`Failed to download file (HTTP ${firstRes.status}).`);
  }

  let blob: Blob;
  if (firstRes.status === 206) {
    const contentType = firstRes.headers.get('Content-Type') || 'application/octet-stream';
    const contentRange = firstRes.headers.get('Content-Range') || '';
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
    const firstBuf = await firstRes.arrayBuffer();

    if (!m) {
      blob = new Blob([firstBuf], { type: contentType });
    } else {
      const parts: ArrayBuffer[] = [firstBuf];
      let offset = Number(m[2]) + 1;
      const total = Number(m[3]);

      while (offset < total) {
        const end = Math.min(total - 1, offset + DOWNLOAD_CHUNK_BYTES - 1);
        const chunkRes = await fetchWithRangeRetry(cleanUrl, {
          Range: `bytes=${offset}-${end}`,
        });
        if (!chunkRes.ok && chunkRes.status !== 206) {
          throw new Error(`Download interrupted at ${Math.round((offset / total) * 100)}% (HTTP ${chunkRes.status}).`);
        }
        const chunkRange = chunkRes.headers.get('Content-Range') || '';
        const cm = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(chunkRange);
        const chunkBuf = await chunkRes.arrayBuffer();
        if (chunkBuf.byteLength === 0) break;
        parts.push(chunkBuf);
        offset = cm ? Number(cm[2]) + 1 : offset + chunkBuf.byteLength;
      }

      blob = new Blob(parts, { type: contentType });
    }
  } else {
    blob = await firstRes.blob();
  }

  const blobUrl = URL.createObjectURL(blob);

  let filename = fallbackFilename;
  try {
    const parsedPath = new URL(cleanUrl, window.location.origin).pathname;
    const lastSeg = decodeURIComponent(parsedPath.split('/').pop() || '');
    if (lastSeg && lastSeg.includes('.')) {
      filename = lastSeg;
    }
  } catch {
    // Keep fallbackFilename
  }

  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 60_000);
}
