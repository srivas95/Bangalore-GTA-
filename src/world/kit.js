// The building kit (tools/models/build_kit.py, public/models/building-kit.glb): pieces added in 3D
// to the street side of buildings near the camera, where the facade textures paint them: concrete
// sunshades (chajjas) and sills over and under the windows, box window grilles, split AC units,
// projecting balconies with MS railings, tarpaulin and tin awnings over shops, mullion fins on
// glass towers, drain pipes, DTH dishes on the roofs (all facing the same satellite, roughly south)
// and cornices on heritage buildings.
//
// city.js records each building it makes (frame, footprint, floors, style, colour, shop); the
// pieces for a building are worked out from where its facade texture puts the windows (the same
// bay and floor grid as meshBuilder's box with snapU) and a hash of its position, so they always
// land on the painted windows and never draw on the city's random sequence. KitField keeps one
// instanced mesh per piece holding the pieces of the buildings nearest the camera, refilled as the
// camera moves. Far away the painted facades are enough.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DETAIL } from './detail.js';

export const KIT = ['chajja', 'sill', 'grille_a', 'grille_b', 'ac', 'balcony', 'railing', 'awning_tarp', 'awning_tin', 'fin', 'pipe', 'dish', 'cornice'];
let kit = null; // { geo: { piece: geometry }, material }

export async function loadKit(url = './models/building-kit.glb') {
  let gltf;
  try { gltf = await new GLTFLoader().loadAsync(url); } catch (e) { console.warn('Building kit not loaded:', e.message); return 0; }
  let map = null;
  try { map = await gltf.parser.getDependency('texture', 0); } catch { /* untextured */ }
  if (map) map.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.82 });
  gltf.scene.updateMatrixWorld(true);
  const geo = {};
  for (const k of KIT) {
    const m = gltf.scene.getObjectByName(k);
    if (!m?.isMesh) { console.warn('Building kit: no', k); return 0; }
    geo[k] = m.geometry.clone().applyMatrix4(m.matrixWorld);
  }
  kit = { geo, material };
  return 1;
}

export const kitLoaded = () => !!kit;

const FLOOR = 3.2;
// Facade textures (textures.js): windows per bay and floor, as fractions of the bay and metres up
// from the floor line.
const PLASTER = { win: [0.227, 0.773], winY: [0.775, 2.225], frame: 0.031 };
const GRILLE_PAINT = [0xf0f0ec, 0x2e2e2e, 0x3a6a4a, 0x2a4a7a, 0x6a3a2a, 0xd8d0b8, 0x4a8a9a];
const TARP = [0x2a5aa8, 0x3a8a4a, 0xd8742a, 0xb83a3a, 0x2a8a9a, 0x3a4aa0];
const TIN = [0xb0b0a8, 0x8a5a3a, 0x6a8aa0, 0xc8b89a, 0x9aa0a0];

