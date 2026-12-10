// Output processing: resize, format, watermark position. Run: npx tsx scripts/test-output.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vexo-out-'));
process.env.ARTPOST_DATA = tmp;
const { processImage, LOGO_PATH } = await import('../server/src/output.js');
const { DEFAULT_OUTPUT, isPassthrough, parseOutput, effectiveOutput, describeOutput } = await import('../shared/output.js');

// flat grey 1600×1000 source
const src = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#808080' } }).png().toBuffer();
const px = async (buf: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};
const changed = async (buf: Buffer, x0: number, y0: number, x1: number, y1: number) => {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  for (let y = y0; y < y1; y += 2)
    for (let x = x0; x < x1; x += 2) {
      const i = (y * info.width + x) * info.channels;
      if (Math.abs(data[i] - 128) > 12) return true;
    }
  return false;
};

// 1. passthrough
assert.equal(isPassthrough(DEFAULT_OUTPUT, false), true);
assert.equal(isPassthrough({ ...DEFAULT_OUTPUT, watermark: { ...DEFAULT_OUTPUT.watermark, enabled: true, text: '  ' } }, false), true);

// 2. resize + JPEG
const cfg = { ...DEFAULT_OUTPUT, maxSide: 1280, format: 'jpeg' as const, quality: 85 };
let r = await processImage(src, cfg, 'png');
assert.deepEqual([r.width, r.height, r.ext, r.mime], [1280, 800, 'jpg', 'image/jpeg']);
assert.equal((await sharp(r.buffer).metadata()).format, 'jpeg');
// never upscale
r = await processImage(src, { ...DEFAULT_OUTPUT, maxSide: 4096 }, 'png');
assert.deepEqual([r.width, r.height, r.ext], [1600, 1000, 'png']);

// 3. text watermark bottom-right: marks the bottom-right corner, leaves top-left alone
const wm = { ...DEFAULT_OUTPUT.watermark, enabled: true, text: '@demo_artist', color: '#ffffff', opacity: 100, size: 25, margin: 2 };
r = await processImage(src, { ...DEFAULT_OUTPUT, watermark: wm }, 'png');
assert.ok(await changed(r.buffer, 1200, 850, 1580, 980), 'bottom-right has the watermark');
assert.ok(!(await changed(r.buffer, 0, 0, 400, 150)), 'top-left untouched');
// top-left position
r = await processImage(src, { ...DEFAULT_OUTPUT, watermark: { ...wm, position: 'tl' } }, 'png');
assert.ok(await changed(r.buffer, 20, 20, 420, 150));
assert.ok(!(await changed(r.buffer, 1200, 850, 1580, 980)));
// center
r = await processImage(src, { ...DEFAULT_OUTPUT, watermark: { ...wm, position: 'mc' } }, 'png');
assert.ok(await changed(r.buffer, 600, 440, 1000, 560));

// 4. logo watermark with 50% opacity: a pure red logo blends to ~ (192,64,64) on grey
await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toFile(LOGO_PATH);
r = await processImage(src, { ...DEFAULT_OUTPUT, watermark: { ...wm, kind: 'image', opacity: 50, size: 20, position: 'br', margin: 0 } }, 'png');
const [R, G] = await px(r.buffer, 1600 - 20, 1000 - 20); // logo 320×160 in the corner
assert.ok(Math.abs(R - 191) < 6 && Math.abs(G - 64) < 6, `blended pixel ${R},${G}`);

// 5. parsing / per-platform resolution
assert.equal(parseOutput('{"maxSide":999,"format":"gif","watermark":{"size":500,"position":"zz"}}')!.maxSide, 0);
assert.equal(parseOutput('{"watermark":{"size":500}}')!.watermark.size, 60);
const settings = { 'output.default': JSON.stringify({ ...DEFAULT_OUTPUT, maxSide: 2048 }), 'output.x': JSON.stringify({ ...DEFAULT_OUTPUT, maxSide: 1280 }), 'output.civitai': '' };
assert.equal(effectiveOutput(settings, 'x').maxSide, 1280);
assert.equal(effectiveOutput(settings, 'civitai').maxSide, 2048);
assert.equal(effectiveOutput({}, 'pixiv').maxSide, 0);
assert.equal(describeOutput({ ...cfg, watermark: wm }), '1280 px · JPEG 85 · watermark bottom-right');

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} // DB still open on Windows
console.log('output processing: OK');
