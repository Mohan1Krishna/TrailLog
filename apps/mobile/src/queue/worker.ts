import { listQueue } from "../storage/queueDb";
import { uploadWithRetry } from "../upload/uploader";
import type { QueueItem } from "./types";

export async function nextUpload(): Promise<QueueItem | undefined> {
  const items = await listQueue();
  return items.find((item) => item.status === "queued" || item.status === "uploading");
}

export async function uploadQueuedItem(
  item: QueueItem,
  apiUrl: string,
  onProgress: (bytesSent: number) => void,
  shouldStop: () => boolean
) {
  await uploadWithRetry(
    item,
    apiUrl.replace(/\/$/, ""),
    ({ bytesSent }) => onProgress(bytesSent),
    shouldStop
  );
}
