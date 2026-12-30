# TrailLog process document

TrailLog lets a traveler photograph with no coverage, compress the photo on the phone, and deliver it once to a candidate-owned server after the link returns. The same path has to survive a mid-upload cut and a busy server.

Live gallery: https://traillog-server-production.up.railway.app  
Health: https://traillog-server-production.up.railway.app/health  
Config: https://traillog-server-production.up.railway.app/config  
APK: https://github.com/Mohan1Krishna/TrailLog/releases/download/phone-checkpoint-resume/traillog.apk

## Architecture

```mermaid
flowchart LR
  subgraph phone [Android APK]
    Cam[Camera or picker]
    Cmp[JPEG compress]
    Q[(SQLite queue and files)]
    TusC[tus client]
    UI[Queue and network panel]
    Cfg[GET /config]
    Cam --> Cmp --> Q --> TusC
    Q --> UI
    Cfg --> UI
  end

  subgraph path [Network path]
    Direct[Railway HTTPS]
    Tox["Toxiproxy 10.0.2.2:18444"]
  end

  subgraph server [Candidate server on Railway]
    Flag[toxiproxyToggle]
    Cap[16 in-flight tus uploads]
    TusS[tus server]
    Idem[(photoId index)]
    Disk[(photos on the volume)]
    Gal[Gallery]
    Drive[Google Drive copy]
    Cap --> TusS --> Idem
    TusS --> Disk --> Gal
    Disk --> Drive
  end

  K6[k6 fake traffic]
  Cfg --> Flag
  TusC --> Direct --> Cap
  TusC --> Tox --> Cap
  K6 --> Direct
```

The mobile app is split into `src/screens`, `src/queue`, `src/upload`, `src/network`, `src/toxiproxy`, and `src/storage`. `App.tsx` renders `HomeScreen`. The screens own capture, the queue list, the network panel, and the speed prompt. The queue writes SQLite rows and drains them. Upload compresses the JPEG and sends tus chunks. Network reads the baked Railway URL, health, connectivity, and remote config. Toxiproxy owns the emulator route and the bandwidth toxic. Storage keeps queue rows and photo files.

The phone writes the original and compressed JPEGs into app storage and a SQLite row keyed by `photoId`. The uploader sends tus `POST /files` and `PATCH` chunks to the Railway server. The server accepts the file, stores it once, shows it in the gallery, and then copies the JPEG to Google Drive. Drive is a copy after the candidate server has the file. Load tests hit the candidate server.

## Toxiproxy flag and speed prompt

The app reads `GET /config` from Railway at startup and every 5 seconds. The response is `{ "toxiproxyToggle": true }` or `false`. Config is always fetched from Railway, including while uploads are on the Toxiproxy route.

When `toxiproxyToggle` is off, uploads go to Railway and the Toxiproxy toggle is hidden. When the flag is on, the network panel shows **Use Toxiproxy**. Turning that toggle on opens a prompt for a speed in KB/s. The app applies that bandwidth toxic through the Toxiproxy API at `http://10.0.2.2:8474`, then sends uploads to `10.0.2.2:18444`. That is the emulator route to Toxiproxy on the Mac at `127.0.0.1:18444` and `127.0.0.1:8474`. TLS still uses `traillog-server-production.up.railway.app`.

The flag is stored in the server SQLite settings table on the Railway volume, so it can change without a new APK or a code deploy:

```bash
curl -X PATCH https://traillog-server-production.up.railway.app/config \
  -H 'Content-Type: application/json' \
  -d '{"toxiproxyToggle":false}'
```

The default is on until a value is stored. `TRAILLOG_TOXIPROXY_TOGGLE=false` sets the default only when no stored value exists. If the config request fails, the app keeps uploads on Railway and hides the toggle.

## Technology choices

| Choice | Why | Rejected alternative |
| --- | --- | --- |
| Expo React Native APK | One TypeScript app, camera, picker, SQLite, and a release APK | Native Android would take longer for the same queue and tus client |
| tus resumable HTTP | `HEAD` returns the stored offset, so a cut upload continues | A single POST would restart the whole file after a drop |
| `photoId` idempotency | A second create for the same id returns 409, and the gallery keeps one row | Filename matching can collide across travelers |
| SQLite queue | The queue survives airplane mode and an app restart | An in-memory list disappears when the process dies |
| Fastify + `@tus/server` | The candidate server stays in the upload path and serves the gallery | Uploading straight to Drive would take the candidate server out of the load test |
| Railway volume | The gallery stays online for the demo | A laptop tunnel URL changed whenever the tunnel restarted |
| Server config flag | The Toxiproxy toggle can be switched without rebuilding the APK | Baking the toggle into the APK would need a new build to hide it |
| Toxiproxy | Repeatable low bandwidth, latency, and packet loss in front of Railway | Emulator throttling alone is harder to script and record |
| k6 | One script floods health, gallery, and tus uploads and prints RPS, p95, and errors | hey/wrk do not speak tus |

Google Drive copy uses OAuth secrets on the host. `/health` reports `driveConfigured: true`. The phone still uploads to the TrailLog server first.

## Compression

The app copies the picked photo, then writes a JPEG whose longest edge is at most 1600 px at quality 0.7. The capture panel shows original size and compressed size. Network tests used a 166113-byte JPEG as the upload payload. The server accepts files up to 20 MiB.

## Heartbeats, retries, and resume

While the queue has work, the app checks NetInfo and `GET /health` every 5 seconds. The same interval refreshes `GET /config`. If the phone is offline or health fails, the worker stops and the items stay queued.

