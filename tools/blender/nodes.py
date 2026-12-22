"""Resource nodes and the heaps left behind by destroyed buildings."""
import math

import bmesh
import bpy
from mathutils import Vector, noise

from kit import Scene, gothic_style


def leaf_cards(k, points, size, mat, up=0.5):
    """One small bent quad per (position, outward direction)."""
    r = k.rnd
    v, f = [], []
    for p, n in points:
        n = (Vector(n) + Vector((r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-1, 1) + up)) * 0.7).normalized()
        t = n.cross(Vector((r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-1, 1)))).normalized()
        b = n.cross(t)
        s = size * r.uniform(0.6, 1.25)
        i = len(v)
        p = Vector(p)
        v += [p - t * s, p - b * s * 0.55, p + t * s, p + b * s * 0.55]
        f.append((i, i + 1, i + 2, i + 3))
    me = bpy.data.meshes.new('leaves')
    me.from_pydata([tuple(q) for q in v], [], f)
    me.materials.append(mat)
    o = bpy.data.objects.new('leaves', me)
    bpy.context.scene.collection.objects.link(o)
    k.parts.append((o, 'leaves'))


def trunk(k, pts, r0, r1, mat):
    n = 7
    v, f = [], []
    for j, p in enumerate(pts):
        r = r0 + (r1 - r0) * j / (len(pts) - 1)
        for i in range(n):
            a = i / n * math.tau
            v.append((p[0] + math.cos(a) * r, p[1] + math.sin(a) * r, p[2]))
    for j in range(len(pts) - 1):
        for i in range(n):
            f.append((j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i))
    k.add(v, f, mat, 'trunk', True)


def conifer(k):
    r = k.rnd
    h, w = r.uniform(1.6, 2.1), r.uniform(0.44, 0.54)
    tone = r.uniform(0.8, 1.15)
    leaf = k.mat('needles', None, (0.034 * tone, 0.062 * tone, 0.028 * tone), rough=0.75, vary=0.45, grime=0.8)
    trunk(k, [(0, 0, 0), (0.01, 0, h * 0.5), (0, 0, h * 0.97)], 0.055, 0.008, k.style['bark'])
    pts = []
    levels = 21
    for j in range(levels):
        t = j / (levels - 1)
        z = 0.2 + (h - 0.26) * t
        rad = w * (1 - t) ** 0.85 * r.uniform(0.85, 1.1) + 0.02
        n = max(4, int(11 * (1 - t) + 4))
        turn = r.random() * math.tau
        for i in range(n):
            if r.random() < 0.08:
                continue
            a = turn + i / n * math.tau + r.uniform(-0.15, 0.15)
            ln = rad * r.uniform(0.75, 1.15)
            m = max(4, int(ln * 80))
            for q in range(m):
                s = (q + 1) / m
                side = r.uniform(-1, 1) * 0.055 * (1.25 - s)
                x = math.cos(a) * ln * s - math.sin(a) * side
                y = math.sin(a) * ln * s + math.cos(a) * side
                pts.append(((x, y, z - 0.17 * ln * s - 0.3 * ln * s * s + r.uniform(-0.012, 0.012)), (math.cos(a) * 0.4, math.sin(a) * 0.4, 1)))
    leaf_cards(k, pts, 0.031, leaf, 0.3)


def broadleaf(k):
    r = k.rnd
    h = r.uniform(1.4, 1.7)
    tone = r.uniform(0.85, 1.2)
    leaf = k.mat('leaf', None, (0.105 * tone, 0.115 * tone, 0.03), rough=0.65, vary=0.45, grime=0.7)
    bark = k.style['bark']
    fork = (r.uniform(-0.05, 0.05), r.uniform(-0.05, 0.05), h * 0.28)
    trunk(k, [(0, 0, 0), (0.02, 0.01, h * 0.18), fork], 0.07, 0.045, bark)
    pts = []
    for i in range(8):
        a = i / 8 * math.tau + r.uniform(-0.3, 0.3)
        d = r.uniform(0.2, 0.4) if i < 7 else 0.02
        c = Vector((math.cos(a) * d, math.sin(a) * d, h * (r.uniform(0.5, 0.78) if i < 7 else 0.84)))
        trunk(k, [fork, tuple(Vector(fork).lerp(c, 0.55) + Vector((0, 0, -0.03))), tuple(c)], 0.035, 0.01, bark)
        rad = r.uniform(0.25, 0.34)
        for _ in range(1000):
            n = Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, 1))).normalized()
            lump = 0.75 + 0.45 * noise.noise(n * 2.4 + c * 7)
            p = c + Vector((n.x, n.y, n.z * 0.78)) * rad * lump * r.uniform(0.72, 1.05)
            pts.append((p, n))
    leaf_cards(k, pts, 0.026, leaf)


