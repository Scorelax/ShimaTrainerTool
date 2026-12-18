// DM console -- map setup: the DM builds the battle map before setting up the battle (where the creatures are placed,
// creature-setup.js). The map is shown the way the table TV shows it (map-view.js), so what the DM builds here is
// exactly what the table sees.
//
// Tools: Objects (place a picture -- tree, rock, log... any object-*.png in the battle-images folder -- sized in squares,
// turned to any angle, with a height in feet for line of sight, and optionally marking its squares difficult or
// blocked), Terrain (paint difficult / blocked squares, which the battle enforces for creatures on the ground --
// routes_combat.py's _move_cost_ft / _move_token) and Eraser.
//
// Mid-battle (live mode, the user's ask 2026-10-15) the DM edits the running battle's map the same way, whoever's turn
// it is, and the Creatures tool moves, turns and lifts any creature without using its movement.
//
// After the first playtest (2026-10-16): an object can be hidden from the players until the DM reveals it, the Traps tool
// marks squares as a trap (hidden until revealed -- the DM is told when a creature walks onto one, battle-live.js), the
// Pictures card uploads an object or a background (saved as object-<name>.png / battle-<name>.<ext>) and deletes them,
// and the Creatures tool changes a creature's size on the map.
//
// Objects (the user's ask, 2026-10-15): press a square to place one there and, still holding, move the pointer around
// it to turn it -- it's placed on release. Click a placed object to edit it (the panel shows its settings, changes apply
// at once, arrows move it); press and hold a placed object to turn it the same way.
//
// Add to the map (the user's call, 2026-10-19): Objects and Items -- and on the adventure, Pokémon and NPCs -- are picked
// in a popup like a file explorer (picker.js: search, several at once, "Add hidden"), then placed one after another, a
// click each. An item goes on as an object showing the item's picture. Uploading the pictures moved to the Admin module.
//
// Later that day: the adventure's Pokemon and NPCs go on while it's still being prepared too (kept with its map,
// map-store.js's `creatures`), sizes have − / + buttons, and a placed object is moved with a click on it and then a
// click where it should go (or dragged there) -- held still for a moment, the pointer turns it.
//
// 2026-10-27 (the user's call): adding to the map and the tools at the top of the column, the map's settings below
// (shown upright on a wide screen: a column of their own right of the map); Horizontal / Vertical and the zoom over the
// map; the Eraser takes the adventure's Pokemon and NPCs off too; the adventure saves its map from its own bar
// (saveMapDialog) instead of a Saved maps card.
//
// 2026-11-11 (the user's call): Add to the map and the tools are one row -- Pokémon, Items, Objects, Terrain, Traps, Eraser.
// Map setup's Pokémon places who's in the next battle (from Encounter setup) -- before, they only showed on the map. The
// object being placed (or Items, being placed) clicked again lets go of it.
//
// 2026-11-13 (the user's call): Map setup is where a battle's map is made -- an encounter no longer has a map editor of
// its own. A map that came from the adventure ("Start encounter") shows where the players stood, faded (map-view.js).
import { CombatAPI, DmAPI } from '../api.js';
import { mapObjectHtml, objectScreenRect, objectCells, footprintCells, footprintForSize } from '../utils/battle-map-grid.js';
import { patchPortraitMedia } from '../utils/sprite-media.js';
import { showCombatAlert, showCombatConfirm } from '../utils/combat-alert.js';
import { escapeHtml, newId, toast, getSpecies, participantFromPokemon, participantFromTrainer, npcTrainerConfig, openDmModal, stepperHtml as sharedStepper } from './dm-common.js';
import { creatureSpotProblem } from './map-view.js';
import { openPicker } from './picker.js';
import * as setupStore from './setup-store.js';
import * as liveStore from './live-map-store.js';
import { visibleFraction, attachPan, injectMapZoomStyles } from '../utils/map-zoom.js';
import { pushTableMapView, boardRectOf, tableZoomButtonHtml, bindTableZoomButton } from './table-map-view.js';

const { emptySetup, TV_ASPECT } = setupStore;
// Map setup edits the setup (setup-store.js); `live` mode edits the running battle's map (live-map-store.js) -- the
// same editor, plus a Creatures tool, from the DM console's battle panel (battle-live.js's Edit map).
let _store = setupStore;
let _live = false;
const getSetup = () => _store.getSetup();
const updateSetup = (fn) => _store.updateSetup(fn);
const flushSetup = () => _store.flushSetup();
const onSetupChange = (fn) => _store.onSetupChange(fn);
import { mapStageHtml, mapUpright, setMapUpright, sizeStage, pointOn, screenStep, stageKey as drawnKey, keepSprites, PLACED_FACING, tokenScreenRect } from './map-view.js';

// Starting height (ft) for an object the DM places -- changeable before placing. Anything not listed starts at 5ft.
const DEFAULT_HEIGHTS = { tree: 30, rock: 5, bush: 5, log: 5 };

let _assets = null; // {objects: [{key, label, url}], backgrounds: [...]}
const _crops = new Map(); // object url -> Promise<[x0, y0, x1, y1]> (the picture's non-transparent part)
const _cropResolved = new Map(); // url -> crop, once worked out

const ed = {
  tool: 'objects',
  objectKey: '', objW: 1, objH: 1, objRot: 0, objMark: '', objHeight: 5, // the picture's own size, and its turn as seen on screen
  terrain: 'difficult',
  hover: null, // {col, row} under the pointer
  painting: false,
  selectedId: null, // the placed object being edited
  editCx: 0, editCy: 0, // its centre on screen, in squares -- kept while editing, so turning it back and forth doesn't creep
  gesture: null, // press-and-turn under way: {cx, cy, startRot, ref, editing, turned, pointerId}
  creatureId: null, // live mode's Creatures tool: the creature picked to move / turn / lift
  objHidden: false, // the next object placed (or the one being edited) is hidden from the players
  trapId: null, // the Traps tool's trap being drawn
  draftTrap: null, // a new trap with no squares yet -- it joins the map with its first square
  queue: [], // objects / items picked to place, the first one next: [{asset: {key, label, url}, hidden, item}]
  creatureQueue: [], // the adventure's Pokemon / NPCs picked to place: [{kind: 'pokemon' | 'npc', key, label, hidden, level, npc}]
  extraAssets: new Map(), // the items' pictures as object pictures, by key ('item:<name>')
  placingCreature: false,
  zoom: 1, // the map's size on screen, 1 = all of it in view (the user's call, 2026-10-27)
  hand: false, // the ✋ button: a drag moves the map instead of using the tool (the user's ask, 2026-12-02)
  pinch: null, // two fingers on the map: {d, z, x, y} at the start -- zooming and moving it, not using the tool
};

const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gigantic'];
const HOLD_MS = 350; // a press on a placed object held this long turns it (a shorter one is a click: pick up / put down)

/** The adventure being prepared: its Pokemon and NPCs are the map's own (the store's creatures), not a battle's. */
const prepCreatures = () => !_live && !!_opts.adventure;
/** Map setup's own map: the next battle's creatures (from Encounter setup) stand on it -- placed with the Pokémon tool
 * (the user's call, 2026-11-11). An encounter's own map (map-store.js) has nobody on it. */
const battleCreatures = () => !_live && !_opts.adventure && _store === setupStore;
const creaturesTool = () => _live || prepCreatures() || battleCreatures();
/** One of the DM's own creatures (a player's can be moved, but not hidden or taken off from here). */
const dmOwned = c => !_live || !c.owner || c.owner === 'DM';
/** The adventure's Duplicate (the user's call, 2026-12-02): the species of a wild Pokemon of the DM's on the map, or ''. */
const dupSpecies = c => (!_opts.adventure || !dmOwned(c) ? ''
  : _live ? (c.participant?.combatantType === 'pokemon' ? c.participant.speciesName || '' : '')
  : c.kind === 'pokemon' ? c.config?.species || c.participant?.speciesName || '' : '');

/** A number field with − and + buttons either side (dm-common.js's, the user's call, 2026-10-19). */
const stepperHtml = (id, value, opts = {}) => sharedStepper({ id, value, ...opts });

let _root = null;
let _onDone = null;
let _opts = {}; // renderMapEditor's options, kept for redrawing it
let _unsub = null;

/** The object / background lists read again next time (the Admin module uploaded or deleted one). */
export function forgetMapAssets() {
  _assets = null;
}

/** Loads the object / background lists once per page (they're files on the Pi). */
async function loadAssets() {
  if (!_assets) {
    const res = await DmAPI.mapAssets();
    _assets = res.data || { objects: [], backgrounds: [] };
    _assets.objects.forEach(o => cropFor(o.url));
  }
  return _assets;
}

/** The part of a picture that isn't transparent, as fractions [x0, y0, x1, y1] -- worked out once per picture. */
function cropFor(url) {
  if (!_crops.has(url)) {
    _crops.set(url, new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = 160, h = Math.max(1, Math.round(160 * img.naturalHeight / img.naturalWidth));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (data[(y * w + x) * 4 + 3] > 16) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
              if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
          }
        }
        resolve(x1 < 0 ? [0, 0, 1, 1] : [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h].map(v => Math.round(v * 1000) / 1000));
      };
      img.onerror = () => resolve([0, 0, 1, 1]);
      img.src = url;
    }).then(c => { _cropResolved.set(url, c); return c; }));
  }
  return _crops.get(url);
}

function cropNow(url) {
  cropFor(url);
  return _cropResolved.get(url) || [0, 0, 1, 1];
}

/** The object the Objects tool would place with its top-left corner (as seen) on board cell (col, row), or null if
 * it doesn't fit. Screen width = board rows, screen height = board cols; the TV adds a quarter turn, so the stored
 * turn is a quarter less than what the DM sees. */
function objectAt(m, col, row, id = null) {
  const asset = currentAsset();
  if (!asset) return null;
  // Its box as seen: the picture at the nearest quarter turn (any angle beyond that turns it about the box's centre).
  const [sw, sh] = screenBox();
  const w = sh, h = sw;
  const o = {
    id: id || newId('obj'), kind: asset.key, label: asset.label, url: asset.url,
    col, row: row - h + 1, w, h, rot: ((ed.objRot - 90) % 360 + 360) % 360, crop: cropNow(asset.url),
    height: ed.objHeight, ...(ed.objMark ? { markKind: ed.objMark } : {}), ...(ed.objHidden ? { hidden: true } : {}),
  };
  return o.row >= 0 && o.col + o.w <= m.cols && o.row + o.h <= m.rows ? o : null;
}

/** The picture the Objects tool uses: the chosen kind, or -- editing an object whose picture is no longer on the Pi --
 * that object's own. */
function currentAsset() {
  return _assets?.objects.find(o => o.key === ed.objectKey) || ed.extraAssets.get(ed.objectKey)
    || (ed.selectedId ? ed.editAsset : null) || null;
}

/** A placed object's box on screen, in squares: top-left (sx, sy) and size (sw, sh). */
function screenBoxOf(m, o) {
  return { sx: m.rows - o.row - (o.h || 1), sy: o.col, sw: o.h || 1, sh: o.w || 1 };
}

/** The object the tool's settings make, its box centred on screen point (cx, cy) (squares) -- null if it doesn't fit. */
function objectCentredAt(m, cx, cy, id = null) {
  const [sw, sh] = screenBox();
  const sx = Math.round(cx - sw / 2), sy = Math.round(cy - sh / 2);
  return objectAt(m, sy, m.rows - 1 - sx, id);
}

/** Puts `next` on the map -- in `old`'s place (same spot in the stacking order) when editing -- and moves the squares it
 * marks (difficult / blocked) along with it. */
function commitObject(next, old = null) {
  updateSetup(st => {
    const objs = st.map.objects || [];
    const at = old ? objs.findIndex(o => o.id === old.id) : -1;
    st.map.objects = at >= 0 ? objs.map((o, i) => (i === at ? next : o)) : [...objs, next];
    if (old) unmarkObject(st, old, next.id);
    if (next.markKind && !next.hidden) { // a hidden object's squares stay ordinary until it's revealed
      st.map.marks = st.map.marks || {};
      objectCells(next, st.map).forEach(p => { st.map.marks[`${p.col},${p.row}`] = next.markKind; });
    }
  });
}

/** Squares `gone` marked go back to normal unless another object (other than `exceptId`'s new self) still marks them. */
function unmarkObject(st, gone, exceptId = null) {
  if (!gone.markKind || gone.hidden) return;
  const kept = new Set((st.map.objects || []).filter(o => o.markKind === gone.markKind && o.id !== exceptId && !o.hidden)
    .flatMap(o => objectCells(o).map(p => `${p.col},${p.row}`)));
  objectCells(gone).forEach(p => {
    const k = `${p.col},${p.row}`;
    if (st.map.marks?.[k] === gone.markKind && !kept.has(k)) delete st.map.marks[k];
  });
}

function removeObject(hit) {
  updateSetup(st => {
    st.map.objects = (st.map.objects || []).filter(o => o.id !== hit.id);
    unmarkObject(st, hit);
  });
}

function topObjectAt(m, col, row) {
  return [...(m.objects || [])].reverse().find(o => objectCells(o).some(p => p.col === col && p.row === row)) || null;
}

