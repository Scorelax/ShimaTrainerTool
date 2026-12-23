"""Held items and the bag (the user's call, 2026-12-23). An item given to a Pokemon out of its trainer's bag stays in the
inventory's count, marked "held by ..." there: the Pokemon's `itemsFromBag` names which of its held items those are. One
it came with (caught holding it, given by the DM, picked up in battle) isn't in the inventory until it's taken off it.

  given   in the bag and not held by another -> marked; else just held
  taken   marked -> only the mark goes; else it's added to the inventory
  used up marked -> one less in the inventory; else just gone
"""
from . import gamedata, owned, trainers
from .items import names_of, remove_one
from .jsutil import js_parse_int


def _key(name):
    return str(name or '').strip().lower()


def _names(text):
    return names_of({'item': text})


def bag_count(trainer, name):
    return sum(js_parse_int(i.get('quantity')) or 0 for k in ('inventory', 'customItems')
               for i in (trainer or {}).get(k) or [] if _key(i.get('name')) == _key(name))


def holders(conn, trainer_name, name, but=None):
    """The trainer's Pokemon holding one of the bag's `name` -- one entry each; `but` = a Pokemon's id to leave out."""
    return [p for pid, p in owned.all_owned(conn, trainer_name) if pid != but
            for n in p.get('itemsFromBag') or [] if _key(n) == _key(name)]


def free_count(conn, trainer, name):
    """How many of the item are in the bag and not held by a Pokemon."""
    return bag_count(trainer, name) - len(holders(conn, trainer.get('name'), name))


def _in_bag_list(trainer, name):
    return any(_key(i.get('name')) == _key(name) for i in trainer.get('inventory') or [])


def add_to_bag(trainer, name, quantity):
    """One more / less in the inventory -- among the trainer's own items when the item list doesn't have it."""
    listed = next((i['name'] for i in gamedata.items() if _key(i.get('name')) == _key(name)), None)
    trainers.add_item(trainer, listed or name, quantity, custom=not listed and not _in_bag_list(trainer, name))


def _unmark(pokemon, name):
    marks = list(pokemon.get('itemsFromBag') or [])
    hit = next((n for n in marks if _key(n) == _key(name)), None)
    if hit is not None:
        marks.remove(hit)
        pokemon['itemsFromBag'] = marks
    return hit is not None


def use_up(pokemon, trainer, name):
    """A held item gone for good (eaten in battle, used up). True when the bag had it too -- one less there now."""
    pokemon['heldItem'], had = remove_one(pokemon.get('heldItem'), name)
    if had and _unmark(pokemon, name) and trainer:
        add_to_bag(trainer, name, -1)
        return True
    return False


def change(conn, pid, pokemon, trainer, was, now, used=()):
    """Edit Pokemon's held items: from the list the page opened with (`was`) to the one it saved (`now`), onto what the
    Pokemon holds by now (a battle may have eaten one meanwhile). `used` = the removed ones that were used up. Returns
    whether the trainer's bag changed; saves nothing."""
    was, now, used = _names(was), _names(now), [_key(n) for n in used]
    added = list(now)
    removed = []
    for n in was:
        hit = next((a for a in added if _key(a) == _key(n)), None)
        added.remove(hit) if hit else removed.append(n)
    bag_changed = False
    for n in removed:
        if _key(n) in used:
            bag_changed = use_up(pokemon, trainer, n) or bag_changed
            continue
        pokemon['heldItem'], had = remove_one(pokemon.get('heldItem'), n)
        if not had:
            continue
        marked = _unmark(pokemon, n)
        # (marked, but taken out of the inventory by hand since: it goes back in too)
        if trainer and (not marked or bag_count(trainer, n) < len(holders(conn, trainer['name'], n, but=pid)) + 1):
            add_to_bag(trainer, n, 1)
            bag_changed = True
    for n in added:
        mine = sum(1 for m in pokemon.get('itemsFromBag') or [] if _key(m) == _key(n))
        if trainer and bag_count(trainer, n) - len(holders(conn, trainer['name'], n, but=pid)) - mine > 0:
            pokemon['itemsFromBag'] = [*(pokemon.get('itemsFromBag') or []), n]
        pokemon['heldItem'] = ', '.join([*_names(pokemon.get('heldItem')), n])
    return bag_changed


def link_existing(conn):
    """Once per Pokemon (those without `itemsFromBag`): what it holds that the bag also has is taken to be the bag's --
    until now an item given to a Pokemon simply stayed in the inventory, unmarked."""
    left = {}  # trainer -> their record
    for pid, p in owned.all_owned(conn):
        if 'itemsFromBag' in p:
            continue
        who = p.get('trainer') or ''
        if who not in left:
            left[who] = trainers.find(conn, who)[1] if who else None
        p['itemsFromBag'] = []
        for n in _names(p.get('heldItem')):
            if left[who] and bag_count(left[who], n) - len(holders(conn, who, n, but=pid)) - sum(
                    1 for m in p['itemsFromBag'] if _key(m) == _key(n)) > 0:
                p['itemsFromBag'].append(n)
        owned.save(conn, pid, p)
