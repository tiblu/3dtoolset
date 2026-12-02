"""Freeze the Python reference sizing into golden fixtures for the TypeScript core.

    python3 scripts/make_fixtures.py          # (re)write fixtures/endcap/sizing.json
    python3 scripts/make_fixtures.py --check  # fail if the fixtures are out of date

Only the standard library is needed: size_cap() and check() don't import CadQuery.
"""
import importlib.util
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REF = os.path.join(ROOT, "resources", "TubeEndCap_70x70", "reference_cadquery.py")
OUT = os.path.join(ROOT, "fixtures", "endcap", "sizing.json")

spec = importlib.util.spec_from_file_location("reference_cadquery", REF)
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)

STIFF = {"plug_wall": 2.25, "bump_interference": 0.7}

# (size text, od_tol, id_tol, overrides)
CASES = [
    ("70x70x4", 1, 1, {}),
    ("70x70x4", 1, 1, dict(STIFF, plug_len=28)),
    ("70x70x4", 1, 1, {"plug_len": 30}),
    ("30x40x2", 1, 1, {}),
    ("30x40x2", 1, 1, dict(STIFF, plug_len=27)),
    ("20x20x2", 1, 1, {}),
    ("25x25x2", 1, 1, {}),
    ("30x30x2", 1, 1, {}),
    ("40x40x2", 1, 1, {}),
    ("40x40x3", 1, 1, {}),
    ("40x40x3", 1, 1, {"fingers_per_side": 2}),
    ("50x50x2,5", 0.5, 1, {}),
    ("60x60x3", 1, 1, {"plug_len": 30, "bump_interference": 0.7}),
    ("80x80x5", 1, 1, {}),
    ("100x50x3", 1, 1, {}),
    ("120x120x6", 0.5, 0.5, {}),
    ("70x4", 1, 1, {}),
    ("16x16x2", 1, 1, {}),
    ("40x40x2", 1, 1, {"plug_corner_r": 1.5}),
    ("40x40x2", 1, 1, {"plug_len": 6}),
    ("40x40x2", 1, 1, {"bump_interference": -2}),
    ("40x40x2", 1, 1, {"fingers_per_side": 3}),
    ("40x40x2", 1, 1, {"no_such_param": 1}),
    ("70-70-4", 1, 1, {}),
    ("40x40x25", 1, 1, {}),
]


def clean(v):
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if isinstance(v, float) and math.isfinite(v):
        return round(v, 9)
    return v


def run(case):
    text, od, idt, ov = case
    entry = {"input": {"size": text, "od_tol": od, "id_tol": idt, "overrides": ov}}
    try:
        tx, ty, wall = ref.parse_size(text)
        p = ref.size_cap(tx, ty, wall, od, idt, **ov)
        entry["output"] = clean(p)
        entry["summary"] = ref.summary(p)
    except ValueError as e:
        entry["error"] = str(e)
    return entry


def main():
    data = {"source": "resources/TubeEndCap_70x70/reference_cadquery.py", "cases": [run(c) for c in CASES]}
    text = json.dumps(data, indent=1, ensure_ascii=False, sort_keys=True) + "\n"
    if "--check" in sys.argv:
        old = open(OUT, encoding="utf-8").read() if os.path.exists(OUT) else ""
        if old != text:
            sys.exit("fixtures/endcap/sizing.json is out of date: run `npm run fixtures`")
        print("fixtures up to date")
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, "w", encoding="utf-8").write(text)
    print(f"wrote {len(CASES)} cases to {os.path.relpath(OUT, ROOT)}")


if __name__ == "__main__":
    main()