/** Edit a placed object: the tool's settings become its own. */
function selectObject(o) {
  const m = getSetup().map;
  ed.selectedId = o.id;
  ed.editAsset = { key: o.kind, label: o.label, url: o.url };
  const known = _assets.objects.find(a => a.url === o.url) || _assets.objects.find(a => a.key === o.kind);
  ed.objectKey = known ? known.key : '';
  ed.objRot = (((o.rot || 0) + 90) % 360 + 360) % 360; // stored a quarter turn less than seen (objectAt)
  const sideways = Math.round(ed.objRot / 90) % 2;
  ed.objW = sideways ? (o.w || 1) : (o.h || 1);
  ed.objH = sideways ? (o.h || 1) : (o.w || 1);
  ed.objHeight = o.height ?? 0;
  ed.objMark = o.markKind || '';
  ed.objHidden = !!o.hidden;
  const b = screenBoxOf(m, o);
  ed.editCx = b.sx + b.sw / 2; ed.editCy = b.sy + b.sh / 2;
  renderToolPanel();
  renderGhost();
}

function deselectObject() {
  if (!ed.selectedId) return;
  ed.selectedId = null;
  ed.editAsset = null;
  ed.objectKey = '';
  renderToolPanel();
  renderGhost();
}

/** Objects picked on the left wait to be placed (the user's call, 2026-10-20: only then does a click put one down --
 * another of the same is picked on the left again). */
const placing = () => ed.queue.length > 0;

/** Esc: lets go of whatever is picked -- an object picked up, the objects / Pokemon / NPCs waiting to be placed, a creature,
 * a trap. */
function letGoOfEverything() {
  if (ed.gesture) return false;
  const had = !!(ed.selectedId || ed.queue.length || ed.creatureQueue.length || ed.creatureId || ed.trapId || ed.draftTrap);
  ed.selectedId = null; ed.editAsset = null; ed.objectKey = '';
  ed.queue = []; ed.creatureQueue = []; ed.creatureId = null;
  ed.trapId = null; ed.draftTrap = null;
  if (had) { renderToolPanel(); renderStage(); }
  return had;
}

function onEditorKey(e) {
  const wrap = document.getElementById('mapWrap');
  if (e.key !== 'Escape' || !wrap?.isConnected || !wrap.offsetParent) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '') && e.target.type !== 'checkbox') return;
  // a popup open on top closes by itself
  if (document.querySelector('.dm-modal-overlay') || [...document.querySelectorAll('.combat-alert-overlay')].some(o => o.style.display !== 'none')) return;
  if (letGoOfEverything()) e.preventDefault();
}

/** The object being edited, rebuilt from the tool's settings around its centre. False (and nothing changed) when it
 * wouldn't fit there -- the settings go back to the object's own. */
