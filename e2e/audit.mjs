// UI audit capture: drives the real app through every screen, dialog, menu and settings tab
// and saves one PNG per scene, theme (dark / light) and window size (default / minimum).
// Run: pnpm audit:ui   (Windows; same requirements as pnpm e2e)
//
// Env:
//   AUDIT_OUT       output folder (default: <tmp>/gitsu-audit)
//   AUDIT_AREAS     comma list of areas to run (shell,graph,workingtree,settings,integrations,dialogs)
//   AUDIT_ONLY      regex on "<area>/<scene>" to run a subset
//   AUDIT_VARIANTS  comma list among dark,light,min-dark,min-light (default: all four)
//   GITSU_CDP_PORT  CDP port (reuses a running app started with it)
//
// Everything runs on throwaway repositories under <drive>:\gitsu-shots. The user's own tabs are
// hidden, never touched; app settings, the active tab and localStorage are restored at the end.
// Network-only views (hosting, AI) answer from canned data injected in the page only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { launchApp, openRepoInApp } from './harness.mjs';
import { git } from './fixture.mjs';
import { buildShowcase, AUTHORS } from './showcase.mjs';

const OUT = path.resolve(process.env.AUDIT_OUT ?? path.join(os.tmpdir(), 'gitsu-audit'));
const ROOT = path.join(path.parse(os.tmpdir()).root, 'gitsu-shots');
const conf = JSON.parse(fs.readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).app.windows[0];
const APP_VERSION = JSON.parse(fs.readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version;
const SIZES = {
  default: { width: conf.width, height: conf.height },
  min: { width: conf.minWidth, height: conf.minHeight },
};
const ALL_VARIANTS = [
  { theme: 'dark', size: 'default' },
  { theme: 'light', size: 'default' },
  { theme: 'dark', size: 'min' },
  { theme: 'light', size: 'min' },
];
const variantKey = (v) => (v.size === 'min' ? `min-${v.theme}` : v.theme);
const VARIANTS = process.env.AUDIT_VARIANTS
  ? ALL_VARIANTS.filter(v => process.env.AUDIT_VARIANTS.split(',').includes(variantKey(v)))
  : ALL_VARIANTS;
const AREAS = process.env.AUDIT_AREAS?.split(',') ?? null;
const ONLY = process.env.AUDIT_ONLY ? new RegExp(process.env.AUDIT_ONLY) : null;

const slash = (p) => p.split(path.sep).join('/');
const now = Math.floor(Date.now() / 1000);
const hours = (h) => now - h * 3600;
// The update banner offers the next minor version over the one running.
const NEXT_VERSION = APP_VERSION.replace(/^(\d+)\.(\d+)\..*$/, (_, major, minor) => `${major}.${Number(minor) + 1}.0`);

// Neutral Git identity for the fixture commands and for an app this script launches itself (the
// user's global config never reaches a capture); the folder is also the clone destination shown.
const AUDIT_HOME = path.join(path.parse(os.tmpdir()).root, 'gitsu-audit');
fs.mkdirSync(AUDIT_HOME, { recursive: true });
const FIXTURE_GITCONFIG = `[user]\n\tname = ${AUTHORS.alex[0]}\n\temail = ${AUTHORS.alex[1]}\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n`;
fs.writeFileSync(path.join(AUDIT_HOME, 'gitconfig'), FIXTURE_GITCONFIG);
process.env.GIT_CONFIG_GLOBAL = path.join(AUDIT_HOME, 'gitconfig');
// libgit2 (the app) ignores GIT_CONFIG_GLOBAL and finds ~/.gitconfig through HOME: the app must be
// started with HOME here (start-app.ps1 does it; an app this script launches inherits it).
const AUDIT_GIT_HOME = path.join(AUDIT_HOME, 'home');
fs.mkdirSync(AUDIT_GIT_HOME, { recursive: true });
fs.writeFileSync(path.join(AUDIT_GIT_HOME, '.gitconfig'), FIXTURE_GITCONFIG);
process.env.HOME = AUDIT_GIT_HOME;

// ── Fixtures ────────────────────────────────────────────────────────────────

/** The showcase repo, plus an empty repo, a repo that disappears, and a repo for in-progress operations. */
function buildFixtures() {
  const fx = buildShowcase(ROOT);
  const extra = (name) => path.join(ROOT, name);
  const cfg = (repo) => {
    const [n, e] = AUTHORS.alex;
    for (const [k, v] of [['user.name', n], ['user.email', e], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(repo, ['config', k, v]);
  };

  git(ROOT, ['init', '-q', '-b', 'main', 'empty']);
  cfg(extra('empty'));

  git(ROOT, ['init', '-q', '-b', 'main', 'gone']);
  cfg(extra('gone'));
  fs.writeFileSync(path.join(extra('gone'), 'a.txt'), 'a\n');
  git(extra('gone'), ['add', '-A']);
  git(extra('gone'), ['commit', '-qm', 'init']);

  // Library for the submodule.
  git(ROOT, ['init', '-q', '-b', 'main', 'ui-kit']);
  cfg(extra('ui-kit'));
  fs.writeFileSync(path.join(extra('ui-kit'), 'button.ts'), 'export const Button = 1;\n');
  git(extra('ui-kit'), ['add', '-A']);
  git(extra('ui-kit'), ['commit', '-qm', 'feat: button']);

  // "ops" starts as a clone of the showcase: operations in progress are created there.
  git(ROOT, ['clone', '-q', slash(fx.repo), 'ops']);
  const ops = extra('ops');
  cfg(ops);
  for (const b of ['feature/pricing', 'feature/dark-mode', 'feature/search']) {
    try { git(ops, ['branch', '-q', '--track', b, `origin/${b}`]); } catch {}
  }
  git(ops, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', slash(extra('ui-kit')), 'libs/ui-kit']);
  git(ops, ['commit', '-qm', 'chore: add the ui-kit submodule']);
  // Diff edge cases: images, a binary file, a large generated file, a commit touching many files.
  const commitOps = (msg, files) => {
    for (const [f, c] of files) { fs.mkdirSync(path.dirname(path.join(ops, f)), { recursive: true }); fs.writeFileSync(path.join(ops, f), c); }
    git(ops, ['add', '-A']);
    git(ops, ['commit', '-qm', msg]);
  };
  commitOps('feat: add the logo', [['assets/logo.png', png(96, 64, [229, 72, 77])]]);
  commitOps('style: new logo colour', [['assets/logo.png', png(96, 64, [62, 99, 221])]]);
  commitOps('chore: add a binary blob', [['assets/data.bin', Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256))]]);
  commitOps('chore: generated data', [['data/generated.json', JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({ id: i, name: `item ${i}`, value: (i * 7919) % 1000 })), null, 1)]]);
  commitOps('refactor: many files', Array.from({ length: 60 }, (_, i) => [`src/modules/module-${String(i).padStart(2, '0')}/index.ts`, `export const id = ${i};\n`]));
  try {
    git(ops, ['lfs', 'track', '*.psd']);
    commitOps('chore: track Photoshop files with LFS', []);
  } catch {}
  git(ops, ['update-ref', 'refs/audit/base', 'HEAD']);
  return { ...fx, empty: extra('empty'), gone: extra('gone'), ops };
}

/** A solid-colour PNG (image diff fixtures). */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ── Run ─────────────────────────────────────────────────────────────────────

const fx = buildFixtures();
const app = await launchApp();
const { page, invoke } = app;
// A capture must never show the user's real Git identity: refuse an app that reads another global config.
{
  const cfg = await invoke('cmd_get_git_config', { repoId: null, section: null }).catch(() => []);
  if (cfg.find(c => c.key === 'user.name')?.global !== AUTHORS.alex[0]) {
    await app.close();
    throw new Error('app was not started by the audit (global Git identity is not the fixture): start it with HOME set to the audit folder');
  }
}
const cdp = await page.context().newCDPSession(page);
page.setDefaultTimeout(8000);

const log = { scenes: [], failures: [], toasts: [], pageErrors: [] };
page.on('pageerror', e => log.pageErrors.push({ scene: currentScene, message: e.message }));
let currentScene = '';

const settle = (ms = 400) => page.waitForTimeout(ms);
const toolbar = (name) => page.locator(`.toolbar button[aria-label^="${name}"]`).first();
const dialog = () => page.locator('[role=dialog], [role=alertdialog]').last();
const menu = () => page.locator('.gmenu').last();
const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

let variant = ALL_VARIANTS[0];
let ownerRepoPaths = [];

async function applyVariant(v) {
  variant = v;
  // The real window only has to be at least the emulated viewport: the default size covers both (one resize per run).
  await sizeRealWindow({ size: 'default' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZES[v.size], deviceScaleFactor: 1, mobile: false });
  // Explicit values: a capture never inherits the OS motion or contrast preference.
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'forced-colors', value: 'none' }] });
  // Through the setting, so the theme picker and Settings mark the theme captured (art-sh 22); a palette pass sets its own.
  if (!v.palette) {
    const current = await page.evaluate(async (url) => (await window.__appImport(url)).appSettings().theme, '/src/stores/appStore.ts').catch(() => null);
    if (current !== v.theme) await page.evaluate(async ([url, t]) => (await window.__appImport(url)).updateAppSettings({ theme: t }), ['/src/stores/appStore.ts', v.theme]).catch(() => {});
  }
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, v.theme);
  await settle(250);
}

/**
 * Sizes the real app window (logical px). An emulated 1400x900 viewport inside a smaller real
 * window puts the pointer outside the window: tooltips get a null mouseout and vanish.
 * The app grants no window-size permission, so the native window is resized through user32.
 */
async function resizeAppWindow(width, height) {
  const dpr = saved.window?.dpr ?? 1;
  const w = Math.round(width * dpr);
  const h = Math.round(height * dpr);
  // DPI-aware first: otherwise Windows scales the physical sizes once more on a scaled display.
  const ps = `Add-Type -Namespace AuditWin -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);';`
    + ` [void][AuditWin.U]::SetProcessDPIAware();`
    + ` $p = Get-Process gitsu-app -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1;`
    + ` if (-not $p) { exit 2 }; [void][AuditWin.U]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, 0, 0, ${w}, ${h}, 0x0016)`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) log.failures.push({ id: currentScene || 'setup', variant: 'window', error: `resize to ${width}x${height} failed: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}` });
  await settle(400);
}
let realWindowSize = null;
// WebView2 reports outer = inner, so the measured frame is 0: the Windows borders and title bar as measured (logical px).
const FRAME = { w: 14, h: 37 };
/** Real window whose page is at least the variant's emulated viewport (title bar and frame added), resized only when the size changes. */
async function sizeRealWindow(v) {
  if (realWindowSize === v.size) return;
  realWindowSize = v.size;
  await resizeAppWindow(SIZES[v.size].width + Math.max(FRAME.w, saved.window?.frameW ?? 0), SIZES[v.size].height + Math.max(FRAME.h, saved.window?.frameH ?? 0));
}
/** Zoom scenes: the layout must see the zoomed CSS viewport, so the override is cleared and the real window carries the size. */
async function zoomRealWindow(v, percent) {
  await sizeRealWindow(v);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await settle(300);
  let real = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  // WebView2 reports outer = inner, so the measured frame can miss the title bar and borders: correct it once from the result.
  if (saved.window && (real[0] !== SIZES[v.size].width || real[1] !== SIZES[v.size].height)) {
    saved.window.frameW = Math.max(0, saved.window.frameW ?? 0) + SIZES[v.size].width - real[0];
    saved.window.frameH = Math.max(0, saved.window.frameH ?? 0) + SIZES[v.size].height - real[1];
    realWindowSize = null;
    await sizeRealWindow(v);
    await settle(300);
    real = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  }
  if (Math.abs(real[0] - SIZES[v.size].width) > 4 || Math.abs(real[1] - SIZES[v.size].height) > 4) {
    throw new Error(`real window is ${real[0]}x${real[1]}, expected ${SIZES[v.size].width}x${SIZES[v.size].height}`);
  }
  if (percent !== null) await call('stores/zoomStore.ts', 'setZoom', percent);
  await settle(800);
}
/** Fails the scene unless a tooltip bubble is the topmost element at its own centre. */
async function assertTooltipOnTop() {
  const ok = await page.evaluate(() => {
    const tip = [...document.querySelectorAll('.app-tooltip, .toolbar-tooltip')].find(t => t.getBoundingClientRect().width > 0 && getComputedStyle(t).visibility !== 'hidden');
    if (!tip) return false;
    const r = tip.getBoundingClientRect();
    // A bubble that ignores the pointer would be skipped by elementFromPoint: count it for this probe.
    const prev = tip.style.pointerEvents;
    tip.style.pointerEvents = 'auto';
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    tip.style.pointerEvents = prev;
    return !!hit && tip.contains(hit);
  });
  if (!ok) throw new Error('tooltip not on top at its own centre');
}

/** Hides the user's own tabs (and their entries in the tab list menu). */
async function hideOwnerTabs() {
  await page.evaluate((paths) => {
    const norm = (s) => s.replace(/\\/g, '/').toLowerCase();
    const own = paths.map(norm);
    for (const tab of document.querySelectorAll('.repo-tab')) {
      const t = norm(tab.getAttribute('title') ?? tab.getAttribute('data-tip') ?? '');
      tab.classList.remove('audit-hidden');
      if (own.some(p => t.includes(p))) tab.classList.add('audit-hidden');
    }
  }, ownerRepoPaths);
}

/** Scrolls the biggest scrollable element inside `root` by one view; false once at the end. */
function scrollPage(root) {
  return page.evaluate((root) => {
    const base = document.querySelector(root);
    if (!base) return false;
    let best = null;
    for (const el of [base, ...base.querySelectorAll('*')]) {
      const st = getComputedStyle(el);
      if (!/(auto|scroll)/.test(st.overflowY) || el.clientHeight < 60) continue;
      const room = el.scrollHeight - el.clientHeight;
      if (room > 4 && (!best || room > best.scrollHeight - best.clientHeight)) best = el;
    }
    if (!best || best.scrollTop + best.clientHeight >= best.scrollHeight - 2) return false;
    best.scrollTop += best.clientHeight - 40;
    return true;
  }, root);
}

function scrollReset(root) {
  return page.evaluate((root) => {
    const base = document.querySelector(root);
    if (base) for (const el of [base, ...base.querySelectorAll('*')]) if (el.scrollTop) el.scrollTop = 0;
  }, root).catch(() => {});
}

/**
 * Clicks a diff-toolbar action. The toolbar moves low-priority actions into its "…" menu when it
 * is narrow, so use the button when it is visible and the menu item (`menuName`) otherwise.
 */
async function toolbarAction(name, menuName = name) {
  await page.waitForTimeout(250);
  const bar = page.locator('.dv-toolbar');
  const btn = bar.getByRole('button', name?.name !== undefined ? name : { name }).first();
  if (await btn.isVisible().catch(() => false)) { await btn.click(); return; }
  await bar.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menu').getByRole(/^(Ignore|Wrap|Inline|Split)/.test(String(menuName)) ? 'menuitemcheckbox' : 'menuitem', { name: menuName }).click();
}

/** Split or inline diff: the Inline / Split buttons on a wide pane, the checkable "Split view" item of "…" on a narrow one. */
async function setDiffSplit(on) {
  await page.waitForTimeout(250);
  const bar = page.locator('.dv-toolbar');
  const btn = bar.getByRole('button', { name: on ? 'Split' : 'Inline', exact: true }).first();
  if (await btn.isVisible().catch(() => false)) { await btn.click(); return; }
  await bar.getByRole('button', { name: 'More actions' }).click();
  const item = page.getByRole('menu').getByRole('menuitemcheckbox', { name: 'Split view' });
  // A pane under 720px refuses Split: the open menu with the disabled item is the state to capture.
  if (on && ((await item.isDisabled().catch(() => false)) || (await item.getAttribute('aria-disabled')) === 'true')) return;
  if ((await item.getAttribute('aria-checked')) === String(on)) await page.keyboard.press('Escape');
  else await item.click();
}

// Below 1100px the resolver swaps its view chips for one "Resolution" select (layout.css).
async function pickResolution(label) {
  const chip = page.locator('.conflict-hunk-header .conflict-chip').filter({ hasText: new RegExp(`^${label}$`) }).first();
  if (await chip.isVisible().catch(() => false)) return chip.click();
  await page.locator('.conflict-hunk-header select.conflict-view-select').first().selectOption({ label });
}
async function closeOverlays() {
  for (let i = 0; i < 6; i++) {
    const open = await page.locator('[role=dialog], [role=alertdialog], .gmenu, .pr-slideover, .popover, [role=menu], [role=listbox]').count();
    if (!open) break;
    // A form with unsaved edits asks before closing; Escape would only cancel that question and leave the form open.
    const discard = page.locator('[role=alertdialog]').getByRole('button', { name: 'Discard changes', exact: true });
    if (await discard.isVisible().catch(() => false)) { await discard.click(); await settle(150); continue; }
    await page.keyboard.press('Escape');
    await settle(150);
  }
}

/** Leaves no modal behind: answers a form's "Discard changes", then Escape until no [aria-modal] remains. */
async function clearModals() {
  for (let i = 0; i < 8; i++) {
    const discard = page.locator('[role=alertdialog]').getByRole('button', { name: 'Discard changes', exact: true });
    if (await discard.isVisible().catch(() => false)) { await discard.click(); await settle(150); continue; }
    if (!(await page.locator('[aria-modal="true"]').count().catch(() => 0))) break;
    await page.keyboard.press('Escape');
    await settle(150);
  }
}
/** Width and height of a PNG file (IHDR). */
function pngSize(file) {
  const b = fs.readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}
const tooltipShown = () => page.evaluate(() => [...document.querySelectorAll('.app-tooltip, .toolbar-tooltip')].some(t => t.getBoundingClientRect().width > 0 && getComputedStyle(t).visibility !== 'hidden')).catch(() => false);

async function recordToasts() {
  const texts = await page.locator('.toast').allInnerTexts().catch(() => []);
  for (const t of texts) {
    const line = t.replace(/\s+/g, ' ').trim();
    if (line && !log.toasts.some(x => x.text === line)) log.toasts.push({ scene: currentScene, text: line });
  }
}

async function dismissToasts() {
  await page.evaluate(() => document.querySelectorAll('.toast .toast-close, .toast button[aria-label^="Dismiss"]').forEach(b => b.click())).catch(() => {});
}

// ── Canned IPC answers ──────────────────────────────────────────────────────
// The dev server stamps the modules edited since it started (`?t=…`). Importing such a module by its
// plain path loads a second copy, with its own signals that the app never sees: import the URL the
// app itself loaded. The resource buffer is enlarged first, or early module loads would be missing.
const APP_IMPORT_BOOT = `(() => {
  performance.setResourceTimingBufferSize(100000);
  window.__appImport = (path) => {
    const loaded = performance.getEntriesByType('resource').map((e) => e.name)
      .filter((n) => { try { return new URL(n).pathname === path; } catch { return false; } });
    return import(loaded.length ? loaded[loaded.length - 1] : path);
  };
})()`;

// Tauri posts each invoke with fetch to ipc.localhost/<cmd>. The wrapper below answers mocked
// commands; it is installed for every document so mocks survive reloads (kept in sessionStorage).
const MOCK_BOOT = `(() => {
  const KEY = '__auditMocks';
  const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  window.__auditMocks = read();
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    const m = /^https?:\\/\\/ipc\\.localhost\\/([^/?]+)/.exec(url);
    const cmd = m && decodeURIComponent(m[1]);
    if (cmd && Object.prototype.hasOwnProperty.call(window.__auditMocks, cmd)) {
      const spec = window.__auditMocks[cmd];
      if (spec && spec.__pending) return new Promise(() => {});
      if (spec && spec.__byArg) {
        let args = {};
        try { args = typeof init?.body === 'string' ? JSON.parse(init.body) : {}; } catch {}
        const k = String(args[spec.__byArg] ?? '');
        const value = Object.prototype.hasOwnProperty.call(spec.map, k) ? spec.map[k] : spec.fallback;
        return Promise.resolve(new Response(JSON.stringify(value ?? null), { headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' } }));
      }
      const error = spec && Object.prototype.hasOwnProperty.call(spec, '__error');
      const body = JSON.stringify(error ? spec.__error : spec);
      const res = () => new Response(body, { status: error ? 400 : 200, headers: { 'Content-Type': 'application/json', 'Tauri-Response': error ? 'error' : 'ok' } });
      return spec && spec.__delay ? new Promise(r => setTimeout(() => r(res()), spec.__delay)) : Promise.resolve(res());
    }
    return realFetch(input, init);
  };
})();`;

async function mock(m) {
  if (!(await page.evaluate(() => !!window.__auditMocks))) await page.evaluate(MOCK_BOOT);
  await page.evaluate((m) => {
    Object.assign(window.__auditMocks, m);
    sessionStorage.setItem('__auditMocks', JSON.stringify(window.__auditMocks));
  }, m);
}
/**
 * Answers kept for the whole run (installed by setup): no real update banner, and no personal key
 * paths in the signing views. unmock() puts these back instead of reaching the real command.
 */
const BASE_MOCKS = {
  cmd_check_for_update: null,
  cmd_claude_hooks_state: { installed: false, settings_path: 'C:/Users/alex/.claude/settings.json', backup_path: null, error: null },
  cmd_allowed_signers_info: { configured: null, default_path: 'C:/Users/alex/.config/git/allowed_signers', email: 'alex@example.com', entries: 0 },
  cmd_suggest_ssh_key_path: 'C:/Users/alex/.ssh/id_ed25519',
  cmd_list_signing_keys: {
    gpg: [], gpg_error: null, x509: [], x509_error: null,
    ssh_files: [{ key_type: 'ssh-ed25519', comment: 'alex@example.com', fingerprint: 'SHA256:6Hk2q3m1Zp7Yt0vXcB9nLwRj4aSdFgEhUiOkPlMnQrs', public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq8Xc1Ftq3x1n0y2YcJ8rZbWl6pM0eV7hKtR4uS9dNa alex@example.com', path: 'C:/Users/alex/.ssh/id_ed25519.pub', has_private_key: true }],
    ssh_agent: [], ssh_agent_error: null, ssh_dir: 'C:/Users/alex/.ssh',
  },
};
let baseMocks = {};
async function unmock(...cmds) {
  if (!(await page.evaluate(() => !!window.__auditMocks))) await page.evaluate(MOCK_BOOT);
  await page.evaluate(([cmds, base]) => {
    if (!cmds.length) window.__auditMocks = { ...base };
    for (const c of cmds) {
      if (Object.prototype.hasOwnProperty.call(base, c)) window.__auditMocks[c] = base[c];
      else delete window.__auditMocks[c];
    }
    sessionStorage.setItem('__auditMocks', JSON.stringify(window.__auditMocks));
  }, [cmds, baseMocks]);
}

/** Terminal shells outlive a page reload: end the ones opened in the demo repositories first. */
function closeTerminals() {
  return page.evaluate(async (url) => { const t = await window.__appImport(url); for (const s of t.terminalSessions()) await t.closeSession(s.id).catch(() => {}); }, '/src/stores/terminalStore.ts').catch(() => {});
}

async function reloadApp() {
  await closeTerminals();
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => !!document.querySelector('.app-shell'), null, { timeout: 30_000 });
  await settle(1500);
  await installStyles();
}

/** Removes the user's own repositories from the page's open list (tabs, repository management, pickers). */
async function hideOwnerRepos() {
  await page.evaluate(async ([url, paths]) => {
    const norm = (s) => s.replace(/\\/g, '/').toLowerCase().replace(/\/$/, '');
    const own = new Set(paths.map(norm));
    (await window.__appImport(url)).setOpenRepos(prev => prev.filter(r => !own.has(norm(r.path))));
  }, ['/src/stores/repoStore.ts', ownerRepoPaths]).catch(() => {});
}

async function installStyles() {
  await hideOwnerRepos();
  await page.addStyleTag({ content: `
    .repo-tab.audit-hidden, html.audit-no-tabs .repo-tab { display: none !important; }
    html.audit-no-toasts .toasts { visibility: hidden !important; }
    html.audit-no-caret * { caret-color: transparent !important; }
  ` }).catch(() => {});
  await page.evaluate(() => document.documentElement.classList.add('audit-no-toasts', 'audit-no-caret'));
}

// ── Scenes ──────────────────────────────────────────────────────────────────

const counters = {};
const scenes = [];
/**
 * Registers a scene. `open` brings the UI to the state to capture (called once per variant, after
 * the theme and size are applied); `close` undoes it (default: Escape until no overlay is left).
 */
function scene(area, name, open, opts = {}) {
  counters[area] = (counters[area] ?? 0) + 1;
  scenes.push({ area, name: `${String(counters[area]).padStart(2, '0')}-${name}`, open, ...opts });
}

async function runScene(s) {
  const id = `${s.area}/${s.name}`;
  currentScene = id;
  if (AREAS && !AREAS.includes(s.area)) return;
  if (ONLY && !ONLY.test(id)) return;
  const dir = path.join(OUT, s.area);
  fs.mkdirSync(dir, { recursive: true });
  const variants = s.variants ? VARIANTS.filter(v => s.variants.includes(variantKey(v))) : VARIANTS;
  if (s.before) {
    try { await s.before(); } catch (e) { log.failures.push({ id, variant: 'before', error: String(e.message ?? e).split('\n')[0] }); console.log(`FAIL ${id} before: ${e.message}`); }
  }
  try {
  for (const v of variants) {
    const file = path.join(dir, `${s.name}-${variantKey(v)}.png`);
    try {
      await applyVariant(v);
      await hideOwnerTabs();
      await dismissToasts();
      if (s.toasts) await page.evaluate(() => document.documentElement.classList.remove('audit-no-toasts'));
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      // A question left by the previous scene (or a modal it kept) would be captured as this scene's state.
      await clearModals();
      if (await page.locator('[role=alertdialog]').count()) throw new Error('an alert dialog was still open before the scene');
      // A focus left by the previous scene draws a ring and steals hover tooltips.
      await page.evaluate(() => document.activeElement?.blur?.());
      await s.open(v);
      await hideOwnerTabs();
      if (!s.keepPointer) await page.mouse.move(SIZES[v.size].width - 2, SIZES[v.size].height - 2);
      await settle(s.settle ?? 350);
      await recordToasts();
      // Toasts stay hidden unless the scene revealed them (s.toasts or showToasts() in open).
      if (await page.evaluate(() => document.documentElement.classList.contains('audit-no-toasts')).catch(() => false)) { await dismissToasts(); await settle(150); }
      // Attached over CDP, Playwright's 'device' scale still returns CSS pixels: ask the target for its real device pixels.
      if (s.shotScale === 'device') fs.writeFileSync(file, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      else await page.screenshot({ path: file, scale: 'css' });
      // A tooltip that vanished during the shot would pass as a plain view.
      if (s.tooltip && !(await tooltipShown())) throw new Error('tooltip gone after the screenshot');
      if (s.shotScale === 'device') {
        const [w, h] = pngSize(file);
        const [ew, eh] = await page.evaluate(() => [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)]);
        if (Math.abs(w - ew) > 1 || Math.abs(h - eh) > 1) throw new Error(`device shot is ${w}x${h}, the window is ${ew}x${eh}`);
      }
      log.scenes.push({ id, file: path.relative(OUT, file) });
      console.log(`ok   ${id} ${variantKey(v)}`);
      // Long content: one more capture per scrolled page of the scroll container.
      for (let p = 2; s.scroll && p <= (s.maxPages ?? 8); p++) {
        if (!(await scrollPage(s.scroll))) break;
        await settle(200);
        const pageFile = path.join(dir, `${s.name}-p${p}-${variantKey(v)}.png`);
        await page.screenshot({ path: pageFile, scale: 'css' });
        log.scenes.push({ id: `${id}#p${p}`, file: path.relative(OUT, pageFile) });
      }
      if (s.scroll) await scrollReset(s.scroll);
    } catch (e) {
      log.failures.push({ id, variant: variantKey(v), error: String(e.message ?? e).split('\n')[0] });
      console.log(`FAIL ${id} ${variantKey(v)}: ${String(e.message ?? e).split('\n')[0]}`);
      await page.screenshot({ path: path.join(dir, `${s.name}-${variantKey(v)}-FAILED.png`), scale: 'css' }).catch(() => {});
    } finally {
      try {
        if (s.close) await s.close(v);
        else await closeOverlays();
        // AI forms ask before discarding: nothing of Settings may survive into the next scene.
        if (/^\d+-ai-/.test(s.name)) {
          await clearModals().catch(() => {});
          if (await page.locator('.settings-layout').count().catch(() => 0)) log.failures.push({ id, variant: variantKey(v), error: 'close: Settings still open after an AI scene' });
        }
      } catch (e) {
        log.failures.push({ id, variant: variantKey(v), error: `close: ${String(e.message ?? e).split('\n')[0]}` });
        await closeOverlays().catch(() => {});
      }
      await page.evaluate(() => document.documentElement.classList.add('audit-no-toasts')).catch(() => {});
    }
  }
  } finally {
    if (s.after) {
      try { await s.after(); } catch (e) { log.failures.push({ id, variant: 'after', error: String(e.message ?? e).split('\n')[0] }); }
    }
  }
}

// ── Setup and restore ───────────────────────────────────────────────────────

const saved = {};
const repoIds = {};

async function setup() {
  saved.settings = await invoke('cmd_get_settings');
  const open = await invoke('cmd_list_open_repos');
  ownerRepoPaths = open.map(r => r.path);
  saved.active = await invoke('cmd_get_active_repo').then(r => r.id).catch(() => null);
  saved.storage = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
  saved.zoom = await page.evaluate(() => document.documentElement.style.zoom || '');
  // Before any device-metrics override: the real outer size and the screen scale.
  saved.window = await page.evaluate(() => ({ width: window.outerWidth, height: window.outerHeight, frameW: window.outerWidth - window.innerWidth, frameH: window.outerHeight - window.innerHeight, dpr: window.devicePixelRatio }));
  saved.window.frameW = Math.max(FRAME.w, saved.window.frameW);
  saved.window.frameH = Math.max(FRAME.h, saved.window.frameH);

  await cdp.send('Page.enable');
  saved.importScript = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: APP_IMPORT_BOOT })).identifier;
  await page.evaluate(APP_IMPORT_BOOT);
  saved.mockScript = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK_BOOT })).identifier;
  await page.evaluate(() => sessionStorage.removeItem('__auditMocks'));
  await page.evaluate(MOCK_BOOT);
  baseMocks = BASE_MOCKS;
  await mock(BASE_MOCKS);
  // A fresh document records every module it loads (see APP_IMPORT_BOOT).
  await reloadApp();
  // The startup check ran before the reload on the real command: drop its banner.
  await call('stores/updateStore.ts', 'setAvailableUpdate', null).catch(() => {});

  // Recent / favorite lists show the demo repositories, not the user's.
  const lib = [fx.repo, fx.ops, fx.empty, path.join(ROOT, 'ui-kit')].map(p => ({ path: slash(p), name: path.basename(p) }));
  await page.evaluate(([lib, cloneDir]) => {
    localStorage.setItem('gitsu_recent_repos', JSON.stringify(lib));
    localStorage.setItem('gitsu_favorite_repos', JSON.stringify(lib.slice(0, 2)));
    localStorage.removeItem('gitsu_project_folders');
    localStorage.removeItem('gitsu_project_scans');
    localStorage.removeItem('gitsu_recently_closed_tabs');
    // A neutral clone destination instead of the user's last one.
    localStorage.setItem('gitsu_last_clone_dir', cloneDir);
  }, [lib, slash(AUDIT_HOME)]);

  for (const [key, p] of [['gone', fx.gone], ['empty', fx.empty], ['ops', fx.ops]]) {
    repoIds[key] = (await invoke('cmd_register_repo', { path: slash(p) })).id;
  }
  ({ id: repoIds.aurora } = await openRepoInApp(app, fx.repo));
  await installStyles();
  fs.rmSync(fx.gone, { recursive: true, force: true });
}

