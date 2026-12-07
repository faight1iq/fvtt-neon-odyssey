// Item types and activities for the Neon Odyssey equipment, used by tools/build-equipment.mjs.
//
// The rules TEXT of every item comes from the book (dev/source-inventory/equipment.json). This file only says
// how dnd5e should model what that text tells a player to do at the table: the activation (Action, Bonus
// Action, Reaction, Utilize), uses, save or check DCs, damage and areas. Every number here is copied from the
// item's own text; the page is in the inventory. Weapons are not listed here: their activities come from
// their properties (Powered, Reload, Burst, Scatter) in build-equipment.mjs.
//
// Activity spec:
//   kind        "save" | "check" | "heal" | "damage" | "utility"
//   name        activity name shown on the sheet
//   act         "action" | "bonus" | "reaction" | "minute" | "hour" | "special" | "" (no activation)
//   cond        activation condition text
//   range       feet, or "touch" / "self"
//   area        [type, size] — e.g. ["sphere", 20], ["cone", 15], ["square", 5]
//   count       number of targets ("creature" unless targetType is set)
//   save        [ability, dc]  — dc is a number or an ability key ("dex" = 8 + modifier + Proficiency Bonus)
//   check       [ability, skill, dc]
//   dmg         [[formula, type], ...]   onSave: "half" | "none"
//   heal        [formula, type]
//   roll        [formula, label]  (utility)
//   consume     number of the item's uses spent; "reload" restores all of them
//
// Item spec: { type, subtype, uses: { max, autoDestroy }, magical, activities: [...], effects: [...], props }

const UTILIZE = "Utilize action";
const REPLACES_ATTACK = "Replaces one attack when you take the Attack action";
const DC_DEX = "dex";                                     // 8 + Dexterity modifier + Proficiency Bonus

const throwSave = (range, dmg, extra = {}) => ({ kind: "save", name: "Throw", act: "action", cond: REPLACES_ATTACK,
  range, count: 1, save: ["dex", DC_DEX], dmg, onSave: "none", consume: 1, ...extra });
const util = (name, act = "action", cond = UTILIZE, extra = {}) => ({ kind: "utility", name, act, cond, ...extra });

const GRENADE = (dmg, save, onSave = "half") => ({
  type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true },
  activities: [{ kind: save ? "save" : "utility", name: "Throw", act: "action", cond: `${REPLACES_ATTACK}; a point up to 60 feet away (1,000 feet from a Grenade Launcher)`,
    range: 60, area: ["sphere", 20], ...(save ? { save } : {}), ...(dmg ? { dmg, onSave } : {}), consume: 1 }]
});

