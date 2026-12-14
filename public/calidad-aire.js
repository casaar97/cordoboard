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

async function loadAir() {
  showStatus("loading");
  try {
    const res = await fetch(AIR_URL, { cache: "no-store" });
    if (!res.ok) throw new Error("Open-Meteo AQ HTTP " + res.status);
    const data = await res.json();
    if (!data || !data.current || !data.hourly) {
      throw new Error("Respuesta de Open-Meteo incompleta");
    }
    renderAir(data);
    showStatus("ready");
  } catch (err) {
    showStatus("error");
  }
}

const retryButton = document.getElementById("air-retry");
if (retryButton) retryButton.addEventListener("click", loadAir);

loadAir();
