// 5LGT-1 Twelve Easy Parsecs: NPCs and creatures (run in the Foundry console as GM). SOLO BUILD: John's level 2 hero
// plus three DM-run level 2 companions. Regular creatures Durability 1 (about 9-11 HP at level 2), bosses Durability 3
// (about 27-30 HP); standard hits 1d6+2 / 1d8+2 so no single hit tops half a level 2 hero's HP. At most 3 per room.
// Run: new (Object.getPrototypeOf(async function(){}).constructor)(await fetch('modules/fvtt-neon-odyssey/dev/tep/monsters.js?'+Date.now()).then(r=>r.text()))()
const MOD = "fvtt-neon-odyssey", CODE = "5LGT-1", NAME = "5LGT-1: Twelve Easy Parsecs";
const ART = `modules/${MOD}/assets/tokens/tep`;
let folder = game.folders.find(f => f.type === "Actor" && f.name === NAME && !f.folder);
if (!folder) folder = await Folder.create({ name: NAME, type: "Actor" });
const ICONS = {
  "Init 10 (Epic Boss)": "icons/svg/clockwork.svg", "Epic Boss Resistance": "icons/magic/defensive/shield-barrier-deflect-teal.webp",
  "Response": "icons/magic/control/energy-stream-link-white.webp", "Response: Movement": "icons/magic/movement/trail-streak-impact-blue.webp"
};
const FALLBACK = ["icons/magic/death/hand-withered-gray.webp", "icons/svg/skull.svg"];
const iconFor = n => ICONS[n.replace(/\s*\(Recharge[^)]*\)\s*$/, "")];
const rid = () => foundry.utils.randomID();
const P = t => `<p>${t}</p>`;
const uses = r => r ? { max: "1", spent: 0, recovery: [{ period: "recharge", formula: String(r), type: "recoverAll" }] } : {};
const cons = r => r ? { targets: [{ type: "itemUses", target: "", value: "1" }], scaling: { allowed: false } } : undefined;
const act = type => ({ type, value: 1 });
function feat(name, text, activation = "", rech = null) {
  const it = { name, type: "feat", system: { description: { value: P(`<strong><em>${name}.</em></strong> ${text}`) }, type: { value: "monster" }, uses: uses(rech) } };
  if (activation) { const id = rid(); it.system.activities = { [id]: { _id: id, type: "utility", activation: act(activation), name: "", consumption: cons(rech) } }; }
  return it;
}
function attack(name, text, { hit, dice, bonus = "", dtype, range = "melee", reach = 5, rng = null, rech = null, activation = "action", wtype = "natural" }) {
  const id = rid(); const [n, d] = dice.split("d").map(Number);
  return { name, type: "weapon", system: {
    description: { value: P(`<strong><em>${name}.</em></strong> ${text}`) }, type: { value: wtype }, equipped: true, proficient: 1,
    range: range === "melee" ? { reach, units: "ft" } : { value: rng[0], long: rng[1], units: "ft" },
    damage: { base: { number: n, denomination: d, bonus: String(bonus), types: [dtype] } }, uses: uses(rech),
    activities: { [id]: { _id: id, type: "attack", activation: act(activation),
      attack: { flat: true, bonus: String(hit), type: { value: range === "melee" ? "melee" : "ranged", classification: "weapon" } },
      damage: { includeBase: true, parts: [] }, consumption: cons(rech) } } } };
}
function save(name, text, { ability, dc, dice, bonus = "", dtype, onSave = "half", rech = null, activation = "action", tmpl = null }) {
  const id = rid();
  const parts = dice ? [{ number: Number(dice.split("d")[0]), denomination: Number(dice.split("d")[1]), bonus: String(bonus), types: [dtype] }] : [];
  const a = { _id: id, type: "save", activation: act(activation), save: { ability: [ability], dc: { calculation: "", formula: String(dc) } }, damage: { onSave, parts }, consumption: cons(rech) };
  if (tmpl) a.target = { template: tmpl, affects: { type: "creature" } };
  return { name, type: "feat", system: { description: { value: P(`<strong><em>${name}.</em></strong> ${text}`) }, type: { value: "monster" }, uses: uses(rech), activities: { [id]: a } } };
}
const SIZE = { tiny: 0.5, sm: 1, med: 1, lg: 2, huge: 3, grg: 4 };
const HD = { tiny: 4, sm: 6, med: 8, lg: 10, huge: 12, grg: 20 };
function hpf(hp, size, con) {
  const d = HD[size], m = Math.floor((con - 10) / 2), n = Math.max(1, Math.round(hp / (d / 2 + 0.5 + m)));
  const b = hp - Math.floor(n * (d / 2 + 0.5)); return `${n}d${d} ${b >= 0 ? "+" : "-"} ${Math.abs(b)}`;
}
function npc({ name, slug, size, type, cr, ac, hp, speed, burrow = 0, climb = 0, fly = 0, swim = 0, abil, dr = [], di = [], dv = [], ci = [], senses = {}, skills = {}, langs = "", bio, items }) {
  const ab = {}; for (const [k, v] of Object.entries(abil)) ab[k] = { value: v };
  return { name, type: "npc", folder: folder.id, img: `${ART}/${slug}.webp`,
    flags: { [MOD]: { adventure: CODE, role: "monster", slug } },
    system: { abilities: ab,
      attributes: { ac: { flat: ac, calc: "flat" }, hp: { value: hp, max: hp, formula: hpf(hp, size, abil.con) },
        movement: { walk: speed, burrow, climb, fly, swim, hover: fly > 0, units: "ft" }, senses: { units: "ft", ...senses } },
      details: { cr, type: { value: type }, biography: { value: bio } },
      traits: { size, dr: { value: dr }, di: { value: di }, dv: { value: dv }, ci: { value: ci }, languages: { custom: langs } }, skills },
    prototypeToken: { name, alpha: 1, texture: { src: `${ART}/${slug}-token.webp` }, width: SIZE[size], height: SIZE[size],
      actorLink: false, disposition: -1, displayName: 20, displayBars: 20, bar1: { attribute: "attributes.hp" }, sight: { enabled: true, range: 60 } },
    items: items.map(i => ({ ...i, img: iconFor(i.name) || i.img })) };
}


