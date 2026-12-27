// Evolution Page - Evolve Pokemon with stat allocation

import { baseStat, findSpecies, statTotal } from '../utils/species.js';
import { cachedPokemon, forgetPokemon, storePokemon } from '../utils/owned-pokemon.js';
import { PokemonAPI } from '../api.js';
import { showSuccess, showError } from '../utils/notifications.js';
import { audioManager } from '../utils/audio.js';
import { initializeVisibility, getPokemonVisibility, shownEvolutions } from '../utils/visibility.js';
import { hideLoading } from '../utils/splash.js';
import { spriteMediaHtml, renderSpriteInto, prefetchSprite } from '../utils/sprite-media.js';
import { loadTrainer } from '../utils/trainer-data.js';

// Module-level state
let selectedPokemon = null;
let currentPokemon = null;
let availableSkillPoints = 0;
let allocatedSkillPoints = 0;
let evolutionOptions = [];
let pokedexUpdateHandler = null;
let evolutionVideoUrl = null;
let evolutionVideoBlobUrl = null;
let evolutionVideoReady = null;
// The pair the other screens were told about ([from, to]) -- told 'play' / 'stop' for the same one.
let displayCue = null;

/** The table's display and the DM console, along with this phone (the user's calls, 2026-11-28 and 12-27): 'open' as
 * the form opens (the DM console's notice), 'prepare' | 'play' | 'stop' for a video,
 * 'default-start' | 'default-flash' | 'default-end' for the evolution without one (with its pictures in `extra`). */
