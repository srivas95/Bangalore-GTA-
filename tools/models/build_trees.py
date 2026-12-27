#!/usr/bin/env python3
"""Grow the game's trees in Blender and export them as one GLB.

Eight Bengaluru species, each grown from a trunk, limbs and twigs (tubes) with clusters of leaf cards
at the twig ends: rain tree, gulmohar, pink trumpet (tabebuia), coconut palm, ashoka (the tall
columnar Polyalthia), banyan with aerial roots, eucalyptus and jacaranda.

Each species is ONE mesh (wood and leaves together, so the game draws a species with one instanced
draw per chunk) in three versions: <species> up close, <species>_lod further away and <species>_far
(the trunk and a handful of big cards) for the distance. Everything maps
into one texture atlas the game paints at start-up (src/world/textures.js treeAtlas):

    u 0.00-0.50  four leaf clusters (2 x 2 cells)
    u 0.50-0.75  a palm frond, base at the top
    u 0.75-1.00  bark (opaque)

UVs here are in three.js's convention for a canvas texture (v = 0 at the bottom of the image).
Colours (COLOR_0) are the species' own, darkened deeper in the canopy and lower on the trunk; leaf
normals point out from the canopy's centre so it lights as a soft mass. Origins are at the foot of
the trunk, y up, sized for scale 1.

    python tools/models/build_trees.py public/models/trees.glb [--preview <folder>]
"""
import math
import random
import sys

import bpy
from mathutils import Vector as V

SPECIES = ['rain', 'gulmohar', 'tabebuia', 'palm', 'ashoka', 'banyan', 'eucalyptus', 'jacaranda']


def lin(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


class Mesh:
    def __init__(self):
        self.v, self.n, self.uv, self.c, self.f = [], [], [], [], []

    def vert(self, p, n, uv, c):
        self.v.append(V(p))
        self.n.append(V(n).normalized())
        self.uv.append(uv)
        self.c.append(c)
        return len(self.v) - 1

    def tris(self):
        return sum(len(f) - 2 for f in self.f)


# ---------------------------------------------------------------- growing

class Branch:
    def __init__(self, pts, radii, depth):
        self.pts, self.radii, self.depth = pts, radii, depth


def grow_path(p0, d, length, r0, r1, nseg, curl, wig, rnd, droop=0.0):
    pts, radii = [V(p0)], [r0]
    d = V(d).normalized()
    ds = length / nseg
    p = V(p0)
    for i in range(1, nseg + 1):
        d = (d + V((0, 1, 0)) * curl * ds - V((0, 1, 0)) * droop * ds * (i / nseg)
             + V((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))) * wig * ds).normalized()
        p = p + d * ds
        pts.append(p)
        radii.append(r0 + (r1 - r0) * i / nseg)
    return pts, radii


def along(br, t):
    """Point and direction at fraction t along a branch."""
    n = len(br.pts) - 1
    x = clamp(t) * n
    i = min(int(x), n - 1)
    k = x - i
    return br.pts[i].lerp(br.pts[i + 1], k), (br.pts[i + 1] - br.pts[i]).normalized(), br.radii[i] + (br.radii[i + 1] - br.radii[i]) * k


