# Cordoboard

Paneles con datos abiertos de Córdoba. V1: autobuses de AUCORSA en tiempo real sobre mapa OpenStreetMap.

## How it works

- Landing (`public/index.html`) and dashboard (`public/autobuses.html`).
- The browser polls `/api/vehicleposition` and `/api/alert` every 12 s and 60 s.
- Vercel serverless functions (`api/vehicleposition.js`, `api/alert.js`) proxy the AUCORSA GTFS Realtime JSON endpoints, because upstream sends no CORS headers. Edge cache: 10 s for vehicles, 30 s for alerts. No database, no API key.
- Hosting: Vercel only (https://cordoboard.vercel.app, `vercel deploy --prod`). The earlier Cloudflare Workers/Pages and GitHub Pages deployments were removed on 2026-12-13: `*.workers.dev` and `*.pages.dev` time out from Spanish networks.
- Route traces come from OpenStreetMap route relations, baked into `public/routes.json` by `scripts/fetch-osm-routes.py`. The official GTFS static feed needs NAP/AUCORSA credentials, so OSM is the v1 source for the drawn lines.
- Direction (ida/vuelta) is inferred per bus by closeness to each direction trace. There is no bearing field in the feed.

## Sources

- Vehicle positions, alerts: `https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug` and `/api/alert/debug` (GTFS Realtime JSON, 52 buses seen at first check, 2026-12-13).
- Route geometry, colours and names: OpenStreetMap relations for the AUCORSA urban lines.
- Traffic incidents: DGT DATEX II v3.7 feed via `nap.dgt.es` (no key), proxied by `api/traffic.js` and filtered to the province of Cordoba. Edge/module cache: 2 min. Fixed speed-camera locations (DGT cinemometer inventory, 18-12-2025) and city traffic-camera locations (Cordoba council open data, Feb 2024) are baked into `public/radares.json` and `public/camaras-ciudad.json`.

## Run

```bash
vercel deploy --prod   # Vercel: static output from public/ plus api/ functions
npm run dev            # vercel dev, local development
```

## Refresh route traces

```bash
python3 scripts/fetch-osm-routes.py
```
