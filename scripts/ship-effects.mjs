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
 *   (story #40, Navigator and Gunner)
 *            "atk"     added to the holder's next weapon attack roll (crewId: only that gunner's)
 *            "dmg"     added to the damage of the holder's next hit (crewId: only that gunner's; vsUuid: only a hit
 *                      on that ship; attack: used up by the next attack even if it misses)
 *            "dmgDie"  the holder's next hit deals one more die of the weapon's damage (crewId as above)
 *            "crit"    the holder's next hit is a critical hit on a d20 roll of `value` or more (crewId as above)
 *            "dr"      the next damage the holder takes is reduced by `value`
 *            "decoy"   the next attack against the holder has a 50% chance to go after a decoy and miss
 *            "hidden"  the holder is hidden from the ship `fromUuid` (it can't target the holder) until the holder
 *                      attacks or that ship beats `dc` on a Perception check (GM button on a whispered card)
 *            "hardLock" the holder's first hit on the ship `vsUuid` knocks out one of its systems (a button card)
 *            "offline" the holder's `systems` are offline
 *            "noGain"  the holder gains no Tempo (only once its turn has started: `started`)
 *            "noReact" the holder can't take Reactions
 *   (story #41, Engineer and Medic)
 *            "strainCut" the next time the holder's Strain would rise, it rises `value` less (applied in setState)
 *            "notYet"  the crew member crewId drops to 1 Hit Point instead of 0, once
 *            "regen"   at the start of each of the holder's turns the crew member crewId regains `value` Hit Points;
 *                      `charges` turns are left (Auto-Doc, proficiency-run.mjs)
 *   (story #42, Cook and Deck Hand; handled in proficiency-run.mjs)
 *            "resist"  the crew member crewId has resistance to `damage` (an Active Effect on the character, removed
 *                      when this effect ends)
 *            "seconds" at the start of the next round the Cook gets a card to give crewId a second provision
 *            A Coffee provision is a "check" effect with `provision: "coffee"`.
 *   until    "shipTurn"   ends at the start of the turn of the ship whose actor uuid is turnOf
 *            "endTurn"    ends at the end of the next turn of the ship whose actor uuid is turnOf (marked
 *                         `started` when that turn starts)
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
import { getState, setState, baseActor, request, sectorToken, enqueue, steer, userCrew, shipForCrew, stationCheck } from "./ship-state.mjs";

const MODULE_ID = "fvtt-neon-odyssey";
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const isActiveGM = () => game.users.activeGM?.isSelf ?? false;
const signed = n => `${n >= 0 ? "+" : ""}${n}`;

export const UNTIL_LABEL = { shipTurn: "until the start of its next turn", endTurn: "until the end of its next turn",
  round: "this round", encounter: "until the end of the encounter" };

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
  const list = effectsOf(ship, "tempo").filter(e => (!e.crewId || (e.crewId === id)) && (!e.action || (e.action === action))
    && (!Array.isArray(e.actions) || e.actions.includes(action)));
  return list.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))[0] ?? null;
}

/* Navigator and Gunner effects (story #40). */

/** Whether an effect limited to one crew member (crewId) counts for this crew member (null = the ship's own crew). */
const forCrew = (e, crewActor) => !e.crewId || (e.crewId === ((crewActor && (crewActor.type !== "vehicle")) ? crewActor.id : null));

/** Attack roll effects for the gunner's next weapon attack: { flat, ids, note }. All are used up by the attack. */
export function attackEffects(ship, gunner = null) {
  const list = effectsOf(ship, "atk").filter(e => forCrew(e, gunner));
  const flat = list.reduce((n, e) => n + (Number(e.value) || 0), 0);
  return { flat, ids: list.map(e => e.id), note: list.map(e => `${signed(Number(e.value) || 0)} ${e.label}`).join(", ") };
}

