/*
 * Proficiency Actions (Ardent Velocity, John, 2026-12-07/08).
 *
 * Anyone can crew any station and take all of its actions. A player character proficient in a skill (or a tool:
 * Computer Interface, Technology Toolkit) that the matrix pairs with a station gets that skill's Proficiency
 * Action while crewing the station. Hired crew and a ship's own crew get none.
 *
 * Every Proficiency Action is a Bonus Action that costs no Tempo: an ability check with the skill against the
 * ship's current Tempo (minimum 8). On a success the ship gains the listed Tempo (at least 1) and the effect
 * happens; on a failure only the Bonus Action is spent (no Strain).
 *
 * What the module applies by itself: Tempo, Strain, healing, temporary Hit Points, Comfort Food, Speed, and (story
 * #39 to #42) timed ship effects, Cook provisions (scripts/ship-effects.mjs) and enemy-ship effects chosen with buttons on the result card.
 * Any effect an entry doesn't cover yet (entries marked more, or with none of the fields below) is posted on the
 * result card for the table to apply.
 *
 * Entry fields:
 *   id       activity id on the station's Crew Role item (16 characters, stable)
 *   role     station: commander, helmsman, navigator, gunner, engineer, medic, cook, deck (Deck Hand)
 *   skill    dnd5e skill key, or a tool key (computerinterface, technologytoolkit)
 *   name, flavor, text   as printed in the book (text is the effect after the roll)
 *   tempo    Tempo gained on a success (1 unless the book says 2)
 *   strain   Strain removed: a number, or { ab, min, plus } for "your <ability> modifier (minimum X) + plus"
 *   thp      temporary Hit Points: { who: "one"|"all"|"lowest", pb, ab, min }   (PB and/or an ability modifier)
 *   heal     Hit Points regained: { who: "one", flat, pb, ab, dice }
 *   more     the effect has a part the module does not apply (posted on the result card)
 *   comfort  the crew member(s) get Comfort Food (temporary HP = your PB + your Constitution modifier)
 *   speed    Speed added now
 *   omen     Read the Omens (the Omen die, story #37)
 *   crew     pick this many crew members before the roll (1, or up to 2 or 3; "pb": up to the user's PB)
 *   fx       timed effects put on the ship (ship-effects.mjs): [{ kind, value, dice, who, until, once, save, action,
 *            actions, attack, button }]. value: a number, "pb", or { ab, pb } (an ability modifier of the user, plus
 *            the user's PB when pb is set), or { pb: n } (n times the user's PB). damage: the damage type (resist). who: "target" (the crew member picked), "targets" (one effect each),
 *            "self" (only the user's own rolls: the Gunner's "your next attack"). actions: Tempo discounts for any
 *            of these station actions. attack: a damage bonus that is used up by the next attack, hit or miss.
 *            button: post a chat card button that uses it (kind move). charges: how many times it works (regen:
 *            the ship's next ten turns, one minute).
 *   provision (story #42, Cook) each crew member picked gets a provision: Coffee (adds 1d4 to their next Station
 *            Check), Comfort Food (temporary Hit Points equal to the Cook's PB + Constitution modifier) or Sugar Rush
 *            (the ship gains 1 Tempo). { kind }: that provision, given at once. { pick: true }: the Cook picks one per
 *            crew member with buttons on the success card. double: doubled (Coffee 2d4, Comfort Food twice the
 *            temporary Hit Points, Sugar Rush 1 more Tempo). seconds: a second card at the start of the next round
 *            gives another, which replaces the first (an unused Coffee is removed).
 *   injured  the crew member picked must be below their maximum Hit Points
 *   goTo     the success card has a button that moves the user's bridge token next to the crew member picked
 *   enemy    the success card has one button per enemy ship; the handler in proficiency-run.mjs applies the effect
 *            to the one picked: bluff, seen, status, feint, chicken, hunter, noGain, triangulate, ghost, hardLock,
 *            fakeLock, warn
 */

