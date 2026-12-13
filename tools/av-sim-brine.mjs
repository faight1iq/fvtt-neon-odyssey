// Ardent Velocity playtest simulator (Node). Plays many ship duels on a hex map with the book's rules and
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
    ship.mishaps.push({ sys, tier, hp: tier === "Standard" ? 40 : tier === "Major" ? 62 : 20, count: tier === "Standard" ? 4 : 3 });
    ship.stats.mishaps++;
  }
  checkDisabled(ship);
}
function checkDisabled(ship) {
  if ( ship.strain > ship.hp || [...CRIT].some(s => offline(ship, s)) ) ship.disabled = true;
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
  const adv = (opts.adv ? 1 : 0) - ((b.dis || impd) ? 1 : 0);
  const nat = d20(adv);
  const total = nat + checkBonus(ship, c, rules) + (opts.bonus ?? 0);
  ship.stats.shots++;
  // Deflector (per facing charges): +5 AC while the facing has charges; an attack whose total meets or beats
  // the base AC spends a charge, deflected or not.
  let ac = enemy.ac + enemy.acBonus;
  const face = facingHit(enemy, ship);
  if ( enemy.deflector && (enemy.deflector[face] > 0) ) { ac += 5; if ( total >= enemy.ac + enemy.acBonus ) enemy.deflector[face]--; }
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
  if ( nat === 20 ) { enemy.mishaps.push({ sys: SYSTEMS[Math.floor(rnd() * SYSTEMS.length)], tier, hp: 20, count: 3 }); enemy.stats.mishaps++; }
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
  for ( const c of deckCrew ) {
    const m = ship.mishaps[0];
    if ( !m ) break;
    if ( d20() + 5 >= d20() + 3 ) m.hp -= d(8) + ship.pb;
    if ( m.hp <= 0 ) { ship.mishaps.shift(); removeStrain(ship, m.tier === "Standard" ? 5 : m.tier === "Major" ? 10 : 2); }
  }
  for ( const m of [...ship.mishaps] ) {
    if ( rnd() < 0.5 ) addStrain(ship, roll(m.tier === "Standard" ? "3d6" : "2d6") / 3 | 0);
    m.count--;
    if ( m.count <= 0 ) { m.tier = m.tier === "Minor" ? "Standard" : "Major"; m.hp = m.tier === "Standard" ? 40 : 62; m.count = 4; }
  }
  checkDisabled(ship);
}

function shipTurn(ship, enemies, rules, log) {
  if ( ship.disabled ) return;
  const live = enemies.filter(e => !e.disabled);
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
    const pick = () => ship.weapons.filter(w => !fired.has(w) && !offline(ship, w.facing) && bears(w, ship, enemy))
      .sort((a, b) => diceOf(b.dmg).n * diceOf(b.dmg).f - diceOf(a.dmg).n * diceOf(a.dmg).f)[0];
    let w = pick();
    if ( w && ship.tempo >= 1 ) { fired.add(w); pay(ship, 1); attack(ship, enemy, w, c, rules, { adv: ctx.adv, bonus: ctx.atkBonus, dmgBonus: ctx.dmgBonus, extraDie: ctx.extraDie }); ctx.atkBonus = 0; ctx.dmgBonus = 0; ctx.extraDie = false; c.action = true; }
    w = pick();
    if ( w && !c.bonus && ship.tempo >= 4 ) { fired.add(w); pay(ship, 2); attack(ship, enemy, w, c, rules, { adv: ctx.adv }); c.bonus = true; }
    if ( enemy.disabled ) return;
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
    sizeN: 2, dexmod: 5, stationBonus: s.stationBonus ?? {},
    weapons: s.weapons.map(w => ({ ...w })), deflector: s.deflector ? { bow: 5, port: 5, starboard: 5, aft: 5 } : null,
    ablative: s.ablative ?? 0, ablativeMax: s.ablative ?? 0, ablativeRegen: s.ablativeRegen ?? 0,
    tempo: 0, strain: 0, speed: 0, bands: 0, turns: 0, mishaps: [], hitsOnArmor: 0,
    crew: s.crew.map(c => ({ ...c, hasProf: c.kind === "pc" })), disabled: false, acBonus: 0,
    stats: { shots: 0, hits: 0, dmg: 0, gain: 0, gainOk: 0, prof: 0, profOk: 0, mishaps: 0, tempoSum: 0, turns: 0 } };
  ship.tempo = ship.crew.length + ship.pb;
  return ship;
}
const PCc = role => ({ role, kind: "pc", pb: 3, skill: 6 });
const HIRED = role => ({ role, kind: "crew", rating: 4 });
const VET = role => ({ role, kind: "crew", rating: 6 });
const LANCE = f => ({ name: "Laser Lance (Small)", facing: f, range: "PB–Short", dmg: "2d6", delivery: "Lance", size: "Small" });
const ION = { name: "Ion Bolter (Small)", facing: "bow", range: "Short–Long", dmg: "2d4", delivery: "Bolter", size: "Small" };

