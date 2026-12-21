// Refresh character features from the Neon Odyssey compendium (GitHub issue #48).
//
// A character keeps its own copy of every feature, trait and feat it was given, so fixes made later in the module's
// packs do not reach it. This tool, a button in the module settings (GM only), updates those copies:
//   - It looks at every embedded Item of type "feat" on every character actor in the world.
//   - An item whose _stats.compendiumSource (or the older flags.core.sourceId) names one of this module's
//     class-features, origins or feats packs is matched to that pack document by ID. An item with no source at
//     all is matched by name and type, and only when exactly one pack document fits. An item whose source is any
//     other compendium is never touched.
//   - The matched item is updated in place (its _id stays, so class advancements and effect origins that point at
//     it still work). Its name, image, system data, flags and Active Effects become the pack version's, except:
//     the spent uses of the item and of each activity it keeps, the choices recorded in each advancement
//     (advancement "value", for example which options were picked), the enabled/disabled state of each effect,
//     and flags the pack version does not set (for example dnd5e.advancementOrigin).
//   - "Check" lists what would change without changing anything; "Refresh" makes the changes. Both report.
//
// The functions above the Foundry section use no Foundry globals so they can be tested in Node.

export const MODULE_ID = "fvtt-neon-odyssey";
export const FEATURE_PACKS = ["class-features", "origins", "feats"];
const SOURCE_RE = new RegExp(`^Compendium\\.${MODULE_ID}\\.([\\w-]+)\\.(?:Item\\.)?([A-Za-z0-9]{16})$`);

const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const isObj = o => o !== null && typeof o === "object" && !Array.isArray(o);
const asArray = a => (Array.isArray(a) ? a : isObj(a) ? Object.values(a) : []);

/** Deep merge: values in `b` win, objects merge, arrays and other values replace. Returns a new object. */
export function mergeDeep(a, b) {
  const out = isObj(a) ? clone(a) : {};
  for ( const [k, v] of Object.entries(b ?? {}) ) out[k] = isObj(v) && isObj(out[k]) ? mergeDeep(out[k], v) : clone(v);
  return out;
}

/** JSON with sorted keys, for comparing two documents regardless of key order. */
export function stableJSON(o) {
  if ( Array.isArray(o) ) return `[${o.map(stableJSON).join(",")}]`;
  if ( isObj(o) ) return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJSON(o[k])}`).join(",")}}`;
  return JSON.stringify(o ?? null);
}

/**
 * stableJSON of a copy with what Foundry changes on save taken out, for comparing only: HTML comments are removed
 * from strings (Foundry strips them from descriptions) and empty arrays and objects are dropped (Foundry drops
 * dnd5e.riders when it is empty). Without this, an item refreshed a moment ago still reports changes.
 */
export function cmpJSON(o) {
  const norm = v => {
    if ( typeof v === "string" ) return v.replace(/<!--[\s\S]*?-->/g, "");
    if ( Array.isArray(v) ) return v.map(norm);
    if ( isObj(v) ) {
      const out = {};
      for ( const [k, x] of Object.entries(v) ) {
        const n = norm(x);
        if ( (Array.isArray(n) && !n.length) || (isObj(n) && !Object.keys(n).length) ) continue;
        out[k] = n;
      }
      return out;
    }
    return v;
  };
  return stableJSON(norm(o));
}

/** The compendium UUID an embedded item was created from, or null. */
export function sourceOf(item) {
  return item?._stats?.compendiumSource || item?.flags?.core?.sourceId || item?.flags?.dnd5e?.sourceId || null;
}

/**
 * Build the lookup tables for a set of pack documents.
 * @param {object[]} docs  Plain pack Item data, each with `_pack` set to the pack name.
 */
export function buildCatalog(docs) {
  const byId = new Map(); const byName = new Map();
  for ( const d of docs ) {
    byId.set(`${d._pack}.${d._id}`, d);
    const key = `${d.type}|${String(d.name).trim().toLowerCase()}`;
    if ( !byName.has(key) ) byName.set(key, []);
    byName.get(key).push(d);
  }
  return { byId, byName };
}

/**
 * Find the pack document an embedded item came from.
 * @returns {{status: "match"|"skip"|"missing"|"ambiguous", how?: string, doc?: object, reason?: string}}
 */
