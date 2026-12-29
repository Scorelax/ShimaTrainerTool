// DM console -- ✎ Edit scenes in the 💡 panel (lights.js): the light scenes changed, added and removed right here, with the
// lights in the room following along (the user's ask, 2026-12-29). Meant to be taken away again once the scenes are settled
// -- how is written at the top of the scene table in pi-server/app/lights.py. Every change saves by itself.
import { DmAPI } from '../api.js';
import { escapeHtml, openDmModal, toast } from './dm-common.js';
import { showCombatConfirm } from '../utils/combat-alert.js';

const PREVIEW_MS = 200; // the lights follow a slider this often at most
const SAVE_MS = 600;

const isWhite = s => s.temperature !== undefined;
// Roughly what the light looks like, on the screen
const cssColor = s => (isWhite(s) ? whiteCss(s.temperature) : `hsl(${Math.round(s.hue * 360)} 100% ${Math.round(100 - s.saturation * 50)}%)`);
const whiteCss = t => `color-mix(in srgb, #ffb765 ${Math.round(t * 100)}%, #d6e6ff)`;

/** The editor over `state` (DmAPI.lights()). */
export function openLightsEditor(state) {
  let scenes = state.scenes.map(({ color, ...s }) => s);
  let picked = Math.max(0, scenes.findIndex(s => s.name === state.scene));
  let body = null;
  let previewTimer = null;
  let saveTimer = null;
  let saving = Promise.resolve();
  let complained = false;
  let shown = null; // the scene on the lights since the editor opened

  // Colour / White is a switch: the one that's off is kept in `other`, so nothing set up there is lost
  const tone = s => (isWhite(s) ? { temperature: s.temperature } : { hue: s.hue, saturation: s.saturation });
  const switchTone = (s) => {
    const on = s.other || (isWhite(s) ? { hue: 0.08, saturation: 0.9 } : { temperature: 0.8 });
    const off = tone(s);
    Object.keys(off).forEach(k => delete s[k]);
    Object.assign(s, on, { other: off });
  };
  const light = s => (isWhite(s) ? { dim: s.dim, temperature: s.temperature } : { dim: s.dim, hue: s.hue, saturation: s.saturation });
  const show = () => {
    previewTimer = null;
    const s = scenes[picked];
    if (!s) return;
    shown = s;
    DmAPI.previewLights(light(s)).then(() => { complained = false; })
      .catch((err) => { if (!complained) toast(`Lights: ${err.message}`); complained = true; }); // (once, not for every step)
  };
  const preview = () => { previewTimer ??= setTimeout(show, PREVIEW_MS); };
  // One save at a time, in order; a new scene gets its name (the Pi's) from the answer
  const save = () => {
    saveTimer = null;
    const sent = scenes.slice();
    saving = saving.then(async () => {
      try {
        const res = await DmAPI.saveLightScenes(sent.map(s => ({ ...s, label: s.label.trim() || 'Scene' })));
        sent.forEach((s, i) => { s.name = res.scenes[i]?.name || s.name; });
      } catch (err) { toast(`Not saved: ${err.message}`); }
    });
  };
  const changed = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, SAVE_MS); };

  const paint = () => { // the colours on the screen, without drawing the form again under the slider being dragged
    const s = scenes[picked];
    const btn = body.querySelector(`[data-pick="${picked}"]`);
    btn?.style.setProperty('--light', cssColor(s));
    if (btn) btn.textContent = s.label || '…';
    const sw = body.querySelector('.dm-led-swatch');
    if (sw) { sw.style.background = cssColor(s); sw.style.opacity = 0.25 + s.dim * 0.75; }
    body.querySelectorAll('[data-slide]').forEach((i) => {
      const k = i.dataset.slide;
      i.nextElementSibling.textContent = Number(s[k]).toFixed(2);
      i.style.background = k === 'hue' ? 'linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)'
        : k === 'temperature' ? `linear-gradient(90deg, ${whiteCss(0)}, ${whiteCss(1)})`
          : k === 'saturation' ? `linear-gradient(90deg, #fff, hsl(${Math.round(s.hue * 360)} 100% 50%))` : 'linear-gradient(90deg, #15162a, #fff)';
    });
  };
  const slider = (key, label) => `<label class="dm-led-row"><span>${label}</span>
    <input type="range" min="0" max="1" step="0.01" data-slide="${key}" value="${scenes[picked][key]}"><output></output></label>`;
  const draw = () => {
    const s = scenes[picked];
    body.innerHTML = `
      <div class="dm-led">
        <div class="dm-led-list">
          ${scenes.map((x, i) => `<button data-pick="${i}" class="${i === picked ? 'active' : ''}" style="--light:${cssColor(x)}">${escapeHtml(x.label)}</button>`).join('')}
          <button class="dm-btn small" data-do="new">＋ New scene</button>
        </div>
        <div class="dm-led-form">
          <input class="dm-input" data-label maxlength="40" value="${escapeHtml(s.label)}" placeholder="Name (an emoji works too)">
          <div class="dm-led-swatch"></div>
          <div class="dm-seg two">
            <button data-mode="color" class="${isWhite(s) ? '' : 'active'}">🎨 Colour</button>
            <button data-mode="white" class="${isWhite(s) ? 'active' : ''}">⚪ White</button>
          </div>
          ${isWhite(s) ? slider('temperature', 'Warmth') : slider('hue', 'Colour') + slider('saturation', 'Strength')}
          ${slider('dim', 'Brightness')}
          ${s.effect ? '<div class="dm-hint">Lightning strikes on top of this light: one light flashes pale yellow, every 20 seconds at first, then 40, then after 1 minute, 2 minutes, 3 minutes… No strikes while you edit.</div>'
    : '<div><button class="dm-btn small danger" data-do="delete">Delete scene</button></div>'}
        </div>
      </div>`;
    paint();
  };

  const onClick = async (e) => {
    const pick = e.target.closest('[data-pick]');
    const mode = e.target.closest('[data-mode]')?.dataset.mode;
    const what = e.target.closest('[data-do]')?.dataset.do;
    const s = scenes[picked];
    if (pick) { picked = Number(pick.dataset.pick); draw(); preview(); } else if (mode && (mode === 'white') !== isWhite(s)) {
      switchTone(s);
      draw(); preview(); changed();
    } else if (what === 'new') {
      // Starts as the one open now, so a scene close to another is a small change away
      scenes.push({ label: 'New scene', ...light(s), ...(s.other ? { other: { ...s.other } } : {}) });
      picked = scenes.length - 1;
      draw(); preview(); changed();
      body.querySelector('[data-label]').select();
    } else if (what === 'delete') {
      if (scenes.filter(x => !x.effect).length < 2) { toast('Keep at least one scene.'); return; }
      if (!await showCombatConfirm(`Delete the light scene "${s.label}"?`, { title: 'Delete scene', yesLabel: 'Delete', noLabel: 'Keep' })) return;
      scenes = scenes.filter(x => x !== s);
      picked = Math.min(picked, scenes.length - 1);
      draw(); preview(); changed();
    }
  };
  const onInput = (e) => {
    const s = scenes[picked];
    if (e.target.matches('[data-label]')) { s.label = e.target.value; paint(); changed(); }
    if (e.target.matches('[data-slide]')) { s[e.target.dataset.slide] = Number(e.target.value); paint(); preview(); changed(); }
  };

  return openDmModal({
    title: '💡 Light scenes',
    html: '',
    buttons: [
      { label: 'Back to the start scenes', kind: 'danger', keepOpen: true, onClick: async () => {
        if (!await showCombatConfirm('Undo every change and put the scenes back as they were at the start? Scenes you added are removed.',
          { title: 'Light scenes', yesLabel: 'Put them back', noLabel: 'Cancel' })) return false;
        clearTimeout(saveTimer);
        saveTimer = null;
        await saving;
        try { scenes = (await DmAPI.saveLightScenes(null)).scenes.map(({ color, ...s }) => s); } catch (err) { toast(err.message); return false; }
        picked = 0;
        draw(); preview();
        return false;
      } },
      { label: 'Done', kind: 'primary', value: true },
    ],
    onOpen: (b) => {
      body = b;
      body.addEventListener('click', onClick);
      body.addEventListener('input', onInput);
      draw();
    },
  }).then(async () => {
    if (saveTimer) { clearTimeout(saveTimer); save(); }
    await saving;
    if (previewTimer) { clearTimeout(previewTimer); shown = scenes[picked]; if (!shown.effect) show(); }
    // Left on the lightning scene: its strikes start now (a preview is only the light)
    if (shown?.effect && state.on) await DmAPI.setLights(shown.name).catch(err => toast(`Lights: ${err.message}`));
  });
}
