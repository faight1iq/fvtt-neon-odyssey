#!/usr/bin/env python3
"""Extract every priced entry of the Outrunner's Handbook equipment chapter.

Usage:
    python tools/extract-equipment.py <Outrunners_Handbook.pdf> [--out dev/source-inventory/equipment.json]

Requires pdfplumber (pip install pdfplumber).

Why this exists: the earlier equipment build read the PDF as a flat text stream, which loses entries and
merges text wherever the layout does something other than one plain column. This extractor reads the page
geometry instead:

  * Two-column pages are read left column, then right column, in bands separated by full-width tables.
  * Tables are rebuilt from their cell rectangles (every cell is a filled rect), so a wrapped Properties
    cell stays in its row and a table never bleeds into the prose next to it.
  * Entry banners ("NAME (price)") are found by font, and their double-printed glyphs are de-duplicated.
  * Sidebars (purple boxes) are read as their own blocks, so their text never joins the entry above them.
  * An entry's text runs on across columns and pages until the next banner or heading, so entries that
    continue on the next page are kept whole.

The output is the source inventory: one record per priced item (page, category, name, price) plus what the
book says about it (table stats, rules text). tools/build-equipment.mjs builds the compendium from it.
"""
import argparse
import json
import re
import sys
from pathlib import Path

import pdfplumber

FIRST_PAGE, LAST_PAGE = 148, 162          # Equipment chapter, Outrunner's Handbook v0.1.1
MID_X = 296                                # column gutter
CELL_FILLS = {(0.97, 0.967, 0.965), (0.929, 0.912, 0.936)}
SIDEBAR_FILL = (0.29, 0.122, 0.361)
YELLOW = (1.0, 0.949, 0.0)

# Prices printed with the note glyph ($ in the text layer).
PRICE_RE = re.compile(r"\$\s?(\d[\d,]*)")


def rnd(c):
    if c is None:
        return None
    vals = c if isinstance(c, (list, tuple)) else [c]
    if not all(isinstance(x, (int, float)) for x in vals):
        return None                                   # a pattern fill (named colorspace), not a plain color
    return tuple(round(x, 3) for x in vals)


def classify(w):
    """Font role of a word."""
    f = w["fontname"].split("+")[-1]
    s = round(w["size"], 1)
    col = rnd(w.get("non_stroking_color"))
    if f == "Rift-BoldItalic" and s >= 19:
        return "section"
    if f == "Rift-DemiItalic" and s == 15:
        return "subsection"
    if f == "SuperBrigadeCondensed":
        return "chapter"
    if f == "Rift-DemiItalic" and s == 14:
        return "footer"            # page number
    if f == "ScalaSansPro-BoldIta" and s == 10.1:
        return "footer"            # "NEON ODYSSEY PLAYTEST", "v0.1.1"
    if f == "ScalaSansPro-Bold" and s == 8.0:
        return "footer"            # survey link
    if f == "ScalaSansPro-Bold" and s >= 10.5:
        return "banner"
    if f == "NO-GNote" and s >= 10:
        return "banner"
    if f == "ScalaSansPro-Bold" and 9.7 <= s <= 10.1:
        return "banner"            # banner price digits
    if f == "ScalaSansPro-BoldIta" and col == YELLOW:
        return "tabletitle"
    if f == "ScalaSansPro-Bold" and col == (1.0, 1.0, 1.0) and s == 9.5:
        return "tablehead"
    if f == "ScalaSansPro-BoldIta" and s == 9.5:
        return "runin"
    if f == "ScalaSansPro-Bold" and s == 9.5:
        return "label"
    if f.startswith("ScalaSansPro-Ita"):
        return "italic"
    return "text"


def title_case(s):
    """Banner text uses small-caps glyphs, so its letter case is arbitrary. Rebuild Title Case."""
    s = re.sub(r"\s+", " ", s).strip().lower()
    small = {"of", "and", "or", "per", "the", "a", "an", "to", "with"}
    out = []
    for i, w in enumerate(s.split(" ")):
        if i and w in small:
            out.append(w)
            continue
        out.append(re.sub(r"^([a-z])", lambda m: m.group(1).upper(), w))
    t = " ".join(out)
    t = re.sub(r"-([a-z])", lambda m: "-" + m.group(1).upper(), t)
    t = re.sub(r"\b(Id|Emp|Hp|Ac|Dc)\b", lambda m: m.group(1).upper(), t)
    return re.sub(r"([’'])S\b", r"\1s", t)


