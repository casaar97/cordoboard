"use strict";

// Traffic for the province of Cordoba from the /api/traffic proxy (the
// upstreams send no CORS headers): live DGT incidents plus the fixed
// speed-camera and city traffic-camera location layers, all fetched
// automatically by the proxy. No API key, nothing baked in.

const TRAFFIC_SOURCES = [
  "api/traffic",
  "https://cordoboard.vercel.app/api/traffic",
];

const WORKS_CAUSES = new Set([
  "roadMaintenance",
  "roadOrCarriagewayOrLaneManagement",
]);

const CAUSE_STYLES = {
  accident: { label: "Accidente", color: "#d92b2b", order: 0 },
  vehicleObstruction: { label: "Vehículo obstaculizando", color: "#df6a1f", order: 1 },
  obstruction: { label: "Obstáculo en la calzada", color: "#df6a1f", order: 1 },
  infrastructureDamageObstruction: { label: "Daños en la infraestructura", color: "#df6a1f", order: 2 },
  abnormalTraffic: { label: "Tráfico anómalo", color: "#b7791f", order: 3 },
  poorEnvironment: { label: "Condiciones ambientales adversas", color: "#12594f", order: 4 },
  environmentalObstruction: { label: "Obstáculo ambiental", color: "#12594f", order: 4 },
  roadMaintenance: { label: "Obras", color: "#b7791f", order: 5 },
  roadOrCarriagewayOrLaneManagement: { label: "Gestión de la calzada", color: "#b7791f", order: 5 },
};

const SUBTYPE_LABELS = {
  accident: "Accidente",
  vehicleStuck: "Vehículo detenido",
  vehicleOnFire: "Vehículo en llamas",
  vehicleCarryingHazardousMaterials: "Vehículo con mercancías peligrosas",
  vehicleWithOverwideLoad: "Carga ancha en la calzada",
  objectOnTheRoad: "Objeto en la calzada",
  roadworks: "Obras en la calzada",
  snowploughsInUse: "Quitanieves en servicio",
};

const DIRECTION_LABELS = {
  northBound: "hacia el norte",
  southBound: "hacia el sur",
  eastBound: "hacia el este",
  westBound: "hacia el oeste",
  northEastBound: "hacia el noreste",
  northWestBound: "hacia el noroeste",
  southEastBound: "hacia el sudeste",
  southWestBound: "hacia el sudoeste",
};

const SEVERITY_LABELS = {
  highest: "gravedad máxima",
  high: "gravedad alta",
  low: "gravedad baja",
};

const state = {
  data: null,
  filter: "all",
  map: null,
  incidentLayer: null,
  radarLayer: null,
  cityCameraLayer: null,
  renderedEntries: [],
};

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

function causeStyle(incident) {
  const base = CAUSE_STYLES[incident.cause] || { label: "Incidencia", color: "#726657", order: 9 };
  const subtypeLabel = SUBTYPE_LABELS[incident.subtype];
  const label =
    incident.cause === "vehicleObstruction" && subtypeLabel
      ? subtypeLabel
      : incident.cause === "obstruction" && subtypeLabel
        ? subtypeLabel
        : base.label;
  return { label, color: base.color, order: base.order };
}

function formatKm(value) {
  return isNumber(value)
    ? value.toLocaleString("es-ES", { maximumFractionDigits: 3 })
    : "–";
}

function roadKmLabel(incident) {
  const kmFrom = isNumber(incident.kmFrom) ? incident.kmFrom : incident.km;
  if (!isNumber(kmFrom)) return incident.road || "Carretera";
  if (isNumber(incident.kmFrom) && isNumber(incident.kmTo) && incident.kmTo !== incident.kmFrom) {
    return `${incident.road} · km ${formatKm(incident.kmFrom)} a ${formatKm(incident.kmTo)}`;
  }
  return `${incident.road} · km ${formatKm(kmFrom)}`;
}

const dateTimeFormat = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function formatDateTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dateTimeFormat.format(date);
}

function incidentWhenText(incident) {
  const start = formatDateTime(incident.startTime);
  const end = formatDateTime(incident.endTime);
  if (start && end) return `Desde el ${start} hasta el ${end} (previsto)`;
  if (start) return `Desde el ${start}`;
  if (end) return `Hasta el ${end} (previsto)`;
  return "";
}

