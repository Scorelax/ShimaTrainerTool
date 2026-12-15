#!/usr/bin/env python3
"""Push the trainers and their active party to a PhoneBox panel (the "dnd-party" push key), for
phonebox/trainer-widget.html. A first test: run it by hand on the Pi (no cron yet). See phonebox/README.md.

  push_party.py                 read the database and push once
  push_party.py --dry-run       print the payload, send nothing
  push_party.py --fingerprint   print the SHA-256 of the certificate PB_URL presents (to pin it, see README)

Standard library only. The database is opened read-only. Pictures and videos go as addresses on the Pi (PI_URL),
never as data: the same picture the app shows (pi-server/app/media.py, which is standard library only too, is
borrowed for that so the rules can't drift apart).

PhoneBox's certificate is self-signed, so it is pinned by its SHA-256: the connection is closed before the key or
any data is sent if the certificate isn't the pinned one. The settings (PB_URL, PB_TOKEN, PB_FINGERPRINT, PI_URL)
come from an env file outside the repository, readable by its owner only (chmod 600).
"""
import argparse
import datetime
import hashlib
import http.client
import json
import os
import pathlib
import socket
import sqlite3
import ssl
import stat
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
PI_SERVER = os.path.normpath(os.path.join(HERE, '..', 'pi-server'))
sys.path.insert(0, PI_SERVER)
from app import media  # noqa: E402  (the app's picture rules; standard library only)

DEFAULT_CONFIG = os.path.join(os.path.expanduser('~'), '.config', 'phonebox-party.env')
DEFAULT_DB = os.path.join(PI_SERVER, 'data', 'pokedex.db')  # what the pokedex service uses (pi-server/app/db.py)
PUSH_KEY = 'dnd-party'
TIMEOUT = 5          # seconds, for connecting and for the answer
MAX_BYTES = 64 * 1024  # PhoneBox refuses a pushed value bigger than this
PARTY_SLOTS = range(1, 7)  # partySlot 1-6 = in the active party (as the DM console's party view reads it)


def log(msg):
    """One short line on stderr (never the key)."""
    stamp = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    print(f'{stamp} push_party: {msg}', file=sys.stderr)


# ---------------------------------------------------------------- settings
def load_env(path):
    """KEY=value lines (# comments, quotes around a value removed). Refused if others than the owner can read it."""
    st = os.stat(path)
    if os.name == 'posix' and st.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        sys.exit(f'{path} can be read by other users: run  chmod 600 {path}  first (it holds the webhook key)')
    cfg = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in '"\'':
                    v = v[1:-1]
                cfg[k.strip()] = v
    return cfg


def pb_target(cfg):
    u = urllib.parse.urlparse(cfg.get('PB_URL', '').strip().rstrip('/'))
    if u.scheme != 'https' or not u.hostname:
        sys.exit('PB_URL must look like https://<pc-address>:8766')
    return u.hostname, u.port or 8766


def pi_base(cfg):
    base = cfg.get('PI_URL', '').strip().rstrip('/')
    if not base.startswith(('http://', 'https://')):
        sys.exit('PI_URL must look like https://scorelaxpi.<tailnet>.ts.net')
    return base


# ---------------------------------------------------------------- the data
def _int(v):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return None


def _url(base, path):
    """An address the tablet can load: the Pi's address + the app's own path (or None when there is none)."""
    path = str(path or '').strip()
    if not path:
        return None
    if path.startswith(('http://', 'https://')):
        return path
    return base + '/' + path.lstrip('/')


