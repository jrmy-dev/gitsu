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
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZES[v.size], deviceScaleFactor: 1, mobile: false });
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, v.theme);
  await settle(250);
}

/** Hides the user's own tabs (and their entries in the tab list menu). */
async function hideOwnerTabs() {
  await page.evaluate((paths) => {
    const norm = (s) => s.replace(/\\/g, '/').toLowerCase();
    const own = paths.map(norm);
    for (const tab of document.querySelectorAll('.repo-tab')) {
      const t = norm(tab.getAttribute('title') ?? '');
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
  await page.getByRole('menu').getByRole(/^(Ignore|Wrap|Inline)/.test(String(menuName)) ? 'menuitemcheckbox' : 'menuitem', { name: menuName }).click();
}

async function closeOverlays() {
  for (let i = 0; i < 6; i++) {
    const open = await page.locator('[role=dialog], [role=alertdialog], .gmenu, .pr-slideover, .popover, [role=menu], [role=listbox]').count();
    if (!open) break;
    await page.keyboard.press('Escape');
    await settle(150);
  }
}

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
async function unmock(...cmds) {
  if (!(await page.evaluate(() => !!window.__auditMocks))) await page.evaluate(MOCK_BOOT);
  await page.evaluate((cmds) => {
    if (!cmds.length) window.__auditMocks = {};
    for (const c of cmds) delete window.__auditMocks[c];
    sessionStorage.setItem('__auditMocks', JSON.stringify(window.__auditMocks));
  }, cmds);
}

/** Terminal shells outlive a page reload: end the ones opened in the demo repositories first. */
function closeTerminals() {
  return page.evaluate(async (url) => { const t = await import(url); for (const s of t.terminalSessions()) await t.closeSession(s.id).catch(() => {}); }, '/src/stores/terminalStore.ts').catch(() => {});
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
    (await import(url)).setOpenRepos(prev => prev.filter(r => !own.has(norm(r.path))));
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
      await s.open(v);
      await hideOwnerTabs();
      if (!s.keepPointer) await page.mouse.move(SIZES[v.size].width - 2, SIZES[v.size].height - 2);
      await settle(s.settle ?? 350);
      await recordToasts();
      await page.screenshot({ path: file, scale: s.shotScale ?? 'css' });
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

  await cdp.send('Page.enable');
  saved.mockScript = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK_BOOT })).identifier;
  await page.evaluate(() => sessionStorage.removeItem('__auditMocks'));
  await page.evaluate(MOCK_BOOT);

  // Recent / favorite lists show the demo repositories, not the user's.
  const lib = [fx.repo, fx.ops, fx.empty, path.join(ROOT, 'ui-kit')].map(p => ({ path: slash(p), name: path.basename(p) }));
  await page.evaluate((lib) => {
    localStorage.setItem('gitsu_recent_repos', JSON.stringify(lib));
    localStorage.setItem('gitsu_favorite_repos', JSON.stringify(lib.slice(0, 2)));
    localStorage.removeItem('gitsu_project_folders');
    localStorage.removeItem('gitsu_project_scans');
    localStorage.removeItem('gitsu_recently_closed_tabs');
  }, lib);

  for (const [key, p] of [['gone', fx.gone], ['empty', fx.empty], ['ops', fx.ops]]) {
    repoIds[key] = (await invoke('cmd_register_repo', { path: slash(p) })).id;
  }
  ({ id: repoIds.aurora } = await openRepoInApp(app, fx.repo));
  await installStyles();
  fs.rmSync(fx.gone, { recursive: true, force: true });
}

async function restore() {
  await closeTerminals();
  await unmock().catch(() => {});
  if (saved.mockScript) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: saved.mockScript }).catch(() => {});
  await page.evaluate(() => sessionStorage.removeItem('__auditMocks')).catch(() => {});
  for (const id of Object.values(repoIds)) await invoke('cmd_close_repo', { repoId: id }).catch(() => {});
  if (saved.active) await invoke('cmd_set_active_repo', { repoId: saved.active }).catch(() => {});
  if (saved.settings) {
    const current = await invoke('cmd_get_settings').catch(() => null);
    if (JSON.stringify(current) !== JSON.stringify(saved.settings)) await invoke('cmd_save_settings', { settings: saved.settings }).catch(e => console.log('settings restore failed', e));
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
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
  await page.evaluate(async ([url, name, props]) => (await import(url)).openModal(name, props), [appModule('stores/appStore.ts'), name, props]);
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
  await page.evaluate(async ([url, id]) => (await import(url)).switchRepo(id), [appModule('stores/repoStore.ts'), repoIds[key]]);
  await settle(1200);
}