function hash(x, z, k) {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

const _c = new THREE.Color();

// The pieces for one building: { piece: Float32Array of [16 matrix floats, r, g, b] per instance }.
// b: { f, minX, maxX, minZ, maxZ, y (facade base), floors, style, tint, shop, shopY, top, ground }.
function generate(b, lite) {
  const out = {};
  const f = b.f || { ox: 0, oz: 0, c: 1, s: 0, ang: 0 };
  const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
  const cx = f.ox + ((b.minX + b.maxX) / 2) * f.c + ((b.minZ + b.maxZ) / 2) * f.s, cz = f.oz - ((b.minX + b.maxX) / 2) * f.s + ((b.minZ + b.maxZ) / 2) * f.c;
  const H = (k) => hash(cx, cz, k);
  // Put a piece: lx, lz in the lot's frame, rot about y on top of the frame's, scale, colour.
  const put = (piece, lx, y, lz, rot, sx, sy, sz, col) => {
    const a = (out[piece] || (out[piece] = []));
    const ang = f.ang + rot, c = Math.cos(ang), s = Math.sin(ang);
    const x = f.ox + lx * f.c + lz * f.s, z = f.oz - lx * f.s + lz * f.c;
    _c.setHex(col);
    a.push(c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, x, y, z, 1, _c.r, _c.g, _c.b);
  };
  // Faces: origin of the face's left end, along (u), out (n), length, rotation.
  const FACES = {
    s: [b.minX, b.maxZ, 1, 0, 0, 1, w, 0],
    n: [b.maxX, b.minZ, -1, 0, 0, -1, w, Math.PI],
    e: [b.maxX, b.maxZ, 0, -1, 1, 0, d, Math.PI / 2],
    w: [b.minX, b.minZ, 0, 1, -1, 0, d, -Math.PI / 2],
  };
  // A piece on a face, at distance a along it, height y, standing off o.
  const onFace = (face, piece, a, y, o, sx, sy, sz, col) => {
    const [ox, oz, ux, uz, nx, nz, , rot] = FACES[face];
    put(piece, ox + ux * a + nx * o, y, oz + uz * a + nz * o, rot, sx, sy, sz, col);
  };
  const wall = b.tint ?? 0xffffff;
  const h = b.floors * FLOOR;

  if (b.style === 'glass') {
    // Mullion fins at every panel column, on all four faces.
    if (b.floors > 0 && !lite) for (const face of ['s', 'n', 'e', 'w']) {
      const L = FACES[face][6], cols = 2 * Math.max(1, Math.round(L / 4));
      for (let j = 1; j < cols; j++) onFace(face, 'fin', (L * j) / cols, b.y, 0.005, 1, h, 0.75, 0xc4ccd2);
    }
  } else if (b.floors > 0) {
    const bays = Math.max(1, Math.round((2 * w) / 7)), bw = w / bays;
    const paint = GRILLE_PAINT[Math.floor(H(1) * GRILLE_PAINT.length)];
    const grille = H(2) < 0.5 ? 'grille_a' : 'grille_b';
    for (let k = 0; k < b.floors; k++) {
      const yb = b.y + k * FLOOR, low = b.ground && k === 0;
      for (let i = 0; i < bays; i++) {
        const a = (i + 0.5) * bw, r = (q) => hash(cx + i * 3.1, cz + k * 7.3, q);
        if (b.style === 'plaster') {
          const ww = (PLASTER.win[1] - PLASTER.win[0]) * bw;
          onFace('s', 'chajja', a, yb + 2.43, 0.005, ww + 0.19 * bw, 1, 1, wall);
          if (!lite) onFace('s', 'sill', a, yb + 0.7, 0.005, ww + 0.12, 1, 1, wall);
          if (!lite && (low ? r(3) < 0.9 : r(3) < 0.4)) onFace('s', grille, a, yb + 0.68, 0.005, ww + 0.2, 1.62, 1, paint);
          if (r(4) < (lite ? 0.15 : 0.25) && !low) onFace('s', 'ac', a + ww / 2 + 0.5, yb + 0.85, 0, 1, 1, 1, 0xffffff);
        } else if (b.style === 'apartment') {
          if (low) continue;
          onFace('s', 'balcony', a, yb + 0.4, 0, bw * 0.8, 1, 1, wall);
          onFace('s', 'railing', a, yb + 0.4, 0, bw * 0.8, 1, 1, paint);
        } else if (b.style === 'heritage') {
          if (!lite) onFace('s', 'sill', a, yb + 0.47, 0.005, bw * 0.47, 1.3, 1.4, wall);
        }
      }
    }
    if (b.style === 'heritage') {
      // A cornice at the top and over the ground floor.
      onFace('s', 'cornice', w / 2, b.top - 0.34, 0, w + 0.1, 1, 1, wall);
      if (b.floors > 1) onFace('s', 'cornice', w / 2, b.y + FLOOR - 0.12, 0, w + 0.1, 0.7, 0.7, wall);
    }
    // A drain pipe down one front corner.
    if (!lite && b.floors >= 2 && H(5) < 0.55) onFace('s', 'pipe', H(6) < 0.5 ? 0.22 : w - 0.22, b.ground ? b.y : b.y - 0.1, 0, 1, b.top - b.y + 0.9, 1, H(7) < 0.6 ? 0x8a8a86 : 0x3a3a3a);
    // DTH dishes on the roof, all facing roughly south.
    if (H(8) < 0.4 && w > 5 && d > 5) {
      const lx = b.minX + 1.2 + H(9) * (w - 2.4), lz = b.maxZ - 1.0 - H(10) * 2;
      put('dish', lx, b.top, lz, -f.ang + (H(11) - 0.5) * 0.3, 1, 1, 1, 0xf2f2ee);
      if (H(12) < 0.4) put('dish', lx + (lx > (b.minX + b.maxX) / 2 ? -1.1 : 1.1), b.top, lz, -f.ang + (H(13) - 0.5) * 0.3, 0.9, 0.9, 0.9, 0xf2f2ee);
    }
  }
  // Shop awnings, end to end along each shop front.
  if (b.shop) {
    const fronts = Math.max(1, Math.round(w / 4)), fw = w / fronts;
    for (let i = 0; i < fronts; i++) {
      if (hash(cx + i * 5.7, cz, 14) > 0.6) continue;
      const tin = hash(cx + i * 5.7, cz, 15) < 0.35;
      const pal = tin ? TIN : TARP, col = pal[Math.floor(hash(cx + i * 5.7, cz, 16) * pal.length)];
      const span = fw - 0.3, ns = Math.max(1, Math.ceil(span / 2.2)), sw = span / ns;
      for (let j = 0; j < ns; j++) onFace('s', tin ? 'awning_tin' : 'awning_tarp', i * fw + 0.15 + (j + 0.5) * sw, b.shopY + 3.5, 0.01, sw + 0.01, 1, 1, col);
    }
  }
  for (const k of Object.keys(out)) out[k] = new Float32Array(out[k]);
  return out;
}

// The buildings, packed 14 floats each (136k buildings in the city: objects would take ~27 MB).
const STYLES = ['plaster', 'apartment', 'heritage', 'glass'];
const N = 14;
export class KitStore {
  constructor() { this.a = new Float32Array(N * 4096); this.n = 0; }
  // f: the lot's frame (or null); lot: its footprint in the frame; y: facade base; shopY: shop base.
  push(f, lot, y, floors, style, tint, shop, shopY, top) {
    const st = STYLES.indexOf(style);
    if (st < 0) return;
    if ((this.n + 1) * N > this.a.length) { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; }
    const o = this.n++ * N, a = this.a;
    a[o] = f ? f.ox : 0; a[o + 1] = f ? f.oz : 0; a[o + 2] = f ? f.ang : 0;
    a[o + 3] = lot.minX; a[o + 4] = lot.maxX; a[o + 5] = lot.minZ; a[o + 6] = lot.maxZ;
    a[o + 7] = y; a[o + 8] = floors; a[o + 9] = st; a[o + 10] = tint; a[o + 11] = shop ? 1 : 0; a[o + 12] = shopY; a[o + 13] = top;
  }
  // Drop the unused end of the array once the city is built.
  trim() { if (this.a.length > this.n * N) this.a = this.a.slice(0, this.n * N); }
  get(i) {
    const o = i * N, a = this.a, ang = a[o + 2];
    return { f: { ox: a[o], oz: a[o + 1], c: Math.cos(ang), s: Math.sin(ang), ang }, minX: a[o + 3], maxX: a[o + 4], minZ: a[o + 5], maxZ: a[o + 6],
      y: a[o + 7], floors: a[o + 8], style: STYLES[a[o + 9]], tint: a[o + 10], shop: a[o + 11] > 0, shopY: a[o + 12], top: a[o + 13], ground: !(a[o + 11] > 0) };
  }
  // Centre (world) and radius of building i.
  centre(i) {
    const o = i * N, a = this.a, c = Math.cos(a[o + 2]), s = Math.sin(a[o + 2]);
    const mx = (a[o + 3] + a[o + 4]) / 2, mz = (a[o + 5] + a[o + 6]) / 2;
    return [a[o] + mx * c + mz * s, a[o + 1] - mx * s + mz * c, Math.hypot(a[o + 4] - a[o + 3], a[o + 6] - a[o + 5]) / 2];
  }
}

const CELL = 64;
const CAP = { chajja: 5000, sill: 5000, grille_a: 2500, grille_b: 2500, ac: 1500, balcony: 3500, railing: 3500, awning_tarp: 900, awning_tin: 600, fin: 6000, pipe: 500, dish: 700, cornice: 300 };
const SHADOWS = new Set(['chajja', 'ac', 'balcony', 'railing', 'awning_tarp', 'awning_tin', 'fin', 'grille_a', 'grille_b', 'dish']);

export class KitField {
  // store: the KitStore city.js fills.
  constructor(scene, store) {
    this.on = !!kit && !DETAIL.min && store?.n > 0;
    if (!this.on) return;
    this.lite = DETAIL.lite;
    this.R = this.lite ? 70 : 140;
    this.store = store;
    store.trim();
    // Centres and radii, and the buildings in each cell.
    this.cr = new Float32Array(store.n * 3);
    const cells = new Map();
    for (let i = 0; i < store.n; i++) {
      const [x, z, r] = store.centre(i);
      this.cr[i * 3] = x; this.cr[i * 3 + 1] = z; this.cr[i * 3 + 2] = r;
      const key = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
      let l = cells.get(key);
      if (!l) cells.set(key, (l = []));
      l.push(i);
    }
    this.cells = new Map();
    for (const [key, l] of cells) this.cells.set(key, Int32Array.from(l));
    this.meshes = {};
    for (const k of KIT) {
      const cap = Math.round(CAP[k] * (this.lite ? 0.45 : 1));
      const m = new THREE.InstancedMesh(kit.geo[k], kit.material, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, _c.setRGB(1, 1, 1));
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0; m.visible = false;
      m.castShadow = !this.lite && SHADOWS.has(k);
      m.receiveShadow = true;
      m.frustumCulled = false; // (instances move round the camera)
      m.name = 'kit_' + k;
      scene.add(m);
      this.meshes[k] = m;
    }
    this.cache = new Map();
    this.last = [Infinity, Infinity];
  }

  update(camera) {
    if (!this.on || !camera) return;
    const cx = camera.position.x, cz = camera.position.z, R = this.R;
    if (Math.hypot(cx - this.last[0], cz - this.last[1]) < 6) return;
    this.last = [cx, cz];
    const near = [];
    const c0 = Math.floor((cx - R) / CELL), c1 = Math.floor((cx + R) / CELL), r0 = Math.floor((cz - R) / CELL), r1 = Math.floor((cz + R) / CELL);
    for (let i = c0; i <= c1; i++) for (let j = r0; j <= r1; j++) {
      const l = this.cells.get(i + ',' + j);
      if (!l) continue;
      for (const k of l) {
        const dd = Math.hypot(this.cr[k * 3] - cx, this.cr[k * 3 + 1] - cz) - this.cr[k * 3 + 2];
        if (dd < R) near.push([dd, k]);
      }
    }
    near.sort((a, b) => a[0] - b[0]);
    for (const m of Object.values(this.meshes)) m.count = 0;
    const keep = new Map();
    for (const [, k] of near) {
      let g = this.cache.get(k);
      if (!g) g = generate(this.store.get(k), this.lite);
      keep.set(k, g);
      for (const piece in g) {
        const m = this.meshes[piece], src = g[piece], n = src.length / 19;
        const room = Math.min(n, m.instanceMatrix.count - m.count);
        const M = m.instanceMatrix.array, C = m.instanceColor.array;
        for (let q = 0; q < room; q++) {
          const o = q * 19, j = m.count + q;
          M.set(src.subarray(o, o + 16), j * 16);
          C[j * 3] = src[o + 16]; C[j * 3 + 1] = src[o + 17]; C[j * 3 + 2] = src[o + 18];
        }
        m.count += room;
      }
    }
    this.cache = keep;
    for (const m of Object.values(this.meshes)) {
      m.visible = m.count > 0;
      if (!m.count) continue;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, m.count * 16); m.instanceMatrix.needsUpdate = true;
      m.instanceColor.clearUpdateRanges(); m.instanceColor.addUpdateRange(0, m.count * 3); m.instanceColor.needsUpdate = true;
    }
  }

  // Instances drawn now, per piece (for tests).
  stats() {
    const s = {};
    if (this.on) for (const [k, m] of Object.entries(this.meshes)) s[k] = m.count;
    return s;
  }
}
