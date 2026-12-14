# Cordoboard design direction

Status: design specification for brand v1. This ticket changes documentation only.
Keep the current Spanish interface copy. Keep the implementation vanilla HTML, CSS, and JavaScript.

## Brand and product idea

Cordoboard makes Córdoba's public data legible as a set of focused city boards.
The first board answers one local question: where are AUCORSA buses now, and which stops are near them?

Use cal paper `#faf6ee`, ink `#241a12`, terracotta albero `#b34a24`, and azulejo teal `#12594f`.
Use Public Sans throughout: 400 for body text and 600 for headings (owner decision, 2026-12-13, replacing the original Fraunces/Inter pairing).
Use the existing double Mezquita arch SVG and repeating arch strip as the Córdoba signature.

**Swap test:** a LiveBus logo would clash with the Mezquita arches, AUCORSA names, Córdoba stop names,
and the board catalogue. These details make the product local rather than a generic transit dashboard.
The arch motif comes from the Cordoboard brand SVG and Córdoba's Mezquita architecture.

**Signature move:** on each line page, every live bus marks its next stop in the stops list, tagged with its bus number.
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
12. Keep Public Sans for body and headings (one family).
13. Use real Córdoba data and map geometry; do not add generated or stock imagery.

## Tokens

`design/tokens.json` records values from `public/styles.css`; it is not a second theme.
Keep the current palette, families, card and panel radius, map radius, and responsive breakpoints.
Use a small scale: meta, small, base, entry, section, and display.
Use consistent spacing values from the current CSS; add no decorative shadows or gradients.

Applied token changes (2026-12-13):

- Meta is `0.75rem` and base is `1rem` (see `design/tokens.json`).
- `--muted` is `#726657`; the board search radius is `8px`, not a pill.
- Keep other sizes unless a rendered review finds a real wrapping or hierarchy problem.
The existing CSS already provides warm surfaces, modest borders, focus outlines, and a compact type hierarchy.

## Components and states

- **Topbar and board search:** keep the brand, search, and Autobuses link. Filter cards while typing.
  On the landing, Enter opens the first match; on a board page, preserve the query on return home.
  `/` focuses search. Show the slash hint only when space allows.
- **Hero and arch strip:** use a balanced Córdoba headline, one short explanation, one primary link, and the arch strip.
  Keep the strip as a brand boundary, not a repeating decoration elsewhere.
- **Board cards:** show the board name, concise purpose, and truthful live or upcoming status.
  Do not make upcoming boards look interactive.
- **Stats:** editorial band in a four-column grid (two columns on mobile) with service count, moving count, active lines and stopped count.
  The live Europe/Madrid clock renders as three white panels (HH MM SS) with the data age below it; use an error state when fresh data is unavailable.
- **Lines list:** rows with route-colour chip (plain span, not a link), the line name once in symmetric form (Fátima - Tendillas),
  an En servicio / Sin servicio state with a glyph, and Total/Marcha column headers shown once above the counts.
  Selecting a row isolates its geometry; the clear-selection action stays sticky while the list scrolls; the per-row Ver button is the only navigation to the line page.
- **Bus markers:** numbered circles filled with the route colour and a white border on both boards.
  Number colour follows luminance (dark on light route colours); stopped markers differ by shape, not colour alone.
  Side-profile SVG buses stay deferred: they need more map space and a reliable bearing the feed does not provide.
- **Stops toggle and layer:** keep the explicit toggle and existing OSM stops.
  Emphasize stops for the selected line; avoid drawing every stop at every zoom if the map becomes crowded.
- **Selected-bus journey panel:** removed from the dashboard by owner decision. Bus details (line, direction, speed, occupancy) stay in the map popup.
  Previous/nearest/next stop indication lives on the line pages, where each live bus marks its next stop in the stops list.
- **Service alerts:** cards with a route-colour chip, translated title, a text effect label (Desvío, Retrasos…) and the description split into
  its main message plus the suppressed-stops list (collapsed behind a count summary when long). Show a clear empty state and an error state after failed polls.
- **Per-line pages:** generated static pages at `/autobuses/<ref>` (scripts/generate-line-pages.py): shared topbar, line map and stops,
  live summary panels (Estado, En la línea, En marcha), live bus panels with inner data cells, next-stop marks tagged with the bus number, and line alerts.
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
Show stats in two columns, then the map, the line list, and alerts.
Keep the map controls reachable; dashboard map height is 280px at 320px (360px at 640px, 480px at 900px, 640px above).