/** Calls an export of an app module in the page (`stores/repoStore.ts`, `setActiveRepoId`, …args). */
function call(mod, fn, ...args) {
  return page.evaluate(async ([url, fn, args]) => {
    const m = await import(url);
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
    cmd_get_remotes: [{ name: 'origin', url: GH_REMOTE, push_url: null }],
    cmd_is_provider_authenticated: githubOnly(true, false),
    cmd_get_provider_user: githubOnly(USER, null),
    cmd_list_prs: PRS,
    cmd_branch_prs: [],
    cmd_pr_detail: PR_DETAIL,
    cmd_pr_files: { diff: git(fx.repo, ['diff', 'v1.1.0', 'v1.2.0']), files: 4, truncated: false },
    cmd_pr_metadata: { users: [{ login: 'maya-chen', name: 'Maya Chen' }, { login: 'leo-martins', name: 'Leo Martins' }], labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'ui', color: '0e8a16' }], milestones: [{ id: '1', title: '1.3' }] },
    cmd_pr_templates: [],
    cmd_list_issues: ISSUES,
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
scene('shell', 'tab-tooltip', async () => { await page.locator('.repo-tab.active').hover(); await settle(1500); }, { keepPointer: true });
scene('shell', 'toolbar-tooltip', async () => { await toolbar('Push').hover(); await settle(900); }, { keepPointer: true });
scene('shell', 'toolbar-tooltip-disabled', async () => { await toolbar('Resolve conflicts').hover({ force: true }); await settle(900); }, { keepPointer: true });
scene('shell', 'toolbar-more-sync-menu', async () => { await toolbar('More sync options').click(); await settle(300); });
scene('shell', 'branch-switcher', async () => { await page.locator('.branch-pill').click(); await settle(500); });
scene('shell', 'branch-switcher-no-match', async () => {
  await page.locator('.branch-pill').click();
  await page.locator('.bsw-input').fill('zzz-nothing');
  await settle(300);
});
scene('shell', 'statusbar-hover-push', async () => { await page.locator('.sb-sync-btn').first().hover(); await settle(900); }, { keepPointer: true });
scene('shell', 'activity-panel', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await settle(600);
}, { close: async () => { await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
scene('shell', 'activity-panel-expanded', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await settle(500);
  await page.locator('.activity-row button.activity-line').first().click().catch(() => {});
  await settle(300);
}, { close: async () => { await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
scene('shell', 'activity-panel-no-match', async () => {
  await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click();
  await page.locator('.activity-search').fill('zzz-nothing');
  await settle(300);
}, { close: async () => { await page.locator('.activity-search').fill(''); await page.locator('.sb-terminal-toggle', { hasText: 'Activity' }).click(); } });
scene('shell', 'command-palette', async () => { await page.keyboard.press('Control+p'); await settle(400); });
scene('shell', 'command-palette-query', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('branch'); await settle(400); });
scene('shell', 'command-palette-disabled-items', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('gitflow'); await settle(400); });
scene('shell', 'command-palette-no-results', async () => { await page.keyboard.press('Control+p'); await page.locator('[role=dialog] input').first().fill('zzqqxx'); await settle(400); });
scene('shell', 'command-palette-picker-checkout', async () => { await palette('Checkout branch…'); });
scene('shell', 'command-palette-picker-theme', async () => { await palette('Switch theme…'); });
scene('shell', 'command-palette-picker-file', async () => { await palette('File history…'); });
scene('shell', 'command-palette-picker-commit', async () => { await palette('Go to commit…'); });
scene('shell', 'keyboard-shortcuts', async () => { await palette('Keyboard shortcuts'); }, { scroll: '[role=dialog]' });
scene('shell', 'whats-new', async () => { await palette("What's new"); }, { scroll: '[role=dialog]' });
scene('shell', 'toasts-all-kinds', async () => {
  await showToasts();
  await page.evaluate(async (url) => {
    const { showToast } = await import(url);
    showToast('Pushed main to origin', 'success', 'aurora · 2 commits', undefined, 60000);
    showToast('Fetch failed', 'error', 'origin · could not resolve host github.com', 'fatal: unable to access \'https://github.com/aurora-dev/aurora.git/\': Could not resolve host: github.com', 60000);
    showToast('Live refresh unavailable', 'warn', 'aurora · checked every 5 s instead', undefined, 60000);
    showToast('Copied 4dd97ab', 'info', undefined, undefined, 60000);
    showToast('The pre-commit hook failed with a very long title that goes on and on to test wrapping', 'warn', 'aurora · exit code 1', 'lint-staged: 3 problems\nsrc/search/index.ts:12  error  Unexpected any', 60000);
  }, appModule('components/Toast.tsx'));
  await settle(500);
}, { toasts: true, close: async () => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); } });
scene('shell', 'toast-output-open', async () => {
  await showToasts();
  await page.evaluate(async (url) => {
    (await import(url)).showToast('The pre-commit hook failed', 'warn', 'aurora · exit code 1', 'lint-staged: 3 problems\nsrc/search/index.ts:12:5  error  Unexpected any. Specify a different type  @typescript-eslint/no-explicit-any\nsrc/search/index.ts:30:1  error  Missing return type\n', 60000);
  }, appModule('components/Toast.tsx'));
  await settle(300);
  await page.locator('.toast-detail summary').last().click();
  await settle(300);
}, { toasts: true, close: async () => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); } });
scene('shell', 'update-banner-available', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: '1.0.0', current: '0.2.0', notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-downloading', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: '1.0.0', current: '0.2.0', notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await call('stores/updateStore.ts', 'setInstallPhase', 'downloading');
  await call('stores/updateStore.ts', 'setInstallProgress', 0.42);
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setInstallPhase', 'idle'); await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-error', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: '1.0.0', current: '0.2.0', notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
  await call('stores/updateStore.ts', 'setInstallPhase', 'error');
  await call('stores/updateStore.ts', 'setInstallError', 'signature verification failed: the update is not signed by the expected key');
  await settle(300);
}, { close: async () => { await call('stores/updateStore.ts', 'setInstallPhase', 'idle'); await call('stores/updateStore.ts', 'setInstallError', null); await call('stores/updateStore.ts', 'setAvailableUpdate', null); } });
scene('shell', 'update-banner-ready', async () => {
  await call('stores/updateStore.ts', 'setAvailableUpdate', { version: '1.0.0', current: '0.2.0', notes: 'Fixes', date: null, url: 'https://github.com/jrmy-dev/gitsu/releases', can_install: true });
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
scene('shell', 'missing-repo-toolbar-tooltip', async () => { await switchTo('gone'); await toolbar('Fetch').hover({ force: true }); await settle(900); }, { keepPointer: true, close: toAurora });
scene('shell', 'empty-repo', async () => { await switchTo('empty'); }, { close: toAurora });
scene('shell', 'empty-repo-sidebar-expanded', async () => { await switchTo('empty'); await expandSidebar(); }, { close: async () => { await expandSidebar(false); await call('stores/repoStore.ts', 'setSidebarSections', { local: true, remotes: true, prs: false, tags: false, stash: false, worktrees: false, submodules: false, lfs: false }); await toAurora(); } });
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
  { id: 'ws1', name: 'Aurora', color: '#e5484d', icon: null, created_at: hours(500), updated_at: hours(4), repos: [
    { path: slash(fx.repo), name: 'aurora', color: '#e5484d', added_at: hours(500) },
    { path: slash(fx.ops), name: 'ops', color: '#3e63dd', added_at: hours(400) },
    { path: slash(path.join(ROOT, 'ui-kit')), name: 'ui-kit', color: '#30a46c', added_at: hours(300) },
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
scene('shell', 'zoomed-in-125', async () => {
  await page.keyboard.press('Control+=');
  await page.keyboard.press('Control+=');
  await settle(800);
}, { shotScale: 'device', close: async () => { await page.keyboard.press('Control+0'); await settle(500); } });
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
  await page.evaluate(async (url) => { const r = await import(url); r.runAction(r.getAction('graph.parent')); }, appModule('actions/registry.ts')).catch(() => {});
  await settle(400);
}, { close: closeAll });
scene('graph', 'author-filter', async () => { await page.locator('.author-filter button.scope-btn').click(); await settle(700); });
scene('graph', 'author-filter-no-match', async () => { await page.locator('.author-filter button.scope-btn').click(); await page.locator('.author-filter-input').fill('zzz'); await settle(300); });
scene('graph', 'author-filter-applied', async () => {
  await page.locator('.author-filter button.scope-btn').click();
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
scene('graph', 'commit-details-modal', async () => { await row('filter and highlight results').dblclick(); await settle(1200); }, { scroll: '[role=dialog]', close: closeAll });
scene('graph', 'commit-details-merge', async () => { await row("Merge branch 'feature/charts'").dblclick(); await settle(1200); }, { close: closeAll });
scene('graph', 'commit-signature-panel', async () => {
  await selectCommit('filter and highlight results');
  await page.locator('.dv .sig-badge').first().click();
  await settle(300);
}, { close: closeAll });
scene('graph', 'diff-inline', async () => {
  await selectCommit('filter and highlight results');
  await page.locator('.dv-files .dv-file', { hasText: 'index.ts' }).first().click();
  await settle(900);
}, { close: closeAll });
scene('graph', 'diff-split', async () => {
  await selectCommit('euro prices');
  await page.locator('.dv-toolbar').getByRole('button', { name: 'Split', exact: true }).click();
  await settle(700);
}, { close: async () => { await page.locator('.dv-toolbar').getByRole('button', { name: 'Inline', exact: true }).click().catch(() => {}); await closeAll(); } });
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
  await toolbarAction({ name: 'Blame', exact: true }, 'Inline blame');
  await settle(900);
}, { close: async () => { await toolbarAction({ name: 'Blame', exact: true }, 'Inline blame').catch(() => {}); await closeAll(); } });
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
  await toolbarAction(/^Restore/, 'Restore…');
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
  const lines = page.locator('.fv-line-no, .fv-gutter-line, .fv .ln, .fv-code .line-number');
  if (await lines.count()) { await lines.nth(4).click(); await lines.nth(8).click({ modifiers: ['Shift'] }); }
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
scene('graph', 'focus-graph-rows', async () => { await selectCommit('tighter spacing'); await tabThrough(2, '.gr-row.selected'); }, { close: closeAll });
scene('graph', 'focus-filter-bar', async () => { await tabThrough(3, '.app-center'); });

// Sidebar row menus (branches, remotes, tags, stashes, worktrees, submodules, LFS, GitFlow).
const withSections = (open) => async (v) => { await expandSidebar(); await open(v); };
const collapseSections = async () => { await closeOverlays(); await call('stores/repoStore.ts', 'setSidebarSections', { local: true, remotes: true, prs: false, tags: false, stash: false, worktrees: false, submodules: false, lfs: false, gitflow: false }); };
scene('graph', 'sidebar-menu-local-branch', withSections(async () => { await rclick(sbRow('sidebar-branch-row', 'feature/pricing')); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-head-branch', withSections(async () => { await rclick(page.locator('.sidebar-branch-row', { hasText: /^\s*main/ }).first()); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-multi-branch', withSections(async () => {
  await sbRow('sidebar-branch-row', 'feature/auth').click({ modifiers: ['Control'] });
  await sbRow('sidebar-branch-row', 'feature/charts').click({ modifiers: ['Control'] });
  await rclick(sbRow('sidebar-branch-row', 'feature/charts'));
}), { close: async () => { await closeOverlays(); await page.keyboard.press('Escape'); await collapseSections(); } });
scene('graph', 'sidebar-menu-remote-group', withSections(async () => { await rclick(page.locator('.sidebar-remote-group').first()); }), { close: collapseSections });
scene('graph', 'sidebar-menu-remote-branch', withSections(async () => { await rclick(page.locator('.sidebar-remote-row', { hasText: 'feature/charts' }).first()); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-tag', withSections(async () => { await rclick(sbRow('sidebar-tag-row', 'v1.2.0')); }), { scroll: '.sb-ctx-menu', close: collapseSections });
scene('graph', 'sidebar-menu-stash', withSections(async () => { await rclick(page.locator('.sidebar-stash-row').first()); }), { close: collapseSections });
scene('graph', 'sidebar-menu-worktree', withSections(async () => { await rclick(page.locator('.sidebar-worktree-row').first()); }), { close: collapseSections });
scene('graph', 'sidebar-row-tooltip', withSections(async () => { await sbRow('sidebar-branch-row', 'feature/dark-mode').hover(); await settle(1400); }), { keepPointer: true, close: collapseSections });
scene('graph', 'sidebar-menu-submodule', async () => { await toOps(); await expandSidebar(); await rclick(page.locator('.sidebar-submodule-row').first()); }, { close: async () => { await collapseSections(); await toAurora(); } });
scene('graph', 'sidebar-menu-lfs-pattern', async () => { await toOps(); await expandSidebar(); await rclick(page.locator('.sidebar-lfs-pattern').first()); }, { close: async () => { await collapseSections(); await toAurora(); } });
scene('graph', 'sidebar-ops-sections', async () => { await toOps(); await expandSidebar(); }, { scroll: '.sidebar-scroll', close: async () => { await collapseSections(); await toAurora(); } });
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
}, { close: async () => { await closeOverlays(); await page.locator('.staging-panel').getByRole('button', { name: 'List', exact: true }).first().click(); } });
scene('workingtree', 'staging-filter-no-match', async () => { await page.locator('input[aria-label="Filter files"]').first().fill('zzz'); await settle(300); },
  { close: async () => { await page.locator('input[aria-label="Filter files"]').first().fill(''); } });
scene('workingtree', 'file-menu-unstaged', async () => { await rclick(fileRow('index.ts', 'unstaged')); }, { scroll: '.wt-menu' });
scene('workingtree', 'file-menu-untracked', async () => { await rclick(fileRow('fuzzy.test.ts', 'unstaged')); }, { scroll: '.wt-menu' });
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
  await page.locator('.dv-toolbar').getByRole('button', { name: 'Split', exact: true }).click();
  await settle(600);
}, { close: async () => { await page.locator('.dv-toolbar').getByRole('button', { name: 'Inline', exact: true }).click().catch(() => {}); await clearSelection(); } });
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
}, { close: resetComposer });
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
  await dialog().getByRole('button', { name: /Preview/ }).click();
  await settle(1200);
}, { scroll: '[role=dialog]' });
scene('workingtree', 'merge-dialog', async () => { await toolbar('Merge').click(); await settle(700); });
scene('workingtree', 'merge-dialog-branch-chosen', async () => {
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('feature/pricing').catch(() => {});
  await settle(1500);
});
scene('workingtree', 'merge-dialog-fast-forward', async () => {
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('origin/main').catch(() => {});
  await settle(1500);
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
  await page.locator('.gr-multi-bar').getByRole('button', { name: /Pick…/ }).click();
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
    for (let i = 0; i < 12; i++) {
      const bad = page.getByRole('button', { name: 'Bad', exact: true });
      if (!(await bad.isVisible().catch(() => false))) break;
      await bad.click().catch(() => {});
      await settle(900);
    }
    await settle(800);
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
  await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).first().click();
  await page.locator('.conflict-chip', { hasText: 'Ours' }).click();
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-tool', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).first().click();
  await page.locator('.conflict-chip', { hasText: 'Merge' }).click();
  await page.getByRole('button', { name: 'A then B', exact: true }).waitFor({ timeout: 15_000 });
  await settle(900);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'merge-tool-output-edited', async () => {
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).first().click();
  await page.locator('.conflict-chip', { hasText: 'Merge' }).click();
  await page.getByRole('button', { name: 'A then B', exact: true }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'A then B', exact: true }).click();
  await settle(700);
}, { before: conflictState(mergeConflict), after: leaveOps });
scene('workingtree', 'conflict-ai-suggestions', async () => {
  await mockAI({ cmd_ai_conflict_suggest: {
    hunks: [{ index: 0, ours: "  { id: 'business', name: 'Business', monthly: 27, seats: 50 },\n", base: "  { id: 'business', name: 'Business', monthly: 29, seats: 50 },\n", theirs: "  { id: 'business', name: 'Business', monthly: 29, seats: 50 },\n  { id: 'enterprise', name: 'Enterprise', monthly: 99, seats: 500 },\n", block: '', before: '', after: '' }],
    suggestions: [{ index: 0, resolution: "  { id: 'business', name: 'Business', monthly: 27, seats: 50 },\n  { id: 'enterprise', name: 'Enterprise', monthly: 99, seats: 500 },\n", explanation: 'Keep the euro price from main and the new enterprise plan from the branch.', confidence: 'high' }],
  } });
  await toolbar('Resolve').click();
  await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).first().click();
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
scene('workingtree', 'gitflow-init', async () => { await toOps(); await palette('GitFlow: Initialize / settings…'); await settle(600); }, { close: async () => { await closeOverlays(); await toAurora(); } });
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
scene('workingtree', 'focus-staging', async () => { await tabThrough(4, '.app-right'); });
scene('workingtree', 'focus-composer', async () => { await page.locator('.composer-subject-input').focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });

// ── settings ──
const SETTINGS_TABS = ['appearance', 'editor', 'graph', 'terminal', 'agents', 'general', 'git', 'gitconfig', 'signing', 'tools', 'ssh', 'ai', 'accounts', 'shortcuts', 'about'];
for (const tab of SETTINGS_TABS) {
  scene('settings', `tab-${tab}`, async () => { await openModalDirect('settings', tab); await settle(900); }, { scroll: '.modal-body' });
}
scene('settings', 'appearance-custom-date', async () => {
  await openModalDirect('settings', 'appearance');
  await page.locator('[aria-label="Date format"]').selectOption('custom').catch(() => {});
  await settle(400);
}, { scroll: '.modal-body', close: async () => { await page.locator('[aria-label="Date format"]').selectOption(saved.settings.date_format ?? 'relative').catch(() => {}); await closeOverlays(); } });
scene('settings', 'general-autofetch-invalid', async () => {
  await openModalDirect('settings', 'general');
  await page.locator('#settings-autofetch').fill('10');
  await settle(400);
});
scene('settings', 'git-default-branch-invalid', async () => {
  await openModalDirect('settings', 'git');
  await page.getByLabel(/Default base branch|Default branch/).first().fill('bad..name').catch(() => {});
  await settle(500);
}, { close: async () => { await page.getByLabel(/Default base branch|Default branch/).first().fill(saved.settings.default_branch ?? 'main').catch(() => {}); await settle(500); await closeOverlays(); } });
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
  await mock({ plugin_updater_check: null });
  await openModalDirect('settings', 'about');
  await page.locator('.modal-body').getByRole('button', { name: /Check for updates/ }).click().catch(() => {});
  await settle(1500);
}, { close: async () => { await closeOverlays(); await unmock('plugin_updater_check'); } });
scene('settings', 'reset-all-confirm', async () => {
  await openModalDirect('settings', 'appearance');
  await page.locator('.settings-reset-btn').click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await closeOverlays(); } });
