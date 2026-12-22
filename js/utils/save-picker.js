// Reusable "pick a target, show the Move DC, declare Save Success/Fail"
// popup for moves tagged TRIGGER SAVING THROW in the user's own move
// categorization (see combat.js's moveCategoriesFor). Mirrors
// target-picker.js's structure closely (same base .combat-popup-* styles,
// same self-contained-styles approach, same "the app shows the numbers, a
// human compares them and declares the outcome" philosophy already used for
// Attack Hit/Miss) but for a fundamentally different roll: here the TARGET
// rolls against the ATTACKER's Move DC, not the attacker rolling against the
// target's AC, so there's no attack-roll step at all.
//
// Deliberately single-target only for now -- of the moves categorized so
// far, the overwhelming majority (13 of 15 in Bug/Cosmic/Dark) are
// single-target saves; the couple of AoE saves (e.g. Judgment) can still be
// run through this once per target, just not in one pass. Extending this to
// a real "everyone in range" flow is future work, not a blocker for the
// single-target case working now.
import { CombatAPI } from '../api.js';
import { spriteMediaHtml } from './sprite-media.js';
import { visibleToViewer } from './combat-visibility.js';
import { getBattleAnimationUrl, announceAnimation, deferAnimation } from './battle-animation.js';
import { filterTargetable, markOutOfRange } from './targetability.js';
import { saveModifierFor, saveRollContext, rollModeText, diceBonusOptionsFor, saveAutoFails } from './move-effects.js';
import { battleDieButtonHtml, spendBattleDie } from './battle-dice.js';
import { renderAbilityDiceInputs, abilityDiceSum } from './ability-dice-inputs.js';
import { noDamageOnPassedSave, saveAutoPasses, saveModifierOverride } from './ability-mods.js';
import { commitMove } from './move-commit.js';
import { rerollCheck } from './reroll-check.js';

function _injectStyles() {
  if (document.getElementById('save-picker-styles')) return;
  const style = document.createElement('style');
  style.id = 'save-picker-styles';
  style.textContent = `
    .combat-popup-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.75); z-index: 1000; justify-content: center; align-items: center; backdrop-filter: blur(3px); }
    .combat-popup-content { background: #1e1e34; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; max-width: 560px; width: 92%; max-height: 85vh; overflow-y: auto; position: relative; box-shadow: 0 10px 40px rgba(0,0,0,0.6); color: #e0e0e0; }
    .combat-move-popup-header { padding: 1.1rem 1.2rem; border-radius: 16px 16px 0 0; border-bottom: 2px solid rgba(0,0,0,0.3); display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; position: relative; background: rgba(255,255,255,0.05); }
    .combat-move-popup-header h2 { margin: 0; font-size: 1.4rem; font-weight: 900; text-transform: uppercase; }
    .combat-popup-close { position: absolute; top: 0.8rem; right: 0.8rem; background: rgba(0,0,0,0.3); border: none; border-radius: 50%; width: 32px; height: 32px; font-size: 1.2rem; font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; color: inherit; }
    .combat-move-popup-body { padding: 1rem 1.2rem; }
    .combat-use-move-btn { width: 100%; padding: 0.75rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 8px; font-size: 1rem; font-weight: 700; cursor: pointer; }
    .save-picker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 0.6rem; margin-top: 0.5rem; }
    .save-picker-card {
      background: rgba(255,255,255,0.06); border: 2px solid transparent; border-radius: 10px;
      padding: 0.6rem; text-align: center; cursor: pointer; color: inherit; font: inherit;
    }
    .save-picker-card:hover, .save-picker-card:focus-visible { border-color: #FFD700; background: rgba(255,215,0,0.08); }
    .save-picker-portrait { width: 56px; height: 56px; margin: 0 auto 0.3rem; }
    .save-picker-portrait img, .save-picker-portrait video { width: 100%; height: 100%; object-fit: contain; }
    .save-picker-name { font-size: 0.82rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .save-picker-empty { text-align: center; color: #a0a0c0; padding: 1rem; }
    .save-picker-skip { width: 100%; margin-top: 0.9rem; }
    .save-picker-dc-target {
      display: flex; align-items: center; gap: 0.7rem; background: rgba(255,255,255,0.05);
      border-radius: 10px; padding: 0.6rem; margin-bottom: 1rem;
    }
    .save-picker-dc-target .save-picker-portrait { width: 48px; height: 48px; margin: 0; flex-shrink: 0; }
    .save-picker-dc-target-name { font-weight: 700; font-size: 1.05rem; }
    .save-picker-area-note { font-size: 0.9rem; color: #cfd0e0; text-align: center; line-height: 1.35; }
    .save-picker-dc-value { text-align: center; font-size: 1rem; margin-bottom: 1rem; }
    .save-picker-dc-value strong { color: #FFD700; font-size: 1.4rem; }
    .save-picker-outcome-actions { display: flex; gap: 0.6rem; }
    .save-picker-outcome-actions .combat-use-move-btn { flex: 1; }
    .save-picker-back { background: rgba(255,255,255,0.1) !important; }
    .save-picker-pass-btn { background: linear-gradient(135deg, #4CAF50, #45A049) !important; }
    .save-picker-fail-btn { background: linear-gradient(135deg, #EE1515, #C91010) !important; }
    .save-picker-anim-media { width: 100%; max-height: 40vh; display: flex; align-items: center; justify-content: center; margin-bottom: 0.8rem; }
    .save-picker-anim-media:empty { display: none; }
    .save-picker-anim-media img, .save-picker-anim-media video { max-width: 100%; max-height: 40vh; border-radius: 12px; object-fit: contain; }
    .save-picker-roll-label { display: block; font-size: 0.85rem; color: #a0a0c0; margin-bottom: 0.4rem; }
    .save-picker-roll-label strong { color: #FFD700; }
    .save-picker-roll-input {
      width: 100%; box-sizing: border-box; background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2);
      color: #e0e0e0; border-radius: 6px; padding: 0.65rem 0.7rem; font-size: 1.05rem; margin-bottom: 0.7rem;
    }
    .save-picker-roll-total { text-align: center; font-size: 0.9rem; color: #a0a0c0; margin-bottom: 1rem; min-height: 1.3em; }
    .save-picker-roll-total strong { color: #FFD700; font-size: 1.2rem; }
    .save-picker-suggested { outline: 3px solid #FFD700; outline-offset: 2px; }
    .save-picker-roll-notes { font-size: 0.82rem; margin-bottom: 0.8rem; line-height: 1.35; }
    .save-picker-roll-notes:empty { display: none; }
    .save-picker-roll-notes .mode { font-weight: 800; }
    .save-picker-roll-notes .mode.advantage { color: #2ecc71; }
    .save-picker-roll-notes .mode.disadvantage { color: #e74c3c; }
    .save-picker-roll-notes .note { color: #a0a0c0; }
    .save-picker-dice-row { display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 0.7rem; }
    .save-picker-dice-row:empty { display: none; margin: 0; }
    .save-picker-dice-btn { background: rgba(255,215,0,0.14) !important; border: 1px solid rgba(255,215,0,0.5) !important; color: #FFD700 !important; font-size: 0.85rem !important; padding: 0.5rem !important; }
    .save-picker-dice-input-row { display: flex; gap: 0.4rem; }
    .save-picker-dice-input-row input { flex: 1; box-sizing: border-box; background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0; border-radius: 6px; padding: 0.5rem 0.6rem; font-size: 0.95rem; }
    .save-picker-dice-input-row button { flex-shrink: 0; padding: 0 0.9rem; }
    .save-picker-dice-used { font-size: 0.82rem; color: #2ecc71; padding: 0.5rem; text-align: center; background: rgba(46,204,113,0.1); border-radius: 8px; }
  `;
  document.head.appendChild(style);
}

