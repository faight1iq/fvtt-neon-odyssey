// Unpack the compendium packs to JSON source, or build the packs from that source.
//
//   node tools/pack-source.mjs unpack [--dest <dir>] [pack ...]
//   node tools/pack-source.mjs build [pack ...]
//
// npm scripts: `npm run unpack:packs` and `npm run build:packs`.
// The packs come from the "packs" list in module.json. With no pack names, every pack is processed.
// Source:  packs/_source/<pack>/  (one JSON file per document, compendium folders kept as directories,
//          Adventure contents written to their own files inside the adventure's directory).
// Output:  packs/<pack>/  (LevelDB, as Foundry reads it).
// Foundry must be closed: it locks the LevelDB packs while a world is open.
// build first checks that every ID in the source is 16 letters or digits (tools/check-ids.mjs) and stops if not.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ClassicLevel } from "classic-level";
import { compilePack, extractPack } from "@foundryvtt/foundryvtt-cli";
import { findBadIds } from "./check-ids.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "module.json"), "utf8"));

const args = process.argv.slice(2);
const command = args.shift();
let sourceRoot = path.join(root, "packs", "_source");
const names = [];
for ( let i = 0; i < args.length; i++ ) {
  if ( args[i] === "--dest" ) sourceRoot = path.resolve(args[++i]);
  else names.push(args[i]);
}

const packs = manifest.packs.filter(p => !names.length || names.includes(p.name));
const unknown = names.filter(n => !manifest.packs.some(p => p.name === n));
if ( unknown.length ) {
  console.error(`Not a pack in module.json: ${unknown.join(", ")}`);
  process.exit(1);
}

// Fixed JSON layout so that unchanged documents produce unchanged files.
const jsonOptions = { space: 2 };

// Embedded collections, as the Foundry CLI stores them in LevelDB. A parent record lists the IDs of its embedded
// documents; each embedded document is its own record at !<parent>.<collection>!<parentId>.<id>.
const EMBEDDED = {
  actors: ["items", "effects"], delta: ["items", "effects"], items: ["effects"], journal: ["pages", "categories"],
  tables: ["results"], playlists: ["sounds"], cards: ["cards"], combats: ["combatants", "groups"],
  regions: ["behaviors"], tokens: ["delta"],
  scenes: ["drawings", "tokens", "levels", "lights", "notes", "regions", "sounds", "templates", "tiles", "walls"]
};

// Some parent records list embedded IDs that have no record in the pack (for example item effects that were never
// written). Foundry skips them when it loads the pack, but the CLI stops with an error. This copies the pack to a
// temporary folder, removes those IDs from the copy, and returns the copy's path. The pack itself is not changed.
async function withoutMissingEmbedded(pack, src) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `no-unpack-${pack.name}-`));
  for ( const file of fs.readdirSync(src) ) {
    if ( file !== "LOCK" ) fs.copyFileSync(path.join(src, file), path.join(tmp, file));
  }
  const db = new ClassicLevel(tmp, { keyEncoding: "utf8", valueEncoding: "json", createIfMissing: false });
  await db.open();
  const keys = new Set(await db.keys().all());
  const batch = db.batch();
  const removed = [];
  for await ( const [key, doc] of db.iterator() ) {
    const [, sublevel, id] = key.split("!");
    const collection = sublevel.split(".").at(-1);
    let changed = false;
    for ( const field of EMBEDDED[collection] ?? [] ) {
      const value = doc[field];
      const exists = e => keys.has(`!${sublevel}.${field}!${id}.${e}`);
      if ( Array.isArray(value) ) {
        const kept = value.filter(e => (typeof e !== "string") || exists(e));
        if ( kept.length === value.length ) continue;
        for ( const e of value ) if ( !kept.includes(e) ) removed.push(`${key} ${doc.name ?? ""}: ${field} ${e}`);
        doc[field] = kept;
        changed = true;
      } else if ( (typeof value === "string") && !exists(value) ) {
        removed.push(`${key} ${doc.name ?? ""}: ${field} ${value}`);
        doc[field] = null;
        changed = true;
      }
    }
    if ( changed ) batch.put(key, doc);
  }
  await batch.write();
  await db.close();
  if ( removed.length ) {
    console.warn(`${pack.name}: ${removed.length} embedded IDs have no record in the pack and were left out:`);
    for ( const line of removed ) console.warn(`  ${line}`);
  }
  return tmp;
}

