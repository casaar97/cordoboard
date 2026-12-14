// Proxy for the DGT DATEX II incidents feed, plus two location inventories
// fetched automatically on every cache miss (nothing baked into the repo):
// the DGT fixed speed-camera inventory and the Cordoba council city
// traffic-camera GeoJSON. Upstreams send no CORS headers, so the browser
// cannot call them directly. Only Cordoba records are kept. The feeds are
// parsed with plain regex / JSON (no XML dependency), and the result is
// held in module cache for 2 minutes plus edge cache.

const INCIDENTS_URL =
  "https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml";
const RADARS_URL =
  "https://nap.dgt.es/datex2/dgt/PredefinedLocationsPublication/radares/content.xml";
const CITY_CAMERAS_PACKAGE_URL =
  "https://datosabiertos.cordoba.es/ckan/api/3/action/package_show?id=camaras-de-trafico";
const CITY_CAMERAS_PAGE_URL =
  "https://datosabiertos.cordoba.es/ckan/dataset/camaras-de-trafico";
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
    `<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[A-Za-z0-9_]+:)?${name}>`,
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
    /<(?:[A-Za-z0-9_]+:)?pointCoordinates>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?pointCoordinates>/g;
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
    /<(?:[A-Za-z0-9_]+:)?situationRecord\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?situationRecord>/g;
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

// Fixed speed cameras (CABINACINEMOMETRO points) in the DGT cinemometer
// inventory, province INE 14 (Cordoba) only. Average-speed sections (CVM)
// are not fixed cabins and are excluded.
function parseRadars(xml) {
  // predefinedLocation elements nest (an outer location wraps an inner
  // point location plus a reference-point extension), so match open/close
  // pairs by depth instead of a non-greedy regex.
  const tokenRe = /<(\/?)(?:[A-Za-z0-9_]+:)?predefinedLocation\b([^>]*)>/g;
  const radars = [];
  const stack = [];
  for (const match of xml.matchAll(tokenRe)) {
    const isClose = match[1] === "/";
    const attrs = match[2] || "";
    if (!isClose) {
      if (!attrs.trimEnd().endsWith("/")) stack.push({ attrs, start: match.index });
      continue;
    }
    const open = stack.pop();
    if (!open || !open.attrs.includes("CABINACINEMOMETRO")) continue;
    const body = xml.slice(open.start, match.index + match[0].length);
    if (firstTag(body, "provinceINEIdentifier") !== "14") continue;
    const points = pointCoordinates(body);
    if (!points.length) continue;
    const distance = toNumber(firstTag(body, "referencePointDistance"));
    radars.push({
      road: firstTag(body, "roadNumber"),
      km: distance !== null ? distance / 1000 : null,
      lat: points[0].lat,
      lon: points[0].lon,
    });
  }
  return radars.sort((a, b) => {
    const byRoad = a.road.localeCompare(b.road, "es");
    if (byRoad) return byRoad;
    return (a.km ?? 0) - (b.km ?? 0);
  });
}

// City traffic cameras from the Cordoba council open-data GeoJSON (name +
// coordinates only). The resource URL is resolved through the CKAN API so
// no resource id is baked in.
async function fetchCityCameras() {
  const pkg = JSON.parse(await fetchText(CITY_CAMERAS_PACKAGE_URL));
  const resources = (pkg && pkg.result && pkg.result.resources) || [];
  const geojson = resources.find(
    (r) => (r.format || "").toUpperCase() === "GEOJSON" && r.url
  );
  if (!geojson) throw new Error("city cameras GeoJSON resource not found");
  const data = JSON.parse(await fetchText(geojson.url));
  const cameras = [];
  for (const feature of data.features || []) {
    const coords = feature && feature.geometry && feature.geometry.coordinates;
    const name = feature && feature.properties && feature.properties.name;
    if (!Array.isArray(coords) || coords.length < 2 || !name) continue;
    const lon = toNumber(coords[0]);
    const lat = toNumber(coords[1]);
    if (lat === null || lon === null) continue;
    cameras.push({ name: String(name), lat, lon });
  }
  return cameras.sort((a, b) => a.name.localeCompare(b.name, "es"));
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
    const [incidentsResult, radarsResult, cityCamerasResult] =
      await Promise.allSettled([
        fetchText(INCIDENTS_URL).then(parseIncidents),
        fetchText(RADARS_URL).then(parseRadars),
        fetchCityCameras(),
      ]);
    if (incidentsResult.status === "rejected") throw incidentsResult.reason;
    const payload = {
      generatedAt: new Date().toISOString(),
      incidents: incidentsResult.value,
      radars: radarsResult.status === "fulfilled" ? radarsResult.value : [],
      cityCameras:
        cityCamerasResult.status === "fulfilled" ? cityCamerasResult.value : [],
      sources: {
        incidents: INCIDENTS_URL,
        radars: RADARS_URL,
        cityCameras: CITY_CAMERAS_PAGE_URL,
      },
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
