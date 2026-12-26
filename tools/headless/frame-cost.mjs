// What a frame costs in busy streets, for comparing one build with another: draw calls and
// triangles (camera and shadow pass) and the JavaScript time of the game step and of
// renderer.render. The GPU's own time can't be measured here (SwiftShader is a software renderer).
//   URL=http://localhost:4173/ DETAIL=full|lite SCENES=street,spawn,avenue,night OUT=dir (screenshots)
// Math.random is seeded, animation frames are off, and after 900 steps of warm-up a camera drives
// down the road for N=240 frames of step(1) + render; GL draws are counted but not executed while
// timing. `hash` sums up where every vehicle is. Equal: both builds simulated the very same street.
// (Different doesn't mean the game changed: three.js draws its object ids from Math.random too.)
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
import fs from 'node:fs';
const { DETAIL = 'full', OUT = '', N = 240 } = process.env, lite = DETAIL !== 'full';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('crash', () => { console.log('[crash]'); process.exit(1); });
await page.addInitScript(([detail, lite]) => {
  // The presets a phone and a desktop start with, but always at full resolution scaling.
  localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({
    ...(lite ? { quality: 'low', resScale: 0.85, shadows: 'near', bloom: false, drawDist: 0.7, traffic: 0.6, peds: 0.5 }
      : { quality: 'high', resScale: 1, shadows: 'full', bloom: false, drawDist: 1, traffic: 1, peds: 1 }), dynamicRes: false, liveWeather: false, detail }));
  let s = 12345;
  window.__seed = (v) => { s = v; };
  Math.random = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => (window.__noRaf ? 0 : raf(f));
  const P = WebGL2RenderingContext.prototype, C = (window.__C = { skip: false, draws: 0, tris: 0 });
  for (const [name, cnt, inst] of [['drawArrays', 2], ['drawElements', 1], ['drawArraysInstanced', 2, 3], ['drawElementsInstanced', 1, 4]]) {
    const o = P[name];
    P[name] = function (...a) { C.draws++; if (a[0] === 4) C.tris += (a[cnt] / 3) * (inst ? a[inst] : 1); if (!C.skip) o.apply(this, a); };
  }
}, [DETAIL, lite]);
await page.goto(`${process.env.URL || 'http://localhost:4173/'}?detail=${DETAIL}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 400000, polling: 500 });
await page.evaluate(() => { window.__noRaf = true; });
await page.click('#start');
await page.waitForTimeout(500);
await page.evaluate(() => {
  const g = __game;
  window.__freeCam = true; window.__home = { x: g.player.x, z: g.player.z };
  g.env.rain = g.env.rainTarget = 0; g.env.weatherTimer = 1e9; g.env.cloudsLocked = true; g.env.timeScale = 0;
  window.draw = (shadow) => {
    g.renderer.shadowMap.needsUpdate = shadow;
    g.offscreen?.hide(g.camera); g.renderer.render(g.scene, g.camera); g.offscreen?.restore();
  };
  // The middle of the widest long road near (x, z).
  window.road = (x, z, r) => {
    let best = null, bs = -Infinity;
    for (const e of g.layout.edges) {
      const mx = (e.from.x + e.to.x) / 2, mz = (e.from.z + e.to.z) / 2, d = Math.hypot(mx - x, mz - z), sc = (e.und.w || 8) * 10 - d * 0.05;
      if (e.len >= 90 && d <= r && sc > bs) { bs = sc; best = { x: mx, z: mz, dx: e.dir.x, dz: e.dir.z }; }
    }
    return best;
  };
});
const HOUR = { street: 17.2, spawn: 17.2, avenue: 11, night: 20 };
for (const name of (process.env.SCENES || 'street,spawn,avenue,night').split(',')) {
  await page.evaluate(([name, hour]) => {
    const g = __game, h = __home, park = g.layout.blocks.filter((b) => b.zone === 'park').sort((a, b) => Math.hypot(a.cx, a.cz) - Math.hypot(b.cx, b.cz))[0];
    const s = (window.__spot = name === 'spawn' ? { x: h.x, z: h.z, dx: 0, dz: -1 } : name === 'avenue' ? road(park.cx, park.cz, 600) : road(h.x, h.z, 700));
    __seed(777); g.env.hour = hour;
    // The player waits beside the road, out of the traffic's way.
    g.player.x = s.x; g.player.z = s.z;
    for (let k = 0; k < 40; k++) { const x = s.x + s.dz * k, z = s.z - s.dx * k; if (!g.layout.roadAt(x, z)) { g.player.x = x + s.dz; g.player.z = z - s.dx; break; } }
    window.cam = (i) => {
      const y = Math.sin(i * 0.035) * 0.35, dx = s.dx * Math.cos(y) - s.dz * Math.sin(y), dz = s.dz * Math.cos(y) + s.dx * Math.sin(y), a = i * 0.15 - 6;
      g.camera.position.set(s.x + s.dx * a, 2.2, s.z + s.dz * a); g.camera.lookAt(g.camera.position.x + dx * 40, 1.2, g.camera.position.z + dz * 40); g.camera.updateMatrixWorld();
    };
    cam(0); g.world.reseed();
  }, [name, HOUR[name]]);
  for (let k = 0; k < 30; k++) await page.evaluate(() => { __game.player.health = 100; __game.step(30); });
  await page.evaluate(() => { draw(true); }); // compile and upload
  const r = await page.evaluate((N) => {
    const g = __game, C = __C, step = [], render = [], med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
    C.skip = true;
    for (let i = -30; i < N; i++) {
      if (!i) C.draws = C.tris = 0;
      cam(Math.max(0, i));
      const a = performance.now(); g.step(1);
      const b = performance.now(); g.blobs.update(g.camera, false); g.halos.update(g.camera, g.env.night, g.signals, false); draw(false);
      if (i >= 0) { step.push(b - a); render.push(performance.now() - b); }
    }
    const o = { draws: Math.round(C.draws / N), tris: Math.round(C.tris / N), stepMs: +med(step).toFixed(1), renderMs: +med(render).toFixed(1) };
    cam(0); C.draws = C.tris = 0; draw(false); const d = C.draws, t = C.tris; C.draws = C.tris = 0; draw(true);
    o.shadowDraws = C.draws - d; o.shadowTris = Math.round(C.tris - t);
    let h = 0; for (const a of g.traffic.agents) for (const v of [a.v.x, a.v.z, a.v.heading]) h = (Math.imul(h, 31) + Math.round(v * 1e6)) | 0;
    C.skip = false;
    return { ...o, vehicles: g.traffic.agents.length, people: g.streetLife.peds.length, hash: h };
  }, +N);
  console.log(DETAIL, name, JSON.stringify(r));
  if (OUT) {
    const url = await page.evaluate(() => { draw(true); return __game.renderer.domElement.toDataURL('image/png'); });
    fs.writeFileSync(`${OUT}/${DETAIL}_${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
  }
}
await browser.close();
