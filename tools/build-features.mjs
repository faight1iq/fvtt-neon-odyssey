#!/usr/bin/env node
// OVERWRITES the class-features, classes, origins and feats packs. Writes LevelDB in packs/ directly and replaces item text,
// so it would replace later edits in packs/_source. Refuses to run without --overwrite-packs. Run it only as its own story:
// npm run unpack:packs first, run it, then npm run unpack:packs again and commit the source.
if ( !process.argv.includes("--overwrite-packs") ) {
  console.error("Refusing to run: this tool overwrites the packs. See the header; pass --overwrite-packs to run it.");
  process.exit(1);
}
// Rebuild the Neon Odyssey class features, subclass features, species traits and origin feats from the books
// (dev/source-inventory/features.json, from tools/extract-features.py). Pass 1: text, SRD stand-ins, grant
// levels, proficiencies.
//
//   python tools/extract-features.py <Outrunners_Handbook.pdf> <Overdrive_Expansion.pdf>
//   node tools/build-features.mjs [--packs packs] [--dry-run]
//   node tools/features-audit.mjs
//
// Close Foundry first. Requires classic-level (npm install in the repository root).
//
//   * Text: every matched item's description becomes the book's text (run-in headings in bold, dice rollable).
//     The old descriptions, including dnd5e's GM-only "Foundry Note" blocks, are dropped. Item ids, activities,
//     effects and advancement are kept.
//   * SRD stand-ins: a class level that grants an SRD feature in place of the book's (Monk's Focus for Channeled
//     Essence) now grants a new item with the book's text. Where the book gives the same mechanic, the stand-in's
//     uses and activities are copied over (renamed to the book's names); otherwise the new item is text only and
//     its activities come in pass 2. The stand-in stays in the pack for existing characters, ungranted.
//   * Features granted at the wrong level move to the book's level; missing features are added.
//   * Proficiencies: each grant the books make (and the class Core Traits tables) is a Trait advancement. The
//     books' Computers and Technology skills are John's Computer Interface and Technology Toolkit tools; every
//     class keeps its free "Neon Odyssey Tool Proficiency" choice (house rule).
//   * SRD formulas: @classes.paladin.levels and the like point at the Neon Odyssey class.

import { ClassicLevel } from "classic-level";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const PACKS = arg("--packs", path.join(ROOT, "packs"));
const DRY = process.argv.includes("--dry-run");
const MOD = "fvtt-neon-odyssey";
const src = JSON.parse(fs.readFileSync(path.join(ROOT, "dev/source-inventory/features.json"), "utf8"));
const STATS = { systemId: "dnd5e", coreVersion: "13.351", systemVersion: "5.3.3", createdTime: null, modifiedTime: null,
  lastModifiedBy: null, compendiumSource: null, duplicateSource: null, exportSource: null };

