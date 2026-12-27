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
    id: '2026-12-02',
    title: 'Since the Dec 2 session',
    players: {
      items: [
        "Auto-login: after the first login, your device remembers your trainer (reset it in Settings)",
        "Added item automation in battle, for held items, berries and items from the bag",
        "Items given to a Pokémon now leave the inventory, and go back when you take them off",
        "Added automation for most abilities",
        "Automated more move effects",
        "Adjusted move logic to fix AoE issues",
        "Fixed multiple move and ability bugs",
        "Added a Range button on the battle map to highlight the range of a move",
        "Cone and Line on the battle map now have a list of lengths",
        "Added Dash action",
        "Movement refills when your turn ends",
        "Status conditions no longer stack",
        "Turn order shows who is taking a reaction",
        "Your phone shows the right card when it's your turn",
        "Added switching Pokémon on the adventure map",
        "Battles on the adventure map now start and end where you stand",
        "Specialization bonuses are added automatically",
        "Levelling up now updates proficiency, party slots, buffs and HP",
        "Fixed screens getting stuck during reactions and saves",
        "Added more sprite animations and battle animations",
      ],
    },
    dm: {
      items: [
        "Added item automation in battle (some items still need your ruling, ask ShimAI which)",
        "Added automation for most abilities",
        "Automated more move effects",
        "Adjusted move logic to fix AoE issues",
        "Fixed multiple move and ability bugs",
        "Added an Abilities tab in Admin",
        "Added damage tiers in Admin (not used in battle yet)",
        "Added a Range button on the battle map to highlight the range of a move",
        "Added Dash action",
        "Status conditions no longer stack",
        "You can act with any of your creatures outside their turn",
        "NPC trainers now have a party and can switch Pokémon",
        "Added allies: creatures that fight with the players",
        "Creatures can be renamed from their card",
        "Clicking a creature on the Map tab shows its card",
        "Added switching Pokémon on the adventure map",
        "Battles on the adventure map now start and end where everyone stands",
        "Added a Duplicate button for wild Pokémon on the adventure map",
        "Added a Table zoom button, and dragging to move a zoomed map",
        "You can watch a player's evolution in the DM console",
        "Long lists now show everything",
        "Fixed the adventure map going blank",
        "Fixed screens getting stuck during reactions and saves",
        "Added more sprite animations and battle animations",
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
