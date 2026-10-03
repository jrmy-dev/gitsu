// Builds a throwaway repository with a realistic history so every Gitsu
// feature has something to act on: branches, merges, tags, a stash, a bare
// remote, a guaranteed merge conflict and a dirty working tree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function git(cwd, args, env = {}) {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString().trim();
}

export function buildFixture(root) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });

  git(root, ['init', '-q', '--bare', 'origin.git']);
  const demo = path.join(root, 'demo');
  git(root, ['init', '-q', '-b', 'main', 'demo']);
  git(demo, ['config', 'user.name', 'Test User']);
  git(demo, ['config', 'user.email', 'test@example.com']);
  git(demo, ['config', 'core.autocrlf', 'false']);

  let day = 1;
  const commit = (file, line, msg) => {
    fs.appendFileSync(path.join(demo, file), line + '\n');
    git(demo, ['add', file]);
    const date = `2026-01-${String(day++).padStart(2, '0')}T10:00:00`;
    git(demo, ['commit', '-q', '-m', msg], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };
  const merge = (branch) => {
    const date = `2026-01-${String(day++).padStart(2, '0')}T10:00:00`;
    git(demo, ['merge', '-q', '--no-ff', branch, '-m', `Merge branch '${branch}'`],
      { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };

  commit('README.md', '# Demo', 'chore: initial commit');
  commit('app.js', 'console.log(1)', 'feat: add app');
  git(demo, ['remote', 'add', 'origin', path.join(root, 'origin.git').split(path.sep).join('/')]);
  git(demo, ['push', '-q', '-u', 'origin', 'main']);

  git(demo, ['checkout', '-qb', 'feature/login']);
  commit('login.js', 'login()', 'feat: login form');
  commit('login.js', 'validate()', 'feat: login validation');
  git(demo, ['checkout', '-q', 'main']);
  commit('app.js', 'console.log(2)', 'fix: app crash');
  git(demo, ['checkout', '-qb', 'feature/api']);
  commit('api.js', 'fetch()', 'feat: api client');
  git(demo, ['checkout', '-q', 'main']);
  merge('feature/login');
  git(demo, ['tag', 'v0.1.0']);
  git(demo, ['checkout', '-q', 'feature/api']);
  commit('api.js', 'retry()', 'feat: api retry');
  git(demo, ['checkout', '-q', 'main']);
  commit('README.md', 'More docs', 'docs: readme');
  merge('feature/api');
  git(demo, ['tag', '-a', 'v0.2.0', '-m', 'Release 0.2.0']);
  git(demo, ['checkout', '-qb', 'hotfix/typo']);
  commit('README.md', 'typo fix', 'fix: typo');
  git(demo, ['checkout', '-q', 'main']);
  commit('app.js', 'console.log(3)', 'feat: app v3');
  git(demo, ['push', '-q', 'origin', 'main', 'feature/api', 'hotfix/typo', '--tags']);

  git(demo, ['checkout', '-qb', 'conflict-branch']);
  fs.writeFileSync(path.join(demo, 'conflict.txt'), 'conflict side A\n');
  git(demo, ['add', 'conflict.txt']);
  git(demo, ['commit', '-qm', 'feat: side A']);
  git(demo, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(demo, 'conflict.txt'), 'conflict side B\n');
  git(demo, ['add', 'conflict.txt']);
  git(demo, ['commit', '-qm', 'feat: side B']);

  fs.appendFileSync(path.join(demo, 'app.js'), 'stash me\n');
  git(demo, ['stash', 'push', '-q', '-m', 'wip stash']);

  fs.appendFileSync(path.join(demo, 'README.md'), 'modified\n');
  fs.writeFileSync(path.join(demo, 'untracked.txt'), 'new file\n');
  fs.appendFileSync(path.join(demo, 'api.js'), 'staged change\n');
  git(demo, ['add', 'api.js']);

  return { root, demo, origin: path.join(root, 'origin.git') };
}

export { git };

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const dir = process.argv[2] ?? path.resolve('e2e/.fixture');
  const { demo } = buildFixture(dir);
  console.log(demo);
}