def dedupe_banner_chars(chars):
    """Banner glyphs are printed two or three times with small offsets. Keep one per position."""
    out = []
    for c in sorted(chars, key=lambda c: (c["x0"], c["top"])):
        # a re-printed glyph overlaps the first copy; a real double letter starts after it
        if any(o["text"].lower() == c["text"].lower() and c["x0"] < o["x1"] - 0.8 and abs(o["top"] - c["top"]) < 3
               for o in out[-6:]):
            continue
        out.append(c)
    return out


def chars_to_text(chars):
    chars = sorted(chars, key=lambda c: c["x0"])
    txt, last = "", None
    for c in chars:
        if last is not None and c["x0"] - last > 2.6:
            txt += " "
        txt += c["text"]
        last = c["x1"]
    return re.sub(r"\s+", " ", txt).strip()


# ---------------------------------------------------------------- tables

def find_tables(page):
    cells = [r for r in page.rects if rnd(r.get("non_stroking_color")) in CELL_FILLS
             and 4 < r["width"] < 560 and 8 < r["height"] < 80]
    # connected components of touching cells
    comps = []
    for r in cells:
        hit = [c for c in comps if any(
            r["x0"] <= o["x1"] + 1.5 and o["x0"] <= r["x1"] + 1.5 and r["top"] <= o["bottom"] + 1.5 and o["top"] <= r["bottom"] + 1.5
            for o in c)]
        merged = [r]
        for c in hit:
            merged += c
            comps.remove(c)
        comps.append(merged)
    tables = []
    for comp in comps:
        x0 = min(r["x0"] for r in comp); x1 = max(r["x1"] for r in comp)
        top = min(r["top"] for r in comp); bottom = max(r["bottom"] for r in comp)
        if x1 - x0 < 60 or len(comp) < 2:
            continue
        tables.append({"cells": comp, "bbox": (x0, top, x1, bottom)})
    return tables


def read_table(page, t, words):
    x0, top, x1, bottom = t["bbox"]
    # header row: white bold words just above the first row
    head = [w for w in words if w["role"] == "tablehead" and x0 - 3 <= w["x0"] <= x1 and top - 24 <= w["top"] < top]
    title = [w for w in words if w["role"] == "tabletitle" and x0 - 3 <= w["x0"] <= x1 and top - 40 <= w["top"] < top]
    # column edges from cell rects
    xs = sorted({round(r["x0"]) for r in t["cells"]})
    # Feature tables (spell lists, level tables) shade only the right-hand cells: the bold row labels to their left
    # and the bold header and bold-italic title above have no fill. Take them in as a label column.
    left_edge = 30 if x0 < MID_X else MID_X + 2
    labels = [w for w in words if w["role"] == "label" and left_edge <= w["x0"] and w["x1"] <= x0 + 1 and x0 - w["x0"] < 120
              and top - 1 <= (w["top"] + w["bottom"]) / 2 <= bottom + 1]
    if labels:
        lx = min(w["x0"] for w in labels)
        xs = [round(lx)] + xs
        x0 = lx - 2
        head = [w for w in words if w["role"] == "tablehead" and left_edge <= w["x0"] <= x1 and top - 30 <= w["top"] < top] or \
               [w for w in words if w["role"] == "label" and left_edge <= w["x0"] <= x1 and top - 16 <= w["top"] < top]
        htop = min([w["top"] for w in head] + [top])
        title = [w for w in words if w["role"] == "tabletitle" and left_edge <= w["x0"] <= x1 and htop - 30 <= w["top"] < htop] or \
                [w for w in words if w["role"] == "runin" and left_edge <= w["x0"] <= x1 and htop - 16 <= w["top"] < htop - 1]
        x0 = min([w["x0"] for w in head + title] + [x0 + 2]) - 2
        xs[0] = min(xs[0], round(min([w["x0"] for w in head] + [lx])))
        t = {**t, "bbox": (x0, min([w["top"] for w in head + title] + [top]) - 1, x1, bottom), "labelled": True}
    cols = []
    for x in xs:
        if not cols or x - cols[-1] > 3:
            cols.append(x)
    rows_y = sorted({(round(r["top"], 1), round(r["bottom"], 1)) for r in t["cells"]})
    rows = []
    for a, b in rows_y:
        if rows and abs(rows[-1][0] - a) < 1.5:
            continue
        rows.append((a, b))
    # header labels -> column index
    def colidx(x):
        i = 0
        for k, cx in enumerate(cols):
            if x >= cx - 2:
                i = k
        return i
    headers = {}
    for w in sorted(head, key=lambda w: (round(w["top"] / 4), w["x0"])):
        headers.setdefault(colidx(w["x0"]), []).append(w["text"])
    header = [title_case(" ".join(headers.get(i, []))) for i in range(len(cols))]
    body = []
    for a, b in rows:
        cellwords = [w for w in words if a - 1 <= (w["top"] + w["bottom"]) / 2 <= b + 1 and x0 - 2 <= w["x0"] <= x1
                     and w["role"] not in ("tablehead", "tabletitle") and w not in head]
        if not cellwords:
            continue
        row = [[] for _ in cols]
        for w in sorted(cellwords, key=lambda w: (round(w["top"]), w["x0"])):
            row[colidx(w["x0"])].append(w)
        texts = []
        for cw in row:
            lines_ = []
            for w in sorted(cw, key=lambda w: w["top"]):
                if lines_ and abs(lines_[-1][0]["top"] - w["top"]) < 3.5:
                    lines_[-1].append(w)
                else:
                    lines_.append([w])
            cw = [w for ln in lines_ for w in sorted(ln, key=lambda w: w["x0"])]
            s = " ".join(w["text"] for w in cw)
            texts.append(re.sub(r"\$\s+", "$", s).strip())
        body.append({"cells": texts, "top": a, "italic": any(w["role"] == "italic" for w in row[0]),
                     "subhead": "►" in texts[0]})
    return {"title": title_case(" ".join(w["text"] for w in sorted(title, key=lambda w: w["x0"]))),
            "header": header, "rows": body, "bbox": t["bbox"], "labelled": t.get("labelled", False)}


