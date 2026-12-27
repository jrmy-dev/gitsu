// Records the short demo shown at the top of the README from the real app and the
// showcase repository: docs/assets/demo.mp4 and docs/assets/demo.gif.
// Run: pnpm demo   (Windows; same requirements as pnpm e2e, plus ffmpeg on PATH)
//
// CDP input draws no mouse pointer, so the page gets a fake cursor that follows the
// synthetic mouse events. Frames come from Page.startScreencast, which only sends a
// frame when pixels change: each frame keeps its timestamp and ffmpeg holds it until
// the next one, instead of assuming a fixed frame rate.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, openRepoInApp } from './harness.mjs';
import { git } from './fixture.mjs';
import { buildShowcase } from './showcase.mjs';

const OUT = path.resolve('docs/assets');
const VIEWPORT = { width: 1280, height: 720 };
const SCALE = 1.5;
const FRAMES = path.join(os.tmpdir(), 'gitsu-demo-frames');
// Outside the user profile, so no personal path shows in the window.
const ROOT = path.join(path.parse(os.tmpdir()).root, 'gitsu-shots');

const fx = buildShowcase(ROOT);
const app = await launchApp();
const { page } = app;
const cdp = await page.context().newCDPSession(page);

const toolbar = (name) => page.locator(`.toolbar button[aria-label^="${name}"]`).first();
const dialog = () => page.locator('[role=dialog]').last();
const settle = (ms = 500) => page.waitForTimeout(ms);
const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

async function closeOverlays() {
  for (let i = 0; i < 4 && await page.locator('[role=dialog], [role=alertdialog], .gmenu, .pr-slideover').count(); i++) {
    await page.keyboard.press('Escape');
    await settle(200);
  }
}

let cursorStyle;
async function installCursor() {
  cursorStyle = await page.addStyleTag({ content: `
    .repo-tab:not(.active) { display: none !important; }
    #demo-cursor { position: fixed; left: 0; top: 0; width: 22px; height: 22px; z-index: 2147483647;
      pointer-events: none; transform: translate(-100px, -100px); }
    #demo-cursor svg { position: absolute; left: 0; top: 0; filter: drop-shadow(0 1px 2px rgba(0,0,0,.6)); }
    #demo-cursor .pulse { position: absolute; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%;
      border: 2px solid #ff6a3d; opacity: 0; }
    #demo-cursor.down .pulse { animation: demo-pulse .45s ease-out; }
    @keyframes demo-pulse { from { opacity: .9; transform: scale(.3); } to { opacity: 0; transform: scale(1.6); } }
  ` });
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'demo-cursor';
    el.innerHTML = '<div class="pulse"></div><svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 1.5 L2 18 L6.5 13.8 L9.6 20.5 L12.6 19.2 L9.6 12.6 L15.6 12.6 Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    document.body.appendChild(el);
    const move = (e) => { el.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`; };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mousedown', (e) => {
      move(e);
      el.classList.remove('down');
      void el.offsetWidth;
      el.classList.add('down');
    }, true);
  });
}

let mouse = { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
// Paced by the clock, not by a step count: each CDP round trip takes a variable time.
async function glide(x, y, ms = 550) {
  const from = { ...mouse };
  const start = Date.now();
  for (let t = 0; t < 1;) {
    t = Math.min(1, (Date.now() - start) / ms);
    const k = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    await page.waitForTimeout(8);
  }
  mouse = { x, y };
}

async function pointAt(locator, { dx = 0.5, dy = 0.5, ms } = {}) {
  await locator.waitFor({ timeout: 15_000 });
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  await glide(box.x + box.width * dx, box.y + box.height * dy, ms);
}

async function clickOn(locator, opts = {}) {
  await pointAt(locator, opts);
  await settle(150);
  await page.mouse.down();
  await page.mouse.up();
}

async function wheel(dy, ticks) {
  for (let i = 0; i < ticks; i++) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(40);
  }
}

/** Keeps screencast frames on disk with their timestamps; paused spans are cut out. */
function recorder() {
  fs.rmSync(FRAMES, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  const frames = [];
  let latest = null;
  let recording = false;
  let n = 0;
  const now = () => Date.now() / 1000;
  const keep = (file) => frames.push({ file, t: now() });

  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const file = path.join(FRAMES, `f${String(n++).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    latest = file;
    if (recording) keep(file);
  });

  return {
    async start() {
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: VIEWPORT.width * SCALE, maxHeight: VIEWPORT.height * SCALE, everyNthFrame: 1 });
      await settle(400);
    },
    resume() {
      recording = true;
      if (latest) keep(latest);
    },
    pause() {
      frames.push({ file: null, t: now() });
      recording = false;
    },
    async stop() {
      if (recording) this.pause();
      await cdp.send('Page.stopScreencast').catch(() => {});
      return frames;
    },
  };
}

