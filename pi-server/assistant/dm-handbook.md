# DM handbook — the DM console, screen by screen

The DM console is its own page (dm-console.html), run on the DM's laptop. Across the top: the brand, a status line
(the battle, whose turn it is), and the world clock / weather / pinned timers (click it to open the Date & Time module).
Down the left is the **rail** of modules: **Battle, Party, Pokédex, NPCs, Date & Time, PokéNav, Display, Admin** — and at the bottom
**📜 Patch Notes** (what's new in the DM console since the last session; a gold dot means there's something unread) and
**💬 ShimAI** (this chat, the assistant). The module open last opens again after a reload. Most things save to the Pi on their own a
moment after a change; there is rarely a Save button.

The screens around the table:
- **The players' app** on their phones (trainer card, their Pokémon, their Pokédex, the battle screen).
- **The board screen** (battle-map.html): the table's map screen. Shows the battle map during a battle; outside a
  battle it shows PokéNav's region map or the adventure map.
- **The display** (display.html): a second screen with backgrounds and pictures (always called "the display" on
  screen). Run from the Display module.

Code pointers (for searching): the DM console's modules are in js/dm/ — admin.js, admin-moves.js, admin-abilities.js, admin-world.js,
admin-transfer.js, encounters.js, map-editor.js, creature-setup.js, battle-live.js, party.js, give-pokemon.js, npcs.js,
pokedex.js, lights.js, lights-editor.js, map-weather-switch.js, clock.js, world-clock.js, pokenav.js, adventure.js, display.js, xp.js. The shared battle screen is
js/pages/combat-wip.js (the old js/pages/combat.js is retired). The server is pi-server/app/ (routes_combat.py runs
battles, routes_dm.py the DM's data, admin.py the Admin module).

---

## Battle module

With no battle running it has three tabs, in this order: **Encounter setup**, **🌿 Map setup**, **🏁 Post battle**.
While a battle runs: **Battle**, **🗺️ Map**, **📋 Encounter setup** (to build the next one meanwhile).

### Encounter setup — who the players will face
- The **encounter library** on the left (**＋ New encounter**, a search box). An encounter has a name, **Wild
  Pokémon**, **NPC trainers**, **Events** and **Notes**; its header has **Move to…**, **Save encounter**, **▶ Use for
  the next battle**, **Duplicate** and **Delete**.
- **Wild Pokémon**: **Add** (search a species), **Random** (a random encounter), **Add saved Pokémon**. Each one has
  its level, nature, held item, Shiny and Hidden boxes, and buttons **Info** (everything the Pokédex knows about its
  species, including how hard it is to catch), **⚙ Customize** (abilities, stat bonuses…), **Save** (into the saved
  Pokémon list), **Duplicate**, **Remove**.
- **NPC trainers**: **From the library** (the NPC module's NPCs) or **Random trainer**. Their Pokémon come with them:
  the first one goes out, the rest wait in the trainer's party (**🎒 in the party**; untick Hidden to send one out at the
  start too). In the battle an NPC trainer switches like a player's trainer: **⇄ Switch Pokémon** on the trainer's card
  (its turn), U-turn / Volt Switch / Baton Pass / Healing Wish / Lunar Dance on the Pokémon's own turn, and Dragon Tail
  makes the DM pick who comes in -- always from that trainer's own party, placed within 20ft of the trainer. Wild
  Pokémon (no trainer) can't switch; Dragon Tail pushes a wild one away instead.
- **Events** (**＋ Event**): shown beside the running battle, with a reminder when one is due (reinforcements, a
  collapsing cave, a timer…) — e.g. a countdown that fires on round 3.
- **Notes** with **＋ Note category**, under the encounter list. **Exclusions** (bottom left): species the random
  generators leave out.
- Folders: encounters can be sorted into folders (drag an encounter onto a folder, or **📁 Move to…** on the open
  one). The first time, "Planned encounters" and "Archived encounters" are made. Untick folder mode to see them all
  in one list.
- **▶ Use for the next battle** puts an encounter in play: its Pokémon and NPC trainers become the next battle's. Who
  is in the next battle is decided here and only here.
- An encounter can bring its own map (e.g. one started from the adventure); its header says so (✕ takes it off).

### Map setup — the map and where everyone starts
- The map editor shows the map exactly as the board screen will. Tools: **Objects** (trees, rocks, logs… sized in
  squares, turned to any angle, with a height in feet for line of sight, optionally making their squares difficult
  or blocked), **Terrain** (paint difficult / blocked squares), **Traps** (hidden squares; the DM is told when a
  creature walks onto one), **Eraser**. Objects can be hidden from the players until revealed.
- Placing an object: press a square and, still holding, move the pointer around to turn it; it's placed on release.
  Click a placed object to edit it; click it and then click elsewhere (or drag) to move it.
- Objects and items are added through a picker popup (search, several at once, "Add hidden").
- Maps can be saved and loaded again (Save map; Map setup loads saved maps).
- **Place on the map**: pick a creature (from the list or by clicking its token), click a square to stand it there
  (its own square again takes it off). Each Pokémon is built from the Pokédex at its level, nature and abilities, and
  can still be fine-tuned here (any number overridden, extra skills). A hidden creature can stand on the map too —
  see-through, only the DM sees it until shown. One not placed can join later.
- **▶ Start battle** starts it — the moment the players can join from their app.
- Uploading new map pictures (objects, backgrounds) is in **Admin › 🌲 Map pictures**.

### The running battle
- The middle is the same battle screen the players use, run as the DM: every DM creature has the same card, moves,
  saves and reactions as a player's Pokémon, and anything a player's attack asks of it (a save, a Sturdy roll) pops up
  for the DM.
- **The DM can act any time:** every DM Pokémon and trainer keeps its moves, Disengage / Attack, abilities and Switch
  open whoever's turn it is. Out of its turn the console first asks "It's not X's turn. Are you sure you want to do
  this?" (on Use Move, or on the action button); Yes goes ahead, Cancel leaves everything as it was. End Turn stays on
  the creature whose turn it is, and Hold Action stays an own-turn thing. Players' creatures still only act on their
  own turn.
- **Abilities** fire by themselves when their trigger happens (being hit, the start of a turn, rain...) and cost
  nothing. Only an ability whose text says the creature uses it ("as an action", "as a bonus action", "as a reaction")
  costs that, and those get a 🌀 button in the card's Actions row. The button asks which use (Imperial Authority's action
  or bonus action, Transformer's form) and who it's for: one creature picked from a list (Forest Blessing, Healer), or
  everyone it covers (enemies, allies in range, Formation Leader's formation). An effect the app can't play out (Royal
  Decree, which has no save DC yet) goes into the log as a reminder.
  Two more card buttons: 👁 switches Reality Weaver's "third eye is open" on or off (while it's on, the app offers its
  reaction to make a d20 roll within 60ft be rolled again), and 🎭 lets a Mischief Maker Pokémon go next, go last, or
  take the first turn of the next round. Negating Cone (a bonus action) points where its token faces, so turn the token
  to aim it. Of the abilities tied to held items, Pickpocket and Frisk are still up to the table; Klutz, Unnerve, Pickup,
  Magician, Gluttony, Harvest and Cheek Pouch work by themselves.
  Some ability saves use the holder's own score as the DC (Frigid Aura and Vector: its CON score; Peace Aura and Royal
  Decree: its WIS score). Aura saves at the start or end of a creature's turn (Peace Aura, Freezing Aura, Time Warp)
  pop up on that creature's screen. Arena Trap and Shadow Tag stop the enemies near them from using ⇄ Switch, but a
  move like U-turn still works. The trainer's ⇄ Switch button is greyed out then, with a 🔒 line saying who holds it.
