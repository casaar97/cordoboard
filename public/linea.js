"use strict";

// Cordoboard per-line page.
// Data: AUCORSA GTFS Realtime JSON proxied by the Worker at /api/*.
// Geometry: OSM route relations baked into /routes.json.

const LANE_POLL_MS = 15000;
const LANE_ALERTS_POLL_MS = 60000;
const LANE_MOVING_MIN_MS = 1; // m/s: at or above this a bus counts as moving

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

// Nearest stop along the drawn geometry, not only at the stop points.
function laneNearestPointOnDirection(direction, lat, lon) {
  const points = direction.points || [];
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const d = laneMetersBetween(lat, lon, points[i][0], points[i][1]);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return { index: best, distance: bestDist };
}

// The direction whose geometry passes closest to the bus position.
function laneClosestDirection(lat, lon) {
  let best = null;
  let bestDist = Infinity;
  for (const direction of laneDirections) {
    const near = laneNearestPointOnDirection(direction, lat, lon);
    if (near.distance < bestDist) {
      bestDist = near.distance;
      best = direction;
    }
  }
  return best;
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

function laneBuildMap() {
  if (!laneMapEl || typeof L === "undefined") return;
  laneMap = L.map("lane-map").setView([37.888, -4.779], 13);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(laneMap);
  laneBusLayer = L.layerGroup().addTo(laneMap);
}

async function laneLoadRoutes() {
  try {
    const res = await fetch("../routes.json", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const routes = await res.json();
    const mine = routes.filter((route) => String(route.ref) === String(laneRef));
    const bounds = L.latLngBounds([]);
    for (const route of mine) {
      const direction = {
        label: route.name.indexOf(": ") >= 0 ? route.name.slice(route.name.indexOf(": ") + 2) : route.name,
        colour: route.colour || laneColour,
        stops: route.stops || [],
        segments: route.segments || [],
        points: (route.segments || []).flat(),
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
    console.warn("routes.json unavailable", err);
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
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? "#1a1a1a" : "#fffdf8";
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

function laneMarkNextStops(buses) {
  document.querySelectorAll(".lane-stop.is-next-stop").forEach((li) => {
    li.classList.remove("is-next-stop");
    li.style.removeProperty("--c");
    li.removeAttribute("id");
    const tag = li.querySelector(".next-stop-tag");
    if (tag) tag.remove();
  });
  const sections = [...document.querySelectorAll(".lane-direction")];
  const byStop = new Map();
  for (const bus of buses) {
    if (bus.nextDirIndex == null || bus.nextIndex == null) continue;
    const key = `${bus.nextDirIndex}:${bus.nextIndex}`;
    if (!byStop.has(key)) {
      byStop.set(key, { dirIndex: bus.nextDirIndex, stopIndex: bus.nextIndex, ids: [] });
    }
    byStop.get(key).ids.push(bus.vehicleId);
  }

  for (const { dirIndex, stopIndex, ids } of byStop.values()) {
    const section = sections[dirIndex];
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

function laneUpdateVehicles(feed) {
  const buses = [];
  const seen = new Set();
  for (const entity of feed.entity || []) {
    const vehicle = entity.vehicle;
    if (!vehicle || !vehicle.position) continue;
    const ref = String((vehicle.trip && vehicle.trip.routeId) || "");
    if (ref !== String(laneRef)) continue;
    const vehicleId = String((vehicle.vehicle && vehicle.vehicle.id) || entity.id);
    const { latitude: lat, longitude: lon, speed } = vehicle.position;
    const moving = speed != null && speed >= LANE_MOVING_MIN_MS;
    seen.add(vehicleId);

    const direction = laneClosestDirection(lat, lon);
    const next = direction ? laneNextStop(direction, lat, lon) : null;
    buses.push({
      vehicleId,
      lat,
      lon,
      speed: speed == null ? null : speed,
      moving,
      occupancy: vehicle.occupancyStatus || null,
      direction: direction ? direction.label : null,
      nextStop: next ? next.stop : null,
      nextDirIndex: direction ? laneDirections.indexOf(direction) : null,
      nextIndex: next ? next.index : null,
    });

    let entry = laneMarkers.get(vehicleId);
    if (!entry) {
      const marker = L.marker([lat, lon], { icon: laneBusIcon(moving ? "moving" : "stopped") })
        .addTo(laneBusLayer);
      entry = { marker };
      laneMarkers.set(vehicleId, entry);
    }
    entry.marker.setLatLng([lat, lon]);
    entry.marker.setIcon(laneBusIcon(moving ? "moving" : "stopped"));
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
        (alert.informedEntity || []).some((entity) => String(entity.routeId) === String(laneRef))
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
    laneAlerts.innerHTML = alerts
      .map((alert) => {
        const title = laneTranslation(alert.headerText) || "Aviso de servicio";
        const body = laneTranslation(alert.descriptionText);
        const effect = EFFECT_ES[alert.effect] || "";
        let html =
          `<article class="lane-alert"><div class="lane-alert-head">` +
          `<span class="lane-badge lane-alert-badge" style="background:${laneColour};color:${laneTextColour(laneColour)}">${laneEsc(laneRef)}</span>` +
          `<h3 class="lane-alert-title">${laneEsc(title)}</h3>`;
        if (effect) html += `<span class="lane-alert-effect">${laneEsc(effect)}</span>`;
        html += `</div>`;
        if (body) {
          const parts = body.match(/^(.*?)(?:\s*-\s*)?Paradas suprimidas:\s*(.+)$/is);
          if (!parts && body.length > 180) {
            html += `<details class="lane-alert-more"><summary>Ver detalle</summary><p class="lane-alert-text">${laneEsc(body)}</p></details>`;
          } else {
            const main = parts ? parts[1].trim() : body;
            const stops = parts
              ? parts[2].split(",").map((s) => s.trim()).filter(Boolean)
              : [];
            html += `<p class="lane-alert-text">${laneEsc(main)}</p>`;
            if (stops.length) {
              const list =
                `<p class="lane-alert-stops-label">Paradas suprimidas</p>` +
                `<ul class="lane-alert-stops">${stops.map((s) => `<li>${laneEsc(s)}</li>`).join("")}</ul>`;
              html += body.length > 180
                ? `<details class="lane-alert-more"><summary>Paradas suprimidas (${stops.length})</summary>${list}</details>`
                : list;
            }
          }
        }
        return html + `</article>`;
      })
      .join("");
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
  });
  lanePollAlerts();
  setInterval(lanePollVehicles, LANE_POLL_MS);
  setInterval(lanePollAlerts, LANE_ALERTS_POLL_MS);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", laneStart);
} else {
  laneStart();
}
