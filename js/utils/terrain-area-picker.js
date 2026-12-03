// "Where does the terrain go?" -- shown when a terrain move (Electric/Grassy/Misty/Psychic Terrain) is used. The
// caster sees the battle map with the move's area around themselves pre-marked, can stamp the area onto another tile
// (a new stamp replaces the last one), and with the stamp off can click or drag to paint/erase tiles by hand (so a
// platform, a boat, an island can get the effect and the sea around it doesn't), or press "All map" for the whole
// battlefield. The area is a square: diagonals cost the same as straight moves, so "within 15ft" is 3 squares out on every
// side, diagonals included. Resolves to { cells: ["col,row", ...] } for a marked area or
// { all: true } for the whole map. There is deliberately no cancel: by the time this opens the move's VP is already
// spent, so the caster has to say where it goes.
//
// The effect then applies to whoever is standing on those tiles (conditions.py's terrains_affecting on the server,
// move-effects.js's terrainsAffecting on the client) instead of to everybody in the battle.
import { patchPortraitMedia } from './sprite-media.js';
import { visibleToViewer } from './combat-visibility.js';
import { gridCellsHtml, gridTemplateStyle, cellRect, footprintForSize } from './battle-map-grid.js';
import { injectBattleMapStyles, squareCells, ZONE_RGB, spriteTransform } from './battle-map-view.js';
import { cellDistanceFt } from './move-range.js';
import { attachMapZoom, zoomControlsHtml, clampText } from './map-zoom.js';

/** A move's area radius from its range text: the distance next to "radius"/"circle" if there is one ("Self (30ft. radius)"
 * -> 30, "100ft., 50ft. radius" -> 50), otherwise the first distance ("Self, 50ft." -> 50). null if none. */
export function radiusFtFromRange(rangeText) {
  const text = String(rangeText || '');
  const m = /(\d+)\s*(?:ft|feet|foot)\.?\s*(?:radius|circle)/i.exec(text) || /(\d+)\s*(?:ft|feet|foot)/i.exec(text);
  return m ? Number(m[1]) : null;
}

function _injectStyles() {
  if (document.getElementById('terrain-area-picker-styles')) return;
  injectBattleMapStyles();
  const style = document.createElement('style');
  style.id = 'terrain-area-picker-styles';
  style.textContent = `
    .tap-overlay { position: fixed; inset: 0; z-index: 1100; display: flex; align-items: center; justify-content: center; background: rgba(2,3,10,0.85); backdrop-filter: blur(4px); }
    .tap-card { width: 94%; max-width: 640px; max-height: 94vh; overflow-y: auto; background: linear-gradient(180deg, #1a1d36, #11132a); border: 1px solid rgba(var(--zc), 0.45); border-radius: 18px; padding: 1rem 1.1rem 1.1rem; color: #e0e0e0; box-shadow: 0 14px 50px rgba(0,0,0,0.7), 0 0 30px rgba(var(--zc), 0.18); }
    .tap-title { margin: 0 0 0.2rem; font-size: 1.15rem; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; color: rgb(var(--zc)); text-shadow: 0 0 12px rgba(var(--zc), 0.5); }
    .tap-sub { font-size: 0.82rem; color: #a0a8d0; margin-bottom: 0.7rem; }
    .tap-stage { touch-action: none; user-select: none; }
    .tap-stage .bmap-cell { cursor: crosshair; }
    .tap-stage .bmap-tokens { z-index: 2; }
    .tap-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0 0 0.6rem; }
    .tap-actions button { border: none; border-radius: 999px; padding: 0.45rem 1rem; font-size: 0.85rem; font-weight: 700; cursor: pointer; background: rgba(255,255,255,0.1); color: #e8ecff; }
    .tap-actions button:hover { background: rgba(255,255,255,0.2); }
    .tap-actions .tap-confirm { margin-left: auto; background: linear-gradient(135deg, rgb(var(--zc)), rgba(var(--zc), 0.6)); color: #0b0d1a; box-shadow: 0 0 16px rgba(var(--zc), 0.45); }
    .tap-actions .tap-confirm:disabled { opacity: 0.4; cursor: not-allowed; box-shadow: none; }
    .tap-count { font-size: 0.8rem; color: #a0a8d0; }
    .tap-actions button.on { background: rgba(var(--zc), 0.55); color: #0b0d1a; }
    .tap-stage .bmap-cell.tap-far:not(.painting) { background: rgba(0,0,0,0.55); cursor: not-allowed; }
    .tap-stage .bmap-cell.tap-near:not(.painting) { background: rgba(var(--zc), 0.1); box-shadow: inset 0 0 0 0.5px rgba(var(--zc), 0.4); }
    .tap-stage .bmap-cell.tap-impact { box-shadow: inset 0 0 0 3px #ffd34d; }
  `;
  document.head.appendChild(style);
}

