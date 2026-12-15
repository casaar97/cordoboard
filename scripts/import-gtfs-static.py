#!/usr/bin/env python3
"""Import the official AUCORSA GTFS static feed into public/data.json.

Input: a local GTFS zip path, or --url. The --url mode sends header
"ApiKey" with the value of the environment variable NAP_API_KEY. The
script never prints, stores, or writes the key. It prints the downloaded
byte count, not the URL, because a URL can carry a token. Without a zip
path and without --url, or without NAP_API_KEY when --url is used, it
exits with a message and code 1.

Output (--output, default public/data.json):

{
  "meta": {
    "feedStart": "2026-12-01",       # earliest service date, or null
    "feedEnd": "2027-02-15",         # latest service date, or null
    "version": "a1b2c3d4e5f6",       # first 12 hex digits of zip SHA-256
    "built": "2026-12-14T10:00:00Z"  # UTC build time of this run
  },
  "routes": [
    {
      "id": "R1",                    # route_id
      "name": "1",                   # route_short_name, else route_id
      "long": "Hospital - Levante",  # route_long_name
      "color": "#B34A24",            # route_color, GTFS default #FFFFFF
      "text": "#FFFFFF",             # route_text_color, else luma choice
      "directions": [                # one item per trip pattern:
                                      # distinct direction_id + shape_id
        {
          "direction": 0,            # direction_id, 0 when the feed omits it
          "headsign": "Levante",     # template trip headsign, or null
          "shape": "SHP_1",          # shape_id, or null
          "trips": 42,               # trips with this pattern in the feed
          "stops": ["S1", "S2"],     # stop ids in travel order
          "times": [0, 210],         # arrival seconds after trip start
          "points": [[37.8893, -4.7798]]  # polyline, 5-decimal coordinates
        }
      ]
    }
  ],
  "stops": [
    {"id": "S1", "name": "Hospital", "lat": 37.8893, "lon": -4.7798}
  ]
}

Rules:

- The template trip of a pattern starts earliest; ties take the lowest
  trip_id. Its stop order and times define the pattern. A future arrivals
  board can add times[i] to a trip start time to schedule one stop.
- "points" is the shape polyline in shape_pt_sequence order. Every point
  is kept and rounded to 5 decimals. Without a shape, the pattern uses
  its stop coordinates.
- "text" is route_text_color when the feed sets it. Otherwise it is black
  when the color luma (BT.601: 0.299 R + 0.587 G + 0.114 B) is at least
  128, and white when it is lower.
- "stops" holds the stops that stop_times references and that carry valid
  coordinates. A stop_times row that names an unknown stop is skipped.
- Stop names write the D.C. token in one form only, "D.C.". The feed
  also writes "Dc" and "D.C"; clean_stop_name unifies them and adds the
  missing space in a glued "D.C.Sanitaria".
- A missing arrival time keeps the previous stop's seconds.
- feedStart and feedEnd cover calendar.txt and calendar_dates.txt dates.
  A feed without both files gets null.
- A route without trips keeps an empty directions array.
- The output is deterministic on a given zip: keys are sorted, arrays
  follow the rules above, and only meta.built changes between runs.
  Compare meta.version for feed drift in CI.
- Optional files missing from the zip do not stop the import:
  shapes.txt (points fall back to stop coordinates), calendar.txt and
  calendar_dates.txt (service dates become null), agency.txt (warning).
  routes.txt, trips.txt, stop_times.txt and stops.txt are required.
"""
import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public" / "data.json"
KEY_ENV = "NAP_API_KEY"
REQUIRED = ("routes.txt", "trips.txt", "stop_times.txt", "stops.txt")
HEX = set("0123456789abcdefABCDEF")
NO_TIME = 24 * 3600 * 100  # sorts trips without times last
DC_GLUED_RE = re.compile(
    r"(?<![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])([Dd]\.?[Cc]\.)([A-ZÁÉÍÓÚÜÑ])")
DC_TOKEN_RE = re.compile(
    r"(?<![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])[Dd]\.?[Cc]\.?(?![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])")


def fail(message):
    print(f"import-gtfs-static: {message}", file=sys.stderr)
    sys.exit(1)


def read_source(args):
    """Return the feed zip bytes from --url or from the local path."""
    if args.url and args.feed:
        fail("give a zip path or --url, not both")
    if args.url:
        key = os.environ.get(KEY_ENV, "").strip()
        if not key:
            fail(f"--url needs the {KEY_ENV} environment variable; "
                 "export it and run again")
        request = urllib.request.Request(args.url, headers={"ApiKey": key})
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                data = response.read()
        except urllib.error.URLError as exc:
            fail(f"download failed: {exc}")
        print(f"downloaded {len(data)} bytes")
        return data
    if args.feed:
        try:
            with open(args.feed, "rb") as handle:
                return handle.read()
        except OSError as exc:
            fail(f"cannot read {args.feed}: {exc.strerror}")
    fail("give a GTFS zip path or --url")


def member_name(archive, name):
    """Return the zip member for a GTFS file, or None."""
    for info in archive.infolist():
        if info.filename.split("/")[-1].lower() == name:
            return info.filename
    return None