At **1440px**, cap the dashboard at 1400px and keep the 350px side column beside the map.
Keep the landing content near 1100px. Allow the board grid to use available width without stretching cards.
Keep the map at 640px high and let the side panels follow their content.

Defer dark mode. The current Leaflet map uses fixed OpenStreetMap raster tiles.
Changing only the page palette would leave a mismatched map; a proper dark map needs another tile style.
Revisit this only with a free, reachable map source and a contrast review.

## Hosting and data constraints

Vercel is the only hosting (https://cordoboard.vercel.app, free Hobby plan): static output from `public/`
plus serverless functions in `api/` proxying AUCORSA vehicle positions and alerts.
The AUCORSA GTFS Realtime JSON endpoints have no CORS headers, so browser requests need that proxy;
vehicleposition responses are field-pruned server-side and never carry license plates.
Cloudflare and GitHub Pages deployments were removed on 2026-12-13 at the owner's request:
`*.workers.dev` and `*.pages.dev` time out from Spanish networks, while `vercel.app` loads fine.

Use only free platform features. Do not add a paid plan, paid map tiles, analytics, or a new account.
`public/autobuses.js` tries same-origin `/api` first, then the absolute Vercel origin.
Do not use credentials in design tasks; API keys live only in environment variables, never in the repo.

## Prioritized backlog

Each item names its source and likely files. `public/*`, `worker/*`, and `scripts/*` are implementation targets,
not changes in this ticket.

| Priority | Work | Files | Data source needed |
|---|---|---|---|
| P0 | Same-origin real-time proxy as the primary API, with honest stale-data states (live on Vercel). | `api/vehicleposition.js`, `api/alert.js`, `public/autobuses.js`, `public/boards.js` | AUCORSA GTFS-RT vehicleposition and alert; no upstream CORS |
| P0 | Keep line geometry and stop markers usable from official static data, refreshed automatically. Done: GTFS import with weekly GitHub Actions refresh; no hand-maintained fallback copy. | `public/data.json`, `public/autobuses.js`, `scripts/refresh-gtfs.py` | AUCORSA/NAP GTFS static feed |
| P1 | Import official route, trip, stop, shape, and schedule data; replace OSM approximations where coverage is better. Import script ready and synthetic-tested, pending the real feed. | `scripts/import-gtfs-static.py`, `public/data.json` (output), `public/autobuses.js` | AUCORSA/NAP GTFS static feed; requires NAP ApiKey |
| P1 | Add route-colour bus profiles and optional schedule interpolation with GPS correction. | `public/styles.css`, `public/autobuses.js`, `scripts/import-gtfs-static.py` | GTFS static shapes and schedules plus GTFS-RT vehicleposition |
| P1 | Add per-stop arrivals after static stop times exist. | `public/autobuses.html`, `public/autobuses.js`, `public/styles.css` | GTFS static stops and stop_times; GTFS-RT vehicleposition |
| P2 | Add line and stop favourites, then follow-bus state in a shareable URL. | `public/autobuses.html`, `public/autobuses.js`, `public/styles.css` | Current GTFS-RT vehicleposition and OSM stops; no new feed for favourites |
| P2 | Add direct and one-transfer journey planning. | `public/index.html`, `public/autobuses.html`, `public/autobuses.js`, `scripts/import-gtfs-static.py` | GTFS static routes, trips, stop_times, shapes; GTFS-RT vehicleposition for live correction |

The official static feed is a dependency, not an assumed credential.
Do not block the OSM-based v1 on access to the NAP ApiKey.
The Vercel functions in `api/` are the current adapter; `api/vehicleposition.js` documents the current API contract.

## Review checklist

- **Named references:** Mezquita arches use the Cordoboard mark and Córdoba architecture.
  Shared list/map selection and optional bus profiles cite LiveBus Córdoba.
- **One-sentence signature:** each live bus marks its next stop in the line's stops list, tagged with its bus number.
- **Swap test:** the arch, AUCORSA names, Córdoba stops, and board catalogue do not fit a generic competitor.
- **No decoration-only UI:** status, search, route colours, map markers, and journey nodes all carry information.
- **Consistent tokens:** the proposal uses two font families, six size tokens, a narrow palette, and documented spacing.
- **Themes and widths:** light mode is specified; dark mode is deferred for the raster map.
  The 320px and 1440px rules are explicit.
- **Interaction review:** before implementation acceptance, test scrolling, hover, keyboard focus,
  `/`, Enter, line selection, bus selection, stop toggling, and narrow-screen map use.
