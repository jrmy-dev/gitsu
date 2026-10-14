// Git command completion for the integrated terminal, best effort: the typed line is rebuilt
// from what the user sends to the shell (no shell parsing beyond that line). Anything that
// moves the cursor or lets the shell rewrite the line (arrows, history, Tab, Ctrl+R…) makes
// the line unknown until the next Enter / Ctrl+C.
import { CONTROL_CHARS, quoteForShell, type ShellKind } from './terminalText';

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
/**
 * Reports xterm sends on its own, not typed: focus in / out (focus tracking, which PSReadLine
 * turns on), cursor position and device attribute replies, OSC replies. Seen as keystrokes they
 * made every fresh line, and any line once the window lost focus, unknown.
 */
const TERMINAL_REPORTS = /\x1b\[(?:I|O|\d+;\d+R|[?>][\d;]*c|\d*n)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export interface TypedLine {
  text: string;
  /** False once the line can no longer be followed. */
  known: boolean;
}

export function emptyLine(): TypedLine {
  return { text: '', known: true };
}

/** The typed line after the shell receives `data` (keystrokes or a paste). */
export function feedLine(line: TypedLine, data: string): TypedLine {
  let { text, known } = line;
  // A bracketed paste is plain typed text for our purpose.
  const input = data.startsWith(PASTE_START) && data.endsWith(PASTE_END)
    ? data.slice(PASTE_START.length, -PASTE_END.length)
    : data.replace(TERMINAL_REPORTS, '');
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = ch.charCodeAt(0);
    if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15') {
      text = '';
      known = true;
    } else if (ch === '\x7f' || ch === '\b') {
      text = text.slice(0, -1);
    } else if (ch === '\x1b') {
      known = false;
      break;
    } else if (code < 0x20) {
      known = false;
    } else {
      text += ch;
    }
  }
  return { text, known };
}

export interface Tokens {
  /** Complete words before the one being typed (quotes removed). */
  words: string[];
  /** The word being typed, quotes removed ('' after a space). */
  current: string;
  /** The word being typed as typed (what must be erased to replace it). */
  currentRaw: string;
}

/** Splits a command line on unquoted whitespace ('…' and "…" group, quotes removed). */
export function tokenize(line: string): Tokens {
  const words: string[] = [];
  let word = '';
  let raw = '';
  let quote: string | null = null;
  let inWord = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null; else word += ch;
      raw += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
      raw += ch;
    } else if (ch === ' ' || ch === '\t') {
      if (inWord) words.push(word);
      word = '';
      raw = '';
      inWord = false;
    } else {
      word += ch;
      raw += ch;
      inWord = true;
    }
  }
  return { words, current: word, currentRaw: raw };
}

export const GIT_SUBCOMMANDS = [
  'add', 'am', 'apply', 'bisect', 'blame', 'branch', 'checkout', 'cherry-pick', 'clean', 'clone', 'commit',
  'config', 'describe', 'diff', 'fetch', 'grep', 'init', 'log', 'merge', 'mv', 'pull', 'push', 'rebase',
  'reflog', 'remote', 'reset', 'restore', 'revert', 'rm', 'shortlog', 'show', 'stash', 'status',
  'submodule', 'switch', 'tag', 'worktree',
];

const GLOBAL_FLAGS = ['--help', '--version', '--no-pager'];

