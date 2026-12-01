// DM console -- the Admin module's 🏰 Dungeons tab (the user's call, 2026-11-27): the DM maps a dungeon -- rooms on a
// grid, the paths between them (open, door, locked, secret, one-way, blocked), floors joined by stairs -- and adds
// triggers to the rooms (the first time they come in, every time, when they search, when the DM says), which may hang
// on a switch ("Lever pulled") and flip one. Two modes: ✏️ Build (draw it) and 🎲 Play (run it: where the party is,
// where they can go from there, what has been explored, the triggers popping up as they come in).
// Kept on the Pi in dm_state 'dungeons' (pi-server/app/routes_dm.py), saved as it changes -- DM-only, no screen shows it.
//
// A dungeon: { id, name, locationId, notes, floors: [{id, name}], rooms: [...], links: [...], switches: [{id, name, on}],
//   party: roomId|'', explored: [roomId], createdAt }
// A room:   { id, floor, x, y, w, h (in grid squares), name, kind (ROOM_KINDS), color ('' = the kind's), shape (SHAPES),
//   turn (a triangle's: 0 up, 1 right, 2 down, 3 left), image (a URL, '' = none), description, notes,
//   triggers: [{ id, when (WHEN), text, needs: switchId|'', needsOn, cond (the DM's own words), sets: switchId|'', setsTo, done }] }
//   or a path's loose end (the user's call, 2026-11-28: a path dragged to nothing ends there -- a corridor going on, or
//   up / down a floor): { id, floor, x, y (a square's middle), w: 0, h: 0, node: true } -- joined like a room, never a
//   place the party stands in (Play follows the paths through it to the rooms beyond).
// A link:   { id, a, b (room / path-end ids; one-way goes a -> b), kind (LINK_KINDS), label, needs: switchId|'' (opens it) }
import { DmAPI } from '../api.js';
import { showCombatConfirm } from '../utils/combat-alert.js';
import { escapeHtml, newId, toast, openDmModal } from './dm-common.js';
import { loadLocations, uploadPicture, pickBackground } from './admin-world.js';

const KEY = 'dungeons';
const CELL = 28;               // one grid square, in the map's own units
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3;

// (the user's call, 2026-11-28: the rest went -- the colour is the DM's own pick)
export const ROOM_KINDS = {
  room: { label: 'Room', icon: '', fill: '#343a66' },
  entrance: { label: 'Entrance', icon: '🚪', fill: '#2c6b40' },
  boss: { label: 'Boss', icon: '💀', fill: '#741f33' },
};
// the kinds there were before, as their colour (a room of one keeps its look)
const OLD_KIND_FILLS = { corridor: '#2a2e4a', cave: '#5a4630', water: '#1f5a80', safe: '#2a6b66', puzzle: '#523478', treasure: '#7d6420', danger: '#83401f' };
const COLOURS = ['#343a66', '#4a4f5c', '#2a2e4a', '#2c6b40', '#2a6b66', '#1f5a80', '#523478', '#5a4630', '#7d6420', '#83401f', '#741f33', '#8a8fa8'];
const SHAPES = { rect: '▭ Square', round: '◯ Round', tri: '△ Triangle' };

export const LINK_KINDS = {
  open: { label: 'Open', icon: '', hint: 'A plain way through' },
  door: { label: 'Door', icon: '🚪', hint: 'A door they can open' },
  locked: { label: 'Locked', icon: '🔒', hint: "Shut until a switch opens it (a key, a lever) -- or until you say so" },
  secret: { label: 'Secret', icon: '👁️', hint: 'Hidden -- they have to find it' },
  oneway: { label: 'One-way', icon: '➡️', hint: "Only one way (a drop, a slide) -- ⇄ turns it around" },
  blocked: { label: 'Blocked', icon: '🧱', hint: "Rubble, a boulder... -- a switch can clear it" },
  stairs: { label: 'Stairs', icon: '🪜', hint: 'Up or down to another floor' },
};

const WHEN = {
  first: 'The first time they come in',
  enter: 'Every time they come in',
  search: 'When they search / look around',
  manual: 'When you decide',
};

const TOOL_HINTS = {
  select: 'Click a room to edit it · drag to move it · drag its 🔗 dot to a room, or anywhere for a path that ends there · 🪜 adds stairs',
  room: 'Drag on the grid to draw a room',
  play: 'Click a room to look at it · double-click it (or 🚶 on the right) to move the party there',
  layers: 'Drag to move it · right-click and hold (or Shift-drag) to turn it · scroll to zoom · double-click a room to open its floor',
  layersPlay: 'Drag to move it · right-click and hold (or Shift-drag) to turn it · scroll to zoom · double-click a room to move the party there',
};

// ---------------------------------------------------------------------------
// The records, kept on the Pi
// ---------------------------------------------------------------------------

let _list = null;
let _timer = null;
let _sending = false;

async function loadDungeons() {
  // fetched again each time the tab is opened (another device may have changed it), unless a change here waits to go
  if (_list && (_timer || _sending)) return _list;
  const saved = await DmAPI.getState(KEY);
  const fresh = Array.isArray(saved) ? saved.filter(d => d && d.id).map(tidy) : [];
  if (_list) _list.splice(0, _list.length, ...fresh); else _list = fresh;
  return _list;
}

/** Every field there, whatever an older save lacked. */
function tidy(d) {
  d.floors = Array.isArray(d.floors) && d.floors.length ? d.floors : [{ id: newId('fl'), name: 'Floor 1' }];
  d.rooms = Array.isArray(d.rooms) ? d.rooms : [];
  d.links = Array.isArray(d.links) ? d.links : [];
  d.switches = Array.isArray(d.switches) ? d.switches : [];
  d.explored = Array.isArray(d.explored) ? d.explored : [];
  d.rooms.forEach((r) => {
    r.triggers = Array.isArray(r.triggers) ? r.triggers : [];
    if (r.node) return;
    if (!r.shape) r.shape = r.round ? 'round' : 'rect';
    delete r.round;
    if (!ROOM_KINDS[r.kind]) { r.color = r.color || OLD_KIND_FILLS[r.kind] || ''; r.kind = 'room'; }
  });
  return d;
}

function saveSoon() {
  setSaving(true);
  clearTimeout(_timer);
  _timer = setTimeout(async () => {
    _timer = null;
    _sending = true;
    try {
      await DmAPI.saveState(KEY, _list);
      setSaving(false);
    } catch (err) {
      setSaving(null);
      toast(`Couldn't save: ${err.message}`);
    } finally {
      _sending = false;
    }
  }, 500);
}

