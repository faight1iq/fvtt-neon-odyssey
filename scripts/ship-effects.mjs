/*
 * Timed ship effects and chat card buttons (story #39, 2026-12-14).
 *
 * Proficiency Actions (and later other crew actions) leave effects on a ship that last a while: +2 AC until the
 * ship's next turn, +1 to the crew's Station Checks, a free facing change this turn, and so on. They are stored on
 * the ship that holds its state (an unlinked enemy ship: the token's own copy of the actor):
 *
 *   flags["fvtt-neon-odyssey"].effects = [{ id, kind, value, dice, label, until, turnOf, round, combatId, once, ... }]
 *
 *   kind     "ac"      AC against attacks (fromUuid: only against attacks from that ship)
 *            "check"   added to Station Checks (crewId: only that crew member's; dice: a die such as "1d4";
 *                      save: also on one saving throw)
 *            "tempo"   a station action costs `value` less Tempo (crewId: only that crew member's; action: only that
 *                      action, by name; a value of 99 or more makes it free)
 *            "turn"    one facing change without spending Speed
 *            "move"    one hex forward at any time, even in another ship's turn (button on a chat card)
 *            "halve"   the next hit on the ship deals half damage (rounded down)
 *            "tax"     the holder's next attack or Electronic Warfare against the ship `against` costs `value` more
 *                      Tempo (2 Strain per Tempo when it is short)
 *            "chicken" the holder must end its next turn farther from the ship `fromUuid` than it started, or lose
 *                      2 Tempo
 *            "hunter"  each time the ship `targetUuid` moves, the holder can move one hex toward or away from it
 *   until    "shipTurn"   ends at the start of the turn of the ship whose actor uuid is turnOf
 *            "round"      ends when the encounter's round changes (it was made in round `round`)
 *            "encounter"  ends when the encounter is deleted
 *   once     removed when it is used
 *
 * Effects made outside an encounter (no combatId) last until used; those that are not "encounter" effects are
 * cleared when an encounter with the ship starts.
 *
 * Chat card buttons: a card posted with postFxCard() carries flags.fxCard = { kind, shipUuid, users, data, done }.
 * Its buttons (data-no-fx) work for the users named and the GM; a click goes to the active GM through the ship
 * request ("fxButton"), which runs the handler registered for the card's kind and replaces the buttons with the
 * result.
 */
import { getState, setState, baseActor, request, sectorToken, enqueue, steer, userCrew, shipForCrew } from "./ship-state.mjs";

const MODULE_ID = "fvtt-neon-odyssey";
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const isActiveGM = () => game.users.activeGM?.isSelf ?? false;
const signed = n => `${n >= 0 ? "+" : ""}${n}`;

export const UNTIL_LABEL = { shipTurn: "until the start of its next turn", round: "this round", encounter: "until the end of the encounter" };

/* -------------------------------------------- */
/*  Reading                                     */
/* -------------------------------------------- */

/** Whether an effect has run out (its round passed, or its encounter is gone). */
function expired(e) {
  if ( !e?.combatId ) return false;
  const c = game.combats.get(e.combatId);
  if ( !c ) return true;
  return (e.until === "round") && (Number(c.round) > Number(e.round));
}

/** The started encounter a ship is in, or null. */
export function combatFor(ship) {
  if ( !ship ) return null;
  const base = baseActor(ship) ?? ship;
  return game.combats.find(c => c.started && c.combatants.some(cb => {
    const a = cb.token?.actor ?? cb.actor;
    return a && ((a.uuid === ship.uuid) || (cb.token?.actorLink && (cb.actorId === base.id)));
  })) ?? null;
}

/** The live effects on a ship, optionally of one kind. */
export function effectsOf(ship, kind = null) {
  const list = ship?.flags?.[MODULE_ID]?.effects;
  if ( !Array.isArray(list) ) return [];
  return list.filter(e => e && !expired(e) && (!kind || (e.kind === kind)));
}

/** AC effects on a ship against an attack from `attacker` (an actor): { value, note }. */
export function acEffects(target, attacker = null) {
  const list = effectsOf(target, "ac").filter(e => !e.fromUuid || (e.fromUuid === attacker?.uuid));
  const value = list.reduce((n, e) => n + (Number(e.value) || 0), 0);
  return { value, note: list.map(e => `${signed(Number(e.value) || 0)} ${e.label}`).join(", ") };
}

