// Patch notes: a quick overview of what was worked on since the last session (the user's call, 2026-12-23: the long,
// chatty ones don't get read). The players see `players` from the 📜 Patch Notes button on the start screen
// (js/pages/index.js); the DM sees `dm` from the Patch Notes button on the DM console's rail (js/dm/patch-notes.js).
//
// One short line per area ("Added Dash action", "Added item automation in battle"): no explanations, no names of single
// moves, items or abilities, no emoji. More work on the same area goes under its line, not on a new one.
//
// Newest first. To add a new round after a session: put a new entry at the top with a new `id` (the button lights up
// again for everyone who hasn't opened it since). No dates and no intros. An item is a line, or { title, list } for a
// line with names under it (new animations go on top that way, the user's call, 2026-11-28 -- only files new on the Pi
// since the last session; evolution videos are left out).
export const PATCH_NOTES = [
  {
    id: '2026-12-27',
    title: 'Since the Dec 27 session',
    players: {
      items: [
        "Attack rolls now show in the battle log",
        "Automated more move effects",
        "Popups no longer end up behind the on-screen keyboard",
        "Added more sprite animations",
      ],
    },
    dm: {
      items: [
        "Post battle shows XP before and after, and how far it is to the next level",
        "Party shows how far each Pokémon is to the next level",
        "Fixed players showing twice in Post battle after leaving and rejoining",
        "Added weather planning (Clock is now called Date & Time)",
        "Weather shows in the top bar",
        "Added overlay pictures for the display",
        "Added room lights with scenes (still being tested)",
        "Attack rolls now show in the battle log",
        "Automated more move effects",
        "Added more sprite animations",
      ],
    },
  },
];

const SEEN_KEY = 'patch-notes-seen';

// Is there an entry this device hasn't opened yet? (lights the button)
export function hasUnseenPatchNotes(key = SEEN_KEY) {
  try { return !!PATCH_NOTES[0] && localStorage.getItem(key) !== PATCH_NOTES[0].id; } catch { return false; }
}

export function markPatchNotesSeen(key = SEEN_KEY) {
  try { if (PATCH_NOTES[0]) localStorage.setItem(key, PATCH_NOTES[0].id); } catch { /* not kept */ }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const itemHtml = (i) => (i && typeof i === 'object')
  ? `<li>${esc(i.title)}<ul class="patch-notes-sub">${(i.list || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul></li>`
  : `<li>${esc(i)}</li>`;

// The notes for one side ('players' | 'dm') as HTML: each entry's title, intro and list, newest first.
export function patchNotesHtml(side) {
  return PATCH_NOTES.filter(e => e[side]?.items?.length).map(e => `
    <section class="patch-notes-entry">
      <h3 class="patch-notes-title">${esc(e.title)}</h3>
      ${e[side].intro ? `<p class="patch-notes-intro">${esc(e[side].intro)}</p>` : ''}
      <ul class="patch-notes-list">${e[side].items.map(itemHtml).join('')}</ul>
    </section>`).join('');
}
