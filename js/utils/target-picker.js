// Reusable "pick a target, then roll damage against them" popup for the new
// shared combat tool. Visually mirrors move-popup.js's overlay (same
// .combat-popup-overlay/.combat-popup-content look) so it reads as part of
// the same UI rather than a bolted-on dialog -- but this module is used on
// pages that never load move-popup.js (combat-wip.js today), so it injects
// its own copy of those base rules rather than assuming they're already
// present. If a page happens to have both stylesheets injected (once
// this is wired into the legacy combat.js's real move-confirm flow), the
// duplicate rules are identical and harmless.
//
// This module has no dependency on combat.js, so wiring it into the legacy
// move-confirm flow later is just an import + a call to pickTarget() away.
import { CombatAPI } from '../api.js';
import { spriteMediaHtml } from './sprite-media.js';
import { visibleToViewer } from './combat-visibility.js';
import { getBattleAnimationUrl, announceAnimation, deferAnimation } from './battle-animation.js';
import { attackRollContext, rollModeText, diceBonusOptionsFor, targetDamageNoteResult, multiplyDiceString, addDiceString, mergeRollMode, isMeleeMoveRow, guaranteedCritStatusId } from './move-effects.js';
import { targetAbilityDamage, moveAbilityMods, attackRollReminders } from './ability-mods.js';
import { waitForReactionWindow, openPreparationWindow, reactionWaitHtml, reactingNow, playerOf } from './reaction-window.js';
import { whileWaitingOnOthers } from './popup-queue.js';
import { showCombatConfirm, showCombatAlert } from './combat-alert.js';
import { filterTargetable, markOutOfRange } from './targetability.js';
import { battleDieButtonHtml, spendBattleDie } from './battle-dice.js';
import { renderAbilityDiceInputs, abilityDiceSum } from './ability-dice-inputs.js';
import { commitMove } from './move-commit.js';
import { pickTargetOnMap, canPickOnMap, mapPickOptions } from './map-target-picker.js';
import { rerollCheck } from './reroll-check.js';

function _injectStyles() {
  if (document.getElementById('target-picker-styles')) return;
  const style = document.createElement('style');
  style.id = 'target-picker-styles';
  style.textContent = `
    .combat-popup-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.75); z-index: 1000; justify-content: center; align-items: center; backdrop-filter: blur(3px); }
    .combat-popup-content { background: #1e1e34; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; max-width: 560px; width: 92%; max-height: 85vh; overflow-y: auto; position: relative; box-shadow: 0 10px 40px rgba(0,0,0,0.6); color: #e0e0e0; }
    .combat-move-popup-header { padding: 1.1rem 1.2rem; border-radius: 16px 16px 0 0; border-bottom: 2px solid rgba(0,0,0,0.3); display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; position: relative; background: rgba(255,255,255,0.05); }
    .combat-move-popup-header h2 { margin: 0; font-size: 1.4rem; font-weight: 900; text-transform: uppercase; }
    .combat-popup-close { position: absolute; top: 0.8rem; right: 0.8rem; background: rgba(0,0,0,0.3); border: none; border-radius: 50%; width: 32px; height: 32px; font-size: 1.2rem; font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; color: inherit; }
    .combat-move-popup-body { padding: 1rem 1.2rem; }
    .combat-use-move-btn { width: 100%; padding: 0.75rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 8px; font-size: 1rem; font-weight: 700; cursor: pointer; }
    .target-picker-map-btn { width: 100%; margin-bottom: 0.3rem; padding: 0.55rem; border: 1px solid rgba(140,170,255,0.45); border-radius: 8px; background: rgba(140,170,255,0.12); color: #cfd8ff; font-weight: 700; font-size: 0.9rem; cursor: pointer; font-family: inherit; }
    .target-picker-map-btn:hover { background: rgba(140,170,255,0.25); }
    .target-picker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 0.6rem; margin-top: 0.5rem; }
    .target-picker-card {
      background: rgba(255,255,255,0.06); border: 2px solid transparent; border-radius: 10px;
      padding: 0.6rem; text-align: center; cursor: pointer; color: inherit; font: inherit;
    }
    .target-picker-card:hover, .target-picker-card:focus-visible { border-color: #FFD700; background: rgba(255,215,0,0.08); }
    .target-picker-portrait { width: 56px; height: 56px; margin: 0 auto 0.3rem; }
    .target-picker-portrait img, .target-picker-portrait video { width: 100%; height: 100%; object-fit: contain; }
    .target-picker-name { font-size: 0.82rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .target-picker-bar { height: 5px; border-radius: 3px; background: rgba(255,255,255,0.15); overflow: hidden; margin-top: 0.25rem; }
    .target-picker-bar-fill { height: 100%; }
    .target-picker-bar.hp .target-picker-bar-fill { background: #2ecc71; }
    .target-picker-bar.vp .target-picker-bar-fill { background: #3498db; }
    .target-picker-empty { text-align: center; color: #a0a0c0; padding: 1rem; }
    .target-picker-skip { width: 100%; margin-top: 0.9rem; }
    .target-picker-roll-target {
      display: flex; align-items: center; gap: 0.7rem; background: rgba(255,255,255,0.05);
      border-radius: 10px; padding: 0.6rem; margin-bottom: 1rem;
    }
    .target-picker-roll-target .target-picker-portrait { width: 48px; height: 48px; margin: 0; flex-shrink: 0; }
    .target-picker-roll-target-name { font-weight: 700; font-size: 1.05rem; }
    .target-picker-roll-label { display: block; font-size: 0.85rem; color: #a0a0c0; margin-bottom: 0.4rem; }
    .target-picker-roll-label strong { color: #FFD700; }
    .target-picker-roll-input {
      width: 100%; box-sizing: border-box; background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2);
      color: #e0e0e0; border-radius: 6px; padding: 0.65rem 0.7rem; font-size: 1.05rem; margin-bottom: 0.7rem;
    }
    .target-picker-roll-total { text-align: center; font-size: 0.9rem; color: #a0a0c0; margin-bottom: 1rem; min-height: 1.3em; }
    .target-picker-roll-total strong { color: #FFD700; font-size: 1.2rem; }
    .target-picker-roll-actions { display: flex; gap: 0.6rem; }
    .target-picker-roll-actions .combat-use-move-btn { flex: 1; }
    .target-picker-roll-back { background: rgba(255,255,255,0.1) !important; }
    .target-picker-hit-btn { background: linear-gradient(135deg, #4CAF50, #45A049) !important; }
    .target-picker-miss-btn { background: linear-gradient(135deg, #EE1515, #C91010) !important; }
    .target-picker-roll-notes { font-size: 0.82rem; margin-bottom: 0.8rem; line-height: 1.35; }
    .target-picker-roll-notes:empty { display: none; }
    .target-picker-roll-notes .mode { font-weight: 800; }
    .target-picker-roll-notes .mode.advantage { color: #2ecc71; }
    .target-picker-roll-notes .mode.disadvantage { color: #e74c3c; }
    .target-picker-roll-notes .ability-reminder-note { color: #ffd76b; margin-top: 0.25rem; }
    .target-picker-roll-notes .note { color: #a0a0c0; }
    .target-picker-anim-media { width: 100%; max-height: 40vh; display: flex; align-items: center; justify-content: center; margin-bottom: 0.8rem; }
    .target-picker-anim-media:empty { display: none; }
    .target-picker-anim-media img, .target-picker-anim-media video { max-width: 100%; max-height: 40vh; border-radius: 12px; object-fit: contain; }
    .target-picker-reaction-wait-text { text-align: center; font-size: 1rem; color: #e0e0e0; padding: 1.5rem 0 0.5rem; }
    .target-picker-reaction-wait-timer { text-align: center; font-size: 0.85rem; color: #a0a0c0; padding-bottom: 0.6rem; }
    .target-picker-prep-note { margin-bottom: 0.7rem; font-size: 0.82rem; }
    .target-picker-prep-note .prep-may { color: #ffd166; background: rgba(255,209,102,0.08); border-radius: 8px; padding: 0.4rem 0.6rem; }
    .target-picker-prep-note .prep-reacted { color: #ffe07a; background: rgba(255,215,0,0.12); box-shadow: inset 0 0 0 1px rgba(255,215,0,0.45); border-radius: 8px; padding: 0.5rem 0.6rem; margin-bottom: 0.4rem; }
    .target-picker-prep-note .prep-cancel { display: block; width: 100%; margin-top: 0.45rem; padding: 0.45rem; border: none; border-radius: 8px; background: rgba(231,76,60,0.85); color: #fff; font-weight: 700; cursor: pointer; font-family: inherit; }
    #targetPickerReactionWaitDetail { padding-bottom: 1rem; }
    /* someone is reacting: the popup steps aside to the bottom (clear of the card's End Turn at its top), so a reactor
       played on this same screen can act */
    /* ...as a small card in the bottom-right corner, under every other popup (z-index below their 1000): the reactor's
       moves and its move card stay clear and clickable (a 3v3 simulation, 2026-12-15: the attacker's popup sat over
       Sucker Punch's Use Move) */
    #targetPickerPopup.rw-aside { background: transparent; backdrop-filter: none; pointer-events: none; align-items: flex-end; justify-content: flex-end; z-index: 990; }
    #targetPickerPopup.rw-aside .combat-popup-content { pointer-events: auto; margin: 0 0.6rem 0.6rem 0; width: min(340px, calc(100vw - 1.2rem)); max-height: 28vh; overflow-y: auto; font-size: 0.85rem; }
    #targetPickerPopup.rw-aside .target-picker-reaction-wait-text { padding: 0.4rem 0 0.3rem; font-size: 0.88rem; }
    .target-picker-dice-row { display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 0.7rem; }
    .target-picker-dice-row:empty { display: none; margin: 0; }
    .target-picker-dice-btn { background: rgba(255,215,0,0.14) !important; border: 1px solid rgba(255,215,0,0.5) !important; color: #FFD700 !important; font-size: 0.85rem !important; padding: 0.5rem !important; }
    .target-picker-dice-input-row { display: flex; gap: 0.4rem; }
    .target-picker-dice-input-row input { flex: 1; box-sizing: border-box; background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0; border-radius: 6px; padding: 0.5rem 0.6rem; font-size: 0.95rem; }
    .target-picker-dice-input-row button { flex-shrink: 0; padding: 0 0.9rem; }
    .target-picker-dice-used { font-size: 0.82rem; color: #2ecc71; padding: 0.5rem; text-align: center; background: rgba(46,204,113,0.1); border-radius: 8px; }
    .target-picker-slot-badge { margin-top: 0.25rem; font-size: 0.72rem; font-weight: 800; color: #1e1e34; background: #FFD700; border-radius: 999px; padding: 0.05rem 0.45rem; display: inline-block; }
    .target-picker-card.picked { border-color: #FFD700; }
    .target-picker-multi-targets { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
    .target-picker-multi-targets .target-picker-roll-target { margin-bottom: 0; flex: 1 1 140px; }
    .target-picker-multi-row { display: grid; grid-template-columns: 1fr auto; gap: 0 0.6rem; align-items: center; margin-bottom: 0.2rem; }
    .target-picker-multi-row .target-picker-roll-label { grid-column: 1 / -1; margin-bottom: 0.25rem; }
    .target-picker-multi-row .target-picker-roll-input { margin-bottom: 0.4rem; }
    .target-picker-multi-total { min-width: 4.5em; text-align: right; font-size: 0.9rem; color: #a0a0c0; margin-bottom: 0.4rem; }
    .target-picker-multi-total strong { color: #FFD700; font-size: 1.1rem; }
    .target-picker-multi-hit { grid-column: 1 / -1; font-size: 0.85rem; color: #a0a0c0; margin: -0.2rem 0 0.5rem; display: flex; align-items: center; gap: 0.4rem; }
    .target-picker-multi-group-name { font-weight: 800; color: #e0e0e0; margin-top: 0.3rem; }
  `;
  document.head.appendChild(style);
}


