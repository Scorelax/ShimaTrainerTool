#!/usr/bin/env python3
"""Move migration v109: two reaction moves were offered when their text says they can't be used (a 3v3 simulation,
2026-12-16). Two new server-only reaction flags, read by routes_combat.py's _eligible_reactors / _open_reaction_window:

- `reactionAreaOnly: true` -- Wide Guard: "when a creature activates a damaging move that damages multiple allies within
  range". Only offered in an area move's window (anchorIds) where at least two of the creatures caught in it are within
  the move's reach on the reactor's side (the reactor itself counts). It used to be offered against Quick Attack.
- `reactionFirstTurnOnly: true` -- Quick Guard: "attacked on the very first turn of the very first round of combat".
  Only offered in round 1, on the first turn of the turn order. It used to be offered all battle long.

    python migrate_effects_v109.py            # dry run
    python migrate_effects_v109.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')

FLAGS = {
    'Wide Guard': {'reactionAreaOnly': True},
    'Quick Guard': {'reactionFirstTurnOnly': True},
}


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    by_name = {m['name']: m for m in data['moves']}
    for name, flags in FLAGS.items():
        m = by_name[name]
        assert m.get('reactionTrigger'), name
        print(name, {k: v for k, v in m.items() if k.startswith('reaction')}, '+', flags)
        m.update(flags)
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