def grow_tree(sp, rnd):
    """A trunk and levels of branches from the species' description. Returns branches and leaf
    cluster centres."""
    T = sp['trunk']
    lean = V((rnd.uniform(-1, 1), 0, rnd.uniform(-1, 1))) * T.get('lean', 0.05)
    trunk = Branch(*grow_path((0, 0, 0), V((0, 1, 0)) + lean, T['h'], T['r'], T['r'] * T.get('taper', 0.6),
                              T.get('seg', 5), 0.0, T.get('wig', 0.05), rnd), 0)
    branches = [trunk]
    level = [trunk]
    golden = math.pi * (3 - math.sqrt(5))
    az0 = rnd.uniform(0, math.tau)
    for depth, L in enumerate(sp['levels'], start=1):
        nxt = []
        for parent in level:
            n = L['n'] if isinstance(L['n'], int) else rnd.randint(*L['n'])
            for k in range(n):
                t = rnd.uniform(*L['at'])
                p, pd, pr = along(parent, t)
                az = az0 + k * (math.tau / n if depth == 1 else golden * 2.2) + rnd.uniform(-0.4, 0.4)
                if depth > 1:   # children spread around their parent's own heading
                    base = math.atan2(pd.z, pd.x)
                    az = base + rnd.uniform(-1.1, 1.1)
                el = math.radians(rnd.uniform(*L['el']))
                d = V((math.cos(el) * math.cos(az), math.sin(el), math.cos(el) * math.sin(az)))
                length = rnd.uniform(*L['len'])
                r0 = min(pr * 0.85, L['r'])
                pts, radii = grow_path(p, d, length, r0, r0 * 0.35, L.get('seg', 3), L.get('curl', 0.0),
                                       L.get('wig', 0.15), rnd, L.get('droop', 0.0))
                b = Branch(pts, radii, depth)
                branches.append(b)
                nxt.append(b)
        level = nxt
    # Leaf clusters at the twig ends and along the last level.
    clusters = []
    for b in level:
        for t in sp['leaf_at']:
            p, d, _ = along(b, t)
            clusters.append(p + V((rnd.uniform(-1, 1), rnd.uniform(-0.3, 0.6), rnd.uniform(-1, 1))) * sp['jitter'])
    return branches, clusters


# ---------------------------------------------------------------- meshing

BARK_U = (0.765, 0.985)


def tube(m, br, sides, color, ao_fn, uv_v0=0.0, cap=True):
    pts, radii = br.pts, br.radii
    rings = []
    ref = V((1, 0, 0))
    for i, p in enumerate(pts):
        w = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        if abs(w.dot(ref)) > 0.9:
            ref = V((0, 0, 1))
        u = (ref - w * ref.dot(w)).normalized()
        v = w.cross(u)
        ring = []
        for k in range(sides + 1):          # last column repeats the first with u = 1
            a = math.tau * k / sides
            nrm = u * math.cos(a) + v * math.sin(a)
            q = p + nrm * radii[i]
            uu = BARK_U[0] + (BARK_U[1] - BARK_U[0]) * (k / sides)
            vv = 0.02 + 0.96 * ((uv_v0 + i * 0.37) % 1.0)
            ao = ao_fn(q)
            ring.append(m.vert(q, nrm, (uu, vv), [x * ao for x in color]))
        rings.append(ring)
    for i in range(len(rings) - 1):
        for k in range(sides):
            # Outward: (next around) x (up the branch) points out.
            m.f.append((rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]))
    if cap:
        p, w = pts[-1], (pts[-1] - pts[-2]).normalized()
        c = m.vert(p + w * radii[-1] * 0.5, w, (BARK_U[0] + 0.1, 0.5), [x * ao_fn(p) for x in color])
        last = rings[-1]
        for k in range(sides):
            m.f.append((c, last[k], last[k + 1]))