/**
 * Station Check effects for a crew member (null = the ship's own crew): { flat, dice, ids, note }. ids are the
 * once-only effects a roll uses up (spend them with spendEffects after rolling). With save, only effects that
 * also count on a saving throw.
 */
export function checkEffects(ship, crewActor = null, { save = false } = {}) {
  const id = (crewActor && (crewActor.type !== "vehicle")) ? crewActor.id : null;
  const list = effectsOf(ship, "check").filter(e => (!e.crewId || (e.crewId === id)) && (!save || e.save));
  const flat = list.reduce((n, e) => n + (Number(e.value) || 0), 0);
  const dice = list.filter(e => e.dice).map(e => String(e.dice));
  const parts = list.map(e => `${[Number(e.value) ? signed(Number(e.value)) : "", e.dice ? `+${e.dice}` : ""].filter(Boolean).join(" ")} ${e.label}`);
  return { flat, dice, ids: list.filter(e => e.once).map(e => e.id), note: parts.join(", ") };
}

/** The best Tempo discount for a crew member's station action, or null. */
export function tempoEffect(ship, crewActor, action) {
  const id = (crewActor && (crewActor.type !== "vehicle")) ? crewActor.id : null;
  const list = effectsOf(ship, "tempo").filter(e => (!e.crewId || (e.crewId === id)) && (!e.action || (e.action === action)));
  return list.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))[0] ?? null;
}

/** One line describing an effect, for the HUD tooltip. */
export function describeEffect(e) {
  const v = Number(e.value) || 0;
  const who = e.crewName ? ` (${esc(e.crewName)})` : "";
  let what;
  switch ( e.kind ) {
    case "ac": what = `${signed(v)} AC${e.fromName ? ` against ${esc(e.fromName)}` : ""}`; break;
    case "check": what = `${[v ? signed(v) : "", e.dice ? `+${esc(e.dice)}` : ""].filter(Boolean).join(" ")} on ${e.once ? "the next Station Check" : "Station Checks"}${e.save ? " or saving throw" : ""}${who}`; break;
    case "tempo": what = `${e.action ? esc(e.action) : "the next station action"}${who} costs ${v >= 99 ? "no" : `${v} less`} Tempo`; break;
    case "turn": what = "one facing change without spending Speed"; break;
    case "move": what = "one hex forward at any time (button on its chat card)"; break;
    case "halve": what = "the next hit on it deals half damage"; break;
    case "tax": what = `its next action against ${esc(e.againstName ?? "that ship")} costs ${v} more Tempo`; break;
    case "chicken": what = `must end its next turn farther from ${esc(e.fromName ?? "that ship")} than it started, or lose 2 Tempo`; break;
    case "hunter": what = `can move 1 hex toward or away from ${esc(e.targetName ?? "that ship")} each time it moves${e.charges ? ` (${e.charges} ready)` : ""}`; break;
    default: what = esc(e.kind);
  }
  return `<strong>${esc(e.label ?? e.kind)}</strong>: ${what}, ${UNTIL_LABEL[e.until] ?? "until used"}${e.once && !["check", "tempo"].includes(e.kind) ? " (once)" : ""}`;
}

/* -------------------------------------------- */
/*  Writing (active GM)                         */
/* -------------------------------------------- */

async function writeEffects(ship, list) {
  await ship.update({ [`flags.${MODULE_ID}.effects`]: list });
}

/** GM: add an effect to a ship. Returns the stored entry. */
export async function addEffectLocal(ship, e) {
  const c = combatFor(ship);
  const entry = { id: foundry.utils.randomID(10), round: c?.round ?? null, combatId: c?.id ?? null, until: "shipTurn", ...e };
  if ( (entry.until === "shipTurn") && !entry.turnOf ) entry.turnOf = ship.uuid;
  await writeEffects(ship, [...effectsOf(ship), entry]);
  return entry;
}

/** GM: remove effects by id. */
export async function removeEffectsLocal(ship, ids = []) {
  if ( !ship || !ids?.length ) return;
  const all = ship.flags?.[MODULE_ID]?.effects ?? [];
  const next = all.filter(e => !ids.includes(e?.id) && !expired(e));
  if ( next.length !== all.length ) await writeEffects(ship, next);
}