function incidentMetaParts(incident) {
  const parts = [];
  const direction = DIRECTION_LABELS[incident.direction];
  if (direction) parts.push(`Sentido ${direction}`);
  const municipalities = (incident.municipalities || []).filter(Boolean);
  if (municipalities.length) parts.push(municipalities.join(" · "));
  const when = incidentWhenText(incident);
  if (when) parts.push(when);
  if (isNumber(incident.speedLimit)) {
    parts.push(`Velocidad temporal: ${formatKm(incident.speedLimit)} km/h`);
  }
  const severity = SEVERITY_LABELS[incident.severity];
  if (severity) parts.push(`Con ${severity}`);
  return parts;
}

function showStatus(kind) {
  const box = document.getElementById("traffic-status");
  const text = document.getElementById("traffic-status-text");
  const retry = document.getElementById("traffic-retry");
  const content = document.getElementById("traffic-content");
  if (!box || !text || !retry) return;
  if (kind === "loading") {
    box.hidden = false;
    text.classList.remove("error");
    text.textContent = "Cargando el tráfico…";
    retry.hidden = true;
    if (content) content.hidden = true;
  } else if (kind === "error") {
    box.hidden = false;
    text.classList.add("error");
    text.textContent = "No se pudo cargar el tráfico. Comprueba tu conexión e inténtalo de nuevo.";
    retry.hidden = false;
    if (content) content.hidden = true;
    const updated = document.getElementById("traffic-updated");
    if (updated) {
      updated.classList.add("error");
      updated.textContent = "Datos no disponibles";
    }
  } else {
    box.hidden = true;
    retry.hidden = true;
    if (content) content.hidden = false;
  }
}

function filteredIncidents() {
  const incidents = (state.data && state.data.incidents) || [];
  if (state.filter === "works") return incidents.filter((i) => WORKS_CAUSES.has(i.cause));
  if (state.filter === "urgent") return incidents.filter((i) => !WORKS_CAUSES.has(i.cause));
  if (state.filter === "city") {
    return incidents.filter((i) =>
      (i.municipalities || []).some((m) => normalizeText(m) === "CORDOBA")
    );
  }
  return incidents;
}

function renderSummary() {
  const incidents = (state.data && state.data.incidents) || [];
  const cityCount = incidents.filter((i) =>
    (i.municipalities || []).some((m) => normalizeText(m) === "CORDOBA")
  ).length;
  const summary = document.getElementById("traffic-summary-text");
  if (summary) {
    summary.textContent =
      `${incidents.length} incidencias activas en la provincia de Córdoba · ` +
      `${cityCount} en el municipio de Córdoba`;
  }
  const chips = document.getElementById("traffic-chips");
  if (!chips) return;
  const byCause = new Map();
  for (const incident of incidents) {
    const style = causeStyle(incident);
    const key = incident.cause || "";
    if (!byCause.has(key)) byCause.set(key, { count: 0, style });
    byCause.get(key).count += 1;
  }
  chips.innerHTML = [...byCause.entries()]
    .sort((a, b) => a[1].style.order - b[1].style.order || a[1].style.label.localeCompare(b[1].style.label, "es"))
    .map(([, value]) =>
      `<span class="traffic-chip"><span class="traffic-dot" style="background:${value.style.color}"></span>` +
      `${escapeHtml(value.style.label)}: ${value.count}</span>`
    )
    .join("");
}

function popupHtml(incident) {
  const style = causeStyle(incident);
  const parts = incidentMetaParts(incident);
  return (
    `<strong style="color:${style.color}">${escapeHtml(style.label)}</strong><br>` +
    `<strong>${escapeHtml(roadKmLabel(incident))}</strong>` +
    (parts.length ? `<br>${escapeHtml(parts.join(" · "))}` : "")
  );
}

function renderList() {
  const list = document.getElementById("traffic-list");
  const empty = document.getElementById("traffic-list-empty");
  if (!list) return;
  const incidents = filteredIncidents();
  list.innerHTML = incidents
    .map((incident, index) => {
      const style = causeStyle(incident);
      const parts = incidentMetaParts(incident);
      const speed = isNumber(incident.speedLimit)
        ? `<p class="traffic-card-meta">Velocidad temporal en el tramo: <b>${formatKm(incident.speedLimit)} km/h</b></p>`
        : "";
      return (
        `<article class="traffic-card">` +
        `<div class="traffic-card-head">` +
        `<span class="traffic-badge" style="color:${style.color}">${escapeHtml(style.label)}</span>` +
        `<span class="traffic-road">${escapeHtml(roadKmLabel(incident))}</span></div>` +
        (parts.length ? `<p class="traffic-card-meta">${escapeHtml(parts.join(" · "))}</p>` : "") +
        speed +
        `<button type="button" class="traffic-view-btn" data-entry="${index}">Ver en el mapa</button>` +
        `</article>`
      );
    })
    .join("");
  if (empty) empty.hidden = incidents.length > 0;
}