# ---------------------------------------------------------------- page -> blocks

def sidebars(page):
    boxes = []
    for c in page.curves:
        if c.get("fill") and rnd(c.get("non_stroking_color")) == SIDEBAR_FILL and c["width"] > 150 and c["x0"] > 30:
            boxes.append([c["x0"], c["top"], c["x1"], c["bottom"]])
    merged = []
    for b in sorted(boxes, key=lambda b: (b[0], b[1])):
        if merged and abs(merged[-1][0] - b[0]) < 3 and b[1] <= merged[-1][3] + 2:
            merged[-1][3] = max(merged[-1][3], b[3])
        else:
            merged.append(b)
    return merged


def page_blocks(pdf, pn):
    page = pdf.pages[pn - 1].dedupe_chars(tolerance=1.5)
    words = page.extract_words(extra_attrs=["fontname", "size", "non_stroking_color"], keep_blank_chars=False,
                               x_tolerance=1.5)
    # The footer is dropped by its fonts, not by position: full-bleed tables run below the footer line.
    for w in words:
        w["role"] = classify(w)
    words = [w for w in words if w["role"] != "footer"]
    tables = [read_table(page, t, words) for t in find_tables(page)]
    in_table = lambda w: any(t["bbox"][0] - 2 <= w["x0"] <= t["bbox"][2] + 2 and t["bbox"][1] - 42 <= w["top"] <= t["bbox"][3] + 1
                             and (w["role"] in ("tablehead", "tabletitle") or w["top"] >= t["bbox"][1] - 1)
                             for t in tables)
    boxes = sidebars(page)
    in_box = lambda w: next((i for i, b in enumerate(boxes) if b[0] - 2 <= w["x0"] <= b[2] and b[1] - 2 <= w["top"] <= b[3]), None)

    # banner lines are rebuilt from raw chars (de-duplicated by position)
    banner_chars = [c for c in page.chars if classify({
        "fontname": c["fontname"], "size": c["size"], "non_stroking_color": c.get("non_stroking_color")}) == "banner"]

    blocks = []
    for t in tables:
        x0, _, x1, _ = t["bbox"]
        full = x0 < 150 and x1 > 450                      # spans both columns (not a mid-page third)
        col = 0 if (x0 + x1) / 2 < MID_X else 1
        blocks.append({"kind": "table", "x": x0, "top": t["bbox"][1] - (0 if t["labelled"] else 30), "full": full, "col": col, "table": t})

    flow = [w for w in words if not in_table(w) and w["role"] not in ("banner", "chapter")]
    # group flow words into lines per column (clustered by position, so a line is never split at a bucket edge)
    lines = {}
    for w in sorted(flow, key=lambda w: w["top"]):
        colx = 0 if w["x0"] < MID_X else 1
        box = in_box(w)
        key = next((k for k in lines if k[0] == colx and k[1] == box and abs(k[2] - w["top"]) < 4), None)
        if key is None:
            key = (colx, box, w["top"])
        lines.setdefault(key, []).append(w)
    for (colx, box, _), ws in lines.items():
        ws.sort(key=lambda w: w["x0"])
        blocks.append({"kind": "sidebar" if box is not None else "line", "box": box, "col": colx,
                       "x": ws[0]["x0"], "top": min(w["top"] for w in ws), "words": ws, "full": False})
    # banners
    bl = {}
    for colx in (0, 1):
        cs_col = sorted([c for c in banner_chars if (0 if c["x0"] < MID_X else 1) == colx], key=lambda c: c["top"])
        group = []
        for c in cs_col:
            if group and c["top"] - group[-1]["top"] > 5:
                bl[(colx, len(bl))] = group; group = []
            group.append(c)
        if group:
            bl[(colx, len(bl))] = group
    for (colx, _), cs in bl.items():
        cs = dedupe_banner_chars(cs)
        blocks.append({"kind": "banner", "col": colx, "x": min(c["x0"] for c in cs), "top": min(c["top"] for c in cs),
                       "text": chars_to_text(cs), "full": False, "box": in_box({"x0": cs[0]["x0"], "top": cs[0]["top"]})})

    # Reading order: the page is cut into bands by full-width tables; each band is read left column, then
    # right column. Every block lands in exactly one band, so nothing can be dropped.
    fulls = sorted([b for b in blocks if b["full"]], key=lambda b: b["top"])
    cuts = [b["table"]["bbox"][3] - 5 for b in fulls]           # a band starts below each full-width table
    def band_of(b):
        k = 0
        for i, f in enumerate(fulls):
            if b["top"] >= f["top"]:
                k = i + 1
        return k
    ordered = []
    for k in range(len(fulls) + 1):
        if k:
            ordered.append(fulls[k - 1])
        band = [b for b in blocks if not b["full"] and band_of(b) == k]
        for colx in (0, 1):
            ordered += sorted([b for b in band if b["col"] == colx], key=lambda b: (b["top"], b["x"]))
    assert len(ordered) == len(blocks), f"page {pn}: {len(blocks) - len(ordered)} blocks not placed"
    for b in ordered:
        b["page"] = pn
    return ordered