const FLAGS: Record<string, string[]> = {
  add: ['--all', '--patch', '--update', '--intent-to-add', '--dry-run', '--force', '--verbose'],
  branch: ['--all', '--remotes', '--delete', '--move', '--copy', '--list', '--set-upstream-to', '--unset-upstream', '--merged', '--no-merged', '--contains', '--show-current', '--verbose', '-D', '-d', '-m', '-a', '-r', '-u', '-v', '-vv'],
  checkout: ['-b', '-B', '--track', '--no-track', '--detach', '--force', '--orphan', '--merge', '--patch', '--ours', '--theirs', '--'],
  'cherry-pick': ['--continue', '--abort', '--skip', '--quit', '--edit', '--no-commit', '--signoff', '-x', '--mainline'],
  clean: ['-n', '-f', '-d', '-x', '-X', '--dry-run', '--force', '--interactive'],
  commit: ['--message', '--amend', '--all', '--no-edit', '--no-verify', '--signoff', '--gpg-sign', '--fixup', '--squash', '--allow-empty', '--author', '--date', '--patch', '-m', '-a', '-S'],
  diff: ['--staged', '--cached', '--stat', '--name-only', '--name-status', '--word-diff', '--ignore-all-space', '--check', '--color-words', '--'],
  fetch: ['--all', '--prune', '--prune-tags', '--tags', '--depth', '--unshallow', '--dry-run', '--force', '--verbose'],
  log: ['--oneline', '--graph', '--all', '--decorate', '--stat', '--patch', '--follow', '--author', '--grep', '--since', '--until', '--first-parent', '--no-merges', '--reverse', '--format', '-n', '--'],
  merge: ['--no-ff', '--ff-only', '--squash', '--abort', '--continue', '--no-commit', '--edit', '--no-edit', '--strategy', '--strategy-option', '--message'],
  pull: ['--rebase', '--no-rebase', '--ff-only', '--no-ff', '--autostash', '--all', '--prune', '--tags', '--verbose'],
  push: ['--force-with-lease', '--force', '--set-upstream', '--tags', '--follow-tags', '--delete', '--all', '--dry-run', '--no-verify', '--atomic', '-u'],
  rebase: ['--interactive', '--continue', '--abort', '--skip', '--onto', '--autosquash', '--autostash', '--rebase-merges', '--exec', '--root', '--edit-todo', '-i'],
  remote: ['--verbose', '-v'],
  reset: ['--soft', '--mixed', '--hard', '--keep', '--merge', '--patch', '--'],
  restore: ['--staged', '--worktree', '--source', '--patch', '--ours', '--theirs', '--'],
  revert: ['--continue', '--abort', '--skip', '--no-edit', '--no-commit', '--mainline'],
  rm: ['--cached', '--force', '-r', '--dry-run', '--'],
  show: ['--stat', '--name-only', '--name-status', '--format', '--oneline'],
  stash: ['--include-untracked', '--keep-index', '--patch', '--message', '--all', '-u', '-m'],
  status: ['--short', '--branch', '--porcelain', '--untracked-files', '--ignored', '-s', '-b'],
  switch: ['--create', '--force-create', '--detach', '--track', '--no-track', '--guess', '--orphan', '--discard-changes', '-c', '-C'],
  tag: ['--annotate', '--sign', '--delete', '--list', '--message', '--force', '--contains', '-a', '-d', '-l', '-m', '-s'],
  worktree: [],
};

const SUB_SUBCOMMANDS: Record<string, string[]> = {
  stash: ['push', 'pop', 'apply', 'drop', 'list', 'show', 'clear', 'branch'],
  remote: ['add', 'remove', 'rename', 'set-url', 'get-url', 'show', 'prune', 'update'],
  worktree: ['add', 'list', 'remove', 'move', 'prune', 'lock', 'unlock', 'repair'],
  bisect: ['start', 'good', 'bad', 'skip', 'reset', 'run', 'log', 'visualize'],
  submodule: ['update', 'init', 'status', 'sync', 'add', 'deinit', 'foreach', 'summary'],
};

export interface CompletionContext {
  branches: string[];
  tags: string[];
  remotes: string[];
  /** Changed files (paths relative to the repository). */
  files: string[];
}

export type CandidateKind = 'command' | 'flag' | 'branch' | 'tag' | 'remote' | 'file';

export interface Candidate { value: string; kind: CandidateKind }

export interface Completion {
  items: Candidate[];
  /** What the user typed of the word being completed (erased on accept). */
  typed: string;
  typedRaw: string;
}

const MAX_ITEMS = 12;

const REF_COMMANDS = new Set(['merge', 'rebase', 'cherry-pick', 'log', 'diff', 'reset', 'show', 'branch', 'revert', 'describe', 'shortlog']);
const FILE_COMMANDS = new Set(['add', 'restore', 'rm', 'mv', 'blame']);