function initMap() {
  const el = document.getElementById("traffic-map");
  if (!el || typeof L === "undefined" || state.map) return;
  const map = L.map("traffic-map").setView([37.85, -4.8], 8);

  const navigationBase = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { attribution: "Tiles &copy; Esri", maxZoom: 18 }
  );
  const navigation = L.layerGroup([
    navigationBase,
    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community",
        maxZoom: 18,
      }
    ),
  ]);
  const classic = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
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
  currentBase.addTo(map);
  let userChoseBase = false;
  L.control.layers(
    { "Navegación": navigation, "Clásico": classic, "IGN": ign },
    null,
    { position: "topright", collapsed: true }
  ).addTo(map);
  map.on("baselayerchange", (e) => {
    userChoseBase = true;
    currentBase = e.layer;
    armBaseWatchdog();
    try {
      localStorage.setItem("cordoboard-map-style", e.name === "Clásico" ? "classic" : e.name === "IGN" ? "ign" : "navigation");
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
      if (!map.getContainer().clientWidth) { armBaseWatchdog(); return; }
      advanceBase();
    }, 6000);
  }
  function advanceBase() {
    if (userChoseBase) return;
    const index = baseLayers.indexOf(currentBase);
    if (index < 0 || index >= baseLayers.length - 1) return;
    const next = baseLayers[index + 1];
    map.removeLayer(currentBase);
    next.addTo(map);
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
    let lastWidth = map.getContainer().clientWidth;
    new ResizeObserver(() => {
      const width = map.getContainer().clientWidth;
      if (width && width !== lastWidth) {
        lastWidth = width;
        map.invalidateSize();
        if (tilesLoaded === 0) armBaseWatchdog();
      }
    }).observe(map.getContainer());
  }

  addLocateControl(map);
  state.cityCameraLayer = L.layerGroup().addTo(map);
  state.incidentLayer = L.layerGroup().addTo(map);
  state.radarLayer = L.layerGroup().addTo(map);
  renderCityCameraLayer();
  renderRadarLayer();
  state.map = map;
}