const IC = { gun: "icons/weapons/guns/gun-pistol-flintlock-metal.webp", baton: "icons/weapons/clubs/club-baton-blue.webp", shock: "icons/magic/lightning/bolt-strike-blue.webp",
  bite: "icons/creatures/abilities/mouth-teeth-sharp.webp", trait: "icons/skills/targeting/crosshair-ringed-gray.webp", sonic: "icons/magic/sonic/explosion-shock-wave-teal.webp",
  beam: "icons/magic/lightning/beam-strike-orange-gold.webp", shard: "icons/magic/earth/projectiles-stone-crystal-salvo.webp", talk: "icons/skills/social/diplomacy-handshake.webp" };
const W = (it, img) => ({ ...it, img });
const M = [];
// ---- Gantry recovery team (jump 2) ----
M.push(npc({ name: "Boss Dessa Marrok", slug: "dessa-marrok", size: "med", type: "humanoid", cr: 1, ac: 14, hp: 22, speed: 30,
  abil: { str: 12, dex: 14, con: 14, int: 12, wis: 12, cha: 14 }, skills: { itm: { value: 1 }, prc: { value: 1 } }, langs: "Common, Trade Cant",
  bio: P("Boss of the Gantry Consolidated \"recovery team\": a professional repossessor in a dented hard-shell vest and a vitals band. She was told the Eleventh Hour is stolen Gantry property and its crew are thieves. She is tired, underpaid and very good at her job.") + P("<em>Solo build: Durability 2.5, leader.</em>"),
  items: [
    W(feat("Disposition: Commander", "Dessa keeps her hand Tull at her shoulder and calls targets. She prefers to take prisoners: she believes she is arresting thieves. Shown the K&R charter, PATIENCE's flight log or a credible counter-offer, she listens (Persuasion or Intimidation DC 14 ends the fight; with proof, DC 10)."), IC.talk),
    W(feat("Vitals Band", "A band on Dessa's wrist reports her life signs to her team. When she drops to 0 Hit Points, her two hands in the reactor room begin Reactor Sabotage."), IC.trait),
    W(attack("Heavy Laser Pistol", "<em>Ranged Attack Roll:</em> +4, range 40/120 ft. <em>Hit:</em> 6 (1d8 + 2) Radiant damage.", { hit: 4, dice: "1d8", bonus: 2, dtype: "radiant", range: "ranged", rng: [40, 120], wtype: "martialR" }), IC.gun),
    W(attack("Combat Baton", "<em>Melee Attack Roll:</em> +4, reach 5 ft. <em>Hit:</em> 5 (1d6 + 2) Bludgeoning damage.", { hit: 4, dice: "1d6", bonus: 2, dtype: "bludgeoning", wtype: "simpleM" }), IC.baton),
    W(feat("Take Them Alive (Recharge 5–6)", "Dessa barks an order. One ally she can see within 30 feet can use its Reaction to move up to half its Speed and make one attack.", "bonus", 5), IC.talk)
  ] }));
