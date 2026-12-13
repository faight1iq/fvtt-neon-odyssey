// Packs "5LGT-2 Twelve Easy Parsecs (Party)" into fvtt-neon-odyssey.adventures as one Adventure document.
// Run in the local Foundry console as a GM:
//   (await import("/modules/fvtt-neon-odyssey/tools/build-adventure-party.mjs")).run({ dryRun: true })   then .run()
// After a real run: close Foundry, run `node tools/pack-source.mjs unpack adventures`, and commit the source with the pack.
// Source: the world folders named ROOT (made by cloning the solo adventure on 2026-12-05).
// It replaces only the pack entry with the same name; the solo "Twelve Easy Parsecs" entry is left alone.
const MOD = "fvtt-neon-odyssey";
const PACK = `${MOD}.adventures`;
const ROOT = "5LGT-2: Twelve Easy Parsecs (Party)";
const NAME = "5LGT-2 Twelve Easy Parsecs (Party)";
const THUMBS = `modules/${MOD}/assets/scenes/thumbs`;
const OLD_NAMES = ["Twelve Easy Parsecs (4–7 Players, Level 5)"];

function folderTree(rootName) {
  const roots = game.folders.filter(f => f.name === rootName && !f.folder);
  const all = new Set();
  const walk = f => { all.add(f); for ( const c of game.folders.filter(x => x.folder === f) ) walk(c); };
  roots.forEach(walk);
  return [...all];
}
const inFolders = (doc, folders) => !!doc.folder && folders.includes(doc.folder);
// Player characters never go into the pack: any character outside the adventure's own folders is left out
// (for example the folder "Sqyre Playtest PCs"; John, 2026-12-13). Hired crew live in the adventure folders.
const isPC = (a, folders) => !a || (a.type === "character" && !inFolders(a, folders ?? []));

export async function run({ dryRun = false } = {}) {
  const folders = folderTree(ROOT);
  if ( !folders.length ) throw new Error(`No world folders named "${ROOT}".`);
  const scenes = game.scenes.filter(s => inFolders(s, folders));
  let actors = game.actors.filter(a => inFolders(a, folders));
  // Shared actors used by tokens (HUD and Station actors), never player characters.
  const extra = new Set();
  for ( const s of scenes ) for ( const t of s.tokens ) {
    const a = game.actors.get(t.actorId);
    if ( a && !isPC(a, folders) && !actors.includes(a) ) extra.add(a);
  }
  actors = [...actors, ...extra];
  const journal = game.journal.filter(j => inFolders(j, folders));
  const items = game.items.filter(i => inFolders(i, folders));
  const actorIds = new Set(actors.map(a => a.id));
  const dropped = [];
  const sceneData = [];
  for ( const s of scenes ) {
    const o = s.toObject();
    o.tokens = o.tokens.filter(t => {
      const keep = !t.actorId || actorIds.has(t.actorId);
      if ( !keep ) dropped.push(`${s.name}: ${t.name}`);
      return keep;
    });
    // Module-hosted thumbnail: Foundry writes regenerated thumbs into the world folder, which breaks in other worlds.
    if ( !dryRun ) {
      try {
        const th = await s.createThumbnail({ width: 300, height: 200, format: "image/webp", quality: 0.8 });
        const blob = await (await fetch(th.thumb)).blob();
        const file = new File([blob], `${s.id}-thumb.webp`, { type: "image/webp" });
        const up = await foundry.applications.apps.FilePicker.implementation.upload("data", THUMBS, file, {}, { notify: false });
        if ( up?.path ) o.thumb = up.path;
      } catch(err) { console.warn(err); o.thumb = null; }
    }
    sceneData.push(o);
  }
  const data = {
    name: NAME,
    img: `modules/${MOD}/assets/ui/5LGT-1-landing-bg-starbolt.webp`,
    caption: "A Neon Odyssey adventure for 4 to 7 characters of 5th level (test release)",
    description: `<p>The Elksrenus Group needs a crew to test-fly the Eleventh Hour, a Starbolt-class courier with a brand-new Skip Drive, across twelve jumps. Of course, things are never quite that easy.</p><p>This version is built for a party of 4 to 7 characters of 5th level. Encounters are written for 4 characters, with additions for each character beyond 4. K&amp;R crew (Quill, Sparks and Gorsa) can be hired to fill any station no player takes.</p><p>Adapted from <em>Twelve Easy Parsecs</em> by Matthew E Kline, © 2015 Creation's Edge Games, under the Open Game License v1.0a. See the Credits and License journal.</p><p>Start on the scene <strong>Twelve Easy Parsecs — Start</strong>. Players drop their character tokens on the cards to dock.</p>`,
    scenes: sceneData,
    // A ship's crew record ({ actorId: [roles] }) keeps only packed actors, so player characters of this world
    // are not seated on stations in another world.
    actors: actors.map(a => {
      const o = a.toObject();
      const crew = o.flags?.[MOD]?.crew;
      if ( crew ) o.flags[MOD].crew = Object.fromEntries(Object.entries(crew).filter(([id]) => actorIds.has(id)));
      return o;
    }),
    journal: journal.map(j => j.toObject()),
    items: items.map(i => i.toObject()),
    folders: folders.map(f => f.toObject()),
    sort: 1
  };
  const worldRefs = [...new Set((JSON.stringify(data).match(/worlds\/[^"'\s)]+/g) ?? []))];
  const report = { scenes: scenes.length, actors: actors.length, journal: journal.length, items: items.length,
    folders: folders.length, droppedTokens: dropped, worldRefs,
    extraActors: [...extra].map(a => `${a.name} (${a.folder?.name ?? "no folder"})`) };
  if ( dryRun ) return report;
  const pack = game.packs.get(PACK);
  const wasLocked = pack.locked;
  if ( wasLocked ) await pack.configure({ locked: false });
  try {
    const old = (await pack.getDocuments()).filter(d => d.name === NAME || OLD_NAMES.includes(d.name));
    if ( old.length ) await Adventure.deleteDocuments(old.map(d => d.id), { pack: PACK });
    const adv = await Adventure.create(data, { pack: PACK });
    report.uuid = adv.uuid;
  } finally {
    if ( wasLocked ) await pack.configure({ locked: true });
  }
  return report;
}
