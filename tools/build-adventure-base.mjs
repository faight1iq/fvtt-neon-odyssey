// Neon Odyssey: builds the "Neon Odyssey: Base" Adventure and refreshes the module's Actors pack from
// John's local world (neon-oddyssey), so every world can install the shared content exactly as it is
// on the local machine (John, 2026-12-13).
//
// Run in the local Foundry console as a GM, with the module's packs unlocked or lockable:
//   (await import("/modules/fvtt-neon-odyssey/tools/build-adventure-base.mjs")).run({ dryRun: true })
//   (await import("/modules/fvtt-neon-odyssey/tools/build-adventure-base.mjs")).run()
//
// What it takes from the world:
//   - Actors in the folders ACTOR_FOLDERS (subfolders not included);
//   - Scenes in the top level of the folder "Starship HUDs" (its zzArchive subfolder is left out);
//   - Macros whose names start with "Crew Role:".
// Player characters from any other folder are never packed, and tokens of actors that are not packed are
// dropped from the scenes. Mishaps are not taken from the world: the module's Actors pack is their source.
//
// What it writes:
//   1. The Actors pack: each packed actor replaces the pack document with the same id (ids are kept), or is
//      added. Actors already in the pack stay in their pack folder; new ones go to the folder in PACK_FOLDER.
//   2. The Adventure "Neon Odyssey: Base" in the adventures pack, with the fixed id ADVENTURE_ID, holding the
//      same actors plus the scenes, macros and folders. Importing it updates documents with the same ids.
// After a real run: close Foundry, run `npm run unpack:packs`, and commit packs/_source with the packs.

const MOD = "fvtt-neon-odyssey";
const ACTOR_PACK = `${MOD}.actors`;
const ADV_PACK = `${MOD}.adventures`;
const NAME = "Neon Odyssey: Base";
const ADVENTURE_ID = "NOBaseAdventure1";
const THUMBS = `modules/${MOD}/assets/scenes/thumbs`;

const ACTOR_FOLDERS = ["HUD", "1: Second Resource Rush", "4: Colonial Republic", "Player Ships", "M-34 Destiny Crew", "S.S. Swiffer Crew"];
const SCENE_FOLDER = "Starship HUDs";
const MACRO_PREFIX = "Crew Role:";

/** Pack folder (by name) for a world folder, used only for actors not yet in the pack. Crew folders are
 *  created under "Player Ships" with the world folder's id. */
const PACK_FOLDER = {
  "HUD": "Ship HUD Templates",
  "1: Second Resource Rush": "1: Second Resource Rush",
  "4: Colonial Republic": "4: Colonial Republic",
  "Player Ships": "Player Ships",
  "M-34 Destiny Crew": "M-34 Destiny Crew",
  "S.S. Swiffer Crew": "S.S. Swiffer Crew"
};
/** Torpedoes sit with the other torpedo templates (torpedoes.mjs imports them by name). */
const packFolderNameFor = a => /Torpedo$/.test(a.name) ? "Ship HUD Templates" : PACK_FOLDER[a.folder.name];

/** Paths that work in every world: inside the module, Foundry's own icons, the system, or a web address. */
const portable = src => !src || /^(modules\/fvtt-neon-odyssey\/|icons\/|systems\/|ui\/|https?:|data:)/.test(src);

function collectPaths(obj, out = new Set(), key = "") {
  if ( typeof obj === "string" ) {
    if ( /\.(webp|png|jpe?g|svg|gif|webm|mp4|ogg|mp3|wav|m4a)(\?.*)?$/i.test(obj) && !portable(obj) ) out.add(obj);
  }
  else if ( Array.isArray(obj) ) obj.forEach(v => collectPaths(v, out, key));
  else if ( obj && typeof obj === "object" ) for ( const [k, v] of Object.entries(obj) ) collectPaths(v, out, k);
  return out;
}

function gather() {
  const folders = [];
  const actors = [];
  for ( const name of ACTOR_FOLDERS ) {
    const f = game.folders.find(x => x.type === "Actor" && x.name === name);
    if ( !f ) throw new Error(`No Actor folder named "${name}" in this world.`);
    folders.push(f);
    actors.push(...game.actors.filter(a => a.folder === f));
  }
  const sf = game.folders.find(x => x.type === "Scene" && x.name === SCENE_FOLDER && !x.folder);
  if ( !sf ) throw new Error(`No top-level Scene folder named "${SCENE_FOLDER}".`);
  folders.push(sf);
  const scenes = game.scenes.filter(s => s.folder === sf);
  const macros = game.macros.filter(m => m.name.startsWith(MACRO_PREFIX));
  // Parent folders of the actor folders (for example "Starships"), so the import rebuilds the same tree.
  for ( const f of [...folders] ) {
    let p = f.folder;
    while ( p ) { if ( !folders.includes(p) ) folders.push(p); p = p.folder; }
  }
  return { folders, actors, scenes, macros };
}