/** GM: change one effect. */
export async function updateEffectLocal(ship, id, patch) {
  const all = effectsOf(ship);
  if ( !all.some(e => e.id === id) ) return;
  await writeEffects(ship, all.map(e => (e.id === id ? { ...e, ...patch } : e)));
}

/** Use up once-only effects (after a roll). Any client: on the active GM directly, else through the GM. */
export async function spendEffects(ship, ids = []) {
  if ( !ship || !ids?.length ) return;
  if ( isActiveGM() ) return removeEffectsLocal(ship, ids);
  return request({ action: "useEffects", uuid: ship.uuid, ids });
}

/** Every ship actor in started encounters (state holders), plus any given. */
function shipsInPlay(extra = []) {
  const out = new Map();
  for ( const a of extra ) if ( a ) out.set(a.uuid, a);
  for ( const c of game.combats ) {
    if ( !c.started ) continue;
    for ( const cb of c.combatants ) {
      const a = cb.token?.actor ?? cb.actor;
      if ( a?.type === "vehicle" ) out.set(a.uuid, a);
    }
  }
  return [...out.values()];
}

/** GM: a ship's turn starts. Effects that last until then (on any ship) end. */
export async function clearTurnEffects(ship) {
  for ( const a of shipsInPlay([ship]) ) {
    const all = a.flags?.[MODULE_ID]?.effects;
    if ( !Array.isArray(all) || !all.length ) continue;
    const next = all.filter(e => !expired(e) && !((e.until === "shipTurn") && (e.turnOf === ship.uuid)));
    if ( next.length !== all.length ) await writeEffects(a, next);
  }
}

/** GM: drop effects that have run out on these ships. */
async function prune(ships) {
  for ( const a of ships ) {
    const all = a?.flags?.[MODULE_ID]?.effects;
    if ( !Array.isArray(all) || !all.length ) continue;
    const next = all.filter(e => !expired(e));
    if ( next.length !== all.length ) await writeEffects(a, next);
  }
}

const combatShips = combat => {
  const out = new Map();
  for ( const cb of combat.combatants ) {
    for ( const a of [cb.token?.actor, cb.actor, baseActor(cb.token?.actor ?? cb.actor)] ) {
      if ( a?.type === "vehicle" ) out.set(a.uuid, a);
    }
  }
  return [...out.values()];
};

// The round changes: "this round" effects end. A ship's turn starts or ends: Game of Chicken.
Hooks.on("updateCombat", (combat, changes, options) => {
  if ( !isActiveGM() || !combat.started ) return;
  if ( !("turn" in changes) && !("round" in changes) ) return;
  if ( options?.direction === -1 ) return;
  const ships = combatShips(combat);
  if ( "round" in changes ) enqueue(() => prune(ships));
  const prev = combat.previous?.combatantId ? combat.combatants.get(combat.previous.combatantId) : null;
  const prevShip = prev ? (prev.token?.actor ?? prev.actor) : null;
  const cur = combat.combatant ? (combat.combatant.token?.actor ?? combat.combatant.actor) : null;
  enqueue(async () => {
    if ( prevShip?.type === "vehicle" ) await chickenEnd(prevShip, prev.token);
    if ( cur?.type === "vehicle" ) await chickenStart(cur, combat.combatant.token);
  });
});
// A new encounter: effects made outside one end, except "encounter" effects (they carry into it).
Hooks.on("combatStart", combat => {
  if ( !isActiveGM() ) return;
  for ( const a of combatShips(combat) ) {
    const all = a.flags?.[MODULE_ID]?.effects;
    if ( !Array.isArray(all) || !all.length ) continue;
    const next = all.filter(e => e.combatId || (e.until === "encounter"));
    if ( next.length !== all.length ) enqueue(() => writeEffects(a, next));
  }
});
// The encounter ends: every effect made in it ends.
Hooks.on("deleteCombat", combat => {
  if ( !isActiveGM() ) return;
  for ( const a of combatShips(combat) ) {
    const all = a.flags?.[MODULE_ID]?.effects;
    if ( !Array.isArray(all) || !all.length ) continue;
    const next = all.filter(e => e.combatId && (e.combatId !== combat.id) && game.combats.get(e.combatId));
    if ( next.length !== all.length ) enqueue(() => writeEffects(a, next));
  }
});