M.push(npc({ name: "Gantry Hand", slug: "gantry-hand", size: "med", type: "humanoid", cr: 0.5, ac: 13, hp: 11, speed: 30,
  abil: { str: 12, dex: 14, con: 12, int: 10, wis: 10, cha: 10 }, langs: "Common",
  bio: P("A hired hand on Gantry Consolidated's recovery team: overalls, a cheap vest, a laser pistol and a baton. Named on the roster as Tull, Kibb and Noor.") + P("<em>Solo build: Durability 1.</em>"),
  items: [
    W(feat("Disposition: Skirmisher", "Fights from cover and falls back when hurt. A hand reduced below half Hit Points with Dessa down surrenders if offered terms."), IC.talk),
    W(attack("Light Laser Pistol", "<em>Ranged Attack Roll:</em> +4, range 30/90 ft. <em>Hit:</em> 5 (1d6 + 2) Radiant damage.", { hit: 4, dice: "1d6", bonus: 2, dtype: "radiant", range: "ranged", rng: [30, 90], wtype: "simpleR" }), IC.gun),
    W(attack("Combat Baton", "<em>Melee Attack Roll:</em> +4, reach 5 ft. <em>Hit:</em> 5 (1d6 + 2) Bludgeoning damage.", { hit: 4, dice: "1d6", bonus: 2, dtype: "bludgeoning", wtype: "simpleM" }), IC.baton),
    W(feat("Reactor Sabotage", "While in the reactor room, a hand can spend its action working the reactor's emergency shutdown. When the two hands there have spent 6 actions in all, the reactor shuts down (Hyperdrive Off-Line). A creature touching the reactor housing when the Skip Drive fires is disintegrated.", "action"), IC.trait)
  ] }));
// ---- Volt-weavers (jump 11) ----
M.push(npc({ name: "Volt-weaver", slug: "volt-weaver", size: "tiny", type: "elemental", cr: 0.5, ac: 13, hp: 9, speed: 0, fly: 30,
  abil: { str: 3, dex: 16, con: 12, int: 2, wis: 12, cha: 4 }, di: ["lightning", "radiant", "poison"], ci: ["poisoned", "prone", "grappled"], senses: { blindsight: 60 },
  bio: P("A ball of living blue lightning about eight inches across, trailing eight crackling legs. Volt-weavers drift between stars hunting power sources and phase straight through hulls to feed.") + P("<em>Solo build: Durability 1. Comes in waves of three.</em>"),
  items: [
    W(feat("Energy Body", "The volt-weaver is immune to Lightning and Radiant damage (lasers pass through it). Lightning damage heals it instead. It can move through walls, hull and objects; it takes 1d4 Force damage if it ends its turn inside one."), IC.shock),
    W(feat("Disposition: Feeder", "Each volt-weaver heads for the strongest power source it can sense: the Lantern Seed first, then the reactor. While attached to a power source it feeds and ignores everything that doesn't hurt it. A volt-weaver lured with a live power cell (Animal Handling or tools DC 12) follows the cell."), IC.trait),
    W(feat("Feed", "While within 5 feet of a power source, the volt-weaver feeds. Each round any volt-weaver feeds on the ship's reactor, the Skip Drive takes 10 minutes longer to recharge. If the reactor is shut down, volt-weavers lose interest in it.", "bonus"), IC.shock),
    W(attack("Shock", "<em>Melee or Ranged Attack Roll:</em> +5, reach 5 ft or range 10 ft. <em>Hit:</em> 5 (1d6 + 2) Lightning damage.", { hit: 5, dice: "1d6", bonus: 2, dtype: "lightning", range: "ranged", rng: [10, 10] }), IC.shock)
  ] }));
