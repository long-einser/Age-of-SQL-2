"""Animated unit sheets: one row per screen direction (0 = right, then clockwise in 45 degree steps), one column per frame.

Figures are modelled facing +X at a body height of 1 and scaled when placed.
"""
import math

import bpy
from mathutils import Matrix, Vector

from kit import PX_PER_UNIT, Scene, gothic_style

DIRS = 8
HUMAN = dict(w=88, h=64, ax=36, ay=50, scale=0.72)
RIDER = dict(w=124, h=92, ax=52, ay=70, scale=0.72)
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


class Figure:
    """Places primitives of one figure into the scene through a transform."""

    def __init__(self, k, matrix):
        self.k, self.m = k, matrix

    def put(self, verts, faces, mat, soft=True):
        return self.k.add([self.m @ Vector(v) for v in verts], faces, self.k.style[mat], 'unit', soft)

    def tube(self, pts, mat, n=9, flat=1.0, soft=True):
        """Rounded limb through (point, radius) pairs; `flat` squeezes it front to back."""
        v, f = [], []
        P = [Vector(p) for p, _ in pts]
        rings = []
        for i, (_, r) in enumerate(pts):
            d = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
            rings.append((P[i], r, d))
        first, last = rings[0], rings[-1]
        rings = [(first[0] - first[2] * first[1] * 0.7, first[1] * 0.6, first[2])] + rings + [(last[0] + last[2] * last[1] * 0.7, last[1] * 0.6, last[2])]
        for p, r, d in rings:
            a = Vector((0, 1, 0)) - d * d.y
            a = a.normalized() if a.length > 0.1 else Vector((1, 0, 0))
            b = d.cross(a)
            for i in range(n):
                t = i / n * math.tau
                v.append(p + a * math.cos(t) * r + b * math.sin(t) * r * flat)
        for j in range(len(rings) - 1):
            for i in range(n):
                f.append((j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i))
        f += [tuple(range(n)), tuple(range(len(v) - n, len(v)))]
        self.put(v, f, mat, soft)

    def ball(self, c, r, mat, squash=1.0, cut=None):
        c = Vector(c)
        v, f, n, m = [], [], 12, 8
        lo = -math.pi / 2 if cut is None else cut
        for j in range(m + 1):
            t = lo + (math.pi / 2 - lo) * j / m
            for i in range(n):
                a = i / n * math.tau
                v.append(c + Vector((math.cos(a) * math.cos(t) * r, math.sin(a) * math.cos(t) * r, math.sin(t) * r * squash)))
        for j in range(m):
            for i in range(n):
                f.append((j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i))
        self.put(v, f, mat)

    def bar(self, a, b, w, mat, h=None):
        a, b = Vector(a), Vector(b)
        d = (b - a).normalized()
        s = d.cross(Vector((0, 1, 0)))
        s = s.normalized() if s.length > 0.05 else Vector((1, 0, 0))
        u = s.cross(d)
        s, u = s * (h or w) / 2, u * w / 2
        v = [p + i * s + j * u for p in (a, b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        self.put(v, [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], mat, False)

    def leg(self, side, a, bend, hip_z, mat, boot='boot'):
        hip = Vector((0, 0.075 * side, hip_z))
        knee = hip + Vector((math.sin(a), 0, -math.cos(a))) * 0.24
        foot = knee + Vector((math.sin(a - bend), 0, -math.cos(a - bend))) * 0.22
        self.tube([(hip, 0.066), (knee, 0.05)], mat)
        self.tube([(knee, 0.05), (foot, 0.04)], boot)
        self.tube([(foot + Vector((-0.015, 0, -0.012)), 0.036), (foot + Vector((0.085, 0.01 * side, -0.02)), 0.028)], boot)

    def arm(self, side, hand, mat, sh_z, x=0.0, glove='skin'):
        sh = Vector((x, 0.145 * side, sh_z))
        hand = Vector(hand)
        l = 0.19
        d = hand - sh
        if d.length > 2 * l * 0.98:
            hand = sh + d.normalized() * 2 * l * 0.98
            d = hand - sh
        out = Vector((-0.45, 0.55 * side, -0.8))
        out = (out - d.normalized() * out.dot(d.normalized())).normalized()
        elbow = sh + d / 2 + out * math.sqrt(max(0.0, l * l - (d.length / 2) ** 2))
        self.tube([(sh, 0.054), (elbow, 0.043)], mat)
        self.tube([(elbow, 0.043), (hand, 0.033)], mat)
        self.ball(hand, 0.038, glove)
        return hand


def human(fig, kind, anim, p, carry=None):
    s, c = math.sin(p * math.tau), math.cos(p * math.tau)
    lf = lb = 0.0
    bf = bb = 0.05
    bob = lean = 0.0
    working = anim in ('gather', 'build') or (kind == 'villager' and anim == 'attack')
    if anim == 'walk':
        lf, lb = 0.55 * s, -0.55 * s
        bf, bb = 0.1 + 0.8 * max(0, c), 0.1 + 0.8 * max(0, -c)
        bob, lean = 0.018 * abs(c) - 0.012, 0.05
    elif anim == 'idle':
        bob = 0.006 * s
        lf, lb = 0.1, -0.1
    else:
        lf, lb, bf, bb = 0.38, -0.32, 0.25, 0.12
        bob = -0.02
    strike = swing(p, 0, -1, 1) if anim in ('attack', 'gather', 'build') else 0
    if working:
        lean = 0.16 + 0.14 * strike
    elif anim == 'attack' and kind == 'swordsman':
        lean = 0.1 + 0.16 * strike
    look = {
        'villager': dict(leg='linen', body='team', arm='cloth', boot='boot'),
        'swordsman': dict(leg='mail', body='team', arm='mail', boot='steel'),
        'archer': dict(leg='green', body='team', arm='leather', boot='boot'),
        'crossbowman': dict(leg='linen', body='team', arm='gambeson', boot='boot'),
    }[kind]
    hip = 0.49 + bob
    fig.leg(-1, lf, bf, hip, look['leg'], look['boot'])
    fig.leg(1, lb, bb, hip, look['leg'], look['boot'])
    base = fig.m
    fig.m = base @ Matrix.Translation((0, 0, hip)) @ Matrix.Rotation(lean, 4, 'Y') @ Matrix.Translation((0, 0, -hip))
    top = hip + 0.31
    # Torso and skirt of the tunic.
    fig.tube([((0, 0, hip - 0.17), 0.152), ((0, 0, hip - 0.02), 0.122), ((0, 0, hip + 0.06), 0.116), ((0, 0, hip + 0.2), 0.146), ((0, 0, top), 0.112)], look['body'], 12, 0.78)
    fig.tube([((0, 0, hip + 0.015), 0.128), ((0, 0, hip + 0.05), 0.128)], 'leather', 12, 0.8)
    head = (0.015, 0, top + 0.13)
    fig.tube([((0, 0, top), 0.05), ((0.01, 0, top + 0.08), 0.045)], 'skin')
    fig.ball(head, 0.086, 'skin', 1.12)
    sh = top - 0.045
    if kind == 'villager':
        fig.ball((-0.012, 0, top + 0.15), 0.096, 'hair', 1.0, 0.05)
        fig.tube([((0, 0, top + 0.02), 0.115), ((0, 0, top + 0.05), 0.07)], 'hood', 12)
    elif kind == 'swordsman':
        fig.ball((0, 0, top + 0.13), 0.104, 'plate', 1.25, -0.25)
        fig.tube([((0, 0, top - 0.01), 0.128), ((0, 0, top + 0.05), 0.09)], 'mail', 12)
        fig.bar((0.095, 0, top + 0.05), (0.1, 0, top + 0.19), 0.022, 'plate')
        for side in (-1, 1):
            fig.ball((0, side * 0.15, top - 0.03), 0.075, 'plate', 0.8, -0.3)
    elif kind == 'archer':
        fig.ball((-0.016, 0, top + 0.135), 0.108, 'green', 1.15, -0.2)
        fig.tube([((-0.08, 0, top + 0.19), 0.05), ((-0.16, 0, top + 0.13), 0.016)], 'green')
        fig.tube([((0, 0, top - 0.02), 0.14), ((0, 0, top + 0.05), 0.085)], 'green', 12)
        fig.tube([((-0.13, -0.06, hip + 0.05), 0.04), ((-0.15, 0.06, top + 0.0), 0.046)], 'leather')
        for i in range(3):
            fig.bar((-0.15, 0.05 + i * 0.018, top), (-0.165, 0.07 + i * 0.022, top + 0.12), 0.012, 'white')
    else:
        fig.ball((0, 0, top + 0.15), 0.1, 'plate', 1.0, 0.0)
        fig.tube([((0, 0, top + 0.145), 0.15), ((0, 0, top + 0.16), 0.135)], 'plate', 14)
        fig.tube([((0, 0, top - 0.02), 0.13), ((0, 0, top + 0.05), 0.08)], 'mail', 12)

    def tool(grip, ang, length, head_kind):
        """A shaft swung in the x-z plane; ang 0 points forward, positive up."""
        d = Vector((math.cos(ang), 0, math.sin(ang)))
        q = Vector((-d.z, 0, d.x))
        g = Vector(grip)
        tip = g + d * length
        fig.bar(g - d * 0.1, tip, 0.026, 'wood')
        if head_kind == 'axe':
            fig.put([tip - d * 0.03, tip + d * 0.05, tip + d * 0.08 - q * 0.13, tip - d * 0.07 - q * 0.13] + [v + Vector((0, 0.022, 0)) for v in (tip - d * 0.03, tip + d * 0.05, tip + d * 0.08 - q * 0.13, tip - d * 0.07 - q * 0.13)],
                    [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], 'steel', False)
        elif head_kind == 'pick':
            fig.bar(tip - q * 0.17 - d * 0.05, tip, 0.028, 'steel')
            fig.bar(tip, tip + q * 0.14 - d * 0.04, 0.028, 'steel')
        elif head_kind == 'hammer':
            fig.bar(tip - q * 0.075, tip + q * 0.065, 0.06, 'steel')
        elif head_kind == 'sickle':
            pts = [tip + d * 0.13 * math.sin(t) - q * 0.12 * (1 - math.cos(t)) for t in (0, 0.6, 1.2, 1.9, 2.5)]
            for a, b in zip(pts, pts[1:]):
                fig.bar(a, b, 0.012, 'steel', 0.03)

    def arms(right, left, mat=look['arm'], glove='skin'):
        fig.arm(-1, right, mat, sh, glove=glove)
        fig.arm(1, left, mat, sh, glove=glove)

    wag = 0.13 * s if anim == 'walk' else 0.0
    if working:
        # strike -1 = raised, +1 = hit
        ang = 0.55 - 0.95 * strike if strike > 0 else 0.55 - 1.45 * strike
        grip = Vector((0.24 + 0.05 * strike, -0.03, sh - 0.07 - 0.16 * strike))
        if anim == 'build' or anim == 'attack':
            arms(grip, (0.16, 0.13, hip + 0.08))
            tool(grip, ang, 0.2 if anim == 'build' else 0.17, 'hammer' if anim == 'build' else 'axe')
        elif carry == 'food':
            a = strike * 0.9
            grip = Vector((0.27, -0.1 + 0.1 * a, hip + 0.02))
            arms(grip, (0.28, 0.12, hip))
            tool(grip, -0.35 + 0.3 * a, 0.07, 'sickle')
        else:
            d = Vector((math.cos(ang), 0, math.sin(ang)))
            arms(grip + d * 0.1, grip - d * 0.06 + Vector((0, 0.05, 0)))
            tool(grip, ang, 0.3, 'axe' if carry == 'wood' else 'pick')
    elif kind == 'villager':
        if carry == 'wood':
            arms((0.13, -0.12, top + 0.02), (0.05 - wag, 0.2, hip - 0.02))
            for i in range(3):
                fig.tube([((-0.24, -0.13 - (i % 2) * 0.06, top + 0.05 + (i // 2) * 0.06), 0.034), ((0.26, -0.13 - (i % 2) * 0.06, top + 0.05 + (i // 2) * 0.06), 0.034)], 'wood', 8, 1.0, False)
        elif carry:
            arms((0.17, -0.09, hip + 0.1), (0.17, 0.09, hip + 0.1))
            fig.tube([((0.21, 0, hip + 0.06), 0.1), ((0.21, 0, hip + 0.15), 0.12)], 'straw', 11, 1.0, False)
            goods = {'food': 'berry', 'gold': 'nugget', 'stone': 'stone'}[carry]
            for i, (x, y) in enumerate(((0, 0), (0.06, 0.03), (-0.05, 0.04), (0.02, -0.06), (-0.04, -0.03), (0.05, -0.02))):
                fig.ball((0.21 + x, y, hip + 0.21 + 0.012 * (i % 3)), 0.042, goods, 0.85)
        else:
            arms((0.04 - wag * 1.3, -0.2, hip - 0.02), (0.04 + wag * 1.3, 0.2, hip - 0.02))
    elif kind == 'swordsman':
        if anim == 'attack':
            ang = 0.9 - 1.25 * strike if strike > 0 else 0.9 - 1.1 * strike
            grip = Vector((0.2 + 0.1 * strike, -0.15, sh + 0.02 - 0.14 * strike))
        else:
            ang, grip = 1.05, Vector((0.17 - wag * 0.4, -0.18, hip + 0.09))
        shield = Vector((0.2, 0.15, hip + 0.17))
        arms(grip, shield - Vector((0.04, 0, 0)), glove='steel')
        d = Vector((math.cos(ang), 0, math.sin(ang)))
        q = Vector((-d.z, 0, d.x))
        fig.bar(grip - d * 0.06, grip + d * 0.04, 0.028, 'leather')
        fig.bar(grip + d * 0.045 - q * 0.075, grip + d * 0.045 + q * 0.075, 0.026, 'gold')
        fig.bar(grip + d * 0.05, grip + d * 0.44, 0.016, 'steel', 0.05)
        outline = [(-0.125, 0.15), (0.125, 0.15), (0.125, 0.0), (0.07, -0.13), (0, -0.2), (-0.07, -0.13), (-0.125, 0.0)]
        for grow, off, m in ((1.12, 0, 'steel'), (1.0, 0.014, 'team')):
            ring = [shield + Vector((0.02 + off - abs(y) * 0.25, y * grow, z * grow)) for y, z in outline]
            n = len(ring)
            back = [v - Vector((0.02, 0, 0)) for v in ring]
            fig.put(ring + back, [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], m, False)
        fig.bar(shield + Vector((0.04, 0, 0.12)), shield + Vector((0.04, 0, -0.14)), 0.022, 'white', 0.01)
        fig.bar(shield + Vector((0.035, -0.085, 0.05)), shield + Vector((0.035, 0.085, 0.05)), 0.022, 'white', 0.01)
    elif kind == 'archer':
        aim = anim == 'attack'
        pull = (smooth(p / 0.45) if p < 0.45 else 1.0 if p < 0.62 else 0.0) if aim else 0
        bow = Vector((0.36, 0.06, sh)) if aim else Vector((0.12 + wag * 0.6, 0.23, hip + 0.02))
        nock = bow + Vector((-0.08 - 0.22 * pull, -0.02, 0)) if aim else bow + Vector((-0.07, 0, 0))
        arms(nock if aim else (0.04 - wag, -0.2, hip - 0.02), bow, glove='leather')
        tilt = 0.0 if aim else 0.45
        up = Vector((math.sin(tilt), 0, math.cos(tilt)))
        fw = Vector((math.cos(tilt), 0, -math.sin(tilt)))
        limb = [bow + up * 0.31 * t - fw * (0.1 + 0.05 * pull) * t * t for t in (-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1)]
        for a, b in zip(limb, limb[1:]):
            fig.bar(a, b, 0.024, 'wood')
        for e in (limb[0], limb[-1]):
            fig.bar(e, nock if aim else (limb[0] + limb[-1]) / 2, 0.006, 'white')
        if aim and p < 0.62:
            fig.bar(nock, nock + Vector((0.4, 0.02, 0)), 0.012, 'white')
    else:
        aim = anim == 'attack' and p < 0.5
        if aim or anim != 'attack':
            c0 = Vector((0.12, -0.02, sh + 0.02)) if aim else Vector((0.13, -0.02, hip + 0.1 + wag * 0.05))
            d = Vector((1, 0, 0.0 if p < 0.3 or not aim else 0.18)).normalized() if aim else Vector((0.86, 0.3, 0.25)).normalized()
        else:
            c0, d = Vector((0.2, 0, hip + 0.05)), Vector((0.45, 0, -0.9)).normalized()
        front = c0 + d * 0.27
        crank = 0.05 * math.sin((p - 0.5) * 4 * math.tau) if anim == 'attack' and not aim else 0
        arms(c0 + Vector((-0.02, -0.03, 0.02 + crank)), c0 + d * 0.16 + Vector((0, 0.03, -0.01 - crank)))
        fig.bar(c0 - d * 0.09, front, 0.045, 'wood')
        drawn = 0.09 if (p < 0.3 or anim != 'attack') else 0.03
        for side in (-1, 1):
            tip = front + Vector((0, side * 0.2, 0)) - d * drawn
            fig.bar(front, front + Vector((0, side * 0.11, 0)) - d * 0.02, 0.028, 'steel')
            fig.bar(front + Vector((0, side * 0.11, 0)) - d * 0.02, tip, 0.022, 'steel')
            fig.bar(tip, c0 + d * (0.08 if drawn > 0.05 else 0.2), 0.007, 'white')
    fig.m = base


def rider(fig, anim, p):
    s, c = math.sin(p * math.tau), math.cos(p * math.tau)
    walk = anim == 'walk'
    bob = 0.03 * abs(s) if walk else 0.004 * s
    z = 0.66 + bob
    for x, side, ph in ((0.3, -1, 0), (0.3, 1, 0.5), (-0.3, -1, 0.55), (-0.3, 1, 0.05)):
        a = (0.55 * math.sin((p + ph) * math.tau)) if walk else (0.35 if anim == 'attack' and x > 0 and side < 0 else 0.03)
        b = 0.7 * max(0, math.cos((p + ph) * math.tau)) if walk else (0.6 if anim == 'attack' and x > 0 and side < 0 else 0)
        hip = Vector((x, 0.11 * side, z - 0.07))
        knee = hip + Vector((math.sin(a), 0, -math.cos(a))) * 0.29
        foot = knee + Vector((math.sin(a - b), 0, -math.cos(a - b))) * 0.27
        fig.tube([(hip, 0.1), (knee, 0.052)], 'horse')
        fig.tube([(knee, 0.05), (foot, 0.036)], 'horse')
        fig.tube([(foot, 0.044), (foot - Vector((0, 0, 0.02)), 0.048)], 'boot')
    fig.tube([((-0.42, 0, z + 0.04), 0.13), ((-0.27, 0, z + 0.03), 0.195), ((0, 0, z), 0.185), ((0.27, 0, z + 0.03), 0.18), ((0.4, 0, z + 0.08), 0.12)], 'horse', 12)
    nod = 0.03 * c if walk else 0.0
    poll = Vector((0.68, 0, z + 0.47 + nod))
    fig.tube([((0.34, 0, z + 0.1), 0.15), ((0.52, 0, z + 0.3), 0.1), (poll, 0.072)], 'horse')
    muzzle = poll + Vector((0.22, 0, -0.15))
    fig.tube([(poll, 0.076), (poll.lerp(muzzle, 0.5), 0.064), (muzzle, 0.045)], 'horse')
    fig.tube([(poll + Vector((0.02, 0, 0.055)), 0.05), (poll.lerp(muzzle, 0.6) + Vector((0.03, 0, 0.03)), 0.045)], 'steel')
    for side in (-1, 1):
        fig.tube([(poll + Vector((-0.02, side * 0.04, 0.05)), 0.02), (poll + Vector((-0.02, side * 0.05, 0.12)), 0.006)], 'horse')
        fig.bar(poll.lerp(muzzle, 0.8) + Vector((0, side * 0.05, 0)), Vector((0.12, side * 0.06, z + 0.33)), 0.012, 'leather')
    fig.tube([((0.4, 0, z + 0.27), 0.045), ((0.53, 0, z + 0.42), 0.05), (poll + Vector((-0.05, 0, 0.05)), 0.04)], 'mane', 8, 0.5)
    tail = 0.07 * s if walk else 0.02 * s
    fig.tube([((-0.47, 0, z + 0.1), 0.035), ((-0.58, tail, z - 0.05), 0.055), ((-0.6, tail * 1.6, z - 0.33), 0.022)], 'mane')
    # Caparison: cloth over chest and hindquarters.
    n = 18
    for x0, x1, drop in ((-0.44, -0.08, 0.34), (0.1, 0.4, 0.32)):
        v, f = [], []
        cols = 6
        for j in range(cols + 1):
            x = x0 + (x1 - x0) * j / cols
            for i in range(n + 1):
                t = -1 + 2 * i / n
                a = max(-1, min(1, t * 1.7)) * math.pi / 2
                low = max(0, abs(t) - 0.59) / 0.41
                y = math.sin(a) * 0.205 + math.copysign(low * 0.03 + 0.012 * math.sin(j * 2 + low * 3) * low, t)
                v.append((x, y, z + 0.03 + math.cos(a) * 0.205 - low * drop))
        for j in range(cols):
            for i in range(n):
                q = j * (n + 1) + i
                f.append((q, q + 1, q + n + 2, q + n + 1))
        fig.put(v, f, 'team')
    fig.tube([((-0.12, 0, z + 0.2), 0.1), ((0.1, 0, z + 0.2), 0.1)], 'leather', 10, 0.6)
    # Knight.
    base = fig.m
    seat = z + 0.24
    strike = swing(p, 0, -1, 1) if anim == 'attack' else 0
    fig.m = base @ Matrix.Translation((0, 0, seat)) @ Matrix.Rotation(0.08 + 0.14 * max(0, strike), 4, 'Y')
    for side in (-1, 1):
        fig.tube([((0, 0.09 * side, 0.02), 0.075), ((0.17, 0.2 * side, -0.1), 0.055)], 'mail')
        fig.tube([((0.17, 0.2 * side, -0.1), 0.054), ((0.12, 0.215 * side, -0.33), 0.04)], 'steel')
        fig.tube([((0.12, 0.215 * side, -0.35), 0.036), ((0.21, 0.22 * side, -0.36), 0.028)], 'steel')
    fig.tube([((0, 0, -0.02), 0.13), ((0, 0, 0.08), 0.12), ((0, 0, 0.23), 0.15), ((0, 0, 0.33), 0.11)], 'team', 12, 0.8)
    fig.tube([((0, 0, 0.32), 0.125), ((0, 0, 0.38), 0.08)], 'mail', 12)
    fig.tube([((0.01, 0, 0.4), 0.092), ((0.01, 0, 0.5), 0.1), ((0, 0, 0.55), 0.07)], 'plate', 12)
    fig.bar((0.1, -0.06, 0.475), (0.1, 0.06, 0.475), 0.02, 'iron')
    fig.tube([((-0.02, 0, 0.6), 0.025), ((-0.1, 0, 0.64), 0.035), ((-0.18, 0, 0.55), 0.012)], 'team')
    for side in (-1, 1):
        fig.ball((0, side * 0.155, 0.3), 0.078, 'plate', 0.85, -0.3)
    if anim == 'attack':
        hand, ang = Vector((0.12 + 0.16 * strike, -0.2, 0.13)), 0.0
    else:
        hand, ang = Vector((0.14, -0.2, 0.06)), 1.2
    fig.arm(-1, hand, 'mail', 0.28, glove='steel')
    fig.arm(1, (0.2, 0.09, 0.08), 'mail', 0.28, glove='steel')
    d = Vector((math.cos(ang), 0, math.sin(ang)))
    fig.tube([(hand - d * 0.25, 0.018), (hand + d * 0.08, 0.022), (hand + d * 0.78, 0.013)], 'wood', 7)
    tip = hand + d * 0.78
    fig.tube([(tip, 0.024), (tip + d * 0.12, 0.003)], 'steel', 6)
    q = Vector((-d.z, 0, d.x)) if ang > 0.5 else Vector((0, 0, -1))
    fig.put([tip - d * 0.03, tip - d * 0.2, tip - d * 0.14 + q * 0.2], [(0, 1, 2)], 'team', False)
    fig.m = base


def style(k):
    st = gothic_style(k)

    def m(name, color, rough=0.8, **kw):
        if name not in ('team', 'nugget', 'berry', 'steel', 'plate'):
            color = tuple(c * 0.47 for c in color)
        st[name] = k.mat('u_' + name, None, color, rough=rough, grime=0.35, **kw)

    m('skin', (0.60, 0.36, 0.24), 0.6)
    m('hair', (0.10, 0.055, 0.03))
    m('linen', (0.20, 0.15, 0.10))
    m('cloth', (0.42, 0.36, 0.27))
    m('hood', (0.19, 0.12, 0.07))
    m('green', (0.055, 0.08, 0.035))
    m('leather', (0.13, 0.065, 0.03), 0.6)
    m('gambeson', (0.33, 0.28, 0.20))
    m('boot', (0.055, 0.035, 0.022), 0.6)
    m('mail', (0.085, 0.09, 0.10), 0.5, metal=0.3)
    m('steel', (0.26, 0.275, 0.30), 0.5, metal=0.6)
    m('plate', (0.14, 0.148, 0.163), 0.68, metal=0.45)
    m('wood', (0.26, 0.15, 0.07))
    m('horse', (0.115, 0.055, 0.03), 0.5)
    m('mane', (0.02, 0.014, 0.012))
    m('berry', (0.5, 0.02, 0.03), 0.3)
    m('nugget', (0.95, 0.56, 0.08), 0.3, metal=0.6, emit=0.1)
    m('stone', (0.36, 0.37, 0.39))
    m('team', (0.42, 0.42, 0.42), 0.75, team=True)
    return st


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
    style(k)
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
                fig = Figure(k, place @ Matrix.Rotation(yaw(0.35), 4, 'Z') @ size @ shift @ lie)
                rider(fig, 'walk', 0.2) if t == 'rider' else human(fig, t, 'walk', 0.12)
                continue
            fig = Figure(k, place @ Matrix.Rotation(yaw(r * math.pi / 4), 4, 'Z') @ size)
            if kind == 'rider':
                rider(fig, anim, c / cols)
            else:
                human(fig, kind, anim, c / cols, carry)
    k.ground(120)
    k.finish()
    return k, cell, cols, rows
