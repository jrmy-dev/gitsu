// End-to-end scenarios against the real app (UI + Rust backend + git).
// Each scenario drives the UI, then checks the repository with the git CLI,
// which is the ground truth a user would trust.
//
// Run: pnpm e2e   (Windows; reuses an app started with CDP or launches one)
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, openRepoInApp } from './harness.mjs';
import { buildFixture, git } from './fixture.mjs';

let app;
let fx;
let page;
let repoId;

const toolbar = (name) => page.locator(`.toolbar button[aria-label^="${name}"]`).first();
const modal = () => page.locator('[role=dialog]').last();

async function waitForGit(check, label, timeout = 15_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { last = check(); if (last) return last; } catch (e) { last = e; }
    await page.waitForTimeout(250);
  }
  throw new Error(`Timed out: ${label} (last: ${last})`);
}

async function toastText() {
  return (await page.locator('.toast').allInnerTexts()).join(' | ');
}

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsu-e2e-'));
  fx = buildFixture(root);
  app = await launchApp();
  page = app.page;
  ({ id: repoId } = await openRepoInApp(app, fx.demo));
}, { timeout: 20 * 60_000 }); // first launch compiles the Rust crate

// A failed scenario must not leave a dialog that blocks the next one.
beforeEach(async () => {
  if (!page) return;
  for (let i = 0; i < 3 && await page.locator('[role=dialog]').count(); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
});

after(async () => {
  if (repoId) await app.invoke('cmd_close_repo', { repoId }).catch(() => {});
  await app?.close();
});

test('graph renders history with refs and lanes', async () => {
  const rows = page.locator('.gr-row');
  assert.ok(await rows.count() >= 10, 'expected the commit list to render');
  await page.locator('.gr-row', { hasText: 'login validation' }).first().waitFor();
  const lines = await page.locator('.graph-canvas .graph-line').count();
  assert.ok(lines > 0, 'expected lane lines in the graph');
  const refs = await page.locator('.gr-refs').allInnerTexts();
  const joined = refs.join(' ');
  for (const name of ['main', 'feature/login', 'v0.2.0']) {
    assert.ok(joined.includes(name), `ref pill ${name} missing`);
  }
});

test('selecting a commit shows its diff', async () => {
  await page.locator('.gr-row', { hasText: 'api retry' }).first().click();
  const body = page.locator('.app-center-body');
  await body.getByText('retry()', { exact: false }).first().waitFor({ timeout: 10_000 });
  const text = await body.innerText();
  assert.ok(text.includes('api.js'), 'changed file should be listed');
  await page.keyboard.press('Escape');
});

test('stage a file and commit from the composer', async () => {
  await page.locator('.file-row', { hasText: 'untracked.txt' }).locator('.file-row-check').click();
  await waitForGit(() => git(fx.demo, ['diff', '--cached', '--name-only']).includes('untracked.txt'), 'untracked.txt staged');

  await page.locator('.composer-subject-input').fill('add notes from e2e');
  await page.locator('.composer-subject-input').press('Control+Enter');
  await waitForGit(() => git(fx.demo, ['log', '-1', '--format=%s']).includes('add notes from e2e'), 'commit created');
  await page.locator('.gr-row', { hasText: 'add notes from e2e' }).first().waitFor();
});

test('create a branch from the toolbar', async () => {
  // Stash leftovers so later checkouts and merges start from a clean tree.
  git(fx.demo, ['stash', 'push', '-q', '-m', 'e2e leftovers']);
  await toolbar('New branch').click();
  await modal().locator('input').first().fill('e2e/branch');
  await modal().locator('input').first().press('Enter');
  await waitForGit(() => git(fx.demo, ['branch', '--list', 'e2e/branch']).includes('e2e/branch'), 'branch created');
  await page.locator('.sidebar-branch-row', { hasText: 'e2e/branch' }).first().waitFor();
});

test('checkout via sidebar double-click', async () => {
  await page.locator('.sidebar-branch-row', { hasText: 'feature/login' }).first().dblclick();
  await waitForGit(() => git(fx.demo, ['branch', '--show-current']) === 'feature/login', 'checked out feature/login');
  await page.locator('.sidebar-branch-row', { hasText: /^\s*main/ }).first().dblclick();
  await waitForGit(() => git(fx.demo, ['branch', '--show-current']) === 'main', 'back on main');
});

test('merge with conflict, resolve with theirs and commit', async () => {
  await toolbar('Merge').click();
  await modal().locator('select').selectOption('conflict-branch');
  await modal().getByRole('button', { name: 'Merge', exact: true }).click();
  await page.locator('.conflict-file-row', { hasText: 'conflict.txt' }).first().waitFor({ timeout: 15_000 });
  assert.ok(fs.existsSync(path.join(fx.demo, '.git', 'MERGE_HEAD')), 'repo should be merging');

  await page.locator('.conflict-chip', { hasText: 'Theirs' }).click();
  await page.getByRole('button', { name: 'Mark resolved', exact: true }).click();
  const commitBtn = page.locator('[role=dialog] button.btn-primary', { hasText: /commit/i }).last();
  await commitBtn.waitFor();
  await commitBtn.click();

  await waitForGit(() => !fs.existsSync(path.join(fx.demo, '.git', 'MERGE_HEAD')), 'merge completed');
  assert.equal(fs.readFileSync(path.join(fx.demo, 'conflict.txt'), 'utf8').trim(), 'conflict side A');
  assert.equal(git(fx.demo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').length, 3, 'merge commit has two parents');
});

test('stash and pop working changes', async () => {
  fs.appendFileSync(path.join(fx.demo, 'app.js'), 'e2e stash\n');
  await toolbar('Stash').click();
  await modal().locator('input').first().fill('e2e stash');
  await modal().locator('input').first().press('Enter');
  await waitForGit(() => git(fx.demo, ['stash', 'list']).includes('e2e stash'), 'stash created');
  assert.equal(git(fx.demo, ['status', '--porcelain', 'app.js']), '');

  git(fx.demo, ['stash', 'pop', '-q']);
});

test('create an annotated tag', async () => {
  await toolbar('Tag').click();
  await modal().getByPlaceholder('v1.0.0', { exact: true }).fill('v9.9.9');
  const message = modal().getByPlaceholder('Release v1.0.0');
  if (!(await message.isVisible())) await modal().locator('input[type=checkbox]').first().check();
  await message.fill('e2e release');
  await modal().getByPlaceholder('v1.0.0', { exact: true }).press('Enter');
  await waitForGit(() => git(fx.demo, ['tag', '--list', 'v9.9.9']) === 'v9.9.9', 'tag created');
  assert.equal(git(fx.demo, ['cat-file', '-t', 'v9.9.9']), 'tag', 'tag should be annotated');
});

test('push main to the bare remote', async () => {
  git(fx.demo, ['stash', 'push', '-q', '-u', '-m', 'pre-push']);
  await toolbar('Push').click();
  await waitForGit(
    () => git(fx.demo, ['rev-parse', 'HEAD']) === git(fx.origin, ['rev-parse', 'main']),
    `push to origin (toasts: ${await toastText()})`,
    30_000,
  );
});

test('fetch from the remote without errors', async () => {
  await toolbar('Fetch').click();
  await page.locator('.toast.success').first().waitFor({ timeout: 30_000 });
});

test('theme setting persists across reload', async () => {
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('cmd_get_settings'));
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: /light/i }).first().click();
  await page.waitForTimeout(600);
  await page.reload();
  await page.locator('.gr-row').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: /dark/i }).first().click();
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
});

test('no uncaught errors in the page', () => {
  assert.deepEqual(app.consoleErrors, []);
});
