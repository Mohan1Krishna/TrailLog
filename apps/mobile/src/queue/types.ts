export type QueueStatus = "queued" | "uploading" | "done" | "failed";

export type QueueItem = {
  photoId: string;
  caption: string;
  originalUri: string;
  compressedUri: string;
  originalBytes: number;
  compressedBytes: number;
  sha256: string;
  status: QueueStatus;
  bytesSent: number;
  retryCount: number;
  uploadUrl: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};