function cueDisplay(stage, extra = {}) {
  if (!displayCue) return;
  PokemonAPI.evolutionCue(stage, ...displayCue, { trainer: currentPokemon?.trainer || '', ...extra });
  if (stage === 'stop' || stage === 'default-end') displayCue = null;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function renderEvolution() {
  const selectedPokemonName = sessionStorage.getItem('selectedPokemonName');

  if (!selectedPokemonName) {
    return '<div class="error">No Pokemon selected. Please return to the trainer card.</div>';
  }

  currentPokemon = cachedPokemon(selectedPokemonName);
  if (!currentPokemon) {
    return '<div class="error">Pokemon data not found. Please return to the trainer card.</div>';
  }

  const pokemonName = currentPokemon.name || 'Unknown';

  const html = `
    <div class="evolution-page">
      <style>
        body, .content {
          background:
            radial-gradient(circle at 20% 80%, rgba(255, 222, 0, 0.15) 0%, transparent 50%),
            radial-gradient(circle at 80% 20%, rgba(59, 76, 202, 0.15) 0%, transparent 50%),
            radial-gradient(circle at 40% 40%, rgba(238, 21, 21, 0.3) 0%, transparent 40%),
            linear-gradient(to bottom, #c41111 0%, #970909 50%, #6e0404 100%);
          min-height: 100vh;
          position: relative;
          overflow-x: hidden;
        }

        .evolution-page::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background-image:
            radial-gradient(circle, rgba(255, 255, 255, 0.03) 1px, transparent 1px),
            radial-gradient(circle, rgba(255, 255, 255, 0.03) 1px, transparent 1px);
          background-size: 50px 50px, 80px 80px;
          background-position: 0 0, 40px 40px;
          pointer-events: none;
          opacity: 0.5;
          z-index: 0;
        }

        .evolution-page {
          display: flex;
          flex-direction: column;
          align-items: center;
          padding: clamp(1.5rem, 3vh, 2rem) clamp(0.75rem, 2vw, 1rem);
          min-height: 100vh;
          position: relative;
          box-sizing: border-box;
        }

        .evolution-page > * {
          position: relative;
          z-index: 1;
        }

        .evolution-page h1 {
          color: white;
          margin-bottom: clamp(1.5rem, 3vh, 2rem);
          font-size: clamp(1.8rem, 4.5vw, 2.5rem);
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.5vw, 2px);
          text-shadow: 0 clamp(3px, 0.8vh, 4px) clamp(8px, 2vh, 10px) rgba(0,0,0,0.8);
          font-weight: 900;
        }

        .evolution-container {
          display: flex;
          flex-direction: column;
          align-items: center;
          width: 90%;
          max-width: clamp(500px, 90vw, 650px);
          gap: clamp(1.5rem, 3vw, 2rem);
        }

        .evolution-list {
          width: 100%;
          /* Sized to content -- normally just 1-2 options, so no reason to
             reserve a tall fixed box. max-height + scroll only kicks in for
             the rare case of a long branching-evolution list. */
          max-height: 40vh;
          overflow-y: auto;
          border: 2px solid var(--border-accent);
          border-radius: clamp(15px, 2.5vw, 20px);
          padding: clamp(1.25rem, 2.5vw, 1.5rem);
          background: linear-gradient(135deg, #FFFFFF 0%, #F8F8F8 100%);
          box-shadow: 0 clamp(8px, 1.5vh, 12px) clamp(20px, 3.5vh, 30px) rgba(0,0,0,0.4);
        }

        .evolution-list h2 {
          text-align: center;
          margin-top: 0;
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          font-size: clamp(1.3rem, 2.8vw, 1.5rem);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
          color: #333;
        }

        .evolution-list ul {
          list-style: none;
          padding: 0;
          margin: 0;
        }

        .evolution-list li {
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          margin-bottom: clamp(0.8rem, 1.8vh, 1rem);
          cursor: pointer;
          padding: clamp(0.65rem, 1.5vw, 0.85rem);
          border-radius: clamp(8px, 1.5vw, 10px);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          background: transparent;
          border: clamp(2px, 0.3vw, 2px) solid transparent;
        }

        .evolution-list li:hover {
          background: rgba(255, 222, 0, 0.1);
          border-color: #FFDE00;
          transform: translateX(clamp(3px, 0.8vw, 5px));
        }

        .evolution-list li.selected {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
          border-color: #FFDE00;
          box-shadow: 0 clamp(4px, 0.8vh, 6px) clamp(12px, 2.5vh, 15px) rgba(238,21,21,0.4);
        }

        .pokemon-details {
          width: 100%;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-start;
          background: transparent;
          padding: clamp(1rem, 2.5vw, 1.5rem) 0;
        }

        .pokemon-details.visible {
          /* Always visible structure, class remains for compatibility */
        }

        .pokemon-details.empty {
          color: #FFDE00;
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          font-style: italic;
          font-weight: 600;
          text-shadow: 0 2px 6px rgba(0,0,0,0.8);
        }

        .pokemon-details img,
        .pokemon-details video {
          width: 85%;
          max-width: 300px;
          aspect-ratio: 1;
          border-radius: clamp(12px, 2.5vw, 18px);
          object-fit: cover;
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          border: 2px solid var(--border-accent);
          box-shadow: 0 clamp(8px, 1.5vh, 12px) clamp(20px, 4vh, 30px) rgba(0,0,0,0.5);
          background-color: #fff;
          transition: transform 0.3s, filter 0.3s;
        }

        .pokemon-details img:hover,
        .pokemon-details video:hover {
          transform: translateY(clamp(-3px, -0.8vh, -5px));
          filter: brightness(1.1) drop-shadow(0 0 clamp(10px, 2vw, 15px) rgba(255,222,0,0.6));
        }

        .pokemon-details .detail-item {
          font-size: clamp(1.1rem, 2.2vw, 1.4rem);
          margin-bottom: clamp(0.5rem, 1vh, 0.75rem);
          color: #FFDE00;
          font-weight: 700;
          text-shadow: 0 2px 4px rgba(0,0,0,0.8);
        }

        .pokemon-details .detail-item strong {
          color: white;
          font-weight: 900;
        }

        .evolve-button {
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          color: white;
          border: 2px solid var(--border-accent);
          border-radius: clamp(10px, 2vw, 15px);
          padding: clamp(1rem, 2vh, 1.2rem) clamp(2rem, 4vw, 2.5rem);
          font-size: clamp(1.1rem, 2.4vw, 1.3rem);
          font-weight: 900;
          cursor: pointer;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          margin-top: clamp(1.25rem, 2.5vh, 1.5rem);
          box-shadow: 0 clamp(5px, 1vh, 8px) clamp(15px, 3vh, 20px) rgba(0,0,0,0.3);
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
        }

        .evolve-button:hover {
          transform: translateY(clamp(-2px, -0.5vh, -3px));
          box-shadow: 0 clamp(8px, 1.5vh, 12px) clamp(20px, 4vh, 30px) rgba(76,175,80,0.5),
                      0 0 clamp(15px, 3vw, 20px) rgba(255,222,0,0.5);
        }

        /* Modal styles */
        .modal {
          display: none;
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-color: rgba(0, 0, 0, 0.5);
          justify-content: center;
          align-items: center;
          z-index: 1000;
        }

        .modal.visible {
          display: flex;
        }

        .modal-content {
          background-color: white;
          padding: 30px;
          border-radius: 10px;
          text-align: center;
          width: 450px;
          max-width: 90%;
        }

        .modal-content h2 {
          margin-top: 0;
          margin-bottom: 20px;
          font-size: 1.8rem;
        }

        .available-skill-points {
          font-size: 1.3rem;
          margin-bottom: 15px;
          font-weight: bold;
        }

        .remaining-points {
          font-size: 1.1rem;
          margin-bottom: 20px;
          color: #666;
        }

        .stat-input {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 15px;
          padding: 10px;
          background: #f5f5f5;
          border-radius: 5px;
        }

        .stat-input span {
          font-size: 1.1rem;
        }

        .stat-input .new-stat {
          color: #4CAF50;
          font-weight: bold;
        }

        .stat-controls {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .stat-button {
          width: 30px;
          height: 30px;
          font-size: 1.3rem;
          font-weight: bold;
          border: 2px solid var(--border-accent);
          border-radius: 5px;
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          color: white;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.2s;
        }

        .stat-button:hover {
          transform: scale(1.1);
          box-shadow: 0 2px 8px rgba(76,175,80,0.4);
        }

        .stat-button:active {
          transform: scale(0.95);
        }

        .stat-button:disabled {
          opacity: 0.4;
          cursor: not-allowed;
          transform: none;
        }

        .stat-input input {
          width: 60px;
          font-size: 1.1rem;
          padding: 5px;
          text-align: center;
          border: 1px solid #ccc;
          border-radius: 3px;
        }

        .modal-buttons {
          display: flex;
          gap: 10px;
          justify-content: center;
          margin-top: 20px;
        }

        .confirm-button {
          background-color: #4CAF50;
          color: white;
          border: none;
          padding: 12px 24px;
          font-size: 1.1rem;
          cursor: pointer;
          border-radius: 5px;
        }

        .confirm-button:hover {
          background-color: #45a049;
        }

        .cancel-button {
          background-color: #f44336;
          color: white;
          border: none;
          padding: 12px 24px;
          font-size: 1.1rem;
          cursor: pointer;
          border-radius: 5px;
        }

        .cancel-button:hover {
          background-color: #d32f2f;
        }

        /* Success message */
        .success-overlay {
          display: none;
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-color: rgba(0, 0, 0, 0.5);
          z-index: 2000;
        }

        .success-message {
          display: none;
          position: fixed;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          background-color: white;
          padding: 30px;
          border-radius: 10px;
          text-align: center;
          z-index: 2001;
          border: 3px solid #4CAF50;
        }

        .success-message h2 {
          color: #4CAF50;
          margin-top: 0;
        }

        /* Evolution transition video: starts fully transparent and
           click-through, faded in/out via the .visible class. This is the
           first real opacity transition in the app -- the splash-art
           loading screen it stands in for just toggles display:none/flex
           instantly, no fade. */
        .evolution-video-overlay {
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background: #000;
          z-index: 10000;
          display: flex;
          align-items: center;
          justify-content: center;
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.5s ease;
        }

        .evolution-video-overlay.visible {
          opacity: 1;
          pointer-events: auto;
        }

        .evolution-video-overlay video {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        .back-button {
          position: fixed;
          top: clamp(15px, 3vh, 20px);
          left: clamp(15px, 3vw, 20px);
          background: var(--surface-glass);
          color: var(--text);
          width: clamp(40px, 8vw, 50px);
          height: clamp(40px, 8vw, 50px);
          border: 2px solid var(--border-accent);
          border-radius: 50%;
          font-size: clamp(1.4rem, 3vw, 1.8rem);
          font-weight: bold;
          cursor: pointer;
          box-shadow: 0 8px 20px rgba(0,0,0,0.3);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1000;
          padding: 0;
        }

        .back-button:hover {
          transform: scale(1.1);
          box-shadow: 0 12px 30px rgba(0,0,0,0.4),
                      0 0 20px rgba(255,222,0,0.5);
          border-color: #FFC700;
        }

        .back-button:active {
          transform: scale(1.05);
        }

        @media (max-width: 1024px) {
          .evolution-container {
            gap: clamp(1.5rem, 3vw, 2.5rem);
          }
        }

        @media (max-width: 768px) {
          .evolution-container {
            gap: clamp(1rem, 2.5vw, 2rem);
          }
        }

        @media (max-width: 600px) {
          .evolution-container {
            gap: clamp(0.75rem, 2vw, 1.5rem);
          }
        }

        @media (max-width: 480px) {
          .evolution-container {
            gap: clamp(0.5rem, 1.5vw, 1rem);
          }
        }
      </style>

      <h1>Evolve ${pokemonName}</h1>

      <div class="evolution-container">
        <div class="evolution-list">
          <h2>Select Evolution</h2>
          <ul id="pokemonList">
            <li>Loading evolution options...</li>
          </ul>
        </div>

        <div class="pokemon-details empty" id="pokemonDetails">
          <div id="pokemonDetailsContent" style="display: none; width: 100%; flex-direction: column; align-items: center;">
            ${spriteMediaHtml(null, 'Pokemon', '', 'pokemonImage')}
            <div class="detail-item">Name: <strong id="pokemonName"></strong></div>
            <div class="detail-item">Dex Entry: <strong id="pokemonDexEntry"></strong></div>
            <div class="detail-item">Type: <strong id="pokemonType"></strong></div>
            <button class="evolve-button" id="evolveButton">Evolve Pokemon</button>
          </div>
          <div id="pokemonPlaceholder">Select an evolution above to see its details</div>
        </div>
      </div>

      <!-- Stat Allocation Modal -->
      <div id="evolutionModal" class="modal">
        <div class="modal-content">
          <h2>Allocate Stat Points</h2>
          <div class="available-skill-points">Available Points: <span id="availableSkillPoints">0</span></div>
          <div class="remaining-points">Remaining: <span id="remainingPoints">0</span></div>

          <div class="stat-input">
            <span>STR (<span id="currentStr">0</span> → <span class="new-stat" id="newStr">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="str" data-action="decrease">−</button>
              <input type="number" id="strPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="str" data-action="increase">+</button>
            </div>
          </div>
          <div class="stat-input">
            <span>DEX (<span id="currentDex">0</span> → <span class="new-stat" id="newDex">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="dex" data-action="decrease">−</button>
              <input type="number" id="dexPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="dex" data-action="increase">+</button>
            </div>
          </div>
          <div class="stat-input">
            <span>CON (<span id="currentCon">0</span> → <span class="new-stat" id="newCon">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="con" data-action="decrease">−</button>
              <input type="number" id="conPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="con" data-action="increase">+</button>
            </div>
          </div>
          <div class="stat-input">
            <span>INT (<span id="currentInt">0</span> → <span class="new-stat" id="newInt">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="int" data-action="decrease">−</button>
              <input type="number" id="intPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="int" data-action="increase">+</button>
            </div>
          </div>
          <div class="stat-input">
            <span>WIS (<span id="currentWis">0</span> → <span class="new-stat" id="newWis">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="wis" data-action="decrease">−</button>
              <input type="number" id="wisPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="wis" data-action="increase">+</button>
            </div>
          </div>
          <div class="stat-input">
            <span>CHA (<span id="currentCha">0</span> → <span class="new-stat" id="newCha">0</span>)</span>
            <div class="stat-controls">
              <button type="button" class="stat-button" data-stat="cha" data-action="decrease">−</button>
              <input type="number" id="chaPoints" value="0" min="0" readonly>
              <button type="button" class="stat-button" data-stat="cha" data-action="increase">+</button>
            </div>
          </div>

          <div class="modal-buttons">
            <button class="confirm-button" id="confirmEvolutionBtn">Confirm</button>
            <button class="cancel-button" id="cancelEvolutionBtn">Cancel</button>
          </div>
        </div>
      </div>

      <!-- Success Message -->
      <div id="successOverlay" class="success-overlay"></div>
      <div id="successMessage" class="success-message">
        <h2>Evolution Successful!</h2>
        <p>Your Pokemon has evolved into <strong id="evolvedPokemonName"></strong>!</p>
      </div>

      <!-- Evolution Transition Video -->
      <div id="evolutionVideoOverlay" class="evolution-video-overlay">
        <video id="evolutionVideoPlayer" playsinline muted></video>
      </div>

      <!-- Back Button -->
      <button class="back-button" id="backButton">←</button>
    </div>
  `;

  return html;
}

export async function attachEvolutionListeners() {
  // Reset state
  selectedPokemon = null;
  allocatedSkillPoints = 0;
  evolutionOptions = [];
  evolutionVideoUrl = null;
  evolutionVideoBlobUrl = null;
  evolutionVideoReady = null;
  displayCue = null;

  // Set splash image on loading screen immediately (before it's shown)
  const loadingScreen = document.getElementById('loading-screen');
  const splashUrl = sessionStorage.getItem('preloadedSplashImage');
  if (loadingScreen && splashUrl) {
    loadingScreen.style.backgroundImage = `url('${splashUrl}')`;
    console.log('[Evolution] Set splash image on loading screen:', splashUrl);
  }

  // Initialize visibility system
  await initializeVisibility();

  // Load current Pokemon data
  const selectedPokemonName = sessionStorage.getItem('selectedPokemonName');
  currentPokemon = cachedPokemon(selectedPokemonName);
  // No Pokemon: the page shows renderEvolution's "no Pokemon selected" message, with nothing to wire up.
  if (!currentPokemon) return;

  // Display current stats in modal (without nature, since nature is reapplied after evolution)
  document.getElementById('currentStr').textContent = currentPokemon.stats.strength - getNatureModifier('str');
  document.getElementById('currentDex').textContent = currentPokemon.stats.dexterity - getNatureModifier('dex');
  document.getElementById('currentCon').textContent = currentPokemon.stats.constitution - getNatureModifier('con');
  document.getElementById('currentInt').textContent = currentPokemon.stats.intelligence - getNatureModifier('int');
  document.getElementById('currentWis').textContent = currentPokemon.stats.wisdom - getNatureModifier('wis');
  document.getElementById('currentCha').textContent = currentPokemon.stats.charisma - getNatureModifier('cha');

  // Load evolution options
  loadEvolutionOptions();

  // Re-run when a live Pokedex push arrives (see live-updates.js) so a newly
  // visible evolution shows up without leaving this screen. Remove any
  // listener from a previous visit first -- window-level listeners aren't
  // cleaned up by the router's innerHTML swap between pages, so re-adding
  // without removing would stack a duplicate on every return visit.
  if (pokedexUpdateHandler) window.removeEventListener('app:pokedex-updated', pokedexUpdateHandler);
  pokedexUpdateHandler = () => loadEvolutionOptions();
  window.addEventListener('app:pokedex-updated', pokedexUpdateHandler);

  // Evolve button
  document.getElementById('evolveButton')?.addEventListener('click', evolvePokemon);

  // Modal buttons
  document.getElementById('confirmEvolutionBtn')?.addEventListener('click', confirmEvolution);
  document.getElementById('cancelEvolutionBtn')?.addEventListener('click', cancelEvolution);

  // Stat +/- buttons
  document.querySelectorAll('.stat-button').forEach(button => {
    button.addEventListener('click', handleStatButton);
  });

  // Back button
  document.getElementById('backButton')?.addEventListener('click', () => {
    const pokemonName = sessionStorage.getItem('selectedPokemonName');
    window.dispatchEvent(new CustomEvent('navigate', {
      detail: { route: 'pokemon-card', pokemonName: pokemonName }
    }));
  });
}

async function loadEvolutionOptions() {
  const currentPokemonName = currentPokemon.name; // Pokemon name at index 2

  try {
    // Get complete Pokemon data from cache
    const completePokemonDataStr = sessionStorage.getItem('registeredSpecies');
    if (!completePokemonDataStr) {
      console.error('[Evolution] No complete Pokemon data in cache');
      document.getElementById('pokemonList').innerHTML = '<li style="text-align: center; color: #666;">This Pokemon\'s evolution is currently not available in the registered Pokedex.</li>';
      evolutionOptions = [];
      return;
    }

    const completePokemonData = JSON.parse(completePokemonDataStr);

    // Its own evolutions (the species data) that the players can see -- never another species' (the user's call,
    // 2026-11-11). A species missing from the list: the targets its settings tick (the Pi keeps those its own).
    const species = findSpecies(completePokemonData, currentPokemonName);
    const evoToTargets = getPokemonVisibility(currentPokemonName).evoToTargets || {};
    const targetNames = species
      ? shownEvolutions(currentPokemonName, (species.evolvesInto || []).map(e => e.species))
      : Object.keys(evoToTargets).filter(name => evoToTargets[name] === true);

    if (targetNames.length === 0) {
      console.log('[Evolution] No evolution targets the players can see');
      document.getElementById('pokemonList').innerHTML = '<li style="text-align: center; color: #666;">This Pokemon\'s evolution is currently not available in the registered Pokedex.</li>';
      evolutionOptions = [];
      return;
    }

    console.log('[Evolution] Target evolution names:', targetNames);

    // Find evolution targets in complete Pokemon data
    evolutionOptions = [];
    for (const targetName of targetNames) {
      const targetPokemon = findSpecies(completePokemonData, targetName);

      if (targetPokemon) {
        evolutionOptions.push(targetPokemon);
        console.log('[Evolution] Found evolution target:', targetPokemon.name);
      } else {
        console.log('[Evolution] Evolution target not found in registered Pokedex:', targetName);
      }
    }

    if (evolutionOptions.length === 0) {
      console.log('[Evolution] No evolution targets found in registered Pokedex');
      document.getElementById('pokemonList').innerHTML = '<li style="text-align: center; color: #666;">This Pokemon\'s evolution is currently not available in the registered Pokedex.</li>';
    } else {
      displayEvolutionOptions(evolutionOptions);
      // There are normally only 1-2 options here, so preload both now
      // instead of waiting for a click -- by the time the player picks one,
      // the sprite (MP4 or static) is already sitting in the cache.
      evolutionOptions.forEach(option => prefetchSprite(option.image));
    }

  } catch (error) {
    console.error('Error loading evolution options:', error);
    showError('Failed to load evolution options');
    document.getElementById('pokemonList').innerHTML = '<li>Failed to load options</li>';
  }
}

function displayEvolutionOptions(options) {
  const pokemonList = document.getElementById('pokemonList');
  pokemonList.innerHTML = '';

  if (options.length === 0) {
    pokemonList.innerHTML = '<li>No evolution options available</li>';
    return;
  }

  options.forEach(pokemon => {
    const listItem = document.createElement('li');
    listItem.textContent = `#${pokemon.dexNumber} - ${pokemon.name}`;
    listItem.addEventListener('click', () => selectEvolution(pokemon, listItem));
    pokemonList.appendChild(listItem);
  });
}

async function selectEvolution(pokemon, listItem) {
  selectedPokemon = pokemon;

  console.log('[Evolution] Selected Pokemon from API:', pokemon);

  // Update selected styling
  document.querySelectorAll('.evolution-list li').forEach(li => li.classList.remove('selected'));
  listItem.classList.add('selected');

  // Show details + evolve button immediately -- none of this depends on the
  // image, which can be slow to resolve the first time (see below), and
  // there's no reason to make the player wait on it just to see the button.
  document.getElementById('pokemonName').textContent = pokemon.name;
  document.getElementById('pokemonDexEntry').textContent = pokemon.dexNumber;

  const typeText = pokemon.types.secondary ? `${pokemon.types.primary} / ${pokemon.types.secondary}` : pokemon.types.primary;
  document.getElementById('pokemonType').textContent = typeText;

  document.getElementById('pokemonPlaceholder').style.display = 'none';
  document.getElementById('pokemonDetailsContent').style.display = 'flex';
  document.getElementById('pokemonDetails').classList.remove('empty');
  document.getElementById('pokemonDetails').classList.add('visible');

  // The Pi sends each species' picture with the list (sprite, else the original picture); none -> the Poke Ball.
  const imageUrl = pokemon.image || 'assets/Pokeball.png';
  if (!pokemon.image) selectedPokemon.image = imageUrl;

  renderSpriteInto('pokemonImage', imageUrl, pokemon.name);
}

function evolvePokemon() {
  if (!selectedPokemon) {
    showError('Please select an evolution first');
    return;
  }

  // Calculate available skill points
  const preEvolvedStats = currentPokemon.totalStats;
  const evolvedStats = statTotal(selectedPokemon);
  availableSkillPoints = evolvedStats - preEvolvedStats;

  document.getElementById('availableSkillPoints').textContent = availableSkillPoints;
  document.getElementById('remainingPoints').textContent = availableSkillPoints;

  // Reset inputs
  ['str', 'dex', 'con', 'int', 'wis', 'cha'].forEach(stat => {
    document.getElementById(`${stat}Points`).value = 0;
  });

  updateNewStats();

  // Show modal
  document.getElementById('evolutionModal').classList.add('visible');

  // Start checking for a self-uploaded transition video now, not on
  // confirm -- the player fills out this form for a while, which is more
  // than enough time for the check + prefetch to finish in the background.
  checkAndPreloadEvolutionVideo();
}

async function checkAndPreloadEvolutionVideo() {
  evolutionVideoUrl = null;
  evolutionVideoBlobUrl = null;
  evolutionVideoReady = null;
  // The evolution music starts as the form opens, video or not (the user's call, 2026-11-28: the default evolution has
  // it too) -- with the player likely still adjusting stat points for a while yet, this gives the
  // EvolutionStart->Evolution handoff plenty of room to settle into the loop well before the video (or the default
  // evolution) ever appears, instead of the two coinciding and sounding like a restart right as it starts. It plays
  // on until the finish sound; Cancel stops it.
  audioManager.playEvolutionSequence();
  const pair = [currentPokemon.name, selectedPokemon.name];
  displayCue = pair;
  cueDisplay('open');
  try {
    const result = await PokemonAPI.getEvolutionVideo(currentPokemon.name, selectedPokemon.name);
    // cancelled, or confirmed (the default evolution is on), before the answer came
    if (displayCue !== pair) return;
    if (result.status === 'success' && result.url) {
      evolutionVideoUrl = result.url;
      // the display starts fetching it too, while the form is filled in
      cueDisplay('prepare');
      // Fetch the full clip into memory rather than prefetchSprite()'s
      // header-only fetch -- that resolves once response headers arrive,
      // not once the body has actually finished downloading, so it never
      // guaranteed the clip was playable yet (same issue fixed in
      // battle-animation.js -- see that file for the full writeup).
      // Falls back to the plain remote URL below if this fails, so a video
      // still gets attempted rather than silently dropped.
      evolutionVideoReady = fetch(result.url)
        .then(res => res.ok ? res.blob() : null)
        .then(blob => { if (blob) evolutionVideoBlobUrl = URL.createObjectURL(blob); })
        .catch(() => {});
    }
  } catch (err) {
    console.warn('[Evolution] Video check failed:', err);
  }
}

const MAX_POINTS_ABOVE_EVOLVED_BASE = 4;
const STAT_NAME_MAP = { str: 'strength', dex: 'dexterity', con: 'constitution', int: 'intelligence', wis: 'wisdom', cha: 'charisma' };

function getNatureModifier(stat) {
  const nature = currentPokemon.nature;
  if (!nature) return 0;
  const natures = JSON.parse(sessionStorage.getItem('natures') || '[]');
  const natureData = natures.find(n => n.name === nature);
  if (!natureData) return 0;
  const fullName = STAT_NAME_MAP[stat];
  let modifier = 0;
  if (natureData.boostStat?.toLowerCase() === fullName) modifier += parseInt(natureData.boostAmount) || 0;
  if (natureData.nerfStat?.toLowerCase() === fullName) modifier -= parseInt(natureData.nerfAmount) || 0;
  return modifier;
}

function getBaseStatWithoutNature(stat) {
  return currentPokemon.stats[STAT_NAME_MAP[stat]] - getNatureModifier(stat);
}

function canAllocateMore(stat, currentAllocated) {
  const evolvedBaseStat = baseStat(selectedPokemon, stat);
  const currentBaseStat = getBaseStatWithoutNature(stat);
  const newStatValue = currentBaseStat + currentAllocated + 1;
  const pointsAboveBase = Math.max(0, newStatValue - evolvedBaseStat);
  const costAboveBase = getStatCost(evolvedBaseStat, pointsAboveBase);
  return costAboveBase <= MAX_POINTS_ABOVE_EVOLVED_BASE;
}

function getStatCost(baseStat, allocatedPoints) {
  let cost = 0;
  for (let i = 0; i < allocatedPoints; i++) {
    cost += (baseStat + i) >= 20 ? 2 : 1;
  }
  return cost;
}

function getNextPointCost(baseStat, allocatedPoints) {
  return (baseStat + allocatedPoints) >= 20 ? 2 : 1;
}

function getLastPointRefund(baseStat, allocatedPoints) {
  return (baseStat + allocatedPoints - 1) >= 20 ? 2 : 1;
}

function handleStatButton(e) {
  const stat = e.currentTarget.dataset.stat;
  const action = e.currentTarget.dataset.action;
  const input = document.getElementById(`${stat}Points`);
  let currentValue = parseInt(input.value) || 0;
  const baseStat = getBaseStatWithoutNature(stat);

  if (action === 'increase') {
    const cost = getNextPointCost(baseStat, currentValue);
    const remainingPoints = availableSkillPoints - allocatedSkillPoints;
    if (remainingPoints >= cost && canAllocateMore(stat, currentValue)) {
      currentValue++;
      input.value = currentValue;
      updateAllocatedPoints();
    }
  } else if (action === 'decrease') {
    if (currentValue > 0) {
      currentValue--;
      input.value = currentValue;
      updateAllocatedPoints();
    }
  }
}

function updateAllocatedPoints() {
  const str = parseInt(document.getElementById('strPoints').value) || 0;
  const dex = parseInt(document.getElementById('dexPoints').value) || 0;
  const con = parseInt(document.getElementById('conPoints').value) || 0;
  const int = parseInt(document.getElementById('intPoints').value) || 0;
  const wis = parseInt(document.getElementById('wisPoints').value) || 0;
  const cha = parseInt(document.getElementById('chaPoints').value) || 0;

  // Calculate actual cost considering the 20+ threshold (2 points per stat above 20)
  // Uses nature-free base stats so nature doesn't affect allocation costs
  const stats = { str, dex, con, int, wis, cha };
  allocatedSkillPoints = 0;
  Object.keys(stats).forEach(stat => {
    const baseStat = getBaseStatWithoutNature(stat);
    allocatedSkillPoints += getStatCost(baseStat, stats[stat]);
  });

  const remainingPoints = availableSkillPoints - allocatedSkillPoints;
  document.getElementById('remainingPoints').textContent = Math.max(0, remainingPoints);

  // Enable/disable buttons based on remaining points and current values
  Object.keys(stats).forEach(stat => {
    const baseStat = getBaseStatWithoutNature(stat);
    const increaseBtn = document.querySelector(`.stat-button[data-stat="${stat}"][data-action="increase"]`);
    const decreaseBtn = document.querySelector(`.stat-button[data-stat="${stat}"][data-action="decrease"]`);

    // Disable increase button if not enough points or at cap (evolved base + 4)
    if (increaseBtn) {
      const nextCost = getNextPointCost(baseStat, stats[stat]);
      increaseBtn.disabled = remainingPoints < nextCost || !canAllocateMore(stat, stats[stat]);
    }

    // Disable decrease button if current value is 0
    if (decreaseBtn) {
      decreaseBtn.disabled = stats[stat] <= 0;
    }
  });

  updateNewStats();
}

function updateNewStats() {
  const str = parseInt(document.getElementById('strPoints').value) || 0;
  const dex = parseInt(document.getElementById('dexPoints').value) || 0;
  const con = parseInt(document.getElementById('conPoints').value) || 0;
  const int = parseInt(document.getElementById('intPoints').value) || 0;
  const wis = parseInt(document.getElementById('wisPoints').value) || 0;
  const cha = parseInt(document.getElementById('chaPoints').value) || 0;

  // Show new stats without nature (nature is reapplied after evolution)
  document.getElementById('newStr').textContent = getBaseStatWithoutNature('str') + str;
  document.getElementById('newDex').textContent = getBaseStatWithoutNature('dex') + dex;
  document.getElementById('newCon').textContent = getBaseStatWithoutNature('con') + con;
  document.getElementById('newInt').textContent = getBaseStatWithoutNature('int') + int;
  document.getElementById('newWis').textContent = getBaseStatWithoutNature('wis') + wis;
  document.getElementById('newCha').textContent = getBaseStatWithoutNature('cha') + cha;
}

async function confirmEvolution() {
  const remainingPoints = availableSkillPoints - allocatedSkillPoints;
  if (remainingPoints !== 0) {
    showError('Please allocate all available skill points');
    return;
  }

  // Read input values BEFORE clearing the DOM
  const str = parseInt(document.getElementById('strPoints').value) || 0;
  const dex = parseInt(document.getElementById('dexPoints').value) || 0;
  const con = parseInt(document.getElementById('conPoints').value) || 0;
  const int = parseInt(document.getElementById('intPoints').value) || 0;
  const wis = parseInt(document.getElementById('wisPoints').value) || 0;
  const cha = parseInt(document.getElementById('chaPoints').value) || 0;

  document.getElementById('evolutionModal').classList.remove('visible');

  // A transition video if there is one; else the default evolution (the user's call, 2026-11-28, in place of the
  // splash screen): the Pokemon as it is, a white-blue glow, the one it evolved into -- on the display too.
  const hasVideo = !!evolutionVideoUrl;
  let stage = null;

  try {
    // The server call runs while the video (or the Pokemon as it is) is on the screen -- its time absorbs the call's
    // instead of stacking after it.
    const evolving = evolveOnServer(str, dex, con, int, wis, cha);
    evolving.catch(() => {}); // a failure is handled where it's awaited, below
    if (!hasVideo) stage = await openDefaultEvolution();
    const [finalEvolvedPokemon] = await Promise.all([
      evolving,
      hasVideo ? playEvolutionVideoTransition() : wait(1200), // the Pokemon as it is, shown a moment at least
    ]);

    // Clean up pre-evolved Pokemon from cache
    forgetPokemon(currentPokemon.name);

    // Clear pokemon list cache
    const trainerData = loadTrainer();
    if (trainerData.name) {
      sessionStorage.removeItem(`pokemonList_${trainerData.name}`);
    }

    // Store evolved Pokemon with all calculated values
    storePokemon(finalEvolvedPokemon);
    sessionStorage.setItem('selectedPokemonName', finalEvolvedPokemon.name);

    console.log('[Evolution] Stored in sessionStorage, about to navigate');
    if (hasVideo) {
      cueDisplay('stop'); // done: the display, held on the video's last frame, fades back with the phone
      // Still covered by the opaque video overlay -- navigate first so
      // there's no flash of stale content, then fade out to reveal it.
      window.dispatchEvent(new CustomEvent('navigate', {
        detail: { route: 'pokemon-card', pokemonName: finalEvolvedPokemon.name }
      }));
      fadeOutEvolutionVideoOverlay();
    } else {
      // the glow, the evolved Pokemon, its sound -- then its card, faded into
      await flashDefaultEvolution(stage, finalEvolvedPokemon);
      audioManager.stopBg();
      await audioManager.playSfxAndWait('EvolutionFinish');
      cueDisplay('default-end');
      window.dispatchEvent(new CustomEvent('navigate', {
        detail: { route: 'pokemon-card', pokemonName: finalEvolvedPokemon.name }
      }));
      closeDefaultEvolution(stage);
    }
  } catch (error) {
    console.error('Error during evolution:', error);
    if (hasVideo) {
      cueDisplay('stop');
      fadeOutEvolutionVideoOverlay();
      audioManager.stopBg();
    } else {
      cueDisplay('default-end');
      closeDefaultEvolution(stage);
    }
    hideLoading();
    showError('Evolution failed. Please try again.');
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('navigate', {
        detail: { route: 'evolution' }
      }));
    }, 2000);
  }
}

