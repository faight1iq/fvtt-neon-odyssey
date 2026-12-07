#!/usr/bin/env node
// Feature coverage audit: the two books (dev/source-inventory/features.json, from tools/extract-features.py) vs the
// classes, class-features, origins and feats compendiums.
//
//   node tools/features-audit.mjs [--packs packs] [--out dev/source-inventory/features-coverage.md]
//
// Close Foundry first (or point --packs at a copy). Requires classic-level (npm install in the repository root).
//
// Checks
//   1. Missing: every class feature, class option, subclass feature, species trait and origin feat in the books is
//      granted by the right class / subclass / species at the right level (or, for options and feats, exists).
//   2. Text: the item's description holds every sentence of the book's text (truncation), nothing from a
//      neighboring entry, and no broken words ("make- shift").
//   3. Activities: the book says the player does something at the table (an action, Bonus Action, Reaction,
//      a limited number of uses, or a save the target makes) and the item has no activity or uses for it.
//   4. Proficiencies: the book grants a proficiency, training or Expertise and no Trait advancement grants it.
//   5. Core traits: each class's Trait advancements against its Core Traits table.
//   6. Items in the packs with no source entry.

import { ClassicLevel } from "classic-level";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const PACKS = arg("--packs", path.join(ROOT, "packs"));
const OUT = arg("--out", path.join(ROOT, "dev/source-inventory/features-coverage.md"));
const OUT_JSON = OUT.replace(/\.md$/, ".json");
const MOD = "fvtt-neon-odyssey";
const src = JSON.parse(fs.readFileSync(path.join(ROOT, "dev/source-inventory/features.json"), "utf8"));
const reviewFile = path.join(ROOT, "tools/features-review.json");
const review = fs.existsSync(reviewFile) ? JSON.parse(fs.readFileSync(reviewFile, "utf8")) : { items: {}, source: {} };

// ------------------------------------------------------------------ packs
async function readPack(name) {
  const db = new ClassicLevel(path.join(PACKS, name), { valueEncoding: "json" });
  const docs = {};
  for await (const [k, v] of db.iterator()) docs[k] = v;
  await db.close();
  return docs;
}
const packs = {};
for ( const p of ["classes", "class-features", "origins", "feats"] ) packs[p] = await readPack(p);
const items = {};                                         // uuid -> item
const folders = {};
for ( const [p, docs] of Object.entries(packs) ) for ( const [k, v] of Object.entries(docs) ) {
  if ( k.startsWith("!items!") ) items[`Compendium.${MOD}.${p}.Item.${v._id}`] = { ...v, _pack: p };
  if ( k.startsWith("!folders!") ) folders[`${p}.${v._id}`] = v;
}
const folderPath = it => { const p = []; let f = it.folder; while ( f && folders[`${it._pack}.${f}`] ) { p.unshift(folders[`${it._pack}.${f}`].name); f = folders[`${it._pack}.${f}`].folder; } return p.join(" / "); };
const advList = it => { const a = it.system?.advancement ?? []; return Array.isArray(a) ? a : Object.values(a); };
const byType = t => Object.values(items).filter(i => i.type === t);

// ------------------------------------------------------------------ text helpers
const norm = s => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]/g, "").replace(/(.)\1+/g, "$1");
const eqSrc = JSON.parse(fs.readFileSync(path.join(ROOT, "dev/source-inventory/equipment.json"), "utf8"));
const keyOf = s => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]/g, "");
const CRAFTER = eqSrc.items.filter(i => i.category === "tool" && i.subcategory === "crafter").map(i => keyOf(i.name));
const BOOK_WEAPONS = eqSrc.items.filter(i => i.category === "weapon").map(i => ({ key: keyOf(i.name), cat: i.subcategory, props: (i.stats?.properties ?? "").toLowerCase() }));
const html2text = h => String(h ?? "").replace(/<\/(p|li|h\d|tr)>/g, "\n").replace(/<[^>]+>/g, " ").replace(/\[\[\/r\s*([^\]]+)\]\]/g, "$1")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").trim();
const words = s => String(s).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'/+.\- ]/g, " ").split(/\s+/)
  .map(w => w.replace(/^[.'-]+|[.'-]+$/g, "")).filter(Boolean);
