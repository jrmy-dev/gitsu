import { describe, it, expect } from 'vitest';
import {
  appendCoAuthors, buildCommitMessage, filterAuthors, parseCoAuthor, parseCommitMessage, stripTemplateComments, subjectLimit, templateToDraft,
} from '../utils/commitMessage';
import type { CommitDraft } from '../stores/repoStore';

const TYPES = ['feat', 'fix', 'chore', 'docs'];
const BASE: CommitDraft = { template: 'conventional', type: 'feat', scope: '', emoji: '✨', subject: '', body: '', push: false };

/** What an amend without edits produces: parse into the draft, then rebuild. */
function roundTrip(message: string, template: CommitDraft['template']): string {
  return buildCommitMessage({ ...BASE, template, ...parseCommitMessage(message, template, TYPES) });
}

describe('commit message parse → build round trip', () => {
  it('keeps the breaking-change marker', () => {
    expect(roundTrip('feat!: drop node 16', 'conventional')).toBe('feat!: drop node 16');
    expect(roundTrip('fix(api)!: rename field', 'conventional')).toBe('fix(api)!: rename field');
    expect(parseCommitMessage('feat!: x', 'conventional', TYPES).breaking).toBe(true);
  });

  it('adds no type to a message that had none', () => {
    expect(roundTrip('Update README', 'conventional')).toBe('Update README');
    expect(parseCommitMessage('Update README', 'conventional', TYPES).type).toBe('');
  });

  it('keeps unknown prefixes as plain text', () => {
    expect(roundTrip('deps: bump vite', 'conventional')).toBe('deps: bump vite');
  });

  it('keeps scope and body', () => {
    const msg = 'fix(ui): align toolbar\n\nThe icons were 1px off.\n\n- second paragraph';
    expect(roundTrip(msg, 'conventional')).toBe(msg);
  });

  it('adds no emoji in gitmoji mode when there was none', () => {
    expect(roundTrip('Plain subject', 'gitmoji')).toBe('Plain subject');
    expect(roundTrip('🐛 fix crash', 'gitmoji')).toBe('🐛 fix crash');
  });

  it('is identity for freeform', () => {
    expect(roundTrip('feat: anything\n\nbody', 'freeform')).toBe('feat: anything\n\nbody');
  });

  it('normalizes CRLF and surrounding blank lines only', () => {
    expect(roundTrip('feat: x\r\n\r\nbody\r\n', 'conventional')).toBe('feat: x\n\nbody');
  });

  it('builds an explicit breaking draft', () => {
    expect(buildCommitMessage({ ...BASE, type: 'chore', breaking: true, subject: 'x' })).toBe('chore!: x');
    expect(buildCommitMessage({ ...BASE, type: '', scope: 'ignored', subject: 'x' })).toBe('x');
  });
});

