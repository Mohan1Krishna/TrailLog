import {
  createReadStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { Server } from "@tus/server";
import { FileStore } from "@tus/file-store";
import { copyPhotoToDrive, driveConfigured } from "./drive.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DATA_DIR =
  process.env.TRAILLOG_DATA_DIR ||
  process.env.RAILWAY_VOLUME_MOUNT_PATH ||
  join(ROOT, "data");
const TUS_DIR = join(DATA_DIR, "tus");
const PHOTO_DIR = join(DATA_DIR, "photos");
const PUBLIC_DIR = join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const MAX_INFLIGHT_UPLOADS = Number(process.env.TRAILLOG_MAX_INFLIGHT_UPLOADS || 16);
const BUSY_RETRY_AFTER_SECONDS = 2;

mkdirSync(TUS_DIR, { recursive: true });
mkdirSync(PHOTO_DIR, { recursive: true });
mkdirSync(PUBLIC_DIR, { recursive: true });

const db = new DatabaseSync(join(DATA_DIR, "traillog.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS photos (
    photo_id TEXT PRIMARY KEY,
    sha256 TEXT,
    caption TEXT,
    path TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    drive_file_id TEXT,
    drive_error TEXT
  );
  CREATE TABLE IF NOT EXISTS inflight (
    photo_id TEXT PRIMARY KEY,
    upload_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const getPhoto = db.prepare("SELECT * FROM photos WHERE photo_id = ?");
const listPhotos = db.prepare(
  "SELECT photo_id, caption, bytes, created_at FROM photos ORDER BY created_at DESC"
);
const insertPhoto = db.prepare(`
  INSERT OR IGNORE INTO photos (photo_id, sha256, caption, path, bytes, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const getInflight = db.prepare("SELECT * FROM inflight WHERE photo_id = ?");
const upsertInflight = db.prepare(`
  INSERT INTO inflight (photo_id, upload_id, created_at)
  VALUES (?, ?, ?)
  ON CONFLICT(photo_id) DO UPDATE SET upload_id = excluded.upload_id
`);
const deleteInflight = db.prepare("DELETE FROM inflight WHERE photo_id = ?");

for (const column of ["drive_file_id TEXT", "drive_error TEXT"]) {
  try {
    db.exec(`ALTER TABLE photos ADD COLUMN ${column}`);
  } catch {
    // Column already exists on upgraded databases.
  }
}

const setDriveResult = db.prepare(
  "UPDATE photos SET drive_file_id = ?, drive_error = ? WHERE photo_id = ?"
);
const pendingDrive = db.prepare(
  "SELECT photo_id, caption, path FROM photos WHERE drive_file_id IS NULL"
);
const listK6Photos = db.prepare(
  "SELECT photo_id, path FROM photos WHERE caption = 'k6'"
);
const deletePhoto = db.prepare("DELETE FROM photos WHERE photo_id = ?");
const getSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
const setSetting = db.prepare(`
  INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

function envFlag(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  return !["0", "false", "off", "no"].includes(String(raw).trim().toLowerCase());
}

function toxiproxyToggleEnabled() {
  const stored = getSetting.get("toxiproxyToggle");
  if (stored?.value != null) {
    return stored.value === "1";
  }
  return envFlag("TRAILLOG_TOXIPROXY_TOGGLE", true);
}

function appConfig() {
  return { toxiproxyToggle: toxiproxyToggleEnabled() };
}

let inflightUploads = 0;
let busy429Count = 0;
let requestCount = 0;

function purgeK6Photos() {
  const rows = listK6Photos.all();
  for (const row of rows) {
    if (row.path && existsSync(row.path)) {
      try {
        unlinkSync(row.path);
      } catch {
        // Keep going so one missing file does not stop the gallery cleanup.
      }
    }
    deletePhoto.run(row.photo_id);
  }
  return rows.length;
}

async function copyFinishedPhoto(photoId, caption, filePath) {
  if (!driveConfigured()) {
    setDriveResult.run(null, "drive_credentials_missing", photoId);
    return;
  }
  try {
    const result = await copyPhotoToDrive({ photoId, caption, filePath });
    setDriveResult.run(result.fileId || null, null, photoId);
  } catch (err) {
    setDriveResult.run(null, String(err?.message || err), photoId);
  }
}

function decodeMeta(value) {
  if (!value) return "";
  const text = String(value);
  // @tus/server already decodes Upload-Metadata values. Keep a fallback for
  // clients or proxies that still hand us the raw base64 form.
  if (/^[0-9a-zA-Z+/=]+$/.test(text) && text.length % 4 === 0 && !text.includes("-")) {
    try {
      const decoded = Buffer.from(text, "base64").toString("utf8");
      if (decoded && /^[\x09\x0a\x0d\x20-\x7e]*$/.test(decoded)) {
        return decoded;
      }
    } catch {
      // Use the original value.
    }
  }
  return text;
}

function photoIdFromUpload(upload) {
  const photoId = decodeMeta(upload?.metadata?.photoId).trim();
  if (!/^[0-9a-fA-F-]{8,64}$/.test(photoId)) {
    return null;
  }
  return photoId;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function galleryHtml() {
  const rows = listPhotos.all();
  const tiles = rows
    .map((row) => {
      const caption = escapeHtml(row.caption || "(no caption)");
      const id = escapeHtml(row.photo_id);
      const kb = Math.round(Number(row.bytes) / 1024);
      return `<figure>
        <a href="/photos/${id}"><img src="/photos/${id}" alt="${caption}" /></a>
        <figcaption>
          <strong>${caption}</strong>
          <div>${id}</div>
          <div>${kb} KiB · ${escapeHtml(row.created_at)}</div>
        </figcaption>
      </figure>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TrailLog gallery</title>
  <style>
    :root { color-scheme: light; font-family: Georgia, serif; }
    body { margin: 0; background: #f4efe6; color: #1f1a14; }
    header { padding: 24px 20px 8px; }
    h1 { margin: 0 0 8px; font-size: 28px; }
    p { margin: 0; color: #5b5146; }
    main { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 20px; }
    figure { margin: 0; background: white; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 4px rgb(0 0 0 / 8%); }
    img { width: 100%; height: 180px; object-fit: cover; display: block; background: #ddd; }
    figcaption { padding: 10px 12px 14px; font-size: 14px; }
    figcaption div { color: #6b6258; font-size: 12px; margin-top: 4px; word-break: break-all; }
    .empty { padding: 20px; }
    a.apk { display: inline-block; margin-top: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>TrailLog gallery</h1>
    <p>${rows.length} photo${rows.length === 1 ? "" : "s"} on this server.</p>
    ${existsSync(join(PUBLIC_DIR, "traillog.apk")) ? '<p><a class="apk" href="/download/traillog.apk">Download TrailLog APK</a></p>' : ""}
  </header>
  ${rows.length ? `<main>${tiles}</main>` : '<p class="empty">No photos yet. Upload from the TrailLog app.</p>'}
</body>
</html>`;
}

const tusServer = new Server({
  path: "/files",
  datastore: new FileStore({
    directory: TUS_DIR,
    expirationPeriodInMilliseconds: 60 * 60 * 1000,
  }),
  maxSize: 20 * 1024 * 1024,
  respectForwardedHeaders: true,
  relativeLocation: true,
  async onUploadCreate(_req, upload) {
    const photoId = photoIdFromUpload(upload);
    if (!photoId) {
      throw { status_code: 400, body: "photoId metadata is required" };
    }
    const existing = getPhoto.get(photoId);
    if (existing) {
      throw {
        status_code: 409,
        body: JSON.stringify({
          error: "already_exists",
          photoId,
          url: `/photos/${photoId}`,
        }),
      };
    }
    return {};
  },
  async onUploadFinish(_req, upload) {
    const photoId = photoIdFromUpload(upload);
    if (!photoId) {
      throw { status_code: 400, body: "photoId metadata is required" };
    }
    const existing = getPhoto.get(photoId);
    if (existing) {
      return {};
    }

    const source = join(TUS_DIR, upload.id);
    if (!existsSync(source)) {
      throw { status_code: 500, body: "uploaded file missing" };
    }
    const dest = join(PHOTO_DIR, `${photoId}.jpg`);
    renameSync(source, dest);
    const bytes = statSync(dest).size;
    insertPhoto.run(
      photoId,
      decodeMeta(upload.metadata?.sha256) || null,
      decodeMeta(upload.metadata?.caption) || "",
      dest,
      bytes,
      new Date().toISOString()
    );
    deleteInflight.run(photoId);
    void copyFinishedPhoto(
      photoId,
      decodeMeta(upload.metadata?.caption) || "",
      dest
    );
    return {};
  },
});

const app = Fastify({ logger: true });
await app.register(cors, {
  origin: true,
  methods: ["GET", "POST", "HEAD", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Authorization",
    "Content-Type",
    "Location",
    "Tus-Resumable",
    "Tus-Version",
    "Tus-Extension",
    "Tus-Max-Size",
    "Upload-Concat",
    "Upload-Defer-Length",
    "Upload-Length",
    "Upload-Metadata",
    "Upload-Offset",
    "X-HTTP-Method-Override",
    "X-Requested-With",
    "X-Photo-Id",
    "X-Forwarded-Host",
    "X-Forwarded-Proto",
    "Forwarded",
  ],
  exposedHeaders: [
    "Location",
    "Retry-After",
    "Tus-Resumable",
    "Tus-Version",
    "Tus-Extension",
    "Tus-Max-Size",
    "Upload-Offset",
    "Upload-Length",
  ],
});

app.addHook("onRequest", async () => {
  requestCount += 1;
});

app.addContentTypeParser(
  "application/offset+octet-stream",
  (_request, payload, done) => done(null, payload)
);

app.get("/health", async () => ({
  ok: true,
  service: "traillog",
  photos: listPhotos.all().length,
  driveConfigured: driveConfigured(),
  inflightUploads,
  maxInflightUploads: MAX_INFLIGHT_UPLOADS,
  busy429Count,
  requests: requestCount,
  toxiproxyToggle: toxiproxyToggleEnabled(),
}));

app.get("/config", async () => appConfig());

app.patch("/config", async (req, reply) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (typeof body.toxiproxyToggle !== "boolean") {
    return reply.code(400).send({ error: "toxiproxyToggle boolean is required" });
  }
  setSetting.run("toxiproxyToggle", body.toxiproxyToggle ? "1" : "0");
  return appConfig();
});

app.get("/metrics", async () => ({
  requests: requestCount,
  inflightUploads,
  maxInflightUploads: MAX_INFLIGHT_UPLOADS,
  busy429Count,
  photos: listPhotos.all().length,
}));

app.get("/api/photos", async () => ({ photos: listPhotos.all() }));

app.get("/", async (_req, reply) => {
  reply.type("text/html; charset=utf-8").send(galleryHtml());
});

app.get("/photos/:photoId", async (req, reply) => {
  const photoId = String(req.params.photoId || "");
  const row = getPhoto.get(photoId);
  if (!row || !existsSync(row.path)) {
    return reply.code(404).send({ error: "not_found" });
  }
  reply.type("image/jpeg");
  return reply.send(createReadStream(row.path));
});

app.get("/download/traillog.apk", async (_req, reply) => {
  const apk = join(PUBLIC_DIR, "traillog.apk");
  if (!existsSync(apk)) {
    return reply.code(404).send({ error: "apk_not_built" });
  }
  reply.header("content-type", "application/vnd.android.package-archive");
  reply.header("content-disposition", 'attachment; filename="traillog.apk"');
  return reply.send(createReadStream(apk));
});

async function tusHandler(req, reply) {
  if (inflightUploads >= MAX_INFLIGHT_UPLOADS) {
    busy429Count += 1;
    return reply
      .code(429)
      .header("Retry-After", String(BUSY_RETRY_AFTER_SECONDS))
      .send({
        error: "busy",
        message: "Server is busy. Try again later.",
      });
  }

  inflightUploads += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inflightUploads = Math.max(0, inflightUploads - 1);
  };
  reply.raw.on("close", release);
  reply.raw.on("finish", release);

  const photoHeader = req.headers["x-photo-id"];
  reply.hijack();
  try {
    await tusServer.handle(req.raw, reply.raw);
    if (typeof photoHeader === "string" && photoHeader) {
      const location = reply.raw.getHeader("location");
      if (typeof location === "string") {
        const uploadId = location.split("/").pop();
        if (uploadId) {
          upsertInflight.run(photoHeader, uploadId, new Date().toISOString());
        }
      }
    }
  } finally {
    release();
  }
}

app.all("/files", tusHandler);
app.all("/files/*", tusHandler);

setInterval(() => {
  tusServer.cleanUpExpiredUploads().catch((err) => app.log.error(err));
}, 10 * 60 * 1000).unref();

const purged = purgeK6Photos();
if (purged > 0) {
  app.log.info(`Removed ${purged} k6 load-test photos from the gallery`);
}
setInterval(() => {
  const removed = purgeK6Photos();
  if (removed > 0) {
    app.log.info(`Removed ${removed} k6 load-test photos from the gallery`);
  }
}, 60 * 1000).unref();

await app.listen({ port: PORT, host: HOST });
app.log.info(`TrailLog server listening on http://${HOST}:${PORT}`);

if (driveConfigured()) {
  for (const row of pendingDrive.all()) {
    void copyFinishedPhoto(row.photo_id, row.caption || "", row.path);
  }
}