const sentences = s => String(s).replace(/\n/g, " ").split(/(?<=[.!?])\s+(?=[A-Z(])/).map(x => x.trim()).filter(x => x.length > 12);
const present = (sent, hay, t = 0.85) => { const w = words(sent); const h = new Set(words(hay)); return w.filter(x => h.has(x)).length / w.length >= t; };
const short = (s, n = 70) => { s = String(s).replace(/\s+/g, " "); return s.length > n ? s.slice(0, n) + "…" : s; };

// ------------------------------------------------------------------ what the book asks for
const ACTS = [
  ["action", /\b(As an action|as a Magic action|take the Magic action|a Magic action|as a Utilize action|take an action to)\b/i],
  ["bonus", /\b(As a Bonus Action|take a Bonus Action|use a Bonus Action|use your Bonus Action|Bonus Action to)\b/i],
  ["reaction", /\b(take a Reaction|use your Reaction|use a Reaction|as a Reaction|take your Reaction)\b/i]
];
const LIMITED = /(once per (Short|Long) Rest|a number of times equal to|regain (all )?expended uses|can’t (use|do so|use this feature|use it) again until|can't (use|do so|use this feature|use it) again until|you can use this (feature|benefit) (once|twice|\w+ times)|Once per turn)/i;
const TARGET_SAVE = /\b(must (make|succeed on) an? \w+ saving throw|makes? an? \w+ saving throw|succeed on an? \w+ saving throw)/i;

const SKILLS = { acrobatics: "acr", "animal handling": "ani", arcana: "arc", athletics: "ath", deception: "dec", history: "his",
  insight: "ins", intimidation: "itm", investigation: "inv", medicine: "med", nature: "nat", perception: "prc", performance: "prf",
  persuasion: "per", religion: "rel", "sleight of hand": "slt", stealth: "ste", survival: "sur" };
// House rule: the books' Computers and Technology skills are the Computer Interface and Technology Toolkit tools.
const SKILL_TOOLS = { computers: "tool:computerinterface", technology: "tool:technologytoolkit" };
const TOOLS = { "artist’s supplies": "artistssupplies", "brewing supplies": "brewingsupplies", "chef’s utensils": "chefsutensils",
  "chemist’s supplies": "chemistssupplies", "construction tools": "constructiontools", "electronics tools": "electronicstools",
  "engineer’s tools": "engineerstools", "jewelry tools": "jewelrytools", "mechanic’s tools": "mechanicstools",
  "polymer-molding tools": "polymermoldingtools", "surveying tools": "surveyingtools", "textile tools": "textiletools",
  "bypass tools": "bypasstools", "forger’s kit": "forgerskit", "game set": "gameset", "infiltrator’s kit": "infiltratorskit",
  "musician’s instrument": "musiciansinstrument", "navigation tools": "navigationtools", "pharma kit": "pharmakit",
  "spiking deck": "spikingdeck", "toxin kit": "toxinkit" };
const ABIL = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };

/** Proficiency grants named in a feature's text: [{ key, choice, phrase }]. */
function proficienciesIn(text) {
  const out = [];
  const t = String(text ?? "");
  for ( const m of t.matchAll(/(?:gain|have) proficiency (?:in|with) ([^.;]+)/gi) ) out.push(...profTargets(m[1], m[0]));
  for ( const m of t.matchAll(/([^.]*?)(?:,? and)? you(?:’re| are) proficient with (them|it|[^.;]+)/gi) ) {
    const obj = /^(them|it)$/i.test(m[2]) ? m[1] : m[2];
    out.push(...profTargets(obj, m[0]));
  }
  for ( const m of t.matchAll(/(?:gain )?training with ((?:Light|Medium|Heavy)(?: and (?:Light|Medium|Heavy))? armor|Shields)/gi) ) {
    for ( const a of m[1].match(/Light|Medium|Heavy|Shield/gi) ) out.push({ key: `armor:${{ light: "lgt", medium: "med", heavy: "hvy", shield: "shl" }[a.toLowerCase()]}`, phrase: m[0] });
  }
  for ( const m of t.matchAll(/gain Expertise in ([^.;]+)/gi) ) out.push({ key: "expertise", choice: /choice|choose|one|two/i.test(m[1]), phrase: m[0] });
  return out;
}
function profTargets(s, phrase) {
  const out = [];
  const low = s.toLowerCase();
  const choice = /(of your choice|choose|one of|one skill|one tool|any)/i.test(s);
  const saves = low.match(/(strength|dexterity|constitution|intelligence|wisdom|charisma)(?:,? and (strength|dexterity|constitution|intelligence|wisdom|charisma))? saving throws?/);
  if ( saves ) { for ( const a of [saves[1], saves[2]].filter(Boolean) ) out.push({ key: `saves:${ABIL[a]}`, phrase }); return out; }
  for ( const [n, k] of Object.entries(SKILLS) ) if ( new RegExp(`\\b${n}\\b`).test(low) ) out.push({ key: `skills:${k}`, phrase });
  for ( const [n, k] of Object.entries(SKILL_TOOLS) ) if ( new RegExp(`\\b${n}\\b`).test(low) ) out.push({ key: k, phrase });
  for ( const [n, k] of Object.entries(TOOLS) ) if ( low.includes(n) || low.includes(n.replace("’", "'")) ) out.push({ key: `tool:${k}`, phrase });
  if ( /martial weapons/.test(low) ) out.push({ key: "weapon:mar", phrase });
  if ( /simple weapons/.test(low) ) out.push({ key: "weapon:sim", phrase });
  if ( /heavy armor/.test(low) ) out.push({ key: "armor:hvy", phrase });
  if ( /medium armor/.test(low) ) out.push({ key: "armor:med", phrase });
  if ( /shields?\b/.test(low) ) out.push({ key: "armor:shl", phrase });
  if ( !out.length || choice ) out.push({ key: choice ? "choice" : "unknown", choice, phrase });
  return out;
}

// ------------------------------------------------------------------ index the packs
const grantsOf = parent => {                              // level -> [item]
  const by = {};
  for ( const a of advList(parent) ) if ( a.type === "ItemGrant" || a.type === "ItemChoice" ) {
    const lvl = a.level ?? 0;
    const pool = a.type === "ItemGrant" ? a.configuration?.items ?? [] : a.configuration?.pool ?? [];
    for ( const g of pool ) { const it = items[g.uuid ?? g]; if ( it ) (by[lvl] ??= []).push(it); }
  }
  return by;
};
const traitsOf = (parent, upto = 99) => advList(parent).filter(a => a.type === "Trait" && (a.level ?? 0) <= upto);
const traitKeys = (advs) => {
  const keys = new Set();
  for ( const a of advs ) { for ( const g of a.configuration?.grants ?? [] ) keys.add(g); for ( const c of a.configuration?.choices ?? [] ) for ( const p of c.pool ?? [] ) keys.add(p); if ( a.configuration?.mode === "expertise" ) keys.add("expertise"); }
  return keys;
};
const covers = (keys, k) => keys.has(k) || [...keys].some(x => x.endsWith(":*") && k.startsWith(x.slice(0, -1)))
  || (k.startsWith("weapon:") && [...keys].some(x => x.startsWith(k + ":")));

const poolOf = (parent, title) => advList(parent).filter(a => a.type === "ItemChoice" && a.title === title)
  .flatMap(a => (a.configuration?.pool ?? []).map(p => items[p.uuid ?? p]).filter(Boolean));
const optTraits = list => list.flatMap(i => traitsOf(i));
// The paragraphs of an option inside a feature's text: "<Name>. …" up to the next option's paragraph.
function optionText(text, name, names) {
  const ps = String(text ?? "").split("\n");
  const a = ps.findIndex(p => p.startsWith(`${name}. `));
  if ( a < 0 ) return null;
  let b = ps.findIndex((p, j) => j > a && names.some(n => p.startsWith(`${n}. `)));
  return ps.slice(a, b < 0 ? ps.length : b).join("\n");
}
const blockText = b => b ? [b.type, ...b.stats.map(([k, v]) => `${k} ${v}`), ...Object.entries(b.sections).flatMap(([h, ps]) => [h, ...ps])].join("\n") : "";
const used = new Set();
const rows = { missing: [], text: [], activity: [], prof: [], core: [], level: [], noSource: [], mech: [], review: [] };
const counts = { checked: 0 };

function checkItem(kind, owner, s, it, ownerAdvs) {
  counts.checked++;
  used.add(it._id + it._pack);
  const label = `${owner} — ${s.name}`;
  const raw = String(it.system?.description?.value ?? "");
  const desc = html2text(raw.replace(/<table>(?!<tbody><tr><th>)[\s\S]*?<\/table>/g, " "));
  // 2. text (tables are checked by count; their cells are not sentences)
  const tableIds = [...String(s.text ?? "").matchAll(/\{\{table:([^}]+)\}\}/g)].map(m => m[1]);
  s = { ...s, text: String(s.text ?? "").replace(/\{\{table:[^}]+\}\}/g, "") };
  const sents = sentences(s.text);
  const absent = sents.filter(x => !present(x, desc));
  const issues = [];
  if ( absent.length ) issues.push(`incomplete: ${sents.length - absent.length}/${sents.length} book sentences (first missing: “${short(absent[0])}”)`);
  const haveTables = (raw.match(/<table/g) ?? []).length;
  if ( haveTables < tableIds.length ) issues.push(`missing ${tableIds.length - haveTables} of ${tableIds.length} book table(s) (${tableIds.join(", ")})`);
  if ( desc && !/[.!?)”:]\s*$/.test(desc) ) issues.push(`ends mid-sentence: “…${desc.slice(-50)}”`);
  const broken = [...desc.matchAll(/\b([a-z]+)- ([a-z]+)\b/g)].filter(m => !/\b(and|or|to)$/.test(m[2])).map(m => m[0]);
  if ( broken.length ) issues.push(`broken words: ${[...new Set(broken)].slice(0, 4).join(", ")}`);
  for ( const ps of sentences(desc) ) {
    if ( words(ps).length < 6 || present(ps, s.text, 0.6) ) continue;
    issues.push(`not in the book: “${short(ps, 80)}”`);
    break;
  }
  if ( issues.length ) rows.text.push({ kind, label, id: it._id, pack: it._pack, issues });
  // 3. activities
  const acts = Object.values(it.system?.activities ?? {});
  const actTypes = new Set(acts.map(a => a.activation?.type));
  const needs = [];
  for ( const [t, re] of ACTS ) if ( re.test(s.text) && !actTypes.has(t) ) needs.push(`${t === "action" ? "an Action" : t === "bonus" ? "a Bonus Action" : "a Reaction"} (“${short(s.text.match(re)[0], 30)}”)`);
  const limited = s.text.match(LIMITED);
  const hasUses = !!it.system?.uses?.max || acts.some(a => a.consumption?.targets?.length || a.uses?.max);
  if ( limited && !/Once per turn/i.test(limited[0]) && !hasUses ) needs.push(`limited uses (“${short(limited[0], 40)}”)`);
  const save = s.text.match(TARGET_SAVE);
  if ( save && !acts.some(a => a.type === "save" || (a.type === "cast")) ) needs.push(`a save (“${short(save[0], 40)}”)`);
  if ( needs.length ) rows.activity.push({ kind, label, id: it._id, pack: it._pack, acts: acts.length, needs });
  // 4. proficiencies
  const profs = proficienciesIn(s.text);
  if ( profs.length ) {
    const keys = traitKeys([...advList(it).filter(a => a.type === "Trait"), ...(ownerAdvs ?? [])]);
    const isChoice = /\b(or|choice|choose)\b/i.test(profs[0]?.phrase ?? "");
    let lost = profs.filter(p => p.key !== "unknown" && !(p.key === "choice" ? keys.size : covers(keys, p.key)));
    if ( isChoice && profs.some(p => p.key !== "choice" && p.key !== "unknown" && covers(keys, p.key)) ) lost = lost.filter(p => !/\bor\b/i.test(p.phrase));
    if ( review.items?.[`${owner} — ${s.name}`] ) lost = [];
    if ( lost.length ) rows.prof.push({ kind, label, id: it._id, pack: it._pack, lost: lost.map(p => `${p.key === "choice" ? "a choice" : p.key} (“${short(p.phrase, 60)}”)`) });
  }
}

