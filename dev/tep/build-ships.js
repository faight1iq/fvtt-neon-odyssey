// 5LGT-1 Twelve Easy Parsecs: ships built with the Paradox starship designer (Design Studio v2 components).
// Run (GM console): const {builds, build} = (0,eval)(await fetch('modules/fvtt-neon-odyssey/dev/tep/build-ships.js?'+Date.now()).then(r=>r.text())); await build(builds);
(() => {
const MOD = "fvtt-neon-odyssey", CODE = "5LGT-1", FOLDER = "5LGT-1: Twelve Easy Parsecs";
const T = "modules/fvtt-neon-odyssey/assets/tokens/";
const builds = [
 { name: "Eleventh Hour", slug: "eleventh-hour", keel: 140, beam: 60, draft: 28, img: T + "tep/eleventh-hour.webp", crew: null, list: [
  ["Starship"], ["Atomic Pulse", 2, "command"], ["Titanium"], ["Plating, Light"], ["Navigation Computer"], ["Radar", 1, "navigation"], ["Radio"],
  ["Fusion", 1, "power"], ["Command & Control (Standard)", 1, null, null, "command"], ["Crew Cabin", 3], ["Captain's Quarters"],
  ["Galley / Mess Hall", 1, "none"], ["Medical Bay", 1, "none"], ["Sanitation / Head (Tiny)"], ["Airlock"],
  ["Laser Bolter (Small)", 1, "command", "bow"], ["Laser Bolter (Tiny)", 1, "port", "port"], ["Laser Bolter (Tiny)", 1, "starboard", "starboard"],
  ["Cargo Hold (Small)", 2] ] },
 { name: "Saltlick", slug: "saltlick", keel: 66, beam: 25, draft: 16, img: T + "tep/saltlick.webp", crew: "Regular", list: [
  ["Starship"], ["Atomic Pulse", 3, "command"], ["Titanium"], ["Plating, Light"], ["Navigation Computer"], ["Radar", 1, "command"], ["Radio"],
  ["Fusion", 1, "power"], ["Command & Control (Tiny)", 1, null, null, "command"], ["Crew Cabin", 2], ["Galley / Mess Hall", 1, "none"],
  ["Sanitation / Head (Tiny)"], ["Airlock"], ["Laser Bolter (Tiny)", 1, "command", "bow"], ["Cargo Hold (Small)"], ["Speedy"] ] },
 { name: "Undertow", slug: "undertow", keel: 66, beam: 25, draft: 16, img: T + "tep/undertow.webp", crew: "Regular", list: [
  ["Starship"], ["Atomic Pulse", 3, "command"], ["Titanium"], ["Plating, Standard"], ["Navigation Computer"], ["Radar", 1, "command"], ["Radio"],
  ["Fusion", 1, "power"], ["Command & Control (Tiny)", 1, null, null, "command"], ["Crew Cabin", 2], ["Galley / Mess Hall", 1, "none"],
  ["Sanitation / Head (Tiny)"], ["Airlock"], ["Laser Bolter (Tiny)", 1, "command", "bow"], ["Cargo Hold (Small)"], ["Maneuverable"] ] }
];
const build = async (BUILDS, only) => {
  const D = await import("/modules/fvtt-neon-odyssey/scripts/starship-designer.mjs");
  const pack = game.packs.get(`${MOD}.starship-components`);
  const idx = await pack.getIndex({ fields: [`flags.${MOD}.component.v`] });
  const get = async n => { const e = idx.find(i => i.name === n && i.flags?.[MOD]?.component?.v === 2); if (!e) throw new Error("missing " + n); return pack.getDocument(e._id); };
  const parent = game.folders.find(f => f.type === "Actor" && f.name === "Starships");
  let folder = game.folders.find(f => f.type === "Actor" && f.name === FOLDER && f.folder?.id === parent?.id);
  folder ??= await Folder.create({ name: FOLDER, type: "Actor", folder: parent?.id ?? null });
  const crewIdx = (await pack.getIndex()).filter(i => /^Crew: /.test(i.name));
  const report = [];
  for (const b of BUILDS) {
    if (only && !only.includes(b.name)) continue;
    const old = game.actors.find(a => a.getFlag(MOD, "adventure") === CODE && a.getFlag(MOD, "slug") === b.slug);
    const keepId = old?.id;
    if (old) await old.delete();
    const img = (await fetch(b.img, { method: "HEAD" })).ok ? b.img : "icons/svg/target.svg";
    const actor = await Actor.create({ ...(keepId ? { _id: keepId } : {}), name: b.name, type: "vehicle", folder: folder.id, img,
      prototypeToken: { texture: { src: img }, ring: { enabled: false }, actorLink: b.slug === "eleventh-hour", disposition: b.slug === "eleventh-hour" ? 1 : -1 },
      system: { traits: { keel: { value: b.keel, units: "ft" }, beam: { value: b.beam, units: "ft" } } },
      flags: { [MOD]: { draft: b.draft, baseName: b.name, level: 1, adventure: CODE, slug: b.slug, role: "ship" } } }, { keepId: !!keepId });
    const data = [];
    for (const [k, [n, qty = 1, station, facing, location]] of b.list.entries()) {
      const src = await get(n); const o = src.toObject(); delete o._id; o.system.quantity = qty;
      const f = { sourceId: src.uuid, buildKey: k };
      if (facing) f.facing = facing;
      if (location) f.location = location;
      if (station === "none") f.station = { location: "none", itemId: null };
      o.flags = foundry.utils.mergeObject(o.flags ?? {}, { [MOD]: f });
      data.push(o);
    }
    await actor.createEmbeddedDocuments("Item", data);
    for (const [k, [n, qty, station]] of b.list.entries()) {
      if (!station || station === "none") continue;
      const item = actor.items.find(i => i.flags[MOD]?.buildKey === k);
      await D.setStation(actor, item, station);
    }
    if (b.crew) { const e = crewIdx.find(i => i.name === `Crew: ${b.crew}`); if (e) { const c = (await pack.getDocument(e._id)).toObject(); delete c._id; await actor.createEmbeddedDocuments("Item", [c]); } }
    let s = await D.recalculate(actor);
    // fill leftover compartments with Laundry & Stores
    const left = (s?.compartments?.budget ?? 0) - (s?.compartments?.used ?? 0);
    if (left > 0) { const src = await get("Laundry & Stores"); const o = src.toObject(); delete o._id; o.system.quantity = left; o.flags = foundry.utils.mergeObject(o.flags ?? {}, { [MOD]: { sourceId: src.uuid } }); await actor.createEmbeddedDocuments("Item", [o]); s = await D.recalculate(actor); }
    report.push(`${b.name}: ${s?.sizeName} AC ${actor.system.attributes.ac.value} HP ${actor.system.attributes.hp.max} MT ${s?.mt} Spd ${s?.speed} crew ${s?.crew} comp ${s?.compartments?.used}/${s?.compartments?.budget} pwr ${s?.power?.produced}/${s?.power?.needed} | ${(s?.checks ?? []).filter(c => !c.ok).map(c => c.label ?? c.text).join("; ")}`);
  }
  return report.join("\n");
};
return { builds, build };
})()
