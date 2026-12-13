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
      location.href = "./index.html?q=" + encodeURIComponent(searchInput.value);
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

// Landing live count on the Autobuses card (snapshot first, then APIs).
const liveCount = document.getElementById("live-count");
if (liveCount) {
  const tries = [
    () => fetch("api/vehicleposition", { cache: "no-store" }),
    () => fetch("data/vehicleposition.json", { cache: "no-store" }),
    () => fetch("https://cordoboard.vercel.app/api/vehicleposition", { cache: "no-store" }),
  ];
  (async () => {
    for (const attempt of tries) {
      try {
        const res = await attempt();
        if (!res.ok) continue;
        const feed = await res.json();
        const count = (feed.entity || []).length;
        if (count > 0) {
          liveCount.textContent = `${count} autobuses en servicio ahora mismo`;
          return;
        }
      } catch (err) { /* try next source */ }
    }
  })();
}
