"use strict";

// Shared board search, MkDocs-style: typing shows instant matching
// results in a dropdown (boards, bus lines, stops); arrow keys + Enter
// or tap/click navigates. The board list is code; lines and stops are
// built lazily from data.json on first search (that file is regenerated
// weekly by the GTFS refresh workflow, so nothing is baked in by hand).
// Nothing is fetched on page load: the landing stays data-free until
// the visitor actually types a search.

// Every .board-search input on the page gets the same dropdown: the
// topbar one everywhere, plus the landing's centred one on the home page.
const searchInputs = document.querySelectorAll(
  ".board-search input[type='search']"
);

const BOARD_PAGES = [
  { title: "Autobuses", url: "autobuses.html", keywords: "aucorsa bus transporte lineas mapa paradas" },
  { title: "Tráfico", url: "trafico.html", keywords: "coches obras radares dgt viales circulacion accidentes retenciones" },
  { title: "Meteorología", url: "clima.html", keywords: "clima tiempo temperatura pronostico viento uv precipitacion lluvia" },
  { title: "Calidad del aire", url: "calidad-del-aire.html", keywords: "contaminacion aqi pm2.5 pm10 ozono no2 salud" },
];

function normalize(text) {
  return String(text).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Write the D.C. token in one form only ("D.C.") in live alert texts:
// the AUCORSA feed writes "Dc", "DC" and "D.C." for the same token, and
// a glued "D.C.Sanitaria" gains its missing space. A letter after the
// token ("D.Campo") keeps the text unchanged. No lookbehind: older
// Safari rejects it and would break the whole script.
function normalizeDcToken(text) {
  return String(text || "")
    .replace(/(^|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ])([Dd]\.?[Cc]\.)([A-ZÁÉÍÓÚÜÑ])/g, "$1D.C. $3")
    .replace(/(^|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ])([Dd]\.?[Cc]\.?)(?![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])/g, "$1D.C.");
}

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Compute the path to the landing page from the current URL.
// On the landing it is "./". On /autobuses.html it is "./".
// On /autobuses/<ref> and /paradas/<id> it is "../".
function homePath() {
  const path = location.pathname.replace(/\/+$/, "");
  if (path.endsWith("/autobuses") || /\/(autobuses|paradas)\/[^/]+$/.test(path)) return "../";
  return "./";
}

function makeEntry(title, subtitle, url, keywords) {
  return {
    title,
    subtitle: subtitle || "",
    url,
    titleNorm: normalize(title),
    haystack: normalize(`${title} ${subtitle || ""} ${keywords || ""}`),
  };
}

function boardEntries() {
  return [
    makeEntry("Portada", "", "", "inicio principal home"),
    ...BOARD_PAGES.map((b) => makeEntry(b.title, "", b.url, b.keywords)),
  ];
}

function publicLineRef(route) {
  const overrides = { "42": "TR", "60": "N1", "66": "QM" };
  const override = overrides[String(route.id || "")];
  if (override) return override;
  const name = String(route.name || route.id || "");
  return /^\d+$/.test(name) ? String(parseInt(name, 10)) : name;
}

