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
M.push(npc({ name: "Corwin Hale", slug: "corwin-hale", size: "med", type: "humanoid", cr: 2, ac: 15, hp: 30, speed: 30,
  abil: { str: 10, dex: 14, con: 12, int: 14, wis: 14, cha: 16 }, skills: { dec: { value: 1 }, ins: { value: 1 }, per: { value: 1 } }, langs: "Common, Trade Cant",
  bio: P("Gantry Consolidated's Director of Special Acquisitions: when Gantry wants something it can't buy, Hale collects it. Tall, silver at the temples, an immaculate grey suit over a slim armour weave, and the calm of a man who has never once paid for his own mistakes. He hired Dr. Imogen Sallow.") + P("<em>Solo build: Durability 3, boss. Prefers talking, bribes and leverage to fighting; fights from behind his guards.</em>"),
  items: [
    W(feat("Disposition: Negotiator", "Hale opens every fight with an offer: money, jobs, a clean record. He bargains even while losing. Reduced below half Hit Points, he tries to reach the tug's escape pod; cornered with no guards standing, he surrenders and asks for his lawyer."), IC.talk),
    W(feat("Suspicious", "Hale has read the patent registry. He knows Sallow's name went onto the Skip Drive patent beside Rook's and Kettleman's, and he suspects she has turned. Before he docks he asks to see her on screen; a lie from her needs Deception against his Insight (+4), with Advantage for him."), IC.trait),
    W(attack("Heavy Laser Pistol", "<em>Ranged Attack Roll:</em> +5, range 40/120 ft. <em>Hit:</em> 7 (1d8 + 3) Radiant damage.", { hit: 5, dice: "1d8", bonus: 3, dtype: "radiant", range: "ranged", rng: [40, 120], wtype: "martialR" }), IC.gun),
    W(feat("Executive Override (Recharge 5–6)", "Hale names a target. Each ally that can hear him can use its Reaction to make one attack against that target.", "bonus", 5), IC.talk),
    W(feat("Golden Parachute", "Reaction, when an attack hits Hale while a guard stands within 5 feet of him: the guard takes the hit instead.", "reaction"), IC.trait)
  ] }));
M.push(npc({ name: "Gantry Contractor", slug: "gantry-contractor", size: "med", type: "humanoid", cr: 1, ac: 15, hp: 16, speed: 30,
  abil: { str: 14, dex: 14, con: 14, int: 10, wis: 12, cha: 8 }, skills: { ath: { value: 1 }, prc: { value: 1 } }, langs: "Common",
  bio: P("A hired boarding specialist in a scuffed armoured vac suit with Gantry's logo painted out. Off the books, well paid, and not paid enough to die.") + P("<em>Solo build: Durability 1.5. Hale's protocol: four cross to the target, two stay on his bridge.</em>"),
  items: [
    W(feat("Disposition: Professional", "Works in pairs, covers corners, uses cover. A contractor below half Hit Points whose partner is down surrenders if offered terms."), IC.talk),
    W(feat("Mag Boots and Vac Suit", "Walks on hulls, ignores zero gravity, and survives vacuum for 1 hour. While its boots are locked to a hull it is in contact with that hull."), IC.trait),
    W(attack("Laser Carbine", "<em>Ranged Attack Roll:</em> +4, range 60/180 ft. <em>Hit:</em> 6 (1d8 + 2) Radiant damage.", { hit: 4, dice: "1d8", bonus: 2, dtype: "radiant", range: "ranged", rng: [60, 180], wtype: "martialR" }), IC.gun),
    W(attack("Cutting Torch", "<em>Melee Attack Roll:</em> +4, reach 5 ft. <em>Hit:</em> 6 (1d8 + 2) Fire damage. As an action, it cuts through a hatch or bulkhead in 1 minute (10 rounds), or a door in 1 round.", { hit: 4, dice: "1d8", bonus: 2, dtype: "fire", wtype: "simpleM" }), IC.beam)
  ] }));
const exists = async p => p && (await fetch("/" + p, { method: "HEAD" })).ok;
const made = [];
for (const data of M) {
  for (const it of data.items) if (!(await exists(it.img))) it.img = "icons/svg/mystery-man.svg";
  if (!(await exists(data.img))) data.img = data.flags[MOD].slug==="gantry-contractor" ? `${ART}/gantry-hand.webp` : "icons/svg/mystery-man.svg";
  if (!(await exists(data.prototypeToken.texture.src))) data.prototypeToken.texture.src = data.flags[MOD].slug==="gantry-contractor" ? `${ART}/gantry-hand-token.webp` : data.img;
  const old = game.actors.find(a => a.getFlag(MOD, "adventure") === CODE && a.getFlag(MOD, "slug") === data.flags[MOD].slug);
  if (old) { data._id = old.id; await old.delete(); }
  const a = await Actor.create(data, { keepId: !!data._id });
  made.push(`${a.name}: HP ${a.system.attributes.hp.max} AC ${a.system.attributes.ac.value} items ${a.items.size}`);
}
return made.join("\n");