// Injected by combat-wip.js, shared by every popup this module opens.
// Set by combat-wip.js: move name -> the ability keys its move power uses (['WIS'], ['STR','DEX']),
// for attack-roll effects scoped to a move ability (Nasty Plot). Injected, not imported, so this
// module doesn't need the combat page's move table.
let _moveAbilityResolver = () => [];
// Same injection for a move's top-level flags ({ignoresTargetStatChanges?}).
// (moveName, attackerId) -> { mode, note } | null: a weather rule on the attack roll itself (Hurricane: advantage in
// rain, disadvantage in harsh sunlight). Injected by combat-wip.js, which knows the session and so which weather the
// attacker is actually standing in.
let _weatherModeResolver = () => null;
export function setWeatherAttackModeResolver(fn) { _weatherModeResolver = typeof fn === 'function' ? fn : () => null; }
// (moveName, attackerId, targetId) -> { mode, note } | null: the target is partly behind one of the map's objects
// (targetability.js's moveCover) -- injected by combat-wip.js, which has the live board.
let _coverModeResolver = () => null;
export function setCoverAttackModeResolver(fn) { _coverModeResolver = typeof fn === 'function' ? fn : () => null; }
let _moveFlagResolver = () => ({});
export function setMoveFlagResolver(fn) { _moveFlagResolver = typeof fn === 'function' ? fn : () => ({}); }
// Same injection for the move itself (the move list's {name, type, moveStat, action, vpCost, duration, range, ...}) --
// the abilities' target-dependent damage (ability-mods.js's targetAbilityDamage) needs its type and range.
let _moveRowResolver = () => null;
// combat-wip.js: whether this attack roll is a critical hit for this move and attacker (crit range, Focus Energy, Laser
// Focus...), and whether the target's ability cancels the extra damage (Battle Armor) -> {crit, blockedBy}.
let _critResolver = () => ({ crit: false });
export function setCritResolver(fn) { _critResolver = typeof fn === 'function' ? fn : () => ({ crit: false }); }
export function setMoveRowResolver(fn) { _moveRowResolver = typeof fn === 'function' ? fn : () => null; }
export function setMoveAbilityResolver(fn) { _moveAbilityResolver = typeof fn === 'function' ? fn : () => []; }

// One popup per attack being rolled (the user's call, 2026-12-15): a creature played on the same screen as the attacker
// may react with an attack of its own (Sucker Punch) while the attacker's popup waits -- it used to take over that one
// popup, and the attacker's attack never came back after the reaction (a 3v3 simulation). Each roll now gets a picker of
// its own -- its state and its DOM (the ids are looked up inside its own overlay, _byId) -- made below by _createPicker.
// (The factory's body is left at its old indentation.)
function _createPicker() {
let _overlay = null;
/** This picker's own element with that id (every picker has the same ids). */
const _byId = (id) => (_overlay ? _overlay.querySelector(`#${id}`) : null);
let _resolve = null;
let _attackModifier = 0;
let _damageModifier = 0;
// The move's own base damage dice ("1d10") and any target-conditional
// `damage_note` effects (see move-effects-schema.md) -- Brine/Smelling
// Salts/Venoshock-style "double if the TARGET is below 50% HP/poisoned/...".
// Evaluated once a target is actually picked (_showStep3, below), unlike
// the self-conditional half of the same effect kind (combat.js's own
// showCombatMoveDetails), which shows at move-popup time since the
// attacker's own HP/status is already known then. Both callers
// (combat-wip.js) pass these in; harmless empty defaults for any caller
// that doesn't (nothing shows).
let _damageDice = '';
let _noDamage = false; // a move that rolls to hit but deals no damage (pickTarget's noDamage)
let _abilityDice = []; // Blaze / Torrent's own extra dice -- an input of their own on the damage step
let _damageNotes = [];
// This attack's own target-conditional flat bonus (Crush Grip's
// "+proficiency if target above 50% HP") -- computed alongside the dice/
// advantage note in _showStep3, folded into the total the same way
// _damageModifier already is.
let _targetFlatBonus = 0;
// The move's own single stat modifier (combat.js's computedData.highestMod)
// -- only meaningful for a damage_note with flatBonus:'moveModifier'
// (Wring Out), passed straight through from whoever called pickTarget/
// pickTargetAgain rather than re-derived here.
let _moveModValue = 0;
// The move's own next-tier dice (combat.js's computedData.nextTierDice) --
// only meaningful for a damage_note with nextTierOrDouble (Electro Ball),
// same "passed through, not re-derived" reasoning as _moveModValue above.
let _nextTierDice = null;
let _speciesName = '';
// The attacking move's own name, needed for the reaction window ("Noble Roar --
// does anyone want to react to being targeted by this?") -- combat-wip.js's
// callers already know it, target-picker.js itself doesn't otherwise need it.
let _moveName = '';
let _critBonus = 0; // the damage step's critical-hit bonus: the move's dice at their maximum

/** The most `dice` can roll: "2d6" -> 12, "2d6+1d4" -> 16 (flat parts aren't dice). */
function _maxOfDice(dice) {
  let total = 0;
  String(dice || '').replace(/(\d*)\s*d\s*(\d+)/gi, (_, n, s) => { total += (Number(n) || 1) * Number(s); return ''; });
  return total;
}
// The name of a move the ATTACKER knows that carries `negatesProtectBlock`
// (Feint), precomputed by the caller (combat-wip.js's own _feintMoveNameFor
// -- this module has no dependency on combat.js, see its header comment, so
// it can't resolve this itself). '' when they don't know one -- no "Use
// Feint" offer at all then, same as today.
let _feintMoveName = '';
let _targetList = null; // pickTarget's creatures to pick from (filterTargetable's list), for "Pick on the map"
let _selectedTargetId = null;
let _selectedTarget = null;
let _selectedTargetName = '';
// True for moves tagged guaranteed_hit (see combat-wip.js): the attack-roll
// step is skipped entirely -- picking a target goes straight to the damage
// roll, since there's nothing to roll against AC.
let _guaranteedHit = false;
// Pre-fills the damage-roll input instead of leaving it blank -- Bide's own
// "the damage isn't rolled at all, it's 2x what you took" (see
// combat.js's _handleBideClick), still editable same as everything else
// here (this app's consistent trust model: the app shows a number, the
// human can always override it), just saves the common case a manual
// type-in. null everywhere else.
let _presetRoll = null;
// A roll mode the move itself imposes on the attack roll (Revenge: "with disadvantage"), merged with whatever the statuses say.
let _forcedRollMode = null;
let _forcedRollNote = '';
// A snapshot of the shared log/round, captured once at pickTarget's own
// start (same one-time-snapshot limitation _attacker/_selectedTarget
// already have -- this module has no live SSE-updated session the way
// combat-wip.js's own top-level `session` does). Avalanche/Payback's own
// "did the target damage me [this round]" damage_note condition is the one
// thing here that needs log access at all -- see _targetDamagedMeThisRound.
// Empty/0 for pickTargetAgain's own flow, which never re-fetches state (see
// its own docstring) -- harmless, since no multi_hit_same_target/
// multi_hit_choice move needs this condition.
let _log = [];
let _round = 0;
let _session = null; // the board and participants, for Beat Up's adjacent-allies count
// The natural d20 typed into the Attack Roll step, captured when the attack is
// resolved (see _confirmAttack) and handed back with the result so the caller
// can tell which natural-roll / crit effects triggered (null on a guaranteed
// hit: nothing rolled).
let _attackRoll = null;
// Live statuses that change this roll (see move-effects.js's attackRollContext): the attacker
// and the chosen target's participant records, and what they add up to for the selected target.
let _attacker = null;
let _atkCtx = null;
// Dice-based bonuses (Sharpen, Growth, Helping Hand -- see diceBonusOptionsFor) the
// attacker chose to spend on THIS attack roll: the running total they've added in,
// and which of those statuses still need use-status called once the roll is
// confirmed (only the ones with a `uses` end -- see _onDiceBonusSubmit).
let _diceBonusExtra = 0;
let _diceBonusConsume = [];
// Ace Trainer's Battle Dice (battle-dice.js) added on this attack: how many on the attack roll (their value is part of
// _diceBonusExtra) and the damage roll's own extra, with its count. The charges are only spent when the roll is
// confirmed (_consume), so backing out of a step never loses one.
let _attackBattleDice = 0;
let _damageDiceExtra = 0;
let _damageBattleDice = 0;

// A move that makes several attacks in one go (`attacks` on pickTarget -- Bubble's "make three ranged attacks", Double
// Hit's two; the user's rules, 2026-11-10): every attack roll is entered at once and checked on its own (a crit only
// counts for the attack that rolled it), then the hits on a target are rolled as one damage entry ("2 of 3 hit: roll
// 2d4"). The move's modifier is added once for the whole move (STAB...), except the part its text gives "on each hit"
// (`perHitModifier`, a "+ MOVE"). Same target for every attack unless the text lets them split (`splitTargets`: each
// attack picks its own). `guaranteedAttacks`: how many of them can't miss (all for Swift-likes, 1 for Lock-On's
// "next attack").
let _attackCount = 1;
let _splitTargets = false;
let _guaranteedAttacks = 0;
let _perHitModifier = 0;
let _slots = [];          // the target of each attack, in order: [{p, name}]
let _groups = [];         // one per target: {p, name, ctx, blocked, blockerName, reactionDamage, hits, crits, anyCrit, critBlockedBy, bestRoll, rolls}
let _damageQueue = [];    // the groups with a hit, in order -- the damage step goes through them one by one
let _groupIndex = 0;      // which of _damageQueue the damage step is on
let _multiResults = [];   // what's been resolved so far (also handed back if the popup is closed half-way)
let _multiDamageBattleDice = 0; // Battle Dice added on the earlier targets' damage steps, spent with the rest at the end
function _isMulti() { return _attackCount > 1; }
function _currentGroup() { return _isMulti() ? _damageQueue[_groupIndex] || null : null; }

/** The attack modifier actually in force: the move's own plus any live attack-roll status
 * plus any dice bonus the player chose to add in on this roll. */
function _effectiveAttackMod() { return _attackModifier + (_atkCtx?.attackBonus || 0) + _diceBonusExtra; }

/** Renders the "Add <Move> (+1d4)" button row for the attacker's dice-based bonuses
 * eligible for an attack roll (empty/hidden when there are none). Clicking a button
 * swaps it for an inline "type what you rolled" input (see _onDiceBonusSubmit) rather
 * than a native prompt(), matching every other roll in this popup. */
function _renderDiceRow() {
  const row = _byId('targetPickerDiceRow');
  const allGuaranteed = _isMulti() ? _guaranteedAttacks >= _attackCount : _guaranteedHit;
  const options = allGuaranteed ? [] : diceBonusOptionsFor(_attacker, 'attack_rolls');
  row.innerHTML = options.map(o => `
    <button type="button" class="combat-use-move-btn target-picker-dice-btn" data-status-id="${o.statusId}" data-dice="${o.dice}" data-move="${o.moveName}" data-consumable="${o.consumable}">
      Add ${o.moveName} (+${o.dice})
    </button>`).join('') + (allGuaranteed ? '' : battleDieButtonHtml('target-picker-dice-btn'));
  row.querySelectorAll('[data-status-id]').forEach(btn => {
    btn.addEventListener('click', () => _openDiceBonusInput(btn));
  });
  row.querySelector('[data-battle-die]')?.addEventListener('click', (e) => _openBattleDieInput(e.currentTarget, (rolled) => {
    _diceBonusExtra += rolled;
    _attackBattleDice++;
    _updateAttackTotal();
  }));
}

/** The damage step's own dice row -- only Battle Dice so far. */
function _renderDamageDiceRow() {
  const row = _byId('targetPickerDamageDiceRow');
  row.innerHTML = battleDieButtonHtml('target-picker-dice-btn', _attackBattleDice);
  row.querySelector('[data-battle-die]')?.addEventListener('click', (e) => _openBattleDieInput(e.currentTarget, (rolled) => {
    _damageDiceExtra += rolled;
    _damageBattleDice++;
    _updateRollTotal();
  }));
}

/** Battle Dice: swaps the button for a "type the d6" input like the other dice bonuses; `onAdd(rolled)` folds it into
 * the roll. One die per button -- the button only comes back on a fresh render of the step. */
function _openBattleDieInput(btn, onAdd) {
  const wrap = document.createElement('div');
  wrap.className = 'target-picker-dice-input-row';
  wrap.innerHTML = '<input type="number" min="1" max="6" placeholder="Rolled 1d6…"><button type="button" class="combat-use-move-btn">Add</button>';
  btn.replaceWith(wrap);
  const input = wrap.querySelector('input');
  const submit = () => {
    const rolled = parseInt(input.value, 10);
    if (Number.isNaN(rolled) || rolled < 1 || rolled > 6) return;
    onAdd(rolled);
    const used = document.createElement('div');
    used.className = 'target-picker-dice-used';
    used.textContent = `Battle Dice: +${rolled} added`;
    wrap.replaceWith(used);
  };
  wrap.querySelector('button').addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  input.focus();
}

/** Swaps a dice-bonus button for an inline number input + confirm, matching the
 * roll-input styling already used throughout this popup. */
function _openDiceBonusInput(btn) {
  const { statusId, dice, move, consumable } = btn.dataset;
  const wrap = document.createElement('div');
  wrap.className = 'target-picker-dice-input-row';
  wrap.innerHTML = `<input type="number" placeholder="Rolled ${dice}…"><button type="button" class="combat-use-move-btn">Add</button>`;
  btn.replaceWith(wrap);
  const input = wrap.querySelector('input');
  const submit = () => _onDiceBonusSubmit(wrap, input, { statusId, dice, move, consumable: consumable === 'true' });
  wrap.querySelector('button').addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  input.focus();
}

/** Folds a confirmed dice-bonus roll into the attack total, queues its status for
 * use-status IF it's a one-time bonus (Helping Hand), and replaces the input with a
 * plain "used" line -- staying-available bonuses (Sharpen/Growth) just show what was
 * added, still there next time this row is rendered fresh (a later attack roll). */
function _onDiceBonusSubmit(wrap, input, { statusId, dice, move, consumable }) {
  const raw = parseInt(input.value, 10);
  if (Number.isNaN(raw)) return;
  _diceBonusExtra += raw;
  if (consumable) _diceBonusConsume.push({ holderId: _attacker?.id, statusId });
  const used = document.createElement('div');
  used.className = 'target-picker-dice-used';
  used.textContent = `${move}: +${raw} (rolled ${dice}) added`;
  wrap.replaceWith(used);
  _updateAttackTotal();
}

/** Uses up every "next attack/roll" status that shaped this roll, plus any dice
 * bonus the player chose to spend on it (see _onDiceBonusSubmit) -- called once
 * the roll is confirmed. */
function _consume(ctx) {
  for (const c of ctx?.consume || []) CombatAPI.useStatus(c.holderId, c.statusId).catch(() => {});
  for (const c of _diceBonusConsume) CombatAPI.useStatus(c.holderId, c.statusId).catch(() => {});
  _diceBonusConsume = [];
  for (let i = 0; i < _attackBattleDice + _damageBattleDice; i++) spendBattleDie();
  _attackBattleDice = 0;
  _damageBattleDice = 0;
}

function _notesHtml(ctx) {
  if (!ctx) return '';
  const mode = rollModeText(ctx.mode);
  const lines = ctx.notes.map(n => `<div class="note">${n}</div>`).join('');
  return `${mode ? `<div class="mode ${ctx.mode}">${mode}</div>` : ''}${lines}`;
}

function _ensureDom() {
  if (_overlay) return;
  _injectStyles();
  _overlay = document.createElement('div');
  _overlay.className = 'combat-popup-overlay';
  _overlay.id = 'targetPickerPopup';
  _overlay.style.display = 'none';
  _overlay.innerHTML = `
    <div class="combat-popup-content" style="max-width:420px;">
      <div class="combat-move-popup-header">
        <button id="targetPickerClose" class="combat-popup-close">×</button>
        <h2 id="targetPickerTitle">Choose a Target</h2>
      </div>
      <div class="combat-move-popup-body">
        <!-- Who may still react while the attack is rolled -- or who just did, with a way out (_renderPrepNote) -->
        <div class="target-picker-prep-note" id="targetPickerPrepNote" hidden></div>
        <div id="targetPickerStep1">
          <button type="button" class="target-picker-map-btn" id="targetPickerMapBtn" hidden>🗺️ Pick on the map</button>
          <div class="target-picker-grid" id="targetPickerGrid"></div>
          <button class="combat-use-move-btn target-picker-skip" id="targetPickerSkip">No Target (self-only move)</button>
        </div>
        <div id="targetPickerReactionWait" hidden>
          <div class="target-picker-reaction-wait-text" id="targetPickerReactionWaitText">Waiting for possible reactions…</div>
          <div class="target-picker-reaction-wait-timer" id="targetPickerReactionWaitTimer"></div>
          <div id="targetPickerReactionWaitDetail"></div>
        </div>
        <div id="targetPickerStep2" hidden>
          <div class="target-picker-roll-target" id="targetPickerRollTarget"></div>
          <div class="target-picker-roll-notes" id="targetPickerRollNotes"></div>
          <div class="target-picker-dice-row" id="targetPickerDiceRow"></div>
          <div id="targetPickerSingleRoll">
            <label class="target-picker-roll-label" for="targetPickerAttackInput">Attack roll<span id="targetPickerAttackModifierNote"></span></label>
            <input type="number" id="targetPickerAttackInput" class="target-picker-roll-input" placeholder="Enter roll…">
            <div class="target-picker-roll-total" id="targetPickerAttackTotal"></div>
          </div>
          <!-- A move with several attacks (Bubble): one roll per attack, see _showMultiStep2 -->
          <div id="targetPickerMultiRolls" hidden></div>
          <div class="target-picker-roll-actions">
            <button class="combat-use-move-btn target-picker-roll-back" id="targetPickerBack">← Back</button>
            <!-- Only shown when the target's AC isn't known at all (a DM's freeform PvE
                 enemy) -- see _showStep2's own comment: the app resolves the attack itself
                 whenever it can, this is the fallback for when it genuinely can't. -->
            <button class="combat-use-move-btn target-picker-miss-btn" id="targetPickerMiss" hidden>Attack Miss</button>
            <button class="combat-use-move-btn target-picker-hit-btn" id="targetPickerHit">Attack</button>
          </div>
        </div>
        <div id="targetPickerStep3" hidden>
          <div class="target-picker-anim-media" id="targetPickerAnimMedia"></div>
          <div class="target-picker-roll-target" id="targetPickerDamageTarget"></div>
          <div class="target-picker-roll-notes" id="targetPickerDamageNote"></div>
          <div class="target-picker-roll-notes" id="targetPickerAbilityNote"></div>
          <div class="target-picker-dice-row" id="targetPickerDamageDiceRow"></div>
          <label class="target-picker-roll-label" for="targetPickerRollInput">Damage roll<span id="targetPickerDiceText"></span><span id="targetPickerModifierNote"></span></label>
          <input type="number" id="targetPickerRollInput" class="target-picker-roll-input" placeholder="Enter roll…">
          <div id="targetPickerAbilityDice"></div>
          <div class="target-picker-roll-total" id="targetPickerRollTotal"></div>
          <div class="target-picker-roll-actions">
            <button class="combat-use-move-btn target-picker-roll-back" id="targetPickerBackToAttack">← Back</button>
            <button class="combat-use-move-btn" id="targetPickerConfirmRoll">Confirm Damage</button>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(_overlay);

  _byId('targetPickerPrepNote').addEventListener('click', (e) => {
    if (e.target.closest('[data-prep-cancel]')) _close(null); // the reaction made the attack fail
  });
  _byId('targetPickerClose').addEventListener('click', () => _close(null));
  _overlay.addEventListener('click', (e) => { if (e.target === _overlay) _close(null); });
  _byId('targetPickerSkip').addEventListener('click', () => _close(null));
  _byId('targetPickerMapBtn').addEventListener('click', _pickOnMap);
  _byId('targetPickerBack').addEventListener('click', _showStep1);
  _byId('targetPickerBackToAttack').addEventListener('click', _backFromDamage);
  _byId('targetPickerMiss').addEventListener('click', _confirmMiss);
  _byId('targetPickerHit').addEventListener('click', _confirmAttack);
  _byId('targetPickerConfirmRoll').addEventListener('click', _confirmDamageRoll);
  _byId('targetPickerAttackInput').addEventListener('input', _updateAttackTotal);
  _byId('targetPickerAttackInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') _confirmAttack();
  });
  _byId('targetPickerRollInput').addEventListener('input', _updateRollTotal);
  _byId('targetPickerRollInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') _confirmDamageRoll();
  });
}

function _close(result) {
  _endPrep(); // (a window still held open for this attack runs out on its own)
  // Several attacks, closed half-way through their damage: the targets already done still count (the rest is dropped).
  if (result === null && _isMulti() && _multiResults.length) {
    _consumeMulti();
    result = { results: _multiResults };
  }
  // (in the order the targets were picked -- the misses are found before any damage is rolled)
  if (result?.results) {
    const at = (r) => _groups.findIndex((g) => g.p.id === r.targetId);
    result.results = [...result.results].sort((x, y) => at(x) - at(y));
  }
  if (_overlay) _overlay.style.display = 'none';
  if (!_resolve) return;
  const resolve = _resolve;
  _resolve = null;
  // The rolls go in the log first, so they stand above the hit or miss they led to.
  _logRolls(result).finally(() => resolve(result));
}

/** What was rolled to hit, in the battle log (the DM's ask, 2026-12-28): "Kuro's Tackle on Snift: rolled 14 + 6 = 20".
 * One line per creature attacked; the hit's damage or the miss is the next line, so only a move with several attacks says
 * which of them hit. Nothing for an attack that was blocked or closed, or a hit with no roll. Never holds the attack up:
 * a log line that fails or is slow is let go. */
async function _logRolls(result) {
  if (!result || !_attacker) return;
  const lines = [];
  for (const r of result.results || [result]) {
    if (r.blocked || r.attackRoll === null || r.attackRoll === undefined) continue;
    const several = r.rolls?.length > 1;
    const rolls = r.rolls || [{ roll: r.attackRoll, total: r.attackTotal, hit: r.hit, crit: r.hit && !!_critResolver(_moveName, _attacker.id, r.attackRoll, r.targetId)?.crit }];
    const said = rolls.map(({ roll, total, hit, crit }) => {
      const mod = total - roll;
      const sum = mod ? `${roll} ${mod > 0 ? '+' : '-'} ${Math.abs(mod)} = ${total}` : `${roll}`;
      return `${sum}${several ? ` (${crit ? 'critical hit' : hit ? 'hit' : 'miss'})` : crit ? ' -- critical hit' : ''}`;
    }).join(', ');
    const target = _groups.find((g) => g.p.id === r.targetId)?.p || _selectedTarget;
    const mode = r.rollMode === 'advantage' || r.rollMode === 'disadvantage' ? ` with ${r.rollMode}` : '';
    lines.push({ type: 'attack-rolls', actorId: _attacker.id, actorName: _attacker.name, targetId: r.targetId, targetName: target?.name, move: _moveName,
      text: `${_attacker.name}'s ${_moveName || 'attack'} on ${target?.name || '?'}: rolled ${said}${mode}` });
  }
  if (!lines.length) return;
  const sent = (async () => { for (const l of lines) await CombatAPI.logEvent(l); })().catch(() => {});
  await Promise.race([sent, new Promise((done) => { setTimeout(done, 2000); })]);
}

