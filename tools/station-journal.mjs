// Writes the "Bridge Stations" journal (packs/_source/rules) from the Crew Role items in packs/_source/class-features:
// one page per bridge station, holding that station's actions and Proficiency Actions as the Crew Role item lists
// them. The bridge HUD pins a note above each crew card that opens its station's page (scripts/station-notes.mjs).
// Pilot and Copilot combine two roles; Deck Crew uses the Any Station actions. Every page links to Any Station,
// since every station can use those too.
// Run after the Crew Role items change (for example after tools/prof-actions-to-pack.mjs):
//   node tools/station-journal.mjs && node tools/pack-source.mjs build rules
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROLE_DIR = "packs/_source/class-features/Crew_Roles_axxVfak5NalBUGhk";
const OUT = "packs/_source/rules/Bridge_Stations_NOjrnBridgeStn01.json";
const MODULE_ID = "fvtt-neon-odyssey";
const ENTRY_ID = "NOjrnBridgeStn01";

/** Page order, id and the Crew Role items each page shows. The key is the role key the HUD uses for the card. */
const PAGES = [
  { key: "commander", name: "Commander", id: "NOpgStnCommand01", roles: ["Commander"] },
  { key: "pilot", name: "Pilot", id: "NOpgStnPilot0001", roles: ["Helmsman", "Gunner"],
    intro: "The Pilot station combines the Helmsman and the Gunner. One character crews it and can use the actions of both." },
  { key: "copilot", name: "Copilot", id: "NOpgStnCopilot01", roles: ["Helmsman", "Navigator"],
    intro: "The Copilot station combines the Helmsman and the Navigator. One character crews it and can use the actions of both." },
  { key: "helmsman", name: "Helmsman", id: "NOpgStnHelmsman1", roles: ["Helmsman"] },
  { key: "navigator", name: "Navigator", id: "NOpgStnNavigat01", roles: ["Navigator"] },
  { key: "engineer", name: "Engineer", id: "NOpgStnEngineer1", roles: ["Engineer"] },
  { key: "gunner", name: "Gunner", id: "NOpgStnGunner001", roles: ["Gunner"] },
  { key: "medic", name: "Medic", id: "NOpgStnMedic0001", roles: ["Medic"] },
  { key: "cook", name: "Cook", id: "NOpgStnCook00001", roles: ["Cook"] },
  { key: "any", name: "Any Station", id: "NOpgStnAnyStat01", roles: ["Any Station"],
    intro: "Every station can use these actions, and the Deck Crew uses them alone." }
];
const ANY_ID = "NOpgStnAnyStat01";

const items = Object.fromEntries(fs.readdirSync(ROLE_DIR).filter(f => f.endsWith(".json") && !f.startsWith("_"))
  .map(f => JSON.parse(fs.readFileSync(path.join(ROLE_DIR, f), "utf8")))
  .filter(d => d.name?.startsWith("Crew Role: "))
  .map(d => [d.name.slice("Crew Role: ".length), d]));

/** The Crew Role description without generator markers. */
const body = role => {
  const d = items[role];
  if ( !d ) throw new Error(`No Crew Role item named "Crew Role: ${role}" in ${ROLE_DIR}`);
  return d.system.description.value.replace(/<!--[\s\S]*?-->/g, "").trim();
};

const stamp = { compendiumSource: null, duplicateSource: null, exportSource: null, coreVersion: "13.351", systemId: "dnd5e",
  systemVersion: "5.3.3", createdTime: 1798070400000, modifiedTime: 1798070400000, lastModifiedBy: null };

const pages = PAGES.map((p, i) => {
  const parts = [];
  if ( p.intro ) parts.push(`<p>${p.intro}</p>`);
  if ( p.key !== "any" ) parts.push(`<p>Every station can also use the @UUID[.${ANY_ID}]{Any Station} actions, such as Gain Tempo and Correct.</p>`);
  for ( const role of p.roles ) {
    if ( p.roles.length > 1 ) parts.push(`<h2>${role}</h2>`);
    parts.push(body(role));
  }
  return {
    _id: p.id, name: p.name, type: "text", sort: (i + 1) * 100000,
    title: { show: true, level: 1 }, system: {}, image: {}, video: { controls: true, volume: 0.5 }, src: null, category: null,
    text: { format: 1, content: parts.join("\n") },
    ownership: { default: -1 }, flags: { [MODULE_ID]: { station: p.key } }, _stats: { ...stamp },
    _key: `!journal.pages!${ENTRY_ID}.${p.id}`
  };
});

// The version lets worlds that already imported the journal see that it changed.
const version = crypto.createHash("sha1").update(JSON.stringify(pages.map(p => [p.name, p.text.content]))).digest("hex").slice(0, 12);
const entry = {
  name: "Bridge Stations", _id: ENTRY_ID, folder: null, categories: [], sort: 0,
  ownership: { default: 2 },
  flags: { [MODULE_ID]: { stationJournal: version } },
  pages, _stats: { ...stamp }, _key: `!journal!${ENTRY_ID}`
};
fs.writeFileSync(OUT, `${JSON.stringify(entry, null, 2)}\n`);
console.log(`${OUT}: ${pages.length} pages, version ${version}`);