def table(archive, name):
    """Return the rows of a GTFS file as dicts. A missing file is []."""
    member = member_name(archive, name)
    if member is None:
        return []
    with archive.open(member) as handle:
        text = io.TextIOWrapper(handle, encoding="utf-8-sig",
                                errors="replace")
        return list(csv.DictReader(text))


def value(row, name):
    """Return a stripped GTFS field, or "" when the row lacks it."""
    cell = row.get(name)
    return cell.strip() if isinstance(cell, str) else ""


def parse_seconds(text):
    """Parse HH:MM:SS into seconds. Hours may pass 24. Invalid: None."""
    parts = text.split(":")
    if len(parts) != 3:
        return None
    try:
        hours, minutes, seconds = (int(part) for part in parts)
    except ValueError:
        return None
    return hours * 3600 + minutes * 60 + seconds


def parse_date(text):
    """Turn YYYYMMDD into YYYY-MM-DD, or None."""
    if len(text) == 8 and text.isdigit():
        return f"{text[:4]}-{text[4:6]}-{text[6:]}"
    return None


def parse_color(text, default):
    """Return #RRGGBB for a GTFS color field, or the default."""
    text = text.lstrip("#")
    if len(text) == 6 and set(text) <= HEX:
        return "#" + text.upper()
    return default


def clean_stop_name(name):
    """Return a stop name with every D.C. token written as "D.C.".

    The feed writes the same token as "Dc", "D.C" and "D.C.". A glued
    "D.C.Sanitaria" gains its missing space. A letter after the token
    ("D.Campo") keeps the name unchanged.
    """
    text = DC_GLUED_RE.sub(r"D.C. \2", name)
    return DC_TOKEN_RE.sub("D.C.", text)


def luma_text(color):
    """Pick black or white text for a #RRGGBB color (BT.601 luma)."""
    parts = [int(color[i:i + 2], 16) for i in (1, 3, 5)]
    luma = 0.299 * parts[0] + 0.587 * parts[1] + 0.114 * parts[2]
    return "#000000" if luma >= 128 else "#FFFFFF"


def load_shapes(archive):
    """Return shape_id -> [[lat, lon], ...] with 5-decimal coordinates."""
    shapes = {}
    for row in table(archive, "shapes.txt"):
        shape_id = value(row, "shape_id")
        try:
            sequence = int(value(row, "shape_pt_sequence"))
            lat = float(value(row, "shape_pt_lat"))
            lon = float(value(row, "shape_pt_lon"))
        except ValueError:
            continue
        shapes.setdefault(shape_id, []).append((sequence, lat, lon))
    return {shape_id: [[round(lat, 5), round(lon, 5)]
                       for _, lat, lon in sorted(points)]
            for shape_id, points in shapes.items()}


def load_stop_times(archive):
    """Group stop_times by trip. Each trip holds (sequence, row, dict)."""
    trips = {}
    for index, row in enumerate(table(archive, "stop_times.txt")):
        trip_id = value(row, "trip_id")
        if not trip_id:
            continue
        try:
            sequence = int(value(row, "stop_sequence"))
        except ValueError:
            sequence = index
        trips.setdefault(trip_id, []).append((sequence, index, row))
    for rows in trips.values():
        rows.sort(key=lambda item: (item[0], item[1]))
    return trips


def trip_start(stop_times, trip_id):
    """Return the first arrival seconds of a trip, or NO_TIME."""
    for _, _, stop_time in stop_times.get(trip_id, []):
        seconds = parse_seconds(value(stop_time, "arrival_time"))
        if seconds is None:
            seconds = parse_seconds(value(stop_time, "departure_time"))
        return NO_TIME if seconds is None else seconds
    return NO_TIME


def pattern_stops(stop_times, trip_id, known_stops):
    """Return [(stop_id, seconds after trip start)] in travel order."""
    result = []
    previous = 0
    first = None
    for _, _, stop_time in stop_times.get(trip_id, []):
        stop_id = value(stop_time, "stop_id")
        if stop_id not in known_stops:
            continue
        seconds = parse_seconds(value(stop_time, "arrival_time"))
        if seconds is None:
            seconds = parse_seconds(value(stop_time, "departure_time"))
        if seconds is None:
            seconds = previous
        if first is None:
            first = seconds
        result.append((stop_id, seconds - first))
        previous = seconds
    return result


def service_window(archive):
    """Return (feedStart, feedEnd) from calendar and calendar_dates."""
    starts = []
    ends = []
    for row in table(archive, "calendar.txt"):
        start = parse_date(value(row, "start_date"))
        end = parse_date(value(row, "end_date"))
        if start:
            starts.append(start)
        if end:
            ends.append(end)
    for row in table(archive, "calendar_dates.txt"):
        date = parse_date(value(row, "date"))
        if date:
            starts.append(date)
            ends.append(date)
    return (min(starts) if starts else None, max(ends) if ends else None)