// ---- Wreck of the Hymn of Distances (jump 5) ----
M.push(npc({ name: "Hymn Sentinel", slug: "hymn-sentinel", size: "sm", type: "construct", cr: 1, ac: 14, hp: 18, speed: 0, fly: 30,
  abil: { str: 10, dex: 14, con: 12, int: 12, wis: 12, cha: 8 }, di: ["poison", "psychic"], ci: ["poisoned", "exhaustion", "frightened"], senses: { darkvision: 60 }, langs: "understands music",
  bio: P("A spider-shaped caretaker drone the size of a dog, its carapace dark resin with teal veins. It still tends the Hymn's specimens and challenges anything that moves with a three-note chime.") + P("<em>Solo build: Durability 2.</em>"),
  items: [
    W(feat("Disposition: Defender", "The sentinel chimes three notes at intruders and waits. Answering in kind (any Performance check DC 12, or a musical instrument, or Persuasion DC 13 with a peaceful gesture) makes it stand down; it then escorts the crew and opens the gate to the Choir Chamber. Attacking it or ignoring the chime twice starts a fight."), IC.talk),
    W(attack("Arc Beam", "<em>Ranged Attack Roll:</em> +4, range 60 ft. <em>Hit:</em> 6 (1d8 + 2) Lightning damage.", { hit: 4, dice: "1d8", bonus: 2, dtype: "lightning", range: "ranged", rng: [60, 60] }), IC.beam),
    W(attack("Pincer", "<em>Melee Attack Roll:</em> +4, reach 5 ft. <em>Hit:</em> 5 (1d6 + 2) Piercing damage.", { hit: 4, dice: "1d6", bonus: 2, dtype: "piercing" }), IC.bite),
    W(save("Stasis Chime (Recharge 5–6)", "One creature the sentinel can see within 30 feet makes a DC 12 Wisdom saving throw. <em>Failure:</em> 3 (1d6) Thunder damage, and the target has the Restrained condition until the end of its next turn. <em>Success:</em> No effect.", { ability: "wis", dc: 12, dice: "1d6", dtype: "thunder", onSave: "none", rech: 5 }), IC.sonic)
  ] }));
M.push(npc({ name: "Crystal Crawler", slug: "crystal-crawler", size: "sm", type: "beast", cr: 0.25, ac: 12, hp: 9, speed: 30, climb: 30,
  abil: { str: 12, dex: 14, con: 12, int: 2, wis: 10, cha: 3 }, dr: ["cold"], senses: { tremorsense: 30 },
  bio: P("A vacuum-hardy vermin like a glassy six-legged crab, grown fat in the Hymn's dead garden. It nests in pale crystal clusters and defends them.") + P("<em>Solo build: Durability 1.</em>"),
  items: [
    W(feat("Disposition: Nest Guard", "Crawlers only attack what comes within 10 feet of their nests along the walls. A creature that backs away is left alone. Food or a bright light tossed away from the nest (Animal Handling DC 12) draws them off."), IC.talk),
    W(attack("Bite", "<em>Melee Attack Roll:</em> +4, reach 5 ft. <em>Hit:</em> 5 (1d6 + 2) Piercing damage.", { hit: 4, dice: "1d6", bonus: 2, dtype: "piercing" }), IC.bite),
    W(save("Shard Spray (Recharge 5–6)", "The crawler sheds a spray of crystal shards in a 15-foot cone. Each creature in the cone makes a DC 12 Dexterity saving throw. <em>Failure:</em> 7 (2d6) Slashing damage. <em>Success:</em> Half damage.", { ability: "dex", dc: 12, dice: "2d6", dtype: "slashing", rech: 5, tmpl: { type: "cone", size: "15", units: "ft" } }), IC.shard)
  ] }));
