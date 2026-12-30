import * as tus from "tus-js-client";
import { getQueueItem, updateQueueItem } from "../storage/queueDb";
import type { QueueItem } from "../queue/types";

const CHUNK_SIZE = 64 * 1024;
const STALL_MS = 60_000;
const STALL_CHECK_MS = 2_000;

export type UploadProgress = {
  photoId: string;
  bytesSent: number;
  bytesTotal: number;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(attempt: number, retryAfterHeader?: string | null) {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 30_000);
    }
  }
  const exp = Math.min(30_000, 500 * 2 ** attempt);
  return Math.floor(Math.random() * exp);
}

function resolveUploadUrl(apiUrl: string, uploadUrl: string | null | undefined) {
  if (!uploadUrl) return null;
  if (/^https?:\/\//i.test(uploadUrl)) return uploadUrl;
  const base = apiUrl.replace(/\/$/, "");
  return uploadUrl.startsWith("/") ? `${base}${uploadUrl}` : `${base}/${uploadUrl}`;
}

async function syncOffsetFromServer(
  item: QueueItem,
  apiUrl: string,
  onProgress: (progress: UploadProgress) => void
): Promise<QueueItem> {
  const uploadUrl = resolveUploadUrl(apiUrl, item.uploadUrl);
  if (!uploadUrl) return item;

  const response = await fetch(uploadUrl, {
    method: "HEAD",
    headers: { "Tus-Resumable": "1.0.0" },
  });

  if (response.status === 404 || response.status === 410) {
    await updateQueueItem(item.photoId, { uploadUrl: null });
    return { ...item, uploadUrl: null };
  }

  if (!response.ok) {
    throw new Error(`HEAD ${response.status} while resuming upload`);
  }

  const offset = Number(response.headers.get("Upload-Offset"));
  if (!Number.isFinite(offset) || offset < 0) {
    throw new Error("Server returned an invalid upload offset");
  }

  const bytesTotal = item.compressedBytes;
  await updateQueueItem(item.photoId, {
    bytesSent: offset,
    uploadUrl,
    status: offset >= bytesTotal && bytesTotal > 0 ? "done" : "uploading",
  });
  onProgress({ photoId: item.photoId, bytesSent: offset, bytesTotal });
  return { ...item, bytesSent: offset, uploadUrl };
}

export async function uploadItem(
  item: QueueItem,
  apiUrl: string,
  onProgress: (progress: UploadProgress) => void
): Promise<void> {
  const current = (await getQueueItem(item.photoId)) ?? item;
  const synced = await syncOffsetFromServer(current, apiUrl, onProgress);
  if (synced.compressedBytes > 0 && synced.bytesSent >= synced.compressedBytes) {
    await updateQueueItem(synced.photoId, {
      status: "done",
      bytesSent: synced.compressedBytes,
      lastError: null,
    });
    return;
  }

  await updateQueueItem(synced.photoId, {
    status: "uploading",
    lastError: null,
    uploadUrl: synced.uploadUrl,
    bytesSent: synced.bytesSent,
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let lastProgressAt = Date.now();
    let lastBytes = synced.bytesSent;
    const upload = new tus.Upload(
      { uri: synced.compressedUri } as unknown as File,
      {
        endpoint: `${apiUrl}/files`,
        uploadUrl: synced.uploadUrl || undefined,
        chunkSize: CHUNK_SIZE,
        retryDelays: [1000, 2000, 4000, 8000],
        onShouldRetry(error) {
          const status = error.originalResponse?.getStatus?.() ?? 0;
          if (status === 429 || status === 503 || status === 408 || status === 499) {
            return true;
          }
          return status === 0 || status === 409 || status === 423 || status >= 500;
        },
        metadata: {
          photoId: synced.photoId,
          caption: synced.caption,
          sha256: synced.sha256,
          filename: `${synced.photoId}.jpg`,
          filetype: "image/jpeg",
        },
        headers: {
          "X-Photo-Id": synced.photoId,
        },
        onAfterResponse(_req, res) {
          const url = resolveUploadUrl(apiUrl, upload.url);
          if (url) {
            void updateQueueItem(synced.photoId, { uploadUrl: url });
          }
          const status = res.getStatus();
          if (status === 409) {
            finish(resolve);
          }
        },
        onProgress(bytesSent, bytesTotal) {
          lastProgressAt = Date.now();
          lastBytes = bytesSent;
          onProgress({ photoId: synced.photoId, bytesSent, bytesTotal });
          void updateQueueItem(synced.photoId, {
            bytesSent,
            status: "uploading",
            uploadUrl: resolveUploadUrl(apiUrl, upload.url) ?? synced.uploadUrl,
          });
        },
        onError(error) {
          finish(() => reject(error));
        },
        onSuccess() {
          finish(resolve);
        },
      }
    );

    const watchdog = setInterval(() => {
      if (settled) return;
      if (Date.now() - lastProgressAt < STALL_MS) return;
      // Mid-chunk PATCH can close without an XHR error. Abort so retry can HEAD.
      void upload.abort();
      finish(() =>
        reject(
          new Error(
            `Upload stalled at ${lastBytes} bytes; will resume from the server offset`
          )
        )
      );
    }, STALL_CHECK_MS);

    function finish(next: () => void) {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      next();
    }

    upload.start();
  });

  await updateQueueItem(synced.photoId, {
    status: "done",
    bytesSent: synced.compressedBytes,
    lastError: null,
  });
}

export async function uploadWithRetry(
  item: QueueItem,
  apiUrl: string,
  onProgress: (progress: UploadProgress) => void,
  shouldStop: () => boolean
): Promise<void> {
  let attempt = item.retryCount;
  while (!shouldStop()) {
    const latest = (await getQueueItem(item.photoId)) ?? item;
    try {
      await uploadItem({ ...latest, retryCount: attempt }, apiUrl, onProgress);
      return;
    } catch (error) {
      attempt += 1;
      const status =
        typeof error === "object" &&
        error &&
        "originalResponse" in error
          ? (error as { originalResponse?: { getStatus?: () => number } }).originalResponse?.getStatus?.()
          : undefined;
      const message =
        status === 429 || status === 503
          ? "Server is busy. Try again later."
          : error instanceof Error
            ? error.message
            : String(error);
      const retryAfter =
        typeof error === "object" &&
        error &&
        "originalResponse" in error &&
        (error as { originalResponse?: { getHeader?: (name: string) => string } })
          .originalResponse?.getHeader?.("Retry-After");

      const afterError = (await getQueueItem(item.photoId)) ?? latest;
      let bytesSent = afterError.bytesSent;
      if (afterError.uploadUrl) {
        try {
          const synced = await syncOffsetFromServer(afterError, apiUrl, onProgress);
          bytesSent = synced.bytesSent;
        } catch {
          // Keep the last known offset if HEAD fails; the next attempt will HEAD again.
        }
      }

      await updateQueueItem(item.photoId, {
        status: attempt >= 12 ? "failed" : "queued",
        retryCount: attempt,
        lastError: message,
        bytesSent,
      });

      if (attempt >= 12) {
        throw error;
      }
      await sleep(retryDelay(attempt, retryAfter || null));
    }
  }
}
