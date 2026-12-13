"use strict";

// Cordoboard autobuses dashboard.
// Data: AUCORSA GTFS Realtime JSON proxied by the Worker at /api/*.
// Routes: OSM route relations baked into /routes.json (see scripts/).

const POLL_MS = 12000;
const ALERTS_POLL_MS = 60000;
const MOVING_MIN_MS = 1; // m/s, about 4 km/h: below this a bus counts as stopped

// The dashboard can run on Cloudflare (same-origin /api) or on GitHub Pages
// (static only). In Spain the *.workers.dev and *.pages.dev zones are
// often unreachable, so the API is also proxied on Vercel. Try the
// same-origin first, then the alternatives; remember whichever answers.
const API_BASES = [
  "",
  "https://cordoboard-api.vercel.app",
  "https://cordoboard.pages.dev",
  "https://cordoboard.cordoboard.workers.dev",
];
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
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const busLayer = L.layerGroup().addTo(map);
const stopsLayer = L.layerGroup();
let selectedBusId = null;
const markers = new Map(); // vehicle id -> { marker, lat, lon, anim }
let routesByRef = new Map(); // ref -> [{ name, colour, lines, points, polylines }]
let selectedRef = null;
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

function directionLabel(routeName) {
  const idx = routeName.indexOf(": ");
  return idx >= 0 ? routeName.slice(idx + 2) : routeName;
}

function minDist2(lat, lon, points) {
  let best = Infinity;
  for (const [pLat, pLon] of points) {
    const dLat = lat - pLat;
    const dLon = lon - pLon;
    const d = dLat * dLat + dLon * dLon;
    if (d < best) best = d;
  }
  return best;
}

// Guess ida/vuelta: the direction whose traced route passes closest.
function inferRoute(ref, lat, lon) {
  const routes = routesByRef.get(ref) || [];
  if (!routes.length) return null;
  if (routes.length === 1) return routes[0];
  let best = null;
  let bestDist = Infinity;
  for (const route of routes) {
    const d = minDist2(lat, lon, route.points);
    if (d < bestDist) { bestDist = d; best = route; }
  }
  return best;
}

function inferDirection(ref, lat, lon) {
  const route = inferRoute(ref, lat, lon);
  return route ? directionLabel(route.name) : null;
}

function metersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLon * dLon);
}

function nearestStopIndex(route, lat, lon) {
  let best = -1;
  let bestDist = Infinity;
  (route.stops || []).forEach((stop, i) => {
    const d = metersBetween(lat, lon, stop.lat, stop.lon);
    if (d < bestDist) { bestDist = d; best = i; }
  });
  return best;
}

function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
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
    : [...routesByRef.values()].flat();
  const seen = new Map();
  for (const route of routes) {
    for (const stop of route.stops || []) {
      seen.set(`${stop.lat},${stop.lon}`, stop);
    }
  }
  for (const stop of seen.values()) {
    L.circleMarker([stop.lat, stop.lon], {
      radius: selectedRef ? 4.5 : 3,
      color: selectedRef ? "#b34a24" : "#12594f",
      weight: 1.2,
      fillColor: "#fffdf8",
      fillOpacity: 0.95,
    }).bindTooltip(esc(stop.name || "Parada"), { direction: "top", offset: [0, -2] })
      .addTo(stopsLayer);
  }
  if (!map.hasLayer(stopsLayer)) stopsLayer.addTo(map);
}

function routeColour(ref) {
  const routes = routesByRef.get(ref) || [];
  return routes.length ? routes[0].colour : "#666666";
}

function applyRouteStyles() {
  for (const [ref, routes] of routesByRef) {
    for (const route of routes) {
      for (const line of route.polylines) {
        if (!selectedRef) line.setStyle({ weight: 3, opacity: 0.55 });
        else if (ref === selectedRef) line.setStyle({ weight: 5, opacity: 0.95 });
        else line.setStyle({ weight: 3, opacity: 0.07 });
      }
    }
  }
  document.getElementById("clear-selection").hidden = !selectedRef;
  document.querySelectorAll("#lines-body tr").forEach((tr) => {
    tr.classList.toggle("selected", tr.dataset.ref === selectedRef);
  });
  for (const { marker } of markers.values()) {
    const ref = marker._cordoboardRef;
    marker.setOpacity(!selectedRef || ref === selectedRef ? 1 : 0.25);
  }
  rebuildStops();
}

