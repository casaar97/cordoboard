// Proxy for the DGT DATEX II feeds (incidents + traffic cameras).
// Upstream sends no CORS headers, so the browser cannot call it directly.
// The DGT publishes both feeds without a key through its national access
// point. Only records in the province of Cordoba are kept. The feeds are
// ~5 MB and ~4 MB of XML, are parsed with plain regex (no XML dependency),
// and the result is held in module cache for 2 minutes plus edge cache.

const INCIDENTS_URL =
  "https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml";
const CAMERAS_URL =
  "https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml";
const CACHE_TTL_MS = 2 * 60 * 1000;

let cache = { at: 0, body: null };

function decodeXml(text) {
  return String(text || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function tagValues(block, name) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[A-Za-z0-9]+:)?${name}>`,
    "g"
  );
  const values = [];
  for (const match of block.matchAll(re)) {
    const value = decodeXml(match[1]).trim();
    if (value) values.push(value);
  }
  return values;
}

function firstTag(block, name) {
  return tagValues(block, name)[0] || "";
}

function toNumber(text) {
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : null;
}

function pointCoordinates(block) {
  const re =
    /<(?:[A-Za-z0-9]+:)?pointCoordinates>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?pointCoordinates>/g;
  const points = [];
  for (const match of block.matchAll(re)) {
    const lat = toNumber(firstTag(match[1], "latitude"));
    const lon = toNumber(firstTag(match[1], "longitude"));
    if (lat !== null && lon !== null && (lat !== 0 || lon !== 0)) {
      points.push({ lat, lon });
    }
  }
  return points;
}

function isCordoba(values) {
  return values.some(
    (value) =>
      value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toUpperCase() === "CORDOBA"
  );
}

const CAUSE_PRIORITY = {
  accident: 0,
  vehicleObstruction: 1,
  obstruction: 1,
  infrastructureDamageObstruction: 1,
  abnormalTraffic: 2,
  poorEnvironment: 3,
  environmentalObstruction: 3,
  roadMaintenance: 4,
  roadOrCarriagewayOrLaneManagement: 4,
};

function parseIncidents(xml) {
  const recordRe =
    /<(?:[A-Za-z0-9]+:)?situationRecord\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?situationRecord>/g;
  const byKey = new Map();
  for (const match of xml.matchAll(recordRe)) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    if (!isCordoba(tagValues(body, "province"))) continue;
    const points = pointCoordinates(body);
    if (!points.length) continue;
    const kms = tagValues(body, "kilometerPoint").map(toNumber).filter((v) => v !== null);
    const idAttr = /id="([^"]+)"/.exec(attrs);
    const incident = {
      id: firstTag(body, "situationRecordCreationReference") || (idAttr ? idAttr[1] : ""),
      cause: firstTag(body, "causeType"),
      subtype:
        firstTag(body, "roadMaintenanceType") ||
        firstTag(body, "vehicleObstructionType") ||
        firstTag(body, "accidentType") ||
        firstTag(body, "obstructionType") ||
        "",
      road: firstTag(body, "roadName"),
      kmFrom: kms.length ? kms[0] : null,
      kmTo: kms.length > 1 ? kms[1] : kms.length ? kms[0] : null,
      lat: points[0].lat,
      lon: points[0].lon,
      lat2: points.length > 1 ? points[1].lat : null,
      lon2: points.length > 1 ? points[1].lon : null,
      direction: firstTag(body, "tpegDirection"),
      municipalities: [...new Set(tagValues(body, "municipality"))],
      startTime: firstTag(body, "overallStartTime"),
      endTime: firstTag(body, "overallEndTime"),
      severity: firstTag(body, "severity"),
      speedLimit: toNumber(firstTag(body, "temporarySpeedLimit")),
      laneUsage: firstTag(body, "laneUsage"),
    };
    // The DGT repeats a segment once per lane regime. Keep one card per
    // segment, preferring the all-lanes record when both are present.
    const key = [
      incident.cause,
      incident.road,
      incident.kmFrom,
      incident.kmTo,
      incident.direction,
      incident.lat,
      incident.lon,
      incident.lat2,
      incident.lon2,
      incident.startTime,
    ].join("|");
    const existing = byKey.get(key);
    if (!existing || (existing.laneUsage !== "allLanesCompleteCarriageway" && incident.laneUsage === "allLanesCompleteCarriageway")) {
      byKey.set(key, incident);
    }
  }
  return [...byKey.values()].sort((a, b) => {
    const pa = CAUSE_PRIORITY[a.cause] ?? 5;
    const pb = CAUSE_PRIORITY[b.cause] ?? 5;
    if (pa !== pb) return pa - pb;
    const byRoad = a.road.localeCompare(b.road, "es");
    if (byRoad) return byRoad;
    return (a.kmFrom ?? 0) - (b.kmFrom ?? 0);
  });
}

function parseCameras(xml) {
  const deviceRe =
    /<(?:[A-Za-z0-9]+:)?device\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?device>/g;
  const cameras = [];
  for (const match of xml.matchAll(deviceRe)) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    if (!isCordoba(tagValues(body, "province"))) continue;
    const points = pointCoordinates(body);
    const url = firstTag(body, "deviceUrl");
    if (!points.length || !url) continue;
    const idAttr = /id="([^"]+)"/.exec(attrs);
    cameras.push({
      id: idAttr ? idAttr[1] : url,
      road: firstTag(body, "roadName"),
      km: toNumber(firstTag(body, "kilometerPoint")),
      lat: points[0].lat,
      lon: points[0].lon,
      direction: firstTag(body, "tpegDirection"),
      destination: firstTag(body, "roadDestination"),
      url,
      updated: firstTag(body, "lastUpdateOfDeviceInformation"),
    });
  }
  return cameras.sort((a, b) => {
    const byRoad = a.road.localeCompare(b.road, "es");
    if (byRoad) return byRoad;
    return (a.km ?? 0) - (b.km ?? 0);
  });
}

async function fetchText(url) {
  const upstream = await fetch(url, {
    headers: { "User-Agent": "Cordoboard/0.1" },
  });
  if (!upstream.ok) throw new Error("upstream HTTP " + upstream.status + " " + url);
  return upstream.text();
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  try {
    if (cache.body && Date.now() - cache.at < CACHE_TTL_MS) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
      res.status(200).send(cache.body);
      return;
    }
    const [incidentsResult, camerasResult] = await Promise.allSettled([
      fetchText(INCIDENTS_URL).then(parseIncidents),
      fetchText(CAMERAS_URL).then(parseCameras),
    ]);
    if (incidentsResult.status === "rejected") throw incidentsResult.reason;
    const camerasFailed = camerasResult.status === "rejected";
    const payload = {
      generatedAt: new Date().toISOString(),
      incidents: incidentsResult.value,
      cameras: camerasFailed ? [] : camerasResult.value,
      camerasError: camerasFailed,
      sources: { incidents: INCIDENTS_URL, cameras: CAMERAS_URL },
    };
    const body = JSON.stringify(payload);
    cache = { at: Date.now(), body };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
    res.status(200).send(body);
  } catch (err) {
    res.status(502).json({ error: String(err) });
  }
}
