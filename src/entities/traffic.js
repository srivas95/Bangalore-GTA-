// AI traffic: a dense population streamed around the player that follows the road graph,
// keeps LEFT, obeys (mostly) the signals and honks a lot. Cars and buses keep to their lanes;
// autos and two-wheelers ignore lane markings, weave across the carriageway, squeeze through
// gaps and now and then ride on the wrong side of the road. Everyone wades through floods.
// They also crash: a vehicle waits before crossing the path of someone already in a junction,
// but when two do meet hard enough they dent each other and the lighter one is knocked loose.
import { Vehicle, damageFromSpeed } from './vehicle.js';
import { mulberry32 } from '../world/textures.js';
import { LANE_W } from '../config.js';

const rng = mulberry32(4242);
const BASE_MIX = {
  scooter: 0.2, delivery: 0.07, bike: 0.06, sportBike: 0.03, auto: 0.16, goodsAuto: 0.03, hatch: 0.1, sedan: 0.06, taxi: 0.07,
  suv: 0.05, tempo: 0.025, miniTruck: 0.03, bus: 0.055, schoolBus: 0.015, lorry: 0.015, tanker: 0.012, hoysala: 0.008,
  van: 0.025, ksrtc: 0.012, garbage: 0.006, ambulance: 0.004,
  // (From the traffic-cars pack.)
  luxury: 0.012, cityBus: 0.02, evCar: 0.012, evMini: 0.01, policeVan: 0.004, fireTruck: 0.003,
};
const HEAVY = new Set(['bus', 'schoolBus', 'lorry', 'tanker', 'tempo', 'goodsAuto', 'miniTruck', 'ksrtc', 'garbage', 'cityBus', 'fireTruck']);
const AUTOS = new Set(['auto', 'goodsAuto']);
const CELL = 24;
const LONGEST = 6.5; // half the length of the longest vehicle, and a bit

function pickType(hour, industrial) {
  const mix = { ...BASE_MIX };
  const night = hour < 6 || hour >= 22;
  // Lorries are banned from the city by day, so they come out at night (and live in Peenya).
  if (night) { mix.lorry *= 4; mix.tanker *= 2; mix.schoolBus = 0; mix.delivery *= 1.5; }
  if (hour < 7 || hour > 18) mix.schoolBus = 0;
  if (industrial) { mix.lorry *= 4; mix.goodsAuto *= 3; mix.miniTruck *= 3; mix.tempo *= 2; }
  let total = 0;
  for (const k in mix) total += mix[k];
  let r = rng() * total;
  for (const k in mix) { if ((r -= mix[k]) <= 0) return k; }
  return 'hatch';
}

export class Traffic {
  constructor(scene, layout, signals) {
    this.scene = scene;
    this.layout = layout;
    this.signals = signals;
    this.agents = [];
    this.pool = new Map();
    this.target = 170;
    this.radius = 380;
    this.grid = new Map();
    this.freeCells = [];
    this.nearEdges = [];
    this.edgeTimer = 0;
  }

  // Edges with at least one end within range of the player.
  refreshNearEdges(focus) {
    const r = this.radius + 60;
    this.nearEdges = this.layout.edges.filter((e) => Math.min(Math.hypot(e.from.x - focus.x, e.from.z - focus.z), Math.hypot(e.to.x - focus.x, e.to.z - focus.z)) < r);
  }

  // Build a stock of vehicles up front so the first seconds of play don't stutter.
  prewarm(n, hour = 12) {
    for (let k = 0; k < n; k++) {
      const type = pickType(hour, false);
      const list = this.pool.get(type) || [];
      list.push(new Vehicle(type, { rng, rider: true, pink: type === 'hoysala' && rng() < 0.25 }));
      this.pool.set(type, list);
    }
  }

  // Reuse pooled vehicles. Building a new one is costly (a long hitch on a phone), so at most one
  // every half second; meanwhile spawn() just picks a type that's in the pool.
  acquire(type, build = true) {
    const list = this.pool.get(type);
    if (list && list.length) return list.pop();
    if (!build || this.builtThisFrame >= 1 || this.buildCd > 0) return null;
    this.builtThisFrame++;
    this.buildCd = 0.5;
    return new Vehicle(type, { rng, rider: true, pink: type === 'hoysala' && rng() < 0.25 });
  }

  spawn(world, initial = false) {
    const focus = world.focus;
    const edges = this.nearEdges;
    if (!edges.length) return null;
    // Pooled vehicles first; a new one is built only if a dozen tries found nothing in the pool
    // (and then rarely once the streets are mostly full).
    const short = this.agents.length < this.target * (world.trafficScale ?? 1) * 0.8;
    for (let tries = 0; tries < 13; tries++) {
      const build = tries === 12 && (initial || short || this.buildCd < -2);
      if (tries === 12 && !build) break;
      const e = edges[Math.floor(rng() * edges.length)];
      const blk = this.layout.blockAt(e.from.x, e.from.z);
      const type = pickType(world.hour ?? 12, blk.zone === 'industrial');
      const lane = this.chooseLane(e, type);
      const path = this.edgePath(e, lane);
      const s = rng() * Math.max(0, path.length - 8);
      const p = sample(path, s);
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (d > this.radius || d < (initial ? 25 : 140)) continue;
      if (this.occupied(p.x, p.z, 9)) continue;
      const v = this.acquire(type, build);
      if (!v) continue;
      return this.addAgent(v, e, lane, path, s, p);
    }
    return null;
  }

  addAgent(v, e, lane, path, s, p) {
    const type = v.type;
    v.x = p.x; v.z = p.z; v.heading = p.h; v.y = 0; v.vx = v.vz = 0;
    v.driver = 'ai';
    v.stalled = false;
    if (!v.rider) v.addRider(rng);
    this.scene.add(v.group);
    const two = v.spec.twoWheeler;
    const erratic = two || AUTOS.has(type);
    const a = {
      id: (this.nextId = (this.nextId || 0) + 1), // the newer of two level vehicles gives way
      v, edge: e, lane, path, s, speed: 0, turning: false,
      cruise: v.spec.maxSpeed * (two ? 0.55 : HEAVY.has(type) ? 0.5 : 0.45) * (0.8 + rng() * 0.4),
      stuck: 0, ghost: 0, honkCd: rng() * 3, lat: 0, latTarget: 0, latVel: 0, stunned: 0,
      jumper: rng() < (two ? 0.3 : type === 'auto' ? 0.25 : HEAVY.has(type) ? 0.05 : 0.1),
      impatience: rng(),
      // Lane-ignoring weavers, and the ones who'll happily ride against the traffic.
      erratic, weaveT: rng() * 2, surge: 1, surgeT: rng() * 4,
      wrongProne: erratic && rng() < (two ? 0.3 : 0.18), wrong: false, wrongNow: false,
      // Hired autos and route buses: the edges still to drive (else wander), a stop to pull in
      // at {edge, s}, held at a standstill, and never despawned while the player needs them.
      route: null, stop: null, stopped: false, hold: false, keep: false,
      // In a hurry (a hired auto with the player aboard): no dawdling, fast corners, hard acceleration.
      rush: false,
      // The next turn, chosen before the stop line so it can wait for a clear junction.
      plan: null, occNode: null, fromEdge: null, junctionWait: 0, forced: false,
    };
    if (erratic) {
      const [lo, hi] = this.band(a);
      a.lat = a.latTarget = lo + rng() * (hi - lo);
    }
    this.agents.push(a);
    this.addToGrid(a);
    return a;
  }

