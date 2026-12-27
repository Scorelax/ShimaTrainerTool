// A player's Pokemon evolving, played on another screen along with their phone (the user's call, 2026-11-28): the
// display (js/pages/display.js) and, when the DM watches, the DM console (js/dm/evolution-watch.js). The evolving phone
// cues it all (routes_pokemon.py's evolution-cue, pushed as 'app:evolution-video').
//
// With a video for the pair: 'prepare' (the form is open -- the clip is fetched whole into memory meanwhile, like the
// phone does), 'play' as the phone fades into it -- this screen fades in with it, muted (the music comes from the
// phone), and fades back to whatever is underneath when it ends -- and 'stop' when it's over, cancelled or failed.
// Without one: 'default-start' (the Pokemon as it is), 'default-flash' (a white-blue glow with the evolved one under
// it), 'default-end'. ('open', the form opening, is for the DM console only.)
import { spriteMediaHtml, prefetchSprite } from './sprite-media.js';

const FADE_MS = 600;
const HOLD_MS = 12000; // the longest the video's last frame waits for the phone's finish sound
const DEFAULT_FLASH_MS = 600;
const LATE_MS = 2500;  // a screen this far behind the phone's 'play' catches up (catchUp)

const CSS = `
  .evo-player {
    position: fixed; inset: 0; background: #000; z-index: 50;
    display: flex; align-items: center; justify-content: center;
    opacity: 0; pointer-events: none; transition: opacity 0.6s ease;
  }
  .evo-player.visible { opacity: 1; }
  .evo-player-video { width: 100%; height: 100%; object-fit: contain; }
  .evo-player-video[hidden] { display: none; }
  /* no video for the pair: the Pokemon, a white-blue glow, the evolved one */
  .evo-player-default {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3vh;
    background: radial-gradient(circle at 50% 42%, #1d2c50 0%, #070a14 72%);
  }
  .evo-player-default[hidden] { display: none; }
  .evo-player-pic { width: 52vh; height: 52vh; display: flex; align-items: center; justify-content: center; }
  .evo-player-pic img, .evo-player-pic video { max-width: 100%; max-height: 100%; object-fit: contain; filter: drop-shadow(0 0 40px rgba(150, 205, 255, 0.45)); }
  .evo-player-flash {
    position: absolute; inset: 0; opacity: 0; transition: opacity 0.6s ease;
    background: radial-gradient(circle at 50% 42%, #ffffff 0%, #e6f5ff 45%, #a8dbff 100%);
  }
  .evo-player-flash.on { opacity: 1; }`;

/**
 * A player put into `host`, unseen until something plays. Give it the cues with handle(cue).
 * onShow: it starts to fade in. onFinish: it starts to fade out, for good (not when a newer one takes over).
 * catchUp: a cue may be handed over late, with `startedAt` (Date.now() when it came) -- the video then starts from
 * where the phone is by now.
 */
