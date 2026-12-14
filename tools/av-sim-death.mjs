// Ardent Velocity "to the death" simulator (Node), built from tools/av-sim-brine.mjs (John, 2026-12-13).
// Two ships fight until one's Strain is over its HP (the module's end state, ship-state.mjs disabledReason).
// A ship Disabled by Mishaps (2 on Power, Propulsion or Command) keeps its turns: it can't move or fire, its crew
// Corrects Mishaps, and it comes back online when the count drops. Mishap HP by tier 4/8/12/20/32, clearing one
// removes 2/5/10/15/25 Strain (module values). Ballistic weapons and missiles draw on magazines of their size; a
// missile attack can be met with Countermeasures (Navigator, 1 Tempo: Disadvantage).
// Usage: node tools/av-sim-death.mjs [fights per row, default 2000] [two|as2|cv1]   (cv1: one Corvette (CR))   (two: against 2 Scout Destroyers;
//        as2: against 2 Assault Scouts (CR))
// Older header from the Brine sim follows.
// reports hit rates, rounds to Disable, Tempo and Strain. Two rule sets:
//   old: Station Check = skill modifier (PC) or crew rating + ship PB; Maneuver = Bonus Action, 1 Tempo; no Proficiency Actions
//   new: Station Check = character PB (PC) or crew rating + ship PB; Maneuver free at the start of the turn;
//        PCs get one Proficiency Action (Bonus Action) a turn.
// Simplifications (see report): no torpedoes or missile racks, no firing on the move, mishaps abstracted.
import fs from "node:fs";

const SHIPS = {};
let SEED = 12345;
const rnd = () => { SEED = (SEED * 1103515245 + 12345) & 0x7fffffff; return SEED / 0x7fffffff; };
const d = n => 1 + Math.floor(rnd() * n);
const roll = (expr) => { const m = /^(\d+)d(\d+)$/.exec(expr ?? ""); if ( !m ) return 0; let t = 0; for ( let i = 0; i < +m[1]; i++ ) t += d(+m[2]); return t; };
const diceOf = expr => { const m = /^(\d+)d(\d+)$/.exec(expr ?? ""); return m ? { n: +m[1], f: +m[2] } : null; };
const d20 = (adv = 0) => { const a = d(20), b = d(20); return adv > 0 ? Math.max(a, b) : adv < 0 ? Math.min(a, b) : a; };

// ---- hex geometry (flat-top axial; facing 0 = up, directions clockwise) ----
const DIRS = [[0, -1], [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0]];
const px = (q, r) => ({ x: 1.5 * q, y: Math.sqrt(3) * (r + q / 2) });
const hexDist = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
function bearing(from, to) {           // degrees clockwise from up, 0..360
  const p = px(from.q, from.r), t = px(to.q, to.r);
  return (Math.atan2(t.x - p.x, -(t.y - p.y)) * 180 / Math.PI + 360) % 360;
}
function arcsTo(ship, target) {
  const rel = (bearing(ship, target) - ship.f * 60 + 360) % 360, e = 0.5, out = new Set();
  if ( rel <= 60 + e || rel >= 300 - e ) out.add("bow");
  if ( rel >= 60 - e && rel <= 120 + e ) out.add("starboard");
  if ( rel >= 120 - e && rel <= 240 + e ) out.add("aft");
  if ( rel >= 240 - e && rel <= 300 + e ) out.add("port");
  return out;
}
const BANDS = { PB: 1, Short: 2, Medium: 3, Long: 4, Extreme: 5 };
function rangeOf(w) { const [a, b] = String(w.range).split(/[–-]/); return { min: BANDS[a] ?? 2, max: BANDS[b ?? a] ?? 4 }; }
function bears(w, ship, target) {
  const dist = hexDist(ship, target), rg = rangeOf(w);
  if ( !arcsTo(ship, target).has(w.facing) ) return null;
  if ( dist > rg.max ) return null;
  if ( dist < rg.min ) return (w.delivery === "Bolter") ? { dis: true } : null;   // Bolters: Disadvantage at PB
  return { dis: false };
}
const FWD = n => n;                       // nth hex forward costs n
const TURN = [1, 3, 6, 12];               // nth turn

