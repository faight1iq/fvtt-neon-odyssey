const MODULE_ID = "fvtt-neon-odyssey";

// Unbound Psyche: Advantage on the attack rolls of Esper spells. The Unbound Psyche effect carries the flag
// `flags.fvtt-neon-odyssey.esperSpellAdvantage`; while that effect is active on the actor, an attack roll
// from an Esper spell is rolled with Advantage.
Hooks.on("dnd5e.preRollAttackV2", (config) => {
  const activity = config.subject;
  const item = activity?.item;
  const actor = activity?.actor;
  if ( item?.type !== "spell" || !actor ) return;
  if ( item.system.sourceClass !== "esper" ) return;
  const active = actor.appliedEffects?.some(e => e.getFlag(MODULE_ID, "esperSpellAdvantage"));
  if ( active ) config.advantage = true;
});