function _showStep1() {
  _endPrep(); // back to choosing: the window opened for the target picked before goes
  _byId('targetPickerStep1').hidden = false;
  _byId('targetPickerReactionWait').hidden = true; _overlay.classList.remove('rw-aside', 'popup-waiting');
  _byId('targetPickerStep2').hidden = true;
  _byId('targetPickerStep3').hidden = true;
  _selectedTargetId = null;
  _selectedTarget = null;
  _slots = [];
  _groups = [];
  _multiResults = [];
  _overlay?.querySelectorAll('.target-picker-slot-badge').forEach((b) => b.remove());
  _overlay?.querySelectorAll('.target-picker-card.picked').forEach((c) => c.classList.remove('picked'));
  _step1Title();
}

/** "Choose a Target" -- or, when each of a move's attacks picks its own, which attack is being picked for. */
function _step1Title() {
  _byId('targetPickerTitle').textContent = _isMulti() && _splitTargets
    ? `Attack ${_slots.length + 1} of ${_attackCount}: Choose a Target`
    : 'Choose a Target';
}

/** "Pick on the map" (the user's call, 2026-11-12): the battle map instead of the cards (map-target-picker.js) -- the
 * creature picked there goes on as if its card was tapped. A move whose attacks each pick their own target: the map
 * comes back for the next attack until they're all picked (closing it leaves the cards to pick the rest from). */
async function _pickOnMap() {
  const list = _targetList;
  if (!list || !_session) return;
  const opts = mapPickOptions(list);
  for (;;) {
    const title = _isMulti() && _splitTargets ? `Attack ${_slots.length + 1} of ${_attackCount}: Choose a Target` : `${_moveName || 'Choose a Target'}`;
    const id = await pickTargetOnMap({ session: _session, casterId: _attacker?.id, title, ...opts });
    const card = id && _overlay.querySelector(`#targetPickerGrid [data-target-id="${CSS.escape(id)}"]`);
    if (!card || card.disabled || !_session.participants[id]) return;
    const p = _session.participants[id];
    const slotsBefore = _slots.length;
    _onTargetCard(card, p, visibleToViewer(p, 'name') ? p.name : '???');
    // (another attack still to aim, and the cards still up: the map again for it)
    if (!(_isMulti() && _splitTargets && _slots.length > slotsBefore && _slots.length < _attackCount)) return;
  }
}

/** A target card was clicked. One attack (or several at one target): that's the target. Several attacks that may
 * split: it's this attack's target -- the same creature can be picked again for the next one. */