/**
 * Fades to black, plays the pre-loaded evolution transition video (its own
 * audio track muted -- see the <video muted> attribute -- while the
 * EvolutionStart/Evolution loop keeps playing underneath, started earlier
 * by checkAndPreloadEvolutionVideo() as soon as a video was confirmed to
 * exist), and resolves once it ends (or errors -- same resolve-on-either
 * pattern as audioManager.playSfxAndWait, so a broken video can't hang the
 * flow forever) and the finish sting has played. Deliberately leaves the
 * overlay opaque on return -- the caller stores data and navigates while
 * still covered, then fades out, so there's no flash of stale content
 * mid-transition.
 */
async function playEvolutionVideoTransition() {
  const overlay = document.getElementById('evolutionVideoOverlay');
  const video = document.getElementById('evolutionVideoPlayer');

  // Resolves instantly if the prefetch (started when the stat modal opened)
  // already finished during form-fill, otherwise waits the remainder.
  await evolutionVideoReady;

  video.src = evolutionVideoBlobUrl || evolutionVideoUrl;
  liftEvolutionVideoOverlay(overlay);

  // Wait for an actual decodable frame before revealing/playing anything --
  // a fixed delay here risked calling play() before the browser had
  // buffered enough to show a frame at all (especially for a large file
  // whose moov atom isn't near the start, e.g. a raw editor export with no
  // +faststart pass), which could leave the overlay showing solid black
  // indefinitely even though play() itself never errored. Safety timeout
  // so a video that never becomes playable can't strand the player here.
  await new Promise((resolve) => {
    if (video.readyState >= 3 /* HAVE_FUTURE_DATA */) { resolve(); return; }
    video.addEventListener('canplay', resolve, { once: true });
    video.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, 15000);
  });

  // the display fades into it with this phone (it fetched the clip while the form was filled in)
  cueDisplay('play');
  overlay.classList.add('visible');
  overlay.style.opacity = '1';
  overlay.style.pointerEvents = 'auto';
  await new Promise(resolve => setTimeout(resolve, 500)); // let the fade-in finish

  try {
    await video.play();
  } catch (err) {
    console.warn('[Evolution] Video play failed:', err);
  }

  // Start the finish sting FINISH_LEAD_SECONDS before the video's natural
  // end (instead of waiting for it to finish first) so the two land
  // together, rather than the sting trailing after a beat of silence.
  // 2 s (the user's call, 2026-12-01; was 4) -- the video then stays on its
  // last frame until the sting is over.
  // Falls straight through immediately if the video ends/errors before
  // ever reaching that point (e.g. a clip shorter than the lead time).
  const FINISH_LEAD_SECONDS = 2;
  await new Promise((resolve) => {
    const finish = () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('ended', finish);
      video.removeEventListener('error', finish);
      resolve();
    };
    const onTimeUpdate = () => {
      if (isFinite(video.duration) && video.duration - video.currentTime <= FINISH_LEAD_SECONDS) finish();
    };
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ended', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
    onTimeUpdate(); // in case duration/currentTime already satisfy it
  });

  // Stop the loop and start the finish sting now -- concurrently with
  // whatever's left of the video playing out.
  audioManager.stopBg();
  const finishSting = audioManager.playSfxAndWait('EvolutionFinish');

  if (!video.ended) {
    await new Promise((resolve) => {
      video.addEventListener('ended', resolve, { once: true });
      video.addEventListener('error', resolve, { once: true });
      // Safety cap -- by this point the video should be within
      // FINISH_LEAD_SECONDS of its natural end already, so this is only
      // ever hit if the clip stalls; without it a stalled clip here would
      // strand the player (and the pending evolveOnServer() Promise.all)
      // forever with no recovery.
      setTimeout(resolve, 15000);
    });
  }

  // Let the sting finish even if it outlasts the video itself -- the video
  // held on its last frame meanwhile (an ended <video> keeps showing it).
  await finishSting;
}