export function findPackItem(item, catalog) {
  if ( item.type !== "feat" ) return { status: "skip", reason: "not a feature" };
  const src = sourceOf(item);
  if ( src ) {
    const m = SOURCE_RE.exec(src);
    if ( !m ) return { status: "skip", reason: "from another compendium" };
    if ( !FEATURE_PACKS.includes(m[1]) ) return { status: "skip", reason: `from the module's ${m[1]} pack` };
    const doc = catalog.byId.get(`${m[1]}.${m[2]}`);
    return doc ? { status: "match", how: "source", doc } : { status: "missing", reason: `${src} is no longer in the pack` };
  }
  let list = catalog.byName.get(`${item.type}|${String(item.name).trim().toLowerCase()}`) ?? [];
  if ( !list.length ) return { status: "skip", reason: "no source and no pack item with this name" };
  if ( list.length > 1 ) {
    const narrow = (l, f) => { const n = l.filter(d => f(d) === f(item)); return n.length ? n : l; };
    list = narrow(list, d => d.system?.requirements ?? "");
    list = narrow(list, d => d.system?.identifier ?? "");
    list = narrow(list, d => `${d.system?.type?.value ?? ""}/${d.system?.type?.subtype ?? ""}`);
  }
  if ( list.length > 1 ) return { status: "ambiguous", reason: `${list.length} pack items named "${item.name}"` };
  return { status: "match", how: "name", doc: list[0] };
}

const effectView = e => {
  const { _id, name, img, type, system, changes, transfer, statuses, description, duration, flags, tint } = e;
  return { _id, name, img, type, system, changes, transfer, statuses: [...(statuses ?? [])].sort(), description,
    duration: duration && { seconds: duration.seconds ?? null, rounds: duration.rounds ?? null, turns: duration.turns ?? null },
    flags, tint };
};
const stripEffect = e => { const o = clone(e); delete o._key; delete o._stats; delete o.origin; return o; };

/**
 * Work out how to turn an embedded item into the current pack version.
 * @param {object} old   The embedded item's data (item.toObject()).
 * @param {object} doc   The pack document's data (with its effects).
 * @param {string} [sourceUuid]  Set _stats.compendiumSource to this when the item had none.
 * @returns {{changed: boolean, changes: string[], update: object, effects: {update: object[], create: object[], delete: string[]}}}
 */
export function planRefresh(old, doc, sourceUuid) {
  const sys = clone(doc.system ?? {});
  // Spent uses stay.
  if ( isObj(sys.uses) ) sys.uses.spent = old.system?.uses?.spent ?? 0;
  for ( const [id, a] of Object.entries(sys.activities ?? {}) ) {
    const o = old.system?.activities?.[id];
    if ( isObj(a.uses) && o?.uses ) a.uses.spent = o.uses.spent ?? 0;
  }
  // Choices recorded in advancements stay.
  if ( sys.advancement !== undefined ) {
    const oldAdv = asArray(old.system?.advancement);
    const keep = a => { const o = oldAdv.find(x => x._id === a._id); return o && o.value !== undefined ? { ...a, value: clone(o.value) } : a; };
    sys.advancement = Array.isArray(sys.advancement) ? sys.advancement.map(keep)
      : Object.fromEntries(Object.entries(sys.advancement).map(([k, a]) => [k, keep(a)]));
  }
  const flags = mergeDeep(old.flags ?? {}, doc.flags ?? {});

  const changes = [];
  if ( old.name !== doc.name ) changes.push("name");
  if ( old.img !== doc.img ) changes.push("image");
  const oldActs = old.system?.activities ?? {}; const newActs = sys.activities ?? {};
  const removedActs = Object.keys(oldActs).filter(id => !(id in newActs));
  const addedActs = Object.keys(newActs).filter(id => !(id in oldActs));
  if ( removedActs.length || addedActs.length ) changes.push(`activities ${Object.keys(oldActs).length} -> ${Object.keys(newActs).length}`);
  else if ( cmpJSON(oldActs) !== cmpJSON(newActs) ) changes.push("activities edited");
  const { activities: _a, ...restOld } = old.system ?? {}; const { activities: _b, ...restNew } = sys;
  if ( cmpJSON(restOld) !== cmpJSON(restNew) ) {
    const keys = [...new Set([...Object.keys(restOld), ...Object.keys(restNew)])].filter(k => cmpJSON(restOld[k]) !== cmpJSON(restNew[k]));
    changes.push(`system: ${keys.join(", ")}`);
  }
  if ( cmpJSON(old.flags ?? {}) !== cmpJSON(flags) ) changes.push("flags");

  const update = { _id: old._id, name: doc.name, img: doc.img, system: sys, flags };
  // Activities the pack no longer has are deleted explicitly; an ordinary update would keep them.
  for ( const id of removedActs ) update[`system.activities.-=${id}`] = null;
  if ( sourceUuid && !sourceOf(old) ) { update["_stats.compendiumSource"] = sourceUuid; changes.push("source set"); }

  const oldEff = new Map((old.effects ?? []).map(e => [e._id, e]));
  const newEff = doc.effects ?? [];
  const effects = { update: [], create: [], delete: [] };
  for ( const e of newEff ) {
    const o = oldEff.get(e._id);
    const data = stripEffect(e);
    if ( o ) {
      data.disabled = o.disabled ?? data.disabled;
      if ( stableJSON(effectView(o)) !== stableJSON(effectView(data)) ) effects.update.push(data);
    } else effects.create.push(data);
  }
  for ( const id of oldEff.keys() ) if ( !newEff.some(e => e._id === id) ) effects.delete.push(id);
  if ( effects.update.length || effects.create.length || effects.delete.length ) {
    changes.push(`effects +${effects.create.length} ~${effects.update.length} -${effects.delete.length}`);
  }
  return { changed: changes.length > 0, changes, update, effects };
}