// Blessing of the Voyage: a crew member's 1d4 can go on one saving throw instead of a Station Check.
Hooks.on("dnd5e.postBuildD20TestRollConfig", (process, config) => {
  if ( !process?.hookNames?.includes?.("savingThrow") ) return;
  const actor = process.subject;
  if ( !actor || (actor.type === "vehicle") ) return;
  const ship = shipForCrew(actor);
  if ( !ship ) return;
  const fx = checkEffects(ship, actor, { save: true });
  if ( !fx.dice.length && !fx.flat ) return;
  config.parts = [...(config.parts ?? []), ...(fx.flat ? [String(fx.flat)] : []), ...fx.dice];
  spendEffects(ship, fx.ids);
});

/* -------------------------------------------- */
/*  Effects the GM applies                      */
/* -------------------------------------------- */

/** GM, on a hit: the next hit deals half damage (Flight Plan). Returns { damage, line }. */
export async function halveHit(ship, damage) {
  const e = effectsOf(ship, "halve")[0];
  if ( !e || !(damage > 0) ) return { damage, line: "" };
  await removeEffectsLocal(ship, [e.id]);
  const half = Math.floor(damage / 2);
  return { damage: half, line: `${esc(e.label)}: the hit deals half damage (${damage} → ${half}).` };
}

/** GM: pay `n` Tempo from a ship, or 2 Strain per Tempo it is short. Returns a chat line. */
async function payTempoLocal(ship, n, why) {
  const st = getState(ship);
  const short = st.tempo < n;
  const tempo = short ? st.tempo : st.tempo - n;
  const strain = st.strain + (short ? 2 * n : 0);
  await setState(ship, { tempo, strain });
  let mish = "";
  if ( strain > st.strain ) mish = await (await import("./ship-state.mjs")).strainAlerts(ship, st.strain, strain);
  return `${esc(why)}: ${short ? `out of Tempo, +${2 * n} Strain (${st.strain} → ${strain})` : `−${n} Tempo (${st.tempo} → ${tempo})`}.${mish}`;
}

/** GM: a ship acts against another; a Feint (tax) effect on the actor makes it pay. Returns a line or "". */
export async function payTaxLocal(ship, id) {
  const e = effectsOf(ship, "tax").find(x => x.id === id);
  if ( !e ) return "";
  await removeEffectsLocal(ship, [e.id]);
  const line = await payTempoLocal(ship, Number(e.value) || 1, `${e.label} (${e.byName ?? "the enemy helm"})`);
  await card(ship, `<p><strong>${esc(ship.token?.name ?? ship.name)}</strong> ${line}</p>`);
  return line;
}

/** Any client, before an attack or jam: the actor's Feint effect against this target, paid through the GM. */
export async function payTaxFor(attacker, target) {
  const e = effectsOf(attacker, "tax").find(x => x.against === target?.uuid);
  if ( !e ) return;
  const uuid = attacker.isToken ? attacker.token.uuid : attacker.uuid;
  if ( isActiveGM() ) return payTaxLocal(attacker, e.id);
  return request({ action: "payTax", uuid, id: e.id });
}

/** Distance in hexes between two tokens on the same scene. */
function hexesBetween(a, b) {
  if ( !a || !b || (a.parent !== b.parent) ) return null;
  const g = a.parent.grid;
  const c = d => { const s = d._source; return { x: s.x + (s.width * g.sizeX) / 2, y: s.y + (s.height * g.sizeY) / 2 }; };
  return g.measurePath([c(a), c(b)]).spaces;
}

const tokenOf = ship => (ship?.isToken ? ship.token : sectorToken(ship));

/** Game of Chicken: at the start of the holder's turn, note how far it is from the other ship. */
async function chickenStart(ship, tokenDoc) {
  for ( const e of effectsOf(ship, "chicken") ) {
    if ( e.startDist != null ) continue;
    const other = e.fromToken ? fromUuidSync(e.fromToken) : null;
    const d = hexesBetween(tokenDoc ?? tokenOf(ship), other);
    if ( d != null ) await updateEffectLocal(ship, e.id, { startDist: d });
  }
}

