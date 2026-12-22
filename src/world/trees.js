// Trees grown in Blender (tools/models/build_trees.py, public/models/trees.glb): eight Bengaluru
// species (rain tree, gulmohar, pink trumpet, coconut palm, ashoka, banyan, eucalyptus, jacaranda),
// each ONE mesh (wood and leaves) in three versions, all drawn with one material over the atlas
// textures.js paints (treeAtlas).
//
// The city lays the trees out (city.js); which species stands where is picked here from where the
// tree is (an avenue, a park, a farm, a lake shore, a front yard) and a hash of its position, so it
// never draws on the city's random sequence and the layout stays the same.
//
// Drawing: chunks of the city away from the camera draw their trees with static instanced meshes,
// one per species per 320 m chunk, using the cheapest `_far` version. The chunks the camera is near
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
    if (!chunks.has(key)) chunks.set(key, { minX: cx * CHUNK, minZ: cz * CHUNK, cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK, list: [], meshes: [], active: false });
    chunks.get(key).list.push(i);
  });

  // Static: per chunk, one instanced mesh per species with the far version.
  const color = new THREE.Color();
  for (const ch of chunks.values()) {
    const by = SPECIES.map(() => []);
    for (const i of ch.list) by[spi[i]].push(i);
    by.forEach((list, k) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo[SPECIES[k]][2], mat, list.length);
      list.forEach((i, j) => {
        im.instanceMatrix.array.set(mats.subarray(i * 16, i * 16 + 16), j * 16);
        im.setColorAt(j, color.fromArray(cols, i * 3));
      });
      im.computeBoundingSphere();
      im.castShadow = false; im.receiveShadow = true;
      group.add(im);
      ch.meshes.push(im);
    });
  }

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
  const refill = (cx, cz) => {
    for (const row of dyn) for (const im of row) im.count = 0;
    for (const ch of chunks.values()) {
      const dx = Math.max(0, ch.minX - cx, cx - ch.minX - CHUNK), dz = Math.max(0, ch.minZ - cz, cz - ch.minZ - CHUNK);
      ch.active = Math.hypot(dx, dz) < MID;
      const far = Math.hypot(ch.cx - cx, ch.cz - cz) > FOG;
      for (const im of ch.meshes) im.visible = !ch.active && !far;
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
    const { x, z } = camera.position;
    if (Math.hypot(x - last.x, z - last.y) < 4) return;
    last.set(x, z);
    refill(x, z);
  };
}
