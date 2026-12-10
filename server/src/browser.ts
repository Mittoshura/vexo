import { chromium, type BrowserContext } from 'playwright';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DATA_DIR } from './paths.js';

/**
 * Browser used for posting: Microsoft Edge, else Google Chrome, else Playwright's own Chromium
 * (downloaded once on first use). Each gets its own profile folder: logins are per browser.
 */
type Engine = 'msedge' | 'chrome' | 'chromium';
const ENGINES: Engine[] = process.env.VEXO_BROWSER ? [process.env.VEXO_BROWSER as Engine] : ['msedge', 'chrome', 'chromium'];
let engine: Engine | null = null;
export const browserName = () => ({ msedge: 'Edge', chrome: 'Chrome', chromium: 'Chromium' })[engine ?? 'msedge'];
const profileDir = (e: Engine) => path.join(DATA_DIR, e === 'msedge' ? 'browser-profile' : `browser-profile-${e}`);
const missing = (err: unknown) => /is not found|Executable doesn't exist|not installed|Please run the following command/i.test(String((err as Error)?.message ?? err));

function installChromium() {
  console.log('No Edge or Chrome found: downloading Chromium for Playwright (once, ~150 MB)…');
  // cli.js is not in the package's "exports": locate it next to the exported package.json.
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  const r = spawnSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('Could not download Chromium. Install Microsoft Edge or Google Chrome, then try again.');
}

let ctx: BrowserContext | null = null;
let ctxHidden = false;
let chain: Promise<unknown> = Promise.resolve();

/**
 * Always windowed: Pixiv (Cloudflare) blocks headless browsers ("Just a moment…").
 * `hidden` moves the window off-screen instead of truly hiding it.
 * (Wayland ignores window positions: there the window stays visible.)
 */
async function open(hidden: boolean): Promise<BrowserContext> {
  if (ctx && ctxHidden === hidden) return ctx;
  await close();
  const launch = (e: Engine) =>
    chromium.launchPersistentContext(profileDir(e), {
      ...(e === 'chromium' ? {} : { channel: e }),
      headless: false,
      viewport: { width: 1280, height: 860 },
      locale: 'en-US',
      args: ['--disable-blink-features=AutomationControlled', ...(hidden ? ['--window-position=-32000,-32000', '--window-size=1280,900'] : [])],
      ignoreDefaultArgs: ['--enable-automation'],
    });
  // Minimal Linux installs lack Chromium's system libraries (libnss3, libnspr4, …).
  const libsHint = (err: unknown) =>
    /error while loading shared libraries/i.test(String((err as Error)?.message))
      ? new Error('The browser is missing system libraries. Run `sudo npx playwright install-deps chromium` in the VEXO folder, or install Google Chrome / Microsoft Edge.')
      : err;
  let lastErr: unknown = null;
  for (const e of engine ? [engine] : ENGINES) {
    try {
      try {
        ctx = await launch(e);
      } catch (err) {
        if (!(e === 'chromium' && missing(err))) throw err;
        installChromium();
        ctx = await launch(e);
      }
    } catch (err) {
      if (e !== 'chromium' && missing(err)) {
        lastErr = err;
        continue;
      }
      throw libsHint(err);
    }
    if (engine !== e) console.log(`Posting browser: ${({ msedge: 'Edge', chrome: 'Chrome', chromium: 'Chromium' } as const)[e]}`);
    engine = e;
    break;
  }
  if (!ctx) throw lastErr ?? new Error('No browser available.');
  ctx.on('close', () => {
    ctx = null;
  });
  ctxHidden = hidden;
  return ctx;
}

export async function close() {
  if (ctx) {
    const c = ctx;
    ctx = null;
    await c.close().catch(() => {});
  }
}

/**
 * Runs `fn` with the browser context (persistent profile = sessions kept).
 * Serialized: never two operations in parallel on the same profile.
 */
export function withBrowser<T>(hidden: boolean, fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
  const run = chain.then(
    async () => {
      const c = await open(hidden);
      return fn(c);
    },
    async () => {
      const c = await open(hidden);
      return fn(c);
    },
  );
  chain = run.catch(() => {});
  return run;
}

/** Deletes a domain's cookies (logout). */
export async function clearCookies(domainPart: string) {
  await withBrowser(true, async (c) => {
    // (off-screen: just a cookie cleanup)
    const cookies = await c.cookies();
    await c.clearCookies();
    await c.addCookies(cookies.filter((k) => !k.domain.includes(domainPart)));
  });
}
