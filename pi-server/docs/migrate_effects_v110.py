#!/usr/bin/env python3
"""Move migration v110: `areaFilter` -- the moves whose area (or range) only affects some creatures. Found by a 3v3
simulation (2026-12-16): Magnetic Pulse asked a Ground/Rock and a Fire/Poison Pokemon for its STR save.

`areaFilter: {types?, notTypes?, abilities?}` goes out with the move flags (routes_combat.py) and multi-target-picker.js
ticks only the creatures it matches when an area is placed (or, for a move with no area, the ones in reach at the start).
The rest can still be ticked by hand -- a trainer in metal armor for Magnetic Pulse.

- Magnetic Pulse: "each creature that is steel type, wearing metal armor or holding a metal weapon" -> Steel types.
- Spore Cloud: "all creatures that are not Grass type in the cloud" -> not Grass.
- Flower Shield: "grass-type allies in a 15 foot circle" -> Grass types (allies: the picker's alliesOnly already).
- Gear Up, Magnetic Flux: "creatures in range with the Plus or Minus ability" -> Plus / Minus.

    python migrate_effects_v110.py            # dry run
    python migrate_effects_v110.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')

FILTERS = {
    'Magnetic Pulse': {'types': ['Steel']},
    'Spore Cloud': {'notTypes': ['Grass']},
    'Flower Shield': {'types': ['Grass']},
    'Gear Up': {'abilities': ['Plus', 'Minus']},
    'Magnetic Flux': {'abilities': ['Plus', 'Minus']},
}


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    by_name = {m['name']: m for m in data['moves']}
    for name, flt in FILTERS.items():
        m = by_name[name]
        assert 'unknown' not in m.get('categories', []), name
        print(name, m.get('areaFilter'), '->', flt)
        m['areaFilter'] = flt
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
