# Cordoboard

Paneles con datos abiertos de Córdoba. V1: autobuses de AUCORSA en tiempo real sobre mapa OpenStreetMap.

## How it works

- Landing (`public/index.html`) and dashboard (`public/autobuses.html`).
- The browser polls `/api/vehicleposition` and `/api/alert` every 12 s and 60 s.
- A Cloudflare Worker (`worker/index.js`) proxies the AUCORSA GTFS Realtime JSON endpoints, because upstream sends no CORS headers. The Worker caches 10 s. No database, no API key.
- Route traces come from OpenStreetMap route relations, baked into `public/routes.json` by `scripts/fetch-osm-routes.py`. The official GTFS static feed needs NAP/AUCORSA credentials, so OSM is the v1 source for the drawn lines.
- Direction (ida/vuelta) is inferred per bus by closeness to each direction trace. There is no bearing field in the feed.

## Sources

- Vehicle positions, alerts: `https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug` and `/api/alert/debug` (GTFS Realtime JSON, 52 buses seen at first check, 2026-12-13).
- Route geometry, colours and names: OpenStreetMap relations for the AUCORSA urban lines.

## Run

```bash
npm install
npm run dev      # wrangler dev
npm run deploy   # Cloudflare Workers, static assets from public/
```

## Refresh route traces

```bash
python3 scripts/fetch-osm-routes.py
```
