// DM console -- watching a player's evolution (the user's call, 2026-12-27). When a player opens the evolution form a
// notice slides in, whatever module the DM is in: who evolves what, and "Watch the evolution". Watching opens a layer
// over the console that waits for the player, plays the evolution along with their phone and the display
// (js/utils/evolution-player.js; muted, the music is on the phone) and fades away again -- the DM is back where they
// were. The notice stays while the evolution plays: a late click joins where it is by then.
import { createEvolutionPlayer } from '../utils/evolution-player.js';
import { escapeHtml, toast } from './dm-common.js';

// A phone that drops out never says it's over: how long a notice stays without hearing more
const FORM_MS = 15 * 60000;
const PLAYING_MS = { play: 90000, default: 45000 };

const evolutions = new Map(); // by trainer: { id, key, trainer, fromName, toName, phase: 'form' | 'play' | 'default', url, ... }
const dismissed = new Map();  // trainer -> the key the DM closed: nothing more about it until the form opens again
let watching = null;          // { id, host, player, shown }

export function initEvolutionWatch() {
  window.addEventListener('app:evolution-video', (e) => onCue(e.detail || {}));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !watching) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // not also whatever is open under it
    closeWatch();
  }, true);
}

function onCue(cue) {
  const { stage, key } = cue;
  if (!stage || !key) return;
  const id = cue.trainer || key;
  let ev = evolutions.get(id);

  if (stage === 'stop' || stage === 'default-end') {
    if (dismissed.get(id) === key) dismissed.delete(id);
    if (!ev || ev.key !== key) return;
    const waiting = watching?.id === id && ev.phase === 'form';
    if (watching?.id === id) {
      watching.player.handle(cue);
      if (waiting) { removeHost(); toast(`${ev.trainer || 'The player'} cancelled the evolution`); }
    }
    forget(id);
    return;
  }

  if (stage === 'open') dismissed.delete(id);
  else if (dismissed.get(id) === key) return;
  if (!ev || ev.key !== key) {
    // the form opened -- or a later cue, when this page missed that one
    if (ev && watching?.id === id) removeHost();
    if (ev) forget(id);
    if (stage === 'default-flash') return;
    ev = { id, key, trainer: cue.trainer || '', fromName: cue.fromName || '', toName: cue.toName || '', phase: 'form', url: null };
    evolutions.set(id, ev);
  }

  if (stage === 'prepare') {
    if (ev.phase !== 'form') return;
    ev.url = cue.url;
  } else if (stage === 'play') {
    Object.assign(ev, { phase: 'play', url: cue.url, startedAt: Date.now() });
  } else if (stage === 'default-start') {
    Object.assign(ev, { phase: 'default', image: cue.fromImage, toImage: cue.toImage });
  } else if (stage === 'default-flash') {
    ev.image = cue.toImage; // a late click finds it evolved already
  }
  if (watching?.id === id) watching.player.handle({ ...cue, startedAt: ev.startedAt });

  clearTimeout(ev.timer);
  ev.timer = setTimeout(() => {
    if (watching?.id === id) {
      if (watching.shown) return; // it's on: the player ends it by itself
      closeWatch();
    }
    forget(id);
  }, PLAYING_MS[ev.phase] || FORM_MS);
  drawNotices();
}

function forget(id) {
  clearTimeout(evolutions.get(id)?.timer);
  evolutions.delete(id);
  drawNotices();
}

// ---------------------------------------------------------------------------
// The notices
// ---------------------------------------------------------------------------

function drawNotices() {
  let box = document.getElementById('dmEvoNotices');
  if (!box) {
    box = document.createElement('div');
    box.id = 'dmEvoNotices';
    box.className = 'dm-evo-notices';
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-evo]');
      const ev = btn && evolutions.get(btn.closest('.dm-evo-notice').dataset.id);
      if (!ev) return;
      if (btn.dataset.evo === 'watch') watch(ev);
      else dismiss(ev);
    });
    document.body.appendChild(box);
  }
  const shown = [...evolutions.values()].filter(ev => ev.id !== watching?.id);
  // kept in place, not rebuilt: a click never lands on a button that was just replaced
  [...box.children].forEach((el) => { if (!shown.some(ev => ev.id === el.dataset.id && ev.key === el.dataset.key)) el.remove(); });
  shown.forEach((ev) => {
    if ([...box.children].some(el => el.dataset.id === ev.id)) return;
    const el = document.createElement('div');
    el.className = 'dm-evo-notice';
    el.dataset.id = ev.id;
    el.dataset.key = ev.key;
    el.innerHTML = `<span class="dm-evo-text">✨ ${describe(ev)}</span>
      <button class="dm-btn primary" data-evo="watch">Watch the evolution</button>
      <button class="dm-btn small" data-evo="dismiss" title="Close" aria-label="Close">✕</button>`;
    box.appendChild(el);
  });
}

function describe(ev) {
  const who = ev.trainer ? `<b>${escapeHtml(ev.trainer)}</b>'s ` : '';
  return `${who}<b>${escapeHtml(ev.fromName || 'Pokémon')}</b> is evolving${ev.toName ? ` into <b>${escapeHtml(ev.toName)}</b>` : ''}`;
}

function dismiss(ev) {
  dismissed.set(ev.id, ev.key);
  forget(ev.id);
}

// ---------------------------------------------------------------------------
// Watching
// ---------------------------------------------------------------------------

function watch(ev) {
  if (watching) closeWatch();
  const host = document.createElement('div');
  host.className = 'dm-evo-watch';
  host.innerHTML = `<div class="dm-evo-waiting"><div>✨ ${describe(ev)}</div>
      <p>${ev.phase === 'form' ? `Waiting for ${escapeHtml(ev.trainer || 'the player')}…` : 'Loading…'}</p></div>
    <button class="dm-btn dm-evo-close" title="Close (Esc)" aria-label="Close">✕</button>`;
  document.body.appendChild(host);
  host.querySelector('.dm-evo-close').addEventListener('click', closeWatch);
  const mine = { id: ev.id, host, shown: false };
  mine.player = createEvolutionPlayer({
    host,
    catchUp: true,
    onShow: () => { mine.shown = true; },
    onFinish: () => { // over, or it never got to show: the console again
      if (watching !== mine) return;
      removeHost();
      dismiss(ev);
    },
  });
  watching = mine;
  void host.offsetWidth; // laid out first, so it fades in
  host.classList.add('visible');

  // where the evolution is by now
  const cue = { key: ev.key, fromName: ev.fromName, toName: ev.toName, url: ev.url };
  if (ev.phase === 'play') mine.player.handle({ ...cue, stage: 'play', startedAt: ev.startedAt });
  else if (ev.phase === 'default') mine.player.handle({ ...cue, stage: 'default-start', fromImage: ev.image, toImage: ev.toImage });
  else if (ev.url) mine.player.handle({ ...cue, stage: 'prepare' });
  drawNotices();
}

/** ✕ / Esc: before it has started the notice comes back; once it's playing the DM is done with it. */
function closeWatch() {
  if (!watching) return;
  const { id, player } = watching;
  const ev = evolutions.get(id);
  removeHost();
  player.close();
  if (ev && ev.phase !== 'form') dismiss(ev);
  else drawNotices();
}

function removeHost() {
  if (!watching) return;
  const { host, player, shown } = watching;
  watching = null;
  host.classList.remove('visible');
  if (!shown) player.close(); // (a clip fetched for nothing is let go)
  setTimeout(() => host.remove(), 700);
}
