/**
 * Ships sharing a hex (John, 2026-12-13): when two or more ship or torpedo tokens stand on the same hex, each
 * one is drawn smaller and pushed toward its own corner of the hex, so none of them covers another. Only the
 * picture moves; the token's position, and every rule that measures from the hex, stay the same.
 */
const MODULE_ID = "fvtt-neon-odyssey";
const STACK_SCALE = 0.62;
// Spots inside the hex as a fraction of the grid size, by how many share it.
const SPOTS = {
  2: [[-0.2, -0.12], [0.2, 0.12]],
  3: [[0, -0.22], [-0.2, 0.14], [0.2, 0.14]],
  4: [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]
};

const isShipToken = doc => (doc?.actor?.type === "vehicle") && !doc.hidden && !doc.getFlag?.(MODULE_ID, "radarMirror");

function hexKey(doc) {
  const g = doc.parent?.grid;
  if ( !g ) return null;
  const c = { x: doc.x + (doc.width * g.sizeX) / 2, y: doc.y + (doc.height * g.sizeY) / 2 };
  const o = g.getOffset(c);
  return `${o.i},${o.j}`;
}

/** The ship tokens on this token's hex, in a fixed order (by id), this one included. */
function hexMates(doc) {
  const key = hexKey(doc);
  if ( !key ) return [];
  return doc.parent.tokens.filter(t => isShipToken(t) && (hexKey(t) === key)).sort((a, b) => a.id.localeCompare(b.id));
}

function applyStack(token, flags = {}) {
  const doc = token.document, mesh = token.mesh;
  if ( !mesh || !isShipToken(doc) ) return;
  // Foundry sets the mesh's own scale when it refreshes the mesh; keep that as the base so ours never compounds.
  if ( flags.refreshMesh || flags.refreshSize || !token._noStackBase ) token._noStackBase = { x: mesh.scale.x, y: mesh.scale.y };
  const base = token._noStackBase;
  const mates = hexMates(doc);
  const n = Math.min(mates.length, 4);
  const c = token.center;
  if ( n < 2 ) {
    if ( token._noStacked ) { mesh.scale.set(base.x, base.y); mesh.position.set(c.x, c.y); token._noStacked = false; }
    return;
  }
  const i = Math.max(0, mates.findIndex(t => t.id === doc.id)) % n;
  const [fx, fy] = SPOTS[n][i];
  const g = doc.parent.grid;
  mesh.scale.set(base.x * STACK_SCALE, base.y * STACK_SCALE);
  mesh.position.set(c.x + fx * g.sizeX, c.y + fy * g.sizeY);
  token._noStacked = true;
}

Hooks.on("refreshToken", (token, flags) => applyStack(token, flags));

// When a ship enters or leaves a hex, the others there redraw too.
function refreshShips(doc) {
  if ( !canvas?.ready || (doc?.parent?.id !== canvas.scene?.id) ) return;
  for ( const t of canvas.tokens.placeables ) if ( isShipToken(t.document) ) t.renderFlags.set({ refreshPosition: true });
}
Hooks.on("createToken", refreshShips);
Hooks.on("deleteToken", refreshShips);
Hooks.on("updateToken", (doc, changes) => { if ( ("x" in changes) || ("y" in changes) || ("hidden" in changes) ) refreshShips(doc); });
Hooks.on("canvasReady", () => { for ( const t of canvas.tokens.placeables ) if ( isShipToken(t.document) ) applyStack(t, { refreshMesh: true }); });
