#!/usr/bin/env python3
"""Generate one static page per bus line at public/autobuses/<ref>.html.

Reads public/data.json (official GTFS import, refreshed weekly by the
GTFS refresh GitHub Actions workflow) and writes a page per public ref
with at least one direction. Each page holds the stops per direction and
the live sections. The page scripts read the same data at run time, so
the generated HTML stays small.
"""
import html
import json
import math
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_JSON = ROOT / "public" / "data.json"
OUT_DIR = ROOT / "public" / "autobuses"

LEAFLET_CSS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css"
LEAFLET_CSS_INTEGRITY = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="
LEAFLET_JS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js"
LEAFLET_JS_INTEGRITY = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="

TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
TILE_ATTRIBUTION = (
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    " contributors"
)


def esc(value):
    """Escape a value for HTML text."""
    return html.escape(str(value), quote=True)


def srgb_to_linear(channel):
    if channel <= 0.03928:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def relative_luminance(hex_colour):
    """Return the WCAG relative luminance of a hex colour."""
    value = hex_colour.strip().lstrip("#")
    if len(value) == 3:
        value = "".join(char * 2 for char in value)
    if len(value) != 6:
        return 0.0
    try:
        red = int(value[0:2], 16) / 255
        green = int(value[2:4], 16) / 255
        blue = int(value[4:6], 16) / 255
    except ValueError:
        return 0.0
    return (
        0.2126 * srgb_to_linear(red)
        + 0.7152 * srgb_to_linear(green)
        + 0.0722 * srgb_to_linear(blue)
    )


def text_colour_for(hex_colour):
    """Pick black or white text for a background colour by WCAG contrast ratio."""
    luminance = relative_luminance(hex_colour)
    # WCAG contrast ratio: (L1 + 0.05) / (L2 + 0.05)
    # White (#fffdf8) has luminance ~1.0, black (#1a1a1a) has luminance ~0.0
    # Choose the text colour that gives >= 4.5:1 contrast, or the better one if neither does
    contrast_with_white = (1.0 + 0.05) / (luminance + 0.05)
    contrast_with_black = (luminance + 0.05) / (0.0 + 0.05)
    # Prefer dark text on light backgrounds when contrast with white is poor
    if contrast_with_white >= 4.5:
        return "#fffdf8"
    elif contrast_with_black >= 4.5:
        return "#1a1a1a"
    else:
        # If neither passes, use the one with better contrast
        return "#1a1a1a" if contrast_with_black > contrast_with_white else "#fffdf8"


def direction_label(name):
    """Return the direction part of a relation name."""
    index = name.find(": ")
    if index >= 0:
        return name[index + 2:]
    return name


def sort_ref(ref):
    """Sort numeric refs first, then the rest by name."""
    digits = "".join(char for char in str(ref) if char.isdigit())
    if digits:
        return (0, int(digits), str(ref))
    return (1, 0, str(ref))


PUBLIC_REF_OVERRIDES = {"42": "TR", "60": "N1", "66": "QM"}


def public_ref(route):
    """Public short name for a GTFS route: numeric names lose leading zeros."""
    override = PUBLIC_REF_OVERRIDES.get(str(route.get("id") or ""))
    if override:
        return override
    name = str(route.get("name") or route.get("id") or "")
    if name.isdigit():
        return str(int(name))
    return name


def gtfs_colour(route):
    """Route colour, with the grey fallback for routes that carry none."""
    colour = str(route.get("color") or "").strip()
    if not colour or set(colour) <= set("#0") or colour.lower() in ("#fff", "#ffffff"):
        return "#666666"
    return colour if colour.startswith("#") else "#" + colour


def line_name_from_long(long_name):
    """Descriptive line name from GTFS route_long_name, stripping an 'L07:' prefix."""
    text = str(long_name or "").strip()
    match = re.match(r"^L[0-9A-Za-z-]*:\s*(.+)$", text)
    if match:
        text = match.group(1).strip()
    return text if text and not text.isdigit() else ""


def normalize_name(name):
    decomposed = unicodedata.normalize("NFD", str(name or ""))
    stripped = "".join(c for c in decomposed if unicodedata.category(c) != "Mn")
    return stripped.strip().lower()


