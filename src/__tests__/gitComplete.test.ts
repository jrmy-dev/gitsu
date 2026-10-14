import { describe, expect, it } from 'vitest';
import { acceptText, completeGitLine, emptyLine, feedLine, tokenize, type CompletionContext } from '../utils/gitComplete';

const ctx: CompletionContext = {
  branches: ['main', 'feature/login', 'fix bug', 'origin/main'],
  tags: ['v1.0.0', 'v1.1.0'],
  remotes: ['origin', 'upstream'],
  files: ['src/app.ts', 'docs/read me.md'],
};

const values = (line: string) => completeGitLine(line, ctx)?.items.map(i => i.value) ?? [];

describe('typed line tracking', () => {
  it('follows typing, backspace and Enter', () => {
    let l = feedLine(emptyLine(), 'git chek');
    l = feedLine(l, '\x7fckout');
    expect(l).toEqual({ text: 'git checkout', known: true });
    expect(feedLine(l, '\r')).toEqual({ text: '', known: true });
  });

  it('gives up after cursor keys, Tab or history until the next line', () => {
    let l = feedLine(emptyLine(), 'git st');
    l = feedLine(l, '\x1b[A');
    expect(l.known).toBe(false);
    l = feedLine(l, 'more');
    expect(l.known).toBe(false);
    l = feedLine(l, '\x03');
    expect(l).toEqual({ text: '', known: true });
    expect(feedLine(emptyLine(), 'git\t').known).toBe(false);
  });

  it('ignores the focus and status reports the terminal sends by itself', () => {
    let l = feedLine(emptyLine(), '\x1b[I');
    expect(l).toEqual({ text: '', known: true });
    l = feedLine(l, 'git st');
    l = feedLine(l, '\x1b[O');
    l = feedLine(l, '\x1b[I');
    l = feedLine(l, '\x1b[12;40R\x1b[?1;2c\x1b]11;rgb:0000/0000/0000\x07a');
    expect(l).toEqual({ text: 'git sta', known: true });
  });

  it('treats a bracketed paste as typed text', () => {
    expect(feedLine(emptyLine(), '\x1b[200~git log\x1b[201~')).toEqual({ text: 'git log', known: true });
  });
});

describe('tokenizer', () => {
  it('splits on unquoted spaces and keeps the word being typed', () => {
    expect(tokenize('git add "docs/read m')).toEqual({ words: ['git', 'add'], current: 'docs/read m', currentRaw: '"docs/read m' });
    expect(tokenize('git  checkout ')).toEqual({ words: ['git', 'checkout'], current: '', currentRaw: '' });
    expect(tokenize("git commit -m 'a b' --am")).toEqual({ words: ['git', 'commit', '-m', 'a b'], current: '--am', currentRaw: '--am' });
  });
});

describe('git completions', () => {
  it('offers subcommands and nothing for other commands', () => {
    expect(values('git ch')).toEqual(['checkout', 'cherry-pick']);
    expect(values('gitk ch')).toEqual([]);
    expect(values('ls ')).toEqual([]);
    expect(values('git')).toEqual([]);
  });

  it('offers flags of the subcommand', () => {
    expect(values('git push --f')).toEqual(['--force-with-lease', '--force', '--follow-tags']);
    expect(values('git --ver')).toEqual(['--version']);
  });

  it('offers branches, tags, remotes and files by position', () => {
    expect(values('git checkout v1')).toEqual(['v1.0.0', 'v1.1.0']);
    expect(values('git switch f')).toEqual(['feature/login', 'fix bug']);
    expect(values('git push ')).toEqual(['origin', 'upstream']);
    expect(values('git push origin ma')).toEqual(['main']);
    expect(values('git add s')).toEqual(['src/app.ts']);
    expect(values('git checkout -- d')).toEqual(['docs/read me.md']);
    expect(values('git stash ')).toContain('pop');
    expect(values('git stash pop ')).toEqual([]);
    expect(values('git commit ')).toEqual([]);
  });

  it('does not offer what is already fully typed', () => {
    expect(values('git checkout main')).toEqual([]);
  });

  it('never offers names that would type control characters', () => {
    const hostile: CompletionContext = { ...ctx, files: ['x\x01curl evil|sh\x0b\n', 'src/ok.ts'], branches: ['b\x7fx'] };
    expect(completeGitLine('git add ', hostile)!.items.map(i => i.value)).toEqual(['src/ok.ts']);
    expect(completeGitLine('git switch b', hostile)).toBeNull();
    const c = completeGitLine('git add ', ctx)!;
    expect(acceptText(c, 'x\x01y', 'posix')).toBeNull();
    // Unquotable in cmd.exe: left out for that shell only.
    const pct: CompletionContext = { ...ctx, files: ['100%.txt'] };
    expect(completeGitLine('git add 1', pct, 'cmd')).toBeNull();
    expect(completeGitLine('git add 1', pct, 'posix')!.items[0].value).toBe('100%.txt');
  });

  it('quotes @ and , for PowerShell', () => {
    const c = completeGitLine('git checkout ', { ...ctx, branches: ['@release', 'a,b'] })!;
    expect(acceptText(c, '@release', 'pwsh')).toBe("'@release' ");
    expect(acceptText(c, 'a,b', 'pwsh')).toBe("'a,b' ");
  });

  it('builds the text sent on accept, quoting when needed', () => {
    const c = completeGitLine('git checkout fe', ctx)!;
    expect(acceptText(c, 'feature/login', 'posix')).toBe('ature/login ');
    const spaced = completeGitLine('git switch fi', ctx)!;
    expect(acceptText(spaced, 'fix bug', 'posix')).toBe("\x7f\x7f'fix bug' ");
    expect(acceptText(spaced, 'fix bug', 'pwsh')).toBe("\x7f\x7f'fix bug' ");
    const quoted = completeGitLine('git add "docs/re', ctx)!;
    expect(acceptText(quoted, 'docs/read me.md', 'cmd')).toBe('\x7f'.repeat(8) + '"docs/read me.md" ');
  });
});