async function restore() {
  await closeTerminals();
  baseMocks = {};
  await unmock().catch(() => {});
  if (saved.mockScript) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: saved.mockScript }).catch(() => {});
  if (saved.importScript) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: saved.importScript }).catch(() => {});
  await page.evaluate(() => sessionStorage.removeItem('__auditMocks')).catch(() => {});
  for (const id of Object.values(repoIds)) await invoke('cmd_close_repo', { repoId: id }).catch(() => {});
  if (saved.active) await invoke('cmd_set_active_repo', { repoId: saved.active }).catch(() => {});
  if (saved.settings) {
    const current = await invoke('cmd_get_settings').catch(() => null);
    if (JSON.stringify(current) !== JSON.stringify(saved.settings)) await invoke('cmd_save_settings', { settings: saved.settings }).catch(e => console.log('settings restore failed', e));
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  if (saved.window) await resizeAppWindow(saved.window.width, saved.window.height);
  const writeStorage = (s) => page.evaluate((s) => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, s);
  if (saved.storage) {
    await writeStorage(saved.storage).catch(() => {});
    await page.reload({ waitUntil: 'commit' }).catch(() => {});
    await page.waitForTimeout(3000);
    await writeStorage(saved.storage).catch(() => {});
  }
}

// ── Scene definitions ───────────────────────────────────────────────────────

/** App modules are served by Vite in dev: importing them in the page reaches the live instances. */
const appModule = (p) => `/src/${p}`;
async function openModalDirect(name, props) {
  await page.evaluate(async ([url, name, props]) => (await window.__appImport(url)).openModal(name, props), [appModule('stores/appStore.ts'), name, props]);
  await settle(450);
}
async function palette(title) {
  await page.keyboard.press('Control+p');
  const input = page.locator('[role=dialog] input').first();
  await input.waitFor({ timeout: 5000 });
  await input.fill(title);
  await settle(250);
  await page.keyboard.press('Enter');
  await settle(500);
}
async function switchTo(key) {
  await page.evaluate(async ([url, id]) => (await window.__appImport(url)).switchRepo(id), [appModule('stores/repoStore.ts'), repoIds[key]]);
  await settle(1200);
}

/** Calls an export of an app module in the page (`stores/repoStore.ts`, `setActiveRepoId`, …args). */
function call(mod, fn, ...args) {
  return page.evaluate(async ([url, fn, args]) => {
    const m = await window.__appImport(url);
    const r = m[fn](...args);
    return r && typeof r.then === 'function' ? r.then(() => null) : null;
  }, [appModule(mod), fn, args]);
}
const row = (text) => page.locator('.gr-row', { hasText: text }).first();
const sbRow = (cls, text) => page.locator(`.${cls}`, { hasText: text }).first();
const fileRow = (name, side) => page.locator(`.staging-panel .file-row${side ? `[data-side=${side}]` : ''}`, { hasText: name }).first();
async function rclick(loc) {
  await loc.scrollIntoViewIfNeeded();
  await loc.click({ button: 'right' });
  await settle(350);
}
async function clearSelection() {
  await call('stores/fileViewStore.ts', 'closeFileView').catch(() => {});
  await call('stores/repoStore.ts', 'setSelectedCommitSha', null);
  await call('stores/repoStore.ts', 'setSelectedFilePath', null);
}
async function selectCommit(text) {
  await row(text).scrollIntoViewIfNeeded();
  await row(text).click();
  await settle(900);
}
async function expandSidebar(on = true) {
  await call('stores/repoStore.ts', 'setSidebarSections', {
    local: on, remotes: on, prs: on, tags: on, stash: on, worktrees: on, submodules: on, lfs: on, gitflow: on,
  });
  await settle(300);
}
/** Commits in the gone repo's place are never needed; "ops" is reset between scenes that change it. */
function opsReset() {
  for (const f of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (fs.existsSync(path.join(fx.ops, '.git', f))) {
      try { git(fx.ops, [f === 'MERGE_HEAD' ? 'merge' : f === 'CHERRY_PICK_HEAD' ? 'cherry-pick' : 'revert', '--abort']); } catch {}
    }
  }
  if (fs.existsSync(path.join(fx.ops, '.git', 'rebase-merge')) || fs.existsSync(path.join(fx.ops, '.git', 'rebase-apply'))) {
    try { git(fx.ops, ['rebase', '--abort']); } catch {}
  }
  try { git(fx.ops, ['bisect', 'reset']); } catch {}
  fs.rmSync(path.join(fx.ops, '.git', 'gitsu-bisect.json'), { force: true });
  git(fx.ops, ['checkout', '-q', '-f', 'main']);
  git(fx.ops, ['reset', '-q', '--hard', 'refs/audit/base']);
  git(fx.ops, ['clean', '-qfd', '-e', 'libs']);
}
async function toOps() { await switchTo('ops'); await clearSelection(); }
async function toAurora() { await closeOverlays(); await clearSelection(); await switchTo('aurora'); }
const showToasts = () => page.evaluate(() => document.documentElement.classList.remove('audit-no-toasts'));

// Hosting answers: a GitHub remote, a connected account, pull requests, issues, Launchpad.
const GH_REMOTE = 'https://github.com/aurora-dev/aurora.git';
const PR = {
  id: 'PR_42', number: 42, title: 'Fuzzy search in every list', state: 'Open', draft: false,
  description: 'Lists now match letters in order when **fuzzy** is on (the default):\n\n- `search()` takes `fuzzy` and a bigger default limit\n- highlight keeps working with fuzzy terms\n- tests for the matcher\n\nCloses #37.',
  author: 'Maya Chen', author_login: 'maya-chen', head_branch: 'feature/search', base_branch: 'main',
  url: 'https://github.com/aurora-dev/aurora/pull/42', created_at: hours(30), updated_at: hours(2),
  head_sha: null, assignees: ['maya-chen'], reviewers: ['alex-rivera', 'leo-martins'], labels: ['search', 'enhancement'], from_fork: false,
};
const PRS = [
  PR,
  { ...PR, id: 'PR_41', number: 41, title: 'Dark mode follows the system theme', author: 'Leo Martins', author_login: 'leo-martins', head_branch: 'feature/dark-mode', labels: ['ui'], created_at: hours(50), updated_at: hours(6), reviewers: ['maya-chen'] },
  { ...PR, id: 'PR_39', number: 39, title: 'Annual discount and enterprise plan with a very long title that will not fit on one line of the panel', author: 'Priya Raman', author_login: 'priya-raman', head_branch: 'feature/pricing', labels: ['pricing'], draft: true, state: 'Draft', created_at: hours(80), updated_at: hours(20), reviewers: [] },
  { ...PR, id: 'PR_35', number: 35, title: 'Charts: tooltips', state: 'Merged', author: 'Leo Martins', author_login: 'leo-martins', head_branch: 'feature/charts', labels: [], created_at: hours(300), updated_at: hours(200) },
];
const PR_DETAIL = {
  pr: PR, base_sha: null, head_clone_url: null, head_owner: 'aurora-dev', is_fork: false, mergeable: true,
  merge_methods: ['squash', 'merge', 'rebase'], milestone: '1.3', node_id: null, warnings: [],
  reviewers: [{ login: 'leo-martins', state: 'approved' }, { login: 'alex-rivera', state: 'pending' }],
  checks: [
    { name: 'CI / test (ubuntu-latest)', state: 'Success', description: '214 tests passed in 48s', url: null },
    { name: 'CI / lint', state: 'Failure', description: '2 problems', url: null },
    { name: 'Preview deployment', state: 'Pending', description: 'Building…', url: null },
  ],
  checks_state: 'Failure',
  comments: [
    { id: 'c1', author: 'leo-martins', body: 'Tried it on the members list with 2,000 rows, it stays instant. Nice!', created_at: hours(20) },
    { id: 'c2', author: 'maya-chen', body: 'Thanks! I also added a test for queries longer than the text.', created_at: hours(18) },
  ],
  threads: [
    { id: 't1', path: 'src/search/index.ts', line: 25, resolved: false, comments: [
      { id: 'r1', author: 'alex-rivera', body: 'Could `matches` skip the loop when the term is longer than the text?', created_at: hours(22) },
      { id: 'r2', author: 'maya-chen', body: 'Good call, done in the last commit.', created_at: hours(19) },
    ] },
  ],
};
const ISSUES = [
  { number: 37, title: 'Search should tolerate typos', body: 'Typing "dashbord" finds nothing.\n\n- [ ] fuzzy match\n- [ ] highlight', state: 'open', author: 'sam-okafor', assignees: ['maya-chen'], labels: ['search', 'bug'], milestone: '1.3', comments: 4, url: 'https://github.com/aurora-dev/aurora/issues/37', created_at: hours(200), updated_at: hours(3), repo: null },
  { number: 36, title: 'Export charts as PNG', body: null, state: 'open', author: 'leo-martins', assignees: [], labels: ['charts', 'enhancement'], milestone: null, comments: 0, url: 'https://github.com/aurora-dev/aurora/issues/36', created_at: hours(260), updated_at: hours(40), repo: null },
  { number: 30, title: 'Sidebar spacing is off on Windows at 125% scaling, and the labels wrap onto a second line', body: 'See screenshot.', state: 'open', author: 'priya-raman', assignees: ['leo-martins', 'alex-rivera'], labels: ['ui'], milestone: null, comments: 2, url: 'https://github.com/aurora-dev/aurora/issues/30', created_at: hours(400), updated_at: hours(90), repo: null },
];
const LAUNCH = [
  { kind: 'pr', repo: 'aurora-dev/aurora', number: 42, title: PR.title, url: PR.url, author: 'maya-chen', updated_at: hours(2), draft: false, groups: ['review'], checks: 'Failure', review: 'review_required', labels: ['search'], head_branch: 'feature/search' },
  { kind: 'pr', repo: 'aurora-dev/aurora', number: 41, title: 'Dark mode follows the system theme', url: PR.url, author: 'leo-martins', updated_at: hours(6), draft: false, groups: ['review'], checks: 'Success', review: 'approved', labels: [], head_branch: 'feature/dark-mode' },
  { kind: 'pr', repo: 'aurora-dev/website', number: 7, title: 'New pricing page copy', url: PR.url, author: 'alex-rivera', updated_at: hours(30), draft: true, groups: ['authored'], checks: 'Pending', review: null, labels: ['copy'], head_branch: 'pricing-copy' },
  { kind: 'issue', repo: 'aurora-dev/aurora', number: 37, title: 'Search should tolerate typos', url: PR.url, author: 'sam-okafor', updated_at: hours(3), draft: false, groups: ['assigned'], checks: null, review: null, labels: ['bug'], head_branch: null },
];
const USER = { id: '1', login: 'alex-rivera', name: 'Alex Rivera', avatar_url: null, provider: 'GitHub' };
const githubOnly = (yes, no) => ({ __byArg: 'provider', map: { github: yes }, fallback: no });
async function mockHosting(extra = {}) {
  await mock({
    cmd_list_remotes: [['origin', GH_REMOTE]],
    cmd_get_remotes: [{ name: 'origin', url: GH_REMOTE, push_url: null, hosted: true, api: true }],
    cmd_is_provider_authenticated: githubOnly(true, false),
    cmd_get_provider_user: githubOnly(USER, null),
    cmd_list_prs: PRS,
    cmd_branch_prs: [],
    cmd_pr_detail: PR_DETAIL,
    cmd_pr_files: { diff: git(fx.repo, ['diff', 'v1.1.0', 'v1.2.0']), files: 4, truncated: false },
    cmd_pr_metadata: { users: [{ login: 'maya-chen', name: 'Maya Chen' }, { login: 'leo-martins', name: 'Leo Martins' }], labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'ui', color: '0e8a16' }], milestones: [{ id: '1', title: '1.3' }] },
    cmd_pr_templates: [],
    cmd_list_issues: { issues: ISSUES, has_more: false, page: 1 },
    cmd_issue_detail: { issue: ISSUES[0], comments: [{ id: 'i1', author: 'maya-chen', body: 'On it — fuzzy matching is in #42.', created_at: hours(5) }], warnings: [] },
    cmd_launchpad: { items: LAUNCH, warnings: [] },
    cmd_remotes_by_path: [],
    cmd_list_provider_repos: { repos: [
      { full_name: 'alex-rivera/aurora', name: 'aurora', description: 'Analytics dashboard', private: false, clone_url: GH_REMOTE, ssh_url: 'git@github.com:aurora-dev/aurora.git', html_url: GH_REMOTE, fork: true, updated_at: hours(3) },
      { full_name: 'alex-rivera/dotfiles', name: 'dotfiles', description: null, private: true, clone_url: 'https://github.com/alex-rivera/dotfiles.git', ssh_url: 'git@github.com:alex-rivera/dotfiles.git', html_url: '', fork: false, updated_at: hours(90) },
    ], has_more: false },
    ...extra,
  });
}
/**
 * The demo repository's real origin is a local folder, so Issues and Pipelines are hidden. Scenes that open
 * them give the active repository a GitHub origin for their duration (the remotes store refetches on a change).
 */
async function withHostedOrigin(extra = {}) {
  await mockHosting(extra);
  await call('stores/repoStore.ts', 'notifyRepoChanged');
  await settle(600);
}
async function leaveHostedOrigin() {
  await closeOverlays();
  await unmockHosting();
  await call('stores/repoStore.ts', 'notifyRepoChanged');
  await settle(400);
}
const HOSTING_MOCKS = ['cmd_list_remotes', 'cmd_get_remotes', 'cmd_is_provider_authenticated', 'cmd_get_provider_user', 'cmd_list_prs', 'cmd_branch_prs', 'cmd_pr_detail', 'cmd_pr_files', 'cmd_pr_metadata', 'cmd_pr_templates', 'cmd_list_issues', 'cmd_issue_detail', 'cmd_launchpad', 'cmd_remotes_by_path', 'cmd_list_provider_repos'];
async function unmockHosting() { await unmock(...HOSTING_MOCKS); }

const AI_PREVIEW = { feature: 'explain', file_names: ['src/search/index.ts', 'src/search/fuzzy.test.ts', 'README.md'], truncated: false, acknowledged: true, provider: 'OpenRouter', model: 'openrouter/auto', endpoint: 'https://openrouter.ai/api/v1', files: 3, bytes: 1800, excluded: [] };
function composeDraft() {
  const unit = (id, file, hunk, label, added, removed, patch) => ({ id, path: file, hunk, label, added, removed, patch });
  return {
    fingerprint: 'audit', base: null, commits: [], truncated: false, excluded: ['secrets.env'],
    units: [
      unit('u1', 'src/search/index.ts', 0, '@@ -5,7 +5,7 @@ DEFAULTS', 1, 1, '-const DEFAULTS: SearchOptions = { limit: 20, fuzzy: false };\n+const DEFAULTS: SearchOptions = { limit: 50, fuzzy: true };'),
      unit('u2', 'src/search/index.ts', 1, '@@ -13,7 +13,7 @@ search()', 1, 1, '-    .filter(item => terms.every(term => key(item).toLowerCase().includes(term)))\n+    .filter(item => terms.every(term => matches(key(item).toLowerCase(), term, options.fuzzy)))'),
      unit('u4', 'src/search/fuzzy.test.ts', null, 'new file', 5, 0, "+import { search } from './index';"),
      unit('u5', 'README.md', null, 'modified', 4, 0, '+\n+## Search'),
    ],
    groups: [
      { message: 'feat(search): fuzzy matching, on by default\n\nLetters of the query match in order, so "dbd" finds "dashboard".', changes: ['u1', 'u2'] },
      { message: 'test(search): cover fuzzy matching', changes: ['u4'] },
      { message: 'docs: explain fuzzy search in the README', changes: ['u5'] },
    ],
  };
}
const EXPLAIN = { text: '## What changed\n\nThe search now matches letters **in order** (fuzzy), on by default, and the default result limit goes from 20 to 50.\n\n- `matches()` is new and handles both modes\n- a test covers the fuzzy case\n- the README documents it\n\n**Risk:** callers that relied on exact substring matching now get more results.', excluded: [], truncated: false, cached: false };
async function mockAI(extra = {}) {
  await mock({
    cmd_ai_preview: AI_PREVIEW,
    cmd_ai_compose_prepare: composeDraft(),
    cmd_ai_explain: EXPLAIN,
    cmd_ai_list_models: { models: [{ id: 'openrouter/auto', name: 'Auto router', context_length: 200000, free: false }, { id: 'anthropic/claude-sonnet', name: 'Claude Sonnet', context_length: 200000, free: false }, { id: 'meta/llama-free', name: 'Llama (free)', context_length: 8000, free: true }], source: 'cached', error: null, current_known: true },
    cmd_generate_commit_message: 'feat(search): fuzzy matching, on by default',
    cmd_ai_stash_message: 'wip: fuzzy search and its test',
    cmd_generate_changelog: '## Highlights\n\n- Prices in euros\n- Faster search',
    cmd_generate_pr_summary: '# Fuzzy search in every list\n\nLetters of the query match in order.',
    ...extra,
  });
}
const AI_MOCKS = ['cmd_generate_changelog', 'cmd_generate_pr_summary', 'cmd_ai_preview', 'cmd_ai_compose_prepare', 'cmd_ai_explain', 'cmd_ai_list_models', 'cmd_generate_commit_message', 'cmd_ai_stash_message', 'cmd_ai_conflict_suggest', 'cmd_test_ai_connection', 'cmd_get_ai_settings'];
async function unmockAI() { await unmock(...AI_MOCKS); }

/** Presses Tab `n` times from the top of the window (focus rings). */
async function tabThrough(n, startSel = '.titlebar') {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) { el.setAttribute('tabindex', '-1'); el.focus(); el.removeAttribute('tabindex'); }
  }, startSel);
  for (let i = 0; i < n; i++) { await page.keyboard.press('Tab'); await page.waitForTimeout(40); }
  await settle(250);
}
/** Pointer drag that stops before the drop (to capture the ghost and the drop target). */
async function dragHover(from, to) {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const ax = a.x + Math.min(a.width / 2, 60), ay = a.y + a.height / 2;
  const bx = b.x + Math.min(b.width / 2, 60), by = b.y + b.height / 2;
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(ax + (bx - ax) * i / 10, ay + (by - ay) * i / 10);
  await settle(250);
}
async function cancelDrag() {
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await settle(200);
}

