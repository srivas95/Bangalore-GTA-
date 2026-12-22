#!/usr/bin/env python3
"""Model the game's people in Blender and export them as one GLB.

Every body and outfit piece is built from horizontal cross-sections (lofts) and smooth
deformations of a sphere, so the shapes are made by code and can be tweaked here. Each piece is
skinned to the game's 13-bone skeleton (the bones of src/entities/human.js, at the same places),
with weights blended across the joints so knees, elbows, hips and shoulders bend smoothly.

Two bodies: M (men, 1.78 m to the top of the head) and F (women, 0.95 of that height, narrower
shoulders, wider hips). Each has its own armature, M_rig and F_rig; every piece exists for both, as
M_<piece> and F_<piece>. Bones point straight up with no roll, so in the GLB every joint has an
identity rest rotation and the game's own rotation.x/y/z poses work unchanged.

Colours are not baked in. Each face belongs to a region (skin, top, bottom, hair...), stored per
corner in TEXCOORD_0: u = region index + 0.5, v = shade (1 = full colour, lower = darker, for lips
and creases). The game picks the colours, so one model makes every outfit colour. The list of regions
and pieces is in the GLB's scene extras ("people").

Pieces ending in _lod are the cheap versions for people further away.

    pip install bpy        # Blender as a Python module (5.3 used here)
    python tools/models/build_people.py public/models/people.glb [--preview <folder for renders>]
"""
import json
import math
import sys

import bpy
from mathutils import Matrix, Vector as V

REGIONS = ['head', 'neck', 'chest', 'waist', 'pelvis', 'arm_hi', 'arm_lo', 'forearm', 'hand', 'thigh', 'shin',
           'foot', 'lip', 'eye_white', 'iris', 'brow', 'hair', 'shoe', 'sole', 'garment', 'trim', 'collar', 'cap',
           'cap_band', 'visor', 'bag', 'strap', 'metal', 'leather', 'wood', 'white', 'navy', 'bindi']
R = {n: i for i, n in enumerate(REGIONS)}
BONES = ['root', 'hips', 'spine', 'chest', 'neck', 'shL', 'elL', 'shR', 'elR', 'thL', 'knL', 'thR', 'knR']
PARENT = dict(hips='root', spine='hips', chest='spine', neck='chest', shL='chest', elL='shL', shR='chest',
              elR='shR', thL='hips', knL='thL', thR='hips', knR='thR')


# ---------------------------------------------------------------- small maths

def ss(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def interp(x, pts):
    if x <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x <= x1:
            return lerp(y0, y1, (x - x0) / (x1 - x0))
    return pts[-1][1]


def g(x):
    return math.exp(-x * x)


def sp(c, e):
    return math.copysign(abs(c) ** (2.0 / e), c)


def warp(t, b):
    return (1 - b) * t + b * t ** 3


# ---------------------------------------------------------------- mesh building

class Part:
    """A mesh in game coordinates (x left, y up, z forward), with a region per face and bone weights
    and a shade per vertex."""

    def __init__(self, name):
        self.name, self.v, self.f, self.reg, self.w, self.shade = name, [], [], [], [], []

    def vert(self, p, wfn, shade=1.0):
        p = V(p)
        self.v.append(p)
        self.w.append(wfn(p))
        self.shade.append(shade)
        return len(self.v) - 1

    def face(self, q, region, flip=False):
        q = tuple(q)[::-1] if flip else tuple(q)
        if callable(region):
            region = region(sum((self.v[i] for i in q), V()) / len(q))
        self.f.append(q)
        self.reg.append(region)
        return len(self.f) - 1

    def normal(self, fi):
        q = self.f[fi]
        a, b, c = self.v[q[0]], self.v[q[1]], self.v[q[2]]
        return (b - a).cross(c - a)

    def flip(self, faces):
        for fi in faces:
            self.f[fi] = self.f[fi][::-1]

    def drop(self, hidden):
        """Remove faces for which hidden(vertex indices) is true, and the vertices no face uses."""
        keep = [i for i, q in enumerate(self.f) if not hidden(q)]
        used = sorted({i for fi in keep for i in self.f[fi]})
        new = {o: n for n, o in enumerate(used)}
        self.v = [self.v[i] for i in used]
        self.w = [self.w[i] for i in used]
        self.shade = [self.shade[i] for i in used]
        self.f = [tuple(new[i] for i in self.f[fi]) for fi in keep]
        self.reg = [self.reg[fi] for fi in keep]

    def tris(self):
        return sum(len(q) - 2 for q in self.f)

    def scale_y(self, h):
        for p in self.v:
            p.y *= h


def ring(c, u, w, ru, rvp, rvn, n, e=2.0, disp=None):
    """Points around c in the plane across w, counter-clockwise about w. The +v half (v = w x u) uses
    radius rvp, the other half rvn. disp(p, a, k) may move each point."""
    c, u, w = V(c), V(u).normalized(), V(w).normalized()
    v = w.cross(u)
    out = []
    for k in range(n):
        a = 2 * math.pi * k / n
        ca, sa = math.cos(a), math.sin(a)
        p = c + u * (sp(ca, e) * ru) + v * (sp(sa, e) * (rvp if sa > 0 else rvn))
        out.append(disp(p, a, k) if disp else p)
    return out


def hring(y, rx, zf, zb, n, cx=0.0, cz=0.0, e=2.0, disp=None):
    """A horizontal ring (for something running up the body): front half radius zf, back half zb."""
    return ring((cx, y, cz), (1, 0, 0), (0, 1, 0), rx, zb, zf, n, e, disp)


def loft(part, rings, region, wfn, cap0=True, cap1=True, shade=None, flip=False, wrap=False):
    """Join rings (listed in the direction of travel) with quads facing outwards. cap0/cap1: False,
    True (flat fan to the ring's centre) or a point to fan to."""
    n = len(rings[0])
    base = []
    for r in rings:
        base.append(len(part.v))
        for p in r:
            part.vert(p, wfn, shade(p) if shade else 1.0)
    faces = []
    pairs = list(zip(range(len(rings) - 1), range(1, len(rings))))
    if wrap:
        pairs.append((len(rings) - 1, 0))
    for i, j in pairs:
        for k in range(n):
            k1 = (k + 1) % n
            faces.append(part.face((base[i] + k, base[i] + k1, base[j] + k1, base[j] + k), region, flip))

    def cap(ri, pt, end):
        c = sum(rings[ri], V()) / n if pt is True else V(pt)
        ci = part.vert(c, wfn, shade(c) if shade else 1.0)
        b = base[ri]
        for k in range(n):
            k1 = (k + 1) % n
            faces.append(part.face((ci, b + k, b + k1) if end else (ci, b + k1, b + k), region, flip))
    if cap0 is not False:
        cap(0, cap0, False)
    if cap1 is not False:
        cap(len(rings) - 1, cap1, True)
    return faces


def ellipsoid(part, c, r, nlon, nlat, region, wfn, rot=None):
    c = V(c)
    tr = (lambda d: rot @ d) if rot else (lambda d: d)
    rings = []
    for j in range(1, nlat):
        phi = -math.pi / 2 + math.pi * j / nlat
        rings.append([c + tr(V((math.cos(phi) * math.cos(a) * r[0], math.sin(phi) * r[1],
                                -math.cos(phi) * math.sin(a) * r[2])))
                      for a in (2 * math.pi * k / nlon for k in range(nlon))])
    return loft(part, rings, region, wfn, c + tr(V((0, -r[1], 0))), c + tr(V((0, r[1], 0))))


def tube(part, pts, radii, n, region, wfn, ref=(1, 0, 0), flat=1.0, caps=True):
    """A tube along a path; ref is a direction never parallel to the path, to keep rings untwisted."""
    pts = [V(p) for p in pts]
    ref = V(ref)
    rings, ends = [], []
    for i, p in enumerate(pts):
        w = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        u = (ref - w * ref.dot(w)).normalized()
        rings.append(ring(p, u, w, radii[i] * flat, radii[i], radii[i], n))
        ends.append(w)
    c0 = pts[0] - ends[0] * radii[0] * 0.6 if caps else False
    c1 = pts[-1] + ends[-1] * radii[-1] * 0.6 if caps else False
    return loft(part, rings, region, wfn, c0, c1)


def box(part, c, size, region, wfn, rot=None):
    c = V(c)
    h = [s / 2 for s in size]
    corners = [V((sx * h[0], sy * h[1], sz * h[2])) for sx, sy, sz in
               [(-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)]]
    idx = [part.vert(c + (rot @ p if rot else p), wfn) for p in corners]
    for q in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 4, 7, 3), (1, 2, 6, 5), (0, 1, 5, 4), (3, 7, 6, 2)]:
        part.face([idx[i] for i in q], region)