  // A vehicle of this type on a given road, `s` metres along its lane (hired autos and route
  // buses). Built straight away if the pool has none.
  spawnOn(type, e, s) {
    const lane = this.chooseLane(e, type);
    const path = this.edgePath(e, lane);
    s = Math.max(0, Math.min(path.length - 1, s));
    const list = this.pool.get(type);
    const v = list && list.length ? list.pop() : new Vehicle(type, { rng, rider: true });
    return this.addAgent(v, e, lane, path, s, sample(path, s));
  }

  // Where to sit across the carriageway to pull in at the kerb.
  kerbLat(a) {
    const [, hi] = this.band(a);
    return hi - Math.max(0, a.v.spec.width / 2 - 0.55);
  }

  chooseLane(e, type, fromTurn = false) {
    const n = e.road.lanes;
    if (n === 1) return 0;
    // Buses and lorries hug the kerb (outer lane); others pick freely.
    let lane = HEAVY.has(type) ? n - 1 : Math.floor(rng() * n);
    // Vehicles turning onto a flyover approach stay off the flyover lane.
    if (e.flyover && fromTurn && lane === 0) lane = 1;
    return lane;
  }

  // Lateral range (relative to the agent's lane centre) of its own side of the carriageway.
  band(a) {
    const r = a.edge.road, half = (r.median || 0) / 2, off = this.layout.laneOffset(r, a.lane);
    let lo = half + 0.7, hi = half + r.lanes * LANE_W - 0.75;
    // Flyover approaches: the inner lane climbs the deck, so stay on whichever side you're on.
    if (a.edge.flyover) {
      if (a.lane === 0) hi = half + LANE_W - 0.6;
      else lo = half + LANE_W + 0.6;
    }
    return [lo - off, Math.max(lo, hi) - off];
  }

  // The oncoming side of an undivided road, for riding against the traffic.
  wrongBand(a) {
    const r = a.edge.road, off = this.layout.laneOffset(r, a.lane);
    return [-(r.lanes * LANE_W - 0.7) - off, -0.8 - off];
  }

  // Start a wrong-side run along this road? Only on undivided roads with room to do it.
  maybeGoWrong(a) {
    a.wrong = false;
    const r = a.edge.road;
    if (!a.wrongProne || r.median || a.edge.flyover || a.path.length < 90 || rng() > 0.4) return;
    a.wrong = true;
    const [lo, hi] = this.wrongBand(a);
    // Most hug the far kerb; a few ride the centre line.
    a.latTarget = rng() < 0.7 ? lo + rng() * 0.8 : hi - rng() * 0.8;
    a.weaveT = 3 + rng() * 3;
  }

  edgePath(e, lane) {
    const L = this.layout;
    const off = L.laneOffset(e.road, lane);
    const lx = e.dir.z, lz = -e.dir.x;
    const a = Math.min(e.cutFrom + 1.5, e.len * 0.45);
    const b = Math.min(e.cutTo + 1.5, e.len * 0.45);
    const p0 = { x: e.from.x + e.dir.x * a + lx * off, z: e.from.z + e.dir.z * a + lz * off };
    const p1 = { x: e.to.x - e.dir.x * b + lx * off, z: e.to.z - e.dir.z * b + lz * off };
    return makePath([p0, p1]);
  }