function _onTargetCard(card, p, name) {
  if (!_isMulti()) {
    _selectedTargetId = p.id;
    _afterTargetSelected(p, name);
    return;
  }
  if (!_splitTargets) {
    _slots = Array.from({ length: _attackCount }, () => ({ p, name }));
  } else {
    _slots.push({ p, name });
    card.classList.add('picked');
    const n = _slots.filter((s) => s.p.id === p.id).length;
    let badge = card.querySelector('.target-picker-slot-badge');
    if (!badge) { badge = document.createElement('div'); badge.className = 'target-picker-slot-badge'; card.appendChild(badge); }
    badge.textContent = `×${n}`;
    if (_slots.length < _attackCount) { _step1Title(); return; }
  }
  _afterTargetsSelected();
}

/** _afterTargetSelected for several attacks: one reaction window per creature targeted (a block -- Protect -- stops the
 * attacks at that creature only), then the attack rolls. */
async function _afterTargetsSelected() {
  const byId = new Map();
  for (const s of _slots) {
    if (!byId.has(s.p.id)) byId.set(s.p.id, { p: s.p, name: s.name, blocked: false, blockerName: '', reactionDamage: null });
  }
  _groups = [...byId.values()];
  _byId('targetPickerStep1').hidden = true;
  if (_groups.length === 1) {
    // All the attacks at one creature: reactions may come while they're rolled, as with one attack (_openPrep)
    if (!(await _openPrep(_groups[0].p.id))) return;
    _showMultiStep2();
    return;
  }
  // (several creatures: one window each, waited out before the rolls -- the server has one open at a time)
  _byId('targetPickerReactionWait').hidden = false;
  _byId('targetPickerTitle').textContent = 'Reaction Window';
  for (const g of _groups) {
    _byId('targetPickerReactionWaitText').textContent = _groups.length > 1
      ? `Waiting for possible reactions (${g.name})…` : 'Waiting for possible reactions…';
    _byId('targetPickerReactionWaitTimer').textContent = '';
    _byId('targetPickerReactionWaitDetail').innerHTML = '';
    const reaction = await waitForReactionWindow('targeted', g.p.id, _attacker?.id, _moveName, _showReactionWait);
    g.reactionDamage = reaction?.multiplier ? { multiplier: reaction.multiplier, pool: reaction.pool || null } : null;
    if (!reaction?.blocked) continue;
    let bypassed = false;
    if (_feintMoveName) {
      const useFeint = await showCombatConfirm(
        `${reaction.blockerName} blocked the attack. Use ${_feintMoveName} to bypass it and resolve the attack normally?`,
        { title: 'Blocked!', yesLabel: `Use ${_feintMoveName}`, noLabel: 'Accept the block' },
      );
      if (useFeint) {
        try { await CombatAPI.negateReactionBlock(_attacker.id); bypassed = true; } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
      }
    }
    if (!bypassed) { g.blocked = true; g.blockerName = reaction.blockerName; }
  }
  _byId('targetPickerReactionWait').hidden = true; _overlay.classList.remove('rw-aside', 'popup-waiting');
  if (_groups.every((g) => g.blocked)) {
    _close({ results: _groups.map((g) => ({ targetId: g.p.id, blocked: true, blockerName: g.blockerName })) });
    return;
  }
  _showMultiStep2();
}

/** The roll modes and notes of an attack at `p` (statuses, weather, cover, the move's own advantage) -- see
 * attackRollContext. */
function _buildAtkCtx(p) {
  const ctx = attackRollContext(_attacker, p, _moveAbilityResolver(_moveName), { ignoreTargetStatChanges: !!_moveFlagResolver(_moveName)?.ignoresTargetStatChanges, ignoreTargetAcBoosts: !!_moveFlagResolver(_moveName)?.ignoresTargetAcBoosts });
  if (!ctx) return ctx;
  const weatherMode = _weatherModeResolver(_moveName, _attacker?.id);
  if (weatherMode) {
    ctx.mode = mergeRollMode(ctx.mode, weatherMode.mode);
    if (weatherMode.note) ctx.notes.push(weatherMode.note);
  }
  const coverMode = _coverModeResolver(_moveName, _attacker?.id, p?.id);
  if (coverMode) {
    ctx.mode = mergeRollMode(ctx.mode, coverMode.mode);
    if (coverMode.note) ctx.notes.push(coverMode.note);
  }
  if (_forcedRollMode) {
    ctx.mode = mergeRollMode(ctx.mode, _forcedRollMode);
    if (_forcedRollNote) ctx.notes.push(_forcedRollNote);
  }
  // Feint Attack, Close Combat, Limit Break, ...: the move's own attack is always rolled with advantage.
  const ownMode = _moveFlagResolver(_moveName)?.attackRollMode;
  if (ownMode) {
    ctx.mode = mergeRollMode(ctx.mode, ownMode);
    ctx.notes.push(`${_moveName}: always rolled with ${ownMode}`);
  }
  return ctx;
}

/** Abilities that have to be called before an attack roll at `p` (Intimidate, Heavy Metal, Lightning Rod...). */
function _remindersHtml(p) {
  const atkRow = _moveRowResolver(_moveName);
  const reminders = atkRow ? attackRollReminders(_attacker, p, moveAbilityMods(_attacker, atkRow).type, { damaging: !!_damageDice }) : [];
  return reminders.map(r => `<div class="note ability-reminder-note">${r}</div>`).join('');
}

function _targetChipHtml(p, name) {
  return `<div class="target-picker-roll-target">
    <div class="target-picker-portrait">${spriteMediaHtml(p.image, name, '', '', { small: true })}</div>
    <div class="target-picker-roll-target-name">${name}</div></div>`;
}

/** The attack step for several attacks: a roll box per attack (with who it's at, when they split), each total shown as
 * it's typed. The targets' ACs stay hidden, as with one attack; a target with none on record gets a "Hit" tick per
 * attack instead (the table decides). */
function _showMultiStep2() {
  _byId('targetPickerStep1').hidden = true;
  _byId('targetPickerStep2').hidden = false;
  _byId('targetPickerStep3').hidden = true;
  _byId('targetPickerSingleRoll').hidden = true;
  _byId('targetPickerMiss').hidden = true;
  _byId('targetPickerTitle').textContent = `Attack Rolls (${_attackCount})`;
  const live = _groups.filter((g) => !g.blocked);
  live.forEach((g) => { g.ctx = _buildAtkCtx(g.p); });
  _atkCtx = live[0]?.ctx || null;
  const chips = _byId('targetPickerRollTarget');
  chips.className = 'target-picker-multi-targets';
  chips.innerHTML = live.map((g) => _targetChipHtml(g.p, g.name)).join('');
  const notes = [];
  for (const g of _groups) {
    if (g.blocked) { notes.push(`<div class="note">${g.blockerName} blocked the attacks at ${g.name}.</div>`); continue; }
    const body = _notesHtml(g.ctx) + _remindersHtml(g.p);
    if (body) notes.push(live.length > 1 ? `<div class="target-picker-multi-group-name">${g.name}</div>${body}` : body);
  }
  if (_guaranteedAttacks > 0) {
    notes.unshift(`<div class="mode advantage">${_guaranteedAttacks >= _attackCount ? 'Every attack hits' : `Attack 1 can't miss`} -- roll only to see if it crits</div>`);
  }
  _byId('targetPickerRollNotes').innerHTML = notes.join('');
  _diceBonusExtra = 0;
  _diceBonusConsume = [];
  _attackBattleDice = 0;
  _renderDiceRow();

  const box = _byId('targetPickerMultiRolls');
  box.hidden = false;
  box.innerHTML = _slots.map((s, i) => {
    const g = _groups.find((x) => x.p.id === s.p.id);
    if (g.blocked) return '';
    const guaranteed = i < _guaranteedAttacks;
    const acUnknown = !Number.isFinite(g.p.ac);
    return `<div class="target-picker-multi-row" data-slot="${i}">
      <label class="target-picker-roll-label" for="targetPickerMulti${i}">Attack ${i + 1}${_splitTargets ? ` → <strong>${g.name}</strong>` : ''}${guaranteed ? ' (hits -- roll for a crit)' : ''}</label>
      <input type="number" id="targetPickerMulti${i}" class="target-picker-roll-input" data-slot-input placeholder="Enter roll…">
      <div class="target-picker-multi-total" data-slot-total></div>
      ${acUnknown && !guaranteed ? '<label class="target-picker-multi-hit"><input type="checkbox" data-slot-hit> Hit (no AC on record -- your call)</label>' : ''}
    </div>`;
  }).join('');
  const inputs = [...box.querySelectorAll('[data-slot-input]')];
  inputs.forEach((input, k) => {
    input.addEventListener('input', _updateAttackTotal);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (inputs[k + 1]) inputs[k + 1].focus(); else _confirmAttack();
    });
  });
  _byId('targetPickerHit').textContent = 'Attack';
  _updateAttackTotal();
  setTimeout(() => inputs[0]?.focus(), 50);
}

/** The attack modifier in force against group `g` (its own attack-roll statuses -- see _effectiveAttackMod). */
function _groupAttackMod(g) { return _attackModifier + (g?.ctx?.attackBonus || 0) + _diceBonusExtra; }

function _updateMultiTotals() {
  _overlay.querySelectorAll('#targetPickerMultiRolls [data-slot]').forEach((row) => {
    const g = _groups.find((x) => x.p.id === _slots[Number(row.dataset.slot)].p.id);
    const raw = parseInt(row.querySelector('[data-slot-input]').value, 10);
    row.querySelector('[data-slot-total]').innerHTML = Number.isNaN(raw) ? '' : `= <strong>${raw + _groupAttackMod(g)}</strong>`;
  });
}

/** Attack, for several attacks: every roll checked on its own against its target's AC (or the table's tick), a crit
 * counted per attack. A target nothing hit is a miss; the rest go on to the damage step, one target at a time. */
async function _confirmMultiAttack() {
  const rows = [..._overlay.querySelectorAll('#targetPickerMultiRolls [data-slot]')];
  const empty = rows.find((r) => Number.isNaN(parseInt(r.querySelector('[data-slot-input]').value, 10)));
  if (empty) { empty.querySelector('[data-slot-input]').focus(); return; }
  commitMove(); // the attacks were rolled -- the move is paid for now, hit or miss (move-commit.js)
  for (const g of _groups) Object.assign(g, { hits: 0, crits: 0, anyCrit: false, critBlockedBy: null, bestRoll: null, rolls: [], said: [] });
  for (const row of rows) {
    const i = Number(row.dataset.slot);
    const g = _groups.find((x) => x.p.id === _slots[i].p.id);
    const roll = parseInt(row.querySelector('[data-slot-input]').value, 10);
    g.rolls.push(roll);
    const ac = Number.isFinite(g.p.ac) ? g.p.ac + (g.ctx?.acDelta || 0) : null;
    const hit = i < _guaranteedAttacks || (ac === null ? !!row.querySelector('[data-slot-hit]')?.checked : roll + _groupAttackMod(g) >= ac);
    const said = { roll, total: roll + _groupAttackMod(g), hit, crit: false }; // for the log (_logRolls)
    g.said.push(said);
    if (!hit) continue;
    g.hits++;
    g.bestRoll = g.bestRoll === null ? roll : Math.max(g.bestRoll, roll);
    // Laser Focus makes only the move's first attack a crit -- the rest crit on their own rolls.
    const ci = _critResolver(_moveName, _attacker?.id, roll, g.p.id, { first: i === 0 }) || {};
    if (ci.crit) {
      g.anyCrit = true;
      said.crit = true;
      if (ci.blockedBy) g.critBlockedBy = ci.blockedBy; else g.crits++;
    }
  }
  _multiResults = [];
  for (const g of _groups) {
    if (g.blocked) _multiResults.push({ targetId: g.p.id, blocked: true, blockerName: g.blockerName });
    else if (!g.hits) _multiResults.push({ targetId: g.p.id, hit: false, attackRoll: Math.max(...g.rolls), rollMode: g.ctx?.mode || 'normal', attacks: g.rolls.length, hits: 0, rolls: g.said });
  }
  _damageQueue = _groups.filter((g) => !g.blocked && g.hits > 0);
  if (!_damageQueue.length) {
    if (!(await _finishPrep())) return; // (a reaction at the last moment: the rolls are checked again)
    _consumeMulti();
    _close({ results: _multiResults });
    return;
  }
  _groupIndex = 0;
  _showMultiDamage();
}

/** The damage step for the next target that was hit. */
function _showMultiDamage() {
  const g = _currentGroup();
  _selectedTarget = g.p;
  _selectedTargetName = g.name;
  _selectedTargetId = g.p.id;
  _attackRoll = g.bestRoll;
  _atkCtx = g.ctx;
  _reactionDamage = g.reactionDamage;
  _showStep3();
}

