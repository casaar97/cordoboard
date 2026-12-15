"use strict";

// Air quality for Cordoba from the Open-Meteo air-quality API
// (CAMS model via Copernicus): free, no API key, fixed coordinates.

const AIR_URL =
  "https://air-quality-api.open-meteo.com/v1/air-quality" +
  "?latitude=37.888&longitude=-4.779&domains=cams_global&timezone=Europe%2FMadrid" +
  "&current=european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,dust" +
  "&hourly=european_aqi" +
  "&forecast_days=2";

// European AQI bands (EEA scale).
const AQI_BANDS = [
  { max: 20, label: "Buena", color: "#12594f", advice: "Aire limpio. Actividades al aire libre sin problema." },
  { max: 40, label: "Aceptable", color: "#6e8b1f", advice: "Calidad aceptable. Solo las personas especialmente sensibles deberían vigilar posibles síntomas." },
  { max: 60, label: "Moderada", color: "#b7791f", advice: "Puede afectar a personas sensibles. Si notas molestias, modera el ejercicio intenso al aire libre." },
  { max: 80, label: "Mala", color: "#df6a1f", advice: "Las personas sensibles pueden notar efectos. Limita el ejercicio intenso y prolongado al aire libre." },
  { max: 100, label: "Muy mala", color: "#d92b2b", advice: "Evita el ejercicio intenso al aire libre si eres sensible a la contaminación." },
  { max: Infinity, label: "Extremadamente mala", color: "#8e1f4f", advice: "Evita hacer ejercicio al aire libre y mantén las ventanas cerradas en las horas centrales del día." },
];