// ── shell ──
scene('shell', 'main-window', async () => {});
scene('shell', 'main-window-commit-selected', async () => { await selectCommit('filter and highlight results'); }, { close: clearSelection });
scene('shell', 'tab-context-menu', async () => { await rclick(page.locator('.repo-tab.active')); });
scene('shell', 'tab-context-menu-inactive', async () => { await rclick(page.locator('.repo-tab', { hasText: 'ops' })); });
scene('shell', 'tab-list-menu', async () => {
  await page.locator('.repo-tab-overflow').click();
  await settle(300);
  // Entries of the user's own tabs.
  await page.evaluate((paths) => {
    const names = paths.map(p => p.split(/[\\/]/).filter(Boolean).pop().toLowerCase());
    for (const it of document.querySelectorAll('.gmenu .gmenu-item')) {
      const t = it.textContent.toLowerCase().replace('✓ ', '');
      if (names.some(n => t.startsWith(n))) it.style.display = 'none';
    }
  }, ownerRepoPaths);
});
scene('shell', 'tab-rename-prompt', async () => {
  await rclick(page.locator('.repo-tab.active'));
  await page.getByRole('menuitem', { name: /^Rename/ }).click();
  await settle(400);
});
scene('shell', 'tab-tooltip', async () => { await page.locator('.repo-tab.active').hover(); await settle(1500); await assertTooltipOnTop(); }, { keepPointer: true, tooltip: true });
// A missing tooltip fails the scene instead of passing as a plain toolbar (it was once lost at 1400x900 while the node existed).
scene('shell', 'toolbar-tooltip', async () => { await toolbar('Push').hover(); await page.waitForSelector('.toolbar-tooltip', { timeout: 2000 }); await settle(900); await assertTooltipOnTop(); }, { keepPointer: true, tooltip: true });
// Redo is soft-disabled in the fixture ("Nothing to redo"): the disabled-button tooltip.
scene('shell', 'toolbar-tooltip-disabled', async () => { await toolbar('Redo').hover({ force: true }); await settle(900); await assertTooltipOnTop(); }, { keepPointer: true, tooltip: true });
scene('shell', 'toolbar-more-sync-menu', async () => { await toolbar('More sync options').click(); await settle(300); });
scene('shell', 'branch-switcher', async () => { await page.locator('.branch-pill').click(); await settle(500); });
scene('shell', 'branch-switcher-no-match', async () => {
  await page.locator('.branch-pill').click();
  await page.locator('.bsw-input').fill('zzz-nothing');
  await settle(300);
});
scene('shell', 'statusbar-hover-push', async () => { await page.locator('.sb-sync-btn').first().hover(); await settle(900); }, { keepPointer: true });
// The activity log lives in the app's memory: after a restart the demo repository has no entry yet.
// Staging then unstaging a file gives it two and leaves the repository as it was.
const seedActivity = () => page.evaluate(async (id) => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  await invoke('cmd_stage_file', { repoId: id, path: 'src/search/index.ts' });
  await invoke('cmd_unstage_file', { repoId: id, path: 'src/search/index.ts' });
}, repoIds.aurora);
scene('shell', 'activity-panel', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await settle(600);
}, { before: seedActivity, close: async () => { await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
// Only entries with output expand: emit one (a `git log -z` style output) through the backend's own event.
const seedActivityOutput = () => page.evaluate(async (url) => {
  const repo = (await window.__appImport(url)).getActiveRepo();
  const started = Date.now() - 2000;
  await window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'activity', payload: {
    id: 900000001, repo_path: repo.path, repo_key: repo.path.replace(/\\/g, '/').toLowerCase(), kind: 'git', name: 'log',
    command: 'git log -z -3 --format=%h%x1f%s%x1e', started, duration_ms: 38, success: true, exit_code: 0,
    output: '4dd97ab\x1ffeat(search): fuzzy matching\x1e\n9745ecf\x1ffix(pricing): round euro prices\x1e\nc81f2d0\x1fdocs: search options\x1e',
  } });
}, appModule('stores/repoStore.ts'));
scene('shell', 'activity-panel-expanded', async () => {
  await seedActivityOutput();
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await settle(500);
  await page.locator('.activity-row button.activity-line').first().waitFor({ timeout: 10_000 });
  await page.locator('.activity-row button.activity-line').first().click();
  await page.locator('.activity-detail').waitFor();
  await settle(300);
}, { close: async () => { await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
scene('shell', 'activity-panel-no-match', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await page.locator('.activity-search').fill('zzz-nothing');
  await settle(300);
}, { close: async () => { await page.locator('.activity-search').fill(''); await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
scene('shell', 'command-palette', async () => { await page.keyboard.press('Control+p'); await settle(400); });
scene('shell', 'command-palette-query', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('branch'); await settle(400); });
// Rows that cannot serve are hidden: before GitFlow is initialised the query shows only its Initialize row.
scene('shell', 'command-palette-gitflow-not-initialized', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('gitflow'); await settle(400); });
scene('shell', 'command-palette-no-results', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('zzqqxx'); await settle(400); });
scene('shell', 'command-palette-picker-checkout', async () => { await palette('Check out branch…'); });
scene('shell', 'command-palette-picker-theme', async () => { await palette('Switch theme…'); });
scene('shell', 'command-palette-picker-file', async () => { await palette('File history…'); });
scene('shell', 'command-palette-picker-commit', async () => { await palette('Go to commit…'); });
scene('shell', 'keyboard-shortcuts', async () => { await palette('Keyboard shortcuts'); }, { scroll: '[role=dialog]' });
scene('shell', 'whats-new', async () => { await palette("What's new"); }, { scroll: '[role=dialog]' });
scene('shell', 'toasts-all-kinds', async () => {
  await showToasts();
  await page.evaluate(async (url) => {
    const { showToast } = await window.__appImport(url);
    showToast('Pushed main to origin/main', 'success', undefined, undefined, 60000);
    showToast('Fetch failed', 'error', 'origin · could not resolve host github.com', 'fatal: unable to access \'https://github.com/aurora-dev/aurora.git/\': Could not resolve host: github.com', 60000, { action: { label: 'Retry', run: () => {} } });
    showToast('Live refresh unavailable', 'warn', 'aurora · checked every 5 s while it is the active tab', undefined, 60000);
    showToast('Copied', 'success', '4dd97ab', undefined, 60000, { metaMono: true });
    showToast('The pre-commit hook failed with a very long title that goes on and on to test wrapping', 'warn', 'aurora · exit code 1', 'lint-staged: 3 problems\nsrc/search/index.ts:12  error  Unexpected any', 60000);
  }, appModule('components/Toast.tsx'));
  await settle(500);
}, { toasts: true, close: async () => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); } });
scene('shell', 'toast-output-open', async () => {
  await showToasts();
  await page.evaluate(async (url) => {
    (await window.__appImport(url)).showToast('The pre-commit hook failed', 'warn', 'aurora · exit code 1', 'lint-staged: 3 problems\nsrc/search/index.ts:12:5  error  Unexpected any. Specify a different type  @typescript-eslint/no-explicit-any\nsrc/search/index.ts:30:1  error  Missing return type\n', 60000);
  }, appModule('components/Toast.tsx'));
  await settle(300);
  await page.locator('.toast-detail summary').last().click();
  await settle(300);
}, { toasts: true, close: async () => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); } });
scene('shell', 'update-banner-available', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: NEXT_VERSION, current: APP_VERSION, notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-downloading', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: NEXT_VERSION, current: APP_VERSION, notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await call('stores/updateStore.ts', 'setInstallPhase', 'downloading');
  await call('stores/updateStore.ts', 'setInstallProgress', 0.42);
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setInstallPhase', 'idle'); await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-error', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: NEXT_VERSION, current: APP_VERSION, notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await call('stores/updateStore.ts', 'setInstallPhase', 'error');
  await call('stores/updateStore.ts', 'setInstallError', 'signature verification failed: the update is not signed by the expected key');
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setInstallPhase', 'idle'); await call('stores/updateStore.ts', 'setInstallError', null); await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-ready', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: NEXT_VERSION, current: APP_VERSION, notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await call('stores/updateStore.ts', 'setInstallPhase', 'ready');
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setInstallPhase', 'idle'); await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'welcome-no-repo', async () => {
  await call('stores/repoStore.ts', 'setActiveRepoId', null);
  await settle(600);
}, { close: async () => { await call('stores/repoStore.ts', 'setActiveRepoId', repoIds.aurora); await settle(800); } });
scene('shell', 'welcome-tips-open', async () => {
  await call('stores/repoStore.ts', 'setActiveRepoId', null);
  await settle(500);
  await page.locator('details.welcome-tips summary').click();
  await settle(300);
}, { scroll: '.welcome', close: async () => { await call('stores/repoStore.ts', 'setActiveRepoId', repoIds.aurora); await settle(800); } });
scene('shell', 'welcome-no-tabs-no-recents', async () => {
  await page.evaluate(() => localStorage.setItem('gitsu_recent_repos', '[]'));
  await call('stores/repoStore.ts', 'setActiveRepoId', null);
  await page.evaluate(() => document.documentElement.classList.add('audit-no-tabs'));
  await settle(500);
}, { close: async () => {
  await page.evaluate(() => document.documentElement.classList.remove('audit-no-tabs'));
  await page.evaluate((lib) => localStorage.setItem('gitsu_recent_repos', lib), JSON.stringify([fx.repo, fx.ops, fx.empty].map(p => ({ path: slash(p), name: path.basename(p) }))));
  await call('stores/repoStore.ts', 'setActiveRepoId', repoIds.aurora); await settle(800);
} });
scene('shell', 'missing-repo', async () => { await switchTo('gone'); }, { close: toAurora });
// The toolbar is hidden on a missing repository: the screen's own action, hovered.
scene('shell', 'missing-repo-locate-hover', async () => { await switchTo('gone'); await page.locator('.missing-repo').getByRole('button', { name: 'Locate…' }).hover(); await settle(900); }, { keepPointer: true, close: toAurora });
scene('shell', 'empty-repo', async () => { await switchTo('empty'); }, { close: toAurora });
// shell/39 "empty-repo-sidebar-expanded" is gone: an unborn repository hides its empty sections, so it equalled shell/38. Its number stays taken.
counters.shell = (counters.shell ?? 0) + 1;
scene('shell', 'sidebar-all-sections', async () => { await expandSidebar(); }, { scroll: '.sidebar-scroll' });
scene('shell', 'sidebar-filter', async () => { await expandSidebar(); await page.locator('input[aria-label="Filter sidebar"]').fill('feat'); await settle(400); },
  { close: async () => { await page.locator('input[aria-label="Filter sidebar"]').fill(''); } });
scene('shell', 'sidebar-filter-no-match', async () => { await page.locator('input[aria-label="Filter sidebar"]').fill('zzz-nothing'); await settle(400); },
  { close: async () => { await page.locator('input[aria-label="Filter sidebar"]').fill(''); } });
scene('shell', 'sidebar-collapsed-sections', async () => { await expandSidebar(false); }, { close: () => expandSidebar() });
scene('shell', 'panels-hidden', async () => {
  await call('stores/layoutStore.ts', 'togglePanel', 'sidebar', true);
  await call('stores/layoutStore.ts', 'togglePanel', 'right', true);
  await settle(400);
}, { close: async () => { await call('stores/layoutStore.ts', 'togglePanel', 'sidebar', false); await call('stores/layoutStore.ts', 'togglePanel', 'right', false); } });
scene('shell', 'repo-management', async () => { await page.locator('.repo-tab-new[aria-label="Repository management"]').click(); await settle(1500); },
  { scroll: '.rm-view', close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'repo-management-search-empty', async () => {
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await page.locator('input[aria-label="Search repositories"]').fill('zzz-nothing');
  await settle(500);
}, { close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'repo-management-project-folder', async () => {
  await call('stores/repoLibrary.ts', 'addProjectFolder', slash(ROOT));
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await call('stores/repoLibrary.ts', 'scanProjectFolders', true).catch(() => {});
  await settle(2000);
}, { scroll: '.rm-view', close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); await call('stores/repoLibrary.ts', 'removeProjectFolder', slash(ROOT)); } });
const WORKSPACES = () => [
  { id: 'ws1', name: 'Aurora', color: '#0090ff', icon: null, created_at: hours(500), updated_at: hours(4), repos: [
    { path: slash(fx.repo), name: 'aurora', color: '#0090ff', added_at: hours(500) },
    { path: slash(fx.ops), name: 'ops', color: '#46a758', added_at: hours(400) },
    { path: slash(path.join(ROOT, 'ui-kit')), name: 'ui-kit', color: '#46a758', added_at: hours(300) },
  ] },
  { id: 'ws2', name: 'Empty workspace', color: null, icon: null, created_at: hours(50), updated_at: hours(50), repos: [] },
];
scene('shell', 'workspaces', async () => {
  await mock({ cmd_list_workspaces: WORKSPACES() });
  await call('stores/repoLibrary.ts', 'loadWorkspaces');
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(800);
  await page.locator('.rm-ws-card .rm-ws-main').first().click().catch(() => {});
  await settle(1500);
  await page.locator('.rm-ws-card').first().scrollIntoViewIfNeeded().catch(() => {});
}, { scroll: '.rm-view', close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'workspace-editor', async () => {
  await palette('New workspace…');
  await settle(800);
}, { close: async () => { await closeOverlays(); await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'workspace-picker', async () => { await palette('Open workspace…'); });
scene('shell', 'crash-screen', async () => {
  // The top-level error boundary, shown with a fake render error.
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'audit-crash';
    d.innerHTML = '<div class="app-crash" role="alert"><div class="app-crash-card"><h2 class="app-crash-title">Something went wrong</h2><p class="app-crash-sub">Gitsu hit an unexpected error. Your repositories are not affected.</p><pre class="app-crash-detail">TypeError: Cannot read properties of undefined (reading \'sha\')\n    at Graph (Graph.tsx:412:18)</pre><div class="app-crash-actions"><button class="btn-secondary">Try again</button><button class="btn-primary">Reload Gitsu</button></div></div></div>';
    document.querySelector('.app-shell').appendChild(d);
  });
}, { close: async () => { await page.evaluate(() => document.getElementById('audit-crash')?.remove()); } });
scene('shell', 'drop-overlay', async () => {
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'audit-drop';
    d.className = 'app-drop-overlay';
    d.innerHTML = '<div class="app-drop-card">Drop a folder to open it as a repository</div>';
    document.querySelector('.app-shell').appendChild(d);
  });
}, { close: async () => { await page.evaluate(() => document.getElementById('audit-drop')?.remove()); } });
scene('shell', 'zoomed-in-125', async (v) => { await zoomRealWindow(v, null); await page.keyboard.press('Control+='); await page.keyboard.press('Control+='); await settle(800); },
  { shotScale: 'device', close: async () => { await page.keyboard.press('Control+0'); await settle(500); } });
scene('shell', 'focus-titlebar-toolbar', async () => { await tabThrough(4); }, { keepPointer: false });
scene('shell', 'focus-toolbar-deep', async () => { await tabThrough(12); });
scene('shell', 'focus-sidebar', async () => { await tabThrough(3, '.sidebar'); });

// ── graph ──
const pill = (text) => page.locator('.ref-pill', { hasText: text }).first();
const closeAll = async () => { await closeOverlays(); await clearSelection(); };
scene('graph', 'graph-default', async () => {});
scene('graph', 'graph-scrolled-bottom', async () => { await page.evaluate(() => { const s = document.querySelector('.gr-body, .gr-scroll, .gr [style*="overflow"]'); if (s) s.scrollTop = s.scrollHeight; }); await settle(400); },
  { close: async () => { await page.evaluate(() => { const s = document.querySelector('.gr-body, .gr-scroll'); if (s) s.scrollTop = 0; }); } });
scene('graph', 'row-hover-actions', async () => { await row('tighter spacing').hover(); await settle(500); }, { keepPointer: true });
scene('graph', 'ref-pill-hover-highlight', async () => { await pill('feature/pricing').hover(); await settle(600); }, { keepPointer: true });
scene('graph', 'commit-selected-diff', async () => { await selectCommit('filter and highlight results'); }, { close: closeAll });
scene('graph', 'merge-commit-selected', async () => { await selectCommit("Merge branch 'feature/search'"); }, { close: closeAll });
scene('graph', 'wip-row-selected', async () => { await row('// WIP').click().catch(() => page.locator('.gr-row.wip').first().click()); await settle(800); }, { close: closeAll });
scene('graph', 'worktree-wip-panel', async () => { await page.locator('.gr-row.wip').nth(1).click(); await settle(800); }, { close: closeAll });
scene('graph', 'column-menu', async () => { await rclick(page.locator('.gr-header')); });
scene('graph', 'graph-options-menu', async () => { await page.locator('button.gr-h-btn[aria-label="Graph options"]').click(); await settle(300); });
scene('graph', 'commit-context-menu', async () => { await rclick(row('tighter spacing')); }, { scroll: '.gmenu' });
scene('graph', 'commit-context-menu-head', async () => { await rclick(page.locator('.gr-row.head').first()); }, { scroll: '.gmenu' });
scene('graph', 'commit-context-menu-merge', async () => { await rclick(row("Merge branch 'feature/search'")); }, { scroll: '.gmenu' });
scene('graph', 'commit-context-menu-wip', async () => { await rclick(page.locator('.gr-row.wip').first()); });
scene('graph', 'stash-row-menu', async () => { await rclick(page.locator('.gr-row.stash').first()); });
scene('graph', 'ref-menu-local-branch', async () => { await rclick(pill('feature/pricing')); }, { scroll: '.gmenu' });
scene('graph', 'ref-menu-current-branch', async () => { await rclick(page.locator('.ref-pill', { hasText: /^\s*main/ }).first()); }, { scroll: '.gmenu' });
scene('graph', 'ref-menu-remote-branch', async () => { await rclick(pill('origin/feature/dark-mode')); }, { scroll: '.gmenu' });
scene('graph', 'ref-menu-tag', async () => { await rclick(pill('v1.1.0')); }, { scroll: '.gmenu' });
scene('graph', 'ref-picker-more', async () => { await page.locator('.ref-pill-more').first().click(); await settle(300); });
scene('graph', 'ref-picker-more-then-ref', async () => { await page.locator('.ref-pill-more').first().click(); await settle(300); await page.locator('.gmenu .gmenu-ref').first().click(); await settle(300); }, { scroll: '.gmenu' });
scene('graph', 'multi-select-bar', async () => {
  await row('tighter spacing').click();
  await row('run the tests').click({ modifiers: ['Control'] });
  await settle(700);
}, { close: closeAll });
scene('graph', 'multi-select-menu', async () => {
  await row('tighter spacing').click();
  await row('run the tests').click({ modifiers: ['Control'] });
  await settle(500);
  await rclick(row('run the tests'));
}, { close: closeAll });
scene('graph', 'parent-menu', async () => {
  await selectCommit("Merge branch 'feature/search'");
  await page.locator('.gr-row.selected').focus().catch(() => {});
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.evaluate(async (url) => { const r = await window.__appImport(url); r.runAction(r.getAction('graph.parent')); }, appModule('actions/registry.ts')).catch(() => {});
  await settle(400);
}, { close: closeAll });
const openAuthorFilter = async () => {
  await page.locator('.author-filter button.scope-btn').click();
  await page.getByText('Loading authors…').waitFor({ state: 'hidden', timeout: 15_000 });
};
scene('graph', 'author-filter', async () => { await openAuthorFilter(); await settle(700); });
scene('graph', 'author-filter-no-match', async () => { await openAuthorFilter(); await page.locator('.author-filter-input').fill('zzz'); await settle(300); });
scene('graph', 'author-filter-applied', async () => {
  await openAuthorFilter();
  await page.locator('.author-filter-input').fill('');
  await settle(500);
  await page.locator('.author-filter-pop').getByText('Maya Chen').click();
  await page.keyboard.press('Escape');
  await settle(600);
}, { close: async () => { await call('components/graph/graphStore.ts', 'setAuthorFilter', []); await settle(400); } });
scene('graph', 'search-matches', async () => { await page.locator('.filter-input').fill('theme'); await settle(1200); }, { close: async () => { await page.locator('.filter-input').fill(''); await settle(300); } });
scene('graph', 'search-no-match', async () => { await page.locator('.filter-input').fill('zzzz-nothing'); await settle(1200); }, { close: async () => { await page.locator('.filter-input').fill(''); await settle(300); } });
scene('graph', 'search-prefix-author', async () => { await page.locator('.filter-input').fill('author:priya'); await settle(1200); }, { close: async () => { await page.locator('.filter-input').fill(''); await settle(300); } });
scene('graph', 'scope-local', async () => { await page.locator('.filter-scope .scope-btn', { hasText: 'Local' }).click(); await settle(900); }, { close: async () => { await page.locator('.filter-scope .scope-btn', { hasText: 'All' }).click(); } });
scene('graph', 'scope-current', async () => { await page.locator('.filter-scope .scope-btn', { hasText: 'Current' }).click(); await settle(900); }, { close: async () => { await page.locator('.filter-scope .scope-btn', { hasText: 'All' }).click(); } });
scene('graph', 'hidden-refs', async () => {
  await rclick(pill('feature/pricing'));
  await page.getByRole('menuitem', { name: /^Hide/ }).first().click();
  await settle(600);
  await page.locator('button.gr-h-btn[aria-label$="hidden refs"], button.gr-h-btn[aria-label$="hidden ref"]').first().click();
  await settle(300);
}, { close: async () => { await closeOverlays(); await page.locator('button.gr-h-btn[aria-label="Graph options"]').click(); await page.getByRole('menuitem', { name: 'Show all refs' }).click().catch(() => {}); await closeOverlays(); } });
scene('graph', 'search-history-modal', async () => { await toolbar('Search history').click(); await settle(500); });
scene('graph', 'search-history-results', async () => {
  await toolbar('Search history').click();
  await dialog().locator('input').first().fill('theme dark mode');
  await page.keyboard.press('Enter');
  await settle(1500);
});
scene('graph', 'search-history-no-results', async () => {
  await toolbar('Search history').click();
  await dialog().locator('input').first().fill('kubernetes helm');
  await page.keyboard.press('Enter');
  await settle(1500);
});
// Double-click only selected the row text in the capture: use the menu entry, which opens the same modal.
const viewDetails = async (text) => { await rclick(row(text)); await menuItem(/^View details/).click(); await dialog().waitFor(); await settle(1200); };
scene('graph', 'commit-details-modal', async () => { await viewDetails('filter and highlight results'); }, { scroll: '[role=dialog]', close: closeAll });
scene('graph', 'commit-details-merge', async () => { await viewDetails("Merge branch 'feature/charts'"); }, { close: closeAll });
// The diff header shows a signature only for signed commits, and the demo commits are not signed:
// answer the status of one commit as a verified SSH signature (cache cleared before and after).
const signedCommitSha = () => git(fx.repo, ['log', '--all', '-n', '1', '--format=%H', '--grep=filter and highlight results']);
scene('graph', 'commit-signature-panel', async () => {
  await selectCommit('filter and highlight results');
  await page.getByRole('button', { name: /^Signature:/ }).first().click();
  await page.locator('.sig-panel').waitFor();
  await settle(300);
}, {
  before: async () => {
    await mock({ cmd_get_signature_statuses: [{
      sha: signedCommitSha(), status: 'verified', format: 'ssh', signer: 'maya@example.com', key_id: null,
      fingerprint: 'SHA256:3pWnS9yN0wQe6rL1oK2u5cXv8bT4dF7gH0jZ1aR2sE4',
      detail: 'Good "git" signature for maya@example.com with ED25519 key SHA256:3pWnS9yN0wQe6rL1oK2u5cXv8bT4dF7gH0jZ1aR2sE4',
    }] });
    await call('stores/signatures.ts', 'clearSignatures');
  },
  after: async () => { await unmock('cmd_get_signature_statuses'); await call('stores/signatures.ts', 'clearSignatures'); },
  close: closeAll,
});
scene('graph', 'diff-inline', async () => {
  await selectCommit('filter and highlight results');
  await page.locator('.dv-files .dv-file', { hasText: 'index.ts' }).first().click();
  await settle(900);
}, { close: closeAll });
scene('graph', 'diff-split', async () => {
  await selectCommit('euro prices');
  await setDiffSplit(true);
  await settle(700);
}, { close: async () => { await setDiffSplit(false).catch(() => {}); await closeAll(); } });
scene('graph', 'diff-full-file', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-toolbar').getByRole('button', { name: 'Full file', exact: true }).click();
  await settle(700);
}, { close: async () => { await page.locator('.dv-toolbar').getByRole('button', { name: 'Hunks', exact: true }).click().catch(() => {}); await closeAll(); } });
scene('graph', 'diff-whitespace-wrap', async () => {
  await selectCommit('euro prices');
  await toolbarAction(/Ignore whitespace/, 'Ignore whitespace');
  await toolbarAction(/Wrap/, 'Wrap long lines');
  await settle(700);
}, { close: async () => {
  await toolbarAction(/Ignore whitespace/, 'Ignore whitespace').catch(() => {});
  await toolbarAction(/Wrap/, 'Wrap long lines').catch(() => {});
  await closeAll();
} });
scene('graph', 'diff-blame-inline', async () => {
  await selectCommit('euro prices');
  await toolbarAction({ name: /^(Inline blame|Blame)$/ }, 'Inline blame');
  await settle(900);
}, { close: async () => { await toolbarAction({ name: /^(Inline blame|Blame)$/ }, 'Inline blame').catch(() => {}); await closeAll(); } });
scene('graph', 'diff-image', async () => { await toOps(); await selectCommit('add the logo'); await page.locator('.dv-files .dv-file', { hasText: 'logo.png' }).first().click().catch(() => {}); await settle(900); }, { close: async () => { await closeAll(); await toAurora(); } });
scene('graph', 'diff-image-overlay', async () => {
  await toOps(); await selectCommit('new logo colour');
  await page.getByRole('button', { name: 'Overlay', exact: true }).click();
  await settle(700);
}, { close: async () => { await page.getByRole('button', { name: 'Side by side', exact: true }).click().catch(() => {}); await closeAll(); await toAurora(); } });
scene('graph', 'diff-binary', async () => { await toOps(); await selectCommit('add a binary blob'); await settle(500); }, { close: async () => { await closeAll(); await toAurora(); } });
scene('graph', 'diff-large', async () => { await toOps(); await selectCommit('generated data'); await settle(900); }, { close: async () => { await closeAll(); await toAurora(); } });
scene('graph', 'diff-many-files', async () => { await toOps(); await selectCommit('many files'); await settle(900); }, { scroll: '.dv-files', maxPages: 2, close: async () => { await closeAll(); await toAurora(); } });
scene('graph', 'restore-files-dialog', async () => {
  await selectCommit('filter and highlight results');
  // The file-level Restore… is gone: the commit header's "Restore files…" preselects the active file.
  await page.locator('.dv-restore-btn').click();
  await settle(600);
}, { close: closeAll });
scene('graph', 'file-history', async () => {
  await selectCommit('euro prices');
  await toolbarAction({ name: 'History', exact: true }, 'File history');
  await settle(1200);
}, { close: closeAll });
scene('graph', 'file-blame', async () => {
  await selectCommit('euro prices');
  await toolbarAction(/^Blame file/, 'Blame file');
  await settle(1200);
}, { close: closeAll });
scene('graph', 'file-view', async () => {
  await selectCommit('euro prices');
  await toolbarAction({ name: 'View file', exact: true }, 'View file');
  await settle(1200);
}, { close: closeAll });
scene('graph', 'file-view-markdown-preview', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'README.md', 'file', { rev: 'HEAD' });
  await settle(900);
  await page.getByRole('button', { name: 'Preview', exact: true }).click().catch(() => {});
  await settle(700);
}, { close: closeAll });
scene('graph', 'file-view-line-selection', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/pricing.ts', 'file', { rev: 'HEAD' });
  await settle(1000);
  // The viewer has no line gutter selection: "selected lines" are a native text selection over the rows.
  await page.locator('.fv-code-row').nth(8).waitFor();
  await page.evaluate(() => {
    const rows = document.querySelectorAll('.fv-code-row');
    const range = document.createRange();
    range.setStartBefore(rows[4].querySelector('.dv-ln'));
    range.setEndAfter(rows[8].querySelector('.dv-code'));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await settle(400);
}, { close: closeAll });
scene('graph', 'file-editor', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'file', { edit: true });
  await settle(1500);
}, { close: closeAll });
scene('graph', 'file-history-palette', async () => {
  await palette('File history…');
  await page.locator('[role=dialog] input').first().fill('pricing.ts');
  await settle(500);
  await page.keyboard.press('Enter');
  await settle(1200);
}, { close: closeAll });
scene('graph', 'compare-refs', async () => {
  await row('tighter spacing').click();
  await row('run the tests').click({ modifiers: ['Control'] });
  await settle(400);
  await page.locator('.gr-multi-bar').getByRole('button', { name: /Compare/ }).click();
  await settle(1000);
}, { close: closeAll });
scene('graph', 'drag-branch-hover', async () => { await dragHover(sbRow('sidebar-branch-row', 'feature/charts'), sbRow('sidebar-branch-row', 'feature/pricing')); },
  { keepPointer: true, close: async () => { await cancelDrag(); await closeOverlays(); } });
scene('graph', 'drop-menu-branch-on-branch', async () => {
  await dragHover(sbRow('sidebar-branch-row', 'feature/charts'), sbRow('sidebar-branch-row', 'feature/pricing'));
  await page.mouse.up();
  await settle(500);
}, { close: async () => { await closeOverlays(); } });
scene('graph', 'drop-menu-current-on-branch', async () => {
  await dragHover(page.locator('.sidebar-branch-row', { hasText: /^\s*main/ }).first(), sbRow('sidebar-branch-row', 'feature/dark-mode'));
  await page.mouse.up();
  await settle(500);
}, { close: async () => { await closeOverlays(); } });
scene('graph', 'drop-menu-branch-on-remote', async () => {
  await dragHover(sbRow('sidebar-branch-row', 'feature/dark-mode'), page.locator('.sidebar-remote-row', { hasText: 'feature/dark-mode' }).first());
  await page.mouse.up();
  await settle(500);
}, { close: async () => { await closeOverlays(); } });
scene('graph', 'drop-menu-commit-on-head', async () => {
  await dragHover(row('filter and highlight results').locator('.gr-msg'), page.locator('.gr-row.head .gr-msg').first());
  await page.mouse.up();
  await settle(500);
}, { close: async () => { await closeOverlays(); } });
scene('graph', 'drop-menu-current-on-commit', async () => {
  await dragHover(page.locator('.ref-pill', { hasText: /^\s*main/ }).first(), row('tighter spacing').locator('.gr-msg'));
  await page.mouse.up();
  await settle(500);
}, { close: async () => { await closeOverlays(); } });
scene('graph', 'drag-commit-invalid-target', async () => { await dragHover(row('filter and highlight results').locator('.gr-msg'), row('tighter spacing').locator('.gr-msg')); },
  { keepPointer: true, close: async () => { await cancelDrag(); } });
scene('graph', 'graph-loading-skeleton', async () => {
  await mock({ cmd_graph_commits: { __pending: true } });
  await switchTo('ops');
}, { close: async () => { await unmock('cmd_graph_commits'); await toAurora(); } });
scene('graph', 'graph-error', async () => {
  await mock({ cmd_graph_commits: { __error: 'Could not read the object database: permission denied' } });
  await switchTo('ops');
}, { close: async () => { await unmock('cmd_graph_commits'); await toAurora(); } });
scene('graph', 'focus-graph-rows', async () => {
  await selectCommit('tighter spacing');
  // Tab from the row lands in the details panel: focus the (tabbable) graph itself from the keyboard.
  await page.keyboard.press('Tab');
  await page.locator('.graph-container').focus();
  await settle(250);
}, { close: closeAll });
scene('graph', 'focus-filter-bar', async () => { await tabThrough(3, '.app-center'); });