let _overlay = null;
let _resolve = null;
// (ability, saver) -> the ability the saver actually rolls: Wonder Room turns WIS saves into CON saves and CON saves into
// WIS saves for creatures standing in it. Injected by combat-wip.js, which knows the session and so who is in the zone.
let _saveAbilityResolver = (ability) => ability;
export function setSaveAbilityResolver(fn) { _saveAbilityResolver = typeof fn === 'function' ? fn : (ability) => ability; }
let _saveAbility = null;   // "STR".."CHA" when the caller knows which save this is (drives the auto modifier)
let _saveModifier = null;  // the target's save modifier for that ability, null when their sheet has no data
let _moveUser = null;      // the participant whose move this is (their "saves against its moves" statuses apply)
let _saveCtx = null;       // live-status modifiers for the selected target's save (see move-effects.js's saveRollContext)
let _saveAutoPass = null;  // Aroma Veil: the ally's ability that passes this save outright ("Aroma Veil (Florges)"), else null
let _vsCondition = false;  // the save is against a negative status condition (Steadfast may turn a failure into a pass)
let _saveAutoFail = false; // true when a held condition auto-fails this exact save (see move-effects.js's saveAutoFails) -- pre-suggests Fail regardless of the typed roll
// Dice-based bonuses (Growth, Aromatic Mist, Helping Hand -- see diceBonusOptionsFor)
// the saver chose to spend on THIS save: the running total added in, and which of
// those statuses still need use-status once the save is declared (only the ones with
// a `uses` end -- see _onDiceBonusSubmit).
let _diceBonusExtra = 0;
let _diceBonusConsume = [];
let _pendingSave = null;   // {saveRoll, saveTotal, failBy} captured when Save Success/Fail is clicked
let _dc = 0;
let _manualDc = false; // true when the DC isn't known ahead of time -- the human types it in (see resolveReactiveSave's fallback)
let _damageModifier = 0;
let _speciesName = '';
let _hasDamage = false;
// Self-Destruct's own "half as much on a success" -- opt-in (defaults
// false, unchanged behavior for every other save-triggered move, which
// really do deal zero damage on a pass) rather than a blanket "always ask
// for a damage roll on pass" -- see confirmSecondarySave's own comment.
let _damageOnPass = false;
// Which outcome halves the damage, the app halving it (the human enters the full roll): 'pass' for a move's own "half as
// much on a success", 'fail' for a line's or cone's edge target (line-area.js -- nothing on a success, half on a failure); null =
// neither. A 'pass' one also asks for the damage roll on a pass.
let _halfOn = null;
let _saveNote = ''; // a line on the save and damage steps ("On the edge of Bubble's Hydro Pump: ...")
// Which outcome led to the current damage-roll step (_showStep3 is shared
// by both _confirmFail and, when _damageOnPass, _confirmPass -- see
// _confirmDamageRoll, which needs to report the right one).
let _pendingPassed = false;
let _selectedTargetId = null;
let _selectedTarget = null;
let _selectedTargetName = '';

