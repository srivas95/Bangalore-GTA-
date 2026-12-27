// Trees grown in Blender (tools/models/build_trees.py, public/models/trees.glb): eight Bengaluru
// species (rain tree, gulmohar, pink trumpet, coconut palm, ashoka, banyan, eucalyptus, jacaranda),
// each ONE mesh (wood and leaves) in three versions, all drawn with one material over the atlas
// textures.js paints (treeAtlas).
//
// The city lays the trees out (city.js); which species stands where is picked here from where the
// tree is (an avenue, a park, a farm, a lake shore, a front yard) and a hash of its position, so it
// never draws on the city's random sequence and the layout stays the same.
//
// Drawing: chunks of the city away from the camera draw their trees as one static mesh per 320 m
// chunk, all species together, baked from the cheapest `_far` versions (a little every frame) just
// before the chunk comes in out of the fog and freed when it's back in it. The chunks the camera is near
// hand their trees to a few dynamic instanced meshes (one per species and version), refilled as the
// camera moves: full detail within NEAR metres, `_lod` out to MID, `_far` beyond.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as T from './textures.js';
import { DETAIL } from './detail.js';

export const SPECIES = ['rain', 'gulmohar', 'tabebuia', 'palm', 'ashoka', 'banyan', 'eucalyptus', 'jacaranda'];

// Per species: base scale in the game, trunk radius at scale 1 (for the collider) and how far the
// ground shading under the canopy reaches at scale 1 (ao.js).
const SPEC = {
  rain: { s: 0.8, trunk: 0.36, shade: 2.8 },
  gulmohar: { s: 0.8, trunk: 0.26, shade: 2.6 },
  tabebuia: { s: 1, trunk: 0.16, shade: 1.8 },
  palm: { s: 1, trunk: 0.2, shade: 1.4 },
  ashoka: { s: 0.9, trunk: 0.14, shade: 1.2 },
  banyan: { s: 0.85, trunk: 0.8, shade: 4.6 },
  eucalyptus: { s: 1, trunk: 0.24, shade: 1.6 },
  jacaranda: { s: 1, trunk: 0.18, shade: 2.0 },
};

// Which species, by where the tree stands (the placement's `k`, else its zone): [species, weight].
const MIX = {
  avenue: [['rain', 66], ['ashoka', 10], ['jacaranda', 9], ['tabebuia', 9], ['palm', 6]],
  park: [['rain', 40], ['banyan', 10], ['jacaranda', 12], ['tabebuia', 10], ['ashoka', 14], ['palm', 6], ['eucalyptus', 8]],
  gov: [['rain', 55], ['ashoka', 20], ['palm', 10], ['jacaranda', 8], ['banyan', 7]],
  rural: [['palm', 40], ['eucalyptus', 30], ['rain', 18], ['banyan', 6], ['tabebuia', 6]],
  lake: [['rain', 45], ['palm', 20], ['eucalyptus', 15], ['banyan', 12], ['jacaranda', 8]],
  yard: [['tabebuia', 30], ['jacaranda', 25], ['ashoka', 25], ['palm', 20]],
  lot: [['rain', 70], ['ashoka', 12], ['palm', 10], ['jacaranda', 8]],
};

let geo = null; // species -> [full, lod, far] geometries

export async function loadTrees(url = './models/trees.glb') {
  let gltf;
  try { gltf = await new GLTFLoader().loadAsync(url); } catch (e) { console.warn('Trees not loaded:', e.message); return 0; }
  gltf.scene.updateMatrixWorld(true);
  const out = {};
  for (const sp of SPECIES) {
    const v = ['', '_lod', '_far'].map((tag) => {
      const m = gltf.scene.getObjectByName(sp + tag);
      if (!m?.isMesh) return null;
      const g = m.geometry;
      g.applyMatrix4(m.matrixWorld);
      // glTF counts v from the top of the image; the atlas is a canvas texture (flipY), counted from
      // the bottom, which is how build_trees.py lays it out.
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
      g.computeBoundingSphere();
      return g;
    });
    if (v.every(Boolean)) out[sp] = v;
  }
  geo = Object.keys(out).length === SPECIES.length ? out : null;
  if (!geo) console.warn('Trees: species missing from', url);
  return geo ? 1 : 0;
}

export const treesLoaded = () => !!geo;