/** Game of Chicken: at the end of the holder's turn, it loses 2 Tempo unless it ended farther away. */
async function chickenEnd(ship, tokenDoc) {
  for ( const e of effectsOf(ship, "chicken") ) {
    if ( e.startDist == null ) continue;
    await removeEffectsLocal(ship, [e.id]);
    const other = e.fromToken ? fromUuidSync(e.fromToken) : null;
    const d = hexesBetween(tokenDoc ?? tokenOf(ship), other);
    const name = esc(tokenDoc?.name ?? ship.name);
    if ( (d != null) && (d > e.startDist) ) {
      await card(ship, `<p><strong>${esc(e.label)}:</strong> ${name} pulls away from ${esc(e.fromName ?? "the other ship")} (${e.startDist} → ${d} hexes). No Tempo lost.</p>`);
      continue;
    }
    const st = getState(ship), after = Math.max(0, st.tempo - 2);
    await setState(ship, { tempo: after });
    await card(ship, `<p><strong>${esc(e.label)}:</strong> ${name} ends its turn ${d ?? "?"} hexes from ${esc(e.fromName ?? "the other ship")} (it started ${e.startDist} away), not farther. It loses 2 Tempo (${st.tempo} → ${after}).</p>`);
  }
}

/** Move a ship token one hex toward or away from another token, keeping its facing. GM. */
async function stepRelative(tokenDoc, otherDoc, away) {
  const scene = tokenDoc.parent, g = scene.grid;
  const s = tokenDoc._source;
  const center = { x: s.x + (s.width * g.sizeX) / 2, y: s.y + (s.height * g.sizeY) / 2 };
  const o = otherDoc._source;
  const oc = { x: o.x + (o.width * g.sizeX) / 2, y: o.y + (o.height * g.sizeY) / 2 };
  const here = g.getOffset(center);
  const now = g.measurePath([center, oc]).spaces;
  const d = scene.dimensions;
  let best = null;
  for ( const off of g.getAdjacentOffsets(here) ) {
    const p = g.getCenterPoint(off);
    if ( (p.x < d.sceneX) || (p.y < d.sceneY) || (p.x > d.sceneX + d.sceneWidth) || (p.y > d.sceneY + d.sceneHeight) ) continue;
    const dist = g.measurePath([p, oc]).spaces;
    const eu = Math.hypot(p.x - oc.x, p.y - oc.y);
    const score = away ? [dist, eu] : [-dist, -eu];
    if ( !best || (score[0] > best.score[0]) || ((score[0] === best.score[0]) && (score[1] > best.score[1])) ) best = { p, dist, score };
  }
  if ( !best || (away ? best.dist <= now : best.dist >= now) ) return { ok: false, error: `${tokenDoc.name} can't get any ${away ? "farther from" : "closer to"} ${otherDoc.name} in one hex.` };
  await tokenDoc.update({ x: Math.round(best.p.x - (s.width * g.sizeX) / 2), y: Math.round(best.p.y - (s.height * g.sizeY) / 2) }, { neonOdysseyHelm: true });
  return { ok: true, from: now, to: best.dist };
}

// Hunter's Instinct: each time the hunted ship moves, the hunter's crew gets a button to follow or slip away.
Hooks.on("updateToken", (tokenDoc, changes) => {
  if ( !isActiveGM() || (!("x" in changes) && !("y" in changes)) ) return;
  if ( tokenDoc.actor?.type !== "vehicle" ) return;
  for ( const ship of shipsInPlay() ) {
    for ( const e of effectsOf(ship, "hunter") ) {
      if ( e.targetUuid !== tokenDoc.uuid ) continue;
      enqueue(() => hunterReady(ship, e.id));
    }
  }
});
async function hunterReady(ship, id) {
  const e = effectsOf(ship, "hunter").find(x => x.id === id);
  if ( !e ) return;
  const charges = (Number(e.charges) || 0) + 1;
  const msg = e.messageId ? game.messages.get(e.messageId) : null;
  const html = hunterHtml(e, charges);
  if ( msg && !msg.flags?.[MODULE_ID]?.fxCard?.done ) {
    await msg.update({ content: html });
    await updateEffectLocal(ship, id, { charges });
    return;
  }
  const users = crewUsers(ship, e.byUser);
  const m = await postFxCard({ ship, kind: "hunter", html, users, data: { effectId: id }, whisper: true });
  await updateEffectLocal(ship, id, { charges, messageId: m?.id ?? null });
}
function hunterHtml(e, charges) {
  return `<div class="no-crew-card"><h3>${esc(e.label)}</h3><p>${esc(e.targetName ?? "The hunted ship")} moved. ${esc(e.shipName ?? "Your ship")} can move 1 hex toward it or away from it, without spending Tempo: <strong>${charges}</strong> move${charges === 1 ? "" : "s"} ready (until the start of your next turn).</p>
    ${fxButtonsHtml([{ op: "toward", label: "1 hex toward" }, { op: "away", label: "1 hex away" }])}</div>`;
}