/** The critical hit effect for the gunner's next hit (the lowest threshold), or null. */
export function critEffect(ship, gunner = null) {
  const list = effectsOf(ship, "crit").filter(e => forCrew(e, gunner));
  return list.sort((a, b) => (Number(a.value) || 20) - (Number(b.value) || 20))[0] ?? null;
}

/** Damage effects for the gunner's next hit on `target` (an actor): the "dmg" and "dmgDie" effects. */
export function damageEffects(ship, target = null, gunner = null) {
  return effectsOf(ship).filter(e => ["dmg", "dmgDie"].includes(e.kind) && forCrew(e, gunner)
    && (!e.vsUuid || (e.vsUuid === target?.uuid)));
}

/** Whether `target` (an actor) is hidden from the ship `shooter` (an actor): Ghost Signature. */
export const hiddenFrom = (target, shooter) => !!shooter && effectsOf(target, "hidden").some(e => e.fromUuid === shooter.uuid);

/** The Show of Force effect stopping a ship's Tempo gains now (its turn has started), or null. */
export const noTempoGain = ship => effectsOf(ship, "noGain").find(e => e.started) ?? null;

/** The Fake Lock effect stopping a ship's Reactions, or null. */
export const noReactions = ship => effectsOf(ship, "noReact")[0] ?? null;

/** Whether an effect (Hard Lock) has knocked out one of a ship's systems. */
export const effectOffline = (ship, system) => effectsOf(ship, "offline").some(e => (e.systems ?? []).includes(system));

/** The Hard Lock on `target` (an actor) that the ship's next hit on it uses, or null. */
export const hardLockOn = (ship, target) => effectsOf(ship, "hardLock").find(e => e.vsUuid === target?.uuid) ?? null;

