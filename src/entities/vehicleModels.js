// Procedural vehicle models. Each vehicle is ONE skinned mesh (wheels are bones) using a
// shared material whose roughness/metalness/glow come from vertex attributes.
// All models face +z. Kerb side (left, India) is +x.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MeshBuilder, buildSkinned, makePbrMaterial } from '../world/meshBuilder.js';
import { put } from '../world/landmarks.js';
import { textTexture } from '../world/textures.js';
import { decalAtlas, decalUV, BUS_LIVERIES, pickBusLivery, KSRTC_LIVERIES } from './liveries.js';
import { CAR_MODELS, TYPE_MODELS, buildCarShell } from './carBodies.js';
import { packTemplates, buildPackModel, PACK_SHARE } from './packVehicles.js';
import { partsLoaded, part, tyre } from './vehicleParts.js';
import { DETAIL } from '../world/detail.js';

// horn: profile key in systems/audio.js. stall: water depth (m) that floods the engine.
export const VEHICLE_TYPES = {
  scooter: { label: 'Scooter', length: 1.85, width: 0.72, wheelbase: 1.25, maxSpeed: 22, accel: 6.5, brake: 12, reverse: 1.5, steer: 0.6, grip: 10, mass: 130, twoWheeler: true, cam: 4.2, horn: 'scooter', engine: 'scooter', seatY: 0.78, stall: 0.35 },
  delivery: { label: 'Delivery Scooter', length: 1.85, width: 0.72, wheelbase: 1.25, maxSpeed: 23, accel: 6.8, brake: 12, reverse: 1.5, steer: 0.6, grip: 10, mass: 135, twoWheeler: true, cam: 4.4, horn: 'scooterHi', engine: 'scooter', seatY: 0.78, stall: 0.35 },
  sportBike: { label: 'Sports Bike', length: 2.05, width: 0.76, wheelbase: 1.38, maxSpeed: 38, accel: 9.5, brake: 14, reverse: 1.5, steer: 0.55, grip: 10.5, mass: 175, twoWheeler: true, cam: 4.6, horn: 'sport', engine: 'sport', seatY: 0.84, stall: 0.45 },
  bike: { label: 'Royal Bullet', length: 2.15, width: 0.8, wheelbase: 1.4, maxSpeed: 31, accel: 7.5, brake: 13, reverse: 1.5, steer: 0.55, grip: 10, mass: 195, twoWheeler: true, cam: 4.6, horn: 'bike', engine: 'bike', seatY: 0.8, stall: 0.45 },
  auto: { label: 'Auto Rickshaw', length: 2.65, width: 1.35, wheelbase: 1.9, maxSpeed: 15.5, accel: 3.8, brake: 9, reverse: 3, steer: 0.65, grip: 8, mass: 350, cam: 5.2, horn: 'auto', engine: 'auto', seatY: 0.92, stall: 0.45 },
  goodsAuto: { label: 'Goods Auto', length: 3.1, width: 1.45, wheelbase: 2.0, maxSpeed: 13, accel: 3, brake: 9, reverse: 3, steer: 0.6, grip: 8, mass: 520, cam: 5.8, horn: 'autoLow', engine: 'auto', seatY: 0.95, stall: 0.5 },
  hatch: { label: 'Hatchback', length: 3.8, width: 1.7, wheelbase: 2.4, maxSpeed: 40, accel: 7, brake: 14, reverse: 6, steer: 0.55, grip: 9, mass: 1000, cam: 6.5, horn: 'car', engine: 'car', stall: 0.55 },
  sedan: { label: 'Sedan', length: 4.4, width: 1.75, wheelbase: 2.65, maxSpeed: 44, accel: 7.5, brake: 14, reverse: 6, steer: 0.52, grip: 9, mass: 1200, cam: 6.8, horn: 'car2', engine: 'car', stall: 0.55 },
  taxi: { label: 'City Cab', length: 4.3, width: 1.72, wheelbase: 2.6, maxSpeed: 42, accel: 7.5, brake: 14, reverse: 6, steer: 0.52, grip: 9, mass: 1150, cam: 6.8, horn: 'carHi', engine: 'car', stall: 0.55 },
  suv: { label: 'SUV', length: 4.6, width: 1.86, wheelbase: 2.75, maxSpeed: 45, accel: 8, brake: 14, reverse: 6, steer: 0.5, grip: 8.5, mass: 1800, cam: 7.2, horn: 'suv', engine: 'car', stall: 0.8 },
  hoysala: { label: 'Hoysala (Ertiga)', length: 4.4, width: 1.73, wheelbase: 2.74, maxSpeed: 45, accel: 8.5, brake: 15, reverse: 6, steer: 0.55, grip: 9.5, mass: 1250, cam: 7, horn: 'police', engine: 'car', stall: 0.6, police: true },
  tempo: { label: 'Tempo Traveller', length: 5.6, width: 2.0, wheelbase: 3.35, maxSpeed: 26, accel: 4, brake: 10, reverse: 4, steer: 0.5, grip: 8, mass: 2800, cam: 9, horn: 'tempo', engine: 'car', stall: 0.8 },
  miniTruck: { label: 'Mini Truck', length: 3.8, width: 1.5, wheelbase: 2.1, maxSpeed: 20, accel: 4, brake: 10, reverse: 4, steer: 0.55, grip: 8, mass: 1300, cam: 7, horn: 'ace', engine: 'car', stall: 0.6 },
  lorry: { label: 'Lorry', length: 8.6, width: 2.5, wheelbase: 4.8, maxSpeed: 18, accel: 2, brake: 7, reverse: 3, steer: 0.5, grip: 7, mass: 9000, cam: 13, horn: 'lorry', engine: 'bus', stall: 1.1 },
  tanker: { label: 'Water Tanker', length: 8.0, width: 2.5, wheelbase: 4.6, maxSpeed: 17, accel: 2, brake: 7, reverse: 3, steer: 0.5, grip: 7, mass: 10000, cam: 13, horn: 'air', engine: 'bus', stall: 1.1 },
  bus: { label: 'BMTC Bus', length: 11.5, width: 2.55, wheelbase: 6.2, maxSpeed: 20, accel: 2.2, brake: 7, reverse: 3, steer: 0.55, grip: 7, mass: 11000, cam: 15, horn: 'bus', engine: 'bus', stall: 1.2 },
  schoolBus: { label: 'School Bus', length: 9.5, width: 2.4, wheelbase: 5.0, maxSpeed: 19, accel: 2.4, brake: 8, reverse: 3, steer: 0.55, grip: 7, mass: 7500, cam: 13, horn: 'schoolBus', engine: 'bus', stall: 1.0 },
  van: { label: 'Van', length: 3.675, width: 1.475, wheelbase: 2.35, maxSpeed: 34, accel: 6, brake: 13, reverse: 5, steer: 0.55, grip: 8.5, mass: 940, cam: 6.6, horn: 'carHi', engine: 'car', stall: 0.5 },
  // siren: a light bar and siren like the Hoysala's, without being police.
  ambulance: { label: '108 Ambulance', length: 5.45, width: 1.95, wheelbase: 3.35, maxSpeed: 32, accel: 4.8, brake: 11, reverse: 4, steer: 0.5, grip: 8.2, mass: 2900, cam: 9, horn: 'tempo', engine: 'car', stall: 0.8, siren: true },
  ksrtc: { label: 'KSRTC Bus', length: 12.0, width: 2.6, wheelbase: 6.0, maxSpeed: 24, accel: 2.3, brake: 7, reverse: 3, steer: 0.5, grip: 7, mass: 13500, cam: 16, horn: 'air', engine: 'bus', stall: 1.2 },
  // From the traffic-cars pack (packVehicles.js); procedural stand-ins if it isn't loaded.
  luxury: { label: 'Luxury Sedan', length: 5.0, width: 1.95, wheelbase: 3.0, maxSpeed: 52, accel: 9, brake: 15, reverse: 6, steer: 0.52, grip: 9.5, mass: 1800, cam: 7.2, horn: 'car2', engine: 'car', stall: 0.55 },
  cityBus: { label: 'Private Bus', length: 8.6, width: 2.6, wheelbase: 4.6, maxSpeed: 22, accel: 2.6, brake: 8, reverse: 3, steer: 0.55, grip: 7, mass: 8000, cam: 13, horn: 'bus', engine: 'bus', stall: 1.1 },
  fireTruck: { label: 'Fire Engine', length: 7.0, width: 2.5, wheelbase: 4.0, maxSpeed: 25, accel: 2.8, brake: 8, reverse: 3, steer: 0.5, grip: 7.5, mass: 9000, cam: 12, horn: 'air', engine: 'bus', stall: 1.1, siren: true },
  policeVan: { label: 'Police Van', length: 4.1, width: 2.0, wheelbase: 2.6, maxSpeed: 38, accel: 6, brake: 13, reverse: 5, steer: 0.52, grip: 8.5, mass: 2100, cam: 7.5, horn: 'police', engine: 'car', stall: 0.7, siren: true },
  evMini: { label: 'Electric Microcar', length: 2.9, width: 1.6, wheelbase: 2.0, maxSpeed: 28, accel: 7, brake: 13, reverse: 5, steer: 0.6, grip: 8.8, mass: 900, cam: 6, horn: 'carHi', engine: 'ev', stall: 0.45 },
  evCar: { label: 'Electric Car', length: 4.1, width: 2.0, wheelbase: 2.6, maxSpeed: 42, accel: 8.5, brake: 14, reverse: 6, steer: 0.54, grip: 9, mass: 1500, cam: 7, horn: 'carHi', engine: 'ev', stall: 0.5 },
  garbage: { label: 'BBMP Garbage Truck', length: 6.2, width: 2.2, wheelbase: 3.4, maxSpeed: 17, accel: 2.4, brake: 8, reverse: 3, steer: 0.55, grip: 7.5, mass: 7500, cam: 11, horn: 'lorry', engine: 'bus', stall: 1.0 },
};

// Per-vertex [roughness, metalness, emissive].
const P = {
  paint: [0.3, 0.5, 0], matte: [0.85, 0.05, 0], plastic: [0.55, 0, 0], glass: [0.04, 0.95, 0],
  chrome: [0.18, 1, 0], rubber: [0.92, 0, 0], head: [0.2, 0, 1.2], tail: [0.3, 0, 0.7], cloth: [0.95, 0, 0],
  shade: [0.8, 0.2, 0], disc: [0.38, 0.9, 0],
};

// Wheel rims from vehicle-parts.glb: finish of the metal face, the bead (rim size as a fraction of
// the tyre; otherwise the wheel's hub option), two-wheeler tyre, brake caliper.
const RIMS = {
  alloy5: { pbr: [0.3, 0.85, 0], caliper: true },
  alloy10: { pbr: [0.3, 0.85, 0], caliper: true },
  offroad: { pbr: [0.5, 0.5, 0], caliper: true },
  steel: { pbr: [0.42, 0.4, 0] },
  truck: { pbr: [0.5, 0.45, 0] },
  auto: { pbr: [0.55, 0.35, 0] },
  cast: { pbr: [0.35, 0.7, 0], moto: true, bead: 0.6 },
  wire: { pbr: [0.2, 1, 0], moto: true, bead: 0.72 },
};

