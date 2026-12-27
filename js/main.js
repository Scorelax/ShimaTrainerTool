// Main Application Entry Point
import { PokemonAPI, TrainerAPI } from './api.js';
import { renderIndex, attachIndexListeners } from './pages/index.js';
import { renderContinueJourney, attachContinueJourneyListeners } from './pages/continue-journey.js';
import { renderTrainerCard, attachTrainerCardListeners } from './pages/trainer-card.js';
import { renderTrainerInfo, attachTrainerInfoListeners } from './pages/trainer-info.js';
import { renderEditTrainer, attachEditTrainerListeners } from './pages/edit-trainer.js';
import { renderPokemonCard, attachPokemonCardListeners } from './pages/pokemon-card.js';
import { renderEditPokemon, attachEditPokemonListeners } from './pages/edit-pokemon.js';
import { renderMyPokemon, attachMyPokemonListeners } from './pages/my-pokemon.js';
import { renderNewJourney, attachNewJourneyListeners } from './pages/new-journey.js';
import { renderNewPokemon, attachNewPokemonListeners } from './pages/new-pokemon.js';
import { renderPokemonForm, attachPokemonFormListeners } from './pages/pokemon-form.js';
import { renderEvolution, attachEvolutionListeners, leaveEvolution } from './pages/evolution.js';
import { renderCombat, attachCombatListeners } from './pages/combat.js';
import { renderCombatWip, attachCombatWipListeners, leaveCombatWip } from './pages/combat-wip.js';
import { mountPlayerPokedex } from './pokedex/player-pokedex.js';
import { mountPlayerPokenav } from './pages/player-pokenav.js';
import { showToast, showError } from './utils/notifications.js';
import { audioManager } from './utils/audio.js';
import { getSettings, rememberedTrainer } from './utils/settings.js';
import { initIdleSplash } from './utils/idle-splash.js';
import { hasOldRows } from './utils/owned-pokemon.js';
import { hasOldTrainerRow } from './utils/trainer-data.js';
import { initLiveUpdates } from './utils/live-updates.js';
import './utils/keyboard-room.js';

/** Whether sessionStorage still holds the move list as the old 9-cell rows. */
function hasOldMoveRows() {
  try { return Array.isArray(JSON.parse(sessionStorage.getItem('moves') || '[]')[0]); } catch { return false; }
}

// ============================================================================
// APPLICATION STATE
// ============================================================================

const AppState = {
  currentRoute: 'index'
};

// Routes whose render method calls audioManager.playBg()/playBgSynced()
// itself -- see the comment on Router.render() for why this matters.
const ROUTES_WITH_OWN_MUSIC = new Set([
  'index', 'continue-journey', 'new-journey', 'new-pokemon', 'pokemon-form'
]);

// Self-uploaded per-species cry, played once on entering that Pokemon's
// card page. Unlike audioManager's tracks these aren't bundled assets, so
// this builds the URL itself rather than going through playSfx() -- same
// filename sanitization as the sprite/evolution-video lookups on the Pi
// (lowercase, non-alphanumeric collapsed to a hyphen), and a plain
// fetch-and-ignore-failure if the file doesn't exist there.
function playPokemonCry(pokemonName) {
  const sanitized = pokemonName.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!sanitized) return;

  const audio = new Audio(`${window.location.origin}/cries/${sanitized}.mp3`);
  audio.volume = getSettings().volume / 100;
  audio.play().catch(() => {});
}

// ============================================================================
// ROUTER
// ============================================================================