// ------------------------------------------------------------------ 1. classes
const classItems = Object.fromEntries(byType("class").map(c => [norm(c.name), c]));
const subItems = byType("subclass");
for ( const c of src.classes ) {
  const ci = classItems[norm(c.name)];
  if ( !ci ) { rows.missing.push({ kind: "class", label: c.name, page: c.page }); continue; }
  used.add(ci._id + ci._pack);
  const g = grantsOf(ci);
  for ( const f of c.features ) {
    if ( /^(.* Subclass|Ability Score Improvement|Epic Boon)$/.test(f.name) && !g[f.level]?.some(i => norm(i.name) === norm(f.name)) ) continue;
    const at = g[f.level]?.find(i => norm(i.name) === norm(f.name) || norm(i.name).replace(/i+/g, "i") === norm(f.name).replace(/i+/g, "i"));
    const anyLevel = at ? null : Object.entries(g).find(([, l]) => l.some(i => norm(i.name) === norm(f.name)));
    if ( !at && anyLevel ) rows.level.push({ label: `${c.name} — ${f.name}`, book: f.level, pack: +anyLevel[0] });
    const it = at ?? anyLevel?.[1].find(i => norm(i.name) === norm(f.name))
      ?? Object.values(items).find(i => i._pack === "class-features" && norm(i.name) === norm(f.name) && folderPath(i).startsWith(c.name));
    if ( !it ) { rows.missing.push({ kind: "class feature", label: `${c.name} — Level ${f.level}: ${f.name}`, page: f.page }); continue; }
    if ( !at && !anyLevel ) rows.level.push({ label: `${c.name} — ${f.name}`, book: f.level, pack: "not granted" });
    const opts = poolOf(ci, f.name).filter(i => i._pack === "class-features");
    checkItem("class feature", c.name, f, it, [...traitsOf(ci, f.level), ...optTraits(opts)]);
    const names = opts.map(i => i.name);
    for ( const oi of opts ) {
      const t = optionText(f.text, oi.name, names);
      if ( t ) checkItem("feature option", `${c.name} — ${f.name}`, { name: oi.name, text: t }, oi, traitsOf(oi));
    }
  }
  for ( const [group, opts] of Object.entries(c.options) ) for ( const o of opts ) {
    const it = Object.values(items).find(i => i._pack === "class-features" && norm(i.name) === norm(o.name));
    if ( !it ) { rows.missing.push({ kind: "class option", label: `${c.name} — ${group}: ${o.name}`, page: o.page }); continue; }
    checkItem("class option", `${c.name} (${group})`, o.statBlock ? { ...o, text: `${o.text}\n${blockText(o.statBlock)}` } : o, it, traitsOf(it));
  }
  // 5. core traits
  const ct = c.coreTraits;
  const tk = traitKeys(traitsOf(ci, 1).filter(a => (!a.classRestriction || a.classRestriction === "primary") && a.title !== "Neon Odyssey Tool Proficiency"));
  const saves = (ct["Saving Throw Proficiencies"] ?? "").toLowerCase();
  for ( const [n, k] of Object.entries(ABIL) ) if ( saves.includes(n) && !tk.has(`saves:${k}`) ) rows.core.push({ cls: c.name, what: `Saving throw: ${n}`, book: ct["Saving Throw Proficiencies"] });
  for ( const k of [...tk].filter(k => k.startsWith("saves:")) ) if ( !Object.entries(ABIL).some(([n, a]) => k === `saves:${a}` && saves.includes(n)) && !/primary ability/i.test(saves) )
    rows.core.push({ cls: c.name, what: `Saving throw ${k} not in the book`, book: ct["Saving Throw Proficiencies"] });
  const armor = (ct["Armor Training"] ?? "").toLowerCase();
  for ( const [n, k] of [["light", "lgt"], ["medium", "med"], ["heavy", "hvy"], ["shield", "shl"]] ) {
    if ( armor.includes(n) !== tk.has(`armor:${k}`) ) rows.core.push({ cls: c.name, what: `Armor: ${n} ${armor.includes(n) ? "missing" : "not in the book"}`, book: ct["Armor Training"] || "None" });
  }
  const tools = (ct["Tool Proficiencies"] ?? "").toLowerCase();
  const bookTools = Object.entries(TOOLS).filter(([n]) => tools.includes(n) || tools.includes(n.replace("’", "'"))).map(([, k]) => `tool:${k}`);
  if ( /crafter.s tools/.test(tools) ) bookTools.push(...CRAFTER.map(k => `tool:${k}`));
  const packTools = [...tk].filter(k => k.startsWith("tool:") && !Object.values(SKILL_TOOLS).includes(k));
  for ( const k of bookTools ) if ( !packTools.includes(k) ) rows.core.push({ cls: c.name, what: `Tool: ${k} missing`, book: ct["Tool Proficiencies"] });
  for ( const k of packTools ) if ( !bookTools.includes(k) ) rows.core.push({ cls: c.name, what: `Tool: ${k} not in the book`, book: ct["Tool Proficiencies"] || "None" });
  const skills = (ct["Skill Proficiencies"] ?? "").toLowerCase();
  for ( const [k, tool] of Object.entries(SKILL_TOOLS) ) if ( skills.includes(k) && !tk.has(tool) ) rows.core.push({ cls: c.name, what: `Skill choice ${k[0].toUpperCase() + k.slice(1)} (${tool}) missing from the skill list`, book: short(ct["Skill Proficiencies"], 90) });
  const weapons = (ct["Weapon Proficiencies"] ?? "").toLowerCase();
  const packW = [...tk].filter(k => k.startsWith("weapon:") && k.split(":").length > 2 && !k.endsWith("*"));
  // "Martial weapons that have the Finesse or Light property": the individual weapons must be exactly the book's martial weapons with those properties
  const propM = weapons.match(/martial weapons (?:that have|with) the ([a-z ,]+?) propert/);
  const want = propM ? BOOK_WEAPONS.filter(w => w.cat?.startsWith("martial") && propM[1].split(/,| or | and /).map(x => x.trim()).filter(Boolean).some(pr => new RegExp(`\\b${pr}\\b`).test(w.props))).map(w => w.key) : [];
  const have = packW.map(k => k.split(":")[2]);
  const extra = have.filter(k => !want.includes(k)), lack = want.filter(k => !have.includes(k));
  if ( extra.length ) rows.core.push({ cls: c.name, what: `Weapons: grants ${extra.join(", ")}, not covered by the book`, book: ct["Weapon Proficiencies"] });
  if ( lack.length ) rows.core.push({ cls: c.name, what: `Weapons: missing ${lack.join(", ")}`, book: ct["Weapon Proficiencies"] });
  if ( /martial/.test(weapons) && !/(that have|with the)/.test(weapons) && !tk.has("weapon:mar") ) rows.core.push({ cls: c.name, what: "Weapons: Martial missing", book: ct["Weapon Proficiencies"] });
}

