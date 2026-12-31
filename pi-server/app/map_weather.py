"""The weather drawn on the adventure and battle maps: rings where the rain lands, and a glimpse of lightning (the user's
ask, 2026-12-31). This decides what the weather on the map is and when it flashes, so every screen shows the same;
js/utils/map-weather.js draws it on the players' maps and the board screen.

What counts, the first that says something: weather a move, an ability or the DM set in the battle; in a battle, the
weather picked in Map setup; the world clock's. (Weather over a part of the map is the browser's: it has the squares.)

Lightning: while the lights' lightning scene is on, the map flashes as a light does (lights.on_strike), whatever the
weather. With no such scene and a thunderstorm on a map that's up, it flashes by itself with the same waits.

The DM console's switch 'Weather on the map' (dm_state 'map-weather'): off, nothing is drawn -- a cave, indoors.
"""
import json
import logging
import random
import threading
import time
from datetime import datetime, timezone

from . import db, lights, live

_KEY = 'map-weather'
_log = logging.getLogger('uvicorn.error.map-weather')

_wake = threading.Condition()
_on = True
_clock_weather = None    # the world clock's
_setup_weather = None    # Map setup's: None / 'world' = the world clock's
_session = {}            # what's needed of the running session: {up, battle, weather (its name, or None)}
_weather = None          # on the map now: 'rain' | 'storm' | None
_storm_since = None      # when the map's own lightning began (monotonic), or None


def weather_now(on, clock, setup, session):
    """'rain', 'storm' or None."""
    if not on or not session.get('up'):
        return None
    world = setup if session.get('battle') and setup not in (None, '', 'world') else clock
    world = world if world in ('rain', 'storm') else None
    name = (session.get('weather') or '').lower()
    if not name:
        return world
    if 'thunder' in name or ('storm' in name and not any(w in name for w in ('sand', 'hail', 'snow'))):
        return 'storm'
    if 'rain' in name:
        return 'storm' if world == 'storm' else 'rain'  # Rain Dance in a thunderstorm: it still thunders
    return None  # sun, sand, hail...: instead of the rain


def _session_part(state):
    return {'up': bool(state.get('active') and state.get('board')), 'battle': state.get('battleType') != 'adventure',
            'weather': (state.get('weather') or {}).get('name')}


def _update(**changed):
    """Something the weather depends on changed: works it out again, and tells the screens when it's different."""
    global _weather, _storm_since
    with _wake:
        before = (_on, _weather)
        globals().update(changed)
        _weather = weather_now(_on, _clock_weather, _setup_weather, _session)
        if (_weather == 'storm') != (_storm_since is not None):
            _storm_since = time.monotonic() if _weather == 'storm' else None
            _wake.notify()
        if (_on, _weather) != before:
            live.publish({'type': 'map-weather', **status()})


def session_changed(state):
    _update(_session=_session_part(state))


def clock_changed(clock):
    _update(_clock_weather=(clock or {}).get('weather'))


def setup_changed(setup):
    _update(_setup_weather=((setup or {}).get('map') or {}).get('weather'))


def status():
    return {'on': _on, 'weather': _weather}


def switch(on):
    """The DM console's switch, kept over a restart. Returns status()."""
    conn = db.connect()
    try:
        conn.execute('INSERT OR REPLACE INTO dm_state (key, json, updated_at) VALUES (?, ?, ?)',
                     (_KEY, json.dumps({'on': bool(on)}), datetime.now(timezone.utc).isoformat()))
        conn.commit()
    finally:
        conn.close()
    _update(_on=bool(on))
    return status()


def _flash(flashes):
    if _on and _session.get('up'):
        live.publish({'type': 'map-lightning', 'flashes': flashes, 'every': round(2 * lights.LIGHTNING_GAP * 1000)})


def _work():
    """The map's own lightning, while there's a thunderstorm on it."""
    since, late, next_strike = None, 0, 0.0
    while True:
        with _wake:
            if _storm_since != since:
                since, late = _storm_since, 0
                next_strike = (since or 0) + lights.LIGHTNING['first']
            if since is None:
                _wake.wait()
                continue
            wait = next_strike - time.monotonic()
            if wait > 0:
                _wake.wait(wait)
                continue
        if not lights.striking():  # (else the lights decide when)
            _flash(random.randint(*lights.LIGHTNING['flashes']))
        wait, late = lights.strike_wait(time.monotonic() - since, late)
        next_strike = time.monotonic() + wait


def start():
    """Called once as the server starts (main.py)."""
    conn = db.connect()
    try:
        def read(sql, *args):
            row = conn.execute(sql, args).fetchone()
            return (json.loads(row[0]) if row and row[0] else None) or {}
        state = 'SELECT json FROM dm_state WHERE key = ?'
        _update(_on=read(state, _KEY).get('on') is not False,
                _clock_weather=read(state, 'world-clock').get('weather'),
                _setup_weather=(read(state, 'battle-setup').get('map') or {}).get('weather'),
                _session=_session_part(read('SELECT json FROM combat_session WHERE id = 1')))
    except Exception:  # noqa: BLE001 -- only decoration: never in the way of the server starting
        _log.exception('The weather on the map could not be read')
    finally:
        conn.close()
    lights.on_strike = _flash
    threading.Thread(target=_work, name='map-weather', daemon=True).start()