class Router {
  constructor() {
    this.routes = {
      index: this.renderIndex.bind(this),
      'continue-journey': this.renderContinueJourney.bind(this),
      'trainer-card': this.renderTrainerCard.bind(this),
      'conduit-card': this.renderConduitCard.bind(this),
      'trainer-info': this.renderTrainerInfo.bind(this),
      'edit-trainer': this.renderEditTrainer.bind(this),
      'my-pokemon': this.renderMyPokemon.bind(this),
      'pokemon-card': this.renderPokemonCard.bind(this),
      'edit-pokemon': this.renderEditPokemon.bind(this),
      'new-journey': this.renderNewJourney.bind(this),
      'new-pokemon': this.renderNewPokemon.bind(this),
      'pokemon-form': this.renderPokemonForm.bind(this),
      'evolution': this.renderEvolution.bind(this),
      'combat': this.renderCombat.bind(this),
      'combat-wip': this.renderCombatWip.bind(this),
      'adventure': this.renderCombatWip.bind(this), // the old map button's route: the battle page joins an adventure itself
      'pokedex': this.renderPokedex.bind(this),
      'pokenav': this.renderPokenav.bind(this)
    };
    // A page that has to stop something when it's left (the Pokedex's live listeners) puts that here.
    this.leavePage = null;

    this.init();
  }

  init() {
    // Handle navigation clicks (data-route attributes)
    document.addEventListener('click', (e) => {
      const link = e.target.closest('[data-route]');
      if (link) {
        e.preventDefault();
        const route = link.dataset.route;
        const params = link.dataset.params ? JSON.parse(link.dataset.params) : {};
        this.navigate(route, params);
      }
    });

    // Handle custom navigate events (from page components)
    window.addEventListener('navigate', (e) => {
      const { route, ...params } = e.detail;
      this.navigate(route, params);
    });

    // Handle browser back/forward. Uses navigate(..., false) rather than a
    // bare render() so AppState.currentRoute stays in sync -- but with
    // pushState suppressed, since the browser already moved the history
    // pointer itself; pushing again here would corrupt the back/forward stack.
    window.addEventListener('popstate', (e) => {
      if (e.state?.route === 'continue-journey' && rememberedTrainer()) {
        this.navigate('index', {}, false); // Back from the trainer card: the page would only log in again
      } else if (e.state && e.state.route) {
        this.navigate(e.state.route, e.state.params, false);
      }
    });

    // A tab still holding its Pokemon, trainer or move list as the old rows (logged in before the app switched to
    // objects, 2026-10-18 / 19) starts over from the title screen -- logging in again loads them as objects.
    if (hasOldRows() || hasOldTrainerRow() || hasOldMoveRows()) {
      sessionStorage.clear();
      window.location.hash = '';
    }

    // Load initial route. A reload keeps the page's history entry, params and all (the hash alone doesn't carry them):
    // without them a reloaded Pokemon card or Edit Pokemon -- phones reload a page when the app comes back -- had no
    // Pokemon to show.
    const hash = window.location.hash.slice(1) || 'index';
    const saved = window.history.state;
    this.navigate(hash, saved && saved.route === hash && saved.params ? saved.params : {}, false);
  }

  navigate(route, params = {}, pushState = true) {
    if (this.routes[route]) {
      AppState.currentRoute = route;

      // Update URL
      if (pushState) {
        const url = `#${route}`;
        window.history.pushState({ route, params }, '', url);
      }

      // Render the route
      this.render(route, params);
    } else {
      showError(`Route "${route}" not found`);
    }
  }

  async render(route, params) {
    // Routes not in this set have no dedicated track of their own and rely
    // on this stopBg() for silence. Routes that DO manage their own music
    // (below) call playBg()/playBgSynced() themselves once rendered, which
    // already no-ops if it's the same track already playing (e.g.
    // new-pokemon -> pokemon-form, both "FindPokemon") -- stopping here
    // first would reset currentTrack to null before that check ever runs,
    // defeating it and restarting the track on every navigation between
    // pages that are meant to share one continuous loop.
    if (!ROUTES_WITH_OWN_MUSIC.has(route)) {
      audioManager.stopBg();
    }
    this.leavePage?.();
    this.leavePage = null;
    const content = document.getElementById('content');

    // Scroll to top on navigation
    window.scrollTo(0, 0);

    // Show loading state
    content.innerHTML = '<div class="loading">Loading...</div>';

    try {
      await this.routes[route](params);
    } catch (error) {
      console.error('Route error:', error);
      content.innerHTML = `
        <div class="error">
          <h2>Error loading content</h2>
          <p></p>
          <button onclick="location.reload()">Retry</button>
        </div>
      `;
      // As text: a message can quote data (a name, a server reply) that mustn't be read as HTML.
      content.querySelector('.error p').textContent = error?.message || String(error);
    }
  }

