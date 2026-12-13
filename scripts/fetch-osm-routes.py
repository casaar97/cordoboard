#!/usr/bin/env python3
"""Fetch AUCORSA urban bus route geometry from OpenStreetMap.

The official GTFS static feed needs credentials (NAP ApiKey or AUCORSA
Basic auth), so v1 draws routes from the OSM route relations, which carry
ref, name and colour per line. Run again to refresh public/routes.json.
"""
import json
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

# OSM relation ids for the urban AUCORSA lines (both directions where mapped).
RELATIONS = [
    2972358, 2972359, 7426351, 7491943, 7514159, 7531093, 7531203, 7666872,
    7687143, 7701950, 7704557, 7704558, 7718726, 7728718, 7732213, 7751361,
    11640940, 11640941, 11650743, 11655461, 11656182, 11656183, 11659692,
    11659693, 11662851, 11666614, 11666615, 11671777, 11681849, 11681850,
    11681851, 17033511,
]

API = "https://www.openstreetmap.org/api/0.6/relation/{id}/full"
OUT = Path(__file__).resolve().parent.parent / "public" / "routes.json"
MIN_STEP = 0.00007  # degrees, about 8 m; drops dense OSM shape points


def fetch_relation(relation_id):
    req = urllib.request.Request(
        API.format(id=relation_id),
        headers={"User-Agent": "Cordoboard/0.1 (fetch-osm-routes.py)"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return ET.fromstring(res.read())


def stitch(root):
    nodes = {}
    node_tags = {}
    ways = {}
    relation = None
    for el in root:
        if el.tag == "node":
            nodes[el.get("id")] = (round(float(el.get("lat")), 5),
                                   round(float(el.get("lon")), 5))
            node_tags[el.get("id")] = {t.get("k"): t.get("v")
                                       for t in el.findall("tag")}
        elif el.tag == "way":
            ways[el.get("id")] = [nd.get("ref") for nd in el.findall("nd")]
        elif el.tag == "relation":
            relation = el
    tags = {t.get("k"): t.get("v") for t in relation.findall("tag")}
    member_ways = [m.get("ref") for m in relation.findall("member")
                   if m.get("type") == "way"]
    stops = []
    for member in relation.findall("member"):
        if member.get("type") != "node":
            continue
        node_id = member.get("ref")
        if node_id not in nodes:
            continue
        if stops and stops[-1]["nodeId"] == int(node_id):
            continue
        stop_tags = node_tags.get(node_id, {})
        lat, lon = nodes[node_id]
        stops.append({
            "nodeId": int(node_id),
            "name": stop_tags.get("name", ""),
            "ref": stop_tags.get("ref", ""),
            "lat": lat,
            "lon": lon,
        })

    segments_ids = []
    current = []
    for way_id in member_ways:
        w = ways.get(way_id, [])
        if not w:
            continue
        if not current:
            current = list(w)
        elif w[0] == current[-1]:
            current.extend(w[1:])
        elif w[-1] == current[-1]:
            current.extend(reversed(w[:-1]))
        else:
            segments_ids.append(current)
            current = list(w)
    if current:
        segments_ids.append(current)

    segments = []
    for seg in segments_ids:
        pts = [nodes[n] for n in seg if n in nodes]
        kept = []
        for lat, lon in pts:
            if not kept or abs(lat - kept[-1][0]) > MIN_STEP \
                    or abs(lon - kept[-1][1]) > MIN_STEP:
                kept.append([lat, lon])
        if pts and kept[-1] != list(pts[-1]):
            kept.append(list(pts[-1]))
        if len(kept) >= 2:
            segments.append(kept)
    return {
        "ref": tags.get("ref", ""),
        "name": tags.get("name", ""),
        "colour": tags.get("colour") or "#555555",
        "relationId": int(relation.get("id")),
        "segments": segments,
        "stops": stops,
    }


def main():
    routes = []
    for i, relation_id in enumerate(RELATIONS, 1):
        route = stitch(fetch_relation(relation_id))
        points = sum(len(s) for s in route["segments"])
        print(f"{i}/{len(RELATIONS)} relation {relation_id} "
              f"ref={route['ref']} segments={len(route['segments'])} "
              f"points={points}")
        if route["segments"]:
            routes.append(route)
        time.sleep(0.3)
    OUT.write_text(json.dumps(routes, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {len(routes)} routes to {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