// ------------------------------------------------------------------ subclasses
for ( const s of src.subclasses ) {
  const si = subItems.find(x => norm(x.name) === norm(s.name));
  if ( !si ) { rows.missing.push({ kind: "subclass", label: `${s.class} — ${s.name}`, page: `${s.book} ${s.page}` }); continue; }
  used.add(si._id + si._pack);
  const g = grantsOf(si);
  const ci = classItems[norm(s.class)];
  for ( const f of s.features ) {
    const at = g[f.level]?.find(i => norm(i.name) === norm(f.name));
    const anyLevel = at ? null : Object.entries(g).find(([, l]) => l.some(i => norm(i.name) === norm(f.name)));
    if ( !at && anyLevel ) rows.level.push({ label: `${s.name} — ${f.name}`, book: f.level, pack: +anyLevel[0] });
    const it = at ?? anyLevel?.[1].find(i => norm(i.name) === norm(f.name));
    if ( !it ) { rows.missing.push({ kind: "subclass feature", label: `${s.class} / ${s.name} — Level ${f.level}: ${f.name}`, page: `${s.book} ${f.page}` }); continue; }
    checkItem("subclass feature", `${s.class} / ${s.name}`, f, it, [...traitsOf(si, f.level), ...(ci ? traitsOf(ci, f.level) : [])]);
  }
}

