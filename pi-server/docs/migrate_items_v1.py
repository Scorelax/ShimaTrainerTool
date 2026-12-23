"""Item effects, round 1 (2026-12-23): what an item does in the shared battle, as data the engine reads (app/items.py,
js/utils/ability-mods.js). Schema: item-effects-schema.md. Run from anywhere: python migrate_items_v1.py

Every battle item gets one of:
  effects  what it does while HELD -- the ability-effects schema (ability-effects-schema.md), run by the same engine
  use      what it does when it's USED UP: eaten by its holder (by itself on `trigger`, else its bonus action) or used
           on a creature from a trainer's bag (the trainer's action)
  review   a question for the DM -- the open part is left out of effects / use
  manual   why the table handles it
Re-running gives the same file. Writes items_to_check.md (the questions) as well.
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
FILE = os.path.join(HERE, 'DnD_items.json')
CHECK = os.path.join(HERE, 'items_to_check.md')

TAGS = {}
MINUTE = [{'type': 'rounds', 'n': 10}]
ROUND = [{'type': 'rounds', 'n': 1}]
PASSIVE = {'type': 'passive'}


def turns(n):
    """"for N turns": the holder's own turns, the one it's eaten on included (noSkip)."""
    return [{'type': 'until_turn', 'point': 'end', 'whose': 'target', 'count': n, 'noSkip': True}]


def tag(name, **fields):
    entry = TAGS.setdefault(name, {})
    for k, v in fields.items():
        entry[k] = v


def held(name, *effects, **extra):
    tag(name, effects=[{'when': dict(PASSIVE), **e} if 'when' not in e else e for e in effects], **extra)


def use(name, *effects, trigger=None, grants=None, ends=None, **extra):
    u = {'effects': list(effects)}
    if trigger:
        u['trigger'] = trigger
    if grants:
        u['grants'] = {'effects': [{'when': dict(PASSIVE), **e} if 'when' not in e else e for e in grants], 'ends': ends}
    tag(name, use=u, **extra)


def heal(dice=None, flat=0, pool='HP', fraction=None):
    amount = {'fractionMaxHP': fraction} if fraction else ({'dice': dice, 'flat': flat} if dice else flat)
    return {'kind': 'heal', 'pool': pool, 'amount': amount}


def cure(*conditions):
    return {'kind': 'cure', 'conditions': list(conditions) or 'all'}


def immune(*conditions, ends=ROUND):
    return {'kind': 'immune', 'conditions': list(conditions) or 'all', 'ends': ends}


def stat(name, amount, ends):
    return {'kind': 'stat', 'stat': name, 'amount': amount, 'ends': ends}


def review(name, question):
    tag(name, review={'with': 'the DM', 'question': question})


def manual(reason, *names):
    for n in names:
        tag(n, manual=reason)


# --- held items ---------------------------------------------------------------------------------------------------

for item, typ in {
    'Black Belt': 'Fighting', 'Black Glasses': 'Dark', 'Charcoal': 'Fire', 'Dragon Fang': 'Dragon', 'Hard Stone': 'Rock',
    'Magnet': 'Electric', 'Metal Edge': 'Steel', 'Miracle Seed': 'Grass', 'Mystic Water': 'Water', 'Nevermelt Ice': 'Ice',
    'Poison Barb': 'Poison', 'Poison Fang': 'Poison', 'Polkadot Bow': 'Fairy', 'Sharp Beak': 'Flying', 'Silk Scarf': 'Normal',
    'Silver Powder': 'Bug', 'Soft Sand': 'Ground', 'Spell Tag': 'Ghost', 'Twisted Spoon': 'Psychic',
}.items():
    held(item, {'kind': 'damage_mod', 'filter': {'moveTypes': [typ], 'damaging': True}, 'flatBonus': 'proficiency'})

held('Air Balloon', {'kind': 'immunity', 'damageTypes': ['Ground']}, popsWhenHit=True)
held('Assault Vest', {'kind': 'stat', 'stat': 'ac', 'amount': 1}, {'kind': 'only_damaging_moves'})
held('Black Sludge',
     {'when': {'type': 'end_of_turn'}, 'while': [{'type': 'self_types', 'any': ['Poison']}], 'kind': 'heal', 'amount': {'proficiency': True}},
     {'when': {'type': 'end_of_turn'}, 'while': [{'type': 'not', 'gate': {'type': 'self_types', 'any': ['Poison']}}],
      'kind': 'lose_hp', 'amount': {'proficiency': True}})
held('Big Root', {'when': {'type': 'self_drain_heal'}, 'kind': 'heal', 'amount': {'dice': '1d12'}})
held('Eject Button', {'when': {'type': 'hit_by'}, 'kind': 'switch_option', 'optional': True})
held('Flame Orb', {'when': {'type': 'end_of_turn'}, 'kind': 'condition', 'apply': 'burned'})
held('Toxic Orb', {'when': {'type': 'end_of_turn'}, 'kind': 'condition', 'apply': 'poisoned'})
held('Focus Band', {'when': {'type': 'flinched'}, 'kind': 'shake_off', 'chance': {'die': 'd20', 'min': 10}})
held("King's Rock", {'when': {'type': 'hits', 'naturalRollMin': 19}, 'kind': 'condition', 'target': 'target', 'apply': 'flinched'})
held('Leftovers', {'when': {'type': 'end_of_turn'}, 'kind': 'heal', 'amount': {'proficiency': True}})
held('Life Orb', {'kind': 'damage_mod', 'filter': {'damaging': True}, 'flatBonus': 'proficiency'},
     {'when': {'type': 'hits', 'damaging': True}, 'kind': 'lose_hp', 'amount': {'proficiency': True}, 'limit': {'uses': 1, 'per': 'turn'}})
held('Quick Claw', {'kind': 'initiative_bonus', 'amount': 3})
held('Scope Lens', {'kind': 'crit_range', 'amount': 1})
held('Shell Bell', {'when': {'type': 'hits', 'damaging': True}, 'kind': 'heal', 'amount': {'dice': '1d4'}, 'limit': {'uses': 1, 'per': 'turn'}})
held('Wide Lens', {'kind': 'attack_bonus', 'amount': 1})
manual('XP is given out by the DM after the battle', 'Lucky Egg')
manual('used outside battle', 'Soothe Bell')
manual('fleeing is played out at the table', 'Smoke Ball')
manual('the catching roll is made at the table', 'Razz Berry')

# --- berries: cures and heals, eaten by themselves ------------------------------------------------------------------

for item, cond in {
    'Aspear Berry': 'frozen', 'Audim Berry': 'deafened', 'Cheri Berry': 'paralyzed', 'Chesto Berry': 'asleep',
    'Lumina Berry': 'blinded', 'Pecha Berry': 'poisoned', 'Persim Berry': 'confused', 'Rawst Berry': 'burned',
    'Veritum Berry': 'charmed',
}.items():
    use(item, cure(cond), trigger={'type': 'condition', 'conditions': [cond]})
use('Lum Berry', cure(), trigger={'type': 'condition', 'conditions': 'all'})
use('Fortis Berry', {'kind': 'cure', 'conditions': ['exhaustion'], 'levels': 1}, trigger={'type': 'condition', 'conditions': ['exhaustion']})
use('Oran Berry', heal('2d4', 2), trigger={'type': 'hp_below', 'fraction': 0.5})
use('Sitrus Berry', heal(flat=30), trigger={'type': 'hp_below', 'fraction': 0.5})
use('Leppa Berry', heal(flat=10, pool='VP'), trigger={'type': 'vp_empty'})

for item, typ in {
    'Babiri Berry': 'Steel', 'Charti Berry': 'Rock', 'Chilan Berry': 'Normal', 'Chople Berry': 'Fighting', 'Coba Berry': 'Flying',
    'Colbur Berry': 'Dark', 'Haban Berry': 'Dragon', 'Kasib Berry': 'Ghost', 'Kebia Berry': 'Poison', 'Occa Berry': 'Fire',
    'Passho Berry': 'Water', 'Payapa Berry': 'Psychic', 'Rindo Berry': 'Grass', 'Roseli Berry': 'Fairy', 'Shuca Berry': 'Ground',
    'Tanga Berry': 'Bug', 'Wacan Berry': 'Electric', 'Yache Berry': 'Ice',
}.items():
    use(item, trigger={'type': 'hit_by_type', 'moveTypes': [typ], 'multiplier': 0.5})

# --- berries: eaten on purpose (bonus action) -------------------------------------------------------------------------

THREE = turns(3)
use('Abyssal Grape', grants=[{'kind': 'ignore_resistance', 'filter': {'moveTypes': ['Water']}}], ends=THREE)
use('Aridune Berry', stat('ac', 2, turns(1)))
use('Chronomberry', {'kind': 'first_next_round'})
use('Crystalfruit', heal(fraction=0.25), {'kind': 'note', 'text': 'it may cause confusion -- the DM decides'})
review('Crystalfruit', 'It "may cause confusion": what is the roll?')
use('Flexim Berry', immune('paralyzed', ends=[{'type': 'encounter'}]))
use('Frostcap', grants=[{'kind': 'damage_mod', 'filter': {'moveTypes': ['Ice'], 'damaging': True}, 'totalMultiplier': 1.5}], ends=THREE)
use('Lumina Orb', cure(), heal(fraction=0.1))
use('Mistberry', stat('ac', 1, THREE))
use('Quagberry', grants=[{'kind': 'resistance', 'damageTypes': ['Ground']}], ends=THREE)
use('Driftseed', grants=[{'kind': 'no_recoil'}], ends=turns(5))
use("Siren's Teardrop", grants=[{'when': {'type': 'hits', 'damaging': True, 'moveTypes': ['Water']}, 'kind': 'heal',
                                 'amount': {'fractionOfDamageDealt': 0.25}}], ends=THREE)
use('Stormfruit', grants=[{'when': {'type': 'hits', 'moveTypes': ['Electric']}, 'kind': 'condition', 'target': 'target',
                           'apply': 'paralyzed', 'chance': {'die': 'd10', 'min': 9}}], ends=THREE)
use('Sunburst Citrus', grants=[{'when': {'type': 'move_used', 'moveTypes': ['Grass']}, 'kind': 'heal',
                                'amount': {'fractionMaxHP': 0.1}}], ends=THREE)
use('Tidepod Berry', cure('confused'), heal(flat=10, pool='VP'))
use('Volcapod', stat('attack_rolls', 5, [{'type': 'uses', 'n': 1}]), {'kind': 'lose_hp', 'amount': {'fractionMaxHP': 0.0625}})
use('Whisperfruit', grants=[{'kind': 'damage_mod', 'filter': {'soundBased': True, 'damaging': True}, 'totalMultiplier': 1.5}], ends=THREE)
use('Zephyr Seed', stat('speed', 10, THREE))
review('Magnetoberry', 'Steel moves "ignore 50% of the target\'s Defense": is that half its AC, or something else?')
review('Sandglass Fruit', 'Ground moves have a 30% chance to lower Speed: by how many feet, and for how long?')
review('Thornfruit', 'The aura damages attackers on contact: how much? (The human version says 1d6.)')
review('Reviva Berry', 'It brings a creature back from death: with how many HP, and can it be used in battle?')
manual('the DM picks the random move', 'Mystic Plum')
manual('its text says "Effects unknown"', 'Stona Berry')
manual('madness is not a condition in the battle', 'Sanitum Berry')
manual('a permanent change to the Pokemon, made outside battle', 'Grepa Berry', 'Hondew Berry', 'Kelpsy Berry', 'Pomeg Berry',
       'Qualot Berry', 'Tamato Berry')

# --- medicines (from the bag) ---------------------------------------------------------------------------------------------

LOYALTY = {'kind': 'note', 'text': 'roll a d4: on a 1 its Loyalty drops by 1'}
use('Potion', heal('2d4', 2))
use('Super Potion', heal('3d6', 6))
use('Hyper Potion', heal('4d12', 10))
use('Ether', heal('2d4', 2, 'VP'))
use('Super Ether', heal('3d6', 6, 'VP'))
use('Hyper Ether', heal('4d12', 10, 'VP'))
for item, cond in {'Antidote': 'poisoned', 'Paralyze Heal': 'paralyzed', 'Burn Heal': 'burned', 'Ice Heal': 'frozen',
                   'Awakening': 'asleep'}.items():
    use(item, cure(cond), immune(cond))
use('Full Heal', cure(), immune())
use('Lava Cookie', cure())
use('Heal Powder', cure(), LOYALTY)
use('Revive', {'kind': 'revive', 'amount': {'dice': '2d4', 'flat': 2}})
use('Max Revive', {'kind': 'revive', 'amount': {'dice': '4d12', 'flat': 10}})
use('Revival Herb', {'kind': 'revive', 'amount': {'dice': '4d12', 'flat': 10}}, LOYALTY)
for item, hp in {'Candy Bar': 5, 'Fresh Water': 7, 'Soda Pop': 10, 'Berry Juice': 20, 'Lemonade': 30, 'MooMoo Milk': 50}.items():
    use(item, heal(flat=hp))
use('Energy Powder', heal('3d6', 6), LOYALTY)
use('Energy Root', heal('4d12', 10), LOYALTY)
for item, s in {'Mighty Candy': 'str', 'Quick Candy': 'dex', 'Smart Candy': 'int', 'Courage Candy': 'wis', 'Tough Candy': 'ac'}.items():
    use(item, stat(s, 1, MINUTE))
use('Health Candy', {'kind': 'temp_hp', 'amount': 20, 'ends': MINUTE})
use('Wetland Clay Poultice', cure('poisoned'), heal('1d8'), {'kind': 'temp_hp', 'amount': 5, 'ends': []})
for item, cond in {'Sleep Powder': 'asleep', 'Poison Powder': 'poisoned', 'Stun Spores': 'paralyzed', 'Delirium Powder': 'confused',
                   'Sedative Powder': 'unconscious'}.items():
    use(item, {'kind': 'condition', 'apply': cond, 'ends': []})
manual('used outside battle', 'Sacred Ash', 'Rare Candy')

# --- X-items (from the bag) -------------------------------------------------------------------------------------------------

use('X Attack', stat('damage_rolls', 2, MINUTE))
use('X Defend', stat('ac', 2, MINUTE))
use('X Special', grants=[{'kind': 'save_dc_bonus', 'amount': 2}], ends=MINUTE)
use('X Special Defense', stat('saving_throws', 2, MINUTE))
use('X Speed', stat('speed', 10, MINUTE))
use('Dire Hit', stat('crit', 1, MINUTE))
use('X Accuracy', {'kind': 'roll', 'roll': 'advantage', 'on': 'attack_rolls', 'ends': [{'type': 'uses', 'n': 3}]})
use('Guard Spec', immune('poisoned', 'asleep', 'confused', 'paralyzed', 'frozen', ends=MINUTE))

# --- type gems: no number in the text -----------------------------------------------------------------------------------------

GEMS = ['Fire', 'Ice', 'Water', 'Dark', 'Bug', 'Dragon', 'Psychic', 'Fairy', 'Ghost', 'Normal', 'Steel', 'Rock', 'Ground', 'Fighting',
        'Electric', 'Flying', 'Grass', 'Poison', 'Brilliant']
for g in GEMS:
    review(f'{g} Gem', 'How much bonus damage does a held gem add when it is consumed?')

CATEGORIES = ('Held Items', 'Berries', 'Restoratives and Medicines', 'X-items', 'Type Gems')
FIELDS = ('effects', 'use', 'popsWhenHit', 'review', 'manual')


def main():
    with open(FILE, encoding='utf-8') as f:
        text = f.read()
    data = json.loads(text)
    names = {i['name'] for i in data['items']}
    unknown = sorted(set(TAGS) - names)
    untagged = sorted(i['name'] for i in data['items'] if i['category'] in CATEGORIES and i['name'] not in TAGS)
    if unknown or untagged:
        raise SystemExit(f'Not on the item list: {unknown}\nNot tagged: {untagged}')
    for item in data['items']:
        for k in FIELDS:
            item.pop(k, None)
        item.update(TAGS.get(item['name'], {}))
    data['_about'] = data['_about'].split(' Battle fields')[0] + (
        ' Battle fields (effects, use, review, manual): item-effects-schema.md, written by migrate_items_v*.py.')
    with open(FILE, 'w', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps(data, ensure_ascii=False, indent=1) + ('\n' if text.endswith('\n') else ''))

    questions = {}
    for n, t in TAGS.items():
        if t.get('review'):
            questions.setdefault(t['review']['question'], []).append(n)
    with open(CHECK, 'w', encoding='utf-8', newline='\n') as f:
        f.write('# Items to check with the DM\n\nWritten by migrate_items_v*.py. The open part does nothing in battle until answered.\n\n')
        for q, who in questions.items():
            f.write(f"- **{', '.join(who)}**: {q}\n")
    count = lambda k: sum(1 for t in TAGS.values() if t.get(k))
    print(f"{len(TAGS)} items: {count('effects')} held, {count('use')} used up, {count('review')} with a question, {count('manual')} manual")


if __name__ == '__main__':
    main()
