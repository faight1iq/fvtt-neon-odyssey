# Handoff

One line per story, newest last: date, story, what changed, anything left for John.

- 2026-12-07 Runner set up (tools/runner, CLAUDE.md). First story: #11 pack source. Queued after it: #2 ships, #7 weapon modules, #8 subclass audit. Held: #4 (needs-human, John to discuss).
- 2026-12-07 #11 Pack source: all 13 packs unpacked to `packs/_source` (JSON), `npm run build:packs` / `npm run unpack:packs` (tools/pack-source.mjs), packs rebuilt from source, LOCK/LOG files no longer tracked, release zip leaves out `packs/_source`. For John: run `npm install` once in the checkout; open the dev world and check the compendiums load (Equipment, Actors, Adventures). Filed #12 (307 item effect IDs with no effect record).
- 2026-12-07 #13 Equipment and features build tools committed (tools/); tools/package.json folded into the root package.json; retired the console and spreadsheet generators with header notes; build-equipment and build-features refuse to run without --overwrite-packs; Generators table in CLAUDE.md. For John: build-mishaps.py default input is a /tmp path from another machine; the source PDFs and dev/source-inventory/ are not in git.
