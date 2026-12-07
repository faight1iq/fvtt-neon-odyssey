#!/usr/bin/env node
// Equipment coverage report: the Outrunner's Handbook inventory vs the "equipment" compendium.
//
//   node tools/equipment-coverage.mjs
//     [--inventory dev/source-inventory/equipment.json] [--pack packs/equipment]
//     [--out dev/source-inventory/equipment-coverage.md] [--json dev/source-inventory/equipment-coverage.json]
//
// Requires classic-level (npm install in the repository root). Close Foundry first, or point --pack at a copy:
// LevelDB allows only one reader.
//
// Writes three tables: items missing from the pack; pack items with wrong or incomplete data; pack items
// with no source entry. Items under "Needs review" (tools/equipment-review.json) are listed separately and
// don't count against the zero-missing / zero-truncated goal.

import { ClassicLevel } from "classic-level";
import fs from "node:fs";
import path from "node:path";
import { itemRulesText } from "./equipment-text.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const INV = arg("--inventory", path.join(ROOT, "dev/source-inventory/equipment.json"));
const PACK = arg("--pack", path.join(ROOT, "packs/equipment"));
const OUT = arg("--out", path.join(ROOT, "dev/source-inventory/equipment-coverage.md"));
const OUT_JSON = arg("--json", path.join(ROOT, "dev/source-inventory/equipment-coverage.json"));
const REVIEW = path.join(ROOT, "tools/equipment-review.json");

// ------------------------------------------------------------------ load
const inv = JSON.parse(fs.readFileSync(INV, "utf8"));
const review = fs.existsSync(REVIEW) ? JSON.parse(fs.readFileSync(REVIEW, "utf8")) : { items: {} };

const db = new ClassicLevel(PACK, { valueEncoding: "json" });
const docs = {};
for await (const [k, v] of db.iterator()) docs[k] = v;
await db.close();
const folders = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith("!folders!")).map(([, v]) => [v._id, v]));
const folderPath = id => { const p = []; while ( id && folders[id] ) { p.unshift(folders[id].name); id = folders[id].folder; } return p; };
const packItems = Object.entries(docs).filter(([k]) => k.startsWith("!items!") && !k.includes(".")).map(([, v]) => v);

// Content that isn't from the Outrunner's Handbook: John's Paradox RPG gear and the bundled SRD tools.
const OUT_OF_SCOPE = p => p[0] === "Paradox RPG Equipment" || p[0] === "SRD";

// ------------------------------------------------------------------ helpers
const norm = s => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]/g, "");
const swapComma = s => { const m = String(s).match(/^(.+?),\s*(.+)$/); return m ? `${m[2]} ${m[1]}` : null; };
const text = html => String(html ?? "").replace(/<\/(p|li|h\d)>/g, "\n").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").trim();
const words = s => String(s).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'/+.\- ]/g, " ").split(/\s+/)
  .map(w => w.replace(/^[.'-]+|[.'-]+$/g, "")).filter(Boolean);
