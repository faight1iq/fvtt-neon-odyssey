// Text helpers shared by tools/build-equipment.mjs and tools/equipment-coverage.mjs, so the audit checks a
// variant item against exactly the rules text the build gives it.

export const norm = s => String(s ?? "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]/g, "");
export const swapComma = s => { const m = String(s).match(/^(.+?),\s*(.+)$/); return m ? `${m[2]} ${m[1]}` : null; };

// A paragraph that opens with a short run-in heading ("Desktop.", "Dousing a Creature or Object.").
export const RUNIN = /^((?:[A-Z][\w’'-]*|a|an|and|of|or|the|to|in|on)(?:\s+(?:[A-Z][\w’'-]*|a|an|and|of|or|the|to|in|on)){0,5}\.)\s+(?=[A-Z0-9])/;
export const paras = t => String(t ?? "").split("\n").filter(p => p.trim());
export const runinOf = p => { const r = p.match(RUNIN); return r && r[1].split(/\s+/).length <= 6 ? r[1].replace(/\.$/, "") : null; };

// Which general run-in sections of a parent entry also apply to a variant.
export const VARIANT_GENERAL = {
  "Explosives": n => /Grenade$/.test(n) || n === "Grenade Launcher" ? ["Using Grenades"] : /Breaching/.test(n) ? ["Breaching Charge"] : []
};

/**
 * Rules text for a variant: the parent's intro, the parent's general run-ins that apply, and the paragraphs whose
 * run-in names this variant (with the paragraphs that continue them).
 */
export function variantText(parentText, fullName, parentName) {
  const shortName = (String(fullName).match(/\(([^)]+)\)$/) ?? [])[1] ?? "";
  const general = VARIANT_GENERAL[parentName]?.(fullName) ?? [];
  const out = [];
  let take = false, sawRunin = false;
  for ( const p of paras(parentText) ) {
    const r = runinOf(p);
    if ( r ) {
      sawRunin = true;
      take = norm(fullName).includes(norm(r)) || (shortName.length > 3 && norm(r).startsWith(norm(shortName)))
        || general.some(g => norm(g) === norm(r));
    }
    else if ( !sawRunin ) take = true;
    if ( take ) out.push(p);
  }
  return out.join("\n");
}

/** The full rules text an item should carry: its own text plus what applies from its parent entry. */
export function itemRulesText(it, groupText) {
  let text = it.text ?? "";
  if ( it.parent && groupText[it.parent] != null ) {
    const whole = ["Spell Chip", "Ammunition", "Game Set", "Musician’s Instrument"].includes(it.parent);
    const own = whole ? groupText[it.parent] : variantText(groupText[it.parent], it.name, it.parent);
    text = [own, text].filter(Boolean).join("\n");
  }
  return text;
}
