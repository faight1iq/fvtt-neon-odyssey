// Ship sound effects (story #43, John's decisions of 2026-12-14).
//
// One short clip per ship-encounter event: weapon fire (blaster/energy, missile, torpedo), hit, miss, critical
// hit, the Deflector stopping a hit, a Mishap added, a Fire breaking out, the ship Disabled, and the encounter
// start. Clips play on Foundry's interface channel, so each player's Interface volume slider controls them.
//
// playSfx(event) plays the clip on the calling client and broadcasts it to every other client (the `true`
// argument of AudioHelper.play). Call it once, on one client, where the event happens: never from a hook
// that runs on every client, or the clip plays several times.
//
// The world setting "Ship sound effects" (on by default) turns them all off.

const MODULE_ID = "fvtt-neon-odyssey";
const SETTING = "shipSfx";
const DIR = `modules/${MODULE_ID}/assets/sounds/sfx`;

/** Event → clip and volume (0 to 1, multiplied by the player's Interface volume). */
export const SFX = {
  blaster:   { src: `${DIR}/blaster.ogg`,   volume: 0.6 },   // energy weapon fires
  missile:   { src: `${DIR}/missile.ogg`,   volume: 0.6 },   // missile launch
  torpedo:   { src: `${DIR}/torpedo.ogg`,   volume: 0.7 },   // torpedo launch
  hit:       { src: `${DIR}/hit.ogg`,       volume: 0.6 },
  miss:      { src: `${DIR}/miss.ogg`,      volume: 0.5 },
  critical:  { src: `${DIR}/critical.ogg`,  volume: 0.7 },   // critical hit (played instead of hit)
  deflector: { src: `${DIR}/deflector.ogg`, volume: 0.6 },   // the Deflector turns a hit into a miss
  mishap:    { src: `${DIR}/mishap.ogg`,    volume: 0.6 },   // a Mishap is added
  fire:      { src: `${DIR}/fire.ogg`,      volume: 0.6 },   // a Fire Mishap (played instead of mishap)
  disabled:  { src: `${DIR}/disabled.ogg`,  volume: 0.7 },   // the ship becomes Disabled
  encounter: { src: `${DIR}/encounter.ogg`, volume: 0.6 }    // the ship encounter starts
};

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING, {
    name: "Ship sound effects",
    hint: "Play short sound effects in ship encounters (weapon fire, hits and misses, the Deflector, Mishaps, Fires, Disabled ships, encounter start) for everyone. Each player's Interface volume controls them.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
});

/** Whether ship sound effects are on. */
export function sfxEnabled() {
  try { return game.settings.get(MODULE_ID, SETTING) !== false; } catch { return true; }
}

/**
 * Play one event's clip on every client (once each). Unknown events and a turned-off setting do nothing.
 * Never throws: a missing clip must not stop the rule code that called it.
 * @param {keyof SFX} event
 */
export function playSfx(event) {
  const sfx = SFX[event];
  if ( !sfx || !sfxEnabled() ) return;
  try {
    const AH = foundry.audio?.AudioHelper ?? globalThis.AudioHelper;
    AH?.play({ src: sfx.src, volume: sfx.volume, autoplay: true, loop: false, channel: "interface" }, true);
  } catch(err) { console.warn(`${MODULE_ID} | ship sound effect "${event}"`, err); }
}

/** A Mishap's name is a Fire ("Minor Fire", "Fire", "Major Fire", ...). */
export const isFireMishap = name => /^(?:(?:minor|standard|major|critical|catastrophic)\s+)?fire$/i.test(String(name ?? "").trim());