export const MECHANICS = {
  // ------------------------------------------------------------------ weapon modules (p. 151)
  "Deflection Circuitry": { type: "equipment", subtype: "trinket", activities: [
    { kind: "utility", name: "Deflect", act: "reaction",
      cond: "You are hit by a ranged attack roll that deals Force, Lightning, or Radiant damage; expend a charge from the weapon's Power Cell",
      roll: ["1d4", "AC bonus against that attack"] }] },
  "Extended Magazine": { type: "equipment", subtype: "trinket" },
  "Extra Battery": { type: "equipment", subtype: "trinket" },
  "Filament-Tether Grapnel": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Fire Tether", act: "action", cond: `${UTILIZE}; a surface or object you can see`, range: 100, check: ["dex", "acr", 15] },
    util("Retract Cable 25 ft", "bonus", "On a later turn (as part of the same action when fired)")] },
  "Grenade Chamber": { type: "equipment", subtype: "trinket", activities: [
    util("Load Grenade", "bonus", ""),
    util("Fire Grenade", "action", "In place of an attack when you take the Attack action; range is half the weapon's normal range")] },

  // ------------------------------------------------------------------ armor modules (p. 151)
  "Composite Weave": { type: "equipment", subtype: "trinket",
    effects: [{ name: "Composite Weave", changes: [["system.attributes.ac.bonus", 2, "+1"]] }] },
  "Concealed Compartment": { type: "equipment", subtype: "trinket", activities: [
    util("Stow or Retrieve", "bonus", "Take a Tiny object out of the compartment, or put one in")] },
  "Dynasteel Plating": { type: "equipment", subtype: "trinket",
    effects: [{ name: "Dynasteel Plating", changes: [["system.attributes.ac.bonus", 2, "+2"]] }] },
  "Environment Seals": { type: "equipment", subtype: "trinket" },
  "Integrated Tool": { type: "equipment", subtype: "trinket" },

  // ------------------------------------------------------------------ outrunning gear (pp. 154–161)
  "Acid Vial": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    throwSave(20, [["2d6", "acid"]], { cond: `${REPLACES_ATTACK}; one creature or object you can see`, targetType: "any" })] },
  "Antidote": { type: "consumable", subtype: "potion", uses: { max: 1, autoDestroy: true }, activities: [
    util("Use", "bonus", "Yourself or a creature within 5 feet; Advantage on saves to avoid or end the Poisoned condition for 1 hour", { range: 5, count: 1, consume: 1 })] },
  "Ascension Gun": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Fire", act: "action", cond: `${UTILIZE}; a surface or object you can see`, range: 100, check: ["dex", "acr", 15] },
    util("Retract Cable 25 ft", "bonus", "On subsequent turns (as part of the same action when fired); hauls up to 500 pounds")] },
  "Breath Mask": { type: "equipment", subtype: "trinket", activities: [util("Attach or Remove Supply")] },
  "Camo Netting": { type: "equipment", subtype: "trinket", activities: [
    util("Cover Huge or Smaller Object", "minute", "1 minute of work; then make a Dexterity (Stealth) check to hide the object"),
    util("Cover Gargantuan Object", "minute", "10 minutes of work; then make a Dexterity (Stealth) check to hide the object")] },
  "Climbing Gear": { type: "equipment", subtype: "trinket", activities: [
    util("Anchor"), util("Undo Anchor", "bonus", "")] },
  "Collapsible Pole": { type: "equipment", subtype: "trinket", activities: [util("Extend or Collapse")] },
  "Cord": { type: "loot" },
  "Cosmic Suspension": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    throwSave(20, [["2d8", "radiant"]], { cond: `${REPLACES_ATTACK}; one creature you can see. Damages only an Aberration, a Fiend, or an Undead` })] },
  "Disguise": { type: "equipment", subtype: "clothing" },
  "Enviro Suit": { type: "equipment", subtype: "clothing" },
  "Flamethrower": { type: "equipment", subtype: "trinket", uses: { max: 3 }, activities: [
    { kind: "save", name: "Fire", act: "action", cond: REPLACES_ATTACK, area: ["cone", 15], save: ["dex", DC_DEX],
      dmg: [["2d4", "fire"]], onSave: "none", consume: 1 },
    util("Reload (Fuel Oil)", "bonus", "Reload with a Fuel Oil flask as an action or a Bonus Action", { consume: "reload" })] },
  "Flashlight": { type: "equipment", subtype: "trinket", activities: [
    util("Switch Mode", "bonus", "Ambient, Spotlight, or Subtle")] },
  "Fragrance": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    util("Apply", "special", "Advantage on Charisma (Persuasion) checks to influence an Indifferent Humanoid within 5 feet for 1 hour", { consume: 1 })] },
  "Fuel Oil": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    { kind: "save", name: "Douse a Creature or Object", act: "action", cond: `${REPLACES_ATTACK}; covered in oil on a failed save`,
      range: 20, count: 1, targetType: "any", save: ["dex", DC_DEX], consume: 1 },
    util("Douse a Space", "action", `${UTILIZE}; a 5-foot-square area within 5 feet; if lit, 5 Fire damage to a creature that enters or ends its turn there`,
      { range: 5, area: ["square", 5], consume: 1 })] },
  "Grapnel": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Throw", act: "action", cond: `${UTILIZE}; a railing, ledge, or another catch`, range: 50, check: ["dex", "acr", 13] }] },
  "Grav Spikes": { type: "equipment", subtype: "trinket", activities: [
    { kind: "save", name: "Spread", act: "action", cond: `${UTILIZE}; a creature entering the area for the first time on a turn saves, and on a failure also has Speed 0 until the start of its next turn`,
      range: 5, area: ["square", 5], save: ["dex", 15], dmg: [["1", "piercing"]], onSave: "none" }] },
  "Handcuffs": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Bind", act: "action", cond: `${UTILIZE}; an unwilling Small or Medium creature that is Grappled, Incapacitated, or Restrained`,
      range: 5, count: 1, check: ["dex", "slt", 13] }] },
  "Healing Stim": { type: "consumable", subtype: "potion", magical: true, uses: { max: 1, autoDestroy: true }, activities: [
    { kind: "heal", name: "Inject", act: "bonus", cond: "Yourself or another creature within 5 feet", range: 5, count: 1,
      heal: ["2d4 + 2", "healing"], consume: 1 }] },
  "Holoprojector": { type: "equipment", subtype: "trinket", activities: [util("Activate or Deactivate")] },
  "Lighter": { type: "equipment", subtype: "trinket", activities: [
    util("Light", "bonus", "A candle or anything with exposed fuel or made of flammable material (any other fire takes 1 minute)")] },
  "Macro Scope": { type: "equipment", subtype: "trinket", activities: [util("Fit to Weapon", "action", `${UTILIZE}; a ranged weapon with the Two-Handed property`)] },
  "Med Pack": { type: "consumable", subtype: "trinket", uses: { max: 10, autoDestroy: false }, activities: [
    util("Stabilize", "action", `${UTILIZE}; an Unconscious creature that has 0 Hit Points, no Wisdom (Medicine) check needed`, { range: 5, count: 1, consume: 1 })] },
  "Mesh Net": { type: "equipment", subtype: "trinket", activities: [
    { kind: "save", name: "Throw", act: "action", cond: `${REPLACES_ATTACK}; a creature you can see. Restrained on a failure; Huge or larger succeeds automatically`,
      range: 15, count: 1, save: ["dex", DC_DEX] },
    { kind: "check", name: "Escape", act: "action", cond: "The target or a creature within 5 feet of it", check: ["str", "ath", 10] }] },
  "Motion Sensor": { type: "equipment", subtype: "trinket", activities: [util("Activate or Deactivate", "action", `${UTILIZE}; can be affixed as part of the same action`)] },
  "Night Vision Goggles": { type: "equipment", subtype: "trinket" },
  "Signal Jammer": { type: "equipment", subtype: "trinket", activities: [util("Activate or Deactivate", "action", UTILIZE, { area: ["sphere", 100] })] },
  "Silencer": { type: "equipment", subtype: "trinket", activities: [util("Attach or Remove")] },
  "Spring Trap": { type: "equipment", subtype: "trinket", activities: [
    util("Set Trap"),
    { kind: "save", name: "Trap Triggered", act: "", cond: "A creature steps on the plate; on a failure its Speed is 0 until the start of its next turn, then limited by the chain",
      count: 1, save: ["dex", 13], dmg: [["1d4", "piercing"]], onSave: "none" },
    { kind: "check", name: "Break Free", act: "action", cond: "Frees itself or another creature within reach; each failed check deals 1 Piercing damage to the trapped creature",
      check: ["str", "ath", 13] }] },
  "Steel Bearings": { type: "equipment", subtype: "trinket", activities: [
    { kind: "save", name: "Spill", act: "action", cond: `${UTILIZE}; a creature entering the area for the first time on a turn saves or has the Prone condition`,
      range: 10, area: ["square", 10], save: ["dex", 10] }] },
  "Steel Chain": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Wrap", act: "action", cond: `${UTILIZE}; an unwilling creature that is Grappled, Incapacitated, or Restrained`, range: 5, count: 1, check: ["str", "ath", 13] }] },
  "Synth Line": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Tie a Knot", act: "action", cond: UTILIZE, check: ["dex", "slt", 10] }] },
  "Thermasene": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    throwSave(20, [["1d4", "fire"]], { cond: `${REPLACES_ATTACK}; one creature or object you can see. On a failure it also starts burning`, targetType: "any" })] },
  "Toxin, Simple": { type: "consumable", subtype: "poison", uses: { max: 1, autoDestroy: true }, activities: [
    util("Coat Weapon or Ammunition", "bonus", "One weapon or up to three Bullets or Shells; lasts 1 minute or until its damage is dealt", { consume: 1 }),
    { kind: "damage", name: "Poison Damage", act: "", cond: "A creature takes Piercing or Slashing damage from the poisoned weapon or ammunition", dmg: [["1d4", "poison"]] }] },
  "Tracker": { type: "equipment", subtype: "trinket", activities: [util("Affix and Activate")] },
  "Trench Coat": { type: "equipment", subtype: "clothing" },
  "Clothes, Designer": { type: "equipment", subtype: "clothing" },
  "Clothes, Streetwear": { type: "equipment", subtype: "clothing" },
  "Ration Pouch": { type: "consumable", subtype: "food", uses: { max: 1, autoDestroy: true } },
  "Power Cell": { type: "consumable", subtype: "ammo", ammo: "energyCell" },
  "Power Cell, Rechargeable": { type: "consumable", subtype: "ammo", ammo: "energyCell" },
  "Bullets": { type: "consumable", subtype: "ammo", ammo: "firearmBullet", bundle: 20 },
  "Shells": { type: "consumable", subtype: "ammo", ammo: "shell", bundle: 10 },
  "Spell Chip (Cantrip)": { type: "consumable", subtype: "scroll", magical: true, uses: { max: 1, autoDestroy: true } },
  "Spell Chip (Level 1)": { type: "consumable", subtype: "scroll", magical: true, uses: { max: 1, autoDestroy: true } },
  "Communicator, High Power": { type: "equipment", subtype: "trinket", activities: [
    { kind: "check", name: "Break Through Jamming", act: "", cond: "In an area of jamming; on a success the comm functions until the start of your next turn", check: ["int", "", 15] }] },

  // ------------------------------------------------------------------ explosives (p. 157)
  "Breaching Charge (Small)": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    util("Attach and Arm", "action", `${UTILIZE}; set a timer up to 1 hour, or to receive a signal from a transmitter or Communicator`),
    { kind: "damage", name: "Detonate: Surface", act: "action", cond: `${UTILIZE} to signal the charge; damage to the surface it's attached to`, dmg: [["8d10", "force"]], consume: 1 },
    { kind: "save", name: "Detonate: Creatures", act: "", cond: "Creatures within the Sphere when the charge detonates", area: ["sphere", 20],
      save: ["con", 15], dmg: [["4d10", "thunder"]], onSave: "half" }] },
  "Breaching Charge (Large)": { type: "consumable", subtype: "trinket", uses: { max: 1, autoDestroy: true }, activities: [
    util("Attach and Arm", "action", `${UTILIZE}; set a timer up to 1 hour, or to receive a signal from a transmitter or Communicator`),
    { kind: "damage", name: "Detonate: Surface", act: "action", cond: `${UTILIZE} to signal the charge; damage to the surface it's attached to`, dmg: [["20d10", "force"]], consume: 1 },
    { kind: "save", name: "Detonate: Creatures", act: "", cond: "Creatures within the Sphere when the charge detonates", area: ["sphere", 50],
      save: ["con", 15], dmg: [["10d10", "thunder"]], onSave: "half" }] },
  "Grenade Launcher": { type: "equipment", subtype: "trinket", activities: [
    util("Fire Grenade", "action", `${REPLACES_ATTACK}; a point up to 1,000 feet away. Load and fire once per action`, { range: 1000, area: ["sphere", 20] })] },
  "EMP Grenade": GRENADE(null, ["con", 15]),
  "Flashbang Grenade": GRENADE(null, ["con", 15]),
  "Frag Grenade": GRENADE([["4d6", "piercing"]], ["dex", 15]),
  "Incendiary Grenade": GRENADE([["4d6", "fire"]], ["dex", 15]),
  "Smoke Grenade": GRENADE(null, null),
  "Plasma Grenade": GRENADE([["5d6", "lightning"]], ["dex", 15])
};

// Containers (dnd5e "container" items) and what they hold, from their text.
export const CONTAINERS = {
  "Bag": { weight: 30, volume: 1 }, "Belt Pack": { weight: 6, volume: 0.2 }, "Bin": { weight: 40, volume: 2 },
  "Briefcase": {}, "Footlocker": { volume: 12 }, "Rucksack": { weight: 30, volume: 1 }, "Storage Drum": { volume: 4 },
  "Academic’s Pack": {}, "Acolyte’s Pack": {}, "Intruder’s Pack": {}, "Outrunner’s Pack": {}, "Performer’s Pack": {},
  "Survivor’s Pack": {}, "Technician’s Pack": {}
};

// Spellcasting focuses (equipment, trinket) and the Component Packs.
export const FOCUSES = /^(Cosmic Symbol|Occult Focus|Primal Focus) \(|^(Hypertech )?Component Pack$/;

// Tool proficiency keys (scripts/register-tools.mjs) for the tool variants.
export const TOOL_BASE = { "Game Set": "gameset", "Musician’s Instrument": "musiciansinstrument" };