function applyEdit() {
  const m = getSetup().map;
  const old = (m.objects || []).find(o => o.id === ed.selectedId);
  if (!old) { deselectObject(); return false; }
  const next = objectCentredAt(m, ed.editCx, ed.editCy, old.id);
  if (!next) {
    toast("It doesn't fit there -- move it further in first.");
    selectObject(old);
    return false;
  }
  if (next.url === old.url) next.crop = old.crop;
  commitObject(next, old);
  return true;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/** `store`: another map than Map setup's (map-store.js -- an encounter's, the adventure's); `backLabel` / `title` name it. */
export async function renderMapEditor(root, { onDone, live = false, store = null, backLabel = null, title = null, adventure = false }) {
  // ...but a module that's put away never takes it from the one in use (2026-12-02: the Battle module's Map setup, left
  // open, drew itself again on every push of the running adventure and emptied the adventure's editor -- the screen went
  // blank on every object moved). It's drawn when it's shown again (dm-console.js's showModule -> route, editorShownIn).
  if (_root && _root !== root && document.body.contains(_root) && !_root.closest('[hidden]') && root.closest('[hidden]')) return;
  _opts = { onDone, live, store, backLabel, title, adventure };
  // One editor at a time: it finds its parts by id, so one still drawn somewhere else (another module, a hidden tab)
  // would be the one it changes. That one is emptied -- its owner draws it again when it's shown (editorShownIn).
  if (_root && _root !== root && document.body.contains(_root)) { _unsub?.(); _unsub = null; _root.innerHTML = ''; }
  const nextStore = store || (live ? liveStore : setupStore);
  if (root !== _root || nextStore !== _store) {
    // Another map: nothing of the last one's stays picked up, half-drawn or waiting to be placed (an object picked up on
    // the adventure's map showed as "Editing" on the battle's, where it isn't)
    Object.assign(ed, { selectedId: null, creatureId: null, trapId: null, draftTrap: null, gesture: null, pinch: null, queue: [], creatureQueue: [], placingCreature: false });
  }
  _root = root;
  _onDone = onDone;
  _live = live;
  _store = nextStore;
  if (!creaturesTool() && ed.tool === 'creatures') ed.tool = 'objects';
  if (!live && !adventure) ed.creatureQueue = [];
  root.innerHTML = '<div class="dm-loading">Loading the map tools…</div>';
  try {
    await loadAssets();
  } catch (err) {
    root.innerHTML = `<div class="dm-loading">Couldn't load the map pictures: ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (!ed.queue.length && !ed.selectedId) ed.objectKey = '';
  ed.zoom = 1;
  const m = getSetup().map;

  // What's used all the time first -- adding to the map and the tools -- the map's own settings below (the user's call,
  // 2026-10-27). Shown upright on a wide screen, the settings get a column of their own right of the map (dm-console.css).
  root.innerHTML = `
    <div class="dm-editor dm-map-editor">
      <aside class="dm-editor-tools">
        <div class="dm-editor-group dm-editor-work">
          <div class="dm-editor-head">
            ${adventure ? '' : `<button class="dm-btn small" id="mapBack">${escapeHtml(backLabel || (_live ? '← Battle' : '← Map setup'))}</button>`}
            <h2>${escapeHtml(title || (_live ? 'Battle map' : 'Map'))}</h2>
            ${adventure ? (_live ? '' : '<span class="dm-hint dm-editor-autosave" title="Every change is kept at once -- there\'s nothing to save">Saved automatically</span>')
              : '<button class="dm-btn primary small" id="mapDone">✓ Done</button>'}
          </div>
          ${_live && !adventure ? '<div class="dm-hint dm-live-note">The battle\'s map -- every change shows on the players\' screens and the table at once.</div>' : ''}

          <div class="dm-card">
            <div class="dm-card-title">Add to the map</div>
            <div class="dm-tool-tabs dm-tool-tabs-3" id="mapTools">
              ${battleCreatures() ? '<button data-tool="creatures" title="Who\'s in the next battle (from Encounter setup) -- place, move, turn or take them off">🐾 Pokémon</button>' : ''}
              ${adventure ? `<button data-add="pokemon">🐾 Pokémon</button>
              <button data-add="npc">👤 NPCs</button>` : ''}
              ${_live || adventure ? '<button data-tool="creatures">🧍 Creatures</button>' : ''}
              <button data-add="item">🎒 Items</button>
              <button data-tool="objects">🌲 Objects</button>
              <button data-tool="terrain">🟫 Terrain</button>
              <button data-tool="traps">🪤 Traps</button>
              <button data-tool="erase">🧽 Eraser</button>
            </div>
            ${adventure && !_live ? '<div class="dm-hint" style="margin:-0.35rem 0 0.6rem">Pokémon and NPCs wait on the map -- the players see them once the map is opened to them (hidden ones only when you show them).</div>' : ''}
            <div id="mapToolPanel"></div>
          </div>
        </div>

        <div class="dm-editor-group dm-editor-settings">
          <div class="dm-editor-clear">
            <button class="dm-btn small" id="mapClearObjects" title="Take every object off the map">🧹 Clear objects</button>
            <button class="dm-btn small" id="mapClearMarks" title="Make every difficult / blocked square normal ground again">🧹 Clear terrain</button>
          </div>

          <div class="dm-card">
            <div class="dm-card-title">Size</div>
            <div class="dm-row dm-map-sizes">
              <div class="dm-field"><label for="mapAcross">Squares across</label><input class="dm-input" id="mapAcross" type="number" min="1" max="60" value="${m.rows}"></div>
              <div class="dm-field"><label for="mapDown">Squares down</label><input class="dm-input" id="mapDown" type="number" min="1" max="60" value="${m.cols}"></div>
            </div>
            <label class="dm-check"><input type="checkbox" id="mapLock" ${m.lockRatio ? 'checked' : ''}>
              <span>Keep the table screen's shape <small>Squares stay square on the table screen. Untick to make any shape.</small></span></label>
            <button class="dm-btn wide" id="mapApplySize">Apply size</button>
          </div>

          <div class="dm-card">
            <div class="dm-card-title">Background</div>
            <select class="dm-select" id="mapBackground">
              <option value="">No background</option>
              ${_assets.backgrounds.map(b => `<option value="${escapeHtml(b.url)}" ${b.url === m.background ? 'selected' : ''}>${escapeHtml(b.label)}</option>`).join('')}
            </select>
          </div>

          ${_live || adventure ? '' : `<div class="dm-card">
            <div class="dm-card-title">Saved maps</div>
            <div class="dm-row dm-map-saverow">
              <input class="dm-input" id="mapSaveName" placeholder="Name this map…" maxlength="60" autocomplete="off">
              <button class="dm-btn" id="mapSave">💾 Save</button>
            </div>
            <div class="dm-saved-maps" id="mapSavedList"><div class="dm-hint">Loading…</div></div>
          </div>`}
        </div>
      </aside>
      <section class="dm-editor-canvas">
        <div class="dm-map-viewbar">
          <div class="dm-editor-hint" id="mapHint"></div>
          <div class="dm-map-turnpick" id="mapTurnPick" role="group" aria-label="How the map is shown on this screen"
            title="Only how the map is shown here -- the table screen shows it the same either way">
            <button class="dm-btn small" data-map-turn="0">▭ Horizontal</button>
            <button class="dm-btn small" data-map-turn="1">▯ Vertical</button>
          </div>
          <div class="dm-map-zoom" id="mapZoom" role="group" aria-label="Zoom" title="Zoom -- or Ctrl + the mouse wheel, or two fingers. Move the map: drag it with the right mouse button, or hold Space and drag (or the wheel, the middle button, two fingers).">
            <button class="dm-btn small" data-mapzoom="hand" aria-label="Move the map" title="✋ Move the map: drag it with one finger or the mouse -- the tools wait while this is on. (Or drag with the right mouse button, or hold Space and drag.)">✋</button>
            <button class="dm-btn small" data-mapzoom="out" aria-label="Zoom out">−</button>
            <button class="dm-btn small dm-map-zoom-pct" data-mapzoom="fit" title="The whole map">Fit</button>
            <button class="dm-btn small" data-mapzoom="in" aria-label="Zoom in">+</button>
            ${live ? tableZoomButtonHtml() : ''}
          </div>
        </div>
        <div class="dm-map-wrap" id="mapWrap"></div>
        <div class="dm-map-legend">
          <span><i class="mark-difficult"></i>Difficult terrain -- double movement on the ground</span>
          <span><i class="mark-blocked"></i>Blocked -- can't be walked through or stood on</span>
          <span>Flying and floating (Levitate) creatures aren't affected by either.</span>
        </div>
      </section>
    </div>`;

  wireStatic();
  renderToolPanel();
  renderStage();
  if (!_live) renderSavedMaps();
  _unsub?.();
  _unsub = onSetupChange(() => {
    if (!document.body.contains(_root)) return;
    // A running adventure's every push lands here (a player's move, a log line, a setting): the map is only drawn
    // again when something on it changed
    if (stageKey() === document.getElementById('mapWrap')?._stageKey) return;
    renderStage();
    // The square counts on the Traps panel follow too -- unless the DM is typing in it (a redraw would lose the text).
    const typing = document.activeElement?.closest?.('#mapToolPanel');
    if ((creaturesTool() && ed.tool === 'creatures' && !typing) || (ed.tool === 'traps' && !typing)) renderToolPanel();
  });
}

// ---------------------------------------------------------------------------
// Saved maps: the map alone -- size, background, objects, difficult / blocked squares and its terrain -- kept on the Pi
// (dm_state 'saved-maps') to use again later. Never the creatures (or the weather, which is the day's, not the map's).
// Shape: [{ id, name, savedAt, map: {cols, rows, lockRatio, background, objects, marks, terrain} }], newest first.
// ---------------------------------------------------------------------------

const SAVED_KEYS = ['cols', 'rows', 'lockRatio', 'background', 'objects', 'marks', 'terrain'];
let _savedMaps = null;

async function loadSavedMaps() {
  if (!_savedMaps) _savedMaps = (await DmAPI.getState('saved-maps').catch(() => null)) || [];
  return _savedMaps;
}

async function renderSavedMaps() {
  const box = document.getElementById('mapSavedList');
  if (!box) return;
  const list = await loadSavedMaps();
  box.innerHTML = list.length ? list.map(sm => `
    <div class="dm-saved-map" data-map="${escapeHtml(sm.id)}">
      <div class="dm-saved-map-preview">${mapStageHtml({ map: sm.map, creatures: [] }, { preview: true })}</div>
      <div class="dm-saved-map-main">
        <strong title="${escapeHtml(sm.name)}">${escapeHtml(sm.name)}</strong>
        <small>${sm.map.rows} × ${sm.map.cols} · ${(sm.map.objects || []).length} object${(sm.map.objects || []).length === 1 ? '' : 's'}</small>
        <span class="dm-saved-map-btns">
          <button class="dm-btn small" data-load-map="${escapeHtml(sm.id)}">Load</button>
          <button class="dm-btn small danger" data-delete-map="${escapeHtml(sm.id)}" title="Delete this saved map">🗑</button>
        </span>
      </div>
    </div>`).join('') : '<div class="dm-hint">No saved maps yet.</div>';
}

async function saveCurrentMap() {
  const input = document.getElementById('mapSaveName');
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  if (await storeSavedMap(name, getSetup().map)) input.value = '';
}

/** Keeps map `m` as the saved map `name` -- one of the same name replaced (after asking, unless `ask` is false). True
 * once it's saved. */
async function storeSavedMap(name, m, { ask = true } = {}) {
  const list = await loadSavedMaps();
  const same = list.find(sm => sm.name.toLowerCase() === name.toLowerCase());
  if (same && ask && !await showCombatConfirm(`There's already a saved map called "${same.name}". Replace it with this one?`, { title: 'Save map', yesLabel: 'Replace', noLabel: 'Cancel' })) return false;
  const entry = {
    id: same?.id || newId('map'), name, savedAt: new Date().toISOString(),
    map: JSON.parse(JSON.stringify(Object.fromEntries(SAVED_KEYS.map(k => [k, m[k]])))),
  };
  const next = [entry, ...list.filter(sm => sm !== same)];
  try {
    await DmAPI.saveState('saved-maps', next);
    _savedMaps = next;
    toast(`Saved "${name}"`);
    renderSavedMaps();
    return true;
  } catch (err) {
    showCombatAlert(err.message, { title: "Couldn't save the map" });
    return false;
  }
}

/** "💾 Save map…" on the adventure's bar, beside Load a map (the user's call, 2026-10-27): `map` kept under a name, the
 * saved maps listed -- one picked to save over it, or deleted (a second press, since a confirm would open under this). */
export async function saveMapDialog(map) {
  if (!map?.cols) { showCombatAlert('Make the map first.', { title: 'Save map' }); return; }
  await loadSavedMaps();
  let typed = '';
  const rows = () => (_savedMaps.length ? _savedMaps.map(sm => `
    <div class="dm-saved-map">
      <div class="dm-saved-map-preview">${mapStageHtml({ map: sm.map, creatures: [] }, { preview: true })}</div>
      <div class="dm-saved-map-main">
        <strong title="${escapeHtml(sm.name)}">${escapeHtml(sm.name)}</strong>
        <small>${sm.map.rows} × ${sm.map.cols} · ${(sm.map.objects || []).length} object${(sm.map.objects || []).length === 1 ? '' : 's'}</small>
        <span class="dm-saved-map-btns">
          <button class="dm-btn small" data-over="${escapeHtml(sm.id)}" title="Save this map in its place">Save over it</button>
          <button class="dm-btn small danger" data-del="${escapeHtml(sm.id)}" title="Delete this saved map">🗑</button>
        </span>
      </div>
    </div>`).join('') : '<div class="dm-hint">No saved maps yet.</div>');
  const answer = await openDmModal({
    title: '💾 Save map',
    html: `<div class="dm-field"><label for="smName">Its name</label>
        <input class="dm-input" id="smName" placeholder="Name this map…" maxlength="60" autocomplete="off"></div>
      <div class="dm-hint" style="margin:0.3rem 0 0.7rem">The map alone -- its size, background, objects and terrain -- to load again later (here, or in Map setup and the encounters). The Pokémon and NPCs on it aren't kept.</div>
      <div class="dm-saved-maps" id="smList">${rows()}</div>`,
    buttons: [{ label: 'Cancel', value: null }, { label: '💾 Save', kind: 'primary', value: 'save' }],
    onOpen: (body, close) => {
      const input = body.querySelector('#smName');
      input.focus();
      input.addEventListener('input', () => { typed = input.value; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close('save'); });
      const box = body.querySelector('#smList');
      box.addEventListener('click', async (e) => {
        const over = e.target.closest('[data-over]');
        if (over) { typed = _savedMaps.find(sm => sm.id === over.dataset.over)?.name || typed; close('over'); return; }
        const del = e.target.closest('[data-del]');
        if (!del) return;
        if (!del.classList.contains('armed')) { del.classList.add('armed'); del.textContent = 'Delete?'; return; }
        const next = _savedMaps.filter(sm => sm.id !== del.dataset.del);
        try {
          await DmAPI.saveState('saved-maps', next);
          _savedMaps = next;
          box.innerHTML = rows();
        } catch (err) {
          toast(`Couldn't delete it: ${err.message}`);
        }
      });
    },
  });
  const name = String(typed).trim();
  if (!answer) return;
  if (!name) { toast('Give the map a name to save it.'); return; }
  await storeSavedMap(name, map, { ask: answer !== 'over' }); // (one picked to save over: no need to ask again)
}

/** Puts a saved map in place of the current one. Creatures already placed keep their spot when it's still on the map
 * and not blocked; the others are unplaced (they stay in the battle). */
async function loadSavedMap(id) {
  const sm = (await loadSavedMaps()).find(x => x.id === id);
  if (!sm) return;
  const s = getSetup();
  const hasMap = (s.map.objects || []).length || Object.keys(s.map.marks || {}).length;
  const placed = s.creatures.filter(c => c.position).length;
  if ((hasMap || placed) && !await showCombatConfirm(`Load "${sm.name}"? It replaces the map you have now${placed ? ' -- creatures placed on it keep their spot only where that square is still there and open' : ''}.`, { title: 'Load map', yesLabel: 'Load', noLabel: 'Cancel' })) return;
  const loaded = JSON.parse(JSON.stringify(sm.map));
  updateSetup((st) => {
    st.map = { ...emptySetup().map, ...loaded, weather: st.map.weather, ready: st.map.ready };
    st.creatures.forEach((c) => {
      if (!c.position) return;
      const { col, row } = c.position;
      const fits = col >= 0 && col < st.map.cols && row >= 0 && row < st.map.rows && st.map.marks?.[`${col},${row}`] !== 'blocked';
      if (!fits) c.position = null;
    });
    if (st.players) st.players = []; // where the players stood was on the old map
  });
  toast(`Loaded "${sm.name}"`);
  renderMapEditor(_root, _opts); // the size and background fields show the loaded map
}

async function deleteSavedMap(id) {
  const list = await loadSavedMaps();
  const sm = list.find(x => x.id === id);
  if (!sm || !await showCombatConfirm(`Delete the saved map "${sm.name}"? The map you're working on stays.`, { title: 'Delete saved map', yesLabel: 'Delete', noLabel: 'Cancel' })) return;
  const next = list.filter(x => x !== sm);
  try {
    await DmAPI.saveState('saved-maps', next);
    _savedMaps = next;
    renderSavedMaps();
  } catch (err) {
    showCombatAlert(err.message, { title: "Couldn't delete the map" });
  }
}

function selectObjectKind(key) {
  ed.objectKey = key;
  if (!ed.selectedId) ed.objHeight = DEFAULT_HEIGHTS[key] ?? 5; // an edited object keeps its own height
}

function wireStatic() {
  // Horizontal / Vertical: the map turned at once (map-view.js's mapUpright)
  document.getElementById('mapTurnPick')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-map-turn]');
    if (!b || (b.dataset.mapTurn === '1') === mapUpright()) return;
    setMapUpright(b.dataset.mapTurn === '1');
    renderStage();
  });
  wireZoom(document.getElementById('mapWrap'));
  {
    const across = document.getElementById('mapAcross');
    const down = document.getElementById('mapDown');
    const lock = document.getElementById('mapLock');
    across.addEventListener('input', () => {
      if (lock.checked && Number(across.value) > 0) down.value = Math.max(1, Math.round(Number(across.value) / TV_ASPECT));
    });
    down.addEventListener('input', () => {
      if (lock.checked && Number(down.value) > 0) across.value = Math.max(1, Math.round(Number(down.value) * TV_ASPECT));
    });
    lock.addEventListener('change', () => updateSetup(s => { s.map.lockRatio = lock.checked; }));
    document.getElementById('mapApplySize').addEventListener('click', () => applySize(Number(across.value), Number(down.value)));
  }
  document.getElementById('mapBackground').addEventListener('change', (e) => updateSetup(s => { s.map.background = e.target.value; }));
  // One row (the user's call, 2026-11-11): Items -- and the adventure's Pokemon / NPCs -- open their picker, the rest are tools
  document.getElementById('mapTools').addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    if (add) {
      // lit (being placed): a second click lets go of what's waiting instead
      if (add.classList.contains('active')) {
        if (add.dataset.add === 'item') stopPlacing();
        else { ed.creatureQueue = []; renderToolPanel(); }
        return;
      }
      addToMap(add.dataset.add);
      return;
    }
    const b = e.target.closest('[data-tool]');
    if (!b) return;
    ed.tool = b.dataset.tool;
    if (ed.tool !== 'objects') { ed.selectedId = null; ed.editAsset = null; ed.queue = []; ed.objectKey = ''; }
    if (ed.tool !== 'creatures') { ed.creatureId = null; ed.creatureQueue = []; }
    if (ed.tool !== 'traps') { ed.trapId = null; ed.draftTrap = null; }
    renderToolPanel();
    renderStage();
  });
  document.getElementById('mapBack')?.addEventListener('click', () => leave());
  document.getElementById('mapSave')?.addEventListener('click', saveCurrentMap);
  document.getElementById('mapSaveName')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCurrentMap(); });
  document.getElementById('mapSavedList')?.addEventListener('click', (e) => {
    const load = e.target.closest('[data-load-map]');
    if (load) { loadSavedMap(load.dataset.loadMap); return; }
    const del = e.target.closest('[data-delete-map]');
    if (del) deleteSavedMap(del.dataset.deleteMap);
  });
  document.getElementById('mapDone')?.addEventListener('click', () => {
    if (!_live) updateSetup(s => { s.map.ready = true; });
    leave();
  });
  document.getElementById('mapClearObjects').addEventListener('click', async () => {
    if (!(getSetup().map.objects || []).length) return;
    if (await showCombatConfirm('Remove every object from the map?', { title: 'Clear objects', yesLabel: 'Clear', noLabel: 'Cancel' })) {
      updateSetup(s => { s.map.objects = []; });
    }
  });
  document.getElementById('mapClearMarks').addEventListener('click', async () => {
    if (!Object.keys(getSetup().map.marks || {}).length) return;
    if (await showCombatConfirm('Remove every difficult / blocked square?', { title: 'Clear terrain', yesLabel: 'Clear', noLabel: 'Cancel' })) {
      updateSetup(s => { s.map.marks = {}; });
    }
  });
  if (!wireStatic.mouseUpBound) {
    document.addEventListener('pointerup', () => { ed.painting = false; });
    document.addEventListener('pointercancel', () => { ed.painting = false; });
    document.addEventListener('keydown', onEditorKey);
    wireStatic.mouseUpBound = true;
  }
}

async function leave() {
  _unsub?.();
  _unsub = null;
  try { await flushSetup(); } catch (err) { showCombatAlert(err.message, { title: "Couldn't save the map" }); }
  _onDone?.();
}

/** New size. Things keep their place as seen from the top-left corner -- growing the map adds squares at the right
 * and bottom (the board's rows run right-to-left on this screen, so everything shifts along with them). Anything
 * that no longer fits is dropped, after asking. The running map (live: the adventure's, or a battle's Edit map -- the
 * user's call, 2026-12-02) is resized on the Pi the same way (DmAPI.resizeBoard); a creature on it is never dropped --
 * it has to be moved first. */