function _ensureDom() {
  if (_overlay) return;
  _injectStyles();
  _overlay = document.createElement('div');
  _overlay.className = 'combat-popup-overlay';
  _overlay.id = 'savePickerPopup';
  _overlay.style.display = 'none';
  _overlay.innerHTML = `
    <div class="combat-popup-content" style="max-width:420px;">
      <div class="combat-move-popup-header">
        <button id="savePickerClose" class="combat-popup-close">×</button>
        <h2 id="savePickerTitle">Choose a Target</h2>
      </div>
      <div class="combat-move-popup-body">
        <div id="savePickerStep1">
          <div class="save-picker-grid" id="savePickerGrid"></div>
          <button class="combat-use-move-btn save-picker-skip" id="savePickerSkip">No Target (self-only move)</button>
        </div>
        <div id="savePickerStep2" hidden>
          <div class="save-picker-dc-target" id="savePickerDcTarget"></div>
          <div class="save-picker-dc-value" id="savePickerDcDisplay">Move DC: <strong id="savePickerDcValue"></strong></div>
          <div id="savePickerDcInputWrap" hidden>
            <label class="save-picker-roll-label" for="savePickerDcInput">Their Move DC (ask the table)</label>
            <input type="number" id="savePickerDcInput" class="save-picker-roll-input" placeholder="Enter DC…">
          </div>
          <div class="save-picker-roll-notes" id="savePickerRollNotes"></div>
          <div class="save-picker-dice-row" id="savePickerDiceRow"></div>
          <label class="save-picker-roll-label" for="savePickerSaveInput" id="savePickerSaveLabel">Saving throw roll</label>
          <input type="number" id="savePickerSaveInput" class="save-picker-roll-input" placeholder="Enter their roll (optional)…">
          <div class="save-picker-roll-total" id="savePickerSaveTotal"></div>
          <div class="save-picker-outcome-actions">
            <button class="combat-use-move-btn save-picker-back" id="savePickerBack">← Back</button>
            <button class="combat-use-move-btn save-picker-fail-btn" id="savePickerFail">Save Fail</button>
            <button class="combat-use-move-btn save-picker-pass-btn" id="savePickerPass">Save Success</button>
          </div>
        </div>
        <div id="savePickerStep3" hidden>
          <div class="save-picker-anim-media" id="savePickerAnimMedia"></div>
          <div class="save-picker-dc-target" id="savePickerDamageTarget"></div>
          <div class="save-picker-dice-row" id="savePickerDamageDiceRow"></div>
          <label class="save-picker-roll-label" for="savePickerRollInput">Damage roll<span id="savePickerDiceText"></span><span id="savePickerModifierNote"></span></label>
          <input type="number" id="savePickerRollInput" class="save-picker-roll-input" placeholder="Enter roll…">
          <div id="savePickerAbilityDice"></div>
          <div class="save-picker-roll-total" id="savePickerRollTotal"></div>
          <button class="combat-use-move-btn" id="savePickerConfirmRoll">Confirm Damage</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(_overlay);

  document.getElementById('savePickerClose').addEventListener('click', () => _close(null));
  _overlay.addEventListener('click', (e) => { if (e.target === _overlay) _close(null); });
  document.getElementById('savePickerSkip').addEventListener('click', () => _close(null));
  document.getElementById('savePickerBack').addEventListener('click', _showStep1);
  document.getElementById('savePickerPass').addEventListener('click', _confirmPass);
  document.getElementById('savePickerFail').addEventListener('click', _confirmFail);
  document.getElementById('savePickerDcInput').addEventListener('input', _updateManualDcButtons);
  document.getElementById('savePickerDcInput').addEventListener('input', _updateSaveTotal);
  document.getElementById('savePickerSaveInput').addEventListener('input', _updateSaveTotal);
  document.getElementById('savePickerConfirmRoll').addEventListener('click', _confirmDamageRoll);
  document.getElementById('savePickerRollInput').addEventListener('input', _updateRollTotal);
  document.getElementById('savePickerRollInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') _confirmDamageRoll();
  });
}

function _close(result) {
  if (_overlay) _overlay.style.display = 'none';
  if (_resolve) { _resolve(result); _resolve = null; }
}

function _showStep1() {
  document.getElementById('savePickerStep1').hidden = false;
  document.getElementById('savePickerStep2').hidden = true;
  document.getElementById('savePickerStep3').hidden = true;
  document.getElementById('savePickerTitle').textContent = 'Choose a Target';
  _selectedTargetId = null;
  _selectedTarget = null;
}

// The save belongs to whoever controls the saving creature: combat-wip.js registers a handler that, for a creature another
// player controls, asks the save on THEIR screen -- `fn(target, {dc, ability, title, moveUserId})` returns null (do it
// here) or a promise of their outcome ({passed, saveRoll, saveTotal, failBy, dc, rollMode}, or null when nobody answered
// -- then it's done here after all). The damage roll that may follow stays on this screen: it's the attacker's roll.
let _remoteSave = null;
export function setRemoteSaveHandler(fn) { _remoteSave = typeof fn === 'function' ? fn : null; }
/** True while a save is being asked here (shown, or waiting on another screen) -- the popup is single-use. */
export function isSavePickerBusy() { return !!_resolve; }

// Steadfast: `fn(saver)` -> a promise of true when the saver's ability turns this failed save against a status condition
// into a pass (asked and spent by combat-wip.js), false otherwise.
let _failRescue = null;
export function setSaveFailRescue(fn) { _failRescue = typeof fn === 'function' ? fn : null; }

/** Closes the save / damage roll popup if one is up, as its × would (combat-wip.js: an area move cancelled after a
 * reaction drops what it was still asking here). */
export function closeSavePicker() {
  if (_resolve) _close(null);
  _handedOff.splice(0).forEach(h => { h.cancelled = true; h.state?._resolve?.(null); }); // a save still out on another screen goes too
}

// A save handed to another player's screen (_showStep2) frees this popup while it waits: everything this use of the popup
// holds is put aside, so another move or a queued popup (a save someone asks of this screen meanwhile) can use it, and
// it's brought back once the answer is in and the popup is free again. Before, the next use took the popup over and the
// waiting move never finished -- its flow stayed open for good, and the screen counted as busy, so no reaction offer,
// save or concentration check could open there any more (the multi-device test, 2026-12-21: the DM started a second
// move while a sleeping phone held the first one's save).
const _handedOff = []; // { state, cancelled }
function _takeState() {
  const state = { _resolve, _saveAbility, _saveModifier, _moveUser, _saveCtx, _saveAutoFail, _saveAutoPass, _vsCondition, _diceBonusExtra, _diceBonusConsume,
    _pendingSave, _dc, _manualDc, _damageModifier, _speciesName, _hasDamage, _damageOnPass, _halfOn, _saveNote, _pendingPassed,
    _selectedTargetId, _selectedTarget, _selectedTargetName, _saveTitle, _askHere, _areaNote, _damageDiceExtra, _abilityDice,
    _damageDice, _damageBattleDice };
  _resolve = null;
  return state;
}
function _putStateBack(st) {
  ({ _resolve, _saveAbility, _saveModifier, _moveUser, _saveCtx, _saveAutoFail, _saveAutoPass, _vsCondition, _diceBonusExtra, _diceBonusConsume,
    _pendingSave, _dc, _manualDc, _damageModifier, _speciesName, _hasDamage, _damageOnPass, _halfOn, _saveNote, _pendingPassed,
    _selectedTargetId, _selectedTarget, _selectedTargetName, _saveTitle, _askHere, _areaNote, _damageDiceExtra, _abilityDice,
    _damageDice, _damageBattleDice } = st);
}
async function _whenFree() {
  while (_resolve) await new Promise(r => setTimeout(r, 150));
}
let _saveTitle = null; // confirmSecondarySave's own title for the save step
let _askHere = false; // confirmSecondarySave's `askHere`: made on this screen even for another player's creature
let _areaNote = ''; // promptAreaDamageRoll's line on the damage step (no single target to show there)

function _showStep2(p, name) {
  if (p) { _selectedTarget = p; _selectedTargetName = name; }
  // Not a typed-in DC (the reactor's own save against whoever hit them, on their own screen anyway).
  const remote = !_manualDc && _remoteSave && !_askHere
    ? _remoteSave(_selectedTarget, { dc: _dc, ability: _saveAbility, title: _saveTitle || 'Saving Throw', moveUserId: _moveUser?.id || null, note: _saveNote, vsCondition: _vsCondition })
    : null;
  if (remote) {
    const wasShown = _overlay.style.display;
    _overlay.style.display = 'none'; // the "Waiting for ..." banner shows instead
    // The save is under way on their screen: the move is paid for now (move-commit.js holds one move at a time -- another
    // started here meanwhile would drop this one unpaid), and the popup is free for others till the answer is in.
    commitMove();
    // (taken a beat later: confirmSecondarySave sets its own _resolve only after this returns)
    const handed = { state: null, cancelled: false };
    _handedOff.push(handed);
    queueMicrotask(() => { handed.state = _takeState(); });
    remote.then(async (out) => {
      await new Promise(r => setTimeout(r, 0));
      await _whenFree();
      const at = _handedOff.indexOf(handed);
      if (at >= 0) _handedOff.splice(at, 1);
      if (handed.cancelled) return; // closeSavePicker -- its move was called off meanwhile
      _putStateBack(handed.state);
      _overlay.style.display = wasShown && wasShown !== 'none' ? wasShown : 'flex';
      if (!out) { _renderStep2(); return; }
      _pendingSave = { saveRoll: out.saveRoll ?? null, saveTotal: out.saveTotal ?? null, failBy: out.failBy ?? null,
        dc: out.dc ?? _dc, rollMode: out.rollMode || 'normal' };
      _afterSave(!!out.passed); // the saver's own bonuses were spent on their screen
    });
    return;
  }
  _renderStep2();
}

function _renderStep2() {
  document.getElementById('savePickerStep1').hidden = true;
  document.getElementById('savePickerStep2').hidden = false;
  document.getElementById('savePickerStep3').hidden = true;
  document.getElementById('savePickerTitle').textContent = _saveTitle || 'Saving Throw';
  const ability = _saveAbility ? _saveAbilityResolver(_saveAbility, _selectedTarget) : _saveAbility;
  _saveCtx = saveRollContext(_selectedTarget, _moveUser, ability);
  _saveAutoFail = saveAutoFails(_selectedTarget, ability);
  _saveAutoPass = _saveAutoFail ? null : saveAutoPasses(_selectedTarget, ability);
  // Mystical Presence: its CHA modifier instead of the usual one, when that's better.
  const override = saveModifierOverride(_selectedTarget, ability, saveModifierFor(_selectedTarget, ability));
  const baseModifier = override.modifier;
  if (override.note) _saveCtx.notes.push(override.note);
  // Live changes only mean something on top of a known modifier; with no sheet data the human types the total.
  _saveModifier = baseModifier === null ? null : baseModifier + _saveCtx.modifierDelta;
  _diceBonusExtra = 0;
  _diceBonusConsume = [];
  _renderDiceRow();
  const modeText = rollModeText(_saveCtx.mode);
  const autoFailNote = _saveAutoFail ? `<div class="mode disadvantage">Automatically fails this save</div>`
    : _saveAutoPass ? `<div class="mode advantage">${_saveAutoPass}: passes this save automatically</div>` : '';
  document.getElementById('savePickerRollNotes').innerHTML =
    `${_saveNote ? `<div class="note">${_saveNote}</div>` : ''}${autoFailNote}${modeText ? `<div class="mode ${_saveCtx.mode}">${modeText}</div>` : ''}${_saveCtx.notes.map(n => `<div class="note">${n}</div>`).join('')}`;
  const abilityText = ability ? ` (${ability}${ability !== _saveAbility ? `, swapped from ${_saveAbility} by Wonder Room` : ''})` : '';
  const modText = _saveModifier === null
    ? (ability ? ' — no ability data, enter the total' : '')
    : ` (${_saveModifier >= 0 ? '+' : ''}${_saveModifier} modifier added automatically)`;
  document.getElementById('savePickerSaveLabel').textContent = `Saving throw roll${abilityText}${modText}`;
  document.getElementById('savePickerSaveInput').value = '';
  _updateSaveTotal();
  document.getElementById('savePickerDcTarget').innerHTML = `
    <div class="save-picker-portrait">${spriteMediaHtml(_selectedTarget.image, _selectedTargetName, '', '', { small: true })}</div>
    <div class="save-picker-dc-target-name">${_selectedTargetName}</div>`;
  document.getElementById('savePickerDcDisplay').hidden = _manualDc;
  document.getElementById('savePickerDcInputWrap').hidden = !_manualDc;
  if (_manualDc) {
    const input = document.getElementById('savePickerDcInput');
    input.value = '';
    setTimeout(() => input.focus(), 50);
  } else {
    document.getElementById('savePickerDcValue').textContent = _dc;
    document.getElementById('savePickerPass').disabled = false;
    document.getElementById('savePickerFail').disabled = false;
  }
  _updateManualDcButtons();
}

/** Renders the "Add <Move> (+1d4)" button row for the saver's dice-based bonuses
 * eligible for a saving throw (see move-effects.js's diceBonusOptionsFor); empty when
 * there are none. Mirrors target-picker.js's own version for the attack roll. */
function _renderDiceRow() {
  const row = document.getElementById('savePickerDiceRow');
  const options = diceBonusOptionsFor(_selectedTarget, 'saving_throws');
  row.innerHTML = options.map(o => `
    <button type="button" class="combat-use-move-btn save-picker-dice-btn" data-status-id="${o.statusId}" data-dice="${o.dice}" data-move="${o.moveName}" data-consumable="${o.consumable}">
      Add ${o.moveName} (+${o.dice})
    </button>`).join('');
  row.querySelectorAll('[data-status-id]').forEach(btn => {
    btn.addEventListener('click', () => _openDiceBonusInput(btn));
  });
}

/** Swaps a dice-bonus button for an inline number input + confirm, matching the
 * roll-input styling already used throughout this popup. */
function _openDiceBonusInput(btn) {
  const { statusId, dice, move, consumable } = btn.dataset;
  const wrap = document.createElement('div');
  wrap.className = 'save-picker-dice-input-row';
  wrap.innerHTML = `<input type="number" placeholder="Rolled ${dice}…"><button type="button" class="combat-use-move-btn">Add</button>`;
  btn.replaceWith(wrap);
  const input = wrap.querySelector('input');
  const submit = () => _onDiceBonusSubmit(wrap, input, { statusId, dice, move, consumable: consumable === 'true' });
  wrap.querySelector('button').addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  input.focus();
}

/** Folds a confirmed dice-bonus roll into the save total, queues its status for
 * use-status IF it's a one-time bonus (Helping Hand), and replaces the input with a
 * plain "used" line -- staying-available bonuses (Growth/Aromatic Mist) just show
 * what was added, still there next time this row is rendered fresh. */
function _onDiceBonusSubmit(wrap, input, { statusId, dice, move, consumable }) {
  const raw = parseInt(input.value, 10);
  if (Number.isNaN(raw)) return;
  _diceBonusExtra += raw;
  if (consumable) _diceBonusConsume.push({ holderId: _selectedTarget?.id, statusId });
  const used = document.createElement('div');
  used.className = 'save-picker-dice-used';
  used.textContent = `${move}: +${raw} (rolled ${dice}) added`;
  wrap.replaceWith(used);
  _updateSaveTotal();
}

/** In manual-DC mode, Pass/Fail stay disabled until a DC has actually been
 * typed in -- there's no sensible default to fall back to (unlike every
 * other roll in this app, this one has no auto-computed number behind it
 * at all until the human supplies one). No-op (buttons just stay enabled)
 * when not in manual mode. */
function _updateManualDcButtons() {
  if (!_manualDc) return;
  const dc = parseInt(document.getElementById('savePickerDcInput').value, 10);
  const disabled = Number.isNaN(dc);
  document.getElementById('savePickerPass').disabled = disabled;
  document.getElementById('savePickerFail').disabled = disabled;
}

function _currentDc() {
  if (!_manualDc) return _dc;
  return parseInt(document.getElementById('savePickerDcInput').value, 10) || 0;
}

/** The typed save roll (null when none was entered). */
function _currentSaveRoll() {
  const raw = parseInt(document.getElementById('savePickerSaveInput').value, 10);
  return Number.isNaN(raw) ? null : raw;
}

/** Live "Total X vs DC Y -- fails by Z" line, and an outline on whichever of
 * Save Success/Save Fail the roll says. Only a suggestion: a human still
 * clicks one (advantage, a reroll, a circumstance the sheet doesn't know). */
function _updateSaveTotal() {
  const totalEl = document.getElementById('savePickerSaveTotal');
  const passBtn = document.getElementById('savePickerPass');
  const failBtn = document.getElementById('savePickerFail');
  passBtn.classList.remove('save-picker-suggested');
  failBtn.classList.remove('save-picker-suggested');
  // An auto-fail condition (Stunned/Unconscious/Petrified) always suggests
  // Fail, regardless of what's rolled -- still just a suggestion, a human
  // still has to click the button (same trust-the-human pattern as
  // everywhere else in this app).
  if (_saveAutoFail) failBtn.classList.add('save-picker-suggested');
  if (_saveAutoPass) { passBtn.classList.add('save-picker-suggested'); totalEl.innerHTML = `Passes automatically (${_saveAutoPass})`; return; }
  const raw = _currentSaveRoll();
  const dc = _currentDc();
  if (raw === null) { totalEl.innerHTML = _saveAutoFail ? 'Auto-fails regardless of the roll' : ''; return; }
  const total = raw + (_saveModifier || 0) + _diceBonusExtra;
  if (!dc) { totalEl.innerHTML = `Total: <strong>${total}</strong>${_saveAutoFail ? ' — auto-fails regardless' : ''}`; return; }
  const passed = !_saveAutoFail && total >= dc;
  // Ordinary (non-auto-fail) case: highlight whichever the total actually
  // suggests -- this used to be unconditional before auto-fail existed
  // (`(passed ? passBtn : failBtn).classList.add(...)`); adding the
  // auto-fail branch above accidentally dropped the plain-Fail half of
  // that, leaving neither button highlighted on an ordinary failed save.
  // Harmless to still hit this for the auto-fail case too (failBtn already
  // has the class from above; adding it again is a no-op).
  (passed ? passBtn : failBtn).classList.add('save-picker-suggested');
  totalEl.innerHTML = `Total: <strong>${total}</strong> vs DC ${dc} — ${passed ? 'passes' : (_saveAutoFail ? 'auto-fails' : `fails by ${dc - total}`)}`;
}

/** {saveRoll, saveTotal, failBy} for the current inputs. failBy is how far the
 * total fell short of the DC (0 if a human declared a fail the roll doesn't
 * show), or null on a pass / when no roll was entered. */
function _captureSave(passed) {
  const raw = _currentSaveRoll();
  if (raw === null) return { saveRoll: null, saveTotal: null, failBy: null };
  const total = raw + (_saveModifier || 0) + _diceBonusExtra;
  const dc = _currentDc();
  return { saveRoll: raw, saveTotal: total, failBy: passed || !dc ? null : Math.max(0, dc - total) };
}

/** Uses up every "next roll" status that shaped this save, plus any dice bonus the
 * player chose to spend on it (see _onDiceBonusSubmit) -- called once Success/Fail
 * is chosen. */
function _consume() {
  for (const c of _saveCtx?.consume || []) CombatAPI.useStatus(c.holderId, c.statusId).catch(() => {});
  for (const c of _diceBonusConsume) CombatAPI.useStatus(c.holderId, c.statusId).catch(() => {});
  _diceBonusConsume = [];
}

/** Fortune's Favor / Reality Weaver (reroll-check.js): true when the typed roll has to be made again -- the box is
 * cleared for it. */
let _rerollAsking = false;
async function _mustReroll() {
  const raw = _currentSaveRoll();
  if (raw === null || !_selectedTarget) return false;
  if (_rerollAsking) return true;
  _rerollAsking = true;
  const again = await rerollCheck(_selectedTarget, raw, 'save').finally(() => { _rerollAsking = false; });
  if (!again) return false;
  const input = document.getElementById('savePickerSaveInput');
  input.value = '';
  _updateSaveTotal();
  document.getElementById('savePickerSaveTotal').innerHTML = `🎲 ${again}`;
  input.focus();
  return true;
}

async function _confirmPass() {
  if (await _mustReroll()) return;
  _pendingSave = { ..._captureSave(true), dc: _currentDc(), rollMode: _saveCtx?.mode || 'normal' };
  _consume();
  _afterSave(true);
}

/** What follows a declared save (here, or on the saver's own screen -- see _showStep2): the damage step, or done. */
function _afterSave(passed) {
  commitMove(); // the save was made -- the move is paid for now (move-commit.js)
  _pendingPassed = passed;
  if (passed) {
    // Self-Destruct's own "half as much on a success" -- everything else
    // that's ever called this closes right away on a Pass, no damage step at
    // all (see this file's own header comment).
    // Magic Guard (the saver's ability, ability-mods.js): a passed save against a half-damage move means no damage.
    if (_hasDamage && (_damageOnPass || _halfOn === 'pass') && !noDamageOnPassedSave(_selectedTarget)) {
      _showStep3();
      _playAnimation();
    } else {
      _close({ targetId: _selectedTargetId, passed: true, ..._pendingSave });
    }
    return;
  }
  if (_hasDamage) {
    _showStep3();
    _playAnimation();
  } else {
    _close({ targetId: _selectedTargetId, passed: false, ..._pendingSave });
  }
}

/** Save Fail -- for a move with a damage component, shows the damage-roll step
 * immediately and starts the attacker's battle animation there without waiting
 * for it (same reasoning as target-picker.js's _confirmHit: the video element
 * only exists in step 3's markup, so playing it first both delays the popup and
 * leaves it already ended, a still frame, by the time step 3 appears). A pure
 * status/effect move (no damage) has no step 3 to play it in at all, so it just
 * closes right away -- see combat-wip.js's _handleSaveTriggered for how those
 * get logged instead. */
async function _confirmFail() {
  if (await _mustReroll()) return;
  _pendingSave = { ..._captureSave(false), dc: _currentDc(), rollMode: _saveCtx?.mode || 'normal' };
  _consume();
  // Steadfast: "when this Pokemon fails a saving throw against a negative status condition, it can choose to pass instead".
  if (_vsCondition && _failRescue && _selectedTarget) {
    const saver = _selectedTarget;
    const rescued = await Promise.resolve(_failRescue(saver)).catch(() => false);
    if (rescued && _selectedTarget === saver) {
      _pendingSave = { ..._pendingSave, failBy: null, rescuedBy: rescued === true ? 'ability' : rescued };
      _afterSave(true);
      return;
    }
  }
  _afterSave(false);
}

async function _playAnimation() {
  if (!_speciesName) return;
  if (deferAnimation(_speciesName)) return; // the shared battle plays it once the hit's reactions are over
  const url = await getBattleAnimationUrl(_speciesName);
  if (!url) return;
  const media = document.getElementById('savePickerAnimMedia');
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

function _showStep3() {
  document.getElementById('savePickerStep2').hidden = true;
  document.getElementById('savePickerStep3').hidden = false;
  document.getElementById('savePickerTitle').textContent = 'Damage Roll';
  document.getElementById('savePickerDamageTarget').innerHTML = _areaNote
    ? `<div class="save-picker-area-note">${_areaNote}</div>` // promptAreaDamageRoll: one roll for everyone in the area
    : `
    <div class="save-picker-portrait">${spriteMediaHtml(_selectedTarget.image, _selectedTargetName, '', '', { small: true })}</div>
    <div class="save-picker-dc-target-name">${_selectedTargetName}</div>`;
  document.getElementById('savePickerModifierNote').textContent =
    (_damageModifier ? ` (${_damageModifier >= 0 ? '+' : ''}${_damageModifier} modifier added automatically)` : '')
    + (_halvedNow() ? ` -- enter the full roll, it's halved (${_pendingPassed ? 'a successful save' : 'a failed save on the edge of the area'})` : '');
  document.getElementById('savePickerDiceText').innerHTML = _damageDice ? `: <strong>${_damageDice}</strong>` : '';
  const input = document.getElementById('savePickerRollInput');
  input.value = '';
  _damageDiceExtra = 0;
  _damageBattleDice = 0;
  _renderDamageDiceRow();
  // Blaze / Torrent... -- their extra dice in a field of their own (ability-dice-inputs.js).
  renderAbilityDiceInputs(document.getElementById('savePickerAbilityDice'), _abilityDice,
    { labelClass: 'save-picker-roll-label', inputClass: 'save-picker-roll-input', onInput: _updateRollTotal, onEnter: _confirmDamageRoll });
  _updateRollTotal();
  setTimeout(() => input.focus(), 50);
}

