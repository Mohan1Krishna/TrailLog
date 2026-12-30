import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_UPLOAD_URL =
  "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink";
const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

let cachedToken = { value: "", expiresAt: 0 };
let cachedFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID || "";

function oauthConfigured() {
  return Boolean(
    process.env.GOOGLE_DRIVE_CLIENT_ID &&
      process.env.GOOGLE_DRIVE_CLIENT_SECRET &&
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN
  );
}

function serviceAccountConfigured() {
  return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
}

export function driveConfigured() {
  return oauthConfigured() || serviceAccountConfigured();
}

function parseServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  return JSON.parse(raw);
}

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function tokenFromRefreshToken() {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_DRIVE_CLIENT_ID,
    client_secret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
    grant_type: "refresh_token",
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await response.json();
  if (!response.ok || !json.access_token) {
    throw new Error(`Drive token refresh failed (${response.status})`);
  }
  return json;
}

async function tokenFromServiceAccount() {
  const account = parseServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: DRIVE_SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = signer
    .sign(account.private_key)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const assertion = `${header}.${claim}.${signature}`;
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await response.json();
  if (!response.ok || !json.access_token) {
    throw new Error(`Drive service-account token failed (${response.status})`);
  }
  return json;
}

async function getAccessToken() {
  if (cachedToken.value && Date.now() < cachedToken.expiresAt) {
    return cachedToken.value;
  }
  const json = oauthConfigured()
    ? await tokenFromRefreshToken()
    : await tokenFromServiceAccount();
  cachedToken = {
    value: json.access_token,
    expiresAt: Date.now() + Math.max(30, Number(json.expires_in || 3600) - 60) * 1000,
  };
  return cachedToken.value;
}

async function driveFetch(url, options = {}) {
  const token = await getAccessToken();
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  return response;
}

async function ensureFolderId() {
  if (cachedFolderId) return cachedFolderId;
  const query = encodeURIComponent(
    "mimeType='application/vnd.google-apps.folder' and name='TrailLog' and trashed=false"
  );
  const listed = await driveFetch(
    `${DRIVE_FILES_URL}?q=${query}&fields=files(id,name)&spaces=drive`
  );
  const listedJson = await listed.json();
  if (listed.ok && listedJson.files?.[0]?.id) {
    cachedFolderId = listedJson.files[0].id;
    return cachedFolderId;
  }
  const created = await driveFetch(`${DRIVE_FILES_URL}?fields=id`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "TrailLog",
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  const createdJson = await created.json();
  if (!created.ok || !createdJson.id) {
    throw new Error(`Drive folder create failed (${created.status})`);
  }
  cachedFolderId = createdJson.id;
  return cachedFolderId;
}

export async function copyPhotoToDrive({ photoId, caption, filePath }) {
  if (!driveConfigured()) {
    return { skipped: true, reason: "drive_credentials_missing" };
  }
  const folderId = await ensureFolderId();
  const bytes = readFileSync(filePath);
  const boundary = `traillog_${photoId.replaceAll("-", "")}`;
  const metadata = {
    name: `${photoId}.jpg`,
    mimeType: "image/jpeg",
    parents: [folderId],
    description: caption || "",
  };
  const preamble =
    `--${boundary}\r\n` +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    "Content-Type: image/jpeg\r\n\r\n";
  const closing = `\r\n--${boundary}--`;
  const body = Buffer.concat([
    Buffer.from(preamble, "utf8"),
    bytes,
    Buffer.from(closing, "utf8"),
  ]);
  const response = await driveFetch(DRIVE_UPLOAD_URL, {
    method: "POST",
    headers: {
      "content-type": `multipart/related; boundary=${boundary}`,
      "content-length": String(body.length),
    },
    body,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.id) {
    const reason = json?.error?.errors?.[0]?.reason || json?.error?.message || response.status;
    throw new Error(`Drive upload failed: ${reason}`);
  }
  return { skipped: false, fileId: json.id, link: json.webViewLink || "" };
}