def torus(part, c, R0, r0, nM, nm, region, wfn):
    c = V(c)
    rings = []
    for k in range(nM):
        a = 2 * math.pi * k / nM
        radial = V((math.cos(a), 0, -math.sin(a)))
        tangent = V((-math.sin(a), 0, -math.cos(a)))
        rings.append(ring(c + radial * R0, radial, tangent, r0, r0, r0, nm))
    return loft(part, rings, region, wfn, False, False, wrap=True)


def grid(part, P, region, wfn, outward, at=(0, 0)):
    """Quads over a grid of points P[row][col]; turned so the face at `at` points along `outward`."""
    idx = [[part.vert(p, wfn) for p in row] for row in P]
    faces, probe = [], None
    for i in range(len(P) - 1):
        for j in range(len(P[0]) - 1):
            fi = part.face((idx[i][j], idx[i][j + 1], idx[i + 1][j + 1], idx[i + 1][j]),
                           region(i, j) if callable(region) else region)
            faces.append(fi)
            if (i, j) == at:
                probe = fi
    if part.normal(probe).dot(V(outward)) < 0:
        part.flip(faces)
    return faces


# ---------------------------------------------------------------- skinning weights

def norm(w):
    items = sorted(((k, v) for k, v in w.items() if v > 1e-3), key=lambda kv: -kv[1])[:4]
    t = sum(v for _, v in items)
    return {k: v / t for k, v in items}


def mix(w, name, t):
    for k in w:
        w[k] *= 1 - t
    w[name] = w.get(name, 0) + t


def W_bone(name):
    return lambda p: {name: 1.0}


def W_torso(sk, legs=True):
    def f(p):
        y, w = p.y, {'hips': 1.0}
        for name, b in (('spine', sk['spine'].y), ('chest', sk['chest'].y), ('neck', sk['neck'].y + 0.035)):
            mix(w, name, ss(b - 0.05, b + 0.05, y))
        if legs and y < sk['hips'].y + 0.03 and abs(p.x) > 0.015:
            side = 'L' if p.x > 0 else 'R'
            mix(w, 'th' + side, ss(sk['hips'].y + 0.03, sk['hips'].y - 0.10, y) * ss(0.015, 0.08, abs(p.x)) * 0.85)
        return norm(w)
    return f


def W_leg(sk, side):
    th, kn = 'th' + side, 'kn' + side

    def f(p):
        t = ss(sk[kn].y + 0.045, sk[kn].y - 0.045, p.y)
        w = {th: 1 - t, kn: t}
        mix(w, 'hips', ss(sk['hips'].y - 0.05, sk['hips'].y + 0.08, p.y) * 0.9)
        return norm(w)
    return f


def W_arm(sk, side):
    sh, el = 'sh' + side, 'el' + side

    def f(p):
        t = ss(sk[el].y + 0.04, sk[el].y - 0.04, p.y)
        w = {sh: 1 - t, el: t}
        mix(w, 'chest', ss(sk[sh].y - 0.06, sk[sh].y + 0.04, p.y) * 0.6)
        return norm(w)
    return f


def W_skirt(sk, share):
    """Skirts, lungis and kurta hems: on the hips, with the lower part following the legs a little."""
    def f(p):
        w = W_torso(sk, legs=False)(p) if p.y > sk['hips'].y else {'hips': 1.0}
        s = ss(sk['hips'].y - 0.06, sk['hips'].y - 0.45, p.y) * share * ss(0.0, 0.09, abs(p.x))
        side = 'L' if p.x > 0 else 'R'
        k = ss(sk['knL'].y + 0.05, sk['knL'].y - 0.2, p.y) * 0.5
        for name in list(w):
            w[name] *= 1 - s
        w['th' + side] = s * (1 - k)
        w['kn' + side] = s * k
        return norm(w)
    return f


# ---------------------------------------------------------------- body descriptions (y in men's metres)

# Torso cross-sections bottom to top: (y, half width, front depth, back depth).
TORSO = {
    'M': [(0.80, .085, .055, .065), (0.835, .148, .085, .100), (0.88, .170, .095, .115), (0.94, .168, .095, .112),
          (1.00, .157, .095, .100), (1.06, .148, .098, .090), (1.12, .150, .104, .090), (1.18, .160, .110, .094),
          (1.24, .170, .114, .099), (1.30, .176, .115, .103), (1.36, .176, .110, .104), (1.41, .174, .100, .100),
          (1.45, .170, .082, .090), (1.48, .140, .066, .074), (1.505, .092, .057, .061), (1.53, .058, .052, .054),
          (1.57, .053, .048, .052), (1.62, .050, .046, .050)],
    'F': [(0.80, .090, .055, .070), (0.835, .152, .085, .110), (0.88, .172, .092, .128), (0.94, .168, .090, .120),
          (1.00, .150, .086, .100), (1.06, .130, .086, .085), (1.12, .132, .090, .084), (1.18, .142, .095, .087),
          (1.24, .150, .100, .091), (1.30, .154, .102, .093), (1.36, .155, .095, .093), (1.41, .157, .090, .090),
          (1.45, .156, .074, .080), (1.48, .128, .060, .066), (1.505, .080, .050, .053), (1.53, .050, .046, .048),
          (1.57, .046, .042, .046), (1.62, .044, .040, .044)],
}
TORSO_E = 2.3

# Arm cross-sections top to bottom, hand included: (y, across, front-back, inward shift, forward shift).
ARM = [(1.47, .018, .018, .012, 0), (1.46, .036, .040, .009, 0), (1.435, .045, .048, .005, 0), (1.40, .047, .048, .002, 0),
       (1.32, .046, .046, 0, .003), (1.26, .044, .044, 0, .004), (1.21, .040, .040, 0, 0), (1.17, .036, .038, 0, -.002),
       (1.13, .039, .042, 0, .002), (1.07, .036, .039, 0, .003), (1.00, .030, .032, 0, .003),
       (0.945, .025, .028, 0, .003), (0.92, .023, .027, 0, .003),
       (0.895, .019, .033, .002, .004), (0.865, .021, .042, .004, .006), (0.83, .019, .044, .006, .008),
       (0.795, .016, .041, .009, .011), (0.77, .013, .033, .012, .013), (0.755, .008, .020, .014, .014)]