// ---- ships and crews ----
const SIZE_N = { Tiny: 1, Small: 2, Medium: 3, Large: 4 };
const SYSTEMS = ["command", "propulsion", "power", "navigation", "habitat", "bow", "port", "starboard", "aft", "armor"];
const CRIT = new Set(["command", "propulsion", "power"]);
function makeShip(name, side, pos, crew) {
  const s = SHIPS[name];
  return { name, side, q: pos.q, r: pos.r, f: pos.f, ac: s.ac, hp: s.hp, mt: s.mt, speedMax: s.speed, pb: s.prof ?? 2,
    sizeN: SIZE_N[s.size] ?? 2, dexmod: s.dexmod,
    weapons: s.weapons.filter(w => w.dmg && w.facing && w.range !== "Launch").map(w => ({ ...w })),
    tempo: 0, strain: 0, speed: 0, bands: 0, turns: 0, mishaps: [], hitsOnArmor: 0,
    crew, disabled: false, acBonus: 0, stats: { shots: 0, hits: 0, dmg: 0, gain: 0, gainOk: 0, prof: 0, profOk: 0, mishaps: 0, tempoSum: 0, turns: 0 } };
}
// crew: list of { role, kind: "pc"|"crew", skill (PC skill mod), pb (PC proficiency), rating (crew) }
function crewList(stations, kind, opts) {
  return stations.map(roles => {
    const role = roles.includes("pilot") ? "pilot" : roles.includes("copilot") ? "copilot" : roles[0];
    return { role, kind, skill: opts.skill ?? 5, pb: opts.pb ?? 2, rating: opts.rating ?? 4, hasProf: kind === "pc" };
  });
}
function checkBonus(ship, c, rules) {     // station check / attack bonus
  const sb = (ship.stationBonus?.[c.role] ?? 0);
  if ( c.kind === "crew" ) return c.rating + ship.pb + sb;
  return (rules === "old" ? c.skill : c.pb) + ship.pb + sb;
}
const gainBonus = c => c.kind === "crew" ? c.rating : c.skill;    // Gain Tempo: any skill (PC) or rating

// ---- strain and mishaps ----
const TIERS = ["Minor", "Standard", "Major", "Critical", "Catastrophic"];
const MHP = { Minor: 4, Standard: 8, Major: 12, Critical: 20, Catastrophic: 32 };
const CLEAR = { Minor: 2, Standard: 5, Major: 10, Critical: 15, Catastrophic: 25 };
function impaired(ship, sys) { return ship.mishaps.filter(m => m.sys === sys).length >= 1; }
function offline(ship, sys) { return ship.mishaps.filter(m => m.sys === sys).length >= ship.sizeN; }
function shipImpaired(ship) { return [...CRIT].some(s => impaired(ship, s)); }
function addStrain(ship, n, tier = "Minor", fromHit = false) {
  if ( n <= 0 ) return;
  const before = ship.strain;
  ship.strain += n;
  if ( ship.strain > ship.mt ) {
    let sys = fromHit && ship.hitsOnArmor < 2 ? "armor" : SYSTEMS[Math.floor(rnd() * SYSTEMS.length)];
    if ( fromHit && ship.hitsOnArmor < 2 ) ship.hitsOnArmor++;
    ship.mishaps.push({ sys, tier, hp: MHP[tier], count: 3 });
    ship.stats.mishaps++;
  }
  checkDisabled(ship);
}
function checkDisabled(ship) {
  // Dead: Strain over HP (final). Disabled: dead, or a critical system offline (can come back).
  if ( ship.strain > ship.hp ) ship.dead = true;
  ship.disabled = !!ship.dead || [...CRIT].some(s => offline(ship, s));
  if ( ship.disabled && !ship.dead ) ship.everDisabled = true;
}
function removeStrain(ship, n) { ship.strain = Math.max(0, ship.strain - n); }
function pay(ship, n) { if ( ship.tempo >= n ) ship.tempo -= n; else { const short = n - ship.tempo; ship.tempo = 0; addStrain(ship, 2 * short); } }

