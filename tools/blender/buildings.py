"""Renders the building sprites. Run through tools/blender/render.py."""
import math

from kit import Scene, gothic_style

DAMAGE = {
    'roof': 1.22, 'rafter': 0.78, 'wall': 1.0, 'trim': 1.05, 'glass': 1.1, 'door': 1.0,
    'floor': 1.0, 'cloth': 0.9, 'beam': 0.8, 'prop': 0.8, 'spire': 1.7, 'spire_frame': 1.55,
}


def win(s, z, w=0.13, h=0.34, **kw):
    return dict(s=s, z=z, w=w, h=h, kind='window', **kw)


def door(s, w=0.26, h=0.44, z=0.06, **kw):
    return dict(s=s, z=z, w=w, h=h, kind='door', **kw)


def shell(k, x0, x1, y0, y1, z0, z1, front=(), right=(), axis='x', peak=0.0, mat='wall', back=(), left=()):
    """Four walls; `front` is the -Y side (screen left), `right` the +X side (screen right)."""
    m = k.style[mat]
    gx, gy = (peak, 0) if axis == 'x' else (0, peak)
    e = 0.003  # keeps the wall ends from being coplanar with the neighbouring outer face
    k.wall((x0 + e, y0), (x1 - e, y0), z0, z1, m, front, peak=gy)
    k.wall((x1, y0 + e), (x1, y1 - e), z0, z1, m, right, peak=gx)
    k.wall((x1 - e, y1), (x0 + e, y1), z0, z1, m, back, peak=gy)
    k.wall((x0, y1 - e), (x0, y0 + e), z0, z1, m, left, peak=gx)


def plinth(k, x0, x1, y0, y1, h=0.06):
    k.box(x0, x1, y0, y1, 0, h, k.style['paving'], 'base')


def steps(k, x, y, w, n=3, d=0.07, h=0.06):
    for i in range(n):
        k.box(x - w / 2 - i * 0.03, x + w / 2 + i * 0.03, y - (i + 1) * d, y + 0.02, 0, h * (1 - i / n), k.style['trim'], 'base')


def town_center(k):
    """Gothic hall with a transept gable to the front and a square bell tower with spire."""
    st = k.style
    plinth(k, -1.42, 1.42, -1.38, 1.3)
    # Nave along x.
    nx0, nx1, ny0, ny1, z, rise = -0.75, 1.25, -0.5, 0.75, 0.82, 0.82
    side = [win(s, 0.26, 0.15, 0.44, lit=i == 2) for i, s in enumerate((0.95, 1.3, 1.68))]
    rose = [dict(s=0.625, z=0.92, w=0.34, h=0.34, kind='rose', lit=True), win(0.3, 0.26, 0.15, 0.44), door(0.625, 0.24, 0.44), win(0.95, 0.26, 0.15, 0.44)]
    shell(k, nx0, nx1, ny0, ny1, 0, z, side, rose, 'x', rise)
    k.gable_roof(nx0, nx1, ny0, ny1, z, rise, 'x')
    k.coping(nx0, nx1, ny0, ny1, z, rise, 'x', nx1 + 0.02)
    k.box(nx0 + 0.1, nx1 - 0.1, ny0 + 0.1, ny1 - 0.1, 0.06, 0.08, st['plank'], 'base')
    for x in (0.38, 0.72, 1.1):
        k.buttress(x, ny0, 0, -1, 0.74, pinnacle=0.24)
    for y in (ny0 + 0.06, ny1 - 0.06):
        k.buttress(nx1, y, 1, 0, 0.82, pinnacle=0.3)
    k.pinnacle((nx1 + 0.02), (ny0 + ny1) / 2, z + rise + 0.04, 0.24)
    # Tower at the front left corner.
    tx0, tx1, ty0, ty1, th = -1.2, -0.42, -1.1, -0.32, 1.72
    front = [door(0.39, 0.3, 0.52), win(0.24, 1.26, 0.13, 0.34), win(0.54, 1.26, 0.13, 0.34)]
    right = [win(0.39, 0.82, 0.16, 0.36), win(0.24, 1.26, 0.13, 0.34), win(0.54, 1.26, 0.13, 0.34)]
    shell(k, tx0, tx1, ty0, ty1, 0, th, front, right)
    for zz in (0.72, 1.18):
        k.box(tx0 - 0.03, tx1 + 0.03, ty0 - 0.03, ty1 + 0.03, zz, zz + 0.04, st['trim'], 'trim')
    k.crenels(tx0, tx1, ty0, ty1, th, st['wall'])
    k.box(tx0 + 0.08, tx1 - 0.08, ty0 + 0.08, ty1 - 0.08, th - 0.1, th + 0.02, st['plank'], 'floor')
    cx, cy = (tx0 + tx1) / 2, (ty0 + ty1) / 2
    k.spire(cx, cy, th + 0.04, 0.46, 0.95)
    for x, y in ((tx0, ty0), (tx1, ty0), (tx1, ty1), (tx0, ty1)):
        k.pinnacle(x, y, th + 0.16, 0.3)
    for x, y, dx, dy in ((tx0, ty0, -1, -1), (tx1, ty0, 1, -1), (tx1, ty1, 1, 1)):
        k.gargoyle(x, y, th - 0.06, dx, dy)
    for x, y, dx, dy in ((tx0 + 0.05, ty0, 0, -1), (tx1 - 0.05, ty0, 0, -1), (tx1, ty0 + 0.05, 1, 0)):
        k.buttress(x, y, dx, dy, 1.12)
    steps(k, cx, ty0, 0.42)
    # Low annex behind the tower.
    shell(k, -1.25, -0.75, -0.32, 0.65, 0, 0.55, (), ())
    k.slab([(-1.32, -0.32, 0.5), (-0.75, -0.32, 0.86), (-0.75, 0.7, 0.86), (-1.32, 0.7, 0.5)], 0.035, st['roof'])
    k.banner((tx0, ty0), (tx1, ty0), 0.39, 1.17, 0.25, 0.52)
    k.banner((tx1, ty0), (tx1, ty1), 0.62, 1.17, 0.17, 0.5)
    k.banner((nx1, ny0), (nx1, ny1), 0.46, 0.84, 0.12, 0.42)
    k.banner((nx1, ny0), (nx1, ny1), 0.79, 0.84, 0.12, 0.42)
    return dict(
        size=3, height=1.72, body=(-0.75, 1.25, -1.1, 0.75), flag=(cx, cy, th + 1.1),
        cuts=[
            [((0.95, -0.42, 1.35), 0.42), ((-0.45, -1.1, 1.75), 0.24)],
            [((0.75, -0.35, 1.4), 0.75), ((-0.6, -0.95, 2.1), 0.62), ((1.25, 0.65, 1.05), 0.42)],
        ],
        rubble=[
            [(0.95, -0.92, 0.26, 0.10, 16, 2)],
            [(0.85, -0.95, 0.42, 0.2, 40, 5), (-0.1, -1.12, 0.26, 0.14, 18, 2), (1.36, 0.45, 0.22, 0.12, 14, 1)],
        ],
        fires=[(0.95, -0.45, 1.1), (-0.45, -1.1, 1.6), (0.4, -0.45, 1.0), (1.2, 0.5, 0.9)],
    )


