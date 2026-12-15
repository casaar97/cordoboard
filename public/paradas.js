"use strict";

// Cordoboard stop page.
// Data: official GTFS static in /data.json (weekly GitHub Actions refresh)
// plus AUCORSA GTFS Realtime JSON proxied by /api/*. The page shows the
// main pattern of every line serving this stop, the nearest live buses
// of those lines by straight-line distance, and their service alerts.
// Arrival estimates are orientative only: remaining distance along the
// route pattern divided by the bus speed (recent moving average when
// currently stopped), with no allowance for further stops or traffic.

const STOP_POLL_MS = 15000;
const STOP_ALERTS_POLL_MS = 60000;
const STOP_MOVING_MIN_MS = 1; // m/s (3.6 km/h): below this a bus counts as stopped
const STOP_LIVE_LIMIT = 12;

const STOP_API_BASES = ["", "https://cordoboard.vercel.app"];
let stopWorkingBase = -1;

const STOP_OCCUPANCY_ES = {
  EMPTY: "Vacío",
  MANY_SEATS_AVAILABLE: "Muchos asientos libres",
  FEW_SEATS_AVAILABLE: "Quedan asientos libres",
  STANDING_ROOM_ONLY: "Viajeros de pie",
  CRUSHED_STANDING_ROOM_ONLY: "Muy lleno",
  FULL: "Completo",
  NOT_ACCEPTING_PASSENGERS: "No admite viajeros",
  NOT_BOARDABLE: "No boardable",
};

const stopBody = document.body;
const stopIds = stopBody && stopBody.dataset.stopIds
  ? stopBody.dataset.stopIds.split(",").map((id) => id.trim()).filter(Boolean)
  : [];
const stopName = stopBody ? stopBody.dataset.stopName || "" : "";

const stopMapEl = document.getElementById("stop-map");
const stopLiveList = document.getElementById("stop-live-list");
const stopLiveSummary = document.getElementById("stop-live-summary");
const stopLiveUpdated = document.getElementById("stop-live-updated");
const stopAlertsEl = document.getElementById("stop-alerts");

let stopMap = null;
let stopRouteLayer = null;
let stopMarkerLayer = null;
let stopBusLayer = null;
let stopPoints = []; // [{id, lat, lon, name}]
let servingRefs = new Set();
let routeInfoByRef = new Map(); // public ref -> {gtfsId, colour, name}
let stopPatternsByRef = new Map(); // public ref -> [{points, cum, stopAlong}]
let publicRefByGtfsId = new Map();
const stopBusMarkers = new Map();
const stopPrevDistanceByVehicle = new Map(); // vehicleId -> last distance to this stop
const stopSpeedHistoryByVehicle = new Map(); // vehicleId -> recent moving speeds (m/s)