export const vehicleMaterial = makePbrMaterial({ envMapIntensity: 1.15 });
// The same finish for vehicles drawn as plain meshes, far away (Vehicle.setLod): a material used
// on both skinned and plain meshes would switch shader programs back and forth all frame.
export const farVehicleMaterial = makePbrMaterial({ envMapIntensity: 1.15 });

const G = {
  box: new THREE.BoxGeometry(1, 1, 1),
  rbox: new RoundedBoxGeometry(1, 1, 1, 2, 0.12),
  rboxS: new RoundedBoxGeometry(1, 1, 1, 2, 0.3),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 12),
  cyl6: new THREE.CylinderGeometry(1, 1, 1, 6),
  sphere: new THREE.SphereGeometry(1, 10, 6),
};

// Builder wrapper: tracks bones, PBR preset and adds decals.
class VB {
  constructor() {
    this.b = new MeshBuilder({ pbr: true, skin: true });
    const root = new THREE.Bone();
    this.bones = [root];
    this.wheels = [];
    this.decals = new MeshBuilder();
  }
  add(geo, pbr, color, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0, ry = 0, bone = 0) {
    this.b.pbr = pbr; this.b.bone = bone;
    put(this.b, geo, x, y, z, color, ry, sx, sy, sz, rx, rz);
  }
  // Wheel with tyre and hub. steer: front wheel on a steering bone. extra(boneIndex) adds parts that steer with it.
  // opts: rim (a RIMS style), hubColor, hub (the rim's size as a fraction of the tyre's).
  wheel(x, y, z, r, w, steer, opts = {}) {
    let parent = this.bones[0], steerIdx = -1;
    if (steer) {
      const s = new THREE.Bone(); s.position.set(x, y, z);
      parent.add(s); this.bones.push(s); steerIdx = this.bones.length - 1; parent = s;
    }
    const spin = new THREE.Bone();
    if (steer) spin.position.set(0, 0, 0); else spin.position.set(x, y, z);
    parent.add(spin); this.bones.push(spin);
    const spinIdx = this.bones.length - 1;
    this.wheels.push({ steerIdx, spinIdx, r });
    const rim = partsLoaded() && RIMS[opts.rim || 'truck'];
    if (rim) {
      // Blender parts (vehicleParts.js): the outer face looks away from the vehicle's centre line.
      const style = opts.rim || 'truck', m = x < 0;
      const bead = rim.bead || opts.hub || 0.58, R = r * bead;
      this.add(tyre(rim.moto ? 'tyre_moto' : 'tyre', bead, m), P.rubber, 0x1c1c1c, x, y, z, w, r, r, 0, 0, 0, spinIdx);
      this.add(part(`${style}_metal`, m), rim.pbr, opts.hubColor ?? 0xb0b4b8, x, y, z, w, R, R, 0, 0, 0, spinIdx);
      const dark = part(`${style}_dark`, m), disc = part(`${style}_disc`, m);
      if (dark) this.add(dark, P.shade, 0x2c2c2e, x, y, z, w, R, R, 0, 0, 0, spinIdx);
      // Phones get no brake discs or calipers (vehicle-parts.glb has no light versions of them).
      if (disc && !DETAIL.lite) this.add(disc, P.disc, 0x8c8e92, x, y, z, w, R, R, 0, 0, 0, spinIdx);
      // The caliper stays put while the wheel spins (it steers with a front wheel).
      if (rim.caliper && !DETAIL.lite) this.add(part('caliper', m), P.plastic, 0x3c3e42, x, y, z, w, R, R, 0, 0, 0, steerIdx >= 0 ? steerIdx : 0);
      return steerIdx;
    }
    const tg = new THREE.CylinderGeometry(r, r, w, 16); tg.rotateZ(Math.PI / 2);
    this.add(tg, P.rubber, 0x161616, x, y, z, 1, 1, 1, 0, 0, 0, spinIdx);
    const hub = new THREE.CylinderGeometry(r * (opts.hub || 0.58), r * (opts.hub || 0.58), w + 0.02, 10); hub.rotateZ(Math.PI / 2);
    this.add(hub, P.chrome, opts.hubColor ?? 0xb0b4b8, x, y, z, 1, 1, 1, 0, 0, 0, spinIdx);
    // Spokes make rotation visible.
    for (let k = 0; k < 4; k++) this.add(G.box, P.matte, 0x3a3a3a, x, y, z, w + 0.03, r * 1.05, 0.03, (k / 4) * Math.PI, 0, 0, spinIdx);
    return steerIdx;
  }
  // Decal from the livery atlas. Faces: L (+x side), R (-x side), F (front), B (back), T (top, reads from the front).
  decal(name, x, y, z, w, h, face) {
    const [u0, v0, u1, v1] = decalUV(name);
    const d = this.decals, hw = w / 2, hh = h / 2;
    if (face === 'L') d.quad([x, y - hh, z + hw], [x, y - hh, z - hw], [x, y + hh, z - hw], [x, y + hh, z + hw], [1, 0, 0], [u0, v0, u1, v1]); // +x side, read front-to-back
    if (face === 'R') d.quad([x, y - hh, z - hw], [x, y - hh, z + hw], [x, y + hh, z + hw], [x, y + hh, z - hw], [-1, 0, 0], [u0, v0, u1, v1]);
    if (face === 'B') d.quad([x + hw, y - hh, z], [x - hw, y - hh, z], [x - hw, y + hh, z], [x + hw, y + hh, z], [0, 0, -1], [u0, v0, u1, v1]);
    if (face === 'F') d.quad([x - hw, y - hh, z], [x + hw, y - hh, z], [x + hw, y + hh, z], [x - hw, y + hh, z], [0, 0, 1], [u0, v0, u1, v1]);
    if (face === 'T') d.quad([x - hw, y, z + hh], [x + hw, y, z + hh], [x + hw, y, z - hh], [x - hw, y, z - hh], [0, 1, 0], [u0, v0, u1, v1]);
  }
  // Side decal that hugs a curved body: halfWidth(z) gives the body's half-width along its length.
  decalWrap(name, side, y, h, z0, z1, halfWidth, segs = 16) {
    const [u0, v0, u1, v1] = decalUV(name);
    const s = side === 'L' ? 1 : -1, y0 = y - h / 2, y1 = y + h / 2;
    for (let k = 0; k < segs; k++) {
      // Walk from the front (z1) to the rear (z0): u runs front-to-back on the L side, back-to-front on R.
      const za = z1 - ((z1 - z0) * k) / segs, zb = z1 - ((z1 - z0) * (k + 1)) / segs;
      const xa = s * (halfWidth(za) + 0.014), xb = s * (halfWidth(zb) + 0.014);
      const ta = k / segs, tb = (k + 1) / segs;
      const dx = xb - xa, dz = zb - za, nl = Math.hypot(dx, dz) || 1;
      const n = [-s * dz / nl, 0, s * dx / nl]; // outward, perpendicular to the strip
      if (side === 'L') {
        const ua = u0 + (u1 - u0) * ta, ub = u0 + (u1 - u0) * tb;
        this.decals.quad4([xa, y0, za], [xb, y0, zb], [xb, y1, zb], [xa, y1, za], n, [ua, v0], [ub, v0], [ub, v1], [ua, v1]);
      } else {
        const ua = u1 - (u1 - u0) * ta, ub = u1 - (u1 - u0) * tb;
        this.decals.quad4([xb, y0, zb], [xa, y0, za], [xa, y1, za], [xb, y1, zb], n, [ub, v0], [ua, v0], [ua, v1], [ub, v1]);
      }
    }
  }
  finish(spec, extra = {}) {
    const group = new THREE.Group();
    group.rotation.order = 'YXZ';
    const mesh = buildSkinned(this.b, vehicleMaterial, this.bones);
    group.add(mesh);
    let decalMesh = null;
    if (!this.decals.empty) {
      decalMesh = this.decals.build(decalAtlas(), { castShadow: false });
      group.add(decalMesh);
    }
    const wheels = this.wheels.map((w) => ({ steer: w.steerIdx >= 0 ? this.bones[w.steerIdx] : null, spin: this.bones[w.spinIdx], r: w.r }));
    return { group, mesh, decalMesh, wheels, spec, body: group, farMaterial: farVehicleMaterial, ...extra };
  }
}

// Box whose top face is narrowed/shifted: good for windscreens and cabins.
function tapered(w, h, d, topX, topZ, shiftZ, rounded = true) {
  const g = rounded ? new RoundedBoxGeometry(w, h, d, 2, Math.min(0.1, h * 0.25)) : new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position;
  for (let k = 0; k < p.count; k++) {
    const t = (p.getY(k) + h / 2) / h;
    p.setX(k, p.getX(k) * (1 + (topX - 1) * t));
    p.setZ(k, p.getZ(k) * (1 + (topZ - 1) * t) + shiftZ * t);
  }
  g.computeVertexNormals();
  return g;
}

const CAR_COLOURS = [0xf2f2f2, 0xf2f2f2, 0xf2f2f2, 0xc0c4c8, 0x8a8e92, 0x202224, 0xb01c22, 0x1c3a7a, 0xe0d8c8, 0x5a2a1a, 0x2a5a4a, 0xd06a1a, 0x3a3a46];
const VAN_COLOURS = [0xf4f4f2, 0xf4f4f2, 0xf4f4f2, 0xc0c4c8, 0xc0c4c8, 0x8a8e92, 0xb01c22, 0x1c3a7a];
const pick = (a, r) => a[Math.floor(r() * a.length)];

function plate(v, z, y, yellow, w = 0.5, face = 1) {
  v.add(G.box, P.plastic, yellow ? 0xf2c200 : 0xf4f4f4, 0, y, z, w, 0.12, 0.02);
  v.add(G.box, P.matte, 0x222222, 0, y, z + face * 0.011, w * 0.8, 0.05, 0.005);
}

// Cars are real Indian models (carBodies.js): lofted shells plus lamps, grilles and trim.
const C = (hex) => new THREE.Color(hex);
const pickWeighted = (list, r) => { let t = list.reduce((s, [, w]) => s + w, 0) * r(); for (const [k, w] of list) if ((t -= w) <= 0) return k; return list[0][0]; };