// ------------------------------------------------------------------ helpers
const norm = s => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]/g, "");
const norm2 = s => norm(s).replace(/(.)\1+/g, "$1");                  // tolerates "Amplificatiion", "Champiion"
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const RUNIN = /^((?:[A-Z][\w’'-]*|a|an|and|of|or|the|to|in|on|from|with)(?:\s+(?:[A-Z][\w’'-]*|a|an|and|of|or|the|to|in|on|from|with)){0,6}\.)\s+(?=\S)/;
const dice = s => s.replace(/(^|[\s(])(\d*d\d+(?:\s*[+-]\s*\d+)?)(?=[\s,.;:)]|$)/g, (m, a, f) => `${a}[[/r ${f.replace(/\s+/g, "")}]]`);
function tableHtml(id) {
  const t = src.tables?.[id];
  if ( !t ) throw new Error(`features.json has no table ${id}`);
  const head = t.header?.some(h => h) ? `<thead><tr>${t.header.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead>` : "";
  const body = t.rows.map(r => `<tr>${r.map(c => `<td>${dice(esc(c))}</td>`).join("")}</tr>`).join("");
  return `<table>${t.title ? `<caption>${esc(t.title)}</caption>` : ""}${head}<tbody>${body}</tbody></table>`;
}
function html(text) {
  return String(text ?? "").split("\n").filter(p => p.trim()).map(p => {
    const tm = p.match(/^\{\{table:([^}]+)\}\}$/);
    if ( tm ) return tableHtml(tm[1]);
    const f = p.match(/^(Prerequisite|Creature Type|Size|Speed):\s*/);
    if ( f ) return `<p><strong>${f[1]}:</strong> ${dice(esc(p.slice(f[0].length)))}</p>`;
    const r = p.match(RUNIN);
    if ( r && r[1].split(/\s+/).length <= 7 && r[1].length < 60 ) return `<p><strong>${esc(r[1])}</strong> ${dice(esc(p.slice(r[0].length)))}</p>`;
    return `<p>${dice(esc(p))}</p>`;
  }).join("");
}
function stableId(name, taken) {
  const base = String(name).replace(/[’']/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join("");
  let id = (base + "0".repeat(16)).slice(0, 16);
  for ( let n = 1; taken.has(id); n++ ) id = (base + "0".repeat(16)).slice(0, 16 - String(n).length) + n;
  taken.add(id);
  return id;
}
const advId = (seed, taken) => stableId("ne" + seed, taken);

// ------------------------------------------------------------------ packs
async function readPack(name) {
  const db = new ClassicLevel(path.join(PACKS, name), { valueEncoding: "json" });
  const docs = {};
  for await (const [k, v] of db.iterator()) docs[k] = v;
  await db.close();
  return docs;
}
const PACK_NAMES = ["classes", "class-features", "origins", "feats"];
const packs = {};
for ( const p of PACK_NAMES ) packs[p] = await readPack(p);
const items = {};
const folders = {};
for ( const [p, docs] of Object.entries(packs) ) for ( const [k, v] of Object.entries(docs) ) {
  if ( k.startsWith("!items!") ) items[`Compendium.${MOD}.${p}.Item.${v._id}`] = Object.assign(v, { _pack: p });
  if ( k.startsWith("!folders!") ) folders[`${p}.${v._id}`] = v;
}
const uuidOf = it => `Compendium.${MOD}.${it._pack}.Item.${it._id}`;
const taken = new Set(Object.values(items).map(i => i._id));
const advTaken = new Set();
const folderPath = it => { const p = []; let f = it.folder; while ( f && folders[`${it._pack}.${f}`] ) { p.unshift(folders[`${it._pack}.${f}`].name); f = folders[`${it._pack}.${f}`].folder; } return p; };
// Advancement is stored as an array on some items and as an object keyed by id on others: keep each item's shape.
const advList = it => { const a = it.system.advancement ??= []; return Array.isArray(a) ? a : Object.values(a); };
function addAdv(it, adv) { const a = it.system.advancement ??= []; if ( Array.isArray(a) ) a.push(adv); else a[adv._id] = adv; }
function removeAdv(it, id) { const a = it.system.advancement; if ( Array.isArray(a) ) it.system.advancement = a.filter(x => x._id !== id); else delete a[id]; }
const byType = t => Object.values(items).filter(i => i.type === t);
const changed = new Set();                                  // uuids of documents to write
const created = [];
const log = { text: 0, created: [], standIns: [], moved: [], traits: [], formulas: [], core: [], review: [] };

function grantsAt(parent, level) {
  return advList(parent).filter(a => (a.type === "ItemGrant") && (a.level ?? 0) === level);
}
function findGranted(parent, name, level = null) {
  for ( const a of advList(parent) ) if ( a.type === "ItemGrant" && (level == null || (a.level ?? 0) === level) ) {
    for ( const g of a.configuration.items ) { const it = items[g.uuid]; if ( it && norm2(it.name) === norm2(name) ) return { it, adv: a, entry: g }; }
  }
  return null;
}
function grant(parent, level, uuid, title = "Features") {
  let a = grantsAt(parent, level)[0];
  if ( !a ) {
    a = { _id: advId(`${parent.name}${level}Grant`, advTaken), type: "ItemGrant", configuration: { items: [], optional: false, spell: null },
      value: {}, level, title };
    addAdv(parent, a);
  }
  if ( !a.configuration.items.some(g => g.uuid === uuid) ) a.configuration.items.push({ uuid, optional: false });
  changed.add(uuidOf(parent));
}
function ungrant(parent, uuid) {
  for ( const a of advList(parent) ) if ( a.type === "ItemGrant" ) a.configuration.items = a.configuration.items.filter(g => g.uuid !== uuid);
  changed.add(uuidOf(parent));
}
function setText(it, text) {
  it.system.description = { ...(it.system.description ?? {}), value: html(text), chat: "" };
  changed.add(uuidOf(it));
  log.text++;
}

// ------------------------------------------------------------------ curated data
// SRD stand-ins. copy: the book gives the same mechanic, so the stand-in's uses/activities carry over (renamed).
const STANDINS = {
  "Disciple|Channeled Essence": { standIn: "Monk's Focus", copy: true,
    rename: { "Flurry of Blows": "Ensouled Strikes", "Patient Defense (Focus Point)": "Measured Guard (Essence Point)", "Patient Defense": "Measured Guard", "Step of the Wind": "Flowing Step" } },
  "Disciple|Spiritual Cleansing": { standIn: "Compendium.dnd5e.classes24.Item.phbmnkSelfrestor", copy: false },
  "Enforcer|Invigorate": { standIn: "Lay on Hands", copy: true, rename: { "Remove Poison": "Remove Poisoned" } },
  "Enforcer|Cosmic Judgment": { standIn: "Paladin's Smite", copy: false },
  "Esper|Infinite Psyche": { standIn: "Arcane Apotheosis", copy: false },
  "Gridrunner|Hypergrid Override": { standIn: "Signature Spells", copy: false },
  "Icon|Improvise": { standIn: "Jack of All Trades", copy: false },
  "Juggernaut|Shattered Limits": { standIn: "Primal Champion", copy: false },
  "Oracle|Exalted Aspect": { standIn: "Greater Divine Intervention", copy: false },
  "Primalist|Untamed Wrath": { retire: "Elemental Fury", copy: true, rename: { "Primal Strike": "Elemental Chaos", "Potent Spellcasting": "Ferocious Mysticism" } },
  "Primalist|Speech of the Untamed": { standIn: "Druidic", copy: false },
  "Primalist|Primal Channel": { standIn: ["Wild Shape", "Wild Companion"], copy: false },
  "Scoundrel|Smuggler’s Slang": { standIn: "Thieves' Cant", copy: false },
  "Scoundrel|Fortune Favored": { standIn: "Stroke of Luck", copy: true, rename: { "Stroke of Luck": "Defy the Odds" } },
  "Tracer|Hunter’s Ferocity": { standIn: "Relentless Hunter", copy: false },
  "Tracer|Cloaking": { standIn: "Nature's Veil", copy: true, rename: { "Veil": "Cloaking" } },
  "Tracer|Inescapable Hunt": { standIn: "Foe Slayer", copy: false }
};
// Subclass features the pack has under another name (same item, book name and text).
const RENAMES = { "Metamorphic Champion": "Metamorphic Champiion" };
// Proficiencies that belong to one option of a choice (Destined Path: Sentinel; Archaic Pathways: Guardian; Invention
// Specialist: Armory, Hypertech) go on the option items in the options pass (pass 2).

// Trait advancements for proficiencies the books grant. owner: "class:X" | "subclass:X" | "race:X" | "feat:X".
// tools: Computers skill -> tool:computerinterface, Technology skill -> tool:technologytoolkit (house rule).
const CI = "tool:computerinterface", TT = "tool:technologytoolkit";
const CRAFTER = ["artistssupplies", "brewingsupplies", "chefsutensils", "chemistssupplies", "constructiontools", "electronicstools",
  "engineerstools", "jewelrytools", "mechanicstools", "polymermoldingtools", "surveyingtools", "textiletools"].map(k => `tool:${k}`);
const sk = (...k) => k.map(x => `skills:${x}`);
const T = (owner, level, title, cfg) => ({ owner, level, title, ...cfg });
const PROFS = [
  T("class:Gridrunner", 2, "Grid Spiker", { choices: [{ count: 1, pool: ["tool:bypasstools", "tool:electronicstools", "tool:forgerskit"] }], hint: "You gain proficiency with Bypass Tools, Electronics Tools, or Forger’s Kits. Your hyperpad also functions as a Spiking Deck and as the tool you chose." }),
  T("class:Gridrunner", 2, "Data Query", { grants: [CI], allowReplacements: true, hint: "You gain proficiency in the Computers skill (Computer Interface), or one other Gridrunner skill if you already have it.", replaceTitles: ["Scholar"] }),
  T("class:Gridrunner", 2, "Data Query: Expertise", { mode: "expertise", choices: [{ count: 1, pool: [...sk("arc", "his", "inv", "med", "nat", "rel"), CI, TT] }], hint: "Choose one of the following skills in which you have proficiency: Arcana, Computers, History, Investigation, Medicine, Nature, Religion, or Technology. You have Expertise in the chosen skill." }),
  T("subclass:Scrapper", 3, "Junker", { grants: ["tool:mechanicstools"], hint: "You gain a set of Mechanic’s Tools, and you are proficient with them." }),
  T("subclass:Gravgunner", 3, "Gravgunner’s Toolbox", { grants: ["tool:engineerstools"], allowReplacements: true, choicesOnReplace: CRAFTER, hint: "You gain proficiency with Engineer’s Tools. If you already have this proficiency, you gain proficiency with one other type of Crafter’s Tools of your choice." }),
  T("subclass:Riveter", 3, "Riveter’s Toolbox", { grants: ["tool:engineerstools"], allowReplacements: true, hint: "You gain proficiency with Engineer’s Tools. If you already have this proficiency, you gain proficiency with one other type of Crafter’s Tools of your choice." }),
  T("subclass:Boomdoctor", 3, "Boomdoctor’s Toolbox", { grants: ["tool:chemistssupplies"], allowReplacements: true, hint: "You gain proficiency with Chemist’s Supplies. If you already have this proficiency, you gain proficiency with one other type of Crafter’s Tools of your choice." }),
  T("subclass:Botnik", 3, "Botnik’s Toolbox", { grants: ["tool:electronicstools"], allowReplacements: true, hint: "You gain proficiency with Electronics Tools. If you already have this proficiency, you gain proficiency with one other type of Crafter’s Tools of your choice." }),
  T("subclass:Trooper", 3, "Squad Rapport", { choices: [{ count: 1, pool: sk("dec", "ins", "itm", "per") }], hint: "You gain proficiency in one of the following skills of your choice: Deception, Insight, Intimidation, or Persuasion." }),
  T("subclass:Powertech", 3, "Suit Specialist", { grants: ["armor:hvy", "tool:mechanicstools"], hint: "You gain training with Heavy armor. You gain a set of Mechanic’s Tools, and you have proficiency with them." }),
  T("subclass:Ghostframe", 3, "Machine Within", { choices: [{ count: 1, pool: [CI, TT] }], hint: "You gain proficiency in your choice of the Computers or Technology skill (Computer Interface or Technology Toolkit) if you don’t already have it." }),
  T("subclass:Headbanger", 3, "Shredder", { grants: ["armor:med", "armor:shl"], choices: [{ count: 1, pool: sk("ath", "itm") }], hint: "You gain training with Medium armor and Shields, and you gain proficiency in the Athletics or Intimidation skill." }),
  T("subclass:Voidcaller", 3, "Unfathomable Whispers", { grants: sk("arc", "rel"), hint: "You gain proficiency in the Arcana and Religion skills. If you already have proficiency, you gain Expertise instead." }),
  ...[["Amanite", "Mycelium Senses", ["prc", "ste", "sur"]], ["Anitron", "Battle", ["ath", "itm"]], ["Anitron", "Diplomacy", ["dec", "ins", "per"]],
    ["Clawderan", "Limber Musculature", ["acr", "ath"]], ["Glowblin", "Passionate Presence", ["dec", "prf", "per"]],
    ["Gorgonite", "Keen Senses", ["ins", "prc", "sur"]], ["Laika", "Keen Senses", ["ins", "prc", "sur"]], ["Murexian", "Chromatic", ["dec", "per"]],
    ["Murexian", "Electrosensory", ["ins", "prc"]], ["Murexian", "Traversal", ["ath", "ste"]], ["Raizo", "Fury of the Tempest", ["ath", "itm", "sur"]],
    ["Saurian", "Ancestral Memory", ["arc", "his", "rel"]], ["Jenovan", "Bioengineered", ["acr", "ath", "ste"]],
    ["Navili", "Inventory Management", ["ins", "inv", "prc"]], ["Oculok", "Cyclopean Focus", ["ins", "inv", "prc"]],
    ["Zeticulan", "Big Brained", ["ins", "inv", "per"]], ["Zorbrak", "Prey Stalker", ["prc", "ste", "sur"]]]
    .map(([r, t, s]) => T(`race:${r}`, 0, t, { choices: [{ count: 1, pool: sk(...s) }] })),
  T("race:Anitron", 0, "Technical", { choices: [{ count: 1, pool: [CI, sk("med")[0], TT] }, { count: 1, pool: ["tool:*"] }], hint: "You have proficiency in the Computers, Medicine, or Technology skill, and with one tool of your choice." }),
  T("race:Greeble", 0, "Cosmic Compass", { grants: ["tool:navigationtools", "skills:sur"], hint: "You have proficiency with Navigation Tools and in the Survival skill." }),
  T("race:Isotron", 0, "Native Interfacing", { grants: [CI], hint: "You have proficiency in the Computers skill (Computer Interface)." }),
  T("race:Marsoom", 0, "Danger Sense", { grants: ["skills:prc"], hint: "You have proficiency in the Perception skill." }),
  T("race:Poggle", 0, "Go-To Game", { grants: ["tool:gameset"], hint: "You have proficiency with one Game Set of your choice." }),
  T("race:Poggle", 0, "Lucky Knack", { choices: [{ count: 1, pool: ["skills:*"] }], hint: "You have proficiency in one skill of your choice." }),
  T("feat:Cosmic Origin", 0, "Cosmic Origin", { choices: [{ count: 1, pool: sk("arc", "his", "rel") }], hint: "You have proficiency in the Arcana, History, or Religion skill." }),
  T("feat:Technologic Origin", 0, "Technologic Origin", { choices: [{ count: 1, pool: [CI, TT] }], hint: "You gain proficiency in the Computers or Technology skill (Computer Interface or Technology Toolkit)." })
];
// Core Traits tables (OHB, each class's first page). Each entry replaces the class's level-1 Trait advancement with
// that title (primary class only); "Neon Odyssey Tool Proficiency" (the free tool) is never touched.
const LIGHT_MARTIAL = ["quickblade", "saber"].map(k => `weapon:mar:${k}`);
const FINESSE_LIGHT_MARTIAL = ["duelingblade", "filamentwhip", "quickblade", "saber", "lightmachinegun", "repeatinglaser", "scatterblast", "shotgun"].map(k => `weapon:mar:${k}`);
const CORE = {
  Disciple: { "Tool Proficiencies": { choices: [{ count: 1, pool: [...CRAFTER, "tool:musiciansinstrument"] }] },
    "Weapon Proficiencies": { grants: ["weapon:sim", ...LIGHT_MARTIAL] } },
  Enforcer: { "Skill Proficiencies": { choices: [{ count: 2, pool: [...sk("ath", "ins", "itm", "med", "per", "rel"), TT] }] } },
  Gridrunner: { "Tool Proficiencies": { grants: ["tool:spikingdeck"] },
    "Skill Proficiencies": { choices: [{ count: 2, pool: [...sk("arc", "his", "ins", "inv", "med", "nat", "rel"), CI, TT] }] } },
  Icon: { "Tool Proficiencies": { choices: [{ count: 1, pool: ["tool:artistssupplies", "tool:musiciansinstrument"] }] } },
  Machinist: { "Tool Proficiencies": { grants: ["tool:bypasstools", "tool:mechanicstools"], choices: [{ count: 1, pool: CRAFTER }] } },
  Primalist: { "Tool Proficiencies": { grants: ["tool:pharmakit"] } },
  Scoundrel: { "Tool Proficiencies": { choices: [{ count: 1, pool: ["tool:bypasstools", "tool:spikingdeck"] }] },
    "Weapon Proficiencies": { grants: ["weapon:sim", ...FINESSE_LIGHT_MARTIAL] } }
};
// Class skill lists in the books that name Computers or Technology: the matching tools join the pool.
const SKILL_LISTS = src.classes.filter(c => /Computers|Technology/.test(c.coreTraits["Skill Proficiencies"] ?? "")).map(c => c.name);
const SRD_CLASS = { barbarian: "juggernaut", bard: "icon", cleric: "oracle", druid: "primalist", fighter: "soldier", monk: "disciple",
  paladin: "enforcer", ranger: "tracer", rogue: "scoundrel", sorcerer: "esper", warlock: "cryptist", wizard: "gridrunner" };

// ------------------------------------------------------------------ 1. classes: text, stand-ins, levels
const classItems = Object.fromEntries(byType("class").map(c => [norm(c.name), c]));
const classFolder = (cls, sub = null) => {
  const sample = Object.values(items).find(i => i._pack === "class-features" && folderPath(i)[0] === cls
    && (sub ? folderPath(i)[2] === sub : folderPath(i)[1] === "Class Features"));
  return sample?.folder ?? null;
};
function newFeature(name, text, folder, requirements, from = null) {
  const id = stableId(name, taken);
  const doc = {
    _id: id, name, type: "feat", folder, img: from?.img ?? "icons/svg/item-bag.svg", sort: 0, effects: [], flags: { [MOD]: { source: "book" } },
    ownership: { default: 0 }, _stats: STATS, _pack: "class-features",
    system: { description: { value: html(text), chat: "" }, identifier: name.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-"),
      source: { custom: "Neon Odyssey (Avantris)", book: "", page: "", license: "", rules: "2024", revision: 1 },
      type: { value: "class", subtype: "" }, requirements, properties: [], prerequisites: { level: null, repeatable: false },
      uses: { spent: 0, max: "", recovery: [] }, activities: {}, advancement: [], crewed: false, enchant: {} }
  };
  if ( from ) {
    doc.system.uses = structuredClone(from.system.uses ?? doc.system.uses);
    doc.system.activities = structuredClone(from.system.activities ?? {});
  }
  items[uuidOf(doc)] = doc; changed.add(uuidOf(doc)); created.push(doc);
  log.created.push(`${requirements}: ${name}`);
  return doc;
}
for ( const c of src.classes ) {
  const ci = classItems[norm(c.name)];
  if ( !ci ) continue;
  for ( const f of c.features ) {
    if ( /^(.* Subclass|Ability Score Improvement|Epic Boon)$/.test(f.name) ) {
      const g = findGranted(ci, f.name); if ( g ) setText(g.it, f.text);
      continue;
    }
    let hit = findGranted(ci, f.name, f.level) ?? findGranted(ci, f.name);
    if ( hit && (hit.adv.level ?? 0) !== f.level ) {            // granted at the wrong level: move it
      ungrant(ci, hit.entry.uuid); grant(ci, f.level, hit.entry.uuid, "Class Features");
      log.moved.push(`${c.name} ${f.name}: level ${hit.adv.level} -> ${f.level}`);
    }
    if ( hit ) {
      setText(hit.it, f.text);
      // an SRD feature still granted beside the book feature that replaces it: retire it, keep its activities
      const sd = STANDINS[`${c.name}|${f.name}`];
      for ( const n of [].concat(sd?.retire ?? []) ) {
        const old = findGranted(ci, n);
        if ( !old ) continue;
        if ( sd.copy && !Object.keys(hit.it.system.activities ?? {}).length ) {
          hit.it.system.activities = structuredClone(old.it.system.activities ?? {});
          for ( const a of Object.values(hit.it.system.activities) ) {
            const r = Object.entries(sd.rename ?? {}).find(([o]) => (a.name || old.it.name) === o);
            if ( r ) a.name = r[1];
          }
          changed.add(hit.entry.uuid);
        }
        ungrant(ci, old.entry.uuid);
        log.standIns.push(`${c.name} ${f.level}: ${old.it.name} -> ${f.name}${sd.copy ? " (activities copied)" : ""}`);
      }
      continue;
    }
    const sd = STANDINS[`${c.name}|${f.name}`];
    const standIns = [].concat(sd?.standIn ?? []).map(n => n.startsWith("Compendium.") ? { uuid: n }
      : (findGranted(ci, n) ? { uuid: findGranted(ci, n).entry.uuid, it: findGranted(ci, n).it } : null)).filter(Boolean);
    const from = sd?.copy ? standIns[0]?.it : null;
    const doc = newFeature(f.name, f.text, classFolder(c.name), `${c.name} ${f.level}`, from);
    if ( from && sd.rename ) for ( const a of Object.values(doc.system.activities) ) {
      const r = Object.entries(sd.rename).find(([o]) => (a.name || from.name) === o);
      if ( r ) a.name = r[1];
    }
    for ( const s of standIns ) { ungrant(ci, s.uuid); log.standIns.push(`${c.name} ${f.level}: ${s.it?.name ?? s.uuid} -> ${f.name}${from ? " (activities copied)" : ""}`); }
    grant(ci, f.level, uuidOf(doc), "Class Features");
  }
}

// ------------------------------------------------------------------ 2. subclasses
const subItems = byType("subclass");
for ( const s of src.subclasses ) {
  const si = subItems.find(x => norm2(x.name) === norm2(s.name));
  if ( !si ) { log.review.push(`subclass ${s.class} / ${s.name} not in the pack`); continue; }
  if ( s.intro ) setText(si, s.intro);
  for ( const f of s.features ) {
    const altName = Object.entries(RENAMES).find(([, b]) => b === f.name)?.[0];
    let hit = findGranted(si, f.name, f.level) ?? findGranted(si, f.name) ?? (altName && findGranted(si, altName));
    if ( hit && (hit.adv.level ?? 0) !== f.level ) {
      ungrant(si, hit.entry.uuid); grant(si, f.level, hit.entry.uuid);
      log.moved.push(`${s.name} ${f.name}: level ${hit.adv.level} -> ${f.level}`);
    }
    if ( hit ) {
      if ( altName ) { hit.it.name = altName; }
      setText(hit.it, f.text); continue;
    }
    const doc = newFeature(f.name, f.text, classFolder(s.class, s.name), `${s.name} ${f.level}`);
    grant(si, f.level, uuidOf(doc));
  }
}

// ------------------------------------------------------------------ 3. species and origin feats
const races = byType("race");
const RACE_ALIAS = { "Stardust Human": "Human" };
for ( const sp of src.species ) {
  const ri = races.find(r => norm2(r.name) === norm2(RACE_ALIAS[sp.name] ?? sp.name));
  if ( !ri ) { log.review.push(`species ${sp.name} not in the pack`); continue; }
  if ( ri.name !== sp.name ) { log.renamed = [...(log.renamed ?? []), `${ri.name} → ${sp.name}`]; ri.name = sp.name; }   // the book's name
  const fields = Object.entries(sp.fields).map(([k, v]) => `${k}: ${v}`).join("\n");
  setText(ri, [sp.intro, fields].filter(Boolean).join("\n"));
  const speed = +(sp.fields.Speed ?? "").match(/\d+/)?.[0];
  if ( speed && ri.system.movement && ri.system.movement.walk !== speed ) { ri.system.movement.walk = speed; log.core.push(`${sp.name}: Speed ${speed}`); }
  for ( const t of sp.traits ) {
    const text = [t.text, ...(t.options ?? []).map(o => o.text)].join("\n");
    const hit = findGranted(ri, t.name);
    if ( hit ) {
      setText(hit.it, text);
      for ( const o of t.options ?? [] ) { const oh = findGranted(ri, o.name); if ( oh ) setText(oh.it, o.text); }
      continue;
    }
    const sample = Object.values(findGranted(ri, sp.traits[0].name)?.it ? { a: findGranted(ri, sp.traits[0].name).it } : {})[0];
    const doc = newFeature(t.name, text, sample?.folder ?? null, sp.name);
    doc._pack = "origins"; delete items[`Compendium.${MOD}.class-features.Item.${doc._id}`]; items[uuidOf(doc)] = doc;
    changed.delete(`Compendium.${MOD}.class-features.Item.${doc._id}`); changed.add(uuidOf(doc));
    doc.system.type = { value: "race", subtype: "" };
    grant(ri, 0, uuidOf(doc), `${sp.name} Traits`);
  }
}
for ( const f of src.feats ) {
  const it = Object.values(items).find(i => i.type === "feat" && ["feats", "origins"].includes(i._pack) && norm(i.name) === norm(f.name));
  if ( !it ) { log.review.push(`origin feat ${f.name} not in the pack`); continue; }
  setText(it, [`Origin Feat (Prerequisite: ${f.prerequisite})`, f.text].join("\n"));
}

// ------------------------------------------------------------------ 4. proficiencies and core traits
const owner = spec => {
  const [kind, name] = spec.split(":");
  return kind === "class" ? classItems[norm(name)] : kind === "subclass" ? subItems.find(s => norm(s.name) === norm(name))
    : kind === "race" ? races.find(r => norm(r.name) === norm(name))
    : Object.values(items).find(i => i.type === "feat" && ["feats", "origins"].includes(i._pack) && norm(i.name) === norm(name));
};
for ( const p of PROFS ) {
  const o = owner(p.owner);
  if ( !o ) { log.review.push(`proficiency owner ${p.owner} not found`); continue; }
  for ( const a of advList(o) ) {
    if ( a.type === "Trait" && (a.level ?? 0) === p.level && (a.title === p.title || (p.replaceTitles ?? []).includes(a.title)) ) removeAdv(o, a._id);
  }
  addAdv(o, { _id: advId(`${o.name}${p.title}`, advTaken), type: "Trait", level: p.level, title: p.title, hint: p.hint ?? "",
    configuration: { mode: p.mode ?? "default", allowReplacements: !!p.allowReplacements, grants: p.grants ?? [], choices: p.choices ?? [] },
    value: { chosen: [] } });
  changed.add(uuidOf(o));
  log.traits.push(`${o.name} ${p.level ? `level ${p.level}` : ""}: ${p.title}`.replace(/\s+/g, " "));
}
for ( const [cls, edits] of Object.entries(CORE) ) {
  const ci = classItems[norm(cls)];
  for ( const [title, cfg] of Object.entries(edits) ) {
    let a = advList(ci).find(x => x.type === "Trait" && x.title === title && (x.level ?? 0) === 1 && x.classRestriction !== "secondary");
    if ( !a ) {
      a = { _id: advId(`${cls}${title}`, advTaken), type: "Trait", level: 1, title, hint: "", classRestriction: "primary",
        configuration: { mode: "default", allowReplacements: false, grants: [], choices: [] }, value: { chosen: [] } };
      addAdv(ci, a);
    }
    a.configuration.grants = cfg.grants ?? []; a.configuration.choices = cfg.choices ?? [];
    changed.add(uuidOf(ci)); log.core.push(`${cls}: ${title}`);
  }
}
for ( const cls of SKILL_LISTS ) {                       // Computers / Technology in the class skill list
  const ci = classItems[norm(cls)];
  const list = src.classes.find(c => c.name === cls).coreTraits["Skill Proficiencies"];
  for ( const a of advList(ci).filter(x => x.type === "Trait" && x.title === "Skill Proficiencies") ) for ( const ch of a.configuration.choices ) {
    if ( /Computers/.test(list) && !ch.pool.includes(CI) ) ch.pool.push(CI);
    if ( /Technology/.test(list) && !ch.pool.includes(TT) ) ch.pool.push(TT);
    changed.add(uuidOf(ci));
  }
}

// ------------------------------------------------------------------ 5. SRD class formulas
for ( const it of Object.values(items) ) {
  if ( it._pack !== "class-features" && it._pack !== "classes" ) continue;
  const cls = folderPath(it)[0]?.toLowerCase();
  const s = JSON.stringify(it.system);
  const t = s.replace(/@(classes|subclasses|scale)\.(barbarian|bard|cleric|druid|fighter|monk|paladin|ranger|rogue|sorcerer|warlock|wizard)\b/g,
    (m, k, srd) => `@${k}.${SRD_CLASS[srd]}`);
  if ( t !== s ) { it.system = JSON.parse(t); changed.add(uuidOf(it)); log.formulas.push(`${it.name} (${cls})`); }
}

// Formulas that point at an SRD scale or item with no Neon Odyssey counterpart.
// Oracle Cosmic Pulse: "Roll 1d8 … an additional d8 at Oracle levels 7 (2d8), 13 (3d8), and 18 (4d8)" (OHB 89).
{
  const oracle = classItems.oracle;
  if ( oracle && !advList(oracle).some(a => a.type === "ScaleValue" && a.configuration?.identifier === "cosmic-pulse") ) {
    addAdv(oracle, { _id: advId("OracleCosmicPulse", advTaken), type: "ScaleValue", title: "Cosmic Pulse Dice", hint: "", level: 1,
      configuration: { identifier: "cosmic-pulse", type: "number", distance: { units: "" },
        scale: { 2: { value: 1 }, 7: { value: 2 }, 13: { value: 3 }, 18: { value: 4 } } }, value: {} });
    changed.add(uuidOf(oracle)); log.formulas.push("Oracle: Cosmic Pulse Dice scale added");
  }
  const surge = Object.values(items).find(i => i._pack === "class-features" && i.name === "Surge" && folderPath(i)[0] === "Juggernaut");
  for ( const it of Object.values(items) ) {
    if ( it._pack !== "class-features" ) continue;
    const s = JSON.stringify(it.system);
    let t = s.replaceAll("@scale.channel-divinity-cleric.spark", "@scale.oracle.cosmic-pulse");
    if ( surge ) t = t.replaceAll("@scale.juggernaut.rage\"", "@scale.juggernaut.rages\"").replaceAll("Compendium.dnd5e.classes24.Item.phbbrbRage000000", uuidOf(surge));
    if ( t !== s ) { it.system = JSON.parse(t); changed.add(uuidOf(it)); log.formulas.push(`${it.name}: SRD scale/target replaced`); }
  }
}

// ------------------------------------------------------------------ 6. options (pass 2)
// Class options (Esoteric Secrets, Psi Shaping, Hypertech Schematics, Primal Forms and Aspects), the options inside
// class features (Destined Path: Seer or Sentinel, …) and species options become items, offered by ItemChoice
// advancements in place of the SRD pools (Eldritch Invocations, Metamagic, Divine Order, …).
log.options = [];
const newFolders = [];
function ensureFolder(pack, parent, name) {
  const hit = Object.values(folders).find(f => f._pack === pack && f.name === name && (f.folder ?? null) === (parent ?? null));
  if ( hit ) return hit._id;
  const f = { _id: stableId(`fo${name}`, taken), name, type: "Item", folder: parent ?? null, sorting: "a", sort: 0, color: "",
    flags: {}, description: "", _stats: { systemId: "dnd5e", coreVersion: "13.351", systemVersion: "5.3.3" }, _pack: pack };
  folders[`${pack}.${f._id}`] = f; newFolders.push(f);
  return f._id;
}
for ( const [k, f] of Object.entries(folders) ) f._pack ??= k.split(".")[0];
const folderOf = (pack, ...names) => {
  let id = null;
  for ( const n of names ) id = ensureFolder(pack, id, n);
  return id;
};
// An option item: reused when an item of that name is already in the folder (so a rebuild doesn't duplicate it).
function optionItem({ name, text, htmlText, pack, folder, subtype = "", requirements = "", prereq = null, repeatable = false, img = null }) {
  let doc = Object.values(items).find(i => i._pack === pack && i.folder === folder && norm2(i.name) === norm2(name));
  if ( !doc ) {
    doc = { _id: stableId(name, taken), name, type: "feat", folder, img: img ?? "icons/svg/item-bag.svg", sort: 0, effects: [],
      flags: { [MOD]: { source: "book" } }, ownership: { default: 0 }, _stats: STATS, _pack: pack,
      system: { description: { value: "", chat: "" }, identifier: name.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-"),
        source: { custom: "Neon Odyssey (Avantris)", book: "", page: "", license: "", rules: "2024", revision: 1 },
        type: { value: pack === "origins" ? "race" : "class", subtype }, requirements, properties: [],
        prerequisites: { level: null, repeatable: false }, uses: { spent: 0, max: "", recovery: [] }, activities: {},
        advancement: [], crewed: false, enchant: {} } };
    items[uuidOf(doc)] = doc; created.push(doc);
    log.options.push(`${requirements || folderPath(doc).join(" / ")}: ${name}`);
  }
  doc.system.description = { ...(doc.system.description ?? {}), value: htmlText ?? html(text), chat: "" };
  doc.system.type = { value: doc.system.type?.value ?? (pack === "origins" ? "race" : "class"), subtype };
  doc.system.requirements = requirements;
  doc.system.prerequisites = { ...(doc.system.prerequisites ?? {}), level: prereq, repeatable };
  changed.add(uuidOf(doc));
  return doc;
}
function optionTrait(doc, title, cfg, hint = "") {
  for ( const a of advList(doc) ) if ( a.type === "Trait" && a.title === title ) removeAdv(doc, a._id);
  addAdv(doc, { _id: advId(`${doc.name}${title}`, advTaken), type: "Trait", level: 0, title, hint,
    configuration: { mode: cfg.mode ?? "default", allowReplacements: false, grants: cfg.grants ?? [], choices: cfg.choices ?? [] }, value: { chosen: [] } });
}
// An ItemChoice on a class or species. counts: {level: n}; replaceFrom: first level at which one choice may be swapped.
function setChoice(parent, { title, replaceTitles = [], counts, replaceFrom = null, pool, subtype = "", restrictionType = "class" }) {
  const old = advList(parent).filter(a => a.type === "ItemChoice" && [title, ...replaceTitles].includes(a.title));
  const keep = old[0];
  for ( const a of old.slice(1) ) removeAdv(parent, a._id);
  const choices = {};
  const top = Math.max(...Object.keys(counts).map(Number), replaceFrom ? 20 : 0);
  for ( let l = Math.min(...Object.keys(counts).map(Number)); l <= top; l++ ) {
    const count = counts[l] ?? null, replacement = replaceFrom != null && l >= replaceFrom;
    if ( count || replacement ) choices[l] = { count, replacement };
  }
  const cfg = { choices, allowDrops: true, type: "feat", pool: pool.map(uuid => ({ uuid })), spell: null,
    restriction: { type: restrictionType, subtype, list: [] } };
  if ( keep ) { keep.title = title; keep.configuration = { ...keep.configuration, ...cfg }; }
  else addAdv(parent, { _id: advId(`${parent.name}${title}Choice`, advTaken), type: "ItemChoice", title, hint: "", icon: "",
    configuration: cfg, value: { added: {}, replaced: {} } });
  changed.add(uuidOf(parent));
}
// Option paragraphs of a feature: from the "<Name>." paragraph up to the next option's paragraph.
function optionParas(text, names) {
  const ps = text.split("\n");
  return Object.fromEntries(names.map((n, i) => {
    const start = ps.findIndex(p => p.startsWith(`${n}. `));
    if ( start < 0 ) throw new Error(`option ${n} not found in feature text`);
    let end = ps.findIndex((p, j) => j > start && names.some(m => p.startsWith(`${m}. `)));
    if ( end < 0 ) end = ps.length;
    return [n, ps.slice(start, end).join("\n")];
  }));
}
const progression = (c, col) => {
  const pr = c.progression; const i = pr?.header.indexOf(col);
  if ( !pr || i < 0 ) throw new Error(`${c.name}: no ${col} column`);
  const out = {}; let prev = 0;
  pr.rows.forEach((r, n) => { const v = parseInt(r[i]) || 0; if ( v > prev ) out[n + 1] = v - prev; prev = Math.max(prev, v); });
  return out;
};
const statBlockHtml = b => {
  const rows = b.stats.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${dice(esc(v))}</td></tr>`).join("");
  const secs = Object.entries(b.sections).map(([h, ps]) => `<h4>${esc(h)}</h4>${html(ps.join("\n"))}`).join("");
  return `<p><em>${esc(b.type)}</em></p><table><tbody>${rows}</tbody></table>${secs}`;
};
const srcClass = n => src.classes.find(c => c.name === n);

// 6a. class option lists
const CLASS_OPTIONS = [
  { cls: "Cryptist", group: "Esoteric Secrets", subtype: "eldritchInvocation", choice: { replaceTitles: ["Eldritch Invocations"], column: "Esoteric Secrets", replaceFrom: 1 } },
  { cls: "Esper", group: "Psi Shaping", subtype: "metamagic", choice: { replaceTitles: ["Metamagic"], counts: { 2: 2, 10: 2, 17: 2 }, replaceFrom: 3 } },
  { cls: "Machinist", group: "Hypertech Schematics", subtype: "artificerInfusion", choice: { column: "Schematics Known", replaceFrom: 3 } },
  { cls: "Primalist", group: "Primal Forms", subtype: "", grantLevel: 2 },
  { cls: "Primalist", group: "Primal Aspects", subtype: "" }                     // Q17 A: in the compendium, not on the sheet
];
for ( const co of CLASS_OPTIONS ) {
  const c = srcClass(co.cls), ci = classItems[norm(co.cls)];
  const folder = folderOf("class-features", co.cls, co.group);
  const docs = (c.options[co.group] ?? []).map(o => optionItem({
    name: o.name, pack: "class-features", folder, subtype: co.subtype,
    text: o.text, htmlText: o.statBlock ? html(o.text) + statBlockHtml(o.statBlock) : undefined,
    requirements: o.prerequisite?.text ?? co.cls, prereq: o.prerequisite?.level ?? null, repeatable: !!o.repeatable }));
  if ( co.choice ) setChoice(ci, { title: co.group, replaceTitles: co.choice.replaceTitles ?? [], subtype: co.subtype,
    counts: co.choice.counts ?? progression(c, co.choice.column), replaceFrom: co.choice.replaceFrom, pool: docs.map(uuidOf) });
  if ( co.grantLevel ) for ( const d of docs ) grant(ci, co.grantLevel, uuidOf(d), "Class Features");
}

// 6b. options inside class features
const FEATURE_OPTIONS = [
  { cls: "Machinist", feature: "Invention Specialist", level: 1, options: ["Armory", "Hypertech", "Robotics"],
    traits: { Armory: [["Armory", { grants: ["weapon:mar", "armor:hvy"] }]],
      Hypertech: [["Hypertech: Expertise", { mode: "expertise", choices: [{ count: 1, pool: ["skills:arc", "skills:inv", CI, TT] }] },
        "Choose one of the following skills in which you have proficiency: Arcana, Computers, Investigation, or Technology."]] } },
  { cls: "Oracle", feature: "Destined Path", level: 1, replace: "Divine Order Choice", options: ["Seer", "Sentinel"],
    traits: { Sentinel: [["Sentinel", { grants: ["weapon:mar", "armor:hvy"] }]] } },
  { cls: "Oracle", feature: "Ominous Horizon", level: 7, replace: "Blessed Strikes Choice", options: ["Ascendant Edge", "Mystic Flare"] },
  { cls: "Primalist", feature: "Archaic Pathways", level: 1, replace: "Primal Order", options: ["Guardian", "Naturalist"],
    traits: { Guardian: [["Guardian", { grants: ["weapon:mar", "armor:med"] }]] } },
  { cls: "Primalist", feature: "Untamed Wrath", level: 7, replace: "Elemental Fury", options: ["Elemental Chaos", "Ferocious Mysticism"], moveActivities: true },
  { cls: "Enforcer", feature: "Fighting Style", level: 2, addTo: "Fighting Style", drop: ["phbfstBlessedWar"], options: ["Cosmic Adjudicator"] },
  { cls: "Tracer", feature: "Fighting Style", level: 2, addTo: "Fighting Style", drop: ["phbfstDruidicWar"], options: ["Primal Hunter", "Urban Hunter"],
    traits: { "Urban Hunter": [["Urban Hunter", { choices: [{ count: 2, pool: ["skills:acr", "skills:dec", "skills:itm", "skills:per"] }] }]] } }
];
for ( const fo of FEATURE_OPTIONS ) {
  const c = srcClass(fo.cls), ci = classItems[norm(fo.cls)];
  const f = c.features.find(x => x.name === fo.feature);
  const paras = optionParas(f.text, fo.options);
  const folder = classFolder(fo.cls);
  const docs = fo.options.map(n => {
    const d = optionItem({ name: n, text: paras[n], pack: "class-features", folder, requirements: `${fo.cls} ${fo.level}, ${fo.feature}` });
    for ( const [title, cfg, hint] of fo.traits?.[n] ?? [] ) optionTrait(d, title, cfg, hint);
    return d;
  });
  if ( fo.moveActivities ) {                       // pass 1 copied the SRD option buttons onto the feature: move each to its option
    const host = findGranted(ci, fo.feature)?.it;
    for ( const [id, a] of Object.entries(host?.system.activities ?? {}) ) {
      const d = docs.find(x => x.name === a.name);
      if ( d && !Object.keys(d.system.activities).length ) { d.system.activities[id] = a; delete host.system.activities[id]; changed.add(uuidOf(host)); }
    }
  }
  if ( fo.addTo ) {
    const a = advList(ci).find(x => x.type === "ItemChoice" && x.title === fo.addTo);
    a.configuration.pool = a.configuration.pool.filter(p => !fo.drop.some(d => (p.uuid ?? p).endsWith(d)));
    for ( const d of docs ) if ( !a.configuration.pool.some(p => (p.uuid ?? p) === uuidOf(d)) ) a.configuration.pool.push({ uuid: uuidOf(d) });
    a.configuration.restriction = { ...(a.configuration.restriction ?? {}), type: "", subtype: "" };
    changed.add(uuidOf(ci));
  } else {
    setChoice(ci, { title: fo.feature, replaceTitles: fo.replace ? [fo.replace] : [], counts: { [fo.level]: 1 }, pool: docs.map(uuidOf) });
  }
}

// 6c. species options
const raceItems = Object.fromEntries(byType("race").map(r => [norm(r.name), r]));
const LINEAGE_TABLES = { Laika: "OHB134-1", Saurian: "OHB141-1" };
const LINEAGE_TRAITS = { Deepfin: [["Deepfin", { grants: ["dr:cold"] }]], Quickclaw: [["Quickclaw", { grants: ["skills:ste"] }]] };
for ( const sp of src.species ) {
  const ri = raceItems[norm(sp.name)] ?? raceItems[norm(RACE_ALIAS[sp.name] ?? "")];
  if ( !ri ) continue;
  const folder = ri.folder;
  for ( const t of sp.traits ) {
    if ( LINEAGE_TABLES[sp.name] && /Lineage$/.test(t.name) ) {
      const tb = src.tables[LINEAGE_TABLES[sp.name]];
      const docs = tb.rows.map(r => {
        const text = tb.header.slice(1).map((h, i) => `${h === "Pack Minded" ? "Pack Minded (Character Level 3+)" : h}. ${r[i + 1]}`).join("\n");
        const d = optionItem({ name: `${r[0]} Lineage`, text, pack: "origins", folder, requirements: `${sp.name}, ${t.name}` });
        for ( const [title, cfg] of LINEAGE_TRAITS[r[0]] ?? [] ) optionTrait(d, title, cfg);
        return d;
      });
      setChoice(ri, { title: t.name, counts: { 0: 1 }, pool: docs.map(uuidOf), restrictionType: "race" });
      continue;
    }
    if ( t.options && t.choice === "rest" ) {
      // picked again after each rest or use: the host trait's text holds every option; separate option items would
      // sit on the sheet as if all applied at once (Glowblin had Green, Orange and Yellow granted, without the other two)
      for ( const o of t.options ) {
        const g = Object.values(grantsAt ? advList(ri) : []).filter(a => a.type === "ItemGrant")
          .flatMap(a => a.configuration.items).find(e => norm2(items[e.uuid]?.name) === norm2(o.name));
        if ( g ) { ungrant(ri, g.uuid); log.options.push(`${sp.name}: ${o.name} no longer granted (chosen after each rest; text in ${t.name})`); }
      }
      continue;
    }
    if ( !t.options || !["species", "level3"].includes(t.choice) ) continue;
    const docs = t.options.map(o => optionItem({ name: o.name, text: o.text, pack: "origins", folder, requirements: `${sp.name}, ${t.name}` }));
    setChoice(ri, { title: t.name, counts: { [t.choice === "level3" ? 3 : 0]: 1 }, pool: docs.map(uuidOf), restrictionType: "race" });
  }
}
// Jenovan Final Form, Genetic Perfection: "You gain Expertise in one of your skill proficiencies" (character level 3).
{
  const j = raceItems.jenovan;
  for ( const a of advList(j) ) if ( a.type === "Trait" && a.title === "Final Form: Genetic Perfection" ) removeAdv(j, a._id);
  addAdv(j, { _id: advId("JenovanGeneticPerfection", advTaken), type: "Trait", level: 3, title: "Final Form: Genetic Perfection",
    hint: "You gain Expertise in one of your skill proficiencies.",
    configuration: { mode: "expertise", allowReplacements: false, grants: [], choices: [{ count: 1, pool: ["skills:*"] }] }, value: { chosen: [] } });
  changed.add(uuidOf(j));
}

// ------------------------------------------------------------------ write
const out = [...changed].map(u => items[u]).filter(Boolean);
const summary = { textRebuilt: log.text, created: log.created.length, standIns: log.standIns, moved: log.moved, traitAdvancements: log.traits.length,
  coreTraits: log.core, formulas: log.formulas, options: log.options.length, folders: newFolders.map(f => f.name), review: log.review, written: out.length };
if ( DRY ) {
  fs.mkdirSync(path.join(ROOT, "dev/build"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "dev/build/features.preview.json"), JSON.stringify(out.map(d => ({ ...d })), null, 1));
} else {
  for ( const p of PACK_NAMES ) {
    const docs = out.filter(d => d._pack === p);
    if ( !docs.length && !newFolders.some(f => f._pack === p) ) continue;
    const db = new ClassicLevel(path.join(PACKS, p), { valueEncoding: "json" });
    const batch = db.batch();
    for ( const d of docs ) { const { _pack, ...doc } = d; batch.put(`!items!${doc._id}`, doc); }
    for ( const f of newFolders.filter(x => x._pack === p) ) { const { _pack, ...doc } = f; batch.put(`!folders!${doc._id}`, doc); }
    await batch.write(); await db.compactRange("\x00", "\xff"); await db.close();
  }
}
fs.mkdirSync(path.join(ROOT, "dev/build"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "dev/build/features-build-log.json"), JSON.stringify({ ...summary, created: log.created, traits: log.traits, options: log.options }, null, 1));
console.log(JSON.stringify(summary, null, 1));
