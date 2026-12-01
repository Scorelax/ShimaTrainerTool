// Shared Pokemon type utilities — used by combat.js, pokemon-card.js, new-pokemon.js

export const SPECIALIZATION_TO_TYPE = {
  'Bird Keeper': 'Flying', 'Bug Maniac': 'Bug', 'Camper': 'Ground', 'Dragon Tamer': 'Dragon',
  'Engineer': 'Electric', 'Pyromaniac': 'Fire', 'Gardener': 'Grass', 'Martial Artist': 'Fighting',
  'Mountaineer': 'Rock', 'Mystic': 'Ghost', 'Steel Worker': 'Steel', 'Psychic': 'Psychic',
  'Swimmer': 'Water', 'Charmer': 'Fairy', 'Shadow': 'Dark', 'Alchemist': 'Poison',
  'Team Player': 'Normal', 'Ice Skater': 'Ice'
};

const TYPE_COLORS = {
  "Normal": "#A8A878", "Fighting": "#e68c2e", "Flying": "#A890F0",
  "Poison": "#A040A0", "Ground": "#A67C52", "Rock": "#a85d16",
  "Bug": "#A8B820", "Ghost": "#705898", "Steel": "#bdbdbd",
  "Fire": "#f02e07", "Water": "#1E90FF", "Grass": "#32CD32",
  "Electric": "#FFD700", "Psychic": "#F85888", "Ice": "#58c8ed",
  "Dragon": "#280dd4", "Dark": "#282729", "Fairy": "#ed919f",
  "Cosmic": "#120077"
};

/** Every type name the game uses, in the same order getMoveTypeColor's own table
 * defines them -- shared source for anything that needs the full list (e.g.
 * effects-popup.js's type-choice dropdown for Camouflage/Conversion/Reflect Type). */
export const POKEMON_TYPES = Object.keys(TYPE_COLORS);

export function getMoveTypeColor(moveType) {
  return TYPE_COLORS[moveType] || "#ffffff";
}

