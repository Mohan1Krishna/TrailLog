# TrailLog

TrailLog lets a traveler photograph with no coverage, compress on device, queue locally, and upload each photo once to a candidate-owned server.

This checkpoint includes:

- Fastify + tus upload server with a public gallery
- Expo React Native app: take or pick a photo, caption, on-device JPEG compression, SQLite queue, tus upload
- Mobile modules: `src/screens`, `src/queue`, `src/upload`, `src/network`, `src/toxiproxy`, and `src/storage`

## Server

```bash
cd apps/server
npm install
npm start
```

The server listens on `0.0.0.0:$PORT` (default `3000`). Node 22 or newer is required because the server uses `node:sqlite`.

On Railway, mount a volume at `/data` and set `TRAILLOG_DATA_DIR=/data`. After a photo is stored on this server, TrailLog copies the JPEG to Google Drive. The phone still uploads to this server first.

Drive copy for a personal Gmail Drive needs these secrets on the host (do not paste values into chat):

- `GOOGLE_DRIVE_CLIENT_ID`
- `GOOGLE_DRIVE_CLIENT_SECRET`
- `GOOGLE_DRIVE_REFRESH_TOKEN`

Optional: `GOOGLE_DRIVE_FOLDER_ID`. If it is unset, the server creates or reuses a Drive folder named `TrailLog`.

- Gallery: `GET /`
- Health: `GET /health`
- Metrics: `GET /metrics`
- App config: `GET /config`
- tus uploads: `POST/HEAD/PATCH /files`
- Photo bytes: `GET /photos/:photoId`

`GET /config` returns `{ "toxiproxyToggle": true }` or `false`. The app reads that at startup and every 5 seconds. When the flag is off, uploads go to Railway and the Toxiproxy toggle is hidden. When it is on, the toggle and speed prompt appear. Change the flag without rebuilding the APK or redeploying:

```bash
curl -X PATCH https://traillog-server-production.up.railway.app/config \
  -H 'Content-Type: application/json' \
  -d '{"toxiproxyToggle":false}'
```

The default is on until that value is stored. `TRAILLOG_TOXIPROXY_TOGGLE=false` sets the default only when no stored value exists.

When more than 16 tus uploads are already in flight, the server returns HTTP 429 with `Retry-After: 2` and `{"error":"busy","message":"Server is busy. Try again later."}`. The app waits and retries. `/health` and the gallery stay up so the load test can still show that the process is alive. Photos whose caption is `k6` are removed from the gallery on startup and once a minute.

Expose it to a phone with a public tunnel. Cloudflare quick tunnels are preferred when they work:

```bash
cloudflared tunnel --url http://127.0.0.1:3000 --protocol http2
```

If the quick tunnel URL is not reachable, use localhost.run or Serveo:

```bash
ssh -R 80:127.0.0.1:3000 nokey@localhost.run
ssh -R 80:127.0.0.1:3000 serveo.net
```

## App

The app uploads to `https://traillog-server-production.up.railway.app` by default.

The app reads `GET /config` from Railway. When `toxiproxyToggle` is off, uploads stay on Railway and the Toxiproxy toggle is hidden. When the flag is on, **Use Toxiproxy** appears. On the Android emulator, that toggle sends uploads to `10.0.2.2:18444`. That is the emulator route to Toxiproxy listening on the Mac at `127.0.0.1:18444`. TLS still uses the Railway host name, because Toxiproxy forwards raw TCP to `traillog-server-production.up.railway.app:443`.

When **Use Toxiproxy** is turned on, the app asks for a speed in KB/s and applies that bandwidth toxic through the Toxiproxy API at `http://10.0.2.2:8474`. That is the emulator route to the Toxiproxy API on the Mac at `127.0.0.1:8474`. The toxic is set on the proxy that listens on port `18444`.

```bash
toxiproxy-server
toxiproxy-cli create --listen 127.0.0.1:18444 --upstream traillog-server-production.up.railway.app:443 railway
```

```bash
cd apps/mobile
npm install
npx expo start
```

For a release APK:

```bash
cd apps/mobile
npx expo prebuild --platform android
cd android
./gradlew assembleRelease
```

The APK is `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`.

Published APK: https://github.com/Mohan1Krishna/TrailLog/releases/download/phone-checkpoint-resume/traillog.apk

If a PATCH is closed mid-chunk, the app HEADs the stored tus URL, sets progress to the server `Upload-Offset`, and resumes with backoff. A 60 second stall with no progress also aborts the PATCH and resumes the same way.

## Phone check

1. Install the APK (allow unknown sources).
2. Take or pick a photo and add a caption.
3. Watch original vs compressed size, then queue status go queued → uploading → done.
4. Open `https://traillog-server-production.up.railway.app` and confirm the photo is in the gallery.
5. Watch the network panel for connection status, upload speed, bytes sent, and retry count.
6. If the server is busy, the queue shows `Server is busy. Try again later.` and retries after `Retry-After`.

## Network simulation

Toxiproxy sits in front of the Railway server and applies low bandwidth, high latency, packet loss, and a mid-upload cut:

```bash
bash tools/netsim/run.sh
```

Results are written to `docs/results/netsim.json`.

## Fake traffic

k6 floods the Railway server with health checks, gallery reads, and small tus uploads:

```bash
k6 run load/k6/flood.js
```

The latest busy-server summary is written to `docs/results/k6-summary-busy.json`. The earlier run, before the 429 limit, is in `docs/results/k6-summary.json`. A 429 from the busy server is counted in `429 busy count` and is treated as an expected response.

The process document is `docs/process.md`.
