"""Halve every starship component's Mishap value (John, 2026-12-12). Run once, on the source as it was before.

The ship's MT is the sum of its parts' Mishap values times -1 (each part once, rounded up, then +1 per extra drive;
scripts/starship-calc.mjs), and its HP is the hull's HP + MT. The Mishap value is now the only MT number on a part:
- component.info.Mishap is halved (decimals allowed).
- A descriptor with no Mishap value but an MT modifier gets one from it: Mishap = -MT / 2 (Speedy +0.5, Slow -0.5,
  Cramped +0.5).
- component.stats.mt (the sheet's old MT column) is removed, with its "mt" line in the item text.
Usage, in the repo: python3 tools/halve-mishaps-2026-12-12.py   (edits packs/_source/starship-components)
"""
import json, glob, os, re
MOD = "fvtt-neon-odyssey"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fmt = lambda v: str(int(v)) if float(v).is_integer() else str(v)

def refactor(d):
    c = (d.get("flags") or {}).get(MOD, {}).get("component")
    if not c or c.get("v") != 2: return False
    info, stats = c.setdefault("info", {}), c.setdefault("stats", {})
    old = info.get("Mishap")
    mt = stats.pop("mt", None)
    if old not in (None, ""): new = float(old) / 2
    elif c["slot"] == "descriptor" and mt: new = -float(mt) / 2
    else: new = None
    if new is not None:
        new = int(new) if new.is_integer() else new
        info["Mishap"] = new
    desc = d.get("system", {}).get("description", {})
    html = desc.get("value", "")
    html = re.sub(r"<tr><th>mt</th><td>[^<]*</td></tr>", "", html)
    if new is not None:
        row = f"<tr><th>Mishap</th><td>{fmt(new) if new <= 0 else '+' + fmt(new)}</td></tr>"
        if re.search(r"<tr><th>Mishap</th><td>[^<]*</td></tr>", html):
            html = re.sub(r"<tr><th>Mishap</th><td>[^<]*</td></tr>", row, html, count=1)
        else:
            html = html.replace("</tbody></table>", row + "</tbody></table>", 1)
    desc["value"] = html
    return True

n = 0
for f in glob.glob(os.path.join(ROOT, "packs/_source/starship-components/**/*.json"), recursive=True):
    with open(f) as fh: d = json.load(fh)
    if not refactor(d): continue
    n += 1
    with open(f, "w") as fh: json.dump(d, fh, indent=2, ensure_ascii=False); fh.write("\n")
print(f"{n} components")
