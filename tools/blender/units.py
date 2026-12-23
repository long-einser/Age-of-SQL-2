"""Animated unit sheets: one row per screen direction (0 = right, then clockwise in 45 degree steps), one column per frame."""
import math

import numpy as np
from mathutils import Matrix, Vector

from figure import SHOULDER, Batch, Figure, style, v3
from kit import PX_PER_UNIT, Scene

DIRS = 8
# The scale makes a person slightly shorter than the 0.44 tile doors in buildings.py.
HUMAN = dict(w=52, h=38, ax=22, ay=29, scale=0.405)
RIDER = dict(w=70, h=52, ax=30, ay=39, scale=0.405)
FRAMES = {'idle': 4, 'walk': 8, 'attack': 8, 'gather': 8, 'build': 6}


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def swing(p, rest, raised, hit):
    """Slow wind-up, fast strike, recovery."""
    if p < 0.5:
        return rest + (raised - rest) * smooth(p / 0.5)
    if p < 0.65:
        return raised + (hit - raised) * smooth((p - 0.5) / 0.15)
    return hit + (rest - hit) * smooth((p - 0.65) / 0.35)


def blade(fig, grip, d, start, end, width, mat='steel'):
    """Flat double-edged blade in the plane of d and the vertical."""
    q = Vector((-d.z, 0, d.x))
    length = end - start
    ridge = v3(0, 0.007, 0)
    a, b, tip = grip + d * start, grip + d * (start + length * 0.86), grip + d * end
    pts = [a - q * width, b - q * width * 0.7, tip, b + q * width * 0.7, a + q * width]
    fig.slab([p - ridge for p in pts], ridge * 2, mat)
    fig.bar(a, b, 0.018, 'plate', width * 0.5)


def tool(fig, grip, ang, length, head):
    """A shaft swung in the x-z plane; angle 0 points forward, positive up."""
    d = v3(math.cos(ang), 0, math.sin(ang))
    q = v3(-d.z, 0, d.x)
    g = Vector(grip)
    tip = g + d * length
    fig.tube([(g - d * 0.13, 0.012), (g, 0.014), (tip + d * 0.02, 0.013)], 'wood', n=8)
    t = v3(0, 0.013, 0)
    if head == 'axe':
        edge = [(-0.035, 0.03), (0.035, 0.03), (0.03, -0.03), (0.075, -0.115), (0.045, -0.142), (0.0, -0.150), (-0.045, -0.142), (-0.085, -0.115), (-0.03, -0.03)]
        fig.slab([tip + d * x + q * y - t for x, y in edge], t * 2, 'steel')
    elif head == 'pick':
        curve = [tip + q * 0.17 * s - d * 0.055 * s * s for s in (-1, -0.5, 0, 0.5, 1)]
        fig.tube([(p, r) for p, r in zip(curve, (0.004, 0.013, 0.02, 0.013, 0.004))], 'steel', n=6)
    elif head == 'hammer':
        fig.bar(tip - q * 0.06, tip + q * 0.05, 0.05, 'plate')
    elif head == 'sickle':
        arc = [tip + d * 0.13 * math.sin(a) - q * 0.12 * (1 - math.cos(a)) for a in (0, 0.6, 1.2, 1.9, 2.6)]
        fig.loft([(p, 0.004, r) for p, r in zip(arc, (0.016, 0.018, 0.016, 0.012, 0.003))], 'steel', n=6)


def belt(fig, dz, off, buckle='gold'):
    fig.shell(dz - 0.017, dz + 0.017, 'leather', off, nz=3)
    x = fig.surface(0.0, dz, off)
    fig.bar(Vector(x) - v3(0.004, 0, 0), Vector(x) + v3(0.008, 0, 0), 0.036, buckle, 0.036)


def open_helm(fig, c):
    """Riveted helmet with a brow band, crossing ribs, a nasal and cheek guards."""
    fig.dome(c + v3(-0.004, 0, 0.012), [(0.071, 0.0), (0.071, 0.028), (0.060, 0.060), (0.036, 0.084), (0.010, 0.097), (0.0, 0.104)], 'plate', 1.13)
    fig.dome(c + v3(-0.004, 0, 0.012), [(0.0735, -0.004), (0.0755, 0.006), (0.0735, 0.018)], 'gold', 1.13)
    for a in (0, math.pi / 2):
        rib = [((math.cos(a) * r * 1.13 * s, math.sin(a) * r * s, z)) for s, r, z in ((1, 0.074, 0.018), (1, 0.063, 0.061), (1, 0.036, 0.087), (1, 0.0, 0.105), (-1, 0.036, 0.087), (-1, 0.063, 0.061), (-1, 0.074, 0.018))]
        fig.tube([(c + v3(-0.004, 0, 0.012) + Vector(p), 0.0065) for p in rib], 'gold', n=6)
    fig.bar(c + v3(0.079, 0, 0.022), c + v3(0.082, 0, -0.024), 0.014, 'plate', 0.008)
    for s in (-1, 1):
        fig.loft([(c + v3(0.016, 0.060 * s, 0.014), 0.007, 0.026), (c + v3(0.026, 0.057 * s, -0.030), 0.006, 0.022), (c + v3(0.034, 0.047 * s, -0.058), 0.005, 0.010)], 'plate', n=10)


