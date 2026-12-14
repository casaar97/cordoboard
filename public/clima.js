"use strict";

// Weather for Cordoba from Open-Meteo (free, no API key, CORS-enabled).
// Fixed coordinates only: no geolocation.
// Verified live 2026-12-14: hourly UV field is "uv_index" (not "uv").

const WEATHER_URL =
  "https://api.open-meteo.com/v1/forecast" +
  "?latitude=37.888&longitude=-4.779&timezone=Europe%2FMadrid" +
  "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl" +
  "&hourly=temperature_2m,precipitation_probability,weather_code,uv_index,visibility" +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,precipitation_sum" +
  "&forecast_days=10";

const WMO_LABELS = {
  0: "Despejado",
  1: "Mayormente despejado",
  2: "Parcialmente nublado",
  3: "Nublado",
  45: "Niebla",
  48: "Niebla con escarcha",
  51: "Llovizna ligera",
  53: "Llovizna moderada",
  55: "Llovizna intensa",
  56: "Llovizna helada ligera",
  57: "Llovizna helada intensa",
  61: "Lluvia ligera",
  63: "Lluvia moderada",
  65: "Lluvia intensa",
  66: "Lluvia helada ligera",
  67: "Lluvia helada intensa",
  71: "Nevadas ligeras",
  73: "Nevadas moderadas",
  75: "Nevadas intensas",
  77: "Granos de nieve",
  80: "Chubascos ligeros",
  81: "Chubascos moderados",
  82: "Chubascos violentos",
  85: "Chubascos de nieve ligeros",
  86: "Chubascos de nieve intensos",
  95: "Tormenta",
  96: "Tormenta con granizo ligero",
  99: "Tormenta con granizo fuerte",
};

function weatherLabel(code) {
  return WMO_LABELS[code] || "Sin dato";
}

function iconKind(code) {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) return "snow";
  if (code === 95 || code === 96 || code === 99) return "storm";
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return "rain";
  return "cloudy";
}

const ICON_SVG_OPEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';

const CLOUD =
  '<path d="M6.5 17.5h10.6a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 7 11a3.8 3.8 0 0 0-.5 6.5z"/>';

const ICONS = {
  clear:
    ICON_SVG_OPEN +
    '<circle cx="12" cy="12" r="4"/>' +
    '<path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5 5l1.4 1.4M17.6 17.6L19 19M19 5l-1.4 1.4M6.4 17.6L5 19"/>' +
    "</svg>",
  partly:
    ICON_SVG_OPEN +
    '<circle cx="8" cy="7.5" r="2.4"/>' +
    '<path d="M8 2.5v1.4M3 7.5h1.4M4.6 4.1l1 1M11.4 4.1l-1 1"/>' +
    '<path d="M7 20h10.6a3.6 3.6 0 0 0 .4-7.16A5 5 0 0 0 8.2 14a3.4 3.4 0 0 0-1.2 6z"/>' +
    "</svg>",
  cloudy: ICON_SVG_OPEN + CLOUD + "</svg>",
  fog:
    ICON_SVG_OPEN +
    '<path d="M6.5 14h10.6a3.6 3.6 0 0 0 .4-7.16A5 5 0 0 0 7.6 8.4 3.4 3.4 0 0 0 6.5 14z"/>' +
    '<path d="M8 17.5h8M6.5 21h11"/>' +
    "</svg>",
  rain:
    ICON_SVG_OPEN +
    CLOUD +
    '<path d="M9 21l1-2.2M13 21l1-2.2M17 21l1-2.2"/>' +
    "</svg>",
  snow:
    ICON_SVG_OPEN +
    CLOUD +
    '<circle cx="9" cy="21" r="0.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="13" cy="20.4" r="0.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="17" cy="21" r="0.6" fill="currentColor" stroke="none"/>' +
    "</svg>",
  storm:
    ICON_SVG_OPEN +
    CLOUD +
    '<path d="M12 14.5l-2.2 3.2h2.6L10.2 21.5"/>' +
    "</svg>",
};

