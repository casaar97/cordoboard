"use strict";

// Cordoboard autobuses dashboard.
// Data: AUCORSA GTFS Realtime JSON proxied by the Worker at /api/*.
// Routes: OSM route relations baked into /routes.json (see scripts/).

const POLL_MS = 12000;
const ALERTS_POLL_MS = 60000;
const MOVING_MIN_MS = 1; // m/s (3.6 km/h): below this a bus counts as stopped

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

function luminance(hex) {
  if (!hex || hex[0] !== "#" || hex.length < 7) return 0.5;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function textColourFor(bgHex) {
  return luminance(bgHex) > 0.6 ? "var(--ink)" : "#fffdf8";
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
  document.querySelectorAll("#lines-body .line-row").forEach((el) => {
    el.classList.toggle("selected", el.dataset.ref === selectedRef);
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
  if (!stop) return null;
  const name = stop.name || "Parada sin nombre";
  return stop.ref ? `${name} · ${stop.ref}` : name;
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
    const nextItem = next
      ? `<li class="next"><span>${esc(stopName(next))}</span><span class="stop-kind next-kind">siguiente parada</span></li>`
      : item("Siguiente", "Fin de la línea");
    html += `<ol class="journey" style="--c:${esc(route.colour)}">` +
      item("Anterior", stopName(prev) || "Inicio de la línea") +
      item("Más cercana", current ? `${stopName(current)} · a ${dist}` : "—", "current") +
      nextItem +
      `</ol>`;
  }
  body.innerHTML = html;
}

function selectBus(vehicleId) {
  selectedBusId = vehicleId;
  const entry = markers.get(vehicleId);
  if (entry && entry.data) renderBusPanel(entry.data);
  if (window.innerWidth < 900) {
    const busPanel = document.getElementById("bus-panel");
    if (busPanel) busPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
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
  applyRouteStyles();
  if (ref) {
    const bounds = L.latLngBounds([]);
    for (const route of routesByRef.get(ref) || []) {
      for (const line of route.polylines) bounds.extend(line.getBounds());
    }
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.05));
    showLineToast("Mostrando línea " + ref);
  } else {
    showLineToast("Mostrando todas las líneas");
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
  const textCol = textColourFor(colour);
  return L.divIcon({
    className: "",
    html: `<div class="bus-marker ${state}" style="--c:${colour};color:${textCol}"><span>${esc(ref)}</span></div>`,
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
  for (const ref of routesByRef.keys()) byLine.set(ref, { total: 0, moving: 0 });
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
  document.getElementById("st-lines").textContent =
    [...byLine.values()].filter((agg) => agg.total > 0).length;

  const container = document.getElementById("lines-body");
  const emptyEl = document.getElementById("lines-empty");
  container.innerHTML = "";
  const refs = [...byLine.keys()].sort(refSort);
  if (emptyEl) emptyEl.hidden = refs.length > 0;
  for (const ref of refs) {
    const agg = byLine.get(ref);
    const colour = routeColour(ref);
    const textCol = textColourFor(colour);
    const terminals = terminalsFor(ref);
    const row = document.createElement("div");
    row.className = "line-row" + (ref === selectedRef ? " selected" : "");
    row.dataset.ref = ref;
    row.tabIndex = 0;
    row.setAttribute("aria-label", "Línea " + ref);
    let inner =
      `<span class="line-chip" style="background:${esc(colour)};color:${textCol}">${esc(ref)}</span>` +
      `<div class="line-info">`;
    if (terminals) inner += `<div class="line-terminals">${esc(terminals)}</div>`;
    inner += `<div class="line-state ${agg.total > 0 ? "open" : "closed"}">${agg.total > 0 ? "●" : "◌"} ${agg.total > 0 ? "En servicio" : "Sin servicio"}</div>`;
    inner += `</div>` +
      `<div class="line-counts">` +
        `<div class="line-count"><span class="line-count-num">${agg.total}</span><span class="line-count-lbl">total</span></div>` +
        `<div class="line-count"><span class="line-count-num">${agg.moving}</span><span class="line-count-lbl">marcha</span></div>` +
        `<a class="line-view-btn" href="autobuses/${esc(ref)}" aria-label="Ver página de la línea ${esc(ref)}" style="background:${esc(colour)};color:${textCol}">Ver</a>` +
      `</div>`;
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

function updateLiveClock() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
    timeZone: "Europe/Madrid",
  }).formatToParts(now);
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || "00";
  const h = document.getElementById("clock-h");
  const m = document.getElementById("clock-m");
  const s = document.getElementById("clock-s");
  if (h) h.textContent = get("hour").padStart(2, "0");
  if (m) m.textContent = get("minute").padStart(2, "0");
  if (s) s.textContent = get("second").padStart(2, "0");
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
      list.innerHTML = alerts.map((alert) => {
        const title = translationText(alert.headerText) || "Aviso de servicio";
        const body = translationText(alert.descriptionText);
        const routeEntity = (alert.informedEntity || []).find((e) => e.routeId);
        const routeId = routeEntity ? String(routeEntity.routeId) : "";
        const effect = EFFECT_ES[alert.effect] || "";
        let html = `<article class="alert-card"><div class="alert-head">`;
        if (routeId) {
          html += `<span class="alert-route-chip" style="background:${esc(routeColour(routeId))};color:${textColourFor(routeColour(routeId))}">${esc(routeId)}</span>`;
        }
        html += `<b class="alert-title">${esc(title)}</b>`;
        if (effect) html += `<span class="alert-effect">${esc(effect)}</span>`;
        html += `</div>`;
        if (body) {
          const parts = body.match(/^(.*?)(?:\s*-\s*)?Paradas suprimidas:\s*(.+)$/is);
          if (!parts && body.length > 180) {
            html += `<details class="alert-more"><summary>Ver detalle</summary><p class="alert-desc">${esc(body)}</p></details>`;
          } else {
            const main = parts ? parts[1].trim() : body;
            const stops = parts
              ? parts[2].split(",").map((s) => s.trim()).filter(Boolean)
              : [];
            html += `<p class="alert-desc">${esc(main)}</p>`;
            if (stops.length) {
              const list =
                `<p class="alert-stops-label">Paradas suprimidas</p>` +
                `<ul class="alert-stops">${stops.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`;
              html += body.length > 180
                ? `<details class="alert-more"><summary>Paradas suprimidas (${stops.length})</summary>${list}</details>`
                : list;
            }
          }
        }
        return html + `</article>`;
      }).join("");
    }
    alertsLastOk = true;
  } catch (err) {
    alertsLastOk = false;
    list.innerHTML = `<p class="note lane-error">No se pudieron cargar los avisos.</p>`;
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
updateLiveClock();
setInterval(updateLiveClock, 1000);
setInterval(pollVehicles, POLL_MS);
setInterval(pollAlerts, ALERTS_POLL_MS);
