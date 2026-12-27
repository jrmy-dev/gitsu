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
  for (let i = 0; i < 3 && await page.locator('[role=dialog], [role=alertdialog], .gmenu').count(); i++) {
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
  await page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'conflict.txt' }).first().waitFor({ timeout: 15_000 });
  assert.ok(fs.existsSync(path.join(fx.demo, '.git', 'MERGE_HEAD')), 'repo should be merging');

  await page.locator('.conflict-chip', { hasText: 'Incoming' }).click();
  await page.getByRole('button', { name: 'Mark resolved', exact: true }).click();
  // Once nothing is conflicted the resolver closes and the commit is the composer's.
  await page.locator('.conflict-resolver').waitFor({ state: 'detached', timeout: 15_000 });
  const commitBtn = page.locator('.composer-commit-btn', { hasText: /^Commit merge/ });
  await commitBtn.waitFor({ timeout: 15_000 });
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
  await dialogButton('Revert commit').click();
  await waitForGit(() => git(fx.demo, ['log', '-1', '--format=%s']).startsWith('Revert'), 'revert commit created');
});

test('soft reset then undo restores HEAD', async () => {
  const head = git(fx.demo, ['rev-parse', 'HEAD']);
  // The graph renders the conventional type as a badge, separate from the subject text.
  const parentSubject = git(fx.demo, ['log', '-1', '--format=%s', 'HEAD~1']).replace(/^\w+(\([^)]*\))?!?: /, '');
  await commitMenu(parentSubject, 'Soft reset…');
  await dialogButton('Soft reset').click();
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
  await row.locator('button:is([title="Discard changes"], [data-tip="Discard changes"])').click();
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

  for (let step = 0; step < 20; step++) {
    const banner = page.getByRole('button', { name: 'Good', exact: true });
    if (!(await banner.isVisible().catch(() => false))) break;
    const bad = fs.existsSync(path.join(fx.demo, 'api.js'));
    const current = git(fx.demo, ['rev-parse', 'HEAD']);
    // The banner is redrawn after each step: a click that misses it is retried on the next turn.
    const clicked = await page.getByRole('button', { name: bad ? 'Bad' : 'Good', exact: true }).click({ timeout: 5_000 }).then(() => true, () => false);
    if (!clicked) continue;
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

// ── Added flows: palette, drag and drop, merge tool, rebase, stash, remotes, file history ──

const sidebarBranch = (name) => page.locator(`.sidebar-branch-row:is([title^="${name} ·"], [data-tip^="${name} ·"])`).first();
const sidebarRemote = (name) => page.locator(`.sidebar-remote-row:is([title^="${name}:"], [data-tip^="${name}:"])`).first();
const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

/** Commits a file on the current branch with the Git CLI. */
function commitFile(file, content, message) {
  fs.writeFileSync(path.join(fx.demo, file), content);
  git(fx.demo, ['add', file]);
  git(fx.demo, ['commit', '-qm', message]);
}

/** Leaves the fixture on main with a clean tree before a scenario sets up its own state. */
function cleanMain() {
  if (git(fx.demo, ['status', '--porcelain'])) git(fx.demo, ['stash', 'push', '-q', '-u', '-m', 'e2e cleanup']);
  if (git(fx.demo, ['branch', '--show-current']) !== 'main') git(fx.demo, ['checkout', '-q', 'main']);
}

/** Pointer drag (the app's drag and drop is pointer based): press, move in steps, release. */
async function dragTo(from, to) {
  // A refresh still in flight can re-render a sidebar row under us (detached element, null box): retry.
  const box = async (el) => {
    for (let i = 0; i < 5; i++) {
      await el.waitFor({ state: 'visible' });
      await el.scrollIntoViewIfNeeded().catch(() => {});
      const r = await el.boundingBox();
      if (r) return r;
      await page.waitForTimeout(300);
    }
    throw new Error('drag target never settled');
  };
  await box(from);
  const b = await box(to);
  // Scrolling to the target can move the source: measure it again.
  const a = (await from.boundingBox()) ?? (await box(from));
  const ax = a.x + Math.min(a.width / 2, 60), ay = a.y + a.height / 2;
  const bx = b.x + Math.min(b.width / 2, 60), by = b.y + b.height / 2;
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(ax + (bx - ax) * i / 8, ay + (by - ay) * i / 8);
  await page.mouse.up();
}

/** The message cell of a graph row: grabbing the row at its left edge would drag its branch pill. */
const graphMsg = (subject) => page.locator('.gr-row', { hasText: subject }).first().locator('.gr-msg');
const dropItem = (name) => page.locator('.gmenu [role=menuitem]', { hasText: name }).first();

test('command palette runs actions and pickers', async () => {
  cleanMain();
  await refresh();
  await page.keyboard.press('Control+p');
  const input = page.locator('[role=dialog] input').first();
  await input.fill('checkout branch');
  await page.keyboard.press('Enter');
  await page.locator('[role=option]', { hasText: 'feature/login' }).first().waitFor();
  await input.fill('feature/login');
  await page.keyboard.press('Enter');
  await waitForGit(() => git(fx.demo, ['branch', '--show-current']) === 'feature/login', 'checked out from the picker');

  await page.keyboard.press('Control+p');
  await page.locator('[role=dialog] input').first().fill('new branch');
  await page.keyboard.press('Enter');
  await modal().getByText('Branch name', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  git(fx.demo, ['checkout', '-q', 'main']);
});

test('drag a branch onto the current branch merges it', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'dnd/merge']);
  commitFile('dnd-merge.txt', 'from the branch\n', 'feat: dnd merge source');
  git(fx.demo, ['checkout', '-q', 'main']);
  commitFile('dnd-main.txt', 'on main\n', 'feat: dnd main side');
  await refresh();
  await sidebarBranch('dnd/merge').waitFor();

  await dragTo(sidebarBranch('dnd/merge'), sidebarBranch('main'));
  await dropItem('Merge dnd/merge into main').click();
  await dialogButton('Merge').click();
  await waitForGit(() => git(fx.demo, ['log', '-1', '--format=%s']).includes('dnd/merge'), 'merge commit created');
  assert.equal(git(fx.demo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').length, 3);
});

test('drag the current branch onto another rebases it', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'dnd/base']);
  commitFile('dnd-base.txt', 'base\n', 'feat: dnd base');
  git(fx.demo, ['checkout', '-q', 'main']);
  git(fx.demo, ['checkout', '-qb', 'dnd/topic']);
  commitFile('dnd-topic.txt', 'topic\n', 'feat: dnd topic');
  await refresh();
  await sidebarBranch('dnd/base').waitFor();

  await dragTo(sidebarBranch('dnd/topic'), sidebarBranch('dnd/base'));
  await dropItem('Rebase dnd/topic onto dnd/base').click();
  await dialogButton('Rebase').click();
  await waitForGit(() => {
    try { git(fx.demo, ['merge-base', '--is-ancestor', 'dnd/base', 'dnd/topic']); return true; } catch { return false; }
  }, 'dnd/topic rebased onto dnd/base');
  assert.equal(git(fx.demo, ['log', '-1', '--format=%s', 'dnd/topic']), 'feat: dnd topic');
  git(fx.demo, ['checkout', '-q', 'main']);
});