function buildCar(type, r, opts, base = VEHICLE_TYPES[type]) {
  const key = opts.model ?? pickWeighted(TYPE_MODELS[type] || TYPE_MODELS.sedan, r);
  const m = CAR_MODELS[key];
  const spec = { ...base, length: m.L, width: m.W, wheelbase: m.WB, label: base !== VEHICLE_TYPES[type] ? base.label : type === 'hoysala' ? 'Hoysala (Maruti Suzuki Ertiga)' : type === 'taxi' ? `${m.label} (cab)` : m.label };
  const v = new VB();
  const police = type === 'hoysala';
  const pink = police && opts.pink;
  const taxi = type === 'taxi';
  let colour = opts.color ?? (taxi ? pick([0xf4f4f2, 0xf4f4f2, 0xf4f4f2, 0xd8d8d8], r) : pick(type === 'van' ? VAN_COLOURS : CAR_COLOURS, r));
  if (police) colour = pink ? 0xe86aa6 : 0xf6f6f4;
  const black = { colour: C(0x0e0f10), pbr: P.plastic };
  const mats = { paint: { pbr: P.paint }, glass: { colour: C(0x141a20), pbr: P.glass }, black };
  const prof = buildCarShell(v.b, m, C(colour), mats);
  const { zf, zr, hw, top, bottom, zFA, zRA, zWs, roofY } = prof;
  const W = m.W, L = m.L;
  const yNose = top(zf - 0.12);
  // Wheel wells, so you can't see daylight through the arches.
  for (const zc of [zFA, zRA]) v.add(G.box, P.matte, 0x0a0a0a, 0, m.wr + 0.12, zc, W - 0.22, m.wr * 1.3, prof.archR * 1.9);
  // Front: lamps, grille, intake, fog lamps.
  const hx = hw(zf - 0.1) * 0.66;
  for (const s of [-1, 1]) {
    if (m.lights === 'round') v.add(G.cyl, P.head, 0xfff6dc, s * hx, yNose - 0.1, zf - 0.03, 0.11, 0.08, 0.11, Math.PI / 2);
    else if (m.lights === 'split') {
      // Slim LED daytime-running strip at the bonnet edge, the main lamps down in the bumper.
      v.add(G.box, P.head, 0xfff6dc, s * hx, yNose - 0.04, zf - 0.12, W * 0.26, 0.035, 0.12, 0, 0, s * -0.32);
      v.add(G.box, P.plastic, 0x0c0c0c, s * W * 0.34, yNose - 0.27, zf - 0.05, W * 0.17, 0.13, 0.08);
      v.add(G.box, P.head, 0xfff6dc, s * W * 0.34, yNose - 0.27, zf - 0.02, W * 0.13, 0.08, 0.04);
    } else {
      const lh = m.lights === 'tall' ? 0.2 : m.lights === 'square' ? 0.13 : 0.1;
      const lw = m.lights === 'square' ? W * 0.2 : W * 0.25;
      v.add(G.box, P.head, 0xfff6dc, s * hx, yNose - lh / 2 - 0.03, zf - 0.11, lw, lh, 0.12, 0, 0, s * -0.32);
    }
    v.add(G.box, P.tail, 0xff8a10, s * hw(zf - 0.2) * 0.98, yNose - 0.12, zf - 0.2, 0.02, 0.04, 0.1); // side indicator
    v.add(G.cyl, P.head, 0xfff0d0, s * W * 0.33, 0.36, zf - 0.02, 0.05, 0.04, 0.05, Math.PI / 2); // fog lamp
  }
  const gy = yNose - 0.16;
  switch (m.grille) {
    case 'hex': v.add(G.box, P.plastic, 0x0c0c0c, 0, gy, zf - 0.01, W * 0.4, 0.16, 0.06); v.add(G.box, P.chrome, 0xc0c0c0, 0, gy + 0.02, zf + 0.02, 0.14, 0.07, 0.01); break;
    case 'chromeBar': v.add(G.box, P.plastic, 0x0c0c0c, 0, gy, zf - 0.01, W * 0.42, 0.15, 0.06); v.add(G.box, P.chrome, 0xd0d0d0, 0, gy + 0.05, zf + 0.025, W * 0.44, 0.03, 0.01); break;
    case 'toyota': v.add(G.box, P.chrome, 0xc8c8c8, 0, gy + 0.05, zf, W * 0.3, 0.05, 0.03); v.add(G.box, P.plastic, 0x0c0c0c, 0, 0.42, zf - 0.01, W * 0.5, 0.16, 0.06); break;
    case 'toyotaBig': v.add(G.box, P.chrome, 0x8a8a8a, 0, gy - 0.04, zf - 0.01, W * 0.5, 0.26, 0.06); for (let k = 0; k < 4; k++) v.add(G.box, P.chrome, 0xd8d8d8, 0, gy - 0.12 + k * 0.06, zf + 0.025, W * 0.48, 0.015, 0.01); break;
    case 'cascade': v.add(G.box, P.plastic, 0x111111, 0, gy - 0.05, zf - 0.01, W * 0.48, 0.25, 0.06); break;
    case 'mahindra': v.add(G.box, P.plastic, 0x111111, 0, gy, zf - 0.01, W * 0.42, 0.24, 0.06); for (let k = -3; k <= 3; k++) v.add(G.box, P.chrome, 0xd0d0d0, k * W * 0.055, gy, zf + 0.025, 0.025, 0.22, 0.01); break;
    case 'tata': v.add(G.box, P.plastic, 0x0c0c0c, 0, gy, zf - 0.01, W * 0.44, 0.14, 0.06); v.add(G.box, P.chrome, 0xc0c0c0, 0, gy + 0.09, zf + 0.02, W * 0.6, 0.02, 0.01); break;
    // Wide black grille with a chrome wing across it.
    case 'nexa': v.add(G.box, P.plastic, 0x0c0c0c, 0, gy - 0.02, zf - 0.01, W * 0.5, 0.15, 0.06); v.add(G.box, P.chrome, 0xd0d0d0, 0, gy + 0.01, zf + 0.025, W * 0.5, 0.025, 0.01); break;
    // Kia's tiger nose: two halves that rise towards the lamps, pinched in the middle, chrome-edged.
    case 'tigerNose':
      for (const s of [-1, 1]) {
        v.add(G.box, P.plastic, 0x0c0c0c, s * W * 0.12, gy, zf - 0.01, W * 0.25, 0.12, 0.06, 0, s * 0.12);
        v.add(G.box, P.chrome, 0xb8b8b8, s * W * 0.12, gy + 0.07, zf + 0.025, W * 0.25, 0.018, 0.01, 0, s * 0.12);
        v.add(G.box, P.chrome, 0xb8b8b8, s * W * 0.12, gy - 0.07, zf + 0.025, W * 0.25, 0.018, 0.01, 0, s * 0.12);
      }
      break;
    // Thar: seven vertical slots in the body-coloured nose.
    case 'thar': for (let k = -3; k <= 3; k++) v.add(G.box, P.plastic, 0x0a0a0a, k * W * 0.06, gy, zf - 0.01, 0.055, 0.22, 0.06); break;
    // XUV700: a wide black grille full of chrome verticals.
    case 'xuv': v.add(G.box, P.plastic, 0x0c0c0c, 0, gy - 0.04, zf - 0.01, W * 0.5, 0.24, 0.06); for (let k = -5; k <= 5; k++) v.add(G.box, P.chrome, 0xd8d8d8, k * W * 0.042, gy - 0.04, zf + 0.025, 0.018, 0.2, 0.01); break;
    // MG: a big chrome-framed grille studded with chrome.
    case 'mg':
      v.add(G.box, P.plastic, 0x0c0c0c, 0, gy - 0.07, zf - 0.01, W * 0.52, 0.3, 0.06);
      for (const y of [0.15, -0.15]) v.add(G.box, P.chrome, 0xd8d8d8, 0, gy - 0.07 + y, zf + 0.025, W * 0.54, 0.025, 0.01);
      for (const s of [-1, 1]) v.add(G.box, P.chrome, 0xd8d8d8, s * W * 0.265, gy - 0.07, zf + 0.025, 0.025, 0.3, 0.01);
      for (let i = -3; i <= 3; i++) for (let j = -1; j <= 1; j++) v.add(G.box, P.chrome, 0xc8c8c8, i * W * 0.07, gy - 0.07 + j * 0.08, zf + 0.02, 0.04, 0.03, 0.01);
      break;
    default: v.add(G.box, P.plastic, 0x111111, 0, gy, zf - 0.01, W * 0.3, 0.08, 0.05);
  }
  v.add(G.box, P.plastic, 0x0c0c0c, 0, 0.3, zf - 0.04, W * 0.6, 0.12, 0.08); // lower intake
  v.add(G.box, P.plastic, 0x111111, 0, 0.24, zr + 0.05, W * 0.8, 0.08, 0.08); // rear diffuser strip
  // Rear lamps: on the boot lid for sedans, tall in the tailgate pillars for SUVs and MPVs.
  const yTail = top(zr + 0.15);
  for (const s of [-1, 1]) {
    if (m.style === 'sedan') v.add(G.box, P.tail, 0xc81010, s * hw(zr + 0.1) * 0.68, yTail - 0.09, zr + 0.06, W * 0.26, 0.12, 0.1);
    else if (m.style === 'hatch') v.add(G.box, P.tail, 0xc81010, s * hw(zr + 0.1) * 0.78, yTail - 0.02, zr + 0.08, 0.2, 0.22, 0.12);
    else v.add(G.box, P.tail, 0xc81010, s * hw(zr + 0.1) * 0.82, yTail + 0.1, zr + 0.06, 0.16, 0.36, 0.1);
    // Mirrors.
    const mirrorCol = police || m.blackPillars ? 0x111111 : colour;
    if (partsLoaded()) {
      const mx = s * (hw(zWs - 0.12) - 0.01);
      v.add(part('mirror_body', s < 0), P.paint, mirrorCol, mx, m.belt + 0.05, zWs - 0.12, 0.9, 0.9, 0.9);
      v.add(part('mirror_glass', s < 0), P.glass, 0x1a2228, mx, m.belt + 0.05, zWs - 0.12, 0.9, 0.9, 0.9);
    } else v.add(G.box, P.paint, mirrorCol, s * (hw(zWs - 0.12) + 0.09), m.belt + 0.08, zWs - 0.12, 0.16, 0.1, 0.12);
    // Door shut lines and handles.
    const doors = m.twoDoor ? [zWs - 0.05, zWs - 1.2] : m.style === 'hatch' && m.L < 3.6 ? [zWs - 0.05, zWs - 1.05] : [zWs - 0.05, zWs - 1.0, zWs - 1.85];
    for (const dz of doors) {
      if (dz < zRA + prof.archR + 0.02 && dz !== doors[0]) continue;
      v.add(G.box, P.matte, 0x111111, s * (hw(dz) + 0.004), (bottom(dz) + m.belt) / 2, dz, 0.004, m.belt - bottom(dz) - 0.06, 0.012);
      v.add(G.box, P.chrome, police ? 0x222222 : 0xbdbdbd, s * (hw(dz - 0.2) + 0.01), m.belt - 0.09, dz - 0.2, 0.02, 0.03, 0.12);
    }
    // SUV cladding over the arches and along the sills.
    if (m.cladding) {
      v.add(G.box, P.plastic, 0x1a1a1a, s * (hw(0) + 0.005), 0.36, (zFA + zRA) / 2, 0.02, 0.1, zFA - zRA - prof.archR * 2);
      for (const zc of [zFA, zRA]) {
        // A band round the top of the arch (the old full disc would hide the recessed rims).
        if (partsLoaded()) v.add(new THREE.RingGeometry(prof.archR - 0.02, prof.archR + 0.08, 10, 1, 0, Math.PI).rotateY(s * Math.PI / 2), P.plastic, 0x1a1a1a, s * (hw(zc) + 0.006), m.wr, zc);
        else v.add(G.cyl, P.plastic, 0x1a1a1a, s * (hw(zc) - 0.03), m.wr, zc, prof.archR + 0.05, 0.08, prof.archR + 0.05, 0, Math.PI / 2);
      }
    }
    if (m.rails) v.add(G.box, P.chrome, 0x2a2a2a, s * (hw(0) * m.taper * 0.92), roofY + 0.04, (prof.zRoofEnd + prof.zWsTop) / 2, 0.04, 0.05, (prof.zWsTop - prof.zRoofEnd) * 0.9);
  }
  if (m.spare && partsLoaded()) { // spare wheel on the tailgate, its face to the rear
    const R = m.wr * 0.95, sr = key === 'thar' ? 'offroad' : 'steel', a = Math.PI / 2;
    v.add(tyre('tyre', 0.62), P.rubber, 0x1c1c1c, 0, 0.8, zr - 0.1, 0.2, R, R, 0, 0, a);
    v.add(part(`${sr}_metal`), RIMS[sr].pbr, key === 'thar' ? 0x2a2c2e : 0x8a8e92, 0, 0.8, zr - 0.1, 0.2, R * 0.62, R * 0.62, 0, 0, a);
    v.add(part(`${sr}_dark`), P.shade, 0x2c2c2e, 0, 0.8, zr - 0.1, 0.2, R * 0.62, R * 0.62, 0, 0, a);
  } else if (m.spare) {
    v.add(G.cyl, P.rubber, 0x161616, 0, 0.8, zr - 0.1, m.wr * 0.95, 0.2, m.wr * 0.95, Math.PI / 2);
    v.add(G.cyl, P.chrome, 0x2a2a2a, 0, 0.8, zr - 0.2, m.wr * 0.55, 0.02, m.wr * 0.55, Math.PI / 2);
  }
  plate(v, zf + 0.01, 0.42, taxi, 0.5, 1);
  plate(v, zr - 0.01, m.style === 'sedan' ? yTail - 0.25 : 0.55, taxi, 0.5, -1);
  if (taxi) for (const s of [-1, 1]) v.decal('cab', s * (hw(-0.4) + 0.012), (bottom(-0.4) + m.belt) / 2 + 0.05, -0.4, 1.1, 0.27, s > 0 ? 'L' : 'R');
  if (police) {
    // Hoysala livery (painted in liveries.js) wrapped around the curved body.
    const y0 = 0.33, y1 = m.belt;
    v.decalWrap(pink ? 'pinkL' : 'hoysalaL', 'L', (y0 + y1) / 2, y1 - y0, zr + 0.06, zf - 0.06, hw);
    v.decalWrap(pink ? 'pinkR' : 'hoysalaR', 'R', (y0 + y1) / 2, y1 - y0, zr + 0.06, zf - 0.06, hw);
    const zb = (zWs + zf) / 2 - 0.05;
    v.decal('bonnet', 0, top(zb) + 0.012, zb, W * 0.55, (zf - zWs) * 0.42, 'T');
    v.decal(pink ? 'pinkText' : 'police', 0, yTail - 0.25, zr - 0.02, 1.2, 0.3, 'B');
    const lbz = (prof.zRoofEnd + prof.zWsTop) / 2 + 0.25;
    v.add(G.box, P.chrome, 0x222222, 0, roofY + 0.05, lbz, W * 0.78, 0.08, 0.3);
    v.add(G.box, P.plastic, 0xe8e8f0, 0, roofY + 0.14, lbz, W * 0.14, 0.1, 0.24);
  }
  // Wheels: alloys on newer cars, steel with covers on taxis and Boleros.
  const ww = m.W > 1.75 ? 0.23 : 0.2;
  const steel = taxi || key === 'bolero' || type === 'van';
  const rim = steel ? 'steel' : key === 'thar' ? 'offroad' : m.W > 1.78 ? 'alloy10' : 'alloy5';
  const hub = { hub: 0.62, hubColor: steel ? 0x8a8e92 : key === 'thar' ? 0x2a2c2e : 0xc8ccd0, rim };
  for (const zc of [zFA, zRA]) {
    const x = hw(zc) - ww / 2 + 0.01;
    v.wheel(x, m.wr, zc, m.wr, ww, zc === zFA, hub); v.wheel(-x, m.wr, zc, m.wr, ww, zc === zFA, hub);
  }
  const extra = { color: colour, spec, modelKey: key };
  if (police) extra.lightBar = { y: roofY + 0.14, z: (prof.zRoofEnd + prof.zWsTop) / 2 + 0.25, w: W * 0.3 };
  return v.finish(spec, extra);
}

