// Asteroid drift engine for sector maps (John, 2026-12-06).
//
//  * Each asteroid is a token showing a heading arrow, with a spinning asteroid tile attached by Token Attacher
//    (Tile Scroll "rotate" does the spin). Asteroids are never in the turn order.
//  * The token's facing (its rotation) is the asteroid's direction; its speed is a whole number of hexes per round
//    (it starts by size: Small 5, Medium 3, Large 2, Whoa! 1 — smaller rocks are faster),
//    stored on the token: flags.fvtt-neon-odyssey.asteroid = { px, py, speed, size, tileId } (px/py: exact centre).
//    Turn a token to change where it goes; api.asteroids.setSpeed() changes how fast.
//  * An "Asteroid Belt" token is the combatant. On its turn every asteroid moves, then the turn passes on.
//      - One hex at a time, fastest first: tick 1 the 5s move, tick 2 the 5s and 4s, ... until all have moved
//        their speed. Each move is one hex along its facing; the rock sits on that hex's centre.
//      - Into another asteroid's hex: it stops short and the two bounce like billiard balls (equal masses), which
//        turns both tokens. Both then move at half the sum of their two speeds, rounded down, minimum 1.
//      - Into a ship's hex: it stops short, deals its Strain (chat card; the pilot may react, DC 14, to halve),
//        and bounces off the ship (it turns; its speed is unchanged).
//      - Off the edge of the map: it comes back in on the opposite side.
//  * The token's name shows its size and speed on hover, e.g. "Asteroid (Large) · speed 2".
//
//  API (GM): game.modules.get("fvtt-neon-odyssey").api.asteroids
//    .setup({ scene, count })        scatter `count` asteroids at random (default 18) and add the belt token
//    .addBelt(scene)                 put the Asteroid Belt token on the scene (hidden, top-left corner)
//    .spawn({ scene, x, y, rotation, speed, size })   one asteroid; size small | medium | large | whoa (default rolled)
//    .spawnIncoming({ scene, ship })  the Cinder Drift rule: 4 hexes from the ship in a random direction,
//                                     pointed at the ship, size rolled on a d10, speed by size
//    .stepAll(scene) / .step(token)  move the whole belt / one asteroid now
//    .setSpeed(token, n)             whole hexes per round
//    .clear(scene)                   remove every asteroid and its tile (not the belt token)
//    .migrate(scene)                 convert asteroids made by the earlier version

const MOD = "fvtt-neon-odyssey";
const FLAG = "asteroid";
const BELT = "asteroidBelt";
const ART = `modules/${MOD}/assets/tiles/asteroids`;
const IMAGES = [1, 2, 3, 4, 5, 6, 7].map(n => `${ART}/asteroid-a${n}.webp`);
const ARROW = `${ART}/heading-arrow.webp`;
const BELT_IMG = `${ART}/asteroid-a2.webp`;
// Smaller rocks start faster (John): speed in whole hexes per round. Visible size of the rock in hexes; the tile is 1.5 times larger because the image is padded for the spin.
const SIZES = {
  small:  { label: "Small",  actor: "Asteroid (Small)",  speed: 5, rock: 0.65, strain: "1d6",     spin: 3 },
  medium: { label: "Medium", actor: "Asteroid (Medium)", speed: 3, rock: 0.9,  strain: "2d6",     spin: 2 },
  large:  { label: "Large",  actor: "Asteroid (Large)",  speed: 2, rock: 1.25, strain: "3d6",     spin: 1.5 },
  whoa:   { label: "Whoa!",  actor: "Asteroid (Whoa!)",  speed: 1, rock: 2.0,  strain: "4d6 + 2", spin: 1 }
};
const PAD = 1.5;
const ADVANCE_MS = 1500;

const isGM = () => game.user === game.users.activeGM;
const dataOf = t => t?.getFlag?.(MOD, FLAG) ?? null;
const isBelt = t => !!t?.getFlag?.(MOD, BELT);
const len = (x, y) => Math.hypot(x, y);
const rad = deg => (deg * Math.PI) / 180;
// Foundry rotation: 0 = image pointing up, clockwise in degrees. Screen y points down.
const dirOf = rot => ({ x: Math.sin(rad(rot)), y: -Math.cos(rad(rot)) });
const rotOf = (x, y) => ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;

