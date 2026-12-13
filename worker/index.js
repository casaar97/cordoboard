// Cordoboard API proxy.
//
// AUCORSA publishes GTFS Realtime JSON at api.aucorsa.es without CORS
// headers, so the browser cannot call it directly. This Worker fetches
// upstream, caches 10 seconds and adds CORS. No database, no keys.

const UPSTREAMS = {
  "/api/vehicleposition": "https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug",
  "/api/alert": "https://api.aucorsa.es/GTFSRTapi/api/alert/debug",
};
const CACHE_SECONDS = 10;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

async function handleApi(request, upstream) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api-cache" + request.url.slice(request.url.indexOf("/api/")), request.url).toString());
  const cached = await cache.match(cacheKey);
  if (cached) {
    const at = Number(cached.headers.get("x-cordoboard-at") || 0);
    if (Date.now() - at < CACHE_SECONDS * 1000) return cached;
  }
  try {
    const res = await fetch(upstream, {
      headers: { "User-Agent": "Cordoboard/0.1 (+https://cordoboard code)" },
      cf: { cacheTtl: CACHE_SECONDS },
    });
    if (!res.ok) throw new Error("upstream HTTP " + res.status);
    const body = await res.text();
    const response = new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
        "X-Cordoboard-At": String(Date.now()),
        ...CORS,
      },
    });
    await cache.put(cacheKey, response.clone());
    return response;
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 502,
      headers: { "Content-Type": "application/json", ...CORS },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { headers: CORS });
    }
    const upstream = UPSTREAMS[url.pathname];
    if (upstream) return handleApi(request, upstream);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
