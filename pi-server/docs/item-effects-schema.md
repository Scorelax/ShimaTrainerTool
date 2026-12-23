# Item effects in the shared battle

Data: `DnD_items.json`, tagged by `migrate_items_v*.py`. Read by `app/items.py` (server) and `js/utils/ability-mods.js`
(app). Open questions: `items_to_check.md`.

The DM's edited texts (Admin > Items) don't change what an item does here: the effects belong to the code, as for abilities.

## Fields

- `effects`: while the item is **held**. Same schema as abilities (`ability-effects-schema.md`) and the same engine: the
  item's effects are added to its holder's ability effects (`abilities.indexed_effects`, `abilityEffectsOf`). Extra kinds:
  - `initiative_bonus` {amount}: added to the initiative roll (Quick Claw)
  - `only_damaging_moves`: other moves are greyed out (Assault Vest)
  - `shake_off` {chance} on `when: flinched`: roll it to lose the flinch (Focus Band)
  - `switch_option` on `when: hit_by`: its trainer is asked whether to switch it out (Eject Button)
  - `heal` on `when: self_drain_heal`: added to an HP-draining move's heal (Big Root)
- `popsWhenHit`: gone after any damaging hit (Air Balloon).
- `use`: when the item is **used up**.
  - `trigger`: its holder eats it by itself, for free. Without one, eating it costs the Pokemon's bonus action.
    - `hp_below` {fraction}: its HP drops from that share or more to less (still above 0)
    - `vp_empty`: its VP reaches 0
    - `condition` {conditions | "all"}: it has one of them. "all" = `items.CURABLE`
    - `hit_by_type` {moveTypes, multiplier}: the hit is multiplied before it lands
  - `effects`, applied to the creature in order: `heal` {pool, amount}, `revive` {amount}, `temp_hp`, `lose_hp`, `cure`
    {conditions | "all", levels}, `immune` {conditions | "all", ends}, `stat` / `roll` / `condition` {ends},
    `first_next_round`, `note` {text}. `amount` is a number, {dice, flat} (asked for) or {fractionMaxHP}.
  - `grants` {effects, ends}: held-style effects for a while, kept as an `item_effect` status with the item's name.
- `review` {with, question}: waiting for an answer. `manual`: why the table handles it.

## Rules (the user's, 2026-12-23)

- An item from the bag costs the trainer's action.
- Eating a held berry without a trigger costs the Pokemon's bonus action.
- How many held items work at once is not decided: all of them do for now.

Held items do nothing under Embargo, inside Magic Room and with Klutz (`itemsOff` on the participant, kept up to date by
`_sync_items_off`). A used item is also taken off the Pokemon's own record or out of the trainer's bag.

## Moves that use up the target's berry

`targetBerry` on the move's record (DnD_moves_categorized_draft.json): `eat` (Pluck, Bug Bite: the attacker gets the effect; a
rolled one waits in `pendingItems` with `taken`) or `burn` (Incinerate). Done by the server as the hit lands (`_hit_berry`), so
the target can't eat it first; a berry that halves that hit is eaten by its holder before that. Sticky Hold (`itemRemoval`) stops
`eat`, stealing, swapping and knocking off, not `burn`.

## Moves about held items (2026-12-23, `migrate_effects_items.py`)

- `steal_item`, `swap_item`, `give_item` (Bestow), `drop_item`, `consume_item` (Fling), `gild_item` (Golden Touch): all through the
  server's `move-item` (`_move_item`), which writes the Pokemon's records too -- except `drop_item`, for the battle only.
- `recycle_item`: `lastItemUsed` {name, round} on the participant, 1-5 rounds later. A berry that waits for a hit is held again
  (`recycled` on the participant: never on the record).
- `requires_self.item`: `held` / `berry` / `berry_eaten` (`ateBerry`) / `used` (+ `withinRounds`) locks the move until it's true.
- `move_type_by_item`: {berry: type}, Natural Gift.