function rollSize() {
  const d = Math.ceil(Math.random() * 10);
  return d <= 4 ? "small" : d <= 7 ? "medium" : d <= 9 ? "large" : "whoa";
}
function hexKey(scene, x, y) {
  const o = scene.grid.getOffset({ x, y });
  return `${o.i},${o.j}`;
}
function hexCenter(scene, x, y) {
  return scene.grid.getCenterPoint(scene.grid.getOffset({ x, y }));
}
// The scene has no padding, so a hex cut in half by the map edge can't hold a token (Foundry refuses the move
// and the rock sticks). Pull the point inside so it snaps to a whole hex on the map.
function fitHex(scene, x, y) {
  const r = scene.dimensions.sceneRect, hx = scene.grid.sizeX / 2 + 1, hy = scene.grid.sizeY / 2 + 1;
  const cx = Math.min(Math.max(x, r.x + hx), r.x + r.width - hx);
  let cy = Math.min(Math.max(y, r.y + hy), r.y + r.height - hy), px = cx;
  for ( let n = 0; n < 4; n++ ) {   // still a cut hex: walk toward the middle of the map until it's whole
    const c = hexCenter(scene, px, cy);
    if ( wholeHex(scene, c) ) return c;
    const mx = r.x + r.width / 2, my = r.y + r.height / 2, d = len(mx - px, my - cy) || 1;
    px += (mx - px) / d * scene.grid.size / 2; cy += (my - cy) / d * scene.grid.size / 2;
  }
  return hexCenter(scene, px, cy);
}
// A whole hex: the token fits inside the map (the scene has no padding, so edge hexes cut in half don't count).
function wholeHex(scene, c) {
  const r = scene.dimensions.sceneRect, hx = scene.grid.sizeX / 2 - 0.5, hy = scene.grid.sizeY / 2 - 0.5;
  return c.x - hx >= r.x && c.x + hx <= r.x + r.width && c.y - hy >= r.y && c.y + hy <= r.y + r.height;
}
// The next whole hex along a heading. Cut edge hexes are skipped, and running off one side wraps to the other.
// (The earlier version pulled a point in a cut hex back inside, which snapped it to the hex it came from:
// rocks one hex in from the edge stuck there. John, 2026-12-06.)
function nextHex(scene, from, dir) {
  const grid = scene.grid.size, k0 = hexKey(scene, from.x, from.y);
  for ( let n = 1; n <= 4; n++ ) {
    const w = wrap(scene, from.x + dir.x * grid * n, from.y + dir.y * grid * n);
    const c = hexCenter(scene, w.x, w.y);
    if ( wholeHex(scene, c) && hexKey(scene, c.x, c.y) !== k0 ) return c;
  }
  return null;
}
function wrap(scene, x, y) {
  const r = scene.dimensions.sceneRect;
  return { x: ((x - r.x) % r.width + r.width) % r.width + r.x, y: ((y - r.y) % r.height + r.height) % r.height + r.y };
}
function topLeft(scene, doc, cx, cy) {
  return { x: Math.round(cx - (doc.width * scene.grid.sizeX) / 2), y: Math.round(cy - (doc.height * scene.grid.sizeY) / 2) };
}
function centerOf(scene, t) {
  return { x: t.x + (t.width * scene.grid.sizeX) / 2, y: t.y + (t.height * scene.grid.sizeY) / 2 };
}
const nameFor = (size, speed) => `Asteroid (${SIZES[size].label}) · speed ${speed}`;

function asteroidsOn(scene) { return scene.tokens.filter(t => dataOf(t)); }
function shipsOn(scene) { return scene.tokens.filter(t => !dataOf(t) && !isBelt(t) && t.actor?.type === "vehicle"); }
function tokenHexes(scene, t) {
  if ( typeof t.getOccupiedGridSpaceOffsets === "function" ) return new Set(t.getOccupiedGridSpaceOffsets().map(o => `${o.i},${o.j}`));
  const c = centerOf(scene, t);
  return new Set([hexKey(scene, c.x, c.y)]);
}
// Asteroids live on hex centres (John, 2026-12-06): the location is the centre of the hex the token is in.
// A GM drag to another hex simply becomes the new location.
function posOf(scene, t) {
  const c = centerOf(scene, t);
  return hexCenter(scene, c.x, c.y);
}

// ---------------------------------------------------------------- movement

const TICK_MS = 450;   // pause between one-hex ticks so each move animates before the next