// ---------------------------------------------------------------------------
// The default evolution, for a pair with no video (the user's call, 2026-11-28): the Pokemon as it is (no words) while
// the server works and the evolution music plays, a white-blue glow fading in and out (DEFAULT_FLASH_MS each way) with the
// evolved Pokemon under it, then the finish sound. In the body (styled in css/styles.css), so the card can open under
// it and it fades out over that. The display does the same, cued step by step.
// ---------------------------------------------------------------------------

const DEFAULT_FLASH_MS = 600;

async function openDefaultEvolution() {
  const from = currentPokemon.image || 'assets/Pokeball.png';
  document.getElementById('evoDefaultStage')?.remove();
  const stage = document.createElement('div');
  stage.className = 'evo-default';
  stage.id = 'evoDefaultStage';
  stage.innerHTML = `<div class="evo-default-pic">${spriteMediaHtml(from, currentPokemon.name)}</div>
    <div class="evo-default-flash"></div>`;
  document.body.appendChild(stage);
  // the display along with it: told the pictures (the evolved one as the species looks, to fetch meanwhile)
  displayCue = [currentPokemon.name, selectedPokemon.name];
  cueDisplay('default-start', { fromImage: from, toImage: selectedPokemon.image || '' });
  prefetchSprite(selectedPokemon.image);
  void stage.offsetWidth; // laid out first, so it fades in
  stage.classList.add('visible');
  await wait(500);
  return stage;
}

