// Comprueba cómo se ven las escenas: dibuja cada paso con el CSS de la app en un iPhone (Chromium sin
// ventana) y avisa si se pisan textos o piezas, o si el plano queda demasiado pequeño para leerse.
//   node tools/check-scenes.mjs scenes/L11.json [más…] [--shots <carpeta>]
//   node tools/check-scenes.mjs data/units/L11.json   (los mini planos de sus preguntas)
// Necesita Playwright (en el contenedor de Claude ya está instalado).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = createRequire('/usr/lib/node_modules/')('playwright'); }
const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args[shotsAt + 1] : null;
const files = args.filter((a, i) => !a.startsWith('--') && (shotsAt < 0 || i !== shotsAt + 1));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  try { const body = await readFile(join(root, normalize(p))); res.writeHead(200, { 'Content-Type': TYPES[extname(p)] || 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await playwright.chromium.launch();
const ctx = await browser.newContext({ ...playwright.devices['iPhone 13'], serviceWorkers: 'block' });
const page = await ctx.newPage();
await page.route('**/sw.js', (r) => r.fulfill({ status: 404, body: '' }));
await page.goto(base + 'index.html');
await page.waitForFunction(() => window.PlanosScene);
await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
let problems = 0;
// Lo que se dibuja de un fichero: una escena entera, o de una unidad (data/units/Pxx.json) los mini planos
// de sus preguntas (cada uno por su lado) y los planos de cada paso (las pestañas de un paso comparten encuadre).
function groupsOf(f) {
  const data = JSON.parse(readFileSync(f, 'utf8'));
  const id = basename(f, '.json');
  if (!data.kind) return [{ name: id, scene: data }];
  // Los mini planos de las preguntas se ven más pequeños (dentro de la tarjeta, como mucho 300 px de alto).
  const out = (data.checks || []).filter((c) => c.scene).map((c, k) => ({ name: `checks-${id}-${k + 1}`, scene: { steps: [c.scene] }, cls: 'mini-stage' }));
  for (const s of data.steps || []) if (s.plans?.length) out.push({ name: `${id}-${s.id}`, scene: { steps: s.plans }, cls: 'plan-stage' });
  if (data.final?.plans?.length) out.push({ name: `${id}-final`, scene: { steps: data.final.plans }, cls: 'plan-stage' });
  return out;
}
for (const f of files) for (const { name, scene, cls = '' } of groupsOf(f)) {
  if (!scene.steps.length) { console.log(`· ${name}: nada que dibujar`); continue; }
  const report = await page.evaluate(async ({ scene, cls }) => {
    const app = document.getElementById('app');
    const out = [];
    let minFont = Infinity;
    for (let i = 0; i < scene.steps.length; i++) {
      app.innerHTML = `<section class="card scene-card" style="margin:0"><div class="sc-stage ${cls}" id="sc-stage">${PlanosScene.svg(scene, i, { still: true })}</div></section>`;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const svg = app.querySelector('svg');
      const box = svg.getBoundingClientRect();
      const scale = Math.min(box.width / svg.viewBox.baseVal.width, box.height / svg.viewBox.baseVal.height);
      minFont = Math.min(minFont, 12.5 * scale);
      const boxes = [];
      const add = (el, kind, owner) => { const r = el.getBoundingClientRect(); if (r.width && r.height) boxes.push({ kind, owner, r: { x0: r.left + 1, y0: r.top + 1, x1: r.right - 1, y1: r.bottom - 1 } }); };
      for (const n of svg.querySelectorAll('.sc-node')) {
        const id = n.dataset.id;
        n.querySelectorAll(':scope > .label, :scope > .nbadge, :scope > .note, :scope > .items').forEach((el) => add(el, el.getAttribute('class'), id));
        const body = n.querySelector(':scope > .body');
        if (body) add(body, 'pieza', id);
      }
      svg.querySelectorAll('.links .link-label').forEach((el, k) => add(el, 'etiqueta de enlace', 'enlace ' + el.textContent));
      svg.querySelectorAll('.zone text').forEach((el) => add(el, 'zona', 'zona ' + el.textContent));
      svg.querySelectorAll('.ring .link-label').forEach((el) => add(el, 'etiqueta del anillo', 'anillo'));
      const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a]; const B = boxes[b];
        if (A.owner === B.owner) continue;
        if (A.kind === 'pieza' && B.kind === 'pieza') { if (hit(A.r, B.r)) out.push(`paso ${i + 1}: las piezas «${A.owner}» y «${B.owner}» se tocan`); continue; }
        if (hit(A.r, B.r)) out.push(`paso ${i + 1}: ${A.kind} de «${A.owner}» pisa ${B.kind} de «${B.owner}»`);
      }
      // Una línea que cruza el texto de una pieza que no es de sus extremos (nombre, nota, items, badge).
      for (const path of svg.querySelectorAll('.links .sc-link')) {
        const ends = [path.dataset.a, path.dataset.b];
        const m = path.getScreenCTM();
        const len = path.getTotalLength();
        const crossed = new Set();
        for (let t = 0; t <= len; t += 2) {
          const q = path.getPointAtLength(t);
          const x = m.a * q.x + m.c * q.y + m.e;
          const y = m.b * q.x + m.d * q.y + m.f;
          for (const B of boxes) {
            if (B.kind === 'pieza' || B.kind.startsWith('etiqueta') || B.kind === 'zona' || ends.includes(B.owner)) continue;
            if (x > B.r.x0 + 2 && x < B.r.x1 - 2 && y > B.r.y0 + 2 && y < B.r.y1 - 2) crossed.add(`${B.kind} de «${B.owner}»`);
          }
        }
        for (const c of crossed) out.push(`paso ${i + 1}: la línea ${ends.join('→')} cruza ${c}`);
      }
      // Texts must stay inside the stage.
      const st = app.querySelector('.sc-stage').getBoundingClientRect();
      for (const B of boxes) if (B.r.x0 < st.left - 2 || B.r.x1 > st.right + 2) out.push(`paso ${i + 1}: ${B.kind} de «${B.owner}» se sale del plano`);
    }
    return { out, minFont: Math.round(minFont * 10) / 10 };
  }, { scene, cls });
  const warnFont = report.minFont < 9 ? [`las etiquetas se leen a ${report.minFont}px en un iPhone: demasiado pequeñas (usa menos columnas)`] : [];
  const all = [...new Set(report.out), ...warnFont];
  if (all.length) { problems++; console.log(`✗ ${name} (etiquetas a ${report.minFont}px)\n  - ${all.join('\n  - ')}`); } else console.log(`✓ ${name} (etiquetas a ${report.minFont}px en un iPhone)`);
  if (shots) {
    for (let i = 0; i < scene.steps.length; i++) {
      await page.evaluate(({ scene, i, cls }) => { document.getElementById('app').innerHTML = `<section class="card scene-card"><div class="sc-stage ${cls}" id="sc-stage">${PlanosScene.svg(scene, i, { still: true })}</div></section>`; }, { scene, i, cls });
      await page.locator('.sc-stage').screenshot({ path: join(shots, `${name}-${i + 1}.png`) });
    }
  }
}
await browser.close();
server.close();
process.exit(problems ? 1 : 0);
