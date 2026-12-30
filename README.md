# TrailLog

TrailLog lets a traveler photograph with no coverage, compress on device, queue locally, and upload each photo once to a candidate-owned server.

This checkpoint includes:

- Fastify + tus upload server with a public gallery
- Expo React Native app: take or pick a photo, caption, on-device JPEG compression, SQLite queue, tus upload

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
- tus uploads: `POST/HEAD/PATCH /files`
- Photo bytes: `GET /photos/:photoId`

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

The app uploads to `https://traillog-server-production.up.railway.app`. That URL is baked into the release build.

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

## Phone check

1. Install the APK (allow unknown sources).
2. Take or pick a photo and add a caption.
3. Watch original vs compressed size, then queue status go queued → uploading → done.
4. Open `https://traillog-server-production.up.railway.app` and confirm the photo is in the gallery.
5. Use Force offline, then turn it off. Use Low bandwidth during an upload. Tap Cut upload while a photo is uploading and confirm it resumes without a second gallery tile.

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

The summary is written to `docs/results/k6-summary.json`.
