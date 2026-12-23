"""Modelling kit for people and horses: anatomical lofts, cloth that follows the legs, and unit materials.

Figures face +X with their left side towards +Y; a standing human is about 1.04 units tall.
"""
import math

import bpy
import numpy as np
from mathutils import Vector

# Torso profile above the hip: height, side radius, depth radius, forward offset.
TORSO = np.array([
    (-0.02, 0.106, 0.086, 0.0), (0.05, 0.099, 0.080, 0.0), (0.10, 0.098, 0.077, 0.0), (0.18, 0.119, 0.088, 0.004),
    (0.25, 0.138, 0.095, 0.006), (0.30, 0.136, 0.086, 0.0), (0.335, 0.108, 0.068, -0.004), (0.36, 0.066, 0.054, -0.002),
    (0.39, 0.046, 0.046, 0.004), (0.43, 0.043, 0.043, 0.008)])
HEAD = 0.472
SHOULDER = 0.292
THIGH, SHIN = 0.245, 0.215


def v3(*p):
    return Vector(p)


def smooth_path(rows, sub):
    """Catmull-Rom interpolation of row vectors."""
    a = np.asarray(rows, float)
    if len(a) < 3:
        return a[0] + (a[-1] - a[0]) * np.linspace(0, 1, sub + 1)[:, None]
    p = np.vstack([2 * a[0] - a[1], a, 2 * a[-1] - a[-2]])
    t = np.arange(sub)[:, None] / sub
    out = []
    for i in range(1, len(a)):
        p0, p1, p2, p3 = p[i - 1], p[i], p[i + 1], p[i + 2]
        out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t ** 2 + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return np.vstack(out + [a[-1:]])


def grid_faces(rows, cols, closed):
    j, i = np.meshgrid(np.arange(rows - 1), np.arange(cols if closed else cols - 1), indexing='ij')
    n = (i + 1) % cols
    return np.stack([j * cols + i, j * cols + n, (j + 1) * cols + n, (j + 1) * cols + i], -1).reshape(-1, 4)


