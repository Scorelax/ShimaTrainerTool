// Audio Manager - Singleton for background music and sound effects
import { MusicAPI } from '../api.js';
import { getSettings } from './settings.js';

const AUDIO_PATH = 'assets/';

// Tracks eligible for cross-device sync (looping page-background music only —
// not sfx, not the one-shot Evolution intro).
const SYNCABLE_TRACKS = ['Index', 'ContinueJourney', 'NewJourney'];

const REMAINING_TRACKS = [
  'NewJourney', 'FindPokemon',
  'NewPokemon', 'EvolutionStart', 'Evolution', 'EvolutionFinish',
  'LevelUp', 'NewItem', 'Berry', 'GymBadge', 'PokeCenter'
];

// Must stay comfortably under the server's STALE_AFTER_SECONDS (40s in
// routes_music.py) so a listener's presence never lapses between beats.
const HEARTBEAT_INTERVAL_MS = 15000;

class AudioManager {
  constructor() {
    this.bgAudio = null;
    this.currentTrack = null;
    this.pendingTransition = null;
    this.cache = {};
    this.volume = 0.8; // 0-1, set from saved settings at app start via setVolume()
    this.syncedTrack = null; // track name currently joined server-side, if any
    this.heartbeatTimer = null;
    // Bumped by stopBg() on every real track change, so an in-flight
    // playBgSynced() network round-trip can tell it's been superseded by a
    // newer navigation and avoid clobbering whatever's playing now.
    this._navToken = 0;
  }

  setVolume(percent) {
    this.volume = Math.max(0, Math.min(100, percent)) / 100;
    if (this.bgAudio) this.bgAudio.volume = this.volume;
  }

  _preloadTrack(track) {
    return new Promise((resolve) => {
      const audio = new Audio(`${AUDIO_PATH}${track}.mp3`);
      audio.preload = 'auto';
      const done = () => { clearTimeout(timer); resolve(); };
      audio.addEventListener('canplaythrough', done, { once: true });
      audio.addEventListener('error', done, { once: true });
      // Timeout fallback — don't block the app if audio stalls
      const timer = setTimeout(done, 3000);
      this.cache[track] = audio;
    });
  }

  async preloadPriority() {
    // Load Index first so landing page music is ready before display
    await this._preloadTrack('Index');
    // Then load ContinueJourney next, followed by the rest in parallel (non-blocking)
    this._preloadTrack('ContinueJourney').then(() => {
      Promise.all(REMAINING_TRACKS.map(track => this._preloadTrack(track)));
    });
  }

  _getAudio(trackName) {
    const audio = this.cache[trackName]
      ? this.cache[trackName].cloneNode()
      : new Audio(`${AUDIO_PATH}${trackName}.mp3`);
    audio.volume = this.volume;
    return audio;
  }

  playBg(trackName, { loop = true, onEnded } = {}) {
    if (this.currentTrack === trackName) return;
    this.stopBg();

    const audio = this._getAudio(trackName);
    audio.loop = loop;
    if (onEnded) {
      audio.addEventListener('ended', onEnded, { once: true });
    }
    this.bgAudio = audio;
    this.currentTrack = trackName;
    audio.play().catch(() => {});
  }