async function flashDefaultEvolution(stage, evolved) {
  if (!stage) return;
  const to = evolved.image || selectedPokemon.image || 'assets/Pokeball.png';
  cueDisplay('default-flash', { toImage: to });
  stage.classList.add('flash');
  await wait(DEFAULT_FLASH_MS);
  stage.querySelector('.evo-default-pic').innerHTML = spriteMediaHtml(to, selectedPokemon.name);
  await wait(150);
  stage.classList.remove('flash');
  await wait(DEFAULT_FLASH_MS);
}

function closeDefaultEvolution(stage) {
  if (!stage) return;
  stage.classList.remove('visible');
  setTimeout(() => stage.remove(), 500);
}

/** The video's layer out of the page into the body, styled on its own: the new Pokemon's card replaces this page
 * (its <style> too) the moment the evolution is done, which used to take the layer with it -- a hard cut instead of a
 * fade, and the fade-out below failing on a layer that was gone. Lifted, it fades out over the card. */
function liftEvolutionVideoOverlay(overlay) {
  if (overlay.parentElement === document.body) return;
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0', background: '#000', zIndex: '10000', display: 'flex', alignItems: 'center',
    justifyContent: 'center', opacity: '0', pointerEvents: 'none', transition: 'opacity 0.5s ease',
  });
  const video = overlay.querySelector('video');
  if (video) Object.assign(video.style, { width: '100%', height: '100%', objectFit: 'contain' });
  document.body.appendChild(overlay);
}