function encode(frames) {
  const lines = [];
  let last = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f.file) continue;
    const next = frames[i + 1];
    const duration = Math.min(4, Math.max(0.01, (next ? next.t : f.t + 1) - f.t));
    // Relative to list.txt, so no path (and no quote in a user name) needs escaping.
    lines.push(`file '${path.basename(f.file)}'`, `duration ${duration.toFixed(3)}`);
    last = f.file;
  }
  if (!last) throw new Error('No screencast frame was captured');
  // The concat demuxer ignores the duration of the last entry unless the file is listed again.
  lines.push(`file '${path.basename(last)}'`);
  const list = path.join(FRAMES, 'list.txt');
  fs.writeFileSync(list, lines.join('\n') + '\n');

  const mp4 = path.join(OUT, 'demo.mp4');
  const gif = path.join(OUT, 'demo.gif');
  const ffmpeg = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...args], { stdio: 'inherit' });
  ffmpeg(['-vf', 'fps=30,scale=1280:-2:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
  ffmpeg(['-vf', 'fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', gif]);
  for (const file of [mp4, gif]) console.log(`docs/assets/${path.basename(file)}  ${(fs.statSync(file).size / 1e6).toFixed(2)} MB`);
}

let repoId;
let initialTheme;
let merging = false;
const rec = recorder();
try {
  fs.mkdirSync(OUT, { recursive: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: SCALE, mobile: false });
  ({ id: repoId } = await openRepoInApp(app, fx.repo));
  initialTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await installCursor();
  await closeOverlays();
  await page.mouse.move(mouse.x, mouse.y);
  await settle(1200);

  await rec.start();
  rec.resume();
  await settle(600);

  // ── Scroll the history ──
  const graph = page.locator('.gr-scroll').first();
  await pointAt(graph, { dx: 0.45, dy: 0.55, ms: 700 });
  await wheel(70, 10);
  await settle(700);
  await wheel(-70, 10);
  await settle(500);

  // ── A commit and its diff ──
  await clickOn(page.locator('.gr-row', { hasText: 'filter and highlight results' }).first(), { dx: 0.35 });
  await page.locator('.dv-row', { hasText: 'export interface SearchOptions' }).first().waitFor({ timeout: 15_000 });
  await settle(1300);

  // ── Stage a single line of the working changes ──
  await clickOn(page.locator('.gr-row').first(), { dx: 0.35 });
  await settle(700);
  await clickOn(page.locator('.file-row', { hasText: 'index.ts' }).first(), { dx: 0.3 });
  await settle(800);
  await clickOn(page.locator('.dv-row.add.selectable', { hasText: 'limit: 50' }).first(), { dx: 0.3 });
  await settle(600);
  await clickOn(page.locator('.diff-tool-btn.accent', { hasText: /^Stage 1 line$/ }));
  await settle(1200);

  // ── Off camera: put the working changes aside so the merge can start ──
  rec.pause();
  git(fx.repo, ['stash', 'push', '-q', '-u', '-m', 'search work']);
  await refresh();
  await clickOn(page.locator('.gr-row', { hasText: 'bump to 1.3.0-dev' }).first(), { dx: 0.35 });
  await settle(1200);
  rec.resume();

  // ── Merge feature/pricing and resolve its conflicts ──
  await clickOn(toolbar('Merge'));
  await settle(600);
  await pointAt(dialog().locator('select'), { ms: 500 });
  await dialog().locator('select').selectOption('feature/pricing');
  await settle(600);
  merging = true;
  await clickOn(dialog().getByRole('button', { name: 'Merge', exact: true }));
  // The resolver opens on the conflicted file, in its three-way merge view.
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first().waitFor({ timeout: 15_000 });
  await settle(1400);
  await clickOn(page.getByRole('button', { name: 'Current + Incoming', exact: true }));
  await settle(2000);

  encode(await rec.stop());
} finally {
  await rec.stop().catch(() => {});
  await closeOverlays().catch(() => {});
  if (merging) {
    try { git(fx.repo, ['merge', '--abort']); } catch { /* no merge left to abort */ }
  }
  await page.evaluate((t) => {
    if (t) document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
    document.getElementById('demo-cursor')?.remove();
  }, initialTheme).catch(() => {});
  await cursorStyle?.evaluate((el) => el.remove()).catch(() => {});
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  if (repoId) await app.invoke('cmd_close_repo', { repoId }).catch(() => {});
  await app.close();
}
