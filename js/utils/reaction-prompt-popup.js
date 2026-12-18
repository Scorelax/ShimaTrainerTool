// Reactor-side half of the reaction-window system (see routes_combat.py's own
// module docstring, and utils/reaction-window.js for the attacker-side wait).
// Unlike every other popup in this app (called once, awaited, done), this one
// is driven externally by combat-wip.js's own live session updates -- call
// showReactionPromptIfEligible(session, myParticipantIds) on every push; it
// shows/updates/hides itself as session.pendingReaction changes, and no-ops
// when there's nothing relevant to this device. A 10-second countdown ticks
// locally against the window's own expiresAt; if it reaches 0 without the
// human answering, every one of this device's still-undecided eligible
// participants is auto-declined -- same trust model as this app's Move DC/
// stat popups, just with an actual timeout since "do nothing" needs to mean
// something here (an unopened reaction is a real answer -- opting out -- not
// merely a popup nobody happened to click through).
import { CombatAPI } from '../api.js';
import { enqueuePopup } from './popup-queue.js';

function _injectStyles() {
  if (document.getElementById('reaction-prompt-styles')) return;
  const style = document.createElement('style');
  style.id = 'reaction-prompt-styles';
  style.textContent = `
    .reaction-prompt-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.6); z-index: 1300; justify-content: center; align-items: flex-start; padding-top: 4vh; }
    .reaction-prompt-box { background: #1e1e34; border: 2px solid #FFD700; border-radius: 16px; max-width: 400px; width: 90%; padding: 1.2rem; color: #e0e0e0; box-shadow: 0 10px 40px rgba(0,0,0,0.7); }
    .reaction-prompt-title { font-weight: 900; font-size: 1.1rem; margin-bottom: 0.3rem; text-transform: uppercase; color: #FFD700; }
    .reaction-prompt-desc { font-size: 0.9rem; color: #cfd0e0; margin-bottom: 0.7rem; }
    .reaction-prompt-timer { font-size: 0.85rem; color: #a0a0c0; margin-bottom: 0.8rem; }
    .reaction-prompt-timer strong { color: #FFD700; }
    .reaction-prompt-option { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; background: rgba(255,255,255,0.06); border-radius: 10px; padding: 0.6rem 0.8rem; margin-bottom: 0.5rem; }
    .reaction-prompt-option-name { font-weight: 700; }
    .reaction-prompt-option-moves { font-size: 0.78rem; color: #a0a0c0; }
    .reaction-prompt-react-btn { padding: 0.5rem 0.9rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 8px; font-weight: 700; cursor: pointer; }
    .reaction-prompt-ignore-btn { width: 100%; margin-top: 0.4rem; padding: 0.55rem; background: rgba(255,255,255,0.1); color: #e0e0e0; border: none; border-radius: 8px; font-weight: 700; cursor: pointer; }
  `;
  document.head.appendChild(style);
}

let _overlay = null;
let _tickTimer = null;
let _shownWindowId = null; // which pendingReaction.id is currently on screen, so a repeat push doesn't re-render/flicker
let _declinedThisWindow = new Set(); // participantIds this device already answered for, this window

function _ensureDom() {
  if (_overlay) return;
  _injectStyles();
  _overlay = document.createElement('div');
  _overlay.className = 'reaction-prompt-overlay';
  _overlay.id = 'reactionPromptPopup';
  _overlay.style.display = 'none';
  _overlay.innerHTML = `
    <div class="reaction-prompt-box">
      <div class="reaction-prompt-title">React?</div>
      <div class="reaction-prompt-desc" id="reactionPromptDesc"></div>
      <div class="reaction-prompt-timer">Time left: <strong id="reactionPromptTimer">10s</strong></div>
      <div id="reactionPromptOptions"></div>
      <button class="reaction-prompt-ignore-btn" id="reactionPromptIgnore">Don't React</button>
    </div>`;
  document.body.appendChild(_overlay);
  document.getElementById('reactionPromptIgnore').addEventListener('click', () => _declineAll());
}

function _hide() {
  if (_overlay) _overlay.style.display = 'none';
  if (_tickTimer) { clearInterval(_tickTimer); _tickTimer = null; }
  _shownWindowId = null;
  _declinedThisWindow = new Set();
  const done = _resolveShown;
  _resolveShown = null;
  done?.(); // the popup queue's turn for it is over
}

async function _declineAll() {
  const ids = [..._currentMine];
  _hide();
  for (const id of ids) {
    try { await CombatAPI.declineReaction(id); } catch { /* window may have already closed -- fine */ }
  }
}

async function _react(participantId, onReacted) {
  // This screen's other creatures in the same offer haven't answered: theirs comes back once this reaction is done (a
  // new popup-queue key, showReactionPromptIfEligible), their clock held till then -- the DM reacting with one of two
  // creatures left the other "deciding" behind the attacker's wait until it ran out (the every-species test, Dec 17).
  const windowId = _shownWindowId;
  const others = [..._currentMine].filter(id => id !== participantId);
  _hide();
  try {
    await CombatAPI.reactionStart(participantId);
    if (windowId && others.length) CombatAPI.reactionOfferSeen(windowId, others, false, true).catch(() => {});
    onReacted?.(participantId);
  } catch (err) {
    // Someone else's "yes" landed first, or the window already closed -- nothing
    // more to do here, the next session push will reflect reality either way.
    console.warn('Reaction start failed (likely lost a race to another reactor):', err?.message || err);
  }
}

let _currentMine = new Set(); // the participant ids this device is currently being asked about
// The offer waits its turn in the screen's popup queue (popup-queue.js -- one popup at a time, a reaction offer ahead of
// the others): the latest push's window and this device's undecided creatures in it, read when its turn comes.
let _latest = { pr: null, mine: [], getName: null, onReacted: null };
let _resolveShown = null;

