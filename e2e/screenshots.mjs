// Regenerates the README screenshots from the real app and a fixture repo,
// so the docs never drift from what users actually see.
// Run: pnpm screenshots   (Windows; same requirements as pnpm e2e)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, openRepoInApp } from './harness.mjs';
import { buildFixture, git } from './fixture.mjs';

const OUT = path.resolve('docs/assets');
const VIEWPORT = { width: 1600, height: 900 };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsu-shots-'));
const fx = buildFixture(root);
const app = await launchApp();
const { page } = app;
const cdp = await page.context().newCDPSession(page);

async function setTheme(theme) {
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await page.waitForTimeout(300);
}

async function capture(name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`docs/assets/${name}.png`);
}

let repoId;
try {
  fs.mkdirSync(OUT, { recursive: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
  ({ id: repoId } = await openRepoInApp(app, fx.demo));
  const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme);

  await page.locator('.gr-row', { hasText: 'api retry' }).first().click();
  await page.waitForTimeout(800);
  await setTheme('dark');
  await capture('graph-dark');
  await setTheme('light');
  await capture('graph-light');
  await setTheme(initialTheme ?? 'dark');
  await page.keyboard.press('Escape');

  git(fx.demo, ['stash', 'push', '-q', '-u', '-m', 'shots']);
  await page.locator('.toolbar button[aria-label^="Merge"]').click();
  await page.locator('[role=dialog]').last().locator('select').selectOption('conflict-branch');
  await page.locator('[role=dialog]').last().getByRole('button', { name: 'Merge', exact: true }).click();
  await page.locator('.conflict-file-row', { hasText: 'conflict.txt' }).first().waitFor({ timeout: 15_000 });
  await page.locator('.conflict-file-row', { hasText: 'conflict.txt' }).first().click();
  await page.waitForTimeout(600);
  await capture('conflicts');
  await page.keyboard.press('Escape');
} finally {
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  if (repoId) await app.invoke('cmd_close_repo', { repoId }).catch(() => {});
  await app.close();
}
