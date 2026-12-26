// People: one skinned mesh per person (a single draw call) on a 13-bone skeleton, posed by the
// functions below. The bodies and clothes are modelled in Blender (tools/models/build_people.py,
// public/models/people.glb): each person is put together from pieces (body, hair, saree, shoes...)
// whose faces are tagged with colour regions, and coloured by a small palette of their own, so a
// handful of shared geometries dress the whole city. Up close a person is drawn in full detail,
// further away from the cheaper _lod pieces. If the models fail to load, people are built from
// primitives as before (createProceduralHuman).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBuilder, buildSkinned } from '../world/meshBuilder.js';
import { put } from '../world/landmarks.js';
import { coarse } from '../world/simplify.js';

const baseUpdateMatrixWorld = THREE.Object3D.prototype.updateMatrixWorld;
function skipWhenHidden(force) { if (this.visible) baseUpdateMatrixWorld.call(this, force); }

const SKIN = [0x8d5524, 0xa8693c, 0xc68642, 0x7a4a2a, 0xb5784a, 0x9c6236, 0x6b4226, 0xd09a6a];
const SHIRTS = [0xffffff, 0x2e5e9e, 0x9e2e2e, 0x5a8a4a, 0xe8c070, 0x7a5aa0, 0x404040, 0xd0d8e8, 0xf0a060, 0x4aa0b0, 0x2a2a2a, 0xc04a7a];
const PANTS = [0x2a3040, 0x3a3a3a, 0x5a4a3a, 0x1f2a4a, 0x8a8070, 0x2a2a2a, 0x4a5a7a];
const SAREES = [0xc0182a, 0xe8a020, 0x1a7a4a, 0x8a1a7a, 0x2a4ac0, 0xf06a9a, 0xe05a1a, 0x0a8a8a, 0x6a1a2a, 0xd0b020];

// Albedo scaled to 0.84 so white shirts and kurtas don't blow out in the midday sun.
export const humanMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, color: new THREE.Color(0.84, 0.84, 0.84) });

const G = {
  rbox: new RoundedBoxGeometry(1, 1, 1, 1, 0.25),
  box: new THREE.BoxGeometry(1, 1, 1),
  limb: new THREE.CylinderGeometry(1, 0.85, 1, 8),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 8),
  head: new THREE.SphereGeometry(1, 12, 9),
  cap: new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.55),
  cone: new THREE.CylinderGeometry(1, 1.4, 1, 12, 1, true),
  sphere: new THREE.SphereGeometry(1, 6, 4),
};

// Bone indices.
export const B = { root: 0, hips: 1, spine: 2, chest: 3, neck: 4, shL: 5, elL: 6, shR: 7, elR: 8, thL: 9, knL: 10, thR: 11, knR: 12 };
const HIP_Y = 0.92;

const MALE_REST = [[0, 0, 0], [0, HIP_Y, 0], [0, 0.16, 0], [0, 0.24, 0], [0, 0.18, 0], [0.2, 0.14, 0], [0, -0.29, 0],
  [-0.2, 0.14, 0], [0, -0.29, 0], [0.095, 0, 0], [0, -0.45, 0], [-0.095, 0, 0], [0, -0.45, 0]];

// rest: each bone's offset from its parent, in B order.
function makeBones(rest = MALE_REST) {
  const bones = rest.map(([x, y, z]) => { const b = new THREE.Bone(); b.position.set(x, y, z); return b; });
  bones[B.hips].userData.y0 = rest[B.hips][1];
  const [root, hips, spine, chest, neck, shL, elL, shR, elR, thL, knL, thR, knR] = bones;
  root.add(hips); hips.add(spine, thL, thR); spine.add(chest); chest.add(neck, shL, shR);
  shL.add(elL); shR.add(elR); thL.add(knL); thR.add(knR);
  return bones;
}

const pick = (a, r) => a[Math.floor(r() * a.length)];

// ---------------------------------------------------------------- Blender people

const people = { M: null, F: null, regions: null };
const BONE_NAMES = Object.keys(B);
const LOD_NEAR = 14; // metres from the camera where people switch to their cheaper pieces
const LOD_FAR = [[30, 0.01], [65, 0.025]]; // from here, the triangles that matter to within so many metres

export async function loadPeople(url = './models/people.glb') {
  let gltf;
  try { gltf = await new GLTFLoader().loadAsync(url); } catch (e) { console.warn('People not loaded:', e.message); return 0; }
  let meta;
  try { meta = JSON.parse(gltf.scene.userData.people); } catch { console.warn('People: no metadata'); return 0; }
  gltf.scene.updateMatrixWorld(true);
  let n = 0;
  for (const key of ['M', 'F']) {
    const rig = gltf.scene.getObjectByName(`${key}_rig`);
    if (!rig) return 0;
    const rest = BONE_NAMES.map((name) => { const o = rig.getObjectByName(name); return o ? o.position.toArray() : [0, 0, 0]; });
    const pieces = {};
    rig.traverse((o) => {
      if (!o.isSkinnedMesh || !o.name.startsWith(key + '_')) return;
      pieces[o.name.slice(2)] = pieceGeometry(o);
      n++;
    });
    people[key] = { rest, pieces, cache: new Map() };
  }
  people.regions = Object.fromEntries(meta.regions.map((r, i) => [r, i]));
  return n;
}

