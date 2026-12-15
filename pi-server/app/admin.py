"""The DM console's Admin module (js/dm/admin.js -- the user's call, 2026-10-19): the DM adds and edits items and Pokedex
entries (species, with the abilities they name), uploads their pictures, and manages the loading-screen splashes.

What the DM writes goes to the data folder (gamedata.ITEMS_OVERLAY_FILE, species.OVERLAY_FILE /
species.ABILITY_OVERLAY_FILE), one record per name laid over the files in docs/ when they're read -- never into docs/
itself, which git keeps: an edit there on the Pi would block the next `git pull`. A record edited here wins over the
file's of the same name from then on.

Pictures go where the app already looks for them (media.py): an item's into ITEM_IMAGE_DIR named after the item ("Frost
Ball.png"), a species' still picture into POKEMON_IMAGE_DIR (<3-digit dex>-<name>.<ext>), its animated sprite into
SPRITE_DIR (<name>.mp4), each with a "-shiny" twin, its battle animation into BATTLE_ANIMATION_DIR (<name>.mp4), an
evolution video per Pokemon it evolves into into EVOLUTION_VIDEO_DIR (<name>_<evolved name>.mp4), and the splashes into
SPLASH_DIR (splash-<n>.<ext>).
"""
import base64
import json
import os
import re

from . import abilities as ability_data, gamedata, media, species as species_data
from .jsutil import js_parse_int

_PICTURE_TYPES = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif'}
_MAX_PICTURE_BYTES = 15 * 1024 * 1024
_MAX_VIDEO_BYTES = 80 * 1024 * 1024
_DATA_URL = re.compile(r'^data:([a-z]+/[a-z0-9+.-]+);base64,(.+)$', re.S)


def _write_json(path, data):
    """Written whole and then put in place, so a reader never sees half a file."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def _decode(data_url, types, max_bytes, what):
    """(bytes, extension) of an uploaded data: URL of one of `types` ({mime: extension})."""
    m = _DATA_URL.match(str(data_url or ''))
    if not m or m.group(1) not in types:
        raise ValueError(f"That isn't {what}")
    raw = base64.b64decode(m.group(2))
    if len(raw) > max_bytes:
        raise ValueError(f'That file is too big ({max_bytes // (1024 * 1024)} MB at most)')
    return raw, types[m.group(1)]


def _replace_file(folder, stem, ext, raw, exts):
    """Saves `raw` as <stem><ext> in `folder`, removing the same picture in any other format first (otherwise the old one
    could still be the one found -- media.py picks the best format of a name)."""
    os.makedirs(folder, exist_ok=True)
    for filename in os.listdir(folder):
        s, e = os.path.splitext(filename)
        if s.lower() == stem.lower() and e.lower().lstrip('.') in exts and e.lower() != ext:
            os.remove(os.path.join(folder, filename))
    with open(os.path.join(folder, stem + ext), 'wb') as f:
        f.write(raw)
    os.utime(folder)  # the folder's time moves even when a file of the same name was overwritten: the devices' data
    # version follows it (main.py), so they fetch the picture's new address


def _text(v):
    return str(v if v is not None else '').strip()


def _num(v):
    """A whole number, or None for an empty field."""
    return js_parse_int(v) if _text(v) else None


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------

def item_list():
    """Every item as the app has it, with its picture (or None) and whether the DM added / edited it here."""
    edited = set(species_data.read_overlay(gamedata.ITEMS_OVERLAY_FILE))
    return [{**i, 'image': media.item_image_url(i['name']), 'edited': i['name'].lower() in edited}
            for i in gamedata.items()]


def save_item(item, is_new=False):
    """An item added (`is_new`) or edited: {name, category, price, description, effect}. A new one needs a name no item
    has; an edited one keeps its name (the trainers' inventories know it by name). Price: a number, or a text such as
    "Not sold", or nothing."""
    if not isinstance(item, dict):
        raise ValueError('Not an item')
    name = _text(item.get('name'))
    if not name:
        raise ValueError('The item needs a name')
    existing = next((i for i in gamedata.items() if i['name'].lower() == name.lower()), None)
    if is_new and existing:
        raise ValueError(f'There is already an item called {existing["name"]}')
    if not is_new and not existing:
        raise ValueError(f'No item called {name}')
    price = _text(item.get('price'))
    record = {
        'name': existing['name'] if existing else name,
        'category': _text(item.get('category')) or 'Misc',
        'price': (int(price) if re.fullmatch(r'\d+', price) else price) if price else None,
        'description': _text(item.get('description')),
        'effect': _text(item.get('effect')),
    }
    overlay = dict(species_data.read_overlay(gamedata.ITEMS_OVERLAY_FILE))
    overlay[record['name'].lower()] = record
    _write_json(gamedata.ITEMS_OVERLAY_FILE, overlay)
    return {**record, 'image': media.item_image_url(record['name']), 'edited': True}


def save_item_image(name, data_url):
    """An item's picture, saved as "<Item Name>.<ext>" in the item pictures folder."""
    item = next((i for i in gamedata.items() if i['name'].lower() == _text(name).lower()), None)
    if not item:
        raise ValueError(f'No item called {name} -- save the item first')
    raw, ext = _decode(data_url, _PICTURE_TYPES, _MAX_PICTURE_BYTES, 'a picture (JPG, PNG, WebP or GIF)')
    stem = media.item_file_stem(item['name'])
    if not stem:
        raise ValueError("That item's name can't be a file name")
    _replace_file(media.ITEM_IMAGE_DIR, stem, ext, raw, media.ITEM_IMAGE_EXTS)
    return {'image': media.item_image_url(item['name'])}


# ---------------------------------------------------------------------------
# Pokedex entries (species) and their abilities
# ---------------------------------------------------------------------------

def _species_view(sp):
    """A species as the form (and the export) has it: the whole object, without what's worked out."""
    out = {k: v for k, v in sp.items() if k != 'evolvesFrom'}  # evolvesFrom is worked out, never kept
    out.setdefault('damageTier', None)  # (there to fill in -- the file's entries have none)
    # every evolution with its criteria -- read from the text for one written before they existed
    out['evolvesInto'] = [{**e, 'criteria': species_data.evolution_criteria(e)} for e in sp.get('evolvesInto') or []]
    return out


def species_record(name):
    """One species exactly as it's kept (the whole object, species.py's shape), its pictures, and whether it was added /
    edited here."""
    sp = species_data.require(name)
    out = _species_view(sp)
    edited = sp['name'].lower() in species_data.read_overlay(species_data.OVERLAY_FILE)
    return {'species': out, 'edited': edited, 'pictures': species_pictures(sp),
            'abilityDescriptions': {a['name']: a['description'] for a in species_data.abilities(sp)},
            'abilityNames': species_data.ability_names()}


def _shiny_only(url):
    """media.py's shiny lookups fall back to the regular picture -- here only a real shiny one counts."""
    return url if url and '-shiny' in url else ''


def species_pictures(sp):
    name, dex = sp['name'], sp.get('dexNumber')
    return {
        'still': media.local_pokemon_image_url(name, dex) or '',
        'stillShiny': _shiny_only(media.local_pokemon_image_url(name, dex, shiny=True)),
        'animated': media.local_sprite_url(name) or '',
        'animatedShiny': _shiny_only(media.local_sprite_url(name, shiny=True)),
        'battle': media.local_battle_animation_url(name) or '',
        # one per Pokemon it evolves into (the user's call, 2026-12-01)
        'evolutions': [{'to': to, 'url': media.local_evolution_video_url(name, to) or ''} for to in _evolution_targets(sp)],
    }


def _evolution_targets(sp):
    """The names of the Pokemon this one evolves into, as its entry has them (no repeats)."""
    out = []
    for e in sp.get('evolvesInto') or []:
        to = _text(e.get('species')) if isinstance(e, dict) else ''
        if to and to.lower() not in (t.lower() for t in out):
            out.append(to)
    return out


def _write_video(folder, filename, raw):
    """An uploaded MP4 put in place whole (a player fetching it meanwhile never gets half a file)."""
    os.makedirs(folder, exist_ok=True)
    tmp = os.path.join(folder, filename + '.uploading')
    with open(tmp, 'wb') as f:
        f.write(raw)
    os.replace(tmp, os.path.join(folder, filename))
    os.utime(folder)


def _names(v):
    return [n for n in (_text(x) for x in (v if isinstance(v, list) else str(v or '').split(','))) if n]


def save_species(sp, is_new=False, ability_descriptions=None):
    """A species added (`is_new`) or edited, in species.py's shape. A new one needs a name and a dex number no species
    has; an edited one keeps its name (the players' Pokemon and the Pokedex settings know it by name).
    `ability_descriptions`: {ability: description} for abilities the game doesn't know yet (or a changed description)."""
    if not isinstance(sp, dict):
        raise ValueError('Not a Pokedex entry')
    name = _text(sp.get('name'))
    if not name:
        raise ValueError('The Pokémon needs a name')
    existing = species_data.get(name)
    if is_new and existing:
        raise ValueError(f'There is already a Pokémon called {existing["name"]}')
    if not is_new and not existing:
        raise ValueError(f'No Pokémon called {name}')
    record = _species_record_of(sp, existing)
    dex = record['dexNumber']
    clash = next((s for s in species_data.all_species() if s.get('dexNumber') == dex
                  and s['name'].lower() != name.lower()), None)
    if clash:
        raise ValueError(f'#{dex} is {clash["name"]} already')
    descriptions = {_text(k): _text(v) for k, v in (ability_descriptions or {}).items() if _text(k) and _text(v)}
    if descriptions:
        abilities = dict(species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE))
        for ability, text in descriptions.items():
            if species_data.ability_description(ability) != _norm(text):
                _lay_ability(abilities, ability, text)
        _write_json(species_data.ABILITY_OVERLAY_FILE, abilities)
    overlay = dict(species_data.read_overlay(species_data.OVERLAY_FILE))
    overlay[record['name'].lower()] = record
    _write_json(species_data.OVERLAY_FILE, overlay)
    return species_record(record['name'])