// Ace Trainer's Battle Dice (battle-dice.js) added to this damage roll: the total and how many, spent on confirm.
let _damageDiceExtra = 0;
let _abilityDice = []; // Blaze / Torrent's own extra dice -- an input of their own on the damage step
let _damageDice = ''; // the move's damage dice ("3d10"), named on the damage step
let _damageBattleDice = 0;

function _renderDamageDiceRow() {
  const row = document.getElementById('savePickerDamageDiceRow');
  row.innerHTML = battleDieButtonHtml('save-picker-dice-btn');
  row.querySelector('[data-battle-die]')?.addEventListener('click', (e) => {
    const wrap = document.createElement('div');
    wrap.className = 'save-picker-dice-input-row';
    wrap.innerHTML = '<input type="number" min="1" max="6" placeholder="Rolled 1d6…"><button type="button" class="combat-use-move-btn">Add</button>';
    e.currentTarget.replaceWith(wrap);
    const input = wrap.querySelector('input');
    const submit = () => {
      const rolled = parseInt(input.value, 10);
      if (Number.isNaN(rolled) || rolled < 1 || rolled > 6) return;
      _damageDiceExtra += rolled;
      _damageBattleDice++;
      const used = document.createElement('div');
      used.className = 'save-picker-dice-used';
      used.textContent = `Battle Dice: +${rolled} added`;
      wrap.replaceWith(used);
      _updateRollTotal();
    };
    wrap.querySelector('button').addEventListener('click', submit);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submit(); });
    input.focus();
  });
}