export const PROF_SKILL_LABELS = {
  acr: "Acrobatics", ani: "Animal Handling", arc: "Arcana", ath: "Athletics", dec: "Deception", his: "History",
  ins: "Insight", itm: "Intimidation", inv: "Investigation", med: "Medicine", nat: "Nature", prc: "Perception",
  prf: "Performance", per: "Persuasion", rel: "Religion", slt: "Sleight of Hand", ste: "Stealth", sur: "Survival",
  computerinterface: "Computer Interface", technologytoolkit: "Technology Toolkit"
};
export const PROF_TOOLS = new Set(["computerinterface", "technologytoolkit"]);
/** Proficiency Actions for a station key: the Deck Hand's live on the Any Station item. */
export const PROF_ITEM_ROLE = { deck: "any" };

/** The Gunner's weapon attacks (station actions that fire a weapon), for Tempo discounts. */
const WEAPON_ATTACKS = ["Fire", "Aimed Shot", "Empowered Shot", "Let 'em Have It!"];

const A = (role, skill, id, name, flavor, text, extra = {}) => ({ role, skill, id, name, flavor, text, tempo: 1, ...extra });

export const PROF_ACTIONS = [
  // Commander
  A("commander", "arc", "NOpaCmdOmens0000", "Read the Omens", "The stars have opinions.", "Gain 1 Tempo, then roll a d20 and record the number. Until the end of the encounter, you can replace one crew member's d20 roll with it. The ship holds one Omen die at a time.", { omen: true }),
  A("commander", "dec", "NOpaCmdBluff0000", "Bluff the Channel", "\"Reinforcements are thirty seconds out.\"", "Gain 1 Tempo, and the enemy ship loses 1 Tempo.", { enemy: "bluff" }),
  A("commander", "his", "NOpaCmdSeenThis0", "We've Seen This Before", "That hull shape fought at Kessar Gate.", "Gain 1 Tempo; choose an enemy ship. You learn its AC and one of its weapons, and until your next turn its attacks against your ship take a penalty equal to your PB.", { enemy: "seen" }),
  A("commander", "ins", "NOpaCmdKnowCrew0", "Know Your Crew", "You know who needs a push.", "Gain 1 Tempo; choose a crew member. They add your Wisdom modifier to their next Station Check this round.", { crew: 1, fx: [{ kind: "check", value: { ab: "wis" }, who: "target", until: "round", once: true }] }),
  A("commander", "itm", "NOpaCmdIronVoice", "Iron Voice", "Nobody panics on your bridge.", "Gain 1 Tempo; crew members add 1 to Station Checks until your next turn.", { fx: [{ kind: "check", value: 1, until: "shipTurn" }] }),
  A("commander", "inv", "NOpaCmdStatusRep", "Status Report", "You ask the right questions in the right order.", "Gain 1 Tempo; choose an enemy ship. You learn its current HP, Strain and Mishaps.", { enemy: "status" }),
  A("commander", "prc", "NOpaCmdEyesField", "Eyes on the Field", "You see the opening for someone else.", "Gain 1 Tempo; one crew member's next station action this round costs 1 less Tempo (minimum 0).", { crew: 1, fx: [{ kind: "tempo", value: 1, who: "target", until: "round", once: true }] }),
  A("commander", "prf", "NOpaCmdRousing00", "Rousing Speech", "", "Gain 1 Tempo; each crew member gains temporary Hit Points equal to your Charisma modifier (minimum 1).", { thp: { who: "all", ab: "cha", min: 1 } }),
  A("commander", "per", "NOpaCmdInspire00", "Inspire", "", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your PB and adds 1d4 to their next Station Check.", { thp: { who: "one", pb: true }, fx: [{ kind: "check", dice: "1d4", who: "target", until: "encounter", once: true }] }),
  A("commander", "rel", "NOpaCmdBlessing0", "Blessing of the Voyage", "A few words before the storm.", "Gain 1 Tempo; until your next turn, up to three crew members can each add 1d4 to one Station Check or saving throw.", { crew: 3, fx: [{ kind: "check", dice: "1d4", who: "targets", save: true, until: "shipTurn", once: true }] }),
  // Helmsman
  A("helmsman", "acr", "NOpaHlmBarrelRol", "Barrel Roll", "You fly the way you tumble.", "Gain 1 Tempo, and the ship gains +2 AC until the start of its next turn.", { fx: [{ kind: "ac", value: 2, until: "shipTurn" }] }),
  A("helmsman", "ani", "NOpaHlmRideIt000", "Ride It", "The ship bucks like something alive, and you ride it like one.", "Gain 1 Tempo; the ship gains +1 AC until its next turn, and it can change facing once this turn without spending movement.", { fx: [{ kind: "ac", value: 1, until: "shipTurn" }, { kind: "turn", until: "shipTurn", once: true }] }),
  A("helmsman", "ath", "NOpaHlmBully0000", "Bully on the Pitch", "You have an innate understanding of how to use size and speed to gain advantage in a scrap.", "Gain 1 Tempo, and the ship's Speed increases by 1 this turn.", { speed: 1 }),
  A("helmsman", "computerinterface", "NOpaHlmFlightPln", "Flight Plan", "You program the evasion in advance.", "Gain 1 Tempo; the first attack that hits the ship before your next turn deals half damage.", { fx: [{ kind: "halve", until: "shipTurn", once: true }] }),
  A("helmsman", "dec", "NOpaHlmFeint0000", "Feint", "Go left, mean right.", "Gain 1 Tempo; the enemy ship's next action against your ship costs it 1 additional Tempo.", { enemy: "feint" }),
  A("helmsman", "his", "NOpaHlmTextbook0", "Textbook Maneuver", "Page 40, the Varn Pivot.", "Gain 1 Tempo, and the ship can take Attack Position without spending Tempo this turn.", { fx: [{ kind: "tempo", value: 99, action: "Attack Position", until: "shipTurn", once: true }] }),
  A("helmsman", "ins", "NOpaHlmPredict00", "Predict the Pilot", "You see their move before they make it.", "Gain 1 Tempo; before your next turn, your ship can move 1 space at any time, even during another ship's turn.", { fx: [{ kind: "move", until: "shipTurn", once: true, button: true }] }),
  A("helmsman", "itm", "NOpaHlmChicken00", "Game of Chicken", "Straight at them.", "Gain 1 Tempo; on its next turn, the enemy ship must end its movement farther from your ship than it started, or lose 2 Tempo.", { enemy: "chicken" }),
  A("helmsman", "prc", "NOpaHlmSpotGap00", "Spot the Gap", "There's room. Barely.", "Gain 2 Tempo.", { tempo: 2 }),
  A("helmsman", "slt", "NOpaHlmFeather00", "Feather Touch", "The smallest input, exactly when it matters.", "Gain 1 Tempo, and the ship can change its facing once this turn without spending movement.", { fx: [{ kind: "turn", until: "shipTurn", once: true }] }),
  A("helmsman", "ste", "NOpaHlmRunDark00", "Running Dark", "Lights off, engines quiet, coast.", "Gain 1 Tempo; until the ship's next turn, attacks against it take a penalty equal to your PB.", { fx: [{ kind: "ac", value: "pb", until: "shipTurn" }] }),
  A("helmsman", "sur", "NOpaHlmHunter000", "Hunter's Instinct", "You've chased things before.", "Gain 1 Tempo; choose an enemy ship. Each time it moves before your next turn, your ship can move 1 space toward it or away from it, without spending Tempo.", { enemy: "hunter" }),
  // Navigator
  A("navigator", "acr", "NOpaNavNeedle000", "Threading the Needle", "You find the line nobody else sees.", "Gain 1 Tempo; the ship gains +1 AC and its Speed increases by 1 until its next turn.", { speed: 1, fx: [{ kind: "ac", value: 1, until: "shipTurn" }] }),
  A("navigator", "arc", "NOpaNavLeyLine00", "Ley-Line Sailing", "You plot along currents most charts don't show.", "Gain 1 Tempo; the next damage the ship takes this round is reduced by your Intelligence modifier + PB.", { fx: [{ kind: "dr", value: { ab: "int", pb: true }, until: "round", once: true }] }),
  A("navigator", "dec", "NOpaNavFalseEcho", "False Echo", "A second ship on their screens, just like yours.", "Gain 1 Tempo; the next attack against the ship this round has a 50% chance to target the decoy instead and miss.", { fx: [{ kind: "decoy", until: "round", once: true }] }),
  A("navigator", "his", "NOpaNavStarChart", "Old Star Charts", "You remember a route nobody uses anymore.", "Gain 1 Tempo, and the ship has half cover (+2 AC) until its next turn.", { fx: [{ kind: "ac", value: 2, until: "shipTurn" }] }),
  A("navigator", "ins", "NOpaNavBluffDet0", "Bluff Detector", "You filter their noise out of your sensors.", "Gain 1 Tempo and reduce Strain by 1.", { strain: 1 }),
  A("navigator", "itm", "NOpaNavShowForce", "Show of Force", "You paint them with every sensor you have.", "Gain 1 Tempo; the enemy ship can't gain Tempo on its next turn.", { enemy: "noGain" }),
  A("navigator", "inv", "NOpaNavTriangul0", "Triangulate", "Three readings and a hunch.", "Gain 1 Tempo; choose an enemy ship. Your ship's next hit against it this round deals extra damage equal to your Intelligence modifier.", { enemy: "triangulate" }),
  A("navigator", "nat", "NOpaNavReadVoid0", "Read the Void", "Solar wind, gravity wells and nebulae are weather, and you ride the weather instead of fighting it.", "Gain 1 Tempo and reduce Strain by 1.", { strain: 1 }),
  A("navigator", "prc", "NOpaNavSweep0000", "Sensor Sweep", "Nothing hides from a patient scan.", "Gain 1 Tempo; your ship's next attack this round adds your Wisdom modifier to the attack roll.", { fx: [{ kind: "atk", value: { ab: "wis" }, until: "round", once: true }] }),
  A("navigator", "per", "NOpaNavTraffic00", "Traffic Control", "You talk the local traffic into clearing you a lane.", "Gain 2 Tempo.", { tempo: 2 }),
  A("navigator", "ste", "NOpaNavGhostSig0", "Ghost Signature", "On their screens you are a rock, then nothing.", "Gain 1 Tempo; choose one enemy ship. Your ship is hidden from it until your ship attacks, or until that ship succeeds on a Perception check against your check total.", { enemy: "ghost" }),
  A("navigator", "technologytoolkit", "NOpaNavSignalBst", "Signal Boost", "", "Gain 1 Tempo; your ship's next hit this round deals extra damage equal to your Intelligence modifier.", { fx: [{ kind: "dmg", value: { ab: "int" }, until: "round", once: true }] }),
  // Gunner
  A("gunner", "acr", "NOpaGunSeaLegs00", "Sea Legs", "The deck pitches, your aim doesn't.", "Gain 1 Tempo, and your next hit this turn adds your Dexterity modifier to its damage.", { fx: [{ kind: "dmg", value: { ab: "dex" }, who: "self", until: "shipTurn", once: true }] }),
  A("gunner", "ath", "NOpaGunGoldenArm", "Golden Arm", "You have spent much of your life playing sports. You understand trajectories and ranges better than most.", "Gain 1 Tempo, and you can make one weapon attack without spending Tempo.", { fx: [{ kind: "tempo", value: 99, actions: WEAPON_ATTACKS, who: "self", until: "encounter", once: true }] }),
  A("gunner", "computerinterface", "NOpaGunHardLock0", "Hard Lock", "", "Gain 1 Tempo; choose a target. The first hit on it from your ship before your next turn also knocks out one of its systems (weapons, engines or sensors, your choice) until the end of its next turn.", { enemy: "hardLock" }),
  A("gunner", "dec", "NOpaGunFakeLock0", "Fake Lock", "Paint them, then don't fire.", "Gain 1 Tempo; the target ship can't take Reactions (such as Countermeasures or Shoot it Down) until its next turn.", { enemy: "fakeLock" }),
  A("gunner", "his", "NOpaGunWeakPoint", "Known Weak Point", "Every ship of that class has the same seam.", "Gain 1 Tempo; your next hit this turn is a critical hit on a roll of 19 or 20.", { fx: [{ kind: "crit", value: 19, who: "self", until: "shipTurn", once: true }] }),
  A("gunner", "ins", "NOpaGunLeadTarg0", "Lead the Target", "You shoot where they're going to be.", "Gain 1 Tempo, and add your PB to your next attack roll this turn.", { fx: [{ kind: "atk", value: "pb", who: "self", until: "shipTurn", once: true }] }),
  A("gunner", "itm", "NOpaGunWarnShot0", "Warning Shot", "Across the bow.", "Gain 1 Tempo, and the enemy ship loses 1 Tempo. A ship that is outmatched may flee or surrender (GM's call).", { enemy: "warn" }),
  A("gunner", "prc", "NOpaGunEagleEye0", "Eagle Eye", "", "Gain 1 Tempo; your next hit this turn deals extra damage equal to your Wisdom modifier.", { fx: [{ kind: "dmg", value: { ab: "wis" }, who: "self", until: "shipTurn", once: true }] }),
  A("gunner", "rel", "NOpaGunTheWay000", "It Is the Way", "You don't need to see it. You fire on faith.", "Gain 1 Tempo; your next attack this turn adds your Wisdom modifier to the attack roll and to the damage.", { fx: [{ kind: "atk", value: { ab: "wis" }, who: "self", until: "shipTurn", once: true }, { kind: "dmg", value: { ab: "wis" }, who: "self", until: "shipTurn", once: true, attack: true }] }),
  A("gunner", "slt", "NOpaGunQuickHand", "Quick Hands", "Reloads are for people who stop shooting.", "Gain 1 Tempo; your next weapon attack this turn costs 1 less Tempo (minimum 0).", { fx: [{ kind: "tempo", value: 1, actions: WEAPON_ATTACKS, who: "self", until: "shipTurn", once: true }] }),
  A("gunner", "sur", "NOpaGunPatient00", "Patient Shot", "Breathe out, then squeeze.", "Gain 1 Tempo; your next hit this turn deals one extra die of the weapon's damage.", { fx: [{ kind: "dmgDie", value: 1, who: "self", until: "shipTurn", once: true }] }),
  // Engineer
  A("engineer", "arc", "NOpaEngArcaneByp", "Arcane Bypass", "You talk to the parts of the drive that aren't strictly physics.", "Gain 1 Tempo and reduce Strain by your Intelligence modifier (minimum 1).", { strain: { ab: "int", min: 1 } }),
  A("engineer", "ath", "NOpaEngPercussiv", "Percussive Maintenance", "Sometimes you just need to show it who's boss.", "Gain 1 Tempo and reduce Strain by your Strength modifier (minimum 1).", { strain: { ab: "str", min: 1 } }),
  A("engineer", "computerinterface", "NOpaEngDiagnost0", "Diagnostic Routine", "", "Gain 1 Tempo and reduce Strain by your Intelligence modifier (minimum 1).", { strain: { ab: "int", min: 1 } }),
  A("engineer", "his", "NOpaEngVintage00", "Vintage Parts", "They stopped making these. You didn't stop keeping them.", "Gain 1 Tempo and reduce Strain by 2.", { strain: 2 }),
  A("engineer", "ins", "NOpaEngListenHer", "Listen to Her", "You can feel what the ship needs.", "Gain 1 Tempo and reduce Strain by your Wisdom modifier (minimum 1).", { strain: { ab: "wis", min: 1 } }),
  A("engineer", "inv", "NOpaEngRootCause", "Root Cause", "Fix the problem, not the symptom.", "Gain 1 Tempo and reduce Strain by your Intelligence modifier + 1.", { strain: { ab: "int", min: 0, plus: 1 } }),
  A("engineer", "prc", "NOpaEngSpark0000", "Spot the Spark", "You catch it before it catches.", "Gain 1 Tempo, reduce Strain by 1, and the next Strain the ship would gain this round is reduced by 1.", { strain: 1, fx: [{ kind: "strainCut", value: 1, until: "round", once: true }] }),
  A("engineer", "per", "NOpaEngSweetTalk", "Sweet Talk the Reactor", "\"Come on, baby. Just a little more.\"", "Gain 1 Tempo and reduce Strain by your Charisma modifier (minimum 1).", { strain: { ab: "cha", min: 1 } }),
  A("engineer", "slt", "NOpaEngHotSwap00", "Hot Swap", "You reroute power with the panel still live.", "Gain 1 Tempo, reduce Strain by 1, and the next weapon hit from this ship this round deals extra damage equal to your PB.", { strain: 1, fx: [{ kind: "dmg", value: "pb", until: "round", once: true }] }),
  A("engineer", "technologytoolkit", "NOpaEngOverclock", "Overclock", "", "Gain 1 Tempo; the next weapon hit from this ship this round deals extra damage equal to your PB, and the ship gains 1 Strain.", { strain: -1, fx: [{ kind: "dmg", value: "pb", until: "round", once: true }] }),
  // Medic
  A("medic", "computerinterface", "NOpaMedBiomon000", "Biomonitor", "", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your PB + Intelligence modifier.", { thp: { who: "one", pb: true, ab: "int" } }),
  A("medic", "his", "NOpaMedRecords00", "Field Records", "You've treated this injury before, in a worse place.", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your PB + Intelligence modifier.", { thp: { who: "one", pb: true, ab: "int" } }),
  A("medic", "ins", "NOpaMedBedside00", "Bedside Manner", "Steady voice, steady hands.", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your PB + Wisdom modifier.", { thp: { who: "one", pb: true, ab: "wis" } }),
  A("medic", "inv", "NOpaMedDiagnosis", "Diagnosis", "It isn't what it looks like.", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your Intelligence modifier + PB.", { thp: { who: "one", pb: true, ab: "int" } }),
  A("medic", "med", "NOpaMedPressure0", "Put Pressure on It, I'll Be Right There!", "You shout the instructions over the comm and run.", "Gain 1 Tempo; one injured crew member anywhere aboard regains 1 Hit Point, and you can move to that crew member's location as a free action.", { heal: { who: "one", flat: 1 }, injured: true, goTo: true }),
  A("medic", "nat", "NOpaMedRemedy000", "Home Remedy", "Something from the hydroponics bay.", "Gain 1 Tempo, and one crew member regains Hit Points equal to your Wisdom modifier + PB.", { heal: { who: "one", pb: true, ab: "wis" } }),
  A("medic", "prc", "NOpaMedBleeder00", "Spot the Bleeder", "", "Gain 1 Tempo; one crew member gains temporary Hit Points equal to your PB + Wisdom modifier.", { thp: { who: "one", pb: true, ab: "wis" } }),
  A("medic", "per", "NOpaMedCalmDown0", "Calm Down", "Breathe. Again.", "Gain 1 Tempo; one crew member adds your Charisma modifier to their next Station Check this round.", { crew: 1, fx: [{ kind: "check", value: { ab: "cha" }, who: "target", until: "round", once: true }] }),
  A("medic", "rel", "NOpaMedNotYet000", "Not Yet, You Don't!", "", "Gain 1 Tempo; choose a crew member. The next time they would drop to 0 Hit Points before your next turn, they drop to 1 instead.", { crew: 1, fx: [{ kind: "notYet", who: "target", until: "shipTurn", once: true }] }),
  A("medic", "technologytoolkit", "NOpaMedAutoDoc00", "Auto-Doc", "You hook a crew member to the auto-doc.", "Gain 1 Tempo; at the start of each of the ship's turns for the next minute, they regain Hit Points equal to your PB.", { crew: 1, fx: [{ kind: "regen", value: "pb", who: "target", until: "encounter", charges: 10 }] }),
  // Cook
  A("cook", "ath", "NOpaCookHeat0000", "If You Can't Stand the Heat", "Kitchens are hot, sweaty places of suffering, and you thrive there.", "Gain 1 Tempo, and you are fire resistant until the end of your next turn.", { fx: [{ kind: "resist", damage: "fire", who: "self", until: "endTurn" }] }),
  A("cook", "his", "NOpaCookGrandma0", "Grandmother's Recipe", "Some meals are older than the ship.", "Gain 2 Tempo.", { tempo: 2 }),
  A("cook", "ins", "NOpaCookMoms0000", "Mom's Cooking", "You know who's having a bad day.", "Gain 1 Tempo; the crew member with the lowest HP gets Comfort Food.", { comfort: "lowest" }),
  A("cook", "med", "NOpaCookSoup0000", "Chicken Soup", "It actually works.", "Gain 1 Tempo; one crew member gets Comfort Food and regains 1d6 Hit Points.", { comfort: "one", heal: { who: "one", dice: "1d6" } }),
  A("cook", "nat", "NOpaCookFresh000", "Fresh Ingredients", "Real food, not paste.", "Gain 1 Tempo; one crew member gets a provision of your choice, doubled: Coffee adds 2d4, Comfort Food gives twice the temporary Hit Points, and Sugar Rush also gains 1 more Tempo.", { crew: 1, provision: { pick: true, double: true } }),
  A("cook", "prc", "NOpaCookNose0000", "Nose for Trouble", "You smell it before the sensors do.", "Gain 1 Tempo and reduce Strain by 1.", { strain: 1 }),
  A("cook", "prf", "NOpaCookTheater0", "Dinner Theater", "Morale is a menu item.", "Gain 1 Tempo; two crew members each add 1d4 to their next Station Check this round.", { crew: 2, fx: [{ kind: "check", dice: "1d4", who: "targets", until: "round", once: true }] }),
  A("cook", "per", "NOpaCookSeconds0", "Second Helpings", "", "Gain 1 Tempo; one crew member gets a provision of your choice now, and another of your choice at the start of the next round (it replaces the first).", { crew: 1, provision: { pick: true, seconds: true } }),
  A("cook", "slt", "NOpaCookPlates00", "Plate Spinning", "Somehow everyone gets fed mid-firefight.", "Gain 1 Tempo; two crew members each get a provision of your choice (they can differ).", { crew: 2, provision: { pick: true } }),
  A("cook", "sur", "NOpaCookGoGoJuic", "Go Go Juice", "You hand it out on the way past.", "Gain 1 Tempo; up to PB crew members each get Coffee. No move needed.", { crew: "pb", provision: { kind: "coffee" } }),
  // Deck Hand
  A("deck", "acr", "NOpaDeckRigging0", "Rigging Run", "You swing, vault and slide from one emergency to the next.", "Gain 1 Tempo and reduce Strain by your Dexterity modifier (minimum 1).", { strain: { ab: "dex", min: 1 } }),
  A("deck", "ani", "NOpaDeckEasyGirl", "Easy, Girl", "You talk the ship down like a spooked horse.", "Gain 1 Tempo and reduce Strain by your Wisdom modifier (minimum 1).", { strain: { ab: "wis", min: 1 } }),
  A("deck", "ath", "NOpaDeckStayPut0", "Stay Put!", "You use your body to manhandle something that is threatening to break loose.", "Gain 2 Tempo and reduce Strain by 1.", { tempo: 2, strain: 1 }),
  A("deck", "his", "NOpaDeckBones000", "Old Ship's Bones", "You know where this class of ship always breaks, and you get there first.", "Gain 1 Tempo and reduce Strain by 2.", { strain: 2 }),
  A("deck", "ins", "NOpaDeckGutFeel0", "Gut Feeling", "You fix it before it breaks.", "Gain 1 Tempo and reduce Strain by 1.", { strain: 1 }),
  A("deck", "inv", "NOpaDeckLeak0000", "Find the Leak", "Follow the hiss to the source.", "Gain 1 Tempo and reduce Strain by your Intelligence modifier (minimum 2).", { strain: { ab: "int", min: 2 } }),
  A("deck", "prc", "NOpaDeckLooseBlt", "Loose Bolt", "You spot the weak plate before it goes.", "Gain 1 Tempo; the next time the ship takes damage this round, reduce that damage by twice your PB.", { fx: [{ kind: "dr", value: { pb: 2 }, until: "round", once: true }] }),
  A("deck", "prf", "NOpaDeckWorkSong", "Work Song", "Everybody pulls on three.", "Gain 1 Tempo and reduce Strain by your Charisma modifier (minimum 1).", { strain: { ab: "cha", min: 1 } }),
  A("deck", "sur", "NOpaDeckMakeDo00", "Make Do", "Duct tape and a prayer.", "Gain 1 Tempo and reduce Strain by your Wisdom modifier (minimum 1).", { strain: { ab: "wis", min: 1 } })
];

export const PROF_BY_ID = Object.fromEntries(PROF_ACTIONS.map(a => [a.id, a]));

/** True when the module applies the whole effect of a success (nothing is left for the table to apply). */
export function automated(a) {
  if ( /^Gain \d Tempo\.$/.test(a.text) ) return true;
  return !a.more && !!(a.strain || a.thp || a.heal || a.comfort || a.speed || a.fx || a.enemy || a.omen || a.provision);
}
