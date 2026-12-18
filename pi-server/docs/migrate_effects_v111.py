#!/usr/bin/env python3
"""Move migration v111: from the every-species battle test (2026-12-17, all 449 species in 3v3 battles).

`damageTable` -- a move whose damage comes off a table in its text had no damage dice the app could read, so its saves
were asked and nobody took any damage (Magnitude: "Roll a d100 on the table below"). `{die, rows: [{min, max, dice}],
scaling: {level: multiplier}}` goes out with the move flags (routes_combat.py); combat-wip.js's _tableDamageDice has the
die rolled first, and the row's dice times the multiplier for the user's level ("2x Dice at level 5...") become the
move's damage dice for that use (+ MOVE as usual).

`reactionSelfOnly` -- Torment ("a creature in range that attacks you"), Spite ("when hit by a targeted attack ... if they
are in range") and Grudge ("when you take damage"): only the creature hit may react, and `reactionRange` is how far
away the attacker may be. Before this the range was read as the reactor's distance to whoever was hit, so they were
offered when an ally in range took a hit (Groll's Grudge on Laborant's). `reactionAnchorAtZero` (Grudge): "a move that
reduces you to zero hit points" -- only once that hit has the reactor at 0 HP or below.

    python migrate_effects_v111.py            # dry run
    python migrate_effects_v111.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')


def rows(*spec):
    return [{'min': a, 'max': b, 'dice': d} for a, b, d in spec]


TABLES = {
    # "1-5: 1d4+MOVE 6-15: 1d8+MOVE 16-35: 1d10+MOVE 36-65: 1d12+MOVE 66-85: 2d6+MOVE 86-95: 2d8+MOVE 96-100: 2d12+MOVE"
    # "use 2x Dice at level 5, 3x Dice at level 10, and 4x Dice at level 17"
    'Magnitude': {'die': 100, 'rows': rows((1, 5, '1d4'), (6, 15, '1d8'), (16, 35, '1d10'), (36, 65, '1d12'),
                                           (66, 85, '2d6'), (86, 95, '2d8'), (96, 100, '2d12')),
                  'scaling': {'5': 2, '10': 3, '17': 4}},
    # "1: 2d6+MOVE 2-3: 3d6+MOVE 4-5: 4d6+MOVE 6: 5d6+MOVE" -- "2x Dice at level 5, 4x Dice at level 10, and 8x Dice at level 17"
    'Cyclone Charge': {'die': 6, 'rows': rows((1, 1, '2d6'), (2, 3, '3d6'), (4, 5, '4d6'), (6, 6, '5d6')),
                       'scaling': {'5': 2, '10': 4, '17': 8}},
}


SELF_ONLY = {'Torment': {}, 'Spite': {}, 'Grudge': {'reactionAnchorAtZero': True}}


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    by_name = {m['name']: m for m in data['moves']}
    for name, table in TABLES.items():
        m = by_name[name]
        assert 'damage' in m.get('categories', []), name
        print(name, m.get('damageTable'), '->', table)
        m['damageTable'] = table
    for name, extra in SELF_ONLY.items():
        m = by_name[name]
        assert 'damaged' in (m['reactionTrigger'] if isinstance(m['reactionTrigger'], list) else [m['reactionTrigger']]), name
        print(name, 'reactionSelfOnly', extra)
        m['reactionSelfOnly'] = True
        m.update(extra)
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