def haversine_m(lat1, lon1, lat2, lon2):
    radius = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    )
    return 2 * radius * math.asin(math.sqrt(a))


def stop_page_by_id(data):
    """Map each served stop id to its stop-page id (smallest id in cluster).

    Same clustering as scripts/generate-stop-pages.py: same normalized
    name, single-link within 250 m.
    """
    served_ids = set()
    for route in data.get("routes") or []:
        for direction in route.get("directions") or []:
            for stop_id in direction.get("stops") or []:
                served_ids.add(str(stop_id))
    by_name = {}
    for stop in data.get("stops") or []:
        if str(stop["id"]) in served_ids and stop.get("name"):
            by_name.setdefault(normalize_name(stop["name"]), []).append(stop)

    def numeric(stop_id):
        try:
            return int(str(stop_id))
        except ValueError:
            return 0

    pages = {}
    for group in by_name.values():
        clusters = []
        for stop in sorted(group, key=lambda s: numeric(s["id"])):
            for cluster in clusters:
                if any(
                    haversine_m(stop["lat"], stop["lon"], m["lat"], m["lon"]) <= 250
                    for m in cluster
                ):
                    cluster.append(stop)
                    break
            else:
                clusters.append([stop])
        for cluster in clusters:
            page_id = str(cluster[0]["id"])
            for stop in cluster:
                pages[str(stop["id"])] = page_id
    return pages


def relations_from_gtfs(data):
    """Adapt GTFS routes to the relation shape the pages render.

    Routes with no directions in this feed (for example the Feria line
    outside its season) get no page until a feed with trips includes them.
    One timeline per direction_id: the pattern with the most trips in
    the feed (ties by stop count) represents its direction. Variants
    with a handful of trips do not get their own list.
    """
    stops_by_id = {str(stop["id"]): stop for stop in data.get("stops") or []}
    grouped = {}
    for route in data.get("routes") or []:
        directions = route.get("directions") or []
        if not directions:
            continue
        ref = public_ref(route)
        colour = gtfs_colour(route)
        best_by_direction = {}
        for direction in directions:
            stops = []
            for stop_id in direction.get("stops") or []:
                stop = stops_by_id.get(str(stop_id))
                if stop:
                    stops.append(
                        {
                            "id": str(stop_id),
                            "name": stop.get("name") or "Parada",
                            "ref": "",
                        }
                    )
            if len(stops) >= 2:
                label = f"{stops[0]['name']} -> {stops[-1]['name']}"
            elif stops:
                label = stops[0]["name"]
            else:
                label = direction.get("headsign") or route.get("long") or ref
            relation = {
                "ref": ref,
                "name": f"{ref}: {label}",
                "line_name": line_name_from_long(route.get("long")),
                "colour": colour,
                "stops": stops,
                "segments": [direction.get("points") or []],
            }
            direction_id = direction.get("direction")
            score = (direction.get("trips") or 0, len(stops))
            current = best_by_direction.get(direction_id)
            if current is None or score > current[0]:
                best_by_direction[direction_id] = (score, relation)
        relations_list = [
            best_by_direction[key][1] for key in sorted(best_by_direction)
        ]
        fallback_name = (
            direction_label(relations_list[0]["name"]) if relations_list else ref
        )
        for relation in relations_list:
            relation["line_name"] = relation.get("line_name") or fallback_name
        grouped[ref] = relations_list
    return grouped


def render_directions(directions, stop_pages=None, ref=""):
    """Render one column per direction with the stops timeline."""
    blocks = []
    for direction in directions:
        stops = []
        for stop in direction["stops"]:
            name = esc(stop.get("name") or "Parada")
            page_id = (stop_pages or {}).get(str(stop.get("id") or ""))
            if page_id:
                from_qs = f"?from={esc(ref)}" if ref else ""
                name = f'<a href="../paradas/{esc(page_id)}{from_qs}">{name}</a>'
            code = esc(stop.get("ref") or "")
            code_html = f' <span class="lane-stop-code">{code}</span>' if code else ""
            stops.append(
                f'          <li class="lane-stop"><span class="lane-dot"></span>'
                f'<span class="lane-stop-name">{name}</span>{code_html}</li>'
            )
        stops_html = "\n".join(stops)
        blocks.append(
            '      <section class="lane-direction">\n'
            f'        <h3 class="lane-direction-title">{esc(direction["label"])}</h3>\n'
            f'        <ol class="lane-timeline">\n{stops_html}\n        </ol>\n'
            "      </section>"
        )
    return "\n".join(blocks)