// Sidebar row menus (branches, remotes, tags, stashes, worktrees, submodules, LFS, GitFlow).
const withSections = (open) => async (v) => { await expandSidebar(); await open(v); };
const collapseSections = async () => { await closeOverlays(); await call('stores/repoStore.ts', 'setSidebarSections', { local: true, remotes: true, prs: false, tags: false, stash: false, worktrees: false, submodules: false, lfs: false, gitflow: false }); };
scene('graph', 'sidebar-menu-local-branch', withSections(async () => { await rclick(sbRow('sidebar-branch-row', 'feature/pricing')); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-head-branch', withSections(async () => { await rclick(page.locator('.sidebar-branch-row', { hasText: /^\s*main/ }).first()); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-multi-branch', withSections(async () => {
  await selectTwoBranches();
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
}), { close: async () => { await clearBranchMulti(); await collapseSections(); } });
scene('graph', 'sidebar-menu-remote-group', withSections(async () => { await rclick(page.locator('.sidebar-remote-group').first()); }), { close: collapseSections });
scene('graph', 'sidebar-menu-remote-branch', withSections(async () => { await rclick(page.locator('.sidebar-remote-row', { hasText: 'feature/charts' }).first()); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-tag', withSections(async () => { await rclick(sbRow('sidebar-tag-row', 'v1.2.0')); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-stash', withSections(async () => { await rclick(page.locator('.sidebar-stash-row').first()); }), { close: collapseSections });
scene('graph', 'sidebar-menu-worktree', withSections(async () => { await rclick(page.locator('.sidebar-worktree-row').first()); }), { close: collapseSections });
// Sidebar rows use native tooltips, which screenshots never show: this captures the hover state.
scene('graph', 'sidebar-row-hover', withSections(async () => { await sbRow('sidebar-branch-row', 'feature/dark-mode').hover(); await settle(1400); }), { keepPointer: true, close: collapseSections });
scene('graph', 'sidebar-menu-submodule', async () => { await toOps(); await expandSidebar(); await rclick(page.locator('.sidebar-submodule-row').first()); }, { close: async () => { await collapseSections(); await toAurora(); } });
scene('graph', 'sidebar-menu-lfs-pattern', async () => { await toOps(); await expandSidebar(); await rclick(page.locator('.sidebar-lfs-pattern').first()); }, { close: async () => { await collapseSections(); await toAurora(); } });
scene('graph', 'sidebar-ops-sections', async () => {
  await toOps();
  await page.locator('.gr-row').first().waitFor({ timeout: 20_000 });
  await expandSidebar();
  await page.locator('.sidebar-lfs-pattern').first().waitFor({ timeout: 15_000 }).catch(() => {});
  // Local and remote lists would push the sections this scene is about below the fold.
  await call('stores/repoStore.ts', 'setSidebarSections', { local: false, remotes: false, prs: false, tags: false, stash: false, worktrees: true, submodules: true, lfs: true, gitflow: true });
  await settle(400);
}, { scroll: '.sidebar-scroll', close: async () => { await collapseSections(); await toAurora(); } });
scene('graph', 'sidebar-prs-section-hosted', async () => {
  await mockHosting();
  await expandSidebar();
  await switchTo('ops'); await switchTo('aurora');
  await page.locator('.sidebar-section[data-section=prs]').scrollIntoViewIfNeeded().catch(() => {});
  await settle(800);
}, { close: async () => { await unmockHosting(); await collapseSections(); } });

// ── workingtree ──
const resetComposer = async () => {
  await closeOverlays();
  await page.locator('.composer-subject-input').fill('').catch(() => {});
  await page.locator('textarea[aria-label="Commit description"]').fill('').catch(() => {});
  await page.locator('.composer-tab', { hasText: 'Conventional' }).click().catch(() => {});
  await clearSelection();
};
scene('workingtree', 'staging-default', async () => {});
scene('workingtree', 'staging-tree-mode', async () => { await page.locator('.staging-panel').getByRole('button', { name: 'Tree', exact: true }).first().click(); await settle(400); },
  { close: async () => { await page.locator('.staging-panel').getByRole('button', { name: 'List', exact: true }).first().click(); } });
scene('workingtree', 'staging-folder-menu', async () => {
  await page.locator('.staging-panel').getByRole('button', { name: 'Tree', exact: true }).first().click();
  await settle(300);
  await rclick(page.locator('.staging-panel .wt-folder-row').first());
  await page.getByRole('menuitem', { name: 'Ignore', exact: true }).first().click();
  await settle(300);
}, { close: async () => { await closeOverlays(); await page.locator('.staging-panel').getByRole('button', { name: 'List', exact: true }).first().click(); } });
scene('workingtree', 'staging-filter-no-match', async () => { await page.locator('input[aria-label="Filter files"]').first().fill('zzz'); await settle(300); },
  { close: async () => { await page.locator('input[aria-label="Filter files"]').first().fill(''); } });
// The Ignore and LFS rows are submenus: open one so the capture shows its rows too.
scene('workingtree', 'file-menu-unstaged', async () => { await rclick(fileRow('index.ts', 'unstaged')); await page.getByRole('menuitem', { name: 'Ignore', exact: true }).first().click(); await settle(300); }, { scroll: '.wt-menu' });
scene('workingtree', 'file-menu-untracked', async () => {
  await rclick(fileRow('fuzzy.test.ts', 'unstaged'));
  const lfs = page.getByRole('menuitem', { name: 'Track with Git LFS', exact: true }).first();
  await ((await lfs.isVisible().catch(() => false)) ? lfs : page.getByRole('menuitem', { name: 'Ignore', exact: true }).first()).click();
  await settle(300);
}, { scroll: '.wt-menu' });
scene('workingtree', 'file-menu-staged', async () => { await rclick(fileRow('README.md', 'staged')); }, { scroll: '.wt-menu' });
scene('workingtree', 'file-row-hover', async () => { await fileRow('index.ts', 'unstaged').hover(); await settle(800); }, { keepPointer: true });
scene('workingtree', 'workdir-diff-unstaged', async () => { await fileRow('index.ts', 'unstaged').click(); await settle(1000); }, { close: clearSelection });
scene('workingtree', 'workdir-diff-line-selection', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(900);
  const added = page.locator('.dv-row.add.selectable');
  const n = await added.count();
  await added.nth(Math.max(0, n - 6)).click();
  await added.nth(Math.max(0, n - 2)).click({ modifiers: ['Shift'] });
  await settle(400);
}, { close: clearSelection });
scene('workingtree', 'workdir-diff-hunk-hover', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(900);
  await page.locator('.dv-hunk-header').first().hover();
  await settle(500);
}, { keepPointer: true, close: clearSelection });
scene('workingtree', 'workdir-diff-staged', async () => { await fileRow('README.md', 'staged').click(); await settle(1000); }, { close: clearSelection });
scene('workingtree', 'workdir-diff-untracked', async () => { await fileRow('fuzzy.test.ts', 'unstaged').click(); await settle(1000); }, { close: clearSelection });
scene('workingtree', 'workdir-diff-split', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(700);
  await setDiffSplit(true);
  await settle(600);
}, { close: async () => { await setDiffSplit(false).catch(() => {}); await clearSelection(); } });
scene('workingtree', 'workdir-diff-whitespace-notice', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(700);
  await toolbarAction(/Ignore whitespace/, 'Ignore whitespace');
  await settle(600);
}, { close: async () => { await toolbarAction(/Ignore whitespace/, 'Ignore whitespace').catch(() => {}); await clearSelection(); } });
scene('workingtree', 'composer-filled', async () => {
  await page.locator('.composer-subject-input').fill('fuzzy matching');
  await page.locator('input[aria-label="Scope"]').fill('search');
  await page.locator('textarea[aria-label="Commit description"]').fill('Letters of the query match in order, so "dbd" finds "dashboard".\n\nThe default limit goes from 20 to 50 results.').catch(() => {});
  await settle(300);
}, { close: resetComposer });
scene('workingtree', 'composer-subject-too-long', async () => {
  await page.locator('.composer-subject-input').fill('make the fuzzy matcher handle accented characters and very long queries without slowing down');
  await settle(300);
}, { close: resetComposer });
scene('workingtree', 'composer-breaking-change', async () => {
  await page.locator('.composer-breaking-btn').click();
  await page.locator('.composer-subject-input').fill('drop the exact-match default');
  await settle(300);
}, { close: async () => { await page.locator('.composer-breaking-btn').click(); await resetComposer(); } });
scene('workingtree', 'composer-gitmoji', async () => {
  await page.locator('.composer-tab', { hasText: 'Gitmoji' }).click();
  await page.locator('.composer-emoji-btn').click().catch(() => {});
  await settle(400);
}, { close: async () => {
  // The picker is not an overlay Escape closes and it covers the tab strip.
  if (await page.locator('.emoji-picker').count()) await page.locator('.composer-emoji-btn').click();
  await resetComposer();
} });
scene('workingtree', 'composer-freeform', async () => { await page.locator('.composer-tab', { hasText: 'Freeform' }).click(); await settle(300); }, { close: resetComposer });
scene('workingtree', 'composer-amend', async () => { await page.locator('.composer-amend-btn').click(); await settle(600); },
  { close: async () => { await page.locator('.composer-amend-btn').click(); await resetComposer(); } });
scene('workingtree', 'composer-skip-hooks-push', async () => {
  await page.locator('label.composer-push-toggle', { hasText: 'skip hooks' }).click();
  await page.locator('label.composer-push-toggle', { hasText: 'push after' }).click();
  await settle(300);
}, { close: async () => {
  await page.locator('label.composer-push-toggle', { hasText: 'skip hooks' }).click();
  await page.locator('label.composer-push-toggle', { hasText: 'push after' }).click();
} });
scene('workingtree', 'composer-coauthor-picker', async () => { await page.locator('.coauthor-add').click(); await settle(700); }, { close: resetComposer });
scene('workingtree', 'composer-coauthor-chips', async () => {
  for (const who of ['Maya', 'Leo']) {
    await page.locator('.coauthor-add').click();
    await page.getByRole('combobox', { name: 'Add a co-author' }).fill(who);
    await settle(400);
    await page.keyboard.press('Enter');
    await settle(200);
    if (await page.locator('.coauthor-popover').count()) await page.keyboard.press('Escape');
  }
  await settle(300);
}, { close: async () => {
  for (let i = 0; i < 4; i++) await page.locator('.coauthor-chip button').first().click().catch(() => {});
  await resetComposer();
} });
scene('workingtree', 'composer-ai-suggest', async () => {
  await mockAI();
  await page.locator('.composer-ai-btn').click();
  await settle(1200);
}, { close: async () => { await unmockAI(); await resetComposer(); } });
scene('workingtree', 'composer-ai-generating', async () => {
  await mockAI({ cmd_generate_commit_message: { __pending: true }, cmd_ai_commit_message: { __pending: true } });
  await page.locator('.composer-ai-btn').click();
  await settle(600);
}, { close: async () => { await unmockAI(); await unmock('cmd_ai_commit_message'); await reloadApp(); } });
scene('workingtree', 'clean-working-tree', async () => { await toOps(); }, { close: toAurora });
scene('workingtree', 'stash-dialog', async () => { await toolbar('Stash').click(); await settle(600); });
scene('workingtree', 'stash-dialog-some-files', async () => {
  await toolbar('Stash').click();
  await dialog().locator('label', { hasText: /Only the selected files|only some/i }).locator('input').check().catch(() => {});
  await settle(500);
});
scene('workingtree', 'stash-actions', async () => { await expandSidebar(); await page.locator('.sidebar-stash-row').first().click(); await settle(1000); },
  { close: async () => { await closeOverlays(); await collapseSections(); } });