- **Held items** work by themselves (Leftovers, Life Orb, Shell Bell, type boosters like Magnet, Flame Orb, Focus Band,
  Quick Claw, Assault Vest...). A berry with a trigger is eaten for free when its moment comes: Oran and Sitrus below half
  HP, Leppa at 0 VP, Cheri and the like on their condition, Occa and the like on a hit of their type (halved). A roll pops
  up for whoever controls the creature. A berry without a trigger (Frostcap, Mistberry...) has a 🍓 Eat button on the card
  and costs the Pokémon's bonus action. Items do nothing under Embargo, in Magic Room or with Klutz.
- **Items from the bag** cost the trainer's action: 🎒 Inventory on the trainer's card, pick the item, pick who it's for.
  Used items really leave the bag or the Pokémon. NPC trainers have no bag in the app: change HP or conditions by hand.
- **Held items and the inventory:** an item is in the inventory or held by a Pokémon, never both. Giving one in Edit
  Pokémon takes one out of the inventory (only one, if there are more); an item the trainer doesn't have can still be given.
  Removing it asks: into the bag, or used up. A released Pokémon's item goes to the bag.
- These items wait for the DM's ruling and do nothing extra yet: Type Gems (how much damage?), Crystalfruit's confusion,
  Magnetoberry, Sandglass Fruit, Thornfruit, Reviva Berry. Every held item on the list works at once for now.
- A creature that's incapacitated, stunned, asleep, frozen, petrified or unconscious can't use moves — its Use Move
  button says so (a failed confusion check makes it incapacitated for the rest of that turn). Snore / Sleep Talk still
  work while asleep, and the fire moves that thaw the user (Flame Wheel, Flare Blitz, Fusion Flare) while frozen.
  It can still end its turn.
- Reactions that guard someone else (Wide Guard, Baby-Doll Eyes, Sentinel Strike...) are only offered when it's the
  reactor's own side being attacked.
- A move meant for allies (Heal Bell, Aromatherapy, Tailwind, Safeguard, Wing Command...) only ticks the user's own side
  in "Who's caught in it?" when its area is marked; an enemy standing in it can still be ticked by hand.