// Put "_key" last in every document and embedded document. Records written by Foundry keep it inside the stored
// data, records written by build:packs do not, and the CLI keeps whatever order it finds. A fixed place makes an
// unpack after a build give the same files.
function keyLast(value) {
  if ( Array.isArray(value) ) value.forEach(keyLast);
  else if ( value && (typeof value === "object") ) {
    for ( const v of Object.values(value) ) keyLast(v);
    if ( "_key" in value ) {
      const key = value._key;
      delete value._key;
      value._key = key;
    }
  }
}

// File and folder names: the first 16 characters of the name (letters and digits, other runs of characters become
// one "_"), then "_" and the document ID. The ID keeps names unique and stable; the short name keeps paths inside
// the Windows 260-character limit (git on Windows cannot add longer paths without core.longpaths).
// The CLI always names an Adventure's own directory <name>_<id> in full.
const NAME_LENGTH = 16;
const MAX_PATH = 240;
const slug = name => String(name ?? "").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, NAME_LENGTH).replace(/^_+|_+$/g, "");
const shortName = doc => (slug(doc.name) ? `${slug(doc.name)}_${doc._id}` : doc._id);

function transformName(doc, { documentType, folder }) {
  // Folders and the Adventure document keep the CLI's own names (_Folder.json, _Adventure.json).
  if ( (documentType === "Folder") || (documentType === "Adventure") ) return undefined;
  return path.join(folder ?? "", `${shortName(doc)}.json`);
}

function checkPathLengths(dir) {
  for ( const entry of fs.readdirSync(dir, { recursive: true }) ) {
    const full = path.join(dir, entry);
    if ( full.length > MAX_PATH ) console.warn(`Path is ${full.length} characters (limit ${MAX_PATH}): ${full}`);
  }
}

async function unpack(pack) {
  const src = path.join(root, pack.path);
  const dest = path.join(sourceRoot, pack.name);
  const copy = await withoutMissingEmbedded(pack, src);
  try {
    await extractPack(copy, dest, {
      clean: true, folders: true, expandAdventures: true, jsonOptions,
      transformEntry: doc => keyLast(doc), transformName, transformFolderName: shortName
    });
  } finally {
    fs.rmSync(copy, { recursive: true, force: true, maxRetries: 10 });
  }
  checkPathLengths(dest);
  console.log(`Unpacked ${pack.name} -> ${path.relative(root, dest)}`);
}

async function build(pack) {
  const src = path.join(sourceRoot, pack.name);
  const dest = path.join(root, pack.path);
  if ( !fs.existsSync(src) ) {
    // A pack with no source folder (for example the empty tables pack) is left as it is.
    console.warn(`Skipped ${pack.name}: no source at ${path.relative(root, src)}`);
    return;
  }
  await compilePack(src, dest, { recursive: true });
  console.log(`Built ${pack.name} -> ${pack.path}`);
}

const action = { unpack, build }[command];
if ( !action ) {
  console.error("Usage: node tools/pack-source.mjs unpack|build [--dest <dir>] [pack ...]");
  process.exit(1);
}

// Before a build, every ID in the source must be 16 letters or digits (tools/check-ids.mjs, story #49). Foundry
// rejects other IDs when it loads the document, so a bad ID stops the build here instead.
if ( command === "build" ) {
  const problems = findBadIds(sourceRoot, packs.map(p => p.name));
  if ( problems.length ) {
    for ( const p of problems ) console.error(`${path.relative(root, p.file)} ${p.where}: "${p.id}"`);
    console.error(`${problems.length} IDs are not 16 letters or digits. Fix them in packs/_source; nothing was built.`);
    process.exit(1);
  }
}

try {
  for ( const pack of packs ) await action(pack);
} catch ( err ) {
  console.error(err.message);
  if ( err.code === "LEVEL_DATABASE_NOT_OPEN" || /lock/i.test(String(err.cause ?? err)) ) {
    console.error("A pack is locked. Close Foundry and run the command again.");
  }
  process.exit(1);
}