if (typeof window !== 'undefined') {
  const flush = () => {
    if (!_timer) return;
    clearTimeout(_timer);
    _timer = null;
    DmAPI.saveState(KEY, _list).catch(() => {});
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

function setSaving(on) {
  const pill = document.getElementById('dgSave');
  if (!pill) return;
  pill.className = `dm-pill ${on === null ? 'todo' : on ? 'warn' : 'ok'}`;
  pill.textContent = on === null ? 'Not saved' : on ? 'Saving…' : 'All saved';
}

// ---------------------------------------------------------------------------
// What's on the screen
// ---------------------------------------------------------------------------

let _body = null;
let _locations = [];
const S = {
  id: null,            // the dungeon open
  floor: null,         // its floor shown
  mode: 'build',       // 'build' | 'play'
  tool: 'select',      // 'select' | 'room'
  sel: null,           // { type: 'room' | 'link', id } | null
  views: {},           // floor id -> { x, y, zoom } (the map's corner on screen and its zoom)
  drag: null,
  lastClick: { id: null, at: 0 },
  undo: [],            // the open dungeon as it was before each change (JSON)
  layers: false,       // the 3D view of every floor at once
  v3: { yaw: -0.6, pitch: 0.95, zoom: 1, px: 0, py: 0, fitted: false },
};

const cur = () => _list?.find(d => d.id === S.id) || null;
const roomOf = (d, id) => d.rooms.find(r => r.id === id) || null;
const switchName = (d, id) => d.switches.find(s => s.id === id)?.name || '(a deleted switch)';
const switchOn = (d, id) => !!d.switches.find(s => s.id === id)?.on;
const floorName = (d, id) => d.floors.find(f => f.id === id)?.name || '?';
const realRooms = (d, floor = null) => d.rooms.filter(r => !r.node && (!floor || r.floor === floor));
const roomFill = r => r.color || (ROOM_KINDS[r.kind] || ROOM_KINDS.room).fill;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Can the party go through `l` from room `fromId`? -> { ok, why } */
function passable(d, l, fromId) {
  const opened = l.needs && switchOn(d, l.needs);
  if (l.kind === 'oneway' && l.a !== fromId) return { ok: false, why: 'one-way, the other way' };
  if (l.kind === 'locked' && !opened) return { ok: false, why: l.needs ? `locked until ${switchName(d, l.needs)}` : 'locked' };
  if (l.kind === 'blocked' && !opened) return { ok: false, why: l.needs ? `blocked until ${switchName(d, l.needs)}` : 'blocked' };
  if (l.kind === 'secret') return { ok: true, why: 'secret -- if they find it' };
  return { ok: true, why: '' };
}

const linksOf = (d, roomId) => d.links.filter(l => l.a === roomId || l.b === roomId);
const otherEnd = (l, roomId) => (l.a === roomId ? l.b : l.a);

/** Where the paths out of room `fromId` lead, followed through the paths' loose ends to the rooms beyond: [{ to (a room,
 * null: a dead end), end (the last path end, for a dead end), chain: [{ l, from }], first (the first path), ok, why }]. */
function routesFrom(d, fromId) {
  const out = [];
  const walk = (at, chain, seen) => {
    linksOf(d, at).forEach((l) => {
      const o = roomOf(d, otherEnd(l, at));
      if (!o || seen.has(o.id)) return;
      const next = [...chain, { l, from: at }];
      if (!o.node) { out.push({ to: o, chain: next }); return; }
      const before = out.length;
      walk(o.id, next, new Set([...seen, o.id]));
      if (out.length === before) out.push({ to: null, end: o, chain: next });
    });
  };
  walk(fromId, [], new Set([fromId]));
  return out.map((w) => {
    let ok = true;
    let why = '';
    for (const { l, from } of w.chain) {
      const p = passable(d, l, from);
      if (!p.ok) { ok = false; why = p.why; break; }
      if (p.why && !why) why = p.why;
    }
    return { ...w, ok, why, first: w.chain[0].l };
  });
}

/** The path that tells what a route is like: the first that isn't a plain open way. */
const routeLink = w => (w.chain.find(c => c.l.kind !== 'open') || w.chain[0]).l;

/** Path ends nothing joins any more, gone. */
function pruneNodes(d) {
  for (;;) {
    const gone = new Set(d.rooms.filter(r => r.node && !d.links.some(l => l.a === r.id || l.b === r.id)).map(r => r.id));
    if (!gone.size) return;
    d.rooms = d.rooms.filter(r => !gone.has(r.id));
  }
}

function remember() {
  const d = cur();
  if (!d) return;
  S.undo.push(JSON.stringify(d));
  if (S.undo.length > 60) S.undo.shift();
  const b = document.getElementById('dgUndo');
  if (b) b.disabled = false;
}

function undo() {
  const d = cur();
  const was = S.undo.pop();
  if (!d || !was) return;
  const back = tidy(JSON.parse(was));
  _list.splice(_list.indexOf(d), 1, back);
  if (!back.floors.some(f => f.id === S.floor)) S.floor = back.floors[0].id;
  if (S.sel && !(S.sel.type === 'room' ? back.rooms : back.links).some(x => x.id === S.sel.id)) S.sel = null;
  saveSoon();
  drawAll();
}

function changed({ list = false, insp = false } = {}) {
  saveSoon();
  renderMap();
  if (list) renderList();
  if (insp) renderInspector();
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

export async function drawDungeons(body) {
  _body = body;
  try {
    [_list, _locations] = await Promise.all([loadDungeons(), loadLocations().catch(() => [])]);
  } catch (err) {
    body.innerHTML = `<div class="dm-cs-empty">Couldn't load the dungeons from the Pi: ${escapeHtml(err.message)}<br><button class="dm-btn" id="dgRetry">Try again</button></div>`;
    document.getElementById('dgRetry').addEventListener('click', () => drawDungeons(body));
    return;
  }
  if (!cur()) { S.id = _list[0]?.id || null; S.sel = null; S.undo = []; }
  body.innerHTML = `
    <div class="dm-dg">
      <aside class="dm-dg-side">
        <div class="dm-editor-head"><h2>🏰 Dungeons</h2><span class="dm-pill ok" id="dgSave">All saved</span></div>
        <button class="dm-btn primary" id="dgNew">＋ New dungeon</button>
        <div class="dm-pdx-list" id="dgList"></div>
      </aside>
      <section class="dm-dg-main" id="dgMain"></section>
      <aside class="dm-dg-insp" id="dgInsp"></aside>
    </div>`;
  body.querySelector('#dgNew').addEventListener('click', newDungeon);
  body.querySelector('#dgList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-id]');
    if (!row || row.dataset.id === S.id) return;
    openDungeon(row.dataset.id);
  });
  drawAll();
}

function newRoomRecord(floor, box, name, kind = 'room') {
  return { id: newId('rm'), floor, ...box, name, kind, color: '', shape: 'rect', turn: 0, image: '', description: '', notes: '', triggers: [] };
}

function newNode(floor, wx, wy) {
  return { id: newId('pe'), floor, x: cellOf(wx) + 0.5, y: cellOf(wy) + 0.5, w: 0, h: 0, node: true, triggers: [] };
}

function newDungeon() {
  const floor = { id: newId('fl'), name: 'Floor 1' };
  const d = tidy({
    id: newId('dg'), name: 'New dungeon', locationId: '', notes: '', floors: [floor],
    rooms: [newRoomRecord(floor.id, { x: -2, y: -1, w: 4, h: 3 }, 'Entrance', 'entrance')],
    links: [], switches: [], party: '', explored: [], createdAt: new Date().toISOString(),
  });
  _list.unshift(d);
  saveSoon();
  openDungeon(d.id);
  const name = document.querySelector('#dgInsp [data-f="name"]');
  name?.focus();
  name?.select();
}

function openDungeon(id) {
  S.id = id;
  S.sel = null;
  S.undo = [];
  S.floor = null;
  S.v3.fitted = false;
  drawAll();
}

function drawAll() {
  renderList();
  renderMain();
  renderInspector();
}

function renderList() {
  const box = document.getElementById('dgList');
  if (!box) return;
  box.innerHTML = _list.map((d) => {
    const loc = _locations.find(l => l.id === d.locationId)?.name;
    const sub = [loc, plural(d.floors.length, 'floor'), plural(realRooms(d).length, 'room')].filter(Boolean).join(' · ');
    return `<button class="dm-pdx-row${d.id === S.id ? ' selected' : ''}" data-id="${escapeHtml(d.id)}">
      <span class="dm-pdx-thumb">🏰</span>
      <span class="dm-pdx-main"><strong>${escapeHtml(d.name || 'Unnamed dungeon')}</strong><small>${escapeHtml(sub)}</small></span><span></span>
    </button>`;
  }).join('') || '<div class="dm-hint">No dungeons yet.</div>';
}

// ---------------------------------------------------------------------------
// The map: toolbar, floors, the grid
// ---------------------------------------------------------------------------

function renderMain() {
  const main = document.getElementById('dgMain');
  const d = cur();
  if (!d) {
    main.innerHTML = `<div class="dm-cs-empty dm-dg-empty"><div class="dm-dg-empty-icon">🏰</div>Map a dungeon: draw its rooms, join them up, add floors and triggers -- then run it in 🎲 Play.<br><button class="dm-btn primary" id="dgFirst">＋ New dungeon</button></div>`;
    main.querySelector('#dgFirst').addEventListener('click', newDungeon);
    return;
  }
  if (!d.floors.some(f => f.id === S.floor)) S.floor = roomOf(d, d.party)?.floor || d.floors[0].id;
  const build = S.mode === 'build';
  main.innerHTML = `
    <div class="dm-dg-bar">
      <div class="dm-dg-seg" id="dgMode">
        <button data-mode="build" class="${build ? 'on' : ''}">✏️ Build</button>
        <button data-mode="play" class="${build ? '' : 'on'}">🎲 Play</button>
      </div>
      <div class="dm-dg-seg" id="dgTools" ${build && !S.layers ? '' : 'hidden'}>
        <button data-tool="select" title="Select and move (V)">👆 Select</button>
        <button data-tool="room" title="Draw a room (R)">⬜ Room</button>
      </div>
      <span class="dm-dg-spacer"></span>
      <div class="dm-dg-seg" id="dgView">
        <button data-view="flat" class="${S.layers ? '' : 'on'}" title="One floor at a time, from above">▦ Floor</button>
        <button data-view="layers" class="${S.layers ? 'on' : ''}" title="Every floor at once, stacked in 3D (L)">🧊 3D layers</button>
      </div>
      <button class="dm-btn small" id="dgUndo" title="Undo (Ctrl+Z)" ${S.undo.length ? '' : 'disabled'}>↶ Undo</button>
      <div class="dm-dg-zoom">
        <button class="dm-btn small" data-zoom="out" title="Zoom out">－</button>
        <button class="dm-btn small" data-zoom="fit" title="Show all of it">⤢ Fit</button>
        <button class="dm-btn small" data-zoom="in" title="Zoom in">＋</button>
      </div>
    </div>
    <div class="dm-dg-floors" id="dgFloors"></div>
    <div class="dm-dg-stage${build ? '' : ' play'}" id="dgStage">
      <svg class="dm-dg-svg" id="dgSvg" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="dgGrid" width="${CELL}" height="${CELL}" patternUnits="userSpaceOnUse">
            <path d="M ${CELL} 0 L 0 0 0 ${CELL}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
          </pattern>
          <pattern id="dgGrid5" width="${CELL * 5}" height="${CELL * 5}" patternUnits="userSpaceOnUse">
            <rect width="${CELL * 5}" height="${CELL * 5}" fill="url(#dgGrid)"/>
            <path d="M ${CELL * 5} 0 L 0 0 0 ${CELL * 5}" fill="none" stroke="rgba(255,255,255,0.13)" stroke-width="1"/>
          </pattern>
          <pattern id="dgFog" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill="rgba(10,11,23,0.55)"/><line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255,255,255,0.08)" stroke-width="3"/>
          </pattern>
          <marker id="dgArrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="#ffffff"/>
          </marker>
        </defs>
        <g id="dgWorld"></g>
      </svg>
      <div class="dm-dg-hint" id="dgHint"></div>
    </div>`;
  main.querySelector('#dgMode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.dataset.mode === S.mode) return;
    S.mode = b.dataset.mode;
    S.drag = null;
    if (S.mode === 'play') S.sel = d.party ? { type: 'room', id: d.party } : null;
    renderMain();
    renderInspector();
  });
  main.querySelector('#dgView').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) setLayers(b.dataset.view === 'layers');
  });
  main.querySelector('#dgTools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) setTool(b.dataset.tool);
  });
  main.querySelector('#dgUndo').addEventListener('click', undo);
  main.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.zoom === 'fit') fitView(); else zoomBy(b.dataset.zoom === 'in' ? 1.25 : 0.8);
  }));
  wireStage();
  renderFloors();
  setTool(S.tool);
  if (S.layers ? !S.v3.fitted : !S.views[S.floor]) fitView(); else renderMap();
}

function setLayers(on) {
  if (S.layers === on) return;
  S.layers = on;
  S.drag = null;
  renderMain();
}

function setTool(tool) {
  S.tool = TOOL_HINTS[tool] ? tool : 'select';
  tool = S.tool;
  document.querySelectorAll('#dgTools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
  const stage = document.getElementById('dgStage');
  const key = S.layers ? (S.mode === 'build' ? 'layers' : 'layersPlay') : S.mode === 'build' ? tool : 'play';
  if (stage) stage.dataset.tool = S.layers ? 'layers' : key;
  const hint = document.getElementById('dgHint');
  if (hint) hint.textContent = TOOL_HINTS[key];
  renderMap();
}

// The floors in the data go from the bottom one up (index 0 = the lowest); shown the top one first, like a building.
const floorIndex = (d, id) => d.floors.findIndex(f => f.id === id);
const topFirst = d => [...d.floors].reverse();

function renderFloors() {
  const d = cur();
  const box = document.getElementById('dgFloors');
  if (!d || !box) return;
  const partyFloor = roomOf(d, d.party)?.floor;
  box.innerHTML = topFirst(d).map(f => `<button data-floor="${escapeHtml(f.id)}" class="${f.id === S.floor ? 'on' : ''}">
      ${escapeHtml(f.name || 'Floor')}${f.id === partyFloor ? ' <span title="The party is here">🧑‍🤝‍🧑</span>' : ''}
      <small>${realRooms(d, f.id).length}</small></button>`).join('')
    + (S.mode === 'build' ? '<button data-floor="__new" class="add" title="Add a floor -- above, below or in between">＋ Floor</button>' : '');
  box.onclick = (e) => {
    const b = e.target.closest('[data-floor]');
    if (!b) return;
    if (b.dataset.floor === '__new') addFloorDialog(d);
    else showFloor(b.dataset.floor);
  };
  box.ondblclick = (e) => {
    const b = e.target.closest('[data-floor]');
    if (!b || b.dataset.floor === '__new' || S.mode !== 'build') return;
    S.sel = null;
    renderInspector();
    const input = document.querySelector(`#dgInsp [data-floorname="${CSS.escape(b.dataset.floor)}"]`);
    input?.focus();
    input?.select();
  };
}

function showFloor(id) {
  S.floor = id;
  if (S.sel?.type === 'room' && roomOf(cur(), S.sel.id)?.floor !== id && !S.layers) S.sel = null;
  if (S.sel?.type === 'link' && !S.layers) S.sel = null;
  renderFloors();
  if (!S.layers && !S.views[id]) fitView(); else renderMap();
  renderInspector();
}

// -- floors: the stack, a new one put in it ------------------------------------

/** One floor in the stack: its name, how many rooms, and which floors its stairs go to. */
function stackRowHtml(d, f, { mark = '', attrs = '', cls = '' } = {}) {
  const rooms = realRooms(d, f.id).length;
  const to = new Set();
  d.links.forEach((l) => {
    const a = roomOf(d, l.a);
    const b = roomOf(d, l.b);
    if (!a || !b || a.floor === b.floor) return;
    if (a.floor === f.id) to.add(b.floor);
    if (b.floor === f.id) to.add(a.floor);
  });
  return `<div class="dm-dg-stackfloor ${cls}" ${attrs}>
    <strong>${escapeHtml(f.name || 'Floor')}</strong>
    <small>${plural(rooms, 'room')}${to.size ? ` · 🪜 to ${[...to].map(id => escapeHtml(floorName(d, id))).join(', ')}` : ''}</small>
    ${mark ? `<em>${mark}</em>` : ''}</div>`;
}

/** ＋ Floor (the user's call, 2026-11-27): the floors as a stack, the top one first, with a "＋ put it here" above, below and
 * between each -- the new floor goes where it's clicked. Stairs join rooms, not floor numbers, so stairs between two
 * floors it's put between stay as they are (they just pass it by). -> the new floor's id (null: cancelled). */
async function addFloorDialog(d) {
  const n = d.floors.length;
  const list = topFirst(d);
  const slot = (j, label) => `<button type="button" class="dm-dg-slot" data-slot="${n - j}">＋ ${escapeHtml(label)}</button>`;
  const html = `<div class="dm-dg-addfloor">
    ${field('Name', `<input class="dm-input" id="dgNewFloorName" value="Floor ${n + 1}" maxlength="40">`)}
    <div class="dm-hint">Click where it goes. Stairs between the floors already there stay as they are.</div>
    <div class="dm-dg-stack">
      ${list.map((f, j) => slot(j, j === 0 ? 'On top' : `Between ${list[j - 1].name} and ${f.name}`)
        + stackRowHtml(d, f, { mark: f.id === S.floor ? 'shown now' : '' })).join('')}
      ${slot(n, 'At the bottom')}
    </div></div>`;
  let made = null;
  await openDmModal({
    title: '🏢 Add a floor',
    html,
    buttons: [{ label: 'Cancel', value: null }],
    onOpen: (body, close) => {
      const name = body.querySelector('#dgNewFloorName');
      name.focus();
      name.select();
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-slot]');
        if (!b) return;
        remember();
        const f = { id: newId('fl'), name: name.value.trim() || `Floor ${n + 1}` };
        d.floors.splice(Number(b.dataset.slot), 0, f);
        made = f.id;
        close(f.id);
      });
    },
  });
  if (!made) return null;
  saveSoon();
  // looked at from the same spot as the floor shown, so it lines up with it
  if (S.views[S.floor]) S.views[made] = { ...S.views[S.floor] };
  showFloor(made);
  return made;
}

