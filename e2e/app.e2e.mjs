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
const modal = () => page.locator('[role=dialog], [role=alertdialog]').last();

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
  for (let i = 0; i < 3 && await page.locator('[role=dialog], [role=alertdialog]').count(); i++) {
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
  await toolbar('New tag').click();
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
  await page.reload({ waitUntil: 'commit' });
  await page.locator('.gr-row').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: /dark/i }).first().click();
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
});

const commitRow = (subject) => page.locator('.gr-row', { hasText: subject }).first();
const dialogButton = (name) => page.locator('[role=dialog], [role=alertdialog]').last().getByRole('button', { name, exact: true });

async function commitMenu(subject, item) {
  await commitRow(subject).click({ button: 'right' });
  await page.getByRole('menuitem', { name: item }).click();
}

test('cherry-pick a commit from the graph context menu', async () => {
  const before = git(fx.demo, ['rev-parse', 'HEAD']);
  await commitMenu('typo', 'Cherry-pick commit');
  await waitForGit(() => git(fx.demo, ['rev-parse', 'HEAD']) !== before, 'cherry-pick created a commit');
  assert.equal(git(fx.demo, ['log', '-1', '--format=%s']), 'fix: typo');
});

test('revert a commit with confirmation', async () => {
  await commitMenu('app v3', 'Revert commit…');
  await dialogButton('Revert').click();
  await waitForGit(() => git(fx.demo, ['log', '-1', '--format=%s']).startsWith('Revert'), 'revert commit created');
});

test('soft reset then undo restores HEAD', async () => {
  const head = git(fx.demo, ['rev-parse', 'HEAD']);
  // The graph renders the conventional type as a badge, separate from the subject text.
  const parentSubject = git(fx.demo, ['log', '-1', '--format=%s', 'HEAD~1']).replace(/^\w+(\([^)]*\))?!?: /, '');
  await commitMenu(parentSubject, 'Reset current branch here (soft)…');
  await dialogButton('Reset (soft)').click();
  await waitForGit(() => git(fx.demo, ['rev-parse', 'HEAD']) !== head, 'HEAD moved back');
  assert.notEqual(git(fx.demo, ['diff', '--cached', '--name-only']), '', 'changes stay staged');

  await toolbar('Undo').click();
  await dialogButton('Undo').click();
  await waitForGit(() => git(fx.demo, ['rev-parse', 'HEAD']) === head, 'undo restored HEAD');
});

test('discard changes to a file', async () => {
  fs.appendFileSync(path.join(fx.demo, 'app.js'), 'throwaway\n');
  await page.waitForTimeout(300);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const row = page.locator('.file-row', { hasText: 'app.js' }).first();
  await row.waitFor();
  await row.hover();
  await row.locator('button[title="Discard changes"]').click();
  await dialogButton('Discard').click();
  await waitForGit(() => git(fx.demo, ['status', '--porcelain', 'app.js']) === '', 'app.js restored');
});

test('stage a single hunk from the diff view', async () => {
  const file = path.join(fx.demo, 'hunks.txt');
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  git(fx.demo, ['add', 'hunks.txt']);
  git(fx.demo, ['commit', '-qm', 'test: hunks fixture']);
  lines[1] = 'line 2 changed';
  lines[27] = 'line 28 changed';
  fs.writeFileSync(file, lines.join('\n') + '\n');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await page.locator('.file-row', { hasText: 'hunks.txt' }).first().click();
  await page.getByRole('button', { name: 'Stage hunk' }).first().click();
  await waitForGit(() => git(fx.demo, ['diff', '--cached', '--', 'hunks.txt']).includes('line 2 changed'), 'first hunk staged');
  const staged = git(fx.demo, ['diff', '--cached', '--', 'hunks.txt']);
  assert.ok(!staged.includes('line 28 changed'), 'second hunk must stay unstaged');
  git(fx.demo, ['reset', '-q', '--hard']);
  await page.keyboard.press('Escape');
});

test('double-click a remote-only branch creates a tracking branch', async () => {
  git(fx.demo, ['branch', 'remote-only', 'HEAD~2']);
  git(fx.demo, ['push', '-q', 'origin', 'remote-only']);
  git(fx.demo, ['branch', '-D', 'remote-only']);
  git(fx.demo, ['fetch', '-q', 'origin']);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await page.locator('.sidebar-remote-row', { hasText: 'remote-only' }).first().dblclick();
  await waitForGit(() => git(fx.demo, ['branch', '--show-current']) === 'remote-only', 'tracking branch checked out');
  assert.equal(git(fx.demo, ['rev-parse', '--abbrev-ref', 'remote-only@{upstream}']), 'origin/remote-only');
  git(fx.demo, ['checkout', '-q', 'main']);
});

test('bisect finds the commit that introduced api.js', async () => {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await toolbar('Bisect').click();
  await modal().getByPlaceholder('abc1234').fill('v0.1.0');
  await modal().getByPlaceholder('HEAD').fill('main');
  await dialogButton('Start bisect').click();
  await page.getByRole('button', { name: 'Good', exact: true }).waitFor({ timeout: 15_000 });

  for (let step = 0; step < 10; step++) {
    const banner = page.getByRole('button', { name: 'Good', exact: true });
    if (!(await banner.isVisible().catch(() => false))) break;
    const bad = fs.existsSync(path.join(fx.demo, 'api.js'));
    const current = git(fx.demo, ['rev-parse', 'HEAD']);
    await page.getByRole('button', { name: bad ? 'Bad' : 'Good', exact: true }).click();
    await waitForGit(() => git(fx.demo, ['rev-parse', 'HEAD']) !== current, 'bisect moved', 10_000).catch(() => {});
  }
  await waitForGit(() => git(fx.demo, ['branch', '--show-current']) === 'main', 'original branch restored');
  assert.match(await page.locator('body').innerText(), /api client/);
});

test('terminal runs git in the repository', async () => {
  await toolbar('Terminal').click();
  const term = page.locator('.xterm');
  await term.waitFor();
  await term.click();
  // Keys typed while the shell is still starting are swallowed by its line editor.
  await page.locator('.xterm-rows', { hasText: /[>$#]\s*$/m }).waitFor({ timeout: 20_000 });
  await page.keyboard.type('git rev-parse --abbrev-ref HEAD');
  await page.keyboard.press('Enter');
  await page.locator('.xterm-rows', { hasText: /^main$/m }).waitFor({ timeout: 20_000 }).catch(async () => {
    assert.match(await page.locator('.xterm-rows').innerText(), /main/);
  });
  await toolbar('Terminal').click();
});

test('no uncaught errors in the page', () => {
  assert.deepEqual(app.consoleErrors, []);
});
