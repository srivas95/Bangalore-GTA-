// People: street-level screenshots of a crowd and close-ups of the player, plus render stats
// (draw calls, triangles) and the time to render a frame at a busy spot.
//   PEOPLE=0 uses the old primitive people, for comparison. OUT=dir PREFIX=name.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const OUT = process.env.OUT || 'out', PREFIX = process.env.PREFIX || 'people';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
page.on('crash', () => { console.log('[crash]'); process.exit(1); });
await page.addInitScript(() => localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'high', dynamicRes: false, detail: 'lite' })));
await page.goto(`http://localhost:4173/?detail=lite${process.env.PEOPLE === '0' ? '&people=0' : ''}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 400000 });
await page.click('#start');
await page.waitForTimeout(1200);

const step = async (n) => { for (let i = 0; i < n; i += 20) { await page.evaluate((k) => __game.step(k), Math.min(20, n - i)); await new Promise((r) => setTimeout(r, 0)); } };
// [name, lat, lon, camera offset east, height, south, look height]
const SHOTS = [
  ['majestic', 12.9762, 77.5745, 4, 1.8, 9, 1.2],
  ['kbs', 12.9772, 77.5728, 6, 2.2, 12, 1.2],
  ['market', 12.9660, 77.5752, 5, 2.0, 10, 1.2],
];
const MX = 108600 / 3, MZ = 110600 / 3, LAT0 = 12.9767, LON0 = 77.5713;
for (const [name, lat, lon, ox, oy, oz, ly] of SHOTS) {
  const x = (lon - LON0) * MX, z = (LAT0 - lat) * MZ;
  await page.evaluate(([x, z]) => { const g = __game; window.__freeCam = true; g.env.hour = 10.5; g.player.x = x; g.player.z = z; g.world.focus.x = x; g.world.focus.z = z; }, [x, z]);
  await step(240);
  const stats = await page.evaluate(([x, z, ox, oy, oz, ly]) => {
    const g = __game;
    // Look at the nearest few pedestrians.
    const peds = g.streetLife.peds.filter((p) => p.h.group.visible).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    const t = peds[0] || { x, z };
    g.camera.position.set(t.x + ox, (t.y || 0) + oy, t.z + oz); g.camera.lookAt(t.x, (t.y || 0) + ly, t.z); g.camera.updateMatrixWorld();
    g.renderer.info.autoReset = false; g.renderer.info.reset();
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) g.renderer.render(g.scene, g.camera);
    const ms = (performance.now() - t0) / 5;
    const info = { calls: g.renderer.info.render.calls / 5, tris: Math.round(g.renderer.info.render.triangles / 5), ms: Math.round(ms) };
    g.renderer.info.autoReset = true;
    return { ...info, peds: peds.length, near: peds.filter((p) => Math.hypot(p.x - t.x, p.z - t.z) < 14).length };
  }, [x, z, ox, oy, oz, ly]);
  console.log(name, JSON.stringify(stats));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${PREFIX}_${name}.png`, timeout: 240000 });
}
// A row of pedestrians in front of the camera, close enough for full detail.
for (const [tag, dist] of [['row', 4.5]]) {
  await page.evaluate(([dist]) => {
    const g = __game, cam = g.camera;
    const peds = g.streetLife.peds.filter((p) => p.state !== 'down').slice(0, 10);
    const f = new cam.position.constructor(); cam.getWorldDirection(f); f.y = 0; f.normalize();
    const side = new cam.position.constructor(f.z, 0, -f.x);
    const gy = g.layout.groundHeight(cam.position.x + f.x * dist, cam.position.z + f.z * dist);
    peds.forEach((p, i) => {
      const k = (i - (peds.length - 1) / 2) * (dist < 10 ? 0.85 : 1.6);
      p.state = 'idle'; // stands still where it's put
      p.x = cam.position.x + f.x * dist + side.x * k; p.z = cam.position.z + f.z * dist + side.z * k; p.y = gy;
      p.h.group.visible = true;
      p.h.group.position.set(p.x, gy, p.z);
      p.h.group.rotation.y = Math.atan2(-f.x, -f.z) + (i % 3 - 1) * 0.35;
      p.h.group.updateMatrixWorld(true);
    });
    cam.position.y = gy + 1.55; cam.lookAt(cam.position.x + f.x * 10, gy + (dist < 10 ? 1.0 : 1.4), cam.position.z + f.z * 10);
    cam.updateMatrixWorld();
  }, [dist]);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${PREFIX}_${tag}.png`, timeout: 240000 });
}
// Player close-up.
await page.evaluate(() => {
  const g = __game, p = g.player;
  window.__freeCam = true;
  const h = p.human.group;
  h.updateMatrixWorld(true);
  const a = h.rotation.y;
  g.camera.position.set(p.x + Math.sin(a) * 2.6 + Math.cos(a) * 0.8, (p.y || 0) + 1.5, p.z + Math.cos(a) * 2.6 - Math.sin(a) * 0.8);
  g.camera.lookAt(p.x, (p.y || 0) + 1.0, p.z);
});
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/${PREFIX}_player.png`, timeout: 240000 });
const heap = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : -1);
console.log('heapMB', heap);
await browser.close();