/** The "next attack" statuses and dice bonuses the rolls used, spent once for the whole move. */
function _consumeMulti() {
  const seen = new Set();
  const consume = [];
  for (const g of _groups) {
    for (const c of g.ctx?.consume || []) {
      const key = `${c.holderId}:${c.statusId}`;
      if (!seen.has(key)) { seen.add(key); consume.push(c); }
    }
  }
  _damageBattleDice += _multiDamageBattleDice;
  _multiDamageBattleDice = 0;
  _consume({ consume });
}

/** The damage modifier added automatically on this damage step: the whole of it for one attack; for several, the
 * once-per-move part on the first target hit only, plus the "on each hit" part for every hit on this one. */
function _stepDamageModifier() {
  const g = _currentGroup();
  if (!g) return _damageModifier;
  return (_groupIndex === 0 ? _damageModifier - _perHitModifier : 0) + g.hits * _perHitModifier;
}

/** Between picking a target and showing the Attack Roll step (or, on a
 * guaranteed hit, the damage roll directly): opens a reaction window for the
 * 'targeted' family (see reaction-window.js/routes_combat.py's own module
 * docstring) anchored on the target just picked, and waits it out before
 * continuing -- an opponent reacting to being targeted (Noble Roar, Withdraw,
 * ...) needs to land BEFORE the attack roll is entered, since it changes the
 * numbers that roll gets compared against. No-ops (proceeds immediately)
 * when nobody's eligible -- the overwhelming majority of moves, so this
 * almost never actually shows anything.
 *
 * A `block_attack` effect (Protect, King's Shield, Shield Guardian, Quick
 * Guard -- see move-effects-schema.md's own section) can end the whole
 * attack right here: waitForReactionWindow resolves {blocked: true,
 * blockerName} when the reactor used one. That's usually the end of it --
 * this closes the popup with no attack roll, no damage, nothing left for
 * _resolveOneHit to do beyond logging it. EXCEPT when the attacker knows
 * Feint (`_feintMoveName`, see pickTarget's own param): offered a chance to
 * bypass the block right here (routes_combat.py's own _negate_reaction_block,
 * which checks the ATTACKER's own identity against the block record, not a
 * reaction-floor check -- Feint isn't "reacting" in the engine's sense, it's
 * a follow-up action after learning the outcome), and on success this
 * proceeds exactly as if `blocked` had been false all along. Only wired
 * here (pickTarget's own fresh-target flow), not pickTargetAgain's "hit
 * again?" continuation -- a multi-hit move's later hits against the same
 * target already had their one reaction opportunity on the first. */
/** The reaction wait's countdown, and who's deciding / reacting (reaction-window.js's reactionWaitHtml). */
function _showReactionWait(status) {
  if (!status.opened) return;
  const secs = Math.ceil(status.msLeft / 1000);
  _byId('targetPickerReactionWaitTimer').textContent = secs > 0 ? `${secs}s` : '';
  _byId('targetPickerReactionWaitDetail').innerHTML = reactionWaitHtml(status);
  _overlay.classList.toggle('rw-aside', reactingNow(status));
  _overlay.classList.add('popup-waiting'); // only waiting: the popups queued on this screen may open over it (popup-queue.js)
}

async function _afterTargetSelected(p, name) {
  _byId('targetPickerStep1').hidden = true;
  // The window opens now and stays open while the attack is rolled (_openPrep) -- no waiting before the roll.
  if (!(await _openPrep(p.id))) return;
  if (_skipsAttackRoll()) _autoHit(p, name);
  else _showStep2(p, name);
}

// --- Reactions while the attack is rolled (the user's call, 2026-11-13). Some reactions only work before an attack lands,
// so the 'targeted' window opens as soon as the target is picked and stays open through the attack roll and the damage
// roll. Someone reacting pauses the attack (the step steps aside for the reaction wait); once the reaction is over the
// attacker carries on -- back at the attack roll, their roll still filled in, since the reaction may have changed the
// numbers -- or cancels the attack if the reaction made it fail. A block (Protect...) ends it by itself, Feint aside. The
// attack only lands (Confirm Damage, or a miss) once everyone the window was offered to has answered or run out of time.

let _prep = null;        // the window held open for this attack (reaction-window.js openPreparationWindow), or null
let _prepToken = 0;      // which attack's window the callbacks belong to (an earlier one's are ignored)
let _prepPaused = null;  // while someone reacts: {step, title, release, settled}
let _prepSeen = 0;       // how many of the window's reactors the attacker has already carried on after
let _prepReacted = '';   // the "X reacted -- carry on or cancel" line, once someone has
let _prepDropping = null; // the previous window being closed (a new one can only open once it is)
let _prepStep = null;     // the step that was up when the attack last paused
let _prepResuming = false; // carrying on after a reaction (a popup that opened meanwhile is answered first)

const _STEP_IDS = ['targetPickerStep1', 'targetPickerStep2', 'targetPickerStep3'];
function _visibleStep() { return _STEP_IDS.find(id => !_byId(id).hidden) || null; }

/** Opens the window for the target just picked. False when the popup was closed (or another target picked) meanwhile. */
async function _openPrep(anchorId) {
  _endPrep();
  const token = ++_prepToken;
  await _prepDropping;
  const handle = await openPreparationWindow(anchorId, _attacker?.id, _moveName, (st) => {
    if (token === _prepToken) _onPrepChange(st);
  });
  if (token !== _prepToken || !_resolve) { handle?.abandon(); return false; }
  _prep = handle;
  _prepSeen = 0;
  _prepReacted = '';
  _renderPrepNote(null, null);
  return true;
}

/** Done with this attack's window (closed, landed, or another target picked): stop watching; it runs out on its own. */
function _endPrep() {
  _prepToken++;
  if (_prep) _prepDropping = _prep.abandon();
  _prep = null;
  _prepPaused?.release();
  _prepPaused = null;
  _prepReacted = '';
  _prepStep = null;
  const note = _byId('targetPickerPrepNote');
  if (note) { note.hidden = true; note.innerHTML = ''; }
}

function _nameOf(p) { return p && visibleToViewer(p, 'name') ? p.name : '???'; }

/** The line above the steps: who may still react while the attack is rolled, and -- once someone has -- what to do now. */
function _renderPrepNote(pr, session) {
  const note = _byId('targetPickerPrepNote');
  if (!note) return;
  const undecided = pr && session ? Object.entries(pr.eligible || {}).filter(([, e]) => !e.responded)
    .map(([id]) => { const p = session.participants?.[id]; const who = playerOf(p); return `${_nameOf(p)}${who ? ` (${who})` : ''}`; }) : [];
  const parts = [];
  if (_prepReacted) parts.push(_prepReacted);
  if (undecided.length) parts.push(`<div class="prep-may">⚡ May still react before this attack lands: ${undecided.join(', ')}</div>`);
  note.innerHTML = parts.join('');
  note.hidden = !parts.length;
}

/** A poll while the attack is being rolled. */
function _onPrepChange(st) {
  if (st.reacting) {
    if (!_prepPaused) _pausePrep();
    _showReactionWait({ opened: true, msLeft: null, pendingReaction: st.pendingReaction, session: st.session });
    return;
  }
  if (_prepPaused) { _resumePrep(st.session); return; }
  if (!_prepResuming) _renderPrepNote(st.pendingReaction, st.session);
}

/** Someone is reacting: the step that's up steps aside (what's typed in it stays) for the reaction wait. */
function _pausePrep() {
  const step = _visibleStep() || _prepStep; // (another reaction straight after the last one: the same step)
  _prepStep = step;
  let release;
  const over = new Promise((r) => { release = r; });
  // A wait on another screen: a popup queued on this one may open meanwhile (popup-queue.js), and is answered before
  // the attack carries on.
  _prepPaused = { step, title: _byId('targetPickerTitle').textContent, release, settled: whileWaitingOnOthers(over) };
  if (step) _byId(step).hidden = true;
  _byId('targetPickerPrepNote').hidden = true;
  _byId('targetPickerTitle').textContent = 'Reaction!';
  _byId('targetPickerReactionWaitText').textContent = 'The attack waits until the reaction is over…';
  _byId('targetPickerReactionWaitTimer').textContent = '';
  _byId('targetPickerReactionWait').hidden = false;
}

/** The reaction is over: a block ends the attack (Feint aside); anything else -- back to the rolls, to carry on or cancel. */
async function _resumePrep(session) {
  const paused = _prepPaused;
  _prepPaused = null;
  const token = _prepToken;
  _prepResuming = true;
  paused.release();
  try {
    await paused.settled;
    if (token !== _prepToken || !_resolve || _prepPaused) return; // (closed meanwhile, or someone else is reacting now)
    _byId('targetPickerReactionWait').hidden = true;
    _overlay.classList.remove('rw-aside', 'popup-waiting');
    _byId('targetPickerTitle').textContent = paused.title;
    await _afterReactions(_prep?.outcome() || { blocked: false, reactorIds: [] }, session, paused.step);
  } finally {
    _prepResuming = false;
  }
}

/** What the reactions did, acted on. True when the attack may go on as it stands; false when it was blocked (the popup
 * closed) or someone reacted since the attacker last carried on (back to the rolls, with a note). */
async function _afterReactions(out, session, step) {
  if (session) _refreshRecords(session);
  // A reaction that only softens the hit (Protect used again: half the damage drains VP) rides along to the damage step.
  if (out.multiplier) {
    _reactionDamage = { multiplier: out.multiplier, pool: out.pool || null };
    if (_isMulti() && _groups[0]) _groups[0].reactionDamage = _reactionDamage;
  }
  if (out.blocked) {
    if (!(await _blockedNow(out.blockerName))) return false;
  } else if ((out.reactorIds || []).length <= _prepSeen) {
    if (step) _byId(step).hidden = false;
    _renderPrepNote(null, null);
    return true;
  }
  _prepSeen = (out.reactorIds || []).length;
  const names = (out.reactorIds || []).map(id => _nameOf(session?.participants?.[id])).join(', ');
  _prepReacted = `<div class="prep-reacted">⚡ ${names || 'A reaction'} reacted. Check the attack against the numbers now and carry on -- or cancel it if the reaction made it fail.
    <button type="button" class="prep-cancel" data-prep-cancel>Cancel the attack</button></div>`;
  _backToRolls(step);
  _renderPrepNote(null, null);
  return false;
}

/** The latest records of the attacker and the targets: a reaction may have changed their statuses, AC, position... */
function _refreshRecords(session) {
  _session = session;
  const fresh = (p) => (p && session.participants?.[p.id]) || p;
  _attacker = fresh(_attacker);
  _selectedTarget = fresh(_selectedTarget);
  _slots.forEach((s) => { s.p = fresh(s.p); });
  _groups.forEach((g) => { g.p = fresh(g.p); });
}

/** Back to the attack roll with what was rolled still filled in (a guaranteed hit with nothing to roll for: the damage
 * step, its roll kept) -- the roll is checked again against the numbers as they are now. */
function _backToRolls(step) {
  if (_isMulti()) {
    const typed = [..._overlay.querySelectorAll('#targetPickerMultiRolls [data-slot]')].map((row) => row.querySelector('[data-slot-input]').value);
    const rolled = step === 'targetPickerStep3' ? (_groups[0]?.rolls || []).map(String) : typed;
    _multiResults = [];
    _damageQueue = [];
    _groupIndex = 0;
    _showMultiStep2();
    _overlay.querySelectorAll('#targetPickerMultiRolls [data-slot-input]').forEach((input, i) => { if (rolled[i] != null) input.value = rolled[i]; });
    _updateAttackTotal();
    return;
  }
  if (_skipsAttackRoll()) {
    const typed = _byId('targetPickerRollInput').value;
    _showStep3();
    _byId('targetPickerRollInput').value = typed;
    _updateRollTotal();
    return;
  }
  const typed = step === 'targetPickerStep3' ? (_attackRoll ?? '') : _byId('targetPickerAttackInput').value;
  _showStep2();
  _byId('targetPickerAttackInput').value = typed;
  _updateAttackTotal();
}

/** A reaction blocked the attack (Protect...). The attacker may bypass it with Feint -- true, carry on. Otherwise the
 * popup closes with the block (false). */
async function _blockedNow(blockerName) {
  if (_feintMoveName) {
    const useFeint = await showCombatConfirm(
      `${blockerName} blocked the attack. Use ${_feintMoveName} to bypass it and resolve the attack normally?`,
      { title: 'Blocked!', yesLabel: `Use ${_feintMoveName}`, noLabel: 'Accept the block' },
    );
    if (useFeint) {
      try {
        await CombatAPI.negateReactionBlock(_attacker.id);
        return true;
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' }); // the block itself still stands
      }
    }
  }
  _close(_isMulti()
    ? { results: _groups.map((g) => ({ targetId: g.p.id, blocked: true, blockerName })) }
    : { targetId: _selectedTargetId, blocked: true, blockerName });
  return false;
}

