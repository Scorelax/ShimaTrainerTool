"""Tries the room's lights (app/lights.py) without the app, on the Pi, from pi-server/:

    .venv/bin/python scripts/test_lights.py                every scene in turn
    .venv/bin/python scripts/test_lights.py kamp skog      only these
    .venv/bin/python scripts/test_lights.py --pause 8      longer on each (seconds)
    .venv/bin/python scripts/test_lights.py --list         what each light can do and its values now -- changes nothing

Reads the same env file and the same scenes as the app (the ones changed in the DM console, or SCENES in app/lights.py).
"""
import argparse
import logging
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from app import lights  # noqa: E402


def list_capabilities(room, seconds=4):
    seen = {}

    def on_message(_client, _userdata, msg):
        parts = msg.topic.split('/')  # homey/devices/<id>/capabilities/<capability>/value
        if len(parts) == 6 and parts[5] == 'value':
            seen.setdefault(parts[2], {})[parts[4]] = msg.payload.decode('utf-8', 'replace')
    room._client.on_message = on_message
    for light in room.config['ids']:
        room._client.subscribe(f'homey/devices/{light}/capabilities/#')
    print(f'Listening for {seconds} seconds...')
    time.sleep(seconds)
    wanted = {capability for s in room.scenes if 'effect' not in s for capability, _ in lights.scene_commands(s)}
    for n, light in enumerate(room.config['ids'], 1):
        caps = seen.get(light, {})
        print(f'\nLight {n} ({light[:8]}...)')
        for capability in sorted(caps):
            print(f'  {capability:20} {caps[capability]}')
        if not caps:
            print('  Nothing heard. Check the id -- or Homey only publishes a value when it changes: change the light and try again.')
        elif wanted - set(caps):
            print(f"  Not heard, but used by the scenes: {', '.join(sorted(wanted - set(caps)))}")


def main():
    scenes = {s['name']: s for s in lights.load_scenes()}
    ap = argparse.ArgumentParser(description="Tries the room's light scenes.")
    ap.add_argument('scenes', nargs='*', help=f"which ones (all of them otherwise): {', '.join(scenes)}")
    ap.add_argument('--pause', type=float, default=4, help='seconds on each scene')
    ap.add_argument('--list', action='store_true', help="show the lights' capabilities, change nothing")
    args = ap.parse_args()
    unknown = [s for s in args.scenes if s not in scenes]
    if unknown:
        ap.error(f"no such scene: {', '.join(unknown)}")
    logging.basicConfig(level=logging.INFO, format='%(message)s')

    room = lights.Lights(lights.read_config(), list(scenes.values()))
    if not room.start():
        sys.exit(f'{room.reason} (looked in {lights.ENV_FILE})')
    deadline = time.monotonic() + lights.CONNECT_TIMEOUT + 3
    while not room.connected and time.monotonic() < deadline:
        time.sleep(0.1)
    if not room.connected:
        sys.exit(f'No connection: {room.reason}')
    if lights.id_problem(room.config['ids']):
        print(lights.id_problem(room.config['ids']))
    if args.list:
        list_capabilities(room)
        return
    for name in args.scenes or scenes:
        scene = scenes[name]
        print(f"{name:10} {', '.join(f'{k} {v}' for k, v in scene.items() if k not in ('name', 'label'))}")
        try:
            problem = room.set_scene(name)
        except ValueError as e:
            problem = str(e)
        if problem:
            print(f'           skipped: {problem}')
            continue
        time.sleep(args.pause + (5 if 'effect' in scene else len(room.config['ids']) * 5 * lights.COMMAND_GAP))
    if not args.scenes and lights.DEFAULT_SCENE in scenes:
        print('Back to normal.')
        room.set_scene(lights.DEFAULT_SCENE)
        time.sleep(3)


if __name__ == '__main__':
    main()