def build(archive, version):
    """Return the data.json object for an open GTFS zip."""
    if member_name(archive, "agency.txt") is None:
        print("agency.txt missing; continuing", file=sys.stderr)
    if member_name(archive, "shapes.txt") is None:
        print("shapes.txt missing; direction points fall back to "
              "stop coordinates", file=sys.stderr)
    if (member_name(archive, "calendar.txt") is None
            and member_name(archive, "calendar_dates.txt") is None):
        print("calendar.txt and calendar_dates.txt missing; feedStart "
              "and feedEnd are null", file=sys.stderr)

    known_stops = set()
    stops = {}
    for row in table(archive, "stops.txt"):
        stop_id = value(row, "stop_id")
        if not stop_id:
            continue
        known_stops.add(stop_id)
        try:
            lat = float(value(row, "stop_lat"))
            lon = float(value(row, "stop_lon"))
        except ValueError:
            print(f"stop {stop_id} has invalid coordinates; "
                  "skipped from stops", file=sys.stderr)
            continue
        stops[stop_id] = {"id": stop_id,
                          "name": clean_stop_name(value(row, "stop_name")),
                          "lat": lat, "lon": lon}

    referenced = set()
    stop_times = load_stop_times(archive)
    for rows in stop_times.values():
        for _, _, stop_time in rows:
            stop_id = value(stop_time, "stop_id")
            if stop_id in stops:
                referenced.add(stop_id)

    # One pattern per distinct route_id + direction_id + shape_id.
    patterns = {}
    pattern_trips = {}
    for row in table(archive, "trips.txt"):
        trip_id = value(row, "trip_id")
        route_id = value(row, "route_id")
        if not trip_id or not route_id:
            continue
        direction = value(row, "direction_id")
        direction = int(direction) if direction in ("0", "1") else 0
        shape = value(row, "shape_id") or None
        key = (route_id, direction, shape)
        pattern_trips[key] = pattern_trips.get(key, 0) + 1
        start = trip_start(stop_times, trip_id)
        previous = patterns.get(key)
        if previous is None or (start, trip_id) < previous[0]:
            patterns[key] = ((start, trip_id), row)

    shapes = load_shapes(archive)
    directions_by_route = {}
    for (route_id, direction, shape), (_, template) in patterns.items():
        visit_list = pattern_stops(stop_times, value(template, "trip_id"),
                                   known_stops)
        stop_ids = [stop_id for stop_id, _ in visit_list]
        if shape and shape in shapes:
            points = shapes[shape]
        else:
            points = [[stops[s]["lat"], stops[s]["lon"]]
                      for s in stop_ids if s in stops]
        directions_by_route.setdefault(route_id, []).append({
            "direction": direction,
            "headsign": value(template, "trip_headsign") or None,
            "shape": shape,
            "trips": pattern_trips.get((route_id, direction, shape), 0),
            "stops": stop_ids,
            "times": [offset for _, offset in visit_list],
            "points": points,
        })

    routes_by_id = {}
    for row in table(archive, "routes.txt"):
        route_id = value(row, "route_id")
        if route_id:
            routes_by_id.setdefault(route_id, row)

    routes = []
    for route_id in sorted(routes_by_id):
        row = routes_by_id[route_id]
        color = parse_color(value(row, "route_color"), "#FFFFFF")
        text = parse_color(value(row, "route_text_color"), "")
        routes.append({
            "id": route_id,
            "name": value(row, "route_short_name") or route_id,
            "long": value(row, "route_long_name"),
            "color": color,
            "text": text or luma_text(color),
            "directions": sorted(
                directions_by_route.get(route_id, []),
                key=lambda item: (item["direction"], item["shape"] or "")),
        })

    feed_start, feed_end = service_window(archive)
    return {
        "meta": {
            "feedStart": feed_start,
            "feedEnd": feed_end,
            "version": version,
            "built": datetime.now(timezone.utc)
                     .strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        "routes": routes,
        "stops": [stops[s] for s in sorted(stops) if s in referenced],
    }


def main():
    parser = argparse.ArgumentParser(
        description="Import an AUCORSA GTFS static zip into "
                    "public/data.json.")
    parser.add_argument("feed", nargs="?", metavar="ZIP",
                        help="local GTFS static zip path")
    parser.add_argument("--url",
                        help="GTFS zip URL; sends ApiKey from NAP_API_KEY")
    parser.add_argument("--output", default=str(OUT),
                        help=f"output path, default {OUT}")
    args = parser.parse_args()

    data = read_source(args)
    version = hashlib.sha256(data).hexdigest()[:12]
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        fail(f"not a zip file: {exc}")
    with archive:
        missing = [name for name in REQUIRED
                   if member_name(archive, name) is None]
        if missing:
            fail("missing required GTFS file(s): " + ", ".join(missing))
        result = build(archive, version)

    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(result, sort_keys=True, ensure_ascii=False)
                    + "\n", encoding="utf-8")

    directions = sum(len(route["directions"]) for route in result["routes"])
    print(f"wrote {path}: {len(result['routes'])} routes, "
          f"{directions} directions, {len(result['stops'])} stops, "
          f"version {version}")


if __name__ == "__main__":
    main()
