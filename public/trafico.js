"use strict";

// Traffic for the province of Cordoba from the DGT DATEX II feeds, through
// the /api/traffic proxy (the DGT sends no CORS headers): active incidents
// and the DGT cameras on the A-4. No API key; Cordoba province only.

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
  cameraLayer: null,
  cityCameraLayer: null,
  cityCameras: null,
  renderedEntries: [],
  renderedCameraKey: "",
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
  const cameras = (state.data && state.data.cameras) || [];
  const cityCount = incidents.filter((i) =>
    (i.municipalities || []).some((m) => normalizeText(m) === "CORDOBA")
  ).length;
  const summary = document.getElementById("traffic-summary-text");
  if (summary) {
    summary.textContent =
      `${incidents.length} incidencias activas en la provincia de Córdoba · ` +
      `${cityCount} en el municipio de Córdoba · ${cameras.length} cámaras DGT`;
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
  let saved = null;
  try { saved = localStorage.getItem("cordoboard-map-style"); } catch (err) { /* private mode */ }
  (saved === "classic" ? classic : navigation).addTo(map);
  let userChoseBase = false;
  L.control.layers(
    { "Navegación": navigation, "Clásico": classic },
    null,
    { position: "topright", collapsed: true }
  ).addTo(map);
  map.on("baselayerchange", (e) => {
    userChoseBase = true;
    try {
      localStorage.setItem("cordoboard-map-style", e.name === "Clásico" ? "classic" : "navigation");
    } catch (err) { /* private mode */ }
  });
  // If the navigation tiles never arrive (blocked network/adblocker),
  // fall back to the classic tiles instead of a blank grey map.
  let tileErrors = 0;
  navigationBase.on("tileerror", () => {
    tileErrors += 1;
    if (tileErrors < 3 || userChoseBase || !map.hasLayer(navigation)) return;
    map.removeLayer(navigation);
    classic.addTo(map);
    try { localStorage.setItem("cordoboard-map-style", "classic"); } catch (err) { /* private mode */ }
    const inputs = document.querySelectorAll(".leaflet-control-layers-base input");
    if (inputs[0]) inputs[0].checked = false;
    if (inputs[1]) inputs[1].checked = true;
  });

  state.cityCameraLayer = L.layerGroup().addTo(map);
  state.incidentLayer = L.layerGroup().addTo(map);
  state.cameraLayer = L.layerGroup().addTo(map);
  renderCityCameraLayer();
  map.on("popupopen", (event) => {
    const popupEl = event.popup && event.popup.getElement ? event.popup.getElement() : null;
    const link = popupEl ? popupEl.querySelector("[data-camera-anchor]") : null;
    if (!link) return;
    link.addEventListener("click", (clickEvent) => {
      clickEvent.preventDefault();
      focusCamera(link.dataset.cameraAnchor);
    });
  });
  state.map = map;
}

