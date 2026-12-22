"""Entry point: blender -b --factory-startup -P tools/blender/render.py -- <textures> <out> <samples> <job> [<job> ...]

Jobs: b:<building>:<stage>, farm: b:farm:<food 0-4>-<burnt 0-2>, n:<node>, u:<sheet>.
`all-b`, `all-n` and `all-u` render a whole group.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import buildings  # noqa: E402
import nodes  # noqa: E402
import units  # noqa: E402

STAGES = ['ok', 'hurt', 'ruin', 'build0', 'build1', 'build2', 'build3']
FARM = [f'{f}-{b}' for f in range(5) for b in range(3)]


def expand(job):
    if job == 'all-b':
        return [f'b:{n}:{s}' for n in buildings.BUILDINGS for s in (FARM if n == 'farm' else STAGES)]
    if job == 'all-n':
        return [f'n:{n}' for n in nodes.NODES]
    if job == 'all-u':
        return [f'u:{n}' for n in units.SHEETS]
    return [job]


tex, out, samples, *jobs = sys.argv[sys.argv.index('--') + 1:]
samples = int(samples)
for job in [j for arg in jobs for j in expand(arg)]:
    t = time.time()
    group, name, *rest = job.split(':')
    if group == 'b':
        k, spec = buildings.scene_for(tex, name, rest[0], samples)
        n = spec['size']
        w, h = n * 64 + 180, n * 32 + 170
        ax, ay = w // 2, h - n * 16 - 20
        path = os.path.join(out, 'buildings', f'{name}_{rest[0]}')
        meta = dict(ax=ax, ay=ay, flag=spec['flag'], fires=spec['fires'])
    elif group == 'n':
        k = nodes.scene_for(tex, name, samples)
        w, h, ax, ay = (300, 200, 150, 130) if name.startswith(('heap', 'ashes')) else (150, 150, 60, 118)
        path = os.path.join(out, 'nodes', name)
        meta = dict(ax=ax, ay=ay)
    else:
        k, cell, cols, rows = units.scene_for(tex, name, samples)
        w, h, ax, ay = cell['w'] * cols, cell['h'] * rows, cell['ax'], cell['ay']
        path = os.path.join(out, 'units', name)
        meta = dict(ax=ax, ay=ay, w=cell['w'], h=cell['h'], cols=cols, rows=rows)
    k.render(path, w, h, ax, ay)
    with open(path + '.json', 'w') as f:
        json.dump(meta, f)
    print('DONE', job, round(time.time() - t, 1), 's', flush=True)
