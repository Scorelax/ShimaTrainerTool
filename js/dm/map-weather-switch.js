// DM console -- the 'Weather on the map' switch in the top bar, next to the lights (the user's ask, 2026-12-31): rain and
// lightning on the players' adventure and battle maps and the board screen (js/utils/map-weather.js draws them,
// pi-server/app/map_weather.py decides). Off for a cave or indoors.
import { DmAPI } from '../api.js';
import { toast } from './dm-common.js';

export async function initMapWeatherSwitch(box) {
  let state = await DmAPI.mapWeather().catch(() => null);
  if (!state) return;
  box.innerHTML = '<span>Weather on the map</span><input type="checkbox" role="switch">';
  box.title = 'Rain and lightning on the adventure and battle maps. Turn it off in a cave or indoors.';
  box.hidden = false;
  const input = box.querySelector('input');
  const show = (s) => { if (s) state = s; input.checked = state.on; };
  input.addEventListener('change', async () => {
    try { show(await DmAPI.switchMapWeather(input.checked)); } catch (err) { show(); toast(`Weather on the map: ${err.message}`); }
  });
  window.addEventListener('app:map-weather', (e) => show(e.detail)); // (another console switched it)
  window.addEventListener('app:live-resync', async () => show(await DmAPI.mapWeather().catch(() => null)));
  show();
}