def render_page(ref, directions, colour, line_name="", stop_pages=None):
    text_colour = text_colour_for(colour)
    title = f"Línea {ref} · Cordoboard"
    if line_name:
        title = f"Línea {ref} · {line_name} · Cordoboard"
    heading_name = (
        f' <span class="lane-name">· {esc(line_name)}</span>' if line_name else ""
    )
    stop_total = sum(len(direction["stops"]) for direction in directions)
    return f"""<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{esc(title)}</title>
  <meta name="description" content="Línea {esc(ref)} de autobuses de Córdoba: trazado, paradas, posición en directo y avisos de servicio.">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Cordoboard">
  <meta property="og:title" content="{esc(title)}">
  <meta property="og:description" content="Línea {esc(ref)} de autobuses de Córdoba: trazado, paradas, posición en directo y avisos de servicio.">
  <meta property="og:url" content="https://cordoboard.vercel.app/autobuses/{esc(ref)}">
  <meta property="og:image" content="https://cordoboard.vercel.app/og.png?v=3">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="{esc(title)}">
  <meta name="twitter:description" content="Línea {esc(ref)} de autobuses de Córdoba: trazado, paradas, posición en directo y avisos de servicio.">
  <meta name="twitter:image" content="https://cordoboard.vercel.app/og.png?v=3">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Public+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="{LEAFLET_CSS}"
        integrity="{LEAFLET_CSS_INTEGRITY}" crossorigin="">
  <link rel="stylesheet" href="../styles.css">
  <link rel="stylesheet" href="../linea.css">
  <link rel="icon" type="image/svg+xml" href="../favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="../favicon-32.png">
  <link rel="apple-touch-icon" sizes="180x180" href="../apple-touch-icon.png">
  <meta name="theme-color" content="#faf6ee">
</head>
<body data-ref="{esc(ref)}" data-colour="{esc(colour)}">
  <header class="topbar">
    <a class="brand" href="../" aria-label="Cordoboard, inicio">
      <svg width="34" height="34" viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M18 30V52" stroke="#b34a24" stroke-width="6"/><path d="M46 30V52" stroke="#b34a24" stroke-width="6"/><path d="M18.00 30.00A14 14 0 0 1 20.67 21.77" stroke="#b34a24" stroke-width="6"/><path d="M20.67 21.77A14 14 0 0 1 27.67 16.69" stroke="#e7d3ac" stroke-width="6"/><path d="M27.67 16.69A14 14 0 0 1 36.33 16.69" stroke="#b34a24" stroke-width="6"/><path d="M36.33 16.69A14 14 0 0 1 43.33 21.77" stroke="#e7d3ac" stroke-width="6"/><path d="M43.33 21.77A14 14 0 0 1 46.00 30.00" stroke="#b34a24" stroke-width="6"/><path d="M26 52V32a6 6 0 0 1 12 0v20" stroke="#93391a" stroke-width="4.5" stroke-linejoin="round"/></svg>
      <span class="brand-name">Cordo<em>board</em></span>
    </a>
    <form class="board-search" role="search" onsubmit="return false">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/>
        <path d="M20 20 L16.5 16.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <input id="board-search-input" type="search" placeholder="Buscar paneles: autobuses, tráfico, clima…" aria-label="Buscar paneles">
      <kbd>/</kbd>
    </form>
    <span class="topbar-clock" aria-label="Hora actual">--:--:--</span>
  </header>
  <div class="lane-top">
    <a class="lane-back" href="../autobuses">&#8592; Volver a los autobuses</a>
    <div class="lane-head">
      <span class="lane-badge" style="background:{esc(colour)};color:{esc(text_colour)}">{esc(ref)}</span>
      <div class="lane-head-text">
        <h1 class="lane-title">Línea {esc(ref)}{heading_name}</h1>
      </div>
    </div>
  </div>

  <main class="lane-main">
    <section class="lane-block">
      <h2 class="lane-h2">Mapa de la línea</h2>
      <div id="lane-map" class="lane-map" role="application" aria-label="Mapa de la línea {esc(ref)}"></div>
      <div class="map-legend map-legend--below" id="lane-map-legend" aria-label="Leyenda del mapa">
        <button type="button" class="map-legend-toggle" aria-expanded="true">
          <span>Leyenda</span><span class="map-legend-chevron" aria-hidden="true">▾</span>
        </button>
        <div class="map-legend-body">
          <div class="map-legend-item">
            <span class="lane-bus-marker" style="--c:{esc(colour)};color:{esc(text_colour)}" aria-hidden="true"><span>{esc(ref)}</span></span>
            <span>Autobús en marcha</span>
          </div>
          <div class="map-legend-item">
            <span class="lane-bus-marker stopped" style="--c:{esc(colour)};color:{esc(text_colour)}" aria-hidden="true"><span>{esc(ref)}</span></span>
            <span>Autobús parado</span>
          </div>
          <div class="map-legend-item">
            <span class="lane-bus-marker unknown" style="--c:{esc(colour)};color:{esc(text_colour)}" aria-hidden="true"><span>{esc(ref)}</span></span>
            <span>Sin dato de velocidad</span>
          </div>
          <div class="map-legend-item">
            <span class="map-legend-line" style="background:{esc(colour)}" aria-hidden="true"></span>
            <span>Recorrido de esta línea</span>
          </div>
          <div class="map-legend-item">
            <span class="map-legend-stop" style="border-color:{esc(colour)}" aria-hidden="true"></span>
            <span>Parada de esta línea</span>
          </div>
          <p class="map-legend-note">La siguiente parada estimada de cada autobús va marcada en la lista de paradas.</p>
        </div>
      </div>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Paradas ({stop_total})</h2>
      <div class="lane-directions">
{render_directions(directions, stop_pages, ref)}
      </div>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Autobuses en directo</h2>
      <div class="lane-live-meta">
        <span class="lane-live-count" id="lane-live-summary">Cargando…</span>
        <span class="lane-live-updated" id="lane-live-updated"></span>
      </div>
      <div class="lane-live" id="lane-live-list"><p class="lane-note">Cargando datos…</p></div>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Avisos de servicio</h2>
      <div class="lane-alerts" id="lane-alerts"><p class="lane-note">Cargando avisos…</p></div>
    </section>
  </main>

  <footer class="lane-site">
    Posiciones: AUCORSA GTFS Realtime (datos abiertos).
    Mapa, líneas y paradas: &copy; OpenStreetMap contributors.
  </footer>

  <script src="{LEAFLET_JS}"
          integrity="{LEAFLET_JS_INTEGRITY}" crossorigin=""></script>
  <script src="../boards.js" defer></script>
  <script src="../linea.js" defer></script>
</body>
</html>
"""