# ---------------------------------------------------------------- blocks -> entries

def smallcaps(word):
    """Run-in headings and labels are set in small caps: their letter case is arbitrary."""
    if word.isupper() and len(word.strip(".,:;")) > 1:
        return word                                   # a real acronym (EMP)
    if any(ch.isupper() for ch in word[1:]):
        return title_case(word)
    return word


RUNIN_TITLE = False            # extract-features.py turns this on: feature run-in titles are Title Case


def line_text(ws):
    parts = []
    for k, w in enumerate(ws):
        t = w["text"]
        if w["role"] in ("runin", "label"):
            t = smallcaps(t)
            if k == 0 and t[:1].islower():
                t = t[0].upper() + t[1:]        # a heading's first word ("small Breaching Charge.")
            elif RUNIN_TITLE and all(x["role"] in ("runin", "label") for x in ws[:k]) and t[:1].islower() \
                    and t.rstrip(".") not in ("of", "and", "or", "the", "a", "an", "to", "with", "in", "on", "for"):
                t = t[0].upper() + t[1:]        # small-caps run-in titles: "Swarm survival." -> "Swarm Survival."
        parts.append(t)
    s = " ".join(parts)
    s = re.sub(r"\$\s+", "$", s)
    s = re.sub(r"\(\s+\$", "($", s)
    return s


def tidy(s):
    s = re.sub(r"\s+([.,;:])", r"\1", s)
    return re.sub(r"\s{2,}", " ", s).strip()


def join_text(a, b):
    """Append line b to a. A line ending in a hyphen is a compound broken over the line (force-projection)."""
    if not a:
        return b
    if a.endswith("-"):
        return a + b
    return a + " " + b


def clean_price_text(t):
    if not t:
        return t
    t = title_case(t)
    for a, b in ((" Per Month", " per month"), ("Plus Tool Cost", "plus tool cost"), ("Varies", "varies"), (" per Month", " per month")):
        t = t.replace(a, b)
    return t


def parse_price(text):
    """'$1,090' -> 1090; 'Free' -> 0; 'Varies' -> None. Returns (value, text)."""
    if (text or "").strip().lower() == "free":
        return 0, "Free"
    m = PRICE_RE.search(text or "")
    if not m:
        bare = re.fullmatch(r"\s*\+?\s*(\d[\d,]*)\s*", text or "")
        if bare:                                      # a table cell that dropped the note glyph ("25")
            return int(bare.group(1).replace(",", "")), text.strip()
        return None, (text or "").strip() or None
    return int(m.group(1).replace(",", "")), text.strip()