- During a reaction any move can be used, not only reaction moves (the DM's call, for flavor).
- Turn order: yellow = whose turn it is (where the turn comes back to), red = who is taking a reaction or an extra
  action right now.
- An attack made as a reaction can't be reacted to: it opens no reaction window and goes straight to its roll.
- When the DM plays both sides of a reaction on the console (an enemy reacting to an attack the DM enters for an away
  player), the attacker's popup shrinks to a small card in the bottom-right corner, under everything else, so the
  reacting creature's card and move card stay free. An attacking reaction (Sucker Punch) gets its own roll popup, and
  the first attack carries on when the reaction is ended.
- Status conditions (the Status conditions tab's) don't stack: the same one again refreshes it with the newest source,
  duration and DC, and the log says so. Flinch wears off at the end of the flinched creature's next turn. Captivate
  blocks by itself when the attacker fails its WIS save. The same aura (Dark Aura, Fairy Aura) counts once. A fainted Pokémon's aura stops (it returns if the Pokémon is healed above 0 HP), and a fainted Pokémon can't eat what it holds. Pluck and Bug Bite eat the target's berry as they hit (the attacker gets its effect) and Incinerate burns it; Sticky Hold keeps an item from being stolen, swapped, eaten by the attacker or knocked away. An item stolen, swapped or given (Thief, Covet, Trick, Switcheroo, Bestow, Magician) stays with its new holder after the battle, and a flung one is gone; if one of the DM's creatures took a player's item, the player doesn't have it any more unless the DM gives it back. Knock Off only lasts the battle. Recycle works 1 to 5 rounds after the Pokémon used up an item; Golden Touch turns its item into "Golden ..." (no use in battle, the DM sets the price); Natural Gift takes its held berry's type and doesn't use the berry up; Belch needs a berry eaten in this battle. A fainted Pokémon takes no burn or poison damage.
- Move effects the battle can judge are applied by themselves (only Artifact Light and White Bloom wait for a tick):
  restrained / frozen when String Shot, Electroweb, Toxic Thread, Cotton Spore or Glaciate bring speed to 0; Beat Up's
  disadvantage when the target is completely surrounded; natural-1 saves (Noodly Appendage, Whispering Winds, which also
  gives -5 to hit); Chronoflame's d4 (the target's owner rolls it); Hover only vs Ground moves, Crafty Shield only vs
  moves that give a status condition; Parry's contested STR/DEX roll (both sides roll, a natural 19+ wins); the saves of
  Spite, Grudge, Electrify, Etheric Discharge and Snatch; Spectral Surge on a hit; Petal Dance used again the next turn
  auto-hits and confuses its user; Yawn (drowsy, asleep at the end of its next turn), Light Spike (unconscious when the
  drowsiness ends), Flavor Savor (smaller targets only, swallowed on the user's next turn if it kept concentrating);
  Skyward Soar lifts its user 60ft if the attack misses. From the second use in a battle Skyward Soar needs a 15+ and
  Wide Guard a 16+ on a d20; Grudge's healing needs a 15+. Strength Sap and Spectral Surge are only offered against a
  move that raises stats, Heal Block only against one that heals HP (Snatch against any positive move). Spite, Grudge and Torment are only offered to the creature
  that was hit or attacked (not its allies), with the attacker within the move's range; Grudge only once the hit has
  left it at 0 HP, and it drains once. A VP drain takes at most what the attacker has left -- never below 0.
- **Double Team:** when an enemy's move aimed at that one creature would land, the target's owner is asked for the d4
  first. On 3+ the image takes it and disappears (the concentration ends). That goes for attacks, no-damage moves like
  Will-O-Wisp, single-target save moves like Thunder Wave (after the save, if something would still land) and one-hit
  knockouts, and for moves on a set number of targets ("up to two creatures": Fire Blast, Wide Slash, Fossilize), each
  target on its own. **Area moves bypass it** -- no d4; if one does damage, the target makes the usual Constitution save to keep
  its concentration, and so the image. Not asked against an attacker whose species has Truesight either. Nothing else of the hit reaches the target either: no poison or other effects, no follow-up
  save, no contact abilities. The attacker's own effects (Close Combat's AC drop...) still happen, but no drain or recoil.
- Fur Coat, Void Shift and other once-per-rest abilities that soften a hit aren't offered once used this battle.
- When two of the DM's creatures may react to the same attack, reacting with one brings the other's offer back right
  after its reaction (its 10 seconds start again then). Guts ignores the poisoned / burned disadvantage; Dark Native
  doubles a Dark-type's proficiency (attack rolls of its own types' moves, and its DCs).
- A move for one creature with no area (Heal Pulse, Soft-Boiled, Maintenance, Yawn, Helping Hand...) gets a one-pick
  target picker ("Choose a Target"); "all allies in range" moves (Safeguard, Wing Command) still tick several. Wide Guard
  is only offered when an area move catches at least two creatures on the reactor's side within its 50ft; Quick Guard
  only on the very first turn of round 1.
- Area moves for only some creatures tick only those (`areaFilter`): Magnetic Pulse Steel types (tick a trainer in
  metal armor by hand), Spore Cloud everyone but Grass types, Flower Shield Grass types, Gear Up and Magnetic Flux the
  Plus / Minus holders in range.
- A player's phone switches to their own creature's card when its turn starts (after a reaction it used to stay on the
  Pokémon that reacted). The DM console keeps its own focus.
- DM override on the battle Map tab: the DM can move or turn any token, any time. Out of its turn, or a player's
  token, a popup asks first (Cancel keeps the move staged). Turning asks once per picked token. The DM's own creatures'
  actions out of turn ask "It's not X's turn. Are you sure?" the same way. Death saves are done at the table.
