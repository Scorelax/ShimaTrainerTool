// Pokemon abilities on the client (shared battle) -- slice 2: what a creature's ability changes about its own rolls and
// moves (pi-server/docs/ability-effects-schema.md for the data; slice 1, the defensive side, runs on the server in
// pi-server/app/abilities.py). Three ways in:
//  - abilityStatuses(p, target): always-on bonuses that don't depend on the move -- +2 AC (Sand Veil), crit range
//    (Super Luck), advantage/disadvantage (No Guard, Defeatist, Slow Start, Pack Tactics with a target) -- as virtual
//    `stat`/`roll` statuses, so move-effects.js counts them everywhere a real status counts (statDeltas,
//    attackRollContext, saveRollContext).
//  - moveAbilityMods(p, move, info): what the ability does to ONE move -- type change (Pixilate), STAB, attack/damage
//    bonuses (Overgrow, Plus, Competitive), VP cost, save DC -- folded into the move popup by combat.js.
//  - targetAbilityDamage(attacker, target, move, type): damage that depends on who's hit (Merciless, Rivalry, Magnet
//    Pull) plus reminders for the defender's crit/reroll rules (Battle Armor, Paper Thin, Prism Armor), shown in the
//    damage-roll step (target-picker.js).
// A creature has ONE ability (its `abilities` list), with ability swaps applied and none under abilities_suppressed;
// `unknown`-tagged abilities never reach the client. A gate this side can't judge counts as not met.
import { footprintCells, footprintForSize } from './battle-map-grid.js';
import { creatureDistanceFt } from './move-range.js';
import { coneHits } from './cone-area.js';
import { abilityEntry, abilityList } from './battle-lists.js';
import { isGrounded } from './move-effects.js'; // (used at call time only -- move-effects.js imports this file too)

let _data = {};       // ability name (lower case) -> { name, effects }
let _abilityText = {}; // ability name -> rulebook text (reminders quote it)
let _items = {};      // item name (lower case) -> { name, effects, use, popsWhenHit, category, text } -- what the battle plays out
let _session = null;  // the live shared session, for weather/terrain/round/positions (set by combat-wip.js)

export function setAbilityData(map, texts = {}, items = {}) {
  _data = {};
  for (const [name, effects] of Object.entries(map || {})) _data[name.toLowerCase()] = { name, effects };
  _abilityText = { ...(texts || {}) };
  _items = {};
  for (const [name, item] of Object.entries(items || {})) {
    _items[name.toLowerCase()] = { name, ...item };
    _abilityText[name] ??= item.text || '';
  }
}

// --- held items (pi-server/docs/item-effects-schema.md; the server's half is app/items.py) ----------------------------
// An item's effects while held join its holder's ability effects (abilityEffectsOf), so everything below reads both.

const GRANT_INDEX = 100; // items.py's: a used item's lasting effects (an `item_effect` status) are numbered from here

/** An item the battle plays out ({ name, effects, use, category, text }), or null. */
export function itemData(name) { return _items[String(name || '').trim().toLowerCase()] || null; }

/** The items it holds that work right now: none under Embargo, inside Magic Room or with Klutz (`itemsOff`). */
export function activeItemsOf(p) {
  if (!p || p.itemsOff) return [];
  return String(p.item || '').split(',').map(itemData).filter(Boolean);
}

function _itemEffectsOf(p) {
  const out = activeItemsOf(p).flatMap(i => (i.effects || []).map((effect, index) => ({ ability: i.name, effect, index })));
  for (const s of p?.statuses || p?.liveStatuses || []) {
    const i = s.kind === 'condition' && s.apply === 'item_effect' ? itemData(s.value) : null;
    (i?.use?.grants?.effects || []).forEach((effect, n) => out.push({ ability: i.name, effect, index: GRANT_INDEX + n }));
  }
  return out;
}

/** The held berries it can eat on purpose now: the ones with no trigger of their own (its bonus action), and one whose
 * moment came but that's still uneaten (its roll was closed, or Unnerve stopped it) -- that one is free. */
export function eatableItemsOf(p) {
  if (_hp(p) <= 0) return []; // fainted
  return activeItemsOf(p).filter((i) => {
    const t = i.use?.trigger;
    if (!i.use || i.category !== 'Berries') return false;
    if (!t) return true;
    if (t.type === 'hp_below') return _hp(p) > 0 && _hp(p) < _maxHp(p) * t.fraction;
    if (t.type === 'vp_empty') return (Number(p.currentVP ?? p.currentVp) || 0) <= 0;
    return t.type === 'condition' && t.conditions !== 'all' && t.conditions.some(c => _conds(p).has(c));
  });
}

/** What an item adds to its holder's initiative roll (Quick Claw's +3). */
export function itemInitiativeBonus(p) {
  return activeItemsOf(p).flatMap(i => i.effects || []).reduce((sum, e) => sum + (e.kind === 'initiative_bonus' ? e.amount : 0), 0);
}

/** What it holds, by name. */
export const heldNames = (p) => String(p?.item || '').split(',').map(s => s.trim()).filter(Boolean);

/** The berries it holds that work right now -- ones the battle has no tags for (Razz Berry) count too. */
export function heldBerriesOf(p) {
  return p?.itemsOff ? [] : heldNames(p).map(n => itemData(n) || { name: n, category: / berry$/i.test(n) && !/^golden /i.test(n) ? 'Berries' : '' })
    .filter(i => i.category === 'Berries').map(i => i.name);
}

/** Unnerve: "opponents must succeed a DC15 Wisdom saving throw in order to consume items" -- { holder, ability, dc } for
 * the first enemy of `p` that has it, or null. */
export function unnervedBy(p) {
  for (const h of Object.values(_session?.participants || {})) {
    if (h.id === p?.id || !_reaches(h) || _allied(h, p)) continue;
    const hit = abilityEffectsOf(h).find(({ effect: e }) => e.kind === 'item_use_save' && _gatesHold(h, e, null));
    if (hit) return { holder: h, ability: hit.ability, dc: abilitySaveDc(h, hit.effect.save) || 15 };
  }
  return null;
}

export function setAbilitySession(session) { _session = session; }

export const NEGATIVE_CONDITION_NAMES = new Set(['blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'paralyzed', 'petrified',
  'poisoned', 'prone', 'restrained', 'stunned', 'unconscious', 'exhaustion', 'burned', 'frozen', 'asleep', 'confused', 'flinched',
  'slowed', 'taunted', 'drowsy', 'cursed', 'infested', 'seeded', 'bleeding', 'infected', 'disoriented', 'switch_locked', 'trapped',
  'move_disabled']);
const NEGATIVE = NEGATIVE_CONDITION_NAMES;

