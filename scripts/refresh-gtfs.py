#!/usr/bin/env python3
"""Refresh public/data.json from the current AUCORSA GTFS in the NAP.

Reads NAP_API_KEY from the environment. It never prints the key or the
download link. Steps: find the current AUCORSA GTFS-ZIP file, get its
download link, run the importer, restore the previous built timestamp
when the feed version is unchanged, then regenerate the line pages.
"""
import json
import os
import re
import subprocess
import sys
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_JSON = ROOT / "public" / "data.json"
API = "https://nap.transportes.gob.es/api"


def fail(message):
    print(f"refresh-gtfs: {message}", file=sys.stderr)
    sys.exit(1)


def api_get(path):
    request = urllib.request.Request(
        API + path,
        headers={"ApiKey": os.environ["NAP_API_KEY"], "accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


def find_url(value):
    if isinstance(value, str) and value.startswith("http"):
        return value
    if isinstance(value, dict):
        for item in value.values():
            found = find_url(item)
            if found:
                return found
    if isinstance(value, list):
        for item in value:
            found = find_url(item)
            if found:
                return found
    return None


def parse_date(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def pick_fichero(data):
    candidates = []
    for conjunto in data.get("conjuntosDatoDto") or []:
        org = conjunto.get("organizacion")
        org_name = org.get("nombre") if isinstance(org, dict) else org
        if not org_name or "aucorsa" not in str(org_name).lower():
            continue
        for fichero in conjunto.get("ficherosDto") or []:
            if (fichero.get("tipoFicheroNombre") or "").upper() == "GTFS-ZIP":
                candidates.append(fichero)
    today = date.today()
    current = [
        f for f in candidates
        if (parse_date(f.get("fechaDesde")) or date.min) <= today
        <= (parse_date(f.get("fechaHasta")) or date.max)
    ]
    pool = current or candidates
    if not pool:
        fail("no AUCORSA GTFS-ZIP file in the NAP catalogue")
    return max(
        pool,
        key=lambda f: (
            parse_date(f.get("fechaDesde")) or date.min,
            parse_date(f.get("fechaActualizacion")) or date.min,
        ),
    )


def run(command, link):
    proc = subprocess.run(command, capture_output=True, text=True, timeout=600)
    output = (proc.stdout + proc.stderr).replace(link, "[download-link]")
    if output.strip():
        print(output.strip())
    if proc.returncode != 0:
        fail(f"command failed ({proc.returncode}): {command[1]}")


def main():
    if not os.environ.get("NAP_API_KEY", "").strip():
        fail("NAP_API_KEY environment variable is not set")

    old_meta = {}
    if DATA_JSON.exists():
        old_meta = json.loads(DATA_JSON.read_text(encoding="utf-8")).get("meta") or {}

    fichero = pick_fichero(api_get("/Fichero/GetList"))
    print(
        "fichero", fichero.get("ficheroId"),
        "valid", fichero.get("fechaDesde"), "to", fichero.get("fechaHasta"),
    )
    link = find_url(api_get(f"/Fichero/downloadLink/{fichero.get('ficheroId')}"))
    if not link:
        fail("NAP returned no download link")

    run([sys.executable, str(ROOT / "scripts" / "import-gtfs-static.py"), "--url", link], link)

    meta = json.loads(DATA_JSON.read_text(encoding="utf-8")).get("meta") or {}
    if old_meta.get("version") and meta.get("version") == old_meta["version"] and old_meta.get("built"):
        text = DATA_JSON.read_text(encoding="utf-8")
        text = re.sub(r'"built": "[^"]*"', f'"built": "{old_meta["built"]}"', text, count=1)
        DATA_JSON.write_text(text, encoding="utf-8")
        print("feed version unchanged; built timestamp restored")
    run([sys.executable, str(ROOT / "scripts" / "generate-line-pages.py")], link)
    run([sys.executable, str(ROOT / "scripts" / "generate-stop-pages.py")], link)
    print("GTFS refresh done, version", meta.get("version"))


if __name__ == "__main__":
    main()
