// Cheaper versions of a mesh: identical corners shared (same picture, a fraction of the vertex
// work), and an index that skips detail too small to see from afar. The far version draws the same
// vertices, so anything done to them (dents, scorching, a respray) shows in both.
import * as THREE from 'three';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

let ready = false;
// Wait for this before building anything that uses coarseIndex().
export const simplifierLoad = MeshoptSimplifier.supported
  ? MeshoptSimplifier.ready.then(() => { ready = true; }).catch((e) => console.warn('No mesh simplifier:', e.message)) : Promise.resolve();

// Each attribute as raw 32-bit words (floats) or plain numbers (bytes, shorts), for exact comparison.
const words = (a) => (a.array instanceof Float32Array ? new Uint32Array(a.array.buffer, a.array.byteOffset, a.array.length) : a.array);

let table = new Int32Array(1 << 12);
// Group vertices with equal keys: `keys` holds `n` rows of `w` integers. Returns each row's group
// leader (its first row).
function group(keys, n, w) {
  let size = 1 << 12;
  while (size < n * 2) size <<= 1;
  if (table.length < size) table = new Int32Array(size);
  const T = table, mask = size - 1, lead = new Uint32Array(n);
  T.fill(-1, 0, size);
  for (let i = 0; i < n; i++) {
    let h = 0x811c9dc5;
    for (let k = i * w, e = k + w; k < e; k++) h = Math.imul(h ^ keys[k], 0x01000193) ^ (h >>> 15);
    let s = (h ^ (h >>> 13)) & mask;
    for (;;) {
      const j = T[s];
      if (j < 0) { T[s] = i; lead[i] = i; break; }
      let same = true;
      for (let k = 0; k < w; k++) if (keys[j * w + k] !== keys[i * w + k]) { same = false; break; }
      if (same) { lead[i] = j; break; }
      s = (s + 1) & mask;
    }
  }
  return lead;
}

// An un-indexed geometry with identical corners shared. The result looks exactly the same.
export function weld(geo) {
  if (geo.index) return geo;
  const names = Object.keys(geo.attributes), n = geo.attributes.position.count;
  const src = names.map((k) => ({ a: geo.attributes[k], v: words(geo.attributes[k]), s: geo.attributes[k].itemSize }));
  const w = src.reduce((t, x) => t + x.s, 0), keys = new Uint32Array(n * w);
  for (let i = 0, o = 0; i < n; i++) for (const { v, s } of src) for (let k = 0; k < s; k++) keys[o++] = v[i * s + k];
  const lead = group(keys, n, w), to = new Uint32Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) to[i] = lead[i] === i ? m++ : to[lead[i]];
  const out = new THREE.BufferGeometry();
  names.forEach((name, q) => {
    const { a, s } = src[q], arr = new a.array.constructor(m * s);
    for (let i = 0; i < n; i++) if (lead[i] === i) for (let k = 0; k < s; k++) arr[to[i] * s + k] = a.array[i * s + k];
    out.setAttribute(name, new THREE.BufferAttribute(arr, s, a.normalized));
  });
  out.setIndex(new THREE.BufferAttribute(m < 65536 ? Uint16Array.from(to) : to, 1));
  out.boundingSphere = geo.boundingSphere?.clone() ?? null;
  out.boundingBox = geo.boundingBox?.clone() ?? null;
  return out;
}

// What counts as part of a surface's look, and how much: [attribute, components, weight]. A jump of
// 1 / weight in one is as bad as the surface being out by `err`. (rs: a person's colour region.)
const LOOK = [['normal', 3, 0.5], ['color', 3, 2], ['pbr', 3, 0.5], ['uv', 2, 8], ['rs', 1, 40]];

// An index into geo's vertices with every triangle that isn't needed to keep the surface within
// `err` metres of the real one, and its colours where they are, left out. `skip`: an attribute that
// doesn't show. (Without WebAssembly: all of them.)
export function coarseIndex(geo, err, skip) {
  const P = geo.attributes.position, n = P.count;
  const all = geo.index ? Uint32Array.from(geo.index.array) : Uint32Array.from({ length: n }, (_, i) => i);
  let out = all;
  if (ready) {
    const look = LOOK.filter(([k]) => geo.attributes[k] && k !== skip), weights = look.flatMap(([, s, w]) => Array(s).fill(w * err));
    const pos = new Float32Array(n * 3), att = new Float32Array(n * weights.length);
    for (let i = 0, o = 0; i < n; i++) {
      pos[i * 3] = P.getX(i); pos[i * 3 + 1] = P.getY(i); pos[i * 3 + 2] = P.getZ(i);
      for (const [k, s] of look) for (let c = 0; c < s; c++) att[o++] = geo.attributes[k].getComponent(i, c);
    }
    // Permissive lets hard edges and colour boundaries move too, but only by as much as anything
    // else; Prune drops tiny parts.
    [out] = MeshoptSimplifier.simplifyWithAttributes(all, pos, 3, att, weights.length, weights, null, 0, err, ['ErrorAbsolute', 'Prune', 'Permissive']);
  }
  return new THREE.BufferAttribute(n < 65536 ? Uint16Array.from(out) : out, 1);
}

// `geo` drawn with fewer triangles (see coarseIndex): shares its vertex data.
export function coarse(geo, err, index = coarseIndex(geo, err)) {
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
  g.setIndex(index);
  g.boundingSphere = geo.boundingSphere;
  g.boundingBox = geo.boundingBox;
  return g;
}