/** The attack is about to land (Confirm Damage, or a miss): waits out whoever may still react. True -- land it; false --
 * it was blocked, closed meanwhile, or someone reacted at the last moment (back to the rolls). */
async function _finishPrep() {
  const handle = _prep;
  if (!handle) return true;
  const token = _prepToken;
  const step = _visibleStep();
  let lastSession = null;
  const out = await handle.finish((status) => {
    if (!status.opened || token !== _prepToken) return;
    lastSession = status.session;
    if (step) _byId(step).hidden = true;
    _byId('targetPickerPrepNote').hidden = true;
    _byId('targetPickerReactionWaitText').textContent = 'Waiting for possible reactions before the attack lands…';
    _byId('targetPickerReactionWait').hidden = false;
    _showReactionWait(status);
  });
  if (token !== _prepToken || !_resolve) return false;
  _prep = null; // this attack's window is over: carrying on from here lands it
  _byId('targetPickerReactionWait').hidden = true;
  _overlay.classList.remove('rw-aside', 'popup-waiting');
  if (!lastSession && ((out.reactorIds || []).length > _prepSeen || out.blocked)) {
    try { const res = await CombatAPI.getState(); if (res?.status === 'success') lastSession = res.data; } catch { /* the records we have */ }
  }
  return _afterReactions(out, lastSession, step);
}

/** A guaranteed hit still gets the attack roll -- only to see whether it crits (any roll hits). The one exception is a
 * guaranteed crit (Laser Focus): nothing left to roll for. */
function _skipsAttackRoll() {
  // (several attacks always roll: Laser Focus only makes the first one a crit)
  return !_isMulti() && _guaranteedHit && !!guaranteedCritStatusId(_attacker);
}

/** Attack-roll step -- entered fresh from a target card, or returned to via
 * step 3's Back button (no args then, reusing the already-selected target). */
function _showStep2(p, name) {
  if (p) { _selectedTarget = p; _selectedTargetName = name; }
  _byId('targetPickerStep1').hidden = true;
  _byId('targetPickerStep2').hidden = false;
  _byId('targetPickerStep3').hidden = true;
  _byId('targetPickerTitle').textContent = 'Attack Roll';
  _byId('targetPickerSingleRoll').hidden = false;
  _byId('targetPickerMultiRolls').hidden = true;
  const chip = _byId('targetPickerRollTarget');
  chip.className = 'target-picker-roll-target';
  chip.innerHTML = `
    <div class="target-picker-portrait">${spriteMediaHtml(_selectedTarget.image, _selectedTargetName, '', '', { small: true })}</div>
    <div class="target-picker-roll-target-name">${_selectedTargetName}</div>`;
  _atkCtx = _buildAtkCtx(_selectedTarget);
  // Abilities that have to be called before this roll (Intimidate, Heavy Metal, Lightning Rod, Huge Power...).
  _byId('targetPickerRollNotes').innerHTML = _notesHtml(_atkCtx) + _remindersHtml(_selectedTarget);
  _diceBonusExtra = 0;
  _diceBonusConsume = [];
  _attackBattleDice = 0;
  _renderDiceRow();
  const mod = _effectiveAttackMod();
  _byId('targetPickerAttackModifierNote').textContent =
    mod ? ` (${mod >= 0 ? '+' : ''}${mod} modifier added automatically)` : '';
  // The app resolves the attack itself whenever the target's AC is on record (every
  // PvP participant, and any PvE stat-blocked one -- see routes_combat.py's own "no
  // reason to hide a PvP opponent's stats from the app itself" stance) -- the human
  // enters their roll, clicks Attack, and is told hit or miss; the AC number itself is
  // never shown (see _confirmAttack). Only a DM's freeform enemy with no AC on file at
  // all falls back to the human declaring it themselves, same two-button choice as
  // before. There's no reaction system yet to actually contest a resolved hit (see
  // combat-wip.js's own note on that) -- once one exists, it slots in between the roll
  // and the outcome, here.
  const acUnknown = _effectiveTargetAc() === null;
  _byId('targetPickerMiss').hidden = !acUnknown || _guaranteedHit;
  _byId('targetPickerHit').textContent = _guaranteedHit ? 'Roll for crit' : acUnknown ? 'Attack Hit' : 'Attack';
  if (_guaranteedHit) {
    _byId('targetPickerTitle').textContent = 'Crit Roll';
    _byId('targetPickerRollNotes').insertAdjacentHTML('afterbegin',
      `<div class="mode advantage">${_moveName || 'This move'} always hits -- roll only to see if it crits</div>`);
  }
  const input = _byId('targetPickerAttackInput');
  input.value = '';
  _updateAttackTotal();
  setTimeout(() => input.focus(), 50);
}

function _currentAttackRoll() {
  const raw = parseInt(_byId('targetPickerAttackInput').value, 10);
  return Number.isNaN(raw) ? null : raw;
}

/** The target's current AC (base + any live status delta, e.g. Crunch), or null when
 * none is on record at all (a DM's freeform PvE enemy) and the app has nothing to
 * resolve an attack against. Never shown to the human -- see _showStep2/_confirmAttack. */
function _effectiveTargetAc() {
  const base = _selectedTarget?.ac;
  if (!Number.isFinite(base)) return null;
  return base + (_atkCtx?.acDelta || 0);
}

function _updateAttackTotal() {
  if (_isMulti()) { _updateMultiTotals(); return; }
  const raw = _currentAttackRoll();
  const totalEl = _byId('targetPickerAttackTotal');
  if (raw === null) { totalEl.innerHTML = ''; return; }
  // No AC shown here on purpose, even though the app itself knows it and uses it to
  // resolve the attack -- see _showStep2/_confirmAttack.
  totalEl.innerHTML = `Total: <strong>${raw + _effectiveAttackMod()}</strong>`;
}

/** Only reachable when the target's AC is unknown and _showStep2 fell back to the
 * two-button choice (see its own comment) -- the human declares a miss themselves,
 * same as the app would have on a failed AC comparison. */
async function _confirmMiss() {
  commitMove(); // the attack was rolled -- the move is paid for now, hit or miss (move-commit.js)
  const attackRoll = _currentAttackRoll();
  const rollMode = _atkCtx?.mode || 'normal';
  const attackTotal = attackRoll === null ? null : attackRoll + _effectiveAttackMod();
  if (!(await _finishPrep())) return; // (a reaction at the last moment: the roll is checked again)
  _consume(_atkCtx);
  _close({ targetId: _selectedTargetId, hit: false, attackRoll, attackTotal, rollMode });
}

/** Attack button (or Enter) -- resolves the roll against the target's AC itself
 * (roll + modifiers >= AC, live status deltas included) when it's known, so the human
 * never has to declare Hit or Miss by hand; falls back to _confirmMiss's manual pair
 * when it isn't (see _showStep2). A miss closes the popup right away -- nothing left to
 * roll. A hit shows the damage-roll step immediately (so there's no waiting before the
 * next input is ready), with the attacker's regular sprite looping there while the
 * roll is entered -- the one-shot battle animation only plays once the damage roll is
 * actually confirmed (see _confirmDamageRoll/_playAnimation). */
let _rerollAsking = false; // a reroll question (reroll-check.js) is open -- a second press waits
async function _confirmAttack() {
  if (_isMulti()) { _confirmMultiAttack(); return; }
  const attackRoll = _currentAttackRoll();
  if (attackRoll === null || _rerollAsking) return;
  // Fortune's Favor (a Luck Point on a 1) / Reality Weaver (another creature's reaction): it may have to be rolled again.
  _rerollAsking = true;
  const again = await rerollCheck(_attacker, attackRoll, 'attack').finally(() => { _rerollAsking = false; });
  if (again) {
    const input = _byId('targetPickerAttackInput');
    input.value = '';
    _byId('targetPickerAttackTotal').innerHTML = `🎲 ${again}`;
    input.focus();
    return;
  }
  commitMove(); // the attack was rolled -- the move is paid for now, hit or miss (move-commit.js)
  _attackRoll = attackRoll;
  const targetAc = _effectiveTargetAc();
  // A guaranteed hit can't miss -- the roll only decides a crit (_resolveOneHit).
  if (!_guaranteedHit && targetAc !== null && attackRoll + _effectiveAttackMod() < targetAc) {
    _confirmMiss();
    return;
  }
  if (_noDamage) { _confirmNoDamageHit(targetAc); return; }
  _showStep3();
}

/** A move that rolls to hit but deals no damage (Will-O-Wisp, Trick, String Shot...): a hit ends the popup here -- its
 * effects come next (combat-wip.js). With the target's AC unknown on this screen, the roller says whether it hit. */
async function _confirmNoDamageHit(targetAc) {
  const attackTotal = _attackRoll + _effectiveAttackMod();
  if (targetAc === null && !_guaranteedHit) {
    const hit = await showCombatConfirm(`Attack roll total: ${attackTotal}. Did it hit ${_selectedTargetName || 'the target'}?`, { title: _moveName, yesLabel: 'Hit', noLabel: 'Miss' });
    if (!hit) { _confirmMiss(); return; }
  }
  if (!(await _finishPrep())) return; // (a reaction at the last moment: the roll is checked again)
  _consume(_atkCtx);
  _close({ targetId: _selectedTargetId, hit: true, rawRoll: 0, attackRoll: _attackRoll, attackTotal, rollMode: _atkCtx?.mode || 'normal' });
}

/** Damage step's Back button. Called with no arguments on purpose -- wiring
 * _showStep2 straight to the click listener passed it the click event as its
 * target. A guaranteed hit has no attack-roll step to return to, so it goes
 * back to target selection instead. */
function _backFromDamage() {
  if (_isMulti()) { _showMultiStep2(); return; } // (only offered on the first target's damage -- see _showStep3)
  if (_skipsAttackRoll()) _showStep1();
  else _showStep2();
}

/** guaranteed_hit moves: no attack roll, the hit is automatic. Goes straight
 * to the damage step for the given target (see _showStep3 for what shows
 * there while the roll is being entered). */
function _autoHit(p, name) {
  _attackRoll = null;
  _atkCtx = null; // nothing is rolled, so no roll modifiers apply
  _diceBonusExtra = 0; // no attack-roll step to offer a dice bonus on -- clear any stale value
  _diceBonusConsume = [];
  _attackBattleDice = 0;
  _selectedTarget = p;
  _selectedTargetName = name;
  _showStep3();
}

/** Plays the attacker's one-shot battle animation over the damage step's media
 * area, replacing the looping idle sprite _showStep3 put there -- called only
 * once the damage roll is actually confirmed (see _confirmDamageRoll), so it's
 * the last thing the player sees before the popup closes, not something
 * competing for their attention while they're still entering a roll. No-ops
 * (leaves the idle sprite as the last thing shown) when the species has no
 * registered battle animation. */
async function _playAnimation() {
  if (!_speciesName) return;
  if (deferAnimation(_speciesName)) return; // the shared battle plays it once the hit's reactions are over
  const url = await getBattleAnimationUrl(_speciesName);
  if (!url) return;
  const media = _byId('targetPickerAnimMedia');
  if (!media) return;
  const video = document.createElement('video');
  video.src = url;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  media.innerHTML = '';
  media.appendChild(video);
  await new Promise((resolve) => {
    if (video.readyState >= 3) { resolve(); return; }
    video.addEventListener('canplay', resolve, { once: true });
    video.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, 3000);
  });
  announceAnimation(_speciesName); // the display screen plays it now too
  try { await video.play(); } catch { return; }
  await new Promise((resolve) => {
    video.addEventListener('ended', resolve, { once: true });
    video.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, 8000);
  });
}

/** Avalanche/Payback's own "did the target damage me [this round]" --
 * scans the snapshot taken at pickTarget's own start (see `_log`/`_round`'s
 * own declaration for why this is a snapshot, not a live read) for a
 * 'damage' entry the CURRENTLY SELECTED target dealt against this attacker
 * this round. false with no attacker/target selected yet, or on
 * pickTargetAgain's own flow (empty `_log`, never reached by either move
 * anyway). */
/** Assurance: the target already took damage this round, from anyone. */
function _targetDamagedThisRound() {
  if (!_selectedTarget) return false;
  return _log.some((e) => e.type === 'damage' && e.targetId === _selectedTarget.id && e.round === _round);
}

/** Beat Up: the attacker's allies (not the attacker) standing next to the target on the map, at most 4. */
function _adjacentAlliesOfAttacker() {
  const tokens = _session?.board?.tokens || {};
  const t = _selectedTarget && tokens[_selectedTarget.id];
  if (!_attacker || !t) return 0;
  const pvp = _session.battleType === 'pvp';
  let n = 0;
  for (const [id, p] of Object.entries(_session.participants || {})) {
    if (id === _attacker.id || id === _selectedTarget.id || p.status !== 'participating' || !tokens[id]) continue;
    const ally = p.side === _attacker.side && (!pvp || (p.owner || '') === (_attacker.owner || ''));
    if (ally && Math.max(Math.abs(tokens[id].col - t.col), Math.abs(tokens[id].row - t.row)) <= 1) n++;
  }
  return Math.min(4, n);
}

