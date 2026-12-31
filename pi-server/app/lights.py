"""The room's Hue lights, set to match the game through Homey Pro's MQTT Server app (the user's ask, 2026-12-29).

set_scene(name) is all the rest of the app needs: it only hands the scene to a worker thread and returns at once, so the
app never waits for Homey. One MQTT connection is kept open and reconnects by itself; while Homey can't be reached a
scene is refused with the reason, logged, and everything else carries on.

The address, the login and the lights' device ids are never in the code (the repo is public): they're read from
~/.config/pokedex-lights.env (chmod 600; another place: env LIGHTS_ENV_FILE), or from the environment, which wins:

    HOMEY_MQTT_HOST=...            Homey's address
    HOMEY_MQTT_PORT=1883
    HOMEY_MQTT_USERNAME=...
    HOMEY_MQTT_PASSWORD=...
    HOMEY_LIGHT_IDS=id1,id2,...    one or more lights, in the order they hang
    LIGHTS_LIGHTNING=1             0: the lightning scene is only its colour, nothing flashes

Without them the lights are simply off: no connection, and no button in the DM console. To try the scenes out:
scripts/test_lights.py.
"""
import json
import logging
import os
import random
import re
import threading
import time
from datetime import datetime, timezone

from . import db

# ---------------------------------------------------------------------------
# The scenes. A new scene is one new line: it gets its button in the DM console by itself.
# While they're being tried out they can also be changed in the DM console (💡 Lights -> ✎ Edit scenes, js/dm/lights-editor.js):
# what's saved there (dm_state 'light-scenes') is used INSTEAD of this table. To take the editor away again: the saved
# values written in here, then the parts marked EDITOR (here, main.py, api.js, lights.js) and lights-editor.js go.
#   label                                the button's text
#   dim                                  brightness, 0-1
#   hue + saturation                     a colour. hue goes round the colour circle: 0 red, 0.08 orange, 0.17 yellow,
#                                        0.33 green, 0.5 cyan, 0.67 blue, 0.78 purple, 0.9 pink, 1 red again.
#   temperature                          instead of a colour: white, 0 cold - 1 warm
#   effect                               'lightning': lightning strikes (below) on top of the scene's own light
# ---------------------------------------------------------------------------
SCENES = {
    'normal':  {'label': '💡 Normal',    'dim': 0.60, 'temperature': 0.80},
    'kamp':    {'label': '⚔️ Battle',    'dim': 0.90, 'hue': 0.00, 'saturation': 1.00},
    'hule':    {'label': '🕳️ Cave',      'dim': 0.20, 'hue': 0.70, 'saturation': 1.00},
    'magi':    {'label': '✨ Magic',     'dim': 0.50, 'hue': 0.78, 'saturation': 0.90},
    'skog':    {'label': '🌲 Forest',    'dim': 0.40, 'hue': 0.33, 'saturation': 0.90},
    'taverna': {'label': '🍺 Tavern',    'dim': 0.50, 'hue': 0.08, 'saturation': 0.90},
    'lyn':     {'label': '⚡ Lightning', 'dim': 0.25, 'hue': 0.63, 'saturation': 0.90, 'effect': 'lightning'},
}
# A strike: ONE of the lights (never the same twice in a row) flashes pale yellow 2-3 times and goes back to the scene's own
# light; the others don't change. The first comes `first` seconds after the scene is set, then one every 20 seconds for the
# first 2 minutes and every 40 for the next 5; from there on the waits are 1, 2, 3... minutes, until another scene is set: a
# good start that doesn't get annoying (the user's call, 2026-12-29). `waits`: (until this many seconds in, seconds between
# two strikes); `grow`: after those, how much longer each wait is than the one before.
LIGHTNING = {'first': 2, 'waits': ((2 * 60, 20), (7 * 60, 40)), 'grow': 60, 'flashes': (2, 3), 'dim': 1.0, 'dark': 0.01,
             'hue': 0.15, 'saturation': 0.35}
on_strike = None  # called with the number of flashes as a light flashes: the maps flash with it (map_weather.py)
STRIKE_RETRY = 10  # seconds until a strike that Homey wasn't there for is tried again

# Seconds between two commands. A Hue bridge takes about 10 a second for all its lights together.
COMMAND_GAP = 0.10
LIGHTNING_GAP = 0.30
CONNECT_TIMEOUT = 5
KEEPALIVE = 30