/** Whether the damage step's roll is halved (see _halfOn) -- for the outcome that led to it. */
function _halvedNow() {
  return _halfOn === (_pendingPassed ? 'pass' : 'fail');
}

function _updateRollTotal() {
  const raw = parseInt(document.getElementById('savePickerRollInput').value, 10);
  const totalEl = document.getElementById('savePickerRollTotal');
  const ability = abilityDiceSum(document.getElementById('savePickerAbilityDice'));
  const total = raw + _damageModifier + _damageDiceExtra + (ability || 0);
  totalEl.innerHTML = Number.isNaN(raw) ? ''
    : `Total: <strong>${total}</strong>${_halvedNow() ? ` → halved: <strong>${Math.floor(total / 2)}</strong>` : ''}${Number.isNaN(ability) ? ' (+ the ability roll below)' : ''}`;
}

function _confirmDamageRoll() {
  const raw = parseInt(document.getElementById('savePickerRollInput').value, 10);
  if (Number.isNaN(raw)) return;
  const abilityRoll = abilityDiceSum(document.getElementById('savePickerAbilityDice'));
  if (Number.isNaN(abilityRoll)) {
    document.querySelector('#savePickerAbilityDice [data-ability-dice]:placeholder-shown')?.focus();
    return;
  }
  for (let i = 0; i < _damageBattleDice; i++) spendBattleDie();
  const extra = _damageDiceExtra + abilityRoll;
  _damageDiceExtra = 0;
  _damageBattleDice = 0;
  _close({ targetId: _selectedTargetId, passed: _pendingPassed, rawRoll: raw + extra, halved: _halvedNow(), ...(_pendingSave || {}) });
}