scene('workingtree', 'interactive-rebase-step1', async () => { await toolbar('Interactive rebase').click(); await settle(800); });
scene('workingtree', 'interactive-rebase-plan', async () => {
  await toolbar('Interactive rebase').click();
  await settle(500);
  await dialog().locator('select').first().selectOption('v1.1.0').catch(async () => dialog().locator('select').first().selectOption({ index: 1 }));
  await dialog().getByRole('button', { name: /Next/ }).click();
  await settle(1000);
}, { scroll: '[role=dialog]' });
scene('workingtree', 'interactive-rebase-plan-actions', async () => {
  await toolbar('Interactive rebase').click();
  await settle(500);
  await dialog().locator('select').first().selectOption('v1.1.0').catch(async () => dialog().locator('select').first().selectOption({ index: 1 }));
  await dialog().getByRole('button', { name: /Next/ }).click();
  await settle(900);
  const sels = dialog().locator('div[style*="grid-template-columns"] select');
  const n = await sels.count();
  const acts = ['reword', 'squash', 'fixup', 'drop', 'edit'];
  for (let i = 0; i < Math.min(n, acts.length); i++) await sels.nth(i + 1 < n ? i + 1 : i).selectOption(acts[i]).catch(() => {});
  await settle(400);
});
scene('workingtree', 'interactive-rebase-preview', async () => {
  await toolbar('Interactive rebase').click();
  await settle(500);
  await dialog().locator('select').first().selectOption('v1.1.0').catch(async () => dialog().locator('select').first().selectOption({ index: 1 }));
  await dialog().getByRole('button', { name: /Next/ }).click();
  await settle(900);
  const sels = dialog().locator('div[style*="grid-template-columns"] select');
  const n = await sels.count();
  const acts = ['reword', 'squash', 'fixup', 'drop', 'edit'];
  for (let i = 0; i < Math.min(n, acts.length); i++) await sels.nth(i + 1 < n ? i + 1 : i).selectOption(acts[i]).catch(() => {});
  await settle(400);
  await dialog().getByRole('button', { name: /Preview/ }).click();
  await settle(1200);
}, { scroll: '[role=dialog]' });
scene('workingtree', 'merge-dialog', async () => { await toolbar('Merge').click(); await settle(700); });
scene('workingtree', 'merge-dialog-branch-chosen', async () => {
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('feature/pricing').catch(() => {});
  await settle(1500);
});
// Fast-forward needs a branch strictly ahead of the current one: no such branch in the showcase repo, so "ops" gets one.
scene('workingtree', 'merge-dialog-fast-forward', async () => {
  await toOps();
  await refresh();
  await settle(800);
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('ff-demo');
  await settle(1500);
}, {
  before: () => {
    git(fx.ops, ['checkout', '-q', '-b', 'ff-demo']);
    fs.writeFileSync(path.join(fx.ops, 'ff-demo.txt'), 'ahead of main\n');
    git(fx.ops, ['add', '-A']);
    git(fx.ops, ['commit', '-qm', 'feat: a commit that main can fast-forward to']);
    git(fx.ops, ['checkout', '-q', 'main']);
  },
  close: async () => { await closeOverlays(); await toAurora(); },
  after: () => { try { git(fx.ops, ['branch', '-D', 'ff-demo']); } catch {} },
});
scene('workingtree', 'cherry-pick-dialog', async () => { await toolbar('Cherry-pick').click(); await settle(600); });
scene('workingtree', 'cherry-pick-dialog-preview', async () => {
  await toolbar('Cherry-pick').click();
  await dialog().locator('input').first().fill(git(fx.repo, ['rev-parse', '--short', 'feature/dark-mode']));
  await settle(1200);
});
scene('workingtree', 'interactive-cherry-pick', async () => { await palette('Interactive cherry-pick…'); await settle(700); });
scene('workingtree', 'interactive-cherry-pick-with-commits', async () => {
  await row('follow the system theme').click();
  await row('theme switcher in the header').click({ modifiers: ['Control'] });
  await settle(300);
  // The selection bar keeps its secondary actions in "More actions for the selection" when they do not fit.
  const pick = page.locator('.gr-multi-bar').getByRole('button', { name: /^Interactive cherry-pick/ });
  if (await pick.isVisible().catch(() => false)) await pick.click();
  else { await page.locator('.gr-multi-bar').getByRole('button', { name: 'More actions for the selection' }).click(); await page.getByRole('menuitem', { name: /^Interactive cherry-pick/ }).click(); }
  await settle(900);
}, { close: async () => { await closeOverlays(); await clearSelection(); } });
scene('workingtree', 'bisect-dialog', async () => { await toolbar('Bisect').click(); await settle(500); });
scene('workingtree', 'bisect-banner', async () => {}, {
  before: async () => {
    await toOps();
    await toolbar('Bisect').click();
    await dialog().getByPlaceholder('abc1234').fill('v1.0.0');
    await dialog().getByPlaceholder('HEAD').fill('main');
    await dialog().getByRole('button', { name: 'Start bisect' }).click();
    await page.getByRole('button', { name: 'Good', exact: true }).waitFor({ timeout: 15_000 });
    await settle(600);
  },
  after: async () => { await page.locator('.bisect-abort').click().catch(() => {}); await settle(1500); opsReset(); await refresh(); await toAurora(); },
});
scene('workingtree', 'bisect-run-dialog', async () => { await page.getByRole('button', { name: /^Run/ }).first().click(); await settle(500); }, {
  before: async () => {
    await toOps();
    await toolbar('Bisect').click();
    await dialog().getByPlaceholder('abc1234').fill('v1.0.0');
    await dialog().getByPlaceholder('HEAD').fill('main');
    await dialog().getByRole('button', { name: 'Start bisect' }).click();
    await page.getByRole('button', { name: 'Good', exact: true }).waitFor({ timeout: 15_000 });
  },
  after: async () => { await page.locator('.bisect-abort').click().catch(() => {}); await settle(1500); opsReset(); await refresh(); await toAurora(); },
});
scene('workingtree', 'bisect-done', async () => {}, {
  before: async () => {
    await toOps();
    await toolbar('Bisect').click();
    await dialog().getByPlaceholder('abc1234').fill('v1.1.0');
    await dialog().getByPlaceholder('HEAD').fill('main');
    await dialog().getByRole('button', { name: 'Start bisect' }).click();
    const bad = page.getByRole('button', { name: 'Bad', exact: true });
    await bad.waitFor({ timeout: 15_000 });
    // Starting is asynchronous: only stop once the "First bad commit" banner replaces the Good / Bad bar.
    for (let i = 0; i < 20 && !(await page.locator('.bisect-done').isVisible()); i++) {
      await bad.click({ timeout: 4000 }).catch(() => {});
      await settle(900);
    }
    await page.locator('.bisect-done').waitFor({ timeout: 10_000 });
    await settle(600);
  },
  after: async () => { await page.locator('.bisect-banner').getByRole('button', { name: 'Dismiss' }).click().catch(() => {}); opsReset(); await refresh(); await settle(600); await toAurora(); },
});
// Operations in progress, in the "ops" clone. Each `before` creates the state with the Git CLI.
const conflictState = (setup) => async () => { opsReset(); setup(); await toOps(); await refresh(); await settle(1200); };
const leaveOps = async () => { opsReset(); await refresh(); await settle(500); await toAurora(); };
const mergeConflict = () => { try { git(fx.ops, ['merge', 'feature/pricing']); } catch {} };
scene('workingtree', 'merge-conflict-main-window', async () => {}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-conflict-file-menu', async () => { await rclick(page.locator('.staging-panel .file-row[data-side=conflicted]').first()); }, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-conflict-selected', async () => {
  await page.locator('.staging-panel').getByRole('button', { name: 'Select all' }).click().catch(() => {});
  await settle(300);
}, { before: conflictState(mergeConflict), after: leaveOps, close: async () => { await page.locator('.staging-panel').getByRole('button', { name: 'Clear' }).click().catch(() => {}); } });
scene('workingtree', 'conflict-resolver', async () => { await toolbar('Resolve').click(); await settle(1200); }, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-resolver-ours', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('Current');
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-tool', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('3-way merge');
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).waitFor({ timeout: 15_000 });
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-tool-output-edited', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('3-way merge');
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).click();
  await settle(700);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-ai-suggestions', async () => {
  await mockAI({ cmd_ai_conflict_suggest: {
    hunks: [{ index: 0, ours: "  { id: 'business', name: 'Business', monthly: 27, seats: 50 },\n", base: "  { id: 'business', name: 'Business', monthly: 29, seats: 50 },\n", theirs: "  { id: 'business', name: 'Business', monthly: 29, seats: 50 },\n  { id: 'enterprise', name: 'Enterprise', monthly: 99, seats: 500 },\n", block: '', before: '', after: '' }],
    suggestions: [{ index: 0, resolution: "  { id: 'business', name: 'Business', monthly: 27, seats: 50 },\n  { id: 'enterprise', name: 'Enterprise', monthly: 99, seats: 500 },\n", explanation: 'Keep the euro price from main and the new enterprise plan from the branch.', confidence: 'high' }],
  } });
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await settle(600);
  await page.getByRole('button', { name: /Suggest resolution with AI/ }).click();
  await settle(1200);
}, { before: conflictState(mergeConflict), after: async () => { await unmockAI(); await leaveOps(); }, scroll: '[role=dialog]', maxPages: 2 });
scene('workingtree', 'rebase-conflict-banner', async () => {}, { before: conflictState(() => { git(fx.ops, ['checkout', '-q', 'feature/pricing']); try { git(fx.ops, ['rebase', 'main']); } catch {} }), after: leaveOps });
scene('workingtree', 'rebase-stopped-to-edit', async () => {}, {
  before: conflictState(() => { git(fx.ops, ['-c', 'sequence.editor=sed -i 1s/^pick/edit/', 'rebase', '-i', 'HEAD~2']); }),
  after: leaveOps,
});
scene('workingtree', 'cherry-pick-conflict-banner', async () => {}, { before: conflictState(() => { try { git(fx.ops, ['cherry-pick', 'feature/pricing']); } catch {} }), after: leaveOps });
scene('workingtree', 'revert-conflict-banner', async () => {}, {
  before: conflictState(() => { try { git(fx.ops, ['revert', '--no-edit', git(fx.ops, ['log', '--format=%H', '-1', '--grep=pricing page'])]); } catch {} }),
  after: leaveOps,
});
scene('workingtree', 'merge-ready-to-commit', async () => {}, {
  before: conflictState(() => { try { git(fx.ops, ['merge', '--no-commit', '--no-ff', 'feature/dark-mode']); } catch {} }),
  after: leaveOps,
});
scene('workingtree', 'abort-confirm', async () => { await page.locator('.repo-state-banner').getByRole('button', { name: 'Abort' }).click(); await settle(400); }, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'worktree-manager', async () => { await palette('Add worktree…'); await settle(900); }, { scroll: '[role=dialog]' });
scene('workingtree', 'worktree-remove', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-worktree-row', { hasText: 'search-v2' }).first());
  await page.locator('.sb-ctx-menu').getByText(/^Remove/).click();
  await settle(800);
}, { close: async () => { await closeOverlays(); await collapseSections(); } });
scene('workingtree', 'submodule-add', async () => { await toOps(); await palette('Add submodule…'); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'submodule-edit', async () => {
  await toOps(); await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
  await page.locator('.sb-ctx-menu').getByText(/^Edit URL/).click();
  await settle(600);
}, { close: async () => { await closeOverlays(); await collapseSections(); await toAurora(); } });
scene('workingtree', 'submodule-settings', async () => { await toOps(); await palette('Submodule settings…'); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'gitflow-init', async () => { await toOps(); await palette('GitFlow: Initialize…'); await settle(600); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'gitflow-section', async () => { await toOps(); await expandSidebar(); await page.locator('.sidebar-section[data-section=gitflow]').scrollIntoViewIfNeeded(); await settle(400); },
  { before: () => { for (const [k, v] of [['gitflow.branch.master', 'main'], ['gitflow.branch.develop', 'develop'], ['gitflow.prefix.feature', 'feature/'], ['gitflow.prefix.release', 'release/'], ['gitflow.prefix.hotfix', 'hotfix/'], ['gitflow.prefix.support', 'support/'], ['gitflow.prefix.versiontag', 'v']]) git(fx.ops, ['config', k, v]); try { git(fx.ops, ['branch', 'develop', 'main']); } catch {} },
    after: () => { try { git(fx.ops, ['config', '--remove-section', 'gitflow.branch']); git(fx.ops, ['config', '--remove-section', 'gitflow.prefix']); git(fx.ops, ['branch', '-D', 'develop']); } catch {} },
    close: async () => { await collapseSections(); await toAurora(); } });
scene('workingtree', 'gitflow-start', async () => {
  await toOps(); await expandSidebar();
  await page.locator('.flow-actions').getByRole('button', { name: /Feature/ }).click();
  await settle(600);
}, { before: () => { for (const [k, v] of [['gitflow.branch.master', 'main'], ['gitflow.branch.develop', 'develop'], ['gitflow.prefix.feature', 'feature/'], ['gitflow.prefix.release', 'release/'], ['gitflow.prefix.hotfix', 'hotfix/'], ['gitflow.prefix.support', 'support/'], ['gitflow.prefix.versiontag', 'v']]) git(fx.ops, ['config', k, v]); try { git(fx.ops, ['branch', 'develop', 'main']); } catch {} },
  after: () => { try { git(fx.ops, ['config', '--remove-section', 'gitflow.branch']); git(fx.ops, ['config', '--remove-section', 'gitflow.prefix']); git(fx.ops, ['branch', '-D', 'develop']); } catch {} },
  close: async () => { await closeOverlays(); await collapseSections(); await toAurora(); } });
scene('workingtree', 'gitflow-finish', async () => {
  await toOps();
  await palette('GitFlow: Finish current branch…');
  await settle(700);
}, { before: () => { for (const [k, v] of [['gitflow.branch.master', 'main'], ['gitflow.branch.develop', 'develop'], ['gitflow.prefix.feature', 'feature/'], ['gitflow.prefix.release', 'release/'], ['gitflow.prefix.hotfix', 'hotfix/'], ['gitflow.prefix.support', 'support/'], ['gitflow.prefix.versiontag', 'v']]) git(fx.ops, ['config', k, v]); try { git(fx.ops, ['branch', 'develop', 'main']); } catch {} git(fx.ops, ['checkout', '-q', '-b', 'feature/gf-audit']); },
  after: () => { git(fx.ops, ['checkout', '-q', '-f', 'main']); try { git(fx.ops, ['branch', '-D', 'feature/gf-audit']); git(fx.ops, ['config', '--remove-section', 'gitflow.branch']); git(fx.ops, ['config', '--remove-section', 'gitflow.prefix']); git(fx.ops, ['branch', '-D', 'develop']); } catch {} },
  close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'sparse-checkout', async () => { await toOps(); await palette('Sparse checkout…'); await settle(700); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'apply-patch', async () => {
  await openModalDirect('apply-patch', { path: slash(path.join(ROOT, 'fuzzy.patch')) });
  await settle(900);
}, { before: () => { fs.writeFileSync(path.join(ROOT, 'fuzzy.patch'), git(fx.repo, ['format-patch', '-2', '--stdout', 'feature/dark-mode'])); } });
scene('workingtree', 'diverged-checkout', async () => {
  await toOps(); await expandSidebar();
  await page.locator('.sidebar-remote-row', { hasText: 'feature/search' }).first().dblclick();
  await settle(1000);
}, {
  before: () => { git(fx.ops, ['branch', '-f', 'feature/search', 'origin/feature/search~1']); git(fx.ops, ['checkout', '-q', 'feature/search']); fs.writeFileSync(path.join(fx.ops, 'local.txt'), 'local\n'); git(fx.ops, ['add', '-A']); git(fx.ops, ['commit', '-qm', 'local only']); git(fx.ops, ['checkout', '-q', 'main']); },
  after: async () => { await leaveOps(); git(fx.ops, ['branch', '-f', 'feature/search', 'origin/feature/search']); },
  close: async () => { await closeOverlays(); await collapseSections(); },
});
scene('workingtree', 'lfs-track-prompt', async () => { await toOps(); await palette('Git LFS: Track pattern…'); await settle(600); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('workingtree', 'discard-file-confirm', async () => {
  await fileRow('index.ts', 'unstaged').hover();
  await fileRow('index.ts', 'unstaged').locator('button[aria-label^="Discard"]').click();
  await settle(400);
});
scene('workingtree', 'discard-all-confirm', async () => { await page.locator('.staging-panel').getByRole('button', { name: 'Discard all' }).click(); await settle(400); });
// Tab counts depend on the layout: one key press switches to keyboard modality (focus rings), then focus the target.
scene('workingtree', 'focus-staging', async () => { await page.keyboard.press('Tab'); await fileRow('index.ts', 'unstaged').focus(); await settle(250); });
scene('workingtree', 'focus-composer', async () => { await page.keyboard.press('Tab'); await page.locator('.composer-subject-input').focus(); await settle(250); });

// ── settings ──
// Settings nav order.
const SETTINGS_TABS = ['general', 'appearance', 'editor', 'graph', 'terminal', 'shortcuts', 'git', 'gitconfig', 'signing', 'tools', 'ssh', 'accounts', 'ai', 'agents', 'about'];
for (const tab of SETTINGS_TABS) {
  scene('settings', `tab-${tab}`, async () => { await openModalDirect('settings', tab); await settle(900); }, { scroll: '.modal-body' });
}
scene('settings', 'appearance-custom-date', async () => {
  await openModalDirect('settings', 'appearance');
  await page.locator('[aria-label="Date format"]').selectOption('custom').catch(() => {});
  await settle(400);
}, { scroll: '.modal-body', close: async () => { await page.locator('[aria-label="Date format"]').selectOption(saved.settings.date_format ?? 'relative').catch(() => {}); await closeOverlays(); } });
// Auto-fetch moved to the top of the Git tab.
scene('settings', 'general-autofetch-invalid', async () => {
  await openModalDirect('settings', 'git');
  await page.locator('#settings-autofetch').fill('10');
  await settle(400);
});
scene('settings', 'git-default-branch-invalid', async () => {
  await openModalDirect('settings', 'git');
  // The label has no `for`: reach the input through its sibling position.
  const field = page.locator('label.form-label', { hasText: 'Default base branch' }).locator('xpath=following-sibling::input[1]');
  await field.fill('bad..name');
  await settle(500);
}, { close: async () => {
  await page.locator('label.form-label', { hasText: 'Default base branch' }).locator('xpath=following-sibling::input[1]').fill(saved.settings.default_branch ?? '').catch(() => {});
  await settle(500);
  await closeOverlays();
} });
scene('settings', 'gitconfig-global-scope', async () => {
  await openModalDirect('settings', 'gitconfig');
  await page.getByRole('radio', { name: 'Global' }).first().click();
  await settle(700);
}, { scroll: '.modal-body' });
scene('settings', 'signing-gpg-generator', async () => {
  await openModalDirect('settings', 'signing');
  await page.locator('.modal-body').getByRole('button', { name: /Create a (GPG )?key|New GPG key|GPG key/ }).first().click().catch(() => {});
  await settle(500);
  await page.locator('#gk-name').scrollIntoViewIfNeeded().catch(() => {});
}, { scroll: '.modal-body' });
scene('settings', 'signing-ssh-generator', async () => {
  await openModalDirect('settings', 'signing');
  await page.locator('.modal-body').getByRole('button', { name: /SSH key/ }).first().click().catch(() => {});
  await settle(500);
  await page.locator('#sk-path').scrollIntoViewIfNeeded().catch(() => {});
}, { scroll: '.modal-body' });
scene('settings', 'accounts-not-connected', async () => {
  await mock({ cmd_get_provider_user: null, cmd_is_provider_authenticated: false, cmd_list_provider_hosts: [] });
  await openModalDirect('settings', 'accounts');
  await settle(900);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmock('cmd_get_provider_user', 'cmd_is_provider_authenticated', 'cmd_list_provider_hosts'); } });
scene('settings', 'accounts-connected', async () => {
  await mock({ cmd_get_provider_user: githubOnly(USER, null), cmd_is_provider_authenticated: githubOnly(true, false), cmd_list_provider_hosts: [{ provider: 'GitLab', host: 'git.example.com' }] });
  await openModalDirect('settings', 'accounts');
  await settle(900);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmock('cmd_get_provider_user', 'cmd_is_provider_authenticated', 'cmd_list_provider_hosts'); } });
scene('settings', 'shortcuts-filter', async () => {
  await openModalDirect('settings', 'shortcuts');
  await page.locator('[aria-label="Filter shortcuts"]').fill('push');
  await settle(400);
});
scene('settings', 'shortcuts-recording', async () => {
  await openModalDirect('settings', 'shortcuts');
  await page.locator('[aria-label="Filter shortcuts"]').fill('fetch');
  await settle(300);
  await page.locator('[aria-label^="Change shortcut for"]').first().click();
  await settle(400);
}, { close: async () => { await page.keyboard.press('Escape'); await settle(200); await closeOverlays(); } });
scene('settings', 'shortcuts-conflict', async () => {
  await openModalDirect('settings', 'shortcuts');
  await page.locator('[aria-label="Filter shortcuts"]').fill('fetch');
  await settle(300);
  await page.locator('[aria-label^="Change shortcut for"]').first().click();
  await settle(200);
  await page.keyboard.press('Control+Shift+K');
  await settle(500);
}, { close: async () => { await page.locator('.modal-body').getByRole('button', { name: 'Dismiss' }).click().catch(() => {}); await page.keyboard.press('Escape'); await settle(200); await closeOverlays(); } });
scene('settings', 'about-check-result', async () => {
  await openModalDirect('settings', 'about');
  await page.locator('.modal-body').getByRole('button', { name: /^Check for updates$/ }).click();
  await page.locator('.modal-body [role=status]').waitFor();
  await settle(500);
});
scene('settings', 'reset-all-confirm', async () => {
  await openModalDirect('settings', 'appearance');
  await page.locator('.settings-reset-btn').click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await closeOverlays(); } });
scene('settings', 'repo-settings', async () => { await palette('Repository settings…'); await settle(800); }, { scroll: '.modal-body' });
scene('settings', 'repo-settings-management', async () => {
  await palette('Repository settings…');
  await settle(800);
  await page.getByText('Hide from the repository management view').scrollIntoViewIfNeeded();
  await settle(300);
});
scene('settings', 'repo-settings-from-sidebar', async () => { await page.locator('.sidebar-repo-settings').click(); await settle(800); });
scene('settings', 'ai-provider', async () => { await mockAI(); await openModalDirect('settings', 'ai'); await settle(1000); }, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-provider-not-configured', async () => {
  await mockAI({ cmd_get_ai_settings: { provider: 'openai', model: '', base_url: null, template: null, has_key: false } });
  await openModalDirect('settings', 'ai');
  await settle(1000);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-provider-test-failed', async () => {
  await mockAI({ cmd_test_ai_connection: { __error: '401 Unauthorized: invalid API key' } });
  await openModalDirect('settings', 'ai');
  await settle(800);
  await page.locator('[role=dialog]').getByRole('button', { name: /Test connection/ }).click().catch(() => {});
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-message-styles', async () => { await mockAI(); await palette('AI: Styles and instructions…'); await settle(1000); }, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'focus-settings-nav', async () => {
  await openModalDirect('settings', 'appearance');
  // Tab counts depend on the layout: press once so focus-visible applies, then focus the active nav tab.
  await page.keyboard.press('Tab');
  await page.locator('.settings-nav [role=tab][aria-selected=true]').focus();
  await settle(250);
});
scene('settings', 'focus-settings-content', async () => { await openModalDirect('settings', 'git'); await page.locator('#settings-autofetch').focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });

// ── integrations ──
scene('integrations', 'pr-panel-no-hosted-remote', async () => { await toolbar('Pull requests').click(); await settle(1200); });
scene('integrations', 'pr-panel-not-connected', async () => {
  await mockHosting({ cmd_is_provider_authenticated: false, cmd_get_provider_user: null });
  await toolbar('Pull requests').click();
  await settle(1200);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-panel-loading', async () => {
  await mockHosting({ cmd_list_prs: { __pending: true } });
  await toolbar('Pull requests').click();
  await settle(800);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-panel-error', async () => {
  await mockHosting({ cmd_list_prs: { __error: 'GitHub API rate limit exceeded (resets in 12 minutes)' } });
  await toolbar('Pull requests').click();
  await settle(1200);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-panel-empty', async () => {
  await mockHosting({ cmd_list_prs: [] });
  await toolbar('Pull requests').click();
  await settle(1200);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-panel-list', async () => { await mockHosting(); await toolbar('Pull requests').click(); await settle(1200); }, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-panel-no-match', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(900);
  await page.locator('.pr-slideover input').first().fill('zzz-nothing');
  await settle(400);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-view-overview', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover').getByText(PR.title).first().click();
  await dialog().getByText('Preview deployment').waitFor({ timeout: 10_000 });
  await settle(900);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-view-files', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover').getByText(PR.title).first().click();
  await dialog().getByText('Preview deployment').waitFor({ timeout: 10_000 });
  await dialog().getByRole('tab', { name: /Files/ }).click();
  await settle(1200);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-view-error', async () => {
  await mockHosting({ cmd_pr_detail: { __error: 'Not Found (404): the pull request was deleted' } });
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover').getByText(PR.title).first().click();
  await settle(1500);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'pr-create-form', async () => {
  await mockHosting();
  await mockAI({ cmd_generate_pr_summary: '# Fuzzy search in every list\n\nLetters match in order.' });
  await toolbar('Pull requests').click();
  await settle(800);
  await page.locator('.pr-slideover').getByRole('button', { name: /^New/ }).first().click();
  await settle(1200);
}, { scroll: '.pr-slideover', close: async () => { await closeOverlays(); await unmockHosting(); await unmockAI(); } });
scene('integrations', 'issues', async () => { await withHostedOrigin(); await palette('Issues…'); await settle(1500); }, { close: leaveHostedOrigin });
scene('integrations', 'issue-detail', async () => {
  await withHostedOrigin();
  await palette('Issues…');
  await settle(1200);
  await page.locator('[role=dialog]').getByText('Search should tolerate typos').first().click();
  await settle(1200);
}, { scroll: '[role=dialog] .modal-body', close: leaveHostedOrigin });
scene('integrations', 'issue-new', async () => { await withHostedOrigin(); await palette('New issue…'); await settle(1500); }, { close: leaveHostedOrigin });
scene('integrations', 'issues-not-connected', async () => { await withHostedOrigin({ cmd_is_provider_authenticated: false, cmd_get_provider_user: null }); await palette('Issues…'); await settle(1200); },
  { toasts: true, close: leaveHostedOrigin });
scene('integrations', 'launchpad', async () => { await mockHosting(); await palette('Launchpad…'); await settle(1500); }, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'launchpad-no-account', async () => { await mockHosting({ cmd_is_provider_authenticated: false }); await palette('Launchpad…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'launchpad-error', async () => { await mockHosting({ cmd_launchpad: { __error: 'Bad credentials (401)' } }); await palette('Launchpad…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'ai-consent', async () => {
  await mockAI({ cmd_ai_preview: { ...AI_PREVIEW, acknowledged: false } });
  await palette('AI: Explain working changes');
  await settle(900);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-explain', async () => { await mockAI(); await palette('AI: Explain working changes'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-explain-loading', async () => { await mockAI({ cmd_ai_explain: { __pending: true } }); await palette('AI: Explain current branch'); await settle(900); }, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-explain-error', async () => { await mockAI({ cmd_ai_explain: { __error: 'The model returned 429: rate limited' } }); await palette('AI: Explain current branch'); await settle(1200); }, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-compose', async () => {
  await mockAI();
  await composeButton().click();
  await page.locator('.ai-file-path').first().waitFor({ timeout: 10_000 });
  await settle(900);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-compose-error', async () => {
  await mockAI({ cmd_ai_compose_prepare: { __error: 'Could not propose commits: the model answer was not valid JSON' } });
  await composeButton().click();
  await settle(1500);
}, { close: async () => { await closeOverlays(); await unmockAI(); } });
// The subtitle counts the draft's commits: three, as many as the proposed groups.
scene('integrations', 'ai-recompose', async () => { await mockAI({ cmd_ai_compose_prepare: { ...composeDraft(), base: sha('HEAD~3'), commits: [sha('HEAD~2'), sha('HEAD~1'), sha('HEAD')] } }); await palette('AI: Recompose unpushed commits…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'terminal', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await page.locator('.xterm-rows', { hasText: /[>$#]\s*$/m }).waitFor({ timeout: 30_000 }).catch(() => {});
  await settle(800);
}, { close: async () => { await toolbar('Terminal').click(); } });
scene('integrations', 'terminal-context-menu', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await settle(600);
  await rclick(page.locator('.terminal-body').first());
}, { close: async () => { await closeOverlays(); await toolbar('Terminal').click(); } });
/**
 * PSReadLine predicts from the user's real history: turn predictions and saving off and clear the
 * session's copy before typing. The terminal setting cannot pass -NoProfile (the shell is spawned without
 * arguments). "token" in the trailing comment makes PSReadLine's default history handler keep this line in
 * memory only, so it never reaches the user's history file. Other shells ignore the line's error.
 */
const quietPowerShell = async () => {
  await page.keyboard.type('Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None; [Microsoft.PowerShell.PSConsoleReadLine]::ClearHistory(); Clear-Host # token');
  await page.keyboard.press('Enter');
  await settle(1200);
};
scene('integrations', 'terminal-git-completion', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').click();
  await page.locator('.xterm-rows', { hasText: /[>$#]\s*$/m }).waitFor({ timeout: 30_000 }).catch(() => {});
  await quietPowerShell();
  await page.keyboard.type('git che');
  await page.locator('.terminal-complete').waitFor({ timeout: 10_000 });
  await settle(400);
  // No Escape on close: it remembers the dismissed line, so the next variant's identical 'git che' would show no popup.
}, { close: async () => { await page.keyboard.press('Control+c'); await toolbar('Terminal').click(); } });
scene('integrations', 'terminal-maximized', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await page.locator('.terminal-icon-btn[aria-label^="Maximize"]').click().catch(() => {});
  await settle(700);
}, { close: async () => { await page.locator('.terminal-icon-btn[aria-label^="Restore"]').first().click().catch(() => {}); await toolbar('Terminal').click(); } });
scene('integrations', 'terminal-no-session', async () => { await switchTo('empty'); await toolbar('Terminal').click(); await settle(800); }, { close: async () => { await toolbar('Terminal').click(); await toAurora(); } });
scene('integrations', 'agents-panel', async () => { await toolbar('Agents').click(); await page.locator('.agent-card').first().waitFor({ timeout: 10_000 }); await settle(1000); },
  { scroll: '.agents-panel', close: async () => { await closeOverlays(); } });
scene('integrations', 'agents-new-session', async () => {
  await toolbar('Agents').click();
  await page.locator('.agents-panel').getByRole('button', { name: 'New agent session' }).click();
  await page.locator('.agents-panel form.agent-new #agent-pick').waitFor({ timeout: 10_000 });
  await settle(500);
}, { scroll: '.agents-panel', close: async () => { await closeOverlays(); } });
scene('integrations', 'focus-pr-panel', async () => { await mockHosting(); await toolbar('Pull requests').click(); await settle(900); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); },
  { close: async () => { await closeOverlays(); await unmockHosting(); } });

// ── dialogs ──
scene('dialogs', 'open-repository', async () => { await page.keyboard.press('Control+o'); await settle(700); });
scene('dialogs', 'clone', async () => { await palette('Clone repository…'); await settle(800); }, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'clone-invalid-url', async () => {
  await palette('Clone repository…');
  await settle(500);
  await dialog().locator('input').first().fill('not a url');
  await settle(400);
});
scene('dialogs', 'clone-account-browser-no-account', async () => {
  await mockHosting({ cmd_is_provider_authenticated: false, cmd_get_provider_user: null });
  await palette('Clone repository…');
  await settle(1500);
  await dialog().locator('summary', { hasText: /^Browse repositories/ }).click();
  await settle(900);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('dialogs', 'init-repository', async () => { await palette('New repository…'); await settle(900); }, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'init-repository-invalid', async () => {
  await palette('New repository…');
  await settle(700);
  await dialog().getByPlaceholder('my-project').fill('bad name/..');
  await settle(400);
});
scene('dialogs', 'new-branch', async () => { await toolbar('New branch').click(); await settle(500); });
scene('dialogs', 'new-branch-invalid', async () => { await toolbar('New branch').click(); await dialog().locator('input').first().fill('feat..bad name'); await dialog().locator('input').first().blur(); await settle(400); });
scene('dialogs', 'new-branch-exists', async () => { await toolbar('New branch').click(); await dialog().locator('input').first().fill('feature/auth'); await dialog().locator('input').first().blur(); await settle(400); });
scene('dialogs', 'new-tag', async () => { await toolbar('New tag').click(); await settle(500); });
scene('dialogs', 'new-tag-annotated', async () => {
  await toolbar('New tag').click();
  await dialog().getByPlaceholder('v1.0.0', { exact: true }).fill('v1.3.0');
  const message = dialog().getByPlaceholder('Release v1.0.0');
  if (!(await message.isVisible())) await dialog().locator('input[type=checkbox]').first().check();
  await message.fill('Pricing in euros');
  await settle(400);
});
scene('dialogs', 'new-tag-invalid', async () => { await toolbar('New tag').click(); await dialog().getByPlaceholder('v1.0.0', { exact: true }).fill('v1.2.0'); await settle(400); });
scene('dialogs', 'tag-message', async () => {
  await palette('Edit tag message…');
  await page.locator('[role=dialog] input').first().fill('v1.2.0');
  await settle(300);
  await page.keyboard.press('Enter');
  await settle(900);
});
scene('dialogs', 'rename-branch', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
  await page.locator('.sb-ctx-menu').getByText(/^Rename/).click();
  await settle(400);
});
scene('dialogs', 'delete-branch-confirm', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
  await page.locator('.sb-ctx-menu').getByText(/^Delete branch…|^Delete…|^Delete$/).first().click();
  await settle(400);
});
// The row exists only for a branch with an upstream; feature/dark-mode has one but is checked out in a worktree.
scene('dialogs', 'delete-branch-and-remote-confirm', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
  await page.locator('.sb-ctx-menu').getByText('Delete branch and its remote branch…', { exact: true }).first().click();
  await settle(400);
}, {
  before: async () => { git(fx.repo, ['branch', '-q', '--set-upstream-to=origin/feature/charts', 'feature/charts']); await call('stores/repoStore.ts', 'notifyRepoChanged'); await settle(1200); },
  after: async () => { try { git(fx.repo, ['branch', '-q', '--unset-upstream', 'feature/charts']); } catch {} await call('stores/repoStore.ts', 'notifyRepoChanged'); await settle(800); },
});
scene('dialogs', 'delete-tag-confirm', async () => {
  await rclick(pill('v1.0.0'));
  await page.getByRole('menuitem', { name: /^Delete tag/ }).first().click();
  await settle(400);
});
scene('dialogs', 'drop-stash-confirm', async () => {
  await rclick(page.locator('.gr-row.stash').first());
  await page.getByRole('menuitem', { name: /^Drop/ }).first().click();
  await settle(400);
});
scene('dialogs', 'revert-confirm', async () => {
  await rclick(row('tighter spacing'));
  await page.getByRole('menuitem', { name: /^Revert commit/ }).click();
  await settle(400);
});
scene('dialogs', 'reset-hard-confirm', async () => {
  await rclick(row('run the tests'));
  await page.getByRole('menuitem', { name: /hard reset/i }).click();
  await settle(400);
});
scene('dialogs', 'drop-commit-confirm', async () => {
  await rclick(row('bump to 1.3.0-dev'));
  await page.getByRole('menuitem', { name: /^Drop/ }).click().catch(() => {});
  await settle(400);
});
scene('dialogs', 'create-branch-here-prompt', async () => {
  await rclick(row('tighter spacing'));
  await page.getByRole('menuitem', { name: /^Create branch here/ }).click();
  await settle(400);
});
// The fixture's last HEAD entry is Discard all's no-op `reset --hard HEAD`, which Undo now refuses: show the
// plan the backend writes after a local commit.
scene('dialogs', 'undo-confirm', async () => { await withUndo(UNDO_PLANS.head); await undoButton().click(); await settle(700); }, { close: () => leaveUndo() });
scene('dialogs', 'force-push-confirm', async () => { await palette('Force push…'); await settle(400); });
scene('dialogs', 'push-to', async () => { await palette('Push to…'); await settle(800); });
scene('dialogs', 'set-upstream', async () => { await palette('Set upstream of current branch…'); await settle(800); });
scene('dialogs', 'add-remote', async () => { await palette('Add remote…'); await settle(600); });
scene('dialogs', 'add-remote-invalid', async () => {
  await palette('Add remote…');
  await settle(400);
  await page.locator('#remote-name').fill('origin');
  await page.locator('#remote-url').fill('ext::sh -c touch% /tmp/pwned');
  await settle(400);
});
scene('dialogs', 'edit-remote', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-remote-group').first());
  await page.locator('.sb-ctx-menu').getByText(/^Edit remote/).click();
  await settle(600);
}, { close: async () => { await closeOverlays(); await collapseSections(); } });
scene('dialogs', 'remove-remote-confirm', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-remote-group').first());
  await page.locator('.sb-ctx-menu').getByText(/^Remove remote/).click();
  await settle(400);
}, { close: async () => { await closeOverlays(); await collapseSections(); } });
scene('dialogs', 'fork', async () => {
  await mockHosting();
  await openModalDirect('fork', { remoteUrl: GH_REMOTE, existing: ['origin'] });
  await settle(900);
}, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('dialogs', 'credential-username-password', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-1', notice: false, kind: 'credentials', host: 'github.com', url: GH_REMOTE, username: '', rejected: false, can_remember: true });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-1'); } });
scene('dialogs', 'credential-rejected', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-2', notice: false, kind: 'credentials', host: 'github.com', url: GH_REMOTE, username: 'alex-rivera', rejected: true, can_remember: true });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-2'); } });
scene('dialogs', 'credential-ssh-passphrase', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-3', notice: false, kind: 'passphrase', key_path: 'C:/Users/alex/.ssh/id_ed25519', rejected: false });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-3'); } });
scene('dialogs', 'credential-unknown-host', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-4', notice: false, kind: 'unknown_host_key', host: 'git.example.com', port: 22, key_type: 'ssh-ed25519', fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU', other_key_types: ['ecdsa-sha2-nistp256', 'ssh-rsa'] });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-4'); } });
scene('dialogs', 'credential-changed-host', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-5', notice: false, kind: 'changed_host_key', host: 'git.example.com', port: 22, key_type: 'ssh-ed25519', fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU', known_fingerprint: 'SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM', known_hosts_path: 'C:/Users/alex/.ssh/known_hosts', fix_command: 'ssh-keygen -R git.example.com' });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-5'); } });
scene('dialogs', 'credential-certificate', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-6', notice: false, kind: 'certificate', host: 'git.corp.local', fingerprint: 'SHA256:9F:86:D0:81:88:4C:7D:65:9A:2F:EA:A0:C5:5A:D0:15:A3:BF:4F:1B:2B:0B:82:2C:D1:5D:6C:15:B0:F0:0A:08', subject: 'CN=git.corp.local', issuer: 'CN=Corp Internal CA' });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-6'); } });
// dialogs/38 "credential-notice" is gone (a notice nobody can answer, art-dialogs-134): its number stays taken so later scenes keep theirs.
counters.dialogs = (counters.dialogs ?? 0) + 1;
// Same confirm as stores/repoStore.ts trustAndRetry (not exported), for a folder outside WSL.
scene('dialogs', 'trust-repository-confirm', async () => {
  await page.evaluate(async (url) => { (await window.__appImport(url)).confirm({
    title: 'Trust this repository?',
    message: 'This folder belongs to another user, so Git refuses to open it until you trust it. Trusting adds this folder to safe.directory in your global Git config.\nOnly trust repositories whose content you trust: their configuration can run commands.',
    detail: 'D:/shared/aurora',
    confirmLabel: 'Trust and open',
    warn: true,
  }); }, appModule('components/ConfirmDialog.tsx'));
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); } });
scene('dialogs', 'focus-dialog-new-branch', async () => { await toolbar('New branch').click(); await settle(300); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });
scene('dialogs', 'focus-confirm', async () => { await withUndo(UNDO_PLANS.head); await undoButton().click(); await settle(500); await page.keyboard.press('Tab'); await settle(250); }, { close: () => leaveUndo() });

// ── extra states ──
// Worktree tabs of one repository are grouped by default; hovering the first tab of the group reveals its label.
scene('shell', 'tab-group-worktrees', async () => {
  await hideOwnerTabs();
  await page.locator('.repo-tab.grouped.group-start').first().waitFor({ timeout: 10_000 });
  await page.locator('.repo-tab.grouped.group-start').first().hover();
  await settle(500);
}, {
  keepPointer: true,
  before: async () => {
    repoIds.wt = (await invoke('cmd_register_repo', { path: slash(path.join(ROOT, 'aurora-search-v2')) })).id;
    await reloadApp();
    await switchTo('aurora');
  },
  after: async () => { await invoke('cmd_close_repo', { repoId: repoIds.wt }).catch(() => {}); delete repoIds.wt; await reloadApp(); await switchTo('aurora'); },
});
scene('workingtree', 'conflict-prediction', async () => { await page.locator('.sb-predict').click(); await settle(500); }, {
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', 'feature/pricing']); await toOps(); await refresh(); await settle(2500); },
  after: leaveOps,
});
scene('workingtree', 'file-editor-dirty', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'file', { edit: true });
  await settle(1200);
  await page.locator('.fv-editor-host .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n// audit edit\n');
  await settle(400);
}, { close: async () => {
  await page.getByRole('button', { name: 'Close editor' }).click().catch(() => {});
  await settle(300);
  await page.locator('.confirm-ok').click().catch(() => {});
  await clearSelection();
} });
scene('workingtree', 'file-editor-discard-confirm', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'file', { edit: true });
  await settle(1200);
  await page.locator('.fv-editor-host .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n// audit edit\n');
  await page.getByRole('button', { name: 'Close editor' }).click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-ok').click().catch(() => {}); await settle(300); await clearSelection(); } });
scene('dialogs', 'reword-prompt', async () => {
  await rclick(row('bump to 1.3.0-dev'));
  await page.getByRole('menuitem', { name: /^Reword/ }).click();
  await settle(600);
});
scene('dialogs', 'rewrite-published-confirm', async () => {
  await rclick(row('tighter spacing'));
  await page.getByRole('menuitem', { name: /^Reword/ }).click();
  await settle(600);
});
// The confirm follows the backend's missing-upstream refusal: answer the first push with it (nothing is pushed).
scene('dialogs', 'publish-branch-confirm', async () => {
  await mock({ cmd_push: { __error: "'audit/publish' has no upstream branch" } });
  await toolbar('Push').click();
  await page.locator('.confirm-ok', { hasText: 'Publish branch' }).waitFor({ timeout: 8000 });
  await settle(400);
  if (await page.locator('.toolbar-cancel-btn').count()) throw new Error('the toolbar shows a running push while the publish question is open');
}, {
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', '-b', 'audit/publish']); await toOps(); await refresh(); await settle(800); },
  close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await unmock('cmd_push'); await closeOverlays(); },
  after: async () => { await leaveOps(); try { git(fx.ops, ['branch', '-D', 'audit/publish']); } catch {} },
});
scene('dialogs', 'delete-workspace-confirm', async () => {
  await mock({ cmd_list_workspaces: WORKSPACES() });
  await call('stores/repoLibrary.ts', 'loadWorkspaces');
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(800);
  await page.locator('.rm-ws-card').first().locator('.rm-ws-more').click(); await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });

