/*
 * Proficiency Actions at the table (John, 2026-12-08). The action table is scripts/proficiency-actions.mjs.
 *
 * - The HUD shows a Proficiency Action only to a player character proficient in its skill or tool (and the
 *   Deck Hand's only to a character whose one post is Any Station). See showProfAction().
 * - Using one (a Bonus Action, no Tempo) asks for the crew member it helps when it names one, then rolls the
 *   skill or tool against the ship's current Tempo (minimum 8).
 * - The active GM reads the roll: on a success it adds the Tempo, removes the Strain, applies healing,
 *   temporary Hit Points, Comfort Food and extra Speed, puts timed effects on the ship (story #39,
 *   ship-effects.mjs), and posts a card with buttons when an enemy ship must be chosen or a move waits for later.
 *   (Story #41) Auto-Doc heals at the start of each of the ship's turns; Put Pressure on It has a button that
 *   moves the Medic's bridge token to the crew member healed.
 *   (Story #42) Cook provisions (Coffee, Comfort Food, Sugar Rush) are given at once or picked with buttons, one
 *   card per crew member; Second Helpings posts the second card when the round changes. If You Can't Stand the Heat
 *   puts a fire resistance Active Effect on the Cook for as long as its ship effect lasts. Loose Bolt is a "dr" effect.
 *   Anything an entry doesn't cover is posted for the table. On a failure only the Bonus Action is spent (no
 *   Strain). A natural 20 adds 1 Tempo, as on any ability check.
 */
import { PROF_BY_ID, PROF_SKILL_LABELS, PROF_TOOLS, automated } from "./proficiency-actions.mjs";
import { actionShip, applyCost, shipActor } from "./crew-stations.mjs";
import { getState, setState, crewOf, baseActor, usesOwnStats, request, enqueue, activeMishaps, SYSTEM_LABELS } from "./ship-state.mjs";
import { addEffectLocal, describeEffect, postFxCard, fxButtonsHtml, registerFxButton, enemyTokens, tokenOf, crewUsers,
  card as fxCard, UNTIL_LABEL, postGhostCard, combatFor, effectsOf, updateEffectLocal, removeEffectsLocal, noTempoGain } from "./ship-effects.mjs";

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

