#!/usr/bin/env python3
"""Model the building kit in Blender and export it as one GLB.

The city's buildings are textured boxes (facade textures with painted windows, balconies and shop
fronts). Up close the game adds these pieces in 3D on the street side, where the texture paints them
(city.js lays them out per building, src/world/kit.js draws the nearest with one instanced mesh per
piece):

    chajja       concrete sunshade over a window          sill         window sill
    grille_a/_b  box window grilles (two patterns)        ac           split AC outdoor unit on brackets
    balcony      projecting balcony slab                  railing      its MS railing (front and sides)
    awning_tarp  tarpaulin awning over a shop             awning_tin   corrugated tin awning
    fin          glass-tower mullion fin                  pipe         drain pipe down a facade
    dish         DTH satellite dish on the roof           cornice      heritage cornice band

The pieces are low-poly; their detail is in one texture atlas made here by rendering high-poly
models with Cycles (the grille and railing bars, the AC unit's fan grille and louvres, corrugated tin
and wrinkled tarpaulin) and painting the rest. Pieces that take a colour per building (paint on the
grilles, the wall colour on slabs, the tarpaulin's colour) are near-white in the atlas; the game tints
each instance. Vertex colours carry a little baked shading.

Pieces are in game units (metres, y up, +z out of the wall towards the street), anchored where they
meet the wall: see each builder for its anchor and which way it scales.

    python tools/models/build_kit.py public/models/building-kit.glb [--preview <folder>]
"""
import math
import os
import random
import sys
import tempfile

import bpy
import numpy as np

AW, AH = 1024, 512     # atlas size (px)
# Atlas cells: name -> (x, y, w, h) in px from the bottom-left (Blender's image convention).
CELLS = {
    'grille_a': (0, 256, 320, 256),
    'grille_b': (320, 256, 320, 256),
    'ac_front': (640, 320, 256, 192),
    'ac_side': (896, 320, 96, 192),
    'railing': (0, 128, 512, 128),
    'tin': (0, 0, 128, 128),
    'concrete': (128, 0, 128, 128),
    'white': (256, 64, 64, 64),
    'dark': (256, 0, 64, 64),
    'tarp': (512, 0, 256, 256),
    'stone': (768, 0, 128, 128),
}


