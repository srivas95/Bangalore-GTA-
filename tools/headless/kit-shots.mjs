// Building kit: close views of facades of each style (plaster with shops, apartments, heritage,
// glass towers) and street views, with render stats (draw calls, triangles, frame time) and how many
// kit pieces are drawn.
//   KIT=0 leaves the pieces off, for comparison. OUT=dir PREFIX=name DETAIL=lite|full ONLY=a,b.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const OUT = process.env.OUT || 'out', PREFIX = process.env.PREFIX || 'kit', DETAIL = process.env.DETAIL || 'lite';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
page.on('crash', () => { console.log('[crash]'); process.exit(1); });
await page.addInitScript((d) => localStorage.setItem('namma-bengaluru-settings-v1', JSON.stringify({ quality: 'high', dynamicRes: false, detail: d })), DETAIL);
await page.goto(`http://localhost:4173/?detail=${DETAIL}${process.env.KIT === '0' ? '&kit=0' : ''}`, { waitUntil: 'commit' });
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 400000 });
await page.click('#start');
await page.waitForTimeout(1200);

const step = async (n) => { for (let i = 0; i < n; i += 20) { await page.evaluate((k) => __game.step(k), Math.min(20, n - i)); await new Promise((r) => setTimeout(r, 0)); } };
// [name, lat, lon, building style (or null: a street view), min floors, camera: out, along, height, look height]
const SHOTS = [
  ['plaster', 12.9660, 77.5752, 'plaster', 3, 11, 7, 3.5, 5],
  ['shops', 12.9690, 77.5770, 'plaster', 1, 9, 6, 2.0, 3.2],
  ['apartment', 12.9300, 77.5830, 'apartment', 3, 13, 8, 4, 6],
  ['heritage', 12.9790, 77.5900, 'heritage', 2, 16, 10, 3, 6],
  ['glass', 12.9750, 77.6060, 'glass', 8, 8, 14, 2, 22],
  ['street', 12.9660, 77.5752, null, 0, 0, 0, 2.0, 2.0],
];
const MX = 108600 / 3, MZ = 110600 / 3, LAT0 = 12.9767, LON0 = 77.5713;
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
for (const [name, lat, lon, style, minFloors, out, along, ch, lh] of SHOTS) {
  if (only && !only.includes(name)) continue;
  const x = (lon - LON0) * MX, z = (LAT0 - lat) * MZ;
  const place = () => page.evaluate(([x, z, style, minFloors, out, along, ch, lh]) => {
    const g = __game, cam = g.camera;
    window.__freeCam = true; g.env.hour = 10.5;
    const gy = (px, pz) => g.layout.groundHeight(px, pz) || 0;
    if (style) {
      // The nearest building of the style, seen from the street at an angle.
      const W = (b, lx, lz) => { const f = b.f || { ox: 0, oz: 0, c: 1, s: 0 }; return [f.ox + lx * f.c + lz * f.s, f.oz - lx * f.s + lz * f.c]; };
      const all = [];
      for (let i = 0; i < g.city.kit.n; i++) { const [bx, bz] = g.city.kit.centre(i); if (Math.hypot(bx - x, bz - z) < 1500) all.push(g.city.kit.get(i)); }
      const list = all.filter((b) => b.style === style && b.floors >= minFloors && (style !== 'plaster' || minFloors > 1 || b.shop));
      const b = list.sort((p, q) => Math.hypot(W(p, (p.minX + p.maxX) / 2, p.maxZ)[0] - x, W(p, (p.minX + p.maxX) / 2, p.maxZ)[1] - z)
        - Math.hypot(W(q, (q.minX + q.maxX) / 2, q.maxZ)[0] - x, W(q, (q.minX + q.maxX) / 2, q.maxZ)[1] - z))[0];
      if (!b) return false;
      const mx = (b.minX + b.maxX) / 2;
      const [fx, fz] = W(b, mx, b.maxZ), [px, pz] = W(b, mx + along, b.maxZ + out);
      g.player.x = px; g.player.z = pz; g.world.focus.x = px; g.world.focus.z = pz;
      cam.position.set(px, gy(px, pz) + ch, pz);
      cam.lookAt(fx, gy(fx, fz) + lh, fz);
    } else {
      g.player.x = x; g.player.z = z; g.world.focus.x = x; g.world.focus.z = z;
      const hit = g.layout.edgeAt(x, z);
      const e = hit.e, l = Math.hypot(e.b.x - e.a.x, e.b.z - e.a.z), ux = (e.b.x - e.a.x) / l, uz = (e.b.z - e.a.z) / l;
      const px = e.a.x + (e.b.x - e.a.x) * hit.t, pz = e.a.z + (e.b.z - e.a.z) * hit.t;
      cam.position.set(px, gy(px, pz) + ch, pz);
      cam.lookAt(px + ux * 10, gy(px, pz) + lh, pz + uz * 10);
    }
    cam.updateMatrixWorld();
    return true;
  }, [x, z, style, minFloors, out, along, ch, lh]);
  if (!(await place())) { console.log(name, 'none nearby'); continue; }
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
    const k = g.kitField?.stats() || {};
    return { ...info, kit: Object.values(k).reduce((a, b) => a + b, 0), pieces: k };
  });
  console.log(name, JSON.stringify(stats));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${PREFIX}_${name}.png`, timeout: 240000 });
}
console.log('heap MB', await page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize || 0) / 1e6)));
await browser.close();
