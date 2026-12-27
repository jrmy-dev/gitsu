// Regenerates the README and landing page screenshots from the real app and a
// showcase repository, so the docs never drift from what users actually see.
// Run: pnpm screenshots   (Windows; same requirements as pnpm e2e)
//
// Hosting and AI answers cannot come from a real account in a reproducible way:
// for the pull request and AI compose scenes the page's IPC is wrapped so that
// those few commands return canned data; everything else is the real backend.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchApp, openRepoInApp } from './harness.mjs';
import { git } from './fixture.mjs';
import { buildShowcase, AUTHORS } from './showcase.mjs';

const OUT = path.resolve('docs/assets');
const VIEWPORT = { width: 1600, height: 900 };
// Outside the user profile, so no personal path shows in the window (terminal prompt, tooltips).
const ROOT = path.join(path.parse(os.tmpdir()).root, 'gitsu-shots');

const fx = buildShowcase(ROOT);
const app = await launchApp();
const { page } = app;
const cdp = await page.context().newCDPSession(page);

const toolbar = (name) => page.locator(`.toolbar button[aria-label^="${name}"]`).first();
const dialog = () => page.locator('[role=dialog]').last();
const settle = (ms = 500) => page.waitForTimeout(ms);
const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

async function setTheme(theme) {
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await settle(300);
}

async function capture(name) {
  await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
  await settle(250);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`docs/assets/${name}.png`);
}

async function closeOverlays() {
  for (let i = 0; i < 4 && await page.locator('[role=dialog], [role=alertdialog], .gmenu, .pr-slideover').count(); i++) {
    await page.keyboard.press('Escape');
    await settle(200);
  }
}

/**
 * Answers `cmd` with canned data in the page (until the next reload). Tauri's `invoke` cannot be
 * replaced (read-only), but it posts each call with `fetch` to `ipc.localhost/<cmd>`.
 */
async function mockCommands(mocks) {
  await page.evaluate((m) => {
    if (!window.__shotMocks) {
      window.__shotMocks = {};
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        const cmd = /^https?:\/\/ipc\.localhost\/([^/?]+)/.exec(url)?.[1];
        if (cmd && decodeURIComponent(cmd) in window.__shotMocks) {
          return Promise.resolve(new Response(JSON.stringify(window.__shotMocks[decodeURIComponent(cmd)]), {
            headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' },
          }));
        }
        return realFetch(input, init);
      };
    }
    Object.assign(window.__shotMocks, m);
  }, mocks);
}

const now = Math.floor(Date.now() / 1000);
const hours = (h) => now - h * 3600;