def coif(fig):
    """Mail over neck and shoulders."""
    c = v3(0.0, 0, fig.hip)
    fig.loft([(c + v3(0, 0, 0.300), 0.128, 0.094), (c + v3(0, 0, 0.342), 0.104, 0.080), (c + v3(0.002, 0, 0.385), 0.062, 0.064), (c + v3(0.004, 0, 0.430), 0.059, 0.066), (c + v3(0.0, 0, 0.478), 0.061, 0.066)], 'mail', n=22, cap=False)


def pauldrons(fig, y=0.146):
    for s in (-1, 1):
        c = v3(0.0, y * s, fig.hip + SHOULDER + 0.012)
        for i in range(3):
            fig.dome(c + v3(0, 0.012 * i * s, -0.024 * i), [(0.057, -0.018), (0.056, 0.002), (0.044, 0.026), (0.020, 0.040), (0, 0.043)] if i == 0 else [(0.060, -0.018), (0.059, 0.004)], 'plate', 1.05, 14)


def surcoat(fig, skirt, panel=0.95):
    """Player-coloured tabard with a golden hem, front and back."""
    for u, w in ((0, panel), (math.pi, panel)):
        fig.shell(-0.02 - skirt, 0.345, 'team', 0.017, (u, w), folds=0.006, nz=22, nu=26)
        fig.shell(-0.02 - skirt - 0.004, 0.0 - skirt, 'gold', 0.021, (u, w), folds=0.006, nz=3, nu=26)
    for s in (-1, 1):
        for u in (0, math.pi):
            fig.strap([(u + s * panel, -0.02 - skirt), (u + s * panel, 0.1), (u + s * panel, 0.3)], 0.0, 'gold')


def round_shield(fig, c, face, r=0.145):
    """Quartered round shield; `face` is the outward direction."""
    f = Vector(face).normalized()
    s = f.cross(v3(0, 0, 1)).normalized()
    up = s.cross(f)

    def ring(a, rad, h):
        return c + (s * math.cos(a) + up * math.sin(a)) * rad + f * h

    n = 8
    for q in range(4):
        arc = [q * math.pi / 2 + i / n * math.pi / 2 for i in range(n + 1)]
        rows = [[ring(a, r * k, 0.030 * (1 - k * k)) for a in arc] for k in (0.0, 0.35, 0.7, 1.0)]
        co = np.array([tuple(p) for row in rows for p in row])
        fig.put('team' if q % 2 == 0 else 'white', co, [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(3) for i in range(n)])
    rim = [ring(i / 28 * math.tau, r, 0) for i in range(29)]
    fig.tube([(p, 0.0095) for p in rim], 'plate', n=6, sub=1, cap=False)
    fig.slab([ring(i / 20 * math.tau, r * 0.98, -0.012) for i in range(20)], f * 0.008, 'wood')
    fig.tube([(c + f * 0.018, 0.040), (c + f * 0.034, 0.034), (c + f * 0.050, 0.016)], 'plate', n=14)
    for i in range(8):
        fig.ball(ring((i + 0.5) / 8 * math.tau, r * 0.86, 0.012), 0.0085, 'gold', 6, 4)


