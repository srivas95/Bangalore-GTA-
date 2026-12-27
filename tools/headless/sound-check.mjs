// Sound check: plays situations that have gone wrong before and looks at what the audio engine does
// (which recordings it plays, how loud, what's still running), plus the level of the final mix.
//   PLAYWRIGHT=.../index.mjs node tools/headless/sound-check.mjs
// Env: GAME_URL (default http://localhost:4173), QS ("detail=lite"), ONLY=radio,horn (some checks).
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const T0 = Date.now(), el = () => ((Date.now() - T0) / 1000).toFixed(0) + 's', ONLY = process.env.ONLY?.split(',');
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
let bad = 0, block = null, blocked = 0;
page.on('crash', () => { console.log('[crash] renderer died', el()); process.exit(2); });
page.on('pageerror', (e) => { bad++; console.log('[pageerror]', e.message, e.stack?.split('\n').slice(1, 4).join(' | ')); });
await page.route(/open-meteo/, (r) => r.abort());
await page.route(/\/audio\/.*\.mp3/, (r) => { if (block?.test(r.request().url())) { blocked++; return r.abort(); } return r.continue(); });
await page.addInitScript(() => {
  localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'low', dynamicRes: false }));
  // Nothing is drawn (the checks step the game themselves): software rendering would starve the audio.
  const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => (window.__noDraw ? 0 : raf(f));
  // Every looping source that's started, to see that it's stopped again.
  window.__loops = new Set();
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) { if (this.loop) { __loops.add(this); this.addEventListener('ended', () => __loops.delete(this)); } return start.apply(this, a); };
});
await page.goto(`${process.env.GAME_URL || 'http://localhost:4173'}/?${process.env.QS || 'detail=lite'}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 800000 });
await page.evaluate(() => { window.__noDraw = true; document.getElementById('start').click(); });
await page.waitForFunction(() => __game.audio.loaded && __game.audio.ctx?.state === 'running', null, { timeout: 40000, polling: 100 });
console.log('loaded', el());
await page.evaluate(() => {
  const g = __game, A = g.audio, p = g.player;
  window.adv = async (n) => { for (let k = 0; k < n; k += 10) { g.step(Math.min(10, n - k)); await new Promise((r) => setTimeout(r, 0)); } };
  window.wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.tap = (code) => { g.input.pressed.add(code); g.step(1); };
  window.sit = (v) => { v.removeRider(); p.finishEnter(v, g.world); g.step(1); };
  window.calm = async () => { g.police.reset(); g.input.keys.clear(); if (p.vehicle) p.exitVehicle(g.world, true); p.transition = null; p.dead = false; p.health = 100; g.missions.money = 50000; for (const a of g.traffic.agents.slice()) g.traffic.despawn(a); await adv(5); };
  // What gets played while fn runs: [recording, level].
  const play = A.play.bind(A); let log = null;
  A.play = (key, o = {}) => { const r = play(key, o); log?.push([key, r ? r.gv : 0]); return r; };
  window.heard = async (fn) => { log = []; await fn(); const l = log; log = null; return l; };
  window.loudest = (l, re) => +Math.max(0, ...l.filter(([k]) => re.test(k)).map(([, v]) => v)).toFixed(3);
});
const check = async (name, fn) => {
  if (ONLY && !ONLY.includes(name)) return;
  try {
    const r = await page.evaluate(fn), ok = !r.fail?.length;
    if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', name, JSON.stringify(r), el());
  } catch (e) { bad++; console.log('FAIL', name, 'threw', e.message.slice(0, 300), el()); }
};

// Something crashing two streets away isn't as loud as something crashing into you.
await check('distance', async () => {
  const g = __game, p = g.player, fail = []; await calm();
  const crash = async (d) => { const a = g.world.park('hatch', p.x + d, p.z, 0), b = g.world.park('hatch', p.x + d, p.z + 5, 0); g.step(1); a.vz = 14; const l = await heard(() => adv(30)); a.temp = b.temp = true; return loudest(l, /^(crash|metal)/); };
  const knock = async (d) => { const q = g.streetLife.spawnFleeing(p.x + d, p.z, p.x, p.z); const l = await heard(() => g.streetLife.knock(q, 6, 0, g.audio)); return loudest(l, /./); };
  const bullet = async (d) => { const v = g.world.park('hatch', p.x + d, p.z + 9, 0); v.temp = true; const l = await heard(() => g.world.bulletHit({ kind: 'vehicle', target: v, x: v.x, y: 1, z: v.z }, { dmg: 5 }, { x: 1, y: 0, z: 0 }, null)); return loudest(l, /./); };
  const r = { crashNear: await crash(8), crashFar: await crash(200), knockNear: await knock(4), knockFar: await knock(200), bulletFar: await bullet(150) };
  if (r.crashFar > 0.2 * r.crashNear) fail.push('a crash 200 m away is as loud as one here');
  if (r.knockFar > 0.2 * r.knockNear) fail.push('someone knocked down 200 m away is as loud as here');
  if (r.bulletFar > 0.1) fail.push('a bullet hitting a car 150 m away is loud');
  if (!r.crashNear || !r.knockNear) fail.push('nothing heard close by');
  return { ...r, fail };
});
// Every vehicle near you gets one engine voice, with its real throttle.
await check('engines', async () => {
  const g = __game, p = g.player, A = g.audio, fail = []; await calm();
  const seen = []; const consider = A.place.bind(A); let calls = 0;
  const near = ['hatch', 'suv'].map((t, k) => { const v = g.world.park(t, p.x + 9 + k * 5, p.z, 0); v.driver = 'ai'; v.temp = true; return v; });
  g.step(1);
  A.place = (x, z, ...a) => { if (near.some((v) => v.x === x && v.z === z)) calls++; return consider(x, z, ...a); };
  g.step(1); delete A.place;
  if (calls > near.length) fail.push(`${calls} engine updates for ${near.length} vehicles`);
  for (const v of near) v.driver = null; await adv(2);
  // Walking up to a parked car doesn't start it.
  await calm(); for (const v of near) v.x += 60;
  const c = g.world.park('hatch', p.x + 12, p.z, 0); g.step(1); p.x = c.x + c.spec.width / 2 + 0.7; p.z = c.z; p.y = c.y; p.knock = 0; g.step(1);
  const trying = p.tryEnter(g.world); let early = false; if (!trying || c.driver !== 'player') fail.push('could not get into the parked car'); for (let k = 0; k < 20 && !p.vehicle; k++) { g.step(1); early = early || (!p.vehicle && A.traffic.has(c)); }
  if (early) fail.push('a parked car starts before you are in it');
  await calm();
  // Every time you get on a motorbike it starts up.
  const b = g.world.park('bike', p.x + 3, p.z, 0); b.temp = true; g.step(1); const starts = [];
  for (let k = 0; k < 2; k++) { starts.push((await heard(async () => { sit(b); await adv(3); })).filter(([q]) => q.startsWith('start_')).length); p.exitVehicle(g.world, true); await adv(3); }
  if (starts[0] !== 1 || starts[1] !== 1) fail.push('starter: ' + starts);
  // Electric ones don't sound like petrol cars.
  const ev = [];
  for (const [t, o] of [['evCar', {}], ['evMini', {}], ['scooter', { model: 'ola' }], ['scooter', { model: 'activa' }]]) { await calm(); const e = g.world.park(t, p.x + 3, p.z, 0, o); e.temp = true; sit(e); await adv(3); ev.push(A.pEng?.cls); }
  if (ev.join() !== 'ev,ev,ev,scooter') fail.push('electric vehicles with the wrong engine: ' + ev);
  return { calls, starts, ev, fail };
});
await check('radio', async () => {
  const g = __game, p = g.player, A = g.audio, fail = []; await calm();
  const v = g.world.park('hatch', p.x + 3, p.z, 0); v.temp = true; sit(v); await adv(5);
  const on = !!A.synth.radioTimer; p.damage(500, p.x + 1, p.z, g.world); await adv(330);
  const after = !!A.synth.radioTimer && !p.vehicle;
  if (!on) fail.push('no radio in a car'); if (after) fail.push('the radio plays on after you die at the wheel');
  return { on, after, fail };
});
await check('horn', async () => {
  const g = __game, p = g.player, A = g.audio, fail = [];
  const held = () => !!(A.hold || A.synth.holdHorn);
  await calm(); let v = g.world.park('hatch', p.x + 3, p.z, 0); v.temp = true; sit(v);
  g.input.keys.add('KeyH'); await adv(5); const on = held(); g.input.keys.clear(); await adv(2); const off = !held();
  if (!on || !off) fail.push('press and release');
  g.input.keys.add('KeyH'); await adv(5); p.damage(500, p.x + 1, p.z, g.world); await adv(10); if (held()) fail.push('blares on after you die'); g.input.keys.clear(); await adv(330);
  await calm(); v = g.world.park('hatch', p.x + 3, p.z, 0); v.temp = true; sit(v); g.input.keys.add('KeyH'); await adv(5);
  g.world.garages.open ? 0 : 0; g.world.garages.site = g.world.garages.sites[0]; g.world.garages.page = 'main'; g.world.garages.sel = 0; g.world.garages.menu = true; await adv(5); if (held()) fail.push('blares on in the garage menu');
  g.input.keys.clear(); g.world.garages.close(); await adv(2);
  // Pressed before its recording had loaded, let go after.
  const b = A.buf.horn_car; delete A.buf.horn_car; A.loading.horn_car = Promise.resolve();
  g.input.keys.add('KeyH'); await adv(3); const synth = held(); A.buf.horn_car = b; delete A.loading.horn_car; await adv(3); g.input.keys.clear(); await adv(3);
  if (!synth) fail.push('no stand-in horn'); if (held()) fail.push('stand-in horn never stops'); A.synth.hornHold('car', false);
  // Held horns keep sounding: no hole in the loop.
  await calm();
  const holes = {}, start = {};
  for (const kind of ['scooter', 'bike', 'sport', 'auto', 'car', 'car2', 'suv', 'bus', 'air', 'lorry']) {
    const an = A.ctx.createAnalyser(); an.fftSize = 2048; A.sfx.connect(an); const d = new Float32Array(2048), lv = [];
    A.hornHold(kind, true); await wait(150);
    for (let k = 0; k < 22; k++) { an.getFloatTimeDomainData(d); lv.push(Math.sqrt(d.reduce((s, q) => s + q * q, 0) / d.length)); await wait(30); }
    A.hornHold(kind, false); A.sfx.disconnect(an); await wait(120);
    start[kind] = +Math.sqrt(lv.slice(0, 6).reduce((q, w) => q + w * w, 0) / 6).toFixed(3);
    const m = lv.slice().sort((a, b) => a - b); holes[kind] = +(m[1] / m[11]).toFixed(2); if (kind !== 'lorry' && holes[kind] < 0.15) fail.push(kind + ' horn drops out while held');
  }
  // The big ones are at least about as loud as a car's from the start.
  for (const kind of ['bus', 'air', 'lorry']) if (start[kind] < 0.5 * start.car) fail.push(kind + ' horn is too quiet');
  return { holes, start, fail };
});
// The city drops to nothing for good if a file is missing, but doesn't ask for it every frame.
if (!ONLY || ONLY.includes('retry')) {
  block = /amb_night|amb_city_night/;
  await page.evaluate(async () => { await calm(); __game.env.hour = 23; for (let k = 0; k < 60; k++) { __game.env.hour = 23; __game.step(3); await wait(50); } });
  const ok = blocked <= 6; if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'FAIL', 'retry', `${blocked} requests in 3 s for two missing files`, el()); block = null;
}
await check('interrupted', async () => {
  // iOS: a phone call leaves the context "interrupted", not "suspended".
  const A = __game.audio, fail = []; let n = 0; const real = A.ctx;
  A.ctx = { state: 'interrupted', resume: () => { n++; return Promise.resolve(); } }; A.start(); A.ctx = real;
  if (!n) fail.push('sound never comes back after a phone call');
  return { resumed: n, fail };
});
await check('voices', async () => {
  const A = __game.audio, src = ['vo_hi_chor', 'vo_kn_namaskara', 'vo_kn_nanage_sahaya_madi', 'vo_kn_he', 'vo_kn_hogi', 'vo_kn_nillisi', 'vo_kn_swalpa', 'vo_kn_dhanyavadagalu'], fail = [], out = {};
  const female = { a: false, s: true, d: true, t: false, j: true, v: true, m: false };
  for (const s of src) for (const gender of ['m', 'f']) for (let k = 0; k < 6; k++) { const l = await heard(() => A.voice(s, { gender })); if (l.length && female[l[0][0].split('_').pop()] !== (gender === 'f')) out[`${s} (${gender})`] = l[0][0]; }
  for (const k in out) fail.push(`${k} is spoken by the other sex`);
  return { fail };
});
await check('people', async () => {
  // Someone punched or shot doesn't sound like a car crash.
  const g = __game, p = g.player, fail = []; await calm();
  const q = g.streetLife.spawnFleeing(p.x + 2, p.z, p.x, p.z);
  const l = await heard(() => g.streetLife.hit(q, 500, 1, 0, g.world, false, true));
  if (loudest(l, /^crash/)) fail.push('a shot person sounds like a car crash');
  // Swimming isn't footsteps.
  await calm(); const depth = g.world.waterDepth; g.input.keys.add('KeyW');
  const walk = await heard(() => adv(90)); g.world.waterDepth = () => 2; await adv(20);
  const swim = await heard(() => adv(90)); g.world.waterDepth = depth; g.input.keys.clear(); await adv(20);
  if (!loudest(walk, /^step/)) fail.push('no footsteps'); if (loudest(swim, /^step/)) fail.push('footsteps while swimming');
  return { heard: [...new Set(l.map(([k]) => k))], fail };
});
await check('passby', async () => {
  const A = __game.audio, g = __game, p = g.player, fail = []; await calm(); delete A.buf.passby_truck;
  const v = g.world.park('bus', p.x + 5, p.z - 40, 0); v.driver = 'ai'; v.temp = true; const L = await heard(async () => {
    for (let k = 0; k < 140; k++) { const c = g.camera.position; v.x = c.x + 4; v.z = c.z - 40 + k * 0.6; v.vx = 0; v.vz = 14; g.step(1); await wait(8); }
  }); v.driver = null;
  const n = L.filter(([k, l]) => k === 'passby_truck' && l > 0).length; if (n !== 1) fail.push(`${n} whooshes for the first bus past`);
  return { n, fail };
});
await check('siren', async () => {
  const g = __game, p = g.player, A = g.audio, fail = []; await calm();
  const v = g.world.park('hoysala', p.x + 3, p.z, 0); v.temp = true; sit(v); v.siren = true; await adv(10); await wait(500);
  const s = A.sirens[0].g, an = A.ctx.createAnalyser(); an.fftSize = 2048; s.connect(an); const d = new Float32Array(2048); let since = 0, hole = 0;
  for (const t0 = A.ctx.currentTime; A.ctx.currentTime < t0 + 7;) { an.getFloatTimeDomainData(d); const t = A.ctx.currentTime; if (Math.sqrt(d.reduce((q, w) => q + w * w, 0) / d.length) > 0.006) since = t; else if (since) hole = Math.max(hole, t - since); await wait(15); }
  s.disconnect(an); v.siren = false; g.step(1); await adv(5);
  if (hole > 0.4) fail.push(`${hole.toFixed(2)} s of silence in the siren`);
  return { hole: +hole.toFixed(2), fail };
});
// Busy streets, day, night and rain: nothing left running, no NaN, and the mix doesn't clip.
await check('mix', async () => {
  const g = __game, p = g.player, A = g.audio, fail = [], rows = {}; await calm(); g.world.reseed(); await adv(60); // (traffic back on the streets)
  const an = A.ctx.createAnalyser(); an.fftSize = 8192; A.comp.connect(an); const d = new Float32Array(8192);
  for (const [name, hour, rain] of [['day', 18, false], ['night', 1, false], ['storm', 19, true]]) {
    g.env.hour = hour; g.env.setRain(rain); let peak = 0, sum = 0, n = 0, nan = false;
    const l = await heard(async () => { for (let k = 0; k < 24; k++) { p.health = 100; g.step(5); await wait(90); an.getFloatTimeDomainData(d); for (const q of d) { if (!Number.isFinite(q)) nan = true; const a = Math.abs(q); if (a > peak) peak = a; sum += q * q; n++; } } });
    rows[name] = { peak: +peak.toFixed(2), rmsDb: +(10 * Math.log10(sum / n + 1e-12)).toFixed(1), oneShots: l.length, loops: __loops.size, engines: A.traffic.size };
    if (nan) fail.push(name + ': NaN in the mix'); if (peak > 1) fail.push(`${name}: clips (${peak.toFixed(2)})`); if (sum / n < 1e-7) fail.push(name + ': silent');
  }
  g.env.setRain(false); A.comp.disconnect(an);
  await calm(); g.world.trafficScale = 0; for (let k = 0; k < 12; k++) { for (const a of g.traffic.agents.slice()) g.traffic.despawn(a); g.step(5); await wait(60); }
  const known = Object.keys(A.beds).length + Object.keys(A.loops || {}).length + (A.sirens ? 2 : 0) + 2 + [...A.traffic.values()].reduce((s, q) => s + q.layers.length, 0) + (A.pEng?.layers.length || 0);
  if (__loops.size > known) fail.push(`${__loops.size} loops running, ${known} accounted for`);
  return { ...rows, left: [__loops.size, known], fail };
});
await check('pause', async () => {
  const g = __game, A = g.audio, fail = []; await calm();
  document.exitPointerLock?.(); g.setPaused?.(true); A.suspend(); await wait(200); const s = A.ctx.state; A.start(); await wait(300);
  if (s !== 'suspended' || A.ctx.state !== 'running') fail.push(`${s}, then ${A.ctx.state}`);
  A.setVolume(0); const z = A.master.gain.value; A.setVolume(0.8); if (z !== 0) fail.push('volume 0 is not silent');
  return { fail };
});
await browser.close();
console.log(bad ? `${bad} problem(s)` : 'all good', el());
process.exit(bad ? 1 : 0);
