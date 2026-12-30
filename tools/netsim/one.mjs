import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { request } from "node:https";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "../..");
const HOST = "traillog-server-production.up.railway.app";
const DIRECT = `https://${HOST}`;
const PHOTO = join(ROOT, "apps/server/data/photos/faeed263-fc19-451e-b48a-bad07c805a2d.jpg");
const CHUNK = 16 * 1024;

const profile = process.argv[2];
const base = process.argv[3];
const cut = process.argv.includes("--cut");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function encodeMeta(value) {
  return Buffer.from(value, "utf8").toString("base64");
}

function httpsRequest({ host, port, path, method, headers, body, timeoutMs = 12000, cutAfterBytes = 0 }) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method,
        headers,
        servername: HOST,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body && cutAfterBytes > 0) {
      req.write(body.subarray(0, cutAfterBytes));
      setTimeout(() => req.destroy(new Error("mid-upload-cut")), 50);
      return;
    }
    if (body) req.write(body);
    req.end();
  });
}

async function call(target, path, method, headers, body, cutAfterBytes = 0) {
  const url = new URL(path, target);
  const viaProxy = url.hostname === "127.0.0.1";
  return httpsRequest({
    host: viaProxy ? "127.0.0.1" : HOST,
    port: viaProxy ? Number(url.port || 18443) : 443,
    path: url.pathname + url.search,
    method,
    headers: { Host: HOST, ...headers },
    body,
    cutAfterBytes,
  });
}

async function listPhotos() {
  const res = await call(DIRECT, "/api/photos", "GET", {});
  if (res.status !== 200) throw new Error(`list photos ${res.status}`);
  return JSON.parse(res.body.toString("utf8")).photos;
}

async function uploadPhoto(bytes, photoId, cutAfterBytes) {
  const started = Date.now();
  let retries = 0;
  let offset = 0;
  let uploadPath = null;
  let didCut = false;

  let createRes = null;
  for (let i = 0; i < 8; i += 1) {
    try {
      createRes = await call(base, "/files", "POST", {
        "Tus-Resumable": "1.0.0",
        "Upload-Length": String(bytes.length),
        "Upload-Metadata": [
          `photoId ${encodeMeta(photoId)}`,
          `caption ${encodeMeta(`netsim ${profile}`)}`,
          `filename ${encodeMeta(`${photoId}.jpg`)}`,
          `filetype ${encodeMeta("image/jpeg")}`,
        ].join(","),
        "X-Photo-Id": photoId,
      });
      if (createRes.status === 201 || createRes.status === 409) break;
      if (createRes.status === 429) {
        retries += 1;
        const retryAfter = Number(createRes.headers["retry-after"] || 2);
        await sleep(Math.max(1, retryAfter) * 1000);
      }
    } catch {
      retries += 1;
      await sleep(600);
    }
  }
  if (!createRes || (createRes.status !== 201 && createRes.status !== 409)) {
    throw new Error(`create failed ${createRes ? createRes.status : "timeout"}`);
  }
  if (createRes.status === 409) {
    return { ms: Date.now() - started, retries, cut: false };
  }
  const location = createRes.headers.location;
  uploadPath = location.startsWith("http") ? new URL(location).pathname : location;

  const head = async () => {
    const res = await call(base, uploadPath, "HEAD", { "Tus-Resumable": "1.0.0" });
    if (res.status !== 200 && res.status !== 204) throw new Error(`head ${res.status}`);
    offset = Number(res.headers["upload-offset"] || 0);
  };

  while (offset < bytes.length) {
    const end = Math.min(bytes.length, offset + CHUNK);
    const slice = bytes.subarray(offset, end);
    const shouldCut = cutAfterBytes > 0 && !didCut && offset + slice.length >= cutAfterBytes;
    try {
      if (shouldCut) {
        didCut = true;
        await call(
          base,
          uploadPath,
          "PATCH",
          {
            "Tus-Resumable": "1.0.0",
            "Upload-Offset": String(offset),
            "Content-Type": "application/offset+octet-stream",
            "Content-Length": String(slice.length),
          },
          slice,
          Math.max(1, Math.floor(slice.length / 2))
        );
        throw new Error("mid-upload-cut");
      }
      const res = await call(
        base,
        uploadPath,
        "PATCH",
        {
          "Tus-Resumable": "1.0.0",
          "Upload-Offset": String(offset),
          "Content-Type": "application/offset+octet-stream",
          "Content-Length": String(slice.length),
        },
        slice
      );
      if (res.status === 429) {
        const retryAfter = Number(res.headers["retry-after"] || 2);
        await sleep(Math.max(1, retryAfter) * 1000);
        throw new Error("busy");
      }
      if (res.status !== 204) throw new Error(`patch ${res.status}`);
      offset = Number(res.headers["upload-offset"] || offset + slice.length);
    } catch (error) {
      retries += 1;
      await sleep(700);
      let resumed = false;
      for (let i = 0; i < 4 && !resumed; i += 1) {
        try {
          await head();
          resumed = true;
        } catch {
          await sleep(800);
        }
      }
      if (!resumed || retries > 20) throw error;
    }
  }

  return { ms: Date.now() - started, retries, cut: didCut };
}

const bytes = readFileSync(PHOTO);
const photoId = randomUUID();
const result = await uploadPhoto(bytes, photoId, cut ? Math.floor(bytes.length / 2) : 0);
const photos = await listPhotos();
const matches = photos.filter((photo) => photo.photo_id === photoId);
const duplicate = await call(base, "/files", "POST", {
  "Tus-Resumable": "1.0.0",
  "Upload-Length": String(bytes.length),
  "Upload-Metadata": `photoId ${encodeMeta(photoId)}`,
  "X-Photo-Id": photoId,
});
const after = await listPhotos();
const matchesAfter = after.filter((photo) => photo.photo_id === photoId);

const row = {
  profile,
  photoId,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  originalBytes: bytes.length,
  uploadedBytes: bytes.length,
  uploadMs: result.ms,
  retries: result.retries,
  arrivedOnce: matches.length === 1 && matchesAfter.length === 1,
  duplicateCreateStatus: duplicate.status,
  cut: result.cut,
  measuredAt: new Date().toISOString(),
};

mkdirSync(join(ROOT, "docs/results"), { recursive: true });
writeFileSync(join(ROOT, `docs/results/netsim-${profile}.json`), JSON.stringify(row, null, 2));
console.log(JSON.stringify(row));