# Leg cross-sections top to bottom: (y, across, front-back, forward shift).
LEG = [(1.00, .062, .068, 0), (0.93, .074, .084, 0), (0.85, .077, .085, 0), (0.76, .073, .079, .005),
       (0.66, .068, .072, .005), (0.56, .058, .060, 0), (0.47, .052, .054, .004), (0.43, .050, .054, -.003),
       (0.37, .053, .062, -.012), (0.30, .050, .058, -.012), (0.22, .040, .045, -.006), (0.14, .032, .035, 0),
       (0.09, .030, .032, 0), (0.06, .030, .033, 0)]

# Foot cross-sections heel to toe: (z, centre height, half width, top, bottom).
FOOT = [(-0.058, .040, .018, .018, .037), (-0.045, .050, .029, .030, .047), (-0.015, .055, .034, .035, .052),
        (0.030, .048, .039, .030, .045), (0.080, .035, .044, .018, .032), (0.125, .027, .045, .013, .024),
        (0.155, .022, .040, .011, .019), (0.175, .018, .028, .008, .015)]


class Body:
    def __init__(self, key):
        self.key = key
        self.fem = key == 'F'
        self.H = 0.95 if self.fem else 1.0           # applied to y at the very end
        self.shX = 0.19 if self.fem else 0.20
        self.thX = 0.09 if self.fem else 0.095
        self.arm_k = 0.88 if self.fem else 1.0
        self.leg_k = 0.96 if self.fem else 1.0
        self.foot_k = 0.9 if self.fem else 1.0
        self.hc = V((0, 1.655, 0.012))
        self.hr = (0.074, 0.103, 0.092) if self.fem else (0.079, 0.105, 0.097)
        self.torso = TORSO[key]
        pos = {'root': (0, 0, 0), 'hips': (0, .92, 0), 'spine': (0, 1.08, 0), 'chest': (0, 1.32, 0),
               'neck': (0, 1.50, 0), 'shL': (self.shX, 1.46, 0), 'elL': (self.shX, 1.17, 0),
               'shR': (-self.shX, 1.46, 0), 'elR': (-self.shX, 1.17, 0), 'thL': (self.thX, .92, 0),
               'knL': (self.thX, .47, 0), 'thR': (-self.thX, .92, 0), 'knR': (-self.thX, .47, 0)}
        self.sk = {k: V(p) for k, p in pos.items()}

    def at(self, y):
        """Torso section at height y: (half width, front, back)."""
        t = self.torso
        y = min(max(y, t[0][0]), t[-1][0])
        for a, b in zip(t, t[1:]):
            if y <= b[0]:
                k = (y - a[0]) / (b[0] - a[0])
                return tuple(lerp(a[i], b[i], k) for i in (1, 2, 3))
        return t[-1][1:]

    def surf(self, x, y, front, off):
        """A point on the torso surface at (x, y), front or back, lifted off it by `off`."""
        rx, zf, zb = self.at(y)
        zr = zf if front else zb
        x = max(-0.97 * rx, min(0.97 * rx, x))
        e = TORSO_E
        z = zr * (1 - abs(x / rx) ** e) ** (1 / e)
        n = V((math.copysign(abs(x / rx) ** (e - 1) / rx, x), 0, abs(z / zr) ** (e - 1) / zr)).normalized()
        if not front:
            z, n.z = -z, -n.z
        return self.torso_disp(V((x, y, z)), 0, 0) + n * off

    def torso_disp(self, p, a, k):
        """Chest, bust, buttocks and spine shape on top of the plain cross-sections."""
        x, y = p.x, p.y
        if p.z > 0:
            if self.fem:
                p.z += 0.034 * g((abs(x) - 0.066) / 0.045) * g((y - 1.255) / 0.055)
            else:
                p.z += 0.009 * g((abs(x) - 0.075) / 0.06) * g((y - 1.31) / 0.05)
        else:
            p.z -= (0.016 if self.fem else 0.010) * g((abs(x) - 0.07) / 0.06) * g((y - 0.875) / 0.06)
            p.z += 0.007 * g(x / 0.022) * ss(0.98, 1.08, y) * ss(1.45, 1.35, y)
        return p

    # -- head
    def head_fn(self):
        hc, (RX, RY, RZ), fem = self.hc, self.hr, self.fem

        def f(d):
            dx, dy, dz = d.x, d.y, d.z
            x, y, z = dx * RX, dy * RY, dz * RZ
            if dy < 0:
                t = -dy
                x *= 1 - (0.30 if fem else 0.22) * t * t
                if dz > 0:
                    z *= 1 - 0.07 * t
            z *= 1 + 0.09 * ss(0, -0.6, dz) * ss(-0.6, 0.2, dy)          # back of the skull
            if dz > 0:
                ax = abs(dx)
                nose = 0.8 if fem else 1.0
                off = (nose * 0.010 * g(dx / 0.085) * g((dy + 0.13) / 0.11)          # tip
                       + nose * 0.005 * g(dx / 0.06) * g((dy - 0.04) / 0.16)         # bridge
                       - 0.008 * g((ax - 0.36) / 0.13) * g((dy - 0.11) / 0.09)       # eye sockets
                       + (0.003 if fem else 0.006) * g((ax - 0.33) / 0.22) * g((dy - 0.26) / 0.07)  # brow
                       + 0.005 * g((ax - 0.48) / 0.16) * g((dy + 0.1) / 0.14)        # cheekbones
                       + 0.006 * g(dx / 0.17) * g((dy + 0.41) / 0.07)                # lips
                       + (0.007 if fem else 0.010) * g(dx / 0.24) * g((dy + 0.74) / 0.13))  # chin
                z += off * ss(0.2, 0.7, dz)
            return hc + V((x, y, z))
        return f

    def head_dir(self, p):
        d = p - self.hc
        return V((d.x / self.hr[0], d.y / self.hr[1], d.z / self.hr[2])).normalized()

    def head_point(self, dx, dy):
        return self.head_fn()(V((dx, dy, math.sqrt(max(0, 1 - dx * dx - dy * dy)))).normalized())


def head_rings(f, nlon, nlat, offset=None):
    """Rings over a sphere, packed closer around the face; f maps a direction to a point."""
    rings = []
    for j in range(1, nlat):
        phi = math.pi / 2 * warp(-1 + 2 * j / nlat, 0.4)
        r = []
        for k in range(nlon):
            a = 1.5 * math.pi + math.pi * warp(-1 + 2 * k / nlon, 0.55)
            r.append(f(V((math.cos(phi) * math.cos(a), math.sin(phi), -math.cos(phi) * math.sin(a)))))
        rings.append(r)
    return rings, f(V((0, -1, 0))), f(V((0, 1, 0)))


# ---------------------------------------------------------------- pieces

HI = dict(torso=24, limb=10, head=(32, 24), hair=(26, 18), foot=10, skirt=36, tube=8, eye=True)
LO = dict(torso=10, limb=6, head=(12, 9), hair=(12, 8), foot=6, skirt=14, tube=5, eye=False)


