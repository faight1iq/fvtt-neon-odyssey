// Rebuild a character from the Neon Odyssey compendium (John, 2026-12-21).
//
// Playtest characters were built with older or incomplete class data. A rebuild replaces the character's
// progression with fresh compendium copies and carries over what the player chose:
//   - Rebuilt from the compendium: each class item (at its current level), its subclass, the species and the
//     background, and every feature their ItemGrant advancements give up to that level.
//   - Carried over from the original: Hit Point rolls, Ability Score Improvement or feat choices, Trait choices
//     (skills, tools, languages), ItemChoice picks, the custom name and spent uses of any feature the player
//     renamed or used, and every item that is not progression (gear, weapons, spells, consumables, containers,
//     Crew Role items, items the player made), plus currency, abilities, biography, image, token and ownership.
// The actor is changed in place, so its ID, the user's character link and its tokens keep working. Back it up
// first (the GM button does this, into "zz Backup <date> (before rebuild)", observable by its owners).
//
// game.modules.get("fvtt-neon-odyssey").api.rebuildCharacter(actor, { apply, subclass })
//   apply: false reports the plan only; subclass: identifier or name to use when the character has none.

const MODULE_ID = "fvtt-neon-odyssey";
const PROGRESSION = new Set(["class", "subclass", "race", "background"]);
const PACKS = { classes: `${MODULE_ID}.classes`, origins: `${MODULE_ID}.origins`, features: `${MODULE_ID}.class-features`, feats: `${MODULE_ID}.feats` };

const advList = item => { const a = item?.system?.advancement; return Array.isArray(a) ? a : Object.values(a ?? {}); };
const srcOf = item => item?._stats?.compendiumSource || item?.flags?.core?.sourceId || item?.flags?.dnd5e?.sourceId || null;
const ident = item => item?.system?.identifier || (item?.name ?? "").slugify?.({ strict: true }) || "";
const newId = () => foundry.utils.randomID(16);

/** Find the compendium document for an original progression item: by source, then identifier, then name. */
async function compendiumFor(orig, packIds) {
  const src = srcOf(orig);
  if ( src?.startsWith(`Compendium.${MODULE_ID}.`) ) { const d = await fromUuid(src); if ( d ) return d; }
  for ( const id of packIds ) {
    const pack = game.packs.get(id); if ( !pack ) continue;
    const index = await pack.getIndex({ fields: ["system.identifier", "type"] });
    const hit = index.find(e => (e.type === orig.type) && (e.system?.identifier === ident(orig)))
      ?? index.find(e => (e.type === orig.type) && (e.name === orig.name));
    if ( hit ) return pack.getDocument(hit._id);
  }
  return null;
}

/** A subclass for a class by identifier or name, from the classes pack. */
async function findSubclass(classIdentifier, want) {
  const pack = game.packs.get(PACKS.classes);
  const index = await pack.getIndex({ fields: ["system.identifier", "system.classIdentifier", "type"] });
  const w = String(want ?? "").toLowerCase();
  const hit = index.find(e => (e.type === "subclass") && (e.system?.classIdentifier === classIdentifier)
    && ((e.system?.identifier === w) || (e.name.toLowerCase() === w)));
  return hit ? pack.getDocument(hit._id) : null;
}

/**
 * Plan the rebuild of one actor. Returns { actor, deletes, creates, keep, notes, missing } without changing it.
 * @param {Actor} actor
 * @param {{subclass?: string}} [opts]
 */