  /**
   * Like playBg(), but for the 3 shared page-background tracks: joins the
   * server's shared "when did this track start looping" anchor so every
   * device hears roughly the same point in the loop, instead of everyone
   * starting from 0. Falls back to plain playBg() if sync is disabled, the
   * track isn't eligible, or the server request fails.
   */
  async playBgSynced(trackName) {
    if (this.currentTrack === trackName) return;
    if (!SYNCABLE_TRACKS.includes(trackName) || !getSettings().syncMusic) {
      return this.playBg(trackName);
    }

    try {
      const requestSentAt = Date.now();
      const tokenBeforeRequest = this._navToken;
      const result = await MusicAPI.sync(trackName);
      const responseReceivedAt = Date.now();

      // A newer navigation/track change already happened while this request
      // was in flight -- don't let this stale response override it.
      if (this._navToken !== tokenBeforeRequest) return;

      const startedAt = new Date(result.startedAt).getTime();
      const serverNow = new Date(result.serverNow).getTime();
      if (isNaN(startedAt) || isNaN(serverNow)) throw new Error('Invalid sync response');

      // Client and server clocks aren't assumed to agree. Estimate the
      // offset NTP-style: assume the server captured serverNow at roughly
      // the midpoint of this round trip, so "server clock - client clock"
      // is serverNow minus what the client's clock read at that midpoint.
      const roundTripMs = responseReceivedAt - requestSentAt;
      const clockOffsetMs = serverNow - (requestSentAt + roundTripMs / 2);

      this.stopBg();
      const myToken = this._navToken; // fresh token for the track we're committing to
      const audio = this._getAudio(trackName);
      audio.loop = true;

      const seekAndPlay = () => {
        if (this._navToken !== myToken) return; // superseded before metadata loaded
        const nowOnServerClock = Date.now() + clockOffsetMs;
        const elapsedSeconds = (nowOnServerClock - startedAt) / 1000;
        const offset = audio.duration > 0
          ? ((elapsedSeconds % audio.duration) + audio.duration) % audio.duration
          : 0;
        audio.currentTime = offset;
        audio.play().catch(() => {});
      };
      if (audio.readyState >= 1 /* HAVE_METADATA */) {
        seekAndPlay();
      } else {
        audio.addEventListener('loadedmetadata', seekAndPlay, { once: true });
      }

      this.bgAudio = audio;
      this.currentTrack = trackName;
      this.syncedTrack = trackName;

      // Keep this listener's presence alive server-side so the room isn't
      // mistaken for empty while still occupied (see routes_music.py).
      this.heartbeatTimer = setInterval(() => {
        if (this._navToken !== myToken) {
          clearInterval(this.heartbeatTimer);
          return;
        }
        MusicAPI.sync(trackName).catch(() => {});
      }, HEARTBEAT_INTERVAL_MS);
    } catch (e) {
      console.warn(`[Audio] Sync failed for ${trackName}, playing locally:`, e.message);
      this.playBg(trackName);
    }
  }

  stopBg() {
    this._navToken++;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.syncedTrack) {
      MusicAPI.leave(this.syncedTrack);
      this.syncedTrack = null;
    }
    if (this.pendingTransition) {
      clearTimeout(this.pendingTransition);
      this.pendingTransition = null;
    }
    if (this.bgAudio) {
      this.bgAudio.pause();
      this.bgAudio.currentTime = 0;
      this.bgAudio = null;
      this.currentTrack = null;
    }
  }

  playSfx(trackName) {
    const audio = this._getAudio(trackName);
    audio.play().catch(() => {});
  }

  playSfxAndWait(trackName) {
    return new Promise((resolve) => {
      const audio = this._getAudio(trackName);
      audio.addEventListener('ended', resolve, { once: true });
      audio.addEventListener('error', resolve, { once: true });
      audio.play().catch(() => resolve());
    });
  }

  playEvolutionSequence() {
    // Already on (the evolution page started it, and the stat form asks again): it carries on instead of starting over
    // (the user's call, 2026-12-01) -- only nudged if the browser held it back before a tap.
    if ((this.currentTrack === 'EvolutionStart' || this.currentTrack === 'Evolution') && this.bgAudio) {
      if (this.bgAudio.paused && !this.bgAudio.ended) this.bgAudio.play().catch(() => {});
      return;
    }
    this.stopBg();
    this.playBg('EvolutionStart', {
      loop: false,
      onEnded: () => {
        if (this.currentTrack === 'EvolutionStart') {
          this.currentTrack = null;
          this.playBg('Evolution');
        }
      }
    });
  }
}

export const audioManager = new AudioManager();

// In-app navigation already leaves via stopBg() (called at the start of
// every route render). This covers the tab/app actually closing, which
// never runs that code path -- pagehide is the reliable modern event for
// it (unlike beforeunload, which mobile Safari often skips).
window.addEventListener('pagehide', () => {
  if (audioManager.syncedTrack) {
    MusicAPI.leave(audioManager.syncedTrack);
  }
});