async function applySize(across, down) {
  if (!(across >= 1 && across <= 60 && down >= 1 && down <= 60)) {
    showCombatAlert('Use between 1 and 60 squares each way.', { title: 'Map size' });
    return;
  }
  const s = getSetup();
  const m = s.map;
  const shift = across - m.rows; // keeps the screen-left edge where it is
  const fitsObj = o => o.col >= 0 && o.row + shift >= 0 && o.col + o.w <= down && o.row + shift + o.h <= across;
  const markKeys = Object.keys(m.marks || {});
  const fitsCell = (c, r) => c >= 0 && c < down && r + shift >= 0 && r + shift < across;
  const lostObjects = (m.objects || []).filter(o => !fitsObj(o)).length;
  const lostMarks = markKeys.filter(k => { const [c, r] = k.split(',').map(Number); return !fitsCell(c, r); }).length;
  if (_live) {
    // the whole footprint: a Large one's squares reach up and right of where it stands
    const stuck = s.creatures.filter((c) => {
      const n = footprintForSize(c.participant?.size);
      const p = c.position;
      return p && !(p.col >= 0 && p.col + n <= down && p.row - n + 1 + shift >= 0 && p.row + shift < across);
    });
    if (stuck.length) {
      showCombatAlert(`${stuck.map(c => c.name).join(', ')} would be off the smaller map -- move ${stuck.length > 1 ? 'them' : 'it'} first.`, { title: 'Map size' });
      return;
    }
    const lostTraps = (m.traps || []).filter(t => (t.cells || []).every((k) => { const [c, r] = k.split(',').map(Number); return !fitsCell(c, r); })).length;
    if (lostObjects || lostMarks || lostTraps) {
      const parts = [lostObjects && `${lostObjects} object(s)`, lostMarks && `${lostMarks} marked square(s)`, lostTraps && `${lostTraps} trap(s)`].filter(Boolean);
      if (!await showCombatConfirm(`The smaller map loses ${parts.join(', ')}. Go ahead?`, { title: 'Map size', yesLabel: 'Resize', noLabel: 'Cancel' })) return;
    }
    try {
      await flushSetup(); // (an edit still on its way goes up first, on the old size)
      await DmAPI.resizeBoard(across, down);
    } catch (err) {
      showCombatAlert(err.message, { title: 'Map size' });
    }
    return;
  }
  const lostCreatures = s.creatures.filter(c => c.position && !fitsCell(c.position.col, c.position.row)).length;
  if (lostObjects || lostMarks || lostCreatures) {
    const parts = [lostObjects && `${lostObjects} object(s)`, lostMarks && `${lostMarks} marked square(s)`, lostCreatures && `${lostCreatures} placed creature(s)`].filter(Boolean);
    if (!await showCombatConfirm(`The smaller map loses ${parts.join(', ')}. Go ahead?`, { title: 'Map size', yesLabel: 'Resize', noLabel: 'Cancel' })) return;
  }
  updateSetup(st => {
    const mm = st.map;
    mm.objects = (mm.objects || []).filter(fitsObj).map(o => ({ ...o, row: o.row + shift }));
    const marks = {};
    markKeys.forEach(k => { const [c, r] = k.split(',').map(Number); if (fitsCell(c, r)) marks[`${c},${r + shift}`] = mm.marks[k]; });
    mm.marks = marks;
    st.creatures.forEach(c => {
      if (!c.position) return;
      c.position = fitsCell(c.position.col, c.position.row) ? { ...c.position, row: c.position.row + shift } : null;
    });
    mm.rows = across;
    mm.cols = down;
  });
}

// The Objects tool's quick list under Pick objects… (the user's call, 2026-10-27): every object picture in a scrolling
// list, sorted as the DM likes -- a click and it's being placed, like one picked in the popup.
const OBJECT_SORTS = { az: 'A → Z', za: 'Z → A', recent: 'Recently used', map: 'On this map first' };

function objectSort() {
  try { const s = localStorage.getItem('dm-object-sort'); return OBJECT_SORTS[s] ? s : 'az'; } catch { return 'az'; }
}

function recentObjects() {
  try { return JSON.parse(localStorage.getItem('dm-recent-objects') || '[]'); } catch { return []; }
}

function rememberObjectUsed(key) {
  if (!key) return;
  try { localStorage.setItem('dm-recent-objects', JSON.stringify([key, ...recentObjects().filter(k => k !== key)].slice(0, 50))); } catch { /* only remembered where it can be */ }
}

function sortedObjects(sort) {
  const byName = (a, b) => a.label.localeCompare(b.label);
  const list = [..._assets.objects].sort(byName);
  if (sort === 'za') return list.reverse();
  if (sort === 'recent') {
    const recent = recentObjects();
    const at = k => (recent.includes(k) ? recent.indexOf(k) : Infinity);
    return list.sort((a, b) => at(a.key) - at(b.key) || byName(a, b));
  }
  if (sort === 'map') {
    const count = {};
    (getSetup().map.objects || []).forEach((o) => { count[o.url] = (count[o.url] || 0) + 1; });
    return list.sort((a, b) => (count[b.url] || 0) - (count[a.url] || 0) || byName(a, b));
  }
  return list;
}

function quickObjectsHtml() {
  if (!_assets.objects.length) return '';
  const sort = objectSort();
  const now = placing() ? ed.objectKey : '';
  return `
      <div class="dm-obj-quick-head">
        <span>All objects</span>
        <select class="dm-select" id="objSort" title="Sort the list">
          ${Object.entries(OBJECT_SORTS).map(([k, l]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="dm-obj-quick" id="objQuick">
        ${sortedObjects(sort).map(o => `<button type="button" class="dm-obj-quick-item${o.key === now ? ' active' : ''}" data-quick-obj="${escapeHtml(o.key)}" title="Place ${escapeHtml(o.label)}">
          <img src="${escapeHtml(o.url)}" alt="" loading="lazy"><span>${escapeHtml(o.label)}</span></button>`).join('')}
      </div>`;
}

/** The row's button for what's being done lit: Items while items are being placed, the adventure's Pokémon / NPCs while
 * theirs are, else the tool's own. */
function markActiveTool() {
  const items = ed.tool === 'objects' && !!ed.queue[0]?.item;
  const adding = ed.tool === 'creatures' ? ed.creatureQueue[0]?.kind : null;
  document.querySelectorAll('#mapTools button').forEach((b) => {
    const on = b.dataset.tool ? b.dataset.tool === ed.tool && !items && !adding
      : b.dataset.add === 'item' ? items : !!adding && b.dataset.add === adding;
    b.classList.toggle('active', on);
  });
}