LEAF_CELLS = [(0.015 + (i % 2) * 0.25, 0.03 + (i // 2) * 0.5) for i in range(4)]
LEAF_SPAN = (0.22, 0.44)


def card(m, centre, ux, vy, half_w, half_h, uv_rect, normal, color, flip=False):
    """A quad centred on `centre`, spanning ux (width) and vy (height) directions."""
    u0, v0, du, dv = uv_rect
    idx = []
    for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        p = centre + ux * (i * half_w) + vy * (j * half_h)
        uu = u0 + ((-i if flip else i) + 1) / 2 * du
        idx.append(m.vert(p, normal, (uu, v0 + (j + 1) / 2 * dv), color))
    m.f.append(tuple(idx))


def leaves(m, sp, clusters, rnd, lod):
    """Cards filling the canopy: an ellipsoid around the twig ends (most cards near its surface, a few
    deeper in so it isn't see-through), each pulled a little towards the nearest twig so the branches
    lead into the leaves. Normals point out of the canopy (plus a lift); colour from the species
    palette, darker deeper in and lower down."""
    if not clusters:
        return
    lo = V((min(c.x for c in clusters), min(c.y for c in clusters), min(c.z for c in clusters)))
    hi = V((max(c.x for c in clusters), max(c.y for c in clusters), max(c.z for c in clusters)))
    pad = sp.get('pad', 0.8)
    centre = (lo + hi) / 2 + V((0, sp.get('lift', 0.3), 0))
    rad = V(((hi.x - lo.x) / 2 + pad, (hi.y - lo.y) / 2 + pad * sp.get('pad_y', 0.8), (hi.z - lo.z) / 2 + pad))
    pal = [lin(h) for h in sp['leaves']]
    flowers = [lin(h) for h in sp.get('flowers', [])]
    n_shell, n_in = sp['cards'], sp.get('inner', sp['cards'] // 4)
    if lod == 1:
        n_shell, n_in = max(8, round(n_shell * 0.36)), max(2, round(n_in * 0.3))
    elif lod == 2:
        n_shell, n_in = max(5, round(n_shell * 0.12)), 1
    size = sp['card'] * (1.0, 1.65, 2.5)[lod]
    column = sp.get('column')
    H = column and column['h']
    for k in range(n_shell + n_in):
        if column:     # ashoka: a narrow cone of drooping leaves round the trunk
            y = rnd.uniform(column['y0'], H)
            r = column['r'] * (1 - (y - column['y0']) / (H - column['y0'])) ** 0.7 + 0.2
            a = rnd.uniform(0, math.tau)
            rr = r * (math.sqrt(rnd.random()) if k >= n_shell else rnd.uniform(0.7, 1.05))
            p = V((math.cos(a) * rr, y, math.sin(a) * rr))
            rel = V((math.cos(a) * rr / max(r, 0.3), (y - (column['y0'] + H) / 2) / ((H - column['y0']) / 2), math.sin(a) * rr / max(r, 0.3)))
        else:
            while True:
                x, y, z = rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)
                l = math.sqrt(x * x + y * y + z * z)
                if 0.2 < l <= 1:
                    break
            sh = 0.5 + 0.5 * rnd.random() ** (1 / 3) if k < n_shell else 0.15 + 0.45 * rnd.random()
            rel = V((x / l * sh, y / l * sh, z / l * sh))
            p = V((centre.x + rel.x * rad.x, centre.y + rel.y * rad.y, centre.z + rel.z * rad.z))
            near = min(clusters, key=lambda c: (c - p).length_squared)
            p = p.lerp(near, sp.get('pull', 0.25))
        depth = clamp(rel.length)
        nrm = V((rel.x, rel.y + 0.45, rel.z)).normalized()
        ao = max(0.55, 0.62 + 0.38 * depth) * (0.88 + 0.12 * clamp(rel.y * 0.5 + 0.5))
        col = rnd.choice(flowers) if flowers and rnd.random() < sp.get('flower_share', 0.5) else rnd.choice(pal)
        col = [x * ao * rnd.uniform(0.92, 1.06) for x in col]
        if sp.get('hang') or column:
            a = math.atan2(p.z, p.x) + math.pi / 2 + rnd.uniform(-0.5, 0.5)
            ux = V((math.cos(a), 0, math.sin(a)))
            vy = V((rnd.uniform(-0.2, 0.2), 1, rnd.uniform(-0.2, 0.2))).normalized()
        else:
            a, tilt = rnd.uniform(0, math.tau), rnd.uniform(-0.65, 0.65)
            ux = V((math.cos(a), 0, math.sin(a)))
            vy = V((-math.sin(a) * math.sin(tilt), math.cos(tilt), math.cos(a) * math.sin(tilt)))
        hs = size * rnd.uniform(0.75, 1.15) * (1.2 if k >= n_shell else 1.0)
        u0, v0 = rnd.choice(LEAF_CELLS)
        card(m, p, ux, vy, hs, hs * sp.get('aspect', 1.0), (u0, v0, *LEAF_SPAN), nrm, col, rnd.random() < 0.5)


def fronds(m, sp, crown, rnd, lod):
    """Palm fronds: each a strip from the crown that arcs out and droops, its two halves folded down
    from the rib (a V), textured with the frond in the atlas."""
    n = (sp['fronds'], sp['fronds'] // 2, 6)[lod]
    segs = (5, 2, 2)[lod]
    pal = [lin(h) for h in sp['leaves']]
    for k in range(n):
        az = k * math.pi * (3 - math.sqrt(5)) + rnd.uniform(-0.2, 0.2)
        el = math.radians(rnd.uniform(-35, 55) if k > 2 else rnd.uniform(45, 70))
        L = sp['frond_len'] * rnd.uniform(0.8, 1.1)
        d = V((math.cos(el) * math.cos(az), math.sin(el), math.cos(el) * math.sin(az)))
        side = V((-math.sin(az), 0, math.cos(az)))
        col = rnd.choice(pal) if el > math.radians(-20) else lin(0xa09050)   # old fronds yellow
        rib = []
        p, dd = V(crown), V(d)
        for i in range(segs + 1):
            rib.append(p.copy())
            dd = (dd - V((0, 1, 0)) * (1.4 / segs)).normalized()
            p = p + dd * (L / segs)
        for half in (-1, 1):
            idx_prev = None
            for i, q in enumerate(rib):
                t = i / segs
                w = sp['frond_w'] * math.sin(math.pi * min(0.95, 0.15 + t * 0.85)) ** 0.6
                edge = q + side * (half * w) - V((0, 1, 0)) * (w * 0.55)
                tang = (rib[min(i + 1, segs)] - rib[max(i - 1, 0)]).normalized()
                nrm = side.cross(tang) * (-1 if half < 0 else 1)
                nrm = (nrm + V((0, 0.8, 0))).normalized()
                vv = 0.98 - 0.96 * t
                ua = m.vert(q, nrm, (0.625, vv), col)
                ub = m.vert(edge, nrm, (0.625 + half * 0.12, vv), [x * 0.9 for x in col])
                if idx_prev:
                    pa, pb = idx_prev
                    m.f.append((pa, pb, ub, ua) if half > 0 else (pa, ua, ub, pb))
                idx_prev = (ua, ub)


def wood_color(sp):
    return lin(sp['bark'])


def build_species(name, sp, lod, seed):
    rnd = random.Random(seed)
    branches, clusters = grow_tree(sp, rnd)
    m = Mesh()
    H = max(p.y for b in branches for p in b.pts)
    bark = wood_color(sp)

    def ao_fn(q):
        return 0.55 + 0.45 * clamp(q.y / max(1.0, H * 0.6))
    sides = sp.get('sides', (7, 5, 4))
    for b in branches:
        if lod == 1 and b.depth > sp.get('lod_depth', 1):
            continue
        if lod == 2:      # far away: the trunk alone, three-sided, in two segments
            if b.depth == 0:
                tube(m, Branch([b.pts[0], b.pts[len(b.pts) // 2], b.pts[-1]], [b.radii[0], b.radii[len(b.pts) // 2], b.radii[-1]], 0),
                     3, bark, ao_fn, cap=False)
            continue
        s = sides[min(b.depth, len(sides) - 1)] if not lod else (5 if b.depth == 0 else 3)
        tube(m, b, s, bark, ao_fn, uv_v0=rnd.random(), cap=b.depth > 0)
    # Banyan aerial roots: thin tubes hanging from the limbs to the ground.
    if sp.get('roots') and lod < 2:
        for b in [b for b in branches if b.depth == 1]:
            for _ in range(sp['roots'] if not lod else 1):
                p, _, _ = along(b, rnd.uniform(0.4, 0.95))
                r = rnd.uniform(0.03, 0.09)
                pts = [p + V((rnd.uniform(-0.1, 0.1), -p.y * f, rnd.uniform(-0.1, 0.1))) for f in (0, 0.5, 1.0)]
                pts[-1].y = -0.05
                tube(m, Branch(pts, [r * 0.7, r, r * 1.6], 3), 4 if not lod else 3, [x * 0.9 for x in bark], ao_fn, cap=False)
    if sp.get('fronds'):
        top = branches[0].pts[-1]
        fronds(m, sp, top, rnd, lod)
        if not lod:   # coconuts
            for k in range(5):
                a = k * 1.3
                cp = top + V((math.cos(a) * 0.22, -0.25 - (k % 2) * 0.1, math.sin(a) * 0.22))
                nut = Branch([cp + V((0, 0.08, 0)), cp, cp - V((0, 0.08, 0))], [0.05, 0.11, 0.05], 3)
                tube(m, nut, 5, lin(0x7a7a2a), lambda q: 0.8, cap=True)
    else:
        leaves(m, sp, clusters, rnd, lod)
    return m


S = {
    'rain': dict(trunk=dict(h=3.2, r=0.36, seg=4, lean=0.06),
                 levels=[dict(n=(5, 6), at=(0.85, 1.0), el=(28, 48), len=(3.6, 4.6), r=0.2, seg=3, curl=0.04, wig=0.12),
                         dict(n=(2, 3), at=(0.45, 0.95), el=(10, 40), len=(1.6, 2.4), r=0.08, seg=2, wig=0.2)],
                 leaf_at=(0.6, 1.0), jitter=0.5, cards=86, inner=26, card=1.3, pad=0.9,
                 bark=0x4a4038, leaves=[0x3f6a2a, 0x4a7a30, 0x557d33, 0x3a5f28, 0x5e8a3a]),
    'gulmohar': dict(trunk=dict(h=2.2, r=0.26, seg=3, lean=0.08),
                     levels=[dict(n=(4, 5), at=(0.8, 1.0), el=(18, 34), len=(3.2, 4.0), r=0.15, seg=3, curl=0.03, wig=0.15),
                             dict(n=(2, 3), at=(0.4, 0.95), el=(0, 25), len=(1.4, 2.0), r=0.06, seg=2, wig=0.2)],
                     leaf_at=(0.55, 1.0), jitter=0.45, cards=76, inner=20, card=1.2, pad=0.7, pad_y=0.6,
                     bark=0x6a6258, leaves=[0x5a8a2a, 0x6a9a30, 0x4a7a28], flowers=[0xd8452a, 0xe25a2a, 0xc93a22, 0xe86a30],
                     flower_share=0.62),
    'tabebuia': dict(trunk=dict(h=1.9, r=0.16, seg=3, lean=0.06),
                     levels=[dict(n=(3, 4), at=(0.75, 1.0), el=(45, 65), len=(1.6, 2.2), r=0.09, seg=3, curl=0.05, wig=0.2),
                             dict(n=2, at=(0.5, 1.0), el=(25, 55), len=(0.9, 1.3), r=0.04, seg=2, wig=0.25)],
                     leaf_at=(0.7, 1.0), jitter=0.35, cards=50, inner=14, card=0.85, pad=0.55,
                     bark=0x6a5a4a, leaves=[0x5a8a3a, 0x6a9a40], flowers=[0xe890b8, 0xf0a8c8, 0xd878a8, 0xf4c0d8],
                     flower_share=0.7),
    'jacaranda': dict(trunk=dict(h=2.1, r=0.18, seg=3, lean=0.07),
                      levels=[dict(n=(3, 4), at=(0.75, 1.0), el=(40, 60), len=(1.9, 2.5), r=0.1, seg=3, curl=0.04, wig=0.2),
                              dict(n=2, at=(0.5, 1.0), el=(20, 50), len=(1.0, 1.5), r=0.04, seg=2, wig=0.25)],
                      leaf_at=(0.7, 1.0), jitter=0.4, cards=54, inner=14, card=0.9, pad=0.6,
                      bark=0x5a5048, leaves=[0x5a8a3a, 0x4c7a34], flowers=[0x8a6ad0, 0x9a7ae0, 0x7a5ac0, 0xa88ae8],
                      flower_share=0.72),
    'palm': dict(trunk=dict(h=8.5, r=0.2, taper=0.75, seg=7, lean=0.12, wig=0.04),
                 levels=[], leaf_at=(), jitter=0, cards=0, card=0, spread=0,
                 fronds=16, frond_len=3.6, frond_w=0.55, bark=0x7a6f62, sides=(6, 4, 4),
                 leaves=[0x6a8a2a, 0x7a9a30, 0x5a7a26, 0x8a9a40]),
    'ashoka': dict(trunk=dict(h=9.0, r=0.14, taper=0.4, seg=5, lean=0.02, wig=0.02),
                   levels=[dict(n=(14, 16), at=(0.12, 0.95), el=(-35, -10), len=(0.5, 1.3), r=0.03, seg=2, wig=0.1, droop=0.4)],
                   leaf_at=(1.0,), jitter=0.12, cards=80, inner=14, card=0.62, aspect=1.5,
                   column=dict(y0=1.3, h=9.4, r=1.25),
                   bark=0x4a3a2c, leaves=[0x2a5a20, 0x33682a, 0x2e6224], lod_keep=0.5, lod_clusters=0.5, lod_depth=0),
    'banyan': dict(trunk=dict(h=3.0, r=0.8, taper=0.7, seg=3, lean=0.03),
                   levels=[dict(n=(7, 8), at=(0.6, 1.0), el=(5, 22), len=(5.0, 6.8), r=0.32, seg=4, curl=0.02, wig=0.08),
                           dict(n=(2, 3), at=(0.3, 0.95), el=(10, 35), len=(1.8, 2.8), r=0.1, seg=2, wig=0.2)],
                   leaf_at=(0.5, 1.0), jitter=0.6, cards=140, inner=40, card=1.45, pad=1.0, pad_y=0.7, roots=2,
                   bark=0x7a7570, leaves=[0x3a6a2a, 0x4a7a30, 0x2f5a24]),
    'eucalyptus': dict(trunk=dict(h=11.0, r=0.24, taper=0.45, seg=6, lean=0.05, wig=0.06),
                       levels=[dict(n=(4, 5), at=(0.6, 0.95), el=(50, 72), len=(2.0, 3.2), r=0.08, seg=3, curl=0.06, wig=0.15),
                               dict(n=2, at=(0.5, 1.0), el=(10, 40), len=(0.8, 1.3), r=0.03, seg=2, wig=0.2)],
                       leaf_at=(0.7, 1.0), jitter=0.35, cards=46, inner=10, card=0.75, pad=0.5, hang=True, aspect=1.4, pull=0.45,
                       bark=0xc8c0b0, leaves=[0x7a8a6a, 0x8a9a78, 0x6a7a5a]),
}


# ---------------------------------------------------------------- Blender

def to_bl(p):
    return (p.x, -p.z, p.y)


def make_object(m, name, coll, preview=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata([to_bl(v) for v in m.v], [], [list(f) for f in m.f])
    me.update()
    uv = me.uv_layers.new(name='UVMap')
    col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    for i, c in enumerate(m.c):
        col.data[i].color = (c[0], c[1], c[2], 1)
    me.color_attributes.active_color = col
    for poly in me.polygons:
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            u, v = m.uv[vi]
            uv.data[li].uv = (u, v)   # exported as 1 - v, read back by the game as 1 - (1 - v): see header
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.normals_split_custom_set_from_vertices([to_bl(n) for n in m.n])
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def build_all():
    out = {}
    for i, name in enumerate(SPECIES):
        sp = S.get(name) or S['tabebuia']
        out[name] = build_species(name, sp, 0, 100 + i)
        out[name + '_lod'] = build_species(name, sp, 1, 100 + i)
        out[name + '_far'] = build_species(name, sp, 2, 100 + i)
    return out


def export(meshes, path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    coll = bpy.context.scene.collection
    for name, m in meshes.items():
        make_object(m, name, coll)
    bpy.context.scene['trees'] = ','.join(SPECIES)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_materials='NONE',
                              export_extras=True, export_texcoords=True, export_normals=True,
                              export_vertex_color='ACTIVE', export_cameras=False, export_lights=False,
                              export_animations=False)


def preview(meshes, folder, atlas_png):
    """Render the species in a row with the atlas, to check shapes before they go in the game."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    coll = scene.collection
    img = bpy.data.images.load(atlas_png)
    mat = bpy.data.materials.new('tree')
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.85
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = img
    tex.interpolation = 'Closest'
    attr = nt.nodes.new('ShaderNodeAttribute')
    attr.attribute_name = 'Color'
    mul = nt.nodes.new('ShaderNodeMixRGB')
    mul.blend_type = 'MULTIPLY'
    mul.inputs['Fac'].default_value = 1.0
    nt.links.new(tex.outputs['Color'], mul.inputs['Color1'])
    nt.links.new(attr.outputs['Color'], mul.inputs['Color2'])
    nt.links.new(mul.outputs['Color'], bsdf.inputs['Base Color'])
    nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    for lod, tag in enumerate(('', '_lod', '_far')):
        for i, name in enumerate(SPECIES):
            ob = make_object(meshes[name + tag], f'{name}{tag}', coll)
            ob.data.materials.append(mat)
            # Preview UVs in Blender's convention (v up from the bottom of the image) are the same.
            ob.location = ((i - 3.5) * 11, -400 * lod, 0)
    bpy.ops.mesh.primitive_plane_add(size=2000)
    g = bpy.context.active_object
    gm = bpy.data.materials.new('ground')
    gm.use_nodes = True
    gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.3, 0.28, 0.24, 1)
    g.data.materials.append(gm)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 4.0
    sun.rotation_euler = (math.radians(50), 0, math.radians(-30))
    coll.objects.link(sun)
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.65, 0.8, 1)
    scene.world = world
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Standard'
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    coll.objects.link(cam)
    scene.camera = cam
    for tag, loc, rot, res in (('trees', (0, -118, 7), (87, 0, 0), (2000, 560)),
                               ('trees-lod', (0, -518, 7), (87, 0, 0), (2000, 560)),
                               ('trees-far', (0, -918, 7), (87, 0, 0), (2000, 560))):
        cam.location = loc
        cam.rotation_euler = tuple(math.radians(a) for a in rot)
        cam.data.lens = 50
        scene.render.resolution_x, scene.render.resolution_y = res
        scene.render.filepath = f'{folder}/{tag}.png'
        bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[1:]
    meshes = build_all()
    for name, m in meshes.items():
        r = max(math.hypot(v.x, v.z) for v in m.v)
        print(f'{name:16s} {m.tris():5d} tris {len(m.v):5d} verts  height {max(v.y for v in m.v):5.2f}  reach {r:5.2f}')
    export(meshes, args[0])
    if '--preview' in args:
        folder = args[args.index('--preview') + 1]
        preview(meshes, folder, args[args.index('--atlas') + 1])


if __name__ == '__main__':
    main()
