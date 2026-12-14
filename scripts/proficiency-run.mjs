/*
 * Proficiency Actions at the table (John, 2026-12-08). The action table is scripts/proficiency-actions.mjs.
 *
 * - The HUD shows a Proficiency Action only to a player character proficient in its skill or tool (and the
 *   Deck Hand's only to a character whose one post is Any Station). See showProfAction().
 * - Using one (a Bonus Action, no Tempo) asks for the crew member it helps when it names one, then rolls the
 *   skill or tool against the ship's current Tempo (minimum 8).
 * - The active GM reads the roll: on a success it adds the Tempo, removes the Strain, applies healing,
 *   temporary Hit Points, Comfort Food and extra Speed, and posts the rest of the effect for the table. On a
 *   failure only the Bonus Action is spent (no Strain). A natural 20 adds 1 Tempo, as on any ability check.
 */
import { PROF_BY_ID, PROF_SKILL_LABELS, PROF_TOOLS } from "./proficiency-actions.mjs";
import { actionShip, applyCost, shipActor } from "./crew-stations.mjs";
import { getState, setState, crewOf, baseActor, usesOwnStats, request } from "./ship-state.mjs";

const MODULE_ID = "fvtt-neon-odyssey";
const MIN_DC = 8;
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const isActiveGM = () => game.users.activeGM?.isSelf ?? false;

/** The Proficiency Action an activity runs, or null. */
export const profActionOf = activity => PROF_BY_ID[activity?.flags?.[MODULE_ID]?.profAction] ?? null;

/** Whether a character is proficient in a skill or tool key (half proficiency doesn't count). */
export function proficientIn(actor, key) {
  if ( PROF_TOOLS.has(key) ) {
    const t = actor?.system?.tools?.[key];
    return (Number(t?.value ?? t?.prof?.multiplier) || 0) >= 1;
  }
  const s = actor?.system?.skills?.[key];
  return (Number(s?.value ?? s?.prof?.multiplier) || 0) >= 1;
}

/**
 * Whether the HUD shows this Proficiency Action for this crew member on this ship. Player characters only (not
 * hired crew, not a ship's own crew); proficient in the skill; Deck Hand actions only for deck crew.
 */
export function showProfAction(a, actor, ship, roles = []) {
  if ( !a || !actor || (actor.type !== "character") ) return false;
  if ( !usesOwnStats(actor, ship) ) return false;
  if ( (a.role === "deck") && !(roles.length && roles.every(r => r === "any")) ) return false;
  return proficientIn(actor, a.skill);
}

/** The characters crewing a ship (from its crew record). */
function crewActors(ship) {
  const base = baseActor(ship) ?? ship;
  return Object.keys(crewOf(base)).map(id => game.actors.get(id)).filter(a => a && (a.type !== "vehicle"));
}

/** True when the module applies the whole effect (nothing left for the table). */
const fullyAutomated = a => /^Gain \d Tempo\.$/.test(a.text) || (!a.more && !!(a.strain || a.thp || a.heal || a.comfort || a.speed));

const needsTarget = a => (a.thp?.who === "one") || (a.heal?.who === "one") || (a.comfort === "one");

// Use: pick the crew member it helps (if any), then roll against the ship's Tempo.
Hooks.on("dnd5e.postUseActivity", async activity => {
  const a = profActionOf(activity);
  if ( !a ) return;
  const actor = activity.item.actor;
  const scene = canvas.scene;
  const ship = actionShip(actor);   // before the first await: the HUD's ship context is cleared after use()
  const dc = Math.max(MIN_DC, (ship ? getState(ship).tempo : 0) || 0);
  // Used from a character sheet: the same limits as the HUD.
  const roles = ship ? (crewOf(baseActor(ship) ?? ship)[actor.id] ?? []) : [];
  if ( !showProfAction(a, actor, ship, roles) ) {
    ui.notifications.warn(`${a.name}: needs a player character proficient in ${PROF_SKILL_LABELS[a.skill] ?? a.skill}${a.role === "deck" ? ", crewing as a Deck Hand" : ""}.`);
    return;
  }
  let targetId = null;
  if ( needsTarget(a) ) {
    const crew = ship ? crewActors(ship) : [];
    if ( !crew.some(c => c.id === actor.id) ) crew.unshift(actor);
    const opts = crew.map(c => {
      const hp = c.system?.attributes?.hp ?? {};
      return `<option value="${c.id}">${esc(c.name)} (HP ${hp.value ?? "?"}/${hp.max ?? "?"}${hp.temp ? `, temp ${hp.temp}` : ""})</option>`;
    }).join("");
    targetId = await foundry.applications.api.DialogV2.prompt({
      window: { title: `${a.name}: crew member` },
      content: `<div class="form-group"><label>Crew member</label><select name="t">${opts}</select></div>`,
      ok: { label: "Roll", callback: (event, button) => button.form.elements.t.value },
      rejectClose: false
    });
    if ( !targetId ) return;
  }
  const flags = { [MODULE_ID]: { profAction: { id: a.id, dc, targetId, sceneId: scene?.id, shipUuid: ship?.uuid ?? null } } };
  const label = PROF_SKILL_LABELS[a.skill] ?? a.skill;
  const flavor = `${a.name} (${label}) vs Tempo DC ${dc}`;
  if ( PROF_TOOLS.has(a.skill) ) await actor.rollToolCheck({ tool: a.skill, target: dc }, {}, { data: { flavor, flags } });
  else await actor.rollSkill({ skill: a.skill, target: dc }, {}, { data: { flavor, flags } });
});

