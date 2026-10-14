// Showcase repository for the screenshots: a small web project with several
// authors, feature branches, merges, tags, a stash, worktrees, working changes
// and a three-conflict merge waiting on `feature/pricing`. The e2e scenarios
// keep using fixture.mjs, whose history they depend on.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './fixture.mjs';

export const AUTHORS = {
  alex: ['Alex Rivera', 'alex@example.com'],
  maya: ['Maya Chen', 'maya@example.com'],
  leo: ['Leo Martins', 'leo@example.com'],
  priya: ['Priya Raman', 'priya@example.com'],
  sam: ['Sam Okafor', 'sam@example.com'],
};

const PRICING = `export interface Plan {
  id: string;
  name: string;
  monthly: number;
  seats: number;
}

export const PLANS: Plan[] = [
  { id: 'starter', name: 'Starter', monthly: 0, seats: 1 },
  { id: 'team', name: 'Team', monthly: 12, seats: 10 },
  { id: 'business', name: 'Business', monthly: 29, seats: 50 },
];

export function findPlan(id: string): Plan | undefined {
  return PLANS.find(plan => plan.id === id);
}

export function isFree(plan: Plan): boolean {
  return plan.monthly === 0;
}

export function yearly(plan: Plan): number {
  return plan.monthly * 12;
}

export function seatLabel(plan: Plan): string {
  return plan.seats === 1 ? '1 seat' : plan.seats + ' seats';
}

export function perSeat(plan: Plan): number {
  return plan.seats ? plan.monthly / plan.seats : 0;
}

export function formatPrice(amount: number): string {
  return amount === 0 ? 'Free' : '$' + amount;
}
`;

const SEARCH = `import { tokenize } from './tokenize';

export interface SearchOptions {
  limit: number;
  fuzzy: boolean;
}

const DEFAULTS: SearchOptions = { limit: 20, fuzzy: false };

export function search<T>(items: T[], query: string, key: (item: T) => string, options = DEFAULTS): T[] {
  const terms = tokenize(query);
  if (terms.length === 0) return items.slice(0, options.limit);
  return items
    .filter(item => terms.every(term => key(item).toLowerCase().includes(term)))
    .slice(0, options.limit);
}

export function highlight(text: string, query: string): string {
  const terms = tokenize(query);
  return terms.reduce((out, term) => out.replace(new RegExp(term, 'gi'), m => '<mark>' + m + '</mark>'), text);
}
`;

const FUZZY_SEARCH = SEARCH
  .replace('const DEFAULTS: SearchOptions = { limit: 20, fuzzy: false };', 'const DEFAULTS: SearchOptions = { limit: 50, fuzzy: true };')
  .replace('    .filter(item => terms.every(term => key(item).toLowerCase().includes(term)))',
    '    .filter(item => terms.every(term => matches(key(item).toLowerCase(), term, options.fuzzy)))')
  + `
function matches(text: string, term: string, fuzzy: boolean): boolean {
  if (!fuzzy) return text.includes(term);
  let i = 0;
  for (const ch of text) if (ch === term[i]) i++;
  return i === term.length;
}
`;