def _species_record_of(sp, existing):
    """The record kept for `sp` (species.py's shape, every field in its form) -- `existing`: the species of that name, or
    None for a new one. The checks of one entry on its own (a dex number another species has is the caller's)."""
    name = _text(sp.get('name'))
    if not name:
        raise ValueError('The Pokémon needs a name')
    dex = _num(sp.get('dexNumber'))
    if dex is None or dex < 1:
        raise ValueError('The Pokémon needs a dex number')
    types = sp.get('types') or {}
    if not _text(types.get('primary')):
        raise ValueError('The Pokémon needs a primary type')
    group = lambda key, fields, conv: {f: conv((sp.get(key) or {}).get(f)) for f in fields}
    evolutions = []
    for e in sp.get('evolvesInto') or []:
        target = _text((e or {}).get('species'))
        if not target:
            continue
        criteria = []
        for c in species_data.evolution_criteria(e):
            t, v = c['type'], _text(c.get('value'))
            if t == 'level':
                v = js_parse_int(v)
                if not v or not 1 <= v <= 100:
                    raise ValueError(f'{target}: the level has to be a number')
            elif t == 'time' and v.lower() not in species_data.TIMES_OF_DAY:
                raise ValueError(f'{target}: the time of day is one of {", ".join(species_data.TIMES_OF_DAY)}')
            criteria.append({'type': t, 'value': v.lower() if t == 'time' else v})
        lines = [species_data.criterion_label(c) for c in criteria]
        only_level = len(criteria) == 1 and criteria[0]['type'] == 'level'
        evolutions.append({'species': target, 'requirement': ', '.join(lines) or None, 'criteria': criteria,
                           **({'level': criteria[0]['value']} if only_level else {})})
    return {
        'dexNumber': dex, 'name': existing['name'] if existing else name,
        'classification': _text(sp.get('classification')), 'description': _text(sp.get('description')),
        'types': {'primary': _text(types.get('primary')), 'secondary': _text(types.get('secondary')) or None},
        'size': _text(sp.get('size')), 'rarity': _text(sp.get('rarity')), 'habitat': _text(sp.get('habitat')),
        'behavior': _text(sp.get('behavior')), 'active': _text(sp.get('active')),
        'evolvesInto': evolutions,
        'abilities': group('abilities', species_data.ABILITY_SLOTS, lambda v: _text(v) or None),
        'encounter': group('encounter', ('minimumLevel', 'catchDifficulty'), _num),
        'combat': group('combat', ('ac', 'hitDie', 'baseHP', 'vitalityDie', 'baseVP'), _num),
        'baseStats': group('baseStats', species_data.STATS, _num),
        'savingThrows': _names(sp.get('savingThrows')), 'skills': _names(sp.get('skills')),
        'moves': {str(lvl): _names((sp.get('moves') or {}).get(str(lvl))) for lvl in species_data.MOVE_LEVELS},
        'damageTier': _damage_tier(sp.get('damageTier')),
        'movement': group('movement', species_data.MOVEMENT, lambda v: _num(v) or 0),
        'senses': group('senses', species_data.SENSES, lambda v: _text(v) or None),
    }