scene('settings', 'repo-settings', async () => { await palette('Repository settings…'); await settle(800); }, { scroll: '.modal-body' });
scene('settings', 'repo-settings-from-sidebar', async () => { await page.locator('.sidebar-repo-settings').click(); await settle(800); });
scene('settings', 'ai-provider', async () => { await mockAI(); await palette('AI provider settings…'); await settle(1000); }, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-provider-not-configured', async () => {
  await mockAI({ cmd_get_ai_settings: { provider: 'openai', model: '', base_url: null, template: null, has_key: false } });
  await palette('AI provider settings…');
  await settle(1000);
}, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-provider-test-failed', async () => {
  await mockAI({ cmd_test_ai_connection: { __error: '401 Unauthorized: invalid API key' } });
  await palette('AI provider settings…');
  await settle(800);
  await page.locator('[role=dialog]').getByRole('button', { name: /Test connection/ }).click().catch(() => {});
  await settle(1000);
}, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'ai-message-styles', async () => { await mockAI(); await palette('AI: Message styles and instructions…'); await settle(1000); }, { scroll: '.modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('settings', 'focus-settings-nav', async () => { await openModalDirect('settings', 'appearance'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });
scene('settings', 'focus-settings-content', async () => { await openModalDirect('settings', 'general'); await page.locator('#settings-autofetch').focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });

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
scene('integrations', 'issues', async () => { await mockHosting(); await palette('Issues…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'issue-detail', async () => {
  await mockHosting();
  await palette('Issues…');
  await settle(1200);
  await page.locator('[role=dialog]').getByText('Search should tolerate typos').first().click();
  await settle(1200);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'issue-new', async () => { await mockHosting(); await palette('New issue…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockHosting(); } });
scene('integrations', 'issues-not-connected', async () => { await mockHosting({ cmd_is_provider_authenticated: false }); await palette('Issues…'); await settle(1200); },
  { toasts: true, close: async () => { await closeOverlays(); await unmockHosting(); } });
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
  await page.getByRole('button', { name: 'Compose commits', exact: true }).first().click();
  await page.locator('.ai-file-path').first().waitFor({ timeout: 10_000 });
  await settle(900);
}, { scroll: '[role=dialog] .modal-body', close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-compose-error', async () => {
  await mockAI({ cmd_ai_compose_prepare: { __error: 'Could not propose commits: the model answer was not valid JSON' } });
  await page.getByRole('button', { name: 'Compose commits', exact: true }).first().click();
  await settle(1500);
}, { close: async () => { await closeOverlays(); await unmockAI(); } });
scene('integrations', 'ai-recompose', async () => { await mockAI(); await palette('AI: Recompose unpushed commits…'); await settle(1500); }, { close: async () => { await closeOverlays(); await unmockAI(); } });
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
scene('integrations', 'terminal-git-completion', async () => {
  await toolbar('Terminal').click();
  await page.locator('.xterm').click();
  await page.locator('.xterm-rows', { hasText: /[>$#]\s*$/m }).waitFor({ timeout: 30_000 }).catch(() => {});
  await page.keyboard.type('git che');
  await settle(1000);
}, { close: async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Control+c'); await toolbar('Terminal').click(); } });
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
  await settle(900);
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
scene('dialogs', 'clone-account-browser', async () => {
  await mockHosting();
  await palette('Clone repository…');
  await settle(1500);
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
  await page.locator('.sb-ctx-menu').getByText(/^Delete…|^Delete$/).first().click();
  await settle(400);
});
scene('dialogs', 'delete-branch-and-remote-confirm', async () => {
  await rclick(sbRow('sidebar-branch-row', 'feature/dark-mode'));
  await page.locator('.sb-ctx-menu').getByText(/^Delete local and /).first().click();
  await settle(400);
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
  await page.getByRole('menuitem', { name: /hard/ }).click();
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
scene('dialogs', 'undo-confirm', async () => { await toolbar('Undo').click(); await settle(400); });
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
scene('dialogs', 'credential-notice', async () => {
  await call('stores/credentialPrompts.ts', 'receiveRequest', { id: 'audit-7', notice: true, kind: 'unknown_host_key', host: 'github.com', port: 22, key_type: 'ssh-ed25519', fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU', other_key_types: [] });
  await settle(500);
}, { close: async () => { await call('stores/credentialPrompts.ts', 'closeRequest', 'audit-7'); } });
scene('dialogs', 'trust-repository-confirm', async () => {
  await page.evaluate(async (url) => { (await import(url)).confirm({
    title: 'Trust this repository?',
    message: 'This folder belongs to another user, so Git refuses to open it until you trust it. Trusting adds it to safe.directory in your global Git config (for this folder only). Only trust repositories whose content you trust: their configuration can run commands.',
    detail: 'D:/shared/aurora\nrepository path \'D:/shared/aurora/\' is not owned by current user',
    confirmLabel: 'Trust and open',
  }); }, appModule('components/ConfirmDialog.tsx'));
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); } });
scene('dialogs', 'focus-dialog-new-branch', async () => { await toolbar('New branch').click(); await settle(300); await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await settle(250); });
scene('dialogs', 'focus-confirm', async () => { await toolbar('Undo').click(); await settle(300); await page.keyboard.press('Tab'); await settle(250); });

// ── extra states ──
scene('shell', 'tab-group-worktrees', async () => { await hideOwnerTabs(); await settle(300); }, {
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
scene('dialogs', 'publish-branch-confirm', async () => { await toolbar('Push').click(); await settle(600); }, {
  before: async () => { opsReset(); git(fx.ops, ['checkout', '-q', '-b', 'audit/publish']); await toOps(); await refresh(); await settle(800); },
  after: async () => { await leaveOps(); try { git(fx.ops, ['branch', '-D', 'audit/publish']); } catch {} },
});
scene('dialogs', 'delete-workspace-confirm', async () => {
  await mock({ cmd_list_workspaces: WORKSPACES() });
  await call('stores/repoLibrary.ts', 'loadWorkspaces');
  await page.locator('.repo-tab-new[aria-label="Repository management"]').click();
  await settle(800);
  await page.locator('.rm-ws-card').first().getByRole('button', { name: 'Delete' }).click();
  await settle(400);
}, { close: async () => { await page.locator('.confirm-cancel').click().catch(() => {}); await call('stores/repoLibrary.ts', 'setManagementOpen', false); } });

// ── Main ────────────────────────────────────────────────────────────────────

try {
  await setup();
  for (const s of scenes) await runScene(s);
} finally {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'capture-log.json'), JSON.stringify(log, null, 2));
  console.log(`\n${log.scenes.length} captures, ${log.failures.length} failures, ${log.pageErrors.length} page errors → ${OUT}`);
  await restore();
  await app.close();
}