- A species with no stats or dice in Admin › Pokédex entries (Wrathini, Ragonair, Furionite right now) gets at least
  1 max HP when it's built, instead of a negative number. Fill their numbers in before using them.
- **Dash** (💨, beside Disengage on every card): spends the action, double movement for the rest of the turn.
- Movement refills the moment a creature's turn ends, so a reaction or a second wind before its next turn has all of it.
- Trainer cards show their Size and Movement too.
- The other way round has one limit: a move that blocks or halves an attack (Protect, Detect, Reflect, Light Screen,
  Wide Guard...) can only be used as a reaction -- Use Move says so on the creature's own turn. Other reaction moves
  (Withdraw...) work any time.
- A confused, asleep or otherwise incapacitated creature isn't offered reactions.
- A no-damage move whose text says to make an attack roll (Will-O-Wisp, Trick, String Shot, Spider Web, Gastro Acid,
  Flavor Savor...) asks for the attack roll first; its effects only come on a hit (if the target's AC isn't shown on
  that screen, the roller is asked Hit or Miss).
- The panel on the right: the table screens, the encounter in play (its events and notes), the DM's creatures (with
  the capture helper), and **Reinforcements**.
- The DM can **give any creature a turn** out of order.
- Players see nothing of a DM creature but its picture until the DM ticks what to show (the HP / VP bars and their
  numbers are separate boxes); 📖 shows them what their Pokédex already knows.
- **Allies:** "🤝 Fights with the players" (top of the Players see column, or 🤝 Ally in Map setup's participant list,
  where a trainer's tick takes their Pokémon along) puts a DM creature on the players' side: reactions, ally moves and
  target pickers treat it as a friend, and the players see all of its card. In a running battle each creature has its
  own tick.
- **Rename on the card:** clicking the name of one of the DM's own creatures on its card turns it into a text box;
  Enter or clicking away saves, Esc cancels. (A player's creatures keep their own names.)
- A **hidden creature (🙈)** is on no screen but the DM's — i.e. a Pokémon can be made invisible to the players, and
  unhidden later.
- **✏️ Edit** changes anything about a creature mid-battle; DM creatures can be taught moves.
- **Attack rolls** are in the battle log (🎲, for players too): the roll, the bonus and the total, above the hit or miss.
- **🙈 Hide from the battle log** keeps what the DM does now out of the players' log (it stays in the DM's).
- The **🗺️ Map** tab: the battle map (moves, cones, lines) or the live map editor — objects, hidden objects, traps,
  the background, and the **Creatures** tool moves, turns, lifts or resizes any creature without using its movement.
- **Battle map + card side by side:** on the Map tab's ▶ Battle map, the right-hand column is the Battle tab's battle
  view (turn order and card). Clicking a token picks it to move AND shows its card there, so the DM can move a creature
  and use its moves without switching tabs. The "Players see" checkboxes stay on the Battle tab. ✏️ Edit map has the
  editor only.
- **◎ Range** (the toolbar of a picked token, beside Cone / Line, players' phones too): tints every square within a
  distance of the token -- from the square picked to move to, once one is picked. The list beside it has the token's
  own moves ("Smog · 30ft") and plain distances. Moving still works while it's on.
- **◔ Cone / ━ Line** on the same toolbar: drag on the map to aim. The list beside them sets the length -- the token's
  own cone / line moves ("Hyper Beam · 80ft") or any distance from 5ft to 120ft -- and whoever it would catch is ringed.
- Moves dropped "at a point within range" (Smog, Poison Gas, Spikes, Fortune Ring, Magma Storm, Hail, Sandstorm...):
  the area picker lights the squares the centre may go on and refuses the rest; tiles painted by hand reach range +
  radius at most, and there's no "All map" for them.
- Area moves whose range is just a size ("20ft. radius" -- Bug Buzz, Earthquake, Boomburst, Bulldoze, Diamond Storm...)
  are around the user, pre-filled on its square; only a range with a distance first ("50ft., 10ft. radius") is dropped
  at a point. Purgatory takes its full VP even on a passed save; Spike Protein asks a DEX save for the damage, then a
  CON save for the infection; Release Spores' save is DC 10; Sonic Boom is a flat 20 with nothing added. Magnitude
  (d100) and Cyclone Charge (d6) ask for the table's die first; the row it lands on, times the user's level multiplier,
  is the damage rolled for everyone (Magnitude 70 at level 18: 2d6 x4 = 8d6).
- Chill, Superheat and Stormwind make the whole map cold, hot or windy for 5 rounds (Thermal Shock reads it).
- An area around the user can't be moved: no Stamp or All map in its picker, only its own squares can be taken out (or
  put back) by hand -- the rest is greyed. Terrain and weather moves keep both.
- **Smokescreen** is a line move: a 60ft line aimed from the user like any other line (range "Self (60ft. line)"), and
  the squares it covers stay on the map as smoke while the user concentrates.
- How a circle is measured: every square within the radius counts, diagonals as 5ft, so it's a square on the grid --
  10ft is 5x5 squares, 20ft 9x9. Around the user it's counted from the edge of its footprint (a Large creature's 20ft
  is 10x10); dropped at a point, from the square tapped, which has to be within range (the lit squares).
