// Proxy for the AUCORSA GTFS Realtime vehicle positions feed.
// Upstream sends no CORS headers, so the browser cannot call it directly.
// The dashboard polls this route every 12 s; edge cache holds 10 s.

const UPSTREAM =
  "https://api.aucorsa.es/GTFSRTapi/api/vehicleposition/debug";

function pickFields(source, fields) {
  if (!source || typeof source !== "object") return source;
  return Object.fromEntries(
    fields
      .filter((field) => Object.hasOwn(source, field))
      .map((field) => [field, source[field]]),
  );
}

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
    // Keep only client and motion-ticket fields; never expose license plates.
    const bodyFeed = {
      header: pickFields(feed.header, ["timestamp"]),
      entity: (feed.entity || []).map((entity) => {
        const result = pickFields(entity, ["id"]);
        if (entity.vehicle) {
          const vehicle = pickFields(entity.vehicle, [
            "trip",
            "position",
            "timestamp",
            "vehicle",
            "occupancyStatus",
          ]);
          if (vehicle.trip) vehicle.trip = pickFields(vehicle.trip, ["routeId"]);
          if (vehicle.position) {
            vehicle.position = pickFields(vehicle.position, [
              "latitude",
              "longitude",
              "speed",
              "odometer",
            ]);
          }
          if (vehicle.vehicle) {
            vehicle.vehicle = pickFields(vehicle.vehicle, ["id"]);
          }
          result.vehicle = vehicle;
        }
        return result;
      }),
    };
    const body = JSON.stringify(bodyFeed);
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