function stopEsc(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

// Back link respects where the visitor came from: a line page (explicit
// ?from=<ref> on timeline links, or a same-origin Referer to a line
// page) sends it back to that line; anything else keeps the dashboard.
(function stopApplyBackLink() {
  const backEl = document.getElementById("stop-back");
  if (!backEl) return;
  let ref = null;
  try {
    const from = new URLSearchParams(location.search).get("from");
    if (from && /^[A-Za-z0-9]+$/.test(from)) {
      ref = from;
    } else if (document.referrer) {
      const referrerUrl = new URL(document.referrer);
      if (referrerUrl.origin === location.origin) {
        const match = referrerUrl.pathname.match(/\/autobuses\/([^/]+?)(?:\.html)?$/);
        if (match) ref = decodeURIComponent(match[1]);
      }
    }
  } catch (err) { /* keep the default dashboard back link */ }
  if (ref) {
    backEl.href = `../autobuses/${encodeURIComponent(ref)}`;
    backEl.innerHTML = `&#8592; Volver a la línea ${stopEsc(ref)}`;
  }
})();

async function stopFetchApi(path) {
  const order = STOP_API_BASES.map((_, i) => i);
  if (stopWorkingBase >= 0) {
    order.splice(order.indexOf(stopWorkingBase), 1);
    order.unshift(stopWorkingBase);
  }
  let lastError = null;
  for (const idx of order) {
    const base = STOP_API_BASES[idx];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(base + path, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      stopWorkingBase = idx;
      return data;
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("all API bases failed");
}

function stopMetersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

function stopFormatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 })} km`;
}

const STOP_PUBLIC_OVERRIDES = { "42": "TR", "60": "N1", "66": "QM" };

function stopPublicRef(name, id) {
  const override = STOP_PUBLIC_OVERRIDES[String(id || "")];
  if (override) return override;
  const text = String(name || id || "");
  return /^\d+$/.test(text) ? String(parseInt(text, 10)) : text;
}

function stopGtfsColour(colour) {
  const text = String(colour || "").trim();
  if (!text || /^#0+$/.test(text) || /^#fff(fff)?$/i.test(text)) return "#666666";
  return text[0] === "#" ? text : "#" + text;
}

function stopTextColour(colour) {
  const m = String(colour || "").match(/^#([0-9a-f]{6})$/i);
  if (!m) return "#fffdf8";
  const raw = [16, 8, 0].map((shift) => {
    const c = ((parseInt(m[1], 16) >> shift) & 255) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * raw[0] + 0.7152 * raw[1] + 0.0722 * raw[2];
  return (1.0 + 0.05) / (lum + 0.05) >= 4.5 ? "#fffdf8" : "#1a1a1a";
}

function stopLineNameFromLong(long) {
  const text = String(long || "").trim();
  const match = text.match(/^L[0-9A-Za-z-]*:\s*(.+)$/);
  const candidate = (match ? match[1] : text).trim();
  return candidate && !/^\d+$/.test(candidate) ? candidate : "";
}

function stopOccupancyText(occupancy) {
  if (!occupancy) return "Sin dato de ocupación";
  return STOP_OCCUPANCY_ES[occupancy] || String(occupancy);
}

// Base maps: navigation (Esri light grey) by default, classic (OSM) and
// IGN as fallbacks. A watchdog advances to the next provider when the
// active base loads nothing (errors, or nothing within 6 s), unless the
// user picked the base this session. Shared localStorage preference.
function stopAddBaseStyles(mapInstance) {
  const navigationBase = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 18 }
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

function stopBuildMap() {
  if (!stopMapEl || typeof L === "undefined") return;
  stopMap = L.map("stop-map").setView([37.888, -4.779], 13);
  stopAddBaseStyles(stopMap);
  addLocateControl(stopMap);
  stopRouteLayer = L.layerGroup().addTo(stopMap);
  stopMarkerLayer = L.layerGroup().addTo(stopMap);
  stopBusLayer = L.layerGroup().addTo(stopMap);
}

function stopBuildPattern(points) {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += stopMetersBetween(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
    cum.push(total);
  }
  return { points, cum, stopAlongList: [] };
}

function stopProjectOnPattern(pattern, lat, lon) {
  const [originLat, originLon] = pattern.points[0];
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const px = (lon - originLon) * 111320 * cosLat;
  const py = (lat - originLat) * 111320;
  let best = { off: Infinity, along: 0 };
  for (let i = 0; i < pattern.points.length - 1; i += 1) {
    const ax = (pattern.points[i][1] - originLon) * 111320 * cosLat;
    const ay = (pattern.points[i][0] - originLat) * 111320;
    const bx = (pattern.points[i + 1][1] - originLon) * 111320 * cosLat;
    const by = (pattern.points[i + 1][0] - originLat) * 111320;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq > 0
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq))
      : 0;
    const off = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (off < best.off) {
      best = { off, along: pattern.cum[i] + t * (pattern.cum[i + 1] - pattern.cum[i]) };
    }
  }
  return best;
}

// Along-route positions of every pole in the cluster on this pattern,
// sorted ascending. At interchanges a route passes several poles in
// sequence; arrival means reaching the next one ahead of the bus.
function stopAlongListForPattern(pattern) {
  return stopPoints
    .map((point) => stopProjectOnPattern(pattern, point.lat, point.lon).along)
    .sort((a, b) => a - b);
}

function stopRemainingToNextPole(pattern, busAlong) {
  const ahead = pattern.stopAlongList.filter((along) => along >= busAlong - 20);
  if (ahead.length) return ahead[0] - busAlong;
  return pattern.stopAlongList[pattern.stopAlongList.length - 1] - busAlong;
}

// Orientative arrival: remaining metres along the bus route pattern to
// the stop, at the effective speed. Returns "ahora", "~N min" or null
// when no reliable estimate exists yet (unknown direction, off-route
// projection, or stopped with no recent moving speed).
function stopEstimateEta(ref, lat, lon, trendText, effectiveSpeed) {
  const patterns = stopPatternsByRef.get(ref) || [];
  if (!patterns.length) return null;
  const trendConfirmed =
    trendText === "Se acerca" || trendText === "Cerca de la parada";
  const candidates = patterns
    .map((pattern) => {
      const proj = stopProjectOnPattern(pattern, lat, lon);
      return { off: proj.off, remaining: stopRemainingToNextPole(pattern, proj.along) };
    })
    .filter((candidate) => candidate.off <= (trendConfirmed ? 150 : 80))
    .sort((a, b) => a.off - b.off);
  if (!candidates.length) return null;
  let chosen = null;
  if (trendConfirmed) {
    chosen = candidates.find((candidate) => candidate.remaining >= -20) || candidates[0];
  } else {
    const best = candidates[0];
    const ambiguous = candidates
      .slice(1)
      .some(
        (candidate) =>
          candidate.off <= best.off + 5 &&
          Math.abs(candidate.remaining) > 15 &&
          Math.abs(best.remaining) > 15 &&
          Math.sign(candidate.remaining) !== Math.sign(best.remaining)
      );
    if (ambiguous) return null;
    chosen = best;
  }
  if (!chosen || chosen.remaining < -30) return null;
  if (chosen.remaining <= 75) return "ahora";
  if (!effectiveSpeed || effectiveSpeed < STOP_MOVING_MIN_MS) return null;
  const minutes = Math.max(1, Math.ceil(chosen.remaining / effectiveSpeed / 60));
  return `~${minutes} min`;
}

async function stopLoadStatic() {
  const res = await fetch("../data.json", { cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  const stopsById = new Map((data.stops || []).map((s) => [String(s.id), s]));
  stopPoints = stopIds
    .map((id) => stopsById.get(id))
    .filter(Boolean)
    .map((s) => ({ id: String(s.id), lat: s.lat, lon: s.lon, name: s.name || stopName }));
  for (const route of data.routes || []) {
    publicRefByGtfsId.set(String(route.id), stopPublicRef(route.name, route.id));
  }
  const idSet = new Set(stopIds);
  const bounds = L.latLngBounds([]);
  for (const route of data.routes || []) {
    const directions = (route.directions || []).filter((dir) =>
      (dir.stops || []).some((sid) => idSet.has(String(sid)))
    );
    if (!directions.length) continue;
    const ref = stopPublicRef(route.name, route.id);
    const colour = stopGtfsColour(route.color);
    servingRefs.add(ref);
    routeInfoByRef.set(ref, {
      gtfsId: String(route.id),
      colour,
      name: stopLineNameFromLong(route.long),
    });
    const patterns = [];
    for (const dir of directions) {
      if (!dir.points || dir.points.length < 2) continue;
      const pattern = stopBuildPattern(dir.points);
      pattern.stopAlongList = stopAlongListForPattern(pattern);
      patterns.push(pattern);
    }
    if (patterns.length) stopPatternsByRef.set(ref, patterns);
    // Main pattern per direction_id among those serving this stop.
    const bestByDirection = new Map();
    for (const dir of directions) {
      const current = bestByDirection.get(dir.direction);
      const score = [dir.trips || 0, (dir.stops || []).length];
      if (
        !current ||
        score[0] > current.score[0] ||
        (score[0] === current.score[0] && score[1] > current.score[1])
      ) {
        bestByDirection.set(dir.direction, { dir, score });
      }
    }
    for (const { dir } of bestByDirection.values()) {
      if (!dir.points || dir.points.length < 2) continue;
      L.polyline(dir.points, { color: colour, weight: 4, opacity: 0.8 }).addTo(stopRouteLayer);
    }
  }
  for (const point of stopPoints) {
    L.circleMarker([point.lat, point.lon], {
      radius: 7,
      color: "#12594f",
      weight: 2.5,
      fillColor: "#fffdf8",
      fillOpacity: 1,
    })
      .bindTooltip(stopEsc(point.name || stopName), { sticky: true })
      .addTo(stopMarkerLayer);
    bounds.extend([point.lat, point.lon]);
  }
  // Centre on the stop itself, not on the full extent of its lines.
  if (stopMap) {
    if (stopPoints.length > 1 && bounds.isValid()) {
      stopMap.fitBounds(bounds.pad(0.15), { maxZoom: 16 });
    } else if (stopPoints.length === 1) {
      stopMap.setView([stopPoints[0].lat, stopPoints[0].lon], 16);
    }
  }
}

function stopBusIcon(ref, colour, state) {
  return L.divIcon({
    className: "",
    html: `<div class="lane-bus-marker ${state}" style="--c:${stopEsc(colour)};color:${stopTextColour(colour)}"><span>${stopEsc(ref)}</span></div>`,
    iconSize: null,
    iconAnchor: [13, 13],
  });
}

function stopDistanceTo(lat, lon) {
  let best = Infinity;
  for (const point of stopPoints) {
    const d = stopMetersBetween(lat, lon, point.lat, point.lon);
    if (d < best) best = d;
  }
  return best;
}

function stopSpeedText(speed) {
  return speed == null ? "Sin dato de velocidad" : `${Math.round(speed * 3.6)} km/h`;
}

function stopRenderLive(buses) {
  if (!stopLiveList) return;
  if (!buses.length) {
    stopLiveList.innerHTML =
      '<p class="lane-note">Ahora mismo ningún autobús de estas líneas se acerca a esta parada.</p>';
    return;
  }
  stopLiveList.innerHTML = buses
    .slice(0, STOP_LIVE_LIMIT)
    .map((bus) => {
      const info = routeInfoByRef.get(bus.ref) || {};
      const colour = info.colour || "#666666";
      const stateText =
        bus.trendText ||
        (bus.speed == null
          ? "Sin dato"
          : bus.speed >= STOP_MOVING_MIN_MS
            ? "En marcha"
            : "Parado");
      const etaCell = bus.etaText
        ? `<div><dt>Llegada orientativa</dt><dd>${stopEsc(bus.etaText)}</dd></div>`
        : "";
      return (
        `<article class="lane-bus">` +
        `<div class="lane-bus-head">` +
        `<span class="stop-live-head-left">` +
        `<span class="lane-badge stop-live-badge" style="background:${stopEsc(colour)};color:${stopTextColour(colour)}">${stopEsc(bus.ref)}</span>` +
        `<span class="lane-bus-id">Bus ${stopEsc(bus.vehicleId)}</span></span>` +
        `<span class="lane-bus-state">${stopEsc(stateText)}</span></div>` +
        `<div class="lane-bus-meta">` +
        `<div><dt>Distancia a la parada</dt><dd>${stopFormatDistance(bus.distance)}</dd></div>` +
        `<div><dt>Velocidad</dt><dd>${stopEsc(stopSpeedText(bus.speed))}</dd></div>` +
        `<div><dt>Ocupación</dt><dd>${stopEsc(stopOccupancyText(bus.occupancy))}</dd></div>` +
        etaCell +
        `</div></article>`
      );
    })
    .join("");
}

function stopUpdateVehicles(feed) {
  const buses = [];
  const seen = new Set();
  const allSeen = new Set();
  for (const entity of feed.entity || []) {
    const vehicle = entity.vehicle;
    if (!vehicle || !vehicle.position) continue;
    const rawRef = String((vehicle.trip && vehicle.trip.routeId) || "");
    const ref = publicRefByGtfsId.get(rawRef) || rawRef;
    if (!servingRefs.has(ref)) continue;
    const vehicleId = String((vehicle.vehicle && vehicle.vehicle.id) || entity.id);
    const { latitude: lat, longitude: lon, speed } = vehicle.position;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    allSeen.add(vehicleId);
    const distance = stopDistanceTo(lat, lon);
    // Approaching or moving away, from the distance change since the
    // previous poll (15 s). Buses moving away are not listed or marked.
    const previousDistance = stopPrevDistanceByVehicle.get(vehicleId);
    stopPrevDistanceByVehicle.set(vehicleId, distance);
    let trendText = "";
    if (previousDistance != null) {
      const delta = distance - previousDistance;
      if (delta > 10) continue;
      if (delta < -10) trendText = "Se acerca";
      else if (distance <= 250) trendText = "Cerca de la parada";
    }
    seen.add(vehicleId);
    const info = routeInfoByRef.get(ref) || {};
    const colour = info.colour || "#666666";
    const state =
      speed == null ? "unknown" : speed >= STOP_MOVING_MIN_MS ? "moving" : "stopped";
    const speedHistory = stopSpeedHistoryByVehicle.get(vehicleId) || [];
    if (speed != null && speed >= STOP_MOVING_MIN_MS) {
      speedHistory.push(speed);
      if (speedHistory.length > 4) speedHistory.shift();
    }
    stopSpeedHistoryByVehicle.set(vehicleId, speedHistory);
    const movingAverage = speedHistory.length
      ? speedHistory.reduce((sum, value) => sum + value, 0) / speedHistory.length
      : null;
    const effectiveSpeed =
      speed != null && speed >= STOP_MOVING_MIN_MS ? speed : movingAverage;
    const etaText = stopEstimateEta(ref, lat, lon, trendText, effectiveSpeed);
    buses.push({
      vehicleId,
      ref,
      lat,
      lon,
      speed: speed == null ? null : speed,
      occupancy: vehicle.occupancyStatus || null,
      distance,
      trendText,
      etaText,
    });
    let marker = stopBusMarkers.get(vehicleId);
    if (!marker) {
      marker = L.marker([lat, lon], { icon: stopBusIcon(ref, colour, state) })
        .bindPopup("")
        .addTo(stopBusLayer);
      stopBusMarkers.set(vehicleId, marker);
    }
    marker.setLatLng([lat, lon]);
    marker.setIcon(stopBusIcon(ref, colour, state));
    marker.setPopupContent(
      `<b>Línea ${stopEsc(ref)}</b> · bus ${stopEsc(vehicleId)}<br>` +
      `Distancia a esta parada: ${stopFormatDistance(distance)}<br>` +
      `Velocidad: ${stopEsc(stopSpeedText(speed))}<br>` +
      `Ocupación: ${stopEsc(stopOccupancyText(vehicle.occupancyStatus))}` +
      (trendText ? `<br>${stopEsc(trendText)}` : "") +
      (etaText ? `<br>Llegada orientativa: ${stopEsc(etaText)}` : "")
    );
  }
  for (const vehicleId of [...stopSpeedHistoryByVehicle.keys()]) {
    if (!allSeen.has(vehicleId)) stopSpeedHistoryByVehicle.delete(vehicleId);
  }
  for (const vehicleId of [...stopPrevDistanceByVehicle.keys()]) {
    if (!allSeen.has(vehicleId)) stopPrevDistanceByVehicle.delete(vehicleId);
  }
  for (const [vehicleId, marker] of stopBusMarkers) {
    if (!seen.has(vehicleId)) {
      stopBusLayer.removeLayer(marker);
      stopBusMarkers.delete(vehicleId);
    }
  }
  buses.sort((a, b) => a.distance - b.distance);
  if (stopLiveSummary) {
    const nearest = buses.length ? stopFormatDistance(buses[0].distance) : "–";
    stopLiveSummary.innerHTML =
      `<span class="lane-live-cell"><span class="lane-live-cell-label">Cerca de la parada</span><span class="lane-live-cell-value">${buses.length}</span></span>` +
      `<span class="lane-live-cell"><span class="lane-live-cell-label">Más cercano</span><span class="lane-live-cell-value">${nearest}</span></span>`;
  }
  stopRenderLive(buses);
}

async function stopPollVehicles() {
  try {
    const feed = await stopFetchApi("/api/vehicleposition");
    stopUpdateVehicles(feed);
    const ts = Number(feed.header && feed.header.timestamp);
    if (stopLiveUpdated) {
      if (ts) {
        const when = new Date(ts * 1000).toLocaleTimeString("es-ES");
        const age = Math.max(0, Math.round(Date.now() / 1000 - ts));
        stopLiveUpdated.textContent = `Actualizado a las ${when} (hace ${age} s)`;
      } else {
        stopLiveUpdated.textContent = "Datos recibidos";
      }
      stopLiveUpdated.classList.remove("lane-error");
    }
    if (stopLiveSummary) stopLiveSummary.classList.remove("lane-error");
  } catch (err) {
    if (stopLiveSummary) {
      stopLiveSummary.textContent = "Sin conexión con la fuente de posiciones";
      stopLiveSummary.classList.add("lane-error");
    }
    if (stopLiveUpdated) {
      stopLiveUpdated.textContent = "Reintentando…";
      stopLiveUpdated.classList.add("lane-error");
    }
    console.warn(err);
  }
}

function stopTranslation(node) {
  if (!node || !node.translation) return "";
  const es = node.translation.find((t) => t.language === "es") || node.translation[0];
  return es ? es.text || "" : "";
}

async function stopPollAlerts() {
  if (!stopAlertsEl) return;
  try {
    const feed = await stopFetchApi("/api/alert");
    const matches = [];
    for (const entity of feed.entity || []) {
      const alert = entity.alert;
      if (!alert) continue;
      const matched = (alert.informedEntity || []).find((e) => {
        const raw = String(e.routeId || "");
        return servingRefs.has(publicRefByGtfsId.get(raw) || raw);
      });
      if (!matched) continue;
      const raw = String(matched.routeId || "");
      const ref = publicRefByGtfsId.get(raw) || raw;
      matches.push({ alert, ref, index: matches.length });
    }
    if (!matches.length) {
      stopAlertsEl.innerHTML =
        '<p class="lane-note">Sin avisos en las líneas de esta parada.</p>';
      return;
    }
    const EFFECT_ES = {
      NO_SERVICE: "Sin servicio", REDUCED_SERVICE: "Servicio reducido",
      SIGNIFICANT_DELAYS: "Retrasos importantes", DETOUR: "Desvío",
      ADDITIONAL_SERVICE: "Servicio adicional", MODIFIED_SERVICE: "Servicio modificado",
      STOP_MOVED: "Parada trasladada", OTHER_EFFECT: "Incidencia", UNKNOWN_EFFECT: "Incidencia",
    };
    const parsed = matches.map(({ alert, ref, index }) => {
      const body = normalizeDcToken(stopTranslation(alert.descriptionText));
      const parts = body ? body.match(/^(.*?)(?:\s*-\s*)?Paradas suprimidas:\s*(.+)$/is) : null;
      const stops = parts ? parts[2].split(",").map((s) => s.trim()).filter(Boolean) : [];
      return { alert, ref, index, body, parts, stops };
    });
    const withoutStops = parsed.filter((p) => !p.stops.length);
    const withStops = parsed
      .filter((p) => p.stops.length)
      .sort((a, b) => a.stops.length - b.stops.length || a.index - b.index);
    const renderAlert = ({ alert, ref, body, parts, stops }) => {
      const info = routeInfoByRef.get(ref) || {};
      const colour = info.colour || "#666666";
      const title = normalizeDcToken(stopTranslation(alert.headerText)) || "Aviso de servicio";
      const effect = EFFECT_ES[alert.effect] || "";
      let html =
        `<article class="lane-alert"><div class="lane-alert-head">` +
        `<span class="lane-badge lane-alert-badge" style="background:${stopEsc(colour)};color:${stopTextColour(colour)}">${stopEsc(ref)}</span>` +
        `<h3 class="lane-alert-title">${stopEsc(title)}</h3>`;
      if (effect) html += `<span class="lane-alert-effect">${stopEsc(effect)}</span>`;
      html += `</div>`;
      if (body) {
        if (!parts && body.length > 180) {
          html += `<details class="lane-alert-more"><summary>Ver detalle</summary><p class="lane-alert-text">${stopEsc(body)}</p></details>`;
        } else {
          const main = parts ? parts[1].trim() : body;
          html += `<p class="lane-alert-text">${stopEsc(main)}</p>`;
          if (stops.length) {
            const list =
              `<p class="lane-alert-stops-label">Paradas suprimidas</p>` +
              `<ul class="lane-alert-stops">${stops.map((s) => `<li>${stopEsc(s)}</li>`).join("")}</ul>`;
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
    stopAlertsEl.innerHTML = alertsHtml;
  } catch (err) {
    stopAlertsEl.innerHTML =
      '<p class="lane-note lane-error">No se pudieron cargar los avisos de estas líneas.</p>';
    console.warn(err);
  }
}

async function stopStart() {
  stopBuildMap();
  try {
    await stopLoadStatic();
  } catch (err) {
    if (stopLiveList) {
      stopLiveList.innerHTML =
        '<p class="lane-note lane-error">No se pudo cargar la información estática de esta parada.</p>';
    }
    console.warn(err);
    return;
  }
  stopPollVehicles();
  stopPollAlerts();
  setInterval(stopPollVehicles, STOP_POLL_MS);
  setInterval(stopPollAlerts, STOP_ALERTS_POLL_MS);
}

stopStart();