export async function planRebuild(actor, { subclass } = {}) {
  const items = actor.items.map(i => i.toObject());
  const notes = [], missing = [];
  // The original's items by ID and by compendium source (for names, uses and choices).
  const byId = new Map(items.map(i => [i._id, i]));
  const origByUuid = new Map();
  for ( const it of items ) { const s = srcOf(it); if ( s ) origByUuid.set(s, it); }
  // An item granted by advancement is progression only when the item that granted it is: a cantrip chosen through a
  // player-made Magic Initiate item stays, a feature granted by the class goes.
  const memo = new Map();
  const isProgression = it => {
    if ( memo.has(it._id) ) return memo.get(it._id);
    memo.set(it._id, false);
    let r = PROGRESSION.has(it.type);
    const origin = it.flags?.dnd5e?.advancementOrigin;
    if ( !r && origin ) { const parent = byId.get(origin.split(".")[0]); r = parent ? isProgression(parent) : true; }
    if ( !r && !origin ) r = (it.type === "feat") && String(srcOf(it) ?? "").startsWith(`Compendium.${MODULE_ID}.`) && !it.flags?.[MODULE_ID]?.crewRole;
    memo.set(it._id, r);
    return r;
  };
  // A recorded pick counts only if the character still has it (by source, or by name: "Magic Initiate (Wizard)").
  const stillHas = doc => origByUuid.has(doc.uuid) || items.some(i => i.name.toLowerCase().startsWith(doc.name.toLowerCase()));
  const deletes = items.filter(isProgression).map(i => i._id);
  const keep = items.filter(i => !isProgression(i));
  const creates = [];
  const unlinked = [];   // kept items whose advancementOrigin must be cleared

  /** Copy a compendium document as a new embedded item, keeping the player's name, spent uses and own choices. */
  const embed = async (doc, origin) => {
    const data = doc.toObject();
    const uuid = doc.uuid;
    data._id = newId();
    foundry.utils.setProperty(data, "_stats.compendiumSource", uuid);
    if ( origin ) foundry.utils.setProperty(data, "flags.dnd5e.advancementOrigin", origin);
    const was = origByUuid.get(uuid);
    if ( was ) {
      if ( was.name !== data.name ) { notes.push(`kept the name "${was.name}" for ${data.name}`); data.name = was.name; }
      if ( data.system?.uses && was.system?.uses?.spent ) data.system.uses.spent = was.system.uses.spent;
    }
    creates.push(data);
    // A granted feat can have choices of its own (Planetary Adaptation, Magic Initiate): carry them over.
    if ( advList(data).length ) await fill(data, was, 99);
    return data;
  };

  /** Set every advancement value of `data` from the original item `orig`, embedding what they grant up to `level`. */
  const fill = async (data, orig, level) => {
    const origAdv = new Map(advList(orig).map(a => [a._id, a]));
    const advs = Array.isArray(data.system.advancement) ? data.system.advancement : Object.values(data.system.advancement ?? {});
    for ( const adv of advs ) {
      const old = origAdv.get(adv._id);
      const lv = adv.level ?? 0;
      if ( (data.type === "class" || data.type === "subclass") && (lv > level) ) { adv.value = {}; continue; }
      switch ( adv.type ) {
        case "ItemGrant": {
          const added = {};
          const optional = adv.configuration?.optional;
          for ( const entry of adv.configuration?.items ?? [] ) {
            const uuid = typeof entry === "string" ? entry : entry.uuid;
            if ( (optional || entry.optional) && !origByUuid.has(uuid) ) continue;   // keep optional grants only if the original had them
            const g = await fromUuid(uuid);
            if ( !g ) { missing.push(`${data.name}: granted item ${uuid} not found`); continue; }
            added[(await embed(g, `${data._id}.${adv._id}`))._id] = uuid;
          }
          adv.value = { added };
          break;
        }
        case "ItemChoice": {
          const added = {};
          for ( const [l, picks] of Object.entries(old?.value?.added ?? {}) ) {
            if ( Number(l) > level ) continue;
            added[l] = {};
            for ( const uuid of Object.values(picks ?? {}) ) {
              const g = await fromUuid(uuid);
              if ( !g ) { missing.push(`${data.name}: chosen item ${uuid} not found`); continue; }
              if ( !stillHas(g) ) { notes.push(`${data.name}: left out ${g.name}, recorded as a choice but not on the sheet`); continue; }
              added[l][(await embed(g, `${data._id}.${adv._id}`))._id] = uuid;
            }
          }
          adv.value = { ...(old?.value ?? {}), added };
          if ( !old ) missing.push(`${data.name}: choice "${adv.title || adv.type}" at level ${lv} has no original pick`);
          break;
        }
        case "AbilityScoreImprovement": {
          if ( !old?.value ) { missing.push(`${data.name}: Ability Score Improvement at level ${lv} has no original choice (ability scores are kept as they are)`); adv.value = {}; break; }
          const v = foundry.utils.deepClone(old.value);
          if ( v.type === "feat" ) {
            const feat = {};
            for ( const uuid of Object.values(v.feat ?? {}) ) {
              const g = await fromUuid(uuid);
              if ( g && !stillHas(g) ) notes.push(`${data.name}: left out ${g.name}, recorded as a choice but not on the sheet`);
              else if ( g ) feat[(await embed(g, `${data._id}.${adv._id}`))._id] = uuid;
              else missing.push(`${data.name}: feat ${uuid} not found`);
            }
            v.feat = feat;
          }
          adv.value = v;
          break;
        }
        case "HitPoints": {
          const v = {};
          for ( let l = 1; l <= level; l++ ) v[l] = old?.value?.[l] ?? ((l === 1) ? "max" : "avg");
          adv.value = v;
          if ( !old ) notes.push(`${data.name}: no original Hit Point rolls; used maximum at level 1 and average after`);
          break;
        }
        case "Subclass": break;   // set below once the subclass item has an ID
        default:
          if ( old?.value !== undefined ) adv.value = foundry.utils.deepClone(old.value);
          else if ( ["Trait", "Size"].includes(adv.type) && (lv <= level) && adv.configuration?.choices?.length ) missing.push(`${data.name}: ${adv.type} "${adv.title || ""}" at level ${lv} has no original choice (the sheet's current proficiencies are kept)`);
      }
    }
  };

  /** Rebuild one progression item and everything its advancements give up to `level`. */
  const rebuild = async (orig, doc, level, extra = {}) => {
    const data = doc.toObject();
    data._id = orig?._id ?? newId();       // the same ID keeps references to the class item working
    foundry.utils.setProperty(data, "_stats.compendiumSource", doc.uuid);
    if ( data.type === "class" ) data.system.levels = level;
    Object.assign(data.system, extra);
    creates.push(data);
    await fill(data, orig, level);
    return data;
  };

  // Classes and their subclasses.
  const classes = items.filter(i => i.type === "class");
  if ( !classes.length ) notes.push("no class item; nothing to rebuild");
  for ( const orig of classes ) {
    const doc = await compendiumFor(orig, [PACKS.classes]);
    if ( !doc ) { missing.push(`class ${orig.name}: not found in the compendium`); deletes.splice(deletes.indexOf(orig._id), 1); keep.push(orig); continue; }
    const level = orig.system.levels ?? 1;
    const cls = await rebuild(orig, doc, level);
    const origSub = items.find(i => (i.type === "subclass") && (i.system?.classIdentifier === cls.system.identifier));
    let subDoc = origSub ? await compendiumFor(origSub, [PACKS.classes]) : null;
    if ( !subDoc && subclass ) { subDoc = await findSubclass(cls.system.identifier, subclass); if ( subDoc ) notes.push(`${cls.name}: subclass ${subDoc.name} chosen (the original had none)`); }
    if ( subDoc ) {
      const sub = await rebuild(origSub, subDoc, level);
      for ( const adv of advList(cls) ) if ( adv.type === "Subclass" ) adv.value = { document: sub._id, uuid: subDoc.uuid };
    } else if ( level >= 3 ) missing.push(`${cls.name}: no subclass (pass { subclass } to choose one)`);
  }
  // Species and background.
  for ( const type of ["race", "background"] ) {
    const orig = items.find(i => i.type === type);
    if ( !orig ) { missing.push(`no ${type === "race" ? "species" : "background"}`); continue; }
    const doc = await compendiumFor(orig, [PACKS.origins]);
    if ( !doc ) { missing.push(`${orig.name}: not in the compendium; the original is kept`); deletes.splice(deletes.indexOf(orig._id), 1); keep.push(orig); continue; }
    await rebuild(orig, doc, 0);
  }
  // Duplicates between kept player items and fresh features.
  //   Same name: the fresh compendium feature replaces the player-made copy.
  //   A kept feat that is a more specific form of a fresh one ("Magic Initiate (Wizard)" for "Magic Initiate") holds the
  //   player's picks, so the fresh one and everything it grants are left out.
  const dropCreate = id => {
    const i = creates.findIndex(c => c._id === id); if ( i < 0 ) return;
    const [c] = creates.splice(i, 1);
    for ( const child of creates.filter(x => String(x.flags?.dnd5e?.advancementOrigin ?? "").startsWith(`${c._id}.`)) ) dropCreate(child._id);
    for ( const parent of creates ) for ( const adv of advList(parent) ) {
      const a = adv.value?.added; if ( !a ) continue;
      delete a[id]; for ( const v of Object.values(a) ) if ( v && (typeof v === "object") ) delete v[id];
    }
  };
  for ( const k of [...keep] ) {
    if ( (k.type !== "feat") || k.flags?.[MODULE_ID]?.crewRole ) continue;
    const kn = k.name.toLowerCase();
    if ( creates.some(c => c.name.toLowerCase() === kn) ) {
      keep.splice(keep.indexOf(k), 1); deletes.push(k._id); notes.push(`dropped a duplicate of ${k.name}`); continue;
    }
    for ( const c of creates.filter(c => (c.type === "feat") && kn.startsWith(`${c.name.toLowerCase()} (`)) ) {
      notes.push(`kept the player's ${k.name} in place of a fresh ${c.name}`); dropCreate(c._id);
    }
  }
  // A player pick the new data no longer grants is kept rather than lost: spells, species traits, feats. Class features
  // are not kept: a class feature that is not granted any more was renamed or replaced.
  const made = new Set(creates.flatMap(c => [srcOf(c), c.name.toLowerCase()]));
  for ( const id of [...deletes] ) {
    const it = byId.get(id);
    if ( !it || PROGRESSION.has(it.type) || made.has(srcOf(it)) || made.has(it.name.toLowerCase()) ) continue;
    const src = String(srcOf(it) ?? "");
    if ( (it.type === "spell") || ((it.type === "feat") && !src.includes(".class-features.") && !src.includes(".classes.")) ) {
      deletes.splice(deletes.indexOf(id), 1);
      const k = foundry.utils.deepClone(it); delete k.flags?.dnd5e?.advancementOrigin;
      keep.push(k); notes.push(`kept ${it.name} (no longer granted by the new data)`);
      if ( !unlinked.includes(id) ) unlinked.push(id);
    }
  }
  return { actor, deletes, creates, keep, unlink: unlinked, notes, missing };
}