/** An ability modifier, at least min. */
const abMod = (actor, ab, min = -99) => Math.max(min, Number(actor?.system?.abilities?.[ab]?.mod) || 0);
const pbOf = actor => Number(actor?.system?.attributes?.prof) || 0;

/** Temporary Hit Points don't stack: keep the higher. Returns a line for the card. */
async function giveTemp(target, amount, why) {
  if ( !target || !(amount > 0) ) return null;
  const hp = target.system.attributes.hp;
  const now = Number(hp.temp) || 0;
  if ( amount <= now ) return `${esc(target.name)} keeps ${now} temporary HP (${why} would give ${amount}).`;
  await target.update({ "system.attributes.hp.temp": amount });
  return `${esc(target.name)} gains <strong>${amount} temporary HP</strong> (${why}).`;
}

/** Healing; any beyond the maximum becomes temporary Hit Points (John, 2026-12-07). */
async function heal(target, amount, why) {
  if ( !target || !(amount > 0) ) return null;
  const hp = target.system.attributes.hp;
  const max = Number(hp.effectiveMax ?? hp.max) || 0;
  const value = Number(hp.value) || 0;
  const healed = Math.min(amount, Math.max(0, max - value));
  const extra = amount - healed;
  const lines = [];
  if ( healed ) {
    await target.update({ "system.attributes.hp.value": value + healed });
    lines.push(`${esc(target.name)} regains <strong>${healed} HP</strong> (${why}).`);
  }
  if ( extra ) lines.push(await giveTemp(target, extra, `${why}, beyond maximum HP`));
  return lines.filter(Boolean).join(" ");
}

/** Apply a successful Proficiency Action's automated parts. Returns { cost, lines }. */
async function applySuccess(a, actor, ship, targetId) {
  const lines = [];
  // Strain: a number, or "your <ability> modifier (minimum X) + plus". A negative number adds Strain (Overclock).
  let strain = 0;
  if ( typeof a.strain === "number" ) strain = a.strain;
  else if ( a.strain ) strain = abMod(actor, a.strain.ab, a.strain.min ?? 0) + (a.strain.plus ?? 0);
  const cost = { tempoGain: a.tempo ?? 1, strainDelta: -strain };
  const crew = ship ? crewActors(ship) : [];
  const target = targetId ? game.actors.get(targetId) : null;
  if ( a.thp ) {
    const amount = (a.thp.pb ? pbOf(actor) : 0) + (a.thp.ab ? abMod(actor, a.thp.ab) : 0);
    const n = Math.max(a.thp.min ?? 1, amount);
    const who = a.thp.who === "all" ? (crew.length ? crew : [actor]) : [target ?? actor];
    for ( const t of who ) lines.push(await giveTemp(t, n, a.name));
  }
  if ( a.comfort ) {
    const n = Math.max(1, pbOf(actor) + abMod(actor, "con"));
    let t = target ?? actor;
    if ( a.comfort === "lowest" ) {
      const pool = crew.length ? crew : [actor];
      t = pool.reduce((lo, c) => ((Number(c.system.attributes.hp.value) || 0) < (Number(lo.system.attributes.hp.value) || 0) ? c : lo), pool[0]);
    }
    lines.push(await giveTemp(t, n, "Comfort Food"));
  }
  if ( a.heal ) {
    let amount = (a.heal.flat ?? 0) + (a.heal.pb ? pbOf(actor) : 0) + (a.heal.ab ? abMod(actor, a.heal.ab) : 0);
    if ( a.heal.dice ) amount += (await new Roll(a.heal.dice).evaluate()).total;
    lines.push(await heal(target ?? actor, Math.max(1, amount), a.name));
  }
  if ( a.speed && ship ) {
    const st = getState(ship);
    await setState(ship, { speed: st.speed + a.speed });
    lines.push(`${esc(ship.name)}: Speed ${st.speed} → <strong>${st.speed + a.speed}</strong>.`);
  }
  // Read the Omens (story #37): the roller's client rolls the Omen die and banks it (see the hook above).
  if ( a.omen ) lines.push(`${esc(actor?.name ?? "The Commander")} rolls the Omen die for ${esc(ship?.name ?? "the ship")} (its own roll card). It is banked until the end of the encounter: once, one crew member can replace one of their own d20 rolls with it, armed from the ship HUD.`);
  return { cost, lines: lines.filter(Boolean) };
}