Each upload is one tus session. The upload URL is stored in SQLite. Chunks are 64 KiB.

If a PATCH is closed mid-chunk, the queue item is not left at the last client percent. The app HEADs the stored upload URL, reads the server `Upload-Offset`, sets progress from that offset, and continues the same upload from there. The same HEAD-and-resume path runs after a cut, a restart, or a 60 second stall with no progress. The stall abort does not delete the server upload.

Retries use exponential backoff with jitter, capped at 30 seconds. If the server sends `Retry-After`, the app waits that long, up to 30 seconds. After 12 failed attempts the item is marked failed and can be tapped to retry. A 409 for an existing `photoId` is treated as success, so a replay does not create a second gallery file.

The network panel shows connection status, current upload speed, bytes sent, and retry count. The Toxiproxy route line and toggle appear only when the server flag is on.

## High traffic and a busy server

The first k6 run against Railway, before the busy limit, stayed up and returned no 429. That run is in `docs/results/k6-summary.json`: 200 VUs, about 70 s, 204.5 requests/s, p95 1650 ms, error rate 0, 1451 tus uploads, 0 HTTP 429s. Five 166113-byte photos uploaded during that flood each arrived once.

The server now admits at most 16 tus requests at a time. The next upload request gets HTTP 429, `Retry-After: 2`, and:

```json
{"error":"busy","message":"Server is busy. Try again later."}
```

`/health`, `/config`, and the gallery stay up, so the process can still be checked while uploads are shed. The app treats 429 as retryable, shows “Server is busy. Try again later.”, increments the retry count, and waits. Retrying immediately would add load.

k6 counts those 429 responses in `429 busy count` and treats them as expected. After the limit was deployed, `k6 run load/k6/flood.js` wrote `docs/results/k6-summary-busy.json`:

| Figure | Busy-server run |
| --- | ---: |
| Duration | 75.0 s |
| Total requests | 17801 |
| Request rate | 237.3 requests/s |
| Average latency | 435 ms |
| Median latency | 351 ms |
| p95 latency | 870 ms |
| Max latency | 4623 ms |
| Error rate | 0.00% |
| tus uploads completed | 952 |
| 429 busy count | 816 |

During a busy flood of the same script, five 166113-byte photos were uploaded from this machine. Each arrived once, and a second create returned 409. One of those five hit the busy limit, retried 6 times, and finished in 32150 ms. The others finished in 3301 ms to 12831 ms. Details are in `docs/results/k6-busy-photo-arrival.json`.

k6 uploads use caption `k6`. The server deletes those gallery rows and files on startup and once a minute. After the busy runs, the live gallery had 0 photos with caption `k6`.

The repo does not contain a separate k6 summary from the Mac rerun. The figures above are the measurements saved in `docs/results/`.

## Network results

Toxiproxy sat in front of Railway. Each profile uploaded the same 166113-byte JPEG. Each file arrived once. A second create returned 409. Source: `docs/results/netsim.json`.

| Profile | Upload time | Retries | Arrived once |
| --- | ---: | ---: | --- |
| normal | 3299 ms | 0 | yes |
| low bandwidth, 12 KB/s | 18716 ms | 0 | yes |
| high latency, 400 ms ± 50 ms | 13581 ms | 0 | yes |
| packet loss, 10% upstream | 27847 ms | 1 | yes |
| mid-upload cut | 4216 ms | 1 | yes |

20% packet loss stalled TLS. 10% upstream loss completed with one retry.

## Limitations and more time

- The busy limit is a process-wide count of in-flight tus requests. It is not a per-user quota.
- k6 does not retry a 429, so completed k6 uploads fall when the server sheds load. The phone app does retry.
- The gallery purge removes caption `k6` only. Other test captions stay until they are deleted by hand.
- Drive copy is best-effort after the server has stored the file. A Drive error is recorded on the photo row and does not remove the gallery file.
- `PATCH /config` is unauthenticated, which is enough for this demo and would need a secret in a public deployment.
- This cloud VM has no `/dev/kvm`, so the emulator check was done on the Mac.
- More time would add a metrics page for the live demo, a per-IP rate limit, and a Drive cleanup for the deleted k6 files.

## AI use

AI tools were used to scaffold the Expo app and Fastify server, write the Toxiproxy and k6 scripts, rebuild the APK, and draft this document. One correction: the first k6 printer treated the `http_req_failed` pass count as successful requests. In k6, that pass count is the number of failed requests. The summary was changed to plain labels: total requests, successful requests, failed requests, error rate, request rate, p95 latency, uploads completed, and 429 busy count. A later UI correction replaced a permanent speed panel with a prompt that asks for the Toxiproxy speed when the toggle is turned on. The mobile app was then split into screen, queue, upload, network, Toxiproxy, and storage modules, and the Toxiproxy toggle was moved behind the server config flag.

## Recording

The demo recording is still to be made, up to 5 minutes:

1. Take five photos with internet off. They wait in the queue.
2. Start `k6 run load/k6/flood.js`.
3. Turn internet back on at low bandwidth while k6 continues. Confirm `GET /config` has `toxiproxyToggle` on, then on the emulator use **Use Toxiproxy** and enter a low KB/s value.
4. Cut the connection halfway through an upload, then restore it.
5. Show the app recovering, each photo once in the gallery, and no duplicates.
6. Show the k6 figures: request rate, p95 latency, error rate, and 429 busy count. `GET /metrics` shows the live 429 count.
