// Checkbox target-selection popup for multi_hit_aoe moves (see combat-wip.js's
// _handleMultiHitAoe) -- "who's actually in the blast radius" isn't
// something this app tracks automatically (no precise range/positioning
// checks exist yet, see battle-map-popup.js's own deferred range/distance
// note), so a human picks who was caught in it, same "app shows the
// structure, a human supplies the table-specific answer" pattern as
// everything else in this flow. Resolving each selected target's actual
// hit (save or attack roll, damage or not) happens elsewhere -- this popup
// only returns WHO, not what happens to them.
import { CombatAPI } from '../api.js';
import { spriteMediaHtml } from './sprite-media.js';
import { visibleToViewer } from './combat-visibility.js';
import { filterTargetable, markOutOfRange } from './targetability.js';
import { pickTerrainArea } from './terrain-area-picker.js';
import { pickLineArea, pickConeArea } from './line-area-picker.js';
import { footprintCells, footprintForSize } from './battle-map-grid.js';
import { coverBetween, coverFromCell, coverText } from './cover.js';
import { pickTargetOnMap, canPickOnMap, mapPickOptions } from './map-target-picker.js';

function _injectStyles() {
  if (document.getElementById('multi-target-picker-styles')) return;
  const style = document.createElement('style');
  style.id = 'multi-target-picker-styles';
  style.textContent = `
    .combat-popup-overlay { position: fixed; top:0; left:0; width:100%; height:100%; background: rgba(0,0,0,0.75); z-index: 1000; justify-content: center; align-items: center; backdrop-filter: blur(3px); }
    .combat-popup-content { background: #1e1e34; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; max-width: 480px; width: 92%; max-height: 85vh; overflow-y: auto; position: relative; box-shadow: 0 10px 40px rgba(0,0,0,0.6); color: #e0e0e0; }
    .combat-move-popup-header { padding: 1.1rem 1.2rem; border-radius: 16px 16px 0 0; border-bottom: 2px solid rgba(0,0,0,0.3); display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; position: relative; background: rgba(255,255,255,0.05); }
    .combat-move-popup-header h2 { margin: 0; font-size: 1.4rem; font-weight: 900; text-transform: uppercase; }
    .combat-popup-close { position: absolute; top: 0.8rem; right: 0.8rem; background: rgba(0,0,0,0.3); border: none; border-radius: 50%; width: 32px; height: 32px; font-size: 1.2rem; font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; color: inherit; }
    .combat-move-popup-body { padding: 1rem 1.2rem; }
    .combat-use-move-btn { width: 100%; padding: 0.75rem; background: linear-gradient(135deg, #4CAF50, #45A049); color: #fff; border: none; border-radius: 8px; font-size: 1rem; font-weight: 700; cursor: pointer; }
    .combat-use-move-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .mtp-hint { font-size: 0.8rem; color: #a0a0c0; margin-bottom: 0.7rem; }
    .mtp-map-btn { width: 100%; margin-bottom: 0.7rem; padding: 0.55rem; border: 1px solid rgba(140,170,255,0.45); border-radius: 8px; background: rgba(140,170,255,0.12); color: #cfd8ff; font-weight: 700; font-size: 0.9rem; cursor: pointer; }
    .mtp-map-btn:hover { background: rgba(140,170,255,0.25); }
    .mtp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 0.6rem; margin-bottom: 1rem; }
    .mtp-card {
      background: rgba(255,255,255,0.06); border: 2px solid transparent; border-radius: 10px;
      padding: 0.6rem; text-align: center; cursor: pointer; color: inherit; font: inherit; position: relative;
    }
    .mtp-card.selected { border-color: #FFD700; background: rgba(255,215,0,0.12); }
    .mtp-portrait { width: 52px; height: 52px; margin: 0 auto 0.3rem; }
    .mtp-portrait img, .mtp-portrait video { width: 100%; height: 100%; object-fit: contain; }
    .mtp-name { font-size: 0.8rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mtp-check { position: absolute; top: 4px; right: 4px; width: 18px; height: 18px; border-radius: 4px; border: 2px solid rgba(255,255,255,0.4); background: rgba(0,0,0,0.3); display: flex; align-items: center; justify-content: center; font-size: 0.75rem; }
    .mtp-card.selected .mtp-check { background: #FFD700; border-color: #FFD700; color: #1e1e34; }
    .mtp-edge-tag { position: absolute; top: 4px; left: 4px; padding: 0 0.3rem; border-radius: 4px; border: 1px dashed #ffd36e; background: rgba(255,211,110,0.15); color: #ffd36e; font-size: 0.65rem; font-weight: 700; }
  `;
  document.head.appendChild(style);
}