const PR = {
  id: 'PR_42', number: 42, title: 'Fuzzy search in every list', state: 'Open', draft: false,
  description: 'Lists now match letters in order when **fuzzy** is on (the default):\n\n- `search()` takes `fuzzy` and a bigger default limit\n- highlight keeps working with fuzzy terms\n- tests for the matcher\n\nCloses #37.',
  author: 'Maya Chen', author_login: 'maya-chen', head_branch: 'feature/search', base_branch: 'main',
  url: 'https://github.com/aurora-dev/aurora/pull/42', created_at: hours(30), updated_at: hours(2),
  head_sha: null, assignees: ['maya-chen'], reviewers: ['alex-rivera', 'leo-martins'], labels: ['search', 'enhancement'], from_fork: false,
};
const OTHER_PRS = [
  { ...PR, id: 'PR_41', number: 41, title: 'Dark mode follows the system theme', author: 'Leo Martins', author_login: 'leo-martins', head_branch: 'feature/dark-mode', labels: ['ui'], created_at: hours(50), updated_at: hours(6), reviewers: ['maya-chen'] },
  { ...PR, id: 'PR_39', number: 39, title: 'Annual discount and enterprise plan', author: 'Priya Raman', author_login: 'priya-raman', head_branch: 'feature/pricing', labels: ['pricing'], draft: true, state: 'Draft', created_at: hours(80), updated_at: hours(20), reviewers: [] },
];
const PR_DETAIL = {
  pr: PR, base_sha: null, head_clone_url: null, head_owner: 'aurora-dev', is_fork: false, mergeable: true,
  merge_methods: ['squash', 'merge', 'rebase'], milestone: '1.3', node_id: null, warnings: [],
  reviewers: [{ login: 'leo-martins', state: 'approved' }, { login: 'alex-rivera', state: 'pending' }],
  checks: [
    { name: 'CI / test (ubuntu-latest)', state: 'Success', description: '214 tests passed in 48s', url: null },
    { name: 'CI / lint', state: 'Success', description: null, url: null },
    { name: 'Preview deployment', state: 'Pending', description: 'Building…', url: null },
  ],
  checks_state: 'Pending',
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

function composeDraft() {
  const unit = (id, file, hunk, label, added, removed, patch) => ({ id, path: file, hunk, label, added, removed, patch });
  return {
    fingerprint: 'showcase', base: null, commits: [], truncated: false, excluded: [],
    units: [
      unit('u1', 'src/search/index.ts', 0, '@@ -5,7 +5,7 @@ DEFAULTS', 1, 1, '-const DEFAULTS: SearchOptions = { limit: 20, fuzzy: false };\n+const DEFAULTS: SearchOptions = { limit: 50, fuzzy: true };'),
      unit('u2', 'src/search/index.ts', 1, '@@ -13,7 +13,7 @@ search()', 1, 1, '-    .filter(item => terms.every(term => key(item).toLowerCase().includes(term)))\n+    .filter(item => terms.every(term => matches(key(item).toLowerCase(), term, options.fuzzy)))'),
      unit('u3', 'src/search/index.ts', 2, '@@ -21,0 +22,7 @@ matches()', 7, 0, '+function matches(text: string, term: string, fuzzy: boolean): boolean {\n+  if (!fuzzy) return text.includes(term);\n+  let i = 0;\n+  for (const ch of text) if (ch === term[i]) i++;\n+  return i === term.length;\n+}'),
      unit('u4', 'src/search/fuzzy.test.ts', null, 'new file', 5, 0, "+import { search } from './index';\n+\n+test('fuzzy matches letters in order', () => {\n+  expect(search(['dashboard'], 'dbd', s => s, { limit: 5, fuzzy: true })).toEqual(['dashboard']);\n+});"),
      unit('u5', 'README.md', null, 'modified', 4, 0, '+\n+## Search\n+\n+Type in the search box to filter any list; `fuzzy` matches letters in order.'),
    ],
    groups: [
      { message: 'feat(search): fuzzy matching, on by default\n\nLetters of the query match in order, so "dbd" finds "dashboard".\nThe default limit goes from 20 to 50 results.', changes: ['u1', 'u2', 'u3'] },
      { message: 'test(search): cover fuzzy matching', changes: ['u4'] },
      { message: 'docs: explain fuzzy search in the README', changes: ['u5'] },
    ],
  };
}

let repoId;
try {
  fs.mkdirSync(OUT, { recursive: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1.25, mobile: false });
  ({ id: repoId } = await openRepoInApp(app, fx.repo));
  const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  // Progress toasts would cover the panels, and other tabs are the developer's own repositories.
  await page.addStyleTag({ content: '.toasts { visibility: hidden !important; } .repo-tab:not(.active) { display: none !important; }' });
  await closeOverlays();

  // ── Graph, both themes ──
  await page.locator('.gr-row', { hasText: 'filter and highlight results' }).first().click();
  await settle(900);
  await setTheme('dark');
  await capture('graph-dark');
  await setTheme('light');
  await capture('graph-light');
  await setTheme('dark');

  // ── Graph search ──
  await page.locator('.gr-row', { hasText: 'filter and highlight results' }).first().click();
  await page.keyboard.press('Control+f');
  await page.keyboard.type('theme');
  await settle(1200);
  await capture('graph-search');
  await page.keyboard.press('Escape');
  await closeOverlays();

  // ── Command palette ──
  await page.keyboard.press('Control+p');
  await dialog().locator('input').first().fill('branch');
  await settle(600);
  await capture('palette');
  await closeOverlays();

  // ── Staging with selected lines and a co-author ──
  await page.locator('.gr-row').first().click();
  await settle(800);
  await page.locator('.file-row', { hasText: 'index.ts' }).first().click();
  await settle(900);
  const added = page.locator('.dv-row.add.selectable');
  const count = await added.count();
  await added.nth(Math.max(0, count - 6)).click();
  await added.nth(count - 2).click({ modifiers: ['Shift'] });
  await page.locator('.composer-subject-input').fill('feat(search): fuzzy matching');
  await page.locator('.coauthor-add').click();
  await page.getByRole('combobox', { name: 'Add a co-author' }).fill('Maya');
  await settle(500);
  await page.keyboard.press('Enter');
  await settle(300);
  if (await page.locator('.coauthor-popover').count()) await page.keyboard.press('Escape');
  await settle(400);
  await capture('staging-lines');
  await page.locator('.composer-subject-input').fill('');

  // ── AI compose (canned model answer) ──
  await mockCommands({
    cmd_ai_preview: { acknowledged: true, provider: 'OpenRouter', model: 'openrouter/auto', endpoint: 'https://openrouter.ai/api/v1', files: 3, bytes: 1800, excluded: [] },
    cmd_ai_compose_prepare: composeDraft(),
  });
  // The label shortens to "Compose" when the panel is narrow: match the button by its tooltip.
  await page.locator('.ai-working-bar button:is([title^="Split the working changes"], [data-tip^="Split the working changes"])').click();
  await page.locator('.ai-file-path').first().waitFor({ timeout: 10_000 });
  await settle(900);
  await capture('ai-compose');
  await closeOverlays();

  // ── Pull request view (canned hosting answers) ──
  const [, email] = AUTHORS.alex;
  await mockCommands({
    cmd_list_remotes: [['origin', 'https://github.com/aurora-dev/aurora.git']],
    cmd_is_provider_authenticated: true,
    cmd_get_provider_user: { login: 'alex-rivera', name: 'Alex Rivera', email, avatar_url: null },
    cmd_list_prs: [PR, ...OTHER_PRS],
    cmd_branch_prs: [],
    cmd_pr_detail: PR_DETAIL,
  });
  await toolbar('Pull requests').click();
  await page.locator('.pr-slideover').getByText(PR.title).first().click();
  await dialog().getByText('Preview deployment').waitFor({ timeout: 10_000 });
  await settle(900);
  await capture('pr-view');
  await closeOverlays();

  // ── Terminal and agents ──
  await toolbar('Terminal').click();
  const term = page.locator('.xterm');
  await term.waitFor();
  await page.locator('.xterm-rows', { hasText: /[>$#]\s*$/m }).waitFor({ timeout: 30_000 });
  await term.click();
  await page.keyboard.type('git --no-pager log --oneline --graph -9');
  await page.keyboard.press('Enter');
  await settle(2000);
  await toolbar('Agents').click();
  await page.locator('.agent-card').first().waitFor({ timeout: 10_000 });
  await settle(1200);
  await capture('terminal-agents');
  await closeOverlays();
  await toolbar('Terminal').click();

  // ── Conflicts and the merge tool (last: they leave a merge in progress) ──
  git(fx.repo, ['stash', 'push', '-q', '-u', '-m', 'search work']);
  await refresh();
  await settle(800);
  await toolbar('Merge').click();
  await dialog().locator('select').selectOption('feature/pricing');
  await dialog().getByRole('button', { name: 'Merge', exact: true }).click();
  // One conflicted file shows no file rail: its hunk header names it.
  const conflictFile = page.locator('.conflict-file-row, .conflict-hunk-label', { hasText: 'pricing.ts' }).first();
  await conflictFile.waitFor({ timeout: 15_000 });
  if (await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).count()) await page.locator('.conflict-file-row', { hasText: 'pricing.ts' }).first().click();
  await page.locator('.conflict-chip', { hasText: /^Current$/ }).click();
  await settle(900);
  await capture('conflicts');
  await page.locator('.conflict-chip', { hasText: 'Merge' }).click();
  await page.getByRole('button', { name: 'Current + Incoming', exact: true }).waitFor({ timeout: 15_000 });
  await settle(900);
  await capture('merge-tool');
  await closeOverlays();
  git(fx.repo, ['merge', '--abort']);
  await setTheme(initialTheme ?? 'dark');
} finally {
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  if (repoId) await app.invoke('cmd_close_repo', { repoId }).catch(() => {});
  await app.close();
}
