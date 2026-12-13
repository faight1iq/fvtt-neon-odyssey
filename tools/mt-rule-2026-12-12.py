"""MT rule (John, 2026-12-12), applied to the starship components.

A ship's MT is the sum of its parts' Mishap values (negative numbers) times -1, each part counted once. Every
item's value is halved (decimals allowed); the ship's total is rounded up, then +1 per extra drive.
Here each v2 component's stats.mt becomes its MT contribution: -(Mishap column) / 2. Descriptors with no Mishap
value keep half their direct MT modifier (Speedy -0.5, Slow +0.5, Cramped -0.5). Ship classes and materials
add nothing. Re-runnable: it reads the Mishap column (component.info.Mishap), not stats.mt.
Usage: python3 tools/mt-rule-2026-12-12.py   (edits packs/_source/starship-components; then build the packs with Foundry closed)
"""
import json, glob, os
MOD = "fvtt-neon-odyssey"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORIG_KEY = "mtSheet"   # the sheet's original MT column, kept once for reference

def new_mt(c):
    info = c.get("info") or {}
    stats = c.setdefault("stats", {})
    if ORIG_KEY not in c:
        c[ORIG_KEY] = stats.get("mt")
    m = info.get("Mishap")
    if c["slot"] in ("shipClass", "material", "shipType"):
        return None
    if m not in (None, ""):
        v = -float(m) / 2
    elif c["slot"] == "descriptor" and c.get(ORIG_KEY) is not None:
        v = float(c[ORIG_KEY]) / 2
    else:
        return None
    return int(v) if v.is_integer() else v

def apply(c):
    v = new_mt(c)
    if v is None or v == 0: c["stats"].pop("mt", None)
    else: c["stats"]["mt"] = v

n = 0
for f in glob.glob(os.path.join(ROOT, "packs/_source/starship-components/**/*.json"), recursive=True):
    with open(f) as fh: d = json.load(fh)
    c = (d.get("flags") or {}).get(MOD, {}).get("component")
    if not c or c.get("v") != 2: continue
    apply(c); n += 1
    with open(f, "w") as fh: json.dump(d, fh, indent=2, ensure_ascii=False); fh.write("\n")

print(f"pack source: {n} components")
