"""Held items and the bag (the user's call, 2026-12-23): an item is in the inventory or held by a Pokemon, never both.

  given   one less in the inventory (one it doesn't have is just held: a find, the DM's gift)
  taken   into the inventory, also when it came with the Pokemon; so does a released Pokemon's
  used up gone
"""
from . import gamedata, owned, trainers
from .items import names_of, remove_one


def _key(name):
    return str(name or '').strip().lower()


def _names(text):
    return names_of({'item': text})


def _has(trainer, key, name):
    return any(_key(i.get('name')) == _key(name) for i in trainer.get(key) or [])


def add_to_bag(trainer, name):
    """One more in the inventory -- among the trainer's own items when the item list doesn't have it."""
    listed = next((i['name'] for i in gamedata.items() if _key(i.get('name')) == _key(name)), None)
    custom = not _has(trainer, 'inventory', name) and (not listed or _has(trainer, 'customItems', name))
    trainers.add_item(trainer, listed or name, 1, custom=custom)


def take_from_bag(trainer, name):
    """One less in the inventory; False when it isn't there."""
    for key in ('inventory', 'customItems'):
        if _has(trainer, key, name):
            trainers.add_item(trainer, name, -1, custom=key == 'customItems')
            return True
    return False


def change(pokemon, trainer, was, now, used=()):
    """Edit Pokemon's held items: from the list the page opened with (`was`) to the one it saved (`now`), onto what the
    Pokemon holds by now (a battle may have eaten one meanwhile). `used` = the removed ones that were used up. Returns
    whether the trainer's bag changed; saves nothing."""
    added, removed, used = _names(now), [], [_key(n) for n in used]
    for n in _names(was):
        hit = next((a for a in added if _key(a) == _key(n)), None)
        added.remove(hit) if hit else removed.append(n)
    bag_changed = False
    for n in removed:
        pokemon['heldItem'], had = remove_one(pokemon.get('heldItem'), n)
        if _key(n) in used:
            used.remove(_key(n))
        elif had and trainer:
            add_to_bag(trainer, n)
            bag_changed = True
    for n in added:
        if trainer and take_from_bag(trainer, n):
            bag_changed = True
        pokemon['heldItem'] = ', '.join([*_names(pokemon.get('heldItem')), n])
    return bag_changed


def all_to_bag(pokemon, trainer):
    """A released Pokemon's items go to the bag. Whether there were any."""
    names = _names(pokemon.get('heldItem'))
    for n in names:
        add_to_bag(trainer, n)
    return bool(names)


def marks_out_of_bag(conn):
    """Once: for part of 2026-12-23 a held item stayed in the inventory, marked by the Pokemon's `itemsFromBag`. Those
    leave the inventory, and the field goes."""
    for pid, p in owned.all_owned(conn):
        if 'itemsFromBag' not in p:
            continue
        marks = p.pop('itemsFromBag') or []
        tid, trainer = trainers.find(conn, p.get('trainer')) if marks else (None, None)
        if trainer:
            for n in marks:
                take_from_bag(trainer, n)
            trainers.save(conn, tid, trainer)
        owned.save(conn, pid, p)
