// The weather on the adventure and battle maps (the user's ask, 2026-12-31): rings on the ground where the rain lands, and
// a short, soft pale yellow glimpse when lightning strikes. On the players' maps and the board screen, only while a map is
// up. What the weather is and when it strikes is the Pi's (pi-server/app/map_weather.py: 'app:map-weather' and
// 'app:map-lightning'), in step with the room's lights; the DM turns it all off with 'Weather on the map' in the top bar.
//
// drawMapWeather(stage, session, rectOf) on every draw of a map (session null: the map is put away). `rectOf(col, row)` is
// where a square is in `stage`. The rings lie over the background and the grid, under the pictures and the tokens.
//
// Each ring is an element that only grows and fades (transform + opacity), so the browser draws nothing again on the way:
// light enough for the phones and the board's TV stick. A hidden map's rings don't run at all.
import { DmAPI } from '../api.js';
import { weatherKindOf } from './move-effects.js';

const DROPS = { rain: 0.16, storm: 0.3 };       // rings per square of the map...
const MOST = { rain: 30, storm: 50 };           // ...but never more than this
const SIZE = [0.5, 1.15];                       // how wide a ring gets, in squares
const SECONDS = { rain: [1.3, 2.1], storm: [0.9, 1.5] };

const CSS = `
  .map-rain { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 1; border-radius: inherit; }
  .map-rain i { position: absolute; aspect-ratio: 1; border-radius: 50%; opacity: 0; transform: translate(-50%, -50%) scale(0.05);
    background: radial-gradient(circle closest-side, transparent 45%, rgba(225,240,255,0.55) 51%, transparent 58%,
      transparent 82%, rgba(10,25,50,0.4) 87%, rgba(235,246,255,0.95) 92%, transparent 100%);
    animation: mapRainRing linear infinite; }
  @keyframes mapRainRing {
    0% { transform: translate(-50%, -50%) scale(0.05); opacity: 0.95; }
    55% { transform: translate(-50%, -50%) scale(0.75); opacity: 0.7; }
    80%, 100% { transform: translate(-50%, -50%) scale(1); opacity: 0; }
  }
  .map-flash { position: absolute; inset: 0; pointer-events: none; z-index: 4; opacity: 0; background: #fff3b8; border-radius: inherit; }
`;

let _state = null;            // {on, weather: 'rain' | 'storm' | null} -- null: not heard yet
const _maps = new Map();      // stage -> {session, rectOf, layer, key, cells}

function _start() {
  if (_state) return;
  _state = { on: false, weather: null };
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  let heard = 0;
  const fetchNow = async () => {
    const at = heard;
    const s = await DmAPI.mapWeather().catch(() => null);
    if (s && at === heard) { _state = s; _drawAll(); } // (a push meanwhile is newer)
  };
  window.addEventListener('app:map-weather', (e) => { heard++; _state = e.detail; _drawAll(); });
  window.addEventListener('app:map-lightning', (e) => _flash(e.detail));
  window.addEventListener('app:live-resync', fetchNow);
  fetchNow();
}

export function drawMapWeather(stage, session, rectOf) {
  if (!stage) return;
  _start();
  if (!session?.board) {
    _maps.get(stage)?.layer?.remove();
    _maps.delete(stage);
    return;
  }
  _maps.set(stage, { ..._maps.get(stage), session, rectOf });
  _draw(stage);
}

function _drawAll() {
  [..._maps.keys()].forEach((stage) => { if (stage.isConnected) _draw(stage); else _maps.delete(stage); });
}

/** The squares it rains on -> [[col, row]]: the whole map's weather, and the zones a move made over it. */
function _rainCells(session) {
  if (!_state.on) return [];
  const zones = new Map();
  (session.weatherZones || []).forEach(z => (z.cells || []).forEach(c => zones.set(c, weatherKindOf(z) === 'rain')));
  if (!_state.weather && ![...zones.values()].includes(true)) return [];
  const { cols, rows } = session.board.grid;
  const cells = [];
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      if (zones.get(`${col},${row}`) ?? !!_state.weather) cells.push([col, row]);
    }
  }
  return cells;
}

const _between = ([a, b]) => a + Math.random() * (b - a);

/** A ring somewhere new (each time it has faded away). */
function _place(ring, map) {
  const [col, row] = map.cells[Math.floor(Math.random() * map.cells.length)];
  const r = map.rectOf(col, row);
  const n = v => parseFloat(v);
  ring.style.left = `${n(r.left) + Math.random() * n(r.width)}%`;
  ring.style.top = `${n(r.top) + Math.random() * n(r.height)}%`;
  ring.style.width = `${n(r.width) * _between(SIZE)}%`;
}

function _draw(stage) {
  const map = _maps.get(stage);
  const cells = _rainCells(map.session);
  const kind = _state.weather || 'rain';
  const { cols, rows } = map.session.board.grid;
  const key = cells.length ? `${kind}|${cols}x${rows}|${cells.join(' ')}` : '';
  if (map.key === key) return; // the same rain: it goes on undisturbed
  map.key = key;
  map.cells = cells;
  map.layer?.remove();
  map.layer = null;
  if (!cells.length) return;
  const layer = map.layer = document.createElement('div');
  layer.className = 'map-rain';
  const count = Math.max(2, Math.min(MOST[kind], Math.round(cells.length * DROPS[kind])));
  for (let i = 0; i < count; i++) {
    const ring = document.createElement('i');
    const seconds = _between(SECONDS[kind]);
    ring.style.animationDuration = `${seconds}s`;
    ring.style.animationDelay = `${-Math.random() * seconds}s`; // (already raining, not all starting at once)
    _place(ring, map);
    layer.appendChild(ring);
  }
  layer.addEventListener('animationiteration', (e) => { if (_maps.get(stage)?.layer === layer) _place(e.target, _maps.get(stage)); });
  stage.appendChild(layer);
}

/** Lightning: `flashes` glimpses, `every` ms apart, over the whole map. */
function _flash({ flashes = 2, every = 600 } = {}) {
  _maps.forEach((map, stage) => {
    if (!stage.isConnected || !stage.offsetParent || stage.querySelector(':scope > .map-flash')) return;
    const el = document.createElement('div');
    el.className = 'map-flash';
    stage.appendChild(el);
    el.animate([{ opacity: 0 }, { opacity: 0.42, offset: 0.12 }, { opacity: 0.12, offset: 0.5 }, { opacity: 0 }],
      { duration: every, iterations: flashes }).finished.catch(() => {}).then(() => el.remove());
  });
}