function hash(x, z, k = 0) {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

export function speciesFor(t) {
  if (t.t === 1) return 'gulmohar';
  const mix = MIX[t.t === 2 ? 'yard' : t.k] || MIX.lot;
  let h = hash(t.x, t.z) * mix.reduce((a, [, w]) => a + w, 0);
  for (const [sp, w] of mix) if ((h -= w) < 0) return sp;
  return mix[0][0];
}

function treeMaterial() {
  const m = new THREE.MeshStandardMaterial({
    map: T.treeAtlas(DETAIL.lite ? 128 : 256), vertexColors: true, alphaTest: 0.5, alphaToCoverage: !DETAIL.min,
    side: THREE.DoubleSide, roughness: 0.85,
  });
  // Leaf normals point out of the canopy whichever side of a card faces the camera (three.js would
  // turn them round on back faces, and half the cards would light as if in shade).
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
  };
  m.customProgramCacheKey = () => 'tree';
  return m;
}

const release = function () { this.array = null; }; // the CPU copy, once it's on the GPU

// The trees `list` in one geometry, in world space, each as its species' `_far` version placed by
// its matrix in `mats` and tinted by its colour in `cols`. A generator, so a big chunk (tens of
// milliseconds) can be spread over many frames; its return value is the geometry.
function* bakeFar(list, spi, mats, cols) {
  let nv = 0, ni = 0;
  for (const i of list) { const g = geo[SPECIES[spi[i]]][2]; nv += g.attributes.position.count; ni += g.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Int8Array(nv * 3), uvs = new Float32Array(nv * 2), col = new Uint16Array(nv * 4).fill(65535), idx = new (nv < 65536 ? Uint16Array : Uint32Array)(ni);
  let v = 0, q = 0;
  for (const i of list) {
    const g = geo[SPECIES[spi[i]]][2], { position: P, normal: N, uv: U, color: C } = g.attributes, I = g.index;
    for (let k = 0; k < I.count; k++) idx[q++] = v + I.getX(k);
    // A turn about y and a scale: (c sx, 0, -s sx), (0, sy, 0), (s sx, 0, c sx).
    const m = i * 16, a = mats[m], b = mats[m + 2], sy = mats[m + 5], x0 = mats[m + 12], y0 = mats[m + 13], z0 = mats[m + 14], sx = Math.hypot(a, b);
    for (let k = 0; k < P.count; k++, v++) {
      const x = P.getX(k), z = P.getZ(k), nx = N.getX(k) / sx, ny = N.getY(k) / sy, nz = N.getZ(k) / sx, l = Math.hypot(nx, ny, nz) || 1;
      pos[v * 3] = x0 + a * x - b * z; pos[v * 3 + 1] = y0 + sy * P.getY(k); pos[v * 3 + 2] = z0 + b * x + a * z;
      nor[v * 3] = ((a * nx - b * nz) / sx / l) * 127; nor[v * 3 + 1] = (ny / l) * 127; nor[v * 3 + 2] = ((b * nx + a * nz) / sx / l) * 127;
      uvs[v * 2] = U.getX(k); uvs[v * 2 + 1] = U.getY(k);
      for (let c = 0; c < 3; c++) col[v * 4 + c] = Math.min(65535, C.getComponent(k, c) * cols[i * 3 + c] * 65535);
    }
    yield;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  for (const b of [...Object.values(out.attributes), out.index]) b.onUpload(release);
  return out;
}

// Build the trees into `group`; returns the per-frame update (camera) for city.js.
export function buildTrees(group, trees, colliders, CHUNK) {
  const mat = treeMaterial();
  const NEAR = DETAIL.min ? 0 : DETAIL.lite ? 40 : 80, MID = DETAIL.min ? 90 : DETAIL.lite ? 130 : 200;
  const FOG = 900 + CHUNK * 0.7;
  const n = trees.length;
  const mats = new Float32Array(n * 16), cols = new Float32Array(n * 3), spi = new Uint8Array(n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const count = new Array(SPECIES.length).fill(0);
  const chunks = new Map();
  trees.forEach((t, i) => {
    const sp = speciesFor(t), k = SPECIES.indexOf(sp), spec = SPEC[sp], sc = t.s * spec.s;
    spi[i] = k; count[k]++;
    q.setFromAxisAngle(up, hash(t.x, t.z, 1) * Math.PI * 2);
    m.compose(p.set(t.x, t.y || 0, t.z), q, s.set(sc, sc * (0.92 + 0.16 * hash(t.x, t.z, 2)), sc));
    m.toArray(mats, i * 16);
    // A little variety between trees of a species (the colours are in the mesh).
    const v = 0.88 + 0.22 * hash(t.x, t.z, 3), w = (hash(t.x, t.z, 4) - 0.5) * 0.08;
    cols[i * 3] = v * (1 + w); cols[i * 3 + 1] = v; cols[i * 3 + 2] = v * (1 - w);
    t.shade = spec.shade * spec.s / 2.8; // ao.js: disc of 2.8 m x scale x this
    if (!t.noCollide && t.t !== 2) {
      const d = Math.max(0.5, 2.2 * spec.trunk * sc);
      colliders.addCentered(t.x, t.z, d, d, 6, 'tree');
    }
    const cx = Math.floor(t.x / CHUNK), cz = Math.floor(t.z / CHUNK), key = `${cx},${cz}`;
    if (!chunks.has(key)) chunks.set(key, { minX: cx * CHUNK, minZ: cz * CHUNK, cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK, list: [], mesh: null, bake: null, shown: false, active: false });
    chunks.get(key).list.push(i);
  });

  // Static: per chunk, one mesh with the far version of all its trees. (Its own material: one used
  // on both instanced and plain meshes would switch shader programs back and forth.)
  const color = new THREE.Color();
  const farMat = treeMaterial();
  const baking = new Set(); // chunks with a bake under way (ch.bake), first come first served
  // Go on baking `ch` until it's done or the clock says `until`. True when it's done.
  const bake = (ch, until) => {
    let step;
    do step = ch.bake.next(); while (!step.done && performance.now() < until);
    if (!step.done) return false;
    ch.mesh = new THREE.Mesh(step.value, farMat);
    ch.mesh.castShadow = false; ch.mesh.receiveShadow = true;
    ch.mesh.matrixAutoUpdate = false;
    ch.mesh.visible = ch.shown;
    group.add(ch.mesh);
    ch.bake = null; baking.delete(ch);
    return true;
  };

  // Dynamic: per species and version, sized for every tree of the species, filled as needed.
  const dyn = SPECIES.map((sp, k) => [0, 1, 2].map((v) => {
    const im = new THREE.InstancedMesh(geo[sp][v], mat, Math.max(1, count[k]));
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.setColorAt(0, color.setRGB(1, 1, 1));
    im.instanceColor.setUsage(THREE.DynamicDrawUsage);
    im.count = 0; im.visible = false;
    im.frustumCulled = false; // they're all round the camera; refilled too often to keep bounds
    im.castShadow = v < 2; im.receiveShadow = true;
    group.add(im);
    return im;
  }));

  const last = new THREE.Vector2(Infinity, Infinity);
  // jumped: the camera has just been put somewhere else (the start, a respawn), so no head start.
  const refill = (cx, cz, jumped) => {
    for (const row of dyn) for (const im of row) im.count = 0;
    for (const ch of chunks.values()) {
      const dx = Math.max(0, ch.minX - cx, cx - ch.minX - CHUNK), dz = Math.max(0, ch.minZ - cz, cz - ch.minZ - CHUNK);
      ch.active = Math.hypot(dx, dz) < MID;
      const away = Math.hypot(ch.cx - cx, ch.cz - cz);
      ch.shown = !ch.active && away <= FOG;
      if (!ch.mesh && !ch.bake && away < FOG + CHUNK / 2) { ch.bake = bakeFar(ch.list, spi, mats, cols); baking.add(ch); }
      if (ch.bake && jumped && ch.shown) bake(ch, Infinity);
      if (ch.mesh) ch.mesh.visible = ch.shown;
      if (away > FOG + CHUNK) {
        if (ch.mesh) { group.remove(ch.mesh); ch.mesh.geometry.dispose(); ch.mesh = null; }
        ch.bake = null; baking.delete(ch);
      }
      if (!ch.active) continue;
      for (const i of ch.list) {
        const d = Math.hypot(mats[i * 16 + 12] - cx, mats[i * 16 + 14] - cz);
        const im = dyn[spi[i]][d < NEAR ? 0 : d < MID ? 1 : 2];
        const j = im.count++;
        im.instanceMatrix.array.set(mats.subarray(i * 16, i * 16 + 16), j * 16);
        im.instanceColor.array.set(cols.subarray(i * 3, i * 3 + 3), j * 3);
      }
    }
    for (const row of dyn) for (const im of row) {
      im.visible = im.count > 0;
      if (!im.count) continue;
      im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, im.count * 16); im.instanceMatrix.needsUpdate = true;
      im.instanceColor.clearUpdateRanges(); im.instanceColor.addUpdateRange(0, im.count * 3); im.instanceColor.needsUpdate = true;
    }
  };
  return (camera) => {
    if (!camera) return;
    const { x, z } = camera.position, moved = Math.hypot(x - last.x, z - last.y);
    if (moved >= 4) { last.set(x, z); refill(x, z, moved > CHUNK / 2); }
    else if (baking.size) {
      const until = performance.now() + 1;
      for (const ch of baking) if (!bake(ch, until)) break;
    }
  };
}
