"""Modelling kit for the sprite renders: textured stone, roofs, gothic openings, damage and rubble.

Units: 1 Blender unit = 1 map tile. Map x = +X (screen down-right), map y = -Y (screen down-left).
Faces towards -Y are the lit left faces on screen, faces towards +X the shaded right faces.
"""
import math
import os
import random

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

SCALE = 2  # sprite pixels per game pixel at zoom 1
PX_PER_UNIT = 64 / math.sqrt(2)


class Scene:
    """Collects tagged parts, then applies damage or construction cuts and renders."""

    def __init__(self, tex_dir, seed=1, samples=64, exposure=-0.6):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.tex_dir = tex_dir
        self.rnd = random.Random(seed)
        self.parts = []
        self.cuts = []
        self.mats = {}
        self._setup_render(samples, exposure)
        self._setup_light()

    # ---------- render setup ----------

    def _setup_render(self, samples, exposure):
        s = bpy.context.scene
        s.render.engine = 'CYCLES'
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'OPTIX'
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == 'OPTIX'
        s.cycles.device = 'GPU'
        s.cycles.samples = samples
        s.cycles.use_denoising = True
        s.cycles.denoiser = 'OPENIMAGEDENOISE'
        s.cycles.max_bounces = 5
        s.render.use_persistent_data = True
        s.render.film_transparent = True
        s.render.filter_size = 1.1
        s.render.image_settings.file_format = 'PNG'
        s.render.image_settings.color_mode = 'RGBA'
        s.view_settings.view_transform = 'Filmic'
        s.view_settings.look = 'High Contrast'
        s.view_settings.exposure = exposure
        aov = s.view_layers[0].aovs.add()
        aov.name = 'team'
        aov.type = 'VALUE'
        s.use_nodes = True
        nt = s.node_tree
        nt.nodes.clear()
        rl = nt.nodes.new('CompositorNodeRLayers')
        comp = nt.nodes.new('CompositorNodeComposite')
        nt.links.new(rl.outputs['Image'], comp.inputs['Image'])
        out = nt.nodes.new('CompositorNodeOutputFile')
        out.format.file_format = 'PNG'
        out.format.color_mode = 'BW'
        out.format.color_management = 'OVERRIDE'
        out.format.view_settings.view_transform = 'Raw'
        nt.links.new(rl.outputs['team'], out.inputs[0])
        self.mask_out = out

    def _setup_light(self):
        s = bpy.context.scene
        w = bpy.data.worlds.new('sky')
        s.world = w
        w.use_nodes = True
        bg = w.node_tree.nodes['Background']
        bg.inputs[0].default_value = (0.62, 0.74, 1.0, 1)
        bg.inputs[1].default_value = 0.75
        sun = bpy.data.lights.new('sun', 'SUN')
        sun.energy = 5.2
        sun.angle = math.radians(2)
        sun.color = (1.0, 0.89, 0.72)
        o = bpy.data.objects.new('sun', sun)
        o.rotation_euler = Vector((-0.42, -0.78, 1.1)).to_track_quat('Z', 'Y').to_euler()
        s.collection.objects.link(o)
        cam = bpy.data.cameras.new('cam')
        cam.type = 'ORTHO'
        self.cam = bpy.data.objects.new('cam', cam)
        self.cam.rotation_euler = (math.radians(60), 0, math.radians(45))
        s.collection.objects.link(self.cam)
        s.camera = self.cam

    def ground(self, size=30):
        me = bpy.data.meshes.new('ground')
        k = size / 2
        me.from_pydata([(-k, -k, 0), (k, -k, 0), (k, k, 0), (-k, k, 0)], [], [(0, 1, 2, 3)])
        o = bpy.data.objects.new('ground', me)
        o.is_shadow_catcher = True
        bpy.context.scene.collection.objects.link(o)
        return o

    def render(self, path, w, h, ax, ay):
        """Renders w x h game pixels with the world origin at (ax, ay); writes path.png and path_team.png."""
        s = bpy.context.scene
        s.render.resolution_x = w * SCALE
        s.render.resolution_y = h * SCALE
        s.render.resolution_percentage = 100
        self.cam.data.ortho_scale = max(w, h) / PX_PER_UNIT
        rot = self.cam.rotation_euler.to_matrix()
        self.cam.location = (rot @ Vector(((w / 2 - ax) / PX_PER_UNIT, (ay - h / 2) / PX_PER_UNIT, 0))) + rot @ Vector((0, 0, 60))
        self.cam.data.clip_end = 200
        folder, name = os.path.split(path)
        os.makedirs(folder, exist_ok=True)
        self.mask_out.base_path = folder
        self.mask_out.file_slots[0].path = name + '_team#'
        s.frame_set(1)
        s.render.filepath = path + '.png'
        bpy.ops.render.render(write_still=True)
        os.replace(path + '_team1.png', path + '_team.png')

    # ---------- materials ----------

    def mat(self, name, tex=None, color=(1, 1, 1), scale=1.0, sat=1.0, val=1.0, rough=None, bump=1.0,
            team=False, metal=0.0, emit=0.0, grime=0.55, mix=0.0, vary=0.0):
        """`mix` pulls the texture colour towards `color`; `scale` is texture repeats per tile;
        `vary` changes the brightness per loose piece (leaves, stones)."""
        if name in self.mats:
            return self.mats[name]
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        N, L = nt.nodes, nt.links
        bsdf = N['Principled BSDF']
        bsdf.inputs['Metallic'].default_value = metal
        bsdf.inputs['Specular'].default_value = 0.3
        bsdf.inputs['Roughness'].default_value = 0.85 if rough is None else rough

        def rgb_mix(kind, fac, a, b):
            n = N.new('ShaderNodeMixRGB')
            n.blend_type = kind
            for i, v in enumerate((fac, a, b)):
                if hasattr(v, 'links'):
                    L.new(v, n.inputs[i])
                else:
                    n.inputs[i].default_value = v
            return n.outputs[0]

        def math_node(op, a, b=0.0, clamp=False):
            n = N.new('ShaderNodeMath')
            n.operation = op
            n.use_clamp = clamp
            for i, v in enumerate((a, b)):
                if hasattr(v, 'links'):
                    L.new(v, n.inputs[i])
                else:
                    n.inputs[i].default_value = v
            return n.outputs[0]

        rgba = (*color, 1)
        if tex:
            uv = N.new('ShaderNodeUVMap')
            mp = N.new('ShaderNodeMapping')
            mp.inputs['Scale'].default_value = (scale, scale, scale)
            L.new(uv.outputs[0], mp.inputs[0])

            def img(kind, raw):
                n = N.new('ShaderNodeTexImage')
                n.image = bpy.data.images.load(os.path.join(self.tex_dir, f'{tex}_{kind}.jpg'), check_existing=True)
                if raw:
                    n.image.colorspace_settings.name = 'Non-Color'
                L.new(mp.outputs[0], n.inputs[0])
                return n.outputs[0]

            hs = N.new('ShaderNodeHueSaturation')
            hs.inputs['Saturation'].default_value = sat
            hs.inputs['Value'].default_value = val
            L.new(img('col', False), hs.inputs['Color'])
            col = rgb_mix('MULTIPLY', 1.0, hs.outputs[0], rgba)
            if mix:
                col = rgb_mix('MIX', mix, col, rgba)
            if rough is None:
                L.new(img('rough', True), bsdf.inputs['Roughness'])
            nm = N.new('ShaderNodeNormalMap')
            nm.inputs['Strength'].default_value = bump
            L.new(img('nor', True), nm.inputs['Color'])
            L.new(nm.outputs[0], bsdf.inputs['Normal'])
        else:
            c = N.new('ShaderNodeRGB')
            c.outputs[0].default_value = rgba
            col = c.outputs[0]

        geo = N.new('ShaderNodeNewGeometry')
        pos = geo.outputs['Position']
        if vary:
            f = math_node('ADD', 1 - vary, math_node('MULTIPLY', geo.outputs['Random Per Island'], 2 * vary))
            hs = N.new('ShaderNodeHueSaturation')
            L.new(f, hs.inputs['Value'])
            L.new(col, hs.inputs['Color'])
            col = hs.outputs[0]
        if grime:
            blot = N.new('ShaderNodeTexNoise')
            blot.inputs['Scale'].default_value = 2.6
            blot.inputs['Detail'].default_value = 6
            L.new(pos, blot.inputs['Vector'])
            f = math_node('MULTIPLY', math_node('SUBTRACT', blot.outputs[0], 0.42, True), 2.4 * grime, True)
            col = rgb_mix('MULTIPLY', f, col, (0.38, 0.36, 0.32, 1))
            ao = N.new('ShaderNodeAmbientOcclusion')
            ao.inputs['Distance'].default_value = 0.22
            ao.samples = 6
            f = math_node('MULTIPLY', math_node('SUBTRACT', 1.0, ao.outputs['AO'], True), 1.3 * grime, True)
            col = rgb_mix('MULTIPLY', f, col, (0.22, 0.2, 0.18, 1))
        if self.cuts:
            jag = N.new('ShaderNodeTexNoise')
            jag.inputs['Scale'].default_value = 5
            L.new(pos, jag.inputs['Vector'])
            total = 0.0
            for centre, radius in self.cuts:
                d = N.new('ShaderNodeVectorMath')
                d.operation = 'DISTANCE'
                L.new(pos, d.inputs[0])
                d.inputs[1].default_value = centre
                near = math_node('SUBTRACT', 1.95, math_node('DIVIDE', d.outputs['Value'], radius), True)
                total = math_node('MAXIMUM', total, near)
            f = math_node('MULTIPLY', total, math_node('MULTIPLY', jag.outputs[0], 1.9), True)
            col = rgb_mix('MULTIPLY', f, col, (0.09, 0.08, 0.075, 1))
        L.new(col, bsdf.inputs['Base Color'])
        if emit:
            bsdf.inputs['Emission'].default_value = rgba
            bsdf.inputs['Emission Strength'].default_value = emit
        a = N.new('ShaderNodeOutputAOV')
        a.name = 'team'
        a.inputs['Value'].default_value = 1.0 if team else 0.0
        self.mats[name] = m
        return m

    # ---------- parts ----------

    def add(self, verts, faces, mat, tag='prop', smooth=False):
        me = bpy.data.meshes.new(tag)
        me.from_pydata([tuple(v) for v in verts], [], faces)
        o = bpy.data.objects.new(tag, me)
        me.materials.append(mat)
        bpy.context.scene.collection.objects.link(o)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces:
            f.smooth = smooth
        bm.to_mesh(me)
        bm.free()
        self.parts.append((o, tag))
        return o

    def box(self, x0, x1, y0, y1, z0, z1, mat, tag='prop', taper=0.0):
        t = taper
        v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
             (x0 + t, y0 + t, z1), (x1 - t, y0 + t, z1), (x1 - t, y1 - t, z1), (x0 + t, y1 - t, z1)]
        return self.add(v, [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], mat, tag)

    def beam(self, a, b, w, mat, tag='beam', h=None):
        """Square bar from a to b."""
        a, b = Vector(a), Vector(b)
        d = (b - a).normalized()
        side = d.cross(Vector((0, 0, 1)))
        side = side.normalized() if side.length > 1e-4 else Vector((1, 0, 0))
        up = side.cross(d)
        s, u = side * w / 2, up * (h or w) / 2
        v = [p + i * s + j * u for p in (a, b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        return self.add(v, [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], mat, tag)

    def cone(self, x, y, z0, z1, r0, r1, n, mat, tag='prop', turn=0.0, smooth=False):
        """Prism, cone or spire with n sides; turn=0.5 puts flat sides on the axes for n=4 and 8."""
        ang = [(i + turn) / n * math.tau for i in range(n)]
        v = [(x + math.cos(a) * r0, y + math.sin(a) * r0, z0) for a in ang]
        faces = [tuple(range(n))]
        if r1 > 1e-4:
            v += [(x + math.cos(a) * r1, y + math.sin(a) * r1, z1) for a in ang]
            faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)] + [tuple(range(n, 2 * n))]
        else:
            v.append((x, y, z1))
            faces += [(i, (i + 1) % n, n) for i in range(n)]
        return self.add(v, faces, mat, tag, smooth)

    def plate(self, polys, thick, a, b, off, mat, tag, z=0.0):
        """Extrudes 2D outlines (first = outer, rest = holes) standing on the line a -> b.

        Local x runs along the line, local y is height; `off` moves the plate along the outward normal,
        which is to the right of a -> b."""
        cu = bpy.data.curves.new(tag, 'CURVE')
        cu.dimensions = '2D'
        cu.fill_mode = 'BOTH'
        cu.extrude = thick / 2
        for p in polys:
            sp = cu.splines.new('POLY')
            sp.points.add(len(p) - 1)
            for i, (px, py) in enumerate(p):
                sp.points[i].co = (px, py, 0, 1)
            sp.use_cyclic_u = True
        tmp = bpy.data.objects.new('tmp', cu)
        me = bpy.data.meshes.new_from_object(tmp)
        a, b = Vector((*a, 0)), Vector((*b, 0))
        d = (b - a).normalized()
        n = Vector((d.y, -d.x, 0))
        base = a + n * off + Vector((0, 0, z))
        verts = [base + d * v.co.x + Vector((0, 0, v.co.y)) + n * v.co.z for v in me.vertices]
        faces = [tuple(p.vertices) for p in me.polygons]
        bpy.data.objects.remove(tmp)
        return self.add(verts, faces, mat, tag)

    def wall(self, a, b, z0, z1, mat, openings=(), thick=0.1, peak=0.0, tag='wall', style=None):
        """Wall from a to b seen from its right side. `peak` adds a gable. Openings: dicts with s, z, w, h, kind."""
        L = (Vector(b) - Vector(a)).length
        outer = [(0, z0), (L, z0), (L, z1)] + ([(L / 2, z1 + peak)] if peak else []) + [(0, z1)]
        holes = [opening_outline(o, 0) for o in openings]
        self.plate([outer] + holes, thick, a, b, -thick / 2, mat, tag)
        for o in openings:
            self._fill_opening(o, a, b, thick, style or self.style)

    def _fill_opening(self, o, a, b, thick, st):
        kind = o['kind']
        d = o.get('frame', 0.035)
        if d:
            ring = opening_outline(o, d)
            self.plate([ring, opening_outline(o, 0)], 0.06, a, b, 0.0, st['trim'], 'trim')
        if kind in ('door', 'gate'):
            inner = opening_outline(o, 0)
            self.plate([inner], 0.03, a, b, -thick * 0.65, st['door'], 'door')
            for k in (0.25, 0.6):
                z = o['z'] + o['h'] * k
                self.plate([[(o['s'] - o['w'] * 0.45, z), (o['s'] + o['w'] * 0.45, z),
                             (o['s'] + o['w'] * 0.45, z + 0.02), (o['s'] - o['w'] * 0.45, z + 0.02)]],
                           0.02, a, b, -thick * 0.65 + 0.02, st['iron'], 'door')
        elif kind != 'open':
            self.plate([opening_outline(o, 0)], 0.01, a, b, -thick * 0.6, st['lit' if o.get('lit') else 'glass'], 'glass')
            if kind == 'rose':
                r = o['w'] / 2
                cz = o['z'] + r
                for i in range(8):
                    t = i / 8 * math.pi
                    dx, dz = math.cos(t), math.sin(t)
                    nx, nz = -dz * 0.007, dx * 0.007
                    self.plate([[(o['s'] - dx * r + nx, cz - dz * r + nz), (o['s'] + dx * r + nx, cz + dz * r + nz),
                                 (o['s'] + dx * r - nx, cz + dz * r - nz), (o['s'] - dx * r - nx, cz - dz * r - nz)]],
                               0.03, a, b, -thick * 0.4, st['trim'], 'trim')
                hub = [(o['s'] + math.cos(t / 12 * math.tau) * r * 0.32, cz + math.sin(t / 12 * math.tau) * r * 0.32) for t in range(12)]
                self.plate([hub], 0.035, a, b, -thick * 0.4, st['trim'], 'trim')
            else:
                w = 0.012
                self.plate([[(o['s'] - w, o['z']), (o['s'] + w, o['z']), (o['s'] + w, o['z'] + o['h'] * 0.97), (o['s'] - w, o['z'] + o['h'] * 0.97)]],
                           0.03, a, b, -thick * 0.4, st['trim'], 'trim')

    def slab(self, quad, thick, mat, tag='roof'):
        """Sloped or flat panel through the given corner points, thickened along its normal."""
        q = [Vector(p) for p in quad]
        n = (q[1] - q[0]).cross(q[2] - q[0]).normalized()
        if n.z < 0:
            n = -n
        k = len(q)
        v = q + [p + n * thick for p in q]
        faces = [tuple(range(k)), tuple(range(k, 2 * k))] + [(i, (i + 1) % k, k + (i + 1) % k, k + i) for i in range(k)]
        return self.add(v, faces, mat, tag)

    def gable_roof(self, x0, x1, y0, y1, z, rise, axis, over=0.07, thick=0.035, crest=True, mat='roof'):
        """Slate roof with visible rafters below it; the ridge runs along `axis`."""
        st = self.style

        def pt(along, across, h):
            return (along, across, h) if axis == 'x' else (across, along, h)

        a0, a1, c0, c1 = (x0, x1, y0, y1) if axis == 'x' else (y0, y1, x0, x1)
        mid, half = (c0 + c1) / 2, (c1 - c0) / 2
        slope = rise / half
        for sgn in (-1, 1):
            e = mid + sgn * (half + over)
            ze = z - over * slope
            self.slab([pt(a0 - over, e, ze), pt(a1 + over, e, ze), pt(a1 + over, mid, z + rise), pt(a0 - over, mid, z + rise)], thick, st[mat])
            n = max(3, int((a1 - a0) / 0.17))
            for i in range(n + 1):
                at = a0 + 0.06 + (a1 - a0 - 0.12) * i / n
                self.beam(pt(at, e, ze - 0.02), pt(at, mid, z + rise - 0.02), 0.032, st['beam'], 'rafter')
            for k in (0.33, 0.68):
                ce = mid + sgn * half * (1 - k)
                self.beam(pt(a0, ce, z + rise * k - 0.05), pt(a1, ce, z + rise * k - 0.05), 0.035, st['beam'], 'rafter')
        self.beam(pt(a0 - over, mid, z + rise - 0.03), pt(a1 + over, mid, z + rise - 0.03), 0.05, st['beam'], 'rafter')
        if crest:
            self.beam(pt(a0 - over, mid, z + rise + thick), pt(a1 + over, mid, z + rise + thick), 0.045, st['lead'], 'roof')

    def coping(self, x0, x1, y0, y1, z, rise, axis, at):
        """Stone edge on a gable, standing proud of the roof."""
        mid, half = ((y0 + y1) / 2, (y1 - y0) / 2) if axis == 'x' else ((x0 + x1) / 2, (x1 - x0) / 2)
        for sgn in (-1, 1):
            p = [(at, mid + sgn * (half + 0.06), z - 0.03), (at, mid, z + rise + 0.05)]
            if axis == 'y':
                p = [(q[1], q[0], q[2]) for q in p]
            self.beam(p[0], p[1], 0.1, self.style['trim'], 'trim', 0.07)

    def crenels(self, x0, x1, y0, y1, z, mat, h=0.1, w=0.1, gap=0.08, t=0.07, corbels=True):
        """Battlement around a rectangle, on a corbelled ledge."""
        o = 0.05
        X0, X1, Y0, Y1 = x0 - o, x1 + o, y0 - o, y1 + o
        self.box(X0, X1, Y0, Y0 + t, z, z + 0.07, mat, 'wall')
        self.box(X0, X1, Y1 - t, Y1, z, z + 0.07, mat, 'wall')
        self.box(X0, X0 + t, Y0 + t, Y1 - t, z, z + 0.07, mat, 'wall')
        self.box(X1 - t, X1, Y0 + t, Y1 - t, z, z + 0.07, mat, 'wall')
        for lo, hi, axis in ((X0, X1, 'x'), (Y0, Y1, 'y')):
            n = max(2, round((hi - lo + gap) / (w + gap)))
            step = (hi - lo - w) / (n - 1)
            for i in range(n):
                s = lo + i * step
                for edge in (0, 1):
                    if axis == 'x':
                        b = (s, s + w, Y0 if not edge else Y1 - t, Y0 + t if not edge else Y1)
                    else:
                        b = (X0 if not edge else X1 - t, X0 + t if not edge else X1, s, s + w)
                    self.box(*b, z + 0.069, z + 0.07 + h, mat, 'wall', 0.006)
            if corbels:
                m = max(2, round((hi - lo) / 0.13))
                for i in range(m):
                    s = lo + 0.05 + (hi - lo - 0.1) * i / (m - 1)
                    if axis == 'x':
                        self.box(s - 0.022, s + 0.022, Y0, Y0 + t, z - 0.07, z, self.style['trim'], 'trim')
                    else:
                        self.box(X1 - t, X1, s - 0.022, s + 0.022, z - 0.07, z, self.style['trim'], 'trim')

    def buttress(self, x, y, dx, dy, h, w=0.1, d=0.16, pinnacle=0.0):
        """Stepped buttress growing out of a wall point in direction (dx, dy)."""
        m, tr = self.style['wall'], self.style['trim']
        for k, depth in ((0.55, d), (1.0, d * 0.6)):
            z0 = 0 if k < 1 else h * 0.55
            hw = w / 2
            if dx:
                b = (min(x, x + dx * depth), max(x, x + dx * depth), y - hw, y + hw)
            else:
                b = (x - hw, x + hw, min(y, y + dy * depth), max(y, y + dy * depth))
            self.box(*b, z0, h * k, m, 'wall')
            self.box(b[0] - 0.012, b[1] + 0.012, b[2] - 0.012, b[3] + 0.012, h * k, h * k + 0.035, tr, 'trim', 0.02)
        if pinnacle:
            px, py = x + dx * d * 0.3, y + dy * d * 0.3
            self.pinnacle(px, py, h + 0.03, pinnacle)

    def pinnacle(self, x, y, z, h, r=0.055):
        tr = self.style['trim']
        self.box(x - r * 0.7, x + r * 0.7, y - r * 0.7, y + r * 0.7, z, z + h * 0.4, tr, 'trim')
        self.cone(x, y, z + h * 0.38, z + h * 0.45, r * 1.25, r * 1.25, 4, tr, 'trim', 0.5)
        self.cone(x, y, z + h * 0.45, z + h, r, 0, 4, tr, 'trim', 0.5)

    def spire(self, x, y, z, r, h, n=4):
        st = self.style
        self.cone(x, y, z, z + h, r, 0.012, n, st['roof'], 'spire', 0.5)
        for i in range(n):
            a = (i + 0.5) / n * math.tau
            self.beam((x + math.cos(a) * r * 0.93, y + math.sin(a) * r * 0.93, z - 0.02), (x, y, z + h * 0.96), 0.03, st['beam'], 'spire_frame')
        self.cone(x, y, z + h - 0.02, z + h + 0.05, 0.022, 0.022, 6, st['gold'], 'spire')
        self.beam((x, y, z + h), (x, y, z + h + 0.14), 0.014, st['iron'], 'spire')

    def banner(self, a, b, s, z_top, w, length, off=0.035):
        """Hanging cloth in the player colour on the wall a -> b."""
        st = self.style
        a3, b3 = Vector((*a, 0)), Vector((*b, 0))
        d = (b3 - a3).normalized()
        n = Vector((d.y, -d.x, 0))
        cols, rows = 6, 14
        v, f = [], []
        for j in range(rows + 1):
            t = j / rows
            for i in range(cols + 1):
                u = i / cols - 0.5
                drop = length * t - (abs(u) * 0.35 * w if j == rows else 0)
                wave = 0.012 * math.sin(i * 1.9 + j * 0.5) * (0.4 + t)
                v.append(a3 + d * (s + u * w) + n * (off + 0.012 + wave) + Vector((0, 0, z_top - drop)))
        for j in range(rows):
            for i in range(cols):
                p = j * (cols + 1) + i
                f.append((p, p + 1, p + cols + 2, p + cols + 1))
        self.add(v, f, st['team'], 'cloth', True)
        p = a3 + n * (off + 0.012) + Vector((0, 0, z_top))
        self.beam(p + d * (s - w * 0.62), p + d * (s + w * 0.62), 0.022, st['gold'], 'cloth')

    def gargoyle(self, x, y, z, dx, dy, s=0.12):
        """Crouching beast that leans out of a corner."""
        tr = self.style['trim']
        d = Vector((dx, dy, 0)).normalized()
        side = Vector((-d.y, d.x, 0))
        p = Vector((x, y, z))
        self.beam(p, p + d * s + Vector((0, 0, s * 0.25)), s * 0.42, tr, 'trim')
        self.beam(p + d * s * 0.9 + Vector((0, 0, s * 0.3)), p + d * s * 1.45 + Vector((0, 0, s * 0.3)), s * 0.3, tr, 'trim')
        for sgn in (-1, 1):
            q = p + d * s * 0.35 + Vector((0, 0, s * 0.3))
            self.add([q, q + side * sgn * s * 0.75 + Vector((0, 0, s * 0.8)), q - d * s * 0.5 + side * sgn * s * 0.6 + Vector((0, 0, s * 0.2)),
                      q + Vector((0, 0, s * 0.1))], [(0, 1, 2), (0, 1, 3), (1, 2, 3), (0, 2, 3)], tr, 'trim')

    def framing(self, a, b, z0, z1, n, off=0.012, w=0.045, braces=True):
        """Exposed timber frame on the outside of the wall a -> b."""
        m = self.style['beam']
        a3, b3 = Vector((*a, 0)), Vector((*b, 0))
        d = (b3 - a3).normalized()
        o = Vector((d.y, -d.x, 0)) * off
        up = Vector((0, 0, 1))
        for z in (z0 + w / 2, z1 - w / 2):
            self.beam(a3 + o + up * z, b3 + o + up * z, w, m, 'beam')
        for i in range(n + 1):
            p = a3.lerp(b3, i / n) + o
            self.beam(p + up * z0, p + up * z1, w, m, 'beam')
        if braces:
            for i, sgn in ((0, 1), (n - 1, -1)):
                p, q = a3.lerp(b3, i / n) + o, a3.lerp(b3, (i + 1) / n) + o
                if sgn < 0:
                    p, q = q, p
                self.beam(p + up * z0, q + up * z1, w * 0.8, m, 'beam')

    def low_wall(self, a, b, h, mat, t=0.07, tag='prop'):
        """Free-standing low wall or fence plinth from a to b."""
        self.beam((*a, h / 2), (*b, h / 2), t, mat, tag, h)

    def fence(self, a, b, h=0.2, step=0.2):
        m = self.style['beam']
        va, vb = Vector((*a, 0)), Vector((*b, 0))
        n = max(1, round((vb - va).length / step))
        for i in range(n + 1):
            p = va.lerp(vb, i / n)
            self.beam(p, p + Vector((0, 0, h * self.rnd.uniform(0.95, 1.15))), 0.04, m, 'prop')
        for k in (0.45, 0.85):
            u = Vector((0, 0, h * k))
            self.beam(va + u, vb + u, 0.022, m, 'prop')

    def tufts(self, points, height, mat, blades=5, spread=0.03, width=0.008, tag='prop'):
        """Many thin upright blades (crops, straw, reeds) in one mesh."""
        r = self.rnd
        v, f = [], []
        for x, y, z, k in points:
            for _ in range(blades):
                a = r.random() * math.tau
                bx, by = x + r.uniform(-1, 1) * spread, y + r.uniform(-1, 1) * spread
                h = height * k * r.uniform(0.75, 1.15)
                dx, dy = math.cos(a) * width, math.sin(a) * width
                lx, ly = r.uniform(-0.25, 0.25) * h, r.uniform(-0.25, 0.25) * h
                i = len(v)
                v += [(bx - dx, by - dy, z), (bx + dx, by + dy, z), (bx + dx * 1.6 + lx, by + dy * 1.6 + ly, z + h), (bx - dx * 1.6 + lx, by - dy * 1.6 + ly, z + h)]
                f.append((i, i + 1, i + 2, i + 3))
        if v:
            me = bpy.data.meshes.new(tag)
            me.from_pydata(v, [], f)
            me.materials.append(mat)
            o = bpy.data.objects.new(tag, me)
            bpy.context.scene.collection.objects.link(o)
            self.parts.append((o, tag))

    def target(self, x, y, z, r, yaw):
        """Archery butt on a trestle; yaw is the direction the face looks to."""
        d = Vector((math.cos(yaw), math.sin(yaw), 0))
        side = Vector((-d.y, d.x, 0))
        c = Vector((x, y, z))
        for sgn in (-1, 1):
            self.beam(c + side * sgn * r * 0.7 - Vector((0, 0, z)), c + side * sgn * r * 0.45 + Vector((0, 0, r)), 0.03, self.style['beam'], 'prop')
        self.beam(c - d * 0.25 - Vector((0, 0, z)), c + Vector((0, 0, r * 0.7)), 0.03, self.style['beam'], 'prop')
        for k, m, off in ((1.0, 'straw', 0.05), (0.8, 'white', 0.056), (0.55, 'team', 0.062), (0.26, 'gold', 0.068)):
            ring = [c + d * off + side * math.cos(i / 20 * math.tau) * r * k + Vector((0, 0, math.sin(i / 20 * math.tau) * r * k)) for i in range(20)]
            back = [p - d * (0.07 if k == 1.0 else 0.01) for p in ring]
            self.add(ring + back, [tuple(range(20)), tuple(range(20, 40))] + [(i, (i + 1) % 20, 20 + (i + 1) % 20, 20 + i) for i in range(20)], self.style[m], 'prop')

    # ---------- debris ----------

    def chunk(self, p, s, mat, tag='rubble'):
        r = self.rnd
        rot = Matrix.Rotation(r.random() * math.tau, 3, 'Z') @ Matrix.Rotation(r.uniform(-0.7, 0.7), 3, 'X')
        dims = Vector((r.uniform(0.6, 1.2), r.uniform(0.5, 0.9), r.uniform(0.35, 0.7))) * s
        v = []
        for i in (-1, 1):
            for j in (-1, 1):
                for k in (-1, 1):
                    q = Vector((i * dims.x, j * dims.y, k * dims.z)) / 2
                    q += Vector((r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-1, 1))) * s * 0.13
                    v.append(Vector(p) + rot @ q)
        self.add(v, [(0, 1, 3, 2), (4, 5, 7, 6), (0, 1, 5, 4), (2, 3, 7, 6), (0, 2, 6, 4), (1, 3, 7, 5)], mat, tag)

    def rubble(self, x, y, radius, height, n, beams=0, squash=1.0):
        """Mound of broken masonry with loose stones and charred beams."""
        r, st = self.rnd, self.style
        rings, seg = 7, 22
        seed = Vector((r.random() * 50, r.random() * 50, 0))

        def z_at(px, py):
            q = Vector(((px - x) / radius, (py - y) / (radius * squash), 0)).length
            lump = noise.noise(Vector((px, py, 0)) * 4.5 + seed) * 0.5 + 0.75
            return max(0.0, height * (1 - q ** 1.4) * lump) if q < 1 else 0.0

        v, f = [(x, y, z_at(x, y))], []
        for i in range(1, rings + 1):
            for k in range(seg):
                a = k / seg * math.tau
                q = i / rings * (1 + 0.3 * noise.noise(Vector((math.cos(a), math.sin(a), 3)) * 3.2 + seed))
                px, py = x + math.cos(a) * radius * q, y + math.sin(a) * radius * squash * q
                v.append((px, py, z_at(px, py) - (0.01 if i == rings else 0)))
        for k in range(seg):
            f.append((0, 1 + k, 1 + (k + 1) % seg))
            for i in range(rings - 1):
                p = 1 + i * seg
                f.append((p + k, p + (k + 1) % seg, p + seg + (k + 1) % seg, p + seg + k))
        self.add(v, f, st['rubble'], 'rubble')
        for _ in range(n):
            a, q = r.random() * math.tau, r.random() ** 0.6 * 1.12
            px, py = x + math.cos(a) * radius * q, y + math.sin(a) * radius * squash * q
            s = r.choice((0.05, 0.06, 0.08, 0.1, 0.14))
            self.chunk((px, py, z_at(px, py) + s * 0.12), s, st[r.choice(('wall', 'wall', 'trim', 'roof'))])
        for _ in range(beams):
            a, q = r.random() * math.tau, r.random() * 0.6
            px, py = x + math.cos(a) * radius * q, y + math.sin(a) * radius * squash * q
            b, l = r.random() * math.tau, r.uniform(0.18, 0.42)
            z = z_at(px, py)
            self.beam((px, py, z + 0.01), (px + math.cos(b) * l, py + math.sin(b) * l, z + r.uniform(0.02, 0.24)), 0.035, st['beam'], 'rubble')

    # ---------- damage and construction ----------

    def damage(self, scale_by_tag):
        """Bites the registered cut spheres out of all parts; tags with factor 0 or missing stay whole."""
        for i, (centre, radius) in enumerate(self.cuts):
            for tag, factor in scale_by_tag.items():
                hit = [o for o, t in self.parts if t == tag and _near(o, centre, radius * factor * 1.35)]
                if not hit or not factor:
                    continue
                cutter = self._cutter(centre, radius * factor, i * 7 + len(tag))
                for o in hit:
                    self._subtract(o, cutter, 0.4 if tag in ('spire', 'spire_frame') else 0.17)
                bpy.data.objects.remove(cutter)

    def _cutter(self, centre, radius, seed):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1)
        off = Vector((seed * 3.1, seed * 1.7, 0))
        for v in bm.verts:
            n = v.co.normalized()
            k = 1 + 0.34 * noise.noise(n * 1.8 + off) + 0.3 * noise.noise(n * 5.5 + off) + 0.16 * noise.noise(n * 13 + off)
            v.co = Vector(centre) + n * radius * k
        me = bpy.data.meshes.new('cut')
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new('cut', me)
        bpy.context.scene.collection.objects.link(o)
        return o

    def _subtract(self, o, cutter, min_size):
        m = o.modifiers.new('cut', 'BOOLEAN')
        m.operation = 'DIFFERENCE'
        m.solver = 'EXACT'
        m.object = cutter
        deps = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(o.evaluated_get(deps))
        o.modifiers.clear()
        o.data = me
        self._drop_crumbs(o, min_size)

    @staticmethod
    def _drop_crumbs(o, min_size):
        """A cut can leave tiny disconnected shards floating in the air."""
        bm = bmesh.new()
        bm.from_mesh(o.data)
        todo = set(bm.verts)
        while todo:
            stack, island = [todo.pop()], []
            while stack:
                v = stack.pop()
                island.append(v)
                for e in v.link_edges:
                    w = e.other_vert(v)
                    if w in todo:
                        todo.remove(w)
                        stack.append(w)
            span = max(max(v.co[i] for v in island) - min(v.co[i] for v in island) for i in range(3))
            if span < min_size:
                bmesh.ops.delete(bm, geom=island, context='VERTS')
        bm.to_mesh(o.data)
        bm.free()

    def cut_above(self, z, tags):
        """Construction stage: removes everything of the given tags above height z, with a ragged top."""
        for o, t in self.parts:
            if t not in tags:
                continue
            bm = bmesh.new()
            bm.from_mesh(o.data)
            r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, z), plane_no=(0, 0, 1), clear_outer=True)
            edges = [e for e in r['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
            if edges:
                bmesh.ops.holes_fill(bm, edges=edges)
            bm.to_mesh(o.data)
            bm.free()

    def drop(self, tags):
        keep = []
        for o, t in self.parts:
            if t in tags:
                bpy.data.objects.remove(o)
            else:
                keep.append((o, t))
        self.parts = keep

    def scaffold(self, x0, x1, y0, y1, h):
        """Timber scaffolding along the two visible sides."""
        m, d = self.style['beam_new'], 0.13
        levels = [z for z in (0.32, 0.64, 0.96, 1.28) if z < h + 0.1]
        for (a, b) in (((x0, y0 - d), (x1, y0 - d)), ((x1 + d, y0), (x1 + d, y1))):
            va, vb = Vector((*a, 0)), Vector((*b, 0))
            n = max(2, round((vb - va).length / 0.42))
            for i in range(n + 1):
                p = va.lerp(vb, i / n)
                self.beam(p, p + Vector((0, 0, h + 0.12)), 0.026, m, 'scaffold')
            for z in levels:
                up = Vector((0, 0, z))
                self.beam(va + up, vb + up, 0.09, self.style['plank'], 'scaffold', 0.016)
            self.beam(va, va.lerp(vb, 1 / n) + Vector((0, 0, h)), 0.02, m, 'scaffold')

    def finish(self):
        """Assigns UVs in tiles: u runs level, v runs up the slope, so courses follow walls and roofs."""
        for o, _ in self.parts:
            me = o.data
            layer = me.uv_layers.active or me.uv_layers.new(name='UVMap')
            mw = o.matrix_world
            for p in me.polygons:
                n = p.normal
                t = Vector((0, 0, 1)).cross(n)
                t = t.normalized() if t.length > 0.02 else Vector((1, 0, 0))
                b = n.cross(t)
                for li in p.loop_indices:
                    co = mw @ me.vertices[me.loops[li].vertex_index].co
                    layer.data[li].uv = (co.dot(t), co.dot(b))


def _near(o, centre, r):
    c = Vector(centre)
    lo = Vector([min(v.co[i] for v in o.data.vertices) for i in range(3)]) if o.data.vertices else None
    if lo is None:
        return False
    hi = Vector([max(v.co[i] for v in o.data.vertices) for i in range(3)])
    q = Vector([min(max(c[i], lo[i]), hi[i]) for i in range(3)])
    return (q - c).length < r


def opening_outline(o, grow):
    """2D outline of a window or door, enlarged by `grow` (the sill stays put for doors)."""
    s, w, h = o['s'], o['w'] / 2 + grow, o['h'] + grow
    door = o['kind'] in ('door', 'gate', 'open')
    z = o['z'] - (0 if door else grow)
    top = o['z'] + h
    if o['kind'] == 'rose':
        r = o['w'] / 2 + grow
        c = o['z'] + o['w'] / 2
        return [(s + math.cos(i / 24 * math.tau) * r, c + math.sin(i / 24 * math.tau) * r) for i in range(24)]
    if o.get('square'):
        return [(s - w, z), (s + w, z), (s + w, top), (s - w, top)]
    rise = min(2 * w * 0.866, (top - z) * 0.6)
    spring = top - rise
    pts = [(s - w, z), (s + w, z), (s + w, spring)]
    n = 6
    for i in range(1, n):
        a = i / n * math.radians(60)
        pts.append((s - w + 2 * w * math.cos(a), spring + rise * math.sin(a) / 0.866))
    pts.append((s, top))
    for i in range(n - 1, 0, -1):
        a = i / n * math.radians(60)
        pts.append((s + w - 2 * w * math.cos(a), spring + rise * math.sin(a) / 0.866))
    return pts + [(s - w, spring)]


def gothic_style(k):
    """The shared dark gothic material set."""
    k.style = {
        'wall': k.mat('wall', 'castle_wall_slates', (0.85, 0.85, 0.91), 1.25, 0.5, 0.95, bump=1.5),
        'wall2': k.mat('wall2', 'medieval_blocks_03', (1.3, 1.27, 1.26), 1.0, 0.6, 1.25, bump=1.3),
        'trim': k.mat('trim', 'medieval_blocks_03', (1.0, 0.98, 0.95), 2.2, 0.45, 1.45, bump=0.6, grime=0.8),
        'roof': k.mat('roof', 'roof_slates_02', (0.17, 0.20, 0.265), 1.15, 0.5, 0.95, bump=1.5, rough=0.85),
        'copper': k.mat('copper', 'roof_slates_02', (0.16, 0.30, 0.255), 1.15, 0.4, 0.95, bump=1.3, rough=0.85),
        'shingle': k.mat('shingle', 'roof_slates_02', (0.36, 0.23, 0.15), 1.0, 0.9, 0.9, bump=1.5, rough=0.9),
        'lead': k.mat('lead', None, (0.10, 0.11, 0.13), rough=0.8),
        'beam': k.mat('beam', 'dark_wooden_planks', (0.95, 0.75, 0.58), 1.5, 1.1, 1.2),
        'beam_new': k.mat('beam_new', 'weathered_planks', (2.3, 1.9, 1.4), 2.0, 0.9, 1.7),
        'plank': k.mat('plank', 'weathered_planks', (1.9, 1.5, 1.05), 2.0, 0.9, 1.4),
        'door': k.mat('door', 'weathered_planks', (1.3, 0.9, 0.65), 2.4, 1.2, 1.1),
        'iron': k.mat('iron', None, (0.05, 0.05, 0.055), rough=0.45, metal=0.6),
        'steel': k.mat('steel', None, (0.55, 0.57, 0.6), rough=0.3, metal=0.8, grime=0.3),
        'gold': k.mat('gold', None, (0.72, 0.44, 0.10), rough=0.35, metal=0.85, grime=0.3),
        'glass': k.mat('glass', None, (0.025, 0.035, 0.05), rough=0.12, grime=0),
        'lit': k.mat('lit', None, (1.0, 0.45, 0.11), emit=1.5, grime=0),
        'rubble': k.mat('rubble', 'rubble', (0.36, 0.33, 0.30), 1.6, 0.7, 0.9, bump=1.8),
        'paving': k.mat('paving', 'cobblestone_floor_04', (0.58, 0.56, 0.55), 1.1, 0.6, 0.85),
        'plaster': k.mat('plaster', 'worn_plaster_wall', (1.15, 1.08, 0.95), 0.8, 0.8, 1.25),
        'thatch': k.mat('thatch', 'thatch_roof_angled', (1.15, 0.83, 0.47), 1.3, 1.0, 1.4, bump=1.6, rough=0.95),
        'soil': k.mat('soil', 'farm_soil', (0.95, 0.85, 0.75), 0.6, 0.9, 1.0),
        'dirt': k.mat('dirt', 'brown_mud_leaves_01', (0.80, 0.84, 0.74), 0.5, 0.6, 0.95),
        'straw': k.mat('straw', 'thatch_roof_angled', (3.4, 2.5, 1.2), 1.8, 1.0, 1.9),
        'fieldstone': k.mat('fieldstone', 'stone_wall_04', (0.95, 0.93, 0.92), 1.6, 0.7, 1.0, bump=1.3),
        'team': k.mat('team', None, (0.50, 0.50, 0.50), rough=0.8, team=True, grime=0.45),
        'white': k.mat('white', None, (0.7, 0.66, 0.56), rough=0.8),
    }
    return k.style