def main():
    if not DATA_JSON.exists():
        raise SystemExit(
            "public/data.json not found; run scripts/refresh-gtfs.py first"
        )
    data = json.loads(DATA_JSON.read_text(encoding="utf-8"))
    grouped = relations_from_gtfs(data)
    stop_pages = stop_page_by_id(data)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for stale in OUT_DIR.glob("*.html"):
        stale.unlink()

    refs = sorted(grouped, key=sort_ref)
    written = []
    for ref in refs:
        direction_list = grouped[ref]
        directions = []
        for relation in direction_list:
            directions.append(
                {
                    "label": direction_label(relation["name"]),
                    "full": relation["name"],
                    "stops": relation.get("stops") or [],
                    "segments": relation.get("segments") or [],
                    "colour": relation.get("colour") or "#666666",
                }
            )
        colour = direction_list[0].get("colour") or "#666666"
        page = render_page(
            ref,
            directions,
            colour,
            direction_list[0].get("line_name") or "",
            stop_pages,
        )
        target = OUT_DIR / f"{ref}.html"
        target.write_text(page, encoding="utf-8")
        written.append((ref, len(directions), sum(len(d["stops"]) for d in directions)))

    print(f"Refs found: {len(refs)}")
    for ref, direction_count, stop_count in written:
        print(f"  wrote public/autobuses/{ref}.html ({direction_count} direction(s), {stop_count} stops)")
    print(f"Pages written: {len(written)}")


if __name__ == "__main__":
    main()
