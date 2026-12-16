// What a trainer's level and ability scores give -- worked out again whenever they change (Edit Trainer's save, a
// specialization's bonus): the modifiers, initiative, max HP / VP, proficiency, party size, and each buff's charges.
// A buff a level-up unlocks is full at once (the user's call, 2026-12-16), as are the path resources it unlocks (Ace
// Trainer's battle dice at 5, Commander's Surge Command at 9 and Rally Cry at 15). The server sets proficiency and party
// size on every save too (trainers.level_rules).

/** Each trainer buff's charges at a level (the server's trainers.max_charges). */
export function getMaxCharges(buffName, trainerLevel) {
  switch (buffName) {
    case 'Second Wind':
      if (trainerLevel >= 7) return 5;
      if (trainerLevel >= 3) return 2;
      return 0;
    case 'Rapid Orders':
      return trainerLevel >= 6 ? 1 : 0;
    case 'Unbreakable Bond':
      return trainerLevel >= 13 ? 1 : 0;
    case 'Elemental Synergy':
      return trainerLevel >= 18 ? 1 : 0;
    case 'Master Trainer':
      return trainerLevel >= 20 ? 2 : 0;
    default:
      return 0;
  }
}

const CHARGE_BUFFS = {
  secondWind: 'Second Wind', rapidOrders: 'Rapid Orders', unbreakableBond: 'Unbreakable Bond',
  elementalSynergy: 'Elemental Synergy', masterTrainer: 'Master Trainer',
};

export function proficiencyFor(level) {
  level = Number(level) || 1;
  return level <= 4 ? 2 : level <= 8 ? 3 : level <= 12 ? 4 : level <= 16 ? 5 : 6;
}

/** How many Pokemon the trainer's party holds. */
export function pokeslotsFor(trainerClass, level) {
  level = Number(level) || 0;
  if (trainerClass === 'Pokemon Trainer') {
    return level >= 1 && level <= 4 ? 3 : level >= 5 && level <= 9 ? 4 : level >= 10 && level <= 15 ? 5
      : level >= 16 && level <= 20 ? 6 : 3;
  }
  return level >= 1 && level <= 4 ? 0 : level >= 5 && level <= 15 ? 1 : level >= 16 && level <= 20 ? 2 : 0;
}

const modOf = score => Math.floor(((parseInt(score, 10) || 10) - 10) / 2);
const numOr = (v, fallback) => (v === '' || v === null || v === undefined || Number.isNaN(parseInt(v, 10)) ? fallback : parseInt(v, 10));

/** What recalcTrainer compares against: take it before changing the trainer. */
export function trainerBefore(td) {
  return {
    level: parseInt(td.level, 10) || 1,
    modifiers: { ...(td.modifiers || {}) },
    maxHP: parseInt(td.combat?.maxHP, 10),
    maxVP: parseInt(td.combat?.maxVP, 10),
  };
}

/**
 * The trainer `td` (changed in place: its level and `stats` already set) with everything they give worked out again.
 * `before` is trainerBefore(td) from before the change.
 */
