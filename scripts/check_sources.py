#!/usr/bin/env python3
"""Feed health check. Reads js/sources.js (the single source of truth), hits every
feed's test URL, and verifies status, CORS and the expected shape.

Run locally:   python scripts/check_sources.py
In CI:         .github/workflows/source-health.yml runs it daily and opens an
               issue when anything fails.

Standard library only, so it never breaks on a dependency update.
"""
import json
import pathlib
import sys
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
UA = "UziWx source-health (github.com/YOUR_USER/uziwx; contact: YOUR_EMAIL)"


def load_sources():
    raw = (ROOT / "js" / "sources.js").read_text(encoding="utf-8")
    body = raw.split("=", 1)[1].strip().rstrip(";")
    return json.loads(body)["sources"]


def check(src):
    url = src.get("test_url") or src["url"]
    if not url.startswith("http"):
        return None  # our own data (e.g. data/models/), checked by the pipeline workflow instead
    if "{" in url and "test_url" not in src:
        return None  # templated URL without a test case
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Origin": "https://example.github.io",
                                                "Accept": "application/geo+json, application/json, image/png"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            ms = int((time.time() - t0) * 1000)
            cors = r.headers.get("Access-Control-Allow-Origin")
            ctype = r.headers.get("Content-Type", "")
            data = r.read()
    except Exception as e:  # noqa: BLE001
        return {"id": src["id"], "ok": False, "why": f"{type(e).__name__}: {e}"}

    problems = []
    # MapLibre fetches raster tiles with fetch(), so tile and WMS servers need CORS too (NDFD failed this).
    browser_feed = src.get("phase") == 1 and src["kind"] in ("geojson", "json", "wms", "tiles", "arcgis")
    if browser_feed and not cors:
        problems.append("no Access-Control-Allow-Origin header, the browser will block it")
    keys_seen = None
    if src["kind"] in ("geojson", "json", "pipeline") and "json" in ctype:
        j = json.loads(data)
        exp = src.get("expect", {})
        if exp.get("type") and j.get("type") != exp["type"]:
            problems.append(f"type is {j.get('type')!r}, expected {exp['type']!r}")
        for k in exp.get("keys", []):
            if k not in j:
                problems.append(f"missing top-level key {k!r}")
        feats = j.get("features") or []
        if feats:
            keys_seen = sorted((feats[0].get("properties") or {}).keys())
            for k in exp.get("feature_props", []):
                if k not in keys_seen:
                    problems.append(f"feature property {k!r} gone (schema change?)")
        for k in exp.get("props", []):
            if k not in (j.get("properties") or {}):
                problems.append(f"missing properties.{k}")
    if src["kind"] == "tiles" and "image" not in ctype and "json" not in ctype:
        problems.append(f"expected an image, got {ctype!r}")
    for name in src.get("wms_check", []):
        problems += check_wms_layer(src["url"], name, src.get("wms_version", "1.3.0"))
    return {"id": src["id"], "ok": not problems, "ms": ms, "cors": cors, "why": "; ".join(problems),
            "keys": keys_seen}


def check_wms_layer(base, name, version="1.3.0"):
    """Confirm a WMS layer name still exists. Providers rename layers without notice."""
    url = f"{base}?service=WMS&version={version}&request=GetCapabilities&layer={urllib.parse.quote(name)}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            xml = r.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        return [f"WMS {name}: {type(e).__name__}"]
    return [] if f"<Name>{name}</Name>" in xml else [f"WMS layer {name!r} not found (renamed?)"]


def main():
    results = [r for r in (check(s) for s in load_sources()) if r]
    bad = [r for r in results if not r["ok"]]
    lines = ["| Feed | OK | ms | CORS | Notes |", "|---|---|---|---|---|"]
    for r in results:
        lines.append(f"| {r['id']} | {'yes' if r['ok'] else 'NO'} | {r.get('ms', '')} | {r.get('cors') or ''} | {r.get('why', '')} |")
    report = "\n".join(lines)
    print(report)
    for r in results:
        if r.get("keys"):
            print(f"\n{r['id']} feature keys: {', '.join(r['keys'])}")
    (ROOT / "data" / "derived").mkdir(parents=True, exist_ok=True)
    (ROOT / "data" / "derived" / "source_health.md").write_text(report + "\n", encoding="utf-8")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
