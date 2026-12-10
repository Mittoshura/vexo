// E2E: Settings → Output (preview, per-site override) + a mock job goes through the output step.
// Server: ARTPOST_MOCK=1 ARTPOST_DATA=<empty dir> PORT=3299 npm run start     Usage: node scripts/e2e-output.mjs <demoDir> <shotsDir>
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const API = 'http://127.0.0.1:3299';
const [demo, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const j = async (url, init) => {
  const r = await fetch(API + url, init);
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return r.json();
};
const send = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const fd = new FormData();
for (const f of fs.readdirSync(demo).filter((x) => x.endsWith('.png') && !x.startsWith('_')).slice(0, 3))
  fd.append('files', new Blob([fs.readFileSync(path.join(demo, f))], { type: 'image/png' }), f);
// plus one big image (2400×1600) to check the downscale
fd.append('files', new Blob([await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#3a6ea5' } }).png().toBuffer()], { type: 'image/png' }), 'big.png');
const imgs = (await j('/api/images', { method: 'POST', body: fd })).added;
const big = imgs.find((i) => i.original_name === 'big.png');
await j('/api/accounts/pixiv/check', { method: 'POST' });
await j('/api/accounts/x/check', { method: 'POST' });

const wm = { enabled: true, kind: 'text', text: '@demo_artist', color: '#ffffff', outline: true, position: 'br', size: 30, opacity: 80, margin: 3 };
await j('/api/settings', send('PATCH', {
  'delay.pixiv': '0',
  'output.default': JSON.stringify({ maxSide: 1280, format: 'jpeg', quality: 88, watermark: wm }),
  'output.x': JSON.stringify({ maxSide: 2048, format: 'png', quality: 90, watermark: { ...wm, position: 'tl' } }),
}));

// preview endpoint
const pr = await fetch(API + '/api/output/preview', send('POST', { platform: 'x', imageId: imgs[0].id }));
assert.equal(pr.headers.get('content-type'), 'image/jpeg');
assert.match(pr.headers.get('x-output-size'), /^832x1216;\d+;png$/); // 2048 max never upscales
const pr2 = await fetch(API + '/api/output/preview', send('POST', { platform: 'x', imageId: big.id }));
assert.match(pr2.headers.get('x-output-size'), /^2048x1365;\d+;png$/);

// mock job: pixiv uses the default (1280 px JPEG)
await j('/api/jobs', send('POST', { platform: 'pixiv', imageIds: [imgs[0].id, big.id], mode: 'grouped', options: { restrict: 'public' } }));
let job;
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  job = (await j('/api/jobs')).jobs[0];
  if (['done', 'failed'].includes(job.status)) break;
}
const log = JSON.stringify(job.log ?? job);
assert.equal(job.status, 'done', log);
assert.match(log, /Output: [\w-]+\.jpg 832×1216/, log); // smaller than 1280: never upscaled
assert.match(log, /Output: [\w-]+\.jpg 1280×853/, log); // 2400×1600 → 1280 long side
console.log('job log:', (job.log ?? []).filter?.((l) => String(l.msg ?? l).includes('Output')).map((l) => l.msg ?? l));

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(API + '/');
await page.waitForSelector('aside nav');
await page.locator('aside nav button', { hasText: 'Settings' }).first().evaluate((b) => b.click());
const h = page.locator('h2', { hasText: 'Output' });
await h.waitFor();
await h.evaluate((el) => el.scrollIntoView({ block: 'start' }));
await page.waitForSelector('img[alt="Output preview"]');
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/out-1-default.png` });
// X tab: custom, top-left
await page.locator('button', { hasText: /^X/ }).first().evaluate((b) => b.click());
await page.waitForTimeout(1200);
await page.screenshot({ path: `${out}/out-2-x.png` });
// Civitai tab: same as default → fieldset disabled
await page.locator('button', { hasText: /^Civitai/ }).first().evaluate((b) => b.click());
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/out-2b-civitai.png` });
// (Playwright's isDisabled() ignores <fieldset disabled>)
assert.equal(await page.evaluate(() => document.querySelector('fieldset')?.disabled), true);
// switch Civitai to custom, then turn the watermark off → saved as its own override
await page.locator('button', { hasText: 'Custom for Civitai' }).evaluate((b) => b.click());
await page.waitForTimeout(500);
await page.locator('fieldset input[type=checkbox]').first().evaluate((c) => c.click());
await page.waitForTimeout(900);
const s = await j('/api/settings');
assert.equal(JSON.parse(s['output.civitai']).watermark.enabled, false);
assert.equal(JSON.parse(s['output.default']).watermark.enabled, true);

// publish dialog shows the output line
await page.locator('aside nav button', { hasText: 'Library' }).first().evaluate((b) => b.click());
await page.waitForSelector('section .grid > div');
await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })));
await page.locator('header button', { hasText: /^Publish/ }).first().evaluate((b) => b.click());
await page.waitForSelector('text=Output:');
const line = await page.locator('text=Output:').first().innerText();
assert.match(line, /1280 px · JPEG 88 · watermark bottom-right/);
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/out-3-publish.png` });
await browser.close();
console.log('output E2E: OK');
