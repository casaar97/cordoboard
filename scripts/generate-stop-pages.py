#!/usr/bin/env python3
"""Generate one static page per bus stop at public/paradas/<min-stop-id>.html.

Reads public/data.json (official GTFS import, refreshed weekly by the
GTFS refresh workflow). Stops sharing a name and standing within 250 m
of each other form one entity page (the two poles of an interchange):
the page URL is the smallest stop id in the cluster, and the page lists
every line serving any pole in the cluster. The page scripts read the
same data at run time, so the generated HTML stays small.
"""
import importlib.util
import json
import math
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

# Reuse the line-page helpers; the filename has hyphens, so load by path.
_spec = importlib.util.spec_from_file_location(
    "generate_line_pages", Path(__file__).with_name("generate-line-pages.py")
)
glp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(glp)

ROOT = Path(__file__).resolve().parent.parent
DATA_JSON = ROOT / "public" / "data.json"
OUT_DIR = ROOT / "public" / "paradas"
CLUSTER_RADIUS_M = 250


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


def numeric_id(stop_id):
    try:
        return int(str(stop_id))
    except ValueError:
        return 0


def cluster_stops(stops):
    """Group stops by normalized name, then single-link cluster by distance."""
    by_name = defaultdict(list)
    for stop in stops:
        by_name[normalize_name(stop.get("name"))].append(stop)
    clusters = []
    for group in by_name.values():
        group_clusters = []
        for stop in sorted(group, key=lambda s: numeric_id(s["id"])):
            placed = False
            for cluster in group_clusters:
                if any(
                    haversine_m(stop["lat"], stop["lon"], m["lat"], m["lon"])
                    <= CLUSTER_RADIUS_M
                    for m in cluster
                ):
                    cluster.append(stop)
                    placed = True
                    break
            if not placed:
                group_clusters.append([stop])
        clusters.extend(group_clusters)
    return clusters


def build_entities(data):
    stops_by_id = {str(s["id"]): s for s in data.get("stops") or []}
    served_ids = set()
    routes = [r for r in data.get("routes") or [] if r.get("directions")]
    for route in routes:
        for direction in route.get("directions") or []:
            for stop_id in direction.get("stops") or []:
                served_ids.add(str(stop_id))
    served_stops = [s for s in data.get("stops") or [] if str(s["id"]) in served_ids]

    entities = []
    for cluster in cluster_stops(served_stops):
        cluster_ids = {str(s["id"]) for s in cluster}
        lines = []
        for route in routes:
            serving = [
                d
                for d in route.get("directions") or []
                if cluster_ids.intersection(str(x) for x in d.get("stops") or [])
            ]
            if not serving:
                continue
            ref = glp.public_ref(route)
            name = glp.line_name_from_long(route.get("long"))
            if not name:
                first_dir = serving[0]
                stop_names = [
                    stops_by_id[str(sid)].get("name")
                    for sid in first_dir.get("stops") or []
                    if str(sid) in stops_by_id
                ]
                name = (
                    f"{stop_names[0]} - {stop_names[-1]}"
                    if len(stop_names) >= 2
                    else (stop_names[0] if stop_names else ref)
                )
            headsigns = []
            for direction in serving:
                headsign = direction.get("headsign")
                if headsign and headsign not in headsigns:
                    headsigns.append(headsign)
            lines.append(
                {
                    "ref": ref,
                    "gtfs_id": str(route.get("id")),
                    "name": name,
                    "colour": glp.gtfs_colour(route),
                    "headsigns": headsigns,
                }
            )
        if not lines:
            continue
        display_name = Counter(s.get("name") or "" for s in cluster).most_common(1)[0][0]
        entities.append(
            {
                "name": display_name,
                "stops": sorted(cluster, key=lambda s: numeric_id(s["id"])),
                "min_id": str(min((s["id"] for s in cluster), key=numeric_id)),
                "lines": lines,
            }
        )
    entities.sort(key=lambda e: (normalize_name(e["name"]), numeric_id(e["min_id"])))
    return entities


def render_lines(lines):
    blocks = []
    for line in lines:
        colour = line["colour"]
        text_colour = glp.text_colour_for(colour)
        headsigns = " · ".join(line["headsigns"])
        sub = (
            f'<p class="stop-line-sub">Sentido hacia {glp.esc(headsigns)}</p>'
            if headsigns
            else ""
        )
        blocks.append(
            f'      <a class="stop-line-item" href="../autobuses/{glp.esc(line["ref"])}">'
            f'<span class="lane-badge stop-line-badge" style="background:{glp.esc(colour)};color:{text_colour}">{glp.esc(line["ref"])}</span>'
            f'<span class="stop-line-text"><span class="stop-line-name">{glp.esc(line["name"])}</span>{sub}</span>'
            f"</a>"
        )
    return "\n".join(blocks)