function _targetDamagedMeThisRound() {
  if (!_attacker || !_selectedTarget) return false;
  return _log.some((e) => e.type === 'damage' && e.actorId === _selectedTarget.id && e.targetId === _attacker.id && e.round === _round);
}

function _showStep3() {
  _byId('targetPickerStep1').hidden = true; // only visible here on the guaranteed-hit path
  _byId('targetPickerStep2').hidden = true;
  _byId('targetPickerStep3').hidden = false;
  _byId('targetPickerTitle').textContent = 'Damage Roll';
  _byId('targetPickerDamageTarget').innerHTML = `
    <div class="target-picker-portrait">${spriteMediaHtml(_selectedTarget.image, _selectedTargetName, '', '', { small: true })}</div>
    <div class="target-picker-roll-target-name">${_selectedTargetName}</div>`;
  // The attacker's own regular (looping) sprite -- not the one-shot battle-animation
  // clip, which only plays once the roll is confirmed (see _playAnimation/
  // _confirmDamageRoll). _attacker is populated by both pickTarget and
  // pickTargetAgain's callers, so this is available on every path that reaches here.
  _byId('targetPickerAnimMedia').innerHTML =
    spriteMediaHtml(_attacker?.image, _attacker?.name || 'Attacker');

  // Target-conditional damage_note effects (see move-effects-schema.md) --
  // now that a target is actually known, unlike the self-conditional half
  // shown at move-popup time. diceMultiplier/diceOverride are a reminder
  // only (this popup never had a base-dice display to begin with, unlike
  // the move-popup's own diceOverride hook) -- flatBonus DOES change the
  // total, folded in below same as _damageModifier.
  const { diceMultiplier, diceOverride, flatBonus, advantage, extraDiceCount, note } =
    targetDamageNoteResult(_damageNotes, { attacker: _attacker, target: _selectedTarget, moveModValue: _moveModValue, nextTierDice: _nextTierDice, attackRoll: _attackRoll, targetDamagedMeThisRound: _targetDamagedMeThisRound(), targetDamagedThisRound: _targetDamagedThisRound(), adjacentAllies: _adjacentAlliesOfAttacker(), moveAbilities: _moveAbilityResolver(_moveName) });
  _baseTargetFlat = flatBonus;
  const noteEl = _byId('targetPickerDamageNote');
  const noteParts = [];
  if (diceOverride && _damageDice) {
    // Electro Ball's own "next tier" swap -- an absolute replacement dice
    // string, not a multiple of the current one (multiplyDiceString would
    // give the wrong number here, see targetDamageNoteResult's own comment).
    noteParts.push(`<div class="note">Roll ${diceOverride} instead of ${_damageDice}${note ? ` — ${note}` : ''}</div>`);
  } else if (diceMultiplier > 1 && _damageDice) {
    noteParts.push(`<div class="note">Roll ${multiplyDiceString(_damageDice, diceMultiplier)} instead of ${_damageDice}${note ? ` — ${note}` : ''}</div>`);
  } else if (extraDiceCount > 0 && _damageDice) {
    // Punishment's own "+1d10 damage for each effect" -- real extra dice,
    // not a flat number (see addDiceString's own docstring).
    noteParts.push(`<div class="note">Roll ${addDiceString(_damageDice, extraDiceCount)} instead of ${_damageDice}${note ? ` — ${note}` : ''}</div>`);
  }
  if (advantage) {
    noteParts.push(`<div class="mode advantage">Advantage: roll damage twice, take the higher${note ? ` — ${note}` : ''}</div>`);
  }
  // A note that rides on a flat bonus alone (Foul Play's "uses the TARGET's MOVE modifier", Wring Out's doubling) had no branch above
  // and was computed then silently dropped -- show it whenever one of the branches above hasn't already.
  const noteShownAbove = (diceOverride && _damageDice) || (diceMultiplier > 1 && _damageDice) || (extraDiceCount > 0 && _damageDice) || advantage;
  if (note && !noteShownAbove) noteParts.push(`<div class="note">${note}</div>`);
  if (_presetRoll != null) {
    noteParts.push(`<div class="note">Pre-filled with ${_presetRoll} -- not rolled, edit it if it's wrong</div>`);
  }
  noteEl.innerHTML = noteParts.join('');
  // Which dice to roll, the target's own notes included (Electro Ball's tier swap, Hex's doubled dice...).
  const hitDice = !_damageDice ? ''
    : diceOverride ? diceOverride
    : diceMultiplier > 1 ? multiplyDiceString(_damageDice, diceMultiplier)
    : extraDiceCount > 0 ? addDiceString(_damageDice, extraDiceCount)
    : _damageDice;
  // Several attacks: the hits on this target rolled together -- 2 hits of 1d4 is 2d4.
  const group = _currentGroup();
  const hits = group ? group.hits : 1;
  let rollDice = hitDice;
  if (hits > 1 && hitDice) {
    const together = multiplyDiceString(hitDice, hits);
    rollDice = together !== hitDice ? together : `${hits} × (${hitDice})`;
  }
  _byId('targetPickerDiceText').innerHTML = rollDice ? `: <strong>${rollDice}</strong>` : '';
  // A critical hit (the user's rule, 2026-10-15): the move's dice count at their maximum, on top of the roll and the
  // modifier -- Hyper Fang's 2d6 rolled 5 with +6 does 5 + 6 + 12. The target's Battle Armor & co. cancel the extra.
  // With several attacks, only the ones that crit: one die-set at full for each.
  if (group) {
    const n = group.crits;
    _critBonus = n && hitDice ? n * _maxOfDice(hitDice) : 0;
    if (n) {
      noteEl.insertAdjacentHTML('afterbegin', `<div class="mode advantage">💥 ${n === 1 ? 'A critical hit' : `${n} critical hits`}! ${n === 1 ? 'Its' : 'Their'} dice count at full (${n} × ${hitDice} = ${_critBonus}) on top of your roll -- +${_critBonus} added automatically</div>`);
    } else if (group.critBlockedBy) {
      noteEl.insertAdjacentHTML('afterbegin', `<div class="note">Critical hit -- but ${group.critBlockedBy}: no extra damage, roll the normal dice</div>`);
    }
    noteEl.insertAdjacentHTML('afterbegin', `<div class="note"><strong>${group.hits} of ${group.rolls.length}</strong> ${group.rolls.length === 1 ? 'attack' : 'attacks'} hit ${_selectedTargetName}${group.hits > 1 ? ' -- roll their damage together' : ''}</div>`);
  } else {
    const critInfo = _critResolver(_moveName, _attacker?.id, _attackRoll, _selectedTargetId) || {};
    _critBonus = critInfo.crit && !critInfo.blockedBy && rollDice ? _maxOfDice(rollDice) : 0;
    if (critInfo.crit) {
      noteEl.insertAdjacentHTML('afterbegin', critInfo.blockedBy
        ? `<div class="note">Critical hit -- but ${critInfo.blockedBy}: no extra damage, roll the normal dice</div>`
        : `<div class="mode advantage">💥 Critical hit! The dice count at full (${rollDice} = ${_critBonus}) on top of your roll${_critBonus ? ` -- +${_critBonus} added automatically` : ''}</div>`);
    }
  }
  _baseTargetFlat += _critBonus;
  // Several attacks: back to the rolls only from the first target's damage (a later one's are already in).
  if (_isMulti()) _byId('targetPickerBackToAttack').style.display = _groupIndex === 0 ? '' : 'none';

  _damageDiceExtra = 0;
  _damageBattleDice = 0;
  _renderDamageDiceRow();
  const input = _byId('targetPickerRollInput');
  input.value = _presetRoll != null ? _presetRoll : '';
  // Blaze / Torrent... -- their extra dice in a field of their own (ability-dice-inputs.js). Not on a pre-filled amount.
  // (once per move: on the first target's damage only)
  renderAbilityDiceInputs(_byId('targetPickerAbilityDice'), _presetRoll != null || (_isMulti() && _groupIndex > 0) ? [] : _abilityDice,
    { labelClass: 'target-picker-roll-label', inputClass: 'target-picker-roll-input', onInput: _updateRollTotal, onEnter: _confirmDamageRoll });

  // Abilities against THIS target (ability-mods.js): drawn now, then again once the server says how effective the hit
  // is (type-preview: the chart plus live type changes and abilities) -- super-effective conditions need that.
  const row = _moveRowResolver(_moveName);
  const moveType = row ? moveAbilityMods(_attacker, row).type : '';
  _renderAbilityDamage(row, moveType, null);
  const token = ++_typePreviewToken;
  if (row && _attacker?.id && _selectedTargetId) {
    CombatAPI.typePreview(_attacker.id, _selectedTargetId, moveType, _moveName)
      .then((res) => {
        if (token === _typePreviewToken && !_byId('targetPickerStep3').hidden) {
          _renderAbilityDamage(row, moveType, res?.data?.multiplier ?? null);
        }
      })
      .catch(() => {}); // no answer -- the step works without it, just without the super-effective lines
  }
  _byId('targetPickerConfirmRoll').disabled = false;
  setTimeout(() => input.focus(), 50);
}

// The damage step's own flat bonus from the move's target-conditional notes (Crush Grip); the attacker's ability adds
// on top (_renderAbilityDamage). _typePreviewToken drops a type-preview answer that arrives after the step moved on.
let _baseTargetFlat = 0;
let _reactionDamage = null; // {multiplier, pool} from the target's reaction (_afterTargetSelected)
let _typePreviewToken = 0;

/** The ability/type lines of the damage step and the flat damage they add: how effective the hit is (once known), the
 * attacker's ability against this target (Merciless, Rivalry, Neuroforce on a super-effective hit...) and the
 * defender's crit/reroll rules (Battle Armor, Paper Thin, Prism Armor). */
function _renderAbilityDamage(row, moveType, typeMultiplier) {
  const ab = row
    ? targetAbilityDamage(_attacker, _selectedTarget, row, { type: moveType, melee: isMeleeMoveRow(row), typeMultiplier })
    : { flat: 0, notes: [] };
  _targetFlatBonus = _baseTargetFlat + ab.flat;
  const lines = [];
  if (typeMultiplier != null && typeMultiplier !== 1) {
    const text = typeMultiplier === 0 ? 'No effect (×0)' : typeMultiplier > 1 ? `Super effective (×${typeMultiplier})` : 'Not very effective (×½)';
    lines.push(`<div class="mode ${typeMultiplier > 1 ? 'advantage' : 'disadvantage'}">${text}</div>`);
  }
  ab.notes.forEach(n => lines.push(`<div class="note">${n}</div>`));
  _byId('targetPickerAbilityNote').innerHTML = lines.join('');
  const totalMod = _stepDamageModifier() + _targetFlatBonus;
  _byId('targetPickerModifierNote').textContent =
    totalMod ? ` (${totalMod >= 0 ? '+' : ''}${totalMod} modifier added automatically)` : '';
  _updateRollTotal();
}

function _updateRollTotal() {
  const raw = parseInt(_byId('targetPickerRollInput').value, 10);
  const totalEl = _byId('targetPickerRollTotal');
  const ability = abilityDiceSum(_byId('targetPickerAbilityDice'));
  totalEl.innerHTML = Number.isNaN(raw) ? ''
    : `Total: <strong>${raw + _stepDamageModifier() + _targetFlatBonus + _damageDiceExtra + (ability || 0)}</strong>${Number.isNaN(ability) ? ' (+ the ability roll below)' : ''}`;
}

/** Confirm Damage -- plays the one-shot attack animation (see _playAnimation)
 * before closing, so it's the last thing shown, then closes. Disables the
 * button first (re-entrancy guard: a second click landing mid-animation would
 * otherwise both replay the animation and double-consume any "next roll"
 * status) -- no need to re-enable it after, _showStep3 already does that
 * fresh for the next time this step is reached. */
