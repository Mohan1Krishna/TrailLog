import * as SQLite from "expo-sqlite";
import type { QueueItem, QueueStatus } from "./types";

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function db() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const database = await SQLite.openDatabaseAsync("traillog.db");
      await database.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS queue (
          photo_id TEXT PRIMARY KEY NOT NULL,
          caption TEXT NOT NULL,
          original_uri TEXT NOT NULL,
          compressed_uri TEXT NOT NULL,
          original_bytes INTEGER NOT NULL,
          compressed_bytes INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          status TEXT NOT NULL,
          bytes_sent INTEGER NOT NULL,
          retry_count INTEGER NOT NULL,
          upload_url TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
      `);
      return database;
    })();
  }
  return dbPromise;
}

function mapRow(row: Record<string, unknown>): QueueItem {
  return {
    photoId: String(row.photo_id),
    caption: String(row.caption ?? ""),
    originalUri: String(row.original_uri),
    compressedUri: String(row.compressed_uri),
    originalBytes: Number(row.original_bytes),
    compressedBytes: Number(row.compressed_bytes),
    sha256: String(row.sha256 ?? ""),
    status: row.status as QueueStatus,
    bytesSent: Number(row.bytes_sent ?? 0),
    retryCount: Number(row.retry_count ?? 0),
    uploadUrl: row.upload_url ? String(row.upload_url) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function listQueue(): Promise<QueueItem[]> {
  const database = await db();
  const rows = await database.getAllAsync<Record<string, unknown>>(
    "SELECT * FROM queue ORDER BY created_at DESC"
  );
  return rows.map(mapRow);
}

export async function insertQueueItem(item: QueueItem): Promise<void> {
  const database = await db();
  await database.runAsync(
    `INSERT INTO queue (
      photo_id, caption, original_uri, compressed_uri, original_bytes, compressed_bytes,
      sha256, status, bytes_sent, retry_count, upload_url, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      item.photoId,
      item.caption,
      item.originalUri,
      item.compressedUri,
      item.originalBytes,
      item.compressedBytes,
      item.sha256,
      item.status,
      item.bytesSent,
      item.retryCount,
      item.uploadUrl,
      item.lastError,
      item.createdAt,
      item.updatedAt,
    ]
  );
}

export async function updateQueueItem(
  photoId: string,
  patch: Partial<QueueItem>
): Promise<void> {
  const database = await db();
  const current = await database.getFirstAsync<Record<string, unknown>>(
    "SELECT * FROM queue WHERE photo_id = ?",
    [photoId]
  );
  if (!current) return;
  const next = { ...mapRow(current), ...patch, updatedAt: new Date().toISOString() };
  await database.runAsync(
    `UPDATE queue SET
      caption = ?, original_uri = ?, compressed_uri = ?, original_bytes = ?, compressed_bytes = ?,
      sha256 = ?, status = ?, bytes_sent = ?, retry_count = ?, upload_url = ?, last_error = ?, updated_at = ?
     WHERE photo_id = ?`,
    [
      next.caption,
      next.originalUri,
      next.compressedUri,
      next.originalBytes,
      next.compressedBytes,
      next.sha256,
      next.status,
      next.bytesSent,
      next.retryCount,
      next.uploadUrl,
      next.lastError,
      next.updatedAt,
      photoId,
    ]
  );
}

export async function getSetting(key: string): Promise<string | null> {
  const database = await db();
  const row = await database.getFirstAsync<{ value: string }>(
    "SELECT value FROM settings WHERE key = ?",
    [key]
  );
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const database = await db();
  await database.runAsync(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, value]
  );
}