// ---- turn ----
function expectedDmg(ship, target) {
  let t = 0;
  for ( const w of ship.weapons ) { if ( offline(ship, w.facing) ) continue; const b = bears(w, ship, target); if ( b ) { const dd = diceOf(w.dmg); t += (dd.n * (dd.f + 1) / 2 + ship.pb) * (b.dis ? 0.35 : 0.55); } }
  return t;
}
function planMove(ship, enemy) {
  // Enumerate up to 4 steps (F/L/R) within Speed; score = my bearing damage - 0.6 * enemy's + 0.25 * Tempo from banked Speed.
  let best = { seq: [], score: -1e9 };
  const start = { q: ship.q, r: ship.r, f: ship.f, bands: ship.bands, turns: ship.turns, speed: ship.speed };
  const rec = (st, seq) => {
    const me = { ...ship, q: st.q, r: st.r, f: st.f };
    const sc = expectedDmg(me, enemy) - 0.6 * expectedDmg(enemy, me) + 0.25 * Math.ceil(st.speed / 2) - (hexDist(me, enemy) === 0 ? 50 : 0);
    if ( sc > best.score ) best = { seq: [...seq], score: sc };
    if ( seq.length >= 4 ) return;
    const fc = FWD(st.bands + 1);
    if ( st.speed >= fc ) { const [dq, dr] = DIRS[st.f]; rec({ ...st, q: st.q + dq, r: st.r + dr, bands: st.bands + 1, speed: st.speed - fc }, [...seq, "F"]); }
    const tc = TURN[st.turns];
    if ( tc && st.speed >= tc ) {
      rec({ ...st, f: (st.f + 5) % 6, turns: st.turns + 1, speed: st.speed - tc }, [...seq, "L"]);
      rec({ ...st, f: (st.f + 1) % 6, turns: st.turns + 1, speed: st.speed - tc }, [...seq, "R"]);
    }
  };
  rec(start, []);
  return best.seq;
}
function doMove(ship, m) {
  if ( m === "F" ) { const c = FWD(ship.bands + 1); const [dq, dr] = DIRS[ship.f]; ship.q += dq; ship.r += dr; ship.bands++; ship.speed -= c; }
  else { const c = TURN[ship.turns]; ship.f = (ship.f + (m === "L" ? 5 : 1)) % 6; ship.turns++; ship.speed -= c; }
}
function attack(ship, enemy, w, c, rules, opts = {}) {
  const b = bears(w, ship, enemy);
  if ( !b ) return;
  const impd = shipImpaired(ship) || impaired(ship, w.facing);
  let counter = false;
  if ( w.delivery === "Missile" ) {
    const nav = enemy.crew.find(x => x.role === "navigator" && !x.reaction);
    if ( nav && enemy.tempo >= 3 && !enemy.disabled ) { nav.reaction = true; pay(enemy, 1); counter = true; enemy.stats.counter = (enemy.stats.counter ?? 0) + 1; }
  }
  const adv = Math.max(-1, Math.min(1, (opts.adv ? 1 : 0) - ((b.dis || impd || counter) ? 1 : 0)));
  const nat = d20(adv);
  const total = nat + checkBonus(ship, c, rules) + (opts.bonus ?? 0);
  ship.stats.shots++;
  // Deflector (John, 2026-12-13): one pool of charges per ship; +5 AC while it has charges; a charge is spent
  // only when that turns a hit into a miss.
  let ac = enemy.ac + enemy.acBonus;
  if ( enemy.deflector > 0 ) { ac += 5; if ( nat !== 20 && total >= ac - 5 && total < ac ) enemy.deflector--; }
  if ( nat === 1 ) { addStrain(ship, 1); return; }
  if ( nat !== 20 && total < ac ) return;
  ship.stats.hits++;
  const dd = diceOf(w.dmg);
  let dmg = roll(`${dd.n * (nat === 20 ? 2 : 1) + (opts.extraDie ? 1 : 0)}d${dd.f}`) + ship.pb + (opts.dmgBonus ?? 0);
  // Roll with the Punch: the target's Helmsman (2 Tempo) when the hit is big.
  const helm = enemy.crew.find(x => ["helmsman", "pilot", "copilot"].includes(x.role) && !x.reaction);
  if ( helm && dmg >= 6 && enemy.tempo >= 3 && !enemy.disabled ) {
    helm.reaction = true; pay(enemy, 2);
    if ( d20(shipImpaired(enemy) ? -1 : 0) + checkBonus(enemy, helm, rules) >= 8 + dmg ) dmg = Math.ceil(dmg / 2);
  }
  ship.stats.dmg += dmg;
  if ( enemy.ablative > 0 ) { const soak = Math.min(enemy.ablative, dmg); enemy.ablative -= soak; dmg -= soak; }
  const tier = (w.size === "Medium") ? "Standard" : (w.size === "Large") ? "Major" : "Minor";
  if ( nat === 20 ) { enemy.mishaps.push({ sys: SYSTEMS[Math.floor(rnd() * SYSTEMS.length)], tier, hp: MHP[tier], count: 3 }); enemy.stats.mishaps++; }
  addStrain(enemy, dmg, tier, true);
}
function facingHit(target, from) {
  const rel = (bearing(target, from) - target.f * 60 + 360) % 360;
  return rel <= 45 || rel >= 315 ? "bow" : rel < 135 ? "starboard" : rel <= 225 ? "aft" : "port";
}
function gainTempo(ship, c) {
  const dc = Math.max(8, ship.tempo);
  const nat = d20();
  ship.stats.gain++;
  if ( nat + gainBonus(c) >= dc ) { ship.tempo += 2; ship.stats.gainOk++; } else addStrain(ship, 1);
  if ( nat === 20 ) ship.tempo += 1;
}
function profAction(ship, c, ctx) {
  const dc = Math.max(8, ship.tempo);
  ship.stats.prof++;
  if ( d20() + c.skill < dc ) return;
  ship.stats.profOk++;
  ship.tempo += 1;
  switch ( c.role ) {
    case "engineer": case "deck": removeStrain(ship, 2); break;
    case "gunner": case "pilot": ctx.dmgBonus += 3; break;
    case "helmsman": case "navigator": case "copilot": ship.acBonus = Math.max(ship.acBonus, 2); break;
    case "commander": ctx.atkBonus += 1; break;
    case "cook": ship.tempo += rnd() < 0.3 ? 1 : 0; break;
    default: break;   // medic: Tempo only (crew HP isn't modeled)
  }
}
function mishapPhase(ship, deckCrew) {
  // Deck crew Correct the worst Mishap; each Mishap left alone may hurt the ship and counts down.
  ship.mishaps.sort((a, b) => TIERS.indexOf(b.tier) - TIERS.indexOf(a.tier));
  for ( const c of deckCrew ) {
    const m = ship.mishaps[0];
    if ( !m ) break;
    if ( d20() + 5 >= d20() + 3 ) m.hp -= d(8) + ship.pb;
    if ( m.hp <= 0 ) { ship.mishaps.shift(); removeStrain(ship, CLEAR[m.tier]); ship.stats.cleared = (ship.stats.cleared ?? 0) + 1; }
  }
  for ( const m of [...ship.mishaps] ) {
    if ( rnd() < 0.5 ) addStrain(ship, roll(m.tier === "Standard" ? "3d6" : "2d6") / 3 | 0);
    m.count--;
    if ( m.count <= 0 ) { m.tier = TIERS[Math.min(4, TIERS.indexOf(m.tier) + 1)]; m.hp = MHP[m.tier]; m.count = 3; }
  }
  checkDisabled(ship);
}