/** How many crew members to pick before the roll (0 = none). crew "pb": up to the user's PB (Go Go Juice). */
const crewToPick = (a, actor) => (a.crew === "pb") ? Math.max(1, pbOf(actor))
  : Number(a.crew) || (((a.thp?.who === "one") || (a.heal?.who === "one") || (a.comfort === "one")) ? 1 : 0);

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
  let targetIds = [];
  const n = crewToPick(a, actor);
  if ( n ) {
    let crew = ship ? crewActors(ship) : [];
    if ( !crew.some(c => c.id === actor.id) ) crew.unshift(actor);
    // Put Pressure on It (story #41): only an injured crew member.
    if ( a.injured ) {
      crew = crew.filter(c => { const hp = c.system?.attributes?.hp ?? {}; return (Number(hp.value) || 0) < (Number(hp.effectiveMax ?? hp.max) || 0); });
      if ( !crew.length ) return ui.notifications.warn(`${a.name}: no crew member is injured.`);
    }
    const hpText = c => { const hp = c.system?.attributes?.hp ?? {}; return `HP ${hp.value ?? "?"}/${hp.max ?? "?"}${hp.temp ? `, temp ${hp.temp}` : ""}`; };
    if ( n === 1 ) {
      const opts = crew.map(c => `<option value="${c.id}">${esc(c.name)} (${hpText(c)})</option>`).join("");
      const id = await foundry.applications.api.DialogV2.prompt({
        window: { title: `${a.name}: crew member` },
        content: `<div class="form-group"><label>Crew member</label><select name="t">${opts}</select></div>`,
        ok: { label: "Roll", callback: (event, button) => button.form.elements.t.value },
        rejectClose: false
      });
      if ( !id ) return;
      targetIds = [id];
    } else {
      // Up to n crew members (Blessing of the Voyage: three).
      const rows = crew.map((c, i) => `<label class="nsf-row"><input type="checkbox" name="t" value="${c.id}" ${i < n ? "checked" : ""}> ${esc(c.name)} (${hpText(c)})</label>`).join("");
      const ids = await foundry.applications.api.DialogV2.prompt({
        window: { title: `${a.name}: up to ${n} crew members` },
        content: `<div class="nsf-list">${rows}</div><p class="hint">Up to ${n}; the first ${n} ticked count.</p>`,
        ok: { label: "Roll", callback: (event, button) => [...button.form.querySelectorAll('input[name="t"]:checked')].map(x => x.value).slice(0, n) },
        rejectClose: false
      });
      if ( !ids?.length ) return;
      targetIds = ids;
    }
  }
  const targetId = targetIds[0] ?? null;
  const flags = { [MODULE_ID]: { profAction: { id: a.id, dc, targetId, targetIds, sceneId: scene?.id, shipUuid: ship?.uuid ?? null } } };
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
async function applySuccess(a, actor, ship, targetId, targetIds = []) {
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
  // Timed ship effects (story #39).
  let moveEffect = null;
  if ( a.fx && ship ) {
    const ids = targetIds?.length ? targetIds : (targetId ? [targetId] : []);
    for ( const spec of a.fx ) {
      const base = { kind: spec.kind, label: a.name, until: spec.until ?? "shipTurn", once: !!spec.once, byName: actor?.name ?? "" };
      if ( spec.value != null ) base.value = fxValue(spec.value, actor);
      if ( spec.dice ) base.dice = spec.dice;
      if ( spec.save ) base.save = true;
      if ( spec.action ) base.action = spec.action;
      if ( spec.actions ) base.actions = [...spec.actions];
      if ( spec.attack ) base.attack = true;
      if ( spec.charges ) base.charges = spec.charges;
      if ( spec.damage ) base.damage = spec.damage;
      if ( base.until === "endTurn" ) base.turnOf = ship.uuid;
      const whoList = spec.who === "target" ? ids.slice(0, 1) : (spec.who === "targets" ? ids
        : ((spec.who === "self") && actor && (actor.type !== "vehicle")) ? [actor.id] : [null]);
      for ( const id of whoList ) {
        const who = id ? game.actors.get(id) : null;
        // Auto-Doc outside an encounter: the ship takes no turns, so the whole minute of healing happens now.
        if ( (spec.kind === "regen") && !combatFor(ship) ) {
          const n = (Number(base.value) || 0) * (Number(base.charges) || 1);
          lines.push(await heal(who ?? actor, n, `${a.name}, one minute outside an encounter: ${base.charges} × ${base.value}`));
          continue;
        }
        const entry = await enqueue(() => addEffectLocal(ship, { ...base, ...(who ? { crewId: who.id, crewName: who.name } : {}) }));
        if ( !entry?.id ) continue;
        lines.push(`${esc(shipLabel(ship))}: ${describeEffect(entry)}.`);
        if ( spec.button && (spec.kind === "move") ) moveEffect = entry;
        // If You Can't Stand the Heat (story #42): the resistance itself is an Active Effect on the character.
        if ( (spec.kind === "resist") && who ) await addResistance(who, ship, entry);
      }
    }
  }
  // Cook provisions (story #42): a set provision is given now (Go Go Juice); a chosen one waits on buttons.
  let provisionFor = [];
  if ( a.provision && ship ) {
    const ids = targetIds?.length ? targetIds : (targetId ? [targetId] : [actor?.id].filter(Boolean));
    if ( a.provision.kind ) {
      for ( const id of ids ) {
        const res = await enqueue(() => giveProvision(a.provision.kind, { ship, cook: actor, crew: game.actors.get(id), double: !!a.provision.double, label: a.name }));
        if ( res?.line ) lines.push(res.line);
      }
    } else provisionFor = ids;
  }
  return { cost, lines: lines.filter(Boolean), moveEffect, provisionFor };
}

/* -------------------------------------------- */
/*  If You Can't Stand the Heat (story #42)      */
/* -------------------------------------------- */
// The ship effect ("resist", until the end of the ship's next turn) carries the timing; an Active Effect on the
// character gives the damage resistance, so damage applied with applyDamage (Fire Mishaps) is halved. When the
// ship effect is gone, the active GM deletes the Active Effect.

async function addResistance(crew, ship, entry) {
  const type = entry.damage ?? "fire";
  const label = CONFIG.DND5E?.damageTypes?.[type]?.label ?? type;
  await crew.createEmbeddedDocuments("ActiveEffect", [{
    name: `${entry.label}: ${label} resistance`, img: "icons/svg/fire.svg",
    changes: [{ key: "system.traits.dr.value", mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: type }],
    flags: { [MODULE_ID]: { fxShip: ship.uuid, fxId: entry.id } }
  }]);
}