def build_body(b, q):
    p = Part('body')
    sk = b.sk
    # Torso and neck.
    def treg(c):
        return R['pelvis'] if c.y < 1.00 else R['waist'] if c.y < 1.18 else R['chest'] if c.y < 1.51 else R['neck']
    rings = [hring(y, rx, zf, zb, q['torso'], e=TORSO_E, disp=b.torso_disp if q['eye'] else None)
             for y, rx, zf, zb in b.torso]
    loft(p, rings, treg, W_torso(sk), True, True)
    # Head.
    f = b.head_fn()
    rings, bot, top = head_rings(f, *q['head'])

    loft(p, rings, R['head'], W_bone('neck'), bot, top)
    if q['eye']:
        for s in (-1, 1):
            ec = b.head_point(s * 0.36, 0.11) + V((0, 0, -0.004))
            ellipsoid(p, ec, (.0135, .0085, .007), 8, 6, R['eye_white'], W_bone('neck'))
            ellipsoid(p, ec + V((0, 0, .0055)), (.0065, .0065, .003), 8, 5, R['iris'], W_bone('neck'))
            br = b.head_point(s * 0.34, 0.265) + V((0, 0, .002))
            ellipsoid(p, br, (.017, .0035, .0045), 8, 4, R['brow'], W_bone('neck'), Matrix.Rotation(s * 0.06, 3, 'Z'))
            ellipsoid(p, (s * b.hr[0] * 0.97, b.hc.y - 0.012, b.hc.z - 0.01), (.011, .028, .019), 8, 6, R['head'],
                      W_bone('neck'), Matrix.Rotation(s * 0.25, 3, 'Y'))
            ellipsoid(p, b.head_point(s * 0.1, -0.2) + V((0, 0.004, -0.006)), (.008, .006, .008), 6, 4, R['head'],
                      W_bone('neck'))                                                   # nostril wings
        k = 0.85 if b.fem else 1.0
        ellipsoid(p, b.head_point(0, -0.05) + V((0, 0, -0.006)), (.0095 * k, .022 * k, .011 * k), 8, 6, R['head'],
                  W_bone('neck'), Matrix.Rotation(-0.35, 3, 'X'))                        # nose
        ellipsoid(p, b.head_point(0, -0.37) + V((0, 0, -0.001)), (.018, .0035, .005), 10, 4, R['lip'], W_bone('neck'))
        ellipsoid(p, b.head_point(0, -0.45) + V((0, 0, -0.002)), (.016, .0045, .005), 10, 4, R['lip'], W_bone('neck'))
    # Arms with hands, and thumbs.
    for s, side in ((1, 'L'), (-1, 'R')):
        k = b.arm_k
        rings = []
        for y, rx, rz, din, dz in reversed(ARM):
            rings.append(ring((s * (b.shX - din), y, dz), (1, 0, 0), (0, 1, 0), rx * k, rz * k, rz * k, q['limb']))

        def areg(c):
            return (R['arm_hi'] if c.y > 1.32 else R['arm_lo'] if c.y > 1.17 else R['forearm'] if c.y > 0.92
                    else R['hand'])
        loft(p, rings, areg, W_arm(sk, side), True, True)
        if q['eye']:
            x = s * b.shX
            tube(p, [(x - s * .006, .90, .022 * k), (x - s * .010, .872, .040 * k), (x - s * .013, .848, .050 * k)],
                 [.012 * k, .010 * k, .008 * k], 6, R['hand'], W_bone('el' + side), ref=(1, 0, 0))
    # Legs and feet.
    for s, side in ((1, 'L'), (-1, 'R')):
        k = b.leg_k
        rings = [hring(y, rx * k, rz * k, rz * k, q['limb'], cx=s * (b.thX - 0.005 * (1 - y)), cz=dz)
                 for y, rx, rz, dz in reversed(LEG)]
        loft(p, rings, lambda c: R['thigh'] if c.y > 0.47 else R['shin'], W_leg(sk, side), True, True)
        loft(p, foot_rings(b, s, q['foot'], 0), R['foot'], W_bone('kn' + side), True, True)
    return p


def foot_rings(b, s, n, grow):
    k = b.foot_k
    x0 = s * (b.thX - 0.005)
    out = []
    for z, cy, rx, top, bot in FOOT:
        z *= k
        if grow:
            z += math.copysign(grow * 0.9, z - 0.06) if abs(z - 0.06) > 0.08 else 0
            rx, top, bot = rx + grow, top + grow, cy
        out.append(ring((x0 + s * z * 0.08, cy, z), (1, 0, 0), (0, 0, 1), rx * k, top, bot, n, e=2.4))
    return out


def offset_shell(b, q, name, tfn):
    """The head's own shape pushed out by tfn(direction) (negative = tucked under the skin). Faces that
    are tucked under everywhere are dropped."""
    p = Part(name)
    f, hc = b.head_fn(), b.hc
    ts = []

    def fh(d):
        t = tfn(d)
        ts.append(t)
        pt = f(d)
        r = pt - hc
        return hc + r * (1 + t / r.length)
    rings, bot, top = head_rings(fh, *q['head'])
    loft(p, rings, R['hair'], W_bone('neck'), bot, top)
    p.drop(lambda vs: all(ts[i] < -0.003 for i in vs))
    return p


def build_hair(b, q, style):
    """Rows of the hair run along the hairline, so its edge is smooth: the first row is just under the
    skin, the next ones rise to the hair's thickness, and the rest climb to the crown."""
    p = Part('hair')
    f, hc = b.head_fn(), b.hc
    if style == 'short':     # above the ears, sideburns in front of them, short at the back and sides
        line = [(0, .56), (.14, .52), (.28, .34), (.38, .04), (.43, 0.0), (.47, .22), (.58, .20), (.66, .05),
                (.8, -.25), (1, -.42)]
        thick = lambda d: 0.006 + 0.017 * ss(0.15, 0.85, d.y) + 0.004 * ss(0.3, 0.9, d.z) * ss(0.3, 0.7, d.y)
    else:                    # long hair tied back: over the tops of the ears, full at the back
        line = [(0, .52), (.2, .46), (.34, .22), (.45, -.05), (.55, -.25), (.75, -.5), (1, -.62)]
        thick = lambda d: (0.012 + 0.012 * ss(0.2, 0.9, d.y) + 0.008 * ss(-0.2, -0.8, d.z)
                           - 0.007 * g(d.x / 0.06) * ss(0.3, 0.7, d.y) * ss(0, 0.4, d.z))     # parting
    ncol, nrow = (40, 10) if q['eye'] else (14, 4)
    rows = []
    for r in range(nrow):
        ring_pts = []
        for k in range(ncol):
            th = math.pi * warp(-1 + 2 * k / ncol, 0.45)
            phi0 = math.asin(interp(abs(th) / math.pi, line))
            u = r / nrow
            phi = phi0 + (math.pi / 2 - phi0) * (0.04 * r if r < 2 else u ** 0.9)
            d = V((math.cos(phi) * math.sin(th), math.sin(phi), math.cos(phi) * math.cos(th)))
            t = -0.003 if r == 0 else thick(d) * (0.75 if r == 1 else 1.0)
            pt = f(d)
            rv = pt - hc
            ring_pts.append(hc + rv * (1 + t / rv.length))
        rows.append(ring_pts)
    top = f(V((0, 1, 0)))
    top = hc + (top - hc) * (1 + thick(V((0, 1, 0))) / (top - hc).length)
    loft(p, rows, R['hair'], W_bone('neck'), False, top)
    return p


