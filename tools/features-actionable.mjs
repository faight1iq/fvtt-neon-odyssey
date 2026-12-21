#!/usr/bin/env node
// Read-only report: which class features, subclass features, species traits and feats describe something the
// character does but cannot be used from the sheet.
//
//   node tools/features-actionable.mjs [--out dev/source-inventory/features-actionable.json]
//
// Reads the JSON source of record in packs/_source/{class-features,origins,feats}; Foundry may stay open.
//
// For every Item it records its activities (type, activation, what each one spends), whether the item has
// limited uses, and which action words its description contains. It flags:
//   - "no-activities":  the text has action words (other than "damage" alone) but the item has no activities;
//   - "passive-check":  the only action word is "damage" (usually a resistance) and the item has neither
//                       activities nor Active Effects; it likely needs an Active Effect, not an activity;
//   - "spends-nothing": the item has limited uses but none of its activities spends them (or anything else);
//   - "bad-activity-id": an activity ID is not 16 letters and digits (Foundry rejects it).
// Each flagged item gets a "suggested" activity (a guess from the text, to be checked by whoever builds it).
// Items of type "background", "species", "class" and "subclass" are containers and are listed but never flagged.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("--out", path.join(ROOT, "dev/source-inventory/features-actionable.json"));
const PACKS = ["class-features", "origins", "feats"];

// The words the story names. Each is matched as a whole word or phrase, case-insensitive.
const ACTION_WORDS = ["action", "bonus action", "reaction", "you can", "once per", "expend", "saving throw", "damage",
  "regain", "cone", "radius"];
const wordRe = w => new RegExp(`\\b${w.replace(/ /g, "\\s+")}\\b`, "i");
const ACTION_RES = ACTION_WORDS.map(w => [w, wordRe(w)]);
// Words that alone do not show the feature is used ("you can" appears in many passive features); a feature is
// flagged "no-activities" only when at least one of the stronger words is present.
const STRONG = new Set(["action", "bonus action", "reaction", "once per", "expend", "saving throw", "damage", "regain",
  "cone", "radius"]);
const CONTAINERS = new Set(["background", "species", "class", "subclass"]);

const html2text = h => String(h ?? "").replace(/<\/(p|li|h\d|tr)>/g, "\n").replace(/<[^>]+>/g, " ")
  .replace(/\[\[\/r\s*([^\]]+)\]\]/g, "$1").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&[lg]t;/g, " ")
  .replace(/[ \t]+/g, " ").trim();

function walk(dir) {
  const out = [];
  for ( const e of fs.readdirSync(dir, { withFileTypes: true }) ) {
    const p = path.join(dir, e.name);
    if ( e.isDirectory() ) out.push(...walk(p));
    else if ( e.name.endsWith(".json") && e.name !== "_Folder.json" ) out.push(p);
  }
  return out;
}

function folderNames(pack) {
  const map = {};
  for ( const f of walkFolders(path.join(ROOT, "packs/_source", pack)) ) {
    const d = JSON.parse(fs.readFileSync(f, "utf8"));
    map[d._id] = { name: d.name, parent: d.folder };
  }
  return map;
}
function walkFolders(dir) {
  const out = [];
  for ( const e of fs.readdirSync(dir, { withFileTypes: true }) ) {
    const p = path.join(dir, e.name);
    if ( e.isDirectory() ) out.push(...walkFolders(p));
    else if ( e.name === "_Folder.json" ) out.push(p);
  }
  return out;
}

const hasUses = u => !!(u && String(u.max ?? "").trim() !== "" && String(u.max) !== "0");
const spends = a => (a.consumption?.targets ?? []).map(t => `${t.type}${t.target ? ":" + t.target : ""}x${t.value ?? ""}`);

// A first guess at the activity the text asks for, for the split stories. The session that builds the activity
// reads the text and corrects the guess.
const DMG_TYPES = "acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder";
function suggest(text, limited, flags) {
  const t = text.replace(/\s+/g, " ");
  if ( flags.includes("passive-check") ) {
    const res = [...t.matchAll(new RegExp(`(resistance|immunity) to (${DMG_TYPES})`, "gi"))].map(m => `${m[1].toLowerCase()} ${m[2].toLowerCase()}`);
    return res.length ? `Active Effect: ${[...new Set(res)].join(", ")}` : "Read the text: passive (Active Effect) or an activity";
  }
  if ( !flags.length ) return "";
  const act = /\b(as a Reaction|use your Reaction|take a Reaction|use a Reaction|your Reaction to)\b/i.test(t) ? "reaction"
    : /\bBonus Action\b/i.test(t) ? "bonus"
    : /\b(as an action|Magic action|take an action|Utilize action|as an Action|the Attack action)\b/i.test(t) ? "action" : "special";
  const type = /\b(must (make|succeed on)|makes?) an? \w+ saving throw/i.test(t) ? "save"
    : /\bregains? (a number of )?(\w+ )?hit points\b/i.test(t) || /\btemporary hit points\b/i.test(t) ? "heal"
    : /\b(make|makes) an? (melee|ranged)? ?(weapon |spell )?attack\b/i.test(t) ? "attack"
    : new RegExp(`\\d*d\\d+[^.]{0,40}\\b(${DMG_TYPES})\\b`, "i").test(t) ? "damage" : "utility";
  const tpl = t.match(/(\d+)-foot[- ](radius )?(Cone|Radius|Sphere|Cube|Line|Emanation|square)/i);
  const parts = [`${type}, ${act}`];
  if ( tpl ) parts.push(`${tpl[1]} ft ${tpl[3].toLowerCase()}`);
  if ( limited || /\bonce per (short|long) rest|a number of times equal to|can.t (use|do so)[^.]* again until/i.test(t) )
    parts.push("spends 1 use");
  if ( flags.includes("spends-nothing") ) parts.push("existing activities must spend the item's uses");
  if ( flags.includes("bad-activity-id") ) parts.push("replace activity IDs that are not 16 characters");
  return parts.join("; ");
}