def _damage_tier(v):
    """A species' damage tier (the user's call, 2026-12-10: which of a move's tier dice it does -- see _tier_dice):
    1 to 5, or None while the DM hasn't given it one. The DM's only -- the players' species lists leave it out."""
    tier = _num(v)
    if tier is None:
        return None
    if tier not in DAMAGE_TIERS:
        raise ValueError(f'The damage tier is 1 to {DAMAGE_TIERS[-1]}')
    return tier


def save_pokemon_picture(name, kind, data_url, shiny=False, to=None):
    """A species' still picture (`kind` 'still': JPG / PNG / WebP, into the Pokemon pictures folder as
    <3-digit dex>-<name>), animated sprite ('animated': MP4, into the sprites folder as <name>.mp4), battle animation
    ('battle': MP4, into the battle animations folder as <name>.mp4) or evolution video ('evolution': MP4, into the
    evolution videos folder as <name>_<to>.mp4 -- `to` one of the Pokemon its entry evolves into) -- replacing the one
    it had. `shiny`: its shiny version (the "-shiny" twin; still and animated only)."""
    sp = species_data.require(name)
    suffix = '-shiny' if shiny else ''
    base = media._sanitize_species_name(sp['name'])
    if kind == 'animated':
        raw, ext = _decode(data_url, {'video/mp4': '.mp4'}, _MAX_VIDEO_BYTES, 'an MP4 video')
        _write_video(media.SPRITE_DIR, f'{base}{suffix}{ext}', raw)
    elif kind == 'battle':
        raw, ext = _decode(data_url, {'video/mp4': '.mp4'}, _MAX_VIDEO_BYTES, 'an MP4 video')
        _write_video(media.BATTLE_ANIMATION_DIR, f'{base}{ext}', raw)
    elif kind == 'evolution':
        target = next((t for t in _evolution_targets(sp) if t.lower() == _text(to).lower()), None)
        if not target:
            raise ValueError(f"{sp['name']} doesn't evolve into {_text(to) or 'that'} -- add the evolution and save first")
        raw, ext = _decode(data_url, {'video/mp4': '.mp4'}, _MAX_VIDEO_BYTES, 'an MP4 video')
        _write_video(media.EVOLUTION_VIDEO_DIR, f'{base}_{media._sanitize_species_name(target)}{ext}', raw)
    elif kind == 'still':
        types = {k: v for k, v in _PICTURE_TYPES.items() if k != 'image/gif'}
        raw, ext = _decode(data_url, types, _MAX_PICTURE_BYTES, 'a picture (JPG, PNG or WebP)')
        stem = f'{str(sp.get("dexNumber")).zfill(3)}-{base}{suffix}'
        # also a picture of it under another number (the folder's naming is "<dex>-<name>", found by name too)
        folder = media.POKEMON_IMAGE_DIR
        if os.path.isdir(folder):
            for filename in os.listdir(folder):
                s, e = os.path.splitext(filename)
                if re.sub(r'^\d+-', '', s.lower()) == base + suffix and s.lower() != stem.lower() \
                        and e.lower().lstrip('.') in media._POKEMON_IMAGE_EXTS:
                    os.remove(os.path.join(folder, filename))
        _replace_file(folder, stem, ext, raw, media._POKEMON_IMAGE_EXTS)
    else:
        raise ValueError("kind must be 'still', 'animated', 'battle' or 'evolution'")
    return species_pictures(sp)


# ---------------------------------------------------------------------------
# The loading-screen splashes
# ---------------------------------------------------------------------------

SPLASH_NAME = re.compile(r'^splash-(\d+)\.(png|jpe?g|webp)$', re.I)  # the random ones (routes_gamedata.splash_list)
SESSION_SPLASH = 'session.png'  # shown instead of them while it's there -- js/utils/splash.js asks for exactly this name


def splashes():
    """[{file, url, session}] -- the random splashes in number order, then session.png when it's there."""
    folder = media.SPLASH_DIR
    names = os.listdir(folder) if os.path.isdir(folder) else []
    out = sorted((n for n in names if SPLASH_NAME.match(n)), key=lambda n: int(SPLASH_NAME.match(n).group(1)))
    out += [n for n in names if n == SESSION_SPLASH]
    return [{'file': n, 'url': media._versioned_url(folder, media.SPLASH_URL_PREFIX, n), 'session': n.lower().startswith('session')}
            for n in out]


def save_splash(data_url, replace=None):
    """A splash uploaded: as the next splash-<n>, or in place of `replace` (one of splashes()' files)."""
    raw, ext = _decode(data_url, {k: v for k, v in _PICTURE_TYPES.items() if k != 'image/gif'}, _MAX_PICTURE_BYTES,
                       'a picture (JPG, PNG or WebP)')
    folder = media.SPLASH_DIR
    os.makedirs(folder, exist_ok=True)
    if replace:
        current = next((s for s in splashes() if s['file'] == replace), None)
        if not current:
            raise ValueError('No such splash')
        stem = os.path.splitext(current['file'])[0]
        if current['session'] and ext != '.png':
            raise ValueError('The session splash has to be a PNG')
        os.remove(os.path.join(folder, current['file']))
    else:
        numbers = [int(SPLASH_NAME.match(s['file']).group(1)) for s in splashes() if not s['session']]
        stem = f'splash-{max(numbers, default=0) + 1}'
    with open(os.path.join(folder, stem + ext), 'wb') as f:
        f.write(raw)
    return splashes()


def delete_splash(file):
    current = next((s for s in splashes() if s['file'] == file), None)
    if not current:
        raise ValueError('No such splash')
    os.remove(os.path.join(media.SPLASH_DIR, current['file']))
    return splashes()