function lineNameFromLong(long) {
  const text = String(long || "").trim();
  const match = text.match(/^L[0-9A-Za-z-]*:\s*(.+)$/);
  const candidate = (match ? match[1] : text).trim();
  return candidate && !/^\d+$/.test(candidate) ? candidate : "";
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dphi = ((lat2 - lat1) * Math.PI) / 180;
  const dlambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

// Same clustering as scripts/generate-stop-pages.py: stops sharing a
// name and within 250 m of each other form one stop page, whose URL is
// the smallest stop id in the cluster.
function stopClusters(stops) {
  const byName = new Map();
  for (const stop of stops) {
    const key = normalize(stop.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(stop);
  }
  const clusters = [];
  for (const group of byName.values()) {
    const sorted = [...group].sort((a, b) => Number(a.id) - Number(b.id));
    const groupClusters = [];
    for (const stop of sorted) {
      const cluster = groupClusters.find((candidate) =>
        candidate.some(
          (member) =>
            haversineMeters(stop.lat, stop.lon, member.lat, member.lon) <= 250
        )
      );
      if (cluster) cluster.push(stop);
      else groupClusters.push([stop]);
    }
    clusters.push(...groupClusters);
  }
  return clusters;
}

function buildIndexFromGtfs(data) {
  const entries = boardEntries();
  const stopsById = new Map();
  for (const stop of data.stops || []) stopsById.set(String(stop.id), stop.name || "");
  const refsByStop = new Map();
  for (const route of data.routes || []) {
    const directions = route.directions || [];
    if (!directions.length) continue;
    const ref = publicLineRef(route);
    let subtitle = lineNameFromLong(route.long);
    if (!subtitle) {
      const firstDirection = directions[0];
      const first = firstDirection.stops && stopsById.get(String(firstDirection.stops[0]));
      const last =
        firstDirection.stops &&
        stopsById.get(String(firstDirection.stops[firstDirection.stops.length - 1]));
      subtitle = first && last && first !== last ? `${first} - ${last}` : "";
    }
    entries.push(
      makeEntry(`Línea ${ref}`, subtitle, `autobuses/${encodeURIComponent(ref)}`, `${route.long || ""} linea ${ref}`)
    );
    for (const direction of directions) {
      for (const stopId of direction.stops || []) {
        const key = String(stopId);
        if (!refsByStop.has(key)) refsByStop.set(key, []);
        const refs = refsByStop.get(key);
        if (!refs.includes(ref)) refs.push(ref);
      }
    }
  }
  const servedStops = (data.stops || []).filter(
    (stop) => stop.name && refsByStop.has(String(stop.id))
  );
  for (const cluster of stopClusters(servedStops)) {
    const refs = [];
    for (const stop of cluster) {
      for (const ref of refsByStop.get(String(stop.id)) || []) {
        if (!refs.includes(ref)) refs.push(ref);
      }
    }
    if (!refs.length) continue;
    const counts = new Map();
    let title = cluster[0].name;
    let best = -1;
    for (const stop of cluster) {
      const count = (counts.get(stop.name) || 0) + 1;
      counts.set(stop.name, count);
      if (count > best) {
        best = count;
        title = stop.name;
      }
    }
    entries.push(
      makeEntry(
        title,
        `Parada · Línea ${refs.slice(0, 4).join(", ")}${refs.length > 4 ? ` +${refs.length - 4}` : ""}`,
        `paradas/${encodeURIComponent(String(cluster[0].id))}`,
        `parada ${refs.join(" ")}`
      )
    );
  }
  return { entries };
}

let searchIndex = null;
let searchIndexPromise = null;

async function ensureSearchIndex() {
  if (searchIndex && searchIndex.entries.length > BOARD_PAGES.length + 1) return searchIndex;
  if (!searchIndexPromise) {
    searchIndexPromise = (async () => {
      try {
        const res = await fetch(homePath() + "data.json");
        if (!res.ok) throw new Error("data.json HTTP " + res.status);
        searchIndex = buildIndexFromGtfs(await res.json());
      } catch (err) {
        if (!searchIndex) searchIndex = { entries: boardEntries() };
      }
      return searchIndex;
    })();
  }
  return searchIndexPromise;
}

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length];
}

// Lunr-style fuzzy: the token is within a small edit distance of a word.
function fuzzyWordMatch(token, text) {
  const maxDistance = token.length <= 5 ? 1 : 2;
  return text
    .split(/[^a-z0-9.]+/)
    .filter(Boolean)
    .some(
      (word) =>
        Math.abs(word.length - token.length) <= maxDistance &&
        editDistance(token, word) <= maxDistance
    );
}

function scoreEntry(entry, tokens) {
  let score = 0;
  for (const token of tokens) {
    if (entry.titleNorm === token) score += 50;
    else if (entry.titleNorm.startsWith(token)) score += 30;
    else if (entry.titleNorm.includes(token)) score += 20;
    else if (entry.haystack.includes(token)) score += 10;
    else if (fuzzyWordMatch(token, entry.titleNorm)) score += 5;
    else if (fuzzyWordMatch(token, entry.haystack)) score += 2;
    else return -1;
  }
  return score;
}

function searchEntries(query) {
  const tokens = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || !searchIndex) return [];
  return searchIndex.entries
    .map((entry) => ({ entry, score: scoreEntry(entry, tokens) }))
    .filter((result) => result.score >= 0)
    .sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title, "es"))
    .slice(0, 8)
    .map((result) => result.entry);
}