// ------------------------------------------------------------------ species
const races = byType("race");
for ( const sp of src.species ) {
  const ri = races.find(r => norm(r.name) === norm(sp.name));
  if ( !ri ) { rows.missing.push({ kind: "species", label: sp.name, page: `${sp.book} ${sp.page}` }); continue; }
  used.add(ri._id + ri._pack);
  const granted = Object.values(grantsOf(ri)).flat();
  for ( const t of sp.traits ) {
    const it = granted.find(i => norm(i.name) === norm(t.name));
    if ( !it ) { rows.missing.push({ kind: "species trait", label: `${sp.name} — ${t.name}`, page: `${sp.book} ${sp.page}` }); continue; }
    const withOpts = { ...t, text: [t.text, ...(t.options ?? []).map(o => o.text)].join("\n") };
    checkItem("species trait", sp.name, withOpts, it, traitsOf(ri));
    const pool = poolOf(ri, t.name);
    for ( const o of t.options ?? [] ) {
      const oi = granted.find(i => norm(i.name) === norm(o.name)) ?? pool.find(i => norm(i.name) === norm(o.name));
      if ( oi ) checkItem("species trait option", sp.name, o, oi, [...traitsOf(ri), ...traitsOf(oi)]);
      else if ( ["species", "level3"].includes(t.choice) ) rows.missing.push({ kind: "species option", label: `${sp.name} — ${t.name}: ${o.name}`, page: `${sp.book} ${sp.page}` });
    }
    // lineage tables: one option item per row ("Confidant Lineage")
    for ( const id of [...String(t.text).matchAll(/\{\{table:([^}]+)\}\}/g)].map(m => m[1]) ) {
      const tb = src.tables[id];
      if ( !/Lineages$/.test(tb?.title ?? "") ) continue;
      for ( const r of tb.rows ) {
        const oi = pool.find(i => norm(i.name) === norm(`${r[0]} Lineage`));
        if ( !oi ) { rows.missing.push({ kind: "species lineage", label: `${sp.name} — ${r[0]}`, page: `${sp.book} ${tb.page}` }); continue; }
        checkItem("species lineage", sp.name, { name: oi.name, text: tb.header.slice(1).map((h, i) => `${h}. ${r[i + 1]}`).join("\n") }, oi, traitsOf(oi));
      }
    }
  }
  const speed = +(sp.fields.Speed ?? "").match(/\d+/)?.[0];
  if ( speed && ri.system?.movement?.walk !== speed ) rows.core.push({ cls: sp.name, what: `Speed ${ri.system?.movement?.walk} ≠ ${speed}`, book: sp.fields.Speed });
  const type = (sp.fields["Creature Type"] ?? "").toLowerCase();
  if ( type && !type.includes(ri.system?.type?.value ?? "-") ) rows.core.push({ cls: sp.name, what: `Creature type ${ri.system?.type?.value} ≠ ${sp.fields["Creature Type"]}`, book: sp.fields["Creature Type"] });
}