def split_banner(text):
    """'Acid Vial ($250)' -> ('Acid Vial', '$250'). Handles nested parentheses in names."""
    t = re.sub(r"\s+", " ", text).strip()
    t = re.sub(r"\(\s+", "(", t); t = re.sub(r"\s+\)", ")", t)
    t = re.sub(r"\$\s+", "$", t)
    m = re.match(r"^(.*?)\s*\((.*)\)\s*$", t)
    if not m:
        return title_case(t), None
    return title_case(m.group(1)), clean_price_text(m.group(2).strip())


def collect(pdf_path):
    pdf = pdfplumber.open(pdf_path)
    blocks = []
    for pn in range(FIRST_PAGE, LAST_PAGE + 1):
        blocks += page_blocks(pdf, pn)
    return blocks


def build_inventory(blocks, inline_tables=False):
    section = subsection = None
    entries, tables = [], []
    cur = None
    side = None

    def close():
        nonlocal cur
        if cur:
            cur["text"] = "\n".join(tidy(p) for p in cur["paras"] if p.strip())
            del cur["paras"]
            cur.pop("_prev", None)
            entries.append(cur)
        cur = None

    i = 0
    while i < len(blocks):
        b = blocks[i]
        if b["kind"] == "line" and b["words"][0]["role"] in ("section", "subsection"):
            close()
            txt = " ".join(w["text"] for w in b["words"])
            if b["words"][0]["role"] == "section":
                section, subsection = title_case(txt), None
            else:
                subsection = title_case(txt)
            i += 1
            continue
        if b["kind"] == "banner":
            close()
            text = b["text"]
            # a banner can wrap onto a second line (Spell Chip)
            j = i + 1
            while j < len(blocks) and blocks[j]["kind"] == "banner" and blocks[j]["page"] == b["page"] \
                    and blocks[j]["col"] == b["col"] and 0 < blocks[j]["top"] - b["top"] < 20 and text.count("(") > text.count(")"):
                text += " " + blocks[j]["text"]; j += 1
            name, price = split_banner(text)
            cur = {"page": b["page"], "section": section, "subsection": subsection, "name": name,
                   "priceText": price, "sidebar": b.get("box") is not None, "paras": [""], "tables": []}
            i = j
            continue
        if b["kind"] == "table":
            t = b["table"]
            t["page"] = b["page"]; t["section"] = section; t["subsection"] = subsection
            t["entry"] = cur["name"] if cur and not cur.get("kind") else None
            tables.append(t)
            if cur:
                cur["tables"].append(t["title"])
                if inline_tables:                       # keep the table's place in the text
                    cur.setdefault("tableData", []).append(t)
                    cur["paras"] += [f"{{{{table:{len(cur['tableData']) - 1}}}}}", ""]
            i += 1
            continue
        if b["kind"] in ("line", "sidebar"):
            ws = b["words"]
            txt = line_text(ws)
            if b["kind"] == "sidebar" and not (cur and cur.get("sidebar")):
                # sidebar text outside a sidebar entry: a rules box, not part of the item above it
                if side is None or side["page"] != b["page"] or side["box"] != b["box"]:
                    side = {"page": b["page"], "box": b["box"], "section": section, "title": None, "paras": [""]}
                    entries.append({"kind": "sidebar", "ref": side})
                if ws[0]["role"] == "tabletitle" and side["title"] is None:
                    side["title"] = title_case(txt)
                else:
                    if ws[0]["x0"] - (45 if b["col"] == 0 else 303) >= 12 and side["paras"][-1]:
                        side["paras"].append("")
                    side["paras"][-1] = join_text(side["paras"][-1], txt)
                i += 1
                continue
            if cur is None:
                # chapter/section prose: a rules section, read with the same paragraph logic as an entry
                cur = {"kind": "rules", "page": b["page"], "section": section, "subsection": subsection,
                       "name": subsection or section or "Equipment", "priceText": None, "sidebar": False,
                       "paras": [""], "tables": []}
            first = ws[0]
            starts_para = first["role"] in ("runin", "label") or (
                first["x0"] - min(w["x0"] for w in ws) > 0 or first["x0"] % 100 > 0 and False)
            # a new paragraph: first-line indent after a line that ended a sentence (hanging indents don't count)
            prev = cur.get("_prev")
            indented = (b["kind"] == "line" and prev is not None and first["x0"] - prev[0] >= 5
                        and re.search(r"[.!?:)”]$", prev[1] or ""))
            cur["_prev"] = (first["x0"], txt)
            if (first["role"] in ("runin", "label") or indented) and cur["paras"][-1]:
                cur["paras"].append("")
            cur["paras"][-1] = join_text(cur["paras"][-1], txt)
            i += 1
            continue
        i += 1
    close()
    return entries, tables