/* -------------------------------------------- */
/*  Chat card buttons                           */
/* -------------------------------------------- */

const BUTTONS = {};
/** Register the GM handler for a card kind: fn(ship, { msg, card, op, arg, user }) → { ok, line, keep, error }. */
export const registerFxButton = (kind, fn) => { BUTTONS[kind] = fn; };

/** The buttons' HTML: [{ op, arg, label }]. */
export function fxButtonsHtml(buttons) {
  return `<div class="no-fx-buttons">${buttons.map(b => `<button type="button" data-no-fx="${esc(b.op)}" data-arg="${esc(b.arg ?? "")}">${esc(b.label)}</button>`).join("")}</div>`;
}

/** Users who answer for a ship's crew: the given user, the players whose characters crew it, its owners. */
export function crewUsers(ship, userId = null) {
  const base = baseActor(ship) ?? ship;
  const ids = new Set(userId ? [userId] : []);
  for ( const u of game.users ) {
    if ( u.isGM ) continue;
    if ( base?.testUserPermission?.(u, "OWNER") || userCrew(base, u).length ) ids.add(u.id);
  }
  return [...ids];
}

/** Post a card with buttons. whisper: only the users named and the GMs see it. */
export async function postFxCard({ ship, kind, html, users = [], data = {}, whisper = false, speaker = null }) {
  const gms = game.users.filter(u => u.isGM).map(u => u.id);
  return ChatMessage.implementation.create({
    content: html,
    speaker: speaker ?? { alias: ship?.token?.name ?? ship?.name ?? "Ship" },
    ...(whisper ? { whisper: [...new Set([...users, ...gms])] } : {}),
    flags: { [MODULE_ID]: { crewResult: true, fxCard: { kind, shipUuid: ship.uuid, users, data, done: false } } }
  });
}

/** Post a plain card. */
export async function card(ship, html, { whisper = null } = {}) {
  return ChatMessage.implementation.create({
    content: `<div class="no-crew-card">${html}</div>`,
    speaker: { alias: ship?.token?.name ?? ship?.name ?? "Ship" },
    ...(whisper ? { whisper } : {}),
    flags: { [MODULE_ID]: { crewResult: true } }
  });
}

Hooks.on("renderChatMessageHTML", (message, html) => {
  const f = message.flags?.[MODULE_ID]?.fxCard;
  if ( !f ) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const btns = root?.querySelectorAll?.("[data-no-fx]") ?? [];
  if ( !btns.length ) return;
  const may = game.user.isGM || (f.users ?? []).includes(game.user.id);
  const names = (f.users ?? []).map(id => game.users.get(id)?.name).filter(Boolean);
  const wrap = root.querySelector(".no-fx-buttons");
  if ( wrap && !f.done ) {
    const who = document.createElement("p");
    who.className = "no-fx-who";
    who.textContent = `Buttons: ${names.length ? `${names.join(", ")} or the GM` : "the GM"}.`;
    wrap.after(who);
  }
  for ( const b of btns ) {
    if ( f.done || !may ) { b.disabled = true; continue; }
    b.addEventListener("click", async ev => {
      ev.preventDefault();
      for ( const x of btns ) x.disabled = true;
      const res = await request({ action: "fxButton", uuid: f.shipUuid, messageId: message.id, op: b.dataset.noFx, arg: b.dataset.arg ?? "" }, { timeout: 60000 });
      if ( !res?.ok || res.keep ) for ( const x of btns ) x.disabled = false;
    });
  }
});