// -- stairs: picked on the other floor's whole map ------------------------------

/** 🪜 Add stairs (the user's call, 2026-11-27): the floors as a stack on the left, the one picked drawn whole on the right
 * with the room's own spot marked on it (dashed) -- click the room the stairs come out in, or an empty spot for a new
 * room there. Stairs may skip floors (a secret shaft). */
async function openStairsPicker(d, room) {
  if (d.floors.length < 2) {
    if (!await showCombatConfirm('Stairs need another floor to go to. Add one now?', { title: '🪜 Stairs', yesLabel: 'Add a floor', noLabel: 'Cancel' })) return;
    const f = await addFloorDialog(d);
    if (!f) return;
    S.sel = { type: 'room', id: room.id };
    showFloor(room.floor);
  }
  const i = floorIndex(d, room.floor);
  let target = (d.floors[i + 1] || d.floors[i - 1]).id;
  const who = room.node ? 'the path' : room.name || 'this room';
  const html = `<div class="dm-dg-stairpick">
    <div class="dm-dg-stack" id="dgPickStack"></div>
    <div class="dm-dg-pickmap">
      <div class="dm-dg-pickhead" id="dgPickHead"></div>
      <svg class="dm-dg-picksvg" id="dgPickSvg" xmlns="http://www.w3.org/2000/svg"><g id="dgPickWorld"></g></svg>
    </div></div>`;
  await openDmModal({
    title: room.node ? '🪜 The path, up or down a floor' : `🪜 Stairs from ${room.name || 'this room'}`,
    html,
    wide: true,
    buttons: [{ label: 'Close', value: null }],
    onOpen: (body, close) => {
      const svg = body.querySelector('#dgPickSvg');
      const draw = () => {
        const linked = new Set(linksOf(d, room.id).map(l => otherEnd(l, room.id)));
        body.querySelector('#dgPickStack').innerHTML = topFirst(d).map(f => (f.id === room.floor
          ? stackRowHtml(d, f, { mark: `📍 ${escapeHtml(who.replace(/^./, c => c.toUpperCase()))} is here`, cls: 'here' })
          : stackRowHtml(d, f, { attrs: `data-pick-floor="${escapeHtml(f.id)}" role="button" tabindex="0"`, cls: `pick${f.id === target ? ' on' : ''}` }))).join('');
        const rooms = d.rooms.filter(r => r.floor === target);
        body.querySelector('#dgPickHead').innerHTML = `<strong>${escapeHtml(floorName(d, target))}</strong>
          <span class="dm-hint">${rooms.length ? 'Click the room they lead to -- or an empty spot, for a path that comes out there.' : 'Nothing on this floor yet. Click where they come out: a path ends there, to carry on from.'} The dashed outline is where ${escapeHtml(who)} is.</span>`;
        // fitted around the floor's rooms and the room's own spot
        const all = [...rooms, room];
        const pad = CELL * 3;
        let x0 = Math.min(...all.map(r => r.x)) * CELL - pad;
        let y0 = Math.min(...all.map(r => r.y)) * CELL - pad;
        let x1 = Math.max(...all.map(r => r.x + r.w)) * CELL + pad;
        let y1 = Math.max(...all.map(r => r.y + r.h)) * CELL + pad;
        // at least 24 x 16 squares, so a floor with one room doesn't come out huge
        const grow = (lo, hi, min) => { const add = Math.max(0, min - (hi - lo)) / 2; return [lo - add, hi + add]; };
        [x0, x1] = grow(x0, x1, CELL * 24);
        [y0, y1] = grow(y0, y1, CELL * 16);
        svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
        const here = new Set(rooms.map(r => r.id));
        const out = [`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="url(#dgGrid5)" data-bg="1"/>`];
        d.links.forEach((l) => {
          const a = roomOf(d, l.a);
          const b = roomOf(d, l.b);
          if (a && b && here.has(a.id) && here.has(b.id)) out.push(tubeSvg(d, l, ...edgePoint(a, ...mid(b)), ...edgePoint(b, ...mid(a))));
        });
        [...rooms.filter(r => !r.node), ...rooms.filter(r => r.node)].forEach(r => out.push(roomSvg(d, r, { mini: true, linked: linked.has(r.id), clip: 'dgp' })));
        const [sx, sy] = mid(room);
        out.push(`<g class="dm-dg-source">${room.node ? `<circle cx="${sx}" cy="${sy}" r="12"/>` : shapeEl(room, '')}
          <text x="${sx}" y="${room.node ? sy - 18 : sy + 4}">↕ ${escapeHtml(room.node ? '' : room.name || '')}</text></g>`);
        body.querySelector('#dgPickWorld').innerHTML = out.join('');
      };
      body.querySelector('#dgPickStack').addEventListener('click', (e) => {
        const f = e.target.closest('[data-pick-floor]');
        if (f) { target = f.dataset.pickFloor; draw(); }
      });
      svg.addEventListener('click', (e) => {
        const roomEl = e.target.closest('[data-room]');
        if (roomEl) {
          if (linksOf(d, room.id).some(l => otherEnd(l, room.id) === roomEl.dataset.room)) { toast('Those two are already joined.'); return; }
          addLink(d, room.id, roomEl.dataset.room, 'stairs', { select: false });
          close(true);
          return;
        }
        // an empty spot: the stairs come out there, a path's end to carry on from (no room made: the user's call, 2026-11-28)
        const pt = svg.createSVGPoint();
        pt.x = e.clientX;
        pt.y = e.clientY;
        const w = pt.matrixTransform(svg.getScreenCTM().inverse());
        remember();
        const n = newNode(target, w.x, w.y);
        d.rooms.push(n);
        d.links.push({ id: newId('ln'), a: room.id, b: n.id, kind: 'stairs', label: '', needs: '' });
        changed({ list: true });
        close(true);
      });
      draw();
    },
  });
  renderFloors();
  renderMap();
  renderInspector();
}

// -- view ---------------------------------------------------------------------

function view() {
  if (!S.views[S.floor]) S.views[S.floor] = { x: -300, y: -200, zoom: 1 };
  return S.views[S.floor];
}

function toWorld(e) {
  const r = document.getElementById('dgSvg').getBoundingClientRect();
  const v = view();
  return [(e.clientX - r.left) / v.zoom + v.x, (e.clientY - r.top) / v.zoom + v.y];
}

function zoomBy(f, cx, cy) {
  const svg = document.getElementById('dgSvg');
  if (!svg) return;
  const r = svg.getBoundingClientRect();
  const sx = cx ?? r.width / 2;
  const sy = cy ?? r.height / 2;
  if (S.layers) {
    const v = S.v3;
    const X = (sx - r.width / 2 - v.px) / v.zoom;
    const Y = (sy - r.height / 2 - v.py) / v.zoom;
    v.zoom = Math.min(MAX_ZOOM, Math.max(0.05, v.zoom * f));
    v.px = sx - r.width / 2 - X * v.zoom;
    v.py = sy - r.height / 2 - Y * v.zoom;
    renderMap();
    return;
  }
  const v = view();
  const wx = sx / v.zoom + v.x;
  const wy = sy / v.zoom + v.y;
  v.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * f));
  v.x = wx - sx / v.zoom;
  v.y = wy - sy / v.zoom;
  renderMap();
}

function fitView() {
  const d = cur();
  const svg = document.getElementById('dgSvg');
  if (!d || !svg) return;
  const r = svg.getBoundingClientRect();
  const W = r.width || 800;
  const H = r.height || 600;
  if (S.layers) {
    S.v3.fitted = true;
    if (!d.rooms.length) { Object.assign(S.v3, { zoom: 1, px: 0, py: 0 }); renderMap(); return; }
    const geo = geo3d(d, W, H);
    const pts = [];
    d.floors.forEach((f, i) => [[geo.x0, geo.y0], [geo.x1, geo.y0], [geo.x1, geo.y1], [geo.x0, geo.y1]].forEach(([x, y]) => pts.push(geo.pre(x, y, i * geo.gap))));
    const X0 = Math.min(...pts.map(p => p[0]));
    const X1 = Math.max(...pts.map(p => p[0]));
    const Y0 = Math.min(...pts.map(p => p[1]));
    const Y1 = Math.max(...pts.map(p => p[1]));
    const zoom = Math.min(1.6, (W - 140) / (X1 - X0 || 1), (H - 80) / (Y1 - Y0 || 1));
    Object.assign(S.v3, { zoom, px: -((X0 + X1) / 2) * zoom + 40, py: -((Y0 + Y1) / 2) * zoom });
    renderMap();
    return;
  }
  const rooms = d.rooms.filter(x => x.floor === S.floor);
  if (!rooms.length) {
    S.views[S.floor] = { x: -W / 2, y: -H / 2, zoom: 1 };
  } else {
    const x0 = Math.min(...rooms.map(x => x.x)) * CELL;
    const y0 = Math.min(...rooms.map(x => x.y)) * CELL;
    const x1 = Math.max(...rooms.map(x => x.x + x.w)) * CELL;
    const y1 = Math.max(...rooms.map(x => x.y + x.h)) * CELL;
    const pad = CELL * 3;
    const zoom = Math.min(1.6, Math.max(MIN_ZOOM, Math.min(W / (x1 - x0 + pad * 2), H / (y1 - y0 + pad * 2))));
    S.views[S.floor] = { zoom, x: (x0 + x1) / 2 - W / zoom / 2, y: (y0 + y1) / 2 - H / zoom / 2 };
  }
  renderMap();
}

// -- drawing ------------------------------------------------------------------

/** A triangle's corners (in the map's units), its point to the top, right, bottom or left (r.turn). */
function triPoints(r) {
  const x = r.x * CELL;
  const y = r.y * CELL;
  const w = r.w * CELL;
  const h = r.h * CELL;
  switch ((r.turn || 0) % 4) {
    case 1: return [[x + w, y + h / 2], [x, y + h], [x, y]];
    case 2: return [[x + w / 2, y + h], [x, y], [x + w, y]];
    case 3: return [[x, y + h / 2], [x + w, y], [x + w, y + h]];
    default: return [[x + w / 2, y], [x + w, y + h], [x, y + h]];
  }
}

/** The room's shape as an SVG element, in the map's units, with `attrs` on it. */
function shapeEl(r, attrs) {
  const x = r.x * CELL;
  const y = r.y * CELL;
  const w = r.w * CELL;
  const h = r.h * CELL;
  if (r.shape === 'round') return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${attrs}/>`;
  if (r.shape === 'tri') return `<polygon points="${triPoints(r).map(p => p.join(',')).join(' ')}" ${attrs}/>`;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" ${attrs}/>`;
}

/** How far along (dx, dy) from (cx, cy) the ray leaves the polygon `pts` (as a multiple of (dx, dy)). */
function rayHit(pts, cx, cy, dx, dy) {
  let best = Infinity;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) return;
    const t = ((p[0] - cx) * ey - (p[1] - cy) * ex) / den;
    const u = ((p[0] - cx) * dy - (p[1] - cy) * dx) / den;
    if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
  });
  return best === Infinity ? 0 : best;
}

/** Where the line from the room's middle towards (tx, ty) leaves the room (a path's end: its middle). */
function edgePoint(r, tx, ty) {
  const cx = (r.x + r.w / 2) * CELL;
  const cy = (r.y + r.h / 2) * CELL;
  const hw = (r.w * CELL) / 2;
  const hh = (r.h * CELL) / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if ((!dx && !dy) || r.node) return [cx, cy];
  let t;
  if (r.shape === 'round') t = 1 / Math.sqrt((dx * dx) / (hw * hw) + (dy * dy) / (hh * hh));
  else if (r.shape === 'tri') t = rayHit(triPoints(r), cx, cy, dx, dy);
  else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [cx + dx * t, cy + dy * t];
}