/**
 * @param {object} session   the shared combat session (needs board + participants)
 * @param {string} casterId  participant using the move -- the area is centred on their token
 * @param {string} title     e.g. "Grassy Terrain"
 * @param {string} kind      terrain kind for the colour ('electric' | 'grassy' | 'misty' | 'psychic')
 * @param {number|null} radiusFt  the move's own radius, to pre-paint (null = start empty)
 * @param {boolean} centeredOnCaster  false for a move "centered on a point in range" (Hail, Sandstorm): starts empty
 *                                    with the stamp armed, so the caster clicks where the centre goes
 * @param {number|null} heightFt  only shown in the prompt ("40ft high") -- who a cylinder actually reaches is decided by the caller
 * @param {boolean} allowCancel  adds a Cancel button (resolves null). Off for a move whose VP is already spent; on for
 *                               "select targets from the map", where backing out costs nothing
 * @param {string} confirmLabel  the confirm button's text
 * @param {boolean} fixedAroundCaster  an area move "within N feet of you" (Bug Buzz, Earthquake...): it stays around the
 *                               caster -- no stamp to move it, no whole map; tiles can only be taken out of it (or put
 *                               back) within its radius. (A terrain move keeps both: the caster may give it to a platform.)
 * @param {{col,row}[]} otherCenters  impact points already placed for this use (Draco Meteor's 3): outlined, and a new
 *                               stamp can't go on one of them ("The points can't be the same")
 * @returns {Promise<{cells: string[], center: {col, row} | null} | {all: true} | null>}  center: where the stamp was dropped
 */