// The glTF mesh's attributes, renamed and retyped so every piece merges with every other: joints
// in B order, and the colour region and shade (TEXCOORD_0) as `rs`.
function pieceGeometry(mesh) {
  const src = mesh.geometry;
  const map = mesh.skeleton.bones.map((b) => B[b.name] ?? 0);
  const si = src.attributes.skinIndex, sw = src.attributes.skinWeight, uv = src.attributes.uv;
  const n = src.attributes.position.count;
  const idx = new Uint8Array(n * 4), wts = new Float32Array(n * 4), rs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) { idx[i * 4 + k] = map[si.getComponent(i, k)]; wts[i * 4 + k] = sw.getComponent(i, k); }
    rs[i * 2] = uv.getX(i); rs[i * 2 + 1] = uv.getY(i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(src.attributes.position.array.slice(), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(src.attributes.normal.array.slice(), 3));
  g.setAttribute('rs', new THREE.BufferAttribute(rs, 2));
  g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(idx, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(wts, 4));
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index.array), 1));
  return g;
}

const noop = () => {};
// One shared geometry per body, detail and set of pieces (people with the same clothes differ only
// in colour). Never disposed: vehicles and the pedestrian pool dispose what they drop, and these
// are shared.
function assembled(key, list, lod) {
  const P = people[key];
  const id = (lod ? 'lo:' : 'hi:') + list.join(',');
  let e = P.cache.get(id);
  if (!e) {
    const geos = list.map((name) => (lod && P.pieces[name + '_lod']) || P.pieces[name]).filter(Boolean);
    const geometry = mergeGeometries(geos, false);
    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere.clone();
    sphere.radius += 0.6; // limbs swing outside the bind pose
    geometry.dispose = noop;
    e = { geometry, sphere };
    if (lod) e.far = LOD_FAR.map(([, err]) => { const g = coarse(geometry, err); g.dispose = noop; return g; });
    P.cache.set(id, e);
  }
  return e;
}