function kindsFor(sub: string, args: string[], ctx: CompletionContext): Candidate[] {
  const of = (list: string[], kind: CandidateKind) => list.map(value => ({ value, kind }));
  const refs = () => [...of(ctx.branches, 'branch'), ...of(ctx.tags, 'tag')];
  const afterDashDash = args.includes('--');
  const positional = args.filter(a => !a.startsWith('-'));
  if (SUB_SUBCOMMANDS[sub] && positional.length === 0) return of(SUB_SUBCOMMANDS[sub], 'command');
  if (afterDashDash && (sub === 'checkout' || sub === 'diff' || sub === 'log' || sub === 'reset' || sub === 'restore' || sub === 'rm')) {
    return of(ctx.files, 'file');
  }
  if (FILE_COMMANDS.has(sub)) return of(ctx.files, 'file');
  if (sub === 'checkout') return refs();
  if (sub === 'switch') return of(ctx.branches, 'branch');
  if (sub === 'push' || sub === 'pull' || sub === 'fetch') {
    return positional.length === 0 ? of(ctx.remotes, 'remote') : of(ctx.branches, 'branch');
  }
  if (sub === 'remote') return of(ctx.remotes, 'remote');
  if (sub === 'tag') return of(ctx.tags, 'tag');
  if (sub === 'stash' && positional.length >= 1) return [];
  if (REF_COMMANDS.has(sub)) return refs();
  return [];
}

/**
 * Completions for a `git …` line, or null when the line is not a git command being typed.
 * Names that cannot be typed safely (control characters, or unquotable for `shell`) are left
 * out: a repository's file or branch names are not trusted.
 */
export function completeGitLine(line: string, ctx: CompletionContext, shell?: ShellKind): Completion | null {
  if (!/^\s*git\s/.test(line)) return null;
  const { words, current, currentRaw } = tokenize(line);
  if (words[0] !== 'git') return null;
  let pool: Candidate[];
  if (words.length === 1) {
    if (current.startsWith('-')) pool = GLOBAL_FLAGS.map(value => ({ value, kind: 'flag' }));
    else pool = GIT_SUBCOMMANDS.map(value => ({ value, kind: 'command' }));
  } else {
    const sub = words[1];
    const args = words.slice(2);
    pool = current.startsWith('-')
      ? (FLAGS[sub] ?? []).map(value => ({ value, kind: 'flag' as const }))
      : kindsFor(sub, args, ctx);
  }
  const seen = new Set<string>();
  const items = pool
    .filter(c => c.value.startsWith(current) && c.value !== current)
    .filter(c => !CONTROL_CHARS.test(c.value) && (!shell || SAFE_WORD.test(c.value) || quoteForShell(c.value, shell) !== null))
    .filter(c => (seen.has(c.value) ? false : (seen.add(c.value), true)))
    .slice(0, MAX_ITEMS);
  return items.length ? { items, typed: current, typedRaw: currentRaw } : null;
}

/** Read literally by every shell: no `@` / `,` (PowerShell splatting, arrays), `%` `^` (cmd),
 * `~` (home expansion), and no leading `=` (zsh path expansion). */
const SAFE_WORD = /^[A-Za-z0-9_+:./-][A-Za-z0-9_+=:./-]*$/;

/** What to send to the shell to replace the typed word with `value` (plus a space), or null
 * when `value` cannot be typed safely in this shell. */
export function acceptText(completion: Completion, value: string, shell: ShellKind): string | null {
  if (CONTROL_CHARS.test(value)) return null;
  if (SAFE_WORD.test(value)) {
    if (completion.typedRaw === completion.typed && value.startsWith(completion.typed)) return value.slice(completion.typed.length) + ' ';
    return '\x7f'.repeat(completion.typedRaw.length) + value + ' ';
  }
  const quoted = quoteForShell(value, shell);
  return quoted === null ? null : '\x7f'.repeat(completion.typedRaw.length) + quoted + ' ';
}