class Batch:
    """Collects all geometry of a sheet and creates one mesh per material."""

    def __init__(self):
        self.groups = {}

    def put(self, mat, co, faces, rest, smooth):
        g = self.groups.setdefault(mat, dict(co=[], rest=[], faces=[], smooth=[], n=0))
        g['co'].append(co)
        g['rest'].append(rest)
        g['faces'] += [tuple(int(i) + g['n'] for i in f) for f in faces]
        g['smooth'] += [smooth] * len(faces)
        g['n'] += len(co)

    def flush(self, style):
        for name, g in self.groups.items():
            me = bpy.data.meshes.new(name)
            me.from_pydata(np.vstack(g['co']).tolist(), [], g['faces'])
            me.polygons.foreach_set('use_smooth', g['smooth'])
            me.attributes.new('rest', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', np.vstack(g['rest']).ravel())
            me.materials.append(style[name])
            bpy.context.scene.collection.objects.link(bpy.data.objects.new(name, me))


class Figure:
    """Adds parts of one figure to the batch through a transform."""

    def __init__(self, batch, matrix):
        self.batch, self.m, self.count = batch, matrix, 0
        self.stride = (0.0, 0.0)
        self.lean = 0.0
        self.hip = 0.0

    def put(self, mat, co, faces, rest=None, smooth=True):
        co = np.asarray(co, float)
        rest = co.copy() if rest is None else rest
        self.count += 1
        rest[:, 1] += self.count * 1.7
        m = np.array(self.m)
        self.batch.put(mat, co @ m[:3, :3].T + m[:3, 3], faces, rest, smooth)

    def loft(self, rows, mat, n=14, sub=4, ripple=0.0, waves=9.0, cap=True, turn=0.0, smooth=True):
        """Limb through rows of (point, side radius, depth radius); `ripple` adds cloth wrinkles."""
        a = smooth_path([(*p, rs, rf) for p, rs, rf in rows], sub)
        p, r = a[:, :3], np.maximum(a[:, 3:], 0)
        d = np.gradient(p, axis=0)
        d /= np.linalg.norm(d, axis=1)[:, None] + 1e-9
        if cap:
            first, last = p[0] - d[0] * r[0].min() * 0.55, p[-1] + d[-1] * r[-1].min() * 0.55
            tip0, tip1 = p[0] - d[0] * r[0].min() * 0.8, p[-1] + d[-1] * r[-1].min() * 0.8
            p = np.vstack([tip0, first, p, last, tip1])
            r = np.vstack([r[0] * 0, r[0] * 0.75, r, r[-1] * 0.75, r[-1] * 0])
            d = np.vstack([d[0], d[0], d, d[-1], d[-1]])
        side = np.array([0.0, 1, 0]) - d * d[:, 1:2]
        thin = np.linalg.norm(side, axis=1) < 0.15
        side[thin] = np.array([1.0, 0, 0]) - d[thin] * d[thin, :1]
        side /= np.linalg.norm(side, axis=1)[:, None]
        back = np.cross(d, side)
        arc = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
        t = np.arange(n) / n * math.tau + turn
        k = 1 + ripple * np.sin(arc[:, None] / max(arc[-1], 1e-6) * waves * math.tau / 2 + 1.7 * np.sin(t + self.count)[None])
        co = p[:, None] + (side[:, None] * np.cos(t)[None, :, None] * r[:, :1, None] + back[:, None] * np.sin(t)[None, :, None] * r[:, 1:, None]) * k[..., None]
        width = max(r.mean(), 1e-3)
        rest = np.stack(np.broadcast_arrays(t[None] * width, 0.0, arc[:, None]), -1)
        self.put(mat, co.reshape(-1, 3), grid_faces(len(p), n, True), rest.reshape(-1, 3).copy(), smooth)

    def tube(self, pts, mat, **kw):
        self.loft([(p, r, r) for p, r in pts], mat, **kw)

    def ball(self, c, r, mat, n=12, m=8, lo=-1.0, shape=None):
        """Ellipsoid with radii r = (x, y, z); `lo` cuts it off below that sine; `shape` edits the unit points."""
        t = np.linspace(math.asin(max(lo, -1)), math.pi / 2, m)
        a = np.arange(n) / n * math.tau
        u = np.stack(np.broadcast_arrays(np.cos(a)[None] * np.cos(t)[:, None], np.sin(a)[None] * np.cos(t)[:, None], np.sin(t)[:, None]), -1).reshape(-1, 3).copy()
        if shape:
            u = shape(u)
        r = np.array(r if hasattr(r, '__len__') else (r, r, r))
        self.put(mat, u * r + np.array(c), grid_faces(m, n, True), u * r)

    def dome(self, c, profile, mat, oval=1.0, n=18, sub=3):
        """Surface of revolution through (radius, height); `oval` stretches it front to back."""
        a = smooth_path(profile, sub)
        t = np.arange(n) / n * math.tau
        co = np.stack(np.broadcast_arrays(np.cos(t)[None] * a[:, :1] * oval, np.sin(t)[None] * a[:, :1], a[:, 1:]), -1).reshape(-1, 3)
        self.put(mat, co + np.array(c), grid_faces(len(a), n, True), co.copy())

    def slab(self, outline, thick, mat):
        """Extruded polygon given as 3D points; `thick` is the extrusion vector."""
        a = np.array([tuple(p) for p in outline])
        n = len(a)
        co = np.vstack([a, a + np.array(thick)])
        faces = [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        self.put(mat, co, faces, smooth=False)

    def bar(self, a, b, w, mat, h=None):
        a, b = Vector(a), Vector(b)
        d = (b - a).normalized()
        s = d.cross(Vector((0, 1, 0)))
        s = s.normalized() if s.length > 0.05 else Vector((1, 0, 0))
        u = s.cross(d) * w / 2
        s = s * (h or w) / 2
        self.slab([a - s - u, a + s - u, a + s + u, a - s + u], b - a, mat)

    # ---------- body surface ----------

    def surface(self, u, dz, off=0.0, flare=0.045, folds=0.0):
        """Point on the torso or the skirt below it; u = 0 is the front, pi/2 the left side."""
        u, dz = np.broadcast_arrays(np.asarray(u, float), np.asarray(dz, float))
        prof = smooth_path(TORSO, 4)
        rs, rf, xo = (np.interp(dz, prof[:, 0], prof[:, i]) for i in (1, 2, 3))
        low = np.clip(-0.02 - dz, 0, None)
        w = np.clip(low / 0.2, 0, 1.2)
        grow = off + flare * w + 0.016 * np.clip(low / 0.04, 0, 1) + folds * (0.25 + w) * (np.cos(9 * u + 0.8) + 0.5 * np.cos(14 * u + 2.0 + 9 * dz))
        c, s = np.cos(u), np.sin(u)
        left = np.clip(0.5 + 1.1 * s, 0, 1)
        swing = (self.stride[1] * left + self.stride[0] * (1 - left)) * (low + 0.02)
        x = xo + np.sign(c) * np.abs(c) ** 0.88 * (rf + grow)
        x = x + swing * np.where(swing * c > 0, np.abs(c) ** 0.5, 0.2) + math.sin(self.lean) * low
        return np.stack([x, np.sign(s) * np.abs(s) ** 0.92 * (rs + grow), self.hip + dz], -1)

    def shell(self, z0, z1, mat, off=0.0, front=None, flare=0.045, folds=0.0, nz=10, nu=44, jag=0.0):
        """Layer of clothing between two heights; `front` = (centre, half width) limits it to a panel."""
        u = np.arange(nu) / nu * math.tau if front is None else np.linspace(front[0] - front[1], front[0] + front[1], nu)
        z = np.linspace(z0, z1, nz)[:, None]
        if jag:
            z = z + jag * np.sin(u * 13 + 1)[None] * np.sin(u * 7)[None] * np.linspace(1, 0, nz)[:, None]
        co = self.surface(u[None], z, off, flare, folds)
        rest = np.stack(np.broadcast_arrays(u[None] * 0.11, 0.0, z), -1).reshape(-1, 3).copy()
        self.put(mat, co.reshape(-1, 3), grid_faces(nz, nu, front is None), rest)

    def strap(self, points, width, mat, off=0.012):
        """Band over the torso through (angle, height) points."""
        a = smooth_path(points, 8)
        rows = np.stack([self.surface(a[:, 0], a[:, 1] + k * width / 2, off) for k in (-1, 0, 1)], 1)
        rows[:, 1] += (rows[:, 1] - rows[:, 1].mean(0)) * 0.03
        co = rows.reshape(-1, 3)
        self.put(mat, co, grid_faces(len(a), 3, False))

    # ---------- limbs ----------

    def leg(self, side, a, bend, trousers, boot, cuff, greave=None, thick=0.0):
        hip = v3(0, 0.056 * side, self.hip)
        knee = hip + v3(math.sin(a), 0.045 * side, -math.cos(a)) * THIGH
        shin = v3(math.sin(a - bend), 0, -math.cos(a - bend))
        ankle = knee + shin * SHIN
        t = thick
        self.loft([(hip, 0.050, 0.064), (hip.lerp(knee, 0.4), 0.056 + t, 0.066 + t), (hip.lerp(knee, 0.8), 0.049 + t, 0.054 + t), (knee, 0.046 + t, 0.050 + t),
                   (knee.lerp(ankle, 0.3), 0.045 + t, 0.050 + t), (knee.lerp(ankle, 0.45), 0.036, 0.040)], trousers, ripple=0.05, waves=11)
        calf = v3(-0.008, 0, 0)
        self.loft([(knee.lerp(ankle, 0.34) + calf, 0.051 + t, 0.056 + t), (knee.lerp(ankle, 0.6) + calf, 0.045, 0.050), (knee.lerp(ankle, 0.88), 0.034, 0.038), (ankle, 0.034, 0.040)], boot, ripple=0.03)
        self.loft([(knee.lerp(ankle, 0.28) + calf, 0.058 + t, 0.066 + t), (knee.lerp(ankle, 0.46) + calf, 0.056 + t, 0.062 + t)], cuff, sub=2)
        if greave:
            f = v3(0.016, 0, 0)
            self.loft([(knee + v3(0.012, 0, 0.012), 0.044, 0.050), (knee.lerp(ankle, 0.4) + f, 0.046, 0.048), (knee.lerp(ankle, 0.9) + f, 0.032, 0.034)], greave)
        pitch = 0.6 * (a - bend) if a - bend < 0 else 0.25 * (a - bend)
        fwd = v3(math.cos(pitch), 0.12 * side, math.sin(pitch)).normalized()
        down = v3(math.sin(pitch), 0, -math.cos(pitch))
        heel = ankle + down * 0.012
        self.loft([(heel - fwd * 0.026, 0.026, 0.026), (heel + fwd * 0.03, 0.033, 0.030), (heel + fwd * 0.075 + down * 0.006, 0.036, 0.021), (heel + fwd * 0.118 + down * 0.010, 0.022, 0.014)], boot)

    def arm(self, side, hand, upper, lower, hand_mat='skin', wrap=None, sleeve=1.0, x=0.0, at=None):
        """Arm bent towards `hand`; `sleeve` < 1 ends the upper layer above the elbow over bare skin."""
        sh = v3(x, 0.142 * side, self.hip + SHOULDER) if at is None else at
        hand = Vector(hand)
        l = 0.178
        d = hand - sh
        if d.length > 2 * l * 0.985:
            hand = sh + d.normalized() * 2 * l * 0.985
            d = hand - sh
        out = v3(-0.5, 0.5 * side, -0.75)
        out = (out - d.normalized() * out.dot(d.normalized())).normalized()
        elbow = sh + d / 2 + out * math.sqrt(max(0.0, l * l - (d.length / 2) ** 2))
        inner = v3(0, -0.02 * side, 0.004)
        bare = sleeve < 1
        limb = 'skin' if bare else upper
        g = 0.0 if bare else 0.005
        self.loft([(sh + inner, 0.046 + g, 0.050 + g), (sh.lerp(elbow, 0.22), 0.047 + g, 0.051 + g), (sh.lerp(elbow, 0.6), 0.042 + g, 0.044 + g), (elbow, 0.034 + g, 0.036 + g)], limb, ripple=0 if bare else 0.05)
        if bare and sleeve > 0:
            self.loft([(sh + inner, 0.053, 0.057), (sh.lerp(elbow, sleeve * 0.6), 0.055, 0.059), (sh.lerp(elbow, sleeve), 0.056, 0.058)], upper, ripple=0.05)
        self.loft([(elbow, 0.034 + g, 0.036 + g), (elbow.lerp(hand, 0.3), 0.037 + g, 0.039 + g), (elbow.lerp(hand, 0.7), 0.028 + g, 0.029 + g), (elbow.lerp(hand, 0.93), 0.022 + g, 0.023 + g)], 'skin' if lower is None else lower, ripple=0.04 if lower else 0)
        if wrap:
            self.loft([(elbow.lerp(hand, 0.42), 0.041, 0.042), (elbow.lerp(hand, 0.65), 0.036, 0.037), (elbow.lerp(hand, 0.9), 0.031, 0.032)], wrap, ripple=0.05, waves=7)
        w = (hand - elbow).normalized()
        self.loft([(hand - w * 0.018, 0.021, 0.023), (hand + w * 0.012, 0.030, 0.027), (hand + w * 0.036, 0.025, 0.022)], hand_mat, n=10, sub=2)
        self.ball(hand + v3(0.018, -0.016 * side, 0.012), 0.013, hand_mat, 8, 5)
        return hand

    def head(self, hair='hair', beard=0.0, cap=True):
        """Face with nose, brows and eyes; `beard` is its length, `cap` adds a head of hair."""
        c = v3(0.012, 0, self.hip + HEAD)

        def skull(u):
            z = u[:, 2]
            jaw = np.clip(-z, 0, 1)
            u[:, 1] *= 1 - 0.34 * jaw ** 1.6
            u[:, 0] += 0.10 * jaw * (u[:, 0] > 0) - 0.05 * jaw
            u[:, 0] = np.where(u[:, 0] > 0, u[:, 0] * 0.94, u[:, 0])
            return u

        self.ball(c, (0.068, 0.054, 0.078), 'skin', 18, 14, shape=skull)
        self.loft([(c + v3(0.058, 0, 0.016), 0.008, 0.007), (c + v3(0.073, 0, -0.012), 0.012, 0.011)], 'skin', n=8, sub=2)
        for s in (-1, 1):
            self.ball(c + v3(0.0545, s * 0.023, 0.009), (0.008, 0.011, 0.007), 'eye', 8, 5)
            self.bar(c + v3(0.061, s * 0.009, 0.024), c + v3(0.049, s * 0.038, 0.026), 0.010, hair, 0.012)
            self.ball(c + v3(-0.004, s * 0.054, -0.004), (0.013, 0.008, 0.019), 'skin', 8, 5)
        if beard:
            def chin(u):
                a = np.arctan2(u[:, 1], u[:, 0])
                lock = 1 + 0.07 * np.sin(a * 11 + 6 * u[:, 2])
                u[:, 2] = -0.02 - (1 + u[:, 2]) * (0.55 + beard * np.clip(np.cos(a), 0, 1))
                hide = np.cos(a) < -0.05
                u[hide, :2] *= 0.6
                u[:, 0] += 0.12
                return u * lock[:, None]

            self.ball(c + v3(0.002, 0, 0.0), (0.066, 0.056, 0.066), hair, 22, 10, shape=chin)
            self.loft([(c + v3(0.060, -0.030, -0.034), 0.005, 0.006), (c + v3(0.075, 0, -0.024), 0.009, 0.009), (c + v3(0.060, 0.030, -0.034), 0.005, 0.006)], hair, n=8)
        if cap:
            def mop(u):
                a = np.arctan2(u[:, 1], u[:, 0])
                front = np.clip(np.cos(a), 0, 1)
                u[:, 2] = np.maximum(u[:, 2], -0.55 + 1.0 * front ** 0.7)
                return u * (1 + 0.05 * np.sin(a * 9 + 5 * u[:, 2]))[:, None]

            self.ball(c + v3(-0.010, 0, 0.010), (0.071, 0.062, 0.079), hair, 26, 12, shape=mop)
        return c


def material(k, name, color, rough=0.8, metal=0.0, team=False, pattern=None, mottle=0.45, glow=0.0):
    """Unit material driven by the `rest` attribute, so its texture sticks to the moving figure."""
    m = bpy.data.materials.new('u_' + name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links

    def node(kind, inputs=(), **attrs):
        n = N.new(kind)
        for key, v in attrs.items():
            setattr(n, key, v)
        for key, v in dict(inputs).items():
            if hasattr(v, 'links'):
                L.new(v, n.inputs[key])
            else:
                n.inputs[key].default_value = v
        return n

    def calc(op, a, b=0.0, clamp=False):
        return node('ShaderNodeMath', {0: a, 1: b}, operation=op, use_clamp=clamp).outputs[0]

    def tint(fac, a, b, kind='MULTIPLY'):
        return node('ShaderNodeMixRGB', {0: fac, 1: a, 2: b}, blend_type=kind).outputs[0]

    bsdf = N['Principled BSDF']
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Specular'].default_value = 0.25
    bsdf.inputs['Roughness'].default_value = rough
    rest = node('ShaderNodeAttribute', attribute_name='rest').outputs['Vector']
    stretch = {'hair': (55, 3, 7), 'wood': (60, 3, 6)}.get(pattern, (13, 13, 13))
    pos = node('ShaderNodeVectorMath', {0: rest, 1: stretch}, operation='MULTIPLY').outputs[0]
    noise = node('ShaderNodeTexNoise', {'Vector': pos, 'Scale': 1.0, 'Detail': 4.0}).outputs[0]
    dark = calc('MULTIPLY', calc('SUBTRACT', 0.62, noise, True), 3.2 * mottle, True)
    col = tint(dark, (*color, 1), (0.30, 0.27, 0.24, 1))
    height = noise
    if pattern in ('mail', 'quilt', 'weave'):
        xyz = node('ShaderNodeSeparateXYZ', {0: rest})
        fx, fz = {'mail': (195, 195), 'quilt': (150, 0), 'weave': (0, 120)}[pattern]
        wx = calc('SINE', calc('MULTIPLY', xyz.outputs[0], fx)) if fx else 1.0
        wz = calc('SINE', calc('MULTIPLY', xyz.outputs[2], fz)) if fz else 1.0
        height = calc('ADD', calc('MULTIPLY', calc('MULTIPLY', wx, wz), 0.5), 0.5)
        col = tint(calc('MULTIPLY', calc('SUBTRACT', 1.0, height), {'mail': 0.95, 'quilt': 0.7, 'weave': 0.35}[pattern]), col, (0.18, 0.17, 0.17, 1))
    ao = node('ShaderNodeAmbientOcclusion', {'Distance': 0.045}, samples=8).outputs['AO']
    shade = calc('MULTIPLY', calc('SUBTRACT', 1.0, ao, True), 1.25, True)
    L.new(tint(shade, col, (0.16, 0.13, 0.12, 1)), bsdf.inputs['Base Color'])
    bump = node('ShaderNodeBump', {'Strength': 0.5, 'Distance': 0.012, 'Height': height})
    L.new(bump.outputs[0], bsdf.inputs['Normal'])
    if glow:
        bsdf.inputs['Emission'].default_value = (*color, 1)
        bsdf.inputs['Emission Strength'].default_value = glow
    node('ShaderNodeOutputAOV', {'Value': 1.0 if team else 0.0}).name = 'team'
    return m


def style(k):
    table = {
        'skin': ((0.36, 0.195, 0.12), 0.6, dict(mottle=0.2)),
        'eye': ((0.012, 0.010, 0.010), 0.4, dict(mottle=0)),
        'hair': ((0.105, 0.042, 0.016), 0.7, dict(pattern='hair', mottle=0.9)),
        'dark_hair': ((0.035, 0.020, 0.012), 0.7, dict(pattern='hair', mottle=0.8)),
        'linen': ((0.27, 0.215, 0.145), 0.9, dict(pattern='weave')),
        'trousers': ((0.095, 0.066, 0.042), 0.9, {}),
        'jerkin': ((0.115, 0.058, 0.027), 0.75, dict(mottle=0.8)),
        'leather': ((0.058, 0.028, 0.013), 0.6, dict(mottle=0.6)),
        'wrap': ((0.17, 0.105, 0.058), 0.85, dict(pattern='weave')),
        'boot': ((0.040, 0.022, 0.012), 0.65, dict(mottle=0.6)),
        'fur': ((0.16, 0.105, 0.062), 0.95, dict(pattern='hair', mottle=0.9)),
        'green': ((0.040, 0.062, 0.024), 0.9, dict(mottle=0.6)),
        'gambeson': ((0.235, 0.185, 0.115), 0.9, dict(pattern='quilt')),
        'mail': ((0.21, 0.22, 0.24), 0.55, dict(pattern='mail', metal=0.35)),
        'steel': ((0.30, 0.315, 0.34), 0.45, dict(metal=0.6, mottle=0.2)),
        'plate': ((0.150, 0.158, 0.172), 0.62, dict(metal=0.45, mottle=0.4)),
        'iron': ((0.040, 0.040, 0.044), 0.5, dict(metal=0.5)),
        'gold': ((0.36, 0.225, 0.060), 0.5, dict(metal=0.4, mottle=0.3)),
        'white': ((0.46, 0.42, 0.34), 0.85, dict(mottle=0.35)),
        'wood': ((0.120, 0.066, 0.031), 0.8, dict(pattern='wood')),
        'straw': ((0.30, 0.20, 0.085), 0.9, dict(pattern='weave')),
        'horse': ((0.080, 0.036, 0.017), 0.5, dict(mottle=0.35)),
        'mane': ((0.014, 0.009, 0.007), 0.6, dict(pattern='hair')),
        'berry': ((0.33, 0.014, 0.020), 0.35, dict(mottle=0.2)),
        'nugget': ((0.70, 0.40, 0.055), 0.35, dict(metal=0.5, glow=0.08)),
        'stone': ((0.24, 0.245, 0.255), 0.9, {}),
        'team': ((0.43, 0.43, 0.43), 0.8, dict(team=True, mottle=0.3)),
    }
    return {name: material(k, name, color, rough, **kw) for name, (color, rough, kw) in table.items()}