# ---------------------------------------------------------------------------
# The battle logs (every battle's own file -- routes_combat._append_log_file -- PvE, PvP and adventures alike)
# ---------------------------------------------------------------------------

_LOG_NAME = re.compile(r'^[\w.-]+\.jsonl$')


def _read_log(filename):
    from .routes_combat import BATTLE_LOG_DIR
    entries = []
    try:
        with open(os.path.join(BATTLE_LOG_DIR, filename), encoding='utf-8') as f:
            for line in f:
                try:
                    entries.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        pass
    return entries


# The DM's own names for the battles (the user's call, 2026-10-20): {file: name}, beside the logs. A battle without one
# is named on screen after its players, with the date and time.
_LOG_NAMES = 'names.json'


def _log_names():
    from .routes_combat import BATTLE_LOG_DIR
    try:
        with open(os.path.join(BATTLE_LOG_DIR, _LOG_NAMES), encoding='utf-8') as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def battle_logs(trainer_names=()):
    """[{file, kind, started, ended, rounds, entries, who, players, name, caught}] -- every battle on the Pi, newest first.
    `who`: the creatures that joined; `players`: the players' trainers in it (a join's owner -- or, in a log from before
    joins said whose they were, a name in `trainer_names`); `name`: the DM's name for it (None: not named); `ended`: when
    it ended (None for one still running or cut off)."""
    from .routes_combat import BATTLE_LOG_DIR, DM_OWNER
    names = sorted((n for n in os.listdir(BATTLE_LOG_DIR) if _LOG_NAME.match(n)), reverse=True) if os.path.isdir(BATTLE_LOG_DIR) else []
    known = {str(t).lower(): t for t in trainer_names}
    titles = _log_names()
    out = []
    for name in names:
        entries = _read_log(name)
        kind = name.rsplit('-', 1)[-1].split('.')[0] if '-' in name else ''
        who, players = [], []
        for e in entries:
            if e.get('type') != 'join' or not e.get('actorName'):
                continue
            if e['actorName'] not in who:
                who.append(e['actorName'])
            if 'actorOwner' in e:
                owner = e.get('actorOwner') or ''
                player = owner if owner and owner != DM_OWNER else None
            else:
                player = known.get(str(e['actorName']).lower())
            if player and player not in players:
                players.append(player)
        out.append({
            'file': name, 'kind': kind,
            'started': entries[0].get('ts') if entries else None,
            'ended': next((e.get('ts') for e in reversed(entries) if e.get('type') == 'session-end'), None),
            'rounds': max((js_parse_int(e.get('round')) or 0 for e in entries), default=0),
            'entries': len(entries), 'who': who, 'players': players,
            'name': titles.get(name) or None,
            'caught': sum(1 for e in entries if e.get('type') == 'capture'),
        })
    return out


def rename_battle_log(filename, name):
    """The DM's name for one battle (empty: back to the one made from its players and date)."""
    from .routes_combat import BATTLE_LOG_DIR
    if not _LOG_NAME.match(str(filename or '')) or not os.path.isfile(os.path.join(BATTLE_LOG_DIR, filename)):
        raise ValueError('No such battle log')
    titles = _log_names()
    name = str(name or '').strip()[:120]
    if name:
        titles[filename] = name
    else:
        titles.pop(filename, None)
    path = os.path.join(BATTLE_LOG_DIR, _LOG_NAMES)
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(titles, f, ensure_ascii=False, indent=1)
    os.replace(path + '.tmp', path)
    return name or None


def battle_log(filename):
    """One battle's log, every line (the DM-only ones too): [{round, ts, type, text, actorName, targetName, hidden...}]."""
    if not _LOG_NAME.match(str(filename or '')):
        raise ValueError('No such battle log')
    return _read_log(filename)


# ---------------------------------------------------------------------------
# Moves (the user's call, 2026-10-25: the Admin module's Moves tab)
# ---------------------------------------------------------------------------

# What the DM can change on a move -- what the overlay keeps (gamedata.MOVES_OVERLAY_FILE); its effects and categories
# stay the file's
_MOVE_FIELDS = ('name', 'type', 'action', 'range', 'duration', 'reaction', 'moveStat', 'vpCost', 'description', 'scaling',
                'attackRoll', 'tierDice')
# What the battle's automation reads from a move's text: changed (other than its dice), the move wants a new look --
# its effects may no longer say what it does. The dice, the VP cost, the type and the move stat are read as they are
# (and the damage tiers' dice -- dice too).
_REVIEWED = ('description', 'scaling', 'action', 'range', 'duration', 'attackRoll')
_TIER = re.compile(r'\d+d\d+\s+at\s+level\s+\d+', re.I)

# Damage tiers (the user's call, 2026-12-10): every Pokemon gets a tier (its Pokedex entry's `damageTier`, the DM's), and a
# move does the dice of the user's tier at its level. On a move as `tierDice`: {tier: {level: dice}} -- tiers "1"-"5", the
# levels its own (level 1, then the ones its higher levels' text names: 5, 10 and 17 for most). Kept sparse: a level with
# no dice yet isn't there, and the move's own dice (its text's) stand in for it. Not used by the battle yet.
DAMAGE_TIERS = (1, 2, 3, 4, 5)
_TIER_KEY = re.compile(r'^(?:tier\s*)?(\d+)$', re.I)
_LEVEL_KEY = re.compile(r'^(?:level\s*|lvl\s*)?(\d+)$', re.I)


def _tier_dice(v):
    """A move's tier dice, checked and tidied: {tier: {level: dice}} with only the dice given, in order ({} for none).
    Takes the export's shape -- empty "" for a level not set -- and "tier 3" / "level 5" as keys too."""
    if v in (None, ''):
        return {}
    if not isinstance(v, dict):
        raise ValueError('The damage tiers ("tierDice") are {tier: {level: dice}}')
    out = {}
    for tier_key, levels in v.items():
        m = _TIER_KEY.match(_text(tier_key))
        tier = int(m.group(1)) if m else None
        if tier not in DAMAGE_TIERS:
            raise ValueError(f'"{tier_key}" isn\'t a damage tier -- they are 1 to {DAMAGE_TIERS[-1]}')
        if levels in (None, ''):
            continue
        if not isinstance(levels, dict):
            raise ValueError(f'Tier {tier}\'s dice are {{level: dice}}')
        for level_key, dice in levels.items():
            m = _LEVEL_KEY.match(_text(level_key))
            level = int(m.group(1)) if m else None
            if level is None or not 1 <= level <= 20:
                raise ValueError(f'Tier {tier}: "{level_key}" isn\'t a level from 1 to 20')
            dice = re.sub(r'\s+', '', _text(dice)).lower()
            if not dice:
                continue
            if not re.fullmatch(r'\d+d\d+', dice):
                raise ValueError(f'Tier {tier}, level {level}: "{dice}" isn\'t dice like 3d8')
            out.setdefault(tier, {})[level] = dice
    return {str(t): {str(lv): out[t][lv] for lv in sorted(out[t])} for t in sorted(out)}