test('drag a local branch onto its remote branch pushes it', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'dnd/push']);
  commitFile('dnd-push.txt', 'one\n', 'feat: dnd push one');
  git(fx.demo, ['push', '-q', '-u', 'origin', 'dnd/push']);
  commitFile('dnd-push.txt', 'one\ntwo\n', 'feat: dnd push two');
  git(fx.demo, ['checkout', '-q', 'main']);
  await refresh();
  await sidebarRemote('origin/dnd/push').waitFor();

  await dragTo(sidebarBranch('dnd/push'), sidebarRemote('origin/dnd/push'));
  await dropItem('Push dnd/push to origin/dnd/push').click();
  await waitForGit(() => git(fx.origin, ['rev-parse', 'dnd/push']) === git(fx.demo, ['rev-parse', 'dnd/push']), 'remote branch updated');
});

test('drag a commit onto the HEAD row cherry-picks it', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'dnd/pick']);
  commitFile('dnd-pick.txt', 'picked\n', 'feat: dnd pick me');
  git(fx.demo, ['checkout', '-q', 'main']);
  await refresh();
  await page.locator('.gr-row', { hasText: 'dnd pick me' }).first().waitFor();

  await dragTo(graphMsg('dnd pick me'), page.locator('.gr-row.head .gr-msg').first());
  await dropItem('Cherry-pick').click();
  await waitForGit(() => git(fx.demo, ['log', '-1', '--format=%s']) === 'feat: dnd pick me', 'commit cherry-picked onto main');
  assert.ok(fs.existsSync(path.join(fx.demo, 'dnd-pick.txt')));
});

