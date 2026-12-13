// Proxy for the AUCORSA GTFS Realtime vehicle positions feed.
// Upstream sends no CORS headers, so the browser cannot call it directly.
// The dashboard polls this route every 12 s; edge cache holds 10 s.

const UPSTREAM =
  "https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  try {
    const upstream = await fetch(UPSTREAM, {
      headers: { "User-Agent": "Cordoboard/0.1" },
    });
    if (!upstream.ok) throw new Error("upstream HTTP " + upstream.status);
    const feed = JSON.parse(await upstream.text());
    // Never publish license plates: the dashboard does not use them.
    for (const entity of feed.entity || []) {
      const vehicle = entity.vehicle && entity.vehicle.vehicle;
      if (vehicle) delete vehicle.licensePlate;
    }
    const body = JSON.stringify(feed);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Cache-Control",
      "public, s-maxage=10, stale-while-revalidate=30",
    );
    res.status(200).send(body);
  } catch (err) {
    res.status(502).json({ error: String(err) });
  }
}