/** The creature's ability names (one, normally): ability swaps applied, none while suppressed. */
export function abilityNamesOf(p) {
  const statuses = p?.statuses || p?.liveStatuses || [];
  if (statuses.some(s => s.kind === 'condition' && s.apply === 'abilities_suppressed')) return [];
  let names = abilityList(p?.abilities).map(a => a.name);
  for (const s of statuses) {
    if (s.kind !== 'condition' || s.apply !== 'ability_override' || !s.value || !s.value2) continue;
    names = names.map(n => (n.toLowerCase() === String(s.value).toLowerCase() ? abilityEntry(s.value2).name : n));
  }
  return names;
}

/** [{ ability, effect, index }] for the creature's ability (`index` = the effect's place in that ability's list -- how
 * the server's ability-trigger action names it). */
export function abilityEffectsOf(p) {
  const out = [];
  for (const n of abilityNamesOf(p)) {
    const a = _data[n.toLowerCase()];
    if (a) a.effects.forEach((effect, index) => out.push({ ability: a.name, effect, index }));
  }
  return out.concat(_itemEffectsOf(p));
}

/** Effects the creature uses on its own turn (`when.type` 'activated': Healing Rain, Between Worlds, Transformer...),
 * gates checked -- the card's Ability button lists these. */
export function activatedAbilityEffects(p) {
  return abilityEffectsOf(p).filter(({ effect: e }) => e.when?.type === 'activated' && _gatesHold(p, e, null));
}

/** The creature's effects for one trigger (`when.type`: hit_by, damaged, hits...) whose gates hold, with the trigger's
 * own filters checked against `event` = { melee, moveTypes: [the move's type], damaging, vulnerable, attackRoll }. */
export function abilityTriggers(p, trigger, event = {}, target = null) {
  return abilityEffectsOf(p).filter(({ effect: e }) => {
    const w = e.when || {};
    if (w.type !== trigger) return false;
    if (w.melee && !event.melee) return false;
    if (w.ranged && event.melee) return false;
    if (w.damaging && !event.damaging) return false;
    if (w.vulnerable && !event.vulnerable) return false;
    if (w.moveTypes && !w.moveTypes.map(t => t.toLowerCase()).includes(String(event.moveType || '').toLowerCase())) return false;
    if (w.naturalRollMin != null && !((event.attackRoll ?? 0) >= w.naturalRollMin)) return false;
    if (w.drain && !event.drain) return false;
    if (w.direct && !event.direct) return false;
    // Sturdy: a hit of at least that share of its HP before the hit.
    if (w.minFractionOfCurrentHP != null && !((event.damageDealt ?? 0) >= w.minFractionOfCurrentHP * (event.hpBefore ?? Infinity))) return false;
    // Wimp Out / Emergency Exit: this hit took it from above that share of its max HP to below it.
    if (w.crossesBelowFraction != null) {
      const line = w.crossesBelowFraction * (Number(p.maxHP) || 0);
      if (!(event.hpBefore != null && event.hpAfter != null && event.hpBefore >= line && event.hpAfter < line)) return false;
    }
    // Dancer: a move with that in its name.
    if (w.nameMatch && !w.nameMatch.some(n => String(event.moveName || '').toLowerCase().includes(String(n).toLowerCase()))) return false;
    return _gatesHold(p, e, target);
  });
}

const _sameSide = (a, b) => (a?.owner || '') === (b?.owner || '') && (a?.side || '') === (b?.side || '');
// Allies: the same side -- and, in PvP where everyone is a 'player', the same trainer (routes_combat.py's _hostile).
const _allied = (a, b) => (a?.side || '') === (b?.side || '') && (_session?.battleType !== 'pvp' || (a?.owner || '') === (b?.owner || ''));
const _live = (p) => ({ ...(_session?.participants?.[p?.id] || {}), ...(p || {}) });
// Nearest squares of the two footprints (a Large creature reaches from any of its squares) -- move-range.js.
const _feetBetween = (a, b) => creatureDistanceFt(_session?.board, a, b);

/** Abilities to think of BEFORE an attack roll against `target` -- the attack step lists them so they can be used in
 * time: the target's own (Heavy Metal, Proper Form), any creature on its side that can spoil an enemy's roll
 * (Intimidate, Cute Charm) or pull this move onto itself (Lightning Rod, Storm Drain -- `includeSelf`, `radiusFt`), and
 * the attacker's "announce it before rolling" ones (Huge Power). Returns plain text lines. */
export function attackRollReminders(attacker, target, moveType, { damaging = true } = {}) {
  const out = [];
  if (!attacker || !target) return out;
  const say = (holder, ability, e) => {
    const uses = e.limit ? ` (${e.limit.uses}× per ${String(e.limit.per).replace('_', ' ')})` : '';
    const line = `💡 ${holder.name}'s ${ability}${uses}: ${e.note || _describe(ability)}`;
    if (!out.includes(line)) out.push(line);
  };
  for (const { ability, effect: e } of abilityEffectsOf(target)) {
    if (e.when?.type === 'attack_roll_against' && _gatesHold(target, e, attacker)) say(target, ability, e);
  }
  for (const p of Object.values(_session?.participants || {})) {
    if (!_reaches(p) || p.id === attacker.id || !_sameSide(p, target)) continue;
    for (const { ability, effect: e } of abilityEffectsOf(p)) {
      const w = e.when || {};
      if (w.type === 'enemy_attack_roll' && _gatesHold(p, e, attacker)) say(p, ability, e);
      if (w.type === 'ally_targeted' && e.kind === 'redirect' && (p.id !== target.id || w.includeSelf)
        && (!w.moveTypes || w.moveTypes.map(t => t.toLowerCase()).includes(String(moveType || '').toLowerCase()))
        && (!w.damaging || damaging)) {
        const ft = p.id === target.id ? 0 : _feetBetween(p, target);
        if (e.radiusFt == null || (ft != null && ft <= e.radiusFt)) say(p, ability, e);
      }
    }
  }
  for (const { ability, effect: e } of abilityEffectsOf(attacker)) {
    if (e.when?.type === 'before_attack_roll' && _gatesHold(attacker, e, target)) say(attacker, ability, e);
  }
  return out;
}

function _describe(ability) {
  const d = String(_abilityText?.[ability] || '');
  return d.length > 200 ? `${d.slice(0, 197).replace(/\s+\S*$/, '')}...` : d || 'its moment has come';
}

// --- gates ---------------------------------------------------------------------------------------------------------

const _statuses = (p) => p?.statuses || p?.liveStatuses || [];
const _conds = (p) => new Set(_statuses(p).filter(s => s.kind === 'condition').map(s => s.apply));
/** Whether this creature's ability reaches others: in the battle and not fainted (the user's call, 2026-12-23: auras stop
 * when their Pokemon faints). Mirrors abilities.py's reaches_others. */
const _reaches = (p) => p?.status === 'participating' && !(Number(p.currentHP ?? p.currentHp ?? 1) <= 0);
const _hp = (p) => Number(p?.currentHP ?? p?.currentHp) || 0;
const _maxHp = (p) => Number(p?.maxHP ?? p?.maxHp) || 0;
const _types = (p) => [p?.type1, p?.type2, ...(p?.types || [])].filter(Boolean).map(t => String(t).toLowerCase());