def human(fig, kind, anim, p, carry=None):
    s, c = math.sin(p * math.tau), math.cos(p * math.tau)
    lf = lb = 0.0
    bf = bb = 0.05
    bob = lean = 0.0
    working = anim in ('gather', 'build') or (kind == 'villager' and anim == 'attack')
    if anim == 'walk':
        lf, lb = 0.52 * s, -0.52 * s
        bf, bb = 0.12 + 0.85 * max(0, c), 0.12 + 0.85 * max(0, -c)
        bob, lean = 0.018 * abs(c) - 0.016, 0.06
    elif anim == 'idle':
        bob = 0.004 * s - 0.004
        lf, lb = 0.13, -0.10
        bf, bb = 0.10, 0.04
    else:
        lf, lb, bf, bb = 0.42, -0.34, 0.34, 0.10
        bob = -0.024
    strike = swing(p, 0, -1, 1) if anim in ('attack', 'gather', 'build') else 0
    if working:
        lean = 0.16 + 0.14 * strike
    elif anim == 'attack' and kind == 'swordsman':
        lean = 0.1 + 0.16 * strike
    hip = fig.hip = 0.502 + bob
    fig.lean, fig.stride = lean, (math.tan(lf), math.tan(lb))
    legs = {
        'villager': ('team', 'boot', 'wrap'), 'swordsman': ('mail', 'boot', 'fur'),
        'archer': ('trousers', 'boot', 'leather'), 'crossbowman': ('trousers', 'boot', 'wrap'),
    }[kind]
    for side, a, b in ((-1, lf, bf), (1, lb, bb)):
        fig.leg(side, a, b, *legs, greave='plate' if kind == 'swordsman' else None, thick=0.006 if kind == 'villager' else 0.0)
    base = fig.m
    fig.m = base @ Matrix.Translation((0, 0, hip)) @ Matrix.Rotation(lean, 4, 'Y') @ Matrix.Translation((0, 0, -hip))
    sh = hip + 0.265
    top = hip + 0.31
    fig.shell(0.33, 0.43, 'skin', nz=6, nu=18)

    if kind == 'villager':
        fig.shell(-0.13, 0.366, 'team', 0.002, folds=0.004, nz=16)
        fig.shell(-0.085, 0.338, 'jerkin', 0.017, folds=0.004, nz=18, jag=0.006)
        for z in (0.17, 0.215, 0.26):
            fig.bar(Vector(fig.surface(-0.16, z, 0.015)), Vector(fig.surface(0.16, z + 0.018, 0.015)), 0.008, 'wrap')
        belt(fig, 0.055, 0.025)
        fig.loft([(Vector(fig.surface(1.15, 0.035, 0.03)), 0.026, 0.020), (Vector(fig.surface(1.15, -0.03, 0.04)), 0.034, 0.026)], 'leather')
        fig.head(beard=0.55)
        dress = dict(upper='team', lower=None, sleeve=0.42, wrap='wrap')
    elif kind == 'swordsman':
        fig.shell(-0.20, 0.366, 'mail', 0.008, folds=0.004, nz=20)
        surcoat(fig, 0.215)
        belt(fig, 0.06, 0.030)
        fig.strap([(-0.75, 0.30), (0.0, 0.19), (0.95, 0.07)], 0.030, 'leather', 0.027)
        coif(fig)
        pauldrons(fig)
        open_helm(fig, fig.head(beard=0.35, cap=False))
        dress = dict(upper='mail', lower='mail', hand_mat='leather', wrap='leather')
    elif kind == 'archer':
        fig.shell(-0.17, 0.366, 'team', 0.006, folds=0.007, nz=20)
        fig.shell(-0.185, -0.163, 'gold', 0.009, folds=0.007, nz=3)
        fig.shell(0.075, 0.325, 'jerkin', 0.015, folds=0.002, nz=12)
        belt(fig, 0.06, 0.024)
        fig.strap([(-0.85, 0.31), (0.0, 0.2), (0.95, 0.08)], 0.026, 'leather', 0.024)
        z = v3(0, 0, hip)
        fig.loft([(z + v3(0, 0, 0.292), 0.142, 0.108), (z + v3(0, 0, 0.335), 0.118, 0.092), (z + v3(0.002, 0, 0.385), 0.064, 0.066)], 'green', n=22, cap=False, ripple=0.03)
        head = fig.head('dark_hair', beard=0.12)

        def hood(u):
            a = np.arctan2(u[:, 1], u[:, 0])
            open_face = (np.cos(a) > 0.62) & (u[:, 2] < 0.62)
            u[open_face, 0] = 0.52
            u[open_face, 1] *= 1.10
            u[:, 0] -= 0.35 * np.clip(u[:, 2], 0, 1) ** 3
            return u

        fig.ball(head + v3(-0.012, 0, 0.0), (0.080, 0.069, 0.096), 'green', 28, 14, shape=hood)
        fig.loft([(head + v3(-0.05, 0, 0.055), 0.036, 0.034), (head + v3(-0.105, 0, 0.03), 0.02, 0.02), (head + v3(-0.13, 0, -0.03), 0.006, 0.006)], 'green', n=10)
        lo, hi = v3(-0.115, 0.055, hip + 0.06), v3(-0.128, -0.065, hip + 0.335)
        fig.tube([(lo, 0.030), (lo.lerp(hi, 0.5), 0.034), (hi, 0.037)], 'leather', n=12)
        fig.tube([(lo.lerp(hi, 0.93), 0.041), (hi, 0.041)], 'gold', n=12, sub=1)
        ax = (hi - lo).normalized()
        for i, (dx, dy) in enumerate(((0, 0), (0.016, 0.012), (-0.014, 0.014), (0.012, -0.016), (-0.012, -0.012))):
            root = hi + v3(dx, dy, 0)
            fig.bar(root, root + ax * (0.085 + 0.008 * (i % 3)), 0.006, 'wood')
            fig.bar(root + ax * 0.035, root + ax * (0.085 + 0.008 * (i % 3)), 0.020, 'white', 0.012)
        dress = dict(upper='team', lower='linen', hand_mat='skin', wrap='leather')
    else:
        fig.shell(-0.19, 0.366, 'gambeson', 0.012, folds=0.003, nz=20)
        surcoat(fig, 0.11, 0.78)
        belt(fig, 0.06, 0.030)
        coif(fig)
        head = fig.head('dark_hair', beard=0.18, cap=False)
        fig.dome(head + v3(-0.006, 0, 0.032), [(0.108, -0.012), (0.098, 0.002), (0.074, 0.012), (0.071, 0.030), (0.060, 0.058), (0.034, 0.078), (0.0, 0.086)], 'plate', 1.1, 22)
        fig.dome(head + v3(-0.006, 0, 0.032), [(0.106, -0.014), (0.1105, -0.010), (0.106, -0.006)], 'iron', 1.1, 22, 1)
        fig.dome(head + v3(-0.006, 0, 0.032), [(0.0745, 0.014), (0.0765, 0.021), (0.0740, 0.028)], 'leather', 1.1, 20, 1)
        fig.loft([(v3(-0.09, -0.115, hip + 0.03), 0.028, 0.022), (v3(-0.09, -0.125, hip - 0.09), 0.036, 0.026)], 'leather')
        for i in range(4):
            fig.bar(v3(-0.108 + i * 0.012, -0.115, hip + 0.03), v3(-0.108 + i * 0.012, -0.112, hip + 0.075), 0.010, 'white')
        dress = dict(upper='gambeson', lower='gambeson', hand_mat='leather', wrap=None)

    def arms(right, left):
        fig.arm(-1, right, **dress)
        fig.arm(1, left, **dress)

    wag = 0.13 * s if anim == 'walk' else 0.0
    if working:
        # strike -1 = raised, +1 = hit
        ang = 0.55 - 0.95 * strike if strike > 0 else 0.55 - 1.45 * strike
        grip = v3(0.24 + 0.05 * strike, -0.03, sh - 0.07 - 0.16 * strike)
        if anim == 'build' or anim == 'attack':
            arms(grip, (0.16, 0.13, hip + 0.08))
            tool(fig, grip, ang, 0.2 if anim == 'build' else 0.19, 'hammer' if anim == 'build' else 'axe')
        elif carry == 'food':
            a = strike * 0.9
            grip = v3(0.27, -0.1 + 0.1 * a, hip + 0.02)
            arms(grip, (0.28, 0.12, hip))
            tool(fig, grip, -0.35 + 0.3 * a, 0.07, 'sickle')
        else:
            d = v3(math.cos(ang), 0, math.sin(ang))
            arms(grip + d * 0.1, grip - d * 0.06 + v3(0, 0.03, 0))
            tool(fig, grip, ang, 0.32, 'axe' if carry == 'wood' else 'pick')
    elif kind == 'villager':
        if carry == 'wood':
            arms((0.13, -0.13, top + 0.03), (0.05 - wag, 0.2, hip - 0.02))
            for i in range(4):
                y, z = -0.125 - (i % 2) * 0.062, top + 0.065 + (i // 2) * 0.056
                fig.tube([(v3(-0.25 + 0.02 * i, y, z), 0.031), (v3(0.25 - 0.015 * i, y, z), 0.028)], 'wood', n=9)
                fig.ball(v3(0.272 - 0.015 * i, y, z), (0.004, 0.022, 0.022), 'straw', 8, 5)
            for x in (-0.12, 0.13):
                fig.tube([(v3(x, -0.157 + 0.078 * math.cos(a), top + 0.093 + 0.070 * math.sin(a)), 0.007) for a in np.linspace(0, math.tau, 13)], 'wrap', n=6, sub=1, cap=False)
        elif carry:
            arms((0.185, -0.115, hip + 0.10), (0.185, 0.115, hip + 0.10))
            o = v3(0.215, 0, hip + 0.05)
            fig.dome(o, [(0.0, 0.0), (0.085, 0.002), (0.105, 0.055), (0.116, 0.105)], 'straw', 1.0, 20)
            fig.tube([(o + v3(0.116 * math.cos(a), 0.116 * math.sin(a), 0.105), 0.010) for a in np.linspace(0, math.tau, 17)], 'wrap', n=6, sub=1, cap=False)
            goods, size, squash = {'food': ('berry', 0.030, 1.0), 'gold': ('nugget', 0.040, 0.8), 'stone': ('stone', 0.046, 0.8)}[carry]
            for i in range(15 if carry == 'food' else 10):
                a, r = i * 2.4, 0.085 * math.sqrt((i + 0.3) / (15 if carry == 'food' else 10))
                fig.ball(o + v3(r * math.cos(a), r * math.sin(a), 0.135 - r * 0.35), (size, size * 0.9, size * squash), goods, 8 if carry == 'food' else 6, 5)
        else:
            arms((0.05 - wag * 1.3, -0.205, hip - 0.03), (0.05 + wag * 1.3, 0.205, hip - 0.03))
    elif kind == 'swordsman':
        if anim == 'attack':
            ang = 0.9 - 1.25 * strike if strike > 0 else 0.9 - 1.1 * strike
            grip = v3(0.2 + 0.1 * strike, -0.16, sh + 0.02 - 0.14 * strike)
        else:
            ang, grip = 1.0, v3(0.17 - wag * 0.4, -0.20, hip + 0.06)
        shield = v3(0.185, 0.165, hip + 0.135)
        arms(grip, shield - v3(0.045, 0.01, 0))
        d = v3(math.cos(ang), 0, math.sin(ang))
        q = v3(-d.z, 0, d.x)
        fig.tube([(grip - d * 0.055, 0.012), (grip + d * 0.045, 0.012)], 'leather', n=8, sub=1)
        fig.ball(grip - d * 0.070, 0.018, 'gold', 8, 6)
        fig.tube([(grip + d * 0.045 - q * 0.072, 0.009), (grip + d * 0.050, 0.013), (grip + d * 0.045 + q * 0.072, 0.009)], 'gold', n=8, sub=2)
        blade(fig, grip, d, 0.055, 0.47, 0.027)
        round_shield(fig, shield, (0.90, 0.42, 0.10))
    elif kind == 'archer':
        aim = anim == 'attack'
        pull = (smooth(p / 0.45) if p < 0.45 else 1.0 if p < 0.62 else 0.0) if aim else 0
        bow = v3(0.34, 0.06, sh + 0.02) if aim else v3(0.12 + wag * 0.6, 0.23, hip + 0.02)
        nock = bow + v3(-0.08 - 0.21 * pull, -0.02, 0) if aim else bow + v3(-0.07, 0, 0)
        arms(nock if aim else (0.04 - wag, -0.205, hip - 0.03), bow)
        tilt = 0.0 if aim else 0.45
        up, fw = v3(math.sin(tilt), 0, math.cos(tilt)), v3(math.cos(tilt), 0, -math.sin(tilt))
        ends = np.linspace(-1, 1, 9)
        limb = [bow + up * 0.34 * t - fw * (0.1 + 0.05 * pull) * t * t for t in ends]
        fig.tube([(q, 0.013 - 0.008 * abs(t)) for q, t in zip(limb, ends)], 'wood', n=8)
        fig.tube([(bow - up * 0.035, 0.017), (bow + up * 0.035, 0.017)], 'leather', n=8, sub=1)
        for e in (limb[0], limb[-1]):
            fig.bar(e, nock if aim else (limb[0] + limb[-1]) / 2, 0.005, 'white')
        if aim and p < 0.62:
            fig.bar(nock, nock + v3(0.4, 0.02, 0), 0.010, 'wood')
            fig.bar(nock, nock + v3(0.06, 0.003, 0), 0.022, 'white', 0.012)
            fig.tube([(nock + v3(0.39, 0.02, 0), 0.012), (nock + v3(0.43, 0.022, 0), 0.002)], 'steel', n=6, sub=1)
    else:
        aim = anim == 'attack' and p < 0.5
        if aim or anim != 'attack':
            c0 = v3(0.14, -0.03, sh + 0.045) if aim else v3(0.15, -0.03, hip + 0.10 + wag * 0.05)
            d = v3(1, 0, 0.0 if p < 0.3 else 0.18).normalized() if aim else v3(0.86, 0.3, 0.25).normalized()
        else:
            c0, d = v3(0.2, 0, hip + 0.05), v3(0.45, 0, -0.9).normalized()
        front = c0 + d * 0.27
        crank = 0.05 * math.sin((p - 0.5) * 4 * math.tau) if anim == 'attack' and not aim else 0
        arms(c0 + v3(-0.02, -0.03, 0.02 + crank), c0 + d * 0.16 + v3(0, 0.03, -0.01 - crank))
        fig.loft([(c0 - d * 0.12, 0.018, 0.034), (c0 - d * 0.03, 0.018, 0.022), (c0 + d * 0.12, 0.020, 0.022), (front, 0.016, 0.018)], 'wood', n=8)
        drawn = 0.09 if (p < 0.3 or anim != 'attack') else 0.03
        bow = [front + v3(0, 0.2 * t, 0) - d * drawn * abs(t) ** 1.6 for t in (-1, -0.6, -0.25, 0, 0.25, 0.6, 1)]
        fig.tube([(q, r) for q, r in zip(bow, (0.007, 0.012, 0.015, 0.016, 0.015, 0.012, 0.007))], 'plate', n=8)
        for tip in (bow[0], bow[-1]):
            fig.bar(tip, c0 + d * (0.08 if drawn > 0.05 else 0.2) + v3(0, 0, 0.02), 0.006, 'white')
        ring = [front + d * (0.035 + 0.035 * math.cos(a)) + v3(0, 0.030 * math.sin(a), 0) for a in np.linspace(0, math.tau, 11)]
        fig.tube([(q, 0.005) for q in ring], 'iron', n=5, sub=1, cap=False)
    fig.m = base


def horse(fig, anim, p):
    """Returns the height of the back."""
    s, c = math.sin(p * math.tau), math.cos(p * math.tau)
    walk, rear = anim == 'walk', anim == 'attack'
    z = 0.68 + (0.03 * abs(s) if walk else 0.004 * s)
    for x, side, ph in ((0.29, -1, 0), (0.29, 1, 0.5), (-0.33, -1, 0.55), (-0.33, 1, 0.05)):
        w = (p + ph) * math.tau
        lifted = rear and x > 0 and side < 0
        a = 0.52 * math.sin(w) if walk else 0.4 if lifted else 0.03
        b = 0.75 * max(0, math.cos(w)) if walk else 0.8 if lifted else 0.0
        y = 0.095 * side
        hip = v3(x, y, z - 0.03)
        if x > 0:
            knee = hip + v3(math.sin(a), 0, -math.cos(a)) * 0.31
            fet = knee + v3(math.sin(a - b), 0, -math.cos(a - b)) * 0.24
            fig.loft([(hip, 0.070, 0.105), (hip.lerp(knee, 0.45), 0.052, 0.066), (hip.lerp(knee, 0.85), 0.036, 0.040), (knee, 0.037, 0.042), (knee.lerp(fet, 0.3), 0.024, 0.029), (knee.lerp(fet, 0.8), 0.022, 0.027), (fet, 0.028, 0.032)], 'horse')
        else:
            stifle = hip + v3(math.sin(a + 0.25), 0, -math.cos(a + 0.25)) * 0.19
            hock = stifle + v3(math.sin(a - 0.42 - b * 0.3), 0, -math.cos(a - 0.42 - b * 0.3)) * 0.20
            fet = hock + v3(math.sin(a + 0.06 - b), 0, -math.cos(a + 0.06 - b)) * 0.205
            fig.loft([(hip, 0.082, 0.140), (hip.lerp(stifle, 0.7), 0.072, 0.108), (stifle, 0.060, 0.080), (stifle.lerp(hock, 0.6), 0.036, 0.044), (hock, 0.033, 0.042), (hock.lerp(fet, 0.35), 0.024, 0.030), (hock.lerp(fet, 0.85), 0.023, 0.027), (fet, 0.028, 0.032)], 'horse')
        toe = fet + v3(0.032, 0, -0.035)
        fig.tube([(fet, 0.027), (toe, 0.029)], 'white' if x < 0 else 'horse')
        fig.tube([(toe, 0.034), (toe + v3(0.012, 0, -0.032), 0.041)], 'boot', sub=1)
    fig.loft([(v3(-0.47, 0, z + 0.035), 0.075, 0.095), (v3(-0.38, 0, z + 0.035), 0.148, 0.165), (v3(-0.24, 0, z + 0.025), 0.165, 0.178), (v3(-0.02, 0, z - 0.012), 0.170, 0.172), (v3(0.2, 0, z), 0.158, 0.180), (v3(0.34, 0, z + 0.015), 0.132, 0.165), (v3(0.42, 0, z + 0.02), 0.080, 0.105)], 'horse', n=22)
    nod = 0.03 * c if walk else 0.0
    poll = v3(0.66, 0, z + 0.44 + nod)
    fig.loft([(v3(0.28, 0, z + 0.07), 0.105, 0.165), (v3(0.42, 0, z + 0.18), 0.080, 0.132), (v3(0.54, 0, z + 0.31 + nod * 0.5), 0.057, 0.092), (poll + v3(-0.02, 0, -0.01), 0.046, 0.066)], 'horse', n=16)
    muzzle = poll + v3(0.20, 0, -0.20)
    fig.loft([(poll + v3(-0.02, 0, 0.0), 0.044, 0.060), (poll.lerp(muzzle, 0.25), 0.049, 0.067), (poll.lerp(muzzle, 0.6), 0.036, 0.045), (poll.lerp(muzzle, 0.88), 0.031, 0.035), (muzzle, 0.029, 0.030)], 'horse', n=14)
    up = v3(0.7, 0, 0.7)
    fig.loft([(poll + up * 0.052, 0.030, 0.018), (poll.lerp(muzzle, 0.35) + up * 0.052, 0.036, 0.018), (poll.lerp(muzzle, 0.75) + up * 0.026, 0.022, 0.014)], 'plate', n=12)
    fig.tube([(poll.lerp(muzzle, 0.18) + up * 0.066, 0.013), (poll.lerp(muzzle, 0.18) + up * 0.080, 0.006)], 'gold', n=8, sub=1)
    for side in (-1, 1):
        fig.loft([(poll + v3(-0.025, side * 0.030, 0.045), 0.018, 0.012), (poll + v3(-0.02, side * 0.036, 0.085), 0.016, 0.010), (poll + v3(-0.01, side * 0.034, 0.125), 0.003, 0.003)], 'horse', n=8)
        fig.ball(poll.lerp(muzzle, 0.33) + v3(0.012, side * 0.047, 0.012), 0.011, 'eye', 8, 5)
        bit = poll.lerp(muzzle, 0.82) + v3(0, side * 0.036, 0)
        fig.ball(bit, 0.013, 'gold', 8, 5)
        fig.tube([(bit, 0.007), (v3(0.42, side * 0.10, z + 0.27), 0.007), (v3(0.17, side * 0.05, z + 0.34), 0.007)], 'leather', n=6)
        fig.tube([(bit, 0.007), (poll + v3(-0.03, side * 0.05, 0.0), 0.007)], 'leather', n=6, sub=2)
    for t in (0.42, 0.80):
        o = poll.lerp(muzzle, t)
        r = 0.060 if t < 0.5 else 0.040
        fig.tube([(o + v3(0.707, 0, 0.707) * r * math.cos(a) + v3(0, 0.75 * r * math.sin(a), 0), 0.007) for a in np.linspace(0, math.tau, 13)], 'leather', n=6, sub=1, cap=False)
    for i in range(9):
        t = i / 8
        root = v3(0.27, 0, z + 0.235).lerp(poll + v3(-0.035, 0, 0.055), t) + v3(-0.035, 0, 0.025) * math.sin(t * math.pi)
        side = -1 if i % 2 else 1
        fig.loft([(root + v3(0.02, 0, 0), 0.016, 0.026), (root + v3(-0.015, side * 0.045, -0.035), 0.012, 0.028), (root + v3(0.0, side * 0.075, -0.115), 0.005, 0.012)], 'mane', n=8)
    fig.loft([(poll + v3(-0.03, 0, 0.06), 0.018, 0.018), (poll + v3(0.05, 0, 0.055), 0.02, 0.014), (poll + v3(0.09, 0, 0.0), 0.006, 0.006)], 'mane', n=8)
    tail = 0.07 * s if walk else 0.02 * s
    fig.loft([(v3(-0.49, 0, z + 0.12), 0.026, 0.026), (v3(-0.57, tail * 0.5, z + 0.05), 0.040, 0.036), (v3(-0.61, tail, z - 0.14), 0.052, 0.042), (v3(-0.61, tail * 1.6, z - 0.33), 0.034, 0.028), (v3(-0.63, tail * 1.9, z - 0.44), 0.006, 0.006)], 'mane', ripple=0.08)
    caparison(fig, z, p if walk else 0)
    return z


def caparison(fig, z, p):
    """Horse cloth over hindquarters and chest with a golden hem."""
    nu, nx = 44, 12
    for x0, x1, drop in ((-0.50, -0.13, 0.27), (0.13, 0.43, 0.25)):
        for mat, lo, hi, off in (('team', 0.0, 1.0, 0.0), ('gold', 0.93, 1.03, 0.004)):
            for side in ((0,) if mat == 'team' else (-1, 1)):
                t = np.linspace(-hi, hi, nu) if side == 0 else np.linspace(lo, hi, 4) * side
                x = np.linspace(x0, x1, nx)
                X, T = np.meshgrid(x, t, indexing='ij')
                over = np.clip(np.abs(T) / 0.5, 0, 1) * math.pi / 2
                low = np.clip(np.abs(T) - 0.5, 0, None) / 0.5
                taper = np.interp(X, (-0.50, -0.40, -0.24, 0.0, 0.2, 0.34, 0.43), (0.55, 0.89, 1.0, 1.0, 0.98, 0.86, 0.66))
                fold = 0.016 * low * np.sin(X * 42 + 2.5 * np.sin(T * 2 + p * math.tau))
                y = np.sign(T) * (np.sin(over) * (0.196 * taper + off) + 0.035 * low + fold)
                h = z + 0.030 + np.cos(over) * (0.192 * taper ** 0.35 + off) - low * drop
                co = np.stack([X + 0.02 * low * math.sin(p * math.tau), y, h], -1).reshape(-1, 3)
                rest = np.stack([X, X * 0, T * 0.4], -1).reshape(-1, 3)
                fig.put(mat, co, [(j * len(t) + i, j * len(t) + i + 1, (j + 1) * len(t) + i + 1, (j + 1) * len(t) + i) for j in range(nx - 1) for i in range(len(t) - 1)], rest)


def rider(fig, anim, p):
    z = horse(fig, anim, p)
    fig.loft([(v3(-0.15, 0, z + 0.205), 0.095, 0.045), (v3(-0.02, 0, z + 0.175), 0.105, 0.032), (v3(0.11, 0, z + 0.205), 0.085, 0.042)], 'leather', n=16)
    seat = z + 0.225
    strike = swing(p, 0, -1, 1) if anim == 'attack' else 0
    lean = 0.06 + 0.14 * max(0, strike)
    for side in (-1, 1):
        hip, knee, ankle = v3(0.0, 0.07 * side, seat), v3(0.18, 0.205 * side, seat - 0.10), v3(0.12, 0.225 * side, seat - 0.30)
        fig.loft([(hip, 0.066, 0.070), (hip.lerp(knee, 0.5), 0.062, 0.064), (knee, 0.050, 0.050)], 'mail')
        fig.loft([(knee, 0.050, 0.052), (knee.lerp(ankle, 0.35), 0.049, 0.052), (ankle, 0.034, 0.036)], 'plate')
        fig.ball(knee + v3(0.012, 0, 0.006), 0.050, 'plate', 12, 8)
        fig.loft([(ankle + v3(-0.03, 0, -0.018), 0.026, 0.026), (ankle + v3(0.03, 0.004 * side, -0.022), 0.031, 0.026), (ankle + v3(0.11, 0.012 * side, -0.03), 0.018, 0.013)], 'plate')
        stirrup = ankle + v3(0.035, 0, -0.045)
        fig.bar(stirrup + v3(0, -0.035, 0), stirrup + v3(0, 0.035, 0), 0.012, 'iron', 0.03)
        fig.bar(stirrup, v3(0.04, 0.17 * side, z + 0.10), 0.012, 'leather')
    base = fig.m
    fig.hip, fig.lean, fig.stride = seat, lean, (0.9, 0.9)
    fig.m = base @ Matrix.Translation((0, 0, seat)) @ Matrix.Rotation(lean, 4, 'Y') @ Matrix.Translation((0, 0, -seat))
    fig.shell(-0.07, 0.366, 'mail', 0.008, nz=14)
    surcoat(fig, 0.06)
    belt(fig, 0.06, 0.030)
    coif(fig)
    pauldrons(fig)
    head = fig.head(beard=0, cap=False)
    fig.dome(head, [(0.060, -0.085), (0.070, -0.050), (0.073, 0.0), (0.072, 0.035), (0.060, 0.070), (0.034, 0.093), (0.0, 0.102)], 'plate', 1.14, 20)
    fig.bar(head + v3(0.080, -0.044, 0.012), head + v3(0.080, 0.044, 0.012), 0.012, 'eye', 0.010)
    fig.bar(head + v3(0.083, 0, 0.055), head + v3(0.080, 0, -0.07), 0.013, 'gold', 0.012)
    fig.dome(head, [(0.0745, 0.024), (0.0765, 0.031), (0.0740, 0.038)], 'gold', 1.14, 20, 1)
    fig.loft([(head + v3(0.0, 0, 0.100), 0.012, 0.014), (head + v3(-0.035, 0, 0.160), 0.022, 0.028), (head + v3(-0.095, 0, 0.145), 0.026, 0.030), (head + v3(-0.145, 0, 0.075), 0.020, 0.022), (head + v3(-0.155, 0, 0.010), 0.006, 0.006)], 'team', n=12, ripple=0.10, waves=13)
    if anim == 'attack':
        hand, ang = v3(0.12 + 0.16 * strike, -0.21, seat + 0.13), 0.0
    else:
        hand, ang = v3(0.15, -0.21, seat + 0.07), 1.2
    fig.arm(-1, hand, 'mail', 'mail', 'plate', 'plate')
    fig.arm(1, v3(0.19, 0.07, seat + 0.10), 'mail', 'mail', 'plate', 'plate')
    d = v3(math.cos(ang), 0, math.sin(ang))
    fig.tube([(hand - d * 0.25, 0.014), (hand - d * 0.08, 0.018), (hand, 0.013), (hand + d * 0.08, 0.020), (hand + d * 0.78, 0.011)], 'wood', n=8)
    fig.loft([(hand + d * 0.055, 0.016, 0.016), (hand + d * 0.075, 0.040, 0.040)], 'plate', n=12, sub=1)
    tip = hand + d * 0.78
    fig.loft([(tip, 0.012, 0.012), (tip + d * 0.045, 0.008, 0.022), (tip + d * 0.13, 0.002, 0.002)], 'steel', n=8)
    q = v3(-d.z, 0, d.x) if ang > 0.5 else v3(0, 0, -1)
    wave = [(0.0, 0.0), (0.07, 0.012), (0.14, -0.012), (0.21, 0.008)]
    rows = [(tip - d * (0.03 + 0.045 * i / 3) + q * a + v3(0, y, 0), tip - d * (0.17 - 0.045 * i / 3) + q * a + v3(0, y, 0)) for i, (a, y) in enumerate(wave)]
    fig.put('team', [tuple(v) for r in rows for v in r], [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(3)])
    fig.m = base


def yaw(direction):
    """Ground heading for a screen direction given as an angle (y down)."""
    c, s = math.cos(direction), math.sin(direction)
    x, map_y = c / 64 + s / 32, s / 32 - c / 64
    return math.atan2(-map_y, x)


SOLDIERS = ('swordsman', 'archer', 'crossbowman')
SHEETS = {}
for _t in SOLDIERS + ('villager', 'rider'):
    for _a in ('idle', 'walk', 'attack'):
        SHEETS[f'{_t}_{_a}'] = (_t, _a, None)
SHEETS['villager_build'] = ('villager', 'build', None)
for _c in ('food', 'wood', 'stone'):  # gold and stone are mined with the same pickaxe
    SHEETS[f'villager_gather_{_c}'] = ('villager', 'gather', _c)
for _c in ('food', 'wood', 'gold', 'stone'):
    SHEETS[f'villager_walk_{_c}'] = ('villager', 'walk', _c)
    SHEETS[f'villager_idle_{_c}'] = ('villager', 'idle', _c)
SHEETS['corpses'] = None
CORPSES = ('villager', 'swordsman', 'archer', 'crossbowman', 'rider')


def scene_for(tex, name, samples):
    """Lays all frames out on the ground so that every figure lands in its own sheet cell."""
    k = Scene(tex, 1, samples)
    batch = Batch()
    if name == 'corpses':
        cell, cols, rows = RIDER, len(CORPSES), 1
    else:
        kind, anim, carry = SHEETS[name]
        cell = RIDER if kind == 'rider' else HUMAN
        cols, rows = FRAMES[anim], DIRS
    right = Vector((1, 1, 0)).normalized() * cell['w'] / PX_PER_UNIT
    down = Vector((1, -1, 0)).normalized() * cell['h'] * 2 / PX_PER_UNIT
    for r in range(rows):
        for c in range(cols):
            place = Matrix.Translation(right * c + down * r)
            size = Matrix.Scale(cell['scale'], 4)
            if name == 'corpses':
                t = CORPSES[c]
                lie = Matrix.Rotation(math.radians(-88), 4, 'X') if t == 'rider' else Matrix.Rotation(math.radians(-86), 4, 'Y') @ Matrix.Rotation(0.5, 4, 'Z')
                shift = Matrix.Translation((0, -0.35, 0.16)) if t == 'rider' else Matrix.Translation((0.35, 0, 0.09))
                fig = Figure(batch, place @ Matrix.Rotation(yaw(0.35), 4, 'Z') @ size @ shift @ lie)
                rider(fig, 'walk', 0.2) if t == 'rider' else human(fig, t, 'walk', 0.12)
                continue
            fig = Figure(batch, place @ Matrix.Rotation(yaw(r * math.pi / 4), 4, 'Z') @ size)
            if kind == 'rider':
                rider(fig, anim, c / cols)
            else:
                human(fig, kind, anim, c / cols, carry)
    batch.flush(style(k))
    k.ground(120)
    return k, cell, cols, rows
