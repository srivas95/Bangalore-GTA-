// Wheel and mirror parts modelled in Blender (tools/models/build_vehicle_parts.py), for the game's
// own vehicles (vehicleModels.js). Loaded once at start-up; without them the vehicles keep their
// primitive wheels. Parts are in the game frame with the wheel axle along x and the outer face
// towards +x; mirrored() gives the copy for the -x side.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DETAIL } from '../world/detail.js';

const parts = new Map(); // name -> non-indexed BufferGeometry (position, normal, color)
const cache = new Map();
// The tyres' bead radius (fraction of the tyre radius) as modelled.
const BEAD = { tyre: 0.62, tyre_moto: 0.7 };

export const partsLoaded = () => parts.size > 0;

export async function loadVehicleParts(url = './models/vehicle-parts.glb') {
  let gltf;
  try { gltf = await new GLTFLoader().loadAsync(url); } catch (e) { console.warn('Vehicle parts not loaded:', e.message); return 0; }
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const out = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'color']) {
      const a = g.attributes[k];
      if (!a) continue;
      // Plain floats (the exporter may store colours as normalised integers).
      const arr = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) arr[i * a.itemSize + c] = a.getComponent(i, c);
      out.setAttribute(k, new THREE.BufferAttribute(arr, a.itemSize));
    }
    out.userData.tint = !!out.attributes.color;
    parts.set(o.name, out);
  });
  return parts.size;
}

// A part by name, the phone version ("_lo") on lite detail if there is one.
export function part(name, mirror = false) {
  const lo = DETAIL.lite && parts.has(name + '_lo') ? name + '_lo' : name;
  const g = parts.get(lo);
  if (!g) return null;
  return mirror ? mirrored(lo, g) : g;
}

// Copy reflected in x (for the -x side), with the triangles turned back to face outwards.
function mirrored(key, g) {
  const k = key + '|m';
  let m = cache.get(k);
  if (m) return m;
  m = g.clone();
  const p = m.attributes.position.array, n = m.attributes.normal.array;
  for (let i = 0; i < p.length; i += 3) { p[i] = -p[i]; n[i] = -n[i]; }
  for (const a of Object.values(m.attributes)) {
    const s = a.itemSize, arr = a.array;
    for (let t = 0; t < a.count; t += 3) {
      for (let c = 0; c < s; c++) {
        const i1 = (t + 1) * s + c, i2 = (t + 2) * s + c;
        const tmp = arr[i1]; arr[i1] = arr[i2]; arr[i2] = tmp;
      }
    }
  }
  m.userData.tint = g.userData.tint;
  cache.set(k, m);
  return m;
}

// The tyre with its bead moved to `bead` (the rim's radius as a fraction of the tyre's), so one
// model fits every rim size. The sidewall stretches; its normals are corrected to match.
export function tyre(kind, bead, mirror = false) {
  const base = part(kind);
  if (!base) return null;
  const key = `${kind}|${DETAIL.lite ? 'lo' : ''}|${bead.toFixed(3)}`;
  let g = cache.get(key);
  if (!g) {
    g = base.clone();
    const r0 = BEAD[kind], b = (1 - bead) / (1 - r0);
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      const y = p[i + 1], z = p[i + 2], rho = Math.hypot(y, z) || 1;
      const rho2 = bead + (rho - r0) * b;
      p[i + 1] = (y / rho) * rho2; p[i + 2] = (z / rho) * rho2;
      // Normal in (axial, radial) terms, scaled by the inverse-transpose of the stretch.
      const nr = (n[i + 1] * y + n[i + 2] * z) / rho, nx = n[i] * b;
      const len = Math.hypot(nx, nr) || 1;
      n[i] = nx / len; n[i + 1] = (nr / len) * (y / rho); n[i + 2] = (nr / len) * (z / rho);
    }
    g.userData.tint = base.userData.tint;
    cache.set(key, g);
  }
  return mirror ? mirrored(key, g) : g;
}
