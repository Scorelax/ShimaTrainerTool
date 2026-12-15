#!/usr/bin/env python3
"""Abilities v4: the two `manual` ability effects the battle can do by itself (the user's call, 2026-12-15: "everything that
can be automatic should be automatic"). Schema: ability-effects-schema.md.

- Dark Native: "if it is also Dark type, double its proficiency bonus" -- its proficiency once more on the attack rolls of
  the moves it's proficient with (its own types', which is where proficiency is added) and on its move DCs, while it's
  Dark type (`self_types` gate: Soak, Forest's Curse... change that).
- Guts: "not affected by the disadvantage or reduced damage effects" of burned and poisoned --
  `ignore_condition_penalties` (move-effects.js skips their roll modes; the turn damage still lands).

The other `manual` abilities are out-of-combat or flavour (light, water-walking, ...) and stay as they are.

    python migrate_abilities_v4.py            # dry run
    python migrate_abilities_v4.py --apply
"""
import json
import sys

from migrate_abilities_v1 import FILE, eff

DARK = [{'type': 'self_types', 'any': ['Dark']}]

EFFECTS = {
    'Dark Native': [
        eff('type_proficiency', moveTypes=['Dark']),
        eff('attack_bonus', while_=DARK, amount='proficiency', filter={'ownType': True},
            note='Dark type too: its proficiency bonus is doubled (attack rolls of the moves it is proficient with).'),
        eff('save_dc_bonus', while_=DARK, amount='proficiency', note='Dark type too: its proficiency bonus is doubled (move DCs).'),
    ],
    'Guts': [
        eff('ignore_condition_penalties', conditions=['burned', 'poisoned'],
            note='Ignores the disadvantage / reduced damage of burned and poisoned; still takes their turn damage.'),
    ],
}


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    by_name = {a['name']: a for a in data['abilities']}
    for n, effects in EFFECTS.items():
        a = by_name[n]
        assert 'unknown' not in a.get('categories', []), n
        print(n, json.dumps(a.get('effects'), ensure_ascii=False), '->', json.dumps(effects, ensure_ascii=False))
        a['effects'] = effects
    if apply:
        FILE.write_text(json.dumps(data, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