def _tier_levels(m):
    """The levels a move's tier dice go by: level 1 and its higher levels' (when its description has dice), and any
    level its tier dice already have."""
    levels = set()
    if re.search(r'\d+d\d+', _text(m.get('description'))):
        levels.add(1)
        levels.update(int(x) for x in re.findall(r'\d+d\d+\s+at\s+level\s+(\d+)', _text(m.get('scaling')), re.I))
    for dice in (m.get('tierDice') or {}).values():
        levels.update(int(lv) for lv in dice)
    return sorted(lv for lv in levels if 1 <= lv <= 20)


def _same_but_dice(a, b, field):
    """Whether two texts of a move say the same thing but for their dice (the description's "2d8", the higher levels'
    "3d8 at level 5, 4d8 at level 10, and 6d8 at level 17" -- however many levels)."""
    def norm(s):
        s = _TIER.sub('#', str(s or '')) if field == 'scaling' else str(s or '')
        s = re.sub(r'\d+d\d+', '#', s)
        s = re.sub(r'#(?:\s*,?\s*(?:and\s+)?#)+', '#', s)
        return re.sub(r'\s+', ' ', s).strip().rstrip('.')
    return norm(a) == norm(b)


def _duration(raw):
    """A duration's text as the move file keeps it -- {raw, rounds, concentration, varies} (the same reading as
    docs/categorize_moves_draft.js's parseDuration)."""
    s = _text(raw)
    concentration = bool(re.search(r'concentration', s, re.I))
    base = re.sub(r',?\s*concentration', '', s, flags=re.I).strip()
    rounds, varies = None, False
    if re.fullmatch(r'instantaneous', base, re.I):
        rounds = 0
    elif re.fullmatch(r'varies', base, re.I):
        varies = True
    else:
        m = re.fullmatch(r'(\d+)(?:-(\d+))?\s*(round|turn|minute|hour|day)s?', base, re.I)
        d = re.fullmatch(r'(\d+)d(\d+)\s*(round|turn|minute|hour|day)s?', base, re.I)
        if d:
            rounds = {'dice': f'{d.group(1)}d{d.group(2)}', 'unit': d.group(3).lower()}
        elif m:
            rounds = int(m.group(1)) * {'round': 1, 'turn': 1, 'minute': 10, 'hour': 600, 'day': 14400}[m.group(3).lower()]
        else:
            rounds = {'raw': base}
    return {'raw': s, 'rounds': rounds, 'concentration': concentration, 'varies': varies}


def _move_entry(m, overlay):
    patch = overlay.get(m['name'].lower()) or {}
    return {
        **{k: m.get(k) for k in _MOVE_FIELDS},
        'duration': (m.get('duration') or {}).get('raw', '') if isinstance(m.get('duration'), dict) else _text(m.get('duration')),
        'tierDice': m.get('tierDice') or {},
        'tierLevels': _tier_levels(m),
        'categories': m.get('categories') or [],
        'effects': len(m.get('effects') or []),
        'added': bool(patch.get('added')),
        'edited': any(k in patch for k in _MOVE_FIELDS if k != 'name'),
        'review': patch.get('review'),
    }


def move_list():
    """Every move as the app has it, for the Admin module: its fields (duration as its text), its categories and how many
    effects it has (read only here), whether the DM added or changed it, and its `review` mark ({why: [field, ...] --
    'new' for an added move --, at}) while it waits for a new look."""
    overlay = species_data.read_overlay(gamedata.MOVES_OVERLAY_FILE)
    return [_move_entry(m, overlay) for m in gamedata.move_records()]


def save_move(move, is_new=False):
    """A move added (`is_new`) or edited: {name, type, action, range, duration (its text), moveStat, vpCost, description,
    scaling, attackRoll}. A new one needs a name no move has; an edited one keeps its name (the Pokemon know their moves
    by name). Marked for a new look when it's new, or when what the automation reads changed (_REVIEWED) -- a mark
    already there stays, with this change's reasons added."""
    if not isinstance(move, dict):
        raise ValueError('Not a move')
    name = re.sub(r'\s+', ' ', _text(move.get('name')))
    if not name:
        raise ValueError('The move needs a name')
    records = gamedata.move_records()
    current = next((m for m in records if m['name'].lower() == name.lower()), None)
    if is_new and current:
        raise ValueError(f'There is already a move called {current["name"]}')
    if not is_new and not current:
        raise ValueError(f'No move called {name}')
    base = next((m for m in gamedata.read_file(gamedata.MOVES_FILE).get('moves') or [] if m['name'].lower() == name.lower()), None)
    overlay = dict(species_data.read_overlay(gamedata.MOVES_OVERLAY_FILE))
    key = _lay_move(overlay, _move_wanted(move, current), current, base)
    _write_json(gamedata.MOVES_OVERLAY_FILE, overlay)
    return next(_move_entry(m, overlay) for m in gamedata.move_records() if m['name'].lower() == key)


