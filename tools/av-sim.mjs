// Ardent Velocity playtest simulator (Node). Plays many ship duels on a hex map with the book's rules and
// reports hit rates, rounds to Disable, Tempo and Strain. Two rule sets:
//   old: Station Check = skill modifier (PC) or crew rating + ship PB; Maneuver = Bonus Action, 1 Tempo; no Proficiency Actions
//   new: Station Check = character PB (PC) or crew rating + ship PB; Maneuver free at the start of the turn;
//        PCs get one Proficiency Action (Bonus Action) a turn.
// Simplifications (see report): no torpedoes or missile racks, no firing on the move, mishaps abstracted.
import fs from "node:fs";

const SHIPS = JSON.parse(fs.readFileSync(new URL("./av-sim-ships.json", import.meta.url)));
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
  if ( c.kind === "crew" ) return c.rating + ship.pb;
  return (rules === "old" ? c.skill : c.pb) + ship.pb;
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
  const ac = enemy.ac + enemy.acBonus;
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
  const tier = (w.size === "Medium") ? "Standard" : (w.size === "Large") ? "Major" : "Minor";
  if ( nat === 20 ) { enemy.mishaps.push({ sys: SYSTEMS[Math.floor(rnd() * SYSTEMS.length)], tier, hp: 20, count: 3 }); enemy.stats.mishaps++; }
  addStrain(enemy, dmg, tier, true);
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

function shipTurn(ship, enemy, rules, log) {
  if ( ship.disabled ) return;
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

function duel(spec, rules) {
  const A = makeShip(spec.a.ship, "A", { q: 0, r: 3, f: 0 }, crewList(SHIPS[spec.a.ship].stations.length ? SHIPS[spec.a.ship].stations : [["pilot"]], spec.a.kind, spec.a));
  const B = makeShip(spec.b.ship, "B", { q: 0, r: -3, f: 3 }, crewList(SHIPS[spec.b.ship].stations.length ? SHIPS[spec.b.ship].stations : [["pilot"]], spec.b.kind, spec.b));
  for ( const s of [A, B] ) s.tempo = s.crew.length + s.pb;
  // initiative: d20 + DEX
  const order = (d20() + A.dexmod >= d20() + B.dexmod) ? [A, B] : [B, A];
  let round = 0;
  while ( round < 20 && !A.disabled && !B.disabled ) {
    round++;
    for ( const s of order ) { const e = s === A ? B : A; shipTurn(s, e, rules); if ( A.disabled || B.disabled ) break; }
  }
  return { winner: A.disabled && !B.disabled ? "B" : B.disabled && !A.disabled ? "A" : "draw", round, A, B };
}

function batch(spec, rules, n = 500) {
  const res = { A: 0, B: 0, draw: 0, rounds: [], a: { shots: 0, hits: 0, dmg: 0, gain: 0, gainOk: 0, prof: 0, profOk: 0, mishaps: 0, tempoSum: 0, turns: 0 }, b: null };
  res.b = { ...res.a };
  for ( let i = 0; i < n; i++ ) {
    const r = duel(spec, rules);
    res[r.winner]++; if ( r.winner !== "draw" ) res.rounds.push(r.round);
    for ( const k of Object.keys(res.a) ) { res.a[k] += r.A.stats[k]; res.b[k] += r.B.stats[k]; }
  }
  const avg = a => a.length ? (a.reduce((x, y) => x + y, 0) / a.length) : 0;
  const pct = (x, y) => y ? Math.round(100 * x / y) : 0;
  const side = s => ({ hit: pct(s.hits, s.shots), dmgPerTurn: +(s.dmg / Math.max(1, s.turns)).toFixed(1), gainOk: pct(s.gainOk, s.gain), profOk: pct(s.profOk, s.prof), tempoAvg: +(s.tempoSum / Math.max(1, s.turns)).toFixed(1), mishaps: +(s.mishaps / n).toFixed(1) });
  return { name: spec.name, rules, winA: pct(res.A, n), winB: pct(res.B, n), draw: pct(res.draw, n), rounds: +avg(res.rounds).toFixed(1), A: side(res.a), B: side(res.b) };
}

const PC = (ship, pb = 2, skill = 5) => ({ ship, kind: "pc", pb, skill });
const NPC = (ship, rating = 4) => ({ ship, kind: "crew", rating });
export const SPECS = [
  { name: "M-18 Fighter vs M-18 Fighter (Regular crews)", a: NPC("M-18 Fighter"), b: NPC("M-18 Fighter") },
  { name: "Swiffer (6 PCs, level 1) vs M-18 Fighter (Regular)", a: PC("S.S. Swiffer"), b: NPC("M-18 Fighter") },
  { name: "Swiffer (6 PCs, level 1) vs M-18 Fighter (Veteran)", a: PC("S.S. Swiffer"), b: NPC("M-18 Fighter", 6) },
  { name: "Swiffer (6 PCs, level 1) vs M-30 Scout Destroyer (Regular)", a: PC("S.S. Swiffer"), b: NPC("M-30 Scout Destroyer") },
  { name: "Swiffer (6 PCs, level 5: PB 3, skill +7) vs M-30 Scout Destroyer (Regular)", a: PC("S.S. Swiffer", 3, 7), b: NPC("M-30 Scout Destroyer") },
  { name: "Swiffer crewed by Regular hired crew vs M-30 Scout Destroyer (Regular)", a: NPC("S.S. Swiffer"), b: NPC("M-30 Scout Destroyer") },
  { name: "M-34 Destiny (10 PCs-style crew, level 1) vs M-38 Frigate (Regular)", a: PC("M-34 Destiny"), b: NPC("M-38 Frigate") },
  { name: "M-34 Assault Destroyer vs M-38 Frigate (Regular crews)", a: NPC("M-34 Assault Destroyer"), b: NPC("M-38 Frigate") }
];

if ( import.meta.url === `file://${process.argv[1]}` ) {
  const n = Number(process.argv[2]) || 1000;
  const rows = [];
  for ( const spec of SPECS ) for ( const rules of ["old", "new"] ) { SEED = 4242; rows.push(batch(spec, rules, n)); }
  console.log(JSON.stringify(rows, null, 1));
}
