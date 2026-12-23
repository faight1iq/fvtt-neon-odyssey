// Neon Odyssey: a journal note above each crew card on a bridge HUD (John, 2026-12-23).
//
// Each crew card (a Station-* token the HUD stamps) gets a "?" note in its title row, just left of the token. Clicking it opens that
// station's page of the "Bridge Stations" journal, which lists what the station can do (built from the Crew Role
// items by tools/station-journal.mjs). The journal is imported from the module's rules pack into the world, readable
// by every player, and refreshed when the module's copy changes.
//
// Notes follow the cards: syncStationNotes(scene) adds missing notes, moves notes whose card moved, and removes notes
// whose card is gone. The HUD calls it after a build or teardown; on ready the GM runs it on every bridge scene, so
// bridges built before this existed get their notes too.

const MODULE_ID = "fvtt-neon-odyssey";
const PACK_ID = `${MODULE_ID}.rules`;
const ENTRY_ID = "NOjrnBridgeStn01";
/** Card layout from ship-hud.mjs: a 450 x 500 card with its 100 x 100 Station-* token at the top-right corner. */
const CARD_W = 450, TOKEN_W = 100;
const ICON = `modules/${MODULE_ID}/assets/icons/station-help.svg`;

const isGM = () => game.users.activeGM?.isSelf;

/** Station key for a Station-* actor name: "Station-Deck-Crew" uses the Any Station page. */
function stationKey(name) {
  if ( !name?.startsWith("Station-") ) return null;
  const key = name.slice("Station-".length).toLowerCase();
  return key === "deck-crew" ? "any" : key;
}

/** The world copy of the Bridge Stations journal, imported or refreshed from the module's pack when needed. */
export async function ensureStationJournal() {
  const pack = game.packs.get(PACK_ID);
  if ( !pack ) return null;
  const source = await pack.getDocument(ENTRY_ID);
  if ( !source ) return null;
  const version = source.getFlag(MODULE_ID, "stationJournal");
  let entry = game.journal.find(j => j.getFlag(MODULE_ID, "stationJournal") !== undefined) ?? game.journal.get(ENTRY_ID);
  if ( !entry ) {
    entry = await game.journal.importFromCompendium(pack, ENTRY_ID, { ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER } }, { keepId: true });
    return entry;
  }
  if ( entry.getFlag(MODULE_ID, "stationJournal") !== version ) {
    // Same page ids, so the notes keep pointing at the right pages.
    await entry.deleteEmbeddedDocuments("JournalEntryPage", entry.pages.map(p => p.id));
    await entry.createEmbeddedDocuments("JournalEntryPage", source.pages.map(p => p.toObject()), { keepId: true });
    await entry.update({ [`flags.${MODULE_ID}.stationJournal`]: version });
  }
  if ( (entry.ownership.default ?? 0) < CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER ) {
    await entry.update({ "ownership.default": CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER });
  }
  return entry;
}

/** Where a crew card's note goes. A card built with the compact title row has room just left of its token
 *  (card x 292 to 350, title row centered at y 65); an older card gets the note centered in the gap above it. */
function notePlace(scene, tok) {
  const k = (tok.width * scene.grid.size) / TOKEN_W;
  const left = tok.x - (CARD_W - TOKEN_W) * k;
  if ( tok.getFlag(MODULE_ID, "compactTitle") ) {
    return { x: Math.round(left + 321 * k), y: Math.round(tok.y + 65 * k), iconSize: Math.max(32, Math.round(46 * k)),
      fontSize: Math.max(16, Math.round(24 * k)) };
  }
  return { x: Math.round(left + (CARD_W / 2) * k), y: Math.round(tok.y - 45 * k), iconSize: Math.max(32, Math.round(70 * k)),
    fontSize: Math.max(16, Math.round(28 * k)) };
}

