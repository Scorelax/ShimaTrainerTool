#!/usr/bin/env python3
"""v105: the two area moves the AoE audit left open, built (the user's call, 2026-12-03: "build both of them").

- Draco Meteor: "Choose 3 points within range. Each point has a 10ft radius impact. The points can't be the same ... If a
  creature is in multiple impact zones, it makes a saving throw for each zone" -- `impactPoints: 3`: the area flow
  (combat-wip.js _runMultiHitAoe) places three impacts in turn, each with its own saves and damage roll.
- Supernova: "Activation (Turn 1): 30ft radius Turn 2: 60ft radius Turn 3: 100ft radius (auto-release)" --
  `chargeRadii: [30, 60, 100]`: release now or keep charging (combat-wip.js _chargeRadiusFlow); it used to always be 100ft.

Both reach the client as move flags (routes_combat.py _list_move_categories).

    python migrate_effects_v105.py            # dry run
    python migrate_effects_v105.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    moves = {m['name']: m for m in data['moves']}
    assert 'Choose 3 points' in moves['Draco Meteor']['description']
    assert '100ft radius' in moves['Supernova']['description']
    moves['Draco Meteor']['impactPoints'] = 3
    moves['Supernova']['chargeRadii'] = [30, 60, 100]
    for name in ('Draco Meteor', 'Supernova'):
        m = moves[name]
        print(name, {k: m[k] for k in ('impactPoints', 'chargeRadii') if k in m})
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