def dehyphen(s):
    return re.sub(r"(\w)- (\w)", lambda m: m.group(1) + "-" + m.group(2) if False else m.group(1) + m.group(2), s)


# ---------------------------------------------------------------- inventory

CATEGORY_BY_TABLE = {
    "Martial Melee Weapons": ("weapon", "martialM"),
    "Martial Ranged Weapons": ("weapon", "martialR"),
    "Simple Weapons": ("weapon", None),
    "Armor": ("armor", None),
    "Outrunning Gear": ("gear", None),
    "Ammunition": ("ammunition", None),
    "Computers": ("gear", "computer"),
    "Cosmic Symbols": ("gear", "cosmicSymbol"),
    "Explosives": ("explosive", None),
    "False ID": ("gear", "falseId"),
    "Media Devices": ("gear", "mediaDevice"),
    "Occult Focuses": ("gear", "occultFocus"),
    "Primal Focuses": ("gear", "primalFocus"),
    "Repair Parts": ("gear", "repairParts"),
    "Food, Drink, and Lodging": ("service", "food"),
    "Travel": ("service", "travel"),
}
RULES_TABLES = {"Weapon Mod Slot Costs", "Armor Mod Slot Costs"}


def inventory(entries, tables):
    items = []
    for t in tables:
        if not t["title"]:
            twin = next((o for o in tables if o is not t and o["title"] and o["page"] == t["page"]
                         and abs(o["bbox"][1] - t["bbox"][1]) < 4), None)
            if twin:
                t["title"] = twin["title"]

    def add(**kw):
        price, ptext = parse_price(kw.pop("priceText", None))
        rec = {"page": kw.pop("page"), "category": kw.pop("category"), "name": kw.pop("name"), "price": price,
               "priceText": ptext}
        if "subsection_" in kw:
            rec["subsection"] = kw.pop("subsection_")
        rec.update({k: v for k, v in kw.items() if v not in (None, "", [], {})})
        items.append(rec)

    # 1. table rows
    for t in tables:
        if t["title"] in RULES_TABLES:
            continue
        cat, sub = CATEGORY_BY_TABLE.get(t["title"], ("unknown", None))
        hdr = [h.lower() for h in t["header"]]
        # side-by-side subtables (Food, Drink, and Lodging): split at the repeated "Item" header
        groups = [(0, len(hdr))]
        reps = [k for k, h in enumerate(hdr) if k and h == hdr[0]]
        if reps:
            groups = [(0, reps[0]), (reps[0], len(hdr))]
        for g0, g1 in groups:
            group_head = None
            for r in t["rows"]:
                cells = r["cells"][g0:g1]
                h = hdr[g0:g1]
                if not cells or not cells[0]:
                    continue
                if "►" in " ".join(cells):
                    group_head = title_case(" ".join(c for c in cells if c).replace("►", ""))
                    continue
                row = dict(zip(h, cells))
                name = cells[0]
                tsub = sub
                if t["title"] == "Simple Weapons":
                    tsub = "simpleM" if group_head and "Melee" in group_head else "simpleR"
                if t["title"] == "Armor":
                    tsub = (group_head or "").split(" (")[0]
                if t["title"] == "Travel":
                    for k, col in enumerate(h[1:], 1):
                        if cells[k].strip() in ("—", "-", ""):
                            continue                  # not offered for this destination
                        add(page=t["page"], category=cat, name=f"Travel: {name} ({title_case(t['header'][g0 + k])})",
                            priceText=cells[k], subcategory=tsub, source="table:" + t["title"])
                    continue
                stats = {k: v for k, v in row.items() if k not in ("name", "item", "cost", "type", "armor", "device",
                                                                       "symbol", "focus", "explosive", "quality", "destination")}
                display = name
                if t["title"] in ("Computers", "Media Devices", "Cosmic Symbols", "Occult Focuses", "Primal Focuses"):
                    display = name
                if t["title"] == "Repair Parts":
                    display = f"Repair Parts ({name})"
                if t["title"] == "Food, Drink, and Lodging" and group_head:
                    display = f"{group_head}: {name}"
                add(page=t["page"], category=cat, subcategory=tsub, name=display, priceText=row.get("cost"),
                    weight=row.get("weight"), stats=stats or None, italic=r["italic"] or None, source="table:" + t["title"],
                    parentEntry=t.get("entry"))

    # 2. banner entries (prose). Outrunning gear entries repeat the table; keep both and mark the source.
    for e in entries:
        if e.get("kind"):
            continue
        sec = (e["section"] or "")
        sub = (e["subsection"] or "")
        if sub == "Lifestyle Expenses":
            cat = "service"
        elif sec == "Equipment" or sub == "New Weapon Properties":
            cat = "weaponProperty"
        elif sub == "Weapon Modules" or (sec == "Weapons" and e["page"] == 151 and e["sidebar"] is False and e["name"] and
                                         e["page"] == 151 and (e.get("x", 0) < MID_X)):
            cat = "weaponModule"
        elif sub == "Armor Modules":
            cat = "armorModule"
        elif sec == "Tools" and sub == "Crafter’S Tools":
            cat = "tool"
        elif sec == "Tools":
            cat = "tool"
        elif sec == "Outrunning Gear":
            cat = "gear"
        elif sub == "Lifestyle Expenses":
            cat = "service"
        elif sec == "Weapons":
            cat = "weaponRule"
        else:
            cat = "unknown"
        add(page=e["page"], category=cat, name=e["name"], priceText=e["priceText"], text=e["text"], subsection_=e["subsection"],
            subsection=e["subsection"], section=e["section"], source="entry", tables=e["tables"] or None)
    return items