function _cardHtml(p) {
  const name = visibleToViewer(p, 'name') ? p.name : '???';
  return `
    <button type="button" class="save-picker-card" data-target-id="${p.id}">
      <div class="save-picker-portrait">${spriteMediaHtml(p.image, name, '', '', { small: true })}</div>
      <div class="save-picker-name">${name}</div>
    </button>`;
}

/**
 * The "already-have-a-target" counterpart to pickSaveTarget -- skips
 * straight to the DC/Pass-Fail step, no target grid, no Back button. Two
 * callers, two different needs: combat-wip.js's _handleSecondarySave (a
 * move that already resolved an attack roll and only THEN triggers a save
 * for a secondary consequence, e.g. Temporal Fang -- never has a damage
 * component here, the primary attack already applied that) and
 * _handleMultiHitAoe (one target of an AoE save move like Judgment, which
 * DOES still need its own damage roll on a Fail -- hence hasDamage/
 * damageModifier/speciesName being plumbed through same as pickSaveTarget
 * itself). Resolves to {targetId, passed:true}, {targetId, passed:false}
 * (no damage component), or {targetId, passed:false, rawRoll} (has one) --
 * each also carrying dc and, when a save roll was typed in, {saveRoll,
 * saveTotal, failBy} (failBy null on a pass). `ability` (STR..CHA) makes the
 * target's save modifier auto-add; `title` replaces the popup heading;
 * `moveUser` is the participant whose move this is, so their "saves against its
 * moves" statuses apply (pickSaveTarget reads it from the session). The popup
 * banners live-status effects on the save (advantage/disadvantage, ability and
 * save bonuses), folds the numeric ones into the total, uses up "next roll"
 * effects once Success/Fail is chosen, and reports the net rollMode.
 */