def build_beard(b, q):
    def t(d):
        a = abs(math.atan2(d.x, d.z)) / math.pi
        m = ss(0.06, -0.12, d.y) * ss(0.6, 0.48, a)
        m *= 1 - g(d.x / 0.2) * g((d.y + 0.42) / 0.09) * ss(0.5, 0.8, d.z)
        return lerp(-0.006, 0.008, m)
    return offset_shell(b, q, 'beard', t)


def build_earrings(b, q):
    p = Part('earrings')
    for s in (-1, 1):
        c = V((s * (b.hr[0] * 0.97 + 0.004), b.hc.y - 0.042, b.hc.z - 0.006))
        ellipsoid(p, c, (.006, .006, .006), 6, 4, R['metal'], W_bone('neck'))
        ellipsoid(p, c + V((0, -0.011, 0)), (.005, .007, .005), 6, 4, R['metal'], W_bone('neck'))
    return p


def build_bindi(b, q):
    p = Part('bindi')
    ellipsoid(p, b.head_point(0, 0.2) + V((0, 0, -0.001)), (.0045, .0045, .002), 8, 4, R['bindi'], W_bone('neck'))
    return p


def build_moustache(b, q):
    p = Part('moustache')
    pts = [b.head_point(0.2 * s, -0.31 - 0.07 * s * s) + V((0, 0, 0.004)) for s in (-1, -0.6, -0.2, 0.2, 0.6, 1)]
    tube(p, pts, [.004, .007, .008, .008, .007, .004], q['tube'], R['hair'], W_bone('neck'), ref=(0, 1, 0), flat=0.7)
    return p


def build_bun(b, q):
    p = Part('bun')
    ellipsoid(p, b.hc + V((0, -0.005, -b.hr[2] - 0.022)), (.044, .040, .034), q['tube'] + 2, q['tube'], R['hair'],
              W_bone('neck'))
    return p


def plait_path(b):
    pts = [b.hc + V((0, -0.03, -b.hr[2] * 0.85))]
    for y in (1.50, 1.43, 1.35, 1.27, 1.19, 1.11, 1.04):
        pts.append(V((0, y, -(b.at(y)[2] + 0.024))))
    return pts


def build_plait(b, q):
    p = Part('plait')
    sk = b.sk
    pts = plait_path(b)
    radii = [lerp(.024, .013, i / (len(pts) - 1)) * (1.15 if i % 2 else 1.0) for i in range(len(pts))]
    wt = W_torso(sk, legs=False)
    tube(p, pts, radii, q['tube'], R['hair'], lambda v: {'neck': 1.0} if v.y > 1.52 else wt(v), ref=(1, 0, 0))
    tip = pts[-1]
    tube(p, [tip, tip + V((0, -.03, -.004)), tip + V((0, -.07, -.006))], [.012, .009, .004], q['tube'], R['trim'],
         wt, ref=(1, 0, 0))
    return p


def build_jasmine(b, q):
    p = Part('jasmine')
    pts = plait_path(b)
    wt = W_torso(b.sk, legs=False)
    for i in range(7):
        t = i / 6 * 0.9
        a, c = pts[int(t * 2)], pts[int(t * 2) + 1]
        pt = a.lerp(c, t * 2 - int(t * 2)) + V(((-1) ** i * 0.022, 0, -0.012))
        ellipsoid(p, pt, (.011, .011, .011), 6, 4, R['white'], lambda v: {'neck': 1.0} if v.y > 1.52 else wt(v))
    return p


def build_collar(b, q):
    p = Part('collar')
    n = q['torso']
    rings = []
    for y, grow, vee in ((1.50, .005, .0), (1.522, .011, .018), (1.545, .011, .036)):
        rx, zf, zb = b.at(y)

        def disp(pt, a, k, vee=vee):
            if pt.z > 0:
                pt.y -= vee * g(pt.x / 0.035)
            return pt
        rings.append(hring(y, rx + grow, zf + grow, zb + grow, n, e=TORSO_E, disp=disp))
    loft(p, rings, R['collar'], W_torso(b.sk), False, False)
    return p


def build_sleeves(b, q, long):
    p = Part('cuffs_long' if long else 'cuffs_short')
    k = b.arm_k
    for s, side in ((1, 'L'), (-1, 'R')):
        if long:
            ys, r0 = (0.955, 0.94, 0.925), 0.028
        else:
            ys, r0 = (1.345, 1.33, 1.305), 0.047
        rings = [ring((s * b.shX, y, 0.003), (1, 0, 0), (0, 1, 0), (r0 + d) * k, (r0 + d) * k, (r0 + d) * k, q['limb'])
                 for y, d in zip(reversed(ys), (.006, .008, .004))]
        loft(p, rings, R['collar'], W_arm(b.sk, side), False, False)
    return p


def build_trouser_legs(b, q):
    """Loose trouser bottoms over the shins, so trousers hang over the shoe instead of hugging the ankle."""
    p = Part('trouser_legs')
    k = b.leg_k
    for s, side in ((1, 'L'), (-1, 'R')):
        rings = [hring(y, r * k, r * k + (.003 if y < .45 else .002), r * k + (.003 if y < .45 else .002), q['limb'],
                       cx=s * (b.thX - 0.005 * (1 - y)), cz=dz)
                 for y, r, dz in ((0.07, .051, .004), (0.14, .052, 0), (0.24, .055, -.004), (0.36, .058, -.009),
                                  (0.47, .053, .004))]
        loft(p, rings, R['shin'], W_leg(b.sk, side), False, False)
    return p


def build_belt(b, q):
    p = Part('belt')
    wt = W_torso(b.sk, legs=False)
    rings = []
    for y in (0.955, 0.99):
        rx, zf, zb = b.at(y)
        rings.append(hring(y, rx + .008, zf + .008, zb + .008, q['torso'], e=TORSO_E))
    loft(p, rings, R['leather'], wt, False, False)
    rx, zf, zb = b.at(0.972)
    box(p, (0, 0.972, zf + 0.012), (.045, .034, .008), R['metal'], wt)
    return p


def build_skirt(b, q, kind):
    """kind: 'saree' (to the ankle, pleated in front), 'lungi' (to the ankle) or 'kurta' (hem near the knee)."""
    p = Part(kind)
    sk = b.sk
    if kind == 'saree':
        sec = [(1.00, .012), (0.94, .011), (0.88, .013), (0.80, .19, .110, .135), (0.65, .195, .118, .130),
               (0.45, .19, .120, .125), (0.25, .19, .122, .122), (0.10, .195, .125, .125), (0.035, .198, .128, .128)]
        trim_below, share = 0.075, 0.55
    elif kind == 'lungi':
        sec = [(0.99, .011), (0.94, .012), (0.88, .014), (0.78, .193, .112, .125), (0.55, .192, .115, .118),
               (0.30, .190, .115, .115), (0.12, .190, .115, .115), (0.09, .190, .115, .115)]
        trim_below, share = 0.14, 0.6
    else:
        long = b.fem
        sec = [(1.02, .012), (0.95, .012), (0.88, .014), (0.80, .19, .115, .13), (0.70, .20, .12, .135),
               (0.60 if not long else 0.50, .205, .123, .137)]
        trim_below, share = (0.62 if not long else 0.52), 0.5
    rings = []
    for i, s in enumerate(sec):
        y = s[0]
        if len(s) == 2:
            rx, zf, zb = b.at(y)
            rx, zf, zb = rx + s[1], zf + s[1], zb + s[1]
        else:
            rx, zf, zb = s[1], s[2], s[3]
            if b.fem and kind != 'saree':
                rx -= 0.01

        def disp(pt, a, k, y=y):
            if kind == 'saree' and pt.z > 0 and abs(pt.x) < 0.09 and k % 2:
                pt.z += 0.010 * ss(0.86, 0.6, y)
            if kind == 'lungi' and pt.z > 0 and 0.02 < pt.x < 0.07:
                pt.z += 0.006
            return pt
        rings.append(hring(y, rx, zf, zb, q['skirt'], e=TORSO_E, disp=disp))
    rings.reverse()
    loft(p, rings, lambda c: R['trim'] if c.y < trim_below else R['garment'], W_skirt(sk, share), False, False)
    return p