/**
 * Read the Omens (story #37), on the client of the player who rolled it: on a success, roll the Omen die in
 * the open and bank it on the ship until the end of the encounter. The ship holds one; if it already has one,
 * this player chooses which number to keep. The active GM stores it (ship-state "bankOmen").
 */
Hooks.on("createChatMessage", message => {
  const f = message.flags?.[MODULE_ID]?.profAction;
  const roll = message.rolls?.[0];
  if ( !f || !roll || !PROF_BY_ID[f.id]?.omen || !message.isAuthor ) return;
  if ( roll.total < Math.max(MIN_DC, Number(f.dc) || 0) ) return;
  (async () => {
    const actor = message.getAssociatedActor?.();
    const scene = game.scenes.get(f.sceneId) ?? canvas.scene;
    const ship = (f.shipUuid ? fromUuidSync(f.shipUuid) : null) ?? shipActor(scene);
    if ( !ship ) return ui.notifications.warn("Read the Omens: no ship to bank the Omen die on.");
    const omen = await new Roll("1d20").evaluate();
    await omen.toMessage({ speaker: actor ? ChatMessage.implementation.getSpeaker({ actor }) : { alias: ship.name },
      flavor: `Read the Omens: the Omen die for ${ship.name}` });
    const value = omen.total;
    const have = ship.getFlag(MODULE_ID, "omen");
    let keep = false;
    if ( have && (Number(have.value) >= 1) ) {
      const pick = await foundry.applications.api.DialogV2.wait({
        window: { title: "Read the Omens: one Omen die" },
        content: `<p>${esc(ship.name)} already holds an Omen die of <strong>${Number(have.value)}</strong> (rolled by ${esc(have.by ?? "the Commander")}). The ship holds one at a time.</p><p>You rolled <strong>${value}</strong>.</p>`,
        buttons: [
          { action: "new", label: `Take the new number (${value})`, default: true },
          { action: "old", label: `Keep the old number (${Number(have.value)})` }
        ],
        rejectClose: false
      });
      keep = pick === "old";
    }
    const res = await request({ action: "bankOmen", uuid: ship.uuid, value, by: actor?.name ?? game.user.name, keep });
    if ( res && !res.ok ) ui.notifications.warn(res.error ?? "Read the Omens: the Omen die could not be banked.");
  })().catch(err => console.error(`${MODULE_ID} | Read the Omens`, err));
});

// The active GM reads the roll and applies the result.
Hooks.on("createChatMessage", message => {
  if ( !isActiveGM() ) return;
  const f = message.flags?.[MODULE_ID]?.profAction;
  const roll = message.rolls?.[0];
  if ( !f || !roll ) return;
  const a = PROF_BY_ID[f.id];
  if ( !a ) return;
  (async () => {
    const actor = message.getAssociatedActor?.();
    const scene = game.scenes.get(f.sceneId) ?? canvas.scene;
    const ship = (f.shipUuid ? fromUuidSync(f.shipUuid) : null) ?? shipActor(scene);
    const dc = Math.max(MIN_DC, Number(f.dc) || 0);
    const nat = roll.dice?.find(d => d.faces === 20)?.results?.find(r => r.active !== false)?.result;
    const success = roll.total >= dc;
    if ( !success ) {
      await ChatMessage.implementation.create({
        content: `<div class="no-crew-card"><h3>${esc(a.name)}: ${roll.total} vs DC ${dc}</h3><p>Failure: the Bonus Action is spent. No Strain.</p></div>`,
        speaker: actor ? ChatMessage.implementation.getSpeaker({ actor }) : { alias: ship?.name ?? "Bridge" },
        flags: { [MODULE_ID]: { crewResult: true } }
      });
      return;
    }
    const { cost, lines } = await applySuccess(a, actor, ship, f.targetId);
    const bits = [`success, +${cost.tempoGain} Tempo`];
    if ( nat === 20 ) { cost.tempoGain += 1; bits.push("natural 20, +1 Tempo"); }
    await applyCost(scene, cost, { actor, ship, label: `${a.name}: ${roll.total} vs DC ${dc} (${bits.join("; ")})` });
    const rest = (fullyAutomated(a) || a.omen) ? "" : `<p><strong>Apply:</strong> ${esc(a.text)}</p>`;
    if ( !lines.length && !rest ) return;  // the cost card already says everything
    await ChatMessage.implementation.create({
      content: `<div class="no-crew-card"><h3>${esc(a.name)}</h3>${lines.map(l => `<p>${l}</p>`).join("")}${rest}</div>`,
      speaker: actor ? ChatMessage.implementation.getSpeaker({ actor }) : { alias: ship?.name ?? "Bridge" },
      flags: { [MODULE_ID]: { crewResult: true } }
    });
  })().catch(err => console.error(`${MODULE_ID} | Proficiency Action`, err));
});