// ------------------------------------------------------------------ feats
for ( const f of src.feats ) {
  const it = Object.values(items).find(i => i.type === "feat" && (i._pack === "feats" || i._pack === "origins") && norm(i.name) === norm(f.name));
  if ( !it ) { rows.missing.push({ kind: "origin feat", label: f.name, page: f.page }); continue; }
  checkItem("origin feat", "Origin Feats", f, it, []);
  if ( f.prerequisite && !html2text(it.system?.description?.value).includes(f.prerequisite.split(" ")[0]) && !(it.system?.prerequisites?.items?.length) )
    rows.text.push({ kind: "origin feat", label: f.name, id: it._id, pack: it._pack, issues: [`prerequisite (${f.prerequisite}) not stated`] });
}

// ------------------------------------------------------------------ 6. no source
const SRD = it => /SRD|5\.2|System Reference/i.test(JSON.stringify(it.system?.source ?? "")) || /^SRD/.test(folderPath(it));
for ( const it of Object.values(items) ) {
  if ( used.has(it._id + it._pack) || it.type === "background" ) continue;
  if ( it._pack === "origins" && it.type === "feat" && races.some(r => Object.values(grantsOf(r)).flat().includes(it)) ) continue; // a trait we didn't match is listed under missing
  if ( folderPath(it).startsWith("Crew Roles") ) continue;              // starship crew rules, not character features
  if ( folderPath(it).startsWith("Fighting Style Feats") ) { counts.fightingStyles = (counts.fightingStyles ?? 0) + 1; continue; } // the books send players to the D&D Basic Rules for these
  const granted = Object.values(items).some(p => advList(p).some(a => (a.configuration?.items ?? a.configuration?.pool ?? []).some(g => (g.uuid ?? g) === `Compendium.${MOD}.${it._pack}.Item.${it._id}`)));
  rows.noSource.push({ id: it._id, name: it.name, type: it.type, pack: it._pack, folder: folderPath(it), srd: SRD(it), granted });
}