def _move_wanted(move, current):
    """What a move is to be from the fields given (save_move's), checked -- `current`: the move of that name, or None for
    a new one."""
    name = re.sub(r'\s+', ' ', _text(move.get('name')))
    before = current or gamedata.NEW_MOVE
    action = _text(move.get('action')) or '1 action'
    wanted = {
        'name': current['name'] if current else name,
        'type': _text(move.get('type')) or 'Normal',
        'action': action,
        'range': _text(move.get('range')),
        # a reaction by its action -- worked out again only when that changes (Powder's "1 action/ reaction" isn't one)
        'reaction': before.get('reaction', False) if action == before.get('action') else bool(re.search(r'\breaction\b', action, re.I)),
        'moveStat': _text(move.get('moveStat')) or 'None',
        'vpCost': _text(move.get('vpCost')),
        'description': _text(move.get('description')),
        'scaling': _text(move.get('scaling')),
        'attackRoll': bool(move.get('attackRoll')),
        # (left out: as they are)
        'tierDice': _tier_dice(move['tierDice']) if 'tierDice' in move else before.get('tierDice') or {},
    }
    raw_duration = _text(move.get('duration')) or 'Instantaneous'
    old_duration = before.get('duration') if isinstance(before.get('duration'), dict) else {}
    # (an unchanged duration keeps the file's reading of it -- the same text reads the same, but the file may say more)
    wanted['duration'] = old_duration if old_duration.get('raw', '') == raw_duration else _duration(raw_duration)
    if not wanted['description']:
        raise ValueError('The move needs a description')
    return wanted


def _lay_move(overlay, wanted, current, base):
    """`wanted` (_move_wanted) laid into the moves' overlay ({key: patch}, changed in place) -- only what differs from the
    file's move, marked for a new look when it's new or what the automation reads changed. -> its key."""
    before = current or gamedata.NEW_MOVE
    # why it wants a new look now
    if not current:
        why = ['new']
    else:
        why = []
        raw = lambda v: ((v or {}).get('raw', '') if isinstance(v, dict) else v)  # (a duration: its text)

        def differs(k, old, new):
            if k in ('description', 'scaling'):
                return not _same_but_dice(old, new, k)
            if k == 'attackRoll':
                return bool(old) != bool(new)
            return (raw(old) or '') != (raw(new) or '')
        for k in _REVIEWED:
            # (put back as the file has it: what the automation was made for -- nothing to look at)
            if differs(k, before.get(k), wanted[k]) and (base is None or differs(k, base.get(k), wanted[k])):
                why.append(k)

    key = wanted['name'].lower()
    old_patch = overlay.get(key) or {}
    # only what differs from the file's move (an added one: all of it)
    # (the file's moves have no tier dice: none is the same as theirs)
    file_value = lambda k: (base.get(k) or {}) if k == 'tierDice' else base.get(k)
    patch = {k: v for k, v in wanted.items() if base is None or k == 'name' or file_value(k) != v}
    if base is None:
        patch['added'] = True
    review = old_patch.get('review')
    if why:
        reasons = list(dict.fromkeys((review or {}).get('why', []) + why))
        review = {'why': reasons, 'at': _now()}
    if review:
        patch['review'] = review
    if len(patch) == 1 and base is not None:
        overlay.pop(key, None)  # back to exactly the file's
    else:
        overlay[key] = patch
    return key


def move_checked(name):
    """A move's `review` mark taken off -- the DM has looked it over (its automation is right)."""
    overlay = dict(species_data.read_overlay(gamedata.MOVES_OVERLAY_FILE))
    key = _text(name).lower()
    patch = dict(overlay.get(key) or {})
    if not patch.get('review'):
        raise ValueError(f'{name} isn\'t waiting for a look')
    patch.pop('review')
    if set(patch) <= {'name'}:
        overlay.pop(key)
    else:
        overlay[key] = patch
    _write_json(gamedata.MOVES_OVERLAY_FILE, overlay)
    return next(_move_entry(m, overlay) for m in gamedata.move_records() if m['name'].lower() == key)


# ---------------------------------------------------------------------------
# Abilities (the user's call, 2026-12-15: the Admin module's Abilities tab, between Items and Status conditions)
# ---------------------------------------------------------------------------
# An ability's automation (its `effects`) is the code's, in docs/DnD_abilities.json; what the DM changes is its text --
# its description, kept in species.ABILITY_OVERLAY_FILE ({lowercase name: {name, description, added, review}}), which
# the app reads over the file's (species.ability_description, abilities.description). A new ability, or one whose
# description changed, is marked `review` ({why: ['new' | 'description'], at}) -- its automation may no longer do what
# it says -- until the DM marks it checked, as a move is. An ability keeps its name: the Pokedex entries name it.

def _norm(v):
    return re.sub(r'\s+', ' ', _text(v))


def _ability_holders():
    """{lowercase ability: [{name, slot}]} -- the Pokedex entries that name each ability (the DM's own entries too)."""
    out = {}
    for s in species_data.all_species():
        for slot in species_data.ABILITY_SLOTS:
            n = _text((s.get('abilities') or {}).get(slot))
            if n:
                out.setdefault(n.lower(), []).append({'name': s['name'], 'slot': slot, 'ability': n})
    return out


def _ability_entry(key, base, patch, holders):
    """An ability as the tab shows it. `base`: the file's record (None for the DM's own), `patch`: the overlay's."""
    patch = patch if isinstance(patch, dict) else {}
    named = holders.get(key) or []
    # (one only a Pokedex entry names: its name as the entry writes it)
    name = (base or {}).get('name') or patch.get('name') or (named[0]['ability'] if named else key)
    file_desc = _norm((base or {}).get('description'))
    desc = _norm(patch.get('description')) or file_desc
    categories = (base or {}).get('categories') or []
    return {
        'name': name,
        'description': desc,
        'pokemon': [{'name': h['name'], 'slot': h['slot']} for h in named],
        'effects': (base or {}).get('effects') or [],
        'manual': 'unknown' in categories,
        'question': ((base or {}).get('review') or {}).get('question') or '',
        'added': base is None and bool(patch.get('name')),
        'edited': base is not None and bool(patch.get('description')) and desc != file_desc,
        'review': patch.get('review'),
    }


def ability_list():
    """Every ability the game knows -- the file's, the DM's own, and any a Pokedex entry names without a description --
    for the Admin module: its description, the Pokemon that have it, its effects (the code's, read only here), whether
    the DM added or changed it, the question it waits on (the file's `review`), and its `review` mark."""
    base = ability_data.file_records()
    overlay = {k: v for k, v in species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE).items()
               if isinstance(v, dict) and v.get('name')}
    holders = _ability_holders()
    keys = list(dict.fromkeys([*base, *overlay, *holders]))
    return sorted((_ability_entry(k, base.get(k), overlay.get(k), holders) for k in keys), key=lambda a: a['name'].lower())


