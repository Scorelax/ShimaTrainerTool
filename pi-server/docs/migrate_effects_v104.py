#!/usr/bin/env python3
"""v104: the AoE audit (the user's ask, 2026-12-03: "go through all of the AoE moves and check that their logic is right").

- Roar of Time, Spacial Rend, Abyssal Surge, Dark Void: "must make a X save" but no `trigger_saving_throw` tag -- the
  area flow (combat-wip.js _runMultiHitAoe) asked every creature in the area for an ATTACK roll instead of a save.
- Cosmic Pulse ("affecting all creatures in range ... dealing damage to every creature hit") and Magnetic Pulse ("each
  creature that is steel type ... within 30 feet") weren't area moves (`multi_hit_aoe`): they hit one creature only.
- Spike Protein: the damage is a DEX save (`saveAbility`), the infection a CON one of its own (asked after it); its
  10d12 is poison damage to HP -- only the infection's tick drains VP, so no `damage_vp`.
- Purgatory: "On a successful save, the creatures lose 4d12 + MOVE VP" -- a pass still loses all of it
  (`damageOnSave: 'full'`); only the stat wipe hangs on the save.
- Release Spores: "a DC 10 Constitution saving throw" (`fixedDC`), not the user's Move DC.
- `baseDamageDice` for the damaging moves whose wording pokemon-types.js parseDamageDice doesn't read ("a creature
  takes 2d8", "suffering 2d8", "losing 2d8 VP", "rolling 2d8 of MOVE", "hit ... for 1d4"): they had no damage roll at
  all -- an area move dealt nothing on any save. Sonic Boom's "20 flat damage" is a flat 20 (`noDamageBonus`: no MOVE,
  no STAB). Left as they are: Doom Desire and Dream Seal (their damage comes later), Cyclone Charge and Magnitude
  (damage from a d6 / d100 table), Spite / Spiky Shield / Bide (no dice).

saveAbility, damageOnSave, fixedDC and noDamageBonus reach the client as move flags (routes_combat.py _list_move_categories);
baseDamageDice goes with the move itself (gamedata.moves).

    python migrate_effects_v104.py            # dry run
    python migrate_effects_v104.py --apply
"""
import json
import sys
from pathlib import Path

FILE = Path(__file__).with_name('DnD_moves_categorized_draft.json')


def main(apply):
    data = json.loads(FILE.read_text(encoding='utf-8'))
    moves = {m['name']: m for m in data['moves']}

    def tag(name, add=(), drop=()):
        cats = moves[name].setdefault('categories', [])
        for t in add:
            if t not in cats:
                cats.append(t)
        for t in drop:
            if t in cats:
                cats.remove(t)

    for name in ('Roar of Time', 'Spacial Rend', 'Abyssal Surge', 'Dark Void'):
        tag(name, add=['trigger_saving_throw'])
    for name in ('Cosmic Pulse', 'Magnetic Pulse'):
        tag(name, add=['multi_hit_aoe'])
    tag('Spike Protein', drop=['damage_vp'])
    moves['Spike Protein']['saveAbility'] = 'DEX'
    moves['Purgatory']['damageOnSave'] = 'full'
    moves['Release Spores']['fixedDC'] = 10
    for name, dice in (('Discharge', '2d8'), ('Energize', '2d8'), ('Shock Wave', '1d4'), ('Purgatory', '4d12'),
                       ('Echoing Screech', '2d6'), ('Hyper Voice', '2d8'), ('Self-Destruct', '4d12'), ('Snore', '1d8'),
                       ('Belch', '2d8'), ('Corrosive Mist', '3d10'), ('Snarl', '1d10'), ('Nuzzle', '1d6'), ('Round', '1d10'),
                       ('Soul Drain', '3d10'), ('Grudge', '3d10'), ('Venomous Embrace', '2d8'), ('Sonic Boom', '20')):
        assert dice in moves[name]['description'], name
        moves[name]['baseDamageDice'] = dice
    moves['Sonic Boom']['noDamageBonus'] = True

    for name in ('Roar of Time', 'Spacial Rend', 'Abyssal Surge', 'Dark Void', 'Cosmic Pulse', 'Magnetic Pulse',
                 'Spike Protein', 'Purgatory', 'Release Spores'):
        m = moves[name]
        print(name, m['categories'], {k: m[k] for k in ('saveAbility', 'damageOnSave', 'fixedDC') if k in m})
    print({n: m['baseDamageDice'] for n, m in moves.items() if m.get('baseDamageDice')})
    if apply:
        FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
        print('written')


if __name__ == '__main__':
    main('--apply' in sys.argv)