export async function run({ dryRun = false } = {}) {
  if ( !game.user.isGM ) throw new Error("Run this as a GM.");
  const { folders, actors, scenes, macros } = gather();
  const actorIds = new Set(actors.map(a => a.id));
  const blockedPCs = actors.filter(a => a.type === "character" && a.hasPlayerOwner);
  if ( blockedPCs.length ) throw new Error(`Player-owned characters in the packed folders: ${blockedPCs.map(a => a.name).join(", ")}.`);

  const dropped = [];
  const sceneData = [];
  for ( const s of scenes ) {
    const o = s.toObject();
    o.tokens = o.tokens.filter(t => {
      const keep = !t.actorId || actorIds.has(t.actorId);
      if ( !keep ) dropped.push(`${s.name}: ${t.name}`);
      return keep;
    });
    if ( !dryRun ) {
      try {
        const th = await s.createThumbnail({ width: 300, height: 200, format: "image/webp", quality: 0.8 });
        const blob = await (await fetch(th.thumb)).blob();
        const file = new File([blob], `${s.id}-thumb.webp`, { type: "image/webp" });
        const up = await foundry.applications.apps.FilePicker.implementation.upload("data", THUMBS, file, {}, { notify: false });
        if ( up?.path ) o.thumb = up.path;
      } catch ( err ) { console.warn(err); o.thumb = null; }
    }
    sceneData.push(o);
  }
  // A ship's crew record ({ actorId: [roles] }) keeps only packed actors, so this world's player characters
  // are not seated on stations in another world.
  const actorData = actors.map(a => {
    const o = a.toObject();
    const crew = o.flags?.[MOD]?.crew;
    if ( crew ) o.flags[MOD].crew = Object.fromEntries(Object.entries(crew).filter(([id]) => actorIds.has(id)));
    return o;
  });
  const macroData = macros.map(m => m.toObject());
  const folderData = folders.map(f => f.toObject());

  const nonPortable = [...collectPaths({ actorData, sceneData, macroData })].sort();
  const pack = game.packs.get(ACTOR_PACK);
  const index = await pack.getIndex();
  const report = {
    actors: actors.length, updated: actors.filter(a => index.has(a.id)).map(a => a.name),
    added: actors.filter(a => !index.has(a.id)).map(a => a.name),
    scenes: scenes.map(s => s.name), macros: macros.map(m => m.name), folders: folders.map(f => `${f.type}:${f.name}`),
    droppedTokens: dropped, nonPortablePaths: nonPortable
  };
  if ( dryRun ) return report;

  // 1. Actors pack.
  const actorLock = pack.locked;
  if ( actorLock ) await pack.configure({ locked: false });
  try {
    const packFolderId = async (name, worldFolder) => {
      let f = pack.folders.find(x => x.name === name);
      if ( f ) return f.id;
      const parent = pack.folders.find(x => x.name === "Player Ships");
      [f] = await Folder.createDocuments([{ _id: worldFolder.id, name, type: "Actor", folder: parent?.id ?? null,
        color: worldFolder.color ?? null, sorting: worldFolder.sorting ?? "a" }], { pack: ACTOR_PACK, keepId: true });
      return f.id;
    };
    const create = [];
    for ( const a of actors ) {
      const d = foundry.utils.deepClone(actorData.find(x => x._id === a.id));
      d.folder = index.get(a.id)?.folder ?? await packFolderId(packFolderNameFor(a), a.folder);
      delete d.ownership;
      create.push(d);
    }
    // Replace whole documents, so items removed in the world are removed from the pack too.
    const replace = create.filter(d => index.has(d._id)).map(d => d._id);
    if ( replace.length ) await Actor.deleteDocuments(replace, { pack: ACTOR_PACK });
    await Actor.createDocuments(create, { pack: ACTOR_PACK, keepId: true });
  } finally {
    if ( actorLock ) await pack.configure({ locked: true });
  }

  // 2. The Base Adventure.
  const adv = game.packs.get(ADV_PACK);
  const advLock = adv.locked;
  if ( advLock ) await adv.configure({ locked: false });
  try {
    const data = {
      _id: ADVENTURE_ID,
      name: NAME,
      img: `modules/${MOD}/assets/ui/5LGT-1-landing-bg-starbolt.webp`,
      caption: "The shared Neon Odyssey content: ship HUD templates, torpedoes, starships, crews and bridges",
      description: "<p>Installs the content the Neon Odyssey adventures and ship tools share, as it stands on the "
        + "designer's machine: the bridge HUD templates (Station and HUD actors), the torpedoes, the Second Resource "
        + "Rush starships, the player ships M-34 Destiny and S.S. Swiffer with their crews and bridge scenes, and "
        + "the Crew Role macros.</p><p>Import it before an adventure, and again after each module update: "
        + "documents with the same ids are updated in place.</p>",
      actors: actorData.map(d => { delete d.ownership; return d; }),
      scenes: sceneData,
      macros: macroData,
      folders: folderData,
      sort: 0
    };
    if ( adv.index.has(ADVENTURE_ID) ) await Adventure.deleteDocuments([ADVENTURE_ID], { pack: ADV_PACK });
    const created = await Adventure.create(data, { pack: ADV_PACK, keepId: true });
    report.uuid = created.uuid;
  } finally {
    if ( advLock ) await adv.configure({ locked: true });
  }
  return report;
}
