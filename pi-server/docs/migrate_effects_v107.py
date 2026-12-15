#!/usr/bin/env python3
"""v107: Captivate is handled by itself (the user's call, 2026-12-15) -- its "the attack does not hit" block is decided
by the WIS save it forces on the attacker: ticked when the save failed, left out when it passed. It was `special` (the
DM had to tick it after checking the save), so a reaction that worked still blocked nothing unless someone ticked it.

    python migrate_effects_v107.py            # dry run
    python migrate_effects_v107.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    m = next(x for x in data['moves'] if x['name'] == 'Captivate')
    assert 'WIS save' in m['description']
    e = next(x for x in m['effects'] if x['kind'] == 'block_attack')
    print('Captivate block_attack when', e.get('when'), '->', {'type': 'save_fail', 'ability': 'WIS'})
    e['when'] = {'type': 'save_fail', 'ability': 'WIS'}
    e['note'] = 'The attack does not hit when the attacker fails the WIS save this reaction forces (vs your Move DC).'
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