// MeshStandardMaterial whose colour comes from the person's palette, picked per vertex by region.
// All people share one shader program; each has its own small palette.
function personMaterial(pal) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, color: new THREE.Color(0.84, 0.84, 0.84) });
  m.onBeforeCompile = (s) => {
    s.uniforms.uPal = { value: pal };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec2 rs;\nuniform vec3 uPal[${pal.length / 3}];`)
      .replace('#include <color_vertex>', 'vColor = vec4( uPal[ int( rs.x ) ] * rs.y, 1.0 );');
  };
  m.customProgramCacheKey = () => 'person' + pal.length;
  return m;
}

const lin = (hex) => new THREE.Color(hex); // THREE.Color(hex) is already converted to linear

// opts: outfit ('shirt'|'kurta'|'saree'|'lungi'|'office'|'police'|'churidar'|'tshirt'), female, skin, top,
// bottom, helmet (true|colour), bag (colour), lathi (bool), shoes, bangles (false to leave off).
export function createHuman(opts = {}, r = Math.random) {
  if (!people.M) return createProceduralHuman(opts, r);
  const outfit = opts.outfit || pick(['shirt', 'shirt', 'tshirt', 'kurta', 'saree', 'saree', 'churidar', 'lungi', 'office', 'office'], r);
  const female = opts.female ?? (outfit === 'saree' || outfit === 'churidar' || (['tshirt', 'office'].includes(outfit) && r() < 0.35));
  const skin = opts.skin ?? pick(SKIN, r);
  let top = opts.top ?? pick(SHIRTS, r);
  let bottom = opts.bottom ?? pick(PANTS, r);
  if (outfit === 'police') { top = 0xb59a62; bottom = 0xb59a62; }
  if (outfit === 'office') { top = opts.top ?? pick([0xffffff, 0xd0d8e8, 0xb0c8e8, 0xf0e0e8], r); bottom = opts.bottom ?? pick([0x2a2a2a, 0x2a3040], r); }
  if (outfit === 'lungi') bottom = pick([0xffffff, 0x2a6a4a, 0x3a4aa0, 0xa03a3a, 0xf0e8d0], r);
  if (outfit === 'kurta') { top = pick([0xffffff, 0xf0e0c0, 0x9ab8d8, 0xe8a0a0, 0x7a9a5a], r); bottom = 0xf4f0e8; }
  const saree = outfit === 'saree' ? pick(SAREES, r) : null;
  if (outfit === 'churidar') { top = pick(SAREES, r); bottom = pick([0xf4f0e8, 0x2a2a2a, 0xe8c070], r); }
  const blouse = saree ? pick([0xd8a020, 0x2a2a6a, 0x8a1a1a, saree], r) : top;
  const shoes = opts.shoes ?? (outfit === 'police' ? 0x1a1208 : pick([0x2a2018, 0x111111, 0x6a4a2a, 0xe8e8e8], r));
  const hair = r() < 0.12 && !female ? 0x8a8a88 : 0x15100c;
  const helmet = opts.helmet ? (opts.helmet === true ? pick([0x111111, 0xc0182a, 0xf0f0f0, 0x2a4ac0, 0xe8c020], r) : opts.helmet) : null;

  const key = female ? 'F' : 'M';
  const list = ['body'];
  const c = { skin, top: blouse, bottom, hair, shoe: shoes, garment: top, trim: top, cap: 0x2a2a6a, band: 0x1a1a4a, bag: opts.bag ?? 0x333333 };
  let longSleeves = false, shortCuffs = false, bareLegs = false, bareWaist = false;
  // Hair and face.
  if (female) {
    list.push('hair_long');
    if (r() < 0.6) { list.push('plait'); if (r() < 0.6) list.push('jasmine'); } else if (!helmet) list.push('bun');
    if (r() < 0.8) list.push('earrings');
    if (r() < (saree ? 0.85 : 0.5)) list.push('bindi');
  } else {
    if (helmet || !(opts.bald ?? (!opts.outfit && r() < 0.04))) list.push('hair_short');
    if (r() < 0.55) list.push('moustache');
    if (r() < 0.15) list.push('beard');
  }
  if (helmet) { list.push('helmet'); c.cap = helmet; c.trim = 0x222222; }
  else if (outfit === 'police') list.push('police_cap');
  // Clothes.
  let footwear = 'shoes';
  switch (outfit) {
    case 'saree':
      list.push('saree', 'pallu');
      c.garment = saree; c.trim = pick([0xe8b030, 0xd4a017, blouse, 0x1a1a1a], r);
      shortCuffs = true; bareLegs = true; bareWaist = true; footwear = 'chappals';
      break;
    case 'churidar':
      list.push('kurta', 'cuffs_long'); c.garment = top; c.trim = pick([0xe8c070, top, 0xf4f0e8], r);
      longSleeves = true; footwear = 'chappals';
      break;
    case 'kurta':
      list.push('kurta', 'cuffs_long'); c.garment = top; c.trim = top; longSleeves = true; footwear = 'chappals';
      break;
    case 'lungi':
      list.push('lungi'); c.garment = bottom; c.trim = pick([0xf0e8d0, 0xa03a3a, 0x2a2a6a, bottom], r);
      shortCuffs = r() < 0.5; bareLegs = true; footwear = 'chappals';
      break;
    case 'office':
      list.push('collar', 'cuffs_long', 'belt', 'trouser_legs'); longSleeves = true;
      if (r() < 0.6) list.push('badge');
      break;
    case 'police':
      list.push('collar', 'belt', 'name_tag', 'trouser_legs'); shortCuffs = true;
      break;
    case 'tshirt':
      list.push('trouser_legs');
      break;
    default: // shirt
      list.push('collar', 'trouser_legs');
      longSleeves = r() < 0.4; shortCuffs = !longSleeves;
      if (longSleeves) list.push('cuffs_long');
      footwear = r() < 0.6 ? 'shoes' : 'chappals';
  }
  if (shortCuffs) list.push('cuffs_short');
  list.push(opts.shoes !== undefined ? 'shoes' : footwear);
  if (opts.bag) list.push('bag');
  if (opts.lathi) list.push('lathi');
  if (female && opts.bangles !== false && (saree || outfit === 'churidar' || r() < 0.3)) list.push('bangles');

  // Palette.
  const R = people.regions;
  const pal = new Float32Array(Object.keys(R).length * 3);
  const set = (name, hex) => { const i = R[name]; if (i === undefined) return; const k = lin(hex); pal[i * 3] = k.r; pal[i * 3 + 1] = k.g; pal[i * 3 + 2] = k.b; };
  const legs = bareLegs ? skin : bottom;
  for (const [name, hex] of [['head', skin], ['neck', skin], ['hand', skin], ['foot', skin], ['chest', blouse],
    ['waist', bareWaist ? skin : blouse], ['pelvis', outfit === 'kurta' || outfit === 'churidar' ? top : bottom],
    ['arm_hi', blouse], ['arm_lo', longSleeves ? blouse : skin], ['forearm', longSleeves ? blouse : skin],
    ['thigh', legs], ['shin', legs], ['brow', hair], ['hair', hair], ['shoe', shoes], ['sole', 0x2a2420],
    ['garment', c.garment], ['trim', c.trim], ['collar', blouse], ['cap', c.cap], ['cap_band', c.band],
    ['visor', 0x111111], ['bag', c.bag], ['strap', 0x222222], ['metal', 0xd4a017], ['leather', 0x3a2414],
    ['wood', 0x8a5a2a], ['white', 0xf4f4ee], ['navy', 0x2a2a6a], ['bindi', 0x9a0a1a], ['eye_white', 0xe8e4dc],
    ['iris', 0x1a1008]]) set(name, hex);
  { const k = lin(skin); const i = R.lip * 3; pal[i] = k.r * 0.72; pal[i + 1] = k.g * 0.48; pal[i + 2] = k.b * 0.48; }

  // Mesh: full detail near the camera, the cheaper pieces further away, one skeleton for both.
  list.sort();
  const hiE = assembled(key, list, false), loE = assembled(key, list, true);
  const bones = makeBones(people[key].rest);
  const skel = new THREE.Skeleton(bones);
  const mat = personMaterial(pal);
  const hi = new THREE.SkinnedMesh(hiE.geometry, mat);
  hi.add(bones[0]);
  hi.updateMatrixWorld(true);
  hi.bind(skel);
  const lo = new THREE.SkinnedMesh(loE.geometry, mat);
  lo.bind(skel, hi.bindMatrix);
  const group = new THREE.Group();
  group.add(bones[0]); // not under `hi`: hidden with it at a distance, a weapon in the hand would vanish
  const far = loE.far.map((g) => { const m = new THREE.SkinnedMesh(g, mat); m.bind(skel, hi.bindMatrix); return m; });
  for (const [m, e] of [[hi, hiE], [lo, loE], ...far.map((m) => [m, loE])]) { m.boundingSphere = e.sphere; m.castShadow = false; m.receiveShadow = false; }
  // Every level sits exactly where the first one does, so its matrices are worked out once.
  for (const m of [lo, ...far]) { m.matrixWorld = hi.matrixWorld; m.bindMatrixInverse = hi.bindMatrixInverse; m.updateMatrixWorld = noop; }
  const lod = new THREE.LOD();
  lod.addLevel(hi, 0);
  lod.addLevel(lo, LOD_NEAR, 0.1);
  far.forEach((m, k) => lod.addLevel(m, LOD_FAR[k][0], 0.05));
  group.add(lod);
  group.userData.blob = { w: 1.2, l: 1.2 };
  group.updateMatrixWorld = skipWhenHidden;
  const bn = {};
  for (const [k, i] of Object.entries(B)) bn[k] = bones[i];
  return {
    group, mesh: hi, lodMesh: lo, farMesh: far[1], pal, bones: bn, phase: r() * 6, outfit, female, gait: saree ? 0.6 : 1,
    legs: [bn.thL, bn.thR], arms: [bn.shL, bn.shR], torso: hi,
  };
}

// Free what belongs to one person (the shared geometry stays).
export function disposeHuman(h) {
  h.mesh.skeleton?.dispose();
  if (h.lodMesh) h.mesh.material.dispose();
  else h.mesh.geometry.dispose(); // the primitive people: their own mesh, one material for all
}

// Someone sitting still, seen from afar, as plain triangles: their far mesh in its present pose, in
// the frame of `root` (their vehicle), coloured per vertex. Appended to `out`; see Vehicle.setLod().
export function bakeHuman(h, root, out) {
  if (!h.farMesh) return false;
  const g = h.farMesh.geometry, { position, normal, skinIndex, skinWeight, rs } = g.attributes, I = g.index;
  h.group.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), sk = h.farMesh.skeleton;
  const ms = sk.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(inv, b.matrixWorld).multiply(sk.boneInverses[i]).multiply(h.farMesh.bindMatrix));
  const at = new Map(), p = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3();
  for (let t = 0; t < I.count; t++) {
    const i = I.getX(t);
    let k = at.get(i);
    if (k === undefined) {
      at.set(i, (k = out.pos.length / 3));
      p.set(0, 0, 0); n.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        const w = skinWeight.getComponent(i, j);
        if (!w) continue;
        const m = ms[skinIndex.getComponent(i, j)];
        p.addScaledVector(q.fromBufferAttribute(position, i).applyMatrix4(m), w);
        n.addScaledVector(q.fromBufferAttribute(normal, i).transformDirection(m), w);
      }
      n.normalize();
      out.pos.push(p.x, p.y, p.z); out.nor.push(n.x, n.y, n.z);
      // (Same albedo and roughness as personMaterial.)
      const c = Math.floor(rs.getX(i)) * 3, s = rs.getY(i) * 0.84; // (regions are stored as n + 0.5)
      out.col.push(h.pal[c] * s, h.pal[c + 1] * s, h.pal[c + 2] * s);
      out.pbr.push(0.82, 0, 0);
    }
    out.idx.push(k);
  }
  return true;
}

// ---------------------------------------------------------------- primitives (fallback)

export function createProceduralHuman(opts = {}, r = Math.random) {
  const outfit = opts.outfit || pick(['shirt', 'shirt', 'tshirt', 'kurta', 'saree', 'saree', 'churidar', 'lungi', 'office', 'office'], r);
  const female = opts.female ?? (outfit === 'saree' || outfit === 'churidar' || (['tshirt', 'office'].includes(outfit) && r() < 0.35));
  const skin = opts.skin ?? pick(SKIN, r);
  let top = opts.top ?? pick(SHIRTS, r);
  let bottom = opts.bottom ?? pick(PANTS, r);
  if (outfit === 'police') { top = 0xb59a62; bottom = 0xb59a62; }
  if (outfit === 'office') { top = opts.top ?? pick([0xffffff, 0xd0d8e8, 0xb0c8e8, 0xf0e0e8], r); bottom = opts.bottom ?? pick([0x2a2a2a, 0x2a3040], r); }
  if (outfit === 'lungi') bottom = pick([0xffffff, 0x2a6a4a, 0x3a4aa0, 0xa03a3a, 0xf0e8d0], r);
  if (outfit === 'kurta') { top = pick([0xffffff, 0xf0e0c0, 0x9ab8d8, 0xe8a0a0, 0x7a9a5a], r); bottom = 0xf4f0e8; }
  const saree = outfit === 'saree' ? pick(SAREES, r) : null;
  if (outfit === 'churidar') { top = pick(SAREES, r); bottom = pick([0xf4f0e8, 0x2a2a2a, 0xe8c070], r); }
  const blouse = saree ? pick([0xd8a020, 0x2a2a6a, 0x8a1a1a, saree], r) : top;
  const shoes = opts.shoes ?? (outfit === 'police' ? 0x1a1208 : pick([0x2a2018, 0x111111, 0x6a4a2a, 0xe8e8e8], r));
  const hair = r() < 0.12 && !female ? 0x8a8a88 : 0x15100c;

  const b = new MeshBuilder({ skin: true });
  const at = (bone, geo, x, y, z, color, sx, sy, sz, rx = 0, rz = 0, ry = 0) => { b.bone = bone; put(b, geo, x, y, z, color, ry, sx, sy, sz, rx, rz); };

  // Pelvis, abdomen, chest.
  at(B.hips, G.rbox, 0, 0.9, 0, saree ? saree : bottom, 0.33, 0.2, 0.2);
  if (outfit === 'police') at(B.hips, G.box, 0, 0.99, 0, 0x3a2414, 0.35, 0.05, 0.215);
  at(B.spine, G.rbox, 0, 1.1, 0, blouse, 0.32, 0.26, 0.19);
  at(B.chest, G.rbox, 0, 1.34, 0, blouse, female ? 0.35 : 0.39, 0.3, female ? 0.22 : 0.21);
  if (outfit === 'office' && r() < 0.6) at(B.chest, G.box, 0.06, 1.3, 0.112, 0xf0f0f0, 0.05, 0.07, 0.01); // ID badge
  if (outfit === 'police') at(B.chest, G.box, -0.08, 1.38, 0.11, 0x2a2a6a, 0.06, 0.02, 0.01); // name tag
  // Neck and head.
  at(B.neck, G.cyl, 0, 1.53, 0, skin, 0.05, 0.08, 0.05);
  at(B.neck, G.head, 0, 1.64, 0.005, skin, 0.1, 0.12, 0.11);
  at(B.neck, G.box, 0, 1.625, 0.105, skin, 0.022, 0.04, 0.03); // nose
  for (const s of [-1, 1]) at(B.neck, G.sphere, s * 0.037, 1.66, 0.095, 0x1a1410, 0.014, 0.012, 0.01);
  if (!female && r() < 0.55) at(B.neck, G.box, 0, 1.597, 0.104, hair, 0.065, 0.014, 0.012); // moustache
  if (!female && r() < 0.15) at(B.neck, G.cap, 0, 1.6, 0.02, hair, 0.105, 0.07, 0.11, Math.PI); // beard
  if (opts.helmet) at(B.neck, G.cap, 0, 1.655, 0, opts.helmet === true ? pick([0x111111, 0xc0182a, 0xf0f0f0, 0x2a4ac0, 0xe8c020], r) : opts.helmet, 0.145, 0.15, 0.155);
  else if (outfit === 'police') { at(B.neck, G.cap, 0, 1.7, 0, 0x2a2a6a, 0.13, 0.06, 0.135, -0.1); at(B.neck, G.cap, 0, 1.665, -0.005, hair, 0.115, 0.08, 0.115); }
  else {
    at(B.neck, G.cap, 0, 1.665, -0.01, hair, 0.113, female ? 0.12 : 0.09, 0.118);
    if (female) {
      if (r() < 0.6) { // long plait down the back, often with jasmine
        at(B.neck, G.cyl, 0, 1.4, -0.11, hair, 0.035, 0.42, 0.03, 0.12);
        if (r() < 0.6) for (let k = 0; k < 5; k++) at(B.neck, G.sphere, (k % 2 ? 0.03 : -0.03), 1.6 - k * 0.025, -0.12, 0xfafaf0, 0.02, 0.02, 0.02);
      } else at(B.neck, G.head, 0, 1.67, -0.12, hair, 0.06, 0.055, 0.05); // bun
    }
  }
  // Clothing pieces bound to the hips.
  if (saree) {
    at(B.hips, G.cone, 0, 0.5, 0, saree, 0.19, 0.9, 0.19);
    at(B.chest, G.box, 0.02, 1.27, 0.115, saree, 0.13, 0.56, 0.02, 0, 0.55); // pallu over the shoulder
    at(B.chest, G.box, 0.12, 1.25, -0.11, saree, 0.13, 0.5, 0.02, 0, 0.2);
  }
  if (outfit === 'kurta' || outfit === 'churidar') at(B.hips, G.cone, 0, 0.74, 0, top, 0.18, 0.34, 0.15);
  if (outfit === 'lungi') at(B.hips, G.cone, 0, 0.55, 0, bottom, 0.185, 0.72, 0.14);
  if (opts.bag) { at(B.chest, G.rbox, 0, 1.25, -0.26, opts.bag, 0.42, 0.42, 0.28); at(B.chest, G.box, 0, 1.25, -0.115, 0x222222, 0.36, 0.05, 0.02); }

  // Arms.
  const sleeveLong = ['kurta', 'office', 'police', 'churidar'].includes(outfit) || (outfit === 'shirt' && r() < 0.4);
  for (const s of [-1, 1]) {
    const sh = s > 0 ? B.shL : B.shR, el = s > 0 ? B.elL : B.elR;
    const x = s * 0.2;
    at(sh, G.limb, x, 1.32, 0, sleeveLong || outfit !== 'saree' ? blouse : skin, 0.05, 0.29, 0.05);
    if (outfit === 'saree' || outfit === 'tshirt') at(sh, G.limb, x, 1.28, 0, skin, 0.042, 0.2, 0.042);
    at(el, G.limb, x, 1.045, 0, sleeveLong ? blouse : skin, 0.042, 0.25, 0.042);
    if (sleeveLong) at(el, G.limb, x, 0.94, 0, skin, 0.038, 0.06, 0.038);
    at(el, G.head, x, 0.885, 0.01, skin, 0.042, 0.055, 0.03); // hand
    if (s > 0 && opts.bangles !== false && female) at(el, G.cyl, x, 0.94, 0, 0xd4a017, 0.046, 0.02, 0.046);
  }
  if (opts.lathi) at(B.elR, G.cyl, -0.2, 0.86, 0.32, 0x8a5a2a, 0.018, 0.95, 0.018, Math.PI / 2 - 0.3);
  // Legs.
  const legColor = outfit === 'lungi' ? skin : saree ? saree : bottom;
  for (const s of [-1, 1]) {
    const th = s > 0 ? B.thL : B.thR, kn = s > 0 ? B.knL : B.knR;
    const x = s * 0.095;
    at(th, G.limb, x, 0.695, 0, legColor, saree ? 0.06 : 0.072, 0.45, saree ? 0.06 : 0.075);
    at(kn, G.limb, x, 0.26, 0, outfit === 'lungi' || saree ? skin : legColor, 0.055, 0.42, 0.058);
    at(kn, G.rbox, x, 0.04, 0.045, shoes, 0.1, 0.07, 0.25);
  }

  const bones = makeBones();
  const mesh = buildSkinned(b, humanMaterial, bones, { castShadow: false });
  mesh.receiveShadow = false;
  const group = new THREE.Group();
  group.add(mesh);
  group.userData.blob = { w: 1.2, l: 1.2 };
  group.updateMatrixWorld = skipWhenHidden;
  const bn = {};
  for (const [k, i] of Object.entries(B)) bn[k] = bones[i];
  return {
    group, mesh, bones: bn, phase: r() * 6, outfit, female, gait: saree ? 0.6 : 1,
    // Back-compat handles used by older code paths.
    legs: [bn.thL, bn.thR], arms: [bn.shL, bn.shR], torso: mesh,
  };
}

function reset(h) {
  const b = h.bones;
  for (const k in b) b[k].rotation.set(0, 0, 0);
  b.hips.position.y = b.hips.userData.y0;
}

export function animateWalk(h, dt, speed) {
  reset(h);
  const b = h.bones;
  const run = speed > 3.2;
  h.phase += dt * (run ? 4 + speed * 1.2 : 2.4 + speed * 2.2);
  const amp = Math.min(1, speed / 1.6) * (run ? 0.85 : 0.5) * h.gait;
  const s = Math.sin(h.phase), c = Math.cos(h.phase);
  b.thL.rotation.x = -s * amp;
  b.thR.rotation.x = s * amp;
  b.knL.rotation.x = Math.max(0, c) * amp * (run ? 1.8 : 1.2);
  b.knR.rotation.x = Math.max(0, -c) * amp * (run ? 1.8 : 1.2);
  b.shL.rotation.x = s * amp * 0.9;
  b.shR.rotation.x = -s * amp * 0.9;
  b.elL.rotation.x = b.elR.rotation.x = run ? -1.3 : -0.25;
  b.shL.rotation.z = 0.06; b.shR.rotation.z = -0.06;
  b.spine.rotation.x = run ? 0.18 : 0.03;
  b.chest.rotation.y = s * 0.12 * amp;
  b.hips.position.y = b.hips.userData.y0 + Math.abs(c) * (run ? 0.06 : 0.025);
}

export function poseIdle(h, t) {
  reset(h);
  const b = h.bones, br = Math.sin(t * 1.6 + h.phase);
  b.shL.rotation.z = 0.08 + br * 0.015; b.shR.rotation.z = -0.08 - br * 0.015;
  b.elL.rotation.x = b.elR.rotation.x = -0.15;
  b.chest.rotation.x = br * 0.015;
  b.neck.rotation.y = Math.sin(t * 0.3 + h.phase) * 0.3;
}

// Waiting at a signal: arms folded or hands on hips, shifting weight, looking at traffic.
export function poseWait(h, t, impatient = 0) {
  reset(h);
  const b = h.bones;
  if ((h.phase * 10 | 0) % 2) { // arms folded
    b.shL.rotation.x = b.shR.rotation.x = -0.55;
    b.shL.rotation.z = -0.35; b.shR.rotation.z = 0.35;
    b.elL.rotation.x = b.elR.rotation.x = -1.7;
  } else { // hands on hips
    b.shL.rotation.z = 0.55; b.shR.rotation.z = -0.55;
    b.elL.rotation.x = b.elR.rotation.x = -1.2;
    b.elL.rotation.z = -0.9; b.elR.rotation.z = 0.9;
  }
  const sway = Math.sin(t * 0.8 + h.phase);
  b.hips.rotation.z = sway * 0.04;
  b.neck.rotation.y = Math.sin(t * (0.5 + impatient) + h.phase * 3) * (0.5 + impatient * 0.3);
  if (impatient > 0.5) { b.thL.rotation.x = -0.25 * Math.max(0, Math.sin(t * 6)); } // tapping, ready to dash
}

export function poseSit(h) {
  reset(h);
  const b = h.bones;
  b.hips.position.y = HIP_Y; // seats are placed for this hip height, whoever sits on them
  b.thL.rotation.x = b.thR.rotation.x = -1.45;
  b.knL.rotation.x = b.knR.rotation.x = 1.4;
  b.thL.rotation.z = 0.08; b.thR.rotation.z = -0.08;
  b.shL.rotation.x = b.shR.rotation.x = -0.85;
  b.elL.rotation.x = b.elR.rotation.x = -0.45;
  b.shL.rotation.z = -0.1; b.shR.rotation.z = 0.1;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOut = (v) => 1 - (1 - clamp01(v)) ** 3;
const easeInOut = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };
// 0 → 1 over [a, b] with an ease, used to sequence the phases of a move.
const seg = (k, a, b, ease = easeInOut) => ease((k - a) / (b - a));

// Boxer's guard and stance (lead with the left), the base every strike starts and ends in.
function guard(b, side = 1, crouch = 1) {
  b.shL.rotation.x = b.shR.rotation.x = -0.95;
  b.elL.rotation.x = b.elR.rotation.x = -2.0;
  b.shL.rotation.z = -0.15; b.shR.rotation.z = 0.15;
  b.thL.rotation.x = -0.32 * crouch; b.knL.rotation.x = 0.4 * crouch;
  b.thR.rotation.x = 0.22 * crouch; b.knR.rotation.x = 0.3 * crouch;
  b.hips.rotation.y = 0.25 * side * crouch;
  b.chest.rotation.y = -0.15 * side * crouch;
  b.hips.position.y = b.hips.userData.y0 - 0.05 * crouch;
}

// k: 0..1 progress of a punch with the given hand (+1 left, -1 right).
// Wind-up, a snapped strike with the hips and shoulders turning through, a beat, then back to guard.
export function posePunch(h, k, side = -1) {
  reset(h);
  const b = h.bones;
  guard(b);
  const wind = seg(k, 0, 0.18) * (1 - seg(k, 0.18, 0.3));
  const ext = seg(k, 0.18, 0.32, easeOut) * (1 - seg(k, 0.5, 1));
  const [sh, el] = side < 0 ? [b.shR, b.elR] : [b.shL, b.elL];
  sh.rotation.x = -0.95 + wind * 0.35 - ext * 0.7;
  el.rotation.x = -2.0 - wind * 0.3 + ext * 1.95;
  sh.rotation.z = side * (-0.15 + 0.25 * ext);
  // Turn into it: chest and hips rotate towards the punching side, weight onto the front foot.
  b.chest.rotation.y = side * (0.25 * wind - 0.55 * ext);
  b.hips.rotation.y = 0.25 + side * (0.1 * wind - 0.3 * ext);
  b.spine.rotation.x = 0.12 * ext;
  b.thL.rotation.x = -0.32 - 0.15 * ext; b.knL.rotation.x = 0.4 + 0.15 * ext;
  b.thR.rotation.x = 0.22 + 0.15 * ext;
  b.neck.rotation.y = -side * 0.2 * ext;
}

// Chamber the knee, snap the leg out, retract and put it down; arms counterbalance.
export function poseKick(h, k) {
  reset(h);
  const b = h.bones;
  guard(b, 1, 1 - seg(k, 0, 0.2));
  const chamber = seg(k, 0, 0.22) * (1 - seg(k, 0.75, 1));
  const ext = seg(k, 0.22, 0.38, easeOut) * (1 - seg(k, 0.5, 0.72));
  b.thR.rotation.x = -1.35 * chamber - 0.25 * ext;
  b.knR.rotation.x = 1.9 * chamber * (1 - ext) + 0.05;
  b.thL.rotation.x = 0.05; b.knL.rotation.x = 0.25 * chamber;
  b.spine.rotation.x = -0.35 * ext - 0.08 * chamber;
  b.hips.rotation.y = -0.2 * ext;
  b.hips.position.y = b.hips.userData.y0 - 0.03 * chamber;
  b.shL.rotation.x = -0.95 + 0.6 * ext; b.shR.rotation.x = -0.95 + 0.9 * ext;
  b.shL.rotation.z = -0.15 + 0.7 * ext; b.shR.rotation.z = 0.15 - 0.9 * ext;
  b.elL.rotation.x = b.elR.rotation.x = -2.0 + 1.1 * ext;
}

// Taking a hit: k 0..1 over the stagger. Snaps back, then sags and recovers.
export function poseStagger(h, k) {
  reset(h);
  const b = h.bones;
  const hit = seg(k, 0, 0.15, easeOut) * (1 - seg(k, 0.35, 1));
  b.spine.rotation.x = -0.45 * hit;
  b.neck.rotation.x = -0.5 * hit;
  b.chest.rotation.y = 0.35 * hit;
  // Arms flung out and back.
  b.shL.rotation.x = 0.35 * hit; b.shR.rotation.x = -0.3 * hit;
  b.shL.rotation.z = 1.0 * hit; b.shR.rotation.z = -1.2 * hit;
  b.elL.rotation.x = b.elR.rotation.x = -0.8 * hit;
  b.thL.rotation.x = 0.25 * hit; b.knL.rotation.x = 0.35 * hit;
  b.thR.rotation.x = -0.35 * hit; b.knR.rotation.x = 0.5 * hit;
  b.hips.position.y = b.hips.userData.y0 - 0.08 * hit;
}

// Getting into a car through the driver's door: reach for the handle, duck, slide onto the seat.
export function poseEnterCar(h, k) {
  reset(h);
  const b = h.bones;
  const reach = seg(k, 0, 0.3) * (1 - seg(k, 0.45, 0.6));
  const duck = seg(k, 0.3, 0.75);
  b.shR.rotation.x = -1.1 * reach; b.elR.rotation.x = -0.4 * reach;
  b.spine.rotation.x = 0.55 * duck; b.neck.rotation.x = 0.25 * duck;
  b.thL.rotation.x = b.thR.rotation.x = -1.2 * duck;
  b.knL.rotation.x = b.knR.rotation.x = 1.3 * duck;
  b.hips.position.y = b.hips.userData.y0 - 0.35 * duck;
  b.shL.rotation.x = -0.5 * duck; b.elL.rotation.x = -0.6 * duck;
}

// Throwing a leg over a scooter or bike (from its left), then settling onto the seat.
export function poseMount(h, k) {
  reset(h);
  const b = h.bones;
  const lift = seg(k, 0, 0.45) * (1 - seg(k, 0.55, 0.8));
  const sit = seg(k, 0.5, 1);
  b.thR.rotation.x = -0.9 * lift - 1.45 * sit;
  b.thR.rotation.z = -0.9 * lift - 0.08 * sit;
  b.knR.rotation.x = 1.1 * lift + 1.4 * sit;
  b.thL.rotation.x = -1.45 * sit; b.knL.rotation.x = 1.4 * sit; b.thL.rotation.z = 0.08 * sit;
  b.spine.rotation.x = 0.25 * lift;
  b.shL.rotation.x = b.shR.rotation.x = -0.5 * lift - 0.85 * sit;
  b.elL.rotation.x = b.elR.rotation.x = -0.45 * sit;
  b.hips.position.y = b.hips.userData.y0 + (HIP_Y - b.hips.userData.y0) * sit - 0.05 * lift;
}

// A Bengaluru constable's lathi swing (raised overhead, brought down).
export function poseLathi(h, k) {
  reset(h);
  const b = h.bones;
  const down = k < 0.4 ? 0 : Math.min(1, (k - 0.4) / 0.3);
  b.shR.rotation.x = -2.6 + down * 2.0;
  b.elR.rotation.x = -0.6 + down * 0.4;
  b.shL.rotation.x = -0.4; b.elL.rotation.x = -0.8;
  b.chest.rotation.y = 0.3 - down * 0.5;
  b.thL.rotation.x = -0.3; b.knL.rotation.x = 0.3;
}

export function poseFight(h, t) {
  reset(h);
  const b = h.bones, bob = Math.sin(t * 7 + h.phase) * 0.03;
  guard(b);
  // Bounce on the balls of the feet, hands circling a little.
  b.hips.position.y += bob;
  b.shL.rotation.x += Math.sin(t * 3.5 + h.phase) * 0.06;
  b.shR.rotation.x += Math.sin(t * 3.5 + h.phase + 1.7) * 0.06;
  b.chest.rotation.y += Math.sin(t * 2 + h.phase) * 0.05;
}

export function poseDown(h) {
  reset(h);
  const b = h.bones;
  b.shL.rotation.z = 1.3; b.shR.rotation.z = -1.1;
  b.elL.rotation.x = -0.4;
  b.thL.rotation.x = -0.3; b.knL.rotation.x = 0.6; b.thR.rotation.z = -0.15;
}

// Flagging down an auto: arm out towards the road, hand patting the air.
export function poseHail(h, t) {
  reset(h);
  const b = h.bones;
  b.shR.rotation.x = -1.2 + Math.sin(t * 7 + h.phase) * 0.2;
  b.shR.rotation.z = -0.2;
  b.elR.rotation.x = -0.15;
  b.shL.rotation.z = 0.08; b.elL.rotation.x = -0.15;
  b.neck.rotation.y = Math.sin(t * 0.7 + h.phase) * 0.25;
}

export function poseHandsUp(h, t) {
  reset(h);
  const b = h.bones;
  b.shL.rotation.z = 2.6; b.shR.rotation.z = -2.6;
  b.elL.rotation.z = -0.3; b.elR.rotation.z = 0.3;
  b.neck.rotation.x = Math.sin(t * 3) * 0.05;
}

// Pointing a pistol: right arm straight out at the target, left hand cupping the grip.
// pitch: radians above (+) or below (-) horizontal.
export function poseAim(h, pitch = 0, recoil = 0) {
  reset(h);
  const b = h.bones;
  b.shR.rotation.x = -Math.PI / 2 - pitch - recoil * 0.25;
  b.elR.rotation.x = -0.05 - recoil * 0.3;
  b.shL.rotation.x = -Math.PI / 2 - pitch + 0.15;
  b.shL.rotation.z = -0.55;
  b.elL.rotation.x = -0.35;
  b.elL.rotation.z = 0.5;
  b.chest.rotation.y = 0.2;
  b.thL.rotation.x = -0.15; b.thR.rotation.x = 0.1;
}

// A flat, two-handed swing (bat, chain, sickle): wind up behind the right shoulder, sweep across.
export function poseSwing(h, k) {
  reset(h);
  const b = h.bones;
  const wind = k < 0.35 ? k / 0.35 : 1;
  const sweep = k < 0.35 ? 0 : Math.min(1, (k - 0.35) / 0.3);
  b.shR.rotation.x = -1.3 - 0.4 * wind + sweep * 0.3;
  b.shR.rotation.z = 0.9 * wind - sweep * 1.6;
  b.elR.rotation.x = -1.0 + sweep * 0.8;
  b.shL.rotation.x = -1.2; b.elL.rotation.x = -1.2; b.shL.rotation.z = -0.3 - sweep * 0.5;
  b.chest.rotation.y = 0.7 * wind - sweep * 1.4;
  b.thL.rotation.x = -0.35; b.knL.rotation.x = 0.35; b.thR.rotation.x = 0.2;
}
