"use strict";

// Cordoboard per-line page.
// Data: AUCORSA GTFS Realtime JSON proxied by the Worker at /api/*.
// Geometry: official GTFS static in /data.json, refreshed weekly by the
// GTFS refresh GitHub Actions workflow. No baked fallback copy.

const LANE_POLL_MS = 15000;
const LANE_ALERTS_POLL_MS = 60000;
const LANE_MOVING_MIN_MS = 1; // m/s: at or above this a bus counts as moving

// Motion tuning. The marker travels the whole poll interval, so it never
// jumps in a burst. The window keeps the projection on the same branch of the
// route: a small step back, a full step forward.
const LANE_MOTION_BACK_M = 30; // metres behind the last fix we still accept
const LANE_MOTION_FWD_M = 260; // metres ahead of the last fix we still accept
const LANE_MOTION_MAX_OFF_M = 30; // lateral offset above this keeps the anchor
const LANE_MOTION_MIN_STEP_MS = 1500; // never animate faster than this
const LANE_MOTION_MAX_STEP_MS = 30000; // never animate slower than this

// Same-origin /api first. The absolute Vercel origin is the fallback.
const LANE_API_BASES = ["", "https://cordoboard.vercel.app"];
let laneWorkingBase = -1;

const LANE_OCCUPANCY_ES = {
  EMPTY: "Vacío",
  MANY_SEATS_AVAILABLE: "Muchos asientos libres",
  FEW_SEATS_AVAILABLE: "Quedan asientos libres",
  STANDING_ROOM_ONLY: "Viajeros de pie",
  CRUSHED_STANDING_ROOM_ONLY: "Muy lleno",
  FULL: "Completo",
  NOT_ACCEPTING_PASSENGERS: "No admite viajeros",
  NOT_BOARDABLE: "No boardable",
};

const laneBody = document.body;
const laneRef = laneBody ? laneBody.dataset.ref : null;
const laneColour = laneBody ? laneBody.dataset.colour || "#666666" : "#666666";

const laneMapEl = document.getElementById("lane-map");
const laneLiveList = document.getElementById("lane-live-list");
const laneLiveSummary = document.getElementById("lane-live-summary");
const laneLiveUpdated = document.getElementById("lane-live-updated");
const laneAlerts = document.getElementById("lane-alerts");

let laneMap = null;
let laneBusLayer = null;
let laneDirections = [];
const laneMarkers = new Map();
let lanePublicRefByGtfsId = new Map(); // GTFS route_id -> public short name
let laneStopPageByStopId = new Map(); // GTFS stop id -> stop page id (cluster minimum)
let laneTimelineSignature = ""; // active pattern keys currently rendered