def lin(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


# ---------------------------------------------------------------- high-poly models for the atlas

class Acc:
    """Accumulates quads and triangles for one Blender mesh."""
    def __init__(self):
        self.v, self.f = [], []

    def add(self, verts, faces):
        o = len(self.v)
        self.v.extend(verts)
        self.f.extend([tuple(i + o for i in f) for f in faces])

    def box(self, c, size, rot=0.0):
        """Box centred at c (x, y, z), size (sx, sy, sz), rotated rot about y (in the x-z plane)."""
        hx, hy, hz = (s / 2 for s in size)
        cr, sr = math.cos(rot), math.sin(rot)
        vs = []
        for x, y, z in ((-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
                        (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)):
            vs.append((c[0] + x * cr + z * sr, c[1] + y, c[2] - x * sr + z * cr))
        self.add(vs, [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (1, 2, 6, 5), (0, 4, 7, 3)])

    def bar(self, p0, p1, t, depth=None):
        """Square bar from p0 to p1 in the x-z plane (y = depth axis), t thick."""
        dx, dz = p1[0] - p0[0], p1[2] - p0[2]
        L = math.hypot(dx, dz)
        c = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2)
        self.box(c, (L + t, depth or t, t), -math.atan2(dz, dx))

    def ring(self, c, r, t, n=20, sides=6):
        """Round bar bent into a circle in the x-z plane."""
        vs, fs = [], []
        for i in range(n):
            a = math.tau * i / n
            ux, uz = math.cos(a), math.sin(a)
            for k in range(sides):
                b = math.tau * k / sides
                rr = r + math.cos(b) * t / 2
                vs.append((c[0] + ux * rr, c[1] + math.sin(b) * t / 2, c[2] + uz * rr))
        for i in range(n):
            for k in range(sides):
                a, b = i * sides + k, i * sides + (k + 1) % sides
                c2, d = ((i + 1) % n) * sides + (k + 1) % sides, ((i + 1) % n) * sides + k
                fs.append((a, b, c2, d))
        self.add(vs, fs)

    def obj(self, name, mat, smooth=False):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        me.update()
        if smooth:
            me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.data.materials.append(mat)
        return ob


def material(name, color, rough=0.5, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    return m


def model_grille_a(W, H):
    """Box-grille front: a frame, vertical bars, two rails and a band of rings (a common pattern)."""
    a = Acc()
    t = 0.022
    for x in (-W / 2 + t / 2, W / 2 - t / 2):
        a.bar((x, 0, t / 2), (x, 0, H - t / 2), t * 1.4)
    for z in (t / 2, H - t / 2, H * 0.34, H * 0.66):
        a.bar((-W / 2, 0, z), (W / 2, 0, z), t * (1.4 if z in (t / 2, H - t / 2) else 1.0))
    n = 13
    for i in range(1, n):
        x = -W / 2 + W * i / n
        a.bar((x, 0, 0), (x, 0, H), 0.014)
    for i in range(n):
        x = -W / 2 + W * (i + 0.5) / n
        a.ring((x, 0, H * 0.5), W / n * 0.42, 0.011)
    return a


def model_grille_b(W, H):
    """Diamond lattice of flats inside a frame, with a fan of rays across the top."""
    a = Acc()
    t = 0.022
    for x in (-W / 2 + t / 2, W / 2 - t / 2):
        a.bar((x, 0, t / 2), (x, 0, H - t / 2), t * 1.4)
    for z in (t / 2, H - t / 2, H * 0.78):
        a.bar((-W / 2, 0, z), (W / 2, 0, z), t * 1.3)
    s = 0.19   # diamond pitch
    k = -W
    while k < W + H:
        # Lines x - z = k and x + z = k, clipped to the lattice area (z 0..0.78 H).
        for sign in (1, -1):
            pts = []
            for z in (0.0, H * 0.78):
                x = k + sign * z - W / 2
                pts.append((x, 0, z))
            (x0, _, z0), (x1, _, z1) = pts
            # Clip to -W/2..W/2.
            def clip(xa, za, xb, zb):
                if xa < -W / 2:
                    za += (zb - za) * (-W / 2 - xa) / (xb - xa); xa = -W / 2
                if xa > W / 2:
                    za += (zb - za) * (W / 2 - xa) / (xb - xa); xa = W / 2
                return xa, za
            if max(x0, x1) < -W / 2 or min(x0, x1) > W / 2:
                continue
            xa, za = clip(x0, z0, x1, z1)
            xb, zb = clip(x1, z1, x0, z0)
            if math.hypot(xb - xa, zb - za) > 0.05:
                a.bar((xa, 0, za), (xb, 0, zb), 0.013)
        k += s
    # Rays across the top band from the middle of its bottom rail.
    c = (0, 0, H * 0.78)
    for i in range(1, 12):
        ang = math.pi * i / 12
        L = min((W / 2) / max(abs(math.cos(ang)), 1e-3), (H * 0.22) / max(math.sin(ang), 1e-3))
        a.bar(c, (c[0] + math.cos(ang) * L, 0, c[2] + math.sin(ang) * L), 0.012)
    a.ring((0, 0, H * 0.78), 0.06, 0.012)
    return a


def model_railing(W, H):
    """Balcony railing: flat top and bottom rails, square verticals, a band of rings near the top."""
    a = Acc()
    a.bar((-W / 2, 0, H - 0.02), (W / 2, 0, H - 0.02), 0.045)
    a.bar((-W / 2, 0, 0.03), (W / 2, 0, 0.03), 0.03)
    a.bar((-W / 2, 0, H * 0.72), (W / 2, 0, H * 0.72), 0.02)
    n = 30
    for i in range(n + 1):
        x = -W / 2 + W * i / n
        a.bar((x, 0, 0.03), (x, 0, H * 0.72), 0.016)
    for i in range(n):
        x = -W / 2 + W * (i + 0.5) / n
        a.ring((x, 0, H * 0.72 + (H * 0.28 - 0.02) / 2), min(W / n, H * 0.26) * 0.42, 0.01)
    return a


def model_ac():
    """Split AC outdoor unit, 0.8 x 0.6 x 0.3: casing, a round fan grille, the fan, side louvres."""
    case = Acc()
    W, H, D = 0.8, 0.6, 0.3
    # Casing as a shell open at the fan.
    case.box((0, D / 2, H / 2), (W, D, H))
    grille, fan, dark = Acc(), Acc(), Acc()
    cx, cz, r = -0.08, H / 2, 0.22
    for k in range(1, 8):
        grille.ring((cx, -0.006, cz), r * k / 7.5, 0.006, n=36, sides=4)
    for k in range(8):
        ang = math.pi * k / 8
        grille.bar((cx - math.cos(ang) * r, -0.006, cz - math.sin(ang) * r), (cx + math.cos(ang) * r, -0.006, cz + math.sin(ang) * r), 0.006)
    # The dark hole and fan blades behind the grille.
    dark.box((cx, 0.0, cz), (2 * r * 0.95, 0.004, 2 * r * 0.95))
    for k in range(3):
        ang = math.tau * k / 3 + 0.4
        fan.box((cx + math.cos(ang) * r * 0.45, -0.003, cz + math.sin(ang) * r * 0.45), (r * 0.8, 0.004, r * 0.35), -ang)
    # Louvres on the right-hand part of the front, and on the side.
    for k in range(10):
        z = 0.08 + k * 0.045
        grille.box((0.27, -0.004, z), (0.18, 0.008, 0.012))
        grille.box((W / 2 + 0.004, 0.12, z), (0.008, 0.16, 0.012))
    # Brand plate.
    dark.box((0.27, -0.004, 0.54), (0.12, 0.006, 0.025))
    return case, grille, fan, dark


def model_tin(L):
    """Corrugated sheet, L x L metres, ribs along y (the slope)."""
    a = Acc()
    n, pitch = 64, 0.076
    xs = [i * L / n for i in range(n + 1)]
    rows = 2
    verts, faces = [], []
    for i, x in enumerate(xs):
        z = 0.012 * math.sin(math.tau * x / pitch)
        for j in range(rows):
            verts.append((x - L / 2, -L / 2 + L * j / (rows - 1), z))
    for i in range(n):
        faces.append((i * rows, (i + 1) * rows, (i + 1) * rows + 1, i * rows + 1))
    a.add(verts, faces)
    return a


def model_tarp(L, rnd):
    """Tarpaulin: a sheet with soft wrinkles and a seam, L x L metres."""
    n = 96
    verts, faces = [], []
    waves = [(rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(3, 14), rnd.uniform(0, 6.3), rnd.uniform(0.002, 0.012)) for _ in range(14)]
    for j in range(n + 1):
        for i in range(n + 1):
            x, y = -L / 2 + L * i / n, -L / 2 + L * j / n
            z = sum(a * math.sin((dx * x + dy * y) * k + ph) for dx, dy, k, ph, a in waves)
            z -= 0.008 * math.exp(-((y - 0.15) / 0.02) ** 2)   # a welded seam
            verts.append((x, y, z))
    for j in range(n):
        for i in range(n):
            a = j * (n + 1) + i
            faces.append((a, a + 1, a + n + 2, a + n + 1))
    acc = Acc()
    acc.add(verts, faces)
    return acc


def setup_render(w_px, h_px, samples=24):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.resolution_x, scene.render.resolution_y = w_px, h_px
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = 'Standard'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.55, 0.55, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.9
    scene.world = world


def camera(loc, rot, ortho):
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    bpy.context.scene.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = ortho
    cam.data.sensor_fit = 'HORIZONTAL'
    cam.location = loc
    cam.rotation_euler = tuple(math.radians(a) for a in rot)
    bpy.context.scene.camera = cam


def sun(rot, energy=3.0):
    s = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    s.data.energy = energy
    s.data.angle = math.radians(8)
    s.rotation_euler = tuple(math.radians(a) for a in rot)
    bpy.context.scene.collection.objects.link(s)


def render_to(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)   # rows bottom to top
    bpy.data.images.remove(img)
    return px


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def render_cells(tmp, rnd):
    """Render the high-poly models. Returns name -> RGBA float array (rows from the bottom)."""
    out = {}
    light_grey = (0.8, 0.8, 0.78)
    # Front views: the camera at -y looking along +y; models in the x-z plane at y = 0.
    for name, fn, W, H in (('grille_a', model_grille_a, 1.9, 1.52), ('grille_b', model_grille_b, 1.9, 1.52),
                           ('railing', model_railing, 3.0, 0.75)):
        fresh()
        x, y, w, h = CELLS[name]
        setup_render(w, h)
        fn(W, H).obj(name, material('steel', light_grey, 0.45, 0.2))
        camera((0, -5, H / 2), (90, 0, 0), W)
        sun((60, 0, -35), 2.6)
        out[name] = render_to(os.path.join(tmp, name + '.png'))
    # The AC unit, front and side.
    fresh()
    case, grille, fan, dark = model_ac()
    case.obj('case', material('case', (0.86, 0.86, 0.84), 0.5))
    grille.obj('grille', material('grille', (0.7, 0.7, 0.7), 0.4, 0.3))
    fan.obj('fan', material('fan', (0.25, 0.25, 0.26), 0.6))
    dark.obj('dark', material('dark', (0.03, 0.03, 0.035), 0.8))
    sun((55, 0, -30), 2.8)
    x, y, w, h = CELLS['ac_front']
    setup_render(w, h)
    camera((0, -5, 0.3), (90, 0, 0), 0.8)
    out['ac_front'] = render_to(os.path.join(tmp, 'ac_front.png'))
    x, y, w, h = CELLS['ac_side']
    setup_render(w, h)
    cam = bpy.context.scene.camera
    cam.location, cam.rotation_euler = (5, 0.15, 0.3), (math.radians(90), 0, math.radians(90))
    cam.data.ortho_scale = 0.3
    out['ac_side'] = render_to(os.path.join(tmp, 'ac_side.png'))
    # Corrugated tin and tarpaulin from above with a raking light, as greyscale shading.
    for name, model, L in (('tin', model_tin(1.0), 1.0), ('tarp', model_tarp(2.0, rnd), 2.0)):
        fresh()
        x, y, w, h = CELLS[name]
        setup_render(w, h, 16)
        bpy.context.scene.render.film_transparent = False
        model.obj(name, material(name, (0.82, 0.82, 0.8), 0.35 if name == 'tin' else 0.8, 0.6 if name == 'tin' else 0.0), smooth=True)
        camera((0, 0, 5), (0, 0, 0), L)
        sun((50, 0, 70 if name == 'tin' else 120), 3.0)
        out[name] = render_to(os.path.join(tmp, name + '.png'))
    return out


def painted_cells(rnd):
    """Cells painted directly: concrete, stone, white and dark."""
    out = {}
    def noise(w, h, base, amp, scale):
        a = np.zeros((h, w), np.float32)
        for k, s in enumerate(scale):
            g = np.array([[rnd.random() for _ in range(w // s + 2)] for _ in range(h // s + 2)], np.float32)
            g = np.kron(g, np.ones((s, s), np.float32))[:h, :w]
            a += g * amp / (k + 1)
        return np.clip(base + a - amp * 0.8, 0, 1)
    for name, base, amp in (('concrete', 0.78, 0.12), ('stone', 0.74, 0.1), ('white', 0.9, 0.03), ('dark', 0.05, 0.03)):
        x, y, w, h = CELLS[name]
        g = noise(w, h, base, amp, (16, 4, 1))
        px = np.ones((h, w, 4), np.float32)
        tone = (1.0, 0.985, 0.95) if name != 'dark' else (1, 1, 1)
        for c in range(3):
            px[..., c] = g * tone[c]
        if name == 'stone':   # courses
            px[::32, :, :3] *= 0.8
        out[name] = px
    return out


def build_atlas(path, tmp, rnd):
    atlas = np.zeros((AH, AW, 4), np.float32)
    cells = {**render_cells(tmp, rnd), **painted_cells(rnd)}
    for name, (x, y, w, h) in CELLS.items():
        px = cells[name]
        assert px.shape[:2] == (h, w), (name, px.shape)
        if name in ('tin', 'tarp'):
            # Greyscale, normalised round a light mid-tone so the instance colour reads true.
            g = px[..., :3].mean(axis=2)
            g = 0.82 + (g - g.mean()) * 0.9
            px = np.dstack([g, g, g, np.ones_like(g)])
        atlas[y:y + h, x:x + w] = px
    # Grilles and the railing: hard alpha, and colour bled into the clear texels round the bars so
    # mipmaps don't fringe them with black.
    for name in ('grille_a', 'grille_b', 'railing', 'ac_front', 'ac_side'):
        x, y, w, h = CELLS[name]
        c = atlas[y:y + h, x:x + w]
        a = c[..., 3:4]     # (PNG renders: straight alpha)
        rgb = c[..., :3]
        mean = rgb[a[..., 0] > 0.5].mean(axis=0) if (a > 0.5).any() else np.array([0.7, 0.7, 0.7])
        rgb = np.where(a > 0.01, rgb, mean)
        c[..., :3] = np.clip(rgb, 0, 1)
        c[..., 3] = (a[..., 0] > 0.45).astype(np.float32) if name != 'ac_front' else 1.0
        if name == 'ac_side':
            c[..., 3] = 1.0
    img = bpy.data.images.new('kit_atlas', AW, AH, alpha=True)
    img.pixels.foreach_set(atlas.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    return path


# ---------------------------------------------------------------- low-poly pieces

class Piece:
    def __init__(self):
        self.v, self.uv, self.c, self.f = [], [], [], []

    def quad(self, ps, cell, uvr=(0, 0, 1, 1), shade=(1, 1, 1, 1)):
        """Quad from 4 points (counter-clockwise seen from the front), mapped to a sub-rect
        (u0, v0, u1, v1, fractions) of an atlas cell; shade per corner."""
        x, y, w, h = CELLS[cell]
        pad = 2
        u0 = (x + pad + uvr[0] * (w - 2 * pad)) / AW
        u1 = (x + pad + uvr[2] * (w - 2 * pad)) / AW
        v0 = (y + pad + uvr[1] * (h - 2 * pad)) / AH
        v1 = (y + pad + uvr[3] * (h - 2 * pad)) / AH
        o = len(self.v)
        self.v.extend(ps)
        self.uv.extend([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
        self.c.extend([shade] * 4 if isinstance(shade, (int, float)) else [s for s in shade])
        self.f.append((o, o + 1, o + 2, o + 3))

    def tri(self, ps, uvs, cell, shade=1.0):
        x, y, w, h = CELLS[cell]
        o = len(self.v)
        self.v.extend(ps)
        self.uv.extend([((x + 2 + u * (w - 4)) / AW, (y + 2 + v * (h - 4)) / AH) for u, v in uvs])
        self.c.extend([shade] * 3)
        self.f.append((o, o + 1, o + 2))

    def box(self, x0, x1, y0, y1, z0, z1, cell, shades=(1.0, 0.7, 0.92, 0.85), faces='tbfslr'):
        """Axis box; shades: top, bottom, front, sides. faces: which to make (k = back)."""
        st, sb, sf, ss = shades
        if 't' in faces:
            self.quad([(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)], cell, shade=st)
        if 'b' in faces:
            self.quad([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], cell, shade=sb)
        if 'f' in faces:
            self.quad([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], cell, shade=sf)
        if 'k' in faces:
            self.quad([(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)], cell, shade=sf)
        if 'r' in faces:
            self.quad([(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)], cell, shade=ss)
        if 'l' in faces:
            self.quad([(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)], cell, shade=ss)

    def tris(self):
        return sum(len(f) - 2 for f in self.f)


def piece_chajja():
    """Sunshade: 1 m wide (scale x to the window), 0.5 m deep, its underside at y = 0, the top
    falling 3 cm to the front edge."""
    p = Piece()
    d, t0, t1 = 0.5, 0.1, 0.07
    p.quad([(-0.5, t1, d), (0.5, t1, d), (0.5, t0, 0), (-0.5, t0, 0)], 'concrete', shade=(1.0, 1.0, 0.9, 0.9))
    p.quad([(-0.5, 0, 0), (0.5, 0, 0), (0.5, 0, d), (-0.5, 0, d)], 'concrete', shade=(0.45, 0.45, 0.7, 0.7))
    p.quad([(-0.5, 0, d), (0.5, 0, d), (0.5, t1, d), (-0.5, t1, d)], 'concrete', shade=0.9)
    p.quad([(0.5, 0, d), (0.5, 0, 0), (0.5, t0, 0), (0.5, t1, d)], 'concrete', shade=0.8)
    p.quad([(-0.5, 0, 0), (-0.5, 0, d), (-0.5, t1, d), (-0.5, t0, 0)], 'concrete', shade=0.8)
    return p


def piece_sill():
    """Window sill: 1 m wide (scale x), its top at y = 0, 0.1 m out from the wall."""
    p = Piece()
    p.box(-0.5, 0.5, -0.06, 0, 0, 0.1, 'concrete', faces='tbflr', shades=(1.0, 0.55, 0.9, 0.8))
    return p


def piece_grille(cell):
    """Box grille over a window: 1 x 1 (scale x to the width, y to the height), from y = 0, standing
    0.14 m out from the wall, its front, top and sides all bars."""
    p = Piece()
    D = 0.14
    p.quad([(-0.5, 0, D), (0.5, 0, D), (0.5, 1, D), (-0.5, 1, D)], cell, shade=1.0)
    p.quad([(-0.5, 1, D), (0.5, 1, D), (0.5, 1, 0), (-0.5, 1, 0)], cell, uvr=(0, 0.0, 1, 0.12), shade=0.95)
    p.quad([(0.5, 0, D), (0.5, 0, 0), (0.5, 1, 0), (0.5, 1, D)], cell, uvr=(0.0, 0, 0.08, 1), shade=0.85)
    p.quad([(-0.5, 0, 0), (-0.5, 0, D), (-0.5, 1, D), (-0.5, 1, 0)], cell, uvr=(0.92, 0, 1.0, 1), shade=0.85)
    return p


def piece_ac():
    """Split AC outdoor unit on two angle brackets: 0.8 wide, 0.6 tall, 0.3 deep, its bottom at y = 0,
    its centre 0.04 m out from the wall plus its depth."""
    p = Piece()
    z0, z1 = 0.06, 0.36
    p.quad([(-0.4, 0, z1), (0.4, 0, z1), (0.4, 0.6, z1), (-0.4, 0.6, z1)], 'ac_front')
    p.quad([(0.4, 0, z1), (0.4, 0, z0), (0.4, 0.6, z0), (0.4, 0.6, z1)], 'ac_side', shade=0.88)
    p.quad([(-0.4, 0, z0), (-0.4, 0, z1), (-0.4, 0.6, z1), (-0.4, 0.6, z0)], 'ac_side', uvr=(1, 0, 0, 1), shade=0.8)
    p.quad([(-0.4, 0.6, z1), (0.4, 0.6, z1), (0.4, 0.6, z0), (-0.4, 0.6, z0)], 'white', shade=0.97)
    p.quad([(-0.4, 0, z0), (0.4, 0, z0), (0.4, 0, z1), (-0.4, 0, z1)], 'white', shade=0.5)
    for x in (-0.3, 0.3):    # brackets: an L of angle under the unit back to the wall
        p.box(x - 0.015, x + 0.015, -0.03, 0, 0, z1 + 0.02, 'dark', faces='tflr')
        p.box(x - 0.015, x + 0.015, -0.25, 0, 0, 0.03, 'dark', faces='flr')
    return p


def piece_balcony():
    """Balcony slab: 1 m wide (scale x), 0.9 m deep, its top at y = 0 (the floor level)."""
    p = Piece()
    p.box(-0.5, 0.5, -0.16, 0, 0, 0.9, 'concrete', faces='tbflr', shades=(0.95, 0.5, 0.88, 0.8))
    return p


def piece_railing():
    """Its railing: front and both sides, 0.9 m tall from y = 0, a 3 m wide railing image scaled to
    1 m (scale x with the balcony)."""
    p = Piece()
    D, H = 0.86, 0.9
    p.quad([(-0.5, 0, D), (0.5, 0, D), (0.5, H, D), (-0.5, H, D)], 'railing')
    f = 0.86 / 3.0     # the sides show as much of the image as they are long
    p.quad([(0.5, 0, D), (0.5, 0, 0), (0.5, H, 0), (0.5, H, D)], 'railing', uvr=(0, 0, f, 1), shade=0.85)
    p.quad([(-0.5, 0, 0), (-0.5, 0, D), (-0.5, H, D), (-0.5, H, 0)], 'railing', uvr=(1 - f, 0, 1, 1), shade=0.85)
    return p


def piece_awning(cell):
    """Shop awning: 1 m wide (scale x; laid end to end along a shop front), from the wall at y = 0
    down to y = -0.45 at 1.3 m out, with a 0.2 m valance hanging at the front."""
    p = Piece()
    D, drop, val = 1.3, 0.45, 0.2
    vr = (0, 0, 1, 1) if cell == 'tarp' else (0, 0, 1, 1)
    p.quad([(-0.5, -drop, D), (0.5, -drop, D), (0.5, 0, 0), (-0.5, 0, 0)], cell, uvr=vr, shade=(1, 1, 0.92, 0.92))
    p.quad([(-0.5, -drop - val, D), (0.5, -drop - val, D), (0.5, -drop, D), (-0.5, -drop, D)], cell, uvr=(0, 0, 1, 0.15), shade=0.85)
    for x, sh in ((0.5, 0.8), (-0.5, 0.8)):
        pts = [(x, 0, 0), (x, -drop, D), (x, -drop - val, D)] if x > 0 else [(x, -drop - val, D), (x, -drop, D), (x, 0, 0)]
        p.tri(pts, [(0, 1), (1, 0.6), (1, 0.5)], cell, shade=sh)
    return p


def piece_fin():
    """Glass-tower mullion fin: 0.1 m wide, 0.4 m deep, 1 m tall (scale y), from y = 0."""
    p = Piece()
    p.box(-0.05, 0.05, 0, 1, 0, 0.4, 'white', faces='flr', shades=(1, 1, 0.95, 0.8))
    return p


def piece_pipe():
    """Drain pipe: 0.11 m across, 0.08 m out from the wall, 1 m tall (scale y), from y = 0."""
    p = Piece()
    n, r, z = 6, 0.055, 0.085
    for k in range(n):
        a0, a1 = math.tau * k / n, math.tau * (k + 1) / n
        if math.sin((a0 + a1) / 2) < -0.6:
            continue    # the side against the wall
        x0, z0, x1, z1 = math.cos(a0) * r, z + math.sin(a0) * r, math.cos(a1) * r, z + math.sin(a1) * r
        sh = 0.75 + 0.25 * max(0, math.sin((a0 + a1) / 2))
        p.quad([(x1, 0, z1), (x0, 0, z0), (x0, 1, z0), (x1, 1, z1)], 'white', shade=sh)
    return p


def piece_dish():
    """DTH dish on a short mast: origin at the foot of the mast on the roof; the dish faces +z."""
    p = Piece()
    # Mast.
    p.box(-0.025, 0.025, 0, 0.75, -0.025, 0.025, 'dark', faces='fklr')
    # Dish: a shallow cone of 10 segments tilted to face up and out.
    c = (0, 0.85, 0.05)
    tilt = math.radians(35)
    R, depth, n = 0.3, 0.06, 10
    def tp(x, y, z):   # tilt about x, then move to c
        cy, sy = math.cos(tilt), math.sin(tilt)
        return (c[0] + x, c[1] + y * cy + z * sy, c[2] - y * sy + z * cy)
    rim = [tp(math.cos(math.tau * k / n) * R, math.sin(math.tau * k / n) * R * 1.1, depth) for k in range(n)]
    ctr = tp(0, 0, 0)
    for k in range(n):
        a, b = rim[k], rim[(k + 1) % n]
        p.tri([ctr, b, a], [(0.5, 0.5), (1, 1), (0, 1)], 'white', shade=0.95)
        p.tri([ctr, a, b], [(0.5, 0.5), (0, 1), (1, 1)], 'white', shade=0.7)
    # LNB arm.
    p.box(-0.012, 0.012, 0.75, 0.8, 0.02, 0.4, 'dark', faces='tflr')
    p.box(-0.03, 0.03, 0.78, 0.86, 0.38, 0.44, 'white', faces='tflrk')
    return p


def piece_cornice():
    """Heritage cornice band: 1 m long (scale x), stepping out 0.25 m over 0.32 m of height from
    y = 0 at the wall."""
    p = Piece()
    prof = [(0, 0), (0.06, 0.04), (0.08, 0.12), (0.16, 0.16), (0.18, 0.24), (0.25, 0.27), (0.25, 0.32), (0, 0.32)]
    for (z0, y0), (z1, y1) in zip(prof[:-1], prof[1:]):
        # Normal (0, -dz, dy): faces down where it steps out, forward where it rises, up on top.
        dz, dy = z1 - z0, y1 - y0
        sh = 0.6 if dz > 0 and dy < dz else 1.0 if dz < 0 else 0.93
        p.quad([(-0.5, y0, z0), (0.5, y0, z0), (0.5, y1, z1), (-0.5, y1, z1)], 'stone',
               uvr=(0, min(y0, y1) / 0.32, 1, max(y0, y1) / 0.32 + 0.02), shade=sh)
    return p


PIECES = {
    'chajja': piece_chajja, 'sill': piece_sill,
    'grille_a': lambda: piece_grille('grille_a'), 'grille_b': lambda: piece_grille('grille_b'),
    'ac': piece_ac, 'balcony': piece_balcony, 'railing': piece_railing,
    'awning_tarp': lambda: piece_awning('tarp'), 'awning_tin': lambda: piece_awning('tin'),
    'fin': piece_fin, 'pipe': piece_pipe, 'dish': piece_dish, 'cornice': piece_cornice,
}


def to_bl(p):
    return (p[0], -p[2], p[1])


def make_object(name, pc, coll, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata([to_bl(v) for v in pc.v], [], pc.f)
    me.update()
    uv = me.uv_layers.new(name='UVMap')
    col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    for i, c in enumerate(pc.c):
        col.data[i].color = (c, c, c, 1)
    me.color_attributes.active_color = col
    for poly in me.polygons:
        for li in poly.loop_indices:
            uv.data[li].uv = pc.uv[me.loops[li].vertex_index]
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    ob.data.materials.append(mat)
    return ob


def kit_material(atlas_path):
    img = bpy.data.images.load(atlas_path)
    m = bpy.data.materials.new('kit')
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Roughness'].default_value = 0.8
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = img
    nt.links.new(tex.outputs['Color'], b.inputs['Base Color'])
    nt.links.new(tex.outputs['Alpha'], b.inputs['Alpha'])
    return m


def export(path, atlas_path, pieces):
    fresh()
    coll = bpy.context.scene.collection
    mat = kit_material(atlas_path)
    for name, pc in pieces.items():
        make_object(name, pc, coll, mat)
    bpy.context.scene['kit'] = ','.join(pieces)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_materials='EXPORT',
                              export_image_format='AUTO', export_extras=True, export_texcoords=True,
                              export_normals=True, export_vertex_color='ACTIVE', export_cameras=False,
                              export_lights=False, export_animations=False)


def preview(folder, atlas_path, pieces):
    """A wall with the pieces on it, rendered with Cycles."""
    fresh()
    scene = bpy.context.scene
    coll = scene.collection
    mat = kit_material(atlas_path)
    mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (1, 1, 1, 1)
    # Multiply the texture by the vertex colour, and use alpha clipping.
    nt = mat.node_tree
    attr = nt.nodes.new('ShaderNodeAttribute'); attr.attribute_name = 'Color'
    mul = nt.nodes.new('ShaderNodeMixRGB'); mul.blend_type = 'MULTIPLY'; mul.inputs['Fac'].default_value = 1
    tex = [n for n in nt.nodes if n.type == 'TEX_IMAGE'][0]
    nt.links.new(tex.outputs['Color'], mul.inputs['Color1'])
    nt.links.new(attr.outputs['Color'], mul.inputs['Color2'])
    nt.links.new(mul.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    wall = bpy.data.materials.new('wall'); wall.use_nodes = True
    wall.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*lin(0xe8d8b8), 1)
    bpy.ops.mesh.primitive_plane_add(size=1)
    w = bpy.context.active_object
    w.scale = (16, 9, 1); w.rotation_euler = (math.radians(90), 0, 0); w.location = (0, 0, 4.5)
    w.data.materials.append(wall)
    bpy.ops.mesh.primitive_plane_add(size=40)
    g = bpy.context.active_object
    g.data.materials.append(wall)
    lay = [('awning_tarp', (-5, 3.2, 3.0), 2.2), ('awning_tin', (-1, 3.2, 3.0), 2.2), ('chajja', (-5.5, 5.8, 1.7), 1),
           ('grille_a', (-5.5, 4.1, 1.9), 1), ('sill', (-5.5, 4.0, 1.9), 1), ('chajja', (-2.5, 5.8, 1.7), 1),
           ('grille_b', (-2.5, 4.1, 1.9), 1), ('sill', (-2.5, 4.0, 1.9), 1), ('ac', (-0.6, 4.2, 1), 1),
           ('balcony', (2.5, 4.0, 2.9), 1), ('railing', (2.5, 4.0, 2.9), 1), ('balcony', (2.5, 7.2, 2.9), 1),
           ('railing', (2.5, 7.2, 2.9), 1), ('pipe', (6.8, 0, 8.5), 1), ('cornice', (0, 8.6, 16), 1),
           ('fin', (5.5, 0, 3.6), 1), ('dish', (-6.5, 6.4, 1), 1)]
    for k, (name, (x, y, s), hs) in enumerate(lay):
        ob = make_object(f'{name}{k}', pieces[name], coll, mat)
        ob.location = (x, 0, y)
        if name in ('pipe', 'fin'):
            ob.scale = (1, 1, s)
        elif name.startswith('grille'):
            ob.scale = (s, 1, 1.45)
        else:
            ob.scale = (s, 1, 1)
    sun((55, 0, -35), 3.5)
    world = bpy.data.worlds.new('w'); world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.65, 0.8, 1)
    scene.world = world
    scene.render.engine = 'CYCLES'; scene.cycles.samples = 48; scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Standard'
    scene.render.resolution_x, scene.render.resolution_y = 1600, 1000
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    coll.objects.link(cam); scene.camera = cam
    cam.location = (7, -13, 3.5); cam.rotation_euler = (math.radians(84), 0, math.radians(22)); cam.data.lens = 30
    scene.render.filepath = os.path.join(folder, 'kit.png')
    bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[1:]
    out = args[0]
    rnd = random.Random(7)
    tmp = tempfile.mkdtemp(prefix='kit')
    atlas = build_atlas(os.path.join(tmp, 'kit_atlas.png'), tmp, rnd)
    pieces = {k: f() for k, f in PIECES.items()}
    for k, p in pieces.items():
        print(f'{k:12s} {p.tris():4d} tris')
    export(out, atlas, pieces)
    if '--preview' in args:
        folder = args[args.index('--preview') + 1]
        import shutil
        shutil.copy(atlas, os.path.join(folder, 'kit_atlas.png'))
        preview(folder, atlas, pieces)


if __name__ == '__main__':
    main()