const BUS_PANEL_DEFAULT =
  `<p class="note">Pulsa un autobús en el mapa para ver su parada anterior, la más cercana y la siguiente.</p>`;

function stopName(stop) {
  return stop ? (stop.name || "Parada sin nombre") : null;
}

function renderBusPanel(data) {
  const body = document.getElementById("bus-panel-body");
  if (!body || !data) return;
  const route = inferRoute(data.ref, data.lat, data.lon);
  const speedTxt = data.speed == null ? "sin dato de velocidad" : `${Math.round(data.speed * 3.6)} km/h`;
  const occ = OCCUPANCY_ES[data.occupancy] || data.occupancy || "sin dato de ocupación";
  let html = `<p class="bus-title">Línea ${esc(data.ref)} · Bus ${esc(data.vehicleId)}</p>`;
  html += `<p class="bus-meta">`;
  if (route) html += `Sentido ${esc(directionLabel(route.name))} · `;
  html += `${speedTxt} · ${esc(occ)}</p>`;

  const stops = route ? route.stops || [] : [];
  if (!stops.length) {
    html += `<p class="note">Esta línea todavía no tiene paradas dibujadas.</p>`;
  } else {
    const idx = nearestStopIndex(route, data.lat, data.lon);
    const prev = idx > 0 ? stops[idx - 1] : null;
    const current = idx >= 0 ? stops[idx] : null;
    const next = idx >= 0 && idx < stops.length - 1 ? stops[idx + 1] : null;
    const dist = current ? formatDistance(metersBetween(data.lat, data.lon, current.lat, current.lon)) : "";
    const item = (kind, name, cls) =>
      `<li class="${cls || ""}"><span class="stop-kind">${kind}</span>${esc(name || "—")}</li>`;
    html += `<ol class="journey">` +
      item("Anterior", stopName(prev) || "Inicio de la línea") +
      item("Más cercana", current ? `${stopName(current)} · a ${dist}` : "—", "current") +
      item("Siguiente", stopName(next) || "Fin de la línea") +
      `</ol>`;
  }
  body.innerHTML = html;
}

function selectBus(vehicleId) {
  selectedBusId = vehicleId;
  const entry = markers.get(vehicleId);
  if (entry && entry.data) renderBusPanel(entry.data);
}

function selectRef(ref) {
  selectedRef = ref;
  applyRouteStyles();
  if (ref) {
    const bounds = L.latLngBounds([]);
    for (const route of routesByRef.get(ref) || []) {
      for (const line of route.polylines) bounds.extend(line.getBounds());
    }
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.05));
  }
}

