#!/usr/bin/env node
// OVERWRITES the equipment and rules packs. Writes LevelDB in packs/ directly and rebuilds every matched item from the book,
// so it would replace later edits in packs/_source. Refuses to run without --overwrite-packs. Run it only as its own story:
// npm run unpack:packs first, run it, then npm run unpack:packs again and commit the source.
if ( !process.argv.includes("--overwrite-packs") ) {
  console.error("Refusing to run: this tool overwrites the packs. See the header; pass --overwrite-packs to run it.");
  process.exit(1);
}
// Build the Neon Odyssey part of the "equipment" compendium, and the equipment rules journals, from the source
// inventory. Replaces the lost build-equipment.js.
//
//   python tools/extract-equipment.py <Outrunners_Handbook.pdf>     # 1. book -> dev/source-inventory/equipment.json
//   node tools/build-equipment.mjs [--dry-run]                       # 2. inventory -> packs/equipment, packs/rules
//   node tools/equipment-coverage.mjs                                # 3. audit the result
//
// Close Foundry first: LevelDB allows one process at a time. Requires classic-level (npm install in the repository root).
//
// What it changes:
//   * Every Neon Odyssey item that has a source entry is rebuilt from the book: price, weight, stats, properties,
//     rules text and activities. Existing items keep their _id (adventures, actors and register-weapons.mjs refer
//     to them), their art, sort and flags, and their primary activity id.
//   * Missing items are added with new stable ids ("Name" padded to 16 characters).
//   * Items in the "Paradox RPG Equipment" and "SRD" folders, and Neon Odyssey items with no source entry
//     (Computer Interface, Technology Toolkit, Unarmed Strike), are left exactly as they are.
//   * Rules journal: the "Weapon Properties" page (NOrulesWeapons00) is rewritten from the book, and an
//     "Equipment Rules" journal (NOrulesEquip0000) holds the equipment rules that aren't items.
// --dry-run writes the documents to dev/build/ instead of the packs.

import { ClassicLevel } from "classic-level";
import fs from "node:fs";
import path from "node:path";
import { MECHANICS, CONTAINERS, FOCUSES, TOOL_BASE } from "./equipment-mechanics.mjs";
import { norm, swapComma, RUNIN, itemRulesText } from "./equipment-text.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const DRY = process.argv.includes("--dry-run");
const INV = arg("--inventory", path.join(ROOT, "dev/source-inventory/equipment.json"));
const EQUIP = arg("--pack", path.join(ROOT, "packs/equipment"));
const RULES = arg("--rules", path.join(ROOT, "packs/rules"));
const MOD = "fvtt-neon-odyssey";
const inv = JSON.parse(fs.readFileSync(INV, "utf8"));

const STATS = { systemId: "dnd5e", coreVersion: "13.351", systemVersion: "5.3.3", createdTime: null, modifiedTime: null,
  lastModifiedBy: null, compendiumSource: null, duplicateSource: null, exportSource: null };
const SOURCE = page => ({ custom: "Neon Odyssey (Avantris)", book: "Outrunner's Handbook v0.1.1", page: String(page ?? ""),
  license: "CC-BY-4.0", rules: "2024", revision: 1 });

// Placeholder art (core Foundry icons) for items with no custom equipment art yet.
const DEFAULT_IMG = { weapon: "icons/svg/sword.svg", equipment: "icons/svg/item-bag.svg", consumable: "icons/svg/item-bag.svg",
  container: "icons/svg/chest.svg", loot: "icons/svg/item-bag.svg", tool: "icons/svg/item-bag.svg" };
const imgFor = (it, type) => it.category === "explosive" ? "icons/svg/explosion.svg" : it.category === "service" ? "icons/svg/coins.svg"
  : /^Spell Chip/.test(it.name) ? "icons/svg/book.svg" : DEFAULT_IMG[type] ?? "icons/svg/item-bag.svg";

// ------------------------------------------------------------------ helpers
const slug = s => String(s).toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const money = n => `$${Number(n).toLocaleString("en-US")}`;

