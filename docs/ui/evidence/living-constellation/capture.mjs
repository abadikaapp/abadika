// Takes the reference pictures in shots/ from the prototype, always from the same views.
// Usage, from the repository root: node docs/ui/evidence/living-constellation/capture.mjs [output folder]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, 'shots'));
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');
mkdirSync(out, { recursive: true });

const server = createServer((request, response) => {
  const file = request.url === '/look3d.html' ? 'look3d.html' : 'index.html';
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(readFileSync(join(here, file)));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: 'msedge', headless: false });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 860 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    let seed = 11;
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(() => document.fonts.ready);
  const shot = (name) => page.screenshot({ path: join(out, `${name}.jpg`), type: 'jpeg', quality: 86 });
  const still = () => page.evaluate(() => { __c.st.speed = 0; __c.st.ph = 40; });
  const lookAt = (topic, zoom) => page.evaluate(([k, z]) => {
    const point = __c.P(__c.topics()[k].id);
    Object.assign(__c.cam, { x: point[0], y: point[1], z });
  }, [topic, zoom]);
  // Opens a card for the first member of a topic with this state (1 live, 2 partly, 3 dead).
  const card = (topic, state) => page.evaluate(([k, s]) => {
    __c.card(__c.topics()[k].mem.find((id) => __c.node()[id * 24 + 15] === s));
  }, [topic, state]);
  const settle = (ms = 700) => page.waitForTimeout(ms);

  await still(); await settle(2600); await shot('01-universe');
  await lookAt(0, 3.4); await settle(); await shot('02-topic-close');
  await card(0, 1); await settle(); await shot('03-card-live');
  await card(0, 3); await settle(); await shot('04-card-dead-star');
  await page.click('.x'); await page.click('#lines'); await settle(); await shot('05-line-meanings');
  await page.click('.x');
  const [x, y] = await page.evaluate(() => __c.toS(__c.P(__c.topics()[0].id)));
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 190, y - 130, { steps: 14 });
  await settle(450); await shot('06-dragging'); await page.mouse.up(); await settle(1800);
  await page.click('#v-orbit'); await page.evaluate(() => __c.ask()); await settle(1100); await shot('07-ai-activity');
  await page.click('#v-lite'); await settle(4200); await shot('08-light');
  await page.click('#v-pile'); await settle(2600); await shot('09-paper-piles');
  await lookAt(0, 3); await settle(); await shot('10-paper-piles-close');
  await page.click('#v-3d'); await settle(3000); await shot('11-own-code-3d');
  await page.evaluate(() => __c.build(9000, true)); await page.click('#v-orbit'); await settle(2600);
  await shot('12-almost-all-curated');
} finally {
  await browser.close();
  server.close();
}
if (errors.length) { console.error(errors); process.exitCode = 1; }