function buildAuto(type, r, opts) {
  const spec = VEHICLE_TYPES[type];
  const goods = type === 'goodsAuto';
  const v = new VB();
  const green = 0x1f7a3a, yellow = opts.color ?? 0xf2c200, black = 0x151515;
  const cabCol = goods ? pick([0x2a6ab0, 0x2a8a4a, 0xe8e8e8], r) : green;
  // Front cowl / nose.
  v.add(tapered(0.95, 0.5, 0.7, 0.85, 0.7, -0.08), P.paint, cabCol, 0, 0.5, goods ? 1.15 : 0.75);
  v.add(tapered(0.82, 0.35, 0.48, 0.85, 0.8, -0.1), P.paint, goods ? cabCol : yellow, 0, 0.92, goods ? 1.06 : 0.66);
  v.add(G.box, P.matte, 0x222222, 0, 0.3, goods ? 0.7 : 0.3, 0.7, 0.08, 1.3);
  if (goods) {
    // Cargo bed with sides, often overloaded.
    v.add(G.box, P.matte, 0x5a4a3a, 0, 0.62, -0.55, 1.45, 0.08, 1.8);
    for (const s of [-1, 1]) v.add(G.box, P.paint, cabCol, s * 0.71, 0.82, -0.55, 0.04, 0.38, 1.8);
    v.add(G.box, P.paint, cabCol, 0, 0.82, -1.44, 1.45, 0.38, 0.04);
    v.add(G.rbox, P.cloth, pick([0xd0b080, 0x8a6a4a, 0x3a6a3a, 0xc04a2a], r), 0, 1.05, -0.5, 1.3, 0.5, 1.6);
    v.add(G.rbox, P.matte, black, 0, 1.72, 0.65, 1.2, 0.08, 0.95);
    v.add(G.box, P.glass, 0x2a3a40, 0, 1.38, 1.18, 1.0, 0.6, 0.03, -0.18);
    v.add(G.box, P.matte, cabCol, 0, 1.25, 0.2, 1.2, 0.95, 0.05);
  } else {
    // Rear passenger tub and the iconic canopy.
    v.add(G.rbox, P.paint, green, 0, 0.5, -0.45, 1.3, 0.42, 1.5);
    v.add(G.rbox, P.paint, yellow, 0, 0.82, -0.45, 1.32, 0.26, 1.52);
    v.add(G.rbox, P.cloth, black, 0, 1.73, -0.18, 1.36, 0.1, 2.1);
    v.add(tapered(1.32, 0.95, 0.06, 1, 1, 0, false), P.cloth, black, 0, 1.22, -1.2);
    for (const s of [-1, 1]) {
      v.add(G.cyl, P.chrome, 0x888888, s * 0.62, 1.32, 0.78, 0.025, 0.85, 0.025, -0.15);
      v.add(G.cyl, P.chrome, 0x888888, s * 0.64, 1.25, -0.05, 0.025, 0.95, 0.025);
      v.add(G.box, P.cloth, black, s * 0.62, 1.55, -0.45, 0.03, 0.32, 1.4);
    }
    v.add(G.box, P.glass, 0x2a3a40, 0, 1.38, 0.86, 1.1, 0.62, 0.03, -0.18);
    v.add(G.rbox, P.cloth, 0x2a2a2a, 0, 0.82, -0.62, 1.15, 0.2, 0.55);
    v.add(G.rbox, P.cloth, 0x2a2a2a, 0, 1.08, -0.9, 1.15, 0.5, 0.15);
    v.add(G.box, P.plastic, 0xd8d8d8, 0.38, 1.25, 0.62, 0.14, 0.16, 0.08); // fare meter
    v.add(G.box, P.head, 0xff3030, 0.38, 1.3, 0.665, 0.1, 0.03, 0.005);
  }
  v.add(G.rbox, P.cloth, 0x2a2a2a, 0, 0.98, goods ? 0.75 : 0.38, 0.45, 0.12, 0.4);
  v.add(G.sphere, P.head, 0xfff8e0, 0, 0.8, goods ? 1.53 : 1.13, 0.1, 0.1, 0.06);
  v.add(G.box, P.tail, 0xc81010, 0.45, 0.6, goods ? -1.47 : -1.22, 0.12, 0.08, 0.03);
  v.add(G.box, P.tail, 0xc81010, -0.45, 0.6, goods ? -1.47 : -1.22, 0.12, 0.08, 0.03);
  plate(v, goods ? -1.48 : -1.23, 0.42, true, 0.4, -1);
  const fz = goods ? 1.3 : 0.95, rz = goods ? -0.85 : -0.8;
  const aw = { rim: 'auto', hubColor: 0x55595d };
  const s = v.wheel(0, 0.22, fz, 0.22, 0.12, true, aw);
  v.add(G.cyl, P.chrome, 0x999999, 0, 1.15, fz - 0.19, 0.02, 0.6, 0.02, 0, Math.PI / 2, 0, s); // handlebar steers
  v.wheel(0.6, 0.22, rz, 0.22, 0.14, false, aw); v.wheel(-0.6, 0.22, rz, 0.22, 0.14, false, aw);
  return v.finish(spec, { driverSeat: [0, 0.98, goods ? 0.75 : 0.38] });
}

