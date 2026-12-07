#!/usr/bin/env python3
"""Extract every class feature, subclass feature, species trait and feat from the two Neon Odyssey books.

Usage:
    python tools/extract-features.py <Outrunners_Handbook.pdf> <Overdrive_Expansion.pdf>
        [--out dev/source-inventory/features.json]

Uses the same page-geometry reader as tools/extract-equipment.py (columns, banners, sidebars, tables, entries that
run across pages), so nothing is dropped at a page break or a column change.

Output:
  classes     [{name, page, coreTraits: {row: value}, features: [...], options: {group: [...]}}]
  subclasses  [{name, class, book, page, intro, features: [...]}]
  species     [{name, book, page, intro, fields: {Creature Type, Size, Speed}, traits: [{name, text}]}]
  feats       [{name, page, category, prerequisite, text}]
A feature is {level, name, page, text}. Text keeps paragraphs; a run-in heading ("Dragline.") starts its paragraph.
"""
import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

import pdfplumber

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("layout", HERE / "extract-equipment.py")
layout = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(layout)

OHB_PAGES = range(11, 148)        # character creation, classes and subclasses, species
ODE_PAGES = range(4, 62)          # Overdrive subclasses and species
CLASSES = ["Cryptist", "Disciple", "Enforcer", "Esper", "Gridrunner", "Icon", "Juggernaut", "Machinist", "Oracle",
           "Primalist", "Scoundrel", "Soldier", "Tracer"]
LEVEL_RE = re.compile(r"^Level (\d+):\s*(.+)$")
SPECIES_FROM = {"OHB": 127, "ODE": 41}  # first page of each book's Species chapter
# Species traits that are options or sub-benefits of another trait ("choose one of the options below").
# Run-in paragraphs inside a species trait that are that trait's options (or, for Final Form, its parts).
# "choice": "species" = picked when the species is chosen; "level3" = picked at character level 3;
# "rest" = picked again after each Long Rest (or each use), so nothing is fixed on the sheet; "all" = every part applies.
SPECIES_OPTIONS = {
    ("Glowblin", "Emotional Spectrum"): (["Blue or Teal", "Green", "Orange", "Pink or Purple", "Yellow"], "rest"),
    ("Nematoan", "Magic in the Meal"): (["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"], "rest"),
    ("Laika", "Laika Lineage"): (["Pack Minded"], "all"),
    ("Bitling", "Arcade Archetype"): (["Soaring", "Strong", "Swift"], "species"),
    ("Cygnian", "Glory of Agathos"): (["Beacon", "Chronicle", "Fountain", "Tower"], "species"),
    ("Dathu", "Path of Instinct"): (["Swarm Survival", "Unending Hunger"], "level3"),
    ("Flambego", "Festive Flourish"): (["Good Vibes", "Relaxing Revel", "Carefree Flight"], "rest"),
    ("Jenovan", "Final Form"): (["Energy Reversal", "Genetic Perfection", "Kinetic Levitation"], "all"),
    ("Motlien", "Path of Thrill"): (["Laugh It Off", "Honkweave"], "level3"),
    ("Terminox", "Path of Progress"): (["Adaptive Plating", "Collective Protocol"], "level3"),
    ("Varg", "Path of Entropy"): (["Distant Desire", "Wings of Night"], "level3"),
}
OPTION_CLASS = {"Esoteric Secrets": "Cryptist", "Hypertech Schematics": "Machinist", "Psi Shaping": "Esper",
                "Primal Aspects": "Primalist", "Primal Forms": "Primalist"}


layout.RUNIN_TITLE = True
TABLES = {}                       # every table that sits inside a feature's text, by id ("OHB26-1")
# Art captions ("Godhand Disciple" under a picture) are set in the run-in font; a paragraph made only of
# "<Subclass> <Class>" pairs is a caption, not rules text.
CAPTION_RE = re.compile(r"^(?:[A-Z][\w’'-]*(?:[ -][A-Z][\w’'-]*)?\s+(?:%s)\s*)+$" % "|".join(CLASSES), re.I)