  turnPath(from, d1, e2, lane2) {
    const start = from.points[from.points.length - 1];
    const next = this.edgePath(e2, lane2);
    const end = next.points[0];
    // Control point where the two lanes' lines meet (or halfway, for a near-straight run).
    let cx = (start.x + end.x) / 2, cz = (start.z + end.z) / 2;
    const det = d1.x * -e2.dir.z - d1.z * -e2.dir.x;
    if (Math.abs(det) > 0.25) {
      const rx = end.x - start.x, rz = end.z - start.z;
      const t = (rx * -e2.dir.z - rz * -e2.dir.x) / det;
      const gap = Math.hypot(rx, rz);
      if (t > 0 && t < gap * 1.5) { cx = start.x + d1.x * t; cz = start.z + d1.z * t; }
    }
    const pts = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8, u = 1 - t;
      pts.push({ x: u * u * start.x + 2 * u * t * cx + t * t * end.x, z: u * u * start.z + 2 * u * t * cz + t * t * end.z });
    }
    return { turn: makePath(pts), next };
  }

  chooseNext(a) {
    if (a.route) {
      const next = a.route[0];
      if (next && next.from === a.edge.to) { a.route.shift(); return next; }
      if (next) a.route = null; // knocked off the route: wander from here
    }
    const node = a.edge.to;
    let opts = node.out.filter((e) => e.to !== a.edge.from);
    if (!opts.length) opts = node.out;
    let straight = null, bd = 0.85;
    for (const e of opts) { const d = e.dir.x * a.edge.dir.x + e.dir.z * a.edge.dir.z; if (d > bd) { bd = d; straight = e; } }
    // On the flyover lane you can only go straight over the junction.
    if (a.edge.flyover && a.lane === 0 && straight && straight.flyover) return straight;
    if (straight && rng() < 0.45) return straight;
    return opts[Math.floor(rng() * opts.length)];
  }

  // Pick the next road and the curve onto it.
  planTurn(a) {
    const route = a.route; // (a new route set after this, by a hired auto's fare, means re-plan)
    const e2 = this.chooseNext(a);
    const straight = e2.dir.x * a.edge.dir.x + e2.dir.z * a.edge.dir.z > 0.85;
    const lane2 = straight && e2.road.lanes === a.edge.road.lanes ? a.lane : this.chooseLane(e2, a.v.type, !straight);
    const { turn, next } = this.turnPath(a.path, a.edge.dir, e2, lane2);
    return { e2, lane2, turn, next, route, path: a.path };
  }

  leaveJunction(a) {
    a.appNode?.app?.delete(a);
    a.appNode = null;
    const occ = a.occNode?.occ;
    if (occ) { const i = occ.indexOf(a); if (i >= 0) occ.splice(i, 1); }
    a.occNode = null;
  }

  // Can `a` start its planned turn, or would it cut across someone already in the junction?
  junctionClear(a) {
    const occ = a.edge.to.occ;
    if (!occ || !occ.length) return true;
    const mine = a.plan.turn.points, w = a.v.spec.width / 2;
    for (let n = occ.length - 1; n >= 0; n--) {
      const o = occ[n];
      // (Moved on without leaving, e.g. a ride skipped ahead: no longer in this junction.)
      if (!o.turning || o.occNode !== a.edge.to || o.v.driver !== 'ai') { occ.splice(n, 1); continue; }
      if (o === a || o.fromEdge === a.edge) continue; // following them through: gapAhead's job
      if (o.s > o.path.length - o.v.spec.length * 0.5) continue; // all but out
      const pts = o.path.points, reach = w + o.v.spec.width / 2 + (a.erratic && o.erratic ? 0.2 : 0.7);
      // Only the part of their curve still ahead of them matters.
      for (let i = Math.max(0, Math.floor((o.s / o.path.length) * (pts.length - 1)) - 1); i < pts.length - 1; i++) {
        for (let k = 0; k < mine.length - 1; k++) if (segSegDist(pts[i], pts[i + 1], mine[k], mine[k + 1]) < reach) return false;
      }
    }
    return true;
  }

  // Someone on another approach who'll reach the junction first, on a crossing line, has the right of way.
  approachClear(a) {
    const app = a.edge.to.app;
    if (!app || app.size < 2) return true;
    const myT = (a.path.length - a.s) / Math.max(0.5, a.speed), mine = a.plan.turn.points, w = a.v.spec.width / 2;
    for (const o of app) {
      if (o === a || o.edge === a.edge || o.turning || !o.plan || o.v.driver !== 'ai' || o.edge.to !== a.edge.to) continue;
      const left = o.path.length - o.s;
      if (left > 12 || o.junctionWait > 0) continue; // far off, or itself waiting
      const t = left / Math.max(0.5, o.speed);
      if (t > myT || (t === myT && o.id > a.id)) continue;
      const pts = o.plan.turn.points, reach = w + o.v.spec.width / 2 + 0.5;
      for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < mine.length - 1; k++) if (segSegDist(pts[i], pts[i + 1], mine[k], mine[k + 1]) < reach) return false;
    }
    return true;
  }

  // Is there room on the road out of the junction for this vehicle?
  exitClear(a) {
    const next = a.plan.next, need = a.v.spec.length + 1.5;
    const p = sample(next, Math.min(next.length, need * 0.6)), r = need * 0.6;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = this.grid.get(this.key(p.x + i * CELL, p.z + j * CELL));
      if (l) for (const b of l) if (b !== a && b.speed < 2 && Math.abs(b.v.x - p.x) < r && Math.abs(b.v.z - p.z) < r && b.edge === a.plan.e2) return false;
    }
    return true;
  }

  advance(a) {
    if (a.turning) {
      this.leaveJunction(a);
      a.turning = false;
      a.path = a.nextPath;
      a.s = 0;
      if (a.erratic) {
        a.weaveT = 0;
        this.maybeGoWrong(a);
      }
      return;
    }
    a.forced = a.junctionWait >= 10 && !!a.plan && !this.junctionClear(a); // gave up waiting: noses in at a crawl
    a.junctionWait = 0;
    this.leaveJunction(a);
    const plan = a.plan && a.plan.route === a.route && a.plan.path === a.path ? a.plan : this.planTurn(a);
    const { e2, lane2, turn, next } = plan;
    a.plan = null;
    a.fromEdge = a.edge;
    const node = a.edge.to;
    (node.occ || (node.occ = [])).push(a);
    a.occNode = node;
    a.edge = e2;
    a.lane = lane2;
    a.path = turn;
    a.nextPath = next;
    a.turning = true;
    a.s = 0;
    // Through the junction, stay roughly on the turning line.
    a.wrong = false;
    a.latTarget = Math.max(-1.2, Math.min(1.2, a.latTarget));
  }

  release(a) {
    const i = this.agents.indexOf(a);
    if (i >= 0) this.agents.splice(i, 1);
    this.leaveJunction(a);
    a.plan = null;
    a.v.driver = null;
    const fx = Math.sin(a.v.heading), fz = Math.cos(a.v.heading);
    a.v.vx = fx * a.speed; a.v.vz = fz * a.speed;
    return a.v;
  }

  despawn(a) {
    const i = this.agents.indexOf(a);
    if (i >= 0) this.agents.splice(i, 1);
    this.leaveJunction(a);
    a.plan = null;
    this.scene.remove(a.v.group);
    a.v.siren = false;
    a.v.repair(); // back to the pool showroom-fresh
    const list = this.pool.get(a.v.type) || [];
    if (list.length < 30) { list.push(a.v); this.pool.set(a.v.type, list); }
    else {
      a.v.group.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.skeleton?.dispose(); } });
    }
  }

  findAgent(vehicle) {
    return this.agents.find((a) => a.v === vehicle);
  }

  // ---------- spatial hash ----------
  key(x, z) { return (Math.floor(x / CELL) * 73856093) ^ (Math.floor(z / CELL) * 19349663); }
  addToGrid(a) {
    const k = this.key(a.v.x, a.v.z);
    let l = this.grid.get(k);
    if (!l) this.grid.set(k, (l = this.freeCells.pop() || []));
    l.push(a);
  }
  // Empty a grid, keeping its lists for the next one (it's rebuilt twice a frame).
  clearCells(grid) {
    for (const l of grid.values()) { l.length = 0; this.freeCells.push(l); }
    grid.clear();
  }
  rebuildGrid() {
    this.clearCells(this.grid);
    for (const a of this.agents) this.addToGrid(a);
  }
  occupied(x, z, r) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const l = this.grid.get(this.key(x + dx * CELL, z + dz * CELL));
      if (l) for (const b of l) if (Math.abs(b.v.x - x) < r && Math.abs(b.v.z - z) < r) return true;
    }
    return false;
  }

  // Is a vehicle level with `a` on side `dir` (+1: towards +lat), close enough that moving that
  // way would run into it?
  alongside(a, dir) {
    const v = a.v;
    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    const myHalf = v.spec.width / 2, halfLen = v.spec.length / 2;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = this.grid.get(this.key(v.x + i * CELL, v.z + j * CELL));
      if (!l) continue;
      for (let n = 0; n < l.length; n++) {
        const b = l[n];
        if (b === a) continue;
        const bv = b.v;
        if (Math.abs(bv.y - v.y) > 2.5) continue;
        const dx = bv.x - v.x, dz = bv.z - v.z;
        const side = (dx * fz - dz * fx) * dir; // distance out on that side
        if (side <= 0 || side > myHalf + bv.spec.width / 2 + 0.35) continue;
        if (Math.abs(dx * fx + dz * fz) < halfLen + bv.spec.length / 2 + 0.2) return true;
      }
    }
    return false;
  }

  // The obstacles (parked and player vehicles' circles, people, cows) by grid cell. There are
  // hundreds in town and every vehicle looks ahead several times a frame, so nobody walks the lot.
  gridObstacles(obstacles) {
    const g = this.obsGrid || (this.obsGrid = new Map());
    this.clearCells(g);
    for (let n = 0; n < obstacles.length; n++) {
      const o = obstacles[n], k = this.key(o.x, o.z);
      o.ord = n;
      let l = g.get(k);
      if (!l) g.set(k, (l = this.freeCells.pop() || []));
      l.push(o);
    }
  }

  // Everything that could matter to `a` within `look`, at any lateral offset up to `slack` from its
  // own, for gapAhead() to measure: one walk over the grid, however many offsets are then tried.
  // ghost 1: breaking a deadlock, so crossing and oncoming traffic is ignored (but never the vehicle
  // in front going the same way); ghost 2: a last resort after a long jam, ignoring all traffic.
  lookAhead(a, look, slack = 0, ghost = 0) {
    const v = a.v;
    const S = this._look || (this._look = { a: null, look: 0, ghost: 0, fx: 0, fz: 0, n: 0, b: [], dot: new Float64Array(1024), obs: [] });
    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    const lx = fz, lz = -fx;
    S.a = a; S.look = look; S.ghost = ghost; S.fx = fx; S.fz = fz;
    const myHalf = v.spec.width / 2, halfLen = v.spec.length / 2;
    let count = 0;
    // Cells wholly behind or to the side can't hold anything relevant. (The half-size of a cell as
    // seen along either axis, plus a little for what moved since the grid was built.)
    const half = (CELL / 2) * (Math.abs(fx) + Math.abs(fz)) + 3;
    const cx = Math.floor(v.x / CELL), cz = Math.floor(v.z / CELL);
    const sideMax = myHalf + slack + LONGEST + 0.5, backMax = halfLen + LONGEST;
    if (ghost !== 2) {
      const span = Math.ceil((look + 8) / CELL);
      for (let i = -span; i <= span; i++) for (let j = -span; j <= span; j++) {
        const rx = (cx + i + 0.5) * CELL - v.x, rz = (cz + j + 0.5) * CELL - v.z;
        if (Math.abs(rx * lx + rz * lz) > sideMax + half || rx * fx + rz * fz < -backMax - half) continue;
        const l = this.grid.get(this.key(v.x + i * CELL, v.z + j * CELL));
        if (!l) continue;
        for (let n = 0; n < l.length; n++) {
          const b = l[n];
          if (b === a) continue;
          const bv = b.v;
          const dx = bv.x - v.x, dz = bv.z - v.z, ahead = dx * fx + dz * fz;
          if (Math.abs(dx * lx + dz * lz) > sideMax || ahead < -backMax || ahead > look + b.speed * 2 + 0.1) continue;
          if (Math.abs(bv.y - v.y) > 2.5) continue;
          const dot = Math.sin(bv.heading) * fx + Math.cos(bv.heading) * fz;
          if (ghost && dot < 0.7) continue;
          // Oncoming traffic only matters when someone is on the wrong side, or inside a junction,
          // where two turning lines can meet nose to nose (unseen, they'd shove into each other
          // there for ever and hold up every approach).
          if (dot < -0.7 && !a.wrongNow && !b.wrongNow && !a.turning && !b.turning) continue;
          S.b[count] = b; S.dot[count++] = dot;
        }
      }
    }
    S.n = count;
    const obs = S.obs;
    let m = 0;
    const span = Math.ceil((look + slack + 8) / CELL), wide = myHalf + slack + 2;
    for (let i = -span; i <= span; i++) for (let j = -span; j <= span; j++) {
      const rx = (cx + i + 0.5) * CELL - v.x, rz = (cz + j + 0.5) * CELL - v.z;
      if (Math.abs(rx * lx + rz * lz) > wide + half || rx * fx + rz * fz < -half) continue;
      const l = this.obsGrid.get(this.key(v.x + i * CELL, v.z + j * CELL));
      if (!l) continue;
      for (let n = 0; n < l.length; n++) {
        const o = l[n];
        if (ghost && !o.isPlayer) continue;
        const dx = o.x - v.x, dz = o.z - v.z, ahead = dx * fx + dz * fz;
        if (ahead < -0.1 || ahead > look + 0.1 || Math.abs(dx * lx + dz * lz) > wide + o.r) continue;
        if (Math.abs((o.y ?? v.y) - v.y) > 2.5) continue;
        // In the order they were listed, so equal gaps always pick the same blocker.
        let k = m++;
        while (k > 0 && obs[k - 1].ord > o.ord) { obs[k] = obs[k - 1]; k--; }
        obs[k] = o;
      }
    }
    S.m = m;
  }

  // Distance to the nearest thing ahead for the vehicle last given to lookAhead(), if it were at
  // lateral offset `lat`.
  gapAhead(lat) {
    const { a, look, ghost, fx, fz, n: count, b: list, dot: dots, obs, m } = this._look;
    const v = a.v;
    const lx = fz, lz = -fx;
    const ox = v.x + lx * (lat - a.lat), oz = v.z + lz * (lat - a.lat);
    const myHalf = v.spec.width / 2;
    const margin = a.erratic ? 0.12 : 0.3;
    const halfLen = v.spec.length / 2;
    let gap = Infinity, blocker = null;
    for (let n = 0; n < count; n++) {
      const b = list[n], bv = b.v, dot = dots[n];
      const closing = dot < -0.7 ? b.speed : 0; // oncoming
      const dx = bv.x - ox, dz = bv.z - oz;
      const ahead = dx * fx + dz * fz;
      const ad = Math.abs(dot);
      const hl = bv.spec.length / 2, hw = bv.spec.width / 2;
      const side = Math.abs(dx * lx + dz * lz), reach = myHalf + hw * ad + hl * (1 - ad);
      if (ahead <= 0) {
        // Level with each other and overlapping (two lanes squeezing into one, or converging out
        // of a junction), where neither sees the other ahead: the newer vehicle gives way. If
        // the other one does see us ahead it's already waiting, so the two never wait on each other.
        if (!ghost && dot > 0.3 && b.id < a.id && side < reach - 0.1 && ahead > -(halfLen + hl) * 0.8 && gap > 0
          && (v.x - bv.x) * Math.sin(bv.heading) + (v.z - bv.z) * Math.cos(bv.heading) <= 0) { gap = 0; blocker = b; }
        continue;
      }
      if (ahead > look + closing * 2) continue;
      if (side > reach + margin) continue;
      // Someone coming head-on closes the gap twice as fast: plan for where they'll be.
      const g = ahead - halfLen - (hl * ad + hw * (1 - ad)) - closing * 1.5;
      if (g < gap) { gap = g; blocker = b; }
    }
    for (let n = 0; n < m; n++) {
      const o = obs[n];
      const dx = o.x - ox, dz = o.z - oz;
      const ahead = dx * fx + dz * fz;
      if (ahead <= 0 || ahead > look) continue;
      if (Math.abs(dx * lx + dz * lz) > myHalf + o.r + margin) continue;
      const g = ahead - halfLen - o.r;
      if (g < gap) { gap = g; blocker = o; }
    }
    const res = this._gapRes || (this._gapRes = { gap: 0, blocker: null });
    res.gap = gap; res.blocker = blocker;
    return res;
  }

  // Put an agent's vehicle back where its path says it is.
  place(a) {
    const p = sample(a.path, a.s);
    a.v.x = p.x + Math.cos(p.h) * a.lat;
    a.v.z = p.z - Math.sin(p.h) * a.lat;
  }

  // Traffic vehicles that overlap after moving. Meeting hard is a crash: both are dented and
  // the lighter one (or both) is knocked loose, out of traffic and into the physics, to spin
  // and slide to a stop. A gentle touch just stops whoever drove into the other, so nothing
  // ever passes through anything (out of sight, a jam may still be broken by slipping past).
  resolveContacts(world) {
    this.rebuildGrid();
    const ca = this._ca || (this._ca = []), cb = this._cb || (this._cb = []);
    const list = this.agents.slice();
    for (const a of list) {
      if (a.v.driver !== 'ai') continue;
      const A = a.v;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const cell = this.grid.get(this.key(A.x + i * CELL, A.z + j * CELL));
        if (!cell) continue;
        for (const b of cell) {
          if (b.id <= a.id || b.v.driver !== 'ai' || a.v.driver !== 'ai') continue;
          if (a.ghost > 0 || b.ghost > 0) continue; // slipping out of a jam, out of sight
          const Bv = b.v, reach = (A.spec.length + Bv.spec.length) / 2 + 0.5;
          if (Math.abs(A.x - Bv.x) > reach || Math.abs(A.z - Bv.z) > reach || Math.abs(A.y - Bv.y) > 2) continue;
          // Deepest overlap between the two bodies' collision circles.
          A.circles(ca); Bv.circles(cb);
          let pen = 0, nx = 0, nz = 0, cx = 0, cz = 0;
          for (const p of ca) for (const q of cb) {
            const dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz), m = (p.r + q.r) * 0.92;
            if (d < m && m - d > pen && d > 1e-4) { pen = m - d; nx = dx / d; nz = dz / d; cx = q.x + nx * q.r; cz = q.z + nz * q.r; }
          }
          if (pen <= 0) continue;
          const vax = Math.sin(A.heading) * a.speed, vaz = Math.cos(A.heading) * a.speed;
          const vbx = Math.sin(Bv.heading) * b.speed, vbz = Math.cos(Bv.heading) * b.speed;
          const closing = -((vax - vbx) * nx + (vaz - vbz) * nz);
          // (Out of sight they just stop: no wrecks blocking roads you haven't seen happen.)
          if (closing > 5 && Math.hypot(cx - world.focus.x, cz - world.focus.z) < 160) this.crash(a, b, nx, nz, closing, cx, cz, world);
          else {
            // Whoever has the other in front of them gives back the overlap (a bus's tail swinging
            // round in a turn must not be pushed back into the car queued behind it, every frame,
            // for ever); nose to nose, it's whoever was driving into the other.
            const fa = (Bv.x - A.x) * Math.sin(A.heading) + (Bv.z - A.z) * Math.cos(A.heading);
            const fb = (A.x - Bv.x) * Math.sin(Bv.heading) + (A.z - Bv.z) * Math.cos(Bv.heading);
            const intoA = -(vax * nx + vaz * nz), intoB = vbx * nx + vbz * nz;
            const x = fa > 0.5 && fb <= 0.5 ? a : fb > 0.5 && fa <= 0.5 ? b
              : intoA > intoB + 0.05 ? a : intoB > intoA + 0.05 ? b : a.id > b.id ? a : b;
            this.pushBack(x, x === a ? nx : -nx, x === a ? nz : -nz, pen);
          }
        }
      }
    }
  }

  // Move an agent `pen` metres out of an overlap, in direction (nx, nz), within its own path:
  // sideways across the road where it can (a weaver that slid into someone slides back), and
  // back along its path for the rest. It stops there, and stops drifting sideways.
  pushBack(a, nx, nz, pen) {
    const h = sample(a.path, a.s).h, f = nx * Math.sin(h) + nz * Math.cos(h), l = nx * Math.cos(h) - nz * Math.sin(h);
    const [lo, hi] = a.turning ? [-1.5, 1.5] : [Math.min(this.band(a)[0], this.wrongBand(a)[0]), this.band(a)[1]];
    const lat = Math.max(Math.min(lo, a.lat), Math.min(Math.max(hi, a.lat), a.lat + l * pen));
    const back = Math.max(0, -f) * pen + Math.max(0, Math.abs(l) * pen - Math.abs(lat - a.lat));
    a.lat = a.latTarget = lat;
    a.latVel = 0;
    a.s = Math.max(0, a.s - back);
    a.speed = 0;
    this.place(a);
  }

  crash(a, b, nx, nz, closing, cx, cz, world) {
    const A = a.v, Bv = b.v, ia = 1 / A.mass, ib = 1 / Bv.mass;
    const j = (1.25 * closing) / (ia + ib);
    const share = (m1, m2) => Math.min(1.6, (2 * m2) / (m1 + m2));
    A.takeDamage(damageFromSpeed(closing * share(A.mass, Bv.mass) * 0.75), cx, cz, world);
    Bv.takeDamage(damageFromSpeed(closing * share(Bv.mass, A.mass) * 0.75), cx, cz, world);
    const near = Math.max(0, 1 - Math.hypot(cx - world.focus.x, cz - world.focus.z) / 140);
    if (near > 0) {
      world.audio?.crunch?.(Math.min(1, closing / 18) * near);
      if (closing > 6) world.particles?.burst?.('spark', cx, 0.7, cz, Math.min(14, Math.round(closing)), 4, 0.8);
    }
    for (const [x, other, sgn, dv] of [[a, b, 1, j * ia], [b, a, -1, j * ib]]) {
      const v = x.v;
      if (v.driver !== 'ai') continue;
      const knocked = v.engineDead || dv > 2.5 || (v.spec.twoWheeler && dv > 1.2);
      // Never throw out a hired auto or a bus with the player aboard: it just stops dead.
      if (!knocked || x.keep) {
        x.stunned = 2 + rng() * 2.5;
        x.speed = Math.max(0, x.speed - dv) * 0.3;
        continue;
      }
      this.release(x);
      v.applyImpulse(nx * j * sgn, nz * j * sgn, cx - v.x, cz - v.z);
      v.temp = true; // tidied away once the player is far off
      world.free?.push(v);
      if (v.rider && v.spec.twoWheeler && world.streetLife) {
        const opts = { outfit: v.rider.outfit, helmet: true };
        v.removeRider();
        const p = world.streetLife.spawnFleeing(v.x, v.z, other.v.x, other.v.z, opts);
        world.streetLife.knock(p, nx * sgn * Math.min(9, 3 + dv), nz * sgn * Math.min(9, 3 + dv), world.audio);
      }
    }
    // The survivors lean on their horns.
    if (near > 0) for (const x of [a, b]) if (x.v.driver === 'ai' && rng() < 0.7) { x.honkCd = 0.4 + rng(); world.audio?.horn(x.v.spec.horn, x.v.x, x.v.z, world.camera, x.v.hornPitch); }
  }

  // A crashed vehicle that's no longer needed goes back to the pool.
  recycle(v) {
    this.scene.remove(v.group);
    v.temp = false; v.cleared = false; v.clearTo = null; v.restT = 0;
    v.siren = false;
    v.vx = v.vz = v.angVel = 0;
    v.repair();
    if (!v.rider) v.addRider(rng);
    const list = this.pool.get(v.type) || [];
    if (list.length < 30) { list.push(v); this.pool.set(v.type, list); }
  }

  update(dt, world) {
    const { obstacles, audio, camera, focus } = world;
    this.builtThisFrame = 0;
    this.buildCd = world.initialFill ? 0 : (this.buildCd || 0) - dt;
    this.edgeTimer -= dt;
    if (this.edgeTimer <= 0) { this.refreshNearEdges(focus); this.edgeTimer = 1.5; }
    this.rebuildGrid();
    this.gridObstacles(obstacles);
    const rainSlow = 1 - (world.rain || 0) * 0.25;
    const sig = this.signals;

    for (let ai = this.agents.length - 1; ai >= 0; ai--) {
      const a = this.agents[ai];
      const v = a.v;
      const distP = Math.hypot(v.x - focus.x, v.z - focus.z);
      if (distP > this.radius + 70 && !a.keep) { this.despawn(a); continue; }
      const two = v.spec.twoWheeler;
      const look = 6 + a.speed * 1.6 + (a.speed * a.speed) / (2 * v.spec.brake * 0.6) + v.spec.length / 2;
      const fx0Pre = Math.sin(v.heading), fz0Pre = Math.cos(v.heading);

      this.lookAhead(a, look, 0, a.ghost > 0 ? (a.hardGhost ? 2 : 1) : 0);
      const { gap, blocker } = this.gapAhead(a.lat);
      let surge = 1;
      if (a.erratic) {
        const [lo, hi] = a.turning ? [-1.2, 1.2] : this.band(a);
        const left = a.path.length - a.s;
        // A wrong-side run ends well before the junction: cut back across to your own side.
        if (a.wrong && !a.turning && left < 40) { a.wrong = false; a.weaveT = 0; }
        a.weaveT -= dt;
        if (a.weaveT <= 0 && !a.turning) {
          if (a.wrong) {
            const [wl, wh] = this.wrongBand(a);
            a.latTarget = Math.max(wl, Math.min(wh, a.latTarget + (rng() - 0.5) * 1.5));
            a.weaveT = 1.5 + rng() * 2;
          } else {
            // Drift somewhere else across the carriageway; lane markings are a suggestion.
            a.latTarget = Math.max(lo, Math.min(hi, a.lat + (rng() - 0.5) * (two ? 5 : 3.5)));
            a.weaveT = (two ? 0.8 : 1.5) + rng() * (two ? 2.5 : 3.5);
          }
        }
        // Squeeze through any gap: sample across the whole road (both sides when riding wrong).
        if (gap < 7 + a.speed * 1.2) {
          let best = a.latTarget, bestGap = gap;
          const [wl] = this.wrongBand(a);
          const from = a.wrong ? wl : lo, steps = a.wrong ? 9 : 6;
          this.lookAhead(a, look, Math.max(Math.abs(from - a.lat), Math.abs(hi - a.lat)));
          for (let k = 0; k <= steps; k++) {
            const cand = from + ((hi - from) * k) / steps;
            const r = this.gapAhead(cand);
            const score = r.gap - Math.abs(cand - a.lat) * 0.4;
            if (score > bestGap + 1.2) { bestGap = score; best = cand; }
          }
          a.latTarget = best;
        }
        // Bursts of speed and sudden slow-downs.
        a.surgeT -= dt;
        if (a.surgeT <= 0) { a.surge = 0.75 + rng() * 0.55; a.surgeT = 2 + rng() * 4; }
        surge = a.surge;
      }

      let target = a.rush ? (a.turning ? Math.min(a.cruise, 10) : a.cruise * Math.max(1, surge)) * rainSlow
        : (a.turning ? Math.min(a.cruise, 6.5) : a.cruise * surge) * rainSlow;
      // Forcing a way into a busy junction: slowly enough that anyone it meets just stops.
      if (a.turning && a.forced) target = Math.min(target, 2.5);
      a.waitingSignal = false;
      // Signals.
      if (!a.turning && a.edge.to.signal && !(a.edge.flyover && a.lane === 0)) {
        const st = sig.state(a.edge.to, a.edge.und.id);
        if (st !== 'green') {
          const creep = two ? 2.4 : a.erratic ? 1.2 : 0;
          const d = a.path.length + creep - a.s - (two ? 0 : 1.0);
          const jump = a.jumper && (st === 'amber' || sig.redAge(a.edge.to, a.edge.und.id) < 2.5 + a.impatience * 2);
          const committed = st === 'amber' && d < a.speed * 1.1;
          if (!jump && !committed && d < look + 10) {
            target = Math.min(target, Math.max(0, (d - 0.3) * 1.2));
            a.waitingSignal = true;
          }
        }
      }
      // Level crossing gates down: wait behind them.
      for (const lc of this.layout.levelCrossings) {
        if (!lc.closed || a.edge.und !== lc.edge) continue;
        const d = (lc.x - v.x) * Math.sin(v.heading) + (lc.z - v.z) * Math.cos(v.heading);
        if (d > 10.5 && d < look + 20) { target = Math.min(target, Math.max(0, (d - 11.5) * 1.2)); a.waitingSignal = true; } // already past the gate: clear the tracks
      }
      // Junctions: choose the turn before the stop line, and wait there while it would cut across
      // someone already in the junction (after a long wait, nose in anyway: this is Bengaluru).
      if (!a.turning && !(a.edge.flyover && a.lane === 0)) {
        const left = a.path.length - a.s;
        if (left < 14 + a.speed * 1.5) {
          if (!a.plan || a.plan.route !== a.route || a.plan.path !== a.path) a.plan = this.planTurn(a);
          const node = a.edge.to;
          if (a.appNode !== node) { a.appNode?.app?.delete(a); (node.app || (node.app = new Set())).add(a); a.appNode = node; }
          // Wait while it would cut across someone in the junction (after 10 s, nose in anyway), and
          // always while the road out is full: a vehicle that forces its way into a box it can't
          // leave holds up every turn through it, the next ones force their way in too, and the
          // whole junction locks solid.
          // (Nosing in is one at a time, into a junction that isn't already full: a box with several
          // forced in at once becomes a ring of vehicles each waiting for the next.)
          const occ = node.occ || [];
          const mayForce = a.junctionWait >= 10 && occ.length < 4 && !occ.some((o) => o.forced && o.turning && o.occNode === node);
          if (!this.exitClear(a) || (!mayForce && (!this.junctionClear(a) || (left < 10 && !this.approachClear(a))))) {
            a.junctionWait += dt;
            target = Math.min(target, Math.max(0, (left - 0.8) * 1.2));
            a.waitingSignal = true;
          }
        }
      }
      if (a.ghost > 0 && (a.ghost -= dt) <= 0) a.hardGhost = false;
      if (gap < Infinity) {
        // Never faster than you can stop in the gap (braking at 60 % of what the brakes can do),
        // and behind a moving vehicle keep a time gap: two-wheelers ride closer than buses.
        const minGap = two ? 0.6 : a.erratic ? 0.9 : 1.6;
        const bv = blocker?.v, lead = bv && blocker.speed > 0.3 ? Math.max(0, blocker.speed * (Math.sin(bv.heading) * fx0Pre + Math.cos(bv.heading) * fz0Pre)) : 0;
        const stopV = Math.sqrt(lead * lead + 2 * v.spec.brake * 0.6 * Math.max(0, gap - minGap));
        const headway = two ? 0.35 : a.erratic ? 0.5 : 0.9;
        target = Math.min(target, stopV, lead + Math.max(0, gap - minGap - a.speed * headway) * 0.8 + (gap > minGap + a.speed * headway ? 1 : 0));
        // Somebody's coming at you on your side of the road: lean on the horn.
        if (blocker?.wrongNow && gap < 25 && distP < 150 && (a.honkCd -= dt * 4) <= 0) {
          a.honkCd = 1 + rng() * 2;
          audio?.horn(v.spec.horn, v.x, v.z, camera, v.hornPitch);
        }
      }
      // Stuck behind something that isn't going anywhere (a wreck, a stalled or parked vehicle):
      // cars and buses edge round it within their side of the road, or within the junction.
      if ((!a.erratic || a.turning) && a.stuck > (a.turning ? 1.5 : 3) && blocker && !blocker.waitingSignal && (!blocker.v || blocker.v.driver !== 'ai' || blocker.stunned > 0)) {
        // (On an undivided road, over the centre line if need be: a cow at the kerb of a narrow
        // street leaves no room on your own side. Once over, oncoming traffic counts in gapAhead.)
        const r0 = a.edge.road, wide = !r0.median && !a.edge.flyover;
        const [lo, hi] = a.turning ? [-1.8, 1.8] : [wide ? Math.min(this.band(a)[0], this.wrongBand(a)[0]) : this.band(a)[0], this.band(a)[1]];
        let best = a.latTarget, bestGap = gap;
        this.lookAhead(a, look, Math.max(Math.abs(lo - a.lat), Math.abs(hi - a.lat)));
        for (let k = 0; k <= 6; k++) {
          const cand = lo + ((hi - lo) * k) / 6, r = this.gapAhead(cand);
          if (r.gap > bestGap + 2) { bestGap = r.gap; best = cand; }
        }
        if (best !== a.latTarget) a.bypassT = 6;
        a.latTarget = best;
      }
      // Past it: back into lane (unless it's still there).
      if (a.bypassT > 0 && (a.bypassT -= dt) <= 0 && !a.erratic && !a.turning) a.latTarget = 0;
      if (blocker && blocker.waitingSignal) a.waitingSignal = true;
      a.lastBlocker = blocker;
      // A cow in the way, honked at long enough, ambles off the road.
      if (blocker?.isCow && a.stuck > 4) blocker.shoo = true;
      // Vehicles each waiting for the next, round in a ring (two nose to nose, or three or more
      // locked across a junction): the newest of them backs off a few metres.
      let ringNewest = false;
      if (a.stuck > 4 && blocker?.v && blocker.v.driver === 'ai') {
        let b = blocker, newest = a.id;
        for (let n = 0; n < 8 && b && b !== a && b.v && b.v.driver === 'ai'; n++) { newest = Math.max(newest, b.id); b = b.lastBlocker; }
        ringNewest = b === a && newest === a.id;
      }
      if (ringNewest && (a.backed || 0) < 6 && a.s > 0.5) {
        const back = Math.min(a.s, 1.2 * dt);
        a.s -= back; a.backed = (a.backed || 0) + back;
      } else if (a.speed > 1) a.backed = 0;
      if (a.stunned > 0) { a.stunned -= dt; target = 0; }
      // Flood water: everyone slows down and wades through (and eases off before reaching it).
      const fx0 = Math.sin(v.heading), fz0 = Math.cos(v.heading);
      const depth = world.waterDepth(v.x, v.z, v.y);
      const depthAhead = Math.max(depth, world.waterDepth(v.x + fx0 * 10, v.z + fz0 * 10, v.y));
      v.waterDepth = depth;
      v.stalled = false;
      if (depthAhead > 0.06) target = Math.min(target, Math.max(2.2, 7.5 - depthAhead * (two ? 7 : 5)));

      // Pull in at a stop on this stretch (a fare, a passenger, a bus stop) and wait there.
      if (a.stop && !a.turning && a.edge === a.stop.edge) {
        const d = a.stop.s - a.s;
        if (d > -2) {
          if (d < 45) a.latTarget = this.kerbLat(a);
          // (In a rush: brake late and hard, but still stop on the spot.)
          target = Math.min(target, a.rush ? Math.sqrt(2 * v.spec.brake * 0.6 * Math.max(0, d - 0.5)) : Math.max(0, d * 0.7));
          if (d < 1.5 && a.speed < 0.5) a.stopped = true;
        }
      }
      if (a.hold) target = 0;
      const acc = target > a.speed ? v.spec.accel * (a.rush ? 1.6 : 0.8) : v.spec.brake;
      a.speed += Math.sign(target - a.speed) * Math.min(Math.abs(target - a.speed), acc * dt);

      // Stuck: honk, and eventually squeeze through anyway (but not at a red light or in water).
      if (a.speed < 0.5 && target < 0.5 && a.stunned <= 0 && !a.stopped && !a.hold) {
        a.stuck += dt;
        a.honkCd -= dt;
        if (a.honkCd <= 0 && (blocker || a.waitingSignal) && distP < 160) {
          a.honkCd = (a.waitingSignal ? 3 : 1.2) + rng() * 2.5;
          if (!a.waitingSignal || rng() < 0.4) audio?.horn(v.spec.horn, v.x, v.z, camera, v.hornPitch);
        }
        // Only the front of a jam squeezes through (past crossing or oncoming traffic, or something
        // parked in the way): a queue behind it waits its turn instead of driving into each other.
        const queued = blocker?.v && (Math.sin(blocker.v.heading) * fx0 + Math.cos(blocker.v.heading) * fz0 > 0.7 || blocker.ghost > 0);
        const mayPass = !a.waitingSignal && !(blocker && (blocker.isPlayer || blocker.isCop));
        // (Only out of the player's sight: in view, vehicles never pass through each other.)
        const unseen = distP > 140;
        if (unseen && a.stuck > (blocker?.wrongNow || a.wrongNow ? 2.5 : 5) && mayPass && !queued) { a.ghost = 2.5; a.stuck = 0; }
        // Still jammed after a long wait (vehicles locked into each other): slip out regardless.
        else if (unseen && a.stuck > 15 && mayPass) { a.ghost = 2.5; a.hardGhost = true; a.stuck = 0; }
        if (a.stuck > 45 && distP > 120 && !a.keep) { this.despawn(a); continue; }
      } else a.stuck = Math.max(0, a.stuck - dt);
      if (a.speed > 3 && distP < 160 && rng() < dt * 0.03) audio?.horn(v.spec.horn, v.x, v.z, camera, v.hornPitch);

      a.s += a.speed * dt;
      // (Capped: a degenerate zero-length curve must never spin here forever.)
      for (let n = 0; a.s >= a.path.length && n < 4; n++) {
        a.s -= a.path.length;
        this.advance(a);
      }
      a.s = Math.min(a.s, a.path.length);
      const p = sample(a.path, a.s);
      // Sideways moves: weavers dart across, everyone else drifts gently.
      const latSpeed = two ? 2.6 : a.erratic ? 1.8 : 1.2;
      const cap = latSpeed * Math.min(1, 0.1 + a.speed / 4); // no sliding sideways at a standstill
      let wantVel = Math.max(-cap, Math.min(cap, (a.latTarget - a.lat) * 2));
      // Never slide sideways into someone alongside: hold the line until they've gone by.
      if (Math.abs(wantVel) > 0.05 || Math.abs(a.latVel) > 0.05) {
        const dir = Math.sign(Math.abs(wantVel) > 0.05 ? wantVel : a.latVel);
        if (this.alongside(a, dir)) { wantVel = 0; a.latVel *= 0.5; a.latTarget = a.lat; }
      }
      a.latVel += (wantVel - a.latVel) * Math.min(1, dt * 4);
      a.lat += a.latVel * dt;
      a.wrongNow = !a.turning && this.layout.laneOffset(a.edge.road, a.lane) + a.lat < 0;
      // Point the vehicle where it's actually going, so weaving reads as steering.
      const nh = p.h + Math.atan2(a.latVel, Math.max(2.5, a.speed)) * (a.speed > 0.3 ? 1 : 0);
      const prevX = v.x, prevZ = v.z;
      v.x = p.x + Math.cos(p.h) * a.lat;
      v.z = p.z - Math.sin(p.h) * a.lat;
      const dh = Math.atan2(Math.sin(nh - v.heading), Math.cos(nh - v.heading));
      v.yawRate = dt > 0 ? (dh / dt) * 0.5 : 0;
      v.ay = dt > 0 ? (dh / dt) * a.speed * 0.6 : 0; // drives the body-roll spring
      v.ax = dt > 0 ? (a.speed - (a.lastSpeed ?? a.speed)) / dt : 0;
      a.lastSpeed = a.speed;
      v.heading += dh * Math.min(1, dt * 10);
      v.vx = dt > 0 ? (v.x - prevX) / dt : 0;
      v.vz = dt > 0 ? (v.z - prevZ) / dt : 0;
      const far = distP > 280;
      v.group.visible = !far;
      if (!far || ai % 4 === 0) v.syncVisual(dt, world);
    }
    this.resolveContacts(world);
    // Top up the population around the player.
    const want = Math.round(this.target * (world.trafficScale ?? 1));
    let budget = this.agents.length < want * 0.5 ? 12 : 3;
    while (this.agents.length < want && budget-- > 0) this.spawn(world, world.initialFill);
  }
}

