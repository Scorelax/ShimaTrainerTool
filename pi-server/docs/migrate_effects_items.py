"""Tags the moves that need a held or used item (2026-12-23): Bestow, Recycle, Golden Touch, Natural Gift, Belch.
Run once from pi-server/docs; running it again changes nothing."""
import json
import os

F = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'DnD_moves_categorized_draft.json')
NOW = {'when': {'type': 'always'}, 'ends': [{'type': 'instant'}]}
TYPES = {'Chilan': 'Normal', 'Cheri': 'Fire', 'Occa': 'Fire', 'Chesto': 'Water', 'Passho': 'Water', 'Pecha': 'Electric',
         'Wacan': 'Electric', 'Rawst': 'Grass', 'Rindo': 'Grass', 'Aspear': 'Ice', 'Yache': 'Ice', 'Leppa': 'Fighting',
         'Chople': 'Fighting', 'Oran': 'Poison', 'Kebia': 'Poison', 'Persim': 'Ground', 'Shuca': 'Ground', 'Lum': 'Flying',
         'Coba': 'Flying', 'Sitrus': 'Psychic', 'Payapa': 'Psychic', 'Tanga': 'Bug', 'Charti': 'Rock', 'Kasib': 'Ghost',
         'Haban': 'Dragon', 'Colbur': 'Dark', 'Babiri': 'Steel', 'Razz': 'Steel', 'Roseli': 'Fairy'}
EFFECTS = {
    'Bestow': [{'kind': 'requires_self', 'item': 'held', 'message': 'Bestow needs a held item to give'},
               {'kind': 'give_item', **NOW}],
    'Recycle': [{'kind': 'requires_self', 'item': 'used', 'withinRounds': 5,
                 'message': 'Recycle needs an item this Pokemon used up in the last 5 rounds, not this round'},
                {'kind': 'recycle_item', 'target': 'self', **NOW}],
    'Golden Touch': [{'kind': 'requires_self', 'item': 'held', 'message': 'Golden Touch needs a held item'},
                     {'kind': 'gild_item', 'target': 'self', **NOW}],
    'Natural Gift': [{'kind': 'requires_self', 'item': 'berry', 'message': 'Natural Gift needs a held berry'},
                     {'kind': 'move_type_by_item', 'types': {f'{k} Berry': v for k, v in TYPES.items()}}],
    'Belch': [{'kind': 'requires_self', 'item': 'berry_eaten', 'message': 'Belch only works after eating a berry in this battle'}],
}

if __name__ == '__main__':
    raw = open(F, encoding='utf8', newline='').read()
    data = json.loads(raw)
    for m in data['moves']:
        if m['name'] in EFFECTS:
            m['effects'] = EFFECTS[m['name']]
    out = json.dumps(data, indent=2, ensure_ascii=False)
    out = out.replace('\n', '\r\n') if '\r\n' in raw else out
    open(F, 'w', encoding='utf8', newline='').write(out + ('\n' if raw.endswith('\n') and '\r\n' not in raw else '\r\n' if raw.endswith('\n') else ''))
