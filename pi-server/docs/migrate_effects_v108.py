#!/usr/bin/env python3
"""v108: every `special` move effect the battle can decide by itself now does (the user's call, 2026-12-15: "everything
that can be automatic should be automatic"). A `special` effect came unticked with a note and waited for someone to
check the rule and tick it; these are now worked out by combat-wip.js / move-effects.js / routes_combat.py:

- a save the attacker is forced to make (Electrify CON, Spite / Snatch / Grudge WIS, Etheric Discharge DEX): `save_fail`,
  asked by the reaction's own save step, like Captivate (v107). Grudge's "a DC15 d20 for the healing on later uses" is
  `healRepeatMin` (asked by its drain handler).
- an attack roll (Spectral Surge): `on_hit`.
- "if this reduction in speed causes their speed to be 0" (String Shot, Electroweb, Glaciate, Toxic Thread, Cotton
  Spore): `speed_zero` -- judged with the move's own speed reduction added.
- "completely surrounded" (Beat Up): `target_surrounded` -- every square around it taken (creatures, map objects, edge).
- a natural 1 on the save (Whispering Winds, Noodly Appendage's "fumble"): `save_fail` + `natural: 1`; Noodly
  Appendage's petrification also `minLevel: 18`. Whispering Winds gets its "-5 to hit this turn" too.
- "the target must then roll a d4; on 1-2" (Chronoflame): `roll` -- asked on the target's owner's screen.
- "a Ground type move" (Hover) / "an incoming status condition" (Crafty Shield): the move being reacted to.
- Parry's contested STR/DEX roll: `contested` -- both sides roll, a natural 19+ always wins.
- "on the following turn, use this action again to hit automatically ... confused" (Petal Dance): `repeatAutoHit` and
  `repeat_from_last_turn`.
- "subsequent use requires a roll of 15 or higher" (Skyward Soar) / "higher than a 15" (Wide Guard): `repeatUse`, like the
  Protect family. Skyward Soar's "if this causes the attack to miss, you're 60ft up": a `soar_on_miss` marker the server
  turns into the altitude on the next miss against it (routes_combat.py _soar_after_attack).
- "at the end of its next turn, it falls asleep" (Yawn), "at the end of the drowsiness, unconscious" (Light Spike),
  "on your next turn, if you kept your concentration, you swallow it" (Flavor Savor): a status with `then` -- what it
  becomes when it runs out (routes_combat.py _status_then). Flavor Savor "only works on creatures smaller than you":
  `targetSmaller`.

Left as they were: Artifact Light (whether an ancient artifact is near is the DM's call), White Bloom (an `unknown`
move -- manual by design) and Wing Buffer (its save is
already made by the reactive-save step; `halve_damage` is not offered in the effects list at all now).

    python migrate_effects_v108.py            # dry run
    python migrate_effects_v108.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')

UNTIL_TARGET_TURN_ENDS = [{'type': 'until_turn', 'whose': 'target', 'point': 'end', 'count': 1}]
UNTIL_SOURCE_TURN_STARTS = [{'type': 'until_turn', 'whose': 'source', 'point': 'start', 'count': 1}]
UNTIL_HOLDER_TURN_STARTS = [{'type': 'until_turn', 'whose': 'holder', 'point': 'start', 'count': 1}]


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    moves = {m['name']: m for m in data['moves']}
    changes = []

    def one(name, pred, text_check=None):
        m = moves[name]
        if text_check:
            assert text_check in m['description'], (name, text_check)
        hits = [e for e in m['effects'] if pred(e)]
        assert len(hits) == 1, (name, len(hits))
        return m, hits[0]

    def special(e):
        return (e.get('when') or {}).get('type') == 'special'

    def set_when(name, pred, when, note=None, text_check=None, **extra):
        m, e = one(name, pred, text_check)
        before = e.get('when')
        e['when'] = when
        if note is not None:
            e['note'] = note
        e.update(extra)
        changes.append(f'{name} {e["kind"]}{"/" + e["apply"] if e.get("apply") else ""}: {before} -> {when}')
        return e

    # --- forced saves on the attacker (reactions) ------------------------------------------------------------------
    set_when('Electrify', lambda e: e['kind'] == 'retype_damage', {'type': 'save_fail', 'ability': 'CON'},
             'The attacking move turns Electric when the attacker fails the CON save (vs your Move DC).', 'CON save')
    set_when('Spite', lambda e: e['kind'] == 'drain_attacker_vp', {'type': 'save_fail', 'ability': 'WIS'},
             'Drains exactly what the attacker\'s move cost in VP (read off the shared log) when it fails the WIS save.', 'WIS save')
    set_when('Etheric Discharge', lambda e: e['kind'] == 'drain_attacker_vp', {'type': 'save_fail', 'ability': 'DEX'},
             'On a failed DEX save the attacker\'s move VP cost is multiplied by 1d4: it loses cost x (d4 - 1) more, having already paid it once.', 'DEX save')
    set_when('Snatch', lambda e: e['kind'] == 'steal_buff', {'type': 'save_fail', 'ability': 'WIS'},
             'When the creature fails the WIS save, its move fails and you get its stat boost. Stat buffs only -- healing / status-curing "positive effects" aren\'t covered.', 'WIS save')
    set_when('Grudge', lambda e: e['kind'] == 'drain_attacker_vp', {'type': 'save_fail', 'ability': 'WIS'},
             'Only when this hit reduced you to 0 HP and the attacker fails the WIS save. Later uses this battle need a 15+ on a d20 for the healing.',
             'DC15', healRepeatMin=15)
    set_when('Spectral Surge', lambda e: e['kind'] == 'steal_buff', {'type': 'on_hit'},
             'Steals the stat boost when your ranged attack roll hits the creature using it.', 'ranged attack roll')

    # --- speed brought to 0 ------------------------------------------------------------------------------------------
    for name, cond in (('String Shot', 'restrained'), ('Electroweb', 'restrained'), ('Glaciate', 'frozen'), ('Toxic Thread', 'restrained')):
        set_when(name, lambda e, a=cond: e.get('apply') == a and special(e), {'type': 'speed_zero', 'requires': 'hit'},
                 'when this hit\'s speed reduction brings its speed to 0')
    set_when('Cotton Spore', lambda e: e.get('apply') == 'restrained' and special(e), {'type': 'speed_zero'},
             'when the failed CON save\'s speed reduction brings its speed to 0', 'speed to be 0')

    # --- Beat Up -------------------------------------------------------------------------------------------------------
    set_when('Beat Up', lambda e: e['kind'] == 'roll' and special(e), {'type': 'target_surrounded'},
             'Only when the target is completely surrounded (no empty square next to it: creatures, map objects or the map\'s edge).', 'completely surrounded')

    # --- a natural 1 on the save -------------------------------------------------------------------------------------
    set_when('Noodly Appendage', lambda e: e.get('apply') == 'stunned', {'type': 'save_fail', 'ability': 'WIS', 'requires': 'hit', 'natural': 1},
             'on a fumble (a natural 1 on the WIS save)', 'fumble')
    set_when('Noodly Appendage', lambda e: e.get('apply') == 'petrified', {'type': 'save_fail', 'ability': 'WIS', 'requires': 'hit', 'natural': 1, 'minLevel': 18},
             'from level 18, on a fumble (a natural 1 on the WIS save)')
    ww = moves['Whispering Winds']
    assert '-5 to hit this turn' in ww['description']
    set_when('Whispering Winds', lambda e: e.get('apply') == 'frightened', {'type': 'save_fail', 'ability': 'WIS', 'natural': 1},
             'on a natural roll of 1 on the WIS save')
    if not any(e['kind'] == 'stat' and e.get('stat') == 'attack_rolls' for e in ww['effects']):
        ww['effects'].insert(0, {'kind': 'stat', 'stat': 'attack_rolls', 'amount': -5, 'when': {'type': 'save_fail', 'ability': 'WIS'},
                                 'ends': UNTIL_TARGET_TURN_ENDS, 'note': '-5 to hit this turn'})
        changes.append('Whispering Winds: + stat attack_rolls -5 on a failed WIS save, until the end of its turn')

    # --- Chronoflame's d4 ----------------------------------------------------------------------------------------------
    set_when('Chronoflame', lambda e: e.get('apply') == 'exhaustion', {'type': 'roll', 'dice': '1d4', 'max': 2, 'by': 'target', 'requires': 'hit'},
             'after a hit the target rolls a d4; on a 1-2 it suffers one level of exhaustion', 'roll a d4')

    # --- the move being reacted to -------------------------------------------------------------------------------------
    set_when('Hover', lambda e: e['kind'] == 'block_attack', {'type': 'trigger_move_type', 'types': ['Ground']},
             'Only when the move it reacts to is Ground-type.', 'Ground type move')
    set_when('Crafty Shield', lambda e: e['kind'] == 'block_attack', {'type': 'trigger_inflicts_status'},
             'Only when the move it reacts to inflicts a status condition. Cancels the WHOLE attack, including any damage that comes with it.', 'status condition')

    # --- Parry -----------------------------------------------------------------------------------------------------------
    set_when('Parry', lambda e: e['kind'] == 'block_attack', {'type': 'contested', 'abilities': ['STR', 'DEX'], 'naturalWin': 19},
             'When you win the contested STR/DEX roll (yours against the attacker\'s, each with its better of STR and DEX; a natural 19-20 always wins).',
             'contested roll')

    # --- Petal Dance -----------------------------------------------------------------------------------------------------
    pd = moves['Petal Dance']
    assert 'hit automatically' in pd['description']
    pd['repeatAutoHit'] = True
    set_when('Petal Dance', lambda e: e.get('apply') == 'confused', {'type': 'repeat_from_last_turn'},
             'when it was also used on your last turn (then it hits automatically)')

    # --- used before this battle: a d20 ------------------------------------------------------------------------------
    for name, rule, check in (('Skyward Soar', {'die': 'd20', 'min': 15}, '15 or higher'), ('Wide Guard', {'die': 'd20', 'min': 16}, 'higher than a 15')):
        m = moves[name]
        assert check in m['description'], name
        m['repeatUse'] = rule
        changes.append(f'{name}: repeatUse {rule}')
    set_when('Wide Guard', lambda e: e['kind'] == 'damage_multiplier', {'type': 'always'},
             'Halves the area damage. After the first use this battle, a 16+ on a d20 (asked when it\'s used) or it does nothing.')
    ss = moves['Skyward Soar']
    i = next(i for i, e in enumerate(ss['effects']) if e['kind'] == 'set_altitude')
    ss['effects'][i] = {'kind': 'condition', 'apply': 'soar_on_miss', 'value': 60, 'target': 'self', 'when': {'type': 'always'},
                        'ends': UNTIL_HOLDER_TURN_STARTS,
                        'note': 'if the attack misses you, you\'re 60ft up in the air (the server lifts you on the miss)'}
    changes.append('Skyward Soar: set_altitude special -> soar_on_miss marker (always)')

    # --- statuses that turn into another one ---------------------------------------------------------------------------
    yw = moves['Yawn']
    assert 'end of its next turn' in yw['description']
    set_when('Yawn', lambda e: e.get('apply') == 'asleep', {'type': 'always'},
             'drowsy: falls asleep at the end of its next turn if it is still in the battle',
             apply='drowsy', ends=UNTIL_TARGET_TURN_ENDS, then={'kind': 'condition', 'apply': 'asleep'})
    ls = moves['Light Spike']
    drowsy = next(e for e in ls['effects'] if e.get('apply') == 'drowsy')
    drowsy['then'] = {'kind': 'condition', 'apply': 'unconscious', 'ends': [{'type': 'rounds', 'dice': '1d12', 'unit': 'hour'}],
                      'note': 'cannot be woken by normal means unless it completes a long rest; counts as asleep'}
    ls['effects'] = [e for e in ls['effects'] if not (e.get('apply') == 'unconscious' and special(e))]
    changes.append('Light Spike: drowsy gets then -> unconscious; the special unconscious removed')

    fs = moves['Flavor Savor']
    assert 'smaller than you' in fs['description'] and fs['duration'].get('concentration')
    for e in fs['effects']:
        if e.get('apply') in ('grappled', 'restrained'):
            e['when'] = {'type': 'on_hit', 'targetSmaller': True}
    fs['effects'] = [e for e in fs['effects'] if not (e.get('apply') == 'incapacitated' and special(e))]
    fs['effects'].append({'kind': 'condition', 'apply': 'being_swallowed', 'when': {'type': 'on_hit', 'targetSmaller': True},
                          'ends': UNTIL_SOURCE_TURN_STARTS, 'thenIf': 'source_concentrating',
                          'then': {'kind': 'condition', 'apply': 'incapacitated', 'ends': [{'type': 'encounter'}],
                                   'note': 'swallowed whole; regurgitated if the swallower faints'},
                          'note': 'swallowed whole at the start of your next turn, if you kept your concentration'})
    changes.append('Flavor Savor: smaller targets only; being_swallowed -> incapacitated on your next turn if still concentrating')

    left = [(m['name'], e['kind']) for m in data['moves'] for e in m.get('effects') or [] if special(e)]
    print('\n'.join(changes))
    print('still special:', left)
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
