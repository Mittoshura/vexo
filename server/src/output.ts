import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DATA_DIR, ORIGINALS_DIR } from './paths.js';
import { db } from './db.js';
import { allSettings } from './settings.js';
import { DEFAULT_OUTPUT, effectiveOutput, isPassthrough, parseOutput, type OutputConfig } from '../../shared/output.js';
import { PLATFORMS, type PlatformId } from '../../shared/platforms.js';
import type { PostFile } from './platforms/types.js';

export const LOGO_PATH = path.join(DATA_DIR, 'watermark.png');
export const OUT_DIR = path.join(DATA_DIR, 'tmp-out');

const hasLogo = () => fs.existsSync(LOGO_PATH);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Watermark rendered as a PNG `targetW` pixels wide (null = nothing to draw). */
async function renderMark(c: OutputConfig, targetW: number): Promise<Buffer | null> {
  const wm = c.watermark;
  if (!wm.enabled) return null;
  let mark: Buffer;
  if (wm.kind === 'image') {
    if (!hasLogo()) return null;
    mark = await sharp(LOGO_PATH).ensureAlpha().trim().resize({ width: targetW }).png().toBuffer();
  } else {
    const text = wm.text.trim();
    if (!text) return null;
    // Rendered large then trimmed + scaled: the final width is exact whatever the font metrics.
    const fs_ = 160;
    const stroke = wm.outline ? `stroke="#000" stroke-opacity="0.55" stroke-width="${fs_ * 0.07}" stroke-linejoin="round" paint-order="stroke"` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${fs_ * (text.length * 0.75 + 2)}" height="${fs_ * 1.6}">
      <text x="${fs_ * 0.5}" y="${fs_ * 1.15}" font-family="Segoe UI, Helvetica Neue, Helvetica, Arial, DejaVu Sans, sans-serif" font-weight="700" font-size="${fs_}" fill="${wm.color}" ${stroke}>${esc(text)}</text></svg>`;
    mark = await sharp(Buffer.from(svg)).trim().resize({ width: targetW }).png().toBuffer();
  }
  if (wm.opacity < 100) {
    // Multiply the alpha channel by the opacity.
    const { data, info } = await sharp(mark).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const k = wm.opacity / 100;
    for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * k);
    mark = await sharp(data, { raw: info }).png().toBuffer();
  }
  return mark;
}

export type Processed = { buffer: Buffer; ext: string; mime: string; width: number; height: number };

/** Resize + watermark + re-encode one image. */
export async function processImage(src: string | Buffer, c: OutputConfig, srcExt: string): Promise<Processed> {
  let img = sharp(src).rotate();
  const meta = await img.metadata();
  // EXIF orientations 5–8 swap width and height once rotated.
  const swap = (meta.orientation ?? 1) >= 5;
  let w = (swap ? meta.height : meta.width) ?? 0;
  let h = (swap ? meta.width : meta.height) ?? 0;
  if (c.maxSide && Math.max(w, h) > c.maxSide) {
    const k = c.maxSide / Math.max(w, h);
    w = Math.round(w * k);
    h = Math.round(h * k);
    img = img.resize(w, h);
  }
  // Materialize the resize so the watermark is placed on the final pixels.
  const base = await img.png().toBuffer();
  let out = sharp(base);
  const mark = await renderMark(c, Math.max(8, Math.round((w * c.watermark.size) / 100)));
  if (mark) {
    const mm = await sharp(mark).metadata();
    const mw = Math.min(mm.width!, w);
    const mh = Math.min(mm.height!, h);
    const m = Math.round((Math.min(w, h) * c.watermark.margin) / 100);
    const p = c.watermark.position;
    const left = p[1] === 'l' ? m : p[1] === 'r' ? w - mw - m : Math.round((w - mw) / 2);
    const top = p[0] === 't' ? m : p[0] === 'b' ? h - mh - m : Math.round((h - mh) / 2);
    out = out.composite([{ input: mark, left: Math.max(0, left), top: Math.max(0, top) }]);
  }
  const fmt = c.format === 'original' ? (srcExt === 'jpg' || srcExt === 'jpeg' ? 'jpeg' : srcExt === 'webp' ? 'webp' : 'png') : c.format;
  const buffer =
    fmt === 'jpeg'
      ? await out.flatten({ background: '#ffffff' }).jpeg({ quality: c.quality, mozjpeg: true }).toBuffer()
      : fmt === 'webp'
        ? await out.webp({ quality: c.quality }).toBuffer()
        : await out.png({ compressionLevel: 9 }).toBuffer();
  return { buffer, ext: fmt === 'jpeg' ? 'jpg' : fmt, mime: `image/${fmt}`, width: w, height: h };
}

const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

/**
 * Applies the platform's output settings to the job's files. Untouched files are sent as-is
 * (original PNG with its metadata); processed ones are written to a temp dir, removed by `cleanup`.
 */
export async function prepareFiles(files: PostFile[], platform: PlatformId, jobId: string, log: (m: string) => void) {
  const c = effectiveOutput(allSettings(), platform);
  const dir = path.join(OUT_DIR, jobId);
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  if (isPassthrough(c, hasLogo())) return { files, cleanup };
  if (c.watermark.enabled && c.watermark.kind === 'image' && !hasLogo()) log('Watermark logo missing: sending without watermark');
  fs.mkdirSync(dir, { recursive: true });
  const out: PostFile[] = [];
  for (const f of files) {
    const p = await processImage(f.path, c, path.extname(f.name).slice(1).toLowerCase());
    const name = `${path.parse(f.name).name}.${p.ext}`;
    const dest = path.join(dir, name);
    fs.writeFileSync(dest, p.buffer);
    out.push({ ...f, path: dest, name, mime: p.mime, width: p.width, height: p.height });
    log(`Output: ${name} ${p.width}×${p.height} ${kb(p.buffer.length)}`);
  }
  return { files: out, cleanup };
}

/** Demo picture for the preview when the library is empty. */
async function demoImage(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="832" height="1216"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#2b1055"/><stop offset="0.55" stop-color="#d75b5b"/><stop offset="1" stop-color="#ffd38a"/></linearGradient></defs>
    <rect width="832" height="1216" fill="url(#g)"/><circle cx="416" cy="760" r="140" fill="#ffe3a8"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function outputRoutes(app: FastifyInstance) {
  app.get('/api/output/logo', async (_req, reply) => {
    if (!hasLogo()) return reply.code(404).send({ error: 'no logo' });
    return reply.type('image/png').header('cache-control', 'no-store').send(fs.readFileSync(LOGO_PATH));
  });

  app.post('/api/output/logo', async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No file.' });
    const buf = await file.toBuffer();
    try {
      // Normalized to PNG with alpha, capped at 2000 px.
      await sharp(buf).ensureAlpha().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).png().toFile(LOGO_PATH);
    } catch {
      return reply.code(400).send({ error: 'Not an image.' });
    }
    return { ok: true };
  });

  app.delete('/api/output/logo', async () => {
    fs.rmSync(LOGO_PATH, { force: true });
    return { ok: true };
  });

  /** Live preview: { config, imageId? } → JPEG, at most 900 px. */
  app.post('/api/output/preview', async (req, reply) => {
    const body = req.body as { config?: unknown; imageId?: string; platform?: PlatformId };
    const c =
      (body.config ? parseOutput(JSON.stringify(body.config)) : null) ??
      (body.platform && PLATFORMS.includes(body.platform) ? effectiveOutput(allSettings(), body.platform) : DEFAULT_OUTPUT);
    let src: Buffer | null = null;
    let ext = 'png';
    const row = (
      body.imageId
        ? db.prepare('SELECT id, ext FROM images WHERE id = ?').get(body.imageId)
        : db.prepare('SELECT id, ext FROM images ORDER BY created_at DESC LIMIT 1').get()
    ) as { id: string; ext: string } | undefined;
    if (row) {
      const p = path.join(ORIGINALS_DIR, `${row.id}.${row.ext}`);
      if (fs.existsSync(p)) {
        src = fs.readFileSync(p);
        ext = row.ext;
      }
    }
    src ??= await demoImage();
    const p = await processImage(src, c, ext);
    const view = await sharp(p.buffer).resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    return reply
      .type('image/jpeg')
      .header('cache-control', 'no-store')
      .header('x-output-size', `${p.width}x${p.height};${p.buffer.length};${p.ext}`)
      .send(view);
  });
}