function renderToolPanel() {
  markActiveTool();
  const panel = document.getElementById('mapToolPanel');
  const hint = document.getElementById('mapHint');
  if (ed.tool === 'creatures' && battleCreatures()) {
    renderBattleCreaturePanel(panel, hint);
  } else if (ed.tool === 'objects') {
    const asset = currentAsset();
    const editing = !!ed.selectedId;
    const missing = editing && !ed.objectKey; // its picture is no longer on the Pi
    const settings = editing || placing();
    const quickScroll = document.getElementById('objQuick')?.scrollTop || 0; // (drawn again on every change -- kept where it was)
    panel.innerHTML = _assets.objects.length || editing ? `
      ${editing ? `<div class="dm-edit-head"><b>Editing: ${escapeHtml(asset?.label || 'object')}</b><small>Changes apply at once.</small></div>` : ''}
      <div class="dm-object-pick">
        <div class="dm-object-preview">${asset && settings ? `<img src="${escapeHtml(asset.url)}" alt="" style="transform:rotate(${ed.objRot}deg)">` : ''}</div>
        <div><b>${escapeHtml(missing ? `${asset?.label || '?'} (no longer on the Pi)` : settings ? asset?.label || '' : 'Nothing picked')}</b>
          <button class="dm-btn small" id="objPick">${editing ? '↺ Another picture…' : '🌲 Pick objects…'}</button></div>
      </div>
      ${editing ? '' : quickObjectsHtml()}
      ${settings ? `
      <div class="dm-row">
        <div class="dm-field"><label for="objW">Width (squares)</label>${stepperHtml('objW', ed.objW, { min: 1, max: 20 })}</div>
        <div class="dm-field"><label for="objH">Height (squares)</label>${stepperHtml('objH', ed.objH, { min: 1, max: 20 })}</div>
      </div>
      <div class="dm-row">
        <div class="dm-field"><label for="objTall">How tall (ft)</label>${stepperHtml('objTall', ed.objHeight, { min: 0, max: 500, step: 5 })}</div>
        <div class="dm-field"><label>Turn <span id="objRotLabel">${ed.objRot}°</span></label>
          <div class="dm-row"><button class="dm-btn" id="objRotL" title="Turn left 15°">⟲</button><button class="dm-btn" id="objRotR" title="Turn right 15°">⟳</button></div>
        </div>
      </div>
      <div class="dm-field"><label for="objMark">Its squares are also</label>
        <select class="dm-select" id="objMark">
          <option value="" ${!ed.objMark ? 'selected' : ''}>Just a picture</option>
          <option value="difficult" ${ed.objMark === 'difficult' ? 'selected' : ''}>Difficult terrain</option>
          <option value="blocked" ${ed.objMark === 'blocked' ? 'selected' : ''}>Blocked</option>
        </select>
      </div>
      <label class="dm-check" title="Only you see it (see-through) -- its squares aren't difficult / blocked meanwhile"><input type="checkbox" id="objHidden" ${ed.objHidden ? 'checked' : ''}>
        <span>🙈 Hidden from the players</span></label>` : ''}
      ${editing ? `
      <div class="dm-field"><label>Move it a square</label>
        <div class="dm-row dm-obj-move">
          <button class="dm-btn" data-move-obj="-1,0" title="One square left">←</button><button class="dm-btn" data-move-obj="0,-1" title="One square up">↑</button>
          <button class="dm-btn" data-move-obj="0,1" title="One square down">↓</button><button class="dm-btn" data-move-obj="1,0" title="One square right">→</button>
        </div>
      </div>
      <div class="dm-row">
        <button class="dm-btn" id="objRemove">🗑 Remove</button>
        <button class="dm-btn primary" id="objDoneEdit">✓ Done</button>
      </div>` : ''}` : '<div class="dm-hint">No object pictures yet -- upload them in the Admin module (Map pictures).</div>';
    hint.textContent = editing
      ? 'Picked up: click a square to move it there -- hold it to turn it. Click it again (or Esc) to put it down.'
      : placing()
        ? `Click a square to place ${asset?.label || 'it'} -- or hold and move the pointer around to turn it, then let go. Click it in the list again (or Esc) to stop placing.`
        : 'Click a placed object to pick it up (then click a square to move it there) -- hold it to turn it. 🌲 Pick objects… or one from the list to place new ones.';
    // Editing: every change goes straight onto the object (applyEdit). Placing: it only changes what the next one looks like.
    const changed = () => { if (ed.selectedId) applyEdit(); else renderGhost(); };
    document.getElementById('objPick')?.addEventListener('click', () => (ed.selectedId ? changeObjectPicture() : addToMap('object')));
    const quick = document.getElementById('objQuick');
    if (quick) {
      quick.scrollTop = quickScroll;
      quick.addEventListener('click', (e) => {
        const b = e.target.closest('[data-quick-obj]');
        const asset = b && _assets.objects.find(o => o.key === b.dataset.quickObj);
        if (!asset) return;
        // the one being placed clicked again: not placing it after all (the user's call, 2026-11-11)
        if (placing() && ed.objectKey === asset.key) { stopPlacing(); return; }
        queueObjects([{ asset, hidden: false }]);
      });
    }
    document.getElementById('objSort')?.addEventListener('change', (e) => {
      try { localStorage.setItem('dm-object-sort', e.target.value); } catch { /* only remembered where it can be */ }
      renderToolPanel();
      document.getElementById('objQuick')?.scrollTo(0, 0);
    });
    document.getElementById('objW')?.addEventListener('change', (e) => { ed.objW = clampInt(e.target.value, 1, 20); changed(); });
    document.getElementById('objH')?.addEventListener('change', (e) => { ed.objH = clampInt(e.target.value, 1, 20); changed(); });
    if (!editing) {
      document.getElementById('objW')?.addEventListener('input', (e) => { ed.objW = clampInt(e.target.value, 1, 20); renderGhost(); });
      document.getElementById('objH')?.addEventListener('input', (e) => { ed.objH = clampInt(e.target.value, 1, 20); renderGhost(); });
    }
    document.getElementById('objTall')?.addEventListener('change', (e) => { ed.objHeight = clampInt(e.target.value, 0, 500); if (ed.selectedId) applyEdit(); });
    document.getElementById('objRotL')?.addEventListener('click', () => turnObject(-15));
    document.getElementById('objRotR')?.addEventListener('click', () => turnObject(15));
    document.getElementById('objMark')?.addEventListener('change', (e) => { ed.objMark = e.target.value; if (ed.selectedId) applyEdit(); });
    document.getElementById('objHidden')?.addEventListener('change', (e) => { ed.objHidden = e.target.checked; if (ed.selectedId) applyEdit(); });
    panel.querySelectorAll('[data-move-obj]').forEach(b => b.addEventListener('click', () => {
      // (the way the arrow points on screen -- turned with the map when it's shown upright)
      const [dx, dy] = screenStep(...b.dataset.moveObj.split(',').map(Number), mapUpright());
      ed.editCx += dx; ed.editCy += dy;
      if (!applyEdit()) { ed.editCx -= dx; ed.editCy -= dy; }
    }));
    document.getElementById('objRemove')?.addEventListener('click', () => {
      const o = (getSetup().map.objects || []).find(x => x.id === ed.selectedId);
      ed.selectedId = null; ed.editAsset = null; ed.objectKey = '';
      if (o) removeObject(o);
      renderToolPanel();
    });
    document.getElementById('objDoneEdit')?.addEventListener('click', deselectObject);
  } else if (ed.tool === 'creatures' && ed.creatureQueue.length) {
    const q = ed.creatureQueue[0];
    panel.innerHTML = `
      ${q.repeat ? `<div class="dm-edit-head"><b>⧉ More ${escapeHtml(q.label)}</b><small>Each square you click gets one more</small></div>` : ''}
      ${q.kind === 'pokemon' ? `<div class="dm-field"><label for="queueLevel">${escapeHtml(q.label)}'s level</label>${stepperHtml('queueLevel', q.level, { min: 1, max: 20 })}</div>` : ''}
      <div class="dm-hint">${q.hidden ? '🙈 Hidden until you show it (the Creatures tool).' : prepCreatures() ? 'The players see it once the map is opened to them.' : 'The players see it as soon as it\'s on the map.'}</div>
      ${q.repeat ? '<button class="dm-btn primary" id="queueDone">✓ Done</button>' : ''}`;
    hint.textContent = ed.placingCreature ? `Putting ${q.label} on the map…`
      : q.repeat ? `Click squares to put more ${q.label} there. Esc or Done: stop.` : `Click a square to put ${q.label} there. Esc: stop placing.`;
    document.getElementById('queueDone')?.addEventListener('click', () => { ed.creatureQueue = []; renderToolPanel(); renderStage(); });
    document.getElementById('queueLevel')?.addEventListener('change', (e) => { q.level = Math.max(1, Math.min(20, Number(e.target.value) || q.level)); });
  } else if (ed.tool === 'creatures') {
    const c = getSetup().creatures.find(x => x.id === ed.creatureId);
    panel.innerHTML = c ? `
      <div class="dm-edit-head"><b>${escapeHtml(c.name)}</b><small>Facing ${c.position.facing || 0}° · ${c.z ? `${c.z}ft up` : 'on the ground'}</small></div>
      ${dmOwned(c) ? `<label class="dm-check" title="Only you see it (see-through) until you untick this"><input type="checkbox" id="creHidden" ${c.hidden ? 'checked' : ''}><span>Hidden from the players</span></label>` : ''}
      <div class="dm-field"><label>Turn</label><div class="dm-row">
        <button class="dm-btn" data-cre="turn" data-v="-45" title="Turn left 45°">⟲ 45°</button><button class="dm-btn" data-cre="turn" data-v="45" title="Turn right 45°">⟳ 45°</button></div></div>
      <div class="dm-field"><label>Height</label><div class="dm-row">
        <button class="dm-btn" data-cre="z" data-v="-5" title="5ft lower">▼ 5ft</button><button class="dm-btn" data-cre="z" data-v="5" title="5ft higher">▲ 5ft</button></div></div>
      <div class="dm-field"><label for="creSize">Size on the map</label>
        <select class="dm-select" id="creSize">
          ${SIZES.map(z => `<option value="${z}" ${z.toLowerCase() === String(c.participant?.size || 'Medium').toLowerCase() ? 'selected' : ''}>${z}${{ Large: ' (2×2)', Huge: ' (3×3)', Gigantic: ' (4×4)' }[z] || ' (1 square)'}</option>`).join('')}
        </select></div>
      ${dupSpecies(c) ? `<button class="dm-btn wide" data-cre="dup" style="margin-bottom:0.4rem" title="Put more ${escapeHtml(dupSpecies(c))} on the map -- click a square for each one">⧉ Duplicate</button>` : ''}
      <div class="dm-row">${dmOwned(c) ? '<button class="dm-btn" data-cre="remove">🗑 Take it off the map</button>' : ''}
        <button class="dm-btn primary" data-cre="done">✓ Done</button></div>`
      : `<div class="dm-hint">${prepCreatures() ? 'Tap a creature on the map, then tap a square to move it there. Add more with Pokémon / NPCs above.'
        : 'Tap a creature on the map -- anyone\'s -- then tap a square to move it there. It doesn\'t use its movement, and it doesn\'t have to be its turn.'}</div>`;
    hint.textContent = c ? `Tap a square to move ${c.name} there · turn it or change its height on the left.` : 'Creatures: tap one to pick it.';
    document.getElementById('creSize')?.addEventListener('change', (e) => { if (ed.creatureId) setCreatureSize(ed.creatureId, e.target.value); });
    document.getElementById('creHidden')?.addEventListener('change', (e) => { if (ed.creatureId) setCreatureHidden(ed.creatureId, e.target.checked); });
    panel.querySelectorAll('[data-cre]').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.cre === 'done') { ed.creatureId = null; renderToolPanel(); renderStage(); return; }
      const now = getSetup().creatures.find(x => x.id === ed.creatureId);
      if (!now) return;
      if (b.dataset.cre === 'remove') { removeCreature(now); return; }
      if (b.dataset.cre === 'dup') {
        // the same species at the same level, hidden if it is -- placed again and again until Done / Esc
        const sp = dupSpecies(now);
        const level = Math.max(1, Math.min(20, Number(now.config?.level ?? now.participant?.level) || 1));
        if (sp) { ed.creatureQueue = [{ kind: 'pokemon', key: sp, label: sp, hidden: !!now.hidden, level, repeat: true }]; startCreatureQueue(); }
        return;
      }
      const v = Number(b.dataset.v);
      moveCreature(now.id, b.dataset.cre === 'turn' ? { facing: ((((now.position.facing || 0) + v) % 360) + 360) % 360 } : { z: Math.max(-500, (now.z || 0) + v) });
    }));
  } else if (ed.tool === 'traps') {
    renderTrapPanel(panel, hint);
  } else if (ed.tool === 'terrain') {
    panel.innerHTML = `
      ${[['difficult', 'Difficult terrain', 'Double movement for creatures on the ground.'], ['blocked', 'Blocked', "Can't be walked through or stood on."], ['clear', 'Clear', 'Back to normal ground.']]
        .map(([k, label, sub]) => `<label class="dm-check"><input type="radio" name="terrainKind" value="${k}" ${ed.terrain === k ? 'checked' : ''}><span>${label} <small>${sub}</small></span></label>`).join('')}`;
    hint.textContent = 'Click or drag across squares to paint them.';
    panel.querySelectorAll('input[name="terrainKind"]').forEach(r => r.addEventListener('change', () => { ed.terrain = r.value; }));
  } else {
    panel.innerHTML = `<div class="dm-hint">Click ${_opts.adventure ? 'a Pokémon or NPC to take it off the map, ' : battleCreatures() ? 'a Pokémon or trainer to take them off the map (they stay in the battle), ' : ''}an object to remove it, or a marked square to clear it.</div>`;
    hint.textContent = 'Eraser: click what you want to remove.';
  }
}

function turnObject(delta) {
  setObjectTurn(ed.objRot + delta);
}

/** Any angle, like a line move's aim. Only the preview, the ghost and the angle label change -- the panel isn't redrawn,
 * so dragging the slider keeps going. */
function setObjectTurn(deg, { apply = true } = {}) {
  ed.objRot = ((Math.round(deg) % 360) + 360) % 360;
  const img = document.querySelector('.dm-object-preview img');
  if (img) img.style.transform = `rotate(${ed.objRot}deg)`;
  const slider = document.getElementById('objRot');
  if (slider && Number(slider.value) !== ed.objRot) slider.value = ed.objRot;
  const label = document.getElementById('objRotLabel');
  if (label) label.textContent = `${ed.objRot}°`;
  if (apply && ed.selectedId && !ed.gesture) applyEdit(); // the edited object turns with it (mid-press: on release)
  else renderGhost();
}

/** The object's box on screen (width, height in squares): its own size at the nearest quarter turn. */
function screenBox() {
  return (Math.round(ed.objRot / 90) % 2) ? [ed.objH, ed.objW] : [ed.objW, ed.objH];
}

function clampInt(v, lo, hi) {
  return Math.max(lo, Math.min(hi, parseInt(v, 10) || lo));
}

/** Horizontal / Vertical shown picked, and the size fields named by the way they run on screen. */
function showTurn() {
  const up = mapUpright();
  document.querySelectorAll('#mapTurnPick [data-map-turn]').forEach(b => b.classList.toggle('primary', (b.dataset.mapTurn === '1') === up));
  const across = document.querySelector('label[for="mapAcross"]'), down = document.querySelector('label[for="mapDown"]');
  if (across) across.textContent = up ? 'Squares down' : 'Squares across';
  if (down) down.textContent = up ? 'Squares across' : 'Squares down';
  document.querySelector('.dm-map-sizes')?.classList.toggle('upright', up);
  _root?.querySelector('.dm-map-editor')?.classList.toggle('upright', up); // (the settings beside the map: dm-console.css)
}

/** What the map shows -- the same text, the same map (renderStage keeps it on the map's box). */
function stageKey(s = getSetup()) {
  return drawnKey(s, ed.tool, ed.creatureId, mapUpright());
}

/** The whole map, the way the table TV shows it, with the creatures standing on it (Map setup's placed with its Pokémon tool). */
function renderStage() {
  const wrap = document.getElementById('mapWrap');
  if (!wrap) return;
  const s = getSetup();
  const m = s.map;
  // The creatures' sprites (looping videos) already showing are kept and moved into the new map, not loaded and
  // started again on every redraw
  const putShown = keepSprites(wrap);
  const scrolled = [wrap.scrollLeft, wrap.scrollTop]; // zoomed in: the same part still in view
  wrap.innerHTML = mapStageHtml(s, { interactive: true, selectedId: ed.tool === 'creatures' ? ed.creatureId : null, upright: mapUpright() });
  wrap._stageKey = stageKey(s);
  const stage = wrap.querySelector('.dm-map-stage');
  showTurn();
  sizeMapStage(wrap, m);
  [wrap.scrollLeft, wrap.scrollTop] = scrolled;
  stage.querySelectorAll('[data-img]').forEach((el) => {
    if (!el.dataset.img) return;
    if (!putShown(el)) patchPortraitMedia(el, el.dataset.img, '');
  });

  stage.style.touchAction = 'none'; // a held finger turns / paints instead of scrolling the page
  stage.addEventListener('pointerdown', (e) => {
    if (ed.pinch) return;
    const cell = cellAtPointer(e);
    if (!cell) return;
    e.preventDefault();
    const { col, row } = cell;
    if (ed.tool === 'terrain') { startPainting(e); paint(col, row); }
    else if (ed.tool === 'traps') startTrapStroke(e, col, row);
    else if (ed.tool === 'objects') startObjectPress(e, col, row);
    else if (ed.tool === 'creatures' && battleCreatures()) onBattleCreaturePress(col, row);
    else if (ed.tool === 'creatures') (ed.creatureQueue.length ? placeQueuedCreature(col, row) : onCreaturePress(col, row));
    else onCellClick(col, row);
  });
  stage.addEventListener('pointermove', (e) => {
    if (ed.gesture) return; // the press-and-turn follows the pointer itself
    const cell = cellAtPointer(e);
    if (!cell) return;
    if (ed.hover?.col === cell.col && ed.hover?.row === cell.row) return;
    ed.hover = cell;
    renderGhost();
  });
  stage.addEventListener('pointerleave', () => { if (!ed.gesture) { ed.hover = null; renderGhost(); } });
  renderGhost();
}

/** The map as big as the screen has room for below where it starts, the legend under it kept in view (measured: the
 * adventure's and the live Map tab's bars put it lower down -- shown upright, it's the height that runs out first). Zoomed
 * in, that times the zoom, in a box of that height scrolled to see the rest. */
function sizeMapStage(wrap, m = getSetup().map) {
  const top = Math.round(wrap.getBoundingClientRect().top);
  const legend = wrap.nextElementSibling?.offsetHeight; // (more lines in a narrow column)
  const avail = top > 0 ? `100vh - ${top + (legend ? legend + 34 : 84)}px` : `100vh - ${_live ? 300 : 190}px`;
  sizeStage(wrap, m, avail);
  const outer = wrap.firstElementChild; // the stage, or (shown upright) the box it's turned in
  if (outer && ed.zoom > 1) outer.style.width = `calc(${outer.style.width} * ${ed.zoom})`;
  wrap.classList.toggle('zoomed', ed.zoom > 1);
  wrap.style.height = ed.zoom > 1 ? `calc(${avail})` : '';
  reportTableView();
}

/** The running battle's map (live mode): the table's battle map shows the part zoomed into here (table-map-view.js) --
 * after the zoom, a scroll or a redraw, once a frame. */
let _tableViewFrame = 0;
function reportTableView() {
  if (!_live || _tableViewFrame) return;
  _tableViewFrame = requestAnimationFrame(() => {
    _tableViewFrame = 0;
    const wrap = document.getElementById('mapWrap');
    if (!_live || !wrap?.isConnected) return;
    // (shown upright, the turned stage's box is the board's own way round; shown the way the table shows it, it's turned)
    const f = visibleFraction(wrap.querySelector('.dm-map-stage'), wrap);
    pushTableMapView(boardRectOf(f, { tv: !mapUpright() }), liveStore.session()?.logFile, ed.zoom);
  });
}

// Zoom (the user's call, 2026-10-27): −, + and Fit over the map, Ctrl + the wheel (a trackpad's pinch too) at the pointer,
// two fingers on a touch screen. Zoomed in, the wheel, the middle button held or two fingers move it around.
const ZOOM_STEPS = [1, 1.5, 2, 3, 4];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/** Zoom `z` (1: the whole map), the spot at screen point `at` ({x, y}; else the middle of the view) staying where it is. */
function setZoom(z, at = null) {
  const wrap = document.getElementById('mapWrap');
  z = Math.min(MAX_ZOOM, Math.max(1, Math.round(z * 100) / 100));
  if (!wrap || z === ed.zoom) return;
  const r = wrap.getBoundingClientRect();
  const px = at ? at.x - r.left : wrap.clientWidth / 2, py = at ? at.y - r.top : wrap.clientHeight / 2;
  const fx = (wrap.scrollLeft + px) / wrap.scrollWidth, fy = (wrap.scrollTop + py) / wrap.scrollHeight;
  ed.zoom = z;
  sizeMapStage(wrap);
  wrap.scrollLeft = fx * wrap.scrollWidth - px;
  wrap.scrollTop = fy * wrap.scrollHeight - py;
  showZoom();
  reportTableView();
}

function stepZoom(dir) {
  const next = dir > 0 ? ZOOM_STEPS.find(z => z > ed.zoom + 0.01) : [...ZOOM_STEPS].reverse().find(z => z < ed.zoom - 0.01);
  setZoom(next ?? ed.zoom);
}

function showZoom() {
  const box = document.getElementById('mapZoom');
  if (!box) return;
  box.querySelector('[data-mapzoom="fit"]').textContent = ed.zoom > 1 ? `${Math.round(ed.zoom * 100)}%` : 'Fit';
  box.querySelector('[data-mapzoom="out"]').disabled = ed.zoom <= 1;
  box.querySelector('[data-mapzoom="in"]').disabled = ed.zoom >= MAX_ZOOM;
  const hand = box.querySelector('[data-mapzoom="hand"]');
  hand?.classList.toggle('primary', ed.hand);
  hand?.setAttribute('aria-pressed', ed.hand ? 'true' : 'false');
  document.getElementById('mapWrap')?.classList.toggle('mz-hand', ed.hand);
}

/** The zoom's buttons, wheel, middle button and fingers on the map's box (kept: only what's in it is drawn again). */
function wireZoom(wrap) {
  bindTableZoomButton(document.getElementById('mapZoom'));
  document.getElementById('mapZoom').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mapzoom]');
    if (!b) return;
    if (b.dataset.mapzoom === 'hand') { ed.hand = !ed.hand; showZoom(); return; }
    if (b.dataset.mapzoom === 'fit') setZoom(1); else stepZoom(b.dataset.mapzoom === 'in' ? 1 : -1);
  });
  showZoom();
  // Drag to move it: the right button, Space + drag, or anything while ✋ is on (map-zoom.js)
  injectMapZoomStyles();
  attachPan(wrap, { handOn: () => ed.hand });
  wrap.addEventListener('scroll', reportTableView, { passive: true });
  wrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // the wheel alone scrolls
    e.preventDefault();
    setZoom(ed.zoom * Math.exp(-e.deltaY / 300), { x: e.clientX, y: e.clientY });
  }, { passive: false });
  // (before the map's own press: the middle button and a second finger never use the tool)
  const fingers = new Map();
  wrap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') {
      if (e.button !== 1 || ed.zoom <= 1) return;
      e.preventDefault();
      e.stopPropagation();
      const start = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
      const move = (ev) => { wrap.scrollLeft = start.l - (ev.clientX - start.x); wrap.scrollTop = start.t - (ev.clientY - start.y); };
      const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      return;
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size !== 2) return;
    e.stopPropagation();
    const [a, b] = [...fingers.values()];
    ed.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: ed.zoom, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ed.painting = false;
  }, true);
  wrap.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!ed.pinch || fingers.size < 2) return;
    const [a, b] = [...fingers.values()];
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    setZoom(ed.pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / ed.pinch.d, { x, y });
    wrap.scrollLeft -= x - ed.pinch.x;
    wrap.scrollTop -= y - ed.pinch.y;
    ed.pinch.x = x; ed.pinch.y = y;
  }, true);
  const lift = (e) => {
    fingers.delete(e.pointerId);
    if (!fingers.size) ed.pinch = null; // (the finger left over doesn't start anything until it's lifted too)
  };
  wrap.addEventListener('pointerup', lift, true);
  wrap.addEventListener('pointercancel', lift, true);
  // the hint over the map grows and shrinks with the tool, the legend under it with the column: the map sized again to
  // keep the legend in view
  _viewObs?.disconnect();
  _viewObs = new ResizeObserver(() => { if (wrap.isConnected && wrap.firstElementChild) sizeMapStage(wrap); });
  _viewObs.observe(wrap.previousElementSibling);
  _viewObs.observe(wrap.nextElementSibling);
}
let _viewObs = null;

/** Terrain: keeps painting under the pointer until it's let go -- followed on the window, since every painted square
 * redraws the map (and a finger's touch stays tied to the element it started on, which that replaces). */
function startPainting(e, paintFn = paint) {
  ed.painting = true;
  const id = e.pointerId;
  let last = null;
  const move = (ev) => {
    if (ev.pointerId !== id || !ed.painting) return;
    const cell = cellAtPointer(ev);
    if (!cell || (last && last.col === cell.col && last.row === cell.row)) return;
    last = cell;
    paintFn(cell.col, cell.row);
  };
  const end = (ev) => {
    if (ev.pointerId !== id) return;
    ed.painting = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

/** Live mode's Creatures tool: a press on a creature picks it (again: lets go of it); with one picked, a press on a
 * square moves it there (live-map-store.js's placeToken -- the server checks it fits). */
function onCreaturePress(col, row) {
  const hit = creatureAt(col, row);
  if (hit && hit.id !== ed.creatureId) { ed.creatureId = hit.id; renderToolPanel(); renderStage(); return; }
  if (hit) { ed.creatureId = null; renderToolPanel(); renderStage(); return; }
  if (!ed.creatureId) return;
  moveCreature(ed.creatureId, { col, row });
}

/** The creature standing on board square (col, row), if any (one not on the map yet stands nowhere). */
function creatureAt(col, row) {
  return getSetup().creatures.find(c => c.position && footprintCells(c.position.col, c.position.row, footprintForSize(c.participant?.size))
    .some(p => p.col === col && p.row === row)) || null;
}

/** Moves / turns / lifts a creature: the running map's through the Pi (anyone's, any time), the prepared adventure's in
 * its saved map. `change`: {col, row} | {facing} | {z}. */
function moveCreature(id, change) {
  if (_live) { liveStore.placeToken(id, change); return; }
  const c = getSetup().creatures.find(x => x.id === id);
  if (!c) return;
  if ('col' in change) {
    const problem = creatureSpotProblem(getSetup(), c, change.col, change.row);
    if (problem) { toast(problem); return; }
  }
  updateSetup((st) => {
    const x = st.creatures.find(y => y.id === id);
    if (!x) return;
    if ('z' in change) x.z = change.z;
    x.position = { ...x.position, ...('col' in change ? { col: change.col, row: change.row } : {}), ...('facing' in change ? { facing: change.facing } : {}) };
  });
}

function setCreatureSize(id, size) {
  if (_live) { liveStore.setTokenSize(id, size); return; }
  updateSetup((st) => { const x = st.creatures.find(y => y.id === id); if (x) x.participant = { ...x.participant, size }; });
}

/** Hidden from the players: the running map's creature sits out ('spectating' -- on no screen but the DM's), the prepared
 * one starts that way. */
async function setCreatureHidden(id, hidden) {
  if (_live) {
    try { await CombatAPI.setStatus(id, hidden ? 'spectating' : 'participating'); } catch (err) { showCombatAlert(err.message, { title: 'Hidden' }); }
    return;
  }
  updateSetup((st) => { const x = st.creatures.find(y => y.id === id); if (x) x.hidden = hidden; });
}

async function removeCreature(c) {
  if (!await showCombatConfirm(`Take ${c.name} off the map?`, { title: 'Take it off', yesLabel: 'Take it off', noLabel: 'Cancel' })) return;
  ed.creatureId = null;
  if (_live) {
    try { await CombatAPI.removeParticipant(c.id); } catch (err) { showCombatAlert(err.message, { title: 'Take it off' }); }
  } else {
    updateSetup((st) => { st.creatures = st.creatures.filter(x => x.id !== c.id); });
  }
  renderToolPanel();
}

// ---------------------------------------------------------------------------
// Map setup's Pokémon tool (the user's call, 2026-11-11): who's in the next battle -- they come from Encounter setup, this
// only places them. Pick one (in the list or on the map), click a square to stand them there; their own square again takes
// them off the map (they stay in the battle) -- as Place everyone does (creature-setup.js, which also fine-tunes them).
// ---------------------------------------------------------------------------

function renderBattleCreaturePanel(panel, hint) {
  const all = getSetup().creatures;
  const c = all.find(x => x.id === ed.creatureId);
  const trainers = all.filter(x => x.kind === 'trainer');
  const wild = all.filter(x => x.kind !== 'trainer' && !trainers.some(t => t.id === x.trainerId));
  const row = (x, nested = false) => {
    const where = x.heldBack ? (x.position ? '🙈 hidden · 📍 on the map' : x.trainerId ? '🎒 in the party' : '🙈 hidden · joins later') : x.position ? '📍 on the map' : '⚠ not placed';
    return `<button type="button" class="dm-cs-row${nested ? ' nested' : ''}${x.id === ed.creatureId ? ' selected' : ''}" data-bc="${escapeHtml(x.id)}">
      <span class="dm-cs-thumb" data-img="${escapeHtml(x.participant?.image || '')}"></span>
      <span class="dm-cs-main"><span class="dm-cs-name">${escapeHtml(x.name)}</span>
        <span class="dm-cs-sub">Lv ${x.participant?.level ?? '?'} · <span class="${!x.heldBack && !x.position ? 'dm-warn-text' : ''}">${where}</span></span></span>
    </button>`;
  };
  const putShown = keepSprites(panel); // (drawn again on every change -- the thumbnails' sprites carried over)
  panel.innerHTML = `
    ${c ? `<div class="dm-edit-head"><b>${escapeHtml(c.name)}</b><small>${c.position ? `On the map${c.heldBack ? ' -- hidden from the players' : ''}` : 'Not on the map -- click a square'}</small></div>
      ${c.position ? `<div class="dm-field"><label>Turn</label><div class="dm-row">
        <button class="dm-btn" data-bc-act="turn" data-v="-45" title="Turn left 45°">⟲ 45°</button><button class="dm-btn" data-bc-act="turn" data-v="45" title="Turn right 45°">⟳ 45°</button></div></div>` : ''}
      <label class="dm-check" title="Only you see them (see-through on the map, or joining later if not placed) until you untick this"><input type="checkbox" id="bcHidden" ${c.heldBack ? 'checked' : ''}><span>🙈 Hidden from the players</span></label>
      <div class="dm-row" style="margin-bottom:0.6rem">${c.position ? '<button class="dm-btn" data-bc-act="off">Take off the map</button>' : ''}
        <button class="dm-btn primary" data-bc-act="done">✓ Done</button></div>` : ''}
    <div class="dm-cs-list">${all.length ? [
      ...trainers.map(t => `<div class="dm-cs-group">${row(t)}${all.filter(x => x.kind === 'pokemon' && x.trainerId === t.id).map(x => row(x, true)).join('')}</div>`),
      wild.length ? `<div class="dm-cs-group">${trainers.length ? '<div class="dm-cs-group-title">Wild Pokémon</div>' : ''}${wild.map(x => row(x)).join('')}</div>` : '',
    ].join('') : '<div class="dm-hint">Nobody in the next battle yet -- they come from Encounter setup (▶ Use for the next battle).</div>'}</div>
    <button class="dm-btn wide" id="bcToEnc" style="margin-top:0.6rem" title="Who's in the battle is chosen in Encounter setup"><img class="dm-tab-icon" src="assets/VS-small.png" alt="">Change who's in it</button>`;
  panel.querySelectorAll('[data-img]').forEach((x) => {
    if (!x.dataset.img) x.innerHTML = '<span style="font-size:1.5rem">👤</span>';
    else if (!putShown(x)) patchPortraitMedia(x, x.dataset.img, '');
  });
  hint.textContent = !c ? 'Pokémon: pick someone on the left (or click them on the map), then click a square to place them.'
    : `Click a square to place ${c.name}${c.position ? ' somewhere else -- or on them to take them off the map' : ''}. Click them in the list again (or Esc) to let go.`;
  const pick = (id) => { ed.creatureId = id; renderToolPanel(); renderStage(); };
  panel.querySelectorAll('[data-bc]').forEach(b => b.addEventListener('click', () => pick(b.dataset.bc === ed.creatureId ? null : b.dataset.bc)));
  document.getElementById('bcHidden')?.addEventListener('change', (e) => updateSetup((st) => { const x = st.creatures.find(y => y.id === c.id); if (x) x.heldBack = e.target.checked; }));
  panel.querySelectorAll('[data-bc-act]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.bcAct === 'done') { pick(null); return; }
    updateSetup((st) => {
      const x = st.creatures.find(y => y.id === c.id);
      if (!x?.position) return;
      if (b.dataset.bcAct === 'off') x.position = null;
      else x.position = { ...x.position, facing: ((((Number(x.position.facing) || 0) + Number(b.dataset.v)) % 360) + 360) % 360 };
    });
  }));
  document.getElementById('bcToEnc')?.addEventListener('click', async () => {
    await leave();
    window.dispatchEvent(new CustomEvent('dm:battle-tab', { detail: { tab: 'library' } }));
  });
}