test('dropping a commit on another commit opens no menu', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'dnd/none']);
  commitFile('dnd-none.txt', '1\n', 'feat: dnd none first');
  commitFile('dnd-none.txt', '1\n2\n', 'feat: dnd none second');
  git(fx.demo, ['checkout', '-q', 'main']);
  await refresh();
  await graphMsg('dnd none second').waitFor();
  const head = git(fx.demo, ['rev-parse', 'HEAD']);
  await dragTo(graphMsg('dnd none second'), graphMsg('dnd none first'));
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.gmenu').count(), 0, 'no drop menu');
  assert.equal(await page.locator('.dnd-ghost').count(), 0, 'no drag chip left behind');
  assert.equal(await page.evaluate(() => document.body.classList.contains('dnd-dragging')), false);
  assert.equal(git(fx.demo, ['rev-parse', 'HEAD']), head);
});

test('merge conflict resolved in the built-in merge tool', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'mt/theirs']);
  commitFile('mt.txt', 'shared\ntheirs line\n', 'feat: merge tool theirs');
  git(fx.demo, ['checkout', '-q', 'main']);
  commitFile('mt.txt', 'shared\nours line\n', 'feat: merge tool ours');
  await refresh();

  await toolbar('Merge').click();
  await modal().locator('select').selectOption('mt/theirs');
  await modal().getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).click();
  await page.getByRole('button', { name: 'Save and mark resolved' }).click();
  await waitForGit(() => git(fx.demo, ['diff', '--cached', '--name-only']).includes('mt.txt') && !git(fx.demo, ['diff', '--name-only', '--diff-filter=U']), 'mt.txt resolved and staged');
  // Once nothing is conflicted the resolver closes and the commit is the composer's.
  await page.locator('.conflict-resolver').waitFor({ state: 'detached', timeout: 15_000 });
  const commitBtn = page.locator('.composer-commit-btn', { hasText: /^Commit merge/ });
  await commitBtn.waitFor({ timeout: 15_000 });
  await commitBtn.click();
  await waitForGit(() => !fs.existsSync(path.join(fx.demo, '.git', 'MERGE_HEAD')), 'merge committed');
  assert.equal(fs.readFileSync(path.join(fx.demo, 'mt.txt'), 'utf8').replace(/\r\n/g, '\n'), 'shared\nours line\ntheirs line\n');
});

