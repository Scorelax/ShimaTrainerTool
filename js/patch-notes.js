// Patch notes (the user's call, 2026-11-18): what's new since the last session, in plain, casual words -- it's a game
// with friends, not a release note. The players see `players` from the 📜 Patch Notes button on the start screen
// (js/pages/index.js); the DM sees `dm` from the Patch Notes button on the DM console's rail (js/dm/patch-notes.js).
//
// Newest first. To add a new round after a session: put a new entry at the top with a new `id` (the button lights up
// again for everyone who hasn't opened it since). No dates on the single changes -- just what's different.
// An item is a line, or { title, list } for a line with names under it (the new animations go on top that way, the
// user's call, 2026-11-28 -- only files new on the Pi since the last session; evolution videos are left out).
// No intros, just the lists (the user's call, 2026-11-28).
export const PATCH_NOTES = [
  {
    id: '2026-11-18',
    title: 'Since the Nov 12 session',
    players: {
      items: [
        { title: '🎞️ Added animations:', list: ['Cherpish', 'Denarius', 'Scalareph'] },
        { title: '⚔️ Added battle animations:', list: ['Albawk', 'Amplifuzz', 'Boradin', 'Caredevil', 'Cherpish', 'Circuitail', 'Denarius', 'Dracquatic', 'Flarelex', 'Hydrasylph', 'Igniscairn', 'Moltling', 'Octodendron', 'Octuber', 'Prayblade', 'Salamandrop', 'Scorab', 'Tangela (Stalker Form)', 'Toxchick', 'Toxeak', 'Yukinarbor'] },
        '🖼️ Added a bunch more item pictures.',
        '🔁 Fixed reactions getting the battle stuck in a loop (the Rapid Orders soft lock). You can react to someone taking an extra action now too.',
        "💥 Area moves (like Rock Slide): everyone caught in it rolls their save at the same time on their own phone, and the damage is rolled once for everybody. There's a little panel showing who's still rolling.",
        '🛡️ You can react (Protect and friends) while the attack is being rolled, not only the second you get targeted. Same for area moves while the saves are coming in.',
        "⏱️ The 10 second timer on a reaction offer doesn't start until you can actually see it.",
        "🪟 Popups don't pile up on top of each other anymore. They wait in line and show up one at a time.",
        '🎬 Move animations wait until the hit has actually landed and everyone is done reacting, so no more animations going off way too early. The big screen plays them properly now too.',
        '👻 Spite works like it should.',
        '⏳ The waiting screens tell you who you are actually waiting on.',
        '🎯 You can pick your targets right on the battle map instead of the card grid. Just hit "Pick on the map".',
        '💚 Whoever\'s turn it is gets a green glow on the map, and the target you picked gets a pink ring.',
        '🗺️ If a fight starts out on the adventure map, you place yourself starting from where you were standing. When it\'s over, the adventure picks up right where everybody ended up.',
        "✨ Added default evolution sequence when evolution video is not created yet.",
        "🎵 The evolution music keeps going when you hit Evolve instead of starting over, and the end of the video waits for the finish sound.",
        "🧪 Poison and burn don't hit you twice anymore at the end of your turn.",
        "🌿 Ingrain works properly now: no more attacking someone with it, and it heals once a turn instead of twice.",
        "📈 Healing moves (Recover, Roost, Moonlight, Synthesis and friends) and bonus dice (Growth, Sharpen...) get bigger with your level like the move says.",
        "😵 A Pokémon that's incapacitated, asleep, frozen or stunned can't use moves anymore. Snore and Sleep Talk still work while asleep, and the fire moves that thaw you still work while frozen.",
        "🛡️ Team-protecting reactions like Wide Guard only pop up when it's your own side getting hit.",
        "🌀 Thrash confuses you once, not once per hit.",
        "🔔 Heal Bell and Aromatherapy only cure the bad stuff now. They don't end your teammate's concentration or wipe its buffs anymore.",
        "🔍 The big battle map on the table can zoom in now, when the DM zooms in on a big map.",
        "◎ New Range button on the battle map (next to Cone and Line): pick one of your moves or a distance and it lights up every square in range. Pick a square to move to first and it shows the range from there.",
        "☁️ Smog, Spikes, Poison Gas and other moves you drop \"at a point\" have to go within the move's range now. Before, you could put them anywhere on the map.",
        "🔴 In the turn order, whoever is taking a reaction gets a red ring. The yellow one stays on whose turn it is, so you can see where the turn goes back to.",
        "💨 New Dash action next to Disengage: use your action to double your movement for the rest of the turn.",
        "🏃 Your movement refills as soon as your turn ends, so you can move during a reaction or a second wind.",
        "📏 Trainer cards show their Size and Movement now.",
        "🎯 A Pokémon you've switched out can't be picked as a target anymore.",
        "⇄ Adventure: tap your trainer and hit Switch Pokémon to swap who's out with someone from your party. The new one pops up right next to you.",
        "🧭 When a battle starts on the adventure map, you and your Pokémon are already in it, right where you stood. Just roll initiative and go.",
        "🗺️ When the battle ends, you stay where you were on the adventure map. Pressing End Battle after the DM already ended it doesn't kick you off the map anymore.",
        "⏳ Attacking as a reaction doesn't get stuck waiting anymore.",
        "🐛 Fixed multiple move bugs.",
      ],
    },
    dm: {
      items: [
        { title: '🎞️ Added animations:', list: ['Cherpish', 'Denarius', 'Scalareph'] },
        { title: '⚔️ Added battle animations:', list: ['Albawk', 'Amplifuzz', 'Boradin', 'Caredevil', 'Cherpish', 'Circuitail', 'Denarius', 'Dracquatic', 'Flarelex', 'Hydrasylph', 'Igniscairn', 'Moltling', 'Octodendron', 'Octuber', 'Prayblade', 'Salamandrop', 'Scorab', 'Tangela (Stalker Form)', 'Toxchick', 'Toxeak', 'Yukinarbor'] },
        '💬 Meet ShimAI, at the bottom of the rail. Ask it how to do stuff in the app, have it sum up the last battle, check on the party (HP, VP, conditions, held items, money), or get it to draft an encounter. The encounter one has blanks to fill in: Tab or Enter jumps to the next one.',
        '📋 The Battle module goes Encounter setup → Map setup → Post battle. Encounter setup is only about who\'s in the fight now, and Map setup is only the map.',
        '▶️ Start encounter from the adventure puts the fight in play right away, with your Pokémon and NPCs on the map where they stood, plus where the players were standing.',
        '🗺️ After a battle on the adventure map, the adventure carries on exactly like the battle map ended. Fainted ones stay where they dropped, caught ones are gone, hidden ones stay hidden.',
        "🏁 Post battle's button is now called Finish battle. It actually takes the battle's encounter out of play (even if you'd put it in play again in the meantime), and its creatures don't sneak into the next battle.",
        '📚 Post battle has a Previous battles list now. Every battle you finish goes in there, so you can go back and check what happened later.',
        "⭐ The XP section only shows the Pokémon that actually fought, with pictures of the trainers and their Pokémon.",
        '💥 Hit "Show impact" on any Pokémon or trainer (or on the names up top) to see what it did in the battle: the moves it used, who it hit and for how much, who hit it, and what happened round by round. Handy for handing out XP.',
        "🖼️ Display backgrounds: a location's folder shows that location's main picture.",
        "💥 Area moves: everyone rolls their saves at once, with a panel showing who's done and a \"Cancel the move\" button if a reaction should stop it.",
        '🔁 Fixed reactions getting stuck in a loop during Rapid Orders and other extra actions. Spite drains properly now too.',
        '🪟 No more three popups stacked on top of each other. They queue up and come one at a time.',
        '🎬 Animations wait until the hit lands and the reactions are over, and the display plays them reliably.',
        "💚 Whoever's turn it is glows green on every map, including yours.",
        "🏰 New in Admin: Dungeons! Draw rooms on a grid, join them with doors, locked gates, secret passages and one-way drops, stack floors with stairs, and give rooms triggers. Then flip to Play and you can track where the party is, what they've explored and where they can go next.",
        "🪜 Dungeon stairs: select a room and hit its 🪜 dot to see the other floor drawn whole and click where the stairs come out. ＋ Floor lets you slot a new floor on top, at the bottom or in between (stairs already there stay put). Paths are tubes now, and 🧊 3D layers shows the whole dungeon stacked up: drag to spin it, right-click and hold to move it.",
        "🎨 More dungeon stuff: pick any colour for a room, make it a triangle, and give it a picture (upload one or grab one of your display images). Names sit above the rooms now. Drag a path out to nowhere and it ends there, so corridors can bend, fork, or head up and down floors. In 3D, drag moves it and right-click turns it.",
        "✨ Added default evolution sequence when evolution video is not created yet.",
        "🎬 Admin → Pokédex entries: upload a Pokémon's battle animation, and an evolution video for each Pokémon it evolves into, right next to its animated pictures.",
        "🔧 Dungeons: turning the 3D view goes the way you drag now, and Delete sits up by the dungeon's title. The Admin Pokédex list shows the animated sprites, like the Pokédex module.",
        "🧪 Poison and burn don't hit you twice anymore at the end of your turn.",
        "🌿 Ingrain works properly now: no more attacking someone with it, and it heals once a turn instead of twice.",
        "📈 Healing moves (Recover, Roost, Moonlight, Synthesis and friends) and bonus dice (Growth, Sharpen...) get bigger with your level like the move says.",
        "😵 A Pokémon that's incapacitated, asleep, frozen or stunned can't use moves anymore. Snore and Sleep Talk still work while asleep, and the fire moves that thaw you still work while frozen.",
        "🛡️ Your Pokémon don't get offered Wide Guard and the like when one of your own is attacking the players anymore (that one could freeze your screen).",
        "⚙️ Energy Intensive (Mekko) drains its VP once at the start of its turn, not again on every End Turn.",
        "🌀 Thrash confuses once, not once per hit. Helping Hand shows its +1d6 in the log.",
        "🔔 Heal Bell and Aromatherapy only cure the bad stuff now, not concentrations or buffs.",
        "🔍 The table's battle map zooms with you: zoom in on the Map tab or in Edit map and the table zooms in on the same spot. Fit shows the whole map again. Nice for big grids.",
        "🔗 New Table zoom button next to your zoom buttons: turn it off to zoom on your own screen only, while the table keeps showing the whole map.",
        "⇄ Players can switch Pokémon on the adventure map now: they tap their trainer, then Switch Pokémon.",
        "📐 You can resize a map that's already running now: the adventure map, or a battle's Edit map. Everything on it moves along, and it won't let a Pokémon fall off the edge.",
        "✋ Zoomed in? Drag the map with the right mouse button, or hold Space and drag. The map editors also have a ✋ button: turn it on and any drag (or one finger) moves the map.",
        "🧭 Fixed the adventure map going blank when you moved an object (it happened if Map setup was left open in the Battle module). Battle maps had the same problem the other way round.",
        "📜 Long lists show everything now: all of the Pokédex entries, moves and items in Admin, and every Pokémon when you add them to a map. No more stopping at 250 or 300.",
        "◎ Range button on the battle map (next to Cone and Line): lights up every square within one of the token's move ranges, or any distance. Works on your Map tab too.",
        "☁️ Smog, Spikes, Hail and other moves dropped \"at a point\" have to go within their range now (they could go anywhere before).",
        "🎲 You can use moves and actions for any of your Pokémon and trainers whenever you want, not only on their turn. Out of turn you get an \"It's not their turn, are you sure?\" first.",
        "🗺️ Map tab: click a creature and its card shows up on the right, so you can move it and use its moves without switching tabs.",
        "🔴 Turn order: red ring on whoever is reacting, yellow stays on whose turn it is.",
        "🤝 Allies: tick \"Fights with the players\" on a creature (or 🤝 Ally in Map setup) and it's on the players' side. A trainer's tick in Map setup brings their Pokémon along.",
        "✏️ Click the name of one of your creatures on its card to rename it right there.",
        "💨 Dash for everyone: double movement for the turn. Movement also refills the moment a turn ends, and trainer cards show Movement.",
        "🧭 Start encounter on the adventure map: the players' trainers and Pokémon go straight into the battle on their squares, they only roll initiative. When it ends, everyone stays where they were on the adventure map.",
        "⏳ Fixed attacks made as a reaction getting stuck (Karl's Flame Burst never closed its reaction window, and Signe paid for Close Combat twice).",
        "⧉ Adventure: click a wild Pokémon with Creatures, hit Duplicate, then click squares to drop more of the same one. Done or Esc when you've got enough.",
        "🐛 Fixed multiple move bugs.",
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