/** The Pokémon tool, a press on (col, row): someone else there is picked; the picked one's own square takes them off the
 * map; an open square stands the picked one there (facing the players' side when first placed). */
function onBattleCreaturePress(col, row) {
  const hit = creatureAt(col, row);
  const sel = getSetup().creatures.find(x => x.id === ed.creatureId);
  if (hit && hit.id !== sel?.id) { ed.creatureId = hit.id; renderToolPanel(); renderStage(); return; }
  if (!sel) return;
  if (hit) { updateSetup((st) => { const x = st.creatures.find(y => y.id === sel.id); if (x) x.position = null; }); return; }
  const problem = creatureSpotProblem(getSetup(), sel, col, row);
  if (problem) { toast(problem); return; }
  updateSetup((st) => { const x = st.creatures.find(y => y.id === sel.id); if (x) x.position = { col, row, facing: sel.position?.facing ?? PLACED_FACING }; });
}

/** The board square under the pointer, worked out from where it is on the map (the objects sit above the grid). */
function cellAtPointer(e) {
  const grid = document.querySelector('#mapWrap .dm-map-grid');
  if (!grid) return null;
  const m = getSetup().map;
  const p = pointOn(grid, e);   // (in the map's own terms, whichever way it's shown)
  const sx = Math.floor(p.x / p.w * m.rows), sy = Math.floor(p.y / p.h * m.cols);
  if (sx < 0 || sy < 0 || sx >= m.rows || sy >= m.cols) return null;
  return { col: sy, row: m.rows - 1 - sx };
}