// Electric scooters (Ola S1, Ather 450, TVS iQube): one smooth glossy shell with no engine
// casing, a hub motor in the rear wheel, slim LED lamps and a dash screen.
const E_SCOOTERS = {
  ola: { label: 'Ola S1 Pro (electric)', colours: [0xf4f4f4, 0x111214, 0xe8443a, 0x8fd3c0, 0x2a4ea8, 0xf0a8b8] },
  ather: { label: 'Ather 450X (electric)', colours: [0x8a9096, 0xeef0f0, 0x1a1c1e, 0x6fc2a0] },
  iqube: { label: 'TVS iQube (electric)', colours: [0xeef0f0, 0x3a6a9a, 0x8a8e92, 0xc8a050] },
};

function buildEScooter(r, opts) {
  const key = E_SCOOTERS[opts.model] ? opts.model : pick(['ola', 'ola', 'ather', 'iqube'], r);
  const e = E_SCOOTERS[key];
  // Instant electric torque, and a polite beep.
  const spec = { ...VEHICLE_TYPES.scooter, label: e.label, maxSpeed: 25, accel: 7.6, horn: 'scooterHi', engine: 'ev' };
  const v = new VB();
  const colour = opts.color ?? pick(e.colours, r);
  const trim = key === 'ather' ? 0x2a2c2e : 0x161616;
  v.add(G.box, P.matte, 0x1a1a1a, 0, 0.3, 0.08, 0.34, 0.05, 0.6); // floorboard
  // Rear body sweeping up to a pointed tail, a dark under-panel, a long flat seat.
  v.add(tapered(0.38, 0.32, 0.96, 0.78, 0.7, -0.1), P.paint, colour, 0, 0.55, -0.44);
  v.add(tapered(0.3, 0.14, 0.5, 0.8, 0.6, -0.08), P.plastic, trim, 0, 0.35, -0.36);
  v.add(G.rbox, P.cloth, 0x141414, 0, 0.78, -0.36, 0.3, 0.08, 0.76);
  v.add(G.box, P.tail, 0xd01010, 0, 0.66, -0.9, 0.26, 0.025, 0.03); // LED tail strip
  plate(v, -0.9, 0.46, false, 0.22, -1);
  v.add(G.box, P.matte, 0x3a3c3e, 0.11, 0.27, -0.44, 0.04, 0.06, 0.36); // swing arm to the hub motor
  const s = v.wheel(0, 0.25, 0.66, 0.25, 0.1, true, { hub: 0.62, hubColor: 0x222426, rim: 'cast' });
  // Front apron, mudguard, single-sided fork, handlebar, dash and lamp all steer.
  // (The apron is raked back and narrows towards the bars.)
  v.add(tapered(0.36, 0.78, 0.2, 0.62, 0.9, -0.16), P.paint, colour, 0, 0.75, 0.5, 1, 1, 1, 0, 0, 0, s);
  v.add(G.rbox, P.paint, colour, 0, 0.53, 0.68, 0.14, 0.05, 0.38, 0, 0, 0, s);
  v.add(G.box, P.matte, 0x3a3c3e, -0.08, 0.42, 0.66, 0.035, 0.36, 0.05, 0, 0, 0, s);
  v.add(G.cyl, P.matte, 0x111111, 0, 1.16, 0.36, 0.018, 0.64, 0.018, 0, Math.PI / 2, 0, s);
  v.add(G.rbox, P.paint, trim, 0, 1.15, 0.37, 0.28, 0.08, 0.15, 0, 0, 0, s);
  v.add(G.box, P.glass, 0x0a1218, 0, 1.2, 0.34, 0.17, 0.02, 0.1, -0.5, 0, 0, s); // dash screen
  if (key === 'ola') for (const x of [-0.05, 0.05]) v.add(G.sphere, P.head, 0xfff8e0, x, 1.03, 0.465, 0.042, 0.042, 0.03, 0, 0, 0, s); // twin-pod lamp
  else if (key === 'ather') v.add(G.box, P.head, 0xfff8e0, 0, 1.05, 0.46, 0.18, 0.045, 0.03, 0, 0, 0, s);
  else v.add(G.cyl, P.head, 0xfff8e0, 0, 1.03, 0.47, 0.07, 0.03, 0.07, Math.PI / 2, 0, 0, s);
  for (const x of [-0.22, 0.22]) v.add(G.box, P.glass, 0x333a40, x, 1.32, 0.34, 0.06, 0.04, 0.01, 0, 0, 0, s); // mirrors
  v.wheel(0, 0.25, -0.62, 0.25, 0.11, false, { hub: 0.62, hubColor: 0x222426, rim: 'cast' });
  return v.finish(spec, { color: colour, modelKey: key });
}

function buildTwoWheeler(type, r, opts) {
  // About one scooter in five on Bengaluru's roads is electric now.
  if (type === 'scooter' && (E_SCOOTERS[opts.model] || (opts.model == null && r() < 0.22))) return buildEScooter(r, opts);
  const spec = VEHICLE_TYPES[type];
  const v = new VB();
  if (type === 'bike') {
    const colour = opts.color ?? pick([0x111111, 0x5a1a1a, 0x1a2a4a, 0x3a4a2a, 0x8a8a8a], r);
    v.add(tapered(0.3, 0.22, 0.55, 0.8, 0.9, 0), P.paint, colour, 0, 0.95, 0.15); // fuel tank
    v.add(G.box, P.chrome, 0xd0d0d0, 0, 0.98, 0.15, 0.02, 0.2, 0.5); // tank stripe
    v.add(G.rbox, P.cloth, 0x2a1a10, 0, 0.88, -0.35, 0.3, 0.1, 0.62);
    v.add(G.box, P.matte, 0x2a2a2a, 0, 0.55, 0, 0.26, 0.35, 0.5); // engine
    v.add(G.cyl, P.chrome, 0xc0c0c0, 0, 0.6, 0, 0.12, 0.3, 0.12, 0, Math.PI / 2);
    v.add(G.cyl, P.chrome, 0xd0d0d0, -0.2, 0.38, -0.45, 0.05, 0.9, 0.05, Math.PI / 2 - 0.15); // exhaust
    v.add(G.rbox, P.paint, colour, 0, 0.78, -0.78, 0.18, 0.06, 0.45); // rear mudguard
    v.add(G.box, P.tail, 0xc81010, 0, 0.8, -1.02, 0.12, 0.06, 0.04);
    const s = v.wheel(0, 0.33, 0.7, 0.33, 0.1, true, { hub: 0.25, rim: 'wire' });
    v.add(G.cyl, P.chrome, 0xb0b0b0, 0.07, 0.75, 0.62, 0.02, 0.8, 0.02, -0.3, 0, 0, s);
    v.add(G.cyl, P.chrome, 0xb0b0b0, -0.07, 0.75, 0.62, 0.02, 0.8, 0.02, -0.3, 0, 0, s);
    v.add(G.cyl, P.chrome, 0x999999, 0, 1.12, 0.5, 0.018, 0.72, 0.018, 0, Math.PI / 2, 0, s);
    v.add(G.cyl, P.head, 0xfff8e0, 0, 1.0, 0.68, 0.09, 0.06, 0.09, Math.PI / 2, 0, 0, s);
    v.wheel(0, 0.33, -0.72, 0.33, 0.13, false, { hub: 0.25, rim: 'wire' });
    plate(v, -1.04, 0.66, false, 0.24, -1);
    return v.finish(spec, { color: colour });
  }
  if (type === 'sportBike') {
    // Duke / Ninja style: a sharp tank and fairing, raised tail, black frame and exhaust can.
    const colour = opts.color ?? pick([0xf06a00, 0x2a8a2a, 0xd01020, 0x101418, 0xe8e8e8, 0x1a3a9a], r);
    v.add(tapered(0.32, 0.2, 0.5, 0.7, 0.75, 0.04), P.paint, colour, 0, 0.98, 0.12); // tank
    v.add(tapered(0.2, 0.12, 0.42, 0.8, 0.6, 0.05), P.paint, colour, 0, 0.98, -0.62, 1, 1, 1, -0.25); // tail
    v.add(G.rbox, P.cloth, 0x141414, 0, 0.94, -0.3, 0.26, 0.08, 0.42); // seat
    v.add(G.box, P.matte, 0x1a1a1a, 0, 0.58, 0.02, 0.24, 0.32, 0.46); // engine
    v.add(G.box, P.matte, 0x111111, 0, 0.62, -0.2, 0.06, 0.08, 0.9, 0.35); // frame rail
    v.add(G.cyl, P.matte, 0x2a2a2a, 0.17, 0.5, -0.5, 0.07, 0.4, 0.07, Math.PI / 2 - 0.35); // exhaust can
    v.add(G.box, P.tail, 0xc81010, 0, 0.96, -0.98, 0.1, 0.04, 0.03);
    const s = v.wheel(0, 0.32, 0.68, 0.32, 0.12, true, { hub: 0.4, rim: 'cast', hubColor: 0x2a2a2c });
    v.add(G.cyl, P.chrome, 0xc8a020, 0.07, 0.74, 0.6, 0.025, 0.8, 0.025, -0.38, 0, 0, s); // gold forks
    v.add(G.cyl, P.chrome, 0xc8a020, -0.07, 0.74, 0.6, 0.025, 0.8, 0.025, -0.38, 0, 0, s);
    v.add(tapered(0.3, 0.26, 0.3, 0.8, 0.7, 0.06), P.paint, colour, 0, 1.08, 0.58, 1, 1, 1, 0.4, 0, 0, s); // headlamp cowl
    v.add(G.box, P.head, 0xfff8e0, 0, 1.06, 0.73, 0.14, 0.06, 0.02, 0, 0, 0, s);
    v.add(G.cyl, P.matte, 0x111111, 0, 1.16, 0.46, 0.016, 0.66, 0.016, 0, Math.PI / 2, 0, s); // handlebar
    v.wheel(0, 0.32, -0.7, 0.32, 0.16, false, { hub: 0.4, rim: 'cast', hubColor: 0x2a2a2c });
    plate(v, -1.0, 0.82, false, 0.22, -1);
    return v.finish(spec, { color: colour });
  }
  const colour = opts.color ?? pick([0xf2f2f2, 0x202224, 0xb01c22, 0x1c3a7a, 0x8a8e92, 0x3a6a3a, 0xe0a020, 0x6aa0c0], r);
  v.add(G.box, P.matte, 0x222222, 0, 0.32, 0.1, 0.36, 0.06, 0.65); // floorboard
  v.add(tapered(0.42, 0.42, 0.8, 0.9, 0.85, 0.02), P.paint, colour, 0, 0.52, -0.42);
  v.add(G.rbox, P.cloth, 0x1a1a1a, 0, 0.8, -0.3, 0.32, 0.1, 0.72);
  v.add(G.box, P.tail, 0xc81010, 0, 0.62, -0.84, 0.18, 0.06, 0.03);
  plate(v, -0.86, 0.45, false, 0.24, -1);
  if (type === 'delivery') {
    // Insulated food box on the back.
    const boxCol = opts.boxColor ?? pick([0xe8601a, 0xd0202a, 0x2a2a2a, 0x18a050], r);
    v.add(G.rbox, P.plastic, boxCol, 0, 1.12, -0.62, 0.45, 0.42, 0.42);
    v.add(G.box, P.matte, 0x111111, 0, 0.88, -0.62, 0.3, 0.06, 0.3);
  }
  const s = v.wheel(0, 0.24, 0.62, 0.24, 0.1, true, { hub: 0.5, rim: 'cast' });
  v.add(tapered(0.4, 0.95, 0.22, 0.7, 1, 0.08), P.paint, colour, 0, 0.72, 0.58, 1, 1, 1, 0, 0, 0, s); // front apron
  v.add(G.cyl, P.chrome, 0x999999, 0, 1.12, 0.62, 0.02, 0.62, 0.02, 0, Math.PI / 2, 0, s);
  v.add(G.rbox, P.paint, colour, 0, 1.12, 0.66, 0.3, 0.12, 0.16, 0, 0, 0, s);
  v.add(G.sphere, P.head, 0xfff8e0, 0, 1.08, 0.75, 0.07, 0.07, 0.04, 0, 0, 0, s);
  v.add(G.rbox, P.paint, colour, 0, 0.38, 0.62, 0.16, 0.12, 0.42, 0, 0, 0, s);
  for (const x of [-0.22, 0.22]) v.add(G.box, P.glass, 0x333a40, x, 1.32, 0.6, 0.06, 0.04, 0.01, 0, 0, 0, s); // mirrors
  v.wheel(0, 0.24, -0.62, 0.24, 0.12, false, { hub: 0.5, rim: 'cast' });
  return v.finish(spec, { color: colour });
}