const AMMO_COST = w => w.delivery === "Missile" ? 6 : /Ballistic/.test(w.name) ? 1 : 0;
const hasAmmo = (ship, w) => !AMMO_COST(w) || (ship.ammo?.[w.size] ?? 0) >= AMMO_COST(w);
function shipTurn(ship, enemies, rules, log) {
  if ( ship.dead ) return;
  checkDisabled(ship);
  if ( ship.disabled ) {
    // Disabled: no Maneuver, no shots. Up to three crew Correct, everyone else tries to Gain Tempo.
    for ( const c of ship.crew ) { c.action = false; c.bonus = false; c.reaction = false; }
    ship.stats.turns++; ship.stats.disabledTurns = (ship.stats.disabledTurns ?? 0) + 1;
    if ( ship.ablativeMax ) ship.ablative = Math.min(ship.ablativeMax, ship.ablative + ship.ablativeRegen);
    const fixers = ship.crew.filter(c => ["deck", "engineer", "commander"].includes(c.role)).slice(0, 3);
    for ( const c of ship.crew ) if ( !fixers.includes(c) ) gainTempo(ship, c);
    mishapPhase(ship, fixers);
    return;
  }
  const live = enemies.filter(e => !e.dead);
  if ( !live.length ) return;
  if ( ship.ablativeMax ) ship.ablative = Math.min(ship.ablativeMax, ship.ablative + ship.ablativeRegen);
  // Target: the enemy closest to being Disabled among those in reach, else the nearest.
  const room = e => (e.hp - e.strain) + (e.ablative ?? 0);
  const enemy = [...live].sort((a, b) => (expectedDmg(ship, b) > 0) - (expectedDmg(ship, a) > 0) || room(a) - room(b) || hexDist(ship, a) - hexDist(ship, b))[0];
  for ( const c of ship.crew ) { c.action = false; c.bonus = false; c.reaction = false; }
  ship.acBonus = 0;
  ship.stats.turns++;
  const helm = ship.crew.find(c => ["helmsman", "pilot", "copilot"].includes(c.role));
  // Maneuver
  ship.bands = 0; ship.turns = 0; ship.speed = 0;
  const propOff = offline(ship, "propulsion");
  if ( helm && !propOff ) {
    if ( rules === "old" ) { if ( ship.tempo >= 1 || true ) { pay(ship, 1); helm.bonus = true; } }
    ship.speed = ship.speedMax;
    doMove(ship, "F");
  }
  const ctx = { dmgBonus: 0, atkBonus: 0, adv: false, extraDie: false };
  const pcs = ship.crew.filter(c => c.kind === "pc" && c.hasProf);
  // Proficiency Actions first (they raise Tempo and set up the shots)
  if ( rules === "new" ) for ( const c of pcs ) { if ( !c.bonus ) { c.bonus = true; profAction(ship, c, ctx); } }
  // Engineer: Reroute Power to weapons with Tempo to spare, else Vent.
  for ( const c of ship.crew.filter(c => c.role === "engineer") ) {
    if ( ship.tempo >= 6 && expectedDmg(ship, enemy) > 0 ) { pay(ship, 2); addStrain(ship, 1); ctx.extraDie = true; c.action = true; }
    else if ( ship.strain >= 2 && ship.tempo >= 1 ) { pay(ship, 1); removeStrain(ship, 2); c.action = true; }
  }
  // Navigator: Target Lock when Tempo allows.
  for ( const c of ship.crew.filter(c => c.role === "navigator") ) if ( ship.tempo >= 5 ) { pay(ship, 2); ctx.adv = true; c.action = true; }
  // Commander: Rally (a d4 on the next attack).
  for ( const c of ship.crew.filter(c => c.role === "commander") ) if ( ship.tempo >= 3 ) { pay(ship, 1); ctx.atkBonus += 2.5; c.action = true; }
  // Move
  if ( helm && !propOff ) for ( const m of planMove(ship, enemy) ) doMove(ship, m);
  // Fire: gunners (and pilots) fire the best weapon that bears, then Let 'em Have It! with Tempo to spare.
  const fired = new Set();
  const shooters = ship.crew.filter(c => ["gunner", "pilot"].includes(c.role));
  const auto = shooters.length ? null : null;
  for ( const c of shooters ) {
    const pick = () => ship.weapons.filter(w => !fired.has(w) && !offline(ship, w.facing) && hasAmmo(ship, w) && bears(w, ship, enemy))
      .sort((a, b) => diceOf(b.dmg).n * diceOf(b.dmg).f - diceOf(a.dmg).n * diceOf(a.dmg).f)[0];
    let w = pick();
    if ( w && ship.tempo >= 1 ) { fired.add(w); pay(ship, 1); if ( AMMO_COST(w) ) ship.ammo[w.size] -= AMMO_COST(w); attack(ship, enemy, w, c, rules, { adv: ctx.adv, bonus: ctx.atkBonus, dmgBonus: ctx.dmgBonus, extraDie: ctx.extraDie }); ctx.atkBonus = 0; ctx.dmgBonus = 0; ctx.extraDie = false; c.action = true; }
    w = pick();
    if ( w && !c.bonus && ship.tempo >= 4 ) { fired.add(w); pay(ship, 2); if ( AMMO_COST(w) ) ship.ammo[w.size] -= AMMO_COST(w); attack(ship, enemy, w, c, rules, { adv: ctx.adv }); c.bonus = true; }
    if ( enemy.dead ) return;
  }
  // Everyone else with an Action left: Gain Tempo (deck crew Correct first).
  const deck = ship.crew.filter(c => c.role === "deck");
  for ( const c of ship.crew ) if ( !c.action && c.role !== "deck" ) gainTempo(ship, c);
  mishapPhase(ship, deck.length ? deck : ship.crew.filter(c => c.role === "medic" || c.role === "cook"));
  // Bank Speed
  ship.tempo += Math.ceil(ship.speed / 2);
  ship.stats.tempoSum += ship.tempo;
}