let _overlay = null;
let _resolve = null;
let _selected = new Set();
let _edge = new Set(); // a line's or cone's targets only on the edge of it (line-area.js): they save for nothing / half on a fail
let _coverEdge = new Map(); // the edge targets that are there because of partial cover: id -> "Partial cover (Rock)"
let _wall = null; // a wall of smoke (Smokescreen -- a line from the caster): {cells, angle} -- it goes on the map as a zone
let _center = null; // where a blast was dropped on the map ({col, row}; null: around the caster or painted by hand)

function _ensureDom() {
  if (_overlay) return;
  _injectStyles();
  _overlay = document.createElement('div');
  _overlay.className = 'combat-popup-overlay';
  _overlay.id = 'multiTargetPickerPopup';
  _overlay.style.display = 'none';
  _overlay.innerHTML = `
    <div class="combat-popup-content">
      <div class="combat-move-popup-header">
        <button id="mtpClose" class="combat-popup-close">×</button>
        <h2 id="mtpTitle">Who's Caught In It?</h2>
      </div>
      <div class="combat-move-popup-body">
        <div class="mtp-hint" id="mtpHint">Tap everyone this move actually hit, or mark the blast on the map and adjust from there.</div>
        <button type="button" class="mtp-map-btn" id="mtpMapBtn" hidden>🗺️ Select from the map</button>
        <div class="mtp-grid" id="mtpGrid"></div>
        <button class="combat-use-move-btn" id="mtpConfirm" disabled>Confirm Targets</button>
      </div>
    </div>
  `;
  document.body.appendChild(_overlay);
  document.getElementById('mtpClose').addEventListener('click', () => _close(null));
  _overlay.addEventListener('click', (e) => { if (e.target === _overlay) _close(null); });
  // A plain array of ids, carrying `edgeIds` (the ticked ones on a line's edge) for the caller.
  document.getElementById('mtpConfirm').addEventListener('click', () => {
    const ids = [..._selected];
    _close(Object.assign(ids, { edgeIds: ids.filter(id => _edge.has(id)), wall: _wall, center: _center,
      coverEdge: Object.fromEntries(ids.filter(id => _edge.has(id) && _coverEdge.has(id)).map(id => [id, _coverEdge.get(id)])) }));
  });
}

function _close(result) {
  if (_overlay) _overlay.style.display = 'none';
  if (_resolve) { _resolve(result); _resolve = null; }
}

/** The "Edge" tag on a card (a line's target only on the edge of it). */
function _markEdge(card, on) {
  card.querySelector('.mtp-edge-tag')?.remove();
  if (on) card.insertAdjacentHTML('afterbegin', '<div class="mtp-edge-tag" title="On the edge of the area: a save for no damage, half on a fail">Edge</div>');
}

function _cardHtml(p) {
  const name = visibleToViewer(p, 'name') ? p.name : '???';
  // (the name goes in with textContent afterwards -- _fillNames)
  return `
    <button type="button" class="mtp-card" data-target-id="${p.id}">
      <div class="mtp-check">✓</div>
      <div class="mtp-portrait">${spriteMediaHtml(p.image, name, '', '', { small: true })}</div>
      <div class="mtp-name"></div>
    </button>`;
}

function _fillNames(grid, participants) {
  for (const p of participants) {
    const el = grid.querySelector(`[data-target-id="${p.id}"] .mtp-name`);
    if (el) el.textContent = visibleToViewer(p, 'name') ? p.name : '???';
  }
}

/**
 * Shows the checkbox target grid, resolves to an array of selected
 * participant ids (empty array if confirmed with none checked), or null if
 * closed without confirming.
 *
 * `area` ({ radiusFt, heightFt, centeredOnCaster }, from the move's own range/description) adds a "Select from the map"
 * button: the caster marks the blast on the battle map and everyone whose token overlaps it -- and, for a cylinder with a
 * height, is at or below that altitude -- is ticked for them, to adjust by hand before confirming.
 * A line move's area is { lineFt } instead: the caster aims a 5ft-wide line on the map (line-area-picker.js); a cone
 * move's { coneFt }, a cone the same way. The ones only on the edge of either come back tagged, as the result's `edgeIds`.
 */