/** Objects tool, pointer pressed on board square (col, row) (the user's call, 2026-10-20). Placing (objects picked on
 * the left): a new one goes there -- turned while held, placed on release. Else, with an object picked up: a click on the
 * object puts it down, a click anywhere else moves it there, and holding it turns it. Nothing picked up: a click on an
 * object picks it up, holding one turns it. Nothing is ever dragged. */
function startObjectPress(e, col, row) {
  const m = getSetup().map;
  const picked = ed.selectedId ? (m.objects || []).find(o => o.id === ed.selectedId) : null;
  const onPicked = picked && objectCells(picked).some(p => p.col === col && p.row === row);
  // An object picked up: a click on any other square moves it there (centred on that square)
  if (!placing() && picked && !onPicked) {
    const sx = m.rows - 1 - row, sy = col;
    const before = [ed.editCx, ed.editCy];
    ed.editCx = sx + 0.5; ed.editCy = sy + 0.5;
    const [sw, sh] = screenBox();
    if (sw % 2 === 0) ed.editCx += 0.5; // an even width can't be centred on one square -- it starts on the clicked one
    if (sh % 2 === 0) ed.editCy += 0.5;
    if (!applyEdit()) [ed.editCx, ed.editCy] = before;
    renderGhost();
    return;
  }
  const hit = placing() ? null : onPicked ? picked : topObjectAt(m, col, row);
  if (!placing() && !hit) return;
  const wasPicked = !!hit && hit.id === ed.selectedId;
  if (hit && !wasPicked) selectObject(hit);
  let cx, cy;
  if (hit) { cx = ed.editCx; cy = ed.editCy; }
  else {
    const [sw, sh] = screenBox();
    cx = (m.rows - 1 - row) + sw / 2; cy = col + sh / 2;
  }
  // A placed object: a click until it's held HOLD_MS (then the pointer turns it). A new one turns from the start.
  ed.gesture = { cx, cy, startRot: ed.objRot, ref: null, editing: hit?.id || null, turned: false, pointerId: e.pointerId,
    mode: hit ? 'press' : 'turn', wasPicked };
  if (hit) {
    ed.gesture.timer = setTimeout(() => {
      if (ed.gesture?.mode !== 'press') return;
      ed.gesture.mode = 'turn';
      document.querySelector('#mapWrap .dm-map-stage')?.classList.add('dm-turning');
      const hint = document.getElementById('mapHint');
      if (hint) hint.textContent = 'Turning -- move the pointer around the object, then let go.';
    }, HOLD_MS);
  }
  ed.hover = { col, row };
  const move = (ev) => {
    const g = ed.gesture;
    if (ev.pointerId !== g?.pointerId || g.mode !== 'turn') return;
    turnByPointer(ev);
  };
  const end = (ev) => {
    if (ev.pointerId !== ed.gesture?.pointerId) return;
    clearTimeout(ed.gesture.timer);
    document.querySelector('#mapWrap .dm-map-stage')?.classList.remove('dm-turning');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    finishObjectPress(ev.type === 'pointercancel');
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  renderGhost();
}

/** While held: the angle the pointer has gone round the object's centre since it first left it turns the object by as
 * much (5-degree steps) -- a twist, so it never jumps when the turn starts. */
function turnByPointer(e) {
  const g = ed.gesture;
  const grid = document.querySelector('#mapWrap .dm-map-grid');
  if (!grid) return;
  const m = getSetup().map;
  const p = pointOn(grid, e);   // (in the map's own terms, whichever way it's shown)
  const square = p.w / m.rows;
  const dx = p.x - g.cx * square, dy = p.y - g.cy * (p.h / m.cols);
  if (Math.hypot(dx, dy) < square * 0.6) return; // too close to the middle to tell a direction
  const ang = Math.atan2(dy, dx) * 180 / Math.PI;
  if (g.ref === null) { g.ref = ang; return; }
  const turn = Math.round((g.startRot + ang - g.ref) / 5) * 5;
  if (turn === ed.objRot) return;
  g.turned = true;
  setObjectTurn(turn, { apply: false });
}

async function finishObjectPress(cancelled) {
  const g = ed.gesture;
  ed.gesture = null;
  const m = getSetup().map;
  if (g.editing) {
    if (cancelled) { setObjectTurn(g.startRot, { apply: false }); renderGhost(); return; }
    if (g.mode === 'turn') {
      if (g.turned) applyEdit();
      // held to turn one that wasn't picked up: it's put down again
      if (!g.wasPicked) deselectObject(); else { renderToolPanel(); renderGhost(); }
      return;
    }
    // A click on the object already picked up puts it down
    if (g.wasPicked) { deselectObject(); return; }
    renderGhost();
    return;
  }
  if (cancelled) { renderGhost(); return; }
  const o = objectCentredAt(m, g.cx, g.cy);
  if (!o) {
    renderGhost();
    showCombatAlert("The object doesn't fit there -- make it smaller or move it further in.", { title: 'Place object' });
    return;
  }
  o.crop = await cropFor(o.url);
  commitObject(o);
  if (!ed.queue[0]?.item) rememberObjectUsed(ed.objectKey); // (the quick list's Recently used)
  if (ed.queue.length) nextQueued();
}

// ---------------------------------------------------------------------------
// Add to the map: Objects, Items -- and on a running adventure Pokemon and NPCs -- picked in the picker, then placed one
// after another with a click each (the queue; Esc stops).
// ---------------------------------------------------------------------------

async function addToMap(kind) {
  if (kind === 'object') {
    const res = await openPicker({
      title: '🌲 Objects', multi: true, hiddenOption: true, confirmLabel: 'Place', emptyText: 'No object pictures yet -- upload them in the Admin module.',
      hint: 'Pick one or several -- then click the map to place each one (hold and move the pointer to turn it).',
      items: _assets.objects.map(o => ({ key: o.key, label: o.label, image: o.url })),
    });
    if (!res?.keys.length) return;
    queueObjects(res.keys.map(k => ({ asset: _assets.objects.find(o => o.key === k), hidden: res.hidden })).filter(q => q.asset));
  } else if (kind === 'item') {
    const items = await DmAPI.adminItems().catch(() => []);
    const res = await openPicker({
      title: '🎒 Items', multi: true, hiddenOption: true, confirmLabel: 'Place', imageFallback: 'assets/Bag.png',
      hint: 'Things lying on the map -- each one shows the item\'s picture (the bag when it has none). Click the map to place each one.',
      items: items.map(i => ({ key: i.name, label: i.name, sub: i.category, group: i.category || 'Misc', image: i.image || '' })),
    });
    if (!res?.keys.length) return;
    queueObjects(res.keys.map((name) => {
      const it = items.find(i => i.name === name);
      return { asset: { key: `item:${name}`, label: name, url: (it?.image || '/assets/Bag.png').split('?')[0] }, hidden: res.hidden, item: true };
    }));
  } else if (kind === 'pokemon') {
    const species = await getSpecies().catch(() => []);
    const res = await openPicker({
      title: '🐾 Pokémon', multi: true, hiddenOption: true, confirmLabel: 'Place',
      hint: 'Wild Pokémon on the adventure, at their lowest level met (change it before placing each one).',
      items: species.map(sp => ({ key: sp.name, label: sp.name, sub: `#${sp.dex ?? '?'} ${[sp.type1, sp.type2].filter(Boolean).join('/')}`, image: sp.image || sp.picture || '', search: `${sp.habitat || ''} ${sp.dex}` })),
    });
    if (!res?.keys.length) return;
    ed.creatureQueue = res.keys.map(k => ({ kind: 'pokemon', key: k, label: k, hidden: res.hidden, level: species.find(sp => sp.name === k)?.level || 1 }));
    startCreatureQueue();
  } else if (kind === 'npc') {
    const npcs = (await DmAPI.npcs().catch(() => null))?.data || [];
    const res = await openPicker({
      title: '👤 NPCs', multi: true, hiddenOption: true, confirmLabel: 'Place', emptyText: 'No NPCs in the NPC library yet.', imageFallback: 'assets/Pokeball-small.png',
      items: npcs.map(n => ({ key: n.id, label: n.name || 'NPC', sub: n.role || n.location || '', image: n.image || '' })),
    });
    if (!res?.keys.length) return;
    ed.creatureQueue = res.keys.map((id) => { const n = npcs.find(x => x.id === id); return { kind: 'npc', key: id, label: n?.name || 'NPC', hidden: res.hidden, npc: n }; });
    startCreatureQueue();
  }
}

function queueObjects(list) {
  if (!list.length) return;
  ed.queue = list;
  ed.tool = 'objects';
  ed.selectedId = null; ed.editAsset = null;
  useQueued(ed.queue[0]);
  renderToolPanel();
  renderStage();
}

/** The next object of the queue is what a click places (an item: a picture one square big, flat on the ground). */
function useQueued(q) {
  if (q.item) {
    ed.extraAssets.set(q.asset.key, q.asset);
    ed.objW = 1; ed.objH = 1; ed.objMark = '';
  }
  selectObjectKind(q.asset.key);
  if (q.item) ed.objHeight = 0;
  ed.objHidden = !!q.hidden;
}

/** Nothing waiting to be placed any more -- the objects / items picked are let go of. */
function stopPlacing() {
  ed.queue = [];
  ed.objectKey = '';
  renderToolPanel();
  renderGhost();
}

function nextQueued() {
  ed.queue.shift();
  if (ed.queue.length) useQueued(ed.queue[0]);
  else ed.objectKey = '';
  renderToolPanel();
  renderGhost();
}

/** Editing a placed object: another picture for it (one of the object pictures). */
async function changeObjectPicture() {
  const res = await openPicker({ title: '🌲 Another picture', items: _assets.objects.map(o => ({ key: o.key, label: o.label, image: o.url })) });
  if (!res?.keys.length) return;
  selectObjectKind(res.keys[0]);
  applyEdit();
  renderToolPanel();
}

function startCreatureQueue() {
  ed.tool = 'creatures';
  ed.creatureId = null;
  renderToolPanel();
  renderStage();
}

/** A name nobody on the map has yet: "Pidgey", then "Pidgey B", "Pidgey C"... */
function freeName(base) {
  const taken = new Set(_live ? Object.values(liveStore.session()?.participants || {}).map(p => p.name) : getSetup().creatures.map(c => c.name));
  if (!taken.has(base)) return base;
  for (let i = 1; i < 26; i++) {
    const name = `${base} ${String.fromCharCode(65 + i)}`;
    if (!taken.has(name)) return name;
  }
  return `${base} ${newId('').slice(-3)}`;
}

/** The adventure: the queue's next Pokemon / NPC stands on the square clicked -- on the running map it joins as one of
 * the DM's creatures (hidden: on no screen but the DM's); on the map being prepared it's kept with the map, and joins
 * when the adventure opens. */
async function placeQueuedCreature(col, row) {
  const q = ed.creatureQueue[0];
  if (!q || ed.placingCreature) return;
  ed.placingCreature = true;
  renderToolPanel();
  try {
    let participant, config = null;
    if (q.kind === 'pokemon') {
      const natures = JSON.parse(sessionStorage.getItem('natures') || '[]').map(n => n.name);
      const name = freeName(q.label);
      config = { species: q.key, level: q.level, nature: natures[Math.floor(Math.random() * natures.length)] || '', abilities: [0] };
      const res = await DmAPI.buildPokemon({ ...config, nickname: name !== q.label ? name : '' });
      ({ participant } = participantFromPokemon(res.data));
    } else {
      ({ participant } = participantFromTrainer({ ...npcTrainerConfig(q.npc || {}), name: freeName(q.label) }));
      participant.npcId = q.key;
    }
    participant.id = newId('adv');
    participant.owner = participant.owner || 'DM';
    participant.initiative = 0;
    participant.status = q.hidden ? 'spectating' : 'participating';
    if (_live) {
      await CombatAPI.addParticipant(participant);
      await CombatAPI.dmPlaceToken(participant.id, { col, row, facing: PLACED_FACING, z: 0 });
    } else {
      const c = { id: participant.id, kind: q.kind, name: participant.name, config, npcId: q.kind === 'npc' ? q.key : null, participant, hidden: !!q.hidden };
      const problem = creatureSpotProblem(getSetup(), c, col, row);
      if (problem) { toast(problem); return; }
      updateSetup((st) => { st.creatures.push({ ...c, position: { col, row, facing: PLACED_FACING }, z: 0 }); });
    }
    if (!q.repeat) ed.creatureQueue.shift();
  } catch (err) {
    showCombatAlert(err.message, { title: `Couldn't put ${q.label} on the map` });
  } finally {
    ed.placingCreature = false;
    renderToolPanel();
  }
}

/** The outline of the object a click would place here (red when it doesn't fit). */
function renderGhost() {
  const ghost = document.querySelector('#mapWrap .dm-map-ghost');
  if (!ghost) return;
  const m = getSetup().map;
  document.querySelectorAll('#mapWrap .bmap-object.dm-editing-hidden').forEach(el => el.classList.remove('dm-editing-hidden'));
  if (ed.tool === 'creatures' && battleCreatures()) {
    // where the picked one would stand -- red where they can't
    const sel = getSetup().creatures.find(x => x.id === ed.creatureId);
    if (!ed.hover || !sel || creatureAt(ed.hover.col, ed.hover.row)) { ghost.innerHTML = ''; return; }
    const r = tokenScreenRect(m, ed.hover.col, ed.hover.row, footprintForSize(sel.participant?.size));
    ghost.innerHTML = `<div class="${creatureSpotProblem(getSetup(), sel, ed.hover.col, ed.hover.row) ? 'dm-ghost-bad' : 'dm-ghost-good'}" style="left:${r.left};top:${r.top};width:${r.width};height:${r.height}"></div>`;
    return;
  }
  if (ed.tool !== 'objects') { ghost.innerHTML = ''; return; }
  const board = { grid: { cols: m.cols, rows: m.rows } };
  const g = ed.gesture;
  if (g?.editing && g.turned) {
    // The object turning under the pointer: its new look, in place of the old one.
    document.querySelector(`#mapWrap .bmap-object[data-object-id="${g.editing}"]`)?.classList.add('dm-editing-hidden');
    const o = objectCentredAt(m, g.cx, g.cy, g.editing);
    ghost.innerHTML = o ? mapObjectHtml(o, objectScreenRect(board, o), 90).replace('class="bmap-object"', 'class="bmap-object dm-ghost-ok"')
      : '<div class="dm-ghost-bad" style="inset:0;opacity:0.4"></div>';
    return;
  }
  if (ed.selectedId) {
    const o = (m.objects || []).find(x => x.id === ed.selectedId);
    if (!o) { ghost.innerHTML = ''; return; }
    const r = objectScreenRect(board, o);
    ghost.innerHTML = `<div class="dm-ghost-good dm-edit-outline" style="left:${r.left};top:${r.top};width:${r.width};height:${r.height}"></div>`;
    return;
  }
  if (g) {
    const o = objectCentredAt(m, g.cx, g.cy);
    if (o) { ghost.innerHTML = mapObjectHtml(o, objectScreenRect(board, o), 90).replace('class="bmap-object"', 'class="bmap-object dm-ghost-ok"'); return; }
  }
  if (!ed.hover || !placing()) { ghost.innerHTML = ''; return; }
  const { col, row } = ed.hover;
  const o = objectAt(m, col, row);
  if (o) {
    ghost.innerHTML = mapObjectHtml(o, objectScreenRect({ grid: { cols: m.cols, rows: m.rows } }, o), 90).replace('class="bmap-object"', 'class="bmap-object dm-ghost-ok"');
  } else {
    // Where it would have gone, clipped to the map, in red.
    const sx = m.rows - 1 - row;
    const [sw, sh] = screenBox();
    const w = Math.min(sw, m.rows - sx), h = Math.min(sh, m.cols - col);
    ghost.innerHTML = `<div class="dm-ghost-bad" style="left:${(sx / m.rows) * 100}%;top:${(col / m.cols) * 100}%;width:${(w / m.rows) * 100}%;height:${(h / m.cols) * 100}%"></div>`;
  }
}

function paint(col, row) {
  const key = `${col},${row}`;
  const current = getSetup().map.marks?.[key];
  const next = ed.terrain === 'clear' ? undefined : ed.terrain;
  if (current === next) return;
  updateSetup(s => {
    s.map.marks = s.map.marks || {};
    if (next) s.map.marks[key] = next; else delete s.map.marks[key];
  });
}

async function onCellClick(col, row) {
  const m = getSetup().map;
  if (ed.tool === 'erase') {
    // the adventure's Pokemon and NPCs too (the user's call, 2026-10-27) -- the DM's own; a player's leaves from their app
    const who = _opts.adventure || battleCreatures() ? creatureAt(col, row) : null;
    // Map setup: off the map, still in the battle
    if (who && battleCreatures()) { updateSetup((st) => { const x = st.creatures.find(y => y.id === who.id); if (x) x.position = null; }); return; }
    if (who) {
      if (dmOwned(who)) removeCreature(who); else toast(`${who.name} is a player's -- they leave from their own app.`);
      return;
    }
    const hit = topObjectAt(m, col, row);
    if (hit) { removeObject(hit); return; } // squares it marked go back to normal unless another object marks them too
    if (m.marks?.[`${col},${row}`]) updateSetup(st => { delete st.map.marks[`${col},${row}`]; });
  }
}

// ---------------------------------------------------------------------------
// Traps: squares marked as a trap -- hidden from the players (their screens and the table draw nothing there) until the
// DM reveals it. map.traps: [{id, name, note, cells: ["col,row", ...], revealed}]. Hidden objects are revealed from here too.
// ---------------------------------------------------------------------------

function trapsNow() {
  const traps = getSetup().map.traps || [];
  return ed.draftTrap && !traps.some(t => t.id === ed.draftTrap.id) ? [...traps, ed.draftTrap] : traps;
}

/** Changes one trap (`fn` gets it to change) -- a draft until it has squares, on the map from then on. A trap whose last
 * square is taken off goes back to being a draft (still picked, so squares can be added again). */
function changeTrap(id, fn) {
  if (ed.draftTrap?.id === id && !(getSetup().map.traps || []).some(t => t.id === id)) {
    fn(ed.draftTrap);
    if (!ed.draftTrap.cells.length) { renderToolPanel(); renderStage(); return; }
    const t = ed.draftTrap;
    ed.draftTrap = null;
    updateSetup(st => { st.map.traps = [...(st.map.traps || []), t]; });
    return;
  }
  updateSetup(st => {
    const t = (st.map.traps || []).find(x => x.id === id);
    if (!t) return;
    fn(t);
    if (!t.cells.length) { ed.draftTrap = { ...t }; st.map.traps = st.map.traps.filter(x => x.id !== id); }
  });
}

function newTrap(cells = []) {
  ed.draftTrap = { id: newId('trap'), name: `Trap ${trapsNow().length + 1}`, note: '', cells, revealed: false };
  ed.trapId = ed.draftTrap.id;
}

/** Traps tool, pointer pressed on (col, row): with no trap picked, a trap's square picks it and an empty square starts a
 * new one; with one picked, a stroke adds squares to it -- or takes them off, when it starts on one of its own. */
function startTrapStroke(e, col, row) {
  const key = `${col},${row}`;
  const under = trapsNow().find(t => t.cells.includes(key));
  if (!ed.trapId) {
    if (under) { ed.trapId = under.id; renderToolPanel(); renderStage(); return; }
    newTrap();
  }
  const id = ed.trapId;
  const adding = !(under && under.id === id);
  const stroke = (c, r) => {
    const k = `${c},${r}`;
    // A square belongs to one trap: added here, it leaves any other.
    if (adding) updateSetup(st => { (st.map.traps || []).forEach(t => { if (t.id !== id) t.cells = t.cells.filter(x => x !== k); }); st.map.traps = (st.map.traps || []).filter(t => t.cells.length); });
    changeTrap(id, t => { t.cells = adding ? [...new Set([...t.cells, k])] : t.cells.filter(x => x !== k); });
  };
  startPainting(e, stroke);
  stroke(col, row);
  renderToolPanel();
}

function renderTrapPanel(panel, hint) {
  const traps = trapsNow();
  const t = traps.find(x => x.id === ed.trapId);
  const hiddenObjs = (getSetup().map.objects || []).filter(o => o.hidden);
  panel.innerHTML = `
    <div class="dm-trap-list">
      ${traps.map(tr => `<div class="dm-trap-row${tr.id === ed.trapId ? ' active' : ''}">
        <button class="dm-trap-pick" data-trap="${tr.id}" data-trap-act="pick" title="${escapeHtml(tr.note || '')}">${tr.revealed ? '⚠' : '🙈'} ${escapeHtml(tr.name)} <small>${tr.cells.length} sq${tr.revealed ? ' · revealed' : ' · hidden'}</small></button>
        <button class="dm-btn small" data-trap="${tr.id}" data-trap-act="reveal" ${tr.cells.length ? '' : 'disabled'}>${tr.revealed ? 'Hide' : 'Reveal'}</button>
        <button class="dm-icon-btn danger" data-trap="${tr.id}" data-trap-act="delete" title="Remove the trap">✕</button></div>`).join('') || '<div class="dm-hint">No traps yet.</div>'}
    </div>
    <button class="dm-btn wide" id="trapNew" style="margin-top:0.4rem">+ New trap</button>
    ${t ? `
    <div class="dm-edit-head" style="margin-top:0.6rem"><b>${escapeHtml(t.name)}</b><small>${t.cells.length ? `${t.cells.length} square(s)` : 'No squares yet -- click the map'}</small></div>
    <div class="dm-field"><label for="trapName">Name</label><input class="dm-input" id="trapName" value="${escapeHtml(t.name)}" maxlength="60"></div>
    <div class="dm-field"><label for="trapNote">What it does <small>(only you see this)</small></label><textarea class="dm-input" id="trapNote" rows="2" maxlength="300">${escapeHtml(t.note || '')}</textarea></div>
    <label class="dm-check"><input type="checkbox" id="trapRevealed" ${t.revealed ? 'checked' : ''} ${t.cells.length ? '' : 'disabled'}>
      <span>Revealed <small>Shown on the players' screens and the table.</small></span></label>
    <button class="dm-btn primary wide" id="trapDone">✓ Done with this trap</button>` : ''}
    ${hiddenObjs.length ? `
    <div class="dm-card-title" style="margin-top:0.8rem">Hidden objects</div>
    ${hiddenObjs.map(o => `<div class="dm-trap-row"><span class="dm-trap-pick">🙈 ${escapeHtml(o.label || o.kind || 'Object')}</span>
      <button class="dm-btn small" data-reveal-obj="${o.id}">Reveal</button></div>`).join('')}` : ''}`;
  hint.textContent = t
    ? `${t.name}: click or drag across squares to add them -- start on one of its own squares to take squares off.`
    : 'Traps: click a square to start a new trap there (or click a trap to pick it). Hidden traps are only on your screen -- you\'re told when a creature walks onto one.';
  panel.querySelectorAll('[data-trap-act]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.trap;
    const act = b.dataset.trapAct;
    if (act === 'pick') { ed.trapId = ed.trapId === id ? null : id; renderToolPanel(); renderStage(); return; }
    if (act === 'reveal') { changeTrap(id, tr => { tr.revealed = !tr.revealed; }); renderToolPanel(); return; }
    const tr = trapsNow().find(x => x.id === id);
    if (!tr || !await showCombatConfirm(`Remove the trap "${tr.name}"?`, { title: 'Remove trap', yesLabel: 'Remove', noLabel: 'Cancel' })) return;
    if (ed.draftTrap?.id === id) ed.draftTrap = null;
    if (ed.trapId === id) ed.trapId = null;
    updateSetup(st => { st.map.traps = (st.map.traps || []).filter(x => x.id !== id); });
    renderToolPanel();
  }));
  document.getElementById('trapNew').addEventListener('click', () => { newTrap(); renderToolPanel(); });
  document.getElementById('trapName')?.addEventListener('change', (e) => { changeTrap(t.id, tr => { tr.name = e.target.value.trim() || 'Trap'; }); renderToolPanel(); });
  document.getElementById('trapNote')?.addEventListener('change', (e) => changeTrap(t.id, tr => { tr.note = e.target.value.trim(); }));
  document.getElementById('trapRevealed')?.addEventListener('change', (e) => { changeTrap(t.id, tr => { tr.revealed = e.target.checked; }); renderToolPanel(); });
  document.getElementById('trapDone')?.addEventListener('click', () => { ed.trapId = null; ed.draftTrap = null; renderToolPanel(); renderStage(); });
  panel.querySelectorAll('[data-reveal-obj]').forEach(b => b.addEventListener('click', () => revealObject(b.dataset.revealObj)));
}

/** Shows a hidden object to the players -- and its squares become difficult / blocked now, if it marks them. */
function revealObject(id) {
  const o = (getSetup().map.objects || []).find(x => x.id === id);
  if (!o) return;
  const next = { ...o };
  delete next.hidden;
  commitObject(next, o);
  renderToolPanel();
}

/** Whether the map editor is drawn in `root` right now (another one may have taken its place -- renderMapEditor). */
export function editorShownIn(root) {
  return !!root?.querySelector('.dm-editor') && root.contains(document.getElementById('mapWrap'));
}

/** A small read-only picture of the map for the setup overview. */
export function mapPreviewHtml(setup) {
  return mapStageHtml(setup, { preview: true });
}
