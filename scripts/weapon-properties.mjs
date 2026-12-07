// Neon Odyssey weapon properties (GitHub issue #6, playtest 2026-12-06).
//
// Registers the Outrunner's Handbook properties as dnd5e item properties so they show on weapon sheets and
// can be filtered: Braced, Burst, Close Quarters, Powered, Pummel, Reload, Scatter. The pack weapons carry
// them in system.properties. World copies made before this release are brought up to date by the active GM
// at startup (matched by their compendium source).
//
// Numbers that go with a property (Powered damage, Reload shots, Scatter cone) stay in the weapon's
// description; the full rules text is in the Rules journal, page "Weapon Properties".

const MODULE_ID = "fvtt-neon-odyssey";
const RULES_PAGE = "Compendium.fvtt-neon-odyssey.rules.JournalEntry.NOrulesWeapons00";

export const NO_WEAPON_PROPERTIES = {
  braced: { label: "Braced", abbreviation: "brc" },
  burst: { label: "Burst", abbreviation: "bst" },
  closeQuarters: { label: "Close Quarters", abbreviation: "cq" },
  powered: { label: "Powered", abbreviation: "pwr" },
  pummel: { label: "Pummel", abbreviation: "pml" },
  reload: { label: "Reload", abbreviation: "rld" },
  scatter: { label: "Scatter", abbreviation: "sct" }
};

Hooks.once("init", () => {
  const D = CONFIG.DND5E;
  if ( !D?.itemProperties ) return;
  // Shells are their own ammunition type (Bullets use dnd5e's firearmBullet). Power Cell weapons name a type no
  // consumable has, so an attack doesn't use up a whole cell: their shots are the weapon's uses (Reload property).
  const ammo = D.consumableTypes?.ammo?.subtypes;
  if ( ammo && !ammo.shell ) ammo.shell = "Shells";
  for ( const [key, p] of Object.entries(NO_WEAPON_PROPERTIES) ) {
    D.itemProperties[key] = { ...p, reference: RULES_PAGE };
    D.validProperties?.weapon?.add?.(key);
  }
});

/** Which Neon Odyssey properties a weapon's description names. */
export function propertiesFromText(html) {
  const t = String(html ?? "").replace(/<[^>]+>/g, " ");
  const out = [];
  if ( /\bBraced\b/.test(t) ) out.push("braced");
  if ( /\bBurst\b/.test(t) ) out.push("burst");
  if ( /\bClose Quarters\b/.test(t) ) out.push("closeQuarters");
  if ( /\bPowered\b/.test(t) ) out.push("powered");
  if ( /\bPummel\b/.test(t) ) out.push("pummel");
  if ( /\bReload\b/.test(t) ) out.push("reload");
  if ( /\bScatter\b/.test(t) ) out.push("scatter");
  return out;
}

// World copies of pack weapons (on characters or in the sidebar) made before the properties existed.
Hooks.once("ready", async () => {
  if ( !game.users.activeGM?.isSelf ) return;
  const prefix = `Compendium.${MODULE_ID}.equipment.`;
  const keys = Object.keys(NO_WEAPON_PROPERTIES);
  const fix = async item => {
    if ( item.type !== "weapon" ) return;
    const src = item._stats?.compendiumSource ?? item.flags?.core?.sourceId ?? "";
    if ( !src.startsWith(prefix) ) return;
    const want = propertiesFromText(item.system.description?.value);
    const have = new Set(item.system.properties ?? []);
    if ( want.every(k => have.has(k)) ) return;
    for ( const k of want ) have.add(k);
    await item.update({ "system.properties": [...have].filter(k => !keys.includes(k) || want.includes(k)) });
    return true;
  };
  let n = 0;
  for ( const item of game.items ) if ( await fix(item) ) n++;
  for ( const actor of game.actors ) for ( const item of actor.items ) if ( await fix(item) ) n++;
  if ( n ) console.log(`${MODULE_ID} | added Neon Odyssey weapon properties to ${n} world weapon(s)`);
});
