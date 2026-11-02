// 5LGT-1 Twelve Easy Parsecs treasure and story items (GM console). Solo economy: a little cash, extra healing, story items.
const MOD = "fvtt-neon-odyssey", CODE = "5LGT-1", NAME = "5LGT-1: Twelve Easy Parsecs";
const SHIP = "twelve-easy-parsecs-ship", WRECK = "twelve-easy-parsecs-wreck";
let folder = game.folders.find(f => f.type === "Item" && f.name === NAME);
if (!folder) folder = await Folder.create({ name: NAME, type: "Item" });
for (const i of game.items.filter(i => i.getFlag(MOD, "adventure") === CODE)) await i.delete();
const eq = game.packs.get(`${MOD}.equipment`);
const fromPack = async n => { const e = (await eq.getIndex()).find(x => x.name === n); return e ? (await eq.getDocument(e._id)).toObject() : null; };
const P = t => `<p>${t}</p>`;
const loot = (img, text, price = 0) => ({ type: "loot", img, system: { type: { value: "treasure" }, price: { value: price, denomination: "gp" }, description: { value: P(text) } } });
const custom = {
  "Gantry Credstick": loot("icons/commodities/tech/chip-gold.webp", "A Gantry Consolidated payroll credstick in Dessa Marrok's vest: 200 credits once its ID chip is hacked (DC 12 with tools or a computer interface).", 200),
  "Encrypted Holo-card": loot("icons/commodities/tech/cog-steel-grey.webp", "Dessa Marrok's mission card, encrypted. Decrypting it (DC 14 Intelligence with a computer interface or Gridrunner know-how; or any K&R tech at Grist) shows who hired the recovery team (Dr. Imogen Sallow of K&R, paid by Gantry Consolidated) and step-by-step instructions for removing the device in the port engine bay (Advantage on the disarm)."),
  "The Bomb": loot("icons/weapons/thrown/bomb-fuse-black-grey.webp", "A neat, professional device clamped inside the port engine housing, wired to the Skip Drive counter. It arms after the sixth jump and detonates 1d4 rounds later (10 Strain to the ship; Propulsion offline). Disarm: tools DC 14 (Advantage with the decrypted holo-card); failing by 5 or more deals 2d6 Fire damage to the disarmer."),
  "The Lantern Seed": loot("icons/magic/light/orb-lightbulb-gray.webp", "A lantern-shaped seed of dark resin with a teal light pulsing inside, warm to the touch and humming three notes. The Hymn's crew were carrying it 'home to the choir'. Worth 5,000 credits to the right buyer. It is a volt-weaver brood beacon: at the eleventh jump it draws a swarm.", 5000),
  "Alien Star Chart": loot("icons/commodities/gems/gem-rough-cushion-blue.webp", "Data crystals from the Hymn's chart room holding a star chart of routes no human survey has mapped. Worth 300 credits to a cartographer or the K&R research yard.", 300),
  "K&R Flight Charter": loot("icons/sundries/documents/document-sealed-signatures-red.webp", "Kettleman & Rook's signed flight charter for the Eleventh Hour, with the crew's names, the twelve-jump route and a liability waiver forty pages long. Proof that the crew are not thieves.")
};
// [name, source, room, map, story, qty]
const LIST = [
  ["Med Pack", "Med Pack", 4, SHIP, false, 3], ["Healing Stim", "Healing Stim", 5, SHIP, false, 1], ["Light Laser Pistol", "Light Laser Pistol", 9, SHIP, false, 1],
  ["Gantry Credstick", null, 1, SHIP, false, 1], ["Encrypted Holo-card", null, 1, SHIP, true, 1], ["The Bomb", null, 14, SHIP, true, 1],
  ["K&R Flight Charter", null, 2, SHIP, true, 1],
  ["Alien Star Chart", null, 4, WRECK, false, 1], ["Healing Stim", "Healing Stim", 10, WRECK, false, 1], ["The Lantern Seed", null, 11, WRECK, true, 1]
];
const out = [];
for (const [name, src, room, map, story, qty] of LIST) {
  const data = custom[name] ? foundry.utils.deepClone(custom[name]) : await fromPack(src);
  if (!data) { out.push(`MISSING ${name}`); continue; }
  delete data._id; data.name = name; data.folder = folder.id; data.system.quantity = qty;
  data.flags = { ...(data.flags || {}), [MOD]: { adventure: CODE, room, map, ...(story ? { story: true } : {}) } };
  if (!data.img || !(await fetch('/' + data.img, { method: 'HEAD' })).ok) data.img = 'icons/svg/item-bag.svg';
  const it = await Item.create(data); out.push(`${it.name} x${qty} (${map === SHIP ? "ship" : "wreck"} ${room})`);
}
return out.join("\n");
