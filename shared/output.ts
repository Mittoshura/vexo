import type { PlatformId } from './platforms.js';

/** 3×3 grid: t = top, m = middle, b = bottom × l / c / r. */
export type WmPosition = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';
export const WM_POSITIONS: WmPosition[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

export type Watermark = {
  enabled: boolean;
  kind: 'text' | 'image';
  text: string;
  color: string; // #rrggbb
  outline: boolean; // dark outline so light text stays readable on light images
  position: WmPosition;
  size: number; // watermark width, % of the image width (2–60)
  opacity: number; // % (5–100)
  margin: number; // % of the image's short side (0–15)
};

export type OutputConfig = {
  maxSide: number; // 0 = original size
  format: 'original' | 'png' | 'jpeg';
  quality: number; // JPEG quality (50–100)
  watermark: Watermark;
};

export const MAX_SIDES = [0, 4096, 2048, 1920, 1280];

export const DEFAULT_OUTPUT: OutputConfig = {
  maxSide: 0,
  format: 'original',
  quality: 90,
  watermark: {
    enabled: false,
    kind: 'text',
    text: '',
    color: '#ffffff',
    outline: true,
    position: 'br',
    size: 18,
    opacity: 70,
    margin: 2.5,
  },
};

/** Settings keys: `output.default` (JSON) and `output.<platform>` (JSON, or '' = same as default). */
export const outputKey = (p: PlatformId | 'default') => `output.${p}`;

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** Tolerant parse: missing or invalid fields fall back to the defaults. */
export function parseOutput(json: string | undefined | null): OutputConfig | null {
  if (!json) return null;
  let raw: any;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const d = DEFAULT_OUTPUT;
  const w = raw?.watermark ?? {};
  return {
    maxSide: MAX_SIDES.includes(Number(raw?.maxSide)) ? Number(raw.maxSide) : d.maxSide,
    format: ['original', 'png', 'jpeg'].includes(raw?.format) ? raw.format : d.format,
    quality: clamp(raw?.quality, 50, 100, d.quality),
    watermark: {
      enabled: !!w.enabled,
      kind: w.kind === 'image' ? 'image' : 'text',
      text: typeof w.text === 'string' ? w.text.slice(0, 80) : '',
      color: /^#[0-9a-f]{6}$/i.test(w.color) ? w.color : d.watermark.color,
      outline: w.outline === undefined ? d.watermark.outline : !!w.outline,
      position: WM_POSITIONS.includes(w.position) ? w.position : d.watermark.position,
      size: clamp(w.size, 2, 60, d.watermark.size),
      opacity: clamp(w.opacity, 5, 100, d.watermark.opacity),
      margin: clamp(w.margin, 0, 15, d.watermark.margin),
    },
  };
}

/** Effective config for a platform: its own override, else the default. */
export function effectiveOutput(settings: Record<string, string>, p: PlatformId): OutputConfig {
  return parseOutput(settings[outputKey(p)]) ?? parseOutput(settings[outputKey('default')]) ?? DEFAULT_OUTPUT;
}

/** True when the file can be sent untouched (keeps the PNG metadata). */
export function isPassthrough(c: OutputConfig, hasLogo: boolean): boolean {
  const wm = c.watermark.enabled && (c.watermark.kind === 'image' ? hasLogo : c.watermark.text.trim() !== '');
  return c.maxSide === 0 && c.format === 'original' && !wm;
}

const POS_LABEL: Record<WmPosition, string> = {
  tl: 'top-left', tc: 'top', tr: 'top-right', ml: 'left', mc: 'center', mr: 'right', bl: 'bottom-left', bc: 'bottom', br: 'bottom-right',
};

/** One-line summary, e.g. "2048 px · JPEG 90 · watermark bottom-right". */
export function describeOutput(c: OutputConfig, hasLogo = true): string {
  const parts = [c.maxSide ? `${c.maxSide} px` : 'original size', c.format === 'jpeg' ? `JPEG ${c.quality}` : c.format === 'png' ? 'PNG' : 'original format'];
  const wm = c.watermark;
  if (wm.enabled && (wm.kind === 'image' ? hasLogo : wm.text.trim())) parts.push(`watermark ${POS_LABEL[wm.position]}`);
  return parts.join(' · ');
}