export function getTextColorForBackground(bgColor) {
  const hex = bgColor.replace('#', '');
  const r = parseInt(hex.substr(0, 2), 16);
  const g = parseInt(hex.substr(2, 2), 16);
  const b = parseInt(hex.substr(4, 2), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#000000' : '#ffffff';
}

export function parseDamageDice(description, higherLevels, pokemonLevel, base = null) {
  // `base`: the move's own `baseDamageDice` -- for a text worded in a way this can't safely read ("automatically hits for
  // 2d8", "deals 3d10", "inflict 2d8"; matching those words in general would also catch Powder's reaction text), or a
  // flat amount ("2": Struggle's "damage equal to 2 + MOVE"), which never scales.
  if (base) {
    if (/^\d+$/.test(String(base))) return String(base);
  } else {
    const damagePatterns = /melee attack|ranged attack|dealing\s+\d+d\d+|doing\s+\d+d\d+|tak(?:e|ing)\s+\d+d\d+|damage on a hit|hit\s+for\s+\d+d\d+|heal yourself for\s+\d+d\d+|recovering\s+\d+d\d+/i;
    if (!damagePatterns.test(description)) return null;
  }
  const diceMatch = base ? [null, String(base)] : description.match(/(\d+d\d+)/i);
  if (!diceMatch) return null;
  return scaledDiceAtLevel(diceMatch[1], higherLevels, pokemonLevel);
}

/**
 * `baseDice` as a move's scaling text ("changes to 2d6 at level 5, 4d6 at level 10") makes it at `pokemonLevel` --
 * the move's own dice, whatever they're for (damage above; a heal's or a stat bonus's, see combat-wip.js's
 * _scaleEffectDice). Unchanged when no tier applies yet.
 */
export function scaledDiceAtLevel(baseDice, higherLevels, pokemonLevel) {
  if (!higherLevels || !(pokemonLevel > 1)) return baseDice;
  const tierRegex = /(\d+d\d+)\s+at\s+level\s+(\d+)/gi;
  let match, bestDice = null, bestLevel = 0;
  while ((match = tierRegex.exec(higherLevels)) !== null) {
    const tierLevel = parseInt(match[2]);
    if (pokemonLevel >= tierLevel && tierLevel > bestLevel) { bestLevel = tierLevel; bestDice = match[1]; }
  }
  if (bestDice) return bestDice;
  // "The damage dice changes to a d8 at level 5, a d10 at level 10" (Rollout, Outrage, Archive Blast, Formation
  // Strike): only the die grows -- the count stays the move's own.
  const sizeRegex = /(?<!\d)d(\d+)\s+at\s+level\s+(\d+)/gi;
  let bestSize = null;
  while ((match = sizeRegex.exec(higherLevels)) !== null) {
    const tierLevel = parseInt(match[2]);
    if (pokemonLevel >= tierLevel && tierLevel > bestLevel) { bestLevel = tierLevel; bestSize = match[1]; }
  }
  return bestSize && /^\d+d\d+$/i.test(baseDice) ? baseDice.replace(/d\d+$/i, `d${bestSize}`) : baseDice;
}

/**
 * The dice from the NEXT tier up from `pokemonLevel` in `higherLevels`
 * (Electro Ball's own "roll the next level tier's damage dice" -- see
 * combat-wip.js's _handleDamageResolved/_resolveOneHit, threaded through as
 * damage_note's own `nextTierDice` result field), or null when there isn't
 * one (already at/above the highest tier -- Electro Ball's own fallback for
 * that case, "double the damage dice" at level 17+, is a plain
 * `diceMultiplier` instead, handled entirely in the move's own effect data,
 * not here). Same tier-regex as parseDamageDice above, just picking the
 * SMALLEST threshold ABOVE the current level instead of the largest one
 * AT OR below it.
 */
export function nextTierDamageDice(higherLevels, pokemonLevel) {
  if (!higherLevels) return null;
  const tierRegex = /(\d+d\d+)\s+at\s+level\s+(\d+)/gi;
  let match, nextDice = null, nextLevel = Infinity;
  while ((match = tierRegex.exec(higherLevels)) !== null) {
    const tierLevel = parseInt(match[2]);
    if (tierLevel > pokemonLevel && tierLevel < nextLevel) { nextLevel = tierLevel; nextDice = match[1]; }
  }
  return nextDice;
}

/**
 * The best of a move's allowed stat modifiers ("STR/CHA" -> whichever of the
 * two is higher), in isolation -- factored out of computeMoveDC below since
 * a `heal` effect's `moveMod` (see move-effects-schema.md) needs this exact
 * figure too, and NOTHING else computeMoveData folds in: no STAB, no Ace
 * Trainer/Type Master bonuses, no held-item bonus -- those are damage-
 * specific mechanics a heal's "+MOVE" text was never talking about (the old
 * combat.js heal popups already drew this same line, resolving their own
 * moveMod via a plain per-stat switch with no such extras). `stats` only
 * needs strMod..chaMod -- a server participant record already has that.
 */
export function bestMoveStatModifier(move, stats) {
  const modMap = { STR: stats.strMod, DEX: stats.dexMod, CON: stats.conMod, INT: stats.intMod, WIS: stats.wisMod, CHA: stats.chaMod };
  const moveModifiers = (move.moveStat || '').split('/').map(m => m.trim().toUpperCase());
  const allowedMods = moveModifiers.map(m => modMap[m]).filter(v => v !== undefined);
  return allowedMods.length > 0 ? Math.max(...allowedMods) : 0;
}

/**
 * The Move DC formula in isolation (8 + highest applicable stat mod +
 * proficiency, same as computeMoveData's own moveDC below -- deliberately
 * NOT calling into computeMoveData for this, since that needs a full
 * pokemonAttrs/trainerAttrs pair this caller may not have) -- for
 * computing an ARBITRARY participant's own DC for a move they used, not
 * just "the current combatant's" (see save-picker.js's reactive-save
 * auto-detect, which needs the ATTACKER's DC, not the reactor's own).
 * `stats` only needs strMod..chaMod and proficiency -- a server participant
 * record with a full stat block (see routes_combat.py's _add_participant)
 * already has exactly that shape.
 */
export function computeMoveDC(move, stats) {
  return 8 + bestMoveStatModifier(move, stats) + (stats.proficiency || 0);
}

/**
 * Compute move attack/damage bonuses for a Pokemon using a given move.
 * Shared by combat.js (showCombatMoveDetails) and pokemon-card.js (showMoveDetails).
 *
 * @param {Object} move - The move (game-data moves: {name, type, moveStat, action, vpCost, duration, range, description, scaling})
 * @param {{ types: string[], strMod: number, dexMod: number, conMod: number, intMod: number, wisMod: number, chaMod: number, proficiency: number, stabBonusValue: number, level: number, stabMultiplier?: number, damageRollBonus?: number }} pokemonAttrs
 *   `stabMultiplier` (default 1) -- Calm Mind/Tail Glow's own "double your STAB [bonus/damage]"
 *   for the duration, a WIP-only bridged field (see combat-wip.js's _syncLocalCombatState,
 *   reading a held `stab_doubled` condition) -- always 1 on the legacy standalone engine, same
 *   limitation every other WIP-only live modifier already has.
 * @param {{ path: string, level: number, specializationsStr: string }} trainerAttrs
 * @returns {{ hasSTAB: boolean, attackBonus: number, damageBonus: number, attackBreakdown: string, damageBreakdown: string, damageDice: string|null }}
 */
export function computeMoveData(move, pokemonAttrs, trainerAttrs, heldItemEffects = []) {
  const { types, strMod, dexMod, conMod, intMod, wisMod, chaMod, proficiency, stabBonusValue, level, hasToughClaws, stabMultiplier = 1, damageRollBonus = 0 } = pokemonAttrs;
  const { path, level: trainerLevel, specializationsStr } = trainerAttrs;

  const moveType = move.type;
  let hasSTAB = types.includes(moveType);
  const isMelee = /melee\s+attack/i.test(move.description || '');

  // Type Master Level 15: Universal STAB for Pokemon matching specialization types
  if (!hasSTAB && path === 'Type Master' && trainerLevel >= 15 && specializationsStr) {
    const specTypes = specializationsStr.split(',').map(s => SPECIALIZATION_TO_TYPE[s.trim()]).filter(Boolean);
    if (types.some(t => specTypes.includes(t))) hasSTAB = true;
  }

  // Type Master Level 3: +1 damage per Pokemon type matching specialization (only if move type also matches)
  let typeMasterDamageBonus = 0;
  if (path === 'Type Master' && trainerLevel >= 3 && specializationsStr) {
    const specTypes = specializationsStr.split(',').map(s => SPECIALIZATION_TO_TYPE[s.trim()]).filter(Boolean);
    if (specTypes.includes(moveType)) {
      types.forEach(t => { if (specTypes.includes(t)) typeMasterDamageBonus++; });
    }
  }

  // Type Master Level 5: +2 to attack rolls if Pokemon type matches specialization
  let typeMasterAttackBonus = 0;
  if (path === 'Type Master' && trainerLevel >= 5 && specializationsStr) {
    const specTypes = specializationsStr.split(',').map(s => SPECIALIZATION_TO_TYPE[s.trim()]).filter(Boolean);
    if (types.some(t => specTypes.includes(t))) typeMasterAttackBonus = 2;
  }

  // Ace Trainer Level 3+: +1 to attack and damage
  const aceBonus = (path === 'Ace Trainer' && trainerLevel >= 3) ? 1 : 0;

  // Tough Claws: melee attacks always get STAB; if already STAB, double it
  let toughClawsDoubled = false;
  if (hasToughClaws && isMelee) {
    if (hasSTAB) { toughClawsDoubled = true; }
    else { hasSTAB = true; }
  }

  // Stat mods — pick highest allowed modifier for the move
  const modMap = { STR: strMod, DEX: dexMod, CON: conMod, INT: intMod, WIS: wisMod, CHA: chaMod };
  const moveModifiers = (move.moveStat || '').split('/').map(m => m.trim().toUpperCase());
  const allowedMods = moveModifiers.map(m => modMap[m]).filter(v => v !== undefined);
  const highestMod = allowedMods.length > 0 ? Math.max(...allowedMods) : 0;
  const usedStat = moveModifiers.find(m => modMap[m] === highestMod) || '';

  // Attack roll bonus
  const profBonus = hasSTAB ? proficiency : 0;
  const attackBonus = profBonus + highestMod + aceBonus + typeMasterAttackBonus;

  // Damage roll bonus
  const desc = move.description || '';
  const includeStatInDmg = /\+\s*MOVE/i.test(desc);
  // Tough Claws' own doubling and Calm Mind/Tail Glow's own `stabMultiplier`
  // compound multiplicatively (no move text says otherwise, same "several
  // sources each compound" convention this app already uses for
  // resistance_upgrade) rather than one overriding the other.
  const stabBonus = hasSTAB ? stabBonusValue * (toughClawsDoubled ? 2 : 1) * stabMultiplier : 0;

  // Held item: "Holder adds prof. bonus to damage from <TYPE> type moves"
  const heldItemProfPattern = /holder adds prof(?:iciency|\.)? bonus to damage from (\w+)(?:-| )type moves?/i;
  let heldItemDamageBonus = 0;
  const heldItemDmgSources = [];
  for (const effect of heldItemEffects) {
    const match = heldItemProfPattern.exec(effect);
    if (match) {
      const itemType = match[1];
      if (itemType.toLowerCase() === moveType.toLowerCase()) {
        heldItemDamageBonus += proficiency;
        heldItemDmgSources.push(`Item +${proficiency}`);
      }
    }
  }

  // `damageRollBonus` -- the sum of the holder's live `damage_rolls` stat statuses (Fell Stinger's
  // post-faint doubling, Artifact Light); 0 on the legacy standalone engine.
  const damageBonus = stabBonus + (includeStatInDmg ? highestMod : 0) + aceBonus + typeMasterDamageBonus + heldItemDamageBonus + damageRollBonus;

  // Format modifier helper
  const fmt = v => v >= 0 ? `+${v}` : `${v}`;

  // Breakdown strings
  const atkParts = [];
  if (profBonus > 0) atkParts.push(`Proficiency +${profBonus}`);
  if (highestMod !== 0) atkParts.push(`${usedStat} ${fmt(highestMod)}`);
  if (aceBonus > 0) atkParts.push(`Ace Trainer +${aceBonus}`);
  if (typeMasterAttackBonus > 0) atkParts.push(`Type Master +${typeMasterAttackBonus}`);

  const toughClawsGranted = hasToughClaws && isMelee && !toughClawsDoubled && stabBonus > 0 && !types.includes(moveType);
  const dmgParts = [];
  if (stabBonus > 0) {
    let stabLabel;
    if (toughClawsDoubled) stabLabel = `STAB ×2 +${stabBonus}`;
    else if (toughClawsGranted) stabLabel = `STAB +${stabBonus} (Tough Claws)`;
    else stabLabel = `STAB +${stabBonus}`;
    dmgParts.push(stabLabel);
  }
  if (includeStatInDmg && highestMod !== 0) dmgParts.push(`${usedStat} ${fmt(highestMod)}`);
  if (aceBonus > 0) dmgParts.push(`Ace Trainer +${aceBonus}`);
  if (typeMasterDamageBonus > 0) dmgParts.push(`Type Master +${typeMasterDamageBonus}`);
  heldItemDmgSources.forEach(s => dmgParts.push(s));
  if (damageRollBonus !== 0) dmgParts.push(`Status ${fmt(damageRollBonus)}`);

  const damageDice = parseDamageDice(desc, move.scaling || '', level, move.baseDamageDice || null);
  // Electro Ball's own damage_note nextTierDice field -- null once already
  // at/above the highest tier (see nextTierDamageDice's own comment).
  const nextTierDice = nextTierDamageDice(move.scaling || '', level);

  const moveDC = 8 + highestMod + proficiency;

  return {
    hasSTAB,
    attackBonus,
    damageBonus,
    // The move's own single stat modifier alone, already folded into
    // damageBonus above when includeStatInDmg -- exposed separately for
    // damage_note's scalingBonus (see combat.js's _evaluateDamageNotes,
    // Trump Card/Frustration/Return's own "+MOVE mod per X" wording), which
    // needs this ONE number on its own, not the composite damageBonus
    // (STAB/Ace/Type Master/held-item all mixed in).
    highestMod,
    attackBreakdown: atkParts.length ? `(${atkParts.join(', ')})` : '',
    damageBreakdown: dmgParts.length ? `(${dmgParts.join(', ')})` : '',
    damageDice,
    nextTierDice,
    moveDC,
  };
}