def build_pallu(b, q):
    """The free end of the saree: up across the chest from the right hip, over the left shoulder, down the back."""
    p = Part('pallu')
    off = 0.02
    cols = [-0.5, -0.43, -0.22, 0.0, 0.22, 0.43, 0.5]
    A, Bp = V((-0.10, 0.97)), V((0.12, 1.45))
    d = (Bp - A).normalized()
    perp = V((-d.y, d.x))
    rows = []
    nf, nt, nb = (12, 5, 10) if q['eye'] else (5, 3, 5)
    for i in range(nf):
        c = A.lerp(Bp, i / (nf - 1))
        rows.append([b.surf(c.x + perp.x * k * 0.16, c.y + perp.y * k * 0.16, True, off) for k in cols])
    rx, zf, zb = b.at(1.45)
    for i in range(1, nt):
        th = math.pi * i / nt
        zr = (zf if th < math.pi / 2 else zb) + off
        rows.append([V((0.125 + k * 0.16, 1.45 + 0.055 * math.sin(th), zr * math.cos(th))) for k in cols])
    C, D = V((0.125, 1.45)), V((0.03, 0.72))
    for i in range(nb):
        t = i / (nb - 1)
        c = C.lerp(D, t)
        w = lerp(0.18, 0.26, t)
        row = []
        for k in cols:
            x, y = c.x + k * w, c.y
            if y >= 0.9:
                row.append(b.surf(x, y, False, off))
            else:
                pt = b.surf(x, 0.9, False, off)
                row.append(V((x, y, pt.z - (0.9 - y) * 0.05)))
        rows.append(row)
    region = lambda i, j: R['trim'] if j in (0, len(cols) - 2) or i == len(rows) - 2 else R['garment']
    grid(p, rows, region, W_torso(b.sk, legs=False), (0, 0, 1))
    return p


def build_shoes(b, q):
    p = Part('shoes')
    for s, side in ((1, 'L'), (-1, 'R')):
        loft(p, foot_rings(b, s, q['foot'], 0.009), lambda c: R['sole'] if c.y < 0.018 else R['shoe'],
             W_bone('kn' + side), True, True)
    return p


def build_chappals(b, q):
    p = Part('chappals')
    k = b.foot_k
    for s, side in ((1, 'L'), (-1, 'R')):
        x0 = s * (b.thX - 0.005)
        rings = [ring((x0 + s * z * k * 0.08, 0.006, z * k), (1, 0, 0), (0, 0, 1), (rx + 0.006) * k, 0.006, 0.006,
                      q['foot'], e=3) for z, cy, rx, top, bot in FOOT[1:-1]]
        loft(p, rings, R['sole'], W_bone('kn' + side), True, True)
        z = 0.06 * k
        pts = [V((x0 + s * z * 0.08 + a * 0.042 * k, 0.008 + 0.034 * math.cos(a * math.pi / 2) * k, z))
               for a in (-1, -0.5, 0, 0.5, 1)]
        tube(p, pts, [.005] * 5, 5, R['leather'], W_bone('kn' + side), ref=(0, 0, 1), flat=0.6)
    return p


