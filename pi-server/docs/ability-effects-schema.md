# Ability `effects` schema (v1, draft)

Status 2026-10-09: all 348 abilities done -- 305 with effects, 43 `unknown`, 18 with a Benjakronk
`review` question (`abilities_to_check.md`).

**Engine status** -- what the shared battle actually applies (the rest is data only so far):
- Slice 1, server (`app/abilities.py`, called from routes_combat.py): `passive` effects with `target` self, gates
  `self_hp_*`, `self_status`, `self_negative_status`, `self_weather_contains`, `self_terrain_contains`, `any_of`, `not`
  (any other gate counts as not met). Kinds: `immunity` (damageTypes / moves / nameMatch / soundBased / allyAttacks /
  nonVulnerableDamage / vulnerabilityExtra on damage; conditions / negativeConditions on statuses, including an ally's
  `allies` aura within `radiusFt`; weatherDamage on hail/sandstorm ticks), `resistance` / `vulnerability` (one step on
  the 2 / 1 / 0.5 / 0 ladder), `absorb`, `damage_taken_mod` (damageTypes / notTypes / melee / superEffective /
  vulnerable filters), `stat_lock`. Gravity switches Levitate off.
- Slice 2, client (`js/utils/ability-mods.js`, ability data from list-move-categories' `abilities`) + server:
  - virtual statuses (move-independent, `filter`-less): `stat` (ac/crit/scores/attack_rolls), `crit_range`,
    `attack_bonus`, `roll` on attack_rolls / attacks_against / saving_throws / saves_against_its_moves -- counted by
    move-effects.js's statDeltas, attackRollContext (with the target: Pack Tactics, Prey Stalker) and saveRollContext.
  - move popup (combat.js, shared battle only): `move_type_override`, `type_proficiency`, `attack_bonus` (filtered),
    `damage_mod` (flatBonus / diceMultiplier rounded up / extraDice with scaling / totalMultiplier + rerollKeep as
    notes), `stab_mod` (not `grant` -- Tough Claws stays computeMoveData's), `vp_cost_mod`, `save_dc_bonus`,
    `crit_dice_multiplier` (note). Extra gates: self_no_held_item, self_level_at_least, combat_round_at_most,
    ally_has_ability.
  - damage step (target-picker.js): target-gated `damage_mod` (flat added, the rest as notes); the defender's
    critDamage / crit maxDamage / rerollKeep lower as notes. Magic Guard skips the damage step on a passed save.
  - server: the attacker's `ignore_target_abilities`, `ignore_immunity` (moveTypes vs vsTypes), `ignore_resistance`
    (target_* gates judged); damage auras `damage_mod` with `totalMultiplier` and target all/others within
    `radiusFt` of the attacker, Aura Break reversing Dark/Fairy Aura.
  - superEffective / vulnerable filters on the client: the damage step asks the server for the hit's multiplier
    (`type-preview` -- the chart plus live type changes and abilities, read-only) and shows it ("Super effective (×2)").
- Slice 3a, triggers (routes_combat.py's "Ability triggers" section):
  - server, automatic (no roll, no choice): `enter_battle` (set_weather -- an `outside` environment gate counts as
    met, the log says to clear it indoors; reveal as a log line; temp_hp), `start_of_turn` / `end_of_turn` (heal,
    lose_hp, temp_hp with `capLevelMultiple`), `switched_out` (Natural Cure, Regenerator), `ko_dealt` /
    `ally_fainted` (stat incl. `saving_throw_abilities`, Moxie's extra_action). Amounts the server can work out
    (proficiency, level, fraction of max HP, flat + proficiency, ability modifier) -- dice are left to the table.
    `limit` counts per battle.
  - client-detected (`_abilityHitTriggers` in combat-wip.js, after a hit lands): the target's `hit_by` / `damaged`
    and the attacker's `hits` (filters melee / moveTypes / damaging / vulnerable / naturalRollMin); a `chance` die
    or a `save` is asked once per ability; the server's `ability-trigger` action (holder, ability, effect index,
    affected creature, rolled amount) checks the ability and applies retaliate / condition / stat / roll / heal.
- Slice 3b:
  - server: `would_faint` (Phantom Body: prevent_faint + heal + condition, per its limit), `condition_gained`
    (Synchronize's valueFrom gained_condition back at the source, Defiant's roll; Shield Dust / Magic Bounce as a log
    reminder); `ability-trigger` also takes damage_taken_mod (the softened share back as HP), vp_cost_mod, extra_action,
    cure_condition, attack_bonus, and `activated` effects (`spend=1`: own turn only, spends `when.action`'s action /
    bonus action once; anything it can't apply is logged). `reaction: true` spends the holder's reaction; `limit.per`
    round/turn resets each round.
  - client: damage reactions after a hit (`damaged` / `hit_by` / an ally's `ally_hit` within `radiusFt`, kind
    damage_taken_mod with instant ends) -- the `chance` die, or "use it?" for optional / limited / reaction ones; one
    per hit, and a refund that keeps the target up cancels its knocked_out triggers. `knocked_out` (Aftermath,
    Innards Out), `targeted` with `drain` (Liquid Ooze) or direct (Pressure, on a single-target move's first hit),
    `crit_dealt` (Hustle), `attack_missed` (Analytic), valueFrom hit_move_type (Color Change). Turn prompts: a
    `chance` cure (Shed Skin, end of turn) and a dice heal (start of turn). The card's Actions row gets an ability
    button for `activated` effects -- a `choice.option` picker (Transformer) and a dice heal roll (scaling by level).
- Slice 4, reminders: whatever triggers but can't be played out becomes an `ability-reminder` log entry (💡) with
  `notify` = the trainers of the holder, the creature it's about and the active one -- those devices pop it up as a
  toast (combat-wip.js `_showNewAbilityReminders`). Text: the effect's `note`, else the ability description.
  - server (`_ability_reminder`): `_ability_auto` reminds for any effect it skips (dice, optional, chance, save, a
    kind it doesn't apply) except the turn rolls the app asks itself (`_client_prompted`); `start_of_round`;
    `creature_start/end_of_turn_within` auras (`_ability_turn_auras`: radius, enemies, targetFilter conditions --
    fixed damage like Bad Dreams and a plain stat like Frigid Aura's speed are applied, saves are reminders);
    `enemy_switched_in` (Stakeout).
  - client: after a hit, every fired effect it doesn't apply (plus `crit_taken`, `contact` on melee,
    `crossesBelowFraction` from the HP before/after) goes to the `ability-reminder` action; `move_used` (Protean's
    valueFrom used_move_type and fixed heals applied, the rest reminded) and others' `creature_used_move`
    (nameMatch -- Dancer). The attack step lists `attack_roll_against`, an ally side's `enemy_attack_roll` and
    `ally_targeted` redirects in range, and the attacker's `before_attack_roll` (`attackRollReminders`).
- Audit fixes (2026-12-15, a per-ability check against the texts):
  - **Costs rule (the user's):** an ability costs an action / bonus action / reaction only when its text says so --
    everything else fires on its trigger for free. `when.action` and `reaction: true` only on abilities whose text
    names them (Proper Form lost its reaction, Royal Decree's action is `free`).
  - Activated (combat-wip.js `_useActivatedAbility`): picks the use when effects have different `when.action`
    (Imperial Authority) or a `choice.option`; resolves `target` -- one creature picked (chosen / touched (5ft) /
    self_or_touched / ally / target, `targetFilter.types`) or everyone covered (enemies / all / allies within
    `radiusFt`; `formation` = a chain of allies each within 5ft, Large or smaller, 5 + half its level, at least 5);
    `pickOne` cures ask which condition (sent as `value`); `check` asks if the skill check succeeded; a save with
    `dc: null` becomes a reminder. Everything is asked before anything is sent; the first call has `spend=1`, and
    only that call counts the `limit` use. A new `choice` form removes the old form's statuses. Server applies
    `resistance` (Between Worlds -> `resistance_upgrade` with `exceptTypes`), `suppress_ability`
    (`abilities_suppressed`), heals on touched / chosen targets, and a roll's `ability` (Formation Leader: STR saves).
  - Speed: passive `stat` speed / swim_speed / flying_speed effects count in both movement budgets
    (abilities.py `speed_statuses`, ability-mods.js `abilitySpeedStatuses`); `combat_round_at_most` is judged on the
    server too (Slow Start). `stat: reach` adds to melee reach (move-range.js `moveReachFt`'s `extraMeleeFt`).
  - Ally auras (`target: allies`, passive, within `radiusFt`, `targetFilter.types`): attack_bonus / roll as virtual
    statuses (Victory Star, Flower Veil), damage_mod in moveAbilityMods (Battery, Flower Gift). `vsConditions` saves
    (Early Bird, Wonder Skin, Comforting Presence) are 💡 hints in the save popup (`saveConditionHints`) -- it doesn't
    know what a save is against. `firstUseInEncounter` reads the battle log's move-used lines (Curiosity).
  - `condition_gained` honours `fromMove` (the condition's moveName is a move, not an ability) and `byEnemy`;
    Synchronize's `ignoreImmunity` skips ability immunities. Allies vs enemies everywhere use routes_combat's
    `_hostile` (same side, and the same trainer in PvP) -- `ally_has_ability` (Plus / Minus) also needs the ally in
    the battle.
- Always-on abilities (2026-12-22, three batches):
  - Initiative: `initiative_position` last (Stall -- routes_combat `_stall_to_back`, Trick Room too); `any`
    (Mischief Maker -- 🎭 card buttons, action `mischief-move`: Go next / Go last before its turn, First next round
    after it; the order comes back next round like Quash's, `quashRestoreOrder`).
  - Costs: `action_cost_override` / Dazzling-style "bonus actions cost an action" (ability-mods `abilityActionCost`,
    combat.js `_isBonusActionMove` + the popup's action text).
  - Server: `suppress_weather_abilities` (Air Lock / Cloud Nine switch `self_weather_contains` off, both sides),
    `ignore_protections` (Infiltrator: those reactions aren't offered against it), `heal_from_condition` (Poison
    Heal), `weather_type` (Forecast -- a `type_changed` status with `forecast`/`fromAbility`, re-synced after every
    action; STAB follows it), `invert_stat_changes` (Contrary, numbers / proficiency / multipliers from real moves,
    before Mist judges it), `ability-trigger` kinds `pass_save` (Steadfast), `negation_zone` (Negating Cone on/off ->
    a `negation_cone` status), `reroll_ones` (Fortune's Favor: level/2 Luck Points per battle), `force_reroll`
    (Reality Weaver, spends the reaction), `difficult_terrain` in `_move_cost_ft` (Abyssal Presence: the holder's
    enemies within `radiusFt`, flying too -- `abilities.presence_areas`).
  - `dm_confirms` gates: switched on/off from the card's 👁 button (action `set-ability-gate` ->
    `p.abilityGates[text]`), judged by both engines. Reality Weaver's third eye is the only one so far.
  - Client: Truant (`repeatBlocked`, from the log's move-used lines), Aroma Veil (`auto_save` ally aura: Pass
    suggested), Mystical Presence (`saveModifierOverride`), Steadfast (`save_failed` against a negative condition:
    save-picker's `setSaveFailRescue`), Keen Eye (blinded + invisible-target disadvantage ignored), Unaware (the
    target's AC boosts / the saver's save boosts ignored), Skill Link (d4 multi-hits hit at least twice),
    Pure Waters (secondary effects skipped within its radius), Negating Cone (`negatingConeOver`: the cone from the
    holder's token facing -- non-Normal moves blocked for users in it and targets in it, the holder's own excepted),
    Winter Roots (`allyDrainHealers` after a fractionOfDamage heal), Fortune's Favor + Reality Weaver through
    `js/utils/reroll-check.js` (the attack roll in target-picker and the save popup ask before the roll counts).
- The user's answers (2026-12-22, `migrate_abilities_v5.py`):
  - A save's `dc` may be `{"score": "CON"}` = the holder's own score in that ability (abilities.py `save_dc`,
    ability-mods.js `abilitySaveDc`) -- Frigid Aura, Vector (CON), Peace Aura, Royal Decree (WIS).
  - Turn-aura saves (`creature_start/end_of_turn_within` with a known DC: Peace Aura, Freezing Aura, Time Warp) are
    asked on the saver's screen at its turn start / End Turn (combat-wip.js `_promptAuraTurnSaves`); the server only
    reminds for the rest. Damage dice are the holder's controller's roll, `halfOnSave` halves on a pass.
  - Condition `options` (Vector): the holder's controller picks one (prompt kind `pick`); `bypassShieldFailBy` --
    failing the save by that much gets through Safeguard / Mist (`ignoreShield`).
  - `switch_locked` auras (Arena Trap, Shadow Tag; enemies only, Arena Trap grounded only) refuse a plain ⇄ switch
    (abilities.py `switch_lock`); a move that switches still works.
  - Battle Tactics: `damaged` + `crossesBelowFraction` 0.5, once per battle; hurt on another's turn, the extra action
    is carried to its own next turn (`extraActionNextTurn`, logged as its turn starts).
  - Damage auras are `others` (Dark Aura, Fairy Aura, Gravity Well): never the holder's own moves.
  - Molten Armor: a Fire hit gives it `superheated` for a round; while it has that, its melee attacks get
    1d6 + proficiency fire (scaling by level).
  - The attacker's `ignore_resistance` / `ignore_immunity` take a `nameMatch` filter (Reality Ripper: "slash"); an
    `ignore_immunity` without moveTypes / vsTypes gets through any immunity.
- Not modelled at all yet: item-driven triggers (berry_eaten, enemy_used_consumable_item -- Klutz, Unnerve, Multitype,
  RKS System, Pickup, Cheek Pouch, Gluttony, Harvest wait for the items work); environment gates other than `outside`
  (water, desert, arctic... -- only the weather half of those `any_of` gates works); Abyssal Presence's "dim light is
  darkness" (the table's).

`DnD_abilities.json` -- one entry per ability (built from the Pi's cached dex by
`build_abilities_list.py`; the rebuild only refreshes `description` and `pokemon`, so
everything below survives it). Effects are added by `migrate_abilities_vN.py` scripts, the
same way moves are (see `move-effects-schema.md`). The battle page doesn't read this file yet.

```jsonc
{
  "name": "Overgrow",
  "description": "...",
  "pokemon": ["Octodendron", ...],
  "categories": ["unknown"],        // only tag so far: manual by design (out of combat / not modelled)
  "effects": [ { ... }, ... ]       // absent = not tagged yet (backlog); [] + "unknown" = manual
}
```

An ability with **no `effects` key** is backlog. An ability tagged **`unknown`** is manual by
design (mostly out-of-combat abilities) -- the battle page only shows its text, and it is
never counted as backlog. Same rule as `unknown` moves.

## One effect entry

```jsonc
{
  "when":     { "type": <event>, ...filters },    // WHEN it fires -- see Events
  "while":    [ <gate>, ... ],                    // optional: states that must ALL hold -- see Gates
  "kind":     <kind>, ...fields,                  // WHAT it does -- see Kinds
  "target":   "self",                             // who it affects: self (default) | attacker | target |
                                                  //   ally (the one that triggered it) | allies | enemies |
                                                  //   all (includes itself) | others (all but itself)
                                                  //   (area targets need radiusFt unless the ability says "in battle")
  "radiusFt": 30,
  "chance":   { "die": "d4", "min": 4 },          // "roll a d4, on a 4 ..." (min..max of the die passes)
  "save":     { "ability": "CON", "dc": 12 },     // the AFFECTED creature saves to avoid it;
                                                  //   dc may be a formula string, e.g. "8+proficiency+CON"
  "limit":    { "uses": 1, "per": "short_rest" }, // per: short_rest | long_rest | day | combat | round | turn
                                                  //   short/long rest = the same charge tracker moves use
                                                  //   ("recharge (short rest)" -> {maxCharges, type: 'SR'})
  "optional": true,                               // "may" -- the player decides when it fires
  "reaction": true,                               // using it costs the Pokemon's reaction
  "targetFilter": { "types": ["Grass"], "grounded": true },  // narrows target allies/enemies/all
  "stacks":   { "max": 5 },                       // repeat triggers stack up to N times; temp_hp uses
                                                  //   { "capLevelMultiple": 2 } (pool capped at 2 x level)
  "ends":     [ ... ],                            // how a lasting effect stops -- same shapes as moves
                                                  //   ({"type":"until_turn","whose":"holder","point":"end"},
                                                  //    {"type":"uses","n":1}, {"type":"encounter"}, ...)
  "note":     "free text for anything the fields can't carry"
}
```

Several effects that fire together share the same `when`/`while` (Overgrow is two entries:
the dice boost and the VP-cost increase).

## Events (`when.type`)

An ability that reaches other creatures (auras, Unnerve, Shadow Tag, Air Lock...) stops while its holder has fainted
(the user, 2026-12-23): `reaches_others` in abilities.py, `_reaches` in ability-mods.js.

| type | fires when | optional filters |
|---|---|---|
| `passive` | always on while the Pokemon is in battle | |
| `enter_battle` | the Pokemon enters combat / is sent out | |
| `start_of_turn` / `end_of_turn` | its own turn starts / ends | |
| `start_of_round` | each new round of initiative | |
| `hit_by` | it is hit by an attack | `melee`, `moveTypes`, `damaging`, `superEffective` |
| `damaged` | it takes damage | `moveTypes` |
| `crit_taken` / `crit_dealt` | it suffers / scores a critical hit | |
| `attack_missed` | one of its attacks misses | |
| `hits` | one of its attacks hits | `melee`, `moveTypes` |
| `move_used` | it uses a move | `moveTypes`, `nameMatch` |
| `targeted` | a move targets it | `direct` (single-target only) |
| `ally_targeted` | an ally in `radiusFt` is targeted | `moveTypes`, `damaging` |
| `condition_gained` | a condition is put on it | `conditions` |
| `ko_dealt` | it makes an opponent faint | |
| `ally_fainted` | it sees an ally faint | |
| `knocked_out` | it faints | `melee`, `damaging` |
| `switched_out` | it returns to its Poke Ball | |
| `enemy_attack_roll` | any enemy is about to make an attack roll (Intimidate's "attack roll of your choice") | |
| `ally_drain_heal` | an ally in `radiusFt` heals from damage it dealt (Winter Roots) | |
| `ally_hit` | an ally in `radiusFt` is hit by an attack (Friend Guard) | |
| `attack_roll_against` | an attack roll against it has been rolled, before hit/miss is final (Heavy Metal, Proper Form) | |
| `would_faint` | it would drop to 0 HP (Phantom Body) -- fires before `knocked_out` | |
| `creature_start_of_turn_within` / `creature_end_of_turn_within` | any creature starts / ends its turn within `radiusFt` | |

Extra event filters: `damaged` takes `minFractionOfCurrentHP` (the hit is at least that share of its
current HP -- Sturdy) and `crossesBelowFraction` (the hit takes it from above to below that share of
max HP -- Wimp Out); `hit_by` takes `vulnerable` (a type it is weak to); `condition_gained` takes
`fromMove`, `byEnemy` and `statusCondition` (only a real status condition -- the Status conditions tab's: the
rulebook's, abilities.STATUS_CONDITIONS, or the DM's own -- not a lowered stat, a taunt or a trap; Defiant, the
user's call 2026-12-15); `ally_targeted` takes `includeSelf` and `direct`.

## Gates (`while`)

The `{type: ...}` shapes the moves' `damage_note` conditions already use, plus a few new ones:

| type | holds when |
|---|---|
| `self_hp_below` `{fraction}` | current HP < fraction x max (Overgrow: 0.25) |
| `self_hp_at_or_below` `{fraction}` | current HP <= fraction x max |
| `self_hp_full` | current HP = max |
| `self_weather_contains` `{any}` | weather name contains a keyword: `sun`, `rain`, `sand`, `hail`, `snow` |
| `self_terrain_contains` `{any}` | terrain under it contains a keyword (`grass`, `electric`, ...) |
| `self_status` `{any}` | it has one of these conditions |
| `self_types` `{any}` | it has one of these types now (Dark Native) |
| `self_negative_status` | it has any negative condition |
| `target_status` `{any}` | the creature it attacks has one of these conditions |
| `target_types` `{any}` | the creature it attacks has one of these types |
| `ally_has_ability` `{any}` | an ally in battle has one of these abilities |
| `environment` `{any}` | narrative place (`outside`, `desert`, `arctic`, `coastal`, `swamp`, `rocky`, `water`, `type_habitat`) -- DM-confirmed, the engine asks |
| `self_hp_at_or_above` `{fraction}` | current HP >= fraction x max (Ferocity's 50% tier stops at 25%) |
| `self_no_held_item` | it holds no item |
| `ally_adjacent_to_target` | one of its allies is within 5 ft of the creature it attacks |
| `target_shares_type` | the creature it attacks shares one of its types |
| `combat_round_at_most` `{n}` | combat round <= n |
| `any_of` `{gates}` | at least one of the listed gates holds (weather OR environment) |

## Kinds

**Outgoing damage and attacks** (filters: `moveTypes`, `damaging`, `melee`, `moves` (exact names),
`nameMatch` (substring of the move name), `soundBased` (the move's own marker), `superEffective`,
`attackRoll`, `maxVpCost`, `ownType` (STAB moves), `recoil` (moves with a `recoil` effect),
`negativeCondition` (moves that inflict one))

| kind | fields |
|---|---|
| `damage_mod` | `diceMultiplier` (1.5 = +50% dice), `totalMultiplier`, `flatBonus` (`"proficiency"` / number), `extraDice` (`"2d6"`), `rerollKeep` (`"either"` / `"higher"`), `filter` |
| `stab_mod` | `multiplier` (2 = double STAB), `grant` (gets STAB even off-type), `filter` |
| `ignore_immunity` | `moveTypes`, `vsTypes` -- these moves hit those types anyway (Scrappy) |
| `ignore_protections` | `names` -- bypasses these protection effects (Light Screen, Reflect) |
| `initiative_position` | `position`: `last` |
| `vp_cost_mod` | `multiplier`, `filter` -- with `target: "attacker"` it is the ATTACKER's cost (Pressure) |
| `attack_bonus` | `amount`, `filter` |
| `crit_range` | `amount` (1 = crits on 19-20) |
| `crit_dice_multiplier` | `multiplier` (Sniper: 3) |
| `ignore_resistance` | `filter` |
| `move_type_override` | `from` (type, optional), `filter`, `to` -- the move counts as this type |
| `type_proficiency` | `moveTypes` -- proficient with these moves (STAB) |
| `ignore_condition_penalties` | `conditions` -- their roll penalties don't apply to it (Guts: burned, poisoned); turn damage still does |
| `save_dc_bonus` | `amount` (`"level"` / number), `filter` -- DC of saves its moves force |

**Incoming damage and defences**

| kind | fields |
|---|---|
| `immunity` | any of: `damageTypes`, `conditions`, `negativeConditions` (all of them), `moves` (exact names), `nameMatch`, `soundBased`, `critDamage` (no extra crit damage), `weatherDamage` (`["sand","hail"]`), `allyAttacks`, `recoil`, `opportunityAttacks`, `vulnerabilityExtra` (no extra damage from its weaknesses), `nonVulnerableDamage` (Wonder Guard) |
| `resistance` / `vulnerability` | `damageTypes` |
| `damage_taken_mod` | `multiplier`, `filter` (`damageTypes`, `melee`, `superEffective`, `vulnerable`, `notTypes`, `crit`, `saveForHalf` + `saveSucceeded`), `firstOnly` (only the first damage while the gate holds), `maxDamage` (dice count as max), `rerollKeep: "lower"` (Prism Armor) |
| `lose_hp` | `amount`, optional `pool: "VP"` -- self-inflicted loss (Dry Skin in sun) |
| `redirect` | the triggering move targets this Pokemon instead; `damageMultiplier` (Lightning Rod: 0.5), `moveAdjacent` + `useOwnAC` (Praetorian Guard) |
| `prevent_faint` | (as moves) it stays up instead of fainting |

**Area and field**

| kind | fields |
|---|---|
| `deal_damage` | `amount`, `damageType`, optional `halfOnSave`, `ignoreResistance` -- damage to `target` (auras, Temporal Collapse) |
| `aura_break` | Dark Aura / Fairy Aura in range halve instead of double |
| `auto_save` | `ability` -- targets automatically pass those saves (Aroma Veil) |
| `suppress_weather_abilities` | every ability whose effects are gated on weather does nothing (Air Lock, Cloud Nine) |
| `suppress_secondary_effects` | `filter` -- matching moves lose their non-damage effects (Pure Waters) |
| `action_cost_override` | `from`, `to` -- moves with that action cost use the other one instead (Dazzling) |

**Turn economy and faint**

| kind | fields |
|---|---|
| `extra_action` | it takes one more action this turn (Moxie) |
| `use_move` | `move`, `free` -- it uses that move right away at no cost (Self-Destructor) |
| `retreat` | `mandatory`, `allowSwitch` -- disengage and move away as a free action; its trainer may (or must) switch it out |

**Type changes:** the moves' `condition` `apply: "type_changed"` with `valueFrom` (`hit_move_type` |
`used_move_type`) instead of a fixed `value`, optional `slot: "primary"`, or `options` (list of types
the player picks from -- Primordial Shift). `type_by_weather` (`map` keyword -> type, `default`) for Forecast.
| `absorb` | `damageTypes`, `healFraction` -- no damage, heals that fraction of it instead |
| `stat_lock` | `stats` (absent = all) -- other creatures can't lower these |
| `retaliate` | `amount` (`{"proficiency":true}`, `{"dice":"1d4","plus":"proficiency"}`, `{"fractionOfDamage":0.5}`), `damageType` -- hits back at `target` |

**Reused from moves:** `stat` (`stat`, `amount` or `set`; new stat names `swim_speed`, `reach`),
`roll` (`roll`, `on` -- plus `on: "initiative"` and an optional `vsConditions` for saves against
specific conditions), `condition` (`apply`, `value`), `heal` (`amount`: `{"proficiency":true}` /
`{"fractionMaxHP":0.0625}` / `{"level":1}` / `{"dice":"2d10"}` / `{"fractionOfAllyHealing":0.5}`;
`setTo: true` sets HP to that amount instead of adding it), `temp_hp` (`amount`: `{"levelMultiple":2}` /
`{"abilityMod":"INT","plusProficiency":true}`), `set_weather` (`name`, `rounds`).
More stat names: `flying_speed`, `saving_throw_abilities` (the ability scores of its saving-throw
proficiencies -- Beast Boost).

`target: "trainer"` -- the Pokemon's trainer (Speed Boost / Unburden: advantage on initiative).

**Information only:** `reveal` (`what`: `super_effective_move` | `strongest_move` | `held_item`) -- a popup at
the right moment, nothing to compute.

**Escape hatch:** `manual` (`note`) -- one part of an otherwise structured ability that the
engine only reminds about (e.g. a lighting rule, a one-off narrative clause).

## Batch C additions (`migrate_abilities_v3.py`)

**`review`** (top level, next to `effects`): `{"with": "Benjakronk", "question": "..."}` -- the effects
are a best guess until it is answered. `abilities_to_check.md` lists them all (regenerated by v3).
A `save.dc` of `null` means the text gives no DC.

**Events:** `activated` (`action`: `1 action` | `1 bonus action` | `free`) -- the player uses the
ability on its turn; `before_attack_roll` (Huge Power: declared before rolling); `berry_eaten`;
`contact` (it touches or is touched -- melee either way); `creature_used_move` (`nameMatch`);
`enemy_switched_in`; `enemy_used_consumable_item`; `save_failed` (`vsNegativeCondition`).
Filters: `hits` takes `naturalRollMin`; `hit_by` takes `ranged`; `targeted` takes `drain`;
`condition_gained` takes `negative`, `fromCreature`, `byEnemy`; `move_used` takes `moves`.

**Gates:** `not` `{gate}`; `dm_confirms` `{text}` (the engine asks the DM); `self_level_at_least`,
`target_level_below`, `target_level_at_least` `{n}`; `target_level_below_self`; `target_marked`
`{mark}` (Predator's prey); `moved_straight_at_least` `{ft}` (Ram); `self_used_berry_this_turn`.

**Targets:** `enemy` (one opponent), `chosen` / `chosen_ally` (the player picks), `touched`,
`self_or_touched`, `self_and_allies`, `other` (whoever it made contact with), `formation`.
`targetFilter` also takes `conditions`, `canSee`, `switchedIn`.

**Ends:** `{"type": "hp_below", "fraction": 0.25}` (Schooling) and `{"type": "move_used", "damaging": true}`
(Stance Change), on top of the moves' shapes.

**Common fields:** `scaling` (`{"5": "2d6", "10": "2d8"}` -- dice by the Pokemon's level; or
`{"10": {"radiusFt": 100}}`), `check` (`{"skill": "Medicine"}`), `contest` (`{"self": "DEX", "target": "WIS"}`),
`pickOne` (one condition from the list), `options` (the player picks one -- also conditions, Vector),
`choice` (as moves: sibling effects grouped into one pick -- `{"kind":"chosen","option":"Attack"}` for
Transformer's forms, `{"kind":"random","die":"d4","roll":2}` for Magnetic Polarity's table).
Amounts: `{"dice":"1d4","timesLevel":true}`, `{"flat":10,"proficiencyMultiple":2}`,
`{"fractionMaxHP":0.1,"round":"up"}`, `{"fractionOfDamageDealt":0.5}`, `{"diceBySize":{...}}`,
`{"dice":"2d10","perClearedStatChange":true}`. Damage filters: `firstUseInEncounter`, `slashing`, `healing`.

| kind | what it does |
|---|---|
| `cure_condition` | `conditions` or `negativeConditions` -- removes them |
| `negate_condition` / `reflect_condition` | the incoming condition doesn't apply / goes to `target` instead |
| `pass_save` | a failed save becomes a pass |
| `invert_condition_damage` | `conditions` -- their damage heals instead (Poison Heal) |
| `invert_stat_changes` | `filter: {"fromMoves": true}` -- stat changes from moves are reversed (Contrary) |
| `clear_stat_changes` | reverts stat changes in effect (Balance Keeper) |
| `swap_stats` | `stats` -- swap two stats (Stance Change) |
| `ignore_target_abilities` | its moves ignore abilities that would weaken or block them (Mold Breaker) |
| `ignore_target_stat_changes` | ignores the target's boosts (Unaware) |
| `ignore_disadvantage` | `source` (`sight`) |
| `save_ability_override` | `use` -- every save uses this ability's modifier |
| `reroll_ones` | `pool`, `appliesTo` -- luck points (Fortune's Favor) |
| `force_reroll` | any d20 in `radiusFt` is rerolled |
| `reflect_attack` | the attack's damage and effects hit the attacker instead |
| `split_damage` | `pools` -- the damage is split between HP and VP |
| `store_damage` | the damage taken is added to its next damaging move |
| `difficult_terrain` | the area counts as difficult terrain for `target` |
| `negation_zone` | `shape`, `lengthFt`, `exceptMoveTypes`, `exceptSelf` -- moves inside are negated |
| `multi_hit_minimum` | `min` -- multi-hit moves hit at least this many times |
| `no_repeat_move` | can't use the same move two rounds in a row |
| `reaction_move` | it uses one of its moves as a reaction |
| `suppress_ability` / `replace_ability` / `copy_ability` | turn off / swap (`to`, `random`) / copy (`random`, `exclude`) an ability |
| `type_from_held_item` | `item` -- its type follows the held item |
| `no_held_item`, `steal_item`, `copy_item`, `swap_item`, `restore_item`, `consume_held_berry`, `item_use_save` | held-item rules (Klutz, Magician, Pickup, Symbiosis, Harvest, Gluttony, Unnerve) |

Also: `immunity` takes `itemRemoval`, `forcedSwitch`, `hazards`, `surprised`; `resistance` takes
`damageTypes: "all"` + `exceptTypes`, or `"all_not_vulnerable"`, or `valueFrom`; `stat` takes `alsoStats`;
`roll` takes `vsAreaMoves`; `heal` takes `pool: "HP_or_VP"`; `use_move` takes `action`; `ignore_immunity`
takes `conditions`; `condition` takes `ignoreImmunity`.

## Open questions (answered per batch)

- `melee`: moves don't carry a melee marker yet. The engine will have to decide it from the
  move's range (`5ft.` / `Touch` / `Melee`) unless we add one.
- Weather from abilities (`Drizzle` etc.) says "outside battle" -- the engine asks the DM.
