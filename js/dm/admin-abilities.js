// DM console -- the Admin module's Abilities tab (the user's call, 2026-12-15: "på samme måte som moves og items", between
// Items and Status conditions): every ability, its description changed or a new one added here, and which Pokemon have
// it. Saved on the Pi (pi-server/app/admin.py save_ability) over the ability file, so the Pokedex, the Pokemon's
// pages and the battle's reminders have the new text at once.
//
// What an ability does in battle (its effects) is the code's, shown here read only. An ability that's new, or whose
// description changed, is marked 🔍 Needs a look -- its automation may no longer do what it says -- until the DM marks
// it checked, as a move is. Which Pokemon have an ability is set on their Pokedex entries.
import { DmAPI } from '../api.js';
import { showCombatAlert } from '../utils/combat-alert.js';
import { escapeHtml, toast, forgetSpecies } from './dm-common.js';
import { transferButtonsHtml, wireTransfer } from './admin-transfer.js';

const FILTER_KEY = 'dmAdminAbilityFilter';
const WHY = { new: 'New ability', description: 'Description' };  // what a mark says changed (admin.py _lay_ability)
const SLOT_NAMES = { primary: 'Primary', secondary: 'Secondary', hidden: 'Hidden' };
// When an effect happens, in words (the effects' `when.type` -- pi-server/docs/ability-effects-schema.md)
const WHEN = {
  passive: 'Always on', activated: 'Used', enter_battle: 'Entering battle', start_of_turn: 'Start of its turn',
  end_of_turn: 'End of its turn', start_of_round: 'Start of the round', hit_by: 'Hit by a move', hits: 'Hitting with a move',
  damaged: 'Taking damage', knocked_out: 'Knocked out', ko_dealt: 'Knocking out a foe', would_faint: 'About to faint',
  condition_gained: 'Getting a condition', move_used: 'Using a move', contact: 'Touched', targeted: 'Targeted',
  ally_targeted: 'An ally targeted', ally_hit: 'An ally hit', ally_fainted: 'An ally faints', crit_taken: 'Taking a crit',
  crit_dealt: 'Landing a crit', attack_missed: 'An attack misses it', switched_out: 'Switched out', save_failed: 'Failing a save',
};

let _abilities = null; // the Admin answer: every ability (admin.py ability_list)
let _ability = null;   // the ability on the form ({...}, `isNew` while it hasn't been saved)
let _onCount = null;   // told how many abilities need a look (the tab's button)

const val = id => document.getElementById(id)?.value ?? '';

/** The Abilities tab's button is told how many abilities wait for a look (`fn(count)`), now and after every change. */
export function onAbilityReviewCount(fn) {
  _onCount = fn;
  if (_abilities) fn(reviewCount());
  else DmAPI.adminAbilities().then((a) => { _abilities = _abilities || a; fn(reviewCount()); }).catch(() => {});
}
const reviewCount = () => (_abilities || []).filter(a => a.review).length;

const automated = a => a.effects.length && !a.manual;