export function pickTerrainArea({ session, casterId, title, kind, radiusFt, centeredOnCaster = true, heightFt = null, allowCancel = false, confirmLabel = 'Confirm area', maxCenterFt = null, fixedAroundCaster = false, otherCenters = [] }) {
  _injectStyles();
  return new Promise((resolve) => {
    const board = session.board;
    const { cols, rows } = board.grid;
    const caster = session.participants[casterId];
    const casterPos = board.tokens[casterId];
    const rgb = ZONE_RGB[kind] || ZONE_RGB.other;

    // The marked area is the stamped one plus whatever was painted by hand. A new stamp REPLACES the last stamp (it moves
    // the move's area); hand-painted tiles stay until erased or cleared.
    let stamped = new Set();
    let stampCenter = null; // the square the last stamp was dropped on (null: around the caster, or none)
    const manual = new Set();
    const painted = new Set();
    const rebuild = () => { painted.clear(); stamped.forEach(c => painted.add(c)); manual.forEach(c => painted.add(c)); };
    const aroundCaster = () => (casterPos && radiusFt
      ? squareCells(board, casterPos.col, casterPos.row, footprintForSize(caster?.size), radiusFt / 5) : new Set());
    if (centeredOnCaster) stamped = aroundCaster();
    rebuild();
    let stamp = !centeredOnCaster && !!radiusFt; // click = drop the move's area centred on that tile
    // A move placed "at a point within range": the centre keeps to the range, and no tile goes past range + radius.
    // One around the caster (fixed): no tile past its radius (the user's report, 2026-12-03: it could go anywhere).
    const awayFt = (col, row) => cellDistanceFt(board, caster, col, row);
    const fixed = fixedAroundCaster && centeredOnCaster && !!radiusFt && !!casterPos && awayFt(casterPos.col, casterPos.row) != null;
    if (fixed) stamp = false;
    const limited = fixed || (maxCenterFt != null && !!casterPos && awayFt(casterPos.col, casterPos.row) != null);
    const reachFt = fixed ? radiusFt : limited ? maxCenterFt + (radiusFt || 0) : Infinity;
    const shadeFt = fixed ? radiusFt : maxCenterFt; // the lit squares: where the centre may go / what the area can cover
    const impactKeys = new Set((otherCenters || []).map(c => `${c.col},${c.row}`));

    const overlay = document.createElement('div');
    overlay.className = 'tap-overlay';
    overlay.innerHTML = `
      <div class="tap-card" style="--zc:${rgb}">
        <h3 class="tap-title">${title}</h3>
        <div class="tap-sub">${fixed
          ? `The ${radiusFt}ft around ${caster?.name || 'the caster'}${heightFt ? ` (${heightFt}ft high)` : ''} -- it goes off around them, so it can't be moved. Click or drag to take tiles out of it (or put them back); start a drag on a marked tile to erase. Only creatures standing on these tiles are affected.`
          : `Mark where it takes effect${heightFt ? ` (${heightFt}ft high)` : ''}${limited ? ` — its centre within ${maxCenterFt}ft of ${caster?.name || 'the caster'} (the lit squares)` : ''}${impactKeys.size ? ' — the outlined squares are the impact points already placed; this one has to go on another square' : ''}${radiusFt && centeredOnCaster ? ` — pre-filled with the ${radiusFt}ft area around ${caster?.name || 'the caster'}` : ''}. ${radiusFt ? `With the stamp on, a click drops the ${radiusFt}ft area centred on that tile (a new click moves it); turn the stamp off to ` : ''}${radiusFt ? 'click' : 'Click'} or drag to paint tiles by hand; start a drag on a marked tile to erase. Only creatures standing on these tiles are affected.`}</div>
        <div class="tap-actions">
          ${zoomControlsHtml()}
          ${radiusFt && !fixed ? `<button type="button" data-act="stamp" class="${stamp ? 'on' : ''}">Stamp ${radiusFt}ft</button>` : ''}
          ${radiusFt && casterPos ? `<button type="button" data-act="circle">Around ${caster?.name || 'caster'}</button>` : ''}
          ${limited ? '' : '<button type="button" data-act="all">🗺️ All map</button>'}
          <button type="button" data-act="clear">Clear</button>
          ${allowCancel ? '<button type="button" data-act="cancel">Cancel</button>' : ''}
          <span class="tap-count"></span>
          <button type="button" class="tap-confirm" data-act="confirm">${confirmLabel}</button>
        </div>
        <div class="tap-viewport">
          <div class="bmap-stage tap-stage" style="aspect-ratio:${cols} / ${rows}; --zc:${rgb}">
            <div class="bmap-grid"></div>
            <div class="bmap-tokens"></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    // The whole screen, buttons above the map, the map fitted and zoomable (map-zoom.js).
    overlay.querySelector('.tap-card').classList.add('mz-fullcard');
    clampText(overlay.querySelector('.tap-sub'));
    attachMapZoom({ viewport: overlay.querySelector('.tap-viewport'), stage: overlay.querySelector('.tap-stage'), getGrid: () => board.grid, controls: overlay.querySelector('.tap-actions') }).refit();

    const stage = overlay.querySelector('.tap-stage');
    const grid = overlay.querySelector('.bmap-grid');
    const tokenLayer = overlay.querySelector('.bmap-tokens');
    const countEl = overlay.querySelector('.tap-count');
    const confirmBtn = overlay.querySelector('.tap-confirm');

    if (board.backgroundImage) {
      stage.classList.add('has-bg');
      stage.style.backgroundImage = `url(${board.backgroundImage})`;
    }
    grid.setAttribute('style', gridTemplateStyle(board));
    grid.innerHTML = gridCellsHtml(board, 'bmap-cell', (limited || impactKeys.size) ? (col, row) => [
      limited ? (awayFt(col, row) > shadeFt ? 'tap-far' : 'tap-near') : '', impactKeys.has(`${col},${row}`) ? 'tap-impact' : '',
    ].filter(Boolean).join(' ') : undefined);

    // Tokens for context only -- the caster ringed in gold.
    Object.entries(board.tokens).forEach(([id, pos]) => {
      const p = session.participants[id];
      if (!p) return;
      const el = document.createElement('div');
      el.className = `bmap-token ${p.side}${id === casterId ? ' mine' : ''}${(pos.z || 0) > 0 ? ' airborne' : ''}`;
      Object.assign(el.style, cellRect(board, pos.col, pos.row, footprintForSize(p.size)));
      const name = visibleToViewer(p, 'name') ? p.name : '???';
      el.title = name;
      el.innerHTML = `<div class="bmap-token-portrait"><div class="bmap-sprite" style="transform:${spriteTransform(pos.facing || 0)}"></div></div>`;
      patchPortraitMedia(el.querySelector('.bmap-sprite'), p.image, name, { small: true });
      if ((pos.z || 0) > 0) el.insertAdjacentHTML('beforeend', `<span class="bmap-alt">↑${pos.z}ft</span>`);
      tokenLayer.appendChild(el);
    });

    const cellEls = new Map([...grid.querySelectorAll('[data-cell]')].map(el => [el.dataset.cell, el]));
    const refresh = () => {
      cellEls.forEach((el, key) => el.classList.toggle('painting', painted.has(key)));
      countEl.textContent = `${painted.size} tile${painted.size === 1 ? '' : 's'}`;
      confirmBtn.disabled = painted.size === 0;
    };
    refresh();

    const done = (value) => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      overlay.remove();
      resolve(value);
    };

    let mode = null; // 'add' | 'remove' while a drag is in progress
    const stop = () => { mode = null; };
    const paintAt = (x, y) => {
      const key = document.elementFromPoint(x, y)?.closest?.('[data-cell]')?.dataset.cell;
      if (!key || !cellEls.has(key)) return;
      if (mode === 'add' && limited) {
        const [col, row] = key.split(',').map(Number);
        const away = awayFt(col, row);
        if (away > reachFt) { countEl.textContent = `Too far -- that's ${away}ft away, it reaches ${reachFt}ft at most`; return; }
      }
      if (mode === 'add') manual.add(key); else { manual.delete(key); stamped.delete(key); }
      rebuild();
      refresh();
    };
    grid.addEventListener('pointerdown', (e) => {
      const key = e.target.closest('[data-cell]')?.dataset.cell;
      if (!key) return;
      e.preventDefault();
      if (stamp) {
        const [col, row] = key.split(',').map(Number);
        // "50ft., 10ft. radius": the centre must be within the move's range of the caster.
        const away = maxCenterFt != null ? cellDistanceFt(board, caster, col, row) : null;
        if (away != null && away > maxCenterFt) {
          countEl.textContent = `Too far -- that's ${away}ft away, the centre must be within ${maxCenterFt}ft`;
          return;
        }
        if (impactKeys.has(key)) { countEl.textContent = 'An impact point is already there -- pick another square'; return; }
        stamped = squareCells(board, col, row, 1, radiusFt / 5); // replaces the previous stamp
        stampCenter = { col, row };
        rebuild();
        refresh();
        return;
      }
      mode = painted.has(key) ? 'remove' : 'add';
      paintAt(e.clientX, e.clientY);
    });
    grid.addEventListener('pointermove', (e) => { if (mode) paintAt(e.clientX, e.clientY); });
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);

    overlay.addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (!act) return;
      if (act === 'stamp') { stamp = !stamp; e.target.closest('button').classList.toggle('on', stamp); }
      else if (act === 'circle') { stamped = aroundCaster(); stampCenter = null; rebuild(); refresh(); }
      else if (act === 'clear') { stamped = new Set(); stampCenter = null; manual.clear(); rebuild(); refresh(); }
      else if (act === 'all') done({ all: true });
      else if (act === 'cancel') done(null);
      else if (act === 'confirm' && painted.size) done({ cells: [...painted], center: stamped.size ? stampCenter : null });
    });
  });
}