export async function pickMultipleTargets(casterId, { moveName = '', area = null, partialCoverAs = 'edge', alliesOnly = false, enemiesOnly = false, single = false, tickOnly = null } = {}) {
  const result = await CombatAPI.getState();
  const session = result.status === 'success' ? result.data : null;
  if (!session || !session.active) return null;

  // Only who's in the fight -- not a Pokemon switched out, nor a hidden DM creature (both 'spectating')
  const participants = filterTargetable(Object.values(session.participants).filter(p => p.id !== casterId && p.status === 'participating'), moveName, session, casterId);
  if (!participants.length) return null;

  _ensureDom();
  _selected = new Set();
  _edge = new Set();
  _coverEdge = new Map();
  _wall = null;
  _center = null;
  const grid = document.getElementById('mtpGrid');
  grid.innerHTML = participants.map(p => _cardHtml(p)).join('');
  _fillNames(grid, participants);
  // A move for ONE creature with no area (Heal Pulse, Soft-Boiled, Maintenance's "touch one target", Yawn...): one pick --
  // a second tap moves it. It used to let every creature be ticked (a 3v3 simulation, 2026-12-16).
  document.getElementById('mtpTitle').textContent = single ? 'Choose a Target' : "Who's Caught In It?";
  document.getElementById('mtpHint').textContent = single
    ? 'Tap the creature this move is used on.'
    : 'Tap everyone this move actually hit, or mark the blast on the map and adjust from there.';
  markOutOfRange(grid, participants); // beyond the move's reach or behind full cover: greyed out, not pickable
  const confirmBtn = document.getElementById('mtpConfirm');
  confirmBtn.disabled = true;
  // A move for allies (Heal Bell, Aromatherapy, Tailwind...): an area only ticks the caster's own side -- an enemy
  // standing in it can still be ticked by hand (the user's call, 2026-12-01).
  const caster = session.participants[casterId];
  const hostile = (p) => !!caster && (p.side !== caster.side || (session.battleType === 'pvp' && (p.owner || '') !== (caster.owner || '')));
  // And the other way round for a move on enemies only (Follow Me, Hyper Voice, Boomburst: "all enemies within"): the
  // caster's own side isn't ticked -- it used to make Follow Me's user taunt its own allies (a 3v3 simulation, 2026-12-15).
  const areaTick = (card, on) => {
    const p = session.participants[card.dataset.targetId] || {};
    toggle(card, on && !(alliesOnly && hostile(p)) && !(enemiesOnly && !hostile(p)) && !(tickOnly && !tickOnly(p)));
  };
  const toggle = (card, on) => {
    if (on && card.disabled) return; // out of range
    const id = card.dataset.targetId;
    if (on && single) grid.querySelectorAll('.mtp-card.selected').forEach(c => { _selected.delete(c.dataset.targetId); c.classList.remove('selected'); });
    if (on) { _selected.add(id); card.classList.add('selected'); } else { _selected.delete(id); card.classList.remove('selected'); }
    confirmBtn.disabled = _selected.size === 0;
  };
  grid.querySelectorAll('[data-target-id]').forEach(card => {
    card.addEventListener('click', () => toggle(card, !_selected.has(card.dataset.targetId)));
  });
  // A move for only some creatures (`areaFilter`: Gear Up and Magnetic Flux's Plus / Minus holders) with no area to place:
  // the ones in reach that it's for start ticked -- the rest can still be ticked by hand.
  if (tickOnly && !area && !single) grid.querySelectorAll('[data-target-id]').forEach(card => areaTick(card, true));

  const mapBtn = document.getElementById('mtpMapBtn');
  const hasBoard = !!session.board?.tokens?.[casterId] || Object.keys(session.board?.tokens || {}).length > 0;
  // No area to place (an ally pick, a move that hits whoever it names): the creatures tapped on the map instead (the
  // user's call, 2026-11-12, map-target-picker.js) -- ticked here, still adjustable.
  const tapOnMap = !area && canPickOnMap(session, participants.map(p => p.id));
  mapBtn.hidden = !((area && hasBoard) || tapOnMap);
  mapBtn.textContent = area ? '🗺️ Select from the map' : '🗺️ Pick on the map';
  // Lines and cones start at the caster: whoever is behind full cover from there isn't caught (targetability.js).
  const aimableIds = participants.filter(p => !participants.noSight?.has(p.id)).map(p => p.id);
  const blockedNotes = participants.noSight || null;
  // Partial cover (the user's rule, 2026-10-15): for a save or a sure hit, one step down -- a hit becomes the edge, the
  // edge a miss; a move that rolls to hit ('disadvantage') keeps its hits -- the attack roll gets disadvantage instead.
  const partialCover = participants.partialCover || null;
  mapBtn.onclick = async () => {
    if (!area) {
      const picked = await pickTargetOnMap({ session, casterId, title: moveName || "Who's caught in it?", multiple: !single, selected: [..._selected], ...mapPickOptions(participants) });
      if (!picked) return;
      const ids = single ? [picked] : picked;
      grid.querySelectorAll('[data-target-id]').forEach(card => toggle(card, ids.includes(card.dataset.targetId)));
      return;
    }
    if (area.coneFt) {
      const cone = await pickConeArea({ session, casterId, title: moveName || 'Cone', lengthFt: area.coneFt, targetableIds: aimableIds, blockedNotes, partialCover, partialAs: partialCoverAs });
      if (!cone) return;
      _edge = new Set(cone.edgeIds || []);
      _coverEdge = new Map([..._edge].filter(id => partialCover?.has(id)).map(id => [id, partialCover.get(id)]));
      participants.forEach(p => {
        const card = grid.querySelector(`[data-target-id="${p.id}"]`);
        if (!card) return;
        areaTick(card, cone.ids.includes(p.id));
        _markEdge(card, _edge.has(p.id));
      });
      return;
    }
    if (area.lineFt) {
      const line = await pickLineArea({ session, casterId, title: moveName || 'Line', lengthFt: area.lineFt, targetableIds: aimableIds, blockedNotes, partialCover, partialAs: partialCoverAs,
        ...(area.wall ? { confirmLabel: 'Place it' } : {}) });
      if (!line) return;
      // A wall of smoke (Smokescreen): aimed from the caster like any line (the user's rule, 2026-12-03), and its squares
      // stay on the map as a zone. Nobody in it -- it still goes on the map, so the move is done right away.
      if (area.wall) {
        _wall = { cells: line.cells || [], angle: line.angle };
        if (!line.ids.length) { _close(Object.assign([], { edgeIds: [], coverEdge: {}, wall: _wall })); return; }
      }
      _edge = new Set(line.edgeIds || []);
      _coverEdge = new Map([..._edge].filter(id => partialCover?.has(id)).map(id => [id, partialCover.get(id)]));
      participants.forEach(p => {
        const card = grid.querySelector(`[data-target-id="${p.id}"]`);
        if (!card) return;
        areaTick(card, line.ids.includes(p.id));
        _markEdge(card, _edge.has(p.id));
      });
      return;
    }
    const res = await pickTerrainArea({
      session, casterId, title: area.title || moveName || 'Blast area', kind: 'other', radiusFt: area.radiusFt,
      centeredOnCaster: area.centeredOnCaster, heightFt: area.heightFt, allowCancel: true, confirmLabel: 'Select targets inside',
      maxCenterFt: area.maxCenterFt ?? null,
      // "all creatures within 20 feet of you": it stays around the caster (the user's report, 2026-12-03)
      fixedAroundCaster: !!area.centeredOnCaster, otherCenters: area.otherCenters || [],
    });
    if (!res) return;
    _center = res.center || null;
    const inArea = new Set(res.cells || []);
    // How high it reaches: a cylinder's own height ("40ft high"), otherwise its radius up and down from where it sits --
    // the caster's height for one around them, the ground for one placed at a point (a flyer far above a blast isn't in it).
    const centerZ = area.centeredOnCaster ? (session.board.tokens[casterId]?.z || 0) : 0;
    // Cover from where the blast is (the user's rule, 2026-10-15): around the caster, from the caster; dropped on a
    // square, from that square. Full cover: not caught. Partial cover: one step down -- the edge (a move that rolls to
    // hit gets disadvantage on that creature's roll instead). A hand-painted area has no centre to measure from.
    const coverOf = (id) => (res.all ? null : area.centeredOnCaster ? coverBetween(session, casterId, id)
      : res.center ? coverFromCell(session, res.center.col, res.center.row, 0, id) : null);
    _edge = new Set();
    _coverEdge = new Map();
    participants.forEach(p => {
      const token = session.board.tokens[p.id];
      if (!token) return;
      const inside = res.all || footprintCells(token.col, token.row, footprintForSize(p.size)).some(c => inArea.has(`${c.col},${c.row}`));
      const reachesHeight = area.heightFt != null ? (token.z || 0) <= area.heightFt
        : !area.radiusFt || res.all || Math.abs((token.z || 0) - centerZ) <= area.radiusFt;
      const card = grid.querySelector(`[data-target-id="${p.id}"]`);
      if (!card) return;
      const cover = inside && reachesHeight ? coverOf(p.id) : null;
      const caught = inside && reachesHeight && cover?.level !== 'full';
      if (cover?.level === 'partial' && caught && partialCoverAs !== 'disadvantage') { _edge.add(p.id); _coverEdge.set(p.id, coverText(cover)); }
      areaTick(card, caught);
      _markEdge(card, _edge.has(p.id));
      card.querySelector('.mtp-cover-note')?.remove();
      if (cover && cover.level !== 'none') card.insertAdjacentHTML('beforeend', `<div class="mtp-cover-note" style="font-size:0.7rem;font-weight:700;color:${cover.level === 'full' ? '#e74c3c' : '#f0b232'};">${coverText(cover)}</div>`);
    });
  };

  _overlay.style.display = 'flex';
  const promise = new Promise((resolve) => { _resolve = resolve; });
  // An area move is placed on the map, not picked (the user's call, 2026-10-15): open the map straight away -- its hits
  // come back ticked here, still adjustable, and closing the map leaves the list to pick from by hand.
  if (area && !mapBtn.hidden) mapBtn.onclick();
  return promise;
}