export async function confirmSecondarySave(target, targetName, { dc = 0, hasDamage = false, damageModifier = 0, speciesName = '', ability = null, title = 'Secondary Saving Throw', moveUser = null, damageOnPass = false, abilityDice = [], damageDice = '', halfOn = null, note = '', askHere = false, vsCondition = false } = {}) {
  _askHere = !!askHere;
  _vsCondition = !!vsCondition;
  _areaNote = '';
  _abilityDice = abilityDice || [];
  _damageDice = damageDice || '';
  _ensureDom();
  _moveUser = moveUser;
  _dc = dc;
  _manualDc = false;
  _hasDamage = hasDamage;
  _damageModifier = damageModifier;
  _speciesName = speciesName;
  _saveAbility = ability;
  _damageOnPass = damageOnPass;
  _halfOn = halfOn;
  _saveNote = note || '';
  _pendingSave = null;
  _selectedTargetId = target.id;
  _saveTitle = title;
  document.getElementById('savePickerBack').style.display = 'none';
  _overlay.style.display = 'flex';
  _showStep2(target, targetName); // may hand the save to its owner's screen (_remoteSave) and hide this meanwhile
  return new Promise((resolve) => { _resolve = resolve; });
}

/**
 * Shows the target/DC/outcome popup for a save-triggered move: pick who has
 * to save, see the Move DC, and declare Save Success or Save Fail yourself
 * (same "app shows the number, a human compares it and declares the
 * outcome" pattern as the Attack Roll flow -- this app has no digital dice
 * and no way to know the target's own save modifier). On a Fail, the
 * attacker's battle animation plays and -- only for moves with an actual
 * damage component -- a damage roll follows. Resolves to
 * {targetId, passed:true}, {targetId, passed:false} (no damage component),
 * {targetId, passed:false, rawRoll} (has one), or null if closed/no target. `halfOn: 'pass'` (a move's own "half as
 * much on a success") asks for the damage roll on a pass too: {targetId, passed:true, rawRoll, halved:true}.
 */