/** Add, move or remove the station notes on one bridge scene so there is one above each crew card. */
export async function syncStationNotes(scene) {
  if ( !isGM() || !scene ) return;
  const cards = scene.tokens.filter(t => t.getFlag(MODULE_ID, "hudBuilt") && stationKey(t.actor?.name));
  const notes = scene.notes.filter(n => n.getFlag(MODULE_ID, "stationNote"));
  const gone = notes.filter(n => !cards.some(t => t.id === n.getFlag(MODULE_ID, "stationNote"))).map(n => n.id);
  if ( gone.length ) await scene.deleteEmbeddedDocuments("Note", gone);
  if ( !cards.length ) return;
  const entry = await ensureStationJournal();
  if ( !entry ) return;
  const create = [], update = [];
  for ( const tok of cards ) {
    const key = stationKey(tok.actor.name);
    const page = entry.pages.find(p => p.getFlag(MODULE_ID, "station") === key);
    if ( !page ) continue;
    const place = notePlace(scene, tok);
    const note = notes.find(n => n.getFlag(MODULE_ID, "stationNote") === tok.id);
    if ( note ) {
      if ( (note.x !== place.x) || (note.y !== place.y) || (note.iconSize !== place.iconSize) || (note.pageId !== page.id)
        || (note.entryId !== entry.id) || (note.texture.src !== ICON) ) {
        update.push({ _id: note.id, ...place, entryId: entry.id, pageId: page.id, texture: { src: ICON, tint: "#ffffff" } });
      }
      continue;
    }
    create.push({
      ...place, entryId: entry.id, pageId: page.id, global: true,
      texture: { src: ICON, tint: "#ffffff" },
      text: `${page.name}: what you can do`, textAnchor: CONST.TEXT_ANCHOR_POINTS.TOP, textColor: "#ffffff",
      flags: { [MODULE_ID]: { stationNote: tok.id, hudBuilt: true } }
    });
  }
  if ( update.length ) await scene.updateEmbeddedDocuments("Note", update);
  if ( create.length ) await scene.createEmbeddedDocuments("Note", create);
}

Hooks.once("ready", async () => {
  const mod = game.modules.get(MODULE_ID);
  mod.stationNotes = { ensureStationJournal, syncStationNotes };
  if ( !isGM() ) return;
  try {
    await ensureStationJournal();
    for ( const scene of game.scenes.filter(s => s.tokens.some(t => t.getFlag(MODULE_ID, "hudBuilt") && stationKey(t.actor?.name))) ) {
      await syncStationNotes(scene);
    }
  } catch ( err ) { console.error(`${MODULE_ID} | station notes`, err); }
});

// Map notes are only drawn for players who have the notes display turned on. On a scene with station notes, turn it on
// for this client so the notes show without anyone hunting for the toggle.
Hooks.on("canvasReady", canvas => {
  if ( !canvas.scene?.notes.some(n => n.getFlag(MODULE_ID, "stationNote")) ) return;
  const setting = foundry.canvas.layers.NotesLayer.TOGGLE_SETTING;
  if ( !game.settings.get("core", setting) ) game.settings.set("core", setting, true);
});

// A single click opens a station note. Map notes normally need a double-click, and a player's single click is refused
// (it needs control of the note). The GM on the Notes layer keeps the normal click, to select and move notes.
Hooks.once("init", () => {
  const Note = foundry.canvas.placeables.Note;
  const isStation = note => note.document.getFlag(MODULE_ID, "stationNote") && !(game.user.isGM && note.layer.active);
  const create = Note.prototype._createInteractionManager;
  Note.prototype._createInteractionManager = function() {
    const mgr = create.call(this);
    const can = mgr.permissions.clickLeft, click = mgr.callbacks.clickLeft;
    mgr.permissions.clickLeft = function(user, event) { return isStation(this) || can.call(this, user, event); };
    mgr.callbacks.clickLeft = function(event) { return isStation(this) ? this._onClickLeft2(event) : click.call(this, event); };
    return mgr;
  };
});

// A crew card that moves takes its note with it.
Hooks.on("updateToken", (tok, changes) => {
  if ( !isGM() || !(("x" in changes) || ("y" in changes) || ("width" in changes)) ) return;
  if ( !tok.getFlag(MODULE_ID, "hudBuilt") || !stationKey(tok.actor?.name) ) return;
  syncStationNotes(tok.parent);
});