def _lay_ability(overlay, name, description):
    """An ability's description laid into the abilities' overlay ({key: record}, changed in place) -- marked for a new
    look when the ability is new or its description says something else than before. -> its key."""
    key = _norm(name).lower()
    base = ability_data.file_records().get(key)
    old = overlay.get(key) if isinstance(overlay.get(key), dict) else {}
    known = base is not None or bool(old) or key in _ability_holders()
    before = _norm(old.get('description')) or _norm((base or {}).get('description'))
    description = _text(description)
    if not known:
        why = ['new']
    elif _norm(description) != before and (base is None or _norm(description) != _norm(base.get('description'))):
        why = ['description']
    else:
        why = []
    record = {'name': (base or {}).get('name') or old.get('name') or _norm(name), 'description': description}
    if base is None:
        record['added'] = True
    review = old.get('review')
    if why:
        review = {'why': list(dict.fromkeys((review or {}).get('why', []) + why)), 'at': _now()}
    if review:
        record['review'] = review
    if base is not None and _norm(description) == _norm(base.get('description')) and not review:
        overlay.pop(key, None)  # back to exactly the file's
    else:
        overlay[key] = record
    return key


def _ability_now(key):
    overlay = species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE)
    return _ability_entry(key, ability_data.file_records().get(key), overlay.get(key), _ability_holders())


def save_ability(ability, is_new=False):
    """An ability added (`is_new`) or its description changed: {name, description}. A new one needs a name no ability
    has; an edited one keeps its name."""
    if not isinstance(ability, dict):
        raise ValueError('Not an ability')
    name = _norm(ability.get('name'))
    if not name:
        raise ValueError('The ability needs a name')
    description = _text(ability.get('description'))
    if not description:
        raise ValueError('The ability needs a description')
    current = next((a for a in ability_list() if a['name'].lower() == name.lower()), None)
    if is_new and current:
        raise ValueError(f'There is already an ability called {current["name"]}')
    if not is_new and not current:
        raise ValueError(f'No ability called {name}')
    overlay = dict(species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE))
    key = _lay_ability(overlay, current['name'] if current else name, description)
    _write_json(species_data.ABILITY_OVERLAY_FILE, overlay)
    return _ability_now(key)


def ability_checked(name):
    """An ability's `review` mark taken off -- the DM has looked it over (its automation does what it says)."""
    overlay = dict(species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE))
    key = _norm(name).lower()
    record = dict(overlay.get(key) or {})
    if not record.get('review'):
        raise ValueError(f'{name} isn\'t waiting for a look')
    record.pop('review')
    base = ability_data.file_records().get(key)
    if base is not None and _norm(record.get('description')) == _norm(base.get('description')):
        overlay.pop(key)
    else:
        overlay[key] = record
    _write_json(species_data.ABILITY_OVERLAY_FILE, overlay)
    return _ability_now(key)


# ---------------------------------------------------------------------------
# Export and import (the user's call, 2026-11-02): every move / Pokedex entry as one JSON file, and such a file read back
# -- many changes at once, each checked as its form's Save checks it
# ---------------------------------------------------------------------------

# A move's fields in the file: what the Moves tab can change (its effects and categories are the code's)
_MOVE_EXPORT = ('name', 'type', 'action', 'range', 'duration', 'moveStat', 'vpCost', 'description', 'scaling', 'attackRoll')


def export_moves():
    return {
        'kind': 'moves', 'exported': _now(),
        'about': 'Every move, as the DM console\'s Admin > Moves tab has it. Change what you like and import the file '
                 'there: only the moves that differ are saved, one with a new name is added. A move left out, or a field '
                 'left out of one, stays as it is. Changing a move\'s text (not its dice) marks it "Needs a look". '
                 '"tierDice" is its damage by damage tier: {tier 1-5: {level: dice like "3d8"}}, at its own levels; '
                 'empty "" = not set yet (its own dice are used meanwhile). A level from 1 to 20 can be added.',
        'moves': [{**{k: e[k] for k in _MOVE_EXPORT}, 'tierDice': _tier_skeleton(e)} for e in move_list()],
    }


def _tier_skeleton(entry):
    """A move's tier dice with every tier and every one of its levels there -- "" where none are set (the export's, so
    the DM can fill them in). {} for a move with no dice and none set."""
    levels = entry['tierLevels']
    given = entry['tierDice']
    return {str(t): {str(lv): (given.get(str(t)) or {}).get(str(lv), '') for lv in levels} for t in DAMAGE_TIERS} if levels else {}


def export_species():
    species = [_species_view(s) for s in species_data.all_species()]
    named = sorted({a for s in species for a in (s.get('abilities') or {}).values() if a}, key=str.lower)
    return {
        'kind': 'pokedex', 'exported': _now(),
        'about': 'Every Pokedex entry, as the DM console\'s Admin > Pokedex entries tab has it, and the abilities they '
                 'name. Change what you like and import the file there: only the entries that differ are saved, one with '
                 'a new name is added. An entry left out, or a field left out of one, stays as it is. An evolution goes '
                 'by its "criteria" (its "requirement" text is made from them). "damageTier" (1-5, or null while not '
                 'set) is which of the damage tiers of a move it does -- for the DM only, the players do not see it.',
        'species': species,
        'abilities': {n: species_data.ability_description(n) for n in named},
    }


def _import_entries(data, key, kind, what):
    """(the entries, the abilities) of an imported file: an export of this kind, or just the list of entries."""
    if isinstance(data, list):
        return data, {}
    if not isinstance(data, dict):
        raise ValueError(f'That isn\'t a file of {what}')
    if data.get('kind') and data['kind'] != kind:
        raise ValueError(f'That\'s an export of the {data["kind"]}, not of the {what}')
    if not isinstance(data.get(key), list):
        raise ValueError(f'That file has no "{key}" list')
    return data[key], data.get('abilities') if isinstance(data.get('abilities'), dict) else {}


def _over(current, given):
    """`given` laid over `current`: a field left out stays as it is (an object's fields each on their own)."""
    return {**current, **{k: {**current[k], **v} if isinstance(v, dict) and isinstance(current.get(k), dict) else v
                          for k, v in given.items()}}


