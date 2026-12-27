#!/usr/bin/env python3
"""Model the vehicle parts in Blender and export them as one GLB.

The game's own vehicles (src/entities/vehicleModels.js) are assembled from primitives. Their wheels
were a cylinder for the tyre, a smaller cylinder for the hub and four flat boxes for spokes. These
are the parts that replace them, and the wing mirrors of the cars:

    tyre          car, bus and truck tyre: rounded shoulders, a bulging sidewall
    tyre_moto     two-wheeler tyre: a round crown
    <rim>_metal   the rim's painted or polished face (the game tints it per vehicle)
    <rim>_dark    its shadowed parts: the barrel, slots, centre cap, the closed inner side
    <rim>_disc    the brake disc behind the spokes (alloy rims and two-wheelers)
    caliper       brake caliper; it does not spin with the wheel
    mirror_body   wing mirror housing and stalk (tinted with the body colour or black)
    mirror_glass  its glass

Rims: alloy5 (five twin-ridge spokes), alloy10 (ten spokes), offroad (six chunky spokes),
steel (steel wheel with a slotted plastic cover), truck (deep dish, eight wheel nuts, hub cap),
auto (small steel wheel, four nuts), cast (two-wheeler cast wheel, five spokes) and wire (spoked
two-wheeler wheel). Every part also comes in a lighter version, named with a "_lo" suffix, for
phones: fewer segments round the wheel, a simpler inner sidewall, no brake discs, plain spokes,
fewer nuts and wire spokes.

Units and axes (game frame: y up, wheel axle along x, outer face towards +x; the game mirrors the
parts for wheels on the -x side):
  - Tyres: radius 1 and width 1 (x from -0.5 to 0.5); the bead (where the rim sits) is at radius
    R_CAR or R_MOTO. The game scales x by the tyre width and y, z by its radius, and moves the
    bead to the rim size it wants.
  - Rims and the caliper: radius 1 at the bead, the same x span as the tyre. The game scales y, z
    by the rim radius and x by the tyre width.
  - Mirror: metres, for the left (+x) side, anchored where the stalk meets the door.
Vertex colours carry baked shading (the game multiplies them into the part's colour).

    python tools/models/build_vehicle_parts.py public/models/vehicle-parts.glb [--preview <folder>]
"""
import math
import os
import sys

import bpy

R_CAR = 0.62      # bead radius of the car tyre (fraction of the tyre radius)
R_MOTO = 0.7      # and of the two-wheeler tyre