def render_page(entity):
    name = entity["name"]
    stop_ids = ",".join(str(s["id"]) for s in entity["stops"])
    first_stop = entity["stops"][0]
    maps_url = (
        "https://www.google.com/maps/search/?api=1&amp;query="
        f"{first_stop['lat']:.6f},{first_stop['lon']:.6f}"
    )
    title = f"Parada {name} · Cordoboard"
    return f"""<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{glp.esc(title)}</title>
  <meta name="description" content="Parada {glp.esc(name)} de autobús en Córdoba: líneas que paran, autobuses en directo cerca y avisos de servicio.">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Cordoboard">
  <meta property="og:title" content="{glp.esc(title)}">
  <meta property="og:description" content="Parada {glp.esc(name)} de autobús en Córdoba: líneas que paran y autobuses en directo cerca.">
  <meta property="og:url" content="https://cordoboard.vercel.app/paradas/{glp.esc(entity["min_id"])}">
  <meta property="og:image" content="https://cordoboard.vercel.app/og.png?v=3">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="{glp.esc(title)}">
  <meta name="twitter:description" content="Parada {glp.esc(name)} de autobús en Córdoba: líneas que paran y autobuses en directo cerca.">
  <meta property="og:image" content="https://cordoboard.vercel.app/og.png?v=3">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Public+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="{glp.LEAFLET_CSS}"
        integrity="{glp.LEAFLET_CSS_INTEGRITY}" crossorigin="">
  <link rel="stylesheet" href="../styles.css">
  <link rel="stylesheet" href="../linea.css">
  <link rel="stylesheet" href="../paradas.css">
  <link rel="icon" type="image/svg+xml" href="../favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="../favicon-32.png">
  <link rel="apple-touch-icon" sizes="180x180" href="../apple-touch-icon.png">
  <meta name="theme-color" content="#faf6ee">
</head>
<body data-stop-ids="{glp.esc(stop_ids)}" data-stop-name="{glp.esc(name)}">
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
    <a class="lane-back" id="stop-back" href="../autobuses">&#8592; Volver a los autobuses</a>
    <div class="lane-head">
      <div class="lane-head-text">
        <h1 class="lane-title">{glp.esc(name)}</h1>
        <p class="stop-subtitle">Parada de autobús en Córdoba</p>
        <p class="stop-maps-link-wrap"><a class="stop-maps-link" href="{maps_url}" target="_blank" rel="noopener">Ver en Google Maps &#8599;</a></p>
      </div>
    </div>
  </div>

  <main class="lane-main">
    <section class="lane-block">
      <h2 class="lane-h2">Mapa de la parada</h2>
      <div id="stop-map" class="lane-map" role="application" aria-label="Mapa de la parada {glp.esc(name)}"></div>
      <p class="lane-note">Los recorridos son el patrón principal de cada línea que para aquí. Los círculos marcan los postes de esta parada.</p>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Líneas que paran aquí ({len(entity["lines"])})</h2>
      <div class="stop-lines">
{render_lines(entity["lines"])}
      </div>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Autobuses en directo cerca</h2>
      <div class="lane-live-meta">
        <span class="lane-live-count" id="stop-live-summary">Cargando…</span>
        <span class="lane-live-updated" id="stop-live-updated"></span>
      </div>
      <div class="lane-live" id="stop-live-list"><p class="lane-note">Cargando datos…</p></div>
    </section>

    <section class="lane-block">
      <h2 class="lane-h2">Avisos de servicio</h2>
      <div class="lane-alerts" id="stop-alerts"><p class="lane-note">Cargando avisos…</p></div>
    </section>
  </main>

  <footer class="lane-site">
    Posiciones: AUCORSA GTFS Realtime (datos abiertos).
    Mapa, líneas y paradas: &copy; OpenStreetMap contributors.
  </footer>

  <script src="{glp.LEAFLET_JS}"
          integrity="{glp.LEAFLET_JS_INTEGRITY}" crossorigin=""></script>
  <script src="../boards.js" defer></script>
  <script src="../paradas.js" defer></script>
</body>
</html>
"""


def main():
    if not DATA_JSON.exists():
        raise SystemExit(
            "public/data.json not found; run scripts/refresh-gtfs.py first"
        )
    data = json.loads(DATA_JSON.read_text(encoding="utf-8"))
    entities = build_entities(data)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for stale in OUT_DIR.glob("*.html"):
        stale.unlink()
    for entity in entities:
        target = OUT_DIR / f"{entity['min_id']}.html"
        target.write_text(render_page(entity), encoding="utf-8")
    print(f"Stop pages written: {len(entities)}")


if __name__ == "__main__":
    main()