/** Is (wx, wy) on room r? (a path's end: near it) */
function inShape(r, wx, wy) {
  const [cx, cy] = mid(r);
  if (r.node) return Math.hypot(wx - cx, wy - cy) <= 14;
  if (r.shape === 'round') {
    const rx = (r.w * CELL) / 2;
    const ry = (r.h * CELL) / 2;
    return ((wx - cx) ** 2) / (rx * rx) + ((wy - cy) ** 2) / (ry * ry) <= 1;
  }
  if (r.shape === 'tri') {
    const p = triPoints(r);
    const side = (a, b) => (b[0] - a[0]) * (wy - a[1]) - (b[1] - a[1]) * (wx - a[0]);
    const s = [side(p[0], p[1]), side(p[1], p[2]), side(p[2], p[0])];
    return s.every(v => v >= 0) || s.every(v => v <= 0);
  }
  return wx >= r.x * CELL && wx <= (r.x + r.w) * CELL && wy >= r.y * CELL && wy <= (r.y + r.h) * CELL;
}

const mid = r => [(r.x + r.w / 2) * CELL, (r.y + r.h / 2) * CELL];

/** A path as a tube (the user's call, 2026-11-27): a wide wall in the path's colour with the hollow inside darker; a
 * one-way one has an arrow running down its middle. `width`: the 3D view's, scaled with its zoom. */
function tubeSvg(d, l, ax, ay, bx, by, { sel = false, go = false, width = 0 } = {}) {
  const k = LINK_KINDS[l.kind] || LINK_KINDS.open;
  const opened = l.needs && switchOn(d, l.needs);
  const shut = (l.kind === 'locked' || l.kind === 'blocked') && !opened;
  const cls = ['dm-dg-link', `k-${l.kind}`, shut ? 'shut' : '', sel ? 'sel' : '', go ? 'go' : ''].filter(Boolean).join(' ');
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const seg = `x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"`;
  const icon = l.kind === 'oneway' ? '' : l.kind === 'locked' && opened ? '🔓' : l.kind === 'blocked' && opened ? '✅' : k.icon;
  const sw = (n) => (width ? ` style="stroke-width:${(n * width).toFixed(2)}px"` : '');
  return `<g class="${cls}" data-link="${escapeHtml(l.id)}">
    <line ${seg} class="hit"/>
    <line ${seg} class="wall"${sw(1)}/>
    <line ${seg} class="core"${sw(0.6)}/>
    ${l.kind === 'oneway' ? `<polyline points="${ax},${ay} ${(ax + mx) / 2},${(ay + my) / 2} ${mx},${my} ${(mx + bx) / 2},${(my + by) / 2} ${bx},${by}" class="flow" marker-mid="url(#dgArrow)"/>` : ''}
    ${icon && !width ? `<circle cx="${mx}" cy="${my}" r="10" class="badge"/><text x="${mx}" y="${my + 4}" class="ico">${icon}</text>` : ''}
    ${l.label && !width ? `<text x="${mx}" y="${icon ? my + 23 : my - 11}" class="lbl">${escapeHtml(l.label)}</text>` : ''}
  </g>`;
}

/** The 🪜↑ / 🪜↓ badges of room r's ways to other floors, in a row from (x, y). */
function stairsBadges(d, r, x, y) {
  const stairs = linksOf(d, r.id).filter((l) => { const o = roomOf(d, otherEnd(l, r.id)); return o && o.floor !== r.floor; });
  return stairs.map((l, i) => {
    const o = roomOf(d, otherEnd(l, r.id));
    const up = floorIndex(d, o.floor) > floorIndex(d, r.floor);
    return `<g class="stairs" data-goto="${escapeHtml(o.id)}"><title>To ${escapeHtml(o.node ? 'a path' : o.name || 'a room')} on ${escapeHtml(floorName(d, o.floor))}</title>
      <rect x="${x + i * 34}" y="${y}" width="31" height="15" rx="4"/><text x="${x + 15.5 + i * 34}" y="${y + 11}">🪜${up ? '↑' : '↓'}</text></g>`;
  }).join('');
}

/** A room on the flat map, its name above it (the user's call, 2026-11-28) and its picture in it. `mini`: the stairs
 * picker's (no handles, no badges); `linked`: already joined there; `clip`: the picture's clip-path id, unique per map. */
function roomSvg(d, r, { sel = false, fog = false, reach = false, party = false, handles = false, mini = false, linked = false, clip = 'dgc' } = {}) {
  if (r.node) return nodeSvg(d, r, { sel, handles, mini, linked });
  const k = ROOM_KINDS[r.kind] || ROOM_KINDS.room;
  const x = r.x * CELL;
  const y = r.y * CELL;
  const w = r.w * CELL;
  const h = r.h * CELL;
  const cls = ['dm-dg-room', sel ? 'sel' : '', fog ? 'fog' : '', reach ? 'reach' : '', party ? 'party' : '', linked ? 'linked' : ''].filter(Boolean).join(' ');
  const maxChars = Math.max(6, Math.floor(Math.max(w, 110) / 7));
  const name = (r.name || '').length > maxChars ? `${r.name.slice(0, maxChars - 1)}…` : (r.name || '');
  const pending = r.triggers.filter(t => !t.done || t.when === 'enter').length;
  const cid = `${clip}-${r.id}`;
  return `<g class="${cls}" data-room="${escapeHtml(r.id)}">
    ${shapeEl(r, `class="body" fill="${escapeHtml(roomFill(r))}"`)}
    ${r.image ? `<clipPath id="${escapeHtml(cid)}">${shapeEl(r, '')}</clipPath><image href="${escapeHtml(r.image)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${escapeHtml(cid)})" class="pic"/>` : ''}
    ${fog ? shapeEl(r, 'fill="url(#dgFog)" class="fogfill"') : ''}
    ${shapeEl(r, 'class="rim" fill="none"')}
    <text x="${x + w / 2}" y="${y - 6}" class="name">${k.icon ? `${k.icon} ` : ''}${escapeHtml(name)}</text>
    ${linked ? `<text x="${x + w / 2}" y="${y + h / 2 + 4}" class="name small">🪜 joined</text>` : ''}
    ${r.triggers.length && !mini ? `<g class="trig${pending ? '' : ' done'}"><rect x="${x + w - 30}" y="${y + 3}" width="27" height="15" rx="7"/><text x="${x + w - 16.5}" y="${y + 14}">⚡${r.triggers.length}</text></g>` : ''}
    ${mini ? '' : stairsBadges(d, r, x + 4, y + h - 19)}
    ${party ? `<g class="token"><circle cx="${x + w / 2}" cy="${y + h / 2}" r="10"/><text x="${x + w / 2}" y="${y + h / 2 + 4}">🧑‍🤝‍🧑</text></g>` : ''}
    ${handles ? `
      <rect x="${x + w - 6}" y="${y + h - 6}" width="12" height="12" class="handle" data-handle="resize"><title>Drag to resize</title></rect>
      <g class="linkdot" data-handle="link"><title>Drag onto another room to join them -- or anywhere for a path that ends there</title><circle cx="${x + w + 13}" cy="${y + h / 2}" r="10"/><text x="${x + w + 13}" y="${y + h / 2 + 4}">🔗</text></g>
      <g class="linkdot" data-handle="stairs"><title>Stairs to another floor</title><circle cx="${x + w / 2}" cy="${y + h + 13}" r="10"/><text x="${x + w / 2}" y="${y + h + 17}">🪜</text></g>` : ''}
  </g>`;
}

/** A path's loose end: a round cap where it stops (its own 🔗 and 🪜 dots when picked). */
function nodeSvg(d, r, { sel = false, handles = false, mini = false, linked = false } = {}) {
  const [cx, cy] = mid(r);
  return `<g class="dm-dg-room dm-dg-node${sel ? ' sel' : ''}${linked ? ' linked' : ''}" data-room="${escapeHtml(r.id)}"><title>A path's end</title>
    <circle cx="${cx}" cy="${cy}" r="14" class="hit"/>
    <circle cx="${cx}" cy="${cy}" r="7.5" class="cap"/>
    ${mini ? '' : stairsBadges(d, r, cx - 15.5, cy - 31)}
    ${handles ? `
      <g class="linkdot" data-handle="link"><title>Drag to carry the path on -- to a room, or anywhere</title><circle cx="${cx + 25}" cy="${cy}" r="10"/><text x="${cx + 25}" y="${cy + 4}">🔗</text></g>
      <g class="linkdot" data-handle="stairs"><title>Up or down to another floor</title><circle cx="${cx}" cy="${cy + 25}" r="10"/><text x="${cx}" y="${cy + 29}">🪜</text></g>` : ''}
  </g>`;
}

function renderMap() {
  if (S.layers) { render3d(); return; }
  const d = cur();
  const g = document.getElementById('dgWorld');
  if (!d || !g) return;
  const v = view();
  g.setAttribute('transform', `scale(${v.zoom}) translate(${-v.x} ${-v.y})`);
  const play = S.mode === 'play';
  const rooms = d.rooms.filter(r => r.floor === S.floor);
  const here = new Set(rooms.map(r => r.id));
  const party = play ? roomOf(d, d.party) : null;
  // the rooms the party can get to from where it is, and the paths that take them there
  const reach = new Set();
  const goodLinks = new Set();
  if (party) routesFrom(d, party.id).forEach((w) => { if (w.ok && w.to) { reach.add(w.to.id); w.chain.forEach(c => goodLinks.add(c.l.id)); } });
  const out = [`<rect x="${v.x - 10}" y="${v.y - 10}" width="${100000}" height="${100000}" fill="url(#dgGrid5)" data-bg="1"/>`];
  d.links.forEach((l) => {
    const a = roomOf(d, l.a);
    const b = roomOf(d, l.b);
    if (!a || !b || !here.has(a.id) || !here.has(b.id)) return;
    out.push(tubeSvg(d, l, ...edgePoint(a, ...mid(b)), ...edgePoint(b, ...mid(a)), { sel: S.sel?.type === 'link' && S.sel.id === l.id, go: goodLinks.has(l.id) }));
  });
  // the rooms, then the paths' ends on top of them
  [...rooms.filter(r => !r.node), ...rooms.filter(r => r.node)].forEach((r) => {
    const sel = S.sel?.type === 'room' && S.sel.id === r.id;
    out.push(roomSvg(d, r, {
      sel,
      fog: play && !r.node && !d.explored.includes(r.id) && r.id !== d.party,
      reach: reach.has(r.id),
      party: party?.id === r.id,
      handles: sel && !play && S.tool === 'select',
    }));
  });
  // what's being drawn right now
  const dr = S.drag;
  if (dr?.type === 'draw' && dr.moved) {
    const b = drawBox(dr);
    out.push(`<rect x="${b.x * CELL}" y="${b.y * CELL}" width="${b.w * CELL}" height="${b.h * CELL}" rx="5" class="dm-dg-ghost"/>`);
  }
  if (dr?.type === 'link' && dr.moved) {
    const a = roomOf(d, dr.from);
    const [ax, ay] = edgePoint(a, dr.x, dr.y);
    out.push(`<line x1="${ax}" y1="${ay}" x2="${dr.x}" y2="${dr.y}" class="dm-dg-linkghost${dr.over ? ' ok' : ''}"/>`);
    if (!dr.over) out.push(`<circle cx="${dr.x}" cy="${dr.y}" r="7.5" class="dm-dg-endghost"/>`);
  }
  if (!rooms.length) {
    const svg = document.getElementById('dgSvg');
    out.push(`<text x="${v.x + (svg.clientWidth / v.zoom) / 2}" y="${v.y + (svg.clientHeight / v.zoom) / 2}" class="dm-dg-emptytext">${play ? 'Nothing on this floor yet' : 'Pick ⬜ Room and drag on the grid to draw one'}</text>`);
  }
  g.innerHTML = out.join('');
}

function drawBox(dr) {
  const x = Math.min(dr.cx0, dr.cx1);
  const y = Math.min(dr.cy0, dr.cy1);
  return { x, y, w: Math.max(1, Math.abs(dr.cx1 - dr.cx0) + 1), h: Math.max(1, Math.abs(dr.cy1 - dr.cy0) + 1) };
}

// -- the 3D layers ------------------------------------------------------------
// (the user's call, 2026-11-27) Every floor at once, stacked: each a see-through plate with its rooms and paths, the
// stairs tubes running between them. Drawn by hand (no 3D library): turned about the middle (yaw), tipped towards the
// DM (pitch), then flattened onto the screen -- the lowest floor first, so the ones above sit on top of it. With no
// perspective, a floor lands on the screen by a plain 2D matrix: its rooms (and their pictures) are drawn flat with it.

/** The dungeon's footprint (every floor the same size, so they stack) and how a point (x, y on its floor, z up) lands
 * on the screen: `pre` before the zoom and the panning, `P` on the screen. */
