"""Items in the shared battle (docs/item-effects-schema.md): which held items count, what they do while held (added to
the holder's ability effects -- abilities.indexed_effects) and what one does when it's used up. The battle side --
eating, the bag, prompts -- is in routes_combat.py ("Items").

The tags are the code's (docs/DnD_items.json); the DM's edited texts (Admin > Items) don't change them.
"""
from . import gamedata

# What "any (negative) status" means on an item (Lum Berry, Full Heal): the conditions an item can cure -- not being
# prone, grappled or restrained, nor a lowered stat.
CURABLE = {
    'burned', 'poisoned', 'frozen', 'paralyzed', 'asleep', 'confused', 'blinded', 'deafened', 'charmed', 'frightened',
    'flinched', 'slowed', 'stunned', 'petrified', 'exhaustion',
}

# Types a condition doesn't work on -- condition-rules.js's immuneTypes, for the conditions items give.
IMMUNE_TYPES = {'burned': {'fire'}, 'poisoned': {'poison', 'steel'}, 'frozen': {'ice'}}

GRANT_INDEX = 100  # an `item_effect` status's effects are numbered from here (held ones from 0)

_cache = (None, {})  # (the file's list, {lowercase name: item})


def _by_name():
    global _cache
    base = gamedata.read_file(gamedata.ITEMS_FILE).get('items') or []
    if _cache[0] is not base:
        _cache = (base, {i['name'].lower(): i for i in base if i.get('effects') or i.get('use')})
    return _cache[1]


def tagged(name):
    """The item with its battle tags, or None when the battle has nothing to do for it."""
    return _by_name().get(str(name or '').strip().lower())


def is_berry(name):
    return (tagged(name) or {}).get('category') == 'Berries'


def names_of(participant):
    """The held items by name -- `item` is a comma-separated list."""
    return [n.strip() for n in str((participant or {}).get('item') or '').split(',') if n.strip()]


def active_items(participant):
    """The tagged items it holds that work right now (none under Embargo, Magic Room, Klutz -- `itemsOff`)."""
    if not participant or participant.get('itemsOff'):
        return []
    return [i for i in map(tagged, names_of(participant)) if i]


def indexed_effects(participant):
    """[(item name, index, effect)] of the items held and of the ones whose effect is still going (`item_effect`)."""
    out = [(i['name'], n, e) for i in active_items(participant) for n, e in enumerate(i.get('effects') or [])]
    for s in (participant or {}).get('statuses') or []:
        if s.get('kind') == 'condition' and s.get('apply') == 'item_effect':
            i = tagged(s.get('value')) or {}
            grants = ((i.get('use') or {}).get('grants') or {}).get('effects') or []
            out += [(i['name'], GRANT_INDEX + n, e) for n, e in enumerate(grants)]
    return out


def client_items():
    """{item name: {effects, use, popsWhenHit, category, text}} for the app's half of the engine."""
    texts = {i['name'].lower(): i.get('effect') or i.get('description') or '' for i in gamedata.items()}
    return {i['name']: {**{k: i[k] for k in ('effects', 'use', 'popsWhenHit') if i.get(k)},
                        'category': i.get('category') or '', 'text': texts.get(key, i.get('effect') or '')}
            for key, i in _by_name().items()}


def description(name):
    return (tagged(name) or {}).get('effect') or ''


def remove_one(text, name):
    """The held-item list without one `name`, and whether it was there."""
    left = [n.strip() for n in str(text or '').split(',') if n.strip()]
    hit = next((n for n in left if n.lower() == str(name).lower()), None)
    if hit is None:
        return ', '.join(left), False
    left.remove(hit)
    return ', '.join(left), True


def condition_immune(participant, condition):
    """The item keeping this condition off (Antidote's round, Guard Spec, Flexim Berry), or None."""
    condition = str(condition or '').lower()
    for s in (participant or {}).get('statuses') or []:
        if s.get('kind') == 'condition' and s.get('apply') == 'condition_immunity':
            kept_off = str(s.get('value') or '')
            if condition in (CURABLE if kept_off == 'all' else {c.strip() for c in kept_off.split(',')}):
                return s.get('moveName') or 'an item'
    return None


def type_immune(participant, condition):
    types = {str((participant or {}).get(k) or '').lower() for k in ('type1', 'type2')}
    return bool(types & IMMUNE_TYPES.get(condition, set()))


def resist_item(participant, move_type):
    """A held berry that halves this type of hit (Occa, Shuca...), or None."""
    for i in active_items(participant):
        t = (i.get('use') or {}).get('trigger') or {}
        if t.get('type') == 'hit_by_type' and str(move_type or '').lower() in {x.lower() for x in t.get('moveTypes') or []}:
            return i
    return None