// BMTC buses in their real liveries: blue Ordinary, red Volvo Vajra, teal Vayu Vajra (airport),
// white-green-blue electric and orange-blue Metro Feeder. The sides are painted in liveries.js.
function buildBmtc(r, opts) {
  const spec = VEHICLE_TYPES.bus;
  const v = new VB();
  const L = spec.length, W = spec.width, H = 2.9, base = 0.4;
  const livery = opts.livery ?? pickBusLivery(r);
  const lv = BUS_LIVERIES[livery];
  v.add(new RoundedBoxGeometry(W, H, L, 2, 0.2), P.paint, lv.body, 0, base + H / 2, 0);
  // Glass band (the side decals leave the panes clear), windscreen and rear window.
  v.add(G.box, P.glass, 0x141a20, 0, base + H * 0.7, -0.3, W + 0.03, H * 0.34, L - 1.6);
  v.add(G.box, P.glass, 0x141a20, 0, base + H * 0.62, L / 2 + 0.005, W - 0.16, H * 0.5, 0.04);
  v.add(G.box, P.glass, 0x141a20, 0, base + H * 0.75, -L / 2 - 0.005, W - 0.4, H * 0.3, 0.04);
  // Front: livery-coloured lower panel, black bumper, roof cap.
  v.add(G.box, P.paint, lv.frontLow, 0, base + H * 0.2, L / 2 + 0.012, W - 0.06, H * 0.34, 0.02);
  if (livery === 'vajra') v.add(G.box, P.paint, 0xffffff, 0, base + H * 0.33, L / 2 + 0.024, W - 0.3, 0.05, 0.01);
  if (livery === 'ev') v.add(G.box, P.paint, 0x1f4ea8, 0, base + H * 0.05, L / 2 + 0.024, W - 0.1, 0.16, 0.01);
  if (livery === 'feeder') v.add(G.box, P.paint, 0xffffff, 0, base + H * 0.37, L / 2 + 0.024, W - 0.1, 0.05, 0.01);
  v.add(G.box, P.paint, lv.roof, 0, base + H * 0.93, L / 2 + 0.012, W - 0.06, H * 0.12, 0.02);
  // Roof-mounted AC (electric buses carry battery pods up there too).
  v.add(G.rbox, P.plastic, lv.ac, 0, base + H + 0.14, -1, 1.7, 0.28, livery === 'ev' ? 4.2 : 3);
  if (livery === 'ev') v.add(G.rbox, P.plastic, lv.ac, 0, base + H + 0.12, 3.2, 1.9, 0.24, 1.6);
  v.add(G.box, P.matte, 0x222222, 0, base + 0.15, L / 2 + 0.05, W, 0.35, 0.15);
  v.add(G.box, P.matte, 0x222222, 0, base + 0.15, -L / 2 - 0.05, W, 0.35, 0.15);
  for (const s of [-1, 1]) {
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.35), base + 0.45, L / 2 + 0.03, 0.34, 0.14, 0.04);
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.25), base + 0.55, -L / 2 - 0.02, 0.2, 0.3, 0.04);
    v.add(G.rbox, P.matte, 0x222222, s * (W / 2 + 0.2), base + H * 0.7, L / 2 - 0.2, 0.08, 0.4, 0.06); // mirrors
  }
  plate(v, L / 2 + 0.09, base + 0.1, true, 0.55, 1);
  v.decal(`bus_${livery}_L`, W / 2 + 0.02, base + H / 2, 0, L - 0.2, H - 0.06, 'L');
  v.decal(`bus_${livery}_R`, -W / 2 - 0.02, base + H / 2, 0, L - 0.2, H - 0.06, 'R');
  v.decal(pick(lv.boards, r).name, 0, base + H * 0.93, L / 2 + 0.03, 2.0, 0.34, 'F');
  // Wheels sit flush with the body side, in black wheel wells.
  const wr = 0.5, ww = 0.32;
  const wz = spec.wheelbase / 2 + 0.2, wz2 = -spec.wheelbase / 2 + 0.2;
  for (const z of [wz, wz2]) for (const s of [-1, 1]) v.add(G.cyl, P.matte, 0x0c0c0c, s * (W / 2 + 0.004), wr, z, 0.6, 0.01, 0.6, 0, Math.PI / 2);
  const x1 = W / 2 - ww / 2 + 0.012, x2 = W / 2 - (ww + 0.1) / 2 + 0.012;
  v.wheel(x1, wr, wz, wr, ww, true, { hub: 0.62 }); v.wheel(-x1, wr, wz, wr, ww, true, { hub: 0.62 });
  v.wheel(x2, wr, wz2, wr, ww + 0.1, false, { hub: 0.62 }); v.wheel(-x2, wr, wz2, wr, ww + 0.1, false, { hub: 0.62 });
  return v.finish(spec, { livery });
}

// KSRTC intercity coaches: red Karnataka Sarige, Airavat (a multi-axle Volvo) and Rajahamsa.
// Big tinted windows with black pillars; the lower sides are painted in liveries.js.
function buildKsrtc(r, opts) {
  const spec = VEHICLE_TYPES.ksrtc;
  const v = new VB();
  const L = spec.length, W = spec.width, H = 3.0, base = 0.5;
  const livery = KSRTC_LIVERIES[opts.livery] ? opts.livery : pick(['sarige', 'sarige', 'airavat', 'rajahamsa'], r);
  const lv = KSRTC_LIVERIES[livery];
  v.add(new RoundedBoxGeometry(W, H, L, 2, 0.22), P.paint, lv.body, 0, base + H / 2, 0);
  // Window band (high, as coaches sit over their luggage bays) with black pillars.
  const g0 = base + 1.3, g1 = base + 2.55, gz0 = -L / 2 + 0.7, gz1 = L / 2 - 0.25;
  v.add(G.box, P.glass, 0x10161c, 0, (g0 + g1) / 2, (gz0 + gz1) / 2, W + 0.03, g1 - g0, gz1 - gz0);
  for (let z = gz0; z <= gz1 - 1; z += 1.9) for (const s of [-1, 1]) v.add(G.box, P.plastic, 0x0c0e10, s * (W / 2 + 0.018), (g0 + g1) / 2, z, 0.01, g1 - g0 + 0.02, 0.12);
  for (const s of [-1, 1]) v.add(G.box, P.paint, lv.stripe, s * (W / 2 + 0.018), g1 + 0.08, 0, 0.01, 0.06, L - 0.5); // stripe over the windows
  // Front: a tall windscreen in a black surround, livery panel and bumper below it.
  v.add(G.box, P.plastic, 0x0c0e10, 0, base + 1.9, L / 2 + 0.006, W - 0.1, 1.95, 0.02);
  v.add(G.box, P.glass, 0x10161c, 0, base + 1.85, L / 2 + 0.018, W - 0.22, 1.7, 0.02);
  v.add(G.box, P.paint, lv.front, 0, base + 0.5, L / 2 + 0.012, W - 0.06, 0.75, 0.02);
  v.add(G.box, P.matte, 0x1a1a1a, 0, base + 0.12, L / 2 + 0.05, W, 0.3, 0.12);
  v.decal(pick(lv.boards, r).name, 0, base + 2.62, L / 2 + 0.03, 1.9, 0.3, 'F');
  // Rear: engine grille low down, a small back window, the roof AC pod.
  v.add(G.box, P.plastic, 0x16181a, 0, base + 0.75, -L / 2 - 0.01, W - 0.5, 0.8, 0.02);
  v.add(G.box, P.glass, 0x10161c, 0, base + 2.2, -L / 2 - 0.006, W - 0.5, 0.75, 0.02);
  v.add(G.box, P.matte, 0x1a1a1a, 0, base + 0.12, -L / 2 - 0.05, W, 0.3, 0.12);
  v.add(G.rbox, P.plastic, lv.ac, 0, base + H + 0.12, -0.5, 1.9, 0.24, 3.6);
  for (const s of [-1, 1]) {
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.4), base + 0.45, L / 2 + 0.03, 0.46, 0.12, 0.04);
    v.add(G.box, P.head, 0xfff0d0, s * (W / 2 - 0.4), base + 0.3, L / 2 + 0.11, 0.14, 0.06, 0.02); // fog lamps
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.12), base + 1.0, -L / 2 - 0.02, 0.14, 0.9, 0.04);
    v.add(G.rbox, P.matte, 0x222222, s * (W / 2 + 0.12), base + 2.5, L / 2 + 0.2, 0.06, 0.45, 0.08); // bunny-ear mirrors
    v.add(G.box, P.matte, 0x222222, s * (W / 2 - 0.05), base + 2.85, L / 2 + 0.12, 0.04, 0.04, 0.3);
  }
  plate(v, L / 2 + 0.12, base + 0.12, true, 0.55, 1);
  plate(v, -L / 2 - 0.12, base + 0.3, true, 0.55, -1);
  v.decal(`ksrtc_${livery}_L`, W / 2 + 0.02, base + 0.65, 0, L - 0.2, 1.2, 'L');
  v.decal(`ksrtc_${livery}_R`, -W / 2 - 0.02, base + 0.65, 0, L - 0.2, 1.2, 'R');
  // Wheels flush with the sides in black wells; the Airavat has a tag axle behind the drive axle.
  const wr = 0.52, ww = 0.3, axles = [3.3, -2.7, ...(livery === 'airavat' ? [-4.05] : [])];
  for (const z of axles) for (const s of [-1, 1]) v.add(G.cyl, P.matte, 0x0c0c0c, s * (W / 2 + 0.004), wr, z, 0.62, 0.01, 0.62, 0, Math.PI / 2);
  axles.forEach((z, k) => {
    const w = k === 1 ? ww + 0.1 : ww, x = W / 2 - w / 2 + 0.012;
    v.wheel(x, wr, z, wr, w, k === 0, { hub: 0.62 }); v.wheel(-x, wr, z, wr, w, k === 0, { hub: 0.62 });
  });
  return v.finish(spec, { livery });
}