function makePath(points) {
  const cum = [0];
  for (let k = 1; k < points.length; k++) cum.push(cum[k - 1] + Math.hypot(points[k].x - points[k - 1].x, points[k].z - points[k - 1].z));
  return { points, cum, length: cum[cum.length - 1] };
}

function sample(path, s) {
  const { points, cum } = path;
  s = Math.max(0, Math.min(s, path.length));
  let k = 1;
  while (k < cum.length - 1 && cum[k] < s) k++;
  const a = points[k - 1], b = points[k];
  const seg = cum[k] - cum[k - 1] || 1;
  const t = (s - cum[k - 1]) / seg;
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: Math.atan2(b.x - a.x, b.z - a.z) };
}

// Shortest distance between segments pq and rs.
function segSegDist(p, q, r, t) {
  const d = (ax, az, bx, bz, x, z) => {
    const abx = bx - ax, abz = bz - az, l2 = abx * abx + abz * abz || 1;
    const k = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / l2));
    return Math.hypot(ax + abx * k - x, az + abz * k - z);
  };
  const o = (ax, az, bx, bz, cx, cz) => Math.sign((bx - ax) * (cz - az) - (bz - az) * (cx - ax));
  if (o(p.x, p.z, q.x, q.z, r.x, r.z) * o(p.x, p.z, q.x, q.z, t.x, t.z) < 0 && o(r.x, r.z, t.x, t.z, p.x, p.z) * o(r.x, r.z, t.x, t.z, q.x, q.z) < 0) return 0;
  return Math.min(d(p.x, p.z, q.x, q.z, r.x, r.z), d(p.x, p.z, q.x, q.z, t.x, t.z), d(r.x, r.z, t.x, t.z, p.x, p.z), d(r.x, r.z, t.x, t.z, q.x, q.z));
}

export { makePath, sample };