def town_hall(k):
    """Civic hall: open arcade, stepped gable, clock turret on the ridge."""
    st = k.style
    x0, x1, y0, y1, z, rise = -1.25, 1.2, -0.72, 0.8, 1.08, 0.86
    plinth(k, -1.4, 1.4, -1.2, 1.1, 0.07)
    L = x1 - x0
    arcade = [dict(s=L * (i + 0.5) / 5, z=0.07, w=0.32, h=0.46, kind='gate' if i == 2 else 'open') for i in range(5)]
    upper = [win(L * (i + 0.5) / 5, 0.62, 0.18, 0.4, lit=i in (1, 3)) for i in range(5)]
    D = y1 - y0
    right = [win(D * 0.25, 0.16, 0.16, 0.34), win(D * 0.75, 0.16, 0.16, 0.34), win(D * 0.22, 0.62, 0.17, 0.42), win(D * 0.5, 0.62, 0.2, 0.52, lit=True),
             win(D * 0.78, 0.62, 0.17, 0.42), dict(s=D * 0.5, z=1.28, w=0.26, h=0.26, kind='rose')]
    shell(k, x0, x1, y0, y1, 0, z, arcade + upper, right, 'x', rise, 'wall2')
    k.wall((x0 + 0.1, y0 + 0.3), (x1 - 0.1, y0 + 0.3), 0, 0.55, st['wall'], [door(L * 0.5 - 0.1, 0.3, 0.42)], tag='wall')
    k.box(x0 + 0.1, x1 - 0.1, y0 + 0.1, y1 - 0.1, 0.55, 0.58, st['plank'], 'floor')
    k.box(x0 - 0.03, x1 + 0.03, y0 - 0.03, y1 + 0.03, 0.56, 0.6, st['trim'], 'trim')
    k.gable_roof(x0, x1, y0, y1, z, rise, 'x', mat='copper')
    # Stepped gable on the right side.
    n = 6
    for i in range(n):
        for sgn in (-1, 1):
            yy = (y0 + y1) / 2 + sgn * (D / 2) * (1 - (i + 0.5) / n)
            zz = z + rise * i / n
            k.box(x1 - 0.06, x1 + 0.06, yy - D / 4 / n - 0.035, yy + D / 4 / n + 0.035, zz - 0.1, zz + rise / n + 0.1, st['wall2'], 'wall')
            k.box(x1 - 0.08, x1 + 0.08, yy - D / 4 / n - 0.045, yy + D / 4 / n + 0.045, zz + rise / n + 0.1, zz + rise / n + 0.13, st['trim'], 'trim')
    k.pinnacle(x1, (y0 + y1) / 2, z + rise + 0.1, 0.28)
    # Clock turret.
    cx, cy, r, base, top = -0.1, 0.04, 0.2, z + rise - 0.32, z + rise + 0.42
    faces = [dict(s=r, z=base + 0.4, w=0.24, h=0.24, kind='rose', lit=True)]
    shell(k, cx - r, cx + r, cy - r, cy + r, base, top, faces, faces)
    k.box(cx - r - 0.04, cx + r + 0.04, cy - r - 0.04, cy + r + 0.04, top, top + 0.05, st['trim'], 'trim')
    k.spire(cx, cy, top + 0.05, 0.31, 0.62)
    for dx, dy in ((-1, -1), (1, -1), (1, 1)):
        k.pinnacle(cx + dx * r, cy + dy * r, top + 0.05, 0.2, 0.04)
    # Dormers.
    for x in (-0.78, 0.62):
        k.wall((x - 0.13, y0 + 0.16), (x + 0.13, y0 + 0.16), z + 0.02, z + 0.3, st['wall2'], [win(0.13, z + 0.08, 0.12, 0.22)], peak=0.16, thick=0.05)
        for sgn in (-1, 1):
            k.slab([(x + sgn * 0.17, y0 + 0.1, z + 0.26), (x + sgn * 0.17, y0 + 0.52, z + 0.26), (x, y0 + 0.62, z + 0.47), (x, y0 + 0.1, z + 0.47)], 0.025, st['copper'])
    for x in (x0 + 0.02, x1 - 0.02):
        k.buttress(x, y0, 0, -1, 0.98, pinnacle=0.3)
    k.buttress(x1, y1 - 0.06, 1, 0, 0.98, pinnacle=0.3)
    k.gargoyle(x1, y0, 1.0, 1, -1)
    steps(k, x0 + L / 2, y0 - 0.02, 0.5, 4, 0.08, 0.1)
    for s in (0.2, 0.4, 0.6, 0.8):
        k.banner((x0, y0), (x1, y0), L * s, 1.02, 0.15, 0.5)
    k.banner((x1, y0), (x1, y1), D * 0.36, 1.12, 0.13, 0.5)
    k.banner((x1, y0), (x1, y1), D * 0.64, 1.12, 0.13, 0.5)
    return dict(
        size=3, height=z, body=(x0, x1, y0, y1), flag=(cx, cy, top + 0.8),
        cuts=[
            [((0.55, y0 + 0.15, 1.45), 0.4), ((-1.1, y0, 1.0), 0.24)],
            [((0.6, y0 + 0.1, 1.45), 0.72), ((-0.1, 0.0, 2.25), 0.55), ((-1.2, y0 + 0.1, 1.05), 0.42), ((x1, 0.6, 1.35), 0.45)],
        ],
        rubble=[
            [(0.6, -1.05, 0.26, 0.1, 18, 2)],
            [(0.55, -1.02, 0.44, 0.2, 44, 5), (-1.1, -1.05, 0.26, 0.14, 20, 2), (1.36, 0.6, 0.24, 0.13, 16, 1)],
        ],
        fires=[(0.55, y0, 1.1), (-0.1, 0, 1.75), (-0.5, y0, 1.1), (x1, 0.5, 0.95)],
    )