def build_helmet(b, q):
    p = Part('helmet')
    c = b.hc + V((0, 0.012, -0.006))
    RX, RY, RZ = b.hr
    n, kk = q['hair'][0], max(4, q['hair'][1] // 2)
    shells = []
    for grow in (0.034, 0.022):
        rings = []
        for i in range(kk):
            r = []
            for j in range(n):
                a = 2 * math.pi * j / n
                d = V((math.cos(a), 0, -math.sin(a)))
                rim = interp(abs(math.atan2(d.x, d.z)) / math.pi, [(0, .32), (.4, -.02), (.7, -.35), (1, -.42)])
                phi = lerp(rim, math.pi / 2, (i / kk) ** 0.9)
                r.append(c + V((math.cos(phi) * d.x * (RX + grow), math.sin(phi) * (RY + grow * 0.6),
                                math.cos(phi) * d.z * (RZ + grow))))
            rings.append(r)
        shells.append(rings)
    top_o, top_i = c + V((0, RY + 0.024, 0)), c + V((0, RY + 0.016, 0))
    loft(p, shells[0], R['cap'], W_bone('neck'), False, top_o)
    loft(p, shells[1], R['cap'], W_bone('neck'), False, top_i, flip=True)
    loft(p, [shells[1][0], shells[0][0]], R['trim'], W_bone('neck'), False, False)
    return p


def build_police_cap(b, q):
    p = Part('police_cap')
    c, (RX, RY, RZ) = b.hc, b.hr
    yb = c.y + RY * 0.42
    ytop = c.y + RY + 0.026
    n = q['hair'][0]
    sec = [(yb, .013, 0), (yb + .026, .015, 0), (yb + .031, .017, .002), (ytop - .01, .040, .008), (ytop, .042, .009)]
    rings = [hring(y, RX + gr, RZ + gr + .004, RZ + gr, n, cz=c.z - 0.004 + dz) for y, gr, dz in sec]
    loft(p, rings, lambda v: R['cap_band'] if v.y < yb + 0.029 else R['cap'], W_bone('neck'), False, True)
    ellipsoid(p, (0, yb + 0.004, c.z + RZ + 0.02), (.068, .005, .042), 10, 4, R['visor'], W_bone('neck'),
              Matrix.Rotation(0.28, 3, 'X'))
    return p


def build_bag(b, q):
    p = Part('bag')
    wt = W_torso(b.sk, legs=False)
    yc = 1.24
    zc = -(b.at(yc)[2] + 0.075)
    rings = [hring(yc + dy, rx, rz, rz, q['torso'], cz=zc, e=5)
             for dy, rx, rz in ((-.19, .115, .055), (-.175, .13, .07), (.165, .13, .07), (.185, .115, .055))]
    loft(p, rings, R['bag'], wt, True, True)
    box(p, (0, yc - 0.06, zc - 0.072), (.22, .14, .02), R['strap'], wt)
    for s in (-1, 1):
        rows = []
        for i in range(6):
            t = i / 5
            x, y = s * lerp(0.085, 0.115, t), lerp(1.47, 1.18, t)
            rows.append([b.surf(x - 0.018, y, True, 0.009), b.surf(x + 0.018, y, True, 0.009)])
        rows.insert(0, [V((s * 0.067, 1.505, 0.0)), V((s * 0.103, 1.50, 0.0))])
        grid(p, rows, R['strap'], wt, (0, 0, 1), at=(3, 0))
    return p


def build_lathi(b, q):
    p = Part('lathi')
    d = V((0, 0.296, 0.955))
    c = V((-b.shX, 0.86, 0.32))
    tube(p, [c - d * 0.475, c, c + d * 0.475], [.016, .016, .015], q['tube'], R['wood'], W_bone('elR'), ref=(1, 0, 0))
    return p


def build_bangles(b, q):
    p = Part('bangles')
    for y in (0.935, 0.948, 0.96):
        torus(p, (b.shX, y, 0.003), 0.031 * b.arm_k, 0.0035, 12, 4, R['metal'], W_bone('elL'))
    return p


def build_badge(b, q):
    p = Part('badge')
    rx, zf, zb = b.at(1.30)
    box(p, b.surf(0.065, 1.30, True, 0.004), (.045, .065, .004), R['white'], W_torso(b.sk))
    return p


def build_name_tag(b, q):
    p = Part('name_tag')
    box(p, b.surf(-0.08, 1.38, True, 0.004), (.062, .018, .004), R['navy'], W_torso(b.sk))
    return p


PIECES = {
    'body': (build_body, 'MF', True),
    'hair_short': (lambda b, q: build_hair(b, q, 'short'), 'MF', True),
    'hair_long': (lambda b, q: build_hair(b, q, 'long'), 'F', True),
    'beard': (build_beard, 'M', True),
    'moustache': (build_moustache, 'M', False),
    'earrings': (build_earrings, 'F', False),
    'bindi': (build_bindi, 'F', False),
    'bun': (build_bun, 'F', False),
    'plait': (build_plait, 'F', False),
    'jasmine': (build_jasmine, 'F', False),
    'collar': (build_collar, 'MF', False),
    'cuffs_short': (lambda b, q: build_sleeves(b, q, False), 'MF', False),
    'cuffs_long': (lambda b, q: build_sleeves(b, q, True), 'MF', False),
    'trouser_legs': (build_trouser_legs, 'MF', True),
    'belt': (build_belt, 'MF', False),
    'saree': (lambda b, q: build_skirt(b, q, 'saree'), 'F', True),
    'pallu': (build_pallu, 'F', True),
    'lungi': (lambda b, q: build_skirt(b, q, 'lungi'), 'M', True),
    'kurta': (lambda b, q: build_skirt(b, q, 'kurta'), 'MF', True),
    'shoes': (build_shoes, 'MF', True),
    'chappals': (build_chappals, 'MF', False),
    'helmet': (build_helmet, 'MF', True),
    'police_cap': (build_police_cap, 'MF', False),
    'bag': (build_bag, 'MF', False),
    'lathi': (build_lathi, 'MF', False),
    'bangles': (build_bangles, 'F', False),
    'badge': (build_badge, 'MF', False),
    'name_tag': (build_name_tag, 'MF', False),
}


def build_all():
    out = {}
    for key in 'MF':
        b = Body(key)
        parts = {}
        for name, (fn, who, lod) in PIECES.items():
            if key not in who:
                continue
            for suffix, q in (('', HI), ('_lod', LO)) if lod else (('', HI),):
                part = fn(b, q)
                part.name = name + suffix
                part.scale_y(b.H)
                parts[part.name] = part
        sk = {k: V((p.x, p.y * b.H, p.z)) for k, p in b.sk.items()}
        out[key] = (sk, parts)
    return out


# ---------------------------------------------------------------- Blender

def to_bl(p):
    return (p.x, -p.z, p.y)


def make_armature(name, sk, coll):
    arm = bpy.data.armatures.new(name)
    ob = bpy.data.objects.new(name, arm)
    coll.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='EDIT')
    for bn in BONES:
        eb = arm.edit_bones.new(bn)
        eb.head = to_bl(sk[bn])
        eb.tail = V(to_bl(sk[bn])) + V((0, 0, 0.06))
        eb.roll = 0
    for bn, par in PARENT.items():
        arm.edit_bones[bn].parent = arm.edit_bones[par]
    bpy.ops.object.mode_set(mode='OBJECT')
    return ob


