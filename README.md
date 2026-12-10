# MyBikeBuddy 🚴

A privacy-first cycling companion built with vanilla HTML, CSS and JavaScript. Designed for GitHub Pages and installable as a Progressive Web App.

## Features

1. **Live GPS speedometer** — uses the browser Geolocation API.
2. **GPS trust and speed validation** — median smoothing, movement-derived fallback when device speed is zero/null, GPS jump checks, and stale-reading detection.
3. **Ride distance and timer** — estimates distance from accepted GPS positions and tracks elapsed time.
4. **Average and maximum speed** — live ride statistics.
5. **Local ride history** — stores completed rides in IndexedDB; individual rides can be deleted.
6. **Installable PWA** — manifest, service worker and offline app shell.
7. **Ride coach** — analyses saved ride statistics locally, including totals, longest ride, highest speed and trends.
8. **Hands-free voice assistant** — announces ride stats and reads coach insights aloud.
9. **Coach Kokoro** — optional Kokoro-82M / fastkokoro speech endpoint, with built-in device speech fallback. Kokoro endpoint speech requires internet access.

## Regional settings

- Country can use the device language region or a simulator override.
- Speed defaults can be automatic by region, with manual km/h or mph selection.
- Ride data remains stored in canonical metric units and is converted for display.
- The North Korea easter egg is a country simulator label; it does not change device location or guarantee connectivity.

## Run locally

Use a local web server (GPS requires a secure context):

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`. For GPS on a deployed site, use HTTPS.

## Deploy with GitHub Pages

1. Open **Settings → Pages** in this repository.
2. Set the source to **Deploy from a branch**.
3. Select `main` and `/(root)`, then save.
4. Open the published HTTPS URL.

## Privacy

- Location is requested only after the rider presses **Start ride**.
- GPS coordinates are processed in the browser and are not stored.
- Completed ride summaries are saved locally in IndexedDB.
- The ride coach analyses those local summaries; it does not upload ride data.
- Voice announcements use browser speech by default. If Kokoro is configured, only the short text prompt is sent to that endpoint; GPS coordinates and ride history are never sent.
- Clearing this site's browser storage will remove locally saved ride history.

## GPS notes

Browser GPS requires HTTPS (or localhost) and user permission. Speed and distance are estimates and depend on device reception, browser support and GPS accuracy. Keep the phone secured, obey local road rules, and never watch the screen while moving.

## Voice setup

1. Open **Voice assistant → Kokoro voice settings**.
2. Enter your HTTPS OpenAI-compatible Kokoro / fastkokoro `/v1/audio/speech` endpoint and choose a voice such as `af_heart`.
3. Save settings and tap **Test voice**. Leave the endpoint blank to use your browser/device voice.
4. Do not put provider API keys in this static website. Use a protected server-side proxy and configure CORS for your MyBikeBuddy site.

Kokoro requires an internet connection. The browser voice fallback may work offline depending on the device. Voice prompts are short and must never replace attention to traffic or surroundings.

## Current scope

The ride coach currently uses transparent, on-device statistical analysis rather than a remote AI service. This keeps the first release free of API keys and private-data uploads. A separately secured backend can be connected later if remote AI features are added.