async function _confirmDamageRoll() {
  const raw = parseInt(_byId('targetPickerRollInput').value, 10);
  if (Number.isNaN(raw)) return;
  const abilityRoll = abilityDiceSum(_byId('targetPickerAbilityDice'));
  if (Number.isNaN(abilityRoll)) {
    _overlay.querySelector('#targetPickerAbilityDice [data-ability-dice]:placeholder-shown')?.focus();
    return;
  }
  const btn = _byId('targetPickerConfirmRoll');
  if (btn.disabled) return;
  btn.disabled = true;
  commitMove(); // a guaranteed hit has no attack roll -- the damage roll is what pays for it
  const group = _currentGroup();
  if (group) {
    // Several attacks: this target's hits, with the whole modifier already in (modifierIncluded -- the once-per-move
    // part only went on the first target's), then the next target hit, or done.
    _multiResults.push({
      targetId: group.p.id, hit: true, modifierIncluded: true,
      rawRoll: raw + _stepDamageModifier() + _targetFlatBonus + _damageDiceExtra + abilityRoll,
      attackRoll: group.bestRoll, attackTotal: group.bestRoll + _groupAttackMod(group), rollMode: group.ctx?.mode || 'normal',
      crit: group.anyCrit, hits: group.hits, attacks: group.rolls.length, rolls: group.said,
      ...(group.reactionDamage ? { reactionMultiplier: group.reactionDamage.multiplier, reactionPool: group.reactionDamage.pool } : {}),
    });
    if (_groupIndex + 1 < _damageQueue.length) {
      _groupIndex++;
      _multiDamageBattleDice += _damageBattleDice; // (the next damage step starts its own count)
      _showMultiDamage();
      return;
    }
    if (!(await _finishPrep())) { btn.disabled = false; return; } // (a reaction at the last moment: back to the rolls)
    // (a reaction that softened the hit while it was rolled)
    const last = _multiResults[_multiResults.length - 1];
    if (last && group.reactionDamage && !last.reactionMultiplier) Object.assign(last, { reactionMultiplier: group.reactionDamage.multiplier, reactionPool: group.reactionDamage.pool });
    _consumeMulti();
    await _playAnimation();
    _close({ results: _multiResults });
    return;
  }
  const result = {
    // _targetFlatBonus (Crush Grip's own "+proficiency if target above 50%
    // HP", see _showStep3) folded straight into rawRoll -- the caller
    // (combat-wip.js's _resolveOneHit) already adds its own damageModifier
    // on top of whatever rawRoll it's given, same as it always has, so
    // this needs no changes there to land correctly.
    // _damageDiceExtra: Battle Dice added on this step (_renderDamageDiceRow); abilityRoll: Blaze's own dice.
    targetId: _selectedTargetId, hit: true, rawRoll: raw + _targetFlatBonus + _damageDiceExtra + abilityRoll,
    attackRoll: _attackRoll, attackTotal: _attackRoll === null ? null : _attackRoll + _effectiveAttackMod(),
    rollMode: _atkCtx?.mode || 'normal',
  };
  if (!(await _finishPrep())) { btn.disabled = false; return; } // (a reaction at the last moment: back to the rolls)
  if (_reactionDamage) Object.assign(result, { reactionMultiplier: _reactionDamage.multiplier, reactionPool: _reactionDamage.pool });
  _consume(_atkCtx);
  await _playAnimation();
  _close(result);
}

function _cardHtml(p) {
  const name = visibleToViewer(p, 'name') ? p.name : '???';
  const hpPct = p.maxHP > 0 ? Math.max(0, Math.min(100, (p.currentHP / p.maxHP) * 100)) : 0;
  const vpPct = p.maxVP > 0 ? Math.max(0, Math.min(100, (p.currentVP / p.maxVP) * 100)) : 0;
  // The DM's creature: its bars only when the DM shows them (hpBar / vpBar).
  const bar = (key, pct) => (visibleToViewer(p, `${key}Bar`)
    ? `<div class="target-picker-bar ${key}"><div class="target-picker-bar-fill" style="width:${pct}%"></div></div>` : '');
  return `
    <button type="button" class="target-picker-card" data-target-id="${p.id}">
      <div class="target-picker-portrait">${spriteMediaHtml(p.image, name, '', '', { small: true })}</div>
      <div class="target-picker-name">${name}</div>
      ${bar('hp', hpPct)}
      ${bar('vp', vpPct)}
    </button>`;
}

/**
 * Shows the combined target/attack-roll/damage-roll popup: pick who it hits,
 * then enter an attack roll (modifier added automatically, shown live). The
 * app itself resolves Hit or Miss from there (roll + modifiers vs. the
 * target's AC, live status deltas included) -- the AC number is never shown,
 * only the outcome, same as the user's own described flow (enter a roll,
 * click Attack, get told hit or miss; a reaction system will eventually slot
 * in between those two steps, once one exists -- see combat-wip.js). Falls
 * back to a human declaring Hit/Miss themselves (see _confirmMiss) only when
 * the target's AC isn't known at all (a DM's freeform PvE enemy). A Miss
 * resolves immediately (the move's VP cost was already spent before this
 * popup ever opened, so there's nothing left to do). A Hit moves on to a
 * damage roll (the attacker's regular sprite loops there; a one-shot battle
 * animation, if any, plays once the roll is confirmed), which resolves the
 * promise once confirmed. Resolves to {targetId, hit:false},
 * {targetId, hit:true, rawRoll, attackRoll, attackTotal}, or null if the
 * player picked "No Target" / closed the popup / there's no active session
 * to target into. attackRoll is the natural d20 that was typed in (also on a
 * miss; null on a guaranteed hit), attackTotal that plus the attack modifier
 * and any live attack-roll status.
 * The popup also shows what live statuses do to this roll (advantage/disadvantage,
 * attack-roll and target-AC changes -- `attacker` gives pickTargetAgain the
 * attacker's record; pickTarget reads it from the session) and uses up any
 * "next attack" effect once the roll is confirmed; rollMode reports the net mode. Safe to await unconditionally --
 * it resolves to null with no popup shown when there's nothing to target.
 *
 * guaranteedHit (moves tagged guaranteed_hit): the Attack Roll step is
 * skipped -- picking a target counts as a hit and goes straight to the
 * damage roll. The result shape is unchanged. No attack roll is entered, so
 * there's nothing to crit on either.
 *
 * The attacker is never offered as a target card -- the "No Target
 * (self-only move)" button already covers "this doesn't hit anyone else",
 * so a separate self-card would just be the same choice twice.
 *
 * `attacks` > 1 (Bubble, Double Hit -- see the module's _attackCount): every attack rolled in one step, the hits on a
 * target in one damage entry. Resolves to {results: [...]} then -- one entry per creature targeted, each shaped as above
 * ({targetId, blocked} / {targetId, hit:false, ...} / {targetId, hit:true, rawRoll, modifierIncluded: true, crit, hits,
 * attacks, ...}) -- or null if closed before anything was rolled. `splitTargets`, `guaranteedAttacks` and
 * `perHitModifier` as described there.
 */
async function pickTarget(attackerId, { attackModifier = 0, damageModifier = 0, speciesName = '', guaranteedHit = false, moveName = '', damageDice = '', damageNotes = [], moveModValue = 0, nextTierDice = null, presetRoll = null, feintMoveName = '', abilityDice = [], attacks = 1, splitTargets = false, guaranteedAttacks = null, perHitModifier = 0, noDamage = false } = {}) {
  const result = await CombatAPI.getState();
  const session = result.status === 'success' ? result.data : null;
  if (!session || !session.active) return null;

  // Only who's in the fight: a Pokemon switched out (or a hidden DM creature) is 'spectating' -- playtest 2026-12-02,
  // Caredevil was offered Toxiclaw, which Joey had just called back
  const participants = filterTargetable(Object.values(session.participants).filter(p => p.id !== attackerId && p.status === 'participating'), moveName, session, attackerId);
  if (!participants.length) return null;

  _ensureDom();
  _attacker = session.participants[attackerId] || null;
  _log = session.log || [];
  _round = session.round || 0;
  _session = session;
  _attackModifier = attackModifier;
  _damageModifier = damageModifier;
  _speciesName = speciesName;
  _guaranteedHit = guaranteedHit;
  _moveName = moveName;
  _damageDice = damageDice;
  _noDamage = !!noDamage;
  _abilityDice = abilityDice || [];
  _damageNotes = damageNotes;
  _moveModValue = moveModValue;
  _nextTierDice = nextTierDice;
  _presetRoll = presetRoll;
  _forcedRollMode = null;
  _forcedRollNote = '';
  _feintMoveName = feintMoveName;
  _targetFlatBonus = 0;
  _reactionDamage = null;
  _attackCount = Math.max(1, Math.floor(Number(attacks)) || 1);
  _splitTargets = _attackCount > 1 && !!splitTargets;
  _guaranteedAttacks = guaranteedAttacks == null ? (guaranteedHit ? _attackCount : 0) : Math.min(_attackCount, guaranteedAttacks);
  _perHitModifier = _attackCount > 1 ? perHitModifier : 0;
  _multiDamageBattleDice = 0;
  _byId('targetPickerAnimMedia').innerHTML = '';
  _byId('targetPickerBack').style.display = '';
  _byId('targetPickerBackToAttack').style.display = '';
  _showStep1();
  const grid = _byId('targetPickerGrid');
  grid.innerHTML = participants.map(p => _cardHtml(p)).join('');
  markOutOfRange(grid, participants); // beyond the move's reach or behind full cover: greyed out, not pickable
  // ...or picked on the battle map instead, when there is one (map-target-picker.js)
  _targetList = participants;
  _byId('targetPickerMapBtn').hidden = !canPickOnMap(session, participants.map(p => p.id));
  grid.querySelectorAll('[data-target-id]').forEach(card => {
    card.addEventListener('click', () => {
      const p = session.participants[card.dataset.targetId];
      _onTargetCard(card, p, visibleToViewer(p, 'name') ? p.name : '???');
    });
  });

  _overlay.style.display = 'flex';
  return new Promise((resolve) => { _resolve = resolve; });
}

/**
 * The multi_hit_same_target counterpart to pickTarget -- resumes the flow
 * directly at the Attack Roll step against an ALREADY-known target,
 * skipping target selection entirely (see combat-wip.js's
 * _handleDamageResolved "hit again?" loop for Fury Attack/Rock Blast-style
 * moves, which are always locked to whoever the first hit landed on -- no
 * re-picking). Also reused for one target of a multi_hit_aoe move (see
 * combat-wip.js's _handleMultiHitAoe), where the target was already fixed
 * by the AoE target-selection step, not this popup. Same resolve shape as
 * pickTarget: {targetId, hit:false}, {targetId, hit:true, rawRoll}, or
 * null if closed. With guaranteedHit (see pickTarget) it opens directly at
 * the damage roll instead, with no step to go back to.
 */
async function pickTargetAgain(target, targetName, { attackModifier = 0, damageModifier = 0, speciesName = '', guaranteedHit = false, attacker = null, moveName = '', damageDice = '', damageNotes = [], moveModValue = 0, nextTierDice = null, presetRoll = null, forcedRollMode = null, forcedRollNote = '', abilityDice = [] } = {}) {
  _ensureDom();
  _attacker = attacker;
  _attackModifier = attackModifier;
  _damageModifier = damageModifier;
  _speciesName = speciesName;
  _guaranteedHit = guaranteedHit;
  _moveName = moveName;
  _damageDice = damageDice;
  _noDamage = false;
  _abilityDice = abilityDice || [];
  _damageNotes = damageNotes;
  _moveModValue = moveModValue;
  _nextTierDice = nextTierDice;
  _presetRoll = presetRoll;
  _forcedRollMode = forcedRollMode;
  _forcedRollNote = forcedRollNote;
  _feintMoveName = ''; // never reaches _afterTargetSelected from here -- see this function's own header
  _targetFlatBonus = 0;
  _attackCount = 1; // (one attack at a time here)
  _splitTargets = false;
  _guaranteedAttacks = 0;
  _perHitModifier = 0;
  _byId('targetPickerAnimMedia').innerHTML = '';
  _selectedTargetId = target.id;
  _byId('targetPickerBack').style.display = 'none';
  _byId('targetPickerBackToAttack').style.display = _skipsAttackRoll() ? 'none' : '';
  _byId('targetPickerStep1').hidden = true;
  _byId('targetPickerStep2').hidden = true;
  _byId('targetPickerStep3').hidden = true;
  _overlay.style.display = 'flex';
  const result = new Promise((resolve) => { _resolve = resolve; });
  _afterTargetSelected(target, targetName);
  return result;
}

return { pickTarget, pickTargetAgain, busy: () => !!_resolve };
}

const _pickers = [];
let _lastPicker = null;

/** An idle picker -- the one used last when it's free (pickTargetAgain carries on where it left off), else any free
 * one, else a new one (a reaction's attack while another attack's popup waits). */
function _idlePicker() {
  const picker = (_lastPicker && !_lastPicker.busy() && _lastPicker) || _pickers.find(x => !x.busy()) || _pickers[_pickers.push(_createPicker()) - 1];
  _lastPicker = picker;
  return picker;
}

/** See the factory's pickTarget. */
export function pickTarget(attackerId, opts) { return _idlePicker().pickTarget(attackerId, opts); }

/** See the factory's pickTargetAgain. */
export function pickTargetAgain(target, targetName, opts) { return _idlePicker().pickTargetAgain(target, targetName, opts); }
