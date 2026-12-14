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