function focusCamera(cameraId) {
  const card = document.getElementById(`camera-${cameraId}`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("flash");
  setTimeout(() => card.classList.remove("flash"), 2600);
}

// City traffic cameras: the Cordoba council publishes only their location
// (open-data inventory, February 2024), baked into camaras-ciudad.json.
// No image or stream is published for these cameras, so the map shows a
// location point only and says so in the popup.
function renderCityCameraLayer() {
  if (!state.cityCameraLayer || !state.cityCameras) return;
  state.cityCameraLayer.clearLayers();
  for (const camera of state.cityCameras) {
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

async function loadCityCameras() {
  try {
    const res = await fetch("camaras-ciudad.json", { cache: "no-store" });
    if (!res.ok) throw new Error("City cameras HTTP " + res.status);
    const data = await res.json();
    state.cityCameras = Array.isArray(data) ? data : [];
    renderCityCameraLayer();
  } catch (err) { /* the rest of the panel works without this layer */ }
}

function renderMap(fitBounds) {
  initMap();
  const map = state.map;
  if (!map || !state.incidentLayer || !state.cameraLayer) {
    const el = document.getElementById("traffic-map");
    if (el && typeof L === "undefined") {
      el.innerHTML = '<p class="panel-note">No se pudo cargar el mapa.</p>';
    }
    return;
  }
  state.incidentLayer.clearLayers();
  state.cameraLayer.clearLayers();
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

  for (const camera of state.data.cameras || []) {
    if (!isNumber(camera.lat) || !isNumber(camera.lon)) continue;
    bounds.push([camera.lat, camera.lon]);
    const direction = DIRECTION_LABELS[camera.direction];
    const anchorId = String(camera.id || "").replace(/[^A-Za-z0-9_-]/g, "");
    L.circleMarker([camera.lat, camera.lon], {
      radius: 8,
      color: "#12594f",
      weight: 3,
      fillColor: "#fffdf8",
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>${escapeHtml(roadKmLabel(camera))}</strong><br>Cámara de la DGT` +
        (direction ? ` · Sentido ${escapeHtml(direction)}` : "") +
        (anchorId ? `<br><a href="#camera-${escapeHtml(anchorId)}" data-camera-anchor="${escapeHtml(anchorId)}">Ver la imagen abajo</a>` : "")
      )
      .addTo(state.cameraLayer);
  }

  if (fitBounds && bounds.length) {
    map.fitBounds(bounds, { padding: [24, 24] });
  }
}

function renderCameras() {
  const grid = document.getElementById("camera-grid");
  if (!grid) return;
  const cameras = (state.data && state.data.cameras) || [];
  const key = cameras.map((c) => `${c.id}|${c.url}`).join(",");
  if (key === state.renderedCameraKey) return;
  state.renderedCameraKey = key;
  if (!cameras.length) {
    grid.innerHTML =
      '<p class="panel-note">Ahora mismo la DGT no publica cámaras en la provincia de Córdoba.</p>';
    return;
  }
  const bust = Date.now();
  grid.innerHTML = cameras
    .map((camera) => {
      const anchorId = String(camera.id || "").replace(/[^A-Za-z0-9_-]/g, "");
      const direction = DIRECTION_LABELS[camera.direction];
      const title = roadKmLabel(camera);
      const separator = String(camera.url).includes("?") ? "&" : "?";
      return (
        `<article class="panel camera-card" id="camera-${escapeHtml(anchorId)}">` +
        `<h3 class="camera-card-title">${escapeHtml(title)}${direction ? ` · ${escapeHtml(direction)}` : ""}</h3>` +
        `<img src="${escapeHtml(camera.url)}${separator}t=${bust}" data-camera-url="${escapeHtml(camera.url)}" alt="Cámara de tráfico de la DGT en ${escapeHtml(title)}" loading="lazy">` +
        `<p class="camera-caption">Imagen de la DGT. <a href="${escapeHtml(camera.url)}" target="_blank" rel="noopener">Abrir la imagen original</a></p>` +
        `</article>`
      );
    })
    .join("");
  const updated = document.getElementById("camera-updated");
  if (updated) {
    updated.hidden = false;
    updated.textContent = "La DGT publica una imagen nueva aproximadamente cada 10 minutos; aquí se muestra la última publicada.";
  }
}

function refreshCameraImages() {
  const images = document.querySelectorAll("#camera-grid img[data-camera-url]");
  const bust = Date.now();
  images.forEach((img) => {
    const base = img.dataset.cameraUrl;
    const separator = base.includes("?") ? "&" : "?";
    img.src = `${base}${separator}t=${bust}`;
  });
  const updated = document.getElementById("camera-updated");
  if (updated && images.length) {
    updated.hidden = false;
    updated.textContent = "La DGT publica una imagen nueva aproximadamente cada 10 minutos; aquí se muestra la última publicada.";
  }
}

function renderTraffic(fitBounds) {
  renderSummary();
  renderList();
  renderMap(fitBounds);
  renderCameras();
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
    if (!Array.isArray(data.cameras)) data.cameras = [];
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

const cameraGrid = document.getElementById("camera-grid");
if (cameraGrid) {
  cameraGrid.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!img || img.tagName !== "IMG") return;
      const card = img.closest(".camera-card");
      if (!card || card.querySelector(".camera-error-note")) return;
      const note = document.createElement("p");
      note.className = "camera-caption camera-error-note";
      note.textContent = "No se pudo cargar esta imagen ahora. Prueba con «Actualizar imágenes».";
      card.appendChild(note);
    },
    true
  );
}

const retryButton = document.getElementById("traffic-retry");
if (retryButton) retryButton.addEventListener("click", loadTraffic);

const cameraRefreshButton = document.getElementById("camera-refresh");
if (cameraRefreshButton) cameraRefreshButton.addEventListener("click", refreshCameraImages);

// Keep the panel fresh: incidents every 3 minutes (the proxy caches the DGT
// feeds for 2 minutes), camera images every minute.
loadTraffic();
loadCityCameras();
setInterval(loadTraffic, 180000);
setInterval(refreshCameraImages, 60000);
