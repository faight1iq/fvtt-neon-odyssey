// Check that every document ID in packs/_source has the form Foundry requires: exactly 16 letters or digits.
//
//   node tools/check-ids.mjs [pack ...]
//
// Run by `npm run build:packs` before the packs are built (story #49). Foundry validates `_id` fields as a
// DocumentIdField; an ID of another length fails validation when the document loads. The check covers every `_id`
// field at any depth (documents, embedded items and effects, activities, the `effects` lists on activities,
// advancement) and the keys of `system.activities` and `system.advancement`, which must match their `_id`.
// Exits with code 1 and lists each bad ID when it finds one.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ID = /^[A-Za-z0-9]{16}$/;
const KEYED = new Set(["activities", "advancement"]);

export function findBadIds(sourceRoot, packNames) {
  const problems = [];
  const dirs = packNames?.length ? packNames : fs.readdirSync(sourceRoot).filter(n =>
    fs.statSync(path.join(sourceRoot, n)).isDirectory());
  for ( const name of dirs ) {
    const dir = path.join(sourceRoot, name);
    if ( !fs.existsSync(dir) ) continue;
    for ( const entry of fs.readdirSync(dir, { recursive: true }) ) {
      if ( !entry.endsWith(".json") ) continue;
      const file = path.join(dir, entry);
      const walk = (value, where, parentKey) => {
        if ( Array.isArray(value) ) value.forEach((v, i) => walk(v, `${where}[${i}]`, null));
        else if ( value && (typeof value === "object") ) {
          for ( const [k, v] of Object.entries(value) ) {
            if ( (k === "_id") && (typeof v === "string") && !ID.test(v) ) problems.push({ file, where: `${where}._id`, id: v });
            if ( KEYED.has(parentKey) ) {
              if ( !ID.test(k) ) problems.push({ file, where: `${where}.${k} (key)`, id: k });
              else if ( v && (typeof v === "object") && ("_id" in v) && (v._id !== k) ) {
                problems.push({ file, where: `${where}.${k} (key does not match _id ${v._id})`, id: k });
              }
            }
            walk(v, `${where}.${k}`, k);
          }
        }
      };
      walk(JSON.parse(fs.readFileSync(file, "utf8")), "", null);
    }
  }
  return problems;
}

if ( process.argv[1] && (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) ) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const problems = findBadIds(path.join(root, "packs", "_source"), process.argv.slice(2));
  for ( const p of problems ) console.error(`${path.relative(root, p.file)} ${p.where}: "${p.id}"`);
  if ( problems.length ) {
    console.error(`${problems.length} IDs are not 16 letters or digits.`);
    process.exit(1);
  }
  console.log("IDs: all 16 letters or digits.");
}