function geo3d(d, W, H) {
  const rs = d.rooms;
  const pad = CELL * 2;
  const x0 = Math.min(...rs.map(r => r.x)) * CELL - pad;
  const y0 = Math.min(...rs.map(r => r.y)) * CELL - pad;
  const x1 = Math.max(...rs.map(r => r.x + r.w)) * CELL + pad;
  const y1 = Math.max(...rs.map(r => r.y + r.h)) * CELL + pad;
  const gap = Math.max(CELL * 6, Math.max(x1 - x0, y1 - y0) * 0.45);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const cz = ((d.floors.length - 1) * gap) / 2;
  const v = S.v3;
  const cyaw = Math.cos(v.yaw);
  const syaw = Math.sin(v.yaw);
  const sp = Math.sin(v.pitch);
  const cp = Math.cos(v.pitch);
  const pre = (x, y, z) => {
    const dx = x - cx;
    const dy = y - cy;
    return [dx * cyaw - dy * syaw, (dx * syaw + dy * cyaw) * sp - (z - cz) * cp];
  };
  const P = (x, y, z) => { const [X, Y] = pre(x, y, z); return [W / 2 + v.px + X * v.zoom, H / 2 + v.py + Y * v.zoom]; };
  return { x0, y0, x1, y1, gap, pre, P };
}

function render3d() {
  const d = cur();
  const g = document.getElementById('dgWorld');
  const svg = document.getElementById('dgSvg');
  if (!d || !g) return;
  g.setAttribute('transform', '');
  const W = svg.clientWidth || 800;
  const H = svg.clientHeight || 600;
  if (!d.rooms.length) {
    g.innerHTML = `<text x="${W / 2}" y="${H / 2}" class="dm-dg-emptytext">No rooms yet -- draw some in ▦ Floor first</text>`;
    return;
  }
  const geo = geo3d(d, W, H);
  const play = S.mode === 'play';
  const party = play ? roomOf(d, d.party) : null;
  const tube = Math.max(6, 18 * S.v3.zoom);
  const pts = (list, z) => list.map(([x, y]) => geo.P(x, y, z).map(n => n.toFixed(1)).join(',')).join(' ');
  const isSel = (type, id) => S.sel?.type === type && S.sel.id === id;
  const out = [`<rect x="0" y="0" width="${W}" height="${H}" fill="transparent" data-bg="1"/>`];
  d.floors.forEach((f, i) => {
    const z = i * geo.gap;
    const corners = [[geo.x0, geo.y0], [geo.x1, geo.y0], [geo.x1, geo.y1], [geo.x0, geo.y1]];
    out.push(`<polygon points="${pts(corners, z)}" class="dm-dg-plate${f.id === S.floor ? ' cur' : ''}"/>`);
    const left = corners.map(([x, y]) => geo.P(x, y, z)).sort((a, b) => a[0] - b[0])[0];
    out.push(`<text x="${left[0] - 8}" y="${left[1] + 4}" class="dm-dg-platename${f.id === S.floor ? ' cur' : ''}">${escapeHtml(f.name || 'Floor')}</text>`);
    const rooms = d.rooms.filter(r => r.floor === f.id);
    const here = new Set(rooms.map(r => r.id));
    d.links.forEach((l) => {
      const a = roomOf(d, l.a);
      const b = roomOf(d, l.b);
      if (!a || !b || !here.has(a.id) || !here.has(b.id)) return;
      const [ax, ay] = geo.P(...edgePoint(a, ...mid(b)), z);
      const [bx, by] = geo.P(...edgePoint(b, ...mid(a)), z);
      out.push(tubeSvg(d, l, ax, ay, bx, by, { sel: isSel('link', l.id), width: tube }));
    });
    // the floor's own matrix: a point (x, y) on it -> the screen
    const [ox, oy] = geo.P(0, 0, z);
    const [ux, uy] = geo.P(1, 0, z);
    const [vx, vy] = geo.P(0, 1, z);
    const m = [ux - ox, uy - oy, vx - ox, vy - oy, ox, oy].map(n => +n.toFixed(5)).join(' ');
    const flat = [];
    const top = [];
    rooms.forEach((r) => {
      const [tx, ty] = geo.P(...mid(r), z);
      if (r.node) {
        top.push(`<g class="dm-dg-node3${isSel('room', r.id) ? ' sel' : ''}" data-room="${escapeHtml(r.id)}"><circle cx="${tx}" cy="${ty}" r="${Math.max(3.5, 7 * S.v3.zoom).toFixed(1)}"/></g>`);
        return;
      }
      const fog = play && !d.explored.includes(r.id) && r.id !== d.party;
      const cls = ['dm-dg-room3', isSel('room', r.id) ? 'sel' : '', fog ? 'fog' : '', party?.id === r.id ? 'party' : ''].filter(Boolean).join(' ');
      const cid = `dg3-${r.id}`;
      flat.push(`<g class="${cls}" data-room="${escapeHtml(r.id)}">
        ${shapeEl(r, `class="body" fill="${escapeHtml(roomFill(r))}"`)}
        ${r.image ? `<clipPath id="${escapeHtml(cid)}">${shapeEl(r, '')}</clipPath><image href="${escapeHtml(r.image)}" x="${r.x * CELL}" y="${r.y * CELL}" width="${r.w * CELL}" height="${r.h * CELL}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${escapeHtml(cid)})" class="pic"/>` : ''}
        ${shapeEl(r, 'class="rim" fill="none" vector-effect="non-scaling-stroke"')}</g>`);
      const k = ROOM_KINDS[r.kind] || ROOM_KINDS.room;
      if (S.v3.zoom > 0.35) top.push(`<text x="${tx}" y="${ty + 4}" class="dm-dg-name3">${k.icon ? `${k.icon} ` : ''}${escapeHtml(r.name || '')}</text>`);
      if (party?.id === r.id) top.push(`<circle cx="${tx}" cy="${ty - 12}" r="7" class="dm-dg-token3"/>`);
    });
    out.push(`<g transform="matrix(${m})">${flat.join('')}</g>`, ...top);
    // the stairs going up from this floor, to whichever floor they reach (above this one, under the next plate)
    d.links.forEach((l) => {
      const a = roomOf(d, l.a);
      const b = roomOf(d, l.b);
      if (!a || !b || a.floor === b.floor) return;
      const ia = floorIndex(d, a.floor);
      const ib = floorIndex(d, b.floor);
      if (Math.min(ia, ib) !== i) return;
      const [ax, ay] = geo.P(...mid(a), ia * geo.gap);
      const [bx, by] = geo.P(...mid(b), ib * geo.gap);
      out.push(tubeSvg(d, l, ax, ay, bx, by, { sel: isSel('link', l.id), width: tube }));
    });
  });
  g.innerHTML = out.join('');
}

// -- the mouse / finger -------------------------------------------------------

const cellOf = v => Math.floor(v / CELL);

function roomAt(d, wx, wy, except = null) {
  const rooms = d.rooms.filter(r => r.floor === S.floor && r.id !== except);
  // the paths' ends first (they're drawn on top)
  return [...rooms.filter(r => r.node), ...rooms.filter(r => !r.node).reverse()].find(r => inShape(r, wx, wy)) || null;
}