/**
 * Plan the refresh of one actor's items.
 * @param {object[]} items  Embedded item data (item.toObject()).
 * @returns {{refresh: object[], unchanged: string[], skipped: object[], missing: object[], ambiguous: object[]}}
 */
export function planActor(items, catalog) {
  const out = { refresh: [], unchanged: [], skipped: [], missing: [], ambiguous: [] };
  for ( const it of items ) {
    const found = findPackItem(it, catalog);
    if ( found.status === "skip" ) { if ( it.type === "feat" ) out.skipped.push({ name: it.name, reason: found.reason }); continue; }
    if ( found.status === "missing" ) { out.missing.push({ name: it.name, reason: found.reason }); continue; }
    if ( found.status === "ambiguous" ) { out.ambiguous.push({ name: it.name, reason: found.reason }); continue; }
    const uuid = `Compendium.${MODULE_ID}.${found.doc._pack}.Item.${found.doc._id}`;
    const plan = planRefresh(it, found.doc, uuid);
    if ( plan.changed ) out.refresh.push({ id: it._id, name: it.name, how: found.how, pack: found.doc._pack, ...plan });
    else out.unchanged.push(it.name);
  }
  return out;
}

// ------------------------------------------------------------------ Foundry
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function loadCatalog() {
  const docs = [];
  for ( const p of FEATURE_PACKS ) {
    const pack = game.packs.get(`${MODULE_ID}.${p}`);
    if ( !pack ) continue;
    for ( const d of await pack.getDocuments() ) docs.push({ ...d.toObject(), _pack: p });
  }
  return buildCatalog(docs);
}

/**
 * Check or refresh every character in the world.
 * @param {{apply?: boolean}} options  apply false (default) only reports.
 * @returns {Promise<object[]>}  One entry per character: {actor, ...planActor result, errors}.
 */
/** A backup copy (any folder up the chain named "zz Backup ...") is never refreshed or reported (John, 2026-12-21). */
function inBackupFolder(actor) {
  for ( let f = actor.folder; f; f = f.folder ) if ( /^zz backup/i.test(f.name ?? "") ) return true;
  return false;
}

export async function refreshCharacterFeatures({ apply = false } = {}) {
  if ( !game.user.isGM ) throw new Error("Only a GM can refresh character features.");
  const catalog = await loadCatalog();
  const results = [];
  for ( const actor of game.actors.filter(a => (a.type === "character") && !inBackupFolder(a)) ) {
    const plan = planActor(actor.items.map(i => i.toObject()), catalog);
    const errors = [];
    if ( apply && plan.refresh.length ) {
      try {
        await actor.updateEmbeddedDocuments("Item", plan.refresh.map(r => r.update));
      } catch ( err ) { errors.push(`items: ${err.message}`); }
      for ( const r of plan.refresh ) {
        const item = actor.items.get(r.id);
        if ( !item ) continue;
        try {
          if ( r.effects.delete.length ) await item.deleteEmbeddedDocuments("ActiveEffect", r.effects.delete);
          if ( r.effects.update.length ) await item.updateEmbeddedDocuments("ActiveEffect", r.effects.update);
          if ( r.effects.create.length ) await item.createEmbeddedDocuments("ActiveEffect", r.effects.create, { keepId: true });
        } catch ( err ) { errors.push(`${r.name} effects: ${err.message}`); }
      }
    }
    results.push({ actor: actor.name, actorId: actor.id, ...plan, errors });
  }
  console.log(`${MODULE_ID} | Refresh character features (${apply ? "refresh" : "check"})`, results);
  return results;
}