def house(k):
    """Stone ground floor, jettied timber-framed upper floor, steep slate roof."""
    st = k.style
    x0, x1, y0, y1 = -0.72, 0.68, -0.55, 0.55
    k.box(x0 - 0.1, x1 + 0.1, y0 - 0.14, y1 + 0.08, 0, 0.035, st['paving'], 'base')
    L, D = x1 - x0, y1 - y0
    shell(k, x0, x1, y0, y1, 0, 0.45, [door(0.45, 0.22, 0.34, 0.035), win(0.95, 0.14, 0.13, 0.22, lit=True)], [win(0.35, 0.14, 0.13, 0.22), win(0.75, 0.14, 0.13, 0.22)])
    j = 0.07
    X0, X1, Y0, Y1, z0, z, rise = x0 - j, x1 + j, y0 - j, y1 + j, 0.45, 0.82, 0.74
    k.box(X0, X1, Y0, Y1, z0 - 0.03, z0 + 0.01, st['beam'], 'floor')
    LL, DD = X1 - X0, Y1 - Y0
    front = [win(LL * s, 0.53, 0.13, 0.2, square=True, frame=0.02, lit=s == 0.7) for s in (0.3, 0.7)]
    right = [win(DD * 0.5, 0.53, 0.15, 0.2, square=True, frame=0.02), win(DD * 0.5, 0.98, 0.12, 0.2, square=True, frame=0.02, lit=True)]
    shell(k, X0, X1, Y0, Y1, z0, z, front, right, 'x', rise, 'plaster')
    k.framing((X0, Y0), (X1, Y0), z0, z, 5)
    k.framing((X1, Y0), (X1, Y1), z0, z, 4)
    mid = (Y0 + Y1) / 2
    k.beam((X1 + 0.012, Y0, z), (X1 + 0.012, mid, z + rise), 0.05, st['beam'])
    k.beam((X1 + 0.012, Y1, z), (X1 + 0.012, mid, z + rise), 0.05, st['beam'])
    k.beam((X1 + 0.012, Y0 + 0.3, z + 0.37), (X1 + 0.012, Y1 - 0.3, z + 0.37), 0.04, st['beam'])
    k.gable_roof(X0, X1, Y0, Y1, z, rise, 'x', over=0.09)
    k.box(-0.46, -0.24, 0.1, 0.32, 0.9, 1.84, st['wall'], 'wall')
    k.box(-0.49, -0.21, 0.07, 0.35, 1.8, 1.86, st['trim'], 'trim')
    for y in (0.15, 0.27):
        k.cone(-0.35, y, 1.86, 1.95, 0.04, 0.032, 8, st['rubble'], 'trim')
    k.banner((X0, Y0), (X1, Y0), LL * 0.5, 0.83, 0.15, 0.32)
    k.banner((X1, Y0), (X1, Y1), DD * 0.79, 0.83, 0.12, 0.3)
    for x, y in ((0.52, -0.68), (0.62, -0.62)):
        k.cone(x, y, 0.03, 0.17, 0.055, 0.055, 10, st['plank'], 'prop')
    for i in range(3):
        k.beam((-0.68, -0.64 - i * 0.05, 0.06), (-0.38, -0.64 - i * 0.05, 0.06), 0.045, st['beam'], 'prop')
    return dict(
        size=2, height=0.82, body=(X0, X1, Y0, Y1), flag=None,
        cuts=[
            [((0.35, Y0 + 0.1, 1.05), 0.32)],
            [((0.4, Y0 + 0.15, 1.15), 0.58), ((-0.7, 0.0, 1.4), 0.42)],
        ],
        rubble=[
            [(0.35, -0.78, 0.17, 0.07, 10, 2)],
            [(0.4, -0.74, 0.3, 0.14, 26, 4), (-0.6, -0.72, 0.18, 0.08, 10, 2)],
        ],
        fires=[(0.35, Y0, 0.85), (-0.3, Y0, 0.9), (X1, 0.1, 0.7), (0, 0, 1.4)],
    )


