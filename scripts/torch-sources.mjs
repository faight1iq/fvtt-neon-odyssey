// Torch module light sources (GitHub issue #46).
// Torch lights a token from an item the actor owns, matched by item name, and reads extra light
// sources from the JSON file named in its world setting "Additional Light Sources". This module
// ships that file (data/torch-light-sources.json: Glowglobe, Flashlight). On ready, the active GM
// points the setting at it when the setting is empty. If the setting already names another file,
// it is left alone and the GM is told once which file this module provides.

const MODULE_ID = "fvtt-neon-odyssey";
const SOURCES_PATH = `modules/${MODULE_ID}/data/torch-light-sources.json`;
const NOTICE_SETTING = "torchSourcesNotice";

/** Find Torch's "Additional Light Sources" setting by reading the registered settings at runtime. */
function findTorchSourcesSetting() {
  const pattern = /additional\s*light\s*sources?|gamelightsources/i;
  for ( const setting of game.settings.settings.values() ) {
    if ( setting.namespace !== "torch" ) continue;
    const name = game.i18n.localize(String(setting.name ?? ""));
    const hint = game.i18n.localize(String(setting.hint ?? ""));
    if ( pattern.test(setting.key) || pattern.test(name) || pattern.test(hint) ) return setting;
  }
  return null;
}

Hooks.once("init", () => {
  // Stores the Torch setting value the GM was last told about, so the notice is shown once.
  game.settings.register(MODULE_ID, NOTICE_SETTING, {
    scope: "world", config: false, type: String, default: ""
  });
});

Hooks.once("ready", async () => {
  if ( !game.users.activeGM?.isSelf ) return;
  if ( !game.modules.get("torch")?.active ) return;
  const setting = findTorchSourcesSetting();
  if ( !setting ) {
    console.warn(`${MODULE_ID} | Torch is active but its "Additional Light Sources" setting was not found.`);
    return;
  }
  const settingId = `${setting.namespace}.${setting.key}`;
  const current = String(game.settings.get(setting.namespace, setting.key) ?? "").trim();
  if ( !current ) {
    await game.settings.set(setting.namespace, setting.key, SOURCES_PATH);
    console.log(`${MODULE_ID} | set ${settingId} to ${SOURCES_PATH}`);
    return;
  }
  if ( current === SOURCES_PATH ) return;
  if ( game.settings.get(MODULE_ID, NOTICE_SETTING) === current ) return;
  ui.notifications.info(`Neon Odyssey: Torch's "Additional Light Sources" setting already points to ${current}. `
    + `The Glowglobe and Flashlight light sources are in ${SOURCES_PATH}; copy its entries into your file or `
    + `point the setting at it.`, { permanent: true });
  await game.settings.set(MODULE_ID, NOTICE_SETTING, current);
});