function wireStage() {
  const svg = document.getElementById('dgSvg');
  svg.addEventListener('contextmenu', e => e.preventDefault());
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  svg.addEventListener('pointerdown', (e) => {
    const d = cur();
    if (!d) return;
    const roomEl = e.target.closest('[data-room]');
    const linkEl = e.target.closest('[data-link]');
    const handle = e.target.closest('[data-handle]')?.dataset.handle;
    const gotoEl = e.target.closest('[data-goto]');
    const base = { sx: e.clientX, sy: e.clientY, moved: false };
    svg.setPointerCapture(e.pointerId);
    if (S.layers) {
      // left: move it; right (or Shift): turn it (the user's call, 2026-11-28) -- a click on a room picks it
      const turn = e.button === 1 || e.button === 2 || e.shiftKey;
      S.drag = { ...base, type: turn ? 'orbit' : 'pan3', v0: { ...S.v3 }, click: e.button === 0 ? roomEl?.dataset.room || null : null };
      return;
    }
    const [wx, wy] = toWorld(e);
    if (e.button === 1 || e.button === 2) { S.drag = { ...base, type: 'pan', v0: { ...view() } }; return; }
    if (gotoEl) { S.drag = { ...base, type: 'goto', id: gotoEl.dataset.goto }; return; }
    if (S.mode === 'play') {
      S.drag = { ...base, type: 'pan', v0: { ...view() }, click: roomEl?.dataset.room || null, clickLink: linkEl?.dataset.link || null };
      return;
    }
    if (S.tool === 'room') {
      S.drag = { ...base, type: 'draw', cx0: cellOf(wx), cy0: cellOf(wy), cx1: cellOf(wx), cy1: cellOf(wy) };
      return;
    }
    // select
    if (handle === 'stairs') { S.drag = { ...base, type: 'stairs', id: S.sel.id }; return; }
    if (handle === 'resize' || handle === 'link') {
      const r = roomOf(d, S.sel.id);
      if (!r) return;
      S.drag = handle === 'resize'
        ? { ...base, type: 'resize', id: r.id, w0: r.w, h0: r.h, wx0: wx, wy0: wy }
        : { ...base, type: 'link', from: r.id, x: wx, y: wy, over: null };
      return;
    }
    if (roomEl) {
      const r = roomOf(d, roomEl.dataset.room);
      const was = S.sel?.id;
      S.sel = { type: 'room', id: r.id };
      S.drag = { ...base, type: 'move', id: r.id, x0: r.x, y0: r.y, wx0: wx, wy0: wy };
      if (was !== r.id) { renderMap(); renderInspector(); }
      return;
    }
    if (linkEl) {
      S.sel = { type: 'link', id: linkEl.dataset.link };
      S.drag = null;
      renderMap();
      renderInspector();
      return;
    }
    S.drag = { ...base, type: 'pan', v0: { ...view() }, deselect: true };
  });

  svg.addEventListener('pointermove', (e) => {
    const dr = S.drag;
    if (!dr) return;
    if (!dr.moved && Math.hypot(e.clientX - dr.sx, e.clientY - dr.sy) > 4) {
      dr.moved = true;
      if (dr.type === 'move' || dr.type === 'resize') remember();
    }
    if (!dr.moved) return;
    const d = cur();
    if (dr.type === 'orbit' || dr.type === 'pan3') {
      const dx = e.clientX - dr.sx;
      const dy = e.clientY - dr.sy;
      if (dr.type === 'pan3') { S.v3.px = dr.v0.px + dx; S.v3.py = dr.v0.py + dy; }
      else { S.v3.yaw = dr.v0.yaw - dx * 0.008; /* dragged left, it turns left (the user's call, 2026-12-01) */ S.v3.pitch = Math.min(1.5, Math.max(0.3, dr.v0.pitch + dy * 0.006)); }
      renderMap();
      return;
    }
    const [wx, wy] = toWorld(e);
    if (dr.type === 'pan') {
      const v = view();
      v.x = dr.v0.x - (e.clientX - dr.sx) / v.zoom;
      v.y = dr.v0.y - (e.clientY - dr.sy) / v.zoom;
    } else if (dr.type === 'move') {
      const r = roomOf(d, dr.id);
      r.x = dr.x0 + Math.round((wx - dr.wx0) / CELL);
      r.y = dr.y0 + Math.round((wy - dr.wy0) / CELL);
    } else if (dr.type === 'resize') {
      const r = roomOf(d, dr.id);
      r.w = Math.max(1, dr.w0 + Math.round((wx - dr.wx0) / CELL));
      r.h = Math.max(1, dr.h0 + Math.round((wy - dr.wy0) / CELL));
    } else if (dr.type === 'draw') {
      dr.cx1 = cellOf(wx);
      dr.cy1 = cellOf(wy);
    } else if (dr.type === 'link') {
      dr.x = wx;
      dr.y = wy;
      dr.over = roomAt(d, wx, wy, dr.from)?.id || null;
    }
    renderMap();
  });

  const end = (e) => {
    const dr = S.drag;
    S.drag = null;
    if (!dr) return;
    const d = cur();
    if (dr.type === 'stairs') { const r = roomOf(d, dr.id); if (r) openStairsPicker(d, r); return; }
    if (dr.type === 'orbit' || dr.type === 'pan3') {
      if (dr.moved) return;
      const id = dr.click;
      if (!id) { if (S.sel) { S.sel = null; renderMap(); renderInspector(); } return; }
      const r = roomOf(d, id);
      const now = Date.now();
      if (S.lastClick.id === id && now - S.lastClick.at < 350) {
        S.lastClick = { id: null, at: 0 };
        if (S.mode === 'play') { moveParty(d, id); return; }
        // build: that floor, flat, with the room picked
        S.sel = { type: 'room', id };
        S.floor = r.floor;
        S.layers = false;
        renderMain();
        renderInspector();
        return;
      }
      S.lastClick = { id, at: now };
      S.sel = { type: 'room', id };
      S.floor = r.floor;
      renderFloors();
      renderMap();
      renderInspector();
      return;
    }
    if (dr.type === 'goto') {
      const o = roomOf(d, dr.id);
      if (!o) return;
      S.sel = { type: 'room', id: o.id };
      showFloor(o.floor);
      return;
    }
    if (dr.type === 'pan') {
      if (dr.moved) return;
      if (dr.deselect) {
        if (S.sel) { S.sel = null; renderMap(); renderInspector(); }
        return;
      }
      if (S.mode === 'play' && dr.click && !roomOf(d, dr.click)?.node) {
        const now = Date.now();
        if (S.lastClick.id === dr.click && now - S.lastClick.at < 350) {
          S.lastClick = { id: null, at: 0 };
          moveParty(d, dr.click);
          return;
        }
        S.lastClick = { id: dr.click, at: now };
        S.sel = { type: 'room', id: dr.click };
        renderMap();
        renderInspector();
      } else if (S.mode === 'play' && dr.clickLink) {
        S.sel = { type: 'link', id: dr.clickLink };
        renderMap();
        renderInspector();
      }
      return;
    }
    if (dr.type === 'move' || dr.type === 'resize') {
      if (!dr.moved) return;
      // a path's end let go on a room: the path joins it there
      const r = roomOf(d, dr.id);
      const onto = r?.node ? roomAt(d, ...mid(r), r.id) : null;
      if (onto) { mergeNode(d, r, onto); return; }
      changed({ insp: false });
      return;
    }
    if (dr.type === 'draw') {
      // drawn only (the user's call, 2026-11-28: no room from a click) -- then back to 👆 Select, to join it up
      if (!dr.moved) { renderMap(); return; }
      addRoom(d, drawBox(dr));
      setTool('select');
      return;
    }
    if (dr.type === 'link') {
      const from = roomOf(d, dr.from);
      if (dr.over) addLink(d, dr.from, dr.over);
      else if (dr.moved && from && !inShape(from, dr.x, dr.y)) addLooseEnd(d, from, dr.x, dr.y);
      else renderMap();
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', () => { S.drag = null; renderMap(); });
}

function addRoom(d, box) {
  remember();
  const r = newRoomRecord(S.floor, box, `Room ${realRooms(d).length + 1}`);
  d.rooms.push(r);
  S.sel = { type: 'room', id: r.id };
  changed({ list: true, insp: true });
  renderFloors();
}

function addLink(d, a, b, kind = 'open', { select = true } = {}) {
  if (a === b) return;
  const same = d.links.find(l => (l.a === a && l.b === b) || (l.a === b && l.b === a));
  if (same) {
    if (!select) { toast('Those two are already joined.'); return; }
    S.sel = { type: 'link', id: same.id }; renderMap(); renderInspector(); toast('Those two are already joined -- here is the path.'); return;
  }
  remember();
  const l = { id: newId('ln'), a, b, kind, label: '', needs: '' };
  d.links.push(l);
  if (select) S.sel = { type: 'link', id: l.id };
  changed({ insp: true });
}

/** A path from room `from` to nothing (the user's call, 2026-11-28): it ends where it was let go, the end picked -- to
 * carry it on, or take it up or down a floor. */
function addLooseEnd(d, from, wx, wy) {
  remember();
  const n = newNode(from.floor, wx, wy);
  d.rooms.push(n);
  d.links.push({ id: newId('ln'), a: from.id, b: n.id, kind: 'open', label: '', needs: '' });
  S.sel = { type: 'room', id: n.id };
  changed({ insp: true });
}

/** Path end `n` dropped on `onto`: its paths go there instead, the end gone. */
function mergeNode(d, n, onto) {
  d.links.forEach((l) => { if (l.a === n.id) l.a = onto.id; if (l.b === n.id) l.b = onto.id; });
  const seen = new Set();
  d.links = d.links.filter((l) => {
    if (l.a === l.b) return false;
    const key = [l.a, l.b].sort().join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  d.rooms = d.rooms.filter(r => r.id !== n.id);
  pruneNodes(d);
  S.sel = { type: 'room', id: onto.id };
  changed({ insp: true });
  toast(onto.node ? 'The paths are joined.' : `The path goes into ${onto.name || 'the room'} now.`);
}

function deleteSelected() {
  const d = cur();
  if (!d || !S.sel) return;
  remember();
  if (S.sel.type === 'room') {
    d.rooms = d.rooms.filter(r => r.id !== S.sel.id);
    d.links = d.links.filter(l => l.a !== S.sel.id && l.b !== S.sel.id);
    d.explored = d.explored.filter(id => id !== S.sel.id);
    if (d.party === S.sel.id) d.party = '';
  } else {
    d.links = d.links.filter(l => l.id !== S.sel.id);
  }
  pruneNodes(d);
  S.sel = null;
  changed({ list: true, insp: true });
  renderFloors();
}

// keys: Delete, Escape, Ctrl+Z, V / R for the tools, L for the 3D layers
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    const stage = document.getElementById('dgStage');
    if (!stage || !stage.offsetParent || document.querySelector('.dm-modal-overlay')) return;
    const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
    if (typing) { if (e.key === 'Escape' && typing.closest('#dgInsp')) typing.blur(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (S.drag) { S.drag = null; renderMap(); return; }
      if (S.sel) { S.sel = null; renderMap(); renderInspector(); }
      return;
    }
    if (e.key.toLowerCase() === 'l') { setLayers(!S.layers); return; }
    if (S.mode !== 'build') return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) { e.preventDefault(); deleteSelected(); return; }
    const tool = { v: 'select', r: 'room' }[e.key.toLowerCase()];
    if (tool && !S.layers) setTool(tool);
  });
}

// ---------------------------------------------------------------------------
// Play: the party moving about
// ---------------------------------------------------------------------------

/** The party into room `id`: explored, shown, and its triggers asked about. */
async function moveParty(d, id) {
  const r = roomOf(d, id);
  if (!r || r.node) return;
  const first = !d.explored.includes(id);
  d.party = id;
  if (first) d.explored.push(id);
  S.sel = { type: 'room', id };
  saveSoon();
  if (r.floor !== S.floor) showFloor(r.floor); else { renderFloors(); renderMap(); renderInspector(); }
  const due = r.triggers.filter(t => (t.when === 'enter' || (t.when === 'first' && !t.done)) && conditionMet(d, t));
  if (due.length) await askTriggers(d, r, due);
}

const conditionMet = (d, t) => !t.needs || switchOn(d, t.needs) === (t.needsOn !== false);

function triggerSummary(d, t) {
  const bits = [];
  if (t.needs) bits.push(`only if ${switchName(d, t.needs)} is ${t.needsOn !== false ? 'on' : 'off'}`);
  if (t.cond) bits.push(`only if ${t.cond}`);
  if (t.sets) bits.push(`then ${switchName(d, t.sets)} goes ${t.setsTo !== false ? 'on' : 'off'}`);
  return bits.join(' · ');
}

/** The triggers of the room they just came into, in a popup: each ticked unless it has a condition in the DM's own words
 * (his call); OK sets off the ticked ones. */
async function askTriggers(d, r, due) {
  const html = `<div class="dm-dg-trigpop">
    <p class="dm-hint">The party came into <strong>${escapeHtml(r.name || 'a room')}</strong>. Untick what doesn't happen.</p>
    ${due.map(t => `<label class="dm-dg-trigask">
      <input type="checkbox" data-t="${escapeHtml(t.id)}" ${t.cond ? '' : 'checked'}>
      <span><small>⚡ ${escapeHtml(WHEN[t.when] || '')}</small>${escapeHtml(t.text || '(nothing written yet)')}
      ${triggerSummary(d, t) ? `<em>${escapeHtml(triggerSummary(d, t))}</em>` : ''}</span></label>`).join('')}
  </div>`;
  let picked = [];
  const ok = await openDmModal({
    title: `⚡ ${r.name || 'Trigger'}`,
    html,
    buttons: [{ label: 'Nothing happens', value: false }, { label: 'OK', value: true, kind: 'primary' }],
    onOpen: (body) => {
      const read = () => { picked = [...body.querySelectorAll('[data-t]:checked')].map(x => x.dataset.t); };
      body.addEventListener('change', read);
      read();
    },
  });
  if (!ok) return;
  picked.forEach((id) => { const t = r.triggers.find(x => x.id === id); if (t) fire(d, t, false); });
  changed({ insp: true });
  renderFloors();
}

/** A trigger set off: done (unless it happens every time) and the switch it flips flipped. */
function fire(d, t, save = true) {
  if (t.when !== 'enter') t.done = true;
  if (t.sets) {
    const s = d.switches.find(x => x.id === t.sets);
    if (s) s.on = t.setsTo !== false;
  }
  if (save) changed({ insp: true });
}

// ---------------------------------------------------------------------------
// The panel on the right
// ---------------------------------------------------------------------------

const field = (label, html, hint = '') => `<div class="dm-field"><label>${label}</label>${html}${hint ? `<div class="dm-hint">${hint}</div>` : ''}</div>`;
const inp = (k, v, ph = '', max = 120) => `<input class="dm-input" data-f="${k}" value="${escapeHtml(v ?? '')}" placeholder="${escapeHtml(ph)}" maxlength="${max}">`;
const txt = (k, v, ph = '', rows = 3) => `<textarea class="dm-input" data-f="${k}" rows="${rows}" placeholder="${escapeHtml(ph)}">${escapeHtml(v ?? '')}</textarea>`;
const switchOptions = (d, sel, none = 'None') => `<option value="">${none}</option>${d.switches.map(s => `<option value="${escapeHtml(s.id)}" ${s.id === sel ? 'selected' : ''}>${escapeHtml(s.name || 'Unnamed switch')}</option>`).join('')}`;

function renderInspector() {
  const box = document.getElementById('dgInsp');
  const d = cur();
  if (!box) return;
  if (!d) { box.innerHTML = ''; return; }
  const room = S.sel?.type === 'room' ? roomOf(d, S.sel.id) : null;
  const link = S.sel?.type === 'link' ? d.links.find(l => l.id === S.sel.id) : null;
  if (S.mode === 'play') box.innerHTML = playPanel(d, room?.node ? null : room, link);
  else if (room?.node) box.innerHTML = nodePanel(d, room);
  else if (room) box.innerHTML = roomPanel(d, room);
  else if (link) box.innerHTML = linkPanel(d, link);
  else box.innerHTML = dungeonPanel(d);
  wireInspector(box, d, room, link);
}

function dungeonPanel(d) {
  const locs = [..._locations].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return `<div class="dm-dg-panel">
    <div class="dm-dg-ptitle"><span>🏰 The dungeon</span><button class="dm-btn small danger" data-act="dungeon-del" title="Delete this dungeon, with all its floors and rooms">🗑 Delete</button></div>
    ${field('Name', inp('name', d.name, 'The dungeon\'s name'))}
    ${field('Where it is', `<select class="dm-select" data-f="locationId"><option value="">Not tied to a location</option>${locs.map(l => `<option value="${escapeHtml(l.id)}" ${l.id === d.locationId ? 'selected' : ''}>${escapeHtml(l.name || 'Unnamed')}</option>`).join('')}</select>`)}
    ${field('Notes', txt('notes', d.notes, 'The story, what lives here, what the players are after…', 4))}

    <div class="dm-dg-ptitle">🏢 Floors</div>
    <div class="dm-hint">The top floor first. Stairs stay joined when a floor moves.</div>
    <div class="dm-dg-floorlist">${topFirst(d).map((f) => { const i = floorIndex(d, f.id); return `<div class="dm-dg-floorrow">
      <input class="dm-input" data-floorname="${escapeHtml(f.id)}" value="${escapeHtml(f.name)}" maxlength="40">
      <button class="dm-btn small" data-act="floor-up" data-id="${escapeHtml(f.id)}" title="One floor up" ${i < d.floors.length - 1 ? '' : 'disabled'}>▲</button>
      <button class="dm-btn small" data-act="floor-down" data-id="${escapeHtml(f.id)}" title="One floor down" ${i ? '' : 'disabled'}>▼</button>
      <button class="dm-btn small danger" data-act="floor-del" data-id="${escapeHtml(f.id)}" title="Delete this floor" ${d.floors.length > 1 ? '' : 'disabled'}>🗑</button>
    </div>`; }).join('')}</div>
    <button class="dm-btn small" data-act="floor-add">＋ Add a floor…</button>

    ${switchesHtml(d, true)}
  </div>`;
}

function switchesHtml(d, build) {
  return `<div class="dm-dg-ptitle">🎚️ Switches</div>
    <div class="dm-hint">Things that can change while they're in here -- a lever pulled, a key found, the boss beaten. Locked paths and triggers can wait on one.</div>
    <div class="dm-dg-switches">${d.switches.map(s => `<div class="dm-dg-switch">
      <label class="dm-dg-toggle" title="${s.on ? 'On' : 'Off'}"><input type="checkbox" data-switch="${escapeHtml(s.id)}" ${s.on ? 'checked' : ''}><span></span></label>
      ${build ? `<input class="dm-input" data-switchname="${escapeHtml(s.id)}" value="${escapeHtml(s.name)}" maxlength="60" placeholder="Name it">
        <button class="dm-btn small danger" data-act="switch-del" data-id="${escapeHtml(s.id)}" title="Delete">🗑</button>` : `<span class="dm-dg-switchname">${escapeHtml(s.name || 'Unnamed switch')}</span>`}
    </div>`).join('') || '<div class="dm-hint"><em>None yet.</em></div>'}</div>
    ${build ? '<button class="dm-btn small" data-act="switch-add">＋ Add a switch</button>' : ''}`;
}

function kindChips(kinds, cur, attr) {
  return `<div class="dm-dg-chips">${Object.entries(kinds).map(([k, v]) => `<button type="button" data-${attr}="${k}" class="${k === cur ? 'on' : ''}" title="${escapeHtml(v.hint || '')}">${v.icon ? `${v.icon} ` : ''}${escapeHtml(v.label)}</button>`).join('')}</div>`;
}

/** The colours to pick from, and any colour (the user's call, 2026-11-28). */
function coloursHtml(r) {
  const now = roomFill(r).toLowerCase();
  return `<div class="dm-dg-colours">${COLOURS.map(c => `<button type="button" data-colour="${c}" style="background:${c}" class="${c === now ? 'on' : ''}" title="${c}"></button>`).join('')}
    <label class="dm-dg-colourpick${COLOURS.includes(now) ? '' : ' on'}" title="Any colour"><input type="color" data-colourpick="1" value="${escapeHtml(now)}">🎨</label></div>`;
}

/** The room's picture: uploaded, or one of the Display module's (the user's call, 2026-11-28). */
function pictureFieldHtml(r) {
  return `<div class="dm-dg-pic">
    ${r.image ? `<img src="${escapeHtml(r.image)}" alt="">` : '<span class="dm-hint">No picture</span>'}
    <span class="dm-row">
      <button class="dm-btn small" data-act="pic-up">⬆ Upload</button>
      <button class="dm-btn small" data-act="pic-pick" title="One of the pictures uploaded in the Display module">🖼️ Select image</button>
      ${r.image ? '<button class="dm-btn small danger" data-act="pic-del">Remove</button>' : ''}
    </span></div>`;
}

/** Where the paths out of r lead, as buttons: a room on the same floor picks the first path, one on another floor (or a
 * path's dead end) is gone to. */
function waysHtml(d, r) {
  return routesFrom(d, r.id).map((w) => {
    const l = routeLink(w);
    const k = LINK_KINDS[l.kind] || LINK_KINDS.open;
    const at = w.to || w.end;
    const attr = w.to && w.to.floor === r.floor ? `data-sel-link="${escapeHtml(w.first.id)}"` : `data-sel-room="${escapeHtml(at.id)}"`;
    const dir = l.kind === 'oneway' ? (w.chain.find(c => c.l === l).from === l.a ? ' · out' : ' · in') : '';
    return `<button class="dm-dg-way" ${attr}>${k.icon || '↔'} <span>${w.to ? escapeHtml(w.to.name || '?') : '<em>Dead end</em>'}${at.floor !== r.floor ? ` <small>(${escapeHtml(floorName(d, at.floor))})</small>` : ''}</span><small>${escapeHtml(k.label)}${dir}</small></button>`;
  }).join('');
}

function roomPanel(d, r) {
  return `<div class="dm-dg-panel">
    <div class="dm-dg-ptitle">⬜ Room <button class="dm-btn small danger" data-act="room-del" title="Delete (Del)">🗑 Delete</button></div>
    ${field('Name', inp('name', r.name, 'The room\'s name'))}
    ${field('Kind', kindChips(ROOM_KINDS, r.kind, 'rkind'))}
    ${field('Colour', coloursHtml(r))}
    <div class="dm-dg-shape">
      ${Object.entries(SHAPES).map(([k, v]) => `<button type="button" data-shape="${k}" class="${r.shape === k ? 'on' : ''}">${v}</button>`).join('')}
      ${r.shape === 'tri' ? '<button type="button" data-act="turn" title="Turn it a quarter">↻ Turn</button>' : ''}
      <span class="dm-hint">${r.w} × ${r.h}</span>
    </div>
    ${field('Picture', pictureFieldHtml(r))}
    ${field('What they see', txt('description', r.description, 'Read out when they come in…', 3))}
    ${field('DM notes', txt('notes', r.notes, 'Only for you -- who\'s here, what\'s hidden…', 3))}

    <div class="dm-dg-ptitle">🔗 Ways out</div>
    <div class="dm-dg-ways">${waysHtml(d, r) || '<div class="dm-hint"><em>Not joined to anything -- drag its 🔗 dot onto another room, or anywhere for a path that ends there.</em></div>'}</div>
    <button class="dm-btn small dm-dg-stairsbtn" data-act="stairs" title="Join this room to a room on another floor">🪜 Add stairs…</button>

    <div class="dm-dg-ptitle">⚡ Triggers</div>
    <div class="dm-dg-trigs">${r.triggers.map(t => triggerHtml(d, t)).join('') || '<div class="dm-hint"><em>Nothing happens here yet.</em></div>'}</div>
    <button class="dm-btn small" data-act="trig-add">＋ Add a trigger</button>
  </div>`;
}

function nodePanel(d, n) {
  const own = linksOf(d, n.id);
  return `<div class="dm-dg-panel">
    <div class="dm-dg-ptitle">• A path's end <button class="dm-btn small danger" data-act="room-del" title="Delete (Del)">🗑 Delete</button></div>
    <div class="dm-hint">Drag it to move it, or onto a room to join the path there. Its 🔗 dot carries the path on.</div>
    ${own.length === 1 ? field('The path', kindChips(LINK_KINDS, own[0].kind, 'lkind'), escapeHtml((LINK_KINDS[own[0].kind] || LINK_KINDS.open).hint)) : ''}
    <div class="dm-dg-ptitle">🔗 Leads to</div>
    <div class="dm-dg-ways">${waysHtml(d, n)}</div>
    <button class="dm-btn small dm-dg-stairsbtn" data-act="stairs" title="The path goes up or down to another floor">🪜 Up or down a floor…</button>
  </div>`;
}

function triggerHtml(d, t) {
  return `<div class="dm-dg-trig" data-trig="${escapeHtml(t.id)}">
    <div class="dm-row">
      <select class="dm-select" data-tf="when">${Object.entries(WHEN).map(([k, v]) => `<option value="${k}" ${k === t.when ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <button class="dm-btn small danger" data-act="trig-del" title="Delete this trigger" style="flex:0 0 auto">🗑</button>
    </div>
    <textarea class="dm-input" data-tf="text" rows="2" placeholder="What happens -- the floor gives way, a Gengar shows up…">${escapeHtml(t.text || '')}</textarea>
    <details class="dm-dg-more" ${t.needs || t.cond || t.sets ? 'open' : ''}>
      <summary>Conditions &amp; switches</summary>
      <div class="dm-dg-cond">
        <span>Only if</span>
        <select class="dm-select" data-tf="needs">${switchOptions(d, t.needs, 'Always')}</select>
        <select class="dm-select" data-tf="needsOn" ${t.needs ? '' : 'hidden'}><option value="1" ${t.needsOn !== false ? 'selected' : ''}>is on</option><option value="0" ${t.needsOn === false ? 'selected' : ''}>is off</option></select>
      </div>
      <input class="dm-input" data-tf="cond" value="${escapeHtml(t.cond || '')}" placeholder="…and/or in your own words: someone has a Fire type" maxlength="160">
      <div class="dm-dg-cond">
        <span>Then</span>
        <select class="dm-select" data-tf="setsTo"><option value="1" ${t.setsTo !== false ? 'selected' : ''}>turn on</option><option value="0" ${t.setsTo === false ? 'selected' : ''}>turn off</option></select>
        <select class="dm-select" data-tf="sets">${switchOptions(d, t.sets, 'no switch')}</select>
      </div>
      ${d.switches.length ? '' : '<div class="dm-hint">No switches yet -- click the empty grid and add them under 🎚️ Switches.</div>'}
    </details>
    ${t.when !== 'enter' ? `<label class="dm-check"><input type="checkbox" data-tf="done" ${t.done ? 'checked' : ''}> It has happened</label>` : ''}
  </div>`;
}

const endName = r => (r?.node ? '• path end' : r?.name || '?');

function linkPanel(d, l) {
  const a = roomOf(d, l.a);
  const b = roomOf(d, l.b);
  const k = LINK_KINDS[l.kind] || LINK_KINDS.open;
  const canOpen = l.kind === 'locked' || l.kind === 'blocked';
  return `<div class="dm-dg-panel">
    <div class="dm-dg-ptitle">🔗 Path <button class="dm-btn small danger" data-act="link-del" title="Delete (Del)">🗑 Delete</button></div>
    <div class="dm-dg-ends">
      <button class="dm-dg-way" data-sel-room="${escapeHtml(a?.id || '')}">${escapeHtml(endName(a))}${a?.floor !== S.floor ? ` <small>(${escapeHtml(floorName(d, a?.floor))})</small>` : ''}</button>
      <span>${l.kind === 'oneway' ? '➜' : '⟷'}</span>
      <button class="dm-dg-way" data-sel-room="${escapeHtml(b?.id || '')}">${escapeHtml(endName(b))}${b?.floor !== S.floor ? ` <small>(${escapeHtml(floorName(d, b?.floor))})</small>` : ''}</button>
      ${l.kind === 'oneway' ? '<button class="dm-btn small" data-act="link-flip" title="Turn it around">⇄</button>' : ''}
    </div>
    ${field('Kind', kindChips(LINK_KINDS, l.kind, 'lkind'), escapeHtml(k.hint))}
    ${canOpen ? field('Opens when', `<select class="dm-select" data-f="needs">${switchOptions(d, l.needs, 'Only when you say so')}</select>`, d.switches.length ? 'Turn the switch on (here or in 🎲 Play) and it opens.' : 'Add a switch (click the empty grid → 🎚️ Switches) to open it with one.') : ''}
    ${field('Label', inp('label', l.label, 'Optional -- "Iron gate", "Crawlspace"…', 40))}
  </div>`;
}

function playPanel(d, room, link) {
  const party = roomOf(d, d.party);
  const show = room || party;
  const explored = d.explored.length;
  let html = `<div class="dm-dg-panel">
    <div class="dm-dg-progress"><span>🧭 ${explored} of ${realRooms(d).length} rooms explored</span><button class="dm-btn small" data-act="reset" title="Back to the start: nobody inside, nothing explored, triggers and switches reset">↺ Reset</button></div>`;
  if (!party) html += '<div class="dm-dg-callout">Double-click the room where the party comes in (or click it → 🚶 Move the party here).</div>';
  if (link && !room) {
    const a = roomOf(d, link.a);
    const b = roomOf(d, link.b);
    html += `<div class="dm-dg-ptitle">🔗 ${escapeHtml(endName(a))} ${link.kind === 'oneway' ? '➜' : '⟷'} ${escapeHtml(endName(b))}</div>
      <div class="dm-hint">${escapeHtml((LINK_KINDS[link.kind] || LINK_KINDS.open).label)}${link.label ? ` · ${escapeHtml(link.label)}` : ''}${link.needs ? ` · opens with ${escapeHtml(switchName(d, link.needs))} (${switchOn(d, link.needs) ? 'on' : 'off'})` : ''}</div>`;
  }
  if (show) {
    const isParty = show.id === d.party;
    const k = ROOM_KINDS[show.kind] || ROOM_KINDS.room;
    html += `<div class="dm-dg-ptitle">${isParty ? '🧑‍🤝‍🧑 The party is in' : '👀 Looking at'}</div>
      <div class="dm-dg-roomhead"><strong>${escapeHtml(show.name || 'Unnamed room')}</strong><small>${k.icon} ${escapeHtml(k.label)} · ${escapeHtml(floorName(d, show.floor))}${d.explored.includes(show.id) ? '' : ' · not explored'}</small></div>
      ${show.image ? `<img class="dm-dg-playpic" src="${escapeHtml(show.image)}" alt="">` : ''}
      ${isParty ? '' : `<button class="dm-btn primary wide" data-act="move" data-id="${escapeHtml(show.id)}">🚶 Move the party here</button>`}
      ${show.description ? `<div class="dm-dg-read"><small>What they see</small>${escapeHtml(show.description)}</div>` : ''}
      ${show.notes ? `<div class="dm-dg-notes"><small>DM notes</small>${escapeHtml(show.notes)}</div>` : ''}`;
    html += `<div class="dm-dg-ptitle">🔗 Ways ${isParty ? 'on from here' : 'out'}</div><div class="dm-dg-ways">${routesFrom(d, show.id).map((w) => {
      const l = routeLink(w);
      const kk = LINK_KINDS[l.kind] || LINK_KINDS.open;
      const label = w.chain.map(c => c.l.label).filter(Boolean).join(' · ');
      const at = w.to || w.end;
      const inner = `${kk.icon || '↔'} <span>${w.to ? escapeHtml(w.to.name || '?') : '<em>Dead end</em>'}${at.floor !== show.floor ? ` <small>(${escapeHtml(floorName(d, at.floor))})</small>` : ''}${label ? ` <small>· ${escapeHtml(label)}</small>` : ''}</span>`;
      if (!w.to) return `<div class="dm-dg-way dead">${inner}<small>leads nowhere</small></div>`;
      return `<button class="dm-dg-way ${w.ok ? 'ok' : 'no'}" data-act="move" data-id="${escapeHtml(w.to.id)}" title="${w.ok ? 'Move the party there' : 'They can\'t get through right now -- click to move them anyway'}">
        ${inner}<small>${w.ok ? (w.why || 'open') : `✖ ${escapeHtml(w.why)}`}</small></button>`;
    }).join('') || '<div class="dm-hint"><em>No way out!</em></div>'}</div>`;
    if (show.triggers.length) {
      html += `<div class="dm-dg-ptitle">⚡ Triggers</div><div class="dm-dg-trigs">${show.triggers.map((t) => {
        const met = conditionMet(d, t);
        const sum = triggerSummary(d, t);
        return `<div class="dm-dg-trig play ${t.done && t.when !== 'enter' ? 'done' : ''} ${met ? '' : 'waiting'}">
          <small>${escapeHtml(WHEN[t.when] || '')}${met ? '' : ' · waiting on a switch'}</small>
          <div>${escapeHtml(t.text || '(nothing written yet)')}</div>
          ${sum ? `<em>${escapeHtml(sum)}</em>` : ''}
          <div class="dm-row">${t.done && t.when !== 'enter'
            ? `<span class="dm-dg-donemark">✓ Happened</span><button class="dm-btn small" data-act="trig-undo" data-room="${escapeHtml(show.id)}" data-id="${escapeHtml(t.id)}">Not yet</button>`
            : `<button class="dm-btn small primary" data-act="trig-fire" data-room="${escapeHtml(show.id)}" data-id="${escapeHtml(t.id)}">⚡ It happens</button>`}</div>
        </div>`;
      }).join('')}</div>`;
    }
  }
  html += switchesHtml(d, false);
  return `${html}</div>`;
}

function wireInspector(box, d, room, link) {
  const target = room || link || d;
  box.oninput = (e) => {
    const el = e.target;
    if (el.dataset.f && el.tagName !== 'SELECT') {
      target[el.dataset.f] = el.value;
      changed({ list: target === d && el.dataset.f === 'name' });
    } else if (el.dataset.floorname) {
      const f = d.floors.find(x => x.id === el.dataset.floorname);
      if (f) { f.name = el.value; saveSoon(); renderFloors(); }
    } else if (el.dataset.switchname) {
      const s = d.switches.find(x => x.id === el.dataset.switchname);
      if (s) { s.name = el.value; saveSoon(); }
    } else if (el.dataset.tf === 'text' || el.dataset.tf === 'cond') {
      const t = trigOf(el);
      if (t) { t[el.dataset.tf] = el.value; saveSoon(); }
    } else if (el.dataset.colourpick && room) {
      room.color = el.value;
      saveSoon();
      renderMap();
    }
  };
  box.onchange = (e) => {
    const el = e.target;
    if (el.dataset.f && el.tagName === 'SELECT') {
      target[el.dataset.f] = el.value;
      changed({ list: true });
    } else if (el.dataset.colourpick && room) {
      room.color = el.value;
      changed({ insp: true });
    } else if (el.dataset.switch) {
      const s = d.switches.find(x => x.id === el.dataset.switch);
      if (s) { s.on = el.checked; changed({ insp: S.mode === 'play' }); }
    } else if (el.dataset.tf && (el.tagName === 'SELECT' || el.type === 'checkbox')) {
      const t = trigOf(el);
      if (!t) return;
      const k = el.dataset.tf;
      if (k === 'done') t.done = el.checked;
      else if (k === 'needsOn' || k === 'setsTo') t[k] = el.value === '1';
      else t[k] = el.value;
      if (k === 'needs') el.closest('.dm-dg-trig').querySelector('[data-tf="needsOn"]').hidden = !el.value;
      if (k === 'when') { t.done = false; renderInspector(); }
      changed();
    }
  };
  box.onclick = async (e) => {
    if (e.target.closest('[data-colourpick]')) { remember(); return; } // the colour picker opening: undoable
    const chip = e.target.closest('[data-rkind], [data-lkind], [data-shape], [data-colour]');
    if (chip) {
      remember();
      if (chip.dataset.rkind) room.kind = chip.dataset.rkind;
      else if (chip.dataset.shape) room.shape = chip.dataset.shape;
      else if (chip.dataset.colour) room.color = chip.dataset.colour;
      else (link || linksOf(d, room.id)[0]).kind = chip.dataset.lkind;
      changed({ insp: true });
      return;
    }
    const selLink = e.target.closest('[data-sel-link]');
    if (selLink) {
      const l = d.links.find(x => x.id === selLink.dataset.selLink);
      if (!l) return;
      S.sel = { type: 'link', id: l.id };
      renderMap(); renderInspector();
      return;
    }
    const selRoom = e.target.closest('[data-sel-room]');
    if (selRoom?.dataset.selRoom) {
      const o = roomOf(d, selRoom.dataset.selRoom);
      S.sel = { type: 'room', id: o.id };
      if (o.floor !== S.floor) showFloor(o.floor); else { renderMap(); renderInspector(); }
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const id = b.dataset.id;
    if (act === 'room-del' || act === 'link-del') deleteSelected();
    else if (act === 'turn') { remember(); room.turn = ((room.turn || 0) + 1) % 4; changed({ insp: true }); }
    else if (act === 'pic-up' || act === 'pic-pick') {
      const url = act === 'pic-up' ? await uploadPicture() : await pickBackground(d.locationId);
      if (!url || !roomOf(d, room.id)) return;
      remember();
      room.image = url;
      changed({ insp: true });
    } else if (act === 'pic-del') { remember(); room.image = ''; changed({ insp: true }); }
    else if (act === 'link-flip') { remember(); [link.a, link.b] = [link.b, link.a]; changed({ insp: true }); }
    else if (act === 'trig-add') {
      remember();
      room.triggers.push({ id: newId('tr'), when: 'first', text: '', needs: '', needsOn: true, cond: '', sets: '', setsTo: true, done: false });
      changed({ insp: true });
      box.querySelector('.dm-dg-trig:last-child [data-tf="text"]')?.focus();
    } else if (act === 'trig-del') {
      const t = trigOf(b);
      if (!t) return;
      remember();
      room.triggers = room.triggers.filter(x => x !== t);
      changed({ insp: true });
    } else if (act === 'switch-add') {
      remember();
      d.switches.push({ id: newId('sw'), name: '', on: false });
      renderInspector();
      saveSoon();
      [...box.querySelectorAll('[data-switchname]')].pop()?.focus();
    } else if (act === 'switch-del') {
      const s = d.switches.find(x => x.id === id);
      const used = d.links.some(l => l.needs === id) || d.rooms.some(r => r.triggers.some(t => t.needs === id || t.sets === id));
      if (used && !await showCombatConfirm(`"${s.name || 'This switch'}" is used by a path or a trigger. Delete it anyway?`, { title: 'Delete switch', yesLabel: 'Delete', noLabel: 'Cancel' })) return;
      remember();
      d.switches = d.switches.filter(x => x.id !== id);
      d.links.forEach((l) => { if (l.needs === id) l.needs = ''; });
      d.rooms.forEach(r => r.triggers.forEach((t) => { if (t.needs === id) t.needs = ''; if (t.sets === id) t.sets = ''; }));
      changed({ insp: true });
    } else if (act === 'stairs') {
      openStairsPicker(d, room);
    } else if (act === 'floor-add') {
      addFloorDialog(d);
    } else if (act === 'floor-up' || act === 'floor-down') {
      remember();
      const i = d.floors.findIndex(f => f.id === id);
      const j = act === 'floor-up' ? i + 1 : i - 1;
      [d.floors[i], d.floors[j]] = [d.floors[j], d.floors[i]];
      saveSoon(); renderFloors(); renderInspector(); renderMap();
    } else if (act === 'floor-del') {
      const f = d.floors.find(x => x.id === id);
      const n = d.rooms.filter(r => r.floor === id).length;
      if (!await showCombatConfirm(`Delete ${f.name || 'this floor'}${n ? ` and its ${n} room${n === 1 ? '' : 's'}` : ''}?`, { title: 'Delete floor', yesLabel: 'Delete', noLabel: 'Cancel' })) return;
      remember();
      const gone = new Set(d.rooms.filter(r => r.floor === id).map(r => r.id));
      d.floors = d.floors.filter(x => x.id !== id);
      d.rooms = d.rooms.filter(r => !gone.has(r.id));
      d.links = d.links.filter(l => !gone.has(l.a) && !gone.has(l.b));
      d.explored = d.explored.filter(x => !gone.has(x));
      if (gone.has(d.party)) d.party = '';
      if (S.floor === id) S.floor = d.floors[0].id;
      saveSoon();
      drawAll();
    } else if (act === 'dungeon-del') {
      if (!await showCombatConfirm(`Delete the dungeon "${d.name || 'Unnamed'}" with all its floors and rooms? This can't be undone.`, { title: 'Delete dungeon', yesLabel: 'Delete', noLabel: 'Cancel' })) return;
      _list.splice(_list.indexOf(d), 1);
      S.id = _list[0]?.id || null;
      S.sel = null;
      S.undo = [];
      saveSoon();
      drawAll();
    } else if (act === 'move') {
      if (id) moveParty(d, id);
    } else if (act === 'trig-fire' || act === 'trig-undo') {
      const t = roomOf(d, b.dataset.room)?.triggers.find(x => x.id === id);
      if (!t) return;
      if (act === 'trig-fire') fire(d, t);
      else { t.done = false; changed({ insp: true }); }
    } else if (act === 'reset') {
      if (!await showCombatConfirm('Start the dungeon over? Nobody inside, nothing explored, every trigger not happened yet and every switch off.', { title: 'Reset', yesLabel: 'Reset', noLabel: 'Cancel' })) return;
      d.party = '';
      d.explored = [];
      d.switches.forEach((s) => { s.on = false; });
      d.rooms.forEach(r => r.triggers.forEach((t) => { t.done = false; }));
      S.sel = null;
      changed({ insp: true });
      renderFloors();
    }
  };
  const trigOf = el => room?.triggers.find(t => t.id === el.closest('[data-trig]')?.dataset.trig);
}
