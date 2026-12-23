// Device-level app settings, persisted in localStorage (per-device, not per-trainer)

const STORAGE_KEY = 'appSettings';

const DEFAULTS = {
  volume: 80,           // 0-100
  syncMusic: true,
  idleSplashMinutes: 10, // 5-30
  animatedSprites: true
};

export function getSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return { ...DEFAULTS, ...stored };
  } catch (e) {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const merged = { ...getSettings(), ...patch };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  return merged;
}

// The trainer this device logs in as (the user's call, 2026-12-23): set by a login with the right PIN, so Continue
// Journey goes straight in from then on, until the start screen's Settings forget it.
const TRAINER_KEY = 'deviceTrainer';

export function rememberedTrainer() {
  try { return localStorage.getItem(TRAINER_KEY) || ''; } catch (e) { return ''; }
}

export function rememberTrainer(name) {
  try { localStorage.setItem(TRAINER_KEY, name); } catch (e) { /* not kept: the list and the PIN next time */ }
}

export function forgetTrainer() {
  try { localStorage.removeItem(TRAINER_KEY); } catch (e) { /* nothing kept */ }
}