ENV_FILE = os.path.expanduser(os.environ.get('LIGHTS_ENV_FILE', '~/.config/pokedex-lights.env'))
_log = logging.getLogger('uvicorn.error.lights')  # (uvicorn's own log: journalctl -u pokedex)


def read_config():
    """{host, port, username, password, ids, lightning} from the env file and the environment."""
    values = {}
    key = None
    try:
        with open(ENV_FILE, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    key, value = line.split('=', 1)
                    value = value.strip()
                    if len(value) > 1 and value[0] == value[-1] and value[0] in '"\'':
                        value = value[1:-1]
                    key = key.strip()
                    values[key] = value
                elif key == 'HOMEY_LIGHT_IDS' and re.fullmatch(r'[0-9A-Fa-f, -]+', line):
                    values[key] += line  # a long line that got broken in two when it was pasted in
    except FileNotFoundError:
        pass
    except (OSError, UnicodeDecodeError) as e:
        _log.warning('Lights: could not read %s: %s', ENV_FILE, e)

    def get(key, default=''):
        return os.environ.get(key, values.get(key, default))
    try:
        port = int(get('HOMEY_MQTT_PORT') or 1883)
    except ValueError:
        _log.warning('Lights: HOMEY_MQTT_PORT is not a number -- using 1883')
        port = 1883
    return {
        'host': get('HOMEY_MQTT_HOST').strip(), 'port': port,
        'username': get('HOMEY_MQTT_USERNAME'), 'password': get('HOMEY_MQTT_PASSWORD'),
        'ids': [i.strip() for i in get('HOMEY_LIGHT_IDS').split(',') if i.strip()],
        'lightning': get('LIGHTS_LIGHTNING', '1').strip().lower() not in ('0', 'false', 'no', 'off'),
    }


_ID_RE = re.compile(r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', re.I)


def id_problem(ids):
    """What's wrong with the lights' ids in the env file, in words -- None when they all look like Homey's."""
    bad = [n for n, i in enumerate(ids, 1) if not _ID_RE.fullmatch(i)]
    return f"Light {', '.join(map(str, bad))} of {len(ids)} has an id that doesn't look right in the Pi's lights file." if bad else None


# -- the on/off switch in the DM console ------------------------------------

_SWITCH_KEY = 'lights-switch'


def _load_on():
    if not os.path.exists(db.DB_PATH):
        return True
    conn = db.connect()
    try:
        row = conn.execute('SELECT json FROM dm_state WHERE key = ?', (_SWITCH_KEY,)).fetchone()
        return not row or json.loads(row[0]) is not False
    except Exception as e:  # noqa: BLE001
        _log.warning('Lights: the on/off switch could not be read: %s', e)
        return True
    finally:
        conn.close()


def switch(on):
    """Off: the app sends the lights nothing at all until it's on again (they stay as they are). Kept over a restart.
    Returns status()."""
    conn = db.connect()
    try:
        conn.execute('INSERT OR REPLACE INTO dm_state (key, json, updated_at) VALUES (?, ?, ?)',
                     (_SWITCH_KEY, json.dumps(bool(on)), datetime.now(timezone.utc).isoformat()))
        conn.commit()
    finally:
        conn.close()
    if _lights:
        _lights.switch(bool(on))
    return status()


# -- EDITOR: the scenes changed in the DM console ---------------------------

_STATE_KEY = 'light-scenes'


def _table_scenes():
    return [{'name': n, **s} for n, s in SCENES.items()]


def load_scenes():
    """[{name, label, ...}]: the ones saved in the DM console, or the table above."""
    if os.path.exists(db.DB_PATH):
        conn = db.connect()
        try:
            row = conn.execute('SELECT json FROM dm_state WHERE key = ?', (_STATE_KEY,)).fetchone()
            if row and row[0]:
                return clean_scenes(json.loads(row[0]))
        except Exception as e:  # noqa: BLE001 -- a broken record: the table's
            _log.warning('Lights: the saved scenes could not be read (%s) -- using the ones in lights.py', e)
        finally:
            conn.close()
    return _table_scenes()


def _unit(scene, key):
    value = scene.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1:
        raise ValueError(f'{key} must be a number from 0 to 1')
    return round(float(value), 3)


def clean_scene(scene):
    """A fixed scene's light: {dim, temperature} or {dim, hue, saturation}. ValueError when it isn't one."""
    if not isinstance(scene, dict):
        raise ValueError('Not a light scene')
    keys = ('dim', 'temperature') if 'temperature' in scene else ('dim', 'hue', 'saturation')
    return {k: _unit(scene, k) for k in keys}


def clean_scenes(scenes):
    if not isinstance(scenes, list) or len(scenes) > 60:
        raise ValueError('Not a list of light scenes')
    own = next(s for s in SCENES.values() if s.get('effect') == 'lightning')
    out, names = [], set()
    for s in scenes:
        label = str((s or {}).get('label') or '').strip()[:40]
        if not label:
            raise ValueError('A scene needs a name')
        # The name set_scene knows it by: kept for good once it has one, made from the label for a new scene
        name = str(s.get('name') or '') or re.sub(r'[^\w]+', '-', label.lower()).strip('-_') or 'scene'
        base, n = name, 2
        while name in names:
            name, n = f'{base}-{n}', n + 1
        names.add(name)
        storm = s.get('effect') == 'lightning'
        # (a lightning scene saved before it had a light of its own gets the table's)
        # `other`: the colour a white scene had, or the white of a coloured one -- not shown, kept for the editor's switch
        other = {k: v for k, v in clean_scene({'dim': 0, **s['other']}).items() if k != 'dim'} if isinstance(s.get('other'), dict) else None
        out.append({'name': name, 'label': label, **clean_scene(own if storm and 'dim' not in s else s),
                    **({'other': other} if other else {}),
                    **({'effect': 'lightning'} if storm else {})})
    if not out:
        raise ValueError('Keep at least one scene')
    return out


def save_scenes(scenes):
    """The DM console's scenes from here on -- None: back to the table above. Returns status()."""
    scenes = None if scenes is None else clean_scenes(scenes)
    conn = db.connect()
    try:
        if scenes is None:
            conn.execute('DELETE FROM dm_state WHERE key = ?', (_STATE_KEY,))
        else:
            conn.execute('INSERT OR REPLACE INTO dm_state (key, json, updated_at) VALUES (?, ?, ?)',
                         (_STATE_KEY, json.dumps(scenes, ensure_ascii=False), datetime.now(timezone.utc).isoformat()))
        conn.commit()
    finally:
        conn.close()
    if _lights:
        _lights.scenes = scenes or _table_scenes()
    return status()


def preview(scene):
    """Shows a scene that isn't saved, while it's being adjusted: only what's different from now is sent. As set_scene."""
    return _lights.preview(clean_scene(scene)) if _lights else "The lights aren't set up on the Pi."

# -- (EDITOR ends) -----------------------------------------------------------


def scene_commands(scene):
    """[(capability, value)] of a scene's own light, in the order they're sent."""
    if 'temperature' in scene:
        light = [('light_mode', 'temperature'), ('light_temperature', scene['temperature'])]
    else:
        light = [('light_mode', 'color'), ('light_hue', scene['hue']), ('light_saturation', scene['saturation'])]
    return [('onoff', True), *light, ('dim', scene['dim'])]


def strike_wait(since, late):
    """(seconds until the next strike, late) -- `since`: seconds since the storm began; `late`: strikes since the growing
    waits began."""
    wait = next((w for until, w in LIGHTNING['waits'] if since < until), None)
    return (wait, late) if wait is not None else (LIGHTNING['grow'] * (late + 1), late + 1)


class Lights:
    def __init__(self, config, scenes=None, on=True):
        self.config = config
        self.on = on               # the DM console's switch
        self.scenes = scenes or _table_scenes()
        self.scene = None          # the name of the scene asked for last
        self._sent = {}            # {(light, capability): value} sent last -- a preview only sends what's different
        self.reason = None         # why there's no connection, in words
        self._client = None
        self._wanted = None        # (scene, preview) the worker takes next; a newer one replaces it
        self._wake = threading.Condition()
        self._storm = None         # the lightning scene that's on now
        self._storm_start = 0.0    # when it was set, when the next strike comes, and the light that had the last
        self._next_strike = 0.0
        self._late = 0             # strikes since the growing waits began
        self._struck = None
        self._last_sent = 0.0      # when the last command went out, and the soonest the next one may
        self._next_send = 0.0

    # -- the connection ------------------------------------------------------

    def start(self):
        """Connects in the background. False when the lights aren't set up here."""
        c = self.config
        if not c['host'] or not c['ids']:
            self.reason = "The lights aren't set up on the Pi."
            return False
        try:
            import paho.mqtt.client as mqtt
        except ImportError:
            self.reason = "The lights can't be used yet: the paho-mqtt package is missing on the Pi."
            _log.warning('Lights: %s', self.reason)
            return False
        problem = id_problem(c['ids'])
        if problem:
            _log.warning('Lights: %s', problem)
        self.reason = "Homey hasn't answered yet."
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
        if c['username']:
            client.username_pw_set(c['username'], c['password'])
        client.connect_timeout = CONNECT_TIMEOUT
        client.reconnect_delay_set(min_delay=1, max_delay=60)
        client.on_connect = self._on_connect
        client.on_connect_fail = lambda *_: self._down("Homey can't be reached.")
        client.on_disconnect = self._on_disconnect
        self._client = client
        try:
            client.connect_async(c['host'], c['port'], keepalive=KEEPALIVE)
        except ValueError as e:
            self.reason = f"Homey's address isn't right: {e}"
            _log.warning('Lights: %s', self.reason)
            self._client = None
            return False
        client.loop_start()
        threading.Thread(target=self._work, name='lights', daemon=True).start()
        return True

    def _on_connect(self, _client, _userdata, _flags, code, _properties):
        if code.is_failure:
            self._down(f'Homey refused the connection: {code}.')
            return
        self.reason = None
        self._sent.clear()  # (they may have been changed meanwhile)
        _log.info('Lights: connected to Homey')

    def _on_disconnect(self, *_):
        if self.reason is None:  # (a refused login is closed too -- its own reason stays)
            self._down('Lost the connection to Homey.')

    def _down(self, reason):
        if self.reason != reason:  # (tried again up to once a minute: said once, not every time)
            _log.warning('Lights: %s Trying again in the background.', reason)
        self.reason = reason

    @property
    def set_up(self):
        return self._client is not None

    @property
    def connected(self):
        return bool(self._client and self._client.is_connected())

    # -- scenes --------------------------------------------------------------

    def set_scene(self, name):
        """Asks for a scene by its name; it's sent in the background. Raises ValueError for one that doesn't exist. Returns
        None, or why the lights didn't change."""
        scene = next((s for s in self.scenes if s['name'] == name), None)
        if not scene:
            raise ValueError(f'Unknown light scene: {name}')
        if not self.on:
            return 'The lights are switched off here.'
        if not self.connected:
            reason = self.reason or "Homey can't be reached."
            _log.warning('Lights: scene %s not set -- %s', name, reason)
            return reason
        with self._wake:
            self.scene = name
            self._wanted = (scene, False)
            self._wake.notify()
        return None

    def switch(self, on):
        with self._wake:
            if on and not self.on:
                self._sent.clear()  # (they may have been changed meanwhile)
            self.on = on
            if not on:
                self.scene = None
                self._wanted = (None, False)  # what's being sent is finished (never left half done), then nothing more
                self._wake.notify()

    def preview(self, scene):
        if not self.on:
            return None  # the editor works all the same, without the lights following
        if not self.connected:
            return self.reason or "Homey can't be reached."
        with self._wake:
            self.scene = None
            self._wanted = (scene, True)
            self._wake.notify()
        return None

    def _work(self):
        while True:
            with self._wake:
                while self._wanted is None:
                    wait = self._next_strike - time.monotonic() if self._storm else None
                    if wait is not None and wait <= 0:
                        break
                    self._wake.wait(wait)
                wanted, self._wanted = self._wanted, None
            try:
                if wanted:
                    scene, only_changes = wanted
                    self._storm = None
                    if scene is None:  # switched off
                        continue
                    self._show(scene, only_changes)
                    if 'effect' in scene and self.config['lightning']:
                        self._storm = scene
                        self._storm_start = time.monotonic()
                        self._late = 0
                        self._next_strike = self._storm_start + LIGHTNING['first']
                    continue
                now = time.monotonic()
                if self.connected and self._strike():
                    wait, self._late = strike_wait(now - self._storm_start, self._late)
                    self._next_strike = now + wait
                else:
                    self._next_strike = time.monotonic() + STRIKE_RETRY
            except Exception:  # noqa: BLE001 -- the lights must never take anything else down
                _log.exception('Lights: a scene failed: %s', wanted or self._storm)
                self._storm = None

    def _show(self, scene, only_changes=False):
        # One thing at a time across all the lights, so they change together rather than one after the other. A colour's hue
        # and saturation go to a light right after each other: Homey seems to need both to work the colour out (one light
        # got stuck with neither, 2026-12-29).
        commands = scene_commands(scene)
        colour = [c for c in commands if c[0] in ('light_hue', 'light_saturation')]
        steps = [colour if c[0] == 'light_hue' else [c] for c in commands if c[0] != 'light_saturation']
        return all(self._send(light, capability, value)
                   for step in steps for light in self.config['ids'] for capability, value in step
                   if not (only_changes and self._sent.get((light, capability)) == value))

    def _strike(self):
        ids = self.config['ids']
        light = self._struck = random.choice([i for i in ids if i != self._struck] or ids)
        flashes = random.randint(*LIGHTNING['flashes'])
        flash = [('dim', LIGHTNING['dim']), ('dim', LIGHTNING['dark'])]
        mode = [] if self._sent.get((light, 'light_mode')) == 'color' else [('light_mode', 'color')]
        def send(commands):
            return all(self._send(light, capability, value, LIGHTNING_GAP) for capability, value in commands)
        if not send([*mode, ('light_hue', LIGHTNING['hue']), ('light_saturation', LIGHTNING['saturation']), flash[0]]):
            return False
        if on_strike:
            on_strike(flashes)
        return (send([flash[1], *flash * (flashes - 1)])
                and self._show(self._storm, only_changes=True))  # (what's different now is that one light)

    def _newer(self):
        return self._wanted is not None and self._wanted[0] is not None

    def _send(self, light, capability, value, gap=COMMAND_GAP):
        """One command, no sooner than `gap` after the one before. False: stop here (a newer scene is waiting, or the
        connection is gone)."""
        with self._wake:
            while (wait := max(self._next_send, self._last_sent + gap) - time.monotonic()) > 0 and not self._newer():
                self._wake.wait(wait)
            if self._newer():
                return False
        if not self.connected:
            _log.warning('Lights: stopped halfway -- %s', self.reason or 'no connection to Homey')
            return False
        # qos 0: a command that doesn't get through is dropped, never delivered late on top of a newer scene
        self._client.publish(f'homey/devices/{light}/capabilities/{capability}', json.dumps(value), qos=0, retain=False)
        if capability == 'light_mode' and self._sent.get((light, capability)) != value:
            for other in ('light_hue', 'light_saturation', 'light_temperature'):  # its colour starts over in the other mode
                self._sent.pop((light, other), None)
        self._sent[(light, capability)] = value
        self._last_sent = time.monotonic()
        self._next_send = self._last_sent + gap
        return True

    def status(self):
        """For the DM console: {setUp, on (the switch), connected, reason, lights (how many), problem (with their ids), scene, scenes:
        [{name, label, color, ...}]}."""
        return {
            'setUp': self.set_up, 'on': self.on, 'connected': self.connected, 'reason': None if self.connected else self.reason, 'scene': self.scene,
            'lights': len(self.config['ids']), 'problem': id_problem(self.config['ids']),
            'scenes': [{**s, 'color': _swatch(s)} for s in self.scenes],
        }


def _swatch(scene):
    """The scene's colour on its button (css)."""
    if 'hue' in scene:
        return f"hsl({round(scene['hue'] * 360)} {round(scene['saturation'] * 100)}% 55%)"
    return '#ffd9a0' if scene.get('temperature', 0) >= 0.5 else '#dfeaff'


_lights = None


def start():
    """Called once as the server starts (main.py)."""
    global _lights
    _lights = Lights(read_config(), load_scenes(), _load_on())
    _lights.start()


def set_scene(name):
    """Sets the room's lights to one of the scenes. Never waits and never fails because of Homey: returns None, or why the lights
    didn't change. ValueError only for a scene that doesn't exist."""
    return _lights.set_scene(name) if _lights else "The lights aren't set up on the Pi."


def striking():
    """Whether the lights are flashing with lightning now and then (the lightning scene is on)."""
    return bool(_lights and _lights.on and _lights.connected and _lights._storm)


def status():
    return _lights.status() if _lights else {'setUp': False, 'on': True, 'connected': False, 'reason': None, 'scene': None, 'scenes': []}