def collect(db_path, base):
    """{"trainers": [{id, name, level, image, pokemon: [{name, species, level, types, media}]}], "at"} -- only the
    fields the widget shows (a trainer's object also holds a PIN code: it is never read out)."""
    conn = sqlite3.connect(pathlib.Path(db_path).absolute().as_uri() + '?mode=ro', uri=True, timeout=TIMEOUT)
    try:
        trainers = []
        for tid, name, raw in conn.execute('SELECT id, name, json FROM trainers ORDER BY id'):
            t = json.loads(raw or '{}')
            tname = t.get('name') or name or ''
            party = []
            for species, praw in conn.execute('SELECT name, json FROM owned_pokemon WHERE lower(trainer) = ?',
                                              (str(tname).lower(),)):
                p = json.loads(praw or '{}')
                slot = _int(p.get('partySlot'))
                if slot not in PARTY_SLOTS:
                    continue
                species = p.get('name') or species or ''
                nickname = str(p.get('nickname') or '').strip()
                types = p.get('types') or {}
                party.append((slot, {
                    'name': nickname or species,
                    # the species underneath, when the nickname is something else
                    'species': species if nickname and nickname.lower() != species.lower() else None,
                    'level': _int(p.get('level')),
                    'types': [x for x in (types.get('primary'), types.get('secondary')) if x],
                    # the animated sprite (.mp4), else the species picture -- shiny ones their shiny one
                    'media': _url(base, media.pokemon_image_url(species, p.get('dexNumber'), shiny=bool(p.get('shiny')))),
                }))
            trainers.append({
                'id': tid,
                'name': tname,
                'level': _int(t.get('level')),
                'image': _url(base, media.trainer_image_url(tname, t.get('image'))),
                'pokemon': [mon for _, mon in sorted(party, key=lambda x: x[0])],
            })
        return {'trainers': trainers, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')}
    finally:
        conn.close()


# ---------------------------------------------------------------- PhoneBox (pinned TLS, webhook key)
class PinError(Exception):
    pass


def _tls():
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE  # self-signed: the identity comes from the pinned fingerprint instead
    return ctx


def peer_fingerprint(host, port):
    with socket.create_connection((host, port), timeout=TIMEOUT) as raw:
        with _tls().wrap_socket(raw, server_hostname=host) as s:
            return hashlib.sha256(s.getpeercert(binary_form=True)).hexdigest()


class Pinned(http.client.HTTPSConnection):
    """An HTTPS connection that sends nothing unless the certificate has the pinned SHA-256."""

    def __init__(self, host, port, pin):
        super().__init__(host, port, timeout=TIMEOUT, context=_tls())
        self.pin = pin

    def connect(self):
        super().connect()  # the TLS handshake only: nothing of ours has been sent yet
        got = hashlib.sha256(self.sock.getpeercert(binary_form=True)).hexdigest()
        if not self.pin or got != self.pin:
            self.close()
            raise PinError('the PhoneBox certificate does not match PB_FINGERPRINT: nothing was sent')


def push(cfg, payload):
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(body) > MAX_BYTES:
        raise RuntimeError(f'the payload is {len(body)} bytes, PhoneBox takes at most {MAX_BYTES}')
    host, port = pb_target(cfg)
    pin = cfg.get('PB_FINGERPRINT', '').replace(':', '').replace(' ', '').lower()
    c = Pinned(host, port, pin)
    try:
        c.request('POST', '/api/push/' + urllib.parse.quote(PUSH_KEY, safe=''), body=body,
                  headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.get('PB_TOKEN', '')})
        r = c.getresponse()
        r.read()
        if r.status >= 300:
            raise RuntimeError(f'PhoneBox answered HTTP {r.status}')
    finally:
        c.close()
    return len(body)


def main():
    ap = argparse.ArgumentParser(description='Push the trainers and their active party to PhoneBox (key dnd-party).')
    ap.add_argument('--config', default=DEFAULT_CONFIG, help=f'the env file (default {DEFAULT_CONFIG})')
    ap.add_argument('--dry-run', action='store_true', help='print the payload, send nothing')
    ap.add_argument('--fingerprint', action='store_true', help='print the SHA-256 of the certificate PB_URL presents')
    a = ap.parse_args()
    try:
        cfg = load_env(a.config)
    except OSError as ex:
        sys.exit(f'cannot read {a.config}: {ex.strerror}')

    if a.fingerprint:
        try:
            print(peer_fingerprint(*pb_target(cfg)))
        except OSError as ex:
            sys.exit(f'PhoneBox at PB_URL does not answer ({type(ex).__name__}): is the PC on, with Wi-Fi on in PhoneBox?')
        return

    db_path = cfg.get('DB_PATH') or DEFAULT_DB
    try:
        payload = collect(db_path, pi_base(cfg))
    except (sqlite3.Error, ValueError) as ex:
        sys.exit(f'cannot read the database {db_path}: {ex}')
    if a.dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=1))
        return

    missing = [k for k in ('PB_URL', 'PB_TOKEN', 'PB_FINGERPRINT') if not cfg.get(k)]
    if missing:
        sys.exit('missing in the env file: ' + ', '.join(missing))
    try:
        size = push(cfg, payload)
    except PinError as ex:
        log(str(ex))
        sys.exit(2)
    except (OSError, http.client.HTTPException) as ex:
        # the PC is off, asleep or not on the network: nothing to do, try again later
        log(f'PhoneBox does not answer ({type(ex).__name__}), nothing sent')
        return
    except RuntimeError as ex:
        log(str(ex))
        sys.exit(1)
    n = sum(len(t['pokemon']) for t in payload['trainers'])
    log(f'pushed {len(payload["trainers"])} trainers, {n} Pokémon ({size} bytes)')


if __name__ == '__main__':
    main()
