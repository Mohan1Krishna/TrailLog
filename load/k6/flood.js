import http from "k6/http";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";
import encoding from "k6/encoding";

http.setResponseCallback(http.expectedStatuses(200, 201, 204, 409, 429));

const BASE = __ENV.BASE_URL || "https://traillog-server-production.up.railway.app";
const uploadsOk = new Counter("traillog_uploads_ok");
const uploadsFail = new Counter("traillog_uploads_fail");
const busy429 = new Counter("traillog_busy_429");

export const options = {
  scenarios: {
    fake_users: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "15s", target: 80 },
        { duration: "30s", target: 200 },
        { duration: "15s", target: 200 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.5"],
  },
};

function tinyJpeg(vu, iter) {
  // 2 KiB payload is enough to exercise tus without filling the volume.
  const bytes = new Uint8Array(2048);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = vu & 0xff;
  bytes[3] = iter & 0xff;
  return bytes.buffer;
}

function b64(value) {
  return encoding.b64encode(value);
}

function uuid() {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i += 1) {
    out += hex[Math.floor(Math.random() * 16)];
  }
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-4${out.slice(13, 16)}-a${out.slice(17, 20)}-${out.slice(20)}`;
}

export default function () {
  const health = http.get(`${BASE}/health`);
  check(health, { "health 200": (res) => res.status === 200 });
  if (health.status === 429) busy429.add(1);

  const gallery = http.get(`${BASE}/`);
  check(gallery, { "gallery 200": (res) => res.status === 200 });

  if (Math.random() < 0.25) {
    const photoId = uuid();
    const body = tinyJpeg(__VU, __ITER);
    const create = http.post(`${BASE}/files`, null, {
      headers: {
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "2048",
        "Upload-Metadata": `photoId ${b64(photoId)},caption ${b64("k6")},filename ${b64(`${photoId}.jpg`)},filetype ${b64("image/jpeg")}`,
        "X-Photo-Id": photoId,
      },
    });
    if (create.status === 429) {
      busy429.add(1);
    }
    const location = create.headers.Location || create.headers.location;
    if (create.status === 201 && location) {
      const uploadUrl = location.startsWith("http") ? location : `${BASE}${location}`;
      const patch = http.patch(uploadUrl, body, {
        headers: {
          "Tus-Resumable": "1.0.0",
          "Upload-Offset": "0",
          "Content-Type": "application/offset+octet-stream",
        },
      });
      if (patch.status === 204) uploadsOk.add(1);
      else {
        uploadsFail.add(1);
        if (patch.status === 429) busy429.add(1);
      }
    } else if (create.status !== 409 && create.status !== 429) {
      uploadsFail.add(1);
    }
  }

  sleep(0.15);
}

export function handleSummary(data) {
  return {
    "docs/results/k6-summary-busy.json": JSON.stringify(data, null, 2),
    stdout: textSummary(data),
  };
}

function metricValue(data, name, field, fallback) {
  const metric = data.metrics[name];
  if (!metric || !metric.values || metric.values[field] === undefined) return fallback;
  return metric.values[field];
}

function textSummary(data) {
  const total = metricValue(data, "http_reqs", "count", 0);
  const errorRate = metricValue(data, "http_req_failed", "rate", 0);
  const failed = Math.round(total * errorRate);
  const successful = Math.max(0, total - failed);
  const requestRate = metricValue(data, "http_reqs", "rate", 0);
  const p95 = metricValue(data, "http_req_duration", "p(95)", 0);
  const uploads = metricValue(data, "traillog_uploads_ok", "count", 0);
  const busy = metricValue(data, "traillog_busy_429", "count", 0);

  return [
    "TrailLog k6 summary",
    `total requests: ${total}`,
    `successful requests: ${successful}`,
    `failed requests: ${failed}`,
    `error rate: ${(errorRate * 100).toFixed(2)}%`,
    `request rate: ${requestRate.toFixed(2)} requests/s`,
    `p95 latency: ${p95.toFixed(2)} ms`,
    `uploads completed: ${uploads}`,
    `429 busy count: ${busy}`,
    "",
  ].join("\n");
}
