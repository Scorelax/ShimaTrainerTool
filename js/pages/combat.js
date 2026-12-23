// Combat Page — Full encounter tracker with initiative, status effects, and move integration

import { viewerSeesEverything } from '../utils/combat-visibility.js';
import { abilitiesOf, allCachedPokemon, currentHP, currentVP, displayName, knownMoveNames, pokemonKey } from '../utils/owned-pokemon.js';
import { PokemonAPI, TrainerAPI, CombatAPI } from '../api.js';
import { showToast } from '../utils/notifications.js';
import { getMoveTypeColor, getTextColorForBackground, parseDamageDice, computeMoveData } from '../utils/pokemon-types.js';
import { showMovePopup, playBattleAnimationFloating } from '../utils/move-popup.js';
import { spriteMediaHtml } from '../utils/sprite-media.js';
import { preloadBattleAnimation } from '../utils/battle-animation.js';
import { multiplyDiceString, addDiceString, terrainDamageNote, weatherMoveType, itemMoveType, weatherRequirementUnmet, roundRequirementUnmet, selfRequirementUnmet, zoneRuleActive, isMeleeMoveRow, tierAt } from '../utils/move-effects.js';
import { heldNames, heldBerriesOf, setAbilityData, moveAbilityMods, activatedAbilityEffects, abilityExtraDice, abilityActionCost, abilityGateToggles, negatingConeOver, abilityEffectsOf, eatableItemsOf, itemData } from '../utils/ability-mods.js';
import { scaledMaxCharges } from '../utils/move-charges.js';
import { showCombatConfirm, showCombatAlert, showCombatPrompt } from '../utils/combat-alert.js';
import { beginMove, commitMove } from '../utils/move-commit.js';
import { addItem, currentAC as trainerCurrentAC, currentHP as trainerCurrentHP, currentVP as trainerCurrentVP, emptyTrainer, loadTrainer, storeTrainer } from '../utils/trainer-data.js';
import { abilityList, nameList, skillLists, speedsText } from '../utils/battle-lists.js';
import { itemHeadHtml, itemPictureHtml, showItemHead } from '../utils/item-info.js';

// Holds a reference to the live battle state so inventory/heal functions stay in sync
let _battleState = null;

// Per-card render options (see renderCombatCard's own options param) that every internal
// re-render needs to keep reusing -- set once by attachBattleListeners, refreshable in between
// full attach cycles via setBattleCardOptions (e.g. combat-wip.js's shared view needs a card's
// React-eligibility to stay current across SSE pushes without re-running the whole attach).
let _battleCardOptions = {};

export function setBattleCardOptions(options) {
  _battleCardOptions = options || {};
}

// Module-level move cache — parsed once, reused everywhere
let _moves = null;
let _moveMap = null; // Map<name, moveData> for O(1) lookups

/** True for a move whose action cost is a bonus action ("1 bonus action", ...). One per round per combatant. With the
 * combatant `c`, its ability's say counts too (_abilityActionCost): Triage / Grassy Surge make one a bonus action,
 * Dazzling / Queen Majesty make a bonus action a standard one. */
function _isBonusActionMove(moveName, c = null) {
  const base = /bonus action/i.test(_moveMap?.get(moveName)?.action || '');
  const cost = c ? _abilityActionCost(c, moveName, base) : null;
  return cost ? cost.bonus : base;
}

/** ability-mods.js's abilityActionCost for this move -- { bonus, ability, note } or null (no ability changes it). */
function _abilityActionCost(c, moveName, base) {
  const cats = moveCategoriesFor(moveName);
  const healing = cats.some(x => ['heal', 'heal_self', 'self_heal', 'drain', 'heal_target_or_aoe', 'self_potential_heal', 'potential_heal'].includes(x));
  return abilityActionCost(c, moveName, { bonus: base, healing });
}

// Move-name -> category tags (see pi-server/docs/DnD_moves_categorized_draft.json
// and routes_combat.py's list-move-categories action) -- the user's own manual
// pass over each move's actual effect (damage/save/heal/drain/crit-range/...),
// used here just to route a move's post-use flow to the right popup ('trigger_saving_throw',
// 'reactive_save', 'guaranteed_hit', multi_hit_*, see showCombatMoveDetails). null until loaded;
// a move with no entry (not yet categorized, or the fetch hasn't resolved yet)
// just falls through to the existing attack-roll flow, same as before this
// existed -- never a reason to block using a move.
let _moveCategories = null;
let _moveCategoriesLoading = false;
// Move-name -> structured effects (same response as the categories; schema in
// pi-server/docs/move-effects-schema.md). {} until loaded, and for a move with no
// entry -- callers treat "no effects" as "nothing to offer", never an error.
let _moveEffects = {};
// Move-name -> top-level flags that aren't shaped like an `effects` entry at
// all (see routes_combat.py's own list-move-categories docstring) -- so far
// just Feint's own `negatesProtectBlock`. {} until loaded, same
// miss-means-nothing convention as _moveEffects.
let _moveFlags = {};

// The data file's tags may still carry the manual-review decoration ("--TRIGGER
// SAVING THROW--", "-- POTENTIAL DAMAGE INCREASE--", ...) that marked the user's
// own suggestions apart from the original snake_case ones. Normalized here, at
// the one place tags enter the client, to that original style so every check
// below is a plain snake_case string no matter how the file spells it -- and
// so stray spacing/casing typos in the data can't silently break a lookup.
function _normalizeTag(tag) {
  return String(tag).trim().replace(/^[\s-]+|[\s-]+$/g, '').toLowerCase().replace(/\s+/g, '_');
}

function loadMoveCategories() {
  if (_moveCategories || _moveCategoriesLoading) return;
  _moveCategoriesLoading = true;
  CombatAPI.listMoveCategories().then(result => {
    if (result.status !== 'success') return;
    const normalized = {};
    for (const [name, tags] of Object.entries(result.categories || {})) {
      normalized[name] = [...new Set((tags || []).map(_normalizeTag))];
    }
    _moveCategories = normalized;
    _moveEffects = result.effects || {};
    _moveFlags = result.flags || {};
    setAbilityData(result.abilities || {}, result.abilityTexts || {}, result.items || {}); // the shared battle's ability engine (ability-mods.js)
    // A card drawn before this arrived knew no move's flags (a charged move's free release, Outrage's rampage round):
    // the shared battle draws it again (combat-wip.js).
    window.dispatchEvent(new CustomEvent('app:move-data-loaded'));
  }).catch(() => {}).finally(() => { _moveCategoriesLoading = false; });
}

export function moveCategoriesFor(moveName) {
  return _moveCategories?.[moveName] || [];
}

/** The structured effects for `moveName` -- [{kind, apply|stat|roll, when,
 * target?, ends?, choice?, note?}, ...] (see move-effects-schema.md), [] when the
 * move has none (or the data hasn't loaded yet). */
export function moveEffectsFor(moveName) {
  return _moveEffects[moveName] || [];
}

/** Top-level flags for `moveName` that don't fit the `effects` shape (see
 * routes_combat.py's own list-move-categories docstring) -- {} for a move
 * with none, same miss-is-nothing convention as moveEffectsFor. */
export function moveFlagsFor(moveName) {
  return _moveFlags[moveName] || {};
}

/** The raw move row [name, type, modifier, actionType, vpCost, duration,
 * range, desc, higherLevels] for `name`, or undefined if the moves dataset
 * hasn't loaded yet or the name isn't found -- for callers outside this
 * file that need a move's own data (see save-picker.js's reactive-save
 * auto-detect, which needs the attacking move's `modifier` field to
 * compute the attacker's DC via pokemon-types.js's computeMoveDC). */
export function findMoveRow(name) {
  return _moveMap?.get(name);
}

// Module-level items DB cache — held items don't change during combat, so parse once
let _itemsCache = null;

// Holds the bench pokemon selected for a switch-in initiative roll
let _switchTargetPokemon = null;
function getCachedItems() {
  if (!_itemsCache) _itemsCache = JSON.parse(sessionStorage.getItem('items') || '[]');
  return _itemsCache;
}

// ============================================================================
// GAME HELPERS
// ============================================================================

/** True if the combatant has the named ability (case-insensitive) -- its `abilities` list (battle-lists.js). */
function hasAbility(combatant, abilityName) {
  const target = abilityName.toLowerCase();
  return abilityList(combatant?.abilities).some(a => a.name.toLowerCase() === target);
}

function computeProficiency(level) {
  if (level >= 17) return 6;
  if (level >= 13) return 5;
  if (level >= 9)  return 4;
  if (level >= 5)  return 3;
  return 2;
}

function formatMod(val) {
  return val >= 0 ? `+${val}` : `${val}`;
}

// ============================================================================
// MOVE / RECHARGE HELPERS
// ============================================================================

/** The move list read again (a custom move the DM just made is on it now). */
export function refreshCombatMoves() {
  _moves = null;
  loadCombatMoves();
}

function loadCombatMoves() {
  if (_moves) return;
  const rawMovesData = sessionStorage.getItem('moves');
  if (!rawMovesData) return;
  try {
    // The move list is plain JSON from the Pi. A line break inside a text becomes a space -- they used to be cut out of
    // the JSON text, which glued words ("at\nlevel" -> "atlevel": Milk Drink lost its level-5 tier) and would have
    // broken the whole list on a quote mark.
    _moves = JSON.parse(rawMovesData).map(move => Object.fromEntries(Object.entries(move)
      .map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\s*[\r\n]+\s*/g, ' ').trim() : v])));
    _moveMap = new Map(_moves.map(m => [m.name, m]));
  } catch (e) {
    console.error('Failed to parse moves data:', e);
  }
}

/**
 * Parse the action type string for recharge info.
 * e.g. "1 action, recharge (short rest)" → { maxCharges: 1, type: 'SR' }
 *      "1 action, 2 charges, recharge (short rest)" → { maxCharges: 2, type: 'SR' }
 *      "1 action, recharge (long rest)" → { maxCharges: 1, type: 'LR' }
 *      "1 action, recharge (5-6)" → { maxCharges: 1, type: 'DICE', range: '5-6' }
 * Returns null if no recharge.
 */
function parseRecharge(actionType) {
  if (!actionType) return null;
  const lower = actionType.toLowerCase();
  if (!lower.includes('recharge')) return null;

  const rechargeMatch = lower.match(/recharge\s*\(([^)]+)\)/);
  if (!rechargeMatch) return null;

  const rechargeText = rechargeMatch[1].trim();

  // Dice-roll recharge: "5-6", "4-6", "3-6", etc.
  if (/^\d+-\d+$/.test(rechargeText)) {
    return { maxCharges: 1, type: 'DICE', range: rechargeText };
  }

  const type = rechargeText.includes('long') ? 'LR' : 'SR';

  // Look for explicit charge count anywhere in the action type string
  const chargeMatch = actionType.match(/(\d+)\s+charges?/i);
  const maxCharges = chargeMatch ? parseInt(chargeMatch[1]) : 1;

  return { maxCharges, type };
}

/**
 * The move charges to save on the Pokemon (its `moveCharges`: { "Flame Wheel": { chargesLeft: 1, type: 'SR' } }).
 * Only SR/LR moves — DICE-type recharge moves are combat-only and not persisted.
 * Exported so combat-wip.js can persist a recharge-locked move's spent state through to
 * the DB itself (see its own _persistRechargeStates) -- this app's only OTHER place that
 * does this is endCombat below, which is legacy-combat-only (fires off its own End
 * Combat button).
 */
export function persistedMoveCharges(rechargeStates) {
  return Object.fromEntries(Object.entries(rechargeStates)
    .filter(([, s]) => s.type !== 'DICE')
    .map(([name, s]) => [name, { chargesLeft: s.chargesLeft, type: s.type }]));
}

/**
 * After allMoves is loaded, fill in any missing recharge states for pokemon combatants.
 * Called at the start of the battle phase.
 */
function initializeRechargeStates(state) {
  if (!_moves) return;
  state.combatants.forEach(c => {
    if (c.type !== 'pokemon') return;
    if (!c.rechargeStates) c.rechargeStates = {};
    c.moves.forEach(moveName => {
      if (c.rechargeStates[moveName] !== undefined) return;
      const moveData = _moveMap.get(moveName);
      if (!moveData) return;
      const recharge = parseRecharge(moveData.action || '');
      if (!recharge) return;
      if (recharge.type === 'DICE') {
        c.rechargeStates[moveName] = { chargesLeft: 1, maxCharges: 1, type: 'DICE', range: recharge.range };
      } else {
        const max = scaledMaxCharges(moveName, recharge.maxCharges, c.level);
        c.rechargeStates[moveName] = { chargesLeft: max, maxCharges: max, type: recharge.type };
      }
    });
  });
  saveCombatState(state);
}

// ============================================================================
// COMBATANT BUILDERS
// ============================================================================

export function buildTrainerCombatant() {
  const trainerData = loadTrainer();
  const stats = trainerData.stats, mods = trainerData.modifiers;
  const level = parseInt(trainerData.level) || 1;
  const str = parseInt(stats.strength) || 10;
  const dex = parseInt(stats.dexterity) || 10;
  const con = parseInt(stats.constitution) || 10;
  const int_ = parseInt(stats.intelligence) || 10;
  const wis = parseInt(stats.wisdom) || 10;
  const cha = parseInt(stats.charisma) || 10;
  const modOf = (v, score) => (Number.isFinite(parseInt(v)) ? parseInt(v) : Math.floor((score - 10) / 2));
  const strMod = modOf(mods.strength, str);
  const dexMod = modOf(mods.dexterity, dex);
  const conMod = modOf(mods.constitution, con);
  const intMod = modOf(mods.intelligence, int_);
  const wisMod = modOf(mods.wisdom, wis);
  const chaMod = modOf(mods.charisma, cha);
  const maxHp = parseInt(trainerData.combat.maxHP) || 0;
  const maxVp = parseInt(trainerData.combat.maxVP) || 0;
  const currentHp = parseInt(trainerCurrentHP(trainerData)) || 0;
  const currentVp = parseInt(trainerCurrentVP(trainerData)) || 0;
  const ac = parseInt(trainerCurrentAC(trainerData)) || 10;
  const baseAc = parseInt(trainerData.combat.ac) || 10;
  // Single walking speed -- trainers have no other movement types (combat.walkingSpeed, trainers.py). 30ft is the
  // standard humanoid default when none is recorded, matching every other stat default above.
  const walkingSpeed = parseInt(trainerData.combat.walkingSpeed) || 30;
  const speeds = [{ type: 'Walking', ft: walkingSpeed }];

  return {
    id: 'trainer', type: 'trainer', entityKey: 'trainerData',
    name: trainerData.name || 'Trainer',
    image: trainerData.image || 'assets/Pokeball-small.png',
    level, initiativeScore: dexMod, initiativeRoll: 0, initiativeBonus: 0, initiativeTotal: dexMod,
    ac, baseAc, critMod: 0, maxHp, currentHp, maxVp, currentVp,
    proficiency: parseInt(trainerData.combat.proficiency) || computeProficiency(level),
    savingThrows: [...trainerData.savingThrows],
    skills: [...trainerData.skills],
    expertise: [...(trainerData.expertise || [])],
    str, dex, con, int: int_, wis, cha,
    strMod, dexMod, conMod, intMod, wisMod, chaMod,
    moves: [], types: [], rechargeStates: {},
    feats: [...trainerData.feats],
    speeds,
    statusEffects: [], isExpanded: false
  };
}

export function buildPokemonCombatant(pokemonKey) {
  loadCombatMoves();
  loadMoveCategories();
  const pokemonData = JSON.parse(sessionStorage.getItem(pokemonKey) || '{}');
  const stats = pokemonData.stats || {};
  const level = parseInt(pokemonData.level) || 1;
  const str = parseInt(stats.strength) || 10;
  const dex = parseInt(stats.dexterity) || 10;
  const con = parseInt(stats.constitution) || 10;
  const int_ = parseInt(stats.intelligence) || 10;
  const wis = parseInt(stats.wisdom) || 10;
  const cha = parseInt(stats.charisma) || 10;
  const strMod = Math.floor((str - 10) / 2);
  const dexMod = Math.floor((dex - 10) / 2);
  const conMod = Math.floor((con - 10) / 2);
  const intMod = Math.floor((int_ - 10) / 2);
  const wisMod = Math.floor((wis - 10) / 2);
  const chaMod = Math.floor((cha - 10) / 2);
  const combat = pokemonData.combat || {};
  const maxHp = parseInt(combat.maxHP) || 0;
  const maxVp = parseInt(combat.maxVP) || 0;
  const currentHp = currentHP(pokemonData);
  const currentVp = currentVP(pokemonData);
  const proficiency = parseInt(combat.proficiency) || computeProficiency(level);
  const initiative = parseInt(combat.initiative) || dexMod;

  // The moves it knows: each level's up to its own, then its custom moves
  const moves = knownMoveNames(pokemonData);

  // Its speeds, as the battle map's movement tracker uses them (see battle-map-popup.js).
  const movementTypes = ['Walking', 'Climbing', 'Flying', 'Hovering', 'Swimming', 'Burrowing'];
  const speeds = movementTypes
    .map(type => ({ type, ft: parseInt((pokemonData.movement || {})[type.toLowerCase()], 10) || 0 }))
    .filter(s => s.ft > 0);

  // Initialize recharge states (keeping the charges the Pokemon has left, its moveCharges)
  const existingRecharges = pokemonData.moveCharges || {};
  const rechargeStates = {};
  if (_moves) {
    moves.forEach(moveName => {
      const moveData = _moveMap.get(moveName);
      if (!moveData) return;
      const recharge = parseRecharge(moveData.action || '');
      if (!recharge) return;
      if (recharge.type === 'DICE') {
        // Dice-recharge moves always start fresh each combat — not persisted
        rechargeStates[moveName] = { chargesLeft: 1, maxCharges: 1, type: 'DICE', range: recharge.range };
      } else if (existingRecharges[moveName] !== undefined) {
        rechargeStates[moveName] = { chargesLeft: existingRecharges[moveName].chargesLeft, maxCharges: scaledMaxCharges(moveName, recharge.maxCharges, level), type: recharge.type };
      } else {
        const max = scaledMaxCharges(moveName, recharge.maxCharges, level);
        rechargeStates[moveName] = { chargesLeft: max, maxCharges: max, type: recharge.type };
      }
    });
  }

  // Battle animation is keyed by species, not nickname -- and known as soon
  // as this combatant is built, well before any move gets confirmed -- so
  // kick off the preload right here rather than waiting on the move popup.
  preloadBattleAnimation(pokemonData.name);

  return {
    id: pokemonKey, type: 'pokemon', entityKey: pokemonKey,
    name: pokemonData.nickname || pokemonData.name || 'Pokemon',
    speciesName: pokemonData.name || '',
    image: pokemonData.image || 'assets/Pokeball-small.png',
    level, initiativeScore: initiative, initiativeRoll: 0, initiativeBonus: 0, initiativeTotal: initiative,
    ac: parseInt(combat.ac) || 10, baseAc: parseInt(combat.ac) || 10, critMod: 0,
    maxHp, currentHp, maxVp, currentVp,
    proficiency, stabBonusValue: parseInt(combat.stab) || 2,
    loyalty: parseInt(pokemonData.loyalty) || 0, // Frustration/Return's own damage_note condition
    savingThrows: [...(pokemonData.savingThrows || [])],
    ...skillLists(pokemonData.skills, pokemonData.expertise),
    str, dex, con, int: int_, wis, cha,
    strMod, dexMod, conMod, intMod, wisMod, chaMod,
    moves, types: [pokemonData.types?.primary, pokemonData.types?.secondary].filter(Boolean),
    abilities: abilitiesOf(pokemonData).map(a => ({ slot: a.slot, name: a.name, description: a.description || '' })),
    item: pokemonData.heldItem || '',
    size: pokemonData.size || '',
    speeds,
    rechargeStates,
    feats: [...(pokemonData.feats || [])],
    typeChart: pokemonData.typeMatchups || {},
    statusEffects: (pokemonData.statusConditions || []).map(name => ({ name, description: '', duration: -1 })),
    isExpanded: false
  };
}

// ============================================================================
// SESSION STATE
// ============================================================================

// Both the sessionStorage key and an optional post-save hook are
// swappable -- combat-wip.js's shared battle view points these at its own
// key ('wipCombatState', see setCombatStateKey) and a hook that pushes
// HP/VP deltas up to the server (setOnCombatStateSave) so it can reuse this
// entire battle engine (renderBattlePhase/attachBattleListeners and every
// popup underneath them) completely unmodified, operating on a local
// mirror of the shared session instead of colliding with the legacy page's
// own local-only 'combatState'. Both default to the legacy page's original
// behavior -- zero change for any caller that doesn't touch these setters.
let _combatStateKey = 'combatState';
let _onCombatStateSave = null;
// Same additive/swappable pattern as the two above, for the shared battle
// log (routes_combat.py's 'log' -- see combat-wip.js's battle-log-popup.js):
// an optional hook this file calls for mechanics that only ever happen
// locally (status effects, heal-popup amounts, item use, VP cost of a move)
// so the log stays a complete narrative even though those mechanics
// themselves stay client-only. Defaults to null -- the legacy page never
// sets it, so it costs those call sites nothing.
let _onLogEvent = null;

export function setCombatStateKey(key) {
  _combatStateKey = key || 'combatState';
}

export function setOnCombatStateSave(fn) {
  _onCombatStateSave = fn || null;
}

export function setOnLogEvent(fn) {
  _onLogEvent = fn || null;
}

// The shared battle (combat-wip.js) swaps Pokemon on the SERVER (participants, the map token, the turn order), not in this local
// mirror, so it registers a handler here that executePokemonSwitch calls instead of reshuffling the local combatants. The
// options say how the switch was started: { pass: true } is Baton Pass (statuses go with it).
let _onSwitchPokemon = null;
let _switchOptions = { pass: false };
export function setOnSwitchPokemon(fn) {
  _onSwitchPokemon = fn || null;
}

// Shared-battle hooks for the card's own controls (combat-wip.js registers them; the legacy page never does, so these
// stay null there and the card keeps its local behaviour):
//  - _onAddStatus(combatantId, name, description): the Poison/Burn/... and Custom buttons add a shared status instead
//  - _onLocalStatusClick(combatant, statusEffect, remove): a badge with no server id opens a detail popup instead of
//    vanishing on click (`remove()` drops it)
//  - _onBasicAction(action, combatantId): the Actions row's Disengage button
//  - _onUseTrainerBuff(name, closePopup): a trainer buff's Use button -- resolves true (done, spend the charge), false
//    (cancelled or refused, keep it) or null (no special logic, spend it as before)
let _onAddStatus = null;
let _onLocalStatusClick = null;
let _onBasicAction = null;
let _onUseTrainerBuff = null;
export function setOnUseTrainerBuff(fn) { _onUseTrainerBuff = fn || null; }
export function setOnAddStatus(fn) { _onAddStatus = fn || null; }
export function setOnLocalStatusClick(fn) { _onLocalStatusClick = fn || null; }
export function setOnBasicAction(fn) { _onBasicAction = fn || null; }
// The shared battle's bag: an item it can play out is used through the server (combat-wip.js's _useBagItem) instead of
// this page's own local version.
let _onUseBagItem = null;
export function setOnUseBagItem(fn) { _onUseBagItem = fn || null; }

/** The DM console, one of the DM's own creatures out of turn (`dmOutOfTurn`, bridged by combat-wip.js): asks first
 * (the user's call, 2026-12-02). -> Promise<boolean>, true at once for anyone else. */
function _okOutOfTurn(c) {
  if (!c?.dmOutOfTurn) return Promise.resolve(true);
  return showCombatConfirm(`It's not ${c.name}'s turn. Are you sure you want to do this?`,
    { title: 'Not its turn', yesLabel: 'Yes, do it', noLabel: 'Cancel' });
}

/** Opens the bench picker for a move-driven switch (Baton Pass, U-turn / Volt Switch's trainer switch, Lunar Dance, Healing
 * Wish). The normal "⇄ Switch Pokémon" button opens the same picker with no options. */
export function openSwitchPopup(options = {}) {
  _switchOptions = { pass: !!options.pass, move: options.move || null, // move: the switching move (U-turn...), if any
    outId: options.outId || null, bench: options.bench || null }; // the one switching out; its own party (an NPC trainer's)
  if (_battleState) showSwitchPopup(_battleState);
}

function logBattleEvent(event) {
  if (_onLogEvent) _onLogEvent(event);
}

function getCombatState() {
  const raw = sessionStorage.getItem(_combatStateKey);
  return raw ? JSON.parse(raw) : null;
}

function saveCombatState(state) {
  sessionStorage.setItem(_combatStateKey, JSON.stringify(state));
  if (_onCombatStateSave) _onCombatStateSave(state);
}

// ============================================================================
// RENDER ENTRY POINT
// ============================================================================

export function renderCombat() {
  // Defensive reset: guarantees the legacy page's own entry point always
  // reads/writes its own default key with no stray hook attached, even if
  // combat-wip.js's shared battle view (or a future caller) left these
  // pointed elsewhere and the user navigated here without going through
  // that page's own "back" cleanup.
  setCombatStateKey('combatState');
  setOnCombatStateSave(null);

  const state = getCombatState();
  const phase = state ? state.phase : 'setup';
  if (phase === 'initiative') return renderInitiativePhase(state);
  if (phase === 'battle') return renderBattlePhase(state);
  return renderSetupPhase();
}

// ============================================================================
// PHASE 1: SETUP
// ============================================================================

/** `adventure`: joining the DM's adventure (no battle) -- bringing Pokemon along is optional, as many as the player likes. */
export function renderSetupPhase({ showWipButton = true, adventure = false } = {}) {
  const trainerData = loadTrainer();
  const trainerName = trainerData.name || 'Trainer';
  const trainerImage = trainerData.image || 'assets/Pokeball-small.png';
  const trainerLevel = parseInt(trainerData.level) || 1;

  const partyPokemon = [];
  for (const pData of allCachedPokemon()) {
    const slot = parseInt(pData.partySlot, 10);
    if (slot >= 1 && slot <= 6) {
      partyPokemon.push({ key: pokemonKey(pData.name), name: displayName(pData) || 'Unknown', image: pData.image || 'assets/Pokeball-small.png', level: parseInt(pData.level) || 1, types: [pData.types?.primary, pData.types?.secondary].filter(Boolean), slot });
    }
  }
  partyPokemon.sort((a, b) => a.slot - b.slot);

  const pokemonCards = partyPokemon.map(p => `
    <div class="setup-pokemon-card" data-pokemon-key="${p.key}">
      <div class="setup-check">✓</div>
      ${spriteMediaHtml(p.image, p.name)}
      <div class="setup-pokemon-info">
        <div class="setup-pokemon-name">${p.name}</div>
        <div class="setup-pokemon-level">Lv ${p.level}</div>
        <div class="setup-pokemon-types">${p.types.map(t => `<span class="type-badge type-${t.toLowerCase()}">${t}</span>`).join('')}</div>
      </div>
    </div>
  `).join('');

  return `
    <div class="combat-page">
      <style>${COMBAT_CSS}</style>
      <div class="combat-header-bar">
        <button class="combat-back-btn" id="combatBackBtn">← Back</button>
        <div class="combat-header-title">${adventure ? 'Adventure' : '<img src="assets/VS.png" alt="">Battle Setup'}</div>
        ${showWipButton ? '<button class="combat-wip-btn" id="combatWipBtn">🛠️ WIP</button>' : '<div></div>'}
      </div>
      <div class="combat-setup-container">
        <div class="setup-section-label">TRAINER (always included)</div>
        <div class="setup-trainer-card">
          <img src="${trainerImage}" alt="${trainerName}" onerror="this.src='assets/Pokeball-small.png'">
          <div class="setup-trainer-info">
            <div class="setup-trainer-name">${trainerName}</div>
            <div class="setup-trainer-level">Level ${trainerLevel}</div>
          </div>
        </div>
        <div class="setup-section-label">${adventure ? 'BRING POKÉMON ALONG (optional -- tap each one you want, tap again to leave it)' : 'SELECT LEAD POKÉMON (1)'}</div>
        <div class="setup-pokemon-list" id="setupPokemonList">
          ${pokemonCards || '<div class="setup-empty">No active party Pokémon found.</div>'}
        </div>
        <button class="combat-start-btn" id="startCombatBtn" ${adventure ? 'data-optional="1"' : 'disabled'}>${adventure ? 'Join the adventure →' : 'Start Battle →'}</button>
      </div>
    </div>`;
}

// ============================================================================
// PHASE 2: INITIATIVE
// ============================================================================

export function renderInitiativePhase(state) {
  const rows = state.combatants.map(c => `
    <div class="initiative-row">
      ${spriteMediaHtml(c.image, c.name, 'initiative-img')}
      <div class="initiative-info">
        <div class="initiative-name">${c.name} <span class="initiative-level">Lv ${c.level}</span></div>
        <div class="initiative-score-label">Initiative Score: <strong>${c.initiativeScore}</strong></div>
      </div>
      <div class="initiative-roll-group">
        <span class="initiative-plus">d20</span>
        <input type="number" class="initiative-bonus-input" id="bonus_${c.id}" value="" placeholder="" min="1" max="20">
        <span class="initiative-equals">= <strong id="total_${c.id}">${c.initiativeTotal}</strong></span>
      </div>
    </div>`).join('');

  return `
    <div class="combat-page">
      <style>${COMBAT_CSS}</style>
      <div class="combat-header-bar">
        <button class="combat-back-btn" id="combatBackBtn">← Setup</button>
        <div class="combat-header-title"><img src="assets/VS.png" alt="">Initiative</div>
        <div></div>
      </div>
      <div class="initiative-container">
<div class="initiative-list">${rows}</div>
        <button class="combat-start-btn" id="beginBattleBtn">Begin Battle →</button>
      </div>
    </div>`;
}

// ============================================================================
// PHASE 3: BATTLE
// ============================================================================

const WEATHER_SUGGESTIONS = ['Clear Skies', 'Rain', 'Harsh Sunlight', 'Sandstorm', 'Hail', 'Fog', 'Heavy Rain', 'Extremely Harsh Sunlight'];
const TERRAIN_SUGGESTIONS = ['Electric Terrain', 'Grassy Terrain', 'Misty Terrain', 'Psychic Terrain'];

function renderConditionBadge(type, cond) {
  const icon = type === 'weather' ? '🌦' : type === 'environment' ? '🌡' : '🌿';
  return `
    <div class="combat-condition-badge">
      <span class="condition-icon">${icon}</span>
      <div class="condition-text">
        <span class="condition-name">${cond.name}</span>
        ${cond.effect ? `<span class="condition-effect">${cond.effect}</span>` : ''}
      </div>
      <button class="condition-clear-btn" data-type="${type}" title="Clear ${type}">✕</button>
    </div>`;
}

function renderGlobalBar(state) {
  const w = state.weather || null;
  const t = state.terrain || null;
  // Chill / Superheat / Stormwind's environment (shared battle only -- set by a move, cleared from its badge).
  const env = state.environment || null;
  return `
    <div class="combat-global-bar" id="combatGlobalBar">
      ${w ? renderConditionBadge('weather', w) : '<button class="combat-global-btn" id="weatherBtn">🌦 Weather</button>'}
      ${t ? renderConditionBadge('terrain', t) : '<button class="combat-global-btn" id="terrainBtn">🌿 Terrain</button>'}
      ${env ? renderConditionBadge('environment', { name: env.name, effect: `Environment: ${env.kind}` }) : ''}
    </div>`;
}

function renderGlobalConditionModal() {
  return `
    <div class="combat-popup-overlay" id="globalConditionModal" style="display:none;">
      <div class="combat-popup-content" style="max-width:440px;padding:2rem;">
        <h3 id="globalConditionModalTitle" style="margin:0 0 1.2rem;text-align:center;color:#FFD700;font-size:1.1rem;"></h3>
        <div style="margin-bottom:1rem;">
          <label class="combat-condition-form-label">Name</label>
          <input type="text" id="globalConditionName" list="globalConditionSuggestions"
            style="width:100%;padding:0.6rem 0.8rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:0.95rem;box-sizing:border-box;"
            placeholder="e.g. Rain" maxlength="60">
          <datalist id="globalConditionSuggestions"></datalist>
        </div>
        <div style="margin-bottom:1.5rem;">
          <label class="combat-condition-form-label">Effect <span style="font-weight:400;color:#777;text-transform:none;">(optional)</span></label>
          <textarea id="globalConditionEffect" rows="3"
            style="width:100%;padding:0.6rem 0.8rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:0.88rem;box-sizing:border-box;resize:vertical;font-family:inherit;"
            placeholder="Describe what this does…" maxlength="200"></textarea>
        </div>
        <div style="display:flex;gap:0.6rem;justify-content:flex-end;flex-wrap:wrap;">
          <button class="combat-global-modal-btn gcm-cancel" id="globalConditionCancel">Cancel</button>
          <button class="combat-global-modal-btn gcm-clear" id="globalConditionClearBtn" style="display:none;">Clear</button>
          <button class="combat-global-modal-btn gcm-set" id="globalConditionSetBtn">Set</button>
        </div>
      </div>
    </div>`;
}

