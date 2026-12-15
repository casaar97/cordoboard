"use strict";

// Cordoboard autobuses dashboard.
// Data: AUCORSA GTFS Realtime JSON proxied by the Worker at /api/*.
// Routes: official GTFS static in /data.json, refreshed weekly by the
// GTFS refresh GitHub Actions workflow. No baked fallback copy.

const POLL_MS = 12000;
const ALERTS_POLL_MS = 60000;
const MOVING_MIN_MS = 1; // m/s (3.6 km/h): below this a bus counts as stopped

// Motion tuning. The marker travels the whole poll interval, so it never
// jumps in a burst. The window keeps the projection on the same branch of the
// route: a small step back, a full step forward.
const MOTION_BACK_M = 30; // metres behind the last fix we still accept
const MOTION_FWD_M = 260; // metres ahead of the last fix we still accept
const MOTION_MAX_OFF_M = 30; // lateral offset above this keeps the anchor
const MOTION_MIN_STEP_MS = 1500; // never animate faster than this
const MOTION_MAX_STEP_MS = 30000; // never animate slower than this

// Same-origin /api on Vercel first; the absolute Vercel origin is the
// fallback if the dashboard is ever served from somewhere else.
const API_BASES = ["", "https://cordoboard.vercel.app"];
let workingApiBase = -1;

async function fetchApi(path) {
  const order = API_BASES.map((_, i) => i);
  if (workingApiBase >= 0) {
    order.splice(order.indexOf(workingApiBase), 1);
    order.unshift(workingApiBase);
  }
  let lastError = null;
  for (const idx of order) {
    const base = API_BASES[idx];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(base + path, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      workingApiBase = idx;
      return data;
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("all API bases failed");
}

const map = L.map("map").setView([37.888, -4.779], 13);

// Base map styles: navigation (light Esri gray canvas, low noise) is the
// default; classic is the colourful OpenStreetMap tile set. The choice is
// remembered in localStorage and shared with the per-line pages.
function addBaseMapStyles(mapInstance) {
  const navigationBase = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 18,
    }
  );
  const navigation = L.layerGroup([
    navigationBase,
    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      {
        attribution:
          "Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community",
        maxZoom: 18,
      }
    ),
  ]);
  const classic = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  const ign = L.tileLayer(
    "https://www.ign.es/wmts/ign-base?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=IGNBaseTodo&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg",
    {
      attribution: '&copy; <a href="https://www.ign.es">IGN</a>',
      maxZoom: 18,
    }
  );
  const baseLayers = [navigation, classic, ign];
  const baseKeys = ["navigation", "classic", "ign"];
  let saved = null;
  try { saved = localStorage.getItem("cordoboard-map-style"); } catch (err) { /* private mode */ }
  let currentBase = saved === "classic" ? classic : saved === "ign" || saved === "carto" ? ign : navigation;
  currentBase.addTo(mapInstance);
  let userChoseBase = false;
  L.control.layers(
    { "Navegación": navigation, "Clásico": classic, "IGN": ign },
    null,
    { position: "topright", collapsed: true }
  ).addTo(mapInstance);
  mapInstance.on("baselayerchange", (e) => {
    userChoseBase = true;
    currentBase = e.layer;
    armBaseWatchdog();
    try {
      localStorage.setItem(
        "cordoboard-map-style",
        e.name === "Clásico" ? "classic" : e.name === "IGN" ? "ign" : "navigation"
      );
    } catch (err) { /* private mode */ }
  });
  // Watchdog: some networks/adblockers hang tile requests instead of
  // failing them, so no tileerror ever fires and the map stays blank grey.
  // If the active base loads nothing (3 errors, or nothing within 6 s),
  // advance to the next tile provider unless the user picked this base.
  let tilesLoaded = 0;
  let tileErrors = 0;
  let watchdogTimer = null;
  function armBaseWatchdog() {
    tilesLoaded = 0;
    tileErrors = 0;
    if (watchdogTimer) clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(() => {
      if (tilesLoaded > 0) return;
      if (!mapInstance.getContainer().clientWidth) { armBaseWatchdog(); return; }
      advanceBase();
    }, 6000);
  }
  function advanceBase() {
    if (userChoseBase) return;
    const index = baseLayers.indexOf(currentBase);
    if (index < 0 || index >= baseLayers.length - 1) return;
    const next = baseLayers[index + 1];
    mapInstance.removeLayer(currentBase);
    next.addTo(mapInstance);
    currentBase = next;
    try { localStorage.setItem("cordoboard-map-style", baseKeys[index + 1]); } catch (err) { /* private mode */ }
    const inputs = document.querySelectorAll(".leaflet-control-layers-base input");
    inputs.forEach((input, i) => { input.checked = i === index + 1; });
    armBaseWatchdog();
  }
  function watchBaseTiles(layer) {
    layer.on("tileload", () => { if (layer === currentBase) tilesLoaded += 1; });
    layer.on("tileerror", () => {
      if (layer !== currentBase) return;
      tileErrors += 1;
      if (tileErrors >= 3 && tilesLoaded === 0) advanceBase();
    });
  }
  watchBaseTiles(navigationBase);
  watchBaseTiles(classic);
  watchBaseTiles(ign);
  armBaseWatchdog();
  // Maps created inside a hidden panel start at size 0; when the panel
  // shows, invalidate the stale size and re-arm the watchdog.
  if (typeof ResizeObserver !== "undefined") {
    let lastWidth = mapInstance.getContainer().clientWidth;
    new ResizeObserver(() => {
      const width = mapInstance.getContainer().clientWidth;
      if (width && width !== lastWidth) {
        lastWidth = width;
        mapInstance.invalidateSize();
        if (tilesLoaded === 0) armBaseWatchdog();
      }
    }).observe(mapInstance.getContainer());
  }
}
addBaseMapStyles(map);