// 108 ambulance: a white high-roof Force Traveller with red and green bands, frosted windows,
// AMBULANCE mirror-written over the windscreen and a light bar on the roof.
function buildAmbulance(r, opts) {
  const spec = VEHICLE_TYPES.ambulance;
  const v = new VB();
  const L = spec.length, W = spec.width, H = 2.25, base = 0.38, white = opts.color ?? 0xf6f6f4;
  const Lb = L - 0.95, zb = -L / 2 + Lb / 2, zFront = L / 2 - 0.95, roof = base + H;
  v.add(new RoundedBoxGeometry(W, H, Lb, 2, 0.16), P.paint, white, 0, base + H / 2, zb);
  v.add(tapered(W * 0.94, 0.66, 1.0, 0.9, 0.7, -0.14), P.paint, white, 0, base + 0.36, L / 2 - 0.52); // bonnet
  // Bands right round the body, and the 108 branding.
  for (const [y, h, c] of [[base + 0.72, 0.2, 0xd8202a], [base + 0.57, 0.07, 0x1f8a3c]]) {
    v.add(G.box, P.paint, c, 0, y, zb, W + 0.02, h, Lb - 0.1);
    v.add(G.box, P.paint, c, 0, y, -L / 2 - 0.004, W - 0.2, h, 0.02);
  }
  for (const s of [-1, 1]) v.decal('amb', s * (W / 2 + 0.02), base + 1.22, zb - 0.45, 2.2, 0.55, s > 0 ? 'L' : 'R');
  v.decal('amb', 0, base + 1.07, -L / 2 - 0.02, 1.2, 0.3, 'B');
  // Windscreen, cab door windows, frosted rear windows; red cross-hatched rear doors.
  v.add(G.box, P.glass, 0x141a20, 0, base + 1.33, zFront + 0.01, W - 0.2, 0.8, 0.03);
  v.decal('ambFront', 0, base + 1.98, zFront + 0.02, 1.3, 0.17, 'F');
  for (const s of [-1, 1]) {
    v.add(G.box, P.glass, 0x141a20, s * (W / 2 + 0.006), base + 1.37, zFront - 0.45, 0.02, 0.62, 0.75);
    v.add(G.box, P.plastic, 0xd8dde0, s * (W / 2 + 0.006), base + 1.72, zb - 0.45, 0.02, 0.36, 1.6);
    v.add(G.box, P.matte, 0x2a2a2a, s * (W / 2 + 0.005), base + 0.95, zFront - 0.88, 0.008, 1.1, 0.012); // cab door shut line
    v.add(G.box, P.glass, 0x1a2228, s * 0.42, base + 1.62, -L / 2 - 0.01, 0.62, 0.55, 0.02); // rear door windows
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.3), base + 0.42, L / 2 - 0.03, 0.3, 0.14, 0.06);
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.1), base + 0.65, -L / 2 - 0.02, 0.14, 0.32, 0.04);
    v.add(G.box, P.tail, 0xff2020, s * (W / 2 - 0.12), roof - 0.08, -L / 2 - 0.02, 0.16, 0.1, 0.04); // rear beacons
    v.add(G.rbox, P.matte, 0x222222, s * (W / 2 + 0.14), base + 1.25, zFront - 0.05, 0.06, 0.32, 0.12); // mirrors
  }
  v.add(G.box, P.matte, 0x2a2a2a, 0, base + 0.95, -L / 2 - 0.012, 0.012, 1.6, 0.01); // rear door split
  v.add(G.box, P.plastic, 0x1a1a1a, 0, base + 0.4, L / 2 - 0.02, W * 0.4, 0.16, 0.05); // grille
  v.add(G.box, P.matte, 0x2a2a2a, 0, base + 0.1, L / 2 + 0.02, W, 0.2, 0.12);
  v.add(G.box, P.matte, 0x2a2a2a, 0, base + 0.1, -L / 2 - 0.04, W, 0.2, 0.1);
  plate(v, L / 2 + 0.085, base + 0.12, false, 0.5, 1);
  plate(v, -L / 2 - 0.1, base + 0.3, false, 0.5, -1);
  // Light bar on the roof's front edge (the lamps themselves are added by Vehicle).
  const lbz = zFront - 0.3;
  v.add(G.box, P.chrome, 0x222222, 0, roof + 0.05, lbz, W * 0.78, 0.08, 0.3);
  const wr = 0.36, ww = 0.22, wz = zFront, wz2 = zFront - spec.wheelbase;
  for (const z of [wz, wz2]) for (const s of [-1, 1]) v.add(G.cyl, P.matte, 0x0c0c0c, s * (W / 2 + 0.004), wr, z, 0.44, 0.01, 0.44, 0, Math.PI / 2);
  const x = W / 2 - ww / 2 - 0.02;
  const sw = { rim: 'steel', hubColor: 0xb8bcc0 };
  v.wheel(x, wr, wz, wr, ww, true, sw); v.wheel(-x, wr, wz, wr, ww, true, sw);
  v.wheel(x, wr, wz2, wr, ww, false, sw); v.wheel(-x, wr, wz2, wr, ww, false, sw);
  return v.finish(spec, { color: white, lightBar: { y: roof + 0.13, z: lbz, w: W * 0.3 } });
}

// School buses and tempo travellers.
function buildBus(type, r, opts) {
  if (type === 'bus') return buildBmtc(r, opts);
  if (type === 'ksrtc') return buildKsrtc(r, opts);
  if (type === 'ambulance') return buildAmbulance(r, opts);
  const spec = VEHICLE_TYPES[type];
  const v = new VB();
  const L = spec.length, W = spec.width;
  const school = type === 'schoolBus', tempo = type === 'tempo';
  const livery = school ? 'school' : 'tempo';
  const [main, stripe] = { school: [0xf2b800, 0x2a2a2a], tempo: [0xf2f2f2, 0x1c3a7a] }[livery];
  const H = tempo ? 2.2 : 2.9, base = tempo ? 0.35 : 0.4;
  v.add(new RoundedBoxGeometry(W, H, L, 2, tempo ? 0.25 : 0.2), P.paint, main, 0, base + H / 2, 0);
  if (tempo) v.add(tapered(W * 0.96, 0.6, 1.2, 0.9, 0.6, -0.2), P.paint, main, 0, base + 0.55, L / 2 + 0.3);
  v.add(G.box, P.paint, stripe, 0, base + H * 0.28, 0, W + 0.02, 0.3, L - 0.4);
  v.add(G.box, P.glass, 0x1a2228, 0, base + H * 0.7, -0.3, W + 0.03, H * 0.34, L - 1.6);
  for (let z = -L / 2 + 1.5; z < L / 2 - 1; z += tempo ? 1.0 : 1.3) for (const s of [-1, 1]) v.add(G.box, P.paint, main, s * (W / 2 + 0.017), base + H * 0.7, z, 0.01, H * 0.34, 0.08);
  v.add(G.box, P.glass, 0x1a2228, 0, base + H * 0.62, L / 2 + 0.005, W - 0.2, H * 0.5, 0.04);
  v.add(G.box, P.glass, 0x1a2228, 0, base + H * 0.75, -L / 2 - 0.005, W - 0.4, H * 0.3, 0.04);
  if (school) {
    v.add(G.box, P.matte, 0x2a2a2a, W / 2 + 0.01, base + H * 0.45, L / 2 - 1.2, 0.03, H * 0.8, 1.1); // kerb-side door
    v.add(G.box, P.plastic, 0xd8d8d8, 0, base + H + 0.12, -1, 1.6, 0.25, 3); // roof AC unit
  }
  v.add(G.box, P.matte, 0x222222, 0, base + 0.15, L / 2 + 0.05, W, 0.35, 0.15);
  v.add(G.box, P.matte, 0x222222, 0, base + 0.15, -L / 2 - 0.05, W, 0.35, 0.15);
  for (const s of [-1, 1]) {
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.35), base + 0.45, L / 2 + 0.02, 0.3, 0.16, 0.04);
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.25), base + 0.55, -L / 2 - 0.02, 0.2, 0.3, 0.04);
    v.add(G.rbox, P.matte, 0x222222, s * (W / 2 + 0.2), base + H * 0.7, L / 2 - 0.2, 0.08, 0.4, 0.06); // mirrors
  }
  plate(v, L / 2 + 0.09, base + 0.1, !school || true, 0.55, 1);
  if (school) { v.decal('school', W / 2 + 0.02, base + H * 0.42, 0, 2.6, 0.62, 'L'); v.decal('school', -W / 2 - 0.02, base + H * 0.42, 0, 2.6, 0.62, 'R'); v.decal('school', 0, base + H * 0.95, L / 2 + 0.03, 1.6, 0.38, 'F'); }
  const wr = tempo ? 0.38 : 0.5, ww = tempo ? 0.24 : 0.32;
  const wz = spec.wheelbase / 2 + (tempo ? 0.1 : 0.2), wz2 = -spec.wheelbase / 2 + (tempo ? 0.1 : 0.2);
  const bw = tempo ? { rim: 'steel', hubColor: 0xb8bcc0 } : {};
  v.wheel(W / 2 - 0.3, wr, wz, wr, ww, true, bw); v.wheel(-W / 2 + 0.3, wr, wz, wr, ww, true, bw);
  v.wheel(W / 2 - 0.3, wr, wz2, wr, ww + 0.1, false, bw); v.wheel(-W / 2 + 0.3, wr, wz2, wr, ww + 0.1, false, bw);
  return v.finish(spec, { livery });
}