/** Whole-map field plus tile zones under the creature's token (move-effects.js's fieldsAffecting, kept small here). */
function _fields(p, key) {
  const s = _session;
  if (!s) return [];
  const found = s[key] ? [s[key]] : [];
  const token = s.board?.tokens?.[p?.id];
  if (token && (token.z || 0) >= 0) {
    const covered = new Set(footprintCells(token.col, token.row, footprintForSize(p.size)).map(c => `${c.col},${c.row}`));
    for (const z of s[`${key}Zones`] || []) {
      if ((z.cells || []).some(c => covered.has(c)) && (z.height == null || (token.z || 0) <= z.height)) found.push(z);
    }
  }
  return found;
}

function _allyAdjacentTo(attacker, target) {
  const s = _session;
  const t = s?.board?.tokens?.[target?.id];
  if (!t) return null;
  return Object.values(s.participants || {}).some(p => {
    if (p.id === attacker.id || p.id === target.id || p.status !== 'participating') return false;
    if ((p.side || '') !== (attacker.side || '') || (s.battleType === 'pvp' && (p.owner || '') !== (attacker.owner || ''))) return false;
    const ft = creatureDistanceFt(s.board, p, target);
    return ft != null && ft <= 5;
  });
}

/** true / false, or null when it can't be judged here (needs a target that wasn't given, or a DM's call). */
export function gateHolds(p, gate, target = null) {
  const t = gate?.type;
  const frac = () => (_maxHp(p) ? _hp(p) / _maxHp(p) : 1);
  switch (t) {
    case 'any_of': return (gate.gates || []).some(g => gateHolds(p, g, target) === true);
    case 'not': { const r = gateHolds(p, gate.gate || {}, target); return r === null ? null : !r; }
    case 'self_hp_full': return _maxHp(p) > 0 && _hp(p) >= _maxHp(p);
    case 'self_hp_below': return frac() < gate.fraction;
    case 'self_hp_at_or_below': return frac() <= gate.fraction;
    case 'self_hp_at_or_above': return frac() >= gate.fraction;
    case 'self_status': return (gate.any || []).some(c => _conds(p).has(c));
    case 'self_negative_status': return [..._conds(p)].some(c => NEGATIVE.has(c));
    case 'self_weather_contains':
      if (weatherAbilitiesOff()) return false; // Air Lock / Cloud Nine
      // falls through
    case 'self_terrain_contains': {
      const names = _fields(p, t === 'self_weather_contains' ? 'weather' : 'terrain').map(f => String(f.name || '').toLowerCase());
      return (gate.any || []).some(k => names.some(n => n.includes(k.toLowerCase())));
    }
    case 'self_no_held_item': return !String(p?.item || '').trim();
    case 'self_types': return (gate.any || []).some(ty => _types(p).includes(ty.toLowerCase())); // Dark Native: "if it is also Dark type"
    case 'self_level_at_least': return (Number(p?.level) || 0) >= gate.n;
    case 'combat_round_at_most': return _session ? (Number(_session.round) || 1) <= gate.n : null;
    // Switched on and off from the creature's card (abilityGateToggles): Reality Weaver's "third eye is open".
    case 'dm_confirms': return !!_live(p)?.abilityGates?.[gate.text];
    // Plus / Minus: another creature on its side (any trainer's, in PvE) that's in the battle right now.
    case 'ally_has_ability': return _session ? Object.values(_session.participants || {}).some(o => o.id !== p.id
      && _reaches(o) && _allied(o, p) && abilityNamesOf(o).some(n => (gate.any || []).includes(n))) : null;
    default: break;
  }
  if (!target) return null;
  switch (t) {
    case 'target_status': return (gate.any || []).some(c => _conds(target).has(c));
    case 'target_types': return (gate.any || []).some(ty => _types(target).includes(ty.toLowerCase()));
    case 'target_shares_type': return _types(target).some(ty => _types(p).includes(ty));
    case 'target_level_below': return (Number(target.level) || 0) < gate.n;
    case 'target_level_at_least': return (Number(target.level) || 0) >= gate.n;
    case 'target_level_below_self': return (Number(target.level) || 0) < (Number(p.level) || 0);
    case 'ally_adjacent_to_target': return _allyAdjacentTo(p, target);
    default: return null;
  }
}

/** Air Lock / Cloud Nine: "while this Pokemon is in battle, weather-related abilities have no effect" -- the ability
 * name while one is in the battle, else null. Weather gates then never hold (abilities.py's weather_abilities_off). */
export function weatherAbilitiesOff() {
  for (const p of Object.values(_session?.participants || {})) {
    if (!_reaches(p)) continue;
    const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'suppress_weather_abilities' && (e.when?.type || 'passive') === 'passive');
    if (hit) return hit.ability;
  }
  return null;
}

/** Truant: "cannot use the same move in back to back rounds" -- { ability, moves: [the moves it used last round] },
 * or null (no Truant, or nothing used last round). */
export function repeatBlocked(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'no_repeat_move' && _gatesHold(p, e, null));
  if (!hit || !_session || !p?.id) return null;
  const last = (Number(_session.round) || 1) - 1;
  const moves = [...new Set((_session.log || [])
    .filter(e => e.type === 'move-used' && e.actorId === p.id && e.round === last && e.move).map(e => e.move))];
  return moves.length ? { ability: hit.ability, moves } : null;
}

const _gatesHold = (p, e, target) => (e.while || []).every(g => gateHolds(p, g, target) === true);
const _needsTarget = (e) => (e.while || []).some(function needs(g) {
  return /^(target_|ally_adjacent)/.test(g.type || '') || (g.gates || []).some(needs) || (g.gate ? needs(g.gate) : false);
});
const _isPassiveSelf = (e) => (e.when?.type || 'passive') === 'passive' && (e.target || 'self') === 'self';

// --- auras from allies -------------------------------------------------------------------------------------------------

/** [{ ability, effect, holder }] for the always-on `target: allies` effects of `kinds` that other creatures on p's side
 * give it: in the battle, within the effect's radius, its gates holding for the holder, and p matching its targetFilter
 * (Flower Veil: grass-types). Victory Star, Battery, Flower Gift, Flower Veil. */
function _allyAuras(p, kinds) {
  const me = _live(p);
  if (!_session || !me.id) return [];
  const out = [];
  for (const holder of Object.values(_session.participants || {})) {
    if (holder.id === me.id || !_reaches(holder) || !_allied(holder, me)) continue;
    for (const { ability, effect: e } of abilityEffectsOf(holder)) {
      if ((e.when?.type || 'passive') !== 'passive' || e.target !== 'allies' || !kinds.includes(e.kind)) continue;
      const types = e.targetFilter?.types;
      if (types && !types.some(t => _types(me).includes(String(t).toLowerCase()))) continue;
      if (e.radiusFt != null) {
        const ft = _feetBetween(holder, me);
        if (ft == null || ft > e.radiusFt) continue;
      }
      if (_gatesHold(holder, e, null)) out.push({ ability, effect: e, holder });
    }
  }
  return out;
}