// Working copy of every rock for one belt turn: { doc, c (hex centre), rot, d (flag data), moved, jumped }.
function stateOf(scene, ids) {
  const st = new Map();
  for ( const t of asteroidsOn(scene) ) {
    st.set(t.id, { doc: t, c: posOf(scene, t), rot: t.rotation, d: foundry.utils.deepClone(dataOf(t)), moved: false, jumped: false });
  }
  return st;
}

// One rock moves one hex along its heading.
async function moveOne(scene, st, r, ships) {
  const grid = scene.grid.size;
  const dir = dirOf(r.rot);
  const to = nextHex(scene, r.c, dir);
  if ( !to ) return;
  const key = hexKey(scene, to.x, to.y);

  const other = [...st.values()].find(o => o !== r && hexKey(scene, o.c.x, o.c.y) === key);
  if ( other ) {
    // Billiard bounce (equal masses): swap the velocity parts along the line between the centres.
    let nx = other.c.x - r.c.x, ny = other.c.y - r.c.y;
    const nl = len(nx, ny) || 1; nx /= nl; ny /= nl;
    const od = dirOf(other.rot);
    const va = { x: dir.x * r.d.speed, y: dir.y * r.d.speed }, vb = { x: od.x * other.d.speed, y: od.y * other.d.speed };
    const rel = (va.x - vb.x) * nx + (va.y - vb.y) * ny;
    let ax = va.x - rel * nx, ay = va.y - rel * ny, bx = vb.x + rel * nx, by = vb.y + rel * ny;
    if ( len(ax, ay) < 0.01 ) { ax = -nx; ay = -ny; }
    if ( len(bx, by) < 0.01 ) { bx = nx; by = ny; }
    // John: add the two speeds, each gets half, rounded down, minimum 1.
    const share = Math.max(1, Math.floor((r.d.speed + other.d.speed) / 2));
    r.d.speed = share; other.d.speed = share;
    r.rot = rotOf(ax, ay); other.rot = rotOf(bx, by);
    r.moved = other.moved = true;
    return;
  }
  const ship = ships.find(s => s.hexes.has(key));
  if ( ship ) {
    const c = centerOf(scene, ship.doc);
    let nx = c.x - r.c.x, ny = c.y - r.c.y;
    const nl = len(nx, ny) || 1; nx /= nl; ny /= nl;
    const dot = dir.x * nx + dir.y * ny;
    r.rot = rotOf(dir.x - 2 * dot * nx, dir.y - 2 * dot * ny);
    r.moved = true;
    await impactCard(ship.doc, r.d.size);
    return;
  }
  r.jumped = r.jumped || len(to.x - r.c.x, to.y - r.c.y) > grid * 1.5;   // wrapped across the map
  r.c = to; r.moved = true;
}

// Write this tick's changes to the tokens: one batch that animates, one (wrapped rocks) that doesn't.
async function flush(scene, st) {
  const slide = [], jump = [];
  for ( const r of st.values() ) {
    if ( !r.moved ) continue;
    r.d.px = r.c.x; r.d.py = r.c.y;
    const tl = topLeft(scene, r.doc, r.c.x, r.c.y);
    (r.jumped ? jump : slide).push({ _id: r.doc.id, x: tl.x, y: tl.y, rotation: r.rot, name: nameFor(r.d.size, r.d.speed),
      [`flags.${MOD}.${FLAG}`]: r.d });
    r.moved = r.jumped = false;
  }
  if ( slide.length ) await scene.updateEmbeddedDocuments("Token", slide);
  if ( jump.length ) await scene.updateEmbeddedDocuments("Token", jump, { animate: false });
  return slide.length + jump.length;
}

// John: the belt moves one hex at a time, fastest first. With a top speed of 5: tick 1 the 5s move one hex,
// tick 2 the 5s and 4s, tick 3 the 5s, 4s and 3s, and so on, so every rock moves its speed in hexes.
// A rock's speed is checked each tick, so a bounce that slows it also cuts its remaining moves.
async function runTicks(scene, only) {
  const st = stateOf(scene);
  const movers = [...st.values()].filter(r => !only || only.has(r.doc.id));
  const top = Math.max(0, ...movers.map(r => r.d.speed || 0));
  const ships = shipsOn(scene).map(s => ({ doc: s, hexes: tokenHexes(scene, s) }));
  for ( let tick = 1; tick <= top; tick++ ) {
    const need = top - tick + 1;
    const now = movers.filter(r => r.d.speed >= need).sort(() => Math.random() - 0.5);
    for ( const r of now ) await moveOne(scene, st, r, ships);
    if ( await flush(scene, st) ) await new Promise(res => setTimeout(res, TICK_MS));
  }
}

