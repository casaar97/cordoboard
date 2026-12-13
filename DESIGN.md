# Cordoboard design direction

Status: design specification for brand v1. This ticket changes documentation only.
Keep the current Spanish interface copy. Keep the implementation vanilla HTML, CSS, and JavaScript.

## Brand and product idea

Cordoboard makes Córdoba's public data legible as a set of focused city boards.
The first board answers one local question: where are AUCORSA buses now, and which stops are near them?

Use cal paper `#faf6ee`, ink `#241a12`, terracotta albero `#b34a24`, and azulejo teal `#12594f`.
Use Fraunces 500 for headings and Inter 400 for body text.
Use the existing double Mezquita arch SVG and repeating arch strip as the Córdoba signature.

**Swap test:** a LiveBus logo would clash with the Mezquita arches, AUCORSA names, Córdoba stop names,
and the board catalogue. These details make the product local rather than a generic transit dashboard.
The arch motif comes from the Cordoboard brand SVG and Córdoba's Mezquita architecture.

**Signature move:** selecting a bus places its nearest stop between the previous and next stops on its route.
The local route and stop data make this useful for Córdoba, not just visually distinctive.

## Reference and design rules

Reference: [LiveBus Córdoba](https://livebus-cordoba.vercel.app), inspected 2026-12-13.
Its map and line list respond to the same selection; adopt that clear list-to-map relationship.
Do not copy its dark theme, code, or full layout.

Use the current Cordoboard files as the source for layout and tokens.
Keep its `/` shortcut, live board filtering, Enter-to-open-first-match behavior, and single-purpose cards.
These behaviors come from `public/boards.js`, not from a competitor.

Apply the 13-rule pass:

1. Keep the six current size tokens; normalize only the two values proposed below.
2. Keep card titles below section-heading size.
3. Use 400 for body and 500 for headings.
4. Keep headings upright.
5. Keep card copy one step smaller than nearby body copy.
6. Keep button text one step smaller than nearby body copy.
7. Tighten tracking only on large headings.
8. Keep display-heading line height near 1.05.
9. Keep open space between hero, boards, and dashboard sections.
10. Balance wrapped hero headings.
11. Remove labels that repeat visible status or destination.
12. Keep Inter for body and Fraunces for all headings.
13. Use real Córdoba data and map geometry; do not add generated or stock imagery.

## Tokens

`design/tokens.json` records values from `public/styles.css`; it is not a second theme.
Keep the current palette, families, card and panel radius, map radius, and responsive breakpoints.
Use a small scale: meta, small, base, entry, section, and display.
Use consistent spacing values from the current CSS; add no decorative shadows or gradients.

Proposed token changes for a later implementation:

- Change meta from `0.78rem` to `0.75rem` for a clear 12px step.
- Change base from `0.9375rem` to `1rem` for a clear 16px reading size.
- Keep other sizes unless a rendered review finds a real wrapping or hierarchy problem.

Do not make these changes in this documentation-only ticket.
The existing CSS already provides warm surfaces, modest borders, focus outlines, and a compact type hierarchy.

## Components and states

- **Topbar and board search:** keep the brand, search, and Autobuses link. Filter cards while typing.
  On the landing, Enter opens the first match; on a board page, preserve the query on return home.
  `/` focuses search. Show the slash hint only when space allows.
- **Hero and arch strip:** use a balanced Córdoba headline, one short explanation, one primary link, and the arch strip.
  Keep the strip as a brand boundary, not a repeating decoration elsewhere.
- **Board cards:** show the board name, concise purpose, and truthful live or upcoming status.
  Do not make upcoming boards look interactive.
- **Stats:** use service count, moving count, active lines, stopped count, and a timestamp.
  Keep data age visible; use an error state when fresh data is unavailable.
- **Lines table:** retain route colour, bus count, and moving count. Selecting a line isolates its geometry.
  Keep a clear action to restore all lines.
- **Bus markers:** retain the current route-colour label markers as the legible baseline.
  Candidate from LiveBus: side-profile SVG buses in route colours, with travel-direction orientation.
  Trade-off: route colours improve recognition, but vehicle profiles need more map space and a reliable bearing.
  Keep the current marker when direction is uncertain.
- **Stops toggle and layer:** keep the explicit toggle and existing OSM stops.
  Emphasize stops for the selected line; avoid drawing every stop at every zoom if the map becomes crowded.
- **Selected-bus journey panel:** show previous, nearest, and next stop, plus distance to the nearest stop.
  Keep speed, direction, and occupancy secondary to the stop sequence.
- **Service alerts:** show the translated alert title first, then its description.
  Show a clear empty state and the time of the last successful refresh.
- **Future arrivals board:** show arrivals for one selected stop, with scheduled time and data freshness.
- **Future planner board:** plan a direct trip or one transfer only when static schedules and route shapes are available.

### Competitor ideas worth adopting

1. **Smooth schedule motion corrected by GPS** (P1). LiveBus interpolates on official shapes between GPS updates.
   Trade-off: it needs static trips, schedules, and shapes; stale predictions can imply false precision.
2. **Follow one bus and its route** (P1). Reduce map clutter around a selected vehicle.
   Trade-off: selection needs a visible exit and a shareable URL state adds routing work.
3. **Favourite lines and stops** (P2). Put saved choices first.
   Trade-off: local storage is simple but does not sync across devices.

Treat these as candidates, not current Cordoboard behavior.
LiveBus's arrival alarms, geolocation, journey planner, and PWA are not required for v1.
Skip Vercel Insights and other analytics; they add no transit value.

## Responsive layout and themes

At **320px**, keep the brand and search on one row; hide the nav link and keyboard hint.
Use 12px page gutters, one board card per row, and no horizontal scrolling.
Show stats in two columns, then the line list, map, selected bus, and alerts.
Keep the map controls reachable and retain a minimum map height of 420px.

At **1440px**, cap the dashboard at 1400px and keep the 350px side column beside the map.
Keep the landing content near 1100px. Allow the board grid to use available width without stretching cards.
Keep the map at 640px high and let the side panels follow their content.

Defer dark mode. The current Leaflet map uses fixed OpenStreetMap raster tiles.
Changing only the page palette would leave a mismatched map; a proper dark map needs another tile style.
Revisit this only with a free, reachable map source and a contrast review.

## Hosting and data constraints

GitHub Pages serves static files only. The Actions snapshot refreshes `data/*.json` every five minutes.
It is a resilient fallback, not real-time service.
The AUCORSA GTFS Realtime JSON endpoints have no CORS headers, so browser requests need a proxy.
Cloudflare `workers.dev` and `pages.dev` time out on the owner's Spanish Wi-Fi and mobile networks.

**Recommendation:** serve the static site and same-origin API from an existing, free Vercel deployment.
Use a serverless proxy for AUCORSA vehicle positions and alerts; retain the five-minute GitHub Pages snapshot
as the static fallback. Do not make Cloudflare the primary route.
Use only free platform features. Do not add a paid plan, paid map tiles, analytics, or a new account.
Confirm that the existing Vercel project and free limits support this before implementation.
The `vercel.app` domain is reachable in Spain according to the Orchestrator's 2026-12-13 check.

Today, `worker/index.js` proxies GTFS Realtime and `public/autobuses.js` tries several API bases,
then falls back to snapshots. Preserve that fallback if the API is unavailable.
Do not use credentials in this design task.

## Prioritized backlog

Each item names its source and likely files. `public/*`, `worker/*`, and `scripts/*` are implementation targets,
not changes in this ticket.

| Priority | Work | Files | Data source needed |
|---|---|---|---|
| P0 | Make the reachable, same-origin real-time proxy the primary API; retain honest snapshot and stale-data states. | `worker/index.js`, `public/autobuses.js`, `public/boards.js` | AUCORSA GTFS-RT vehicleposition and alert; no upstream CORS |
| P0 | Keep line geometry and stop markers usable while official static data is unavailable. | `public/routes.json`, `public/autobuses.js`, `scripts/fetch-osm-routes.py` | OSM route relations and stops, already used today |
| P1 | Import official route, trip, stop, shape, and schedule data; replace OSM approximations where coverage is better. | `scripts/import-gtfs-static.py` (new), `public/routes.json`, `public/autobuses.js` | AUCORSA/NAP GTFS static feed; requires NAP ApiKey |
| P1 | Add route-colour bus profiles and optional schedule interpolation with GPS correction. | `public/styles.css`, `public/autobuses.js`, `scripts/import-gtfs-static.py` | GTFS static shapes and schedules plus GTFS-RT vehicleposition |
| P1 | Add per-stop arrivals after static stop times exist; preserve OSM stop data as fallback. | `public/autobuses.html`, `public/autobuses.js`, `public/styles.css` | GTFS static stops and stop_times; GTFS-RT vehicleposition; OSM stops today |
| P2 | Add line and stop favourites, then follow-bus state in a shareable URL. | `public/autobuses.html`, `public/autobuses.js`, `public/styles.css` | Current GTFS-RT vehicleposition and OSM stops; no new feed for favourites |
| P2 | Add direct and one-transfer journey planning. | `public/index.html`, `public/autobuses.html`, `public/autobuses.js`, `scripts/import-gtfs-static.py` | GTFS static routes, trips, stop_times, shapes; GTFS-RT vehicleposition for live correction |

The official static feed is a dependency, not an assumed credential.
Do not block the OSM-based v1 on access to the NAP ApiKey.
The Vercel function adapter path remains undecided; `worker/index.js` documents the current API contract.

## Review checklist

- **Named references:** Mezquita arches use the Cordoboard mark and Córdoba architecture.
  Shared list/map selection and optional bus profiles cite LiveBus Córdoba.
- **One-sentence signature:** selecting a bus places its nearest stop between the previous and next stops.
- **Swap test:** the arch, AUCORSA names, Córdoba stops, and board catalogue do not fit a generic competitor.
- **No decoration-only UI:** status, search, route colours, map markers, and journey nodes all carry information.
- **Consistent tokens:** the proposal uses two font families, six size tokens, a narrow palette, and documented spacing.
- **Themes and widths:** light mode is specified; dark mode is deferred for the raster map.
  The 320px and 1440px rules are explicit.
- **Interaction review:** before implementation acceptance, test scrolling, hover, keyboard focus,
  `/`, Enter, line selection, bus selection, stop toggling, and narrow-screen map use.