def lin(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def ring_pt(x, rho, th):
    """Point at axial x, radius rho, angle th (from +y towards +z)."""
    return (x, rho * math.cos(th), rho * math.sin(th))


class Part:
    """Vertices (game frame), faces and a shade per vertex. Separate calls make separate vertices,
    so edges between them are hard; within a lathe the rings are shared and shaded smooth."""
    def __init__(self):
        self.v, self.f, self.c = [], [], []

    def _add(self, pts, shade):
        o = len(self.v)
        self.v.extend(pts)
        self.c.extend(shade if isinstance(shade, list) else [shade] * len(pts))
        return o

    def lathe(self, prof, n, shades=None, phase=0.0, a0=0.0, a1=math.tau):
        """Surface of revolution about x. prof: [(x, rho)]; the outside is on the right of the
        direction of travel along the profile (going out along the tread, the normal points away
        from the axis; going outwards at constant x, it points to +x)."""
        full = abs(a1 - a0 - math.tau) < 1e-9
        cols = n if full else n + 1
        pts, sh = [], []
        for i, (x, rho) in enumerate(prof):
            for j in range(cols):
                pts.append(ring_pt(x, rho, phase + a0 + (a1 - a0) * j / n))
                sh.append(shades[i] if shades else 1.0)
        o = self._add(pts, sh)
        for i in range(len(prof) - 1):
            for j in range(n):
                j1 = (j + 1) % cols
                a, b = o + i * cols + j, o + (i + 1) * cols + j
                c, d = o + (i + 1) * cols + j1, o + i * cols + j1
                self.f.append((a, b, c, d))

    def disc(self, x, rho, n, facing=1, shade=1.0, phase=0.0):
        """Flat n-gon at axial x facing +x (facing=1) or -x."""
        pts = [ring_pt(x, rho, phase + math.tau * j / n) for j in range(n)]
        if facing < 0:
            pts.reverse()
        o = self._add(pts, shade)
        self.f.append(tuple(range(o, o + n)))

    def face(self, pts, centre, shade=1.0):
        """Flat polygon, wound so its normal points away from `centre` (inside of a convex solid)."""
        a, b, c = pts[0], pts[1], pts[2]
        u = [b[k] - a[k] for k in range(3)]
        w = [c[k] - b[k] for k in range(3)]
        n = (u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])
        m = [sum(p[k] for p in pts) / len(pts) for k in range(3)]
        if sum(n[k] * (m[k] - centre[k]) for k in range(3)) < 0:
            pts = list(reversed(pts))
        o = self._add(list(pts), shade)
        self.f.append(tuple(range(o, o + len(pts))))

    def solid(self, corners, faces, shades=None):
        """Convex solid: corners and faces as index tuples (any winding)."""
        ctr = [sum(p[k] for p in corners) / len(corners) for k in range(3)]
        for i, fc in enumerate(faces):
            self.face([corners[q] for q in fc], ctr, shades[i] if shades else 1.0)

    def tris(self):
        return sum(len(f) - 2 for f in self.f)


# ---------------------------------------------------------------- tyres

def tyre(n, lite=False):
    p = Part()
    # Outer bead, sidewall bulge, shoulder, tread, and the same in reverse on the inner side (which
    # the light version simplifies).
    if lite:
        p.lathe([(0.46, R_CAR), (0.5, 0.84), (0.3, 1.0), (-0.36, 1.0), (-0.46, R_CAR)], n, shades=[0.75, 1.0, 0.85, 0.85, 0.6])
    else:
        prof = [(0.46, R_CAR), (0.5, 0.84), (0.3, 1.0), (-0.3, 1.0), (-0.5, 0.84), (-0.46, R_CAR)]
        p.lathe(prof, n, shades=[0.75, 1.0, 0.85, 0.85, 0.8, 0.6])
    return p


def tyre_moto(n):
    p = Part()
    prof = [(0.44, R_MOTO), (0.5, 0.84), (0.0, 1.0), (-0.5, 0.84), (-0.44, R_MOTO)]
    p.lathe(prof, n, shades=[0.75, 1.0, 0.85, 0.95, 0.7])
    return p


# ---------------------------------------------------------------- rim pieces

def lip(m, d, n, front=0.47, inner=0.91, back=0.05):
    """Rim lip facing +x (metal) and the barrel behind it (dark)."""
    m.lathe([(front, inner), (front, 1.03)], n, shades=[0.85, 1.0])
    d.lathe([(back, inner - 0.02), (front, inner)], n, shades=[0.35, 0.7])


def inner_side(d, n, x=-0.45):
    d.disc(x, 1.0, n, facing=-1, shade=0.5)