const rows = [];
for ( const pack of PACKS ) {
  const folders = folderNames(pack);
  const folderPath = id => { const p = []; while ( id && folders[id] ) { p.unshift(folders[id].name); id = folders[id].parent; } return p.join(" / "); };
  for ( const file of walk(path.join(ROOT, "packs/_source", pack)) ) {
    const it = JSON.parse(fs.readFileSync(file, "utf8"));
    if ( !it._key?.startsWith("!items!") ) continue;
    const text = html2text(it.system?.description?.value);
    const words = ACTION_RES.filter(([, re]) => re.test(text)).map(([w]) => w);
    const acts = Object.values(it.system?.activities ?? {}).map(a => ({
      id: a._id, type: a.type, name: a.name || "", activation: a.activation?.type || "", spends: spends(a),
      activityUses: hasUses(a.uses)
    }));
    const limited = hasUses(it.system?.uses);
    const flags = [];
    const doing = words.filter(w => STRONG.has(w) && w !== "damage");
    const effects = (it.effects ?? []).length;
    if ( !CONTAINERS.has(it.type) ) {
      if ( !acts.length && doing.length ) flags.push("no-activities");
      else if ( !acts.length && words.includes("damage") && !effects ) flags.push("passive-check");
      if ( limited && acts.length && !acts.some(a => a.spends.length || a.activityUses) ) flags.push("spends-nothing");
    }
    // Foundry accepts only 16-character alphanumeric document IDs; an activity with another ID does not load.
    if ( acts.some(a => !/^[A-Za-z0-9]{16}$/.test(a.id ?? "")) ) flags.push("bad-activity-id");
    rows.push({
      pack, id: it._id, name: it.name, type: it.type, subtype: it.system?.type?.value || "",
      folder: folderPath(it.folder), file: path.relative(ROOT, file).replace(/\\/g, "/"),
      uses: limited ? { max: it.system.uses.max, recovery: (it.system.uses.recovery ?? []).map(r => r.period) } : null,
      activities: acts, effects, actionWords: words, flags, suggested: suggest(text, limited, flags)
    });
  }
}
rows.sort((a, b) => a.pack.localeCompare(b.pack) || a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));

// Group flagged items the way the split stories are cut: by class (first folder of class-features), species
// traits (origins) and feats.
const groupOf = r => r.pack === "class-features" ? (r.folder.split(" / ")[0] || "(no folder)")
  : r.pack === "origins" ? "Species traits and origins" : "Feats";
const flagged = rows.filter(r => r.flags.length);
const groups = {};
for ( const r of flagged ) (groups[groupOf(r)] ??= []).push({ name: r.name, id: r.id, folder: r.folder, flags: r.flags,
  uses: r.uses, actionWords: r.actionWords, suggested: r.suggested, file: r.file });
const summary = Object.fromEntries(Object.entries(groups).sort((a, b) => b[1].length - a[1].length).map(([k, v]) => [k, v.length]));

const report = {
  generated: new Date().toISOString(),
  tool: "tools/features-actionable.mjs",
  actionWords: ACTION_WORDS,
  totals: { items: rows.length, flagged: flagged.length,
    noActivities: flagged.filter(r => r.flags.includes("no-activities")).length,
    spendsNothing: flagged.filter(r => r.flags.includes("spends-nothing")).length,
    passiveCheck: flagged.filter(r => r.flags.includes("passive-check")).length,
    badActivityId: flagged.filter(r => r.flags.includes("bad-activity-id")).length },
  flaggedByGroup: summary,
  groups,
  items: rows
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
console.log(`Wrote ${path.relative(ROOT, OUT)}: ${rows.length} items, ${flagged.length} flagged.`);
for ( const [k, v] of Object.entries(summary) ) console.log(`  ${String(v).padStart(4)}  ${k}`);
