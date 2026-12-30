import * as tus from "tus-js-client";
import { updateQueueItem } from "../storage/queueDb";
import type { QueueItem } from "../queue/types";

const CHUNK_SIZE = 64 * 1024;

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

export async function uploadItem(
  item: QueueItem,
  apiUrl: string,
  onProgress: (progress: UploadProgress) => void
): Promise<void> {
  await updateQueueItem(item.photoId, {
    status: "uploading",
    lastError: null,
  });

  await new Promise<void>((resolve, reject) => {
    const upload = new tus.Upload(
      { uri: item.compressedUri } as unknown as File,
      {
        endpoint: `${apiUrl}/files`,
        uploadUrl: item.uploadUrl || undefined,
        chunkSize: CHUNK_SIZE,
        retryDelays: [1000, 2000, 4000, 8000],
        onShouldRetry(error) {
          const status = error.originalResponse?.getStatus?.() ?? 0;
          if (status === 429 || status === 503) {
            return true;
          }
          return status === 0 || status === 409 || status === 423 || status >= 500;
        },
        metadata: {
          photoId: item.photoId,
          caption: item.caption,
          sha256: item.sha256,
          filename: `${item.photoId}.jpg`,
          filetype: "image/jpeg",
        },
        headers: {
          "X-Photo-Id": item.photoId,
        },
        onAfterResponse(_req, res) {
          const url = upload.url;
          if (url) {
            void updateQueueItem(item.photoId, { uploadUrl: url });
          }
          const status = res.getStatus();
          if (status === 409) {
            resolve();
          }
        },
        onProgress(bytesSent, bytesTotal) {
          onProgress({ photoId: item.photoId, bytesSent, bytesTotal });
          void updateQueueItem(item.photoId, {
            bytesSent,
            status: "uploading",
            uploadUrl: upload.url,
          });
        },
        onError(error) {
          reject(error);
        },
        onSuccess() {
          resolve();
        },
      }
    );

    upload.start();
  });

  await updateQueueItem(item.photoId, {
    status: "done",
    bytesSent: item.compressedBytes,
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
    try {
      await uploadItem({ ...item, retryCount: attempt }, apiUrl, onProgress);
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

      await updateQueueItem(item.photoId, {
        status: attempt >= 12 ? "failed" : "queued",
        retryCount: attempt,
        lastError: message,
      });

      if (attempt >= 12) {
        throw error;
      }
      await sleep(retryDelay(attempt, retryAfter || null));
    }
  }
}