const _SPEED_SCOPES = { speed: 'all', swim_speed: 'swimming', flying_speed: 'flying' };

/** The creature's own always-on speed effects whose gates hold (Chlorophyll, Swift Swim, Sand Rush, Slush Rush, Quick
 * Feet, Slow Start) as `stat: speed` statuses for move-effects.js's movementBudget -- `appliesTo` scopes Swift Swim to
 * swimming. Mirrors abilities.py's speed_statuses (the server's own budget). */
export function abilitySpeedStatuses(p) {
  const out = [];
  abilityEffectsOf(p).forEach(({ ability, effect: e }, i) => {
    if (!_isPassiveSelf(e) || e.kind !== 'stat' || !_SPEED_SCOPES[e.stat] || !_gatesHold(p, e, null)) return;
    if (typeof e.amount !== 'number' && typeof e.amount?.multiplier !== 'number') return;
    out.push({ id: `ability:${ability}:${i}`, moveName: ability, fromAbility: true, ends: [], kind: 'stat', stat: 'speed',
      amount: e.amount, appliesTo: _SPEED_SCOPES[e.stat] });
  });
  return out;
}

/** Save advantages that hold only against some conditions -- the saver's own (Early Bird: asleep, Wonder Skin: burned,
 * frozen...) and an aura it stands in (Comforting Presence: fear, any creature within 10ft). The save popup doesn't know
 * what a save is against, so these are hints for the roller: ["💡 Early Bird: advantage if this save is against asleep"]. */
export function saveConditionHints(saver) {
  const me = _live(saver);
  const out = [];
  const say = (label, e) => {
    const line = `💡 ${label}: ${e.roll} if this save is against ${(e.vsConditions || []).join(' / ')}`;
    if (!out.includes(line)) out.push(line);
  };
  for (const { ability, effect: e } of abilityEffectsOf(me)) {
    if (_isPassiveSelf(e) && e.kind === 'roll' && e.on === 'saving_throws' && e.vsConditions && _gatesHold(me, e, null)) say(ability, e);
  }
  for (const holder of Object.values(_session?.participants || {})) {
    if (!_reaches(holder)) continue;
    for (const { ability, effect: e } of abilityEffectsOf(holder)) {
      if ((e.when?.type || 'passive') !== 'passive' || e.kind !== 'roll' || e.on !== 'saving_throws' || !e.vsConditions) continue;
      if (e.target !== 'all' && !(e.target === 'allies' && holder.id !== me.id && _allied(holder, me))) continue;
      const ft = holder.id === me.id ? 0 : _feetBetween(holder, me);
      if (e.radiusFt != null && (ft == null || ft > e.radiusFt)) continue;
      if (_gatesHold(holder, e, null)) say(holder.id === me.id ? ability : `${holder.name}'s ${ability}`, e);
    }
  }
  return out;
}

/** Aroma Veil: "any ally within 15 feet of this Pokemon automatically passes any WIS save" -- "Aroma Veil (Florges)" when
 * an ally's ability passes this save of `saver`'s outright, else null. */
export function saveAutoPasses(saver, ability) {
  if (!ability) return null;
  const hit = _allyAuras(saver, ['auto_save']).find(({ effect: e }) => !e.ability || String(e.ability).toUpperCase() === String(ability).toUpperCase());
  return hit ? `${hit.ability} (${hit.holder.name})` : null;
}

/** Mystical Presence: "may use its Charisma modifier instead of the regular modifier for all saving throws" -- the save
 * modifier with the better of the two ability modifiers (proficiency stays the save's own). `base` is move-effects.js's
 * saveModifierFor. Returns { modifier, note }. */
export function saveModifierOverride(saver, ability, base) {
  if (base == null || !ability) return { modifier: base, note: '' };
  const hit = abilityEffectsOf(saver).find(({ effect: e }) => e.kind === 'save_ability_override' && _isPassiveSelf(e) && _gatesHold(saver, e, null));
  if (!hit) return { modifier: base, note: '' };
  const use = String(hit.effect.use || '').toLowerCase();
  const own = Number(saver?.[`${String(ability).toLowerCase()}Mod`]);
  const alt = Number(saver?.[`${use}Mod`]);
  if (!Number.isFinite(own) || !Number.isFinite(alt) || alt <= own) return { modifier: base, note: '' };
  return { modifier: base - own + alt, note: `${hit.ability}: uses its ${use.toUpperCase()} modifier (${alt >= 0 ? '+' : ''}${alt}) instead of ${String(ability).toUpperCase()}` };
}

/** Steadfast's effect (`when.type` save_failed, vsNegativeCondition) -- { ability, index, effect } or null. */
export function saveFailRescueEffect(p) {
  return abilityEffectsOf(p).find(({ effect: e }) => e.when?.type === 'save_failed' && e.kind === 'pass_save' && _gatesHold(p, e, null)) || null;
}

/** The DM-confirmed conditions on the creature's ability its card can switch on and off (Reality Weaver's "Jirachi's
 * third eye is open"): [{ ability, text, on }]. */
export function abilityGateToggles(c) {
  const me = _live(c);
  const out = [];
  const walk = (gates, ability) => (gates || []).forEach((g) => {
    if (g.type === 'dm_confirms' && g.text && !out.some(o => o.text === g.text)) out.push({ ability, text: g.text, on: !!me.abilityGates?.[g.text] });
    walk(g.gates, ability);
    if (g.gate) walk([g.gate], ability);
  });
  abilityEffectsOf(me).forEach(({ ability, effect: e }) => walk(e.while, ability));
  return out;
}

/** Fortune's Favor: "Luck Points equal to half their level. Every time they or their trainer, as long as this pokemon is
 * active, rolls a 1, they may spend a Luck Point to re-roll that die" -- { holder, ability, index, left } for `roller`'s
 * roll (its own ability, or a trainer's Pokemon in the battle), or null when there's none / none left. */
export function luckReroll(roller) {
  const me = _live(roller);
  if (!me?.id) return null;
  const holders = [me, ...(me.combatantType === 'trainer' ? Object.values(_session?.participants || {})
    .filter(p => _reaches(p) && p.combatantType === 'pokemon' && p.trainerId === me.id) : [])];
  for (const h of holders) {
    const hit = abilityEffectsOf(h).find(({ effect: e }) => e.kind === 'reroll_ones' && (e.when?.type || 'passive') === 'passive' && _gatesHold(h, e, null));
    if (!hit) continue;
    const left = Math.floor((Number(h.level) || 0) / 2) - (Number(h.abilityUses?.[`${hit.ability}:${hit.index}`]) || 0);
    if (left > 0) return { holder: h, ability: hit.ability, index: hit.index, left };
  }
  return null;
}