def stump(k, logs):
    st, r = k.style, k.rnd
    k.cone(0, 0, 0, 0.14, 0.1, 0.08, 11, st['bark'], 'log', smooth=False)
    k.cone(0, 0, 0.139, 0.143, 0.074, 0.074, 11, st['cutwood'], 'log')
    for i in range(logs):
        row, col = (0, i) if i < 3 else (1, i - 3)
        y = -0.2 - col * 0.1 - row * 0.05
        z = 0.045 + row * 0.08
        x = 0.06 + r.uniform(-0.03, 0.03)
        for a, b, rad, m in ((-0.22, 0.22, 0.047, 'bark'), (-0.224, 0.224, 0.04, 'cutwood')):
            ring = [(math.cos(t / 9 * math.tau) * rad, math.sin(t / 9 * math.tau) * rad) for t in range(9)]
            v = [(x + e, y + p, z + q) for e in (a, b) for p, q in ring]
            k.add(v, [tuple(range(9)), tuple(range(9, 18))] + [(t, (t + 1) % 9, 9 + (t + 1) % 9, 9 + t) for t in range(9)], st[m], 'log')
    for _ in range(14):
        k.chunk((r.uniform(-0.3, 0.35), r.uniform(-0.45, 0.2), 0.006), 0.035, st['cutwood'], 'chip')


def rock(k, c, s, mat):
    r = k.rnd
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
    off = Vector((r.random() * 90, r.random() * 90, 0))
    dims = Vector((r.uniform(0.8, 1.2), r.uniform(0.8, 1.2), r.uniform(0.65, 0.95)))
    for v in bm.verts:
        n = v.co.normalized()
        cell = noise.voronoi(n * 1.25 + off)[0][0]
        q = n * s * (0.72 + 0.55 * cell + 0.12 * noise.noise(n * 5 + off))
        v.co = Vector(c) + Vector((q.x * dims.x, q.y * dims.y, q.z * dims.z))
    v = [tuple(x.co) for x in bm.verts]
    bm.verts.index_update()
    f = [tuple(x.index for x in p.verts) for p in bm.faces]
    bm.free()
    return k.add(v, f, mat, 'rock')


def mine(k, kind, frac):
    r, st = k.rnd, k.style
    mat = st['goldrock' if kind == 'gold' else 'stonerock']
    spots = [(0, 0.02, 0.23), (-0.24, 0.1, 0.17), (0.22, -0.08, 0.17), (0.06, 0.28, 0.16), (-0.1, -0.24, 0.13), (0.3, 0.2, 0.12), (-0.33, -0.12, 0.1), (0.24, -0.32, 0.09)]
    tops = []
    for x, y, s in spots[:max(2, round(len(spots) * frac))]:
        s *= (0.62 + 0.38 * frac) * r.uniform(0.9, 1.15)
        x, y = x + r.uniform(-0.04, 0.04), y + r.uniform(-0.04, 0.04)
        rock(k, (x, y, s * 0.45), s, mat)
        tops.append((x, y, s))
    for _ in range(int(10 + 14 * frac)):
        a, d = r.random() * math.tau, r.uniform(0.25, 0.48)
        k.chunk((math.cos(a) * d, math.sin(a) * d, 0.015), r.uniform(0.03, 0.075), mat)
    if kind == 'gold':
        bpy.context.view_layer.update()
        deps = bpy.context.evaluated_depsgraph_get()
        eye = k.cam.rotation_euler.to_matrix() @ Vector((0, 0, -1))
        side, up = k.cam.rotation_euler.to_matrix() @ Vector((1, 0, 0)), k.cam.rotation_euler.to_matrix() @ Vector((0, 1, 0))
        for x, y, s in tops:
            for _ in range(int(16 * s / 0.17)):
                o = Vector((x, y, s * 0.5)) + side * r.uniform(-1, 1) * s * 0.85 + up * r.uniform(-0.8, 0.9) * s
                hit, p, n, *_ = bpy.context.scene.ray_cast(deps, o - eye * 5, eye)
                if hit and p.z > 0.02:
                    k.chunk(p - n * 0.006, r.uniform(0.022, 0.05), st['nugget'])
        for _ in range(9):
            a, d = r.random() * math.tau, r.uniform(0.25, 0.45)
            k.chunk((math.cos(a) * d, math.sin(a) * d, 0.012), 0.035, st['nugget'])