def farm(k, food=1.0, burnt=0):
    """Walled field; `food` is the share of the crop still standing."""
    st = k.style
    r = k.rnd
    e = 1.38
    k.box(-e, e, -e, e, 0, 0.02, st['soil'], 'base')
    rows = 13
    crops, stubble = [], []
    for i in range(rows):
        y = -e + 0.17 + (2 * e - 0.34) * i / (rows - 1)
        k.beam((-e + 0.08, y, 0.02), (e - 0.08, y, 0.02), 0.13, st['soil'], 'base', 0.05)
        for j in range(46):
            x = -e + 0.12 + (2 * e - 0.24) * (j + r.random() * 0.6) / 46
            if (x < -0.85 and y > 0.55) or math.hypot(x - 0.75, y + 0.65) < 0.14:
                continue
            keep = r.random() * 0.35 + 0.65 * ((i * 5) % rows) / rows < food * 1.02
            scorched = burnt and math.sin(x * 2.6 + 1) * math.cos(y * 2.9) + r.random() * 0.3 > (0.45 if burnt == 1 else -0.35)
            if scorched:
                if r.random() < 0.3:
                    stubble.append((x, y, 0.04, 0.4))
            elif keep:
                crops.append((x, y, 0.04, 1))
            else:
                stubble.append((x, y, 0.04, 0.7))
    wheat = k.mat('wheat', None, (0.47, 0.32, 0.11), rough=0.7, grime=0.35)
    k.tufts(crops, 0.19, wheat, 6, 0.032, 0.009)
    k.tufts(stubble, 0.07, k.mat('charred', None, (0.05, 0.04, 0.03)) if burnt else st['straw'], 4, 0.03, 0.007)
    for a, b in (((-e, -e), (e, -e)), ((e, -e), (e, e)), ((e, e), (-e, e)), ((-e, e), (-e, -e))):
        k.low_wall(a, b, 0.11, st['fieldstone'], 0.085, 'wall')
        n = 7
        for i in range(n + 1):
            p = [a[c] + (b[c] - a[c]) * i / n for c in (0, 1)]
            k.box(p[0] - 0.05, p[0] + 0.05, p[1] - 0.05, p[1] + 0.05, 0, 0.17, st['trim'], 'wall', 0.012)
    # Tool shed in the far left corner.
    X0, X1, Y0, Y1 = -1.28, -0.88, 0.62, 1.22
    shell(k, X0, X1, Y0, Y1, 0, 0.34, [dict(s=0.2, z=0, w=0.18, h=0.28, kind='door', frame=0.02)], [win(0.3, 0.12, 0.1, 0.15, square=True, frame=0.015)], 'x', 0.3, 'fieldstone')
    k.gable_roof(X0, X1, Y0, Y1, 0.34, 0.3, 'x', over=0.06, crest=False, mat='shingle')
    # Scarecrow in the player colour.
    x, y = 0.75, -0.65
    k.beam((x, y, 0), (x, y, 0.42), 0.028, st['beam'], 'prop')
    k.beam((x - 0.12, y - 0.12, 0.31), (x + 0.12, y + 0.12, 0.31), 0.024, st['beam'], 'prop')
    k.cone(x, y, 0.12, 0.34, 0.095, 0.05, 8, st['team'], 'cloth')
    k.beam((x - 0.1, y - 0.1, 0.31), (x + 0.1, y + 0.1, 0.31), 0.06, st['team'], 'cloth')
    k.cone(x, y, 0.35, 0.45, 0.045, 0.045, 8, st['straw'], 'prop')
    k.cone(x, y, 0.43, 0.45, 0.095, 0.085, 10, st['door'], 'prop')
    k.cone(x, y, 0.45, 0.54, 0.05, 0.015, 8, st['door'], 'prop')
    return dict(size=3, height=0.3, body=(X0, X1, Y0, Y1), flag=None,
                cuts=[[((-1.0, 0.65, 0.62), 0.2)], [((-1.0, 0.75, 0.55), 0.42), ((0.2, -e, 0.1), 0.2), ((e, 0.3, 0.1), 0.24)]],
                rubble=[[], [(-0.95, 0.5, 0.2, 0.08, 14, 3)]], fires=[])