def spoke(m, ang, r0, r1, hw0, hw1, x0, x1, xb, ridge=0.0, shade=1.0):
    """Spoke at angle ang from radius r0 (hub) to r1 (rim): half-widths hw0, hw1; front face at
    x0 (hub end) and x1 (rim end), back at xb. With ridge, the front is raised along its centre."""
    ca, sa = math.cos(ang), math.sin(ang)

    def P(x, rho, t):   # t: across the spoke
        return (x, rho * ca - t * sa, rho * sa + t * ca)
    fl, fr = P(x0, r0, -hw0), P(x0, r0, hw0)
    gl, gr = P(x1, r1, -hw1), P(x1, r1, hw1)
    bl0, br0 = P(xb, r0, -hw0), P(xb, r0, hw0)
    bl1, br1 = P(xb, r1, -hw1), P(xb, r1, hw1)
    ctr = P((x0 + xb) / 2, (r0 + r1) / 2, 0)
    if ridge:
        c0, c1 = P(x0 + ridge, r0, 0), P(x1 + ridge, r1, 0)
        m.face([fl, gl, c1, c0], ctr, shade * 0.9)
        m.face([c0, c1, gr, fr], ctr, shade)
    else:
        m.face([fl, gl, gr, fr], ctr, shade)
    m.face([fl, gl, bl1, bl0], ctr, shade * 0.7)
    m.face([fr, gr, br1, br0], ctr, shade * 0.7)


def hub(m, x0, x1, rho, n, shade=1.0, phase=0.0):
    """Short cylinder from x0 back to x1 with a front cap at x0."""
    m.lathe([(x0, rho), (x1, rho)], n, shades=[shade * 0.85, shade * 0.6], phase=phase)
    m.disc(x0, rho, n, shade=shade, phase=phase)