export async function pickSaveTarget(casterId, { dc = 0, damageModifier = 0, speciesName = '', hasDamage = false, ability = null, moveName = '', abilityDice = [], damageDice = '', halfOn = null, vsCondition = false } = {}) {
  _abilityDice = abilityDice || [];
  _damageDice = damageDice || '';
  _vsCondition = !!vsCondition;
  const result = await CombatAPI.getState();
  const session = result.status === 'success' ? result.data : null;
  if (!session || !session.active) return null;

  const participants = filterTargetable(Object.values(session.participants).filter(p => p.id !== casterId), moveName, session, casterId);
  if (!participants.length) return null;

  _ensureDom();
  _moveUser = session.participants[casterId] || null;
  _dc = dc;
  _manualDc = false;
  _damageModifier = damageModifier;
  _speciesName = speciesName;
  _hasDamage = hasDamage;
  _saveAbility = ability;
  _damageOnPass = false; // single-target save flow -- a move's own "half as much on a success" comes as halfOn 'pass'
  _askHere = false;
  _areaNote = '';
  _halfOn = halfOn;
  _saveNote = '';
  _pendingSave = null;
  _saveTitle = null;
  document.getElementById('savePickerAnimMedia').innerHTML = '';
  document.getElementById('savePickerBack').style.display = '';
  _showStep1();
  const grid = document.getElementById('savePickerGrid');
  grid.innerHTML = participants.map(p => _cardHtml(p)).join('');
  // Beyond the move's reach or behind full cover: greyed out, not pickable (partial cover doesn't change a save).
  markOutOfRange(grid, participants, { partial: false });
  grid.querySelectorAll('[data-target-id]').forEach(card => {
    card.addEventListener('click', () => {
      const p = session.participants[card.dataset.targetId];
      _selectedTargetId = card.dataset.targetId;
      _showStep2(p, visibleToViewer(p, 'name') ? p.name : '???');
    });
  });

  _overlay.style.display = 'flex';
  return new Promise((resolve) => { _resolve = resolve; });
}

/**
 * Reactive-save fallback for when auto-detect can't find/trust a recent
 * attacker (see combat-wip.js's _handleReactiveSave) -- pick who attacked
 * you from the full participant list, then type in their Move DC yourself
 * (nothing computed here; ask the table). No damage-roll follow-up, same
 * reasoning as confirmSecondarySave -- this is always the reactor's own
 * save against a consequence that already happened, never a fresh attack.
 * Resolves to {targetId, passed, dc} (dc is whatever was typed in), or
 * null if closed/no one to pick.
 */
export async function pickManualSaveTarget(casterId, { speciesName = '' } = {}) {
  const result = await CombatAPI.getState();
  const session = result.status === 'success' ? result.data : null;
  if (!session || !session.active) return null;

  const participants = Object.values(session.participants).filter(p => p.id !== casterId);
  if (!participants.length) return null;

  _ensureDom();
  _dc = 0;
  _manualDc = true;
  _vsCondition = false;
  _askHere = false;
  _areaNote = '';
  _hasDamage = false;
  _saveAbility = null;
  _moveUser = null;
  _halfOn = null;
  _saveNote = '';
  _pendingSave = null;
  _saveTitle = null;
  _speciesName = speciesName;
  document.getElementById('savePickerAnimMedia').innerHTML = '';
  document.getElementById('savePickerBack').style.display = '';
  _showStep1();
  document.getElementById('savePickerTitle').textContent = 'Who Attacked You?';
  const grid = document.getElementById('savePickerGrid');
  grid.innerHTML = participants.map(p => _cardHtml(p)).join('');
  grid.querySelectorAll('[data-target-id]').forEach(card => {
    card.addEventListener('click', () => {
      const p = session.participants[card.dataset.targetId];
      _selectedTargetId = card.dataset.targetId;
      _showStep2(p, visibleToViewer(p, 'name') ? p.name : '???');
    });
  });

  _overlay.style.display = 'flex';
  return new Promise((resolve) => { _resolve = resolve; });
}

/**
 * An area move's damage, rolled once for everyone caught in it (the user's call after the 2026-11-12 playtest: every
 * creature's save is asked at once, and each answer is dealt with as it comes in -- combat-wip.js's _runMultiHitAoe). The
 * same damage step as a single save (dice, the move's modifier, Battle Dice, Blaze / Torrent's extra dice), with no target
 * on it. Resolves the roll (with its extras, without the modifier -- the caller adds that, as for `rawRoll`), or null
 * when closed.
 */
export function promptAreaDamageRoll({ moveName = '', damageModifier = 0, damageDice = '', abilityDice = [], note = '' } = {}) {
  _ensureDom();
  _askHere = false;
  _abilityDice = abilityDice || [];
  _damageDice = damageDice || '';
  _damageModifier = damageModifier;
  _speciesName = '';
  _halfOn = null;
  _pendingPassed = false;
  _pendingSave = null;
  _selectedTargetId = null;
  _selectedTarget = null;
  _areaNote = note || `Roll ${moveName}'s damage once, for everyone caught in it -- each creature takes all of it, half or none, by its save.`;
  document.getElementById('savePickerAnimMedia').innerHTML = '';
  document.getElementById('savePickerStep1').hidden = true;
  _overlay.style.display = 'flex';
  _showStep3();
  return new Promise((resolve) => { _resolve = (r) => resolve(r ? r.rawRoll : null); });
}