function weatherIcon(code) {
  return ICONS[iconKind(code)] || ICONS.cloudy;
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatTemp(value) {
  return isNumber(value) ? Math.round(value) + "°" : "–";
}

function formatNumber(value, digits) {
  if (!isNumber(value)) return "–";
  return value.toLocaleString("es-ES", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatTime(iso) {
  return iso && iso.length >= 16 ? iso.slice(11, 16) : "–";
}

function uvLevel(value) {
  if (!isNumber(value)) return "Sin dato";
  if (value < 3) return "Bajo";
  if (value < 6) return "Moderado";
  if (value < 8) return "Alto";
  if (value < 11) return "Muy alto";
  return "Extremo";
}

const CARDINALS = ["norte", "nordeste", "este", "sureste", "sur", "suroeste", "oeste", "noroeste"];

function cardinalName(degrees) {
  if (!isNumber(degrees)) return "";
  const index = Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
  return CARDINALS[index];
}

function formatVisibility(meters) {
  if (!isNumber(meters)) return "–";
  if (meters >= 1000) return formatNumber(meters / 1000, 1) + " km";
  return Math.round(meters) + " m";
}

function forecastDayLabel(isoDate, index) {
  if (index === 0) return "Hoy";
  const parts = String(isoDate).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return "–";
  const date = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  const weekday = date.toLocaleDateString("es-ES", { weekday: "short" }).replace(/\./g, "");
  return weekday + " " + parts[2];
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

function renderWeather(data) {
  const current = data.current || {};
  const daily = data.daily || {};
  const hourly = data.hourly || {};
  const hourIndex = currentHourIndex(data);

  const todayMax = daily.temperature_2m_max && daily.temperature_2m_max[0];
  const todayMin = daily.temperature_2m_min && daily.temperature_2m_min[0];

  setText("cur-temp", formatTemp(current.temperature_2m));
  setText("cur-condition", weatherLabel(current.weather_code));
  setText(
    "cur-feels",
    isNumber(current.apparent_temperature)
      ? "Se siente " + formatTemp(current.apparent_temperature)
      : "Se siente –"
  );
  setText(
    "cur-hilo",
    "Máx. " + formatTemp(todayMax) + "  ·  Mín. " + formatTemp(todayMin)
  );
  const curIcon = document.getElementById("cur-icon");
  if (curIcon) curIcon.innerHTML = weatherIcon(current.weather_code);

  // Hourly strip: next 24 hours from the current hour.
  const strip = document.getElementById("hourly-strip");
  if (strip) {
    const times = hourly.time || [];
    let html = "";
    for (let i = hourIndex; i < Math.min(times.length, hourIndex + 24); i += 1) {
      const time = String(times[i]);
      const hourPart = time.slice(11, 13);
      const label = i === hourIndex ? "Ahora" : (/^\d{2}$/.test(hourPart) ? hourPart + ":00" : "–");
      const code = hourly.weather_code && hourly.weather_code[i];
      const precip = hourly.precipitation_probability && hourly.precipitation_probability[i];
      const temp = hourly.temperature_2m && hourly.temperature_2m[i];
      html +=
        '<li class="hour-item">' +
        '<span class="hour-time">' + label + "</span>" +
        '<span class="hour-icon" aria-hidden="true">' + weatherIcon(code) + "</span>" +
        '<span class="hour-temp">' + formatTemp(temp) + "</span>" +
        '<span class="hour-precip">' + (isNumber(precip) ? Math.round(precip) + " %" : "–") + "</span>" +
        "</li>";
    }
    strip.innerHTML = html;
  }

  // Temperature curve for the same 24 hours (decorative; data is in the strip).
  const chart = document.getElementById("weather-chart");
  if (chart) {
    const temps = [];
    const chartTimes = hourly.time || [];
    for (let i = hourIndex; i < Math.min(chartTimes.length, hourIndex + 24); i += 1) {
      const temp = hourly.temperature_2m && hourly.temperature_2m[i];
      if (isNumber(temp)) temps.push({ index: i - hourIndex, temp, time: String(chartTimes[i]) });
    }
    if (temps.length >= 2) {
      const W = 720;
      const H = 170;
      const padX = 10;
      const padTop = 20;
      const padBottom = 28;
      const values = temps.map((p) => p.temp);
      const min = Math.min.apply(null, values);
      const max = Math.max.apply(null, values);
      const span = max - min || 1;
      const point = (p) => [
        padX + (p.index / 23) * (W - padX * 2),
        padTop + (1 - (p.temp - min) / span) * (H - padTop - padBottom),
      ];
      const linePoints = temps.map((p) => point(p).map((n) => n.toFixed(1)).join(",")).join(" ");
      const areaPoints =
        `${padX},${H - padBottom} ${linePoints} ${W - padX},${H - padBottom}`;
      let labels = "";
      temps.forEach((p, position) => {
        if (position % 4 !== 0 && position !== temps.length - 1) return;
        const [x, y] = point(p);
        const hourPart = p.time.slice(11, 13);
        const label = /^\d{2}$/.test(hourPart) ? hourPart + ":00" : "–";
        const anchor = position === 0 ? "start" : position === temps.length - 1 ? "end" : "middle";
        labels += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" font-size="11" fill="#726657">${label}</text>`;
      });
      const extreme = (wantMax) => temps.reduce(
        (best, p) => (wantMax ? (p.temp > best.temp ? p : best) : (p.temp < best.temp ? p : best)),
        temps[0]
      );
      const extremes = [extreme(true), extreme(false)];
      let extremeLabels = "";
      for (const p of extremes) {
        const [x, y] = point(p);
        const anchor = x < W / 2 ? "start" : x > W - 60 ? "end" : "middle";
        extremeLabels += `<text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="${anchor}" font-size="12" font-weight="600" fill="#241a12">${Math.round(p.temp)}°</text>`;
      }
      chart.innerHTML =
        `<svg viewBox="0 0 ${W} ${H}" role="presentation">` +
        `<polygon points="${areaPoints}" fill="#b34a24" fill-opacity="0.12"/>` +
        `<polyline points="${linePoints}" fill="none" stroke="#b34a24" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>` +
        labels + extremeLabels +
        "</svg>";
    } else {
      chart.innerHTML = "";
    }
  }

  // 10-day forecast with a min-max range bar scaled to the whole period.
  const list = document.getElementById("forecast-list");
  if (list) {
    const days = daily.time || [];
    const mins = daily.temperature_2m_min || [];
    const maxs = daily.temperature_2m_max || [];
    const all = mins.concat(maxs).filter(isNumber);
    const globalMin = all.length ? Math.min.apply(null, all) : 0;
    const globalMax = all.length ? Math.max.apply(null, all) : 1;
    const span = globalMax - globalMin || 1;
    let html = "";
    for (let i = 0; i < days.length; i += 1) {
      const code = daily.weather_code && daily.weather_code[i];
      const precip = daily.precipitation_probability_max && daily.precipitation_probability_max[i];
      const min = mins[i];
      const max = maxs[i];
      const left = isNumber(min) ? ((min - globalMin) / span) * 100 : 0;
      const width = isNumber(min) && isNumber(max)
        ? Math.min(100 - left, Math.max(4, ((max - min) / span) * 100))
        : 0;
      html +=
        '<li class="forecast-row">' +
        '<span class="forecast-day">' + forecastDayLabel(days[i], i) + "</span>" +
        '<span class="forecast-icon" aria-hidden="true">' + weatherIcon(code) + "</span>" +
        '<span class="forecast-precip">' + (isNumber(precip) ? Math.round(precip) + " %" : "–") + "</span>" +
        '<span class="forecast-min">' + formatTemp(min) + "</span>" +
        '<span class="range-track" aria-hidden="true"><span class="range-fill" style="left:' +
        left.toFixed(1) + "%;width:" + width.toFixed(1) + '%"></span></span>' +
        '<span class="forecast-max">' + formatTemp(max) + "</span>" +
        "</li>";
    }
    list.innerHTML = html;
  }

  // Detail tiles.
  setText("tile-feels", formatTemp(current.apparent_temperature));
  setText(
    "tile-feels-sub",
    isNumber(current.apparent_temperature) && isNumber(current.temperature_2m)
      ? current.apparent_temperature < current.temperature_2m - 0.5
        ? "Se siente más frío que la temperatura real"
        : current.apparent_temperature > current.temperature_2m + 0.5
          ? "Se siente más cálido que la temperatura real"
          : "Se siente como la temperatura real"
      : "–"
  );
  setText(
    "tile-humidity",
    isNumber(current.relative_humidity_2m) ? Math.round(current.relative_humidity_2m) + " %" : "–"
  );

  const windArrow = document.getElementById("tile-wind-arrow");
  if (windArrow) {
    const degrees = isNumber(current.wind_direction_10m) ? current.wind_direction_10m : null;
    windArrow.innerHTML = degrees == null ? "" :
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="transform:rotate(' +
      degrees +
      'deg)"><path d="M12 20V5M6 11l6-6 6 6"/></svg>';
  }
  setText(
    "tile-wind",
    isNumber(current.wind_speed_10m) ? Math.round(current.wind_speed_10m) + " km/h" : "–"
  );
  const windSub = [];
  if (isNumber(current.wind_direction_10m)) windSub.push("del " + cardinalName(current.wind_direction_10m));
  if (isNumber(current.wind_gusts_10m)) windSub.push("Ráfagas " + Math.round(current.wind_gusts_10m) + " km/h");
  setText("tile-wind-sub", windSub.length ? windSub.join(" · ") : "–");

  const uvNow = hourly.uv_index && hourly.uv_index[hourIndex];
  const uvMax = daily.uv_index_max && daily.uv_index_max[0];
  setText("tile-uv", isNumber(uvNow) ? formatNumber(uvNow, 1) : "–");
  setText(
    "tile-uv-sub",
    isNumber(uvMax)
      ? uvLevel(uvNow) + " · Máx. hoy " + formatNumber(uvMax, 1) + " (" + uvLevel(uvMax) + ")"
      : uvLevel(uvNow)
  );

  const precipProb = daily.precipitation_probability_max && daily.precipitation_probability_max[0];
  const precipSum = daily.precipitation_sum && daily.precipitation_sum[0];
  setText(
    "tile-precip",
    isNumber(precipSum) ? formatNumber(precipSum, 1) + " mm" : "–"
  );
  setText(
    "tile-precip-sub",
    isNumber(precipProb) ? "Prob. máx. hoy " + Math.round(precipProb) + " %" : "–"
  );

  setText(
    "tile-pressure",
    isNumber(current.pressure_msl) ? Math.round(current.pressure_msl) + " hPa" : "–"
  );
  setText("tile-visibility", formatVisibility(hourly.visibility && hourly.visibility[hourIndex]));

  const sunrise = daily.sunrise && daily.sunrise[0];
  const sunset = daily.sunset && daily.sunset[0];
  setText("tile-sun", formatTime(sunrise) + " – " + formatTime(sunset));
  setText("tile-sun-sub", "Amanecer – puesta del sol");

  const updated = document.getElementById("weather-updated");
  if (updated) {
    updated.classList.remove("error");
    const formatted = formatTime(current.time);
    const when = formatted === "–" ? "" : formatted;
    updated.textContent = when ? "Actualizado hoy a las " + when + " (Open-Meteo)" : "Open-Meteo";
  }
}

function showStatus(kind) {
  const box = document.getElementById("weather-status");
  const text = document.getElementById("weather-status-text");
  const retry = document.getElementById("weather-retry");
  const content = document.getElementById("weather-content");
  if (!box || !text || !retry) return;
  if (kind === "loading") {
    box.hidden = false;
    text.classList.remove("error");
    text.textContent = "Cargando el clima…";
    retry.hidden = true;
    if (content) content.hidden = true;
  } else if (kind === "error") {
    box.hidden = false;
    text.classList.add("error");
    text.textContent = "No se pudo cargar el clima. Comprueba tu conexión e inténtalo de nuevo.";
    retry.hidden = false;
    if (content) content.hidden = true;
    const updated = document.getElementById("weather-updated");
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

let weatherLoaded = false;

async function loadWeather(silent = false) {
  if (!silent) showStatus("loading");
  try {
    const res = await fetch(WEATHER_URL, { cache: "no-store" });
    if (!res.ok) throw new Error("Open-Meteo HTTP " + res.status);
    const data = await res.json();
    if (!data || !data.current || !data.hourly || !data.daily) {
      throw new Error("Respuesta de Open-Meteo incompleta");
    }
    renderWeather(data);
    weatherLoaded = true;
    showStatus("ready");
  } catch (err) {
    if (silent && weatherLoaded) {
      const updated = document.getElementById("weather-updated");
      if (updated && !updated.classList.contains("error")) {
        updated.classList.add("error");
        updated.textContent = "Datos no disponibles al actualizar; se muestran los últimos cargados";
      }
    } else {
      showStatus("error");
    }
  }
}

const retryButton = document.getElementById("weather-retry");
if (retryButton) retryButton.addEventListener("click", () => loadWeather());

loadWeather();
// Silent refresh every 10 minutes: content stays on screen while it reloads.
setInterval(() => loadWeather(true), 10 * 60 * 1000);