def nut(m, ang, rho, x0, x1, s, shade=1.0):
    ca, sa = math.cos(ang), math.sin(ang)
    cs = []
    for x, k in ((x0, 0.7), (x1, 1.0)):   # narrower at the top
        for t, q in ((-s, -s), (s, -s), (s, s), (-s, s)):
            r = rho + q * k
            tt = t * k
            cs.append((x, r * ca - tt * sa, r * sa + tt * ca))
    m.solid(cs, [(0, 1, 2, 3), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
            [shade, shade * 0.8, shade * 0.7, shade * 0.8, shade * 0.9])


def brake_disc(s, d, n, x=0.12):
    s.lathe([(x, 0.36), (x, 0.84)], n, shades=[0.75, 1.0])
    d.disc(x + 0.01, 0.37, max(6, n // 2), shade=0.5)


# ---------------------------------------------------------------- rims

def rim_alloy(n, spokes, hw0, hw1, ridge, chunky=False, lite=False):
    m, d, s = Part(), Part(), Part()
    lip(m, d, n)
    if lite:   # no brake disc, plain spokes
        d.disc(0.1, 0.9, n, shade=0.45)
        ridge = 0.0
    else:
        brake_disc(s, d, n)
    for k in range(spokes):
        a = math.tau * k / spokes + math.pi / 2
        if chunky:
            spoke(m, a, 0.28, 0.92, hw0, hw1, 0.43, 0.47, 0.26, ridge=ridge)
        else:
            spoke(m, a, 0.28, 0.92, hw0, hw1, 0.41, 0.465, 0.3, ridge=ridge)
    hub(m, 0.44, 0.3, 0.3, 10 if n > 10 else 8, phase=math.pi / 10)
    d.disc(0.445, 0.12, 6, shade=0.6)
    inner_side(d, n)
    return {'metal': m, 'dark': d, 'disc': s}


def rim_steel(n):
    """Steel wheel under a slotted plastic cover (taxis, vans, utility vehicles)."""
    m, d = Part(), Part()
    m.lathe([(0.47, 0.93), (0.47, 1.03)], n, shades=[0.8, 1.0])
    # Domed cover from the centre out to the lip.
    m.lathe([(0.53, 0.24), (0.51, 0.64), (0.46, 0.94)], n, shades=[1.0, 0.95, 0.75])
    d.disc(0.531, 0.24, 8, shade=0.7)
    # Eight slots in the cover.
    for k in range(8):
        a = math.tau * (k + 0.5) / 8
        a0, a1 = a - 0.11, a + 0.11
        pts = [ring_pt(0.508, 0.7, a0), ring_pt(0.484, 0.86, a0), ring_pt(0.484, 0.86, a1), ring_pt(0.508, 0.7, a1)]
        d.face(pts, (0, 0, 0), 0.3)
    inner_side(d, n)
    return {'metal': m, 'dark': d}


def rim_truck(n, lite=False):
    """Deep-dish steel wheel: lip, a barrel, a coned centre disc with vent holes, eight wheel nuts
    and a hub cap."""
    m, d = Part(), Part()
    lip(m, d, n, back=0.18)
    m.lathe([(0.3, 0.5), (0.18, 0.89)], n, shades=[1.0, 0.7])
    m.disc(0.3, 0.5, n, shade=1.0)
    for k in range(6):   # vent holes in the cone
        a = math.tau * (k + 0.5) / 6
        a0, a1 = a - 0.16, a + 0.16
        pts = [ring_pt(0.277, 0.6, a0), ring_pt(0.22, 0.78, a0), ring_pt(0.22, 0.78, a1), ring_pt(0.277, 0.6, a1)]
        d.face(pts, (0, 0, 0), 0.15)
    nuts = 6 if lite else 8
    for k in range(nuts):
        nut(m, math.tau * k / nuts, 0.37, 0.36, 0.3, 0.035, 0.9)
    hub(m, 0.4, 0.3, 0.2, 8, shade=0.85)
    inner_side(d, n)
    return {'metal': m, 'dark': d}


def rim_auto(n):
    """Auto-rickshaw wheel: small pressed-steel disc with four nuts."""
    m, d = Part(), Part()
    lip(m, d, n, back=0.22)
    m.lathe([(0.34, 0.45), (0.22, 0.89)], n, shades=[1.0, 0.75])
    m.disc(0.34, 0.45, n, shade=1.0)
    for k in range(4):
        nut(m, math.tau * k / 4 + math.pi / 4, 0.28, 0.4, 0.34, 0.045, 0.9)
    d.disc(0.345, 0.12, 6, shade=0.5)
    inner_side(d, n)
    return {'metal': m, 'dark': d}


def moto_rim(m, n):
    """Two-wheeler rim: a channel seen from both sides and from the axle."""
    m.lathe([(-0.42, 1.03), (-0.42, 0.9)], n, shades=[1.0, 0.8])
    m.lathe([(-0.42, 0.9), (0.42, 0.9)], n, shades=[0.6, 0.6])
    m.lathe([(0.42, 0.9), (0.42, 1.03)], n, shades=[0.8, 1.0])


def rim_cast(n, lite=False):
    m, d, s = Part(), Part(), Part()
    moto_rim(m, n)
    for k in range(5):
        a = math.tau * k / 5 + math.pi / 2
        ca, sa = math.cos(a), math.sin(a)
        cs = []
        for rho, hw, t in ((0.3, 0.13, 0.12), (0.92, 0.07, 0.08)):
            for x in (t, -t):
                for q in (-hw, hw):
                    cs.append((x, rho * ca - q * sa, rho * sa + q * ca))
        # corners: hub end (x+ l, x+ r, x- l, x- r), rim end (same)
        m.solid(cs, [(0, 1, 5, 4), (2, 3, 7, 6), (0, 2, 6, 4), (1, 3, 7, 5)], [1.0, 0.9, 0.75, 0.75])
    hub(m, 0.4, -0.4, 0.3, 8, shade=0.8)
    m.disc(-0.4, 0.3, 8, facing=-1, shade=0.8)
    if lite:
        return {'metal': m, 'dark': d, 'disc': s}
    # A brake disc on the right-hand (-x) side, seen from both sides.
    k = max(10, n - 4)
    s.lathe([(-0.5, 0.34), (-0.5, 0.76)], k, shades=[0.75, 1.0])
    s.lathe([(-0.49, 0.76), (-0.49, 0.34)], k, shades=[0.6, 0.6])
    return {'metal': m, 'dark': d, 'disc': s}


def rim_wire(n, lite=False):
    m, d = Part(), Part()
    moto_rim(m, n)
    hub(m, 0.38, -0.38, 0.26, 8, shade=0.85)
    m.disc(-0.38, 0.26, 8, facing=-1, shade=0.85)
    spokes = 12 if lite else 16
    for k in range(spokes):
        a = math.tau * k / spokes
        side = 1 if k % 2 else -1
        x0, x1 = side * 0.33, side * 0.05
        # Laced: each spoke leaves the hub at an angle to the radius.
        ah = a + side * 0.35
        p0 = (x0, 0.24 * math.cos(ah), 0.24 * math.sin(ah))
        p1 = (x1, 0.9 * math.cos(a), 0.9 * math.sin(a))
        # A thin three-sided bar from p0 to p1.
        ax = [p1[q] - p0[q] for q in range(3)]
        L = math.sqrt(sum(c * c for c in ax))
        ax = [c / L for c in ax]
        up = (1, 0, 0) if abs(ax[0]) < 0.9 else (0, 1, 0)
        u = (ax[1] * up[2] - ax[2] * up[1], ax[2] * up[0] - ax[0] * up[2], ax[0] * up[1] - ax[1] * up[0])
        ul = math.sqrt(sum(c * c for c in u)); u = [c / ul for c in u]
        w = (ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0])
        t = 0.022
        cs = []
        for p in (p0, p1):
            for th in (0, math.tau / 3, 2 * math.tau / 3):
                cs.append(tuple(p[q] + t * (math.cos(th) * u[q] + math.sin(th) * w[q]) for q in range(3)))
        m.solid(cs, [(0, 1, 4, 3), (1, 2, 5, 4), (2, 0, 3, 5)], [1.0, 0.8, 0.9])
    return {'metal': m, 'dark': d}


def caliper():
    """Brake caliper hugging the disc, behind and above the axle (rim units)."""
    p = Part()
    angs = [math.radians(a) for a in (-20, -45, -70)]   # from +y towards -z
    cs = []
    for a in angs:
        for rho in (0.6, 0.88):
            for x in (0.26, 0.16):
                cs.append(ring_pt(x, rho, a))
    # Index: 4 per angle: (in, front), (in, back), (out, front), (out, back).
    ctr = ring_pt(0.21, 0.74, angs[1])
    for k in range(2):
        q, r = 4 * k, 4 * (k + 1)
        p.face([cs[q], cs[q + 2], cs[r + 2], cs[r]], ctr, 1.0)          # front
        p.face([cs[q + 2], cs[q + 3], cs[r + 3], cs[r + 2]], ctr, 0.85)  # outer
        p.face([cs[q], cs[q + 1], cs[r + 1], cs[r]], ctr, 0.6)          # inner
    p.face([cs[0], cs[1], cs[3], cs[2]], ctr, 0.8)
    p.face([cs[8], cs[9], cs[11], cs[10]], ctr, 0.8)
    return p


def mirror():
    """Wing mirror for the left side: a stalk from the door, a hexagonal housing with a chamfered
    front, and the glass set into its back."""
    body, glass = Part(), Part()
    cx, cy = 0.13, 0.035
    hx, hy = 0.095, 0.055

    def hexa(s, z):
        return [(cx + hx * s * math.cos(a), cy + hy * s * math.sin(a), z)
                for a in (math.radians(d) for d in (0, 50, 130, 180, 230, 310))]
    back, mid, front = hexa(1.0, -0.045), hexa(1.0, 0.02), hexa(0.72, 0.065)
    ctr = (cx, cy, 0.0)
    for i in range(6):
        j = (i + 1) % 6
        body.face([back[i], back[j], mid[j], mid[i]], ctr, 0.8 + 0.2 * math.sin(math.radians(60 * i + 30)))
        body.face([mid[i], mid[j], front[j], front[i]], ctr, 0.95)
    body.face(front, ctr, 1.0)
    inset = hexa(0.86, -0.04)
    for i in range(6):
        j = (i + 1) % 6
        body.face([back[i], back[j], inset[j], inset[i]], (cx, cy, 0.2), 0.6)
    glass.face(inset, (cx, cy, 0.2), 1.0)
    # Stalk from the door skin (x = 0) to the housing.
    stalk = [(x, y, z) for x in (-0.01, 0.06) for y in (-0.005, 0.03) for z in (-0.02, 0.04)]
    body.solid(stalk, [(0, 1, 3, 2), (4, 5, 7, 6), (0, 1, 5, 4), (2, 3, 7, 6), (0, 2, 6, 4), (1, 3, 7, 5)],
               [0.7, 0.9, 0.6, 0.9, 0.8, 0.8])
    return {'body': body, 'glass': glass}


def all_parts():
    out = {}
    # Segments round the wheel: car tyres (whose outline shows), two-wheeler tyres, car rims,
    # two-wheeler rims.
    for suffix, nt, ntm, n, nm in (('', 18, 16, 16, 14), ('_lo', 12, 12, 10, 10)):
        lite = bool(suffix)
        out['tyre' + suffix] = tyre(nt, lite)
        out['tyre_moto' + suffix] = tyre_moto(ntm)
        rims = {
            'alloy5': rim_alloy(n, 5, 0.075, 0.13, 0.025, lite=lite),
            'alloy10': rim_alloy(n, 10, 0.04, 0.065, 0.0, lite=lite),
            'offroad': rim_alloy(n, 6, 0.1, 0.16, 0.0, chunky=True, lite=lite),
            'steel': rim_steel(n),
            'truck': rim_truck(n, lite),
            'auto': rim_auto(n),
            'cast': rim_cast(nm, lite),
            'wire': rim_wire(nm, lite),
        }
        for name, parts in rims.items():
            for k, p in parts.items():
                if p.f:
                    out[f'{name}_{k}{suffix}'] = p
    out['caliper'] = caliper()
    for k, p in mirror().items():
        out['mirror_' + k] = p
    return out


# ---------------------------------------------------------------- Blender

def to_bl(p):
    return (p[0], -p[2], p[1])


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, color, rough=0.5, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    return m


def make_object(name, part, mat, shade_in_colour=False, tint=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([to_bl(v) for v in part.v], [], part.f)
    me.update()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    for i, c in enumerate(part.c):
        if tint:
            col.data[i].color = (tint[0] * c, tint[1] * c, tint[2] * c, 1)
        else:
            col.data[i].color = (c, c, c, 1)
    me.color_attributes.active_color = col
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.data.materials.append(mat)
    return ob


def export(path, parts):
    fresh()
    mat = material('part', (1, 1, 1))
    for name, p in parts.items():
        make_object(name, p, mat)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_materials='NONE',
                              export_extras=False, export_texcoords=False, export_normals=True,
                              export_vertex_color='ACTIVE', export_cameras=False, export_lights=False,
                              export_animations=False)


def preview(folder, parts):
    """Every rim on its tyre, in a row, plus a caliper and a mirror; rendered with Cycles."""
    fresh()
    scene = bpy.context.scene
    vc = bpy.data.materials.new('vc'); vc.use_nodes = True
    nt = vc.node_tree
    attr = nt.nodes.new('ShaderNodeAttribute'); attr.attribute_name = 'Color'
    bsdf = nt.nodes['Principled BSDF']
    nt.links.new(attr.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = 0.4
    looks = {   # part kind -> (colour, roughness, metallic)
        'tyre': (lin(0x1e1e1e), 0.9, 0.0), 'metal': (lin(0xc8ccd0), 0.3, 0.9), 'dark': (lin(0x2a2a2c), 0.8, 0.2),
        'disc': (lin(0x8a8c90), 0.35, 0.9), 'caliper': (lin(0x44464a), 0.6, 0.3),
    }
    mats = {k: material(k, c, r, m) for k, (c, r, m) in looks.items()}
    for k, m in mats.items():
        n2 = m.node_tree
        a = n2.nodes.new('ShaderNodeAttribute'); a.attribute_name = 'Color'
        mul = n2.nodes.new('ShaderNodeMixRGB'); mul.blend_type = 'MULTIPLY'; mul.inputs['Fac'].default_value = 1
        mul.inputs['Color1'].default_value = (*looks[k][0], 1)
        n2.links.new(a.outputs['Color'], mul.inputs['Color2'])
        n2.links.new(mul.outputs['Color'], n2.nodes['Principled BSDF'].inputs['Base Color'])
    tints = {'offroad': lin(0x2a2c2e), 'steel': lin(0x9a9ea2), 'truck': lin(0xb0b4b8), 'auto': lin(0x8a8e92)}
    order = ['alloy5', 'alloy10', 'offroad', 'steel', 'truck', 'auto', 'cast', 'wire']
    for i, rim in enumerate(order):
        moto = rim in ('cast', 'wire')
        R = 0.3 if moto else 0.33
        W = 0.12 if moto else 0.21
        bead = R_MOTO if moto else R_CAR
        x = (i - 4) * 0.8
        loc = (x, 0, R)
        t = make_object(f'tyre{i}', parts['tyre_moto' if moto else 'tyre'], mats['tyre'])
        t.scale = (W, R, R); t.location = loc
        for k in ('metal', 'dark', 'disc'):
            key = f'{rim}_{k}'
            if key not in parts:
                continue
            o = make_object(f'{key}{i}', parts[key], mats[k])
            if k == 'metal' and rim in tints:
                o.data.materials[0] = material(f'm{i}', tints[rim], 0.45, 0.8)
            o.scale = (W, R * bead, R * bead); o.location = loc
        if rim in ('alloy5', 'alloy10', 'offroad'):
            c = make_object(f'cal{i}', parts['caliper'], mats['caliper'])
            c.scale = (W, R * bead, R * bead); c.location = loc
    for o in bpy.context.scene.objects:   # outer faces towards the camera, turned a little
        o.rotation_euler = (0, 0, math.radians(-70))
    mb = make_object('mirror', parts['mirror_body'], material('mb', lin(0xb01c22), 0.3, 0.5))
    mg = make_object('mirrorg', parts['mirror_glass'], material('mg', lin(0x202830), 0.05, 1.0))
    for o in (mb, mg):
        o.scale = (2.5, 2.5, 2.5); o.location = (3.0, 0.2, 0.25); o.rotation_euler = (0, 0, math.radians(215))
    bpy.ops.mesh.primitive_plane_add(size=30)
    g = bpy.context.active_object
    g.data.materials.append(material('ground', lin(0x9a968e), 0.9))
    s = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    s.data.energy = 3.5; s.data.angle = math.radians(6)
    s.rotation_euler = (math.radians(50), 0, math.radians(-30))
    scene.collection.objects.link(s)
    world = bpy.data.worlds.new('w'); world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.6, 0.68, 0.8, 1)
    scene.world = world
    scene.render.engine = 'CYCLES'; scene.cycles.samples = 48; scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Standard'
    scene.render.resolution_x, scene.render.resolution_y = 1800, 520
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam); scene.camera = cam
    cam.location = (-0.1, -9.6, 1.6); cam.rotation_euler = (math.radians(83), 0, 0); cam.data.lens = 50
    scene.render.filepath = os.path.join(folder, 'vehicle-parts.png')
    bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[1:]
    out = args[0]
    parts = all_parts()
    for k, p in parts.items():
        print(f'{k:20s} {p.tris():4d} tris')
    export(out, parts)
    if '--preview' in args:
        preview(args[args.index('--preview') + 1], parts)


if __name__ == '__main__':
    main()
