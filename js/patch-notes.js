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
    id: '2026-12-02',
    title: 'Since the Dec 2 session',
    players: {
      items: [
        "🔑 No more picking your trainer every time! Log in once with your PIN and Continue Journey takes you straight in on that device, splash art and all. Borrowed someone else's? Settings on the start screen has a button to forget the trainer.",
        "🍓 Held items work by themselves in battle now! Your Pokémon eats its Oran, Sitrus, Leppa, Cheri, Occa and other berries the moment it needs them, for free. You just roll if there's a roll.",
        "🍓 Berries you eat on purpose (Frostcap, Mistberry, Zephyr Seed...) get their own Eat button on the Pokémon's card and cost its bonus action.",
        "🎒 Using something from your bag is your trainer's action now. Pick the item, pick who it's for, roll, done. It can go to anyone in the battle.",
        "🧲 Leftovers, Life Orb, Shell Bell, Flame Orb, Focus Band, King's Rock, Air Balloon, Scope Lens, Quick Claw, Assault Vest and friends all do their thing on their own.",
        "🐹 Item abilities too: Cheek Pouch, Gluttony, Harvest, Klutz, Magician, Pickup and Unnerve.",
        "💔 Eaten is eaten: a used berry or potion is really gone after the battle.",
        "🤲 Your inventory shows who's holding what now (\"Oran Berry (x2) · held by Rattata\"). Take an item off a Pokémon in Edit Pokémon and it asks: back in the bag, or used up? If it wasn't in your inventory yet, it gets added. Use, Edit and Remove leave the held ones alone.",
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
        "💥 Moves that hit everyone around you (Bug Buzz, Earthquake, Boomburst...) stay around you now. You can't drag them across the map anymore.",
        "☄️ Draco Meteor drops all 3 meteors now, one after another, and each one gets its own save.",
        "💨 Smokescreen always starts from you now, aimed like any other line move.",
        "📐 Cone and Line on the battle map have a length list now: pick one of your moves or any distance from 5ft to 120ft and see what it would cover.",
        "🌟 Supernova can be charged: let it go right away at 30ft, or keep charging for 60ft next turn and 100ft the turn after.",
        "🐛 Fixed multiple move bugs.",
        "⚡ Speed abilities count on the map now: Chlorophyll, Swift Swim, Sand Rush, Slush Rush, Quick Feet and Slow Start change how far you can move.",
        "🦒 Long Reach gives your melee moves 5ft extra reach.",
        "🌟 Abilities that help your allies work now: Victory Star (+1 to hit), Battery, Flower Gift and Flower Veil.",
        "🌀 Abilities you use yourself ask who they're for: Forest Blessing heals the Pokémon you pick, Healer cures the one you touch, Imperial Authority frightens your enemies (it used to frighten itself...).",
        "💡 The save window reminds you of abilities that give advantage against one condition (Early Bird, Wonder Skin, Comforting Presence).",
        "🐛 Fixed a bunch of abilities: Synchronize, Plus and Minus with a friend's Pokémon, Bad Dreams no longer hurts sleeping allies, Defiant, Transformer's forms, Between Worlds and Curiosity.",
        "🌿 Mega Drain and Giga Drain are real attacks now: pick a target, roll to hit and for damage, and half the damage heals you. Before, they only healed and never hurt anyone.",
        "🧘 Using the same concentration move again (Double Team twice...) restarts it instead of stacking a second one on top.",
        "🔍 Study picks the one creature you study. It used to grab everyone around you.",
        "🐂 A missed attack doesn't force a save anymore: Horn Attack only knocks prone on a hit.",
        "⚡ When an attack does nothing to a type (Discharge on a Ground type), its side effects come unticked.",
        "📢 Follow Me, Hyper Voice, Boomburst and other \"all enemies\" moves only pick enemies in their area now, not your own team.",
        "🔔 Heal Bell, Aromatherapy, Haze and friends cost their VP and your action even when there was nothing to cure.",
        "🌅 Radiant Hope heals your allies first and then asks what you take back, with the heal you rolled already filled in. It used to ask before anyone was healed.",
        "☑️ Pressing Apply selected with nothing ticked tells you so instead of quietly dropping the move.",
        "🔓 Hitting someone who's concentrating no longer freezes the screen: the \"Waiting for possible reactions\" box used to stay on top of their concentration save, so nobody could answer it.",
        "😵 Flinch wears off at the end of the flinched Pokémon's next turn. It used to stay until someone took it off.",
        "🚫 Status conditions don't stack: paralyzed again while already paralyzed just refreshes it.",
        "💘 Captivate works by itself: if the attacker fails the WIS save, the attack is blocked without anyone ticking it.",
        "🌑 Two Pokémon with the same aura (Dark Aura, Fairy Aura) no longer double the damage twice.",
        "🤖 A lot more moves sort themselves out now. Before, they needed someone to tick a box:",
        { title: "Moves that work by themselves now", list: [
          "String Shot, Electroweb, Toxic Thread, Cotton Spore: restrained once the speed hits 0. Glaciate: frozen.",
          "Beat Up: disadvantage when the target is completely surrounded.",
          "Yawn: falls asleep at the end of its next turn. Light Spike: unconscious when the drowsiness ends.",
          "Flavor Savor: only works on smaller Pokémon, and swallows on your next turn if you kept concentrating.",
          "Petal Dance: used again the next turn, it hits automatically, then you get confused.",
          "Chronoflame: the target rolls the d4 for exhaustion.",
          "Noodly Appendage, Whispering Winds: a natural 1 on the save gives the extra condition. Whispering Winds also gives -5 to hit.",
          "Spite, Grudge, Electrify, Etheric Discharge, Snatch: the save is rolled and the effect happens if it fails. Spectral Surge steals on a hit.",
          "Hover only blocks Ground moves, and Crafty Shield only blocks status moves.",
          "Parry: both sides roll and the higher one wins.",
          "Skyward Soar and Wide Guard ask for the d20 from their second use on. Skyward Soar lifts you 60ft if the attack misses.",
        ] },
        "😤 Guts: no disadvantage from being poisoned or burned. Dark Native: a Dark-type gets double proficiency on its own moves' attack rolls and DCs.",
        "💚 Heal Pulse, Soft-Boiled, Maintenance, Yawn and other moves for one creature let you pick just one target. Before, you could tick everyone.",
        "🛡️ Wide Guard is only offered against a move that hits at least two of your side. Quick Guard is only offered on the very first turn of the battle.",
        "📱 When it's your trainer's or Pokémon's turn, your phone shows its card by itself. After one of your Pokémon reacted, the phone used to stay on that Pokémon, so your trainer's End Turn wasn't there.",
        "🧲 Magnetic Pulse only picks Steel types in its area, Spore Cloud skips Grass types, Flower Shield picks Grass types, and Gear Up / Magnetic Flux pick Plus and Minus Pokémon. You can still tick someone else by hand.",
        "🆕 New trainers start with d8 hit and vitality dice (it used to say 1, which gave half an HP), and their AC follows DEX until you type your own.",
        "⬆️ Levelling up in Edit Trainer updates your proficiency and party slots too. A buff you just unlocked (Second Wind, Rapid Orders, battle dice...) is full right away instead of waiting for a long rest.",
        "🎓 Picking a specialization adds its bonus by itself: +1 to the ability score or the skill it gives. If you get to choose (Alchemist, Team Player...), the app asks which one. A second specialization at level 10 is added next to the first one instead of replacing it.",
        "❤️ When your Pokémon levels up or evolves, it gets the extra max HP as current HP too. A full Bulbasaur becomes a full Ivysaur.",
        "🌙 Long rest works without Pokémon in your party: you rest alone and still get your HP, VP, dice and buffs back.",
        "🔒 Your PIN isn't written to the server's log anymore.",
        "🔤 Nicknames, comments and your own items show exactly as you typed them, symbols included.",
        "📱 On a phone, the ← button no longer covers POKÉ CENTER or the Register New Pokemon heading.",
        "🌍 Magnitude and Cyclone Charge deal damage now: roll the table's die (d100 / d6) and the row it lands on is the damage. Before, everyone made the save and nobody got hurt.",
        "🧊 Chill, Superheat and Stormwind work now: the whole battlefield turns cold, hot or windy for 5 rounds. Before, Use Move did nothing at all.",
        "😠 Grudge, Spite and Torment only pop up when it's your own Pokémon that gets hit, not a friend next to it. Grudge only when the hit knocks you out, and it drains once instead of twice.",
        "🔋 Draining VP never takes more than the attacker has left, and never pushes it below 0.",
        "🛡️ Fur Coat, Void Shift and other once-per-rest abilities aren't offered after they're used up. Saying yes to a used-up one used to make the whole hit disappear.",
        "💫 Healing Wish and Lunar Dance show how much the new Pokémon actually got healed.",
        "🧛 Strength Sap and Spectral Surge only pop up when someone raises their stats, and Heal Block only when someone heals. Strength Sap used to be able to stop Healing Wish.",
        "🔁 Enemy trainers switch Pokémon like you do: with ⇄ Switch Pokémon, U-turn, Baton Pass and the rest, and Dragon Tail can force their Pokémon out. Wild Pokémon can't switch.",
        "🎲 Raising a Pokémon's STR, DEX or CHA in Edit Pokémon updates its modifier and initiative too. Before, they only changed with a level-up, so a few Pokémon rolled initiative one point off. Those are fixed now.",
        "📱 Reloading the battle page during your Pokémon's turn shows that Pokémon's card, with its moves and End Turn. Before, it showed your trainer and you had to tap your Pokémon first.",
        "⏳ Starting another move while a save waits on someone else's phone doesn't break the first move anymore. Before, the first one never finished and that screen stopped showing reaction offers and save requests until it was reloaded.",
        "🎵 Perish Song really counts down now: a creature that failed the save faints at the start of its own turn 3 rounds later, unless it's switched out first. Before, it was only a label and nobody ever fainted from it.",
        "🧠 A lot more always-on abilities work by themselves now:",
        { title: "Abilities that work by themselves now", list: [
          "Stall always goes last. Mischief Maker gets 🎭 buttons on its card to take its turn next, last, or first next round.",
          "Triage, Grassy Surge, Imposter, Mercury's Blessing: those moves are bonus actions. Dazzling and Queen Majesty make everyone else's bonus-action moves cost a full action.",
          "Air Lock and Cloud Nine switch off everyone's weather abilities. Forecast changes Castform's type with the weather.",
          "Contrary flips stat changes (Growl raises your attack). Truant can't use the same move two rounds in a row.",
          "Poison Heal heals instead of taking poison damage. Steadfast can pass a failed save against a condition once per battle.",
          "Aroma Veil: allies nearby pass WIS saves by themselves. Mystical Presence uses its CHA for saves when that's better.",
          "Infiltrator ignores Protect and the other blocking reactions. Unaware ignores the target's AC and save boosts. Keen Eye isn't bothered by being blinded or by invisible targets.",
          "Skill Link: d4 multi-hit moves always hit at least twice. Pure Waters stops the side effects of moves used near it.",
          "Fortune's Favor: roll a 1 and you can spend a Luck Point to roll again (half its level in points, your trainer's rolls too).",
          "Reality Weaver: switch the third eye on with 👁 on its card, then it can use its reaction to make a d20 roll nearby be rolled again.",
          "Negating Cone: the bonus action switches it on and off. Turn the token to aim it. Non-Normal moves don't work inside it.",
          "Abyssal Presence: enemies within 60ft pay double movement. Winter Roots heals half of what an ally nearby drains.",
        ] },
        { title: "Abilities that changed after the DM's answers", list: [
          "Dark Aura, Fairy Aura and Gravity Well boost everyone else's moves, never the holder's own.",
          "Arena Trap and Shadow Tag only trap enemies, and they really stop ⇄ Switch now (U-turn and friends still work). Arena Trap lets flyers and Levitate go.",
          "Battle Tactics: one extra action, the first time it drops below half HP. If that happens on someone else's turn, the action comes on its next turn.",
          "Frigid Aura, Vector, Peace Aura and Royal Decree: the save DC is the holder's own score (17 CON = DC 17).",
          "Peace Aura, Freezing Aura and Time Warp ask for the save by themselves when your turn starts or ends near them.",
          "Vector: its owner picks poisoned, paralyzed or slowed. Fail by 5 or more and Safeguard doesn't help.",
          "Molten Armor: a Fire hit superheats it for a round, and its own melee attacks deal extra fire damage meanwhile.",
          "Reality Ripper: moves with \"slash\" in the name ignore resistances and immunities.",
        ] },
        "🔒 When Arena Trap or Shadow Tag holds your Pokémon, ⇄ Switch Pokémon is greyed out with a line saying who's holding it. No more rolling initiative just to be told no.",
        "⏳ A start-of-turn popup that waits on another screen (the DM rolling Time Warp's damage on you) doesn't hang anymore. Before, the DM answered and nothing happened.",
      ],
    },
    dm: {
      items: [
        "🍓 Held items and berries work by themselves in battle, for your creatures too. If there's a roll, it pops up on the screen of whoever controls the Pokémon. Using a bag item is the trainer's action.",
        "❓ A few items have no number in their text, so they do nothing until you decide: how much damage a Type Gem adds, plus Crystalfruit's confusion, Magnetoberry, Sandglass Fruit, Thornfruit and Reviva Berry.",
        "✨ New Abilities tab in Admin (between Items and Status conditions): every ability with its description, which Pokémon have it and what it does in battle. Fix a description or add a new ability there. Changing one marks it 🔍 Needs a look until you press Checked, like moves. Export / Import too.",
        "👊 Iron Fist works on every move with \"punch\" in its name, your own new ones too. Defiant only kicks in when a move gives a real status condition (the ones on the Status conditions tab), not when a stat is lowered.",
        "🌀 Abilities only cost an action, bonus action or reaction when their text says so; the rest fire by themselves. Proper Form no longer costs a reaction, and Royal Decree no longer costs an action (it's a reminder for now, since its save DC isn't set).",
        "🐛 Ability fixes: speed abilities on the map, Long Reach, ally auras (Victory Star, Battery, Flower Gift, Flower Veil), Imperial Authority, Forest Blessing, Healer, Spotless and Formation Leader hit the right creatures, Synchronize ignores immunity, Bad Dreams and Frigid Aura spare other players' Pokémon, Transformer's forms replace each other.",
        "🔗 New Table zoom button next to your zoom buttons: turn it off to zoom on your own screen only, while the table keeps showing the whole map.",
        "⇄ Players can switch Pokémon on the adventure map now: they tap their trainer, then Switch Pokémon.",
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
        "💥 Moves that hit everyone around the user stay around the user now: no Stamp or All map, just take squares out by hand if you need to.",
        "💨 Smokescreen is a line move now: a 60ft line aimed from the user, and the smoke stays on the map where it went.",
        "📐 Cone and Line on the map toolbar: pick the length from the list (the token's own moves, or 5–120ft) to see what it covers.",
        "☄️ Draco Meteor: place 3 impacts one after another. A creature caught in two of them saves twice.",
        "🌟 Supernova charges: 30ft right away, 60ft next turn, 100ft on the third turn.",
        "🧪 Ran 10 test battles, 3 against 3 with random Pokémon, and fixed what broke: Mega Drain and Giga Drain never dealt damage (only healed), the same concentration move used again stacked instead of restarting, Study ticked everyone around its user (Nightmare and Record Keeper had the same problem), Horn Attack's save came even on a miss, Follow Me, Roar and Hyper Voice-style moves ticked their own side, Radiant Hope asked for its recoil before anyone was healed, and Heal Bell with nobody to cure cost nothing.",
        "☑️ Apply selected with nothing ticked (a \"Choose one\" left open, like Bulk Up's) now says so, instead of closing and quietly dropping the move.",
        "🪟 When you play both the attacker and the one reacting (an enemy reacting to an attack you enter for an away player), the attacker's popup shrinks to a small card in the bottom-right corner, under everything else, so the reacting Pokémon's moves and move card stay clear. A reaction that attacks (Sucker Punch) gets its own roll popup, and the first attack carries on afterwards -- it used to get lost.",
        "🚫 Status conditions don't stack any more: the same one again refreshes it (newest source, duration and DC), and the log says so. Flinch wears off at the end of the flinched Pokémon's next turn.",
        "💘 Captivate blocks the attack by itself when the attacker fails the WIS save. Two of the same aura (Dark Aura, Fairy Aura) count once.",
        "⚡ A target immune to the hit (×0 -- Discharge on a Ground type) gets the move's side effects unticked, with a note. Tick them anyway if you want.",
        "📝 Log: a move paid with more VP than its user had says how much came off HP (\"out of VP, 13 came off HP\"), and Pain Split says when someone stopped at their max HP.",
        "🎚️ Damage tiers are on the way: Admin › Moves has a Damage by tier grid (dice for tiers 1–5 at each level), and Pokédex entries have a Damage tier (only you see it). Both are in Export / Import, so you can fill a whole file in and import it. Battles still use the normal dice for now.",
        "🐛 Fixed multiple move bugs.",
        "🤖 Almost every move effect that used to wait for a tick is worked out by the battle now: speed down to 0 (String Shot & co.), Beat Up's \"surrounded\", natural-1 saves (Noodly Appendage, Whispering Winds), Chronoflame's d4 (asked of the target), Hover / Crafty Shield (only against the right move), Parry's contested roll, Spite / Grudge / Electrify / Etheric Discharge / Snatch saves, Spectral Surge's attack roll, Petal Dance's second turn, Yawn, Light Spike's sleep, Flavor Savor's swallow, Skyward Soar's 60ft on a miss, and the d20 on Skyward Soar's, Wide Guard's and Grudge's later uses. Still yours: Artifact Light and White Bloom.",
        "😤 Guts ignores the poisoned / burned disadvantage. Dark Native doubles a Dark-type's proficiency (its own moves' attack rolls and its DCs).",
        "🧪 Ran 20 more test battles, 3 against 3 with random Pokémon. Fixed: moves for one creature (Heal Pulse, Soft-Boiled, Maintenance...) let you tick several targets, Wide Guard was offered against single-target attacks, and Quick Guard was offered all battle instead of only on the first turn.",
        "🧲 Moves that only touch some creatures in their area tick only those now: Magnetic Pulse (Steel types; tick a trainer in metal armor by hand), Spore Cloud (not Grass), Flower Shield (Grass), Gear Up and Magnetic Flux (Plus / Minus). Magnetic Pulse used to ask everyone around for its save.",
        "🗺️ Moving or turning a token on the battle map out of its turn, or a player's token, now asks in a popup first (\"It's not Pikachu's turn. Move it there anyway?\"). Turning asks once per token you pick, not once per step.",
        "📱 Tested with three screens at once (you plus two players on phones, logged in as test trainers): joining, initiative, placing, reactions on the players' phones, Parry's and Chronoflame's rolls on the right phone, and moves that move creatures around all work. Fixed: after a player's Pokémon reacted, their phone stayed on that Pokémon when the trainer's turn came.",
        "📉 Wrathini, Ragonair and Furionite have no stats or dice in the Pokédex yet, so they came out at negative max HP (Ragonair L12: -48). They get at least 1 HP now, but fill them in under Admin › Pokédex entries before you use them.",
        "🧮 Trainers' proficiency and party slots follow their level on every save. Kameo was level 6 with +2. Now +3, and Perception from Bird Keeper was added too. The server fixes this by itself when it starts.",
        "🎓 A specialization's bonus (+1 to a score or a skill) is added when the player picks it, and they choose when there's a choice.",
        "🧪 Every Pokémon in the Pokédex (all 449) fought in test battles, about 6500 moves in all. The fixes are in the players' list.",
        "🎒 NPC trainers bring a real party: their first Pokémon goes out and the rest wait in the party (🎒). Switch with ⇄ Switch Pokémon on the trainer's card, or with U-turn, Baton Pass and the rest. Dragon Tail makes you pick who comes in. Wild Pokémon can't switch, and Dragon Tail pushes them away instead.",
        "🙋 When two of your creatures can react to the same attack, reacting with one brings the other one's offer back right after. It used to time out quietly while the attack waited about 40 seconds.",
        "📱 Tested a battle with three phones that go to sleep, lose their connection and get reloaded in the middle of turns. Every phone caught up with the battle by itself. Fixed: if you started a second move while the first one's save was waiting on a sleeping phone, your screen stopped showing reaction offers and saves (players waited up to 2 minutes on you). A reload fixed it, and now it doesn't happen at all.",
        "🧠 Always-on abilities work by themselves now (the full list is in the players' notes). New card buttons: 👁 for Reality Weaver's third eye (on/off), 🎭 for Mischief Maker (Go next / Go last / First next round). Negating Cone aims where the token faces. Klutz, Unnerve, Pickup, Gluttony, Harvest and the other item abilities wait for the items work.",
        "❓ Your answers on 13 abilities are in (Download, Dark/Fairy Aura, Battle Tactics, Arena Trap, Shadow Tag, Frigid Aura, Molten Armor, Peace Aura, Reality Ripper, Royal Decree, Vector...). 7 questions are left for Benjakronk under 🔍 / ❓ in Admin › Abilities. Royal Decree still asks what kind of command it can give.",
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