- **Draco Meteor:** three impacts, placed one after another (the earlier ones outlined, never on the same square), each
  with its own saves and damage roll -- a creature in two zones saves twice. The disadvantage on the next attack comes
  once, at the end. An impact that catches nobody: Next impact, or Stop.
- **Supernova:** first use asks Release now (30ft) or Keep charging (paid then). On the next turn using it again (no VP)
  releases it at 60ft or keeps charging; on the third turn the card says Fully charged and it goes off at 100ft. If it
  isn't used then, the charge runs out at the end of that turn -- use it then. The double movement to move away while
  it charges, and the blast going off when the user drops to 0 HP, are by hand.
- **The board screen zooms with the DM:** zooming in (−/+, Ctrl + wheel or a pinch) on the Map tab or Edit map makes the
  board screen zoom in just as far, around the middle of what the DM is looking at, and scrolling moves it along. **Fit**
  shows the whole map there again. Handy on a big grid, where the squares get small. The players' phones keep their own zoom.
  **🔗 Table zoom** (beside the zoom buttons on the Map tab, Edit map and the running adventure's map) turns this off and
  on: off, the DM zooms on their own screen only and the board screen shows the whole map; on again, it jumps to what
  the DM sees. Remembered on the DM's device.
- **Resizing a running map:** Edit map (and the running adventure's map) has the same **Size** card as Map setup:
  squares across / down, Apply size. Squares come and go at the right and bottom; objects, marked squares, traps,
  terrain zones and creatures move along. It asks before dropping objects or squares that end up off the map, and it
  won't drop a creature: it names who to move first.
- **Moving a zoomed-in map:** drag it with the right mouse button, or hold Space and drag, on the Map tab and in every
  map editor (Map setup, Edit map, the adventure). In the map editors the **✋** button next to the zoom makes any drag
  (one finger on a tablet) move the map; the tools wait until it's turned off. The wheel, the middle button and two
  fingers still work too.
- Weather and the enemies are the DM's: the DM console owns them, not the players.

### Post battle
After a PvE battle ends: who was defeated, caught or got away, and what to hand out. Caught Pokémon go into the
trainers' teams, loot and money into their inventories, straight away (pushed live to their phones). **XP** is
DM-only and given here or in the Party module. A dot on the tab means the last battle's post battle isn't done yet.
The Experience section lists each player trainer in the battle and only their Pokémon that fought (with pictures);
each row shows the XP before the battle, the box to give XP, the XP after it with what was given in brackets, e.g.
6,550 XP (+50), and a bar of the XP they have now with how far they are to the next level, e.g. "30% to level 7 · 6,300 left"
(the XP still missing), or that they're ready to level up. A player who left the battle and joined it again counts as
one: one row, and the impact of both times together. **Save
XP** gives it and notes it on the battle, so what was given can be checked later, also under Previous battles (battles
from before 2026-12-29 have nothing noted). Saved too much? Type a minus number and save again.
**💥 Show impact** on any of them (or on a name in the Defeated / Caught / Fainted tags at the top) opens what that
creature did in the battle: moves used (hits, misses, damage), damage dealt per target (with KOs), damage taken per
attacker (plus burns, weather...), healing, and its log lines round by round -- read from the battle's whole log file.
**✓ Finish battle** marks it finished (the button then says **Done ✓**; clicking that opens it again): the battle's
encounter is no longer in play (its "● in play" mark goes), its Pokémon and NPC trainers leave the next battle (the map
stays), and the battle is kept under **📚 Previous battles** (the switch at the top: Last battle / Previous battles) --
every finished battle, newest first, to open and look back at later (same view, without the world clock; Remove takes
one out). Put an encounter in play again to fight it again.

---

## Party module
Every player trainer with their current party at a glance; click a trainer for their full page — stats, all their
Pokémon (click one for its full stat block), money and inventory.
- **Give items / money** from a trainer's page (added to what they have).
- **＋ Give Pokémon**: fill in species, name, level, nature, abilities, held item, shiny, extra skills, extra moves
  ("Teach a move" — even moves it can't normally learn) and any numbers; a live preview shows it before it goes into
  the trainer's team. A shiny without a shiny picture can get one uploaded here.
- **XP** (only the DM sees it), with how far it is to the next level ("30% to level 7 · 6,300 XP left") under every Pokémon's XP button, in the
  XP panel and in the Give XP popup. XP never changes a level by itself — levelling up has choices the player makes in
  their app; the console shows who is ready.
- What a level gives is worked out by the app: when a player levels up in Edit Trainer, their proficiency, party slots,
  max HP / VP (current HP / VP go up by the same) and initiative follow, and a buff the new level unlocks (Second
  Wind, Rapid Orders, battle dice, Surge Command, Rally Cry...) is full at once. The server also sets proficiency and
  party slots from the level on every save.
- A specialization's bonus is added when the player picks it: +1 to an ability score or a skill proficiency (Dragon
  Tamer +1 WIS, Bird Keeper Perception...); with a choice (Alchemist, Shadow, Team Player, Martial Artist...) the app
  asks. The second specialization (level 10) comes next to the first. The other half of each (+1 to skill checks for
  Pokémon of that type) is already counted on the Pokémon's card.
- A new trainer starts with d8 hit and vitality dice; their AC is 10 + DEX unless the player types another.
- A Pokémon's level-up or evolution adds the max HP it gains to its current HP (a full one stays full).
- Long rest with no Pokémon in the party: the trainer rests alone.

## Pokédex module
Every species with everything the encyclopedia knows, and next to each piece a checkbox for whether the **players**
see it in their Pokédex: which species are registered at all, per-species switches, and defaults for species
without their own. Saved a moment after each change and pushed to every phone. Also the list of moves the players
can look up on their own.

## NPCs module
The DM's library of NPCs, one sheet each: picture, role, faction, where they're found, attitude to the party,
birthday (shown in Date & Time's calendar), story and personality, battle numbers, their Pokémon team, features and
inventory. Saves on its own. **Add to battle setup** puts the NPC and their team into the next battle.

## Date & Time module
(called Clock before.) The Shima date and time (move it on in steps, skip to a time of day, or set it), the weather, the calendar (12 months
of 28 days, years counted AFR) with festivals, the DM's calendar events and the NPCs' birthdays, and **timers**
(countdown or stopwatch; real time, world-clock time, or battle turns). Pinned or finished timers show in the top bar.
Kept on the Pi, so a reload or a second laptop shows the same time.
**Planned weather**: **📅 Plan weather** on the left (or a day in the calendar → **+ Plan weather**), then any day and time,
and a weather (🎲 picks one that fits the season). When the clock is moved past that time the world's weather becomes it, and
it stays until the next planned one or until it's changed by hand; moving the clock back past it brings the old weather back.
Skipping over several: the last one counts. Planned weather shows on the calendar days, under Coming up, and as "Next" when
pointing at the weather in the top bar.

## The room's lights (💡 in the top bar)
**💡 Lights** in the top bar (only there when the Pi has the lights set up) opens the light scenes for the Hue lights over
the table: Normal, Battle, Cave, Magic, Forest, Tavern, and Lightning. Lightning has its own colour, and one light at a time
flashes pale yellow over it: a couple of seconds after it's set, then every 20 seconds for 2 minutes, every 40 for the next
5, then after 1 minute, 2, 3 and so on, until another scene is set (Lightning clicked again starts over from the first flash). A click changes the lights at once; the scene set last is marked. If Homey (the smart-home box they go through) can't be
reached, the panel says so and nothing else is affected. Scenes are only set by hand. The
**On / Off switch** at the top of the panel: off, the app sends the lights nothing (they stay as they are, also after a
restart) and the scene buttons are greyed out. **✎ Edit scenes** in the panel (there
while the colours are being tried out) changes them: pick a scene, then its name, Colour or White (a switch: each keeps its own settings), and the sliders -- the
lights follow along and it saves by itself; **＋ New scene**, **Delete scene**, and **Back to the start scenes** (undoes every
change). Until something is changed there, the scenes are the table in pi-server/app/lights.py; the setup is in
pi-server/README.md.

## Weather on the map (the switch in the top bar)
Rain and lightning on the players' adventure and battle maps and on the board screen, only while a map is up: rings on the
ground where the rain lands (more of them in a thunderstorm), and a short pale yellow glimpse for lightning. The DM console's
own maps don't show it. **Weather on the map** in the top bar turns it off, e.g. in a cave or indoors; it stays as it was left.
- The weather is the world clock's (Date & Time): Heavy rain and Thunderstorm show, the others don't yet. In a battle the
  weather picked in Map setup goes before it, and weather from moves or abilities before both: Rain Dance brings rain, Sunny
  Day stops it. Over a part of the map, only that part.
- Lightning: with the Lightning scene on, the map flashes together with the lights, whatever the weather. Without it, a
  thunderstorm flashes on the map by itself at the same pace (every 20 seconds at first, then less and less often).

---

## PokéNav module
What the board screen shows outside a battle. Two tabs, and **Showing on screen** (at the tabs' right: two buttons,
Region map | Adventure map, the one on the board lit) picks which one the board shows. Picking Adventure map starts the
adventure if it isn't running. During a battle both buttons are greyed out (the battle is on the board):
- **Region Map**: the 3D map of Shima. Turning, zooming, moving it or flying to a town here moves it on the board.
- **Adventure Mode**: a map the players walk around on without a battle (no turns, no initiative, no movement limit).
  The DM builds the map (same editor as Map setup) with Pokémon and NPCs, hidden or not. **Allow player placement**
  opens it to the players (they join from the map button on their trainer card). Switches on the running adventure's
  bar decide when they may place themselves and move. **⚔️ Start encounter** turns the map as it stands into a new
  encounter put in play at once. The players' trainers and Pokémon standing on the adventure map are in the battle
  straight away, on the same squares (HP and statuses kept): the players only roll initiative on their phones, and
  until they do they sit at the end of the turn order. Anyone not on the map joins the usual way. After that battle
  the adventure carries on from how the battle ended -- everyone where they stood. A player pressing End Battle after
  the DM already ended it no longer takes them off the adventure map. The capture
  guide shows how hard each Pokémon is to catch.
  **More of the same Pokémon:** Creatures tool → click a wild Pokémon on the map → **⧉ Duplicate**; every square
  clicked after that gets another of that species at the same level (hidden if it is, named "B", "C"...), until
  ✓ Done or Esc. Works on the map being prepared and on the running one.
  **Players switching Pokémon on the adventure:** a player taps their own trainer → **⇄ Switch Pokémon** → (which one
  comes back, if more than one is out) → which party Pokémon goes out. It appears on a free square next to the one
  called back (or next to the trainer when none was out). No turns or reactions; only "moving paused" stops it.

## Display module
What the display shows. Left: a live preview with what's on it; right: every Pokémon, NPC and trainer to put on
the screen with a click, and background pictures uploaded from the DM's computer (kept on the Pi). Click the preview
for the big editor: drag pictures, resize from a corner. **🧩 Overlays** tab: ⬆ Upload pictures to lay over the background
(roadworks on a road, so no new background is needed; see-through PNGs work best), then click one to put it on. Overlays
sit behind the Pokémon, NPCs and trainers, and stay on during a battle like the background does. A picture can be put on hidden first and shown with one click.
A red **● LIVE** badge on the preview means clicks change the display at once; in the planner the preview has a blue frame
and says which planned scene clicks go into ("Adding to: …" above the tabs on the right says the same).
**⚔️ During a battle** row: **Turn order on top** (the battle's turn order over the background; pictures put away or
kept on) or **Scene stays on top** (the scene stays as it is, no turn order) -- for the display, or in the planner for
the planned scene open. (It used to be called "Override battle screen".)
**📅 Planner**: build planned scenes (in folders) while the display carries on; they wait in the queue under "On the
screen" and **Show** puts one on. The one on the display is marked **● On the display**; **▶ Next: <name>** shows the
next scene in the folder open (in the order they were made). Changing the display's background by hand drops the mark.
**Evolutions on the display:** when a player evolves a Pokémon and there's an evolution video for that pair, the
display fades into the same video as their phone, over whatever it shows (scene, battle, anything), muted (the music
comes from the player's phone). The finish sound starts 2 seconds before the video ends; both screens hold the video's
last frame until it's over, then fade back to what was there. If the player cancels or the evolution fails, the
display drops it.
**Watching an evolution in the console:** when a player opens the evolution form, a notice appears under the top bar in
any module ("<trainer>'s <Pokémon> is evolving"). **Watch the evolution** opens it over the console: it
waits for the player to confirm, plays along with their phone and the display (muted), then goes back to where the DM
was. Clicking late joins where it is by then. **✕** on the notice skips it; **✕** or Esc closes it while watching
(before it has started, the notice comes back). The players and the display aren't affected. Code: js/dm/evolution-watch.js.
With no video for the pair, both screens show the default evolution instead (pictures only, no words): the Pokémon as
it is, a white-blue glow fading in and out with the evolved Pokémon under it, then back. The phone plays the evolution
music throughout (from when the stat form opens, video or not) and the finish sound at the end.

## Admin module
The game's data the DM adds to or changes, with their pictures. Tabs:
- **📅 Events** — what the DM plans to happen: title, description, picture, **trigger** and **timeframe** in the DM's
  own words, and where (a location). **＋ New event** makes one; a location's page also has **＋ New event here**.
- **📍 Locations** — the region's places (Region, City, Route, Cave, Forest, Landmark, Building…) with description,
  points of interest, a main picture and their events. Each can be marked on the region map (a spot, a line along the
  roads, or an area) and given a little 3D icon. **🗺 The region map** uploads a new painting of the map (line it up,
  check it, build it; older maps can be put back), or adds a region at a time. **🌲 Tree areas** picks which tree
  models grow where.
- **🏰 Dungeons** — the DM's dungeon maps. **＋ New dungeon**, then in **✏️ Build**: **⬜ Room** drags out a room on the
  grid (rooms are only drawn, never made by a click), and the tool goes back to **👆 Select** afterwards. Paths: drag a
  selected room's **🔗 dot** onto another room — or let go anywhere and the path ends there in a small round **path
  end** (a corridor going on). A path end can be dragged (onto a room to join the path there), carried on with its own
  🔗 dot, or taken up or down a floor with its 🪜 (**🪜 Up or down a floor…**). In Play the ways list follows paths
  through their ends to the room beyond (or says "Dead end"). The room's name sits above it. Click a room for its name,
  kind (Room, Entrance, Boss), **colour** (swatches or 🎨 any colour), shape (square, round, triangle — **↻ Turn**
  points a triangle another way), **picture** (⬆ Upload, or 🖼️ Select image from the Display module's backgrounds; it
  fills the room on the map and in 3D, and shows on the Play panel), what they see, DM notes, and its
  **⚡ Triggers** (the first time they come in / every time / when they search / when the DM decides — each can wait on
  a switch or a condition in the DM's words, and flip a switch). Click a path for its kind: open, door, locked, secret,
  one-way (⇄ turns it), blocked, stairs; paths are drawn as tubes. Locked and blocked ones can open with a **🎚️ Switch**
  (made on the dungeon's panel: click the empty grid). Floors are tabs above the map, the top floor first; **＋ Floor**
  shows the stack of floors and the new one goes where the DM clicks (on top, at the bottom, or between two — stairs
  already between those stay joined; stairs join rooms, so they can skip floors). Stairs: a selected room's **🪜 dot**
  or **🪜 Add stairs…** opens the other floors drawn whole, with the room's own spot dashed on them — click the room
  the stairs come out in, or an empty spot for a path end there. **🧊 3D layers** (or L) shows every floor stacked: drag
  to move it, right-click and hold (or Shift-drag) to turn it, scroll to zoom, double-click a room to open its floor (in Play: to move
  the party there). Undo with ↶ / Ctrl+Z; Delete removes what's selected. **🎲 Play** runs it: double-click a room
  (or **🚶 Move the party here**) to move the party; rooms not explored yet are hatched, the ways on from the party's room
  are listed (and lit green on the map, shut ones red), triggers pop up as they come in, switches flip with a toggle,
  **↺ Reset** starts it over. DM-only — no player screen shows it.
- **📕 Pokédex entries** — add or edit species and the abilities they name; each species' four pictures (still,
  still shiny, animated, animated shiny), its ⚔️ battle animation (MP4, played when it uses a move) and a 🧬 evolution
  video (MP4) for each Pokémon it evolves into -- a newly added evolution gets its upload slot once the entry is saved.
  They're saved on the Pi under the right names on their own. Export / Import a whole file of entries at once (it shows
  what would change before saving). **Damage tier (1–5)** on the Characteristics card: which of a move's damage tiers
  the Pokémon does (DM-only, players never see it; `damageTier` in the export, null = not set). Not used in battle yet.
- **📜 Battle logs** — every battle (PvE, PvP, adventures), newest first, round by round; the DM can name each one.
  Lines hidden from the players are marked 🙈.
- **🌲 Map pictures** — upload battle-map **objects** (PNG with a see-through background) and **backgrounds** (JPG,
  PNG or WebP, portrait like the board — a landscape one is turned for you); delete them; give a name or the file's is
  used.
- **💥 Moves** — edit or add moves: dice at each level, VP cost, description, action, range… A move whose rules text
  changed is marked **🔍 Needs a look** until checked (its automation may no longer match). Export / Import too.
  **Damage by tier**: a grid of dice for tiers 1–5 at each of the move's levels (1, 5, 10, 17 for most); an empty box
  shows (greyed) the move's own dice, which stand in until it's filled. Changing them doesn't mark 🔍. In the export
  it's `tierDice`: {tier: {level: "3d8"}}, every box there as "" to fill in, then import the file back. Battles don't
  use the tiers yet (coming next).
- **🎒 Items** — add or edit items and their pictures.
- **✨ Abilities** — every ability: its description, the Pokémon that have it (with slot; set on their Pokédex entry),
  what it does in battle (read only — the code's automation, one line per effect), and any open question for the DM.
  Edit a description or **＋ New ability** (an ability keeps its name). A new ability, or a changed description, is
  marked **🔍 Needs a look** until **✓ Checked** (its automation may no longer match). Filters: needs a look,
  waiting on a question, automated / not automated, no Pokémon has it. Export / Import a whole file too. The new
  text shows in the Pokédex and on Pokémon pages at once; an open battle page quotes it after a reload.
- **🌀 Status conditions** — the rulebook's, and the DM's own (a name, a description, a battle trigger, and an
  optional automatic effect).
- **🖼️ Splash screens** — the loading-screen pictures the app picks from at random. **＋ Add splash screens…** uploads
  one or several (PNG, JPG or WebP); each has **Replace…** and **Delete**. A **session splash**, while there, is shown
  instead of the random ones.

---

## Common questions

**A player's device opens the wrong trainer:** a device remembers the trainer it last logged in as with the PIN, and
Continue Journey goes straight in. Settings on the players' start screen → **Forget trainer** brings the list back.

**Upload a new splash screen:** Admin (🛠️ on the rail) → **🖼️ Splash screens** → **＋ Add splash screens…** → pick
the picture(s). They're used at once.

**Create an event:** Admin → **📅 Events** → **＋ New event** → fill in the title, description, trigger, timeframe,
where, and a picture if wanted. Or from a location in **📍 Locations** → **＋ New event here**.

**Map a dungeon:** Admin → **🏰 Dungeons** → **＋ New dungeon** → draw rooms with **⬜ Room**, join them by dragging a
room's **🔗 dot** (to another room, or anywhere for a corridor that ends there), add floors with **＋ Floor**, click a room to add triggers. At the table, switch to **🎲 Play** and
double-click the room the party walks into.

**ShimAI (this chat)** can draft an encounter and, when asked, save it into the encounter library; it then
appears in Battle → Encounter setup like any other.

**Run a battle from scratch:** Battle → **Encounter setup**: build or open an encounter → **▶ Use for the next battle**
→ **🌿 Map setup**: build or load the map, place everyone → **▶ Start battle** → players join from their app → when it
ends, **🏁 Post battle** to hand out what was won.

**Battle on the adventure map:** PokéNav → Adventure Mode → **⚔️ Start encounter**.

**Give a player a Pokémon / item / money:** Party → click the trainer → **＋ Give Pokémon**, or the item / money boxes.

**Hide something from the players:** a DM creature can be hidden (🙈) — on no screen but the DM's; map objects and
traps can be hidden until revealed; the DM's own battle actions can be kept out of the players' log.

**Add a new battle-map object or background:** Admin → **🌲 Map pictures** → **⬆ Upload an object** / **⬆ Upload a
background**.
