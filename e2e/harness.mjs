// Drives the real Tauri app through the WebView2 DevTools protocol.
// WebView2 exposes CDP when WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS carries
// --remote-debugging-port, which lets Playwright attach to the live window
// (backend included) instead of a mocked browser build. Windows only.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

export const CDP_PORT = Number(process.env.GITSU_CDP_PORT ?? 9222);
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

async function cdpReady() {
  try {
    const res = await fetch(`${CDP_URL}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitFor(check, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** Reuses an app already started with CDP, otherwise launches `pnpm tauri dev`. */
export async function launchApp() {
  let child = null;
  if (!(await cdpReady())) {
    if (process.platform !== 'win32') {
      throw new Error('E2E harness needs WebView2 (Windows). Start the app manually with CDP enabled.');
    }
    child = spawn('pnpm tauri dev', {
      shell: true,
      stdio: process.env.E2E_VERBOSE ? 'inherit' : 'ignore',
      env: {
        ...process.env,
        // Without the backgrounding flags, a window hidden behind others stops firing animation
        // frames, so Playwright's "stable" checks and the graph render stall while the user works.
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling`,
      },
    });
    // First launch compiles the Rust crate — allow plenty of time.
    await waitFor(cdpReady, 15 * 60_000, 'Tauri app with CDP');
  }

  const browser = await chromium.connectOverCDP(CDP_URL);
  let page;
  await waitFor(async () => {
    page = browser.contexts()[0]?.pages().find(p => p.url().includes('localhost:1420'));
    return !!page;
  }, 60_000, 'app window');
  await waitUntilAppReady(page);

  const consoleErrors = [];
  page.on('pageerror', e => consoleErrors.push(e.message));

  const invoke = (cmd, args = {}) => withTimeout(
    page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]),
    60_000,
    `invoke ${cmd}`,
  );

  async function close() {
    await browser.close().catch(() => {});
    if (child) {
      // pnpm spawns cargo which spawns the app: kill the whole tree.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    }
  }

  return { browser, page, invoke, consoleErrors, close };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * A freshly launched dev app is not usable as soon as its page exists: Vite may still be
 * pre-bundling dependencies and will hard-reload the page once, which silently drops any
 * IPC call made in between. Wait for the shell to render and stay put.
 */
async function waitUntilAppReady(page) {
  // No waitForLoadState: when Playwright attaches to a WebView2 page that already loaded,
  // lifecycle events never arrive and it waits forever. Poll the DOM instead.
  let stableSince = 0;
  const start = Date.now();
  while (Date.now() - start < 180_000) {
    const ready = await withTimeout(
      page.evaluate(() => !!window.__TAURI_INTERNALS__ && !!document.querySelector('.app-shell')),
      5_000,
      'readiness probe',
    ).catch(() => false);
    if (!ready) stableSince = 0;
    else if (!stableSince) stableSince = Date.now();
    else if (Date.now() - stableSince > 3_000) return;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('Timed out waiting for the app shell to render');
}

/** Registers a repo with the backend and reloads so the UI picks it up. */
export async function openRepoInApp(app, repoPath) {
  const repo = await app.invoke('cmd_register_repo', { path: repoPath.replace(/\\/g, '/') });
  await app.invoke('cmd_set_active_repo', { repoId: repo.id }).catch(() => {});
  await app.page.reload({ waitUntil: 'commit' });
  await app.page.waitForSelector('.gr-row', { timeout: 60_000 });
  return repo;
}
