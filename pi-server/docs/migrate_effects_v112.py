#!/usr/bin/env python3
"""Move migration v112: which positive moves a 'beneficial' reaction answers (the user's call, 2026-12-18).

`reactionBeneficialKinds` -- a 'beneficial' window opens for every move with only positive effects, and every
'beneficial' reaction was offered on all of them: Strength Sap blocked Healing Wish. Now routes_combat.py
`_beneficial_kinds` reads what the move being used does ('stat_boost', 'heal'), and a reaction with this field is only
offered when they share one:
  Strength Sap ("a move that boosts its stats")         -> stat_boost
  Spectral Surge ("using a stat boosting move")          -> stat_boost
  Heal Block ("an HP recovery move, item, or ability")   -> heal
Snatch keeps every positive move ("curing negative status effect, boosting stats, healing, etc.").

    python migrate_effects_v112.py            # dry run
    python migrate_effects_v112.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')

KINDS = {'Strength Sap': ['stat_boost'], 'Spectral Surge': ['stat_boost'], 'Heal Block': ['heal']}


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    by_name = {m['name']: m for m in data['moves']}
    for name, kinds in KINDS.items():
        m = by_name[name]
        assert m.get('reactionTrigger') == 'beneficial', name
        print(name, m.get('reactionBeneficialKinds'), '->', kinds)
        m['reactionBeneficialKinds'] = kinds
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