def make_object(part, rig, name, coll, colors=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([to_bl(v) for v in part.v], [], [list(f) for f in part.f])
    me.update()
    uv = me.uv_layers.new(name='UVMap')
    col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER') if colors else None
    for poly in me.polygons:
        reg = part.reg[poly.index]
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            uv.data[li].uv = (reg + 0.5, 1.0 - part.shade[vi])
            if col:
                c = colors(REGIONS[reg])
                sh = part.shade[vi]
                col.data[li].color = (c[0] * sh, c[1] * sh, c[2] * sh, 1)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    groups = {bn: ob.vertex_groups.new(name=bn) for bn in BONES}
    for i, w in enumerate(part.w):
        for bn, x in w.items():
            groups[bn].add([i], x, 'REPLACE')
    mod = ob.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
    ob.parent = rig
    return ob


def export(models, path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    coll = bpy.context.scene.collection
    meta = {'regions': REGIONS, 'bones': BONES, 'bodies': {}}
    for key, (sk, parts) in models.items():
        rig = make_armature(key + '_rig', sk, coll)
        meta['bodies'][key] = {'rig': key + '_rig', 'pieces': {}}
        for name, part in parts.items():
            make_object(part, rig, f'{key}_{name}', coll)
            meta['bodies'][key]['pieces'][name] = part.tris()
    bpy.context.scene['people'] = json.dumps(meta)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_skins=True,
                              export_animations=False, export_morph=False, export_materials='NONE',
                              export_extras=True, export_texcoords=True, export_normals=True,
                              export_cameras=False, export_lights=False)
    return meta


# ---------------------------------------------------------------- preview renders

def lin(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


FIXED = {'bindi': 0x9a0a1a, 'eye_white': 0xe8e4dc, 'iris': 0x1a1008, 'sole': 0x2a2420, 'metal': 0xd4a017, 'leather': 0x3a2414,
         'wood': 0x8a5a2a, 'white': 0xf4f4ee, 'navy': 0x2a2a6a, 'visor': 0x111111, 'strap': 0x222222}


def outfit_colors(o):
    skin, top, bottom, hair = o['skin'], o.get('top', 0xffffff), o.get('bottom', 0x2a3040), o.get('hair', 0x15100c)
    garment = o.get('garment', top)
    m = {'head': skin, 'neck': skin, 'hand': skin, 'foot': skin, 'chest': top, 'waist': top, 'pelvis': bottom,
         'arm_hi': top, 'arm_lo': top if o.get('sleeves') in ('elbow', 'long') else skin,
         'forearm': top if o.get('sleeves') == 'long' else skin, 'thigh': bottom, 'shin': bottom, 'brow': hair,
         'hair': hair, 'shoe': o.get('shoes', 0x2a2018), 'garment': garment, 'trim': o.get('trim', garment),
         'collar': top, 'cap': o.get('cap', 0x111111), 'cap_band': o.get('band', 0x2a2a6a), 'bag': o.get('bag', 0x333333)}
    if o.get('midriff'):
        m['waist'] = skin
    if o.get('bare_legs'):
        m['shin'] = skin
    if o.get('kurta'):
        m['pelvis'] = top
    m.update(FIXED)
    sk = lin(skin)
    lip = [sk[0] * 0.7, sk[1] * 0.45, sk[2] * 0.45]
    return lambda r: lip if r == 'lip' else lin(m[r])


def pose(rig, kind, phase=1.2):
    pb = rig.pose.bones
    for b in pb:
        b.rotation_mode = 'ZYX'
        b.rotation_euler = (0, 0, 0)

    def rot(n, x=0.0, y=0.0, z=0.0):
        pb[n].rotation_euler = (x, y, z)
    if kind in ('walk', 'run'):
        run = kind == 'run'
        amp = 0.85 if run else 0.5
        s, c = math.sin(phase), math.cos(phase)
        rot('thL', -s * amp); rot('thR', s * amp)
        rot('knL', max(0, c) * amp * (1.8 if run else 1.2) + 0.15); rot('knR', max(0, -c) * amp * (1.8 if run else 1.2) + 0.15)
        rot('shL', s * amp * 0.9, 0, 0.06); rot('shR', -s * amp * 0.9, 0, -0.06)
        rot('elL', -1.3 if run else -0.25); rot('elR', -1.3 if run else -0.25)
        rot('spine', 0.18 if run else 0.03)
        rot('chest', 0, s * 0.12 * amp)
    elif kind == 'folded':
        rot('shL', -0.55, 0, -0.35); rot('shR', -0.55, 0, 0.35)
        rot('elL', -1.7); rot('elR', -1.7)
        rot('neck', 0, 0.3)
    elif kind == 'hips':
        rot('shL', 0, 0, 0.55); rot('shR', 0, 0, -0.55)
        rot('elL', -1.2, 0, -0.9); rot('elR', -1.2, 0, 0.9)
    else:
        rot('shL', 0, 0, 0.08); rot('shR', 0, 0, -0.08)
        rot('elL', -0.15); rot('elR', -0.15)
        rot('neck', 0, -0.25)


CAST = [
    ('M', 'walk', ['body', 'hair_short', 'moustache', 'cuffs_short', 'collar', 'trouser_legs', 'shoes'],
     dict(skin=0xa8693c, top=0x2e5e9e, bottom=0x2a3040, sleeves='short')),
    ('M', 'idle', ['body', 'hair_short', 'collar', 'cuffs_long', 'belt', 'badge', 'trouser_legs', 'shoes'],
     dict(skin=0xc68642, top=0xffffff, bottom=0x2a2a2a, sleeves='long')),
    ('F', 'walk', ['body', 'hair_long', 'plait', 'jasmine', 'earrings', 'bindi', 'saree', 'pallu', 'bangles', 'chappals'],
     dict(skin=0x9c6236, top=0xd8a020, garment=0xc0182a, trim=0xe8b030, midriff=True, sleeves='short')),
    ('M', 'folded', ['body', 'hair_short', 'beard', 'kurta', 'cuffs_long', 'chappals'],
     dict(skin=0x8d5524, top=0xf0e0c0, bottom=0xf4f0e8, hair=0x8a8a88, sleeves='long', kurta=True)),
    ('M', 'hips', ['body', 'hair_short', 'police_cap', 'collar', 'cuffs_short', 'belt', 'name_tag', 'trouser_legs',
                   'shoes', 'lathi', 'moustache'],
     dict(skin=0x7a4a2a, top=0xb59a62, bottom=0xb59a62, sleeves='short', cap=0x2a2a6a, band=0x2a2a6a, shoes=0x1a1208)),
    ('F', 'idle', ['body', 'hair_long', 'bun', 'earrings', 'bindi', 'kurta', 'cuffs_long', 'chappals', 'bangles'],
     dict(skin=0xc68642, top=0x1a7a4a, bottom=0xf4f0e8, garment=0x1a7a4a, trim=0xe8c070, sleeves='long', kurta=True)),
    ('M', 'run', ['body', 'helmet', 'cuffs_short', 'trouser_legs', 'shoes', 'bag'],
     dict(skin=0xb5784a, top=0xe05a1a, bottom=0x1f2a4a, sleeves='short', cap=0xc0182a, bag=0xe05a1a, trim=0x222222)),
    ('M', 'idle', ['body', 'hair_short', 'lungi', 'chappals'],
     dict(skin=0x6b4226, top=0xffffff, garment=0x2a6a4a, trim=0xf0e8d0, sleeves='short', bare_legs=True)),
    ('F', 'folded', ['body', 'hair_long', 'bun', 'earrings', 'collar', 'cuffs_short', 'trouser_legs', 'shoes', 'badge', 'bag'],
     dict(skin=0xb5784a, top=0x7a5aa0, bottom=0x1f2a4a, sleeves='elbow', shoes=0xe8e8e8, bag=0x404040)),
]


def preview(models, folder, lod=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    coll = scene.collection
    mat = bpy.data.materials.new('preview')
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.7
    attr = nt.nodes.new('ShaderNodeAttribute')
    attr.attribute_name = 'Col'
    nt.links.new(attr.outputs['Color'], bsdf.inputs['Base Color'])
    spacing = 0.78
    for i, (key, kind, pieces, o) in enumerate(CAST):
        sk, parts = models[key]
        rig = make_armature(f'rig{i}', sk, coll)
        rig.location = ((i - (len(CAST) - 1) / 2) * spacing, 0, 0)
        cols = outfit_colors(o)
        for name in pieces:
            pn = name + '_lod' if lod and name + '_lod' in parts else name
            ob = make_object(parts[pn], rig, f'{i}_{pn}', coll, cols)
            ob.data.materials.append(mat)
        pose(rig, kind, 1.2 + i)
    bpy.ops.mesh.primitive_plane_add(size=30)
    ground = bpy.context.active_object
    gm = bpy.data.materials.new('ground')
    gm.use_nodes = True
    gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.25, 0.25, 0.25, 1)
    ground.data.materials.append(gm)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 4.0
    sun.data.angle = 0.1
    sun.rotation_euler = (math.radians(50), 0, math.radians(-30))
    coll.objects.link(sun)
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.65, 0.8, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.9
    scene.world = world
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Standard'
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    coll.objects.link(cam)
    scene.camera = cam
    shots = [('lineup', (0, -7.6, 1.25), (86, 0, 0), 37, (1800, 760))]
    if not lod:
        for i, (key, *_r) in enumerate(CAST):
            x = (i - (len(CAST) - 1) / 2) * spacing
            hy = models[key][0]['neck'].y + 0.13
            a = math.radians(22)
            shots.append((f'head{i}', (x + 0.95 * math.sin(a), -0.95 * math.cos(a), hy), (90, 0, 22), 85, (420, 480)))
    for name, loc, rot, lens, res in shots:
        cam.location = loc
        cam.rotation_euler = tuple(math.radians(a) for a in rot)
        cam.data.lens = lens
        scene.render.resolution_x, scene.render.resolution_y = res
        scene.render.filepath = f'{folder}/people-{name}{"-lod" if lod else ""}.png'
        bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[1:]
    out = args[0]
    models = build_all()
    meta = export(models, out)
    for key, body in meta['bodies'].items():
        print(key, ', '.join(f'{n} {t}' for n, t in body['pieces'].items()))
    if '--preview' in args:
        folder = args[args.index('--preview') + 1]
        preview(models, folder)
        preview(models, folder, lod=True)


if __name__ == '__main__':
    main()