/** One effect in a few words: when, and what. */
function effectLine(e) {
  const w = e.when || {};
  const when = w.type === 'activated' ? `Used${w.action ? ` (${w.action})` : ''}`
    : WHEN[w.type] || String(w.type || '').replace(/_/g, ' ');
  const what = e.kind === 'manual' ? 'a reminder -- the DM handles it' : String(e.kind || '').replace(/_/g, ' ');
  // ...and what it's about, where the effect names it (a condition, damage types, a stat)
  const about = [e.apply, ...(e.damageTypes || []), ...(e.conditions || []), ...(e.filter?.moveTypes || []), e.stat]
    .filter(x => typeof x === 'string' && x).map(x => x.replace(/_/g, ' '));
  return `<div class="dm-ab-effect"><span class="dm-mv-cat">${escapeHtml(when)}</span> ${escapeHtml(what)}${about.length ? `: ${escapeHtml([...new Set(about)].join(', '))}` : ''}${e.limit?.uses ? ` <span class="dm-hint">(${e.limit.uses}× per ${escapeHtml(String(e.limit.per || '').replace(/_/g, ' '))})</span>` : ''}
    ${e.note ? `<div class="dm-hint">${escapeHtml(e.note)}</div>` : ''}</div>`;
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

export async function drawAbilities(body) {
  try {
    _abilities = await DmAPI.adminAbilities();
  } catch (err) {
    body.innerHTML = `<div class="dm-loading">Couldn't load the abilities: ${escapeHtml(err.message)}</div>`;
    return;
  }
  _onCount?.(reviewCount());
  let filter = '';
  try { filter = localStorage.getItem(FILTER_KEY) || ''; } catch (e) { /* every ability */ }
  body.innerHTML = `
    <div class="dm-editor">
      <aside class="dm-editor-tools">
        <div class="dm-editor-head"><h2>✨ Abilities</h2><span class="dm-pill ok">${_abilities.length}</span></div>
        <input class="dm-input" id="admAbSearch" placeholder="Search an ability or a Pokémon…" autocomplete="off">
        <select class="dm-select" id="admAbFilter">
          <option value="">Every ability</option>
          <option value="review">🔍 Needs a look</option>
          <option value="edited">✎ Changed or added here</option>
          <option value="question">❓ Waiting on a question</option>
          <option value="auto">⚙️ Automated in battle</option>
          <option value="manual">✋ Not automated</option>
          <option value="unused">No Pokémon has it</option>
        </select>
        <button class="dm-btn primary" id="admAbNew">＋ New ability</button>
        ${transferButtonsHtml()}
        <div class="dm-pdx-list" id="admAbList"></div>
      </aside>
      <section class="dm-editor-canvas" id="admAbForm"><div class="dm-cs-empty">Pick an ability on the left, or make a new one.</div></section>
    </div>`;
  const filterEl = document.getElementById('admAbFilter');
  if ([...filterEl.options].some(o => o.value === filter)) filterEl.value = filter;
  const list = () => {
    const q = val('admAbSearch').trim().toLowerCase(), f = val('admAbFilter');
    const keep = {
      '': () => true, review: a => a.review, edited: a => a.edited || a.added, question: a => a.question,
      auto: a => automated(a), manual: a => !automated(a), unused: a => !a.pokemon.length,
    }[f] || (() => true);
    const hits = _abilities.filter(a => keep(a)
      && (!q || a.name.toLowerCase().includes(q) || a.pokemon.some(p => p.name.toLowerCase().includes(q))));
    // the ones waiting for a look first
    if (!f) hits.sort((a, b) => (b.review ? 1 : 0) - (a.review ? 1 : 0));
    document.getElementById('admAbList').innerHTML = hits.map(a => `
      <button class="dm-pdx-row dm-mv-row${_ability && !_ability.isNew && _ability.name === a.name ? ' selected' : ''}" data-ability="${escapeHtml(a.name)}">
        <span class="dm-pdx-main"><strong>${escapeHtml(a.name)}</strong><small>${a.pokemon.length} Pokémon · ${automated(a) ? '⚙️ automated' : '✋ not automated'}</small></span>
        <span class="dm-mv-marks">${a.review ? `<span class="dm-pill todo" title="Needs a look: ${escapeHtml(a.review.why.map(w => WHY[w] || w).join(', '))}">🔍</span>` : ''}${a.question ? `<span class="dm-pill todo" title="${escapeHtml(a.question)}">❓</span>` : ''}${a.added ? '<span class="dm-pill ok" title="Added here">New</span>' : a.edited ? '<span class="dm-pill ok" title="Changed here">✎</span>' : ''}</span>
      </button>`).join('')
      + (hits.length ? '' : `<div class="dm-hint" style="padding:0.4rem">${f === 'review' ? 'No ability is waiting for a look.' : 'No ability matches.'}</div>`);
  };
  list();
  document.getElementById('admAbSearch').addEventListener('input', list);
  filterEl.addEventListener('change', () => {
    try { localStorage.setItem(FILTER_KEY, filterEl.value); } catch (e) { /* not kept */ }
    list();
  });
  document.getElementById('admAbList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ability]');
    if (!b) return;
    _ability = { ..._abilities.find(a => a.name === b.dataset.ability) };
    list();
    drawAbilityForm(list);
  });
  document.getElementById('admAbNew').addEventListener('click', () => {
    _ability = { isNew: true, name: '', description: '', pokemon: [], effects: [], manual: false, question: '' };
    list();
    drawAbilityForm(list);
  });
  wireTransfer(body, {
    kind: 'abilities', what: 'abilities', fileName: 'Abilities',
    onImported: () => { dataChanged(); return drawAbilities(body); },
  });
  if (_ability) {
    if (!_ability.isNew) _ability = { ...(_abilities.find(a => a.name === _ability.name) || _ability) };
    drawAbilityForm(list);
  }
}

