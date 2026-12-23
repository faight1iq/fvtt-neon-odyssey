# Neon Odyssey for Foundry VTT: instructions for Claude

A Foundry VTT v13 module for the dnd5e system (5.3+): Neon Odyssey rules content, the Ardent Velocity starship
engine, and the adventure Twelve Easy Parsecs (solo 5LGT-1, party 5LGT-2). See README.md.

## Where things are on John's PC
- The checkout `D:\Storage\My Files\Code\GitHub\fvtt-neon-odyssey` **is** the installed module: Foundry's
  `Data\modules\fvtt-neon-odyssey` is a symbolic link to it. A change here is live in Foundry the next time it loads.
- Foundry Data: `%LOCALAPPDATA%\FoundryVTT\Data`. John's dev world: `Data\worlds\neon-oddyssey` (spelled with two d's).
- Releases: publishing a GitHub release runs `.github/workflows/release.yml`, which stamps the version from the tag
  and builds `module.zip`. Tags follow `YYMMDD.HH.MM` (for example 261213.11.50). When John says to build and ship a
  release, do it end to end: build, commit, push, publish the release, and confirm the workflow passed. Don't edit
  the version in `module.json`; the workflow stamps it.

## Rules for every change
- Compendium packs (`packs/<name>/`) are compiled LevelDB. **Never edit `.ldb`/`.log` files by hand.**
  - The JSON under `packs/_source/<pack>/` is the source of record: one file per document, compendium folders as
    directories (`_Folder.json` in each), Adventure contents in their own files under the adventure's directory.
    Names are the first 16 characters of the document name plus `_<id>`, which keeps paths under the Windows limit;
    a new file follows the same pattern (the build reads every `.json` under the pack's folder, whatever its name).
    The LevelDB packs are build output, still committed (the checkout is the installed module and the release zips
    it; the release leaves `packs/_source` out).
  - Setup once per checkout: `npm install` (repository root; installs `@foundryvtt/foundryvtt-cli`).
  - A content story edits `packs/_source/<pack>/`, runs `npm run build:packs` (all packs; `node
    tools/pack-source.mjs build <pack> ...` for some), and commits the source and the rebuilt `packs/<pack>/` files
    together. A new document gets a new 16-character `_id` and a matching `_key` (`!items!<id>`, `!actors!<id>`, ...).
  - `npm run unpack:packs` rewrites `packs/_source` from the LevelDB packs. Use it only when the packs were changed in
    Foundry (for example John edited a compendium); then commit the new source.
  - Foundry must be closed to build packs (it locks them). The runner only starts while Foundry is closed; a session
    that finds Foundry open anyway blocks with **Blocked on:** foundry.
  - `packs/*/LOCK`, `LOG` and `LOG.old` are ignored by git; LevelDB rewrites them on every open.
- **The world folder is read-only.** Read world data (for example ship actors in `neon-oddyssey`) by unpacking it to
  a temporary folder outside the checkout; never write to the world. Content John wants in the module goes into the
  module's packs.
- Document IDs in packs stay stable: never regenerate an `_id` that already exists, since worlds and adventures
  point at them.
- Image and other asset paths in module content point inside the module (`modules/fvtt-neon-odyssey/...`), never into
  a world.
- Check before committing: every changed `.json` parses; every changed `.mjs`/`.js` passes `node --check`; the packs
  build without errors.
- Plain, literal language in code comments, commit messages and issue comments. No slang.
- Commit messages name the story (`#7 ...`) and end with the Co-Authored-By trailer for the model that wrote them.

## Adventure content (John, 2026-12-20)
Rules for building or converting any adventure, solo or party:
- **Travel in a star system makes physical sense.** Ships are bound by light speed until they reach a jump point
  (interstellar jumps only from a planet's L1 or L2 Lagrange point, about 1.5 million km out; micro-jumps from a
  planet-moon L1 or L2). A ship running from a planet to its jump point is a chase of hours (about 7 h at 1 g, 4 h at
  3 g), crossing between planets takes days, and messages between planets lag by minutes. Fix converted adventures
  whose travel times don't fit.
- **Every encounter has something for everyone to do.** Every player character, and in a ship fight every station,
  gets a meaningful thing to do in each encounter. Check each encounter against the party before it ships.

## Generators (`tools/`)
Dependencies live in the root `package.json` only (`npm install` at the repository root). The packs' source of record is
`packs/_source`; a generator that rewrites whole documents would overwrite later edits, so none runs as part of an
ordinary story.

| Tool | Builds | State | How to run |
|---|---|---|---|
| `pack-source.mjs` | LevelDB packs from `packs/_source`, and the reverse | live | `npm run build:packs` / `npm run unpack:packs` |
| `check-ids.mjs` | nothing; fails when an ID in `packs/_source` is not 16 letters or digits | live; `build:packs` runs it first | `node tools/check-ids.mjs [pack ...]` |
| `extract-equipment.py` | `dev/source-inventory/equipment.json` from the Outrunner's Handbook PDF | live (needs pdfplumber and the PDF) | `python tools/extract-equipment.py <pdf>` |
| `extract-features.py` | `dev/source-inventory/features.json` from the two book PDFs | live (same needs) | `python tools/extract-features.py <handbook.pdf> <overdrive.pdf>` |
| `equipment-coverage.mjs`, `features-audit.mjs` | read-only reports in `dev/source-inventory/` (read the LevelDB packs, Foundry closed) | live | `node tools/equipment-coverage.mjs`, `node tools/features-audit.mjs` |
| `equipment-mechanics.mjs`, `equipment-text.mjs`, `*-review.json` | helpers and review lists used by the two build tools | live (not run alone) | none |
| `build-equipment.mjs` | equipment items and rules journals into the packs (LevelDB) | live, **overwrites**; refuses without `--overwrite-packs`; run only as its own story | `npm run unpack:packs` first, then `node tools/build-equipment.mjs --overwrite-packs`, then unpack again and commit |
| `build-features.mjs` | class features, subclass features, species traits, origin feats | live, **overwrites**; same guard | same, with `build-features.mjs` |
| `prof-actions-to-pack.mjs` | the Proficiency Actions (activities, cost flags, description table) on the Crew Role items in `packs/_source/class-features`, from `scripts/proficiency-actions.mjs` | live; replaces only its own activities (ids `NOpa...`) and table | `node tools/prof-actions-to-pack.mjs`, then `node tools/pack-source.mjs build class-features` |
| `station-journal.mjs` | the "Bridge Stations" journal in `packs/_source/rules` (one page per bridge station) from the Crew Role items | live; rewrites only that journal | `node tools/station-journal.mjs`, then `node tools/pack-source.mjs build rules`; run again after the Crew Role items change |
| `build-starship-components.mjs`, `build_starship_components_v2.py`, `import-starship-components-v2.js` | starship components (v1, v2 JSON, console import) | retired | edit `packs/_source/starship-components` |
| `build-mishaps.py` | mishap data JSON | retired (input path was on another machine) | edit `packs/_source/actors` |
| `build-second-resource-rush.js`, `apply-loadouts.js`, `apply-trim.js` | ship actors, loadouts (Foundry console scripts) | retired | edit `packs/_source/actors` (story #2) |
| `fleet-sim.js`, `fighter-duel.js`, `radar-duel.js`, `hud-dump.json`, `*.json` data | combat simulators (console) and data dumps | not generators; unchanged | Foundry console |
| `av-sim.mjs`, `av-sim-brine.mjs`, `av-sim-death.mjs` | Node models of the Ardent Velocity rules (thousands of duels in seconds); `av-sim-death` runs the Eleventh Hour against the M-30 Scout Destroyer until one ship's Strain is over its HP | not generators; ship stats are written into each script | `node tools/av-sim-death.mjs 2000` |

## Unattended runner
`tools/runner/no-runner.ps1` runs from Windows Task Scheduler every 5 minutes (register once with
`tools\runner\register-task.ps1`). It picks one story, starts a fresh `claude -p` session for it, and moves on when
that session ends. The session's prompt says: work story #n from start to finish following this section.

### Working one story
1. Read the issue and its comments. Comment `**Runner:** started on <model>.` on it.
2. From an up-to-date `main` (`git pull --ff-only`), create `feature/<n>-<short-slug>`.
3. Do the work the story asks for, and nothing beyond it. If you find other problems, file them as new issues
   (labels `story` and a priority) instead of fixing them here.
4. Run the checks in "Rules for every change".
5. Commit on the branch, merge it into `main` with `--ff-only` (rebase first if needed), push `main`, and delete the
   branch locally and on GitHub.
6. Close the issue with a closing comment: what changed (files and pack documents), how it was checked, what John
   should look at in Foundry, and one line naming the model this session ran on.
7. Add one line to `docs/handoff.md` (date, story number, what changed, anything left for John), in the same commit
   as the work or a follow-up commit before closing.
8. Final line of your output, exactly: `RUNNER_CLOSED`.

### When the story can't be finished
- **It needs a decision or something only John can supply:** comment what is needed, as specific questions, starting
  `**Runner:**`; add the `needs-human` label; leave the tree clean on `main` (push any partial work to its feature
  branch and name the branch in the comment). Final line: `RUNNER_BLOCKED`.
- **It waits on other issues:** add a **Blocked by:** #a, #b line to the body and the `blocked` label. The runner
  clears it when those close. Final line: `RUNNER_BLOCKED`.
- **It is too large for one session:** split it. Create split-off issues (labels `story`, the same priority) whose
  bodies start with **Split from:** #n and carry the full spec for their part; comment the split on #n; work the
  first part in this session. Close #n when every part is filed and the first part is done.

### Story order, waiting and blocking
- The runner works open issues labeled `story` that have none of `blocked`, `needs-human`, `spike` or `deferred`.
- Order: P0 to P3 (no priority last), `next` first within a priority, then the lowest number.
- A story that must wait for others carries **After:** #a, #b on its own line (numbers only). Never write order in
  prose ("runs after #5"); the runner converts it, but write the After line yourself.
- `blocked` means waiting: **Blocked by:** #n (issues) or **Blocked on:** foundry|dirty|branch|project (the PC).
  `needs-human` means John must answer; the runner never clears it.
- Pause: open any issue labeled `pause-runner` (closing it resumes), or run `tools\runner\pause.ps1 "reason"`
  (`resume.ps1` resumes). The story in progress is finished first.

### Models
Sonnet by default. A story labeled `opus` runs on Opus. A Sonnet session that fails, ends without its result line, or
leaves the story `needs-human` is rerun once on Opus.

### Runner watchdog
A session with no activity (comments, commits, file writes) for 30 minutes, or running 180 minutes, is stopped. Its
branch is WIP-committed and pushed, a **Resume:** line naming the branch is added to the story, and the story is
rerun on Opus. A resumed session checks out that branch and carries on from it.