/** Reality Weaver: "as a reaction, it can force a reroll on any d20 roll made within this area" (60ft, while its third
 * eye is open) -- [{ holder, ability, index }] that could make `roller` roll again (reaction still free, in range). */
export function realityWeavers(roller) {
  const me = _live(roller);
  const out = [];
  for (const h of Object.values(_session?.participants || {})) {
    if (!_reaches(h) || h.reactionUsed) continue;
    for (const { ability, effect: e, index } of abilityEffectsOf(h)) {
      if (e.kind !== 'force_reroll' || (e.when?.type || 'passive') !== 'passive' || !_gatesHold(h, e, null)) continue;
      const ft = h.id === me.id ? 0 : _feetBetween(h, me);
      if (e.radiusFt != null && (ft == null || ft > e.radiusFt)) continue;
      out.push({ holder: h, ability, index });
    }
  }
  return out;
}

/** Abyssal Presence: "the area within 60 feet of this Pokemon is considered difficult terrain for creatures it chooses"
 * (its enemies) -- a (col, row) => true-if-slowed test for `mover`, or null when no such area touches it. Mirrors
 * abilities.py's presence_areas (the server's own movement cost). */
export function presenceSlowCheck(mover) {
  const me = _live(mover);
  const areas = [];
  for (const p of Object.values(_session?.participants || {})) {
    if (p.id === me.id || !_reaches(p)) continue;
    const tok = _session?.board?.tokens?.[p.id];
    if (!tok) continue;
    for (const { effect: e } of abilityEffectsOf(p)) {
      if (e.kind !== 'difficult_terrain' || (e.when?.type || 'passive') !== 'passive') continue;
      if (['chosen', 'enemies'].includes(e.target) && _allied(p, me)) continue;
      if (_gatesHold(p, e, null)) areas.push({ cells: footprintCells(tok.col, tok.row, footprintForSize(p.size)), ft: e.radiusFt || 0 });
    }
  }
  if (!areas.length) return null;
  return (col, row) => areas.some(a => Math.min(...a.cells.map(c => Math.max(Math.abs(c.col - col), Math.abs(c.row - row)))) * 5 <= a.ft);
}

/** Arena Trap / Shadow Tag: what keeps `pid` from being switched out -- { ability, holder } or null. Mirrors abilities.py's
 * switch_lock (the server refuses the switch the same way): only the holder's enemies, within its radius; Arena Trap's
 * grounded filter lets a flyer, a levitating creature or a raised token go. A move (U-turn...) still switches -- this is
 * for the card's ⇄ Switch button. */
export function switchLockOf(pid) {
  const me = _session?.participants?.[pid];
  if (!me) return null;
  for (const h of Object.values(_session.participants || {})) {
    if (h.id === pid || !_reaches(h)) continue;
    for (const { ability, effect: e } of abilityEffectsOf(h)) {
      if (e.kind !== 'condition' || e.apply !== 'switch_locked' || (e.when?.type || 'passive') !== 'passive') continue;
      if (e.target === 'enemies' && _allied(h, me)) continue;
      if (e.targetFilter?.grounded && !(isGrounded(me) && !((Number(_session.board?.tokens?.[pid]?.z) || 0) > 0))) continue;
      if (e.radiusFt != null) {
        const ft = _feetBetween(h, me);
        if (ft == null || ft > e.radiusFt) continue;
      }
      if (_gatesHold(h, e, null)) return { ability, holder: h };
    }
  }
  return null;
}

/** Negating Cone: a switched-on cone (the beholder's `negation_cone` status, facing where its token faces) that covers
 * `pid` -- "Negating Cone (Beholder)", else null. `casterId`'s own cone never counts ("the beholder's moves are not
 * affected"). Only non-normal moves are negated -- the caller checks the type. */
export function negatingConeOver(pid, casterId = null) {
  if (!pid || !_session?.board?.tokens) return null;
  for (const h of Object.values(_session.participants || {})) {
    if (!_reaches(h) || h.id === casterId || h.id === pid) continue;
    const st = _statuses(h).find(s => s.kind === 'condition' && s.apply === 'negation_cone');
    const tok = st && _session.board.tokens[h.id];
    if (!tok || !_session.board.tokens[pid]) continue;
    if (coneHits(_session, h.id, tok.facing || 0, Number(st.value) || 150).ids.includes(pid)) return `${st.moveName || 'Negating Cone'} (${h.name})`;
  }
  return null;
}

/** Winter Roots: "if an allied creature within 30 feet uses a move that would restore HP based on damage dealt, this
 * Pokemon restores HP equal to 50% of the healing its ally receives" -- [{ holder, ability, index, amount }] for `healed`
 * having just healed `healedHp` that way. */
export function allyDrainHealers(healed, healedHp) {
  const me = _live(healed);
  const out = [];
  for (const h of Object.values(_session?.participants || {})) {
    if (h.id === me.id || !_reaches(h) || !_allied(h, me)) continue;
    for (const { ability, effect: e, index } of abilityEffectsOf(h)) {
      if (e.when?.type !== 'ally_drain_heal' || e.kind !== 'heal' || !_gatesHold(h, e, null)) continue;
      const ft = _feetBetween(h, me);
      if (e.radiusFt != null && (ft == null || ft > e.radiusFt)) continue;
      const amount = Math.floor((Number(healedHp) || 0) * (Number(e.amount?.fractionOfAllyHealing) || 0));
      if (amount > 0) out.push({ holder: h, ability, index, amount });
    }
  }
  return out;
}

/** An ability save's DC: a number, or `{ score: 'CON' }` -- the holder's own score in that ability (the user's call,
 * 2026-12-22: 17 CON makes Frigid Aura DC 17). null when there's none (the table's). Mirrors abilities.py's save_dc. */
export function abilitySaveDc(holder, save) {
  const dc = save?.dc;
  if (dc && typeof dc === 'object' && dc.score) {
    const n = parseInt(_live(holder)?.[String(dc.score).toLowerCase()], 10);
    return Number.isFinite(n) ? n : null;
  }
  const n = dc == null ? NaN : Number(dc);
  return Number.isFinite(n) ? n : null;
}

/** Other creatures' auras with a save when `p` starts / ends its turn near them (`timing` 'start_of_turn' /
 * 'end_of_turn' -- Peace Aura, Freezing Aura, Time Warp): [{ holder, ability, save, dc, effects: [{ index, effect }] }],
 * one save per ability. The server leaves exactly these to the saver's screen (routes_combat's _ability_turn_auras). */