function makeCustom(def, side, pos) {
  const s = def;
  const ship = { name: s.name, side, q: pos.q, r: pos.r, f: pos.f, ac: s.ac, hp: s.hp, mt: s.mt, speedMax: s.speed, pb: 2,
    sizeN: 2, dexmod: s.dexmod ?? 5, stationBonus: s.stationBonus ?? {}, ammo: { ...(s.ammo ?? {}) },
    weapons: s.weapons.map(w => ({ ...w })), deflector: (typeof s.deflector === "number") ? s.deflector : (s.deflector ? 5 : 0),
    ablative: s.ablative ?? 0, ablativeMax: s.ablative ?? 0, ablativeRegen: s.ablativeRegen ?? 0,
    tempo: 0, strain: 0, speed: 0, bands: 0, turns: 0, mishaps: [], hitsOnArmor: 0,
    crew: s.crew.map(c => ({ ...c, hasProf: c.kind === "pc" && !c.noProf })), disabled: false, acBonus: 0,
    stats: { shots: 0, hits: 0, dmg: 0, gain: 0, gainOk: 0, prof: 0, profOk: 0, mishaps: 0, tempoSum: 0, turns: 0 } };
  ship.tempo = ship.crew.length + ship.pb;
  return ship;
}

// ---- the duel: Eleventh Hour (party) against the M-30 Scout Destroyer, to the death ----
const PC = role => ({ role, kind: "pc", pb: 3, skill: 6 });
// Hired crew roll their own stats (John, 2026-12-13): PB 2 at level 2, no Proficiency Actions.
const HIRED2 = role => ({ role, kind: "pc", pb: 2, skill: 4, noProf: true });
const NPC = rating => role => ({ role, kind: "crew", rating });
const LANCE = f => ({ name: "Laser Lance (Small)", facing: f, range: "PB–Short", dmg: "2d6", delivery: "Lance", size: "Small" });
const ION = () => ({ name: "Ion Bolter (Small)", facing: "bow", range: "Short–Long", dmg: "2d4", delivery: "Bolter", size: "Small" });
function ships(rating) {
  // From packs/_source (release 261213.12.55 plus commit 3f8a52f).
  const eh = { name: "Eleventh Hour", ac: 19, hp: 36, mt: 10, speed: 6, dexmod: 5, deflector: true, ablative: 5, ablativeRegen: 2,
    stationBonus: { gunner: 1 }, weapons: [ION(), ION(), LANCE("port"), LANCE("starboard")],
    // John's expected crew (claude/tep/eleventh-hour-expected-crew.md).
    crew: [PC("commander"), PC("helmsman"), HIRED2("navigator"), HIRED2("engineer"), PC("gunner"), HIRED2("gunner"), PC("medic"), PC("cook"), HIRED2("deck")] };
  const sd = { name: "M-30 Scout Destroyer", ac: 16, hp: 29, mt: 8, speed: 8, dexmod: 4, ammo: { Small: 12, Tiny: 24 },
    weapons: [{ name: "Ballistic Bolter (Small)", facing: "bow", range: "Short–Long", dmg: "2d4", delivery: "Bolter", size: "Small" },
      { name: "Boomer Missile (Tiny)", facing: "bow", range: "Short–Long", dmg: "1d6", delivery: "Missile", size: "Tiny" },
      { name: "Ballistic Bolter (Tiny)", facing: "aft", range: "Short–Long", dmg: "1d4", delivery: "Bolter", size: "Tiny" }],
    crew: ["deck", "commander", "helmsman", "navigator", "engineer", "gunner"].map(NPC(rating)) };
  return [eh, sd];
}
// Corvette (CR), M4-24 (John, 2026-12-13): Bolter (Small) bow, Lance (Tiny) port and starboard,
// Boomer Missile (Tiny) bow with a Tiny magazine (2 missiles), Tiny Deflector and Tiny Light Ablative.
function corvetteCR(rating) {
  return { name: "Corvette (CR)", ac: 18, hp: 34, mt: 10, speed: 9, dexmod: 5, deflector: 3, ablative: 2, ablativeRegen: 1,
    ammo: { Tiny: 12 },
    weapons: [{ name: "Blaster Bolter (Small)", facing: "bow", range: "Short–Long", dmg: "2d4", delivery: "Bolter", size: "Small" },
      { name: "Blaster Lance (Tiny)", facing: "port", range: "PB–Short", dmg: "1d6", delivery: "Lance", size: "Tiny" },
      { name: "Blaster Lance (Tiny)", facing: "starboard", range: "PB–Short", dmg: "1d6", delivery: "Lance", size: "Tiny" },
      { name: "Boomer Missile (Tiny)", facing: "bow", range: "Short–Long", dmg: "1d6", delivery: "Missile", size: "Tiny" }],
    crew: ["deck", "commander", "helmsman", "navigator", "engineer", "gunner"].map(NPC(rating)) };
}
let ENEMY1 = "";
function duel(rating, far) {
  const [ehDef, sdDef0] = ships(rating);
  const sdDef = ENEMY1 === "cv" ? corvetteCR(rating) : sdDef0;
  const A = makeCustom(ehDef, "A", { q: 0, r: 2, f: 0 });
  const B = makeCustom(sdDef, "B", { q: 0, r: far ? -7 : -2, f: 3 });
  const order = [A, B].map(s => ({ s, i: d20() + s.dexmod + rnd() })).sort((a, b) => b.i - a.i).map(x => x.s);
  let round = 0;
  while ( round < 30 && !A.dead && !B.dead ) {
    round++;
    for ( const s of order ) { shipTurn(s, s === A ? [B] : [A], "new"); if ( A.dead || B.dead ) break; }
  }
  return { win: A.dead ? "sd" : B.dead ? "eh" : "draw", round, A, B, firstEH: order[0] === A };
}
function row(rating, far, n) {
  SEED = 4242;
  const r = { eh: 0, sd: 0, draw: 0, rounds: [], winStrain: [], ehDisabled: 0, sdDisabled: 0, ehMish: 0, sdMish: 0, ehShots: 0, ehHits: 0, sdShots: 0, sdHits: 0,
    deflLeft: 0, missiles: 0, counter: 0, ehDisTurns: 0, sdDisTurns: 0, ehAbl: 0 };
  for ( let i = 0; i < n; i++ ) {
    const b = duel(rating, far);
    r[b.win]++;
    if ( b.win !== "draw" ) { r.rounds.push(b.round); const w = b.win === "eh" ? b.A : b.B; r.winStrain.push(w.strain / w.hp); }
    if ( b.A.everDisabled ) r.ehDisabled++; if ( b.B.everDisabled ) r.sdDisabled++;
    r.ehMish += b.A.stats.mishaps; r.sdMish += b.B.stats.mishaps;
    r.ehShots += b.A.stats.shots; r.ehHits += b.A.stats.hits; r.sdShots += b.B.stats.shots; r.sdHits += b.B.stats.hits;
    r.deflLeft += b.A.deflector; r.missiles += (24 - b.B.ammo.Tiny) / 6 | 0; r.counter += b.A.stats.counter ?? 0;
    r.ehDisTurns += b.A.stats.disabledTurns ?? 0; r.sdDisTurns += b.B.stats.disabledTurns ?? 0;
  }
  const avg = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0;
  const pct = x => Math.round(100 * x / n);
  const sorted = [...r.rounds].sort((a, b) => a - b);
  return { scoutCrew: rating === 4 ? "Regular +4" : "Veteran +6", start: far ? "9 hexes" : "4 hexes",
    ehWins: pct(r.eh), sdWins: pct(r.sd), draws30: pct(r.draw), rounds: avg(r.rounds), roundsMedian: sorted[Math.floor(sorted.length / 2)] ?? 0,
    roundsP90: sorted[Math.floor(sorted.length * 0.9)] ?? 0, winnerStrainPctOfHp: Math.round(100 * avg(r.winStrain)),
    ehEverDisabled: pct(r.ehDisabled), sdEverDisabled: pct(r.sdDisabled), ehDisabledTurns: +(r.ehDisTurns / n).toFixed(1), sdDisabledTurns: +(r.sdDisTurns / n).toFixed(1),
    ehMishaps: +(r.ehMish / n).toFixed(1), sdMishaps: +(r.sdMish / n).toFixed(1),
    ehHit: Math.round(100 * r.ehHits / Math.max(1, r.ehShots)), sdHit: Math.round(100 * r.sdHits / Math.max(1, r.sdShots)),
    ehDeflectorLeft: +(r.deflLeft / n).toFixed(1), sdMissilesFired: +(r.missiles / n).toFixed(1), countermeasures: +(r.counter / n).toFixed(1) };
}
// ---- two Scout Destroyers against the Eleventh Hour (John, 2026-12-13) ----
// The Eleventh Hour wins when both Scouts are dead; the Scouts win when the Eleventh Hour is dead.
// Assault Scout (CR), Colonial Republic build (John, 2026-12-13): Blaster weapons (no ammunition), Tiny Deflector
// (3 charges per facing) and Tiny Light Ablative (2 HP, regen 1).
function assaultScoutCR(rating) {
  return { name: "Assault Scout (CR)", ac: 18, hp: 36, mt: 12, speed: 9, dexmod: 5, deflector: 3, ablative: 2, ablativeRegen: 1,
    weapons: [{ name: "Blaster Bolter (Small)", facing: "bow", range: "Short–Long", dmg: "2d4", delivery: "Bolter", size: "Small" },
      ...["aft", "port", "starboard"].map(f => ({ name: "Blaster Lance (Tiny)", facing: f, range: "PB–Short", dmg: "1d6", delivery: "Lance", size: "Tiny" }))],
    crew: ["deck", "commander", "helmsman", "navigator", "engineer", "gunner"].map(NPC(rating)) };
}
let ENEMY = "sd";
function duel2(rating, far) {
  const [ehDef, sdDef0] = ships(rating);
  const sdDef = ENEMY === "as" ? assaultScoutCR(rating) : sdDef0;
  const A = makeCustom(ehDef, "A", { q: 0, r: 2, f: 0 });
  // The Scouts start side by side ahead of the Eleventh Hour, facing it: 4 hexes (or 9) out, two hexes apart.
  const B1 = makeCustom({ ...sdDef, name: "Scout 1" }, "B", far ? { q: -1, r: -6, f: 3 } : { q: -1, r: -1, f: 3 });
  const B2 = makeCustom({ ...sdDef, name: "Scout 2" }, "B", far ? { q: 1, r: -7, f: 3 } : { q: 1, r: -2, f: 3 });
  const all = [A, B1, B2];
  const order = all.map(s => ({ s, i: d20() + s.dexmod + rnd() })).sort((a, b) => b.i - a.i).map(x => x.s);
  let round = 0;
  const over = () => A.dead || (B1.dead && B2.dead);
  while ( round < 30 && !over() ) {
    round++;
    for ( const s of order ) { shipTurn(s, s === A ? [B1, B2] : [A], "new"); if ( over() ) break; }
  }
  return { win: A.dead ? "sd" : (B1.dead && B2.dead) ? "eh" : "draw", round, A, scouts: [B1, B2] };
}
function row2(rating, far, n) {
  SEED = 4242;
  const r = { eh: 0, sd: 0, draw: 0, rounds: [], ehStrainWin: [], killsWhenLost: 0, firstKillRound: [], ehDisabled: 0, ehShots: 0, ehHits: 0, sdShots: 0, sdHits: 0, ehMish: 0, deflLeft: 0 };
  for ( let i = 0; i < n; i++ ) {
    const b = duel2(rating, far);
    r[b.win]++;
    if ( b.win !== "draw" ) r.rounds.push(b.round);
    if ( b.win === "eh" ) r.ehStrainWin.push(b.A.strain / b.A.hp);
    if ( b.win === "sd" ) r.killsWhenLost += b.scouts.filter(x => x.dead).length;
    if ( b.A.everDisabled ) r.ehDisabled++;
    r.ehShots += b.A.stats.shots; r.ehHits += b.A.stats.hits; r.ehMish += b.A.stats.mishaps; r.deflLeft += b.A.deflector;
    for ( const x of b.scouts ) { r.sdShots += x.stats.shots; r.sdHits += x.stats.hits; }
  }
  const avg = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0;
  const pct = x => Math.round(100 * x / n);
  const sorted = [...r.rounds].sort((a, b) => a - b);
  return { scoutCrew: rating === 4 ? "Regular +4" : "Veteran +6", start: far ? "9 hexes" : "4 hexes",
    ehWins: pct(r.eh), scoutsWin: pct(r.sd), draws30: pct(r.draw), rounds: avg(r.rounds), roundsP90: sorted[Math.floor(sorted.length * 0.9)] ?? 0,
    ehStrainPctWhenWinning: Math.round(100 * avg(r.ehStrainWin)), scoutsKilledWhenEhLoses: r.sd ? +(r.killsWhenLost / r.sd).toFixed(2) : 0,
    ehEverDisabled: pct(r.ehDisabled), ehMishaps: +(r.ehMish / n).toFixed(1), ehDeflectorLeft: +(r.deflLeft / n).toFixed(1),
    ehHit: Math.round(100 * r.ehHits / Math.max(1, r.ehShots)), scoutHit: Math.round(100 * r.sdHits / Math.max(1, r.sdShots)) };
}

const N = Number(process.argv[2]) || 2000;
const out = [];
if ( process.argv[3] === "cv1" ) { ENEMY1 = "cv"; for ( const rating of [4, 6] ) for ( const far of [false, true] ) out.push(row(rating, far, N)); console.log(JSON.stringify(out, null, 1)); process.exit(0); }
if ( process.argv[3] === "as2" ) { ENEMY = "as"; for ( const rating of [4, 6] ) for ( const far of [false, true] ) out.push(row2(rating, far, N)); }
else if ( process.argv[3] === "two" ) { for ( const rating of [4, 6] ) for ( const far of [false, true] ) out.push(row2(rating, far, N)); }
else for ( const rating of [4, 6] ) for ( const far of [false, true] ) out.push(row(rating, far, N));
console.log(JSON.stringify(out, null, 1));