def berries(k, frac, tone):
    r = k.rnd
    leaf = k.mat('bush', None, (0.06, 0.105, 0.03), rough=0.65, vary=0.4, grime=0.8)
    fruit = k.mat('fruit', None, ((0.55, 0.015, 0.02), (0.20, 0.03, 0.30))[tone], rough=0.25, grime=0)
    pts, spots = [], []
    for x, y, s in ((0, 0, 0.22), (-0.17, -0.08, 0.16), (0.16, -0.1, 0.17), (0.05, 0.18, 0.17), (-0.13, 0.15, 0.14)):
        c = Vector((x, y, s * 0.75))
        for i in range(620):
            n = Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, 1))).normalized()
            p = c + Vector((n.x, n.y, n.z * 0.8)) * s * r.uniform(0.75, 1.08)
            if p.z > 0.01:
                pts.append((p, n))
                if i % 26 == 0 and n.dot(Vector((0.5, -0.5, 0.7))) > 0.1:
                    spots.append(c + Vector((n.x, n.y, n.z * 0.8)) * s * 1.12)
    leaf_cards(k, pts, 0.026, leaf)
    r.shuffle(spots)
    for p in spots[:round(len(spots) * frac)]:
        k.cone(p.x, p.y, p.z - 0.022, p.z + 0.022, 0.024, 0.017, 7, fruit, 'fruit', smooth=True)


def heap(k, size):
    """What stays of a destroyed building of the given footprint."""
    r, st = k.rnd, k.style
    e = size / 2
    k.rubble(0, 0, e * 0.92, 0.13 + 0.07 * size, 115 * size, 6 * size)
    for _ in range(size):
        a = r.random() * math.tau
        k.rubble(math.cos(a) * e * 0.5, math.sin(a) * e * 0.5, e * 0.42, 0.16 + 0.05 * size, 14, 2)
    if size > 1:  # stumps of the outer walls
        c = e * 0.72
        k.wall((-c, c), (-c, -c * 0.2), 0, 0.5, st['wall'], [dict(s=c * 0.6, z=0.12, w=0.13, h=0.26, kind='open')], thick=0.11)
        k.wall((c, c), (-c, c), 0, 0.55, st['wall'], (), thick=0.11)
        k.damage({'wall': 1.0, 'trim': 1.0})


def ashes(k):
    from buildings import farm
    farm(k, 0.0, 2)
    k.drop({'cloth', 'roof', 'rafter', 'glass'})
    k.cut_above(0.09, {'wall', 'trim', 'door', 'prop'})


def style(k):
    st = gothic_style(k)
    st['bark'] = k.mat('bark', 'bark_brown_02', (0.75, 0.62, 0.52), 1.6, 0.7, 0.9)
    st['cutwood'] = k.mat('cutwood', None, (0.50, 0.33, 0.17), rough=0.8, vary=0.2)
    st['stonerock'] = k.mat('stonerock', 'rock_face_03', (0.46, 0.48, 0.51), 0.9, 0.2, 1.35, bump=1.6, vary=0.12)
    st['goldrock'] = k.mat('goldrock', 'rock_face_03', (0.62, 0.55, 0.46), 0.9, 0.45, 0.95, bump=1.6, vary=0.12)
    st['nugget'] = k.mat('nugget', None, (0.95, 0.56, 0.08), rough=0.28, metal=0.75, grime=0, emit=0.12, vary=0.2)
    return st


NODES = {}
for i in range(6):
    NODES[f'conifer{i}'] = conifer
for i in range(4):
    NODES[f'broadleaf{i}'] = broadleaf
for i, n in enumerate((1, 3, 5)):
    NODES[f'stump{i}'] = lambda k, n=n: stump(k, n)
for kind in ('gold', 'stone'):
    for v in range(3):
        for s in range(4):
            NODES[f'{kind}{v}_{s}'] = lambda k, kind=kind, s=s: mine(k, kind, (s + 1) / 4)
for v in range(2):
    for s in range(4):
        NODES[f'berries{v}_{s}'] = lambda k, v=v, s=s: berries(k, s / 3, v)
for n in (1, 2, 3):
    NODES[f'heap{n}'] = lambda k, n=n: heap(k, n)
NODES['ashes'] = ashes


def scene_for(tex, name, samples):
    seed = sum(ord(c) * (i + 3) for i, c in enumerate(name.split('_')[0]))
    plant = name.startswith(('conifer', 'broadleaf', 'berries'))
    k = Scene(tex, seed, samples, 0.4 if plant else -0.6)  # leaves are dark and swallow light
    if name.startswith('heap'):
        e = int(name[4:]) / 2
        k.cuts = [((-0.72 * e, 0.1, 0.65), 0.42), ((0.55 * e, 0.72 * e, 0.6), 0.45)] if e > 0.5 else []
    style(k)
    NODES[name](k)
    k.ground()
    k.finish()
    return k