describe('commit template', () => {
  it('uses the first line as summary and the rest as body', () => {
    expect(templateToDraft('Summary\r\n\r\nWhy:\n# explain\n', '#')).toEqual({ subject: 'Summary', body: 'Why:\n# explain' });
    expect(templateToDraft('Only a summary\n', '#')).toEqual({ subject: 'Only a summary', body: '' });
  });

  it('has no summary when the template starts with a comment or a blank line', () => {
    expect(templateToDraft('# Title in 50 chars\n\n# Body\n', '#')).toEqual({ subject: '', body: '# Title in 50 chars\n\n# Body' });
    expect(templateToDraft('\n\n; hint', ';')).toEqual({ subject: '', body: '; hint' });
  });

  it('strips the template comment lines and the blank lines they leave', () => {
    const template = 'Summary\n\n# hint\n# end  \n';
    expect(stripTemplateComments('feat: x\n\n# hint\n\nbody\n# end', template, '#')).toBe('feat: x\n\nbody');
    expect(stripTemplateComments('a\r\n; c\r\nb', '; c', ';')).toBe('a\nb');
    expect(stripTemplateComments('# hint', template, '#')).toBe('');
  });

  it('keeps comment-like lines the user typed', () => {
    const template = '\n# Explain why\n';
    expect(stripTemplateComments('fix: x\n\n#123 fixes the crash\n# Explain why', template, '#'))
      .toBe('fix: x\n\n#123 fixes the crash');
    expect(stripTemplateComments('docs: x\n\n## Notes', template, '#')).toBe('docs: x\n\n## Notes');
    expect(stripTemplateComments('x  \n\n\n\ny', template, '#')).toBe('x  \n\n\n\ny');
    expect(stripTemplateComments('# Explain why', 'no comments', '#')).toBe('# Explain why');
  });

  it('prefills an edited template and strips only what is left of it', () => {
    const template = 'Summary\n\n# Why is this needed?\n';
    const draft = templateToDraft(template, '#');
    expect(draft).toEqual({ subject: 'Summary', body: '# Why is this needed?' });
    const edited = `fix: crash\n\n# Why is this needed?\nBecause #42 crashed.\n# Heading kept`;
    expect(stripTemplateComments(edited, template, '#')).toBe('fix: crash\n\nBecause #42 crashed.\n# Heading kept');
  });
});

describe('co-authors', () => {
  const ann = { name: 'Ann', email: 'ann@x.io' };
  const bob = { name: 'Bob B', email: 'bob@x.io' };

  it('parses free-form Name <email>', () => {
    expect(parseCoAuthor('  Bob B <bob@x.io> ')).toEqual(bob);
    expect(parseCoAuthor('bob@x.io')).toBeNull();
    expect(parseCoAuthor('Bob <not-an-email>')).toBeNull();
  });

  it('adds a trailer paragraph after a blank line', () => {
    expect(appendCoAuthors('feat: x', [ann])).toBe('feat: x\n\nCo-authored-by: Ann <ann@x.io>');
    expect(appendCoAuthors('feat: x\n\nbody\n', [ann, bob]))
      .toBe('feat: x\n\nbody\n\nCo-authored-by: Ann <ann@x.io>\nCo-authored-by: Bob B <bob@x.io>');
  });

  it('extends an existing trailer block and keeps its trailers', () => {
    expect(appendCoAuthors('fix: y\n\nSigned-off-by: Me <me@x.io>', [ann]))
      .toBe('fix: y\n\nSigned-off-by: Me <me@x.io>\nCo-authored-by: Ann <ann@x.io>');
  });

  it('never duplicates a co-author and leaves the message untouched when nothing is added', () => {
    const msg = 'fix: y\n\nCo-authored-by: Ann <ANN@x.io>  ';
    expect(appendCoAuthors(msg, [ann])).toBe(msg);
    expect(appendCoAuthors('a', [ann, { ...ann, name: 'Ann 2' }])).toBe('a\n\nCo-authored-by: Ann <ann@x.io>');
    expect(appendCoAuthors('subject  ', [])).toBe('subject  ');
  });

  it('filters authors by name or e-mail and skips the ones already added', () => {
    const all = [ann, bob, { name: 'Cid', email: 'cid@y.io' }];
    expect(filterAuthors(all, 'X.IO', [])).toEqual([ann, bob]);
    expect(filterAuthors(all, 'b', ['BOB@x.io'])).toEqual([]);
    expect(filterAuthors(all, '', [ann.email], 1)).toEqual([bob]);
  });
});

describe('subjectLimit', () => {
  it('counts what is left before the limit and what goes over it, without a sentence around it', () => {
    expect(subjectLimit(71).message).toBe('1 character left before 72');
    expect(subjectLimit(60).message).toBe('12 characters left before 72');
    expect(subjectLimit(73).message).toBe('1 character over 72');
    expect(subjectLimit(92)).toEqual({ level: 'over', message: '20 characters over 72' });
  });
});