// Lorries, water tankers and Tata Ace-style mini trucks.
function buildTruck(type, r, opts) {
  const spec = VEHICLE_TYPES[type];
  const v = new VB();
  const L = spec.length, W = spec.width;
  const mini = type === 'miniTruck', tanker = type === 'tanker';
  const cabCol = opts.color ?? (mini ? pick([0xf2f2f2, 0xe8e0d0, 0x2a6ab0], r) : pick([0xd06a1a, 0x2a6ab0, 0xc0182a, 0x2a8a4a, 0xf2c200], r));
  const cabL = mini ? 1.25 : 2.0, cabH = mini ? 1.25 : 1.9, base = mini ? 0.35 : 0.6;
  const cz = L / 2 - cabL / 2;
  v.add(G.rbox, P.paint, cabCol, 0, base + cabH / 2, cz, W, cabH, cabL);
  v.add(G.box, P.glass, 0x1a2228, 0, base + cabH * 0.72, L / 2 + 0.005, W * 0.86, cabH * 0.36, 0.04, -0.08);
  for (const s of [-1, 1]) v.add(G.box, P.glass, 0x1a2228, s * (W / 2 + 0.005), base + cabH * 0.7, cz + 0.1, 0.02, cabH * 0.32, cabL * 0.5);
  if (!mini) {
    // Painted truck art: a garland of colour across the cab top, chrome grille, mud flaps.
    v.add(G.box, P.paint, 0xf2c200, 0, base + cabH + 0.15, cz + 0.2, W * 1.02, 0.3, cabL * 0.8);
    for (let k = 0; k < 6; k++) v.add(G.box, P.paint, [0xc0182a, 0x18a050, 0x2a4ac0][k % 3], -W / 2 + 0.2 + k * (W - 0.4) / 5, base + cabH + 0.3, cz + cabL * 0.42, 0.18, 0.12, 0.05);
    v.add(G.box, P.chrome, 0xd0d0d0, 0, base + 0.5, L / 2 + 0.01, W * 0.7, 0.5, 0.04);
  }
  const bedL = L - cabL - 0.2, bz = -L / 2 + bedL / 2;
  v.add(G.box, P.matte, 0x2a2a2a, 0, base + 0.05, bz, W * 0.8, 0.2, bedL + 0.2); // chassis
  if (tanker) {
    const t = new THREE.CylinderGeometry(1, 1, 1, 18); t.rotateX(Math.PI / 2);
    v.add(t, P.paint, opts.tankColor ?? pick([0x2a6ab0, 0xe8e0d0, 0x2a8a4a], r), 0, base + 1.15, bz, W * 0.46, 0.95, bedL);
    v.decal('water', W * 0.47, base + 1.2, bz, 3.2, 0.8, 'L');
    v.decal('water', -W * 0.47, base + 1.2, bz, 3.2, 0.8, 'R');
  } else {
    const bedCol = mini ? cabCol : pick([0x2a6ab0, 0xd06a1a, 0x2a8a4a], r);
    const sideH = mini ? 0.45 : 1.3;
    v.add(G.box, P.matte, 0x5a4a3a, 0, base + 0.2, bz, W, 0.1, bedL);
    for (const s of [-1, 1]) v.add(G.box, P.paint, bedCol, s * W / 2, base + 0.25 + sideH / 2, bz, 0.05, sideH, bedL);
    v.add(G.box, P.paint, bedCol, 0, base + 0.25 + sideH / 2, -L / 2 + 0.03, W, sideH, 0.05);
    // Load under a tarp.
    v.add(G.rboxS, P.cloth, pick([0x2a4a8a, 0x8a6a4a, 0x3a6a3a, 0xd0b080, 0xb02a2a], r), 0, base + 0.25 + sideH * 0.7, bz, W * 0.95, sideH * (mini ? 1.3 : 1.0), bedL * 0.95);
    if (!mini) v.decal('hornOk', 0, base + 0.55, -L / 2 - 0.01, 1.8, 0.45, 'B');
  }
  for (const s of [-1, 1]) {
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.3), base + 0.35, L / 2 + 0.02, 0.24, 0.14, 0.04);
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.2), base + 0.3, -L / 2 - 0.04, 0.18, 0.14, 0.04);
  }
  plate(v, -L / 2 - 0.06, base + 0.15, true, 0.5, -1);
  plate(v, L / 2 + 0.05, base + 0.2, true, 0.5, 1);
  const wr = mini ? 0.3 : 0.52, ww = mini ? 0.18 : 0.32;
  const wz = L / 2 - cabL * 0.55, wz2 = wz - spec.wheelbase;
  v.wheel(W / 2 - 0.25, wr, wz, wr, ww, true); v.wheel(-W / 2 + 0.25, wr, wz, wr, ww, true);
  v.wheel(W / 2 - 0.25, wr, wz2, wr, ww + 0.12, false); v.wheel(-W / 2 + 0.25, wr, wz2, wr, ww + 0.12, false);
  return v.finish(spec, { color: cabCol });
}

// BBMP garbage compactor: a white cab-over cab and a green compactor body with its tipping
// hopper at the back, hydraulic rams and a few bags that didn't quite make it in.
function buildGarbage(r, opts) {
  const spec = VEHICLE_TYPES.garbage;
  const v = new VB();
  const L = spec.length, W = spec.width, base = 0.55;
  const cabL = 1.6, cabH = 1.8, cz = L / 2 - cabL / 2, cabCol = opts.color ?? 0xf2f2f0;
  const green = 0x1f8a3c, dark = 0x166a2e;
  v.add(G.rbox, P.paint, cabCol, 0, base + cabH / 2, cz, W, cabH, cabL);
  v.add(G.box, P.glass, 0x1a2228, 0, base + cabH * 0.7, L / 2 + 0.005, W * 0.86, cabH * 0.38, 0.04, -0.06);
  v.add(G.box, P.paint, green, 0, base + cabH * 0.36, L / 2 + 0.006, W * 0.96, 0.12, 0.03);
  v.add(G.box, P.plastic, 0x1a1a1a, 0, base + cabH * 0.2, L / 2 + 0.01, W * 0.5, 0.2, 0.04); // grille
  for (const s of [-1, 1]) {
    v.add(G.box, P.glass, 0x1a2228, s * (W / 2 + 0.005), base + cabH * 0.68, cz + 0.15, 0.02, cabH * 0.34, cabL * 0.55);
    v.add(G.box, P.paint, green, s * (W / 2 + 0.006), base + cabH * 0.36, cz, 0.02, 0.12, cabL - 0.1);
    v.add(G.rbox, P.matte, 0x222222, s * (W / 2 + 0.15), base + cabH * 0.65, L / 2 - 0.15, 0.06, 0.38, 0.1); // mirrors
  }
  // Compactor body with a white band and the BBMP panel.
  const bz0 = L / 2 - cabL - 0.1, bodyL = 3.25, bz = bz0 - bodyL / 2, bH = 1.95, by = base + 0.25;
  v.add(G.box, P.matte, 0x2a2a2a, 0, base + 0.05, -0.2, W * 0.8, 0.22, L - 0.6); // chassis
  v.add(new RoundedBoxGeometry(W, bH, bodyL, 2, 0.28), P.paint, green, 0, by + bH / 2, bz);
  v.add(G.box, P.paint, 0xf2f2f0, 0, by + 0.42, bz, W + 0.02, 0.2, bodyL - 0.3);
  for (const s of [-1, 1]) v.decal('bbmp', s * (W / 2 + 0.02), by + 1.28, bz, 2.3, 0.58, s > 0 ? 'L' : 'R');
  // Tipping hopper: its back slopes in towards the top; the loading mouth is low at the back.
  const hz = bz - bodyL / 2 - 0.55;
  v.add(tapered(W * 0.97, bH + 0.1, 1.1, 1, 0.55, 0.24), P.paint, dark, 0, by + (bH + 0.1) / 2 - 0.05, hz);
  v.add(G.box, P.matte, 0x111111, 0, by + 0.45, hz - 0.5, W * 0.8, 0.5, 0.12);
  for (const c of [0x1a1a1a, 0x2a4a9a, 0x3a3a3a]) v.add(G.rboxS, P.plastic, c, (r() - 0.5) * 1.2, by + 0.68, hz - 0.5, 0.36, 0.28, 0.3);
  for (const s of [-1, 1]) {
    v.add(G.cyl, P.chrome, 0xc8c8c8, s * (W / 2 + 0.03), by + 1.0, hz + 0.25, 0.05, 1.3, 0.05, 0.6); // hydraulic rams
    v.add(G.box, P.head, 0xfff8e0, s * (W / 2 - 0.3), base + 0.35, L / 2 + 0.02, 0.26, 0.14, 0.04);
    v.add(G.box, P.tail, 0xc81010, s * (W / 2 - 0.15), by + 0.2, hz - 0.6, 0.14, 0.22, 0.04);
  }
  v.add(G.box, P.matte, 0x222222, 0, base + 0.15, L / 2 + 0.05, W, 0.3, 0.12);
  plate(v, L / 2 + 0.115, base + 0.2, true, 0.5, 1);
  plate(v, hz - 0.62, by + 0.05, true, 0.5, -1);
  const wr = 0.48, ww = 0.3, wz = L / 2 - 0.9, wz2 = wz - spec.wheelbase;
  v.wheel(W / 2 - 0.24, wr, wz, wr, ww, true); v.wheel(-W / 2 + 0.24, wr, wz, wr, ww, true);
  v.wheel(W / 2 - 0.27, wr, wz2, wr, ww + 0.12, false); v.wheel(-W / 2 + 0.27, wr, wz2, wr, ww + 0.12, false);
  return v.finish(spec, { color: cabCol });
}

export function buildVehicleModel(type, r = Math.random, opts = {}) {
  // The traffic-cars pack: a share of each type it covers (all of the ones only it has), unless
  // a particular model, colour or livery was asked for.
  const pack = packTemplates(type);
  if (opts.pack) { const t = pack.find((q) => q.name === opts.pack); if (t) return buildPackModel(t, VEHICLE_TYPES[type]); }
  if (pack.length && !opts.model && opts.color == null && !opts.livery && !opts.pink && (!(type in PACK_SHARE) || r() < PACK_SHARE[type])) {
    return buildPackModel(pack[Math.floor(r() * pack.length)], VEHICLE_TYPES[type]);
  }
  switch (type) {
    case 'luxury': return buildCar('sedan', r, opts, VEHICLE_TYPES.luxury);
    case 'evCar': return buildCar('hatch', r, opts, VEHICLE_TYPES.evCar);
    case 'policeVan': return buildCar('suv', r, opts, VEHICLE_TYPES.policeVan);
    case 'evMini': return buildCar('hatch', r, opts, VEHICLE_TYPES.evMini);
    case 'cityBus': return buildBus('bus', r, opts);
    case 'fireTruck': return buildTruck('lorry', r, opts);
    case 'auto': case 'goodsAuto': return buildAuto(type, r, opts);
    case 'scooter': case 'delivery': case 'bike': case 'sportBike': return buildTwoWheeler(type, r, opts);
    case 'bus': case 'schoolBus': case 'tempo': case 'ksrtc': case 'ambulance': return buildBus(type, r, opts);
    case 'garbage': return buildGarbage(r, opts);
    case 'lorry': case 'tanker': case 'miniTruck': return buildTruck(type, r, opts);
    default: return buildCar(type, r, opts);
  }
}

export { textTexture };