M.push(npc({ name: "Choir Warden", slug: "choir-warden", size: "lg", type: "construct", cr: 2, ac: 14, hp: 30, speed: 30,
  abil: { str: 16, dex: 10, con: 16, int: 10, wis: 14, cha: 12 }, di: ["poison", "thunder"], ci: ["poisoned", "charmed", "exhaustion", "frightened"], senses: { truesight: 30 }, langs: "understands music and the language of the Hymn",
  bio: P("A tall, thin, four-armed figure of dark resin with a hollow chest where a choir of crystal reeds hums. It was built to guard the Lantern Seed until it could be carried \"home to the choir.\" It does not know the home it means is a nest.") + P("<em>Solo build: boss, Durability 3, Epic Boss rules (one Response per round).</em>"),
  items: [
    W(feat("Init 10 (Epic Boss)", "The Warden never rolls initiative. On initiative count 10 it rolls for recharges, then moves up to its Speed and takes one action."), ICONS["Init 10 (Epic Boss)"]),
    W(feat("Epic Boss Resistance", "If the Warden fails a saving throw, it can choose to succeed instead. It loses this trait when two of the four resonance pylons are silenced."), ICONS["Epic Boss Resistance"]),
    W(feat("Response", "After the hero's turn, the Warden takes one Response. Each Response other than Movement deals 4 (1d4 + 2) damage, half a standard hit, to its target."), ICONS["Response"]),
    W(feat("Response: Movement", "The Warden glides up to half its Speed.", "special"), ICONS["Response: Movement"]),
    W(feat("Disposition: Guardian of the Seed", "The Warden asks, in music and gesture, whether the crew will carry the Seed home to the choir. Agreeing convincingly (Deception or Persuasion DC 14, or a Performance DC 13 that answers its song) makes it bow and step aside: it gives them the Seed. Touching the Seed first starts the fight."), IC.talk),
    W(feat("Resonance Pylons", "Four crystal pylons stand around the pedestal. A creature next to a pylon can silence it with an action: a DC 12 Strength (Athletics) check, a tool check, or a hit against AC 12 that deals 5 or more damage. Each time a pylon is silenced, the Warden takes 5 Thunder damage and loses its next Response. With two silenced it loses Epic Boss Resistance; with all four it has the Stunned condition until the end of its next turn."), IC.sonic),
    W(attack("Resonant Strike", "<em>Melee Attack Roll:</em> +5, reach 10 ft. <em>Hit:</em> 8 (1d10 + 3) Thunder damage.", { hit: 5, dice: "1d10", bonus: 3, dtype: "thunder", reach: 10 }), IC.sonic),
    W(save("Hymn of Distances (Recharge 5–6)", "The Warden sings. Each creature within 15 feet makes a DC 13 Constitution saving throw. <em>Failure:</em> 9 (2d8) Thunder damage and the target is pushed 10 feet away. <em>Success:</em> Half damage only.", { ability: "con", dc: 13, dice: "2d8", dtype: "thunder", rech: 5, tmpl: { type: "radius", size: "15", units: "ft" } }), IC.sonic),
    W(save("Response: Discord", "One creature within 30 feet makes a DC 13 Wisdom saving throw. <em>Failure:</em> 4 (1d4 + 2) Psychic damage, and it can't take Reactions until the start of its next turn.", { ability: "wis", dc: 13, dice: "1d4", bonus: 2, dtype: "psychic", onSave: "none", activation: "special" }), IC.sonic)
  ] }));
// ---- Asteroids (jump 4, ship scale) are vehicle hazards built in build-ships.js ----
const exists = async p => p && (await fetch("/" + p, { method: "HEAD" })).ok;
const made = [];
for (const data of M) {
  for (const it of data.items) if (!(await exists(it.img))) it.img = "icons/svg/mystery-man.svg";
  if (!(await exists(data.img))) data.img = "icons/svg/mystery-man.svg";
  if (!(await exists(data.prototypeToken.texture.src))) data.prototypeToken.texture.src = data.img;
  const old = game.actors.find(a => a.getFlag(MOD, "adventure") === CODE && a.getFlag(MOD, "slug") === data.flags[MOD].slug);
  if (old) { data._id = old.id; await old.delete(); }
  const a = await Actor.create(data, { keepId: !!data._id });
  made.push(`${a.name}: HP ${a.system.attributes.hp.max} AC ${a.system.attributes.ac.value} items ${a.items.size}`);
}
return made.join("\n");