function wireSearchInput(searchInput, searchNumber) {
  const form = searchInput.closest(".board-search");
  const resultsBox = document.createElement("div");
  resultsBox.className = "search-results";
  resultsBox.id =
    searchNumber === 0
      ? "board-search-results"
      : "board-search-results-" + (searchNumber + 1);
  resultsBox.hidden = true;
  if (form) form.appendChild(resultsBox);
  searchInput.setAttribute("role", "combobox");
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.setAttribute("aria-controls", resultsBox.id);
  searchInput.setAttribute("autocomplete", "off");

  let activeIndex = -1;

  function resultLinks() {
    return [...resultsBox.querySelectorAll(".search-result")];
  }

  function setActive(index) {
    const links = resultLinks();
    if (!links.length) return;
    activeIndex = ((index % links.length) + links.length) % links.length;
    links.forEach((link, i) => link.classList.toggle("is-active", i === activeIndex));
  }

  function hideResults() {
    resultsBox.hidden = true;
    searchInput.setAttribute("aria-expanded", "false");
  }

  function renderResults(query) {
    // One dropdown at a time: pages with two searches (landing) must
    // not leave the other bar's stale results showing.
    document.querySelectorAll(".search-results").forEach((box) => {
      if (box !== resultsBox) box.hidden = true;
    });
    document
      .querySelectorAll(".board-search input[type='search']")
      .forEach((input) => {
        if (input !== searchInput) input.setAttribute("aria-expanded", "false");
      });
    const results = searchEntries(query);
    if (!results.length) {
      resultsBox.innerHTML = `<p class="search-empty">Sin resultados para «${escapeHtml(query.trim())}»</p>`;
      activeIndex = -1;
    } else {
      resultsBox.innerHTML = results
        .map(
          (entry, i) =>
            `<a class="search-result${i === 0 ? " is-active" : ""}" href="${homePath() + entry.url}" role="option">` +
            `<span class="search-result-title">${escapeHtml(entry.title)}</span>` +
            (entry.subtitle ? `<span class="search-result-sub">${escapeHtml(entry.subtitle)}</span>` : "") +
            `</a>`
        )
        .join("");
      activeIndex = 0;
    }
    resultsBox.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
  }

  function searchNow() {
    const query = searchInput.value;
    if (!query.trim()) {
      hideResults();
      return;
    }
    if (!searchIndex) searchIndex = { entries: boardEntries() };
    renderResults(query);
    ensureSearchIndex().then(() => {
      if (searchInput.value === query && query.trim()) renderResults(query);
    });
  }

  searchInput.addEventListener("input", searchNow);
  searchInput.addEventListener("focus", () => {
    if (searchInput.value.trim()) searchNow();
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (resultsBox.hidden) searchNow();
      setActive(activeIndex + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const link = resultLinks()[activeIndex] || resultLinks()[0];
      if (link) location.href = link.href;
    } else if (event.key === "Escape") {
      hideResults();
    }
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest(".board-search") !== form) hideResults();
  });
  document.addEventListener("keydown", (event) => {
    const active = document.activeElement;
    const typingInSearch =
      active && active.closest && active.closest(".board-search");
    if (event.key === "/" && !typingInSearch) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  return { input: searchInput, searchNow };
}

const wiredSearches = [...searchInputs].map((input, index) =>
  wireSearchInput(input, index)
);

if (wiredSearches.length) {
  const params = new URLSearchParams(location.search);
  if (params.get("q")) {
    wiredSearches[0].input.value = params.get("q");
    wiredSearches[0].searchNow();
  }
}

// Shared geolocation button for every Leaflet map: centres on the
// device position (explicit user tap, browser permission prompt) and
// drops a marker plus accuracy circle. Nothing is stored or sent
// anywhere; Leaflet's locate() only talks to the browser. Bottom-right
// corner, above the fullscreen button where maps have one: the
// right-thumb spot Google Maps uses for "my location".
function addLocateControl(mapInstance) {
  if (!mapInstance || typeof L === "undefined") return;
  if (!navigator.geolocation) return;
  const control = L.control({ position: "bottomright" });
  let marker = null;
  let accuracyCircle = null;
  let statusTimer = null;
  control.onAdd = function () {
    const el = L.DomUtil.create("div", "map-locate-control");
    el.innerHTML =
      `<button type="button" class="map-fullscreen-btn map-locate-btn" aria-pressed="false" ` +
      `aria-label="Centrar en mi ubicación" title="Centrar en mi ubicación">` +
      `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
      `<circle cx="12" cy="12" r="6.5" stroke="currentColor" stroke-width="2"/>` +
      `<circle cx="12" cy="12" r="2" fill="currentColor"/>` +
      `<path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>` +
      `</button>` +
      `<div class="map-locate-status" role="status" hidden></div>`;
    L.DomEvent.disableClickPropagation(el);
    L.DomEvent.disableScrollPropagation(el);
    const btn = el.querySelector(".map-locate-btn");
    const status = el.querySelector(".map-locate-status");
    const showStatus = (text, ms) => {
      status.textContent = text;
      status.hidden = false;
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = setTimeout(() => {
        status.hidden = true;
      }, ms);
    };
    btn.addEventListener("click", () => {
      btn.classList.add("is-locating");
      btn.setAttribute("aria-pressed", "true");
      showStatus("Buscando tu ubicación…", 12000);
      mapInstance.locate({
        setView: true,
        maxZoom: 16,
        watch: false,
        enableHighAccuracy: true,
        timeout: 10000,
      });
    });
    mapInstance.on("locationfound", (event) => {
      btn.classList.remove("is-locating");
      showStatus("Estás aquí", 3500);
      if (!marker) {
        marker = L.circleMarker(event.latlng, {
          radius: 8,
          color: "#fffdf8",
          weight: 2.5,
          fillColor: "#2f6fed",
          fillOpacity: 1,
        }).bindPopup("Tu ubicación");
        accuracyCircle = L.circle(event.latlng, {
          radius: event.accuracy || 0,
          color: "#2f6fed",
          weight: 1,
          opacity: 0.5,
          fillColor: "#2f6fed",
          fillOpacity: 0.08,
        });
        marker.addTo(mapInstance);
        accuracyCircle.addTo(mapInstance);
      } else {
        marker.setLatLng(event.latlng);
        accuracyCircle.setLatLng(event.latlng);
        accuracyCircle.setRadius(event.accuracy || 0);
      }
    });
    mapInstance.on("locationerror", () => {
      btn.classList.remove("is-locating");
      btn.setAttribute("aria-pressed", "false");
      showStatus("No se pudo obtener tu ubicación", 4000);
    });
    return el;
  };
  control.addTo(mapInstance);
  return control;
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

// No live previews on the landing: it must load fast and fetch nothing.
// Data previews live inside each board page, for people who go in.