test('interactive rebase reorders by drag, stops on edit and continues', async () => {
  cleanMain();
  git(fx.demo, ['checkout', '-qb', 'irb']);
  for (const n of [1, 2, 3]) commitFile(`irb${n}.txt`, `${n}\n`, `feat: irb step ${n}`);
  await refresh();

  await toolbar('Interactive rebase').click();
  await modal().locator('select').first().selectOption('main');
  await modal().getByRole('button', { name: /Next/ }).click();
  const planRow = (t) => modal().locator('div[style*="grid-template-columns"]', { hasText: t }).first();
  await planRow('irb step 3').waitFor();
  // Drag step 3 by its handle above step 1.
  await dragTo(planRow('irb step 3').locator('> div').first(), planRow('irb step 1'));
  await planRow('irb step 2').locator('select').selectOption('edit');
  await modal().getByRole('button', { name: /Preview/ }).click();
  await modal().getByRole('button', { name: /Apply rebase/ }).click();

  await waitForGit(() => fs.existsSync(path.join(fx.demo, '.git', 'rebase-merge')), 'rebase stopped to edit');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await waitForGit(() => !fs.existsSync(path.join(fx.demo, '.git', 'rebase-merge')), 'rebase finished');
  assert.equal(git(fx.demo, ['branch', '--show-current']), 'irb');
  assert.deepEqual(git(fx.demo, ['log', '--format=%s', '-3']).split('\n'), ['feat: irb step 2', 'feat: irb step 1', 'feat: irb step 3']);
  git(fx.demo, ['checkout', '-q', 'main']);
});

test('stash only the selected files', async () => {
  cleanMain();
  fs.appendFileSync(path.join(fx.demo, 'app.js'), 'stash this\n');
  fs.appendFileSync(path.join(fx.demo, 'README.md'), 'keep this\n');
  await refresh();
  await page.locator('.file-row', { hasText: 'README.md' }).first().waitFor();

  await toolbar('Stash').click();
  await modal().locator('input').first().fill('partial stash');
  await modal().locator('label', { hasText: 'Only the selected files' }).locator('input').check();
  await modal().locator('label.restore-files-row', { hasText: 'app.js' }).locator('input').check();
  await dialogButton('Stash').click();
  await waitForGit(() => git(fx.demo, ['stash', 'list']).includes('partial stash'), 'partial stash created');
  assert.equal(git(fx.demo, ['stash', 'show', '--name-only', 'stash@{0}']), 'app.js');
  assert.equal(git(fx.demo, ['status', '--porcelain']), 'M README.md');
  git(fx.demo, ['checkout', '--', 'README.md']);
});

test('add a remote and push a branch to it', async () => {
  cleanMain();
  const second = path.join(path.dirname(fx.origin), 'second.git');
  git(path.dirname(fx.origin), ['init', '-q', '--bare', 'second.git']);
  await refresh();

  await page.getByRole('button', { name: 'Add remote', exact: true }).click();
  await modal().locator('#remote-name').fill('second');
  await modal().locator('#remote-url').fill(second.split(path.sep).join('/'));
  await dialogButton('Add remote').click();
  await waitForGit(() => git(fx.demo, ['remote']).split('\n').includes('second'), 'remote added');

  await sidebarBranch('main').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Push to…' }).click();
  await modal().locator('#push-remote').selectOption('second');
  await dialogButton('Push').click();
  await waitForGit(() => git(second, ['rev-parse', 'main']) === git(fx.demo, ['rev-parse', 'main']), 'main pushed to second', 30_000);
});

test('file history lists the commits that changed a file', async () => {
  await page.keyboard.press('Control+Shift+h');
  await page.locator('[role=dialog] input').first().fill('app.js');
  await page.locator('[role=option]', { hasText: 'app.js' }).first().waitFor();
  await page.keyboard.press('Enter');
  const list = page.locator('.fv-history-list');
  await list.locator('.fv-commit', { hasText: 'add app' }).waitFor({ timeout: 15_000 });
  const subjects = await list.locator('.fv-commit-msg').allInnerTexts();
  for (const s of ['feat: add app', 'fix: app crash', 'feat: app v3']) assert.ok(subjects.includes(s), `${s} listed (got ${subjects.join(', ')})`);
  await page.keyboard.press('Escape');
});

test('no uncaught errors in the page', () => {
  assert.deepEqual(app.consoleErrors, []);
});