def barracks(k):
    """Fortified block with a gatehouse and a training yard in front."""
    st = k.style
    x0, x1, y0, y1, h = -1.28, 1.28, 0.1, 1.2, 0.92
    k.box(-1.4, 1.4, -1.36, 1.3, 0, 0.03, st['dirt'], 'base')
    L, D = x1 - x0, y1 - y0
    front = [win(s, 0.5, 0.11, 0.27, lit=i == 1) for i, s in enumerate((0.32, 0.68, 1.88, 2.24))] + [win(s, 0.12, 0.1, 0.2) for s in (0.32, 0.68, 1.88, 2.24)]
    right = [win(D * s, 0.5, 0.11, 0.27, lit=s == 0.5) for s in (0.22, 0.5, 0.78)] + [win(D * s, 0.12, 0.1, 0.2) for s in (0.22, 0.78)]
    shell(k, x0, x1, y0, y1, 0, h, front, right)
    k.box(x0 + 0.09, x1 - 0.09, y0 + 0.09, y1 - 0.09, h - 0.12, h - 0.05, st['plank'], 'floor')
    k.box(x0 - 0.025, x1 + 0.025, y0 - 0.025, y1 + 0.025, 0.4, 0.435, st['trim'], 'trim')
    k.crenels(x0, x1, y0, y1, h, st['wall'])
    # Gatehouse: two round turrets around a pointed gate.
    gx = 0.0
    k.box(gx - 0.24, gx + 0.24, y0 - 0.16, y0 + 0.5, 0.62, 1.22, st['wall'], 'wall')
    k.wall((gx - 0.24, y0 - 0.16), (gx + 0.24, y0 - 0.16), 0, 0.64, st['wall'], [dict(s=0.24, z=0.03, w=0.3, h=0.5, kind='gate')])
    k.crenels(gx - 0.22, gx + 0.22, y0 - 0.16, y0 + 0.5, 1.22, st['wall'], corbels=False)
    for x in (gx - 0.36, gx + 0.36):
        k.cone(x, y0 - 0.1, 0, 1.3, 0.2, 0.18, 16, st['wall'], 'wall')
        k.cone(x, y0 - 0.1, 1.24, 1.32, 0.19, 0.23, 16, st['trim'], 'trim')
        k.spire(x, y0 - 0.1, 1.32, 0.25, 0.5, 12)
        k.box(x - 0.012, x + 0.012, y0 - 0.31, y0 - 0.27, 0.85, 1.05, st['glass'], 'glass')
    k.banner((x0, y0), (x1, y0), 0.5, 0.82, 0.13, 0.42)
    k.banner((x0, y0), (x1, y0), 2.06, 0.82, 0.13, 0.42)
    k.banner((gx - 0.24, y0 - 0.16), (gx + 0.24, y0 - 0.16), 0.24, 1.15, 0.2, 0.46)
    k.banner((x1, y0), (x1, y1), D * 0.36, 0.82, 0.13, 0.42)
    k.banner((x1, y0), (x1, y1), D * 0.64, 0.82, 0.13, 0.42)
    k.gargoyle(x1, y0, h - 0.05, 1, -1)
    # Yard.
    for a, b in (((-1.34, y0), (-1.34, -1.3)), ((-1.34, -1.3), (-0.3, -1.3)), ((0.3, -1.3), (1.34, -1.3)), ((1.34, -1.3), (1.34, y0))):
        k.low_wall(a, b, 0.17, st['wall'], 0.09)
        k.beam((*a, 0.18), (*b, 0.18), 0.11, st['trim'], 'prop', 0.03)
    for x in (-0.3, 0.3, -1.34, 1.34):
        k.box(x - 0.07, x + 0.07, -1.37, -1.23, 0, 0.27, st['trim'], 'prop', 0.015)
    # Weapon rack.
    k.beam((-1.05, -0.62, 0.26), (-0.55, -0.62, 0.26), 0.03, st['beam'], 'prop')
    for x in (-1.05, -0.55):
        k.beam((x, -0.62, 0), (x, -0.62, 0.3), 0.035, st['beam'], 'prop')
    for i in range(6):
        x = -1.0 + i * 0.08
        k.beam((x, -0.7, 0.03), (x, -0.6, 0.48), 0.014, st['plank'], 'prop')
        k.cone(x, -0.595, 0.47, 0.56, 0.018, 0, 4, st['steel'], 'prop')
    for i, x in enumerate((-0.98, -0.62)):
        k.cone(x, -0.9, 0.03, 0.05, 0.1, 0.1, 14, st['team'], 'prop')
        k.cone(x, -0.9, 0.05, 0.08, 0.035, 0.02, 8, st['steel'], 'prop')
    # Training dummies.
    for x, y in ((0.62, -0.55), (0.95, -0.9)):
        k.beam((x, y, 0), (x, y, 0.42), 0.035, st['beam'], 'prop')
        k.beam((x - 0.11, y - 0.11, 0.3), (x + 0.11, y + 0.11, 0.3), 0.028, st['beam'], 'prop')
        k.cone(x, y, 0.15, 0.35, 0.06, 0.075, 9, st['straw'], 'prop')
        k.cone(x, y, 0.37, 0.47, 0.045, 0.04, 9, st['straw'], 'prop')
    return dict(
        size=3, height=0.92, body=(x0, x1, y0, y1), flag=(gx, y0 + 0.2, 1.3),
        cuts=[
            [((0.85, y0, 0.95), 0.32), ((-0.36, y0 - 0.1, 1.55), 0.17)],
            [((0.95, y0 + 0.1, 0.95), 0.58), ((-0.3, y0 - 0.1, 1.5), 0.42), ((-1.2, y0 + 0.1, 0.95), 0.34)],
        ],
        rubble=[
            [(0.85, y0 - 0.2, 0.24, 0.09, 16, 1)],
            [(0.9, y0 - 0.28, 0.4, 0.18, 40, 4), (-0.36, y0 - 0.45, 0.24, 0.11, 18, 2), (-1.1, y0 - 0.16, 0.2, 0.1, 12, 1)],
        ],
        fires=[(0.85, y0, 0.75), (-0.36, y0 - 0.1, 1.15), (x1, 0.6, 0.75), (-0.8, y0, 0.8)],
    )


