// DM console -- the 💡 in the top bar: the light scenes for the Hue lights over the table (the user's ask, 2026-12-29). In
// the top bar rather than a module, so a scene is two clicks away whatever the DM has open. The scenes and their colours
// are the Pi's (pi-server/app/lights.py SCENES); without the lights set up there, there's no button.
import { DmAPI } from '../api.js';
import { escapeHtml, toast } from './dm-common.js';
import { openLightsEditor } from './lights-editor.js'; // EDITOR

export async function initLights(box) {
  let state = await DmAPI.lights().catch(() => null);
  if (!state?.setUp) return;
  box.innerHTML = '<button class="dm-lights-btn" title="The room\'s lights">💡 Lights</button><div class="dm-lights-pop" hidden></div>';
  box.hidden = false;
  const pop = box.querySelector('.dm-lights-pop');

  const draw = () => {
    box.querySelector('.dm-lights-btn').classList.toggle('off', !state.on);
    pop.innerHTML = `<label class="dm-lights-switch"><span>${state.on ? 'On' : 'Off -- the app leaves the lights alone'}</span><input type="checkbox" role="switch" ${state.on ? 'checked' : ''}></label>
      ${state.problem ? `<div class="dm-lights-off">${escapeHtml(state.problem)}</div>` : ''}${state.connected ? '' : `<div class="dm-lights-off">${escapeHtml(state.reason || "Homey can't be reached.")}</div>`}
      <div class="dm-lights-grid">${state.scenes.map(s => `
        <button data-scene="${escapeHtml(s.name)}" ${state.on ? '' : 'disabled'} class="${s.name === state.scene ? 'active' : ''}" style="--light:${escapeHtml(s.color)}">${escapeHtml(s.label)}</button>`).join('')}</div>
      <button class="dm-btn small dm-lights-edit" data-edit>✎ Edit scenes</button>`; // EDITOR
  };
  const refresh = async () => { state = await DmAPI.lights().catch(() => null) || state; draw(); };
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const close = () => { pop.hidden = true; document.removeEventListener('pointerdown', outside, true); };

  box.querySelector('.dm-lights-btn').addEventListener('click', () => {
    if (!pop.hidden) { close(); return; }
    pop.hidden = false;
    document.addEventListener('pointerdown', outside, true);
    draw();
    refresh(); // (another console may have set one, or Homey gone away)
  });
  pop.addEventListener('change', async (e) => {
    if (!e.target.matches('.dm-lights-switch input')) return;
    try { state = await DmAPI.switchLights(e.target.checked); draw(); } catch (err) { toast(`Lights: ${err.message}`); refresh(); }
  });
  draw();
  pop.addEventListener('click', async (e) => {
    if (e.target.closest('[data-edit]')) { close(); await refresh(); openLightsEditor(state); return; } // EDITOR
    const scene = e.target.closest('[data-scene]')?.dataset.scene;
    if (!scene) return;
    try {
      state = await DmAPI.setLights(scene);
      draw();
    } catch (err) { toast(`Lights: ${err.message}`); refresh(); }
  });
}