def read(pdf_path, pages, book):
    pdf = pdfplumber.open(pdf_path)
    blocks = []
    for pn in pages:
        blocks += layout.page_blocks(pdf, pn)
    entries, tables = layout.build_inventory(blocks, inline_tables=True)
    for e in entries:
        if not e.get("text"):
            continue
        ids = []
        for t in e.pop("tableData", []):
            if t["title"] == "Features" or "Class Features" in (t["header"] or []):
                ids.append(None)                  # the class progression table is not part of any feature
                continue
            tid = f"{book}{t['page']}-{sum(1 for k in TABLES if k.startswith(f'{book}{t['page']}-')) + 1}"
            TABLES[tid] = {"title": t["title"], "header": t["header"], "page": t["page"],
                           "rows": [[re.sub(r"\s+\*", "*", re.sub(r"\s+,", ",", c)) for c in r["cells"]] for r in t["rows"]]}
            ids.append(tid)
        e["text"] = re.sub(r"\{\{table:(\d+)\}\}", lambda m: f"{{{{table:{ids[int(m.group(1))]}}}}}" if ids[int(m.group(1))] else "", e["text"])
        paras, out = [p for p in e["text"].split("\n") if p.strip()], []
        i = 0
        while i < len(paras):
            # a caption may be split into one-word lines ("Godhand" / "Disciple"); try the next few lines together
            n = next((k for k in (4, 3, 2, 1) if i + k <= len(paras) and all(len(p.split()) <= 2 for p in paras[i:i + k])
                      and CAPTION_RE.match(" ".join(paras[i:i + k]).strip())), 0)
            if n:
                i += n
                continue
            out.append(paras[i]); i += 1
        e["text"] = "\n".join(out)
    return entries, tables


STAT_LABELS = ("AC", "Initiative", "HP", "Speed", "STR", "DEX", "CON", "INT", "WIS", "CHA", "Saves", "Skills", "Senses",
               "Languages", "PB", "Resistances", "Immunities")
STAT_SECTIONS = {"traits": "Traits", "actions": "Actions", "bonusactions": "Bonus Actions", "reactions": "Reactions"}


def stat_blocks(pdf_path, page_no):
    """Stat blocks laid out in two columns per block (Primal Forms, OHB 99). Each block starts at a Rift-BoldItalic
    14 title; its left column holds the type line and statistics, its right column the rest. Returns
    {title: {"type", "stats": [[label, value]], "sections": {heading: [paragraphs]}}}."""
    pdf = pdfplumber.open(pdf_path)
    page = pdf.pages[page_no - 1].dedupe_chars(tolerance=1.5)
    words = page.extract_words(extra_attrs=["fontname", "size"], x_tolerance=1.5)
    body = page.filter(lambda o: o.get("object_type") != "char" or "Rift" not in o.get("fontname", ""))
    titles = {}
    for w in words:
        if "Rift-BoldItalic" in w["fontname"] and round(w["size"]) == 14 and w["x0"] < layout.MID_X:
            titles.setdefault(round(w["top"]), []).append(w)
    tops = sorted(titles)
    out = {}
    for i, t in enumerate(tops):
        name = layout.title_case(" ".join(w["text"] for w in sorted(titles[t], key=lambda w: w["x0"])))
        bottom = (tops[i + 1] - 4) if i + 1 < len(tops) else page.height - 40
        lines = []
        for x0, x1 in ((30, layout.MID_X), (layout.MID_X, page.width - 30)):
            txt = body.crop((x0, t, x1, bottom)).extract_text(x_tolerance=1.5) or ""
            lines += [l for l in txt.split("\n") if l.strip() and l.strip() != "Class"]
        block = {"type": "", "stats": [], "sections": {}}
        sec, para = None, None
        for l in lines:
            key = re.sub(r"[^a-z]", "", l.lower())
            if key in STAT_SECTIONS and len(l) < 20:
                sec = STAT_SECTIONS[key]; block["sections"][sec] = []; para = None
                continue
            if sec is None:
                m = re.match(r"^((?:STR|DEX|CON|INT|WIS|CHA)(?:, (?:STR|DEX|CON|INT|WIS|CHA))*|" + "|".join(STAT_LABELS) + r")\s+(.*)$", l)
                if m and not block["type"] == "" or (m and block["stats"]):
                    block["stats"].append([m.group(1), m.group(2)])
                elif not block["stats"] and not re.match(r"^AC\s", l):
                    block["type"] = (block["type"] + " " + l).strip()
                elif m:
                    block["stats"].append([m.group(1), m.group(2)])
                elif block["stats"]:
                    block["stats"][-1][1] += " " + l
                continue
            paras = block["sections"][sec]
            if re.match(r"^[A-Z][\w’'-]*(?: [\w’'()+-]+){0,6}\.\s", l) and (not paras or paras[-1].rstrip().endswith((".", ")"))):
                paras.append(l)
            elif block["sections"][sec]:
                block["sections"][sec][-1] = layout.join_text(block["sections"][sec][-1], l)
            else:
                para = l; block["sections"][sec].append(para)
        # the right column of a block starts with traits that continue the left column's Traits section
        out[name] = block
    return out


