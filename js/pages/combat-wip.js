// New shared combat tool -- work in progress, open to every trainer (see
// combat.js setup header) so multiple people can log in as different
// trainers and actually test the shared/live parts together. The old
// combat page keeps being what's actually used to play until the real
// switchover. Phase 1 vertical slice: prove the combat-session schema and
// the real-time SSE plumbing (pi-server/app/routes_combat.py) hold up,
// before any real game logic or player-facing UI is built on top. Open
// this page in two tabs and add/remove/advance a session in one -- the
// other should update within the SSE stream's normal latency, with no
// manual refresh.
import { allCachedPokemon, displayName, pokemonKey } from '../utils/owned-pokemon.js';
import { CombatAPI, PokemonAPI, TrainerAPI, DmAPI, setDmActsAnyTime } from '../api.js';
import { pickTarget, pickTargetAgain, setMoveAbilityResolver, setMoveFlagResolver, setMoveRowResolver, setWeatherAttackModeResolver, setCoverAttackModeResolver, setCritResolver } from '../utils/target-picker.js';
import { setAnimationAnnouncer, setAnimationDeferral, preloadBattleAnimation } from '../utils/battle-animation.js';
import { enqueuePopup, setPopupBusyCheck, waitingOnOthersCount, whileWaitingOnOthers } from '../utils/popup-queue.js';
import { setSaveAbilityResolver } from '../utils/save-picker.js';
import { pickSwitchTile } from '../utils/token-placement-picker.js';
import { waitForOpenWindow, playerOf, openPreparationWindow } from '../utils/reaction-window.js';
import { pickSaveTarget, confirmSecondarySave, pickManualSaveTarget, setRemoteSaveHandler, setSaveFailRescue, promptAreaDamageRoll, closeSavePicker } from '../utils/save-picker.js';
import { pickMultipleTargets } from '../utils/multi-target-picker.js';
import { computeMoveDC, bestMoveStatModifier, scaledDiceAtLevel } from '../utils/pokemon-types.js';
import { showBattleMap, updateBattleMap } from '../utils/battle-map-popup.js';
import { showAdventureMap, updateAdventureMap, setAdventureSwitch } from '../utils/adventure-map.js';
import { pickTerrainArea, radiusFtFromRange } from '../utils/terrain-area-picker.js';
import { lineFtFromRange } from '../utils/line-area.js';
import { coneFtFromRange } from '../utils/line-area-picker.js';
import { heldNames, setAbilitySession, abilityTriggers, abilityEffectsOf, activatedAbilityEffects, noDamageOnPassedSave, NEGATIVE_CONDITION_NAMES, moveAbilityMods, repeatBlocked, saveFailRescueEffect, multiHitMinimum, secondaryEffectsSuppressed,
  luckReroll, realityWeavers, abilityGateToggles, allyDrainHealers, negatingConeOver, abilitySaveDc, turnAuraSaves, switchLockOf,
  itemData, itemInitiativeBonus, unnervedBy } from '../utils/ability-mods.js';
import { injectBattleMapStyles, zoneKind, spriteTransform } from '../utils/battle-map-view.js';
import { promptHazard, closeHazardPopup, isHazardPopupOpen } from '../utils/hazard-popup.js';
import { playBattleAnimationFloating } from '../utils/move-popup.js';
import { pickRepositionCell } from '../utils/reposition-picker.js';
import { gridCellsHtml, gridTemplateStyle, cellRect, footprintForSize, footprintCells, mapObjectsHtml } from '../utils/battle-map-grid.js';
import { patchPortraitMedia, prefetchSprite } from '../utils/sprite-media.js';
import { visibleToViewer, setViewerSeesEverything } from '../utils/combat-visibility.js';
import { showCombatAlert, showCombatConfirm, showCombatPrompt, queueCombatAlert } from '../utils/combat-alert.js';
import { showBattleLog, updateBattleLog } from '../utils/battle-log-popup.js';
import { showEffectsPopup } from '../utils/effects-popup.js';
import { showReactionPromptIfEligible } from '../utils/reaction-prompt-popup.js';
import { waitForDamagedReactions, waitForBeneficialReactions, showReactionPause, hideReactionPause } from '../utils/reaction-wait-overlay.js';
import { promptRerollDamage } from '../utils/reroll-damage-popup.js';
import { pickOneStatus, pickOneMoveName, pickOneAbility } from '../utils/status-picker.js';
import { promptHealRoll, promptDrainRoll, promptValueRoll, promptDamageRoll } from '../utils/heal-popup.js';
import { abandonMove, pendingMove, commitMove, setOnMovePaid } from '../utils/move-commit.js';
import { showStatusDetail } from '../utils/status-popup.js';
import { describeCustomInPlay } from '../utils/custom-status.js';
import { createBaseStatSync } from '../utils/stat-sync.js';
import { setTargetabilityResolver, setMoveRangeResolver, setNoTargetHandler, moveCover } from '../utils/targetability.js';
import { coverText } from '../utils/cover.js';
import { areaPlacementFt, areaFromDescription, creatureDistanceFt, pointPlacementFt } from '../utils/move-range.js';
import { evaluateEffect, buildStatusSpec, untargetableState, UNTARGETABLE_STATES, effectiveAbilities, critThreshold, statusLabel, describeStatusEnds, pendingTurnSaves, pendingTurnHeals, statDeltas, statSetOverrides, reapplyStatDeltas, effectiveStats, isConcentration, guaranteedCritStatusId, guaranteedHitStatusId, isConcentrationHolder, tempHpRemaining, activeBuffCount, activeBuffCountsByStat, echoedVoiceMultiplier, maxSpeed, damageRollBonusOf, terrainKindOf, terrainHealDice, terrainsAffecting, weathersAffecting, weatherKindOf, applyWeatherVariants, weatherAttackMode, isGrounded, tierAt, critReductionFrom, zoneRuleActive, isMeleeMoveRow, isGroundedIn, isLevitating, altitudeLimits, isSmallerThan, speedAfter } from '../utils/move-effects.js';
import { CONDITION_RULES } from '../utils/condition-rules.js';
import { showTypeCalculator } from '../utils/type-calculator.js';
import {
  renderSetupPhase, attachSetupListeners,
  renderInitiativePhase, attachInitiativeListeners,
  buildTrainerCombatant, buildPokemonCombatant,
  renderBattlePhase, attachBattleListeners, rerenderBattle, setBattleCardOptions, renderCombatCard,
  setCombatStateKey, setOnCombatStateSave, setOnLogEvent, setOnSwitchPokemon, setOnAddStatus, setOnLocalStatusClick, setOnUseBagItem, setOnBasicAction, setOnUseTrainerBuff, openSwitchPopup, moveCategoriesFor, moveEffectsFor, moveFlagsFor, findMoveRow,
  persistedMoveCharges, COMBAT_CSS, showMoveDetailsReadOnly, refreshCombatMoves,
} from './combat.js';
import { loadTrainer, storeTrainer } from '../utils/trainer-data.js';
import { abilityList, nameList, skillLists } from '../utils/battle-lists.js';
import { setRerollCheck } from '../utils/reroll-check.js';

const WIP_CSS = `
  /* Breaks out of the SPA shell's own centered/padded ".app" container
     (max-width:1400px, padding:20px on every side, both on top of a dark
     red body background) so this page's own background actually reaches
     every edge of the viewport instead of leaving a red band around it
     regardless of nesting depth -- the width:100vw + negative-margin pair
     is relative to the viewport, not the parent, which is what makes that
     possible here. The top/bottom -20px margins are the same trick applied
     to .app's *vertical* padding, which the horizontal-only version of this
     left uncovered (min-height:100vh alone only guarantees this fills the
     viewport, not that it also eats into the padding around it). */
  .combat-wip-page {
    min-height: 100vh; background: #14141f; color: #e0e0e0; font-family: inherit;
    width: 100vw; margin-left: calc(50% - 50vw); margin-right: calc(50% - 50vw);
    margin-top: -20px; margin-bottom: -20px;
    overflow-x: hidden; /* 100vw can run a few px wider than the true scrollbar-adjusted
      viewport -- clip that sliver instead of letting it show as a stray offset/scrollbar */
    position: relative; /* the log button sits at the page's bottom-left corner */
  }
  .combat-wip-header-bar {
    position: relative; display: flex; align-items: center; justify-content: space-between;
    padding: 0.75rem 1rem; background: rgba(0,0,0,0.3); border-bottom: 1px solid rgba(255,255,255,0.1);
  }
  /* Absolutely positioned (out of the flex flow) so it sits dead-center on
     the bar regardless of the Map button and End Battle button either side
     being different widths -- justify-content:space-between alone would
     only center it when both side items happen to match in width. */
  .combat-wip-title {
    position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
    display: flex; align-items: center; gap: 0.4rem;
    font-size: 1.2rem; font-weight: 700; color: #FFD700; text-transform: uppercase; letter-spacing: 1px;
    white-space: nowrap;
  }
  .combat-wip-title img { height: 1.6em; width: auto; }
  .wip-adv-paused { font-size: 0.6em; font-weight: 600; color: #ffb74d; margin-left: 0.4em; white-space: nowrap; }
  .wip-map-btn, .wip-log-btn { font-size: 0.9rem; letter-spacing: 0.3px; }
  /* The battle log's button: at the bottom-left of the page in the player app (seen after
     scrolling down), floating in the screen's corner in the DM console. */
  .wip-log-fab { position: absolute; left: 1rem; bottom: 1rem; z-index: 50; }
  .wip-log-fab.wip-log-fab--screen { position: fixed; }
  .wip-log-fab:empty { display: none; }
  .wip-log-fab .wip-log-btn { background: rgba(20,20,35,0.92); box-shadow: 0 4px 14px rgba(0,0,0,0.5); }
  .wip-header-btn-group { display: flex; gap: 0.5rem; }
  /* The card's Concentration section (combat.js's renderExpandedSection). */
  #wipBattlePhase .concentration-items { display: flex; flex-direction: column; gap: 0.4rem; align-items: flex-start; }
  #wipBattlePhase .concentration-row { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  #wipBattlePhase .concentration-badge { border-color: rgba(155, 140, 255, 0.7); background: rgba(110, 90, 220, 0.22); }
  #wipBattlePhase .concentration-drop-btn { border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.08); color: #e8e8f5;
    border-radius: 999px; padding: 0.25rem 0.8rem; font-size: 0.8rem; font-weight: 700; cursor: pointer; }
  #wipBattlePhase .concentration-drop-btn:hover { background: rgba(231, 76, 60, 0.35); }
  /* The turn order is a strip ABOVE the info box, not a column beside it, so
     on a phone the info box gets the full width instead of what's left after
     the portraits. The portraits wrap onto extra rows once there are more
     than fit on one line, which keeps every participant visible. */
  .combat-wip-layout { display: flex; flex-direction: column; align-items: center; padding: 0 1rem; }
  .combat-wip-body { width: 100%; max-width: 700px; min-width: 0; padding: 1.5rem 0 5rem; }
  .combat-wip-turnorder {
    display: flex; flex-flow: row wrap; justify-content: center; gap: 0.6rem 0.5rem;
    width: 100%; max-width: 700px; padding: 0.75rem 0 0;
  }
  /* No participants yet (empty/setup screen) leaves this with zero
     children -- collapse it instead of still reserving its padding above
     nothing. */
  .combat-wip-turnorder:empty { display: none; }
  .wip-turn-item { display: flex; flex-direction: column; align-items: center; cursor: pointer; }
  .wip-turn-portrait {
    position: relative; width: 42px; height: 42px;
    background: rgba(255,255,255,0.05); border: 2px solid transparent; box-sizing: border-box;
  }
  .wip-turn-item.focused .wip-turn-portrait { border-color: #5dade2; }
  .wip-turn-item.active .wip-turn-portrait { border-color: #FFD700; box-shadow: 0 0 5px rgba(255,215,0,0.5); }
  /* taking a reaction or an extra action -- red; the yellow stays on whose turn it is, where the turn goes back to */
  body.dm-console .combat-card-name { cursor: text; }
  .wip-name-input { font: inherit; color: inherit; background: rgba(0,0,0,0.35); border: 1px solid #FFD700; border-radius: 6px; padding: 0 0.3rem; width: 11em; max-width: 100%; }
  .wip-turn-item.reacting .wip-turn-portrait { border-color: #e74c3c; box-shadow: 0 0 7px rgba(231,76,60,0.75); }
  .wip-turn-item.spectating { opacity: 0.4; }
  /* border-radius/overflow live here (not on .wip-turn-portrait) so the
     reaction dot(s) below can sit fully outside the portrait's edge instead
     of being clipped into its corner. */
  .wip-turn-portrait-media { width: 100%; height: 100%; border-radius: 6px; overflow: hidden; }
  .wip-turn-portrait-media img, .wip-turn-portrait-media video { width: 100%; height: 100%; object-fit: contain; }
  /* One dot per available reaction, sitting on the portrait's top-right
     corner (partly outside it, not clipped into it) so a boss with multiple
     reactions can just get more .wip-turn-reaction-dot children here later --
     they grow leftwards from the corner. (Beside the portrait, as it was in
     the old vertical column, it would land on the neighbouring portrait in
     this horizontal strip.) Green = available, grey = used/unavailable. */
  .wip-turn-reaction {
    position: absolute; top: -4px; right: -4px;
    display: flex; flex-direction: row; align-items: center; gap: 3px;
  }
  .wip-turn-reaction-dot {
    width: 9px; height: 9px; border-radius: 50%; background: #2ecc71; box-shadow: 0 0 0 2px #14141f;
  }
  .wip-turn-reaction-dot.bonus { background: #f39c12; }
  .wip-turn-reaction-dot.used { background: #6b6b6b; }
  /* Holding an action (Hold Action) -- a blue dot, only while held. */
  .wip-turn-reaction-dot.held { background: #5dade2; display: none; }
  .wip-turn-reaction-dot.held.on { display: block; }
  /* How many live effects (conditions, stat changes, advantage...) this participant has,
     on the portrait's bottom-right corner -- hidden at zero. */
  .wip-turn-status-count {
    position: absolute; bottom: -4px; right: -4px; min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box;
    border-radius: 7px; background: #9b59b6; color: #fff; font-size: 0.6rem; font-weight: 700; line-height: 14px;
    text-align: center; box-shadow: 0 0 0 2px #14141f;
  }
  /* The DM console's own Events tile at the end of the turn order (battle-live.js's reminders) -- only the DM has it. */
  .wip-turn-item.wip-turn-events .wip-turn-portrait { display: flex; align-items: center; justify-content: center; font-size: 1.3rem;
    border-radius: 8px; border: 2px dashed rgba(255, 215, 0, 0.45); }
  .wip-turn-item.wip-turn-events.due .wip-turn-portrait { border-style: solid; border-color: #e67e22; box-shadow: 0 0 8px rgba(230, 126, 34, 0.7); }
  .wip-turn-events .wip-turn-status-count { background: #e67e22; }
  .wip-turn-name {
    font-size: 0.55rem; font-weight: 600; margin-top: 0.15rem; text-align: center;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 42px;
  }
  /* The single focused card's Reaction button -- sits in the name row, to
     the right of the type badges (see renderCombatCard's compactWip
     option), which is also where Init used to be (moved into the mods row
     instead). End Turn sits right after it on the creature's own turn (the option's endTurnAtTop). */
  .wip-react-btn {
    background: linear-gradient(135deg, #f1c40f, #e67e22); color: #1a1a1a;
    border: none; border-radius: 6px; padding: 0.3rem 0.7rem; font-size: 0.82rem; font-weight: 700; cursor: pointer;
  }
  .wip-react-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  /* Compact read-only info shown in the main area when the focused sidebar
     portrait isn't one of the viewer's own -- name/type/HP/VP/level only,
     no card, no actions. */
  .wip-foreign-focus {
    max-width: 360px; margin: 2rem auto; padding: 1.2rem; text-align: center;
    background: rgba(255,255,255,0.04); border-radius: 12px;
  }
  .wip-foreign-focus-name { font-size: 1.1rem; font-weight: 700; color: #FFD700; margin-bottom: 0.4rem; }
  .wip-foreign-focus-row { color: #cfd0e0; margin-top: 0.25rem; font-size: 0.95rem; }
  .wip-foreign-focus-statuses { display: flex; flex-wrap: wrap; gap: 0.3rem; justify-content: center; margin-top: 0.6rem; }
  .wip-foreign-focus-statuses .status-badge { cursor: pointer; }
  .wip-foreign-stats { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; margin: 0.6rem 0 0.2rem; }
  .wip-foreign-stats div { display: flex; flex-direction: column; align-items: center; padding: 0.25rem 0; border-radius: 6px; background: rgba(255,255,255,0.06); }
  .wip-foreign-stats span { font-size: 0.6rem; font-weight: 800; color: #a0a0c0; }
  .wip-foreign-stats strong { font-size: 0.95rem; }
  .wip-foreign-stats small { font-size: 0.65rem; color: #a0a0c0; }
  .wip-foreign-section { margin-top: 0.7rem; font-size: 0.68rem; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #FFD700; }
  .wip-foreign-ability { font-size: 0.82rem; color: #cfd0e0; margin-top: 0.25rem; text-align: left; }
  .wip-foreign-moves { display: flex; flex-wrap: wrap; gap: 0.3rem; justify-content: center; margin-top: 0.3rem; }
  .wip-foreign-moves span { font-size: 0.8rem; padding: 0.15rem 0.55rem; border-radius: 999px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); cursor: help; }
  /* The DM console's own column of "players can see" checkboxes, left of the focused card (see setOnDmFocusChange). */
  .wip-dm-row { display: flex; gap: 0.9rem; align-items: flex-start; }
  .wip-dm-row > #wipBattlePhase { flex: 1; min-width: 0; }
  /* An adventure: the map fills the page under the header (battle-map-popup.js inline). */
  .wip-adventure { height: calc(100vh - 150px); height: calc(100dvh - 150px); min-height: 360px; padding: 0 0.4rem 0.4rem; box-sizing: border-box; }
  /* ...and in the players' app the whole screen (the user's call, 2026-10-21): a slim bar, the map under it
     (adventure-map.js) -- over the app, like the PokéNav */
  .combat-wip-page.wip-adv-page { position: fixed; inset: 0; z-index: 900; width: auto; min-height: 0; margin: 0;
    display: flex; flex-direction: column; overflow: hidden; }
  .wip-adv-page .combat-wip-header-bar { flex: 0 0 auto; padding: 0.4rem 0.6rem; min-height: 2.6rem; }
  .wip-adv-page .combat-wip-title { font-size: 1rem; }
  .wip-adv-page .combat-wip-header-bar .combat-wip-btn-secondary, .wip-adv-page .combat-wip-header-bar .combat-wip-btn-danger {
    padding: 0.35rem 0.85rem; font-size: 0.85rem; }
  .wip-adv-page .combat-wip-layout { flex: 1 1 auto; min-height: 0; padding: 0; display: flex; }
  .wip-adv-page .combat-wip-turnorder { display: none; }
  /* never taller than the space left (min-height: 0): grown with the map, every zoom step made the map's box bigger,
     which zoomed it further -- straight to the most, with nothing to scroll and no way back out */
  .wip-adv-page .combat-wip-body { flex: 1 1 auto; min-height: 0; max-width: none; padding: 0; display: flex; overflow: hidden; }
  .wip-adv-page .wip-adventure { flex: 1 1 auto; height: auto; min-height: 0; padding: 0; position: relative; }
  .wip-foreign-focus-portrait { width: 140px; height: 140px; margin: 0 auto 0.8rem; }
  .wip-foreign-focus-portrait img, .wip-foreign-focus-portrait video { width: 100%; height: 100%; object-fit: contain; }
  /* Centered both ways within the viewport, not just horizontally --
     min-height keeps it clear of the header/footer chrome so a short
     "Battle Mode" panel doesn't just sit pinned to the top of a tall page. */
  .combat-wip-empty {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    min-height: 60vh; text-align: center; padding: 3rem 1rem;
  }
  .combat-wip-empty h2 { color: #FFD700; margin-bottom: 1.25rem; }
  /* _renderJoinOrSpectateChoice's own top bar -- that screen bypasses the shared
     header entirely (no session-in-progress chrome makes sense before a decision
     is even made), so its one way out gets its own minimal strip instead. */
  .combat-wip-join-choice-topbar { padding: 0.8rem 1rem 0; }
  .combat-wip-btn-primary, .combat-wip-btn-danger, .combat-wip-btn-secondary {
    border: none; border-radius: 6px; padding: 0.6rem 1.2rem; font-size: 0.95rem;
    font-weight: 600; cursor: pointer; color: #fff;
  }
  .combat-wip-btn-primary { background: linear-gradient(135deg, #27ae60, #1e8449); }
  .combat-wip-btn-danger { background: linear-gradient(135deg, #c0392b, #922b21); }
  .combat-wip-btn-secondary { background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); }
  .combat-wip-battle-type-choice {
    display: flex; flex-direction: row; gap: 1rem; max-width: 420px; margin: 0 auto 1.5rem;
  }
  .combat-wip-battle-type-choice label {
    flex: 1; display: flex; align-items: center; justify-content: center;
    background: rgba(255,255,255,0.05); border: 2px solid transparent; border-radius: 12px;
    padding: 1.8rem 0.75rem; cursor: pointer; font-size: 1.4rem; font-weight: 700;
    transition: border-color 0.15s, background-color 0.15s, color 0.15s;
  }
  /* Native radio hidden but still present (and still keyboard-focusable/
     tabbable) -- the label itself is the visible button, highlighted via
     :has() rather than needing separate JS to toggle a "selected" class. */
  .combat-wip-battle-type-choice input { position: absolute; opacity: 0; width: 0; height: 0; }
  .combat-wip-battle-type-choice label:has(input:checked) {
    border-color: #FFD700; background: rgba(255,215,0,0.12); color: #FFD700;
  }
  .combat-wip-section-label {
    font-size: 0.75rem; font-weight: 700; color: #a0a0c0; text-transform: uppercase;
    letter-spacing: 0.5px; margin: 1rem 0 0.4rem;
  }
  .combat-wip-add-form {
    display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center;
    background: rgba(255,255,255,0.05); border-radius: 8px; padding: 0.75rem; margin-bottom: 1rem;
  }
  .combat-wip-add-form input, .combat-wip-add-form select {
    background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0;
    border-radius: 4px; padding: 0.4rem 0.5rem; font-size: 0.85rem;
  }
  .combat-wip-add-form input[type="text"] { flex: 1; min-width: 100px; }
  .combat-wip-add-form input[type="number"] { width: 64px; }
  /* combat.js's own nested "Round X / ⚔️ Battle / End Combat" header --
     redundant with this page's own header (title + End Battle) and round
     tracking (no longer shown at all, per explicit direction), so hidden
     wholesale rather than picked apart piece by piece. */
  #wipBattlePhase .combat-header-bar { display: none; }
  /* Weather/Terrain -- explicitly parked for now, destination undecided. */
  #wipBattlePhase .combat-global-bar { display: none; }
  /* With that header and global bar both gone, .combat-page's own
     min-height:100vh (sized for the legacy page's full turn-order list)
     just leaves a lot of empty space below the one card now shown here --
     and its padding-top:3.5rem (there to clear its own now-hidden *fixed*
     header bar) leaves a big band of its burgundy background above the
     card instead, so both get zeroed here. */
  #wipBattlePhase .combat-page { min-height: 0; padding-top: 0; }
  .combat-wip-body { padding: 0.75rem 0 1.5rem; }
  /* A bit more room for the single focused card's portrait -- there's
     nothing else competing for that space anymore. */
  #wipBattlePhase .combat-card-img { width: 100px; height: 100px; }
  /* A PvP opponent's read-only card (see _renderForeignFocusFull) reuses
     combat.js's own card styling wholesale -- centered and width-capped like
     the old minimal .wip-foreign-focus panel it replaces, rather than
     stretching edge to edge the way the viewer's own (always the sole card
     shown) does. */
  .wip-foreign-focus-full { max-width: 700px; margin: 0 auto; padding: 0 0.8rem; }
  /* Damage/HP-VP Calculator stacks below the HP+VP rows instead of beside
     them (its own single-line text, set by the same compactWip option,
     needs the extra width that frees up). */
  #wipBattlePhase .hpvp-hpvp-left--stacked { flex-direction: column; align-items: stretch; }
  /* End Turn, moved below the moves section by the same option, centered
     rather than left-aligned like a plain block-level button defaults to. */
  #wipBattlePhase .combat-end-turn-bottom { display: block; width: fit-content; margin: 0.7rem auto 0.9rem; }

  /* ===================================================================================================================
     Card redesign (shared battle only -- the legacy local combat page keeps combat.js's own look). Same dark-navy glass
     as the battle map: one panel per card, the portrait in a ringed tile, big HP/VP bars, ability scores as tiles, each
     expanded section as its own sub-panel. Purely a style layer over combat.js's markup -- every button, input and
     data-* hook is untouched, so nothing about how the card works changes.
     =================================================================================================================== */
  #wipBattlePhase .combat-page { background: transparent; }
  #wipBattlePhase .battle-list { padding: 0.4rem 0.8rem 0.8rem; gap: 0.8rem; }
  #wipBattlePhase .combat-card {
    --ring: 140,170,255;
    background: linear-gradient(180deg, rgba(30,34,64,0.96), rgba(16,18,40,0.98));
    border: 1px solid rgba(var(--ring), 0.22); border-radius: 18px; overflow: hidden;
    box-shadow: 0 14px 40px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.05);
  }
  #wipBattlePhase .combat-card--active {
    --ring: 255,215,0;
    border: 1px solid rgba(255,215,0,0.75);
    box-shadow: 0 0 0 1px rgba(255,215,0,0.35), 0 0 28px rgba(255,215,0,0.22), 0 14px 40px rgba(0,0,0,0.55);
  }
  #wipBattlePhase .combat-card--fainted { opacity: 0.55; filter: grayscale(0.7); }

  /* ---- header ---- */
  #wipBattlePhase .combat-card-main {
    gap: 1rem; padding: 1rem 1.1rem 0.9rem; cursor: default;
    background: radial-gradient(ellipse at 0% 0%, rgba(var(--ring), 0.12), transparent 60%);
  }
  #wipBattlePhase .combat-card-img {
    width: 104px; height: 104px; border-radius: 16px; padding: 4px; box-sizing: border-box;
    background: radial-gradient(circle at 50% 30%, rgba(255,255,255,0.16), rgba(8,10,22,0.75) 75%);
    box-shadow: 0 0 0 2px rgba(var(--ring), 0.85), 0 0 18px -2px rgba(var(--ring), 0.6), inset 0 0 12px rgba(0,0,0,0.5);
  }
  #wipBattlePhase .combat-initiative-badge--under-portrait {
    margin-top: 0.35rem; font-size: 0.68rem; font-weight: 800; letter-spacing: 0.04em; color: #0b0d1a;
    background: rgb(var(--ring)); padding: 0.12rem 0.55rem; border-radius: 999px;
  }
  #wipBattlePhase .combat-card-name-row { gap: 0.45rem; margin-bottom: 0.55rem; }
  #wipBattlePhase .combat-card-name { font-size: 1.3rem; font-weight: 800; letter-spacing: 0.02em; color: #f4f6ff; }
  #wipBattlePhase .combat-card-level {
    font-size: 0.72rem; font-weight: 700; color: #b9c8ff; padding: 0.12rem 0.5rem; border-radius: 999px;
    background: rgba(140,170,255,0.14); border: 1px solid rgba(140,170,255,0.3);
  }
  #wipBattlePhase .combat-card-name-row .type-badge { border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.68rem; letter-spacing: 0.05em; }
  #wipBattlePhase .wip-card-turn-btns { margin-left: auto; display: inline-flex; align-items: center; gap: 0.45rem; }
  #wipBattlePhase .wip-card-turn-btns > button { white-space: nowrap; }
  /* A phone: the pair takes the whole row, half each, instead of running past the card's edge. */
  @media (max-width: 520px) {
    #wipBattlePhase .wip-card-turn-btns { margin-left: 0; width: 100%; }
    #wipBattlePhase .wip-card-turn-btns > button { flex: 1 1 0; padding-left: 0.5rem; padding-right: 0.5rem; }
  }
  #wipBattlePhase .wip-react-btn {
    border-radius: 999px; padding: 0.35rem 0.9rem; font-weight: 700;
    background: linear-gradient(135deg, #f1c40f, #d68910); color: #1a1300; border: none; box-shadow: 0 0 14px rgba(241,196,15,0.35);
  }
  #wipBattlePhase .wip-react-btn:disabled { background: rgba(255,255,255,0.08); color: #8a8fb0; box-shadow: none; }
  #wipBattlePhase .wip-hold-btn, #wipBattlePhase .wip-held-btn {
    border-radius: 999px; padding: 0.35rem 0.9rem; font-size: 0.82rem; font-weight: 700; cursor: pointer;
    background: linear-gradient(135deg, #5dade2, #2e86c1); color: #06121c; border: none; box-shadow: 0 0 14px rgba(93,173,226,0.35);
  }
  #wipBattlePhase .wip-hold-btn { background: rgba(93,173,226,0.16); color: #cfe6f7; border: 1px solid rgba(93,173,226,0.6); box-shadow: none; }
  #wipBattlePhase .wip-hold-btn:disabled, #wipBattlePhase .wip-held-btn:disabled { background: rgba(255,255,255,0.08); color: #8a8fb0; border-color: transparent; box-shadow: none; cursor: not-allowed; }

  /* AC chip + HP / VP bars */
  #wipBattlePhase .combat-card-stats-group { background: none; padding: 0; margin-bottom: 0.65rem; display: flex; flex-direction: column; gap: 0.45rem; }
  #wipBattlePhase .combat-card-ac-line {
    align-self: flex-start; font-size: 0.78rem; color: #cfd6ff; margin: 0; padding: 0.2rem 0.65rem; border-radius: 999px;
    background: rgba(140,170,255,0.12); border: 1px solid rgba(140,170,255,0.28);
  }
  #wipBattlePhase .combat-card-ac-line::before { content: '🛡 '; }
  #wipBattlePhase .combat-card-stats-group .combat-card-stats-row { display: grid; grid-template-columns: 1fr 1fr; gap: 0.7rem; font-size: 0.8rem; }
  #wipBattlePhase .stat-bar-wrap { flex-wrap: wrap; gap: 0.15rem 0.35rem; color: #a9b0d6; }
  #wipBattlePhase .stat-bar-wrap strong { color: #f4f6ff; font-size: 0.95rem; }
  #wipBattlePhase .mini-bar { flex-basis: 100%; width: auto; height: 8px; border-radius: 999px; background: rgba(255,255,255,0.08); box-shadow: inset 0 1px 2px rgba(0,0,0,0.5); }
  #wipBattlePhase .mini-bar-fill { border-radius: 999px; }
  #wipBattlePhase .hp-bar { background: linear-gradient(90deg, #27ae60, #58d68d); box-shadow: 0 0 8px rgba(46,204,113,0.55); }
  #wipBattlePhase .vp-bar { background: linear-gradient(90deg, #2e86de, #5dade2); box-shadow: 0 0 8px rgba(52,152,219,0.55); }

  /* ability scores as tiles */
  #wipBattlePhase .combat-mods-row { grid-template-columns: repeat(6, 1fr); gap: 0.35rem; font-size: 0.74rem; color: #d7dcff; }
  #wipBattlePhase .combat-mods-row > span {
    display: flex; flex-direction: column; align-items: center; line-height: 1.2; padding: 0.3rem 0.1rem; border-radius: 10px;
    background: rgba(255,255,255,0.04); border: 1px solid rgba(140,170,255,0.14); font-weight: 700;
  }
  #wipBattlePhase .combat-mods-row small { color: #8f97c4; font-weight: 600; margin: 0; }

  /* footer: live status badges */
  #wipBattlePhase .combat-card-footer { background: rgba(0,0,0,0.18); border-top: 1px solid rgba(140,170,255,0.12); padding: 0.5rem 1.1rem; min-height: 0; }
  #wipBattlePhase .combat-card-footer:has(.combat-status-badges:empty) { display: none; }
  #wipBattlePhase .status-badge { border-radius: 999px; }

  /* ---- expanded sections: each its own sub-panel ---- */
  #wipBattlePhase .combat-card-expanded { background: none; border-top: none; padding: 0.3rem 0.8rem 0.4rem; display: flex; flex-direction: column; gap: 0.6rem; }
  #wipBattlePhase .expanded-feats-section,
  #wipBattlePhase .expanded-info-section,
  #wipBattlePhase .expanded-hpvp-section,
  #wipBattlePhase .expanded-stats-adj-section,
  #wipBattlePhase .expanded-status-section,
  #wipBattlePhase .expanded-trainer-actions,
  #wipBattlePhase .expanded-moves-section {
    padding: 0.75rem 0.85rem; border: 1px solid rgba(140,170,255,0.13); border-radius: 14px; background: rgba(255,255,255,0.025);
  }
  #wipBattlePhase .expanded-section-label {
    display: flex; align-items: center; gap: 0.45rem; font-size: 0.68rem; letter-spacing: 0.14em; color: #9fb0ff; margin-bottom: 0.55rem;
  }
  #wipBattlePhase .expanded-section-label::before { content: ''; width: 3px; height: 0.85rem; border-radius: 2px; background: rgb(var(--ring)); box-shadow: 0 0 6px rgba(var(--ring), 0.8); }
  #wipBattlePhase .info-row { font-size: 0.85rem; padding: 0.2rem 0; }
  #wipBattlePhase .info-row + .info-row { border-top: 1px solid rgba(255,255,255,0.05); }
  #wipBattlePhase .info-label { color: #8f97c4; min-width: 92px; }

  /* steppers */
  #wipBattlePhase .hpvp-stat-label { color: #b9c8ff; min-width: 26px; }
  #wipBattlePhase .hpvp-btn, #wipBattlePhase .stat-delta-btn {
    width: 30px; height: 30px; border-radius: 50%; border: 1px solid rgba(140,170,255,0.3);
    background: rgba(140,170,255,0.1); color: #e8ecff; font-weight: 700; transition: background 0.12s, transform 0.08s;
  }
  #wipBattlePhase .stat-delta-btn { width: 26px; height: 26px; }
  #wipBattlePhase .hpvp-btn:hover, #wipBattlePhase .stat-delta-btn:hover { background: rgba(255,215,0,0.28); }
  #wipBattlePhase .hpvp-btn:active, #wipBattlePhase .stat-delta-btn:active { transform: scale(0.92); }
  #wipBattlePhase .hpvp-input, #wipBattlePhase .stat-adjust-val {
    background: rgba(8,10,22,0.6); border: 1px solid rgba(140,170,255,0.25); border-radius: 10px; color: #f4f6ff; font-weight: 700; padding: 0.3rem;
  }
  #wipBattlePhase .hpvp-input:focus, #wipBattlePhase .stat-adjust-val:focus { outline: none; border-color: #FFD700; box-shadow: 0 0 0 2px rgba(255,215,0,0.25); }
  #wipBattlePhase .hpvp-hpvp-right { border-left-color: rgba(140,170,255,0.15); }
  #wipBattlePhase .combat-type-calc-btn { border-radius: 999px; }
  #wipBattlePhase .stat-adjust-grid { gap: 0.5rem; }
  #wipBattlePhase .stat-adjust-item { background: rgba(255,255,255,0.03); border: 1px solid rgba(140,170,255,0.12); border-radius: 12px; padding: 0.45rem 0.5rem; }
  #wipBattlePhase .stat-adjust-name { color: #d7dcff; }

  /* status + trainer actions */
  #wipBattlePhase .add-status-btn, #wipBattlePhase .combat-trainer-action-btn {
    border-radius: 999px; background: rgba(140,170,255,0.08); border: 1px solid rgba(140,170,255,0.25); color: #e8ecff; transition: background 0.12s;
  }
  #wipBattlePhase .add-status-btn:hover, #wipBattlePhase .combat-trainer-action-btn:hover { background: rgba(255,215,0,0.2); }
  #wipBattlePhase .status-remove-hint { color: #8f97c4; }

  /* the card is always open here -- nothing to click on the card itself */
  #wipBattlePhase .combat-card-main { cursor: default; }

  /* basic actions: Disengage (everyone), Attack (trainers) */
  #wipBattlePhase .expanded-basic-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  #wipBattlePhase .combat-basic-action-btn {
    flex: 1 1 140px; padding: 0.55rem 0.9rem; border-radius: 12px; font-size: 0.92rem; font-weight: 700; cursor: pointer;
    background: linear-gradient(135deg, rgba(93,173,226,0.22), rgba(93,173,226,0.1)); border: 1px solid rgba(93,173,226,0.5); color: #e8ecff;
    transition: background 0.12s;
  }
  #wipBattlePhase .combat-basic-action-btn[data-action="attack"] { background: linear-gradient(135deg, rgba(231,76,60,0.28), rgba(231,76,60,0.12)); border-color: rgba(231,76,60,0.55); }
  #wipBattlePhase .combat-basic-action-btn:hover:not(:disabled) { background: rgba(255,215,0,0.2); }
  #wipBattlePhase .combat-basic-action-btn:disabled { opacity: 0.4; cursor: not-allowed; }

  /* moves as a grid of type-coloured buttons */
  #wipBattlePhase .expanded-moves-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 0.5rem; }
  #wipBattlePhase .combat-move-row { display: block; }
  #wipBattlePhase .combat-move-item {
    width: 100%; padding: 0.55rem 0.7rem; border-radius: 12px; font-size: 0.85rem; font-weight: 800; text-align: center;
    box-shadow: 0 4px 12px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.25); transition: transform 0.08s, filter 0.12s;
  }
  #wipBattlePhase .combat-move-item:not(:disabled):not(.combat-move-item--display):hover { filter: brightness(1.12); transform: translateY(-1px); }
  #wipBattlePhase .combat-move-item--display { box-sizing: border-box; }

  /* End Turn */
  #wipBattlePhase .end-turn-btn {
    border-radius: 999px; padding: 0.55rem 1.6rem; font-size: 0.95rem; font-weight: 800; letter-spacing: 0.03em;
    background: linear-gradient(135deg, #f39c12, #d35400); box-shadow: 0 0 18px rgba(230,126,34,0.45);
  }
  #wipBattlePhase .combat-end-turn-bottom { margin: 0.4rem auto 1rem; }
  /* End Turn in the name row, right after Reaction -- the same orange pill, sized to sit beside it. */
  #wipBattlePhase .wip-end-turn-top { padding: 0.35rem 1rem; font-size: 0.85rem; white-space: nowrap; }


  /* ---- ability tiles you click to edit (replaces the separate Modify Stats section) ---- */
  #wipBattlePhase .stat-tiles { align-items: start; }
  #wipBattlePhase .stat-tile {
    display: flex; flex-direction: column; align-items: center; line-height: 1.2; padding: 0.3rem 0.1rem; border-radius: 10px;
    background: rgba(255,255,255,0.04); border: 1px solid rgba(140,170,255,0.14); font-weight: 700;
  }
  #wipBattlePhase .stat-tile--editable { padding: 0; }
  #wipBattlePhase .stat-tile-toggle {
    all: unset; box-sizing: border-box; width: 100%; padding: 0.3rem 0.1rem; cursor: pointer; border-radius: 10px;
    display: flex; flex-direction: column; align-items: center; line-height: 1.2; font-weight: 700; font-size: 0.74rem; color: #d7dcff;
  }
  #wipBattlePhase .stat-tile-toggle small { color: #8f97c4; font-weight: 600; }
  #wipBattlePhase .stat-tile--editable:hover { border-color: rgba(255,215,0,0.55); background: rgba(255,215,0,0.08); }
  #wipBattlePhase .stat-tile.editing { border-color: #FFD700; box-shadow: 0 0 0 2px rgba(255,215,0,0.22); background: rgba(255,215,0,0.1); }
  #wipBattlePhase .stat-tile-editor {
    grid-column: 1 / -1; display: flex; align-items: center; justify-content: center; gap: 0.45rem; padding: 0.35rem 0.5rem;
    border-radius: 12px; background: rgba(255,215,0,0.06); border: 1px solid rgba(255,215,0,0.35);
  }
  #wipBattlePhase .stat-tile-editor-label { font-weight: 800; font-size: 0.78rem; color: #FFD700; letter-spacing: 0.06em; }
  #wipBattlePhase .stat-tile-editor .stat-adjust-val { width: 54px; text-align: center; }
  #wipBattlePhase .stat-tile-editor .stat-tile-done {
    all: unset; cursor: pointer; margin-left: 0.3rem; font-size: 0.75rem; font-weight: 700; padding: 0.25rem 0.75rem; border-radius: 999px;
    background: rgba(255,215,0,0.2); color: #FFD700;
  }


  /* ---- HP / VP / AC / Crit edited in place (replaces the Adjust Stats section) ---- */
  #wipBattlePhase .stat-bar-toggle {
    all: unset; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: 0.15rem 0.35rem; cursor: pointer;
    padding: 0.3rem 0.45rem; margin: -0.3rem -0.45rem; border-radius: 10px; color: #a9b0d6; font-size: 0.8rem; border: 1px solid transparent;
  }
  #wipBattlePhase .stat-bar-toggle:hover { background: rgba(255,215,0,0.06); border-color: rgba(255,215,0,0.35); }
  #wipBattlePhase .stat-bar-toggle.editing { background: rgba(255,215,0,0.08); border-color: #FFD700; }
  #wipBattlePhase .stat-bar-toggle .mini-bar { flex-basis: 100%; }
  #wipBattlePhase .stat-bar-label strong { color: #f4f6ff; font-size: 0.95rem; }
  #wipBattlePhase .combat-card-portrait-col .combat-card-ac-line--under-portrait {
    display: inline-flex; flex-direction: row; align-items: center; gap: 0.25rem; white-space: nowrap; line-height: 1.2;
    font-family: inherit; font-size: 0.72rem; color: #cfd6ff; padding: 0.18rem 0.6rem; border-radius: 999px;
    background: rgba(140,170,255,0.12); border: 1px solid rgba(140,170,255,0.28); margin-top: 0.3rem;
  }
  #wipBattlePhase .combat-card-portrait-col .combat-card-ac-line--under-portrait strong { color: #f4f6ff; }
  #wipBattlePhase .stat-chip-toggle { cursor: pointer; }
  #wipBattlePhase .stat-chip-toggle:hover { border-color: rgba(255,215,0,0.55); background: rgba(255,215,0,0.1); }
  #wipBattlePhase .stat-chip-toggle.editing { border-color: #FFD700; box-shadow: 0 0 0 2px rgba(255,215,0,0.22); }
  #wipBattlePhase .chip-crit::before { content: '🎯 '; }
  #wipBattlePhase .combat-card-portrait-col .combat-card-ac-line + .combat-card-ac-line { margin-top: 0.25rem; }
  #wipBattlePhase .stat-tile-editor { margin-top: 0.5rem; }
  #wipBattlePhase .stat-tile-editor .hpvp-input { width: 58px; text-align: center; }
  /* the calculator: a small tile under the AC / Crit chips */
  #wipBattlePhase .combat-card-portrait-col .calc-tile {
    margin-top: 0.45rem; width: 100%; min-width: 0; align-self: stretch; display: flex; flex-direction: row; align-items: center;
    justify-content: center; gap: 0.4rem; padding: 0.35rem 0.5rem; border-radius: 12px; line-height: 1.15; text-align: left;
    font-family: inherit; font-size: 0.66rem; font-weight: 800; letter-spacing: 0.03em; cursor: pointer;
    transition: transform 0.08s, filter 0.12s, box-shadow 0.12s;
  }
  #wipBattlePhase .calc-tile--damage {
    color: #ffd8a8; background: linear-gradient(135deg, rgba(243,156,18,0.28), rgba(211,84,0,0.22));
    border: 1px solid rgba(243,156,18,0.6); box-shadow: 0 0 12px rgba(243,156,18,0.18);
  }
  #wipBattlePhase .calc-tile--hpvp {
    color: #c8f7d4; background: linear-gradient(135deg, rgba(46,204,113,0.26), rgba(30,132,73,0.2));
    border: 1px solid rgba(46,204,113,0.6); box-shadow: 0 0 12px rgba(46,204,113,0.16);
  }
  #wipBattlePhase .calc-tile--types {
    color: #d6e4ff; background: linear-gradient(135deg, rgba(93,173,226,0.26), rgba(91,44,111,0.22));
    border: 1px solid rgba(93,173,226,0.6); box-shadow: 0 0 12px rgba(93,173,226,0.16);
  }
  #wipBattlePhase .calc-tile:hover { filter: brightness(1.18); transform: translateY(-1px); }
  #wipBattlePhase .calc-tile:active { transform: scale(0.96); }
  #wipBattlePhase .calc-tile-icon { font-size: 1.05rem; }

  /* AC under Init */
  #wipBattlePhase .combat-card-ac-line--under-portrait { align-self: center; margin-top: 0.3rem; white-space: nowrap; font-size: 0.72rem; padding: 0.15rem 0.5rem; }

  /* compact moves: three to a row */
  #wipBattlePhase .expanded-moves-list { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.4rem; }
  #wipBattlePhase .combat-move-item {
    min-height: 2.7rem; padding: 0.6rem 0.55rem; font-size: 0.84rem; border-radius: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    box-shadow: 0 5px 14px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.3), inset 0 -3px 0 rgba(0,0,0,0.18);
  }
  #wipBattlePhase .combat-move-item:not(:disabled):not(.combat-move-item--display):active { transform: translateY(1px); box-shadow: 0 2px 6px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.3); }
  @media (max-width: 560px) {
    #wipBattlePhase .expanded-moves-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }

  @media (max-width: 560px) {
    #wipBattlePhase .combat-mods-row { grid-template-columns: repeat(3, 1fr); }
    #wipBattlePhase .combat-card-img { width: 84px; height: 84px; }
    #wipBattlePhase .combat-card-name { font-size: 1.1rem; }
  }
`;

// Reuses .bmap-cell/.bmap-token's exact rules from battle-map-popup.js (same
// class names, same properties) so the placement screen looks like the same
// map surface the popup and kiosk screen show -- defined again here (rather
// than only relying on battle-map-popup.js's injected <head> styles) so this
// page works even if that popup has never been opened yet this session.
const PLACEMENT_CSS = `
  .placement-page { min-height: 100vh; background: #14141f; color: #e0e0e0; font-family: inherit; }
  .placement-header-bar {
    position: relative; display: flex; align-items: center; justify-content: center;
    padding: 0.75rem 1rem; background: rgba(0,0,0,0.3); border-bottom: 1px solid rgba(255,255,255,0.1);
  }
  .placement-back-btn {
    position: absolute; left: 1rem; top: 50%; transform: translateY(-50%);
    background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0;
    border-radius: 6px; padding: 0.4rem 0.8rem; font-size: 0.85rem; font-weight: 600; cursor: pointer;
  }
  .placement-title { font-size: 1.2rem; font-weight: 700; color: #FFD700; text-transform: uppercase; letter-spacing: 1px; }
  .placement-body { max-width: 640px; margin: 0 auto; padding: 1.5rem 1rem 3rem; text-align: center; }
  .placement-prompt { font-size: 1.05rem; margin-bottom: 1rem; }
  .placement-prompt strong { color: #FFD700; }
  .placement-actions { min-height: 2.6rem; margin-bottom: 0.75rem; }
  .placement-confirm-btn {
    background: linear-gradient(135deg, #27ae60, #1e8449); border: none; border-radius: 6px;
    color: #fff; font-weight: 700; font-size: 0.95rem; padding: 0.55rem 1.4rem; cursor: pointer;
  }
  /* Stage, grid, cells and tokens are styled by battle-map-view.js (shared with the in-app map popup), injected in
     renderPlacementPhase. aspect-ratio is set inline from the board's own cols/rows so cells stay square. */
  .placement-bg-picker { margin-top: 1rem; text-align: center; }
  .placement-bg-picker label { display: block; font-size: 0.8rem; color: #a0a0c0; margin-bottom: 0.4rem; }
  .placement-bg-picker select {
    background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0;
    border-radius: 6px; padding: 0.5rem 0.7rem; font-size: 0.9rem; min-width: 200px;
  }
  .placement-grid-size-row { display: flex; align-items: center; justify-content: center; gap: 0.4rem; }
  .placement-grid-size-row input {
    background: #1e1e2e; border: 1px solid rgba(255,255,255,0.2); color: #e0e0e0;
    border-radius: 6px; padding: 0.4rem 0.5rem; font-size: 0.9rem; text-align: center;
  }
  .placement-grid-size-row span { color: #a0a0c0; }
  .placement-grid-size-row button {
    background: linear-gradient(135deg, #8e44ad, #5b2c6f); border: none; color: #fff;
    border-radius: 6px; padding: 0.4rem 0.8rem; font-size: 0.85rem; font-weight: 600; cursor: pointer;
  }
  .placement-actions { display: flex; align-items: center; justify-content: center; gap: 0.6rem; flex-wrap: wrap; }
  .placement-rotate { display: inline-flex; gap: 0.3rem; }
  .placement-rotate-btn {
    border: none; border-radius: 999px; min-width: 2.4rem; height: 2.4rem; font-size: 1.1rem; font-weight: 700; cursor: pointer;
    background: rgba(255,255,255,0.1); color: #e8ecff;
  }
  .placement-rotate-btn:hover { background: rgba(255,215,0,0.28); }
  .placement-rotate-btn:disabled { opacity: 0.35; cursor: default; }
  .placement-alt-label { min-width: 3.6rem; text-align: center; font-size: 0.85rem; font-weight: 700; color: #9fd8ff; align-self: center; }
  .placement-alt-badge { position: absolute; right: -4px; bottom: -6px; z-index: 3; padding: 0 5px; border-radius: 8px; font-size: 0.7rem; font-weight: 800;
    background: #1a2a40; color: #9fd8ff; border: 1px solid #9fd8ff; pointer-events: none; }
  .placement-token.ghost { opacity: 0.5; }
  .placement-token.ghost .placement-token-portrait { outline-color: rgba(255,215,0,0.55); }
  .placement-token.staged { opacity: 0.85; }
  .placement-token.staged .placement-token-portrait { outline: 2px dashed #27ae60; outline-offset: 3px; animation: placementPulse 1.1s ease-in-out infinite; }
  @keyframes placementPulse { 0%, 100% { outline-color: #27ae60; } 50% { outline-color: rgba(39,174,96,0.3); } }
`;

let session = null;
let combatUpdateHandler = null;
let moveDataHandler = null; // the move data arriving after the battle was drawn (see attachCombatWipListeners)

// Joining a fight reuses combat.js's actual Setup + Initiative phases
// (trainer auto-included, pick one lead Pokémon, roll a d20) instead of a
// separate ad-hoc picker -- see js/pages/combat.js's renderSetupPhase/
// attachSetupListeners/renderInitiativePhase/attachInitiativeListeners,
// exported with optional callback params specifically for this reuse (their
// default, no-callback behavior is untouched, still driving the legacy
// local-only combat page exactly as before). This is purely local UI state
// for *this device's* own join process -- separate from the shared
// `session` above -- until it completes and pushes to the server.
// Whether this device is watching the active session without owning any
// participant in it -- set only by an explicit "Spectate" choice (see
// _renderJoinOrSpectateChoice), never inferred, so a trainer who genuinely
// hasn't joined yet still gets steered into the join flow by default.
// Reset back to false whenever the session ends, so the next battle asks
// again rather than silently spectating forever.
let _spectating = false;
// True from the moment THIS device's own Create Battle click fires until the
// live push echoing that exact creation is consumed (see combatUpdateHandler) --
// the one case where auto-switching into the join flow on a live push is
// actually wanted, since the player just asked for it themselves.
let _justCreatedSession = false;
let _joinStage = null; // null | 'setup' | 'initiative' | 'placement'
let _joinState = null; // { combatants: [trainerCombatant, activePokemon] } while in 'initiative'
let _placementQueue = []; // participant ids this trainer still needs to place, while in 'placement'
let _hoverGhosts = {}; // participantId -> {col,row} live previews from OTHER players, while in 'placement'
let _hoverThrottle = null;
let _placementHoverHandler = null;
let _placementKeyHandler = null;
// The cell the player has clicked but not yet confirmed for the CURRENT
// placement-queue entry -- placement no longer locks in on click; clicking
// a cell only stages a preview (which can be changed by clicking elsewhere)
// until the confirm button is pressed. Reset to null on every queue advance.
let _stagedPosition = null; // {col, row} | null

// The pokemonKey (e.g. "pokemon3") for whichever party Pokémon this device
// chose during Setup -- remembered so the battle view can rebuild the same
// rich local combatant (full stat block, moves, items -- everything
// buildPokemonCombatant already knows how to compute from sessionStorage)
// on every re-render, the same way the legacy combat.js page does. Only
// meaningful for the current trainer's own cards; every other participant's
// card is a lightweight stand-in (see _syncLocalCombatState below).
// Pokemon name -> its sessionStorage pokemon_* key. One per Pokemon: a trainer can switch between several in one battle.
const _myPokemonKeys = new Map();

// ---------------------------------------------------------------------------
// Battle view -- once placement is done, the normal view renders combat.js's
// ACTUAL renderBattlePhase/attachBattleListeners (the full existing tool:
// click-to-expand cards, moves list, HP/VP/AC/stat adjusters, status
// effects, type calculator, inventory, trainer buffs, switching Pokémon --
// everything), operating on a *local mirror* of the shared session rather
// than the legacy page's own 'combatState' key (see setCombatStateKey/
// setOnCombatStateSave, both exported from combat.js specifically for this).
// This device's own combatants keep their full local object (recharge
// states, status effects, Stockpile stacks, expand state) across every
// server push; only HP/VP are kept in sync both directions -- pulled in
// from the server on every push, and pushed back up whenever combat.js's
// own engine changes them locally (VP cost of a move, Ingrain/direct/drain
// heals, manual adjusters). Everything else (status effects, recharge
// tracking, Stockpile) intentionally stays local-only for now, same
// boundary use-move's own docstring already draws server-side.
// ---------------------------------------------------------------------------
const WIP_COMBAT_STATE_KEY = 'wipCombatState';
let _battleSyncActive = false;
let _myParticipantIds = new Set();
// Manual stat edits (AC, ability scores + modifiers, crit modifier) made on this device's own
// cards, pushed to the server so every other player's popups read the same values -- see
// stat-sync.js. The card's numbers include live status effects; what's sent is the base.
const _baseStatSync = createBaseStatSync((id, stats) => CombatAPI.updateBaseStats(id, stats));
let _lastSyncedStats = {}; // participantId -> {hp, vp} last pushed to the server, to dedupe redundant pushes
let _lastSyncedRecharge = {}; // combatantId -> KnownMoves string last written to the DB, same dedupe reasoning

function _needsToJoin(state) {
  if (_dmName) return false; // the DM adds creatures from the console, never through the players' join flow
  const name = _currentTrainerName();
  if (!name) return false;
  // An adventure (the DM console's Adventure module) is joined with the trainer alone, a Pokemon is optional.
  if (_isAdventure(state)) return !Object.values(state.participants).some(p => p.owner === name);
  // No Pokemon of theirs in it -- not even benched: never joined, or a join that broke after the trainer went in (the
  // join is then offered again, and adds only what's missing).
  return !Object.values(state.participants).some(p => p.owner === name && p.combatantType !== 'trainer');
}

/** The DM's adventure: the battle map without a battle -- the players walk their trainer (and maybe one Pokemon) around on
 * it, no turns, no initiative (routes_combat.py's start_adventure). This page shows just the map for it. */
function _isAdventure(state = session) {
  return !!state?.active && state.battleType === 'adventure';
}

let _prefetchedAllBackgrounds = false; // fire the list+warm pass at most once per page load

/** Warms the browser's cache for EVERY available battle background, not
 * just whichever one (if any) is already chosen -- the first player into
 * a session is the one who'll actually pick a background once they reach
 * Placement, so there's no single "the" URL to prefetch yet at this point.
 * Shares _backgroundOptionsCache with _populateBackgroundSelect (see
 * below) so whichever of the two runs first saves the other a redundant
 * list-backgrounds call. */
async function _prefetchAllBackgrounds() {
  if (_prefetchedAllBackgrounds) return;
  _prefetchedAllBackgrounds = true;
  if (!_backgroundOptionsCache) {
    try {
      const result = await CombatAPI.listBackgrounds();
      _backgroundOptionsCache = result.status === 'success' ? result.backgrounds : [];
    } catch {
      _backgroundOptionsCache = [];
    }
  }
  _backgroundOptionsCache.forEach(b => prefetchSprite(b.url).catch(() => {}));
}

// The trainer card's battle button opens this page for battles and the DM's adventure alike (the user's call,
// 2026-10-22: the separate map button is gone) -- an adventure is joined straight away, no "join or spectate" question.
export async function renderCombatWip() {
  const result = await CombatAPI.getState();
  session = result.status === 'success' ? result.data : { active: false };
  setAbilitySession(session); // ability-mods.js reads weather, round and positions from it
  _preloadClips(session);
  _reminderLogSeen = session.log?.length || 0; // only reminders from now on pop up
  return _renderCurrentView();
}

// Ability reminders (routes_combat.py's _ability_reminder): each new one addressed to this trainer (`notify`) pops up
// at the bottom for a few seconds -- they stay in the battle log for everyone.
let _reminderLogSeen = 0;

function _showNewAbilityReminders(s) {
  const log = s?.log || [];
  if (log.length < _reminderLogSeen) _reminderLogSeen = 0; // a new battle
  const me = _currentTrainerName();
  const fresh = log.slice(_reminderLogSeen).filter(e => e.type === 'ability-reminder' && (e.notify || []).includes(me));
  _reminderLogSeen = log.length;
  fresh.forEach(e => _abilityToast(e.text));
}

function _abilityToast(text) {
  let box = document.getElementById('abilityToastBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'abilityToastBox';
    box.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:10050;display:flex;'
      + 'flex-direction:column;gap:6px;width:min(92vw,420px);pointer-events:none;';
    document.body.appendChild(box);
  }
  const toast = document.createElement('div');
  toast.style.cssText = 'background:rgba(30,30,46,0.96);color:#ffd76b;border:1px solid #ffd76b;border-radius:10px;'
    + 'padding:8px 12px;font-size:0.85rem;line-height:1.3;box-shadow:0 4px 14px rgba(0,0,0,0.4);pointer-events:auto;cursor:pointer;';
  toast.textContent = `💡 ${text}`;
  const close = () => toast.remove();
  toast.addEventListener('click', close);
  box.appendChild(toast);
  setTimeout(close, 10000);
}

// Whether the page was last drawn for an adventure (true), a battle (false) or nothing running (null): a battle pauses
// a running adventure and the adventure comes back when it ends (routes_combat.py's _pause_adventure, the user's call,
// 2026-10-22) -- each switch draws the page again for what's on now.
let _drawnAdventure = null;

function _renderCurrentView() {
  _drawnAdventure = session?.active ? _isAdventure() : null;
  // An adventure joined earlier but not placed yet (the page was reloaded or left mid-placement): place them first.
  if (_isAdventure() && !_dmName && !_joinStage && !_spectating) {
    const me = _currentTrainerName();
    const unplaced = Object.values(session.participants || {}).filter(p => p.owner === me && !p.placed && p.status !== 'spectating').map(p => p.id);
    if (unplaced.length) { _placementQueue = unplaced; _joinStage = 'placement'; }
  }
  // A battle started on the adventure's map: this player's creatures are already in it, where they stood
  // (routes_combat.py's _carry_players_in) -- only their initiative is asked for.
  if (session?.active && !_isAdventure() && !_dmName && !_joinStage && !_spectating) {
    const me = _currentTrainerName();
    const toRoll = Object.values(session.participants || {}).filter(p => p.owner === me && p.needsInitiative);
    if (toRoll.length) {
      _joinState = {
        rollOnly: true,
        combatants: toRoll.map(p => {
          const score = Number.isFinite(p.initiativeScore) ? p.initiativeScore : (p.dexMod || 0);
          return { id: p.id, name: p.name, image: p.image, level: p.level, initiativeScore: score, initiativeTotal: score };
        }),
      };
      _joinStage = 'initiative';
    }
  }
  const inJoinFlow = _joinStage === 'setup' || _joinStage === 'initiative' || _joinStage === 'placement';

  if (!_dmName) {
    // The DM hasn't opened the adventure for joining / placing yet: wait for it.
    if (_isAdventure() && session.adventure?.canJoin === false && (inJoinFlow || _needsToJoin(session)) && !_spectating) {
      return _renderAdventureWait('closed');
    }
    // An adventure on: the battle button joins it -- straight to picking who comes along.
    if (_isAdventure() && _needsToJoin(session) && !inJoinFlow && !_spectating) _joinStage = 'setup';
  }

  // Needs-to-join but hasn't picked a side yet (join vs. just watch) --
  // ask, rather than assuming everyone wants to play. Only reached once per
  // session (picking either option moves past this: 'setup' starts
  // inJoinFlow, Spectate sets _spectating).
  const joining = _joinStage === 'setup' || _joinStage === 'initiative' || _joinStage === 'placement';
  if (session.active && !_spectating && _needsToJoin(session) && !joining) {
    return _renderJoinOrSpectateChoice();
  }

  if (session.active && !_spectating && joining) {
    // Start warming the browser's cache for every available background now
    // -- Setup/Initiative give a real few seconds of "picking a Pokemon,
    // entering initiative" time, so by the time this trainer actually
    // reaches Placement (where one gets picked, possibly by them if
    // they're first in) it's very likely already local instead of a
    // multi-MB fetch stalling that screen's first paint.
    _prefetchAllBackgrounds();
    if (_joinStage === 'initiative' && _joinState) {
      return renderInitiativePhase(_joinState);
    }
    if (_joinStage === 'placement' && _placementQueue.length) {
      return renderPlacementPhase(session, _placementQueue[0]);
    }
    return renderSetupPhase({ showWipButton: false, adventure: _isAdventure() });
  }

  _joinStage = null;
  _joinState = null;
  _placementQueue = [];
  _hoverGhosts = {};
  if (!session.active) _spectating = false;

  return `
    <div class="combat-wip-page${_isAdventure() && !_dmName ? ' wip-adv-page' : ''}">
      <style>${WIP_CSS}</style>
      <div class="combat-wip-header-bar">
        <div id="wipHeaderLeftBtn"></div>
        <div class="combat-wip-title" id="wipHeaderTitle"></div>
        <div id="wipHeaderEndBtn"></div>
      </div>
      <div class="combat-wip-layout">
        <div class="combat-wip-turnorder" id="wipTurnOrder"></div>
        <div class="combat-wip-body" id="combatWipBody">${renderBody(session)}</div>
      </div>
      <div class="wip-log-fab${_dmName ? ' wip-log-fab--screen' : ''}" id="wipLogFab"></div>
    </div>`;
}

/** Shown once, the first time this trainer sees an active session they
 * haven't joined -- join with your own trainer/Pokémon (the existing Setup
 * -> Initiative -> Placement -> Battle flow), or just watch (the same
 * normal view everyone else gets, but with nothing of yours in it -- see
 * _getDefaultFocusId's spectator fallback and _computeFocusContext's
 * isMine:false read-only path, both already built for "focused-on-someone-
 * else's-combatant" and now reused for "own nothing at all" too). */
function _renderJoinOrSpectateChoice() {
  return `
    <div class="combat-wip-page">
      <style>${WIP_CSS}</style>
      <div class="combat-wip-join-choice-topbar">
        <button class="combat-wip-btn-secondary" id="joinChoiceBackBtn">← Back</button>
      </div>
      <div class="combat-wip-empty">
        ${_isAdventure() ? `<h2>🧭 An adventure is on</h2>
        <p style="color:#a0a0c0;margin-bottom:1.5rem;max-width:340px;">The DM has a map out. Join with your trainer (and a Pokémon if you like) and walk around on it -- no battle, no turns.</p>
        <button class="combat-wip-btn-primary" id="joinChoiceJoinBtn" style="margin-bottom:0.7rem;">🧭 Join the adventure</button>` : `
        <h2>${session.battleType === 'pvp' ? 'PvP' : 'PvE'} Battle in Progress</h2>
        <p style="color:#a0a0c0;margin-bottom:1.5rem;max-width:340px;">Join in with your own trainer and Pokémon, or just watch the battle.</p>
        <button class="combat-wip-btn-primary" id="joinChoiceJoinBtn" style="margin-bottom:0.7rem;">⚔ Join Battle</button>`}
        <button class="combat-wip-btn-secondary" id="joinChoiceSpectateBtn">👁 Spectate</button>
      </div>
    </div>`;
}

/** An adventure the DM hasn't opened for joining / placing yet ('closed'). Redrawn on every live push, so it moves on by
 * itself. */
function _renderAdventureWait(why) {
  const text = {
    closed: ['🗺️ The map isn\'t open yet', 'The DM opens the adventure map for you in a moment -- this page carries on by itself.'],
  }[why];
  return `
    <div class="combat-wip-page">
      <style>${WIP_CSS}</style>
      <div class="combat-wip-join-choice-topbar">
        <button class="combat-wip-btn-secondary" id="advWaitBackBtn">← Back</button>
      </div>
      <div class="combat-wip-empty" id="advWaitScreen" data-why="${why}">
        <h2>${text[0]}</h2>
        <p style="color:#a0a0c0;max-width:340px;">${text[1]}</p>
      </div>
    </div>`;
}

/** Full page re-render + re-attach -- used for join-flow transitions, which
 * swap between entirely different page structures (combat.js's own
 * self-styled pages vs. this page's own shell), unlike the SSE handler
 * below which only patches #combatWipBody in place for the normal view. */
function _rerenderFull() {
  const content = document.getElementById('content');
  if (content) content.innerHTML = _renderCurrentView();
  attachCombatWipListeners();
}

/** combat.js's combatant shape (buildTrainerCombatant/buildPokemonCombatant)
 * -> this app's participant payload (CombatAPI.addParticipant). */
function _combatantToParticipant(c) {
  return {
    name: c.name,
    side: 'player',
    image: c.image,
    owner: _currentTrainerName(),
    maxHP: c.maxHp, currentHP: c.currentHp,
    maxVP: c.maxVp, currentVP: c.currentVp,
    type1: (c.types && c.types[0]) || '',
    type2: (c.types && c.types[1]) || '',
    initiative: c.initiativeTotal,
    initiativeScore: c.initiativeScore, // the roll a battle from the adventure asks for (routes_combat.py's _carry_players_in)
    level: c.level,
    size: c.size || '', // map footprint -- see footprintForSize in battle-map-grid.js; trainers have no size at all, always 1x1
    speeds: c.speeds || [], // battle-map movement tracker -- see battle-map-popup.js
    // Full stat block -- see routes_combat.py's _add_participant for why
    // this is sent unconditionally for a trainer's own combatants (PvP has
    // no reason to hide it) and _richCombatantFromParticipant below for
    // where every OTHER device turns it back into a usable combatant.
    combatantType: c.type, speciesName: c.speciesName || '',
    ac: c.ac, baseAc: c.baseAc, critMod: c.critMod || 0,
    proficiency: c.proficiency, stabBonusValue: c.stabBonusValue,
    str: c.str, dex: c.dex, con: c.con, int: c.int, wis: c.wis, cha: c.cha,
    strMod: c.strMod, dexMod: c.dexMod, conMod: c.conMod,
    intMod: c.intMod, wisMod: c.wisMod, chaMod: c.chaMod,
    abilities: abilityList(c.abilities), item: c.item || '',
    moves: c.moves || [],
    savingThrows: nameList(c.savingThrows), ...skillLists(c.skills, c.expertise),
  };
}

/** The other half of _combatantToParticipant -- reconstructs a full
 * combat.js-shaped combatant (same shape buildTrainerCombatant/
 * buildPokemonCombatant produce) from a server participant record, for a
 * combatant this device does NOT own. Only possible when that participant
 * actually carries the full stat block (see routes_combat.py's
 * _add_participant) -- a DM's freeform PvE enemy, or anything added before
 * this existed, falls back to _standInCombatant instead (checked by the
 * caller). rechargeStates/statusEffects/isExpanded stay at their defaults
 * -- those are genuinely local-only, this device was never going to know
 * another device's in-progress recharge/status state regardless of how
 * much of the static stat block it now has. */
function _richCombatantFromParticipant(p) {
  const isTrainer = p.combatantType === 'trainer';
  return {
    id: p.id, type: p.combatantType, entityKey: null,
    name: p.name, speciesName: p.speciesName || '',
    image: p.image,
    level: p.level, initiativeScore: p.initiative, initiativeRoll: 0, initiativeBonus: 0, initiativeTotal: p.initiative,
    ac: p.ac, baseAc: p.baseAc, critMod: p.critMod || 0,
    maxHp: p.maxHP, currentHp: p.currentHP, maxVp: p.maxVP, currentVp: p.currentVP,
    proficiency: p.proficiency, stabBonusValue: p.stabBonusValue,
    savingThrows: nameList(p.savingThrows), ...skillLists(p.skills, p.expertise),
    str: p.str, dex: p.dex, con: p.con, int: p.int, wis: p.wis, cha: p.cha,
    strMod: p.strMod, dexMod: p.dexMod, conMod: p.conMod,
    intMod: p.intMod, wisMod: p.wisMod, chaMod: p.chaMod,
    moves: p.moves || [], types: [p.type1, p.type2].filter(Boolean),
    abilities: effectiveAbilities(p), item: p.item || '',
    size: p.size || '', speeds: p.speeds || [],
    rechargeStates: {}, statusEffects: [], isExpanded: false,
    hasStatBlock: true,
    // Trainer combatants never carry these pokemon-only fields at all
    // (see buildTrainerCombatant) -- stripped rather than left as
    // meaningless undefined/empty values on a trainer's own card.
    ...(isTrainer ? { abilities: undefined, item: undefined, stabBonusValue: undefined } : {}),
  };
}

/** True once a participant's record actually carries the full stat block
 * (see _add_participant) -- the specific field checked (proficiency) is
 * never legitimately 0/falsy-but-present for a real combatant, so this
 * can't false-negative on a genuinely-loaded block. */
function _hasFullStatBlock(p) {
  return p.combatantType != null && p.proficiency != null;
}

function _enterBattleSync() {
  // Installed again on every entry, never skipped as "already on": the old combat page, which the trainer card's Battle
  // button passes through on the way here, resets the state key and the save hook -- a page entered a second time used to
  // run without them (its VP changes never reached the server, and its local copy landed where the old page reads).
  _battleSyncActive = true;
  setCombatStateKey(WIP_COMBAT_STATE_KEY);
  setOnCombatStateSave(_onLocalCombatStateSave);
  setOnLogEvent(({ spend, ...event }) => { // `spend` (what a move cost) is local bookkeeping -- only its VP cost is sent,
    // on the 'move-used' line, where Spite reads how much to drain (_vpCostOfMoveUsed)
    const sent = CombatAPI.logEvent({ ...event, ...(Number.isFinite(spend?.vpCost) ? { vpCost: spend.vpCost } : {}) }).catch(() => {});
    _lastLogSent = sent; // _repeatUseCheck counts move-used entries -- it waits for this one to land first
    if (event.type === 'move-used' && event.move) sent.then(() => _abilityMoveUsed(event.actorId, event.move)); // Protean, Dancer...
  });
  setOnSwitchPokemon((bench, options) => _switchPokemonShared(bench, options)); // swaps on the server, not the local mirror
  setOnAddStatus(_addSharedStatus);
  setOnLocalStatusClick(_openLocalStatusDetail);
  setOnBasicAction(_onBasicAction);
  setOnUseBagItem(_useBagItem);
  setOnUseTrainerBuff(_useTrainerBuff);
  setNoTargetHandler(_onTargetCheck); // a move with nobody in reach costs nothing
  setOnMovePaid(_onMovePaid); // a concentration move starts concentrating once it's paid for
  setRemoteSaveHandler(_remoteSaveFor); // a save is made on the screen of whoever controls the saver
  setSaveFailRescue(_saveFailRescue); // Steadfast
  setRerollCheck(_rerollCheck); // Fortune's Favor, Reality Weaver
}

/** main.js's leavePage for this route: leaving the battle page by any way at all (a Back swipe too) disconnects it from
 * the old combat page's engine, which would otherwise keep the shared battle's hooks and state key. */
export function leaveCombatWip() {
  _exitBattleSync();
}

function _exitBattleSync() {
  _battleSyncActive = false;
  _myParticipantIds = new Set();
  _lastSyncedStats = {};
  _lastSyncedRecharge = {};
  _baseStatSync.reset();
  _statsSyncInFlight = {};
  _statsSyncPending = {};
  setCombatStateKey('combatState');
  setOnCombatStateSave(null);
  setOnLogEvent(null);
  setOnSwitchPokemon(null); // the legacy local combat page switches in its own local state again
  setOnAddStatus(null);
  setOnLocalStatusClick(null);
  setOnBasicAction(null);
  setOnUseBagItem(null);
  setOnUseTrainerBuff(null);
  setNoTargetHandler(null);
  setOnMovePaid(null);
  setRemoteSaveHandler(null);
  setSaveFailRescue(null);
  setRerollCheck(null);
  _focusedParticipantId = null;
  _focusManuallySet = false;
}

/** combat.js's own battle engine (Ingrain/direct/drain heals, VP cost of
 * using a move, manual HP/VP adjusters -- everything that flows through
 * saveCombatState) only ever touches the local mirror. This is the other
 * half of the sync: whenever it changes one of OUR OWN combatants' HP/VP,
 * push the result up so every other client (and the display screen) sees
 * it too. Deduped against the last value actually sent so unrelated saves
 * (status effects, stat adjusters, isExpanded toggles) don't spam the
 * server with no-op requests. Also persists a recharge-locked move's spent
 * charge (Roar of Time, Overheat, ...) through to the DB -- see
 * _persistRechargeStates, same reasoning as HP/VP just below. */
function _onLocalCombatStateSave(state) {
  _baseStatSync.onSave(state.combatants, id => _myParticipantIds.has(id));
  state.combatants.forEach(c => {
    if (!_myParticipantIds.has(c.id)) return;
    const last = _lastSyncedStats[c.id];
    if (last && last.hp === c.currentHp && last.vp === c.currentVp) return;
    _lastSyncedStats[c.id] = { hp: c.currentHp, vp: c.currentVp };
    // Only what changed here: re-sending this screen's copy of the other could undo a change the server made a moment
    // ago (a hit from another player landing just as this screen spends VP would come straight back off).
    _pushStatsSync(c.id, !last || last.hp !== c.currentHp ? c.currentHp : undefined, !last || last.vp !== c.currentVp ? c.currentVp : undefined);
    _persistStatsToDb(c, c.currentHp, c.currentVp);
  });
  _persistRechargeStates(state);
}

/** Writes a Pokemon's recharge-locked moves (rechargeStates -- "used this
 * short/long rest", see combat.js's buildPokemonCombatant/parseRecharge)
 * through to its real DB record (its moveCharges, see combat.js's
 * persistedMoveCharges) -- combat.js's own endCombat does this for
 * the legacy flow, but that's tied to its own End Combat button and never
 * runs for a shared session. Without this, a once-per-rest move correctly
 * locks for the rest of THIS session (rechargeStates itself already tracks
 * fine, initialized by buildPokemonCombatant and decremented by the shared
 * move-use flow -- see move-effects-schema.md's own note on this) but
 * silently comes back fresh the next time this Pokemon enters ANY battle,
 * since the database was never actually told it was spent. Deduped against
 * the last value actually written, same pattern as HP/VP. Trainers don't
 * have recharge-locked moves in this game (Pokemon-only, same as
 * buildPokemonCombatant's own rechargeStates handling). */
function _persistRechargeStates(state) {
  state.combatants.forEach(c => {
    if (c.type !== 'pokemon' || !c.entityKey || !_myParticipantIds.has(c.id)) return;
    const charges = persistedMoveCharges(c.rechargeStates || {});
    const chargesStr = JSON.stringify(charges);
    if (_lastSyncedRecharge[c.id] === chargesStr) return;
    _lastSyncedRecharge[c.id] = chargesStr;
    const pd = JSON.parse(sessionStorage.getItem(c.entityKey) || 'null');
    if (!pd) return;
    pd.moveCharges = charges;
    sessionStorage.setItem(c.entityKey, JSON.stringify(pd));
    PokemonAPI.updateLiveStats(_currentTrainerName(), pd.name, 'MoveCharges', chargesStr)
      .catch(e => console.error('Pokemon move charges sync:', e));
  });
}

/** Writes a combatant's current HP/VP through to their real trainer/Pokemon
 * DB record (not just the ephemeral combat_session), so stats set during a
 * battle are still there afterward -- the special-case heal popups
 * (Ingrain/drain/direct heal) already did this themselves for their own
 * narrow case; this is the one place that now covers every path (VP cost of
 * a move, manual HP/VP adjusters, status-effect end-of-turn damage, and --
 * via _syncLocalCombatState below -- damage taken from another player's
 * attack too), same trust model as the rest of this app (client computes,
 * server just stores). No-ops gracefully for a stand-in combatant with no
 * real entityKey to write back to. */
function _persistStatsToDb(combatant, hp, vp) {
  if (_dmName) return; // the DM's creatures only live in the battle -- nothing in the database to update
  const trainerName = _currentTrainerName();
  if (combatant.type === 'trainer') {
    const td = loadTrainer();
    if (!td.name) return;
    td.current.hp = hp; td.current.vp = vp;
    storeTrainer(td);
    TrainerAPI.update(td).catch(e => console.error('Trainer HP/VP sync:', e));
  } else if (combatant.entityKey) {
    const pd = JSON.parse(sessionStorage.getItem(combatant.entityKey) || 'null');
    if (!pd) return;
    pd.current = { ...(pd.current || {}), hp, vp };
    sessionStorage.setItem(combatant.entityKey, JSON.stringify(pd));
    PokemonAPI.updateLiveStats(trainerName, pd.name, 'HP', hp).catch(e => console.error('Pokemon HP sync:', e));
    PokemonAPI.updateLiveStats(trainerName, pd.name, 'VP', vp).catch(e => console.error('Pokemon VP sync:', e));
  }
}

// A rapid run of clicks (e.g. mashing the HP -1 button) fires several
// saveCombatState calls in the same tick, each wanting its own updateStats
// request -- with those as independent in-flight fetches, nothing
// guarantees they land at the server in the order they were sent, so a
// slow early request finishing last could silently overwrite a newer value
// with a stale one. This coalesces: at most one request in flight per
// participant at a time, with only the LATEST value queued behind it, so
// the value that ultimately reaches the server is always whatever this
// device's local state actually holds by the time the in-flight request
// clears -- never a stale intermediate one.
/** A move that turned out to have nobody it could be aimed at (targetability.js -- everyone out of reach or hidden):
 * nothing is spent. A move is only paid for once something happens (move-commit.js), so this only has to drop the
 * pending payment of the move just used -- a multi-hit's next pick or Harmony Breath's ally pick coming up empty comes
 * after the move was already paid and changes nothing. */
function _onTargetCheck(casterId, moveName, found) {
  const waiting = pendingMove();
  if (found || !waiting || waiting.combatantId !== casterId || waiting.moveName !== moveName) return;
  abandonMove(casterId);
  const name = session?.participants?.[casterId]?.name || '?';
  CombatAPI.logEvent({ type: 'refund', actorId: casterId, actorName: name,
    text: `${name}'s ${moveName} had nobody it could reach -- no VP spent` }).catch(() => {});
}

/** A move's whole flow (target pick, rolls, effects) as combat.js hands it over. Once it's over, a move that never got
 * as far as a roll or an applied effect is dropped unpaid (move-commit.js). Two-stage moves and concentration are
 * sorted out first (_twoStageFlow). */
function _moveFlow(handler) {
  return async (args) => {
    // A reaction played on this same screen runs its own move while the attack it answers is still waiting: that
    // attack's held-back animation is kept aside meanwhile, not lost.
    const outerAnimation = _pendingAnimation;
    _pendingAnimation = null;
    _moveFlowDepth++;
    try {
      // Damage off a table (Magnitude's d100, Cyclone Charge's d6): that roll first -- the row's dice, times the level's
      // multiplier, are the move's damage dice from here on (before this it did no damage at all: no dice in its text).
      if (args?.computedData && !args.computedData.damageDice && moveFlagsFor(args.moveName).damageTable) {
        const dice = await _tableDamageDice(args.combatantId, args.moveName);
        if (dice) args = { ...args, computedData: { ...args.computedData, damageDice: dice } };
      }
      if ((await _twoStageFlow(args, handler)) === 'handled') return;
      return await handler(args);
    } finally {
      _moveFlowDepth--;
      _playPendingAnimation(); // one the move earned that no hit has played yet (a hit refused...)
      _pendingAnimation = outerAnimation;
      abandonMove(args?.combatantId);
      _flowNoConcentration = null;
      _flowBonusRelease = null;
      _flowAreaRadius = null;
    }
  };
}

/** A table-damage move's dice for this use (migrate_effects_v111.py's `damageTable`: { die, rows: [{min, max, dice}],
 * scaling: {level: dice multiplier} }): the DM rolls the table's die, the row it lands on gives the dice, and the
 * creature's level multiplies how many ("2x Dice at level 5..."). Logged. -> "4d12", or null (closed without a roll). */
async function _tableDamageDice(combatantId, moveName) {
  const table = moveFlagsFor(moveName).damageTable;
  if (!table?.rows?.length) return null;
  const die = Number(table.die) || 100;
  const rolled = await promptValueRoll({ dice: `1d${die}`, moveName, description: `${moveName} -- roll a d${die} on its damage table.` });
  if (!Number.isFinite(rolled)) return null;
  const row = table.rows.find(r => rolled >= r.min && rolled <= r.max) || table.rows[rolled < table.rows[0].min ? 0 : table.rows.length - 1];
  const me = session?.participants?.[combatantId];
  const level = Number(me?.level) || 1;
  const mult = Object.entries(table.scaling || {}).reduce((m, [lv, x]) => (level >= Number(lv) ? Math.max(m, Number(x) || 1) : m), 1);
  const [n, size] = String(row.dice).toLowerCase().split('d').map(Number);
  const dice = `${(n || 1) * mult}d${size}`;
  CombatAPI.logEvent({ type: 'roll', actorId: combatantId, actorName: me?.name, move: moveName,
    text: `${me?.name || '?'}'s ${moveName}: ${rolled} on the d${die} table -- ${row.dice}${mult > 1 ? `, x${mult} at level ${level}: ${dice}` : ''}` }).catch(() => {});
  return dice;
}

// ---------------------------------------------------------------------------
// Concentration and two-stage moves (the user's design, 2026-10-14). A creature concentrating on a move carries a
// `concentrating` status for it (the card's Concentration section); ending it -- dropped, replaced by another, run out,
// or released -- ends everything that move's concentration was holding up (routes_combat.py's
// _end_concentration_effects). Several can run at once (the user's call, 2026-10-15) -- each ends on its own.
//
// Charge moves (`twoStage.stage: 'charge'` -- Swords Dance, Solar Beam, Razor Wind...): the first use charges up -- the
// VP is paid, the `charge` effects applied (Swords Dance's +1 AC) and the creature concentrates on the move (`charging`
// for Dragonfire / Frost Inferno, which need no concentration). Using it again while that lasts releases it, free: the
// ordinary attack / save / area flow, after which the concentration ends.
// Hold moves (`stage: 'hold'` -- Bind, Rock Tomb, Sand Tomb): while the target is still grappled / restrained by this
// creature's move, using it again hits that target automatically (no attack roll, no save) for the move's dice, free.
// Rampage moves (`stage: 'rampage'` -- Outrage): the first use is the ordinary one and starts the concentration; using
// it again on the next rounds while that lasts is free and keeps it (so its rounds are counted from the first), and the
// last round's use ends it -- the server then puts the move's `concentration_end` effects on it (Outrage's confusion).
// ---------------------------------------------------------------------------

let _flowNoConcentration = null; // { combatantId, moveName }: this use starts no new concentration (a release, a skipped charge)
let _flowBonusRelease = null; // { combatantId, moveName }: this use is a bonus action (Swords Dance's release, Bind's follow-up)
let _flowPaid = null; // the move last paid for, { combatantId, moveName }
let _flowAreaRadius = null; // { combatantId, moveName, radiusFt }: this use goes off at that size (Supernova's charge)

/** Whether using `moveName` means concentrating on it: a charge move that needs concentration, or a move whose duration
 * says so ("1 minute, concentration"). */
function _isConcentrationMove(moveName) {
  const ts = moveFlagsFor(moveName).twoStage;
  if (ts?.stage === 'charge') return ts.concentration !== false;
  if (ts?.stage === 'hold') return false;
  return /concentration/i.test(String((findMoveRow(moveName) || {}).duration || ''));
}

/** How long the concentration (or charge) lasts at most, as status `ends`: a charge holds until the end of the next
 * turn, anything else for its own duration ("1 round" = until the end of the next turn, "1 minute" = 10 rounds). */
function _concentrationEnds(moveName) {
  const nextTurn = [{ type: 'until_turn', whose: 'holder', point: 'end', count: 1 }];
  const ts = moveFlagsFor(moveName).twoStage;
  if (ts?.stage === 'charge' && ts.window !== 'duration') return nextTurn;
  const m = String((findMoveRow(moveName) || {}).duration || '').toLowerCase().match(/(\d+)\s*(minute|hour|round|turn)/);
  if (!m) return [];
  const n = Number(m[1]) * (m[2] === 'minute' ? 10 : m[2] === 'hour' ? 600 : 1);
  return n === 1 ? nextTurn : [{ type: 'rounds', n }];
}

/** move-commit.js's "a move was just paid for": a concentration move starts its concentration now (the server ends the
 * one before), and a bonus-action release spends the round's bonus action. */
function _onMovePaid({ combatantId, moveName }) {
  _flowPaid = { combatantId, moveName };
  const same = (f) => f && f.combatantId === combatantId && f.moveName === moveName;
  if (same(_flowBonusRelease)) {
    CombatAPI.useBonusAction(combatantId, moveName).catch((err) => showCombatAlert(err.message, { title: 'Bonus action' }));
  }
  if (same(_flowNoConcentration)) return;
  const ts = moveFlagsFor(moveName).twoStage;
  const charging = ts?.stage === 'charge' && ts.concentration === false;
  if (!charging && !_isConcentrationMove(moveName)) return;
  const holder = session?.participants?.[combatantId];
  CombatAPI.applyStatus(combatantId, {
    kind: 'condition', apply: charging ? 'charging' : 'concentrating', moveName,
    value: `${session?.round}:${session?.turnIndex}`, // the turn it started -- a charge can't be released that same turn
    sourceId: combatantId, sourceName: holder?.name, ends: _concentrationEnds(moveName),
  }).catch((err) => showCombatAlert(err.message, { title: 'Concentration' }));
}

/** Whoever `holderId`'s `moveName` is still holding (`condition` from it -- Bind's grapple, Rock Tomb's restraint), or null. */
function _heldTargetOf(holderId, moveName, condition) {
  return Object.values(session?.participants || {}).find((p) => p.id !== holderId && p.status === 'participating'
    && (p.statuses || []).some((s) => s.kind === 'condition' && s.apply === condition && s.sourceId === holderId && s.moveName === moveName)) || null;
}

/** `p`'s rampage with `moveName` (Outrage): {status, round, rounds} -- its concentration on the move, which round of the
 * rampage this is (1 = the round it started) and how many it lasts -- or null when it isn't rampaging with it. */
function _rampageOf(p, moveName) {
  if (moveFlagsFor(moveName).twoStage?.stage !== 'rampage') return null;
  const status = (p?.statuses || []).find((s) => s.kind === 'condition' && s.apply === 'concentrating' && s.moveName === moveName);
  if (!status) return null;
  const start = parseInt(String(status.value || '').split(':')[0], 10);
  const round = Number.isFinite(start) && session?.round ? session.round - start + 1 : 1;
  return { status, round, rounds: _concentrationEnds(moveName).find((e) => e.type === 'rounds')?.n || 1 };
}

/** The moves this creature can release / follow up for free right now, with the move popup's note for each (combat.js's
 * VP cost reads the keys). */
function _releasableMoves(p) {
  const out = {};
  for (const name of p.moves || []) {
    const ts = moveFlagsFor(name).twoStage;
    const rampage = ts?.stage === 'rampage' ? _rampageOf(p, name) : null;
    if (rampage && rampage.round > 1) {
      out[name] = `Rampage, round ${rampage.round} of ${rampage.rounds} (no VP)${rampage.round >= rampage.rounds ? ' -- the last one: it ends after this hit' : ''}`;
    } else if (_chargeRadii(name) && _chargeOf(p, name)) {
      const { radiusFt, last, sameTurn, turn } = _chargeOf(p, name);
      out[name] = sameTurn ? `Charging -- ${_chargeRadii(name)[turn] ?? radiusFt}ft on its next turn` : last ? `Fully charged -- it goes off now at ${radiusFt}ft (no VP)` : `Charging -- using it now releases it at ${radiusFt}ft, or keeps charging (no VP)`;
    } else if (ts?.stage === 'charge' && (p.statuses || []).some((s) => isConcentrationHolder(s) && s.moveName === name)) {
      out[name] = `Charged -- using it now releases it${ts.release === 'bonus' ? ' as a bonus action' : ''} (no VP)`;
    } else if (ts?.stage === 'hold') {
      const held = _heldTargetOf(p.id, name, ts.holdCondition);
      if (held) out[name] = `${visibleToViewer(held, 'name') ? held.name : 'The target'} is still ${ts.holdCondition} -- using it now hits automatically${ts.release === 'bonus' ? ' as a bonus action' : ''} (no VP)`;
    }
  }
  return out;
}

/** Can `pid` spend a bonus action right now? Says why not, if not. */
function _bonusActionFree(pid, moveName) {
  const p = session?.participants?.[pid];
  if (p?.bonusActionUsed || p?.bonusActionBlockedBy) {
    showCombatAlert(p.bonusActionBlockedBy ? `Bonus actions are blocked (${p.bonusActionBlockedBy}).` : `${p.name} has already used its bonus action this round.`, { title: moveName });
    return false;
  }
  return true;
}

/** Charge / release / hold-follow-up / concentration switch for one move use, before its ordinary flow. Returns
 * 'handled' when it took care of the whole use itself; anything else lets the ordinary handler run. */
async function _twoStageFlow(args, handler) {
  const { combatantId, moveName, speciesName } = args;
  const holder = session?.participants?.[combatantId];
  if (!holder) return null;
  const ts = moveFlagsFor(moveName).twoStage;
  const same = { combatantId, moveName };

  if (_chargeRadii(moveName)) return _chargeRadiusFlow(args, handler, holder);

  if (ts?.stage === 'charge') {
    const held = (holder.statuses || []).find((s) => isConcentrationHolder(s) && s.moveName === moveName);
    if (held) {
      // Release: the ordinary flow, free; once it went off, the concentration (and the charge buffs) end.
      if (held.value === `${session.round}:${session.turnIndex}`) {
        showCombatAlert(`${holder.name} charged ${moveName} this turn -- it can be released ${ts.window === 'duration' ? 'on a later turn' : 'on its next turn'}.`, { title: moveName });
        return 'handled';
      }
      if (ts.release === 'bonus' && !_bonusActionFree(combatantId, moveName)) return 'handled';
      _flowNoConcentration = same;
      if (ts.release === 'bonus') _flowBonusRelease = same;
      _flowPaid = null;
      await handler(args);
      if (_flowPaid?.combatantId === combatantId && _flowPaid.moveName === moveName) {
        await CombatAPI.removeStatus(combatantId, held.id, `${moveName} released`).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
      }
      return 'handled';
    }
    const kinds = weathersAffecting(session, combatantId).map(weatherKindOf).filter(Boolean);
    if ((ts.skipInWeather || []).some((w) => kinds.some((k) => k.startsWith(w)))) {
      _flowNoConcentration = same; // harsh sunlight / heavy rain: no charging -- it goes off at once, without concentration
      return null;
    }
    // Charge up: paid now (the concentration starts in _onMovePaid), then the charge buffs.
    commitMove();
    for (const e of moveEffectsFor(moveName).filter((x) => x.when?.type === 'charge')) {
      await CombatAPI.applyStatus(combatantId, buildStatusSpec(e, { sourceId: combatantId, sourceName: holder.name, moveName }))
        .catch((err) => showCombatAlert(err.message, { title: moveName }));
    }
    CombatAPI.logEvent({ type: 'status-apply', actorId: combatantId, actorName: holder.name,
      text: `${holder.name} charges up ${moveName} -- using it again ${ts.window === 'duration' ? 'on a later turn' : 'on its next turn'} releases it` }).catch(() => {});
    playBattleAnimationFloating(speciesName);
    return 'handled';
  }

  if (ts?.stage === 'hold') {
    const target = _heldTargetOf(combatantId, moveName, ts.holdCondition);
    if (!target) return null; // nobody held yet -- the ordinary first use
    // Once a round, from the turn after the grab -- each time a fresh damage roll (Wrap: "on your subsequent turns").
    const hold = (target.statuses || []).find((s) => s.kind === 'condition' && s.apply === ts.holdCondition && s.sourceId === combatantId && s.moveName === moveName);
    if (hold?.appliedRound === session.round) {
      showCombatAlert(`${holder.name} only just ${ts.holdCondition === 'restrained' ? 'restrained' : 'grabbed'} ${visibleToViewer(target, 'name') ? target.name : 'the target'} -- it can keep it up on its next turn.`, { title: moveName });
      return 'handled';
    }
    if (ts.release === 'bonus' && !_bonusActionFree(combatantId, moveName)) return 'handled';
    if (ts.release === 'bonus') _flowBonusRelease = same;
    const { computedData = {}, move } = args;
    const row = findMoveRow(moveName) || move || {};
    // The move's own (level-scaled) dice; without `addMove` the MOVE modifier the move's first hit adds is left out.
    const moveInBonus = /\+\s*MOVE/i.test(String(row.description || ''));
    const bonus = (computedData.damageBonus || 0) - (!ts.addMove && moveInBonus ? (computedData.highestMod || 0) : 0);
    const targetName = visibleToViewer(target, 'name') ? target.name : 'the target';
    const rolled = await promptDamageRoll({
      dice: computedData.damageDice || '1d4', moveModBonus: bonus, moveName, damageType: row.type || '',
      bonusSource: ts.addMove ? (String(computedData.damageBreakdown || '').replace(/^\(|\)$/g, '') || 'MOVE') : 'bonuses',
      description: `${moveName}: ${targetName} is still ${ts.holdCondition} -- automatic damage, no attack roll.`,
    });
    if (rolled === null) return 'handled'; // closed: nothing happened, nothing spent
    try {
      await _landHit({ attackerId: combatantId, targetId: target.id, damage: Math.max(0, rolled), moveType: row.type || '', speciesName, moveName, move });
    } catch (err) {
      showCombatAlert(err.message, { title: moveName });
    }
    playBattleAnimationFloating(speciesName);
    return 'handled';
  }

  if (ts?.stage === 'rampage') {
    const rampage = _rampageOf(holder, moveName);
    if (!rampage) return null; // its first round: the ordinary use, which starts the concentration (_onMovePaid)
    if (rampage.round <= 1) {
      showCombatAlert(`${holder.name} already started ${moveName} this round -- the rampage goes on next round.`, { title: moveName });
      return 'handled';
    }
    // The next round: free (combat.js's VP cost reads _releasableMoves), the dice doubled for the round (combat.js's
    // self_rampage_round), and the concentration it started with kept -- it counts the rounds.
    _flowNoConcentration = same;
    _flowPaid = null;
    await handler(args);
    if (rampage.round >= rampage.rounds && _flowPaid?.combatantId === combatantId && _flowPaid.moveName === moveName) {
      await CombatAPI.removeStatus(combatantId, rampage.status.id, `${moveName}'s rampage is over`).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
    }
    return 'handled';
  }

  return null;
}

// A blast that grows while it's charged (`chargeRadii` -- Supernova: "Activation (Turn 1): 30ft radius, Turn 2: 60ft
// radius, Turn 3: 100ft radius (auto-release)"; the user's call, 2026-12-03). The first use asks: release now at the
// first size, or keep charging -- paid then, and the creature is `charging` it. On each later turn, using it again (free)
// releases it at that turn's size or keeps charging; on the last size it simply goes off.

/** The sizes a charged blast goes off at, by turn ([30, 60, 100]), or null for any other move. */
function _chargeRadii(moveName) {
  const r = moveFlagsFor(moveName).chargeRadii;
  return Array.isArray(r) && r.length > 1 ? r.map(Number) : null;
}

/** `p`'s charge of `moveName`: {status, turn, radiusFt, last, sameTurn} -- turn 1 is the one it started on -- or null. */
function _chargeOf(p, moveName) {
  const radii = _chargeRadii(moveName);
  const status = (p?.statuses || []).find((s) => s.kind === 'condition' && s.apply === 'charging' && s.moveName === moveName);
  if (!radii || !status) return null;
  const [r0, t0] = String(status.value || '').split(':').map((x) => parseInt(x, 10));
  const sameTurn = r0 === session?.round && t0 === session?.turnIndex;
  const turn = Number.isFinite(r0) && session?.round ? Math.max(1, session.round - r0 + 1) : 1;
  const i = Math.min(turn, radii.length) - 1;
  return { status, turn, radiusFt: radii[i], last: i === radii.length - 1, sameTurn };
}

async function _chargeRadiusFlow(args, handler, holder) {
  const { combatantId, moveName, speciesName } = args;
  const radii = _chargeRadii(moveName);
  const same = { combatantId, moveName };
  const charge = _chargeOf(holder, moveName);
  const release = async (radiusFt) => {
    _flowAreaRadius = { ...same, radiusFt };
    _flowNoConcentration = same;
    _flowPaid = null;
    await handler(args);
    const went = _flowPaid?.combatantId === combatantId && _flowPaid.moveName === moveName;
    if (went) {
      CombatAPI.logEvent({ type: 'status-apply', actorId: combatantId, actorName: holder.name,
        text: `${holder.name} released ${moveName} at ${radiusFt}ft` }).catch(() => {});
    }
    if (charge && went) {
      await CombatAPI.removeStatus(combatantId, charge.status.id, `${moveName} released`).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
    }
    return 'handled';
  };
  if (!charge) {
    // (closing the question = release now: the area picker that follows can still be backed out of, nothing spent)
    const keep = await showCombatConfirm(`Release ${moveName} now at ${radii[0]}ft -- or keep charging it (${radii.slice(1).join('ft, then ')}ft on the next turns; on the last one it goes off on its own)?`,
      { title: moveName, yesLabel: 'Keep charging', noLabel: `Release now (${radii[0]}ft)` });
    if (!keep) return release(radii[0]);
    commitMove(); // paid now; the release later is free
    await CombatAPI.applyStatus(combatantId, {
      kind: 'condition', apply: 'charging', moveName, value: `${session?.round}:${session?.turnIndex}`,
      sourceId: combatantId, sourceName: holder.name,
      // until the end of its turn on the last size -- it goes off then at the latest
      ends: [{ type: 'until_turn', whose: 'holder', point: 'end', count: radii.length - 1 }],
    }).catch((err) => showCombatAlert(err.message, { title: moveName }));
    CombatAPI.logEvent({ type: 'status-apply', actorId: combatantId, actorName: holder.name,
      text: `${holder.name} charges up ${moveName} (${radii[1]}ft next turn) -- using it again releases it` }).catch(() => {});
    playBattleAnimationFloating(speciesName);
    return 'handled';
  }
  if (charge.sameTurn) {
    showCombatAlert(`${holder.name} already charged ${moveName} this turn -- it can be released or charged further on its next turn.`, { title: moveName });
    return 'handled';
  }
  if (charge.last) return release(charge.radiusFt);
  const keep = await showCombatConfirm(`${moveName} is at ${charge.radiusFt}ft. Release it now -- or keep charging (${radii[charge.turn]}ft next turn)? Keeping it up takes this turn's action.`,
    { title: moveName, yesLabel: 'Keep charging', noLabel: `Release now (${charge.radiusFt}ft)` });
  if (!keep) return release(charge.radiusFt);
  CombatAPI.logEvent({ type: 'status-apply', actorId: combatantId, actorName: holder.name,
    text: `${holder.name} keeps charging ${moveName} (${radii[charge.turn]}ft next turn)` }).catch(() => {});
  playBattleAnimationFloating(speciesName);
  return 'handled';
}

let _statsSyncInFlight = {}; // participantId -> true while a request is in flight
let _statsSyncPending = {}; // participantId -> {hp, vp} latest value waiting behind it

function _pushStatsSync(id, hp, vp) {
  if (_statsSyncInFlight[id]) {
    const queued = _statsSyncPending[id] || {};
    _statsSyncPending[id] = { hp: hp !== undefined ? hp : queued.hp, vp: vp !== undefined ? vp : queued.vp };
    return;
  }
  _statsSyncInFlight[id] = true;
  CombatAPI.updateStats(id, { currentHP: hp, currentVP: vp })
    .catch(() => {})
    .then(() => {
      _statsSyncInFlight[id] = false;
      const pending = _statsSyncPending[id];
      if (pending) {
        delete _statsSyncPending[id];
        _pushStatsSync(id, pending.hp, pending.vp);
      }
    });
}

/** Which sessionStorage pokemon_* key backs a participant this trainer
 * owns, by matching its name -- _myPokemonKeys is filled directly the moment
 * this device rolls initiative for it (see the initiative onComplete
 * handler below), but a page reload mid-battle loses that module var, so
 * this re-derives it from the party list the same way Setup does. */
function _resolveMyPokemonKey(participantName) {
  // Cached per NAME -- it used to remember only the first Pokemon it found, so a Pokemon switched in later was built from
  // the first one's data (its card showed the Pokemon that had left).
  if (_myPokemonKeys.has(participantName)) return _myPokemonKeys.get(participantName);
  for (const pData of allCachedPokemon()) {
    if (displayName(pData) === participantName) {
      const key = pokemonKey(pData.name);
      _myPokemonKeys.set(participantName, key);
      return key;
    }
  }
  return null;
}

/** Every field renderCombatCard/attachBattleListeners touch, filled with
 * safe placeholders -- a last-resort fallback for a participant this
 * trainer owns whose rich local object couldn't be resolved (e.g. right
 * after a page reload, if the name-matching fallback in
 * _resolveMyPokemonKey still comes up empty), so a lookup miss degrades to
 * a plain-looking card instead of throwing and blanking the battle view. */
function _standInCombatant(p) {
  return {
    id: p.id, name: p.name, image: p.image || 'assets/Pokeball-small.png',
    level: '?', types: [p.type1, p.type2].filter(Boolean),
    ac: '—', baseAc: '—', critMod: 0,
    currentHp: p.currentHP, maxHp: p.maxHP, currentVp: p.currentVP, maxVp: p.maxVP,
    str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0,
    strMod: 0, dexMod: 0, conMod: 0, intMod: 0, wisMod: 0, chaMod: 0,
    initiativeTotal: p.initiative ?? '—',
    statusEffects: [], isExpanded: false, hasStatBlock: false,
  };
}

/** Builds (first call) or merges (every subsequent server push) the local
 * mirror of the shared session that drives combat.js's actual
 * renderBattlePhase/attachBattleListeners -- deliberately restricted to
 * ONLY this trainer's own combatants (their trainer + their Pokémon), not
 * every participant. The user was explicit that this section is for
 * managing your own stuff, not for watching everyone else's stats -- that
 * information lives on the external display screen instead (see
 * display.js), and having it here too just eats space for no reason. Kept
 * combatants keep their FULL prior local object (recharge states, status
 * effects, Stockpile stacks, expand state) across pushes, with only HP/VP
 * overlaid fresh from the server both directions. */
// What Heal Bell / Aromatherapy cure ('dispel_conditions'): the status conditions (condition-rules.js, but not Invisible --
// that one helps its holder) and the other ailments moves inflict.
const _NEGATIVE_CONDITIONS = new Set([
  ...Object.keys(CONDITION_RULES).filter((k) => k !== 'invisible'),
  'bleeding', 'cursed', 'drowsy', 'infected', 'seeded', 'taunted', 'disoriented', 'move_disabled',
]);

// conditions.py's INCAPACITATING_CONDITIONS: no moves (see _syncLocalCombatState's incapacitatedBy).
const _INCAPACITATING = ['incapacitated', 'stunned', 'unconscious', 'petrified', 'frozen', 'asleep'];

// Shared conditions that match a status combat.js has always handled itself (end-of-turn
// damage / reminders, its own badge colors) borrow that name so they inherit it.
const LEGACY_BADGE_NAMES = { poisoned: 'Poison', burned: 'Burn', confused: 'Confusion', paralyzed: 'Paralysis', asleep: 'Sleep', frozen: 'Freeze' };

/** A shared status as combat.js's local statusEffects entry (see renderCombatCard).
 * `concentration` (true when the status ends with concentration -- see move-effects.js's
 * isConcentration) is what renderCombatCard groups on: several concentration effects
 * (Sharpen's attack bonus, a future concentration move alongside it, ...) show together
 * under one "Concentration" umbrella instead of as separate badges, while each stays its
 * own clickable entry underneath (same detail popup, same use-status wiring). */
function _statusToBadge(st, round) {
  const name = (st.kind === 'condition' && LEGACY_BADGE_NAMES[st.apply]) || statusLabel(st);
  const holder = isConcentrationHolder(st); // concentrating on / charging up a move -- the card's Concentration section
  return { name, description: st.custom ? describeCustomInPlay(st.custom) : describeStatusEnds(st, round), duration: -1, serverStatusId: st.id, concentration: isConcentration(st),
    ...(holder ? { concentrationHolder: true, charging: st.apply === 'charging', moveName: st.moveName || '?' } : {}) };
}

/** Distinct move TYPES (Fire, Water, ...) actually dealt as damage in the
 * shared log, from the entry AFTER `pid`'s own 'join' entry onward --
 * Archive Blast's own condition (see _syncLocalCombatState's own comment).
 * Only 'damage' log entries carry a moveType at all (see
 * routes_combat.py's _apply_damage_to_target) -- a non-damaging move use
 * isn't logged with type info anywhere, so "witnessed" here really means
 * "witnessed dealing damage", a deliberate (and reasonable) approximation
 * given what's actually reliably in the log. No 'join' entry for this
 * participant (shouldn't happen -- every participant gets one) -- empty. */
function _witnessedMoveTypesSince(session, pid) {
  const log = session.log || [];
  const joinIdx = log.findIndex(e => e.type === 'join' && e.actorId === pid);
  if (joinIdx === -1) return [];
  const types = new Set();
  for (let i = joinIdx + 1; i < log.length; i++) {
    const entry = log[i];
    if (entry.type === 'damage' && entry.moveType) types.add(entry.moveType);
  }
  return [...types];
}

/** {moveName, count} -- how many CONSECUTIVE prior rounds `pid` has landed
 * a hit with the SAME move, read straight off the shared log. Fury Cutter/
 * Ice Ball/Rollout's own "double the dice each consecutive [turn/round]
 * you hit" escalation -- moveName is whatever move they hit with on their
 * most recent prior round (null if none), count is how many rounds in a
 * row (going backward, unbroken) that exact move landed (0 = no streak at
 * all yet, this would be their first use). A round with no matching
 * 'damage' log entry from this attacker -- whether they missed, used a
 * different move, or were incapacitated (which already blocks move-use
 * entirely, see routes_combat.py's INCAPACITATING_CONDITIONS) -- ends the
 * streak right there. The rules' own "also resets if your speed is reduced
 * to 0" clause (Ice Ball/Rollout) isn't separately checked -- a narrow edge
 * case (speed independently dropping to 0 while still somehow landing
 * hits with an unrelated move) -- documented, not modeled. WIP-only, same
 * log-dependency limitation as _witnessedMoveTypesSince/Bide's own damage
 * tracking (empty on the legacy standalone engine, which has no log). */
function _lastHitMoveStreak(session, pid) {
  const log = session.log || [];
  const currentRound = session.round || 0;
  let moveName = null, count = 0;
  for (let round = currentRound - 1; round >= 1; round--) {
    const hit = log.find(e => e.type === 'damage' && e.actorId === pid && e.round === round);
    if (!hit) break;
    if (moveName === null) moveName = hit.move || null;
    if (hit.move !== moveName) break;
    count++;
  }
  return { moveName, count };
}

setMoveFlagResolver((moveName) => moveFlagsFor(moveName));
setMoveRowResolver((moveName) => findMoveRow(moveName)); // abilities' target-dependent damage (ability-mods.js)

/** Whether a natural `attackRoll` is a critical hit for `attackerId`'s `moveName`: its crit range (19-20 for a base_crit
 * move like Hyper Fang), the attacker's crit modifier (Focus Energy), a Fortune Ring zone, Limit Break's critBonus. */
function _isCritRoll(attackerId, moveName, attackRoll) {
  if (attackRoll === null || attackRoll === undefined) return false;
  const attacker = session?.participants?.[attackerId];
  return attackRoll >= critThreshold(effectiveStats(attacker).critMod + critReductionFrom(terrainsAffecting(session, attackerId))
    + (Number(moveFlagsFor(moveName).critBonus) || 0), moveCategoriesFor(moveName).includes('base_crit'));
}
// The damage step adds a critical hit's maxed dice (target-picker.js) -- Laser Focus makes it one whatever the roll;
// a target whose ability cancels a crit's extra damage (Battle Armor, Shell Armor) gets none.
// `first` false: a later attack of a move that makes several (Bubble) -- Laser Focus was the first one's.
setCritResolver((moveName, attackerId, attackRoll, targetId, { first = true } = {}) => {
  const attacker = session?.participants?.[attackerId];
  const crit = (first && !!guaranteedCritStatusId(attacker)) || _isCritRoll(attackerId, moveName, attackRoll);
  if (!crit) return { crit: false };
  const target = session?.participants?.[targetId];
  const block = target ? abilityEffectsOf(target).find(({ effect: e }) => e.kind === 'immunity' && e.critDamage) : null;
  return { crit: true, blockedBy: block ? `${target.name}'s ${block.ability || 'ability'}` : null };
});
// A move's animation waits until its hit has landed and every reaction to it is over (the user's call after the
// 2026-11-12 playtest): the attack / save popups hand it over here instead of playing it (battle-animation.js), and it
// plays -- here and on the display screen -- right after the hit's 'damaged' reactions (_landHit), or else when the move
// is done (_moveFlow).
// The battle's creatures' clips, by species, loaded ahead (each only once): an animation only plays from a clip already
// loaded -- the battle page never loaded them, so the DM's screen had none and a phone only the ones the trainer's
// Pokemon pages happened to load.
function _preloadClips(s) {
  for (const p of Object.values(s?.participants || {})) {
    if (p.combatantType !== 'trainer') preloadBattleAnimation(p.speciesName || p.name);
  }
}
let _pendingAnimation = null;
let _moveFlowDepth = 0;
// The popups that open by themselves (popup-queue.js) wait while a move is being played here -- unless every move under
// way is only waiting on other screens (a reaction window, another player's save).
setPopupBusyCheck(() => _moveFlowDepth > waitingOnOthersCount());
setAnimationDeferral((species) => {
  if (!_moveFlowDepth) return false; // not one of this page's moves (a popup opened elsewhere): it plays as before
  _pendingAnimation = species;
  return true;
});
function _playPendingAnimation() {
  const species = _pendingAnimation;
  _pendingAnimation = null;
  if (species) playBattleAnimationFloating(species);
}
// The display screen plays a move's animation the moment the app starts its own (battle-animation.js).
setAnimationAnnouncer((species) => {
  const id = session?.reactingParticipantId || session?.turnOrder?.[session?.turnIndex] || Object.keys(session?.participants || {})[0];
  if (session?.active && id) CombatAPI.playAnimation(id, species).catch(() => {});
});
// Wonder Room: WIS saves become CON saves and CON saves become WIS saves for creatures standing in it.
setSaveAbilityResolver((ability, saver) => {
  if (!saver?.id || !zoneRuleActive(terrainsAffecting(session, saver.id), 'wonder_room')) return ability;
  return ability === 'WIS' ? 'CON' : ability === 'CON' ? 'WIS' : ability;
});
// Hurricane's advantage in rain / disadvantage in harsh sunlight, read off the weather the attacker stands in.
setWeatherAttackModeResolver((moveName, attackerId) => {
  // Smog: "any attacks made from inside it are done at disadvantage" -- a zone rule on the attacker's own tile.
  const smog = terrainsAffecting(session, attackerId).find(t => t.rule === 'smog');
  if (smog) return { mode: 'disadvantage', note: `Attacking from inside ${smog.name}: disadvantage` };
  return weatherAttackMode(moveEffectsFor(moveName), weathersAffecting(session, attackerId));
});
// A target partly behind one of the DM's map objects (a rock, a tree...): the attack roll has disadvantage. Fully
// behind one, it can't be picked at all (targetability.js) -- the attacker has to move first.
setCoverAttackModeResolver((moveName, attackerId, targetId) => {
  const cover = moveCover(session, attackerId, targetId, moveName);
  return cover ? { mode: 'disadvantage', note: `${coverText(cover)}: disadvantage` } : null;
});
// Every picker greys out creatures beyond the move's reach -- the reach comes from the move's range text (move-range.js).
setMoveRangeResolver(moveName => String((findMoveRow(moveName) || {}).range || ''));

/** The state hiding `participant` from a move that can still hit `hitsStates`, or null: a semi-invulnerable condition
 * (Dig, Fly, Dive...), or burrowed on the map (a token below the ground, with a burrowing speed) -- underground, like
 * Dig, so only Earthquake, Magnitude and Bulldoze reach it. */
function _hiddenState(participant, hitsStates = []) {
  const hidden = untargetableState(participant, hitsStates);
  if (hidden) return hidden;
  if ((session?.board?.tokens?.[participant?.id]?.z || 0) < 0 && !hitsStates.includes('underground')) return 'underground';
  return null;
}

// Semi-invulnerable targets (underground, airborne, ...) are hidden from every picker unless the move
// lists their state in `hitsStates`.
setTargetabilityResolver((participant, moveName, casterId) => {
  const hidden = _hiddenState(participant, moveFlagsFor(moveName).hitsStates || []);
  if (hidden) return hidden;
  // Negating Cone: a non-normal move doesn't work on a creature inside a beholder's cone (the beholder's own moves do).
  const caster = session?.participants?.[casterId];
  const row = findMoveRow(moveName);
  const type = row ? (caster ? moveAbilityMods(caster, row).type : row.type) : '';
  const cone = type && type !== 'Normal' ? negatingConeOver(participant.id, casterId || null) : null;
  if (cone) return `inside ${cone}`;
  // Earthquake, Bulldoze, Land's Wrath, ...: "each grounded creature" -- a flyer (or anything up in the air) isn't hit.
  if (moveFlagsFor(moveName).affectsGroundedOnly && !_groundedNow(participant.id)) return 'not grounded';
  // Dream Eater, Dream Rush, Dream Seal, Nightmare, Cerulean Haunt: only a sleeping creature.
  const needs = moveFlagsFor(moveName).targetRequiresStatus;
  if (needs && !(participant.statuses || []).some((s) => s.kind === 'condition' && s.apply === needs)) return `not ${needs}`;
  return null;
});
// Nasty Plot's "attacks with the Wisdom move power": which ability keys a move's power uses.
setMoveAbilityResolver((moveName) => String(findMoveRow(moveName)?.moveStat || '').split('/').map((m) => m.trim().toUpperCase()).filter(Boolean));

/** Throat Chop: "unable to activate sound based attacks for its next 1d4 turns". Rolls the 1d4 (typed in),
 * then disables every move the target KNOWS that's flagged `soundBased` (the move data's own flag) via the
 * existing `move_disabled` condition, each ending after that many of the target's own turns. */
async function _handleDisableSoundMoves({ targetId, moveName, sourceId, sourceName, dc }) {
  const target = session?.participants?.[targetId];
  if (!target) return;
  const sound = (target.moves || []).filter((m) => moveFlagsFor(m).soundBased);
  if (!sound.length) {
    showCombatAlert(`${target.name} knows no sound-based moves -- ${moveName} has nothing to silence.`, { title: moveName });
    return;
  }
  const turns = await promptValueRoll({ dice: '1d4', moveName, description: `${moveName} -- roll 1d4: how many of ${target.name}'s turns are they unable to use sound-based moves?` });
  if (!turns || turns < 1) return;
  try {
    for (const name of sound) {
      await CombatAPI.applyStatus(targetId, buildStatusSpec(
        { kind: 'condition', apply: 'move_disabled', value: name },
        { sourceId, sourceName, moveName, dc, ends: [{ type: 'until_turn', whose: 'holder', point: 'end', count: turns }] }));
    }
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Entrainment / Role Play / Skill Swap / Simple Beam: temporarily replace one ability with another via
 * `ability_override` statuses (see move-effects.js's effectiveAbilities -- an overlay computed from the
 * session's base abilities, never written back, so it can't outlive the status, the combat or the
 * participant). Modes: 'give' (Entrainment: one of THEIR abilities becomes one of YOURS), 'take' (Role
 * Play: one of YOURS becomes one of THEIRS), 'swap' (Skill Swap: both directions), 'replace_with' (Simple
 * Beam: one of THEIRS becomes `replacement`, name only). The human picks which abilities. */
async function _handleAbilitySwap({ mode, attackerId, targetId, moveName, ends, dc, replacement }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!attacker || !target) return;
  const mine = effectiveAbilities(attacker);
  const theirs = effectiveAbilities(target);
  const needMine = mode !== 'replace_with';
  if ((needMine && !mine.length) || !theirs.length) {
    showCombatAlert(`${moveName} needs both creatures to have an ability on record -- apply it by hand.`, { title: moveName });
    return;
  }
  // value2 is the ability it gets, {name, description} -- Simple Beam's `replacement` is a name only.
  const body = (a) => ({ name: a.name, description: a.description || '' });
  const apply = async (holderId, replacedName, replacement) => {
    await CombatAPI.applyStatus(holderId, buildStatusSpec(
      { kind: 'condition', apply: 'ability_override', value: replacedName, value2: replacement },
      { sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends }));
  };
  try {
    if (mode === 'replace_with') {
      const t = await pickOneAbility(theirs, { title: moveName, message: `Which of ${target.name}'s abilities becomes ${replacement}?` });
      if (!t) return;
      await apply(targetId, t.name, { name: replacement, description: '' });
    } else if (mode === 'give') {
      const t = await pickOneAbility(theirs, { title: moveName, message: `Which of ${target.name}'s abilities is replaced?` });
      if (!t) return;
      const m = await pickOneAbility(mine, { title: moveName, message: `Which of your abilities do they get?` });
      if (!m) return;
      await apply(targetId, t.name, body(m));
    } else if (mode === 'take') {
      const m = await pickOneAbility(mine, { title: moveName, message: `Which of your abilities is replaced?` });
      if (!m) return;
      const t = await pickOneAbility(theirs, { title: moveName, message: `Which of ${target.name}'s abilities do you copy?` });
      if (!t) return;
      await apply(attackerId, m.name, body(t));
    } else if (mode === 'swap') {
      const m = await pickOneAbility(mine, { title: moveName, message: `Which of your abilities do you give up?` });
      if (!m) return;
      const t = await pickOneAbility(theirs, { title: moveName, message: `Which of ${target.name}'s abilities do you take?` });
      if (!t) return;
      await apply(attackerId, m.name, body(t));
      await apply(targetId, t.name, body(m));
    }
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Guillotine/Horn Drill/Explosion: "roll a d20; on a 20 the target faints; if the target's level
 * is 10 more than your own, this automatically fails." One d20 per use (cached on the shared `ctx`
 * so an AoE like Explosion doesn't re-ask per creature); the level gate is per target. Fainting
 * sets HP to 0 -- the dying/"death" half of any lethal move is outside this tool by design. */
async function _handleFaintOnRoll({ attackerId, targetId, moveName, effect, ctx, targeted = false }) {
  const caster = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!caster || !target) return;
  const gap = effect.levelGap;
  const casterLevel = Number(caster.level), targetLevel = Number(target.level);
  if (gap && Number.isFinite(casterLevel) && Number.isFinite(targetLevel) && targetLevel >= casterLevel + gap) {
    showCombatAlert(`${target.name} is ${gap}+ levels above ${caster.name} -- ${moveName} automatically fails against them.`, { title: moveName });
    return;
  }
  if (ctx.faintRoll === undefined) {
    ctx.faintRoll = await promptValueRoll({
      dice: '1d20', moveName,
      description: `${moveName} -- roll a d20 (${effect.min} or higher and the target faints).`,
    });
  }
  const roll = ctx.faintRoll;
  if (roll === null || roll === undefined) return; // closed without entering one
  if (roll >= effect.min && targeted && await _imageTakesMove(attackerId, targetId, moveName)) return;
  const text = roll >= effect.min
    ? `${caster.name}'s ${moveName} succeeds (d20 = ${roll}) -- ${target.name} faints`
    : `${caster.name}'s ${moveName} fails (d20 = ${roll}) on ${target.name}`;
  if (roll >= effect.min && target.currentHP > 0) {
    try {
      await CombatAPI.updateStats(targetId, { currentHP: 0 });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
  }
  CombatAPI.logEvent({ type: 'faint', actorId: attackerId, actorName: caster.name, targetId, targetName: target.name, text }).catch(() => {});
}

/** First half of Dig/Dive/Bounce/Fly/Phantom Force/Shadow Force/Aqua Phase: the user "vanishes" into
 * `state` (a plain condition -- underground, underwater, airborne or vanished -- that hides them from
 * every target picker and from apply-damage unless the move lists the state in `hitsStates`), and gets a
 * one-use advantage on their next attack roll for the reappearing strike. Both end by the end of the
 * user's next turn. No attack, target or damage this time. */
async function _enterSemiInvulnerable(combatantId, moveName, state) {
  const holder = session?.participants?.[combatantId];
  const ends = [{ type: 'until_turn', whose: 'holder', point: 'end', count: 1 }];
  const common = { sourceId: combatantId, sourceName: holder?.name, moveName };
  try {
    await CombatAPI.applyStatus(combatantId, buildStatusSpec({ kind: 'condition', apply: state }, { ...common, ends }));
    await CombatAPI.applyStatus(combatantId, buildStatusSpec(
      { kind: 'roll', roll: 'advantage', on: 'attack_rolls', note: `The reappearing strike from ${moveName}` },
      { ...common, ends: [{ type: 'uses', n: 1 }, ...ends] }));
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  CombatAPI.logEvent({ type: 'vanish', actorId: combatantId, actorName: holder?.name, text: `${holder?.name || 'Someone'} used ${moveName} and is now ${state} -- can't be targeted until their next turn` }).catch(() => {});
}

/** Fire Shield's passive retaliation: after a MELEE hit lands on a target holding a
 * `retaliation_on_melee_hit` status (value = damage type, value2 = dice), prompt for the
 * damage roll and apply it to the attacker. Not a reaction -- no window, no floor-grab. The
 * roll prompt appears on the device that resolved the hit (the only one running this flow);
 * the table rolls physically either way. */
async function _maybeMeleeRetaliate(attackerId, targetId, moveName) {
  if (!isMeleeMoveRow(findMoveRow(moveName))) return;
  const holder = session?.participants?.[targetId];
  const shield = (holder?.statuses || []).find(s => s.kind === 'condition' && s.apply === 'retaliation_on_melee_hit');
  if (!shield || holder.currentHP <= 0) return;
  const attackerName = session?.participants?.[attackerId]?.name || 'the attacker';
  // Acid Armor: "must succeed on a CON save or take 1d6 poison damage" -- the attacker's save (enter 0 when it passes).
  const saveNote = shield.ability ? ` (${attackerName} makes a ${shield.ability} save -- enter 0 if it succeeds)` : '';
  const rolled = await promptValueRoll({
    dice: shield.value2, moveName: shield.moveName || 'Retaliation',
    description: `${holder.name}'s ${shield.moveName || 'shield'} erupts against ${attackerName} -- enter the ${shield.value || ''} damage roll${saveNote}`,
  });
  if (rolled === null || rolled <= 0) return;
  try {
    await CombatAPI.applyRetaliation(targetId, attackerId, rolled);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Forced movement (`push`): the caster picks where the target lands. `direction` -- 'away' (every step increases the distance
 * to the caster: "pushed 30 feet away"), 'toward' (pulled, never onto the caster), 'choice' (either -- Magnetic Pulse), 'any'
 * (Circle Throw, Telekinetic Ray; Dawn Dance's random direction is rolled by the table). The distance is `ft`, the target's own
 * speed (`ft: 'speed'`, Roar), or by relative size (`bySize`, Circle Throw: 30ft if your size or smaller, 15ft one size larger,
 * 5ft two or more). Shorter is allowed ("until met by an impeding force"). */
async function _handlePush({ casterId, targetId, effect, moveName }) {
  const tokens = session?.board?.tokens || {};
  const c = tokens[casterId];
  const t = tokens[targetId];
  const target = session?.participants?.[targetId];
  if (!c || !t || !target || casterId === targetId) {
    showCombatAlert(`${moveName}: move ${target?.name || 'the target'} by hand (it isn't on the map).`, { title: moveName });
    return;
  }
  let ft = Number(effect.ft) || 0;
  if (effect.ft === 'speed') ft = maxSpeed(target) || 0;
  if (effect.bySize) {
    const rank = (p) => ({ tiny: 0, small: 1, medium: 2, large: 3, huge: 4, gigantic: 5 })[String(p?.size || 'medium').toLowerCase()] ?? 2;
    const diff = rank(target) - rank(session.participants[casterId]);
    ft = diff <= 0 ? effect.bySize[0] : diff === 1 ? effect.bySize[1] : effect.bySize[2];
  }
  ft = Math.floor(ft / 5) * 5;
  if (!ft) return;
  const cheb = (a, b, x, y) => Math.max(Math.abs(a - x), Math.abs(b - y));
  const d0 = cheb(c.col, c.row, t.col, t.row);
  const dir = effect.direction || 'away';
  const allow = (col, row) => {
    const steps = cheb(t.col, t.row, col, row);
    if (!steps) return false;
    const d1 = cheb(c.col, c.row, col, row);
    const away = d1 - d0 === steps;
    const toward = d0 - d1 === steps && d1 >= 1;
    return dir === 'any' || (dir === 'away' && away) || (dir === 'toward' && toward) || (dir === 'choice' && (away || toward));
  };
  const how = dir === 'away' ? 'away from' : dir === 'toward' ? 'toward' : dir === 'choice' ? 'toward or away from' : 'in any direction from';
  const name = visibleToViewer(target, 'name') ? target.name : '???';
  await pickRepositionCell(session, targetId, t.col, t.row, ft, {
    title: `${moveName}: move ${name}`,
    hint: `Up to ${ft}ft ${how} ${dir === 'any' ? 'where it stands' : session.participants[casterId]?.name || 'the user'}${effect.note ? ` -- ${effect.note}` : ''}. Close to skip.`,
    allow,
  });
}

/** 'hot' | 'cold' | 'temperate' -- the map's environment (Chill / Superheat set one; windy or none counts as temperate). */
function _environmentKind(state) {
  const k = state?.environment?.kind;
  return k === 'hot' || k === 'cold' ? k : 'temperate';
}

/** Dragon Tail: in a trainer battle the target's trainer must switch it out (their device opens the switch picker -- see
 * _maybePromptForcedSwitch); a creature nobody owns (a wild battle) instead moves up to half its speed away from the user. */
async function _handleForceSwitch({ casterId, targetId, effect, moveName }) {
  const target = session?.participants?.[targetId];
  if (!target) return;
  // (the DM's own Pokemon with no NPC trainer is wild too -- only a trainer's party can be switched)
  if (!target.owner || target.combatantType !== 'pokemon' || (target.owner === DM_OWNER && !target.trainerId)) {
    await _handlePush({ casterId, targetId, moveName, effect: { ft: Math.floor((maxSpeed(target) || 0) / 2), direction: 'away',
      note: 'a wild creature lower level than the user flees outright' } });
    return;
  }
  try {
    await CombatAPI.requestForcedSwitch(targetId, moveName, casterId);
  } catch (err) {
    showCombatAlert(err.message, { title: moveName });
  }
}

const _forcedSwitchPrompted = new Set();

/** The server says one of THIS viewer's Pokemon must be switched out (Dragon Tail): ask once, then open the switch picker.
 * Nothing to send in clears the request. */
function _maybePromptForcedSwitch(state) {
  const req = state?.pendingForcedSwitch;
  if (!req || req.owner !== _currentTrainerName()) return;
  const key = `${req.pokemonId}:${state.round}:${state.turnIndex}`;
  if (_forcedSwitchPrompted.has(key)) return;
  _forcedSwitchPrompted.add(key);
  const name = state.participants?.[req.pokemonId]?.name || 'Your Pokémon';
  const dmMon = _dmName && req.owner === _dmName ? state.participants?.[req.pokemonId] : null;
  const available = (dmMon ? _npcBench(state, dmMon.trainerId) : _benchFor(state, req.owner)).filter(b => (b.currentHp ?? 1) > 0);
  if (!available.length) {
    CombatAPI.clearForcedSwitch().catch(() => {});
    enqueuePopup(`forced-switch:${key}`, () => showCombatAlert(`${name} is hit by ${req.moveName || 'a forced switch'}, but you have no other Pokémon to send in -- it stays.`, { title: req.moveName || 'Switch' }));
    return;
  }
  // In turn with the screen's other popups (popup-queue.js); the switch picker it opens then holds the next ones back
  enqueuePopup(`forced-switch:${key}`, () => showCombatAlert(itemData(req.moveName) ? `${name} leaves the battle (${req.moveName}) -- choose who to send in.` : `${name} is too frightened to stay in battle (${req.moveName || 'forced switch'}) -- choose who to send in.`, { title: 'Switch Pokémon' })
    .then(() => openSwitchPopup(dmMon ? { outId: req.pokemonId, bench: available } : { outId: req.pokemonId })), { stillWanted: () => session?.pendingForcedSwitch?.pokemonId === req.pokemonId });
}

/** Sing: "Roll 5d8 + MOVE; the total is how many hit points of creatures this move can affect. Creatures within 30 feet of you
 * are affected in ascending order of their current hit points ... A creature's hit points must be equal to or less than the
 * remaining total." Creatures already asleep, at 0 HP, or out of reach (Fly, Dig) are skipped; one that can't fall asleep
 * (Misty / Electric Terrain, Safeguard, Uproar) is passed over without using up any of the total. */
async function _handleSleepPool({ casterId, effect, moveName }) {
  const caster = session?.participants?.[casterId];
  const tokens = session?.board?.tokens || {};
  if (!caster || !tokens[casterId]) {
    showCombatAlert(`${moveName}: ${caster?.name || 'the singer'} isn't on the map -- resolve it by hand.`, { title: moveName });
    return;
  }
  const dice = tierAt(effect.diceTiers, caster.level) || effect.dice;
  const mod = effect.addMove ? bestMoveStatModifier(findMoveRow(moveName) || {}, caster) : 0;
  const pool = await promptValueRoll({ dice: mod ? `${dice}${mod > 0 ? '+' : ''}${mod}` : dice, moveName,
    description: `${moveName}: roll ${dice} + MOVE -- the total is how many hit points of creatures fall asleep` });
  if (pool === null || pool <= 0) return;
  const reach = effect.radiusFt || 30;
  const candidates = Object.values(session.participants)
    .filter(p => p.id !== casterId && p.status === 'participating' && tokens[p.id] && (p.currentHP ?? 0) > 0)
    .filter(p => (creatureDistanceFt(session.board, caster, p) ?? Infinity) <= reach) // edge to edge, flyers' height too
    .filter(p => !_hiddenState(p, []) && !(p.statuses || []).some(s => s.kind === 'condition' && s.apply === 'asleep'))
    .sort((a, b) => a.currentHP - b.currentHP);
  let left = pool;
  const slept = [];
  for (const p of candidates) {
    if (p.currentHP > left) break;
    try {
      await CombatAPI.applyStatus(p.id, buildStatusSpec({ kind: 'condition', apply: 'asleep' }, { sourceId: casterId, sourceName: caster.name, moveName }));
      left -= p.currentHP;
      slept.push(visibleToViewer(p, 'name') ? p.name : '???');
    } catch {
      // immune -- passed over without using up the total
    }
  }
  CombatAPI.logEvent({ type: 'save', actorId: casterId, actorName: caster.name,
    text: slept.length ? `${caster.name}'s ${moveName} (${pool}) puts ${slept.join(', ')} to sleep` : `${caster.name}'s ${moveName} (${pool}) puts nobody to sleep` }).catch(() => {});
}

/** Feet to the nearest hostile creature on the map (edge to edge, a flyer's height too -- the same distance the server's
 * reaction ranges use), or null when this participant or nobody hostile has a token. Hostile = another side, or another
 * owner in PvP. */
function _nearestHostileFt(state, pid) {
  const tokens = state?.board?.tokens || {};
  const me = state?.participants?.[pid];
  if (!me || !tokens[pid]) return null;
  let best = null;
  for (const [id, p] of Object.entries(state.participants || {})) {
    if (id === pid || p.status !== 'participating' || !tokens[id]) continue;
    const hostile = p.side !== me.side || (state.battleType === 'pvp' && (p.owner || '') !== (me.owner || ''));
    if (!hostile) continue;
    const ft = creatureDistanceFt(state.board, me, p);
    if (ft !== null && (best === null || ft < best)) best = ft;
  }
  return best;
}

/** Blood Shield's own "melee damage you have dealt since the beginning of
 * your last turn": the sum of this participant's logged 'damage' entries
 * from the previous round (their last turn) through now whose move's range
 * is Melee. The log carries no range field, so each entry's move is looked
 * up in the moves dataset; an entry whose move can't be found is skipped
 * rather than guessed. WIP-only, same log-dependency limitation as every
 * other log-derived value here. */
function _meleeDamageSinceLastTurn(session, pid) {
  const since = (session.round || 0) - 1;
  let total = 0;
  for (const e of session.log || []) {
    if (e.type !== 'damage' || e.actorId !== pid || e.targetId === pid || e.round < since) continue;
    if (!e.move || !isMeleeMoveRow(findMoveRow(e.move))) continue;
    total += Number(e.amount) || 0;
  }
  return total;
}

/** Move names used by ANYONE so far in the CURRENT round, read straight off
 * the shared log -- Fusion Bolt's own "if Fusion Bolt or Fusion Flare was
 * already used this round, double the damage" (a combo move pair almost
 * always cast by two DIFFERENT creatures, unlike _lastHitMoveStreak's own
 * single-caster streak). Only 'move-used' log entries carry a move name at
 * all, so this is every move actually confirmed through the normal use-move
 * flow this round, hit or miss alike -- the condition only cares that the
 * move was USED, not that it landed. WIP-only, same log-dependency
 * limitation as every other bridged field here. */
function _movesUsedThisRound(session) {
  const log = session.log || [];
  const currentRound = session.round || 0;
  const names = new Set();
  for (const e of log) {
    if (e.type === 'move-used' && e.move && e.round === currentRound) names.add(e.move);
  }
  return [...names];
}

/** Whether `pid`'s own MOST RECENT attack (any move) missed, read straight
 * off the shared log -- Stomping Tantrum's own "if your last attack missed,
 * double the dice roll". Walks the log backward for `pid`'s own most recent
 * 'damage' or 'miss' entry (whichever comes first going backward) rather
 * than bounding by round, since "your last attack" means whenever that
 * actually was, even if it was earlier the SAME round. false (not true) if
 * no prior attack is found at all -- "your last attack missed" can't be
 * true with no last attack to judge. */
function _didLastAttackMiss(session, pid) {
  const log = session.log || [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.actorId !== pid) continue;
    if (e.type === 'miss') return true;
    if (e.type === 'damage') return false;
  }
  return false;
}

/** The last move `pid` actually used, read straight off the shared log --
 * Oblivion Ink's own "the last move used by the creature is disabled" (a
 * one-time lookup at apply time, not a bridged WIP field, since nothing
 * needs to keep watching it the way _movesUsedThisRound/_didLastAttackMiss
 * do). Only 'move-used' entries carry a move name (routes_combat.py's
 * _apply_move logs one on every confirmed move use, hit or miss alike), so
 * this walks the log backward for pid's own most recent one. null if pid
 * hasn't used a move yet this encounter. */
function _lastMoveUsedBy(session, pid) {
  const log = session.log || [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.type === 'move-used' && e.actorId === pid && e.move) return e.move;
  }
  return null;
}

/** The viewer's party Pokemon (party slots 1-6) that aren't currently fighting. One that has been in the battle before (benched
 * or fainted) keeps its session record -- id, HP, VP, initiative -- so switching back resumes it instead of starting fresh;
 * one that hasn't has to roll initiative when it's first sent out (combat.js's switch popup asks for it). */
function _benchFor(session, myName) {
  if (!myName || (_dmName && myName === _dmName)) return []; // the DM's are per NPC trainer (_npcBench)
  const mine = Object.values(session.participants || {}).filter(p => p.owner === myName && p.combatantType === 'pokemon');
  const keys = [];
  for (const p of allCachedPokemon()) {
    const slot = parseInt(p.partySlot, 10);
    if (slot >= 1 && slot <= 6) keys.push({ key: pokemonKey(p.name), slot });
  }
  keys.sort((a, b) => a.slot - b.slot);
  return keys.map(({ key }) => {
    const bench = _withItemInitiative({ ...buildPokemonCombatant(key) });
    const existing = mine.find(p => p.name === bench.name);
    if (existing && existing.status === 'participating') return null; // already out there
    if (existing) {
      bench.id = existing.id;
      bench.currentHp = existing.currentHP; bench.currentVp = existing.currentVP;
      bench.hasRolledInitiative = true;
      bench.initiativeTotal = existing.initiative ?? bench.initiativeTotal;
    } else {
      bench.hasRolledInitiative = false;
    }
    return bench;
  }).filter(Boolean);
}

/** An NPC trainer's party (the DM's Pokemon with that `trainerId`) that isn't out fighting -- what its switch offers.
 * A wild Pokemon has no trainer, so nothing (the user's call, 2026-12-18: only a trainer's Pokemon switch). */
function _npcBench(session, trainerId) {
  if (!trainerId) return [];
  return Object.values(session?.participants || {})
    .filter(p => p.trainerId === trainerId && p.combatantType === 'pokemon' && p.status !== 'participating')
    .map((p) => {
      const c = _hasFullStatBlock(p) ? _richCombatantFromParticipant(p) : _standInCombatant(p);
      return { ...c, id: p.id, name: p.name, image: p.image, level: p.level, types: c.types || [p.type1, p.type2].filter(Boolean),
        currentHp: p.currentHP, maxHp: p.maxHP, currentVp: p.currentVP, maxVp: p.maxVP,
        hasRolledInitiative: true, initiativeTotal: p.initiative ?? 0 };
    });
}

/** What a switch for Pokemon `pokemonId` offers (U-turn, Baton Pass, Lunar Dance, Dragon Tail): the switch is for that one,
 * and a DM Pokemon picks from its own NPC trainer's party. */
function _switchArgsFor(pokemonId) {
  const p = session?.participants?.[pokemonId];
  if (_dmName && p?.owner === _dmName) return { outId: pokemonId, bench: _npcBench(session, p.trainerId) };
  return { outId: pokemonId };
}

/** The adventure map's Switch Pokemon (adventure-map.js): this player's Pokemon on the map, and the party ones that
 * aren't (_benchFor). */
function _adventureSwitchOptions() {
  const me = _currentTrainerName();
  const out = Object.values(session?.participants || {})
    .filter(p => p.owner === me && p.combatantType === 'pokemon' && p.status === 'participating' && session.board?.tokens?.[p.id])
    .map(p => ({ id: p.id, name: p.name, image: p.image, sub: `HP ${p.currentHP}/${p.maxHP}` }));
  const bench = _benchFor(session, me)
    .map(b => ({ name: b.name, image: b.image, sub: `HP ${b.currentHp}/${b.maxHp}`, combatant: b }));
  return { out, bench };
}

/** Calls `outId` back (null: none out) and sends `item`'s Pokemon out next to the trainer -- one new to the adventure is
 * added first, benched (routes_combat.py's _adventure_switch). */
async function _adventureSwitch(outId, item) {
  const bench = item.combatant;
  try {
    let inId = bench.id && session.participants[bench.id] ? bench.id : null;
    if (!inId) {
      inId = `p${Math.random().toString(36).slice(2, 10)}`;
      await CombatAPI.addParticipant({ ..._combatantToParticipant(bench), id: inId, initiative: null, status: 'spectating' });
    }
    await CombatAPI.adventureSwitch(outId, inId);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Switch Pokémon' });
  }
}

/** Switches the viewer's active Pokemon for `bench` in the shared battle: a Pokemon new to the fight is added to the session
 * first (as a spectator, with its freshly rolled initiative), then the server swaps the two -- map token, turn, and (Baton Pass)
 * statuses -- see routes_combat.py's _switch_pokemon. */
async function _switchPokemonShared(bench, options = {}) {
  const myName = _currentTrainerName();
  // The one the switch is for (U-turn's user, an NPC trainer's Pokemon out there), else this player's Pokemon out there
  const named = options.outId ? session?.participants?.[options.outId] : null;
  const out = named?.status === 'participating' ? named
    : Object.values(session?.participants || {}).find(p => p.owner === myName && p.combatantType === 'pokemon' && p.status === 'participating');
  if (!out) {
    showCombatAlert('You have no Pokémon in the battle to switch out.', { title: 'Switch' });
    return;
  }
  try {
    // Where it appears: a free tile within 20ft of the trainer, picked on the map. (No trainer or no map tokens: the server places it.)
    let tile = null;
    const trainer = out.trainerId ? (session.board?.tokens?.[out.trainerId] ? session.participants[out.trainerId] : null) // an NPC trainer's
      : Object.values(session.participants).find(p => p.owner === myName && p.combatantType === 'trainer' && session.board?.tokens?.[p.id]);
    if (trainer && session.board?.tokens?.[out.id]) {
      tile = await pickSwitchTile({ session, trainerId: trainer.id, outId: out.id, incoming: { name: bench.name, image: bench.image, size: bench.size, speeds: bench.speeds, abilities: bench.abilities } });
      if (!tile) return; // cancelled -- nothing has changed yet
    }
    let inId = bench.id && session.participants[bench.id] ? bench.id : null;
    if (!inId) {
      inId = `p${Math.random().toString(36).slice(2, 10)}`;
      await CombatAPI.addParticipant({ ..._combatantToParticipant(bench), id: inId, status: 'spectating' });
    }
    const result = await CombatAPI.switchPokemon(out.id, inId, !!options.pass, tile, options.move || null);
    // A hostile creature may get a chance to react (Pursuit, Block) -- the switch waits on that window; run its clock.
    if (result?.data?.pendingReaction) waitForOpenWindow();
  } catch (err) {
    showCombatAlert(err.message, { title: 'Switch' });
  }
}

/** Moves the DM gave this creature mid-battle (the DM console's Edit -- participant.dmAddedMoves) join this device's own
 * copy of it; one the DM took away again leaves it. A move this device has never heard of (one of the DM's own, made just
 * now) has the move list fetched again. */
let _movesFetch = null;
function _mergeDmMoves(merged, prior, p) {
  const now = p.dmAddedMoves || [];
  const before = prior?._dmMoves || [];
  if (!now.length && !before.length) return;
  merged.moves = [...new Set([...(merged.moves || []).filter(m => !before.includes(m) || now.includes(m)), ...now])];
  merged._dmMoves = [...now];
  let known = [];
  try { known = JSON.parse(sessionStorage.getItem('moves') || '[]').map(m => m.name); } catch { /* none yet */ }
  if (!now.some(m => !known.includes(m)) || _movesFetch) return;
  _movesFetch = DmAPI.allMoves()
    .then((res) => {
      if (Array.isArray(res?.data)) { sessionStorage.setItem('moves', JSON.stringify(res.data)); refreshCombatMoves(); }
      if (session?.active) _syncMainFocus(session);
    })
    .catch(() => {})
    .finally(() => { setTimeout(() => { _movesFetch = null; }, 30000); });
}

function _syncLocalCombatState(session) {
  _enterBattleSync();

  const myName = _currentTrainerName();
  const existing = JSON.parse(sessionStorage.getItem(WIP_COMBAT_STATE_KEY) || 'null');
  const existingById = new Map((existing?.combatants || []).map(c => [c.id, c]));
  const myTrainerRich = myName ? buildTrainerCombatant() : null;

  _myParticipantIds = new Set();
  const activeId = session.reactingParticipantId || session.turnOrder[session.turnIndex];

  const combatants = session.turnOrder.map(id => {
    const p = session.participants[id];
    if (!p || !p.owner || p.owner !== myName) return null;

    _myParticipantIds.add(p.id);
    const prior = existingById.get(p.id);
    let merged, resolved = true;
    if (prior) {
      merged = { ...prior };
    } else if (myTrainerRich && p.name === myTrainerRich.name) {
      merged = { ...myTrainerRich };
    } else {
      const key = _resolveMyPokemonKey(p.name);
      if (key) {
        merged = { ...buildPokemonCombatant(key) };
      } else if (_hasFullStatBlock(p)) {
        // Nothing in this tab's storage to build it from (the DM console's creatures never are), but its own
        // participant record carries the full stat block.
        merged = _richCombatantFromParticipant(p);
      } else {
        merged = _standInCombatant(p);
        resolved = false;
      }
    }
    merged.id = p.id;
    _mergeDmMoves(merged, prior, p);
    // The shared session owns the effects the shared combat applied; hand-added local
    // badges (combat.js's add-status buttons) are kept, the shared ones re-derived.
    merged.statusEffects = [
      ...(merged.statusEffects || []).filter(se => !se.serverStatusId),
      ...(p.statuses || []).map(st => _statusToBadge(st, session.round)),
    ];
    // A change here that this device didn't already know about (prior's old
    // value differs from the server's) means someone ELSE's action moved
    // this HP/VP -- the only realistic case being another player's
    // apply-damage landing a hit on this combatant. That path never touches
    // this device's own saveCombatState, so it's the one HP/VP change
    // _onLocalCombatStateSave's DB-persist hook can never see; persist it
    // here instead so a hit taken while it's not your turn still ends up in
    // the real trainer/Pokemon record, not just this ephemeral session.
    if (prior && resolved && (prior.currentHp !== p.currentHP || prior.currentVp !== p.currentVP)) {
      _persistStatsToDb(merged, p.currentHP, p.currentVP);
    }
    merged.currentHp = p.currentHP; merged.maxHp = p.maxHP;
    merged.currentVp = p.currentVP; merged.maxVp = p.maxVP;
    // Bide's own two-phase state (see routes_combat.py's _bide_use) -- read
    // straight off the live participant, never held locally, since it's the
    // server that decides "activate" vs "resolve" each time the move is used.
    merged.bideCharging = !!p.bideChargingSinceLogId;
    merged.pendingBideDamage = p.pendingBideDamage ?? null;
    // Psychic Terrain: grounded creatures can't use bonus actions at all (the server rejects it too).
    merged.activeTerrains = terrainsAffecting(session, p.id); // only the terrains this combatant is standing in
    merged.item = p.item || ''; // what it holds now -- eaten, stolen or knocked off since it joined
    merged.ateBerry = !!p.ateBerry; // Belch
    merged.lastItemUsed = p.lastItemUsed || null; // Recycle: { name, round }
    merged.itemsOff = p.itemsOff || ''; // why its items do nothing (Embargo, Magic Room, Klutz)
    merged.itemsEmbargoed = (p.statuses || []).some((s) => s.kind === 'condition' && s.apply === 'embargo'); // Embargo: held items do nothing
    merged.activeWeathers = weathersAffecting(session, p.id); // ...and the weather (Solar Beam's "in harsh sunlight" reads this)
    // Forecast: the type its ability gives it in this weather is its type for STAB too (the server's chart reads it already).
    const abilityType = (p.statuses || []).find(s => s.kind === 'condition' && s.apply === 'type_changed' && s.fromAbility && s.value);
    if (abilityType) merged.types = [abilityType.value, abilityType.value2].filter(Boolean);
    merged.repeatBlocked = repeatBlocked(p); // Truant: last round's moves can't be used again this round
    merged.mischief = _mischiefOptions(p); // Mischief Maker: its "Go next" / "Go last" buttons
    const psychic = merged.activeTerrains.find(t => terrainKindOf(t) === 'psychic');
    merged.bonusActionBlockedBy = psychic && isGroundedIn(p, merged.activeTerrains) ? psychic.name : '';
    merged.bonusActionUsed = !!p.bonusActionUsed; // one bonus action per round -- see combat.js's _isBonusActionMove
    // The DM's own creatures can act any time (the user's call, 2026-12-02) -- out of turn, combat.js asks the DM first
    // ("it's not its turn -- are you sure?") and the server lets it through (routes_combat.py's _holds_floor).
    const dmAnyTime = !!_dmName && p.owner === _dmName && p.status === 'participating';
    merged.hasFloor = p.id === activeId || dmAnyTime; // its turn, its reaction or its extra action -- combat.js's move popup only allows a move then
    merged.dmOutOfTurn = dmAnyTime && p.id !== activeId;
    if (_dmName && p.combatantType === 'trainer') {
      // An NPC trainer's own party: its "⇄ Switch Pokémon" swaps its Pokemon out there for one of these (combat.js)
      merged.bench = _npcBench(session, p.id);
      merged.switchOutId = session.turnOrder.find(id => session.participants[id]?.trainerId === p.id
        && session.participants[id].combatantType === 'pokemon' && session.participants[id].status === 'participating') || null;
    }
    if (p.combatantType === 'trainer') {
      // Arena Trap / Shadow Tag: the one ⇄ Switch would call back (as _switchPokemonShared picks it) can't go -- the
      // button is greyed out with the reason, before any initiative is rolled or tile picked.
      const outMon = merged.switchOutId ? session.participants[merged.switchOutId]
        : Object.values(session.participants).find(q => q.owner === p.owner && q.combatantType === 'pokemon' && q.status === 'participating');
      const lock = outMon ? switchLockOf(outMon.id) : null;
      merged.switchLock = lock ? `${outMon.name} can't be switched out: ${lock.holder.name}'s ${lock.ability} holds it` : '';
    }
    merged.dashed = !!p.dashed; // Dash's "(on)" on its button
    merged.reacting = session.reactingParticipantId === p.id; // Protect / Wide Guard / Reflect only do anything then
    merged.actionUsed = !!p.actionUsed; // Disengage / a trainer's Attack spent it -- locks the card's Actions row
    merged.bideHeld = !!p.bideHeld;
    // Archive Blast's own "every type of move you have witnessed so far
    // during this battle" -- distinct move types from the shared log,
    // AFTER this participant's own join entry ("since the user was sent
    // out", not from round 1 -- the user's own call). WIP-only, same
    // limitation as Bide -- the legacy standalone engine has no log
    // equivalent at all to derive this from.
    merged.witnessedMoveTypes = _witnessedMoveTypesSince(session, p.id);
    // Power Trip's own "each positive stat change affecting you" -- counted
    // straight off the raw session participant's own statuses (see
    // move-effects.js's activeBuffCount), same WIP-only bridging pattern as
    // witnessedMoveTypes above (quietly reads 0 on the legacy engine, which
    // never populates this field at all).
    merged.activeBuffCount = activeBuffCount(p);
    merged.activeBuffCountsByStat = activeBuffCountsByStat(p);
    merged.echoedVoiceMultiplier = echoedVoiceMultiplier(session, p.id);
    // Fury Cutter/Ice Ball/Rollout's own consecutive-hit escalation -- see
    // _lastHitMoveStreak's own docstring. Same WIP-only bridging pattern.
    merged.lastHitMoveStreak = _lastHitMoveStreak(session, p.id);
    // Fusion Bolt's own "if Fusion Bolt or Fusion Flare was already used
    // this round" -- see _movesUsedThisRound's own docstring. Same move
    // names regardless of WHO this combatant is, so it's bridged once per
    // sync, not scoped to p.id -- harmless to compute per-combatant since
    // _syncLocalCombatState already runs once per owned combatant anyway.
    merged.movesUsedThisRound = _movesUsedThisRound(session);
    // Stomping Tantrum's own "if your last attack missed" -- see
    // _didLastAttackMiss's own docstring. Same WIP-only bridging pattern.
    merged.lastAttackMissed = _didLastAttackMiss(session, p.id);
    // Calm Mind/Tail Glow's own "double your STAB [bonus/damage]" -- a
    // standalone flag condition (same family as guaranteed_next_crit/
    // guaranteed_next_hit, see move-effects-schema.md's own vocab note),
    // read straight off p's own live statuses and bridged onto the merged
    // combatant so computeMoveData's call in combat.js can see it (that
    // function only ever receives this WIP-built `c`, never the raw
    // session participant).
    merged.damageRollBonus = damageRollBonusOf(p);
    // Dig/Fly/...'s reappearing second use costs no VP again (see combat.js's vpCostOverride).
    merged.semiHeldMoves = (p.statuses || []).filter((s) => s.kind === 'condition' && UNTARGETABLE_STATES.includes(s.apply) && s.moveName).map((s) => s.moveName);
    // Charged moves / held targets: using the move again releases it or follows up, free (see _twoStageFlow).
    merged.releasableMoves = _releasableMoves(p);
    // Outrage's rampage: which round of it each move is on (combat.js's self_rampage_round doubles the dice from it).
    merged.rampageRounds = Object.fromEntries((p.moves || []).map((n) => [n, _rampageOf(p, n)?.round || 0]).filter(([, r]) => r > 1));
    // What it can't use right now (combat.js's move popup refuses those): Disable / Imprison / Throat Chop's disabled
    // moves, Encore's "only this one", and burrowed underground on the map (only a move like Dig, or one on itself).
    merged.disabledMoves = (p.statuses || []).filter((s) => s.kind === 'condition' && s.apply === 'move_disabled' && s.value).map((s) => s.value);
    merged.lockedMove = (p.statuses || []).find((s) => s.kind === 'condition' && s.apply === 'move_locked_to' && s.value)?.value || null;
    merged.burrowed = (session?.board?.tokens?.[p.id]?.z || 0) < 0;
    // Can't act at all (combat.js's move popup refuses every move but the ones made for that state): the same list as
    // conditions.py's INCAPACITATING_CONDITIONS -- the server's own use-move check is never reached, the shared battle
    // pays for a move itself (move-commit.js).
    merged.incapacitatedBy = (p.statuses || []).find((s) => s.kind === 'condition' && _INCAPACITATING.includes(s.apply))?.apply || null;
    merged.powerUpStacks = (p.statuses || []).find((s) => s.kind === 'condition' && s.apply === 'power_up')?.stacks || 0;
    // Spirit Growth: moves using these abilities cost half VP (see combat.js's vpCostOverride).
    merged.vpHalvedAbilities = (p.statuses || []).filter((s) => s.kind === 'condition' && s.apply === 'vp_cost_halved' && s.value).map((s) => String(s.value).toUpperCase());
    merged.stabMultiplier = (p.statuses || []).some((s) => s.kind === 'condition' && s.apply === 'stab_doubled') ? 2 : 1;
    // Move gates on the user's own state (combat.js's selfRequirementUnmet): Snore needs `asleep`, Recompose no enemy in reach.
    merged.liveStatuses = p.statuses || [];
    merged.environmentKind = _environmentKind(session); // Thermal Shock
    merged.enteredRound = p.enteredRound ?? null; // Fake Out / First Impression
    // Pursuit's doubled dice against a switch-out: the trigger of the window this participant is reacting to.
    merged.reactingToTrigger = session.reactingParticipantId === p.id ? (session.pendingReaction?.trigger || null) : null;
    merged.nearestHostileFt = _nearestHostileFt(session, p.id);
    // A direct read of the server's own pool (see move-effects.js's tempHpRemaining),
    // not a base+delta round-trip like the stat fields below -- it shrinks on its own as
    // damage lands, there's no "manual edit" to preserve.
    merged.tempHp = tempHpRemaining(p);
    // Entrainment/Role Play/Skill Swap/Simple Beam: the session's BASE abilities with any live overrides
    // applied (never persisted, so it reverts with the status / when the combat or the participant ends).
    if (p.abilities?.length) merged.abilities = effectiveAbilities(p);
    if (resolved) {
      merged.hasStatBlock = true;
      // Live stat statuses (AC -1, all abilities +1, ...) move the card's CURRENT AC and ability
      // scores/modifiers -- the same values the Modify Stats buttons edit, and the ones the move
      // popup reads for attack bonus, damage bonus and Move DC -- so a buff or debuff shows up
      // everywhere at once. Only the change since the last sync is applied, so manual edits stay.
      reapplyStatDeltas(merged, merged.appliedStatMods, { ...statDeltas(p), set: statSetOverrides(p) });
    }
    // This IS the server's current value -- prime the dedupe cache with it
    // so the very next local save (even one unrelated to HP/VP) doesn't
    // get misread as a new change and echoed straight back.
    _lastSyncedStats[p.id] = { hp: p.currentHP, vp: p.currentVP };
    return merged;
  }).filter(Boolean);

  // -1, not 0, when the active participant isn't one of mine -- so no card
  // in this now-own-only list is ever falsely highlighted as "your turn".
  const foundIdx = combatants.findIndex(c => c.id === activeId);
  const local = {
    phase: 'battle', round: session.round,
    activeTurnIndex: foundIdx,
    combatants,
    // The trainer's party Pokemon that aren't in the battle right now -- what the "⇄ Switch Pokémon" picker offers.
    bench: _benchFor(session, myName),
    // Read off the server session, not this device's own local cache
    // (existing) -- weather/terrain are shared session state now (see
    // routes_combat.py's set-weather/set-terrain), so every device sees
    // whatever the DM actually set, not just whoever set it.
    weather: session.weather || null, terrain: session.terrain || null, environment: session.environment || null,
  };
  sessionStorage.setItem(WIP_COMBAT_STATE_KEY, JSON.stringify(local));
  return local;
}

// ---------------------------------------------------------------------------
// Placement -- after initiative, before the battle/turn-order view, each
// player places their own trainer then their own Pokémon on the grid, one
// at a time. Live: other players currently placing broadcast a hover
// preview (see routes_combat.py's hover-token) that renders here as a
// translucent ghost, and every confirmed placement (confirm-placement)
// shows immediately via the normal session broadcast, same channel as
// everything else in this file.
// ---------------------------------------------------------------------------

function renderPlacementPhase(state, currentId) {
  injectBattleMapStyles();
  const current = state.participants[currentId];
  const { cols, rows } = state.board.grid;
  const bg = state.board.backgroundImage;
  return `
    <div class="placement-page">
      <style>${PLACEMENT_CSS}</style>
      <div class="placement-header-bar">
        <button class="placement-back-btn" id="placementBackBtn">← Back</button>
        <div class="placement-title">${state.battleType === 'adventure' ? 'Adventure' : '📍 Place Your Team'}</div>
      </div>
      <div class="placement-body">
        <div class="placement-prompt">${_adventureSpotFor(state, currentId)
          ? `<strong>${current?.name || '…'}</strong> starts on the same square as on the adventure -- confirm it, or click another cell.`
          : `Click a cell to preview <strong>${current?.name || '…'}</strong>'s position, then confirm it.`}</div>
        <div class="placement-actions" id="placementActions"></div>
        <div class="placement-stage${bg ? ' has-bg' : ''}" id="placementStage"
             style="aspect-ratio:${cols} / ${rows};${bg ? ` background-image:url(${bg});` : ''}">
          <div class="placement-grid" id="placementGrid" style="${gridTemplateStyle(state.board)}">${gridCellsHtml(state.board, 'bmap-cell')}</div>
          <div class="bmap-objects">${mapObjectsHtml(state.board)}</div>
          <div class="placement-tokens" id="placementTokens"></div>
        </div>
        ${state.battleType === 'pvp' ? `
        <div class="placement-bg-picker">
          <label for="placementGridCols">Grid Size</label>
          <div class="placement-grid-size-row">
            <input type="number" id="placementGridCols" min="1" value="${cols}" style="width:56px;" title="Squares down the TV">
            <span>×</span>
            <input type="number" id="placementGridRows" min="1" value="${rows}" style="width:56px;" title="Squares across the TV (the other number follows, so the squares stay square on the TV)">
            <button type="button" id="placementSetGridBtn">Set</button>
          </div>
        </div>` : '' /* PvE: the DM made this map in the DM console -- its size and background stay as built */}
        ${state.battleType === 'pvp' ? `
        <div class="placement-bg-picker">
          <label for="placementBgSelect">Battle Background</label>
          <select id="placementBgSelect">
            <option value="">No Background</option>
          </select>
        </div>` : ''}
      </div>
    </div>`;
}

/** A cell is unusable as currentId's placement anchor if ANY cell of ITS
 * OWN footprint from here (a Large/Huge Pokemon spans more than the one
 * cell actually clicked -- see footprintForSize) would run off the grid,
 * or would overlap a cell already holding a CONFIRMED token (anyone's --
 * a trainer and their own Pokémon can't share a square either, and each
 * existing token blocks its own full footprint, not just its anchor cell)
 * or another participant's CURRENT hover/staging preview. `currentId`'s
 * own hover echo (the server broadcasts your own hover-token calls back to
 * you too) is excluded, same as the ghost-rendering below already did. */
function _isCellTaken(state, col, row, currentId) {
  const { cols, rows } = state.board.grid;
  const mySize = footprintForSize(state.participants[currentId]?.size);
  const myCells = footprintCells(col, row, mySize);
  if (myCells.some(c => c.col < 0 || c.row < 0 || c.col >= cols || c.row >= rows)) return true;

  const overlaps = (otherCol, otherRow, otherSize) =>
    footprintCells(otherCol, otherRow, otherSize)
      .some(oc => myCells.some(mc => mc.col === oc.col && mc.row === oc.row));

  const occupied = Object.entries(state.board.tokens)
    .some(([id, pos]) => id !== currentId &&
      overlaps(pos.col, pos.row, footprintForSize(state.participants[id]?.size)));
  if (occupied) return true;
  // The DM's blocked squares (board.marks) can't be stood on, unless it floats (Levitate...) -- the server refuses them too.
  if (!isLevitating(state.participants[currentId]) && myCells.some(c => state.board.marks?.[`${c.col},${c.row}`] === 'blocked')) return true;

  return Object.entries(_hoverGhosts)
    .some(([id, pos]) => pos && id !== currentId &&
      overlaps(pos.col, pos.row, footprintForSize(state.participants[id]?.size)));
}

let _backgroundOptionsCache = null; // [{key,label,url}] from list-backgrounds, fetched once and reused

/** Fills in every option beyond the static "No Background" one already in
 * the markup (see renderPlacementPhase) -- async since the list is a
 * network call the initial synchronous render can't wait on. Guards
 * against the select having been torn down (rerendered away, or this
 * trainer's placement finished) by the time the fetch resolves. */
async function _populateBackgroundSelect(selectEl, currentUrl) {
  if (!_backgroundOptionsCache) {
    try {
      const result = await CombatAPI.listBackgrounds();
      _backgroundOptionsCache = result.status === 'success' ? result.backgrounds : [];
    } catch {
      _backgroundOptionsCache = [];
    }
  }
  if (!document.body.contains(selectEl)) return;
  selectEl.insertAdjacentHTML('beforeend',
    _backgroundOptionsCache.map(b => `<option value="${b.url}">${b.label}</option>`).join(''));
  selectEl.value = currentUrl || '';
}

/** Keeps the placement stage's background/aspect-ratio and the picker's own
 * value in sync with the live session -- another player picking a
 * background (or the DM resizing the grid) should show up here too, not
 * just on whoever set it. */
function _syncPlacementBackground(state) {
  const stageEl = document.getElementById('placementStage');
  if (stageEl) {
    const { cols, rows } = state.board.grid;
    stageEl.style.aspectRatio = `${cols} / ${rows}`;
    const url = state.board.backgroundImage;
    stageEl.classList.toggle('has-bg', !!url);
    stageEl.style.backgroundImage = url ? `url(${url})` : '';
  }
  const bgSelect = document.getElementById('placementBgSelect');
  if (bgSelect && document.activeElement !== bgSelect) bgSelect.value = state.board.backgroundImage || '';

  // A size being typed (not Set yet) stays put through other players' updates -- unless someone else Sets a new size.
  const colsInput = document.getElementById('placementGridCols');
  const rowsInput = document.getElementById('placementGridRows');
  const serverSize = `${state.board.grid.cols}x${state.board.grid.rows}`;
  if (_gridDraftBase && _gridDraftBase !== serverSize) _gridDraftBase = null;
  if (!_gridDraftBase) {
    if (colsInput && document.activeElement !== colsInput) colsInput.value = state.board.grid.cols;
    if (rowsInput && document.activeElement !== rowsInput) rowsInput.value = state.board.grid.rows;
  }
}

// The board size when the grid-size fields were last edited; null when they just mirror the server.
let _gridDraftBase = null;

// Which way the token being placed faces (degrees clockwise from up, 45-degree steps) -- turned with the buttons next to
// Confirm (or Q / E) and sent with confirm-placement.
let _stagedFacing = 0;
// How high it's released (ft, 0 = on the ground): a creature that can fly or hover can be sent out in the air (the
// user's call, 2026-10-15) -- ▲ / ▼ next to Confirm, within what it can reach (move-effects.js's altitudeLimits).
let _stagedZ = 0;

function _renderPlacementActions(currentId) {
  const el = document.getElementById('placementActions');
  if (!el) return;
  const high = altitudeLimits(session?.participants?.[currentId])[1];
  const altHtml = high === 0 ? '' : `
       <div class="placement-rotate">
         <button type="button" class="placement-rotate-btn" data-alt="-5" title="Release it 5ft lower"${_stagedZ <= 0 ? ' disabled' : ''}>▼</button>
         <span class="placement-alt-label">${_stagedZ ? `↑${_stagedZ}ft` : 'Ground'}</span>
         <button type="button" class="placement-rotate-btn" data-alt="5" title="Release it 5ft higher"${high !== null && _stagedZ >= high ? ' disabled' : ''}>▲</button>
       </div>`;
  el.innerHTML = _stagedPosition
    ? `<div class="placement-rotate">
         <button type="button" class="placement-rotate-btn" data-turn="-45" title="Turn left 45° (Q)">⟲</button>
         <button type="button" class="placement-rotate-btn" data-turn="45" title="Turn right 45° (E)">⟳</button>
       </div>${altHtml}
       <button class="placement-confirm-btn" id="placementConfirmBtn">✅ Confirm Placement${_stagedZ ? ` (${_stagedZ}ft up)` : ''}</button>`
    : '';
}

/** ▲ / ▼ on the placement screen: the height the creature is released at, never below the ground or above its reach. */
function _stepStagedAltitude(delta, currentId) {
  const high = altitudeLimits(session?.participants?.[currentId])[1];
  _stagedZ = Math.max(0, _stagedZ + delta);
  if (high !== null) _stagedZ = Math.min(high, _stagedZ);
  _renderPlacementActions(currentId);
  _renderPlacementTokens(session, currentId);
}

function _turnStagedPlacement(delta, currentId) {
  if (!_stagedPosition) return;
  _stagedFacing = (((_stagedFacing + delta) % 360) + 360) % 360;
  _renderPlacementTokens(session, currentId);
}

function _refreshCellTakenStates(state, currentId) {
  const gridEl = document.getElementById('placementGrid');
  if (!gridEl) return;
  gridEl.querySelectorAll('[data-cell]').forEach(cell => {
    const [col, row] = cell.dataset.cell.split(',').map(Number);
    cell.classList.toggle('taken', _isCellTaken(state, col, row, currentId));
  });
}

function _renderPlacementTokens(state, currentId) {
  const layer = document.getElementById('placementTokens');
  if (!layer) return;

  const html = [];

  Object.entries(state.board.tokens).forEach(([id, pos]) => {
    const p = state.participants[id];
    if (!p) return;
    const name = visibleToViewer(p, 'name') ? p.name : '???';
    const rect = cellRect(state.board, pos.col, pos.row, footprintForSize(p.size));
    html.push(`
      <div class="placement-token ${p.side}" data-token-id="${id}" title="${name}" style="left:${rect.left};top:${rect.top};width:${rect.width};height:${rect.height};">
        <div class="placement-token-portrait"><div class="bmap-sprite" data-portrait-id="${id}" style="transform:${spriteTransform(pos.facing || 0)}"></div></div>
      </div>`);
  });

  Object.entries(_hoverGhosts).forEach(([id, pos]) => {
    if (!pos || id === currentId) return; // no ghost for your own in-progress placement
    if (state.board.tokens[id]) return; // already confirmed -- the real token above is authoritative
    const p = state.participants[id];
    if (!p) return;
    const name = visibleToViewer(p, 'name') ? p.name : '???';
    const rect = cellRect(state.board, pos.col, pos.row, footprintForSize(p.size));
    html.push(`
      <div class="placement-token ghost ${p.side}" title="${name}" style="left:${rect.left};top:${rect.top};width:${rect.width};height:${rect.height};">
        <div class="placement-token-portrait" data-portrait-id="${id}"></div>
      </div>`);
  });

  if (_stagedPosition) {
    const current = state.participants[currentId];
    if (current) {
      const name = visibleToViewer(current, 'name') ? current.name : '???';
      const rect = cellRect(state.board, _stagedPosition.col, _stagedPosition.row, footprintForSize(current.size));
      html.push(`
        <div class="placement-token staged ${current.side}" title="${name}" style="left:${rect.left};top:${rect.top};width:${rect.width};height:${rect.height};">
          <div class="placement-token-portrait"><div class="bmap-sprite" data-portrait-id="${currentId}" style="transform:${spriteTransform(_stagedFacing)}"></div></div>
          ${_stagedZ ? `<span class="placement-alt-badge">↑${_stagedZ}ft</span>` : ''}
        </div>`);
    }
  }

  layer.innerHTML = html.join('');

  layer.querySelectorAll('[data-portrait-id]').forEach(el => {
    const p = state.participants[el.dataset.portraitId];
    if (p) patchPortraitMedia(el, p.image, p.name, { small: true });
  });
}

/** A battle on the adventure's own map (the DM's "Start encounter", the user's call, 2026-11-13): the square
 * `currentId` stood on in the adventure (routes_combat.py's startSpots -- known by owner, kind and name, since a creature
 * joins as a new participant), if it's still free -- null otherwise. */
function _adventureSpotFor(state, currentId) {
  const p = state.participants?.[currentId];
  if (!p?.owner || p.owner === 'DM' || !Array.isArray(state.startSpots)) return null;
  return state.startSpots.find(s => s.owner === p.owner && s.name === p.name
    && (!s.kind || !p.combatantType || s.kind === p.combatantType)
    && !_isCellTaken(state, s.col, s.row, currentId)) || null;
}

function attachPlacementListeners(state, currentId) {
  _stagedPosition = null;
  _stagedFacing = 0;
  _stagedZ = 0;
  // Starts on its square from the adventure -- Confirm, or click another one
  const spot = _adventureSpotFor(state, currentId);
  if (spot) {
    _stagedPosition = { col: spot.col, row: spot.row };
    _stagedFacing = spot.facing || 0;
    CombatAPI.hoverToken(currentId, spot.col, spot.row).catch(() => {}); // held for it, as a click would
  }
  _renderPlacementActions(currentId);
  _renderPlacementTokens(state, currentId);
  _refreshCellTakenStates(state, currentId);

  // By this point the trainer's own combatants have already been added
  // server-side (see onComplete above), so "back" can't just return to
  // Setup/Initiative without leaving duplicates behind -- it backs all the
  // way out of joining instead, via the same leave-session cleanup as the
  // End Battle button, and drops the trainer back on their own card.
  document.getElementById('placementBackBtn')?.addEventListener('click', async () => {
    if (_dmName) {
      // The DM's creatures stay in the battle -- Back just stops placing (the rest can be placed later).
      _placementQueue = []; _joinStage = null; _hoverGhosts = {};
      _rerenderFull();
      return;
    }
    try { await CombatAPI.leaveSession(_currentTrainerName(), session?.logFile); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
    sessionStorage.removeItem(WIP_COMBAT_STATE_KEY);
    _joinStage = null; _joinState = null; _placementQueue = []; _hoverGhosts = {};
    window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
  });

  // Battle background picker (PvP only, see renderPlacementPhase) -- the
  // list is fetched once and cached module-wide (rarely changes), and the
  // select is left showing whatever's already chosen so it reflects
  // another player's pick too, not just whoever set it first.
  const bgSelect = document.getElementById('placementBgSelect');
  if (bgSelect) {
    _populateBackgroundSelect(bgSelect, state.board.backgroundImage);
    bgSelect.addEventListener('change', () => {
      CombatAPI.setBoardBackground(bgSelect.value).catch(err => showCombatAlert(err.message, { title: 'Error' }));
    });
  }

  // Grid size -- setup-only now (moved out of the in-battle map popup, which
  // used to let anyone resize mid-fight -- see battle-map-popup.js's own
  // history). Any placer can still set it, same open-trust model as the
  // background picker above; whoever sets it last wins, same as before.
  // The two fields are linked so the squares stay square on the table TV (16:9, board turned sideways: rows run across
  // the screen, cols down it) -- change one and the other follows, e.g. 20 across -> 11 down, 25 across -> 14 down.
  const colsField = document.getElementById('placementGridCols');
  const rowsField = document.getElementById('placementGridRows');
  const TV_ASPECT = 16 / 9;
  const markDraft = () => {
    const grid = (session?.board || state.board).grid; // the live size, not the one when these listeners were attached
    _gridDraftBase = _gridDraftBase || `${grid.cols}x${grid.rows}`;
  };
  colsField?.addEventListener('input', () => {
    markDraft();
    const cols = parseInt(colsField.value, 10);
    if (cols > 0) rowsField.value = Math.max(1, Math.round(cols * TV_ASPECT));
  });
  rowsField?.addEventListener('input', () => {
    markDraft();
    const rows = parseInt(rowsField.value, 10);
    if (rows > 0) colsField.value = Math.max(1, Math.round(rows / TV_ASPECT));
  });
  document.getElementById('placementSetGridBtn')?.addEventListener('click', async () => {
    const cols = parseInt(colsField.value, 10) || 11;
    const rows = parseInt(rowsField.value, 10) || 20; // matches routes_combat.py's PvP default
    _gridDraftBase = null;
    try { await CombatAPI.setBoardTemplate(cols, rows); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
  });

  const gridEl = document.getElementById('placementGrid');
  if (!gridEl) return;

  gridEl.addEventListener('click', (e) => {
    const cell = e.target.closest('[data-cell]');
    if (!cell || cell.classList.contains('taken')) return;
    const [col, row] = cell.dataset.cell.split(',').map(Number);
    _stagedPosition = { col, row };
    CombatAPI.hoverToken(currentId, col, row).catch(() => {}); // sticky reservation preview for other placers
    _renderPlacementActions(currentId);
    _renderPlacementTokens(session, currentId);
    _refreshCellTakenStates(session, currentId);
  });

  document.getElementById('placementActions')?.addEventListener('click', async (e) => {
    const alt = e.target.closest('[data-alt]');
    if (alt) { _stepStagedAltitude(Number(alt.dataset.alt), currentId); return; }
    const turn = e.target.closest('.placement-rotate-btn');
    if (turn) { _turnStagedPlacement(Number(turn.dataset.turn), currentId); return; }
    if (!e.target.closest('#placementConfirmBtn') || !_stagedPosition) return;
    const { col, row } = _stagedPosition;
    try {
      await CombatAPI.confirmPlacement(currentId, col, row, _stagedFacing, _stagedZ);
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      // Someone else likely just took it -- drop the stale preview and let
      // the next server push (which will include their now-confirmed
      // token) redraw the grid so the real occupancy is visible again.
      _stagedPosition = null;
      _renderPlacementActions(currentId);
      _renderPlacementTokens(session, currentId);
      _refreshCellTakenStates(session, currentId);
      return;
    }
    CombatAPI.hoverToken(currentId).catch(() => {}); // clear our own hover reservation for others
    _stagedPosition = null;
    _stagedFacing = 0;
    _stagedZ = 0;
    _placementQueue.shift();
    if (!_placementQueue.length) _joinStage = null;
    _rerenderFull();
  });

  gridEl.addEventListener('mousemove', (e) => {
    if (_stagedPosition) return; // reservation now sticks to the staged cell, not the raw cursor
    const cell = e.target.closest('[data-cell]');
    if (!cell) return;
    if (_hoverThrottle) return;
    _hoverThrottle = setTimeout(() => { _hoverThrottle = null; }, 150);
    const [col, row] = cell.dataset.cell.split(',').map(Number);
    CombatAPI.hoverToken(currentId, col, row).catch(() => {});
  });

  gridEl.addEventListener('mouseleave', () => {
    if (_stagedPosition) return; // still reserved until confirmed or restaged elsewhere
    CombatAPI.hoverToken(currentId).catch(() => {});
  });

  // Q / E turn the staged token, same keys as the battle map.
  if (_placementKeyHandler) document.removeEventListener('keydown', _placementKeyHandler);
  _placementKeyHandler = (e) => {
    if (_joinStage !== 'placement' || !_stagedPosition || e.target.closest?.('input, select, textarea')) return;
    if (e.key === 'q' || e.key === 'Q') _turnStagedPlacement(-45, _placementQueue[0]);
    else if (e.key === 'e' || e.key === 'E') _turnStagedPlacement(45, _placementQueue[0]);
  };
  document.addEventListener('keydown', _placementKeyHandler);

  if (_placementHoverHandler) window.removeEventListener('app:combat-hover', _placementHoverHandler);
  _placementHoverHandler = (e) => {
    const { participantId, col, row } = e.detail;
    _hoverGhosts[participantId] = (col === null || col === undefined) ? null : { col, row };
    if (_joinStage === 'placement') {
      _renderPlacementTokens(session, _placementQueue[0]);
      _refreshCellTakenStates(session, _placementQueue[0]);
    }
  };
  window.addEventListener('app:combat-hover', _placementHoverHandler);
}

function renderBody(state) {
  if (!state || !state.active) {
    return `
      <div class="combat-wip-empty">
        <h2>Battle Mode</h2>
        <!-- Players only create PvP battles: a PvE battle is set up and started by the DM (dm-console.html), and
             the players join it from here once it's running. -->
        <p style="color:#a0a0c0;margin:0 0 1.2rem;max-width:340px;">No battle is running. Start a PvP battle, or wait for the DM to start a PvE battle -- you can join it here.</p>
        <input type="hidden" name="battleType" value="pvp">
        <button class="combat-wip-btn-primary" id="createSessionBtn">Create PvP Battle</button>
      </div>`;
  }

  // An adventure: only the map, filling the page (attachBodyListeners puts it in -- adventure-map.js).
  if (_isAdventure(state)) return '<div class="wip-adventure" id="wipAdventure"></div>';

  // The DM console puts its "what the players can see" checkboxes in #dmFocusSide, left of the card (see
  // setOnDmFocusChange) -- outside #wipBattlePhase, so the card's in-place updates never touch it.
  if (_dmName) {
    return `<div class="wip-dm-row"><div id="dmFocusSide"></div><div id="wipBattlePhase">${_renderMainFocusHtml(state)}</div></div>`;
  }
  return `
    <div id="wipBattlePhase">${_renderMainFocusHtml(state)}</div>`;
}

/** Header title ("PvP Combat"/"PvE Combat", based on the active session's
 * battleType), the left-side button (Back before there's a session to show
 * a map of, Map once one's active), and the End Battle button (renamed
 * from End Session, moved here from the round bar) -- all three live
 * outside #combatWipBody, so unlike everything the SSE fast path patches,
 * they need their own explicit refresh call wherever `session` changes. */
function _syncHeaderBar(state) {
  // A player's adventure: the page over the whole screen (WIP_CSS's .wip-adv-page) -- and back to normal when it ends.
  document.querySelector('.combat-wip-page')?.classList.toggle('wip-adv-page', _isAdventure(state) && !_dmName);
  const titleEl = document.getElementById('wipHeaderTitle');
  if (titleEl) {
    const vsIcon = '<img src="assets/VS.png" alt="">';
    titleEl.innerHTML = !state?.active
      ? `${vsIcon}Battle`
      : _isAdventure(state) ? `Adventure${state.adventure?.canMove === false && !_dmName ? ' <small class="wip-adv-paused">· moving paused by the DM</small>' : ''}`
        : `${vsIcon}${state.battleType === 'pvp' ? 'PvP' : 'PvE'} Battle`;
  }
  const leftBtnEl = document.getElementById('wipHeaderLeftBtn');
  if (leftBtnEl) {
    // The DM console has the map as its own tab instead (battle-live.js) -- no Map button here.
    // A player's adventure: back to the trainer card, still on the map (the battle button comes straight back here).
    leftBtnEl.innerHTML = state?.active
      ? (_dmName ? '' : _isAdventure(state) ? '<button class="combat-wip-btn-secondary" id="wipHeaderBackBtn">←</button>'
        : '<div class="wip-header-btn-group"><button class="combat-wip-btn-secondary wip-map-btn" id="battleMapBtn">▦ Map</button></div>')
      : _dmName ? '' : '<button class="combat-wip-btn-secondary" id="wipHeaderBackBtn">← Back</button>';
    document.getElementById('battleMapBtn')?.addEventListener('click', () => {
      showBattleMap(session, _currentTrainerName());
    });
    document.getElementById('wipHeaderBackBtn')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
    });
  }
  // The battle log opens from a button floating in the bottom-left corner, out of the header.
  const logFab = document.getElementById('wipLogFab');
  if (logFab) {
    const want = !!state?.active && !_isAdventure(state); // an adventure keeps no battle log
    if (want && !logFab.firstElementChild) {
      logFab.innerHTML = '<button class="combat-wip-btn-secondary wip-log-btn" id="battleLogBtn">📜 Log</button>';
      document.getElementById('battleLogBtn').addEventListener('click', () => showBattleLog(session));
    } else if (!want) {
      logFab.innerHTML = '';
    }
  }
  const endBtnEl = document.getElementById('wipHeaderEndBtn');
  if (endBtnEl) {
    // A spectator hasn't joined anything to end -- leaving just stops
    // watching, no session mutation at all (unlike End Battle, which
    // removes this trainer's own participants via leaveSession).
    endBtnEl.innerHTML = !state?.active ? '' : _spectating
      ? '<button class="combat-wip-btn-secondary" id="stopSpectatingBtn">👁 Stop Spectating</button>'
      : `<button class="combat-wip-btn-danger" id="endSessionBtn">${_isAdventure(state) && !_dmName ? 'Leave' : 'End Battle'}</button>`;
    document.getElementById('endSessionBtn')?.addEventListener('click', async () => {
      if (_dmName) {
        // The DM ends the battle for everyone (players leaving only takes their own creatures out).
        if (!await showCombatConfirm('End this battle for everyone?', { title: 'End Battle', yesLabel: 'End Battle', noLabel: 'Cancel' })) return;
        try { await CombatAPI.endSession(); } catch (err) { showCombatAlert(err.message, { title: 'End Battle' }); }
        sessionStorage.removeItem(WIP_COMBAT_STATE_KEY);
        return;
      }
      // (the battle on screen: if the DM has ended it meanwhile, the adventure it went back to is left alone)
      const pressedIn = session?.logFile;
      const res = await CombatAPI.leaveSession(_currentTrainerName(), pressedIn);
      if (res?.data?.active && res.data.logFile !== pressedIn) { // already over: show what's on now (the adventure)
        if (combatUpdateHandler) combatUpdateHandler({ detail: res.data });
        return;
      }
      sessionStorage.removeItem(WIP_COMBAT_STATE_KEY);
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
    });
    document.getElementById('stopSpectatingBtn')?.addEventListener('click', () => {
      _spectating = false;
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
    });
  }
}

// ---------------------------------------------------------------------------
// Turn-order strip -- a compact row above the info box (wrapping onto extra
// rows when there are many), in turn order, of every
// participant's portrait (including DM-controlled enemies in PvE), the
// current turn/reaction holder framed in gold, a reaction-availability dot
// (outside the portrait's left edge) per portrait, and a lighter blue frame
// on whichever one is currently
// FOCUSED (see below). Clicking a portrait sets focus to it; portraits are
// patched in place (never rebuilt wholesale) the same way display.js's own
// strip is, so an mp4 sprite's playback isn't restarted by an unrelated push.
// ---------------------------------------------------------------------------

function _syncTurnOrderSidebar(state) {
  const el = document.getElementById('wipTurnOrder');
  if (!el) return;

  if (!state || !state.active || _isAdventure(state)) { // an adventure has no turns -- the map says who's there
    el.innerHTML = '';
    return;
  }

  // Yellow: whose turn it is. Red: who holds the floor out of turn -- a reaction or an extra action (the user's call,
  // 2026-12-02: the yellow stays put, so the turn order shows where the turn comes back to).
  const turnId = state.turnOrder[state.turnIndex];
  const reactingId = state.reactingParticipantId && state.reactingParticipantId !== turnId ? state.reactingParticipantId : null;
  const focusId = _resolveFocusId(state);
  // Benched (switched-out) and spectating creatures aren't in the battle -- they don't belong in the turn order at all.
  const orderedIds = [
    ...state.turnOrder,
    ...Object.keys(state.participants).filter(id => !state.turnOrder.includes(id) && state.participants[id].status === 'participating'),
  ];

  const liveIds = new Set(orderedIds);
  [...el.children].forEach(node => { if (!liveIds.has(node.dataset.id) && node.dataset.id !== DM_EVENTS_TILE) node.remove(); });

  orderedIds.forEach((id, index) => {
    const p = state.participants[id];
    if (!p) return;

    let node = el.querySelector(`[data-id="${id}"]`);
    if (!node) {
      const wrapper = document.createElement('div');
      wrapper.innerHTML = `
        <div class="wip-turn-item" data-id="${id}">
          <div class="wip-turn-portrait">
            <div class="wip-turn-portrait-media" data-portrait-id="${id}"></div>
            <div class="wip-turn-reaction"><div class="wip-turn-reaction-dot" data-kind="reaction" title="Reaction"></div><div class="wip-turn-reaction-dot bonus" data-kind="bonus" title="Bonus action"></div><div class="wip-turn-reaction-dot held" data-kind="held" title="Holding an action"></div></div>
            <div class="wip-turn-status-count" style="display:none"></div>
          </div>
          <div class="wip-turn-name"></div>
        </div>`;
      node = wrapper.firstElementChild;
      node.addEventListener('click', () => _setFocus(id));
    }

    const showName = visibleToViewer(p, 'name');
    const name = showName ? p.name : '???';
    node.className = ['wip-turn-item',
      id === turnId ? 'active' : '',
      id === reactingId ? 'reacting' : '',
      id === focusId ? 'focused' : '',
      p.status === 'spectating' ? 'spectating' : ''].filter(Boolean).join(' ');
    node.querySelector('.wip-turn-name').textContent = name;
    patchPortraitMedia(node.querySelector('[data-portrait-id]'), p.image, name, { small: true });

    const reactionEl = node.querySelector('.wip-turn-reaction');
    reactionEl.style.display = p.status === 'participating' ? 'flex' : 'none';
    reactionEl.querySelector('[data-kind="reaction"]').classList.toggle('used', !!p.reactionUsed);
    reactionEl.querySelector('[data-kind="bonus"]').classList.toggle('used', !!p.bonusActionUsed);
    reactionEl.querySelector('[data-kind="held"]')?.classList.toggle('on', !!p.heldAction);

    const statuses = p.statuses || [];
    const countEl = node.querySelector('.wip-turn-status-count');
    if (countEl) {
      countEl.style.display = statuses.length ? '' : 'none';
      countEl.textContent = statuses.length;
      countEl.title = statuses.map(st => statusLabel(st)).join(', ');
    }

    if (el.children[index] !== node) el.insertBefore(node, el.children[index] || null);
  });

  _syncDmEventsTile(el);

  // Runs on every push and every focus change -- the DM console redraws its checkbox column for whoever is focused.
  if (_dmName && _dmFocusListener) _dmFocusListener(focusId, state);
}

// The DM's Events tab at the end of the turn order (the user's call, 2026-10-20): its reminders for the battle --
// battle-live.js keeps them and says what the tile shows ({count, due, next}) and what a click opens. Players never
// have it.
const DM_EVENTS_TILE = '__dmEvents';
let _dmEventsTab = null;

/** DM console: `{ state() -> {count, due, next}, open() }` for the Events tile; null takes it away. */
export function setDmEventsTab(tab) {
  _dmEventsTab = tab;
  refreshDmEventsTab();
}

export function refreshDmEventsTab() {
  const el = document.getElementById('wipTurnOrder');
  if (el) _syncDmEventsTile(el);
}

function _syncDmEventsTile(el) {
  let tile = el.querySelector(`[data-id="${DM_EVENTS_TILE}"]`);
  if (!_dmName || !_dmEventsTab || !el.children.length || (tile && el.children.length === 1)) {
    tile?.remove();
    return;
  }
  if (!tile) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `<div class="wip-turn-item wip-turn-events" data-id="${DM_EVENTS_TILE}" title="Your reminders for this battle -- only you see this">
      <div class="wip-turn-portrait">📅<div class="wip-turn-status-count" style="display:none"></div></div><div class="wip-turn-name">Events</div></div>`;
    tile = wrapper.firstElementChild;
    tile.addEventListener('click', () => _dmEventsTab?.open());
  }
  const st = _dmEventsTab.state() || {};
  tile.classList.toggle('due', !!st.due);
  const badge = tile.querySelector('.wip-turn-status-count');
  badge.style.display = st.count ? '' : 'none';
  badge.textContent = st.due ? '!' : st.count || '';
  tile.querySelector('.wip-turn-name').textContent = st.due ? 'Due!' : st.next != null ? `in ${st.next}r` : 'Events';
  tile.title = st.due ? 'A reminder is due -- click to see it' : 'Your reminders for this battle -- only you see this';
  if (el.lastElementChild !== tile) el.appendChild(tile);
}

let _dmFocusListener = null;

/** DM console: `fn(focusedParticipantId, session)` after every update of the battle view or change of focus, to keep
 * its column left of the card (#dmFocusSide) about the participant shown. */
export function setOnDmFocusChange(fn) {
  _dmFocusListener = fn;
}

// The DM console's Map tab (battle-live.js): where the DM's "straight onto the map" (Disengage) opens the map.
let _dmMapOpener = null;

export function setDmMapOpener(fn) {
  _dmMapOpener = fn;
}

/** Drops this device's own copy of a combatant (its card's local state), so the next update builds it again from the
 * participant record -- the DM console's Edit changes the record, and the old local copy would otherwise win (and be
 * pushed back by the stat sync). Redraws at once. */
export function forgetLocalCombatant(id) {
  const local = JSON.parse(sessionStorage.getItem(WIP_COMBAT_STATE_KEY) || 'null');
  if (local?.combatants) {
    local.combatants = local.combatants.filter(c => c.id !== id);
    sessionStorage.setItem(WIP_COMBAT_STATE_KEY, JSON.stringify(local));
  }
  if (session?.active) _syncMainFocus(session);
}

/** The DM console: the card's name becomes a text box -- Enter or clicking away saves it (dm-update-participant, as
 * Edit does), Esc leaves it as it was. Only the DM's own creatures; a player's keep the name from their record. */
function _renameOnCard(nameEl) {
  const id = nameEl.closest('.combat-card')?.dataset.combatantId;
  const p = id && session?.participants?.[id];
  if (!p || p.owner !== _dmName || nameEl.querySelector('input')) return;
  const input = document.createElement('input');
  input.className = 'wip-name-input';
  input.value = p.name;
  input.maxLength = 40;
  nameEl.textContent = '';
  nameEl.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name || name === p.name) { nameEl.textContent = p.name; return; }
    nameEl.textContent = name;
    try {
      await CombatAPI.dmUpdateParticipant(id, { name });
      forgetLocalCombatant(id); // (the card's own local copy still has the old name)
    } catch (err) {
      nameEl.textContent = p.name;
      showCombatAlert(err.message, { title: 'Rename' });
    }
  };
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') finish(true);
    else if (ev.key === 'Escape') finish(false);
  });
  input.addEventListener('click', ev => ev.stopPropagation());
  input.addEventListener('blur', () => finish(true));
}

/** Shows `id`'s card in the battle view, as a click on its portrait would (the DM console's Give a turn). */
export function focusParticipant(id) {
  if (session?.participants?.[id]) _setFocus(id);
}

function _setFocus(id) {
  if (_focusManuallySet && _focusedParticipantId === id) return; // already focused, no-op
  _focusedParticipantId = id;
  _focusManuallySet = true;
  _syncMainFocus(session);
  _syncTurnOrderSidebar(session); // refresh the .focused highlight
}

// ---------------------------------------------------------------------------
// Main focus area -- replaces the old "show every owned combatant's card"
// approach: exactly ONE participant is shown at a time, big and (for the
// viewer's own) always fully expanded, chosen either by clicking a sidebar
// portrait (sticky until clicked elsewhere) or, absent that, defaulting to
// whichever of the viewer's own combatants is earliest in turn order. Own
// combatant -> combat.js's real card, single-entry so there's nothing left
// to collapse, with React taking over the footer slot End Turn normally
// sits in and End Turn itself moved below the moves section instead (both
// via renderCombatCard's additive options). Anyone else's -> just the
// read-only basics (name/type/HP/VP/level), no card, no actions.
// ---------------------------------------------------------------------------

let _focusedParticipantId = null;
let _focusManuallySet = false;
// Which participant combat.js's button handlers (HP/VP, stats, moves, End
// Turn's local half...) are currently attached for. Those handlers look their
// combatant up in the state object they were attached with, so they only work
// for THAT participant -- showing a different one of the viewer's own
// combatants needs a fresh attach, not just a re-render (see _syncMainFocus).
let _attachedFocusId = null;
// The state object combat.js's card handlers were attached with (attachBattleListeners keeps it in its click handler's
// closure). Live updates refresh THIS object's contents (_syncMainFocus) -- handing rerenderBattle a new copy instead
// left the handlers reading the HP/VP from when the card was first attached, so a move used after being hit charged
// its VP from the old numbers and wrote them back over the server's.
let _attachedFocusState = null;

/** The viewer's own next combatant in turn order after `fromId`, wrapping
 * round to the start of the order. Returns `fromId` itself when it's the only
 * one they own, and null if `fromId` isn't in the turn order at all. */
function _nextOwnedAfter(state, fromId) {
  const myName = _currentTrainerName();
  const order = state.turnOrder;
  const start = order.indexOf(fromId);
  if (start === -1) return null;
  for (let step = 1; step <= order.length; step++) {
    const id = order[(start + step) % order.length];
    if (state.participants[id]?.owner === myName) return id;
  }
  return null;
}

/** A player's screen: when the turn moves on to one of their own creatures, its card is shown. A focus picked by hand
 * (or by a reaction -- onReacted) used to stay put, so a trainer's turn after its Pokemon reacted showed the Pokemon's
 * card with no End Turn for the trainer (a multi-screen simulation, 2026-12-16: a downed trainer's death-save turn).
 * The DM console keeps its own focus (it owns most of the creatures). */
let _lastSeenTurnKey = null;
function _followMyTurn(state) {
  if (_dmName || !state?.active || !Array.isArray(state.turnOrder)) return;
  const curId = state.turnOrder[state.turnIndex];
  const key = `${state.round}:${state.turnIndex}:${curId}`;
  if (key === _lastSeenTurnKey) return;
  const first = _lastSeenTurnKey === null;
  _lastSeenTurnKey = key;
  const cur = state.participants?.[curId];
  if (first || !cur || cur.owner !== _currentTrainerName() || cur.status !== 'participating') return;
  _focusedParticipantId = curId;
  _focusManuallySet = true;
}

function _getDefaultFocusId(state) {
  const myName = _currentTrainerName();
  // One of the viewer's own creatures holds the floor (its turn, or it's reacting): that one. A page opened mid-turn (a
  // reload, a phone that dropped the app) otherwise showed the first one in turn order -- the trainer's card while it was
  // their Pokemon's turn, with no moves or End Turn on screen (the multi-device test, 2026-12-21).
  const holder = state.reactingParticipantId || state.turnOrder[state.turnIndex];
  if (holder && state.participants[holder]?.owner === myName && state.participants[holder]?.status === 'participating') return holder;
  const mine = state.turnOrder.find(id => state.participants[id]?.owner === myName);
  // A spectator (or anyone else who owns nothing in this session) has no
  // "own combatant" to default to -- fall back to whoever's first in turn
  // order instead of showing nothing at all, same read-only info panel
  // every other participant already gets for a non-owned focus.
  return mine || state.turnOrder[0] || null;
}

function _resolveFocusId(state) {
  const manual = _focusManuallySet ? state.participants[_focusedParticipantId] : null;
  if (manual && manual.status === 'participating') return _focusedParticipantId;
  if (manual && manual.combatantType === 'pokemon' && manual.owner === _currentTrainerName()) {
    // The Pokemon you were looking at was switched out: follow the one that came in for it.
    const replacement = state.turnOrder.find(id => {
      const p = state.participants[id];
      return p && p.owner === manual.owner && p.combatantType === 'pokemon' && p.status === 'participating';
    });
    if (replacement) {
      _focusedParticipantId = replacement;
      return replacement;
    }
  }
  if (manual) _focusManuallySet = false; // the manual pick left the battle -- back to the default
  const def = _getDefaultFocusId(state);
  _focusedParticipantId = def; // keep in sync for the sidebar's .focused highlight even in auto mode
  return def;
}

/** Everything both rendering and attaching need, computed once so they
 * don't independently re-derive (and potentially disagree on) the same
 * focus/eligibility logic. Returns null when there's nothing to focus on
 * yet (no participants at all). */
function _computeFocusContext(state) {
  const focusId = _resolveFocusId(state);
  const p = focusId ? state.participants[focusId] : null;
  if (!p) return null;

  const myName = _currentTrainerName();
  if (p.owner !== myName) return { p, isMine: false };

  const merged = _syncLocalCombatState(state); // full mirror of ALL my own combatants, for continuity
  // merged.combatants only ever covers session.turnOrder (see
  // _syncLocalCombatState) -- if this participant has dropped out of it
  // for any reason (e.g. status flipped away from 'participating' server-
  // side) while still being genuinely owned by this trainer, fall back to
  // a stand-in built straight from the raw participant instead of
  // degrading all the way to the foreign read-only view below, which has
  // no End Turn/HP-VP/anything -- this is still YOUR OWN combatant, it
  // should stay interactive even in a degraded, moves-list-less form.
  const focused = merged.combatants.find(c => c.id === focusId) || _standInCombatant(p);

  focused.isExpanded = true; // always uncollapsed -- there's only ever one shown at a time now
  const activeId = state.reactingParticipantId || state.turnOrder[state.turnIndex];
  const filteredState = { ...merged, combatants: [focused], activeTurnIndex: focused.id === activeId ? 0 : -1 };
  const canReact = p.status === 'participating' && !p.reactionUsed &&
    !state.reactingParticipantId && p.id !== state.turnOrder[state.turnIndex];
  // Hold Action: offered on its own normal turn (not a reaction or extra action); a held one shows Held Action until it's
  // taken or its next turn starts, usable whenever nobody else holds the floor out of turn.
  const showHold = !state.reactingParticipantId && p.id === state.turnOrder[state.turnIndex];
  const showUseHeld = !!p.heldAction;
  const canUseHeld = showUseHeld && p.status === 'participating' && !state.reactingParticipantId;
  const cardOptions = { compactWip: true, canReact, endTurnAtTop: true, showHold, showUseHeld, canUseHeld,
    dmAnyTime: !!_dmName && p.owner === _dmName && p.status === 'participating' }; // the DM's actions stay open out of turn
  return { p, isMine: true, filteredState, cardOptions };
}

/** The full read-only card view for a PvP opponent's participant -- same field
 * shape combat.js's renderCombatCard/renderExpandedSection read for "mine"
 * (see _syncLocalCombatState), built straight off the server record instead of
 * a persisted local mirror (there's nothing to persist for a combatant this
 * device doesn't own). The server already sends a PvP participant's full stat
 * block (see routes_combat.py's _add_participant: "no reason to hide a PvP
 * opponent's stats from the app itself, since every human at the table
 * already sees them on paper anyway") -- this is that data finally reaching
 * the screen, with the same live-status deltas (effectiveStats/statDeltas)
 * and base-stat sync (stat-sync.js) the viewer's own card already gets, so an
 * opponent's manual AC edit or an active Crunch shows up here exactly like it
 * would on their own screen. A PvE freeform enemy has none of this
 * (hasStatBlock stays false, same degrade as _standInCombatant) -- callers
 * only use this for battleType 'pvp' (see _renderMainFocusHtml/_syncMainFocus),
 * where there's no DM fog-of-war to preserve (see routes_combat.py's `status`
 * module docstring's "PvP-only in practice" and the user's own call that PvP
 * has no DM intervention). */
function _foreignCombatantView(p, { masked = false } = {}) {
  const eff = effectiveStats(p);
  const view = {
    id: p.id, type: p.combatantType, name: p.name, image: p.image, level: p.level,
    types: [p.type1, p.type2].filter(Boolean),
    currentHp: p.currentHP, maxHp: p.maxHP, currentVp: p.currentVP, maxVp: p.maxVP,
    tempHp: tempHpRemaining(p),
    ac: eff.ac, baseAc: p.baseAc, critMod: eff.critMod || 0,
    str: eff.str, dex: eff.dex, con: eff.con, int: eff.int, wis: eff.wis, cha: eff.cha,
    strMod: eff.strMod, dexMod: eff.dexMod, conMod: eff.conMod,
    intMod: eff.intMod, wisMod: eff.wisMod, chaMod: eff.chaMod,
    proficiency: p.proficiency, abilities: effectiveAbilities(p), item: p.item, stabBonusValue: p.stabBonusValue,
    savingThrows: nameList(p.savingThrows), ...skillLists(p.skills, p.expertise), size: p.size,
    moves: p.moves || [], rechargeStates: {}, // this device doesn't track another player's recharge state
    initiativeTotal: p.initiative,
    statusEffects: (p.statuses || []).map(st => _statusToBadge(st, session?.round)),
    appliedStatMods: { ...statDeltas(p), set: statSetOverrides(p) },
    hasStatBlock: p.combatantType != null && p.proficiency != null,
    isExpanded: true, // one card at a time, always open
  };
  return masked ? _maskForeignView(view, p) : view;
}

/** A DM's creature in PvE, as a player sees it: the same card as their own Pokemon's, with what the DM hasn't let the
 * players see (the DM console's checkboxes -- visibleToViewer) shown as ??? in its usual place, and only the moves it has
 * been seen using. Its held item, skills and saving throws have no checkbox, so they stay hidden. */
function _maskForeignView(v, p) {
  const see = (field) => visibleToViewer(p, field);
  const hide = '???';
  if (!see('name')) v.name = hide;
  if (!see('type')) v.types = [];
  if (!see('level')) v.level = '?';
  // HP / VP: the bars (hpBar / vpBar) and the numbers (hp / vp) each have their own box -- unticked, an unknown bar and
  // ??? (renderCombatCard's hpBarHidden / hpHidden). The numbers would give the bar away, so a hidden bar hides them too.
  if (!see('hpBar')) v.hpBarHidden = true;
  if (!see('vpBar')) v.vpBarHidden = true;
  if (!see('hp') || v.hpBarHidden) { v.hpHidden = true; v.tempHp = 0; }
  if (!see('vp') || v.vpBarHidden) v.vpHidden = true;
  if (!see('size')) v.size = '';
  v.appliedStatMods = { ...(v.appliedStatMods || {}) }; // the little +1 / -1 beside a value would give a hidden one away
  if (!see('ac')) { v.ac = '?'; v.baseAc = '?'; delete v.appliedStatMods.ac; }
  if (!see('stats')) {
    ['str', 'dex', 'con', 'int', 'wis', 'cha'].forEach((k) => { v[k] = '?'; v[`${k}Mod`] = '?'; delete v.appliedStatMods[k]; });
    v.critMod = '?';
  }
  if (!see('abilities')) v.abilities = [];
  v.item = '';
  v.skills = [];
  v.expertise = [];
  v.savingThrows = [];
  v.proficiency = null; // no Proficiency / Skills / Saving Throws rows (hasStatBlock was worked out above)
  v.feats = [];
  v.speeds = [];
  const seen = new Set(_movesSeen(session, p.id));
  v.moves = (v.moves || []).filter(name => seen.has(name));
  return v;
}

/** Another participant's creature as the read-only move popup works it out (showMoveDetailsReadOnly): its real stats,
 * so the numbers are right -- but for a DM's creature, nothing the players aren't allowed to know: no item, abilities only
 * if shown, and hideNumbers / hideLevel so the popup puts ??? where a hidden stat, type or level would show through. */
function _moveViewFor(p) {
  // The weather and zones it stands in change its moves (Weather Ball, Solar Beam...) -- same as its owner's card.
  // ...and its streak (Rollout, Fury Cutter: the damage of the hit it's on now) and the move types it has witnessed
  // (Archive Blast), worked out from the log the same way as for the viewer's own creatures.
  const v = {
    ..._foreignCombatantView(p), activeTerrains: terrainsAffecting(session, p.id), activeWeathers: weathersAffecting(session, p.id),
    lastHitMoveStreak: _lastHitMoveStreak(session, p.id), witnessedMoveTypes: _witnessedMoveTypesSince(session, p.id),
  };
  if (!_isDmEnemy(session, p)) return v;
  const see = (field) => visibleToViewer(p, field);
  return {
    ...v, item: '', abilities: see('abilities') ? v.abilities : [], name: see('name') ? v.name : '???',
    hideNumbers: !see('stats') || !see('type'), hideLevel: !see('level'),
  };
}

/** data-focus-id marks which participant this card is currently
 * showing. No attempt to preserve mp4 playback position across a rebuild
 * (unlike the "mine" path below) -- there's no button state to lose either,
 * this is read-only, so a restarted sprite on every push is an acceptable
 * trade for not needing a second copy of that logic. */
function _renderForeignFocusFull(p) {
  // The card styles normally ride along inside the viewer's own battle markup (combat.js's renderBattlePhase), which this
  // replaces -- without them in <head> another player's card rendered as unstyled text.
  _ensureCombatCardStyles();
  const view = _foreignCombatantView(p, { masked: _isDmEnemy(session, p) });
  return `<div class="wip-foreign-focus-full" data-focus-id="${p.id}">${renderCombatCard(view, false, { compactWip: true, readOnly: true })}</div>`;
}

/** A DM's creature in PvE (no owner, or the DM console's 'DM'): its card hides what the DM hasn't shown the players. */
function _isDmEnemy(state, p) {
  return state?.battleType !== 'pvp' && (!p.owner || p.owner === DM_OWNER);
}

/** Every other participant shows the full card, read-only -- the same design as the viewer's own (the user's call,
 * 2026-10-15); a DM's enemy in PvE has its hidden values masked (_maskForeignView) instead of a separate short panel. */
function _showsFullForeignCard() {
  return true;
}

function _ensureCombatCardStyles() {
  if (document.getElementById('combat-card-base-styles')) return;
  const style = document.createElement('style');
  style.id = 'combat-card-base-styles';
  style.textContent = COMBAT_CSS;
  document.head.appendChild(style);
}

/** PvE's minimal foreign panel (name/type/level/HP/VP/statuses only, respecting
 * DM-controlled visibility -- see visibleToViewer) -- kept exactly as it was
 * for PvE fog-of-war; _renderForeignFocusFull above is the PvP-only upgrade to
 * the full card, gated in _renderMainFocusHtml/_syncMainFocus by battleType. */
function _renderForeignFocusInfo(p) {
  // data-focus-id marks which participant this panel is currently showing --
  // _syncMainFocus checks it to tell "still the same focus, just updated
  // stats" (patch in place, portrait untouched) from "focus actually
  // switched" (full rebuild is fine, there's no video to preserve yet).
  return `
    <div class="wip-foreign-focus" data-focus-id="${p.id}">
      <div class="wip-foreign-focus-portrait" id="wipForeignFocusPortrait"></div>
      <div id="wipForeignFocusDetails">${_foreignFocusDetailsHtml(p)}</div>
    </div>`;
}

/** Everything in the PvE info panel except the portrait -- each part only when the DM lets the players see it (the
 * DM console's checkboxes, see visibleToViewer), plus the moves this creature has used so far, which are always shown. */
function _foreignFocusDetailsHtml(p) {
  const see = (field) => visibleToViewer(p, field);
  const row = (html) => `<div class="wip-foreign-focus-row">${html}</div>`;
  const types = [p.type1, p.type2].filter(Boolean).join(' / ');
  const eff = effectiveStats(p);
  const sign = (n) => (n >= 0 ? `+${n}` : `${n}`);
  const parts = [`<div class="wip-foreign-focus-name" id="wipForeignFocusName">${see('name') ? p.name : '???'}</div>`];
  if (see('type') && types) parts.push(row(types));
  if (see('level') && p.level) parts.push(row(`Level ${p.level}`));
  if (see('size') && p.size) parts.push(row(`Size: ${p.size}`));
  if (see('hp')) parts.push(row(`HP: ${p.currentHP}/${p.maxHP}`));
  if (see('vp')) parts.push(row(`VP: ${p.currentVP}/${p.maxVP}`));
  if (see('ac') && (eff.ac ?? p.ac) != null) parts.push(row(`AC: ${eff.ac ?? p.ac}`));
  if (see('stats') && p.str != null) {
    parts.push(`<div class="wip-foreign-stats">${['str', 'dex', 'con', 'int', 'wis', 'cha'].map(k => {
      const score = eff[k] ?? p[k];
      const mod = eff[`${k}Mod`] ?? Math.floor(((score ?? 10) - 10) / 2);
      return `<div><span>${k.toUpperCase()}</span><strong>${score ?? '?'}</strong><small>${sign(mod)}</small></div>`;
    }).join('')}</div>`);
  }
  if (see('abilities')) {
    const abilities = effectiveAbilities(p);
    if (abilities.length) {
      parts.push(`<div class="wip-foreign-section">Abilities</div>${abilities.map(a => `<div class="wip-foreign-ability"><strong>${a.name}</strong>${a.description ? ` -- ${a.description}` : ''}</div>`).join('')}`);
    }
  }
  const seen = _movesSeen(session, p.id);
  if (seen.length) {
    const rows = JSON.parse(sessionStorage.getItem('moves') || '[]');
    parts.push(`<div class="wip-foreign-section">Moves seen</div><div class="wip-foreign-moves">${seen.map(name => {
      const desc = (rows.find(r => r.name === name) || {}).description || '';
      return `<span title="${String(desc).replace(/"/g, '&quot;')}">${name}</span>`;
    }).join('')}</div>`);
  }
  parts.push(`<div class="wip-foreign-focus-statuses" id="wipForeignFocusStatuses">${_statusBadgesHtml(p)}</div>`);
  return parts.join('');
}

/** The moves `pid` has used this battle, in the order first used -- from the shared log's move-used entries. */
function _movesSeen(state, pid) {
  const out = [];
  for (const e of state?.log || []) {
    if (e.type === 'move-used' && e.actorId === pid && e.move && !out.includes(e.move)) out.push(e.move);
  }
  return out;
}

/** One status as a clickable badge -- click opens the detail popup. Shared by
 * _statusBadgesHtml's grouped and ungrouped rows. */
function _statusBadgeHtml(p, st) {
  return `<span class="status-badge status-custom status-custom-expanded" data-combatant-id="${p.id}" data-server-status-id="${st.id}" data-effect="${statusLabel(st)}"><span class="status-custom-name">${statusLabel(st)}</span><span class="status-custom-desc">${describeStatusEnds(st, session?.round)}</span></span>`;
}

/** Clickable badges for a participant's live effects (the read-only counterpart to the
 * ones combat.js draws on the viewer's own card) -- click opens the detail popup.
 * Concentration effects (see isConcentration) are pulled into one "Concentration"
 * group instead of showing as separate badges, mirroring renderCombatCard's own
 * grouping -- each one is still individually clickable inside it. */
function _statusBadgesHtml(p) {
  const statuses = p.statuses || [];
  const conc = statuses.filter(isConcentration);
  const rest = statuses.filter(st => !isConcentration(st));
  const restHtml = rest.map(st => _statusBadgeHtml(p, st)).join('');
  const concHtml = conc.length
    ? `<span class="status-concentration-group"><span class="status-concentration-group-label">🧠 Concentration</span>${conc.map(st => _statusBadgeHtml(p, st)).join('')}</span>`
    : '';
  return restHtml + concHtml;
}

/** Patches the foreign-focus panel in place for the SAME focused
 * participant (see the data-focus-id check in _syncMainFocus) -- text
 * updates freely, but the portrait only rebuilds if the image URL actually
 * changed (patchPortraitMedia), so an mp4 sprite already playing there
 * isn't restarted by every unrelated SSE push (turn advance, another
 * player's roll, etc.), same discipline as the turn-order sidebar. PvE only
 * -- see _renderForeignFocusInfo. */
function _updateForeignFocusInfo(p) {
  const name = visibleToViewer(p, 'name') ? p.name : '???';
  patchPortraitMedia(document.getElementById('wipForeignFocusPortrait'), p.image, name);
  const details = document.getElementById('wipForeignFocusDetails');
  if (details) details.innerHTML = _foreignFocusDetailsHtml(p);
}

/** Builds the #wipBattlePhase HTML string -- used before the DOM exists
 * (renderBody, for the initial page-shell string). See _attachMainFocusListeners
 * for the matching post-insertion attach step, and _syncMainFocus for every
 * subsequent update once the DOM already exists. */
function _renderMainFocusHtml(state) {
  const ctx = _computeFocusContext(state);
  if (!ctx) return '<div class="combat-wip-empty"><p style="color:#a0a0c0;">No participants yet.</p></div>';
  if (!ctx.isMine) return _showsFullForeignCard(state, ctx.p) ? _renderForeignFocusFull(ctx.p) : _renderForeignFocusInfo(ctx.p);
  return renderBattlePhase(ctx.filteredState, ctx.cardOptions);
}

function _attachMainFocusListeners(state) {
  const ctx = _computeFocusContext(state);
  if (!ctx || !ctx.isMine) return;

  attachBattleListeners(ctx.filteredState, { onDamageResolved: _moveFlow(_handleDamageResolved), onSaveTriggered: _moveFlow(_handleSaveTriggered), onReactiveSave: _moveFlow(_handleReactiveSave), onMultiHitAoe: _moveFlow(_handleMultiHitAoe), onEffectsOnly: _moveFlow(_handleEffectsOnly), onBideResolve: _handleBideResolve, ...ctx.cardOptions });
  _attachedFocusId = ctx.p.id;
  _attachedFocusState = ctx.filteredState;

  document.getElementById('battleList')?.addEventListener('click', (e) => {
    const dropBtn = e.target.closest('.concentration-drop-btn');
    if (dropBtn) {
      const { combatantId, serverStatusId, move } = dropBtn.dataset;
      const name = session?.participants?.[combatantId]?.name || 'It';
      showCombatConfirm(`${name} stops concentrating on ${move}. Everything it is holding up ends too.`, { title: 'Drop concentration', yesLabel: 'Drop', noLabel: 'Keep' })
        .then((yes) => yes && CombatAPI.removeStatus(combatantId, serverStatusId, 'dropped'))
        .catch((err) => showCombatAlert(err.message, { title: 'Error' }));
      return;
    }
    const reactBtn = e.target.closest('.wip-react-btn');
    if (reactBtn) {
      if (!reactBtn.disabled) CombatAPI.reactionStart(reactBtn.dataset.combatantId).catch(err => showCombatAlert(err.message, { title: 'Error' }));
      return;
    }
    const heldBtn = e.target.closest('.wip-held-btn');
    if (heldBtn) {
      if (!heldBtn.disabled) CombatAPI.useHeldAction(heldBtn.dataset.combatantId).catch(err => showCombatAlert(err.message, { title: "Couldn't take the held action" }));
      return;
    }
    const holdBtn = e.target.closest('.wip-hold-btn');
    if (holdBtn) {
      if (holdBtn.disabled || _endingTurn) return;
      const name = session?.participants?.[holdBtn.dataset.combatantId]?.name || 'It';
      showCombatConfirm(`${name} holds their action and ends their turn. When the trigger happens -- before ${name}'s next turn -- tap ✋ Held Action to take it.`,
        { title: 'Hold Action', yesLabel: 'Hold', noLabel: 'Cancel' })
        .then((yes) => {
          if (!yes) return;
          // Holding ends the turn like End Turn does -- combat.js's own End Turn handling included -- so it presses
          // End Turn, marked to hold the action on the way out.
          const endTurnBtn = document.querySelector(`#battleList .end-turn-btn[data-combatant-id="${holdBtn.dataset.combatantId}"]`);
          if (!endTurnBtn) return;
          _holdOnEndTurn = holdBtn.dataset.combatantId;
          endTurnBtn.click();
        });
      return;
    }
    // The one extra thing this shared context needs on top of combat.js's
    // own End Turn handling: actually move the SERVER's turn pointer so
    // every other client agrees who's up, not just a local-only index.
    // This listens alongside (not instead of) attachBattleListeners' own
    // handling of the same click -- both fire, no conflict. Reacting vs.
    // a normal turn both resolve to this same button (see
    // _computeFocusContext's activeTurnIndex), so it has to mean "give up
    // the floor" either way: reactionEnd while reacting, advanceTurn otherwise.
    const endBtn = e.target.closest('.end-turn-btn');
    if (!endBtn) return;
    const holding = _holdOnEndTurn === endBtn.dataset.combatantId;
    _holdOnEndTurn = null;
    if (session.reactingParticipantId) {
      // A reaction or an extra action (Rapid Orders) is over: the floor goes back to whoever's turn it is -- show them
      // if they're this player's own (the trainer who gave Rapid Orders).
      CombatAPI.reactionEnd()
        .then(() => {
          const backId = session.turnOrder[session.turnIndex];
          if (session.participants[backId]?.owner === _currentTrainerName()) _setFocus(backId);
        })
        .catch(err => showCombatAlert(err.message, { title: "Couldn't end the reaction" }));
      return;
    }
    _endTurn(endBtn, ctx, holding ? () => CombatAPI.holdAction(endBtn.dataset.combatantId) : () => CombatAPI.advanceTurn());
  });
}

// Hold Action's End Turn press (see the Hold handler above): the id whose turn ends holding its action.
let _holdOnEndTurn = null;

/** End Turn, or Hold Action (`advance` is what moves the server's turn on: advance-turn, or hold-action -- which ends
 * the turn the same way). The end-of-turn prompts run first either way. */
function _endTurn(endBtn, ctx, advance) {
  // One End Turn at a time: the button shows it's working (a slow connection is visible instead of "nothing
  // happened"), and a second tap while the first is still on its way can't advance the turn twice.
  if (_endingTurn) return;
  _endingTurn = true;
  abandonMove(); // a move left unfinished this turn is never paid for later
  const label = endBtn.textContent;
  endBtn.disabled = true;
  endBtn.textContent = 'Ending turn…';

  // Ending a real turn also moves the info box on to this viewer's own next
  // combatant (trainer or Pokémon, wrapping round the turn order), so the
  // next thing they see is whoever they'll be playing next. Only once the
  // server accepted the advance, so a rejected End Turn doesn't move focus.
  // Skipped for a combatant with Ingrain: combat.js finishes that End Turn
  // later, behind its heal popup, by redrawing THIS combatant's card --
  // which would land on top of the new focus.
  const endingId = endBtn.dataset.combatantId;
  const nextId = _nextOwnedAfter(session, endingId);
  const endingHasIngrain = ctx.filteredState.combatants[0]?.statusEffects
    ?.some(se => se.name === 'Ingrain' && se.duration > 0);
  // Effects that end on a repeat save, or a `heal` status due to re-trigger
  // (Aqua Ring/Ingrain), at the end of this turn get prompted first.
  _promptTurnSaves(endingId, 'end_of_turn')
    .then(() => _promptTurnHeals(endingId, 'end_of_turn'))
    .then(() => _promptSleepCheck(endingId))
    .then(() => _promptAbilityTurn(endingId, 'end_of_turn')) // Shed Skin
    .then(() => _promptAuraTurnSaves(endingId, 'end_of_turn')) // Freezing Aura
    .then(advance)
    .then(() => { if (nextId && nextId !== endingId && !endingHasIngrain) _setFocus(nextId); })
    .catch((err) => {
      showCombatAlert(err.message, { title: "Couldn't end the turn" });
      // The card is normally redrawn by the next push; after a failure there may be none, so restore the button here.
      if (endBtn.isConnected) { endBtn.disabled = false; endBtn.textContent = label; }
    })
    .finally(() => { _endingTurn = false; });
}

// True while an End Turn is on its way to the server (see the handler above).
let _endingTurn = false;

// ---------------------------------------------------------------------------
// Re-sync. The page only learns about changes from live pushes, and a phone drops that connection whenever its screen
// sleeps or the app is in the background -- anything pushed meanwhile is lost, leaving a stale screen (a move that
// "didn't happen", a turn that never moves on). So the session is fetched fresh when the connection comes back or the
// app returns to the foreground ('app:live-resync', live-updates.js), and every RESYNC_MS while this page is visible,
// for a connection that died without saying so. A fetched session only goes through the normal push handler when it
// differs from the one on screen, so an unchanged battle is never redrawn.
// ---------------------------------------------------------------------------
const RESYNC_MS = 15000;
let _resyncStarted = false;
let _resyncInFlight = false;

function _onBattlePage() {
  // The DM console (its own page, no #combat-wip hash) always has the battle on screen while one runs.
  return (location.hash === '#combat-wip' || !!_dmName) && document.visibilityState === 'visible';
}

async function _resyncSession() {
  if (_resyncInFlight || !combatUpdateHandler || !_onBattlePage()) return;
  _resyncInFlight = true;
  try {
    const res = await CombatAPI.getState();
    if (res?.status === 'success' && res.data && JSON.stringify(res.data) !== JSON.stringify(session)) {
      combatUpdateHandler({ detail: res.data });
    }
  } catch {
    // Still offline -- the next resync tries again.
  } finally {
    _resyncInFlight = false;
  }
}

function _startSessionResync() {
  if (_resyncStarted) return;
  _resyncStarted = true;
  window.addEventListener('app:live-resync', _resyncSession);
  setInterval(_resyncSession, RESYNC_MS);
}

/** Updates #wipBattlePhase once the DOM already exists -- used by both the
 * SSE push handler and a sidebar click (focus never changes from a server
 * push, only a click, so either caller can safely assume "same context
 * shape as last render" and take the cheap already-attached path when it
 * applies). Patches combat.js's card in place (preserving any open popup --
 * move details, inventory...) when already showing the engine for this same
 * participant; otherwise (first entry, or focus just switched to/from a
 * foreign participant) replaces the whole region and reattaches. */
function _syncMainFocus(state) {
  const el = document.getElementById('wipBattlePhase');
  if (!el) return;
  const ctx = _computeFocusContext(state);
  if (!ctx) { el.innerHTML = '<div class="combat-wip-empty"><p style="color:#a0a0c0;">No participants yet.</p></div>'; return; }
  if (!ctx.isMine) {
    if (_showsFullForeignCard(state, ctx.p)) {
      el.innerHTML = _renderForeignFocusFull(ctx.p); // always a full rebuild -- see its own comment
      return;
    }
    const existingFocus = el.querySelector('.wip-foreign-focus');
    if (existingFocus && existingFocus.dataset.focusId === ctx.p.id) {
      _updateForeignFocusInfo(ctx.p);
    } else {
      el.innerHTML = _renderForeignFocusInfo(ctx.p);
    }
    return;
  }
  // Patch in place only while still showing the SAME combatant combat.js's
  // handlers were attached for. Switching to a different one of the viewer's
  // own (a sidebar click, or End Turn moving on to their next combatant) falls
  // through to the full rebuild + re-attach below instead -- otherwise the new
  // card would render but its buttons would look themselves up in the old
  // combatant's state and quietly do nothing.
  if (document.getElementById('battleList') && _attachedFocusId === ctx.p.id) {
    setBattleCardOptions(ctx.cardOptions);
    // rerenderBattle always rebuilds the card fresh (a plain innerHTML
    // replace shared with the legacy multi-card page, which this doesn't
    // touch) -- for this single focused card, that means every HP/VP/stat
    // tweak restarts an mp4 sprite's playback from frame 0, unlike the
    // turn-order sidebar's own portraits (patched via patchPortraitMedia,
    // which skips the rebuild entirely when the src hasn't changed).
    // Preserve the play position across the rebuild here instead.
    const oldVideo = document.querySelector('#battleList video.combat-card-img');
    const oldSrc = oldVideo?.getAttribute('src') || null;
    const oldTime = oldVideo?.currentTime || 0;
    if (_attachedFocusState) {
      Object.keys(_attachedFocusState).forEach((k) => { if (!(k in ctx.filteredState)) delete _attachedFocusState[k]; });
      Object.assign(_attachedFocusState, ctx.filteredState);
    }
    rerenderBattle(_attachedFocusState || ctx.filteredState);
    if (oldSrc) {
      try {
        const newVideo = document.querySelector('#battleList video.combat-card-img');
        if (newVideo && newVideo.getAttribute('src') === oldSrc) newVideo.currentTime = oldTime;
      } catch {
        // Best-effort cosmetic fix -- some WebViews throw setting
        // currentTime before a video's metadata has loaded. Never let that
        // take down the rest of this sync pass (turn-order sidebar, header,
        // map) over a seek that was only ever saving a visual restart.
      }
    }
  } else {
    el.innerHTML = renderBattlePhase(ctx.filteredState, ctx.cardOptions);
    _attachMainFocusListeners(state);
  }
}

export function attachCombatWipListeners() {
  _bindStatusBadgeClicks();
  // Re-render in place on every live combat push (see live-updates.js) --
  // while mid-setup/initiative this only updates the background `session`
  // var (nothing about *your own* roll needs another player's action
  // mid-way); while placing, other players' just-confirmed tokens DO patch
  // in live so "see everyone's placement live" isn't only true for hover
  // previews. The normal view picks up the latest session the moment the
  // join flow completes and re-renders.
  // The move data (flags, effects) only arrives after the page is first drawn: the card shown meanwhile didn't know a
  // charged move's free release or Outrage's rampage round -- drawn again in place once it's there.
  if (moveDataHandler) window.removeEventListener('app:move-data-loaded', moveDataHandler);
  moveDataHandler = () => { if (session?.active && document.getElementById('wipBattlePhase')) _syncMainFocus(session); };
  window.addEventListener('app:move-data-loaded', moveDataHandler);
  if (combatUpdateHandler) window.removeEventListener('app:combat-updated', combatUpdateHandler);
  combatUpdateHandler = (e) => {
    // The answer to this device's own request and the live push of the same change both arrive: only a newer copy
    // than the one on screen is applied (a late push can't roll the screen back).
    const incoming = e.detail;
    if (incoming?.version && session?.version && incoming.version <= session.version) return;
    session = incoming;
    setAbilitySession(session);
    _preloadClips(session);
    // Waiting for an adventure / for the DM to open it: drawn again, which moves on once it's there.
    if (document.getElementById('advWaitScreen')) { _rerenderFull(); return; }
    // The DM closed joining while this trainer was still joining: wait (picked up again when it opens).
    if (_joinStage && _isAdventure() && session.adventure?.canJoin === false && !_dmName) { _rerenderFull(); return; }
    // A battle took over from the adventure (paused meanwhile), or the adventure is back after it: the page drawn again
    // for what's on now -- join or watch the battle; the adventure's map (mid-join too: that join was for the other one)
    if (!_dmName && session.active && _drawnAdventure !== null && _drawnAdventure !== _isAdventure()) {
      _joinStage = null;
      _joinState = null;
      _placementQueue = [];
      _spectating = false;
      _exitBattleSync();
      _rerenderFull();
      return;
    }
    _showNewAbilityReminders(session);
    _answerPromptsForMe(session); // another player's attack asking this player to roll (their Sturdy, Rough Skin...)
    _answerConcentrationChecks(session); // one of this player's creatures took damage while concentrating
    _answerPendingItems(session); // one of this player's creatures eats a berry that needs a roll
    _showStatusNotices(session); // one of the DM's own status conditions went off on one of this player's creatures
    if (_joinStage === 'placement') {
      if (_placementQueue.length) {
        _renderPlacementTokens(session, _placementQueue[0]);
        _refreshCellTakenStates(session, _placementQueue[0]);
        _syncPlacementBackground(session);
      }
      return;
    }
    if (_joinStage) return;

    // Not already mid-join-flow, but the fresh session says this trainer
    // needs to join. Only actually switch views for it when THIS device is
    // the one that just clicked Create Battle (_justCreatedSession, set by
    // that button's own handler, below) -- otherwise every trainer who
    // happens to have this page open gets yanked into a forced "Join or
    // Spectate" decision the instant ANY other trainer starts a battle,
    // which is exactly the auto-join bug the user reported: nobody should be
    // pulled into anything by someone else's action. `session` above is
    // still kept current regardless, so navigating into this page fresh
    // (renderCombatWip) picks up the right state on its own, same as always
    // -- this only guards the *live, unprompted* switch. Spectators are
    // exempt from the whole check -- _needsToJoin is permanently true for
    // them (a spectator owns nothing by definition), so without this check
    // every single push would bounce a spectator back through _rerenderFull
    // and undo the whole point of _syncMainFocus's patch-in-place path below.
    if (session.active && !_spectating && _needsToJoin(session)) {
      const isMyOwnCreation = _justCreatedSession;
      _justCreatedSession = false; // consumed either way -- only ever applies to the first push after Create Battle
      if (isMyOwnCreation) {
        _exitBattleSync();
        _rerenderFull();
      }
      return;
    }

    if (!session.active) { _exitBattleSync(); _spectating = false; }

    // An adventure: the map is already on the page and follows the push itself -- only the header to refresh.
    if (_isAdventure() && document.getElementById('wipAdventure')?.firstElementChild) {
      _syncHeaderBar(session);
      if (_dmName) updateBattleMap(session); else updateAdventureMap(session);
      return;
    }

    if (session.active && document.getElementById('wipBattlePhase')) {
      // Fast path: patch things in place rather than replacing the whole
      // body -- _syncMainFocus already knows how to do this correctly for
      // BOTH cases (the viewer's own combatant, preserving any open popup
      // like move details/inventory, or someone else's read-only info).
      _followMyTurn(session);
      _syncMainFocus(session);

      _syncTurnOrderSidebar(session);
      _syncHeaderBar(session);
      updateBattleMap(session);
      updateBattleLog(session);
      _maybePromptStartOfTurnSaves(session);
      _maybePromptHazards(session);
      _maybeShowReactionPrompt(session);
      _maybePromptForcedSwitch(session);
      return;
    }

    const body = document.getElementById('combatWipBody');
    if (body) body.innerHTML = renderBody(session);
    attachBodyListeners();
    _syncTurnOrderSidebar(session);
    _syncHeaderBar(session);
    updateBattleMap(session); // no-ops if the popup isn't currently open
    updateBattleLog(session); // no-ops if the popup isn't currently open
    _maybePromptStartOfTurnSaves(session);
    _maybePromptHazards(session);
    _maybeShowReactionPrompt(session);
    _maybePromptForcedSwitch(session);
  };
  window.addEventListener('app:combat-updated', combatUpdateHandler);
  _startSessionResync();

  if (document.getElementById('advWaitScreen')) {
    document.getElementById('advWaitBackBtn').addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
    });
    return;
  }

  if (document.getElementById('joinChoiceJoinBtn')) {
    document.getElementById('joinChoiceJoinBtn').addEventListener('click', () => {
      _joinStage = 'setup';
      _rerenderFull();
    });
    document.getElementById('joinChoiceSpectateBtn').addEventListener('click', () => {
      _spectating = true;
      _rerenderFull();
    });
    // Leaves without deciding either way -- this trainer still owns nothing in
    // the session and isn't spectating, so it's simply not shown again until
    // they navigate back into this page themselves.
    document.getElementById('joinChoiceBackBtn').addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } }));
    });
    return;
  }

  if (_joinStage === 'setup') {
    attachSetupListeners({
      backRoute: 'trainer-card', // the old combat page isn't a way back any more -- the trainer card opens this one
      onStart: ({ trainerCombatant, activePokemon, chosen }) => {
        if (_isAdventure()) {
          // No initiative on an adventure: straight in -- with every Pokemon picked -- then placed on the map.
          _joinWith([trainerCombatant, ...(chosen || [])].filter(Boolean).map(c => ({ ..._withItemInitiative(c), initiativeTotal: null })));
          return;
        }
        _joinState = { combatants: [trainerCombatant, _withItemInitiative(activePokemon)] };
        _joinStage = 'initiative';
        _rerenderFull();
      },
    });
    return;
  }

  if (_joinStage === 'initiative' && _joinState?.rollOnly) {
    attachInitiativeListeners(_joinState, {
      onBack: () => window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'trainer-card' } })),
      onComplete: combatants => _sendInitiatives(combatants),
    });
    return;
  }

  if (_joinStage === 'initiative') {
    attachInitiativeListeners(_joinState, {
      onBack: () => {
        _joinStage = 'setup';
        _joinState = null;
        _rerenderFull();
      },
      onComplete: combatants => _joinWith(combatants),
    });
    return;
  }

  if (_joinStage === 'placement') {
    attachPlacementListeners(session, _placementQueue[0]);
    return;
  }

  attachBodyListeners();
}

/** The rolls of this player's creatures carried in from the adventure (renderInitiativePhase's Begin Battle), then on
 * to the battle. One that fails is asked again (still `needsInitiative`). */
async function _sendInitiatives(combatants) {
  const failed = [];
  for (const c of combatants) {
    try { await CombatAPI.setInitiative(c.id, c.initiativeTotal); } catch (err) { failed.push(`${c.name} (${err.message})`); }
  }
  if (failed.length) showCombatAlert(`Couldn't send the initiative of ${failed.join(', ')} -- try again.`, { title: 'Initiative' });
  const result = await CombatAPI.getState();
  if (result.status === 'success') session = result.data;
  _joinStage = null;
  _joinState = null;
  _rerenderFull();
}

/** Puts this trainer's chosen combatants into the session (the end of the join flow: after initiative in a battle, right
 * after Setup on an adventure), then on to placing them. */
async function _joinWith(combatants) {
  combatants.slice(1).forEach((c) => { if (c?.id) _myPokemonKeys.set(c.name, c.id); });
  // Each one is tried twice (a phone's connection can drop one request); a trainer already in the battle from a
  // join that broke halfway isn't sent again (the server ignores a repeat anyway). What still fails is said
  // plainly -- and written to the battle log, so the reason can be looked up afterwards.
  const me = _currentTrainerName();
  const haveTrainer = Object.values(session?.participants || {}).some(p => p.owner === me && p.combatantType === 'trainer');
  const failed = [];
  for (const c of combatants) {
    if (c.type === 'trainer' && haveTrainer) continue;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await CombatAPI.addParticipant(_combatantToParticipant(c));
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) await new Promise(r => setTimeout(r, 1200));
      }
    }
    if (lastErr) failed.push({ name: c?.name || '?', reason: lastErr?.message || String(lastErr) });
  }
  if (failed.length) {
    const what = failed.map(f => `${f.name} (${f.reason})`).join(', ');
    showCombatAlert(`Couldn't add ${what} to the battle. Tap Join again -- it only adds what's missing.`, { title: 'Joining the battle' });
    CombatAPI.logEvent({ type: 'join-error', actorName: me, text: `${me} couldn't join with ${what}` }).catch(() => {});
  }
  // Pick up whatever the server now has (including this device's own
  // just-added participants) before deciding what's next.
  const result = await CombatAPI.getState();
  session = result.status === 'success' ? result.data : session;
  _joinState = null;

  const myName = _currentTrainerName();
  _placementQueue = Object.values(session.participants)
    .filter(p => p.owner === myName && !p.placed)
    .map(p => p.id);

  _joinStage = _placementQueue.length ? 'placement' : null;
  _rerenderFull();
}

function attachBodyListeners() {
  // An adventure: the players' own adventure map (adventure-map.js -- not the battle map: free walking, nothing else);
  // the DM console keeps the battle map, inside the page (battle-map-popup.js's inline mode).
  const adv = document.getElementById('wipAdventure');
  if (adv && !adv.firstElementChild && _isAdventure()) {
    if (_dmName) showBattleMap(session, _currentTrainerName(), { container: adv });
    else {
      setAdventureSwitch({ options: _adventureSwitchOptions, run: _adventureSwitch });
      showAdventureMap(adv, session, _currentTrainerName());
    }
  }
  document.getElementById('createSessionBtn')?.addEventListener('click', async () => {
    const battleType = 'pvp'; // PvE battles come from the DM console
    // See _justCreatedSession's own comment -- flags this device (and only this
    // one) to actually act on the live push this creates, rather than sitting
    // here doing nothing until the player happens to navigate back in.
    _justCreatedSession = true;
    try {
      const res = await CombatAPI.createSession(battleType);
      // Use the reply itself rather than only waiting for the live push -- if this phone's live connection is down,
      // that push never comes and the button looks dead. Whichever arrives first switches the view (it consumes
      // _justCreatedSession); the other is then a no-op.
      if (_justCreatedSession && res?.data && combatUpdateHandler) combatUpdateHandler({ detail: res.data });
    } catch (err) {
      _justCreatedSession = false;
      showCombatAlert(err.message, { title: "Couldn't create the battle" });
      // Most likely a battle is already running (only one at a time) and this screen was stale -- show it.
      try {
        const res = await CombatAPI.getState();
        if (res?.status === 'success' && res.data?.active) { session = res.data; _rerenderFull(); }
      } catch { /* offline -- the alert above already says so */ }
    }
  });

  // Always synced, even for the empty state -- it's what puts the Back
  // button (rather than Map) in the header's left slot before there's a
  // session to show a map of.
  _syncHeaderBar(session);

  if (!session || !session.active) return; // empty-state view has nothing else to wire

  // combat.js's own battle engine (move list, HP/VP/AC/stat adjusters,
  // status effects, type calculator, inventory, trainer buffs, switching
  // Pokémon -- everything) for whichever single participant currently has
  // focus, if it's one of the viewer's own -- see _attachMainFocusListeners.
  _attachMainFocusListeners(session);

  _syncTurnOrderSidebar(session);
}

/** Wired into combat.js's move-popup flow as onBideResolve (see
 * attachBattleListeners above and combat.js's own _handleBideClick) -- the
 * "unleash" half of Bide's two-phase toggle, once routes_combat.py's
 * bide-use has already computed `dealt` (2x damage taken while charging).
 * Deliberately NOT routed through _resolveOneHit below: that helper always
 * adds computedData.damageBonus (STAB/Ace Trainer/move-mod/...) on top of
 * the roll, correct for a normal attack but wrong here -- Bide's own
 * damage IS the computed number, nothing else stacks on top of it. The
 * attack roll still happens normally (the move text: "a normal ranged
 * attack"), just the damage step skips straight to applying `dealt` once a
 * hit is confirmed, no dice, no additional bonus. */
async function _handleBideResolve({ combatantId, dealt }) {
  const picked = await pickTarget(combatantId, {
    moveName: 'Bide', damageDice: '', damageNotes: [], damageModifier: 0, presetRoll: dealt,
  });
  if (!picked || picked.blocked) return;
  const attackerName = session?.participants?.[combatantId]?.name || '?';
  if (!picked.hit) {
    const targetName = session?.participants?.[picked.targetId]?.name || '?';
    CombatAPI.logEvent({
      type: 'miss', actorId: combatantId, actorName: attackerName, targetId: picked.targetId, targetName,
      text: `${attackerName} used Bide on ${targetName} -- Miss`,
    }).catch(() => {});
    return;
  }
  try {
    // Bide is Normal-type (see DnD_moves_categorized_draft.json) -- still
    // passed through so type-effectiveness against the target applies same
    // as any other attack.
    await CombatAPI.applyDamage(combatantId, picked.targetId, picked.rawRoll, 'Normal', '', 'Bide');
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Whether `combatantId`'s NEXT attack roll is guaranteed to hit -- a fixed
 * move-level property (guaranteed_hit-tagged moves like Aerial Ace/Aura
 * Sphere) OR a live status (Laser Focus's guaranteed_next_crit, Lock-On/
 * Mind Reader's guaranteed_next_hit). Re-checked fresh from the CURRENT
 * session on every call rather than cached once -- both status flags are
 * one-shot and get consumed (use-status) the moment an attack actually
 * resolves (see _resolveOneHit), so a multi-hit move's "hit again?" loop
 * must re-evaluate this each time through, not reuse whatever was true
 * before the first hit already spent it. */
function _guaranteedHitFor(combatantId, categories, moveName) {
  if (_standingGuaranteedHit(combatantId, categories, moveName)) return true;
  const attacker = session?.participants?.[combatantId];
  return !!guaranteedCritStatusId(attacker) || !!guaranteedHitStatusId(attacker);
}

/** The guarantees that cover every attack, not just the next one: the move's own (guaranteed_hit) and Thunderstorm
 * Dance's standing "all electric type moves are guaranteed to hit" -- NOT consumed (unlike Laser Focus / Lock-On),
 * scoped to the move's own type. */
function _standingGuaranteedHit(combatantId, categories, moveName) {
  if (categories.includes('guaranteed_hit')) return true;
  // Petal Dance: "on the following turn, you may choose to use this action again to hit automatically"
  if (moveFlagsFor(moveName)?.repeatAutoHit && _usedOnLastTurn(combatantId, moveName)) return true;
  const attacker = session?.participants?.[combatantId];
  const moveType = String(findMoveRow(moveName)?.type || '').toUpperCase();
  return !!moveType && (attacker?.statuses || []).some((st) => st.kind === 'condition' && st.apply === 'guaranteed_hit_type' && String(st.value || '').toUpperCase() === moveType);
}

/** The name of a move `combatantId` knows that carries `negatesProtectBlock`
 * (Feint), or '' if they don't know one -- target-picker.js has no
 * dependency on combat.js (see its own header comment) and so can't call
 * moveFlagsFor itself, hence resolving this HERE and passing the result in
 * as a plain string, same layering `moveCategoriesFor`'s own callers
 * already respect. Scans by flag, not by hardcoding "Feint", so a future
 * homebrew move with the same shape works with no code change. */
function _feintMoveNameFor(combatantId) {
  const attacker = session?.participants?.[combatantId];
  return (attacker?.moves || []).find(name => moveFlagsFor(name)?.negatesProtectBlock) || '';
}

/** Wired into combat.js's move-popup flow as onDamageResolved (see
 * attachBattleListeners above) -- fires right after the player confirms an
 * offensive move (combat.js has already handled that move's own VP cost
 * and local special-case mechanics by this point, synced up via
 * updateStats). This is the OTHER half: pick who it hit, roll the damage
 * dice, and resolve it server-side. computedData.damageBonus is the exact
 * modifier combat.js's move popup just showed the player, so it's added to
 * their raw table roll here client-side, before sending the combined total
 * up -- apply-damage on the server only ever applies type effectiveness on
 * top of whatever number it's given, it doesn't know about ability/STAB/
 * proficiency modifiers itself. */
async function _handleDamageResolved({ combatantId, moveName, move, computedData, speciesName }) {
  // Dig/Dive/Bounce/Fly/Phantom Force/...: the first use only vanishes the user; the next one (while
  // still in that state) reappears and attacks, with advantage -- see _enterSemiInvulnerable.
  const semiState = moveFlagsFor(moveName).semiInvulnerable;
  if (semiState) {
    const holder = session?.participants?.[combatantId];
    const held = (holder?.statuses || []).find((s) => s.kind === 'condition' && s.apply === semiState && s.moveName === moveName);
    if (!held) {
      await _enterSemiInvulnerable(combatantId, moveName, semiState);
      return;
    }
    try { await CombatAPI.removeStatus(combatantId, held.id, 'reappeared'); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
  }
  const attackModifier = computedData.attackBonus || 0;
  const damageModifier = computedData.damageBonus || 0;
  // pickTarget's own popup now covers the whole rest of the flow: pick a
  // target, enter the attack roll, declare Hit/Miss yourself (same as this
  // game's other rolls -- the app shows the total, a human compares it to
  // the target's AC), and -- only on a Hit -- play the attacker's battle
  // animation and take a damage roll. See target-picker.js.
  // guaranteed_hit moves (Aerial Ace, Aura Sphere, etc.) skip the attack roll
  // entirely -- see target-picker.js -- so a low modifier can't make an
  // automatic hit "miss". Any exception in the move's own text (e.g. "unless
  // the target is in the invulnerable stage of Fly/Dig") stays a human call,
  // same trust model as the rest of this flow.
  const categories = moveCategoriesFor(moveName);
  // Target-conditional damage_note effects (Brine, Smelling Salts, Venoshock,
  // ...) -- see move-effects-schema.md and target-picker.js's own use of these.
  const damageNotes = _targetDamageNotes(moveName);
  const combined = categories.includes('multi_hit_combined_roll') ? _combinedAttacks(moveName, combatantId, computedData) : null;
  if (combined) {
    // Bubble, Double Hit, Bonemerang...: every attack rolled in one go, one damage entry per target hit (target-picker.js).
    const picked = await pickTarget(combatantId, { attackModifier, damageModifier, speciesName, guaranteedHit: _guaranteedHitFor(combatantId, categories, moveName), moveName, damageDice: computedData.damageDice, damageNotes, moveModValue: computedData.highestMod, nextTierDice: computedData.nextTierDice, abilityDice: computedData.abilityDice, feintMoveName: _feintMoveNameFor(combatantId), ...combined });
    await _resolveCombinedAttacks(combatantId, moveName, move, computedData, speciesName, picked);
    return;
  }
  // A flat amount instead of dice (Struggle's "2 + MOVE"): nothing to roll, the damage step comes filled in.
  const flatDamage = /^\d+$/.test(String(computedData.damageDice || '')) ? Number(computedData.damageDice) : null;
  const picked = await pickTarget(combatantId, { attackModifier, damageModifier, speciesName, guaranteedHit: _guaranteedHitFor(combatantId, categories, moveName), moveName, damageDice: computedData.damageDice, damageNotes, moveModValue: computedData.highestMod, nextTierDice: computedData.nextTierDice, abilityDice: computedData.abilityDice, feintMoveName: _feintMoveNameFor(combatantId), presetRoll: flatDamage });
  let hitTargetId = await _resolveOneHit(combatantId, moveName, move, computedData, speciesName, picked, { direct: true });

  const isSameTarget = categories.includes('multi_hit_same_target');
  const isChoice = categories.includes('multi_hit_choice');
  if (!isSameTarget && !isChoice) return;

  // "Hit again?" loop, for moves tagged multi_hit_same_target (Fury Attack/
  // Rock Blast's d4-continue-on-3-or-4 chains, Double Kick's fixed count --
  // always the SAME target, no re-picking) or multi_hit_choice (Hyperspace
  // Fury/Gear Grind -- a target chosen fresh each hit, possibly different
  // each time). How many times to actually loop is left entirely to the
  // human (a d4 roll, a fixed cap, a miss ending the chain -- all move-
  // specific rules this app doesn't encode), same trust model as every
  // other roll in this flow.
  // Skill Link: a combo off one attack roll (Fury Swipes, Bullet Seed, Rock Blast... -- not Double Kick's separate
  // attacks) hits at least twice -- the second hit comes by itself, no d4 and no attack roll.
  const linker = isSameTarget && hitTargetId ? multiHitMinimum(session?.participants?.[combatantId]) : null;
  let linkedHits = linker && /\broll a d4\b|\brolling 1d4 on a hit\b/i.test(String(findMoveRow(moveName)?.description || '')) ? linker.min - 1 : 0;
  while (true) {
    // The turn passed meanwhile (the DM ended it): every further hit would be refused -- the chain is over.
    if (!(await _stillHasFloor(combatantId))) return;
    const linked = linkedHits > 0 && !!hitTargetId;
    if (linked) {
      linkedHits -= 1;
      const name = session?.participants?.[combatantId]?.name || '?';
      CombatAPI.logEvent({ type: 'ability', actorId: combatantId, actorName: name, move: moveName,
        text: `${name}'s ${linker.ability}: ${moveName} is sure to hit again` }).catch(() => {});
    }
    const again = linked || await showCombatConfirm(
      isSameTarget ? 'Hit the same target again?' : 'Attack again (pick a target)?',
      { title: moveName, yesLabel: 'Hit Again', noLabel: 'Stop' },
    );
    if (!again) return;

    let nextPicked;
    if (isSameTarget) {
      if (!hitTargetId) return; // nothing landed yet (missed/closed) -- no target to repeat against
      const target = session?.participants?.[hitTargetId];
      if (!target) return; // target left the battle mid-chain
      nextPicked = await pickTargetAgain(target, target.name, { attackModifier, damageModifier, speciesName, guaranteedHit: linked || _guaranteedHitFor(combatantId, categories, moveName), attacker: session?.participants?.[combatantId], moveName, damageDice: computedData.damageDice, damageNotes, moveModValue: computedData.highestMod, nextTierDice: computedData.nextTierDice, abilityDice: computedData.abilityDice });
    } else {
      nextPicked = await pickTarget(combatantId, { attackModifier, damageModifier, speciesName, guaranteedHit: _guaranteedHitFor(combatantId, categories, moveName), moveName, damageDice: computedData.damageDice, damageNotes, moveModValue: computedData.highestMod, nextTierDice: computedData.nextTierDice, abilityDice: computedData.abilityDice, feintMoveName: _feintMoveNameFor(combatantId) });
    }
    // The user's own effects come once per move, not per hit (Thrash's "at the end of this attack, you become
    // confused", Hyperspace Fury's advantage against it) -- the target's come with every hit.
    hitTargetId = await _resolveOneHit(combatantId, moveName, move, computedData, speciesName, nextPicked, { selfEffects: false });
  }
}

/** A move with no damage that still rolls to hit one creature for its effects ("Make a ranged attack roll... causing burn
 * on a hit": Will-O-Wisp, Trick, String Shot, Spider Web, Gastro Acid, Flavor Savor...). Without this they always hit
 * (a 3v3 test: Flavor Savor grappled with no roll). */
function _rollsToHitForEffects(moveName) {
  return !!moveFlagsFor(moveName).attackRoll && !_aoeAreaFor(moveName)
    && moveEffectsFor(moveName).some((e) => e.when?.type === 'on_hit' && e.target !== 'self');
}

/** _rollsToHitForEffects's moves: the attack roll against one creature (target-picker.js, no damage step), then a miss is
 * logged as any other, a hit offers the move's effects on it. */
async function _runAttackRollEffects({ combatantId, moveName, move, computedData, speciesName }) {
  const categories = moveCategoriesFor(moveName);
  const picked = await pickTarget(combatantId, { attackModifier: computedData.attackBonus || 0, speciesName, moveName, noDamage: true,
    guaranteedHit: _guaranteedHitFor(combatantId, categories, moveName), feintMoveName: _feintMoveNameFor(combatantId) });
  if (!picked) return false;
  if (picked.blocked) return;
  if (!picked.hit) { await _resolveOneHit(combatantId, moveName, move, computedData, speciesName, picked, { direct: true }); return; }
  await _abilityTargetedTriggers(combatantId, picked.targetId, move); // Pressure
  const attackerName = session?.participants?.[combatantId]?.name || '?';
  const targetName = session?.participants?.[picked.targetId]?.name || '?';
  CombatAPI.logEvent({
    type: 'hit', actorId: combatantId, actorName: attackerName, targetId: picked.targetId, targetName, move: moveName,
    text: `${attackerName} used ${moveName} on ${targetName} -- Hit (${picked.attackTotal})`,
  }).catch(() => {});
  await _offerMoveEffects({ attackerId: combatantId, targetId: picked.targetId, moveName, computedData, targeted: true,
    ctx: { hit: true, attackRoll: picked.attackRoll ?? null, crit: false, save: null } });
}

/** Whether `combatantId` still may act: its turn (someone else reacting meanwhile doesn't end it), or its reaction. */
async function _stillHasFloor(combatantId) {
  const r = await CombatAPI.getState().catch(() => null);
  const s = r?.status === 'success' ? r.data : session;
  if (!s?.active) return false;
  return s.reactingParticipantId === combatantId || s.suspendedFloorId === combatantId || s.turnOrder?.[s.turnIndex] === combatantId;
}

const _ATTACK_COUNT_WORDS = { two: 2, three: 3, four: 4, five: 5 };

/** A `multi_hit_combined_roll` move's attacks, from its text (the user's rules, 2026-11-10): how many ("make three
 * ranged attacks", "make two attack rolls"); at one target when the text says "a target" (Bubble, Bonemerang, Coin
 * Toss), else each picks its own (Double Hit, Page Slice); how many can't miss (all with Swift-likes or Thunderstorm
 * Dance, the first only with Lock-On / Mind Reader / Laser Focus's one-shot); and the part of the damage modifier its
 * text gives "on each hit" -- a "+ MOVE" -- since the rest (STAB...) is added once for the whole move. null when the
 * count can't be read (it's then one attack, as before). */
function _combinedAttacks(moveName, combatantId, computedData) {
  const text = String((findMoveRow(moveName) || {}).description || '');
  const m = /\bmake (two|three|four|five|\d+) (?:ranged |melee )?attack(?: roll)?s\b/i.exec(text);
  const attacks = m ? (_ATTACK_COUNT_WORDS[m[1].toLowerCase()] || parseInt(m[1], 10)) : 0;
  if (!(attacks > 1)) return null;
  const attacker = session?.participants?.[combatantId];
  const oneShot = !!guaranteedCritStatusId(attacker) || !!guaranteedHitStatusId(attacker);
  const standing = _standingGuaranteedHit(combatantId, moveCategoriesFor(moveName), moveName);
  return {
    attacks,
    splitTargets: !/\ba target\b/i.test(text),
    guaranteedAttacks: standing ? attacks : oneShot ? 1 : 0,
    perHitModifier: /\+\s*MOVE/i.test(text) ? (computedData.highestMod || 0) : 0,
  };
}

/** What pickTarget's several-attack step handed back ({results: [...]}, one per creature targeted): each target's
 * share resolved like a single hit (a miss logged, damage applied, effects offered). Which of the attacks hit is in the
 * log already (target-picker.js's _logRolls). */
async function _resolveCombinedAttacks(combatantId, moveName, move, computedData, speciesName, picked) {
  if (!picked?.results) return;
  for (const r of picked.results) {
    await _resolveOneHit(combatantId, moveName, move, computedData, speciesName, r, { direct: true });
  }
}

/** " (rolled 12 vs DC 15)" for a save outcome that carried a roll, else "". */
function _saveRollNote(outcome) {
  if (!outcome || outcome.saveTotal === null || outcome.saveTotal === undefined) return '';
  return outcome.dc ? ` (rolled ${outcome.saveTotal} vs DC ${outcome.dc})` : ` (rolled ${outcome.saveTotal})`;
}

/** The ability of the first save-based effect on `moveName` ("WIS", ...), so the
 * save popup can add the target's modifier for it. null when the move has none. */
/** Other creatures' auras with a save as `pid` starts / ends its turn near them (ability-mods.js turnAuraSaves --
 * Peace Aura's disadvantage, Freezing Aura's freeze, Time Warp's damage and slow): the save on this screen (the saver's),
 * then the server applies what a failure brings. Damage dice are rolled by the aura's controller; `halfOnSave` damage
 * lands halved on a pass. */
async function _promptAuraTurnSaves(pid, timing) {
  const p = session?.participants?.[pid];
  if (!p || p.status !== 'participating') return;
  for (const g of turnAuraSaves(p, timing)) {
    const outcome = await confirmSecondarySave(p, p.name, {
      dc: g.dc, ability: g.save.ability, title: `${g.holder.name}'s ${g.ability} -- ${g.save.ability} save`, moveUser: g.holder,
      vsCondition: g.effects.some(({ effect: e }) => e.kind === 'condition' && NEGATIVE_CONDITION_NAMES.has(String(e.apply || '').toLowerCase())),
    });
    if (!outcome) continue;
    for (const { index, effect: e } of g.effects) {
      if (outcome.passed && !(e.kind === 'deal_damage' && e.halfOnSave)) continue;
      let amount = null;
      if (e.kind === 'deal_damage') {
        if (!e.amount?.dice) continue;
        const rolled = await _askOwnerOf(g.holder, 'roll', { dice: e.amount.dice, moveName: g.ability,
          description: `${g.holder.name}'s ${g.ability} -- enter the ${e.amount.dice} damage roll${outcome.passed ? ' (halved: the save passed)' : ''}.` },
        `${g.holder.name}'s ${g.ability} ${e.amount.dice} roll`);
        if (rolled == null) continue;
        amount = outcome.passed ? Math.floor(rolled / 2) : rolled;
        if (amount <= 0) continue;
      }
      await CombatAPI.abilityTrigger(g.holder.id, g.ability, index, p.id, amount).catch(err => showCombatAlert(err.message, { title: g.ability }));
    }
  }
}

/** A d20 roll just entered for `roller` (an attack roll or a saving throw -- reroll-check.js): Fortune's Favor offers a
 * Luck Point on a 1 (the roller's own, or its Pokemon's when it's a trainer -- asked right here), and a Reality Weaver in
 * range with its third eye open and its reaction free may force a reroll (asked on its controller's screen). The server
 * spends the point or the reaction. Resolves to the line to show when it's rolled again, else null. */
async function _rerollCheck(roller, roll, kind) {
  const live = session?.participants?.[roller?.id] || roller;
  if (!live?.id) return null;
  const what = kind === 'save' ? 'saving throw' : 'attack roll';
  if (Number(roll) === 1) {
    const luck = luckReroll(live);
    if (luck && await showCombatConfirm(`${live.name} rolled a 1 on its ${what}. Spend one of ${luck.holder.name}'s Luck Points (${luck.left} left) to roll it again?`,
      { title: luck.ability, yesLabel: 'Roll again', noLabel: 'Keep the 1' })) {
      try {
        await CombatAPI.abilityTrigger(luck.holder.id, luck.ability, luck.index, live.id);
        return `${luck.ability}: roll the d20 again`;
      } catch (err) { showCombatAlert(err.message, { title: luck.ability }); }
    }
  }
  for (const w of realityWeavers(live)) {
    const ok = await _askOwnerOf(w.holder, 'confirm', {
      text: `${live.name} rolled ${roll} on its ${what}. Use ${w.holder.name}'s ${w.ability} -- its reaction -- to make it roll again?`,
      opts: { title: w.ability, yesLabel: 'Roll again', noLabel: 'Let it stand' },
    }, `${w.holder.name}'s ${w.ability}?`);
    if (!ok) continue;
    try {
      await CombatAPI.abilityTrigger(w.holder.id, w.ability, w.index, live.id);
      return `${w.holder.name}'s ${w.ability}: roll the d20 again`;
    } catch (err) { showCombatAlert(err.message, { title: w.ability }); }
  }
  return null;
}

/** Steadfast: does failing the save against this move bring a negative status condition (Poison Powder, Glare...)? */
function _saveVsCondition(moveName) {
  return moveEffectsFor(moveName).some(e => e.kind === 'condition' && e.target !== 'self' && e.when?.type === 'save_fail'
    && NEGATIVE_CONDITION_NAMES.has(String(e.apply || '').toLowerCase()));
}

/** Steadfast ("once per long rest, when this Pokemon fails a saving throw against a negative status condition, it can
 * choose to pass instead"): asked on the screen making the save; the server counts the use (once per battle, like every
 * per-rest ability). Resolves to the ability's name when it's used, else false -- save-picker.js turns the failure into a pass. */
async function _saveFailRescue(saver) {
  const live = session?.participants?.[saver?.id] || saver;
  const hit = live ? saveFailRescueEffect(live) : null;
  if (!hit || _abilityUsesSpent(live, hit.ability, hit.index, hit.effect)) return false;
  const lim = hit.effect.limit;
  const uses = lim ? ` (${lim.uses}× per ${String(lim.per).replace('_', ' ')})` : '';
  const ok = await showCombatConfirm(`${live.name} failed a saving throw against a status condition. Use ${hit.ability}${uses} to pass it instead?`,
    { title: hit.ability, yesLabel: `Use ${hit.ability}`, noLabel: 'Not now' });
  if (!ok) return false;
  try {
    await CombatAPI.abilityTrigger(live.id, hit.ability, hit.index, live.id);
  } catch (err) {
    showCombatAlert(err.message, { title: hit.ability });
    return false;
  }
  return hit.ability;
}

function _saveAbilityFor(moveName) {
  // Spike Protein: the damage hangs on a DEX save, its infection on a CON one (_offerMoveEffects asks that one after)
  if (moveFlagsFor(moveName).saveAbility) return moveFlagsFor(moveName).saveAbility;
  const fromData = moveEffectsFor(moveName).find(e => e.when?.type === 'save_fail')?.when.ability;
  if (fromData) return fromData;
  // 65 save moves have no effects recorded (Fiery Dance, Surf...): their text names the save -- "must make a DEX save",
  // "a Dexterity saving throw". Without it the save popup knew no ability, so no modifier was added (Voltey's 10 stayed 10).
  const m = /\b(STR|DEX|CON|INT|WIS|CHA|Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+sav/i
    .exec(String((findMoveRow(moveName) || {}).description || ''));
  return m ? m[1].slice(0, 3).toUpperCase() : null;
}

/** `moveName`'s TARGET-conditional `damage_note` effects (see move-effects-
 * schema.md) -- passed straight through to target-picker.js's own damage-
 * roll step (see its own targetDamageNoteResult call), which evaluates them
 * once a target is actually picked. Self-conditional ones are filtered out
 * here (already shown at move-popup time, combat.js's own
 * showCombatMoveDetails) -- harmless to also pass them, since none of
 * target-picker.js's condition types match `self_*`, but there's no reason
 * to hand it effects it'll never act on. */
function _targetDamageNotes(moveName) {
  return moveEffectsFor(moveName).filter(e => e.kind === 'damage_note' && !String(e.condition?.type || '').startsWith('self_'));
}

/** After an attack or save resolves: works out which of the move's structured
 * effects (moveEffectsFor) it triggered from what the flow recorded -- `ctx` =
 * {hit, attackRoll (natural d20 or null), crit, guaranteedHit, save: {passed,
 * failBy} | null} -- lists them in a popup for the player to confirm, and puts the
 * confirmed ones on the shared session (apply-status). An effect that hinges on a
 * save nobody has rolled yet (a move whose text says "make a CON save or ..."
 * without being tagged trigger_saving_throw*) gets its save asked for here.
 * `targetId` null offers only the user's own (target:'self') effects; includeSelf
 * false offers only the target's (for a loop that already offered self once). */
/** Clear Smog/Psych Up/Heart Swap/Spectral Thief/Haze's own "read the
 * currently active statuses on one or two participants and remove/copy/
 * swap/steal them" family -- not a status applied to the move's own user,
 * a one-shot bulk operation against whatever's ALREADY live right now.
 * `mode`:
 *   'dispel'     -- remove every kind:'stat' status from targetId (Clear
 *     Smog: "any stat changes ... are reset").
 *   'dispel_all' -- remove EVERY status regardless of kind (Haze: "stat
 *     bonuses, status effects, shields ... are removed" -- broader than
 *     plain 'dispel', which only ever touched kind:'stat'). The one mode
 *     that gets authored with `target:'self'` too (Haze hits everyone in
 *     its own blast radius, caster included) -- see the call site's own
 *     comment for why targetId has to come from `pick.targetId`, not the
 *     closure, for this to actually reach the caster.
 *   'dispel_conditions' -- remove every kind:'condition' status from
 *     targetId (Aromatherapy/Heal Bell's own "cured of all negative status
 *     ailments") -- the inverse scope of plain 'dispel', which only ever
 *     touches kind:'stat'. Also authored `target:'self'` + target-unset in
 *     pairs for an AoE (same Haze/Mat Block dual-effect shape), since
 *     Aromatherapy/Heal Bell heal "you and all allies", same reasoning as
 *     'dispel_all' above.
 *   'cure_named' -- Refresh's own "curing poison, paralysis, and burn", a
 *     NAMED subset of conditions (not "all ailments" the way
 *     dispel_conditions means it) -- `names` (array of `apply` values) says
 *     exactly which.
 *   'copy'       -- recreate every kind:'stat' status FROM targetId onto
 *     attackerId, target's own copy untouched (Psych Up).
 *   'swap'       -- exchange BOTH sides' current kind:'stat' statuses
 *     (Heart Swap).
 *   'steal'      -- move only targetId's POSITIVE kind:'stat' statuses
 *     onto attackerId, removed from target (Spectral Thief's own "steal
 *     all positive stat changes").
 *   'steal_choice' -- Aura Theft's own "loses ALL beneficial effects... the
 *     user gains the effects of ONE of these (user's choice)" -- every
 *     positive status still comes off the target, but the human picks
 *     (pickOneStatus) just ONE of them to recreate on the attacker.
 *   'swap_value' -- Guard Swap/Power Swap's own "switch [AC/an ability
 *     score] with the target" -- a DIFFERENT shape from plain 'swap' above
 *     (which moves whole status ENTRIES): this swaps the current EFFECTIVE
 *     VALUE of one named `field` via a `set`-override on each side instead,
 *     see its own case below for why (and why "speed" never belongs here).
 *   'swap_fastest_speed' -- Speed Swap's own "switch speed with the
 *     target" -- `speeds` is a whole array of movement types, not a flat
 *     scalar, so this swaps each side's own FASTEST recorded speed via a
 *     new `speed_override` condition instead of a `kind:'stat'` one.
 *   'transfer_condition' -- Psycho Shift's own "a status affecting [a
 *     willing ally, or yourself] is transferred to the target instead",
 *     shipped self-only (see its own case below for why "or a willing
 *     ally" isn't supported). Moves ONE kind:'condition' status, chosen by
 *     the human from the caster's own current list.
 *   'dispel_one' -- Searing Flame's own "burns away one positive effect on
 *     a hostile target, or one negative effect if used on an ally" --
 *     removes ONE status (stat or condition), chosen by the human from the
 *     target's own current list (this app has no hostile/ally concept to
 *     filter by itself, see its own case below).
 * Recreated statuses keep their ORIGINAL sourceId/sourceName/moveName/dc
 * (so a copied Focus Energy still reads "from Focus Energy", not "from
 * Psych Up") -- only the delta itself moves, never its own history. A
 * status's remaining duration isn't preserved exactly (it restarts from
 * its own authored `ends`, e.g. a fresh 10 rounds rather than however many
 * were actually left) -- a documented simplification, same "close enough"
 * trust level as everything else in this app that doesn't track exact
 * remaining-duration bookkeeping. */
async function _handleStatTransfer({ mode, attackerId, targetId, moveName, field, ends, dc, names }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!attacker || !target) return;
  const isPositive = (s) => typeof s.amount === 'number' && s.amount * (s.stacks || 1) > 0;
  const recreate = async (status, destId) => {
    // A stored status carries `stacks` as a COUNT; an apply spec wants {max}. Passing the count
    // through would crash the server's stack handling, so convert (the count itself resets to 1).
    if (typeof status.stacks === 'number') status = { ...status, stacks: status.stackMax ? { max: status.stackMax } : undefined };
    const spec = buildStatusSpec(status, {
      sourceId: status.sourceId, sourceName: status.sourceName, moveName: status.moveName,
      dc: status.dc, ends: status.ends,
    });
    try { await CombatAPI.applyStatus(destId, spec); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
  };
  const remove = async (holderId, status, reason) => {
    // Ending a concentration also ends what it held up (routes_combat.py's _end_concentration_effects) -- those are gone
    // from the live session by the time the loop reaches them.
    if (!(session?.participants?.[holderId]?.statuses || []).some((s) => s.id === status.id)) return;
    try { await CombatAPI.removeStatus(holderId, status.id, reason); } catch (err) { showCombatAlert(err.message, { title: 'Error' }); }
  };

  if (mode === 'dispel_all') {
    for (const s of target.statuses || []) await remove(targetId, s, `dispelled by ${moveName}`);
    return;
  }
  if (mode === 'dispel_conditions') {
    // Aromatherapy/Heal Bell's own "cured of all NEGATIVE STATUS AILMENTS" -- the ailments only (_NEGATIVE_CONDITIONS),
    // not every kind:'condition' status: a concentration or a charge it's holding, a buff (Power-Up, an immunity,
    // Safeguard) or a neutral change (a new type, Ingrain's rooting) stays. (A 3v3 test: Heal Bell ended a teammate's
    // concentration on Taunt.) Stat buffs/debuffs are plain 'dispel''s, untouched here.
    for (const s of (target.statuses || []).filter((st) => st.kind === 'condition' && _NEGATIVE_CONDITIONS.has(st.apply))) {
      await remove(targetId, s, `cured by ${moveName}`);
    }
    return;
  }
  if (mode === 'cure_named') {
    // Refresh's own "curing poison, paralysis, and burn" -- a NAMED subset,
    // narrower than dispel_conditions's "every condition" (Refresh's own
    // text doesn't say "all status ailments", just these three by name, so
    // an unrelated condition like Confused is correctly left untouched).
    // `names` is a plain array of `apply` values, authored on the effect.
    for (const s of (target.statuses || []).filter((st) => st.kind === 'condition' && names.includes(st.apply))) {
      await remove(targetId, s, `cured by ${moveName}`);
    }
    return;
  }
  if (mode === 'invert') {
    // Topsy-Turvy's "any stat changes currently affecting the target have the opposite effect":
    // each flat stat status is replaced by one with the sign flipped (a `set` override or dice
    // amount has no sign to flip and is left alone). Stacks, ends and source carry over.
    for (const s of (target.statuses || []).filter((st) => st.kind === 'stat' && typeof st.amount === 'number' && st.amount !== 0)) {
      await remove(targetId, s, `reversed by ${moveName}`);
      await recreate({ ...s, amount: -s.amount * (s.stacks || 1) }, targetId); // fold the stack count into the amount
    }
    return;
  }
  if (mode === 'dispel_ac') {
    // Miracle Eye's own "any modifiers to their AC are reset" -- every AC stat status, buff
    // or debuff (including a `set` override), nothing else.
    for (const s of (target.statuses || []).filter((st) => st.kind === 'stat' && st.stat === 'ac')) {
      await remove(targetId, s, `reset by ${moveName}`);
    }
    return;
  }
  const targetStats = (target.statuses || []).filter(s => s.kind === 'stat');
  if (mode === 'dispel') {
    for (const s of targetStats) await remove(targetId, s, `dispelled by ${moveName}`);
    return;
  }
  if (mode === 'copy') {
    for (const s of targetStats) await recreate(s, attackerId);
    return;
  }
  if (mode === 'steal') {
    for (const s of targetStats.filter(isPositive)) {
      await remove(targetId, s, `stolen by ${moveName}`);
      await recreate(s, attackerId);
    }
    return;
  }
  if (mode === 'steal_choice') {
    // Aura Theft's own "the target loses ALL beneficial effects... the
    // user gains the effects of ONE of these (user's choice)" -- a
    // different shape from plain 'steal' above (which moves EVERY positive
    // stat buff, no choice involved): everything positive still comes OFF
    // the target, but only ONE of them is recreated on the attacker,
    // picked by the human from the removed list (status-picker.js's
    // pickOneStatus, same dynamic-list-picker shape Psycho Shift/Searing
    // Flame's own "choose which status" already uses).
    const positives = targetStats.filter(isPositive);
    if (!positives.length) {
      showCombatAlert(`${target.name} has no beneficial effects for ${moveName} to steal.`, { title: moveName });
      return;
    }
    for (const s of positives) await remove(targetId, s, `stripped by ${moveName}`);
    const chosen = await pickOneStatus(positives, {
      title: `${moveName} — choose which effect to gain`,
      message: `Pick one of ${target.name}'s former effects to gain for yourself.`,
    });
    if (chosen) await recreate(chosen, attackerId);
    return;
  }
  if (mode === 'swap') {
    // Snapshot BOTH sides before touching either -- these are plain JS
    // arrays of the status objects as they stood the instant this ran, not
    // live references, so removing/recreating below can't shift out from
    // under this loop (the client's own `session` mirror only updates on
    // the next SSE push, well after this whole function has finished).
    const selfStats = (attacker.statuses || []).filter(s => s.kind === 'stat');
    for (const s of targetStats) await remove(targetId, s, `swapped by ${moveName}`);
    for (const s of selfStats) await remove(attackerId, s, `swapped by ${moveName}`);
    for (const s of targetStats) await recreate(s, attackerId);
    for (const s of selfStats) await recreate(s, targetId);
    return;
  }
  if (mode === 'swap_own_ac') {
    // Power Trick: swap the caster's OWN AC with a chosen ability score (CON excluded -- the
    // popup's dropdown already omits it). Both become `set` overrides holding the other's
    // current value, same overlay model as swap_value, just between two fields of one holder.
    if (!field || field === 'con') {
      showCombatAlert(`No valid ability chosen for ${moveName} -- nothing to swap.`, { title: moveName });
      return;
    }
    const stats = effectiveStats(attacker);
    const ac = stats.ac, score = stats[field];
    if (!Number.isFinite(ac) || !Number.isFinite(score)) {
      showCombatAlert(`Couldn't read AC and ${field.toUpperCase()} -- swap them by hand.`, { title: moveName });
      return;
    }
    const specFor = (stat, value) => buildStatusSpec(
      { kind: 'stat', stat, set: value },
      { sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends },
    );
    try {
      await CombatAPI.applyStatus(attackerId, specFor('ac', score));
      await CombatAPI.applyStatus(attackerId, specFor(field, ac));
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
    return;
  }
  if (mode === 'average_value') {
    // Power Split: replace the caster's chosen score with the average of their current score and
    // the target's (rounded down, same as Guard Split).
    const value = _resolveSetValue({ avgWithTarget: field }, attacker, target);
    if (!field || value === null) {
      showCombatAlert(`Couldn't average ${String(field || '?').toUpperCase()} for ${moveName} -- apply it by hand.`, { title: moveName });
      return;
    }
    try {
      await CombatAPI.applyStatus(attackerId, buildStatusSpec(
        { kind: 'stat', stat: field, set: value },
        { sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends },
      ));
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
    return;
  }
  if (mode === 'swap_value') {
    // Guard Swap (field:"ac", fixed)/Power Swap (field left null in the
    // move's own data, filled in by the human via effects-popup.js's own
    // stat-choice dropdown -- see _needsStatChoice) -- unlike plain 'swap'
    // above (which moves WHOLE kind:'stat' STATUS ENTRIES), this swaps the
    // CURRENT EFFECTIVE VALUE of one named field, via effectiveStats, since
    // AC/an ability score's current value can come from base stats as much
    // as from an active status, which moving status entries alone could
    // never capture. Applies a `set`-override status to EACH side holding
    // the OTHER's current value -- the overlay model's own existing
    // snapshot-at-apply/restore-at-expiry behavior (see move-effects-
    // schema.md's own `set` section) handles the "for the duration" half
    // with no extra code. Deliberately NEVER "speed" -- `effectiveStats`
    // has no notion of a flat speed scalar at all (movement lives in the
    // participant's own `speeds` ARRAY, a different shape entirely), which
    // is exactly why Speed Swap gets its own `swap_fastest_speed` mode
    // below instead of reusing this one (an earlier version of this file
    // tried `field:"speed"` here -- it silently never worked, since
    // effectiveStats(p).speed was always undefined).
    if (!field) {
      showCombatAlert(`No stat chosen for ${moveName} -- nothing to swap.`, { title: moveName });
      return;
    }
    const a = effectiveStats(attacker)[field];
    const t = effectiveStats(target)[field];
    if (!Number.isFinite(a) || !Number.isFinite(t)) {
      showCombatAlert(`Couldn't read ${field.toUpperCase()} for both sides -- swap it by hand.`, { title: moveName });
      return;
    }
    const specFor = (value) => buildStatusSpec(
      { kind: 'stat', stat: field, set: value },
      { sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends },
    );
    try {
      await CombatAPI.applyStatus(attackerId, specFor(t));
      await CombatAPI.applyStatus(targetId, specFor(a));
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
    return;
  }
  if (mode === 'swap_fastest_speed') {
    // Speed Swap's own "switch speed with the target" -- `speeds` is a
    // whole array of movement TYPES per participant (walking/flying/
    // swimming/...), not a flat scalar `effectiveStats`/`swap_value` above
    // has any notion of, so this reads each side's own FASTEST recorded
    // speed directly (maxSpeed, move-effects.js -- same helper Electro
    // Ball's own comparison already uses) as a reasonable approximation of
    // "their speed", rather than attempting a full per-type array swap. A
    // new `apply:"speed_override"` condition (not `kind:'stat'` -- nothing
    // reads a stat-kind "speed" field either) carries the swapped value;
    // conditions.py's own `_movement_budget` checks for it and, when
    // present, replaces the holder's entire `speeds` list with just that
    // one overridden number for the duration, the same "for the duration"
    // auto-expiry every other status here already gets for free.
    const a = maxSpeed(attacker);
    const t = maxSpeed(target);
    if (a === null || t === null) {
      showCombatAlert(`Couldn't read a movement speed for both sides -- swap it by hand.`, { title: moveName });
      return;
    }
    const specFor = (value) => buildStatusSpec(
      { kind: 'condition', apply: 'speed_override', value },
      { sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends },
    );
    try {
      await CombatAPI.applyStatus(attackerId, specFor(t));
      await CombatAPI.applyStatus(targetId, specFor(a));
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
    return;
  }
  if (mode === 'transfer_condition') {
    // Psycho Shift's own "a status affecting [a willing ally, or yourself]
    // is transferred to the target instead" -- shipped as a documented
    // simplification, self-only (never "or a willing ally"): this app has
    // no mechanism to pick a THIRD participant (the ally) on top of the
    // caster and the save-target, and the move's own text treats "yourself"
    // as the plain, always-available case. Reuses `remove`/`recreate`
    // exactly like every other stat_transfer mode -- the only new piece is
    // asking WHICH of the caster's own conditions to move, via a dynamic
    // list (status-picker.js), since there's no fixed vocabulary of
    // condition names to draw a dropdown from the way a stat name has.
    const selfConditions = (attacker.statuses || []).filter(s => s.kind === 'condition');
    const chosen = await pickOneStatus(selfConditions, {
      title: moveName, message: `Choose one of ${attacker.name}'s own conditions to transfer to ${target.name}.`,
    });
    if (!chosen) return;
    await remove(attackerId, chosen, `transferred by ${moveName}`);
    await recreate(chosen, targetId);
    return;
  }
  if (mode === 'dispel_one') {
    // Searing Flame's own "burns away one positive effect on a hostile
    // target, or one negative effect if used on an ally" -- this app has no
    // team/faction concept to tell hostile from ally itself (same
    // documented gap `blocking_shield` already has), so the human picks
    // from the target's WHOLE current list (stat buffs/debuffs and
    // conditions both) and judges which one fits their own use, rather than
    // the app silently filtering to only "positive" ones and guessing wrong
    // for an ally-cast use.
    const candidates = (target.statuses || []).filter(s => s.kind === 'stat' || s.kind === 'condition');
    const chosen = await pickOneStatus(candidates, {
      title: moveName, message: `Choose one effect on ${target.name} to burn away (a positive one if hostile, a negative one if an ally).`,
    });
    if (!chosen) return;
    await remove(targetId, chosen, `burned away by ${moveName}`);
  }
}

/** A held item changing hands or going away (Covet, Trick, Knock Off, Bestow, Fling, Golden Touch, Magician): the server
 * moves it, on the Pokemon's records too, or says why it can't (_move_item). */
async function _moveItem(mode, { userId, targetId, moveName }) {
  const user = session?.participants?.[userId];
  const target = session?.participants?.[targetId];
  if (!user) return;
  let item;
  if (mode === 'give' || mode === 'gild') {
    const held = heldNames(user);
    item = held.length > 1 ? await pickOneMoveName(held, { title: moveName, message: mode === 'give' ? `Which item does ${user.name} give away?`
      : `Which item does ${user.name} turn into gold?` }) : held[0];
    if (!item && held.length) return;
    // "a willing creature": another player's (or the DM's) is asked
    if (mode === 'give' && target && target.owner !== user.owner && !(await _askOwnerOf(target, 'confirm', {
      text: `${user.name} offers ${target.name} its ${item}. Take it?`, opts: { title: moveName, yesLabel: 'Take it', noLabel: 'No thanks' } },
    `take ${user.name}'s ${item}?`))) return;
  }
  await CombatAPI.moveItem(mode, userId, { targetId, item, moveName }).catch(err => showCombatAlert(err.message, { title: moveName }));
}

/** Ally Switch's own "switching places on the battlefield" -- reads both
 * tokens' CURRENT positions straight off the board and swaps them via two
 * `set-token-position` calls (routes_combat.py -- "DM/setup placement, NOT
 * turn-gated", the same unrestricted reposition the board editor already
 * uses, reused here for a player's own move instead). No new cell to PICK
 * at all -- both destinations are already known (wherever the OTHER
 * creature currently stands) -- which is what makes this buildable at all:
 * Teleport's own "reappear at an unoccupied point" needs the human to
 * choose an ARBITRARY new cell, and the battle-map's own grid has no
 * coordinate labels anywhere (gridCellsHtml renders blank clickable
 * squares, nothing a text prompt could ask for and have the human read
 * back off the physical display) -- Teleport stays unmigrated for exactly
 * that reason, see move-effects-schema.md. */
async function _handleTeleportSwap({ casterId, targetId, moveName }) {
  const caster = session?.participants?.[casterId];
  const target = session?.participants?.[targetId];
  if (!caster || !target) return;
  const casterPos = session?.board?.tokens?.[casterId];
  const targetPos = session?.board?.tokens?.[targetId];
  if (!casterPos || !targetPos) {
    showCombatAlert(`Couldn't find both tokens on the map -- swap their positions by hand.`, { title: moveName });
    return;
  }
  try {
    await CombatAPI.setTokenPosition(casterId, targetPos.col, targetPos.row);
    await CombatAPI.setTokenPosition(targetId, casterPos.col, casterPos.row);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  CombatAPI.logEvent({
    type: 'save', actorId: casterId, actorName: caster.name, targetId, targetName: target.name,
    text: `${caster.name} and ${target.name} switched places with ${moveName}`,
  }).catch(() => {});
}

/** Disable's own "choose one of the opponent's known moves, that you know
 * it knows -- this move is now disabled": the human picks ONE move name off
 * the target's own `.moves` list (status-picker.js's `pickOneMoveName`,
 * same dynamic-list-picker shape Psycho Shift/Searing Flame's
 * `pickOneStatus` already uses for a participant's live STATUSES -- here
 * it's a participant's known MOVE NAMES instead, a different dynamic list
 * with no fixed vocabulary either way). Applies a plain `move_disabled`
 * condition carrying the chosen name as `value` -- `disabled_moves()`
 * (conditions.py) already reads any status shaped this way, Disable just
 * needed a way to pick WHICH name. */
async function _handleDisableMove({ targetId, moveName, ends, sourceId, sourceName, dc }) {
  const target = session?.participants?.[targetId];
  if (!target) return;
  const moves = target.moves || [];
  if (!moves.length) {
    showCombatAlert(`${target.name} has no known moves to disable.`, { title: moveName });
    return;
  }
  const chosen = await pickOneMoveName(moves, {
    title: `${moveName} — choose a move to disable`,
    message: `Pick one of ${target.name}'s known moves.`,
  });
  if (!chosen) return;
  try {
    await CombatAPI.applyStatus(targetId, { kind: 'condition', apply: 'move_disabled', value: chosen, sourceId, sourceName, moveName, dc, ends });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Imprison's own "unable to use any Move it knows that is the same as
 * yours, for the duration" -- fully computable with no human picker at all
 * (unlike Disable, which needs a free choice): disables EVERY move name in
 * the overlap of the caster's own `.moves` and the target's `.moves`, each
 * as its own separate `move_disabled` status sharing the same duration --
 * `disabled_moves()` just unions whatever's live, so N statuses works the
 * same as one. */
async function _handleDisableOverlappingMoves({ attackerId, targetId, moveName, ends, dc }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!attacker || !target) return;
  const mine = new Set(attacker.moves || []);
  const overlap = (target.moves || []).filter((m) => mine.has(m));
  if (!overlap.length) {
    showCombatAlert(`${target.name} doesn't know any of the same moves as ${attacker.name} -- nothing for ${moveName} to disable.`, { title: moveName });
    return;
  }
  for (const m of overlap) {
    try {
      await CombatAPI.applyStatus(targetId, { kind: 'condition', apply: 'move_disabled', value: m, sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
  }
  CombatAPI.logEvent({
    type: 'save', actorId: attackerId, actorName: attacker.name, targetId, targetName: target.name,
    text: `${attacker.name} used ${moveName} -- disabled ${target.name}'s shared move${overlap.length === 1 ? '' : 's'}: ${overlap.join(', ')}`,
  }).catch(() => {});
}

/** Oblivion Ink's own "the last move used by the creature is disabled" --
 * reads the target's own most recent 'move-used' log entry (`_lastMoveUsedBy`)
 * rather than offering a picker, since the move's own text leaves no choice
 * to make. No log entry found (target hasn't acted yet this encounter) just
 * tells the table to apply it by hand, same fallback tone as every other
 * "can't auto-detect" spot in this app. */
async function _handleDisableLastUsedMove({ attackerId, targetId, moveName, ends, dc }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!attacker || !target) return;
  const lastMove = _lastMoveUsedBy(session, targetId);
  if (!lastMove) {
    showCombatAlert(`Couldn't find a move ${target.name} has used yet -- apply ${moveName}'s disable by hand.`, { title: moveName });
    return;
  }
  try {
    await CombatAPI.applyStatus(targetId, { kind: 'condition', apply: 'move_disabled', value: lastMove, sourceId: attackerId, sourceName: attacker.name, moveName, dc, ends });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Strafe/Pasta Portal's own "reposition somewhere specific after/during
 * this move" -- a GRANTED reposition, explicitly OUTSIDE the normal
 * movement budget (Strafe's own "ignoring your flying speed", Pasta
 * Portal's own "disappear and reappear" -- neither is ordinary budgeted
 * movement), so this calls CombatAPI.setTokenPosition directly (the SAME
 * unrestricted DM/setup action Ally Switch's own teleport_swap already
 * reuses) via reposition-picker.js's own click-a-cell popup rather than
 * move-token/battle-map-popup.js's own ordinary movement flow. `anchorId`
 * is whoever the `maxFt` radius is measured from -- Strafe's own "within
 * 30ft of the TARGET" vs Pasta Portal's own "within range" of wherever
 * the caster currently stands (anchor = the caster themselves). Needs the
 * battle map actually set up with both tokens placed -- without it,
 * there's no board to pick a cell on at all, same "tell the table to do
 * it by hand" fallback every other map-dependent mechanic here already
 * has. */
async function _handleRepositionNear({ moverId, anchorId, maxFt, moveName }) {
  const mover = session?.participants?.[moverId];
  const anchorName = session?.participants?.[anchorId]?.name || 'the anchor point';
  const anchorPos = session?.board?.tokens?.[anchorId];
  if (!mover || !anchorPos) {
    showCombatAlert(`Couldn't find both tokens on the map -- reposition ${mover?.name || 'your token'} by hand.`, { title: moveName });
    return;
  }
  const result = await pickRepositionCell(session, moverId, anchorPos.col, anchorPos.row, maxFt, {
    title: `${moveName} — choose where to reposition`,
    hint: `Click an unoccupied cell within ${maxFt}ft of ${anchorName}.`,
  });
  if (!result) return;
  CombatAPI.logEvent({
    type: 'save', actorId: moverId, actorName: mover.name,
    text: `${mover.name} repositions with ${moveName}`,
  }).catch(() => {});
}

let _lastLogSent = Promise.resolve();

/** The Protect family's rising cost (migrate_effects_v99.py's `repeatUse`): the first use in a battle just works; every
 * later one needs a d20 of `min`+ (16). Returns 'ok', 'fail' (nothing happens -- the attack goes through), or 'vp_half'
 * (Protect / Detect / Spiky Shield on a 16-19: half the damage drains VP instead of being ignored). Uses are counted from
 * the battle log's move-used entries, this one included. */
async function _repeatUseCheck(userId, moveName, rule) {
  await _lastLogSent;
  let log = session?.log || [];
  try {
    const fresh = await CombatAPI.getState();
    if (fresh?.status === 'success') log = fresh.data.log || log;
  } catch { /* use what we have */ }
  // This use counts too -- it isn't in the log yet while it waits to be paid for (move-commit.js).
  const waiting = pendingMove();
  const thisUse = waiting && waiting.combatantId === userId && waiting.moveName === moveName ? 1 : 0;
  const uses = log.filter(e => e.type === 'move-used' && e.actorId === userId && e.move === moveName).length + thisUse;
  if (uses <= 1) return 'ok';
  const user = session?.participants?.[userId];
  const rolled = await promptValueRoll({
    dice: `1${rule.die || 'd20'}`, moveName,
    description: `${user?.name || 'It'} has used ${moveName} ${uses - 1}× already this battle -- it only works on a ${rule.min}+ now`
      + `${rule.vpHalfUnlessNatural20 ? ' (and below a natural 20, half the damage drains VP instead)' : ''}.`,
  });
  const ok = rolled != null && rolled >= rule.min;
  CombatAPI.logEvent({
    type: 'save', actorId: userId, actorName: user?.name,
    text: `${user?.name || '?'}'s ${moveName} (use ${uses} this battle): rolled ${rolled ?? '-'} -- ${!ok ? 'it fails' : rolled < 20 && rule.vpHalfUnlessNatural20 ? 'it works, but half the damage drains VP' : 'it works'}`,
  }).catch(() => {});
  if (!ok) return 'fail';
  return rule.vpHalfUnlessNatural20 && rolled < 20 ? 'vp_half' : 'ok';
}

/** A move for the user's allies (Heal Bell's "all allied creatures", Aromatherapy, Tailwind, Safeguard, Wing Command...),
 * from its text: an area pick ticks only the user's own side (multi-target-picker.js's alliesOnly). Not one that also
 * hits enemies (Harmony Breath's damage, Roar's "not your ally") or an attack that only mentions allies (the Pledges). */
function _alliesOnlyMove(moveName) {
  const text = String((findMoveRow(moveName) || {}).description || '');
  return /\b(you and (?:all |any |your )?allies|all (?:active )?allied creatures?|all allies|any ally|allied creatures|ally creatures|your allies|[a-z]+-? ?type allies)\b/i.test(text)
    && !/\bhostile\b|\benem(?:y|ies)\b|not your ally|call for allies|opposing|make an? (?:ranged |melee )?attack/i.test(text);
}

/** A move for enemies only -- "all enemies within" (Follow Me, Hyper Voice), "any opponent caught" (Boomburst, Bolt Strike),
 * "any hostile creature" (Eerie Impulse): its area ticks only the other side (multi-target-picker.js), like an ally move's. */
function _enemiesOnlyMove(moveName) {
  const text = String((findMoveRow(moveName) || {}).description || '');
  return /\b(?:all|any|each|every)\s+(?:hostile creatures?|enem(?:y|ies)|opponents?|opposing (?:creatures?|pok.mon))\b/i.test(text)
    || /\bnot your all(?:y|ies)\b/i.test(text); // Roar: "creatures affected that are not your ally must make a CHA save"
}

/** A move's own dice in one of its effects (Recover's 1d6 heal, Growth's 1d4 bonus) grow with the user's level the same
 * way damage dice do ("changes to 2d6 at level 5", the move's `scaling` text) -- only when they ARE the move's own dice
 * (the first in its text, or a text with none), so a side effect with dice of its own keeps them. */
function _scaleEffectDice(effect, moveRow, level) {
  const dice = typeof effect?.amount?.dice === 'string' ? effect.amount.dice.trim() : '';
  if (!/^\d+d\d+$/i.test(dice) || !moveRow?.scaling) return effect;
  const own = String(moveRow.description || '').match(/\d+d\d+/i)?.[0];
  if (own && own.toLowerCase() !== dice.toLowerCase()) return effect;
  const scaled = scaledDiceAtLevel(dice, moveRow.scaling, Number(level) || 1);
  return scaled !== dice ? { ...effect, amount: { ...effect.amount, dice: scaled } } : effect;
}

/** "No effect (×0) ..." when `moveName` deals damage and `targetId` is immune to it by type (the server's own multiplier,
 * abilities included), else ''. A move with no damage (Thunder Wave) isn't asked: whether its status lands is the move's. */
async function _typeImmuneTo(attackerId, targetId, moveName, computedData) {
  if (!targetId || !computedData?.damageDice) return '';
  const attacker = session?.participants?.[attackerId];
  const row = findMoveRow(moveName);
  if (!attacker || !row) return '';
  const moveType = moveAbilityMods(attacker, row).type || row.type || '';
  try {
    const res = await CombatAPI.typePreview(attackerId, targetId, moveType, moveName);
    return res?.data?.multiplier === 0 ? `No effect (×0) -- immune to ${moveType} moves, so these are left unticked` : '';
  } catch { return ''; }
}

/** The facts the move effects that used to be `special` are decided by (move-effects.js evaluateEffect): the user's level,
 * whether the target is smaller (Flavor Savor), completely surrounded (Beat Up), the move being reacted to (Hover, Crafty
 * Shield), whether this move was used on the user's last turn too (Petal Dance), a roll asked of whoever makes it
 * (Chronoflame's d4, on the target's owner's screen) and a contested roll (Parry). Only what `mine` needs is worked out. */
async function _effectFacts({ attackerId, attacker, target, moveName, mine, ctx }) {
  const kinds = new Set(mine.map(e => e.when?.type));
  const facts = { attackerLevel: Number(attacker?.level) || 0 };
  if (target && attacker) facts.targetSmaller = isSmallerThan(target, attacker);
  if (kinds.has('target_surrounded') && target && ctx.hit) facts.surrounded = _isSurrounded(target.id);
  if (kinds.has('trigger_move_type') || kinds.has('trigger_inflicts_status')) facts.triggerMove = _reactedToMove(attackerId);
  if (kinds.has('repeat_from_last_turn')) facts.repeatedFromLastTurn = _usedOnLastTurn(attackerId, moveName);
  const rolls = new Map();
  for (const e of mine.filter(x => x.when?.type === 'roll')) {
    if (e.when.requires === 'hit' && !ctx.hit) continue;
    const roller = e.when.by === 'target' ? target : attacker;
    if (!roller) continue;
    const dice = e.when.dice || '1d20';
    const r = await _askOwnerOf(roller, 'roll', {
      dice, moveName, description: `${moveName}: ${roller.name} rolls ${dice}${e.note ? ` -- ${e.note}` : ''}.`,
    }, `${roller.name}'s ${dice} for ${moveName}`);
    if (Number.isFinite(r)) rolls.set(e, r);
  }
  facts.rollFor = (e) => rolls.get(e);
  const contested = mine.find(x => x.when?.type === 'contested');
  if (contested) facts.contest = await _contestedRoll(attackerId, moveName, contested.when);
  return facts;
}

/** Beat Up: every square around the target's footprint is taken -- by another creature in the battle, a map object, or
 * the map's edge. null when the target isn't on the map. */
function _isSurrounded(targetId) {
  const board = session?.board || {};
  const tokens = board.tokens || {};
  const t = tokens[targetId];
  if (!t) return null;
  const cols = board.grid?.cols ?? Infinity;
  const rows = board.grid?.rows ?? Infinity;
  const n = footprintForSize(session.participants?.[targetId]?.size);
  const taken = new Set();
  for (const [id, tok] of Object.entries(tokens)) {
    const p = session.participants?.[id];
    if (id === targetId || !p || p.status !== 'participating') continue;
    const m = footprintForSize(p.size);
    for (let dc = 0; dc < m; dc++) for (let dr = 0; dr < m; dr++) taken.add(`${tok.col + dc},${tok.row + dr}`);
  }
  for (const o of board.objects || []) {
    for (let dc = 0; dc < (o.w || 1); dc++) for (let dr = 0; dr < (o.h || 1); dr++) taken.add(`${o.col + dc},${o.row + dr}`);
  }
  for (let c = t.col - 1; c <= t.col + n; c++) {
    for (let r = t.row - 1; r <= t.row + n; r++) {
      const inside = c >= t.col && c < t.col + n && r >= t.row && r < t.row + n;
      if (inside || c < 0 || r < 0 || c >= cols || r >= rows) continue;
      if (!taken.has(`${c},${r}`)) return false;
    }
  }
  return true;
}

/** The move `reactorId` is reacting to right now (the open reaction window's): {name, type, inflictsStatus}, or null. */
function _reactedToMove(reactorId) {
  const pr = session?.pendingReaction;
  if (!pr?.moveName || (session.reactingParticipantId && session.reactingParticipantId !== reactorId)) return null;
  const row = findMoveRow(pr.moveName);
  const attacker = session.participants?.[pr.attackerId];
  const type = (attacker && row ? moveAbilityMods(attacker, row).type : null) || row?.type || '';
  const inflictsStatus = moveEffectsFor(pr.moveName).some(e => e.kind === 'condition' && e.target !== 'self'
    && Object.prototype.hasOwnProperty.call(CONDITION_RULES, e.apply));
  return { name: pr.moveName, type, inflictsStatus };
}

/** Petal Dance: `moveName` was used by `id` in the round before this one -- on its last turn. */
function _usedOnLastTurn(id, moveName) {
  const round = Number(session?.round) || 0;
  return (session?.log || []).some(e => e.type === 'move-used' && e.actorId === id && e.move === moveName && e.round === round - 1);
}

/** Parry: a contested STR/DEX roll, the reactor's against the attacker's (each adds its better of STR and DEX), the
 * attacker's asked on its owner's screen. A natural `naturalWin`+ always wins. {won} or null when a roll wasn't given. */
async function _contestedRoll(reactorId, moveName, w) {
  const reactor = session?.participants?.[reactorId];
  const pr = session?.pendingReaction;
  const opponentId = pr?.attackerId || session?.turnOrder?.[session.turnIndex];
  const opponent = opponentId && opponentId !== reactorId ? session?.participants?.[opponentId] : null;
  if (!reactor || !opponent) return null;
  const best = (p) => {
    const eff = effectiveStats(p);
    return Math.max(...(w.abilities || ['STR', 'DEX']).map(a => {
      const k = a.toLowerCase();
      return eff[`${k}Mod`] ?? Math.floor(((eff[k] ?? 10) - 10) / 2);
    }));
  };
  const mine = best(reactor);
  const theirs = best(opponent);
  const own = await promptValueRoll({ dice: '1d20', moveName,
    description: `${moveName}: ${reactor.name}'s contested roll -- type the d20 (${mine >= 0 ? '+' : ''}${mine} is added). A natural ${w.naturalWin || 19}+ always wins.` });
  if (!Number.isFinite(own)) return null;
  const opp = await _askOwnerOf(opponent, 'roll', { dice: '1d20', moveName,
    description: `${opponent.name} contests ${reactor.name}'s ${moveName} -- type the d20 (${theirs >= 0 ? '+' : ''}${theirs} is added).` },
  `${opponent.name}'s roll against ${moveName}`);
  if (!Number.isFinite(opp)) return null;
  const won = own >= (w.naturalWin || 19) || own + mine > opp + theirs;
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: opponent.id, targetName: opponent.name,
    text: `${reactor.name}'s ${moveName}: ${own + mine} (d20 ${own}) against ${opponent.name}'s ${opp + theirs} -- ${won ? 'it works' : 'it fails'}`,
  }).catch(() => {});
  return { won };
}

const _pureWatersSaid = new Set(); // one log line per use, however many targets it hit

/** The user's own effects that come off the creature hit -- none of them when a Double Team image took the hit (the user's
 * call, 2026-12-28): a drain or recoil off the damage, a stolen buff, the sludge / ice left around the target. */
const _NEEDS_REAL_HIT = new Set(['heal', 'recoil', 'steal_buff', 'set_terrain']);

/** `targeted`: a move aimed at this one creature whose image hasn't been asked about yet (no damage to ask it off) -- the
 * target's Double Team image may take what would land on it. */
async function _offerMoveEffects({ attackerId, targetId = null, moveName, computedData, ctx, includeSelf = true, targeted = false }) {
  // Protect, Endure, King's Shield...: after the first use this battle the move only works on a d20 roll.
  const repeatRule = moveFlagsFor(moveName).repeatUse;
  const repeat = repeatRule ? await _repeatUseCheck(attackerId, moveName, repeatRule) : 'ok';
  if (repeat === 'fail') return;
  // Pure Waters: another creature's damaging water move within 50ft of the holder loses its secondary effects.
  const user = session?.participants?.[attackerId];
  const userRow = findMoveRow(moveName);
  const pure = user && userRow && moveEffectsFor(moveName).length
    ? secondaryEffectsSuppressed(user, moveAbilityMods(user, userRow).type, !!computedData?.damageDice) : null;
  if (pure) {
    const key = `${attackerId}:${moveName}:${session?.round}:${session?.turnIndex}`;
    if (!_pureWatersSaid.has(key)) {
      _pureWatersSaid.add(key);
      CombatAPI.logEvent({ type: 'ability', actorId: attackerId, actorName: user.name, move: moveName,
        text: `${pure}: ${user.name}'s ${moveName} has no secondary effects` }).catch(() => {});
    }
    return;
  }
  // Weather variants (Surface Glide's "if raining, all surfaces are water", Shore Up's "doubled in a Sandstorm") are
  // resolved against the weather the user stands in, once, as the effects are offered.
  const userWeathers = weathersAffecting(session, attackerId);
  // Thermal Shock: an effect with `env` only happens in that environment ('hot' / 'cold' / 'temperate').
  const envKind = _environmentKind(session);
  const attacker = session?.participants?.[attackerId];
  const moveRow = findMoveRow(moveName);
  const effects = moveEffectsFor(moveName).map(e => _scaleEffectDice(applyWeatherVariants(e, userWeathers), moveRow, attacker?.level))
    // (set_environment's own `env` is the environment it makes -- not a condition: Chill, Superheat and Stormwind were
    // dropped here and did nothing at all unless it was already that cold / hot / windy -- the every-species test, Dec 17)
    .filter(e => e.kind === 'set_environment' || !e.env || e.env.includes(envKind));
  if (!effects.length) return;
  const target = targetId ? session?.participants?.[targetId] : null;
  const dc = computedData?.moveDC ?? 0;
  const mine = effects.filter(e => (e.target === 'self' ? includeSelf : !!target))
    .filter(e => !(ctx.imageTook && _NEEDS_REAL_HIT.has(e.kind)));
  // What the effects that used to be a human's call (`special`) are decided by -- the speed left, the squares around the
  // target, the move being reacted to, a roll asked of whoever makes it (the user's call, 2026-12-15: "everything that
  // can be automatic should be automatic"). See move-effects.js evaluateEffect.
  ctx = { ...ctx, ...(await _effectFacts({ attackerId, attacker, target, moveName, mine, ctx })) };

  // An effect that hangs on a save of another ability than the one made (Spike Protein's CON infection after its DEX
  // save for the damage -- ctx.save.ability, set by the area saves): that save is asked of its own (ctx.otherSaves).
  const saveFor = (effect, c) => {
    const ab = effect.when?.type === 'save_fail' ? effect.when.ability : null;
    if (!ab || !c.save?.ability || ab === c.save.ability) return c.save;
    return c.otherSaves?.[ab] || null;
  };
  const verdictOf = (effect, c) => {
    let verdict = evaluateEffect(effect, { ...c, save: saveFor(effect, c) });
    // A self-inflicted effect that rides on a save (the user's own DC 20 CON save
    // after Devastating Tremors) isn't rolled anywhere in this flow -- a human's call.
    if (effect.target === 'self' && verdict === 'needs_save') verdict = 'manual';
    return { effect, verdict };
  };
  // "If this reduction in speed causes their speed to be 0" (String Shot, Cotton Spore...): judged after the move's own
  // speed reductions are, with the ones that land added to the target's speed.
  const verdictsFor = (c) => {
    const first = mine.map(effect => (effect.when?.type === 'speed_zero' ? null : verdictOf(effect, c)));
    if (!first.includes(null)) return first;
    const landing = mine.filter((e, i) => first[i]?.verdict === 'yes' && e.kind === 'stat' && e.stat === 'speed' && e.target !== 'self'
      && typeof e.amount === 'number' && e.amount < 0);
    const after = target ? speedAfter(target, landing.map(e => ({ kind: 'stat', stat: 'speed', amount: e.amount }))) : null;
    return mine.map((effect, i) => first[i] || verdictOf(effect, { ...c, speedAfter: after, speedReduced: landing.length > 0 }));
  };

  let verdicts = verdictsFor(ctx);
  const waiting = target ? verdicts.find(v => v.verdict === 'needs_save') : null;
  if (waiting) {
    const outcome = await confirmSecondarySave(target, target.name, {
      dc, ability: waiting.effect.when.ability || null, title: 'Saving Throw', moveUser: attacker, vsCondition: _saveVsCondition(moveName),
    });
    // Closing without declaring counts as no save result: nothing that hinges on one is offered.
    const made = outcome ? { passed: outcome.passed, failBy: outcome.failBy ?? null, saveRoll: outcome.saveRoll ?? null } : { passed: true, failBy: null };
    ctx = ctx.save
      ? { ...ctx, otherSaves: { ...(ctx.otherSaves || {}), [waiting.effect.when.ability]: made } }
      : { ...ctx, save: made };
    if (outcome) {
      const attackerName = attacker?.name || '?';
      CombatAPI.logEvent({
        type: 'save', actorId: attackerId, actorName: attackerName, targetId, targetName: target.name,
        text: `${target.name} ${outcome.passed ? 'succeeded' : 'failed'} the saving throw against ${attackerName}'s ${moveName}${_saveRollNote(outcome)}`,
      }).catch(() => {});
    }
    verdicts = verdictsFor(ctx);
  }

  let offer = verdicts.filter(v => v.verdict === 'yes' || v.verdict === 'manual');
  // (a one-hit knockout asks once its own d20 made it -- _handleFaintOnRoll)
  if (targeted && offer.some(v => v.effect.target !== 'self' && v.effect.kind !== 'faint_on_roll')
    && await _imageTakesMove(attackerId, targetId, moveName)) {
    offer = offer.filter(v => v.effect.target === 'self' && !_NEEDS_REAL_HIT.has(v.effect.kind));
  }
  if (!offer.length) return;
  const sections = [];
  const selfEntries = offer.filter(v => v.effect.target === 'self');
  const targetEntries = offer.filter(v => v.effect.target !== 'self');
  if (selfEntries.length) sections.push({ targetId: attackerId, targetName: `${attacker?.name || 'User'} (the user)`, entries: selfEntries });
  if (targetEntries.length) {
    // A damaging move the target is immune to by type (Discharge on a Ground type, ×0): its riders come unticked -- the
    // hit did nothing, so neither should its paralysis (a 3v3 simulation, 2026-12-15). Still the human's call to tick.
    const immune = await _typeImmuneTo(attackerId, targetId, moveName, computedData);
    sections.push({ targetId, targetName: target?.name || '?', note: immune || '',
      entries: immune ? targetEntries.map(v => ({ ...v, off: true })) : targetEntries });
  }

  const picks = await showEffectsPopup({ title: `${moveName} — effects`, sections });
  if (!picks || !picks.length) return;
  // Applied: the move happened -- paid for now (move-commit.js), even when an effect turns out to change nothing (Heal
  // Bell with nobody to cure, Haze with no stat changes) or the target shrugs it off. Those used to cost nothing at all:
  // no VP, no action, no "used" line (a 3v3 simulation, 2026-12-15). A no-op once the move is paid.
  commitMove();
  for (const pick of picks) {
    let effect = pick.effect;
    if (effect.kind === 'reroll_damage') {
      // Not a status -- a one-shot correction against a damage entry that
      // already happened. pick.targetId here is whoever the save_fail
      // resolved against (Attract's attacker); attackerId (closure) is
      // Attract's own caster, the one whose HP gets refunded.
      await _handleRerollDamage({ reactorId: attackerId, attackerId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'undo_crit_damage') {
      // Lucky Chant -- not gated by a save at all (see _handleUndoCritDamage's
      // own docstring for why it needs no attackerId passed in here, unlike
      // reroll_damage just above). attackerId (closure) is the reactor
      // themselves, using the move -- same self-only-reaction convention as
      // block_attack/damage_multiplier.
      await _handleUndoCritDamage({ reactorId: attackerId, moveName });
      continue;
    }
    if (effect.kind === 'negate_damage') {
      // Spiky Shield's own "ignore damage" half -- same no-attackerId-needed
      // reasoning as undo_crit_damage above.
      await _handleNegateDamage({ reactorId: attackerId, moveName, vpHalf: repeat === 'vp_half' });
      continue;
    }
    if (effect.kind === 'cancel_switch') {
      // Block -- stops the switch-out the open `switch_out` window is holding.
      try {
        await CombatAPI.cancelPendingSwitch(attackerId);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Block' });
      }
      continue;
    }
    if (effect.kind === 'switch_out') {
      // Baton Pass, and U-turn / Volt Switch's "your trainer switches you out": the bench picker, then the server swap.
      openSwitchPopup({ pass: !!effect.pass, move: moveName, ..._switchArgsFor(attackerId) }); // the move is what allows a switch on the Pokemon's own turn
      continue;
    }
    if (effect.kind === 'faint_pass_heal') {
      // Lunar Dance / Healing Wish -- the user has fainted (the self_faint tag set its HP); the trainer's NEXT Pokemon out is healed.
      try {
        await CombatAPI.queueSwitchHeal(attackerId, effect.mode);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
        continue;
      }
      openSwitchPopup({ pass: false, move: moveName, ..._switchArgsFor(attackerId) });
      continue;
    }
    if (effect.kind === 'recoil') {
      // Volt Tackle, Brave Bird, Head Smash, ... -- typeless self-damage, a fraction of what the hit did.
      await _handleRecoil({ casterId: attackerId, effect, moveName, ctx, computedData });
      continue;
    }
    if (effect.kind === 'self_faint') {
      // Self-Destruct, Memento, Final Gambit: "you faint" / "drop to 0 hit points" once the move is done.
      const self = session?.participants?.[attackerId];
      if (self && self.currentHP > 0) {
        try {
          await CombatAPI.updateStats(attackerId, { currentHP: 0 });
          CombatAPI.logEvent({ type: 'faint', actorId: attackerId, actorName: self.name, text: `${self.name} faints after using ${moveName}` }).catch(() => {});
        } catch (err) {
          showCombatAlert(err.message, { title: 'Error' });
        }
      }
      continue;
    }
    if (effect.kind === 'hp_fraction_loss') {
      // Nature's Madness: "the target loses half their current HP (minimum of 1 damage)".
      const t = session?.participants?.[pick.targetId];
      if (t && t.currentHP > 0) {
        const lost = Math.max(effect.min || 1, Math.floor(t.currentHP * (effect.fraction || 0.5)));
        try {
          await CombatAPI.updateStats(pick.targetId, { currentHP: t.currentHP - lost });
          CombatAPI.logEvent({ type: 'damage', actorId: attackerId, actorName: session.participants[attackerId]?.name, targetId: t.id, targetName: t.name,
            amount: lost, move: moveName, text: `${t.name} loses ${lost} HP (half its current HP) -- ${moveName}` }).catch(() => {});
        } catch (err) {
          showCombatAlert(err.message, { title: 'Error' });
        }
      }
      continue;
    }
    if (effect.kind === 'hp_equalize') {
      // Endeavor / Pain Split -- sets HP from the caster's and the target's current values.
      await _handleHpEqualize({ casterId: attackerId, targetId: pick.targetId, effect, moveName });
      continue;
    }
    if (effect.kind === 'consume_item') {
      // Fling -- the caster's thrown item is gone. attackerId (closure) is the caster.
      await _moveItem('consume', { userId: attackerId, moveName });
      continue;
    }
    if (effect.kind === 'give_item' || effect.kind === 'gild_item') { // Bestow, Golden Touch
      await _moveItem(effect.kind === 'give_item' ? 'give' : 'gild', { userId: attackerId, targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'recycle_item') {
      await CombatAPI.recycleItem(attackerId).catch(err => showCombatAlert(err.message, { title: moveName }));
      continue;
    }
    if (effect.kind === 'quash') {
      // Quash -- pick.targetId is the creature that failed the save.
      try {
        await CombatAPI.quash(pick.targetId);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Quash' });
      }
      continue;
    }
    if (effect.kind === 'secondary_damage') {
      // Spud Bomb -- on a failed CON save, the target takes an equal amount of a second damage type.
      const amount = Number.isFinite(ctx?.rawDamage) ? ctx.rawDamage : null;
      if (amount === null) {
        showCombatAlert(`Couldn't find the damage from the hit -- deal ${moveName}'s second-type damage by hand.`, { title: moveName });
        continue;
      }
      try {
        await CombatAPI.applyDamage(attackerId, pick.targetId, amount, effect.damageType || '', attacker?.name || '', moveName);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'counter_attack') {
      // Revenge -- an attack roll back at whoever just hit the reactor, dealing the damage they took on a hit.
      await _handleCounterAttack({ reactorId: attackerId, effect, moveName, computedData });
      continue;
    }
    if (effect.kind === 'reduce_damage') {
      // Mirror Coat -- reduces the hit the reactor just took; if that wipes it out, an attack back at the attacker.
      await _handleReduceDamage({ reactorId: attackerId, effect, moveName, computedData });
      continue;
    }
    if (effect.kind === 'extra_turn') {
      // Tragic Hero -- the ally this window is about (the anchor) takes the floor once the caster ends the reaction.
      const anchorId = session?.pendingReaction?.anchorId;
      if (!anchorId) {
        showCombatAlert(`${moveName} needs a live reaction window to know who to grant the turn to.`, { title: moveName });
        continue;
      }
      try {
        await CombatAPI.grantExtraTurn(attackerId, anchorId, moveName);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'deal_damage') {
      // Spiky Shield's own "...dealing grass damage instead" half -- a flat
      // guaranteed counter-hit, same no-attackerId-needed reasoning as the
      // other log-reading handlers above.
      await _handleDealDamageToAttacker({ reactorId: attackerId, effect, moveName });
      continue;
    }
    if (effect.kind === 'redirect_avoided_damage') {
      // Nature's Embrace -- discounts a vulnerability hit's own "extra" and
      // (on a hit) redirects it into a fresh ranged attack against a freely
      // chosen target. attackerId (closure) is the reactor themselves.
      await _handleRedirectAvoidedDamage({ reactorId: attackerId, moveName });
      continue;
    }
    if (effect.kind === 'retype_damage') {
      // Electrify -- retroactively recomputes the reactor's own most recent
      // hit as if it had been effect.newType all along. attackerId (closure)
      // is the reactor themselves.
      await _handleRetypeDamage({ reactorId: attackerId, newType: effect.newType, moveName });
      continue;
    }
    if (effect.kind === 'steal_buff') {
      // Spectral Surge/Snatch -- blocks the caster's own stat buff (fired
      // from a 'beneficial' window, see _handleEffectsOnly) and reapplies
      // it to the reactor instead. attackerId (closure) is the reactor
      // themselves.
      await _handleStealBuff({ reactorId: attackerId, moveName });
      continue;
    }
    if (effect.kind === 'drain_attacker_vp') {
      // Grudge/Spite -- pick.targetId is the original attacker (resolved by
      // _handleEffectsOnly's own pendingReaction-anchored auto-targeting,
      // same as Encore/Torment). attackerId (closure) is the reactor
      // themselves, using the move.
      await _handleDrainAttackerVp({
        reactorId: attackerId, originalAttackerId: pick.targetId, moveName, dc,
        dice: effect.dice, vpCostFromLog: !!effect.vpCostFromLog,
        healPool: effect.healPool, healFraction: effect.healFraction, requireZeroHp: !!effect.requireZeroHp,
        ability: effect.ability || 'WIS', vpCostMultiplierDice: effect.vpCostMultiplierDice || null, healRepeatMin: effect.healRepeatMin || null,
        // The attacker's save, when the move's own save step already asked it of this very creature (Spite's "pick who
        // saves" first): not asked a second time (playtest 2026-11-12, it was)
        save: ctx?.save && pick.targetId === targetId ? ctx.save : null,
        // Grudge's own damage step (damage_vp: its level-scaled dice, into the VP) already drained it -- only the healing
        // is left; it was drained twice before (the every-species test, Dec 17)
        alreadyDrained: moveCategoriesFor(moveName).includes('damage_vp') && pick.targetId === targetId && Number.isFinite(ctx?.damageDealt) ? ctx.damageDealt : null,
      });
      continue;
    }
    if (effect.kind === 'steal_item') {
      // Covet/Thief -- a normal attack-flow effect (unlike every other
      // handler above), so pick.targetId here is the real target, same as
      // any other on-hit/save-gated effect.
      await _moveItem('steal', { userId: attackerId, targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'disable_sound_moves') {
      await _handleDisableSoundMoves({ targetId: pick.targetId, moveName, sourceId: attackerId, sourceName: attacker?.name, dc });
      continue;
    }
    if (effect.kind === 'ability_swap') {
      await _handleAbilitySwap({ mode: effect.mode, attackerId, targetId: pick.targetId, moveName, ends: pick.ends, dc, replacement: effect.replacement });
      continue;
    }
    if (effect.kind === 'faint_on_roll') {
      // Guillotine/Horn Drill/Explosion -- `ctx` is shared across every target of one use, so
      // the single d20 is only asked for once.
      await _handleFaintOnRoll({ attackerId, targetId: pick.targetId, moveName, effect, ctx, targeted });
      continue;
    }
    if (effect.kind === 'drop_item') {
      // Knock Off -- pick.targetId is the real target, same convention.
      await _moveItem('drop', { userId: attackerId, targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'swap_item') {
      // Switcheroo/Trick -- attackerId (closure) is the caster, pick.targetId the real target.
      await _moveItem('swap', { userId: attackerId, targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'ground_target') {
      await _handleGroundTarget({ casterId: attackerId, targetId: pick.targetId, effect, moveName });
      continue;
    }
    if (effect.kind === 'set_altitude') {
      // Skyward Soar: "you're now 60ft. up in the air".
      try {
        await CombatAPI.setTokenAltitude(pick.targetId, effect.z || 0);
      } catch (err) {
        showCombatAlert(err.message, { title: moveName });
      }
      continue;
    }
    if (effect.kind === 'push') {
      // Strength, Roar, Lava Cannon, Circle Throw, ... -- the caster moves the TARGET's token (forced movement: no movement spent,
      // no Pursuit window; a hazard on the landing tile still counts).
      await _handlePush({ casterId: attackerId, targetId: pick.targetId, effect, moveName });
      continue;
    }
    if (effect.kind === 'reposition_near') {
      // Strafe/Pasta Portal -- attackerId (closure) is always the mover;
      // `effect.anchor` picks whose position the radius is measured from
      // (closure's own targetId for Strafe's "near the target", attackerId
      // itself for Pasta Portal's "near where I currently stand").
      const anchorId = effect.anchor === 'target' ? targetId : attackerId;
      // U-turn/Volt Switch: "half your movement speed" instead of a fixed distance.
      const fastest = maxSpeed(session?.participants?.[attackerId]);
      const maxFt = effect.maxFtFractionOfSpeed ? Math.floor((fastest || 0) * effect.maxFtFractionOfSpeed) : effect.maxFt;
      if (!maxFt) {
        showCombatAlert(`Couldn't work out how far ${moveName} lets you move (no speed on record) -- reposition by hand.`, { title: moveName });
        continue;
      }
      await _handleRepositionNear({ moverId: attackerId, anchorId, maxFt, moveName });
      continue;
    }
    if (effect.kind === 'teleport_swap') {
      // Ally Switch -- swaps the caster's and the chosen ally's current
      // board positions. attackerId (closure) is the caster.
      await _handleTeleportSwap({ casterId: attackerId, targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'disable_move') {
      // Disable -- pick.targetId is the real target (this effect has no
      // target:'self', same convention as steal_item above).
      await _handleDisableMove({ targetId: pick.targetId, moveName, ends: pick.ends, sourceId: attackerId, sourceName: attacker?.name, dc });
      continue;
    }
    if (effect.kind === 'disable_overlapping_moves') {
      // Imprison -- attackerId (closure) is the caster, pick.targetId the real target.
      await _handleDisableOverlappingMoves({ attackerId, targetId: pick.targetId, moveName, ends: pick.ends, dc });
      continue;
    }
    if (effect.kind === 'disable_last_used_move') {
      // Oblivion Ink -- attackerId (closure) is the caster, pick.targetId the real target.
      await _handleDisableLastUsedMove({ attackerId, targetId: pick.targetId, moveName, ends: pick.ends, dc });
      continue;
    }
    if (effect.kind === 'clear_field') {
      // Defog's own "sweeps away ... any area of effect moves still active"
      // -- this app models weather/terrain as a single freeform {name,
      // effect} pair each (not a stack of named effects), so "clear every
      // active field effect" is just clearing both straight to null. Not a
      // status, no target -- weather/terrain are shared session fields, not
      // per-participant, so this ignores targetId entirely.
      try {
        await CombatAPI.setWeather('', '');
        await CombatAPI.setTerrain('', '');
        await CombatAPI.clearTerrainZones(); // also clears the weather zones
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'set_weather') {
      // Sunny Day / Rain Dance / Sandstorm / Hail -- sets the shared weather, over a marked area or the whole map
      // like a terrain move. Hail/Sandstorm's damage is server-side (routes_combat.py's _apply_weather_damage) and
      // reads the caster's level, passed here. attackerId (closure) is the caster.
      const caster = session?.participants?.[attackerId];
      try {
        const rangeText = String((findMoveRow(moveName) || {}).range || '');
        const area = await pickTerrainArea({
          session, casterId: attackerId, title: effect.name || moveName, kind: weatherKindOf({ name: effect.name || moveName }),
          radiusFt: radiusFtFromRange(rangeText),
          // "Self, 50ft" is around the caster; "centered on a point in range" is placed by the caster instead.
          centeredOnCaster: /\bself\b/i.test(rangeText),
          maxCenterFt: /\bself\b/i.test(rangeText) ? null : pointPlacementFt(rangeText), // Hail's centre within 100ft
          allowCancel: true, // changed their mind: nothing has happened yet, so nothing is spent
        });
        if (!area) continue;
        await CombatAPI.setWeather(effect.name || moveName, effect.description || '', {
          rounds: effect.rounds, sourceId: attackerId, sourceName: caster?.name, casterLevel: caster?.level,
          concentration: effect.concentration ? '1' : '', cells: area.cells, moveName, // whose concentration holds it up
        });
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'set_environment') {
      // Chill / Superheat / Stormwind -- the whole map turns cold / hot / windy.
      const caster = session?.participants?.[attackerId];
      try {
        await CombatAPI.setEnvironment(effect.name || moveName, effect.env, { rounds: effect.rounds || '', sourceId: attackerId, sourceName: caster?.name || '' });
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'force_switch') {
      await _handleForceSwitch({ casterId: attackerId, targetId: pick.targetId, effect, moveName });
      continue;
    }
    if (effect.kind === 'sleep_pool') {
      await _handleSleepPool({ casterId: attackerId, effect, moveName });
      continue;
    }
    if (effect.kind === 'trick_room') {
      // Trick Room -- the server flips the initiative order at the start of the next round (used again, it flips back).
      try {
        await CombatAPI.trickRoom();
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'set_terrain') {
      // Electric/Grassy/Misty/Psychic Terrain -- sets the shared session terrain (like Defog's
      // clear_field, not a status and no target), scheduled to expire after `effect.rounds`.
      // Grassy Terrain's heal dice are scaled to the caster's level here, once, and stored on the
      // terrain for _promptTurnHeals to roll at each creature's turn end. attackerId (closure) is the caster.
      const caster = session?.participants?.[attackerId];
      try {
        // Where does it go? The caster marks tiles on the map (pre-filled with the move's own radius around
        // them) or takes the whole map; only creatures standing on marked tiles are affected.
        const moveRow = findMoveRow(moveName) || {};
        const area = await pickTerrainArea({
          session, casterId: attackerId, title: effect.name || moveName, kind: zoneKind({ name: effect.name || moveName, rule: effect.rule }),
          // The move's own radius wins over parsing its range text ("60ft." is Spikes' reach, not its 15ft radius);
          // `center: 'point'` moves are placed by the caster, the rest are centered on them.
          radiusFt: effect.radiusFt ?? radiusFtFromRange(moveRow.range),
          centeredOnCaster: effect.center !== 'point',
          // ...and dropped within the move's range (Smog's centre within 30ft -- before, it could go anywhere)
          maxCenterFt: effect.center === 'point' ? pointPlacementFt(moveRow.range) : null,
          allowCancel: true, // changed their mind: nothing has happened yet, so nothing is spent
        });
        if (!area) continue;
        // What the zone does for whoever stands on it (routes_combat.py's _ZONE_PROPS), resolved at the caster's level now.
        const props = {};
        if (effect.rule) props.rule = effect.rule;
        if (effect.difficult) props.difficult = true;
        if (effect.concentration) props.concentration = true;
        if (effect.untilSourceTurn) props.untilSourceTurn = true;
        if (effect.height !== undefined) props.height = effect.height; // ft above the ground the zone reaches (0 = the floor only)
        if (effect.critTiers) props.critReduction = tierAt(effect.critTiers, caster?.level);
        if (effect.hazard) {
          const h = effect.hazard;
          props.hazard = {
            damageType: h.damageType, ability: h.ability, dice: tierAt(h.diceTiers, caster?.level) || h.dice,
            flat: h.addMove && caster ? bestMoveStatModifier(moveRow, caster) : 0, dc,
            // Uproar hits at the START of a turn only and never its caster -- the server reads these two off the zone.
            ...(h.only ? { only: h.only } : {}), ...(h.excludeSource ? { excludeSource: true } : {}),
            // Quicksand Trap / Poison Gas / Smog: what a failed save inflicts, and how a pass changes the damage.
            ...(h.onSave ? { onSave: h.onSave } : {}), ...(h.condition ? { condition: h.condition } : {}),
          };
          if (!props.hazard.dice) { delete props.hazard.dice; props.hazard.flat = 0; }
          else {
            // The caster rolls the zone's damage once, now, with the same bonus the move's damage step would add (STAB,
            // MOVE, the trainer's...) -- everyone it hits later takes that same total, before their own resistances.
            const bonus = Number.isFinite(computedData?.damageBonus) ? computedData.damageBonus : props.hazard.flat;
            const rolled = await promptDamageRoll({
              dice: props.hazard.dice, moveModBonus: bonus, moveName, damageType: h.damageType,
              bonusSource: String(computedData?.damageBreakdown || '').replace(/^\(|\)$/g, '') || 'MOVE',
              description: `${moveName}: roll the damage now -- every creature it hits takes this total. (Closing this cancels the move.)`,
            });
            if (rolled === null) continue; // closed: the move is called off -- no zone, nothing spent
            props.hazard.rolled = Math.max(0, rolled);
          }
        }
        await CombatAPI.setTerrain(effect.name || moveName, effect.description || '', {
          rounds: effect.rounds, healDice: terrainHealDice(effect, caster?.level), sourceId: attackerId, sourceName: caster?.name,
          cells: area.cells, props: Object.keys(props).length ? props : undefined, moveName, // whose concentration holds it up
        });
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'block_attack') {
      // Not a status either -- a one-shot signal to the ATTACKER's own
      // client (mid waitForReactionWindow) that this attack is blocked
      // entirely (Protect, King's Shield, ...). attackerId (closure) is
      // the reactor themselves, using the move -- same as any other
      // self-only reaction effect.
      try {
        if (repeat === 'vp_half') await CombatAPI.applyReactionDamageMultiplier(attackerId, 0.5, 'vp'); // a 16-19 on a repeat use
        else await CombatAPI.blockPendingAttack(attackerId, moveName);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'damage_multiplier') {
      // Same shape as block_attack (a one-shot signal to the ATTACKER's own
      // client mid waitForReactionWindow), just scaling the damage that
      // still lands instead of cancelling it outright (Wide Guard).
      // attackerId (closure) is the reactor themselves, same convention.
      try {
        await CombatAPI.applyReactionDamageMultiplier(attackerId, effect.multiplier);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'prevent_faint') {
      // Not a status -- a retroactive HP correction against damage that
      // already landed (Endure's own 'damaged' family reaction, unlike
      // block_attack's 'targeted' one -- there's no attack left to
      // cancel here, only its outcome). pick.targetId is the reactor
      // themselves (target: self).
      await _handlePreventFaint({ targetId: pick.targetId, moveName });
      continue;
    }
    if (effect.kind === 'stat_transfer') {
      // Not a status -- a one-shot bulk operation against whatever's
      // already active on one or two participants right now (see
      // _handleStatTransfer's own docstring). pick.targetId here (NOT the
      // closure's own targetId) -- it resolves to attackerId for a
      // target:'self' effect (Haze's own self-hit) and to the real target
      // otherwise, so a single-participant mode (dispel/dispel_all/copy/
      // steal) always operates on whoever this specific effect actually
      // means, self included. 'swap'/'swap_value' still reach both sides
      // regardless, since they read attackerId from the closure too.
      // field/ends/dc only matter for 'swap_value' (Guard/Power/Speed Swap);
      // names only for 'cure_named' (Refresh) -- harmless no-ops otherwise.
      await _handleStatTransfer({ mode: effect.mode, attackerId, targetId: pick.targetId, moveName, field: effect.field, ends: pick.ends, dc, names: effect.names });
      continue;
    }
    if (effect.kind === 'heal' && !effect.repeat) {
      // Not a status -- an immediate HP/VP change. pick.targetId is whoever
      // gets healed (attackerId itself for a target:self effect, see the
      // section-building above); ctx.damageDealt only matters for a
      // fractionOfDamage amount (drain moves). A `repeat` heal (Aqua
      // Ring/Ingrain's heal-over-time) is the one exception -- that DOES
      // need to persist as a real status, so it falls through to the same
      // buildStatusSpec/apply-status path below instead of being
      // intercepted here; combat-wip.js's _promptTurnHeals re-triggers it
      // at each of its own turn boundaries from then on.
      await _handleApplyHeal({
        targetId: pick.targetId, effect, moveName,
        casterId: attackerId, casterName: attacker?.name,
        // Deliberately NOT computedData.damageBonus -- that bakes in STAB/Ace
        // Trainer/Type Master/held-item bonuses a heal's "+MOVE" text was
        // never talking about. See bestMoveStatModifier's own docstring.
        moveModBonus: effect.amount?.moveMod && attacker
          ? bestMoveStatModifier(findMoveRow(moveName) || {}, attacker) * (effect.amount.moveModMultiplier || 1)
          : 0,
        damageDealt: ctx.damageDealt,
        casterLevel: attacker?.level,
      });
      continue;
    }
    if (effect.against) {
      // Study's "advantage on attack rolls against THAT target": held by the caster, scoped to
      // the picked target's id (see attackRollContext's `against`).
      const spec = buildStatusSpec(effect, { sourceId: attackerId, sourceName: attacker?.name, moveName, dc, ends: pick.ends });
      spec.against = pick.targetId;
      try {
        await CombatAPI.applyStatus(attackerId, spec);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.kind === 'heal' && effect.repeat && effect.target !== 'self') {
      // Wish's own "at the end of YOUR next turn, heal a target in range" --
      // the repeat-heal machinery (_promptTurnHeals/_applyRecurringHeal)
      // always fires at the STATUS HOLDER's own turn boundary, so the
      // status has to be held by the CASTER (attackerId) to fire at the
      // caster's own next turn end rather than the healed target's, with a
      // separate healTargetId saying who actually receives it. Every other
      // repeat heal (Aqua Ring, Ingrain) is self-only (target:'self',
      // caught by the branch above instead), so holder and recipient were
      // always the same participant until this.
      const spec = buildStatusSpec(effect, { sourceId: attackerId, sourceName: attacker?.name, moveName, dc, ends: pick.ends });
      spec.healTargetId = pick.targetId;
      try {
        await CombatAPI.applyStatus(attackerId, spec);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
      continue;
    }
    if (effect.value && typeof effect.value === 'object' && effect.value.dice) {
      // Harden's own "reduce incoming damage by 1d4 + MOVE" -- the damage-
      // reduction AMOUNT itself has to be rolled once at apply time (no
      // digital dice anywhere in this app), carried as a condition's own
      // `value` rather than a `heal`/`drain_attacker_vp` immediate change,
      // so neither promptHealRoll nor promptDrainRoll fits -- promptValueRoll
      // is the bare-number sibling. Same "mutate a clone, fall through"
      // shape every other dynamic-value resolution here already uses.
      const moveModBonus = effect.value.moveMod && attacker ? bestMoveStatModifier(findMoveRow(moveName) || {}, attacker) : 0;
      const rolled = await promptValueRoll({ dice: effect.value.dice, moveModBonus, moveName });
      if (rolled === null) continue;
      effect = { ...effect, value: rolled };
    }
    if (effect.value && typeof effect.value === 'object' && effect.value.fromPendingReactionMove) {
      // Encore/Torment's own "the move that targeted/hit you" -- the move
      // NAME isn't knowable at authoring time, only at apply time, off the
      // SAME live reaction window that let the reactor act in the first
      // place (session.pendingReaction's own moveName -- see
      // _handleEffectsOnly's own pendingReaction-anchored auto-targeting,
      // which is what made pick.targetId the original attacker to begin
      // with). Resolved here, same "mutate a clone, fall through to the
      // normal apply-status path" shape _resolveSetValue's own caller
      // already uses for Guard Split's avgWithTarget.
      const moveFromWindow = session?.pendingReaction?.moveName;
      if (!moveFromWindow) {
        showCombatAlert(`Couldn't find which move targeted you -- apply ${moveName} by hand.`, { title: moveName });
        continue;
      }
      effect = { ...effect, value: moveFromWindow };
    }
    if (effect.set !== undefined && typeof effect.set === 'object') {
      const resolved = _resolveSetValue(effect.set, attacker, target);
      if (resolved === null) {
        showCombatAlert(`Couldn't resolve ${moveName}'s effect (missing stat data) -- skipped`, { title: 'Error' });
        continue;
      }
      effect = { ...effect, set: resolved };
    }
    if (effect.kind === 'temp_hp' && effect.amount && typeof effect.amount === 'object' && effect.amount.fractionOfMaxHP) {
      // Divine Noodle Form's own "half of your current max HP as temporary
      // bonus HP" -- a different temp_hp amount shape from Acupressure's
      // own flat rolled number (that one's already a concrete number by
      // the time it's offered, from a dice-table choice): this resolves a
      // {fractionOfMaxHP} sentinel against whoever's about to hold it,
      // same "mutate a clone, fall through to the normal apply-status
      // path" shape `_resolveSetValue`'s own caller just above uses for
      // Guard Split's avgWithTarget.
      const holder = session?.participants?.[pick.targetId];
      if (!Number.isFinite(holder?.maxHP)) {
        showCombatAlert(`Couldn't read max HP for ${moveName} -- apply its temporary HP by hand.`, { title: moveName });
        continue;
      }
      effect = { ...effect, amount: Math.floor(effect.amount.fractionOfMaxHP * holder.maxHP) };
    }
    if (effect.kind === 'stat' && effect.amount && typeof effect.amount === 'object' && effect.amount.rollOnApply) {
      // Close Combat / Twilight Rush: "your AC is reduced by 1d4" -- rolled once now, held as a flat number.
      const rolled = await promptValueRoll({ dice: effect.amount.rollOnApply, moveName,
        description: `${moveName}: roll ${effect.amount.rollOnApply} -- ${effect.amount.sign < 0 ? 'subtracted from' : 'added to'} ${String(effect.stat).replace(/_/g, ' ')}` });
      if (rolled === null) continue;
      effect = { ...effect, amount: (effect.amount.sign < 0 ? -1 : 1) * rolled };
    }
    if (effect.tick) {
      // Leech Seed / Infestation / Fire Spin: a damage tick the server queues at the holder's turn boundary (routes_combat.py's
      // _queue_status_ticks) -- its dice, MOVE bonus and save DC are fixed now, from the caster.
      const t = effect.tick;
      const moveRow = findMoveRow(moveName) || {};
      effect = { ...effect, tick: {
        timing: t.timing || 'end', damageType: t.damageType || '', dice: tierAt(t.diceTiers, attacker?.level) || t.dice || '',
        flat: t.addMove && attacker ? bestMoveStatModifier(moveRow, attacker) : (t.flat || 0),
        ...(t.ability ? { ability: t.ability, dc } : {}), ...(t.onSave ? { onSave: t.onSave } : {}),
        ...(t.pool ? { pool: t.pool } : {}), ...(t.drain ? { drain: t.drain } : {}),
      } };
    }
    if (effect.stacks?.max === 'proficiency') {
      // Power-Up Punch: "max stacks = proficiency bonus", read from the caster now.
      effect = { ...effect, stacks: { max: Math.max(1, Number(attacker?.proficiency) || 1) } };
    }
    if (effect.kind === 'stat' && effect.amount && typeof effect.amount === 'object' && effect.amount.dice && effect.amount.moveMod && attacker) {
      // Wing Command's "1d6 + your Charisma modifier": a dice bonus the player rolls later (see
      // diceBonusOptionsFor); the move's own modifier is folded into the dice label so the total
      // they type already includes it.
      const mod = bestMoveStatModifier(findMoveRow(moveName) || {}, attacker);
      effect = { ...effect, amount: { dice: mod ? `${effect.amount.dice}${mod > 0 ? '+' : ''}${mod}` : effect.amount.dice } };
    }
    if (effect.kind === 'stat' && effect.amount && typeof effect.amount === 'object' && effect.amount.moveModifier) {
      // Fell Stinger's "double your ability modifier": one more copy of the move's own best
      // modifier (the same number a heal's `moveMod` adds), resolved to a flat number now.
      const bonus = attacker ? bestMoveStatModifier(findMoveRow(moveName) || {}, attacker) : 0;
      effect = { ...effect, amount: bonus };
    }
    if (effect.kind === 'temp_hp' && effect.amount && typeof effect.amount === 'object' && effect.amount.meleeDamageSinceLastTurn) {
      // Blood Shield: re-applying replaces the pool (see _apply_status), which
      // already covers "will not stack if used consecutively".
      effect = { ...effect, amount: _meleeDamageSinceLastTurn(session, attackerId) };
    }
    const spec = buildStatusSpec(effect, { sourceId: attackerId, sourceName: attacker?.name, moveName, dc, ends: pick.ends });
    if (spec.kind === 'condition' && !(await _confirmNotImmune(pick.targetId, spec.apply))) continue;
    try {
      await CombatAPI.applyStatus(pick.targetId, spec);
    } catch (err) {
      if (/\(Ink Veil\)/.test(err.message)) {
        await _inkVeilRegen(pick.targetId);
      } else {
        showCombatAlert(err.message, { title: 'Error' });
      }
    }
  }
}

/** Ink Veil: the server blocked a condition (see conditions.py's blocking_shield), so per the
 * move "instead roll 3d10, regenerating that much HP and VP". One roll, applied to both pools. */
async function _inkVeilRegen(holderId) {
  const holder = session?.participants?.[holderId];
  if (!holder) return;
  const rolled = await promptValueRoll({
    dice: '3d10', moveName: 'Ink Veil',
    description: `${holder.name}'s Ink Veil blocked a condition -- enter the 3d10 roll (regained as HP and VP)`,
  });
  if (rolled === null || rolled <= 0) return;
  const cap = (cur, max) => Math.min(Number.isFinite(max) ? max : Infinity, cur + rolled);
  const hp = cap(holder.currentHP, holder.maxHP);
  const vp = cap(holder.currentVP, holder.maxVP);
  try {
    await CombatAPI.updateStats(holderId, { currentHP: hp, currentVP: vp });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  CombatAPI.logEvent({
    type: 'heal', actorId: holderId, actorName: holder.name, targetId: holderId, targetName: holder.name,
    text: `${holder.name}'s Ink Veil blocked a condition and regenerated ${hp - holder.currentHP} HP and ${vp - holder.currentVP} VP (3d10 = ${rolled})`,
  }).catch(() => {});
}

/** Advisory-only type-immunity check (Fire/Burning, Ice/Frozen, Electric/
 * Paralyzed, Poison+Steel/Poisoned -- see condition-rules.js's
 * `immuneTypes`) -- never a hard block, matching this app's consistent
 * "surface the info, trust the human" philosophy elsewhere (a 0x type
 * matchup is never blocked either, a damage_note is a reminder not a
 * refusal). Returns true (proceed) when the condition has no immunity rule,
 * the recipient's types aren't known, or the human confirms anyway; false
 * only when the human explicitly cancels. */
async function _confirmNotImmune(targetId, apply) {
  const immuneTypes = CONDITION_RULES[apply]?.immuneTypes;
  if (!immuneTypes?.length) return true;
  const recipient = session?.participants?.[targetId];
  const types = [recipient?.type1, recipient?.type2].filter(Boolean).map(t => t.toLowerCase());
  const matched = immuneTypes.find(t => types.includes(t.toLowerCase()));
  if (!matched) return true;
  return showCombatConfirm(
    `${recipient.name} is ${matched}-type — ${matched} types are immune to ${statusLabel({ kind: 'condition', apply })}. Apply it anyway?`,
    { title: 'Type immunity', yesLabel: 'Apply anyway', noLabel: 'Cancel' },
  );
}

/** Resolves a `set` effect's sentinel formula (see move-effects-schema.md) against the
 * currently-known attacker/target into a plain number, once, right before the status is
 * applied -- from that point on it's stored as a concrete value like any other `set`
 * effect (move-effects.js's statSetOverrides never re-derives it). `{avgWithTarget:
 * "ac"}` (Guard Split) reads each participant's CURRENT effective value (their own live
 * statuses already folded in via effectiveStats) and floors the average. Returns null
 * when it can't be resolved (no target, or the target has no stat block) -- the caller
 * skips applying that pick rather than send a bad number. */
function _resolveSetValue(setSpec, attacker, target) {
  if (setSpec.avgWithTarget) {
    const field = setSpec.avgWithTarget;
    const a = attacker ? effectiveStats(attacker)[field] : null;
    const t = target ? effectiveStats(target)[field] : null;
    if (!Number.isFinite(a) || !Number.isFinite(t)) return null;
    return Math.floor((a + t) / 2);
  }
  return null;
}

/** Endure's own effect (see move-effects-schema.md's `prevent_faint` section):
 * a retroactive correction against damage that already landed (the
 * 'damaged' reaction family -- there's no attack left to cancel, only its
 * outcome, unlike block_attack's 'targeted' one). If the reactor's current
 * HP is already at or below 0 -- the only case "instead of fainting" means
 * anything -- it's set to exactly 1 via update-stats, the same client-
 * authoritative correction reroll_damage's own refund and every `heal`
 * effect already use. Above 0, this is a no-op: never a genuine heal, just
 * "nothing to prevent" (using Endure when it wasn't actually fatal is the
 * human's own call, same trust model as everywhere else). */
async function _handlePreventFaint({ targetId, moveName }) {
  const target = session?.participants?.[targetId];
  if (!target || !Number.isFinite(target.currentHP) || target.currentHP > 0) return;
  try {
    await CombatAPI.updateStats(targetId, { currentHP: 1 });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  CombatAPI.logEvent({
    type: 'save', actorId: targetId, actorName: target.name,
    text: `${target.name} used ${moveName} -- falls to 1 HP instead of fainting`,
  }).catch(() => {});
}

/** Attract's own effect (see move-effects-schema.md's `reroll_damage` section):
 * `attackerId` just failed the WIS save Attract forced, so they reroll the
 * damage they already dealt to `reactorId` (Attract's own caster) and take
 * the lower result -- a correction against an already-applied log entry,
 * never a stored status, so this runs instead of _offerMoveEffects's normal
 * apply-status loop (see its own call site).
 *
 * Finds the most recent 'damage' log entry FROM attackerId TO reactorId --
 * reliable here because a reaction only ever answers the attack that just
 * happened (routes_combat.py's reaction window is anchored on that specific
 * hit), same trust as _handleReactiveSave's own log lookback. No matching
 * entry (a freeform PvE hit predating the full log, or the window closing
 * late) just tells the table to compare the two rolls by hand -- same
 * "can't auto-detect" fallback tone used everywhere else in this app. */
async function _handleRerollDamage({ reactorId, attackerId, moveName }) {
  const reactor = session?.participants?.[reactorId];
  const attacker = session?.participants?.[attackerId];
  if (!reactor || !attacker) return;

  const log = session?.log || [];
  let original = null;
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.type === 'damage' && entry.actorId === attackerId && entry.targetId === reactorId) { original = entry; break; }
  }
  if (!original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find ${attacker.name}'s damage roll to reroll -- compare it with the table by hand.`, { title: moveName });
    return;
  }

  const rerolled = await promptRerollDamage({ originalAmount: original.amount, attackerName: attacker.name, targetName: reactor.name });
  if (rerolled === null || Number.isNaN(rerolled)) return; // closed without declaring

  const finalAmount = Math.min(original.amount, rerolled);
  const refund = original.amount - finalAmount;
  const text = refund > 0
    ? `${attacker.name} rerolled ${moveName}'s damage (was ${original.amount}, now ${rerolled}) -- ${reactor.name} recovers ${refund} HP`
    : `${attacker.name} rerolled ${moveName}'s damage (was ${original.amount}, now ${rerolled}) -- not lower, nothing changes`;
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: attackerId, targetName: attacker.name, text,
  }).catch(() => {});

  if (refund > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    const newHp = Math.min(maxHp, reactor.currentHP + refund);
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: newHp });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Most recent `damage` log entry against `reactorId` (from ANY attacker),
 * or null -- shared by every 'damaged'-family handler that needs to know
 * what just happened to the reactor without a pre-supplied attacker id.
 * Needed because these are all offered through _handleEffectsOnly's plain
 * self-only path (see its own docstring), which never supplies a targetId
 * at all -- Lucky Chant's own undo, and Spiky Shield's own negate/counter
 * pair, all resolve "who hit me" from the log itself instead. */
function _lastDamageAgainst(reactorId) {
  const log = session?.log || [];
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.type === 'damage' && entry.targetId === reactorId) return entry;
  }
  return null;
}

/** Lucky Chant's own mechanism -- "treats the attack like a normal hit,
 * preventing the extra damage" from a crit, a retroactive HP refund against
 * an already-applied damage entry same shape as _handleRerollDamage's own,
 * just computing the refund differently: this app has no digital dice, so
 * there's no real "what a non-crit roll would have been" to recompute from
 * -- only the crit's own final total to work backward from -- so it halves
 * that total, same approximation Wide Guard/Nature's Embrace's own rules
 * text already leans on for "half the damage" in this schema. Deterministic,
 * not a human judgment call (`when: "always"`, unlike Parry/Captivate's own
 * "special"): the most recent damage entry against `reactorId` either says
 * `crit: true` (see _resolveOneHit's own new pre-damage crit computation,
 * threaded into CombatAPI.applyDamage) or it doesn't, so this checks that
 * directly instead of asking the reactor to self-report it. */
async function _handleUndoCritDamage({ reactorId, moveName }) {
  const reactor = session?.participants?.[reactorId];
  if (!reactor) return;

  const original = _lastDamageAgainst(reactorId);
  if (!original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find the damage roll to check -- compare it with the table by hand.`, { title: moveName });
    return;
  }
  const attackerName = original.actorName || '?';
  if (!original.crit) {
    showCombatAlert(`${attackerName}'s last hit on ${reactor.name} wasn't a critical hit -- nothing for ${moveName} to undo.`, { title: moveName });
    return;
  }

  const refund = Math.floor(original.amount / 2);
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: original.actorId, targetName: attackerName,
    text: `${reactor.name} used ${moveName} -- ${attackerName}'s critical hit is treated as a normal hit, refunding ${refund} HP`,
  }).catch(() => {});

  if (refund > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    const newHp = Math.min(maxHp, reactor.currentHP + refund);
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: newHp });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Spiky Shield's own "ignore damage" half -- a full (100%) retroactive
 * refund against the most recent damage entry against the reactor, same
 * shape as _handleUndoCritDamage's own halving just without the crit
 * gate or the fraction. The escalating "roll over 15 after the first use"
 * cost and its own "drains your VP for half the damage amount" rider are
 * deliberately NOT modeled -- same manual-after-first-use precedent every
 * other Protect-family move in this schema already gets (no resource-
 * tracking mechanism for "which use number is this" exists anywhere). */
async function _handleNegateDamage({ reactorId, moveName, vpHalf = false }) {
  const reactor = session?.participants?.[reactorId];
  if (!reactor) return;

  const original = _lastDamageAgainst(reactorId);
  if (!original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find the damage roll to ignore -- refund it by hand if needed.`, { title: moveName });
    return;
  }
  const refund = original.amount;
  // A repeat use that rolled 16-19: the HP comes back, but half the damage drains VP instead.
  const vpLoss = vpHalf ? Math.floor(refund / 2) : 0;
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: original.actorId, targetName: original.actorName || '?',
    text: `${reactor.name} used ${moveName} -- ignores the ${refund} damage, refunding it in full${vpLoss ? ` (but loses ${vpLoss} VP instead)` : ''}`,
  }).catch(() => {});

  if (refund > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    // VP floors at 0; whatever VP can't cover comes off HP instead.
    const vpLeft = (reactor.currentVP || 0) - vpLoss;
    const newHp = Math.min(maxHp, reactor.currentHP + refund) + Math.min(0, vpLeft);
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: newHp, ...(vpLoss ? { currentVP: Math.max(0, vpLeft) } : {}) });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Wing Buffer's own "on a successful [reactive] save, you take half
 * damage" -- the SAME retroactive-correction shape as _handleUndoCritDamage
 * just above, minus the crit gate (any successful reactive save halves the
 * hit, crit or not) and reading attackerId directly from the caller
 * (_handleReactiveSave already knows exactly who it reacted to, same
 * `actorId`/`targetId` precision _handleRerollDamage's own log filter uses)
 * rather than falling back to "whoever hit the reactor most recently". */
async function _handleHalveDamage({ reactorId, attackerId, moveName }) {
  const reactor = session?.participants?.[reactorId];
  const attacker = session?.participants?.[attackerId];
  if (!reactor || !attacker) return;

  const log = session?.log || [];
  let original = null;
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.type === 'damage' && entry.actorId === attackerId && entry.targetId === reactorId) { original = entry; break; }
  }
  if (!original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find ${attacker.name}'s damage roll to halve -- refund it by hand if needed.`, { title: moveName });
    return;
  }

  const refund = Math.floor(original.amount / 2);
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: attackerId, targetName: attacker.name,
    text: `${reactor.name} used ${moveName} -- takes half damage from ${attacker.name}'s hit, refunding ${refund} HP`,
  }).catch(() => {});

  if (refund > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    const newHp = Math.min(maxHp, reactor.currentHP + refund);
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: newHp });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Spiky Shield's own "dealing grass damage equal to your proficiency
 * modifier to the attacker instead" half -- a flat, guaranteed counter-hit
 * against whoever's own damage entry `_lastDamageAgainst` finds (same
 * "read it off the log, no id passed in" reasoning as every handler above).
 * `effect.amount` is `'proficiency'` (Spiky Shield's own case) or a plain
 * number -- no dice shape needed yet, so unlike a `heal` effect's own
 * amount this doesn't try to support one. Reuses the ordinary
 * CombatAPI.applyDamage primitive with the reactor and the original
 * attacker's roles swapped -- nothing new needed there, it already applies
 * type effectiveness and logs a normal 'damage' entry regardless of which
 * "direction" it's called in. */
async function _handleDealDamageToAttacker({ reactorId, effect, moveName }) {
  const reactor = session?.participants?.[reactorId];
  if (!reactor) return;

  const original = _lastDamageAgainst(reactorId);
  if (!original) {
    showCombatAlert(`Couldn't find who hit ${reactor.name} -- deal ${moveName}'s counter-damage by hand.`, { title: moveName });
    return;
  }
  const amount = effect.amount === 'proficiency' ? (Number(reactor.proficiency) || 0) : (Number(effect.amount) || 0);
  if (!amount) return;
  try {
    await CombatAPI.applyDamage(reactorId, original.actorId, amount, effect.damageType || '', reactor.name, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Recoil -- "you take a quarter/half of the damage dealt in typeless recoil, rounded down". `basis: 'damage_dealt'` reads what the
 * hit just did (the same number a drain heal uses); `'damage_rolled'` (Light of Ruin: an area move with a per-target save, so
 * there's no single dealt number) asks the table for the rolled total. Applied through the ordinary damage path against the user
 * themself with no damage type (so no type-chart multiplier, and temp HP absorbs first). */
async function _handleRecoil({ casterId, effect, moveName, ctx, computedData }) {
  const caster = session?.participants?.[casterId];
  if (!caster) return;
  // Driftseed: "negates all recoil damage" -- the damage or miss a move throws back, not what it costs (Belly Drum, Dawn Dance)
  const noRecoil = !['max_hp', 'dice', 'heal_rolled'].includes(effect.basis) && abilityEffectsOf(caster).find(({ effect: e }) => e.kind === 'no_recoil');
  if (noRecoil) {
    CombatAPI.logEvent({ type: 'item', actorId: casterId, actorName: caster.name, text: `${caster.name}'s ${noRecoil.ability}: no recoil from ${moveName}` }).catch(() => {});
    return;
  }
  let base = Number.isFinite(ctx?.damageDealt) ? ctx.damageDealt : null;
  let fraction = effect.fraction || 0;
  if (effect.basis === 'max_hp') {
    // Belly Drum: "take damage equal to half your maximum".
    base = Number(caster.maxHP) || 0;
  } else if (effect.basis === 'dice') {
    // Dawn Dance: "using this move drains 2d12 of the user's hit points".
    base = await promptValueRoll({ dice: effect.dice, moveName, description: `${moveName}: roll ${effect.dice} -- ${caster.name} loses that much HP` });
    if (base === null) return;
    fraction = 1;
  } else if (effect.basis === 'max_damage') {
    // High Jump Kick / Jump Kick: "on a miss, you take damage equal to half the maximum damage of this move".
    const m = /^(\d+)d(\d+)$/i.exec(String(computedData?.damageDice || ''));
    if (!m) {
      showCombatAlert(`${moveName}: couldn't read the move's damage dice -- apply the miss damage by hand.`, { title: moveName });
      return;
    }
    base = Number(m[1]) * Number(m[2]) + (Number(computedData?.damageBonus) || 0);
  } else if (effect.basis === 'heal_rolled') {
    // Radiant Hope: "damaging it by the same amount it heals others".
    const typed = await showCombatPrompt(`${moveName}: how much did it heal each ally? ${caster.name} takes the same amount.`,
      { title: 'Recoil', min: 0, defaultValue: Number.isFinite(ctx?.healRolled) ? String(ctx.healRolled) : '' });
    if (typed === null || typed === undefined || typed === '') return;
    base = parseInt(typed, 10);
    fraction = 1;
  } else if (effect.basis === 'damage_rolled' || base === null) {
    const typed = await showCombatPrompt(`${moveName}: what was the damage rolled? ${caster.name} takes ${fraction === 0.5 ? 'half' : 'a quarter'} of it as recoil.`, { title: 'Recoil', min: 0 });
    if (typed === null || typed === undefined || typed === '') return;
    base = parseInt(typed, 10);
  }
  const recoil = Math.floor((Number(base) || 0) * fraction);
  if (!(recoil > 0)) return;
  try {
    await CombatAPI.applyDamage(casterId, casterId, recoil, effect.damageType || '', caster.name, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Endeavor ("the target's current HP is reduced to be equal to your own") and Pain Split ("both of you change your current
 * HP to the average of the two, nobody above their max") -- run once the save has failed. HP is the client-authoritative
 * `update-stats` correction every other HP change here uses. */
async function _handleHpEqualize({ casterId, targetId, effect, moveName }) {
  const caster = session?.participants?.[casterId];
  const target = session?.participants?.[targetId];
  if (!caster || !target) return;
  const capped = (p, hp) => Math.min(Number.isFinite(p.maxHP) ? p.maxHP : Infinity, hp);
  try {
    if (effect.mode === 'average') {
      const avg = Math.floor((caster.currentHP + target.currentHP) / 2);
      const casterHp = capped(caster, avg), targetHp = capped(target, avg);
      await CombatAPI.updateStats(casterId, { currentHP: casterHp });
      await CombatAPI.updateStats(targetId, { currentHP: targetHp });
      // One held at its max says so -- "both go to 70 HP" when one stopped at its 61 max read wrong (a 3v3 simulation, 2026-12-15)
      const hpText = (p, hp) => `${p.name} to ${hp} HP${hp < avg ? ' (its max)' : ''}`;
      CombatAPI.logEvent({ type: 'save', actorId: casterId, actorName: caster.name, targetId, targetName: target.name,
        text: casterHp === avg && targetHp === avg ? `${caster.name} and ${target.name} both go to ${avg} HP -- ${moveName}`
          : `${moveName}: ${hpText(caster, casterHp)}, ${hpText(target, targetHp)} (the average is ${avg})` }).catch(() => {});
    } else {
      if (target.currentHP <= caster.currentHP) {
        showCombatAlert(`${target.name} (${target.currentHP} HP) isn't above ${caster.name} (${caster.currentHP} HP) -- nothing for ${moveName} to bring down.`, { title: moveName });
        return;
      }
      await CombatAPI.updateStats(targetId, { currentHP: caster.currentHP });
      CombatAPI.logEvent({ type: 'save', actorId: casterId, actorName: caster.name, targetId, targetName: target.name,
        text: `${target.name}'s HP is brought down to ${caster.currentHP} -- ${moveName}` }).catch(() => {});
    }
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Revenge's own mechanism -- "make a melee attack roll against your attacker, with disadvantage. On a hit, deal the same
 * amount of fighting type damage back." The attacker and the amount both come off the shared log (the hit that opened this
 * reaction); the attack roll runs through target-picker's normal step against that attacker with the damage pre-filled (still
 * editable) and the move's own roll mode forced on top of whatever the statuses say. */
async function _handleCounterAttack({ reactorId, effect, moveName, computedData }) {
  const reactor = session?.participants?.[reactorId];
  const original = _lastDamageAgainst(reactorId);
  if (!reactor || !original || !Number.isFinite(original.amount) || !original.actorId) {
    showCombatAlert(`Couldn't find the hit to answer -- make ${moveName}'s attack by hand.`, { title: moveName });
    return;
  }
  const attacker = session?.participants?.[original.actorId];
  if (!attacker) return;
  const name = visibleToViewer(attacker, 'name') ? attacker.name : '???';
  // Static Shield: "half of the damage you would have sustained", and "if the attack you're reflecting is ranged, you roll
  // with disadvantage" -- `fraction` and the `disadvantage_if_ranged` roll mode.
  const amount = Math.floor(original.amount * (Number(effect.fraction) || 1));
  const rollMode = effect.rollMode === 'disadvantage_if_ranged'
    ? (original.move && !isMeleeMoveRow(findMoveRow(original.move)) ? 'disadvantage' : null)
    : (effect.rollMode || null);
  const picked = await pickTargetAgain(attacker, name, {
    attackModifier: computedData?.attackBonus || 0, speciesName: reactor.name, attacker: reactor, moveName,
    damageDice: '', presetRoll: amount,
    forcedRollMode: rollMode, forcedRollNote: rollMode ? `${moveName}: ${rollMode} on the attack roll` : '',
  });
  if (!picked || picked.blocked) return;
  if (!picked.hit) {
    CombatAPI.logEvent({
      type: 'miss', actorId: reactorId, actorName: reactor.name, targetId: original.actorId, targetName: attacker.name,
      text: `${reactor.name} used ${moveName} on ${attacker.name} -- Miss`,
    }).catch(() => {});
    return;
  }
  try {
    await CombatAPI.applyDamage(reactorId, original.actorId, picked.rawRoll, effect.damageType || '', reactor.name, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Mirror Coat's own mechanism -- "the damage is decreased by 1d6 + MOVE. If this causes the damage to fall below zero, the
 * attack is deflected and you may make a ranged attack roll to send it back at the attacker for 1d6 + MOVE psychic damage."
 * A retroactive correction against the hit that opened this reaction (same family as _handleNegateDamage): the reduction is
 * rolled by hand and refunded as HP, capped at the hit; wiping it out entirely offers the attack back. */
async function _handleReduceDamage({ reactorId, effect, moveName, computedData }) {
  const reactor = session?.participants?.[reactorId];
  const original = _lastDamageAgainst(reactorId);
  if (!reactor || !original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find the damage roll to reduce -- refund it by hand if needed.`, { title: moveName });
    return;
  }
  const row = findMoveRow(moveName) || {};
  const dice = tierAt(effect.diceTiers, reactor.level) || '1d6';
  const moveMod = effect.addMove ? bestMoveStatModifier(row, reactor) : 0;
  const reduction = await promptValueRoll({
    dice, moveModBonus: moveMod, moveName,
    description: `${moveName} -- roll ${dice}${moveMod ? ` + ${moveMod}` : ''} to reduce the ${original.amount} damage you took.`,
  });
  if (reduction === null) return; // closed without entering one
  const refund = Math.min(original.amount, Math.max(0, reduction));
  if (refund > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: Math.min(maxHp, reactor.currentHP + refund) });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
  }
  const deflected = reduction > original.amount;
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: original.actorId, targetName: original.actorName || '?',
    text: `${reactor.name} used ${moveName} -- the hit is reduced by ${refund}${deflected ? ' and deflected entirely' : ''}`,
  }).catch(() => {});
  if (!deflected || !effect.reflect || !original.actorId) return;

  const attacker = session?.participants?.[original.actorId];
  if (!attacker) return;
  const name = visibleToViewer(attacker, 'name') ? attacker.name : '???';
  const returnDice = tierAt(effect.reflect.diceTiers, reactor.level) || dice;
  const returnMod = effect.reflect.addMove ? moveMod : 0;
  const picked = await pickTargetAgain(attacker, name, {
    attackModifier: computedData?.attackBonus || 0, damageModifier: returnMod, speciesName: reactor.name, attacker: reactor, moveName,
    damageDice: returnDice, moveModValue: computedData?.highestMod || 0,
  });
  if (!picked || picked.blocked) return;
  if (!picked.hit) {
    CombatAPI.logEvent({
      type: 'miss', actorId: reactorId, actorName: reactor.name, targetId: original.actorId, targetName: attacker.name,
      text: `${reactor.name} sent the deflected attack back at ${attacker.name} with ${moveName} -- Miss`,
    }).catch(() => {});
    return;
  }
  try {
    await CombatAPI.applyDamage(reactorId, original.actorId, picked.rawRoll + returnMod, effect.reflect.damageType || '', reactor.name, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Nature's Embrace's own mechanism -- "whenever you sustain damage of a
 * type you are vulnerable to, you may discount the extra damage. Make a
 * ranged attack roll, redirecting the damage you avoided to a creature in
 * range on a hit." Unlike Lucky Chant/Wide Guard's own "halve it" (an
 * approximation this app leans on because there's no cleaner number to
 * recompute from), this is an EXACT figure: the damage log already records
 * the type multiplier that applied (`_apply_damage_to_target`'s own
 * `multiplier` field), so "discount the extra" is simply "reduce the total
 * back down to what a 1x hit would have been" -- `amount - floor(amount /
 * multiplier)` -- correct for a 2x vulnerability same as a stacked 4x one
 * (two type weaknesses), not just the common case.
 *
 * The redirect itself reuses `_handleBideResolve`'s own established
 * pattern exactly: `pickTarget`'s `presetRoll` pre-fills a KNOWN damage
 * amount (still editable) while still running the normal attack-roll step
 * against a freely chosen target -- this app already proved this shape
 * works, nothing new needed for it. */
async function _handleRedirectAvoidedDamage({ reactorId, moveName }) {
  const reactor = session?.participants?.[reactorId];
  if (!reactor) return;

  const original = _lastDamageAgainst(reactorId);
  if (!original || !Number.isFinite(original.amount)) {
    showCombatAlert(`Couldn't find the damage roll to check -- compare it with the table by hand.`, { title: moveName });
    return;
  }
  if (!(original.multiplier > 1)) {
    showCombatAlert(`${reactor.name} wasn't vulnerable to that hit -- nothing for ${moveName} to discount.`, { title: moveName });
    return;
  }
  const avoided = original.amount - Math.floor(original.amount / original.multiplier);
  if (avoided > 0) {
    const maxHp = Number.isFinite(reactor.maxHP) ? reactor.maxHP : Infinity;
    const newHp = Math.min(maxHp, reactor.currentHP + avoided);
    try {
      await CombatAPI.updateStats(reactorId, { currentHP: newHp });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
  }
  CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name,
    text: `${reactor.name} used ${moveName} -- discounts ${avoided} damage from the vulnerability${avoided > 0 ? ', then redirects it into a ranged attack' : ''}`,
  }).catch(() => {});
  if (avoided <= 0) return; // vulnerable but rounded down to nothing avoided -- no redirect to make

  const picked = await pickTarget(reactorId, { moveName, damageDice: '', damageNotes: [], damageModifier: 0, presetRoll: avoided });
  if (!picked || picked.blocked) return;
  if (!picked.hit) {
    const targetName = session?.participants?.[picked.targetId]?.name || '?';
    CombatAPI.logEvent({
      type: 'miss', actorId: reactorId, actorName: reactor.name, targetId: picked.targetId, targetName,
      text: `${reactor.name} redirected the avoided damage at ${targetName} with ${moveName} -- Miss`,
    }).catch(() => {});
    return;
  }
  try {
    await CombatAPI.applyDamage(reactorId, picked.targetId, picked.rawRoll, '', reactor.name, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Electrify's own mechanism -- "the attacking move's type is changed to
 * electric". By the time this 'damaged' reaction can even fire, the hit
 * already landed using its own type's multiplier, so this is a RETROACTIVE
 * correction against the log entry (routes_combat.py's own
 * _retype_last_damage reverses the original multiplier to recover the raw
 * roll, recomputes with the new type, and adjusts HP by the difference) --
 * same family as _handleUndoCritDamage/_handleNegateDamage, avoiding any
 * need to thread a type override through target-picker.js's own multi-step
 * attack-roll/damage-roll flow. The server already logs the before/after
 * numbers clearly, so this handler is thin -- just the call and error
 * surfacing. */
async function _handleRetypeDamage({ reactorId, newType, moveName }) {
  try {
    await CombatAPI.retypeLastDamage(reactorId, newType);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** Spectral Surge/Snatch's own shared mechanism -- "steal the stat bonus"/
 * "you gain the positive effect and the target's move fails", fired from a
 * `beneficial`-trigger window (see waitForBeneficialReactions) BEFORE the
 * caster's own buff has ever actually applied. `when:"special"` on both
 * (not the usual auto-evaluated save_fail/attack-roll machinery): Spectral
 * Surge's own trigger is a fresh ranged attack roll against the caster,
 * Snatch's is a forced WIS save against the caster -- either way it's a
 * contested/conditional outcome involving a THIRD PARTY (the caster, not
 * the reactor), which `_handleEffectsOnly`'s own self-only architecture
 * has nowhere to run (see its own docstring note on exactly this shape for
 * Guard Split). Reusing Parry/Captivate/Hover's own "the human judges it
 * and ticks the box after confirming" pattern sidesteps needing a new
 * third-party save/attack sub-flow entirely.
 *
 * `session.pendingReaction` is still the live window at this point (the
 * reactor only reaches their own move-use while holding the floor for it),
 * so its own `moveName`/`attackerId` fields -- recorded when the window
 * opened -- say exactly which move and which caster this reacts to. Reads
 * that move's own authored `kind:'stat', target:'self'` effects (the ones
 * it would have granted ITS OWN user) and reapplies them to the REACTOR
 * instead, scoped to stat buffs only -- same "steal only the stat changes"
 * precedent Spectral Thief's own stat_transfer `steal` mode already uses;
 * a healing/condition-curing "positive effect" (Snatch's own broader
 * wording) isn't covered. Blocks the caster's own buff first via the same
 * `block-pending-attack` action block_attack itself uses (trigger-agnostic
 * -- it only cares about the live pendingReaction, not which trigger
 * opened it), so the caster never also gets a copy. */
async function _handleStealBuff({ reactorId, moveName }) {
  const pr = session?.pendingReaction;
  const casterId = pr?.attackerId;
  const casterMoveName = pr?.moveName;
  if (!casterId || !casterMoveName) {
    showCombatAlert(`Couldn't tell which move ${moveName} is reacting to -- apply its effect by hand.`, { title: moveName });
    return;
  }
  // set === undefined excludes a set-override buff (Guard Split-style) --
  // those resolve against live attacker/target context (_resolveSetValue)
  // that doesn't carry over to a stolen copy; no move needing THIS kind so
  // far has one, but scoping it explicitly avoids silently sending a raw
  // sentinel object as a status's `set` value if one ever does.
  const buffs = moveEffectsFor(casterMoveName).filter(e => e.kind === 'stat' && e.target === 'self' && e.set === undefined);
  if (!buffs.length) {
    showCombatAlert(`Couldn't find ${casterMoveName}'s own stat buff to steal -- apply it by hand.`, { title: moveName });
    return;
  }
  try {
    await CombatAPI.blockPendingAttack(reactorId, moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  const caster = session?.participants?.[casterId];
  for (const effect of buffs) {
    const spec = buildStatusSpec(effect, { sourceId: casterId, sourceName: caster?.name, moveName: casterMoveName, dc: 0, ends: effect.ends });
    try {
      await CombatAPI.applyStatus(reactorId, spec);
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Spite's own "the target loses the amount of VP it SPENT ON THE MOVE" --
 * unlike Grudge's own flat dice amount, this needs no roll at all: the
 * exact figure was already deducted and logged when the attacker used
 * that move (routes_combat.py's own _apply_move logs `vpCost` on every
 * 'move-used' entry, see _applyPrimaryDamage's own docstring on this
 * category's other already-logged numbers). Walks the log backward for
 * `pid`'s own most recent 'move-used' entry matching `moveName` exactly
 * (not just "their last move", in case something else interleaved) --
 * same backward-walk convention as _lastMoveUsedBy. null if no matching
 * entry is found (predates this session, or vpCost wasn't recorded for
 * some other reason). */
function _vpCostOfMoveUsed(pid, moveName) {
  const log = session?.log || [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.type === 'move-used' && e.actorId === pid && e.move === moveName) {
      if (Number.isFinite(e.vpCost)) return e.vpCost;
      // A line logged before the cost was sent along with it: "Volt used Thunder Punch (-7 VP)"
      const m = String(e.text || '').match(/\(-(\d+) VP\)/);
      return m ? Number(m[1]) : null;
    }
  }
  return null;
}

/** Grudge/Spite's own "force the attacker who just hit you to make a WIS
 * save against your Move DC... on a fail, drain its VP, and you gain [some
 * of] it back" -- `when:"special"` (not the usual auto-prompted save_fail
 * flow) for the same reason _handleStealBuff is: Grudge's own extra "only
 * if this hit reduced YOU to zero HP" gate has to be checked BEFORE any
 * save is even offered, something _offerMoveEffects's generic flow has no
 * vocabulary for -- a self-contained handler that does its own gate, save
 * prompt, drain-amount lookup, and apply, same shape as every other
 * `special` kind here. `originalAttackerId` is whoever _handleEffectsOnly's
 * own pendingReaction-anchored auto-targeting resolved (see its own
 * docstring) -- the creature that just targeted/hit the reactor, read off
 * the SAME still-live window (the reactor only reaches their own move-use
 * while holding the floor for it). `requireZeroHp` is Grudge's own extra
 * gate (false for Spite, which has none); `healPool`/`healFraction` cover
 * Grudge's own "regain it as HP" (1.0x, 'HP') vs Spite's "gain an equal
 * amount" (1.0x, 'VP'). `dice` (Grudge's own flat "3d10 VP", a genuinely
 * un-rollable-elsewhere amount -- promptDrainRoll, same "no digital dice"
 * situation as any other roll in this app) and `vpCostFromLog` (Spite's
 * own "whatever the attacking move actually cost", read off the shared log
 * instead -- _vpCostOfMoveUsed) are mutually exclusive amount sources, only
 * one set per move. Grudge's own "subsequent uses this encounter need a
 * DC15 d20 roll for the healing to land" is `healRepeatMin` (migrate_effects_v108.py). */
async function _handleDrainAttackerVp({ reactorId, originalAttackerId, moveName, dc, dice, vpCostFromLog, healPool, healFraction, requireZeroHp, ability = 'WIS', vpCostMultiplierDice = null, save = null, healRepeatMin = null, alreadyDrained = null }) {
  const reactor = session?.participants?.[reactorId];
  const originalAttacker = session?.participants?.[originalAttackerId];
  if (!reactor || !originalAttacker) return;
  if (requireZeroHp && !(Number.isFinite(reactor.currentHP) && reactor.currentHP <= 0)) {
    showCombatAlert(`${moveName} only triggers when that hit reduces you to 0 HP -- this one didn't.`, { title: moveName });
    return;
  }
  // The move that hit: noted now, while the reaction window is still open -- the save may come back from the attacker's
  // screen after the reaction (and its window) has ended (playtest 2026-11-12: Spite then never drained anything).
  const pr = session?.pendingReaction;
  const attackingMoveName = (pr?.attackerId === originalAttackerId && pr.moveName) || (session ? _lastMoveUsedBy(session, originalAttackerId) : null);
  if (save) { // already made (and logged) by the move's own save step
    if (save.passed) return;
  }
  const outcome = save || await confirmSecondarySave(originalAttacker, originalAttacker.name, {
    dc, ability, title: 'Saving Throw', moveUser: reactor,
  });
  if (!outcome) return;
  if (!save) CombatAPI.logEvent({
    type: 'save', actorId: reactorId, actorName: reactor.name, targetId: originalAttackerId, targetName: originalAttacker.name,
    text: `${originalAttacker.name} ${outcome.passed ? 'succeeded' : 'failed'} the saving throw against ${reactor.name}'s ${moveName}${_saveRollNote(outcome)}`,
  }).catch(() => {});
  if (outcome.passed) return;

  let drained;
  if (Number.isFinite(alreadyDrained)) {
    drained = Math.max(0, alreadyDrained); // the move's own damage step took it -- not again
  } else if (vpCostFromLog) {
    drained = attackingMoveName ? _vpCostOfMoveUsed(originalAttackerId, attackingMoveName) : null;
    if (!Number.isFinite(drained)) {
      showCombatAlert(`Couldn't find how much VP ${originalAttacker.name}'s move cost -- apply ${moveName}'s drain by hand.`, { title: moveName });
      return;
    }
    if (vpCostMultiplierDice) {
      // Etheric Discharge: "the VP cost is multiplied by 1d4" -- it already paid the cost once, so it loses the rest of
      // cost x roll (a 1 changes nothing).
      const multiplier = await promptValueRoll({ dice: vpCostMultiplierDice, moveName, description: `${moveName} -- roll ${vpCostMultiplierDice}: ${originalAttacker.name}'s move VP cost is multiplied by it (it already paid once).` });
      if (multiplier === null) return; // closed without entering one
      drained = drained * Math.max(0, multiplier - 1);
    }
  } else {
    const rolled = await promptDrainRoll({ dice, targetName: originalAttacker.name, moveName });
    if (rolled === null) return; // closed without entering one
    drained = Math.max(0, rolled);
  }
  if (drained <= 0) return;
  // Today's numbers -- the save took a while, and the battle moved on meanwhile
  const attackerNow = session?.participants?.[originalAttackerId] || originalAttacker;
  const reactorNow = session?.participants?.[reactorId] || reactor;
  if (!Number.isFinite(alreadyDrained)) {
    // Only what it has can be drained -- Spite on a creature already at 0 VP took 12 it didn't have and gave them away
    drained = Math.min(drained, Math.max(0, Number(attackerNow.currentVP) || 0));
    if (drained <= 0) {
      showCombatAlert(`${originalAttacker.name} has no VP left to drain.`, { title: moveName });
      return;
    }
    try {
      // (never below 0 VP -- Terratops was left on -2 by a drain bigger than what it had)
      await CombatAPI.updateStats(originalAttackerId, { currentVP: Math.max(0, (Number(attackerNow.currentVP) || 0) - drained) });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
  }
  let healAmount = Math.floor(drained * healFraction);
  // Grudge: "on subsequent instances ... you must succeed a DC15 on a d20 roll for the healing to take effect" -- this use
  // is already in the log (paid when its effects were applied), so an earlier one makes it 2 or more.
  if (healAmount > 0 && healRepeatMin) {
    await _lastLogSent;
    let log = session?.log || [];
    try { const fresh = await CombatAPI.getState(); if (fresh?.status === 'success') log = fresh.data.log || log; } catch { /* use what we have */ }
    const uses = Math.max(1, log.filter(e => e.type === 'move-used' && e.actorId === reactorId && e.move === moveName).length);
    if (uses > 1) {
      const rolled = await promptValueRoll({ dice: '1d20', moveName,
        description: `${reactor.name} has used ${moveName} before this battle -- the healing only takes effect on a ${healRepeatMin}+.` });
      const ok = Number.isFinite(rolled) && rolled >= healRepeatMin;
      CombatAPI.logEvent({ type: 'save', actorId: reactorId, actorName: reactor.name,
        text: `${reactor.name}'s ${moveName} healing (use ${uses} this battle): rolled ${rolled ?? '-'} -- ${ok ? 'it heals' : 'no healing'}` }).catch(() => {});
      if (!ok) healAmount = 0;
    }
  }
  if (healAmount > 0) {
    const healField = healPool === 'HP' ? 'currentHP' : 'currentVP';
    const maxField = healPool === 'HP' ? 'maxHP' : 'maxVP';
    const maxVal = Number.isFinite(reactorNow[maxField]) ? reactorNow[maxField] : Infinity;
    const newVal = Math.min(maxVal, (Number(reactorNow[healField]) || 0) + healAmount);
    try {
      await CombatAPI.updateStats(reactorId, { [healField]: newVal });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
  CombatAPI.logEvent({
    type: 'heal', actorId: reactorId, actorName: reactor.name, targetId: originalAttackerId, targetName: originalAttacker.name,
    text: `${reactor.name}'s ${moveName} drains ${drained} VP from ${originalAttacker.name}${healAmount ? `, regaining ${healAmount} ${healPool}` : ''}`,
  }).catch(() => {});
}

/** Applies ONE firing of a `heal` effect (see move-effects-schema.md's own
 * section): an immediate HP/VP change, never a status write itself -- called
 * straight from _offerMoveEffects's apply loop for a one-shot heal (that
 * loop intercepts it there instead of the normal apply-status path), and
 * from _applyRecurringHeal for each turn a `repeat` heal (Aqua Ring/Ingrain)
 * re-triggers, once the STATUS itself is already stored. Three `amount`
 * shapes:
 *   - `{dice}` (`moveModBonus` already includes the caller's own moveMod
 *     resolution): opens utils/heal-popup.js for the roll.
 *   - `{fractionOfDamage}`: no roll -- computed straight from `damageDealt`,
 *     the damage this same move-use just applied (threaded through from
 *     whichever damage-application call site actually hit; see the schema
 *     doc for which ones do). `capMultipleOfLevel` (Parabolic Charge's "no
 *     more than 5x level") clamps the result if `casterLevel` is known. No
 *     damageDealt to work with (a drain effect offered outside a hit, or a
 *     call site that doesn't thread it) just tells the table to apply it by
 *     hand, same fallback tone as every other "can't auto-detect" spot.
 *   - `{levelMultiple}`: no roll either -- Aqua Ring's "regain HP equal to
 *     your level", straight from `casterLevel`.
 * `amount.pool` ('HP', the default, or 'VP') picks which resource updates. */
async function _handleApplyHeal({ targetId, effect, moveName, casterId, casterName, moveModBonus, damageDealt, casterLevel }) {
  const target = session?.participants?.[targetId];
  if (!target) return;
  const pool = effect.amount?.pool === 'VP' ? 'VP' : 'HP';

  let amount, note;
  if (effect.amount?.fractionOfDamage) {
    if (!Number.isFinite(damageDealt)) {
      showCombatAlert(`Couldn't find ${moveName}'s damage dealt to compute the heal -- apply it manually.`, { title: moveName });
      return;
    }
    amount = Math.floor(effect.amount.fractionOfDamage * damageDealt);
    note = `${Math.round(effect.amount.fractionOfDamage * 100)}% of ${damageDealt} damage dealt`;
    const capMult = effect.amount.capMultipleOfLevel;
    if (capMult && Number.isFinite(casterLevel)) {
      const cap = capMult * casterLevel;
      if (amount > cap) {
        amount = cap;
        note += `, capped at ${cap} (${capMult}x level ${casterLevel})`;
      }
    }
  } else if (effect.amount?.levelMultiple) {
    // Aqua Ring's "regain HP equal to your level" -- no roll, straight from
    // the caster's own level (== the target's, always self-only so far).
    if (!Number.isFinite(casterLevel)) {
      showCombatAlert(`Couldn't find a level to compute ${moveName}'s heal -- apply it manually.`, { title: moveName });
      return;
    }
    amount = Math.floor(effect.amount.levelMultiple * casterLevel);
    note = `${effect.amount.levelMultiple}x level (${casterLevel})`;
  } else if (effect.amount?.dice) {
    const rolled = await promptHealRoll({ dice: effect.amount.dice, moveModBonus, targetName: target.name, moveName, pool });
    if (rolled === null) return; // closed without entering one
    amount = rolled;
    if (_healRolled && _healRolled.casterId === casterId && _healRolled.moveName === moveName) _healRolled.amounts.push(rolled);
    note = `${effect.amount.dice}${moveModBonus ? ` + ${moveModBonus}` : ''}`;
  } else {
    return;
  }
  // Big Root: "HP stealing moves restore an additional 1d12 HP"
  if (effect.amount?.fractionOfDamage && pool === 'HP') {
    for (const { ability, effect: e } of abilityTriggers(target, 'self_drain_heal')) {
      const extra = await _askOwnerOf(target, 'roll', { dice: e.amount.dice, moveName: ability,
        description: `${target.name}'s ${ability} -- roll ${e.amount.dice}: it heals that much more.` }, `${target.name}'s ${ability} roll`);
      if (!(extra > 0)) continue;
      amount += extra;
      note += ` + ${extra} from ${ability}`;
    }
  }
  if (amount <= 0) return;

  const currentField = pool === 'VP' ? 'currentVP' : 'currentHP';
  const maxField = pool === 'VP' ? 'maxVP' : 'maxHP';
  const maxVal = Number.isFinite(target[maxField]) ? target[maxField] : Infinity;
  const newVal = Math.min(maxVal, target[currentField] + amount);
  const actualHealed = newVal - target[currentField];
  try {
    await CombatAPI.updateStats(targetId, { [currentField]: newVal });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  CombatAPI.logEvent({
    type: 'heal', actorId: casterId, actorName: casterName || '?', targetId, targetName: target.name,
    text: `${target.name} healed ${actualHealed} ${pool} from ${casterName || '?'}'s ${moveName} (${note})`,
  }).catch(() => {});
  // Winter Roots: an ally within 30ft gets half of a heal that came from damage dealt (a drain move).
  if (effect.amount?.fractionOfDamage && pool === 'HP' && actualHealed > 0) {
    for (const w of allyDrainHealers(target, actualHealed)) {
      await CombatAPI.abilityTrigger(w.holder.id, w.ability, w.index, w.holder.id, w.amount).catch(err => showCombatAlert(err.message, { title: w.ability }));
    }
  }
}

/** Wired into combat.js's move-popup flow as onEffectsOnly -- for a move that has
 * structured effects but none of the other handlers took it (no damage, not save-
 * or AoE-tagged): Slack Off, Rest, Yawn, Gravity... The user's own effects are
 * offered straight away; if it also affects others, pick who (multi-target-picker),
 * then offer each target's effects (asking for their save when one hinges on it).
 *
 * A self effect gated on an ENEMY's save (Guard Split: "your AC becomes the average
 * of yours and the target's, on their failed CHA save") doesn't belong to this
 * handler at all, even though its buff is self-only -- it needs a SAVE target
 * (who has to save, see the DC, roll it), not the ally multi-target picker below,
 * which is what routes it to _handleSaveTriggered instead (its own
 * trigger_saving_throw tag, same as any other save-triggered move) -- see that
 * handler's own pickSaveTarget call. If a future move needed this same self+enemy-
 * save shape WITHOUT that tag, this handler would need the same treatment -- check
 * before assuming it just works. */
/** The battle animation always comes last: after the effects popup, any area placement and every target. */
async function _handleEffectsOnly(args) {
  const ran = await _runEffectsOnly(args);
  // Nothing happened (every popup closed or cancelled): the move was never paid for, and isn't played either.
  const unpaid = pendingMove()?.combatantId === args.combatantId && pendingMove()?.moveName === args.moveName;
  if (ran !== false && !unpaid) playBattleAnimationFloating(args.speciesName);
}

async function _runEffectsOnly({ combatantId, moveName, move, computedData, speciesName }) {
  if (_rollsToHitForEffects(moveName)) return _runAttackRollEffects({ combatantId, moveName, move, computedData, speciesName });
  const ctx = { hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: null };
  // A 'beneficial' reaction (Heal Block/Strength Sap/Spectral Surge/Snatch)
  // can cancel this move's own effects entirely before they're ever
  // offered -- see waitForBeneficialReactions's own docstring for why this
  // handler specifically never opened any reaction window before. A block
  // cancels the WHOLE move, including any ally-targeting half below (e.g.
  // Tailwind-style "you and all allies"), not just the caster's own slice
  // -- a documented simplification, same "cancels the whole attack"
  // precedent block_attack already has elsewhere (Crafty Shield), since
  // this app has no mechanism to selectively cancel just one target's own
  // share of a shared effect.
  // Used as a reaction itself (Wide Guard, Light Screen...): a reaction can't be reacted to -- no window to open.
  const reaction = session?.reactingParticipantId === combatantId ? null : await waitForBeneficialReactions(combatantId, moveName);
  if (reaction?.blocked) return false;
  // Radiant Hope: its user takes "the same amount it heals others" -- so its own effects come after the allies' heals, with
  // the rolled heal filled in. They used to come first and ask how much it healed before anyone was healed (a 3v3
  // simulation, 2026-12-15).
  const selfAfter = moveEffectsFor(moveName).some(e => e.target === 'self' && e.kind === 'recoil' && e.basis === 'heal_rolled');
  if (!selfAfter) await _offerMoveEffects({ attackerId: combatantId, moveName, computedData, ctx });
  if (!moveEffectsFor(moveName).some(e => e.target !== 'self')) return;
  // Encore/Torment's own "force the creature that just targeted/hit you" --
  // a reaction move's non-self effect has no free target to pick when it's
  // still riding the SAME window that let the reactor act in the first
  // place (session.pendingReaction's own attackerId IS the only sensible
  // "a creature" these moves ever mean) -- pickMultipleTargets's free
  // choice is for every OTHER non-self effects-only move, which never has
  // a live window anchored on this combatant to read instead.
  const pr = session?.pendingReaction;
  const targetIds = (pr && pr.anchorId === combatantId && pr.attackerId)
    ? [pr.attackerId]
    : await pickMultipleTargets(combatantId, { moveName, area: _aoeAreaFor(moveName), alliesOnly: _alliesOnlyMove(moveName), enemiesOnly: _enemiesOnlyMove(moveName),
      single: _singleTargetMove(moveName), tickOnly: _areaFilterFor(moveName) });
  if (!targetIds || !targetIds.length) return;
  if (selfAfter) _healRolled = { casterId: combatantId, moveName, amounts: [] };
  const targeted = !_coversAnArea(moveName);
  for (const targetId of targetIds) {
    await _offerMoveEffects({ attackerId: combatantId, targetId, moveName, computedData, ctx, includeSelf: false, targeted });
  }
  if (selfAfter) {
    const amounts = _healRolled?.amounts || [];
    _healRolled = null;
    await _offerMoveEffects({ attackerId: combatantId, moveName, computedData,
      ctx: { ...ctx, healRolled: amounts.length ? Math.max(...amounts) : null } });
  }
}

/** A move run as an area move (several creatures, one use) that is really aimed at a set number of them -- Fire Blast's "up
 * to two creatures", Wide Slash's "up to three targets", Fossilize: targeted, so a Double Team image may take its share
 * (the user's call, 2026-12-29). */
function _aimedAtSeveral(moveName) {
  return /\bup to (?:two|three|four|five|six|\d+) (?:\w+ ){0,2}(?:creatures|targets|enemies|opponents|foes)\b/i
    .test(String(findMoveRow(moveName)?.description || '').replace(/\s+/g, ' '));
}

/** An effects-only move that takes in everyone around a point (Haze, Explosion) rather than being aimed at a creature: a
 * Double Team image doesn't help against it. */
function _coversAnArea(moveName) {
  return !!_aoeAreaFor(moveName)
    || /\b(?:all|each|every) (?:\w+ ){0,2}(?:creatures?|enemies|foes|opponents)\b/i.test(String(findMoveRow(moveName)?.description || ''));
}

/** A move for only some of the creatures in its area (migrate_effects_v110.py `areaFilter`): Magnetic Pulse's Steel types,
 * Spore Cloud's non-Grass ones, Flower Shield's Grass types, Gear Up and Magnetic Flux's Plus / Minus holders. The area
 * ticks only those -- one in metal armor (Magnetic Pulse) is still ticked by hand. null when the move has no filter. */
function _areaFilterFor(moveName) {
  const f = moveFlagsFor(moveName)?.areaFilter;
  if (!f) return null;
  const low = (xs) => (xs || []).map(t => String(t).toLowerCase());
  return (p) => {
    const types = [p?.type1, p?.type2, ...(p?.types || [])].filter(Boolean).map(t => String(t).toLowerCase());
    if (f.types && !low(f.types).some(t => types.includes(t))) return false;
    if (f.notTypes && low(f.notTypes).some(t => types.includes(t))) return false;
    if (f.abilities) {
      const has = abilityList(p?.abilities).map(a => String(a?.name || a).toLowerCase());
      if (!low(f.abilities).some(a => has.includes(a))) return false;
    }
    return true;
  };
}

/** A move used on ONE creature, with no area: "a target in range", "touch one target", "a creature", "you or an ally"
 * (Heal Pulse, Soft-Boiled, Maintenance, Yawn, Helping Hand...) -- not "all allies within range" (Safeguard, Wing Command),
 * "any creature" (Magnetic Flux) or "you and all allies". Its target picker takes one (multi-target-picker.js `single`). */
function _singleTargetMove(moveName) {
  if (_aoeAreaFor(moveName)) return false;
  const text = String(findMoveRow(moveName)?.description || '').replace(/\s+/g, ' ');
  if (/\b(?:all|each|any|every)\b(?: \w+){0,2} (?:allies|ally|creatures?|targets?)\b|\ballies\b|\bup to (?:two|three|\d)/i.test(text)) return false;
  return /\b(?:a|one|the|that) (?:\w+ )?(?:target|creature|ally)\b|\byour or an ally|\byourself or an ally/i.test(text);
}

/** The heals rolled during one Radiant Hope ({casterId, moveName, amounts}), for its user's recoil -- null otherwise. */
let _healRolled = null;

/** Resolves ONE already-picked hit ({targetId, hit, rawRoll} from
 * pickTarget/pickTargetAgain, or null if closed without picking): logs a
 * Miss, or applies damage (auto-logged server-side) and runs the ON HIT
 * secondary save if the move has one. Returns the target's id if the hit
 * actually landed (so a multi_hit_same_target loop knows who to keep
 * hitting), or null otherwise. Shared by the single-hit path, the "hit
 * again?" loop above, and _handleMultiHitAoe's per-target resolution. */
/** Magnitude's "creatures that are burrowed or in the invulnerable stage of Dig take double damage":
 * x2 when `moveName` lists (`doubleDamageVsStates`) a semi-invulnerable state the target currently holds. */
function _stateDamageMultiplier(moveName, targetId) {
  const states = moveFlagsFor(moveName).doubleDamageVsStates || [];
  const target = session?.participants?.[targetId];
  if ((target?.statuses || []).some((s) => s.kind === 'condition' && states.includes(s.apply))) return 2;
  // "burrowed": a token below the ground on the map counts as underground.
  if (states.includes('underground') && (session?.board?.tokens?.[targetId]?.z || 0) < 0) return 2;
  // Cyclone Charge: "creatures in range that are not grounded ... take double damage".
  if (target && moveFlagsFor(moveName).doubleDamageVsAirborne && !_groundedNow(targetId)) return 2;
  return 1;
}

/** Grounded right now: no way to fly (or standing in a Gravity field) and not up in the air on the map. */
function _groundedNow(pid) {
  const p = session?.participants?.[pid];
  if (!p) return true;
  const z = session?.board?.tokens?.[pid]?.z || 0;
  if (z > 0) return false;
  if (z < 0) return true; // burrowed: in the ground itself (Earthquake reaches it, whatever else it can do)
  return isGroundedIn(p, terrainsAffecting(session, pid));
}

/** Smack Down / Thousand Arrows / Graviton Beam / Roost (`ground_target`): the creature comes down to the ground; with
 * `fallDice` it takes "1d6 fall damage per 10 feet fallen" (capped at `fallMax` dice), rolled by the table. */
async function _handleGroundTarget({ casterId, targetId, effect, moveName }) {
  const target = session?.participants?.[targetId];
  const z = session?.board?.tokens?.[targetId]?.z || 0;
  if (!target || !z) return; // already on the ground (or not on the map) -- nothing to fall from
  try {
    await CombatAPI.setTokenAltitude(targetId, 0);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return;
  }
  const n = Math.min(effect.fallMax || 20, Math.floor(z / 10));
  if (!effect.fallDice || n < 1) return;
  const die = String(effect.fallDice).replace(/^1d/, 'd');
  const rolled = await promptValueRoll({ dice: `${n}${die}`, moveName, description: `${target.name} falls ${z}ft -- enter the ${n}${die} fall damage` });
  if (rolled === null || rolled <= 0) return;
  try {
    await CombatAPI.applyDamage(casterId, targetId, rolled, '', session?.participants?.[casterId]?.name || '', moveName);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

async function _resolveOneHit(combatantId, moveName, move, computedData, speciesName, picked, { damageMultiplier = 1, direct = false, selfEffects = true, area = false } = {}) {
  if (picked) damageMultiplier *= _stateDamageMultiplier(moveName, picked.targetId);
  if (!picked) return null; // "no target" / closed -- move's own cost still applied, nothing more to do
  if (picked.blocked) return null; // a reactor's block_attack effect (Protect, ...) ended this attack entirely -- routes_combat.py's own block-pending-attack already logged it (reaction-block), nothing left to do
  // Protect / Detect used again (a 16-19): the hit lands at half, on the target's VP instead of its HP.
  if (picked.reactionMultiplier) damageMultiplier *= picked.reactionMultiplier;
  const damagePool = picked.reactionPool === 'vp' ? 'vp' : 'hp';
  // Pressure: targeting it directly (the first hit of a single-target move, hit or miss) costs the move's VP again.
  if (direct) await _abilityTargetedTriggers(combatantId, picked.targetId, move);
  if (!picked.hit) {
    await _abilityEventTriggers(combatantId, 'attack_missed', picked.targetId); // Analytic
    // Miss -- VP already spent when the move was confirmed, nothing else to
    // do mechanically, but it still belongs in the shared log (a Miss never
    // reaches the server otherwise -- apply-damage is only ever called on a
    // Hit, see below).
    const targetName = session?.participants?.[picked.targetId]?.name || '?';
    const attackerName = session?.participants?.[combatantId]?.name || '?';
    CombatAPI.logEvent({
      type: 'miss', actorId: combatantId, actorName: attackerName, targetId: picked.targetId, targetName, move: moveName,
      text: `${attackerName} used ${moveName} on ${targetName} -- Miss`,
    }).catch(() => {});
    // No popup here (see the user's own call: the players already know how a Miss reads,
    // it's right there in the shared battle log -- a modal for every routine result is
    // noise, not help). A miss can still trigger effects that don't need a hit (High Jump
    // Kick's self-prone).
    await _offerMoveEffects({
      attackerId: combatantId, targetId: picked.targetId, moveName, computedData, includeSelf: selfEffects,
      ctx: { hit: false, attackRoll: picked.attackRoll ?? null, crit: false },
    });
    return null;
  }

  const { targetId, rawRoll } = picked;
  // (several attacks in one: the picker already added the modifier -- once per move, see target-picker.js)
  const damageModifier = picked.modifierIncluded ? 0 : (computedData.damageBonus || 0);
  const moveType = (move && move.type) || '';

  // What the recorded rolls say this hit triggered: natural-roll thresholds, a crit,
  // the secondary save's failure margin, plain on-hit effects. Computed BEFORE
  // applyDamage below (this used to run after it, purely for _offerMoveEffects's
  // own ctx) so a definite crit can be recorded on the damage log entry itself --
  // Lucky Chant's own 'damaged' reaction needs to read it back from there, since
  // the REACTOR's own client has no other way to know whether the hit that just
  // landed on THEM was a crit (that's only ever computed on the ATTACKER's device).
  const categories = moveCategoriesFor(moveName);
  const attackRoll = picked.attackRoll ?? null;
  // Not just the fixed category -- a status-granted guarantee (Laser
  // Focus/Lock-On/Mind Reader) skips the attack-roll step exactly the same
  // way (see _guaranteedHitFor), and this value feeds evaluateEffect's own
  // natural_roll/crit checks below (`ctx.guaranteedHit`) -- reading only
  // the category here left those checks falling through to 'manual' for a
  // status-guaranteed hit instead of the correct 'no' (there was never a
  // roll to have crossed a threshold or crit on).
  const guaranteedHit = _guaranteedHitFor(combatantId, categories, moveName);
  const attacker = session?.participants?.[combatantId];
  let crit = false; // a guaranteed hit with no roll entered can't crit
  // A guaranteed hit still rolls -- only to see whether it crits (target-picker.js's crit roll), so a roll counts here too.
  if (!guaranteedHit || attackRoll !== null) {
    // undefined (not false) when the roll wasn't entered, so a crit-only effect asks a human.
    // effectiveStats, not the raw record -- a live crit-range status (Focus Energy) has to
    // actually change whether this roll counts, not just show up as a number on the card.
    // Fortune Ring: a move used from inside one lowers the crit DC by its level-scaled amount.
    // Limit Break's own "scores a critical hit on 18-20" (critBonus) widens it for this attack only.
    crit = attackRoll === null ? undefined : _isCritRoll(combatantId, moveName, attackRoll);
  }
  // Laser Focus overrides whatever the roll says (there may be no roll at all, see
  // guaranteedHit above) -- computed here too (consumed further down, only once the
  // hit's actually resolved) since it also affects the `crit` this damage log gets.
  const laserFocusId = guaranteedCritStatusId(attacker);
  if (laserFocusId) crit = true;
  // Several attacks in one (Bubble): the picker checked each attack's crit itself (Laser Focus on the first only).
  if (typeof picked.crit === 'boolean') crit = picked.crit;

  let damageDealt, targetFainted, rawDamageDealt, lastTypeMultiplier = null;
  let imageTook = false; // Double Team's image took the hit: nothing else of it reaches the target either
  try {
    // No "N damage applied" popup -- it's already in the shared battle log
    // (routes_combat.py's _apply_damage_to_target logs it server-side, same as
    // every damage application here); see the user's own "less tooltip noise" call.
    // damageApplied (post type-multiplier) is captured for a `heal` effect's own
    // fractionOfDamage amount (Absorb, Drain Punch, ...) -- see _offerMoveEffects's
    // own apply loop. damageMultiplier (Wide Guard's own reaction, see
    // _handleMultiHitAoe) scales the raw total BEFORE type-effectiveness --
    // multiplication commutes, so this is equivalent to scaling the server's
    // own post-type-multiplier result, just one round trip cheaper.
    const rawTotal = rawRoll + damageModifier;
    const finalDamage = damageMultiplier !== 1 ? Math.floor(rawTotal * damageMultiplier) : rawTotal;
    // The hit with its abilities (Sturdy first, then reactions, Rough Skin, Moxie...) -- see _landHit.
    const dmgResult = await _landHit({ attackerId: combatantId, targetId, damage: finalDamage, moveType, speciesName, moveName, move,
      crit: !!crit, pool: damagePool, attackRoll, isAttack: !area });
    damageDealt = dmgResult?.damageApplied;
    targetFainted = dmgResult?.targetFainted;
    lastTypeMultiplier = dmgResult?.multiplier ?? null;
    imageTook = !!dmgResult?.decoyTook;
    rawDamageDealt = finalDamage; // before the type chart -- Spud Bomb's "an equal amount" of fire damage
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
    return null;
  }

  // Some moves land a hit AND separately make the hit creature save against
  // a secondary consequence (e.g. Temporal Fang: damage on the attack roll,
  // then the hit target saves against being slowed) -- distinct from a pure
  // save move (no attack roll at all, see _handleSaveTriggered), per the
  // user's own explicit correction that "trigger saving throw" can't be
  // assumed to skip the attack roll. Only reachable once the attack already
  // landed, since a Miss never applies damage in the first place.
  let save = null;
  if (imageTook) {
    // (as good as passed: nothing that hangs on a failed save happens)
    if (categories.includes('trigger_saving_throw_on_hit')) save = { passed: true, failBy: null };
  } else if (categories.includes('trigger_saving_throw_on_hit')) {
    const outcome = await _handleSecondarySave(combatantId, targetId, moveName, computedData);
    // Closed without declaring = no save result (nothing that hinges on one gets offered).
    save = { passed: outcome ? outcome.passed : true, failBy: outcome?.failBy ?? null };
  }

  // Laser Focus/Lock-On/Mind Reader are spent the moment this attack actually
  // resolves -- hit or miss was never in question, but the crit/guaranteed-hit
  // itself only happens once. Consumption deliberately stays here (after
  // damage/the secondary save, not up where `crit` itself was computed) --
  // only a hit that actually went through should spend either status.
  if (laserFocusId) {
    CombatAPI.useStatus(combatantId, laserFocusId).catch(() => {});
  }
  const guaranteedHitId = guaranteedHitStatusId(attacker);
  if (guaranteedHitId) {
    CombatAPI.useStatus(combatantId, guaranteedHitId).catch(() => {});
  }
  await _offerMoveEffects({
    attackerId: combatantId, targetId: imageTook ? null : targetId, moveName, computedData, includeSelf: selfEffects,
    ctx: { hit: true, attackRoll, guaranteedHit, crit, save, damageDealt, targetFainted, rawDamage: rawDamageDealt, imageTook },
  });
  return targetId;
}

/** Energize/Enervation Ray's own `damage_vp` tag ("this move's damage
 * drains VP, not HP") -- a thin wrapper around CombatAPI.applyDamage that
 * reads the tag and threads the right pool through, so every EXISTING
 * save-triggered damage call site (_handleSaveTriggered's single target,
 * _handleMultiHitAoe's own loop) gets VP-pool support for free instead of
 * needing its own branch. The tag survives migration untouched (nothing in
 * `tag_for` derives it from any effect kind, so rebuild_categories never
 * retires it) -- already-reliable, already-present data, not something
 * this pass had to add. The hit goes through _landHit, so a save move's or an area move's damage runs the same abilities
 * as a single-target attack (Sturdy, Rough Skin, Static, Moxie...). */
async function _applyPrimaryDamage(casterId, targetId, diceRoll, moveType, speciesName, moveName, crit = false, poolOverride = null) {
  const pool = poolOverride || (moveCategoriesFor(moveName).includes('damage_vp') ? 'vp' : 'hp');
  return _landHit({ attackerId: casterId, targetId, damage: diceRoll, moveType, speciesName, moveName, crit, pool });
}

/** One move's damage landing on one creature, with every ability around it -- single-target attacks, area moves and save
 * moves alike: the target's (or an ally's) Sturdy / Fur Coat / Friend Guard is asked BEFORE the hit (off a server
 * preview of its real size, so a knockout it prevents never happens and never fires Moxie / Beast Boost), then the hit,
 * the 'damaged'-family reactions (Attract, Lucky Chant...), melee retaliation, and the on-hit abilities (Rough Skin,
 * Static, Flame Body, Poison Touch, Moxie, Aftermath...). `isAttack`: an attack aimed at it that hit (not an area's or a
 * hold's damage; a save move asks before it gets here) -- the target's Double Team image may take it. Returns apply-damage's result; throws if the hit is refused. */
async function _landHit({ attackerId, targetId, damage, moveType, speciesName, moveName, move = null, crit = false, pool = 'hp', attackRoll = null, isAttack = false }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  const hpBefore = target?.currentHP; // Sturdy: was the hit at least half its HP?
  const drain = moveCategoriesFor(moveName).includes('drain');
  let soften = null;
  const other = target && targetId !== attackerId;
  const maySoften = other && pool !== 'vp' && _mayBeSoftened(target);
  const mayDecoy = other && isAttack && (target.statuses || []).some(s => s.kind === 'condition' && s.apply === 'concentrating');
  const preview = maySoften || mayDecoy
    ? (await CombatAPI.previewDamage(attackerId, targetId, damage, moveType, moveName, !!crit, pool))?.data || {} : {};
  const decoyMove = mayDecoy && preview.damageApplied > 0 ? await _askDecoy(attacker, target, preview.decoy, moveName) : null;
  if (maySoften && !decoyMove) {
    const row = findMoveRow(moveName) || move || {};
    soften = await _abilityDamageReactions({
      attacker, target, damageDealt: preview.damageApplied,
      event: { melee: isMeleeMoveRow(row), moveType: (move && move.type) || row.type || moveType || '', damaging: (preview.damageApplied ?? 0) > 0,
        vulnerable: (preview.multiplier ?? 1) > 1, attackRoll, hpBefore: preview.hpBefore ?? hpBefore,
        damageDealt: preview.damageApplied, drain },
    });
  }
  const dmgResult = await CombatAPI.applyDamage(attackerId, targetId, damage, moveType, speciesName, moveName, !!crit, pool, soften, decoyMove);
  // The image took it: the target was never touched -- no reactions to damage, no Rough Skin / Static, no Poison Touch
  // (the user's call, 2026-12-28).
  if (dmgResult?.decoyTook) { _playPendingAnimation(); return dmgResult; }
  // 'damaged'-family reactions fire right here -- after the damage lands, before anything else about this hit.
  await waitForDamagedReactions(targetId, attackerId, moveName);
  _playPendingAnimation(); // the move's animation, now every reaction to the hit is over
  await _maybeMeleeRetaliate(attackerId, targetId, moveName);
  // The server's own HP before / after (this device's copy may lag a hit behind on a multi-hit move).
  await _abilityHitTriggers({ attackerId, targetId, moveName, move, attackRoll, damageDealt: dmgResult?.damageApplied,
    typeMultiplier: dmgResult?.multiplier ?? null, hpBefore: dmgResult?.hpBefore ?? hpBefore, hpAfter: dmgResult?.hpAfter ?? null,
    crit: !!crit, targetFainted: !!dmgResult?.targetFainted, drain });
  return dmgResult;
}

/** Double Team: "when an enemy hits you with an attack, roll a d4. On a 3 or 4, the image takes all the damage for you and
 * disappears" -- the die is asked on the screen of whoever controls the target, before the hit lands. It works against
 * every move aimed at the target (Will-O-Wisp, Thunder Wave...), not against an area move, which catches the target and
 * its image alike: damage from one asks for the usual concentration save (the user's call, 2026-12-29). The server's
 * preview says whether there's an image to ask about (`decoy`; none against Truesight). Returns the move whose image
 * takes the hit, or null. */
async function _askDecoy(attacker, target, decoy, moveName) {
  if (!decoy) return null;
  const rolled = await _askOwnerOf(target, 'roll', {
    dice: `1${decoy.die}`, moveName: decoy.moveName,
    description: `${target.name}'s ${decoy.moveName} -- ${attacker?.name || 'An enemy'}'s ${moveName} hits. Roll a ${decoy.die}: on ${decoy.min}+ the image takes it instead and disappears.`,
  }, `${target.name}'s ${decoy.moveName} roll (${decoy.die})`);
  return rolled != null && rolled >= decoy.min ? decoy.moveName : null;
}

/** A targeted move outside _landHit -- no damage, or a save move about to land: whether the target's Double Team image
 * takes it (asked for here, and gone if so). `damage`: what's about to hit, when there is some -- none that does nothing
 * (an immunity) is asked about. */
async function _imageTakesMove(attackerId, targetId, moveName, { damage = 0, moveType = '', pool = 'hp' } = {}) {
  const target = session?.participants?.[targetId];
  if (!target || targetId === attackerId
    || !(target.statuses || []).some(s => s.kind === 'condition' && s.apply === 'concentrating')) return false;
  try {
    const preview = (await CombatAPI.previewDamage(attackerId, targetId, damage, moveType, moveName, false, pool))?.data;
    if (!preview?.decoy || (damage > 0 && !(preview.damageApplied > 0))) return false;
    const attacker = session?.participants?.[attackerId];
    const decoyMove = await _askDecoy(attacker, target, preview.decoy, moveName);
    if (!decoyMove) return false;
    const res = await CombatAPI.applyDamage(attackerId, targetId, 0, moveType, attacker?.speciesName || '', moveName, false, pool, null, decoyMove);
    if (!res?.decoyTook) return false;
    _playPendingAnimation();
    return true;
  } catch (err) {
    showCombatAlert(err.message, { title: moveName });
    return false;
  }
}

/** Wired into combat.js's move-popup flow as onMultiHitAoe -- for moves
 * tagged multi_hit_aoe (Judgment, Meteor Swarm, etc.), where one move-use
 * hits every creature caught in an area at once. This app has no
 * positional range-checking (see battle-map-popup.js's own deferred
 * range/distance note), so a human picks who was actually in range
 * (multi-target-picker.js), then each selected target gets resolved one at
 * a time via whichever mechanic the move already uses for a single target
 * -- a shared save (confirmSecondarySave, same DC for everyone since it's
 * one caster's move) if the move is ALSO TRIGGER SAVING THROW (Judgment:
 * one DEX save per creature in the circle), or its own attack roll
 * (pickTargetAgain + _resolveOneHit) otherwise (Meteor Swarm: "make as
 * many ranged attacks as there are targets"). */
/** The battle animation plays once, after the area is placed and every target is resolved -- not inside each target's
 * damage popup. */
async function _handleMultiHitAoe(args) {
  if ((await _runMultiHitAoe(args)) !== false) playBattleAnimationFloating(args.speciesName);
}

/** A save move whose text gives "half as much on a success" (Hydro Pump, Earthquake, Self-Destruct...): a passed save
 * still takes half the rolled damage. */
const HALF_ON_SAVE_RE = /\bhalf of (?:that|it) on (?:a |the )?(?:succ|save|pass)|\bhalf (?:as much|(?:the )?damage)\b[^.]*?\b(?:on ?(?:a |the )?(?:succ|save|pass)|without)|\bsuccess(?:ful+(?:ly)?)?(?: save)?,? (?:they|it|the target|creatures)? ?(?:take|takes) half\b|\bhalf (?:damage )?on (?:a )?success/i;
function _halvesOnSave(moveName) {
  return HALF_ON_SAVE_RE.test(String((findMoveRow(moveName) || {}).description || ''));
}

/** Smokescreen's wall (a line from the caster -- multi-target-picker.js), as a zone on the map (routes_combat.py's set-terrain with cells): it lasts the move's
 * duration ("1 minute" -> 10 rounds) and, for a concentration move, ends with that concentration. */
async function _placeWallZone(casterId, moveName, wall) {
  if (!wall?.cells?.length) return;
  const row = findMoveRow(moveName) || {};
  const dur = String(row.duration || '').toLowerCase().match(/(\d+)\s*(minute|hour|round|turn)/);
  const rounds = dur ? Number(dur[1]) * (dur[2] === 'minute' ? 10 : dur[2] === 'hour' ? 600 : 1) : null;
  const caster = session?.participants?.[casterId];
  try {
    await CombatAPI.setTerrain(moveName, String(row.description || ''), {
      ...(rounds ? { rounds } : {}), sourceId: casterId, sourceName: caster?.name, cells: wall.cells, moveName,
      props: _isConcentrationMove(moveName) ? { concentration: true } : undefined,
    });
  } catch (err) {
    showCombatAlert(err.message, { title: moveName });
  }
}

/** An area move with several impact points (`impactPoints` -- Draco Meteor: "Choose 3 points within range ... If a
 * creature is in multiple impact zones, it makes a saving throw for each zone"): each impact is placed in turn (the ones
 * already down outlined, never the same square) and resolved on its own -- its own saves, its own damage roll. The
 * move's self effects (Draco Meteor's disadvantage on the next attack) come once, after the last. */
async function _runMultiHitAoe(args) {
  const { combatantId, moveName, computedData } = args;
  const impacts = Number(moveFlagsFor(moveName).impactPoints) || 1;
  if (impacts <= 1) return _runAreaOnce(args);
  const base = _aoeAreaFor(moveName);
  const centers = [];
  let total = 0, landed = false;
  for (let i = 1; i <= impacts; i++) {
    const res = await _runAreaOnce({ ...args, impact: {
      area: base && { ...base, title: `${moveName} -- impact ${i} of ${impacts}`, otherCenters: [...centers] },
      onCenter: (c) => { if (c) centers.push(c); },
    } });
    if (res?.cancelled) return false; // a reaction made it fail -- nothing more of it
    if (res?.landed) { landed = true; total += res.total || 0; continue; }
    if (i < impacts && !(await showCombatConfirm(`Impact ${i} of ${impacts} of ${moveName} caught nobody. Place the next one, or stop here?`,
      { title: moveName, yesLabel: 'Next impact', noLabel: 'Stop' }))) break;
  }
  if (landed && moveEffectsFor(moveName).some(e => e.target === 'self')) {
    await _offerMoveEffects({
      attackerId: combatantId, moveName, computedData,
      ctx: { hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: null, damageDealt: total },
    });
  }
  return landed ? true : false;
}

/** One area of an area move: who's in it, then the saves (all at once) or an attack roll each. `impact` -- one of a
 * Draco Meteor's points (_runMultiHitAoe): its own area to place, and its self effects left to the caller. Returns false
 * when nobody was in it (or a reaction cancelled it: {cancelled}), else {landed: true, total}. */
async function _runAreaOnce({ combatantId, moveName, move, computedData, speciesName, impact = null }) {
  // Partial cover: one step down for a save move or a sure hit; one that rolls to hit keeps disadvantage on the roll
  // (the attack popup's cover resolver), so the picker leaves its hits as they are.
  const rollsToHit = !moveCategoriesFor(moveName).includes('trigger_saving_throw') && !moveCategoriesFor(moveName).includes('guaranteed_hit');
  let targetIds = await pickMultipleTargets(combatantId, { moveName, area: impact ? impact.area : _aoeAreaFor(moveName), partialCoverAs: rollsToHit ? 'disadvantage' : 'edge', enemiesOnly: _enemiesOnlyMove(moveName), tickOnly: _areaFilterFor(moveName) });
  impact?.onCenter?.(targetIds?.center || null);
  // A wall (Smokescreen) stays on the map as a zone for the move's duration -- held up by its concentration if it has one.
  if (targetIds?.wall) await _placeWallZone(combatantId, moveName, targetIds.wall);
  if (!targetIds || !targetIds.length) return !!targetIds?.wall; // closed / nobody picked -- move's own cost still applied
  // A line's or cone's targets only on the edge of it (line-area.js / cone-area.js, the user's rule 2026-10-14): they
  // save for nothing, or take half damage -- and the move's effects -- on a failure.
  const edgeIds = new Set(targetIds.edgeIds || []);
  // Why a target is on the edge: the area's own edge, or partial cover pushing a hit down a step (the user's rule 2026-10-15).
  const coverEdge = targetIds.coverEdge || {};
  const edgeWhere = (id) => coverEdge[id]
    ? `partly behind cover from ${attackerName}'s ${moveName} (${coverEdge[id]})` : `on the edge of ${attackerName}'s ${moveName}`;
  const edgeNote = (id) => coverEdge[id]
    ? `${coverEdge[id]} from ${attackerName}'s ${moveName}` : `On the edge of ${attackerName}'s ${moveName}`;
  // Purgatory: a passed save still loses all of it (only the stat wipe is saved against) -- the move's damageOnSave flag
  const halvesOnSave = moveFlagsFor(moveName).damageOnSave === 'full' ? 'full' : _halvesOnSave(moveName);

  // Reactions (the user's call, 2026-11-13 -- as with a single attack): a save move opens one window for every creature
  // in the area, held open while the saves come in and the damage is rolled (_openAreaReactions / _resolveAreaSaves). A
  // move that rolls to hit (or always hits) goes creature by creature through the attack popup, which opens each one's
  // own window while its attack is rolled (target-picker.js) -- a Wide Guard used there halves the rest of the move too.
  const isSaveTriggered = moveCategoriesFor(moveName).includes('trigger_saving_throw');
  const guaranteedHit = moveCategoriesFor(moveName).includes('guaranteed_hit');
  const attackModifier = computedData.attackBonus || 0;
  const damageModifier = computedData.damageBonus || 0;
  const dc = computedData.moveDC ?? 0;
  const hasDamage = !!computedData.damageDice;
  const moveType = (move && move.type) || '';
  const attackerName = session?.participants?.[combatantId]?.name || '?';
  const damageNotes = _targetDamageNotes(moveName);
  // Summed across every target this blast actually damaged -- a self-only
  // `heal` effect with fractionOfDamage (Parabolic Charge, Tera Drain) heals
  // off the WHOLE AoE's total, never one target's own share, so it's offered
  // once after the loop (see below) instead of the old "self effects ride
  // along with the first target's own popup" shortcut -- that shortcut never
  // actually depended on the first target's own save result either (a
  // self-effect gated on save_fail always falls back to 'manual' regardless,
  // see _offerMoveEffects's own verdictsFor), so no existing move's behavior
  // changes, only the popup timing (self effects are now their own popup, at
  // the end, instead of bundled into target #1's). Only wired for the
  // save-triggered branch below -- no current guaranteed-hit AoE move (the
  // `else` branch, which defers to _resolveOneHit) has a fractionOfDamage
  // self-heal, so that path's damage isn't summed here.
  let totalDamageDealt = 0;
  let areaRoll = null; // the damage dice rolled once for the whole area (Harmony Breath's allies heal off it)

  // A save move: every creature's save at once, each dealt with as it comes in (_resolveAreaSaves)
  if (isSaveTriggered) {
    const react = await _openAreaReactions(combatantId, moveName, targetIds);
    const res = await _resolveAreaSaves({
      combatantId, moveName, computedData, targetIds, edgeIds, edgeWhere, edgeNote, halvesOnSave, react,
      speciesName, moveType, attackerName, dc, hasDamage, damageModifier,
    });
    if (res.cancelled) return impact ? { cancelled: true } : false; // a reaction made it fail -- nothing more of it
    totalDamageDealt = res.total;
    areaRoll = res.rolled ?? null;
  }
  let carriedMultiplier = 1; // Wide Guard, used on one creature's attack: the rest of the move is halved too
  for (const targetId of (isSaveTriggered ? [] : targetIds)) {
    const target = session?.participants?.[targetId];
    if (!target) continue;

    // Shock Wave-style area moves: guaranteed to hit everything in the area,
    // so each selected target goes straight to its damage roll -- but one only
    // on the edge of the cone makes a Dexterity save first (the move has no
    // save of its own): nothing on a success, half damage on a failure.
    let edgeMultiplier = 1;
    if (edgeIds.has(targetId)) {
      const outcome = await confirmSecondarySave(target, target.name, {
        dc, hasDamage: false, ability: 'DEX', title: 'Saving Throw', moveUser: session?.participants?.[combatantId],
        note: `${edgeNote(targetId)}: a success means it misses ${target.name} entirely; a failure means half damage.`,
      });
      if (!outcome) continue;
      CombatAPI.logEvent({
        type: 'save', actorId: combatantId, actorName: attackerName, targetId, targetName: target.name,
        text: outcome.passed
          ? `${target.name} was ${edgeWhere(targetId)} and dodged it${_saveRollNote(outcome)}`
          : `${target.name} was ${edgeWhere(targetId)} and failed the saving throw${_saveRollNote(outcome)} -- half damage`,
      }).catch(() => {});
      if (outcome.passed) continue;
      edgeMultiplier = 0.5;
    }
    const picked = await pickTargetAgain(target, target.name, { attackModifier, damageModifier, speciesName: '', guaranteedHit, attacker: session?.participants?.[combatantId], moveName, damageDice: computedData.damageDice, damageNotes, moveModValue: computedData.highestMod, nextTierDice: computedData.nextTierDice, abilityDice: computedData.abilityDice, });
    await _resolveOneHit(combatantId, moveName, move, computedData, speciesName, picked, { damageMultiplier: carriedMultiplier * edgeMultiplier, area: !_aimedAtSeveral(moveName) });
    // (Protect used again only spares its own user -- to VP --, not the rest)
    if (picked?.reactionMultiplier && picked.reactionPool !== 'vp') carriedMultiplier = picked.reactionMultiplier;
  }

  if (impact) return { landed: true, total: totalDamageDealt }; // (its self effects: once, after the last impact)
  if (isSaveTriggered && moveEffectsFor(moveName).some(e => e.target === 'self')) {
    await _offerMoveEffects({
      attackerId: combatantId, moveName, computedData,
      ctx: { hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: null, damageDealt: totalDamageDealt },
    });
  }
  // Harmony Breath's own "allied creatures caught in the blast heal for
  // half the amount rolled" -- a SEPARATE multi-target picker for whichever
  // allies were ALSO in the cone (this app has no team/faction concept, so
  // a human picks, same as every other AoE-membership case here), healed
  // off the SAME totalDamageDealt the hostile loop above already summed --
  // one shared roll resolved once for the whole blast, not a second roll
  // just for allies. Gated on the move actually having a non-self heal
  // effect, so this extra prompt never shows for any other AoE move.
  if (isSaveTriggered && moveEffectsFor(moveName).some((e) => e.kind === 'heal' && e.target !== 'self')) {
    const allyIds = await pickMultipleTargets(combatantId, { moveName, area: _aoeAreaFor(moveName), alliesOnly: true, tickOnly: _areaFilterFor(moveName) });
    if (allyIds && allyIds.length) {
      for (const allyId of allyIds) {
        await _offerMoveEffects({
          // "half the amount rolled + MOVE": the one roll, not every enemy's damage added up (the AoE audit, 2026-12-03)
          attackerId: combatantId, targetId: allyId, moveName, computedData,
          ctx: { hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: null, damageDealt: areaRoll ?? 0 },
          includeSelf: false,
        });
      }
    }
  }
}

/** An area move's saves, all at once (the user's call after the 2026-11-12 playtest -- it used to be one creature at a
 * time, back and forth between the attacker and every target). Every creature another player controls gets its save on
 * that player's screen straight away (prompt-ask, all in one go); the rest -- this player's own, or nobody's -- are asked
 * here in between. Each answer is dealt with the moment it's in: the damage (rolled once, for everyone, the first time a
 * creature takes some -- all of it, half or none by its save), the log line, the move's effects on it. A panel shows who
 * has answered and whose screen the others are waiting on. Returns the damage dealt in all (a drain heals off it). */
async function _resolveAreaSaves({ combatantId, moveName, computedData, targetIds, edgeIds, edgeWhere, edgeNote, halvesOnSave,
  react, speciesName, moveType, attackerName, dc, hasDamage, damageModifier }) {
  const me = _currentTrainerName();
  // What the reactions did (react: _openAreaReactions): Wide Guard halves everyone's share; Protect used again (half, to
  // VP) only its own user's; a block (Protect...) takes the creatures it protects out of the move.
  let damageMultiplier = 1;
  let vpHalfIds = new Set();
  let cancelled = false; // the attacker cancelled the move after a reaction
  let landing = null;    // the wait before the move lands (gate), once started
  const ability = _saveAbilityFor(moveName);
  const aimed = _aimedAtSeveral(moveName); // a Double Team image may take its creature's share
  const mover = session?.participants?.[combatantId] || null;
  const applyHint = moveEffectsFor(moveName).length ? '' : ' -- apply its effect';
  // state: 'remote' (on its player's screen) -> 'ready' (answered) -> 'done'; 'here' (to ask on this screen) -> 'asking'
  // -> 'ready'; 'skipped' (a save closed without an answer, or no damage roll entered)
  const entries = targetIds.map(id => session?.participants?.[id]).filter(Boolean).map(t => ({
    id: t.id, edge: edgeIds.has(t.id), player: '', promptId: null, askedAt: 0, outcome: null, state: 'here', note: '',
  }));
  const nameOf = id => session?.participants?.[id]?.name || '?';
  const opts = e => ({
    dc, ability, title: `Saving Throw: ${moveName}`, vsCondition: _saveVsCondition(moveName),
    note: e.edge ? `${edgeNote(e.id)}: a success means it misses ${nameOf(e.id)} entirely; a failure means ${hasDamage ? 'half damage and ' : ''}its effects.` : '',
  });

  // Every other player's creatures: asked on their screens, all at once
  await Promise.all(entries.map(async (e) => {
    const owner = session?.participants?.[e.id]?.owner || '';
    if (!owner || owner === me) return;
    try {
      const promptId = (await CombatAPI.askPrompt(e.id, 'save', { affectedId: e.id, moveUserId: combatantId, opts: opts(e) }, me))?.promptId;
      if (promptId) Object.assign(e, { promptId, askedAt: Date.now(), state: 'remote', player: owner });
    } catch { /* asked here instead */ }
  }));

  const panel = _areaSavePanel({ moveName, dc, ability, entries, onEnterHere: (e) => {
    if (e.state !== 'remote') return;
    CombatAPI.clearPrompt(e.promptId).catch(() => {}); // closes it on their screen
    e.state = 'here';
  }, onCancel: () => { cancelled = true; closeSavePicker(); } }); // (a save or the damage roll it was asking here goes too)

  const applyOutcome = (out) => {
    for (const b of out?.blocks || []) {
      for (const e of entries.filter(x => (b.anchors || []).includes(x.id) && x.state !== 'done' && x.state !== 'skipped')) {
        e.blockedBy = `${b.blockerName} blocked it`;
        if (e.state === 'remote' || e.state === 'here') { // (asked here / answered meanwhile: left out in deal)
          if (e.promptId) CombatAPI.clearPrompt(e.promptId).catch(() => {});
          e.state = 'skipped';
          e.note = `protected -- ${e.blockedBy}`;
        }
      }
    }
    if (out?.multiplier) {
      if (out.pool === 'vp') vpHalfIds = new Set(out.anchors || []);
      else damageMultiplier = out.multiplier;
    }
  };
  if (react) {
    // A reaction just ended while the saves were out: what it did, and a way to cancel the move if it made it fail
    react.afterReaction = () => {
      const out = react.handle.outcome();
      applyOutcome(out);
      const names = (out.reactorIds || []).map(nameOf).join(', ');
      panel.setNote(`⚡ ${names || 'A reaction'} reacted. Carry on -- or cancel the move if the reaction made it fail.`);
    };
    react.status = () => panel.render();
  }

  // Before anything of the move lands (the first damage or effect): waits out whoever may still react -- the window was
  // held open while the saves came in and the damage was rolled. Someone who reacted at the last moment: land it, or
  // cancel. False -- cancelled.
  const gate = () => {
    if (!react) return Promise.resolve(!cancelled);
    if (!landing) {
      landing = (async () => {
        const out = await react.handle.finish((status) => {
          if (status.closed) { hideReactionPause(); return; } // a popup that opened meanwhile isn't left under it
          if (!status.opened) return;
          const rid = status.session?.reactingParticipantId;
          showReactionPause(status, rid
            ? { aside: _myParticipantIds.has(rid) }
            : { text: `Waiting for possible reactions before ${moveName} lands…` });
        });
        react.stop();
        applyOutcome(out);
        const blockers = new Set((out.blocks || []).map(b => b.blockerId));
        const late = (out.reactorIds || []).slice(react.seenReactors || 0).filter(id => !blockers.has(id));
        if (late.length && !cancelled) {
          const go = await showCombatConfirm(`${late.map(nameOf).join(', ')} reacted to ${moveName}. Land the move now -- or cancel it, if the reaction made it fail?`,
            { title: 'Reaction', yesLabel: 'Land it', noLabel: 'Cancel the move' });
          if (!go) cancelled = true;
        }
        panel.render();
        return !cancelled;
      })();
    }
    return landing;
  };
  const leaveOut = (e, why) => { e.state = 'skipped'; e.note = why; };

  let damageRoll = null; // rolled once, the first time a creature takes damage
  let total = 0;
  const log = (e, text) => CombatAPI.logEvent({
    type: 'save', actorId: combatantId, actorName: attackerName, targetId: e.id, targetName: nameOf(e.id), text,
  }).catch(() => {});

  // One answer: the damage, the log line and the move's effects on that creature
  const deal = async (e) => {
    const target = session?.participants?.[e.id];
    if (!target) { e.state = 'skipped'; e.note = 'left the battle'; return; }
    commitMove(); // a save was made -- the move is paid for now (move-commit.js)
    if (e.blockedBy) { leaveOut(e, `protected -- ${e.blockedBy}`); return; }
    const outcome = e.outcome;
    const passed = !!outcome.passed;
    const rollNote = _saveRollNote(outcome);
    if (e.edge && passed) {
      log(e, `${target.name} was ${edgeWhere(e.id)} and dodged it${rollNote}`);
      e.note = `dodged it${rollNote}`;
      e.state = 'done';
      return; // nothing happens to it -- no damage, no effects
    }
    // Its share: all of it on a failure; half on the edge of a line or cone, or on a pass against a "half as much on a
    // success" move (unless Magic Guard...); none on any other pass.
    const share = !hasDamage ? 0 : e.edge ? 0.5 : !passed ? 1 : halvesOnSave === 'full' ? 1
      : (halvesOnSave && !noDamageOnPassedSave(target)) ? 0.5 : 0;
    let dealt = null;
    if (share > 0 && damageRoll === null) {
      // A flat amount ("20 flat damage" -- Sonic Boom) is nothing to roll
      damageRoll = /^\d+$/.test(String(computedData.damageDice || '')) ? Number(computedData.damageDice)
        : await promptAreaDamageRoll({ moveName, damageModifier, damageDice: computedData.damageDice, abilityDice: computedData.abilityDice });
      if (damageRoll === null) { // closed without a roll: this one's left out (asked again for the next)
        e.state = 'skipped';
        e.note = `${passed ? 'passed' : 'failed'}${rollNote} -- no damage roll entered, nothing applied`;
        return;
      }
    }
    // The move lands from here on: not before the reactions are over (a block may have taken this one out meanwhile)
    if (!(await gate())) { leaveOut(e, 'move cancelled'); return; }
    if (e.blockedBy) { leaveOut(e, `protected -- ${e.blockedBy}`); return; }
    if (e.edge) log(e, `${target.name} was ${edgeWhere(e.id)} and failed the saving throw${rollNote}${hasDamage ? ' -- half damage' : ''}`);
    if (share > 0) {
      try {
        const rawTotal = damageRoll + damageModifier;
        const vpHalf = vpHalfIds.has(e.id);
        const m = (vpHalf ? 1 : damageMultiplier) * _stateDamageMultiplier(moveName, e.id) * (vpHalf ? 0.5 : 1) * share;
        const finalDamage = m !== 1 ? Math.floor(rawTotal * m) : rawTotal;
        if (aimed && await _imageTakesMove(combatantId, e.id, moveName, { damage: finalDamage, moveType,
          pool: vpHalf || moveCategoriesFor(moveName).includes('damage_vp') ? 'vp' : 'hp' })) {
          e.note = `${passed ? 'passed' : 'failed'}${rollNote} -- its image took it`;
          e.state = 'done';
          return; // nothing of the move reaches it
        }
        const dmgResult = await _applyPrimaryDamage(combatantId, e.id, finalDamage, moveType, speciesName, moveName, false,
          vpHalf ? 'vp' : null);
        if (Number.isFinite(dmgResult?.damageApplied)) { dealt = dmgResult.damageApplied; total += dealt; }
        if (passed) log(e, `${target.name} succeeded the saving throw against ${attackerName}'s ${moveName}${rollNote}, but still takes ${share < 1 ? 'reduced ' : ''}damage`);
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
    } else if (passed) {
      log(e, `${target.name} succeeded the saving throw against ${attackerName}'s ${moveName}${rollNote}`);
    } else if (!e.edge) {
      log(e, `${target.name} failed the saving throw against ${attackerName}'s ${moveName}${rollNote}${applyHint}`);
    }
    e.note = `${passed ? 'passed' : 'failed'}${rollNote}${dealt !== null ? ` -- ${dealt} damage` : ''}`;
    panel.render();
    // This creature's own (non-self) effects -- the move's self effects come once, after everyone (_runMultiHitAoe)
    await _offerMoveEffects({
      attackerId: combatantId, targetId: e.id, moveName, computedData,
      ctx: { hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: { passed, failBy: outcome.failBy ?? null, saveRoll: outcome.saveRoll ?? null, ability } },
      includeSelf: false, targeted: aimed && !(share > 0), // (with damage it was asked before the damage)
    });
    e.state = 'done';
  };

  try {
    while (!cancelled && entries.some(e => e.state !== 'done' && e.state !== 'skipped')) {
      // Answers in from the other screens (one closed without an answer, or not answered in time, is asked here)
      for (const e of entries.filter(x => x.state === 'remote')) {
        const p = session?.pendingPrompts?.[e.promptId];
        if (p?.answered) {
          CombatAPI.clearPrompt(e.promptId).catch(() => {});
          if (p.answer) { e.outcome = p.answer; e.state = 'ready'; } else e.state = 'here';
        } else if (!p || Date.now() - e.askedAt > PROMPT_WAIT_MS) {
          if (p) CombatAPI.clearPrompt(e.promptId).catch(() => {});
          e.state = 'here';
        }
      }
      panel.render();
      const ready = entries.find(e => e.state === 'ready');
      if (ready) { await deal(ready); panel.render(); continue; }
      const local = entries.find(e => e.state === 'here');
      if (local) {
        local.state = 'asking';
        panel.render();
        const target = session?.participants?.[local.id];
        const outcome = target
          ? await confirmSecondarySave(target, target.name, { ...opts(local), hasDamage: false, moveUser: mover, askHere: true })
          : null;
        if (outcome) { local.outcome = outcome; local.state = 'ready'; } else { local.state = 'skipped'; local.note = 'save closed -- left out'; }
        continue;
      }
      await whileWaitingOnOthers(new Promise(r => setTimeout(r, 300))); // waiting on the other screens (popup-queue.js)
    }
  } finally {
    entries.filter(e => e.state === 'remote').forEach(e => CombatAPI.clearPrompt(e.promptId).catch(() => {}));
    panel.remove();
    if (react) {
      if (!landing) react.handle.abandon(); // (cancelled before anything landed: the window closes)
      react.stop();
    }
  }
  if (cancelled) {
    CombatAPI.logEvent({ type: 'note', actorId: combatantId, actorName: attackerName,
      text: `${attackerName}'s ${moveName} was cancelled after a reaction${total ? ` (${total} damage had already landed)` : ''}` }).catch(() => {});
  }
  return { total, cancelled, rolled: damageRoll };
}

/** An area save move's reactions (the user's call, 2026-11-13 -- as with a single attack): one window for every creature
 * in the area, opened as the area is picked and held open while the saves come in and the damage is rolled; someone
 * reacting pauses the move (the screen is covered meanwhile -- a banner when the reactor is played here too). null when
 * nobody may react. _resolveAreaSaves sets `afterReaction` (a reaction ended) and `status` (a poll), and waits the
 * window out before the move lands (handle.finish). */
async function _openAreaReactions(attackerId, moveName, targetIds) {
  let paused = null; // while someone reacts: {release}
  const ctl = { handle: null, afterReaction: null, status: null, seenReactors: 0 };
  const handle = await openPreparationWindow(targetIds, attackerId, moveName, (st) => {
    if (st.reacting) {
      if (!paused) {
        let release;
        // a wait on another screen: popups queued here may open meanwhile (popup-queue.js -- a reactor played here too)
        whileWaitingOnOthers(new Promise((r) => { release = r; }));
        paused = { release };
      }
      const rid = st.session?.reactingParticipantId;
      showReactionPause({ opened: true, msLeft: null, pendingReaction: st.pendingReaction, session: st.session },
        { aside: !!rid && _myParticipantIds.has(rid) });
      return;
    }
    if (paused) {
      paused.release();
      paused = null;
      hideReactionPause();
      ctl.seenReactors = (ctl.handle?.outcome().reactorIds || []).length;
      ctl.afterReaction?.();
    }
    ctl.status?.(st);
  });
  if (!handle) return null;
  ctl.handle = handle;
  ctl.stop = () => {
    if (paused) { paused.release(); paused = null; }
    hideReactionPause();
  };
  return ctl;
}

/** The attacker's panel while an area move's saves are out (_resolveAreaSaves): a row per creature -- done (passed /
 * failed, the roll, the damage), on whose screen it's waiting (with "Enter it here" for a player who's away), or to be
 * rolled here -- and a line saying who still has to do something. Sits under the popups, so a save or roll asked here
 * comes first. */
function _areaSavePanel({ moveName, dc, ability, entries, onEnterHere, onCancel }) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const el = document.createElement('div');
  el.className = 'area-save-panel';
  el.style.cssText = 'position:fixed;left:50%;top:0.8rem;transform:translateX(-50%);z-index:1100;width:min(440px,94vw);'
    + 'max-height:60vh;overflow-y:auto;background:#1a1d36;border:1px solid rgba(255,203,5,0.6);border-radius:14px;'
    + 'padding:0.7rem 0.8rem;color:#e8ecff;box-shadow:0 8px 30px rgba(0,0,0,0.6);font-size:0.86rem;';
  document.body.appendChild(el);
  let note = ''; // a reaction's "carry on or cancel" line (setNote)
  el.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-cancel-move]')) { onCancel?.(); note = 'Cancelling the move…'; render(); return; }
    const id = ev.target.closest('[data-enter-here]')?.dataset.enterHere;
    const e = id && entries.find(x => x.id === id);
    if (e) { onEnterHere(e); render(); }
  });
  const render = () => {
    const nameOf = id => { const p = session?.participants?.[id]; return p && visibleToViewer(p, 'name') ? p.name : '???'; };
    const waitingOn = new Set();
    const rows = entries.map((e) => {
      const p = session?.participants?.[e.id];
      const player = playerOf(p);
      const answered = e.state === 'remote' && session?.pendingPrompts?.[e.promptId]?.answered;
      let st; let color = '#a0a0c0'; let btn = '';
      if (e.state === 'done' || e.state === 'skipped') { st = `✓ ${e.note}`; color = e.state === 'done' ? '#7bd88f' : '#ff8a80'; }
      else if (e.state === 'ready' || answered) { st = '✓ answered -- dealing with it…'; color = '#7bd88f'; }
      else if (e.state === 'remote') {
        st = `⏳ ${player} is rolling`; color = '#ffd166'; waitingOn.add(player);
        btn = `<button type="button" data-enter-here="${e.id}" style="margin-left:0.4rem;border:none;border-radius:999px;padding:0.15rem 0.55rem;font-size:0.72rem;font-weight:700;cursor:pointer;background:rgba(255,255,255,0.12);color:#e8ecff;">Enter it here</button>`;
      } else if (e.state === 'asking') { st = '🎲 rolling on this screen now'; color = '#ffd166'; }
      else { st = '🎲 to roll on this screen'; }
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.6rem;padding:0.3rem 0.5rem;border-radius:8px;background:rgba(255,255,255,0.05);margin-top:0.25rem;">`
        + `<span><strong>${esc(nameOf(e.id))}</strong>${player ? ` <small style="color:#a0a0c0">(${esc(player)})</small>` : ''}</span>`
        + `<span style="color:${color};text-align:right;">${esc(st)}${btn}</span></div>`;
    });
    const left = entries.filter(e => e.state !== 'done' && e.state !== 'skipped').length;
    const head = !left ? 'All saves are in.'
      : waitingOn.size ? `Waiting for ${[...waitingOn].join(', ')} to roll their save${waitingOn.size > 1 ? 's' : ''}`
      : 'Saves to roll on this screen';
    const noteHtml = !note ? '' : `<div style="margin-top:0.45rem;padding:0.45rem 0.55rem;border-radius:8px;background:rgba(255,215,0,0.12);box-shadow:inset 0 0 0 1px rgba(255,215,0,0.45);color:#ffe07a;">${esc(note)}`
      + (note.startsWith('Cancelling') ? '' : '<button type="button" data-cancel-move style="display:block;width:100%;margin-top:0.4rem;padding:0.4rem;border:none;border-radius:8px;background:rgba(231,76,60,0.85);color:#fff;font-weight:700;cursor:pointer;font-family:inherit;">Cancel the move</button>')
      + '</div>';
    el.innerHTML = `<div style="font-weight:800;color:#ffe07a;">🛡️ ${esc(moveName)}: ${ability ? `${esc(ability)} ` : ''}saves, DC ${dc}</div>`
      + `<div style="margin-top:0.15rem;color:#cfd0e0;">${esc(head)} (${entries.length - left}/${entries.length} done)</div>${noteHtml}${rows.join('')}`;
  };
  const timer = setInterval(render, 500); // answers arriving while a popup here is up show at once
  render();
  return { render, setNote: (text) => { note = text; render(); }, remove: () => { clearInterval(timer); el.remove(); } };
}

async function _handleSecondarySave(combatantId, targetId, moveName, computedData) {
  const target = session?.participants?.[targetId];
  if (!target) return null;
  const attackerName = session?.participants?.[combatantId]?.name || '?';
  const dc = computedData.moveDC ?? 0;
  const outcome = await confirmSecondarySave(target, target.name, { dc, ability: _saveAbilityFor(moveName), moveUser: session?.participants?.[combatantId], vsCondition: _saveVsCondition(moveName) });
  if (!outcome) return null; // closed without declaring
  // Effects are offered (and applied) right after this returns, so the log no
  // longer tells someone to apply it by hand when the move has structured effects.
  const applyHint = moveEffectsFor(moveName).length ? '' : ' -- apply its effect';
  const text = outcome.passed
    ? `${target.name} succeeded the secondary saving throw against ${attackerName}'s ${moveName}${_saveRollNote(outcome)}`
    : `${target.name} failed the secondary saving throw against ${attackerName}'s ${moveName}${_saveRollNote(outcome)}${applyHint}`;
  CombatAPI.logEvent({
    type: 'save', actorId: combatantId, actorName: attackerName, targetId, targetName: target.name, text,
  }).catch(() => {});
  return outcome; // {passed, failBy, ...} -- _resolveOneHit decides which effects that triggered
}

/** Wired into combat.js's move-popup flow as onReactiveSave -- for moves
 * tagged REACTIVE SAVE (Wing Buffer, etc.), where the move's own user is
 * the one who saves, against whoever attacked them, not a chosen target's
 * own DC. Auto-detects the attacker and their DC from the shared battle
 * log, falling back to a manual "pick who attacked you and type in their
 * DC" flow when that isn't possible -- no matching damage entry, the
 * attacker's record predates the full-stat-block feature (e.g. a PvE
 * freeform enemy), or the attacking move isn't in the moves dataset.
 * Wing Buffer's own effect (`kind:"halve_damage"`) fires here directly on
 * a PASS, not through _offerMoveEffects's generic save_fail flow -- see
 * the inline comment at its own call below. */
async function _handleReactiveSave({ combatantId, moveName }) {
  const result = await CombatAPI.getState();
  const freshSession = result.status === 'success' ? result.data : session;
  const log = freshSession?.log || [];

  // Who I'm actually reacting to -- NOT just whoever's most recent in the
  // log (that could be stale, e.g. a hit from several rounds ago if this
  // reaction wasn't declared right away, or a hit from someone else
  // entirely if another turn passed in between). Reacting only ever
  // happens during someone ELSE's active turn (routes_combat.py's
  // reaction-start rejects reacting on your own turn), and starting a
  // reaction never touches turnIndex -- so turnOrder[turnIndex] still
  // points at that participant even while reactingParticipantId now holds
  // this device's own id. That's the actual attacker to auto-detect
  // against: the current turn order, not the log's literal last line.
  const activeAttackerId = freshSession.turnOrder?.[freshSession.turnIndex];

  let attacker = null;
  let dc = null;
  if (activeAttackerId && activeAttackerId !== combatantId) {
    for (let i = log.length - 1; i >= 0; i--) {
      const entry = log[i];
      if (entry.type !== 'damage' || entry.targetId !== combatantId || entry.actorId !== activeAttackerId) continue;
      const candidate = freshSession.participants?.[activeAttackerId];
      if (candidate && entry.move && _hasFullStatBlock(candidate)) {
        const moveRow = findMoveRow(entry.move);
        if (moveRow) { attacker = candidate; dc = computeMoveDC(moveRow, effectiveStats(candidate)); }
      }
      break; // only the most recent hit FROM the current turn holder counts
    }
  }

  const outcome = dc !== null
    ? await confirmSecondarySave(attacker, attacker.name, { dc })
    : await pickManualSaveTarget(combatantId, {});
  if (!outcome) return; // closed without declaring

  const reactorName = freshSession?.participants?.[combatantId]?.name || '?';
  const attackerName = (attacker || freshSession?.participants?.[outcome.targetId])?.name || '?';
  // Wing Buffer's own "on a SUCCESSFUL save, you take half damage" -- the
  // one existing move with this shape, inverted from every other
  // save-triggered move's own convention (effect on a FAIL): handled here
  // directly rather than through _offerMoveEffects's generic save_fail
  // flow, which has no "on success" case at all. Gated on the move
  // actually carrying this kind so a future differently-shaped
  // reactive_save move doesn't silently get it too.
  if (outcome.passed && moveEffectsFor(moveName).some((e) => e.kind === 'halve_damage')) {
    await _handleHalveDamage({ reactorId: combatantId, attackerId: outcome.targetId, moveName });
  }
  const text = outcome.passed
    ? `${reactorName} succeeded a reactive saving throw (DC ${outcome.dc}) against ${attackerName}'s attack using ${moveName}`
    : `${reactorName} failed a reactive saving throw (DC ${outcome.dc}) against ${attackerName}'s attack using ${moveName}`;
  CombatAPI.logEvent({
    type: 'save', actorId: combatantId, actorName: reactorName, targetId: outcome.targetId, targetName: attackerName, text,
  }).catch(() => {});
}

/** Wired into combat.js's move-popup flow as onSaveTriggered (see
 * attachBattleListeners above) -- the save-based counterpart to
 * _handleDamageResolved, for moves the user's own categorization tagged
 * TRIGGER SAVING THROW (see combat.js's moveCategoriesFor). No attack roll
 * here: save-picker.js shows the target the Move DC and lets a human
 * declare Save Success/Fail themselves, same "app shows the number, a
 * human compares it" pattern as everywhere else in this flow.
 *
 * Status/other non-damage consequences of a failed save are offered through
 * _offerMoveEffects (structured move effects -> apply-status on the shared
 * session, so it lands on whoever's Pokemon it is, on whichever device). A move
 * without structured effects yet is still just logged. */
async function _handleSaveTriggered({ combatantId, moveName, move, computedData, speciesName }) {
  const dc = computedData.moveDC ?? 0;
  const damageModifier = computedData.damageBonus || 0;
  const hasDamage = !!computedData.damageDice;
  // A move's own "half as much on a success" (Psybeam, Rock Slide...): a passed save still asks for the damage roll, halved.
  const halvesOnSave = hasDamage && _halvesOnSave(moveName);
  const picked = await pickSaveTarget(combatantId, { dc, damageModifier, speciesName, hasDamage, ability: _saveAbilityFor(moveName), moveName, abilityDice: computedData.abilityDice, damageDice: computedData.damageDice, halfOn: halvesOnSave ? 'pass' : null, vsCondition: _saveVsCondition(moveName) });
  if (!picked) return; // "no target" / closed -- move's own cost still applied, nothing more to do

  const attackerName = session?.participants?.[combatantId]?.name || '?';
  const targetName = session?.participants?.[picked.targetId]?.name || '?';
  const rollNote = _saveRollNote(picked);
  // No attack roll on a pure save move -- the save's result alone decides which effects land.
  // `extra` carries damageDealt through for the one branch below that actually applies
  // damage (a `heal` effect's fractionOfDamage amount needs it -- Soul Drain).
  let imageTook = false; // Double Team's image took it: nothing of the move reaches the target
  const offerEffects = (extra = {}) => _offerMoveEffects({
    attackerId: combatantId, targetId: imageTook ? null : picked.targetId, moveName, computedData,
    targeted: picked.rawRoll === undefined, // (with damage it was asked before the damage)
    ctx: { imageTook, hit: true, guaranteedHit: true, attackRoll: null, crit: false, save: { passed: picked.passed, failBy: picked.failBy ?? null, saveRoll: picked.saveRoll ?? null }, ...extra },
  });

  const moveType = (move && move.type) || '';
  const imageTakes = async (damage) => {
    imageTook = await _imageTakesMove(combatantId, picked.targetId, moveName, { damage, moveType,
      pool: moveCategoriesFor(moveName).includes('damage_vp') ? 'vp' : 'hp' });
    return imageTook;
  };
  if (picked.passed) {
    CombatAPI.logEvent({
      type: 'save', actorId: combatantId, actorName: attackerName, targetId: picked.targetId, targetName,
      text: `${targetName} succeeded the saving throw against ${attackerName}'s ${moveName}${rollNote}${picked.rawRoll !== undefined ? ', but still takes half damage' : ''}`,
    }).catch(() => {});
    let damageDealt;
    if (picked.rawRoll !== undefined) {
      try {
        const total = picked.rawRoll + damageModifier;
        const share = picked.halved ? Math.floor(total / 2) : total;
        if (!(await imageTakes(share))) {
          const dmgResult = await _applyPrimaryDamage(combatantId, picked.targetId, share, moveType, speciesName, moveName);
          damageDealt = dmgResult?.damageApplied;
        }
      } catch (err) {
        showCombatAlert(err.message, { title: 'Error' });
      }
    }
    await offerEffects({ damageDealt });
    return;
  }

  if (picked.rawRoll === undefined) {
    // No damage component -- purely a status/other effect (Taunt, Torment, Fear Ray, ...).
    // Moves with structured effects get them offered below; anything else is still
    // just logged so the table knows to apply it by hand.
    const applyHint = moveEffectsFor(moveName).length ? '' : ' -- apply its effect';
    CombatAPI.logEvent({
      type: 'save', actorId: combatantId, actorName: attackerName, targetId: picked.targetId, targetName,
      text: `${targetName} failed the saving throw against ${attackerName}'s ${moveName}${rollNote}${applyHint}`,
    }).catch(() => {});
    if (applyHint) await imageTakes(0); // (nothing to offer for this one, so it's asked here)
    await offerEffects();
    return;
  }

  let damageDealt;
  try {
    // No "N damage applied" popup -- see _resolveOneHit's own note on why.
    if (!(await imageTakes(picked.rawRoll + damageModifier))) {
      const dmgResult = await _applyPrimaryDamage(combatantId, picked.targetId, picked.rawRoll + damageModifier, moveType, speciesName, moveName);
      damageDealt = dmgResult?.damageApplied;
    }
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
  await offerEffects({ damageDealt });
}

/** The holder rolls the saving throw a status ends on (its Move DC, the save's
 * ability); a pass removes it. Returns the outcome, or null if closed. */
async function _rollStatusSave(holder, status, title) {
  const saveEnd = (status.ends || []).find(e => e.type === 'save');
  if (!saveEnd) return null;
  const outcome = await confirmSecondarySave(holder, holder.name, {
    dc: status.dc || 0, ability: saveEnd.ability, title: title || `${statusLabel(status)} — saving throw`,
    moveUser: status.sourceId ? session?.participants?.[status.sourceId] : null,
    vsCondition: status.kind === 'condition' && NEGATIVE_CONDITION_NAMES.has(String(status.apply || '').toLowerCase()), // Steadfast
  });
  if (!outcome) return null;
  const note = _saveRollNote(outcome);
  if (outcome.passed) {
    await CombatAPI.removeStatus(holder.id, status.id, `passed the ${saveEnd.ability} save${note}`);
  } else {
    CombatAPI.logEvent({
      type: 'save', actorId: holder.id, actorName: holder.name,
      text: `${holder.name} failed the ${saveEnd.ability} save against ${statusLabel(status)}${note}`,
    }).catch(() => {});
  }
  return outcome;
}

let _promptingSaves = false;

/** Prompts `participantId`'s saving throw for every status that ends on a repeat save at
 * `timing` (start_of_turn / end_of_turn), one after the other. Closing a popup skips that
 * one for now; a failed save leaves the status until the next turn point, a pass removes it. */
async function _promptTurnSaves(participantId, timing) {
  const holder = session?.participants?.[participantId];
  if (!holder) return;
  const label = timing === 'start_of_turn' ? 'start of turn' : 'end of turn';
  for (const due of pendingTurnSaves(holder, timing)) {
    // Fresh lookup each time: an earlier prompt (or the server) may already have ended it.
    const status = (session?.participants?.[participantId]?.statuses || []).find(st => st.id === due.id);
    if (!status) continue;
    try {
      await _rollStatusSave(session.participants[participantId], status, `${statusLabel(status)} — ${label} save`);
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

/** Paralyzed/Confused/Asleep's own escape/failure rolls: a plain d20/d4 vs a
 * flat threshold, no ability or DC involved at all -- a genuinely different
 * shape from a `save` end (see _rollStatusSave above), so these are three
 * bespoke functions rather than forced into one generic mechanism (matches
 * this app's own "give each condition its own flow wrinkle" precedent).
 * Driven purely by the condition's IDENTITY (does the holder carry
 * 'paralyzed'/'confused'/'asleep'), not an authored `ends` entry -- unlike a
 * move-granted status, these checks are a fixed, unconditional part of what
 * these three conditions ARE, the same way their advantage/disadvantage
 * comes from condition-rules.js rather than a per-move `roll` effect. */

/** Paralyzed's own start-of-turn d4 check: on a 1, the holder is locked out
 * for the rest of this turn AND their entire next turn (a transient
 * 'incapacitated' status lasting until the START of their own next turn --
 * "forfeits their remaining action and bonus action to their trainer").
 * Returns true when the lock triggered, so the caller can skip the
 * confusion check this turn -- the rulebook's own explicit ordering: "the
 * paralysis roll comes first... if it fails, it does not roll to wake or be
 * confused." */
async function _promptParalysisCheck(holderId) {
  const holder = session?.participants?.[holderId];
  if (!holder || !(holder.statuses || []).some(s => s.kind === 'condition' && s.apply === 'paralyzed')) return false;
  const roll = await showCombatPrompt(`${holder.name} is Paralyzed — roll a d4 at the start of their turn.`, { title: 'Paralysis check' });
  if (roll === null) return false;
  if (roll !== 1) return false;
  try {
    await CombatAPI.applyStatus(holderId, buildStatusSpec(
      { kind: 'condition', apply: 'incapacitated', ends: [{ type: 'until_turn', whose: 'holder', point: 'start', count: 1 }] },
      { sourceId: holderId, sourceName: holder.name, moveName: 'Paralysis' },
    ));
  } catch (err) {
    // The lock never actually landed server-side -- don't log it as if it
    // did, and don't tell the caller to skip this turn's confusion check
    // over a lock that isn't real.
    showCombatAlert(err.message, { title: 'Error' });
    return false;
  }
  CombatAPI.logEvent({
    type: 'status', actorId: holderId, actorName: holder.name,
    text: `${holder.name} rolled a 1 on their paralysis check — incapacitated until the start of their next turn`,
  }).catch(() => {});
  return true;
}

/** Confused's own "attempting an action" d20 check, prompted once at the
 * start of its turn (before it acts): 10 or lower hurts itself for typeless
 * damage equal to its proficiency modifier and forfeits the rest of THIS
 * turn's action/bonus action (a transient 'incapacitated' status lasting
 * until the END of this same turn -- not the next one, unlike Paralyzed's
 * own lock); 16 or higher ends Confused immediately; 11-15 does nothing. */
async function _promptConfusionCheck(holderId) {
  const holder = session?.participants?.[holderId];
  const status = (holder?.statuses || []).find(s => s.kind === 'condition' && s.apply === 'confused');
  if (!status) return;
  const roll = await showCombatPrompt(`${holder.name} is Confused — roll a d20 before acting this turn.`, { title: 'Confusion check' });
  if (roll === null) return;
  if (roll <= 10) {
    // Re-fetch fresh -- `holder` was captured before the human answered the
    // prompt above, and currentHP may have moved in the meantime (another
    // player's hit landing, a DM edit). Computing the self-damage off the
    // stale snapshot would silently discard whatever changed while this was
    // open.
    const current = session?.participants?.[holderId] || holder;
    const dmg = Number(current.proficiency) || 0;
    if (dmg) await CombatAPI.updateStats(holderId, { currentHP: current.currentHP - dmg }).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
    try {
      await CombatAPI.applyStatus(holderId, buildStatusSpec(
        { kind: 'condition', apply: 'incapacitated', ends: [{ type: 'until_turn', whose: 'holder', point: 'end', count: 1, noSkip: true }] },
        { sourceId: holderId, sourceName: holder.name, moveName: 'Confusion' },
      ));
    } catch (err) {
      // The self-damage above already landed regardless -- that part of the
      // roll's outcome is real either way -- but don't claim the forfeiture
      // took effect if it didn't actually reach the server.
      showCombatAlert(err.message, { title: 'Error' });
      return;
    }
    CombatAPI.logEvent({
      type: 'status', actorId: holderId, actorName: holder.name,
      text: `${holder.name} rolled ${roll} on their confusion check — hurts itself for ${dmg} and forfeits the rest of the turn`,
    }).catch(() => {});
  } else if (roll >= 16) {
    await CombatAPI.removeStatus(holderId, status.id, `rolled ${roll} on the confusion check`).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
  }
}

/** Asleep's own end-of-turn d20 wake-up check: 11 or higher ends it
 * immediately. The rulebook's other trigger ("when subject to a move")
 * isn't covered here -- deliberately deferred, see the status-conditions
 * plan; it would need a hook into every attack-resolution path, not just
 * this turn boundary. Also deliberately not modeled: the 3-round fixed
 * duration pausing while the Pokemon is in its ball (no in-app concept of
 * "currently benched mid-combat" to hook into) -- handle by hand. */
async function _promptSleepCheck(holderId) {
  const holder = session?.participants?.[holderId];
  const status = (holder?.statuses || []).find(s => s.kind === 'condition' && s.apply === 'asleep');
  if (!status) return;
  const roll = await showCombatPrompt(`${holder.name} is Asleep — roll a d20 to see if it wakes up.`, { title: 'Wake-up check' });
  if (roll === null) return;
  // Caught, not left to reject up the chain -- this runs as one step of the
  // End Turn button's own .then(...).then(() => CombatAPI.advanceTurn())
  // sequence (see its own call site), and an uncaught rejection here would
  // silently skip advanceTurn() too, making End Turn appear to do nothing.
  if (roll >= 11) await CombatAPI.removeStatus(holderId, status.id, `rolled ${roll} on the wake-up check`).catch((err) => showCombatAlert(err.message, { title: 'Error' }));
}

/** A `heal` status's own repeat trigger (Aqua Ring/Ingrain -- see move-effects-
 * schema.md's `repeat` field and pendingTurnHeals's own docstring): rolls (or
 * computes) this turn's amount and applies it, same client-authoritative
 * update-stats correction every other heal in this app uses. The status
 * itself is never touched here -- its own `ends` (concentration, a rounds/
 * until_turn count) is what eventually removes it; this just fires again
 * every time it's still around at the right turn boundary.
 *
 * `holderId` is always the status HOLDER (whoever `_promptTurnHeals` found
 * it on, and so whose OWN turn boundary just triggered this) -- for Aqua
 * Ring/Ingrain that's also who gets healed, but Wish's own `healTargetId`
 * (see _offerMoveEffects's own special case) can redirect the heal to a
 * DIFFERENT participant while still computing "+MOVE"/the caster-level
 * scaling off the HOLDER's own stats, since it's the holder's move, not the
 * recipient's. */
async function _applyRecurringHeal(holderId, status) {
  const holder = session?.participants?.[holderId];
  const recipientId = status.healTargetId || holderId;
  const recipient = session?.participants?.[recipientId];
  if (!recipient) return;
  const moveModBonus = status.amount?.moveMod
    ? bestMoveStatModifier(findMoveRow(status.moveName) || {}, holder || recipient)
    : 0;
  await _handleApplyHeal({
    targetId: recipientId, effect: status, moveName: status.moveName || statusLabel(status),
    casterId: status.sourceId || holderId, casterName: status.sourceName || holder?.name,
    moveModBonus, damageDealt: undefined, casterLevel: holder?.level,
  });
}

/** Prompts `participantId`'s repeat heal for every `heal` status due at `timing`
 * (start_of_turn / end_of_turn), same "one after the other" pattern as
 * _promptTurnSaves right above -- run alongside it at both this file's turn-
 * boundary hooks. */
async function _promptTurnHeals(participantId, timing) {
  const holder = session?.participants?.[participantId];
  if (!holder) return;
  // Grassy Terrain: "all creatures in the affected area heal ... at the end of their turn" (field-wide -- no area tracking).
  const terrain = terrainsAffecting(session, participantId).find(t => terrainKindOf(t) === 'grassy' && t.healDice);
  if (timing === 'end_of_turn' && terrain && holder.status === 'participating') {
    try {
      await _handleApplyHeal({
        targetId: participantId, effect: { amount: { dice: terrain.healDice, pool: 'HP' } }, moveName: terrain.name,
        casterId: terrain.sourceId || participantId, casterName: terrain.sourceName || holder.name,
        moveModBonus: 0, damageDealt: undefined, casterLevel: holder.level,
      });
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
  for (const due of pendingTurnHeals(holder, timing)) {
    // Fresh lookup each time: an earlier prompt (or the server) may already have ended it.
    const status = (session?.participants?.[participantId]?.statuses || []).find(st => st.id === due.id);
    if (!status) continue;
    try {
      await _applyRecurringHeal(participantId, status);
    } catch (err) {
      showCombatAlert(err.message, { title: 'Error' });
    }
  }
}

const WIP_SAVE_PROMPT_KEY = 'combatWipLastSavePrompt';

/** A push just landed: if it's now the turn of one of THIS device's participants and it
 * hasn't been prompted yet, run its start-of-turn saves (and repeat heals -- Aqua Ring/
 * Ingrain, see _promptTurnHeals). Remembered per battle/round/turn in sessionStorage so a
 * repeated push or a page refresh mid-turn doesn't ask twice. Participants nobody owns (a
 * DM's enemies) aren't prompted here -- anyone can roll their save from the status badge. */
/** A blast move's area for the multi-target picker's "select from the map": radius from its range text ("Self (20ft. radius)",
 * "50ft., 10ft. radius"), height from its description ("40ft. high cylinder"), and whether it's centered on the caster or
 * on a point the caster places. Lines and cones are aimed from the caster instead ({lineFt} / {coneFt}). */
function _aoeAreaFor(moveName) {
  const row = findMoveRow(moveName) || {};
  const range = String(row.range || '');
  // A line move ("Self (80ft. line)") is aimed as a 5ft-wide strip instead (line-area-picker.js).
  const lineFt = lineFtFromRange(range);
  // (Smokescreen's "line of smoke ... 60 feet long": a line from the user whose squares stay on the map as a zone -- `wall`)
  if (lineFt) return { lineFt, ...(areaFromDescription(range, String(row.description || ''))?.wall ? { wall: true } : {}) };
  // A cone move ("Self (15ft. cone)", "40ft. cone") is aimed from the caster in one of the 8 grid directions.
  const coneFt = coneFtFromRange(range);
  if (coneFt) return { coneFt };
  // No shape in the range ("30ft.", "Melee"): the description may give one -- Smokescreen's wall from a point, Blizzard's
  // 20 foot radius centered on a point, Dark Void's "all creatures within 30 feet of you" (areaFromDescription).
  // Only for a move tagged as an area move -- "choose one creature within 60 feet" (Temporal Shift) isn't a 60ft circle.
  // ("Self (100ft. sphere)" -- Supernova, "Self (30ft. wide)" -- Tailwind's "30 foot circle, centered on you": circles too)
  if (!/radius|circle|cylinder|sphere|\bwide\b/i.test(range)) {
    return moveCategoriesFor(moveName).includes('multi_hit_aoe') ? areaFromDescription(range, String(row.description || '')) : null;
  }
  // "Self, 50ft. radius" on a move for ONE creature -- Study's "a target within 50 feet", Nightmare's "one sleeping
  // creature ... within 600 feet", Record Keeper's "a creature within 30 feet": the radius is its reach, not a blast. It
  // used to tick everyone around the user, and Study gave its user advantage five times over (a 3v3 simulation, 2026-12-15).
  if (/\b(?:a target|one (?:\w+ )?creature|a creature)(?: you are aware of)? within \d+ ?(?:feet|ft)/i.test(String(row.description || ''))) return null;
  // (the size next to its shape -- "60ft. (20ft. sphere)" is 20ft -- else the range's first distance)
  const shaped = /(\d+)\s*(?:ft|feet|foot)\.?\s*(?:sphere|wide)/i.exec(range);
  const radiusFt = shaped && !/radius|circle/i.test(range) ? Number(shaped[1]) : radiusFtFromRange(range);
  if (!radiusFt) return null;
  const high = /(\d+)\s*(?:ft|feet|foot)\.?\s*high/i.exec(String(row.description || ''));
  // "50ft., 10ft. radius": the centre has to be dropped within 50ft of the caster. A radius with no distance to drop it
  // at ("20ft. radius" -- Bug Buzz's "all creatures within 20 feet of you", "Melee (5ft. radius)" -- Brutal Swing,
  // Earthquake, Boomburst...) is around the caster; it used to be droppable anywhere on the map (the AoE audit, 2026-12-03).
  const maxCenterFt = areaPlacementFt(range);
  // Supernova: as big as it was charged (30 / 60 / 100ft -- _chargeRadiusFlow), not its range's 100ft
  const released = _flowAreaRadius?.moveName === moveName ? _flowAreaRadius.radiusFt : null;
  return { radiusFt: released || radiusFt, heightFt: high ? Number(high[1]) : null, centeredOnCaster: /\bself\b/i.test(range) || maxCenterFt == null, maxCenterFt };
}

const _hazardsPrompted = new Set();

/** Spikes-style hits the server queued (see routes_combat.py's _queue_hazards): the creature's owner is asked for the damage
 * roll and the save. A creature nobody owns (a DM's enemy) is asked on whichever device is looking -- the first to answer
 * resolves it and the rest are taken down by the next push. */
function _maybePromptHazards(state) {
  const pending = state?.pendingHazards || [];
  const liveIds = new Set(pending.map(h => h.id));
  for (const id of [..._hazardsPrompted]) {
    if (!liveIds.has(id)) { closeHazardPopup(id); _hazardsPrompted.delete(id); }
  }
  const me = _currentTrainerName();
  for (const h of pending) {
    if (_hazardsPrompted.has(h.id) || isHazardPopupOpen(h.id)) continue;
    const p = state.participants?.[h.participantId];
    if (!p || (p.owner && p.owner !== me)) continue;
    _hazardsPrompted.add(h.id);
    enqueuePopup(`hazard:${h.id}`, () => promptHazard(h).then(res => {
      if (res) return CombatAPI.resolveHazard(h.id, res.roll, res.saved, res.failedBy);
    }).catch(err => showCombatAlert(err.message, { title: 'Error' })), {
      stillWanted: () => (session?.pendingHazards || []).some(x => x.id === h.id),
    });
  }
}

async function _maybePromptStartOfTurnSaves(state) {
  if (_promptingSaves || !state?.active || !state.started) return;
  const activeId = state.turnOrder?.[state.turnIndex];
  const p = activeId ? state.participants?.[activeId] : null;
  if (!p || !p.owner || p.owner !== _currentTrainerName()) return;
  const key = `${state.logFile}:${state.round}:${state.turnIndex}:${activeId}`;
  if (sessionStorage.getItem(WIP_SAVE_PROMPT_KEY) === key) return;
  sessionStorage.setItem(WIP_SAVE_PROMPT_KEY, key);
  const hasParalyzed = (p.statuses || []).some(s => s.kind === 'condition' && s.apply === 'paralyzed');
  const hasConfused = (p.statuses || []).some(s => s.kind === 'condition' && s.apply === 'confused');
  if (!pendingTurnSaves(p, 'start_of_turn').length && !pendingTurnHeals(p, 'start_of_turn').length && !hasParalyzed && !hasConfused
    && !_abilityTurnPrompts(p, 'start_of_turn').length && !turnAuraSaves(p, 'start_of_turn').length) return;
  _promptingSaves = true;
  // The whole start-of-turn round of popups is one turn in the screen's popup queue (popup-queue.js), so nothing else
  // opens in between them
  const queued = enqueuePopup(`turn-start:${key}`, async () => {
    try {
      await _promptTurnSaves(activeId, 'start_of_turn');
      await _promptTurnHeals(activeId, 'start_of_turn');
      await _promptAbilityTurn(activeId, 'start_of_turn'); // Hydra's Resilience
      await _promptAuraTurnSaves(activeId, 'start_of_turn'); // Peace Aura, Time Warp
      // Paralysis is checked first and, on a failed roll, suppresses the
      // confusion check entirely for this turn -- see _promptParalysisCheck's
      // own docstring for the rulebook's explicit ordering.
      const locked = await _promptParalysisCheck(activeId);
      if (!locked) await _promptConfusionCheck(activeId);
    } finally {
      _promptingSaves = false;
    }
  }, {
    stillWanted: () => { // still that creature's turn (dropped, unprompted, once it isn't)
      const live = !!session?.started && session.turnOrder?.[session.turnIndex] === activeId && session.round === state.round;
      if (!live) _promptingSaves = false;
      return live;
    },
  });
  if (!queued) _promptingSaves = false;
}

/** Shows the reactor-side "you may react" popup (reaction-prompt-popup.js)
 * when this device owns a participant the live session says is currently
 * eligible to react to something -- no-ops otherwise, including while the
 * popup is already showing that same window (the popup module itself tracks
 * that). Wired in alongside _maybePromptStartOfTurnSaves at both places this
 * page re-renders from a live push, so it fires no matter which path
 * handled it. Focuses the reacting participant's own card once they commit
 * (reaction-start succeeds), so the next thing the player sees is the card
 * they'll actually use their reaction move from. */
function _maybeShowReactionPrompt(state) {
  if (!state) return;
  // (also with no window open: an offer still up for one that closed goes -- one held open while an attack is rolled has
  // no countdown of its own to end it)
  showReactionPromptIfEligible(state, _myParticipantIds, {
    getName: (id) => state.participants?.[id]?.name,
    onReacted: (participantId) => _setFocus(participantId),
  });
}

/** A status badge was clicked (own card or another participant's panel). */
async function _openStatusDetail(holderId, statusId) {
  const holder = session?.participants?.[holderId];
  const status = (holder?.statuses || []).find(st => st.id === statusId);
  if (!holder || !status) return;
  const action = await showStatusDetail(holder.name, status, session.round);
  if (!action) return;
  try {
    if (action === 'remove') await CombatAPI.removeStatus(holderId, statusId, 'removed by hand');
    else if (action === 'use') await CombatAPI.useStatus(holderId, statusId);
    else if (action === 'save') await _rollStatusSave(holder, status);
    else if (action === 'stand-up') await CombatAPI.standUp(holderId);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

// The card's own status buttons (combat.js's add-status row) -> the shared condition each one stands for. Anything
// else (the Custom form) keeps its typed name as the condition and its description as the note.
const _CARD_STATUS_CONDITIONS = { Poison: 'poisoned', Burn: 'burned', Confusion: 'confused', Paralysis: 'paralyzed', Sleep: 'asleep', Freeze: 'frozen' };

/** combat.js's setOnAddStatus hook: the card's status buttons add a real shared status, so every viewer sees it, its
 * rules (turn damage, roll modes, ...) apply, and its badge opens the detail popup. */
async function _addSharedStatus(participantId, name, description) {
  const effect = { kind: 'condition', apply: _CARD_STATUS_CONDITIONS[name] || name };
  if (description) effect.note = description;
  try {
    await CombatAPI.applyStatus(participantId, buildStatusSpec(effect, {}));
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

/** combat.js's setOnLocalStatusClick hook: a status that only lives on this device (added before statuses went
 * through the server) gets the same explain-then-remove popup instead of vanishing on click. */
async function _openLocalStatusDetail(c, se, remove) {
  const status = { kind: 'condition', apply: _CARD_STATUS_CONDITIONS[se.name] || se.name, ends: [] };
  if (se.description) status.note = se.description;
  if (await showStatusDetail(c.name, status, session?.round) === 'remove') remove();
}

// The kinds the server's ability-trigger applies straight away (routes_combat.py's _ability_trigger). damage_taken_mod
// (a hit softened after it landed) has its own flow -- _abilityDamageReactions.
const _TRIGGER_KINDS = new Set(['retaliate', 'condition', 'stat', 'roll', 'heal', 'extra_action', 'lose_hp']);

/** Ability effects for one simple event with nothing to roll: Analytic (attack_missed -> advantage next time). */
async function _abilityEventTriggers(holderId, trigger, otherId) {
  const holder = session?.participants?.[holderId];
  if (!holder) return;
  for (const { ability, index, effect: e } of abilityTriggers(holder, trigger, {}, session?.participants?.[otherId])) {
    if (!_TRIGGER_KINDS.has(e.kind)) continue;
    await CombatAPI.abilityTrigger(holderId, ability, index, holderId).catch(err => showCombatAlert(err.message, { title: ability }));
  }
}

// --- Abilities used on purpose (the card's Ability button) -------------------------------------------------------------
// Only abilities whose own text has the creature use them ("as an action", "as a bonus action", "can issue a command")
// come here, and only those cost an action / bonus action / reaction; every other ability fires by itself on its
// trigger and costs nothing (the user's rule, 2026-12-15).

const _ONE_TARGET = new Set(['chosen', 'touched', 'self_or_touched', 'ally', 'target']);
const _hostileTo = (a, b) => (a?.side || '') !== (b?.side || '') || (session?.battleType === 'pvp' && (a?.owner || '') !== (b?.owner || ''));

/** One activated effect in a few words -- the pick list when an ability has uses at different costs (Imperial Authority). */
function _activatedLabel(e) {
  const who = { enemies: 'enemies', all: 'every creature in range', allies: 'allies in range', formation: 'the formation' }[e.target] || 'a creature';
  switch (e.kind) {
    case 'condition': return `Make ${who} ${e.apply}`;
    case 'suppress_ability': return "Override another creature's ability";
    case 'heal': return 'Heal';
    case 'cure_condition': return `Cure ${(e.conditions || ['a condition']).join(' / ')}`;
    default: return e.note || String(e.kind || '').replace(/_/g, ' ');
  }
}

/** Formation Leader: the leader and its allies (Large or smaller), each within 5ft of the next on the map, up to 5 + half
 * its level creatures. */
function _formationOf(p) {
  const max = 5 + Math.floor((Number(p.level) || 0) / 2);
  const allies = Object.values(session?.participants || {})
    .filter(o => o.id !== p.id && o.status === 'participating' && !_hostileTo(o, p) && footprintForSize(o.size) <= 2);
  const chain = [p];
  for (let i = 0; i < chain.length && chain.length < max; i++) {
    for (const o of allies) {
      if (chain.length >= max) break;
      if (chain.includes(o)) continue;
      const ft = creatureDistanceFt(session.board, chain[i], o);
      if (ft != null && ft <= 5) chain.push(o);
    }
  }
  return chain;
}

/** Who an activated effect can reach from `p` (its `target`): the candidates to pick one from (chosen, touched, ally),
 * or everyone it covers (enemies, all, allies -- within `radiusFt` -- and the formation). A creature not on the map
 * counts as in range. */
function _activatedCandidates(p, e) {
  const live = Object.values(session?.participants || {}).filter(o => o.status === 'participating');
  const near = (o, max) => {
    if (max == null || o.id === p.id) return true;
    const ft = creatureDistanceFt(session.board, p, o);
    return ft == null || ft <= max;
  };
  const types = (e.targetFilter?.types || []).map(t => String(t).toLowerCase());
  const typed = (o) => !types.length || [o.type1, o.type2].some(t => types.includes(String(t || '').toLowerCase()));
  const list = (() => {
    switch (e.target) {
      case 'self_or_touched': return live.filter(o => near(o, 5));
      case 'touched': return live.filter(o => o.id !== p.id && near(o, 5));
      case 'ally': case 'allies': return live.filter(o => o.id !== p.id && !_hostileTo(o, p) && near(o, e.radiusFt));
      case 'enemies': return live.filter(o => _hostileTo(o, p) && near(o, e.radiusFt));
      case 'all': return live.filter(o => o.id !== p.id && near(o, e.radiusFt));
      case 'formation': return _formationOf(p);
      default: return live.filter(o => (o.id !== p.id || e.kind === 'heal') && near(o, e.radiusFt)); // chosen / target
    }
  })();
  return list.filter(typed);
}

/** A pick list of creatures (pickOneMoveName's popup); two of the same name are told apart by their trainer. */
async function _pickParticipant(list, title, message) {
  const label = (o) => `${o.name}${list.filter(x => x.name === o.name).length > 1 ? ` (${o.owner || o.side || o.id})` : ''}`;
  const pick = await pickOneMoveName(list.map(label), { title, message });
  return pick ? list.find(o => label(o) === pick) || null : null;
}

/** The card's Ability button: an ability used on its own turn (Healing Rain, Forest Blessing, Healer, Between Worlds,
 * Transformer...). Shows its text, asks which use when it has several (Transformer's forms, Imperial Authority's action /
 * bonus action), who it's used on, and any roll; everything is asked BEFORE anything is sent, so backing out costs
 * nothing. The server spends the action / bonus action it costs (once, with one use of its limit) and applies each
 * effect to its creature -- anything it can't play out is logged for the table. */
async function _useActivatedAbility(participantId) {
  const p = session?.participants?.[participantId];
  if (!p) return;
  let effects = activatedAbilityEffects(p);
  if (!effects.length) return;
  const ability = effects[0].ability;
  effects = effects.filter(t => t.ability === ability);
  const desc = effectiveAbilities(p).find(a => a.name === ability)?.description || '';
  const forms = [...new Set(effects.map(t => t.effect.choice?.option).filter(Boolean))];
  const costs = [...new Set(effects.map(t => t.effect.when?.action || ''))];
  if (forms.length) {
    const pick = await pickOneMoveName(forms, { title: ability, message: desc });
    if (!pick) return;
    effects = effects.filter(t => !t.effect.choice || t.effect.choice.option === pick);
  } else if (costs.length > 1) {
    const uses = new Map(costs.map(cost => [
      `${effects.filter(t => (t.effect.when?.action || '') === cost).map(t => _activatedLabel(t.effect)).join(' + ')} (${cost})`, cost]));
    const pick = await pickOneMoveName([...uses.keys()], { title: ability, message: desc });
    if (!pick) return;
    effects = effects.filter(t => (t.effect.when?.action || '') === uses.get(pick));
  } else if (!(await showCombatConfirm(desc || `Use ${ability}?`, { title: ability, yesLabel: `Use ${ability}`, noLabel: 'Cancel' }))) {
    return;
  }
  // A skill check the ability needs first (Filter System's Medicine check).
  const check = effects.find(t => t.effect.check)?.effect.check;
  if (check && !(await showCombatConfirm(`Did ${p.name}'s ${check.skill || 'skill'} check succeed?`,
    { title: ability, yesLabel: 'It succeeded', noLabel: 'It failed' }))) return;

  // Plan: who each effect reaches, and its roll / choice.
  const plan = [];
  const picked = new Map(); // one-target kind -> the creature picked (Filter System's cure and heal share it)
  for (const { index, effect: e } of effects) {
    const kind = e.target || 'self';
    if (e.save && abilitySaveDc(p, e.save) == null) { plan.push({ index, e, reminder: true }); continue; } // no DC -- the table's
    let targets = [p];
    if (_ONE_TARGET.has(kind)) {
      if (!picked.has(kind)) {
        const list = _activatedCandidates(p, e);
        if (!list.length) { showCombatAlert(`There's no one ${kind.includes('touch') ? `${p.name} can touch` : 'it can be used on'} right now.`, { title: ability }); return; }
        const one = await _pickParticipant(list, ability, `Who does ${p.name} use ${ability} on?`);
        if (!one) return;
        picked.set(kind, one);
      }
      targets = [picked.get(kind)];
    } else if (kind !== 'self') {
      targets = _activatedCandidates(p, e);
      if (kind === 'formation' && targets.length < 5) {
        showCombatAlert(`A formation needs at least 5 creatures, each within 5ft of the next -- ${p.name} has ${targets.length} lined up.`, { title: ability });
        return;
      }
    }
    for (const t of targets) {
      let amount = null, value = null;
      // Negating Cone: the bonus action switches it on (facing where the token faces) or off again.
      if (e.kind === 'negation_zone') value = (p.statuses || []).some(s => s.apply === 'negation_cone') ? 'off' : 'on';
      if (e.kind === 'heal' && e.amount?.dice) {
        // "2d4 + WIS", scaling with level ({ "5": "2d6", ... })
        let dice = e.amount.dice;
        for (const [lvl, d] of Object.entries(e.scaling || {})) if (typeof d === 'string' && (Number(p.level) || 0) >= Number(lvl)) dice = d;
        const plus = e.amount.plus ? Number(p[`${String(e.amount.plus).toLowerCase()}Mod`]) || 0 : 0;
        amount = await promptHealRoll({ dice, moveModBonus: plus, targetName: t.name, moveName: ability, bonusSource: e.amount.plus || 'MOVE' });
        if (amount == null) return;
      }
      if (e.kind === 'cure_condition' && e.pickOne) {
        // Healer / Filter System cure ONE condition: which, when the creature has several.
        const has = [...new Set((t.statuses || []).filter(s => s.kind === 'condition'
          && ((e.conditions || []).includes(s.apply) || (e.negativeConditions && NEGATIVE_CONDITION_NAMES.has(s.apply)))).map(s => s.apply))];
        if (!has.length) { showCombatAlert(`${t.name} has nothing ${ability} can cure.`, { title: ability }); return; }
        value = has.length === 1 ? has[0] : await pickOneMoveName(has, { title: ability, message: `Which condition does ${ability} cure on ${t.name}?` });
        if (!value) return;
      }
      if (e.save) {
        const outcome = await confirmSecondarySave(t, t.name, { dc: abilitySaveDc(p, e.save) || 0, ability: e.save.ability,
          title: `${p.name}'s ${ability} -- ${e.save.ability} save`, moveUser: p, vsCondition: e.kind === 'condition' && NEGATIVE_CONDITION_NAMES.has(String(e.apply || '').toLowerCase()) });
        if (!outcome) return;
        if (outcome.passed) continue;
      }
      plan.push({ index, e, target: t, amount, value });
    }
  }

  if (!plan.length) {
    showCombatAlert(`No one is in range of ${p.name}'s ${ability} right now.`, { title: ability });
    return;
  }
  // Send: the first call spends the action / bonus action and the use.
  let spend = true;
  for (const step of plan) {
    try {
      if (step.reminder) {
        await CombatAPI.abilityReminder(participantId, ability, step.index);
        continue;
      }
      await CombatAPI.abilityTrigger(participantId, ability, step.index, step.target.id, step.amount, step.value, spend);
      spend = false;
      // Healer's "roll a d4: on 1-2 the condition moves to itself" and the like -- the note, for the table.
      if (step.e.kind === 'cure_condition' && step.e.pickOne && step.e.note) {
        await CombatAPI.abilityReminder(participantId, ability, step.index, step.target.id).catch(() => {});
      }
    } catch (err) {
      showCombatAlert(err.message, { title: ability });
      if (spend) return; // nothing spent -- not its turn, the action's gone, no uses left
    }
  }
}

/** The creature's own start/end-of-turn ability effects that need a die: Shed Skin's d4 cure, a dice heal (Hydra's
 * Resilience's 1d4 × level). The fixed ones (Rain Dish, Psychic Barrier...) the server already applied itself. */
function _abilityTurnPrompts(p, trigger) {
  return abilityTriggers(p, trigger, {}).filter(({ effect: e }) =>
    (e.kind === 'cure_condition' && e.chance) || (e.kind === 'heal' && e.amount?.dice && (e.target || 'self') === 'self'));
}

async function _promptAbilityTurn(pid, trigger) {
  const p = session?.participants?.[pid];
  if (!p) return;
  for (const { ability, index, effect: e } of _abilityTurnPrompts(p, trigger)) {
    let amount = null;
    if (e.chance) {
      const rolled = await promptValueRoll({ dice: `1${e.chance.die}`, moveName: ability,
        description: `${p.name}'s ${ability} -- roll a ${e.chance.die}: it works on ${e.chance.min}${e.chance.min < Number(String(e.chance.die).slice(1)) ? '+' : ''}.` });
      if (rolled == null || rolled < e.chance.min) continue;
    }
    if (e.kind === 'heal') {
      const rolled = await promptHealRoll({ dice: e.amount.dice, targetName: p.name, moveName: ability });
      if (rolled == null) continue; // closing it skips it (Hydra's Resilience "may")
      amount = rolled * (e.amount.timesLevel ? Number(p.level) || 1 : 1);
    }
    await CombatAPI.abilityTrigger(pid, ability, index, pid, amount).catch(err => showCombatAlert(err.message, { title: ability }));
  }
}

/** A move was just used: the user's own `move_used` effects -- Protean takes the move's type, Water Vein's fixed heal;
 * anything else (Stance Change, Ether Dawn) is a reminder -- and every onlooker's `creature_used_move` (Dancer). */
async function _abilityMoveUsed(userId, moveName) {
  const user = session?.participants?.[userId];
  if (!user) return;
  const moveType = (findMoveRow(moveName) || {}).type || '';
  const event = { moveName, moveType };
  for (const { ability, index, effect: e } of abilityTriggers(user, 'move_used', event)) {
    try {
      if (e.kind === 'condition' && e.valueFrom === 'used_move_type') {
        const current = (user.statuses || []).find(s => s.kind === 'condition' && s.apply === 'type_changed')?.value || user.type1;
        if (moveType && String(current).toLowerCase() !== moveType.toLowerCase()) {
          await CombatAPI.abilityTrigger(userId, ability, index, userId, null, moveType);
        }
      } else if (e.kind === 'heal' && !e.amount?.dice) {
        await CombatAPI.abilityTrigger(userId, ability, index, userId);
      } else {
        await CombatAPI.abilityReminder(userId, ability, index);
      }
    } catch (err) {
      showCombatAlert(err.message, { title: ability });
    }
  }
  for (const p of Object.values(session?.participants || {})) {
    if (p.id === userId || p.status !== 'participating') continue;
    for (const { ability, index } of abilityTriggers(p, 'creature_used_move', event, user)) {
      await CombatAPI.abilityReminder(p.id, ability, index, userId).catch(() => {});
    }
  }
}

/** Pressure: targeting its holder with a single-target move costs the attacker that move's VP again. */
async function _abilityTargetedTriggers(attackerId, targetId, move) {
  const target = session?.participants?.[targetId];
  if (!target || targetId === attackerId) return;
  const cost = parseInt(move?.vpCost, 10) || 0;
  for (const { ability, index, effect: e } of abilityTriggers(target, 'targeted', { direct: true })) {
    if (e.kind !== 'vp_cost_mod' || !cost) continue;
    await CombatAPI.abilityTrigger(targetId, ability, index, attackerId, Math.round(cost * ((e.multiplier || 2) - 1)))
      .catch(err => showCombatAlert(err.message, { title: ability }));
  }
}

/** Whether the target or someone on its side has a softening ability at all (Sturdy, Fur Coat, Friend Guard...) -- only
 * then is the hit previewed first (see _abilityDamageReactions). */
// --- Asking the player who makes the roll ---------------------------------------------------------------------------
// A roll, a "use it?" or a saving throw that belongs to a creature another player controls (the target's Sturdy d4, its
// Rough Skin roll, its save against the attacker's Static) pops up on THAT player's screen: the attacking device puts the
// question on the session (prompt-ask), the owner's device shows it and answers (prompt-answer), and the attacker waits
// with a "Waiting for ..." banner. Their own creatures, and ones nobody controls (a DM's enemies), are asked right here,
// as is anything the owner doesn't answer in time or that the attacker chooses to enter themselves.
const PROMPT_WAIT_MS = 90000;
const _promptsShown = new Set(); // prompt ids this device already popped up

/** One popup on this device: a roll (promptValueRoll's args), a "use it?" ({text, opts} for showCombatConfirm) or a saving
 * throw ({affectedId, moveUserId, opts} for confirmSecondarySave). Resolves with what the popup gave back. */
async function _runPrompt(kind, args) {
  if (kind === 'roll') return promptValueRoll(args);
  if (kind === 'confirm') return showCombatConfirm(args.text, args.opts || {});
  if (kind === 'pick') return pickOneMoveName(args.options || [], { title: args.title, message: args.message });
  if (kind === 'save') {
    const affected = session?.participants?.[args.affectedId];
    if (!affected) return null;
    return confirmSecondarySave(affected, affected.name, { ...(args.opts || {}), moveUser: session?.participants?.[args.moveUserId] || null });
  }
  return null;
}

/** Asks `kind` (see _runPrompt) on the screen of whoever controls `participant`; `label` names it on the waiting banner
 * ("Skarmory's Sturdy roll"). Resolves with the answer, the same as _runPrompt would. */
async function _askOwnerOf(participant, kind, args, label) {
  const remote = _askRemote(participant, kind, args, label);
  const result = remote ? await remote : null;
  return result?.answered ? result.answer : _runPrompt(kind, args);
}

/** The remote half of _askOwnerOf: null when `participant` is this player's own or nobody's (ask it here), otherwise a
 * promise of {answered, answer} -- answered false when the owner didn't answer in time, the attacker chose to enter it
 * themselves, or the question couldn't be posted. */
function _askRemote(participant, kind, args, label) {
  const me = _currentTrainerName();
  const owner = participant?.owner || '';
  if (!owner || owner === me || !participant?.id) return null;
  return (async () => {
    let promptId = null;
    try { promptId = (await CombatAPI.askPrompt(participant.id, kind, args, me))?.promptId || null; } catch { /* asked here instead */ }
    if (!promptId) return { answered: false };
    // A wait on another screen: the popups queued here may open meanwhile (popup-queue.js)
    const result = await whileWaitingOnOthers(_waitForPromptAnswer(promptId, owner, label));
    CombatAPI.clearPrompt(promptId).catch(() => {});
    return result;
  })();
}

/** save-picker.js's remote-save hook: a saving throw by a creature another player controls is made on their screen --
 * every move save (single target, area, the secondary save after a hit) and every ability save. The save step only;
 * the damage roll after it stays with the attacker. */
function _remoteSaveFor(target, { dc, ability, title, moveUserId, note, vsCondition }) {
  const mover = session?.participants?.[moveUserId];
  const label = `${target.name}'s ${ability ? `${ability} ` : ''}save${mover ? ` against ${mover.name}` : ''} (DC ${dc})`;
  const remote = _askRemote(target, 'save', { affectedId: target.id, moveUserId, opts: { dc, ability, title, note, vsCondition } }, label);
  return remote ? remote.then(r => (r?.answered && r.answer ? r.answer : null)) : null;
}

/** The attacker's side: a banner while the owner answers, with "Enter it here instead". Resolves {answered, answer} --
 * answered false when the banner's button was used, the wait ran out, or the question disappeared. */
function _waitForPromptAnswer(promptId, owner, label) {
  return new Promise((resolve) => {
    const banner = document.createElement('div');
    banner.className = 'prompt-wait-banner';
    banner.style.cssText = 'position:fixed;left:50%;bottom:1.2rem;transform:translateX(-50%);z-index:1300;max-width:92%;'
      + 'background:#1a1d36;border:1px solid rgba(255,203,5,0.6);border-radius:14px;padding:0.7rem 1rem;color:#e8ecff;'
      + 'box-shadow:0 8px 30px rgba(0,0,0,0.6);display:flex;gap:0.8rem;align-items:center;font-size:0.9rem;';
    banner.innerHTML = `<span>⏳ Waiting for <strong>${owner}</strong>: ${label}</span>`
      + '<button type="button" style="border:none;border-radius:999px;padding:0.35rem 0.8rem;font-weight:700;cursor:pointer;'
      + 'background:rgba(255,255,255,0.12);color:#e8ecff;white-space:nowrap;">Enter it here instead</button>';
    document.body.appendChild(banner);
    const started = Date.now();
    let done = false;
    const finish = (out) => { if (done) return; done = true; clearInterval(timer); banner.remove(); resolve(out); };
    banner.querySelector('button').addEventListener('click', () => finish({ answered: false }));
    const timer = setInterval(() => {
      const p = session?.pendingPrompts?.[promptId];
      if (p?.answered) finish({ answered: true, answer: p.answer });
      else if (Date.now() - started > PROMPT_WAIT_MS) finish({ answered: false });
    }, 300);
  });
}

/** The owner's side (every live update): pops up each question for one of this player's creatures, once, and sends
 * the answer back. */
function _answerPromptsForMe(s) {
  const me = _currentTrainerName();
  if (!me || _spectating) return;
  const pending = s?.pendingPrompts || {};
  // A question still open here that the asker took back (entered it themselves, or waited too long): close its popup.
  _promptsOpen.forEach((kind, id) => {
    if (pending[id]) return;
    _promptsOpen.delete(id);
    document.getElementById(_PROMPT_CLOSE_BUTTON[kind])?.click();
  });
  for (const p of Object.values(pending)) {
    if (p.answered || p.owner !== me || p.askedBy === me || _promptsShown.has(p.id)) continue;
    _promptsShown.add(p.id);
    // One at a time, in the screen's popup queue (popup-queue.js): an area move asks every creature's save at once, and
    // a player with two creatures in it gets two questions; a reaction offer or a concentration check may be up too.
    const stillPending = () => !!session?.pendingPrompts?.[p.id] && !session.pendingPrompts[p.id].answered;
    enqueuePopup(`prompt:${p.id}`, async () => {
      _promptsOpen.set(p.id, p.kind);
      const answer = await _runPrompt(p.kind, p.args || {}).catch(() => null);
      if (_promptsOpen.delete(p.id)) await CombatAPI.answerPrompt(p.id, answer ?? null).catch(() => {});
    }, { stillWanted: stillPending }); // taken back while it waited its turn: dropped
  }
}
const _promptsOpen = new Map(); // prompt id -> kind, while its popup is up on this screen

/** The DM's own status conditions (the Admin module's, the user's call, 2026-10-20) that went off on one of this player's
 * creatures (routes_combat.py's _fire_custom_status): a popup with what it does, and the effect it had by itself
 * (damage, heal, VP), for them to handle the rest -- one at a time, each once, then it's taken off the list. */
const _statusNoticesShown = new Set();
function _showStatusNotices(s) {
  const me = _currentTrainerName();
  if (!me || _spectating) return;
  for (const n of (s?.statusNotices || []).filter(x => x.owner === me && !_statusNoticesShown.has(x.id))) {
    _statusNoticesShown.add(n.id);
    const text = [n.effect ? `${n.name} ${n.effect}.` : '', n.description].filter(Boolean).join(String.fromCharCode(10, 10));
    // In turn with the screen's other popups (popup-queue.js); an alert already up is read first, never replaced.
    enqueuePopup(`notice:${n.id}`, () => queueCombatAlert(text || `${n.name}'s ${n.status} went off.`, { title: `🌀 ${n.name}: ${n.status}` })
      .finally(() => CombatAPI.dismissNotice(n.id).catch(() => {})));
  }
}

/** The server's concentration checks for this player's creatures (routes_combat.py _check_concentration_after_damage):
 * a Constitution save, DC half the damage (at least 10); a failure ends every move it concentrates on. One at a time,
 * and only when the save popup is free (a save or attack under way here goes first -- the next push picks it up). */
function _answerConcentrationChecks(s) {
  const me = _currentTrainerName();
  if (!me || _spectating) return;
  for (const check of Object.values(s?.concentrationChecks || {}).filter(c => c.owner === me)) {
    // In turn with the screen's other popups (popup-queue.js) -- each check once
    enqueuePopup(`concentration:${check.id}`, async () => {
      const holder = session?.participants?.[check.participantId];
      // Gone, or nothing left to keep (an earlier failed save, a Drop): no popup.
      if (!holder || !(holder.statuses || []).some(st => st.kind === 'condition' && st.apply === 'concentrating')) {
        await CombatAPI.concentrationSave(check.id, 'skip').catch(() => {});
        return;
      }
      const moves = check.moves.join(', ');
      const outcome = await confirmSecondarySave(holder, holder.name, {
        dc: check.dc, ability: 'CON', title: 'Concentration Save', hasDamage: false,
        note: `${holder.name} took ${check.damage} damage while concentrating on ${moves}: DC ${check.dc} (half the damage, at least 10). A failure ends ${check.moves.length > 1 ? 'all of them' : 'it'}.`,
      }).catch(() => null);
      await CombatAPI.concentrationSave(check.id, !outcome ? 'skip' : outcome.passed ? 'pass' : 'fail',
        outcome?.saveTotal != null ? `rolled ${outcome.saveTotal}` : '').catch(() => {});
    }, { stillWanted: () => !!session?.concentrationChecks?.[check.id] });
  }
}
// --- Items (pi-server/docs/item-effects-schema.md; the server's half: routes_combat.py's "Items") --------------------------
// What an item does while held runs with the abilities (abilityEffectsOf). Here: the rolls a berry eaten by itself is
// waiting for, and an item used on purpose -- from the bag (the trainer's action) or a held berry (its bonus action).

/** A combatant with what it holds counted into its initiative (Quick Claw). */
function _withItemInitiative(c) {
  const bonus = c ? itemInitiativeBonus(c) : 0;
  return bonus ? { ...c, initiativeScore: c.initiativeScore + bonus, initiativeTotal: c.initiativeTotal + bonus } : c;
}

/** The rolls this player's creatures' items are waiting for (session.pendingItems): a berry's dice, the save against an
 * enemy's Unnerve, Focus Band's d20, Harvest's d4. Each once, in turn with the screen's other popups. */
function _answerPendingItems(s) {
  const me = _currentTrainerName();
  if (!me || _spectating) return;
  for (const w of Object.values(s?.pendingItems || {}).filter(x => x.owner === me)) {
    enqueuePopup(`item:${w.id}`, async () => {
      const p = session?.participants?.[w.participantId];
      let value = null;
      if (p && w.kind === 'unnerve') {
        const outcome = await confirmSecondarySave(p, p.name, { dc: w.dc, ability: 'WIS', title: `Unnerve -- WIS save to eat its ${w.item}`,
          note: `${w.by}'s Unnerve: ${p.name} has to pass this to eat its ${w.item}.` }).catch(() => null);
        value = outcome ? (outcome.passed ? 1 : 0) : null;
      } else if (p && w.kind === 'roll') {
        value = await promptHealRoll({ dice: w.dice, moveModBonus: w.flat, targetName: p.name, moveName: w.item, pool: w.pool, bonusSource: w.item }).catch(() => null);
      } else if (p) {
        value = await promptValueRoll({ dice: w.dice, moveName: w.kind === 'harvest' ? 'Harvest' : w.item,
          description: w.kind === 'harvest' ? `${p.name}'s Harvest: roll a ${w.dice}. On ${w.min} or higher it gets its ${w.item} back.`
            : `${p.name} flinched. Its ${w.item}: roll a ${w.dice}. On ${w.min} or higher it doesn't.` }).catch(() => null);
      }
      await CombatAPI.resolveItem(w.id, value).catch(() => {});
    }, { stillWanted: () => !!session?.pendingItems?.[w.id] });
  }
}

/** combat.js's bag popup: `name` out of this trainer's bag, on a creature picked here. True once it's used. */
async function _useBagItem(name) {
  const me = _currentTrainerName();
  const trainer = Object.values(session?.participants || {}).find(p => p.owner === me && p.combatantType === 'trainer' && p.status === 'participating');
  if (!trainer) { showCombatAlert('Your trainer has to be in the battle to use an item.', { title: name }); return false; }
  if (trainer.actionUsed) { showCombatAlert(`${trainer.name} has already used their action this turn.`, { title: name }); return false; }
  const revives = itemData(name)?.use.effects.some(e => e.kind === 'revive');
  const list = Object.values(session.participants).filter(p => p.status === 'participating' && visibleToViewer(p, 'name') && (!revives || (p.currentHP ?? 0) <= 0))
    .sort((a, b) => _hostileTo(a, trainer) - _hostileTo(b, trainer) || (b.owner === me) - (a.owner === me));
  if (!list.length) { showCombatAlert('Nobody has fainted.', { title: name }); return false; }
  const target = await _pickParticipant(list, name, `Who is it for? Using it is ${trainer.name}'s action.`);
  return target ? _useItemOn(trainer.id, name, target.id) : false;
}

/** Uses an item: asks for its roll and the save against an enemy's Unnerve first, so backing out costs nothing. */
async function _useItemOn(userId, name, targetId) {
  const user = session?.participants?.[userId];
  const target = session?.participants?.[targetId];
  const item = itemData(name);
  if (!user || !target || !item?.use) return false;
  if (user === target && !(await showCombatConfirm(item.text || `Eat the ${name}?`, { title: name, yesLabel: `Eat ${name}`, noLabel: 'Cancel' }))) return false;
  const unnerve = unnervedBy(target);
  let amount = null, failed = false;
  if (unnerve) {
    const outcome = await confirmSecondarySave(target, target.name, { dc: unnerve.dc, ability: 'WIS', title: `${unnerve.ability} -- WIS save to use the ${name}`,
      moveUser: unnerve.holder, note: `${unnerve.holder.name}'s ${unnerve.ability}: ${target.name} has to pass this to use the ${name}.` });
    if (!outcome) return false;
    failed = !outcome.passed;
  }
  const rolled = item.use.effects.find(e => e.amount?.dice);
  const human = target.combatantType === 'trainer' && /Human:/.test(item.text || ''); // its own text -- the table's
  if (rolled && !failed) {
    if (human) amount = 0;
    else amount = await promptHealRoll({ dice: rolled.amount.dice, moveModBonus: rolled.amount.flat || 0, targetName: target.name, moveName: name, pool: rolled.pool || 'HP', bonusSource: name });
    if (amount == null) return false;
  }
  try {
    await CombatAPI.useItem(userId, name, targetId, amount, failed);
    return true;
  } catch (err) {
    showCombatAlert(err.message, { title: name });
    return false;
  }
}

/** Eject Button: "when hit by an attack, holder may switch out as a free action" -- asked on its trainer's screen, and a
 * yes opens the switch there (the same way Dragon Tail's does). A wild Pokemon has nobody to switch with. */
async function _offerItemSwitch(holder, item, attackerId) {
  if (!holder.owner || holder.combatantType !== 'pokemon' || (session?.participants?.[holder.id]?.currentHP ?? 0) <= 0) return;
  if (!holder.trainerId && !Object.values(session.participants).some(p => p.combatantType === 'trainer' && p.owner === holder.owner && p.side === holder.side)) return;
  const ok = await _askOwnerOf(holder, 'confirm', { text: `${holder.name} was hit. Use its ${item} to switch out for free?`,
    opts: { title: item, yesLabel: 'Switch out', noLabel: 'Stay in' } }, `use ${holder.name}'s ${item}?`);
  if (ok) await CombatAPI.requestForcedSwitch(holder.id, item, attackerId).catch(err => showCombatAlert(err.message, { title: item }));
}

// The button that closes each kind's popup without an answer.
const _PROMPT_CLOSE_BUTTON = { roll: 'healPopupClose', confirm: 'combatConfirmNo2', save: 'savePickerClose', pick: 'statusPickerCancel' };

function _mayBeSoftened(target) {
  return Object.values(session?.participants || {}).some(p => (p.id === target.id
    || (p.status === 'participating' && (p.owner || '') === (target.owner || '') && (p.side || '') === (target.side || '')))
    && abilityEffectsOf(p).some(({ effect: e }) => e.kind === 'damage_taken_mod'));
}

/** True once an ability effect's per-battle use limit is spent -- routes_combat.py's _ability_use_ok counts the uses
 * in the holder's `abilityUses` ("Ability:index", plus ":r<round>" for a once-per-round one). */
function _abilityUsesSpent(holder, ability, index, effect) {
  const uses = parseInt(effect?.limit?.uses, 10);
  if (!uses) return false;
  let key = `${ability}:${index}`;
  if (['round', 'turn'].includes(effect.limit.per)) key += `:r${session?.round}`;
  return (holder?.abilityUses?.[key] || 0) >= uses;
}

/** A hit about to land (previewed by the server, so `damageDealt` is its real size), softened by an ability (Sturdy, Fur
 * Coat, Void Shift, Chronoshift -- the target's own -- and an ally's Friend Guard within range): its die, or a "use it?"
 * for an optional / once-per-rest / reaction one, is asked here, BEFORE the hit -- so a knockout it prevents never fires
 * the attacker's Moxie / Beast Boost. Returns {holderId, ability, index} for apply-damage's soften, or null. */
async function _abilityDamageReactions({ attacker, target, event, damageDealt }) {
  if (!(damageDealt > 0)) return null;
  const candidates = [
    ...abilityTriggers(target, 'damaged', event, attacker).map(t => ({ ...t, holder: target })),
    ...abilityTriggers(target, 'hit_by', event, attacker).map(t => ({ ...t, holder: target })),
  ];
  for (const p of Object.values(session?.participants || {})) {
    if (p.id === target.id || p.status !== 'participating' || (p.owner || '') !== (target.owner || '') || (p.side || '') !== (target.side || '')) continue;
    const ft = creatureDistanceFt(session.board, p, target);
    abilityTriggers(p, 'ally_hit', event, attacker).forEach(t => {
      if (t.effect.radiusFt == null || (ft != null && ft <= t.effect.radiusFt)) candidates.push({ ...t, holder: p });
    });
  }
  for (const { ability, index, effect: e, holder } of candidates) {
    if (e.kind !== 'damage_taken_mod' || e.ends?.length && e.ends[0].type !== 'instant') continue; // Water Compaction lasts -- a reminder
    if (e.reaction && holder.reactionUsed) continue;
    if (_abilityUsesSpent(holder, ability, index, e)) continue; // Fur Coat's once per long rest, already used this battle
    const cut = Math.floor(damageDealt * (1 - (e.multiplier ?? 1)));
    if (!(cut > 0)) continue;
    const ko = event.hpBefore != null && event.hpBefore - damageDealt <= 0 ? ', which would knock it out' : '';
    // Asked on the screen of whoever controls the holder (_askOwnerOf) -- it's their roll / their choice.
    if (e.chance) {
      const rolled = await _askOwnerOf(holder, 'roll', {
        dice: `1${e.chance.die}`, moveName: ability,
        description: `${holder.name}'s ${ability} -- ${target.name} is about to take ${damageDealt} damage${ko}. Roll a ${e.chance.die}: on ${e.chance.min}+ it ${e.multiplier === 0 ? 'avoids the hit' : 'halves the hit'} (${cut} less).`,
      }, `${holder.name}'s ${ability} roll (${e.chance.die})`);
      if (rolled == null || rolled < e.chance.min) continue;
    } else if (e.optional || e.limit || e.reaction) {
      const uses = e.limit ? ` (${e.limit.uses}× per ${String(e.limit.per).replace('_', ' ')})` : '';
      const ok = await _askOwnerOf(holder, 'confirm', {
        text: `Use ${holder.name}'s ${ability}${uses}${e.reaction ? ', spending its reaction' : ''}? ${target.name} is about to take ${damageDealt} damage${ko} -- it takes ${cut} less.`,
        opts: { title: ability, yesLabel: `Use ${ability}`, noLabel: 'Not now' },
      }, `use ${holder.name}'s ${ability}?`);
      if (!ok) continue;
    }
    return { holderId: holder.id, ability, index }; // one softening per hit -- apply-damage checks and spends it
  }
  return null;
}

/** Abilities that fire on a landed hit (ability engine slice 3a): the target's hit_by / damaged effects (Rough Skin,
 * Static, Flame Body, Stench, Gooey, Cursed Body, Justified, Rattled, Motor Drive, Weak Armor, Stamina...) and the
 * attacker's `hits` effects (Poison Touch, Maritime Prowler, Hematophage). A die ("roll a d4, on a 4") or the affected
 * creature's save is asked here -- once per ability, so Static Wool's one save covers both its effects -- and each
 * effect that goes through is applied by the server (ability-trigger), which checks the ability is really there. */
async function _abilityHitTriggers({ attackerId, targetId, moveName, move, attackRoll, damageDealt, typeMultiplier,
  hpBefore = null, hpAfter = null, crit = false, targetFainted = false, drain = false }) {
  const attacker = session?.participants?.[attackerId];
  const target = session?.participants?.[targetId];
  if (!attacker || !target || attackerId === targetId) return;
  const row = findMoveRow(moveName) || move || {};
  const event = {
    melee: isMeleeMoveRow(row), moveType: (move && move.type) || row.type || '', damaging: (damageDealt ?? 0) > 0,
    vulnerable: (typeMultiplier ?? 1) > 1, attackRoll, hpBefore, damageDealt, drain,
  };
  // The target's Sturdy / Fur Coat was already asked before the hit landed (_abilityDamageReactions) -- damageDealt is
  // what got through.
  const fainted = targetFainted;
  if (hpAfter != null) event.hpAfter = hpAfter; // Wimp Out / Emergency Exit
  else if (hpBefore != null) event.hpAfter = hpBefore - (damageDealt ?? 0);
  const all = [
    ...abilityTriggers(target, 'hit_by', event, attacker).map(t => ({ ...t, holder: target, other: attacker })),
    ...abilityTriggers(target, 'damaged', event, attacker).map(t => ({ ...t, holder: target, other: attacker })),
    ...abilityTriggers(target, 'targeted', event, attacker).map(t => ({ ...t, holder: target, other: attacker })), // Liquid Ooze (drain)
    ...(fainted ? abilityTriggers(target, 'knocked_out', event, attacker).map(t => ({ ...t, holder: target, other: attacker })) : []), // Aftermath, Innards Out
    ...abilityTriggers(attacker, 'hits', event, target).map(t => ({ ...t, holder: attacker, other: target })),
    ...(crit ? abilityTriggers(attacker, 'crit_dealt', event, target).map(t => ({ ...t, holder: attacker, other: target })) : []), // Hustle
    ...(crit ? abilityTriggers(target, 'crit_taken', event, attacker).map(t => ({ ...t, holder: target, other: attacker })) : []), // Anger Point
    ...(event.melee ? abilityTriggers(target, 'contact', event, attacker).map(t => ({ ...t, holder: target, other: attacker })) : []), // Sedative Spines
  ];
  const handled = t => _TRIGGER_KINDS.has(t.effect.kind) && !t.effect.reaction
    && (!t.effect.valueFrom || t.effect.valueFrom === 'hit_move_type') // Color Change gets the move's type below
    && !(t.effect.save && abilitySaveDc(t.holder, t.effect.save) == null); // a save with no DC -- the table's
  // Shell Bell and Life Orb work once per turn: the second creature an area move hits doesn't set them off again.
  const fired = all.filter(handled).filter(t => !(itemData(t.ability) && _abilityUsesSpent(t.holder, t.ability, t.index, t.effect)));
  for (const t of all) {
    if (t.effect.kind === 'steal_item' && t.effect.when?.type === 'hits') { // Magician (only empty-handed -- its gate)
      if (String(t.other.item || '').trim()) await _moveItem('steal', { userId: t.holder.id, targetId: t.other.id, moveName: t.ability });
    } else if (t.effect.kind === 'switch_option' && !fainted) {
      await _offerItemSwitch(t.holder, t.ability, attackerId); // Eject Button
    }
  }
  // The rest is the table's -- a reminder each (Mummy, Ether Mirror, Water Compaction, Wimp Out, Anger Point...). The
  // softening reactions (_abilityDamageReactions) and Pressure (_abilityTargetedTriggers) were already handled.
  const reminded = new Set();
  for (const { ability, index, effect: e, holder, other } of all) {
    if (handled({ effect: e, holder }) || ['vp_cost_mod', 'steal_item', 'switch_option'].includes(e.kind)
      || (e.kind === 'damage_taken_mod' && (!e.ends?.length || e.ends[0].type === 'instant'))) continue;
    if (reminded.has(`${holder.id}:${ability}`)) continue;
    reminded.add(`${holder.id}:${ability}`);
    await CombatAPI.abilityReminder(holder.id, ability, index, other.id).catch(() => {});
  }
  const decided = new Map(); // ability -> did its die / save let it through (asked once)
  const failedBy = new Map(); // ability -> how much its save was failed by (Vector: 5+ gets through Safeguard)
  for (const { ability, index, effect: e, holder, other } of fired) {
    const affected = e.target === 'attacker' || e.target === 'target' ? other : holder;
    const key = `${holder.id}:${ability}`;
    if (!decided.has(key)) {
      let ok = true;
      // The holder's die is rolled by whoever controls the holder, a save by whoever controls the creature saving
      // (_askOwnerOf) -- the attacker's Static save on the attacker's own screen, Rough Skin's d4 on the target's.
      if (e.chance) {
        const rolled = await _askOwnerOf(holder, 'roll', {
          dice: `1${e.chance.die}`, moveName: ability,
          description: `${holder.name}'s ${ability} -- roll a ${e.chance.die}: it works on ${e.chance.min}${e.chance.min < Number(String(e.chance.die).slice(1)) ? '+' : ''}.`,
        }, `${holder.name}'s ${ability} roll (${e.chance.die})`);
        ok = rolled != null && rolled >= e.chance.min;
      }
      if (ok && e.save) {
        // Made on the screen of whoever controls the saver -- save-picker.js hands it over (_remoteSaveFor).
        const outcome = await confirmSecondarySave(affected, affected.name, {
          dc: abilitySaveDc(holder, e.save) || 0, ability: e.save.ability, title: `${holder.name}'s ${ability} -- ${e.save.ability} save`, moveUser: holder,
          vsCondition: e.kind === 'condition' && (e.options || [e.apply]).some(c => NEGATIVE_CONDITION_NAMES.has(String(c || '').toLowerCase())),
        });
        ok = !!outcome && !outcome.passed;
        if (ok) failedBy.set(key, Number(outcome.failBy) || 0);
      }
      decided.set(key, ok);
      if (!ok) continue;
    } else if (!decided.get(key)) {
      continue;
    }
    // The number for a rolled amount (Emberflame's 1d4 + proficiency, Static Wool's 1d6) or a share of the damage dealt.
    let amount = null;
    const a = e.amount;
    if (a && typeof a === 'object' && a.dice) {
      const bonus = a.plus === 'proficiency' ? Number(holder.proficiency) || 0 : 0;
      amount = await _askOwnerOf(holder, 'roll', { dice: a.dice, moveModBonus: bonus, moveName: ability,
        description: `${holder.name}'s ${ability} -- enter the ${a.dice} roll${bonus ? ` (+${bonus} added)` : ''}.` },
      `${holder.name}'s ${ability} ${a.dice} roll`);
      if (amount == null) continue;
    } else if (a && typeof a === 'object' && (a.fractionOfDamage != null || a.fractionOfDamageDealt != null)) {
      amount = Math.floor((damageDealt || 0) * (a.fractionOfDamage ?? a.fractionOfDamageDealt));
    }
    try {
      // Cursed Body: the move to disable is the one that just hit; Color Change: the type that hit it.
      let value = e.kind === 'condition' && e.apply === 'move_disabled' ? moveName
        : e.valueFrom === 'hit_move_type' ? event.moveType : null;
      if (e.kind === 'condition' && e.options?.length) {
        // Vector: the holder's controller picks which one (or none); the save's margin goes along as `amount`.
        value = await _askOwnerOf(holder, 'pick', { options: e.options, title: ability,
          message: `${affected.name} failed the save. Which condition does ${holder.name}'s ${ability} give?` }, `${holder.name}'s ${ability}`);
        if (!value) continue;
        amount = failedBy.get(`${holder.id}:${ability}`) || 0;
      }
      await CombatAPI.abilityTrigger(holder.id, ability, index, affected.id, amount, value);
    } catch (err) {
      // An immunity (Limber vs Static's paralysis...) or a spent use is just reported.
      showCombatAlert(err.message, { title: ability });
    }
  }
}

/** combat.js's setOnUseTrainerBuff hook: Second Wind and Rapid Orders do the real thing (see below); every other buff
 * returns null and just spends its charge like before. Both need the trainer and an active Pokemon in the battle and
 * are used on the trainer's own turn. */
async function _useTrainerBuff(name, closePopup) {
  if (name !== 'Second Wind' && name !== 'Rapid Orders') return null;
  const me = _currentTrainerName();
  const parts = Object.values(session?.participants || {});
  const trainer = parts.find(p => p.owner === me && p.combatantType === 'trainer');
  const pokemon = parts.find(p => p.owner === me && p.combatantType === 'pokemon' && p.status === 'participating');
  if (!trainer || !pokemon) {
    showCombatAlert(`${name} needs your trainer and an active Pokémon in the battle.`, { title: name });
    return false;
  }
  const activeId = session.reactingParticipantId || session.turnOrder[session.turnIndex];
  if (activeId !== trainer.id) {
    showCombatAlert(`${name} can only be used on ${trainer.name}'s own turn.`, { title: name });
    return false;
  }
  return name === 'Second Wind' ? _secondWind(trainer, pokemon, closePopup) : _rapidOrders(trainer, pokemon, closePopup);
}

/** Second Wind (a bonus action): roll the dice the trainer's current Second Wind text names (2d4 / 2d8 / 4d8 by
 * level), plus the CHA modifier -- and the proficiency bonus once the text says so (level 14) -- and the active
 * Pokemon gets that much VP back, up to its max. */
async function _secondWind(trainer, pokemon, closePopup) {
  if (trainer.bonusActionUsed) {
    showCombatAlert(`${trainer.name} has already used their bonus action this round.`, { title: 'Second Wind' });
    return false;
  }
  const td = loadTrainer();
  const level = parseInt(td.level, 10) || 1;
  let skills = [];
  try { skills = JSON.parse(sessionStorage.getItem('skills') || '[]'); } catch { /* falls back to the level-3 dice */ }
  const text = skills.filter(s => s.name === 'Second Wind' && level >= s.level).sort((a, b) => b.level - a.level)[0]?.fullEffect || '';
  const dice = /(\d+d\d+)/i.exec(text)?.[1] || '2d4';
  const prof = /proficiency/i.test(text) ? (parseInt(td.combat.proficiency, 10) || 0) : 0;
  const bonus = (parseInt(td.modifiers.charisma, 10) || 0) + prof;
  closePopup();
  const total = await promptHealRoll({
    dice, moveModBonus: bonus, targetName: pokemon.name, moveName: 'Second Wind', pool: 'VP',
    bonusSource: prof ? 'CHA + proficiency' : 'CHA',
  });
  if (total == null) return false;
  const fresh = session?.participants?.[pokemon.id] || pokemon;
  const restored = Math.max(0, Math.min((fresh.maxVP || 0) - (fresh.currentVP || 0), total));
  try {
    await CombatAPI.useBonusAction(trainer.id, 'Second Wind');
    await CombatAPI.updateStats(pokemon.id, { currentVP: (fresh.currentVP || 0) + restored });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Second Wind' });
    return false;
  }
  CombatAPI.logEvent({ type: 'heal', actorId: trainer.id, actorName: trainer.name, targetId: pokemon.id, targetName: pokemon.name,
    text: `${trainer.name} uses Second Wind: ${pokemon.name} restores ${restored} VP` }).catch(() => {});
  return true;
}

/** Rapid Orders: the active Pokemon takes one extra action right now -- it gets the floor like a reaction would
 * (routes_combat.py's _rapid_orders), and its End Turn hands it back to the trainer. */
async function _rapidOrders(trainer, pokemon, closePopup) {
  closePopup(); // the buffs popup would otherwise sit on top of the confirm
  const ok = await showCombatConfirm(
    `${pokemon.name} takes one extra action right now. When it presses End Turn, play goes back to ${trainer.name}.`,
    { title: 'Rapid Orders', yesLabel: 'Give the order', noLabel: 'Cancel' },
  );
  if (!ok) return false;
  try {
    await CombatAPI.rapidOrders(trainer.id, pokemon.id);
  } catch (err) {
    showCombatAlert(err.message, { title: 'Rapid Orders' });
    return false;
  }
  _setFocus(pokemon.id);
  return true;
}

/** combat.js's setOnBasicAction hook -- Disengage: spend the action, then straight onto the map to move. */
/** Mischief Maker ("each new round of initiative, it may take its turn whenever it wants"): { ability, next, last } for its
 * card's buttons -- `next` is the button's text ("Go next" before its turn, "First next round" once it's had it), `last`
 * whether "Go last" makes sense. null without the ability, or during its own turn. */
function _mischiefOptions(p) {
  const hit = abilityEffectsOf(p).find(({ effect: e }) => e.kind === 'initiative_position' && e.position === 'any');
  if (!hit || p.status !== 'participating') return null;
  const order = session?.turnOrder || [];
  const idx = order.indexOf(p.id), cur = session?.turnIndex ?? 0;
  if (idx < 0 || idx === cur) return null;
  const next = idx > cur ? (idx > cur + 1 ? 'Go next' : null) : (p.mischiefFirstRound === (session?.round || 0) + 1 ? null : 'First next round');
  const last = idx > cur && idx !== order.length - 1;
  return next || last ? { ability: hit.ability, next, last } : null;
}

async function _onBasicAction(action, participantId) {
  if (action.startsWith('eat:')) return _useItemOn(participantId, action.slice(4), participantId);
  if (action === 'ability') return _useActivatedAbility(participantId);
  if (action.startsWith('ability-gate:')) {
    // Reality Weaver's "third eye is open" (an ability's DM-confirmed condition): switched on / off.
    const p = session?.participants?.[participantId];
    const gate = p ? abilityGateToggles(p)[Number(action.split(':')[1])] : null;
    if (gate) await CombatAPI.setAbilityGate(participantId, gate.text, !gate.on).catch(err => showCombatAlert(err.message, { title: gate.ability }));
    return;
  }
  if (action === 'mischief-next' || action === 'mischief-last') {
    await CombatAPI.mischiefMove(participantId, action === 'mischief-last' ? 'last' : 'next').catch(err => showCombatAlert(err.message, { title: 'Mischief Maker' }));
    return;
  }
  if (action !== 'disengage' && action !== 'dash') return;
  const p = session?.participants?.[participantId];
  if (!p) return;
  // The DM acting for one of its own creatures out of turn: said in the same question (combat.js's _okOutOfTurn)
  const outOfTurn = !!_dmName && p.owner === _dmName && participantId !== (session.reactingParticipantId || session.turnOrder?.[session.turnIndex]);
  const dash = action === 'dash';
  const label = dash ? 'Dash' : 'Disengage';
  const ok = await showCombatConfirm(
    `${outOfTurn ? `It's not ${p.name}'s turn. Are you sure you want to do this? ` : ''}${dash
      ? `${p.name} uses its action to dash: double movement for the rest of this turn.`
      : `${p.name} uses its action to disengage: moving away this turn won't provoke opportunity attacks or reactions from anyone in melee range.`}`,
    { title: outOfTurn ? `Not its turn -- ${label}` : label, yesLabel: label, noLabel: 'Cancel' },
  );
  if (!ok) return;
  try {
    const res = dash ? await CombatAPI.dash(participantId) : await CombatAPI.disengage(participantId);
    if (_dmMapOpener) _dmMapOpener(participantId); // the DM console: its Map tab
    else showBattleMap(res?.data || session, _currentTrainerName(), { selectId: participantId });
  } catch (err) {
    showCombatAlert(err.message, { title: 'Error' });
  }
}

let _statusClickHandler = null;

/** One delegated listener for every shared-status badge on the page (own card or another participant's). */
function _bindStatusBadgeClicks() {
  if (_statusClickHandler) document.removeEventListener('click', _statusClickHandler);
  _statusClickHandler = (e) => {
    // The DM console: a click on one of its own creatures' names renames it there and then (the user's call, 2026-12-02)
    const nameEl = _dmName && e.target.closest?.('.combat-card-name');
    if (nameEl) _renameOnCard(nameEl);
    const badge = e.target.closest?.('.status-badge[data-server-status-id]');
    if (badge) _openStatusDetail(badge.dataset.combatantId, badge.dataset.serverStatusId);
    // A move on another participant's card (a player's for the DM, anyone else's for a player): its popup, to read.
    const viewMove = e.target.closest?.('.combat-move-view');
    const p = viewMove && session?.participants?.[viewMove.dataset.combatantId];
    if (p) showMoveDetailsReadOnly(viewMove.dataset.move, _moveViewFor(p), { round: session.round });
    const typeCalc = e.target.closest?.('.wip-type-calc-btn');
    if (typeCalc) showTypeCalculator((typeCalc.dataset.types || '').split(',').filter(Boolean));
  };
  document.addEventListener('click', _statusClickHandler);
}

// The DM console (dm-console.html) runs this same page as the DM: everything it controls is owned by 'DM'
// (routes_combat.py's DM_OWNER), so its enemies go through exactly the card and move engine a player's own creatures
// do, on the DM's screen. Only the DM console turns this on -- a player's screen never does.
let _dmName = '';
const DM_OWNER = 'DM'; // routes_combat.py's DM_OWNER

export function enableDmMode(name = DM_OWNER) {
  _dmName = name;
  setDmActsAnyTime(true); // the DM's own creatures may act out of turn (asked first -- combat.js's _okOutOfTurn)
  setViewerSeesEverything(true); // the visibility toggles are about what the players see, never the DM
}

/** DM console: a built combatant (combat.js's buildPokemonCombatant shape) as an enemy participant the DM owns --
 * the same payload a player's own Pokemon joins with, so every other screen can read its full stat block. */
export function dmEnemyParticipant(c) {
  return { ..._combatantToParticipant(c), side: 'enemy' };
}

function _currentTrainerName() {
  if (_dmName) return _dmName;
  const trainerData = loadTrainer();
  return trainerData.name || '';
}

/** DM console: places every one of the DM's creatures that isn't on the map yet, with the same placement screen the
 * players use. False when there is nothing to place. */
export function startDmPlacement() {
  if (!_dmName || !session?.active) return false;
  _placementQueue = Object.values(session.participants)
    .filter(p => p.owner === _dmName && p.status === 'participating' && !session.board?.tokens?.[p.id])
    .map(p => p.id);
  if (!_placementQueue.length) return false;
  _joinStage = 'placement';
  _rerenderFull();
  return true;
}
