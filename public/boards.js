"use strict";

// Shared board search. On the landing it filters the board cards live.
// On a board page there are no cards, so Enter navigates home with ?q=.

const searchInput = document.getElementById("board-search-input");

function normalize(text) {
  return String(text).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function filterBoards(query) {
  const q = normalize(query).trim();
  let visible = 0;
  document.querySelectorAll(".board-card").forEach((card) => {
    const haystack = normalize(card.dataset.search || card.textContent);
    const show = !q || haystack.includes(q);
    card.style.display = show ? "" : "none";
    if (show) visible += 1;
  });
  const empty = document.getElementById("no-results");
  if (empty) empty.hidden = visible > 0;
  return visible;
}

// Compute the path to the landing page from the current URL.
// On the landing it is "./". On /autobuses.html it is "./". On /autobuses/<ref> it is "../".
function homePath() {
  const path = location.pathname.replace(/\/+$/, "");
  if (path.endsWith("/autobuses") || /\/autobuses\/[^/]+$/.test(path)) return "../";
  return "./";
}

if (searchInput) {
  const params = new URLSearchParams(location.search);
  const isLanding = Boolean(document.querySelector(".board-card"));
  if (params.get("q")) searchInput.value = params.get("q");

  searchInput.addEventListener("input", () => {
    if (isLanding) filterBoards(searchInput.value);
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (isLanding) {
      const first = document.querySelector(".board-card:not([style*='none'])");
      if (first && first.getAttribute("href")) location.href = first.getAttribute("href");
    } else {
      location.href = homePath() + "?q=" + encodeURIComponent(searchInput.value);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement !== searchInput) {
      event.preventDefault();
      searchInput.focus();
    }
  });
  if (isLanding && params.get("q")) filterBoards(params.get("q"));
}

// Topbar clock (plain text, every page): HH:MM:SS in Europe/Madrid.
const topbarClock = document.querySelector(".topbar-clock");
if (topbarClock) {
  const tickClock = () => {
    topbarClock.textContent = new Date().toLocaleTimeString("en-GB", {
      hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit",
      timeZone: "Europe/Madrid",
    });
  };
  tickClock();
  setInterval(tickClock, 1000);
}

// Landing live weather on the Clima card: current temperature + condition (Open-Meteo).
const weatherLive = document.getElementById("weather-live");
if (weatherLive) {
  const wmoLabels = {
    0: "Despejado", 1: "Mayormente despejado", 2: "Parcialmente nublado", 3: "Nublado",
    45: "Niebla", 48: "Niebla con escarcha", 51: "Llovizna ligera", 53: "Llovizna moderada",
    55: "Llovizna intensa", 56: "Llovizna helada ligera", 57: "Llovizna helada intensa",
    61: "Lluvia ligera", 63: "Lluvia moderada", 65: "Lluvia intensa",
    66: "Lluvia helada ligera", 67: "Lluvia helada intensa", 71: "Nevadas ligeras",
    73: "Nevadas moderadas", 75: "Nevadas intensas", 77: "Granos de nieve",
    80: "Chubascos ligeros", 81: "Chubascos moderados", 82: "Chubascos violentos",
    85: "Chubascos de nieve ligeros", 86: "Chubascos de nieve intensos",
    95: "Tormenta", 96: "Tormenta con granizo ligero", 99: "Tormenta con granizo fuerte",
  };
  const url =
    "https://api.open-meteo.com/v1/forecast?latitude=37.888&longitude=-4.779" +
    "&timezone=Europe%2FMadrid&current=temperature_2m,weather_code&forecast_days=1";
  (async () => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("Open-Meteo HTTP " + res.status);
      const data = await res.json();
      const current = data && data.current;
      if (!current || !Number.isFinite(current.temperature_2m)) throw new Error("Sin datos");
      const label = wmoLabels[current.weather_code] || "Sin dato";
      weatherLive.textContent = Math.round(current.temperature_2m) + "° · " + label + " ahora en Córdoba";
    } catch (err) {
      weatherLive.textContent = "Clima no disponible ahora";
    }
  })();
}

// Landing live air quality on its card: European AQI + band (Open-Meteo).
const airLive = document.getElementById("air-live");
if (airLive) {
  const airUrl =
    "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=37.888&longitude=-4.779&domains=cams_global" +
    "&timezone=Europe%2FMadrid&current=european_aqi&forecast_days=1";
  (async () => {
    try {
      const res = await fetch(airUrl, { cache: "no-store" });
      if (!res.ok) throw new Error("Open-Meteo AQ HTTP " + res.status);
      const data = await res.json();
      const aqi = data && data.current && data.current.european_aqi;
      if (!Number.isFinite(aqi)) throw new Error("Sin datos");
      const band = aqi <= 20 ? "Buena" : aqi <= 40 ? "Aceptable" : aqi <= 60 ? "Moderada"
        : aqi <= 80 ? "Mala" : aqi <= 100 ? "Muy mala" : "Extremadamente mala";
      airLive.textContent = "ICA " + Math.round(aqi) + " · " + band + " ahora en Córdoba";
    } catch (err) {
      airLive.textContent = "Calidad del aire no disponible ahora";
    }
  })();
}

// Landing live count on the Trafico card: active incidents in the province
// and DGT cameras, from the /api/traffic proxy.
const trafficLive = document.getElementById("traffic-live");
if (trafficLive) {
  const trafficTries = [
    () => fetch("api/traffic", { cache: "no-store" }),
    () => fetch("https://cordoboard.vercel.app/api/traffic", { cache: "no-store" }),
  ];
  (async () => {
    for (const attempt of trafficTries) {
      try {
        const res = await attempt();
        if (!res.ok) continue;
        const data = await res.json();
        const incidents = Array.isArray(data.incidents) ? data.incidents.length : 0;
        const cameras = Array.isArray(data.cameras) ? data.cameras.length : 0;
        trafficLive.textContent =
          `${incidents} incidencias en la provincia ahora mismo · ${cameras} cámaras DGT en la A-4`;
        return;
      } catch (err) { /* try next source */ }
    }
    trafficLive.textContent = "Tráfico no disponible ahora";
  })();
}

// Landing live count on the Autobuses card (snapshot first, then APIs).
const liveCount = document.getElementById("live-count");
if (liveCount) {
  const tries = [
    () => fetch("api/vehicleposition", { cache: "no-store" }),
    () => fetch("https://cordoboard.vercel.app/api/vehicleposition", { cache: "no-store" }),
  ];
  (async () => {
    let anyOk = false;
    for (const attempt of tries) {
      try {
        const res = await attempt();
        if (!res.ok) continue;
        anyOk = true;
        const feed = await res.json();
        const count = (feed.entity || []).filter((e) => e.vehicle).length;
        if (count > 0) {
          liveCount.textContent = `${count} autobuses en servicio ahora mismo`;
          return;
        }
        liveCount.textContent = "Sin autobuses en servicio ahora";
        return;
      } catch (err) { /* try next source */ }
    }
    if (!anyOk) {
      liveCount.textContent = "No se pudo cargar el conteo en directo";
    }
  })();
}