export function turnAuraSaves(p, timing) {
  const me = _live(p);
  const when = `creature_${timing === 'end_of_turn' ? 'end' : 'start'}_of_turn_within`;
  const out = [];
  for (const h of Object.values(_session?.participants || {})) {
    if (h.id === me.id || !_reaches(h)) continue;
    for (const { ability, effect: e, index } of abilityEffectsOf(h)) {
      if (e.when?.type !== when || !e.save || e.optional || e.chance) continue;
      if (!['condition', 'roll', 'stat', 'deal_damage'].includes(e.kind)) continue;
      const dc = abilitySaveDc(h, e.save);
      if (dc == null) continue;
      if (e.target === 'enemies' && _allied(h, me)) continue;
      if (e.target === 'allies' && !_allied(h, me)) continue;
      if (e.radiusFt != null) {
        const ft = _feetBetween(h, me);
        if (ft == null || ft > e.radiusFt) continue;
      }
      const wanted = e.targetFilter?.conditions;
      if (wanted && !_statuses(me).some(s => s.kind === 'condition' && wanted.includes(s.apply))) continue;
      if (!_gatesHold(h, e, null)) continue;
      let group = out.find(g => g.holder.id === h.id && g.ability === ability);
      if (!group) out.push(group = { holder: h, ability, save: e.save, dc, effects: [] });
      group.effects.push({ index, effect: e });
    }
  }
  return out;
}

/** Extra melee reach from the creature's ability (Long Reach: +5ft on melee attacks), for move-range.js's moveReachFt. */
export function abilityReachFt(p) {
  return abilityEffectsOf(p).reduce((sum, { effect: e }) => sum
    + (_isPassiveSelf(e) && e.kind === 'stat' && e.stat === 'reach' && typeof e.amount === 'number' && _gatesHold(p, e, null) ? e.amount : 0), 0);
}

/** The conditions whose penalties the creature's ability waives (Guts: burned and poisoned -- no disadvantage, no reduced
 * damage; their turn damage still lands). move-effects.js's roll-mode reader skips them. */
export function ignoredConditionPenalties(p) {
  const out = new Set();
  for (const { effect: e } of abilityEffectsOf(p)) {
    if (e.kind === 'ignore_condition_penalties' && _isPassiveSelf(e) && _gatesHold(p, e, null)) (e.conditions || []).forEach(c => out.add(c));
  }
  if (sightDisadvantageIgnored(p)) out.add('blinded'); // Keen Eye: a blinded attack roll has no disadvantage
  return out;
}

/** Keen Eye: "ignores disadvantage when it relates to sight" -- being blinded, attacking something invisible. The ability
 * name, or null. */
export function sightDisadvantageIgnored(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'ignore_disadvantage' && e.source === 'sight' && _isPassiveSelf(e) && _gatesHold(p, e, null));
  return hit ? hit.ability : null;
}

/** Unaware: "when it attacks, it ignores any stat boosts the opponent has been affected with after the start of battle --
 * boosts to AC or saving throws the Pokemon has to make included". The ability name, or null. */
export function ignoresTargetBoosts(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'ignore_target_stat_changes' && _isPassiveSelf(e) && _gatesHold(p, e, null));
  return hit ? hit.ability : null;
}

/** Skill Link: "combo moves that hit more than once after the same attack roll are guaranteed to hit at least twice" --
 * { ability, min } or null. */
export function multiHitMinimum(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'multi_hit_minimum' && _isPassiveSelf(e) && _gatesHold(p, e, null));
  return hit ? { ability: hit.ability, min: hit.effect.min || 2 } : null;
}

/** Pure Waters: "damaging water moves used by other creatures within 50ft of this Pokemon have their secondary effects
 * removed" -- "Pure Waters (Holder)" when the attacker's move loses its effects, else null. (Its 20% more damage is the
 * server's damage aura.) */
export function secondaryEffectsSuppressed(attacker, moveType, damaging) {
  if (!attacker || !damaging || !_session) return null;
  const me = _live(attacker);
  for (const holder of Object.values(_session.participants || {})) {
    if (!_reaches(holder) || holder.id === me.id) continue;
    for (const { ability, effect: e } of abilityEffectsOf(holder)) {
      if (e.kind !== 'suppress_secondary_effects' || (e.when?.type || 'passive') !== 'passive') continue;
      const types = e.filter?.moveTypes;
      if (types && !types.map(t => t.toLowerCase()).includes(String(moveType || '').toLowerCase())) continue;
      const ft = _feetBetween(holder, me);
      if (e.radiusFt != null && (ft == null || ft > e.radiusFt)) continue;
      if (_gatesHold(holder, e, null)) return `${ability} (${holder.name})`;
    }
  }
  return null;
}

/** What an ability does to a move's action cost. `bonus` = the move is a bonus action by itself; `healing` = a healing or
 * draining move (Triage). Its own Grassy Surge / Imposter / Mercury's Blessing / Triage make the move a bonus action;
 * Dazzling / Queen Majesty -- held by anyone in the battle who can see (not blinded) -- make a bonus action a standard
 * action. Returns { bonus, ability, note } or null when nothing changes. */