export function recalcTrainer(td, before) {
  const level = parseInt(td.level, 10) || 1;
  const oldLevel = before.level;
  const stats = td.stats;
  const oldMods = before.modifiers;
  td.combat = td.combat || {};
  td.current = td.current || {};
  td.charges = td.charges || {};

  // Modifiers (D&D 5e) and initiative, which moves with the DEX modifier (anything added to it stays)
  td.modifiers = {};
  for (const key of ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma']) {
    td.modifiers[key] = modOf(stats[key]);
  }
  const dexDiff = td.modifiers.dexterity - (Number(oldMods.dexterity) || 0);
  if (dexDiff) td.combat.initiative = (parseInt(td.combat.initiative, 10) || 0) + dexDiff;

  // Max HP and VP (the server's calculate_hp_vp); the current ones move by the same amount, capped at the new max
  const hd = parseInt(td.combat.hitDie, 10) || 8;
  const vd = parseInt(td.combat.vitalityDie, 10) || 8;
  const conDiff = (parseInt(stats.constitution, 10) || 10) - 10;
  const conModifier = conDiff < 0 ? Math.ceil(conDiff / 2) : Math.floor(conDiff / 2);
  const totalStats = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma']
    .reduce((sum, key) => sum + (parseInt(stats[key], 10) || 0), 0);
  const newMaxHP = hd + (level * ((hd / 2) + 1 + conModifier));
  const newMaxVP = Math.floor(vd + level * ((vd / 2) + 2) + Math.floor((totalStats - 30) / 2));
  const oldMaxHP = Number.isFinite(before.maxHP) ? before.maxHP : newMaxHP;
  const oldMaxVP = Number.isFinite(before.maxVP) ? before.maxVP : newMaxVP;
  td.combat.maxHP = newMaxHP;
  td.combat.maxVP = newMaxVP;
  const oldCurrentHP = numOr(td.current.hp, oldMaxHP);
  const oldCurrentVP = numOr(td.current.vp, oldMaxVP);
  td.current.hp = Math.min(newMaxHP, Math.max(0, oldCurrentHP + newMaxHP - oldMaxHP));
  td.current.vp = Math.min(newMaxVP, Math.max(0, oldCurrentVP + newMaxVP - oldMaxVP));

  // Proficiency and party size
  td.combat.proficiency = proficiencyFor(level);
  td.pokeslots = pokeslotsFor(td.trainerClass, level);

  // Buff charges: a higher max adds its difference to what's left -- so a buff just unlocked is full
  for (const [key, buff] of Object.entries(CHARGE_BUFFS)) {
    const gained = getMaxCharges(buff, level) - getMaxCharges(buff, oldLevel);
    if (gained > 0) {
      td.charges[key] = Math.min(getMaxCharges(buff, level), (parseInt(td.charges[key], 10) || 0) + gained);
    }
  }

  const path = td.trainerPath || '';
  // Ace Trainer: battle dice, 1 + WIS modifier from level 5 -- full when they unlock, and a WIS change moves the max
  // (the ones used stay used)
  if (path === 'Ace Trainer' && level >= 5) {
    const max = 1 + td.modifiers.wisdom;
    if (oldLevel < 5 || !td.battleDice) {
      td.battleDice = { max, current: max };
    } else {
      const oldMax = parseInt(td.battleDice.max, 10) || max;
      const used = oldMax - (numOr(td.battleDice.current, oldMax));
      td.battleDice = { max, current: Math.max(0, max - used) };
    }
  }
  // Commander: Surge Command at 9, Rally Cry (1 + CHA modifier, at least 1) at 15
  if (path === 'Commander') {
    if (level >= 9 && oldLevel < 9) td.surgeCommand = { max: 1, current: 1 };
    if (level >= 15) {
      const max = Math.max(1, 1 + td.modifiers.charisma);
      if (oldLevel < 15 || !td.rallyCry) {
        td.rallyCry = { max, current: max };
      } else {
        const oldMax = parseInt(td.rallyCry.max, 10) || max;
        const used = oldMax - numOr(td.rallyCry.current, oldMax);
        td.rallyCry = { max, current: Math.max(0, max - used) };
      }
    }
  }
  // Tactician: a point per level
  if (path === 'Tactician' && level !== oldLevel) {
    td.tacticianPoints = Math.max(0, (parseInt(td.tacticianPoints, 10) || 0) + level - oldLevel);
  }
  return td;
}

const STAT_KEYS = { STR: 'strength', DEX: 'dexterity', CON: 'constitution', INT: 'intelligence', WIS: 'wisdom', CHA: 'charisma' };
const STAT_LABELS = { STR: 'Strength', DEX: 'Dexterity', CON: 'Constitution', INT: 'Intelligence', WIS: 'Wisdom', CHA: 'Charisma' };

/**
 * What a specialization's `bonus` (DnD_trainer_options.json) can still give this trainer: [{kind: 'stat'|'skill', value,
 * label}] -- ability scores under 20, skills it isn't proficient in yet.
 */
export function specializationOptions(td, spec) {
  const bonus = spec?.bonus || {};
  const has = name => (td.skills || []).some(s => String(s).toLowerCase() === String(name).toLowerCase());
  return [
    ...(bonus.stats || []).filter(s => STAT_KEYS[s] && (parseInt(td.stats?.[STAT_KEYS[s]], 10) || 10) < 20)
      .map(s => ({ kind: 'stat', value: s, label: `${STAT_LABELS[s]} +1` })),
    ...(bonus.skills || []).filter(s => !has(s)).map(s => ({ kind: 'skill', value: s, label: `Proficiency in ${s}` })),
  ];
}

/** One of specializationOptions' choices, given to the trainer (then recalcTrainer works out what it changes). */
export function applySpecializationOption(td, option) {
  if (!option) return;
  if (option.kind === 'stat') {
    const key = STAT_KEYS[option.value];
    td.stats[key] = Math.min(20, (parseInt(td.stats[key], 10) || 10) + 1);
  } else if (option.kind === 'skill') {
    td.skills = [...(td.skills || []), option.value];
  }
}