// ── more coverage ──
// Pickers, confirmations, prompts, menus and in-progress or failed states the sections above do
// not reach. Scenes are appended here, grouped by area, so the numbers (and the screenshots)
// of the earlier scenes do not shift.
const sbItem = (re) => page.locator('.sb-ctx-menu').getByText(re).first();
const menuItem = (re) => page.getByRole('menuitem', { name: re }).first();
/** Opens a submenu row of the open context menu (Ignore, Track with Git LFS). */
const openSubmenu = async (name) => { await page.getByRole('menuitem', { name, exact: true }).first().click(); await settle(300); };
// The label switches between "Compose commits" and "Compose" with the panel width: select by title.
const composeButton = () => page.locator('.ai-working-bar button:is([title^="Split the working changes"], [data-tip^="Split the working changes"])');
// A plain click on a branch row drops the sidebar's Ctrl / Shift multi-selection (it is local to the component).
// The first Ctrl+click seeds the selection with the previous anchor, so anchor on a plain click first.
const selectTwoBranches = async () => {
  await sbRow('sidebar-branch-row', 'feature/auth').click();
  await sbRow('sidebar-branch-row', 'feature/charts').click({ modifiers: ['Control'] });
};
const clearBranchMulti = async () => {
  await closeOverlays();
  await sbRow('sidebar-branch-row', 'feature/pricing').click().catch(() => {});
  await clearSelection();
};
const clearToasts = () => page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())).catch(() => {});
const stagingView = (mode) => page.locator('.staging-panel').getByRole('button', { name: mode, exact: true }).first().click();
const leaveSidebar = async () => { await closeOverlays(); await collapseSections(); };
const leaveOpsSidebar = async () => { await closeOverlays(); await collapseSections(); await toAurora(); await closeOverlays(); };

// shell: palette pickers and their disabled / empty rows
for (const [name, title] of [
  ['open-repo', 'Switch repository…'],
  ['view-file', 'View file at HEAD…'],
  ['blame', 'Blame file…'],
  ['fast-forward-branch', 'Fast-forward branch…'],
  ['delete-branch', 'Delete branch…'],
  ['checkout-remote', 'Check out remote branch…'],
  ['push-tag', 'Push tag…'],
  ['delete-remote-tag', 'Delete remote tag…'],
  ['edit-remote', 'Edit remote…'],
  ['fork-remote', 'Fork repository…'],
]) {
  // Fork needs a hosted remote: the demo repository's own origin is a local folder.
  if (name === 'fork-remote') scene('shell', `command-palette-picker-${name}`, async () => { await withHostedOrigin(); await palette(title); }, { close: leaveHostedOrigin });
  else scene('shell', `command-palette-picker-${name}`, async () => { await palette(title); });
}
scene('shell', 'command-palette-picker-lfs-untrack', async () => { await toOps(); await palette('Git LFS: Untrack pattern…'); await page.getByText('Loading…').first().waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {}); await settle(300); }, { close: async () => { await closeOverlays(); await toAurora(); } });
scene('shell', 'command-palette-picker-no-match', async () => {
  await palette('Check out branch…');
  await page.locator('[role=dialog] input').first().fill('zzz-nothing');
  await settle(400);
});
scene('shell', 'toolbar-fetch-in-progress', async () => {
  await mock({ cmd_fetch: { __pending: true } });
  await toolbar('Fetch').click();
  await settle(700);
}, { close: async () => { await unmock('cmd_fetch'); await reloadApp(); } });
scene('shell', 'toast-fetch-failed', async () => {
  await mock({ cmd_fetch: { __error: "fatal: unable to access 'https://github.com/aurora-dev/aurora.git/': Could not resolve host: github.com" } });
  await toolbar('Fetch').click();
  await settle(900);
}, { toasts: true, close: async () => { await unmock('cmd_fetch'); await clearToasts(); } });
scene('shell', 'toast-push-rejected', async () => {
  await mock({ cmd_push: { __error: "! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'origin'" } });
  await toolbar('Push').click();
  await settle(900);
}, { toasts: true, close: async () => { await unmock('cmd_push'); await clearToasts(); } });
scene('shell', 'repo-management-fetch-all', async () => {
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(1200);
  await page.locator('.rm-section-bulk').getByRole('button', { name: 'Fetch all' }).first().click();
  await settle(2500);
}, { scroll: '.rm-view', close: async () => {
  await page.locator('.rm-bulk').getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
  await call('stores/repoLibrary.ts', 'setManagementOpen', false);
} });
scene('shell', 'workspace-editor-edit', async () => {
  await mock({ cmd_list_workspaces: WORKSPACES() });
  await call('stores/repoLibrary.ts', 'loadWorkspaces');
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(800);
  await page.locator('.rm-ws-card').first().locator('.rm-ws-more').click(); await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await settle(700);
}, { close: async () => { await closeOverlays(); await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'sidebar-tags-hidden', async () => {
  await expandSidebar();
  await page.locator('.sidebar-section[data-section=tags] button[aria-label="Hide tags"]').click();
  await settle(400);
}, { close: async () => { await page.locator('.sidebar-section[data-section=tags] button[aria-label="Show tags"]').click().catch(() => {}); await collapseSections(); } });
scene('shell', 'activity-panel-all-repositories', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await settle(400);
  await page.locator('.activity-scope').selectOption('all');
  await settle(400);
}, { close: async () => { await page.locator('.activity-scope').selectOption('repo').catch(() => {}); await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });

// graph: file views, history actions, a locked worktree
const opsFile = (file) => async () => {
  await toOps();
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.ops, file, 'file', { rev: 'HEAD' });
  await settle(1200);
};
const leaveOpsFile = async () => { await closeAll(); await toAurora(); };
scene('graph', 'file-view-binary', opsFile('assets/data.bin'), { close: leaveOpsFile });
scene('graph', 'file-view-image', opsFile('assets/logo.png'), { close: leaveOpsFile });
scene('graph', 'file-view-large', opsFile('data/generated.json'), { scroll: '.fv-file', maxPages: 2, close: leaveOpsFile });
scene('graph', 'file-view-missing-path', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/does-not-exist.ts', 'file', { rev: 'HEAD' });
  await settle(1000);
}, { close: closeAll });
const openHistory = async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/pricing.ts', 'history');
  await settle(1200);
  await page.locator('.fv-commit').first().click();
  await settle(700);
};
scene('graph', 'file-history-restore-this-version', async () => {
  await openHistory();
  await toolbarAction({ name: 'Restore this version', exact: true }, 'Restore this version');
  await settle(700);
}, { close: closeAll });
scene('graph', 'file-history-view-file-at-commit', async () => {
  await openHistory();
  await toolbarAction({ name: 'View file', exact: true }, 'View file');
  await settle(1000);
}, { close: closeAll });
scene('graph', 'file-history-blame-here', async () => {
  await openHistory();
  await toolbarAction({ name: 'Blame at this commit', exact: true }, 'Blame at this commit');
  await settle(1200);
}, { close: closeAll });
scene('graph', 'diff-toolbar-more-menu', async () => {
  await selectCommit('euro prices');
  const more = page.locator('.dv-toolbar').getByRole('button', { name: 'More actions' });
  if (await more.isVisible().catch(() => false)) await more.click();
  await settle(300);
}, { close: closeAll });
scene('graph', 'sidebar-menu-worktree-locked', withSections(async () => { await rclick(page.locator('.sidebar-worktree-row', { hasText: 'search-v2' }).first()); }), {
  before: async () => { git(fx.repo, ['worktree', 'lock', '--reason', 'on the USB drive', slash(path.join(ROOT, 'aurora-search-v2'))]); await refresh(); await settle(1500); },
  after: async () => { try { git(fx.repo, ['worktree', 'unlock', slash(path.join(ROOT, 'aurora-search-v2'))]); } catch {} await refresh(); await settle(800); },
  close: collapseSections,
});

// workingtree: staging prompts and confirmations, diff discards, merge and worktree dialogs, conflict flows
scene('workingtree', 'staging-folder-discard-confirm', async () => {
  await stagingView('Tree');
  await settle(300);
  await rclick(page.locator('.staging-panel .wt-folder-row').first());
  await menuItem(/^Discard folder/).click();
  await settle(400);
}, { close: async () => { await closeOverlays(); await stagingView('List'); } });
scene('workingtree', 'staging-folder-stash-prompt', async () => {
  await stagingView('Tree');
  await settle(300);
  await rclick(page.locator('.staging-panel .wt-folder-row').first());
  await menuItem(/^Stash folder/).click();
  await settle(500);
}, { close: async () => { await closeOverlays(); await stagingView('List'); } });
scene('workingtree', 'staging-folder-ignore-untrack-confirm', async () => {
  await stagingView('Tree');
  await settle(300);
  await rclick(page.locator('.staging-panel .wt-folder-row').first());
  await openSubmenu('Ignore');
  await menuItem(/^Ignore and stop tracking this folder/).click();
  await settle(500);
}, { close: async () => { await closeOverlays(); await stagingView('List'); } });
scene('workingtree', 'file-ignore-untrack-confirm', async () => {
  await rclick(fileRow('index.ts', 'unstaged'));
  await openSubmenu('Ignore');
  await menuItem(/^Ignore and stop tracking This file/).click();
  await settle(500);
});
scene('workingtree', 'file-stash-prompt', async () => {
  await rclick(fileRow('index.ts', 'unstaged'));
  await menuItem(/^Stash this file/).click();
  await settle(500);
});
scene('workingtree', 'file-rename-prompt', async () => {
  await rclick(fileRow('index.ts', 'unstaged'));
  await menuItem(/^Rename or move/).click();
  await settle(500);
});
scene('workingtree', 'file-delete-confirm', async () => {
  await rclick(fileRow('index.ts', 'unstaged'));
  await menuItem(/^Move to trash/).click();
  await settle(500);
});
scene('workingtree', 'new-file-prompt', async () => {
  await page.locator('.staging-panel').getByRole('button', { name: 'New file' }).click();
  await settle(500);
});
scene('workingtree', 'discard-untracked-confirm', async () => {
  await fileRow('fuzzy.test.ts', 'unstaged').hover();
  await fileRow('fuzzy.test.ts', 'unstaged').locator('button[aria-label^="Discard"]').click();
  await settle(400);
});
scene('workingtree', 'discard-staged-confirm', async () => {
  await rclick(fileRow('README.md', 'staged'));
  await menuItem(/^Discard all changes/).click();
  await settle(400);
});
scene('workingtree', 'workdir-diff-discard-lines-confirm', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(900);
  const added = page.locator('.dv-row.add.selectable');
  const n = await added.count();
  await added.nth(Math.max(0, n - 6)).click();
  await added.nth(Math.max(0, n - 2)).click({ modifiers: ['Shift'] });
  await settle(300);
  // At the minimum width the button is clipped by the toolbar (app finding WA2): click it through the DOM.
  await page.locator('.dv-toolbar .diff-tool-btn.wt-danger', { hasText: /^Discard \d+ lines?/ }).dispatchEvent('click');
  await settle(400);
}, { close: async () => { await closeOverlays(); await clearSelection(); } });
scene('workingtree', 'workdir-diff-discard-hunk-confirm', async () => {
  await fileRow('index.ts', 'unstaged').click();
  await settle(900);
  await page.locator('.dv-hunk-header').first().hover();
  await page.getByRole('button', { name: 'Discard hunk' }).first().click({ force: true });
  await settle(400);
}, { close: async () => { await closeOverlays(); await clearSelection(); } });
scene('workingtree', 'workdir-diff-delete-untracked-confirm', async () => {
  await fileRow('fuzzy.test.ts', 'unstaged').click();
  await settle(900);
  await toolbarAction({ name: 'Delete from disk…', exact: true }, 'Delete from disk…');
  await settle(400);
}, { close: async () => { await closeOverlays(); await clearSelection(); } });
scene('workingtree', 'workdir-diff-staged-discard-confirm', async () => {
  await fileRow('README.md', 'staged').click();
  await settle(900);
  await page.locator('.dv-toolbar').getByRole('button', { name: 'Discard', exact: true }).click();
  await settle(400);
}, { close: async () => { await closeOverlays(); await clearSelection(); } });
scene('workingtree', 'composer-ai-error', async () => {
  await mockAI({ cmd_generate_commit_message: { __error: 'The model returned 429: rate limited' }, cmd_ai_commit_message: { __error: 'The model returned 429: rate limited' } });
  await page.locator('.composer-ai-btn').click();
  await settle(1200);
}, { toasts: true, close: async () => { await unmockAI(); await unmock('cmd_ai_commit_message'); await clearToasts(); await resetComposer(); } });
scene('workingtree', 'merge-dialog-squash', async () => { await palette('Squash merge branch into current…'); await settle(700); });
scene('workingtree', 'merge-dialog-nothing-to-merge', async () => {
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('feature/auth').catch(() => {});
  await settle(1500);
});
const openWorktreeForm = async () => {
  await palette('Add worktree…');
  await settle(700);
  if (!(await dialog().locator('.conflict-chip', { hasText: 'New branch' }).isVisible().catch(() => false))) {
    await dialog().getByRole('button', { name: 'New worktree' }).click();
  }
  await settle(300);
};
scene('workingtree', 'worktree-manager-new-branch-form', async () => { await openWorktreeForm(); });
scene('workingtree', 'worktree-manager-existing-branch-form', async () => {
  await openWorktreeForm();
  await dialog().locator('.conflict-chip', { hasText: 'Existing branch' }).click();
  await settle(300);
});
scene('workingtree', 'worktree-manager-detached-form', async () => {
  await openWorktreeForm();
  await dialog().locator('.conflict-chip', { hasText: 'Detached commit' }).click();
  await settle(300);
});
scene('workingtree', 'worktree-create-from-commit', async () => {
  await rclick(row('tighter spacing'));
  await menuItem(/^Create worktree here/).click();
  await settle(800);
}, { close: closeAll });
scene('workingtree', 'worktree-lock-prompt', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-worktree-row', { hasText: 'search-v2' }).first());
  await sbItem(/^Lock…/).click();
  await settle(500);
}, { close: leaveSidebar });
scene('workingtree', 'conflict-bulk-ours-confirm', async () => {
  await page.locator('.staging-panel').getByRole('button', { name: 'Select all' }).click();
  await settle(300);
  await page.locator('.staging-panel').getByRole('button', { name: 'Take current', exact: true }).click();
  await settle(500);
}, { before: conflictState(mergeConflict), after: leaveOps, close: async () => { await closeOverlays(); await page.locator('.staging-panel').getByRole('button', { name: 'Clear' }).click().catch(() => {}); } });
scene('workingtree', 'conflict-resolver-both', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('Both');
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-resolver-edit', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('Edit');
  await settle(1200);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-resolver-markers-remain-confirm', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await settle(900);
  await page.getByRole('button', { name: 'Keep file as is', exact: true }).click();
  await settle(500);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-resolver-all-resolved', async () => {
  // Resolving the file ends the conflict: rebuild it for every variant, not once in `before`.
  await conflictState(mergeConflict)();
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await pickResolution('Current');
  await page.locator('.conflict-resolve-btn', { hasText: 'Mark resolved' }).click();
  // The resolver closes and the composer takes the commit, focused and prefilled with Git's message.
  await page.locator('.conflict-resolver').waitFor({ state: 'detached', timeout: 15_000 });
  await page.waitForFunction(() => document.activeElement?.matches('.composer-subject-input') && !!document.activeElement.value, null, { timeout: 15_000 });
  await settle(600);
}, { after: leaveOps });
scene('workingtree', 'conflict-resolver-abort-confirm', async () => {
  await toolbar('Resolve').click();
  await settle(900);
  await dialog().getByRole('button', { name: /^Abort merge/ }).click();
  await settle(400);
}, { before: conflictState(mergeConflict), after: leaveOps });
const rebaseConflict = () => { git(fx.ops, ['checkout', '-q', 'feature/pricing']); try { git(fx.ops, ['rebase', 'main']); } catch {} };
scene('workingtree', 'conflict-resolver-rebase', async () => { await toolbar('Resolve').click(); await settle(1200); }, { before: conflictState(rebaseConflict), after: leaveOps });
scene('workingtree', 'rebase-skip-commit-confirm', async () => {
  await page.locator('.repo-state-banner').getByRole('button', { name: 'Skip commit' }).click();
  await settle(400);
}, { before: conflictState(rebaseConflict), after: leaveOps });
scene('workingtree', 'revert-abort-confirm', async () => { await page.locator('.repo-state-banner').getByRole('button', { name: /^Abort/ }).click(); await settle(400); }, {
  before: conflictState(() => { try { git(fx.ops, ['revert', '--no-edit', git(fx.ops, ['log', '--format=%H', '-1', '--grep=pricing page'])]); } catch {} }),
  after: leaveOps,
});

// settings: account forms, Git profiles, key binding reset
/** The field error is the subject of the invalid-form scenes: centre it, whatever the panel height. */
const scrollFormError = async () => { await page.evaluate(() => document.querySelector('.modal-body .form-error')?.scrollIntoView({ block: 'center' })).catch(() => {}); await settle(400); };
const notConnected = { cmd_get_provider_user: null, cmd_is_provider_authenticated: false, cmd_list_provider_hosts: [] };
const unmockAccounts = (...extra) => unmock('cmd_get_provider_user', 'cmd_is_provider_authenticated', 'cmd_list_provider_hosts', ...extra);
scene('settings', 'accounts-token-rejected', async () => {
  await mock({ ...notConnected, cmd_set_provider_token: { __error: '401 Unauthorized: the token was rejected by GitHub' } });
  await openModalDirect('settings', 'accounts');
  await settle(700);
  await page.getByPlaceholder('Paste a personal access token…').first().fill('ghp_invalidtoken');
  await page.locator('.modal-body').getByRole('button', { name: 'Connect', exact: true }).first().click();
  await settle(800);
}, { close: async () => { await closeOverlays(); await unmockAccounts('cmd_set_provider_token'); } });
scene('settings', 'accounts-self-hosted-insecure-url', async () => {
  await mock(notConnected);
  await openModalDirect('settings', 'accounts');
  await settle(700);
  await page.getByLabel('Server address').fill('http://git.example.com');
  await page.getByLabel('Personal access token').fill('glpat-example');
  await page.getByLabel('Server address').scrollIntoViewIfNeeded();
  await scrollFormError();
}, { close: async () => { await closeOverlays(); await unmockAccounts(); } });
const PROFILES = [
  { id: 'p1', name: 'Alex Rivera', email: 'alex@aurora.dev', sign_with_gpg: false, gpg_key_id: null },
  { id: 'p2', name: 'Alex Rivera (work)', email: 'alex.rivera@corp.example', sign_with_gpg: true, gpg_key_id: '3AA5C34371567BD2' },
];
const openProfiles = async () => {
  await mock({ ...notConnected, cmd_get_profiles: PROFILES });
  await openModalDirect('settings', 'accounts');
  await settle(900);
  await page.getByText('Git profiles').first().scrollIntoViewIfNeeded();
  await settle(300);
};
const leaveProfiles = async () => { await closeOverlays(); await unmockAccounts('cmd_get_profiles'); };
scene('settings', 'accounts-git-profiles', openProfiles, { close: leaveProfiles });
scene('settings', 'accounts-git-profile-editor-invalid', async () => {
  await openProfiles();
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  await page.locator('#profile-name').fill('Alex Rivera');
  await page.locator('#profile-email').fill('not-an-email');
  await page.locator('.gp-editor').getByLabel('Sign commits', { exact: true }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await scrollFormError();
}, { close: leaveProfiles });
scene('settings', 'accounts-git-profile-delete-confirm', async () => {
  await openProfiles();
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
  await settle(400);
}, { close: leaveProfiles });
scene('settings', 'shortcuts-reset-all-confirm', async () => {
  await openModalDirect('settings', 'shortcuts');
  await page.locator('[aria-label="Filter shortcuts"]').fill('fetch');
  await settle(300);
  await page.locator('[aria-label^="Change shortcut for"]').first().click();
  await page.keyboard.press('Control+Alt+9');
  await settle(400);
  await page.locator('.modal-body').getByRole('button', { name: 'Reset shortcuts…', exact: true }).click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-ok').click().catch(() => {}); await settle(300); await closeOverlays(); } });

// integrations: pull request actions and filters, issues, Launchpad, AI loading, terminal and agents
const openPr = async (title = PR.title) => {
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover').getByText(title).first().click();
  await dialog().getByText('Preview deployment').waitFor({ timeout: 10_000 });
  await settle(700);
};
const leaveHosting = async () => { await closeOverlays(); await unmockHosting(); };
scene('integrations', 'pr-view-merge-confirm', async () => {
  await mockHosting();
  await openPr();
  await dialog().getByRole('button', { name: 'Merge', exact: true }).click();
  await settle(400);
}, { close: leaveHosting });
scene('integrations', 'pr-view-close-confirm', async () => {
  await mockHosting();
  await openPr();
  await dialog().getByRole('button', { name: /^Close pull request/ }).first().click();
  await settle(400);
}, { close: leaveHosting });
scene('integrations', 'pr-view-review-comment', async () => {
  await mockHosting();
  await openPr();
  await dialog().locator('textarea[placeholder^="Review comment"]').fill('The fuzzy matcher looks good. Can you add a test for an empty query?');
  await settle(400);
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-view-draft', async () => {
  await mockHosting({ cmd_pr_detail: { ...PR_DETAIL, pr: PRS[2], reviewers: [], checks_state: 'Pending' } });
  await openPr('Annual discount');
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-view-merged', async () => {
  await mockHosting({ cmd_pr_detail: { ...PR_DETAIL, pr: PRS[3], checks_state: 'Success', mergeable: null } });
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover select[aria-label=State]').selectOption('all');
  await settle(600);
  await page.locator('.pr-slideover').getByText('Charts: tooltips').first().click();
  await dialog().getByText('Preview deployment').waitFor({ timeout: 10_000 });
  await settle(700);
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-view-not-mergeable', async () => {
  await mockHosting({ cmd_pr_detail: { ...PR_DETAIL, mergeable: false, has_conflicts: true } });
  await openPr();
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-panel-review-requested', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(1200);
  await page.locator('.pr-slideover').getByRole('button', { name: 'Review requested', exact: true }).click();
  await settle(500);
}, { close: leaveHosting });
scene('integrations', 'pr-panel-merged-filter', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(900);
  await page.locator('.pr-slideover select[aria-label=State]').selectOption('merged');
  await settle(900);
}, { close: leaveHosting });
scene('integrations', 'pr-create-form-same-branch', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(800);
  await page.locator('.pr-slideover').getByRole('button', { name: /^New/ }).first().click();
  await settle(900);
  await page.locator('.pr-slideover input.mono').first().fill('main');
  await settle(400);
}, { scroll: '.pr-slideover', close: leaveHosting });
scene('integrations', 'pr-create-form-ai-summary', async () => {
  await mockHosting();
  await mockAI({ cmd_generate_pr_summary: '# Fuzzy search in every list\n\nLetters of the query match in order, so "dbd" finds "dashboard".\n\n- fuzzy matching on by default\n- a bigger default limit' });
  await toolbar('Pull requests').click();
  await settle(800);
  await page.locator('.pr-slideover').getByRole('button', { name: /^New/ }).first().click();
  await settle(900);
  await page.getByPlaceholder('Short summary of the change').fill('Fuzzy search in every list');
  await page.locator('.pr-generate-btn').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.pr-slideover textarea')].some(t => t.value.includes('Letters of the query')), null, { timeout: 8000 });
  await settle(600);
}, { scroll: '.pr-slideover', close: async () => { await leaveHosting(); await unmockAI(); } });
scene('integrations', 'issues-no-match', async () => {
  await withHostedOrigin();
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover .pr-header-nav', { hasText: /^Issues$/ }).click();
  await page.getByLabel('Search issues').waitFor();
  await settle(800);
  await page.getByLabel('Search issues').fill('zzz-nothing');
  await settle(500);
}, { close: leaveHostedOrigin });
scene('integrations', 'issues-empty', async () => { await withHostedOrigin({ cmd_list_issues: { issues: [], has_more: false, page: 1 } }); await palette('Issues…'); await settle(1200); }, { close: leaveHostedOrigin });
scene('integrations', 'issues-error', async () => {
  await withHostedOrigin({ cmd_list_issues: { __error: 'GitHub API rate limit exceeded (resets in 12 minutes)' } });
  await palette('Issues…');
  await settle(1200);
}, { close: leaveHostedOrigin });
scene('integrations', 'issues-closed-filter', async () => {
  await withHostedOrigin();
  await palette('Issues…');
  await settle(1200);
  await page.getByLabel('State', { exact: true }).selectOption('closed');
  await settle(800);
}, { close: leaveHostedOrigin });
scene('integrations', 'issue-create-branch', async () => {
  await withHostedOrigin();
  await palette('Issues…');
  await settle(1200);
  await dialog().getByText('Search should tolerate typos').first().click();
  await settle(900);
  await dialog().getByRole('button', { name: 'Create branch…' }).click();
  await settle(500);
}, { scroll: '[role=dialog] .modal-body', close: leaveHostedOrigin });
scene('integrations', 'launchpad-issues', async () => {
  await mockHosting();
  await palette('Launchpad…');
  await settle(1200);
  await dialog().getByRole('button', { name: /^Issues \(/ }).click();
  await settle(500);
}, { close: leaveHosting });
scene('integrations', 'launchpad-no-match', async () => {
  await mockHosting();
  await palette('Launchpad…');
  await settle(1200);
  await dialog().getByLabel('Filter', { exact: true }).fill('zzz-nothing');
  await settle(500);
}, { close: leaveHosting });
scene('integrations', 'ai-explain-commit', async () => {
  await mockAI();
  await rclick(row('tighter spacing'));
  await openSubmenu('AI');
  await menuItem(/^Explain with AI/).click();
  await settle(1500);
}, { close: async () => { await closeOverlays(); await unmockAI(); await clearSelection(); } });
scene('integrations', 'ai-compose-loading', async () => {
  await mockAI({ cmd_ai_compose_prepare: { __pending: true } });
  await composeButton().click();
  await settle(900);
}, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'terminal-two-sessions', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await settle(600);
  await page.locator('button[aria-label="New terminal session"]').click();
  await page.locator('.terminal-tab').nth(1).waitFor({ timeout: 15_000 });
  await settle(1500);
}, { close: async () => { await page.locator('.terminal-tab-close').last().click().catch(() => {}); await settle(300); await toolbar('Terminal').click(); } });
scene('integrations', 'terminal-minimized', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await settle(600);
  await page.locator('.terminal-icon-btn[aria-label="Minimize terminal"]').click();
  await settle(600);
}, { close: async () => { await page.locator('.terminal-icon-btn[aria-label="Restore terminal"]').click().catch(() => {}); await toolbar('Terminal').click(); } });
scene('integrations', 'terminal-kill-confirm', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await settle(800);
  await rclick(page.locator('.terminal-body').first());
  await menuItem(/^Kill process/).click();
  await settle(400);
}, { close: async () => { await closeOverlays(); await toolbar('Terminal').click(); } });
scene('integrations', 'agents-panel-error', async () => {
  await mock({ cmd_agent_worktree_cards: { __error: 'Could not list the worktrees: the repository is locked by another process' } });
  await toolbar('Agents').click();
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmock('cmd_agent_worktree_cards'); } });
scene('integrations', 'agents-new-session-custom-command', async () => {
  await toolbar('Agents').click();
  await page.locator('.agents-panel').getByRole('button', { name: 'New agent session' }).click();
  await settle(700);
  await page.locator('#agent-pick').selectOption({ label: 'Custom command' });
  await page.getByLabel('Custom command').fill('aider');
  await settle(400);
}, { scroll: '.agents-panel', close: async () => { await closeOverlays(); } });

