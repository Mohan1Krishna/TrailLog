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

The server listens on `0.0.0.0:3000`.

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

```bash
cd apps/mobile
npm install
EXPO_PUBLIC_API_URL=https://YOUR-TUNNEL.trycloudflare.com npx expo start
```

For a release APK:

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL=https://YOUR-TUNNEL.trycloudflare.com npx expo prebuild --platform android
cd android
./gradlew assembleRelease
```

The APK is `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`. If the tunnel URL changes, paste the new URL into the in-app server field.

## Phone check

1. Install the APK (allow unknown sources).
2. Confirm the server URL, take or pick a photo, add a caption.
3. Watch original vs compressed size, then queue status go queued → uploading → done.
4. Open the tunnel URL in a browser and confirm the photo is in the gallery.
