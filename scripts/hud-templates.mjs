// Template actors the ship code finds by name in the world (GitHub issue #1, playtest 2026-12-06):
//   - the bridge HUD templates (HUD-*, Station-*), stamped by ship-hud.mjs;
//   - the torpedo actors (M1-00 / M1-03 / M1-07), placed by torpedoes.mjs.
// They ship in the module's Actors compendium, folder "Ship HUD Templates". A world that lacks one
// (a fresh world, or Sqyre) gets it imported by the active GM: at startup, and again right before a
// bridge is built or a torpedo is launched. Imports keep the compendium ids, so every world agrees.

const MODULE_ID = "fvtt-neon-odyssey";
const PACK_ID = `${MODULE_ID}.actors`;
const WORLD_FOLDER = "Neon Odyssey: Ship HUD";

export const HUD_TEMPLATES = [
  "HUD-Component", "HUD-Radar", "HUD-Ship-Display", "HUD-Tempo-Strain",
  "Station-Commander", "Station-Cook", "Station-Copilot", "Station-Deck-Crew", "Station-Engineer",
  "Station-Gunner", "Station-Helmsman", "Station-Medic", "Station-Navigator", "Station-Pilot"
];
export const TORPEDO_TEMPLATES = ["M1-00 Small Torpedo", "M1-03 Medium Torpedo", "M1-07 Large Torpedo"];
export const ALL_TEMPLATES = [...HUD_TEMPLATES, ...TORPEDO_TEMPLATES];

let running = null;

/** Import any of `names` missing from the world (GM only). Returns the names still missing afterwards. */
export async function ensureTemplates(names = ALL_TEMPLATES) {
  const missing = () => names.filter(n => !game.actors.getName(n));
  if ( !missing().length ) return [];
  if ( !game.user.isGM ) return missing();
  while ( running ) await running;
  running = (async () => {
    const want = missing();
    if ( !want.length ) return;
    const pack = game.packs.get(PACK_ID);
    if ( !pack ) return;
    const index = await pack.getIndex();
    let folder = game.folders.find(f => f.type === "Actor" && f.name === WORLD_FOLDER);
    for ( const name of want ) {
      const entry = index.find(e => e.name === name);
      if ( !entry ) continue;
      folder ??= await Folder.create({ name: WORLD_FOLDER, type: "Actor", color: "#0e8a16" });
      const keepId = !game.actors.has(entry._id);
      try {
        await game.actors.importFromCompendium(pack, entry._id, { folder: folder.id }, { keepId });
      } catch ( err ) {
        console.error(`${MODULE_ID} | importing template actor "${name}" failed`, err);
      }
    }
  })();
  try { await running; } finally { running = null; }
  const still = missing();
  if ( still.length ) ui.notifications.warn(`Neon Odyssey: missing template actor(s) ${still.join(", ")}. `
    + `Import them from the module's Actors compendium (folder "Ship HUD Templates").`);
  else console.log(`${MODULE_ID} | imported ship templates into the world folder "${WORLD_FOLDER}"`);
  return still;
}

Hooks.once("ready", () => {
  if ( game.users.activeGM?.isSelf ) ensureTemplates();
});