// dialogs: pickers' follow-ups, prompts and confirmations of menus, open and clone states
scene('dialogs', 'create-tag-here-prompt', async () => { await rclick(row('tighter spacing')); await menuItem(/^Create tag here/).click(); await settle(400); });
scene('dialogs', 'soft-reset-confirm', async () => { await rclick(row('run the tests')); await menuItem(/^Soft reset/).click(); await settle(400); });
scene('dialogs', 'revert-commits-confirm', async () => {
  await row('tighter spacing').click();
  await row('run the tests').click({ modifiers: ['Control'] });
  await settle(400);
  await rclick(row('run the tests'));
  await menuItem(/^Revert 2 commits/).click();
  await settle(400);
}, { close: closeAll });
scene('dialogs', 'merge-branch-confirm', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/pricing'));
  await sbItem(/^Merge feature\/pricing into/).click();
  await settle(900);
});
scene('dialogs', 'rebase-branch-confirm', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/pricing'));
  await sbItem(/^Rebase main onto feature\/pricing/).click();
  await settle(900);
});
scene('dialogs', 'delete-remote-branch-confirm', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-remote-row', { hasText: 'feature/dark-mode' }).first());
  await sbItem(/^Delete feature\/dark-mode on/).click();
  await settle(400);
}, { close: leaveSidebar });
scene('dialogs', 'delete-branches-multi-confirm', async () => {
  await expandSidebar();
  await selectTwoBranches();
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
  await sbItem(/^Delete 2 branches…/).click();
  await settle(500);
}, { close: async () => { await clearBranchMulti(); await collapseSections(); } });
scene('dialogs', 'new-branch-from-ref', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/pricing'));
  await sbItem(/^Create branch from here/).click();
  await settle(600);
});
scene('dialogs', 'delete-remote-tag-confirm', async () => {
  await palette('Delete remote tag…');
  await page.locator('[role=dialog] input').first().fill('v1.0.0');
  await settle(300);
  await page.keyboard.press('Enter');
  await settle(600);
});
scene('dialogs', 'stash-rename-prompt', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-stash-row').first());
  await sbItem(/^Rename…/).click();
  await settle(500);
}, { close: leaveSidebar });
scene('dialogs', 'stash-pop-uncommitted-choice', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-stash-row').first());
  await page.locator('.sb-ctx-menu').getByText('Pop stash', { exact: true }).click();
  await settle(700);
}, { close: leaveSidebar });
scene('dialogs', 'stash-actions-rename-prompt', async () => {
  await expandSidebar();
  await page.locator('.sidebar-stash-row').first().click();
  await settle(800);
  await dialog().getByRole('button', { name: 'Rename stash' }).click();
  await settle(500);
}, { close: leaveSidebar });
scene('dialogs', 'stash-actions-drop-confirm', async () => {
  await expandSidebar();
  await page.locator('.sidebar-stash-row').first().click();
  await settle(800);
  await dialog().getByRole('button', { name: 'Drop…' }).click();
  await settle(500);
}, { close: leaveSidebar });
scene('dialogs', 'remove-submodule-confirm', async () => {
  await toOps(); await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
  await sbItem(/^Remove…/).click();
  await settle(500);
}, { close: leaveOpsSidebar });
scene('dialogs', 'open-repository-not-a-repository', async () => {
  await closeOverlays();
  await page.keyboard.press('Control+o');
  await settle(500);
  await dialog().locator('input').first().fill(path.join(ROOT, 'plain-folder'));
  await page.keyboard.press('Enter');
  await settle(1200);
}, { before: () => { fs.mkdirSync(path.join(ROOT, 'plain-folder'), { recursive: true }); } });
scene('dialogs', 'open-repository-no-match', async () => {
  await page.keyboard.press('Control+o');
  await dialog().locator('input').first().fill('zzz-nothing');
  await settle(400);
});
scene('dialogs', 'clone-in-progress', async () => {
  await mock({ cmd_clone: { __pending: true } });
  await palette('Clone repository…');
  await settle(500);
  await dialog().getByPlaceholder(/^https:\/\/github.com\/owner/).fill(GH_REMOTE);
  await dialog().getByPlaceholder('Choose a parent folder…').fill(slash(AUDIT_HOME));
  await settle(300);
  await dialog().getByRole('button', { name: 'Clone', exact: true }).click();
  await settle(900);
}, { close: async () => { await unmock('cmd_clone'); await reloadApp(); } });
scene('dialogs', 'clone-failed', async () => {
  await mock({ cmd_clone: { __error: "fatal: repository 'https://github.com/aurora-dev/aurora.git/' not found" } });
  await palette('Clone repository…');
  await settle(500);
  await dialog().getByPlaceholder(/^https:\/\/github.com\/owner/).fill(GH_REMOTE);
  await dialog().getByPlaceholder('Choose a parent folder…').fill(slash(AUDIT_HOME));
  await settle(300);
  await dialog().getByRole('button', { name: 'Clone', exact: true }).click();
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmock('cmd_clone'); } });
scene('dialogs', 'clone-options-open', async () => {
  await palette('Clone repository…');
  await settle(500);
  await dialog().locator('summary', { hasText: /^Options/ }).click();
  await page.locator('#clone-depth').fill('1');
  await page.locator('#clone-branch').fill('main');
  await page.locator('#clone-sparse').fill('src/app');
  await settle(400);
}, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'clone-account-browser-open', async () => {
  await mockHosting();
  await palette('Clone repository…');
  await settle(1500);
  await dialog().locator('summary', { hasText: /^Browse repositories/ }).click();
  await settle(1500);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('dialogs', 'init-repository-filled', async () => {
  await mockHosting();
  await palette('New repository…');
  await settle(900);
  await page.locator('#init-parent').fill(slash(ROOT));
  await page.locator('#init-name').fill('new-app');
  await page.locator('#init-desc').fill('A small experiment');
  await page.locator('#init-gitignore').fill('Node');
  await page.locator('#init-license').selectOption({ index: 1 }).catch(() => {});
  await page.locator('#init-remote').selectOption('github').catch(() => {});
  await settle(600);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });

// shell: the tab list with a recently closed tab. Last, because it closes and reopens a tab.
scene('shell', 'tab-list-menu-recently-closed', async () => {
  await page.locator('.repo-tab-overflow').click();
  await settle(300);
  // The user's own tabs, and the entries of their closed tabs, stay out of the screenshot.
  await page.evaluate(([paths, keep]) => {
    const names = paths.map(p => p.split(/[\\/]/).filter(Boolean).pop().toLowerCase());
    let inClosed = false;
    for (const el of document.querySelectorAll('.gmenu .gmenu-section, .gmenu .gmenu-item')) {
      if (el.classList.contains('gmenu-section')) { inClosed = /recently closed/i.test(el.textContent ?? ''); continue; }
      const t = (el.textContent ?? '').toLowerCase().replace('✓ ', '').trim();
      if (inClosed ? !t.startsWith(keep) : names.some(n => t.startsWith(n))) el.style.display = 'none';
    }
  }, [ownerRepoPaths, 'empty']);
}, {
  before: async () => { await call('stores/tabStore.ts', 'closeTab', repoIds.empty); await settle(800); },
  after: async () => {
    await call('stores/tabStore.ts', 'reopenClosedTab', slash(fx.empty));
    await settle(1200);
    const open = await invoke('cmd_list_open_repos');
    const again = open.find(r => slash(r.path).toLowerCase() === slash(fx.empty).toLowerCase());
    if (again) repoIds.empty = again.id;
    await hideOwnerRepos();
    await switchTo('aurora');
  },
});

// ── parity features (round 2) ──
// Surfaces added by the feature lanes: word-level diffs, the find bar, combined and rebase-onto
// actions, Bitbucket and Launchpad, stacked pull requests, new AI providers, terminal tabs, undo
// and discard wording, tag moves, submodule pointers, sidebar sections, deep links and the
// resource load errors with Retry. Appended last so the numbers of the scenes above stay put.
const sha = (rev, repo = fx.repo) => git(repo, ['rev-parse', rev]);
const emptyOrErr = (message) => ({ __error: message });

// graph: word-level highlights, the find bar, combined changes, rebase onto a commit, smart view
scene('graph', 'word-diff-inline', async () => { await selectCommit('euro prices'); await settle(500); }, { close: closeAll });
// At a narrow diff pane Split lives in the toolbar overflow: reuse the helper that handles both.
const setSplit = (on) => setDiffSplit(on);
scene('graph', 'word-diff-split', async () => { await selectCommit('euro prices'); await setSplit(true); await settle(500); },
  { close: async () => { await setSplit(false).catch(() => {}); await closeAll(); } });
scene('graph', 'word-diff-file-history', async () => { await openHistory(); }, { close: closeAll });
const findIn = async (text) => {
  await page.keyboard.press('Control+f');
  await page.locator('.find-input').first().waitFor();
  await page.locator('.find-input').first().fill(text);
  await settle(500);
};
scene('graph', 'find-bar-diff-matches', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-code').first().click();
  await findIn('plan');
}, { close: closeAll });
scene('graph', 'find-bar-diff-next-match', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-code').first().click();
  await findIn('plan');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await settle(300);
}, { close: closeAll });
scene('graph', 'find-bar-diff-no-results', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-code').first().click();
  await findIn('zzzqqq');
}, { close: closeAll });
scene('graph', 'find-bar-from-palette', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-code').first().click();
  await palette('Find in file or diff');
  await page.keyboard.type('monthly');
  await settle(500);
}, { close: closeAll });
scene('graph', 'find-bar-file-view', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'file', { rev: 'HEAD' });
  await settle(1200);
  await page.locator('.dv-code').first().click();
  await findIn('options');
}, { close: closeAll });
scene('graph', 'find-bar-blame', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'blame', { rev: 'HEAD' });
  await settle(1500);
  await page.locator('.dv-code').first().click();
  await findIn('terms');
}, { close: closeAll });
scene('graph', 'find-bar-file-history', async () => {
  await openHistory();
  await page.locator('.dv-code').first().click();
  await findIn('plan');
}, { close: closeAll });
scene('graph', 'find-editor-search-panel', async () => {
  await call('stores/fileViewStore.ts', 'openFileView', repoIds.aurora, 'src/search/index.ts', 'file', { edit: true });
  await settle(1200);
  await page.locator('.fv-editor-host .cm-content').click();
  await page.keyboard.press('Control+f');
  await page.locator('.cm-search').waitFor();
  await page.keyboard.type('terms');
  await settle(500);
}, { close: async () => {
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close editor' }).click().catch(() => {});
  await settle(300);
  await page.locator('.confirm-ok').click().catch(() => {});
  await closeAll();
} });
// Rows must form one first-parent chain: "bump", "euro prices" and "tighter spacing" do (picked with Ctrl),
// "refresh the session" and "run the tests" are adjacent rows (picked with Shift).
const pickChain = async () => {
  await selectCommit('bump to 1.3.0-dev');
  await row('euro prices').click({ modifiers: ['Control'] });
  await row('tighter spacing').click({ modifiers: ['Control'] });
  await settle(1200);
};
scene('graph', 'combined-diff-consecutive-commits', pickChain, { close: closeAll });
scene('graph', 'combined-diff-shift-click-two-commits', async () => {
  await selectCommit('refresh the session');
  await row('run the tests').click({ modifiers: ['Shift'] });
  await settle(1200);
}, { close: closeAll });
scene('graph', 'combined-diff-find-bar', async () => {
  await pickChain();
  await page.locator('.dv-code').first().click();
  await findIn('version');
}, { close: closeAll });
scene('graph', 'commit-menu-rebase-onto-enabled', async () => {
  await rclick(row('annual discount'));
  await settle(700);
}, { scroll: '.gmenu', close: closeAll });
scene('graph', 'commit-menu-rebase-onto-hidden', async () => {
  await rclick(row('tighter spacing'));
  await settle(700);
  // Rows that cannot serve are hidden (hide vs disable): a "Rebase … onto" row here is a regression.
  if (await page.getByRole('menuitem', { name: /^Rebase .* onto/ }).count()) throw new Error('the menu still offers Rebase … onto this commit');
  await settle(300);
}, { close: closeAll });
scene('graph', 'rebase-onto-commit-confirm', async () => {
  await rclick(row('annual discount'));
  await settle(700);
  await menuItem(/^Rebase .* onto this commit/).click();
  await settle(1200);
}, { close: closeAll });
scene('graph', 'multi-commit-menu-rebase-onto', async () => {
  await row('follow the system theme').click();
  await row('theme switcher in the header').click({ modifiers: ['Control'] });
  await settle(400);
  await rclick(row('theme switcher in the header'));
  await settle(700);
}, { close: closeAll });
scene('graph', 'drop-menu-current-on-commit-rebase-enabled', async () => {
  const msg = row('annual discount').locator('.gr-msg');
  await dragHover(page.locator('.ref-pill', { hasText: /^\s*main/ }).first(), (await msg.isVisible().catch(() => false)) ? msg : row('annual discount'));
  await page.mouse.up();
  await settle(700);
}, { close: closeOverlays });
scene('graph', 'graph-smart-view-active', async () => {
  await page.locator('button.gr-h-btn[aria-label="Graph options"]').click();
  await page.getByRole('menuitemcheckbox', { name: /^Smart view/ }).click();
  await settle(1000);
}, { close: async () => { await closeOverlays(); await page.locator('.gr-smart-chip').click().catch(() => {}); await settle(400); } });

// graph: submodule pointer state (sidebar menu) in the "ops" repository
const subDir = () => path.join(fx.ops, 'libs', 'ui-kit');
let subBase = null;
const SUB_ENV = { GIT_AUTHOR_NAME: 'Alex Rivera', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex Rivera', GIT_COMMITTER_EMAIL: 'alex@example.com' };
/** Git's own message, not just "Command failed", so a refused fixture commit says why in the log. */
const gitOrSay = (cwd, args, env) => { try { return git(cwd, args, env); } catch (e) { throw new Error(`git ${args.join(' ')}: ${String(e.stderr ?? e.stdout ?? e.message).trim()}`); } };
const subPointerMoved = {
  before: async () => {
    opsReset();
    // A submodule left empty by an earlier scene would make the commit below run in "ops" itself.
    gitOrSay(fx.ops, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q', 'libs/ui-kit']);
    subBase = gitOrSay(subDir(), ['rev-parse', 'HEAD']);
    fs.appendFileSync(path.join(subDir(), 'button.ts'), 'export const Variant = 2;\n');
    gitOrSay(subDir(), ['-c', 'commit.gpgsign=false', 'commit', '-qam', 'feat: variant'], SUB_ENV);
    fs.writeFileSync(path.join(subDir(), 'scratch.txt'), 'local notes\n');
    await toOps(); await refresh(); await settle(1500);
  },
  after: async () => {
    if (subBase) { git(subDir(), ['reset', '-q', '--hard', subBase]); git(subDir(), ['clean', '-qfd']); subBase = null; }
    await leaveOps();
  },
};
scene('graph', 'sidebar-menu-submodule-pointer-changed', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
}, { ...subPointerMoved, close: async () => { await closeOverlays(); await collapseSections(); } });
scene('dialogs', 'edit-submodule-pointer-section', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
  await sbItem(/^Edit URL or branch/).click();
  await settle(700);
}, { ...subPointerMoved, close: async () => { await closeOverlays(); await collapseSections(); } });
scene('dialogs', 'discard-submodule-changes-confirm', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
  await sbItem(/^Discard submodule changes/).click();
  await settle(900);
}, { ...subPointerMoved, close: async () => { await closeOverlays(); await collapseSections(); } });
scene('dialogs', 'update-submodules-pointer-warning', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-submodule-row').first());
  await sbItem(/^Update$/).click();
  await settle(900);
}, { ...subPointerMoved, close: async () => { await closeOverlays(); await collapseSections(); } });

// workingtree: merge tool, discard and undo wording
scene('workingtree', 'conflict-resolver-same-line-word-highlights', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().click();
  await settle(900);
  // Conflict 2 is the yearly() line, edited on both sides.
  await page.getByRole('button', { name: 'Next conflict' }).click();
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'discard-untracked-undo-limit-confirm', async () => {
  await mock({ cmd_discard_coverage: ['src/search/fuzzy.test.ts (not restorable: the file is too large to back up)'] });
  await fileRow('fuzzy.test.ts', 'unstaged').hover();
  await fileRow('fuzzy.test.ts', 'unstaged').locator('button[aria-label^="Discard"]').click();
  await settle(500);
}, { close: async () => { await closeOverlays(); await unmock('cmd_discard_coverage'); } });
scene('workingtree', 'discard-all-confirm-undo-covered', async () => {
  await page.locator('.staging-panel .staging-action-btn', { hasText: 'Discard all' }).first().click();
  await settle(700);
}, { close: closeOverlays });
scene('workingtree', 'discard-all-confirm-undo-partial', async () => {
  await mock({ cmd_discard_coverage: ['src/link-to-docs (symbolic link)'] });
  await page.locator('.staging-panel .staging-action-btn', { hasText: 'Discard all' }).first().click();
  await settle(700);
}, { close: async () => { await closeOverlays(); await unmock('cmd_discard_coverage'); } });
scene('workingtree', 'discard-all-confirm-undo-none', async () => {
  await mock({ cmd_discard_coverage: ['src/search/index.ts (a folder)', 'src/router.ts (a symbolic link)', 'README.md (cannot be read)'] });
  await page.locator('.staging-panel .staging-action-btn', { hasText: 'Discard all' }).first().click();
  await settle(700);
}, { close: async () => { await closeOverlays(); await unmock('cmd_discard_coverage'); } });
const UNDO_PLANS = {
  // The shapes src-tauri/src/git/undo_ops.rs (plan_of) and engine.rs (describe_undo) write.
  discard: { can_undo: true, action: 'discard', kind: 'discard', description: 'Restore the discarded changes to src/search/index.ts, README.md; refused if the files have changed since the discard', operation: 'Discard changes to 2 files', target_sha: null, requires_stash: false },
  branch: { can_undo: true, action: 'delete-branch', kind: 'delete-branch', description: `Recreate branch “feature/old-ui” at ${sha('HEAD~2').slice(0, 7)}`, operation: 'Delete branch “feature/old-ui”', target_sha: sha('HEAD~2'), requires_stash: false },
  remote: { can_undo: true, action: 'remove-remote', kind: 'remove-remote', description: 'Add remote “upstream” (https://github.com/aurora-dev/aurora.git) back with its URLs, refspecs and remote-tracking branches', operation: 'Remove remote “upstream”', target_sha: null, requires_stash: false },
  head: { can_undo: true, action: 'reset-soft', kind: 'head', description: `Undo commit ${sha('HEAD').slice(0, 7)} chore: bump to 1.3.0-dev · move “main” back to ${sha('HEAD~1').slice(0, 7)}; its changes stay staged`, operation: 'commit: chore: bump to 1.3.0-dev', target_sha: sha('HEAD~1'), requires_stash: false },
  stash: { can_undo: true, action: 'reset-soft', kind: 'head', description: `Undo commit ${sha('HEAD').slice(0, 7)} feat: pricing page · move “main” back to ${sha('HEAD~1').slice(0, 7)}; its changes stay staged`, operation: 'commit: feat: pricing page', target_sha: sha('HEAD~1'), requires_stash: true },
};
// The toolbar names Undo after the plan (the backend description, e.g. "Restore the discarded changes…"): find it by its caption.
const undoButton = () => page.locator('.toolbar .toolbar-btn').filter({ hasText: /^\s*Undo\s*$/ }).first();
const withUndo = async (plan) => { await mock({ cmd_describe_undo: plan }); await call('stores/repoStore.ts', 'notifyRepoChanged'); await settle(900); };
const leaveUndo = async () => { await closeOverlays(); await unmock('cmd_describe_undo'); await call('stores/repoStore.ts', 'notifyRepoChanged'); await settle(500); };
for (const [name, plan] of [['discard', UNDO_PLANS.discard], ['delete-branch', UNDO_PLANS.branch], ['remove-remote', UNDO_PLANS.remote]]) {
  scene('workingtree', `toolbar-undo-tooltip-after-${name}`, async () => {
    await withUndo(plan);
    await undoButton().hover({ force: true });
    await settle(1100);
  }, { keepPointer: true, close: leaveUndo });
}
scene('dialogs', 'undo-confirm-discard', async () => { await withUndo(UNDO_PLANS.discard); await undoButton().click(); await settle(700); }, { close: leaveUndo });
scene('dialogs', 'undo-confirm-delete-branch', async () => { await withUndo(UNDO_PLANS.branch); await undoButton().click(); await settle(700); }, { close: leaveUndo });
scene('dialogs', 'undo-confirm-remove-remote', async () => { await withUndo(UNDO_PLANS.remote); await undoButton().click(); await settle(700); }, { close: leaveUndo });
scene('dialogs', 'undo-confirm-stash-first', async () => { await withUndo(UNDO_PLANS.stash); await undoButton().click(); await settle(700); }, { close: leaveUndo });

// dialogs: tags, hooks, clone options, sidebar sections, deep links, logs, commit template
scene('dialogs', 'move-tag-dialog', async () => { await openModalDirect('move-tag', { name: 'v1.1.0', target: sha('HEAD') }); });
scene('dialogs', 'move-tag-picker-empty-name', async () => { await openModalDirect('move-tag', {}); });
scene('dialogs', 'move-tag-remote-update-confirm', async () => {
  await mock({
    cmd_move_tag: null,
    cmd_probe_remote_tags: [{ remote: 'origin', remote_sha: sha('v1.1.0'), remote_commit: sha('v1.1.0^{commit}'), error: null }],
  });
  await openModalDirect('move-tag', { name: 'v1.1.0', target: sha('HEAD') });
  await dialog().getByRole('button', { name: 'Move tag', exact: true }).click();
  await settle(1400);
}, { close: async () => { await closeOverlays(); await unmock('cmd_move_tag', 'cmd_probe_remote_tags'); await clearToasts(); } });
const LIGHT_TAG = { name: 'v1.0.0', target_sha: sha('v1.0.0^{commit}'), annotated: false, message: null, tagger: null, date: null, signed: false };
scene('dialogs', 'tag-message-lightweight-tag', async () => { await mock({ cmd_tag_details: LIGHT_TAG }); await openModalDirect('tag-message', { name: 'v1.0.0' }); },
  { close: async () => { await closeOverlays(); await unmock('cmd_tag_details'); } });
// No second confirmation: the form itself says the tag becomes annotated and what remotes keep.
scene('dialogs', 'tag-message-lightweight-edit', async () => {
  await mock({ cmd_tag_details: LIGHT_TAG });
  await openModalDirect('tag-message', { name: 'v1.0.0' });
  await dialog().getByRole('button', { name: 'Add message…', exact: true }).click();
  await dialog().locator('textarea').first().fill('Aurora 1.0, first public release');
  await settle(400);
}, { close: async () => { await closeOverlays(); await unmock('cmd_tag_details'); } });
scene('dialogs', 'repo-settings-hooks-directory', async () => {
  await openModalDirect('repo-settings', repoIds.aurora);
  await settle(500);
  await page.locator('#repo-hooks-path').fill('.githooks');
  await page.locator('#repo-hooks-path').scrollIntoViewIfNeeded();
  await settle(400);
}, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'commit-template-dialog', async () => { await openModalDirect('commit-template', repoIds.aurora); await settle(500); });
const LOG_LINES = [
  `2026-12-01T09:12:44Z  INFO gitsu: started ${APP_VERSION}`,
  '2026-12-01T09:12:51Z  WARN git::auth: credential helper timed out after 10s, retrying without it',
  '2026-12-01T09:14:03Z ERROR providers::github: GET /repos/aurora-dev/aurora/pulls returned 403 (rate limit exceeded)',
  '2026-12-01T10:31:18Z  WARN workspace: folder moved or deleted: C:/old/aurora-legacy',
];
scene('dialogs', 'logs-dialog', async () => { await mock({ cmd_read_logs: { path: 'C:/Users/alex/AppData/Roaming/gitsu/logs/gitsu.log', lines: LOG_LINES } }); await openModalDirect('logs'); },
  { close: async () => { await closeOverlays(); await unmock('cmd_read_logs'); } });
scene('dialogs', 'logs-dialog-empty', async () => { await mock({ cmd_read_logs: { path: 'C:/Users/alex/AppData/Roaming/gitsu/logs/gitsu.log', lines: [] } }); await openModalDirect('logs'); },
  { close: async () => { await closeOverlays(); await unmock('cmd_read_logs'); } });
scene('dialogs', 'clone-options-blobless-and-flags', async () => {
  await palette('Clone repository…');
  await settle(500);
  await dialog().locator('summary', { hasText: /^Options/ }).click();
  await page.getByLabel(/^Blobless clone/).check();
  await page.locator('#clone-flags').fill('--no-tags --jobs=4');
  await settle(400);
}, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'clone-options-refused-flag-error', async () => {
  await palette('Clone repository…');
  await settle(500);
  await dialog().locator('summary', { hasText: /^Options/ }).click();
  await page.locator('#clone-flags').fill('--upload-pack=evil --depth=1');
  await settle(500);
}, { scroll: '[role=dialog] .modal-body' });
scene('dialogs', 'clone-from-gitsu-link', async () => { await openModalDirect('repo-picker', { tab: 'clone', cloneUrl: GH_REMOTE }); await settle(500); });
scene('dialogs', 'open-repository-from-link-confirm', async () => {
  await mock({ cmd_take_launch_requests: [{ path: slash(fx.ops), repo: null, error: null, clone_url: null, open_path: slash(fx.ops) }] });
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'launch-request', payload: null }));
  await dialog().waitFor({ timeout: 8000 });
  await settle(500);
}, { close: async () => { await closeOverlays(); await unmock('cmd_take_launch_requests'); } });
scene('dialogs', 'sidebar-sections-dialog', async () => {
  await rclick(page.locator('.sidebar-section-header').first());
  await sbItem(/^Sections…/).click();
  await settle(500);
});
scene('dialogs', 'init-repository-lfs-available', async () => {
  const d = await invoke('cmd_init_defaults');
  await mock({ cmd_init_defaults: { ...d, lfs_version: 'git-lfs/3.5.1' } });
  await palette('New repository…');
  await settle(700);
  await page.getByLabel('Set up Git LFS').scrollIntoViewIfNeeded();
  await page.getByLabel('Set up Git LFS').check();
  await settle(400);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmock('cmd_init_defaults'); } });
scene('dialogs', 'init-repository-lfs-unavailable', async () => {
  const d = await invoke('cmd_init_defaults');
  await mock({ cmd_init_defaults: { ...d, lfs_version: null } });
  await palette('New repository…');
  await settle(700);
  await page.getByLabel('Set up Git LFS').scrollIntoViewIfNeeded();
  await settle(400);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmock('cmd_init_defaults'); } });

// shell: sidebar sections
scene('shell', 'sidebar-header-context-menu', async () => { await expandSidebar(); await rclick(page.locator('.sidebar-section[data-section=tags] .sidebar-section-header')); },
  { close: async () => { await closeOverlays(); await collapseSections(); } });
scene('shell', 'sidebar-section-maximized', async () => {
  await expandSidebar();
  await page.locator('.sidebar-section[data-section=local] .sidebar-section-header').dblclick();
  await settle(500);
}, { close: async () => {
  await closeOverlays();
  await page.locator('.sidebar-section.maximized .sidebar-section-header').dblclick().catch(() => {});
  await collapseSections();
} });
scene('shell', 'sidebar-section-hidden-by-menu', async () => {
  await expandSidebar();
  await rclick(page.locator('.sidebar-section[data-section=tags] .sidebar-section-header'));
  await sbItem(/Tags/).click().catch(() => {});
  await settle(500);
}, { close: async () => { await closeOverlays(); await call('stores/repoStore.ts', 'toggleSectionVisibility', 'tags').catch(() => {}); await collapseSections(); } });

