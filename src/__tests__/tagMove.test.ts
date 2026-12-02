import { describe, it, expect } from 'vitest';
import { moveTagBlocker, moveTagRemotePrompt, tagRewritePrompt } from '../utils/tagMove';

describe('moveTagBlocker', () => {
  const tags = ['v1', 'v2'];
  it('names what is missing before the tag can move', () => {
    expect(moveTagBlocker('', 'HEAD', tags)).toBe('Choose the tag to move');
    expect(moveTagBlocker('v9', 'HEAD', tags)).toBe('There is no tag named v9');
    expect(moveTagBlocker('v1', '  ', tags)).toBe('Enter the commit to move it to');
    expect(moveTagBlocker(' v1 ', 'abc1234', tags)).toBeNull();
  });
});

describe('moveTagRemotePrompt', () => {
  it('names the remote and the commit it holds, and says it is a force push', () => {
    const p = moveTagRemotePrompt('v1', 'origin', 'abcdef1234567');
    expect(p.title).toBe('Update tag v1 on origin?');
    expect(p.message).toContain('origin still has v1 at abcdef1');
    expect(p.confirmLabel).toBe('Force push to origin');
  });
  it('shows the commit of an annotated tag, not its own id', () => {
    expect(moveTagRemotePrompt('v1', 'origin', 'aaaaaaa1111', 'bbbbbbb2222').message).toContain('at commit bbbbbbb');
  });
});

describe('tagRewritePrompt', () => {
  const base = { name: 'v1', signed: false, target_sha: 'abcdef1234' };
  it('converts a lightweight tag into an annotated one', () => {
    const p = tagRewritePrompt({ ...base, annotated: false }, false);
    expect(p.title).toBe('Make v1 an annotated tag?');
    expect(p.confirmLabel).toBe('Create annotated tag');
    expect(p.message).toContain('abcdef1');
  });
  it('re-creates an annotated tag and mentions signing changes', () => {
    expect(tagRewritePrompt({ ...base, annotated: true }, true).message).toContain(', signed');
    expect(tagRewritePrompt({ ...base, annotated: true, signed: true }, false).message).toContain(', unsigned');
    expect(tagRewritePrompt({ ...base, annotated: true }, false).title).toBe('Re-create tag v1?');
  });
});