async function step(t) { return runTicks(t.parent, new Set([t.id])); }

async function stepAll(scene = canvas.scene) { return runTicks(scene); }

async function impactCard(ship, size, shipMoved = false) {
  const s = SIZES[size];
  const roll = await new Roll(s.strain).evaluate();
  const head = shipMoved ? `${ship.name} flies into a ${s.label} asteroid!` : `${s.label} asteroid hits ${ship.name}!`;
  await roll.toMessage({
    speaker: { alias: "Asteroid Belt" },
    flavor: `<strong>${head}</strong> ${roll.total} Strain. `
      + `The pilot can react (DC 14 piloting check) to halve it. The asteroid bounces off.`
  });
}

// ---------------------------------------------------------------- creation

function actorFor(size) {
  const name = SIZES[size].actor;
  return game.actors.find(a => a.name === name && a.folder?.name?.startsWith?.("5LGT-2")) ?? game.actors.find(a => a.name === name);
}

async function attachTile(scene, td, tile) {
  if ( !window.tokenAttacher || scene !== canvas.scene ) return;
  const tObj = canvas.tokens.get(td.id), tileObj = canvas.tiles.get(tile.id);
  if ( tObj && tileObj ) await window.tokenAttacher.attachElementsToToken([tileObj], tObj, true);
  await keepTileUnder(scene, [tile.id]);
}

// Token Attacher records the tile at elevation 1, which draws the rock over the heading arrow.
// Pin attached tiles to elevation 0 so the token (arrow) renders on top.
async function keepTileUnder(scene, ids) {
  ids = ids.filter(id => scene.tiles.get(id));
  if ( ids.length ) await scene.updateEmbeddedDocuments("Tile", ids.map(id => ({ _id: id, elevation: 0,
    "flags.token-attacher.offset.elevation.elevation": 0 })));
}

async function spawn({ scene = canvas.scene, x, y, rotation = Math.random() * 360, speed, size = rollSize(), image } = {}) {
  if ( !game.user.isGM ) return;
  const grid = scene.grid.size;
  const actor = actorFor(size);
  if ( !actor ) return ui.notifications.error(`No actor named ${SIZES[size].actor}.`);
  const c = fitHex(scene, x, y);
  speed = Math.max(1, Math.round(speed ?? SIZES[size].speed));
  const d = { px: c.x, py: c.y, speed, size };
  const proto = (await actor.getTokenDocument()).toObject();
  const tok = foundry.utils.mergeObject(proto, {
    name: nameFor(size, speed), width: 1, height: 1, rotation,
    texture: { src: ARROW, scaleX: 1, scaleY: 1 }, alpha: 0.9, ring: { enabled: false }, actorLink: false, hidden: false,
    displayName: CONST.TOKEN_DISPLAY_MODES.OWNER_HOVER, displayBars: CONST.TOKEN_DISPLAY_MODES.NONE,
    disposition: CONST.TOKEN_DISPOSITIONS.NEUTRAL, lockRotation: false,
    flags: { [MOD]: { [FLAG]: d } }
  });
  Object.assign(tok, topLeft(scene, { width: 1, height: 1 }, c.x, c.y));
  const [td] = await scene.createEmbeddedDocuments("Token", [tok]);
  const s = SIZES[size];
  const px = Math.round(s.rock * PAD * grid);
  const [tile] = await scene.createEmbeddedDocuments("Tile", [{
    texture: { src: image ?? IMAGES[Math.floor(Math.random() * IMAGES.length)] },
    x: Math.round(c.x - px / 2), y: Math.round(c.y - px / 2), width: px, height: px, elevation: 0,
    flags: {
      "tile-scroll": { enableRotate: true, enableScroll: false, scrollSpeed: s.spin * (Math.random() < 0.5 ? -1 : 1), scrollDirection: 0 },
      [MOD]: { role: "asteroid-tile", token: td.id }
    }
  }]);
  await td.setFlag(MOD, `${FLAG}.tileId`, tile.id);
  await attachTile(scene, td, tile);
  return td;
}

async function spawnIncoming({ scene = canvas.scene, ship } = {}) {
  ship ??= shipsOn(scene)[0];
  if ( !ship ) return ui.notifications.warn("No ship on this scene.");
  const grid = scene.grid.size;
  const sc = centerOf(scene, ship);
  const ang = Math.floor(Math.random() * 6) * (Math.PI / 3) + Math.PI / 6;
  const c = hexCenter(scene, sc.x + Math.cos(ang) * 4 * grid, sc.y + Math.sin(ang) * 4 * grid);
  return spawn({ scene, x: c.x, y: c.y, rotation: rotOf(sc.x - c.x, sc.y - c.y) });
}

