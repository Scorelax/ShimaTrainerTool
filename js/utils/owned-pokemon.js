/**
 * The players' own Pokemon -- one object each (pi-server/app/owned.py describes every field; the user's call,
 * 2026-10-18 -- they were 62-cell rows before). The trainer bundle and pokemon/get send them; each is kept in
 * sessionStorage as `pokemon_<species, lowercase>`, the key every page reads it back by.
 */

import { MOVE_LEVELS, MOVEMENT, SENSES } from './species.js';
import { skillLists } from './battle-lists.js';

export { MOVE_LEVELS };

/** The name the app shows: its nickname, else its species. */
export function displayName(p) {
  return (p && (p.nickname || p.name)) || '';
}

const KEY_PREFIX = 'pokemon_';

export function pokemonKey(name) {
  return KEY_PREFIX + String(name || '').toLowerCase();
}

/** Its skills and expertise as plain lists (a session from before the expertise list still has "Athletics+"). */
function normalized(p) {
  if (p && !Array.isArray(p) && typeof p === 'object') {
    ({ skills: p.skills, expertise: p.expertise } = skillLists(p.skills, p.expertise));
    return p;
  }
  return null;
}

/** One of the trainer's Pokemon from sessionStorage (by species), or null. */
export function cachedPokemon(name) {
  try {
    return normalized(JSON.parse(sessionStorage.getItem(pokemonKey(name)) || 'null'));
  } catch {
    return null;
  }
}

export function storePokemon(p) {
  if (p && p.name) sessionStorage.setItem(pokemonKey(p.name), JSON.stringify(p));
}

export function forgetPokemon(name) {
  sessionStorage.removeItem(pokemonKey(name));
}

/** Every Pokemon of the trainer in sessionStorage. */
export function allCachedPokemon() {
  return Object.keys(sessionStorage)
    .filter(k => k.startsWith(KEY_PREFIX))
    .map(k => { try { return normalized(JSON.parse(sessionStorage.getItem(k))); } catch { return null; } })
    .filter(p => p && p.name);
}

/** " · held by Rattata" for an inventory line: the trainer's Pokemon holding one of the bag's `name` (their itemsFromBag,
 * pi-server/app/held_items.py), at most `quantity` of them; '' when nobody does. */
export function heldByText(name, quantity, pokemon = allCachedPokemon()) {
  const who = bagHolders(name, quantity, pokemon);
  return who.length ? ` · held by ${who.join(', ')}` : '';
}

/** Who holds one of the bag's `name`: a name per held copy, at most `quantity`. The rest of the count is free to use or remove. */
export function bagHolders(name, quantity, pokemon = allCachedPokemon()) {
  const wanted = String(name || '').trim().toLowerCase();
  return pokemon.flatMap(p => (p.itemsFromBag || []).filter(n => String(n).trim().toLowerCase() === wanted).map(() => displayName(p)))
    .slice(0, Math.max(0, Number(quantity) || 0));
}

/** Why the inventory's Use / Remove can't touch an item: every copy is held by a Pokemon. '' when one is free. */
export function allHeldMessage(name, quantity) {
  const who = bagHolders(name, quantity);
  if (!who.length || who.length < Number(quantity)) return '';
  return `No ${name} left in the bag: ${who.join(' and ')} ${who.length > 1 ? 'are' : 'is'} holding ${who.length > 1 ? 'them' : 'it'}. Take it off in Edit Pokémon first.`;
}

/** Whether sessionStorage still holds Pokemon as the old 62-cell rows (a session from before the change). */
export function hasOldRows() {
  return Object.keys(sessionStorage).filter(k => k.startsWith(KEY_PREFIX))
    .some(k => { try { return Array.isArray(JSON.parse(sessionStorage.getItem(k))); } catch { return false; } });
}

/** The moves it knows: every level's moves up to its own level, then its custom moves. */
export function knownMoveNames(p) {
  const level = Number(p?.level) || 1;
  const out = [];
  for (const lvl of MOVE_LEVELS) {
    if (level >= lvl) out.push(...((p.moves || {})[String(lvl)] || []));
  }
  out.push(...(p?.customMoves || []));
  return out;
}

/** {name, slot, description} of the abilities it has, slot order. */
export function abilitiesOf(p) {
  return [...(p?.abilities || [])].sort((a, b) => a.slot - b.slot);
}

/** 'Walking 30ft, Swimming 20ft' -- the speeds it has. */
export function speedText(p) {
  return MOVEMENT.filter(k => (p?.movement || {})[k])
    .map(k => `${k[0].toUpperCase()}${k.slice(1)} ${p.movement[k]}ft`).join(', ');
}

export function walkingSpeed(p) {
  return Number((p?.movement || {}).walking) || 0;
}

/** [[label, value]] of the senses it has. */
export function sensesList(p) {
  return SENSES.filter(k => (p?.senses || {})[k]).map(k => [`${k[0].toUpperCase()}${k.slice(1)}`, p.senses[k]]);
}

/** Its current HP / VP / AC / hit dice / vitality dice -- the max (or its AC / dice) where none is stored. */
export function currentHP(p) {
  const v = p?.current?.hp;
  return v == null || v === '' ? Number(p?.combat?.maxHP) || 0 : Number(v);
}

export function currentVP(p) {
  const v = p?.current?.vp;
  return v == null || v === '' ? Number(p?.combat?.maxVP) || 0 : Number(v);
}

export function currentAC(p) {
  const v = p?.current?.ac;
  return v == null || v === '' ? Number(p?.combat?.ac) || 0 : Number(v);
}

export function inParty(p) {
  return !!p?.partySlot;
}