// MT (John, 2026-12-12): each item's Mishap value halved (decimals allowed), summed, x -1, rounded up;
// then +1 per extra drive. Eleventh Hour 8.5 -> 9, +1 = 10; Scylla 8; Charybdis 7.5 -> 8.
const MT_HALF = { "Eleventh Hour": 10, "Scylla": 8, "Charybdis": 8 };
function fleet(hpMode, mtScale) {
  const mtOf = m => mtScale === "half-items" ? null : Math.round(m * mtScale);
  const hpOf = (base, mt) => base + (hpMode === "base" ? 0 : hpMode === "half" ? Math.floor(mt / 2) : mt);
  const eh = { name: "Eleventh Hour", ac: 19, mt: mtOf(18), base: 26, speed: 6, deflector: true, ablative: 5, ablativeRegen: 2, stationBonus: { gunner: 1 },
    weapons: [ION, { ...ION }, LANCE("port"), LANCE("starboard")],
    crew: [PCc("commander"), PCc("helmsman"), PCc("navigator"), PCc("engineer"), PCc("gunner"), HIRED("gunner"), HIRED("medic"), HIRED("deck")] };
  const pir = (name, mt, extra) => ({ name, ac: 18, mt: mtOf(mt), base: 24, speed: 6, weapons: [LANCE("bow")],
    crew: [VET("commander"), VET("pilot"), VET("navigator"), VET("engineer"), VET("gunner")], ...extra });
  const sc = pir("Scylla", 16, { ablative: 5, ablativeRegen: 2 });
  const ch = pir("Charybdis", 15, { stationBonus: { gunner: 1 } });
  for ( const s of [eh, sc, ch] ) { if ( mtScale === "half-items" ) s.mt = MT_HALF[s.name]; s.hp = hpOf(s.base, s.mt); }
  if ( hpMode === "final" ) {   // the Foundry actors after the rebuild (HP = hull HP + MT)
    Object.assign(eh, { hp: 36, mt: 10 }); Object.assign(sc, { hp: 33, mt: 9 }); Object.assign(ch, { hp: 32, mt: 8 });
  }
  return [eh, sc, ch];
}

// Ion torpedo (John, 2026-12-12): each pirate launches one at the start of the fight (its first turn, as its
// Gunner's Fire). Module rules (torpedoes.mjs): homing, Speed 13, stops at Point Blank; the target makes a DEX save
// (Small DC 15, Medium DC 14). Fail: warhead dice + launcher PB, Mishap Minor (Small) / Standard (Medium), and the
// Ion warhead adds an Electrical Mishap on a hit. Success: it misses and keeps chasing; spent after 3 misses or 3
// turns. Shoot it Down: inside Short range, a gunner whose gun faces it may attack it as a Reaction (AC 16; a hit
// for 5 or more destroys it).
let TRAVEL = false, FAR = false;
const TORP = { Small: { dice: "2d6", dc: 15, tier: "Minor" }, Medium: { dice: "4d6", dc: 14, tier: "Standard" } };
function torpedoTurn(t, stats) {
  const target = t.target;
  if ( t.gone || target.disabled ) return;
  t.turns++;
  if ( t.dist !== undefined ) {
    t.dist = Math.max(1, t.dist - 4);
    if ( t.dist > 2 ) { if ( t.turns >= 3 ) t.gone = true; return; }   // still closing, outside Short range
  }
  // Shoot it Down: each of the target's gunners with a gun facing the torpedo's approach, once each per torpedo turn.
  const face = facingHit(target, t.launcher);
  for ( const c of target.crew.filter(c => c.role === "gunner" && !c.torpReact) ) {
    const gun = target.weapons.find(w => w.facing === face && !offline(target, w.facing)) ?? (rnd() < 0.5 ? target.weapons[0] : null);
    if ( !gun ) continue;
    c.torpReact = true; stats.shootAttempts++;
    const nat = d20();
    if ( nat !== 1 && (nat === 20 || nat + checkBonus(target, c, "new") >= 16) ) {
      const dd = diceOf(gun.dmg);
      if ( roll(`${dd.n}d${dd.f}`) + target.pb >= 5 ) { t.gone = true; stats.shotDown++; return; }
    }
  }
  const T = TORP[t.size];
  const save = d20() + target.dexmod + target.pb;
  if ( save >= T.dc ) { t.misses++; stats.dodged++; if ( t.misses >= 3 || t.turns >= 3 ) t.gone = true; return; }
  let dmg = roll(T.dice) + t.launcher.pb;
  const helm = target.crew.find(x => ["helmsman", "pilot", "copilot"].includes(x.role) && !x.reaction);
  if ( helm && dmg >= 6 && target.tempo >= 3 ) { helm.reaction = true; pay(target, 2); if ( d20() + checkBonus(target, helm, "new") >= 8 + dmg ) dmg = Math.ceil(dmg / 2); }
  if ( target.ablative > 0 ) { const soak = Math.min(target.ablative, dmg); target.ablative -= soak; dmg -= soak; }
  stats.torpHits++; stats.torpDmg += dmg;
  target.mishaps.push({ sys: SYSTEMS[Math.floor(rnd() * SYSTEMS.length)], tier: "Minor", hp: 20, count: 3, electrical: true }); target.stats.mishaps++;
  addStrain(target, dmg, T.tier, true);
  t.gone = true;
}