async function addBelt(scene = canvas.scene) {
  if ( !game.user.isGM ) return;
  const have = scene.tokens.find(t => isBelt(t));
  if ( have ) return have;
  const small = actorFor("small");
  let actor = game.actors.find(a => a.getFlag(MOD, BELT) && a.folder?.id === small?.folder?.id) ?? game.actors.find(a => a.getFlag(MOD, BELT));
  if ( !actor ) {
    actor = await Actor.create({ name: "Asteroid Belt", type: "npc", img: BELT_IMG, folder: small?.folder?.id ?? null,
      prototypeToken: { name: "Asteroid Belt", texture: { src: BELT_IMG }, ring: { enabled: false }, disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE,
        displayName: CONST.TOKEN_DISPLAY_MODES.HOVER, actorLink: true },
      system: { details: { biography: { value: "<p>The Cinder Drift. When the belt's turn comes up in the turn order, every asteroid on the scene moves.</p>" } } },
      flags: { [MOD]: { [BELT]: true } } });
  }
  const r = scene.dimensions.sceneRect;
  const c = hexCenter(scene, r.x + scene.grid.size, r.y + scene.grid.size);
  const proto = (await actor.getTokenDocument()).toObject();
  const tok = foundry.utils.mergeObject(proto, { hidden: true, ...topLeft(scene, { width: 1, height: 1 }, c.x, c.y), flags: { [MOD]: { [BELT]: true } } });
  const [td] = await scene.createEmbeddedDocuments("Token", [tok]);
  return td;
}

async function setup({ scene = canvas.scene, count = 18, shipClear = 3, size } = {}) {   // size: all one size (default rolled)
  if ( !game.user.isGM ) return;
  const r = scene.dimensions.sceneRect, grid = scene.grid.size;
  const ships = shipsOn(scene).map(s => centerOf(scene, s));
  const used = new Set(asteroidsOn(scene).map(t => { const p = posOf(scene, t); return hexKey(scene, p.x, p.y); }));
  let made = 0, tries = 0;
  while ( made < count && tries < count * 50 ) {
    tries++;
    const c = hexCenter(scene, r.x + grid + Math.random() * (r.width - 2 * grid), r.y + grid + Math.random() * (r.height - 2 * grid));
    const k = hexKey(scene, c.x, c.y);
    if ( used.has(k) || ships.some(s => len(s.x - c.x, s.y - c.y) < shipClear * grid) ) continue;
    used.add(k);
    await spawn({ scene, x: c.x, y: c.y, ...(size ? { size } : {}) });
    made++;
  }
  await addBelt(scene);
  ui.notifications.info(`${made} asteroids placed on ${scene.name}.`);
  return made;
}

async function setSpeed(t, speed) {
  const d = foundry.utils.deepClone(dataOf(t));
  if ( !d ) return;
  d.speed = Math.max(1, Math.round(speed));
  await t.update({ name: nameFor(d.size, d.speed), [`flags.${MOD}.${FLAG}`]: d });
}

async function clear(scene = canvas.scene) {
  const tiles = scene.tiles.filter(t => t.getFlag(MOD, "role") === "asteroid-tile").map(t => t.id);
  await scene.deleteEmbeddedDocuments("Tile", tiles);
  await scene.deleteEmbeddedDocuments("Token", asteroidsOn(scene).map(t => t.id));
}

/** Convert asteroids from the earlier version (vx/vy velocity) to facing + whole-number speed. */
async function migrate(scene = canvas.scene) {
  const grid = scene.grid.size;
  for ( const t of asteroidsOn(scene) ) {
    const d = foundry.utils.deepClone(dataOf(t));
    const vx = d.vx ?? 0, vy = d.vy ?? 0;
    const speed = SIZES[d.size].speed;   // starting speed by size (John)
    const rotation = ("vx" in d) && len(vx, vy) > 0.01 ? rotOf(vx, vy) : t.rotation;
    delete d.vx; delete d.vy;
    const hc = posOf(scene, t);   // snap the stored location to the token's hex centre
    await t.update({ rotation, lockRotation: false, alpha: 0.9, texture: { src: ARROW }, name: nameFor(d.size, speed),
      [`flags.${MOD}.${FLAG}`]: { px: hc.x, py: hc.y, speed, size: d.size, tileId: d.tileId } }, { animate: false });
    await t.unsetFlag(MOD, `${FLAG}.vx`); await t.unsetFlag(MOD, `${FLAG}.vy`);
  }
  await keepTileUnder(scene, asteroidsOn(scene).map(t => dataOf(t).tileId).filter(Boolean));
  for ( const c of game.combats.filter(cb => cb.scene?.id === scene.id) ) {
    const bad = c.combatants.filter(x => dataOf(x.token)).map(x => x.id);
    if ( bad.length ) await c.deleteEmbeddedDocuments("Combatant", bad);
  }
  return addBelt(scene);
}