/** One line describing an effect, for the HUD tooltip. */
export function describeEffect(e) {
  const v = Number(e.value) || 0;
  const who = e.crewName ? ` (${esc(e.crewName)})` : "";
  let what;
  switch ( e.kind ) {
    case "ac": what = `${signed(v)} AC${e.fromName ? ` against ${esc(e.fromName)}` : ""}`; break;
    case "check": what = `${[v ? signed(v) : "", e.dice ? `+${esc(e.dice)}` : ""].filter(Boolean).join(" ")} on ${e.once ? "the next Station Check" : "Station Checks"}${e.save ? " or saving throw" : ""}${who}`; break;
    case "tempo": what = `${e.action ? esc(e.action) : Array.isArray(e.actions) ? "the next weapon attack" : "the next station action"}${who} costs ${v >= 99 ? "no" : `${v} less`} Tempo`; break;
    case "atk": what = `${signed(v)} on the next weapon attack roll${who}`; break;
    case "dmg": what = `${signed(v)} damage on the next hit${e.vsName ? ` on ${esc(e.vsName)}` : ""}${who}${e.attack ? " (the next attack, hit or miss)" : ""}`; break;
    case "dmgDie": what = `one extra weapon damage die on the next hit${who}`; break;
    case "crit": what = `the next hit${who} is a critical hit on a roll of ${v || 19} or more`; break;
    case "dr": what = `the next damage it takes is reduced by ${v}`; break;
    case "decoy": what = "the next attack against it has a 50% chance to go after a decoy and miss"; break;
    case "hidden": what = `hidden from ${esc(e.fromName ?? "one enemy ship")} until it attacks or that ship beats ${Number(e.dc) || "?"} on a Perception check`; break;
    case "hardLock": what = `its first hit on ${esc(e.vsName ?? "the target")} knocks out one of its systems`; break;
    case "offline": what = `${esc(e.sysLabel ?? (e.systems ?? []).join(", "))} offline`; break;
    case "noGain": what = `gains no Tempo during its next turn${e.started ? " (now)" : ""}`; break;
    case "noReact": what = "can't take Reactions"; break;
    case "strainCut": what = `the next Strain it gains is reduced by ${v || 1}`; break;
    case "notYet": what = `the next time ${esc(e.crewName ?? "the crew member")} would drop to 0 Hit Points, they drop to 1 instead`; break;
    case "regen": what = `${esc(e.crewName ?? "a crew member")} regains ${v} Hit Points at the start of each of its turns (${Number(e.charges) || 0} turn${Number(e.charges) === 1 ? "" : "s"} left)`; break;
    case "resist": what = `${esc(e.crewName ?? "a crew member")} has resistance to ${esc(e.damage ?? "fire")} damage`; break;
    case "seconds": what = `${esc(e.crewName ?? "a crew member")} gets a second provision at the start of the next round (it replaces the first)`; break;
    case "turn": what = "one facing change without spending Speed"; break;
    case "move": what = "one hex forward at any time (button on its chat card)"; break;
    case "halve": what = "the next hit on it deals half damage"; break;
    case "tax": what = `its next action against ${esc(e.againstName ?? "that ship")} costs ${v} more Tempo`; break;
    case "chicken": what = `must end its next turn farther from ${esc(e.fromName ?? "that ship")} than it started, or lose 2 Tempo`; break;
    case "hunter": what = `can move 1 hex toward or away from ${esc(e.targetName ?? "that ship")} each time it moves${e.charges ? ` (${e.charges} ready)` : ""}`; break;
    default: what = esc(e.kind);
  }
  return `<strong>${esc(e.label ?? e.kind)}</strong>: ${what}, ${UNTIL_LABEL[e.until] ?? "until used"}${e.once && !["check", "tempo", "atk", "dmg", "dmgDie", "crit", "dr", "decoy", "hardLock", "strainCut", "notYet"].includes(e.kind) ? " (once)" : ""}`;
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

/** GM: a ship's turn starts. "endTurn" effects that last through this turn are marked as started. */
export async function startTurnEffects(ship) {
  for ( const a of shipsInPlay([ship]) ) {
    const all = effectsOf(a);
    if ( !all.some(e => (e.until === "endTurn") && (e.turnOf === ship.uuid) && !e.started) ) continue;
    await writeEffects(a, all.map(e => ((e.until === "endTurn") && (e.turnOf === ship.uuid)) ? { ...e, started: true } : e));
  }
}

/** GM: a ship's turn ends (called by ship-state after its end-of-turn Tempo). Its started "endTurn" effects end. */
export async function endTurnEffects(ship) {
  for ( const a of shipsInPlay([ship]) ) {
    const all = a.flags?.[MODULE_ID]?.effects;
    if ( !Array.isArray(all) || !all.length ) continue;
    const next = all.filter(e => !expired(e) && !((e.until === "endTurn") && (e.turnOf === ship.uuid) && e.started));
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
    if ( cur?.type === "vehicle" ) {
      await startTurnEffects(cur);
      await chickenStart(cur, combat.combatant.token);
    }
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

// Not Yet, You Don't! (story #41): a crew member who would drop to 0 Hit Points drops to 1 instead, once. Runs on
// the client making the change; the effect is used up through the active GM.
Hooks.on("preUpdateActor", (actor, changes) => {
  if ( !actor || (actor.type === "vehicle") ) return;
  const KEY = "system.attributes.hp.value";
  const flat = KEY in changes;
  const next = flat ? changes[KEY] : foundry.utils.getProperty(changes, KEY);
  if ( (next === undefined) || (Number(next) > 0) ) return;
  if ( !((Number(actor.system?.attributes?.hp?.value) || 0) > 0) ) return;
  const ships = shipsInPlay([shipForCrew(actor)]);
  let ship = null, e = null;
  for ( const s of ships ) {
    e = effectsOf(s, "notYet").find(x => x.crewId === actor.id);
    if ( e ) { ship = s; break; }
  }
  if ( !e ) return;
  if ( flat ) changes[KEY] = 1;
  else foundry.utils.setProperty(changes, KEY, 1);
  spendEffects(ship, [e.id]);
  card(ship, `<p><strong>${esc(e.label)}</strong>${e.byName ? ` (${esc(e.byName)})` : ""}: ${esc(actor.name)} would drop to 0 Hit Points and drops to <strong>1</strong> instead.</p>`);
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

/**
 * GM, on damage: Ley-Line Sailing and Loose Bolt reduce the next damage the ship takes. Every "dr" effect on the
 * ship counts against the same damage and is used up by it. Returns { damage, line }.
 */
export async function reduceDamageLocal(ship, damage) {
  const list = effectsOf(ship, "dr");
  if ( !list.length || !(damage > 0) ) return { damage, line: "" };
  await removeEffectsLocal(ship, list.map(e => e.id));
  const cut = list.reduce((n, e) => n + (Number(e.value) || 0), 0);
  const after = Math.max(0, damage - cut);
  return { damage: after, line: `${list.map(e => `${esc(e.label)} −${Number(e.value) || 0}`).join(", ")} damage (${damage} → ${after}).` };
}

/**
 * GM, when an attack is rolled against a ship (ship-state request "decoy"): False Echo. The effect is used up;
 * a d2 decides (1: the attack goes after the decoy and misses). Returns { decoy, line }.
 */
export async function decoyLocal(ship, attackerName = "") {
  const e = effectsOf(ship, "decoy")[0];
  if ( !e ) return { decoy: false, line: "" };
  await removeEffectsLocal(ship, [e.id]);
  const r = await new Roll("1d2").evaluate();
  const name = ship.token?.name ?? ship.name;
  const decoy = r.total === 1;
  await r.toMessage({ speaker: { alias: name }, flavor: `${e.label} (${e.byName ?? "the Navigator"}): 1 = ${attackerName ? `${attackerName}'s` : "the"} attack goes after the decoy and misses` });
  return { decoy, line: decoy ? `${esc(e.label)}: the attack goes after the decoy and misses.` : `${esc(e.label)}: the attack is not fooled by the decoy.` };
}

/** GM: pay `n` Tempo from a ship, or 2 Strain per Tempo it is short. Returns a chat line. */
async function payTempoLocal(ship, n, why) {
  const st = getState(ship);
  const short = st.tempo < n;
  const tempo = short ? st.tempo : st.tempo - n;
  await setState(ship, { tempo, strain: st.strain + (short ? 2 * n : 0) });
  const strain = getState(ship).strain;   // Spot the Spark may have cut the rise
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

// Ghost Signature (story #40, kind "hidden"): the GM's button rolls the enemy ship's Perception check (its
// Navigation station check) against the Navigator's check total. A success ends the effect.
registerFxButton("ghost", async (ship, { msg }) => {
  const id = msg.flags[MODULE_ID].fxCard.data?.effectId;
  const e = effectsOf(ship, "hidden").find(x => x.id === id);
  if ( !e ) return { ok: true, line: "Ghost Signature has ended (the ship attacked, or the encounter ended)." };
  const enemy = e.fromUuid ? fromUuidSync(e.fromUuid) : null;
  if ( !enemy ) return { ok: false, error: "That ship is no longer on the map." };
  const chk = stationCheck(enemy, null, "navigator");
  const roll = await new Roll(`${chk.dice} + ${chk.bonus}`).evaluate();
  if ( chk.effectIds?.length ) await removeEffectsLocal(enemy, chk.effectIds);
  const dc = Number(e.dc) || 0;
  await roll.toMessage({ speaker: { alias: e.fromName ?? enemy.name },
    flavor: `${e.fromName ?? enemy.name} searches for ${ship.token?.name ?? ship.name}: Perception (${chk.label}) vs ${dc} (${e.label})` });
  if ( roll.total >= dc ) {
    await removeEffectsLocal(ship, [id]);
    return { ok: true, line: `${esc(e.fromName ?? enemy.name)} finds ${esc(ship.token?.name ?? ship.name)} (${roll.total} vs ${dc}). ${esc(e.label)} ends.` };
  }
  await card(ship, `<p><strong>${esc(e.label)}:</strong> ${esc(e.fromName ?? enemy.name)} doesn't find ${esc(ship.token?.name ?? ship.name)} (${roll.total} vs ${dc}).</p>`, { whisper: game.users.filter(u => u.isGM).map(u => u.id) });
  return { ok: true, keep: true };
});

/** Post the Ghost Signature card: GM only, one button for the enemy ship's Perception check. */
export async function postGhostCard(ship, e) {
  return postFxCard({ ship, kind: "ghost", users: [], whisper: true, data: { effectId: e.id },
    html: `<div class="no-crew-card"><h3>${esc(e.label)}</h3><p>${esc(ship.token?.name ?? ship.name)} is hidden from <strong>${esc(e.fromName ?? "an enemy ship")}</strong>: it can't target ${esc(ship.token?.name ?? ship.name)} until ${esc(ship.token?.name ?? ship.name)} attacks, or until it succeeds on a Perception check against <strong>${Number(e.dc) || "?"}</strong>. Use the button when it searches.</p>
      ${fxButtonsHtml([{ op: "search", label: `Perception check vs ${Number(e.dc) || "?"}` }])}</div>` });
}

// Hard Lock (story #40): on the first hit, the gunner picks the system knocked out until the end of the target's
// next turn.
const LOCK_SYSTEMS = {
  weapons: { systems: ["bow", "port", "starboard", "aft"], label: "Weapons" },
  engines: { systems: ["propulsion"], label: "Engines (Propulsion)" },
  sensors: { systems: ["navigation"], label: "Sensors (Navigation)" }
};
registerFxButton("hardLock", async (ship, { msg, op }) => {
  const d = msg.flags[MODULE_ID].fxCard.data ?? {};
  const pick = LOCK_SYSTEMS[op];
  const tok = d.targetToken ? fromUuidSync(d.targetToken) : null;
  const enemy = tok?.actor;
  if ( !pick ) return { ok: false, error: "Unknown system." };
  if ( !enemy ) return { ok: false, error: "That ship is no longer on the map." };
  await addEffectLocal(enemy, { kind: "offline", systems: pick.systems, sysLabel: pick.label, label: d.label ?? "Hard Lock",
    until: "endTurn", turnOf: enemy.uuid, byName: d.byName ?? "" });
  return { ok: true, line: `${esc(tok.name)}: <strong>${esc(pick.label)}</strong> knocked out until the end of its next turn (${esc(d.label ?? "Hard Lock")}).` };
});

/** Post the Hard Lock card after the hit (any client). */
export async function postHardLockCard(ship, targetToken, e) {
  return postFxCard({ ship, kind: "hardLock", users: crewUsers(ship, e.byUser ?? null),
    data: { targetToken: targetToken.uuid, label: e.label, byName: e.byName ?? "" },
    html: `<div class="no-crew-card"><h3>${esc(e.label)}: ${esc(targetToken.name)}</h3><p>The hit knocks out one of its systems until the end of its next turn. Choose one:</p>
      ${fxButtonsHtml(Object.entries(LOCK_SYSTEMS).map(([op, s]) => ({ op, label: s.label })))}</div>` });
}

/** The enemy ships a ship can see on its sector map: [{ token, actor }]. */
export function enemyTokens(ship) {
  const me = tokenOf(ship);
  const scene = me?.parent;
  if ( !scene ) return [];
  return scene.tokens.filter(t => (t.id !== me.id) && (t.actor?.type === "vehicle") && (t.disposition !== me.disposition)
    && !t.hidden && !t.getFlag(MODULE_ID, "radarMirror") && !t.getFlag(MODULE_ID, "torpedo"));
}
export { tokenOf, hexesBetween };