function drawAbilityForm(redrawList) {
  const ab = _ability;
  const box = document.getElementById('admAbForm');
  const auto = ab.manual
    ? '<span class="dm-hint">Manual by design -- the DM handles it in battle.</span>'
    : ab.effects.length ? ab.effects.map(effectLine).join('')
      : `<span class="dm-hint">${ab.isNew ? 'A new ability' : 'This ability'} has nothing automated yet -- the DM handles it in battle until it's set up.</span>`;
  const holders = ab.pokemon.length
    ? `<div class="dm-ab-holders">${ab.pokemon.map(p => `<span class="dm-mv-cat" title="${escapeHtml(SLOT_NAMES[p.slot] || p.slot)} ability">${escapeHtml(p.name)}${p.slot === 'hidden' ? ' (hidden)' : ''}</span>`).join('')}</div>`
    : '<span class="dm-hint">No Pokémon has it yet -- give it to one on its Pokédex entry.</span>';
  box.innerHTML = `
    <div class="dm-adm-form">
      <div class="dm-adm-head">
        <div>
          <h3 class="dm-cs-title">${ab.isNew ? 'New ability' : escapeHtml(ab.name)}</h3>
          <div class="dm-hint">${ab.isNew ? 'A new ability is marked 🔍 Needs a look until its automation has been set up and checked.'
            : 'Changing its description marks it 🔍 Needs a look -- what it does in battle may no longer match.'}</div>
        </div>
      </div>
      ${ab.review ? `<div class="dm-card dm-mv-review">
        <div><strong>🔍 Needs a look</strong> -- ${escapeHtml(ab.review.why.map(w => WHY[w] || w).join(', '))}${ab.review.at ? ` <span class="dm-hint">(${escapeHtml(new Date(ab.review.at).toLocaleDateString())})</span>` : ''}
          <div class="dm-hint">Check that the battle does what the ability now says, then mark it checked.</div></div>
        <button class="dm-btn small" id="admAbChecked">✓ Checked</button>
      </div>` : ''}
      ${ab.question ? `<div class="dm-card dm-mv-review"><div><strong>❓ Waiting on a question</strong><div class="dm-hint">${escapeHtml(ab.question)}</div></div></div>` : ''}
      <div class="dm-card">
        <div class="dm-field"><label for="admAbName">Name</label><input class="dm-input" id="admAbName" value="${escapeHtml(ab.name)}" ${ab.isNew ? '' : 'disabled title="An ability keeps its name -- the Pokédex entries know it by name"'} maxlength="60"></div>
        <div class="dm-field"><label for="admAbDesc">Description</label><textarea class="dm-input dm-adm-text" id="admAbDesc" rows="5">${escapeHtml(ab.description || '')}</textarea></div>
        <div class="dm-adm-actions"><button class="dm-btn primary" id="admAbSave">💾 Save ability</button></div>
      </div>
      <div class="dm-card">
        <div class="dm-field"><label>Pokémon with this ability</label>${holders}</div>
        <div class="dm-field"><label>In battle</label><div class="dm-ab-effects">${auto}</div></div>
      </div>
    </div>`;

  document.getElementById('admAbSave').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const saved = await DmAPI.adminSaveAbility({ name: val('admAbName'), description: val('admAbDesc') }, !!ab.isNew);
      afterSave(saved, redrawList);
      toast(saved.review && (!ab.review || saved.review.why.length > ab.review.why.length)
        ? `${saved.name} is saved -- marked 🔍 Needs a look.` : `${saved.name} is saved.`);
    } catch (err) {
      showCombatAlert(err.message, { title: "Couldn't save the ability" });
      btn.disabled = false;
    }
  });
  document.getElementById('admAbChecked')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      // only the mark goes -- what's typed on the form and not saved yet stays
      const checked = await DmAPI.adminAbilityChecked(ab.name);
      const i = _abilities.findIndex(a => a.name === checked.name);
      if (i >= 0) _abilities[i] = checked;
      ab.review = null;
      btn.closest('.dm-mv-review')?.remove();
      _onCount?.(reviewCount());
      redrawList();
      toast(`${ab.name} is checked.`);
    } catch (err) {
      showCombatAlert(err.message, { title: "Couldn't mark it checked" });
      btn.disabled = false;
    }
  });
}

/** The console's own copies of the game data read again -- the Pokédex entries carry their abilities' descriptions
 * (a battle page quotes the new text once it's opened again). */
function dataChanged() {
  DmAPI.forgetCachedData();
  forgetSpecies();
}

/** An ability saved: the list, the form and the tab's count show it, and the console's data is read again. */
function afterSave(saved, redrawList) {
  const i = _abilities.findIndex(a => a.name.toLowerCase() === saved.name.toLowerCase());
  if (i >= 0) _abilities[i] = saved; else _abilities.push(saved);
  _ability = { ...saved };
  dataChanged();
  _onCount?.(reviewCount());
  redrawList();
  drawAbilityForm(redrawList);
}