function fadeOutEvolutionVideoOverlay() {
  const overlay = document.getElementById('evolutionVideoOverlay');
  if (!overlay) return;
  overlay.classList.remove('visible');
  overlay.style.opacity = '0';
  overlay.style.pointerEvents = 'none';
  setTimeout(() => {
    const video = overlay.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    if (overlay.parentElement === document.body) overlay.remove(); // the evolution page brings its own next time
  }, 500);
}

async function evolveOnServer(str, dex, con, int, wis, cha) {
  // The server builds the evolved Pokemon (owned.evolve): the new species' numbers, moves, senses and types, its
  // ability scores plus the points spent here, its skills plus the new species', the same ability slots (the hidden
  // one only if the Pokedex shows the new species'), and everything that's its own carried over.
  const response = await PokemonAPI.evolve(
    currentPokemon.name,
    currentPokemon.trainer,
    selectedPokemon.name,
    { str, dex, con, int, wis, cha }
  );

  console.log('[Evolution] Received response from server:', response);

  if (response.status !== 'success') {
    console.error('[Evolution] API returned error:', response);
    throw new Error('Evolution failed: ' + (response.message || 'Unknown error'));
  }

  // The picture in response.newPokemonData follows the player's Settings > Animated Sprites only by chance -- re-fetch
  // through the sprite-aware endpoint to pick up an MP4 if the evolved species has one, same as pokemon-form.js.
  const fetchResponse = await PokemonAPI.get(currentPokemon.trainer, response.newPokemonData.name, true);

  let finalEvolvedPokemon;
  if (fetchResponse.status === 'success' && fetchResponse.data) {
    finalEvolvedPokemon = fetchResponse.data;
  } else {
    // Sprite-aware fetch failed for some reason -- use what evolve() already returned rather than losing it.
    finalEvolvedPokemon = response.newPokemonData;
    console.warn('[Evolution] Sprite-aware fetch failed, using evolve() response as-is');
  }

  await prefetchSprite(finalEvolvedPokemon.image);
  return finalEvolvedPokemon;
}

/** The page left with the form still open (the phone's Back): the display and the DM console are told it's off. */
export function leaveEvolution() {
  if (document.getElementById('evolutionModal')?.classList.contains('visible')) cueDisplay('stop');
}

function cancelEvolution() {
  document.getElementById('evolutionModal').classList.remove('visible');

  // The evolution loop may already be playing (started as soon as a video
  // was found, while the modal was still open) -- stop it on cancel too,
  // not just after a completed evolution.
  audioManager.stopBg();
  cueDisplay('stop'); // the display drops the clip it fetched

  // Reset inputs
  ['str', 'dex', 'con', 'int', 'wis', 'cha'].forEach(stat => {
    document.getElementById(`${stat}Points`).value = 0;
  });
  allocatedSkillPoints = 0;
}