def _entry_name(entry, what, seen):
    """An imported entry's name (checked; once in the file)."""
    if not isinstance(entry, dict):
        raise ValueError(f'Not {what}')
    name = re.sub(r'\s+', ' ', _text(entry.get('name')))
    if not name:
        raise ValueError('It has no name')
    if name.lower() in seen:
        raise ValueError(f'{name} is in the file twice -- only the first is read')
    seen.add(name.lower())
    return name


def import_moves(data, apply=False):
    """A moves file read (export_moves' shape, or a list of moves): {added, changed, marked (now "Needs a look"),
    unchanged (a count), errors [{name, error}]} -- saved only with `apply`, the moves with an error left out."""
    entries, _ = _import_entries(data, 'moves', 'moves', 'moves')
    records = {m['name'].lower(): m for m in gamedata.move_records()}
    bases = {m['name'].lower(): m for m in gamedata.read_file(gamedata.MOVES_FILE).get('moves') or []}
    overlay = dict(species_data.read_overlay(gamedata.MOVES_OVERLAY_FILE))
    out = {'added': [], 'changed': [], 'marked': [], 'unchanged': 0, 'errors': []}
    seen = set()
    for i, move in enumerate(entries):
        label = f'Entry {i + 1}'
        try:
            label = _entry_name(move, 'a move', seen)
            key = label.lower()
            current = records.get(key)
            if current:
                now = _move_entry(current, overlay)
                wanted = _move_wanted(_over(now, move), current)
                if wanted == _move_wanted(now, current):
                    out['unchanged'] += 1
                    continue
            else:
                wanted = _move_wanted(move, None)
            review = (overlay.get(key) or {}).get('review')
            _lay_move(overlay, wanted, current, bases.get(key))
            out['changed' if current else 'added'].append(wanted['name'])
            if (overlay.get(key) or {}).get('review') not in (None, review):
                out['marked'].append(wanted['name'])
        except ValueError as e:
            out['errors'].append({'name': label, 'error': str(e)})
    if apply and (out['added'] or out['changed']):
        _write_json(gamedata.MOVES_OVERLAY_FILE, overlay)
    return out


def import_species(data, apply=False):
    """A Pokedex file read (export_species' shape, or a list of entries): {added, changed, abilities (descriptions
    changed or added), unchanged (a count), errors [{name, error}]} -- saved only with `apply`, the entries with an error
    left out."""
    entries, given_abilities = _import_entries(data, 'species', 'pokedex', 'Pokédex entries')
    overlay = dict(species_data.read_overlay(species_data.OVERLAY_FILE))
    dex_of = {s['name'].lower(): (s.get('dexNumber'), s['name']) for s in species_data.all_species()}
    out = {'added': [], 'changed': [], 'abilities': [], 'unchanged': 0, 'errors': []}
    seen = set()
    for i, sp in enumerate(entries):
        label = f'Entry {i + 1}'
        try:
            label = _entry_name(sp, 'a Pokédex entry', seen)
            key = label.lower()
            existing = species_data.get(label)
            if existing:
                now = _species_view(existing)
                record = _species_record_of(_over(now, sp), existing)
                if record == _species_record_of(now, existing):
                    out['unchanged'] += 1
                    continue
            else:
                record = _species_record_of(sp, None)
            dex = record['dexNumber']
            if not existing or dex != existing.get('dexNumber'):
                clash = next((n for k, (d, n) in dex_of.items() if d == dex and k != key), None)
                if clash:
                    raise ValueError(f'#{dex} is {clash} already')
            overlay[key] = record
            dex_of[key] = (dex, record['name'])
            out['changed' if existing else 'added'].append(record['name'])
        except ValueError as e:
            out['errors'].append({'name': label, 'error': str(e)})
    abilities = dict(species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE))
    for name, text in given_abilities.items():
        name, text = _text(name), _text(text)
        if name and text and species_data.ability_description(name) != _norm(text):
            _lay_ability(abilities, name, text)
            out['abilities'].append(name)
    if apply and (out['added'] or out['changed']):
        _write_json(species_data.OVERLAY_FILE, overlay)
    if apply and out['abilities']:
        _write_json(species_data.ABILITY_OVERLAY_FILE, abilities)
    return out


def export_abilities():
    return {
        'kind': 'abilities', 'exported': _now(),
        'about': 'Every ability, as the DM console\'s Admin > Abilities tab has it: its name and description, and the '
                 'Pokemon that have it (read only -- a Pokemon\'s abilities are set on its Pokedex entry). Change the '
                 'descriptions you like and import the file there: only the abilities that differ are saved, one with a '
                 'new name is added. Changing a description marks the ability "Needs a look".',
        'abilities': [{'name': a['name'], 'description': a['description'], 'pokemon': [h['name'] for h in a['pokemon']]}
                      for a in ability_list()],
    }


def import_abilities(data, apply=False):
    """An abilities file read (export_abilities' shape, or a list of {name, description}): {added, changed, marked,
    unchanged (a count), errors [{name, error}]} -- saved only with `apply`, the abilities with an error left out."""
    entries, _ = _import_entries(data, 'abilities', 'abilities', 'abilities')
    known = {a['name'].lower(): a for a in ability_list()}
    overlay = dict(species_data.read_overlay(species_data.ABILITY_OVERLAY_FILE))
    out = {'added': [], 'changed': [], 'marked': [], 'unchanged': 0, 'errors': []}
    seen = set()
    for i, ab in enumerate(entries):
        label = f'Entry {i + 1}'
        try:
            label = _entry_name(ab, 'an ability', seen)
            key = label.lower()
            current = known.get(key)
            if current and 'description' not in ab:
                out['unchanged'] += 1
                continue
            text = _text(ab.get('description'))
            if not text:
                raise ValueError('It has no description')
            if current and _norm(text) == current['description']:
                out['unchanged'] += 1
                continue
            review = (overlay.get(key) or {}).get('review')
            _lay_ability(overlay, current['name'] if current else label, text)
            out['changed' if current else 'added'].append(current['name'] if current else label)
            if (overlay.get(key) or {}).get('review') not in (None, review):
                out['marked'].append(current['name'] if current else label)
        except ValueError as e:
            out['errors'].append({'name': label, 'error': str(e)})
    if apply and (out['added'] or out['changed']):
        _write_json(species_data.ABILITY_OVERLAY_FILE, overlay)
    return out


def _now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec='seconds')