export function abilityActionCost(combatant, moveName, { bonus = false, healing = false } = {}) {
  if (!combatant) return null;
  const live = _session?.participants?.[combatant.id];
  const p = live ? { ...live, ...combatant } : combatant;
  if (!bonus) {
    for (const { ability, effect: e } of abilityEffectsOf(p)) {
      if (e.kind !== 'action_cost_override' || !_isPassiveSelf(e) || !/bonus/i.test(e.to || '')) continue;
      const f = e.filter || {};
      if (f.moves && !f.moves.includes(moveName)) continue;
      if (f.healing && !healing) continue;
      if (_gatesHold(p, e, null)) return { bonus: true, ability, note: `${ability}: a bonus action` };
    }
    return null;
  }
  for (const holder of Object.values(_session?.participants || {})) {
    if (!_reaches(holder) || _conds(holder).has('blinded')) continue;
    for (const { ability, effect: e } of abilityEffectsOf(holder)) {
      if (e.kind !== 'action_cost_override' || e.target !== 'all' || (e.when?.type || 'passive') !== 'passive') continue;
      if (e.from && !/bonus/i.test(e.from)) continue;
      if (_gatesHold(holder, e, null)) {
        return { bonus: false, ability, note: `${holder.id === p.id ? ability : `${holder.name}'s ${ability}`}: an action, not a bonus action` };
      }
    }
  }
  return null;
}

// --- virtual statuses --------------------------------------------------------------------------------------------------

const _ROLL_ON = new Set(['attack_rolls', 'attacks_against', 'saving_throws', 'saves_against_its_moves']);

/** The creature's always-on, move-independent ability bonuses as `stat`/`roll` status objects (see the header).
 * With `target`, effects gated on the target (Pack Tactics, Prey Stalker) are included too. */
export function abilityStatuses(p, target = null) {
  const out = [];
  abilityEffectsOf(p).forEach(({ ability, effect: e }, i) => {
    if (!_isPassiveSelf(e) || e.filter) return;
    if (_needsTarget(e) && !target) return;
    if (!_gatesHold(p, e, target)) return;
    const base = { id: `ability:${ability}:${i}`, moveName: ability, fromAbility: true, ends: [] };
    if (e.kind === 'stat' && typeof e.amount === 'number' && ['ac', 'crit', 'str', 'dex', 'con', 'int', 'wis', 'cha', 'attack_rolls'].includes(e.stat)) {
      out.push({ ...base, kind: 'stat', stat: e.stat, amount: e.amount });
    } else if (e.kind === 'crit_range') {
      out.push({ ...base, kind: 'stat', stat: 'crit', amount: e.amount });
    } else if (e.kind === 'attack_bonus') {
      out.push({ ...base, kind: 'stat', stat: 'attack_rolls', amount: e.amount });
    } else if (e.kind === 'roll' && _ROLL_ON.has(e.on) && !e.vsConditions && !e.vsAreaMoves) {
      out.push({ ...base, kind: 'roll', roll: e.roll, on: e.on, ...(e.ability ? { ability: e.ability } : {}) });
    }
  });
  // What allies' auras give it: Victory Star's +1 to attack rolls, Flower Veil's advantage on saves (grass-types).
  _allyAuras(p, ['attack_bonus', 'roll']).forEach(({ ability, effect: e, holder }, i) => {
    const base = { id: `aura:${holder.id}:${ability}:${i}`, moveName: `${ability} (${holder.name})`, fromAbility: true, ends: [] };
    if (e.kind === 'attack_bonus' && typeof e.amount === 'number') out.push({ ...base, kind: 'stat', stat: 'attack_rolls', amount: e.amount });
    else if (e.kind === 'roll' && _ROLL_ON.has(e.on) && !e.vsConditions) out.push({ ...base, kind: 'roll', roll: e.roll, on: e.on });
  });
  return out;
}

// --- one move ----------------------------------------------------------------------------------------------------------

const _amount = (v, p) => (v === 'proficiency' ? Number(p?.proficiency) || 0 : v === 'level' ? Number(p?.level) || 0 : Number(v) || 0);

/** Does the effect's `filter` match this move? info = { type, damaging, melee, soundBased, attackRoll, vpCost, ownType,
 * recoil, negativeCondition }. A filter needing the target (superEffective) doesn't match here. */
function _filterOk(f, move, info) {
  if (!f) return true;
  const name = String(move.name || '');
  if (f.moveTypes && !f.moveTypes.map(t => t.toLowerCase()).includes(String(info.type || '').toLowerCase())) return false;
  if (f.damaging && !info.damaging) return false;
  if (f.melee && !info.melee) return false;
  if (f.moves && !f.moves.includes(name)) return false;
  if (f.nameMatch && !f.nameMatch.some(s => name.toLowerCase().includes(s.toLowerCase()))) return false;
  if (f.soundBased && !info.soundBased) return false;
  if (f.attackRoll && !info.attackRoll) return false;
  if (f.maxVpCost != null && !(Number(info.vpCost) <= f.maxVpCost)) return false;
  if (f.ownType && !info.ownType) return false;
  if (f.recoil && !info.recoil) return false;
  if (f.negativeCondition && !info.negativeCondition) return false;
  if (f.firstUseInEncounter && !info.firstUse) return false;
  if (f.superEffective || f.vulnerable || f.healing || f.slashing) return false;
  return true;
}

/** Dice for a level-scaled extra (Solvent Tail: { "5": "1d6", "10": "2d6" }). */
function _scaledDice(e, level) {
  let dice = e.extraDice;
  for (const [lvl, d] of Object.entries(e.scaling || {})) if (typeof d === 'string' && level >= Number(lvl)) dice = d;
  return dice;
}

/**
 * What the creature's ability does to one move. `move` is one of the move list's moves ({name, type, moveStat, vpCost, ...});
 * `info` = { damaging, melee, soundBased, attackRoll, recoil, negativeCondition } (the caller knows the move flags).
 * Returns { type, extraTypes, attack, damageFlat, diceMultiplier, extraDice: [], stabMultiplier, vpMultiplier, dcBonus,
 *           atkParts, dmgParts, notes }.
 */
export function moveAbilityMods(combatant, move, info = {}) {
  // combat.js's local combatant lacks some session fields (owner, side) -- fill them from the live record.
  const live = _session?.participants?.[combatant?.id];
  const p = live ? { ...live, ...combatant } : combatant;
  const mods = { type: move.type, extraTypes: [], attack: 0, damageFlat: 0, diceMultiplier: 1, diceMultiplierFrom: [], extraDice: [],
    stabMultiplier: 1, vpMultiplier: 1, dcBonus: 0, atkParts: [], dmgParts: [], notes: [] };
  const effs = abilityEffectsOf(p).filter(({ effect: e }) => _isPassiveSelf(e) && !_needsTarget(e) && _gatesHold(p, e, null));
  const ownTypes = () => [..._types(p), ...mods.extraTypes.map(t => t.toLowerCase())];
  // Curiosity: not used yet this battle (the popup runs before this use is logged as 'move-used').
  const firstUse = !!p?.id && !(_session?.log || []).some(e => e.type === 'move-used' && e.actorId === p.id && e.move === move.name);
  const ctx = () => ({ ...info, firstUse, type: mods.type, vpCost: move.vpCost, ownType: ownTypes().includes(String(mods.type || '').toLowerCase()) });

  // The move's type first (Pixilate, Normalize, Liquid Voice...): every other filter reads the final type.
  for (const { ability, effect: e } of effs) {
    if (e.kind !== 'move_type_override' || !e.to || e.to === 'chosen') continue;
    if (e.from && String(e.from).toLowerCase() !== String(mods.type || '').toLowerCase()) continue;
    if (!_filterOk(e.filter, move, ctx())) continue;
    if (mods.type !== e.to) mods.notes.push(`${ability}: counts as ${e.to}-type`);
    mods.type = e.to;
  }
  for (const { effect: e } of effs) if (e.kind === 'type_proficiency') mods.extraTypes.push(...(e.moveTypes || []));

  for (const { ability, effect: e } of effs) {
    if (!_filterOk(e.filter, move, ctx())) continue;
    switch (e.kind) {
      case 'attack_bonus':
        if (!e.filter) break; // move-independent -- already a virtual status (abilityStatuses)
        mods.attack += _amount(e.amount, p);
        mods.atkParts.push(`${ability} +${_amount(e.amount, p)}`);
        break;
      case 'damage_mod':
        if (!info.damaging) break;
        if (e.flatBonus != null) { const v = _amount(e.flatBonus, p); mods.damageFlat += v; mods.dmgParts.push(`${ability} ${v >= 0 ? '+' : ''}${v}`); }
        // Blaze's "50% more dice": rolled on its own (abilityExtraDice), the move's own dice stay as they are.
        if (e.diceMultiplier) { mods.diceMultiplier *= e.diceMultiplier; mods.diceMultiplierFrom.push(ability); }
        if (e.extraDice) { const d = _scaledDice(e, Number(p?.level) || 1); mods.extraDice.push(d); mods.dmgParts.push(`${ability} +${d}${e.damageType ? ` ${e.damageType}` : ''}`); }
        if (e.totalMultiplier && itemData(ability)) mods.notes.push(`${ability}: ×${e.totalMultiplier} damage, added when it lands`);
        else if (e.totalMultiplier) mods.notes.push(`${ability}: ${e.totalMultiplier === 0.5 ? 'halve' : `×${e.totalMultiplier}`} the total damage`);
        if (e.rerollKeep) mods.notes.push(`${ability}: roll the damage twice and keep ${e.rerollKeep === 'higher' ? 'the higher' : 'either'} total`);
        break;
      case 'stab_mod':
        if (e.grant) break; // Tough Claws -- computeMoveData already handles it
        if (e.multiplier) { mods.stabMultiplier *= e.multiplier; mods.dmgParts.push(`${ability} STAB ×${e.multiplier}`); }
        break;
      case 'vp_cost_mod':
        if (e.multiplier) { mods.vpMultiplier *= e.multiplier; mods.notes.push(`${ability}: costs ×${e.multiplier} VP`); }
        break;
      case 'save_dc_bonus':
        mods.dcBonus += _amount(e.amount, p);
        break;
      case 'crit_dice_multiplier':
        mods.notes.push(`${ability}: on a critical hit, triple the dice instead of doubling`);
        break;
      default: break;
    }
  }
  // Allies' damage auras: Battery doubles the dice of its allies' electric moves, Flower Gift adds their own proficiency.
  if (info.damaging) {
    for (const { ability, effect: e, holder } of _allyAuras(p, ['damage_mod'])) {
      if (!_filterOk(e.filter, move, ctx())) continue;
      const who = `${ability} (${holder.name})`;
      if (e.flatBonus != null) { const v = _amount(e.flatBonus, p); mods.damageFlat += v; mods.dmgParts.push(`${who} ${v >= 0 ? '+' : ''}${v}`); }
      if (e.diceMultiplier) { mods.diceMultiplier *= e.diceMultiplier; mods.diceMultiplierFrom.push(who); }
    }
  }
  return mods;
}

/** The extra dice a dice multiplier adds (Blaze/Torrent/Overgrow/Swarm's ×1.5 -> half the dice again), never rounded:
 * 2d8 -> "1d8", 4d6 -> "2d6", 1d6 -> "1d3", 3d6 -> "1d6 + 1d3" -- a half die is the same die rolled and halved, rounded
 * up (a d6 read 1-2 = 1, 3-4 = 2, 5-6 = 3). Every dice term counts ("2d6 + 1d4" -> "1d6 + 1d2"). Returns
 * { dice, hint } (hint explains any half die), or null when there's nothing to add. */
export function abilityExtraDice(dice, multiplier) {
  const extra = multiplier - 1;
  if (!(extra > 0)) return null;
  const parts = [];
  const halves = new Set();
  String(dice || '').replace(/(\d+)d(\d+)/gi, (_, n, x) => {
    const want = parseInt(n, 10) * extra;
    const whole = Math.floor(want + 1e-9);
    if (whole) parts.push(`${whole}d${x}`);
    if (want - whole > 1e-9) { parts.push(`1d${Math.ceil(parseInt(x, 10) / 2)}`); halves.add(Number(x)); }
    return '';
  });
  if (!parts.length) return null;
  // A real die (d8 halved is a d4) needs no explaining -- only a d2 / d3 / d5.
  const hint = [...halves].filter(x => ![4, 6, 8, 10, 12, 20].includes(Math.ceil(x / 2)))
    .map(x => `1d${Math.ceil(x / 2)}: roll a d${x} and halve it, rounding up`).join('; ');
  return { dice: parts.join(' + '), hint };
}

// --- one move against one target ------------------------------------------------------------------------------------

/** Damage that depends on who's hit -- the attacker's target-gated damage_mods (Merciless, Rivalry, Magnet Pull, Toxic
 * Surge, Honorable, Prey Stalker, Solvent Tail) -- plus the defender's crit/reroll reminders. `typeMultiplier` (if
 * known) lets superEffective filters match. Returns { flat, notes } -- `flat` is added to the damage total. */
export function targetAbilityDamage(attacker, target, move, { type, damaging = true, melee = false, typeMultiplier = null } = {}) {
  const out = { flat: 0, notes: [] };
  if (!attacker || !target || !move) return out;
  for (const { ability, effect: e } of abilityEffectsOf(attacker)) {
    if (e.kind !== 'damage_mod' || !_isPassiveSelf(e)) continue;
    const f = e.filter || {};
    const needsTarget = _needsTarget(e) || f.superEffective;
    if (!needsTarget) continue; // already in the move popup's numbers
    if (!_gatesHold(attacker, e, target)) continue;
    if (f.superEffective && !(typeMultiplier > 1)) continue;
    if (f.damaging && !damaging) continue;
    if (f.melee && !melee) continue;
    if (f.moveTypes && !f.moveTypes.map(t => t.toLowerCase()).includes(String(type || '').toLowerCase())) continue;
    if (e.flatBonus != null) { const v = _amount(e.flatBonus, attacker); out.flat += v; out.notes.push(`${ability}: ${v >= 0 ? '+' : ''}${v} damage (added)`); }
    if (e.diceMultiplier) out.notes.push(`${ability}: roll ${Math.round((e.diceMultiplier - 1) * 100)}% more dice on their own and add them (a half die: roll it and halve, rounding up)`);
    if (e.extraDice) out.notes.push(`${ability}: add ${_scaledDice(e, Number(attacker.level) || 1)}${e.damageType ? ` ${e.damageType}` : ''} to the damage roll`);
    if (e.totalMultiplier) out.notes.push(`${ability}: ${e.totalMultiplier === 0.5 ? 'halve' : `×${e.totalMultiplier}`} the total damage`);
    if (e.rerollKeep) out.notes.push(`${ability}: roll the damage twice and keep the ${e.rerollKeep === 'higher' ? 'higher' : 'better'} total`);
  }
  for (const { ability, effect: e } of abilityEffectsOf(target)) {
    if (!_isPassiveSelf(e) || !_gatesHold(target, e, null)) continue;
    if (e.kind === 'immunity' && e.critDamage) out.notes.push(`${target.name}'s ${ability}: a critical hit does no extra damage -- roll the normal dice`);
    if (e.kind === 'damage_taken_mod' && e.filter?.crit && e.maxDamage) out.notes.push(`${target.name}'s ${ability}: a critical hit against it deals maximum damage`);
    if (e.kind === 'damage_taken_mod' && e.rerollKeep === 'lower' && typeMultiplier > 1) out.notes.push(`${target.name}'s ${ability}: roll the damage twice and use the lower result`);
  }
  return out;
}

/** Magic Guard: a save-for-half move does nothing to this creature on a passed save. Returns the ability name or null. */
export function noDamageOnPassedSave(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'damage_taken_mod' && e.filter?.saveForHalf && e.multiplier === 0
    && _isPassiveSelf(e) && _gatesHold(p, e, null));
  return hit ? hit.ability : null;
}
