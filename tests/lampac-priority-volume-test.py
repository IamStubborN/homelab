"""Only the expiring signal may be shared with the scheduler."""
import copy
import importlib.util
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('updater', root / 'lampa/update-runtime.py')
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
model = json.loads(subprocess.check_output(
    ['docker', 'compose', '--env-file', '.env.example', 'config', '--no-env-resolution', '--format', 'json'], cwd=root))
key = 'lampa-priority'
path = '/run/lampa-priority'
for name in ['lampa', 'jacred', 'jacred-cron']:
    mounts = [v for v in model['services'][name]['volumes'] if v['target'] == path]
    assert len(mounts) == 1 and mounts[0]['source'] == key
    assert bool(mounts[0].get('read_only')) == (name == 'jacred')
active = [{'Destination': target} for target in u.MOUNTS]
active.append({'Type': 'volume', 'Name': 'homelab_lampa-priority', 'Destination': path, 'RW': True})
u.verify_signal_mount(model, active)
for change in [{'Type':'bind'}, {'Name':'foreign'}, {'RW':False}]:
    wrong = copy.deepcopy(active)
    wrong[-1].update(change)
    try:
        u.verify_signal_mount(model, wrong)
    except RuntimeError:
        continue
    raise AssertionError('unsafe signal mount accepted')
frozen = u.frozen_model(model, 'example/lampa:checked')
assert frozen['volumes'] == {key:model['volumes'][key]}
assert list(frozen['services']) == ['lampa']
print('PASS: shared signal mount and single-service recreation')
