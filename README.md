# Neon Odyssey for Foundry VTT (by Faight)

A Foundry VTT (v13) module for the dnd5e system (5.3+): Neon Odyssey classes, species, equipment and rules, the Ardent Velocity starship engine (ship sheets, crew stations, bridge and sector-map HUDs, Tempo, Strain and Mishaps), and the adventure **Twelve Easy Parsecs** in two versions: solo (5LGT-1) and party (5LGT-2).

> **Test release.** This build is for playtesting with test players. Expect rough edges and report them to the GM.

## Install

1. In Foundry's Setup screen, open **Add-on Modules → Install Module**.
2. Paste this manifest URL and install:
   `https://github.com/faight1iq/fvtt-neon-odyssey/releases/latest/download/module.json`
3. Install the required modules Foundry lists: libWrapper, Tagger, Monk's Active Tiles, Token Magic FX, Tile Scroll, Token Attacher, Stairways, Torch, and the rest named in the module's dependencies.
4. Enable the module in your dnd5e world.

## Light sources (Torch)

The Torch module is required. A token whose actor carries a **Glowglobe** (30 ft bright, 30 ft more dim) or a **Flashlight** (its Ambient mode, the same radii) lights up from the torch button on the Token HUD. Right-click the button to choose between them when the actor carries both. The module puts its light-source file, `modules/fvtt-neon-odyssey/data/torch-light-sources.json`, into Torch's **Additional Light Sources** setting when that setting is empty; if your world already names another file there, the GM gets a one-time notice and can copy the entries across.

## Run Twelve Easy Parsecs

The **Adventures** compendium (in the Neon Odyssey compendium folder) holds two versions. Import the one you need:

| Adventure | For | Journal folder |
|---|---|---|
| **Twelve Easy Parsecs** | one level 2 hero with three companions (solo) | 5LGT-1: Twelve Easy Parsecs |
| **5LGT-2 Twelve Easy Parsecs (Party)** | 4 to 7 characters of 5th level | 5LGT-2: Twelve Easy Parsecs (Party) |

1. Import the adventure.
2. Activate its scene **Twelve Easy Parsecs — Start**. Players drop their character tokens on the cards to dock: six cards in the solo version, seven in the party version.
3. GM notes are in the adventure's journal folder. Start with *Twelve Easy Parsecs — Overview* and *Running the Twelve Jumps*.

In the party version, encounters are written for 4 characters, with additions for each character beyond 4. The K&R crew Quill, Sparks and Gorsa can be hired to fill any station no player takes.

## Asteroids on sector maps

Sector maps can hold drifting asteroids. The party version's **Cinder Drift** sector map comes with 51 asteroids (36 Small, 6 Medium, 7 Large, 2 Whoa!) and the **Asteroid Belt** token.

1. Put the **Eleventh Hour** and the **Asteroid Belt** token in the combat. Individual asteroids never join the turn order.
2. On the Asteroid Belt's turn every asteroid moves one hex at a time along its facing, fastest first (Small 5, Medium 3, Large 2, Whoa! 1 hexes per round), and then the turn passes on.
3. Asteroids that meet bounce off each other like billiard balls. A rock that hits a ship deals its Strain (the pilot may react, DC 14, to halve it). A ship that flies into a rock's hex also takes its Strain, but only while a combat is running on the scene.
4. Asteroids that leave the map come back in on the opposite edge, and they always sit on hex centres.

Turn an asteroid token to change its heading. The GM can script the belt through `game.modules.get("fvtt-neon-odyssey").api.asteroids`: `setup({ scene, count })`, `addBelt(scene)`, `spawn({ scene, x, y, rotation, speed, size })`, `spawnIncoming({ scene, ship })`, `stepAll(scene)`, `step(token)`, `setSpeed(token, n)`, `clear(scene)` and `migrate(scene)`.

## Credits

- Module, engine, adaptation, maps and art: John Brown (Faight).
- *Twelve Easy Parsecs* (Mini-Adventure Module W2) by Matthew E Kline, © 2015 Creation's Edge Games, used under the Open Game License v1.0a. The full license and copyright notice are in the adventure's **Credits and License** journal. No art or maps from the original product are included.
- Neon Odyssey is by Avantris Entertainment. This is an unofficial fan port for private playtesting and is not affiliated with or endorsed by Avantris.