export function renderBattlePhase(state, cardOptions = {}) {
  const cards = state.combatants.map((c, idx) => renderCombatCard(c, idx === state.activeTurnIndex, cardOptions)).join('');
  return `
    <div class="combat-page">
      <style>${COMBAT_CSS}</style>
      <div class="combat-header-bar">
        <div class="combat-round-label">Round ${state.round}</div>
        <div class="combat-header-title"><img src="assets/VS.png" alt="">Battle</div>
        <button class="combat-end-btn" id="endCombatBtn">End Battle</button>
      </div>
      ${renderGlobalBar(state)}
      <div class="battle-list" id="battleList">${cards}</div>

      <!-- Global Condition Modal (weather / terrain) -->
      ${renderGlobalConditionModal()}

      <!-- Ingrain Heal Popup -->
      <div class="combat-popup-overlay" id="ingrainHealPopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:420px;padding:2rem;">
          <h3 style="margin:0 0 0.4rem 0;color:#4CAF50;text-align:center;font-size:1.2rem;">🌿 Ingrain — End-of-Turn Heal</h3>
          <p id="ingrainHealTarget" style="text-align:center;color:#aaa;margin:0 0 1.4rem 0;font-size:0.9rem;"></p>
          <div style="margin-bottom:1rem;">
            <label id="ingrainDiceLabel" style="display:block;color:#FFDE00;font-weight:700;text-transform:uppercase;margin-bottom:0.5rem;font-size:0.88rem;">Roll 1d10:</label>
            <input type="number" id="ingrainDiceInput" min="1" placeholder="Enter roll result..." style="width:100%;padding:0.7rem 1rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:1rem;box-sizing:border-box;">
          </div>
          <div id="ingrainModRow" style="display:none;margin-bottom:0.8rem;color:#aaa;font-size:0.88rem;text-align:center;"></div>
          <div style="text-align:center;margin-bottom:1.2rem;">
            <span style="color:#FFDE00;font-weight:700;text-transform:uppercase;font-size:0.88rem;">Total Healing: </span>
            <span id="ingrainTotal" style="color:#4CAF50;font-weight:900;font-size:1.1rem;">—</span>
          </div>
          <div style="margin-bottom:1.2rem;text-align:center;color:#aaa;font-size:0.83rem;">
            Heals remaining after this: <strong id="ingrainTurnsLeft" style="color:#FFDE00;"></strong>
          </div>
          <button id="ingrainHealConfirm" class="combat-use-move-btn" style="width:100%;background:linear-gradient(135deg,#2E7D32,#1B5E20);" disabled>Apply Heal</button>
        </div>
      </div>

      <!-- Drain Heal Popup -->
      <div class="combat-popup-overlay" id="drainHealPopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:420px;padding:2rem;">
          <h3 id="drainHealTitle" style="margin:0 0 0.4rem 0;color:#4CAF50;text-align:center;font-size:1.2rem;">🌿 Drain — Heal</h3>
          <p id="drainHealTarget" style="text-align:center;color:#aaa;margin:0 0 1.4rem 0;font-size:0.9rem;"></p>
          <div style="margin-bottom:1rem;">
            <label style="display:block;color:#FFDE00;font-weight:700;text-transform:uppercase;margin-bottom:0.5rem;font-size:0.88rem;">Damage Dealt:</label>
            <input type="number" id="drainDamageInput" min="0" placeholder="Enter damage dealt..." style="width:100%;padding:0.7rem 1rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:1rem;box-sizing:border-box;">
          </div>
          <div style="text-align:center;margin-bottom:1.5rem;">
            <span style="color:#FFDE00;font-weight:700;text-transform:uppercase;font-size:0.88rem;">Healing (½ rounded down): </span>
            <span id="drainHealTotal" style="color:#4CAF50;font-weight:900;font-size:1.1rem;">—</span>
          </div>
          <div style="display:flex;gap:1rem;">
            <button id="drainHealConfirm" class="combat-use-move-btn" disabled style="flex:1;background:linear-gradient(135deg,#2E7D32,#1B5E20);">Apply Heal</button>
            <button id="drainHealSkip" class="combat-use-move-btn" style="flex:1;background:linear-gradient(135deg,#555,#333);">Miss / Skip</button>
          </div>
        </div>
      </div>

      <!-- Direct Heal Popup (Swallow, Recover-style heals) -->
      <div class="combat-popup-overlay" id="directHealPopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:420px;padding:2rem;">
          <h3 id="directHealTitle" style="margin:0 0 0.4rem 0;color:#4CAF50;text-align:center;font-size:1.2rem;">💊 Heal</h3>
          <p id="directHealTarget" style="text-align:center;color:#aaa;margin:0 0 1.4rem 0;font-size:0.9rem;"></p>
          <div style="margin-bottom:1rem;">
            <label id="directHealDiceLabel" style="display:block;color:#FFDE00;font-weight:700;text-transform:uppercase;margin-bottom:0.5rem;font-size:0.88rem;">Roll:</label>
            <input type="number" id="directHealDiceInput" min="1" placeholder="Enter roll result..." style="width:100%;padding:0.7rem 1rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:1rem;box-sizing:border-box;">
          </div>
          <div id="directHealModRow" style="display:none;margin-bottom:0.8rem;color:#aaa;font-size:0.88rem;text-align:center;"></div>
          <div style="text-align:center;margin-bottom:1.5rem;">
            <span style="color:#FFDE00;font-weight:700;text-transform:uppercase;font-size:0.88rem;">Total Healing: </span>
            <span id="directHealTotal" style="color:#4CAF50;font-weight:900;font-size:1.1rem;">—</span>
          </div>
          <div style="display:flex;gap:1rem;">
            <button id="directHealConfirm" class="combat-use-move-btn" disabled style="flex:1;background:linear-gradient(135deg,#2E7D32,#1B5E20);">Apply Heal</button>
            <button id="directHealSkip" class="combat-use-move-btn" style="flex:1;background:linear-gradient(135deg,#555,#333);">Skip</button>
          </div>
        </div>
      </div>

      <!-- Spit Up Popup -->
      <div class="combat-popup-overlay" id="spitUpPopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:420px;padding:2rem;">
          <h3 style="margin:0 0 0.4rem 0;color:#FF6B35;text-align:center;font-size:1.2rem;">💥 Spit Up</h3>
          <p id="spitUpTarget" style="text-align:center;color:#aaa;margin:0 0 1rem 0;font-size:0.9rem;"></p>
          <div style="text-align:center;margin-bottom:1.5rem;">
            <div style="font-size:2.4rem;font-weight:900;color:#FFDE00;" id="spitUpMultiplier"></div>
            <div style="color:#aaa;font-size:0.9rem;margin-top:0.4rem;">Multiply your damage roll by the stacks above</div>
          </div>
          <p style="text-align:center;color:#888;font-size:0.83rem;margin-bottom:1.2rem;">Stockpile has been cleared.</p>
          <button id="spitUpDismiss" class="combat-use-move-btn" style="width:100%;background:linear-gradient(135deg,#555,#333);">OK</button>
        </div>
      </div>

      <!-- Trainer HP/VP Calculator Popup -->
      <div class="combat-popup-overlay" id="trainerHpVpPopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:380px;padding:2rem;">
          <h3 id="trainerHpVpTitle" style="margin:0 0 0.4rem 0;color:#FFDE00;text-align:center;font-size:1.2rem;">HP / VP</h3>
          <p id="trainerHpVpStatus" style="text-align:center;color:#aaa;margin:0 0 1.4rem 0;font-size:0.9rem;"></p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.8rem;margin-bottom:1.2rem;">
            <div>
              <label style="display:block;color:#4CAF50;font-weight:700;text-transform:uppercase;margin-bottom:0.4rem;font-size:0.82rem;">HP Amount</label>
              <input type="number" id="trainerHpVpHpInput" min="0" placeholder="HP..." style="width:100%;padding:0.6rem 0.8rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:1rem;box-sizing:border-box;">
            </div>
            <div>
              <label style="display:block;color:#64B5F6;font-weight:700;text-transform:uppercase;margin-bottom:0.4rem;font-size:0.82rem;">VP Amount</label>
              <input type="number" id="trainerHpVpVpInput" min="0" placeholder="VP..." style="width:100%;padding:0.6rem 0.8rem;background:#3a3a3a;border:2px solid #555;border-radius:8px;color:white;font-size:1rem;box-sizing:border-box;">
            </div>
          </div>
          <div style="display:flex;gap:0.8rem;">
            <button id="trainerHpVpAddBtn" class="combat-use-move-btn" style="flex:1;background:linear-gradient(135deg,#2E7D32,#1B5E20);">Add</button>
            <button id="trainerHpVpRemoveBtn" class="combat-use-move-btn" style="flex:1;background:linear-gradient(135deg,#7B1FA2,#4A148C);">Remove</button>
            <button id="trainerHpVpCloseBtn" class="combat-use-move-btn" style="flex:1;background:linear-gradient(135deg,#555,#333);">Close</button>
          </div>
        </div>
      </div>

      <!-- Inventory Popup -->
      <div class="popup-overlay" id="combatInventoryPopup" style="display:none;">
        <div class="popup-content combat-inv-popup-content">
          <button class="inventory-close" id="closeCombatInventoryPopup">×</button>
          <div class="inventory-popup-content">
            <div class="inventory-sidebar">
              <h2 class="inventory-title">Inventory</h2>
              <div class="inventory-search-wrapper">
                <input type="text" id="combatInventorySearch" class="inventory-search-input" placeholder="Search items..." autocomplete="off">
              </div>
              <button type="button" class="combat-inv-add-btn" id="combatInvAddBtn">➕ Add item</button>
              <ul id="combatInventorySearchResults" class="inventory-search-results"></ul>
              <ul id="combatInventoryCategories" class="inventory-categories"></ul>
            </div>
            <div class="inventory-main">
              <div class="item-info-card">
                ${itemHeadHtml('combatSelectedItemName')}
                <div class="item-details">
                  <div class="detail-section">
                    <h4>Description</h4>
                    <p id="combatDescriptionText">Choose an item from your inventory to view its details.</p>
                  </div>
                  <div class="detail-divider"></div>
                  <div class="detail-section">
                    <h4>Effect</h4>
                    <p id="combatEffectText">Item effects will appear here.</p>
                  </div>
                </div>
                ${itemPictureHtml()}
              </div>
              <div id="combatItemActionArea" class="combat-item-action-area"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- Trainer Buffs Popup -->
      <div class="popup-overlay" id="combatBuffsPopup" style="display:none;">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Trainer Buffs</div>
            <button class="popup-close" id="closeCombatBuffsPopup">×</button>
          </div>
          <div class="popup-body" id="combatBuffsContent"></div>
        </div>
      </div>

      <!-- Switch Pokemon Popup -->
      <div class="popup-overlay" id="combatSwitchPopup" style="display:none;">
        <div class="popup-content combat-switch-popup-content">
          <div class="popup-header">
            <div class="popup-title">Switch Pokémon</div>
            <button class="popup-close" id="closeCombatSwitchPopup">×</button>
          </div>
          <div id="combatSwitchPopupBody" class="combat-switch-body popup-body"></div>
        </div>
      </div>

      <!-- Switch Initiative Popup -->
      <div class="popup-overlay" id="combatSwitchInitPopup" style="display:none;">
        <div class="popup-content" style="max-width:360px;">
          <div class="popup-header">
            <div class="popup-title" id="switchInitTitle">Initiative Roll</div>
            <button class="popup-close" id="closeCombatSwitchInitPopup">×</button>
          </div>
          <div class="popup-body">
            <p id="switchInitDesc" style="margin-bottom:1rem;color:#aaa;font-size:0.9rem;line-height:1.5;"></p>
            <div class="initiative-row" style="background:none;border:none;padding:0;margin-bottom:0.8rem;">
              <div class="initiative-roll-group" style="justify-content:center;width:100%;">
                <span class="initiative-plus">d20</span>
                <input type="number" class="initiative-bonus-input" id="switchInitInput" min="1" max="20" placeholder="Roll">
                <span class="initiative-equals">= <strong id="switchInitTotal">—</strong></span>
              </div>
            </div>
            <button id="confirmSwitchBtn" class="combat-start-btn" style="margin-top:0.5rem;" disabled>Switch In →</button>
          </div>
        </div>
      </div>

      <!-- Dice Recharge Confirmation Popup -->
      <div class="combat-popup-overlay" id="diceRechargePopup" style="display:none;">
        <div class="combat-popup-content" style="max-width:360px;padding:2rem;text-align:center;">
          <h3 id="diceRechargeMoveName" style="margin:0 0 0.6rem;color:#FFD700;font-size:1.1rem;"></h3>
          <p id="diceRechargeCriteria" style="margin:0 0 1.6rem;color:#aaa;font-size:0.95rem;"></p>
          <p style="margin:0 0 1.6rem;color:#e0e0e0;font-size:1rem;font-weight:600;">Move successfully recharged?</p>
          <div style="display:flex;gap:0.8rem;justify-content:center;">
            <button id="diceRechargeNo" class="combat-global-modal-btn gcm-cancel" style="min-width:80px;">No</button>
            <button id="diceRechargeYes" class="combat-global-modal-btn gcm-set" style="min-width:80px;">Yes</button>
          </div>
        </div>
      </div>

      <!-- Type Calculator Popup -->
      <div class="popup-overlay" id="combatTypeCalcPopup" style="display:none;">
        <div class="popup-content" style="max-width:min(92vw,460px)">
          <div class="popup-header">
            <div style="flex:1;display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;padding-left:2rem;min-width:0;">
              <div class="popup-title" id="typeCalcTitle"></div>
              <div id="typeCalcPokemonTypes" class="type-calc-type-row" style="margin:0;"></div>
            </div>
            <button class="popup-close" id="closeTypeCalcPopup">×</button>
          </div>
          <div class="popup-body">
            <div id="typeCalcWeakSection" class="type-eff-section">
              <div class="type-eff-label weak-label">Weakness</div>
              <div class="type-buttons-row" id="typeCalcWeak"></div>
            </div>
            <div id="typeCalcResistSection" class="type-eff-section">
              <div class="type-eff-label resist-label">Resistance</div>
              <div class="type-buttons-row" id="typeCalcResist"></div>
            </div>
            <div id="typeCalcImmuneSection" class="type-eff-section">
              <div class="type-eff-label immune-label">Immunity</div>
              <div class="type-buttons-row" id="typeCalcImmune"></div>
            </div>
            <div id="typeCalcAbilitySection" class="type-eff-section" style="display:none;">
              <div class="type-eff-label ability-effect-label" id="typeCalcAbilityLabel"></div>
              <div class="type-buttons-row" id="typeCalcAbility"></div>
            </div>
            <div id="typeCalcResult" class="type-calc-result"></div>
            <hr class="type-calc-divider">
            <div class="combat-stats-row">
              <div class="combat-stat-column">
                <div class="combat-stat-label">HP</div>
                <div class="combat-stat-value" id="typeCalcHpVal">—</div>
                <input type="number" id="typeCalcHpInput" class="combat-input" placeholder="Amount" min="0">
              </div>
              <div class="combat-stat-column">
                <div class="combat-stat-label">VP</div>
                <div class="combat-stat-value" id="typeCalcVpVal">—</div>
                <input type="number" id="typeCalcVpInput" class="combat-input" placeholder="Amount" min="0">
              </div>
            </div>
            <div class="combat-buttons">
              <button id="typeCalcAddBtn" class="combat-btn combat-btn-add">➕ Add</button>
              <button id="typeCalcRemoveBtn" class="combat-btn combat-btn-remove">➖ Remove</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

// ============================================================================
// COMBAT CARD
// ============================================================================

// The ability score whose inline editor is open on the shared battle card ("combatantId:stat"), kept across the re-render
// every +/- triggers so the editor stays open while you adjust.
let _editingStat = null;

/** HP / VP with its bar. On your own shared battle card the whole thing is a button that opens its editor. */
function _barHtml(c, key, label, pct, editable) {
  const editing = editable && _editingStat === `${c.id}:${key}`;
  // The DM's creature with its bar hidden from the players (combat-wip.js's _maskForeignView): an empty, unknown bar.
  const barHidden = c[`${key}BarHidden`];
  const inner = `<span class="stat-bar-label">${label}</span><div class="mini-bar${barHidden ? ' mini-bar--unknown' : ''}"><div class="mini-bar-fill ${key}-bar" style="width:${barHidden ? 0 : pct}%"></div></div>`;
  return editable
    ? `<button type="button" class="stat-bar-wrap stat-tile-toggle stat-bar-toggle${editing ? ' editing' : ''}" data-combatant-id="${c.id}" data-stat="${key}" title="Change ${key.toUpperCase()}">${inner}</button>`
    : `<span class="stat-bar-wrap">${inner}</span>`;
}

/** The AC / Crit chip under the portrait -- a button that opens its editor on your own card, plain text otherwise. */
function _chipHtml(c, key, label, readOnly) {
  const editing = _editingStat === `${c.id}:${key}`;
  return readOnly
    ? `<div class="combat-card-ac-line combat-card-ac-line--under-portrait chip-${key}">${label}</div>`
    : `<button type="button" class="combat-card-ac-line combat-card-ac-line--under-portrait chip-${key} stat-tile-toggle stat-chip-toggle${editing ? ' editing' : ''}" data-combatant-id="${c.id}" data-stat="${key}" title="Change ${key === 'ac' ? 'AC' : 'the crit modifier'}">${label}</button>`;
}

/** The six ability scores. The shared battle card (compactWip) shows them as tiles you click to edit in place -- the
 * separate "Modify Stats" section repeated the same numbers. The legacy page keeps the plain row. */
function _abilityScoresHtml(c, modTag, { compactWip, readOnly }) {
  const keys = [['str', 'strMod'], ['dex', 'dexMod'], ['con', 'conMod'], ['int', 'intMod'], ['wis', 'wisMod'], ['cha', 'chaMod']];
  if (!compactWip) {
    return `
          <div class="combat-card-stats-row combat-mods-row">
            ${keys.map(([k, m]) => `<span>${k.toUpperCase()} ${c[k]}<small>(${formatMod(c[m])})</small>${modTag(k)}</span>`).join('\n            ')}
          </div>`;
  }
  const tiles = keys.map(([k, m]) => {
    const label = `${k.toUpperCase()} ${c[k]}<small>(${formatMod(c[m])})</small>${modTag(k)}`;
    if (readOnly) return `<span class="stat-tile">${label}</span>`;
    const editing = _editingStat === `${c.id}:${k}`;
    return `<div class="stat-tile stat-tile--editable${editing ? ' editing' : ''}">
              <button type="button" class="stat-tile-toggle" data-combatant-id="${c.id}" data-stat="${k}" title="${editing ? 'Done' : `Change ${k.toUpperCase()}`}">${label}</button>
            </div>`;
  }).join('');
  return `<div class="combat-card-stats-row combat-mods-row stat-tiles">${tiles}</div>`;
}

/** The one editing strip on the shared battle card, under the stats: whichever value is open (an ability score, HP, VP,
 * AC or Crit -- see _editingStat) gets a − / value / + stepper and Done. The steppers and inputs carry the same classes and
 * data-* the old Adjust Stats / Modify Stats sections used, so the existing handlers do the work. */
function _statEditorHtml(c) {
  if (!_editingStat || !_editingStat.startsWith(`${c.id}:`)) return '';
  const k = _editingStat.slice(c.id.length + 1);
  const done = `<button type="button" class="stat-tile-toggle stat-tile-done" data-combatant-id="${c.id}" data-stat="${k}">Done</button>`;
  if (['str', 'dex', 'con', 'int', 'wis', 'cha'].includes(k)) {
    return `<div class="stat-tile-editor">
            <span class="stat-tile-editor-label">${k.toUpperCase()}</span>
            <button class="stat-delta-btn" data-combatant-id="${c.id}" data-stat="${k}" data-delta="-1">−</button>
            <input type="number" class="stat-adjust-val" value="${c[k]}" data-combatant-id="${c.id}" data-stat="${k}">
            <button class="stat-delta-btn" data-combatant-id="${c.id}" data-stat="${k}" data-delta="1">+</button>
            ${done}
          </div>`;
  }
  const spec = {
    hp: { label: 'HP', value: c.currentHp, max: c.maxHp, attrs: `min="0" max="${c.maxHp}"` },
    vp: { label: 'VP', value: c.currentVp, max: c.maxVp, attrs: `min="0" max="${c.maxVp}"` },
    ac: { label: 'AC', value: c.ac, max: c.baseAc, attrs: '' },
    crit: { label: 'Crit', value: c.critMod || 0, max: null, attrs: '' },
  }[k];
  if (!spec) return '';
  return `<div class="stat-tile-editor">
          <span class="stat-tile-editor-label">${spec.label}</span>
          <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="${k}" data-delta="-1">−</button>
          <input type="number" class="hpvp-input" value="${spec.value}" ${spec.attrs} data-combatant-id="${c.id}" data-stat="${k}">
          ${spec.max !== null ? `<span class="hpvp-max">/ ${spec.max}</span>` : ''}
          <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="${k}" data-delta="1">+</button>
          ${done}
        </div>`;
}

/** The shared battle card's calculator, under the AC/Crit chips: a small icon tile. Same classes as the old button
 * (combat-type-calc-btn / combat-trainer-hpvp-btn), so the same handlers open the same calculators. */
function _calcTileHtml(c) {
  return c.type === 'pokemon'
    ? `<button class="combat-type-calc-btn calc-tile calc-tile--damage" data-combatant-id="${c.id}" title="Damage Calculator"><span class="calc-tile-icon">🧮</span><span class="calc-tile-label">Damage<br>Calculator</span></button>`
    : `<button class="combat-type-calc-btn combat-trainer-hpvp-btn calc-tile calc-tile--hpvp" data-combatant-id="${c.id}" title="HP/VP Calculator"><span class="calc-tile-icon">❤️</span><span class="calc-tile-label">HP / VP<br>Calculator</span></button>`;
}

/** The Type Calculator (utils/type-calculator.js), under the other calculator -- on every shared battle card, read-only ones
 * too, starting from this creature's types (opened by combat-wip.js's document-wide click handler). */
function _typeCalcTileHtml(c) {
  return `<button type="button" class="wip-type-calc-btn calc-tile calc-tile--types" data-types="${(c.types || []).join(',')}" title="Type Calculator"><span class="calc-tile-icon">⚖️</span><span class="calc-tile-label">Type<br>Calculator</span></button>`;
}

/** The Damage Calculator (a Pokemon) or HP/VP Calculator (a trainer) button -- same classes/handlers wherever it sits. */
function _calcButtonHtml(c, compactWip) {
  return c.type === 'pokemon'
    ? `<button class="combat-type-calc-btn" data-combatant-id="${c.id}">🧮${compactWip ? ' Damage Calculator' : '<br>Damage<br>Calculator'}</button>`
    : `<button class="combat-type-calc-btn combat-trainer-hpvp-btn" data-combatant-id="${c.id}" style="background:rgba(76,175,80,0.12);border-color:rgba(76,175,80,0.5);color:#4CAF50;">HP/VP${compactWip ? ' Calculator' : '<br>Calculator'}</button>`;
}

export function renderCombatCard(c, isActive, { compactWip, canReact, endTurnAtBottom, endTurnAtTop, readOnly, showHold, showUseHeld, canUseHeld, dmAnyTime } = {}) {
  const fainted = c.currentHp <= 0;
  const hpPct = c.maxHp > 0 ? Math.round((c.currentHp / c.maxHp) * 100) : 0;
  const vpPct = c.maxVp > 0 ? Math.round((c.currentVp / c.maxVp) * 100) : 0;

  const typeBadges = c.types.map(t => `<span class="type-badge type-${t.toLowerCase()}">${t}</span>`).join('');

  // Values a live status (AC -1, all abilities +1...) is currently shifting -- see combat-wip.js's
  // _syncLocalCombatState. Shown as a small +/- next to the number so it's clear why it differs.
  const sm = c.appliedStatMods || {};
  const modTag = (key) => (sm[key]
    ? `<sup class="stat-mod-tag ${sm[key] > 0 ? 'up' : 'down'}" title="From live effects">${sm[key] > 0 ? '+' : ''}${sm[key]}</sup>`
    : '');

  const KNOWN_STATUSES = ['Poison','Burn','Confusion','Paralysis','Sleep','Freeze'];
  const _badgeHtml = (se) => {
    const dur = se.duration === -1 ? '' : ` (${se.duration})`;
    const isCustom = !KNOWN_STATUSES.includes(se.name);
    const cls = isCustom ? 'status-custom' : `status-${se.name.toLowerCase()}`;
    // Set only for effects the shared combat put there (see combat-wip.js's
    // _statusToBadge): clicking one opens its detail popup instead of the legacy
    // local remove, because the server owns it.
    const sid = se.serverStatusId ? ` data-server-status-id="${se.serverStatusId}"` : '';
    if (isCustom && se.description) {
      return `<span class="status-badge status-custom status-custom-expanded" data-combatant-id="${c.id}" data-effect="${se.name}"${sid}><span class="status-custom-name">${se.name}${dur}</span><span class="status-custom-desc">${se.description}</span></span>`;
    }
    return `<span class="status-badge ${cls}" data-combatant-id="${c.id}" data-effect="${se.name}"${sid}>${se.name}${dur}</span>`;
  };
  // The shared battle's concentration (see combat-wip.js's _statusToBadge): what this creature is concentrating on or
  // charging up (se.concentrationHolder), and every effect on it that lasts only while a concentration holds
  // (se.concentration) -- shown in their own Concentration section instead of among the status badges.
  const concHolders = c.statusEffects.filter(se => se.concentrationHolder);
  const concEffects = c.statusEffects.filter(se => se.concentration && !se.concentrationHolder);
  const otherEffects = c.statusEffects.filter(se => !se.concentration && !se.concentrationHolder);
  const statusBadges = otherEffects.map(_badgeHtml).join('');
  const concentrationHtml = concHolders.map(se => `
      <div class="concentration-row">
        <span class="status-badge status-custom status-custom-expanded concentration-badge" data-combatant-id="${c.id}" data-effect="${se.name}" data-server-status-id="${se.serverStatusId}"><span class="status-custom-name">${se.charging ? '⚡' : '🧠'} ${se.moveName}</span><span class="status-custom-desc">${se.description}</span></span>
        ${readOnly ? '' : `<button class="concentration-drop-btn" data-combatant-id="${c.id}" data-server-status-id="${se.serverStatusId}" data-move="${se.moveName}">${se.charging ? 'Stop' : 'Drop'}</button>`}
      </div>`).join('') + concEffects.map(_badgeHtml).join('');

  // The shared battle shows one card at a time, always open -- only the legacy page still collapses cards.
  const expandedHTML = c.isExpanded || compactWip ? renderExpandedSection(c, statusBadges, { compactWip, readOnly, isActive, concentrationHtml, dmAnyTime }) : '';

  return `
    <div class="combat-card ${isActive ? 'combat-card--active' : ''} ${fainted ? 'combat-card--fainted' : ''}" data-combatant-id="${c.id}" id="card_${c.id}">
      <div class="combat-card-main">
        <div class="combat-card-portrait-col">
          ${spriteMediaHtml(c.image, c.name, 'combat-card-img')}
          ${compactWip ? `<span class="combat-initiative-badge combat-initiative-badge--under-portrait">Init ${c.initiativeTotal}</span>` : ''}
          ${compactWip && c.hasStatBlock !== false ? _chipHtml(c, 'ac', `AC <strong>${c.ac} / ${c.baseAc}</strong>${modTag('ac')}`, readOnly) : ''}
          ${compactWip && c.hasStatBlock !== false && c.type === 'pokemon' ? _chipHtml(c, 'crit', `Crit <strong>${formatMod(c.critMod || 0)}</strong>`, readOnly) : ''}
          ${compactWip && !readOnly ? _calcTileHtml(c) : ''}
          ${compactWip ? _typeCalcTileHtml(c) : ''}
        </div>
        <div class="combat-card-body">
          <div class="combat-card-name-row">
            <span class="combat-card-name ${fainted ? 'fainted-name' : ''}">${c.name}</span>
            <span class="combat-card-level">Lv ${c.level}</span>
            ${typeBadges}
            ${readOnly ? '' : compactWip
              // End Turn up top, next to Reaction (the user's call after the first playtest, 2026-10-16: at the bottom it
              // was easy to forget) -- the two kept together, so on a phone they wrap to the next line as a pair.
              ? `<span class="wip-card-turn-btns"><button class="wip-react-btn" data-combatant-id="${c.id}" ${canReact ? '' : 'disabled'}>⚡ Reaction</button>`
                // Hold Action (the shared battle -- combat-wip.js): held on its own turn, taken later with Held Action.
                + (showUseHeld ? `<button class="wip-held-btn" data-combatant-id="${c.id}" ${canUseHeld ? '' : 'disabled'} title="Take the action held from your turn, now that its trigger happened">✋ Held Action</button>` : '')
                + (showHold ? `<button class="wip-hold-btn" data-combatant-id="${c.id}" ${c.actionUsed ? 'disabled title="The action is already used this turn"' : 'title="Keep your action for a trigger and end your turn"'}>✋ Hold</button>` : '')
                + (isActive && endTurnAtTop ? `<button class="end-turn-btn wip-end-turn-top" data-combatant-id="${c.id}">End Turn</button>` : '')
                + '</span>'
              : `<span class="combat-initiative-badge">Init: ${c.initiativeTotal}</span>`}
          </div>
          <div class="combat-card-stats-group">
            ${c.hasStatBlock === false || compactWip ? '' : `<div class="combat-card-ac-line">AC <strong>${c.ac} / ${c.baseAc}</strong>${modTag('ac')}</div>`}
            <div class="combat-card-stats-row">
              ${_barHtml(c, 'hp', `HP: <strong>${c.hpHidden ? '???' : `${c.currentHp}/${c.maxHp}`}</strong>${c.tempHp ? `<sup class="temp-hp-tag" title="Temporary HP -- absorbs damage before real HP">+${c.tempHp}</sup>` : ''}`, hpPct, compactWip && !readOnly)}
              ${_barHtml(c, 'vp', `VP: <strong>${c.vpHidden ? '???' : `${c.currentVp}/${c.maxVp}`}</strong>`, vpPct, compactWip && !readOnly)}
            </div>
          </div>
          ${c.hasStatBlock === false ? '' : _abilityScoresHtml(c, modTag, { compactWip, readOnly })}
          ${compactWip && !readOnly ? _statEditorHtml(c) : ''}
        </div>
      </div>
      <div class="combat-card-footer">
        <div class="combat-status-badges">${statusBadges}</div>
        ${isActive && !readOnly && !endTurnAtBottom && !endTurnAtTop ? `<button class="end-turn-btn" data-combatant-id="${c.id}">End Turn</button>` : '<div></div>'}
      </div>
      ${expandedHTML}
      ${isActive && !readOnly && endTurnAtBottom ? `<button class="end-turn-btn combat-end-turn-bottom" data-combatant-id="${c.id}">End Turn</button>` : ''}
    </div>`;
}

function renderAbilitiesForCombat(abilities) {
  return abilityList(abilities).map(a =>
    `<div class="ability-entry"><strong>${a.name}</strong>${a.description ? `<span class="ability-desc">: ${a.description}</span>` : ''}</div>`).join('');
}

function renderItemForCombat(itemName) {
  if (!itemName) return '';
  const dbItem = getCachedItems().find(it => it.name === itemName);
  const desc = dbItem ? (dbItem.effect || dbItem.description || '') : '';
  return `<strong>${itemName}</strong>${desc ? `<span class="item-desc">: ${desc}</span>` : ''}`;
}

function renderExpandedSection(c, statusBadges, { compactWip, readOnly, isActive, concentrationHtml = '', dmAnyTime = false } = {}) {
  // --- Feats section (both) ---
  const feats = nameList(c.feats);
  const featsSection = feats.length ? `
    <div class="expanded-feats-section">
      <div class="expanded-section-label">Feats</div>
      <div class="feats-list">
        ${feats.map(f => `<span class="feat-badge">${f}</span>`).join('')}
      </div>
    </div>` : '';

  // --- Trainer action buttons (trainer only) ---
  const hasBenchPokemon = (c.bench ?? _battleState?.bench ?? []).length > 0; // (c.bench: an NPC trainer's own party)
  const ingrainLocked = (_battleState?.combatants ?? []).some(x =>
    x.type === 'pokemon' && x.currentHp > 0 &&
    x.statusEffects.some(se => se.name === 'Ingrain' && se.duration > 0)
  );
  const switchBtn = !hasBenchPokemon ? '' :
    // The shared battle: switching is the trainer's action, on the trainer's own turn (`hasFloor`, bridged by combat-wip.js).
    c.hasFloor === false
      ? `<button class="combat-trainer-action-btn combat-switch-open-btn" disabled title="Switching is ${c.name}'s action -- only on ${c.name}'s turn" style="opacity:0.4;cursor:not-allowed;">⇄ Switch Pokémon</button>`
    : ingrainLocked
      ? `<button class="combat-trainer-action-btn combat-switch-open-btn" disabled title="Cannot switch: a Pokémon is rooted by Ingrain" style="opacity:0.4;cursor:not-allowed;">⇄ Switch Pokémon</button>`
    // Arena Trap / Shadow Tag (combat-wip.js's switchLock): the reason under the button too -- a phone shows no title
    : c.switchLock
      ? `<button class="combat-trainer-action-btn combat-switch-open-btn" disabled title="${c.switchLock}" style="opacity:0.4;cursor:not-allowed;">⇄ Switch Pokémon</button>
         <div class="combat-switch-lock-note" style="flex-basis:100%;font-size:0.8rem;opacity:0.8;">🔒 ${c.switchLock}</div>`
      : `<button class="combat-trainer-action-btn combat-switch-open-btn">⇄ Switch Pokémon</button>`;
  // Own-actions only (open your own bag/buffs, switch YOUR bench) -- meaningless
  // for a participant that isn't the viewer's own, so skipped in readOnly.
  const trainerActionsSection = c.type === 'trainer' && !readOnly ? `
    <div class="expanded-trainer-actions">
      <button class="combat-trainer-action-btn combat-inv-open-btn" data-combatant-id="${c.id}"><img src="assets/Bag.png" alt="Bag" class="combat-inv-icon"> Inventory</button>
      <button class="combat-trainer-action-btn combat-buffs-open-btn" data-combatant-id="${c.id}">💪 Trainer Buffs</button>
      ${switchBtn}
    </div>` : '';

  // --- Info section (pokemon only) ---
  const abilitiesHtml = renderAbilitiesForCombat(c.abilities);
  const itemHtml = renderItemForCombat(c.item);
  const SKILL_STAT = {
    'Athletics': 'STR',
    'Acrobatics': 'DEX', 'Sleight of Hand': 'DEX', 'Stealth': 'DEX',
    'Arcana': 'INT', 'History': 'INT', 'Investigation': 'INT', 'Nature': 'INT', 'Religion': 'INT',
    'Animal Handling': 'WIS', 'Insight': 'WIS', 'Medicine': 'WIS', 'Perception': 'WIS', 'Survival': 'WIS',
    'Deception': 'CHA', 'Intimidation': 'CHA', 'Performance': 'CHA', 'Persuasion': 'CHA'
  };
  const { skills } = skillLists(c.skills, c.expertise);
  const saves = nameList(c.savingThrows);
  const proficiencyDisplay = c.proficiency != null
    ? `+${c.proficiency}${skills.length ? ' — ' + skills.map(skill => {
        const stat = SKILL_STAT[skill];
        return stat ? `${skill} (${stat})` : skill;
      }).join(', ') : ''}`
    : null;
  const savingThrowDisplay = c.proficiency != null && saves.length ? `+${c.proficiency} — ${saves.join(', ')}` : null;
  const movement = speedsText(c.speeds);
  const infoSection = c.type === 'pokemon' ? `
    <div class="expanded-info-section">
      <div class="expanded-section-label">Pokémon Info</div>
      <div class="info-grid">
        ${abilitiesHtml ? `<div class="info-row"><span class="info-label">Abilities</span><div class="info-ability-list">${abilitiesHtml}</div></div>` : ''}
        ${itemHtml     ? `<div class="info-row"><span class="info-label">Item</span><div>${itemHtml}</div></div>` : ''}
        ${c.size       ? `<div class="info-row"><span class="info-label">Size</span><span>${c.size}</span></div>` : ''}
        ${movement     ? `<div class="info-row"><span class="info-label">Movement</span><span>${movement}</span></div>` : ''}
        ${proficiencyDisplay ? `<div class="info-row"><span class="info-label">Proficiency</span><span>${proficiencyDisplay}</span></div>` : ''}
        ${savingThrowDisplay ? `<div class="info-row"><span class="info-label">Saving Throws</span><span>${savingThrowDisplay}</span></div>` : ''}
      </div>
    </div>` : `
    <div class="expanded-info-section">
      <div class="expanded-section-label">Trainer Stats</div>
      <div class="info-grid">
        ${c.size       ? `<div class="info-row"><span class="info-label">Size</span><span>${c.size}</span></div>` : ''}
        ${movement     ? `<div class="info-row"><span class="info-label">Movement</span><span>${movement}</span></div>` : ''}
        ${proficiencyDisplay ? `<div class="info-row"><span class="info-label">Proficiency</span><span>${proficiencyDisplay}</span></div>` : ''}
        ${savingThrowDisplay ? `<div class="info-row"><span class="info-label">Saving Throws</span><span>${savingThrowDisplay}</span></div>` : ''}
      </div>
    </div>`;

  // --- HP / VP adjusters ---
  const typeCalcBtn = _calcButtonHtml(c, compactWip);
  const critRow = c.type === 'pokemon' ? `
      <div class="hpvp-adjust-row" style="margin-top:0.35rem;">
        <span class="hpvp-stat-label">Crit</span>
        <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="crit" data-delta="-1">−</button>
        <input type="number" class="hpvp-input" value="${c.critMod || 0}" data-combatant-id="${c.id}" data-stat="crit">
        <span class="hpvp-max"></span>
        <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="crit" data-delta="1">+</button>
      </div>` : '';
  // HP/VP/AC/ability scores are all already visible on the base (non-expanded)
  // card at all times, so a readOnly viewer loses nothing but the edit widgets
  // themselves by skipping this -- except crit modifier, which only lives here,
  // so that alone gets a plain informational line.
  const hpvpSection = compactWip ? '' : readOnly
    ? (c.type === 'pokemon' ? `
    <div class="expanded-hpvp-section">
      <div class="hpvp-adjust-row"><span class="hpvp-stat-label">Crit Modifier</span><span>${formatMod(c.critMod || 0)}</span></div>
    </div>` : '')
    : `
    <div class="expanded-hpvp-section">
      <div class="expanded-section-label">Adjust Stats</div>
      <div class="hpvp-hpvp-wrapper">
        <div class="hpvp-hpvp-left ${compactWip ? 'hpvp-hpvp-left--stacked' : ''}">
          <div class="hpvp-hpvp-rows">
            <div class="hpvp-adjust-row">
              <span class="hpvp-stat-label">HP</span>
              <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="hp" data-delta="-1">−</button>
              <input type="number" class="hpvp-input" value="${c.currentHp}" min="0" max="${c.maxHp}" data-combatant-id="${c.id}" data-stat="hp">
              <span class="hpvp-max">/ ${c.maxHp}</span>
              <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="hp" data-delta="1">+</button>
            </div>
            <div class="hpvp-adjust-row" style="margin-top:0.35rem;">
              <span class="hpvp-stat-label">VP</span>
              <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="vp" data-delta="-1">−</button>
              <input type="number" class="hpvp-input" value="${c.currentVp}" min="0" max="${c.maxVp}" data-combatant-id="${c.id}" data-stat="vp">
              <span class="hpvp-max">/ ${c.maxVp}</span>
              <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="vp" data-delta="1">+</button>
            </div>
          </div>
          ${typeCalcBtn}
        </div>
        <div class="hpvp-hpvp-right">
          <div class="hpvp-adjust-row">
            <span class="hpvp-stat-label">AC</span>
            <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="ac" data-delta="-1">−</button>
            <input type="number" class="hpvp-input" value="${c.ac}" data-combatant-id="${c.id}" data-stat="ac">
            <span class="hpvp-max">/ ${c.baseAc}</span>
            <button class="hpvp-btn" data-combatant-id="${c.id}" data-stat="ac" data-delta="1">+</button>
          </div>
          ${critRow}
        </div>
      </div>
    </div>`;

  // --- Stat adjusters (all combatants) ---
  const statNames = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
  const statKeys  = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
  const modKeys   = ['strMod', 'dexMod', 'conMod', 'intMod', 'wisMod', 'chaMod'];
  const statItems = statNames.map((name, i) => `
    <div class="stat-adjust-item">
      <div class="stat-adjust-name">${name} <small>${formatMod(c[modKeys[i]])}</small></div>
      <div class="stat-adjust-controls">
        <button class="stat-delta-btn" data-combatant-id="${c.id}" data-stat="${statKeys[i]}" data-delta="-1">−</button>
        <input type="number" class="stat-adjust-val" value="${c[statKeys[i]]}" data-combatant-id="${c.id}" data-stat="${statKeys[i]}">
        <button class="stat-delta-btn" data-combatant-id="${c.id}" data-stat="${statKeys[i]}" data-delta="1">+</button>
      </div>
    </div>`).join('');

  // Purely an editing widget -- the same scores + modifiers it edits are already
  // shown in the base card's mods row, so readOnly just drops it, no info lost.
  const statSection = readOnly || compactWip ? '' : `
    <div class="expanded-stats-adj-section">
      <div class="expanded-section-label">Modify Stats</div>
      <div class="stat-adjust-grid">
        ${statItems}
      </div>
    </div>`;

  // --- Status section ---
  const allEffects = ['Poison', 'Burn', 'Confusion', 'Paralysis', 'Sleep', 'Freeze'];
  const addStatusBtns = allEffects
    .filter(eff => !c.statusEffects.find(s => s.name === eff))
    .map(eff => `<button class="add-status-btn" data-combatant-id="${c.id}" data-effect="${eff}">${eff}</button>`)
    .join('');

  // Badges themselves already show in the footer regardless of readOnly (every
  // shared status is clickable for its own detail popup, ownership aside -- see
  // combat-wip.js's global _bindStatusBadgeClicks); this section is only the
  // ADD-a-status controls, plus the hint, so readOnly keeps the hint (when
  // there's something to tap) and drops everything else.
  const statusSection = readOnly
    ? (statusBadges ? `
    <div class="expanded-status-section">
      <div class="expanded-section-label">Status Effects</div>
      <div class="status-remove-hint">Tap a badge for its details</div>
    </div>` : '')
    : `
    <div class="expanded-status-section">
      <div class="expanded-section-label">Status Effects</div>
      <div class="add-status-btns">
        ${addStatusBtns}
        <button class="add-status-btn combat-custom-status-btn" data-combatant-id="${c.id}">+ Custom…</button>
      </div>
      <div class="custom-status-form" id="customStatusForm_${c.id}" style="display:none;">
        <input type="text" class="custom-status-name-input" placeholder="Condition name…" maxlength="40">
        <input type="text" class="custom-status-effect-input" placeholder="Effect description (optional)…" maxlength="140">
        <button class="add-status-btn" data-combatant-id="${c.id}" data-action="addCustomStatus">Add</button>
        <button class="add-status-btn" data-combatant-id="${c.id}" data-action="cancelCustomStatus">Cancel</button>
      </div>
      ${statusBadges ? `<div class="status-remove-hint">${compactWip ? 'Tap a badge to see what it does (and remove it)' : 'Tap a badge to remove it'}</div>` : ''}
    </div>`;

  // --- Concentration section (the shared battle only) ---
  const concentrationSection = compactWip ? `
    <div class="expanded-status-section expanded-concentration-section">
      <div class="expanded-section-label">Concentration</div>
      ${concentrationHtml
        ? `<div class="concentration-items">${concentrationHtml}</div>`
        : '<div class="status-remove-hint">Not concentrating on anything</div>'}
    </div>` : '';

  // --- Moves section (a Pokemon's -- or a trainer the DM gave moves to, battle-live.js's Edit) ---
  const movesSection = (c.moves || []).length > 0 ? `
    <div class="expanded-moves-section">
      <div class="expanded-section-label">Moves</div>
      <div class="expanded-moves-list">
        ${c.moves.map(moveName => {
          // (not while it's a free release / Outrage's next rampage round -- see _rechargeInfo in showCombatMoveDetails)
          const rs = !c.releasableMoves?.[moveName] && c.rechargeStates && c.rechargeStates[moveName];
          const isLocked = rs && rs.chargesLeft <= 0;
          const isDice = rs && rs.type === 'DICE';
          let chargeText = '';
          if (rs) {
            if (isDice) chargeText = isLocked ? ' (spent)' : ` (${rs.range})`;
            else chargeText = ` (${rs.chargesLeft}/${rs.maxCharges} ${rs.type})`;
          }
          const isDiceLocked = isDice && isLocked;
          // Shared combat only (bonusActionUsed is bridged from the session) -- the one bonus action
          // per round is spent, so every bonus-action move waits until this combatant's next turn.
          const bonusSpent = (!!c.bonusActionUsed || !!c.bonusActionBlockedBy) && _isBonusActionMove(moveName, c);
          const label = `${moveName}${chargeText}${bonusSpent ? (c.bonusActionBlockedBy ? ' (no bonus actions)' : ' (bonus action used)') : ''}`
            + (c.repeatBlocked?.moves?.includes(moveName) ? ` (${c.repeatBlocked.ability}: used last round)` : '');
          // A foreign card (see readOnly, above): no move-use flow, but tapping a move opens its popup to read, with
          // Use Move off (combat-wip.js -> showMoveDetailsReadOnly). The owner's move handler only listens inside #battleList, which a foreign card is never in.
          if (readOnly) {
            // Coloured by type like the owner's own buttons (applyMoveColors only runs on the viewer's own card).
            const mv = _moveMap?.get(moveName);
            const bg = mv ? getMoveTypeColor(mv.type) : '';
            const style = bg ? ` style="background-color:${bg};color:${getTextColorForBackground(bg)}"` : '';
            return `<div class="combat-move-row"><button type="button" class="combat-move-item combat-move-view" data-move="${moveName}" data-combatant-id="${c.id}"${style} title="See ${moveName}">${label}</button></div>`;
          }
          return `<div class="combat-move-row">
            <button class="combat-move-item ${isLocked || bonusSpent ? 'move-locked' : ''} ${isDiceLocked ? 'move-dice-locked' : ''}"
              data-move="${moveName}" data-combatant-id="${c.id}"
              data-is-dice-locked="${isDiceLocked ? 'true' : ''}"
              data-recharge-range="${isDice ? (rs.range || '') : ''}"
              ${(isLocked && !isDice) || bonusSpent ? 'disabled' : ''}
            >${label}</button></div>`;
        }).join('')}
      </div>
    </div>` : '';

  // --- Basic actions (shared battle only) ---
  // Disengage for everyone, Attack for trainers (they have no moves). Both spend the action, so they lock once
  // it's used (`actionUsed`, bridged from the session) and outside this combatant's own turn.
  // The DM's own creatures: open out of turn too (asked first -- _okOutOfTurn).
  const actionLocked = (!isActive && !dmAnyTime) || !!c.actionUsed;
  const basicActionsSection = compactWip && !readOnly ? `
    <div class="expanded-basic-actions-section">
      <div class="expanded-section-label">Actions</div>
      <div class="expanded-basic-actions">
        <button class="combat-basic-action-btn" data-action="disengage" data-combatant-id="${c.id}" ${actionLocked ? 'disabled' : ''}
          title="Use your action to move away without provoking opportunity attacks or reactions">🏃 Disengage</button>
        <button class="combat-basic-action-btn" data-action="dash" data-combatant-id="${c.id}" ${actionLocked ? 'disabled' : ''}
          title="Use your action to double your movement for the rest of this turn">💨 Dash${c.dashed ? ' (on)' : ''}</button>
        ${c.type === 'trainer' ? `<button class="combat-basic-action-btn" data-action="attack" data-combatant-id="${c.id}" ${actionLocked ? 'disabled' : ''}
          title="Melee attack: 1d6 + STR">⚔️ Attack</button>` : ''}
        ${(() => {
          // An ability the creature uses on its own turn (Healing Rain, Between Worlds...) -- ability-mods.js.
          const used = activatedAbilityEffects(c);
          return used.length ? `<button class="combat-basic-action-btn" data-action="ability" data-combatant-id="${c.id}" ${isActive || dmAnyTime ? '' : 'disabled'}
            title="Use ${used[0].ability}">🌀 ${used[0].ability}</button>` : '';
        })()}
        ${c.type === 'pokemon' ? eatableItemsOf(c).map((it) => {
          const free = !!it.use.trigger;
          const off = !(isActive || dmAnyTime) || (!free && (!!c.bonusActionUsed || !!c.bonusActionBlockedBy));
          return `<button class="combat-basic-action-btn" data-action="eat:${it.name}" data-combatant-id="${c.id}" ${off ? 'disabled' : ''}
            title="${free ? 'Free' : 'Its bonus action'}">🍓 Eat ${it.name}</button>`;
        }).join('') : ''}
        ${abilityGateToggles(c).map((g, i) => `<button class="combat-basic-action-btn" data-action="ability-gate:${i}" data-combatant-id="${c.id}"
          title="${g.ability}: switch this on or off">👁 ${g.text}: ${g.on ? 'yes' : 'no'}</button>`).join('')}
        ${c.mischief?.next ? `<button class="combat-basic-action-btn" data-action="mischief-next" data-combatant-id="${c.id}"
          title="${c.mischief.ability}: it may take its turn whenever it wants">🎭 ${c.mischief.next}</button>` : ''}
        ${c.mischief?.last ? `<button class="combat-basic-action-btn" data-action="mischief-last" data-combatant-id="${c.id}"
          title="${c.mischief.ability}: it may take its turn whenever it wants">🎭 Go last</button>` : ''}
      </div>
    </div>` : '';

  return `
    <div class="combat-card-expanded" id="expanded_${c.id}">
      ${featsSection}
      ${infoSection}
      ${hpvpSection}
      ${statSection}
      ${statusSection}
      ${concentrationSection}
      ${trainerActionsSection}
      ${basicActionsSection}
      ${movesSection}
    </div>`;
}

// ============================================================================
// CSS
// ============================================================================

function getCombatCSS() {
  return `
    .combat-page {
      min-height: 100vh;
      background: #1e0808;
      background-image: radial-gradient(circle at 1px 1px, rgba(255,255,255,0.04) 1px, transparent 0);
      background-size: 32px 32px;
      color: #e0e0e0;
      font-family: inherit;
      padding-bottom: 2rem;
      padding-top: 3.5rem;
    }
    .combat-header-bar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 0.8rem 1rem;
      background: #1e0808;
      border-bottom: 1px solid rgba(255,255,255,0.15);
      position: fixed; top: 0; left: 0; right: 0; z-index: 100;
    }
    /* Absolutely positioned against the bar itself (already position:fixed,
       so it's the containing block) rather than left in the flex flow --
       justify-content:space-between only centers this when the button on
       each side happens to match in width, which Setup/Initiative/Battle's
       differing left+right buttons never do. */
    .combat-header-title {
      position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
      display: flex; align-items: center; gap: 0.4rem;
      font-size: 1.2rem; font-weight: 700; color: #FFD700; text-transform: uppercase; letter-spacing: 1px;
      white-space: nowrap;
    }
    .combat-header-title img { height: 1.6em; width: auto; }
    .combat-round-label { font-size: 1rem; font-weight: 700; color: #a0a0c0; }
    .combat-back-btn {
      background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2);
      color: #e0e0e0; padding: 0.4rem 0.8rem; border-radius: 6px; cursor: pointer; font-size: 0.9rem;
    }
    .combat-end-btn {
      background: linear-gradient(135deg, #c0392b, #922b21); border: none;
      color: #fff; padding: 0.4rem 0.8rem; border-radius: 6px; cursor: pointer; font-size: 0.9rem; font-weight: 600;
    }
    .combat-wip-btn {
      background: linear-gradient(135deg, #8e44ad, #5b2c6f); border: none;
      color: #fff; padding: 0.4rem 0.8rem; border-radius: 6px; cursor: pointer; font-size: 0.9rem; font-weight: 600;
    }

    /* SETUP */
    .combat-setup-container { max-width: 600px; margin: 0 auto; padding: 1rem; }
    .setup-section-label { font-size: 0.7rem; font-weight: 700; letter-spacing: 1.5px; color: #888; text-transform: uppercase; margin: 1.2rem 0 0.4rem 0; }
    .setup-trainer-card { display: flex; align-items: center; gap: 0.8rem; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,215,0,0.3); border-radius: 10px; padding: 0.8rem 1rem; }
    .setup-trainer-card img { width: 56px; height: 56px; object-fit: contain; border-radius: 8px; background: rgba(255,255,255,0.05); }
    .setup-trainer-name { font-weight: 700; font-size: 1rem; }
    .setup-trainer-level { font-size: 0.85rem; color: #aaa; }
    .setup-pokemon-list { display: flex; flex-direction: column; gap: 0.5rem; }
    .setup-pokemon-card {
      display: flex; align-items: center; gap: 0.8rem;
      background: rgba(255,255,255,0.04); border: 2px solid rgba(255,255,255,0.1);
      border-radius: 10px; padding: 0.6rem 0.8rem; cursor: pointer; transition: all 0.2s; position: relative;
    }
    .setup-pokemon-card.selected { border-color: #4CAF50; background: rgba(76,175,80,0.12); }
    .setup-check { position: absolute; top: 6px; right: 8px; font-size: 1rem; color: #4CAF50; opacity: 0; transition: opacity 0.2s; }
    .setup-pokemon-card.selected .setup-check { opacity: 1; }
    .setup-pokemon-card img,
    .setup-pokemon-card video { width: 48px; height: 48px; object-fit: contain; }
    .setup-pokemon-name { font-weight: 600; font-size: 0.95rem; }
    .setup-pokemon-level { font-size: 0.8rem; color: #aaa; }
    .setup-pokemon-types { display: flex; gap: 4px; margin-top: 2px; }
    .setup-empty { color: #888; font-style: italic; padding: 1rem; text-align: center; }
    .combat-start-btn {
      display: block; width: 100%; margin-top: 1.5rem; padding: 0.9rem;
      background: linear-gradient(135deg, #667eea, #764ba2); color: #fff;
      border: none; border-radius: 10px; font-size: 1.1rem; font-weight: 700; cursor: pointer; transition: all 0.2s;
    }
    .combat-start-btn:disabled { background: rgba(255,255,255,0.1); color: #666; cursor: not-allowed; }

    /* INITIATIVE */
    .initiative-container { max-width: 600px; margin: 0 auto; padding: 1rem; }
    .initiative-instructions { font-size: 0.85rem; color: #aaa; margin-bottom: 1rem; }
    .initiative-list { display: flex; flex-direction: column; gap: 0.6rem; }
    .initiative-row {
      display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;
      background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 0.6rem 0.8rem;
    }
    .initiative-img { width: 44px; height: 44px; object-fit: contain; flex-shrink: 0; }
    .initiative-info { flex: 1; min-width: 100px; }
    .initiative-name { font-weight: 600; font-size: 0.95rem; }
    .initiative-level { font-size: 0.75rem; color: #aaa; }
    .initiative-score-label { font-size: 0.8rem; color: #aaa; }
    .initiative-roll-group { display: flex; align-items: center; gap: 0.4rem; flex-wrap: nowrap; }
    .initiative-roll-btn { background: linear-gradient(135deg, #FFD700, #FFA500); color: #000; border: none; border-radius: 6px; padding: 0.35rem 0.65rem; font-weight: 700; font-size: 0.85rem; cursor: pointer; }
    .initiative-roll-input, .initiative-bonus-input { width: 52px; padding: 0.3rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e0e0e0; text-align: center; font-size: 0.9rem; }
    .initiative-plus, .initiative-equals { font-size: 0.9rem; color: #aaa; }
    .initiative-equals strong { color: #FFD700; font-size: 1rem; }

    /* BATTLE CARDS */
    .battle-list { max-width: 700px; margin: 0 auto; padding: 0.8rem; display: flex; flex-direction: column; gap: 0.6rem; }
    .combat-card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; overflow: hidden; transition: border-color 0.2s, box-shadow 0.2s; }
    .combat-card--active { border: 2px solid #FFD700; box-shadow: 0 0 12px rgba(255,215,0,0.4); }
    .combat-card--fainted { opacity: 0.5; filter: grayscale(0.6); }
    .combat-card-main { display: flex; gap: 0.7rem; padding: 0.7rem; cursor: pointer; }
    /* Portrait + (compactWip only) Init badge, stacked directly under the image --
       not a stats-row entry, so it never pushes STR/DEX/CON/INT/WIS/CHA around. */
    .combat-card-portrait-col { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; flex-shrink: 0; }
    .combat-card-img { width: 60px; height: 60px; object-fit: contain; flex-shrink: 0; border-radius: 8px; background: rgba(255,255,255,0.04); }
    .combat-card-body { flex: 1; min-width: 0; }
    .combat-card-name-row { display: flex; align-items: center; flex-wrap: wrap; gap: 0.3rem; margin-bottom: 0.35rem; }
    .combat-card-name { font-weight: 700; font-size: 1rem; }
    .fainted-name { text-decoration: line-through; color: #888; }
    .combat-card-level { font-size: 0.78rem; color: #aaa; }
    .combat-initiative-badge { margin-left: auto; font-size: 0.72rem; color: #FFD700; font-weight: 600; }
    .combat-initiative-badge--under-portrait { margin-left: 0; font-size: 0.62rem; white-space: nowrap; }
    .combat-card-stats-group { background: rgba(255,255,255,0.04); border-radius: 6px; padding: 0.2rem 0.45rem; margin-bottom: 0.2rem; }
    .combat-card-ac-line { font-size: 0.76rem; color: #c0c0c0; margin-bottom: 0.18rem; }
    .stat-mod-tag { font-size: 0.62rem; font-weight: 800; margin-left: 2px; }
    .stat-mod-tag.up { color: #2ecc71; }
    .stat-mod-tag.down { color: #e74c3c; }
    .temp-hp-tag { font-size: 0.62rem; font-weight: 800; margin-left: 2px; color: #6ec6ff; }
    .combat-card-stats-row { display: flex; flex-wrap: wrap; gap: 0.5rem; font-size: 0.82rem; }
    .combat-mods-row { display: grid; grid-template-columns: repeat(3, 1fr); font-size: 0.78rem; color: #c0c0c0; gap: 0.25rem 0.3rem; }
    .combat-mods-row small { color: #888; margin-left: 1px; }
    .stat-bar-wrap { display: flex; align-items: center; gap: 0.3rem; }
    .mini-bar { width: 48px; height: 5px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden; }
    .combat-inv-add-btn { width: 100%; margin: 0.4rem 0 0.6rem; padding: 0.5rem; border-radius: 10px; border: 1px dashed rgba(255,215,0,0.55); background: rgba(255,215,0,0.08); color: #ffd700; font-weight: 700; cursor: pointer; }
    .combat-inv-add { display: flex; flex-direction: column; gap: 0.5rem; }
    .combat-inv-add-tabs { display: flex; gap: 0.4rem; }
    .combat-inv-add-tabs button { flex: 1; padding: 0.4rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.05); color: inherit; cursor: pointer; font-weight: 600; }
    .combat-inv-add-tabs button.active { background: rgba(255,215,0,0.15); border-color: rgba(255,215,0,0.6); color: #ffd700; }
    .combat-inv-add-input { width: 100%; box-sizing: border-box; padding: 0.5rem 0.6rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); background: rgba(0,0,0,0.3); color: inherit; font: inherit; }
    .combat-inv-add-suggest { display: flex; flex-direction: column; gap: 2px; max-height: 180px; overflow-y: auto; margin-top: 0.3rem; }
    .combat-inv-add-suggest button { display: flex; justify-content: space-between; gap: 0.5rem; padding: 0.35rem 0.5rem; border: none; border-radius: 6px; background: rgba(255,255,255,0.05); color: inherit; text-align: left; cursor: pointer; font: inherit; font-size: 0.85rem; }
    .combat-inv-add-suggest button:hover { background: rgba(255,215,0,0.12); }
    .combat-inv-add-suggest small { opacity: 0.6; }
    .combat-inv-add-none { font-size: 0.8rem; opacity: 0.7; }
    .combat-inv-add-row { display: flex; align-items: flex-end; gap: 0.6rem; }
    .combat-inv-add-row label { display: flex; flex-direction: column; font-size: 0.8rem; gap: 0.2rem; }
    .combat-inv-add-qty { width: 80px; }
    .combat-inv-add-confirm { flex: 1; }
    .mini-bar-fill { height: 100%; border-radius: 3px; transition: width 0.3s; }
    .mini-bar.mini-bar--unknown { background: repeating-linear-gradient(45deg, rgba(255,255,255,0.1) 0 4px, rgba(255,255,255,0.03) 4px 8px); }
    .hp-bar { background: #4CAF50; }
    .vp-bar { background: #2196F3; }
    .combat-card-footer {
      display: flex; align-items: center; justify-content: space-between;
      padding: 0.4rem 0.7rem; background: rgba(0,0,0,0.2); border-top: 1px solid rgba(255,255,255,0.06); min-height: 36px;
    }
    .combat-status-badges { display: flex; gap: 0.3rem; flex-wrap: wrap; }
    .status-badge { padding: 2px 8px; border-radius: 12px; font-size: 0.72rem; font-weight: 600; cursor: pointer; }
    .status-poison   { background: rgba(160,64,160,0.8);  color: #fff; }
    .status-burn     { background: rgba(240,80,20,0.8);   color: #fff; }
    .status-confusion{ background: rgba(255,215,0,0.8);   color: #000; }
    .status-paralysis{ background: rgba(255,200,0,0.8);   color: #000; }
    .status-sleep    { background: rgba(100,100,180,0.8); color: #fff; }
    .status-freeze   { background: rgba(88,200,237,0.8);  color: #000; }
    .end-turn-btn {
      background: linear-gradient(135deg, #e67e22, #d35400); color: #fff;
      border: none; border-radius: 6px; padding: 0.3rem 0.7rem; font-size: 0.82rem; font-weight: 600; cursor: pointer;
    }

    /* EXPANDED SECTION */
    .combat-card-expanded { background: rgba(0,0,0,0.3); border-top: 1px solid rgba(255,255,255,0.07); }
    .expanded-info-section,
    .expanded-hpvp-section,
    .expanded-stats-adj-section,
    .expanded-status-section,
    .expanded-moves-section { padding: 0.6rem 0.8rem; border-bottom: 1px solid rgba(255,255,255,0.05); }
    .expanded-moves-section { border-bottom: none; }
    .expanded-section-label { font-size: 0.65rem; font-weight: 700; letter-spacing: 1px; color: #888; text-transform: uppercase; margin-bottom: 0.35rem; }

    /* Info grid */
    .info-grid { display: flex; flex-direction: column; gap: 0.2rem; }
    .info-row { display: flex; gap: 0.5rem; font-size: 0.82rem; }
    .info-label { color: #aaa; min-width: 68px; flex-shrink: 0; font-weight: 600; }
    .info-ability-list { display: flex; flex-direction: column; gap: 0.15rem; }
    .ability-entry { line-height: 1.35; }
    .ability-desc { color: #b0b0b0; font-weight: 400; }
    .item-desc { color: #b0b0b0; font-weight: 400; }

    /* HP/VP adjusters */
    .hpvp-adjust-row { display: flex; align-items: center; gap: 0.4rem; }
    .hpvp-stat-label { font-size: 0.78rem; font-weight: 700; color: #aaa; min-width: 20px; }
    .hpvp-btn { width: 26px; height: 26px; flex-shrink: 0; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0; border-radius: 6px; cursor: pointer; font-size: 1.1rem; display: flex; align-items: center; justify-content: center; }
    .hpvp-input { width: 52px; padding: 0.22rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e0e0e0; text-align: center; font-size: 0.9rem; }
    .hpvp-max { font-size: 0.82rem; color: #aaa; }

    /* Stat adjusters */
    .stat-adjust-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.4rem; }
    .stat-adjust-item { background: rgba(255,255,255,0.04); border-radius: 6px; padding: 0.35rem 0.4rem; }
    .stat-adjust-name { font-size: 0.72rem; font-weight: 700; color: #ccc; margin-bottom: 0.2rem; }
    .stat-adjust-name small { color: #888; font-weight: 400; }
    .stat-adjust-controls { display: flex; align-items: center; gap: 0.3rem; }
    .stat-delta-btn { width: 22px; height: 22px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); color: #e0e0e0; border-radius: 4px; cursor: pointer; font-size: 1rem; display: flex; align-items: center; justify-content: center; padding: 0; line-height: 1; }
    .stat-adjust-val { width: 42px; padding: 0.18rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); border-radius: 4px; color: #e0e0e0; text-align: center; font-size: 0.82rem; }

    /* Status */
    .add-status-btns { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-bottom: 0.3rem; }
    .add-status-btn { padding: 0.22rem 0.55rem; font-size: 0.75rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); color: #e0e0e0; border-radius: 12px; cursor: pointer; }
    .custom-status-form { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: center; margin-bottom: 0.4rem; }
    .custom-status-name-input { width: 110px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0; border-radius: 6px; padding: 0.22rem 0.5rem; font-size: 0.75rem; }
    .custom-status-effect-input { flex: 1; min-width: 130px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0; border-radius: 6px; padding: 0.22rem 0.5rem; font-size: 0.75rem; }
    .status-custom { background: rgba(150,100,220,0.3); color: #d4aaff; border: 1px solid rgba(180,130,255,0.5); }
    .status-custom-expanded { display: inline-flex; flex-direction: column; padding: 3px 8px; line-height: 1.3; }
    .status-custom-name { font-size: 0.72rem; font-weight: 700; }
    .status-custom-desc { font-size: 0.63rem; font-weight: 400; opacity: 0.9; }
    .status-remove-hint { font-size: 0.68rem; color: #888; }
    /* Groups every currently-active concentration effect (Sharpen's dice bonus, and
       any future concentration move alongside it) under one labeled umbrella instead
       of listing each as its own separate badge -- each stays individually clickable. */
    .status-concentration-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 3px 8px 3px 6px; border-radius: 12px; background: rgba(80,120,220,0.18); border: 1px solid rgba(120,150,255,0.4); }
    .status-concentration-group-label { font-size: 0.68rem; font-weight: 700; color: #a8c0ff; margin-right: 2px; }

    /* Moves */
    .expanded-moves-list { display: flex; flex-wrap: wrap; gap: 0.35rem; }
    .combat-move-row { display: flex; align-items: center; gap: 0.3rem; }
    .combat-move-item { padding: 0.3rem 0.7rem; border-radius: 14px; border: none; font-size: 0.78rem; font-weight: 600; cursor: pointer; transition: transform 0.1s; background: #888; color: #fff; }
    .combat-move-item:active { transform: scale(0.95); }
    .combat-move-item.move-locked { opacity: 0.4; cursor: not-allowed; background: #555 !important; color: #999 !important; }
    .combat-move-item.move-dice-locked { opacity: 0.7; cursor: pointer; background: rgba(255,165,0,0.15) !important; color: #FFA500 !important; border: 1px solid rgba(255,165,0,0.5) !important; }
    .combat-move-item.move-dice-locked:active { transform: scale(0.95); }


    /* MOVE POPUP */
    .combat-popup-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.75); z-index: 1000; justify-content: center; align-items: center; backdrop-filter: blur(3px); }
    .combat-popup-content { background: #1e1e34; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; max-width: 560px; width: 92%; max-height: 85vh; overflow-y: auto; position: relative; box-shadow: 0 10px 40px rgba(0,0,0,0.6); }
    .combat-move-popup-header { padding: 1.1rem 1.2rem; border-radius: 16px 16px 0 0; border-bottom: 2px solid rgba(0,0,0,0.3); display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; position: relative; }
    .combat-move-popup-header h2 { margin: 0; font-size: 1.4rem; font-weight: 900; text-transform: uppercase; }
    .combat-move-type-badge { padding: 0.2rem 0.7rem; border-radius: 12px; font-size: 0.85rem; font-weight: 700; background: rgba(255,255,255,0.25); }
    .combat-popup-close { position: absolute; top: 0.8rem; right: 0.8rem; background: rgba(0,0,0,0.3); border: none; border-radius: 50%; width: 32px; height: 32px; font-size: 1.2rem; font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; }
    .combat-move-popup-body { padding: 1rem 1.2rem; }
    .combat-move-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 0.4rem; margin-bottom: 0.8rem; font-size: 0.88rem; }
    .combat-move-description { background: rgba(255,255,255,0.06); border-radius: 8px; padding: 0.7rem; font-size: 0.88rem; line-height: 1.5; margin-bottom: 0.6rem; }
    .combat-move-higher { font-size: 0.82rem; margin-bottom: 0.8rem; opacity: 0.85; }
    .combat-move-rolls-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 1rem; background: rgba(255,255,255,0.05); border-radius: 8px; padding: 0.7rem; margin-bottom: 1rem; font-size: 0.88rem; }
    .combat-roll-bonus { font-size: 1.15em; font-weight: bold; }
    .combat-roll-breakdown { font-size: 0.75em; opacity: 0.8; margin-top: 0.2rem; }
    .combat-use-move-btn { width: 100%; padding: 0.75rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 8px; font-size: 1rem; font-weight: 700; cursor: pointer; }
    .combat-move-held-items { background: rgba(255,255,255,0.06); border-radius: 8px; padding: 0.7rem; font-size: 0.88rem; line-height: 1.5; margin-bottom: 0.6rem; }
    .battle-dice-container, .tactician-container, .commander-container { background: rgba(255,255,255,0.06); border-radius: 8px; padding: 0.7rem; margin-bottom: 0.6rem; font-size: 0.88rem; }
    .tactician-ability, .commander-ability { padding: 0.35rem 0; border-top: 1px solid rgba(255,255,255,0.1); margin-top: 0.3rem; }
    .use-battle-dice-button, .use-tactician-button, .use-commander-button { padding: 0.3rem 0.7rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 0.82rem; font-weight: 700; }
    .use-battle-dice-button:disabled, .use-tactician-button:disabled, .use-commander-button:disabled { opacity: 0.4; cursor: not-allowed; }
    .tactician-input { width: 50px; padding: 0.2rem 0.4rem; background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.3); border-radius: 4px; color: inherit; font-size: 0.88rem; text-align: center; }
    .tp-dot, .commander-dot { width: clamp(10px,2vw,14px); height: clamp(10px,2vw,14px); border-radius: 50%; display: inline-block; box-shadow: 0 2px 4px rgba(0,0,0,0.3); }
    .tp-dot.filled, .commander-dot.filled { background: linear-gradient(135deg,#4CAF50,#45A049); border: 2px solid #FFDE00; box-shadow: 0 0 8px rgba(76,175,80,0.6); }
    .tp-dot.empty, .commander-dot.empty { background: rgba(100,100,100,0.4); border: 2px solid rgba(150,150,150,0.5); }

    /* FEATS */
    .expanded-feats-section { padding: 0.5rem 0.8rem; border-bottom: 1px solid rgba(255,255,255,0.05); }
    .feats-list { display: flex; flex-wrap: wrap; gap: 0.3rem; }
    .feat-badge { background: rgba(255,215,0,0.12); border: 1px solid rgba(255,215,0,0.3); color: #FFD700; padding: 2px 8px; border-radius: 10px; font-size: 0.72rem; font-weight: 600; }

    /* TRAINER ACTIONS */
    .expanded-trainer-actions { display: flex; gap: 0.5rem; padding: 0.6rem 0.8rem; border-bottom: 1px solid rgba(255,255,255,0.05); flex-wrap: wrap; }
    .combat-trainer-action-btn { padding: 0.38rem 0.85rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.18); color: #e0e0e0; border-radius: 8px; cursor: pointer; font-size: 0.82rem; font-weight: 600; transition: background 0.15s; }
    .combat-trainer-action-btn:hover { background: rgba(255,255,255,0.14); }

    /* BAG ICON */
    .combat-inv-icon { width: 18px; height: 18px; object-fit: contain; vertical-align: middle; margin-right: 2px; }

    /* TRAINER-INFO STYLE POPUPS */
    .popup-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.7); z-index: 2000; justify-content: center; align-items: center; backdrop-filter: blur(3px); }
    .popup-content { background: linear-gradient(160deg,var(--surface-solid),var(--surface-solid-deep)); border: 1px solid var(--border-accent); border-radius: 20px; padding: clamp(1.5rem,3vw,2.5rem); max-width: min(90vw,600px); max-height: 80vh; overflow-y: auto; position: relative; box-shadow: 0 15px 40px rgba(0,0,0,0.8); width: 92%; }
    .popup-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: clamp(1rem,2vh,1.5rem); padding-bottom: clamp(0.75rem,1.5vh,1rem); border-bottom: 1px solid var(--border-accent); }
    .popup-title { font-size: clamp(1.3rem,3vw,1.8rem); font-weight: 900; text-transform: uppercase; letter-spacing: 1px; color: #FFDE00; text-shadow: 0 2px 4px rgba(0,0,0,0.8); }
    .popup-close { background: linear-gradient(135deg,#EE1515,#C91010); color: #fff; border: 2px solid #333; border-radius: 50%; width: clamp(35px,7vw,45px); height: clamp(35px,7vw,45px); font-size: clamp(1.2rem,2.5vw,1.6rem); font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.3s; flex-shrink: 0; }
    .popup-close:hover { transform: scale(1.1) rotate(90deg); box-shadow: 0 5px 15px rgba(0,0,0,0.4); }
    .popup-body { color: #e0e0e0; font-size: clamp(0.95rem,2vw,1.1rem); line-height: 1.6; }

    /* INVENTORY POPUP */
    .combat-inv-popup-content { max-width: min(90vw,900px); height: 82vh; max-height: 85vh; padding: 0; overflow: hidden; display: flex; flex-direction: column; }
    .inventory-popup-content { display: flex; height: 100%; flex: 1; overflow: hidden; min-height: 400px; }
    .inventory-sidebar { width: clamp(200px,35%,400px); background: linear-gradient(135deg,#2c2c2c,#252525); color: #fff; display: flex; flex-direction: column; border-right: 2px solid #333; overflow: hidden; }
    .inventory-title { padding: clamp(1rem,2vh,1.5rem); margin: 0; background: linear-gradient(135deg,#EE1515,#C91010); color: #fff; font-size: clamp(1.2rem,3vw,1.8rem); font-weight: 900; text-align: center; border-bottom: 2px solid #333; text-transform: uppercase; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.5); }
    .inventory-categories { list-style: none; padding: 0; margin: 0; overflow-y: auto; flex: 1; }
    .category-header { padding: clamp(0.75rem,2vh,1rem) clamp(1rem,2.5vw,1.4rem); background: #3a3a3a; cursor: pointer; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #444; transition: all 0.2s; font-size: clamp(0.8rem,1.9vw,1rem); font-weight: 700; }
    .category-header:hover { background: #4a4a4a; }
    .category-header.active { background: linear-gradient(135deg,#EE1515,#C91010); color: #fff; }
    .arrow { transition: transform 0.2s; font-size: 0.85rem; }
    .category-header.active .arrow { transform: rotate(90deg); }
    .item-list { background: #2c2c2c; padding: 0; max-height: 0; overflow: hidden; transition: max-height 0.3s ease; }
    .item-list.expanded { max-height: 500px; overflow-y: auto; }
    .inventory-list-item { padding: clamp(0.5rem,1.5vh,0.75rem) clamp(1.2rem,3vw,1.8rem); cursor: pointer; transition: all 0.2s; border-left: 3px solid transparent; color: #ddd; font-size: clamp(0.78rem,1.8vw,0.9rem); }
    .inventory-list-item:hover { background: #3a3a3a; border-left-color: #EE1515; color: #fff; }
    .inventory-list-item.selected { background: #EE1515; color: #fff; border-left-color: #fff; font-weight: 700; }
    .inventory-search-wrapper { padding: 0.6rem 0.8rem; }
    .inventory-search-input { width: 100%; padding: 0.45rem 0.7rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; font-size: 0.88rem; box-sizing: border-box; outline: none; }
    .inventory-search-input:focus { border-color: #EE1515; }
    .inventory-search-results { list-style: none; padding: 0; margin: 0; overflow-y: auto; display: none; }
    .inventory-search-results.active { display: block; }
    .inventory-search-no-results { padding: 0.75rem 1rem; color: #999; font-size: 0.88rem; text-align: center; }
    .inventory-main { flex: 1; display: flex; flex-direction: column; padding: clamp(1rem,2.5vw,1.5rem); background: linear-gradient(160deg,var(--surface-solid),var(--surface-solid-deep)); overflow: hidden; }
    .item-info-card { flex: 1; display: flex; flex-direction: column; background: linear-gradient(135deg,#353535,#2d2d2d); border-radius: 12px; padding: clamp(1rem,2vw,1.5rem); box-shadow: 0 4px 20px rgba(0,0,0,0.5); margin-bottom: 1rem; overflow-y: auto; border: 2px solid rgba(255,222,0,0.3); }
    .item-name { font-size: clamp(1.2rem,3vw,1.8rem); color: #FFDE00; margin: 0 0 0.75rem 0; padding-bottom: 0.75rem; border-bottom: 2px solid rgba(255,222,0,0.3); font-weight: 900; text-transform: uppercase; letter-spacing: 1px; text-shadow: 0 2px 4px rgba(0,0,0,0.6); }
    .item-details { display: flex; flex-direction: column; gap: 1rem; flex: 1; }
    .detail-section { flex: 1; }
    .detail-section h4 { font-size: clamp(0.9rem,2vw,1.1rem); color: #FFDE00; margin: 0 0 0.5rem 0; font-weight: 900; text-transform: uppercase; }
    .detail-section p { font-size: clamp(0.85rem,1.9vw,1rem); color: #c0c0c0; line-height: 1.6; margin: 0; }
    .detail-divider { height: 2px; background: linear-gradient(90deg,transparent,rgba(255,222,0,0.3),transparent); }
    .inventory-close { position: absolute; top: clamp(12px,2.5vh,18px); right: clamp(12px,2.5vw,18px); width: clamp(32px,7vw,42px); height: clamp(32px,7vw,42px); background: linear-gradient(135deg,#757575,#616161); color: #fff; border: 2px solid #FFDE00; border-radius: 50%; font-size: clamp(1.3rem,3vw,1.8rem); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.3s; z-index: 10; }
    .inventory-close:hover { transform: scale(1.1) rotate(90deg); box-shadow: 0 0 20px rgba(255,222,0,0.6); }
    .inventory-actions { display: flex; flex-direction: column; align-items: center; gap: 0.5rem; }
    .inventory-actions-row { display: flex; gap: 0.5rem; justify-content: center; }
    .inventory-actions .action-btn { display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.6rem 1.2rem; border: 2px solid #333; border-radius: 10px; cursor: pointer; transition: all 0.3s; font-size: clamp(0.8rem,1.7vw,0.95rem); font-weight: 900; text-transform: uppercase; background: linear-gradient(135deg,#3B4CCA,#2E3FA0); color: #fff; }
    .inventory-actions .action-btn:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 6px 18px rgba(0,0,0,0.4); }
    .inventory-actions .action-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .btn-icon { font-size: clamp(0.9rem,1.9vw,1.1rem); }
    .btn-text { font-size: clamp(0.75rem,1.6vw,0.9rem); }

    /* BUFFS POPUP (skill items) */
    .skill-item-container { border: 2px solid rgba(255,222,0,0.4); border-radius: 10px; margin: 0.75rem; padding: 0.85rem; background: linear-gradient(135deg,rgba(255,222,0,0.1),rgba(255,222,0,0.05)); }
    .skill-name-header { text-align: center; font-weight: 900; font-size: clamp(1rem,2.2vw,1.15rem); margin: 0 0 0.6rem 0; color: #FFDE00; text-transform: uppercase; text-shadow: 0 1px 3px rgba(0,0,0,0.6); }
    .skill-effect-box { border: 1px solid rgba(255,222,0,0.3); border-radius: 7px; padding: 0.65rem; text-align: left; background: rgba(0,0,0,0.2); color: #e0e0e0; font-size: clamp(0.85rem,1.9vw,0.95rem); line-height: 1.5; }
    .skill-header-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.6rem; }
    .charge-dots { display: flex; gap: 5px; align-items: center; }
    .charge-dot { width: clamp(10px,2vw,14px); height: clamp(10px,2vw,14px); border-radius: 50%; display: inline-block; box-shadow: 0 2px 4px rgba(0,0,0,0.3); }
    .charge-dot.filled { background: linear-gradient(135deg,#4CAF50,#45A049); border: 2px solid #FFDE00; box-shadow: 0 0 8px rgba(76,175,80,0.6); }
    .charge-dot.empty { background: rgba(100,100,100,0.4); border: 2px solid rgba(150,150,150,0.5); }
    .use-buff-button { margin-top: 0.6rem; padding: 0.55rem 1.2rem; background: linear-gradient(135deg,#4CAF50,#45A049); color: #fff; border: 2px solid #FFDE00; border-radius: 10px; font-size: clamp(0.9rem,2vw,1rem); font-weight: 900; text-transform: uppercase; cursor: pointer; width: 100%; transition: all 0.3s; }
    .use-buff-button:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 5px 15px rgba(76,175,80,0.5); }
    .use-buff-button:disabled { background: linear-gradient(135deg,#666,#555); border-color: #888; cursor: not-allowed; opacity: 0.6; }

    /* TYPE BADGES */
    .type-badge { padding: 1px 7px; border-radius: 10px; font-size: 0.7rem; font-weight: 700; text-transform: uppercase; }
    .type-normal{background:#A8A878;color:#000}.type-fighting{background:#e68c2e;color:#000}.type-flying{background:#A890F0;color:#000}
    .type-poison{background:#A040A0;color:#fff}.type-ground{background:#A67C52;color:#fff}.type-rock{background:#a85d16;color:#fff}
    .type-bug{background:#A8B820;color:#000}.type-ghost{background:#705898;color:#fff}.type-steel{background:#bdbdbd;color:#000}
    .type-fire{background:#f02e07;color:#fff}.type-water{background:#1E90FF;color:#fff}.type-grass{background:#32CD32;color:#000}
    .type-electric{background:#FFD700;color:#000}.type-psychic{background:#F85888;color:#fff}.type-ice{background:#58c8ed;color:#000}
    .type-dragon{background:#280dd4;color:#fff}.type-dark{background:#282729;color:#fff}.type-fairy{background:#ed919f;color:#000}
    .type-cosmic{background:#120077;color:#fff}

    /* TYPE CALCULATOR */
    .hpvp-hpvp-wrapper { display: flex; align-items: stretch; gap: 1.4rem; }
    .hpvp-hpvp-left { flex: 1; min-width: 0; display: flex; flex-direction: row; align-items: stretch; gap: 0.4rem; }
    .hpvp-hpvp-rows { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .hpvp-hpvp-right { flex: 0 0 auto; border-left: 1px solid rgba(255,255,255,0.15); padding-left: 0.3rem; }
    .combat-type-calc-btn { background: rgba(255,165,0,0.12); border: 1px solid rgba(255,165,0,0.5); border-radius: 8px; color: #FFA500; font-size: 0.74rem; font-weight: 700; padding: 0.3rem 0.6rem; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; line-height: 1.4; min-width: 72px; align-self: stretch; }
    .combat-type-calc-btn:hover { background: rgba(255,165,0,0.28); }
    /* COMBAT TRACKER (inside type calc popup) */
    .type-calc-divider { border: none; border-top: 1px solid rgba(255,255,255,0.12); margin: 0.8rem 0 0.6rem; }
    .combat-stats-row { display: flex; gap: 1rem; margin-bottom: 0.6rem; }
    .combat-stat-column { flex: 1; display: flex; flex-direction: column; gap: 0.3rem; }
    .combat-stat-label { font-size: 0.78rem; font-weight: 700; color: #FFDE00; text-transform: uppercase; }
    .combat-stat-value { font-size: 1.05rem; font-weight: 700; color: #e0e0e0; }
    .combat-input { width: 100%; padding: 0.45rem 0.5rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); border-radius: 8px; color: #e0e0e0; font-size: 0.9rem; box-sizing: border-box; }
    .combat-buttons { display: flex; gap: 0.5rem; }
    .combat-btn { flex: 1; padding: 0.55rem; border: none; border-radius: 8px; font-size: 0.9rem; font-weight: 700; cursor: pointer; transition: transform 0.1s; }
    .combat-btn:active { transform: scale(0.97); }
    .combat-btn-add { background: linear-gradient(135deg,#4CAF50,#45A049); color: #fff; }
    .combat-btn-remove { background: linear-gradient(135deg,#EE1515,#C91010); color: #fff; }
    .type-calc-type-row { display: flex; gap: 0.4rem; flex-wrap: wrap; margin-bottom: 0.75rem; justify-content: center; }
    .type-calc-badge { padding: 0.2rem 0.75rem; border-radius: 12px; font-size: 0.88rem; font-weight: 700; }
    .type-eff-section { margin-bottom: 0.55rem; }
    .type-eff-label { font-size: 0.74rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 0.3rem; text-align: center; }
    .weak-label { color: #ff7777; }
    .resist-label { color: #88aaff; }
    .immune-label { color: #aaaaaa; }
    .ability-effect-label { color: #c792ea; }
    .neutral-label { color: #cccccc; }
    .type-buttons-row { display: flex; flex-wrap: wrap; gap: 0.3rem; justify-content: center; }
    .combat-type-button { padding: 0.22rem 0.6rem; border-radius: 10px; border: 2px solid transparent; font-size: 0.76rem; font-weight: 700; cursor: pointer; transition: transform 0.1s, border-color 0.15s, box-shadow 0.15s; }
    .combat-type-button:hover { transform: scale(1.06); }
    .combat-type-button.selected { border-color: #fff; box-shadow: 0 0 8px rgba(255,255,255,0.55); transform: scale(1.1); }
    .type-calc-result { margin-top: 0.75rem; padding: 0.65rem 1rem; border-radius: 10px; font-size: 1rem; font-weight: 900; text-align: center; text-transform: uppercase; letter-spacing: 0.05em; display: none; }
    .type-calc-result.show { display: block; }
    .type-calc-weak { background: rgba(255,80,80,0.2); border: 2px solid rgba(255,100,100,0.7); color: #ff8888; }
    .type-calc-resist { background: rgba(100,150,255,0.18); border: 2px solid rgba(100,150,255,0.6); color: #88aaff; }
    .type-calc-immune { background: rgba(150,150,150,0.18); border: 2px solid rgba(150,150,150,0.5); color: #aaa; }
    .type-calc-neutral { background: rgba(255,255,255,0.07); border: 2px solid rgba(255,255,255,0.2); color: #ccc; }

    /* ITEM ACTION AREA */
    .combat-item-action-area { margin-top: 0.75rem; }
    .combat-item-target-select { width: 100%; padding: 0.6rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,222,0,0.3); border-radius: 8px; color: #e0e0e0; font-size: 0.9rem; margin-bottom: 0.5rem; }
    .combat-item-roll-row { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.5rem; }
    .combat-item-roll-label { color: #FFDE00; font-weight: 700; font-size: 0.9rem; flex-shrink: 0; }
    .combat-item-roll-input { width: 80px; padding: 0.4rem; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #e0e0e0; text-align: center; font-size: 0.9rem; }
    .combat-item-heal-preview { font-size: 0.82rem; color: #4CAF50; margin-bottom: 0.5rem; min-height: 1.2em; }

    /* SWITCH POKEMON POPUP */
    .combat-switch-popup-content { max-width: min(92vw,500px); }
    .combat-switch-body { display: flex; flex-direction: column; gap: 0.5rem; }
    .switch-pokemon-card {
      display: flex; align-items: center; gap: 0.8rem;
      background: rgba(255,255,255,0.05); border: 2px solid rgba(255,255,255,0.1);
      border-radius: 10px; padding: 0.6rem 0.8rem; cursor: pointer; transition: all 0.18s;
    }
    .switch-pokemon-card:hover:not(.fainted-bench) { border-color: rgba(102,126,234,0.7); background: rgba(102,126,234,0.12); }
    .switch-pokemon-card.fainted-bench { opacity: 0.4; cursor: not-allowed; pointer-events: none; }
    .switch-poke-img { width: 52px; height: 52px; object-fit: contain; flex-shrink: 0; border-radius: 6px; background: rgba(255,255,255,0.04); }
    .switch-poke-info { flex: 1; min-width: 0; }
    .switch-poke-name { font-weight: 700; font-size: 0.92rem; display: flex; align-items: center; flex-wrap: wrap; gap: 0.3rem; margin-bottom: 0.25rem; }
    .switch-poke-stats { font-size: 0.82rem; color: #b0b0b0; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
    .switch-init-label { background: rgba(255,215,0,0.15); border: 1px solid rgba(255,215,0,0.4); color: #FFD700; padding: 1px 7px; border-radius: 10px; font-size: 0.72rem; font-weight: 700; }
    .switch-init-new { background: rgba(76,175,80,0.15); border-color: rgba(76,175,80,0.4) !important; color: #4CAF50 !important; }
    .switch-no-bench { color: #888; font-style: italic; padding: 1rem; text-align: center; }

    @media (max-width: 480px) {
      .hpvp-hpvp-wrapper { flex-direction: column; gap: 0.5rem; }
      .hpvp-hpvp-left { flex-direction: column; align-items: stretch; }
      .hpvp-hpvp-right { border-left: none; padding-left: 0; border-top: 1px solid rgba(255,255,255,0.15); padding-top: 0.4rem; }
      .combat-type-calc-btn { align-self: flex-start; min-width: 0; width: auto; }
      .stat-adjust-grid { grid-template-columns: repeat(2, 1fr); }
      .combat-mods-row { grid-template-columns: repeat(2, 1fr); }
      .inventory-sidebar { width: clamp(100px, 36%, 140px); }
      .inventory-title { font-size: 0.7rem; padding: 0.5rem 0.4rem; letter-spacing: 0; }
      .category-header { font-size: 0.62rem; padding: 0.5rem 0.5rem; }
      .inventory-list-item { font-size: 0.58rem; padding: 0.4rem 0.6rem; }
    }

    /* GLOBAL CONDITIONS BAR (weather / terrain) */
    .combat-global-bar {
      display: flex; align-items: center; justify-content: center; gap: 0.6rem; flex-wrap: wrap;
      padding: 0.45rem 1rem;
      background: rgba(0,0,0,0.22);
      border-bottom: 1px solid rgba(255,255,255,0.07);
      min-height: 38px;
    }
    .combat-global-btn {
      background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.18);
      color: #b0b0b0; padding: 0.22rem 0.65rem; border-radius: 6px; cursor: pointer;
      font-size: 0.78rem; font-weight: 600; transition: all 0.18s; white-space: nowrap;
    }
    .combat-global-btn:hover { background: rgba(255,255,255,0.14); border-color: rgba(255,215,0,0.4); color: #FFD700; }
    .combat-condition-badge {
      display: flex; align-items: center; gap: 0.35rem;
      background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2);
      border-radius: 8px; padding: 0.18rem 0.3rem 0.18rem 0.5rem; max-width: 260px;
    }
    .condition-icon { font-size: 0.95rem; flex-shrink: 0; }
    .condition-text { flex: 1; min-width: 0; }
    .condition-name { font-size: 0.8rem; font-weight: 700; color: #FFD700; display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .condition-effect { font-size: 0.7rem; color: #a0a0a0; display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .condition-clear-btn {
      background: none; border: none; color: rgba(255,255,255,0.35); cursor: pointer;
      font-size: 0.7rem; padding: 0 0.15rem; flex-shrink: 0; line-height: 1; transition: color 0.15s;
    }
    .condition-clear-btn:hover { color: #ff6b6b; }

    /* Global condition modal */
    .combat-condition-form-label {
      display: block; color: #FFD700; font-weight: 700; text-transform: uppercase;
      font-size: 0.78rem; letter-spacing: 0.5px; margin-bottom: 0.4rem;
    }
    .combat-global-modal-btn {
      padding: 0.5rem 1.2rem; border-radius: 7px; border: none; cursor: pointer;
      font-size: 0.88rem; font-weight: 700; transition: all 0.18s;
    }
    .combat-global-modal-btn.gcm-cancel { background: rgba(255,255,255,0.08); color: #ccc; border: 1px solid rgba(255,255,255,0.2); }
    .combat-global-modal-btn.gcm-cancel:hover { background: rgba(255,255,255,0.15); }
    .combat-global-modal-btn.gcm-clear { background: rgba(255,107,107,0.12); color: #ff8080; border: 1px solid rgba(255,107,107,0.3); }
    .combat-global-modal-btn.gcm-clear:hover { background: rgba(255,107,107,0.22); }
    .combat-global-modal-btn.gcm-set { background: linear-gradient(135deg, #667eea, #764ba2); color: #fff; border: none; }
    .combat-global-modal-btn.gcm-set:hover { filter: brightness(1.15); }
  `;
}

// Evaluated once at module load — avoids re-building and re-parsing the stylesheet on every phase transition
export const COMBAT_CSS = getCombatCSS();

// ============================================================================
// LISTENERS
// ============================================================================

export function attachCombatListeners() {
  const state = getCombatState();
  const phase = state ? state.phase : 'setup';
  if (phase === 'initiative') attachInitiativeListeners(state);
  else if (phase === 'battle') attachBattleListeners(state);
  else attachSetupListeners();
}

// -------------------------------- SETUP ------------------------------------

// onStart, when passed, is called with { trainerCombatant, activePokemon,
// bench, allPartyKeys } instead of the default local saveCombatState +
// render-initiative-locally behavior -- see combat-wip.js's reuse of this
// same function for the shared multiplayer join flow. Omitted (the default),
// this behaves exactly as before -- zero change to the legacy local flow.
export function attachSetupListeners({ backRoute = 'trainer-card', onStart } = {}) {
  document.getElementById('combatBackBtn')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('navigate', { detail: { route: backRoute } }));
  });

  document.getElementById('combatWipBtn')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'combat-wip' } }));
  });

  const startBtn = document.getElementById('startCombatBtn');

  document.querySelectorAll('.setup-pokemon-card').forEach(card => {
    card.addEventListener('click', () => {
      const wasSelected = card.classList.contains('selected');
      if (startBtn.dataset.optional) {
        // An adventure: any number of them, each tapped on / off
        card.classList.toggle('selected', !wasSelected);
      } else {
        // Deselect all, then select this one (unless it was already selected — toggle off)
        document.querySelectorAll('.setup-pokemon-card').forEach(c => c.classList.remove('selected'));
        if (!wasSelected) card.classList.add('selected');
      }
      // An adventure (data-optional) can be joined without a Pokemon.
      startBtn.disabled = !startBtn.dataset.optional && document.querySelectorAll('.setup-pokemon-card.selected').length === 0;
    });
  });

  startBtn?.addEventListener('click', () => {
    loadCombatMoves();
    loadMoveCategories();
    const selectedKeys = [...document.querySelectorAll('.setup-pokemon-card.selected')].map(el => el.dataset.pokemonKey);
    const allPartyKeys = [...document.querySelectorAll('.setup-pokemon-card')].map(el => el.dataset.pokemonKey);
    const benchKeys = allPartyKeys.filter(k => !selectedKeys.includes(k));

    const activePokemon = selectedKeys.length ? buildPokemonCombatant(selectedKeys[0]) : null; // none: an adventure, alone
    if (activePokemon) activePokemon.hasRolledInitiative = false;
    const trainerCombatant = buildTrainerCombatant();

    const bench = benchKeys.map(k => {
      const bc = buildPokemonCombatant(k);
      bc.hasRolledInitiative = false;
      return bc;
    });

    if (onStart) {
      // `chosen`: every Pokemon picked (an adventure can bring several; a battle has one, activePokemon)
      const chosen = [activePokemon, ...selectedKeys.slice(1).map(k => buildPokemonCombatant(k))].filter(Boolean);
      onStart({ trainerCombatant, activePokemon, bench, allPartyKeys, chosen });
      return;
    }

    const combatants = [trainerCombatant, activePokemon];
    saveCombatState({ phase: 'initiative', round: 1, activeTurnIndex: 0, combatants, bench, partyKeys: allPartyKeys });
    const content = document.getElementById('content');
    content.innerHTML = renderCombat();
    attachCombatListeners();
  });
}

// ------------------------------ INITIATIVE ---------------------------------

// onComplete/onBack, when passed, replace the default local phase-transition
// behavior (see attachSetupListeners above for the same pattern) -- omitted,
// this is unchanged from before. onComplete receives state.combatants with
// initiativeTotal set (not yet sorted/saved) so a caller can do its own
// thing with the rolled values instead of the local sort+saveCombatState.
export function attachInitiativeListeners(state, { onComplete, onBack } = {}) {
  document.getElementById('combatBackBtn')?.addEventListener('click', () => {
    if (onBack) { onBack(); return; }
    sessionStorage.removeItem('combatState');
    document.getElementById('content').innerHTML = renderCombat();
    attachCombatListeners();
  });

  document.querySelectorAll('.initiative-bonus-input').forEach(input => {
    input.addEventListener('input', () => recalcInitiativeTotal(input.id.replace('bonus_', ''), state));
  });

  document.getElementById('beginBattleBtn')?.addEventListener('click', (e) => {
    // onComplete (combat-wip.js) awaits an add-participant round-trip per
    // combatant before finally re-rendering the page out from under this
    // button -- without disabling it immediately, a second click (double-
    // click, or just an impatient re-click while nothing visibly happens
    // yet) fires onComplete again and adds the same trainer/Pokemon a
    // second time under a brand new server-generated id.
    const btn = e.currentTarget;
    if (btn.disabled) return;
    btn.disabled = true;

    state.combatants.forEach(c => {
      c.initiativeBonus = parseInt(document.getElementById(`bonus_${c.id}`)?.value) || 0;
      c.initiativeTotal = c.initiativeScore + c.initiativeBonus;
      c.hasRolledInitiative = true;
    });

    if (onComplete) {
      onComplete(state.combatants);
      return;
    }

    state.combatants.sort((a, b) => b.initiativeTotal - a.initiativeTotal);
    state.phase = 'battle';
    state.activeTurnIndex = 0;
    saveCombatState(state);
    document.getElementById('content').innerHTML = renderCombat();
    attachCombatListeners();
  });
}

function recalcInitiativeTotal(id, state) {
  const c = state.combatants.find(x => x.id === id);
  if (!c) return;
  const bonus = parseInt(document.getElementById(`bonus_${id}`)?.value) || 0;
  const totalEl = document.getElementById(`total_${id}`);
  if (totalEl) totalEl.textContent = c.initiativeScore + bonus;
}

// -------------------------------- BATTLE -----------------------------------

/** Pushes a weather/terrain change to the shared session (see
 * routes_combat.py's set-weather/set-terrain) -- fire-and-forget same as
 * every other best-effort sync call in this file, the next SSE push
 * reconciles every OTHER device's own local `state.weather`/`state.terrain`
 * (see combat-wip.js's _syncLocalCombatState, which now reads these off the
 * server instead of this device's own local cache). `cond` is {name,
 * effect} or null to clear. */
function _pushGlobalCondition(type, cond) {
  if (type === 'environment') {
    CombatAPI.setEnvironment('').catch(err => showCombatAlert(err.message, { title: 'Error' }));
    return;
  }
  const api = type === 'weather' ? CombatAPI.setWeather : CombatAPI.setTerrain;
  api(cond?.name || '', cond?.effect || '').catch(err => showCombatAlert(err.message, { title: 'Error' }));
}

export function attachBattleListeners(state, { onDamageResolved, onSaveTriggered, onReactiveSave, onMultiHitAoe, onEffectsOnly, onBideResolve, ...cardOptions } = {}) {
  _battleState = state;
  _battleCardOptions = cardOptions; // see rerenderBattle -- every internal re-render (a move popup
  // confirming, an HP/VP adjuster click, etc.) needs to keep reusing the same per-card render
  // options this call was given, without every one of those many internal call sites having to
  // pass them through by hand.
  // Same "only combat-wip.js's shared-combat flow ever passes any of these"
  // check showCombatMoveDetails uses -- the weather/terrain handlers below
  // need it too, to know whether to push to the shared session (see
  // routes_combat.py's set-weather/set-terrain) or stay purely local (the
  // legacy page has no server session for it to sync to at all).
  const _isSharedCombat = !!(onDamageResolved || onSaveTriggered || onReactiveSave || onMultiHitAoe || onEffectsOnly);
  loadCombatMoves();
  loadMoveCategories();
  initializeRechargeStates(state);

  document.getElementById('endCombatBtn')?.addEventListener('click', () => endCombat(state));

  // ── Global conditions (weather / terrain) ──────────────────────────────────
  let _gcmType = null; // 'weather' | 'terrain'

  const gcModal    = document.getElementById('globalConditionModal');
  const gcName     = document.getElementById('globalConditionName');
  const gcEffect   = document.getElementById('globalConditionEffect');
  const gcTitle    = document.getElementById('globalConditionModalTitle');
  const gcDatalist = document.getElementById('globalConditionSuggestions');
  const gcClearBtn = document.getElementById('globalConditionClearBtn');

  const rerenderGlobalBar = () => {
    const bar = document.getElementById('combatGlobalBar');
    if (!bar) return;
    const w = state.weather || null;
    const t = state.terrain || null;
    const env = state.environment || null;
    bar.innerHTML = [
      w ? renderConditionBadge('weather', w) : '<button class="combat-global-btn" id="weatherBtn">🌦 Weather</button>',
      t ? renderConditionBadge('terrain', t) : '<button class="combat-global-btn" id="terrainBtn">🌿 Terrain</button>',
      env ? renderConditionBadge('environment', { name: env.name, effect: `Environment: ${env.kind}` }) : '',
    ].join('');
    document.getElementById('weatherBtn')?.addEventListener('click', () => openGcModal('weather'));
    document.getElementById('terrainBtn')?.addEventListener('click', () => openGcModal('terrain'));
    bar.querySelectorAll('.condition-clear-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state[btn.dataset.type] = null;
        saveCombatState(state);
        rerenderGlobalBar();
        if (_isSharedCombat) _pushGlobalCondition(btn.dataset.type, null);
      });
    });
  };

  const openGcModal = (type) => {
    _gcmType = type;
    const isWeather = type === 'weather';
    const current = isWeather ? state.weather : state.terrain;
    gcTitle.textContent = isWeather ? '🌦 Set Weather' : '🌿 Set Terrain';
    gcName.value   = current?.name   || '';
    gcEffect.value = current?.effect || '';
    gcDatalist.innerHTML = (isWeather ? WEATHER_SUGGESTIONS : TERRAIN_SUGGESTIONS)
      .map(s => `<option value="${s}">`).join('');
    gcClearBtn.style.display = current ? 'inline-block' : 'none';
    gcModal.style.display = 'flex';
    setTimeout(() => gcName.focus(), 50);
  };

  const closeGcModal = () => {
    gcModal.style.display = 'none';
    _gcmType = null;
  };

  document.getElementById('globalConditionCancel')?.addEventListener('click', closeGcModal);
  gcModal?.addEventListener('click', (e) => { if (e.target === gcModal) closeGcModal(); });

  document.getElementById('globalConditionSetBtn')?.addEventListener('click', () => {
    const name = gcName.value.trim();
    if (!name || !_gcmType) return;
    const effect = gcEffect.value.trim();
    state[_gcmType] = { name, effect };
    saveCombatState(state);
    rerenderGlobalBar();
    if (_isSharedCombat) _pushGlobalCondition(_gcmType, { name, effect });
    closeGcModal();
  });

  gcClearBtn?.addEventListener('click', () => {
    if (!_gcmType) return;
    const type = _gcmType;
    state[type] = null;
    saveCombatState(state);
    rerenderGlobalBar();
    if (_isSharedCombat) _pushGlobalCondition(type, null);
    closeGcModal();
  });

  // Wire up buttons/badges on initial load
  rerenderGlobalBar();
  // ──────────────────────────────────────────────────────────────────────────

  const battleList = document.getElementById('battleList');
  if (battleList) {
    battleList.addEventListener('click', e => {
      if (e.target.closest('.end-turn-btn')) {
        const combatantId = e.target.closest('.end-turn-btn').dataset.combatantId;
        const combatant = state.combatants.find(x => x.id === combatantId);
        const ingrainIdx = combatant
          ? combatant.statusEffects.findIndex(se => se.name === 'Ingrain' && se.duration > 0)
          : -1;
        if (ingrainIdx >= 0 && combatant.currentHp > 0) {
          showIngrainHealPopup(combatant, combatant.statusEffects[ingrainIdx], state, () => {
            combatant.statusEffects[ingrainIdx].duration--;
            if (combatant.statusEffects[ingrainIdx].duration <= 0) {
              combatant.statusEffects.splice(ingrainIdx, 1);
            }
            endTurnForCombatant(combatantId, state);
          });
        } else {
          endTurnForCombatant(combatantId, state);
        }
        return;
      }
      if (e.target.closest('.hpvp-btn')) {
        handleHpVpDelta(e.target.closest('.hpvp-btn'), state); return;
      }
      if (e.target.closest('.stat-delta-btn')) {
        handleStatDelta(e.target.closest('.stat-delta-btn'), state); return;
      }
      if (e.target.closest('.combat-custom-status-btn')) {
        const btn = e.target.closest('.combat-custom-status-btn');
        const form = document.getElementById(`customStatusForm_${btn.dataset.combatantId}`);
        if (form) form.style.display = form.style.display === 'none' ? 'flex' : 'none';
        return;
      }
      if (e.target.closest('[data-action="addCustomStatus"]')) {
        const btn = e.target.closest('[data-action="addCustomStatus"]');
        const form = document.getElementById(`customStatusForm_${btn.dataset.combatantId}`);
        const name = form?.querySelector('.custom-status-name-input')?.value.trim();
        if (!name) { showToast('Enter a condition name.', 'warning'); return; }
        const desc = form?.querySelector('.custom-status-effect-input')?.value.trim() || '';
        addStatusEffect(btn.dataset.combatantId, name, state, desc); return;
      }
      if (e.target.closest('[data-action="cancelCustomStatus"]')) {
        const btn = e.target.closest('[data-action="cancelCustomStatus"]');
        const form = document.getElementById(`customStatusForm_${btn.dataset.combatantId}`);
        if (form) form.style.display = 'none'; return;
      }
      if (e.target.closest('.add-status-btn')) {
        const btn = e.target.closest('.add-status-btn');
        addStatusEffect(btn.dataset.combatantId, btn.dataset.effect, state); return;
      }
      if (e.target.closest('.status-badge')) {
        const badge = e.target.closest('.status-badge');
        if (badge.dataset.serverStatusId) return; // shared status -- combat-wip.js's own handler opens its detail popup
        const { combatantId, effect } = badge.dataset;
        if (_onLocalStatusClick) {
          // Shared battle: explain it first, remove only on request.
          const c = state.combatants.find(x => x.id === combatantId);
          const se = c?.statusEffects.find(s => s.name === effect);
          if (c && se) _onLocalStatusClick(c, se, () => removeStatusEffect(combatantId, effect, state));
          return;
        }
        removeStatusEffect(combatantId, effect, state); return;
      }
      if (e.target.closest('.combat-trainer-hpvp-btn')) {
        const btn = e.target.closest('.combat-trainer-hpvp-btn');
        const c = state.combatants.find(x => x.id === btn.dataset.combatantId);
        if (c) showTrainerHpVpPopup(c, state);
        return;
      }
      if (e.target.closest('.combat-type-calc-btn')) {
        const btn = e.target.closest('.combat-type-calc-btn');
        showTypeCalcPopup(btn.dataset.combatantId, state); return;
      }
      if (e.target.closest('.combat-inv-open-btn')) {
        showCombatInventoryPopup(); return;
      }
      if (e.target.closest('.combat-buffs-open-btn')) {
        showCombatBuffsPopup(); return;
      }
      if (e.target.closest('.combat-switch-open-btn')) {
        const sc = state.combatants.find(x => x.id === e.target.closest('.combat-card')?.dataset.combatantId);
        // An NPC trainer (the DM console): its own party, for its Pokemon out there
        _switchOptions = { pass: false, move: null, bench: sc?.bench || null, outId: sc?.switchOutId || null };
        _okOutOfTurn(sc).then(ok => { if (ok) showSwitchPopup(state); });
        return;
      }
      const statToggle = e.target.closest('.stat-tile-toggle');
      if (statToggle) {
        const key = `${statToggle.dataset.combatantId}:${statToggle.dataset.stat}`;
        _editingStat = _editingStat === key ? null : key;
        rerenderBattle(state);
        if (_editingStat) document.querySelector(`.stat-tile-editor input[data-combatant-id="${statToggle.dataset.combatantId}"][data-stat="${statToggle.dataset.stat}"]`)?.select();
        return;
      }
      if (e.target.closest('.stat-tile, .stat-tile-editor')) return; // the editor's own input
      const moveItem = e.target.closest('.combat-move-item');
      if (moveItem && !moveItem.disabled) {
        if (moveItem.dataset.isDiceLocked === 'true') {
          showDiceRechargePopup(moveItem.dataset.move, moveItem.dataset.combatantId, moveItem.dataset.rechargeRange, state); return;
        }
        showCombatMoveDetails(moveItem.dataset.move, moveItem.dataset.combatantId, state, { onDamageResolved, onSaveTriggered, onReactiveSave, onMultiHitAoe, onEffectsOnly, onBideResolve }); return;
      }
      const basicAction = e.target.closest('.combat-basic-action-btn');
      if (basicAction && !basicAction.disabled) {
        const id = basicAction.dataset.combatantId;
        if (basicAction.dataset.action === 'attack') {
          // The trainers' Attack is an ordinary move entry (moves file, "Attack") -- same popup, roll and damage flow.
          showCombatMoveDetails('Attack', id, state, { onDamageResolved, onSaveTriggered, onReactiveSave, onMultiHitAoe, onEffectsOnly, onBideResolve });
        } else if (_onBasicAction) {
          const action = basicAction.dataset.action;
          // (Disengage and Dash ask anyway -- combat-wip.js puts the "not its turn" warning in that question instead)
          // (an ability's on/off switch and Mischief Maker's turn choice happen outside its turn -- no question)
          if (action === 'disengage' || action === 'dash' || action.startsWith('ability-gate') || action.startsWith('mischief')) _onBasicAction(action, id);
          else _okOutOfTurn(state.combatants.find(x => x.id === id)).then(ok => { if (ok) _onBasicAction(action, id); });
        }
        return;
      }
      // Toggle expand on card click (not on controls) -- legacy page only; the shared battle's card is always open.
      const card = e.target.closest('.combat-card');
      if (card && !_battleCardOptions.compactWip && !e.target.closest('.combat-card-footer') && !e.target.closest('.combat-card-expanded')) {
        const c = state.combatants.find(x => x.id === card.dataset.combatantId);
        if (c) { c.isExpanded = !c.isExpanded; saveCombatState(state); rerenderBattle(state); }
      }
    });

    // Direct number input for HP/VP
    battleList.addEventListener('change', e => {
      const hpvp = e.target.closest('.hpvp-input');
      if (hpvp) {
        const c = state.combatants.find(x => x.id === hpvp.dataset.combatantId);
        if (!c) return;
        const val = Math.max(0, parseInt(hpvp.value) || 0);
        if (hpvp.dataset.stat === 'hp') c.currentHp = Math.min(val, c.maxHp);
        if (hpvp.dataset.stat === 'vp') c.currentVp = Math.min(val, c.maxVp);
        if (hpvp.dataset.stat === 'ac') c.ac = val;
        if (hpvp.dataset.stat === 'crit') c.critMod = Math.max(-5, Math.min(5, val));
        saveCombatState(state); rerenderBattle(state); return;
      }
      // Direct number input for stats
      const statInput = e.target.closest('.stat-adjust-val');
      if (statInput) {
        updateCombatantStat(statInput.dataset.combatantId, statInput.dataset.stat, 0, state, parseInt(statInput.value) || 0);
      }
    });
  }

  // Inventory popup close
  document.getElementById('combatInvAddBtn')?.addEventListener('click', _showCombatAddItem);
  document.getElementById('closeCombatInventoryPopup')?.addEventListener('click', () => {
    document.getElementById('combatInventoryPopup').style.display = 'none';
  });
  document.getElementById('combatInventoryPopup')?.addEventListener('click', e => {
    if (e.target.id === 'combatInventoryPopup') e.target.style.display = 'none';
  });

  // Buffs popup close
  document.getElementById('closeCombatBuffsPopup')?.addEventListener('click', () => {
    document.getElementById('combatBuffsPopup').style.display = 'none';
  });
  document.getElementById('combatBuffsPopup')?.addEventListener('click', e => {
    if (e.target.id === 'combatBuffsPopup') e.target.style.display = 'none';
  });
  document.getElementById('closeTypeCalcPopup')?.addEventListener('click', () => {
    document.getElementById('combatTypeCalcPopup').style.display = 'none';
  });
  document.getElementById('combatTypeCalcPopup')?.addEventListener('click', e => {
    if (e.target.id === 'combatTypeCalcPopup') e.target.style.display = 'none';
  });

  // Switch popup close
  document.getElementById('closeCombatSwitchPopup')?.addEventListener('click', () => {
    document.getElementById('combatSwitchPopup').style.display = 'none';
  });
  document.getElementById('combatSwitchPopup')?.addEventListener('click', e => {
    if (e.target.id === 'combatSwitchPopup') e.target.style.display = 'none';
  });

  // Switch initiative popup close
  document.getElementById('closeCombatSwitchInitPopup')?.addEventListener('click', () => {
    document.getElementById('combatSwitchInitPopup').style.display = 'none';
    _switchTargetPokemon = null;
  });
  document.getElementById('combatSwitchInitPopup')?.addEventListener('click', e => {
    if (e.target.id === 'combatSwitchInitPopup') { e.target.style.display = 'none'; _switchTargetPokemon = null; }
  });

  // Switch initiative input — live total update
  document.getElementById('switchInitInput')?.addEventListener('input', () => {
    if (!_switchTargetPokemon) return;
    const roll = parseInt(document.getElementById('switchInitInput').value) || 0;
    const totalEl = document.getElementById('switchInitTotal');
    if (totalEl) totalEl.textContent = _switchTargetPokemon.initiativeScore + roll;
    const confirmBtn = document.getElementById('confirmSwitchBtn');
    if (confirmBtn) confirmBtn.disabled = !document.getElementById('switchInitInput').value.trim();
  });

  // Confirm switch after initiative roll
  document.getElementById('confirmSwitchBtn')?.addEventListener('click', () => {
    if (!_switchTargetPokemon || !_battleState) return;
    const roll = parseInt(document.getElementById('switchInitInput')?.value) || 0;
    _switchTargetPokemon.initiativeBonus = roll;
    _switchTargetPokemon.initiativeTotal = _switchTargetPokemon.initiativeScore + roll;
    executePokemonSwitch(_switchTargetPokemon, _battleState);
    _switchTargetPokemon = null;
  });

  // Note: move popup close/confirm listeners are handled by the shared showMovePopup utility.

  applyMoveColors();
}

export function rerenderBattle(state) {
  const battleList = document.getElementById('battleList');
  if (!battleList) return;
  battleList.innerHTML = state.combatants.map((c, idx) => renderCombatCard(c, idx === state.activeTurnIndex, _battleCardOptions)).join('');
  applyMoveColors();
}

function showDiceRechargePopup(moveName, combatantId, range, state) {
  const popup = document.getElementById('diceRechargePopup');
  if (!popup) return;
  document.getElementById('diceRechargeMoveName').textContent = moveName;
  document.getElementById('diceRechargeCriteria').textContent = `Recharges on ${range} (roll a d6)`;
  popup.style.display = 'flex';

  const yesBtn = document.getElementById('diceRechargeYes');
  const noBtn = document.getElementById('diceRechargeNo');

  const close = () => { popup.style.display = 'none'; };

  yesBtn.onclick = () => {
    const c = state.combatants.find(x => x.id === combatantId);
    if (c && c.rechargeStates && c.rechargeStates[moveName]) {
      c.rechargeStates[moveName].chargesLeft = 1;
      saveCombatState(state);
      rerenderBattle(state);
      showToast(`${moveName} recharged!`, 'success');
    }
    close();
  };
  noBtn.onclick = close;
}

// ============================================================================
// SWITCH POKEMON
// ============================================================================

function showSwitchPopup(state) {
  const bench = _switchOptions.bench || state.bench || [];
  const popup = document.getElementById('combatSwitchPopup');
  const body = document.getElementById('combatSwitchPopupBody');
  if (!popup || !body) return;

  if (bench.length === 0) {
    body.innerHTML = '<p class="switch-no-bench">No other Pokémon available to switch in.</p>';
    popup.style.display = 'flex';
    return;
  }

  body.innerHTML = bench.map(p => {
    const hpPct = p.maxHp > 0 ? Math.round((p.currentHp / p.maxHp) * 100) : 0;
    const typeBadges = p.types.map(t => `<span class="type-badge type-${t.toLowerCase()}">${t}</span>`).join('');
    const fainted = p.currentHp <= 0;
    const initLabel = p.hasRolledInitiative
      ? `<span class="switch-init-label">Init: ${p.initiativeTotal}</span>`
      : `<span class="switch-init-label switch-init-new">Roll Init</span>`;
    return `
      <div class="switch-pokemon-card ${fainted ? 'fainted-bench' : ''}" data-pokemon-id="${p.id}">
        ${spriteMediaHtml(p.image, p.name, 'switch-poke-img')}
        <div class="switch-poke-info">
          <div class="switch-poke-name">${p.name} <span class="combat-card-level">Lv ${p.level}</span> ${typeBadges}</div>
          <div class="switch-poke-stats">
            HP: <strong>${p.currentHp}/${p.maxHp}</strong>
            <div class="mini-bar" style="display:inline-block;vertical-align:middle;margin:0 0.3rem;"><div class="mini-bar-fill hp-bar" style="width:${hpPct}%"></div></div>
            ${initLabel}
          </div>
        </div>
      </div>`;
  }).join('');

  // Attach click listeners to switchable cards
  body.querySelectorAll('.switch-pokemon-card:not(.fainted-bench)').forEach(card => {
    card.addEventListener('click', () => {
      const pokemon = bench.find(p => p.id === card.dataset.pokemonId);
      if (!pokemon) return;
      if (pokemon.hasRolledInitiative) {
        // Already has a saved initiative — switch immediately
        executePokemonSwitch(pokemon, state);
      } else {
        // First time in battle — need to roll initiative
        popup.style.display = 'none';
        showSwitchInitiativePopup(pokemon);
      }
    });
  });

  popup.style.display = 'flex';
}

function showSwitchInitiativePopup(benchPokemon) {
  _switchTargetPokemon = benchPokemon;
  const titleEl = document.getElementById('switchInitTitle');
  const descEl  = document.getElementById('switchInitDesc');
  const input   = document.getElementById('switchInitInput');
  const totalEl = document.getElementById('switchInitTotal');
  const confirmBtn = document.getElementById('confirmSwitchBtn');

  if (titleEl) titleEl.textContent = `${benchPokemon.name}'s Initiative`;
  if (descEl)  descEl.textContent  = `Initiative Score: ${benchPokemon.initiativeScore}. Enter your d20 roll:`;
  if (input)   { input.value = ''; }
  if (totalEl) totalEl.textContent = benchPokemon.initiativeScore;
  if (confirmBtn) confirmBtn.disabled = true;

  document.getElementById('combatSwitchInitPopup').style.display = 'flex';
}

function executePokemonSwitch(benchPokemon, state) {
  if (_onSwitchPokemon) {
    const options = _switchOptions;
    _switchOptions = { pass: false };
    document.getElementById('combatSwitchPopup').style.display = 'none';
    document.getElementById('combatSwitchInitPopup').style.display = 'none';
    _onSwitchPokemon(benchPokemon, options);
    return;
  }
  // Find the currently active pokemon (first non-trainer)
  const activePokIdx = state.combatants.findIndex(c => c.type === 'pokemon');
  if (activePokIdx === -1) return;

  const activePokemon = state.combatants[activePokIdx];
  // Remember who owns the current active turn so we can restore activeTurnIndex
  const activeTurnCombatant = state.combatants[state.activeTurnIndex];

  // Move active pokemon to bench
  activePokemon.hasRolledInitiative = true;
  state.bench = (state.bench || []).filter(b => b.id !== benchPokemon.id);
  state.bench.push(activePokemon);

  // Bring bench pokemon into active combatants
  benchPokemon.hasRolledInitiative = true;
  state.combatants.splice(activePokIdx, 1);
  state.combatants.push(benchPokemon);

  // Re-sort by initiative total
  state.combatants.sort((a, b) => b.initiativeTotal - a.initiativeTotal);

  // Restore activeTurnIndex to point to the same combatant that had the turn
  const newIdx = state.combatants.findIndex(c => c.id === activeTurnCombatant.id);
  state.activeTurnIndex = newIdx !== -1 ? newIdx : 0;

  saveCombatState(state);
  rerenderBattle(state);
  showToast(`${activePokemon.name} withdrawn — ${benchPokemon.name} switched in!`, 'success');

  document.getElementById('combatSwitchPopup').style.display = 'none';
  document.getElementById('combatSwitchInitPopup').style.display = 'none';
}

function applyMoveColors() {
  if (!_moveMap) return;
  document.querySelectorAll('.combat-move-item:not(.move-locked)').forEach(item => {
    const move = _moveMap.get(item.dataset.move);
    if (move) {
      const bg = getMoveTypeColor(move.type);
      item.style.backgroundColor = bg;
      item.style.color = getTextColorForBackground(bg);
    }
  });
}

function handleHpVpDelta(btn, state) {
  const c = state.combatants.find(x => x.id === btn.dataset.combatantId);
  if (!c) return;
  const delta = parseInt(btn.dataset.delta);
  // HP has no floor (negative HP is how this game reads injury severity/
  // death saves -- see project notes); only capped against maxHp on the
  // heal side, via Math.min below. VP below is intentionally different --
  // it does floor at 0.
  if (btn.dataset.stat === 'hp') c.currentHp = Math.min(c.currentHp + delta, c.maxHp);
  if (btn.dataset.stat === 'vp') c.currentVp = Math.max(0, Math.min(c.currentVp + delta, c.maxVp));
  if (btn.dataset.stat === 'ac') c.ac = Math.max(0, c.ac + delta);
  if (btn.dataset.stat === 'crit') c.critMod = Math.max(-5, Math.min(5, (c.critMod || 0) + delta));
  saveCombatState(state);
  rerenderBattle(state);
}

function handleStatDelta(btn, state) {
  updateCombatantStat(btn.dataset.combatantId, btn.dataset.stat, parseInt(btn.dataset.delta), state, null);
}

function updateCombatantStat(id, stat, delta, state, absValue) {
  const c = state.combatants.find(x => x.id === id);
  if (!c) return;
  const modMap = { str: 'strMod', dex: 'dexMod', con: 'conMod', int: 'intMod', wis: 'wisMod', cha: 'chaMod' };
  if (stat === 'ac') {
    c.ac = Math.max(0, absValue !== null ? absValue : c.ac + delta);
  } else if (modMap[stat]) {
    const newVal = Math.max(1, absValue !== null ? absValue : c[stat] + delta);
    c[stat] = newVal;
    c[modMap[stat]] = Math.floor((newVal - 10) / 2);
  }
  saveCombatState(state);
  rerenderBattle(state);
}

// ============================================================================
// BATTLE LOGIC
// ============================================================================

function getStatMod(combatant, statName) {
  switch ((statName || '').toUpperCase()) {
    case 'STR': return combatant.strMod || 0;
    case 'DEX': return combatant.dexMod || 0;
    case 'CON': return combatant.conMod || 0;
    case 'INT': return combatant.intMod || 0;
    case 'WIS': return combatant.wisMod || 0;
    case 'CHA': return combatant.chaMod || 0;
    default: return 0;
  }
}

function getHealDiceForLevel(move, level) {
  const desc = move.description || '';
  const higherLevels = move.scaling || '';
  const baseMatch = desc.match(/regain\s+a\s+base\s+(\d+d\d+)/i);
  let dice = baseMatch ? baseMatch[1] : '1d6';
  if (higherLevels && level > 1) {
    const tierRegex = /(\d+d\d+)\s+at\s+level\s+(\d+)/gi;
    let match, bestDice = null, bestLevel = 0;
    while ((match = tierRegex.exec(higherLevels)) !== null) {
      const tierLevel = parseInt(match[2]);
      if (level >= tierLevel && tierLevel > bestLevel) { bestLevel = tierLevel; bestDice = match[1]; }
    }
    if (bestDice) dice = bestDice;
  }
  return dice;
}

/** The 0-based position within a repeating escalation cycle for Fury
 * Cutter/Ice Ball/Rollout's own consecutive-hit streak (`rawCount` = how
 * many consecutive prior rounds landed, from c.lastHitMoveStreak) -- shared
 * by the damage multiplier (self_consecutive_move_hits, above) and the VP
 * cost escalation (showCombatMoveDetails's own call site, below), so both
 * always agree on where in the streak this attack actually is. A `cap`
 * condition (Fury Cutter/Ice Ball) never wraps -- the streak just keeps
 * counting once the MULTIPLIER hits its cap, and VP cost keeps climbing
 * right along with it (the move's own text states no VP cap). A
 * `maxStreak` condition (Rollout) wraps every `maxStreak` hits -- reaching
 * it is the last escalated hit of ONE cycle; the next hit restarts a fresh
 * cycle from position 0 rather than getting stuck at the reset value
 * forever (a real refinement over this project's own first cut at Rollout,
 * which flattened every count past maxStreak to a permanent "no bonus"). */
function _consecutiveHitPosition(rawCount, cond) {
  if (!rawCount) return 0;
  return cond.maxStreak ? rawCount % cond.maxStreak : rawCount;
}

/** Evaluates `damage_note` effects (already filtered to that kind) against
 * `c`'s own current HP/status -- see showCombatMoveDetails's own call site
 * for the full reasoning. Multiple dice-multiplier tiers (Flail's 2x at
 * <50% HP, 3x at <=10%) resolve to whichever's condition is met with the
 * HIGHEST multiplier, not stacked -- being at 10% HP already implies being
 * below 50%, so both conditions are "met" at once and only the more severe
 * one should show. Status names are checked against the same legacy display
 * names (`Poison`, `Paralysis`, `Burn`, ...) both engines' own status badges
 * already use (see combat-wip.js's LEGACY_BADGE_NAMES), so this works
 * identically whether `c` came from the old local engine or the shared one. */
function _evaluateDamageNotes(effects, c, moveModValue = 0, weathers = [], moveName = '') {
  const hpFrac = (c.maxHp || 0) > 0 ? (c.currentHp || 0) / c.maxHp : null;
  const statusNames = new Set((c.statusEffects || []).map(se => se.name));
  // VP "spent" is approximated as maxVp - currentVp (Trump Card's own
  // wording) -- doesn't distinguish spent-on-moves from any other VP loss,
  // same approximation level as every other derived number in this app.
  const vpSpent = Math.max(0, (c.maxVp || 0) - (c.currentVp || 0));
  const loyalty = c.loyalty || 0;
  // Every weather the attacker is standing in (a tile-limited zone only counts for whoever is on it), joined for the loose substring match below.
  const weatherName = (weathers || []).map(w => (w?.name || '').toLowerCase()).join(' | ');

  // {met, magnitude} -- magnitude is only meaningful for a scalingBonus
  // effect (how many "units" of it apply); boolean-only conditions report 1
  // when met, which scalingBonus effects never actually read.
  const evalCondition = (cond) => {
    if (!cond) return { met: false, magnitude: 0 };
    switch (cond.type) {
      case 'self_always': return { met: true, magnitude: 1 };
      // Thermal Shock: "in hot environments, double the dice" -- the shared battle's environment (Chill / Superheat / Stormwind).
      case 'self_environment': return { met: (cond.any || []).includes(c.environmentKind || 'temperate'), magnitude: 1 };
      // Pursuit: "if the creature is ... being switched out, double the damage dice" -- what the reaction is answering.
      case 'self_reacting_to': return { met: !!c.reactingToTrigger && (cond.any || []).includes(c.reactingToTrigger), magnitude: 1 };
      case 'self_hp_below': return { met: hpFrac !== null && hpFrac < cond.fraction, magnitude: 1 };
      case 'self_hp_at_or_below': return { met: hpFrac !== null && hpFrac <= cond.fraction, magnitude: 1 };
      // Eruption's own "if at full health" -- the self-conditional side's
      // missing counterpart to target_hp_at_or_above (Wring Out).
      case 'self_hp_at_or_above': return { met: hpFrac !== null && hpFrac >= cond.fraction, magnitude: 1 };
      case 'self_status': return { met: (cond.any || []).some(name => statusNames.has(name)), magnitude: 1 };
      // Trump Card: "+MOVE mod per 10VP spent".
      case 'self_vp_spent_per': {
        const units = Math.floor(vpSpent / (cond.per || 1));
        return { met: units > 0, magnitude: units };
      }
      // Frustration/Return: "+1 per level below/above zero on the Loyalty Chart".
      case 'self_loyalty_below_zero': { const units = Math.max(0, -loyalty); return { met: units > 0, magnitude: units }; }
      case 'self_loyalty_above_zero': { const units = Math.max(0, loyalty); return { met: units > 0, magnitude: units }; }
      // Solar Beam/Solar Blade's own "if used in harsh sunlight" -- weather
      // is freeform DM-typed text (see routes_combat.py's set-weather), so
      // this is a loose case-insensitive substring match rather than an
      // exact name, same "close enough" trust level as everything else
      // freeform in this app.
      case 'self_weather_contains': {
        const met = !!weatherName && (cond.any || []).some(kw => weatherName.includes(kw.toLowerCase()));
        return { met, magnitude: 1 };
      }
      // Power Trip's own "for each positive stat change affecting the
      // user" -- c.activeBuffCount is WIP-only, bridged from the raw
      // session participant's own statuses (see move-effects.js's
      // activeBuffCount and combat-wip.js's _syncLocalCombatState), same
      // "quietly reads 0 on the legacy standalone engine" limitation as
      // c.witnessedMoveTypes above it.
      case 'self_active_buff_count': {
        // Stored Power counts only attack/damage/AC bonuses (`statFields`); Power Trip counts them all.
        const by = c.activeBuffCountsByStat || {};
        const units = cond.statFields ? cond.statFields.reduce((n, f) => n + (by[f] || 0), 0) : (c.activeBuffCount || 0);
        return { met: units > 0, magnitude: units };
      }
      // Echoed Voice's chain multiplier (see move-effects.js's echoedVoiceMultiplier), already capped.
      case 'self_echoed_voice_multiplier': { const m = c.echoedVoiceMultiplier || 1; return { met: m > 1, magnitude: m }; }
      // Fury Cutter/Ice Ball/Rollout's own "double the dice each
      // consecutive [turn/round] you hit [with this move]" -- magnitude
      // here is already the FINAL capped multiplier (not a raw count), fed
      // straight into diceMultiplierFromMagnitude below. c.lastHitMoveStreak
      // is WIP-only (see combat-wip.js's own _lastHitMoveStreak/
      // _syncLocalCombatState) -- quietly never streaks on the legacy
      // standalone engine, same limitation as c.witnessedMoveTypes/
      // c.activeBuffCount above. Two cap shapes, per the move's own text:
      // `cap` (Fury Cutter/Ice Ball -- the multiplier itself tops out and
      // stays there) or `maxStreak` (Rollout -- reaching it forces the
      // escalation to restart from 1x, "in which case the damage resets").
      case 'self_consecutive_move_hits': {
        const streak = c.lastHitMoveStreak;
        if (!streak || streak.moveName !== moveName || !streak.count) return { met: false, magnitude: 1 };
        const pos = _consecutiveHitPosition(streak.count, cond);
        const mult = cond.cap ? Math.min(2 ** pos, cond.cap) : 2 ** pos;
        return { met: mult > 1, magnitude: mult };
      }
      // Outrage: "2d8 in the first round, 4d8 in the second, 8d8 in the third" -- the round of its rampage it's on
      // (c.rampageRounds, bridged by combat-wip.js from when its concentration started; the shared battle only).
      case 'self_rampage_round': {
        const mult = 2 ** Math.max(0, (c.rampageRounds?.[moveName] || 1) - 1);
        return { met: mult > 1, magnitude: mult };
      }
      // Fusion Bolt's own "if Fusion Bolt or Fusion Flare was already used
      // this round" -- c.movesUsedThisRound is WIP-only (see combat-wip.js's
      // own _movesUsedThisRound/_syncLocalCombatState), same "quietly never
      // matches on the legacy standalone engine" limitation as
      // c.witnessedMoveTypes/c.activeBuffCount above. Checks EVERY move used
      // this round regardless of who used it or whether it hit -- the combo
      // only cares that the OTHER half of the pair was cast.
      case 'self_move_used_this_round': {
        const used = c.movesUsedThisRound || [];
        return { met: (cond.anyOf || []).some(name => used.includes(name)), magnitude: 1 };
      }
      // Stomping Tantrum's own "if your last attack missed" --
      // c.lastAttackMissed is WIP-only (see combat-wip.js's own
      // _didLastAttackMiss), same limitation as the others above.
      case 'self_last_attack_missed': return { met: !!c.lastAttackMissed, magnitude: 1 };
      default: return { met: false, magnitude: 0 };
    }
  };

  let diceMultiplier = 1, diceNote = '', totalNote = '', flatBonus = 0, advantage = false, extraDiceCount = 0;
  const flatNotes = [];
  const infoNotes = [];
  for (const e of effects) {
    const { met, magnitude } = evalCondition(e.condition);
    if (!met) continue;
    // A note-only effect (Thunder's "in rain you may center this on a point within 60ft", Sapphire Torrent's "no
    // charging in heavy rain") just shows its text -- it changes no dice.
    if (e.noteOnly) { if (e.note) infoNotes.push(e.note); continue; }
    if (e.diceMultiplier && e.diceMultiplier > diceMultiplier) { diceMultiplier = e.diceMultiplier; diceNote = e.note || ''; }
    // Fury Cutter/Ice Ball/Rollout's own escalating multiplier -- magnitude
    // IS the final capped multiplier already (see self_consecutive_move_hits
    // above), not a count to feed into a separate formula here.
    if (e.diceMultiplierFromMagnitude && magnitude > diceMultiplier) { diceMultiplier = magnitude; diceNote = e.note || ''; }
    if (e.totalMultiplier) totalNote = e.note || `×${e.totalMultiplier} total damage`;
    // Power Trip's own "add an additional damage die for each positive stat
    // change" -- real extra dice of the move's own size, not a flat number
    // (see addDiceString's own docstring for why scalingBonus is the wrong
    // shape for this).
    if (e.extraDice) {
      let extra = magnitude * (e.extraDice.amountPerUnit || 0);
      if (typeof e.extraDice.cap === 'number') extra = Math.min(extra, e.extraDice.cap);
      if (extra) { extraDiceCount += extra; if (e.note) flatNotes.push(e.note); }
    }
    if (e.flatBonus === 'proficiency') { flatBonus += Number(c.proficiency) || 0; if (e.note) flatNotes.push(e.note); }
    // Solar Beam/Solar Blade's own "double your MOVE modifier for damage"
    // -- one more copy of the same value target-conditional's own
    // flatBonus:'moveModifier' already uses (Wring Out), just self-sided.
    else if (e.flatBonus === 'moveModifier') { flatBonus += moveModValue; if (e.note) flatNotes.push(e.note); }
    else if (typeof e.flatBonus === 'number') { flatBonus += e.flatBonus; if (e.note) flatNotes.push(e.note); }
    // A bonus that scales with `magnitude` (how many "units" of the
    // condition apply) rather than a fixed amount -- Trump Card/Frustration/
    // Return all shape it this way; see move-effects-schema.md.
    if (e.scalingBonus) {
      const unitValue = e.scalingBonus.amountPerUnit === 'moveModifier' ? moveModValue : (e.scalingBonus.amountPerUnit || 0);
      let bonus = magnitude * unitValue;
      if (typeof e.scalingBonus.cap === 'number') bonus = Math.min(bonus, e.scalingBonus.cap);
      if (bonus) { flatBonus += bonus; if (e.note) flatNotes.push(e.note); }
    }
    // Eruption's own "roll damage with advantage" -- the target-conditional
    // side (target-picker.js's targetDamageNoteResult) has had this since
    // Cross Poison/Hex; this is its self-conditional counterpart.
    if (e.advantage) advantage = true;
  }
  return { diceMultiplier, diceNote, totalNote, flatBonus, flatNote: flatNotes.join('; '), advantage, extraDiceCount, infoNote: infoNotes.join('; ') };
}

function showIngrainHealPopup(combatant, ingrainEffect, state, onConfirm) {
  const modBonus = getStatMod(combatant, ingrainEffect.moveMod);
  const popup      = document.getElementById('ingrainHealPopup');
  const modRow     = document.getElementById('ingrainModRow');
  const turnsLeftEl = document.getElementById('ingrainTurnsLeft');

  document.getElementById('ingrainDiceLabel').textContent = `Roll ${ingrainEffect.healDice}:`;
  document.getElementById('ingrainHealTarget').textContent =
    `${combatant.name} — ${combatant.currentHp}/${combatant.maxHp} HP`;
  turnsLeftEl.textContent = ingrainEffect.duration - 1;

  if (ingrainEffect.moveMod && modBonus !== 0) {
    modRow.style.display = 'block';
    modRow.textContent = `${ingrainEffect.moveMod} modifier bonus: ${modBonus >= 0 ? '+' : ''}${modBonus}`;
  } else {
    modRow.style.display = 'none';
  }

  // Clone to remove any old listeners
  const oldInput = document.getElementById('ingrainDiceInput');
  const newInput = oldInput.cloneNode(true);
  newInput.value = '';
  oldInput.parentNode.replaceChild(newInput, oldInput);

  const oldBtn = document.getElementById('ingrainHealConfirm');
  const newBtn = oldBtn.cloneNode(true);
  newBtn.disabled = true;
  oldBtn.parentNode.replaceChild(newBtn, oldBtn);

  document.getElementById('ingrainTotal').textContent = '—';

  document.getElementById('ingrainDiceInput').addEventListener('input', function () {
    const val = parseInt(this.value);
    const totalEl = document.getElementById('ingrainTotal');
    const confirmBtn = document.getElementById('ingrainHealConfirm');
    if (val > 0) {
      const total = val + modBonus;
      totalEl.textContent = `${total} HP`;
      confirmBtn.disabled = false;
    } else {
      totalEl.textContent = '—';
      confirmBtn.disabled = true;
    }
  });

  document.getElementById('ingrainHealConfirm').addEventListener('click', function () {
    const diceVal = parseInt(document.getElementById('ingrainDiceInput').value);
    if (!diceVal || diceVal < 1) return;
    const total = diceVal + modBonus;
    combatant.currentHp = Math.min(combatant.currentHp + total, combatant.maxHp);
    showToast(`${combatant.name}: Ingrain healed ${total} HP!`, 'success');
    logBattleEvent({ type: 'heal', actorId: combatant.id, actorName: combatant.name, text: `${combatant.name} healed ${total} HP from Ingrain` });

    // Sync HP to sessionStorage and API
    const pd = JSON.parse(sessionStorage.getItem(combatant.entityKey) || 'null');
    if (pd) {
      pd.current.hp = combatant.currentHp;
      sessionStorage.setItem(combatant.entityKey, JSON.stringify(pd));
      const td = loadTrainer();
      PokemonAPI.updateLiveStats(td.name, pd.name, 'HP', combatant.currentHp)
        .catch(e => console.error('Ingrain HP sync:', e));
    }

    popup.style.display = 'none';
    onConfirm();
  });

  popup.style.display = 'flex';
}

function showDrainHealPopup(combatant, moveName, state) {
  const popup = document.getElementById('drainHealPopup');
  document.getElementById('drainHealTitle').textContent = `🌿 ${moveName} — Drain Heal`;
  document.getElementById('drainHealTarget').textContent =
    `${combatant.name} — ${combatant.currentHp}/${combatant.maxHp} HP`;
  document.getElementById('drainHealTotal').textContent = '—';

  // Clone elements to remove stale listeners
  const oldInput = document.getElementById('drainDamageInput');
  const newInput = oldInput.cloneNode(true);
  newInput.value = '';
  oldInput.parentNode.replaceChild(newInput, oldInput);

  const oldBtn = document.getElementById('drainHealConfirm');
  const newBtn = oldBtn.cloneNode(true);
  newBtn.disabled = true;
  oldBtn.parentNode.replaceChild(newBtn, oldBtn);

  const oldSkip = document.getElementById('drainHealSkip');
  const newSkip = oldSkip.cloneNode(true);
  oldSkip.parentNode.replaceChild(newSkip, oldSkip);

  document.getElementById('drainDamageInput').addEventListener('input', function () {
    const dmg = parseInt(this.value);
    const totalEl = document.getElementById('drainHealTotal');
    const confirmBtn = document.getElementById('drainHealConfirm');
    if (!isNaN(dmg) && dmg >= 0) {
      const heal = Math.floor(dmg / 2);
      totalEl.textContent = `${heal} HP`;
      confirmBtn.disabled = heal <= 0;
    } else {
      totalEl.textContent = '—';
      confirmBtn.disabled = true;
    }
  });

  document.getElementById('drainHealConfirm').addEventListener('click', function () {
    commitMove(); // the heal was applied -- the shared battle's pending move is paid for now (no-op elsewhere)
    const dmg = parseInt(document.getElementById('drainDamageInput').value);
    if (isNaN(dmg) || dmg < 0) return;
    const heal = Math.floor(dmg / 2);
    if (heal <= 0) return;

    combatant.currentHp = Math.min(combatant.currentHp + heal, combatant.maxHp);
    showToast(`${combatant.name}: ${moveName} drained ${heal} HP!`, 'success');
    logBattleEvent({ type: 'heal', actorId: combatant.id, actorName: combatant.name, text: `${combatant.name} drained ${heal} HP from ${moveName}` });

    // Sync to sessionStorage and API
    const pd = JSON.parse(sessionStorage.getItem(combatant.entityKey) || 'null');
    if (pd) {
      pd.current.hp = combatant.currentHp;
      sessionStorage.setItem(combatant.entityKey, JSON.stringify(pd));
      const td = loadTrainer();
      PokemonAPI.updateLiveStats(td.name, pd.name, 'HP', combatant.currentHp)
        .catch(e => console.error('Drain HP sync:', e));
    }

    saveCombatState(state);
    rerenderBattle(state);
    popup.style.display = 'none';
  });

  document.getElementById('drainHealSkip').addEventListener('click', function () {
    popup.style.display = 'none';
  });

  popup.style.display = 'flex';
}

function showDirectHealPopup(combatant, moveName, healDice, moveMod, stacks, state) {
  const modBonus = getStatMod(combatant, moveMod);
  const popup = document.getElementById('directHealPopup');
  const modRow = document.getElementById('directHealModRow');

  const stackLabel = stacks > 1 ? ` ×${stacks} (Stockpile)` : '';
  document.getElementById('directHealTitle').textContent = `💊 ${moveName}`;
  document.getElementById('directHealTarget').textContent =
    `${combatant.name} — ${combatant.currentHp}/${combatant.maxHp} HP`;
  document.getElementById('directHealDiceLabel').textContent = `Roll ${healDice}${stackLabel}:`;
  document.getElementById('directHealTotal').textContent = '—';

  if (moveMod && modBonus !== 0) {
    modRow.style.display = 'block';
    modRow.textContent = `${moveMod} modifier bonus: ${modBonus >= 0 ? '+' : ''}${modBonus}`;
  } else {
    modRow.style.display = 'none';
  }

  const oldInput = document.getElementById('directHealDiceInput');
  const newInput = oldInput.cloneNode(true);
  newInput.value = '';
  oldInput.parentNode.replaceChild(newInput, oldInput);

  const oldBtn = document.getElementById('directHealConfirm');
  const newBtn = oldBtn.cloneNode(true);
  newBtn.disabled = true;
  oldBtn.parentNode.replaceChild(newBtn, oldBtn);

  const oldSkip = document.getElementById('directHealSkip');
  const newSkip = oldSkip.cloneNode(true);
  oldSkip.parentNode.replaceChild(newSkip, oldSkip);

  document.getElementById('directHealDiceInput').addEventListener('input', function () {
    const val = parseInt(this.value);
    const totalEl = document.getElementById('directHealTotal');
    const confirmBtn = document.getElementById('directHealConfirm');
    if (val > 0) {
      const total = (val * stacks) + modBonus;
      totalEl.textContent = `${total} HP`;
      confirmBtn.disabled = false;
    } else {
      totalEl.textContent = '—';
      confirmBtn.disabled = true;
    }
  });

  document.getElementById('directHealConfirm').addEventListener('click', function () {
    commitMove(); // the heal was applied -- the shared battle's pending move is paid for now (no-op elsewhere)
    const diceVal = parseInt(document.getElementById('directHealDiceInput').value);
    if (!diceVal || diceVal < 1) return;
    const total = (diceVal * stacks) + modBonus;
    combatant.currentHp = Math.min(combatant.currentHp + total, combatant.maxHp);
    showToast(`${combatant.name}: ${moveName} restored ${total} HP!`, 'success');
    logBattleEvent({ type: 'heal', actorId: combatant.id, actorName: combatant.name, text: `${combatant.name} restored ${total} HP from ${moveName}` });

    const pd = JSON.parse(sessionStorage.getItem(combatant.entityKey) || 'null');
    if (pd) {
      pd.current.hp = combatant.currentHp;
      sessionStorage.setItem(combatant.entityKey, JSON.stringify(pd));
      const td = loadTrainer();
      PokemonAPI.updateLiveStats(td.name, pd.name, 'HP', combatant.currentHp)
        .catch(e => console.error('Direct heal HP sync:', e));
    }

    saveCombatState(state);
    rerenderBattle(state);
    popup.style.display = 'none';
  });

  document.getElementById('directHealSkip').addEventListener('click', function () {
    popup.style.display = 'none';
  });

  popup.style.display = 'flex';
}

function showSpitUpPopup(combatant, stacks) {
  const popup = document.getElementById('spitUpPopup');
  document.getElementById('spitUpTarget').textContent = combatant.name;
  document.getElementById('spitUpMultiplier').textContent = stacks > 0 ? `×${stacks}` : '0 Stockpile stacks';

  const oldBtn = document.getElementById('spitUpDismiss');
  const newBtn = oldBtn.cloneNode(true);
  oldBtn.parentNode.replaceChild(newBtn, oldBtn);
  document.getElementById('spitUpDismiss').addEventListener('click', () => {
    popup.style.display = 'none';
  });

  popup.style.display = 'flex';
}

function showTrainerHpVpPopup(combatant, state) {
  const popup = document.getElementById('trainerHpVpPopup');

  const refreshStatus = () => {
    document.getElementById('trainerHpVpTitle').textContent = `${combatant.name} — HP / VP`;
    document.getElementById('trainerHpVpStatus').textContent =
      `HP: ${combatant.currentHp} / ${combatant.maxHp}   ·   VP: ${combatant.currentVp} / ${combatant.maxVp}`;
  };
  refreshStatus();

  const hpInput = document.getElementById('trainerHpVpHpInput');
  const vpInput = document.getElementById('trainerHpVpVpInput');
  hpInput.value = '';
  vpInput.value = '';

  const syncTrainer = () => {
    const td = loadTrainer();
    td.current.hp = combatant.currentHp;
    td.current.vp = combatant.currentVp;
    storeTrainer(td);
    TrainerAPI.update(td).catch(e => console.error('Trainer HP/VP sync:', e));
  };

  const oldAdd = document.getElementById('trainerHpVpAddBtn');
  const newAdd = oldAdd.cloneNode(true);
  oldAdd.parentNode.replaceChild(newAdd, oldAdd);

  const oldRemove = document.getElementById('trainerHpVpRemoveBtn');
  const newRemove = oldRemove.cloneNode(true);
  oldRemove.parentNode.replaceChild(newRemove, oldRemove);

  const oldClose = document.getElementById('trainerHpVpCloseBtn');
  const newClose = oldClose.cloneNode(true);
  oldClose.parentNode.replaceChild(newClose, oldClose);

  document.getElementById('trainerHpVpAddBtn').addEventListener('click', () => {
    const hp = parseInt(hpInput.value) || 0;
    const vp = parseInt(vpInput.value) || 0;
    if (hp > 0) combatant.currentHp = Math.min(combatant.currentHp + hp, combatant.maxHp);
    if (vp > 0) combatant.currentVp = Math.min(combatant.currentVp + vp, combatant.maxVp);
    saveCombatState(state);
    rerenderBattle(state);
    syncTrainer();
    refreshStatus();
    hpInput.value = ''; vpInput.value = '';
  });

  document.getElementById('trainerHpVpRemoveBtn').addEventListener('click', () => {
    const hp = parseInt(hpInput.value) || 0;
    const vp = parseInt(vpInput.value) || 0;
    if (hp > 0) combatant.currentHp = combatant.currentHp - hp; // no floor -- see handleHpVpDelta
    if (vp > 0) combatant.currentVp = Math.max(0, combatant.currentVp - vp);
    saveCombatState(state);
    rerenderBattle(state);
    syncTrainer();
    refreshStatus();
    hpInput.value = ''; vpInput.value = '';
  });

  document.getElementById('trainerHpVpCloseBtn').addEventListener('click', () => {
    popup.style.display = 'none';
  });

  popup.style.display = 'flex';
}

// The six conditions this page has always handled itself (end-of-turn damage / reminders,
// their own badge colors). Shared statuses for the matching conditions borrow these names.
const LEGACY_STATUS_NAMES = ['Poison', 'Burn', 'Confusion', 'Paralysis', 'Sleep', 'Freeze'];

function endTurnForCombatant(combatantId, state) {
  const c = state.combatants.find(x => x.id === combatantId);
  if (!c) return;

  const remaining = [];
  for (const se of c.statusEffects) {
    if (se.name === 'Ingrain') {
      // Duration managed by the end-turn intercept; preserve as-is (already decremented or removed there)
      remaining.push(se);
      continue;
    }
    if (se.serverStatusId && !LEGACY_STATUS_NAMES.includes(se.name)) {
      // Shared-combat effects (AC -1, Restrained, ...) are shown as badges and expired by the
      // server; a reminder toast on every end of turn would just be noise.
      remaining.push(se);
      continue;
    }
    if ((se.name === 'Poison' || se.name === 'Burn') && se.serverStatusId) {
      // The shared battle's Poisoned/Burning (combat-wip.js's LEGACY_BADGE_NAMES borrows these names): the server deals
      // and logs that damage itself (routes_combat.py's _apply_condition_turn_damage) -- taking it here too doubled it.
      remaining.push(se);
      continue;
    }
    if (se.name === 'Poison' || se.name === 'Burn') {
      const dmg = c.proficiency;
      c.currentHp = c.currentHp - dmg; // no floor -- see handleHpVpDelta
      showToast(`${c.name}: ${se.name}! −${dmg} HP`, 'warning');
    } else if (se.name === 'Confusion') {
      showToast(`${c.name}: Confused! Roll a confusion check.`, 'info');
    } else if (se.name === 'Paralysis') {
      showToast(`${c.name}: Paralyzed! May be unable to move.`, 'warning');
    } else if (se.name === 'Sleep') {
      showToast(`${c.name}: Asleep! Roll to wake up.`, 'info');
    } else if (se.name === 'Freeze') {
      showToast(`${c.name}: Frozen! Roll to thaw.`, 'info');
    } else {
      // Custom condition — show name and effect (if any) as a reminder
      const reminder = se.description ? ` — ${se.description}` : '';
      showToast(`${c.name}: ${se.name}${reminder}`, 'info');
    }
    if (se.duration === -1) remaining.push(se);
    else if (se.duration - 1 > 0) remaining.push({ ...se, duration: se.duration - 1 });
  }
  c.statusEffects = remaining;
  _syncStatusConditionToDb(c, state);

  // Advance to next living combatant
  const total = state.combatants.length;
  const currentC = state.combatants[state.activeTurnIndex];
  let next = state.activeTurnIndex;
  let wrapped = false;
  for (let i = 1; i <= total; i++) {
    const candidate = (state.activeTurnIndex + i) % total;
    if (candidate < state.activeTurnIndex || candidate === 0) wrapped = true;
    if (state.combatants[candidate].currentHp > 0) { next = candidate; break; }
  }
  if (wrapped) {
    state.round++;
    const roundLabel = document.querySelector('.combat-round-label');
    if (roundLabel) roundLabel.textContent = `Round ${state.round}`;
  }
  state.activeTurnIndex = next;

  // Start-of-turn ability effects
  const nextC = state.combatants[next];
  // Not in the shared battle (_onAddStatus is only set there): the server drains it at the start of the turn
  // (_ability_auto 'start_of_turn'), and this screen's "next" is just its own next card, not whoever really goes next.
  if (!_onAddStatus && nextC && nextC.type === 'pokemon' && hasAbility(nextC, 'Energy Intensive')) {
    const drain = nextC.proficiency || 2;
    nextC.currentVp = Math.max(0, nextC.currentVp - drain);
    showToast(`${nextC.name}: Energy Intensive — −${drain} VP at start of turn`, 'warning');
  }

  state.combatants.forEach((cc, idx) => { if (idx !== next) cc.isExpanded = false; });
  saveCombatState(state);
  rerenderBattle(state);
}

function _syncStatusConditionToDb(c, state) {
  if (c.type !== 'pokemon' || !c.entityKey) return;
  const pd = JSON.parse(sessionStorage.getItem(c.entityKey) || 'null');
  if (!pd) return;
  // The shared battle's card state holds only the one combatant on screen, so fall back to the logged-in trainer.
  const trainerName = state.combatants.find(x => x.type === 'trainer')?.name
    || loadTrainer().name || '';
  pd.statusConditions = c.statusEffects.filter(s => !s.serverStatusId).map(s => s.name);
  sessionStorage.setItem(c.entityKey, JSON.stringify(pd));
  PokemonAPI.updateLiveStats(trainerName, pd.name, 'StatusConditions', JSON.stringify(pd.statusConditions)).catch(e => console.error('Status sync:', e));
}

function addStatusEffect(combatantId, effectName, state, description = '') {
  if (_onAddStatus) {
    // Shared battle: a real shared status on the server, so everyone sees it and its badge opens the detail popup.
    const form = document.getElementById(`customStatusForm_${combatantId}`);
    if (form) form.style.display = 'none';
    _onAddStatus(combatantId, effectName, description);
    return;
  }
  const c = state.combatants.find(x => x.id === combatantId);
  if (!c || c.statusEffects.find(s => s.name === effectName)) return;
  const entry = { name: effectName, duration: -1 };
  if (description) entry.description = description;
  c.statusEffects.push(entry);
  saveCombatState(state);
  rerenderBattle(state);
  _syncStatusConditionToDb(c, state);
  logBattleEvent({ type: 'status-applied', actorId: c.id, actorName: c.name, text: `${c.name} is now ${effectName}` });
}

function removeStatusEffect(combatantId, effectName, state) {
  const c = state.combatants.find(x => x.id === combatantId);
  if (!c) return;
  c.statusEffects = c.statusEffects.filter(s => s.name !== effectName);
  saveCombatState(state);
  rerenderBattle(state);
  _syncStatusConditionToDb(c, state);
  logBattleEvent({ type: 'status-removed', actorId: c.id, actorName: c.name, text: `${c.name} is no longer ${effectName}` });
}

// ============================================================================
// MOVE POPUP
// ============================================================================

/** Bide's own two-phase click handler (see routes_combat.py's _bide_use) --
 * bideUse is the same call either way, the server decides activate vs.
 * resolve from the participant's own current state; this only has to tell
 * which one just happened from the fresh response, since the live push
 * that will eventually update `c.bideCharging` hasn't arrived yet. */
async function _handleBideClick(c, move, state, onBideResolve) {
  if (!c.bideCharging) {
    const confirmed = await showCombatConfirm(
      'Damage you take from now until you use Bide again will be doubled and dealt back as a normal ranged attack.',
      { title: 'Activate Bide', yesLabel: 'Activate', noLabel: 'Cancel' },
    );
    if (!confirmed) return;

    // Same VP-spend showMovePopup's own onUseMove does for every other
    // move (see attachBattleListeners below) -- replicated here since Bide
    // never opens that popup at all, there's nothing on it to roll. Paid
    // once, on activation, not again on the later unleash click -- Bide is
    // "used" once, its payoff just lands a turn (or more) later.
    const vpCost = parseInt(move.vpCost) || 0;
    let newVp = c.currentVp - vpCost;
    let newHp = c.currentHp;
    if (newVp < 0) { newHp += newVp; newVp = 0; } // no floor -- see handleHpVpDelta
    c.currentHp = newHp;
    c.currentVp = newVp;
    saveCombatState(state);
    rerenderBattle(state);
    logBattleEvent({ type: 'move-used', actorId: c.id, actorName: c.name, move: 'Bide', text: `${c.name} used Bide (-${vpCost} VP)` });

    try { await CombatAPI.bideUse(c.id); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
    return;
  }

  // 10th-level "hold for a second turn" option -- allowed once per charge
  // (bideHeld resets to false on the NEXT activation, see routes_combat.py's
  // _bide_use). Two sequential yes/no prompts rather than a single
  // repurposed one, so closing/cancelling EITHER one is always a safe
  // no-op -- a single "Hold vs Unleash" confirm would make dismissing it
  // silently commit to whichever action happened to be "no".
  let hold = false;
  if ((c.level || 0) >= 10 && !c.bideHeld) {
    hold = await showCombatConfirm(
      "You're 10th level or higher -- hold Bide for one more turn instead of unleashing now? Only once per charge; more time charging means more damage taken, and dealt back.",
      { title: 'Bide', yesLabel: 'Hold', noLabel: "Don't Hold" },
    );
  }
  if (!hold) {
    const confirmed = await showCombatConfirm(
      'Unleash Bide now? This locks in your stored damage and moves straight to picking a target.',
      { title: 'Unleash Bide', yesLabel: 'Unleash', noLabel: 'Cancel' },
    );
    if (!confirmed) return;
  }

  try {
    const result = await CombatAPI.bideUse(c.id, hold);
    if (hold) { showToast(`${c.name} holds Bide for one more turn.`, 'info'); return; }
    const dealt = result?.data?.participants?.[c.id]?.pendingBideDamage;
    if (typeof dealt === 'number' && onBideResolve) onBideResolve({ combatantId: c.id, dealt });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** {min, avg, max} of `dice` ("2d6 + 1d4", any flat numbers in it count too) plus `flat` and the ability dice rolled on
 * their own ([{dice}]) -- null when there's nothing to roll. Never below 0. */
function damageRangeOf(dice, flat = 0, extra = []) {
  if (!dice) return null;
  const all = [dice, ...(extra || []).map(d => d?.dice).filter(Boolean)].join(' + ');
  let min = flat, max = flat, avg = flat, rolled = false;
  for (const [, sign, term] of all.matchAll(/([+-]?)\s*(\d*d\d+|\d+)/gi)) {
    const k = sign === '-' ? -1 : 1;
    const d = term.match(/^(\d*)d(\d+)$/i);
    if (d) {
      const n = Number(d[1] || 1), sides = Number(d[2]);
      min += k * n; max += k * n * sides; avg += k * n * (sides + 1) / 2;
      rolled = true;
    } else {
      const v = k * Number(term);
      min += v; max += v; avg += v;
    }
  }
  if (!rolled) return null;
  const round1 = v => Math.round(v * 10) / 10;
  return { min: Math.max(0, min), avg: Math.max(0, round1(avg)), max: Math.max(0, max) };
}

/** The shared battle: another combatant's move (another player's creature, or a player's for the DM), in the same popup
 * the owner gets -- its effect and damage worked out from that creature's own stats -- with Use Move switched off.
 * `c` is a combatant in renderCombatCard's shape (combat-wip.js's _moveViewFor). */
export function showMoveDetailsReadOnly(moveName, c, { round } = {}) {
  loadCombatMoves();
  return showCombatMoveDetails(moveName, c.id, { combatants: [c], round }, { viewOnly: true });
}

/** A move made for the very state that otherwise stops a creature acting (the shared battle's incapacitatedBy): Snore /
 * Sleep Talk while asleep, Flame Wheel / Flare Blitz / Fusion Flare thawing the user out while frozen. */
function _usableWhileIncapacitated(condition, move) {
  const text = String(move?.description || '');
  if (condition === 'asleep') return /while you are asleep|only be used if you are asleep/i.test(text);
  if (condition === 'frozen') return /thaw/i.test(text);
  return false;
}

async function showCombatMoveDetails(moveName, combatantId, state, { onDamageResolved, onSaveTriggered, onReactiveSave, onMultiHitAoe, onEffectsOnly, onBideResolve, viewOnly } = {}) {
  // Only combat-wip.js's shared-combat flow ever passes any of these (see
  // _attachMainFocusListeners) -- the legacy page's own attachCombatListeners()
  // calls attachBattleListeners(state) with none of them, so this stays false
  // there and that page's own confirm-popup step is unaffected. viewOnly (showMoveDetailsReadOnly) is the shared
  // battle too: the same ability and battle rules apply to the numbers shown.
  const _isSharedCombat = !!(onDamageResolved || onSaveTriggered || onReactiveSave || onMultiHitAoe || onEffectsOnly || viewOnly);
  if (!_moves) { showToast('Move data not loaded.', 'warning'); return; }
  let move = _moveMap.get(moveName);
  if (!move) { showToast(`Move "${moveName}" not found.`, 'warning'); return; }

  const c = state.combatants.find(x => x.id === combatantId);
  if (!c) return;

  // The weather the user is standing in (a tile-limited weather only counts for whoever is on it); the legacy local
  // engine has no zones, so it falls back to its one global weather.
  const _weathers = c.activeWeathers || (state.weather ? [state.weather] : []);
  // Weather Ball: the move's type follows the weather. Overriding `move` here carries the new type everywhere
  // downstream -- STAB, the popup colour/label, and the damage handed to the shared-combat callbacks below.
  const _weatherType = weatherMoveType(moveEffectsFor(moveName), _weathers);
  if (_weatherType && _weatherType !== move.type) move = { ...move, type: _weatherType };
  const _berryType = itemMoveType(moveEffectsFor(moveName), heldBerriesOf(c)); // Natural Gift
  if (_berryType) move = { ...move, type: _berryType };
  // The zones this combatant is standing in (a tile-limited zone only counts for whoever is on it).
  const _zones = c.activeTerrains || (state.terrain ? [state.terrain] : []);
  // Ion Deluge: "any normal-type move activated within 50 feet of you is considered electric-type".
  if (zoneRuleActive(_zones, 'ion_deluge') && move.type === 'Normal') move = { ...move, type: 'Electric' };
  // The shared battle's ability engine (ability-mods.js): what this creature's ability does to this move. Its type
  // first (Pixilate, Normalize...), since STAB and every type filter read it; the numbers are folded in once
  // computeMoveData has run (below). The legacy page never gets here (no ability data, _isSharedCombat false).
  const _moveFx = moveEffectsFor(moveName);
  const _abilityMods = _isSharedCombat ? moveAbilityMods(c, move, {
    damaging: !!parseDamageDice(move.description || '', move.scaling || '', c.level, move.baseDamageDice || null),
    melee: isMeleeMoveRow(move),
    soundBased: !!moveFlagsFor(moveName).soundBased,
    attackRoll: !moveFlagsFor(moveName).noAttackRoll,
    recoil: _moveFx.some(e => e.kind === 'recoil'),
    negativeCondition: _moveFx.some(e => e.kind === 'condition' && e.target !== 'self'),
  }) : null;
  if (_abilityMods && _abilityMods.type !== move.type) move = { ...move, type: _abilityMods.type };
  // Triage / Grassy Surge / Imposter / Mercury's Blessing (a bonus action), Dazzling / Queen Majesty (an action instead):
  // the popup shows the cost that applies.
  const _cost = _isSharedCombat ? _abilityActionCost(c, moveName, /bonus action/i.test(move.action || '')) : null;
  if (_cost) {
    const action = String(move.action || '1 action');
    const swapped = _cost.bonus ? action.replace(/\b1 action\b/i, '1 bonus action') : action.replace(/\b(1 )?bonus action\b/i, '1 action');
    move = { ...move, action: `${swapped} (${_cost.note})` };
  }
  // Storm Surge ("only while it is raining"), Aurora Veil ("only while it is hailing"), Endeavor ("not in the first round").
  // Limit Break (below 50% HP), Dawn Burst (above 75%), Snore (asleep), Recompose (no enemy in melee range). Statuses and the
  // nearest enemy are only known in the shared battle (bridged onto `c` by combat-wip.js); unknowns never block.
  const _weatherBlock = weatherRequirementUnmet(moveEffectsFor(moveName), _weathers) || roundRequirementUnmet(moveEffectsFor(moveName), state.round)
    || selfRequirementUnmet(moveEffectsFor(moveName), { hp: c.currentHp, maxHp: c.maxHp, statuses: c.liveStatuses, nearestHostileFt: c.nearestHostileFt,
      round: c.enteredRound != null ? state.round : null, enteredRound: c.enteredRound,
      items: _isSharedCombat ? { held: heldNames(c), berries: heldBerriesOf(c), ateBerry: c.ateBerry, lastUsed: c.lastItemUsed, round: state.round } : null });
  // The shared battle's "can't use this one now" (bridged onto `c` by combat-wip.js; never set on the legacy engine):
  // Disable / Imprison / Throat Chop, Encore's lock, and burrowed underground -- from down there only a move like Dig
  // or one on itself alone (range "Self") works; anything else has to wait until it's back up on the surface.
  // Not holding the floor (the shared battle's `hasFloor`: its own turn, a reaction it started, or an extra action): the
  // server would refuse the hit after the VP was already spent.
  const _useBlock = c.hasFloor === false ? `It isn't ${c.name}'s turn -- moves are used on its own turn (press React first for a reaction)`
    : c.incapacitatedBy && !_usableWhileIncapacitated(c.incapacitatedBy, move) ? `${c.name} is ${c.incapacitatedBy} and can't act`
    // Blocking or halving an attack (Protect, Reflect, Wide Guard...) only means something mid-attack: on its own turn it
    // would be paid for, then refused (a 3v3 test). Other reaction moves (Withdraw...) still work any time.
    : c.reacting === false && moveEffectsFor(moveName).some(e => e.kind === 'block_attack' || e.kind === 'damage_multiplier')
      ? `${moveName} only works as a reaction -- press React when an attack comes`
    : (c.disabledMoves || []).includes(moveName) ? `${moveName} is disabled right now`
    // Assault Vest: "can only use damaging moves"
    : _isSharedCombat && !_dealsDamage(move, c) && abilityEffectsOf(c).some(x => x.effect.kind === 'only_damaging_moves')
      ? `${abilityEffectsOf(c).find(x => x.effect.kind === 'only_damaging_moves').ability}: ${c.name} can only use damaging moves`
    // Negating Cone: "all moves that are not normal type are negated within the affected area" (the beholder's own aren't).
    : _isSharedCombat && move.type !== 'Normal' && negatingConeOver(c.id, c.id) ? `${negatingConeOver(c.id, c.id)}: non-normal moves don't work inside its cone`
    // Truant: "cannot use the same move in back to back rounds" (combat-wip.js bridges last round's moves).
    : c.repeatBlocked?.moves?.includes(moveName) ? `${c.repeatBlocked.ability}: ${c.name} used ${moveName} last round -- not twice in a row`
    : c.lockedMove && c.lockedMove !== moveName ? `Only ${c.lockedMove} can be used right now`
    : c.burrowed && moveFlagsFor(moveName).semiInvulnerable !== 'underground' && String(move.range || '').trim().toLowerCase() !== 'self'
      ? 'Burrowed underground -- come up to the surface first (only a move like Dig, or one on itself, works from down there)'
      : null;

  // Bide -- a genuinely different shape from every other move: no dice at
  // all, its payoff is computed server-side from damage actually taken
  // (see routes_combat.py's _bide_use). Shared combat only -- needs the
  // live session's log, which the legacy standalone engine has no
  // equivalent of. Short-circuits the rest of this function entirely;
  // there's no normal move-details view for a move with nothing to roll.
  if (_isSharedCombat && moveName === 'Bide' && !viewOnly) {
    _handleBideClick(c, move, state, onBideResolve);
    return;
  }

  // Formation Strike -- "1d6 + MOVE steel damage for EACH creature in your
  // formation", and this app has no formation/roster concept to count that
  // from (the user's own call: just ask). Asked once per use, not tracked
  // as state -- cancelling/leaving it blank cancels the move entirely,
  // there's no sane damage to show without a number.
  let _formationSize = null;
  if (moveName === 'Formation Strike' && !viewOnly) {
    _formationSize = await showCombatPrompt(
      'How many creatures are in your formation? This decides how many damage dice you roll.',
      { title: 'Formation Strike', defaultValue: 1, min: 1 },
    );
    if (!_formationSize || _formationSize < 1) return;
  }

  // Trainer path bonuses are the viewer's own trainer's -- another player's trainer isn't known here, so none for viewOnly.
  const trainerData = viewOnly ? emptyTrainer() : loadTrainer();
  const trainerPath = trainerData.trainerPath || '';
  const trainerLevel = parseInt(trainerData.level) || 1;
  const specializationsStr = trainerData.specializations.join(', ');

  // Magic Room suppresses held items for everyone inside it; Embargo for the one it hit.
  const _itemsSuppressed = zoneRuleActive(_zones, 'magic_room') || !!c.itemsEmbargoed || !!c.itemsOff;
  const heldItemNames = _itemsSuppressed ? [] : (c.item || '').split(',').map(s => s.trim()).filter(Boolean);
  const cachedItems = getCachedItems();
  const heldItemEffects = heldItemNames.map(name => {
    const dbItem = cachedItems.find(i => i.name === name);
    return dbItem ? (dbItem.effect || dbItem.description || '') : '';
  });

  const computedData = computeMoveData(
    move,
    {
      // Psychic Boost / Dark Native / Winter Roots...: proficient with those moves = they count as its own type.
      types: [...(c.types || []), ...(_abilityMods?.extraTypes || [])],
      strMod: c.strMod, dexMod: c.dexMod, conMod: c.conMod,
      intMod: c.intMod, wisMod: c.wisMod, chaMod: c.chaMod,
      proficiency: c.proficiency,
      stabBonusValue: c.stabBonusValue || 2,
      level: c.level,
      hasToughClaws: hasAbility(c, 'Tough Claws'),
      // Calm Mind/Tail Glow's own "double your STAB [bonus/damage]" --
      // WIP-only bridged field (combat-wip.js's _syncLocalCombatState),
      // undefined (-> computeMoveData's own default of 1) on the legacy
      // standalone engine.
      // Rototiller: grass-type creatures inside it double their STAB bonus on grass-type moves.
      stabMultiplier: (c.stabMultiplier || 1) * (zoneRuleActive(_zones, 'rototiller') && move.type === 'Grass' && (c.types || []).includes('Grass') ? 2 : 1)
        * (_abilityMods?.stabMultiplier || 1), // Sand Force, Reckless...
      // Live `damage_rolls` stat statuses -- WIP-bridged, undefined on the legacy engine.
      damageRollBonus: c.damageRollBonus,
    },
    { path: trainerPath, level: trainerLevel, specializationsStr },
    _isSharedCombat ? [] : heldItemEffects // the shared battle has the items' own effects (moveAbilityMods above)
  );

  // The ability's numbers (see _abilityMods above): attack bonus, extra dice, flat damage, save DC, and Overgrow's "50%
  // more dice" -- rolled in its own field on the damage step (computedData.abilityDice), never rounded. Breakdowns read
  // "(Proficiency +3, STR +2)" -- the ability parts go inside.
  if (_abilityMods) {
    const addParts = (text, parts) => (parts.length ? `(${[text.replace(/^\(|\)$/g, ''), ...parts].filter(Boolean).join(', ')})` : text);
    if (_abilityMods.attack) {
      computedData.attackBonus += _abilityMods.attack;
      computedData.attackBreakdown = addParts(computedData.attackBreakdown, _abilityMods.atkParts);
    }
    if (computedData.damageDice) {
      let dice = computedData.damageDice;
      const dmgParts = [..._abilityMods.dmgParts];
      const half = _abilityMods.diceMultiplier !== 1 ? abilityExtraDice(dice, _abilityMods.diceMultiplier) : null;
      if (half) {
        const label = _abilityMods.diceMultiplierFrom.join(' + ');
        computedData.abilityDice = [{ label, ...half }];
        dmgParts.push(`${label} +${half.dice}, rolled on its own`);
      }
      for (const d of _abilityMods.extraDice) dice = `${dice} + ${d}`;
      computedData.damageDice = dice;
      computedData.damageBonus += _abilityMods.damageFlat;
      computedData.damageBreakdown = addParts(computedData.damageBreakdown, dmgParts);
    }
    if (_abilityMods.dcBonus && computedData.moveDC != null) computedData.moveDC += _abilityMods.dcBonus;
  }
  // A save DC the move's own text sets ("a DC 10 Constitution saving throw" -- Release Spores), not the user's Move DC
  if (moveFlagsFor(moveName).fixedDC) computedData.moveDC = Number(moveFlagsFor(moveName).fixedDC);
  // "20 flat damage" (Sonic Boom): nothing added to it -- no MOVE, no STAB
  if (moveFlagsFor(moveName).noDamageBonus) { computedData.damageBonus = 0; computedData.damageBreakdown = ''; }

  // noCastDamage moves: the dice in their text aren't a damage roll made when the move is cast -- they belong to what it does LATER
  // (Spikes/Uproar's zone hazard, Mirror Coat's reduction and return hit, Etheric Discharge's VP multiplier) -- so casting must not open
  // the single-target damage flow, which would otherwise be triggered just by NdM appearing in the description.
  // The shared battle still SHOWS a zone's damage (Smog, Poison Gas, Spikes...): rolled once when it's placed, with this
  // same bonus (combat-wip.js's set_terrain), and taken by every creature it hits after that.
  let _zoneDamageDice = null;
  if (_isSharedCombat && moveFlagsFor(moveName).noCastDamage) {
    const _hz = moveEffectsFor(moveName).find(e => e.kind === 'set_terrain' && (e.hazard?.dice || e.hazard?.diceTiers))?.hazard;
    if (_hz) _zoneDamageDice = tierAt(_hz.diceTiers, c.level) || _hz.dice || null;
  }
  if (moveFlagsFor(moveName).noCastDamage) { computedData.damageDice = null; computedData.nextTierDice = null; }

  const heldItemsHTML = _itemsSuppressed && (c.item || '').trim()
    ? `<strong>Held Items:</strong><div style="margin-top:0.3rem;opacity:0.8;">Not working right now (${c.itemsOff || 'Magic Room or Embargo'}).</div>`
    : heldItemNames.length > 0
    ? '<strong>Held Items:</strong>' + heldItemNames.map(name => {
        const dbItem = cachedItems.find(i => i.name === name);
        return dbItem
          ? `<div style="margin-top:0.3rem;"><strong>${dbItem.name}:</strong> ${dbItem.effect || dbItem.description || 'No description'}</div>`
          : `<div style="margin-top:0.3rem;"><strong>${name}:</strong> No description available</div>`;
      }).join('')
    : '';

  const _bonusSpent = _isSharedCombat && (!!c.bonusActionUsed || !!c.bonusActionBlockedBy) && _isBonusActionMove(moveName, c);
  // A release / follow-up / Outrage's next rampage round was paid for on the first use -- its recharge doesn't stop it.
  const _rechargeInfo = c.releasableMoves?.[moveName] ? undefined : c.rechargeStates?.[moveName];
  const chargesLeft = _rechargeInfo !== undefined ? _rechargeInfo.chargesLeft : undefined;

  const _moveLower = moveName.toLowerCase();
  const _stacks = c.stockpileStacks || 0;
  const _isStackMove = _moveLower === 'spit up' || _moveLower === 'swallow';
  const _stackNote = _isStackMove
    ? (_stacks === 0
        ? 'Stockpile: 0 stacks — use Stockpile first'
        : `Stockpile: ×${_stacks} stack${_stacks > 1 ? 's' : ''}`)
    : undefined;

  // Heal dice display for "regain a base X hit points" moves
  const _fullMoveDesc = (move.description || '') + ' ' + (move.scaling || '');
  const _isDirectHeal = /regain\s+a\s+base\s+.*?\s+hit\s+points/i.test(_fullMoveDesc);
  // Same drain-heal pattern move-popup.js's own post-use check already uses
  // -- reused here (rather than re-derived) so "is this move actually
  // offensive" agrees with what that popup itself already decided a heal
  // move is, instead of drifting from a second copy of the same regex.
  // The shared battle has none: a drain move (Mega Drain, Giga Drain) is an attack there like Absorb -- target, roll,
  // damage -- and its own `heal` effect gives back half of what it really dealt. Taking it out of the damage flow left
  // it dealing no damage at all, only a heal from a typed-in number (a 3v3 simulation, 2026-12-15).
  const _isDrainHeal = !_isSharedCombat && /the\s+damage\s+dealt\s+is\s+restored\s+to\s+the\s+user/i.test(_fullMoveDesc);
  let _diceLabel, _diceOverride, _diceBreakdownOverride;
  // The dice and flat bonus the damage roll really takes once the notes below are in (Spit Up's stacks, Rollout's
  // streak, Power-Up Punch...) -- the shared battle's damage step is handed these (see onUseMove), not the bare move's.
  let _effDice = computedData.damageDice;
  let _effFlat = 0;
  if (_isDirectHeal) {
    const _healDice = getHealDiceForLevel(move, c.level || 1);
    const _healMoveMod = (move.moveStat || '').trim();
    const _healModBonus = _healMoveMod ? getStatMod(c, _healMoveMod) : 0;
    const _healStacks = _moveLower === 'swallow' ? Math.max(_stacks, 1) : 1;
    const _diceStr = _healStacks > 1 ? `${_healDice} ×${_healStacks}` : _healDice;
    _diceOverride = _healModBonus !== 0
      ? `${_diceStr} ${_healModBonus >= 0 ? '+' : ''}${_healModBonus}`
      : _diceStr;
    _diceBreakdownOverride = _healMoveMod && _healModBonus !== 0
      ? `${_healMoveMod} modifier: ${_healModBonus >= 0 ? '+' : ''}${_healModBonus}`
      : '';
  } else if (_moveLower === 'spit up' && _stacks > 1 && computedData.damageDice) {
    // Spit Up's own damage-side counterpart to Swallow's _healStacks above --
    // the stack note/reset (see onUseMove's own Stockpile/Spit Up handling)
    // already existed, but the actual DAMAGE dice shown here were never
    // multiplied to match it.
    const _adjustedDice = multiplyDiceString(computedData.damageDice, _stacks);
    _effDice = _adjustedDice;
    _diceOverride = computedData.damageBonus > 0 ? `${_adjustedDice} + ${computedData.damageBonus}` : _adjustedDice;
    _diceBreakdownOverride = [computedData.damageBreakdown, `×${_stacks} (Stockpile)`].filter(Boolean).join(' · ');
  } else if (_formationSize > 1 && computedData.damageDice) {
    const _adjustedDice = multiplyDiceString(computedData.damageDice, _formationSize);
    _effDice = _adjustedDice;
    _diceOverride = computedData.damageBonus > 0 ? `${_adjustedDice} + ${computedData.damageBonus}` : _adjustedDice;
    _diceBreakdownOverride = [computedData.damageBreakdown, `×${_formationSize} (formation size)`].filter(Boolean).join(' · ');
  } else if (moveName === 'Archive Blast' && computedData.damageDice) {
    // Distinct move types witnessed since this Pokemon was sent out (see
    // combat-wip.js's _witnessedMoveTypesSince) -- WIP-only, c.witnessedMoveTypes
    // is simply never set on the legacy standalone engine (no log to derive
    // it from), so this quietly no-ops there instead of asserting a wrong
    // number. "For every type... up to a maximum of 6d6" -- 1 base + up to
    // 5 more.
    const _witnessed = (c.witnessedMoveTypes || []).length;
    const _diceCount = Math.min(1 + _witnessed, 6);
    if (_diceCount > 1) {
      const _adjustedDice = multiplyDiceString(computedData.damageDice, _diceCount);
      _effDice = _adjustedDice;
      _diceOverride = computedData.damageBonus > 0 ? `${_adjustedDice} + ${computedData.damageBonus}` : _adjustedDice;
      _diceBreakdownOverride = [computedData.damageBreakdown, `×${_diceCount} dice (${_witnessed} move type${_witnessed === 1 ? '' : 's'} witnessed: ${c.witnessedMoveTypes.join(', ')})`].filter(Boolean).join(' · ');
    }
  }

  if (_zoneDamageDice && _diceOverride === undefined) {
    _diceLabel = 'Zone Damage:';
    _diceOverride = computedData.damageBonus > 0 ? `${_zoneDamageDice} + ${computedData.damageBonus}` : _zoneDamageDice;
    _diceBreakdownOverride = [computedData.damageBreakdown, 'rolled once when the zone is placed -- every creature it hits takes that total'].filter(Boolean).join(' · ');
  }

  // `damage_note` effects (see move-effects-schema.md's own section) --
  // Facade/Flail/Water Spout-style "double the damage if you're poisoned/
  // below X% HP" reminders, evaluated here against the ATTACKER's own
  // already-known HP/status (knowable before a target is even picked, unlike
  // a target-conditional move's own equivalent, which isn't built yet -- see
  // that section for why). A `diceMultiplier` recomputes the shown dice
  // string the same diceOverride mechanism above already uses (never stacks
  // with the heal-dice override -- no move is both); a `totalMultiplier`
  // (Water Spout's "halve the TOTAL after rolling") shows as a plain note
  // instead of a recomputed dice string, since halving the dice COUNT isn't
  // the same thing (a flat MOVE modifier doesn't halve with it, and the
  // distributions differ) -- safer to say so in words than assert a number
  // that might be wrong.
  let _damageNote = '';
  let _extraVpCost = 0;
  if (!_isDirectHeal && computedData.damageDice) {
    const _dmgNoteEffects = moveEffectsFor(moveName).filter(e => e.kind === 'damage_note');
    // Electric/Grassy/Psychic Terrain's doubled MOVE modifier applies to every move of its type, not just ones carrying effects.
    const _terrainNote = terrainDamageNote(c.activeTerrains || (state.terrain ? [state.terrain] : []), move.type);
    if (_terrainNote) _dmgNoteEffects.push(_terrainNote);
    if (_dmgNoteEffects.length) {
      const { diceMultiplier, diceNote, totalNote, flatBonus, flatNote, advantage, extraDiceCount, infoNote } = _evaluateDamageNotes(_dmgNoteEffects, c, computedData.highestMod, _weathers, moveName);
      // Fury Cutter/Ice Ball/Rollout's own escalating VP cost -- the exact
      // same streak position the damage multiplier above was just computed
      // from (see _consecutiveHitPosition's own docstring), so the two
      // always agree on where in the streak this particular use actually
      // is. Computed independently of the dice-override branch below since
      // position 0 (a fresh streak) correctly means +0 VP either way.
      const _streakEffect = _dmgNoteEffects.find(e => e.condition?.type === 'self_consecutive_move_hits');
      if (_streakEffect && c.lastHitMoveStreak?.moveName === moveName) {
        _extraVpCost = _consecutiveHitPosition(c.lastHitMoveStreak.count, _streakEffect.condition);
      }
      if (diceMultiplier > 1 || flatBonus || extraDiceCount > 0) {
        // extraDiceCount (real extra dice, Power Trip) and diceMultiplier
        // (Flail/Facade) never co-occur on the same move today, but compose
        // safely in whichever order they're applied -- multiply first, then
        // add the flat extra count, same as how flatBonus stacks on top too.
        let _adjustedDice = diceMultiplier > 1 ? multiplyDiceString(computedData.damageDice, diceMultiplier) : computedData.damageDice;
        if (extraDiceCount > 0) _adjustedDice = addDiceString(_adjustedDice, extraDiceCount);
        _effDice = _adjustedDice;
        _effFlat = flatBonus;
        const _totalFlat = computedData.damageBonus + flatBonus;
        _diceOverride = _totalFlat > 0 ? `${_adjustedDice} + ${_totalFlat}` : _adjustedDice;
        const _extraParts = [];
        if (diceMultiplier > 1) _extraParts.push(`×${diceMultiplier} dice (${diceNote})`);
        if (extraDiceCount > 0) _extraParts.push(`+${extraDiceCount} dice (${flatNote})`);
        if (flatBonus) _extraParts.push(`+${flatBonus} (${flatNote})`);
        _diceBreakdownOverride = [computedData.damageBreakdown, ..._extraParts].filter(Boolean).join(' · ');
      }
      if (totalNote) _damageNote = totalNote;
      else if (advantage) _damageNote = 'Roll damage with advantage — roll twice, take the higher';
      if (infoNote) _damageNote = [_damageNote, infoNote].filter(Boolean).join(' · ');
    }
  }

  // Power-Up Punch's stacks: "add 1d6 to all your melee damage rolls" per stack (WIP-bridged
  // `powerUpStacks`, 0 on the legacy engine). Appended as a separate dice term, since the stack
  // dice (d6) can't merge into whatever the move's own dice are.
  const _powerUpStacks = c.powerUpStacks || 0;
  if (_powerUpStacks > 0 && !_isDirectHeal && computedData.damageDice && String(move.range || '').trim() === 'Melee') {
    const _current = _diceOverride || (computedData.damageBonus > 0 ? `${computedData.damageDice} + ${computedData.damageBonus}` : computedData.damageDice);
    _diceOverride = `${_current} + ${_powerUpStacks}d6`;
    _effDice = `${_effDice} + ${_powerUpStacks}d6`;
    _diceBreakdownOverride = [_diceBreakdownOverride || computedData.damageBreakdown, `+${_powerUpStacks}d6 (Power-Up)`].filter(Boolean).join(' · ');
  }

  // Same "is this an offensive move that will hand off to onDamageResolved"
  // check the onUseMove callback below uses to decide whether to actually
  // call it -- reused here so the popup's own inline battle animation is
  // deferred (played later, once a target/attack-roll/hit is confirmed via
  // target-picker.js) for exactly the moves that will take that detour,
  // and plays immediately as before for anything else (self-heals, legacy
  // combat.js callers that never pass onDamageResolved at all).
  const _willDeferToTargetPicker = !!onDamageResolved && !!computedData.damageDice && !_isDrainHeal && !_isDirectHeal;
  // Save-triggered moves (the user's own manual categorization -- see
  // moveCategoriesFor's docstring) detour through save-picker.js instead:
  // no attack roll, no AC comparison -- the TARGET rolls a save against
  // this move's DC (already computed as computedData.moveDC). Takes
  // priority over the target-picker detour above when both would
  // otherwise apply -- a categorized move is either one or the other,
  // never both, by construction of the categorization data itself.
  const _isSaveTriggered = moveCategoriesFor(moveName).includes('trigger_saving_throw');
  const _willDeferToSavePicker = _isSaveTriggered && !!onSaveTriggered;
  // Reactive-save moves (Wing Buffer, etc.) are the mirror image of the
  // above: the move's OWN USER is the one who saves, against whoever
  // attacked them -- not a chosen target's own DC. See combat-wip.js's
  // _handleReactiveSave for the auto-detect-from-the-log logic this hands
  // off to.
  const _isReactiveSave = moveCategoriesFor(moveName).includes('reactive_save');
  const _willDeferToReactiveSave = _isReactiveSave && !!onReactiveSave;
  // multi_hit_aoe moves (Judgment, Meteor Swarm, etc.) take priority over
  // BOTH single-target detours above -- a move can be tagged multi_hit_aoe
  // AND TRIGGER SAVING THROW at once (Judgment is exactly this: one save
  // per creature in the blast), but the very first step differs -- who's
  // even affected has to be picked (multi-target-picker.js) before any
  // per-target save/attack-roll resolution can happen at all. See
  // combat-wip.js's _handleMultiHitAoe, which re-uses pickTargetAgain/
  // confirmSecondarySave per selected target once that's settled.
  const _isMultiHitAoe = moveCategoriesFor(moveName).includes('multi_hit_aoe');
  const _willDeferToMultiHitAoe = _isMultiHitAoe && !!onMultiHitAoe;

  // The DM console only (it sees everything): the least, average and most the move deals right now -- its dice and
  // flat bonus as they stand after every modifier above (a Rollout streak, Stockpile, Power-Up...) plus any ability dice
  // rolled on their own; never a critical hit (the user's ask, 2026-10-19).
  const _damageRange = viewerSeesEverything() && !_isDirectHeal
    ? damageRangeOf(_zoneDamageDice || _effDice, (computedData.damageBonus || 0) + (_effFlat || 0), computedData.abilityDice) : null;

  showMovePopup({
    move,
    computedData,
    damageRange: _damageRange,
    heldItemsHTML,
    size: c.size,
    critMod: c.critMod,
    trainerData,
    chargesLeft,
    spriteUrl: c.image,
    spriteAlt: c.name,
    speciesName: c.speciesName,
    noteText: [c.releasableMoves?.[moveName], _stackNote || _damageNote, ...(_abilityMods?.notes || [])].filter(Boolean).join(' · ') || undefined,
    disableUse: !!viewOnly || (_isStackMove && _stacks === 0) || _bonusSpent || !!_weatherBlock || !!_useBlock,
    disableUseMsg: (viewOnly ? `${c.name}'s move -- view only` : '') || _useBlock || _weatherBlock || (_bonusSpent ? (c.bonusActionBlockedBy ? `Bonus actions are blocked (${c.bonusActionBlockedBy})` : 'Bonus action already used this round') : 'No Stockpile stacks — use Stockpile first'),
    diceLabel: _diceLabel,
    diceOverride: _diceOverride,
    diceBreakdownOverride: _diceBreakdownOverride,
    vpCostOverride: (() => {
      // Escalating streak cost (Fury Cutter/...), then Spirit Growth's "moves drawing on WIS cost
      // half, rounded up" (WIP-bridged `vpHalvedAbilities`, empty on the legacy engine).
      const base = parseInt(move.vpCost, 10) || 0;
      let cost = base + (_extraVpCost > 0 ? _extraVpCost : 0);
      // Overgrow/Blaze/Torrent/Swarm/Ferocity...: the ability's VP-cost multiplier (rounded up).
      if (_abilityMods && _abilityMods.vpMultiplier !== 1) cost = Math.ceil(cost * _abilityMods.vpMultiplier);
      const halved = c.vpHalvedAbilities || [];
      const abilities = String(move.moveStat || '').split('/').map((m) => m.trim().toUpperCase());
      if (halved.some((a) => abilities.includes(a))) cost = Math.ceil(cost / 2);
      // Dig/Fly/...: the reappearing second use is free (the VP was paid on the vanishing first use).
      if ((c.semiHeldMoves || []).includes(moveName)) return 0;
      // A charged move's release / a hold move's follow-up (Swords Dance, Solar Beam, Bind...): paid on the first use.
      if (c.releasableMoves?.[moveName]) return 0;
      // Power-Up Punch: +1 VP per stack on every melee move.
      if ((c.powerUpStacks || 0) > 0 && String(move.range || '').trim() === 'Melee') cost += c.powerUpStacks;
      return cost !== base ? cost : undefined;
    })(),
    deferAnimation: _willDeferToTargetPicker || _willDeferToSavePicker || _willDeferToReactiveSave || _willDeferToMultiHitAoe,
    skipConfirm: _isSharedCombat,
    confirmUse: c.dmOutOfTurn ? () => _okOutOfTurn(c) : null, // the DM out of turn: asked before the move is used
    // Shared battle only (the legacy page and the Pokemon card keep showing both as before): no attack modifier for a
    // move that never rolls one, and Battle Dice move into the attack/damage roll windows.
    noAttackRoll: _isSharedCombat && !!moveFlagsFor(moveName).noAttackRoll,
    battleDiceInRolls: _isSharedCombat,
    onUseMove: (usedMoveName, vpCost) => {
      const target = state.combatants.find(x => x.id === combatantId);
      if (!target) return;

      // What using the move costs: VP (overflowing into HP), the "used X" log line, the round's bonus action, a
      // recharge charge. The legacy page pays at once; the shared battle only once something actually happens -- an
      // attack roll, a save, an applied effect (move-commit.js) -- so closing the popups before that costs nothing.
      const pay = (target) => {
        const spend = { vpCost, hpBefore: target.currentHp, vpBefore: target.currentVp }; // the shared battle's refund (combat-wip.js)
        let newVp = target.currentVp - vpCost;
        let newHp = target.currentHp;
        if (newVp < 0) { newHp = newHp + newVp; newVp = 0; } // no floor -- see handleHpVpDelta
        // self_faint moves (Lunar Dance, Memento, Final Gambit, Self-Destruct,
        // Healing Wish) -- "fainting immediately after the attack", modeled as
        // a plain 0 HP, nothing more (no forced death-save chain, no "can't
        // heal from potions" -- the user's own call: leave that part out,
        // handle it by hand same as every other narrative consequence this
        // app doesn't automate). Overrides the VP-overflow HP drain above,
        // not combined with it.
        if (moveCategoriesFor(usedMoveName).includes('self_faint')) newHp = 0;
        target.currentHp = newHp;
        target.currentVp = newVp;
        spend.hpTaken = spend.hpBefore - newHp; spend.vpTaken = spend.vpBefore - newVp;
        logBattleEvent({ type: 'move-used', actorId: target.id, actorName: target.name, move: usedMoveName, text: `${target.name} used ${usedMoveName} (-${vpCost} VP)`, spend });
        // Spend the session's one bonus action for the round (the server rejects a second one).
        if (_isSharedCombat && _isBonusActionMove(usedMoveName, target)) {
          target.bonusActionUsed = true;
          CombatAPI.useBonusAction(target.id, usedMoveName).catch(err => showCombatAlert(err.message, { title: 'Bonus action' }));
        }

        if (target.rechargeStates && target.rechargeStates[usedMoveName]) {
          target.rechargeStates[usedMoveName].chargesLeft =
            Math.max(0, target.rechargeStates[usedMoveName].chargesLeft - 1);
        }
      };
      if (_isSharedCombat) {
        // Paid later, by which time live updates have redrawn the battle from a fresh copy -- pay that one.
        beginMove(combatantId, usedMoveName, () => {
          let live = _battleState || state;
          let now = live.combatants.find(x => x.id === combatantId);
          if (!now) {
            // Another card is on screen by now -- pay from the saved copy of the whole battle instead.
            live = JSON.parse(sessionStorage.getItem(_combatStateKey) || 'null');
            now = live?.combatants?.find(x => x.id === combatantId);
            if (!now) return;
            pay(now);
            saveCombatState(live);
            return;
          }
          pay(now);
          saveCombatState(live);
          rerenderBattle(live);
        });
      } else {
        pay(target);
      }

      // The old battle page's own Ingrain (its End Turn heal popup). The shared battle heals through the move's own
      // `heal` effect (a repeat status) -- adding this too healed twice every turn.
      if (!_isSharedCombat && usedMoveName && usedMoveName.toLowerCase() === 'ingrain') {
        const ingrainMove = _moveMap?.get(usedMoveName);
        const desc = ingrainMove?.description || '';
        const higherLevels = ingrainMove?.scaling || '';
        const pokemonLevel = target.level || 1;
        const baseDiceMatch = desc.match(/(\d+d\d+)/i);
        let healDice = baseDiceMatch ? baseDiceMatch[1] : '1d10';
        if (higherLevels && pokemonLevel > 1) {
          const tierRegex = /(\d+d\d+)\s+at\s+level\s+(\d+)/gi;
          let match, bestDice = null, bestLevel = 0;
          while ((match = tierRegex.exec(higherLevels)) !== null) {
            const tierLevel = parseInt(match[2]);
            if (pokemonLevel >= tierLevel && tierLevel > bestLevel) { bestLevel = tierLevel; bestDice = match[1]; }
          }
          if (bestDice) healDice = bestDice;
        }
        const moveMod = (ingrainMove?.moveStat || '').trim();
        target.statusEffects = target.statusEffects.filter(se => se.name !== 'Ingrain');
        target.statusEffects.push({ name: 'Ingrain', duration: 3, healDice, moveMod });
      }

      // Stockpile: increment stack counter (max 3)
      if (usedMoveName.toLowerCase() === 'stockpile') {
        target.stockpileStacks = Math.min((target.stockpileStacks || 0) + 1, 3);
        const s = target.stockpileStacks;
        showToast(`${target.name}: Stockpile ×${s}${s === 3 ? ' (max)' : ''}`, 'info');
      }

      // Spit Up: show stacks multiplier popup then reset
      if (usedMoveName.toLowerCase() === 'spit up') {
        const stacks = target.stockpileStacks || 0;
        target.stockpileStacks = 0;
        showSpitUpPopup(target, stacks);
      }

      saveCombatState(state);
      rerenderBattle(state);

      // The shared battle's damage step rolls what the popup showed: the adjusted dice and the notes' flat bonus too.
      const handedData = _isSharedCombat && computedData.damageDice
        ? { ...computedData, damageDice: _effDice, damageBonus: computedData.damageBonus + _effFlat }
        : computedData;

      // Optional hook (combat-wip.js's shared battle view only -- the
      // legacy page never passes this, so its behavior is unchanged) for
      // "now pick a target and roll damage against them" -- offered only
      // for moves that actually deal damage to someone else, not self-heals
      // or pure status/utility moves, matching the same signal
      // move-popup.js's own drain/direct-heal post-use check already uses.
      if (_willDeferToReactiveSave) {
        onReactiveSave({ combatantId, moveName: usedMoveName, move, computedData: handedData, speciesName: target.speciesName });
      } else if (_willDeferToMultiHitAoe) {
        onMultiHitAoe({ combatantId, moveName: usedMoveName, move, computedData: handedData, speciesName: target.speciesName });
      } else if (_willDeferToSavePicker) {
        onSaveTriggered({ combatantId, moveName: usedMoveName, move, computedData: handedData, speciesName: target.speciesName });
      } else if (onDamageResolved && computedData.damageDice && !_isDrainHeal && !_isDirectHeal) {
        onDamageResolved({ combatantId, moveName: usedMoveName, move, computedData: handedData, speciesName: target.speciesName });
      } else if (onEffectsOnly && moveEffectsFor(usedMoveName).length) {
        // Nothing above took it (no damage, not save/AoE-tagged) but the move has
        // structured effects -- Slack Off, Rest, Yawn, Gravity... (combat-wip.js only).
        onEffectsOnly({ combatantId, moveName: usedMoveName, move, computedData: handedData, speciesName: target.speciesName });
      } else if (_isSharedCombat) {
        // Nothing else follows (Splash, a pure flavour move) -- the battle animation is the whole rest of the move.
        commitMove();
        playBattleAnimationFloating(target.speciesName);
      }
    },
    onDrainHeal: _isSharedCombat ? undefined : () => { // (the shared battle heals through the move's effect, above)
      const target = state.combatants.find(x => x.id === combatantId);
      if (target) showDrainHealPopup(target, moveName, state);
    },
    onDirectHeal: () => {
      const target = state.combatants.find(x => x.id === combatantId);
      if (!target) return;
      const healMove = _moveMap?.get(moveName);
      const healDice = getHealDiceForLevel(healMove || [], target.level || 1);
      const moveMod = (healMove?.moveStat || '').trim();
      const isSwallow = moveName.toLowerCase() === 'swallow';
      const stacks = isSwallow ? (target.stockpileStacks || 0) : 1;
      if (isSwallow) {
        target.stockpileStacks = 0;
        saveCombatState(state);
        rerenderBattle(state);
      }
      showDirectHealPopup(target, moveName, healDice, moveMod, stacks, state);
    },
  });

  // A DM's creature whose stats (or type) the players can't see: its modifiers would give them away, so they read ???
  // -- and its dice too while its level is hidden (they scale with level). The move's own text still shows.
  if (viewOnly && (c.hideNumbers || c.hideLevel)) {
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    if (c.hideNumbers) {
      set('cAttackBonus', '???'); set('cAttackBreakdown', '');
      set('cMoveDC', '???'); set('cMoveCritMod', '???');
      const dmg = document.getElementById('cDamageBonus');
      if (dmg && dmg.textContent !== '—') dmg.textContent = c.hideLevel ? '???' : `${_effDice || computedData.damageDice || '?'} + ???`;
      set('cDamageBreakdown', '');
    } else if (c.hideLevel) {
      const dmg = document.getElementById('cDamageBonus');
      if (dmg && dmg.textContent !== '—') { dmg.textContent = '???'; set('cDamageBreakdown', ''); }
    }
  }
}

// ============================================================================
// INVENTORY POPUP
// ============================================================================

let _combatSelectedItem = null;

/** Is this a damaging move (Assault Vest allows nothing else)? It has damage dice, or deals its damage another way. */
const _DAMAGE_WITHOUT_DICE = new Set(['Attack', 'Struggle', 'Sonic Boom', "Nature's Madness", 'Super Fang', 'Final Gambit', 'Bide', 'Revenge',
  'Counter', 'Mirror Coat', 'Metal Burst', 'Static Shield', 'Omen Sense', 'Venom Dart', 'Me First']);
function _dealsDamage(move, c) {
  return _DAMAGE_WITHOUT_DICE.has(move.name) || !!parseDamageDice(move.description || '', move.scaling || '', c.level, move.baseDamageDice || null);
}

function parseHealingEffect(effectText) {
  if (!effectText) return null;
  const match = effectText.match(/[Rr]estores?\s+(\d+d\d+)\s*(?:\+\s*(\d+))?\s*(HP|VP)/);
  if (!match) return null;
  return { dice: match[1], flatBonus: match[2] ? parseInt(match[2]) : 0, stat: match[3] };
}

function parseStatusCure(effectText) {
  if (!effectText) return null;
  const lower = effectText.toLowerCase();
  if (lower.includes('all status') || lower.includes('any status') || lower.includes('all conditions')) return ['all'];
  const statuses = ['Poison', 'Burn', 'Confusion', 'Paralysis', 'Sleep', 'Freeze'];
  const cured = statuses.filter(s => lower.includes(s.toLowerCase()));
  return cured.length > 0 ? cured : null;
}

function decrementCombatInventoryItem(itemName) {
  const td = loadTrainer();
  const custom = !td.inventory.some(i => i.name === itemName) && td.customItems.some(i => i.name === itemName);
  addItem(td, itemName, -1, { custom });
  storeTrainer(td);
  TrainerAPI.update(td).catch(e => console.error('Inventory sync:', e));
}

function useCombatHealingItem(itemName, targetId, healAmount, stat) {
  const state = _battleState || getCombatState();
  if (!state) return;
  const target = state.combatants.find(c => c.id === targetId);
  if (!target) return;

  if (stat === 'HP') target.currentHp = Math.min(target.currentHp + healAmount, target.maxHp);
  else               target.currentVp = Math.min(target.currentVp + healAmount, target.maxVp);

  saveCombatState(state);
  rerenderBattle(state);
  decrementCombatInventoryItem(itemName);

  if (target.type === 'trainer') {
    const td = loadTrainer();
    td.current.hp = target.currentHp; td.current.vp = target.currentVp;
    storeTrainer(td);
    TrainerAPI.update(td).catch(e => console.error('Trainer sync:', e));
  } else {
    const pd = JSON.parse(sessionStorage.getItem(target.entityKey) || 'null');
    if (!pd) return;
    pd.current = { ...(pd.current || {}), hp: target.currentHp, vp: target.currentVp };
    sessionStorage.setItem(target.entityKey, JSON.stringify(pd));
    const trainerName = _battleState?.combatants.find(c => c.type === 'trainer')?.name || '';
    const apiStat = stat === 'HP' ? 'HP' : 'VP';
    const apiVal  = stat === 'HP' ? target.currentHp : target.currentVp;
    PokemonAPI.updateLiveStats(trainerName, pd.name, apiStat, apiVal).catch(e => console.error('Pokemon sync:', e));
  }
}

function useCombatStatusCureItem(itemName, targetId, statusesToCure) {
  const state = _battleState || getCombatState();
  if (!state) return;
  const target = state.combatants.find(c => c.id === targetId);
  if (!target) return;

  if (statusesToCure[0] === 'all') target.statusEffects = [];
  else target.statusEffects = target.statusEffects.filter(s => !statusesToCure.includes(s.name));

  saveCombatState(state);
  rerenderBattle(state);
  decrementCombatInventoryItem(itemName);

  if (target.type === 'pokemon') {
    const pd = JSON.parse(sessionStorage.getItem(target.entityKey) || 'null');
    if (!pd) return;
    const trainerName = _battleState?.combatants.find(c => c.type === 'trainer')?.name || '';
    pd.statusConditions = target.statusEffects.map(s => s.name);
    sessionStorage.setItem(target.entityKey, JSON.stringify(pd));
    PokemonAPI.updateLiveStats(trainerName, pd.name, 'StatusConditions', JSON.stringify(pd.statusConditions)).catch(e => console.error('Status sync:', e));
  }
}

function populateCombatItemActionArea(item) {
  const area = document.getElementById('combatItemActionArea');
  if (!area) return;

  if (_onUseBagItem && itemData(item.name)?.use) {
    area.innerHTML = '<button class="use-buff-button" id="combatApplyItemBtn">Use (your action)</button>';
    area.querySelector('#combatApplyItemBtn').addEventListener('click', async () => {
      // Out of the way while it's asked who it's for and what was rolled; back again if it wasn't used after all.
      const bag = document.getElementById('combatInventoryPopup');
      bag.style.display = 'none';
      if (!(await _onUseBagItem(item.name)) && bag.isConnected) bag.style.display = 'flex';
    });
    return;
  }

  const healing    = parseHealingEffect(item.effect);
  const statusCure = !healing ? parseStatusCure(item.effect) : null;

  const state      = getCombatState();
  const combatants = state ? state.combatants : [];
  const targetOptions = combatants
    .map(c => `<option value="${c.id}">${c.name} — ${healing?.stat === 'VP' ? `VP: ${c.currentVp}/${c.maxVp}` : `HP: ${c.currentHp}/${c.maxHp}`}</option>`)
    .join('');

  if (healing) {
    const bonusLabel = healing.flatBonus > 0 ? ` + ${healing.flatBonus}` : '';
    area.innerHTML = `
      <div class="combat-item-roll-row">
        <span class="combat-item-roll-label">Roll <strong>${healing.dice}</strong>${bonusLabel}:</span>
        <input type="number" id="combatHealRoll" class="combat-item-roll-input" min="1" placeholder="Result">
      </div>
      <select id="combatItemTarget" class="combat-item-target-select">
        <option value="">Select target...</option>${targetOptions}
      </select>
      <div id="combatHealPreview" class="combat-item-heal-preview"></div>
      <button class="use-buff-button" id="combatApplyItemBtn">Use</button>`;

    const updatePreview = () => {
      const roll = parseInt(document.getElementById('combatHealRoll')?.value) || 0;
      const total = roll + healing.flatBonus;
      const targetId = document.getElementById('combatItemTarget')?.value;
      const target = combatants.find(c => c.id === targetId);
      const preview = document.getElementById('combatHealPreview');
      if (preview && target && total > 0) {
        const cur = healing.stat === 'HP' ? target.currentHp : target.currentVp;
        const max = healing.stat === 'HP' ? target.maxHp : target.maxVp;
        const after = Math.min(cur + total, max);
        preview.textContent = `${healing.stat}: ${cur} → ${after} (+${after - cur})`;
      } else if (preview) {
        preview.textContent = '';
      }
    };
    area.querySelector('#combatHealRoll').addEventListener('input', updatePreview);
    area.querySelector('#combatItemTarget').addEventListener('change', updatePreview);

    area.querySelector('#combatApplyItemBtn').addEventListener('click', () => {
      const roll = parseInt(document.getElementById('combatHealRoll')?.value) || 0;
      if (roll <= 0) { showToast('Enter your dice roll result first.', 'warning'); return; }
      const targetId = document.getElementById('combatItemTarget')?.value;
      if (!targetId) { showToast('Select a target first.', 'warning'); return; }
      useCombatHealingItem(item.name, targetId, roll + healing.flatBonus, healing.stat);
      document.getElementById('combatInventoryPopup').style.display = 'none';
    });

  } else if (statusCure) {
    const cureLabel = statusCure[0] === 'all' ? 'all status conditions' : statusCure.join(', ');
    area.innerHTML = `
      <div style="color:#FFDE00;font-size:0.82rem;margin-bottom:0.4rem;">Cures: <strong>${cureLabel}</strong></div>
      <select id="combatItemTarget" class="combat-item-target-select">
        <option value="">Select target...</option>${targetOptions}
      </select>
      <button class="use-buff-button" id="combatApplyItemBtn">Use</button>`;

    area.querySelector('#combatApplyItemBtn').addEventListener('click', () => {
      const targetId = document.getElementById('combatItemTarget')?.value;
      if (!targetId) { showToast('Select a target first.', 'warning'); return; }
      useCombatStatusCureItem(item.name, targetId, statusCure);
      document.getElementById('combatInventoryPopup').style.display = 'none';
    });

  } else {
    area.innerHTML = `<button class="use-buff-button" id="combatApplyItemBtn">Use</button>`;
    area.querySelector('#combatApplyItemBtn').addEventListener('click', () => {
      decrementCombatInventoryItem(item.name);
      document.getElementById('combatInventoryPopup').style.display = 'none';
    });
  }
}

function showTypeCalcPopup(combatantId, state) {
  const c = state.combatants.find(x => x.id === combatantId);
  if (!c || c.type !== 'pokemon') return;

  const TYPE_NAMES = ["Normal","Fighting","Flying","Poison","Ground","Rock","Bug","Ghost","Steel","Fire","Water","Grass","Electric","Psychic","Ice","Dragon","Dark","Fairy"];
  const ALL_TYPES = [...TYPE_NAMES, "Cosmic"];

  const multMap = {};
  TYPE_NAMES.forEach((name) => { const v = Number((c.typeChart || {})[name]); multMap[name] = isNaN(v) ? 1 : v; });
  multMap["Cosmic"] = 1;

  // Energy Intensive: shift Psychic up one damage tier
  const energyIntensive = hasAbility(c, 'Energy Intensive');
  if (energyIntensive) {
    const psyMult = multMap['Psychic'] ?? 1;
    if (psyMult === 0)    multMap['Psychic'] = 0.5; // immune → resistant
    else if (psyMult < 1) multMap['Psychic'] = 1;   // resistant → neutral
    else if (psyMult === 1) multMap['Psychic'] = 2; // neutral → weak
    // already weak (≥2): no change
  }

  const weaknesses  = ALL_TYPES.filter(t => (multMap[t] ?? 1) > 1);
  const resistances = ALL_TYPES.filter(t => { const v = multMap[t] ?? 1; return v > 0 && v < 1; });
  const immunities  = ALL_TYPES.filter(t => (multMap[t] ?? 1) === 0);

  document.getElementById('typeCalcTitle').textContent = c.name;

  // Pokemon types row
  const typesEl = document.getElementById('typeCalcPokemonTypes');
  typesEl.innerHTML = c.types.map(t => {
    const bg = getMoveTypeColor(t);
    const col = getTextColorForBackground(bg);
    return `<span class="type-calc-badge" style="background:${bg};color:${col}">${t}</span>`;
  }).join('');

  // Build clickable type buttons
  function buildBtns(types) {
    return types.map(t => {
      const bg = getMoveTypeColor(t);
      const col = getTextColorForBackground(bg);
      return `<button class="combat-type-button" data-type="${t}" style="background:${bg};color:${col}">${t}</button>`;
    }).join('');
  }

  const sections = [
    { sectionId: 'typeCalcWeakSection',   containerId: 'typeCalcWeak',   types: weaknesses },
    { sectionId: 'typeCalcResistSection', containerId: 'typeCalcResist', types: resistances },
    { sectionId: 'typeCalcImmuneSection', containerId: 'typeCalcImmune', types: immunities },
  ];
  sections.forEach(({ sectionId, containerId, types }) => {
    const sec = document.getElementById(sectionId);
    sec.style.display = types.length ? '' : 'none';
    document.getElementById(containerId).innerHTML = buildBtns(types);
  });

  // Ability-effect section: always show Psychic for Energy Intensive
  const abilitySection = document.getElementById('typeCalcAbilitySection');
  const abilityContainer = document.getElementById('typeCalcAbility');
  const abilityLabel = document.getElementById('typeCalcAbilityLabel');
  // Show ability section only when Psychic landed at neutral (1×) — not visible in any standard section
  const psychicInStandardSection = [...weaknesses, ...resistances, ...immunities].includes('Psychic');
  if (energyIntensive && !psychicInStandardSection) {
    abilityLabel.textContent = 'Energy Intensive (neutral, drains VP)';
    abilityContainer.innerHTML = buildBtns(['Psychic']);
    abilitySection.style.display = '';
  } else {
    abilitySection.style.display = 'none';
  }

  // Result display + type button click handlers
  const resultEl = document.getElementById('typeCalcResult');
  resultEl.className = 'type-calc-result';
  resultEl.textContent = '';

  const popup = document.getElementById('combatTypeCalcPopup');
  popup.querySelectorAll('.combat-type-button').forEach(btn => {
    btn.addEventListener('click', () => {
      const wasSelected = btn.classList.contains('selected');
      popup.querySelectorAll('.combat-type-button').forEach(b => b.classList.remove('selected'));
      if (wasSelected) {
        // Deselect — clear result
        resultEl.className = 'type-calc-result';
        resultEl.textContent = '';
      } else {
        btn.classList.add('selected');
        const v = multMap[btn.dataset.type] ?? 1;
        if (v === 0) { resultEl.textContent = '0× — Immune!'; resultEl.className = 'type-calc-result type-calc-immune show'; }
        else if (v < 1) { resultEl.textContent = `${v}× — Not very effective`; resultEl.className = 'type-calc-result type-calc-resist show'; }
        else if (v > 1) { resultEl.textContent = `${v}× — Super effective!`; resultEl.className = 'type-calc-result type-calc-weak show'; }
        else { resultEl.textContent = '1× — Normal damage'; resultEl.className = 'type-calc-result type-calc-neutral show'; }
      }
    });
  });

  // HP / VP display and adjustment
  const hpValEl = document.getElementById('typeCalcHpVal');
  const vpValEl = document.getElementById('typeCalcVpVal');
  const hpInput = document.getElementById('typeCalcHpInput');
  const vpInput = document.getElementById('typeCalcVpInput');

  const refreshHpVp = () => {
    hpValEl.textContent = `${c.currentHp} / ${c.maxHp}`;
    vpValEl.textContent = `${c.currentVp} / ${c.maxVp}`;
  };
  refreshHpVp();
  hpInput.value = '';
  vpInput.value = '';

  const trainerName = _battleState?.combatants.find(x => x.type === 'trainer')?.name || '';
  const syncPokemon = () => {
    const pd = JSON.parse(sessionStorage.getItem(c.entityKey) || 'null');
    if (!pd) return;
    pd.current = { ...(pd.current || {}), hp: c.currentHp, vp: c.currentVp };
    sessionStorage.setItem(c.entityKey, JSON.stringify(pd));
    PokemonAPI.updateLiveStats(trainerName, pd.name, 'HP', c.currentHp).catch(() => {});
    PokemonAPI.updateLiveStats(trainerName, pd.name, 'VP', c.currentVp).catch(() => {});
  };

  document.getElementById('typeCalcAddBtn').onclick = () => {
    const hpAmt = parseInt(hpInput.value) || 0;
    const vpAmt = parseInt(vpInput.value) || 0;
    if (hpAmt > 0) c.currentHp = Math.min(c.currentHp + hpAmt, c.maxHp);
    if (vpAmt > 0) c.currentVp = Math.min(c.currentVp + vpAmt, c.maxVp);
    saveCombatState(state);
    rerenderBattle(state);
    syncPokemon();
    refreshHpVp();
    hpInput.value = ''; vpInput.value = '';
  };

  document.getElementById('typeCalcRemoveBtn').onclick = () => {
    const hpAmt = parseInt(hpInput.value) || 0;
    const vpAmt = parseInt(vpInput.value) || 0;
    const selectedBtn = popup.querySelector('.combat-type-button.selected');
    const selectedType = selectedBtn?.dataset.type;
    const mult = selectedType ? (multMap[selectedType] ?? 1) : 1;
    const actualHp = Math.round(hpAmt * mult);
    if (actualHp > 0) c.currentHp = c.currentHp - actualHp; // no floor -- see handleHpVpDelta
    if (vpAmt > 0) c.currentVp = Math.max(0, c.currentVp - vpAmt);
    // Energy Intensive: Psychic damage also drains VP equal to HP taken
    if (actualHp > 0 && hasAbility(c, 'Energy Intensive')) {
      if (selectedType === 'Psychic') {
        c.currentVp = Math.max(0, c.currentVp - actualHp);
        showToast(`${c.name}: Energy Intensive — Psychic hit drains an extra ${actualHp} VP!`, 'warning');
      }
    }
    // Deselect the type button after applying damage
    if (selectedBtn) {
      selectedBtn.classList.remove('selected');
      resultEl.className = 'type-calc-result';
      resultEl.textContent = '';
    }
    saveCombatState(state);
    rerenderBattle(state);
    syncPokemon();
    refreshHpVp();
    hpInput.value = ''; vpInput.value = '';
  };

  popup.style.display = 'flex';
}

// ---------------------------------------------------------------------------
// Adding an item in battle (the user's ask, 2026-10-15): the same two ways as the trainer page's Add -- an item from the
// game's list, or a custom one -- into the trainer's inventory / customItems (js/utils/trainer-data.js's addItem).
// ---------------------------------------------------------------------------

function _escInv(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function _showCombatAddItem() {
  const area = document.getElementById('combatItemActionArea');
  const nameEl = document.getElementById('combatSelectedItemName');
  const descEl = document.getElementById('combatDescriptionText');
  const effEl = document.getElementById('combatEffectText');
  if (!area) return;
  if (nameEl) showItemHead(nameEl, null, 'Add an item');
  if (descEl) descEl.textContent = 'Pick one from the item list, or make your own.';
  if (effEl) effEl.textContent = '';
  area.innerHTML = `
    <div class="combat-inv-add">
      <div class="combat-inv-add-tabs">
        <button type="button" class="active" data-add-tab="list">From the list</button>
        <button type="button" data-add-tab="custom">Custom item</button>
      </div>
      <div data-add-pane="list">
        <input type="text" class="combat-inv-add-input" id="combatAddItemName" placeholder="Type to search..." autocomplete="off">
        <div class="combat-inv-add-suggest" id="combatAddItemSuggest"></div>
      </div>
      <div data-add-pane="custom" hidden>
        <input type="text" class="combat-inv-add-input" id="combatAddCustomName" placeholder="Name" autocomplete="off">
        <textarea class="combat-inv-add-input" id="combatAddCustomDesc" rows="2" placeholder="What it is / does"></textarea>
      </div>
      <div class="combat-inv-add-row">
        <label>Quantity <input type="number" class="combat-inv-add-input combat-inv-add-qty" id="combatAddItemQty" min="1" value="1"></label>
        <button type="button" class="combat-use-move-btn combat-inv-add-confirm" id="combatAddItemConfirm">Add</button>
      </div>
    </div>`;
  const items = JSON.parse(sessionStorage.getItem('items') || '[]');
  const nameOf = it => it?.name || '';
  const typeOf = it => it?.category || '';
  let tab = 'list';
  area.querySelectorAll('[data-add-tab]').forEach(b => b.addEventListener('click', () => {
    tab = b.dataset.addTab;
    area.querySelectorAll('[data-add-tab]').forEach(x => x.classList.toggle('active', x === b));
    area.querySelectorAll('[data-add-pane]').forEach(p => { p.hidden = p.dataset.addPane !== tab; });
  }));
  const input = document.getElementById('combatAddItemName');
  const suggest = document.getElementById('combatAddItemSuggest');
  const render = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { suggest.innerHTML = ''; return; }
    const hits = items.filter(it => nameOf(it).toLowerCase().includes(q))
      .sort((a, b) => nameOf(a).toLowerCase().startsWith(q) === nameOf(b).toLowerCase().startsWith(q) ? 0 : nameOf(a).toLowerCase().startsWith(q) ? -1 : 1)
      .slice(0, 20);
    if (hits.length === 1 && nameOf(hits[0]).toLowerCase() === q) { suggest.innerHTML = ''; return; }
    suggest.innerHTML = hits.map(it => `<button type="button" data-pick="${_escInv(nameOf(it))}"><span>${_escInv(nameOf(it))}</span><small>${_escInv(typeOf(it))}</small></button>`).join('')
      || '<div class="combat-inv-add-none">Not in the item list -- add it as a custom item instead.</div>';
  };
  input.addEventListener('input', render);
  suggest.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    input.value = b.dataset.pick;
    suggest.innerHTML = '';
  });
  document.getElementById('combatAddItemConfirm').addEventListener('click', () => {
    const qty = Math.max(1, parseInt(document.getElementById('combatAddItemQty').value, 10) || 1);
    const td = loadTrainer();
    let added;
    if (tab === 'custom') {
      const name = document.getElementById('combatAddCustomName').value.trim();
      const description = document.getElementById('combatAddCustomDesc').value.trim();
      if (!name) { showCombatAlert('Give the item a name.', { title: 'Add item' }); return; }
      addItem(td, name, qty, { custom: true, description });
      added = name;
    } else {
      const typed = input.value.trim();
      const known = items.find(it => nameOf(it).toLowerCase() === typed.toLowerCase());
      if (!known) { showCombatAlert(typed ? `"${typed}" isn't in the item list -- pick one from the suggestions, or add it as a custom item.` : 'Pick an item first.', { title: 'Add item' }); return; }
      addItem(td, nameOf(known), qty);
      added = nameOf(known);
    }
    storeTrainer(td);
    TrainerAPI.update(td).catch(e => console.error('Inventory sync:', e));
    showToast(`Added ${qty} × ${added}`);
    showCombatInventoryPopup();
  });
  setTimeout(() => input.focus(), 50);
}

function showCombatInventoryPopup() {
  const trainerData = loadTrainer();
  const itemsStr = sessionStorage.getItem('items');
  const categoriesEl = document.getElementById('combatInventoryCategories');
  if (!categoriesEl) return;

  // Reset detail panel
  _combatSelectedItem = null;
  const nameEl    = document.getElementById('combatSelectedItemName');
  const descEl    = document.getElementById('combatDescriptionText');
  const effEl     = document.getElementById('combatEffectText');
  const actionArea = document.getElementById('combatItemActionArea');
  if (nameEl)    showItemHead(nameEl, null);
  if (descEl)    descEl.textContent = 'Choose an item from your inventory to view its details.';
  if (effEl)     effEl.textContent  = 'Item effects will appear here.';
  if (actionArea) actionArea.innerHTML = '';

  if ((!trainerData.inventory.length || !itemsStr) && !trainerData.customItems.length) {
    categoriesEl.innerHTML = '<li style="padding:1rem;color:#999;text-align:center;">No items in inventory</li>';
    document.getElementById('combatInventoryPopup').style.display = 'flex';
    return;
  }

  const itemsData = itemsStr ? JSON.parse(itemsStr) : [];
  const groupedItems = {};
  trainerData.inventory.forEach(({ name, quantity: qty }) => {
    const dbItem = itemsData.find(i => i.name === name);
    if (dbItem) {
      const type = dbItem.category || 'Misc';
      if (!groupedItems[type]) groupedItems[type] = [];
      groupedItems[type].push({ name, qty, description: dbItem.description || '', effect: dbItem.effect || '' });
    }
  });
  if (trainerData.customItems.length > 0) {
    groupedItems['Custom Items'] = trainerData.customItems.map(ci => ({
      name: ci.name, qty: ci.quantity, description: ci.description || '', effect: '', custom: true
    }));
  }

  let html = '';
  Object.keys(groupedItems).sort().forEach(type => {
    html += `<li>
      <div class="category-header" data-category="${type}">
        <span>${type}</span><span class="arrow">▶</span>
      </div>
      <div class="item-list">
        ${groupedItems[type].map(item =>
          `<div class="inventory-list-item" data-item-name="${item.name}">${item.name} (x${item.qty})</div>`
        ).join('')}
      </div>
    </li>`;
  });
  categoriesEl.innerHTML = html;

  const allItems = Object.values(groupedItems).flat();

  // Search
  const searchInput = document.getElementById('combatInventorySearch');
  const searchResults = document.getElementById('combatInventorySearchResults');
  if (searchInput && searchResults) {
    const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const applySearch = (query) => {
      const q = normalize(query.trim());
      if (!q) {
        searchResults.classList.remove('active');
        searchResults.innerHTML = '';
        categoriesEl.style.display = '';
        return;
      }
      categoriesEl.style.display = 'none';
      const matches = allItems.filter(item => normalize(item.name).includes(q));
      if (!matches.length) {
        searchResults.innerHTML = '<li class="inventory-search-no-results">No items found</li>';
      } else {
        searchResults.innerHTML = matches.map(item =>
          `<li class="inventory-list-item" data-item-name="${item.name}">${item.name} (x${item.qty})</li>`
        ).join('');
        searchResults.querySelectorAll('.inventory-list-item').forEach(el => {
          el.addEventListener('click', () => {
            searchResults.querySelectorAll('.inventory-list-item').forEach(x => x.classList.remove('selected'));
            el.classList.add('selected');
            _combatSelectedItem = allItems.find(i => i.name === el.dataset.itemName) || null;
            if (_combatSelectedItem && nameEl && descEl && effEl) {
              showItemHead(nameEl, _combatSelectedItem);
              descEl.textContent = _combatSelectedItem.description || 'No description available.';
              effEl.textContent = _combatSelectedItem.effect || 'No effect description.';
              populateCombatItemActionArea(_combatSelectedItem);
            }
          });
        });
      }
      searchResults.classList.add('active');
    };
    const freshSearch = searchInput.cloneNode(true);
    searchInput.parentNode.replaceChild(freshSearch, searchInput);
    freshSearch.value = '';
    freshSearch.addEventListener('input', e => applySearch(e.target.value));
    applySearch('');
  }

  categoriesEl.querySelectorAll('.category-header').forEach(header => {
    header.addEventListener('click', () => {
      const list = header.nextElementSibling;
      const expanded = list.classList.contains('expanded');
      categoriesEl.querySelectorAll('.item-list').forEach(l => l.classList.remove('expanded'));
      categoriesEl.querySelectorAll('.category-header').forEach(h => h.classList.remove('active'));
      if (!expanded) { list.classList.add('expanded'); header.classList.add('active'); }
    });
  });

  categoriesEl.querySelectorAll('.inventory-list-item').forEach(el => {
    el.addEventListener('click', () => {
      categoriesEl.querySelectorAll('.inventory-list-item').forEach(x => x.classList.remove('selected'));
      el.classList.add('selected');
      _combatSelectedItem = allItems.find(i => i.name === el.dataset.itemName) || null;
      if (_combatSelectedItem && nameEl && descEl && effEl) {
        showItemHead(nameEl, _combatSelectedItem);
        descEl.textContent = _combatSelectedItem.description || 'No description available.';
        effEl.textContent  = _combatSelectedItem.effect || 'No effect description.';
        populateCombatItemActionArea(_combatSelectedItem);
      }
    });
  });

  document.getElementById('combatInventoryPopup').style.display = 'flex';
}

// ============================================================================
// TRAINER BUFFS POPUP
// ============================================================================

function getCombatMaxCharges(buffName, trainerLevel) {
  switch (buffName) {
    case 'Second Wind':      return trainerLevel >= 7 ? 5 : trainerLevel >= 3 ? 2 : 0;
    case 'Rapid Orders':     return trainerLevel >= 6 ? 1 : 0;
    case 'Unbreakable Bond': return trainerLevel >= 13 ? 1 : 0;
    case 'Elemental Synergy':return trainerLevel >= 18 ? 1 : 0;
    case 'Master Trainer':   return trainerLevel >= 20 ? 2 : 0;
    default: return 0;
  }
}

function showCombatBuffsPopup() {
  const trainerData = loadTrainer();
  const trainerLevel = parseInt(trainerData.level) || 1;
  const skillsDataRaw = sessionStorage.getItem('skills');
  const nationalitiesDataRaw = sessionStorage.getItem('nationalities');

  const container = document.getElementById('combatBuffsContent');
  if (!container) return;

  let content = '';

  if (nationalitiesDataRaw) {
    const nationalitiesData = JSON.parse(nationalitiesDataRaw);
    const nationality = nationalitiesData.find(n => n.nationality === trainerData.region);
    if (nationality) {
      content += `<div class="skill-item-container">
        <h3 class="skill-name-header">${nationality.regionBuff}</h3>
        <div class="skill-effect-box">${nationality.effect}</div>
      </div>`;
    }
  }

  const trainerBuffDefs = [
    { name: 'Second Wind',      key: 'secondWind' },
    { name: 'Rapid Orders',     key: 'rapidOrders' },
    { name: 'Unbreakable Bond', key: 'unbreakableBond' },
    { name: 'Elemental Synergy',key: 'elementalSynergy' },
    { name: 'Master Trainer',   key: 'masterTrainer' }
  ];

  if (skillsDataRaw) {
    const skillsData = JSON.parse(skillsDataRaw);
    const skillsByName = new Map();
    skillsData.forEach(skill => {
      const isUnlocked = trainerLevel >= skill.level;
      const effect = isUnlocked ? skill.fullEffect : `Unlocks at level ${skill.level}`;
      const existing = skillsByName.get(skill.name);
      if (!existing || (isUnlocked && skill.level > existing.level)) {
        skillsByName.set(skill.name, { level: skill.level, effect, isUnlocked });
      }
    });

    skillsByName.forEach((skillData, skillName) => {
      const buffDef = trainerBuffDefs.find(b => b.name === skillName);
      if (buffDef && skillData.isUnlocked) {
        const currentCharges = parseInt(trainerData.charges[buffDef.key]) || 0;
        const maxCharges = getCombatMaxCharges(buffDef.name, trainerLevel);
        const dots = maxCharges > 0
          ? Array.from({ length: maxCharges }, (_, i) =>
              `<span class="charge-dot ${i < currentCharges ? 'filled' : 'empty'}"></span>`
            ).join('')
          : '';
        const disabled = currentCharges <= 0 ? 'disabled' : '';
        content += `<div class="skill-item-container">
          <div class="skill-header-row">
            <h3 class="skill-name-header">${skillName}</h3>
            ${dots ? `<div class="charge-dots">${dots}</div>` : ''}
          </div>
          <div class="skill-effect-box">${skillData.effect}</div>
          ${maxCharges > 0 ? `<button class="use-buff-button" data-buff-key="${buffDef.key}" ${disabled}>Use</button>` : ''}
        </div>`;
      } else {
        content += `<div class="skill-item-container">
          <h3 class="skill-name-header">${skillName}</h3>
          <div class="skill-effect-box">${skillData.effect}</div>
        </div>`;
      }
    });
  }

  container.innerHTML = content || '<p style="color:#aaa;padding:1rem;">No skills data available.</p>';

  container.querySelectorAll('.use-buff-button').forEach(btn => {
    btn.addEventListener('click', async () => {
      const buffKey = btn.dataset.buffKey;
      const td = loadTrainer();
      const current = parseInt(td.charges[buffKey]) || 0;
      if (current <= 0) return;
      // Shared battle: a buff with real logic (Second Wind, Rapid Orders) runs it first; the charge is only spent when
      // it went through (the hook resolves true). Anything it doesn't handle (null) just spends the charge, as before.
      const buffName = trainerBuffDefs.find(b => b.key === buffKey)?.name;
      let closedByBuff = false;
      if (_onUseTrainerBuff && buffName) {
        const handled = await _onUseTrainerBuff(buffName, () => {
          closedByBuff = true;
          document.getElementById('combatBuffsPopup').style.display = 'none';
        });
        if (handled === false) return;
      }
      td.charges[buffKey] = current - 1;
      storeTrainer(td);
      TrainerAPI.update(td).catch(e => console.error('Buff sync:', e));
      if (!closedByBuff) showCombatBuffsPopup(); // refresh the charge dots (not when the buff moved on, e.g. Rapid Orders)
    });
  });

  document.getElementById('combatBuffsPopup').style.display = 'flex';
}

// ============================================================================
// END COMBAT
// ============================================================================

async function endCombat(state) {
  const trainerData = loadTrainer();
  const trainerName = trainerData.name || '';

  // Persist trainer
  const trainer = state.combatants.find(c => c.type === 'trainer');
  if (trainer) {
    trainerData.current.hp = trainer.currentHp;
    trainerData.current.vp = trainer.currentVp;
    storeTrainer(trainerData);
    TrainerAPI.update(trainerData).catch(e => console.error('Trainer sync:', e));
  }

  // Persist all pokemon — active and benched
  const allPokemon = [
    ...state.combatants.filter(c => c.type === 'pokemon'),
    ...(state.bench || [])
  ];

  for (const c of allPokemon) {
    const pokemonData = JSON.parse(sessionStorage.getItem(c.entityKey) || 'null');
    if (!pokemonData) continue;
    pokemonData.current = { ...(pokemonData.current || {}), hp: c.currentHp, vp: c.currentVp };
    pokemonData.moveCharges = persistedMoveCharges(c.rechargeStates || {});
    pokemonData.statusConditions = c.statusEffects.map(s => s.name);

    sessionStorage.setItem(c.entityKey, JSON.stringify(pokemonData));

    // One full update: HP, VP, move charges and status conditions
    PokemonAPI.update(pokemonData).catch(e => console.error('Pokemon sync:', e));
  }

  sessionStorage.removeItem('combatState');
  window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
}
