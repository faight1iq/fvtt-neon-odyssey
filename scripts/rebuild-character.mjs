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
  // Items granted by advancement on the original: id → uuid, and the original's data by uuid (for names, uses).
  const grantedIds = new Set();
  const origByUuid = new Map();
  for ( const it of items ) {
    if ( it.flags?.dnd5e?.advancementOrigin ) grantedIds.add(it._id);
    const s = srcOf(it); if ( s ) origByUuid.set(s, it);
  }
  const isProgression = it => PROGRESSION.has(it.type) || grantedIds.has(it._id)
    || ((it.type === "feat") && String(srcOf(it) ?? "").startsWith(`Compendium.${MODULE_ID}.`) && !it.flags?.[MODULE_ID]?.crewRole);
  const deletes = items.filter(isProgression).map(i => i._id);
  const keep = items.filter(i => !isProgression(i));
  const creates = [];

  /** Copy a compendium document as a new embedded item, keeping the player's name and spent uses. */
  const embed = (doc, origin) => {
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
    return data;
  };

  /** Rebuild one progression item and everything its advancements give up to `level`. */
  const rebuild = async (orig, doc, level, extra = {}) => {
    const data = doc.toObject();
    data._id = orig?._id ?? newId();       // the same ID keeps references to the class item working
    foundry.utils.setProperty(data, "_stats.compendiumSource", doc.uuid);
    if ( data.type === "class" ) data.system.levels = level;
    Object.assign(data.system, extra);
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
            added[embed(g, `${data._id}.${adv._id}`)._id] = uuid;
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
              added[l][embed(g, `${data._id}.${adv._id}`)._id] = uuid;
            }
          }
          adv.value = { ...(old?.value ?? {}), added };
          if ( !old ) missing.push(`${data.name}: choice "${adv.title || adv.type}" at level ${lv} has no original pick`);
          break;
        }
        case "AbilityScoreImprovement": {
          if ( !old?.value ) { missing.push(`${data.name}: Ability Score Improvement at level ${lv} has no original choice`); adv.value = {}; break; }
          const v = foundry.utils.deepClone(old.value);
          if ( v.type === "feat" ) {
            const feat = {};
            for ( const uuid of Object.values(v.feat ?? {}) ) {
              const g = await fromUuid(uuid);
              if ( g ) feat[embed(g, `${data._id}.${adv._id}`)._id] = uuid;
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
          else if ( ["Trait", "Size"].includes(adv.type) && (lv <= level) && adv.configuration?.choices?.length ) missing.push(`${data.name}: ${adv.type} "${adv.title || ""}" at level ${lv} has no original choice`);
      }
    }
    creates.push(data);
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
  // Player-made feats with the same name as a rebuilt feature are dropped (the rebuilt one replaces them).
  const fresh = new Set(creates.map(c => c.name.toLowerCase()));
  for ( const k of [...keep] ) {
    if ( (k.type === "feat") && !k.flags?.[MODULE_ID]?.crewRole && fresh.has(k.name.toLowerCase()) ) {
      keep.splice(keep.indexOf(k), 1); deletes.push(k._id); notes.push(`dropped a duplicate of ${k.name}`);
    }
  }
  return { actor, deletes, creates, keep, notes, missing };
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