/** Rebuild (or plan) one actor. With apply, replaces its progression items and refills its Hit Points. */
export async function rebuildCharacter(actor, { apply = false, subclass } = {}) {
  if ( !game.user.isGM ) throw new Error("Only a GM can rebuild characters.");
  const plan = await planRebuild(actor, { subclass });
  const report = {
    actor: actor.name, remove: plan.deletes.length, add: plan.creates.length,
    added: plan.creates.map(c => `${c.type}: ${c.name}`), kept: plan.keep.map(k => `${k.type}: ${k.name}`),
    notes: plan.notes, missing: plan.missing
  };
  if ( !apply ) return report;
  if ( plan.deletes.length ) await actor.deleteEmbeddedDocuments("Item", plan.deletes, { isUndo: true });
  if ( plan.creates.length ) await actor.createEmbeddedDocuments("Item", plan.creates, { keepId: true, isUndo: true });
  if ( plan.unlink.length ) await actor.updateEmbeddedDocuments("Item", plan.unlink.map(_id => ({ _id, "flags.dnd5e.-=advancementOrigin": null })));
  const max = actor.system.attributes?.hp?.max;
  if ( Number.isFinite(max) ) await actor.update({ "system.attributes.hp.value": max });
  report.applied = true;
  return report;
}

/** Copy each actor into a backup folder its owners can open. Returns the folder. */
export async function backupCharacters(actors, label = "before rebuild") {
  const date = new Date().toISOString().slice(0, 10);
  const name = `zz Backup ${date} (${label})`;
  const folder = game.folders.find(f => (f.type === "Actor") && (f.name === name)) ?? await Folder.create({ name, type: "Actor", sorting: "a" });
  const data = actors.map(a => {
    const o = a.toObject(); delete o._id;
    o.folder = folder.id; o.name = `${a.name} (backup ${date})`;
    // Owners can open their backup to look things up; no one else can.
    o.ownership = Object.fromEntries(Object.entries(a.ownership).filter(([k, v]) => (k !== "default") && (v >= 3)).map(([k]) => [k, 2]));
    o.ownership.default = 0;
    return o;
  });
  await Actor.createDocuments(data);
  return folder;
}

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  mod.api ??= {};
  Object.assign(mod.api, { rebuildCharacter, planRebuild, backupCharacters });
});
