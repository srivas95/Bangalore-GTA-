// Traffic cost: fills the streets for a simulated minute, then counts the triangles of every vehicle
// in traffic (the game's own models and the traffic-cars pack separately) and renders the street
// both ways with stats (draw calls, triangles, frame time).
//   PARTS=0 uses the primitive wheels and mirrors (?parts=0), for comparison.
//   DETAIL=lite|full OUT=dir PREFIX=name
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const OUT = process.env.OUT || 'out', PREFIX = process.env.PREFIX || 'traffic', DETAIL = process.env.DETAIL || 'lite';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('crash', () => { console.log('[crash]'); process.exit(1); });
await page.addInitScript((d) => localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'high', dynamicRes: false, detail: d })), DETAIL);
await page.goto(`http://localhost:4173/?detail=${DETAIL}${process.env.PARTS === '0' ? '&parts=0' : ''}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 400000 });
await page.click('#start');
await page.waitForTimeout(1200);

const fill = await page.evaluate(() => {
  const g = __game;
  window.__freeCam = true;
  g.env.hour = 11; g.env.rain = 0; g.env.rainTarget = 0; g.env.weatherTimer = 1e9;
  document.getElementById('hud').style.display = 'none';
  // The widest long road near the start.
  const p = g.player.pos;
  let best = null, bs = -1e9;
  for (const e of g.layout.edges) {
    const mx = (e.from.x + e.to.x) / 2, mz = (e.from.z + e.to.z) / 2, d = Math.hypot(mx - p.x, mz - p.z);
    if (e.len < 90 || d > 700) continue;
    const sc = (e.und.w || 8) * 10 - d * 0.05;
    if (sc > bs) { bs = sc; best = { x: mx, z: mz, dx: e.dir.x, dz: e.dir.z, w: e.und.w }; }
  }
  window.spot = best;
  g.player.x = best.x; g.player.z = best.z;
  g.traffic.target = 170;
  for (let k = 0; k < 60; k++) g.step(60);
  const t = { own: 0, ownN: 0, pack: 0, packN: 0 };
  for (const a of g.traffic.agents) {
    const m = a.v.model;
    const tris = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
    const n = tris(m.mesh.geometry) + (m.decalMesh ? tris(m.decalMesh.geometry) : 0);
    if (m.pack) { t.pack += n; t.packN++; } else { t.own += n; t.ownN++; }
  }
  return { agents: g.traffic.agents.length, ...t, ownAvg: Math.round(t.own / t.ownN), packAvg: Math.round(t.pack / t.packN) };
});
console.log('traffic', JSON.stringify(fill));
// (A view from higher up ran the page out of memory in the container.)
for (const [name, back, h, ahead] of [['street', 6, 1.7, 40], ['back', -6, 1.7, -40]]) {
  const stats = await page.evaluate(([back, h, ahead]) => {
    const g = __game, s = window.spot;
    g.camera.position.set(s.x - s.dx * back, h, s.z - s.dz * back);
    g.camera.fov = 62; g.camera.updateProjectionMatrix();
    g.camera.lookAt(s.x + s.dx * ahead, 1, s.z + s.dz * ahead);
    g.step(1);
    g.renderer.info.autoReset = false; g.renderer.info.reset();
    const t0 = performance.now();
    for (let i = 0; i < 4; i++) g.renderer.render(g.scene, g.camera);
    const ms = (performance.now() - t0) / 4;
    const info = { calls: g.renderer.info.render.calls / 4, tris: Math.round(g.renderer.info.render.triangles / 4), ms: Math.round(ms) };
    g.renderer.info.autoReset = true;
    return info;
  }, [back, h, ahead]);
  console.log(name, JSON.stringify(stats));
  await page.screenshot({ path: `${OUT}/${PREFIX}_${name}.png`, timeout: 240000 });
}
await browser.close();
