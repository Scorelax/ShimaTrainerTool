"""route=combat -- the shared multiplayer combat session.

One active session at a time, matching the rest of this app's "single shared
state" model (see the one shared pokedex config in gamedata.py) -- this is a
tabletop group playing together, not a matchmaking service. State is stored
as a single JSON blob in the combat_session table (see db.py) and re-read
fresh on every action rather than cached in memory, same as everywhere else
in this codebase -- simple to reason about, and nowhere near a performance
concern at tabletop-combat request volume.

Every mutation re-publishes the *whole* session over the existing SSE
channel (live.py) rather than a delta -- sessions are small (a handful of
combatants), so broadcasting the full state avoids an entire class of
client-side patching bugs for negligible bandwidth cost.

use-move deliberately only covers the generic mechanic every move shares
(spend VP, optionally hit a target with a dice roll converted to damage via
type effectiveness) -- it is NOT a port of combat.js's per-move rules engine
(Ingrain healing, Stockpile/Spit Up stacks, recharge tracking, etc.). Those
stay in the legacy single-player combat page's client-side state for now;
porting each one here is future work, not part of this session/turn-order
plumbing.

This game has no digital dice -- every roll happens at the table. So the
client only ever sends the *raw roll result* (diceRoll) for a damage move;
the server converts that to actual damage using the move's type (from the
moves dataset) and the target's stored type(s), the same type-chart data
game-data/type-effectiveness already exposes.
"""
import copy
import json
import math
import os
import random
import re
import threading
import uuid
from datetime import datetime, timezone

from . import abilities, battle_lists, gamedata, live, map_weather, media
from . import items as item_rules
from .conditions import is_levitating, untargetable_state, UNTARGETABLE_STATES, INCAPACITATING_CONDITIONS, REACTION_BLOCKING_CONDITIONS, condition_turn_damage, effective_speed_multiplier, zero_speed_condition, blocking_shield, incoming_damage_multiplier, outgoing_damage_multiplier, speed_override, granted_speed_entries, disabled_moves, move_lock, speed_bonus_entries, speed_multiplier_entries, incoming_flat_reduction, terrain_kind, terrain_blocked_status, terrain_blocks_bonus_actions, MISTY_BLOCKED_CONDITIONS, footprint_cells, footprint_size, terrains_affecting, weathers_affecting, weather_damage_for, weather_damage_kind, grounded_in, altitude_limits
from .jsutil import js_parse_int

# Same os.environ-overridable, ~-expanded convention as media.py's other
# *_DIR constants (SPRITE_DIR, BATTLE_ANIMATION_DIR, ...). One file per
# battle session (see _new_log_filename), written incrementally as events
# happen so a crash mid-battle still leaves whatever was logged up to that
# point on disk -- not just written once at the end. Cleanup (deleting old
# logs) is left to the user's own cron job on the Pi, not this app.
BATTLE_LOG_DIR = os.path.expanduser(os.environ.get('BATTLE_LOG_DIR', '~/pokemon-dnd/battle-logs'))

_EMPTY_STATE = {
    'active': False,
    'battleType': None,
    'round': 0,
    'turnIndex': 0,
    'turnOrder': [],
    # Flips true on the first advance-turn. Before that, _rebuild_turn_order
    # never anchors a "current" participant -- while people are still
    # joining (each rolling initiative independently), there is no real
    # turn in progress yet, so a newly-sorted-in higher roll should be free
    # to land at the top rather than the system clinging to whoever
    # happened to occupy index 0 before the roster was even final.
    'started': False,
    'reactingParticipantId': None,
    # A creature taking an extra action (Rapid Orders, a held action, a turn from the DM, Tragic Hero's extra turn) that
    # someone reacted to mid-way: it waits here while the reactor holds the floor, and gets it back when the reaction ends.
    'suspendedFloorId': None,
    # A live "does anyone want to react?" window (see _open_reaction_window and
    # move-effects-schema.md's own reaction section) -- None when closed. While
    # open: {id, trigger:'targeted'|'damaged', anchorId, attackerId, moveName,
    # expiresAt (epoch ms), eligible: {participantId: {moves:[name,...],
    # responded: bool}}}. Separate from reactingParticipantId -- this is "who
    # COULD react and hasn't answered yet", that's "who currently HAS the floor
    # because they said yes" (reaction-start/-end, unchanged, just now also
    # ticking this window's bookkeeping when it's open).
    'pendingReaction': None,
    # Set by block-pending-attack (see _block_pending_attack) when a reactor's
    # own move applies a `block_attack` effect (Protect, King's Shield, ...) --
    # {windowId, anchorId, attackerId, blockerId, blockerName}, or None. Never
    # cleared automatically (a stale one is harmless: `windowId` only ever
    # matches the ONE reaction window it was set during, see
    # reaction-window.js's own waitForReactionWindow, which is what actually
    # reads this). Deliberately separate from pendingReaction itself -- a
    # block can land well before reaction-end closes the window, and needs to
    # survive that close so the attacker's client (still polling) can see it.
    'reactionBlock': None,
    # Set by apply-reaction-damage-multiplier (see _apply_reaction_damage_multiplier)
    # when a reactor's own move applies a `damage_multiplier` effect (Wide
    # Guard) -- {windowId, anchorId, attackerId, reactorId, reactorName,
    # multiplier}, or None. Same never-cleared-automatically/windowId-scoped
    # reasoning as reactionBlock, and deliberately a SEPARATE field from it
    # (a block cancels the attack outright; a multiplier only scales the
    # damage that still lands) -- reaction-window.js's waitForReactionWindow
    # reads both and a caller can act on either or neither.
    'reactionDamageMultiplier': None,
    # Questions one player's device asks another's (see _ask_prompt): a roll, a "use it?" or a saving throw that belongs
    # to a creature someone else controls -- the target's Sturdy d4, its Rough Skin roll, the save against a Static.
    # {promptId: {id, participantId, owner, kind, args, askedBy, answered, answer}}. The asker removes it once read.
    'pendingPrompts': {},
    'statusNotices': [],
    'pendingItems': {},  # rolls an item is waiting for (_pend_item)
    'participants': {},
    'fieldEffects': [],
    # Shared weather/terrain -- {name, effect} freeform (the DM types both,
    # same shape combat.js's own weather/terrain badge already used when
    # this lived purely on ONE device's local combatState), or None. Moved
    # onto the session so every viewer sees the same value instead of only
    # whichever device happened to set it -- Solar Beam/Solar Blade's own
    # "if used in harsh sunlight" damage_note condition (self_weather_contains)
    # needs this to actually be visible to whoever's USING the move, not
    # just the DM's own screen. See _set_weather/_set_terrain below.
    'weather': None,
    'terrain': None,
    # Tile-limited terrains (Electric/Grassy/Misty/Psychic Terrain cast over a marked area instead of the whole
    # map): [{id, name, effect, cells:['col,row',...], expiresRound, healDice, sourceId, sourceName}]. The
    # whole-map terrain above stays as it was; conditions.py's terrains_affecting merges both for a participant.
    'terrainZones': [],
    # Same idea for weather (Sunny Day / Rain Dance / Sandstorm / Hail cast over a marked area).
    'weatherZones': [],
    # Spikes' "enters the area or starts its turn there" hits, waiting for the creature's owner to enter the damage roll
    # and DEX save: [{id, participantId, participantName, zoneId, zoneName, trigger, damageType, ability, dice, flat, dc, sourceId}].
    # Queued by _queue_hazards, resolved (or dismissed) by resolve-hazard.
    'pendingHazards': [],
    # Trick Room: the initiative order is reversed from the NEXT round after it's used, until the battle ends or it is
    # used again. `trickRoom` is whether it's reversed right now; `trickRoomFlip` that a cast is waiting for the next round.
    'trickRoom': False,
    'trickRoomFlip': False,
    # The shared battle log -- one chronological list of everything that's
    # happened this session, oldest first, visible to every viewer (see
    # battle-log-popup.js) and readable by future move-logic that needs to
    # know history (e.g. "did this target already take damage this round"
    # -- see _damage_taken_this_round below). Deliberately uncapped -- a
    # tabletop session's full log is exactly what the user wants to be able
    # to look back through after the fact. Also mirrored to disk (see
    # BATTLE_LOG_DIR/logFile) as each entry is appended, not just held here.
    'log': [],
    # Filename (not full path) under BATTLE_LOG_DIR this session's log is
    # being appended to, set once in create-session. None means "not
    # writing to disk" (a session loaded before this feature existed, or a
    # disk write failed and _append_log_file gave up -- see its own
    # comment), never a reason to fail the request itself.
    'logFile': None,
    # The battle-map screen's state -- a second, separate physical display
    # shown alongside the HP/turn screen, purely spatial (positions/terrain,
    # never HP/VP). Lives here rather than as its own session/lifecycle
    # because it only ever makes sense alongside an active fight, so tying
    # it to create-session/end-session is free. 'grid' is the only
    # templateType for now; the field is already generic so a future
    # 'cave'/'zone' template is additive, not a breaking change.
    'board': {
        'templateType': 'grid',
        'grid': {'cols': 10, 'rows': 12},  # portrait by default -- matches the table display's orientation
        'cells': {},   # "col,row" -> {'terrain': '<freeform DM-typed label>'}
        'tokens': {},  # participantId -> {'col': int, 'row': int}
        # Chosen from list-backgrounds (see media.BATTLE_IMAGE_DIR), or
        # None for the plain dark stage. Set once via the placement screen's
        # PvP-only dropdown (combat-wip.js) and shared by every viewer --
        # the same URL string every screen (in-app popup, placement, kiosk
        # display) renders against.
        'backgroundImage': None,
        # The DM console's map editor (dm-console.html): pictures placed on the map -- [{id, kind, label, url, col, row,
        # w, h, rot, crop, height, markKind}], (col, row) the TOP-LEFT cell, w x h cells, rot any angle in degrees, crop
        # the picture's visible part as fractions [x0, y0, x1, y1] (see battle-map-grid.js's mapObjectsHtml), height in
        # ft (kept for line of sight / cover later) -- the picture itself doesn't change any rules...
        'objects': [],
        # ...and the squares the DM marked: "col,row" -> one of MAP_MARK_KINDS. These ARE rules: difficult doubles the
        # movement cost like a Fissure zone, blocked can't be walked through or stood on (see _move_cost_ft/_move_token).
        'marks': {},
        # The DM's traps (_clean_traps): [{id, name, note, cells, revealed}] -- left off the players' screens until revealed.
        'traps': [],
    },
}

MAP_MARK_KINDS = ('difficult', 'blocked')

# What the players can see of an enemy, per field -- the DM ticks these per creature in the DM console. `stats` covers all
# six ability scores together. Everything starts hidden except the picture (the user's call, 2026-10-15; the HP / VP bars
# too since 2026-10-16): `hpBar` / `vpBar` show how full the bars are, `hp` / `vp` the numbers. The moves an enemy has used
# are always shown (read from the battle log). Mirrored by combat-visibility.js's VISIBILITY_DEFAULTS.
VISIBILITY_DEFAULTS = {
    'name': False, 'type': False, 'level': False, 'hpBar': False, 'hp': False, 'vpBar': False, 'vp': False, 'size': False,
    'ac': False, 'stats': False, 'abilities': False,
}


# The trainers' basic attack -- an ordinary entry in the moves file (1d6 + STR, typeless), used from the card's Attack button.
TRAINER_ATTACK_MOVE = 'Attack'

# The `owner` of everything the DM console (dm-console.html) controls -- its enemies run through the same move engine
# as a player's own creatures, on the DM's screen. Not a player: see _leave_session.
DM_OWNER = 'DM'

# The table TV (1920x1080) shows the board turned sideways -- rows across, cols down -- so 20 x 11 squares are
# (near) square there: 96 x 98px. combat-wip.js's grid-size fields keep any size the user picks at that ratio.
_PVP_DEFAULT_GRID = {'cols': 11, 'rows': 20}
_PVP_DEFAULT_BACKGROUND = 'battle-forest.png'


# Requests run on a thread pool, and every action is load -> change -> save of the one session blob: two at once
# (a move's VP update-stats and its log-event, say) would each save their own copy and the later one would quietly
# undo the other. One action at a time -- they're all quick.
_SESSION_LOCK = threading.Lock()


# The DM console's "Hide from the battle log" (the user's ask, 2026-10-16): while it's ticked, every request the DM sends
# carries hideLog=1, and everything that request logs is kept -- in the session and the log file -- but marked hidden, so
# the players' screens leave it out (combat-visibility.js's redactForViewer). Set per request, under the session lock.
_REQUEST = threading.local()


def handle(conn, action, params):
    with _SESSION_LOCK:
        _REQUEST.hide_log = str(params.get('hideLog') or '') == '1'
        _REQUEST.item_changes = []  # see _save_item_changes
        # The DM console sends dmOverride=1 on every battle request: the DM's own creatures may act out of turn (it asked
        # the DM "it's not its turn -- are you sure?" first). See _holds_floor.
        _REQUEST.dm_override = str(params.get('dmOverride') or '') == '1'
        try:
            return _handle(conn, action, params)
        finally:
            _REQUEST.hide_log = False
            _REQUEST.dm_override = False


def _dm_acting(state, pid):
    """The DM console acting for one of the DM's own creatures (the user's call, 2026-12-02: the DM can use any of
    their Pokemon's and trainers' actions at any time, after a "not its turn -- are you sure?" on the console)."""
    p = state['participants'].get(pid) or {}
    return bool(getattr(_REQUEST, 'dm_override', False)) and (p.get('owner') or '') == DM_OWNER


def _holds_floor(state, pid):
    """Whether `pid` may act now: it's its turn (or its reaction / extra action), or the DM is acting for it."""
    return pid == _active_participant_id(state) or _dm_acting(state, pid)


def _handle(conn, action, params):
    if action == 'get-state':
        return {'status': 'success', 'data': load_state(conn)}

    if action == 'create-session':
        battle_type = params.get('battleType', 'pvp')
        if battle_type == 'pve':
            # A PvE battle is the DM's: it's set up and started from the DM console (start_prepared_session), and the
            # players join it once it's running. Players only ever create PvP battles themselves.
            raise ValueError('PvE battles are started by the DM -- join it once the DM has started it.')
        if battle_type != 'pvp':
            raise ValueError('battleType must be pvp')
        current = load_state(conn)
        if current.get('active') and current.get('battleType') != 'adventure':
            # One battle at a time -- a new one would silently replace the running one. It ends when its last
            # participant leaves (End Battle), so only the people in it can end it.
            raise ValueError('A battle is already in progress -- join it, or wait until its players end it.')
        state = copy.deepcopy(_EMPTY_STATE)  # deep: the board below is edited, never the shared template
        state['active'] = True
        state['battleType'] = battle_type
        state['adventurePaused'] = _pause_adventure(conn, current)  # back when the battle ends
        if battle_type == 'pvp':
            # PvP starts on an 11x20 forest map (the user's call); still changeable on the placement screen.
            state['board']['grid'] = dict(_PVP_DEFAULT_GRID)
            if os.path.isfile(os.path.join(media.BATTLE_IMAGE_DIR, _PVP_DEFAULT_BACKGROUND)):
                state['board']['backgroundImage'] = f'/battle-images/{_PVP_DEFAULT_BACKGROUND}'
        state['round'] = 1
        state['log'] = []
        state['logFile'] = _new_log_filename(battle_type)
        _log_event(state, 'session-start', text=f'Battle started ({battle_type.upper()})')
        return _save_and_publish(conn, state)

    if action == 'end-session':
        # Load the real current state first (not just blast _EMPTY_STATE
        # over it) so the "Battle ended" line actually lands in this
        # session's log file before it's reset -- otherwise the file would
        # just stop mid-battle with no closing entry.
        state = load_state(conn)
        if state.get('active'):
            if state.get('battleType') == 'adventure':
                _log_event(state, 'session-end', text='Adventure ended')  # nothing was fought -- no Post battle
            else:
                _log_event(state, 'session-end', text='Battle ended')
                _remember_battle(conn, state)
                return _save_and_publish(conn, _after_battle(conn, state))  # the adventure it interrupted, back
        return _save_and_publish(conn, dict(_EMPTY_STATE))

    if action == 'drop-paused-adventure':
        # The DM: the adventure a running battle interrupted isn't to come back. Its last state comes along in the reply
        # (`paused`), for the DM console to keep its map and creatures as the adventure map for next time.
        paused = _take_paused_adventure(conn)
        state = load_state(conn)
        if state.get('active'):
            state['adventurePaused'] = False
            result = _save_and_publish(conn, state)
        else:
            conn.commit()
            result = {'status': 'success', 'data': state}
        return {**result, 'paused': paused}

    if action == 'capture':
        # The DM console's capture helper: a wild Pokemon the players caught leaves the battle (and the turn order),
        # remembered as caught for the aftermath, where the DM hands it to the trainer who caught it -- or `givenTo`: the
        # trainer it was already given to from the catch popup (the aftermath then shows it given).
        if not params.get('id'):
            raise ValueError('Missing participant id')
        given_to = str(params.get('givenTo') or '').strip()

        def _capture(s):
            p = s['participants'].get(params['id'])
            if not p:
                raise ValueError('Unknown participant: ' + params['id'])
            s.setdefault('departed', {})[p['id']] = _battle_memory(p, captured=True, **({'givenTo': given_to} if given_to else {}))
            _remove_participant(s, p['id'])
            who = f" by {given_to}" if given_to else ''
            _log_event(s, 'capture', text=f"{p.get('name', 'The Pokémon')} was caught{who}!", targetId=p['id'], targetName=p.get('name'))
        return _mutate(conn, _capture)

    if action == 'set-catchable':
        # The DM marks one of their Pokemon catchable (or not): a Poke Ball on its card in the DM console opens the catch
        # popup. Only the DM's screens show it.
        if not params.get('id'):
            raise ValueError('Missing participant id')

        def _set(s):
            p = s['participants'].get(params['id'])
            if not p:
                raise ValueError('Unknown participant: ' + params['id'])
            p['catchable'] = params.get('catchable') in ('1', 'true')
        return _mutate(conn, _set)

    if action == 'leave-session':
        return _leave_session(conn, params.get('owner', ''), params.get('logFile') or '')

    if action == 'set-initiative':
        # A player's creature carried into the battle from the adventure map (start_prepared_session): its roll.
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _set_initiative(s, params['id'], params.get('initiative')))

    if action == 'log-event':
        # Fire-and-forget entry for a mechanic that only ever happens
        # client-side (status effects, heal-popup amounts, an attack roll
        # declared a Miss, item use, etc. -- see module docstring's
        # boundary on what's ported server-side vs. stays in combat.js's
        # local engine). Trusted the same way update-stats already is: the
        # client computes/knows the narrative, the server just stores and
        # broadcasts it so every viewer's log agrees.
        if not params.get('type') or not params.get('text'):
            raise ValueError('Missing type or text')
        def log_it(s):
            out = _log_event(
                s, params['type'], text=params['text'],
                actorId=params.get('actorId'), actorName=params.get('actorName'),
                targetId=params.get('targetId'), targetName=params.get('targetName'),
                **({'move': params['move']} if params.get('move') else {}),
                # what the move cost (a 'move-used' line) -- Spite drains exactly that from the attacker
                **({'vpCost': js_parse_int(params['vpCost'])} if js_parse_int(params.get('vpCost')) is not None else {}),
            )
            _soar_after_attack(s, params['type'], params.get('targetId'))
            return out
        return _mutate(conn, log_it)

    if action == 'add-participant':
        if not params.get('data'):
            raise ValueError('Missing participant data')
        data = json.loads(params['data'])
        _fill_species_size(conn, data)
        return _mutate(conn, lambda s: _add_participant(s, data))

    if action == 'remove-participant':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _remove_participant(s, params['id']))

    if action == 'set-status':
        if not params.get('id') or params.get('status') not in ('participating', 'spectating'):
            raise ValueError('Missing participant id, or status must be participating/spectating')
        return _mutate(conn, lambda s: _set_status(s, params['id'], params['status']))

    if action == 'set-visibility':
        if not params.get('id') or params.get('field') not in VISIBILITY_DEFAULTS:
            raise ValueError('Missing participant id, or field must be one of ' + '/'.join(VISIBILITY_DEFAULTS))
        visible = params.get('visible', '1') != '0'
        return _mutate(conn, lambda s: _set_visibility(s, params['id'], params['field'], visible))

    if action == 'set-visibility-many':
        # The DM console's Pokedex button: several fields at once ({field: true/false}).
        if not params.get('id') or not params.get('fields'):
            raise ValueError('Missing participant id or fields')
        fields = json.loads(params['fields'])
        if not isinstance(fields, dict) or any(f not in VISIBILITY_DEFAULTS for f in fields):
            raise ValueError('Fields must be some of ' + '/'.join(VISIBILITY_DEFAULTS))

        def _many(st):
            for f, v in fields.items():
                _set_visibility(st, params['id'], f, bool(v))
        return _mutate(conn, _many)

    if action == 'dm-update-participant':
        if not params.get('id') or not params.get('data'):
            raise ValueError('Missing participant id or data')
        return _mutate(conn, lambda s: _dm_update_participant(s, params['id'], json.loads(params['data'])))

    if action == 'advance-turn':
        return _mutate(conn, _advance_turn)

    if action == 'reaction-start':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _reaction_start(s, params['id']))

    if action == 'use-bonus-action':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _use_bonus_action(s, params['id'], params.get('move', '')))

    if action == 'reaction-end':
        return _mutate(conn, _reaction_end)

    if action == 'open-reaction-window':
        trigger = params.get('trigger')
        # 'beneficial': a creature ABOUT TO USE a move with a positive effect
        # on itself (a self-buff/self-heal) -- the one case `_handleEffectsOnly`
        # (combat-wip.js, the self-only move flow) never opened ANY window
        # for before Heal Block/Strength Sap/Spectral Surge/Snatch needed one.
        # Anchored on the CASTER themselves (both anchorId and attackerId),
        # same as every other trigger -- _eligible_reactors doesn't care
        # which trigger name it's given, only that it matches a candidate's
        # own reactionTrigger.
        if trigger not in ('targeted', 'damaged', 'beneficial'):
            raise ValueError('trigger must be targeted, damaged, or beneficial')
        if not params.get('anchorId') or not params.get('attackerId'):
            raise ValueError('Missing anchorId or attackerId')
        # `preparing`: opened as the attacker starts rolling -- it stays open until they're done (reaction-window-ready).
        preparing = str(params.get('preparing', '')) in ('1', 'true')
        # `anchorIds`: an area move -- every creature in it may be reacted for (anchorId is the first of them).
        anchor_ids = [i for i in str(params.get('anchorIds', '')).split(',') if i] or None
        outcome = {}
        result = _mutate(conn, lambda s: outcome.update(_open_reaction_window(
            s, trigger, params['anchorId'], params['attackerId'], params.get('moveName', ''), preparing=preparing,
            anchor_ids=anchor_ids)))
        result.update(outcome)
        return result

    if action == 'reaction-offer-seen':
        # A reactor's screen: its "React?" offer is waiting behind another popup there (shown=0) or is up now (shown=1).
        ids = [i for i in str(params.get('ids', '')).split(',') if i]
        if not ids or not params.get('windowId'):
            raise ValueError('Missing ids or windowId')
        shown = str(params.get('shown', '')) in ('1', 'true')
        requeue = str(params.get('requeue', '')) in ('1', 'true')
        return _mutate(conn, lambda s: _reaction_offer_seen(s, params['windowId'], ids, shown, requeue))

    if action == 'reaction-window-ready':
        # The attacker is done rolling: the window it opened while they prepared runs out the usual way from here.
        # dropped=1: the attack was cancelled (or another target picked) -- nothing left to react to, the window closes.
        if not params.get('windowId'):
            raise ValueError('Missing windowId')
        dropped = str(params.get('dropped', '')) in ('1', 'true')
        return _mutate(conn, lambda s: _reaction_window_ready(s, params['windowId'], dropped))

    if action == 'switch-pokemon':
        if not params.get('id') or not params.get('inId'):
            raise ValueError('Missing participant id or inId')
        passing = str(params.get('pass', '')) in ('1', 'true')
        return _mutate(conn, lambda s: _switch_pokemon(s, params['id'], params['inId'], passing,
                                                       js_parse_int(params.get('col')), js_parse_int(params.get('row')),
                                                       params.get('move') or None))

    if action == 'adventure-switch':
        # A player's trainer on the adventure map swaps a Pokemon (id, optional: none out -- it's sent out) for a benched one
        if not params.get('inId'):
            raise ValueError('Missing the Pokemon to send out (inId)')
        return _mutate(conn, lambda s: _adventure_switch(s, params.get('id') or None, params['inId']))

    if action == 'cancel-pending-switch':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _cancel_pending_switch(s, params['id']))

    if action == 'queue-switch-heal':
        if not params.get('id') or params.get('mode') not in ('lunar', 'wish'):
            raise ValueError('Missing participant id, or mode must be lunar/wish')
        return _mutate(conn, lambda s: _queue_switch_heal(s, params['id'], params['mode']))

    if action == 'set-ability-gate':
        # Reality Weaver's "third eye is open" (any ability's DM-confirmed gate): switched on / off from the card.
        if not params.get('id') or not params.get('text'):
            raise ValueError('Missing participant id or gate text')
        return _mutate(conn, lambda s: _set_ability_gate(s, params['id'], params['text'], str(params.get('on', '')) in ('1', 'true')))

    if action == 'mischief-move':
        if not params.get('id') or params.get('where') not in ('next', 'last'):
            raise ValueError("Missing participant id, or where must be 'next' or 'last'")
        return _mutate(conn, lambda s: _mischief_move(s, params['id'], params['where']))

    if action == 'quash':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _quash(s, params['id']))

    if action == 'grant-extra-turn':
        if not params.get('id') or not params.get('targetId'):
            raise ValueError('Missing participant id or targetId')
        return _mutate(conn, lambda s: _grant_extra_turn(s, params['id'], params['targetId'], params.get('moveName', '')))

    if action == 'decline-reaction':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _decline_reaction(s, params['id']))

    if action == 'block-pending-attack':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _block_pending_attack(s, params['id'], params.get('moveName', '')))

    if action == 'negate-reaction-block':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _negate_reaction_block(s, params['id'], _load_move_data_file()))

    if action == 'apply-reaction-damage-multiplier':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        multiplier = float(params.get('multiplier', 0.5))
        pool = 'vp' if params.get('pool') == 'vp' else None  # Protect's repeat use: half the damage drains VP instead
        return _mutate(conn, lambda s: _apply_reaction_damage_multiplier(s, params['id'], multiplier, pool))

    if action == 'close-reaction-window':
        return _mutate(conn, _close_reaction_window)

    if action == 'play-animation':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        if _REQUEST.hide_log:
            return {'status': 'success'}  # hidden from the players: no animation on the display screen either
        return _play_animation(conn, params['id'], params.get('species'))

    if action == 'use-move':
        if not params.get('id') or not params.get('move'):
            raise ValueError('Missing participant id or move name')
        return _use_move(
            conn, params['id'], params['move'],
            target_id=params.get('targetId') or None,
            dice_roll=js_parse_int(params.get('diceRoll')) or 0,
            species=params.get('species'),
        )

    if action == 'apply-damage':
        if not params.get('id') or not params.get('targetId'):
            raise ValueError('Missing attacker id or target id')
        dice_roll = js_parse_int(params.get('diceRoll'))
        if dice_roll is None:
            raise ValueError('Missing diceRoll')
        # Every param arrives as a query-string value (see api.js's own
        # URLSearchParams-based request()), so a JS `false` reaches here as
        # the STRING "false" -- truthy under a bare bool(...), hence the
        # explicit string check.
        crit = str(params.get('crit', '')).lower() == 'true'
        pool = params.get('pool', 'hp')
        if str(params.get('preview', '')).lower() == 'true':
            # Read-only: what the hit WOULD do (Sturdy / Fur Coat are asked before it lands -- see _preview_damage).
            return {'status': 'success', 'data': _preview_damage(
                conn, params['id'], params['targetId'], dice_roll, params.get('moveType', ''),
                params.get('moveName', ''), crit, pool if pool == 'vp' else 'hp')}
        soften = None
        if params.get('softenHolderId'):
            soften = {'holderId': params['softenHolderId'], 'ability': params.get('softenAbility', ''),
                      'index': js_parse_int(params.get('softenIndex'))}
        return _apply_damage(
            conn, params['id'], params['targetId'], dice_roll,
            move_type=params.get('moveType', ''),
            species=params.get('species'),
            move_name=params.get('moveName', ''),
            crit=crit,
            pool=pool if pool == 'vp' else 'hp',
            soften=soften,
            decoy_move=params.get('decoyMove') or None,
        )

    if action == 'apply-retaliation':
        # Fire Shield-style passive retaliation (see _apply_retaliation) -- `id` is the shield
        # HOLDER, `targetId` the creature that just hit them in melee.
        if not params.get('id') or not params.get('targetId'):
            raise ValueError('Missing holder id or target id')
        dice_roll = js_parse_int(params.get('diceRoll'))
        if dice_roll is None:
            raise ValueError('Missing diceRoll')
        return _apply_retaliation(conn, params['id'], params['targetId'], dice_roll)

    if action == 'retype-last-damage':
        if not params.get('id') or not params.get('newType'):
            raise ValueError('Missing participant id or newType')
        outcome = {}
        result = _mutate(conn, lambda s: outcome.update(_retype_last_damage(conn, s, params['id'], params['newType'])))
        result.update(outcome)
        return result

    if action == 'apply-status':
        if not params.get('targetId') or not params.get('status'):
            raise ValueError('Missing targetId or status')
        spec = json.loads(params['status'])
        return _mutate(conn, lambda s: _apply_status(s, params['targetId'], spec))

    if action == 'dismiss-notice':
        # A custom status condition's popup, seen and closed by whoever controls the creature (see _fire_custom_status)
        if not params.get('id'):
            raise ValueError('Missing id')
        return _mutate(conn, lambda s: s.__setitem__('statusNotices', [n for n in s.get('statusNotices') or [] if n.get('id') != params['id']]))

    if action == 'remove-status':
        if not params.get('targetId') or not params.get('statusId'):
            raise ValueError('Missing targetId or statusId')
        return _mutate(conn, lambda s: _remove_status(s, params['targetId'], params['statusId'], params.get('reason', '')))

    if action == 'use-status':
        if not params.get('targetId') or not params.get('statusId'):
            raise ValueError('Missing targetId or statusId')
        return _mutate(conn, lambda s: _use_status(s, params['targetId'], params['statusId']))

    if action == 'update-base-stats':
        if not params.get('id') or not params.get('stats'):
            raise ValueError('Missing participant id or stats')
        stats = json.loads(params['stats'])
        return _mutate(conn, lambda s: _update_base_stats(s, params['id'], stats))

    if action == 'update-stats':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _update_stats(
            s, params['id'],
            js_parse_int(params.get('currentHP')),
            js_parse_int(params.get('currentVP')),
        ))

    if action == 'move-item':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _move_item(s, params.get('mode'), params['id'], params.get('targetId') or None,
                                                  params.get('item') or '', params.get('moveName') or ''))

    if action == 'recycle-item':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _recycle_item(s, params['id']))

    if action == 'use-item':
        if not params.get('id') or not params.get('item'):
            raise ValueError('Missing participant id or item')
        return _mutate(conn, lambda s: _use_item(conn, s, params['id'], params['item'], params.get('targetId') or None,
                                                 js_parse_int(params.get('amount')), str(params.get('failed') or '') == '1'))

    if action == 'resolve-item':
        if not params.get('id'):
            raise ValueError('Missing id')
        return _mutate(conn, lambda s: _resolve_item(s, params['id'], js_parse_int(params.get('value'))))

    if action == 'set-board-template':
        cols = js_parse_int(params.get('cols'))
        rows = js_parse_int(params.get('rows'))
        if not cols or not rows or cols < 1 or rows < 1:
            raise ValueError('cols and rows must be positive integers')
        return _mutate(conn, lambda s: _set_board_template(s, cols, rows))

    if action == 'set-cell-terrain':
        col = js_parse_int(params.get('col'))
        row = js_parse_int(params.get('row'))
        if col is None or row is None:
            raise ValueError('Missing col or row')
        return _mutate(conn, lambda s: _set_cell_terrain(s, col, row, params.get('terrain', '')))

    if action == 'list-backgrounds':
        return _list_backgrounds()

    if action == 'list-move-categories':
        return _list_move_categories()

    if action == 'set-board-background':
        return _mutate(conn, lambda s: _set_board_background(s, params.get('url', '')))

    if action == 'set-environment':
        return _mutate(conn, lambda s: _set_environment(s, params.get('name', ''), params.get('kind', ''), params.get('rounds'),
                                                        params.get('sourceId'), params.get('sourceName')))

    if action == 'request-forced-switch':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _request_forced_switch(s, params['id'], params.get('moveName', ''), params.get('sourceId')))

    if action == 'clear-forced-switch':
        return _mutate(conn, lambda s: s.__setitem__('pendingForcedSwitch', None))

    if action == 'set-weather':
        return _mutate(conn, lambda s: _set_weather(s, params.get('name', ''), params.get('effect', ''), params.get('rounds'),
                                                    params.get('sourceId'), params.get('sourceName'),
                                                    json.loads(params['cells']) if params.get('cells') else None,
                                                    js_parse_int(params.get('casterLevel')), str(params.get('concentration', '')) in ('1', 'true'),
                                                    params.get('moveName') or None))

    if action == 'remove-field-zone':
        return _mutate(conn, lambda s: _remove_field_zone(s, params.get('kind', ''), params.get('id', '')))

    if action == 'set-terrain':
        return _mutate(conn, lambda s: _set_terrain(s, params.get('name', ''), params.get('effect', ''), params.get('rounds'),
                                                    params.get('healDice'), params.get('sourceId'), params.get('sourceName'),
                                                    json.loads(params['cells']) if params.get('cells') else None,
                                                    json.loads(params['props']) if params.get('props') else None,
                                                    params.get('moveName') or None))

    if action == 'trick-room':
        return _mutate(conn, _trick_room)

    if action == 'resolve-hazard':
        if not params.get('id'):
            raise ValueError('Missing hazard id')
        roll = js_parse_int(params.get('roll'))
        saved = str(params.get('saved', '')) in ('1', 'true')
        failed_by = js_parse_int(params.get('failedBy'))
        return _mutate(conn, lambda s: _resolve_hazard(conn, s, params['id'], roll, saved, failed_by))

    if action == 'clear-terrain-zones':
        return _mutate(conn, lambda s: (s.__setitem__('terrainZones', []), s.__setitem__('weatherZones', [])))

    if action == 'adventure-settings':
        # The DM: what the table screen shows during the adventure, and whether the players may join / move
        return _mutate(conn, lambda s: _set_adventure_settings(s, params))

    if action == 'rotate-token':
        facing = js_parse_int(params.get('facing'))
        if not params.get('id') or facing is None:
            raise ValueError('Missing participant id or facing')
        return _mutate(conn, lambda s: _rotate_token(s, params['id'], facing))

    if action == 'set-token-position':
        col = js_parse_int(params.get('col'))
        row = js_parse_int(params.get('row'))
        if not params.get('id') or col is None or row is None:
            raise ValueError('Missing participant id, col, or row')
        return _mutate(conn, lambda s: _set_token_position(s, params['id'], col, row))

    if action == 'set-token-altitude':
        z = js_parse_int(params.get('z'))
        if not params.get('id') or z is None:
            raise ValueError('Missing participant id or altitude')
        return _mutate(conn, lambda s: _set_token_altitude(s, params['id'], z))

    if action == 'move-token':
        col = js_parse_int(params.get('col'))
        row = js_parse_int(params.get('row'))
        if not params.get('id') or col is None or row is None:
            raise ValueError('Missing participant id, col, or row')
        z = js_parse_int(params.get('z'))  # altitude in feet; omitted = stay at the current altitude
        return _mutate(conn, lambda s: _move_token(s, params['id'], col, row, z))

    if action == 'stand-up':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _stand_up(s, params['id']))

    if action == 'ability-trigger':
        if not params.get('id') or not params.get('ability'):
            raise ValueError('Missing participant id or ability')
        return _mutate(conn, lambda s: _ability_trigger(conn, s, params['id'], params['ability'], js_parse_int(params.get('index')),
                                                        params.get('targetId') or params['id'], js_parse_int(params.get('amount')),
                                                        params.get('value'), params.get('spend') == '1'))

    if action == 'ability-reminder':
        # One the app spotted (around a hit or a move) but can't play out -- logged and popped up like the server's own.
        def remind(s):
            holder = s['participants'].get(params.get('id') or '')
            index = js_parse_int(params.get('index'))
            entry = next(((ab, i, e) for ab, i, e in abilities.indexed_effects(holder or {})
                          if ab.lower() == str(params.get('ability') or '').lower() and i == index), None)
            if not holder or not entry:
                raise ValueError("That creature doesn't have that ability effect")
            _ability_reminder(s, holder['id'], entry[0], entry[2], about_id=params.get('aboutId') or None)
        return _mutate(conn, remind)

    if action == 'type-preview':
        # Read-only: the type multiplier a hit WOULD get, for the damage-roll step (super-effective ability conditions).
        return {'status': 'success', 'data': _type_preview(conn, load_state(conn), params.get('id'), params.get('targetId'),
                                                           params.get('moveType', ''), params.get('moveName', ''))}

    if action == 'rapid-orders':
        if not params.get('id') or not params.get('targetId'):
            raise ValueError('Missing trainer id or Pokemon id')
        return _mutate(conn, lambda s: _rapid_orders(s, params['id'], params['targetId']))

    if action == 'disengage':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _disengage(s, params['id']))

    if action == 'dash':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _dash(s, params['id']))

    if action == 'set-ally':
        # The DM puts one of their creatures on the players' side (an ally) or back on the enemies' -- see _set_ally.
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _set_ally(s, params['id'], params.get('ally') in ('1', 'true')))

    if action == 'hold-action':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _hold_action(s, params['id']))

    if action == 'use-held-action':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _use_held_action(s, params['id']))

    if action == 'clear-token-position':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _clear_token_position(s, params['id']))

    if action == 'bide-use':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        hold = str(params.get('hold', '')).lower() in ('1', 'true')
        return _mutate(conn, lambda s: _bide_use(s, params['id'], hold))

    if action == 'dm-give-turn':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _dm_give_turn(s, params['id']))

    if action == 'dm-set-size':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _dm_set_size(s, params['id'], params.get('size', '')))

    if action == 'dm-place-token':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _mutate(conn, lambda s: _dm_place_token(s, params['id'], js_parse_int(params.get('col')), js_parse_int(params.get('row')),
                                                       js_parse_int(params.get('facing')), js_parse_int(params.get('z'))))

    if action == 'confirm-placement':
        col = js_parse_int(params.get('col'))
        row = js_parse_int(params.get('row'))
        if not params.get('id') or col is None or row is None:
            raise ValueError('Missing participant id, col, or row')
        facing = js_parse_int(params.get('facing'))  # optional: which way the token faces as it's placed
        z = js_parse_int(params.get('z'))  # optional: released in the air (ft); left out = where it already is
        return _mutate(conn, lambda s: _confirm_placement(s, params['id'], col, row, facing, z))

    if action == 'hover-token':
        if not params.get('id'):
            raise ValueError('Missing participant id')
        return _hover_token(
            conn, params['id'],
            js_parse_int(params.get('col')), js_parse_int(params.get('row')),
        )

    if action == 'prompt-ask':
        if not params.get('id') or not params.get('kind'):
            raise ValueError('Missing participant id or prompt kind')
        prompt_id = uuid.uuid4().hex[:10]
        result = _mutate(conn, lambda s: _ask_prompt(s, prompt_id, params['id'], params['kind'],
                                                     params.get('args') or '{}', params.get('askedBy') or ''))
        result['promptId'] = prompt_id
        return result

    if action == 'prompt-answer':
        if not params.get('promptId'):
            raise ValueError('Missing prompt id')
        return _mutate(conn, lambda s: _answer_prompt(s, params['promptId'], params.get('answer')))

    if action == 'concentration-save':
        if not params.get('checkId') or params.get('outcome') not in ('pass', 'fail', 'skip'):
            raise ValueError('Missing check id or outcome (pass, fail or skip)')
        return _mutate(conn, lambda s: _concentration_save(s, params['checkId'], params['outcome'], str(params.get('note') or '')[:120]))

    if action == 'prompt-clear':
        if not params.get('promptId'):
            raise ValueError('Missing prompt id')
        return _mutate(conn, lambda s: s.setdefault('pendingPrompts', {}).pop(params['promptId'], None))

    raise ValueError('Unknown combat action: ' + str(action))


# A map object's picture: one of the object pictures (see list_map_objects), an item's picture (the map editor's Items --
# media.ITEM_IMAGE_DIR) or, for an item without one, the bag
_OBJECT_URL_RE = re.compile(r'^(/battle-images/object-[\w.-]+\.png|/item-images/[^/?#]+\.(png|jpe?g|webp|gif)|/assets/Bag\.png)$',
                            re.IGNORECASE)


def start_prepared_session(conn, setup):
    """The DM console's Start battle: a PvE session built in one go from the DM's saved setup (routes_dm.py) -- the map
    (size, background, objects, marks) and every creature the DM prepared, already standing where the DM placed them.
    Players can only join once this has run, since before it there is no session at all.

    Each setup creature carries a ready participant payload (built on the DM's screen with the same builder a player's
    Pokemon goes through) plus `heldBack`, `initiativeBonus` (rolled d20 + this when no initiative was typed) and an
    optional `position` {col, row, facing}."""
    with _SESSION_LOCK:
        current = load_state(conn)
        if current.get('active') and current.get('battleType') != 'adventure':
            raise ValueError('A battle is already in progress -- end it before starting a new one.')
        state = copy.deepcopy(_EMPTY_STATE)
        state.update({'active': True, 'battleType': 'pve', 'round': 1, 'log': [], 'logFile': _new_log_filename('pve')})
        state['adventurePaused'] = _pause_adventure(conn, current)  # back when the battle ends
        board = state['board']
        _board_from_map(board, setup.get('map') or {})
        cols, rows = board['grid']['cols'], board['grid']['rows']
        _log_event(state, 'session-start', text='Battle started (PVE)')
        if (setup.get('map') or {}).get('fromAdventure'):
            # On the adventure's own map (its "Start encounter"): each player's creatures start placing on the square
            # they stood on (startSpots), and the adventure carries on from how the battle ends (_battle_onto_adventure).
            state['fromAdventureMap'] = True
            spots = (_player_spots(current) if state['adventurePaused'] else []) or _clean_spots(setup.get('players'))
            carried = _carry_players_in(state, current) if state['adventurePaused'] else set()
            state['startSpots'] = [sp for sp in spots if 0 <= sp['col'] < cols and 0 <= sp['row'] < rows
                                   and (sp['owner'], sp['kind'], sp['name']) not in carried]

        for creature in setup.get('creatures') or []:
            data = dict(creature.get('participant') or {})
            if not data.get('name'):
                continue
            data.update({'side': 'player' if creature.get('ally') else 'enemy', 'owner': DM_OWNER, 'id': creature.get('id') or None,
                         'status': 'spectating' if creature.get('heldBack') else 'participating'})
            if creature.get('kind') == 'pokemon' and creature.get('trainerId'):
                data['trainerId'] = creature['trainerId']  # one of an NPC trainer's party (not wild): it can be switched
            if js_parse_int(data.get('initiative')) is None:
                data['initiative'] = random.randint(1, 20) + (js_parse_int(creature.get('initiativeBonus')) or 0) + sum(
                    e['amount'] for _, _, e in item_rules.indexed_effects(data) if e.get('kind') == 'initiative_bonus')  # Quick Claw
            _fill_species_size(conn, data)
            _add_participant(state, data)
            pid = data['id'] or next(reversed(state['participants']))  # _add_participant made one up if it had none
            pos = creature.get('position') or {}
            col, row = js_parse_int(pos.get('col')), js_parse_int(pos.get('row'))
            # A hidden creature with a spot (the adventure's "Start encounter" keeps where it stood) starts on the map,
            # hidden from the players until the DM shows it; one without a spot joins later.
            if col is not None and row is not None and 0 <= col < cols and 0 <= row < rows:
                board['tokens'][pid] = {'col': col, 'row': row, 'facing': (js_parse_int(pos.get('facing')) or 0) % 360, 'z': 0}
                state['participants'][pid]['placed'] = True
        return _save_and_publish(conn, state)


def _carry_players_in(state, adv):
    """A battle on the adventure's own map (the user's call, 2026-12-02): every player's trainer and Pokemon standing on
    the adventure map is in the battle from the start, on its own square, with its own id, HP, VP and statuses -- the
    player only rolls initiative (`needsInitiative`, combat-wip.js -> set-initiative). Returns the (owner, kind, name)
    of each, so they get no start spot to place on."""
    board = state['board']
    cols, rows = board['grid']['cols'], board['grid']['rows']
    tokens = (adv.get('board') or {}).get('tokens') or {}
    carried = set()
    for pid, p in (adv.get('participants') or {}).items():
        owner, token = p.get('owner') or '', tokens.get(pid)
        if not owner or owner == DM_OWNER or not token or p.get('placed') is False:
            continue
        col, row = js_parse_int(token.get('col')), js_parse_int(token.get('row'))
        if col is None or row is None or not (0 <= col < cols and 0 <= row < rows):
            continue
        _add_participant(state, {**copy.deepcopy(p), 'id': pid, 'initiative': None, 'status': 'participating'})
        joined = state['participants'][pid]
        joined['statuses'] = copy.deepcopy(p.get('statuses') or [])
        joined['placed'] = True
        joined['needsInitiative'] = True
        board['tokens'][pid] = {'col': col, 'row': row, 'facing': (js_parse_int(token.get('facing')) or 0) % 360,
                                'z': js_parse_int(token.get('z')) or 0}
        carried.add((owner, p.get('combatantType') or '', p.get('name') or ''))
    return carried


def _set_initiative(state, pid, value):
    """A carried-in player creature's initiative roll (_carry_players_in): into the turn order where it belongs."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    total = js_parse_int(value)
    if total is None:
        raise ValueError('Initiative must be a number')
    p['initiative'] = total
    p.pop('needsInitiative', None)
    _rebuild_turn_order(state)
    _log_event(state, 'initiative', text=f"{p['name']} rolled {total} for initiative", actorId=pid, actorName=p['name'])


def _in_grid(cell, cols, rows):
    try:
        c, r = (int(v) for v in str(cell).split(','))
    except ValueError:
        return False
    return 0 <= c < cols and 0 <= r < rows


def _board_from_map(board, m):
    """A battle map from the DM console (Map setup's, an encounter's or an adventure's: {cols, rows, background, objects,
    marks, traps}) onto a fresh session board, cleaned."""
    cols, rows = js_parse_int(m.get('cols')), js_parse_int(m.get('rows'))
    if not cols or not rows or not (1 <= cols <= 60 and 1 <= rows <= 60):
        raise ValueError('The map needs a size between 1 and 60 squares each way')
    board['grid'] = {'cols': cols, 'rows': rows}
    bg = m.get('background') or ''
    board['backgroundImage'] = bg if bg.startswith('/battle-images/') else None
    board['objects'] = _clean_map_objects(m.get('objects'), cols, rows)
    board['marks'] = {cell: kind for cell, kind in (m.get('marks') or {}).items()
                      if kind in MAP_MARK_KINDS and _in_grid(cell, cols, rows)}
    board['traps'] = _clean_traps(m.get('traps'), cols, rows)


# What the DM decides about a running adventure (the PokeNav module's Adventure Mode tab, the user's call, 2026-10-19):
#   onScreen  'adventure' | 'region' -- what the table's board screen (battle-map.html) shows meanwhile
#   canJoin   the players may join and place themselves on the map
#   canMove   the players may move (and turn) their trainer and Pokemon -- the DM moves anyone either way (dm-place-token)
_ADVENTURE_DEFAULTS = {'onScreen': 'adventure', 'canJoin': True, 'canMove': True}


def adventure_settings(state):
    """A running adventure's settings, every one filled in (an adventure started before they existed has none)."""
    return {**_ADVENTURE_DEFAULTS, **(state.get('adventure') or {})}


def _set_adventure_settings(state, params):
    if not (state.get('active') and state.get('battleType') == 'adventure'):
        raise ValueError('No adventure is running')
    settings = adventure_settings(state)
    if params.get('onScreen') in ('adventure', 'region'):
        settings['onScreen'] = params['onScreen']
    for key in ('canJoin', 'canMove'):
        if params.get(key) in ('0', '1', 'true', 'false'):
            settings[key] = params[key] in ('1', 'true')
    state['adventure'] = settings


def _player_on_adventure(state, participant):
    """A player's creature on a running adventure (the DM's are never held back by the adventure's settings)."""
    return state.get('battleType') == 'adventure' and (participant or {}).get('owner', '') not in ('', DM_OWNER)


def _check_adventure_allows(state, participant, what):
    """Raises when the DM has closed `what` ('canJoin' / 'canMove') for the players on the running adventure."""
    if _player_on_adventure(state, participant) and not adventure_settings(state)[what]:
        raise ValueError("The DM hasn't opened the map for joining yet -- wait a moment" if what == 'canJoin'
                         else 'The DM has paused moving on the map for now')


def existing_adventure(conn):
    state = load_state(conn)
    return bool(state.get('active')) and state.get('battleType') == 'adventure'


# A running adventure a battle (PvE or PvP) interrupts (the user's call, 2026-10-22): kept aside just as it is -- the map,
# the players and the DM's creatures where they stood, its settings, its log -- and put back when the battle ends, so the
# DM never sets it up again. The battle shows on every screen meanwhile (the board screen too). Kept in dm_state, not in
# the battle's own state, which every push carries to every device.
_PAUSED_ADVENTURE_KEY = 'paused-adventure'


def _pause_adventure(conn, current):
    """A battle is starting over `current` (the session now): a running adventure in it is kept aside (saved with the
    battle's own save). Returns whether there was one."""
    if not (current.get('active') and current.get('battleType') == 'adventure'):
        return False
    _log_event(current, 'session-pause', text='Adventure paused for a battle')
    conn.execute('INSERT INTO dm_state (key, json, updated_at) VALUES (?, ?, ?) '
                 'ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
                 (_PAUSED_ADVENTURE_KEY, json.dumps(current), datetime.now(timezone.utc).isoformat()))
    return True


def _take_paused_adventure(conn):
    """The adventure kept aside (None: there's none), no longer kept."""
    row = conn.execute('SELECT json FROM dm_state WHERE key = ?', (_PAUSED_ADVENTURE_KEY,)).fetchone()
    if not row:
        return None
    conn.execute('DELETE FROM dm_state WHERE key = ?', (_PAUSED_ADVENTURE_KEY,))
    return json.loads(row[0]) if row[0] else None


def _after_battle(conn, battle=None):
    """The session once a battle has ended: the adventure it interrupted, back as it was -- or none. A battle fought on the
    adventure's own map (`battle`'s fromAdventureMap) leaves the adventure as the battle ended (_battle_onto_adventure)."""
    state = _take_paused_adventure(conn)
    if not (state and state.get('active') and state.get('battleType') == 'adventure'):
        return dict(_EMPTY_STATE)
    if (battle or {}).get('fromAdventureMap'):
        _battle_onto_adventure(state, battle)
        _log_event(state, 'session-resume', text='Adventure back after the battle -- as the battle ended')
    else:
        _log_event(state, 'session-resume', text='Adventure back after the battle')
    return state


# A battle on the adventure's own map (the DM console's "Start encounter", the user's call, 2026-11-13): the players'
# creatures start placing on the square they stood on, and the adventure carries on from how the battle ended. A player's
# creature is a new participant (a new id) each time it joins, so it's known by its owner, kind and name.

def _spot_of(p, token):
    return {'owner': p.get('owner') or '', 'name': p.get('name') or '', 'kind': p.get('combatantType') or '',
            'col': js_parse_int(token.get('col')), 'row': js_parse_int(token.get('row')),
            'facing': (js_parse_int(token.get('facing')) or 0) % 360}


def _player_spots(session):
    """Where each player's creature stands on `session`'s map: [{owner, name, kind, col, row, facing}]."""
    tokens = (session.get('board') or {}).get('tokens') or {}
    return [_spot_of(p, tokens[pid]) for pid, p in (session.get('participants') or {}).items()
            if p.get('owner') and p.get('owner') != DM_OWNER and pid in tokens]


def _clean_spots(spots):
    """The DM console's record of where the players stood (its setup's `players`), in _player_spots' shape."""
    out = []
    for sp in spots if isinstance(spots, list) else []:
        if not isinstance(sp, dict) or not sp.get('owner') or not sp.get('name'):
            continue
        col, row = js_parse_int(sp.get('col')), js_parse_int(sp.get('row'))
        if col is None or row is None:
            continue
        out.append({'owner': str(sp['owner']), 'name': str(sp['name']), 'kind': str(sp.get('kind') or ''),
                    'col': col, 'row': row, 'facing': (js_parse_int(sp.get('facing')) or 0) % 360})
    return out


def _battle_onto_adventure(adv, battle):
    """The adventure `adv` (coming back after `battle`) exactly as the battle map was when it ended (the user's call,
    2026-11-13: that's how things stand now): the battle's map, with whatever the DM changed on it, and everyone on it --
    the DM's creatures and the players', those sent out only during the battle too, a fainted one where it fell, a hidden
    one still hidden -- where they stood. Whoever wasn't on the battle map at the end (caught, called back, or never in
    the battle) isn't on the adventure either; a player who left the battle stays where they left it (the last one to
    leave ends it). A player who's not on it any more joins the adventure again from their app."""
    b_board, a_board = battle.get('board') or {}, adv.setdefault('board', {})
    for key in ('grid', 'backgroundImage', 'objects', 'marks', 'traps'):
        if key in b_board:
            a_board[key] = copy.deepcopy(b_board[key])
    cols, rows = a_board['grid']['cols'], a_board['grid']['rows']
    on_map = [(pid, p, ((b_board.get('tokens') or {}).get(pid))) for pid, p in (battle.get('participants') or {}).items()]
    on_map += [(e['participant'].get('id'), e['participant'], e.get('token')) for e in battle.get('leftOnMap') or []
               if isinstance(e, dict) and isinstance(e.get('participant'), dict)]
    parts, tokens = {}, {}
    for pid, p, token in on_map:
        if not pid or not token:
            continue
        col, row = js_parse_int(token.get('col')), js_parse_int(token.get('row'))
        if col is None or row is None or not (0 <= col < cols and 0 <= row < rows):
            continue
        parts[pid] = {**copy.deepcopy(p), 'initiative': 0, 'placed': True}
        tokens[pid] = {'col': col, 'row': row, 'facing': (js_parse_int(token.get('facing')) or 0) % 360,
                       'z': js_parse_int(token.get('z')) or 0}
    adv['participants'] = parts
    a_board['tokens'] = tokens


def start_adventure(conn, m, settings=None):
    """The DM console's Adventure module (the user's ask, 2026-10-16): the table's battle map without a battle -- a
    session of battleType 'adventure' on the DM's adventure map. The players join with their trainer and, if they like,
    one Pokemon, and walk around freely: no turns, no initiative, no movement limit (_move_token / _rotate_token). Ending it
    leaves no Post battle. Only when nothing else is running.

    Since 2026-10-19 (later) the DM prepares the map's Pokemon and NPCs ahead of time too: the map's `creatures` ([{id,
    participant, position: {col, row, facing}, z, hidden}], adventure.js) are on it from the start -- a hidden one only on
    the DM's screens. It starts when the DM opens it for the players ("Allow player placement") or puts it on the table
    screen -- `settings`: the adventure settings to start with (adventure_settings)."""
    with _SESSION_LOCK:
        if load_state(conn).get('active'):
            raise ValueError('A battle is running -- the adventure can start once it has ended.')
        if not isinstance(m, dict):
            raise ValueError('Make the adventure map first')
        _take_paused_adventure(conn)  # (one left over from before can't come back over this one)
        state = copy.deepcopy(_EMPTY_STATE)
        state.update({'active': True, 'battleType': 'adventure', 'round': 0, 'log': [], 'logFile': _new_log_filename('adventure'),
                      'adventure': dict(_ADVENTURE_DEFAULTS)})
        _board_from_map(state['board'], m)
        if settings:
            _set_adventure_settings(state, {k: ('1' if v is True else '0' if v is False else v) for k, v in settings.items()})
        _log_event(state, 'session-start', text='Adventure started')
        board = state['board']
        cols, rows = board['grid']['cols'], board['grid']['rows']
        for creature in m.get('creatures') or []:
            if not isinstance(creature, dict):
                continue
            data = dict(creature.get('participant') or {})
            if not data.get('name'):
                continue
            data.update({'owner': DM_OWNER, 'id': str(creature.get('id') or '') or None, 'initiative': 0,
                         'status': 'spectating' if creature.get('hidden') else 'participating'})
            data.setdefault('side', 'enemy')
            _fill_species_size(conn, data)
            _add_participant(state, data)
            pid = data['id'] or next(reversed(state['participants']))
            pos = creature.get('position') or {}
            col, row = js_parse_int(pos.get('col')), js_parse_int(pos.get('row'))
            n = footprint_size(state['participants'][pid].get('size'))
            if col is None or row is None or not all(0 <= c < cols and 0 <= r < rows for c, r in footprint_cells(col, row, n)):
                continue
            board['tokens'][pid] = {'col': col, 'row': row, 'facing': (js_parse_int(pos.get('facing')) or 0) % 360,
                                    'z': js_parse_int(creature.get('z')) or 0}
            state['participants'][pid]['placed'] = True
        return _save_and_publish(conn, state)


def _clean_map_objects(objects, cols, rows):
    out = []
    for o in objects or []:
        if not isinstance(o, dict) or not _OBJECT_URL_RE.match(str(o.get('url') or '')):
            continue
        col, row = js_parse_int(o.get('col')), js_parse_int(o.get('row'))
        w, h = js_parse_int(o.get('w')) or 1, js_parse_int(o.get('h')) or 1
        if col is None or row is None or not (0 <= col < cols and 0 <= row < rows):
            continue
        crop = o.get('crop')
        if not (isinstance(crop, list) and len(crop) == 4 and all(isinstance(v, (int, float)) for v in crop)):
            crop = [0, 0, 1, 1]
        out.append({
            'id': str(o.get('id') or uuid.uuid4().hex[:8]), 'kind': str(o.get('kind') or ''), 'label': str(o.get('label') or ''),
            'url': o['url'], 'col': col, 'row': row, 'w': max(1, min(w, cols)), 'h': max(1, min(h, rows)),
            'rot': (js_parse_int(o.get('rot')) or 0) % 360, 'crop': [max(0.0, min(1.0, float(v))) for v in crop],
            'height': max(0, min(500, js_parse_int(o.get('height')) or 0)),
            **({'markKind': o['markKind']} if o.get('markKind') in MAP_MARK_KINDS else {}),
            # Hidden from the players until the DM reveals it (a trap, a hidden passage) -- their screens and the table's
            # leave it out (battle-map-grid.js's mapObjectsHtml); the DM's editor doesn't mark its squares meanwhile.
            **({'hidden': True} if o.get('hidden') else {}),
        })
    return out


def _clean_traps(traps, cols, rows):
    """The DM's traps (the map editor's Traps tool): marked squares, invisible to the players until revealed --
    [{id, name, note, cells: ["col,row", ...], revealed}]. Like a hidden object, a hidden trap is only left out of what the
    players' screens draw; nothing about it is enforced -- the DM is told when a creature walks onto one (battle-live.js)."""
    out = []
    for t in traps if isinstance(traps, list) else []:
        if not isinstance(t, dict):
            continue
        cells = sorted({str(c) for c in (t.get('cells') or []) if _in_grid(str(c), cols, rows)})
        if not cells:
            continue
        out.append({'id': str(t.get('id') or uuid.uuid4().hex[:8])[:40], 'name': str(t.get('name') or 'Trap')[:60],
                    'note': str(t.get('note') or '')[:300], 'cells': cells, 'revealed': bool(t.get('revealed'))})
    return out


def _ask_prompt(state, prompt_id, pid, kind, args_json, asked_by):
    """Puts a question for the player who controls `pid` on the session -- their device shows it (combat-wip.js's
    _answerPromptsForMe) and answers with prompt-answer; the asking device waits for that and then clears it. `args` is
    the popup's own settings as JSON (dice, text, DC...), passed through untouched."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    if kind not in ('roll', 'confirm', 'save', 'pick'):
        raise ValueError('Unknown prompt kind: ' + kind)
    state.setdefault('pendingPrompts', {})[prompt_id] = {
        'id': prompt_id, 'participantId': pid, 'owner': p.get('owner') or '', 'kind': kind,
        'args': json.loads(args_json), 'askedBy': asked_by, 'answered': False, 'answer': None,
    }


def _answer_prompt(state, prompt_id, answer_json):
    """The owner's answer (JSON: a number, true/false, a save outcome, or null for "closed without answering"). A prompt
    the asker already cleared (they entered it themselves) is ignored."""
    prompt = state.setdefault('pendingPrompts', {}).get(prompt_id)
    if not prompt or prompt['answered']:
        return
    prompt['answered'] = True
    prompt['answer'] = json.loads(answer_json) if answer_json not in (None, '') else None


# ---------------------------------------------------------------------------
# Load / save
# ---------------------------------------------------------------------------

def load_state(conn):
    row = conn.execute('SELECT json FROM combat_session WHERE id = 1').fetchone()
    return json.loads(row[0]) if row else dict(_EMPTY_STATE)


def _save_and_publish(conn, state):
    # Every saved state is newer than the one before (milliseconds, never repeating -- also across battles): a device
    # applies the answer to its own request at once and a live push of the same change later, and keeps only the newest.
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    state['version'] = max(now_ms, int(state.get('version') or 0) + 1)
    conn.execute(
        'INSERT INTO combat_session (id, json, updated_at) VALUES (1, ?, ?) '
        'ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at',
        (json.dumps(state), datetime.now(timezone.utc).isoformat()))
    conn.commit()
    live.publish({'type': 'combat', 'session': state})
    map_weather.session_changed(state)
    return {'status': 'success', 'data': state}


def _mutate(conn, fn):
    """Load -> apply fn in place -> save/publish. Every write action shares
    this active-session guard so a stray add-participant etc. after
    end-session fails loudly instead of silently resurrecting a session."""
    state = load_state(conn)
    if not state.get('active'):
        raise ValueError('No active combat session')
    _REQUEST.item_changes = []
    before, item_before = _concentrators_health(state), _item_health(state)
    fn(state)
    _check_concentration_after_damage(state, before)
    _sync_weather_types(state)
    _sync_items_off(state)
    _check_held_items(state, item_before)
    _save_item_changes(conn)
    return _save_and_publish(conn, state)


def _sync_weather_types(state):
    """Forecast: "in rain it becomes water-type, in harsh sunlight fire-type, in cold and snowy conditions ice-type, in
    all other conditions normal-type" -- kept in step after every change (weather set or gone, the holder moving into a
    weather zone, Air Lock / Cloud Nine joining) as a `type_changed` status of its own (`forecast`), which the type chart,
    STAB and the card's badge all read. Its species' own type needs no status."""
    for pid, p in state['participants'].items():
        statuses = p.setdefault('statuses', [])
        mine = [s for s in statuses if s.get('kind') == 'condition' and s.get('apply') == 'type_changed' and s.get('forecast')]
        hit = abilities.weather_type(state, pid, p) if p.get('status') == 'participating' else None
        want, ab = None, hit[0] if hit else (mine[0].get('moveName') if mine else '')
        if hit:
            base = {str(p.get(k) or '').lower() for k in ('type1', 'type2')} - {''}
            want = hit[1] if base != {hit[1].lower()} else None
        if want == (mine[0].get('value') if mine else None):
            continue
        for s in mine:
            statuses.remove(s)
        if want:
            statuses.append({'id': uuid.uuid4().hex[:8], 'kind': 'condition', 'apply': 'type_changed', 'value': want,
                             'forecast': True, 'fromAbility': True, 'moveName': ab, 'sourceId': pid, 'sourceName': p.get('name'),
                             'ends': [], 'appliedRound': state.get('round')})
        if hit:
            _log_event(state, 'ability', text=f"{p.get('name')}'s {ab}: it's {want or hit[1]}-type now", actorId=pid, actorName=p.get('name'))


# ---------------------------------------------------------------------------
# Battle log
# ---------------------------------------------------------------------------

def _new_log_filename(battle_type):
    """One file per battle session, named at create-session time so every
    event this session logs (including this very first one) lands in the
    same file. Timestamp down to the second is enough to never collide --
    only one session is ever active at a time."""
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    return f'{stamp}-{battle_type}.jsonl'


def _append_log_file(state, entry):
    """Mirrors one log entry to BATTLE_LOG_DIR/<state['logFile']> as a JSON
    Lines file (one JSON object per line -- greppable, tailable, and never
    needs the whole file parsed just to add a line). Opened/closed fresh
    per entry rather than held open, so this survives the server process
    restarting mid-battle same as everything else in this module. Never
    raises -- a disk hiccup shouldn't take down the battle itself, only the
    (secondary, for-later-review) file copy of it."""
    filename = state.get('logFile')
    if not filename:
        return
    try:
        os.makedirs(BATTLE_LOG_DIR, exist_ok=True)
        with open(os.path.join(BATTLE_LOG_DIR, filename), 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry) + '\n')
    except OSError:
        pass


def _log_event(state, event_type, text, actorId=None, actorName=None, targetId=None, targetName=None, **extra):
    """Appends one entry to the shared battle log (kept in the session state
    for the live popup, and mirrored to disk -- see _append_log_file -- for
    looking back after the session ends) and returns it. `text` is the
    human-readable line every viewer's log popup shows verbatim -- generated
    here (not left to the frontend) so there's one source of truth for what
    an event says, same reasoning as everything else this module computes
    server-side rather than trusting duplicated client logic. `extra` holds
    whatever structured fields are useful for a given event_type (amount,
    multiplier, moveType, vpCost, ...) for future move-logic queries (see
    _damage_taken_this_round below) without forcing every event type into
    one fixed shape. Deliberately uncapped -- see the 'log' field's own
    comment on _EMPTY_STATE."""
    entry = {
        'id': uuid.uuid4().hex[:8],
        'round': state.get('round', 0),
        # Whose turn it was when this happened -- Echoed Voice's "until the start of your next turn" window
        # needs the position within a round, not just the round.
        'turnIndex': state.get('turnIndex', 0),
        'ts': datetime.now(timezone.utc).isoformat(),
        'type': event_type,
        'text': text,
        'actorId': actorId, 'actorName': actorName,
        'targetId': targetId, 'targetName': targetName,
        **extra,
    }
    if getattr(_REQUEST, 'hide_log', False):
        entry['hidden'] = True  # the DM's "Hide from the battle log" -- see handle()
    state.setdefault('log', []).append(entry)
    _append_log_file(state, entry)
    return entry


def _damage_taken_this_round(state, pid):
    """Total damage `pid` has taken since the current round began, read
    straight from the shared log -- for move logic that needs to know "was
    this target already hit this round" (e.g. a move whose effect changes
    if the target took damage earlier in the round). Not called from
    anywhere yet; this is the scaffolding for that per-move logic once it
    exists, not a feature on its own."""
    round_now = state.get('round', 0)
    return sum(
        entry.get('amount', 0) for entry in state.get('log', [])
        if entry.get('round') == round_now and entry.get('type') == 'damage' and entry.get('targetId') == pid
    )


def _damage_taken_since(state, pid, since_log_id):
    """Total damage `pid` has taken from the log entry AFTER `since_log_id`
    onward -- Bide's own tally (see _bide_use), the general-purpose cousin
    of _damage_taken_this_round above (an arbitrary marker instead of "this
    round"). 0 if the marker itself isn't found (a stale id from a log that
    somehow got reset -- shouldn't happen, the log is append-only and never
    trimmed, but never worth raising over)."""
    log = state.get('log', [])
    idx = next((i for i, entry in enumerate(log) if entry.get('id') == since_log_id), None)
    if idx is None:
        return 0
    return sum(
        entry.get('amount', 0) for entry in log[idx + 1:]
        if entry.get('type') == 'damage' and entry.get('targetId') == pid
    )


def _bide_use(state, pid, hold=False):
    """Bide's own two-phase toggle -- the client always calls this same
    action regardless of which phase it's in, and reads the resulting
    participant record to tell which one just happened (bideChargingSinceLogId
    now set = just activated, pendingBideDamage now set = just resolved --
    see combat-wip.js's _syncLocalCombatState). Not activated: starts
    tracking, logs it, no damage yet -- a self-only use, same authority
    check as any other on-turn action, no target/VP handling here (that's
    apply-damage's own job once the resolved attack actually goes through
    target-picker). Already charging: `hold` (10th level+ only, checked
    client-side against the combatant's own level -- this function only
    enforces the "just once" part) leaves the marker untouched -- charging
    just keeps going, letting more damage accumulate, the move's own
    "chance to add additional damage" if you wait -- rather than resolving.
    Otherwise sums damage taken since that marker (_damage_taken_since),
    doubles it, and clears the marker."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")

    since_id = participant.get('bideChargingSinceLogId')
    if not since_id:
        entry = _log_event(state, 'bide-activate', text=f"{participant['name']} braces, waiting to strike back",
                            actorId=pid, actorName=participant['name'])
        participant['bideChargingSinceLogId'] = entry['id']
        participant['pendingBideDamage'] = None
        participant['bideHeld'] = False
    elif hold:
        if participant.get('bideHeld'):
            raise ValueError('Bide can only be held for one extra turn')
        participant['bideHeld'] = True
        _log_event(state, 'bide-hold', text=f"{participant['name']} holds Bide for one more turn",
                   actorId=pid, actorName=participant['name'])
    else:
        taken = _damage_taken_since(state, pid, since_id)
        dealt = taken * 2
        participant['bideChargingSinceLogId'] = None
        participant['pendingBideDamage'] = dealt
        participant['bideHeld'] = False
        _log_event(state, 'bide-resolve',
                   text=f"{participant['name']} unleashes Bide for {dealt} damage ({taken} taken while charging)",
                   actorId=pid, actorName=participant['name'], amount=dealt)


def _last_log_event_for(state, pid, types=None):
    """Most recent log entry where `pid` is the actor or the target
    (optionally restricted to `types`), or None. Same "scaffolding for
    future move logic" status as _damage_taken_this_round above."""
    for entry in reversed(state.get('log', [])):
        if types is not None and entry.get('type') not in types:
            continue
        if entry.get('actorId') == pid or entry.get('targetId') == pid:
            return entry
    return None


def _play_animation(conn, pid, species):
    """Fire-and-forget: tells every connected screen (namely the display
    module) to play a species' battle animation clip right now. Doesn't
    touch combat_session at all -- this is a cue, not state, so there's
    nothing to persist or to hand a client that connects after the fact."""
    state = load_state(conn)
    if not state.get('active'):
        raise ValueError('No active combat session')
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    live.publish({
        'type': 'combat-animation',
        'participantId': pid,
        'species': species or participant['name'],
    })
    return {'status': 'success'}


def _hover_token(conn, pid, col, row):
    """Fire-and-forget, same shape as _play_animation -- a live "here's where
    I'm currently considering placing this token" preview during the
    placement step (see combat-wip.js's placement screen), not persisted
    state. col/row both None means "stopped hovering," which the client
    renders as clearing the ghost token."""
    state = load_state(conn)
    if not state.get('active'):
        raise ValueError('No active combat session')
    if pid not in state['participants']:
        raise ValueError('Unknown participant: ' + pid)
    live.publish({'type': 'combat-hover', 'participantId': pid, 'col': col, 'row': row})
    return {'status': 'success'}


def _find_move(conn, move_name):
    """The move as the app reads it (gamedata.moves: {name, type, moveStat, action, vpCost, ...}). None for an
    unrecognized name (a still-being-typed custom/homebrew move), which callers treat as "no VP cost, no type
    multiplier" rather than an error -- unrecognized shouldn't hard-block a turn."""
    return gamedata.find_move(move_name)


def _clamp_type_multiplier(raw):
    """This table's ruleset deliberately has no x4/x0.25 stacking for a
    double-weak/double-resist dual-type target -- only four outcomes exist:
    no effect (0), not very effective (0.5), neutral (1), super effective
    (2), regardless of how the two types' chart values would otherwise
    multiply out. Collapses whatever gamedata.type_matchups'
    multiplicative chart produced (0, 0.25, 0.5, 1, 2, or 4) into that set."""
    if raw <= 0:
        return 0
    if raw < 1:
        return 0.5
    if raw > 1:
        return 2
    return 1


# One-step-better order for an escalating resistance grant (Iron Defense, Mud
# Sport): vulnerable -> normal -> resistant -> immune, never worse, never more
# than one step regardless of how favorable the matchup already was.
_MULT_LADDER = (2, 1, 0.5, 0)


def _bump_one_step_better(mult):
    try:
        idx = _MULT_LADDER.index(mult)
    except ValueError:
        idx = 1  # an unrecognized value is treated as normal before bumping
    return _MULT_LADDER[min(idx + 1, len(_MULT_LADDER) - 1)]


def _immunity_ignored(attacker, target, attack_type):
    """Foresight/Odor Sleuth (an ATTACKER-side `ignore_immunities` condition, value = comma-
    separated attack types) and Miracle Eye (a TARGET-side `immunities_relinquished`, any type,
    only meaningful on a Dark/Ghost target) both make a type-chart immunity (0x) not count."""
    for s in _statuses_of(attacker or {}):
        if s.get('kind') == 'condition' and s.get('apply') == 'ignore_immunities':
            types = [t.strip().upper() for t in str(s.get('value') or '').split(',')]
            if str(attack_type).upper() in types:
                return True
    return any(s.get('kind') == 'condition' and s.get('apply') == 'immunities_relinquished' for s in _statuses_of(target or {}))


def _type_multiplier(conn, attack_type, defend_type1, defend_type2, target=None, attacker=None):
    """Reuses game-data/type-effectiveness's own chart lookup
    (gamedata.type_matchups: {attacking type: multiplier} against the
    defending types), then clamps attack_type's to this game's
    four-outcome ruleset (see _clamp_type_multiplier). Defaults to 1
    (neutral) whenever any type is missing/unrecognized, same as an untyped
    participant or an off-chart move should behave.

    `target` (the defending participant, optional -- only the two live combat
    callers have one to pass) layers three live `condition` statuses on top:
    `type_changed` (Camouflage/Conversion/Reflect Type) swaps in a different
    defend_type1/2 entirely before the chart lookup even runs; `granted_immunity`
    (Magnet Rise: "immune to ground moves", flat, ignores the actual matchup) forces
    0 outright when its `value` matches attack_type; `resistance_upgrade` (Iron
    Defense's `value:"all"`, Mud Sport's `value:"Electric"`) bumps the RESULT one
    step better (_bump_one_step_better) when it applies, on top of whatever the
    chart already said -- several sources each bump their own step, compounding."""
    statuses = (target or {}).get('statuses', []) if target else []
    for s in statuses:
        if s.get('kind') == 'condition' and s.get('apply') == 'type_changed' and s.get('value'):
            defend_type1 = s['value']
            defend_type2 = s.get('value2')
            break
    if not attack_type or not defend_type1:
        return 1
    matchups = gamedata.type_matchups(defend_type1, defend_type2)
    attack = next((t for t in matchups if t.upper() == str(attack_type).upper()), None)
    if attack is None:
        return 1
    raw = matchups[attack]
    if raw == 0 and (attacker or target) and _immunity_ignored(attacker, target, attack_type):
        # "...ignore any immunities granted by their type. If the secondary type gives it
        # vulnerability or resistance, it follows the secondary type for that effect": rate each
        # defending type on its own and let an immune one count as neutral.
        raw = 1
        for single in (defend_type1, defend_type2):
            if not single:
                continue
            single_raw = gamedata.type_matchups(single).get(attack, 1)
            raw *= single_raw if single_raw != 0 else 1
    result = _clamp_type_multiplier(raw)
    for s in statuses:
        if s.get('kind') != 'condition':
            continue
        if s.get('apply') == 'granted_immunity' and str(s.get('value') or '').upper() == str(attack_type).upper():
            return 0
        if s.get('apply') == 'resistance_upgrade':
            v = s.get('value')
            if str(attack_type).upper() in {str(x).upper() for x in s.get('exceptTypes') or ()}:
                continue  # Between Worlds: "resistance to all damage except psychic and fairy"
            if v == 'all' or (v and str(v).upper() == str(attack_type).upper()):
                result = _bump_one_step_better(result)
    return result


def _use_move(conn, pid, move_name, target_id, dice_roll, species):
    """The generic move-use mechanic every move shares: spend the user's VP
    (overflow drains their own HP -- see _apply_move), then optionally
    convert a manually-rolled dice number into damage against a target via
    type effectiveness. Also fires the same animation cue play-animation
    does, so using a move for real is what actually drives the display
    module now instead of only the WIP page's manual test button."""
    move = _find_move(conn, move_name)
    vp_cost = (js_parse_int(move['vpCost']) or 0) if move else 0
    move_type = move['type'] if move else ''

    outcome = {}
    result = _mutate(conn, lambda s: outcome.update(
        _apply_move(conn, s, pid, move_name, vp_cost, target_id, dice_roll, move_type)))
    result.update(outcome)
    # The display screen's animation is cued by the player's app as its own starts (play-animation) -- cued here it came
    # only after the app's animation had finished, and once per target of an area move.
    return result


# ---------------------------------------------------------------------------
# Mutators
# ---------------------------------------------------------------------------

def _add_participant(state, data):
    if data.get('side') not in ('player', 'enemy'):
        raise ValueError('side must be player or enemy')
    status = data.get('status', 'participating')
    if status not in ('participating', 'spectating'):
        raise ValueError('status must be participating or spectating')
    owner = data.get('owner') or ''
    if status == 'participating':  # (a benched Pokemon isn't on the map -- the adventure's Switch adds one any time)
        _check_adventure_allows(state, {'owner': owner}, 'canJoin')
    if owner and owner != DM_OWNER and not data.get('id'):
        # A player's join sent again -- retried after a lost answer, or tapped again after one that broke halfway: the
        # trainer (and a Pokemon of the same name) they already have in the battle isn't added a second time. (The DM may
        # have several of a kind, so its creatures are always added.)
        same = next((p for p in state['participants'].values() if (p.get('owner') or '') == owner
                     and p.get('combatantType') == data.get('combatantType')
                     and (data.get('combatantType') == 'trainer' or p.get('name') == data.get('name'))), None)
        if same:
            return
    pid = data.get('id') or uuid.uuid4().hex[:8]
    state['participants'][pid] = {
        'id': pid,
        'side': data['side'],
        'name': data.get('name', 'Unknown'),
        'image': data.get('image', ''),
        'currentHP': data.get('currentHP', 0),
        'maxHP': data.get('maxHP', 0),
        'currentVP': data.get('currentVP', 0),
        'maxVP': data.get('maxVP', 0),
        # Defending types for this participant, used by use-move's type-
        # effectiveness damage calc. Blank means "no chart data" -- treated
        # as neutral (1x), same as an off-chart move (see _type_multiplier).
        'type1': data.get('type1', ''),
        'type2': data.get('type2', ''),
        # Which logged-in trainer this belongs to (combat-wip.js's "Join as
        # yourself" flow sets this to the trainer's own name for both
        # themselves and their Pokemon). Blank for DM-added freeform enemies
        # -- nobody "owns" those. Used client-side to gate battle-map token
        # movement to your own participants; not enforced server-side here,
        # same trust model as this file's other DM-facing actions (no
        # per-caller auth beyond Tailscale network membership).
        'owner': data.get('owner', ''),
        # The rolled d20 + initiative-score total from combat.js's reused
        # Initiative phase (see js/pages/combat.js's attachInitiativeListeners
        # onComplete). None means "no roll yet" -- _rebuild_turn_order appends
        # those after everyone who has rolled, same as a DM-added enemy with
        # no initiative today.
        'initiative': data.get('initiative'),
        # Its initiative score (the d20 is added to it) -- the roll asked for by _carry_players_in
        'initiativeScore': data.get('initiativeScore'),
        # Shown on the external display screen alongside name/HP/VP (see
        # display.js) -- purely informational, no gameplay effect server-side.
        'level': data.get('level'),
        # Battle-map footprint hint -- a freeform sheet value (Tiny/Small/
        # Large/Huge/...), not a fixed enum here, same trust model as
        # type1/type2 above. Blank for trainers and freeform enemies (both
        # always 1x1 -- see footprintForSize in battle-map-grid.js, the
        # only place this is actually interpreted).
        'size': data.get('size', ''),
        # Movement tracker -- [{type, ft}, ...] (see combat.js's
        # buildTrainerCombatant/buildPokemonCombatant, the source of truth
        # this mirrors, same relationship as combatantType's own comment
        # below). Empty for anything added before this existed, or a DM's
        # freeform enemy -- move-token skips enforcement entirely then, same
        # "missing means untracked" convention as combatantType/hasStatBlock.
        'speeds': data.get('speeds', []),
        # Bide's own two-phase state (see _bide_use) -- bideChargingSinceLogId
        # is the log entry id marking when charging started (None when not
        # charging), pendingBideDamage is the computed payoff once resolved
        # (None until then), bideHeld is the 10th-level "held for one extra
        # turn" flag (see move-effects-schema.md's own Bide note) -- allowed
        # once per charge, reset back to False on the NEXT activation.
        # Blank/None/False for every other move -- this is only ever touched
        # by the bide-use action.
        'bideChargingSinceLogId': None,
        'pendingBideDamage': None,
        'bideHeld': False,
        # Feet moved so far THIS turn, against whichever of the above types
        # move-token's own caller picked -- a single shared budget (5e's own
        # rule for a creature switching between multiple speeds: distance
        # already moved counts against every type's own max, not a separate
        # pool per type). Reset at the start of this participant's own next
        # turn (see _advance_turn).
        'movementUsed': 0,
        # Full stat block -- PvP only in practice (combatantToParticipant
        # only ever sends these for a trainer's own "join as yourself"
        # flow; a PvE freeform enemy never has them, side='enemy' stays
        # exactly as minimal as before). The user's explicit call: no
        # reason to hide a PvP opponent's stats from the app itself, since
        # every human at the table already sees them on paper anyway.
        # Lets every device compute things that need an arbitrary
        # participant's own numbers (a move's DC, an ability check) --
        # not just the ones it owns, unlike everything else in this
        # participant record before now. combatantType distinguishes the
        # trainer vs pokemon field shape (see combat.js's
        # buildTrainerCombatant/buildPokemonCombatant, the source of
        # truth this mirrors) since the two differ slightly (item/
        # abilities/stabBonusValue only make sense for a pokemon).
        # None (not present) for anything added before this existed, or a
        # DM's freeform enemy -- see hasStatBlock in combat-wip.js's
        # _syncLocalCombatState for how a missing block degrades.
        'combatantType': data.get('combatantType'),
        'speciesName': data.get('speciesName', ''),
        'nature': str(data.get('nature') or ''),  # a DM Pokemon's -- registered with it when it's caught
        'npcId': str(data.get('npcId') or ''),  # an NPC trainer from the DM's NPC library (the adventure's "Start encounter")
        # A DM Pokemon's NPC trainer (its participant id): the trainer's party -- they switch with each other (_trainer_of)
        'trainerId': str(data.get('trainerId') or ''),
        # Moves the DM gave it mid-battle (battle-live.js's Edit) -- a player's device adds them to its own copy
        'dmAddedMoves': [str(m) for m in (data.get('dmAddedMoves') or []) if str(m).strip()],
        'ac': data.get('ac'), 'baseAc': data.get('baseAc'), 'critMod': data.get('critMod', 0),
        'proficiency': data.get('proficiency'), 'stabBonusValue': data.get('stabBonusValue'),
        'str': data.get('str'), 'dex': data.get('dex'), 'con': data.get('con'),
        'int': data.get('int'), 'wis': data.get('wis'), 'cha': data.get('cha'),
        'strMod': data.get('strMod'), 'dexMod': data.get('dexMod'), 'conMod': data.get('conMod'),
        'intMod': data.get('intMod'), 'wisMod': data.get('wisMod'), 'chaMod': data.get('chaMod'),
        # The lists as lists (battle_lists.py) -- [{slot, name, description}] and names -- whatever the app sent.
        'abilities': battle_lists.ability_list(data.get('abilities')), 'item': data.get('item', ''),
        'moves': data.get('moves', []),
        'savingThrows': battle_lists.name_list(data.get('savingThrows')),
        **dict(zip(('skills', 'expertise'), battle_lists.split_expertise(data.get('skills'), data.get('expertise')))),
        # Whether this participant has been placed on the battle map through
        # the (per-player) placement step -- see confirm-placement below.
        # Only ever checked client-side against a participant's own `owner`
        # (has *this* device's trainer finished placing everyone they own?),
        # so a freeform enemy's flag never actually gates anything; it just
        # starts false like everyone else rather than needing a special case.
        'placed': False,
        'status': status,
        'reactionUsed': False,
        # Hold Action (_hold_action): an action kept from its own turn, usable until its next turn starts.
        'heldAction': False,
        # One bonus action per round, same cycle as the reaction: spent by use-bonus-action, refreshed when
        # this participant's own turn comes round again (see _advance_turn).
        'bonusActionUsed': False,
        # Live effects on this participant (conditions, stat modifiers,
        # advantage/disadvantage) -- see the status section below and
        # move-effects-schema.md. Older participants may lack the key;
        # every reader goes through _statuses_of.
        'statuses': [],
        # Meaningful for side='enemy' only -- allies are always fully visible
        # to their own team. DM toggles these per-enemy from the DM console
        # (see VISIBILITY_DEFAULTS for each field and where it starts).
        'visibility': dict(VISIBILITY_DEFAULTS),
    }
    if status == 'participating':
        _apply_switch_heal(state, state['participants'][pid])
        _entered_battle(state, state['participants'][pid])
    _rebuild_turn_order(state)
    joined = state['participants'][pid]
    # A DM creature that joins hidden is a surprise -- its join is logged hidden (the players' screens leave it out).
    secret = {'hidden': True} if status != 'participating' and (joined.get('owner') or DM_OWNER) == DM_OWNER and state.get('battleType') != 'pvp' else {}
    # actorOwner: whose it is -- the Admin module's battle logs name a battle after the players in it
    _log_event(state, 'join', text=f"{joined['name']} joined the battle", actorId=pid, actorName=joined['name'],
               actorOwner=joined.get('owner') or '', **secret)


def _drop_pending_switch_involving(state, ids):
    """A switch held on a reaction window (see _switch_pokemon) is dropped the moment a Pokemon it involves leaves the battle."""
    ps = state.get('pendingSwitch')
    if ps and (ps['outId'] in ids or ps['inId'] in ids):
        state['pendingSwitch'] = None


def _end_source_leaves(state, pid):
    """`pid` left the battle (switched out, benched, removed): every status it put on someone that lasts "while the user remains
    in battle" (`ends: [{type: 'source_leaves'}]` -- Spirit Shackle, Thousand Waves) ends."""
    name = (state['participants'].get(pid) or {}).get('name') or 'its source'
    for p in state['participants'].values():
        for s in list(_statuses_of(p)):
            if s.get('sourceId') == pid and any(e.get('type') == 'source_leaves' for e in s.get('ends') or []):
                _expire_status(state, p, s, f'{name} left the battle')


def _entered_battle(state, participant):
    """Remembers the round a creature came into the battle (Fake Out / First Impression: "only usable in the first round you
    are in combat"). Before the battle starts that is round 1."""
    participant['enteredRound'] = state['round'] if state.get('started') else 1
    _ability_auto(state, participant['id'], 'enter_battle')  # Drizzle & co., Frisk & co., Disguise


# What the DM console's aftermath needs to know of everyone who was in a PvE battle (see _remember_battle).
_MEMORY_FIELDS = ('id', 'name', 'owner', 'side', 'combatantType', 'speciesName', 'nature', 'level', 'image', 'item', 'size',
                  'type1', 'type2', 'dex', 'currentHP', 'maxHP', 'currentVP', 'maxVP', 'status')


def _battle_memory(p, **flags):
    return {**{k: p.get(k) for k in _MEMORY_FIELDS}, **flags}


def _remember_battle(conn, state):
    """A PvE battle that just ended, kept for the DM console's aftermath (dm_state 'last-battle'): its rounds, everyone
    who was in it -- including whoever left or was caught before the end (state['departed']) -- and the log's lines.
    The next PvE battle to end replaces it (the DM's finished ones are kept in dm_battles -- js/dm/encounters.js).
    `logFile`: its whole log (the Post battle's 💥 Impact reads it); `encounter`: the encounter in play -- this battle's,
    as none can be put in play while a battle runs -- so Finish battle knows which one to take out of play."""
    if state.get('battleType') != 'pve':
        return
    everyone = {pid: p for pid, p in (state.get('departed') or {}).items()}
    everyone.update({pid: _battle_memory(p) for pid, p in state.get('participants', {}).items()})
    now = datetime.now(timezone.utc).isoformat()
    row = conn.execute("SELECT json FROM dm_state WHERE key = 'encounter-run'").fetchone()
    try:
        run = json.loads(row[0]) if row and row[0] else None
    except ValueError:
        run = None
    encounter = ({k: run.get(k) for k in ('encounterId', 'name', 'notes', 'noteCategories')}
                 if isinstance(run, dict) and run.get('encounterId') else None)
    memory = {
        'id': 'bat' + uuid.uuid4().hex[:10],
        'endedAt': now, 'round': state.get('round'), 'started': bool(state.get('started')),
        'participants': list(everyone.values()),
        'log': [e['text'] for e in (state.get('log') or [])[-200:] if e.get('text')],
        'logFile': state.get('logFile'),
        'encounter': encounter,
        'done': False,
    }
    conn.execute('INSERT OR REPLACE INTO dm_state (key, json, updated_at) VALUES (?, ?, ?)',
                 ('last-battle', json.dumps(memory), now))
    conn.commit()


def _remove_participant(state, pid):
    if pid in state['participants'] and pid not in state.setdefault('departed', {}):
        state['departed'][pid] = _battle_memory(state['participants'][pid], left=True)
    _end_source_leaves(state, pid)
    if (state.get('pendingForcedSwitch') or {}).get('pokemonId') == pid:
        state['pendingForcedSwitch'] = None
    state['participants'].pop(pid, None)
    state['board']['tokens'].pop(pid, None)
    _drop_pending_switch_involving(state, {pid})
    _rebuild_turn_order(state)


def _leave_session(conn, owner, log_file=''):
    """combat-wip.js's End Battle button: removes only the calling trainer's
    own participants instead of end-session's blunt reset-for-everyone, so
    one player leaving doesn't throw everyone else out of a fight still in
    progress. A DM's enemies have owner='' (freeform) or DM_OWNER (the DM
    console), so they never count as a "player" here -- once no participant
    with a real player owner is left, the session has no players left in it
    either, and actually ends the same way end-session does."""
    state = load_state(conn)
    if not state.get('active'):
        return {'status': 'success', 'data': state}
    if log_file and state.get('logFile') != log_file:
        # Pressed for a battle that has already ended -- the session is the adventure again (playtest 2026-12-02: every
        # player's End Battle, a moment after the DM's, took their creatures off the adventure map it had put them on)
        return {'status': 'success', 'data': state}
    if owner:
        leaving = {pid for pid, p in state['participants'].items() if p.get('owner') == owner}
        _drop_pending_switch_involving(state, leaving)
        for pid in leaving:
            _end_source_leaves(state, pid)
        if (state.get('pendingForcedSwitch') or {}).get('pokemonId') in leaving:
            state['pendingForcedSwitch'] = None
        for pid in leaving:
            state.setdefault('departed', {})[pid] = _battle_memory(state['participants'][pid], left=True)
            spot = state['board']['tokens'].get(pid)
            if spot and state.get('fromAdventureMap'):  # on the adventure where they left it (_battle_onto_adventure)
                state.setdefault('leftOnMap', []).append({'participant': copy.deepcopy(state['participants'][pid]),
                                                          'token': copy.deepcopy(spot)})
            state['participants'].pop(pid, None)
            state['board']['tokens'].pop(pid, None)
        _log_event(state, 'leave', text=f"{owner} left the {'adventure' if state.get('battleType') == 'adventure' else 'battle'}", actorName=owner)
    if state.get('battleType') == 'adventure':
        return _save_and_publish(conn, state)  # the DM's: it runs until the DM ends it, players or not
    if not any(p.get('owner') and p.get('owner') != DM_OWNER for p in state['participants'].values()):
        _log_event(state, 'session-end', text='Battle ended (all players left)')
        _remember_battle(conn, state)
        return _save_and_publish(conn, _after_battle(conn, state))  # the adventure it interrupted, back
    _rebuild_turn_order(state)
    return _save_and_publish(conn, state)


def _set_status(state, pid, status):
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    was = participant.get('status')
    participant['status'] = status
    # The DM hides / reveals one of its creatures (the DM console's 🙈 / 👁): a hidden one is left off every screen but
    # the DM's (combat-visibility.js's redactForViewer); revealing it is what the table notices.
    if was != status and (participant.get('owner') or DM_OWNER) == DM_OWNER and state.get('battleType') != 'pvp':
        if status == 'participating':
            _log_event(state, 'appears', text=f"{participant['name']} appears!", actorId=pid, actorName=participant['name'])
        else:
            _log_event(state, 'hidden', text=f"The DM hid {participant['name']}", actorId=pid, actorName=participant['name'], hidden=True)
    if status == 'participating':
        _apply_switch_heal(state, participant)
        if was != 'participating':
            _entered_battle(state, participant)
    elif was == 'participating':
        _end_source_leaves(state, pid)
        if (state.get('pendingForcedSwitch') or {}).get('pokemonId') == pid:
            state['pendingForcedSwitch'] = None
    _rebuild_turn_order(state)


def _note_faint(participant, old_hp):
    """Remembers how much HP a participant had when it dropped to 0 or below -- Healing Wish passes on "an amount of HP equal to
    what the user lost by fainting"."""
    if old_hp is not None and old_hp > 0 and participant.get('currentHP', 0) <= 0:
        participant['hpBeforeFaint'] = old_hp


SWITCH_RANGE_CELLS = 4  # a Pokemon sent out lands within 20ft of its trainer


def _trainer_of(state, p):
    """The trainer participant a Pokemon belongs to: an NPC trainer's own (`trainerId`, the DM's), or the player's trainer
    (same owner). None for a wild Pokemon, or a trainer who isn't in the battle."""
    if p.get('trainerId'):
        return state['participants'].get(p['trainerId'])
    owner = p.get('owner') or ''
    if not owner or owner == DM_OWNER:
        return None
    return next((x for x in state['participants'].values() if x.get('combatantType') == 'trainer' and (x.get('owner') or '') == owner), None)


def _switch_placement(state, out, inn, col=None, row=None):
    """Where the incoming Pokemon appears on the map: a free tile within 20ft of its trainer (the trainer's own token), its whole
    footprint on the board and clear of every other token. `col`/`row` are the tile the player chose (validated here); without
    them the free tile nearest the outgoing Pokemon is used. A trainer with no token leaves only the board and occupancy rules.
    None when nothing is on the map at all (no tokens to place against)."""
    tokens = state['board']['tokens']
    out_token = tokens.get(out['id'])
    trainer = _trainer_of(state, out)  # (an NPC trainer's Pokemon: that trainer, not any of the DM's)
    if trainer and trainer['id'] not in tokens:
        trainer = None
    if not out_token and not trainer and col is None:
        return None
    cols, rows = state['board']['grid']['cols'], state['board']['grid']['rows']
    size = footprint_size(inn.get('size'))
    occupied = set()
    for pid, t in tokens.items():
        if pid == out['id']:
            continue  # its tile is about to be free
        occupied.update(footprint_cells(t['col'], t['row'], footprint_size((state['participants'].get(pid) or {}).get('size'))))
    trainer_token = tokens[trainer['id']] if trainer else None
    # The DM's blocked squares (a wall, deep water...) can't be landed on -- unless it floats over them.
    blocked = set() if is_levitating(inn) else {cell for cell, kind in _map_marks(state).items() if kind == 'blocked'}

    def legal(c, r):
        cells = footprint_cells(c, r, size)
        if any(not (0 <= cc < cols and 0 <= rr < rows) for cc, rr in cells):
            return False
        if any(cell in occupied or f'{cell[0]},{cell[1]}' in blocked for cell in cells):
            return False
        if trainer_token and min(max(abs(cc - trainer_token['col']), abs(rr - trainer_token['row'])) for cc, rr in cells) > SWITCH_RANGE_CELLS:
            return False
        return True

    if col is not None and row is not None:
        if not legal(col, row):
            raise ValueError('That tile is more than 20ft from the trainer, occupied, blocked, or off the map')
        return {'col': col, 'row': row}
    anchor = out_token or trainer_token
    best = None
    for c in range(cols):
        for r in range(rows):
            if legal(c, r):
                d = max(abs(c - anchor['col']), abs(r - anchor['row']))
                if best is None or d < best[0]:
                    best = (d, c, r)
    if not best:
        raise ValueError('There is no free tile within 20ft of the trainer to send the Pokemon out to')
    return {'col': best[1], 'row': best[2]}


def _adventure_switch(state, out_id, in_id):
    """Switching on the adventure map (the user's call, 2026-12-02: tap the trainer -> Switch Pokemon): no turns, no
    reactions, no switch-in effects -- the Pokemon called back goes to the bench (status 'spectating', off the map) and the
    one sent out stands on a free square near the trainer (_switch_placement: the nearest to the one called back, or to
    the trainer when none is out). Held back only by the DM's "moving paused"."""
    if state.get('battleType') != 'adventure':
        raise ValueError("Only on the adventure map -- in a battle, Switch is on the trainer's card")
    inn = state['participants'].get(in_id)
    if not inn or inn.get('combatantType') != 'pokemon':
        raise ValueError('Unknown Pokemon')
    owner = inn.get('owner') or ''
    if not owner or owner == DM_OWNER:
        raise ValueError("Only a player's own Pokemon can be sent out here")
    if inn.get('status') == 'participating':
        raise ValueError(f"{inn['name']} is already out")
    out = state['participants'].get(out_id) if out_id else None
    if out_id and (not out or (out.get('owner') or '') != owner or out.get('combatantType') != 'pokemon'
                   or out.get('status') != 'participating'):
        raise ValueError("That Pokemon isn't one of yours on the map")
    _check_adventure_allows(state, inn, 'canMove')
    tokens = state['board']['tokens']
    place = _switch_placement(state, out or {'id': None, 'owner': owner}, inn)
    facing = (tokens.get(out_id) or {}).get('facing', 0) if out else 0
    if out:
        out['status'] = 'spectating'
        tokens.pop(out_id, None)
    inn['status'] = 'participating'
    if place:
        tokens[in_id] = {'col': place['col'], 'row': place['row'], 'facing': facing, 'z': 0}
        inn['placed'] = True
    _log_event(state, 'switch', text=f"{owner} {'calls back ' + out['name'] + ' and ' if out else ''}sends out {inn['name']}",
               actorId=in_id, actorName=inn['name'])


def _switch_pokemon(state, out_id, in_id, pass_statuses=False, col=None, row=None, move_name=None):
    """Swaps one of a trainer's Pokemon out for another: the outgoing one goes to the bench (status 'spectating', keeping its HP,
    VP and statuses), the incoming one is sent out onto a free tile within 20ft of the trainer (chosen by the player, `col`/`row`)
    and takes the outgoing one's slot in the turn order. `pass_statuses` is Baton Pass: every status on the outgoing Pokemon goes
    to the newcomer. A Pokemon that can't be switched out (Ingrain's `trapped`) is refused.

    A switch-out is itself a reaction trigger -- Pursuit may attack the Pokemon as it leaves, Block may stop the switch -- so when a
    hostile creature could react, the swap waits (`pendingSwitch`) while a `switch_out` window is open with the Pokemon still on
    the map, and happens when the window closes (see _finish_pending_switch). With nobody able to react it happens straight away.
    The shared tool had no switching before this -- only the legacy local combat page did."""
    out, inn = state['participants'].get(out_id), state['participants'].get(in_id)
    if not out or not inn:
        raise ValueError('Unknown participant')
    if out_id == in_id:
        raise ValueError("That Pokemon is already in the battle")
    owner = out.get('owner')
    if not owner or inn.get('owner') != owner:
        raise ValueError('Both Pokemon must belong to the same trainer')
    if owner == DM_OWNER:
        # The DM's: only an NPC trainer's party switch, with each other -- a wild Pokemon has no one to switch with
        if not out.get('trainerId'):
            raise ValueError(f"{out['name']} is a wild Pokemon -- only a trainer's Pokemon can be switched")
        if inn.get('trainerId') != out.get('trainerId'):
            raise ValueError('Both Pokemon must belong to the same trainer')
    if out.get('combatantType') != 'pokemon' or inn.get('combatantType') != 'pokemon':
        raise ValueError('Only Pokemon can be switched')
    if out.get('status') != 'participating':
        raise ValueError(f"{out['name']} isn't in the battle")
    if inn.get('status') == 'participating':
        raise ValueError(f"{inn['name']} is already in the battle")
    _close_stale_reaction_window(state)  # a switch held on a window nobody ran the clock for finishes (or drops) first
    if state.get('pendingSwitch'):
        raise ValueError('A switch is already in progress -- wait for its reaction window to close')
    if not state.get('started'):
        # A switch on the trainer's (or the creature's own) turn is acting: the battle is under way, so the turn order
        # holds and the newcomer takes the outgoing Pokemon's slot -- before this, a faster newcomer was re-sorted to the
        # top and took the turn from the trainer still using it.
        active = _active_participant_id(state)
        if active == out_id or _switch_turn_owner(state, out, active):
            state['started'] = True
    _check_switch_turn(state, out, move_name)
    trapped = next((s for s in _statuses_of(out) if s.get('kind') == 'condition' and s.get('apply') in _MOVEMENT_BLOCKING_CONDITIONS), None)
    if trapped:
        raise ValueError(f"{out['name']} is {trapped['apply']} and can't be switched out")
    # A condition that ALSO says "can't be switched out" (Spider Web's restraint, Memento, Slack Off) carries `noSwitch`.
    held = next((s for s in _statuses_of(out) if s.get('noSwitch')), None)
    if held:
        raise ValueError(f"{out['name']} can't be switched out ({held.get('moveName') or held.get('apply') or 'an effect'})")
    # Arena Trap / Shadow Tag: not by a plain switch -- a move (U-turn, Baton Pass...) still gets it out.
    lock = None if move_name else abilities.switch_lock(state, out_id, _grid_distance_ft, _hostile)
    if lock:
        raise ValueError(f"{out['name']} can't be switched out: {lock[1]}'s {lock[0]} holds it (a move can still do it)")
    pending = {'outId': out_id, 'inId': in_id, 'pass': bool(pass_statuses), 'place': _switch_placement(state, out, inn, col, row)}

    if state.get('started') and out_id in state['board']['tokens'] and not state.get('pendingReaction'):
        hostile = {pid for pid, p in state['participants'].items() if pid != out_id and p.get('status') == 'participating' and _hostile(state, out, p)}
        if hostile:
            _open_reaction_window(state, 'switch_out', out_id, out_id, '', only_ids=hostile)
            if state.get('pendingReaction'):
                state['pendingSwitch'] = pending
                _log_event(state, 'switch-attempt', text=f"{(_trainer_of(state, out) or {}).get('name') or owner} is switching {out['name']} out -- a chance to react",
                           actorId=out_id, actorName=out['name'])
                return
    _perform_switch(state, pending)


_SWITCHING_EFFECT_KINDS = ('switch_out', 'faint_pass_heal')  # Baton Pass, U-turn, Volt Switch / Lunar Dance, Healing Wish


def _switch_turn_owner(state, out, active):
    """Whether it's the turn of the trainer who sends out `out` -- its player's trainer, or its own NPC trainer (`trainerId`)."""
    ap = state['participants'].get(active) or {}
    if out.get('trainerId'):
        return active == out['trainerId']  # an NPC trainer's Pokemon: on that trainer's turn
    return ap.get('combatantType') == 'trainer' and (ap.get('owner') or '') == (out.get('owner') or '')


def _check_switch_turn(state, out, move_name=None):
    """Switching is the trainer's action, on the trainer's own turn (the user's rule, 2026-10-15) -- except a move that
    switches (`move_name` with a switch_out / faint_pass_heal effect, used on the Pokemon's own turn: Baton Pass, U-turn,
    Lunar Dance...) and a forced switch (Dragon Tail's pendingForcedSwitch). A creature with no trainer in the battle (the
    DM's) switches on its own turn. Before the battle starts there are no turns to keep to."""
    if not state.get('started'):
        return
    if (state.get('pendingForcedSwitch') or {}).get('pokemonId') == out['id']:
        return
    active = _active_participant_id(state)
    if _switch_turn_owner(state, out, active) or _dm_acting(state, out['id']):
        return
    # An NPC trainer's Pokemon (`trainerId`) keeps the players' rules: its trainer's turn, or a switching move on its own.
    dm_side = (out.get('owner') or '') in ('', DM_OWNER) and not out.get('trainerId')
    if active == out['id']:
        if dm_side:
            return
        record = next((m for m in _load_move_data_file().get('moves', []) if m['name'] == move_name), None) if move_name else None
        if record and any(e.get('kind') in _SWITCHING_EFFECT_KINDS for e in record.get('effects') or []):
            return
    trainer = None if dm_side else _trainer_of(state, out)
    who = trainer['name'] if trainer else out['name']
    raise ValueError(f"Switching is {who}'s action -- only on {who}'s turn (or with a move that switches, like U-turn or Baton Pass)")


def _finish_pending_switch(state):
    """A reaction window just closed: carry out (or, if a Block stopped it, drop) the switch that was waiting on it."""
    pending = state.get('pendingSwitch')
    if not pending:
        return
    state['pendingSwitch'] = None
    out = state['participants'].get(pending['outId'])
    if pending.get('cancelled'):
        if out:
            _log_event(state, 'switch-blocked', text=f"{out['name']} is stopped dead in its tracks -- the switch doesn't happen", actorId=out['id'], actorName=out['name'])
        return
    try:
        _perform_switch(state, pending)
    except ValueError as e:
        _log_event(state, 'switch-blocked', text=f"The switch could not be completed: {e}")


def _cancel_pending_switch(state, pid):
    """Block: a reactor that used its reaction on a switch-out stops it. Needs a live `switch_out` window the reactor was eligible
    for and the floor, like every other reaction effect."""
    pending, pr = state.get('pendingSwitch'), state.get('pendingReaction')
    if not pending or not pr or pr.get('trigger') != 'switch_out':
        raise ValueError('There is no switch to stop')
    if pid not in pr['eligible'] or state.get('reactingParticipantId') != pid:
        raise ValueError('Only a reactor holding the floor can stop the switch')
    pending['cancelled'] = True
    blocker = state['participants'][pid]
    _log_event(state, 'switch-block', text=f"{blocker['name']} moves to stop the switch", actorId=pid, actorName=blocker['name'])


# What a Pokemon keeps when it's switched out normally (Baton Pass passes everything instead): the lasting conditions.
_SWITCH_PERSISTENT_CONDITIONS = {'burned', 'poisoned', 'asleep', 'paralyzed', 'frozen'}


def _perform_switch(state, pending):
    out, inn = state['participants'].get(pending['outId']), state['participants'].get(pending['inId'])
    if not out or not inn or out.get('status') != 'participating' or inn.get('status') == 'participating':
        raise ValueError('the Pokemon involved changed in the meantime')
    out_id, in_id, owner = out['id'], inn['id'], out.get('owner')
    # The newcomer takes the outgoing Pokemon's slot for the rest of this round (so nobody's turn is skipped or repeated by a
    # re-sort mid-round) -- including its turn, if it was the one acting; the order is re-sorted by initiative when the next round
    # begins (see _advance_turn). Before the battle starts there is no round to protect, so it just re-sorts straight away.
    order = state['turnOrder']
    if out_id in order:
        idx = order.index(out_id)
        if inn.get('lastTurnRound') == state['round'] and idx > state['turnIndex']:
            # The newcomer already had its turn this round (it was switched out, and the outgoing Pokemon -- whose turn hasn't come yet --
            # is now being swapped back for it): the slot dissolves rather than handing it a second turn.
            order.pop(idx)
        else:
            order[idx] = in_id
            if idx == state['turnIndex']:
                inn['lastTurnRound'] = state['round']  # the turn in progress continues as the newcomer
    state['resortAtRound'] = True
    if state.get('reactingParticipantId') == out_id:
        state['reactingParticipantId'] = in_id
    if state.get('suspendedFloorId') == out_id:
        state['suspendedFloorId'] = in_id

    out['status'], inn['status'] = 'spectating', 'participating'
    out_token = state['board']['tokens'].pop(out_id, None)
    place = pending.get('place')
    if place:
        state['board']['tokens'][in_id] = {'col': place['col'], 'row': place['row'], 'facing': (out_token or {}).get('facing', 0), 'z': 0}
        inn['placed'] = True
    if pending.get('pass'):
        for s in [s for s in _statuses_of(out) if s.get('kind') in ('condition', 'stat', 'roll', 'temp_hp') and s.get('apply') not in UNTARGETABLE_STATES]:
            copy_ = json.loads(json.dumps(s))
            copy_['id'] = uuid.uuid4().hex[:8]
            _statuses_of(inn).append(copy_)
            _statuses_of(out).remove(s)
    else:
        # A normal switch-out: stat changes and passing effects end; the lasting conditions stay with the Pokemon on the bench.
        kept = [s for s in _statuses_of(out) if s.get('kind') == 'condition' and s.get('apply') in _SWITCH_PERSISTENT_CONDITIONS]
        if len(kept) != len(_statuses_of(out)):
            out['statuses'] = kept
            _log_event(state, 'status-expire', text=f"{out['name']}'s stat changes and other effects end as it is withdrawn",
                       targetId=out_id, targetName=out['name'])
    _ability_auto(state, out_id, 'switched_out')  # Natural Cure, Regenerator
    if (state.get('pendingForcedSwitch') or {}).get('pokemonId') == out_id:
        state['pendingForcedSwitch'] = None
    _apply_switch_heal(state, inn)
    _entered_battle(state, inn)
    _end_source_leaves(state, out_id)
    if not state.get('started'):
        _rebuild_turn_order(state)
    owner = (_trainer_of(state, out) or {}).get('name') or owner  # an NPC trainer by name, not "DM"
    _log_event(state, 'switch', text=f"{owner} withdraws {out['name']} and sends out {inn['name']}{' (passing along its effects)' if pending.get('pass') else ''}",
               actorId=in_id, actorName=inn['name'])
    if state.get('started'):
        for hid, h in state['participants'].items():  # Stakeout: double damage against the replacement
            if abilities.reaches_others(h) and (h.get('owner') or '') != (inn.get('owner') or ''):
                for ab, _, e in abilities.triggered(state, hid, 'enemy_switched_in'):
                    _ability_reminder(state, hid, ab, e, about_id=in_id)
    if state.get('started') and in_id in state['board']['tokens']:
        _queue_hazards(state, in_id, 'enter')  # sent out onto Spikes
        # Sticky Web / Toxic Spikes: "when a creature is switched into battle, you may use your reaction".
        if not state.get('pendingReaction'):
            hostile = {pid for pid, p in state['participants'].items() if pid != in_id and p.get('status') == 'participating' and _hostile(state, inn, p)}
            if hostile:
                _open_reaction_window(state, 'switch_in', in_id, in_id, '', only_ids=hostile)


def _party_key(p):
    """Whose party a Pokemon is in: its NPC trainer's ('npc:<trainer id>') or its owner's (a player, or the DM's wild ones)."""
    return f"npc:{p['trainerId']}" if p.get('trainerId') else (p.get('owner') or '')


def _queue_switch_heal(state, pid, mode):
    """Lunar Dance ("the next creature released by its trainer is fully healed and cured of any status effects") and Healing Wish
    (cured, and recovers HP equal to what the user lost by fainting): remembered per trainer, applied to the next of their Pokemon
    to enter the battle -- through a switch, a new join, or being set participating."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    owner = participant.get('owner')
    if not owner:
        raise ValueError('That Pokemon has no trainer to pass its sacrifice to')
    state.setdefault('switchHeals', {})[_party_key(participant)] = {'mode': mode, 'sourceId': pid}
    _log_event(state, 'switch-heal', text=f"{participant['name']} sacrifices itself -- {owner}'s next Pokemon will be {'fully healed' if mode == 'lunar' else 'healed'}",
               actorId=pid, actorName=participant['name'])


def _apply_switch_heal(state, participant):
    """If this participant's trainer has a pending Lunar Dance / Healing Wish and this is a different Pokemon entering the
    battle, applies it: every condition is cured, and HP (and, for Lunar Dance, VP) is restored -- Lunar Dance to full, Healing
    Wish by the HP the sacrificed Pokemon had when it fainted."""
    key = _party_key(participant)
    pending = (state.get('switchHeals') or {}).get(key)
    if not pending or participant.get('combatantType') != 'pokemon' or participant['id'] == pending['sourceId']:
        return
    del state['switchHeals'][key]
    source = state['participants'].get(pending['sourceId']) or {}
    participant['statuses'] = [s for s in _statuses_of(participant) if s.get('kind') != 'condition']
    if pending['mode'] == 'lunar':
        participant['currentHP'] = participant['maxHP']
        participant['currentVP'] = participant['maxVP']
        note = 'fully healed and cured'
    else:
        before = participant['currentHP']
        participant['currentHP'] = min(participant['maxHP'], before + (source.get('hpBeforeFaint') or 0))
        note = f"cured and healed for {participant['currentHP'] - before} HP"  # what it got, not what was on offer
    _log_event(state, 'switch-heal', text=f"{participant['name']} is {note} by {source.get('name', 'a fallen ally')}'s sacrifice",
               actorId=participant['id'], actorName=participant['name'])


def _update_stats(state, pid, current_hp, current_vp):
    """Client-authoritative sync for HP/VP changes made through combat.js's
    own local battle engine (VP cost of using a move, Ingrain/direct/drain
    heals, manual HP/VP adjusters) -- those per-move mechanics are
    intentionally not ported server-side (see module docstring), so the
    client just computes the new value locally and tells the server what it
    landed on, the same trust model as everywhere else in this app."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    old_hp = participant['currentHP']
    if current_hp is not None:
        participant['currentHP'] = current_hp
        _note_faint(participant, old_hp)
    if current_vp is not None:
        participant['currentVP'] = current_vp


def _move_item(state, mode, pid, target_id, name, move_name):
    """A held item changing hands or going away through a move or ability. It stays that way after the battle, on the
    Pokemon's own records (the user's call, 2026-12-23) -- except `drop` (Knock Off: "for the rest of battle"), which its
    owner picks up again. The DM's creatures only live in the battle.
      steal    Covet, Thief, Magician: the target's first item, only empty-handed
      swap     Trick, Switcheroo: everything both hold
      give     Bestow: `name`, to a creature holding nothing
      drop     Knock Off: all the target holds
      consume  Fling: the user's first item, used up
      gild     Golden Touch: `name` becomes "Golden <name>", which does nothing in battle"""
    user, target = state['participants'].get(pid), state['participants'].get(target_id or pid)
    if not user or not target:
        raise ValueError('Unknown participant')
    mine, theirs = item_rules.names_of(user), item_rules.names_of(target)
    log = {'actorId': pid, 'actorName': user['name'], 'targetId': target['id'], 'targetName': target['name'], 'move': move_name}
    if mode in ('steal', 'swap', 'drop') and theirs and abilities.keeps_item(target):
        raise ValueError(f"{target['name']}'s {abilities.keeps_item(target)}: {move_name} can't take its item.")
    if mode in ('steal', 'drop') and not theirs:
        raise ValueError(f"{target['name']} isn't holding an item -- nothing for {move_name} to take.")
    if mode in ('give', 'consume', 'gild'):
        name = next((n for n in mine if not name or n.lower() == name.lower()), None)
        if not name:
            raise ValueError(f"{user['name']} isn't holding an item for {move_name}.")
    if mode == 'steal':
        if mine:
            raise ValueError(f"{user['name']} is already holding an item -- {move_name} only works empty-handed.")
        _hand_over(state, target, user, theirs[0])
        text = f"{user['name']} used {move_name} to steal {target['name']}'s {theirs[0]}"
    elif mode == 'swap':
        if not mine and not theirs:
            raise ValueError(f"Neither {user['name']} nor {target['name']} is holding an item -- nothing for {move_name} to swap.")
        for n in mine:
            _hand_over(state, user, target, n)
        for n in theirs:
            _hand_over(state, target, user, n)
        text = f"{user['name']} and {target['name']} swap held items with {move_name}"
    elif mode == 'give':
        if target is user:
            raise ValueError(f"{move_name} gives the item to another creature.")
        if theirs:
            raise ValueError(f"{target['name']} is already holding an item.")
        _hand_over(state, user, target, name)
        text = f"{user['name']} gives its {name} to {target['name']} ({move_name})"
    elif mode == 'drop':
        text = f"{target['name']}'s {target['item']} is knocked to the ground by {move_name}"
        target['item'], target['recycled'] = '', []
    elif mode == 'consume':
        _take_held(state, pid, name, used=False)
        text = f"{user['name']} flings its {name} -- used up (the DM may rule extra effects)"
    elif mode == 'gild':
        if name.lower().startswith('golden '):
            raise ValueError(f"The {name} is gold already.")
        _take_held(state, pid, name, used=False)
        user['item'] = ', '.join([*item_rules.names_of(user), f'Golden {name}'])
        _item_change(user.get('owner'), user.get('speciesName') or user['name'], f'Golden {name}', 1)
        text = f"{user['name']} turns its {name} into gold: worth more (the DM sets the price), but no use in battle"
    else:
        raise ValueError(f'Unknown item move: {mode}')
    _log_event(state, 'item', text=text, **log)


def _hand_over(state, giver, taker, name):
    giver['item'], _ = item_rules.remove_one(giver.get('item'), name)
    trainer = taker.get('combatantType') == 'trainer'  # a trainer holds nothing: it goes in the bag
    if not trainer:
        taker['item'] = ', '.join([*item_rules.names_of(taker), name])
    if name in (giver.get('recycled') or []):  # one Recycle brought back is only there for this battle
        giver['recycled'].remove(name)
        taker['recycled'] = [*(taker.get('recycled') or []), name]
        return
    _item_change(giver.get('owner'), giver.get('speciesName') or giver['name'], name, -1)
    _item_change(taker.get('owner'), None if trainer else taker.get('speciesName') or taker['name'], name, 1)


RECYCLE_ROUNDS = 5


def _recycle_item(state, pid):
    """Recycle: "if you used a consumable held item any time within the last 5 turns ... take advantage of the same effect
    one last time", not in the round it was used. The effect happens now; a berry that waits for a hit (Occa...) is held
    again for this battle instead."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    used = p.get('lastItemUsed') or {}
    if not used or not 1 <= state['round'] - used['round'] <= RECYCLE_ROUNDS:
        raise ValueError(f"{p['name']} hasn't used up an item in the last {RECYCLE_ROUNDS} rounds (this round doesn't count).")
    item = item_rules.tagged(used['name'])
    p['lastItemUsed'] = None
    _log_event(state, 'item', text=f"{p['name']} recycles its {used['name']}", actorId=pid, actorName=p['name'], move='Recycle')
    if not (item['use'].get('effects') or item['use'].get('grants')):
        p['item'] = ', '.join([*item_rules.names_of(p), item['name']])
        p['recycled'] = [*(p.get('recycled') or []), item['name']]
    elif _item_dice(item):
        _ask_item_roll(state, pid, item, taken=True)
    else:
        _item_effects(state, pid, pid, item, None)
        _after_eating(state, pid, item['name'])


_BASE_STAT_KEYS = ('ac', 'str', 'dex', 'con', 'int', 'wis', 'cha',
                   'strMod', 'dexMod', 'conMod', 'intMod', 'wisMod', 'chaMod', 'critMod')


def _update_base_stats(state, pid, stats):
    """Client-authoritative sync for a combatant's MANUAL stat edits (the Modify
    Stats buttons on its card: AC, ability scores and modifiers, crit modifier),
    which otherwise only ever touch that player's local card. Every other client
    reads these off the participant record -- a target's AC for the hit/miss hint,
    a saver's modifier, an attacker's Move DC and crit range -- so they have to
    follow. These are BASE values: the live status deltas (AC -1 from Crunch...)
    are NOT baked in, because every reader adds the participant's `statuses` on
    top itself; storing the buffed numbers here would count each effect twice.
    Same trust model as update-stats."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    for key in _BASE_STAT_KEYS:
        if key not in stats:
            continue
        value = js_parse_int(stats[key])
        if value is None:
            raise ValueError(f'{key} must be a number')
        participant[key] = value


def _set_visibility(state, pid, field, visible):
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    participant.setdefault('visibility', dict(VISIBILITY_DEFAULTS))[field] = visible


def _rebuild_turn_order(state):
    """Recomputed from participant status on every membership/status change,
    so flipping someone spectating<->participating mid-fight (the "rushes in
    from round 3" case) takes effect immediately rather than needing a
    separate reshuffle step. Whoever currently has the floor stays anchored
    by id (not index) when the list shifts under them -- reordering never
    changes *whose* turn it is, only where everyone else falls before/after.

    Participants who have rolled initiative (combat.js's reused Initiative
    phase) are fully re-sorted highest-first every time this runs, since
    joins happen one at a time asynchronously (each player finishes their
    own roll independently) -- sorting only newcomers-against-each-other
    would be a no-op in practice (there's rarely more than one newcomer per
    call). Anyone without a roll (a DM-added enemy) keeps plain insertion
    order and is appended after everyone who has rolled. Anchoring only
    applies once combat has actually 'started' (state['started'], set by the
    first advance-turn) -- before that, turnIndex is always just recomputed
    fresh (index 0 of the current sort), since there's no real turn in
    progress yet to protect."""
    if state.get('battleType') == 'adventure':
        state['turnOrder'], state['turnIndex'] = [], 0  # an adventure has no turns (start_adventure)
        return
    current_id = None
    old_order = list(state['turnOrder'])
    if state.get('started') and state['turnOrder'] and state['turnIndex'] < len(state['turnOrder']):
        current_id = state['turnOrder'][state['turnIndex']]

    live_ids = [pid for pid, p in state['participants'].items() if p['status'] == 'participating']
    rolled = sorted(
        (pid for pid in live_ids if state['participants'][pid].get('initiative') is not None),
        key=lambda pid: state['participants'][pid]['initiative'],
        reverse=True,
    )
    unrolled = [pid for pid in live_ids if state['participants'][pid].get('initiative') is None]
    state['turnOrder'] = _stall_to_back(state, list(reversed(rolled + unrolled)) if state.get('trickRoom') else rolled + unrolled)

    state['turnIndex'] = state['turnOrder'].index(current_id) if current_id in state['turnOrder'] else 0
    # Whoever holds the floor mid-reaction must still be in the fight: one who left, or was benched/fainted out to spectating
    # (a switch, set-status), would otherwise hold it forever -- no card left to press End Turn on, and advance-turn refuses.
    reacting = state['participants'].get(state['reactingParticipantId'])
    suspended = state['participants'].get(state.get('suspendedFloorId'))
    if not suspended or suspended.get('status') != 'participating':
        state['suspendedFloorId'] = None
    if not reacting or reacting.get('status') != 'participating':
        # ...and a creature whose extra action that reaction interrupted takes it back
        state['reactingParticipantId'] = state.get('suspendedFloorId')
        state['suspendedFloorId'] = None
    # A reaction window whose anchor or attacker left (or stopped participating,
    # e.g. fainted out) mid-window no longer means anything -- close it
    # outright. One whose eligible list just shrank the same way (an
    # eligible-but-undecided reactor left/dropped out) prunes them and
    # re-checks whether everyone left is now answered.
    def _still_participating(pid):
        p = state['participants'].get(pid)
        return bool(p) and p.get('status') == 'participating'

    pr = state.get('pendingReaction')
    if pr:
        if not _still_participating(pr['anchorId']) or not _still_participating(pr['attackerId']):
            state['pendingReaction'] = None
            _finish_pending_switch(state)
        else:
            for pid in list(pr['eligible']):
                if not _still_participating(pid):
                    del pr['eligible'][pid]
            if not pr['eligible']:
                state['pendingReaction'] = None
                _finish_pending_switch(state)
            else:
                _maybe_close_reaction_window(state)

    # The creature whose turn it was left the fight mid-turn (its trainer ended the battle, it was caught, benched or
    # removed): the turn passes to the next one still in it, with that one's usual start of turn -- instead of jumping
    # back to the top of the order, which skipped everyone after it and gave everyone before it a second turn.
    if current_id and current_id not in state['turnOrder'] and state['turnOrder']:
        pos = old_order.index(current_id)
        nxt = next((pid for pid in old_order[pos + 1:] if pid in state['turnOrder']), None)
        idx, new_round = (state['turnOrder'].index(nxt), False) if nxt else (0, True)
        if state.get('reactingParticipantId'):
            state['turnIndex'] = idx  # mid-reaction: the floor comes back to that one when the reaction ends
        else:
            _advance_turn(state, after_departure=(idx, new_round))


def _apply_condition_turn_damage(state, pid, point):
    """Burning/Poisoned's automatic proficiency-bonus damage tick at turn
    point `point` ('start'/'end') -- deterministic (no dice), so unlike a
    repeat `heal` status or a repeat save (client-driven, see
    pendingTurnSaves/pendingTurnHeals) this applies on its own, the same
    moment _advance_turn's own ends-expiry runs for that turn point. Same
    temp-HP-absorbs-first, no-floor-at-0 damage path as every other source
    of damage in this module."""
    participant = state['participants'].get(pid)
    if not participant or (participant.get('currentHP') or 0) <= 0:
        return  # a fainted creature takes no burn or poison damage (the user's call, 2026-12-23)
    for apply_name, amount in condition_turn_damage(participant, point):
        healer = abilities.heals_from_condition(state, pid, participant, apply_name)
        if healer:
            # Poison Heal: "the amount of damage dealt by the poison heals the Pokemon instead".
            _ability_heal(state, participant, amount, healer)
            continue
        leftover = _absorb_temp_hp(state, participant, amount)
        participant['currentHP'] -= leftover
        _log_event(state, 'status-damage', text=f"{participant['name']} takes {amount} damage from being {apply_name}",
                   actorId=pid, actorName=participant['name'], amount=amount)


PERISH_SONG_ROUNDS = 3


def _perish_song_due(state, pid):
    """Perish Song: a creature that failed the save faints on its own turn 3 rounds later ("faints in 3 rounds, on their
    turn, unless fleeing or switched out") -- at the start of its turn in the round it was sung + 3. A normal switch-out
    already ends it (_SWITCH_PERSISTENT_CONDITIONS); Baton Pass hands it on. Before 2026-12-21 it was only a label: the
    long-battle test had creatures carry it for 4+ rounds."""
    p = state['participants'].get(pid)
    if not p:
        return
    for s in [s for s in _statuses_of(p) if s.get('kind') == 'condition' and s.get('apply') == 'perish_song']:
        if state['round'] < (s.get('appliedRound') or state['round']) + PERISH_SONG_ROUNDS:
            continue
        _remove_status(state, pid, s['id'], 'its count ran out')
        if (p.get('currentHP') or 0) > 0:
            hp_before = p['currentHP']
            p['currentHP'] = 0
            _note_faint(p, hp_before)
            _log_event(state, 'faint', text=f"{p['name']} faints -- the Perish Song from {s.get('sourceName') or '?'} ran out",
                       targetId=pid, targetName=p['name'])
        break


def _stall_to_back(state, order):
    """Stall: "this Pokemon is always last in initiative order" -- every holder moved behind everyone else (in their own
    order among themselves), whatever the sort or Trick Room said."""
    last = [pid for pid in order if abilities.goes_last(state, pid, state['participants'].get(pid) or {})]
    return [pid for pid in order if pid not in last] + last


def _advance_turn(state, after_departure=None):
    """End Turn: the next one in the order starts its turn (a new round after the last). `after_departure` = (index,
    new_round): the one whose turn it was has just left the fight (_rebuild_turn_order) -- its turn ends with nothing to
    run for it, and the turn goes to that index."""
    if state['reactingParticipantId']:
        raise ValueError('Cannot advance turn while a reaction is in progress')
    if not state['turnOrder']:
        return
    _close_stale_reaction_window(state)
    pr = state.get('pendingReaction')
    if pr and pr.get('preparing'):
        # An attack whose rolls were never finished (the popup was left open, the phone went away): its window goes with the turn.
        state['pendingReaction'] = None
        _log_event(state, 'reaction-window-close', text='Reaction window closed (the attack was never finished)')
    state['started'] = True
    if after_departure:
        ending_id = None
        state['turnIndex'], new_round = after_departure
    else:
        ending_id = state['turnOrder'][state['turnIndex']] if state['turnIndex'] < len(state['turnOrder']) else None
        if ending_id:
            _push_out_of_shared_space(state, ending_id)
        state['turnIndex'] = (state['turnIndex'] + 1) % len(state['turnOrder'])
        new_round = state['turnIndex'] == 0
    if new_round:
        state['round'] += 1
    if new_round and state.get('resortAtRound'):
        # A switch happened this round: put the order back in initiative order for the new round.
        state['resortAtRound'] = False
        _rebuild_turn_order(state)
        state['turnIndex'] = 0
    if new_round and state.get('quashRestoreOrder'):
        # Quash moved someone to the bottom "for this round only" -- the real order comes back with the new round.
        restored = [pid for pid in state['quashRestoreOrder'] if pid in state['turnOrder']]
        restored += [pid for pid in state['turnOrder'] if pid not in restored]
        state['turnOrder'] = restored
        state['turnIndex'] = 0
        state['quashRestoreOrder'] = None
    if new_round and state.get('trickRoomFlip'):
        # Trick Room: "starting at the beginning of the next round ... the initiative order is permanently reversed"
        # (used again, it reverses back). Reversing the live order is the same as rebuilding it sorted the other way.
        state['trickRoom'] = not state.get('trickRoom')
        state['trickRoomFlip'] = False
        state['turnOrder'] = _stall_to_back(state, list(reversed(state['turnOrder'])))
        state['turnIndex'] = 0
        _log_event(state, 'trick-room', text='Trick Room ' + ('twists the turn order -- initiative is reversed' if state['trickRoom'] else 'ends -- initiative is back to normal'))
    if new_round:
        # Mischief Maker's "first next round" (_mischief_move): at the top for this round, the usual order after it.
        firsts = [pid for pid in state['turnOrder']
                  if (state['participants'].get(pid) or {}).get('mischiefFirstRound') == state['round']]
        if firsts:
            if not state.get('quashRestoreOrder'):
                state['quashRestoreOrder'] = list(state['turnOrder'])
            state['turnOrder'] = firsts + [pid for pid in state['turnOrder'] if pid not in firsts]
            state['turnIndex'] = 0
    # Only the combatant whose normal turn is now starting gets their
    # reaction refreshed -- "usable again once their next turn comes up",
    # not a blanket reset for the whole table every lap.
    next_participant = state['participants'].get(state['turnOrder'][state['turnIndex']])
    # Who has had (or is having) a turn this round -- a Pokemon switched back in later the same round can't act twice (see _perform_switch).
    ending = state['participants'].get(ending_id) if ending_id else None
    if ending:
        ending['lastTurnRound'] = state['round'] - (1 if new_round else 0)
        # Its movement comes back the moment its turn ends (the user's call, 2026-12-02) -- a reaction or a second wind
        # before its next turn has the whole of it; a Dash ends with the turn.
        ending['movementUsed'] = 0
        ending['dashed'] = False
    if next_participant and next_participant.get('heldAction'):
        # A held action lasts until the holder's next turn starts.
        next_participant['heldAction'] = False
        _log_event(state, 'held-action-lapsed', text=f"{next_participant['name']}'s held action went unused",
                   actorId=next_participant['id'], actorName=next_participant['name'])
    if next_participant:
        next_participant['lastTurnRound'] = state['round']
        next_participant['reactionUsed'] = False
        next_participant['bonusActionUsed'] = False
        next_participant['movementUsed'] = 0
        next_participant['dashed'] = False
        next_participant['actionUsed'] = False
        next_participant['disengaged'] = False
    _log_event(state, 'turn-advance', text=f"Round {state['round']}: {next_participant['name'] if next_participant else '?'}'s turn",
               actorId=state['turnOrder'][state['turnIndex']], actorName=next_participant['name'] if next_participant else None)
    # Effects that end on a turn boundary or a round count (see the status
    # section) -- after the log line, so "wore off" entries read as happening
    # in the new turn/round.
    if ending_id:
        _custom_status_point(state, 'turn_end', ending_id)
        _ability_auto(state, ending_id, 'end_of_turn')  # Rain Dish, Ice Body, Dry Skin
        _harvest(state, ending_id)
        _ability_turn_auras(state, ending_id, 'end')  # Bad Dreams, Freezing Aura
        _apply_condition_turn_damage(state, ending_id, 'end')
        _queue_status_ticks(state, ending_id, 'end')
        _expire_statuses_on_turn_point(state, ending_id, 'end')
    if new_round:
        _custom_status_point(state, 'round_end')
        _custom_status_point(state, 'round_start')
        _expire_statuses_by_round(state)
        _ability_start_of_round(state)  # Primordial Shift, Prankster
    starting_id = state['turnOrder'][state['turnIndex']]
    _custom_status_point(state, 'turn_start', starting_id)
    _perish_song_due(state, starting_id)
    starter = state['participants'].get(starting_id) or {}
    if starter.get('extraActionNextTurn'):
        _log_event(state, 'ability', text=f"{starter['name']}'s {starter.pop('extraActionNextTurn')}: it has one extra action this turn",
                   actorId=starting_id, actorName=starter.get('name'))
    _ability_auto(state, starting_id, 'start_of_turn')  # Chlorophyll, Psychic Barrier, Energy Intensive, Cosmic Slumber
    _ability_turn_auras(state, starting_id, 'start')  # Frigid Aura, Time Warp
    _expire_fields(state, starting_id)
    _apply_condition_turn_damage(state, starting_id, 'start')
    _queue_status_ticks(state, starting_id, 'start')
    _apply_weather_damage(state, starting_id)
    _queue_hazards(state, starting_id, 'start')
    _expire_statuses_on_turn_point(state, starting_id, 'start')


def _space_of(state, pid, col=None, row=None):
    """The cubes a creature fills: ({(col, row), ...} of its footprint, (z0, z1) its height span in ft) -- optionally as
    if it stood at (col, row)."""
    tok = state['board']['tokens'][pid]
    size = footprint_size((state['participants'].get(pid) or {}).get('size'))
    cells = set(footprint_cells(tok['col'] if col is None else col, tok['row'] if row is None else row, size))
    z = tok.get('z') or 0
    return cells, (z, z + 5 * size)


def _shares_space(a, b):
    (cells_a, (lo_a, hi_a)), (cells_b, (lo_b, hi_b)) = a, b
    return bool(cells_a & cells_b) and lo_a < hi_b and lo_b < hi_a


def _push_out_of_shared_space(state, pid):
    """A creature can pass through another's square, but not end its turn there (the user's rule, 2026-10-15): one that
    ends its turn in another creature's space -- the same square at the same height -- is pushed to a random free spot
    beside it (further out only when nothing next to it is free). A flyer above, or a burrower below, isn't sharing."""
    tokens = state['board']['tokens']
    participant = state['participants'].get(pid)
    if pid not in tokens or not participant:
        return
    others = [q for q, p in state['participants'].items()
              if q != pid and q in tokens and p.get('status') == 'participating']
    spaces = {q: _space_of(state, q) for q in others}
    mine = _space_of(state, pid)
    under = [q for q in others if _shares_space(mine, spaces[q])]
    if not under:
        return
    tok = tokens[pid]
    cols, rows = state['board']['grid']['cols'], state['board']['grid']['rows']
    size = footprint_size(participant.get('size'))
    z = tok.get('z') or 0
    blocked = {cell for cell, kind in _map_marks(state).items() if kind == 'blocked'}

    def free(c, r):
        cells = footprint_cells(c, r, size)
        if any(not (0 <= cc < cols and 0 <= rr < rows) for cc, rr in cells):
            return False
        if z == 0 and not is_levitating(participant) and any(f'{cc},{rr}' in blocked for cc, rr in cells):
            return False
        here = _space_of(state, pid, c, r)
        return not any(_shares_space(here, spaces[q]) for q in others)

    for ring in range(1, max(cols, rows) + 1):
        spots = [(tok['col'] + dc, tok['row'] + dr) for dc in range(-ring, ring + 1) for dr in range(-ring, ring + 1)
                 if max(abs(dc), abs(dr)) == ring and free(tok['col'] + dc, tok['row'] + dr)]
        if spots:
            col, row = random.choice(spots)
            tok['col'], tok['row'] = col, row
            names = ', '.join(state['participants'][q]['name'] for q in under)
            _log_event(state, 'move', text=f"{participant['name']} can't end its turn in {names}'s space -- pushed to ({col}, {row})",
                       actorId=pid, actorName=participant['name'], col=col, row=row)
            _queue_hazards(state, pid, 'enter')
            return


def _use_bonus_action(state, pid, move_name=''):
    """Spends `pid`'s one bonus action for this round (it comes back when their own turn starts again --
    see _advance_turn). The client disables every bonus-action move once it's spent; this is the
    authoritative check behind that, so a stale screen can't use a second one."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if participant['status'] != 'participating':
        raise ValueError('Only participating combatants can use a bonus action')
    if participant.get('bonusActionUsed'):
        raise ValueError(f"{participant['name']} has already used their bonus action this round")
    if terrain_blocks_bonus_actions(terrains_affecting(state, pid), participant):
        raise ValueError(f"{participant['name']} can't use bonus actions (Psychic Terrain)")
    participant['bonusActionUsed'] = True
    label = f' ({move_name})' if move_name else ''
    _log_event(state, 'bonus-action', text=f"{participant['name']} used their bonus action{label}", actorId=pid, actorName=participant['name'])


def _disengage(state, pid):
    """The Disengage action (trainers and Pokemon alike): spends the participant's action, and for the rest of this
    turn moving away from enemies opens no "moved away" reaction window (_open_moved_away_window), so nothing in melee
    range gets an opportunity attack or reaction. Both flags reset when their next turn starts (_advance_turn).
    Moves don't mark the action as spent (nothing tracks that yet), so this only guards the basic actions."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    incap = _incapacitating_status(participant)
    if incap:
        raise ValueError(f"{participant['name']} is {incap['apply']} and can't act")
    if participant.get('actionUsed'):
        raise ValueError(f"{participant['name']} has already used their action this turn")
    participant['actionUsed'] = True
    participant['disengaged'] = True
    state['started'] = True
    _log_event(state, 'disengage', text=f"{participant['name']} disengaged", actorId=pid, actorName=participant['name'])


def _dash(state, pid):
    """The Dash action (trainers and Pokemon alike; the user's call, 2026-12-02): spends the action and doubles its
    movement for the rest of this turn (_movement_budget). `dashed` ends with the turn (_advance_turn)."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    incap = _incapacitating_status(participant)
    if incap:
        raise ValueError(f"{participant['name']} is {incap['apply']} and can't act")
    if participant.get('actionUsed'):
        raise ValueError(f"{participant['name']} has already used their action this turn")
    participant['actionUsed'] = True
    participant['dashed'] = True
    state['started'] = True
    _log_event(state, 'dash', text=f"{participant['name']} dashed -- double movement this turn", actorId=pid, actorName=participant['name'])


def _set_ally(state, pid, ally):
    """One of the DM's creatures fights with the players (side 'player') or against them ('enemy') -- the user's call,
    2026-12-02. Every hostile / ally check goes by `side` (_hostile, the target pickers, reactions, ally moves), and an
    ally is fully visible to the players, like their own."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    if (p.get('owner') or '') != DM_OWNER:
        raise ValueError(f"{p['name']} isn't one of the DM's creatures")
    p['side'] = 'player' if ally else 'enemy'
    _log_event(state, 'dm-edit', text=f"{p['name']} now fights {'with' if ally else 'against'} the players",
               targetId=pid, targetName=p['name'], hidden=True)


def _hold_action(state, pid):
    """Hold Action: on its own turn a creature (trainer or Pokemon) keeps its action for a trigger the table agrees on, and
    its turn ends. Until its next turn starts (_advance_turn drops an unused one) it can take that action outside its turn
    (_use_held_action) -- like a reaction, except it had to be set up on its own turn. Movement already used stays used."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if state.get('reactingParticipantId'):
        raise ValueError('Wait until the current reaction or extra action is over')
    if pid != _active_participant_id(state):
        raise ValueError("An action can only be held on this participant's own turn")
    if participant.get('actionUsed'):
        raise ValueError(f"{participant['name']} has already used their action this turn")
    participant['heldAction'] = True
    _log_event(state, 'hold-action', text=f"{participant['name']} holds their action", actorId=pid, actorName=participant['name'])
    _advance_turn(state)


def _use_held_action(state, pid):
    """The held action's trigger happened: the creature takes the floor for that one action, the same way Rapid Orders' extra
    action does (reactingParticipantId, so use-move, move-token and End Turn all act for it, and its End Turn --
    reaction-end -- hands the floor back to whoever's turn it is). Doesn't spend its reaction."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if not participant.get('heldAction'):
        raise ValueError(f"{participant['name']} isn't holding an action")
    if state.get('reactingParticipantId'):
        raise ValueError('Wait until the current reaction or extra action is over')
    if participant.get('status') != 'participating':
        raise ValueError(f"{participant['name']} isn't in the battle right now")
    incap = _incapacitating_status(participant)
    if incap:
        raise ValueError(f"{participant['name']} is {incap['apply']} and can't act")
    participant['heldAction'] = False
    participant['actionUsed'] = False
    participant['extraActionFrom'] = 'held action'
    state['reactingParticipantId'] = pid
    state['started'] = True
    _log_event(state, 'held-action', text=f"{participant['name']} takes their held action", actorId=pid, actorName=participant['name'])


def _rapid_orders(state, trainer_id, pokemon_id):
    """Rapid Orders (trainer buff, once per long rest -- the charge is the trainer's own, tracked client-side like
    every trainer buff): on the trainer's own turn, their active Pokemon takes one extra action right away. It gets
    the floor the same way a reaction does (reactingParticipantId -- so use-move, move-token and End Turn all act for
    it) without spending its reaction, and its End Turn (reaction-end) hands the floor straight back to the trainer,
    whose turn it still is. One extra action, not a whole turn: movement and bonus action are NOT refreshed."""
    trainer = state['participants'].get(trainer_id)
    pokemon = state['participants'].get(pokemon_id)
    if not trainer or not pokemon:
        raise ValueError('Unknown participant')
    if state.get('reactingParticipantId'):
        raise ValueError('Wait until the current reaction or extra action is over')
    if not _holds_floor(state, trainer_id):
        raise ValueError(f"Rapid Orders can only be given on {trainer['name']}'s own turn")
    if (pokemon.get('owner') or '') != (trainer.get('owner') or '') or pokemon.get('combatantType') != 'pokemon':
        raise ValueError("Rapid Orders can only be given to your own Pokemon")
    if pokemon.get('status') != 'participating':
        raise ValueError(f"{pokemon['name']} isn't in the battle right now")
    incap = _incapacitating_status(pokemon)
    if incap:
        raise ValueError(f"{pokemon['name']} is {incap['apply']} and can't act")
    pokemon['actionUsed'] = False
    pokemon['extraActionFrom'] = 'Rapid Orders'
    state['reactingParticipantId'] = pokemon_id
    state['started'] = True
    _log_event(state, 'extra-action', text=f"{trainer['name']} gives Rapid Orders -- {pokemon['name']} takes an extra action",
               actorId=trainer_id, actorName=trainer['name'], targetId=pokemon_id, targetName=pokemon['name'])


def _reaction_start(state, pid):
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if participant['status'] != 'participating':
        raise ValueError('Only participating combatants can react')
    if participant['reactionUsed']:
        raise ValueError('Reaction already used this cycle')
    holder_id = state['reactingParticipantId']
    if holder_id:
        # A creature taking an extra action (Rapid Orders...) can be reacted to like on any turn (playtest 2026-11-12: its
        # attack's window could never close and its target could never react): the reactor takes the floor, and the extra
        # action carries on once the reaction ends (_reaction_end). A reaction itself can't be reacted to.
        holder = state['participants'].get(holder_id) or {}
        if not holder.get('extraActionFrom') or state.get('suspendedFloorId') or holder_id == pid:
            raise ValueError('Another reaction is already in progress')
    if state['turnOrder'] and state['turnOrder'][state['turnIndex']] == pid:
        raise ValueError("It's already this participant's turn")
    blocking = next((s for s in _statuses_of(participant)
                      if s.get('kind') == 'condition' and s.get('apply') in REACTION_BLOCKING_CONDITIONS), None)
    if blocking:
        raise ValueError(f"{participant['name']} is {blocking['apply']} and can't react")

    state['started'] = True  # see _rebuild_turn_order -- a reaction means turn order is now live
    if holder_id:
        state['suspendedFloorId'] = holder_id
    state['reactingParticipantId'] = pid
    participant['reactionUsed'] = True
    # If a reaction WINDOW is open and this is one of the participants it was
    # offered to, saying yes counts as their answer -- same bookkeeping as an
    # explicit decline (see _decline_reaction), just the opposite outcome.
    pr = state.get('pendingReaction')
    if pr and pid in pr['eligible']:
        pr['eligible'][pid]['responded'] = True
        _refresh_window_clock(state)
    _log_event(state, 'reaction-start', text=f"{participant['name']} used a reaction", actorId=pid, actorName=participant['name'])


def _quash(state, target_id):
    """Quash: a creature that fails the save "must move to the bottom of the initiative order for this round only. Targets
    that have already taken their turn in this round are unaffected." The pre-Quash order is remembered and put back when
    the next round begins (see _advance_turn). The creature whose turn it is right now counts as having taken it."""
    target = state['participants'].get(target_id)
    if not target:
        raise ValueError('Unknown participant: ' + target_id)
    order = state['turnOrder']
    if target_id not in order:
        raise ValueError(f"{target['name']} isn't in the turn order")
    if order.index(target_id) <= state['turnIndex']:
        raise ValueError(f"{target['name']} has already taken their turn this round -- Quash does nothing")
    if not state.get('quashRestoreOrder'):
        state['quashRestoreOrder'] = list(order)
    order.remove(target_id)
    order.append(target_id)
    _log_event(state, 'quash', text=f"{target['name']} is moved to the bottom of the initiative order for this round",
               targetId=target_id, targetName=target['name'])


def _set_ability_gate(state, pid, text, on):
    """A DM-confirmed gate on the creature's ability (abilities.gate_texts), switched on or off -- its effects follow."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    ab = abilities.gate_texts(p).get(text)
    if not ab:
        raise ValueError(f"{p['name']}'s ability has no such condition")
    gates = p.setdefault('abilityGates', {})
    if bool(gates.get(text)) == on:
        return
    gates[text] = on
    _log_event(state, 'ability', text=f"{p['name']}'s {ab}: {text} -- {'yes' if on else 'not any more'}",
               actorId=pid, actorName=p['name'])


def _mischief_move(state, pid, where):
    """Mischief Maker: "each new round of initiative, this Pokemon may take its turn whenever it wants". Before its turn
    this round it can go `next` (right after the turn running now) or `last`; once it has had it, `next` makes it first in
    the next round. Like Quash, the order comes back as it was when the next round begins."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    ab = abilities.picks_own_turn(state, pid, p)
    if not ab:
        raise ValueError(f"{p['name']} can't choose when it takes its turn")
    order = state['turnOrder']
    if pid not in order:
        raise ValueError(f"{p['name']} isn't in the turn order")
    idx, cur = order.index(pid), state['turnIndex']
    if idx == cur:
        raise ValueError(f"It's {p['name']}'s turn right now")
    if idx > cur:
        if not state.get('quashRestoreOrder'):
            state['quashRestoreOrder'] = list(order)
        order.remove(pid)
        if where == 'last':
            order.append(pid)
            text = 'takes its turn last this round'
        else:
            order.insert(cur + 1, pid)
            text = 'takes its turn next'
    else:
        if where != 'next':
            raise ValueError(f"{p['name']} has already had its turn this round")
        p['mischiefFirstRound'] = state['round'] + 1
        text = 'takes the first turn of the next round'
    _log_event(state, 'ability', text=f"{p['name']}'s {ab}: it {text}", actorId=pid, actorName=p['name'])


def _grant_extra_turn(state, caster_id, target_id, move_name=''):
    """Tragic Hero: a willing creature that has just fallen below a third of its max HP (rounded down) is granted a new turn
    right after this reaction, once per creature per battle. Only records the grant (and the once-per-creature mark); the
    hand-over itself happens in _reaction_end, when the caster releases the floor."""
    caster = state['participants'].get(caster_id)
    target = state['participants'].get(target_id)
    if not caster or not target:
        raise ValueError('Unknown participant')
    if target.get('status') != 'participating':
        raise ValueError('Only a participating combatant can take an extra turn')
    if move_name in (target.get('usedOncePerCreature') or []):
        raise ValueError(f"{target['name']} has already been granted that this battle")
    if not (target.get('currentHP', 0) < (target.get('maxHP') or 0) // 3):
        raise ValueError(f"{target['name']} isn't below a third of their max HP")
    target.setdefault('usedOncePerCreature', []).append(move_name)
    state['pendingExtraTurn'] = target_id
    _log_event(state, 'extra-turn', text=f"{caster['name']} grants {target['name']} a second wind -- an extra turn right after this reaction",
               actorId=caster_id, actorName=caster['name'], targetId=target_id, targetName=target['name'])


def _hostile(state, a, b):
    """Whether two participants are on opposite sides: different `side`, or -- in PvP, where everyone is a 'player' -- different owners."""
    if a.get('side') != b.get('side'):
        return True
    return state.get('battleType') == 'pvp' and (a.get('owner') or '') != (b.get('owner') or '')


def _open_moved_away_window(state, mover_id, previous):
    """Pursuit: "when a creature moves away from you" -- called from _move_token once a move has landed. Every hostile creature
    that was nearer to the mover's old tile than to its new one becomes a candidate (their own range and reaction state are
    checked by _eligible_reactors). A switch-out has no trigger in this tool, so only walking away opens it."""
    if state.get('pendingReaction'):
        return  # one window at a time
    mover = state['participants'][mover_id]
    if mover.get('disengaged'):
        return  # Disengage: leaving reach this turn provokes nothing
    now = state['board']['tokens'][mover_id]
    away = set()
    for pid, p in state['participants'].items():
        tok = state['board']['tokens'].get(pid)
        if pid == mover_id or not tok or p.get('status') != 'participating' or not _hostile(state, mover, p):
            continue
        before = max(abs(previous['col'] - tok['col']), abs(previous['row'] - tok['row']))
        after = max(abs(now['col'] - tok['col']), abs(now['row'] - tok['row']))
        if after > before:
            away.add(pid)
    if away:
        _open_reaction_window(state, 'moved_away', mover_id, mover_id, '', only_ids=away)


def _reaction_end(state):
    if not state['reactingParticipantId']:
        raise ValueError('No reaction in progress')
    reactor = state['participants'].get(state['reactingParticipantId'])
    # turnIndex was never touched during the reaction, so the floor returns
    # to exactly where the normal order left off.
    state['reactingParticipantId'] = None
    if reactor and reactor.get('extraActionFrom'):
        # Rapid Orders (_rapid_orders), a held action (_use_held_action), the DM's turn (_dm_give_turn) or Tragic Hero's
        # extra turn is over: the floor goes back to whoever's turn it is.
        from_ = reactor['extraActionFrom']
        what = from_ if from_ in ('turn from the DM', 'extra turn') else f"extra action ({from_})"
        _log_event(state, 'extra-action-end', text=f"{reactor['name']}'s {what} ended",
                   actorId=reactor['id'], actorName=reactor['name'])
        reactor['extraActionFrom'] = None
    elif reactor:
        _log_event(state, 'reaction-end', text=f"{reactor['name']}'s reaction ended", actorId=reactor['id'], actorName=reactor['name'])
        # This reaction interrupted someone's extra action (_reaction_start): it carries on now.
        suspended = state['participants'].get(state.get('suspendedFloorId'))
        if suspended and suspended.get('status') == 'participating':
            state['reactingParticipantId'] = suspended['id']
    state['suspendedFloorId'] = None
    # The window (if this reactor came from one) may have been waiting on
    # them specifically -- now that they've released the floor, see if
    # everyone eligible has answered and it can close.
    _maybe_close_reaction_window(state)
    # Tragic Hero: "granted a new turn immediately after this reaction" -- the ally takes the floor right now, with a fresh
    # movement budget and bonus action, and gives it back the usual way (End Turn -> reaction-end). If the reaction
    # interrupted an extra action, that's finished first (the grant waits for the next reaction-end).
    if state['reactingParticipantId']:
        return
    extra_id = state.get('pendingExtraTurn')
    state['pendingExtraTurn'] = None
    extra = state['participants'].get(extra_id) if extra_id else None
    if extra and extra.get('status') == 'participating':
        extra['movementUsed'] = 0
        extra['dashed'] = False
        extra['bonusActionUsed'] = False
        extra['actionUsed'] = False
        extra['disengaged'] = False
        extra['extraActionFrom'] = 'extra turn'  # an extra turn, not a reaction: it can be reacted to, and windows close
        state['reactingParticipantId'] = extra_id
        _log_event(state, 'extra-turn', text=f"{extra['name']} takes an extra turn", actorId=extra_id, actorName=extra['name'])


# ---------------------------------------------------------------------------
# Reaction windows -- "does anyone want to react?" (see move-effects-schema.md's
# own reaction section). Opened by the ATTACKER's own client at the point their
# move's flow needs to pause (right after picking a target, for a `targeted`
# trigger; right after damage lands, for a `damaged` one) and waited on until it
# closes, same client-driven pattern _advance_turn/_reaction_start already use
# for "no server background timer, the client that cares tracks the clock".
# Actually reacting still goes through the EXISTING reaction-start/-end (turn
# authority, one holder at a time) -- a window is just who's ELIGIBLE and
# whether they've answered yet, not a second way to hold the floor.
# ---------------------------------------------------------------------------

# Chebyshev distance (5ft/square, a diagonal step costs the same as an
# orthogonal one -- the user's own rule, no vertical axis tracked yet).
_FT_PER_SQUARE = 5


def _grid_distance_ft(state, id_a, id_b):
    """Distance in feet between two participants' battle-map token positions,
    or None if either isn't placed. The user's own rule is every participant
    in the battle has to be on the map, but this stays defensive (excludes
    them from eligibility rather than crashing an attack over a missing
    token) instead of assuming that always holds true in practice."""
    tokens = state.get('board', {}).get('tokens', {})
    a, b = tokens.get(id_a), tokens.get(id_b)
    if not a or not b:
        return None
    # Edge to edge (a Large / Huge creature fills 2x2 / 3x3 squares, its token at the bottom-left one) and in 3D (a flyer
    # 30ft up is 30ft away from what's under it, a burrower 10ft down 10ft) -- the same as the app's creatureDistanceFt
    # (move-range.js), so a reaction / aura / ability range means the same thing on both sides.
    participants = state.get('participants', {})
    na = footprint_size((participants.get(id_a) or {}).get('size'))
    nb = footprint_size((participants.get(id_b) or {}).get('size'))
    dc = max(0, b['col'] - (a['col'] + na - 1), a['col'] - (b['col'] + nb - 1))
    dr = max(0, (b['row'] - nb + 1) - a['row'], (a['row'] - na + 1) - b['row'])
    vertical = abs((a.get('z') or 0) - (b.get('z') or 0))
    return max(max(dc, dr) * _FT_PER_SQUARE, vertical)


_BUFF_CONDITIONS = {'stab_doubled', 'guaranteed_next_crit'}  # Calm Mind / Tail Glow / Charge, Laser Focus


def _beneficial_kinds(move_data):
    """What a positive move does, for the 'beneficial' reactions that answer only some of them
    (`reactionBeneficialKinds`, migrate_effects_v112.py): 'stat_boost' (a stat raised -- AC, speed, attack and damage
    rolls, crit... -- by an effect or a stat-buff category) and 'heal' (HP recovered)."""
    kinds = set()
    cats = move_data.get('categories') or []
    if any('stat_buff' in c for c in cats) or 'boosted_attack_rolls' in cats:
        kinds.add('stat_boost')
    # (a "heal" category on a status cure -- Refresh, Heal Bell, Aromatherapy, Scrub Down -- is no HP recovered)
    if any('heal' in c for c in cats) and not any(e.get('kind') == 'stat_transfer' for e in move_data.get('effects') or []):
        kinds.add('heal')
    for e in move_data.get('effects') or []:
        kind = e.get('kind')
        if kind == 'stat':
            amount = e.get('amount')
            if not (isinstance(amount, (int, float)) and amount <= 0):
                kinds.add('stat_boost')
        elif kind == 'condition' and e.get('apply') in _BUFF_CONDITIONS:
            kinds.add('stat_boost')
        elif kind in ('heal', 'faint_pass_heal'):
            kinds.add('heal')
    return kinds


def _has_block_attack_effect(move_data):
    """True if this move's own effects include a `block_attack` (Protect,
    King's Shield, ...) -- see move-effects-schema.md's own section. What
    `ignoresProtect` (below) actually filters against: it never blocks a
    reaction move for any OTHER reason, only a block_attack one."""
    return any(e.get('kind') == 'block_attack' for e in (move_data.get('effects') or []))


_MELEE_TEXT = re.compile(r'\b(?:makes?|strike out with)\b[^.]{0,40}?\bmelee attack', re.I)


def _is_melee_move(move):
    """Whether a move attacks in melee: "melee" in its range ("Melee", "15ft. melee", "Melee (15ft.)") or a description that
    makes a melee attack at a distance (Fly's diving strike, Dimension Slash at 10ft, Hyperspace Hole). Mirrored by
    move-effects.js's isMeleeMoveRow -- a plain `range == 'Melee'` check missed every reach/dive melee move."""
    return 'melee' in str(move.get('range', '')).lower() or bool(_MELEE_TEXT.search(str(move.get('description', ''))))


def _eligible_reactors(state, moves_data, trigger, anchor_id, exclude_id, attacking_move_name=None, only_ids=None):
    """{participantId: [moveName, ...]} for every OTHER participant (never the
    attacker themselves) who knows at least one move flagged with this exact
    `trigger` ('targeted' | 'damaged') and is within that move's own
    `reactionRange` (feet) of `anchor_id` -- the target of the attack for
    `targeted`, or whoever just took damage for `damaged`. `reactionRange: 0`
    (the common case -- Noble Roar, Withdraw, Attract, ...) means the
    reaction only ever protects its own user, so only anchor_id itself can
    ever qualify for it; a move with a real range (Sentinel Strike's
    adjacent-ally intervention, Baby-Doll Eyes' 30ft, ...) can put someone
    ELSE in range of the anchor in the eligible set too. A participant with no
    token on the map (see _grid_distance_ft) never qualifies for a
    range-gated move, even range 0 -- an anchor with no token can't be
    "distance 0 from itself" reliably either, so this errs toward excluding
    rather than guessing.

    `attacking_move_name` (the move whose OWN attack opened this window --
    always known for 'targeted', which is exactly the family this matters
    for) is checked for `ignoresProtect` (Aqua Phase, Fly, Hyperspace Hole,
    ... -- "Protect and Detect reactions may not be used when hit by this
    attack"): when set, a candidate's block_attack move (Protect, King's
    Shield, ...) is skipped entirely -- not the whole participant, they may
    still have some OTHER eligible reaction move that isn't Protect-family
    and stays perfectly usable against an ignoresProtect attack."""
    moves_by_name = {m['name']: m for m in moves_data.get('moves', [])}
    attacking_move = moves_by_name.get(attacking_move_name) if attacking_move_name else None
    ignores_protect = bool(attacking_move and attacking_move.get('ignoresProtect'))
    # Psychic Fangs: "ends Light Screen, bypasses Reflect" -- those reaction moves are never offered against it.
    ignored_reactions = set((attacking_move or {}).get('ignoresReactionMoves') or ())
    # Infiltrator: "bypasses Light Screen and Reflect" -- the attacker's ability, the same way.
    if exclude_id:
        ignored_reactions |= set(abilities.ignored_reaction_moves(state, exclude_id))
    result = {}
    for pid, p in state['participants'].items():
        if pid == exclude_id or p.get('status') != 'participating':
            continue  # reaction-start itself requires 'participating' -- never offer one nobody could accept
        if p.get('reactionUsed'):
            continue  # one reaction per round -- spent until their own turn comes round again, so no popup either
        if any(s.get('kind') == 'condition' and s.get('apply') in REACTION_BLOCKING_CONDITIONS for s in _statuses_of(p)):
            continue  # confused, asleep...: reaction-start refuses it, so no offer it could never take (a 3v3 test)
        if only_ids is not None and pid not in only_ids:
            continue
        # Hidden away (underground -- Dig or burrowed on the map --, up in Fly, vanished...): can't step in for anyone
        # else; its own reactions (the anchor itself) are still offered.
        if pid != anchor_id and (untargetable_state(p) or _altitude_of(state, pid) < 0):
            continue
        anchor = state['participants'].get(anchor_id) or {}
        # Someone else being targeted / taking damage: every reaction of that kind protects "you or an ally" (Wide Guard,
        # Baby-Doll Eyes, Sentinel Strike, Pharaoh's Curse...) -- never offered when the one under attack is an enemy
        # (a 3v3 test offered Mekko Wide Guard as its own teammate attacked the other side).
        if trigger in ('targeted', 'damaged') and pid != anchor_id and _hostile(state, p, anchor):
            continue
        for move_name in (p.get('moves') or []):
            m = moves_by_name.get(move_name)
            triggers = m.get('reactionTrigger') if m else None
            if not triggers or trigger not in (triggers if isinstance(triggers, list) else [triggers]):
                continue
            # Reflect/Counter/... only answer a MELEE attack, Light Screen/Mirror Coat only a ranged one: `reactionAttackRange`
            # is checked against the attacking move's own range ("Melee" is the one melee range in the data).
            want = m.get('reactionAttackRange')
            if want and attacking_move is not None:
                if (want == 'melee') != _is_melee_move(attacking_move):
                    continue
            # Tragic Hero: only once the anchor is below 1/N of its max HP (rounded down), and only once per creature per battle.
            one_over = m.get('reactionAnchorHpBelowOneOver')
            if one_over and not (anchor.get('currentHP', 0) < (anchor.get('maxHP') or 0) // one_over):
                continue
            if m.get('oncePerCreature') and move_name in (anchor.get('usedOncePerCreature') or []):
                continue
            # Quick Guard: "attacked on the very first turn of the very first round of combat" (migrate_effects_v109.py)
            if m.get('reactionFirstTurnOnly') and not (state.get('round') == 1 and (state.get('turnIndex') or 0) == 0):
                continue
            if ignores_protect and _has_block_attack_effect(m):
                continue
            if move_name in ignored_reactions:
                continue
            # Strength Sap / Spectral Surge only answer a stat boost, Heal Block only a heal (migrate_effects_v112.py) --
            # Strength Sap blocked Healing Wish (the every-species test, the user's call 2026-12-18)
            wanted = m.get('reactionBeneficialKinds')
            if trigger == 'beneficial' and wanted and not (attacking_move and set(wanted) & _beneficial_kinds(attacking_move)):
                continue
            # Torment, Spite, Grudge ("attacks you", "when hit"): only the one hit reacts, and its range is how far the
            # attacker may be (migrate_effects_v111.py) -- they were offered when an ally in range was hit. Grudge also
            # needs that hit to have taken it to 0 HP.
            if m.get('reactionSelfOnly'):
                if pid != anchor_id:
                    continue
                if m.get('reactionAnchorAtZero') and (anchor.get('currentHP') or 0) > 0:
                    continue
                to_attacker = _grid_distance_ft(state, pid, exclude_id) if exclude_id else None
                if to_attacker is None or to_attacker > (m.get('reactionRange') or 0):
                    continue
                result.setdefault(pid, []).append(move_name)
                continue
            dist = _grid_distance_ft(state, pid, anchor_id)
            if dist is None or dist > (m.get('reactionRange') or 0):
                continue
            result.setdefault(pid, []).append(move_name)
    return result


def _close_stale_reaction_window(state):
    """A window whose time ran out a while ago with nobody holding the floor: closed as if its clock had been run. The
    client that opened it runs that clock (_close_reaction_window) -- a phone that went to sleep meanwhile never does,
    and the stale window would otherwise refuse every later one for the rest of the battle."""
    pr = state.get('pendingReaction')
    if pr and not _reaction_in_progress(state) and _now_ms() > (pr.get('staleAt') or pr.get('expiresAt') or 0) + _STALE_WINDOW_GRACE_MS:
        state['pendingReaction'] = None
        _log_event(state, 'reaction-window-close', text='Reaction window closed (time expired)')
        _finish_pending_switch(state)


_STALE_WINDOW_GRACE_MS = 5000  # past its expiry, so the opener's own countdown (and its retry) always gets there first
_REACTION_DECIDE_MS = 10000  # how long a creature has to decide, from the moment the offer is on its player's screen
_QUEUED_OFFER_CAP_MS = 120000  # an offer waiting behind another popup holds the clock this long at most
_PREPARING_CAP_MS = 15 * 60 * 1000  # a window held open by an attack that was never finished (the attacker's phone went away)


def _now_ms():
    return int(datetime.now(timezone.utc).timestamp() * 1000)


def _refresh_window_clock(state):
    """When the open reaction window runs out (the user's call, 2026-11-13). Every creature it was offered to gets its 10
    seconds from the moment the offer is on its player's screen (`shownAt`); an offer still waiting behind another popup
    there (`queuedAt`) holds the clock; a screen that never said anything (a phone asleep) counts from the opening, as
    before. A window opened while the attacker prepares (`preparing` -- rolls the attack and the damage) stays open until
    they're done. `expiresAt` (the window's, and each creature's own) is None while the clock is held; `staleAt` is the
    latest it may be closed at regardless (_close_stale_reaction_window, _close_reaction_window)."""
    pr = state.get('pendingReaction')
    if not pr:
        return
    opened = pr.get('openedAt') or _now_ms()
    preparing = bool(pr.get('preparing'))
    owns, caps = [], []
    for e in pr['eligible'].values():
        if e.get('responded'):
            e['expiresAt'] = None
            continue
        if e.get('shownAt'):
            own = e['shownAt'] + _REACTION_DECIDE_MS
        elif e.get('queuedAt'):
            own = None
            caps.append(e['queuedAt'] + _QUEUED_OFFER_CAP_MS)
        else:
            own = opened + _REACTION_DECIDE_MS
        if own is not None:
            owns.append(own)
        e['expiresAt'] = None if preparing else own
    if preparing:
        pr['expiresAt'] = None
        pr['staleAt'] = opened + _PREPARING_CAP_MS
    elif caps:
        pr['expiresAt'] = None
        pr['staleAt'] = max(caps + owns)
    else:
        pr['expiresAt'] = max(owns, default=opened + _REACTION_DECIDE_MS)
        pr['staleAt'] = pr['expiresAt']


def _close_reaction_window_if_due(state):
    """Closes the window now if its time has run out and nobody is reacting -- right after something moved its clock."""
    pr = state.get('pendingReaction')
    if not pr or _reaction_in_progress(state):
        return
    due = pr.get('expiresAt')
    if due is not None and _now_ms() >= due:
        state['pendingReaction'] = None
        _log_event(state, 'reaction-window-close', text='Reaction window closed (time expired)')
        _finish_pending_switch(state)


def _reaction_offer_seen(state, window_id, ids, shown, requeue=False):
    """A reactor's screen reports its offer: waiting behind another popup there (the clock holds for those creatures) or
    up on screen now (their 10 seconds start). For a window that's already gone, nothing to do. `requeue`: the offer
    went away on that screen and comes back later (another of its creatures reacted first) -- the time it was up doesn't
    count, their 10 seconds start over once it's shown again."""
    pr = state.get('pendingReaction')
    if not pr or pr.get('id') != window_id:
        return
    now = _now_ms()
    for pid in ids:
        e = pr['eligible'].get(pid)
        if not e or e.get('responded'):
            continue
        if requeue and not shown:
            e.pop('shownAt', None)
            e['queuedAt'] = now
        elif shown:
            e['shownAt'] = e.get('shownAt') or now
        elif not e.get('shownAt'):
            e['queuedAt'] = e.get('queuedAt') or now
    _refresh_window_clock(state)


def _reaction_window_ready(state, window_id, dropped=False):
    """The attacker finished rolling (attack and damage, or a miss): the window they opened as they started stops being
    held open. Anyone who has had their offer up for 10 seconds by now is out of time; the others keep what's left.
    `dropped`: the attack was cancelled instead -- nobody is asked any more, and the window closes (once a reaction
    under way, if any, is over)."""
    pr = state.get('pendingReaction')
    if not pr or pr.get('id') != window_id or not pr.get('preparing'):
        return
    pr['preparing'] = False
    if dropped:
        for e in pr['eligible'].values():
            e['responded'] = True
    _refresh_window_clock(state)
    _maybe_close_reaction_window(state)
    _close_reaction_window_if_due(state)


def _open_reaction_window(state, trigger, anchor_id, attacker_id, move_name, only_ids=None, preparing=False, anchor_ids=None):
    """`anchor_ids`: an area move's creatures -- whoever may react for any of them is offered it, and each reactor's
    entry remembers which of them it was offered for (`anchors`: a block protects those, see _block_pending_attack)."""
    _close_stale_reaction_window(state)
    # An attack made AS a reaction can't be reacted to (_reaction_start refuses it): offering it only stalled the attacker
    # -- its window could never close while the attacker itself held the floor (playtest 2026-12-02: Karl's Flame Burst
    # waited on close-reaction-window 54 times, Signe's Close Combat was paid twice).
    if _reaction_in_progress(state) and state.get('reactingParticipantId') == attacker_id:
        return {'opened': False}
    if state['pendingReaction']:
        raise ValueError('A reaction window is already open')
    anchors = [a for a in (anchor_ids or [anchor_id]) if a in state['participants']]
    if anchor_id not in state['participants'] or not anchors:
        raise ValueError('Unknown anchor participant: ' + anchor_id)
    moves_data = _load_move_data_file()
    moves_by_name = {m['name']: m for m in moves_data.get('moves', [])}
    per_move = {}  # (reactor, move) -> the anchors it was offered for
    for a in anchors:
        for pid, names in _eligible_reactors(state, moves_data, trigger, a, attacker_id, move_name, only_ids).items():
            for n in names:
                per_move.setdefault((pid, n), []).append(a)
    eligible, via = {}, {}
    for (pid, n), anc in per_move.items():
        # Wide Guard: "a damaging move that damages multiple allies within range" -- only an area move's window, with two or
        # more of those caught in it within its reach on the reactor's side (_eligible_reactors leaves the enemies out). It
        # used to be offered against a single-target Quick Attack (a 3v3 simulation, 2026-12-16; migrate_effects_v109.py).
        if (moves_by_name.get(n) or {}).get('reactionAreaOnly') and (not anchor_ids or len(anc) < 2):
            continue
        eligible.setdefault(pid, []).append(n)
        via.setdefault(pid, [])
        via[pid] += [a for a in anc if a not in via[pid]]
    if not eligible:
        return {'opened': False}  # nothing to wait for -- caller's flow proceeds immediately
    window_id = uuid.uuid4().hex[:8]
    state['pendingReaction'] = {
        'id': window_id,
        'trigger': trigger, 'anchorId': anchor_id, 'attackerId': attacker_id, 'moveName': move_name,
        **({'anchorIds': anchors} if anchor_ids else {}),
        'openedAt': _now_ms(), 'preparing': bool(preparing),
        'eligible': {pid: {'moves': names, 'responded': False, 'queuedAt': None, 'shownAt': None, 'anchors': via[pid]}
                     for pid, names in eligible.items()},
    }
    _refresh_window_clock(state)
    anchor_name = state['participants'][anchor_id]['name'] if not anchor_ids else \
        ', '.join(state['participants'][a]['name'] for a in anchors)
    _log_event(state, 'reaction-window-open',
               text=f"Reaction window open -- {', '.join(state['participants'][p]['name'] for p in eligible)} may react to {anchor_name}",
               targetId=anchor_id, targetName=anchor_name)
    return {'opened': True, 'windowId': window_id}


def _decline_reaction(state, pid):
    pr = state['pendingReaction']
    if not pr:
        raise ValueError('No reaction window open')
    entry = pr['eligible'].get(pid)
    if not entry:
        raise ValueError('Not eligible to react to this')
    entry['responded'] = True
    _refresh_window_clock(state)
    _maybe_close_reaction_window(state)


def _block_pending_attack(state, pid, move_name=''):
    """Called from _apply_status's own caller (combat-wip.js's
    _offerMoveEffects, special-casing a `block_attack` effect the same way it
    already does reroll_damage/heal -- see move-effects-schema.md) the moment
    a reactor actually USES a move like Protect: marks the CURRENT pending
    reaction's attack as blocked, so the attacker's own client (waiting in
    waitForReactionWindow) knows to skip its attack roll/damage step entirely
    once the window closes, instead of proceeding as if nothing happened.
    Requires the caller to actually be holding the floor via reaction-start
    (same turn-authority check as every other reaction action) for a real
    pending window they were eligible for -- applying a block_attack effect
    with no live reaction to attach it to (a stray apply-status call, a
    window that already closed) does nothing mechanically, same trust-the-
    flow reasoning as everywhere else in this file. Never closes the window
    itself -- reaction-end still does that, exactly like every other
    reaction; this only leaves a note for the attacker to find.

    `move_name` (the reactor's own blocking move, e.g. "Protect") is stored
    on the record purely for Feint's own later use -- see
    _negate_reaction_block, which needs to know what move's VP cost to
    refund half of. Every OTHER reader of `reactionBlock` (reaction-window.js's
    waitForReactionWindow) only ever looked at windowId/blockerName, so this
    is additive."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if state['reactingParticipantId'] != pid:
        raise ValueError('Not currently holding a reaction')
    pr = state.get('pendingReaction')
    if not pr or pid not in pr['eligible']:
        raise ValueError('No pending reaction to block with')
    state['reactionBlock'] = {
        'windowId': pr['id'], 'anchorId': pr['anchorId'], 'attackerId': pr['attackerId'],
        'blockerId': pid, 'blockerName': participant['name'], 'moveName': move_name,
        # who it protects: the creatures it was offered the reaction for (an area move's window has several)
        'anchors': list(pr['eligible'][pid].get('anchors') or [pr['anchorId']]),
    }
    # Every block of the window, kept (two creatures caught in one area move may both use Protect) -- the latest few.
    state['reactionBlocks'] = ((state.get('reactionBlocks') or []) + [dict(state['reactionBlock'])])[-10:]
    _log_event(state, 'reaction-block', text=f"{participant['name']} blocks the attack!",
               actorId=pid, actorName=participant['name'])


def _negate_reaction_block(state, pid, moves_data):
    """Feint's own mechanism: "When a creature you are targeting declares it
    will use Protect... you may use your reaction to activate Feint. Your
    attack bypasses the protection and resolves normally, and the target
    gets half the VP for the protection move refunded." Deliberately NOT
    modeled as a reaction to the reactor's own reaction -- this app's
    turn-authority model has exactly one floor-holder at a time, and by the
    time this can even be called the blocker's own reaction has already
    fully resolved (reactionBlock is set; the window may already be closed).
    Feint instead just checks identity against the recorded block: only the
    ORIGINAL ATTACKER of that specific block may ever call this, and only
    once (`rb['negated']` guards a double-use). No reaction-floor check at
    all -- this isn't "reacting" in the engine's sense, it's the attacker
    taking a follow-up action after learning the outcome, and this app has
    no reaction-economy tracking anywhere to spend against regardless (every
    already-shipped reaction move has this same gap).

    Never routed through the normal _apply_move/target-picker flow -- Feint
    is triggered directly from target-picker.js's own "blocked" state, not
    by the player picking a target and rolling an attack for it (there's
    nothing to target here; the attack it un-blocks is already fully
    specified by `reactionBlock`). So its own VP cost is charged HERE
    instead, same VP-floors-at-0-overflows-into-HP rule _apply_move already
    uses for every other move's cost."""
    rb = state.get('reactionBlock')
    if not rb:
        raise ValueError('No blocked attack to bypass')
    if rb.get('attackerId') != pid:
        raise ValueError('Not eligible to bypass this block')
    if rb.get('negated'):
        raise ValueError('Already bypassed')
    attacker = state['participants'].get(pid)
    if not attacker:
        raise ValueError('Unknown participant: ' + pid)

    moves_by_name = {m['name']: m for m in moves_data.get('moves', [])}
    feint = moves_by_name.get('Feint')
    feint_vp = js_parse_int(feint.get('vpCost')) if feint else 0
    new_vp = attacker['currentVP'] - (feint_vp or 0)
    new_hp = attacker['currentHP']
    if new_vp < 0:
        new_hp += new_vp
        new_vp = 0
    attacker['currentHP'] = new_hp
    attacker['currentVP'] = new_vp

    blocker = state['participants'].get(rb.get('blockerId'))
    blocker_move = moves_by_name.get(rb.get('moveName'))
    blocker_vp = js_parse_int(blocker_move.get('vpCost')) if blocker_move else 0
    refund = (blocker_vp or 0) // 2
    if blocker and refund:
        blocker['currentVP'] = (blocker.get('currentVP') or 0) + refund

    rb['negated'] = True
    refund_text = f" -- {blocker['name']} gets {refund} VP refunded" if blocker and refund else ''
    _log_event(state, 'move-used',
               text=f"{attacker['name']} used Feint (-{feint_vp or 0} VP) -- bypasses "
                    f"{blocker['name'] if blocker else 'the'} protection, the attack resolves normally{refund_text}",
               actorId=pid, actorName=attacker['name'], move='Feint', vpCost=feint_vp or 0)


def _apply_reaction_damage_multiplier(state, pid, multiplier, pool=None):
    """Wide Guard's own mechanism: "As a reaction, when a creature activates
    a damaging move that damages multiple allies within range, you may halve
    the damage dealt." Recorded the same way `_block_pending_attack` records
    a block -- {windowId, anchorId, attackerId, reactorId, reactorName,
    multiplier} on a new top-level `reactionDamageMultiplier` field -- so the
    attacker's own client (still polling in waitForReactionWindow) can pick
    it up once the window closes, matched by windowId exactly like
    reactionBlock already is. Same reaction-floor requirement as
    _block_pending_attack (the caller must actually be holding the floor for
    a real pending window they were eligible for) -- unlike
    _negate_reaction_block, this IS an ordinary reaction, not a follow-up
    action outside the floor-holding model."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if state['reactingParticipantId'] != pid:
        raise ValueError('Not currently holding a reaction')
    pr = state.get('pendingReaction')
    if not pr or pid not in pr['eligible']:
        raise ValueError('No pending reaction to apply this to')
    state['reactionDamageMultiplier'] = {
        'windowId': pr['id'], 'anchorId': pr['anchorId'], 'attackerId': pr['attackerId'],
        'anchors': list(pr['eligible'][pid].get('anchors') or [pr['anchorId']]),
        'reactorId': pid, 'reactorName': participant['name'], 'multiplier': multiplier,
        **({'pool': pool} if pool else {}),
    }
    pct = round((1 - multiplier) * 100)
    text = (f"{participant['name']} takes the hit on its VP -- half the damage drains VP instead of HP" if pool == 'vp'
            else f"{participant['name']} reduces the incoming damage by {pct}%!")
    _log_event(state, 'reaction-block', text=text, actorId=pid, actorName=participant['name'])


def _maybe_close_reaction_window(state):
    """Closes the window the moment every eligible participant has answered
    (accepted-and-finished their reaction, or explicitly declined), rather
    than always waiting out the full 10 seconds. No-ops while someone
    currently holds the floor -- see _close_reaction_window's own note on
    never cutting a reaction off mid-use."""
    pr = state['pendingReaction']
    if not pr or _reaction_in_progress(state):
        return
    if all(e['responded'] for e in pr['eligible'].values()):
        state['pendingReaction'] = None
        _log_event(state, 'reaction-window-close', text='Reaction window closed (all answered)')
        _finish_pending_switch(state)


def _close_reaction_window(state):
    """Called by the attacker's own client once its local countdown to the
    window's expiresAt runs out -- no server-side background timer in this
    request-per-action model (same reasoning as _advance_turn's client-driven
    turn timing). Refuses while someone currently holds the floor
    (reactingParticipantId set): never force-close mid-reaction just because
    the DECIDE window's clock ran out -- the caller retries shortly after
    instead. Treats anyone who never answered as having declined."""
    pr = state['pendingReaction']
    if not pr:
        return
    if _reaction_in_progress(state):
        raise ValueError('Someone is still reacting -- try again shortly')
    # Not before its time (a little leeway for the caller's clock): a reactor whose offer only just came up on their
    # screen, or that is still waiting behind another popup there, keeps their 10 seconds (_refresh_window_clock).
    due = pr.get('expiresAt') if pr.get('expiresAt') is not None else pr.get('staleAt')
    if due is not None and _now_ms() + 1500 < due:
        raise ValueError('The reaction window is still open -- try again shortly')
    state['pendingReaction'] = None
    _log_event(state, 'reaction-window-close', text='Reaction window closed (time expired)')
    _finish_pending_switch(state)


def _reaction_in_progress(state):
    """Someone is in the middle of a reaction -- not a creature taking an extra action (Rapid Orders, a held action, a turn
    from the DM, an extra turn), which holds the floor the same way (reactingParticipantId) but is no reaction anyone is
    waiting on: a reaction window opened by its own attack closes as usual (playtest 2026-11-12, it never did)."""
    rid = state.get('reactingParticipantId')
    if rid and rid == (state.get('pendingReaction') or {}).get('attackerId'):
        return False  # the floor holder is the attacker this window is about -- nobody else's reaction is under way
    return bool(rid) and not (state['participants'].get(rid) or {}).get('extraActionFrom')


def _active_participant_id(state):
    if state['reactingParticipantId']:
        return state['reactingParticipantId']
    if state['turnOrder']:
        return state['turnOrder'][state['turnIndex']]
    return None


# ---------------------------------------------------------------------------
# Statuses -- live effects on a participant: conditions, stat modifiers,
# advantage/disadvantage. The shape is a move's `effects` entry (see
# pi-server/docs/move-effects-schema.md) minus `when`/`choice` (those only
# decide WHETHER it gets applied, which the client works out from the rolls it
# recorded), plus who applied it and the runtime state of each `ends` entry.
# Any ONE ends entry firing removes the status. Nothing here rolls dice or
# decides a save -- humans do that at the table; the server only stores what
# they report and expires what the turn/round counters say has run out.
# ---------------------------------------------------------------------------

_STATUS_KINDS = ('condition', 'stat', 'roll', 'temp_hp', 'heal')
_END_TYPES = ('rounds', 'until_turn', 'save', 'concentration', 'encounter', 'long_rest', 'uses', 'instant', 'other', 'source_leaves')
# value2: a type_changed condition's optional second type (Reflect Type copying a
# dual-type creature) -- every other condition/kind only ever uses `value`.
# repeat: a `heal` status only (Aqua Ring/Ingrain's heal-over-time) -- 'start_of_turn' |
# 'end_of_turn', re-triggers the heal at the HOLDER's own turn boundary each time it's
# still active (see combat-wip.js's _promptTurnHeals). A one-shot `heal` effect (every
# drain, every plain heal-on-use move) never reaches this at all -- it's intercepted
# client-side and applied directly, same as reroll_damage.
# ability: a roll/stat saving_throws effect scoped to one ability only
# (Hammer Arm's "disadvantage on DEX saves") -- unset applies broadly, same
# as before this field existed. See move-effects.js's _abilityMatches.
# healTargetId: a `repeat` heal only, Wish's own "at the end of YOUR next
# turn, heal a target in range" -- the repeat-heal machinery always fires
# at the STATUS HOLDER's own turn boundary (combat-wip.js's
# _promptTurnHeals/_applyRecurringHeal), so the status has to be held by
# the CASTER (to fire at the caster's own next turn end, not the healed
# target's) with this field saying who actually receives it. Every other
# repeat heal (Aqua Ring, Ingrain) is self-only, so holder and recipient
# were always the same participant before this.
_STATUS_FIELDS = ('kind', 'apply', 'value', 'value2', 'stat', 'amount', 'set', 'roll', 'on', 'note', 'repeat', 'ability', 'healTargetId', 'against', 'appliesTo', 'noSwitch', 'tick', 'custom',
                  'exceptTypes', 'then', 'thenIf')


def _statuses_of(participant):
    return participant.setdefault('statuses', [])


def _status_label(s):
    """Human-readable name for a stored/incoming status, used in the log."""
    kind = s.get('kind')
    if kind == 'condition':
        if s.get('apply') == 'type_changed' and s.get('value'):
            types = s['value'] + (f"/{s['value2']}" if s.get('value2') else '')
            return f"type changed to {types}"
        if s.get('apply') == 'resistance_upgrade':
            scope = 'all types' if s.get('value') == 'all' else (s.get('value') or '')
            return f"resistance upgraded ({scope})"
        if s.get('apply') == 'granted_immunity':
            return f"immune to {s.get('value') or ''}"
        if s.get('apply') == 'condition_immunity':
            return 'immune to ' + ('all status conditions' if s.get('value') == 'all' else f"being {s.get('value')}")
        if s.get('apply') == 'item_effect':
            return f"under the effect of {s.get('value')}"
        if s.get('apply') == 'concentrating':
            return f"concentrating on {s.get('moveName') or 'a move'}"
        if s.get('apply') == 'charging':
            return f"charging {s.get('moveName') or 'a move'}"
        if s.get('apply') == 'soar_on_miss':
            return f"ready to soar {s.get('value') or 60}ft up if the attack misses"
        if s.get('apply') == 'being_swallowed':
            return 'being swallowed'
        return (s.get('apply') or '').replace('_', ' ')
    if kind == 'stat':
        stat = 'attack roll or saving throw' if s.get('stat') == 'attack_rolls_or_saving_throws' else (s.get('stat') or '').replace('_', ' ')
        if isinstance(s.get('amount'), dict) and s['amount'].get('dice'):
            return f"{stat} +{s['amount']['dice']}"  # Helping Hand's / Wing Command's bonus die, rolled when it's used
        if s.get('stat') == 'saving_throws' and s.get('ability'):
            stat = f"{s['ability']} {stat}"
        if 'set' in s:
            return f"{stat} set to {s['set']}"
        amount = s.get('amount')
        if amount == 'proficiency':
            return f'{stat} +proficiency bonus'
        if isinstance(amount, int):
            return f"{stat} {amount * s.get('stacks', 1):+d}"
        return stat
    if kind == 'temp_hp':
        remaining = s.get('remaining')
        return f"{remaining} temporary HP" if remaining is not None else 'temporary HP'
    if kind == 'heal':
        amount = s.get('amount') or {}
        pool = amount.get('pool', 'HP')
        if amount.get('fractionOfDamage'):
            return f"heal {round(amount['fractionOfDamage'] * 100)}% of damage dealt ({pool})"
        if amount.get('levelMultiple'):
            return f"heal {amount['levelMultiple']}x level ({pool})"
        if amount.get('dice'):
            return f"heal {amount['dice']}{' + MOVE' if amount.get('moveMod') else ''} ({pool})"
        return f"heal ({pool})"
    on = f"{s['ability']} saving throws" if s.get('on') == 'saving_throws' and s.get('ability') else (s.get('on') or '').replace('_', ' ')
    return f"{s.get('roll')} on {on}"


def _same_status(a, b):
    """Re-applying the same effect from the same source's same move refreshes
    (or stacks) it rather than piling up duplicates."""
    keys = ('kind', 'apply', 'value', 'stat', 'roll', 'on', 'sourceId', 'moveName')
    if _is_concentration_status(a) and _is_concentration_status(b):
        # A concentration's `value` is the turn it started ("round:turn" -- combat-wip.js _onMovePaid): using the same
        # move again restarts it, not a second one beside it (a 3v3 simulation, 2026-12-15: Double Team three times over).
        keys = tuple(k for k in keys if k != 'value')
    return all(a.get(k) == b.get(k) for k in keys)


def _prime_end(e, state, holder_id, source_id):
    """One incoming ends entry -> its stored form, with the runtime bookkeeping
    each type needs."""
    e = dict(e)
    kind = e['type']
    if kind == 'rounds':
        n = js_parse_int(e.get('n'))
        if n and n > 0:
            e['n'] = n
            e['expiresRound'] = state['round'] + n
        else:
            # Dice never got rolled, so there's nothing to schedule: keep it as
            # a reminder the holder's table removes by hand.
            unit = e.get('unit', 'round')
            return {'type': 'other', 'text': f"{e.get('dice', 'unrolled duration')} {unit}s"}
    elif kind == 'until_turn':
        e['count'] = max(1, js_parse_int(e.get('count')) or 1)
        who = source_id if e.get('whose') == 'source' else holder_id
        # "The end of their next turn", applied during their own turn, means the
        # following one -- so this turn's end doesn't count. `noSkip` opts a
        # caller OUT of that -- Confused's own "forfeits the rest of THIS
        # turn" (combat-wip.js's _promptConfusionCheck) is applied at the
        # START of the very turn it needs to expire at the END of, not their
        # NEXT one, so the disambiguation this skip exists for is exactly
        # backwards for it.
        e['skip'] = (not e.get('noSkip')) and e.get('point') == 'end' and who is not None and who == _active_participant_id(state)
    elif kind == 'uses':
        e['left'] = max(1, js_parse_int(e.get('n')) or 1)
    return e


def _apply_status(state, target_id, spec):
    target = state['participants'].get(target_id)
    if not target:
        raise ValueError('Unknown participant: ' + target_id)
    if spec.get('kind') not in _STATUS_KINDS:
        raise ValueError('status kind must be condition, stat, roll, temp_hp or heal')
    spec = _contrary_spec(state, target_id, target, spec)  # before Mist & co. judge whether it lowers a stat
    shield = None if spec.pop('ignoreShield', False) else blocking_shield(target, target_id, spec)
    if shield:
        # Mist/Safeguard -- a standing protection blocks THIS apply outright,
        # same "the app enforces what the rules say, no dice involved"
        # treatment as block_attack -- surfaced as an ordinary ValueError so
        # every existing apply-status call site's own error handling (just
        # fixed this session, see move-effects-schema.md's review-pass note)
        # already shows it correctly with no client changes needed.
        raise ValueError(f"{target['name']} is immune to that ({shield.title()})")
    terrain_block = terrain_blocked_status(terrains_affecting(state, target_id), target, spec)
    if terrain_block:
        raise ValueError(f"{target['name']} is immune to that ({terrain_block})")
    # Abilities (abilities.py): Limber, Insomnia, Own Tempo... on the target itself, an ally's aura in range (Sweet
    # Veil, Flower Veil), or a stat lock against someone else lowering a stat (Clear Body, Big Pecks...).
    # Synchronize hands its condition back "even if otherwise immune" (`ignoreImmunity`) -- abilities don't stop it.
    ability_block = None if spec.get('ignoreImmunity') else (
        abilities.condition_block(state, target_id, spec, _grid_distance_ft, _hostile)
        or abilities.stat_lock_block(state, target_id, spec))
    if ability_block:
        raise ValueError(f"{target['name']} is immune to that ({ability_block})")
    kept_off = item_rules.condition_immune(target, spec.get('apply')) if spec['kind'] == 'condition' else None
    if kept_off:
        raise ValueError(f"{target['name']} is immune to that ({kept_off})")
    raw_ends = spec.get('ends') or []
    for e in raw_ends:
        if not isinstance(e, dict) or e.get('type') not in _END_TYPES:
            raise ValueError('Unknown status end: ' + json.dumps(e))
    if (spec.get('kind') == 'condition' and str(spec.get('apply') or '').lower() == 'flinched'
            and all(e.get('type') == 'other' for e in raw_ends)):
        # Flinch with no duration of its own wears off at the end of the flinched creature's next turn (the user's call,
        # 2026-12-15) -- it used to last until someone removed it. One that has its own (Fake Out's 1d4 rounds) keeps it.
        raw_ends = [*raw_ends, {'type': 'until_turn', 'point': 'end', 'whose': 'target', 'count': 1}]

    source_id = spec.get('sourceId') or None
    source = state['participants'].get(source_id) if source_id else None
    source_name = source['name'] if source else spec.get('sourceName')
    move_name = spec.get('moveName', '')
    new = {k: spec[k] for k in _STATUS_FIELDS if k in spec}
    new.update({'sourceId': source_id, 'sourceName': source_name, 'moveName': move_name})
    from_text = f" (from {source_name}'s {move_name})" if source_name and move_name else ''

    if any(e['type'] == 'instant' for e in raw_ends):
        # Announced, never stored (e.g. a forced 15 ft move).
        _log_event(state, 'status-apply', text=f"{target['name']}: {_status_label(new)}{from_text}",
                   actorId=source_id, actorName=source_name, targetId=target_id, targetName=target['name'])
        return

    new['dc'] = js_parse_int(spec.get('dc'))
    new['appliedRound'] = state['round']
    if 'custom' in new:
        new['custom'] = _prime_custom_status(state, target_id, new['custom'])
        if not new['custom']:
            del new['custom']
    new['ends'] = [_prime_end(e, state, target_id, source_id) for e in raw_ends]

    if spec.get('kind') == 'condition' and spec.get('apply') == 'exhaustion':
        # Exhaustion is a single leveled status (1-6), not the usual
        # presence/absence condition -- and unlike every other status here,
        # a LATER application from a completely different source/move still
        # has to find and bump the SAME existing entry (_same_status's own
        # sourceId/moveName/value match would never do that, since the
        # whole point is the value changing). `value` on the incoming spec
        # is how many levels this application ADDS (the rulebook's own "one
        # or more levels, as specified" -- unspecified defaults to 1), not
        # the resulting level itself. Session-only for now (see the
        # status-conditions plan) -- no `ends` at all, cleared manually or
        # by a long rest outside combat, which this module has no hook into.
        return _apply_exhaustion(state, target, new, js_parse_int(spec.get('value')) or 1, from_text, source_id, source_name)

    statuses = _statuses_of(target)
    # A creature may concentrate on several moves at once (the user's call, 2026-10-15) -- a new one no longer ends the one
    # before; using the same move again just refreshes its own (_same_status below).
    existing = next((s for s in statuses if _same_status(s, new)), None)
    refreshed = False
    if not existing and abilities.is_status_condition(new):
        # A status condition never stacks (the user's call, 2026-12-15): already paralyzed and paralyzed again, from
        # anyone, refreshes the one it has -- the newest source, duration and DC -- instead of a second beside it.
        name = str(new.get('apply') or '').lower()
        existing = next((s for s in statuses if abilities.is_status_condition(s)
                         and str(s.get('apply') or '').lower() == name), None)
        refreshed = existing is not None
    new['id'] = existing['id'] if existing else uuid.uuid4().hex[:8]
    if spec.get('kind') == 'temp_hp':
        # A fresh pool, full size -- re-applying the same source's same move (Acupressure
        # re-rolled) REPLACES it outright via the existing/statuses[...] = new swap below,
        # same as any other non-stacking status; nothing here carries a partial pool over.
        new['remaining'] = js_parse_int(spec.get('amount')) or 0
    stackable = spec.get('kind') == 'stat' or (spec.get('kind') == 'condition' and spec.get('apply') == 'power_up')
    stack_max = js_parse_int((spec.get('stacks') or {}).get('max')) if stackable else None
    verb = 'is now'
    if stack_max:
        new['stackMax'] = stack_max
        new['stacks'] = min(stack_max, (existing.get('stacks', 1) if existing else 0) + 1)
        if new['stacks'] > 1:
            verb = f"stacked to x{new['stacks']}:"
    if existing:
        statuses[statuses.index(existing)] = new
    else:
        statuses.append(new)
    if new.get('kind') == 'condition' and new.get('apply') in INCAPACITATING_CONDITIONS:
        # Power-Up Punch: "all stacks are lost if you are incapacitated".
        statuses[:] = [s for s in statuses if s.get('apply') != 'power_up']
        # Outrage: "this attack stops if ... the user becomes incapacitated" -- a rampage's concentration ends (and with
        # it the move lock; its confusion follows, _concentration_end_effects). Logged after the new condition, below.
        stopped = [s for s in _concentrating_moves(target)
                   if (_move_record(s.get('moveName')).get('twoStage') or {}).get('stage') == 'rampage']
    else:
        stopped = []
    text = (f"{target['name']} is {_status_label(new)}" if _is_concentration_status(new)
            else f"{target['name']} {verb} {_status_label(new)}{from_text}"
            + (" -- it already had it, so it's refreshed (status conditions don't stack)" if refreshed else ''))
    _log_event(state, 'status-apply', text=text, actorId=source_id, actorName=source_name, targetId=target_id, targetName=target['name'])
    for s in stopped:
        if s in _statuses_of(target):
            _remove_status(state, target_id, s['id'], f"{target['name']} is {new.get('apply')}")
    _mirror_magic_coat(state, target, target_id, source, source_id, spec, new)
    if not existing and not spec.get('fromSynchronize'):
        _ability_condition_gained(state, target_id, new, source_id)  # Synchronize, Defiant, Shield Dust...


def _contrary_spec(state, target_id, target, spec):
    """Contrary: "moves that affect this Pokemon's stats have the opposite effect" (Growl raises its attack, Defense
    Curl lowers its AC). A move's `stat` change on the holder comes back flipped: a number negated, a 'proficiency'
    amount as minus its proficiency bonus, a speed multiplier turned over (x2 -> x0.5). A `set` (Superpower's STR 10)
    isn't a change and a dice bonus (Aromatic Mist's 1d4, the holder's choice to add) stays as it is; an ability's own
    stat effects aren't moves."""
    if spec.get('kind') != 'stat' or spec.get('set') is not None or not _move_record(spec.get('moveName')):
        return spec
    ab = abilities.inverts_stat_changes(state, target_id, target)
    if not ab:
        return spec
    amount = spec.get('amount')
    if isinstance(amount, (int, float)) and not isinstance(amount, bool):
        flipped = -amount
    elif amount == 'proficiency':
        flipped = -(js_parse_int(target.get('proficiency')) or 0)
    elif isinstance(amount, dict) and isinstance(amount.get('multiplier'), (int, float)) and amount['multiplier']:
        flipped = {**amount, 'multiplier': 1 / amount['multiplier']}
    else:
        return spec
    if flipped == amount:
        return spec
    _log_event(state, 'ability', text=f"{target['name']}'s {ab}: {spec.get('moveName')} has the opposite effect on it",
               actorId=target_id, actorName=target['name'])
    return {**spec, 'amount': flipped}


def _mirror_magic_coat(state, target, target_id, source, source_id, spec, new):
    """Magic Coat: "when an attack from a creature causes you to suffer from a negative status condition, they are also
    affected by the same condition." Runs after a condition lands on a target holding a `magic_coat` status, whenever it came
    from a different creature in range (the coat's `value`, in feet -- skipped when either has no token). The copy is applied
    through the ordinary path (so Safeguard/Misty Terrain/immunities can still stop it) and never mirrors again."""
    if spec.get('mirrored') or not source or source_id == target_id:
        return
    if new.get('kind') != 'condition' or new.get('apply') not in MISTY_BLOCKED_CONDITIONS:
        return
    coat = next((s for s in _statuses_of(target) if s.get('kind') == 'condition' and s.get('apply') == 'magic_coat'), None)
    if not coat:
        return
    dist = _grid_distance_ft(state, target_id, source_id)
    if dist is not None and isinstance(coat.get('value'), (int, float)) and dist > coat['value']:
        return
    mirror = {k: v for k, v in spec.items() if k not in ('sourceId', 'sourceName', 'moveName')}
    mirror.update({'sourceId': target_id, 'sourceName': target['name'], 'moveName': 'Magic Coat', 'mirrored': True})
    try:
        _apply_status(state, source_id, mirror)
    except ValueError as e:
        _log_event(state, 'status-apply', text=f"Magic Coat reflects the condition at {source['name']}, but it fails: {e}",
                   actorId=target_id, actorName=target['name'], targetId=source_id, targetName=source['name'])


def _apply_exhaustion(state, target, new, increment, from_text, source_id, source_name):
    """See _apply_status's own call site for why this is special-cased
    entirely outside the generic stacking path."""
    existing = next((s for s in _statuses_of(target) if s.get('kind') == 'condition' and s.get('apply') == 'exhaustion'), None)
    if existing:
        existing['value'] = min(6, (existing.get('value') or 1) + increment)
        level = existing['value']
        text = f"{target['name']}'s Exhaustion increases to level {level}{from_text}"
    else:
        new['value'] = min(6, increment)
        new['id'] = uuid.uuid4().hex[:8]
        level = new['value']
        _statuses_of(target).append(new)
        text = f"{target['name']} gains Exhaustion (level {level}){from_text}"
    _log_event(state, 'status-apply', text=text, actorId=source_id, actorName=source_name,
               targetId=target['id'], targetName=target['name'])
    if level >= 6:
        # The rulebook's own level-6 effect is death outright -- deliberately
        # NOT auto-applied (no HP/fainted change here), same precedent as
        # Self-Destruct's own forced-death-save chain being left as a human
        # judgment call rather than automated.
        _log_event(state, 'status-apply', text=f"{target['name']} has reached Exhaustion level 6 -- death, per the rulebook (not auto-applied; a human decides how this plays out)",
                   targetId=target['id'], targetName=target['name'])


def _find_status(state, target_id, status_id):
    target = state['participants'].get(target_id)
    if not target:
        raise ValueError('Unknown participant: ' + target_id)
    for s in _statuses_of(target):
        if s['id'] == status_id:
            return target, s
    raise ValueError('Unknown status: ' + status_id)


def _remove_status(state, target_id, status_id, reason=''):
    target, s = _find_status(state, target_id, status_id)
    _statuses_of(target).remove(s)
    _log_event(state, 'status-remove', text=f"{target['name']}: {_status_label(s)} ended" + (f' ({reason})' if reason else ''),
               targetId=target_id, targetName=target['name'])
    if _is_concentration_status(s):
        _end_concentration_effects(state, target_id, s.get('moveName'))


# A creature concentrating on a move (`concentrating`) or charging one up (`charging` -- Dragonfire's turn of drawing in
# air, which needs no concentration): the card's Concentration section, and what a second use of a two-stage move looks
# for (combat-wip.js's _twoStageFlow).
CONCENTRATION_STATUSES = ('concentrating', 'charging')


def _is_concentration_status(s):
    return s.get('kind') == 'condition' and s.get('apply') in CONCENTRATION_STATUSES


def _concentrating_moves(p):
    """The moves `p` is concentrating on (not `charging` -- drawing in air for a two-stage move needs no concentration)."""
    return [st for st in _statuses_of(p) if st.get('kind') == 'condition' and st.get('apply') == 'concentrating']


def _health_with_temp(p):
    return (p.get('currentHP') or 0) + sum(max(0, st.get('remaining') or 0) for st in _statuses_of(p) if st.get('kind') == 'temp_hp')


def _concentrators_health(state):
    """id -> HP + temporary HP of every creature concentrating on something, before an action runs (_mutate)."""
    return {pid: _health_with_temp(p) for pid, p in state['participants'].items() if _concentrating_moves(p)}


def concentration_save_dc(damage):
    """Half the damage taken, rounded up, at least 10 (the DM's rule, 2026-10-15): 22 -> DC 11, 23 -> DC 12, under 21 -> 10."""
    return max(10, -(-int(damage) // 2))


def _end_all_concentration(state, pid, reason):
    p = state['participants'].get(pid)
    for st in list(_concentrating_moves(p) if p else []):
        if st in _statuses_of(p):
            _remove_status(state, pid, st['id'], reason)


def _check_concentration_after_damage(state, before):
    """Damage to a concentrating creature (an attack, a zone, burn, recoil -- anything that lowered its HP or temporary HP in
    this action) calls for a Constitution save to keep it: DC half the damage, at least 10. One save per hit; a failure ends
    every move it concentrates on (the user's call, 2026-10-15). Its owner's screen (a player's, or the DM console for the
    DM's creatures) shows the save (combat-wip.js _answerConcentrationChecks) and sends concentration-save. Fainting ends
    all its concentration at once, no save."""
    for pid, was in before.items():
        p = state['participants'].get(pid)
        if not p or not _concentrating_moves(p):
            continue
        damage = was - _health_with_temp(p)
        if damage <= 0:
            continue
        if (p.get('currentHP') or 0) <= 0:
            _end_all_concentration(state, pid, 'fainted')
            continue
        check_id = uuid.uuid4().hex[:10]
        state.setdefault('concentrationChecks', {})[check_id] = {
            'id': check_id, 'participantId': pid, 'owner': p.get('owner') or '', 'damage': damage,
            'dc': concentration_save_dc(damage), 'moves': [st.get('moveName') or '?' for st in _concentrating_moves(p)],
        }


def _concentration_save(state, check_id, outcome, roll_note=''):
    """The owner's answer to a concentration check: 'pass' keeps it, 'fail' ends every concentration the creature holds,
    'skip' (the popup was closed) leaves it to be handled by hand."""
    check = state.setdefault('concentrationChecks', {}).pop(check_id, None)
    if not check:
        return
    p = state['participants'].get(check['participantId'])
    if not p or not _concentrating_moves(p):
        return
    note = f' ({roll_note})' if roll_note else ''
    if outcome == 'pass':
        _log_event(state, 'save', text=f"{p['name']} kept its concentration (DC {check['dc']} after {check['damage']} damage){note}",
                   targetId=p['id'], targetName=p['name'])
    elif outcome == 'fail':
        _log_event(state, 'save', text=f"{p['name']} lost its concentration (DC {check['dc']} after {check['damage']} damage){note}",
                   targetId=p['id'], targetName=p['name'])
        _end_all_concentration(state, p['id'], 'concentration lost')
        # Other hits still waiting on a save for it have nothing left to keep.
        for cid in [k for k, c in state['concentrationChecks'].items() if c['participantId'] == p['id']]:
            state['concentrationChecks'].pop(cid, None)


def _end_concentration_effects(state, holder_id, move_name):
    """`holder_id`'s concentration on `move_name` ended (dropped, replaced, run out, or released): every effect it was
    holding up goes with it -- the statuses that move put on anyone that end on concentration (Swords Dance's +1 AC, Fire
    Spin's burning) and the concentration zones the holder made (Poison Gas, Hail)."""
    for p in state['participants'].values():
        for s in list(_statuses_of(p)):
            if (s.get('sourceId') == holder_id and s.get('moveName') == move_name and not _is_concentration_status(s)
                    and any(e.get('type') == 'concentration' for e in s.get('ends') or [])):
                _statuses_of(p).remove(s)
                _log_event(state, 'status-remove', text=f"{p['name']}: {_status_label(s)} ended (concentration on {move_name} ended)",
                           targetId=p['id'], targetName=p['name'])
    # Only that move's zones: with several concentrations going, dropping one must leave the others' (a zone saved before
    # zones carried their move counts as this one's).
    mine = lambda z: z.get('concentration') and z.get('sourceId') == holder_id and (z.get('moveName') or move_name) == move_name
    for key in ('terrain', 'weather'):
        zones = state.get(key + 'Zones') or []
        gone = [z for z in zones if mine(z)]
        if gone:
            state[key + 'Zones'] = [z for z in zones if z not in gone]
        field = state.get(key)
        if field and mine(field):
            gone.append(field)
            state[key] = None
        for z in gone:
            _log_event(state, 'terrain', text=f"The {z.get('name')} fades (concentration ended)")
    _concentration_end_effects(state, holder_id, move_name)


def _move_record(move_name):
    """The move data's whole record for `move_name` (effects, twoStage...), or {}."""
    if not move_name:
        return {}
    return next((m for m in _load_move_data_file().get('moves', []) if m.get('name') == move_name), None) or {}


def _concentration_end_effects(state, holder_id, move_name):
    """Outrage: "when this move ends, either after the third round or from breaking concentration, you become confused" --
    the move's effects with `when: concentration_end`, put on the holder however its concentration on the move ended (run
    out, a failed save, dropped, the last round used). Not on a fainted one: it has nothing left to rampage with."""
    holder = state['participants'].get(holder_id)
    if not holder or (holder.get('currentHP') or 0) <= 0:
        return
    for e in _move_record(move_name).get('effects') or []:
        if (e.get('when') or {}).get('type') != 'concentration_end':
            continue
        spec = {k: v for k, v in e.items() if k not in ('when', 'target', 'note')}
        spec.update({'sourceId': holder_id, 'sourceName': holder['name'], 'moveName': move_name, 'ends': e.get('ends') or []})
        try:
            _apply_status(state, holder_id, spec)
        except ValueError as err:
            _log_event(state, 'status-apply', text=f"{holder['name']}'s {move_name} ends -- {err}",
                       targetId=holder_id, targetName=holder['name'])


def _soar_after_attack(state, kind, target_id):
    """Skyward Soar: "if this causes the attack to miss, you're now 60ft. up in the air". Its `soar_on_miss` marker
    (migrate_effects_v108.py) lifts the holder to its value on the next attack logged as a miss against it, and goes away
    on a hit -- every client's miss and hit lines come through log-event, so it's caught here once."""
    if kind not in ('miss', 'damage') or not target_id:
        return
    p = state['participants'].get(target_id)
    marker = next((x for x in _statuses_of(p) if x.get('kind') == 'condition' and x.get('apply') == 'soar_on_miss'), None) if p else None
    if not marker:
        return
    _statuses_of(p).remove(marker)
    if kind == 'miss':
        z = js_parse_int(marker.get('value')) or 60
        try:
            _set_token_altitude(state, target_id, z)
            _log_event(state, 'move', text=f"{p['name']} soars {z}ft up into the air ({marker.get('moveName') or 'Skyward Soar'})",
                       actorId=target_id, actorName=p['name'])
        except ValueError as err:
            _log_event(state, 'move', text=f"{p['name']}: {marker.get('moveName') or 'Skyward Soar'} -- {err}", actorId=target_id, actorName=p['name'])


def _status_then(state, participant, s):
    """A status that runs its course puts its `then` on the holder (the user's call, 2026-12-15: what can be automatic is):
    Yawn's drowsiness -> asleep at the end of its next turn, Light Spike's drowsiness -> unconscious, Flavor Savor's
    swallow on the user's next turn. Only while the holder is still in the battle; `thenIf: "source_concentrating"` also
    needs the source still concentrating on the move (Flavor Savor's "if you kept your concentration"). Not when the
    status is cured or removed by hand (_remove_status) -- only when it wears off."""
    follow = s.get('then')
    if not isinstance(follow, dict) or participant.get('status') != 'participating':
        return
    source = state['participants'].get(s.get('sourceId') or '')
    if s.get('thenIf') == 'source_concentrating':
        if not source or not any(_is_concentration_status(x) and x.get('moveName') == s.get('moveName') for x in _statuses_of(source)):
            return
    spec = {**follow, 'sourceId': s.get('sourceId'), 'sourceName': s.get('sourceName'), 'moveName': s.get('moveName', '')}
    try:
        _apply_status(state, participant['id'], spec)
    except ValueError as err:
        _log_event(state, 'status-apply', text=f"{participant['name']}: {s.get('moveName') or 'it'} -- {err}",
                   targetId=participant['id'], targetName=participant['name'])


def _consume_ignore_immunities(state, pid, attacker, move_type, move_name):
    """Foresight's "on the NEXT ghost/normal/fighting move" -- a one-move status (`uses` end).
    Called BEFORE the multiplier: the move that binds it still benefits, a stale one is already gone. It
    binds to the first matching move + round, so every target of an AoE still ignores
    immunities; any other matching move (or the same move in a later round) spends it."""
    for s in list(_statuses_of(attacker)):
        if s.get('kind') != 'condition' or s.get('apply') != 'ignore_immunities':
            continue
        if not any(e.get('type') == 'uses' for e in s.get('ends', [])):
            continue  # Odor Sleuth's duration-based aura, not a one-shot
        if str(move_type).upper() not in [t.strip().upper() for t in str(s.get('value') or '').split(',')]:
            continue
        bound = s.get('boundMove')
        if bound is None:
            s['boundMove'], s['boundRound'] = move_name, state.get('round', 0)
        elif bound != move_name or s.get('boundRound') != state.get('round', 0):
            _remove_status(state, pid, s['id'], 'used up')


def _use_status(state, target_id, status_id):
    """Consumes one use of a `uses` end (an advantage/disadvantage or bonus that
    lasts "the next attack"); the status goes away once a uses entry runs out."""
    target, s = _find_status(state, target_id, status_id)
    for e in s.get('ends', []):
        if e.get('type') == 'uses' and e.get('left', 0) > 0:
            e['left'] -= 1
            if e['left'] <= 0:
                _remove_status(state, target_id, status_id, 'used up')
            return
    raise ValueError('That status has no uses left')


def _expire_status(state, participant, s, why):
    if not any(x is s for x in _statuses_of(participant)):
        return  # already gone -- ended along with a concentration that wore off in the same sweep
    _statuses_of(participant).remove(s)
    _log_event(state, 'status-expire', text=f"{participant['name']}: {_status_label(s)} wore off ({why})",
               targetId=participant['id'], targetName=participant['name'])
    _status_then(state, participant, s)
    if _is_concentration_status(s):
        _end_concentration_effects(state, participant['id'], s.get('moveName'))


def _expire_statuses_on_turn_point(state, pid, point):
    """A turn just ended/started for `pid`: fire every until_turn end waiting on it."""
    for p in state['participants'].values():
        for s in list(_statuses_of(p)):
            if not any(x is s for x in _statuses_of(p)):
                continue  # ended along with a concentration earlier in this sweep
            for e in s.get('ends', []):
                if e.get('type') != 'until_turn' or e.get('point') != point:
                    continue
                who = s.get('sourceId') if e.get('whose') == 'source' else p['id']
                if who != pid:
                    continue
                if e.get('skip'):
                    e['skip'] = False
                    continue
                e['count'] = e.get('count', 1) - 1
                if e['count'] <= 0:
                    _expire_status(state, p, s, f'{point} of the turn')
                    break


# ---------------------------------------------------------------------------
# The DM's own status conditions (the Admin module's Status conditions tab, the user's call, 2026-10-20): a `condition`
# status carrying `custom` -- {trigger, turns, recurring, effect, amount, description} -- that goes off at its trigger:
# its effect (damage, heal, VP gain / drain) happens by itself, and whoever controls the creature gets a popup with the
# description (statusNotices, combat-wip.js's _showStatusNotices) to handle the rest. Not recurring: it wears off after.
# ---------------------------------------------------------------------------

_CUSTOM_TRIGGERS = ('turn_start', 'turn_end', 'round_start', 'round_end', 'turns_start', 'turns_end')
_CUSTOM_EFFECTS = ('damage', 'heal', 'vp_gain', 'vp_drain')
_MAX_NOTICES = 30


def _prime_custom_status(state, target_id, c):
    """An incoming custom definition -> its stored form, with its countdown (`left`). "The end of your next turn" given
    during the holder's own turn means the following one, so this turn's end is skipped (like until_turn's skip)."""
    if not isinstance(c, dict) or c.get('trigger') not in _CUSTOM_TRIGGERS:
        return None
    turns = max(1, js_parse_int(c.get('turns')) or 1)
    out = {'trigger': c['trigger'], 'turns': turns, 'left': turns, 'recurring': bool(c.get('recurring')),
           'effect': c.get('effect') if c.get('effect') in _CUSTOM_EFFECTS else '',
           'amount': max(0, js_parse_int(c.get('amount')) or 0), 'description': str(c.get('description') or '')[:600]}
    # Only a turn that's really under way -- not the first one in the order before the battle has started, nor a
    # creature taking a reaction or a turn the DM gave it (those end without its turn-end hooks)
    turn_of = state['turnOrder'][state['turnIndex']] if state.get('started') and state['turnOrder'] else None
    out['skip'] = c['trigger'] in ('turn_end', 'turns_end') and target_id == turn_of
    return out


def _custom_status_point(state, point, pid=None):
    """A turn point ('turn_start' / 'turn_end' of `pid`) or a round point ('round_start' / 'round_end', everyone):
    the custom statuses waiting on it go off -- the "X turns" ones when their count runs out."""
    holders = [state['participants'].get(pid)] if pid else list(state['participants'].values())
    for p in holders:
        # Fainted: nothing goes off (a Heal would bring it back, a Damage hit it again) -- it waits, countdown and all
        if not p or p.get('status') != 'participating' or (js_parse_int(p.get('currentHP')) or 0) <= 0:
            continue
        for st in list(_statuses_of(p)):
            c = st.get('custom')
            if not isinstance(c, dict) or not any(x is st for x in _statuses_of(p)):
                continue
            trig = c.get('trigger')
            if point in ('turn_start', 'turn_end'):
                end = point.split('_')[1]
                if trig not in (f'turn_{end}', f'turns_{end}'):
                    continue
                if c.get('skip'):
                    c['skip'] = False
                    continue
                if trig.startswith('turns_'):
                    c['left'] = (js_parse_int(c.get('left')) or 1) - 1
                    if c['left'] > 0:
                        continue
                    c['left'] = max(1, js_parse_int(c.get('turns')) or 1)
            elif trig != point:
                continue
            _fire_custom_status(state, p, st)


def _fire_custom_status(state, p, st):
    c = st['custom']
    name = st.get('apply') or 'Status'
    amount = js_parse_int(c.get('amount')) or 0
    effect = c.get('effect') or ''
    did = ''
    if effect and amount > 0:
        if effect == 'damage':
            p['currentHP'] = (p.get('currentHP') or 0) - _absorb_temp_hp(state, p, amount)
            did = f'takes {amount} damage'
        elif effect == 'heal':
            before = p.get('currentHP') or 0
            p['currentHP'] = max(before, min(p.get('maxHP') or before + amount, before + amount))
            did = f"regains {p['currentHP'] - before} HP"
        elif effect == 'vp_gain':
            before = p.get('currentVP') or 0
            p['currentVP'] = max(before, min(p.get('maxVP') or before + amount, before + amount))
            did = f"gains {p['currentVP'] - before} VP"
        elif effect == 'vp_drain':
            before = p.get('currentVP') or 0
            p['currentVP'] = max(0, before - amount)
            did = f"loses {before - p['currentVP']} VP"
    _log_event(state, 'status-trigger', text=f"{p['name']}'s {name} goes off" + (f' -- {did}' if did else ''),
               actorId=p['id'], actorName=p['name'])
    notices = state.setdefault('statusNotices', [])
    notices.append({'id': uuid.uuid4().hex[:8], 'participantId': p['id'], 'owner': p.get('owner') or DM_OWNER,
                    'name': p['name'], 'status': name, 'description': c.get('description') or st.get('note') or '',
                    'effect': did, 'round': state.get('round', 0)})
    del notices[:-_MAX_NOTICES]
    if not c.get('recurring'):
        _expire_status(state, p, st, 'it went off')


def _absorb_temp_hp(state, target, amount):
    """Drains `amount` of incoming damage from any active `temp_hp` status on
    `target` before it reaches real HP (standard temp-HP absorption order),
    removing the status once its pool empties. Returns the leftover still owed
    to currentHP (0 if the pool covered it all, `amount` unchanged if there's
    no active pool or amount isn't positive -- healing/0-damage never touches it)."""
    remaining = amount
    if remaining <= 0:
        return remaining
    for s in list(_statuses_of(target)):
        if remaining <= 0:
            break
        if s.get('kind') != 'temp_hp':
            continue
        pool = s.get('remaining', 0)
        if pool <= 0:
            continue
        absorbed = min(pool, remaining)
        s['remaining'] = pool - absorbed
        remaining -= absorbed
        _log_event(state, 'status-absorb', text=f"{target['name']}'s temporary HP absorbed {absorbed} damage",
                   targetId=target['id'], targetName=target['name'])
        if s['remaining'] <= 0:
            _remove_status(state, target['id'], s['id'], 'absorbed')
    return remaining


def _expire_statuses_by_round(state):
    for p in state['participants'].values():
        for s in list(_statuses_of(p)):
            if not any(x is s for x in _statuses_of(p)):
                continue  # ended along with a concentration earlier in this sweep
            if any(e.get('type') == 'rounds' and e.get('expiresRound') is not None
                   and state['round'] >= e['expiresRound'] for e in s.get('ends', [])):
                _expire_status(state, p, s, 'duration over')


def _apply_move(conn, state, pid, move_name, vp_cost, target_id, dice_roll, move_type):
    attacker = state['participants'].get(pid)
    if not attacker:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    incap = _incapacitating_status(attacker)
    if incap:
        raise ValueError(f"{attacker['name']} is {incap['apply']} and can't act")
    # Disable/Imprison/Oblivion Ink/Torment's own "this move can't be used"
    # and Encore's own "can ONLY use this move" -- the one real enforcement
    # point this whole family needed (conditions.py's own disabled_moves/
    # move_lock), since nothing here previously tracked per-move usability
    # at all.
    if move_name in disabled_moves(attacker):
        raise ValueError(f"{attacker['name']}'s {move_name} is currently disabled")
    lock = move_lock(attacker)
    if lock and move_name != lock:
        raise ValueError(f"{attacker['name']} can only use {lock} right now")
    # Burrowed on the map (token below the ground): no attacking from down there -- only a move like Dig (which strikes
    # from underneath) or one on itself alone (range "Self": a buff, no cone or line); for anything else it has to come
    # back up to the surface first. (The user's rule, 2026-10-14.)
    if _altitude_of(state, pid) < 0:
        record = next((m for m in _load_move_data_file().get('moves', []) if m['name'] == move_name), None) or {}
        if record.get('semiInvulnerable') != 'underground' and str(record.get('range') or '').strip().lower() != 'self':
            raise ValueError(f"{attacker['name']} is burrowed underground -- it has to come up to the surface before using "
                             f"{move_name} (only a move like Dig, or one on itself, works from down there)")
    if move_name == TRAINER_ATTACK_MOVE:
        # A trainer's basic Attack is their action, same as Disengage (see _disengage).
        if attacker.get('actionUsed'):
            raise ValueError(f"{attacker['name']} has already used their action this turn")
        attacker['actionUsed'] = True
    state['started'] = True  # see _rebuild_turn_order -- someone acting means turn order is now live

    # VP floors at 0; overflow drains the user's own HP with NO floor --
    # negative HP is how this game reads injury severity/death saves, and
    # that applies to self-inflicted VP overflow exactly like any other
    # damage. (This used to clamp the overflow at 0 HP -- a bug, fixed here
    # together with the same clamp in combat.js's onUseMove and three other
    # spots in that file.)
    new_vp = attacker['currentVP'] - vp_cost
    new_hp = attacker['currentHP']
    short = 0
    if new_vp < 0:
        short = -new_vp
        new_hp += new_vp
        new_vp = 0
    attacker['currentHP'] = new_hp
    attacker['currentVP'] = new_vp
    # (the shortfall said out loud: it used to show only as unexplained HP loss -- a 3v3 simulation, 2026-12-15)
    _log_event(state, 'move-used', text=f"{attacker['name']} used {move_name} (-{vp_cost} VP"
               + (f" -- out of VP, {short} came off HP)" if short else ")"),
               actorId=pid, actorName=attacker['name'], move=move_name, vpCost=vp_cost)

    outcome = {}
    if target_id:
        target = state['participants'].get(target_id)
        if not target:
            raise ValueError('Unknown target: ' + target_id)
        if dice_roll:
            multiplier = _type_multiplier(conn, move_type, target.get('type1'), target.get('type2'), target, attacker)
            actual_damage = round(dice_roll * multiplier)
            leftover = _absorb_temp_hp(state, target, actual_damage)
            target['currentHP'] -= leftover  # no floor, same reasoning as above
            outcome = {'multiplier': multiplier, 'damageApplied': actual_damage}
            move_label = f' with {move_name}' if move_name else ''
            _log_event(
                state, 'damage',
                text=f"{attacker['name']} hit {target['name']}{move_label} for {actual_damage} damage ({multiplier}x)",
                actorId=pid, actorName=attacker['name'], targetId=target_id, targetName=target['name'],
                move=move_name, moveType=move_type, amount=actual_damage, multiplier=multiplier,
            )
    return outcome


def _apply_retaliation(conn, holder_id, target_id, dice_roll):
    """Fire Shield's own "whenever a creature hits you with a melee attack, the shield erupts for
    2d8 fire damage". A PASSIVE trigger -- not a reaction, no floor-grab -- so it's applied on
    behalf of a participant who isn't the active turn (turn_check=False). Gated on the holder
    actually carrying a `retaliation_on_melee_hit` status (value = damage type), so the action
    can't be used to deal arbitrary off-turn damage."""
    outcome = {}

    def run(state):
        holder = state['participants'].get(holder_id)
        status = next((s for s in _statuses_of(holder or {}) if s.get('kind') == 'condition' and s.get('apply') == 'retaliation_on_melee_hit'), None)
        if not status:
            raise ValueError('No retaliation shield active on this participant')
        outcome.update(_apply_damage_to_target(
            conn, state, holder_id, target_id, dice_roll, status.get('value') or '', status.get('moveName') or '',
            turn_check=False))

    result = _mutate(conn, run)
    result.update(outcome)
    return result


def _apply_damage(conn, pid, target_id, dice_roll, move_type, species, move_name='', crit=False, pool='hp', soften=None, decoy_move=None):
    """The other half of resolving an attack, split out from use-move: that
    action's VP cost was for a single-participant local engine (combat.js's
    own move popup, driven client-side) that already handles spending VP and
    each move's special-case mechanics (Ingrain, Stockpile, etc.) entirely
    on its own, synced up via update-stats -- calling use-move too would
    double-deduct VP for the same move. This does only the target half:
    given a dice roll the client already added its own damage modifier to
    (computeMoveData's damageBonus -- combat.js already computes and shows
    this in the move popup, so there's no reason to duplicate that
    calculation server-side), convert it to damage via type effectiveness
    and apply it. Same turn-authority rule as every other on-turn action.

    `pool` ('hp', the default, or 'vp') -- the `damage_vp` category's own
    drain moves (Energize, Enervation Ray) deal typed damage that drains VP
    instead of HP; see _apply_damage_to_target's own docstring for why that's
    a genuinely smaller code path, not the full HP pipeline with a pool swap.

    `crit` is recorded on the log entry purely for Lucky Chant's own later
    use (a 'damaged' reaction reading `entry.crit` back off the most recent
    damage entry against the reactor) -- nothing else here reads it.

    `soften` ({holderId, ability, index}): a Sturdy / Fur Coat / Friend Guard
    the client already asked about (off _preview_damage) -- it cuts the hit
    before it lands, so a knockout it prevents never fires Moxie & co.

    `decoy_move`: the target's Double Team image took this hit (its d4, asked
    off _preview_damage) -- see _decoy_takes_hit. An image already gone leaves
    the hit whole."""
    outcome = {}

    def run(state):
        taken = _decoy_takes_hit(state, pid, target_id, decoy_move, move_name) if decoy_move else None
        outcome.update(taken or _apply_damage_to_target(
            conn, state, pid, target_id, dice_roll, move_type, move_name, crit, pool, soften=soften))

    result = _mutate(conn, run)
    result.update(outcome)
    # The display screen's animation is cued by the player's app as its own starts (play-animation) -- cued here it came
    # only after the app's animation had finished, and once per target of an area move.
    return result


def _preview_damage(conn, pid, target_id, dice_roll, move_type, move_name='', crit=False, pool='hp'):
    """What apply-damage WOULD do -- run on a throwaway copy of the session (no log file, nothing saved), so the
    client can ask the target's Sturdy / Fur Coat before the hit lands. {damageApplied, targetFainted, multiplier,
    hpBefore, decoy} -- `decoy` {moveName, die, min}: an image that may take the hit instead (_decoy_of), or None."""
    state = copy.deepcopy(load_state(conn))
    if not state.get('active'):
        raise ValueError('No active combat session')
    state.pop('logFile', None)
    hp_before = (state['participants'].get(target_id) or {}).get('currentHP')
    _, decoy = _decoy_of(state, pid, target_id)  # before the hit: a knockout would end the concentration holding it
    result = _apply_damage_to_target(conn, state, pid, target_id, dice_roll, move_type, move_name, crit, pool)
    return {**result, 'hpBefore': hp_before, 'decoy': decoy}


def _decoy_of(state, attacker_id, target_id):
    """Double Team: "when an enemy hits you with an attack, roll a d4. On a 3 or 4, the image takes all the damage for you
    and disappears. Enemies with Truesight bypass the effect" -- the move's `decoy` {die, min, truesightBypasses}, there
    for as long as the target concentrates on it. (the concentration status, {moveName, die, min}), or (None, None) when
    the target has no image or this attacker isn't fooled by it."""
    attacker = state['participants'].get(attacker_id)
    target = state['participants'].get(target_id)
    if not attacker or not target or attacker_id == target_id or not _hostile(state, attacker, target):
        return None, None
    for st in _concentrating_moves(target):
        spec = _move_record(st.get('moveName')).get('decoy')
        if spec and not (spec.get('truesightBypasses') and _has_truesight(attacker)):
            return st, {'moveName': st['moveName'], 'die': spec['die'], 'min': spec['min']}
    return None, None


def _has_truesight(p):
    """Participants carry no senses, so its species' own are read (a trainer has none)."""
    from . import species as species_data
    sp = species_data.get(p.get('speciesName')) if p.get('speciesName') else None
    return bool(((sp or {}).get('senses') or {}).get('truesight'))


def _decoy_takes_hit(state, pid, target_id, decoy_move, move_name=''):
    """The target's image takes the whole hit and disappears (its concentration ends with it): no damage, so no
    concentration save either. None when there's no such image any more -- the hit then lands as usual."""
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    status, decoy = _decoy_of(state, pid, target_id)
    if not decoy or decoy['moveName'] != decoy_move:
        return None
    attacker, target = state['participants'][pid], state['participants'][target_id]
    state['started'] = True
    _log_event(state, 'decoy', text=f"{target['name']}'s {decoy_move} image takes {attacker['name']}'s {move_name or 'attack'} and disappears",
               actorId=pid, actorName=attacker['name'], targetId=target_id, targetName=target['name'], move=move_name)
    _remove_status(state, target_id, status['id'], 'the image took the hit')
    return {'multiplier': 1, 'damageApplied': 0, 'targetFainted': False, 'decoyTook': True,
            'hpBefore': target['currentHP'], 'hpAfter': target['currentHP']}


def _ability_soften(state, holder_id, ability, index):
    """A damage_taken_mod reaction (Sturdy, Fur Coat, Void Shift, Chronoshift, Friend Guard) the client asked about before
    the hit: checks the holder really has it, spends its use / reaction, and returns (holder, ability name, multiplier)."""
    holder = state['participants'].get(holder_id)
    if not holder:
        raise ValueError('Unknown participant')
    entry = next(((ab, i, e) for ab, i, e in abilities.indexed_effects(holder) if ab.lower() == str(ability).lower() and i == index), None)
    if not entry or entry[2].get('kind') != 'damage_taken_mod':
        raise ValueError(f"{holder['name']} doesn't have that ability effect")
    ab, i, e = entry
    if e.get('reaction') and holder.get('reactionUsed'):
        raise ValueError(f"{holder['name']} has already used their reaction")
    if not _ability_use_ok(state, holder, ab, i, e):
        raise ValueError(f"{holder['name']}'s {ab} has no uses left this battle")
    if e.get('reaction'):
        holder['reactionUsed'] = True
    multiplier = e.get('multiplier')
    return holder, ab, float(multiplier if multiplier is not None else 1)


def _retype_last_damage(conn, state, reactor_id, new_type):
    """Electrify's own mechanism: "the attacking move's type is changed to
    electric" -- by the time a 'damaged' reaction can even fire, the hit
    already landed using its OWN type's multiplier, so this is a
    RETROACTIVE correction against the log entry, same family as
    reroll_damage/undo_crit_damage/negate_damage rather than anything that
    intercepts before the roll (avoids needing to thread a type override
    through target-picker.js's own multi-step attack-roll/damage-roll flow,
    which nothing else in this app does either). Reverses the ORIGINAL type
    multiplier to recover the raw roll (`amount / multiplier` -- a rounding
    approximation, same "close enough" trust level `round()` already
    accepts everywhere else in this file), recomputes with `new_type`
    against the reactor's own types, and adjusts HP by the difference --
    note this can make the hit WORSE, not just better, if the new type
    happens to be one the reactor is vulnerable to; Electrify's own rules
    text doesn't promise otherwise. Requires the caller to be currently
    holding the reaction floor, same gate every other reaction-triggered
    action in this file uses."""
    reactor = state['participants'].get(reactor_id)
    if not reactor:
        raise ValueError('Unknown participant: ' + reactor_id)
    if state['reactingParticipantId'] != reactor_id:
        raise ValueError('Not currently holding a reaction')
    original = next((e for e in reversed(state['log']) if e.get('type') == 'damage' and e.get('targetId') == reactor_id), None)
    if not original or not original.get('amount'):
        raise ValueError('No damage entry found to retype')
    old_type = original.get('moveType') or ''
    if old_type.lower() == new_type.lower():
        raise ValueError(f'That hit was already {new_type}-type')
    old_multiplier = original.get('multiplier') or 1
    amount = original['amount']
    raw = amount / old_multiplier if old_multiplier else amount
    new_multiplier = _type_multiplier(conn, new_type, reactor.get('type1'), reactor.get('type2'), reactor)
    new_amount = round(raw * new_multiplier)
    diff = new_amount - amount
    reactor['currentHP'] -= diff  # no floor, same reasoning as elsewhere in this module
    _log_event(
        state, 'damage',
        text=f"{reactor['name']}'s last hit is retyped to {new_type} -- damage adjusted from {amount} to {new_amount} ({new_multiplier}x)",
        targetId=reactor_id, targetName=reactor['name'], amount=new_amount, multiplier=new_multiplier, moveType=new_type,
    )
    return {'oldAmount': amount, 'newAmount': new_amount}


def _move_has_flag(move_name, flag):
    """Whether the move data marks `move_name` with the top-level `flag` (server-side flags like leavesAtOneHp)."""
    if not move_name:
        return False
    move = next((m for m in _load_move_data_file().get('moves', []) if m['name'] == move_name), None)
    return bool(move and move.get(flag))


# ---------------------------------------------------------------------------
# Ability triggers (slice 3 of the ability engine -- abilities.py has the lookups). Two paths:
#   - _ability_auto: triggers with nothing to roll, run by the server itself at the moment they happen (turn start/end,
#     entering the battle, being withdrawn, a knockout).
#   - ability-trigger (_ability_trigger): triggers the client detects and rolls for (being hit, hitting -- Rough Skin's
#     "roll a d4, on a 4"). The client names the holder, the ability and the effect's index; this checks the holder
#     really has it and applies it through the normal damage/status paths.
# `limit` ({uses, per}) is counted per battle -- rests happen outside battles, so one battle is one rest period.
# ---------------------------------------------------------------------------

_SAVE_ABILITY_KEYS = {'str': 'str', 'dex': 'dex', 'con': 'con', 'int': 'int', 'wis': 'wis', 'cha': 'cha'}


def _ability_use_ok(state, holder, ability, index, effect):
    """False once the effect's per-battle use limit is spent; records a use otherwise."""
    limit = effect.get('limit') or {}
    uses = js_parse_int(limit.get('uses'))
    if not uses:
        return True
    counts = holder.setdefault('abilityUses', {})
    key = f'{ability}:{index}'
    if limit.get('per') in ('round', 'turn'):
        key += f":r{state['round']}"  # Hustle's once per round starts over each round
    if counts.get(key, 0) >= uses:
        return False
    counts[key] = counts.get(key, 0) + 1
    return True


def _ability_heal(state, holder, amount, ability, pool='HP', source=None):
    """Heals `holder`; `source` is the ability's owner when it heals another creature (Forest Blessing)."""
    field, max_field = ('currentVP', 'maxVP') if pool == 'VP' else ('currentHP', 'maxHP')
    gained = max(0, min((holder.get(max_field) or 0) - (holder.get(field) or 0), amount))
    if gained:
        holder[field] = (holder.get(field) or 0) + gained
        owner = source or holder
        who = f"{holder['name']} " if owner is not holder else ''
        _log_event(state, 'heal', text=f"{owner['name']}'s {ability}: {who}+{gained} {pool}", actorId=owner['id'], actorName=owner['name'],
                   targetId=holder['id'], targetName=holder['name'], amount=gained)


def _ability_stat(state, holder_id, target_id, ability, effect):
    """A stat effect as a status. 'saving_throw_abilities' (Beast Boost, Soul-Heart) means the ability scores of the
    target's saving-throw proficiencies -- one status each."""
    target = state['participants'][target_id]
    stats = [effect.get('stat')]
    if effect.get('stat') == 'saving_throw_abilities':
        words = battle_lists.name_list(target.get('savingThrows'))
        stats = [_SAVE_ABILITY_KEYS[w[:3].lower()] for w in words if w[:3].lower() in _SAVE_ABILITY_KEYS]
    for stat in stats:
        spec = {'kind': 'stat', 'stat': stat, 'sourceId': holder_id, 'moveName': ability, 'ends': effect.get('ends') or []}
        for k in ('amount', 'set', 'stacks'):
            if k in effect:
                spec[k] = effect[k]
        _apply_status(state, target_id, spec)


def _ability_reminder(state, holder_id, ability, effect=None, about_id=None, text=None):
    """An ability's moment came but the engine can't play it out (a choice, a roll, something it doesn't model): a log
    line for everyone, and a pop-up (`notify`) on the devices of the holder's trainer, the creature it's about and
    whoever's turn it is."""
    holder = state['participants'].get(holder_id)
    if not holder:
        return
    about = state['participants'].get(about_id) if about_id else None
    active = state['participants'].get(_active_participant_id(state) or '')
    if not text:
        text = (effect or {}).get('note') or abilities.description(ability) or 'its moment has come'
        if len(text) > 240:
            text = text[:237].rsplit(' ', 1)[0] + '...'
    owners = sorted({p.get('owner') for p in (holder, about, active) if p and p.get('owner')})
    who = f" ({about['name']})" if about and about_id != holder_id else ''
    line = f"{holder['name']}'s {ability}{who}: {text}"
    if any(e.get('type') == 'ability-reminder' and e.get('text') == line for e in state.get('log', [])[-8:]):
        return  # an ability with several effects (Time Warp) reminds once
    _log_event(state, 'ability-reminder', text=line,
               actorId=holder_id, actorName=holder['name'], targetId=about_id, notify=owners)


def _client_prompted(event, e):
    """Turn effects the app asks for itself (combat-wip.js's _abilityTurnPrompts) -- no reminder for those."""
    return event in ('start_of_turn', 'end_of_turn') and (
        (e.get('kind') == 'cure_condition' and e.get('chance'))
        or (e.get('kind') == 'heal' and (e.get('amount') or {}).get('dice') and (e.get('target') or 'self') == 'self'))


def _ability_auto(state, pid, event, **ctx):
    """Runs the participant's `event` effects that need no roll. The app asks for the dice ones it knows
    (_client_prompted); everything else gets a reminder for the table."""
    holder = state['participants'].get(pid)
    if not holder or holder.get('status') != 'participating' and event != 'switched_out':
        return
    for ab, i, e in abilities.triggered(state, pid, event):
        kind = e.get('kind')
        amount = abilities.resolve_amount(holder, e.get('amount'))
        if _client_prompted(event, e):
            continue
        if item_rules.tagged(ab) and (holder.get('currentHP') or 0) <= 0:
            continue  # Leftovers don't bring a fainted Pokemon back
        if (kind in ('heal', 'lose_hp', 'temp_hp') and amount is None) \
                or (e.get('optional') and kind != 'extra_action') or e.get('chance') or e.get('save'):
            # dice, a choice or a roll -- the table's (Moxie's "may take another action" just re-opens the action)
            _ability_reminder(state, pid, ab, e)
            continue
        if not _ability_use_ok(state, holder, ab, i, e):
            continue
        if kind == 'heal' and not e.get('setTo') and (e.get('target') or 'self') == 'self':
            _ability_heal(state, holder, amount, ab, e.get('pool') if e.get('pool') in ('HP', 'VP') else 'HP')
        elif kind == 'lose_hp':
            if e.get('pool') == 'VP':
                holder['currentVP'] = max(0, (holder.get('currentVP') or 0) - amount)
            else:
                hp_before = holder['currentHP']
                holder['currentHP'] -= _absorb_temp_hp(state, holder, amount)
                _note_faint(holder, hp_before)
            _log_event(state, 'status-damage', text=f"{holder['name']}'s {ab}: -{amount} {e.get('pool') or 'HP'}", actorId=pid, actorName=holder['name'],
                       amount=amount, pool='vp' if e.get('pool') == 'VP' else 'hp')
        elif kind == 'temp_hp':
            cap = (e.get('stacks') or {}).get('capLevelMultiple')
            current = next((s for s in _statuses_of(holder) if s.get('kind') == 'temp_hp' and s.get('moveName') == ab), None)
            total = amount + ((current.get('remaining', current.get('amount')) or 0) if current and cap else 0)
            if cap:
                total = min(total, int(holder.get('level') or 0) * int(cap))
            _apply_status(state, pid, {'kind': 'temp_hp', 'amount': total, 'sourceId': pid, 'moveName': ab, 'ends': []})
        elif kind == 'set_weather':
            _set_weather(state, e.get('name'), '', e.get('rounds'), pid, holder['name'], caster_level=holder.get('level'))
            _log_event(state, 'weather', text=f"{holder['name']}'s {ab}: {e.get('name')} for {e.get('rounds')} rounds"
                                              f" (outside battles only -- clear it on the map if this one is indoors)", actorId=pid, actorName=holder['name'])
        elif kind == 'reveal':
            _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {e.get('note') or 'reveals something'}"
                                              f" -- {str(e.get('what', '')).replace('_', ' ')}", actorId=pid, actorName=holder['name'])
        elif kind == 'stat':
            _ability_stat(state, pid, pid, ab, e)
        elif kind == 'condition' and item_rules.tagged(ab):
            # Flame Orb, Toxic Orb -- one it already has isn't given again every turn
            if not any(s.get('kind') == 'condition' and s.get('apply') == e['apply'] for s in _statuses_of(holder)) \
                    and not item_rules.type_immune(holder, e['apply']):
                _item_status(state, pid, {'kind': 'condition', 'apply': e['apply'], 'sourceId': pid, 'moveName': ab, 'ends': []})
        elif kind == 'extra_action':
            holder['actionUsed'] = False
            _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: may take another action", actorId=pid, actorName=holder['name'])
        elif kind == 'cure_condition' and e.get('negativeConditions'):
            for s in [s for s in _statuses_of(holder) if s.get('kind') == 'condition' and s.get('apply') in abilities.NEGATIVE_CONDITIONS]:
                _remove_status(state, pid, s['id'], f'cured by {ab}')
        else:
            _ability_reminder(state, pid, ab, e)  # Toxic Surge, Trace, Harvest, Toxic Aura, Primordial Shift...


def _ability_start_of_round(state):
    """Primordial Shift, Prankster -- reminders at the top of each round."""
    for pid, p in state['participants'].items():
        if p.get('status') == 'participating':
            _ability_auto(state, pid, 'start_of_round')


_CLIENT_AURA_SAVE_KINDS = ('condition', 'roll', 'stat', 'deal_damage')


def _ability_turn_auras(state, pid, point):
    """Other creatures' auras when `pid` starts / ends its turn near them (`creature_<point>_of_turn_within`):
    Bad Dreams' damage to a sleeping enemy and Frigid Aura's speed drop are applied; ones with a save (Time Warp,
    Freezing Aura) are a reminder naming the creature."""
    creature = state['participants'].get(pid)
    if not creature or creature.get('status') != 'participating':
        return
    for hid, holder in state['participants'].items():
        if hid == pid or not abilities.reaches_others(holder):
            continue
        for ab, i, e in abilities.triggered(state, hid, f'creature_{point}_of_turn_within'):
            # Another player's creature on the same side is an ally, not an enemy (PvE with several trainers).
            if e.get('target') == 'enemies' and not _hostile(state, creature, holder):
                continue
            radius = e.get('radiusFt')
            if radius is not None:
                ft = _grid_distance_ft(state, hid, pid)
                if ft is None or ft > radius:
                    continue
            wanted = (e.get('targetFilter') or {}).get('conditions')
            if wanted and not any(s.get('kind') == 'condition' and s.get('apply') in wanted for s in _statuses_of(creature)):
                continue
            amount = abilities.resolve_amount(holder, e.get('amount'))
            if e.get('save') and not e.get('optional') and not e.get('chance') and abilities.save_dc(holder, e['save']) is not None \
                    and e.get('kind') in _CLIENT_AURA_SAVE_KINDS:
                continue  # the saver's own screen asks it (combat-wip.js _promptAuraTurnSaves) -- Peace Aura, Freezing Aura
            if e.get('save') or e.get('optional') or e.get('chance'):
                _ability_reminder(state, hid, ab, e, about_id=pid)
            elif e.get('kind') == 'deal_damage' and amount:
                hp_before = creature['currentHP']
                creature['currentHP'] -= _absorb_temp_hp(state, creature, amount)
                _note_faint(creature, hp_before)
                _log_event(state, 'damage', text=f"{holder['name']}'s {ab}: {creature['name']} takes {amount} damage",
                           actorId=hid, actorName=holder['name'], targetId=pid, targetName=creature['name'], amount=amount)
            elif e.get('kind') == 'stat' and isinstance(e.get('amount'), (int, float)):
                _ability_stat(state, hid, pid, ab, e)
            else:
                _ability_reminder(state, hid, ab, e, about_id=pid)


def _ability_prevent_faint(state, pid):
    """Phantom Body's `would_faint` effects: instead of fainting it reappears with the `heal` amount (its level) and
    the condition (incorporeal until its next turn) -- once per battle (`limit`)."""
    holder = state['participants'][pid]
    effects = abilities.triggered(state, pid, 'would_faint')
    stop = next(((ab, i, e) for ab, i, e in effects if e.get('kind') == 'prevent_faint'), None)
    if not stop or not _ability_use_ok(state, holder, *stop):
        return
    ab = stop[0]
    heal = next((e for _, _, e in effects if e.get('kind') == 'heal'), None)
    holder['currentHP'] = max(1, abilities.resolve_amount(holder, (heal or {}).get('amount')) or 1)
    for _, _, e in effects:
        if e.get('kind') == 'condition':
            _apply_status(state, pid, {'kind': 'condition', 'apply': e.get('apply'), 'sourceId': pid, 'moveName': ab, 'ends': e.get('ends') or []})
    _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: instead of fainting it phases out, and comes back with {holder['currentHP']} HP",
               actorId=pid, actorName=holder['name'])


def _ability_condition_gained(state, target_id, new, source_id):
    """A condition just landed on `target_id`: Synchronize hands burn/paralysis/poison straight back to whoever caused
    it, Defiant gets advantage on its next attack when a move gave it a real status condition. Shield Dust / Magic
    Bounce are a choice -- a reminder in the log."""
    if new.get('kind') != 'condition' or not source_id or source_id == target_id:
        return
    holder = state['participants'].get(target_id)
    source = state['participants'].get(source_id)
    if not holder or not source:
        return
    from_move = bool(_move_record(new.get('moveName')))  # not an ability (Static), the DM's own badge or the like
    for ab, _, e in abilities.triggered(state, target_id, 'condition_gained'):
        when = e.get('when') or {}
        wanted = when.get('conditions')
        if wanted and new.get('apply') not in wanted:
            continue
        if when.get('negative') and new.get('apply') not in abilities.NEGATIVE_CONDITIONS:
            continue
        if when.get('statusCondition') and not abilities.is_status_condition(new):
            continue  # Defiant: a real status condition only (the Status conditions tab's), not a lowered stat or a taunt
        if when.get('fromMove') and not from_move:
            continue  # Defiant, Shield Dust: "a move that gives it a status condition"
        if when.get('byEnemy') and not _hostile(state, source, holder):
            continue  # Shield Dust: "from an enemy move"
        kind = e.get('kind')
        if kind == 'condition' and e.get('valueFrom') == 'gained_condition':
            try:
                _apply_status(state, source_id, {'kind': 'condition', 'apply': new.get('apply'), 'sourceId': target_id,
                                                  'moveName': ab, 'ends': new.get('ends') or [], 'fromSynchronize': True,
                                                  'ignoreImmunity': bool(e.get('ignoreImmunity')),
                                                  **({'value': new['value']} if new.get('value') is not None else {})})
            except ValueError as err:
                _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {err}", actorId=target_id, actorName=holder['name'])
        elif kind == 'roll':
            _apply_status(state, target_id, {'kind': 'roll', 'roll': e.get('roll'), 'on': e.get('on'), 'sourceId': target_id,
                                              'moveName': ab, 'ends': e.get('ends') or []})
        elif kind in ('negate_condition', 'reflect_condition'):
            _log_event(state, 'ability', text=f"{holder['name']} has {ab} -- it may {'ignore' if kind == 'negate_condition' else 'bounce back'}"
                                              f" this {new.get('apply')} (once per long rest): remove it from its badge if so",
                       actorId=target_id, actorName=holder['name'])


def _ability_trigger(conn, state, holder_id, ability, index, target_id, amount, value_text=None, spend=False):
    """A client-detected trigger (being hit, hitting): validates that `holder_id` has `ability` with an effect at `index`
    of a kind this can apply, then applies it -- damage to `target_id` (Rough Skin), a condition or stat or roll mode on
    it (Flame Body, Gooey, Justified), or a heal for the holder (Hematophage). `amount` is the rolled number when the
    effect has dice or depends on damage dealt."""
    holder = state['participants'].get(holder_id)
    target = state['participants'].get(target_id)
    if not holder or not target:
        raise ValueError('Unknown participant')
    entry = next(((ab, i, e) for ab, i, e in abilities.indexed_effects(holder) if ab.lower() == str(ability).lower() and i == index), None)
    if not entry:
        raise ValueError(f"{holder['name']} doesn't have that ability effect")
    ab, i, e = entry
    when = (e.get('when') or {})
    activated = when.get('type') == 'activated'
    # An activated ability used once may reach several creatures (Royal Decree, Spotless, Transformer's form effects):
    # one use, counted on the call that spends its action.
    if (spend or not activated) and not _ability_use_ok(state, holder, ab, i, e):
        raise ValueError(f"{holder['name']}'s {ab} has no uses left this battle")
    kind = e.get('kind')
    fixed = abilities.resolve_amount(holder, e.get('amount'))
    value = fixed if fixed is not None else amount
    spec_base = {'sourceId': holder_id, 'moveName': ab, 'ends': e.get('ends') or []}
    if activated and spend and e.get('choice'):
        # A new form (Transformer, Void Manifest) replaces the one before -- its bonuses don't pile up.
        for s in [s for s in _statuses_of(holder) if s.get('moveName') == ab and s.get('sourceId') == holder_id]:
            _remove_status(state, holder_id, s['id'], f'{ab}: form changed')
    if activated and spend:
        # An ability used on its own turn: it costs the action / bonus action its `when.action` names.
        if not _holds_floor(state, holder_id):
            raise ValueError(f"{holder['name']} can only use {ab} on its own turn")
        cost = str(when.get('action') or '')
        if 'bonus' in cost:
            if holder.get('bonusActionUsed'):
                raise ValueError(f"{holder['name']} has already used their bonus action this round")
            holder['bonusActionUsed'] = True
        elif 'action' in cost:
            if holder.get('actionUsed'):
                raise ValueError(f"{holder['name']} has already used their action this turn")
            holder['actionUsed'] = True
        _log_event(state, 'ability', text=f"{holder['name']} uses {ab}", actorId=holder_id, actorName=holder['name'])
    if e.get('reaction'):
        if holder.get('reactionUsed'):
            raise ValueError(f"{holder['name']} has already used their reaction")
        holder['reactionUsed'] = True
    if kind == 'negation_zone':
        # Negating Cone: switched on (facing where the holder's token faces -- turn the token to aim it) or off.
        on = str(value_text or '').lower() != 'off'
        for st in [st for st in _statuses_of(holder) if st.get('apply') == 'negation_cone']:
            _remove_status(state, holder_id, st['id'], f'{ab} switched off')
        if on:
            _apply_status(state, holder_id, {'kind': 'condition', 'apply': 'negation_cone', 'value': e.get('lengthFt') or 150,
                                             'sourceId': holder_id, 'moveName': ab, 'ends': []})
        return
    if kind == 'reroll_ones':
        # Fortune's Favor: a Luck Point spent on a 1 (half its level of them, for the battle).
        pool = (js_parse_int(holder.get('level')) or 0) // 2
        counts = holder.setdefault('abilityUses', {})
        key = f'{ab}:{i}'
        if counts.get(key, 0) >= pool:
            raise ValueError(f"{holder['name']} has no Luck Points left")
        counts[key] = counts.get(key, 0) + 1
        roller = f" for {target['name']}" if target_id != holder_id else ''
        _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: a Luck Point rerolls the 1{roller} ({pool - counts[key]} left)",
                   actorId=holder_id, actorName=holder['name'], targetId=target_id, targetName=target['name'])
        return
    if kind == 'force_reroll':
        # Reality Weaver: its reaction (spent above) makes a d20 roll in its area be rolled again.
        _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {target['name']} has to roll that d20 again",
                   actorId=holder_id, actorName=holder['name'], targetId=target_id, targetName=target['name'])
        return
    if kind == 'pass_save':
        # Steadfast: a failed save against a status condition becomes a pass (save-picker.js asked; the use is counted above).
        _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: it passes the saving throw instead",
                   actorId=holder_id, actorName=holder['name'])
        return
    if kind == 'damage_taken_mod':
        # A reaction to a hit that already landed (Sturdy, Fur Coat, Void Shift, Chronoshift, Friend Guard): the part
        # of it the ability takes away comes back as HP -- the client works out how much (`amount`).
        if value and value > 0:
            gained = max(0, min((target.get('maxHP') or 0) - target['currentHP'], value))
            target['currentHP'] += gained
            _log_event(state, 'heal', text=f"{holder['name']}'s {ab} softens the hit -- {target['name']} gets {gained} HP back",
                       actorId=holder_id, actorName=holder['name'], targetId=target_id, targetName=target['name'], amount=gained)
        return
    if kind == 'vp_cost_mod':
        # Pressure: whoever targets the holder pays the move's VP again.
        if value and value > 0:
            target['currentVP'] = max(0, (target.get('currentVP') or 0) - value)
            _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {target['name']} pays {value} extra VP",
                       actorId=holder_id, actorName=holder['name'], targetId=target_id, targetName=target['name'])
        return
    if kind == 'extra_action':
        if _holds_floor(state, target_id) or (when.get('type') not in ('damaged', 'hit_by')):
            target['actionUsed'] = False
            _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {target['name']} may take another action", actorId=holder_id, actorName=holder['name'])
        else:
            # Battle Tactics, hurt on someone else's turn: the action comes on its own next turn.
            target['extraActionNextTurn'] = ab
            _log_event(state, 'ability', text=f"{holder['name']}'s {ab}: {target['name']} gets an extra action on its next turn",
                       actorId=holder_id, actorName=holder['name'])
        return
    if kind == 'cure_condition':
        for s in [s for s in _statuses_of(target) if s.get('kind') == 'condition' and (
                s.get('apply') in (e.get('conditions') or []) or (e.get('negativeConditions') and s.get('apply') in abilities.NEGATIVE_CONDITIONS))]:
            if value_text and s.get('apply') != value_text:
                continue  # Healer / Filter System cure ONE condition -- the one the app asked about
            _remove_status(state, target_id, s['id'], f'cured by {ab}')
        return
    if kind == 'resistance' and activated:
        # Between Worlds: resistance to all damage (but psychic and fairy) until the start of its next turn -- the type
        # chart's own one-step-better status.
        types = e.get('damageTypes')
        for v in (['all'] if types == 'all' else list(types or [])):
            _apply_status(state, target_id, {**spec_base, 'kind': 'condition', 'apply': 'resistance_upgrade', 'value': v,
                                             'exceptTypes': list(e.get('exceptTypes') or [])})
        return
    if kind == 'suppress_ability':
        # Imperial Authority's override: the other creature's ability stops working.
        _apply_status(state, target_id, {**spec_base, 'kind': 'condition', 'apply': 'abilities_suppressed'})
        return
    if kind == 'lose_hp':
        # Life Orb: "takes the same amount in damage to itself"
        pool = 'VP' if e.get('pool') == 'VP' else 'HP'  # Energy Intensive loses VP
        if pool == 'VP':
            holder['currentVP'] = max(0, (holder.get('currentVP') or 0) - (value or 0))
        else:
            hp_before = holder['currentHP']
            holder['currentHP'] -= _absorb_temp_hp(state, holder, value or 0)
            _note_faint(holder, hp_before)
        _log_event(state, 'status-damage', text=f"{holder['name']}'s {ab}: -{value or 0} {pool}", actorId=holder_id, actorName=holder['name'],
                   amount=value or 0, pool=pool.lower())
        return
    if kind in ('retaliate', 'deal_damage'):
        if not value or value <= 0:
            return
        _apply_damage_to_target(conn, state, holder_id, target_id, value, e.get('damageType') or '', ab, turn_check=False)
    elif kind == 'condition':
        # Cursed Body's move_disabled names the move that just hit, Color Change's type_changed the type that hit it --
        # the client sends either as `value` (`valueFrom` in the data).
        apply, cond_value = e.get('apply'), None
        if e.get('options'):
            # Vector: the holder picks one (sent as `value`); `amount` = how much the save failed by -- by
            # `bypassShieldFailBy` or more it gets through Safeguard and the like.
            if value_text not in e['options']:
                raise ValueError(f"{ab} gives one of: {', '.join(e['options'])}")
            apply = value_text
        else:
            cond_value = value_text if value_text and (e.get('apply') == 'move_disabled' or e.get('valueFrom')) else e.get('value')
        bypass = e.get('bypassShieldFailBy') is not None and (amount or 0) >= e['bypassShieldFailBy']
        _apply_status(state, target_id, {**spec_base, 'kind': 'condition', 'apply': apply,
                                         **({'value': cond_value} if cond_value is not None else {}),
                                         **({'ignoreShield': True} if bypass else {})})
    elif kind == 'stat':
        _ability_stat(state, holder_id, target_id, ab, e)
    elif kind == 'roll':
        # `ability`: only saves of that ability (Formation Leader's Strength saves)
        _apply_status(state, target_id, {**spec_base, 'kind': 'roll', 'roll': e.get('roll'), 'on': e.get('on'),
                                         **({'ability': e['ability']} if e.get('ability') else {})})
    elif kind == 'attack_bonus':
        # Transformer's Attack form: +N to its attack rolls, as the usual attack-roll stat status.
        _apply_status(state, target_id, {**spec_base, 'kind': 'stat', 'stat': 'attack_rolls',
                                         'amount': abilities.resolve_amount(holder, e.get('amount')) or 0})
    elif kind == 'heal':
        if value and value > 0:
            _ability_heal(state, target if e.get('target') in ('chosen', 'allies', 'ally', 'touched', 'self_or_touched') else holder, value, ab,
                          e.get('pool') if e.get('pool') in ('HP', 'VP') else 'HP', source=holder)
    elif activated:
        # Anything else an activated ability does is the table's to play out -- the use (and its cost) is logged above.
        about = f" ({target['name']})" if target_id != holder_id else ''
        if e.get('note') or about:
            _log_event(state, 'ability', text=f"{ab}{about}: {e.get('note') or abilities.description(ab)}",
                       actorId=holder_id, actorName=holder['name'], targetId=target_id, targetName=target['name'])
    else:
        raise ValueError(f"{ab}'s {kind} effect isn't triggered this way")


def _type_preview(conn, state, pid, target_id, move_type, move_name=''):
    """The type multiplier (2 / 1 / 0.5 / 0) a hit from `pid` on `target_id` would get -- the same chart, live type
    changes and abilities _apply_damage_to_target uses, without changing anything. None for an unknown participant."""
    attacker = state['participants'].get(pid)
    target = state['participants'].get(target_id)
    if not attacker or not target:
        return {'multiplier': None}
    record = next((m for m in _load_move_data_file().get('moves', []) if m['name'] == move_name), None) if move_name else None
    multiplier = _type_multiplier(conn, move_type, target.get('type1'), target.get('type2'), target, attacker)
    in_gravity = any(t.get('rule') == 'gravity' for t in terrains_affecting(state, target_id))
    multiplier, _, absorb, _ = abilities.adjust_incoming_damage(
        state, pid, target_id, move_type, record, False, multiplier, _hostile(state, attacker, target), in_gravity, _grid_distance_ft)
    return {'multiplier': 0 if absorb is not None else multiplier}


def _apply_damage_to_target(conn, state, pid, target_id, dice_roll, move_type, move_name='', crit=False, pool='hp', turn_check=True,
                            soften=None):
    attacker = state['participants'].get(pid)
    if not attacker:
        raise ValueError('Unknown participant: ' + pid)
    if turn_check and not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    target = state['participants'].get(target_id)
    if not target:
        raise ValueError('Unknown target: ' + target_id)
    state['started'] = True  # see _rebuild_turn_order -- someone acting means turn order is now live

    # A semi-invulnerable target (underground, airborne, ...) can't be hit unless the move lists its state.
    record = None
    if move_name:
        record = next((m for m in _load_move_data_file().get('moves', []) if m['name'] == move_name), None)
        if record:
            hidden = untargetable_state(target, record.get('hitsStates') or ())
            # Burrowed on the map (a token below the ground): underground, like Dig.
            if not hidden and _altitude_of(state, target_id) < 0 and 'underground' not in (record.get('hitsStates') or ()):
                hidden = 'underground'
            if hidden:
                raise ValueError(f"{target['name']} is {hidden.replace('_', ' ')} and can't be targeted by {move_name}")
            # Earthquake, Bulldoze, Land's Wrath...: "each grounded creature" -- the app leaves the rest out; this is the
            # server's own check (a burrower counts as grounded, a flyer up in the air doesn't).
            if record.get('affectsGroundedOnly'):
                z = _altitude_of(state, target_id)
                if z > 0 or (z == 0 and not grounded_in(target, terrains_affecting(state, target_id))):
                    raise ValueError(f"{target['name']} isn't on the ground -- {move_name} only hits grounded creatures")

    _consume_ignore_immunities(state, pid, attacker, move_type, move_name)
    multiplier = _type_multiplier(conn, move_type, target.get('type1'), target.get('type2'), target, attacker)
    # The target's ability (abilities.py): immunities, resistances/weaknesses (a step on the type chart), absorbs,
    # and standing damage multipliers (Thick Fat, Multiscale, Fluffy...).
    in_gravity = any(t.get('rule') == 'gravity' for t in terrains_affecting(state, target_id))
    chart_multiplier = multiplier
    multiplier, ability_multiplier, absorb, ability_notes = abilities.adjust_incoming_damage(
        state, pid, target_id, move_type, record, crit, multiplier, _hostile(state, attacker, target), in_gravity, _grid_distance_ft)
    ability_note = f" -- {'; '.join(ability_notes)}" if ability_notes else ''
    if absorb is not None:
        # Volt/Water Absorb: no damage; a share of what the hit would have dealt comes back as HP instead.
        healed = max(0, min((target.get('maxHP') or 0) - target['currentHP'], int(dice_roll * chart_multiplier * absorb)))
        target['currentHP'] += healed
        _log_event(state, 'heal', text=f"{target['name']} absorbs {attacker['name']}'s {move_name or 'attack'} and recovers {healed} HP{ability_note}",
                   actorId=target_id, actorName=target['name'], targetId=target_id, targetName=target['name'], amount=healed)
        return {'multiplier': 0, 'damageApplied': 0, 'absorbed': healed}
    actual_damage = round(dice_roll * multiplier * ability_multiplier)

    if pool == 'vp':
        # Energize/Enervation Ray's own "deals typed damage, but it's VP, not
        # HP, that drains" -- keeps the SAME type-effectiveness multiplier
        # above (their own text still says "+ Ghost damage" etc.), but skips
        # every HP-SPECIFIC shield this module has (temp HP, Mat Block/
        # Testudo Formation's own standing damage reduction) -- nothing in
        # this dataset gives VP an analogous shield, and these moves' own
        # text never mentions one, so there's nothing to apply here. A
        # genuinely smaller code path, not the HP one with a field swapped.
        # VP floors at 0 and whatever is left over drains HP instead (HP has no floor) -- the same rule as a move's VP cost.
        vp_before = target.get('currentVP') or 0
        overflow = max(0, actual_damage - vp_before)
        target['currentVP'] = max(0, vp_before - actual_damage)
        hp_before = target['currentHP']
        if overflow:
            target['currentHP'] -= overflow
            _note_faint(target, hp_before)
        move_label = f' with {move_name}' if move_name else ''
        _log_event(
            state, 'damage',
            text=f"{attacker['name']} drained {actual_damage} VP from {target['name']}{move_label} ({multiplier}x)"
                 + (f" -- out of VP, {overflow} came off HP" if overflow else ''),
            actorId=pid, actorName=attacker['name'], targetId=target_id, targetName=target['name'],
            move=move_name, moveType=move_type, amount=actual_damage, multiplier=multiplier, crit=bool(crit), pool='vp',
        )
        return {'multiplier': multiplier, 'damageApplied': actual_damage, 'targetFainted': target['currentHP'] <= 0}

    # Mat Block/Testudo Formation's own standing damage reductions -- applied
    # AFTER the type multiplier (kept separate, not folded into `multiplier`
    # itself: Nature's Embrace's own reactor-side "was I vulnerable"
    # check reads this logged field, and a Mat Block/Testudo hit shouldn't
    # look like a type-chart result it never was). condition_multiplier == 1
    # for the overwhelming majority of hits -- no condition to check.
    condition_multiplier = incoming_damage_multiplier(target) * outgoing_damage_multiplier(attacker)
    if condition_multiplier != 1:
        actual_damage = round(actual_damage * condition_multiplier)
    # Harden's own "reduce any damage dealt to you by 1d4 + MOVE" -- a FLAT
    # subtraction (one number, rolled once at cast time), applied AFTER the
    # multiplier above rather than folded into it (a percentage and a flat
    # amount compose by subtracting the flat one from the already-scaled
    # total, not by multiplying them together).
    flat_reduction = incoming_flat_reduction(target)
    if flat_reduction:
        actual_damage = max(0, actual_damage - flat_reduction)
    softened_note = ''
    berry = item_rules.resist_item(target, move_type) if record and actual_damage > 0 and pid != target_id else None
    if berry and _unnerved_by(state, target_id):
        _ability_reminder(state, target_id, berry['name'], text='Unnerve kept it from eating the berry in time')
    elif berry:
        # Occa Berry & co.: "takes half damage from a fire-type attack" -- eaten as the hit lands
        cut = actual_damage - int(actual_damage * berry['use']['trigger']['multiplier'])
        actual_damage -= cut
        softened_note = f" -- its {berry['name']} takes {cut} off"
        _eat(state, target_id, berry, None)
    if soften and actual_damage > 0:
        # Sturdy / Fur Coat... asked before the hit (the client previewed it): the share it takes away never lands.
        # One that can't be used after all (its uses spent, the reaction gone) leaves the hit whole -- an error here
        # dropped the whole hit: Fur Coat said yes with no uses left and the target took nothing (the every-species test).
        try:
            soft_holder, soft_ab, soft_mult = _ability_soften(state, soften.get('holderId'), soften.get('ability'), soften.get('index'))
        except ValueError:
            soft_holder = None
        if soft_holder:
            cut = max(0, int(actual_damage * (1 - soft_mult)))
            actual_damage -= cut
            softened_note += f" -- {soft_holder['name']}'s {soft_ab} softens it by {cut}"
    leftover = _absorb_temp_hp(state, target, actual_damage)
    hp_before = target['currentHP']
    target['currentHP'] -= leftover  # no floor, same reasoning as elsewhere in this module
    spared = False
    if hp_before > 1 and target['currentHP'] <= 0 and _move_has_flag(move_name, 'leavesAtOneHp'):
        # False Swipe: "if this attack would normally cause a creature to faint, it is reduced to 1HP instead".
        target['currentHP'] = 1
        spared = True
    if hp_before > 0 and target['currentHP'] <= 0:
        _ability_prevent_faint(state, target_id)  # Phantom Body
    _note_faint(target, hp_before)
    if hp_before > 0 and target['currentHP'] <= 0:
        # A knockout: the attacker's ko_dealt (Beast Boost, Moxie) and the fallen one's allies' ally_fainted (Soul-Heart).
        if pid != target_id:
            _ability_auto(state, pid, 'ko_dealt')
        for qid, q in state['participants'].items():
            if qid != target_id and q.get('status') == 'participating' and not _hostile(state, q, target):
                _ability_auto(state, qid, 'ally_fainted')
    move_label = f' with {move_name}' if move_name else ''
    condition_note = ' -- Mat Block/Testudo Formation reduces this' if condition_multiplier != 1 else ''
    condition_note += ' -- held back, left at 1 HP' if spared else ''
    condition_note += ' -- Harden reduces this' if flat_reduction else ''
    condition_note += ability_note + softened_note
    _log_event(
        state, 'damage',
        text=f"{attacker['name']} hit {target['name']}{move_label} for {actual_damage} damage ({multiplier}x){condition_note}",
        actorId=pid, actorName=attacker['name'], targetId=target_id, targetName=target['name'],
        move=move_name, moveType=move_type, amount=actual_damage, multiplier=multiplier, crit=bool(crit),
    )
    if record and actual_damage > 0 and pid != target_id:
        for popped in [i for i in item_rules.active_items(target) if i.get('popsWhenHit')]:
            _take_held(state, target_id, popped['name'], used=False)
            _log_event(state, 'item', text=f"{target['name']}'s {popped['name']} pops", actorId=target_id, actorName=target['name'])
    if record and record.get('targetBerry') and pid != target_id:
        _hit_berry(state, pid, target_id, record)
    # hpBefore / hpAfter: the target's real HP around this hit -- Wimp Out / Emergency Exit read them (a multi-hit move's
    # second hit can't trust the client's copy, which may not have caught up with the first yet).
    return {'multiplier': multiplier, 'damageApplied': actual_damage, 'targetFainted': target['currentHP'] <= 0,
            'hpBefore': hp_before, 'hpAfter': target['currentHP']}


# ---------------------------------------------------------------------------
# Items (items.py has the lookups, docs/item-effects-schema.md the data). What an item does while HELD runs through the
# ability engine (abilities.indexed_effects). This is the rest: a held berry eaten by itself the moment its trigger
# happens (_check_held_items, after every action), one eaten on purpose (the Pokemon's bonus action) and one used from a
# trainer's bag (the trainer's action) -- the user's calls, 2026-12-23. Anything to roll waits in `pendingItems` for the
# screen of whoever controls the holder (combat-wip.js's _answerPendingItems), which answers with resolve-item.
# What's eaten or found also changes the Pokemon's own record and the bag (_REQUEST.item_changes, _save_item_changes).
# ---------------------------------------------------------------------------

def _sync_items_off(state):
    """`itemsOff` on every participant: why its held items do nothing right now (Embargo, Magic Room, Klutz), else ''."""
    for pid, p in state['participants'].items():
        if any(s.get('kind') == 'condition' and s.get('apply') == 'embargo' for s in _statuses_of(p)):
            why = 'Embargo'
        elif any(t.get('rule') == 'magic_room' for t in terrains_affecting(state, pid)):
            why = 'Magic Room'
        else:
            why = next((ab for ab, e in abilities.ability_effects(p) if e.get('kind') == 'no_held_item'), '')
        p['itemsOff'] = why


def _item_health(state):
    """id -> (HP, VP) before an action runs (_mutate), for the berries eaten when either drops past a line."""
    return {pid: (p.get('currentHP') or 0, p.get('currentVP') or 0) for pid, p in state['participants'].items()}


def _item_change(owner, species, name, quantity):
    """An item gone from (or added to) a player's Pokemon's record, or with no `species` the trainer's bag -- written
    once the action has gone through (_save_item_changes). The DM's creatures only live in the battle."""
    if owner and owner != DM_OWNER:
        _REQUEST.item_changes.append((owner, species, name, quantity))


def _save_item_changes(conn):
    from . import owned, trainers
    changes, _REQUEST.item_changes = _REQUEST.item_changes, []
    for owner, species, name, quantity in changes:
        if species is None:
            tid, trainer = trainers.find(conn, owner)
            if tid is None:
                continue
            trainers.add_item(trainer, name, quantity, custom=not _in_list(trainer.get('inventory'), name)
                              and _in_list(trainer.get('customItems'), name))
            trainers.save(conn, tid, trainer)
        else:
            oid, mon = owned.find(conn, owner, species)
            if oid is None:
                continue
            if quantity > 0:
                mon['heldItem'] = ', '.join(x for x in [str(mon.get('heldItem') or '').strip(), name] if x)
            else:
                mon['heldItem'], _ = item_rules.remove_one(mon.get('heldItem'), name)
            owned.save(conn, oid, mon)
    for owner in {c[0] for c in changes}:
        live.publish({'type': 'trainer-data', 'trainer': owner})


def _in_list(entries, name):
    return any(str(i.get('name', '')).lower() == str(name).lower() and (js_parse_int(i.get('quantity')) or 0) > 0 for i in entries or [])


def _unnerved_by(state, pid):
    """Unnerve: "opponents must succeed a DC15 Wisdom saving throw in order to consume items" -- (holder, DC) or None."""
    p = state['participants'][pid]
    for hid, h in state['participants'].items():
        if hid == pid or not abilities.reaches_others(h) or not _hostile(state, h, p):
            continue
        for _, e in abilities.ability_effects(h):
            if e.get('kind') == 'item_use_save' and abilities.gates_hold(state, hid, h, e):
                return h, abilities.save_dc(h, e.get('save')) or 15
    return None


def _item_dice(item):
    """The roll using this item takes ({dice, flat}), or None."""
    return next((e['amount'] for e in (item.get('use') or {}).get('effects') or []
                 if isinstance(e.get('amount'), dict) and e['amount'].get('dice')), None)


def _item_conditions(conditions):
    return item_rules.CURABLE if conditions == 'all' else set(conditions or [])


def _pend_item(state, pid, kind, item_name, **extra):
    """Asks the holder's controller for a roll about an item -- once: one already waiting stays."""
    waiting = state.setdefault('pendingItems', {})
    if any(w['participantId'] == pid and w['item'] == item_name and w['kind'] == kind and bool(w.get('taken')) == bool(extra.get('taken'))
           for w in waiting.values()):
        return
    wid = uuid.uuid4().hex[:10]
    waiting[wid] = {'id': wid, 'participantId': pid, 'owner': state['participants'][pid].get('owner') or '', 'kind': kind,
                    'item': item_name, **extra}


def _check_held_items(state, before):
    """After every action: the berries whose moment just came (HP under half, out of VP, a condition), and Focus Band."""
    for pid, p in list(state['participants'].items()):
        hp, vp, top = p.get('currentHP') or 0, p.get('currentVP') or 0, p.get('maxHP') or 0
        if p.get('status') != 'participating' or hp <= 0 or not p.get('item'):
            continue
        was_hp, was_vp = before.get(pid, (hp, vp))
        for ab, _, e in abilities.triggered(state, pid, 'flinched'):
            flinch = next((s for s in _statuses_of(p) if s.get('apply') == 'flinched' and not s.get('itemRolled')), None)
            if flinch and e.get('kind') == 'shake_off':
                flinch['itemRolled'] = True
                _pend_item(state, pid, 'flinch', ab, dice=f"1{e['chance']['die']}", min=e['chance']['min'])
        gluttony = any(e.get('kind') == 'consume_held_berry' for _, e in abilities.ability_effects(p))
        for item in item_rules.active_items(p):
            trigger = (item.get('use') or {}).get('trigger') or {}
            kind = trigger.get('type')

            def dropped_below(fraction):
                return was_hp >= top * fraction > hp
            due = (
                (kind == 'hp_below' and dropped_below(trigger['fraction']))
                or (kind == 'vp_empty' and was_vp > 0 >= vp)
                or (kind == 'condition' and any(s.get('kind') == 'condition' and s.get('apply') in _item_conditions(trigger['conditions'])
                                                for s in _statuses_of(p)))
                # Gluttony: "must eat its held berry when it falls below half of its maximum HP" -- whichever berry it is
                or (gluttony and item.get('use') and item_rules.is_berry(item['name']) and dropped_below(0.5)))
            if due and p.get('unnervedFrom') != f"{item['name']}:{state['round']}":
                unnerve = _unnerved_by(state, pid)
                if unnerve:
                    _pend_item(state, pid, 'unnerve', item['name'], dc=unnerve[1], by=unnerve[0]['name'])
                else:
                    _eat_or_ask(state, pid, item)


def _eat_or_ask(state, pid, item):
    if _item_dice(item):
        _ask_item_roll(state, pid, item)
    else:
        _eat(state, pid, item, None)


def _ask_item_roll(state, pid, item, **extra):
    dice = _item_dice(item)
    _pend_item(state, pid, 'roll', item['name'], dice=dice['dice'], flat=dice.get('flat') or 0,
               pool=next((e.get('pool') for e in item['use']['effects'] if e.get('kind') == 'heal'), None) or 'HP', **extra)


def _eat(state, pid, item, rolled):
    p = state['participants'][pid]
    _log_event(state, 'item', text=f"{p['name']} {'eats' if item_rules.is_berry(item['name']) else 'uses'} its {item['name']}",
               actorId=pid, actorName=p['name'])
    recycled = item['name'] in (p.get('recycled') or [])
    _take_held(state, pid, item['name'])
    p['lastItemUsed'] = None if recycled else {'name': item['name'], 'round': state['round']}  # Recycle: "one last time"
    _item_effects(state, pid, pid, item, rolled)
    _after_eating(state, pid, item['name'])


def _hit_berry(state, pid, target_id, record):
    """Pluck / Bug Bite: "if the target is holding a berry when you hit, you immediately eat it and gain its effect";
    Incinerate: it's "burned to ash" (`targetBerry`: eat / burn). Done as the hit lands, before the target could eat it
    itself (_check_held_items runs after the action)."""
    user, target = state['participants'][pid], state['participants'][target_id]
    name = next((n for n in item_rules.names_of(target) if item_rules.is_berry(n)), None)
    if not name:
        return
    log = {'actorId': pid, 'actorName': user['name'], 'targetId': target_id, 'targetName': target['name']}
    if record['targetBerry'] == 'burn':
        _take_held(state, target_id, name, used=False)
        _log_event(state, 'item', text=f"{record['name']} burns {target['name']}'s {name} to ash", **log)
        return
    kept = abilities.keeps_item(target)
    if kept:
        _log_event(state, 'item', text=f"{target['name']}'s {kept} keeps its {name} from being taken", **log)
        return
    _take_held(state, target_id, name, used=False)
    _log_event(state, 'item', text=f"{user['name']} eats {target['name']}'s {name} ({record['name']})", **log)
    item = item_rules.tagged(name)
    if not item.get('use'):
        _ability_reminder(state, pid, name, text=item_rules.description(name))
    elif _item_dice(item):
        _ask_item_roll(state, pid, item, taken=True)
    else:
        _item_effects(state, pid, pid, item, None)
        _after_eating(state, pid, name)


def _after_eating(state, pid, name):
    if item_rules.is_berry(name):
        state['participants'][pid]['berryEaten'] = name  # Harvest looks at it when the turn ends
        state['participants'][pid]['ateBerry'] = True  # Belch: "you must first have eaten a berry"
        _ability_auto(state, pid, 'berry_eaten')  # Cheek Pouch


def _take_held(state, pid, name, used=True):
    """One held item gone, here and on the Pokemon's record. `used`: Pickup copies a consumed one."""
    p = state['participants'][pid]
    p['item'], had = item_rules.remove_one(p.get('item'), name)
    if not had:
        return
    if name in (p.get('recycled') or []):
        p['recycled'].remove(name)  # Recycle's: never was on the record
    else:
        _item_change(p.get('owner'), p.get('speciesName') or p['name'], name, -1)
    if used:
        for qid, q in state['participants'].items():
            if abilities.reaches_others(q) and qid != pid and _hostile(state, q, p):
                for ab, _, e in abilities.triggered(state, qid, 'enemy_used_consumable_item'):
                    if e.get('kind') == 'copy_item':
                        _give_held(state, qid, name, f"{q['name']}'s {ab}: it picks up a {name}")


def _give_held(state, pid, name, text):
    p = state['participants'][pid]
    p['item'] = ', '.join([*item_rules.names_of(p), name])
    _item_change(p.get('owner'), p.get('speciesName') or p['name'], name, 1)
    _log_event(state, 'item', text=text, actorId=pid, actorName=p['name'])


def _item_status(state, target_id, spec):
    """A status from an item; one that can't land (immune) is a line in the log, never an error -- the item is used."""
    target = state['participants'][target_id]
    if spec['kind'] == 'condition' and item_rules.type_immune(target, spec.get('apply')):
        _log_event(state, 'item', text=f"{target['name']}'s type is immune to being {spec['apply']}", targetId=target_id, targetName=target['name'])
        return
    try:
        _apply_status(state, target_id, spec)
    except ValueError as err:
        _log_event(state, 'item', text=str(err), targetId=target_id, targetName=target['name'])


def _item_effects(state, user_id, target_id, item, rolled):
    """What using up `item` does to `target_id`. `rolled` = the total of its dice, the item's own bonus included."""
    target, name, use = state['participants'][target_id], item['name'], item['use']
    human = re.search(r'Human:\s*(.+)', item.get('effect') or '', re.S)
    if human and target.get('combatantType') == 'trainer':
        _ability_reminder(state, target_id, name, text=human.group(1).strip())  # "Human: ..." -- the table's to play out
        return
    for e in use.get('effects') or []:
        kind, amount = e['kind'], e.get('amount')
        if isinstance(amount, dict):
            amount = int((target.get('maxHP') or 0) * amount['fractionMaxHP']) if 'fractionMaxHP' in amount else rolled or 0
        base = {'sourceId': user_id, 'moveName': name, 'ends': e.get('ends') or []}
        if kind == 'heal':
            _ability_heal(state, target, amount, name, e.get('pool') or 'HP', source=state['participants'][user_id])
        elif kind == 'revive':
            target['currentHP'] = max(1, min(target.get('maxHP') or amount, amount))
            _log_event(state, 'heal', text=f"{target['name']} is back up with {target['currentHP']} HP ({name})",
                       actorId=user_id, targetId=target_id, targetName=target['name'], amount=target['currentHP'])
        elif kind == 'lose_hp':
            hp_before = target['currentHP']
            target['currentHP'] -= amount
            _note_faint(target, hp_before)
            _log_event(state, 'status-damage', text=f"{target['name']} loses {amount} HP ({name})", targetId=target_id,
                       targetName=target['name'], amount=amount, pool='hp')
        elif kind == 'cure':
            for s in [s for s in _statuses_of(target) if s.get('kind') == 'condition' and s.get('apply') in _item_conditions(e['conditions'])]:
                level = js_parse_int(s.get('value')) or 1
                if e.get('levels') and s['apply'] == 'exhaustion' and level > e['levels']:
                    s['value'] = level - e['levels']
                    _log_event(state, 'item', text=f"{target['name']}'s exhaustion drops to level {s['value']} ({name})",
                               targetId=target_id, targetName=target['name'])
                elif s in _statuses_of(target):
                    _remove_status(state, target_id, s['id'], f'cured by {name}')
        elif kind == 'immune':
            kept_off = 'all' if e['conditions'] == 'all' else ', '.join(e['conditions'])
            _item_status(state, target_id, {**base, 'kind': 'condition', 'apply': 'condition_immunity', 'value': kept_off})
        elif kind == 'first_next_round':
            target['mischiefFirstRound'] = state['round'] + 1
            _log_event(state, 'item', text=f"{target['name']} goes first next round ({name})", targetId=target_id, targetName=target['name'])
        elif kind == 'note':
            _ability_reminder(state, target_id, name, text=e['text'])
        else:  # stat, roll, condition, temp_hp
            _item_status(state, target_id, {**base, **{k: e[k] for k in ('kind', 'stat', 'amount', 'roll', 'on', 'apply') if k in e}})
    grants = use.get('grants')
    if grants:
        _item_status(state, target_id, {'kind': 'condition', 'apply': 'item_effect', 'value': name, 'sourceId': target_id,
                                        'moveName': name, 'ends': grants.get('ends') or []})


def _use_item(conn, state, user_id, name, target_id, rolled, failed):
    """An item used on purpose. A trainer's comes from the bag, costs the trainer's action and goes to any creature in the
    battle; a Pokemon's is the one it holds, costs its bonus action (free if the item has a trigger of its own) and works
    on itself. `failed` = the creature failed its Unnerve save: the cost is paid, the item stays."""
    from . import trainers
    user, item = state['participants'].get(user_id), item_rules.tagged(name)
    target = state['participants'].get(target_id or user_id)
    if not user or not target:
        raise ValueError('Unknown participant')
    if not item or not item.get('use'):
        raise ValueError(f"The battle can't use {name} by itself")
    name, dice = item['name'], _item_dice(item)
    if not _holds_floor(state, user_id):
        raise ValueError(f"{user['name']} can only use an item on its own turn")
    incap = _incapacitating_status(user)
    if incap:
        raise ValueError(f"{user['name']} is {incap['apply']} and can't act")
    if target.get('status') != 'participating':
        raise ValueError(f"{target['name']} isn't in the battle right now")
    if any(e['kind'] == 'revive' for e in item['use']['effects']) and target['currentHP'] > 0:
        raise ValueError(f"{target['name']} hasn't fainted")
    if dice and rolled is None and not failed:
        raise ValueError(f"{name} needs its {dice['dice']} roll")
    bag = user.get('combatantType') == 'trainer'
    if bag:
        if user.get('actionUsed'):
            raise ValueError(f"{user['name']} has already used their action this turn")
        if user.get('owner') != DM_OWNER:
            _, record = trainers.find(conn, user.get('owner'))
            if not record or not (_in_list(record.get('inventory'), name) or _in_list(record.get('customItems'), name)):
                raise ValueError(f"There's no {name} in {user['name']}'s bag")
        user['actionUsed'] = True
    else:
        if target is not user:
            raise ValueError(f"{user['name']} can only use what it holds on itself")
        if (user.get('currentHP') or 0) <= 0:
            raise ValueError(f"{user['name']} has fainted and can't eat its {name}")
        if name not in [i['name'] for i in item_rules.active_items(user)]:
            why = f" ({user['itemsOff']})" if user.get('itemsOff') else ''
            raise ValueError(f"{user['name']} can't use a {name} right now{why}")
        if not item['use'].get('trigger'):
            _use_bonus_action(state, user_id, name)
    state['started'] = True
    if failed:
        _log_event(state, 'item', text=f"{target['name']} is too unnerved to use the {name}", actorId=user_id, actorName=user['name'],
                   targetId=target['id'], targetName=target['name'])
        return
    if not bag:
        _eat(state, user_id, item, rolled)
        return
    _item_change(user.get('owner'), None, name, -1)
    _log_event(state, 'item', text=f"{user['name']} uses a {name} on {target['name'] if target is not user else 'themself'}",
               actorId=user_id, actorName=user['name'], targetId=target['id'], targetName=target['name'])
    _item_effects(state, user_id, target['id'], item, rolled)
    if target.get('combatantType') != 'trainer':
        _after_eating(state, target['id'], name)


def _resolve_item(state, wait_id, value):
    """The answer to a `pendingItems` roll: 'roll' the total, 'unnerve' 1 passed / 0 failed, 'flinch' and 'harvest' the die.
    None = closed without one."""
    wait = state.setdefault('pendingItems', {}).pop(wait_id, None)
    p = state['participants'].get(wait['participantId']) if wait else None
    if not p:
        return
    pid, name, kind = p['id'], wait['item'], wait['kind']
    if kind == 'flinch':
        shaken = value is not None and value >= wait['min']
        _log_event(state, 'item', text=f"{p['name']}'s {name}: {'closed without a roll' if value is None else f'rolled {value}'}"
                                       f" -- {'it does not flinch' if shaken else 'it flinches'}", actorId=pid, actorName=p['name'])
        if shaken:
            for s in [s for s in _statuses_of(p) if s.get('apply') == 'flinched']:
                _remove_status(state, pid, s['id'], name)
        return
    if kind == 'harvest':
        if value is not None and value >= wait['min']:
            _give_held(state, pid, name, f"{p['name']}'s Harvest: rolled {value}, it gets its {name} back")
        return
    if wait.get('taken'):  # a berry eaten off its target (Pluck): already gone, only its effect is left
        if value is not None and p.get('status') == 'participating':
            _item_effects(state, pid, pid, item_rules.tagged(name), value)
            _after_eating(state, pid, name)
        return
    item = next((i for i in item_rules.active_items(p) if i['name'] == name), None)
    if not item or value is None or p.get('status') != 'participating':
        return  # knocked off, switched out or closed in the meantime
    if kind == 'unnerve':
        if value:
            _eat_or_ask(state, pid, item)
        else:
            p['unnervedFrom'] = f"{name}:{state['round']}"  # it can try again next round
            _log_event(state, 'item', text=f"{p['name']} is too unnerved to eat its {name}", actorId=pid, actorName=p['name'])
        return
    _eat(state, pid, item, value)


def _harvest(state, pid):
    """Harvest: "at the end of this Pokemon's turn, if it used a berry, roll 1d4; on a 3 or 4 it regains that berry"."""
    p = state['participants'].get(pid) or {}
    berry = p.pop('berryEaten', None)
    e = next((e for _, e in abilities.ability_effects(p) if e.get('kind') == 'restore_item'), None) if berry else None
    if e:
        _pend_item(state, pid, 'harvest', berry, dice=f"1{e['chance']['die']}", min=e['chance']['min'])


# ---------------------------------------------------------------------------
# Battle map -- see the 'board' shape on _EMPTY_STATE above. Two ways to
# move a token, matching two different actors:
#   - set-token-position (_set_token_position): DM/setup placement, NOT
#     turn-gated -- the DM places/repositions any token (including enemies)
#     whenever, same as the WIP test controls do today.
#   - move-token (_move_token): a player moving their own token during
#     combat. Turn-gated exactly like use-move -- only whoever currently
#     has the floor (active turn, or mid-reaction) can move, and only
#     themselves. Also rejected outright for a mover with a condition in
#     _MOVEMENT_BLOCKING_CONDITIONS (Ingrain's "may not move" -- see its
#     own `trapped` condition effect). Range/distance limits and terrain-
#     blocking are still explicit future work -- this only enforces whose
#     turn it is and whether they can act at all.
# ---------------------------------------------------------------------------

def _set_board_template(state, cols, rows):
    # Changing grid size invalidates any existing terrain marks (they were
    # placed against the old dimensions), but leaves token positions as-is --
    # simplicity over defensive bounds-checking, consistent with how lightly
    # this file already treats edge cases elsewhere.
    state['board']['templateType'] = 'grid'
    state['board']['grid'] = {'cols': cols, 'rows': rows}
    state['board']['cells'] = {}


def _set_cell_terrain(state, col, row, terrain):
    key = f'{col},{row}'
    if terrain:
        state['board']['cells'][key] = {'terrain': terrain}
    else:
        state['board']['cells'].pop(key, None)


_BACKGROUND_FILENAME_RE = re.compile(r'^battle-(.+)\.(?:png|jpe?g|webp)$', re.IGNORECASE)


def _list_backgrounds():
    """Battle-map background images available on disk (see
    media.BATTLE_IMAGE_DIR) -- named battle-<key>.png, e.g.
    battle-forest.png -> {"key": "forest", "label": "Forest", "url": "/battle-images/battle-forest.png"}.
    Not session state (doesn't touch `state` at all) -- just a filesystem
    listing, kept here since this is purely a combat/board concern with
    nothing else needing to know about it."""
    if not os.path.isdir(media.BATTLE_IMAGE_DIR):
        return {'status': 'success', 'backgrounds': []}
    backgrounds = []
    for filename in sorted(os.listdir(media.BATTLE_IMAGE_DIR)):
        m = _BACKGROUND_FILENAME_RE.match(filename)
        if not m:
            continue
        key = m.group(1)
        label = key.replace('_', ' ').replace('-', ' ').title()
        backgrounds.append({'key': key, 'label': label, 'url': f'/battle-images/{filename}'})
    return {'status': 'success', 'backgrounds': backgrounds}


_OBJECT_FILENAME_RE = re.compile(r'^object-(.+)\.png$', re.IGNORECASE)


def list_map_objects():
    """The pictures the DM console's map editor can place on the map -- object-<key>.png in the same folder as the
    backgrounds (object-tree.png -> {"key": "tree", "label": "Tree", "url": "/battle-images/object-tree.png"}). A new
    file dropped in there shows up in the editor's list on its own."""
    if not os.path.isdir(media.BATTLE_IMAGE_DIR):
        return []
    out = []
    for filename in sorted(os.listdir(media.BATTLE_IMAGE_DIR)):
        m = _OBJECT_FILENAME_RE.match(filename)
        if m:
            key = m.group(1)
            out.append({'key': key, 'label': key.replace('_', ' ').replace('-', ' ').title(), 'url': f'/battle-images/{filename}'})
    return out


def _load_move_data_file():
    """gamedata.MOVES_FILE (DnD_moves_categorized_draft.json) -- the full per-move record (categories, effects,
    reactionTrigger/reactionRange, ...), not just the fields the app reads (gamedata.moves). gamedata.read_file reads
    it again whenever it changes, so an in-progress editing session on the Pi is picked up on the very next read --
    but doesn't re-parse it on every call: the file is ~1 MB and this is consulted on every damage application and
    every token move (False Swipe's flag, Pursuit's reaction check), which on a Pi was real, avoidable work. Callers
    treat the result as read-only. {'moves': []} on any read failure -- every caller already treats a miss as "nothing
    special here", never a hard error."""
    # (the DM's changes in the Admin module laid over the file's: gamedata.move_records)
    data = gamedata.read_file(gamedata.MOVES_FILE)
    records = gamedata.move_records()
    if _move_data[0] is not records:
        _move_data[:] = [records, {**data, 'moves': records}]
    return _move_data[1]


_move_data = [None, {'moves': []}]  # (the records it was made from, the file's data with them)


def _list_move_categories():
    """{moveName: [category, ...]} for every move that's been through the
    user's manual categorization pass so far -- a move with no entry here
    just means "not categorized yet" client-side (see combat.js's
    moveCategoriesFor), not an error. Missing/unparseable file -> empty
    dict, same reasoning: a category lookup miss should never block using
    a move, only skip whatever specialized flow that category would have
    triggered (see showCombatMoveDetails's _isSaveTriggered check).

    Also returns `effects`: {moveName: [effect, ...]} for the moves that have a
    structured `effects` list (which condition a move applies and what triggers
    it -- schema in pi-server/docs/move-effects-schema.md). Same
    miss-is-not-an-error rule: no entry just means "no structured effects".

    Also returns `flags`: {moveName: {negatesProtectBlock?: true}} for a move
    with a top-level marker the client needs but that isn't shaped like an
    `effects` entry at all -- so far just Feint's own `negatesProtectBlock`
    (target-picker.js's _afterTargetSelected scans the ATTACKER's whole
    moveset for one, to decide whether to offer "Use Feint" after a block).
    `ignoresProtect`/`reactionTrigger`/`reactionRange` stay server-only
    (only `_eligible_reactors` ever reads them) -- not added here until a
    client caller actually needs one too."""
    moves = _load_move_data_file().get('moves', [])
    categories = {m['name']: m.get('categories', []) for m in moves}
    effects = {m['name']: m['effects'] for m in moves if m.get('effects')}
    flags = {}
    for m in moves:
        # Only markers a client caller actually reads: Feint's negatesProtectBlock, Phantom Tendril's
        # ignoresTargetStatChanges (target-picker.js skips the target's AC modifiers).
        marks = {k: True for k in ('negatesProtectBlock', 'ignoresTargetStatChanges', 'ignoresTargetAcBoosts', 'noCastDamage') if m.get(k)}
        # Semi-invulnerable states: `semiInvulnerable` (the state Dig/Fly/... puts the user in) and
        # `hitsStates` (states a move can still hit, e.g. Earthquake -> underground).
        if m.get('semiInvulnerable'):
            marks['semiInvulnerable'] = m['semiInvulnerable']
        if m.get('hitsStates'):
            marks['hitsStates'] = m['hitsStates']
        if m.get('soundBased'):
            marks['soundBased'] = True
        if m.get('attackRoll') is False:
            marks['noAttackRoll'] = True  # migrate_effects_v97.py -- the move popup shows no attack modifier
        elif m.get('attackRoll') is True:
            marks['attackRoll'] = True  # a no-damage move that still rolls to hit for its effects (combat-wip.js, Will-O-Wisp)
        if m.get('doubleDamageVsStates'):
            marks['doubleDamageVsStates'] = m['doubleDamageVsStates']
        if m.get('repeatUse'):
            marks['repeatUse'] = m['repeatUse']  # migrate_effects_v99.py -- the Protect family's d20 after the first use
        if m.get('areaFilter'):
            marks['areaFilter'] = m['areaFilter']  # migrate_effects_v110.py -- who the area ticks (Magnetic Pulse: Steel types)
        if m.get('damageTable'):
            marks['damageTable'] = m['damageTable']  # migrate_effects_v111.py -- damage off a table (Magnitude's d100)
        if m.get('repeatAutoHit'):
            marks['repeatAutoHit'] = True  # migrate_effects_v108.py -- Petal Dance: used again on the following turn, it hits
        if m.get('twoStage'):
            marks['twoStage'] = m['twoStage']  # migrate_effects_v100.py -- charge then release / hold then continue
        # Limit Break / Feint Attack / Close Combat ...: the move's OWN attack roll is always made with advantage, and Limit
        # Break's "scores a critical hit on 18-20" widens the crit range for that attack only (base_crit is the 19-20 case).
        if m.get('attackRollMode'):
            marks['attackRollMode'] = m['attackRollMode']
        if m.get('critBonus'):
            marks['critBonus'] = m['critBonus']
        # Earthquake & co. only hit grounded creatures; Cyclone Charge hits the ones that aren't twice as hard.
        for k in ('affectsGroundedOnly', 'doubleDamageVsAirborne'):
            if m.get(k):
                marks[k] = True
        if m.get('targetRequiresStatus'):
            marks['targetRequiresStatus'] = m['targetRequiresStatus']  # Dream Eater & co: only a sleeping target
        # The AoE audit (2026-12-03, migrate_effects_v104.py): the save the move's damage hangs on when an effect names
        # another (Spike Protein: DEX for the damage, CON for the infection), a passed save that still takes all of it
        # (Purgatory), and a save DC set by the move's text instead of the user's Move DC (Release Spores' DC 10).
        # noDamageBonus: Sonic Boom's "20 flat damage" -- no MOVE, STAB or anything else added to it.
        # Draco Meteor's 3 impact points and Supernova's charged sizes (migrate_effects_v105.py)
        for k in ('saveAbility', 'damageOnSave', 'fixedDC', 'noDamageBonus', 'impactPoints', 'chargeRadii'):
            if m.get(k):
                marks[k] = m[k]
        if marks:
            flags[m['name']] = marks
    # Ability effects for the client's half of the engine (js/utils/ability-mods.js): name -> effects, unknown-tagged ones left out.
    return {'status': 'success', 'categories': categories, 'effects': effects, 'flags': flags,
            'abilities': abilities.client_effects(), 'abilityTexts': abilities.client_texts(), 'items': item_rules.client_items()}


def _set_board_background(state, url):
    state['board']['backgroundImage'] = url or None


# Zone properties a move may attach (see move-effects-schema.md's set_terrain): `rule` names what the zone does for
# creatures on it (rototiller, fortune_ring, ion_deluge, magic_room, wonder_room, spikes, fissure), `hazard` is Spikes'
# damage, `difficult` doubles the movement cost of its tiles, `critReduction` is Fortune Ring's level-scaled crit DC drop,
# and `untilSourceTurn` ends it when the caster's next turn begins (Ion Deluge).
_ZONE_PROPS = ('rule', 'hazard', 'difficult', 'critReduction', 'concentration')  # `height` (may be 0) is handled separately below


def _set_field(state, key, name, effect, rounds=None, heal_dice=None, source_id=None, source_name=None, cells=None,
               caster_level=None, concentration=False, props=None, move_name=None):
    """Shared by terrain and weather ('terrain' / 'weather'). `rounds`/`healDice`/source only come from a MOVE (see
    move-effects-schema.md's set_terrain / set_weather): `rounds` schedules the expiry (_expire_fields, run from
    _advance_turn), `healDice` is Grassy Terrain's already-level-scaled end-of-turn heal, `casterLevel` is what
    Hail/Sandstorm's "half your level" reads. A DM-typed one carries none of them and just stays until cleared.
    `cells` (a list of "col,row") limits it to those tiles as a zone in state[key + 'Zones'] -- who it affects is
    whoever stands on them; without it it covers the whole map (state[key])."""
    if not name:
        state[key] = None
        return
    field = {'name': name, 'effect': effect}
    n = js_parse_int(rounds)
    if n and n > 0:
        field['expiresRound'] = state['round'] + n
    if heal_dice:
        field['healDice'] = str(heal_dice)
    if caster_level:
        field['casterLevel'] = caster_level
    if concentration:
        field['concentration'] = True
    if source_id:
        field['sourceId'] = source_id
        field['sourceName'] = source_name
    if move_name:
        field['moveName'] = move_name  # whose concentration holds it up (_end_concentration_effects)
    props = props or {}
    for k in _ZONE_PROPS:
        if props.get(k) not in (None, False, ''):
            field[k] = props[k]
    if props.get('untilSourceTurn') and source_id:
        field['untilTurnOf'] = source_id
    if props.get('height') is not None:
        field['height'] = int(props['height'])  # ft above the ground the zone reaches; 0 = the floor only
    if cells:
        field['id'] = uuid.uuid4().hex[:8]
        field['cells'] = sorted({str(c) for c in cells})
        zones = state.setdefault(key + 'Zones', [])
        # Recasting the same one replaces its previous zone rather than stacking duplicates -- except hazards and
        # difficult ground, which are separate patches that can overlap.
        if not (field.get('hazard') or field.get('difficult')):
            zones[:] = [z for z in zones if z['name'] != name]
        zones.append(field)
    else:
        state[key] = field
    if key == 'terrain':
        _wake_electric_sleepers(state)
        if field.get('rule') == 'gravity':
            # Gravity: every creature in the area "loses their flying/hovering speed" -- whoever is airborne in it lands.
            for pid, tok in state['board']['tokens'].items():
                if tok.get('z') and any(t.get('rule') == 'gravity' for t in terrains_affecting(state, pid)):
                    tok['z'] = 0


def _set_terrain(state, name, effect, rounds=None, heal_dice=None, source_id=None, source_name=None, cells=None, props=None,
                 move_name=None):
    _set_field(state, 'terrain', name, effect, rounds, heal_dice, source_id, source_name, cells, props=props, move_name=move_name)


def _set_weather(state, name, effect, rounds=None, source_id=None, source_name=None, cells=None, caster_level=None,
                 concentration=False, move_name=None):
    _set_field(state, 'weather', name, effect, rounds, None, source_id, source_name, cells, caster_level, concentration, move_name=move_name)


_ENVIRONMENT_KINDS = ('cold', 'hot', 'windy')


def _set_environment(state, name, kind, rounds=None, source_id=None, source_name=None):
    """Chill / Superheat / Stormwind: the environment of the whole map -- 'cold', 'hot' or 'windy' -- for a number of rounds.
    Separate from the weather (it can be raining AND cold). No name clears it. Thermal Shock reads it: hot doubles its dice,
    cold freezes the ground, anything else (no environment, or windy) is "temperate"."""
    if not name:
        state['environment'] = None
        return
    if kind not in _ENVIRONMENT_KINDS:
        raise ValueError('environment kind must be cold, hot or windy')
    env = {'name': name, 'kind': kind}
    n = js_parse_int(rounds)
    if n and n > 0:
        env['expiresRound'] = state['round'] + n
    if source_id:
        env['sourceId'], env['sourceName'] = source_id, source_name
    state['environment'] = env
    _log_event(state, 'terrain', text=f"The environment turns {kind}: {name}")


def _request_forced_switch(state, pid, move_name='', source_id=None):
    """Dragon Tail in a trainer battle: "the target must be switched out if another creature is available". The target's own
    trainer picks the replacement -- their client sees `pendingForcedSwitch` and opens the switch picker. Cleared by the switch
    itself, by the Pokemon leaving, or by the owner's client when there is nobody to send in."""
    p = state['participants'].get(pid)
    if not p or p.get('status') != 'participating':
        raise ValueError('That creature is not in the battle')
    if not p.get('owner') or p.get('combatantType') != 'pokemon' or (p.get('owner') == DM_OWNER and not p.get('trainerId')):
        raise ValueError("Only a trainer's Pokemon can be forced to switch")
    state['pendingForcedSwitch'] = {'pokemonId': pid, 'owner': p['owner'], 'moveName': move_name, 'sourceId': source_id}
    _log_event(state, 'switch-attempt', text=f"{p['name']} must be switched out ({move_name or 'forced'})", targetId=pid, targetName=p['name'])


def _remove_field_zone(state, kind, zone_id):
    """Ends one tile-limited zone by hand -- how a concentration weather (Hail, Sandstorm) is dropped when the
    caster loses concentration, since concentration itself isn't tracked as game state."""
    if kind not in ('terrain', 'weather'):
        raise ValueError('kind must be terrain or weather')
    zones = state.get(kind + 'Zones') or []
    zone = next((z for z in zones if z.get('id') == zone_id), None)
    if not zone:
        raise ValueError('No such zone')
    zones.remove(zone)
    _log_event(state, 'terrain-end', text=f"{zone['name']} ended")


def _wake_electric_sleepers(state):
    """"No grounded creatures inside the area can be asleep" -- wake anyone already asleep who is now standing in an Electric Terrain."""
    for p in state['participants'].values():
        zones = terrains_affecting(state, p['id'])
        loud = any(t.get('rule') == 'uproar' for t in zones)
        electric = grounded_in(p, zones) and any(terrain_kind(t) == 'electric' for t in zones)
        if not (loud or electric):
            continue
        for st in list(_statuses_of(p)):
            if st.get('kind') == 'condition' and st.get('apply') == 'asleep':
                _expire_status(state, p, st, 'Uproar' if loud else 'Electric Terrain')


def _expire_fields(state, starting_id=None):
    """Terrain and weather moves last a set number of rounds -- drop whole-map and zone ones whose round has come, and
    those cast "until the beginning of your next turn" (Ion Deluge) once that participant's turn starts."""
    def over(f):
        if f.get('untilTurnOf') and f['untilTurnOf'] == starting_id:
            return True
        return f.get('expiresRound') is not None and state['round'] >= f['expiresRound']
    for key in ('terrain', 'weather', 'environment'):
        if state.get(key) and over(state[key]):
            _log_event(state, 'terrain-end', text=f"{state[key]['name']} fades")
            state[key] = None
        zones = state.get(key + 'Zones') or []
        for z in [z for z in zones if over(z)]:
            _log_event(state, 'terrain-end', text=f"{z['name']} fades")
            zones.remove(z)


def _apply_weather_damage(state, pid):
    """Hail / Sandstorm: a creature standing in it at the start of its turn, or walking into it on its turn, takes
    typed damage of half the caster's level (rounded up) -- once per turn however it got there. Typeless in the
    sense of no type-chart multiplier: the move says "an amount ... equal to half your level", so it's flat.
    Same temp-HP-absorbs-first, no-floor-at-0 path as every other automatic damage tick."""
    participant = state['participants'].get(pid)
    if not participant or participant.get('status') != 'participating':
        return
    mark = [state['round'], state['turnIndex']]
    if participant.get('weatherHitTurn') == mark:
        return
    for weather in weathers_affecting(state, pid):
        source = state['participants'].get(weather.get('sourceId'))
        hit = weather_damage_for(weather, participant, (source or {}).get('level'))
        if not hit:
            continue
        if abilities.weather_damage_immune(state, pid, participant, weather_damage_kind(weather)):
            continue  # Sand Veil, Snow Cloak, Overcoat...
        damage_type, amount = hit
        participant['weatherHitTurn'] = mark
        leftover = _absorb_temp_hp(state, participant, amount)
        participant['currentHP'] -= leftover
        _log_event(state, 'status-damage', text=f"{participant['name']} takes {amount} {damage_type} damage from the {weather['name']}",
                   actorId=pid, actorName=participant['name'], amount=amount)
        return


def _path_cells(c0, r0, c1, r1):
    """The cells a straight move from (c0, r0) to (c1, r1) enters, in order (the start excluded). Mirrored exactly by
    battle-map-view.js's pathCells -- floor(x + 0.5), not round(), so both sides break ties the same way."""
    n = max(abs(c1 - c0), abs(r1 - r0))
    return [(c0 + math.floor((c1 - c0) * i / n + 0.5), r0 + math.floor((r1 - r0) * i / n + 0.5)) for i in range(1, n + 1)]


def _move_cost_ft(state, participant, c0, r0, c1, r1, z0=0, z1=0):
    """Feet of movement a move costs: 5ft per cell entered, double for a cell in a `difficult` zone (Fissure) -- but only
    for a creature that finishes the move on the ground, since a flyer overhead isn't slowed by the ground. Climbing or
    descending costs 1ft of movement per foot, and a diagonal costs the larger of its horizontal and vertical parts
    (Chebyshev again, like the rest of this module's distances). The `participant` argument is kept for the callers'
    signature; what matters is the altitude."""
    difficult = set()
    if z1 == 0:
        for z in state.get('terrainZones') or []:
            if z.get('difficult'):
                difficult.update(z.get('cells') or ())
        if not is_levitating(participant):  # the DM's map marks -- a Levitate / hovering creature floats over them
            difficult.update(cell for cell, kind in _map_marks(state).items() if kind == 'difficult')
    # Abyssal Presence: the ground within 60ft of the holder is difficult terrain for the creatures it chooses (its enemies)
    # -- the area goes where it goes, and it isn't the ground's: a flyer in it is slowed too.
    areas = []
    for holder_id, radius in abilities.presence_areas(state, participant.get('id'), _hostile):
        if holder_id in state['board']['tokens']:
            areas.append((_space_of(state, holder_id)[0], radius))

    def slowed(c, r):
        return f"{c},{r}" in difficult or any(min(max(abs(c - hc), abs(r - hr)) for hc, hr in cells) * 5 <= radius
                                               for cells, radius in areas)
    horizontal = sum(10 if slowed(c, r) else 5 for c, r in _path_cells(c0, r0, c1, r1))
    return max(horizontal, abs(z1 - z0))


def _map_marks(state):
    return (state.get('board') or {}).get('marks') or {}


def _blocked_cell_on_path(state, c0, r0, c1, r1, size=1):
    """The first square the DM marked `blocked` that a ground-level move from (c0, r0) to (c1, r1) would pass through or
    end on (the mover's whole footprint at the end), as (col, row) -- or None. Mirrored by move-effects.js's
    blockedCellOnPath."""
    blocked = {cell for cell, kind in _map_marks(state).items() if kind == 'blocked'}
    if not blocked:
        return None
    for c, r in _path_cells(c0, r0, c1, r1) + footprint_cells(c1, r1, size):
        if f'{c},{r}' in blocked:
            return (c, r)
    return None


def _queue_hazards(state, pid, trigger):
    """Spikes: a creature that enters the zone or starts its turn there takes damage -- once per turn. Queues the hit
    for the creature's owner to resolve (the damage roll and the DEX save are entered by hand, like every other roll
    here) rather than applying it, since neither the roll nor the save is the server's to make."""
    participant = state['participants'].get(pid)
    if not participant or participant.get('status') != 'participating':
        return
    mark = [state['round'], state['turnIndex']]
    hits = participant.setdefault('hazardHits', {})  # zone -> the turn it last hit: once per turn PER ZONE (Smog over Spikes hits twice)
    def applies(z):
        h = z.get('hazard')
        # `only`: just on one trigger (Uproar hits at the START of a turn, not on entering); `excludeSource`: never the caster.
        return bool(h) and (not h.get('only') or h['only'] == trigger) and not (h.get('excludeSource') and z.get('sourceId') == pid)
    for zone in terrains_affecting(state, pid):
        key = zone.get('id') or zone['name']
        if not applies(zone) or hits.get(key) == mark:
            continue
        hits[key] = mark
        _queue_hit(state, participant, zone['hazard'], zone['name'], trigger, zone.get('sourceId'), zone.get('id'))
        _log_event(state, 'hazard', text=f"{participant['name']} {'enters' if trigger == 'enter' else 'starts their turn in'} the {zone['name']}",
                   targetId=pid, targetName=participant['name'])


def _queue_hit(state, participant, h, name, trigger, source_id, zone_id=None):
    """Queues one hazard-style hit for the holder's owner to resolve in the hazard popup: a zone's `hazard` (Spikes, Magma
    Storm, Quicksand Trap, ...) or a status's `tick` (Leech Seed, Infestation, Fire Spin, ...). Shape of `h`:
    damageType, dice, flat, ability, dc -- plus `onSave` ('half' by default, 'none' = a pass takes nothing, 'full' = the damage
    lands either way and the save only guards the condition), `condition` ({apply, ends, failBy} applied on a failed save),
    `pool` ('VP' drains VP instead of HP), `drain` (that fraction of the damage heals the source -- Leech Seed) and
    `rolled` (a zone's damage, rolled once by its caster when it was made -- everyone it hits takes that same total)."""
    state.setdefault('pendingHazards', []).append({
        'id': uuid.uuid4().hex[:8], 'participantId': participant['id'], 'participantName': participant['name'], 'zoneId': zone_id,
        'zoneName': name, 'trigger': trigger, 'damageType': h.get('damageType', ''), 'ability': h.get('ability', ''),
        'dice': h.get('dice', ''), 'flat': h.get('flat', 0), 'dc': h.get('dc'), 'sourceId': source_id,
        'onSave': h.get('onSave') or 'half', 'condition': h.get('condition'), 'pool': h.get('pool') or 'HP', 'drain': h.get('drain'),
        'rolled': js_parse_int(h.get('rolled')),
    })


def _queue_status_ticks(state, pid, point):
    """Damage-over-time statuses (`tick`, see _queue_hit): at the holder's turn `point` ('start'/'end') each one due queues a
    hit for its owner to roll -- the dice and the save are the table's, like every other roll in this tool."""
    participant = state['participants'].get(pid)
    if not participant or participant.get('status') != 'participating':
        return
    for s in _statuses_of(participant):
        tick = s.get('tick')
        if isinstance(tick, dict) and (tick.get('timing') or 'end') == point:
            _queue_hit(state, participant, tick, s.get('moveName') or s.get('apply') or 'Effect', 'tick', s.get('sourceId'))


def _resolve_hazard(conn, state, hazard_id, roll, saved, failed_by=None):
    """Applies (or, with no roll and no condition, dismisses) a queued hit: `roll` is the damage total the player rolled,
    adjusted by the entry's `onSave` when they passed. Goes through the ordinary typed-damage path, so type effectiveness and
    temp HP apply; the zone's caster is the attacker (the target itself if they've left the battle). A failed save applies the
    entry's `condition` (when it fails by at least its `failBy`); a VP-pool hit drains VP; `drain` heals the source."""
    pending = state.setdefault('pendingHazards', [])
    entry = next((h for h in pending if h['id'] == hazard_id), None)
    if not entry:
        raise ValueError('That hazard was already resolved')
    pending.remove(entry)
    target = state['participants'].get(entry['participantId'])
    if not target:
        return
    source_id = entry['sourceId'] if entry.get('sourceId') in state['participants'] else entry['participantId']
    if roll is not None and entry.get('rolled') is not None:
        roll = entry['rolled']  # the caster's own roll for the zone, the same for everyone (no roll = "not affected")
    amount = 0
    if roll is not None and roll > 0:
        on_save = entry.get('onSave') or 'half'
        amount = roll if not saved or on_save == 'full' else (roll // 2 if on_save == 'half' else 0)
    if amount > 0:
        if entry.get('pool') == 'VP':
            target['currentVP'] = max(0, (target.get('currentVP') or 0) - amount)
            _log_event(state, 'status-damage', text=f"{target['name']} loses {amount} VP from the {entry['zoneName']}",
                       actorId=target['id'], actorName=target['name'])
        else:
            _apply_damage_to_target(conn, state, source_id, entry['participantId'], amount, entry['damageType'], '', turn_check=False)
        source = state['participants'].get(entry.get('sourceId'))
        if entry.get('drain') and source and source['id'] != target['id']:
            healed = int(amount * float(entry['drain']))
            if healed > 0:
                source['currentHP'] = min(source.get('maxHP') or source['currentHP'] + healed, source['currentHP'] + healed)
                _log_event(state, 'heal', text=f"{source['name']} regains {healed} HP from the {entry['zoneName']}",
                           actorId=source['id'], actorName=source['name'])
    cond = entry.get('condition')
    if cond and entry.get('ability') and not saved and (not cond.get('failBy') or (failed_by or 0) >= cond['failBy']):
        try:
            _apply_status(state, entry['participantId'], {
                'kind': 'condition', 'apply': cond['apply'], 'ends': cond.get('ends') or [], 'sourceId': entry.get('sourceId'),
                'sourceName': (state['participants'].get(entry.get('sourceId')) or {}).get('name'), 'moveName': entry['zoneName'],
                'dc': entry.get('dc'),
            })
        except ValueError as e:  # immune (Misty Terrain, Safeguard, ...) -- the damage still stands
            _log_event(state, 'status-blocked', text=str(e), targetId=target['id'], targetName=target['name'])


def _trick_room(state):
    """Using Trick Room schedules the reversal for the start of the next round; using it again while it's active
    schedules the reversal back (see _advance_turn). Cast twice before a round passes, the casts cancel."""
    state['trickRoomFlip'] = not state.get('trickRoomFlip')
    _log_event(state, 'trick-room', text='The world seems to spin -- the turn order will twist at the start of the next round'
               if state['trickRoomFlip'] else 'Trick Room cancelled before it took hold')


def _in_gravity_at(state, participant, col, row):
    """Whether a creature standing at (col, row) would be inside a Gravity zone (any tile of its footprint)."""
    if (state.get('terrain') or {}).get('rule') == 'gravity':
        return True
    cells = {f"{c},{r}" for c, r in footprint_cells(col, row, footprint_size(participant.get("size")))}
    return any(z.get('rule') == 'gravity' and cells & set(z.get('cells') or ()) for z in state.get('terrainZones') or ())


def _set_token_altitude(state, pid, z):
    """Forced altitude change -- Smack Down / Thousand Arrows / Graviton Beam / Roost bring a creature to the ground (0),
    Skyward Soar takes it 60ft up. Like set-token-position this isn't the creature's own movement: no budget, no turn gate.
    Landing in a hazard counts as entering it."""
    tok = state['board']['tokens'].get(pid)
    if pid not in state['participants'] or not tok:
        raise ValueError('That participant has no token on the map')
    z = int(z)
    if z < 0 or z % 5:
        raise ValueError('Altitude must be a whole number of 5ft steps, at or above the ground')
    if z > 0 and _in_gravity_at(state, state['participants'][pid], tok['col'], tok['row']):
        z = 0
    previous = tok.get('z', 0)
    tok['z'] = z
    if z != previous:
        _log_event(state, 'move', text=f"{state['participants'][pid]['name']} {'falls to the ground' if z == 0 else f'is now {z}ft up'}",
                   actorId=pid, actorName=state['participants'][pid]['name'])
    if state.get('started') and z < previous:
        _queue_hazards(state, pid, 'enter')


def _set_token_position(state, pid, col, row):
    if pid not in state['participants']:
        raise ValueError('Unknown participant: ' + pid)
    z = _altitude_of(state, pid)
    if z and _in_gravity_at(state, state['participants'][pid], col, row):
        z = 0  # pushed or placed into a Gravity field: it can't stay up there
    state['board']['tokens'][pid] = {'col': col, 'row': row, 'facing': _facing_of(state, pid), 'z': z}
    _wake_electric_sleepers(state)
    if state.get('started'):
        _queue_hazards(state, pid, 'enter')  # forced movement (a swap, a push) into a hazard counts too


def _dm_place_token(state, pid, col, row, facing=None, z=None):
    """The DM moves, turns or lifts any creature on the map (the DM console's live map editor) -- any time, whoever's turn
    it is, and without using its movement: a push, a fall, a correction. It has to fit on the map; its height stays
    within what it can reach (a burrower may go below the ground)."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    grid = state['board'].get('grid') or {}
    n = footprint_size(p.get('size'))
    if col is None or row is None or not all(0 <= c < (grid.get('cols') or 0) and 0 <= r < (grid.get('rows') or 0)
                                             for c, r in footprint_cells(col, row, n)):
        raise ValueError(f"{p['name']} doesn't fit there")
    old = state['board']['tokens'].get(pid)
    moved = not old or (old.get('col'), old.get('row')) != (col, row)
    _set_token_position(state, pid, col, row)
    tok = state['board']['tokens'][pid]
    if facing is not None:
        tok['facing'] = facing % 360
    if z is not None:
        low, high = altitude_limits(p)
        tok['z'] = max(z, low) if low is not None else z
        if high is not None:
            tok['z'] = min(tok['z'], high)
    p['placed'] = True
    if moved:
        _log_event(state, 'placement', text=f"The DM moved {p['name']} to ({col}, {row})", targetId=pid, targetName=p['name'])


def dm_set_board_map(conn, objects, marks, traps=None):
    """POST /api/dm/board-map: the DM's live map edits -- the battle map's objects, difficult / blocked squares and traps
    replaced as the DM console's map editor now has them (cleaned the same way Start battle cleans the setup's). `traps`
    left out keeps the ones there."""
    with _SESSION_LOCK:
        def apply(state):
            board = state['board']
            grid = board.get('grid') or {}
            cols, rows = grid.get('cols') or 0, grid.get('rows') or 0
            board['objects'] = _clean_map_objects(objects if isinstance(objects, list) else [], cols, rows)
            board['marks'] = {cell: kind for cell, kind in (marks if isinstance(marks, dict) else {}).items()
                              if kind in MAP_MARK_KINDS and _in_grid(cell, cols, rows)}
            if traps is not None:
                board['traps'] = _clean_traps(traps, cols, rows)
        return _mutate(conn, apply)


def dm_resize_board(conn, across, down):
    """POST /api/dm/board-size: the running map made a new size from the DM console's map editor (the running adventure
    or a battle's Edit map -- the user's ask, 2026-12-02: an adventure map can become a battle map, so it needs resizing
    too). `across` x `down` squares as the DM sees the map shown the table's way (`across` = the board's rows, `down` = its
    columns), 1..60 each. Works like Map setup's Apply size (map-editor.js's applySize): squares come and go at the right
    and the bottom of that view, so everything's row moves by the change in rows (row 0 is the right edge). Objects,
    difficult / blocked squares, traps, the DM's terrain labels and the terrain / weather zones move along; any of those
    now off the map is dropped (the DM was asked first). A creature that would end up off it is never dropped: the resize
    is refused, naming who to move first."""
    try:
        across, down = int(across), int(down)
    except (TypeError, ValueError):
        raise ValueError('Give the size in squares')
    if not (1 <= across <= 60 and 1 <= down <= 60):
        raise ValueError('Use between 1 and 60 squares each way.')
    with _SESSION_LOCK:
        def apply(state):
            board = state['board']
            grid = board.get('grid') or {}
            shift = across - (grid.get('rows') or 0)

            def moved(cell):
                try:
                    c, r = (int(v) for v in str(cell).split(','))
                except ValueError:
                    return None
                return f'{c},{r + shift}' if 0 <= c < down and 0 <= r + shift < across else None

            tokens = board.get('tokens') or {}
            stuck = []
            for pid, t in tokens.items():
                p = state['participants'].get(pid) or {}
                n = footprint_size(p.get('size'))
                if not (t['col'] >= 0 and t['col'] + n <= down and t['row'] - n + 1 + shift >= 0 and t['row'] + shift < across):
                    stuck.append(p.get('name') or 'a creature')
            if stuck:
                raise ValueError(f"{', '.join(stuck)} would be off the smaller map -- move {'them' if len(stuck) > 1 else 'it'} first.")
            for t in tokens.values():
                t['row'] += shift
            board['grid'] = {'cols': down, 'rows': across}
            board['objects'] = [{**o, 'row': o['row'] + shift} for o in board.get('objects') or []
                                if o['col'] >= 0 and o['col'] + o.get('w', 1) <= down
                                and o['row'] + shift >= 0 and o['row'] + shift + o.get('h', 1) <= across]
            board['marks'] = {moved(k): v for k, v in (board.get('marks') or {}).items() if moved(k)}
            board['cells'] = {moved(k): v for k, v in (board.get('cells') or {}).items() if moved(k)}
            traps = []
            for t in board.get('traps') or []:
                cells = sorted(m for m in (moved(c) for c in t.get('cells') or []) if m)
                if cells:
                    traps.append({**t, 'cells': cells})
            board['traps'] = traps
            for key in ('terrainZones', 'weatherZones'):
                zones = []
                for z in state.get(key) or []:
                    cells = sorted(m for m in (moved(c) for c in z.get('cells') or []) if m)
                    if cells:
                        zones.append({**z, 'cells': cells})
                state[key] = zones
            _log_event(state, 'placement', text=f'The DM made the map {across} x {down} squares', hidden=True)
        return _mutate(conn, apply)


# The DM console's Edit (the user's ask, 2026-10-16): anything about one of the DM's creatures, changed mid-battle. The
# fields a participant record carries for its stat block, and what each is.
_EDITABLE_TEXT = ('name', 'type1', 'type2', 'size', 'item')  # abilities / savingThrows / skills: lists (battle_lists.py)
_EDITABLE_INT = ('level', 'maxHP', 'currentHP', 'maxVP', 'currentVP', 'ac', 'baseAc', 'critMod', 'proficiency', 'stabBonusValue',
                 'str', 'dex', 'con', 'int', 'wis', 'cha', 'strMod', 'dexMod', 'conMod', 'intMod', 'wisMod', 'chaMod', 'initiative')


def _dm_update_participant(state, pid, data):
    """The DM changes a creature mid-battle -- level, HP / VP, AC, ability scores, abilities, item, moves, saves, skills,
    types, size, speeds, name. Only the fields sent change; its statuses, position and turn stay. Logged hidden (it's the
    DM's bookkeeping, not something that happened at the table)."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    if not isinstance(data, dict):
        raise ValueError('Nothing to change')
    for key in _EDITABLE_TEXT:
        if key in data:
            p[key] = str(data[key] or '').strip()
    p.update(battle_lists.lists_of({k: v for k, v in data.items() if k in ('abilities', 'savingThrows', 'skills', 'expertise')}))
    for key in _EDITABLE_INT:
        if key in data:
            value = js_parse_int(data[key])
            if value is None:
                raise ValueError(f'{key} must be a number')
            p[key] = value
    if 'moves' in data:
        p['moves'] = list(dict.fromkeys(str(m).strip() for m in (data['moves'] or []) if str(m).strip()))  # each once, in order
    if 'dmAddedMoves' in data:
        p['dmAddedMoves'] = list(dict.fromkeys(str(m).strip() for m in (data['dmAddedMoves'] or []) if str(m).strip()))
    if 'speeds' in data:
        p['speeds'] = [{'type': str(sp.get('type') or 'Walking'), 'ft': max(0, js_parse_int(sp.get('ft')) or 0)}
                       for sp in (data['speeds'] or []) if isinstance(sp, dict)]
    if not p.get('name'):
        raise ValueError('It needs a name')
    p['maxHP'], p['maxVP'] = max(1, p.get('maxHP') or 1), max(0, p.get('maxVP') or 0)
    p['currentHP'] = min(p.get('currentHP', 0), p['maxHP'])
    p['currentVP'] = max(0, min(p.get('currentVP', 0), p['maxVP']))
    if 'initiative' in data:
        _rebuild_turn_order(state)
    _log_event(state, 'dm-edit', text=f"The DM changed {p['name']}", targetId=pid, targetName=p['name'], hidden=True)


SIZES = ('Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gigantic')


def _fill_species_size(conn, data):
    """A Pokemon that arrives without a size (an older saved creature, a row missing it) gets its species' size, so its
    token covers the right squares (Large 2x2, Huge 3x3, Gigantic 4x4) instead of falling back to one."""
    if str(data.get('size') or '').strip() or data.get('combatantType') != 'pokemon':
        return
    from . import species as species_data
    sp = species_data.get(data.get('speciesName'))
    if sp and sp.get('size'):
        data['size'] = sp['size']


def _dm_set_size(state, pid, size):
    """The DM's size override for a creature (its footprint on every map follows: Large 2x2, Huge 3x3, Gigantic 4x4). A
    token that no longer fits where it stands is moved in from the edge."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    match = next((x for x in SIZES if x.lower() == str(size or '').strip().lower()), None)
    if not match:
        raise ValueError('Size must be one of ' + ', '.join(SIZES))
    p['size'] = match
    tok = state['board']['tokens'].get(pid)
    if tok:
        grid = state['board'].get('grid') or {}
        n = footprint_size(match)
        # (col, row) is the footprint's anchor; footprint_cells spreads it to higher cols and lower rows.
        tok['col'] = max(0, min(tok['col'], (grid.get('cols') or 1) - n))
        tok['row'] = max(n - 1, min(tok['row'], (grid.get('rows') or 1) - 1))
    _log_event(state, 'dm-size', text=f"The DM made {p['name']} {match}", targetId=pid, targetName=p['name'], hidden=True)


def _dm_give_turn(state, pid):
    """The DM hands any creature a turn out of order: it takes the floor the way a reaction does (reactingParticipantId --
    so use-move, move-token and End Turn all act for it) without spending its reaction, with a fresh action, bonus action
    and movement. Its End Turn (reaction-end) puts the turn order back exactly where it was."""
    p = state['participants'].get(pid)
    if not p:
        raise ValueError('Unknown participant: ' + pid)
    if state.get('reactingParticipantId'):
        raise ValueError('Wait until the current reaction or extra action is over')
    if p.get('status') != 'participating':
        raise ValueError(f"{p['name']} isn't in the fight right now")
    if state['turnOrder'] and state['turnOrder'][state['turnIndex']] == pid:
        raise ValueError(f"It's already {p['name']}'s turn")
    p['movementUsed'] = 0
    p['dashed'] = False
    p['actionUsed'] = False
    p['bonusActionUsed'] = False
    p['disengaged'] = False
    p['extraActionFrom'] = 'turn from the DM'
    state['reactingParticipantId'] = pid
    state['started'] = True
    _log_event(state, 'dm-turn', text=f"The DM gives {p['name']} a turn", targetId=pid, targetName=p['name'])


def _facing_of(state, pid):
    """A token's facing in degrees clockwise from up, always a multiple of 45 (0 for one never rotated)."""
    return (state['board']['tokens'].get(pid) or {}).get('facing', 0)


def _altitude_of(state, pid):
    """A token's altitude in feet above the ground (0 = on the ground, which every token starts at)."""
    return (state['board']['tokens'].get(pid) or {}).get('z', 0)


def _rotate_token(state, pid, facing):
    """Turns a token on the spot, in 45-degree steps (0 = up, 90 = right, ...). Free -- no movement cost --
    but turn-gated exactly like move-token, so only the participant holding the floor can turn."""
    if pid not in state['participants']:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid) and state.get('battleType') != 'adventure':  # an adventure has no turns
        raise ValueError("It's not this participant's turn")
    _check_adventure_allows(state, state['participants'][pid], 'canMove')
    token = state['board']['tokens'].get(pid)
    if not token:
        raise ValueError('That participant has no token on the map')
    token['facing'] = (round(facing / 45) * 45) % 360


# Conditions that block voluntary movement entirely, checked below -- a
# small, deliberately explicit allowlist rather than every condition that
# SOUNDS like it should stop someone (most still have no mechanical
# enforcement at all, see move-effects-schema.md's own "Not applied yet"
# note -- this is the first). 'trapped' is the one this app already gives
# that exact meaning ("cannot flee or be switched out" -- see
# migrate_effects_v2.py's OTHER_TO_CONDITION), used by Ingrain and
# Thousand Waves alike.
_MOVEMENT_BLOCKING_CONDITIONS = {'trapped'}


def _incapacitating_status(participant):
    """The first incapacitating condition (see conditions.py's
    INCAPACITATING_CONDITIONS) `participant` currently holds, or None --
    shared by _apply_move/_reaction_start/_move_token, all three of which an
    incapacitated creature can't do at all."""
    return next((s for s in _statuses_of(participant)
                 if s.get('kind') == 'condition' and s.get('apply') in INCAPACITATING_CONDITIONS), None)


def _fmt_ft(n):
    """Cosmetic only -- "15ft" not "15.0ft" in a rejection message. Shared by
    _move_token and _stand_up so the two can't drift apart on this again (an
    earlier pass fixed it in _move_token alone and _stand_up's own message
    was still showing raw floats)."""
    return int(n) if n == int(n) else n


def _movement_budget(participant, state=None):
    """(fastest_effective_ft, best_remaining_ft) for `participant`'s own
    movement this turn -- shared by _move_token (checks a travel distance
    against best_remaining) and _stand_up (costs half of fastest_effective_ft
    itself, Prone's own "standing costs half your movement" rule). Both
    numbers already have Grappled/Restrained/Paralyzed/etc.'s speed
    multiplier folded in; (0, 0) for a participant with no `speeds` recorded
    (and nothing granted/overriding one either) -- same "missing means
    untracked" convention as _move_token's own original comment.

    Speed Swap's own `speed_override` (conditions.py), when present,
    REPLACES the participant's own recorded `speeds` entirely with just that
    one overridden number -- "switch speed with the target" means their
    speed now IS that value, not an addition to what they already had.
    Ascension's own `granted_flight_speed` instead ADDS an entry alongside
    the real ones (a genuinely new, separate movement type the participant
    didn't have before), so it folds in rather than replacing.

    Agility/Autotomize/Flame Charge/Kinesis's own flat "+Nft" buffs
    (speed_bonus_entries) and Surface Glide/Tailwind's own "double speed"
    buffs (speed_multiplier_entries) are applied per speed-TYPE entry
    (additive first, then multiplicative, then the existing debuff-only
    `multiplier` below) -- both can scope to one movement type via
    `appliesTo` (Surface Glide's own "on/in water" only ever touches
    `swimming`) or apply to every entry (`'all'`, the default).

    With `state`, the creature's own speed abilities count too (Chlorophyll,
    Swift Swim, Quick Feet, Slow Start -- abilities.speed_statuses), the same
    way as those statuses."""
    if state is not None and participant.get('id'):
        extra = abilities.speed_statuses(state, participant['id'], participant)
        if extra:
            participant = {**participant, 'statuses': list(participant.get('statuses') or []) + extra}
    override = speed_override(participant)
    if override is not None:
        speeds = [{'type': 'overridden', 'ft': override}]
    else:
        speeds = list(participant.get('speeds') or []) + granted_speed_entries(participant)
    if not speeds:
        return (0, 0)
    used = participant.get('movementUsed', 0)
    multiplier = effective_speed_multiplier(participant) * (2 if participant.get('dashed') else 1)  # Dash (_dash)
    bonuses = speed_bonus_entries(participant)
    buff_multipliers = speed_multiplier_entries(participant)

    def _effective_ft(entry):
        bonus = bonuses.get('all', 0) + bonuses.get(entry['type'], 0)
        buff = buff_multipliers.get('all', 1) * buff_multipliers.get(entry['type'], 1)
        return max(0, entry['ft'] + bonus) * buff * multiplier

    fastest = max(_effective_ft(s) for s in speeds)
    best_remaining = max(max(0, _effective_ft(s) - used) for s in speeds)
    return (fastest, best_remaining)


def _stand_up(state, pid):
    """Prone's own escape action -- standing up costs half the participant's
    fastest movement speed for the round (the user's own addition to the
    rulebook text, not covered by the source document) and ends Prone
    immediately. Blocked the same way _move_token blocks voluntary movement
    entirely (a fully incapacitated creature can't stand up either)."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    prone = next((s for s in _statuses_of(participant) if s.get('kind') == 'condition' and s.get('apply') == 'prone'), None)
    if not prone:
        raise ValueError(f"{participant['name']} isn't prone")
    incap = _incapacitating_status(participant)
    if incap:
        raise ValueError(f"{participant['name']} is {incap['apply']} and can't stand up")

    fastest, best_remaining = _movement_budget(participant, state)
    if fastest:
        cost = fastest / 2
        if cost > best_remaining:
            raise ValueError(f"Not enough movement left to stand up ({_fmt_ft(best_remaining)}ft remaining, standing needs {_fmt_ft(cost)}ft)")
        participant['movementUsed'] = participant.get('movementUsed', 0) + cost

    state['started'] = True
    _remove_status(state, pid, prone['id'], 'stood up')


def _move_token(state, pid, col, row, z=None):
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    if state.get('battleType') == 'adventure':
        return _adventure_move(state, participant, col, row, z)
    if not _holds_floor(state, pid):
        raise ValueError("It's not this participant's turn")
    blocking = next((s for s in _statuses_of(participant)
                      if s.get('kind') == 'condition' and s.get('apply') in _MOVEMENT_BLOCKING_CONDITIONS), None)
    if blocking:
        raise ValueError(f"{participant['name']} is {blocking['apply']} and can't move")
    incap = _incapacitating_status(participant)
    if incap:
        raise ValueError(f"{participant['name']} is {incap['apply']} and can't move")
    zeroed = zero_speed_condition(participant)
    if zeroed:
        # Unconditional, same as the two checks above -- a 0x speed
        # multiplier means "can't move at all" regardless of whether
        # `speeds` happens to be recorded (the budget check below is
        # skipped entirely without it, which used to let a Grappled/
        # Restrained participant with no speeds data move completely
        # unrestricted).
        raise ValueError(f"{participant['name']} is {zeroed} and can't move")

    # Movement budget -- skipped entirely for a participant with no `speeds`
    # recorded (a DM's freeform enemy, or anyone added before this existed),
    # same "missing means untracked" convention `speeds` itself documents.
    # Grid distance -> feet uses the simplified "diagonal costs the same as
    # straight" rule (Chebyshev distance x 5ft), not 5e's stricter 5/10ft
    # alternating-diagonal rule -- consistent with this board having no
    # other terrain-cost concept yet either.
    #
    # Deliberately doesn't ask (or care) WHICH movement type covers this
    # move -- the user's own call: that decision (is this walk-able terrain,
    # is this a burrow, ...) happens at the table, not in the app. The app
    # only needs to know whether the distance is possible under ANY of the
    # participant's own types, so the check is against whichever type has
    # the most left, and the single shared movementUsed counter (see
    # `speeds`' own comment) is what actually drops every type's own
    # remaining number together afterwards.
    current = state['board']['tokens'].get(pid)
    z0 = (current or {}).get('z', 0)
    z1 = z0 if z is None else z
    if current and (col, row, z1) == (current['col'], current['row'], z0):
        depth = f' ({-z1}ft underground)' if z1 < 0 else f' ({z1}ft up)' if z1 > 0 else ''
        raise ValueError(f"{participant['name']} is already there{depth} -- movement comes in 5ft steps")
    if z1 != z0:
        # Leaving the ground needs a way to fly (a flying speed goes as high as it likes, a hover-only creature stays within
        # 5ft); going below it needs a burrowing speed -- see conditions.py's altitude_limits. Coming back toward the ground
        # is always allowed.
        if z1 % 5:
            raise ValueError('Altitude must be a whole number of 5ft steps')
        low, high = altitude_limits(participant)
        if low is not None and z1 < low and z1 < z0:
            raise ValueError(f"{participant['name']} can't burrow (no burrowing speed)")
        if high is not None and z1 > high and z1 > z0:
            raise ValueError(f"{participant['name']} can't leave the ground (no flying speed)" if high == 0
                             else f"{participant['name']} can only hover {high}ft above the ground (no flying speed)")
    if z1 > 0 and _in_gravity_at(state, participant, col, row):
        if z1 > z0:
            raise ValueError(f"{participant['name']} can't fly inside the Gravity field")
        z0 = z1 = 0  # flying into it: it lands (the fall itself costs no movement)
    if current and z1 == 0 and not is_levitating(participant):
        # A flyer passes over the DM's blocked squares, a Levitate / hovering creature floats over them, and a burrower
        # goes under them -- only a move on the ground is stopped.
        wall = _blocked_cell_on_path(state, current['col'], current['row'], col, row, footprint_size(participant.get('size')))
        if wall:
            raise ValueError(f"{participant['name']} can't move through ({wall[0]}, {wall[1]}) -- that square is blocked")
    if participant.get('speeds'):
        distance_ft = _move_cost_ft(state, participant, current['col'], current['row'], col, row, z0, z1) if current else 0
        _, best_remaining = _movement_budget(participant, state)
        best_remaining = _fmt_ft(best_remaining)
        if distance_ft > best_remaining:
            raise ValueError(f"Not enough movement left ({best_remaining}ft remaining, this move needs {distance_ft}ft)")
        participant['movementUsed'] = participant.get('movementUsed', 0) + distance_ft

    state['started'] = True  # see _rebuild_turn_order -- acting on-turn means turn order is now live
    # Moving turns the token toward where it's heading (snapped to 45 degrees); rotate-token adjusts it after.
    previous = state['board']['tokens'].get(pid)
    facing = _facing_of(state, pid)
    if previous and (col, row) != (previous['col'], previous['row']):
        facing = (round(math.degrees(math.atan2(col - previous['col'], previous['row'] - row)) / 45) * 45) % 360
    state['board']['tokens'][pid] = {'col': col, 'row': row, 'facing': facing, 'z': z1}
    _wake_electric_sleepers(state)
    if state['turnOrder'] and state['turnOrder'][state['turnIndex']] == pid:
        _apply_weather_damage(state, pid)  # walked into Hail/Sandstorm on their own turn
    _queue_hazards(state, pid, 'enter')
    if previous and (col, row) != (previous['col'], previous['row']):
        _open_moved_away_window(state, pid, previous)
    _log_event(state, 'move', text=f"{participant['name']} moved to ({col}, {row})",
               actorId=pid, actorName=participant['name'], col=col, row=row)


def _adventure_move(state, participant, col, row, z=None):
    """An adventure (start_adventure): anyone walks anywhere at any time -- no turn, no movement limit, nothing logged. The
    map still counts: blocked squares stop a creature on the ground, and the token has to fit on the board."""
    pid = participant['id']
    _check_adventure_allows(state, participant, 'canMove')
    grid = state['board'].get('grid') or {}
    n = footprint_size(participant.get('size'))
    if not all(0 <= c < (grid.get('cols') or 0) and 0 <= r < (grid.get('rows') or 0) for c, r in footprint_cells(col, row, n)):
        raise ValueError(f"{participant['name']} doesn't fit there")
    current = state['board']['tokens'].get(pid)
    z1 = (current or {}).get('z', 0) if z is None else z
    if current and z1 == 0 and not is_levitating(participant):
        wall = _blocked_cell_on_path(state, current['col'], current['row'], col, row, n)
        if wall:
            raise ValueError(f"{participant['name']} can't move through ({wall[0]}, {wall[1]}) -- that square is blocked")
    facing = _facing_of(state, pid)
    if current and (col, row) != (current['col'], current['row']):
        facing = (round(math.degrees(math.atan2(col - current['col'], current['row'] - row)) / 45) * 45) % 360
    state['board']['tokens'][pid] = {'col': col, 'row': row, 'facing': facing, 'z': z1}


def _clear_token_position(state, pid):
    state['board']['tokens'].pop(pid, None)


def _confirm_placement(state, pid, col, row, facing=None, z=None):
    """The per-player placement step (see combat-wip.js's placement screen):
    like set-token-position (unrestricted, not turn-gated -- this happens
    before battle even starts), but also marks the participant placed so
    that player's client knows to move on once every participant they own
    has one. Two participants can't end up on the same cell -- rejected
    here as the authoritative check; the placement screen also greys out
    an occupied-or-currently-hovered cell client-side so this should be
    a rare race rather than the normal path to seeing this error."""
    participant = state['participants'].get(pid)
    if not participant:
        raise ValueError('Unknown participant: ' + pid)
    _check_adventure_allows(state, participant, 'canJoin')
    for other_id, pos in state['board']['tokens'].items():
        if other_id != pid and pos['col'] == col and pos['row'] == row:
            raise ValueError('That square is already taken')
    if z is None:
        z = _altitude_of(state, pid)
    elif z != _altitude_of(state, pid):
        # Released in the air (the user's call, 2026-10-15): only as high as it can go -- a flyer anywhere, a hoverer
        # 5ft -- never below the ground, never inside a Gravity field.
        _, high = altitude_limits(participant)
        if z < 0 or z % 5:
            raise ValueError('It can be released on the ground or in the air, in 5ft steps')
        if high is not None and z > high:
            raise ValueError(f"{participant['name']} can't be up there" + (' (no flying speed)' if high == 0 else f' -- it can only hover {high}ft up'))
        if z and _in_gravity_at(state, participant, col, row):
            raise ValueError("Nothing can fly inside the Gravity field -- release it on the ground")
    if not z and not is_levitating(participant) and any(_map_marks(state).get(f'{c},{r}') == 'blocked'
                                                        for c, r in footprint_cells(col, row, footprint_size(participant.get('size')))):
        raise ValueError("That square is blocked -- pick another one")
    facing = _facing_of(state, pid) if facing is None else (round(facing / 45) * 45) % 360
    state['board']['tokens'][pid] = {'col': col, 'row': row, 'facing': facing, 'z': z}
    participant['placed'] = True
    _log_event(state, 'placement', text=f"{participant['name']} placed at ({col}, {row})" + (f", {z}ft up" if z > 0 else ''),
               actorId=pid, actorName=participant['name'], col=col, row=row)