/** GM: a button on a card was clicked (ship-state request "fxButton"). */
export async function runFxButton(ship, data, user) {
  const msg = game.messages.get(data.messageId);
  const f = msg?.flags?.[MODULE_ID]?.fxCard;
  if ( !f ) return { ok: false, error: "That card is gone." };
  if ( f.done ) return { ok: false, error: "That has already been used." };
  if ( !user.isGM && !(f.users ?? []).includes(user.id) ) return { ok: false, error: "That button is for the crew member who used the action, or the GM." };
  const fn = BUTTONS[f.kind];
  if ( !fn ) return { ok: false, error: `No handler for ${f.kind}.` };
  const res = await fn(ship, { msg, card: f, op: String(data.op ?? ""), arg: String(data.arg ?? ""), user });
  if ( !res?.ok ) return res ?? { ok: false };
  if ( !res.keep ) {
    const div = document.createElement("div");
    div.innerHTML = msg.content;
    div.querySelector(".no-fx-buttons")?.remove();
    div.querySelector(".no-fx-who")?.remove();
    const host = div.querySelector(".no-crew-card") ?? div;
    if ( res.line ) host.insertAdjacentHTML("beforeend", `<p>${res.line}</p>`);
    await msg.update({ content: div.innerHTML, [`flags.${MODULE_ID}.fxCard.done`]: true });
  }
  return res;
}

// Hunter's Instinct buttons.
registerFxButton("hunter", async (ship, { op, msg }) => {
  const id = msg.flags[MODULE_ID].fxCard.data?.effectId;
  const e = effectsOf(ship, "hunter").find(x => x.id === id);
  if ( !e ) return { ok: true, line: "Hunter's Instinct has ended." };
  if ( !(Number(e.charges) > 0) ) return { ok: false, error: "No move ready: the hunted ship hasn't moved again." };
  const me = tokenOf(ship), other = e.targetUuid ? fromUuidSync(e.targetUuid) : null;
  if ( !me || !other ) return { ok: false, error: "Both ships must be on the sector map." };
  const r = await stepRelative(me, other, op === "away");
  if ( !r.ok ) return r;
  const left = Number(e.charges) - 1;
  await updateEffectLocal(ship, id, { charges: left });
  const line = `${esc(me.name)} moves 1 hex ${op === "away" ? "away from" : "toward"} ${esc(other.name)} (${r.from} → ${r.to} hexes).`;
  if ( left > 0 ) {
    await msg.update({ content: hunterHtml(e, left) });
    await card(ship, `<p><strong>${esc(e.label)}:</strong> ${line}</p>`);
    return { ok: true, keep: true };
  }
  await updateEffectLocal(ship, id, { messageId: null });
  return { ok: true, line };
});

// Predict the Pilot (kind "move"): one hex forward at any time before the ship's next turn.
registerFxButton("move", async (ship, { msg }) => {
  const id = msg.flags[MODULE_ID].fxCard.data?.effectId;
  const e = effectsOf(ship, "move").find(x => x.id === id);
  if ( !e ) return { ok: true, line: "The move has run out (the ship's turn came round)." };
  const tok = tokenOf(ship);
  const r = await steer(ship, tok, "forward", { free: true, anytime: true });
  if ( !r?.ok ) return r ?? { ok: false };
  await removeEffectsLocal(ship, [id]);
  return { ok: true, line: `${esc(tok?.name ?? ship.name)} moves 1 hex forward (${esc(e.label)}, no Speed or Tempo spent).` };
});

/** The enemy ships a ship can see on its sector map: [{ token, actor }]. */
export function enemyTokens(ship) {
  const me = tokenOf(ship);
  const scene = me?.parent;
  if ( !scene ) return [];
  return scene.tokens.filter(t => (t.id !== me.id) && (t.actor?.type === "vehicle") && (t.disposition !== me.disposition)
    && !t.hidden && !t.getFlag(MODULE_ID, "radarMirror") && !t.getFlag(MODULE_ID, "torpedo"));
}
export { tokenOf, hexesBetween };