// ------------------------------------------------------------------ 8. formulas and effects
const effectKeys = new Set(Object.entries(packs).flatMap(([p, d]) => Object.keys(d).filter(k => k.startsWith("!items.effects!")).map(k => `${p}.${k.split("!")[2]}`)));
const scaleKeys = new Set();
const classIds = new Set();
for ( const it of Object.values(items) ) if ( ["class", "subclass"].includes(it.type) ) {
  const id = it.system?.identifier ?? norm(it.name); classIds.add(id);
  for ( const a of advList(it) ) if ( a.type === "ScaleValue" ) scaleKeys.add(`${id}.${a.configuration?.identifier || String(a.title ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`);
}
for ( const it of Object.values(items) ) {
  const s = JSON.stringify(it.system ?? {});
  for ( const m of s.matchAll(/@(classes|subclasses)\.([a-z0-9-]+)\./g) ) if ( !classIds.has(m[2]) ) { rows.mech.push({ name: it.name, id: it._id, pack: it._pack, what: `formula names class “${m[2]}”, which doesn't exist` }); break; }
  for ( const m of s.matchAll(/@scale\.([a-z0-9-]+)\.([a-z0-9-]+)/g) ) if ( !scaleKeys.has(`${m[1]}.${m[2]}`) ) { rows.mech.push({ name: it.name, id: it._id, pack: it._pack, what: `formula uses @scale.${m[1]}.${m[2]}, which no class or subclass defines` }); break; }
  const lost = (it.effects ?? []).filter(e => !effectKeys.has(`${it._pack}.${it._id}.${e}`));
  if ( lost.length ) rows.mech.push({ name: it.name, id: it._id, pack: it._pack, what: `${lost.length} effect(s) listed but missing from the pack` });
}