def archery_range(k):
    """Open timber hall on stone piers with butts in the yard."""
    st = k.style
    k.box(-1.4, 1.4, -1.36, 1.3, 0, 0.025, st['dirt'], 'base')
    x0, x1, y0, y1, z, rise = -1.2, 1.2, 0.3, 1.2, 0.72, 0.62
    k.box(x0, x1, y0, y1, 0.025, 0.07, st['plank'], 'base')
    k.wall((x1, y1), (x0, y1), 0, z, st['wall'], ())
    D = y1 - y0
    k.wall((x1, y0 + 0.003), (x1, y1 - 0.003), 0, z, st['wall'], [win(D * 0.32, 0.22, 0.14, 0.34), win(D * 0.7, 0.22, 0.14, 0.34, lit=True)], peak=rise)
    k.wall((x0, y1 - 0.003), (x0, y0 + 0.003), 0, z, st['wall'], (), peak=rise)
    n = 5
    for i in range(n + 1):
        x = x0 + 0.05 + (x1 - x0 - 0.1) * i / n
        k.box(x - 0.055, x + 0.055, y0 - 0.055, y0 + 0.055, 0, 0.2, st['trim'], 'wall', 0.01)
        k.beam((x, y0, 0.2), (x, y0, z), 0.055, st['beam'])
        if i < n:
            w = (x1 - x0 - 0.1) / n
            k.beam((x, y0, z - 0.17), (x + 0.15, y0, z - 0.03), 0.032, st['beam'])
            k.beam((x + w, y0, z - 0.17), (x + w - 0.15, y0, z - 0.03), 0.032, st['beam'])
    k.beam((x0, y0, z - 0.02), (x1, y0, z - 0.02), 0.07, st['beam'])
    k.gable_roof(x0, x1, y0, y1, z, rise, 'x', over=0.1, mat='shingle')
    k.coping(x0, x1, y0, y1, z, rise, 'x', x1 + 0.03)
    k.pinnacle(x1 + 0.03, (y0 + y1) / 2, z + rise + 0.03, 0.22)
    k.buttress(x1, y0 + 0.06, 1, 0, 0.66, d=0.13, pinnacle=0.22)
    k.buttress(x1, y1 - 0.06, 1, 0, 0.66, d=0.13, pinnacle=0.22)
    # Bows and quivers on the back wall, benches.
    for i in range(4):
        x = -0.9 + i * 0.5
        k.beam((x, y1 - 0.13, 0.25), (x + 0.03, y1 - 0.13, 0.62), 0.02, st['plank'], 'prop')
    k.box(-0.95, -0.35, 0.5, 0.62, 0.17, 0.2, st['plank'], 'prop')
    k.box(0.2, 0.8, 0.5, 0.62, 0.17, 0.2, st['plank'], 'prop')
    face = math.radians(-45)
    for x, y, r in ((-1.0, -0.35, 0.2), (-0.35, -0.75, 0.2), (0.35, -1.0, 0.18)):
        k.target(x, y, 0.3, r, face)
    d = (math.cos(face), math.sin(face))
    for x, y, h in ((-1.0, -0.35, 0.33), (-0.97, -0.38, 0.26), (-0.35, -0.75, 0.36)):
        k.beam((x + d[0] * 0.06, y + d[1] * 0.06, h), (x + d[0] * 0.24, y + d[1] * 0.24, h + 0.02), 0.011, st['white'], 'prop')
    for x, y in ((0.95, -0.1), (1.08, -0.2)):
        k.cone(x, y, 0.02, 0.2, 0.065, 0.07, 10, st['plank'], 'prop')
        k.tufts([(x, y, 0.15, 1)], 0.2, st['white'], 9, 0.035, 0.005)
    k.fence((-1.34, y0 - 0.05), (-1.34, -1.3))
    k.fence((-1.34, -1.3), (0.75, -1.3))
    k.fence((1.34, -0.5), (1.34, y0 - 0.05))
    k.banner((x1, y0), (x1, y1), D * 0.51, z + 0.2, 0.16, 0.48)
    for i in (1, 3):
        x = x0 + 0.05 + (x1 - x0 - 0.1) * (i + 0.5) / n
        k.banner((x0, y0 - 0.02), (x1, y0 - 0.02), x - x0, z - 0.02, 0.17, 0.36)
    return dict(
        size=3, height=z, body=(x0, x1, y0, y1), flag=None,
        cuts=[
            [((0.5, y0 + 0.1, 1.0), 0.32)],
            [((0.65, y0 + 0.15, 1.05), 0.62), ((-0.9, y0 + 0.2, 1.05), 0.4)],
        ],
        rubble=[
            [(0.55, y0 - 0.22, 0.22, 0.07, 12, 3)],
            [(0.6, y0 - 0.2, 0.38, 0.15, 30, 7), (-0.85, y0 - 0.15, 0.22, 0.08, 12, 3)],
        ],
        fires=[(0.5, y0, 0.75), (-0.5, y0, 0.8), (x1, 0.6, 0.6), (-0.1, 0.6, 1.2)],
    )


