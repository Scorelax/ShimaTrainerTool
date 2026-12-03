#!/usr/bin/env python3
"""v106: Smokescreen is a line move (the user's rule, 2026-12-03: "smokescreen should always start from the users
position, as its considered a line move") -- range "30ft." -> "Self (60ft. line)". It's aimed from the user like any
line (multi-target-picker.js), its 60ft is its reach (a creature 50ft along it can be caught -- with "30ft." it was
greyed out), and its squares still go on the map as a zone of smoke (combat-wip.js _aoeAreaFor: `wall`, from its
"line of smoke ... 60 feet long" text).

    python migrate_effects_v106.py            # dry run
    python migrate_effects_v106.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    m = next(x for x in data['moves'] if x['name'] == 'Smokescreen')
    assert '60 feet long' in m['description']
    print('Smokescreen', repr(m['range']), '->', repr('Self (60ft. line)'))
    m['range'] = 'Self (60ft. line)'
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