def option_fields(text):
    """Prerequisite, Gear and Repeatable lines of a class option, as the book prints them."""
    out = {}
    m = re.match(r"^Prerequisite: ([^\n]+?)(?=\s+(?:You|Your|Choose|When|While|As|The|If|Once|Each|Whenever|With)\s|\n|$)", text)
    if m:
        pre = {"text": m.group(1).strip()}
        lv = re.search(r"Level (\d+)\+ (\w+)|(\w+) Level (\d+)\+", pre["text"])
        if lv:
            pre["level"] = int(lv.group(1) or lv.group(4)); pre["class"] = lv.group(2) or lv.group(3)
        rest = re.sub(r"^(?:Level \d+\+ \w+|\w+ Level \d+\+),?\s*", "", pre["text"])
        if rest:
            pre["requires"] = rest
        out["prerequisite"] = pre
    g = re.search(r"(?:^|\n)Gear: (.+?)\s+(?=(?:The|A|An|While|When|You|This|As|If|Each|Once|Any|Your|It|Choose|Whenever|Damage|Only)\b)", text)
    if g:
        out["gear"] = g.group(1).strip()
    if re.search(r"(?:^|\n)Repeatable\.", text):
        out["repeatable"] = True
    return out


def class_of(text):
    t = (text or "").lower()
    return next((c for c in CLASSES if c.lower() in t), None)


