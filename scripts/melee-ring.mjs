// Melee range ring (story #38, from John's 2026-12-13 playtest list).
//
// During a started encounter on a scene that is not a sector map, when the current combatant's token is a
// character a player owns, a ring is drawn around that token showing its melee reach: 5 feet, or 10 feet when
// the actor has an equipped weapon with the Reach property (dnd5e system.properties has "rch").
//
// The ring's edge sits at reach distance from the token's edge, measured in scene grid units. On a square grid it
// is a rounded square, so a Medium token with 5 ft reach covers exactly the 8 adjacent squares (and a Large token
// the squares around its 2x2 footprint). On hex grids and gridless scenes it is a circle.
//
// The ring is a PIXI graphic in the token layer, below the token objects. It is drawn by every client from the
// combat state; it is not a document and never changes the scene. It follows the token while it moves (the
// refreshToken hook) and is redrawn on turn and round changes, combat start and end, equipment changes, and canvas
// changes. A client setting turns it off.

import { MODULE_ID, isSectorScene } from "./ship-state.mjs";

const SETTING = "meleeRing";
const REACH_BASE = 5;
const REACH_LONG = 10;

let ring = null;

const enabled = () => {
  try { return game.settings.get(MODULE_ID, SETTING); } catch { return true; }
};

/** The token object of the current combatant, when the ring should be shown for it; otherwise null. */
function activeToken() {
  if ( !enabled() || !canvas?.ready || !canvas.scene ) return null;
  if ( isSectorScene(canvas.scene) ) return null;
  const combat = game.combat;
  if ( !combat?.started ) return null;
  const combatant = combat.combatant;
  const doc = combatant?.token;
  if ( !doc || (doc.parent?.id !== canvas.scene.id) ) return null;
  const actor = combatant.actor;
  if ( !actor || (actor.type !== "character") || !actor.hasPlayerOwner ) return null;
  return doc.object ?? null;
}

/** Melee reach in feet: 10 with an equipped Reach weapon, otherwise 5. */
function reachOf(actor) {
  const long = actor.items.some(i => (i.type === "weapon") && i.system?.equipped
    && (i.system.properties?.has?.("rch") ?? false));
  return long ? REACH_LONG : REACH_BASE;
}

/** The ring graphic, created in the token layer below the token objects when missing. */
function ringGraphic() {
  if ( ring && !ring.destroyed && ring.parent ) return ring;
  const layer = canvas.tokens;
  if ( !layer ) return null;
  ring = new PIXI.Graphics();
  ring.eventMode = "none";
  layer.addChildAt(ring, 0);
  return ring;
}

function removeRing() {
  if ( ring && !ring.destroyed ) ring.destroy();
  ring = null;
}

/** Draw, move or hide the ring to match the current combat state. */
function refresh() {
  const token = activeToken();
  if ( !token ) {
    if ( ring && !ring.destroyed ) ring.clear();
    return;
  }
  const g = ringGraphic();
  if ( !g ) return;
  g.clear();
  g.visible = token.visible;
  if ( !token.visible ) return;

  const grid = canvas.grid;
  const reachPx = (reachOf(token.actor) / grid.distance) * grid.size;
  const w = token.w;
  const h = token.h;
  const cx = token.x + (w / 2);
  const cy = token.y + (h / 2);
  const outer = Math.max(2, grid.size / 25);
  const inner = Math.max(1, grid.size / 50);

  const shape = () => {
    if ( grid.isSquare ) {
      const x = token.x - reachPx;
      const y = token.y - reachPx;
      g.drawRoundedRect(x, y, w + (2 * reachPx), h + (2 * reachPx), grid.size / 6);
    } else {
      g.drawCircle(cx, cy, (Math.max(w, h) / 2) + reachPx);
    }
  };
  // A dark wide stroke under a light thin stroke, so the ring reads on both dark and light maps.
  g.lineStyle({ width: outer, color: 0x000000, alpha: 0.45, alignment: 0.5 });
  shape();
  g.lineStyle({ width: inner, color: 0x7ff6ff, alpha: 0.85, alignment: 0.5 });
  shape();
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING, {
    name: "Melee range ring",
    hint: "In a ground encounter, show a ring around the active player character marking its melee reach (5 ft, or 10 ft with an equipped Reach weapon).",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => refresh()
  });
});

Hooks.on("canvasTearDown", () => removeRing());
Hooks.on("canvasReady", () => { removeRing(); refresh(); });
Hooks.on("combatStart", () => refresh());
Hooks.on("updateCombat", () => refresh());
Hooks.on("deleteCombat", () => refresh());
Hooks.on("createCombatant", () => refresh());
Hooks.on("deleteCombatant", () => refresh());
Hooks.on("updateCombatant", () => refresh());

// Follow the token while it moves or animates, and react to size and visibility changes.
Hooks.on("refreshToken", token => {
  const combatant = game.combat?.combatant;
  if ( combatant && (combatant.tokenId === token.document.id) ) refresh();
});

// An equipped Reach weapon changes the reach.
const onItem = item => {
  const actor = item?.parent;
  if ( actor && (game.combat?.combatant?.actor === actor) ) refresh();
};
Hooks.on("updateItem", onItem);
Hooks.on("createItem", onItem);
Hooks.on("deleteItem", onItem);
