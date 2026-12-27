// Plays a bit of everything and reports exceptions, NaN positions and leaks: all vehicle types,
// weapons, explosions, police, arrest and death, garages, metro, bus and auto rides, auto duty,
// every story mission, every setting, map, pause, resize, save and reload. Takes about ten minutes.
//   PLAYWRIGHT=.../index.mjs node tools/headless/smoke.mjs
// Env: GAME_URL (default http://localhost:4173), QS (address options, "detail=lite"), TOUCH=1 (a
// phone), BLOCK=1 (no .glb model loads: the built-in fallbacks), ONLY=police,story (some checks).
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const T0 = Date.now(), el = () => ((Date.now() - T0) / 1000).toFixed(0) + 's';
const QS = process.env.QS || 'detail=lite', TOUCH = !!process.env.TOUCH, ONLY = process.env.ONLY?.split(',');
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: TOUCH ? { width: 640, height: 300 } : { width: 480, height: 270 }, hasTouch: TOUCH, isMobile: TOUCH });
const page = await ctx.newPage();
let bad = 0, loaded = false;
page.on('crash', () => { console.log('[crash] renderer died', el()); process.exit(2); });
page.on('pageerror', (e) => { bad++; console.log('[pageerror]', e.message, e.stack?.split('\n').slice(1, 4).join(' | ')); if (!loaded) process.exit(3); });
page.on('console', (m) => {
  const t = m.text();
  if (!['error', 'warning'].includes(m.type()) || /GL Driver Message|software WebGL/.test(t)) return;
  if (/Failed to load resource|not loaded/.test(t)) { console.log('[network]', t.slice(0, 120)); return; }
  bad++; console.log(`[${m.type()}]`, t.slice(0, 300));
});
if (process.env.BLOCK) await page.route('**/*.glb', (r) => r.abort());
await page.route(/open-meteo/, (r) => r.abort());
await page.addInitScript(() => {
  if (!localStorage.getItem('namma-bengaluru-settings-v1')) localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'low', dynamicRes: false }));
});
const load = async () => {
  loaded = false;
  await page.goto(`${process.env.GAME_URL || 'http://localhost:4173'}/?${QS}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 800000 });
  loaded = true;
  if (TOUCH) await page.tap('#start'); else await page.click('#start');
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const g = __game;
    // Step in small batches, letting the page breathe (garbage collection, promises).
    window.adv = async (n) => { for (let k = 0; k < n; k += 30) { g.step(Math.min(30, n - k)); await new Promise((r) => setTimeout(r, 0)); } };
    window.tap = (code) => { g.input.pressed.add(code); g.step(1); };
    window.nan = () => {
      const out = [], ok = (o, what) => { for (const k of ['x', 'y', 'z', 'heading', 'vx', 'vz']) if (o[k] !== undefined && !Number.isFinite(o[k])) out.push(`${what}.${k}`); };
      ok(g.player, 'player'); ok(g.camera.position, 'camera');
      for (const v of g.world.vehicles) ok(v, v.type);
      for (const p of g.streetLife.peds) ok(p, 'ped');
      for (const c of g.police.cops) ok(c, 'cop');
      for (const m of g.gangs.members) ok(m, 'gang');
      if (!Number.isFinite(g.missions.money)) out.push('money');
      return [...new Set(out)];
    };
    window.calm = async () => { g.police.reset(); g.player.health = 100; g.missions.money = Math.max(g.missions.money, 50000); await adv(1); };
    window.teleport = (x, z) => { const v = g.player.vehicle; if (v) { v.x = x; v.z = z; v.vx = v.vz = v.angVel = 0; } g.player.x = x; g.player.z = z; g.player.y = g.layout.groundHeight(x, z, 2); };
    window.sit = (v) => { v.removeRider(); g.player.finishEnter(v, g.world); g.step(1); };
  });
};
const check = async (name, fn, arg) => {
  if (ONLY && !ONLY.includes(name)) return;
  try {
    const r = await page.evaluate(fn, arg), n = await page.evaluate(() => nan());
    const fails = [].concat(r?.fail || [], n.length ? 'NaN: ' + n.join(' ') : []);
    if (fails.length) bad++;
    console.log(fails.length ? 'FAIL' : 'ok  ', name, JSON.stringify(r ?? ''), fails.join('; '), el());
  } catch (e) { bad++; console.log('FAIL', name, 'threw', e.message.slice(0, 400), el()); }
};

await load();
console.log('loaded', el());
await check('walk', async () => {
  const g = __game, p = g.player, x = p.x, z = p.z;
  g.input.keys.add('KeyW'); g.input.keys.add('ShiftLeft'); await adv(120); tap('Space'); await adv(60); tap('KeyX'); await adv(60); tap('KeyZ'); await adv(60);
  g.input.keys.clear(); await adv(30);
  return { moved: +Math.hypot(p.x - x, p.z - z).toFixed(1), y: +p.y.toFixed(2) };
});
await check('vehicles', async () => {
  const g = __game, p = g.player, bad = [], moved = {}, T = performance.now();
  // A stretch of road with nothing solid on it (a pillar, a median, a wall) for 60 m ahead, or beside it.
  const at = (e, s, left = 0) => [e.from.x + e.dir.x * s + e.dir.z * left, e.from.z + e.dir.z * s - e.dir.x * left];
  const clear = (e) => { for (let s = 30; s <= 100; s += 2) for (const left of [-4, 0, 4]) if (g.world.colliders.resolveCircle(...at(e, s, left), 2, 0)) return false; return true; };
  const home = g.layout.edges.find((e) => e.len > 150 && e.road.width > 9 && !e.flyover && !e.und.underpasses && clear(e));
  const heading = Math.atan2(home.dir.x, home.dir.z), [hx, hz] = at(home, 40);
  const types = [...new Set([...g.traffic.pool.keys(), ...g.traffic.agents.map((a) => a.v.type), 'scooter', 'bike', 'sportBike', 'delivery', 'auto', 'goodsAuto', 'hatch', 'sedan', 'taxi', 'suv', 'van', 'hoysala', 'tempo', 'miniTruck', 'lorry', 'tanker', 'bus', 'schoolBus', 'ksrtc', 'ambulance', 'garbage', 'luxury', 'evCar', 'evMini', 'policeVan', 'cityBus', 'fireTruck'])];
  for (const t of types) {
    const v = g.world.park(t, hx, hz, heading);
    // An empty road: a car queuing in front would stop it just as well.
    for (const a of g.traffic.agents.filter((q) => Math.hypot(q.v.x - hx, q.v.z - hz) < 50)) g.traffic.despawn(a);
    // By its side, close enough that it's the nearest one. (It's in the world from the next frame.)
    const side = v.spec.width / 2 + 0.7;
    teleport(hx + Math.cos(heading) * side, hz - Math.sin(heading) * side); p.dead = false; p.health = 100; g.step(1);
    if (!p.tryEnter(g.world)) { bad.push(t + ': cannot get in'); continue; }
    for (let k = 0; k < 9 && !p.vehicle; k++) await adv(15);
    if (!p.vehicle) { bad.push(t + ': still outside'); continue; }
    const mine = p.vehicle, x = mine.x, z = mine.z;
    if (mine !== v) bad.push(`${t}: got into a ${mine.type} instead`);
    g.input.keys.add('KeyW'); await adv(60); g.input.keys.add('KeyA'); await adv(20); g.input.keys.clear();
    const m = Math.hypot(mine.x - x, mine.z - z);
    moved[t] = +m.toFixed(1);
    if (m < 1) bad.push(t + ': does not move' + (mine.engineDead ? ' (dead engine)' : ''));
    mine.takeDamage(20, mine.x + 1, mine.z, g.world); mine.vx = mine.vz = 0;
    tap('KeyF'); await adv(40);
    if (p.vehicle) bad.push(`${t}: cannot get out ${JSON.stringify({ speed: +mine.speed.toFixed(1), knock: p.knock, dead: p.dead, health: Math.round(p.health), attack: !!p.attack, wanted: g.police.level, garage: !!g.world.garages.menu, ride: g.rides.state })}`);
    // Out of the way: left where it stopped, it's right in front of the next one and blocks it.
    for (const q of new Set([mine, v])) { const i = g.free.indexOf(q); if (i >= 0) g.free.splice(i, 1); g.scene.remove(q.group); }
    await calm();
  }
  return { types: types.length, seconds: Math.round((performance.now() - T) / 1000), moved, fail: bad };
});
await check('weapons', async () => {
  const g = __game, p = g.player; await calm();
  const owned = ['bat', 'lathi', 'knife', 'chain', 'sickle', 'machete', 'katta', 'revolver'];
  for (const w of owned) {
    p.give(w, 30); p.health = 100;
    const m = g.gangs.spawn(p.x + Math.sin(p.heading) * 1.1, p.z + Math.cos(p.heading) * 1.1, { hostile: true });
    for (let k = 0; k < 5; k++) { p.health = 100; tap('Mouse0'); await adv(30); }
    if (w === 'revolver') { g.input.keys.add('Mouse2'); await adv(10); tap('Mouse0'); await adv(20); g.input.keys.clear(); g.input.keys.add('ShiftLeft'); tap('KeyR'); g.input.keys.clear(); }
    g.gangs.remove(m);
  }
  for (let k = 0; k < 10; k++) tap('Tab');
  await calm();
  return { weapon: p.weapon };
});
await check('explosions', async () => {
  const g = __game, p = g.player, fail = [];
  teleport(p.x, p.z);
  const v = g.world.park('hatch', p.x + 25, p.z, 0); v.temp = true;
  v.ignite(g.world); await adv(900);
  if (!v.wrecked) fail.push('burning car never blew up');
  // Traffic that's been shot or blown up stops.
  const near = () => g.traffic.agents.filter((a) => a.v.driver === 'ai').sort((a, b) => Math.hypot(a.v.x - p.x, a.v.z - p.z) - Math.hypot(b.v.x - p.x, b.v.z - p.z));
  const a = near()[0].v; for (let k = 0; k < 80 && !a.engineDead; k++) g.world.bulletHit({ kind: 'vehicle', target: a, x: a.x, y: 1, z: a.z }, { dmg: 60 }, { x: 1, y: 0, z: 0 }, null);
  const b = near()[1].v; b.health = 5; p.health = 100; g.world.explode(b.x + 1, 0, b.z, null);
  await adv(30);
  for (const q of [a, b]) if (q.driver === 'ai' && q.engineDead) fail.push('dead ' + q.type + ' still driving');
  await calm();
  return { fail };
});
await check('police', async () => {
  const g = __game, p = g.player, P = g.police, fail = [];
  await calm();
  g.world.crime('Test', p.x, p.z, 5); P.level = 5; let maxUnits = 0;
  for (let k = 0; k < 40 && !p.dead; k++) { await adv(60); maxUnits = Math.max(maxUnits, P.units.length); }
  const caught = p.dead; if (!p.dead) p.damage(500, p.x + 1, p.z, g.world);
  await adv(330);
  if (p.dead || P.level || P.units.length || P.cops.length) fail.push('not reset after respawn');
  // At the wheel.
  const v = g.world.park('sedan', p.x + 4, p.z, 0); sit(v); P.level = 3;
  g.input.keys.add('KeyW'); await adv(900); g.input.keys.clear(); await adv(900);
  const busted = p.dead, wheel = { level: P.level, health: Math.round(p.health), units: P.units.map((u) => [u.state, u.onFoot.length, Math.round(Math.hypot(u.v.x - p.x, u.v.z - p.z))].join(' ')) }; await adv(330); if (p.vehicle) p.exitVehicle(g.world, true);
  // Losing them: a dead crew can't keep an eye on you.
  await calm(); P.level = 1; const u = P.spawnUnit(g.world);
  if (u) { u.v.x = p.x + 25; u.v.z = p.z; P.spawnCops(u, g.world); for (const c of P.cops) P.hitCop(c, 999, 1, 0, false, true); await adv(2); if (P.units.includes(u)) fail.push('empty Hoysala still on duty'); }
  await calm();
  return { caught, busted, maxUnits, wheel, fail };
});
await check('garages', async () => {
  const g = __game, p = g.player, G = g.world.garages, fail = [];
  await calm();
  if (p.vehicle) p.exitVehicle(g.world, true);
  g.missions.money = 1000; G.open(G.sites[0], false); G.page = 'buy';
  { const it = G.items(), i = it.findIndex((q) => q.price > 1000); G.choose(it[i], i); if (g.missions.money < 0 || G.owned.length) fail.push('bought on credit'); }
  g.missions.money = 200000; { const it = G.items(); G.choose(it[8], 8); } await adv(10);
  G.open(G.sites[1], false); G.page = 'call'; { const it = G.items(); G.choose(it[0], 0); } await adv(120);
  const v = g.world.park('hatch', G.sites[1].bay.x, G.sites[1].bay.z, 0, { color: 0xb01c22, model: 'swift' }); v.x = G.sites[1].bay.x; v.z = G.sites[1].bay.z;
  const pos = v.model.mesh.geometry.attributes.position.array, was = pos.slice();
  sit(v); G.cool = 0; G.stay = null; await adv(5);
  if (!G.menu) fail.push('bay did not open the menu');
  v.takeDamage(30, v.x + 1, v.z, g.world);
  for (const act of ['respray', 'repair']) { const it = G.items(), i = it.findIndex((q) => q.act === act); G.choose(it[i], i); }
  if (was.some((q, i) => Math.abs(q - pos[i]) > 1e-4)) fail.push('still dented after a respray and a repair');
  tap('KeyQ'); await adv(240); if (G.menu) fail.push('menu reopened in the bay');
  p.exitVehicle(g.world, true); G.owned.length = 0; G.save();
  // Dying with a menu open.
  G.open(G.sites[1], false); p.damage(500, 0, 0, g.world); await adv(330);
  if (G.menu || p.dead) fail.push('menu left open after respawn');
  await calm();
  return { fail };
});
await check('metro', async () => {
  const g = __game, p = g.player, R = g.metroRide, fail = [];
  await calm();
  const go = async (line, sel) => {
    const e = R.entrances.find((q) => q.line === R.routes[0]); teleport(e.x, e.z);
    R.open(e, g.world); R.lineIdx = line; R.sel = sel; tap('KeyE');
    for (let k = 0; k < 40 && R.active; k++) { tap('KeyT'); await adv(60); }
    return R.active;
  };
  if (await go(0, R.routes[0].stations.length - 2)) fail.push('direct trip never ended');
  if (await go(1, R.routes[1].stations.length - 2)) fail.push('trip with a change never ended');
  const e = R.entrances[0]; teleport(e.x, e.z); R.open(e, g.world); R.sel = 4; tap('KeyE'); p.damage(500, 0, 0, g.world); await adv(330);
  if (R.active) fail.push('back on the platform after dying');
  await calm();
  return { fail };
});
await check('rides', async () => {
  const g = __game, p = g.player, R = g.rides, fail = [];
  await calm();
  // A bus from a shelter.
  const sh = R.shelters.find((s) => s.serves.some((q) => q.route.stops.indexOf(q) < q.route.stops.length - 2));
  teleport(sh.x, sh.z); await adv(60); R.stopMenu(sh, g.world); tap('KeyE');
  for (let k = 0; k < 60 && R.state === 'wait'; k++) { if (k === 1) tap('KeyT'); await adv(60); }
  const bus = R.state; for (let k = 0; k < 30 && R.active; k++) { if (R.state === 'busRide') tap('KeyT'); await adv(60); }
  if (R.active) fail.push('bus ride never ended');
  // An auto from the roadside.
  const e = g.layout.edges.find((q) => q.len > 200 && !q.flyover && q.dirs !== null && R.roadside({ x: q.from.x + q.dir.x * 100 + q.dir.z * (q.road.width / 2 + 2), z: q.from.z + q.dir.z * 100 - q.dir.x * (q.road.width / 2 + 2) }));
  teleport(e.from.x + e.dir.x * 100 + e.dir.z * (e.road.width / 2 + 2), e.from.z + e.dir.z * 100 - e.dir.x * (e.road.width / 2 + 2));
  g.world.reseed(); await adv(60); let auto = null;
  for (let t = 0; t < 4 && auto !== 'ride'; t++) {
    tap('KeyH'); for (let k = 0; k < 80 && R.state === 'hail'; k++) await adv(60);
    if (R.state === 'menu') { R.sel = 0; tap('KeyE'); await adv(120); }
    auto = R.state; if (auto !== 'ride') { R.abort(g.world); await adv(30); }
  }
  if (auto === 'ride') {
    await adv(300); const a = R.agent; tap('KeyF');
    for (let k = 0; k < 30 && R.active; k++) await adv(60);
    if (R.active) fail.push('auto never pulled over'); if (R.stopping || a.calm) fail.push('ride state left over');
  }
  R.abort(g.world); await calm();
  return { bus, auto, fail };
});
await check('autoDuty', async () => {
  const g = __game, D = g.autoDuty, p = g.player, fail = [];
  await calm();
  const v = g.world.park('auto', p.x + 4, p.z, 0); sit(v); await adv(5); tap('KeyJ');
  const W = g.streetLife.peds.filter((q) => q.kind === 'walker' && q.state === 'walk').slice(0, 2);
  W.forEach((q, k) => { g.streetLife.hail(q); D.markers[k].place(q.x, q.z); D.hailers.push({ p: q, marker: D.markers[k], t: 0 }); });
  if (W.length) {
    v.x = W[0].x + 2; v.z = W[0].z; v.vx = v.vz = 0; await adv(120);
    if (D.fare) { const f = D.fare; v.x = f.dest.x; v.z = f.dest.z; v.vx = v.vz = 0; await adv(200); }
    if (D.fare) fail.push('fare never ended');
  }
  tap('KeyJ'); if (D.on) tap('KeyJ');
  if (D.hailers.length || D.markers.some((m) => m.group.visible)) fail.push('markers left after going off duty');
  if (p.vehicle) p.exitVehicle(g.world, true);
  v.temp = true; await calm();
  return { trips: D.trips, fail };
});
await check('story', async () => {
  const g = __game, S = g.story, p = g.player, fail = [], log = [];
  await calm(); S.reset();
  // Failing one first: the screen must say so.
  S.start(S.next); p.damage(500, 0, 0, g.world); let shown = false;
  for (let k = 0; k < 30 && !shown; k++) { await adv(10); shown = g.hud.el.screen.classList.contains('show') && g.hud.el.screenTitle.textContent === 'MISSION FAILED'; }
  if (!shown) fail.push('MISSION FAILED never shown');
  await adv(120);
  for (let m = S.next; m; m = S.next) {
    await calm(); if (p.vehicle) p.exitVehicle(g.world, true);
    S.start(m); let k = 0;
    for (; k < 400 && S.active; k++) {
      const st = S.active.step, vars = S.active.vars; p.health = 100;
      if (st.next) tap('KeyE');
      else if (st.crew) { for (const q of g.gangs.alive(st.crew)) g.gangs.hit(q, 999, 1, 0, g.world, true); }
      else if (st.left) teleport(st.left[0].p.x, st.left[0].p.z);
      else if (st.agent) { vars.target.health = 1; vars.target.takeDamage(50, vars.target.x, vars.target.z, g.world); g.world.explode(vars.target.x, 0, vars.target.z, null); }
      else if (st.p) { if (vars.lorry && p.vehicle !== vars.lorry && !vars.lorry.engineDead) sit(vars.lorry); teleport(st.p.x, st.p.z); }
      else if (vars.lorry && !p.vehicle) sit(vars.lorry);
      else if (g.police.level) { g.police.reset(); }
      await adv(20);
    }
    if (S.active) { fail.push(`${m.id} stuck at step ${S.active.idx}`); S.cleanup(); break; }
    if (!S.done.includes(m.id)) { fail.push(`${m.id} failed: ${g.hud.el.screenSub.textContent}`); break; }
    log.push(m.id);
  }
  if (p.vehicle) p.exitVehicle(g.world, true);
  await calm(); await adv(240);
  return { done: log.length, fail };
});
await check('weather', async () => {
  const g = __game;
  for (const [h, rain] of [[23, true], [3, false], [6.5, true], [12, false], [18.6, true]]) { g.env.hour = h; g.env.setRain(rain); await adv(240); await new Promise((r) => setTimeout(r, 400)); }
  g.env.setRain(false); g.env.hour = 16; await adv(60);
});
await check('map', async () => {
  const g = __game; tap('KeyM'); await adv(30); g.hud.onMapTap(g.player.x + 400, g.player.z + 300, 0); await adv(60); tap('KeyM'); await adv(30);
  const set = !!g.world.camRig && !!g.hud.gps.target; g.hud.gps.clear(); return { fail: set ? [] : ['no waypoint'] };
});
if (!ONLY || ONLY.includes('settings')) {
  // Every control on the panel, both ways, drawing in between.
  const r = await page.evaluate(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 700)), n = [], before = localStorage.getItem('namma-bengaluru-settings-v1');
    for (const c of document.querySelectorAll('#settings select, #settings input')) {
      const fire = () => { c.dispatchEvent(new Event('input', { bubbles: true })); c.dispatchEvent(new Event('change', { bubbles: true })); };
      const old = c.type === 'checkbox' ? c.checked : c.value;
      const vals = c.tagName === 'SELECT' ? [...c.options].map((o) => o.value) : c.type === 'checkbox' ? [!old, old] : [c.min, c.max, old];
      for (const v of vals) { if (c.type === 'checkbox') c.checked = v; else c.value = v; fire(); await wait(); __game.step(2); }
      if (c.type === 'checkbox') c.checked = old; else c.value = old; fire(); n.push(c.dataset.k || c.id || c.name);
    }
    localStorage.setItem('namma-bengaluru-settings-v1', before);
    return n;
  });
  console.log(r.length ? 'ok  ' : 'FAIL', 'settings', r.join(' '), el()); if (!r.length) bad++;
}
if (!ONLY || ONLY.includes('resize')) {
  await page.evaluate(() => document.exitFullscreen?.().catch(() => {})); // (touch start goes full screen)
  for (const [w, h] of [[300, 600], [900, 420], [480, 270]]) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(700); }
  console.log('ok   resize', await page.evaluate(() => [__game.renderer.domElement.clientWidth, __game.camera.aspect.toFixed(2)].join(' ')), el());
}
// A few minutes of city life, driving between places: positions stay finite, and what's on the GPU
// and in the lists levels off.
await check('soak', async () => {
  const g = __game, p = g.player, rows = [], E = g.layout.edges.filter((e) => e.len > 120 && !e.flyover);
  const count = () => { let n = 0; g.scene.traverse(() => n++); const m = g.renderer.info.memory; return [m.geometries, m.textures, n, g.free.length, g.streetLife.peds.length, g.pickups.items.length]; };
  await calm();
  for (let k = 0; k < 8; k++) {
    const e = E[(k % 2) * 40]; teleport(e.from.x + e.dir.x * 60 + e.dir.z * 9, e.from.z + e.dir.z * 60 - e.dir.x * 9); g.world.reseed();
    g.police.level = 3; for (let q = 0; q < 6; q++) { p.health = 100; p.dead = false; g.police.bustT = 0; await adv(150); }
    for (const a of g.traffic.agents.slice(0, 3)) { a.v.health = 1; g.world.explode(a.v.x, 0, a.v.z, null); }
    await calm(); await adv(60); await new Promise((r) => setTimeout(r, 1200));
    if (k % 2) rows.push(count());
  }
  const grow = rows[3][0] - rows[1][0];
  return { 'geometries textures objects free peds pickups': rows, fail: grow > 250 ? [`${grow} more geometries in two rounds`] : [] };
});
if (!ONLY || ONLY.includes('reload')) {
  await page.evaluate(() => { __game.story.done = ['delivery', 'collection']; __game.story.save(); });
  await load();
  const r = await page.evaluate(() => [__game.story.done.length, __game.missions.money, localStorage.getItem('namma-bengaluru-boot')]);
  console.log(r[0] === 2 && r[1] === 1000 ? 'ok  ' : (bad++, 'FAIL'), 'reload', JSON.stringify(r), el());
}
await browser.close();
console.log(bad ? `${bad} problem(s)` : 'all good', el());
process.exit(bad ? 1 : 0);
