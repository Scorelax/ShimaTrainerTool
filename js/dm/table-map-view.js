// The table's battle map zooms with the DM (the user's call, 2026-12-02): a bigger grid makes every square smaller on
// the table screen, so whatever part of the battle map the DM zooms into here -- the Map tab (battle-map-popup.js) or
// Edit map (map-editor.js) -- battle-map.html shows too. Fit shows the whole map there again. The players' own phones
// keep their own zoom.
//
// The view is sent as the board's columns and rows in view, as fractions ({c0, c1, r0, r1}), so it means the same
// whichever way each screen shows the map, and the DM's zoom (1 = the whole map): the table zooms in as far, round the
// middle of what the DM sees. `battle` (the session's logFile) keeps an old battle's view off a new one.
// Sent a few times a second while the DM zooms or scrolls (not stored), then stored once it comes to rest.
import { DmAPI } from '../api.js';

const LIVE_MS = 150; // at most this often while it moves
const REST_MS = 700; // ...and stored this long after the last change

let lastSent = '';
let lastAt = 0;
let pending = null;
let liveTimer = 0;
let restTimer = 0;

const round = v => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;

/** `rect`: {c0, c1, r0, r1} -- the board's columns (c) and rows (r) in view, as fractions of the board; `zoom`: the
 * DM's zoom (1 = the whole map fitted). */
export function pushTableMapView(rect, battle, zoom = 1) {
  if (!rect || !battle) return;
  zoom = Math.round(Math.max(1, Number(zoom) || 1) * 100) / 100;
  let view = { c0: round(rect.c0), c1: round(rect.c1), r0: round(rect.r0), r1: round(rect.r1), zoom, battle };
  // (the whole map: exactly that)
  if (zoom <= 1.01) view = { c0: 0, c1: 1, r0: 0, r1: 1, zoom: 1, battle };
  if (view.c1 - view.c0 < 0.001 || view.r1 - view.r0 < 0.001) return;
  const key = JSON.stringify(view);
  if (key === lastSent && !pending) return;
  pending = view;
  const send = (save) => {
    if (!pending) return;
    const v = pending;
    if (!save) { lastSent = JSON.stringify(v); lastAt = Date.now(); } else pending = null;
    DmAPI.saveBattleMapView(v, { save }).catch(() => {});
  };
  clearTimeout(restTimer);
  restTimer = setTimeout(() => send(true), REST_MS);
  if (liveTimer) return;
  const wait = Math.max(0, LIVE_MS - (Date.now() - lastAt));
  liveTimer = setTimeout(() => { liveTimer = 0; send(false); }, wait);
}

/** {x0, x1, y0, y1} (map-zoom.js's visibleFraction: the part of the map on screen, as fractions of its box) -> the
 * board's columns and rows in view. `tv`: the map shown the way the table screen shows it (map-view.js: the board's
 * columns run down, its rows across, row 0 at the right); otherwise the board's own way (the players' map, and the DM's
 * upright map -- columns across, row 0 at the top). */
export function boardRectOf(f, { tv = false } = {}) {
  if (!f) return null;
  return tv ? { c0: f.y0, c1: f.y1, r0: 1 - f.x1, r1: 1 - f.x0 } : { c0: f.x0, c1: f.x1, r0: f.y0, r1: f.y1 };
}
