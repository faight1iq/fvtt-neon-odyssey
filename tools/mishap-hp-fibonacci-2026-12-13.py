"""Set every Mishap's HP by tier (John, 2026-12-13): Fibonacci x 4.

Minor 4, Standard 8, Major 12, Critical 20, Catastrophic 32.
Run once from the repo root:  python tools/mishap-hp-fibonacci-2026-12-13.py
It only changes system.attributes.hp.value and .max in packs/_source/actors/Mishaps_*; safe to run again.
"""
import glob, json, os

HP = {"Minor": 4, "Standard": 8, "Major": 12, "Critical": 20, "Catastrophic": 32}
changed = 0
for path in glob.glob(os.path.join("packs", "_source", "actors", "Mishaps_*", "**", "*.json"), recursive=True):
    with open(path, encoding="utf-8") as f:
        raw = f.read()
    d = json.loads(raw)
    if d.get("type") != "npc":
        continue
    tier = d.get("flags", {}).get("fvtt-neon-odyssey", {}).get("mishap", {}).get("tier")
    if tier not in HP:
        continue
    hp = d["system"]["attributes"]["hp"]
    if hp.get("max") == HP[tier] and hp.get("value") == HP[tier]:
        continue
    hp["max"] = hp["value"] = HP[tier]
    indent = 2 if raw.startswith('{\n  "') else None
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(d, indent=indent, ensure_ascii=False) + ("\n" if raw.endswith("\n") else ""))
    changed += 1
print(f"{changed} Mishap files updated")