const sentences = s => String(s).replace(/\n/g, " ").split(/(?<=[.!?])\s+(?=[A-Z(])/).map(x => x.trim()).filter(x => x.length > 12);
// a sentence counts as present when 85% of its words appear, in order-free fashion, in the target text
const present = (sent, hay) => { const w = words(sent); const h = new Set(words(hay)); return w.filter(x => h.has(x)).length / w.length >= 0.85; };

const parseWeight = w => {
  if ( w == null ) return null;
  const s = String(w).trim();
  if ( /^(—|-)$/.test(s) ) return 0;
  if ( /varies/i.test(s) ) return null;
  const m = s.replace(/1b\./, "lb.").match(/(\d+)?\s*(\d+\/\d+)?\s*lb/);
  if ( !m ) return null;
  let v = m[1] ? Number(m[1]) : 0;
  if ( m[2] ) { const [a, b] = m[2].split("/").map(Number); v += a / b; }
  return v;
};
const dice = s => { const m = String(s).match(/(\d+)d(\d+)/); return m ? { number: +m[1], denomination: +m[2] } : null; };

const STD_PROPS = { heavy: "hvy", light: "lgt", finesse: "fin", reach: "rch", "two-handed": "two", "two handed": "two",
  thrown: "thr", versatile: "ver", ammunition: "amm", loading: "lod" };
const NO_PROPS = { braced: "braced", burst: "burst", "close quarters": "closeQuarters", powered: "powered",
  pummel: "pummel", reload: "reload", scatter: "scatter" };
function bookProps(propText) {
  const out = new Set();
  for ( const part of String(propText).split(/,(?![^(]*\))/) ) {
    const name = part.replace(/\(.*$/, "").trim().toLowerCase();
    if ( STD_PROPS[name] ) out.add(STD_PROPS[name]);
    else if ( NO_PROPS[name] ) out.add(NO_PROPS[name]);
    else if ( name.startsWith("range") ) out.add("thr");   // Throwing Blade prints "Thrown, Range (20/60)"
  }
  return out;
}
// the numbers that go with a property and must stay in the description
function propertyNumbers(propText) {
  const nums = [];
  const p = String(propText);
  const pw = p.match(/Powered \(([^)]+)\)/); if ( pw ) nums.push(...pw[1].split(";").map(x => x.trim()));
  const rl = p.match(/Reload \((\d+)/i); if ( rl ) nums.push(rl[1]);
  const sc = p.match(/Scatter \(([^)]+)\)/); if ( sc ) nums.push(sc[1].replace(/\s*ft\.?/, ""));
  return nums;
}
const WEAPON_TYPE = { martialM: "martialM", martialR: "martialR", simpleM: "simpleM", simpleR: "simpleR" };

// ------------------------------------------------------------------ match
const scoped = packItems.filter(i => !OUT_OF_SCOPE(folderPath(i.folder)));
const byName = new Map();
for ( const p of scoped ) {
  byName.set(norm(p.name), p);
  const sw = swapComma(p.name); if ( sw ) byName.set(norm(sw), p);
}
// Group headings are not items: their priced variants are. Tool headings (Game Set, Musician's Instrument) are the
// exception: they are the tool proficiency that classes and species grant, so they stay as items.
const items = inv.items.filter(i => !i.group || i.category === "tool");
const groupText = Object.fromEntries(inv.items.filter(i => i.group).map(g => [g.name, g.text ?? ""]));
const matched = new Map();                                    // pack _id -> inventory item
const rows = { missing: [], wrong: [], noSource: [], review: [] };

for ( const it of items ) {
  let p = byName.get(norm(it.name)) ?? (swapComma(it.name) && byName.get(norm(swapComma(it.name))));
  let how = "name";
  if ( !p ) {
    // fallback: same source page and a near-identical name (word overlap)
    const w = new Set(words(it.name));
    p = scoped.find(x => !matched.has(x._id) && String(x.system?.source?.page ?? "").split(/[-,]/).some(n => +n === it.page)
      && words(x.name).filter(y => w.has(y)).length / Math.max(w.size, words(x.name).length) >= 0.75);
    how = "page";
  }
  const rev = review.items[it.name];
  if ( !p ) { (rev ? rows.review : rows.missing).push({ it, note: rev?.note }); continue; }
  matched.set(p._id, it);

  const issues = [];
  const s = p.system ?? {};
  // price ($ notes are stored as the gp value)
  // a bundle (Bullets x20) stores per-unit price and weight: compare the whole stack with the book
  const qty = Number(it.stats?.amount) > 1 ? s.quantity ?? 1 : 1;
  const stackPrice = Math.round((s.price?.value ?? 0) * qty * 100) / 100;
  if ( it.price != null && stackPrice !== it.price ) issues.push(`price ${stackPrice} ≠ $${it.price.toLocaleString("en-US")}${qty > 1 ? ` (×${qty})` : ""}`);
  // weight
  const bw = parseWeight(it.weight);
  if ( bw != null && Math.abs((s.weight?.value ?? 0) * qty - bw) > 0.01 ) issues.push(`weight ${s.weight?.value ?? "—"}${qty > 1 ? ` ×${qty}` : ""} ≠ ${it.weight}`);

  if ( it.category === "weapon" ) {
    const st = it.stats ?? {};
    const d = dice(st.damage);
    const type = String(st.damage).split(" ").pop().toLowerCase();
    const b = s.damage?.base ?? {};
    if ( d && (b.number !== d.number || b.denomination !== d.denomination) ) issues.push(`damage ${b.number}d${b.denomination} ≠ ${st.damage}`);
    if ( type && !(b.types ?? []).includes(type) ) issues.push(`damage type ${(b.types ?? []).join("/") || "—"} ≠ ${type}`);
    if ( s.type?.value !== WEAPON_TYPE[it.subcategory] ) issues.push(`weapon type ${s.type?.value} ≠ ${it.subcategory}`);
    if ( st.mastery && String(s.mastery ?? "").toLowerCase() !== st.mastery.toLowerCase() ) issues.push(`mastery ${s.mastery ?? "—"} ≠ ${st.mastery}`);
    const want = bookProps(st.properties), have = new Set(s.properties ?? []);
    const miss = [...want].filter(k => !have.has(k)), extra = [...have].filter(k => !want.has(k) && k !== "mgc");
    if ( miss.length ) issues.push(`properties missing: ${miss.join(", ")}`);
    if ( extra.length ) issues.push(`properties not in book: ${extra.join(", ")}`);
    const rng = String(st.properties).match(/Range\s*\(?\s*(\d[\d,]*)\/(\d[\d,]*)/);
    if ( rng ) {
      const [n, l] = [+rng[1].replace(/,/g, ""), +rng[2].replace(/,/g, "")];
      if ( s.range?.value !== n || s.range?.long !== l ) issues.push(`range ${s.range?.value ?? "—"}/${s.range?.long ?? "—"} ≠ ${n}/${l}`);
    }
    const ver = String(st.properties).match(/Versatile \((\d+d\d+)\)/);
    if ( ver ) { const v = dice(ver[1]); if ( s.damage?.versatile?.denomination !== v.denomination ) issues.push(`versatile ${s.damage?.versatile?.number ?? "—"}d${s.damage?.versatile?.denomination ?? "—"} ≠ ${ver[1]}`); }
    const desc = text(s.description?.value);
    const lost = propertyNumbers(st.properties).filter(n => !desc.includes(n.replace(/\s+/g, " ")));
    if ( lost.length ) issues.push(`description lacks property numbers: ${lost.join(", ")}`);
  }

  if ( it.category === "armor" ) {
    const st = it.stats ?? {};
    const ac = String(st["armor class (ac)"] ?? "");
    const base = +(ac.match(/\d+/)?.[0] ?? NaN);
    if ( !Number.isNaN(base) && s.armor?.value !== base ) issues.push(`AC ${s.armor?.value} ≠ ${ac}`);
    const cap = ac.match(/max (\d+)/);
    const wantDex = /Dex/.test(ac) ? (cap ? +cap[1] : null) : 0;
    if ( it.subcategory !== "Shield" && (s.armor?.dex ?? null) !== wantDex ) issues.push(`Dex cap ${s.armor?.dex ?? "none"} ≠ ${wantDex ?? "none"}`);
    const str = String(st.strength ?? "").match(/\d+/);
    if ( (s.strength || null) !== (str ? +str[0] : null) ) issues.push(`Strength ${s.strength ?? "—"} ≠ ${st.strength}`);
    const stealth = /Disadvantage/.test(st.stealth ?? "");
    if ( stealth !== (s.properties ?? []).includes("stealthDisadvantage") ) issues.push(`stealth ${stealth ? "Disadvantage missing" : "Disadvantage not in book"}`);
  }

  // Rules text. Weapons and armor have no prose in the book (only table stats, checked above).
  const src = itemRulesText(it, groupText);
  // Book prose only: drop the build's labeled data lines (Price:, Requires:, Usage:, ...) and journal links.
  const DATA = /^<p><strong>(Price|Requires|Can't be used with|Bundle|Amount|Storage|Usage|DC|Hp Regained|HP Regained|Damage|Properties|Mastery|Armor Class|Strength|Stealth|Don and Doff):<\/strong>/;
  const desc = text(String(s.description?.value ?? "").split(/(?=<p>)/).filter(p => !DATA.test(p) && !p.includes("@UUID")).join(""));
  const prose = !["weapon", "armor"].includes(it.category);
  if ( prose && src ) {
    const fielded = /^(Ability|Weight|Utilize|Craft|Variants):/m.test(src);
    if ( fielded ) {
      // tool entries: each field's value must be in the description
      const fields = [...src.matchAll(/^(Ability|Utilize|Craft|Variants):\s*(.+)$/gm)];
      const lost = fields.filter(([, k, v]) => !present(v, desc)).map(([, k]) => k);
      if ( lost.length ) issues.push(`description lacks ${lost.join(", ")} (book: ${fields.filter(([, k]) => lost.includes(k)).map(([, k, v]) => `${k}: ${v}`).join("; ").slice(0, 160)})`);
    } else {
      const sents = sentences(src);
      const absent = sents.filter(x => !present(x, desc));
      if ( absent.length ) issues.push(`description incomplete: ${sents.length - absent.length}/${sents.length} source sentences present (first missing: “${absent[0].slice(0, 70)}…”)`);
    }
  }
  if ( prose && desc && !/[.!?)”:]\s*$/.test(desc) && !/^(Ability|Utilize|Craft)/m.test(desc) ) issues.push("description ends mid-sentence");
  // Sentences in the pack the book doesn't say: from a neighboring entry, or not from the book at all.
  if ( prose && desc ) {
    const loose = (sent, hay) => { const w = words(sent); const h = new Set(words(hay)); return w.filter(x => h.has(x)).length / w.length >= 0.6; };
    const own = src + " " + it.name + " " + (it.stats ? Object.values(it.stats).join(" ") : "");
    const extra = [];
    for ( const ps of sentences(desc) ) {
      if ( words(ps).length < 6 || loose(ps, own) ) continue;
      const nb = items.find(o => o !== it && o.text && present(ps, o.text));
      extra.push(nb ? `text merged from “${nb.name}”: “${ps.slice(0, 60)}…”` : `text not in the book: “${ps.slice(0, 80)}…”`);
    }
    issues.push(...extra);
  }
  if ( how === "page" ) issues.push(`matched by page (pack name “${p.name}”)`);
  if ( rev ) rows.review.push({ it, p, issues: issues.length ? issues : ["built as noted"], note: rev.note });
  else if ( issues.length ) rows.wrong.push({ it, p, issues });
}
for ( const p of scoped ) if ( !matched.has(p._id) ) rows.noSource.push({ p, path: folderPath(p.folder).join(" / ") || "(root)" });
const outOfScope = packItems.filter(i => OUT_OF_SCOPE(folderPath(i.folder)));

// ------------------------------------------------------------------ write
const esc = s => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const cat = it => it.subcategory ? `${it.category} (${it.subcategory})` : it.category;
const price = it => it.priceText ?? "—";
const L = [];
L.push(`# Equipment coverage — Outrunner's Handbook v${inv.version} vs \`packs/equipment\``, "");
L.push(`Generated by \`tools/equipment-coverage.mjs\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from \`${path.relative(ROOT, INV)}\` (${items.length} items; ${inv.items.length - items.length} group headings whose variants are the items).`, "");
L.push("| | Count |", "|---|---|",
  `| Source items | ${items.length} |`,
  `| Found in pack, data matches | ${items.length - rows.missing.length - rows.wrong.length - rows.review.filter(r => r.issues[0] !== "built as noted").length} |`,
  `| **Missing from pack** | **${rows.missing.length}** |`,
  `| **In pack, wrong or incomplete** | **${rows.wrong.length}** |`,
  `| Needs review | ${rows.review.length} |`,
  `| Neon Odyssey pack items with no source entry | ${rows.noSource.length} |`,
  `| Out of scope (Paradox RPG, SRD tools) | ${outOfScope.length} |`, "");

const byCat = {};
for ( const r of rows.missing ) byCat[r.it.category] = (byCat[r.it.category] ?? 0) + 1;
L.push(`## 1. Missing from the pack (${rows.missing.length})`, "");
L.push(`By category: ${Object.entries(byCat).sort().map(([k, v]) => `${k} ${v}`).join(", ")}.`, "");
L.push("| Page | Category | Name | Price |", "|---|---|---|---|");
for ( const { it } of rows.missing.sort((a, b) => a.it.page - b.it.page || a.it.name.localeCompare(b.it.name)) )
  L.push(`| ${it.page} | ${cat(it)} | ${esc(it.name)} | ${esc(price(it))} |`);
L.push("");

L.push(`## 2. In the pack with wrong or incomplete data (${rows.wrong.length})`, "");
L.push("| Page | Name | Pack id | Problems |", "|---|---|---|---|");
for ( const { it, p, issues } of rows.wrong.sort((a, b) => a.it.page - b.it.page || a.it.name.localeCompare(b.it.name)) )
  L.push(`| ${it.page} | ${esc(it.name)} | \`${p._id}\` | ${issues.map(esc).join("<br>")} |`);
L.push("");

L.push(`## 3. Pack items with no source entry (${rows.noSource.length})`, "");
L.push("Neon Odyssey folders only. These have no entry in the Outrunner's Handbook equipment chapter.", "");
L.push("| Pack id | Name | Type | Folder |", "|---|---|---|---|");
for ( const { p, path: fp } of rows.noSource ) L.push(`| \`${p._id}\` | ${esc(p.name)} | ${p.type} | ${esc(fp)} |`);
L.push("", `Out of scope and not checked: ${outOfScope.length} items in the "Paradox RPG Equipment" and "SRD" folders.`, "");

L.push(`## Needs review (${rows.review.length})`, "");
L.push("The source is unreadable, ambiguous or self-contradictory here. These don't count against the zero-missing goal.", "");
L.push("| Page | Name | Note | Pack problems |", "|---|---|---|---|");
for ( const { it, note, issues } of rows.review ) L.push(`| ${it.page} | ${esc(it.name)} | ${esc(note)} | ${esc((issues ?? ["missing"]).join("; "))} |`);
for ( const [name, r] of Object.entries(review.source ?? {}) ) L.push(`| ${r.page} | ${esc(name)} | ${esc(r.note)} | (source only) |`);
L.push("");

fs.writeFileSync(OUT, L.join("\n"), "utf8");
fs.writeFileSync(OUT_JSON, JSON.stringify({
  missing: rows.missing.map(r => r.it.name), wrong: rows.wrong.map(r => ({ name: r.it.name, id: r.p._id, issues: r.issues })),
  noSource: rows.noSource.map(r => ({ id: r.p._id, name: r.p.name })), review: rows.review.map(r => r.it.name)
}, null, 1), "utf8");
console.log(`missing ${rows.missing.length}, wrong ${rows.wrong.length}, no source ${rows.noSource.length}, review ${rows.review.length} -> ${path.relative(ROOT, OUT)}`);