def stable(k):
    """Long stone stable with open pointed stalls, hayloft and paddock."""
    st = k.style
    k.box(-1.4, 1.4, -1.36, 1.3, 0, 0.025, st['dirt'], 'base')
    x0, x1, y0, y1, z, rise = -1.25, 1.2, 0.05, 1.15, 0.62, 0.78
    L, D = x1 - x0, y1 - y0
    stalls = [dict(s=L * (i + 0.5) / 4, z=0.02, w=0.36, h=0.48, kind='open') for i in range(4)]
    right = [dict(s=D * 0.5, z=0.02, w=0.4, h=0.52, kind='gate'), win(D * 0.5, 0.78, 0.2, 0.26, square=True, lit=True)]
    shell(k, x0, x1, y0, y1, 0, z, stalls, right, 'x', rise)
    k.box(x0 + 0.1, x1 - 0.1, y0 + 0.1, y1 - 0.1, 0.02, 0.05, st['straw'], 'base')
    for i in range(4):
        s = x0 + L * (i + 0.5) / 4
        k.box(s - 0.17, s + 0.17, y0 + 0.03, y0 + 0.06, 0.02, 0.2, st['plank'], 'door')
    for i in range(1, 4):
        k.box(x0 + L * i / 4 - 0.02, x0 + L * i / 4 + 0.02, y0 + 0.1, y1 - 0.15, 0.02, 0.35, st['plank'], 'prop')
    k.gable_roof(x0, x1, y0, y1, z, rise, 'x', over=0.12, thick=0.07, mat='thatch')
    k.coping(x0, x1, y0, y1, z, rise, 'x', x1 + 0.03)
    k.pinnacle(x1 + 0.03, (y0 + y1) / 2, z + rise + 0.03, 0.22)
    for i in range(5):
        k.buttress(x0 + 0.05 + (L - 0.1) * i / 4, y0, 0, -1, 0.5, w=0.09, d=0.11)
    k.beam((x1 - 0.05, (y0 + y1) / 2, 1.14), (x1 + 0.32, (y0 + y1) / 2, 1.14), 0.04, st['beam'], 'beam')
    k.beam((x1 + 0.28, (y0 + y1) / 2, 0.8), (x1 + 0.28, (y0 + y1) / 2, 1.13), 0.01, st['straw'], 'prop')
    # Hay, trough, fence.
    r = k.rnd
    for x, y, z0 in ((-1.05, -0.45, 0), (-0.78, -0.5, 0), (-0.92, -0.45, 0.17)):
        k.box(x - 0.14, x + 0.14, y - 0.09, y + 0.09, z0 + 0.02, z0 + 0.18, st['straw'], 'prop', 0.008)
    k.tufts([(-0.9 + r.uniform(-0.35, 0.35), -0.6 + r.uniform(-0.15, 0.15), 0.02, r.uniform(0.3, 0.7)) for _ in range(60)], 0.08, st['straw'], 4, 0.04, 0.006)
    k.box(0.3, 0.8, -0.75, -0.57, 0.02, 0.15, st['fieldstone'], 'prop')
    k.box(0.33, 0.77, -0.72, -0.6, 0.15, 0.155, k.mat('water', None, (0.03, 0.07, 0.09), rough=0.05, grime=0), 'prop')
    k.fence((-1.34, y0 - 0.1), (-1.34, -1.3))
    k.fence((-1.34, -1.3), (1.34, -1.3))
    k.fence((1.34, -1.3), (1.34, -0.35))
    k.banner((x0, y0), (x1, y0), L * 0.25, 0.6, 0.13, 0.38, off=0.13)
    k.banner((x0, y0), (x1, y0), L * 0.75, 0.6, 0.13, 0.38, off=0.13)
    k.banner((x1, y0), (x1, y1), D * 0.18, 0.72, 0.13, 0.42)
    k.banner((x1, y0), (x1, y1), D * 0.82, 0.72, 0.13, 0.42)
    return dict(
        size=3, height=z, body=(x0, x1, y0, y1), flag=None,
        cuts=[
            [((-0.45, y0 + 0.1, 0.95), 0.33)],
            [((0.45, y0 + 0.2, 1.05), 0.66), ((-0.95, y0 + 0.2, 1.0), 0.42)],
        ],
        rubble=[
            [(-0.4, y0 - 0.25, 0.22, 0.07, 12, 3)],
            [(0.45, y0 - 0.28, 0.38, 0.16, 32, 6), (-0.95, y0 - 0.2, 0.2, 0.09, 12, 2)],
        ],
        fires=[(-0.45, y0, 0.7), (0.5, y0, 0.75), (x1, 0.5, 0.6), (0.1, 0.5, 1.25)],
    )


