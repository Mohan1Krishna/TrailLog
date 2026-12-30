import * as Crypto from "expo-crypto";
import { persistAndCompress } from "../upload/compress";
import { insertQueueItem } from "../storage/queueDb";

export async function enqueuePhoto(uri: string, caption: string) {
  const photoId = Crypto.randomUUID();
  const stored = await persistAndCompress(uri, photoId);
  const now = new Date().toISOString();
  await insertQueueItem({
    photoId,
    caption: caption.trim(),
    originalUri: stored.originalUri,
    compressedUri: stored.compressedUri,
    originalBytes: stored.originalBytes,
    compressedBytes: stored.compressedBytes,
    sha256: stored.sha256,
    status: "queued",
    bytesSent: 0,
    retryCount: 0,
    uploadUrl: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  });
  return stored;
}