function stableId(name, taken) {
  const base = String(name).replace(/[’']/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1)).join("");
  let id = (base + "0".repeat(16)).slice(0, 16);
  for ( let n = 1; taken.has(id); n++ ) id = (base.slice(0, 16 - String(n).length) + "0".repeat(16)).slice(0, 16 - String(n).length) + n;
  taken.add(id);
  return id;
}

function parseWeight(w) {
  const s = String(w ?? "").replace(/1b\./, "lb.");
  const m = s.match(/(\d+)?\s*(\d+\/\d+)?\s*lb/);
  if ( !m ) return 0;                                       // "—", "Varies"
  let v = m[1] ? Number(m[1]) : 0;
  if ( m[2] ) { const [a, b] = m[2].split("/").map(Number); v += a / b; }
  return v;
}
const dice = s => { const m = String(s).match(/(\d+)d(\d+)/); return m ? { number: +m[1], denomination: +m[2] } : null; };
const dmgPart = (formula, type, bonus = "") => {
  const m = String(formula).match(/^(\d+)d(\d+)(?:\s*\+\s*(\d+))?$/);
  if ( m ) return { number: +m[1], denomination: +m[2], bonus: [m[3], bonus].filter(Boolean).join(" + "), types: [type],
    custom: { enabled: false, formula: "" }, scaling: { mode: "", number: null, formula: "" } };
  return { number: null, denomination: null, bonus: "", types: [type], custom: { enabled: true, formula: String(formula) },
    scaling: { mode: "", number: null, formula: "" } };
};

// Paragraph text -> HTML. A paragraph that opens with a short run-in heading ("Desktop.") gets it in bold.
const FIELD = /^(Ability|Weight|Utilize|Craft|Variants):\s*/;
function html(text) {
  return String(text ?? "").split("\n").filter(p => p.trim()).map(p => {
    const f = p.match(FIELD);
    if ( f ) return `<p><strong>${f[1]}:</strong> ${esc(p.slice(f[0].length))}</p>`;
    const r = p.match(RUNIN);
    if ( r && r[1].split(/\s+/).length <= 6 ) return `<p><strong>${esc(r[1])}</strong> ${esc(p.slice(r[0].length))}</p>`;
    return `<p>${esc(p)}</p>`;
  }).join("");
}
// ------------------------------------------------------------------ packs
async function readPack(dir) {
  const db = new ClassicLevel(dir, { valueEncoding: "json" });
  const docs = {};
  for await (const [k, v] of db.iterator()) docs[k] = v;
  await db.close();
  return docs;
}
const equipDocs = await readPack(EQUIP);
const folders = Object.fromEntries(Object.entries(equipDocs).filter(([k]) => k.startsWith("!folders!")).map(([, v]) => [v._id, v]));
const folderPath = id => { const p = []; while ( id && folders[id] ) { p.unshift(folders[id].name); id = folders[id].folder; } return p; };
const packItems = Object.entries(equipDocs).filter(([k]) => k.startsWith("!items!")).map(([, v]) => v);
const OUT_OF_SCOPE = p => p[0] === "Paradox RPG Equipment" || p[0] === "SRD";
const scoped = packItems.filter(i => !OUT_OF_SCOPE(folderPath(i.folder)));
const taken = new Set(packItems.map(i => i._id));
const byName = new Map();
for ( const p of scoped ) { byName.set(norm(p.name), p); const sw = swapComma(p.name); if ( sw ) byName.set(norm(sw), p); }

// ------------------------------------------------------------------ folders
const FOLDERS = {
  weapons: "NOeqWeapons00000", simpleM: "NOeqSimpleMel000", simpleR: "NOeqSimpleRng000", martialM: "NOeqMartialMel00",
  martialR: "NOeqMartialRng00", armor: "NOeqArmor0000000", gear: "NOeqGear00000000", tools: "NOeqTools0000000",
  weaponModule: "NOeqWeaponMods00", armorModule: "NOeqArmorMods000", explosive: "NOeqExplosives00", ammunition: "NOeqAmmo00000000",
  packs: "NOeqPacks0000000", focus: "NOeqFocuses00000", service: "NOeqServices0000", gameset: "NOeqGameSets0000",
  instrument: "NOeqInstruments0"
};
const NEW_FOLDERS = [
  [FOLDERS.weaponModule, "Weapon Modules", null, 55000], [FOLDERS.armorModule, "Armor Modules", null, 65000],
  [FOLDERS.ammunition, "Ammunition", FOLDERS.gear, 10000], [FOLDERS.explosive, "Explosives", FOLDERS.gear, 20000],
  [FOLDERS.packs, "Equipment Packs", FOLDERS.gear, 30000], [FOLDERS.focus, "Spellcasting Focuses", FOLDERS.gear, 40000],
  [FOLDERS.service, "Services", null, 80000], [FOLDERS.gameset, "Game Sets", FOLDERS.tools, 10000],
  [FOLDERS.instrument, "Musician’s Instruments", FOLDERS.tools, 20000]
];
const folderDocs = NEW_FOLDERS.map(([id, name, parent, sort]) => ({ _id: id, name, type: "Item", folder: parent, sorting: "a",
  sort, color: "", description: "", flags: {}, _stats: { systemId: "dnd5e", coreVersion: "13.351", systemVersion: "5.3.3" } }));

// ------------------------------------------------------------------ activities
const ACT = { action: 1, bonus: 1, reaction: 1, minute: 1, hour: 10 };
function activity(id, spec, extra = {}) {
  const a = {
    _id: id, type: spec.kind, name: spec.name ?? "", img: "", sort: 0, flags: {},
    activation: { type: spec.act ?? "", value: spec.act ? (spec.act === "hour" ? 1 : spec.act === "minute" ? (/(\d+) minutes/.exec(spec.cond ?? "")?.[1] ? +/(\d+) minutes/.exec(spec.cond)[1] : 1) : 1) : null,
      condition: spec.cond ?? "", override: false },
    consumption: { targets: [], scaling: { allowed: false, max: "" }, spellSlot: true },
    description: { chatFlavor: "" },
    duration: { concentration: false, value: "", units: "inst", special: "", override: false },
    effects: [],
    range: { value: typeof spec.range === "number" ? String(spec.range) : "", units: typeof spec.range === "number" ? "ft" : (spec.range ?? ""), special: "", override: false },
    target: {
      template: spec.area ? { count: "", contiguous: false, type: spec.area[0], size: String(spec.area[1]), width: "", height: "", units: "ft", stationary: false }
        : { count: "", contiguous: false, type: "", size: "", width: "", height: "", units: "ft", stationary: false },
      affects: { count: spec.count ? String(spec.count) : "", type: spec.count ? (spec.targetType ?? "creature") : "", choice: false, special: "" },
      prompt: !!spec.area, override: false
    },
    uses: { spent: 0, recovery: [], max: "" },
    visibility: { level: {}, requireAttunement: false, requireIdentification: false, requireMagic: false }
  };
  if ( spec.consume === "reload" ) a.consumption.targets.push({ type: "itemUses", value: "-@item.uses.spent", target: "", scaling: {} });
  else if ( spec.consume ) a.consumption.targets.push({ type: "itemUses", value: String(spec.consume), target: "", scaling: {} });
  const dc = d => typeof d === "number" ? { calculation: "", formula: String(d) } : { calculation: d, formula: "" };
  if ( spec.kind === "save" ) {
    a.save = { ability: [spec.save[0]], dc: dc(spec.save[1]) };
    a.damage = { onSave: spec.onSave ?? "half", parts: (spec.dmg ?? []).map(([f, t]) => dmgPart(f, t)) };
  }
  if ( spec.kind === "check" ) a.check = { ability: spec.check[0], associated: spec.check[1] ? [spec.check[1]] : [], dc: dc(spec.check[2]) };
  if ( spec.kind === "heal" ) a.healing = dmgPart(spec.heal[0], spec.heal[1]);
  if ( spec.kind === "damage" ) a.damage = { critical: { allow: false, bonus: "" }, parts: (spec.dmg ?? []).map(([f, t]) => dmgPart(f, t)) };
  if ( spec.kind === "utility" ) a.roll = { formula: spec.roll?.[0] ?? "", name: spec.roll?.[1] ?? "", prompt: false, visible: !!spec.roll };
  return foundry_merge(a, extra);
}
function foundry_merge(a, b) {
  for ( const [k, v] of Object.entries(b) ) a[k] = (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") ? foundry_merge({ ...a[k] }, v) : v;
  return a;
}
const actId = (label) => (("ne" + label.replace(/[^A-Za-z0-9]/g, "")) + "0".repeat(16)).slice(0, 16);

// ------------------------------------------------------------------ weapons
const PROP_KEYS = { heavy: "hvy", light: "lgt", finesse: "fin", reach: "rch", "two-handed": "two", "two handed": "two",
  thrown: "thr", versatile: "ver", ammunition: "amm", loading: "lod",
  braced: "braced", burst: "burst", "close quarters": "closeQuarters", powered: "powered", pummel: "pummel", reload: "reload", scatter: "scatter" };
const AMMO = { bullets: "firearmBullet", shells: "shell", "power cell": "powerCell" };
const RULE = Object.fromEntries(inv.rules.filter(r => r.kind === "weaponProperty").map(r => [r.title, r.text]));

function weaponSystem(it, old) {
  const st = it.stats;
  const propText = String(st.properties ?? "").replace(/Thrown, Range \((\d+\/\d+)\)/, "Thrown (Range $1)")
    .replace(/Two Handed/, "Two-Handed").replace(/(Range \d[\d,]*\/\d[\d,]*), /, "$1; ");
  const parts = propText.split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean);
  const props = new Set();
  const info = {};
  for ( const p of parts ) {
    const name = p.replace(/\s*\(.*$/, "").toLowerCase();
    if ( PROP_KEYS[name] ) props.add(PROP_KEYS[name]);
    const arg = (p.match(/\((.*)\)/) ?? [])[1];
    if ( arg ) info[name] = arg;
  }
  const [dieTxt, ...typeWords] = String(st.damage).split(" ");
  const die = dice(dieTxt), dtype = typeWords.join(" ").toLowerCase();
  const range = { value: null, long: null, units: "ft", reach: old?.system?.range?.reach ?? null };
  const rng = (info.ammunition ?? info.thrown ?? "").match(/Range (\d[\d,]*)\/(\d[\d,]*)/);
  if ( rng ) { range.value = +rng[1].replace(/,/g, ""); range.long = +rng[2].replace(/,/g, ""); }
  const ammoName = (info.ammunition ?? "").split(";")[1]?.trim().toLowerCase();
  const ver = info.versatile ? dice(info.versatile) : null;
  const powered = info.powered ? info.powered.split(";").map(s => s.trim()) : null;
  const shots = info.reload ? +info.reload.match(/\d+/)[0] : null;
  const scatter = info.scatter ? +info.scatter.match(/\d+/)[0] : null;
  const ranged = it.subcategory.endsWith("R");

  // description: the table row, then the book's rules for each Neon Odyssey property on the weapon
  const noProps = ["Braced", "Burst", "Close Quarters", "Powered", "Pummel", "Reload", "Scatter"].filter(n => props.has(PROP_KEYS[n.toLowerCase()]));
  let desc = `<p><strong>Damage:</strong> ${esc(st.damage)}</p><p><strong>Properties:</strong> ${esc(propText)}</p>`
    + `<p><strong>Mastery:</strong> ${esc(st.mastery)}</p>`;
  for ( const n of noProps ) desc += `<p><strong>${n}.</strong> ${esc(RULE[n])}</p>`;
  desc += `<p>See @UUID[Compendium.${MOD}.rules.JournalEntry.NOrulesWeapons00]{Weapon Properties}.</p>`;

  // activities
  const primary = Object.keys(old?.system?.activities ?? {})[0] ?? stableId(it.name, new Set());
  const base = old?.system?.activities?.[primary] ?? {};
  const acts = {};
  const attack = (id, name, extra) => activity(id, { kind: "attack", name }, foundry_merge({
    range: { value: range.value ? String(range.value) : "", units: "ft", special: "", override: false },
    attack: { ability: "", bonus: "", critical: { threshold: null }, flat: false, type: { value: ranged ? "ranged" : "melee", classification: "weapon" } },
    damage: { critical: { bonus: "" }, includeBase: true, parts: [] }
  }, extra));
  acts[primary] = foundry_merge(attack(primary, "", {}), { ...base, name: base.name ?? "", consumption: { targets: [], scaling: { allowed: false, max: "" }, spellSlot: true } });
  const usesMax = shots ?? (powered ? 25 : null);
  if ( shots ) acts[primary].consumption.targets = [{ type: "itemUses", value: "1", target: "", scaling: {} }];
  if ( powered ) {
    const [pd1, pd2] = powered;
    const ptype = (s) => (s.split(" ").slice(1).join(" ") || dtype).toLowerCase();
    acts[actId("PoweredAttack")] = attack(actId("PoweredAttack"), ver ? "Powered Attack (One-Handed)" : "Powered Attack", {
      activation: { type: "action", value: 1, condition: "Activated with a charged Power Cell", override: false },
      consumption: { targets: [{ type: "itemUses", value: "1", target: "", scaling: {} }], scaling: { allowed: false, max: "" }, spellSlot: true },
      damage: { critical: { bonus: "" }, includeBase: false, parts: [dmgPart(pd1.split(" ")[0], ptype(pd1), "@mod")] } });
    if ( pd2 ) acts[actId("PoweredAttack2H")] = attack(actId("PoweredAttack2H"), "Powered Attack (Two-Handed)", {
      activation: { type: "action", value: 1, condition: "Activated with a charged Power Cell, wielded with two hands", override: false },
      consumption: { targets: [{ type: "itemUses", value: "1", target: "", scaling: {} }], scaling: { allowed: false, max: "" }, spellSlot: true },
      damage: { critical: { bonus: "" }, includeBase: false, parts: [dmgPart(pd2.split(" ")[0], ptype(pd2), "@mod")] } });
    if ( !shots ) acts[actId("ExchangeCell")] = activity(actId("ExchangeCell"), { kind: "utility", name: "Exchange Power Cell", act: "bonus",
      cond: "Exchange the cell as an action or a Bonus Action (a full Power Cell powers 25 attacks)", consume: "reload" });
  }
  if ( shots ) acts[actId("Reload")] = activity(actId("Reload"), { kind: "utility", name: "Reload", act: "bonus",
    cond: `Reload as an action or a Bonus Action after ${shots} shots`, consume: "reload" });
  if ( props.has("burst") ) {
    acts[actId("Burst")] = attack(actId("Burst"), "Burst", {
      activation: { type: "action", value: 1, condition: "As an action, or in place of one attack of the Attack action; expends 3 shots", override: false },
      consumption: { targets: shots ? [{ type: "itemUses", value: "3", target: "", scaling: {} }] : [], scaling: { allowed: false, max: "" }, spellSlot: true } });
    acts[actId("BurstSecond")] = activity(actId("BurstSecond"), { kind: "save", name: "Burst: Second Target", act: "",
      cond: "On a hit or a miss, a second target within 5 feet of the first; no ability modifier to the damage unless it is negative",
      count: 1, save: ["dex", 15], dmg: [[`${die.number}d${die.denomination}`, dtype]], onSave: "none" });
  }
  if ( props.has("scatter") ) acts[actId("Scatter")] = activity(actId("Scatter"), { kind: "save", name: "Scatter", act: "action",
    cond: "Expend 2 shots; roll the weapon's damage once and apply it to each creature that fails", area: ["cone", scatter],
    save: ["dex", 15], dmg: [[`${die.number}d${die.denomination}`, dtype]], onSave: "none", consume: shots ? 2 : 0 });
  Object.values(acts).forEach((a, i) => { a.sort = i * 100000; });

  return {
    description: { value: desc, chat: "" },
    range,
    damage: {
      base: { number: die.number, denomination: die.denomination, bonus: "", types: [dtype], custom: { enabled: false, formula: "" }, scaling: { number: 1 } },
      versatile: ver ? { number: ver.number, denomination: ver.denomination, bonus: "", types: [dtype], custom: { enabled: false, formula: "" }, scaling: { number: 1 } }
        : { number: null, denomination: null, bonus: "", types: [], custom: { enabled: false, formula: "" }, scaling: { number: 1 } }
    },
    type: { value: it.subcategory, baseItem: old?.system?.type?.baseItem ?? norm(it.name) },
    properties: [...props],
    mastery: String(st.mastery).toLowerCase(),
    ammunition: { type: ammoName ? (AMMO[ammoName] ?? "") : "" },
    uses: { spent: 0, max: usesMax ? String(usesMax) : "", recovery: [] },
    activities: acts
  };
}

// ------------------------------------------------------------------ armor
function armorSystem(it, old) {
  const st = it.stats;
  const ac = String(st["armor class (ac)"]);
  const shield = it.subcategory === "Shield";
  const cap = ac.match(/max (\d+)/);
  const dex = shield ? null : (/Dex/.test(ac) ? (cap ? +cap[1] : null) : 0);
  const kind = { "Light Armor": "light", "Medium Armor": "medium", "Heavy Armor": "heavy", "Shield": "shield" }[it.subcategory];
  const head = inv.tables.find(t => t.title === "Armor").rows.find(r => r[0].includes("►") && r.join(" ").toLowerCase().includes(it.subcategory.toLowerCase().split(" ")[0]));
  const dondoff = head ? head.join(" ").replace(/►\s*[^(]*\(/, "").replace(/\)\s*$/, "").replace(/\s+/g, " ").trim()
    .toLowerCase().replace(/\butilize action\b/, "Utilize action") : "";
  const str = String(st.strength).match(/\d+/);
  let desc = `<p><strong>Armor Class:</strong> ${esc(ac)}</p>`;
  if ( str ) desc += `<p><strong>Strength:</strong> ${esc(st.strength)}</p>`;
  if ( /Disadvantage/.test(st.stealth) ) desc += `<p><strong>Stealth:</strong> Disadvantage</p>`;
  if ( dondoff ) desc += `<p><strong>Don and Doff:</strong> ${esc(dondoff.charAt(0).toUpperCase() + dondoff.slice(1))}.</p>`;
  if ( !shield ) desc += `<p>See @UUID[Compendium.${MOD}.rules.JournalEntry.NOrulesEquip0000]{Equipment Rules} for armor modules and mod slots.</p>`;
  return {
    description: { value: desc, chat: "" },
    armor: { value: +ac.match(/\d+/)[0], dex },
    strength: str ? +str[0] : null,
    type: { value: kind, baseItem: old?.system?.type?.baseItem ?? "" },
    properties: /Disadvantage/.test(st.stealth) ? ["stealthDisadvantage"] : []
  };
}

// ------------------------------------------------------------------ modules
const MODULES = {
  "Deflection Circuitry": { kind: "weapon", line: "Powered melee weapons only", requires: [["melee", "powered"]] },
  "Extended Magazine": { kind: "weapon", line: "Ranged weapons with the Reload property that use Bullets or Shells",
    requires: [["ranged", "reload", "bullets"], ["ranged", "reload", "shells"]] },
  "Extra Battery": { kind: "weapon", line: "Powered melee weapons, or ranged weapons with Power Cell ammunition",
    requires: [["melee", "powered"], ["ranged", "powerCell"]] },
  "Filament-Tether Grapnel": { kind: "weapon", line: "Ranged weapons only", requires: [["ranged"]] },
  "Grenade Chamber": { kind: "weapon", line: "Ranged, Two-Handed weapons only", requires: [["ranged", "twoHanded"]] },
  "Composite Weave": { kind: "armor", line: "Any armor; can't be used with Dynasteel Plating", requires: [["armor"]],
    excludes: ["Dynasteel Plating"], strength: { heavy: 14 } },
  "Concealed Compartment": { kind: "armor", line: "Any armor", requires: [["armor"]] },
  "Dynasteel Plating": { kind: "armor", line: "Heavy Armor only; can't be used with Composite Weave", requires: [["heavy"]],
    excludes: ["Composite Weave"], strength: { heavy: 15 } },
  "Environment Seals": { kind: "armor", line: "Any armor", requires: [["armor"]] },
  "Integrated Tool": { kind: "armor", line: "Any armor; one module per tool", requires: [["armor"]] }
};

// ------------------------------------------------------------------ build items
const items = inv.items.filter(i => !i.group || i.category === "tool");
const groupText = Object.fromEntries(inv.items.filter(i => i.group).map(g => [g.name, g.text ?? ""]));
const out = [], report = { added: {}, rebuilt: {}, kept: [] };
const effectsOut = [];

for ( const it of items ) {
  const old = byName.get(norm(it.name)) ?? (swapComma(it.name) && byName.get(norm(swapComma(it.name))));
  const mech = MECHANICS[it.name] ?? {};
  const id = old?._id ?? stableId(it.name, taken);
  let type, folder, system;
  const common = {
    source: SOURCE(it.page), identifier: old?.system?.identifier ?? slug(it.name), identified: true,
    quantity: mech.bundle ?? 1,
    weight: { value: mech.bundle ? +(parseWeight(it.weight) / mech.bundle).toFixed(4) : parseWeight(it.weight), units: "lb" },
    price: { value: mech.bundle ? +(it.price / mech.bundle).toFixed(2) : (it.price ?? 0), denomination: "gp" },
    rarity: mech.magical ? "common" : "", attunement: "", attuned: false, equipped: false, container: null
  };

  // rules text: the item's own entry plus what applies from its parent entry (Computer, Explosives, ...)
  const text = itemRulesText(it, groupText);
  let desc = html(text);
  const statLines = Object.entries(it.stats ?? {}).filter(([k]) => !["weight", "properties", "damage", "mastery", "armor class (ac)", "strength", "stealth"].includes(k));
  if ( it.category !== "weapon" && it.category !== "armor" && statLines.length )
    desc += statLines.map(([k, v]) => `<p><strong>${esc(k.replace(/\b\w/g, c => c.toUpperCase()).replace(/\bDc\b/, "DC").replace(/\bHp\b/, "HP"))}:</strong> ${esc(v)}</p>`).join("");
  if ( mech.bundle ) desc += `<p><strong>Bundle:</strong> sold ${mech.bundle} for ${esc(it.priceText)} (${esc(it.weight)}). Price and weight on this item are per ${it.name === "Bullets" ? "bullet" : "shell"}.</p>`;
  if ( it.category === "service" && it.subcategory !== "lifestyle" ) desc = `<p><strong>Price:</strong> ${esc(it.priceText)}</p>` + desc;
  if ( /plus tool cost/i.test(it.priceText ?? "") && !it.category.endsWith("Module") ) desc = `<p><strong>Price:</strong> ${esc(it.priceText)}</p>` + desc;
  if ( /^\+/.test(it.priceText ?? "") ) desc = `<p><strong>Price:</strong> ${esc(it.priceText)} (added to the computer's price)</p>` + desc;

  if ( it.category === "weapon" ) {
    type = "weapon"; folder = FOLDERS[it.subcategory];
    system = { ...common, ...weaponSystem(it, old), proficient: null, hp: { value: null, max: null, dt: null, conditions: "" } };
  } else if ( it.category === "armor" ) {
    type = "equipment"; folder = FOLDERS.armor;
    system = { ...common, ...armorSystem(it, old), proficient: null, speed: { value: null, conditions: "", units: "ft" },
      activities: {}, uses: { max: "", spent: 0, recovery: [] } };
  } else if ( it.category === "tool" ) {
    type = "tool";
    const parentTool = it.parent ? byName.get(norm(it.parent)) : null;
    const base = TOOL_BASE[it.parent ?? it.name] ?? old?.system?.type?.baseItem ?? norm(it.name);
    folder = it.parent === "Game Set" ? FOLDERS.gameset : it.parent === "Musician’s Instrument" ? FOLDERS.instrument : FOLDERS.tools;
    system = { ...common, description: { value: desc, chat: "" }, type: { value: "", baseItem: base },
      ability: old?.system?.ability ?? parentTool?.system?.ability ?? "", chatFlavor: "", proficient: null, properties: [], bonus: "",
      uses: { spent: 0, max: "", recovery: [] }, activities: {} };
  } else if ( it.category === "service" ) {
    type = "loot"; folder = FOLDERS.service;
    system = { ...common, description: { value: desc, chat: "" }, type: { value: "", subtype: "" }, properties: [] };
  } else {
    // gear, explosives, ammunition, modules
    const isModule = it.category === "weaponModule" || it.category === "armorModule";
    type = mech.type ?? (CONTAINERS[it.name] ? "container" : FOCUSES.test(it.name) ? "equipment" : "loot");
    if ( type === "equipment" && !mech.subtype && FOCUSES.test(it.name) ) mech.subtype = "trinket";
    folder = isModule ? FOLDERS[it.category] : it.category === "explosive" ? FOLDERS.explosive
      : (it.category === "ammunition" || mech.subtype === "ammo") ? FOLDERS.ammunition
      : /’s Pack$/.test(it.name) ? FOLDERS.packs : FOCUSES.test(it.name) ? FOLDERS.focus : FOLDERS.gear;
    if ( isModule ) {
      const m = MODULES[it.name];
      desc = `<p><strong>Price:</strong> ${esc(it.priceText)}</p><p><strong>Requires:</strong> ${esc(m.line)}</p>`
        + (m.excludes ? `<p><strong>Can't be used with:</strong> ${esc(m.excludes.join(", "))}</p>` : "") + desc
        + `<p>See @UUID[Compendium.${MOD}.rules.JournalEntry.NOrulesEquip0000]{Equipment Rules} for mod slots.</p>`;
    }
    const acts = {};
    (mech.activities ?? []).forEach((spec, i) => {
      const aid = actId(spec.name);
      acts[aid] = activity(aid, spec, { sort: i * 100000 });
    });
    system = { ...common, description: { value: desc, chat: "" }, properties: mech.magical ? ["mgc"] : [] };
    if ( type === "consumable" ) Object.assign(system, {
      type: { value: mech.subtype ?? "trinket", subtype: mech.ammo ?? "" },
      uses: { spent: 0, max: mech.uses?.max ? String(mech.uses.max) : "", recovery: [], autoDestroy: !!mech.uses?.autoDestroy },
      activities: acts, damage: { base: { number: null, denomination: null, types: [], custom: { enabled: false }, scaling: { number: 1 } }, replace: false }
    });
    else if ( type === "equipment" ) Object.assign(system, {
      type: { value: mech.subtype ?? "trinket", baseItem: "" }, armor: { value: null, dex: null }, strength: null,
      uses: { spent: 0, max: mech.uses?.max ? String(mech.uses.max) : "", recovery: [] }, activities: acts, proficient: null
    });
    else if ( type === "container" ) {
      const c = CONTAINERS[it.name];
      Object.assign(system, { currency: { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 },
        capacity: { weight: { value: c.weight ?? null, units: "lb" }, volume: { value: c.volume ?? null, units: "cubicFoot" } } });
    } else Object.assign(system, { type: { value: "gear", subtype: "" } });
  }

  const flags = foundry_merge(structuredClone(old?.flags ?? {}), { [MOD]: { source: { page: it.page, book: "Outrunner's Handbook v0.1.1" } } });
  if ( MODULES[it.name] ) {
    const m = MODULES[it.name];
    flags[MOD].module = { kind: m.kind, requires: m.requires.map(r => r.join("+")), excludes: m.excludes ?? [], ...(m.strength ? { strength: m.strength } : {}) };
  }
  const effects = [];
  for ( const [i, e] of (mech.effects ?? []).entries() ) {
    const eid = (`neEffect${i}` + "0".repeat(16)).slice(0, 16);
    effects.push(eid);
    effectsOut.push({ key: `!items.effects!${id}.${eid}`, doc: { _id: eid, name: e.name, img: "icons/svg/shield.svg", origin: null, transfer: true,
      type: "base", system: {}, changes: e.changes.map(([key, mode, value]) => ({ key, mode, value, priority: null })), disabled: false,
      duration: { startTime: null, seconds: null, combat: null, rounds: null, turns: null, startRound: null, startTurn: null },
      description: "", tint: "#ffffff", statuses: [], sort: 0, flags: {}, _stats: STATS } });
  }
  const doc = {
    _id: id, name: it.name, type, folder,
    img: old?.img ?? (fs.existsSync(path.join(ROOT, `assets/tiles/UI/equipment/${slug(it.name)}.webp`))
      ? `modules/${MOD}/assets/tiles/UI/equipment/${slug(it.name)}.webp` : imgFor(it, type)),
    sort: old?.sort ?? 0, system, effects, flags, ownership: old?.ownership ?? { default: 0 },
    _stats: { ...STATS, ...(old?._stats ?? {}) }
  };
  if ( old && old.type !== type ) report.retyped = [...(report.retyped ?? []), `${it.name}: ${old.type} -> ${type}`];
  (old ? report.rebuilt : report.added)[it.category] = ((old ? report.rebuilt : report.added)[it.category] ?? 0) + 1;
  out.push(doc);
}

// sort: alphabetical inside each folder
const byFolder = {};
for ( const d of out ) (byFolder[d.folder] ??= []).push(d);
for ( const list of Object.values(byFolder) ) list.sort((a, b) => a.name.localeCompare(b.name)).forEach((d, i) => { d.sort = (i + 1) * 1000; });

// ------------------------------------------------------------------ rules journals
const R = t => inv.rules.find(r => r.title === t && r.kind !== "weaponProperty");
const T = t => inv.tables.find(x => x.title === t);
const tableHtml = (t, caption) => {
  const head = t.header.map(h => `<th>${esc(h)}</th>`).join("");
  const rows = t.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
  return `<table><caption>${esc(caption ?? t.title)}</caption><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
};
const sidebar = t => { const s = R(t); return s ? `<aside><h3>${esc(s.title)}</h3>${html(s.text)}</aside>` : ""; };
const prose = t => html(R(t)?.text);
const page = (id, name, content, sort) => ({ _id: id, name, type: "text", text: { content, format: 1 }, system: {}, title: { show: true, level: 1 },
  image: {}, video: { controls: true, volume: 0.5 }, src: null, category: null, sort, ownership: { default: -1 }, flags: {}, _stats: STATS });
const foodTables = inv.tables.filter(t => t.title === "Food, Drink, and Lodging");
const foodRows = foodTables.flatMap(t => t.rows);
const food = { title: "Food, Drink, and Lodging", header: ["Item", "Cost"], rows: [] };
for ( const r of foodRows ) { food.rows.push(r.slice(0, 2)); if ( r.length > 2 && r[2] ) food.rows.push(r.slice(2, 4)); }

const EQUIP_PAGES = [
  ["NOrEqEquipment00", "Equipment", prose("Equipment") + sidebar("Selling Equipment") + `<h2>Currency</h2>` + prose("Currency")
    + sidebar("Currency Conversion") + `<h2>Hypertech</h2>` + prose("Hypertech")],
  ["NOrEqWeapons0000", "Weapons", prose("Weapons") + `<p>The new weapon properties are on the @UUID[Compendium.${MOD}.rules.JournalEntry.NOrulesWeapons00]{Weapon Properties} page.</p>`],
  ["NOrEqNonLethal00", "Non-Lethal Ranged Attacks", prose("Non-Lethal Ranged Attacks")],
  ["NOrEqWeaponMods0", "Weapon Modules and Mod Slots", prose("Weapon Modules") + tableHtml(T("Weapon Mod Slot Costs")) + sidebar("Weapon and Armor Modules Preview")
    + `<p>The weapon modules are in the Equipment compendium, folder "Weapon Modules".</p>`],
  ["NOrEqArmor000000", "Armor", prose("Armor")],
  ["NOrEqArmorMods00", "Armor Modules and Mod Slots", prose("Armor Modules") + tableHtml(T("Armor Mod Slot Costs"))
    + `<p>The armor modules are in the Equipment compendium, folder "Armor Modules".</p>`],
  ["NOrEqTools000000", "Tools", prose("Tools") + `<h2>Crafter’s Tools</h2>` + prose("Crafter’s Tools") + `<h2>Other Tools</h2>` + prose("Other Tools")],
  ["NOrEqGear0000000", "Outrunning Gear", prose("Outrunning Gear") + sidebar("Variant: Power Cell Charges")],
  ["NOrEqExplosives0", "Explosives", html(groupText["Explosives"]) + tableHtml(T("Explosives"))],
  ["NOrEqLifestyle00", "Lifestyle Expenses", prose("Lifestyle Expenses") + inv.items.filter(i => i.subcategory === "lifestyle")
    .map(i => `<h3>${esc(i.name)} (${esc(i.priceText)})</h3>${html(i.text)}`).join("")],
  ["NOrEqFood0000000", "Food, Drink, and Lodging", prose("Food, Drink, and Lodging") + tableHtml(food)],
  ["NOrEqTravel00000", "Travel", prose("Travel") + tableHtml(T("Travel"))]
];
const rulesDocs = await readPack(RULES);
const wpKey = Object.keys(rulesDocs).find(k => k.startsWith("!journal.pages!NOrulesWeapons00."));
const weaponPropPage = { ...rulesDocs[wpKey], text: { format: 1, content:
  prose("New Weapon Properties") + ["Braced", "Burst", "Close Quarters", "Powered", "Pummel", "Reload", "Scatter"]
    .map(n => `<h2>${n}</h2>${html(RULE[n])}`).join("") } };
const equipJournal = { _id: "NOrulesEquip0000", name: "Equipment Rules", pages: EQUIP_PAGES.map(p => p[0]), folder: null, categories: [],
  sort: 100, ownership: { default: 0 }, flags: {}, _stats: STATS };
const equipPages = EQUIP_PAGES.map(([id, name, content], i) => page(id, name, content, (i + 1) * 100000));

// ------------------------------------------------------------------ write
const summary = { items: out.length, added: report.added, rebuilt: report.rebuilt, retyped: report.retyped ?? [],
  newFolders: folderDocs.map(f => f.name), effects: effectsOut.length, journalPages: equipPages.length + 1 };
if ( DRY ) {
  const dir = path.join(ROOT, "dev/build"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "equipment.preview.json"), JSON.stringify({ folders: folderDocs, items: out, effects: effectsOut,
    journal: equipJournal, pages: equipPages, weaponPropPage }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
} else {
  const db = new ClassicLevel(EQUIP, { valueEncoding: "json" });
  const batch = db.batch();
  for ( const f of folderDocs ) if ( !folders[f._id] ) batch.put(`!folders!${f._id}`, f);
  for ( const d of out ) {
    // embedded effects this build no longer makes are removed
    for ( const eid of (equipDocs[`!items!${d._id}`]?.effects ?? []) ) if ( !d.effects.includes(eid) ) batch.del(`!items.effects!${d._id}.${eid}`);
    batch.put(`!items!${d._id}`, d);
  }
  for ( const e of effectsOut ) batch.put(e.key, e.doc);
  await batch.write(); await db.compactRange("\x00", "\xff"); await db.close();
  const rdb = new ClassicLevel(RULES, { valueEncoding: "json" });
  const rb = rdb.batch();
  rb.put(wpKey, weaponPropPage);
  rb.put(`!journal!${equipJournal._id}`, equipJournal);
  for ( const p of equipPages ) rb.put(`!journal.pages!${equipJournal._id}.${p._id}`, p);
  await rb.write(); await rdb.close();
  // scripts/register-weapons.mjs: base weapon types for the Weapon Mastery picker (same order as before)
  const regPath = path.join(ROOT, "scripts/register-weapons.mjs");
  const reg = fs.readFileSync(regPath, "utf8");
  const order = [...reg.matchAll(/^\s+"([a-z0-9]+)":/gm)].map(m => m[1]);
  const weapons = out.filter(d => d.type === "weapon").map(d => [d.system.type.baseItem, d._id]);
  weapons.sort((a, b) => (order.indexOf(a[0]) + 1 || 1e9) - (order.indexOf(b[0]) + 1 || 1e9));
  const body = weapons.map(([k, id]) => `    "${k}": "Compendium.${MOD}.equipment.Item.${id}",`).join("\n");
  fs.writeFileSync(regPath, reg.replace(/(const NO_WEAPON_IDS = \{\n)[\s\S]*?(\n\};)/, `$1${body}$2`)
    .replace("Auto-generated by build-equipment.js", "Auto-generated by tools/build-equipment.mjs"));
  console.log(JSON.stringify(summary, null, 1));
}