def split_runins(text):
    """'Creature Type: ...' fields and run-in traits of a species' Traits entry."""
    fields, traits, intro = {}, [], []
    cur = None
    for p in (text or "").split("\n"):
        f = re.match(r"^(Creature Type|Size|Speed):\s*(.*)$", p)
        if f and not traits:
            fields[f.group(1)] = f.group(2)
            rest = re.match(r"^(.*?\.)\s+(As an? .*)$", f.group(2))   # "Speed: 30 feet As a Benthos, you ..."
            if f.group(1) == "Speed":
                m = re.match(r"^(\d+ feet)\s*(.*)$", f.group(2))
                if m:
                    fields["Speed"] = m.group(1)
                    if m.group(2):
                        intro.append(m.group(2))
            continue
        r = re.match(r"^([A-Z][\w’'\-]*(?:\s+(?:[A-Z][\w’'\-]*|of|the|and|or|a|an|to|in)){0,5})\.\s+(.*)$", p)
        if r and len(r.group(1).split()) <= 6:
            nm = re.sub(r"(?<=\s)(Of|Or|And|The|To|In|On|A|An)(?=\s)", lambda m: m.group(1).lower(), r.group(1))
            cur = {"name": nm, "text": p}
            traits.append(cur)
        elif cur:
            cur["text"] += "\n" + p
        else:
            intro.append(p)
    return fields, traits, "\n".join(intro)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ohb")
    ap.add_argument("ode")
    ap.add_argument("--out", default="dev/source-inventory/features.json")
    a = ap.parse_args()

    classes = {c: {"name": c, "book": "OHB", "page": None, "coreTraits": {}, "features": [], "options": {}} for c in CLASSES}
    subclasses, species, feats, other = [], [], [], []

    for book, path, pages in (("OHB", a.ohb, OHB_PAGES), ("ODE", a.ode, ODE_PAGES)):
        entries, tables = read(path, pages, book)
        for t in tables:
            title = t["title"] or " ".join(h for h in (t["header"] or [])[:2] if h)
            m = re.match(r"^Core (\w+) T\w*s$", title or "", re.I)
            if m and class_of(m.group(1)):
                c = classes[class_of(m.group(1))]
                c["page"] = c["page"] or t["page"]
                rows = {}
                for r in t["rows"]:
                    cells = [x for x in r["cells"] if x]
                    if len(cells) >= 2:
                        rows[layout.title_case(cells[0])] = " ".join(cells[1:])
                c["coreTraits"].update(rows)
        # class Features tables (level by level), used to check that no feature was dropped
        if book == "OHB":
            for t in tables:
                if "Class Features" in (t["header"] or []) and t["rows"]:
                    c = classes[class_of(t.get("entry") or "") or CLASSES[[x["page"] or 0 for x in classes.values()].index(
                        max((x["page"] or 0) for x in classes.values() if (x["page"] or 0) <= t["page"]))]]
                    ci = next((i for i, h in enumerate(t["header"]) if h.lower() == "class features"), None)
                    if ci is not None and not c.get("progression"):
                        c["progression"] = {"header": t["header"], "rows": [r["cells"] for r in t["rows"]]}
                    if ci is not None and not c.get("featuresTable"):
                        c["featuresTable"] = [{"level": n + 1, "features": [f.strip() for f in r["cells"][ci].split(",") if f.strip()]}
                                              for n, r in enumerate(t["rows"])]
        current_sub = None
        for e in entries:
            if e.get("kind") == "sidebar":
                continue
            sub = e.get("subsection") or ""
            name = e.get("name") or ""
            text = e.get("text") or ""
            lm = LEVEL_RE.match(name)
            in_species = e["page"] >= SPECIES_FROM[book]
            # Overdrive headings are "Class: Subclass"; Handbook subclasses sit under "<Class> Subclasses"
            ode_sub = re.match(r"^(\w+):\s*(.+)$", sub) if book == "ODE" else None
            if in_species:
                cls, scname = None, None
            elif book == "ODE" and ode_sub and class_of(ode_sub.group(1)):
                cls, scname = class_of(ode_sub.group(1)), layout.title_case(ode_sub.group(2))
            elif book == "OHB" and re.search(r"Subclasses$", e.get("section") or "") and sub:
                cls, scname = class_of(e["section"]), sub
            else:
                cls, scname = None, None

            if scname:
                key = (cls, scname)
                if not current_sub or (current_sub["class"], current_sub["name"]) != key:
                    current_sub = next((s for s in subclasses if (s["class"], s["name"]) == key), None)
                    if current_sub is None:
                        current_sub = {"name": scname, "class": cls, "book": book, "page": e["page"], "intro": "", "features": []}
                        subclasses.append(current_sub)
                if lm:
                    current_sub["features"].append({"level": int(lm.group(1)), "name": lm.group(2).strip(), "page": e["page"], "text": text})
                elif e.get("kind") == "rules":
                    current_sub["intro"] = (current_sub["intro"] + "\n" + text).strip()
                continue

            if lm and re.search(r"Class Features$", sub):
                c = classes[class_of(sub)]
                c["features"].append({"level": int(lm.group(1)), "name": lm.group(2).strip(), "page": e["page"], "text": text})
                continue
            opt = next((g for g in OPTION_CLASS if sub.startswith(g)), None)
            if opt and not e.get("kind"):
                classes[OPTION_CLASS[opt]]["options"].setdefault(opt, []).append({"name": name, "page": e["page"], "text": text, **option_fields(text)})
                continue
            if in_species and re.search(r"Traits$", name) and not e.get("kind"):
                sp = name[:-len(" Traits")].strip()
                fields, traits, intro = split_runins(text)
                prior = next((x for x in species if x["name"] == sp), None)
                rec = prior or {"name": sp, "book": book, "page": e["page"], "intro": "", "fields": {}, "traits": []}
                rec["fields"].update(fields); rec["traits"] += traits
                rec["intro"] = (rec["intro"] + "\n" + intro).strip()
                if not prior:
                    species.append(rec)
                continue
            if sub == "Homeworld Origin Feats" and not e.get("kind"):
                pm = re.match(r"^(Origin Feat)\s*\(Prerequisite:\s*([^)]+)\)\s*(.*)$", text, re.S)
                feats.append({"name": name, "page": e["page"], "category": pm.group(1) if pm else None,
                              "prerequisite": pm.group(2) if pm else None, "text": (pm.group(3) if pm else text).strip()})
                continue
            other.append({"book": book, "page": e["page"], "section": e.get("section"), "subsection": sub, "name": name,
                          "kind": e.get("kind") or "entry", "text": text})

    # self-check: every feature named in a class's Features table has a "Level N: Name" entry
    warnings = []
    skip = re.compile(r"subclass feature|^ability score improvement$|^epic boon$", re.I)
    for c in classes.values():
        have = {(f["level"], re.sub(r"[^a-z]", "", f["name"].lower())) for f in c["features"]}
        names = {re.sub(r"[^a-z]", "", f["name"].lower()) for f in c["features"]}
        for row in c.get("featuresTable", []):
            for f in row["features"]:
                k = re.sub(r"[^a-z]", "", f.lower())
                if skip.search(f) or k in names or any(k in n or n in k for n in names if len(n) > 4):
                    continue
                warnings.append(f"{c['name']} level {row['level']}: '{f}' is in the Features table but has no feature entry")
    for w in warnings:
        print("WARNING", w, file=sys.stderr)
    # species: move option traits under the trait that offers them
    for sp in species:
        for (name, chooser), (opts, how) in SPECIES_OPTIONS.items():
            if sp["name"] != name:
                continue
            host = next((t for t in sp["traits"] if t["name"] == chooser), None)
            moved = [t for t in sp["traits"] if t["name"] in opts]
            if host is None or len(moved) != len(opts):
                print(f"WARNING {name}: option group {chooser} not found as expected", file=sys.stderr)
                continue
            host["options"] = moved
            host["choice"] = how
            sp["traits"] = [t for t in sp["traits"] if t not in moved]

    blocks = stat_blocks(a.ohb, 99)
    for o in classes["Primalist"]["options"].get("Primal Forms", []):
        if o["name"] in blocks:
            o["statBlock"] = blocks.pop(o["name"])
        else:
            warnings.append(f"Primal Form {o['name']}: no stat block on OHB 99")
    other = [o for o in other if not (o["book"] == "OHB" and o["page"] == 99)]     # the stat blocks, read above
    out = {"sources": [Path(a.ohb).name, Path(a.ode).name], "generatedBy": "tools/extract-features.py",
           "counts": {"classes": len(classes), "classFeatures": sum(len(c["features"]) for c in classes.values()),
                      "classOptions": sum(len(v) for c in classes.values() for v in c["options"].values()),
                      "subclasses": len(subclasses), "subclassFeatures": sum(len(s["features"]) for s in subclasses),
                      "species": len(species), "speciesTraits": sum(len(s["traits"]) for s in species),
                      "speciesTraitOptions": sum(len(t.get("options", [])) for s in species for t in s["traits"]), "feats": len(feats)},
           "warnings": warnings, "tables": TABLES, "classes": list(classes.values()), "subclasses": subclasses, "species": species, "feats": feats, "other": other}
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(out["counts"]), "->", a.out, file=sys.stderr)


if __name__ == "__main__":
    main()
