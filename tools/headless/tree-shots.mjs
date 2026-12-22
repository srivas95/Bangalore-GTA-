// Trees: screenshots in places with a lot of them (Cubbon Park, Lalbagh, an avenue, a lake shore,
// the countryside, a view over the city) plus render stats (draw calls, triangles, the time to render
// a frame) at each.
//   TREES=0 uses the old procedural trees, for comparison. OUT=dir PREFIX=name DETAIL=lite|full.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const OUT = process.env.OUT || 'out', PREFIX = process.env.PREFIX || 'trees', DETAIL = process.env.DETAIL || 'lite';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
page.on('crash', () => { console.log('[crash]'); process.exit(1); });
await page.addInitScript((d) => localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'high', dynamicRes: false, detail: d })), DETAIL);
await page.goto(`http://localhost:4173/?detail=${DETAIL}${process.env.TREES === '0' ? '&trees=0' : ''}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 400000 });
await page.click('#start');
await page.waitForTimeout(1200);

const step = async (n) => { for (let i = 0; i < n; i += 20) { await page.evaluate((k) => __game.step(k), Math.min(20, n - i)); await new Promise((r) => setTimeout(r, 0)); } };
// [name, lat, lon, camera height, heading (degrees, 0 = north, 90 = east), pitch (degrees, down)]
const SHOTS = [
  ['cubbon', 12.9742, 77.5915, 1.8, 70, -4],
  ['cubbon-high', 12.9725, 77.5900, 32, 50, 18],
  ['lalbagh', 12.9505, 77.5850, 2.0, 20, -3],
  ['avenue', 12.9300, 77.5830, 2.2, 0, 0, 'avenue'],   // Jayanagar: along the nearest road with avenue trees
  ['ulsoor', 12.9800, 77.6200, 2.5, 20, 2],
  ['rural', 12.9850, 77.4600, 2.2, 0, 0],
  ['city-high', 12.9600, 77.5800, 120, 20, 14],
];
const MX = 108600 / 3, MZ = 110600 / 3, LAT0 = 12.9767, LON0 = 77.5713;
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
for (const [name, lat, lon, h, hd, pitch, along] of SHOTS) {
  if (only && !only.includes(name)) continue;
  const x = (lon - LON0) * MX, z = (LAT0 - lat) * MZ;
  const place = () => page.evaluate(([x, z, h, hd, pitch, along]) => {
    const g = __game, cam = g.camera;
    window.__freeCam = true; g.env.hour = 10.5;
    if (along) {   // stand in the road by the nearest tree of that kind, looking along the road
      const t = g.city.trees.filter((t) => t.k === along).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
      const hit = t && g.layout.edgeAt(t.x, t.z);
      if (hit) {
        const { e } = hit, l = Math.hypot(e.b.x - e.a.x, e.b.z - e.a.z), ux = (e.b.x - e.a.x) / l, uz = (e.b.z - e.a.z) / l;
        const px = e.a.x + (e.b.x - e.a.x) * hit.t, pz = e.a.z + (e.b.z - e.a.z) * hit.t;
        x = px - ux * 20; z = pz - uz * 20; hd = Math.atan2(ux, -uz) * 180 / Math.PI;
      }
    }
    g.player.x = x; g.player.z = z; g.world.focus.x = x; g.world.focus.z = z;
    const gy = g.layout.groundHeight(x, z) || 0;
    const a = hd * Math.PI / 180, p = pitch * Math.PI / 180;
    cam.position.set(x, gy + h, z);
    cam.lookAt(x + Math.sin(a) * Math.cos(p) * 10, gy + h - Math.sin(p) * 10, z - Math.cos(a) * Math.cos(p) * 10);
    cam.updateMatrixWorld();
  }, [x, z, h, hd, pitch, along]);
  await place();
  await step(200);
  await place();
  await step(2);
  await place();
  const stats = await page.evaluate(() => {
    const g = __game;
    g.renderer.info.autoReset = false; g.renderer.info.reset();
    const t0 = performance.now();
    for (let i = 0; i < 4; i++) g.renderer.render(g.scene, g.camera);
    const ms = (performance.now() - t0) / 4;
    const info = { calls: g.renderer.info.render.calls / 4, tris: Math.round(g.renderer.info.render.triangles / 4), ms: Math.round(ms) };
    g.renderer.info.autoReset = true;
    return info;
  });
  console.log(name, JSON.stringify(stats));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${PREFIX}_${name}.png`, timeout: 240000 });
}
console.log('heap MB', await page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize || 0) / 1e6)));
await browser.close();