function aqiBand(value) {
  if (!isNumber(value)) return null;
  return AQI_BANDS.find((b) => value <= b.max) || AQI_BANDS[AQI_BANDS.length - 1];
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatValue(value) {
  if (!isNumber(value)) return "–";
  return value.toLocaleString("es-ES", { maximumFractionDigits: 1 });
}

function formatTime(iso) {
  return iso && iso.length >= 16 ? iso.slice(11, 16) : "–";
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function currentHourIndex(data) {
  const times = (data.hourly && data.hourly.time) || [];
  const currentTime = data.current && data.current.time ? String(data.current.time).slice(0, 13) : "";
  const found = times.findIndex((t) => String(t).slice(0, 13) === currentTime);
  if (found >= 0) return found;
  const full = data.current && data.current.time ? String(data.current.time) : "";
  const after = times.findIndex((t) => String(t) >= full);
  return after >= 0 ? after : 0;
}

function renderAir(data) {
  const current = data.current || {};
  const hourly = data.hourly || {};
  const band = aqiBand(current.european_aqi);

  const valueEl = document.getElementById("aqi-value");
  if (valueEl && isNumber(current.european_aqi)) valueEl.textContent = Math.round(current.european_aqi);
  const bandEl = document.getElementById("aqi-band");
  if (bandEl && band) {
    bandEl.textContent = band.label;
    bandEl.style.background = band.color;
  }
  setText("aqi-advice", band ? band.advice : "Sin dato de índice en este momento.");

  setText("tile-pm25", formatValue(current.pm2_5));
  setText("tile-pm10", formatValue(current.pm10));
  setText("tile-ozone", formatValue(current.ozone));
  setText("tile-no2", formatValue(current.nitrogen_dioxide));
  setText("tile-so2", formatValue(current.sulphur_dioxide));
  setText("tile-co", formatValue(current.carbon_monoxide));
  setText("tile-dust", formatValue(current.dust));

  const start = currentHourIndex(data);
  const times = hourly.time || [];
  const values = hourly.european_aqi || [];
  const today = current.time ? String(current.time).slice(0, 10) : "";
  const todayValues = values.filter((v, i) => isNumber(v) && String(times[i]).slice(0, 10) === today);
  const maxToday = todayValues.length ? Math.max.apply(null, todayValues) : null;
  setText("tile-aqi-max", isNumber(maxToday) ? Math.round(maxToday) : "–");
  const maxBand = aqiBand(maxToday);
  setText("tile-aqi-max-sub", maxBand ? maxBand.label + " hoy" : "Sin dato hoy");

  const bars = document.getElementById("aqi-bars");
  if (bars) {
    const slice = [];
    for (let i = start; i < Math.min(times.length, start + 24); i += 1) {
      slice.push({ index: i, time: String(times[i]), value: values[i] });
    }
    const scaleMax = Math.max(100, ...slice.map((s) => s.value).filter(isNumber), 1);
    bars.innerHTML = slice.map((s, position) => {
      const hourPart = s.time.slice(11, 13);
      const hour = /^\d{2}$/.test(hourPart) ? hourPart + ":00" : "–";
      const label = position === 0 ? "Ahora" : hour;
      const v = isNumber(s.value) ? s.value : 0;
      const height = Math.max(3, (v / scaleMax) * 100);
      const b = aqiBand(s.value);
      const colour = b ? b.color : "#e4d9c8";
      return `<div class="aqi-bar-col">` +
        `<span class="aqi-bar-val">${isNumber(s.value) ? Math.round(s.value) : "–"}</span>` +
        `<span class="aqi-bar" style="height:${height.toFixed(1)}%;background:${colour}"></span>` +
        `<span class="aqi-bar-hour">${label}</span></div>`;
    }).join("");
  }

  const updated = document.getElementById("air-updated");
  if (updated) {
    updated.classList.remove("error");
    const formatted = formatTime(current.time);
    updated.textContent = formatted === "–"
      ? "Modelo CAMS vía Open-Meteo"
      : "Actualizado hoy a las " + formatted + " (modelo CAMS vía Open-Meteo)";
  }
}

function showStatus(kind) {
  const box = document.getElementById("air-status");
  const text = document.getElementById("air-status-text");
  const retry = document.getElementById("air-retry");
  const content = document.getElementById("air-content");
  if (!box || !text || !retry) return;
  if (kind === "loading") {
    box.hidden = false;
    text.classList.remove("error");
    text.textContent = "Cargando la calidad del aire…";
    retry.hidden = true;
    if (content) content.hidden = true;
  } else if (kind === "error") {
    box.hidden = false;
    text.classList.add("error");
    text.textContent = "No se pudo cargar la calidad del aire. Comprueba tu conexión e inténtalo de nuevo.";
    retry.hidden = false;
    if (content) content.hidden = true;
    const updated = document.getElementById("air-updated");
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

let airLoaded = false;
let airGridLayer = null;

async function loadAir(silent = false) {
  if (!silent) showStatus("loading");
  try {
    const res = await fetch(AIR_URL, { cache: "no-store" });
    if (!res.ok) throw new Error("Open-Meteo AQ HTTP " + res.status);
    const data = await res.json();
    if (!data || !data.current || !data.hourly) {
      throw new Error("Respuesta de Open-Meteo incompleta");
    }
    renderAir(data);
    airLoaded = true;
    showStatus("ready");
  } catch (err) {
    if (silent && airLoaded) {
      const updated = document.getElementById("air-updated");
      if (updated && !updated.classList.contains("error")) {
        updated.classList.add("error");
        updated.textContent = "Datos no disponibles al actualizar; se muestran los últimos cargados";
      }
    } else {
      showStatus("error");
    }
  }
}

const retryButton = document.getElementById("air-retry");
if (retryButton) retryButton.addEventListener("click", () => loadAir());

loadAir();
// Silent refresh every 10 minutes: panel and grid map reload in place.
setInterval(() => {
  loadAir(true);
  loadAirGrid();
}, 10 * 60 * 1000);

// Coloured zone map: one CAMS grid point every ~20 km around Cordoba,
// each drawn as a circle coloured by its European AQI band.
const AQ_GRID_LATS = [37.55, 37.75, 37.95, 38.15];
const AQ_GRID_LONS = [-5.15, -4.95, -4.75, -4.55];
const AQ_GRID_URL = (() => {
  const points = [];
  for (const lat of AQ_GRID_LATS) for (const lon of AQ_GRID_LONS) points.push([lat, lon]);
  return (
    "https://air-quality-api.open-meteo.com/v1/air-quality" +
    "?latitude=" + points.map((p) => p[0]).join(",") +
    "&longitude=" + points.map((p) => p[1]).join(",") +
    "&domains=cams_global&current=european_aqi,pm2_5&timezone=Europe%2FMadrid"
  );
})();

function initAirMap() {
  const el = document.getElementById("aq-map");
  if (!el || typeof L === "undefined") return;
  const map = L.map("aq-map").setView([37.85, -4.85], 9);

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
  airGridLayer = L.layerGroup().addTo(map);
  loadAirGrid();
}

function loadAirGrid() {
  if (!airGridLayer || typeof L === "undefined") return;
  fetch(AQ_GRID_URL, { cache: "no-store" })
    .then((res) => {
      if (!res.ok) throw new Error("Open-Meteo AQ grid HTTP " + res.status);
      return res.json();
    })
    .then((items) => {
      const list = Array.isArray(items) ? items : [items];
      const layer = L.layerGroup();
      for (const item of list) {
        const current = item && item.current;
        const band = current ? aqiBand(current.european_aqi) : null;
        if (!band || !isNumber(item.latitude) || !isNumber(item.longitude)) continue;
        const pm25 = isNumber(current.pm2_5) ? formatValue(current.pm2_5) : "–";
        L.circle([item.latitude, item.longitude], {
          radius: 10000,
          color: "#fffdf8",
          weight: 1.5,
          fillColor: band.color,
          fillOpacity: 0.55,
        })
          .bindTooltip(
            `Índice ${Math.round(current.european_aqi)} · ${band.label}<br>PM2.5 ${pm25} µg/m³`,
            { sticky: true }
          )
          .addTo(layer);
      }
      airGridLayer.clearLayers();
      layer.eachLayer((child) => child.addTo(airGridLayer));
    })
    .catch(() => {
      if (!airGridLayer.getLayers().length) {
        const el = document.getElementById("aq-map");
        if (el) el.innerHTML = '<p class="panel-note">No se pudo cargar el mapa de la zona.</p>';
      }
    });
}
initAirMap();
