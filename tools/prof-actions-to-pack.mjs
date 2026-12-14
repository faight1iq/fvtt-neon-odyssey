// Writes the Proficiency Actions (scripts/proficiency-actions.mjs) into the Crew Role items in
// packs/_source/class-features: one Bonus Action activity per action, its cost flag (no Tempo; prof: <id>),
// and a "Proficiency Actions" table at the end of the item's description. Idempotent: activities whose id starts
// with "NOpa" and the table are replaced on every run. Run with: node tools/prof-actions-to-pack.mjs
// Then rebuild the pack: node tools/pack-source.mjs build class-features
import fs from "node:fs";
import path from "node:path";
import { PROF_ACTIONS, PROF_SKILL_LABELS, PROF_ITEM_ROLE } from "../scripts/proficiency-actions.mjs";

const DIR = "packs/_source/class-features/Crew_Roles_axxVfak5NalBUGhk";
const MODULE_ID = "fvtt-neon-odyssey";
const START = "<!-- proficiency-actions -->";
const END = "<!-- /proficiency-actions -->";
/** Bump when the Crew Role items change, so copies already on actors are refreshed. Same value as ROLE_VERSION in scripts/crew-stations.mjs. */
const ROLE_VERSION = 3;
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function activity(a, img, sort) {
  const skill = PROF_SKILL_LABELS[a.skill] ?? a.skill;
  return {
    _id: a.id, type: "utility", name: a.name, sort,
    activation: { type: "bonus", value: 1, override: false },
    description: { chatFlavor: `<strong>Proficiency Action (${esc(skill)}), bonus action, no Tempo.</strong> ${esc(skill)} check against the ship's Tempo (minimum 8). On a success: ${esc(a.text)} On a failure, only the Bonus Action is spent.` },
    img,
    consumption: { scaling: { allowed: false }, spellSlot: true, targets: [] },
    duration: { units: "inst", concentration: false, override: false },
    effects: [], flags: { [MODULE_ID]: { profAction: a.id } },
    range: { units: "self", override: false },
    target: { template: { contiguous: false, stationary: false, units: "ft" }, affects: { choice: false }, override: false, prompt: true },
    uses: { spent: 0, recovery: [] },
    visibility: { level: {}, requireAttunement: false, requireIdentification: false, requireMagic: false },
    roll: { prompt: false, visible: false }
  };
}

function table(actions, deck) {
  const rows = actions.map(a => `<tr><td>${esc(PROF_SKILL_LABELS[a.skill] ?? a.skill)}</td><td><strong>${esc(a.name)}</strong></td><td>${a.flavor ? `<em>${esc(a.flavor)}</em> ` : ""}${esc(a.text)}</td></tr>`).join("");
  return `${START}<h3>${deck ? "Deck Hand Proficiency Actions" : "Proficiency Actions"}</h3>`
    + `<p>A player character proficient in one of these skills or tools can use its action while crewing this station${deck ? " as a Deck Hand (Any Station alone)" : ""}. `
    + `Bonus Action, no Tempo: an ability check with that skill against the ship's current Tempo (minimum 8). On a success the ship gains the listed Tempo and the effect happens; on a failure only the Bonus Action is spent.</p>`
    + `<table><thead><tr><th>Skill</th><th>Action</th><th>Effect</th></tr></thead><tbody>${rows}</tbody></table>${END}`;
}

for ( const file of fs.readdirSync(DIR).filter(f => f.startsWith("Crew_Role_")) ) {
  const p = path.join(DIR, file);
  const raw = fs.readFileSync(p, "utf8");
  const doc = JSON.parse(raw);
  const role = doc.flags?.[MODULE_ID]?.crewRole;
  const mine = PROF_ACTIONS.filter(a => (PROF_ITEM_ROLE[a.role] ?? a.role) === role);
  const acts = doc.system.activities;
  const costs = doc.flags[MODULE_ID].costs ??= {};
  for ( const id of Object.keys(acts) ) if ( id.startsWith("NOpa") ) { delete acts[id]; delete costs[id]; }
  let desc = doc.system.description.value;
  const i = desc.indexOf(START);
  if ( i >= 0 ) desc = desc.slice(0, i) + desc.slice(desc.indexOf(END) + END.length);
  if ( mine.length ) {
    let sort = 200000;
    for ( const a of [...mine].sort((x, y) => (PROF_SKILL_LABELS[x.skill]).localeCompare(PROF_SKILL_LABELS[y.skill])) ) {
      acts[a.id] = activity(a, doc.img, sort += 1000);
      costs[a.id] = { tempo: 0, prof: a.id };
    }
    desc += table(mine, role === "any");
  }
  doc.system.description.value = desc;
  // Copies on actors older than this are replaced when the crew is reconciled (scripts/crew-stations.mjs).
  doc.flags[MODULE_ID].roleVersion = ROLE_VERSION;
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
  console.log(`${doc.name}: ${mine.length} Proficiency Actions`);
}