/**
 * Call on every session update. `session` is the live combat state,
 * `myParticipantIds` this device's own participant ids (Set or array),
 * `getName(id)` an optional lookup for a friendlier display name.
 * `onReacted(participantId)` fires once this device's own reaction-start
 * succeeds, so the caller can switch focus to that combatant's card.
 */
export function showReactionPromptIfEligible(session, myParticipantIds, { getName, onReacted } = {}) {
  const pr = session?.pendingReaction;
  const mineSet = myParticipantIds instanceof Set ? myParticipantIds : new Set(myParticipantIds || []);
  const mine = pr ? Object.keys(pr.eligible || {}).filter(id => mineSet.has(id) && !pr.eligible[id].responded) : [];
  _latest = { pr, mine, getName, onReacted };

  if (!pr || !mine.length) { if (_shownWindowId) _hide(); return; }

  _currentMine = new Set(mine);
  if (_shownWindowId === pr.id) return;
  const windowId = pr.id;
  // (keyed by who's still deciding too: once one of them has reacted, the rest are offered again)
  const queued = enqueuePopup(`reaction:${windowId}:${[...mine].sort().join(',')}`, () => _showWindow(windowId), {
    urgent: true, stillWanted: () => _latest.pr?.id === windowId && _latest.mine.length > 0,
  });
  // Waiting its turn behind another popup here: the server holds these creatures' clock until it's on screen (_showWindow).
  if (queued && _shownWindowId !== windowId) CombatAPI.reactionOfferSeen(windowId, mine, false).catch(() => {});
}

/** The time this screen's creatures have left to decide, in ms -- null while the clock is held (the attacker still
 * rolling, or the server hasn't heard yet that the offer is up). Read from the latest push of window `windowId`. */
function _msLeft(windowId) {
  const pr = _latest.pr;
  if (!pr || pr.id !== windowId || pr.preparing) return null;
  const ends = [..._currentMine].map(id => pr.eligible?.[id]).filter(e => e && !e.responded).map(e => e.expiresAt);
  if (!ends.length || ends.some(t => t == null)) return null;
  return Math.max(...ends) - Date.now();
}

/** Opens the offer for window `windowId` (its turn in the popup queue came); resolves once it's closed. */
function _showWindow(windowId) {
  const { pr, mine, getName, onReacted } = _latest;
  if (!pr || pr.id !== windowId || !mine.length) return Promise.resolve();
  return new Promise((resolve) => {
    _resolveShown = resolve;
    _currentMine = new Set(mine);
    _ensureDom();
    _shownWindowId = pr.id;
    _declinedThisWindow = new Set();
    // (an area move: the creatures caught in it that this screen's creatures may react for)
    const anchorIds = pr.anchorIds?.length > 1 ? [...new Set(mine.flatMap(id => pr.eligible[id]?.anchors || []))] : null;
    const anchorName = anchorIds?.length
      ? (anchorIds.length > 3 ? `${anchorIds.slice(0, 3).map(id => getName?.(id) || '?').join(', ')} and ${anchorIds.length - 3} more`
        : anchorIds.map(id => getName?.(id) || '?').join(', ').replace(/, ([^,]*)$/, ' and $1'))
      : getName?.(pr.anchorId) || 'a participant';
    const triggerText = pr.trigger === 'damaged' ? `${anchorName} just took damage` : pr.trigger === 'moved_away' ? `${anchorName} is moving away` : pr.trigger === 'switch_out' ? `${anchorName} is being switched out` : pr.trigger === 'switch_in' ? `${anchorName} was just sent out` : anchorIds?.length > 1 ? `${anchorName} are being targeted` : `${anchorName} is being targeted`;
    // Opened as the attacker started rolling: reacting now comes before the attack lands (the attacker's popup waits).
    const attackerName = pr.attackerId && pr.attackerId !== pr.anchorId ? getName?.(pr.attackerId) : '';
    const by = attackerName ? ` by ${attackerName}${pr.moveName ? `'s ${pr.moveName}` : ''}` : '';
    document.getElementById('reactionPromptDesc').textContent = pr.preparing
      ? `${triggerText}${by} -- the attack is being rolled. React now to act before it lands.`
      : `${triggerText}${by && pr.trigger === 'targeted' ? by : ''}. You may react.`;
    document.getElementById('reactionPromptOptions').innerHTML = mine.map(id => `
      <div class="reaction-prompt-option" data-participant-id="${id}">
        <div>
          <div class="reaction-prompt-option-name">${getName?.(id) || id}</div>
          <div class="reaction-prompt-option-moves">${(pr.eligible[id].moves || []).join(', ')}</div>
        </div>
        <button class="reaction-prompt-react-btn" data-react-for="${id}">React</button>
      </div>`).join('');
    document.querySelectorAll('[data-react-for]').forEach(btn => {
      btn.addEventListener('click', () => _react(btn.dataset.reactFor, onReacted));
    });
    _overlay.style.display = 'flex';
    // Up on screen now: these creatures' 10 seconds start (the server's clock, _msLeft)
    CombatAPI.reactionOfferSeen(windowId, mine, true).catch(() => {});

    if (_tickTimer) clearInterval(_tickTimer);
    const tick = () => {
      const msLeft = _msLeft(windowId);
      const el = document.getElementById('reactionPromptTimer');
      if (el) {
        el.textContent = msLeft !== null ? `${Math.max(0, Math.ceil(msLeft / 1000))}s`
          : _latest.pr?.preparing ? 'until the attack is rolled' : '10s';
      }
      if (msLeft !== null && msLeft <= 0) _declineAll();
    };
    tick();
    _tickTimer = setInterval(tick, 250);
  });
}