// City traffic cameras: the Cordoba council publishes only their location
// (open-data inventory). No image or stream is published for these
// cameras, so the map shows a location point only and says so in the popup.
function renderCityCameraLayer() {
  if (!state.cityCameraLayer) return;
  const cameras = (state.data && state.data.cityCameras) || [];
  state.cityCameraLayer.clearLayers();
  for (const camera of cameras) {
    if (!isNumber(camera.lat) || !isNumber(camera.lon)) continue;
    L.circleMarker([camera.lat, camera.lon], {
      radius: 6,
      color: "#b34a24",
      weight: 2.5,
      fillColor: "#fffdf8",
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>Cámara de tráfico en la ciudad</strong><br>${escapeHtml(camera.name || "")}<br>` +
        `<span>El Ayuntamiento publica solo su ubicación, sin imagen.</span>`
      )
      .addTo(state.cityCameraLayer);
  }
}

// Fixed speed cameras: the DGT cinemometer inventory (DATEX predefined
// locations) for the province of Cordoba. The inventory lists no
// average-speed (tramo) sections in this province.
function renderRadarLayer() {
  if (!state.radarLayer) return;
  const radars = (state.data && state.data.radars) || [];
  state.radarLayer.clearLayers();
  for (const radar of radars) {
    if (!isNumber(radar.lat) || !isNumber(radar.lon)) continue;
    const label = `${radar.road || ""}${isNumber(radar.km) ? ` · km ${formatKm(radar.km)}` : ""}`;
    L.circleMarker([radar.lat, radar.lon], {
      radius: 7,
      color: "#fffdf8",
      weight: 2,
      fillColor: "#8e1f4f",
      fillOpacity: 0.95,
    })
      .bindPopup(
        `<strong>Radar fijo de la DGT</strong><br>${escapeHtml(label)}<br>` +
        `<span>Inventario DATEX de cinemómetros de la DGT.</span>`
      )
      .addTo(state.radarLayer);
  }
}

function renderMap(fitBounds) {
  initMap();
  const map = state.map;
  if (!map || !state.incidentLayer) {
    const el = document.getElementById("traffic-map");
    if (el && typeof L === "undefined") {
      el.innerHTML = '<p class="panel-note">No se pudo cargar el mapa.</p>';
    }
    return;
  }
  state.incidentLayer.clearLayers();
  state.renderedEntries = [];
  const bounds = [];

  for (const incident of filteredIncidents()) {
    if (!isNumber(incident.lat) || !isNumber(incident.lon)) continue;
    const style = causeStyle(incident);
    const html = popupHtml(incident);
    let layer;
    let midLatLon;
    if (isNumber(incident.lat2) && isNumber(incident.lon2)) {
      L.polyline(
        [[incident.lat, incident.lon], [incident.lat2, incident.lon2]],
        { color: style.color, weight: 5, opacity: 0.65 }
      ).bindPopup(html).addTo(state.incidentLayer);
      bounds.push([incident.lat, incident.lon], [incident.lat2, incident.lon2]);
      midLatLon = [(incident.lat + incident.lat2) / 2, (incident.lon + incident.lon2) / 2];
      layer = L.circleMarker(midLatLon, {
        radius: 7,
        color: "#fffdf8",
        weight: 2,
        fillColor: style.color,
        fillOpacity: 0.95,
      }).bindPopup(html).addTo(state.incidentLayer);
    } else {
      midLatLon = [incident.lat, incident.lon];
      bounds.push(midLatLon);
      layer = L.circleMarker(midLatLon, {
        radius: 8,
        color: "#fffdf8",
        weight: 2,
        fillColor: style.color,
        fillOpacity: 0.9,
      }).bindPopup(html).addTo(state.incidentLayer);
    }
    state.renderedEntries.push({ incident, layer, latLon: midLatLon });
  }

  if (fitBounds && bounds.length) {
    map.fitBounds(bounds, { padding: [24, 24] });
  }
}

function renderTraffic(fitBounds) {
  renderSummary();
  renderList();
  renderMap(fitBounds);
  renderCityCameraLayer();
  renderRadarLayer();
}

async function fetchTraffic() {
  let lastError = null;
  for (const source of TRAFFIC_SOURCES) {
    try {
      const res = await fetch(source, { cache: "no-store" });
      if (!res.ok) throw new Error("Traffic HTTP " + res.status);
      const data = await res.json();
      if (!data || !Array.isArray(data.incidents)) throw new Error("Respuesta de tráfico incompleta");
      return data;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("Sin datos de tráfico");
}

async function loadTraffic() {
  const firstLoad = !state.data;
  if (firstLoad) showStatus("loading");
  try {
    const data = await fetchTraffic();
    state.data = data;
    showStatus("ready");
    const updated = document.getElementById("traffic-updated");
    if (updated) {
      updated.classList.remove("error");
      const when = formatDateTime(data.generatedAt);
      updated.textContent = when
        ? `Actualizado el ${when} · Provincia de Córdoba (DGT)`
        : "Provincia de Córdoba (DGT)";
    }
    renderTraffic(firstLoad);
  } catch (err) {
    if (firstLoad) {
      showStatus("error");
    } else {
      const updated = document.getElementById("traffic-updated");
      if (updated && !updated.classList.contains("error")) {
        updated.classList.add("error");
        updated.textContent = "Datos no disponibles al actualizar; se muestran los últimos cargados";
      }
    }
  }
}

document.querySelectorAll(".traffic-filter").forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter || "all";
    document.querySelectorAll(".traffic-filter").forEach((other) => {
      const active = other === button;
      other.classList.toggle("is-active", active);
      other.setAttribute("aria-pressed", active ? "true" : "false");
    });
    renderList();
    renderMap(false);
  });
});

const listEl = document.getElementById("traffic-list");
if (listEl) {
  listEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-entry]");
    if (!button || !state.map) return;
    const entry = state.renderedEntries[Number(button.dataset.entry)];
    if (!entry) return;
    const mapEl = document.getElementById("traffic-map");
    if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "center" });
    state.map.flyTo(entry.latLon, Math.max(state.map.getZoom(), 11));
    setTimeout(() => entry.layer.openPopup(), 700);
  });
}

const retryButton = document.getElementById("traffic-retry");
if (retryButton) retryButton.addEventListener("click", loadTraffic);

// Keep the panel fresh: everything comes from /api/traffic, refreshed
// every 3 minutes (the proxy caches the upstream feeds for 2 minutes).
loadTraffic();
setInterval(loadTraffic, 180000);
