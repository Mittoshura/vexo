import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useStore } from '@/lib/store';
import { PLATFORMS, SPEC, type PlatformId } from '@shared/platforms';
import { DEFAULT_OUTPUT, MAX_SIDES, WM_POSITIONS, outputKey, parseOutput, type OutputConfig, type Watermark } from '@shared/output';

type Tab = 'default' | PlatformId;

function Slider({ label, value, min, max, step = 1, unit, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="mb-1 flex justify-between text-[11px] font-bold uppercase tracking-[0.1em] text-muted">
        {label}
        <span className="font-mono normal-case tracking-normal text-text">
          {value}
          {unit}
        </span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-accent" />
    </label>
  );
}

const fmtSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

/** Settings → Output: resolution, format and watermark, with a default and per-site overrides. */
export function OutputSettings() {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const toast = useStore((s) => s.toast);
  const [tab, setTab] = useState<Tab>('default');
  const stored = (t: Tab) => parseOutput(settings[outputKey(t)]);
  const custom = tab === 'default' || stored(tab) !== null;
  const base = stored('default') ?? DEFAULT_OUTPUT;
  const [cfg, setCfg] = useState<OutputConfig>(base);
  const [logoV, setLogoV] = useState(0);
  const [hasLogo, setHasLogo] = useState(false);
  const [preview, setPreview] = useState<{ url: string; info: string } | null>(null);
  const saveTimer = useRef<number>(0);

  // Load the tab's config when switching tabs (or when settings arrive).
  useEffect(() => {
    setCfg(stored(tab) ?? base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, settings[outputKey(tab)], settings[outputKey('default')]]);

  useEffect(() => {
    fetch('/api/output/logo', { method: 'HEAD' }).then((r) => setHasLogo(r.ok));
  }, [logoV]);

  // Live preview (debounced).
  useEffect(() => {
    const t = window.setTimeout(async () => {
      const r = await fetch('/api/output/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config: cfg }) });
      if (!r.ok) return;
      const [dims, bytes, ext] = (r.headers.get('x-output-size') ?? '').split(';');
      const url = URL.createObjectURL(await r.blob());
      setPreview((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return { url, info: `${dims.replace('x', '×')} · ${fmtSize(Number(bytes))} · ${ext.toUpperCase()}` };
      });
    }, 250);
    return () => window.clearTimeout(t);
  }, [cfg, logoV]);

  const update = (patch: Partial<OutputConfig>) => {
    const next = { ...cfg, ...patch };
    setCfg(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => saveSettings({ [outputKey(tab)]: JSON.stringify(next) }), 400);
  };
  const wm = (patch: Partial<Watermark>) => update({ watermark: { ...cfg.watermark, ...patch } });

  const setCustom = (on: boolean) => {
    if (tab === 'default') return;
    saveSettings({ [outputKey(tab)]: on ? JSON.stringify(base) : '' });
  };

  const uploadLogo = async (f: File) => {
    const fd = new FormData();
    fd.append('file', f);
    const r = await fetch('/api/output/logo', { method: 'POST', body: fd });
    if (!r.ok) return toast('Could not read this image', 'err');
    setLogoV((v) => v + 1);
    if (cfg.watermark.kind !== 'image') wm({ kind: 'image' });
  };
  const deleteLogo = async () => {
    await fetch('/api/output/logo', { method: 'DELETE' });
    setLogoV((v) => v + 1);
  };

  const w = cfg.watermark;
  return (
    <>
      <div className="mb-3 inline-flex rounded-sm border border-line bg-surface p-0.5">
        {(['default', ...PLATFORMS] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex h-7 items-center gap-1.5 rounded-[4px] px-3 text-[12px] font-bold transition-colors ${tab === t ? 'bg-surface-3 text-text' : 'text-muted hover:text-text'}`}
          >
            {t === 'default' ? (
              'Default'
            ) : (
              <>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: SPEC[t].color }} />
                {SPEC[t].short}
                {stored(t) && <span className="font-mono text-[10px] text-accent">●</span>}
              </>
            )}
          </button>
        ))}
      </div>

      {tab !== 'default' && (
        <div className="mb-3 inline-flex rounded-sm border border-line bg-surface p-0.5 text-[12px] font-bold">
          {[
            [false, 'Same as default'],
            [true, `Custom for ${SPEC[tab].name}`],
          ].map(([on, label]) => (
            <button key={String(on)} onClick={() => setCustom(on as boolean)} className={`h-7 rounded-[4px] px-3 ${custom === on ? 'bg-surface-3 text-text' : 'text-muted hover:text-text'}`}>
              {label as string}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_260px] gap-3">
        <fieldset disabled={!custom} className={`space-y-3 rounded-md border border-line bg-surface p-4 ${custom ? '' : 'opacity-50'}`}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-muted">Max size (long side)</span>
              <select value={cfg.maxSide} onChange={(e) => update({ maxSide: Number(e.target.value) })} className="field h-8 py-0 text-[12.5px]">
                {MAX_SIDES.map((s) => (
                  <option key={s} value={s}>
                    {s ? `${s} px` : 'Original'}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-muted">Format</span>
              <select value={cfg.format} onChange={(e) => update({ format: e.target.value as OutputConfig['format'] })} className="field h-8 py-0 text-[12.5px]">
                <option value="original">Original</option>
                <option value="png">PNG</option>
                <option value="jpeg">JPEG</option>
              </select>
            </label>
          </div>
          {cfg.format === 'jpeg' && <Slider label="JPEG quality" value={cfg.quality} min={50} max={100} unit="%" onChange={(v) => update({ quality: v })} />}

          <label className="flex cursor-pointer items-center justify-between border-t border-line pt-3">
            <span className="text-[12.5px] font-bold">Watermark</span>
            <input type="checkbox" checked={w.enabled} onChange={(e) => wm({ enabled: e.target.checked })} className="h-4 w-4 accent-accent" />
          </label>

          {w.enabled && (
            <>
              <div className="inline-flex rounded-sm border border-line bg-surface-2 p-0.5 text-[12px] font-bold">
                {(['text', 'image'] as const).map((k) => (
                  <button key={k} type="button" onClick={() => wm({ kind: k })} className={`h-7 rounded-[4px] px-3 ${w.kind === k ? 'bg-surface-3 text-text' : 'text-muted hover:text-text'}`}>
                    {k === 'text' ? 'Text' : 'Logo (PNG)'}
                  </button>
                ))}
              </div>

              {w.kind === 'text' ? (
                <div className="grid grid-cols-[1fr_auto_auto] items-end gap-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-muted">Text</span>
                    <input value={w.text} onChange={(e) => wm({ text: e.target.value })} placeholder="@your_name" className="field h-8 py-0 text-[12.5px]" />
                  </label>
                  <input type="color" value={w.color} onChange={(e) => wm({ color: e.target.value })} aria-label="Text color" className="h-8 w-10 cursor-pointer rounded-sm border border-line bg-surface-2" />
                  <label className="flex h-8 cursor-pointer items-center gap-1.5 text-[12px] text-muted">
                    <input type="checkbox" checked={w.outline} onChange={(e) => wm({ outline: e.target.checked })} className="accent-accent" /> Outline
                  </label>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  {hasLogo ? (
                    <img src={`/api/output/logo?v=${logoV}`} alt="Watermark logo" className="h-12 max-w-[120px] rounded-sm border border-line bg-[repeating-conic-gradient(#333_0%_25%,#222_0%_50%)] bg-[length:12px_12px] object-contain p-1" />
                  ) : (
                    <span className="text-[12px] text-faint">No logo yet</span>
                  )}
                  <label className="btn h-8 cursor-pointer">
                    <ImagePlus size={14} /> {hasLogo ? 'Replace' : 'Upload PNG'}
                    <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
                  </label>
                  {hasLogo && (
                    <button type="button" onClick={deleteLogo} className="btn-quiet btn-icon h-8 w-8" aria-label="Delete logo">
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-[auto_1fr] gap-4">
                <div>
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-muted">Position</span>
                  <div className="grid grid-cols-3 gap-1 rounded-sm border border-line bg-surface-2 p-1">
                    {WM_POSITIONS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => wm({ position: p })}
                        aria-label={`Position ${p}`}
                        aria-pressed={w.position === p}
                        className={`grid h-7 w-7 place-items-center rounded-[3px] ${w.position === p ? 'bg-accent' : 'hover:bg-surface-3'}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${w.position === p ? 'bg-bg' : 'bg-faint'}`} />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <Slider label="Size" value={w.size} min={2} max={60} unit="% width" onChange={(v) => wm({ size: v })} />
                  <Slider label="Opacity" value={w.opacity} min={5} max={100} unit="%" onChange={(v) => wm({ opacity: v })} />
                  <Slider label="Margin" value={w.margin} min={0} max={15} step={0.5} unit="%" onChange={(v) => wm({ margin: v })} />
                </div>
              </div>
            </>
          )}
        </fieldset>

        <div className="rounded-md border border-line bg-surface p-2">
          <div className="grid aspect-[3/4] place-items-center overflow-hidden rounded-sm bg-surface-2">
            {preview ? <img src={preview.url} alt="Output preview" className="max-h-full max-w-full object-contain" /> : <span className="text-[12px] text-faint">Preview…</span>}
          </div>
          <div className="mt-2 text-center font-mono text-[11px] text-muted">{preview?.info ?? ' '}</div>
          <div className="text-center text-[10.5px] text-faint">Latest image of your library</div>
        </div>
      </div>
      <p className="mt-2 mb-6 text-[11.5px] leading-relaxed text-faint">
        Applied when posting; your originals are never changed. With "Original" size + format and no watermark, the file is sent untouched (PNG metadata kept). Civitai always receives the prompt
        data separately.
      </p>
    </>
  );
}