  // ============================================================================
  // ROUTE RENDERERS
  // ============================================================================

  async renderIndex() {
    const content = document.getElementById('content');
    content.innerHTML = renderIndex();
    attachIndexListeners();
    audioManager.playBgSynced('Index');
  }

  async renderContinueJourney(params) {
    audioManager.playBgSynced('ContinueJourney');
    const content = document.getElementById('content');
    const html = await renderContinueJourney();
    content.innerHTML = html;
    const loggingIn = attachContinueJourneyListeners(params);
    // Hide the TitleScreen loading screen now that the page is ready (it stays while a remembered trainer loads)
    const loadingScreen = document.getElementById('loading-screen');
    if (!loggingIn) loadingScreen.classList.remove('active');
    const progressContainer = loadingScreen.querySelector('.loading-progress-container');
    if (progressContainer) progressContainer.style.display = '';
  }

  async renderTrainerCard(params) {
    const content = document.getElementById('content');
    const html = renderTrainerCard();
    content.innerHTML = html;
    attachTrainerCardListeners();

    // Hide loading screen if it's active
    document.getElementById('loading-screen')?.classList.remove('active');
  }

  async renderConduitCard(params) {
    const content = document.getElementById('content');
    // TODO: Create conduit-card page
    content.innerHTML = `
      <div class="error">
        <h2>Conduit Card</h2>
        <p>Coming soon!</p>
        <button data-route="index">Back to Home</button>
      </div>
    `;

    // Hide loading screen if it's active
    document.getElementById('loading-screen')?.classList.remove('active');
  }

  async renderTrainerInfo(params) {
    const content = document.getElementById('content');
    const html = renderTrainerInfo();
    content.innerHTML = html;
    attachTrainerInfoListeners();
  }

  async renderEditTrainer(params) {
    const content = document.getElementById('content');
    const html = renderEditTrainer();
    content.innerHTML = html;
    attachEditTrainerListeners();
  }

  async renderMyPokemon(params) {
    const content = document.getElementById('content');
    const html = renderMyPokemon();
    content.innerHTML = html;
    attachMyPokemonListeners();
  }

  async renderPokemonCard(params) {
    const content = document.getElementById('content');
    // (else the Pokemon last opened -- a page reached without params, e.g. a reload in a browser that lost them)
    const pokemonName = params.pokemonName || sessionStorage.getItem('selectedPokemonName') || '';
    const html = renderPokemonCard(pokemonName);
    content.innerHTML = html;
    attachPokemonCardListeners();
    playPokemonCry(pokemonName);

    // Hide loading screen if it's active
    document.getElementById('loading-screen')?.classList.remove('active');
  }

  async renderEditPokemon(params) {
    const content = document.getElementById('content');
    const pokemonName = params.pokemonName || sessionStorage.getItem('selectedPokemonName') || '';
    const html = renderEditPokemon(pokemonName);
    content.innerHTML = html;
    attachEditPokemonListeners();
  }

  async renderNewJourney() {
    const content = document.getElementById('content');
    const html = renderNewJourney();
    content.innerHTML = html;
    attachNewJourneyListeners();
    audioManager.playBgSynced('NewJourney');
  }

  async renderNewPokemon(params) {
    const content = document.getElementById('content');
    const html = renderNewPokemon();
    content.innerHTML = html;
    attachNewPokemonListeners();
    audioManager.playBg('FindPokemon');
  }

  async renderPokemonForm(params) {
    const content = document.getElementById('content');
    const html = renderPokemonForm();
    content.innerHTML = html;
    attachPokemonFormListeners();
    audioManager.playBg('FindPokemon');
  }

  async renderEvolution(params) {
    const content = document.getElementById('content');
    const html = renderEvolution();
    content.innerHTML = html;
    attachEvolutionListeners();
    this.leavePage = leaveEvolution;
    audioManager.playEvolutionSequence();
  }

  async renderCombat() {
    const content = document.getElementById('content');
    content.innerHTML = renderCombat();
    attachCombatListeners();
  }