function battle(hpMode, mtScale, torpSize = null, stats = null) {
  const [eh, sc, ch] = fleet(hpMode, mtScale);
  const A = makeCustom(eh, "A", { q: 0, r: 3, f: 0 });
  const far = FAR;   // start the pirates 9 hexes out (the live test's distance) instead of 6
  const B1 = makeCustom(sc, "B", far ? { q: -5, r: -1, f: 2 } : { q: -3, r: 0, f: 2 }), B2 = makeCustom(ch, "B", far ? { q: 5, r: -6, f: 4 } : { q: 3, r: -3, f: 4 });
  const all = [A, B1, B2];
  const order = all.map(s => ({ s, i: d20() + s.dexmod + rnd() })).sort((a, b) => b.i - a.i).map(x => x.s);
  let round = 0;
  const over = () => A.disabled || B1.disabled || B2.disabled;   // the pirates break off when one is Disabled
  const torps = [];
  while ( round < 20 && !over() ) {
    round++;
    for ( const c of A.crew ) c.torpReact = false;
    for ( const s of order ) {
      if ( torpSize && (round === 1) && (s.side === "B") && !s.disabled ) { pay(s, 1); torps.push({ launcher: s, target: A, size: torpSize, turns: 0, misses: 0, gone: false, dist: TRAVEL ? Math.max(1, hexDist(s, A) - 1) : undefined }); }
      shipTurn(s, s.side === "A" ? [B1, B2] : [A], "new");
      if ( over() ) break;
      // Each torpedo moves right after its launcher.
      for ( const t of torps.filter(t => t.launcher === s) ) { torpedoTurn(t, stats); if ( over() ) break; }
      if ( over() ) break;
    }
  }
  return { win: A.disabled ? "pirates" : (B1.disabled || B2.disabled) ? "party" : "draw", round, A, B1, B2 };
}

function run(hpMode, mtScale, n, torpSize = null) {
  SEED = 4242;
  const ts = { shootAttempts: 0, shotDown: 0, dodged: 0, torpHits: 0, torpDmg: 0 };
  const r = { party: 0, pirates: 0, draw: 0, rounds: [], ehStrain: 0, ehMishaps: 0, pirMishaps: 0, ehShots: 0, ehHits: 0, pShots: 0, pHits: 0 };
  let hp;
  for ( let i = 0; i < n; i++ ) {
    const b = battle(hpMode, mtScale, torpSize, ts);
    hp = [b.A.hp, b.B1.hp, b.B2.hp, b.A.mt, b.B1.mt, b.B2.mt];
    r[b.win]++; if ( b.win !== "draw" ) r.rounds.push(b.round);
    r.ehStrain += b.A.strain; r.ehMishaps += b.A.stats.mishaps; r.pirMishaps += b.B1.stats.mishaps + b.B2.stats.mishaps;
    r.ehShots += b.A.stats.shots; r.ehHits += b.A.stats.hits; r.pShots += b.B1.stats.shots + b.B2.stats.shots; r.pHits += b.B1.stats.hits + b.B2.stats.hits;
  }
  const avg = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0;
  const sorted = [...r.rounds].sort((a, b) => a - b);
  return { torpedo: torpSize ?? "none", torpedoesShotDown: +(ts.shotDown / n).toFixed(2), torpedoHitsPerFight: +(ts.torpHits / n).toFixed(2), torpedoDmgPerHit: +(ts.torpDmg / Math.max(1, ts.torpHits)).toFixed(1), hpMode, mtScale, "HP EH/Sc/Ch": hp.slice(0, 3).join("/"), "MT EH/Sc/Ch": hp.slice(3).join("/"),
    partyWin: Math.round(100 * r.party / n), pirateWin: Math.round(100 * r.pirates / n), draw: Math.round(100 * r.draw / n),
    rounds: avg(r.rounds), roundsMedian: sorted[Math.floor(sorted.length / 2)] ?? 0,
    ehStrainEnd: +(r.ehStrain / n).toFixed(1), ehMishaps: +(r.ehMishaps / n).toFixed(1), pirateMishaps: +(r.pirMishaps / n).toFixed(1),
    ehHit: Math.round(100 * r.ehHits / Math.max(1, r.ehShots)), pirateHit: Math.round(100 * r.pHits / Math.max(1, r.pShots)) };
}

const n = Number(process.argv[2]) || 2000;
const rows = [];
if ( process.argv[3] === "final" ) { TRAVEL = true; for ( const far of [false, true] ) { FAR = far; for ( const torp of [null, "Medium"] ) rows.push({ start: far ? "9 hexes" : "6 hexes", ...run("final", "half-items", n, torp) }); } }
else if ( process.argv[3] === "old" ) { for ( const mt of [1, 0.5] ) for ( const hp of ["base", "half", "full"] ) rows.push(run(hp, mt, n)); }
else for ( const torp of [null, "Small", "Medium"] ) for ( const hp of ["base", "half", "full"] ) rows.push(run(hp, "half-items", n, torp));
console.log(JSON.stringify(rows, null, 1));