export function createEvolutionPlayer({ host = document.body, onShow = null, onFinish = null, catchUp = false } = {}) {
  if (!document.getElementById('evoPlayerCss')) {
    const style = document.createElement('style');
    style.id = 'evoPlayerCss';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const overlay = document.createElement('div');
  overlay.className = 'evo-player';
  overlay.innerHTML = `
    <video class="evo-player-video" playsinline muted disablepictureinpicture></video>
    <div class="evo-player-default" hidden><div class="evo-player-pic"></div><div class="evo-player-flash"></div></div>`;
  host.appendChild(overlay);
  const video = overlay.querySelector('.evo-player-video');
  const box = overlay.querySelector('.evo-player-default');
  const pic = overlay.querySelector('.evo-player-pic');
  const flash = overlay.querySelector('.evo-player-flash');

  let evo = null;        // { key, url, blobUrl, ready } -- the clip fetched
  let playing = null;    // the key of the one on the screen
  let endNow = null;     // ends the one on the screen early
  let latest = 0;        // which playing is the latest (an older one's ending leaves a newer one alone)
  let defaultCap = null;

  function show() {
    overlay.classList.add('visible');
    onShow?.();
  }

  function prepare(key, url) {
    if (!url) return null;
    if (evo?.key === key && evo.url === url) return evo;
    drop();
    const prepared = { key, url, blobUrl: null, ready: null };
    prepared.ready = fetch(url)
      .then(res => (res.ok ? res.blob() : null))
      .then((blob) => { if (blob && evo === prepared) prepared.blobUrl = URL.createObjectURL(blob); })
      .catch(() => {});
    evo = prepared;
    return evo;
  }

  /** The clip fetched let go (not while it's on the screen). */
  function drop() {
    if (evo?.blobUrl && playing !== evo.key) URL.revokeObjectURL(evo.blobUrl);
    evo = null;
  }

  async function play(key, url, startedAt) {
    if (!url) return;
    if (playing) endNow?.(); // another one still on: that one ends
    const clip = prepare(key, url); // fetched at 'prepare' -- or now, if this screen missed that
    const run = ++latest;
    playing = key;
    box.hidden = true;
    video.hidden = false;
    let stopped = false;
    const stop = new Promise((resolve) => { endNow = () => { stopped = true; resolve(); }; });
    const wait = (ms, ...also) => Promise.race([new Promise(r => setTimeout(r, ms)), stop, ...also]);

    // the whole clip if it comes in time, else played straight from the Pi
    await wait(12000, clip.ready);
    if (stopped) { finish(clip, run); return; }
    video.src = clip.blobUrl || clip.url;
    video.muted = true;
    await wait(15000, new Promise((resolve) => {
      if (video.readyState >= 3) { resolve(); return; }
      video.addEventListener('canplay', resolve, { once: true });
      video.addEventListener('error', resolve, { once: true });
    }));
    if (stopped) { finish(clip, run); return; }

    const behind = catchUp && startedAt ? Date.now() - startedAt : 0;
    if (behind > LATE_MS && isFinite(video.duration)) {
      video.currentTime = Math.min(behind / 1000, Math.max(0, video.duration - 0.1));
    }
    show();
    await wait(500);
    try { await video.play(); } catch (err) { console.warn('[Evolution] The video would not play:', err); }
    // to its end -- or a stall / 'stop' / a cap of its own length and a bit, so this screen never stays on it
    const cap = isFinite(video.duration) && video.duration > 0 ? (video.duration + 5) * 1000 : 60000;
    await wait(cap, new Promise((resolve) => {
      if (video.ended) { resolve(); return; }
      video.addEventListener('ended', resolve, { once: true });
      video.addEventListener('error', resolve, { once: true });
    }));
    // held on its last frame until the phone's finish sound is over (its 'stop', as the phone fades back -- the user's
    // call, 2026-12-01), or HOLD_MS if that never comes
    await wait(HOLD_MS);
    finish(clip, run);
  }

  function finish(clip, run) {
    if (run !== latest) { if (clip.blobUrl && evo !== clip) URL.revokeObjectURL(clip.blobUrl); return; } // a newer one is on
    overlay.classList.remove('visible');
    playing = null;
    endNow = null;
    setTimeout(() => {
      if (run !== latest) return; // another one started meanwhile
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (clip.blobUrl) URL.revokeObjectURL(clip.blobUrl);
      if (evo === clip) evo = null;
    }, FADE_MS);
    onFinish?.();
  }

  /** No video for the pair: step by step as the phone cues it, with a cap of its own so this screen never stays on it. */
  function playDefault({ stage, key, fromName, toName, fromImage, toImage }) {
    const id = `default:${key}`;
    if (stage === 'default-start') {
      if (playing) endNow?.(); // a video still on: that one ends
      const run = ++latest;
      playing = id;
      endNow = () => finishDefault(run);
      video.pause();
      video.hidden = true;
      box.hidden = false;
      flash.classList.remove('on');
      pic.innerHTML = spriteMediaHtml(fromImage || 'assets/Pokeball.png', fromName || '', '', '', { full: true });
      if (toImage) prefetchSprite(toImage, { full: true });
      void overlay.offsetWidth; // laid out first, so it fades in
      show();
      clearTimeout(defaultCap);
      defaultCap = setTimeout(() => finishDefault(run), 40000);
      return;
    }
    if (playing !== id) return;
    if (stage === 'default-flash') {
      const run = latest;
      flash.classList.add('on');
      setTimeout(() => {
        if (run !== latest) return;
        pic.innerHTML = spriteMediaHtml(toImage || 'assets/Pokeball.png', toName || '', '', '', { full: true });
        setTimeout(() => flash.classList.remove('on'), 150);
      }, DEFAULT_FLASH_MS);
    } else if (stage === 'default-end') {
      finishDefault(latest);
    }
  }

  function finishDefault(run) {
    if (run !== latest || !playing) return;
    clearTimeout(defaultCap);
    overlay.classList.remove('visible');
    playing = null;
    endNow = null;
    setTimeout(() => {
      if (run !== latest) return; // another one started meanwhile
      box.hidden = true;
      pic.innerHTML = '';
      flash.classList.remove('on');
      video.hidden = false;
    }, FADE_MS);
    onFinish?.();
  }

  return {
    handle(cue) {
      const { stage, key, url, startedAt } = cue || {};
      if (stage === 'prepare') prepare(key, url);
      else if (stage === 'play') play(key, url, startedAt);
      else if (stage === 'stop') {
        if (playing && playing === key) endNow?.();
        else if (evo?.key === key) drop();
      } else if (stage?.startsWith('default-')) playDefault(cue);
    },
    /** Whatever is on ends now, and a clip fetched is let go. */
    close() {
      if (playing) endNow?.();
      else drop();
    },
  };
}