// shell: repository management
scene('shell', 'repo-management-readme-panel', async () => {
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(1500);
  await page.locator('.rm-row', { hasText: 'aurora' }).first().getByRole('button', { name: 'README', exact: true }).click();
  await settle(900);
}, { scroll: '.rm-view', close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'repo-management-column-resizers', async () => {
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(1200);
  await page.locator('.rm-resizer').first().hover();
  await settle(400);
}, { keepPointer: true, close: async () => { await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });
scene('shell', 'repo-management-import-code-workspace', async () => {
  await mock({
    'plugin:dialog|open': 'C:/work/aurora.code-workspace',
    cmd_parse_code_workspace: { name: 'aurora', repos: [{ name: 'aurora', path: slash(fx.repo) }, { name: 'ui-kit', path: slash(path.join(ROOT, 'ui-kit')) }], skipped: ['../old-prototype'] },
  });
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(900);
  await page.getByRole('button', { name: 'Import .code-workspace…' }).click();
  await settle(900);
}, { close: async () => { await closeOverlays(); await unmock('plugin:dialog|open', 'cmd_parse_code_workspace'); await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });

// settings
scene('settings', 'accounts-bitbucket-api-token-form', async () => {
  await mock(notConnected);
  await openModalDirect('settings', 'accounts');
  await settle(700);
  await page.getByLabel('Bitbucket token type').scrollIntoViewIfNeeded();
  await page.locator('details summary', { hasText: /^Scopes to tick/ }).click();
  await settle(400);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAccounts(); } });
scene('settings', 'accounts-bitbucket-access-token-form', async () => {
  await mock(notConnected);
  await openModalDirect('settings', 'accounts');
  await settle(700);
  await page.getByLabel('Bitbucket token type').selectOption('access_token');
  await page.getByLabel('Bitbucket token type').scrollIntoViewIfNeeded();
  await settle(400);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAccounts(); } });
scene('settings', 'accounts-bitbucket-invalid-email', async () => {
  await mock(notConnected);
  await openModalDirect('settings', 'accounts');
  await settle(700);
  await page.getByLabel('Atlassian account e-mail').fill('not-an-email');
  await page.getByPlaceholder('Paste an API token or access token…').fill('ATATT3xFfGF0');
  await page.getByLabel('Bitbucket token type').scrollIntoViewIfNeeded();
  await scrollFormError();
  await page.locator('.provider-btn', { hasText: /^Connect$/ }).last().hover({ force: true });
  await settle(1300);
}, { keepPointer: true, close: async () => { await closeOverlays(); await unmockAccounts(); } });
const openAiForm = async (provider) => {
  await mockAI({ cmd_get_ai_settings: { provider: 'openrouter', model: 'openrouter/auto', base_url: null, template: 'conventional', has_key: true } });
  await openModalDirect('settings', 'ai');
  await settle(900);
  await page.locator('.ai-provider-card', { hasText: provider }).click();
  await settle(600);
};
const leaveAiForm = async () => { await closeOverlays(); await unmockAI(); };
scene('settings', 'ai-provider-google-gemini', async () => { await openAiForm('Google Gemini'); }, { scroll: '.modal-body', close: leaveAiForm });
scene('settings', 'ai-provider-azure-openai', async () => { await openAiForm('Azure OpenAI'); }, { scroll: '.modal-body', close: leaveAiForm });
// Discard in the Settings footer re-mounts the form: the saved provider is back and Save is disabled again.
scene('settings', 'ai-provider-discarded', async () => {
  await openAiForm('Google Gemini');
  await page.locator('.modal-frame').getByRole('button', { name: 'Discard', exact: true }).click();
  await settle(900);
}, { close: leaveAiForm });
scene('settings', 'ai-provider-azure-openai-missing-endpoint', async () => {
  await openAiForm('Azure OpenAI');
  await page.getByRole('button', { name: /^Test/ }).first().click().catch(() => {});
  await settle(700);
}, { scroll: '.modal-body', close: leaveAiForm });
const INTEGRATIONS = [
  // Paths and notes as src-tauri/src/agents/integrations.rs writes them.
  { agent: 'codex', supported: true, installed: true, path: 'C:/Users/alex/.codex/hooks.json', backup_path: null, error: null, note: 'Codex asks you to review new hooks: run `/hooks` in Codex once and trust them. Restart running Codex sessions. Hooks are on by default; they do nothing if `[features] hooks = false` is set in `config.toml`.' },
  { agent: 'copilot', supported: true, installed: false, path: 'C:/Users/alex/.copilot/hooks/gitsu-agent-status.json', backup_path: null, error: null, note: "Status comes from Copilot's hook events: working, tools and the end of a turn are reported. Waiting and permission prompts show only when Copilot sends a notification for them. Restart running Copilot CLI sessions to load the hooks." },
  { agent: 'opencode', supported: true, installed: true, path: 'C:/Users/alex/.config/opencode/plugins/gitsu-agent-status.js', backup_path: null, error: 'Cannot read C:/Users/alex/.config/opencode/plugins/gitsu-agent-status.js: Access is denied. (os error 5)', note: 'Restart running OpenCode sessions to load the plugin.' },
  { agent: 'gemini', supported: false, installed: false, path: null, backup_path: null, error: null, note: 'No hook or plugin API.' },
  { agent: 'cursor', supported: false, installed: false, path: null, backup_path: null, error: null, note: 'No hook or notification API.' },
];
scene('settings', 'agents-live-status-integrations', async () => {
  await mock({ cmd_agent_integrations: INTEGRATIONS });
  await openModalDirect('settings', 'agents');
  await settle(900);
  await page.locator('.agent-integrations').scrollIntoViewIfNeeded();
  await settle(400);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmock('cmd_agent_integrations'); } });
scene('settings', 'ssh-forget-credentials-confirm', async () => {
  await mock({ cmd_count_saved_credentials: [2, 1] });
  await openModalDirect('settings', 'ssh');
  await settle(600);
  await page.getByRole('button', { name: 'Forget saved credentials…' }).click();
  await settle(700);
}, { close: async () => { await closeOverlays(); await unmock('cmd_count_saved_credentials'); } });
scene('settings', 'signing-ssh-version-warning-allowed-signers', async () => {
  await mock({
    cmd_get_git_config: [{ key: 'gpg.format', local: 'ssh', global: null, effective: 'ssh', effective_scope: 'local' }],
    cmd_ssh_signing_check: 'Git 2.33 is too old for SSH signing: update to Git 2.34 or later.',
  });
  await openModalDirect('settings', 'signing');
  await settle(1200);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmock('cmd_get_git_config', 'cmd_ssh_signing_check'); } });
const LOAD_ERR = 'The repository is locked by another process (os error 32)';
scene('settings', 'agents-load-error-retry', async () => {
  await mock({ cmd_claude_hooks_state: emptyOrErr(LOAD_ERR) });
  await openModalDirect('settings', 'agents');
  await settle(900);
}, { close: async () => { await closeOverlays(); await unmock('cmd_claude_hooks_state'); } });
scene('settings', 'gitconfig-load-error-retry', async () => {
  await mock({ cmd_get_git_config: emptyOrErr(LOAD_ERR) });
  await openModalDirect('settings', 'gitconfig');
  await settle(900);
}, { close: async () => { await closeOverlays(); await unmock('cmd_get_git_config'); } });
scene('settings', 'signing-load-error-retry', async () => {
  await mock({ cmd_get_git_config: emptyOrErr(LOAD_ERR), cmd_list_signing_keys: emptyOrErr('ssh-add failed: the agent refused the connection') });
  await openModalDirect('settings', 'signing');
  await settle(900);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmock('cmd_get_git_config', 'cmd_list_signing_keys'); } });
scene('dialogs', 'tag-message-load-error-retry', async () => {
  await mock({ cmd_tag_details: emptyOrErr('tag not found: the tag was deleted') });
  await openModalDirect('tag-message', { name: 'v1.0.0' });
  await settle(500);
}, { close: async () => { await closeOverlays(); await unmock('cmd_tag_details'); } });
scene('dialogs', 'push-dialog-load-error-retry', async () => {
  await mock({ cmd_get_remotes: emptyOrErr(LOAD_ERR) });
  await openModalDirect('push-to', { branch: 'main' });
  await settle(700);
}, { close: async () => { await closeOverlays(); await unmock('cmd_get_remotes'); } });
scene('dialogs', 'init-repository-load-error-retry', async () => {
  await mock({ cmd_init_defaults: emptyOrErr('Could not read the Git templates: access denied') });
  await palette('New repository…');
  await settle(700);
}, { close: async () => { await closeOverlays(); await unmock('cmd_init_defaults'); } });

// integrations: Launchpad, stacked pull requests, suggestions, Bitbucket workspaces, terminal tabs
const BB_USER = { id: '9', login: 'alex-rivera', name: 'Alex Rivera', avatar_url: null, provider: 'Bitbucket' };
const BB_WORKSPACES = [
  { slug: 'alex-rivera', name: 'Alex Rivera', administrator: true },
  { slug: 'aurora-team', name: 'Aurora Team', administrator: true },
  { slug: 'oss-friends', name: 'OSS friends', administrator: false },
];
const withBitbucket = (extra = {}) => mockHosting({
  cmd_get_provider_user: { __byArg: 'provider', map: { github: USER, bitbucket: BB_USER }, fallback: null },
  cmd_is_provider_authenticated: { __byArg: 'provider', map: { github: true, bitbucket: true }, fallback: false },
  cmd_list_bitbucket_workspaces: BB_WORKSPACES,
  ...extra,
});
const resetLaunchState = () => page.evaluate(async (url) => { (await window.__appImport(url)).updateLaunchState(s => ({ ...s, snoozed: {}, pinned: [] })); }, appModule('hosting/launchpad.ts'));
const launchItemsWithAccount = () => LAUNCH.map(i => ({ ...i, provider: 'github', host: null }));
const openLaunchpad = async () => { await mockHosting(); await palette('Launchpad…'); await settle(1500); };
scene('integrations', 'launchpad-work-in-progress', async () => {
  const open = await invoke('cmd_list_open_repos');
  const sum = (p, o) => ({ path: p, available: true, branch: 'main', dirty: false, changes: 0, ahead: 0, behind: 0, last_fetch: hours(2), ...o });
  const map = {};
  open.forEach((r, i) => { map[r.path] = sum(r.path, [{ dirty: true, changes: 5, ahead: 2 }, { dirty: true, changes: 1 }, {}, { ahead: 3 }][i % 4]); });
  await mock({ cmd_repo_summary: { __byArg: 'path', map, fallback: sum('', { dirty: true, changes: 2 }) } });
  await openLaunchpad();
  await dialog().getByRole('button', { name: /^Work in progress/ }).click();
  await settle(600);
  await dialog().getByRole('button', { name: 'Refresh' }).click();
  await settle(1500);
}, { close: async () => { await leaveHosting(); await unmock('cmd_repo_summary'); } });
scene('integrations', 'launchpad-work-in-progress-clean', async () => {
  await mock({ cmd_repo_summary: { path: '', available: true, branch: 'main', dirty: false, changes: 0, ahead: 0, behind: 0, last_fetch: hours(2) } });
  await openLaunchpad();
  await dialog().getByRole('button', { name: /^Work in progress/ }).click();
  await settle(600);
  await dialog().getByRole('button', { name: 'Refresh' }).click();
  await settle(1500);
}, { close: async () => { await leaveHosting(); await unmock('cmd_repo_summary'); } });
scene('integrations', 'launchpad-snoozed-item', async () => {
  await openLaunchpad();
  await dialog().locator('select.hx-snooze').first().selectOption('4h');
  await settle(500);
  // The filter is a toggle button now (INT9-4).
  await dialog().getByRole('button', { name: 'Snoozed', exact: true }).click().catch(() => {});
  await settle(500);
}, { close: async () => { await resetLaunchState(); await leaveHosting(); } });
scene('integrations', 'launchpad-pinned-item', async () => {
  await openLaunchpad();
  await dialog().getByRole('button', { name: 'Pin', exact: true }).first().click();
  await settle(500);
}, { close: async () => { await resetLaunchState(); await leaveHosting(); } });
scene('integrations', 'launchpad-issues-start-agent-session', async () => {
  await openLaunchpad();
  await dialog().getByRole('button', { name: /^Issues \(/ }).click();
  await settle(900);
}, { close: leaveHosting });
scene('integrations', 'launchpad-issue-agent-session-form', async () => {
  await mock({ cmd_issue_branch_name: '37-search-should-tolerate-typos' });
  await openLaunchpad();
  await dialog().getByRole('button', { name: /^Issues \(/ }).click();
  await settle(800);
  await dialog().getByRole('button', { name: 'Start agent session' }).first().click();
  await settle(1200);
}, { close: async () => { await leaveHosting(); await unmock('cmd_issue_branch_name'); } });
scene('integrations', 'statusbar-launchpad-chip', async () => {
  await call('hosting/launchpad.ts', 'setLaunchItems', launchItemsWithAccount());
  await settle(700);
}, { close: async () => { await call('hosting/launchpad.ts', 'setLaunchItems', null); await settle(300); } });
scene('integrations', 'statusbar-launchpad-chip-hover', async () => {
  await call('hosting/launchpad.ts', 'setLaunchItems', launchItemsWithAccount());
  await settle(500);
  await page.locator('.sb-terminal-toggle[aria-label^="Launchpad"]').hover();
  await settle(1100);
}, { keepPointer: true, close: async () => { await call('hosting/launchpad.ts', 'setLaunchItems', null); await settle(300); } });

const SUGGEST_THREAD = {
  id: 't2', path: 'src/search/index.ts', line: 8, resolved: false, comments: [
    { id: 'r3', author: 'leo-martins', body: 'The default feels low for big lists:\n\n```suggestion\nconst DEFAULTS: SearchOptions = { limit: 50, fuzzy: true };\n```', created_at: hours(10) },
  ],
};
const SUGGEST_SHA = 'abc1234abc1234abc1234abc1234abc1234abcd';
const suggestionDetail = (pr = PR) => ({ ...PR_DETAIL, pr: { ...pr, head_sha: SUGGEST_SHA }, threads: [SUGGEST_THREAD, ...PR_DETAIL.threads] });
scene('integrations', 'pr-view-suggestion-blocked-checkout', async () => {
  await mockHosting({ cmd_pr_detail: suggestionDetail() });
  await openPr();
  await dialog().locator('.hx-suggestion').scrollIntoViewIfNeeded();
  await settle(500);
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
const searchFile = () => git(fx.repo, ['show', 'HEAD:src/search/index.ts']) + '\n';
scene('integrations', 'pr-view-suggestion-apply-enabled', async () => {
  const file = { text: searchFile(), binary: false, too_large: false, lossy: false, encoding: 'utf-8', bom: false, stamp: { mtime_ms: 1, size: 100 } };
  await mockHosting({ cmd_pr_detail: suggestionDetail(), cmd_read_file: file });
  await openPr();
  await dialog().locator('.hx-suggestion').scrollIntoViewIfNeeded();
  // The text dump must hold the pull request view: wait until the modal stops loading.
  await dialog().locator('.hx-suggestion').waitFor({ state: 'visible' });
  await settle(1200);
}, {
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', 'feature/search']); await toOps(); await refresh(); await settle(1200); },
  after: leaveOps,
  scroll: '[role=dialog] .modal-body',
  close: async () => { await leaveHosting(); await unmock('cmd_read_file'); },
});
const STACK_PRS = [
  { ...PR, id: 'PR_40', number: 40, title: 'Search: tokenizer groundwork', head_branch: 'feature/search-base', base_branch: 'main', author: 'maya-chen', labels: [], reviewers: [] },
  { ...PR, base_branch: 'feature/search-base' },
  { ...PR, id: 'PR_43', number: 43, title: 'Search: result highlighting UI', head_branch: 'feature/search-ui', base_branch: 'feature/search', author: 'maya-chen', labels: [], draft: true, state: 'Draft', reviewers: [] },
  ...PRS.slice(1),
];
const STACK_BRANCH_PRS = [
  { branch: 'feature/search-base', number: 40, state: 'Open', title: 'Search: tokenizer groundwork', url: PR.url, checks: 'Success' },
  { branch: 'feature/search-ui', number: 43, state: 'Draft', title: 'Search: result highlighting UI', url: PR.url, checks: 'Pending' },
];
const stackMocks = () => ({ cmd_list_prs: STACK_PRS, cmd_branch_prs: STACK_BRANCH_PRS, cmd_pr_detail: { ...PR_DETAIL, pr: { ...PR, base_branch: 'feature/search-base' } } });
scene('integrations', 'pr-view-stack-middle', async () => { await mockHosting(stackMocks()); await openPr(); }, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-view-stack-merge-confirm', async () => {
  await mockHosting(stackMocks());
  await openPr();
  await dialog().getByRole('button', { name: 'Merge', exact: true }).click();
  await settle(500);
}, { close: leaveHosting });
scene('integrations', 'pr-view-not-mergeable-rules-merge-enabled', async () => {
  await mockHosting({ cmd_pr_detail: { ...PR_DETAIL, mergeable: false, has_conflicts: false, merge_blocker: 'At least 2 approving reviews are required by the branch protection rules.' } });
  await openPr();
}, { scroll: '[role=dialog] .modal-body', close: leaveHosting });
scene('integrations', 'pr-create-form-stacked-on', async () => {
  await mockHosting({ cmd_list_prs: STACK_PRS, cmd_stack_ancestors: ['feature/search-base'] });
  await toolbar('Pull requests').click();
  await settle(800);
  await page.locator('.pr-slideover').getByRole('button', { name: /^New/ }).first().click();
  await settle(1500);
}, { scroll: '.pr-slideover', close: async () => { await leaveHosting(); await unmock('cmd_stack_ancestors'); } });
const leaveSavedFilters = async () => {
  await page.locator('.pr-slideover').getByRole('button', { name: 'Delete filter' }).click().catch(() => {});
  await leaveHosting();
};
scene('integrations', 'pr-panel-save-filter-prompt', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(1000);
  await page.locator('.pr-slideover input[aria-label="Search pull requests"]').fill('search');
  await page.locator('.pr-slideover').getByRole('button', { name: 'Save filter…' }).click();
  await settle(500);
}, { close: leaveSavedFilters });
scene('integrations', 'pr-panel-saved-filter-applied', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(1000);
  await page.locator('.pr-slideover input[aria-label="Search pull requests"]').fill('search');
  await page.locator('.pr-slideover').getByRole('button', { name: 'Save filter…' }).click();
  await page.getByLabel('Filter name').fill('Search work');
  await page.keyboard.press('Enter');
  await settle(700);
}, { close: leaveSavedFilters });
scene('integrations', 'pr-panel-saved-filters-none', async () => {
  await mockHosting();
  await toolbar('Pull requests').click();
  await settle(1000);
}, { close: leaveHosting });
scene('dialogs', 'init-repository-bitbucket-workspace', async () => {
  await withBitbucket();
  await palette('New repository…');
  await settle(1200);
  await page.locator('#init-parent').fill(slash(ROOT));
  await page.locator('#init-name').fill('new-app');
  await page.locator('#init-remote').selectOption('bitbucket');
  await settle(900);
  await page.locator('#init-workspace').scrollIntoViewIfNeeded();
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); await unmock('cmd_list_bitbucket_workspaces'); } });
scene('dialogs', 'init-repository-bitbucket-no-workspace', async () => {
  await withBitbucket({ cmd_list_bitbucket_workspaces: emptyOrErr('Bitbucket refused the request: the token lacks the read:workspace:bitbucket scope') });
  await palette('New repository…');
  await settle(1200);
  // Same parent folder as the other init scenes.
  await page.locator('#init-parent').fill(slash(ROOT));
  await page.locator('#init-name').fill('new-app');
  await page.locator('#init-remote').selectOption('bitbucket');
  await settle(900);
  await page.locator('#init-workspace').scrollIntoViewIfNeeded();
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); await unmock('cmd_list_bitbucket_workspaces'); } });
const BB_REMOTE_URL = 'https://bitbucket.org/aurora-dev/aurora.git';
scene('dialogs', 'fork-on-bitbucket-dialog', async () => {
  await withBitbucket();
  await openModalDirect('fork', { remoteUrl: BB_REMOTE_URL, existing: ['origin'] });
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmockHosting(); await unmock('cmd_list_bitbucket_workspaces'); } });
scene('dialogs', 'fork-on-bitbucket-no-workspace', async () => {
  await withBitbucket({ cmd_list_bitbucket_workspaces: [] });
  await openModalDirect('fork', { remoteUrl: BB_REMOTE_URL, existing: ['origin'] });
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmockHosting(); await unmock('cmd_list_bitbucket_workspaces'); } });

const openTerminalTabs = async (n) => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').waitFor();
  await settle(600);
  for (let i = 1; i < n; i++) {
    await page.locator('button[aria-label="New terminal session"]').click();
    await page.locator('.terminal-tab').nth(i).waitFor({ timeout: 15_000 });
    await settle(500);
  }
  await settle(1200);
};
const leaveTerminals = async () => { await closeOverlays(); await closeTerminals(); await settle(500); if (await page.locator('.terminal-tab-strip').count()) await toolbar('Terminal').click().catch(() => {}); await settle(300); };
scene('integrations', 'terminal-several-tabs', async () => { await openTerminalTabs(4); }, { close: leaveTerminals });
scene('integrations', 'terminal-tab-context-menu', async () => {
  await openTerminalTabs(3);
  await rclick(page.locator('.terminal-tab').nth(1));
}, { close: leaveTerminals });
scene('integrations', 'terminal-tab-context-menu-first-tab', async () => {
  await openTerminalTabs(3);
  await rclick(page.locator('.terminal-tab').first());
}, { close: leaveTerminals });
scene('integrations', 'terminal-close-all-confirm', async () => {
  await openTerminalTabs(3);
  await rclick(page.locator('.terminal-tab').nth(1));
  await page.getByRole('menuitem', { name: 'Close all terminals…' }).click();
  await settle(600);
}, { close: leaveTerminals });
scene('integrations', 'pr-view-footer-more-actions', async () => {
  await mockHosting();
  await openPr();
  await dialog().getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menu').waitFor();
  await settle(300);
}, { close: leaveHosting });

// graph: menus that once froze the app (detached HEAD, reopening the options menu at the minimum size)
const graphOptionsButton = () => page.locator('button.gr-h-btn[aria-label="Graph options"]');
const leaveSmartView = async () => { await closeOverlays(); await page.locator('.gr-smart-chip').click().catch(() => {}); await settle(400); };
scene('graph', 'commit-menu-detached-head', async () => {
  await rclick(page.locator('.gr-row:not(.wip):not(.stash)').nth(2));
  await settle(1200);
  // Rows that cannot serve are hidden now (hide vs disable): the menu without the row is the state to capture.
  if (await menuItem(/onto this commit/).count()) await menuItem(/onto this commit/).first().hover({ force: true });
  await settle(1000);
}, {
  keepPointer: true,
  scroll: '.gmenu',
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', '--detach', 'HEAD~1']); await toOps(); await refresh(); await settle(2500); },
  after: leaveOps,
  close: closeAll,
});
scene('graph', 'graph-options-menu-reopened', async () => {
  await graphOptionsButton().click();
  await settle(400);
  await page.keyboard.press('Escape');
  await settle(400);
  await graphOptionsButton().click();
  await page.locator('.gmenu').first().waitFor({ state: 'visible' });
  await settle(400);
}, { close: closeAll });
scene('graph', 'graph-options-menu-after-smart-view', async () => {
  await graphOptionsButton().click();
  await page.getByRole('menuitemcheckbox', { name: /^Smart view/ }).click();
  await settle(1000);
  await graphOptionsButton().click();
  await page.locator('.gmenu').first().waitFor({ state: 'visible' });
  await settle(400);
}, { close: leaveSmartView });
scene('graph', 'graph-columns-popup', async () => {
  await graphOptionsButton().click();
  await menuItem(/^Columns…/).click();
  await settle(700);
}, { close: closeAll });

// ── zoom at 150 % and 200 %, column header focus ──
for (const pct of [150, 200]) {
  const reset = async () => { await call('stores/zoomStore.ts', 'resetZoom'); await settle(500); };
  scene('settings', `tab-appearance-zoom-${pct}`, async (v) => { await zoomRealWindow(v, pct); await openModalDirect('settings', 'appearance'); await settle(600); },
    { variants: ['dark', 'light'], shotScale: 'device', close: async () => { await closeOverlays(); await reset(); } });
  scene('dialogs', `init-repository-zoom-${pct}`, async (v) => { await zoomRealWindow(v, pct); await palette('New repository…'); await settle(900); },
    { variants: ['dark', 'light'], shotScale: 'device', close: async () => { await closeOverlays(); await reset(); } });
}
scene('graph', 'focus-column-header', async () => {
  await page.keyboard.press('Tab');
  await page.locator('.gr-header .gr-h-cell[tabindex="0"]').first().focus();
  await settle(250);
}, { focusScene: true });

// ── conflicts, settings layout, undo (appended so earlier numbers stay) ──
// The AI form's unsaved-changes guard, asked by Done.
scene('settings', 'ai-form-dirty-done-guard', async () => {
  await openAiForm('Google Gemini');
  await page.locator('.modal-frame').getByRole('button', { name: 'Done', exact: true }).last().click();
  await page.locator('[role=alertdialog]').waitFor({ timeout: 5000 });
  await settle(400);
}, { close: leaveAiForm });
// A feature branch with no open parent pull request: the form proposes no stack.
scene('integrations', 'pr-create-form-feature-no-parent', async () => {
  await mockHosting({ cmd_list_prs: [], cmd_stack_ancestors: [] });
  await toolbar('Pull requests').click();
  await settle(800);
  await page.locator('.pr-slideover').getByRole('button', { name: /^New/ }).first().click();
  await settle(1500);
}, {
  scroll: '.pr-slideover',
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', 'feature/search']); await toOps(); await refresh(); await settle(800); },
  close: async () => { await leaveHosting(); await unmock('cmd_stack_ancestors'); },
  after: leaveOps,
});
// Stash is refused while a merge waits for its commit; the reason is its tooltip.
scene('workingtree', 'stash-refused-during-merge', async () => {
  await toolbar('Stash').hover({ force: true });
  await settle(1200);
}, { keepPointer: true, tooltip: true, before: conflictState(mergeConflict), after: leaveOps });
// INT9-1: a toast raised over a modal sits above its footer.
scene('shell', 'toast-above-modal-footer', async () => {
  await toolbar('New branch').click();
  await dialog().locator('input').first().fill('feature/toast-demo');
  await showToasts();
  await page.evaluate(async (url) => { (await window.__appImport(url)).showToast('Fetch failed', 'error', 'origin · could not resolve host github.com', undefined, 60000); }, appModule('components/Toast.tsx'));
  await settle(700);
}, { toasts: true, close: async () => { await clearToasts(); await closeOverlays(); } });

// ── Main ────────────────────────────────────────────────────────────────────

try {
  // Setup reloads the page onto the demo repository: slow on a debug build or a busy machine.
  page.setDefaultTimeout(60_000);
  await setup();
  page.setDefaultTimeout(8000);
  for (const s of scenes) await runScene(s);
} finally {
  await cdp.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'capture-log.json'), JSON.stringify(log, null, 2));
  console.log(`\n${log.scenes.length} captures, ${log.failures.length} failures, ${log.pageErrors.length} page errors → ${OUT}`);
  await restore();
  await app.close();
}