# ---------------------------------------------------------------- merge table rows + entries

def norm(n):
    return re.sub(r"[^a-z0-9]", "", (n or "").lower().replace("’", "").replace("'", ""))


# Table-row variants whose rules live in a parent entry (the table sits inside that entry).
VARIANT_PARENT = {"computer": "Computer", "cosmicSymbol": "Cosmic Symbol", "falseId": "False ID",
                  "mediaDevice": "Media Device", "occultFocus": "Occult Focus", "primalFocus": "Primal Focus",
                  "repairParts": "Repair Parts"}

VARIANT_RE = re.compile(r"(?:([A-Za-z][A-Za-z ]*?)\s+)?\$\s?([\d,]+),\s*([\d/ ]+\s*lb\.)")


def split_top(s):
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip()); cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def prose_variants(entry):
    """Tool entries with a 'Variants:' line (Game Set, Musician's Instrument): one item per priced variant."""
    m = re.search(r"Variants:\s*(.+)", entry.get("text") or "")
    if not m:
        return []
    out = []
    for part in split_top(m.group(1)):
        pm = re.match(r"(.+?)\s*\((.*)\)\s*\.?$", part)
        if not pm:
            continue
        group, inner = pm.group(1).strip(), pm.group(2)
        for vm in VARIANT_RE.finditer(inner):
            label = (vm.group(1) or "").strip()
            name = f"{entry['name']}, {title_case(group)}" + (f" ({label})" if label else "")
            out.append({"name": name, "price": int(vm.group(2).replace(",", "")), "priceText": "$" + vm.group(2),
                        "weight": vm.group(3).strip()})
    return out