function laneEsc(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

async function laneFetchApi(path) {
  const order = LANE_API_BASES.map((_, i) => i);
  if (laneWorkingBase >= 0) {
    order.splice(order.indexOf(laneWorkingBase), 1);
    order.unshift(laneWorkingBase);
  }
  let lastError = null;
  for (const idx of order) {
    const base = LANE_API_BASES[idx];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(base + path, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      laneWorkingBase = idx;
      return data;
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("all API bases failed");
}

function laneMetersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

// One direction of a line is a path: the traced points in travel order with
// the running distance along them. The points come from several OSM ways, so
// the path can touch the same street twice. The distance along the path is
// what tells the two apart.
function laneBuildPath(direction) {
  if (direction.path) return direction.path;
  const points = [];
  for (const segment of direction.segments || []) {
    for (const point of segment) {
      const last = points[points.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) {
        points.push([point[0], point[1]]);
      }
    }
  }
  const cum = [0];
  for (let i = 1; i < points.length; i += 1) {
    const d = laneMetersBetween(
      points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]
    );
    cum.push(cum[i - 1] + d);
  }
  direction.path = { points, cum, length: cum[cum.length - 1] || 0 };
  return direction.path;
}

// Project a fix onto the path. Only the part of the path near the last known
// position is searched, so a route that reuses a street keeps its branch.
// A near value of null searches the whole path. Returns the distance along
// the path and the distance to the path.
function laneProjectOnPath(path, lat, lon, near) {
  const { points, cum } = path;
  if (points.length < 2) return null;
  const lo = near == null ? 0 : Math.max(0, near - LANE_MOTION_BACK_M);
  const hi = near == null
    ? cum[cum.length - 1]
    : Math.min(cum[cum.length - 1], near + LANE_MOTION_FWD_M);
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
function lanePointAt(path, along) {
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

// Nearest stop of one direction by distance to the stop point.
function laneNearestStopIndex(direction, lat, lon) {
  const stops = direction.stops || [];
  let best = -1;
  let bestDist = Infinity;
  stops.forEach((stop, i) => {
    const d = laneMetersBetween(lat, lon, stop.lat, stop.lon);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return { index: best, distance: bestDist };
}

// Track the bus against every direction of the line.
// Each direction keeps its own chain of projected positions along its path.
// The two directions of a line share the same streets, so the position alone
// cannot tell them apart. The chain can: the right direction keeps moving
// forward along its path, the wrong one sticks or runs backwards.
// Returns the direction and the position of the fix along its path.
function laneTrackDirections(entry, lat, lon) {
  if (!entry.chains) entry.chains = new Map();
  let travel = 0;
  for (const direction of laneDirections) {
    const path = laneBuildPath(direction);
    let chain = entry.chains.get(direction);
    if (!chain) {
      chain = { anchor: null, along: null, back: 0, offset: 0, maxOffset: 0, stuck: false };
      entry.chains.set(direction, chain);
    }
    const proj = laneProjectOnPath(path, lat, lon, chain.anchor);
    if (!proj) continue;
    if (chain.along != null) {
      const step = proj.along - chain.along;
      if (step < -1) chain.back += 1;
      if (step > travel) travel = step;
    }
    // A fix far from the path does not move the chain. The chain keeps its
    // place, so the next fix is searched from the same branch.
    if (proj.off <= LANE_MOTION_MAX_OFF_M) {
      chain.previous = chain.along;
      chain.along = proj.along;
      chain.anchor = proj.along;
    }
    chain.offset = proj.off;
    if (proj.off > chain.maxOffset) chain.maxOffset = proj.off;
  }
  // A chain that stops moving forward while the bus drives on is the wrong
  // path. The bus is still going, so that path is finished.
  for (const direction of laneDirections) {
    const chain = entry.chains.get(direction);
    if (!chain) continue;
    chain.stuck = travel > 20 && chain.along != null && chain.previous != null
      ? chain.along - chain.previous < 5
      : false;
  }
  let best = null;
  let bestScore = Infinity;
  for (const direction of laneDirections) {
    const chain = entry.chains.get(direction);
    if (!chain) continue;
    const score = (chain.stuck ? 1000000 : 0) +
      chain.back * 1000 +
      chain.offset * 3 +
      chain.maxOffset;
    if (score < bestScore) {
      bestScore = score;
      best = direction;
    }
  }
  if (!best) return null;
  const chain = entry.chains.get(best);
  return { direction: best, from: chain.previous, to: chain.along, offset: chain.offset };
}

// The next stop of the direction: the nearest stop, then the one after it.
function laneNextStop(direction, lat, lon) {
  const stops = direction.stops || [];
  if (!stops.length) return null;
  const near = laneNearestStopIndex(direction, lat, lon);
  const index = near.index;
  if (index < 0) return null;
  const nextIndex = index < stops.length - 1 ? index + 1 : index;
  return { stop: stops[nextIndex], index: nextIndex, total: stops.length };
}

// Below-map legend: static HTML generated into each line page. Every
// marker wears the line colour and number. The shape is the state: round
// moving, square stopped, dashed border when the feed carries no speed.
// The next-stop estimate is marked in the stops list, not on the map.
function laneWireLegend() {
  const el = document.getElementById("lane-map-legend");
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

// Fullscreen toggle: the map element itself goes fullscreen, so the
// Leaflet controls stay inside it as overlays. Browsers without the
// element Fullscreen API (iPhone Safari) get a fixed-viewport fallback.
function laneAddFullscreenControl() {
  if (!laneMapEl || !laneMap) return;
  const container = laneMapEl;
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
      laneMap.invalidateSize();
      laneMap.setView(savedView.center, savedView.zoom, { animate: false });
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
          savedView = { center: laneMap.getCenter(), zoom: laneMap.getZoom() };
        }
        scheduleRelayout();
      } else if (savedView) {
        const view = savedView;
        savedView = null;
        const restore = () => {
          laneMap.invalidateSize();
          laneMap.setView(view.center, view.zoom, { animate: false });
        };
        requestAnimationFrame(restore);
        setTimeout(restore, 150);
      } else {
        requestAnimationFrame(() => laneMap.invalidateSize());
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
  control.addTo(laneMap);
}

// Base map styles: navigation (light Esri gray canvas, low noise) is the
// default; classic is the colourful OpenStreetMap tile set. The choice is
// remembered in localStorage and shared with the dashboard.
function laneAddBaseMapStyles() {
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
  currentBase.addTo(laneMap);
  let userChoseBase = false;
  L.control.layers(
    { "Navegación": navigation, "Clásico": classic, "IGN": ign },
    null,
    { position: "topright", collapsed: true }
  ).addTo(laneMap);
  laneMap.on("baselayerchange", (e) => {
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
      if (!laneMap.getContainer().clientWidth) { armBaseWatchdog(); return; }
      advanceBase();
    }, 6000);
  }
  function advanceBase() {
    if (userChoseBase) return;
    const index = baseLayers.indexOf(currentBase);
    if (index < 0 || index >= baseLayers.length - 1) return;
    const next = baseLayers[index + 1];
    laneMap.removeLayer(currentBase);
    next.addTo(laneMap);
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
    let lastWidth = laneMap.getContainer().clientWidth;
    new ResizeObserver(() => {
      const width = laneMap.getContainer().clientWidth;
      if (width && width !== lastWidth) {
        lastWidth = width;
        laneMap.invalidateSize();
        if (tilesLoaded === 0) armBaseWatchdog();
      }
    }).observe(laneMap.getContainer());
  }
}

function laneBuildMap() {
  if (!laneMapEl || typeof L === "undefined") return;
  laneMap = L.map("lane-map").setView([37.888, -4.779], 13);
  laneAddBaseMapStyles();
  laneWireLegend();
  laneAddFullscreenControl();
  addLocateControl(laneMap);
  laneBusLayer = L.layerGroup().addTo(laneMap);
}

// Names: "01" shows as "1". Realtime peripheral buses arrive with the
// internal GTFS route_id (50=E, 51=N, 52=O1, 53=O2, 56=T, 80=RB, 18=C2),
// so the vehicle filter below maps route_id -> public short name.
const LANE_PUBLIC_OVERRIDES = { "42": "TR", "60": "N1", "66": "QM" };

function lanePublicRef(name, id) {
  const override = LANE_PUBLIC_OVERRIDES[String(id || "")];
  if (override) return override;
  const text = String(name || id || "");
  return /^\d+$/.test(text) ? String(parseInt(text, 10)) : text;
}

function laneGtfsColour(colour) {
  const text = String(colour || "").trim();
  if (!text || /^#0+$/.test(text) || /^#fff(fff)?$/i.test(text)) return "#666666";
  return text[0] === "#" ? text : "#" + text;
}

// Same clustering as scripts/generate-stop-pages.py: stops sharing a
// normalized name and within 250 m form one stop page, whose URL id is
// the smallest stop id in the cluster.
function laneNormalizeName(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function laneHaversineMeters(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dphi = ((lat2 - lat1) * Math.PI) / 180;
  const dlambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

function laneComputeStopPageById(data) {
  const served = new Set();
  for (const route of data.routes || []) {
    for (const dir of route.directions || []) {
      for (const sid of dir.stops || []) served.add(String(sid));
    }
  }
  const byName = new Map();
  for (const stop of data.stops || []) {
    if (!served.has(String(stop.id)) || !stop.name) continue;
    const key = laneNormalizeName(stop.name);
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
            laneHaversineMeters(stop.lat, stop.lon, member.lat, member.lon) <= 250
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

function laneRoutesFromGtfs(data) {
  laneStopPageByStopId = laneComputeStopPageById(data);
  const stopsById = new Map((data.stops || []).map((s) => [String(s.id), s]));
  for (const route of data.routes || []) {
    lanePublicRefByGtfsId.set(String(route.id), lanePublicRef(route.name, route.id));
  }
  const route = (data.routes || []).find(
    (r) => lanePublicRef(r.name, r.id) === String(laneRef)
  );
  if (!route || !(route.directions || []).length) return null;
  const colour = laneColour && laneColour !== "#000000"
    ? laneColour
    : laneGtfsColour(route.color);
  const adapted = route.directions.map((dir) => {
    const stops = (dir.stops || [])
      .map((id) => stopsById.get(String(id)))
      .filter(Boolean)
      .map((s) => ({ id: String(s.id), lat: s.lat, lon: s.lon, name: s.name || "", ref: "" }));
    const first = stops.length ? stops[0].name : (dir.headsign || route.long || laneRef);
    const last = stops.length ? stops[stops.length - 1].name : first;
    return {
      name: `${laneRef}: ${stops.length >= 2 ? `${first} -> ${last}` : first}`,
      colour,
      stops,
      segments: dir.points && dir.points.length >= 2 ? [dir.points] : [],
      _direction: dir.direction,
      _trips: dir.trips || 0,
      _key: `${dir.direction}:${dir.shape || ""}`,
      _stopIds: (dir.stops || []).map((id) => String(id)),
      _isMain: false,
    };
  });
  // Mark the main pattern per direction_id: most trips in the feed
  // (ties by stop count). All patterns stay for tracking; the timeline
  // always shows the mains and adds a variant list while a bus runs it.
  const bestByDirection = new Map();
  for (const item of adapted) {
    const current = bestByDirection.get(item._direction);
    if (!current || item._trips > current._trips ||
      (item._trips === current._trips && item.stops.length > current.stops.length)) {
      bestByDirection.set(item._direction, item);
    }
  }
  for (const item of adapted) item._isMain = bestByDirection.get(item._direction) === item;
  return adapted;
}

async function laneLoadRoutes() {
  try {
    const gtfsRes = await fetch("../data.json", { cache: "no-store" });
    if (!gtfsRes.ok) throw new Error("HTTP " + gtfsRes.status);
    const mine = laneRoutesFromGtfs(await gtfsRes.json());
    if (!mine || !mine.length) throw new Error("data.json has no route for this line");
    const bounds = L.latLngBounds([]);
    for (const route of mine) {
      const direction = {
        label: route.name.indexOf(": ") >= 0 ? route.name.slice(route.name.indexOf(": ") + 2) : route.name,
        colour: route.colour || laneColour,
        stops: route.stops || [],
        segments: route.segments || [],
        key: route._key || `osm:${laneDirections.length}`,
        directionId: route._direction != null ? route._direction : laneDirections.length,
        trips: route._trips || 0,
        isMainTimeline: route._isMain !== false,
        stopIds: route._stopIds || (route.stops || []).map(
          (s) => (s.nodeId != null ? String(s.nodeId) : `${s.lat},${s.lon}`)
        ),
      };
      laneDirections.push(direction);
      for (const segment of direction.segments) {
        L.polyline(segment, { color: direction.colour, weight: 4, opacity: 0.8 }).addTo(laneMap);
        bounds.extend(segment.map((point) => [point[0], point[1]]));
      }
      for (const stop of direction.stops || []) {
        L.circleMarker([stop.lat, stop.lon], {
          radius: 5,
          color: direction.colour,
          weight: 1.4,
          fillColor: "#fffdf8",
          fillOpacity: 0.95,
        })
          .bindTooltip(laneEsc((stop.name || "Parada") + (stop.ref ? " · " + stop.ref : "")), {
            direction: "top",
            offset: [0, -2],
          })
          .addTo(laneMap);
      }
    }
    if (bounds.isValid()) laneMap.fitBounds(bounds.pad(0.08));
  } catch (err) {
    console.warn("data.json unavailable", err);
    if (laneMapEl) {
      const note = document.createElement("p");
      note.className = "lane-note lane-error";
      note.innerHTML = "No se pudo cargar el trazado de la línea. " +
        '<button type="button" class="lane-retry-btn">Reintentar</button>';
      const retryBtn = note.querySelector("button");
      if (retryBtn) {
        retryBtn.addEventListener("click", () => window.location.reload());
      }
      laneMapEl.parentNode.insertBefore(note, laneMapEl);
    }
  }
}

function laneTextColour(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#fffdf8";
  const raw = [16, 8, 0].map((shift) => {
    const c = ((parseInt(m[1], 16) >> shift) & 255) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * raw[0] + 0.7152 * raw[1] + 0.0722 * raw[2];
  const contrastWithWhite = (1.0 + 0.05) / (lum + 0.05);
  if (contrastWithWhite >= 4.5) return "#fffdf8";
  return "#1a1a1a";
}

function laneBusIcon(state) {
  return L.divIcon({
    className: "",
    html: `<div class="lane-bus-marker ${state}" style="--c:${laneColour};color:${laneTextColour(laneColour)}"><span>${laneEsc(laneRef)}</span></div>`,
    iconSize: null,
    iconAnchor: [13, 13],
  });
}

function laneOccupancyText(occupancy) {
  if (!occupancy) return "Sin dato de ocupación";
  return LANE_OCCUPANCY_ES[occupancy] || String(occupancy);
}

// Timeline sections: the main pattern of each direction always shows;
// a variant pattern gets its own list only while a bus is running it.
function laneRenderTimeline(activeKeys) {
  const container = document.querySelector(".lane-directions");
  if (!container) return;
  const visible = laneDirections
    .filter((d) => d.isMainTimeline || (d.key && activeKeys.has(d.key)))
    .sort((a, b) =>
      a.directionId - b.directionId ||
      (b.isMainTimeline ? 1 : 0) - (a.isMainTimeline ? 1 : 0) ||
      b.trips - a.trips);
  container.innerHTML = visible.map((direction) => {
    const stops = direction.stops.map((stop) => {
      const code = stop.ref ? ` <span class="lane-stop-code">${laneEsc(stop.ref)}</span>` : "";
      const pageId = stop.id ? laneStopPageByStopId.get(String(stop.id)) : null;
      const nameHtml = pageId
        ? `<a href="../paradas/${pageId}?from=${encodeURIComponent(laneRef)}">${laneEsc(stop.name || "Parada")}</a>`
        : laneEsc(stop.name || "Parada");
      return `<li class="lane-stop"><span class="lane-dot"></span>` +
        `<span class="lane-stop-name">${nameHtml}</span>${code}</li>`;
    }).join("");
    return `<section class="lane-direction" data-pattern-key="${laneEsc(direction.key || "")}">` +
      `<h3 class="lane-direction-title">${laneEsc(direction.label)}</h3>` +
      `<ol class="lane-timeline">${stops}</ol></section>`;
  }).join("");
}

function laneMarkNextStops(buses) {
  document.querySelectorAll(".lane-stop.is-next-stop").forEach((li) => {
    li.classList.remove("is-next-stop");
    li.style.removeProperty("--c");
    li.removeAttribute("id");
    const tag = li.querySelector(".next-stop-tag");
    if (tag) tag.remove();
  });
  const sectionsByKey = new Map(
    [...document.querySelectorAll(".lane-direction")].map((s) => [s.dataset.patternKey, s])
  );
  const byStop = new Map();
  for (const bus of buses) {
    if (bus.patternKey == null || bus.nextIndex == null) continue;
    const key = `${bus.patternKey}:${bus.nextIndex}`;
    if (!byStop.has(key)) {
      byStop.set(key, { patternKey: bus.patternKey, stopIndex: bus.nextIndex, ids: [] });
    }
    byStop.get(key).ids.push(bus.vehicleId);
  }

  for (const { patternKey, stopIndex, ids } of byStop.values()) {
    const section = sectionsByKey.get(patternKey);
    const li = section ? section.querySelectorAll(".lane-stop")[stopIndex] : null;
    if (!li) continue;
    li.classList.add("is-next-stop");
    li.style.setProperty("--c", laneColour);
    const tag = document.createElement("span");
    tag.className = "next-stop-tag";
    tag.textContent =
      ids.length === 1
        ? `siguiente parada · Bus ${ids[0]}`
        : `siguiente parada · Buses ${ids.join(", ")}`;
    li.appendChild(tag);
  }
}

function laneRenderBuses(buses) {
  const activeKeys = new Set(buses.map((b) => b.patternKey).filter(Boolean));
  const signature = [...activeKeys].sort().join(",");
  if (signature !== laneTimelineSignature) {
    laneTimelineSignature = signature;
    laneRenderTimeline(activeKeys);
  }
  laneMarkNextStops(buses);
  if (!laneLiveList) return;
  if (!buses.length) {
    laneLiveList.innerHTML = '<p class="lane-note">No hay autobuses de esta línea en el feed ahora mismo.</p>';
    return;
  }
  const html = buses
    .map((bus) => {
      const speed =
        bus.speed == null ? "Sin dato" : `${Math.round(bus.speed * 3.6)} km/h`;
      const nextStop = bus.nextStop
        ? laneEsc(bus.nextStop.name) +
          (bus.nextStop.ref ? ` · ${laneEsc(bus.nextStop.ref)}` : "")
        : "sin estimar";
      const direction = bus.direction ? laneEsc(bus.direction) : "sentido sin estimar";
      return (
        `<article class="lane-bus${bus.moving ? " moving" : ""}">` +
        `<div class="lane-bus-head">` +
        `<span class="lane-bus-id">Bus ${laneEsc(bus.vehicleId)}</span>` +
        `<span class="lane-bus-state">${bus.moving ? "▶ En marcha" : "■ Parado"}</span>` +
        `</div>` +
        `<dl class="lane-bus-meta">` +
        `<div><dt>Velocidad</dt><dd>${laneEsc(speed)}</dd></div>` +
        `<div><dt>Ocupación</dt><dd>${laneEsc(laneOccupancyText(bus.occupancy))}</dd></div>` +
        `<div><dt>Sentido</dt><dd>${direction}</dd></div>` +
        `</dl>` +
        `<p class="lane-bus-next"><span class="lane-bus-next-label">Siguiente parada estimada</span>` +
        `<span class="lane-bus-next-value">${nextStop}</span></p>` +
        `</article>`
      );
    })
    .join("");
  laneLiveList.innerHTML = html;
}

// Move the marker to a new fix over the whole poll interval.
// When the direction route is known, the marker travels along its polyline:
// both fixes are projected onto the path and the marker slides by distance
// along the path. Without a route, or when the projection fails, the marker
// moves in a straight line over the same interval.
// The two positions along the path come from the direction tracker, so the
// marker and the tracker always agree on where the bus is.
function laneMoveMarker(entry, toLat, toLon, direction, fromAlong, toAlong, routeOffset) {
  const fromLat = entry.lat;
  const fromLon = entry.lon;
  entry.lat = toLat;
  entry.lon = toLon;
  if (entry.anim) {
    cancelAnimationFrame(entry.anim);
    entry.anim = 0;
  }

  const duration = Math.max(
    LANE_MOTION_MIN_STEP_MS,
    Math.min(LANE_MOTION_MAX_STEP_MS, LANE_POLL_MS)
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
  if (direction && fromAlong != null && toAlong != null && routeOffset <= LANE_MOTION_MAX_OFF_M) {
    path = laneBuildPath(direction);
    startAlong = fromAlong;
    endAlong = toAlong;
  }

  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    let lat;
    let lon;
    if (path) {
      const point = lanePointAt(path, startAlong + (endAlong - startAlong) * t);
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

function laneUpdateVehicles(feed) {
  const buses = [];
  const seen = new Set();
  for (const entity of feed.entity || []) {
    const vehicle = entity.vehicle;
    if (!vehicle || !vehicle.position) continue;
    const rawRef = String((vehicle.trip && vehicle.trip.routeId) || "");
    const ref = lanePublicRefByGtfsId.get(rawRef) || rawRef;
    if (ref !== String(laneRef)) continue;
    const vehicleId = String((vehicle.vehicle && vehicle.vehicle.id) || entity.id);
    const { latitude: lat, longitude: lon, speed } = vehicle.position;
    const moving = speed != null && speed >= LANE_MOVING_MIN_MS;
    seen.add(vehicleId);

    let entry = laneMarkers.get(vehicleId);
    if (!entry) {
      // bindPopup first: setPopupContent alone opens nothing on click.
      const marker = L.marker([lat, lon], {
        icon: laneBusIcon(moving ? "moving" : "stopped"),
        title: `Línea ${laneRef} · bus ${vehicleId}`,
      })
        .bindPopup("")
        .addTo(laneBusLayer);
      entry = { marker, lat, lon, anim: 0, direction: null, chains: null };
      laneMarkers.set(vehicleId, entry);
    }

    const tracked = laneTrackDirections(entry, lat, lon);
    const direction = tracked ? tracked.direction : null;
    entry.direction = direction;
    const next = direction ? laneNextStop(direction, lat, lon) : null;
    buses.push({
      vehicleId,
      lat,
      lon,
      speed: speed == null ? null : speed,
      moving,
      occupancy: vehicle.occupancyStatus || null,
      direction: direction ? direction.label : null,
      patternKey: direction ? direction.key : null,
      nextStop: next ? next.stop : null,
      nextDirIndex: direction ? laneDirections.indexOf(direction) : null,
      nextIndex: next ? next.index : null,
    });

    const speedTxt = speed == null ? "sin dato" : `${Math.round(speed * 3.6)} km/h`;
    const occ = LANE_OCCUPANCY_ES[vehicle.occupancyStatus] || vehicle.occupancyStatus || "sin dato";
    entry.marker.setPopupContent(
      `<b>Línea ${laneEsc(laneRef)}</b> · bus ${laneEsc(vehicleId)}<br>` +
      (direction ? `Sentido: ${laneEsc(direction.label)}<br>` : "") +
      `Velocidad: ${laneEsc(speedTxt)}<br>Ocupación: ${laneEsc(occ)}`
    );
    entry.marker.setIcon(laneBusIcon(moving ? "moving" : "stopped"));
    laneMoveMarker(entry, lat, lon, direction,
      tracked ? tracked.from : null, tracked ? tracked.to : null,
      tracked ? tracked.offset : null);
  }

  for (const [vehicleId, entry] of laneMarkers) {
    if (!seen.has(vehicleId)) {
      laneBusLayer.removeLayer(entry.marker);
      laneMarkers.delete(vehicleId);
    }
  }

  const movingCount = buses.filter((bus) => bus.moving).length;
  if (laneLiveSummary) {
    const statusClass = buses.length ? "lane-live-status-open" : "lane-live-status-closed";
    const statusText = buses.length ? "En servicio" : "Sin servicio";
    laneLiveSummary.innerHTML =
      `<span class="lane-live-cell"><span class="lane-live-cell-label">Estado</span><span class="lane-live-cell-value lane-live-status ${statusClass}">${statusText}</span></span>` +
      `<span class="lane-live-cell"><span class="lane-live-cell-label">En la línea</span><span class="lane-live-cell-value">${buses.length}</span></span>` +
      `<span class="lane-live-cell"><span class="lane-live-cell-label">En marcha</span><span class="lane-live-cell-value">${movingCount}</span></span>`;
  }
  laneRenderBuses(buses);
}

async function lanePollVehicles() {
  try {
    const feed = await laneFetchApi("/api/vehicleposition");
    laneUpdateVehicles(feed);
    const ts = Number(feed.header && feed.header.timestamp);
    if (laneLiveUpdated) {
      if (ts) {
        const when = new Date(ts * 1000).toLocaleTimeString("es-ES");
        const age = Math.max(0, Math.round(Date.now() / 1000 - ts));
        laneLiveUpdated.textContent = `Actualizado a las ${when} (hace ${age} s)`;
      } else {
        laneLiveUpdated.textContent = "Datos recibidos";
      }
      laneLiveUpdated.classList.remove("lane-error");
    }
    if (laneLiveSummary) {
      laneLiveSummary.classList.remove("lane-error");
    }
  } catch (err) {
    if (laneLiveSummary) {
      laneLiveSummary.textContent = "Sin conexión con la fuente de posiciones";
      laneLiveSummary.classList.add("lane-error");
    }
    if (laneLiveUpdated) {
      laneLiveUpdated.textContent = "Reintentando…";
      laneLiveUpdated.classList.add("lane-error");
    }
    if (laneLiveList && !laneLiveList.querySelector(".lane-bus")) {
      laneLiveList.innerHTML =
        '<p class="lane-note lane-error">No se pudieron cargar los autobuses de esta línea.</p>';
    }
    console.warn(err);
  }
}

function laneTranslation(node) {
  if (!node || !node.translation) return "";
  const es = node.translation.find((t) => t.language === "es") || node.translation[0];
  return es ? es.text || "" : "";
}

async function lanePollAlerts() {
  if (!laneAlerts) return;
  try {
    const feed = await laneFetchApi("/api/alert");
    const alerts = (feed.entity || [])
      .map((entity) => entity.alert)
      .filter(Boolean)
      .filter((alert) =>
        (alert.informedEntity || []).some((entity) => {
          const raw = String(entity.routeId || "");
          return (lanePublicRefByGtfsId.get(raw) || raw) === String(laneRef);
        })
      );
    if (!alerts.length) {
      laneAlerts.innerHTML = '<p class="lane-note">Sin avisos en esta línea.</p>';
      return;
    }
    const EFFECT_ES = {
      NO_SERVICE: "Sin servicio", REDUCED_SERVICE: "Servicio reducido",
      SIGNIFICANT_DELAYS: "Retrasos importantes", DETOUR: "Desvío",
      ADDITIONAL_SERVICE: "Servicio adicional", MODIFIED_SERVICE: "Servicio modificado",
      STOP_MOVED: "Parada trasladada", OTHER_EFFECT: "Incidencia", UNKNOWN_EFFECT: "Incidencia",
    };
    // Group order: alerts without suppressed stops first, then the rest
    // by ascending number of suppressed stops (feed order breaks ties).
    const parsed = alerts.map((alert, index) => {
      const body = normalizeDcToken(laneTranslation(alert.descriptionText));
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
      const title = normalizeDcToken(laneTranslation(alert.headerText)) || "Aviso de servicio";
      const effect = EFFECT_ES[alert.effect] || "";
      let html =
        `<article class="lane-alert"><div class="lane-alert-head">` +
        `<span class="lane-badge lane-alert-badge" style="background:${laneColour};color:${laneTextColour(laneColour)}">${laneEsc(laneRef)}</span>` +
        `<h3 class="lane-alert-title">${laneEsc(title)}</h3>`;
      if (effect) html += `<span class="lane-alert-effect">${laneEsc(effect)}</span>`;
      html += `</div>`;
      if (body) {
        if (!parts && body.length > 180) {
          html += `<details class="lane-alert-more"><summary>Ver detalle</summary><p class="lane-alert-text">${laneEsc(body)}</p></details>`;
        } else {
          const main = parts ? parts[1].trim() : body;
          html += `<p class="lane-alert-text">${laneEsc(main)}</p>`;
          if (stops.length) {
            // Collapsed by default: long lists would stretch some cards
            // while short ones stay half empty.
            const list =
              `<p class="lane-alert-stops-label">Paradas suprimidas</p>` +
              `<ul class="lane-alert-stops">${stops.map((s) => `<li>${laneEsc(s)}</li>`).join("")}</ul>`;
            html += `<details class="lane-alert-more"><summary>Paradas suprimidas (${stops.length})</summary>${list}</details>`;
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
    laneAlerts.innerHTML = alertsHtml;
  } catch (err) {
    laneAlerts.innerHTML =
      '<p class="lane-note lane-error">No se pudieron cargar los avisos de esta línea.</p>';
    console.warn(err);
  }
}

function laneStart() {
  laneBuildMap();
  laneLoadRoutes().then(() => {
    lanePollVehicles();
    lanePollAlerts(); // after routes load, so alert route ids map to public names
  });
  setInterval(lanePollVehicles, LANE_POLL_MS);
  setInterval(lanePollAlerts, LANE_ALERTS_POLL_MS);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", laneStart);
} else {
  laneStart();
}