  async renderCombatWip() {
    // The shared battle: open to every trainer, the DM console runs it (its
    // Battle module). The old combat page (see renderCombat above) is still
    // there beside it.
    const content = document.getElementById('content');
    content.innerHTML = await renderCombatWip();
    attachCombatWipListeners();
    this.leavePage = leaveCombatWip; // leaving it (a Back swipe too) disconnects it from the old combat page's engine
  }

  // The players' Pokedex (the same view as pokedex.html), as a page of its own over the whole screen -- opened from
  // the trainer info page, its back button returns there. Kept up to date by the app's live connection
  // (live-updates.js's 'app:pokedex-config' / 'app:live-resync').
  async renderPokedex() {
    const content = document.getElementById('content');
    content.innerHTML = '<div class="pdx-app-page" id="pokedexRoot"></div>';
    const pokedex = mountPlayerPokedex(document.getElementById('pokedexRoot'), {
      onBack: () => this.navigate('trainer-info'),
    });
    this.leavePage = () => pokedex.destroy();
    pokedex.ready.catch(err => showError(`Couldn't load the Pokédex: ${err.message}`));
  }

  // The players' PokéNav (the user's call, 2026-10-21): the table's region map on their own device, to move round and
  // zoom in -- just to look at (the DM moves the party's marker). Opened from the trainer card (left of the party, the
  // user's call, 2026-10-21); its back button returns there.
  async renderPokenav() {
    const content = document.getElementById('content');
    content.innerHTML = '<div class="pnav-page" id="pokenavRoot" style="position: fixed; inset: 0; z-index: 900; background: #081423"></div>';
    const nav = mountPlayerPokenav(document.getElementById('pokenavRoot'), {
      onBack: () => this.navigate('trainer-card'),
    });
    this.leavePage = () => nav.destroy();
    nav.ready.catch(err => showError(`Couldn't load the PokéNav: ${err.message}`));
  }
}

// ============================================================================
// APP INITIALIZATION
// ============================================================================

async function initApp() {
  console.log('🚀 Initializing Pokemon D&D Tool...');

  try {
    // Show loading screen
    document.getElementById('loading-screen').classList.add('active');

    // Apply the saved volume before any track plays
    audioManager.setVolume(getSettings().volume);

    // Preload Index and ContinueJourney audio before showing the app,
    // then load the remaining tracks in the background
    await audioManager.preloadPriority();

    // Hide navigation bar (not needed - each page has its own back button)
    const nav = document.querySelector('.main-nav');
    if (nav) nav.style.display = 'none';

    // Initialize router (game data will be loaded on-demand by continue-journey page)
    new Router();

    // Idle splash screensaver -- survives navigation, so init once here
    initIdleSplash();

    // Live push notifications (Pokedex settings, trainer data, the battle) -- one SSE
    // connection for the whole session, same "init once" reasoning as above
    initLiveUpdates();

    // Hide loading screen, show app
    document.getElementById('loading-screen').classList.remove('active');
    document.getElementById('app').classList.remove('hidden');

    // Boot succeeded -- disarm the inline watchdog in index.html so it
    // doesn't fire a "tap to retry" prompt over a working app.
    clearTimeout(window.__bootWatchdog);

    console.log('✅ App ready!');

  } catch (error) {
    console.error('❌ App initialization failed:', error);

    // Show error screen
    document.getElementById('loading-screen').classList.remove('active');
    document.getElementById('error-screen').classList.remove('hidden');
    document.getElementById('error-message').textContent = error.message;
  }
}

// ============================================================================
// OFFLINE/ONLINE HANDLERS
// ============================================================================

document.addEventListener('app:offline', () => {
  document.getElementById('offline-indicator').classList.remove('hidden');
  showToast('You are offline. Some features may be unavailable.', 'warning');
});

document.addEventListener('app:online', () => {
  document.getElementById('offline-indicator').classList.add('hidden');
  showToast('Back online!', 'success');
});

// ============================================================================
// START APP
// ============================================================================

// Wait for DOM to be ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}

// Export for debugging
window.AppState = AppState;
window.PokemonAPI = PokemonAPI;
window.TrainerAPI = TrainerAPI;