def tower(k):
    """Slim watchtower with battered base, gargoyles and open fighting deck."""
    st = k.style
    a, h = 0.3, 1.5
    k.box(-0.44, 0.44, -0.44, 0.44, 0, 0.05, st['paving'], 'base')
    k.box(-0.4, 0.4, -0.4, 0.4, 0, 0.3, st['wall'], 'wall', 0.09)
    front = [win(a, 0.72, 0.1, 0.27, lit=True), win(a, 1.14, 0.11, 0.26)]
    right = [win(a, 0.55, 0.09, 0.24), win(a, 1.14, 0.11, 0.26)]
    shell(k, -a, a, -a, a, 0, h, front, right)
    k.wall((-0.13, -0.41), (0.13, -0.41), 0, 0.4, st['wall2'], [dict(s=0.13, z=0.04, w=0.16, h=0.3, kind='door', frame=0.02)], thick=0.14)
    k.box(-a - 0.025, a + 0.025, -a - 0.025, a + 0.025, 1.04, 1.075, st['trim'], 'trim')
    k.box(-a + 0.06, a - 0.06, -a + 0.06, a - 0.06, h - 0.06, h, st['plank'], 'floor')
    k.crenels(-a, a, -a, a, h, st['wall'], h=0.12, w=0.11, gap=0.075)
    for dx, dy in ((-1, -1), (1, -1), (1, 1)):
        k.gargoyle(dx * a, dy * a, h - 0.05, dx, dy, 0.11)
    k.banner((-a, -a), (a, -a), 0.1, 1.42, 0.11, 0.5)
    k.banner((-a, -a), (a, -a), 0.5, 1.42, 0.11, 0.5)
    k.banner((a, -a), (a, a), 0.1, 1.42, 0.11, 0.5)
    k.banner((a, -a), (a, a), 0.5, 1.42, 0.11, 0.5)
    return dict(
        size=1, height=h, body=(-a, a, -a, a), flag=(0, 0, h + 0.02),
        cuts=[[((0.28, -0.25, 1.55), 0.24)], [((0.22, -0.2, 1.6), 0.5), ((-0.3, -0.3, 0.75), 0.2)]],
        rubble=[[(0.3, -0.42, 0.13, 0.05, 9, 0)], [(0.28, -0.42, 0.24, 0.12, 24, 2), (-0.36, -0.4, 0.14, 0.07, 10, 1)]],
        fires=[(0.2, -0.3, 1.2), (-0.1, -0.3, 0.8), (0.3, 0, 0.8), (0, 0, 1.4)],
    )


BUILDINGS = {
    'town_center': town_center, 'town_hall': town_hall, 'house': house, 'farm': farm,
    'barracks': barracks, 'archery_range': archery_range, 'stable': stable, 'tower': tower,
}


def scene_for(tex, name, stage, samples):
    """stage: ok, hurt, ruin or build0..build3; farms use <food 0-4>-<burnt 0-2>."""
    if name == 'farm':
        food, burnt = (int(v) for v in stage.split('-'))
        level = burnt - 1 if burnt else None

        def build(k):
            return farm(k, food / 4, burnt)
    else:
        build = BUILDINGS[name]
        level = {'hurt': 0, 'ruin': 1}.get(stage)
    k = Scene(tex, 1, samples)
    gothic_style(k)
    spec = build(k)
    if level is not None:  # soot in the materials needs the cut positions, so build again with them
        k = Scene(tex, 1, samples)
        k.cuts = spec['cuts'][level]
        gothic_style(k)
        build(k)
        k.damage(DAMAGE if level == 0 else {t: f * (1.15 if t in ('wall', 'trim') else 1.0) for t, f in DAMAGE.items()})
        for x, y, r, h, n, beams in spec['rubble'][level]:
            k.rubble(x, y, r, h, n, beams)
    if stage.startswith('build'):
        n = int(stage[5:])
        k.drop({'cloth', 'glass', 'roof', 'prop', 'spire'} | ({'rafter', 'spire_frame'} if n < 3 else set()))
        if n < 3:
            k.cut_above((0.09, 0.36, 0.7)[n] * spec['height'], {'wall', 'trim', 'door', 'floor', 'beam'})
        x0, x1, y0, y1 = spec['body']
        if n:
            k.scaffold(x0, x1, y0, y1, (0, 0.45, 0.75, 0.95)[n] * spec['height'])
    k.ground()
    k.finish()
    return k, spec