// Below-map legend: static HTML in autobuses.html. The number and colour
// of a bus marker are its line. The shape is its state: round moving,
// square stopped, dashed border when the feed carries no speed.
function wireMapLegend() {
  const el = document.getElementById("map-legend");
  if (!el) return;
  const toggle = el.querySelector(".map-legend-toggle");
  if (!toggle) return;
  const setCollapsed = (collapsed) => {
    el.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
  };
  toggle.addEventListener("click", () => setCollapsed(!el.classList.contains("is-collapsed")));
  // Legends start open by default at every width; the toggle stays for
  // anyone who wants to fold them away manually.
}
wireMapLegend();

// Fullscreen toggle: the map element itself goes fullscreen, so the
// Leaflet controls stay inside it as overlays. Browsers without the
// element Fullscreen API (iPhone Safari) get a fixed-viewport fallback.
function addMapFullscreenControl(mapInstance, container) {
  if (!container) return;
  const requestFs = container.requestFullscreen || container.webkitRequestFullscreen;
  const control = L.control({ position: "bottomright" });
  control.onAdd = function () {
    const el = L.DomUtil.create("div", "map-fullscreen-control");
    el.innerHTML =
      `<button type="button" class="map-fullscreen-btn" aria-pressed="false" ` +
      `aria-label="Ver mapa a pantalla completa" title="Ver mapa a pantalla completa">` +
      `<svg class="map-fs-expand" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
      `<path d="M4 9 V4 h5 M20 9 V4 h-5 M4 15 v5 h5 M20 15 v5 h-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
      `<svg class="map-fs-compress" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" hidden>` +
      `<path d="M10 4 H4 v6 M14 4 h6 v6 M10 20 H4 v-6 M14 20 h6 v-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
      `</button>`;
    L.DomEvent.disableClickPropagation(el);
    L.DomEvent.disableScrollPropagation(el);
    const btn = el.querySelector(".map-fullscreen-btn");
    const expandIcon = el.querySelector(".map-fs-expand");
    const compressIcon = el.querySelector(".map-fs-compress");
    const pseudoClass = "is-pseudo-fullscreen";
    const isFullscreen = () =>
      document.fullscreenElement === container ||
      document.webkitFullscreenElement === container ||
      container.classList.contains(pseudoClass);
    const setPseudo = (active) => {
      container.classList.toggle(pseudoClass, active);
      document.body.classList.toggle("is-map-fullscreen", active);
    };
    // Entering fullscreen resizes the container over a transition (slow
    // on iOS). One invalidateSize at the start leaves the panes sized for
    // the old box: the view sits in a corner and cannot be navigated.
    // Keep the centre and zoom, and reapply them until the size settles.
    let savedView = null;
    const relayout = () => {
      if (!savedView) return;
      mapInstance.invalidateSize();
      mapInstance.setView(savedView.center, savedView.zoom, { animate: false });
    };
    const scheduleRelayout = () => {
      relayout();
      requestAnimationFrame(relayout);
      setTimeout(relayout, 120);
      setTimeout(relayout, 400);
    };
    const sync = () => {
      const active = isFullscreen();
      btn.setAttribute("aria-pressed", String(active));
      const label = active ? "Salir de pantalla completa" : "Ver mapa a pantalla completa";
      btn.setAttribute("aria-label", label);
      btn.title = label;
      expandIcon.hidden = active;
      compressIcon.hidden = !active;
      if (active) {
        if (!savedView) {
          savedView = { center: mapInstance.getCenter(), zoom: mapInstance.getZoom() };
        }
        scheduleRelayout();
      } else if (savedView) {
        const view = savedView;
        savedView = null;
        const restore = () => {
          mapInstance.invalidateSize();
          mapInstance.setView(view.center, view.zoom, { animate: false });
        };
        requestAnimationFrame(restore);
        setTimeout(restore, 150);
      } else {
        requestAnimationFrame(() => mapInstance.invalidateSize());
      }
    };
    window.addEventListener("resize", () => {
      if (isFullscreen()) scheduleRelayout();
    });
    btn.addEventListener("click", async () => {
      if (isFullscreen()) {
        if (document.fullscreenElement === container ||
          document.webkitFullscreenElement === container) {
          const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
          try { await exitFs.call(document); } catch (err) { console.warn("fullscreen exit failed", err); }
        } else {
          setPseudo(false);
          sync();
        }
        return;
      }
      if (requestFs) {
        try {
          await requestFs.call(container);
          return;
        } catch (err) {
          console.warn("native fullscreen unavailable, using fallback", err);
        }
      }
      setPseudo(true);
      sync();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && container.classList.contains(pseudoClass)) {
        setPseudo(false);
        sync();
      }
    });
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    sync();
    return el;
  };
  control.addTo(mapInstance);
}
addMapFullscreenControl(map, document.getElementById("map"));

const busLayer = L.layerGroup().addTo(map);
const stopsLayer = L.layerGroup();
const markers = new Map(); // vehicle id -> { marker, lat, lon, anim }
let routesByRef = new Map(); // ref -> [{ name, colour, lines, points, polylines }]
let selectedRef = null;
let lineServiceFilter = "all"; // "all" | "open" | "closed"
let lastLineAggByRef = new Map();
let selectedBusId = null; // bus whose click isolated its line, if any
let showStoppedBuses = true; // map toggle: stopped buses
let showUnknownBuses = true; // map toggle: buses with no speed data
const hiddenLineGroups = new Set(); // category labels hidden by the Líneas toggles

function isLineGroupVisible(ref) {
  return !hiddenLineGroups.has(lineGroupFor(ref).label);
}
let lastVehicles = [];

function esc(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

function refSort(a, b) {
  const n = (s) => { const m = String(s).match(/^\d+/); return m ? parseInt(m[0], 10) : 999; };
  return n(a) - n(b) || String(a).localeCompare(String(b));
}

function luminance(hex) {
  if (!hex || hex[0] !== "#" || hex.length < 7) return 0.5;
  const raw = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((ch) => {
    const c = parseInt(ch, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * raw[0] + 0.7152 * raw[1] + 0.0722 * raw[2];
}

function textColourFor(bgHex) {
  const lum = luminance(bgHex);
  const contrastWithWhite = (1.0 + 0.05) / (lum + 0.05);
  if (contrastWithWhite >= 4.5) return "#fffdf8";
  return "var(--ink)";
}

function terminalsFor(ref) {
  const routes = routesByRef.get(ref) || [];
  if (!routes.length) return "";
  // One symmetric name per line: "Fátima - Tendillas", never both directions.
  return directionLabel(routes[0].name).replace(/\s*->\s*/g, " - ");
}

function directionLabel(routeName) {
  const idx = routeName.indexOf(": ");
  return idx >= 0 ? routeName.slice(idx + 2) : routeName;
}

// Track the bus against every direction of its line.
// Each direction keeps its own chain of projected positions along its path.
// The two directions of a line share the same streets, so the position alone
// cannot tell them apart. The chain can: the right direction keeps moving
// forward along its path, the wrong one sticks or runs backwards.
// Returns the direction with the two positions the marker moves between.
function trackDirections(entry, ref, lat, lon) {
  const routes = routesByRef.get(ref) || [];
  if (!routes.length) return null;
  if (!entry.chains) entry.chains = new Map();
  let travel = 0;
  for (const route of routes) {
    const path = buildPath(route);
    let chain = entry.chains.get(route);
    if (!chain) {
      chain = { anchor: null, along: null, back: 0, offset: 0, maxOffset: 0, stuck: false };
      entry.chains.set(route, chain);
    }
    const proj = projectOnPath(path, lat, lon, chain.anchor);
    if (!proj) continue;
    if (chain.along != null) {
      const step = proj.along - chain.along;
      if (step < -1) chain.back += 1;
      if (step > travel) travel = step;
    }
    // A fix far from the path does not move the chain. The chain keeps its
    // place, so the next fix is searched from the same branch.
    if (proj.off <= MOTION_MAX_OFF_M) {
      chain.previous = chain.along;
      chain.along = proj.along;
      chain.anchor = proj.along;
    }
    chain.offset = proj.off;
    if (proj.off > chain.maxOffset) chain.maxOffset = proj.off;
  }
  // A chain that stops moving forward while the bus drives on is the wrong
  // path. The bus is still going, so that path is finished.
  for (const route of routes) {
    const chain = entry.chains.get(route);
    if (!chain) continue;
    chain.stuck = travel > 20 && chain.along != null && chain.previous != null
      ? chain.along - chain.previous < 5
      : false;
  }
  let best = null;
  let bestScore = Infinity;
  for (const route of routes) {
    const chain = entry.chains.get(route);
    if (!chain) continue;
    const score = (chain.stuck ? 1000000 : 0) +
      chain.back * 1000 +
      chain.offset * 3 +
      chain.maxOffset;
    if (score < bestScore) {
      bestScore = score;
      best = route;
    }
  }
  if (!best) return null;
  const chain = entry.chains.get(best);
  return { route: best, from: chain.previous, to: chain.along, offset: chain.offset };
}

function inferDirection(route) {
  return route ? directionLabel(route.name) : null;
}

function metersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

// One direction of a line is a path: the traced points in travel order with
// the running distance along them. The points come from several OSM ways, so
// the path can touch the same street twice. The distance along the path is
// what tells the two apart.
function buildPath(route) {
  if (route.path) return route.path;
  const points = [];
  for (const segment of route.segments || []) {
    for (const point of segment) {
      const last = points[points.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) {
        points.push([point[0], point[1]]);
      }
    }
  }
  const cum = [0];
  for (let i = 1; i < points.length; i += 1) {
    const d = metersBetween(
      points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]
    );
    cum.push(cum[i - 1] + d);
  }
  route.path = { points, cum, length: cum[cum.length - 1] || 0 };
  return route.path;
}

// Project a fix onto the path. Only the part of the path near the last known
// position is searched, so a route that reuses a street keeps its branch.
// A near value of null searches the whole path. Returns the distance along
// the path and the distance to the path.
function projectOnPath(path, lat, lon, near) {
  const { points, cum } = path;
  if (points.length < 2) return null;
  const lo = near == null ? 0 : Math.max(0, near - MOTION_BACK_M);
  const hi = near == null
    ? cum[cum.length - 1]
    : Math.min(cum[cum.length - 1], near + MOTION_FWD_M);
  let best = null;
  for (let i = 0; i < points.length - 1; i += 1) {
    if (cum[i] > hi) break;
    if (cum[i + 1] < lo) continue;
    const [aLat, aLon] = points[i];
    const [bLat, bLon] = points[i + 1];
    const kx = 111320 * Math.cos((lat * Math.PI) / 180);
    const ax = (aLon - lon) * kx;
    const ay = (aLat - lat) * 111320;
    const bx = (bLon - lon) * kx;
    const by = (bLat - lat) * 111320;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = 0;
    if (len2 > 1e-9) t = Math.max(0, Math.min(1, (-ax * dx - ay * dy) / len2));
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || off < best.off) {
      best = { off, along: cum[i] + t * (cum[i + 1] - cum[i]) };
    }
  }
  return best;
}

// The point of the path at a distance along it.
function pointAt(path, along) {
  const { points, cum } = path;
  if (points.length === 0) return null;
  if (points.length === 1) return points[0];
  const s = Math.max(0, Math.min(cum[cum.length - 1], along));
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = cum[lo + 1] - cum[lo];
  const t = span > 0 ? (s - cum[lo]) / span : 0;
  return [
    points[lo][0] + (points[lo + 1][0] - points[lo][0]) * t,
    points[lo][1] + (points[lo + 1][1] - points[lo][1]) * t,
  ];
}


function rebuildStops() {
  stopsLayer.clearLayers();
  const toggle = document.getElementById("toggle-stops");
  if (!toggle || !toggle.checked) {
    if (map.hasLayer(stopsLayer)) map.removeLayer(stopsLayer);
    return;
  }
  const routes = selectedRef
    ? (routesByRef.get(selectedRef) || [])
    : [...routesByRef.values()].flat().filter((route) => isLineGroupVisible(route.ref));
  const seen = new Map();
  for (const route of routes) {
    for (const stop of route.stops || []) {
      seen.set(`${stop.lat},${stop.lon}`, stop);
    }
  }
  for (const stop of seen.values()) {
    const marker = L.circleMarker([stop.lat, stop.lon], {
      radius: selectedRef ? 4.5 : 3,
      color: selectedRef ? "#b34a24" : "#12594f",
      weight: 1.2,
      fillColor: "#fffdf8",
      fillOpacity: 0.95,
    }).bindTooltip(esc(stop.name || "Parada"), { direction: "top", offset: [0, -2] });
    const pageId = stop.id ? stopPageByStopId.get(String(stop.id)) : null;
    if (pageId) {
      marker.bindPopup(
        `${esc(stop.name || "Parada")}<br><a href="paradas/${pageId}">Ver parada</a>`
      );
    }
    marker.addTo(stopsLayer);
  }
  if (!map.hasLayer(stopsLayer)) stopsLayer.addTo(map);
}

function routeColour(ref) {
  const routes = routesByRef.get(ref) || [];
  return routes.length ? routes[0].colour : "#666666";
}

function applyRouteStyles() {
  for (const [ref, routes] of routesByRef) {
    const groupVisible = isLineGroupVisible(ref);
    for (const route of routes) {
      for (const line of route.polylines) {
        if (!groupVisible) {
          if (map.hasLayer(line)) map.removeLayer(line);
          continue;
        }
        if (!map.hasLayer(line)) map.addLayer(line);
        if (!selectedRef) line.setStyle({ weight: 3, opacity: 0.55 });
        else if (ref === selectedRef) line.setStyle({ weight: 5, opacity: 0.95 });
        else line.setStyle({ weight: 3, opacity: 0.07 });
      }
    }
  }
  document.getElementById("clear-selection").hidden = !selectedRef;
  document.querySelectorAll("#lines-body .line-row").forEach((el) => {
    el.classList.toggle("selected", el.dataset.ref === selectedRef);
    el.setAttribute("aria-pressed", el.dataset.ref === selectedRef ? "true" : "false");
  });
  for (const entry of markers.values()) {
    const marker = entry.marker;
    const ref = marker._cordoboardRef;
    const state = entry.data ? entry.data.state : null;
    const visible = isLineGroupVisible(ref) &&
      !(state === "stopped" && !showStoppedBuses) &&
      !(state === "unknown" && !showUnknownBuses);
    if (visible) {
      if (!busLayer.hasLayer(marker)) busLayer.addLayer(marker);
      marker.setOpacity(!selectedRef || ref === selectedRef ? 1 : 0.25);
    } else {
      if (marker.isPopupOpen && marker.isPopupOpen()) marker.closePopup();
      if (busLayer.hasLayer(marker)) busLayer.removeLayer(marker);
    }
  }
  rebuildStops();
}

function showLineToast(text) {
  const el = document.getElementById("line-toast");
  if (!el) return;
  el.textContent = text;
  el.classList.add("visible");
  if (el._hideTimer) clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => {
    el.classList.remove("visible");
  }, 2500);
}

function selectRef(ref) {
  selectedRef = ref;
  if (!ref) selectedBusId = null;
  applyRouteStyles();
  if (ref) {
    const bounds = L.latLngBounds([]);
    for (const route of routesByRef.get(ref) || []) {
      for (const line of route.polylines) bounds.extend(line.getBounds());
    }
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.05));
    showLineToast("Mostrando línea " + ref + " en el mapa superior");
    // On mobile the list sits far from the map: bring the folded map
    // into view so the isolation is actually seen taking effect.
    const mapEl = document.getElementById("map");
    if (mapEl) {
      const rect = mapEl.getBoundingClientRect();
      const visible =
        rect.bottom > 0 && rect.top < window.innerHeight &&
        rect.right > 0 && rect.left < window.innerWidth;
      if (!visible) mapEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } else {
    showLineToast("Mostrando todas las líneas");
  }
}

// Clicking empty map clears the line isolation. Clicks on interactive
// layers (bus markers, route lines, stops), popups and controls are
// handled by those layers, so they never count as empty-map clicks.
map.on("click", (e) => {
  if (!selectedRef) return;
  const target = e.originalEvent && e.originalEvent.target;
  if (target && target.closest &&
    target.closest(".leaflet-interactive,.leaflet-popup,.leaflet-control")) return;
  selectRef(null);
});

// GTFS route_id -> public short name. Urban realtime ids already are the
// public number; peripheral lines arrive with internal numeric ids (18=C2,
// 50=E, 51=N, 52=O1, 53=O2, 56=T, 80=RB). Names: "01" shows as "1".
let publicRefByGtfsId = new Map();
let stopPageByStopId = new Map(); // GTFS stop id -> stop page id (cluster minimum)

// GTFS short names for these routes lag the public codes AUCORSA uses
// on its website and on the buses: 42=TR, 60=N1, 66=QM.
const PUBLIC_NAME_OVERRIDES = { "42": "TR", "60": "N1", "66": "QM" };

function publicRefFor(name, id) {
  const override = PUBLIC_NAME_OVERRIDES[String(id || "")];
  if (override) return override;
  const text = String(name || id || "");
  return /^\d+$/.test(text) ? String(parseInt(text, 10)) : text;
}

function gtfsColour(colour) {
  const text = String(colour || "").trim();
  if (!text || /^#0+$/.test(text) || /^#fff(fff)?$/i.test(text)) return "#666666";
  return text[0] === "#" ? text : "#" + text;
}

// Same clustering as scripts/generate-stop-pages.py and boards.js:
// stops sharing a normalized name and within 250 m form one stop page,
// whose URL id is the smallest stop id in the cluster.
function dashNormalizeName(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function dashHaversineMeters(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dphi = ((lat2 - lat1) * Math.PI) / 180;
  const dlambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

function computeStopPageById(data) {
  const served = new Set();
  for (const route of data.routes || []) {
    for (const dir of route.directions || []) {
      for (const sid of dir.stops || []) served.add(String(sid));
    }
  }
  const byName = new Map();
  for (const stop of data.stops || []) {
    if (!served.has(String(stop.id)) || !stop.name) continue;
    const key = dashNormalizeName(stop.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(stop);
  }
  const pages = new Map();
  for (const group of byName.values()) {
    const sorted = [...group].sort((a, b) => Number(a.id) - Number(b.id));
    const clusters = [];
    for (const stop of sorted) {
      const cluster = clusters.find((candidate) =>
        candidate.some(
          (member) =>
            dashHaversineMeters(stop.lat, stop.lon, member.lat, member.lon) <= 250
        )
      );
      if (cluster) cluster.push(stop);
      else clusters.push([stop]);
    }
    for (const cluster of clusters) {
      const pageId = String(cluster[0].id);
      for (const stop of cluster) pages.set(String(stop.id), pageId);
    }
  }
  return pages;
}

function routesFromGtfs(data) {
  stopPageByStopId = computeStopPageById(data);
  const stopsById = new Map((data.stops || []).map((s) => [String(s.id), s]));
  const routes = [];
  for (const gtfsRoute of data.routes || []) {
    const directions = gtfsRoute.directions || [];
    if (!directions.length) continue;
    const ref = publicRefFor(gtfsRoute.name, gtfsRoute.id);
    publicRefByGtfsId.set(String(gtfsRoute.id), ref);
    const colour = gtfsColour(gtfsRoute.color);
    for (const dir of directions) {
      const stops = (dir.stops || [])
        .map((id) => stopsById.get(String(id)))
        .filter(Boolean)
        .map((s) => ({ id: String(s.id), lat: s.lat, lon: s.lon, name: s.name || "", ref: "" }));
      const first = stops.length ? stops[0].name : (dir.headsign || gtfsRoute.long || ref);
      const last = stops.length ? stops[stops.length - 1].name : first;
      routes.push({
        ref,
        gtfsId: String(gtfsRoute.id),
        name: `${ref}: ${stops.length >= 2 ? `${first} -> ${last}` : first}`,
        colour,
        segments: dir.points && dir.points.length >= 2 ? [dir.points] : [],
        stops,
      });
    }
  }
  return routes;
}

async function loadRoutes() {
  let routes = null;
  try {
    const res = await fetch("data.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    routes = routesFromGtfs(await res.json());
    if (!routes.length) throw new Error("data.json has no routes");
  } catch (err) {
    console.warn("data.json unavailable", err);
    return;
  }
  for (const route of routes) {
    route.polylines = (route.segments || []).map((segment) =>
        L.polyline(segment, { color: route.colour, weight: 3, opacity: 0.55 })
          .addTo(map)
          .on("click", (e) => {
            if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
            selectRef(route.ref === selectedRef ? null : route.ref);
          })
      );
    if (!routesByRef.has(route.ref)) routesByRef.set(route.ref, []);
    routesByRef.get(route.ref).push(route);
  }
}

function busIcon(ref, state) {
  const colour = routeColour(ref);
  const textCol = textColourFor(colour);
  return L.divIcon({
    className: "",
    html: `<div class="bus-marker ${state}" style="--c:${colour};--tc:${textCol}"><span>${esc(ref)}</span></div>`,
    iconSize: null,
    iconAnchor: [13, 13],
  });
}

// Move the marker to a new fix over the whole poll interval.
// When the direction route is known, the marker travels along its polyline:
// both fixes are projected onto the path and the marker slides by distance
// along the path. Without a route, or when the projection fails, the marker
// moves in a straight line over the same interval.
// The two positions along the path come from the direction tracker, so the
// marker and the tracker always agree on where the bus is.
function moveMarker(entry, toLat, toLon, route, fromAlong, toAlong, routeOffset) {
  const fromLat = entry.lat;
  const fromLon = entry.lon;
  entry.lat = toLat;
  entry.lon = toLon;
  if (entry.anim) {
    cancelAnimationFrame(entry.anim);
    entry.anim = 0;
  }

  const duration = Math.max(
    MOTION_MIN_STEP_MS,
    Math.min(MOTION_MAX_STEP_MS, POLL_MS)
  );
  const start = performance.now();

  // Try to move along the route polyline.
  // The first fix has no previous position on the path. A route can reuse a
  // street, so the nearest point of the path is not enough to tell the
  // branches apart. The first move goes in a straight line.
  // A fix that sits far from the route also goes in a straight line: the
  // route does not know where the bus is there.
  let path = null;
  let startAlong = null;
  let endAlong = null;
  if (route && fromAlong != null && toAlong != null && routeOffset <= MOTION_MAX_OFF_M) {
    path = buildPath(route);
    startAlong = fromAlong;
    endAlong = toAlong;
  }

  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    let lat;
    let lon;
    if (path) {
      const point = pointAt(path, startAlong + (endAlong - startAlong) * t);
      lat = point[0];
      lon = point[1];
    } else {
      lat = fromLat + (toLat - fromLat) * t;
      lon = fromLon + (toLon - fromLon) * t;
    }
    entry.marker.setLatLng([lat, lon]);
    // Keep an open popup on the bus while it travels between fixes.
    const popup = entry.marker.getPopup && entry.marker.getPopup();
    if (popup && entry.marker.isPopupOpen()) popup.setLatLng([lat, lon]);
    if (t < 1) entry.anim = requestAnimationFrame(step);
    else entry.anim = 0;
  };
  entry.anim = requestAnimationFrame(step);
}

const OCCUPANCY_ES = {
  EMPTY: "Vacío",
  MANY_SEATS_AVAILABLE: "Muchos asientos libres",
  FEW_SEATS_AVAILABLE: "Quedan asientos libres",
  STANDING_ROOM_ONLY: "Viajeros de pie",
  CRUSHED_STANDING_ROOM_ONLY: "Muy lleno",
  FULL: "Completo",
  NOT_ACCEPTING_PASSENGERS: "No admite viajeros",
  NOT_BOARDABLE: "No boardable",
};

function vehicleState(vehicle) {
  const speed = vehicle.position && vehicle.position.speed;
  if (speed == null) return "unknown";
  return speed >= MOVING_MIN_MS ? "moving" : "stopped";
}

// Sidebar groups, following AUCORSA's own classification. Anything not
// listed here (a feed-only ref) falls into the last group.
const LINE_GROUPS = [
  {
    label: "Urbanas",
    refs: new Set([
      "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14",
      "C2", "46",
    ]),
  },
  {
    label: "Periféricas",
    refs: new Set(["O1", "O2", "E", "N", "T", "RB", "76", "N1"]),
  },
  {
    label: "Polígonos",
    refs: new Set(["TR", "QM"]),
  },
  {
    label: "Especiales y refuerzos",
    refs: new Set([
      "71", "72", "73", "74", "75", "78", "33", "41", "49", "55", "59", "47", "101",
    ]),
  },
];

function lineGroupFor(ref) {
  return LINE_GROUPS.find((g) => g.refs.has(ref)) || { label: "Otras líneas" };
}

function updateVehicles(feed) {
  const seen = new Set();
  const byLine = new Map();
  for (const ref of routesByRef.keys()) byLine.set(ref, { total: 0, moving: 0 });
  lastVehicles = [];

  for (const entity of feed.entity || []) {
    const vehicle = entity.vehicle;
    if (!vehicle || !vehicle.position) continue;
    const rawRef = String((vehicle.trip && vehicle.trip.routeId) || "?");
    const ref = publicRefByGtfsId.get(rawRef) || rawRef;
    const vehicleId = String((vehicle.vehicle && vehicle.vehicle.id) || entity.id);
    const { latitude: lat, longitude: lon, speed } = vehicle.position;
    const state = vehicleState(vehicle);
    const moving = state === "moving";
    lastVehicles.push({ ref, vehicleId, lat, lon, speed, state });
    seen.add(vehicleId);

    if (!byLine.has(ref)) byLine.set(ref, { total: 0, moving: 0 });
    const agg = byLine.get(ref);
    agg.total += 1;
    if (moving) agg.moving += 1;

    let entry = markers.get(vehicleId);
    if (!entry) {
      // bindPopup first: setPopupContent alone opens nothing on click.
      const marker = L.marker([lat, lon], {
        icon: busIcon(ref, state),
        title: `Línea ${ref} · bus ${vehicleId}`,
      })
        .bindPopup("")
        .on("click", () => {
          // Clicking a bus isolates its line. Clicking the same bus again
          // clears the isolation. The popup toggle runs alongside this.
          const current = markers.get(vehicleId);
          const refNow = current && current.data ? current.data.ref : ref;
          if (selectedRef === refNow && selectedBusId === vehicleId) {
            selectRef(null);
          } else {
            if (selectedRef !== refNow) selectRef(refNow);
            selectedBusId = vehicleId;
          }
        })
        .addTo(busLayer);
      entry = { marker, lat, lon, anim: 0, route: null, chains: null, data: null };
      markers.set(vehicleId, entry);
    }
    entry.data = { ref, vehicleId, lat, lon, speed, state, occupancy: vehicle.occupancyStatus || null };
    entry.marker._cordoboardRef = ref;
    entry.marker.setIcon(busIcon(ref, state));
    const tracked = trackDirections(entry, ref, lat, lon);
    const route = tracked ? tracked.route : null;
    entry.route = route;
    entry.data.route = route;
    moveMarker(entry, lat, lon, route,
      tracked ? tracked.from : null, tracked ? tracked.to : null,
      tracked ? tracked.offset : null);

    const direction = inferDirection(route);
    const speedTxt = speed == null ? "sin dato" : `${Math.round(speed * 3.6)} km/h`;
    const occ = OCCUPANCY_ES[vehicle.occupancyStatus] || vehicle.occupancyStatus || "sin dato";
    entry.marker.setPopupContent(
      `<b>Línea ${esc(ref)}</b> · bus ${esc(vehicleId)}<br>` +
      (direction ? `Sentido: ${esc(direction)}<br>` : "") +
      `Velocidad: ${speedTxt}<br>Ocupación: ${esc(occ)}`
    );
  }

  for (const [vehicleId, entry] of markers) {
    if (!seen.has(vehicleId)) {
      busLayer.removeLayer(entry.marker);
      markers.delete(vehicleId);
      if (selectedBusId === vehicleId) selectedBusId = null;
    }
  }

  const total = lastVehicles.length;
  const moving = lastVehicles.filter((v) => v.state === "moving").length;
  const stopped = lastVehicles.filter((v) => v.state === "stopped").length;
  document.getElementById("st-total").textContent = total;
  document.getElementById("st-moving").textContent = moving;
  document.getElementById("st-stopped").textContent = stopped;
  document.getElementById("st-lines").textContent =
    [...byLine.values()].filter((agg) => agg.total > 0).length;

  lastLineAggByRef = byLine;
  renderLinesList(byLine);
}

function renderLinesList(byLine) {
  const container = document.getElementById("lines-body");
  const emptyEl = document.getElementById("lines-empty");
  container.innerHTML = "";
  const refs = [...byLine.keys()].filter((ref) => {
    if (lineServiceFilter === "open") return byLine.get(ref).total > 0;
    if (lineServiceFilter === "closed") return byLine.get(ref).total === 0;
    return true;
  });
  if (emptyEl) {
    emptyEl.hidden = refs.length > 0;
    if (!refs.length) {
      emptyEl.textContent =
        lineServiceFilter === "open"
          ? "Ninguna línea en servicio ahora mismo."
          : lineServiceFilter === "closed"
            ? "Todas las líneas están en servicio ahora mismo."
            : "Sin líneas activas ahora mismo.";
    }
  }
  const groupedRefs = new Map();
  for (const ref of refs) {
    const label = lineGroupFor(ref).label;
    if (!groupedRefs.has(label)) groupedRefs.set(label, []);
    groupedRefs.get(label).push(ref);
  }
  const groupOrder = [...LINE_GROUPS.map((g) => g.label), "Otras líneas"]
    .filter((label) => groupedRefs.has(label));
  for (const groupLabel of groupOrder) {
    const heading = document.createElement("div");
    heading.className = "line-group-title";
    heading.textContent = groupLabel;
    container.appendChild(heading);
    for (const ref of groupedRefs.get(groupLabel).sort(refSort)) {
    const agg = byLine.get(ref);
    const colour = routeColour(ref);
    const textCol = textColourFor(colour);
    const terminals = terminalsFor(ref);
    const row = document.createElement("div");
    row.className = "line-row" + (ref === selectedRef ? " selected" : "");
    row.dataset.ref = ref;
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-pressed", ref === selectedRef ? "true" : "false");
    row.setAttribute("aria-label", `Línea ${ref}: ${agg.total} autobuses, ${agg.moving} en marcha`);
    let inner =
      `<span class="line-chip" style="background:${esc(colour)};color:${textCol}">${esc(ref)}</span>` +
      `<div class="line-info">`;
    if (terminals) inner += `<div class="line-terminals">${esc(terminals)}</div>`;
    inner += `<div class="line-state ${agg.total > 0 ? "open" : "closed"}">${agg.total > 0 ? "●" : "◌"} ${agg.total > 0 ? "En servicio" : "Sin servicio"}${agg.total > 0 ? `<span class="line-state-count"> · ${agg.total} ${agg.total === 1 ? "bus" : "buses"}</span>` : ""}</div>`;
    inner += `</div>` +
      `<a class="line-view-btn" href="autobuses/${esc(ref)}" aria-label="Ver página de la línea ${esc(ref)}" style="background:${esc(colour)};color:${textCol}">Ver línea</a>`;
    row.innerHTML = inner;
    row.querySelectorAll(".line-view-btn").forEach((el) =>
      el.addEventListener("click", (e) => e.stopPropagation())
    );
    row.addEventListener("click", () => selectRef(ref === selectedRef ? null : ref));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectRef(ref === selectedRef ? null : ref); }
    });
    container.appendChild(row);
    }
  }
  applyRouteStyles();
}

async function pollVehicles() {
  const el = document.getElementById("st-updated");
  try {
    const feed = await fetchApi("/api/vehicleposition");
    updateVehicles(feed);
    const ts = Number(feed.header && feed.header.timestamp);
    if (ts) {
      const when = new Date(ts * 1000).toLocaleTimeString("es-ES");
      const age = Math.max(0, Math.round(Date.now() / 1000 - ts));
      el.textContent = `Actualizado a las ${when} (hace ${age} s)`;
    } else {
      el.textContent = "Datos recibidos";
    }
    el.classList.remove("error");
  } catch (err) {
    el.textContent = "Sin conexión con la fuente. Reintentando…";
    el.classList.add("error");
    console.warn(err);
  }
}

function translationText(node) {
  if (!node || !node.translation) return "";
  const es = node.translation.find((t) => t.language === "es") || node.translation[0];
  return es ? es.text || "" : "";
}

let alertsLastOk = true;

async function pollAlerts() {
  const list = document.getElementById("alerts-list");
  try {
    const feed = await fetchApi("/api/alert");
    const alerts = (feed.entity || []).map((e) => e.alert).filter(Boolean);
    if (!alerts.length) {
      list.innerHTML = `<p class="note">Sin avisos activos.</p>`;
    } else {
      const EFFECT_ES = {
        NO_SERVICE: "Sin servicio", REDUCED_SERVICE: "Servicio reducido",
        SIGNIFICANT_DELAYS: "Retrasos importantes", DETOUR: "Desvío",
        ADDITIONAL_SERVICE: "Servicio adicional", MODIFIED_SERVICE: "Servicio modificado",
        STOP_MOVED: "Parada trasladada", OTHER_EFFECT: "Incidencia", UNKNOWN_EFFECT: "Incidencia",
      };
      // Group order: alerts without suppressed stops first, then the
      // rest by ascending number of suppressed stops (feed order breaks ties).
      const parsed = alerts.map((alert, index) => {
        const body = translationText(alert.descriptionText);
        const parts = body ? body.match(/^(.*?)(?:\s*-\s*)?Paradas suprimidas:\s*(.+)$/is) : null;
        const stops = parts
          ? parts[2].split(",").map((s) => s.trim()).filter(Boolean)
          : [];
        return { alert, index, body, parts, stops };
      });
      const withoutStops = parsed.filter((p) => !p.stops.length);
      const withStops = parsed
        .filter((p) => p.stops.length)
        .sort((a, b) => a.stops.length - b.stops.length || a.index - b.index);
      const renderAlert = ({ alert, body, parts, stops }) => {
        const title = translationText(alert.headerText) || "Aviso de servicio";
        const routeEntity = (alert.informedEntity || []).find((e) => e.routeId);
        const rawRouteId = routeEntity ? String(routeEntity.routeId) : "";
        const routeId = publicRefByGtfsId.get(rawRouteId) || rawRouteId;
        const effect = EFFECT_ES[alert.effect] || "";
        let html = `<article class="alert-card"><div class="alert-head">`;
        if (routeId) {
          html += `<span class="alert-route-chip" style="background:${esc(routeColour(routeId))};color:${textColourFor(routeColour(routeId))}">${esc(routeId)}</span>`;
        }
        html += `<b class="alert-title">${esc(title)}</b>`;
        if (effect) html += `<span class="alert-effect">${esc(effect)}</span>`;
        html += `</div>`;
        if (body) {
          if (!parts && body.length > 180) {
            html += `<details class="alert-more"><summary>Ver detalle</summary><p class="alert-desc">${esc(body)}</p></details>`;
          } else {
            const main = parts ? parts[1].trim() : body;
            html += `<p class="alert-desc">${esc(main)}</p>`;
            if (stops.length) {
              // Collapsed by default: long lists would stretch some cards
              // in the alerts grid while short ones stay half empty.
              const list =
                `<p class="alert-stops-label">Paradas suprimidas</p>` +
                `<ul class="alert-stops">${stops.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`;
              html += `<details class="alert-more"><summary>Paradas suprimidas (${stops.length})</summary>${list}</details>`;
            }
          }
        }
        return html + `</article>`;
      };
      let alertsHtml = "";
      if (withoutStops.length) {
        alertsHtml += `<div class="alert-group-title">Sin paradas suprimidas</div>` +
          withoutStops.map(renderAlert).join("");
      }
      if (withStops.length) {
        alertsHtml += `<div class="alert-group-title">Con paradas suprimidas</div>` +
          withStops.map(renderAlert).join("");
      }
      list.innerHTML = alertsHtml;
    }
    alertsLastOk = true;
  } catch (err) {
    alertsLastOk = false;
    list.innerHTML = `<p class="note lane-error">No se pudieron cargar los avisos.</p>`;
    console.warn(err);
  }
}

function syncToggleStates() {
  const paradas = document.getElementById("toggle-stops");
  const paradasText = document.getElementById("paradas-state-text");
  if (paradas && paradasText) {
    paradasText.textContent = paradas.checked ? "Mostrar paradas" : "No mostrar paradas";
  }
  const pairs = [
    ["toggle-stopped-buses", "stopped-state-text"],
    ["toggle-unknown-buses", "unknown-state-text"],
    ["toggle-group-urbanas", "urbanas-state-text"],
    ["toggle-group-perifericas", "perifericas-state-text"],
    ["toggle-group-poligonos", "poligonos-state-text"],
    ["toggle-group-especiales", "especiales-state-text"],
  ];
  for (const [inputId, textId] of pairs) {
    const input = document.getElementById(inputId);
    const text = document.getElementById(textId);
    if (input && text) text.textContent = input.checked ? "Mostrar" : "No mostrar";
  }
}

document.querySelectorAll(".line-service-btn").forEach((button) => {
  button.addEventListener("click", () => {
    lineServiceFilter = button.dataset.serviceFilter || "all";
    document.querySelectorAll(".line-service-btn").forEach((other) => {
      const active = other === button;
      other.classList.toggle("is-active", active);
      other.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (lastLineAggByRef.size) renderLinesList(lastLineAggByRef);
  });
});
document.getElementById("clear-selection").addEventListener("click", () => selectRef(null));
document.getElementById("toggle-stops").addEventListener("change", () => {
  rebuildStops();
  syncToggleStates();
});
document.getElementById("toggle-stopped-buses").addEventListener("change", (e) => {
  showStoppedBuses = e.target.checked;
  syncToggleStates();
  applyRouteStyles();
});
document.getElementById("toggle-unknown-buses").addEventListener("change", (e) => {
  showUnknownBuses = e.target.checked;
  syncToggleStates();
  applyRouteStyles();
});
document.querySelectorAll("[data-line-group]").forEach((input) => {
  input.addEventListener("change", () => {
    const label = input.dataset.lineGroup;
    if (input.checked) hiddenLineGroups.delete(label);
    else hiddenLineGroups.add(label);
    syncToggleStates();
    if (!input.checked && selectedRef && lineGroupFor(selectedRef).label === label) {
      selectRef(null);
    } else {
      applyRouteStyles();
    }
  });
});
syncToggleStates();

loadRoutes().then(() => {
  applyRouteStyles();
  pollVehicles();
  pollAlerts(); // after routes load, so alert route ids map to public names
});
setInterval(pollVehicles, POLL_MS);
setInterval(pollAlerts, ALERTS_POLL_MS);