Hooks.on("updateActor", (ship, changes) => {
  if ( !isActiveGM() || (ship.type !== "vehicle") ) return;
  if ( !foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.effects`) ) return;
  const live = new Set(effectsOf(ship, "resist").map(e => e.id));
  for ( const crew of game.actors ) {
    if ( crew.type === "vehicle" ) continue;
    const gone = crew.effects.filter(ae => { const f = ae.flags?.[MODULE_ID]; return (f?.fxShip === ship.uuid) && !live.has(f.fxId); });
    if ( gone.length ) crew.deleteEmbeddedDocuments("ActiveEffect", gone.map(ae => ae.id));
  }
});

/* -------------------------------------------- */
/*  Cook provisions (story #42)                  */
/* -------------------------------------------- */
// Coffee: the crew member adds 1d4 to their next Station Check (a "check" effect, until the end of the encounter).
// Comfort Food: temporary Hit Points equal to the Cook's PB + Constitution modifier (minimum 1).
// Sugar Rush: the ship gains 1 Tempo. Doubled (Fresh Ingredients): 2d4, twice the temporary Hit Points, 2 Tempo.

const comfortHp = (cook, double) => Math.max(1, pbOf(cook) + abMod(cook, "con")) * (double ? 2 : 1);

/** Button labels for a provision card. */
function provisionButtons(cook, double) {
  return [
    { op: "coffee", label: `Coffee (+${double ? "2d4" : "1d4"} on the next Station Check)` },
    { op: "comfort", label: `Comfort Food (${comfortHp(cook, double)} temporary HP)` },
    { op: "sugar", label: `Sugar Rush (+${double ? 2 : 1} Tempo)` }
  ];
}

/** GM: give one provision. Returns { line, entry } (entry: the Coffee effect). */
async function giveProvision(kind, { ship, cook, crew, double = false, label = "" }) {
  const by = label ? `, ${label}` : "";
  if ( kind === "coffee" ) {
    if ( !crew ) return { line: "" };
    const entry = await addEffectLocal(ship, { kind: "check", provision: "coffee", dice: double ? "2d4" : "1d4", label: `Coffee${by}`,
      until: "encounter", once: true, crewId: crew.id, crewName: crew.name, byName: cook?.name ?? "" });
    return { line: `${esc(crew.name)} gets <strong>Coffee</strong>${double ? " (doubled)" : ""}: +${entry.dice} on their next Station Check.`, entry };
  }
  if ( kind === "comfort" ) {
    const line = await giveTemp(crew, comfortHp(cook, double), `Comfort Food${double ? ", doubled" : ""}${by}`);
    return { line: line ?? "" };
  }
  if ( kind === "sugar" ) {
    const n = double ? 2 : 1;
    const who = crew ? `${esc(crew.name)} gets <strong>Sugar Rush</strong>${double ? " (doubled)" : ""}: ` : "";
    const stop = noTempoGain(ship);
    if ( stop ) return { line: `${who}${esc(stop.label)} stops the Tempo (${n} lost).` };
    const st = getState(ship);
    await setState(ship, { tempo: st.tempo + n });
    return { line: `${who}${esc(shipLabel(ship))} gains ${n} Tempo (${st.tempo} → <strong>${st.tempo + n}</strong>).` };
  }
  return { line: "" };
}

/** Post the card on which the Cook picks a provision for one crew member. */
async function postProvisionCard(ship, { a, cook, crew, userId, double = false, seconds = false, replaceId = null, intro = [] }) {
  const title = (seconds === "second") ? `${a.name}: the second provision` : `${a.name}: a provision`;
  const note = seconds === "second" ? `<p>The new provision replaces the first${replaceId ? " (an unused Coffee from it is removed)" : ""}.</p>`
    : seconds ? "<p>Another provision follows at the start of the next round; it replaces this one.</p>" : "";
  return postFxCard({ ship, kind: "prof-provision", users: userId ? [userId] : [],
    speaker: cook ? ChatMessage.implementation.getSpeaker({ actor: cook }) : null,
    data: { id: a.id, cookId: cook?.id ?? null, crewId: crew?.id ?? null, userId, double, seconds, replaceId },
    html: `<div class="no-crew-card"><h3>${esc(title)}</h3>${intro.map(l => `<p>${l}</p>`).join("")}<p>Choose a provision for <strong>${esc(crew?.name ?? "the crew member")}</strong>${double ? " (doubled)" : ""}:</p>${note}
      ${fxButtonsHtml(provisionButtons(cook, double))}</div>` });
}

registerFxButton("prof-provision", async (ship, { card, op }) => {
  const d = card.data ?? {};
  const a = PROF_BY_ID[d.id];
  if ( !a || !["coffee", "comfort", "sugar"].includes(op) ) return { ok: false, error: "Unknown provision." };
  const cook = game.actors.get(d.cookId) ?? null, crew = game.actors.get(d.crewId) ?? null;
  const lines = [];
  // Second Helpings: the second provision replaces the first; an unused Coffee from the first is removed.
  if ( d.replaceId && effectsOf(ship, "check").some(e => e.id === d.replaceId) ) {
    await removeEffectsLocal(ship, [d.replaceId]);
    lines.push(`The first Coffee (unused) is replaced.`);
  }
  const res = await giveProvision(op, { ship, cook, crew, double: !!d.double, label: a.name });
  if ( res.line ) lines.unshift(res.line);
  // Second Helpings, first provision: another card at the start of the next round (now, outside an encounter).
  if ( d.seconds === true ) {
    const replaceId = res.entry?.id ?? null;
    if ( combatFor(ship) ) {
      await addEffectLocal(ship, { kind: "seconds", profId: a.id, label: a.name, until: "encounter", crewId: crew?.id ?? null, crewName: crew?.name ?? "",
        cookId: cook?.id ?? null, userId: d.userId ?? null, replaceId, byName: cook?.name ?? "" });
      lines.push(`The second provision comes at the start of the next round.`);
    } else {
      await postProvisionCard(ship, { a, cook, crew, userId: d.userId, seconds: "second", replaceId,
        intro: ["Outside an encounter there are no rounds: the second provision is ready now."] });
    }
  }
  return { ok: true, line: lines.join(" ") };
});

// Second Helpings: when the round changes, post the card for the second provision.
Hooks.on("updateCombat", (combat, changes, options) => {
  if ( !isActiveGM() || !combat.started || !("round" in changes) || (options?.direction === -1) ) return;
  const ships = new Map();
  for ( const cb of combat.combatants ) {
    const s = cb.token?.actor ?? cb.actor;
    if ( s?.type === "vehicle" ) ships.set(s.uuid, s);
  }
  for ( const ship of ships.values() ) {
    const list = effectsOf(ship, "seconds").filter(e => (e.round == null) || (Number(e.round) < Number(combat.round)));
    if ( !list.length ) continue;
    enqueue(async () => {
      await removeEffectsLocal(ship, list.map(e => e.id));
      for ( const e of list ) {
        const a = PROF_BY_ID[e.profId];
        if ( !a ) continue;
        await postProvisionCard(ship, { a, cook: game.actors.get(e.cookId) ?? null, crew: game.actors.get(e.crewId) ?? null,
          userId: e.userId ?? null, seconds: "second", replaceId: e.replaceId ?? null });
      }
    });
  }
});

/**
 * An effect value: a number, "pb" (the user's Proficiency Bonus) or { ab, pb } (one of the user's ability
 * modifiers, plus the Proficiency Bonus when pb is set).
 */
const fxValue = (v, actor) => (typeof v === "number") ? v : (v === "pb") ? pbOf(actor)
  : v?.ab ? abMod(actor, v.ab) + (v.pb ? pbOf(actor) : 0)
  : (typeof v?.pb === "number") ? v.pb * pbOf(actor) : 0;   // { pb: 2 }: twice the PB (Loose Bolt)
const shipLabel = ship => ship?.token?.name ?? ship?.name ?? "The ship";

/* -------------------------------------------- */
/*  Enemy-ship effects, picked with a button     */
/* -------------------------------------------- */
// (story #39) The success card of an action that names an enemy ship has one button per enemy ship on the sector
// map. The user who rolled (or the GM) clicks one; the active GM applies the effect to it.

const ENEMY = {
  // Bluff the Channel: the enemy ship loses 1 Tempo.
  async bluff(ship, enemy, tok, a) {
    const st = getState(enemy), after = Math.max(0, st.tempo - 1);
    await setState(enemy, { tempo: after });
    return { line: `${esc(tok.name)} loses ${st.tempo - after} Tempo (${st.tempo} → ${after}).` };
  },
  // We've Seen This Before: its AC and one weapon (whispered), and PB off its attacks on the ship until the user's next turn.
  async seen(ship, enemy, tok, a, actor, users) {
    const pb = pbOf(actor);
    await addEffectLocal(ship, { kind: "ac", value: pb, fromUuid: enemy.uuid, fromName: tok.name, label: a.name, until: "shipTurn", turnOf: ship.uuid, byName: actor?.name ?? "" });
    const weapons = enemy.items.filter(i => i.type === "weapon");
    const w = weapons.length ? weapons[Math.floor(Math.random() * weapons.length)] : null;
    const bd = w?.system?.damage?.base;
    const dmg = bd?.denomination ? `${Number(bd.number) || 1}d${bd.denomination}${bd.bonus ? ` + ${bd.bonus}` : ""}` : "";
    const range = w?.flags?.[MODULE_ID]?.rangeBand ?? w?.flags?.[MODULE_ID]?.component?.info?.Range ?? "";
    const wText = w ? `<strong>${esc(w.name)}</strong>${range ? `, range ${esc(range)}` : ""}${dmg ? `, damage ${esc(dmg)} + the ship's PB` : ""}${w.labels?.toHit ? `, attack ${esc(w.labels.toHit)}` : ""}` : "no weapons";
    await fxCard(ship, `<h3>${esc(a.name)}: ${esc(tok.name)}</h3><p>AC <strong>${Number(enemy.system?.attributes?.ac?.value) || "?"}</strong>. One of its weapons: ${wText}.</p>`,
      { whisper: whisperTo(users) });
    return { line: `${esc(tok.name)}: its attacks against ${esc(shipLabel(ship))} take −${pb} (${esc(a.name)}) ${UNTIL_LABEL.shipTurn.replace("its", "your")}. Its AC and one weapon are whispered to ${esc(names(users))}.` };
  },
  // Status Report: its HP, Strain and Mishaps (whispered).
  async status(ship, enemy, tok, a, actor, users) {
    const hp = Number(enemy.system?.attributes?.hp?.max) || 0, st = getState(enemy);
    const mishaps = activeMishaps(enemy);
    const list = mishaps.length ? `<ul>${mishaps.map(m => `<li>${esc(m.name)} (${esc(m.tier ?? "")}) on ${esc(SYSTEM_LABELS[m.system] ?? m.system)}</li>`).join("")}</ul>` : "<p>No Mishaps.</p>";
    await fxCard(ship, `<h3>${esc(a.name)}: ${esc(tok.name)}</h3><p>HP <strong>${hp}</strong>, Strain <strong>${st.strain}</strong> (${Math.max(0, hp - st.strain)} before it is Disabled), Tempo ${st.tempo}.</p><p>Mishaps: ${mishaps.length}</p>${list}`,
      { whisper: whisperTo(users) });
    return { line: `${esc(tok.name)}: its HP, Strain and Mishaps are whispered to ${esc(names(users))}.` };
  },
  // Feint: the enemy's next action against the ship costs it 1 more Tempo.
  async feint(ship, enemy, tok, a, actor) {
    await addEffectLocal(enemy, { kind: "tax", value: 1, against: ship.uuid, againstName: shipLabel(ship), label: a.name, until: "encounter", once: true, byName: actor?.name ?? "" });
    return { line: `${esc(tok.name)}'s next attack or Electronic Warfare against ${esc(shipLabel(ship))} costs it 1 more Tempo.` };
  },
  // Game of Chicken: on its next turn it must end farther away than it started, or lose 2 Tempo.
  async chicken(ship, enemy, tok, a, actor) {
    const mine = tokenOf(ship);
    if ( !mine || (mine.parent !== tok.parent) ) return { error: "Both ships must be on the same sector map." };
    await addEffectLocal(enemy, { kind: "chicken", fromToken: mine.uuid, fromName: mine.name, label: a.name, until: "encounter", byName: actor?.name ?? "" });
    return { line: `On its next turn ${esc(tok.name)} must end farther from ${esc(mine.name)} than it started, or lose 2 Tempo (checked at the end of its turn).` };
  },
  // Hunter's Instinct: each time it moves before the user's next turn, the ship can move 1 hex toward or away.
  async hunter(ship, enemy, tok, a, actor, users) {
    await addEffectLocal(ship, { kind: "hunter", targetUuid: tok.uuid, targetName: tok.name, shipName: shipLabel(ship), charges: 0, label: a.name,
      until: "shipTurn", turnOf: ship.uuid, byUser: users[0] ?? null, byName: actor?.name ?? "" });
    return { line: `Each time ${esc(tok.name)} moves before your next turn, ${esc(shipLabel(ship))} gets a button to move 1 hex toward it or away from it, without Tempo.` };
  },
  // (story #40) Show of Force: the enemy ship gains no Tempo during its next turn.
  async noGain(ship, enemy, tok, a, actor) {
    await addEffectLocal(enemy, { kind: "noGain", label: a.name, until: "endTurn", turnOf: enemy.uuid, byName: actor?.name ?? "" });
    return { line: `${esc(tok.name)} can't gain Tempo during its next turn (Tempo it would gain from actions, checks and unused Speed is lost).` };
  },
  // Triangulate: the ship's next hit on that enemy this round deals extra damage equal to the user's Intelligence modifier.
  async triangulate(ship, enemy, tok, a, actor) {
    const v = abMod(actor, "int");
    await addEffectLocal(ship, { kind: "dmg", value: v, vsUuid: enemy.uuid, vsName: tok.name, label: a.name, until: "round", once: true, byName: actor?.name ?? "" });
    return { line: `${esc(shipLabel(ship))}'s next hit on ${esc(tok.name)} this round deals ${v >= 0 ? "+" : ""}${v} damage.` };
  },
  // Ghost Signature: hidden from that enemy until the ship attacks or the enemy beats the check total on Perception.
  async ghost(ship, enemy, tok, a, actor, users, data) {
    const dc = Number(data?.total) || 0;
    const e = await addEffectLocal(ship, { kind: "hidden", fromUuid: enemy.uuid, fromName: tok.name, dc, label: a.name, until: "encounter", byName: actor?.name ?? "" });
    await postGhostCard(ship, e);
    return { line: `${esc(shipLabel(ship))} is hidden from ${esc(tok.name)}: it can't target ${esc(shipLabel(ship))} until ${esc(shipLabel(ship))} attacks, or until it succeeds on a Perception check against ${dc} (the GM has a button for that).` };
  },
  // Hard Lock: the ship's first hit on it before the user's next turn knocks out one of its systems.
  async hardLock(ship, enemy, tok, a, actor, users) {
    await addEffectLocal(ship, { kind: "hardLock", vsUuid: enemy.uuid, vsName: tok.name, label: a.name, until: "shipTurn", turnOf: ship.uuid,
      once: true, byUser: users[0] ?? null, byName: actor?.name ?? "" });
    return { line: `${esc(shipLabel(ship))}'s first hit on ${esc(tok.name)} before your next turn knocks out one of its systems (weapons, engines or sensors: a button card after the hit) until the end of its next turn.` };
  },
  // Fake Lock: the enemy ship can't take Reactions until its next turn.
  async fakeLock(ship, enemy, tok, a, actor) {
    await addEffectLocal(enemy, { kind: "noReact", label: a.name, until: "shipTurn", turnOf: enemy.uuid, byName: actor?.name ?? "" });
    return { line: `${esc(tok.name)} can't take Reactions (Countermeasures, Shoot it Down, return fire, Divert Power to Shields, Roll with the Punch) until its next turn.` };
  },
  // Warning Shot: the enemy ship loses 1 Tempo; fleeing or surrendering is the GM's call.
  async warn(ship, enemy, tok, a, actor) {
    const res = await ENEMY.bluff(ship, enemy, tok, a);
    return { line: `${res.line} If it is outmatched it may flee or surrender (GM's call).` };
  }
};
const whisperTo = users => [...new Set([...users, ...game.users.filter(u => u.isGM).map(u => u.id)])];
const names = users => users.map(id => game.users.get(id)?.name).filter(Boolean).join(", ") || "the GM";

registerFxButton("prof-enemy", async (ship, { card, arg }) => {
  const a = PROF_BY_ID[card.data?.id];
  const fn = a && ENEMY[a.enemy];
  if ( !fn ) return { ok: false, error: "Unknown action." };
  const tok = fromUuidSync(arg);
  const enemy = tok?.actor;
  if ( !enemy ) return { ok: false, error: "That ship is no longer on the map." };
  const actor = game.actors.get(card.data?.actorId) ?? null;
  const res = await fn(ship, enemy, tok, a, actor, card.users ?? [], card.data ?? {});
  if ( res?.error ) return { ok: false, error: res.error };
  return { ok: true, line: res.line };
});

// Put Pressure on It, I'll Be Right There! (story #41): move the Medic's token on the ship's bridge scene to the
// first free grid space beside the crew member's token (right, left, below, above, then the diagonals).
registerFxButton("prof-goto", async (ship, { card }) => {
  const d = card.data ?? {};
  const medic = game.actors.get(d.actorId), target = game.actors.get(d.targetId);
  if ( !medic || !target ) return { ok: false, error: "That crew member is gone." };
  const { bridgeOf } = await import("./ship-hud.mjs");
  const scenes = [bridgeOf(ship), canvas.scene, ...game.scenes].filter(Boolean);
  const isCrewTok = (t, id) => (t.actorId === id) && !t.getFlag(MODULE_ID, "mishapEntry");
  const scene = scenes.find(s => s.tokens.some(t => isCrewTok(t, medic.id)) && s.tokens.some(t => isCrewTok(t, target.id)));
  if ( !scene ) return { ok: false, error: `${medic.name} and ${target.name} need tokens on the same scene (the ship's bridge).` };
  const me = scene.tokens.find(t => isCrewTok(t, medic.id)), them = scene.tokens.find(t => isCrewTok(t, target.id));
  const g = scene.grid.size, dims = scene.dimensions;
  const w = me.width * g, h = me.height * g;
  const tw = them.width * g, th = them.height * g;
  const spots = [[tw, 0], [-w, 0], [0, th], [0, -h], [tw, th], [-w, th], [tw, -h], [-w, -h]].map(([dx, dy]) => ({ x: them.x + dx, y: them.y + dy }));
  const overlaps = p => scene.tokens.some(t => (t.id !== me.id) && !t.hidden && (t.actor?.type !== "vehicle")
    && (p.x < t.x + t.width * g) && (t.x < p.x + w) && (p.y < t.y + t.height * g) && (t.y < p.y + h));
  const inside = p => (p.x >= dims.sceneX) && (p.y >= dims.sceneY) && (p.x + w <= dims.sceneX + dims.sceneWidth) && (p.y + h <= dims.sceneY + dims.sceneHeight);
  const spot = spots.find(p => inside(p) && !overlaps(p)) ?? spots.find(inside);
  if ( !spot ) return { ok: false, error: `No room beside ${target.name}.` };
  await me.update({ x: Math.round(spot.x), y: Math.round(spot.y) });
  return { ok: true, line: `${esc(me.name)} moves to ${esc(them.name)} (${esc(d.label ?? "free action")}).` };
});

// Auto-Doc (story #41, kind "regen"): at the start of each of the ship's turns, the crew member regains Hit
// Points; the effect ends after its last turn (one minute: ten turns).
let regenDone = null;
Hooks.on("updateCombat", (combat, changes, options) => {
  if ( !isActiveGM() || !combat.started || (options?.direction === -1) ) return;
  if ( !("turn" in changes) && !("round" in changes) ) return;
  const ship = combat.combatant ? (combat.combatant.token?.actor ?? combat.combatant.actor) : null;
  if ( (ship?.type !== "vehicle") || !effectsOf(ship, "regen").length ) return;
  const key = `${combat.id}.${combat.round}.${combat.turn}`;
  if ( regenDone === key ) return;
  regenDone = key;
  enqueue(async () => {
    const lines = [];
    for ( const e of effectsOf(ship, "regen") ) {
      const who = game.actors.get(e.crewId);
      const left = (Number(e.charges) || 1) - 1;
      if ( who ) lines.push(await heal(who, Number(e.value) || 0, `${e.label}${e.byName ? `, ${e.byName}` : ""}`) || `${esc(who.name)}: ${esc(e.label)} heals nothing.`);
      if ( left > 0 ) await updateEffectLocal(ship, e.id, { charges: left });
      else await removeEffectsLocal(ship, [e.id]);
      lines.push(left > 0 ? `${esc(e.label)}: ${left} turn${left === 1 ? "" : "s"} left.` : `${esc(e.label)} ends (one minute).`);
    }
    if ( lines.length ) await fxCard(ship, lines.map(l => `<p>${l}</p>`).join(""));
  });
});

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
    const { cost, lines, moveEffect, provisionFor } = await applySuccess(a, actor, ship, f.targetId, f.targetIds ?? []);
    const bits = [`success, +${cost.tempoGain} Tempo`];
    if ( nat === 20 ) { cost.tempoGain += 1; bits.push("natural 20, +1 Tempo"); }
    await applyCost(scene, cost, { actor, ship, label: `${a.name}: ${roll.total} vs DC ${dc} (${bits.join("; ")})` });
    const speaker = actor ? ChatMessage.implementation.getSpeaker({ actor }) : { alias: ship?.name ?? "Bridge" };
    const userId = message.author?.id ?? null;
    // An action that names an enemy ship (story #39): one button per enemy ship on the sector map.
    if ( a.enemy && ship ) {
      const enemies = enemyTokens(ship);
      if ( enemies.length ) {
        await postFxCard({ ship, kind: "prof-enemy", speaker, users: userId ? [userId] : [],
          data: { id: a.id, actorId: actor?.id ?? null, total: roll.total },
          html: `<div class="no-crew-card"><h3>${esc(a.name)}: choose an enemy ship</h3>${lines.map(l => `<p>${l}</p>`).join("")}<p>${esc(a.text)}</p>
            ${fxButtonsHtml(enemies.map(t => ({ op: "enemy", arg: t.uuid, label: t.name })))}</div>` });
        return;
      }
      lines.push(`No enemy ship on ${esc(shipLabel(ship))}'s sector map to choose. Apply by hand: ${esc(a.text)}`);
    }
    // Predict the Pilot (story #39): the move waits on a button until the start of the ship's next turn.
    if ( moveEffect ) {
      await postFxCard({ ship, kind: "move", speaker, users: crewUsers(ship, userId), data: { effectId: moveEffect.id },
        html: `<div class="no-crew-card"><h3>${esc(a.name)}</h3>${lines.map(l => `<p>${l}</p>`).join("")}
          ${fxButtonsHtml([{ op: "forward", label: "Move 1 hex forward" }])}</div>` });
      return;
    }
    // Put Pressure on It (story #41): a button moves the Medic's bridge token to the crew member healed.
    const goTo = a.goTo && f.targetId && (f.targetId !== actor?.id) ? game.actors.get(f.targetId) : null;
    if ( goTo && ship && actor ) {
      await postFxCard({ ship, kind: "prof-goto", speaker, users: userId ? [userId] : [],
        data: { actorId: actor.id, targetId: goTo.id, label: a.name },
        html: `<div class="no-crew-card"><h3>${esc(a.name)}</h3>${lines.map(l => `<p>${l}</p>`).join("")}<p>${esc(actor.name)} can move to ${esc(goTo.name)}'s location as a free action.</p>
          ${fxButtonsHtml([{ op: "go", label: `Move to ${goTo.name}` }])}</div>` });
      return;
    }
    // Cook provisions picked with buttons (story #42): one card per crew member.
    if ( provisionFor?.length && ship ) {
      for ( const [i, id] of provisionFor.entries() ) {
        await postProvisionCard(ship, { a, cook: actor, crew: game.actors.get(id), userId, double: !!a.provision.double,
          seconds: !!a.provision.seconds, intro: i === 0 ? lines : [] });
      }
      return;
    }
    // Timed effects need a ship actor; without one (a bridge run from drawings) they are left to the table.
    const rest = (automated(a) && (ship || !(a.fx || a.enemy || a.provision))) ? "" : `<p><strong>Apply:</strong> ${esc(a.text)}</p>`;
    if ( !lines.length && !rest ) return;  // the cost card already says everything
    await ChatMessage.implementation.create({
      content: `<div class="no-crew-card"><h3>${esc(a.name)}</h3>${lines.map(l => `<p>${l}</p>`).join("")}${rest}</div>`,
      speaker, flags: { [MODULE_ID]: { crewResult: true } }
    });
  })().catch(err => console.error(`${MODULE_ID} | Proficiency Action`, err));
});