export function buildShowcase(root, name = 'aurora') {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const slash = (p) => p.split(path.sep).join('/');
  git(root, ['init', '-q', '--bare', 'origin.git']);
  const repo = path.join(root, name);
  git(root, ['init', '-q', '-b', 'main', name]);
  const [meName, meEmail] = AUTHORS.alex;
  for (const [k, v] of [['user.name', meName], ['user.email', meEmail], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) {
    git(repo, ['config', k, v]);
  }

  // About two commits a day from September 1st, at different hours.
  let tick = 0;
  const as = (who) => {
    const day = 1 + Math.floor(tick / 2);
    const date = `2026-${day > 30 ? '10' : '09'}-${String(day > 30 ? day - 30 : day).padStart(2, '0')}T${String(9 + ((tick * 5) % 9)).padStart(2, '0')}:${String((tick * 17) % 60).padStart(2, '0')}:00`;
    tick++;
    const [n, e] = AUTHORS[who];
    return { GIT_AUTHOR_NAME: n, GIT_AUTHOR_EMAIL: e, GIT_COMMITTER_NAME: n, GIT_COMMITTER_EMAIL: e, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  };
  const write = (file, content) => {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  const append = (file, content) => fs.appendFileSync(path.join(repo, file), content);
  const commit = (who, msg, files) => {
    for (const [file, content, mode] of files) (mode === 'append' ? append : write)(file, content);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', msg], as(who));
  };
  const branch = (b) => git(repo, ['checkout', '-q', '-b', b]);
  const checkout = (b) => git(repo, ['checkout', '-q', b]);
  const merge = (who, b) => git(repo, ['merge', '-q', '--no-ff', b, '-m', `Merge branch '${b}'`], as(who));
  const tag = (who, t, msg) => git(repo, ['tag', '-a', t, '-m', msg], as(who));

  commit('alex', 'chore: scaffold the dashboard app', [
    ['README.md', '# Aurora\n\nA fast analytics dashboard for small teams.\n'],
    ['package.json', '{\n  "name": "aurora",\n  "version": "0.1.0",\n  "private": true\n}\n'],
    ['src/app.ts', "import { router } from './router';\n\nrouter.start();\n"],
  ]);
  commit('maya', 'feat: router with lazy routes', [['src/router.ts', "export const router = {\n  routes: new Map<string, () => Promise<unknown>>(),\n  start() {\n    window.addEventListener('popstate', () => this.render());\n    this.render();\n  },\n  render() {},\n};\n"]]);
  commit('leo', 'feat: theme tokens for light and dark', [['src/styles/theme.css', ':root {\n  --bg: #ffffff;\n  --fg: #1d1d1f;\n}\n\n[data-theme="dark"] {\n  --bg: #141414;\n  --fg: #ededed;\n}\n']]);
  git(repo, ['remote', 'add', 'origin', slash(path.join(root, 'origin.git'))]);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);

  branch('feature/auth');
  commit('priya', 'feat(auth): session store with refresh', [['src/auth/session.ts', 'export interface Session {\n  user: string;\n  expiresAt: number;\n}\n\nlet current: Session | null = null;\n\nexport function setSession(s: Session) {\n  current = s;\n}\n\nexport function session() {\n  return current;\n}\n']]);
  commit('priya', 'feat(auth): sign-in form', [['src/auth/SignIn.tsx', 'export function SignIn() {\n  return <form class="sign-in">\n    <input name="email" type="email" />\n    <button>Sign in</button>\n  </form>;\n}\n']]);
  checkout('main');
  commit('sam', 'fix: cache headers on static assets', [['server/headers.ts', "export const CACHE = 'public, max-age=31536000, immutable';\n"]]);
  checkout('feature/auth');
  commit('priya', 'test(auth): session expiry', [['src/auth/session.test.ts', "import { setSession, session } from './session';\n\ntest('stores the session', () => {\n  setSession({ user: 'a', expiresAt: 1 });\n  expect(session()?.user).toBe('a');\n});\n"]]);
  checkout('main');
  merge('maya', 'feature/auth');
  commit('maya', 'docs: getting started', [['README.md', '\n## Getting started\n\n```sh\npnpm install\npnpm dev\n```\n', 'append']]);
  tag('alex', 'v1.0.0', 'Aurora 1.0');

  branch('feature/charts');
  commit('leo', 'feat(charts): line chart with tooltips', [['src/charts/line.ts', 'export function lineChart(el: HTMLElement, points: number[]) {\n  el.dataset.points = String(points.length);\n}\n']]);
  checkout('main');
  commit('sam', 'perf: debounce window resize', [['src/app.ts', "\nlet resizeTimer = 0;\nwindow.addEventListener('resize', () => {\n  clearTimeout(resizeTimer);\n  resizeTimer = window.setTimeout(() => router.render(), 120);\n});\n", 'append']]);
  checkout('feature/charts');
  commit('leo', 'feat(charts): bar chart and legend', [['src/charts/bar.ts', 'export function barChart(el: HTMLElement, values: number[]) {\n  el.dataset.bars = String(values.length);\n}\n']]);
  commit('maya', 'fix(charts): axis labels overlap on small screens', [['src/charts/line.ts', '\nexport const MIN_LABEL_GAP = 24;\n', 'append']]);
  checkout('main');
  commit('alex', 'feat: pricing page', [['src/pricing.ts', PRICING]]);
  merge('alex', 'feature/charts');
  tag('alex', 'v1.1.0', 'Charts');

  branch('feature/search');
  commit('maya', 'feat(search): tokenizer', [['src/search/tokenize.ts', 'export function tokenize(query: string): string[] {\n  return query.toLowerCase().split(/\\s+/).filter(Boolean);\n}\n']]);
  commit('maya', 'feat(search): filter and highlight results', [['src/search/index.ts', SEARCH]]);
  checkout('main');
  commit('priya', 'fix(auth): refresh the session before it expires', [['src/auth/session.ts', '\nexport function needsRefresh(s: Session, now = Date.now()) {\n  return s.expiresAt - now < 60_000;\n}\n', 'append']]);
  commit('sam', 'ci: run the tests on every push', [['.github/workflows/ci.yml', 'name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: pnpm install && pnpm test\n']]);
  merge('maya', 'feature/search');
  commit('leo', 'style: tighter spacing in the sidebar', [['src/styles/theme.css', '\n.sidebar {\n  gap: 6px;\n}\n', 'append']]);
  tag('alex', 'v1.2.0', 'Search');
  git(repo, ['push', '-q', 'origin', 'main', 'feature/charts', '--tags']);

  branch('feature/dark-mode');
  commit('leo', 'feat(theme): follow the system theme', [['src/styles/theme.css', '\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme]) {\n    --bg: #141414;\n    --fg: #ededed;\n  }\n}\n', 'append']]);
  commit('leo', 'feat(theme): theme switcher in the header', [['src/theme.ts', "export function setTheme(theme: 'light' | 'dark' | 'system') {\n  if (theme === 'system') delete document.documentElement.dataset.theme;\n  else document.documentElement.dataset.theme = theme;\n}\n"]]);
  git(repo, ['push', '-q', '-u', 'origin', 'feature/dark-mode']);
  commit('leo', 'fix(theme): no flash of light theme on load', [['src/theme.ts', "\nsetTheme((localStorage.getItem('theme') as 'light' | 'dark' | null) ?? 'system');\n", 'append']]);

  // Three conflicting hunks in src/pricing.ts between main and feature/pricing.
  checkout('main');
  branch('feature/pricing');
  commit('priya', 'feat(pricing): annual discount and enterprise plan', [['src/pricing.ts', PRICING
    .replace("  { id: 'business', name: 'Business', monthly: 29, seats: 50 },", "  { id: 'business', name: 'Business', monthly: 29, seats: 50 },\n  { id: 'enterprise', name: 'Enterprise', monthly: 99, seats: 500 },")
    .replace('  return plan.monthly * 12;', '  return Math.round(plan.monthly * 12 * 0.8);')
    .replace("  return amount === 0 ? 'Free' : '$' + amount;", () => "  return amount === 0 ? 'Free' : '$' + amount.toFixed(2);")]]);
  checkout('main');
  commit('sam', 'feat(pricing): euro prices', [['src/pricing.ts', PRICING
    .replace("  { id: 'business', name: 'Business', monthly: 29, seats: 50 },", "  { id: 'business', name: 'Business', monthly: 27, seats: 50 },")
    .replace('  return plan.monthly * 12;', '  return plan.monthly * 11;')
    .replace("  return amount === 0 ? 'Free' : '$' + amount;", "  return amount === 0 ? 'Free' : amount + ' €';")]]);
  commit('alex', 'chore: bump to 1.3.0-dev', [['package.json', '{\n  "name": "aurora",\n  "version": "1.3.0-dev",\n  "private": true\n}\n']]);

  // Worktrees for the agents panel.
  const searchTree = path.join(root, `${name}-search-v2`);
  git(repo, ['worktree', 'add', '-q', '-b', 'agent/search-v2', slash(searchTree)]);
  fs.appendFileSync(path.join(searchTree, 'src', 'search', 'index.ts'), '\nexport const SEARCH_VERSION = 2;\n');
  git(repo, ['worktree', 'add', '-q', slash(path.join(root, `${name}-dark-mode`)), 'feature/dark-mode']);

  // A stash, then working changes: a file with several hunks, a staged file, a new file.
  append('src/router.ts', '\nexport function prefetch(path: string) {\n  return router.routes.get(path)?.();\n}\n');
  git(repo, ['stash', 'push', '-q', '-m', 'wip: route prefetching']);
  write('src/search/index.ts', FUZZY_SEARCH);
  append('README.md', '\n## Search\n\nType in the search box to filter any list; `fuzzy` matches letters in order.\n');
  git(repo, ['add', 'README.md']);
  write('src/search/fuzzy.test.ts', "import { search } from './index';\n\ntest('fuzzy matches letters in order', () => {\n  expect(search(['dashboard'], 'dbd', s => s, { limit: 5, fuzzy: true })).toEqual(['dashboard']);\n});\n");

  return { root, repo, origin: path.join(root, 'origin.git') };
}