// ---------------------------------------------------------------- hooks

// The Asteroid Belt's turn: every asteroid on its scene moves, then the turn passes on.
Hooks.on("updateCombat", async (combat, changed) => {
  if ( !isGM() || !combat.started ) return;
  if ( !("turn" in changed) && !("round" in changed) ) return;
  const t = combat.combatant?.token;
  if ( !isBelt(t) ) return;
  await stepAll(t.parent);
  setTimeout(() => { if ( combat.combatant?.tokenId === t.id ) combat.nextTurn(); }, ADVANCE_MS);
});

// Individual asteroids stay out of the turn order; the belt token is the combatant.
// A5 (John, 2026-12-06): a ship that flies into an asteroid's hex takes the asteroid's Strain too, and the asteroid
// is knocked away from the ship (its heading turns to point away). Only while a combat is running on the scene,
// so setting up the map doesn't trigger hits. Each asteroid hits once per move.
Hooks.on("moveToken", async (doc, movement) => {
  if ( !isGM() || dataOf(doc) || isBelt(doc) || doc.actor?.type !== "vehicle" ) return;
  const scene = doc.parent;
  if ( !game.combats.some(c => c.started && c.scene?.id === scene.id) ) return;
  const pts = [movement.origin, ...(movement.passed?.waypoints ?? [])].filter(p => p && Number.isFinite(p.x));
  if ( pts.length < 2 ) return;
  const start = new Set(doc.getOccupiedGridSpaceOffsets(pts[0]).map(o => `${o.i},${o.j}`));
  const rocks = new Map(asteroidsOn(scene).map(t => { const p = posOf(scene, t); return [hexKey(scene, p.x, p.y), t]; }));
  const hits = [];
  const seen = new Set();
  const step = scene.grid.size / 4;
  for ( let i = 1; i < pts.length; i++ ) {
    const a = pts[i - 1], b = pts[i];
    const n = Math.max(1, Math.ceil(len(b.x - a.x, b.y - a.y) / step));
    for ( let k = 1; k <= n; k++ ) {
      const at = { x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n };
      for ( const o of doc.getOccupiedGridSpaceOffsets(at) ) {
        const key = `${o.i},${o.j}`;
        const rock = rocks.get(key);
        if ( !rock || start.has(key) || seen.has(rock.id) ) continue;
        seen.add(rock.id);
        const prev = { x: a.x + (b.x - a.x) * (k - 1) / n, y: a.y + (b.y - a.y) * (k - 1) / n };
        hits.push({ rock, from: { x: prev.x + (doc.width * scene.grid.sizeX) / 2, y: prev.y + (doc.height * scene.grid.sizeY) / 2 } });
      }
    }
  }
  for ( const { rock, from } of hits ) {
    const p = posOf(scene, rock);
    let dx = p.x - from.x, dy = p.y - from.y;
    if ( len(dx, dy) < 1 ) { const d = dirOf(rock.rotation); dx = -d.x; dy = -d.y; }
    await impactCard(doc, dataOf(rock).size, true);
    await rock.update({ rotation: rotOf(dx, dy) });
  }
});

Hooks.on("createCombatant", async c => {
  if ( !isGM() ) return;
  if ( dataOf(c.token) ) await c.delete();
});

Hooks.on("deleteToken", async t => {
  if ( !isGM() ) return;
  const d = dataOf(t);
  const tile = d?.tileId && t.parent.tiles.get(d.tileId);
  if ( tile ) { try { await tile.delete(); } catch(e) { /* Token Attacher already removed it */ } }
});

Hooks.once("ready", () => {
  const m = game.modules.get(MOD);
  m.api ??= {};
  m.api.asteroids = { setup, addBelt, spawn, spawnIncoming, step, stepAll, setSpeed, clear, migrate, SIZES };
});