async function loadRoutes() {
  try {
    const res = await fetch("routes.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const routes = await res.json();
    for (const route of routes) {
      route.points = route.segments.flat();
      route.polylines = route.segments.map((segment) =>
        L.polyline(segment, { color: route.colour, weight: 3, opacity: 0.55 })
          .addTo(map)
          .on("click", () => selectRef(route.ref))
      );
      if (!routesByRef.has(route.ref)) routesByRef.set(route.ref, []);
      routesByRef.get(route.ref).push(route);
    }
  } catch (err) {
    console.warn("routes.json unavailable", err);
  }
}

function busIcon(ref, state) {
  const colour = routeColour(ref);
  return L.divIcon({
    className: "",
    html: `<div class="bus-marker ${state}"><span>${esc(ref)}</span></div>`,
    iconSize: null,
    iconAnchor: [13, 13],
  });
}

function moveMarker(entry, toLat, toLon) {
  const from = L.latLng(entry.lat, entry.lon);
  const to = L.latLng(toLat, toLon);
  entry.lat = toLat;
  entry.lon = toLon;
  if (entry.anim) cancelAnimationFrame(entry.anim);
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 800);
    const lat = from.lat + (to.lat - from.lat) * t;
    const lon = from.lng + (to.lng - from.lng) * t;
    entry.marker.setLatLng([lat, lon]);
    if (t < 1) entry.anim = requestAnimationFrame(step);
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

function updateVehicles(feed) {
  const seen = new Set();
  const byLine = new Map();
  lastVehicles = [];

  for (const entity of feed.entity || []) {
    const vehicle = entity.vehicle;
    if (!vehicle || !vehicle.position) continue;
    const ref = String((vehicle.trip && vehicle.trip.routeId) || "?");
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
      const marker = L.marker([lat, lon], { icon: busIcon(ref, state) }).addTo(busLayer);
      marker.on("click", () => selectBus(vehicleId));
      entry = { marker, lat, lon, anim: 0, data: null };
      markers.set(vehicleId, entry);
    }
    entry.data = { ref, vehicleId, lat, lon, speed, state, occupancy: vehicle.occupancyStatus || null };
    entry.marker._cordoboardRef = ref;
    entry.marker.setIcon(busIcon(ref, state));
    moveMarker(entry, lat, lon);

    const direction = inferDirection(ref, lat, lon);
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
    }
  }

  const total = lastVehicles.length;
  const moving = lastVehicles.filter((v) => v.state === "moving").length;
  const stopped = lastVehicles.filter((v) => v.state === "stopped").length;
  document.getElementById("st-total").textContent = total;
  document.getElementById("st-moving").textContent = moving;
  document.getElementById("st-stopped").textContent = stopped;
  document.getElementById("st-lines").textContent = byLine.size;

  const tbody = document.getElementById("lines-body");
  tbody.innerHTML = "";
  for (const ref of [...byLine.keys()].sort(refSort)) {
    const agg = byLine.get(ref);
    const tr = document.createElement("tr");
    tr.dataset.ref = ref;
    tr.innerHTML =
      `<td><span class="dot" style="--c:${esc(routeColour(ref))}"></span>${esc(ref)}</td>` +
      `<td class="num-r">${agg.total}</td><td class="num-r">${agg.moving}</td>`;
    tr.addEventListener("click", () => selectRef(ref === selectedRef ? null : ref));
    tbody.appendChild(tr);
  }
  applyRouteStyles();

  if (selectedBusId) {
    const entry = markers.get(selectedBusId);
    if (entry && entry.data) renderBusPanel(entry.data);
    else {
      selectedBusId = null;
      document.getElementById("bus-panel-body").innerHTML = BUS_PANEL_DEFAULT;
    }
  }
}

async function pollVehicles() {
  const el = document.getElementById("st-updated");
  try {
    let feed;
    try {
      feed = await fetchApi("/api/vehicleposition");
    } catch (apiError) {
      // GitHub Actions snapshot fallback (see .github/workflows/data.yml).
      const res = await fetch("data/vehicleposition.json", { cache: "no-store" });
      if (!res.ok) throw apiError;
      feed = await res.json();
    }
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

async function pollAlerts() {
  const list = document.getElementById("alerts-list");
  try {
    let feed;
    try {
      feed = await fetchApi("/api/alert");
    } catch (apiError) {
      const res = await fetch("data/alert.json", { cache: "no-store" });
      if (!res.ok) throw apiError;
      feed = await res.json();
    }
    const alerts = (feed.entity || []).map((e) => e.alert).filter(Boolean);
    if (!alerts.length) {
      list.innerHTML = `<p class="note">Sin avisos activos.</p>`;
      return;
    }
    list.innerHTML = alerts.map((alert) => {
      const title = translationText(alert.headerText) || "Aviso de servicio";
      const body = translationText(alert.descriptionText);
      return `<div class="alert-item"><b>${esc(title)}</b>` +
        (body ? `<span>${esc(body)}</span>` : "") + `</div>`;
    }).join("");
  } catch (err) {
    console.warn(err);
  }
}

document.getElementById("clear-selection").addEventListener("click", () => selectRef(null));
document.getElementById("toggle-stops").addEventListener("change", rebuildStops);

loadRoutes().then(() => {
  applyRouteStyles();
  pollVehicles();
});
pollAlerts();
setInterval(pollVehicles, POLL_MS);
setInterval(pollAlerts, ALERTS_POLL_MS);