def merge_items(raw):
    tables = [i for i in raw if i["source"] != "entry"]
    entries = [i for i in raw if i["source"] == "entry"]
    ent_by = {norm(e["name"]): e for e in entries}
    items, used = [], set()
    tables_late = []

    gear_rows = {norm(t["name"]) for t in tables if t.get("source") == "table:Outrunning Gear"}
    for t in tables:
        if t["category"] == "ammunition" and norm(t["name"]) in gear_rows:
            tables_late.append(t)              # Power Cell is gear and ammunition: one item, listed in both tables
            continue
        rec = {"name": t["name"], "category": t["category"], "subcategory": t.get("subcategory"), "page": t["page"],
               "price": t["price"], "priceText": t["priceText"], "weight": t.get("weight"), "stats": t.get("stats"),
               "sources": [{"kind": "table", "page": t["page"], "table": t["source"].split(":", 1)[1]}]}
        e = ent_by.get(norm(t["name"]))
        parent = VARIANT_PARENT.get(t.get("subcategory") or "")
        if t["name"].startswith("Spell Chip ("):
            parent = "Spell Chip"
        if t["category"] == "explosive":
            parent = "Explosives"
        if t["category"] == "ammunition":
            parent = "Ammunition"
        if e is not None and not parent:
            used.add(id(e))
            rec["sources"].append({"kind": "entry", "page": e["page"]})
            rec["text"] = e.get("text")
            if e["price"] is not None and rec["price"] is not None and e["price"] != rec["price"]:
                rec["conflict"] = f"table {rec['priceText']} vs entry {e['priceText']}"
        if parent:
            rec["parent"] = parent
            if parent in VARIANT_PARENT.values() and parent != "Repair Parts":
                base = rec["name"]
                use = re.match(r"^(.*?)\s*\(([^)]*)\)$", base)
                if use and parent == "Cosmic Symbol":      # "Relic (held)": how it's carried is a stat
                    base = use.group(1)
                    rec["stats"] = {**(rec.get("stats") or {}), "usage": use.group(2)}
                rec["name"] = f"{parent} ({base})"
            pe = ent_by.get(norm(parent))
            if pe is not None:
                used.add(id(pe))
                rec["sources"].append({"kind": "entry", "page": pe["page"], "parentEntry": parent})
        items.append({k: v for k, v in rec.items() if v not in (None, [], {})})
    for t in tables_late:
        g = next(r for r in items if norm(r["name"]) == norm(t["name"]))
        g["sources"].append({"kind": "table", "page": t["page"], "table": t["source"].split(":", 1)[1],
                             "stats": t.get("stats")})
        g["alsoAmmunition"] = True

    for e in entries:
        group_names = {norm(n) for n in list(VARIANT_PARENT.values()) + ["Spell Chip", "Explosives", "Ammunition"]}
        if id(e) in used and norm(e["name"]) not in group_names:
            continue
        variants = prose_variants(e)
        is_group = norm(e["name"]) in group_names or bool(variants)
        cat = e["category"]
        if cat == "weaponProperty":
            continue                                   # rules, not items: see "rules"
        sub = None
        if cat == "tool":
            sub = "crafter" if e.get("subsection") == "Crafter’s Tools" else "other"
        if cat == "service":
            sub = "lifestyle"
        rec = {"name": e["name"], "category": cat, "subcategory": sub, "page": e["page"], "price": e["price"],
               "priceText": e["priceText"], "text": e.get("text"), "sources": [{"kind": "entry", "page": e["page"]}]}
        if is_group:
            rec["group"] = True                        # a heading entry: the priced items are its variants
        row = next((r for r in items if norm(r["name"]) == norm(e["name"]) and not r.get("parent")), None)
        if row is not None:                            # the gear table also lists the heading ("Computer ... Varies")
            row["group"] = rec.get("group") or row.get("group")
            row["text"] = rec["text"]
            row["sources"].append({"kind": "entry", "page": e["page"]})
        else:
            items.append({k: v for k, v in rec.items() if v not in (None, [], {})})
        for v in variants:
            items.append({"name": v["name"], "category": cat, "subcategory": sub, "page": e["page"], "price": v["price"],
                          "priceText": v["priceText"], "weight": v["weight"], "parent": e["name"],
                          "sources": [{"kind": "entry-variant", "page": e["page"], "parentEntry": e["name"]}]})
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--out", default="dev/source-inventory/equipment.json")
    ap.add_argument("--dump-blocks", default=None, help="write the raw block stream here (debugging)")
    a = ap.parse_args()
    blocks = collect(a.pdf)
    entries, tables = build_inventory(blocks)
    if a.dump_blocks:
        slim = [{k: (v if k != "words" else " ".join(w["text"] for w in v)) for k, v in b.items() if k != "table"}
                | ({"table": {k: b["table"][k] for k in ("title", "header", "rows")}} if b["kind"] == "table" else {})
                for b in blocks]
        Path(a.dump_blocks).write_text(json.dumps(slim, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
    raw = inventory(entries, tables)
    items = merge_items(raw)
    rules = []
    for e in entries:
        if e.get("kind") == "sidebar":
            s = e["ref"]
            rules.append({"page": s["page"], "kind": "sidebar", "section": s["section"], "title": s["title"],
                          "text": "\n".join(p for p in s["paras"] if p)})
    # rules prose that isn't an item: section intros, Non-Lethal Ranged Attacks, mod slot rules, weapon properties
    for e in entries:
        if e.get("kind") == "rules" and e.get("text"):
            rules.append({"page": e["page"], "kind": "prose", "section": e["section"], "title": e["name"],
                          "text": e["text"], "tables": e["tables"] or None})
    for i in raw:
        if i["category"] == "weaponProperty":
            rules.append({"page": i["page"], "kind": "weaponProperty", "section": "Weapons", "title": i["name"],
                          "text": i.get("text")})
    counts = {}
    for i in items:
        counts[i["category"]] = counts.get(i["category"], 0) + 1
    out = {"source": Path(a.pdf).name, "book": "Outrunner's Handbook", "version": "0.1.1", "pages": [FIRST_PAGE, LAST_PAGE],
           "generatedBy": "tools/extract-equipment.py",
           "counts": dict(sorted(counts.items())), "total": len(items),
           "items": items, "rules": rules,
           "tables": [{k: t[k] for k in ("page", "title", "header", "entry")} | {"rows": [r["cells"] for r in t["rows"]]}
                      for t in tables]}
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{len(items)} items, {len(tables)} tables, {len(rules)} rules sections -> {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