function reportHTML(results, applied) {
  if ( !results.length ) return "<p>No character actors in this world.</p>";
  const total = results.reduce((n, r) => n + r.refresh.length, 0);
  const rows = results.map(r => {
    const list = (title, items, fmt) => items.length ? `<li><strong>${title} (${items.length}):</strong> ${items.map(fmt).join("; ")}</li>` : "";
    return `<li><strong>${esc(r.actor)}</strong>: ${r.refresh.length} ${applied ? "replaced" : "to replace"}, ${r.unchanged.length} already current
      <ul>
        ${list(applied ? "Replaced" : "Would replace", r.refresh, x => `${esc(x.name)} <em>(${esc(x.changes.join(", "))}${x.how === "name" ? "; matched by name" : ""})</em>`)}
        ${list("Not in the pack any more, left alone", r.missing, x => esc(x.name))}
        ${list("More than one pack item fits, left alone", r.ambiguous, x => `${esc(x.name)} <em>(${esc(x.reason)})</em>`)}
        ${list("Not from this module, left alone", r.skipped, x => esc(x.name))}
        ${list("Errors", r.errors, x => esc(x))}
      </ul></li>`;
  }).join("");
  return `<p>${applied ? "Replaced" : "Would replace"} ${total} item${total === 1 ? "" : "s"} on ${results.length} character${results.length === 1 ? "" : "s"}.</p><ul class="no-refresh-report">${rows}</ul>`;
}

if ( globalThis.Hooks ) Hooks.once("init", () => {
  const { ApplicationV2 } = foundry.applications.api;

  class RefreshFeaturesApp extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: "no-refresh-features",
      tag: "div",
      window: { title: "Refresh character features", icon: "fa-solid fa-rotate", resizable: true },
      position: { width: 640, height: "auto" },
      actions: { check: RefreshFeaturesApp._onCheck, refresh: RefreshFeaturesApp._onRefresh }
    };

    report = "";
    busy = false;

    async _renderHTML() {
      return `<section style="padding: 0.5rem; max-height: 70vh; overflow-y: auto;">
        <p>Updates each character's features, species traits and feats that came from the Neon Odyssey compendium
        (Class Features, Character Origins, Feats) to the current version in the compendium. Spent uses, advancement
        choices and effect on/off states are kept. Items from anywhere else are not touched.</p>
        <p><strong>Check</strong> lists what would change. <strong>Refresh</strong> makes the changes.</p>
        <div style="display: flex; gap: 0.5rem; margin: 0.5rem 0;">
          <button type="button" data-action="check" ${this.busy ? "disabled" : ""}><i class="fa-solid fa-magnifying-glass"></i> Check</button>
          <button type="button" data-action="refresh" ${this.busy ? "disabled" : ""}><i class="fa-solid fa-rotate"></i> Refresh</button>
        </div>
        ${this.busy ? "<p><em>Working…</em></p>" : this.report}
      </section>`;
    }

    _replaceHTML(result, content) { content.innerHTML = result; }

    async run(apply) {
      this.busy = true; this.render();
      try {
        this.report = reportHTML(await refreshCharacterFeatures({ apply }), apply);
        if ( apply ) ui.notifications.info("Neon Odyssey: character features refreshed. See the report.");
      } catch ( err ) {
        console.error(err);
        this.report = `<p>Error: ${esc(err.message)}</p>`;
      }
      this.busy = false; this.render();
    }

    static _onCheck() { return this.run(false); }

    static async _onRefresh() {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Refresh character features" },
        content: "<p>Replace the Neon Odyssey features on every character with the compendium versions? Spent uses and choices are kept.</p>"
      });
      if ( ok ) return this.run(true);
    }
  }

  game.settings.registerMenu(MODULE_ID, "refreshFeatures", {
    name: "Refresh character features",
    label: "Refresh character features from the Neon Odyssey compendium",
    hint: "Updates the features, species traits and feats on every character to the current compendium versions, keeping spent uses. Check first to see what would change.",
    icon: "fa-solid fa-rotate",
    type: RefreshFeaturesApp,
    restricted: true
  });

  const mod = game.modules.get(MODULE_ID);
  if ( mod ) mod.api = { ...(mod.api ?? {}), refreshCharacterFeatures };
});