// ------------------------------------------------------------------ write
const esc = s => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const L = [];
const C = src.counts;
L.push("# Features coverage — Outrunner's Handbook + Overdrive Expansion v0.1.1 vs the classes, class-features, origins and feats packs", "");
L.push(`Generated by \`tools/features-audit.mjs\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from \`dev/source-inventory/features.json\`.`, "");
L.push("| | Count |", "|---|---|",
  `| Book entries | ${C.classFeatures} class features, ${C.classOptions} class options, ${C.subclasses} subclasses (${C.subclassFeatures} features), ${C.species} species (${C.speciesTraits} traits), ${C.feats} origin feats |`,
  `| Pack items checked against their book text | ${counts.checked} |`,
  `| **Missing from the packs** | **${rows.missing.length}** |`,
  `| **Granted at the wrong level, or not granted** | **${rows.level.length}** |`,
  `| **Text truncated, incomplete or not from the book** | **${rows.text.length}** |`,
  `| **Rules with no activity or uses** | **${rows.activity.length}** |`,
  `| **Proficiencies not granted by advancement** | **${rows.prof.length}** |`,
  `| **Class core traits / species basics wrong** | **${rows.core.length}** |`,
  `| Pack items with no source entry, still granted | ${rows.noSource.filter(r => r.granted).length} |`,
  `| Pack items with no source entry, not granted (retired stand-ins, SRD, extra feats) | ${rows.noSource.filter(r => !r.granted).length} |`,
  `| **Broken mechanics (SRD formulas, missing effects)** | **${rows.mech.length}** |`, "");
const sec = (title, head, list, fmt) => { L.push(`## ${title} (${list.length})`, "", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...list.map(r => `| ${fmt(r).map(esc).join(" | ")} |`), ""); };
sec("1. Missing from the packs", ["Kind", "Entry", "Page"], rows.missing, r => [r.kind, r.label, r.page]);
sec("2. Granted at the wrong level, or not granted", ["Feature", "Book level", "Pack"], rows.level, r => [r.label, r.book, r.pack]);
sec("3. Text problems", ["Kind", "Feature", "Pack id", "Problems"], rows.text, r => [r.kind, r.label, `${r.pack}.${r.id}`, r.issues.join("<br>")]);
sec("4. Rules with no activity or uses", ["Kind", "Feature", "Pack id", "Activities now", "The book calls for"], rows.activity, r => [r.kind, r.label, `${r.pack}.${r.id}`, r.acts, r.needs.join("<br>")]);
sec("5. Proficiencies not granted by advancement", ["Kind", "Feature", "Pack id", "Not granted"], rows.prof, r => [r.kind, r.label, `${r.pack}.${r.id}`, r.lost.join("<br>")]);
sec("6. Class core traits and species basics", ["Class / species", "Problem", "Book"], rows.core, r => [r.cls, r.what, r.book]);
sec("7. Pack items with no source entry", ["Pack id", "Name", "Type", "Folder", "SRD", "Still granted"], rows.noSource, r => [`${r.pack}.${r.id}`, r.name, r.type, r.folder, r.srd ? "yes" : "", r.granted ? "**yes**" : "no (kept for existing characters)"]);
sec("8. Broken mechanics: SRD class formulas and missing effects", ["Feature", "Pack id", "Problem"], rows.mech, r => [r.name, `${r.pack}.${r.id}`, r.what]);
L.push(`## Needs review (${Object.keys(review.source ?? {}).length})`, "", "| Where | Note |", "|---|---|",
  ...Object.entries(review.source ?? {}).map(([k, v]) => `| ${esc(k)} (${esc(v.page)}) | ${esc(v.note)} |`), "");
fs.writeFileSync(OUT, L.join("\n"), "utf8");
fs.writeFileSync(OUT_JSON, JSON.stringify(rows, null, 1), "utf8");
console.log(Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])), "->", path.relative(ROOT, OUT));
