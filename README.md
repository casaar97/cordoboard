# Cordoboard

Paneles con datos abiertos de Córdoba. V1: autobuses de AUCORSA en tiempo real sobre mapa OpenStreetMap.

## How it works

- Landing (`public/index.html`) and dashboard (`public/autobuses.html`).
- The browser polls `/api/vehicleposition` and `/api/alert` every 12 s and 60 s.
- Vercel serverless functions (`api/vehicleposition.js`, `api/alert.js`) proxy the AUCORSA GTFS Realtime JSON endpoints, because upstream sends no CORS headers. Edge cache: 10 s for vehicles, 30 s for alerts. No database, no API key.
- Hosting: Vercel only (https://cordoboard.vercel.app, `vercel deploy --prod`). The earlier Cloudflare Workers/Pages and GitHub Pages deployments were removed on 2026-12-13: `*.workers.dev` and `*.pages.dev` time out from Spanish networks.
- Route traces, stops and line pages come from the official AUCORSA GTFS static feed, imported into `public/data.json`; a weekly GitHub Actions workflow (`.github/workflows/gtfs-refresh.yml`) re-imports the current feed and regenerates the line pages, committing only when the feed version changes. That scheduled refresh is the only baked dataset in the repo; everything else is fetched live at run time. There is no hand-maintained fallback copy.
- Direction (ida/vuelta) is inferred per bus by closeness to each direction trace. There is no bearing field in the feed.

## Sources

- Vehicle positions, alerts: `https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug` and `/api/alert/debug` (GTFS Realtime JSON, 52 buses seen at first check, 2026-12-13).
- Route geometry, colours and names: OpenStreetMap relations for the AUCORSA urban lines.
- Traffic: DGT DATEX II v3.7 incidents feed via `nap.dgt.es` (no key), proxied by `api/traffic.js` and filtered to the province of Cordoba. The same proxy also fetches, automatically on every cache miss, the DGT fixed speed-camera inventory and the Cordoba council city traffic-camera GeoJSON. Nothing is baked into the repo. Edge/module cache: 2 min.

## Run

```bash
vercel deploy --prod   # Vercel: static output from public/ plus api/ functions
npm run dev            # vercel dev, local development
```

## Refresh the GTFS static data

```bash
python3 scripts/refresh-gtfs.py   # weekly in GitHub Actions; see .github/workflows/gtfs-refresh.yml
```
