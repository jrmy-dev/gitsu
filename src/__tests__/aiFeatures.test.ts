import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../components/ConfirmDialog', () => ({ confirm: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { confirm } from '../components/ConfirmDialog';
import {
  acceptConflictSuggestion, confidenceLabel, conflictBlocks, dropGroup, moveGroup, moveUnits, planFromDraft, planProblem, setMessage, splitFiles, toGroupSpecs, unitsByFile,
  type ChangeUnit, type ComposeDraft,
} from '../utils/aiCompose';
import { describePayload, emptyStyles, formatBytes, presetsFor, styleCount, styleOf, togglePreset, withStyle, type PayloadSummary } from '../utils/aiStyles';
import { AI_ACTIONS, ensureAiConsent, explainCommits, resetAiConsentCache } from '../actions/aiActions';
import { getAction } from '../actions/registry';
import { activeModal, closeModal } from '../stores/appStore';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const mockConfirm = confirm as unknown as ReturnType<typeof vi.fn>;

const unit = (id: string, path: string, hunk: number | null): ChangeUnit => ({ id, path, hunk, label: 'modified', patch: '', added: 1, removed: 0 });

const draft: ComposeDraft = {
  units: [unit('u1', 'a.ts', 0), unit('u2', 'a.ts', 1), unit('u3', 'b.ts', null)],
  excluded: ['.env'],
  fingerprint: 'f',
  base: null,
  commits: [],
  groups: [{ message: 'feat: one', changes: ['u1', 'u3'] }, { message: 'fix: two', changes: ['u2'] }],
  truncated: false,
};

describe('compose plan editing', () => {
  it('moves changes between groups and drops emptied groups', () => {
    let plan = planFromDraft(draft);
    const [g1, g2] = plan.groups;
    plan = moveUnits(plan, ['u2'], g1.key);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].units).toEqual(['u1', 'u3', 'u2']);
    plan = moveUnits(plan, ['u3'], 'new');
    expect(plan.groups.map(g => g.units)).toEqual([['u1', 'u2'], ['u3']]);
    expect(planProblem(plan)).toBe('Commit 2 needs a message');
    plan = setMessage(plan, plan.groups[1].key, 'chore: b');
    expect(planProblem(plan)).toBeNull();
    expect(g2.key).not.toBe(plan.groups[1].key);
  });

  it('drops and restores changes, reorders groups', () => {
    let plan = planFromDraft(draft);
    plan = dropGroup(plan, plan.groups[1].key);
    expect(plan.dropped).toEqual(['u2']);
    plan = moveUnits(plan, ['u3'], 'drop');
    expect(plan.dropped).toEqual(['u2', 'u3']);
    plan = moveUnits(plan, ['u2'], plan.groups[0].key);
    expect(plan.dropped).toEqual(['u3']);
    plan = moveUnits(plan, ['u3'], 'new');
    plan = moveGroup(plan, plan.groups[1].key, -1);
    expect(plan.groups[0].units).toEqual(['u3']);
    expect(moveGroup(plan, plan.groups[0].key, -1)).toBe(plan);
    plan = dropGroup(dropGroup(plan, plan.groups[0].key), plan.groups[1].key);
    expect(planProblem(plan)).toMatch(/every change was dropped/);
  });

  it('builds the apply payload by path and hunk', () => {
    const plan = planFromDraft(draft);
    expect(toGroupSpecs(plan, draft.units)).toEqual([
      { message: 'feat: one', units: [{ path: 'a.ts', hunk: 0 }, { path: 'b.ts', hunk: null }] },
      { message: 'fix: two', units: [{ path: 'a.ts', hunk: 1 }] },
    ]);
    expect(splitFiles(plan, draft.units)).toEqual(new Set(['a.ts']));
    expect(unitsByFile(['u1', 'u3', 'u2'], draft.units).map(f => [f.path, f.units.length])).toEqual([['a.ts', 2], ['b.ts', 1]]);
  });

  it('accepts a conflict suggestion only where the block still is', () => {
    const block = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n';
    const text = `top\n${block}bottom\n`;
    const h = { index: 0, block };
    expect(acceptConflictSuggestion(text, h, 'ab\n')).toBe('top\nab\nbottom\n');
    expect(acceptConflictSuggestion('top\nedited\n', h, 'ab\n')).toBeNull();
    expect(acceptConflictSuggestion(text, h, '$&$1')).toBe('top\n$&$1bottom\n');
  });

  it('replaces the right one of two identical conflict blocks', () => {
    const block = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n';
    const other = '<<<<<<< HEAD\nc\n||||||| base\nz\n=======\nd\n>>>>>>> x\n';
    const text = `1\n${block}2\n${other}3\n${block}4\n`;
    expect(conflictBlocks(text).map(b => b.block)).toEqual([block, other, block]);
    // The second identical block (index 2) first: the first one stays.
    const second = acceptConflictSuggestion(text, { index: 2, block }, 'SECOND\n')!;
    expect(second).toBe(`1\n${block}2\n${other}3\nSECOND\n4\n`);
    // Then index 0, after index 2 was accepted.
    expect(acceptConflictSuggestion(second, { index: 0, block }, 'FIRST\n', [2])).toBe(`1\nFIRST\n2\n${other}3\nSECOND\n4\n`);
    // Index 2 after 0 and 1 were accepted: it is now the only block left.
    const afterTwo = `1\nFIRST\n2\nX\n3\n${block}4\n`;
    expect(acceptConflictSuggestion(afterTwo, { index: 2, block }, 'S\n', [0, 1])).toBe('1\nFIRST\n2\nX\n3\nS\n4\n');
    // Hand edits made the position wrong and two identical blocks remain: refused.
    expect(acceptConflictSuggestion(`${block}${block}`, { index: 5, block }, 'Q\n')).toBeNull();
  });

  it('does not take another identical block after one was resolved by hand', () => {
    const block = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n';
    const original = `1\n${block}2\n${block}3\n${block}4\n`;
    const hunks = [0, 1, 2].map(index => ({ index, block, before: `${index + 1}\n`, after: `${index + 2}\n` }));
    expect(conflictBlocks(original)).toHaveLength(3);
    // Block 0 resolved by hand: hunk 1's position (1) now points at the old block 2.
    const manual = `1\nMANUAL\n2\n${block}3\n${block}4\n`;
    expect(acceptConflictSuggestion(manual, hunks[1], 'ONE\n', [], 3)).toBe(`1\nMANUAL\n2\nONE\n3\n${block}4\n`);
    expect(acceptConflictSuggestion(manual, hunks[2], 'TWO\n', [], 3)).toBe(`1\nMANUAL\n2\n${block}3\nTWO\n4\n`);
    // Without surrounding lines to tell them apart, it refuses rather than guess.
    const bare = [0, 1, 2].map(index => ({ index, block }));
    expect(acceptConflictSuggestion(manual, bare[1], 'X\n', [], 3)).toBeNull();
    // Nothing resolved by hand: the position is trusted.
    expect(acceptConflictSuggestion(original, bare[1], 'X\n', [], 3)).toBe(`1\n${block}2\nX\n3\n${block}4\n`);
  });
});

describe('AI styles', () => {
  it('toggles only the presets a feature accepts', () => {
    let s = emptyStyles();
    s = togglePreset(s, 'commit', 'summary50');
    s = togglePreset(s, 'explain', 'summary50');
    expect(styleOf(s, 'commit').presets).toEqual(['summary50']);
    expect(styleOf(s, 'explain').presets).toEqual([]);
    s = togglePreset(s, 'commit', 'summary50');
    expect(styleOf(s, 'commit').presets).toEqual([]);
    s = withStyle(s, 'pr', { custom: 'Use headings', presets: ['issue'] });
    expect(styleCount(s, 'pr')).toBe(2);
    expect(presetsFor('conflict')).toEqual(['concise', 'language']);
    // The commit-format template is the one source of the message format.
    expect(presetsFor('commit')).not.toContain('conventional');
  });

  it('describes what will be sent', () => {
    const summary: PayloadSummary = {
      feature: 'explain', files: 3, file_names: ['a', 'b', 'c'], bytes: 2048, excluded: ['.env'], truncated: true,
      provider: 'Anthropic', model: 'm', endpoint: 'https://api.anthropic.com/v1', acknowledged: false,
    };
    const { message, detail } = describePayload(summary, 'Explain');
    expect(message).toContain('3 files (2.0 KB');
    expect(message).toContain('shortened');
    expect(detail).toContain('Not sent (may contain secrets): .env');
    expect(formatBytes(10)).toBe('10 B');
  });
});

describe('AI consent and entry points', () => {
  beforeEach(() => { mockInvoke.mockReset(); mockConfirm.mockReset(); resetAiConsentCache(); closeModal(); });

  const preview = (acknowledged = false): PayloadSummary => ({
    feature: 'explain', files: 1, file_names: ['a.ts'], bytes: 100, excluded: [], truncated: false,
    provider: 'OpenAI', model: 'm', endpoint: 'https://api.openai.com/v1', acknowledged,
  });

  it('asks once per feature before sending', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_get_ai_styles') return { max_input_tokens: 8000, features: {}, acknowledged: [] };
      if (cmd === 'cmd_ai_preview') return preview();
      return undefined;
    });
    mockConfirm.mockResolvedValue(true);
    const req = { feature: 'explain', target: { kind: 'working' } } as const;
    expect(await ensureAiConsent('r', req)).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_ai_preview', { repoId: 'r', request: req });
    expect(mockInvoke).toHaveBeenCalledWith('cmd_ai_acknowledge', { feature: 'explain' });
    mockInvoke.mockClear();
    expect(await ensureAiConsent('r', req)).toBe(true);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockConfirm).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the user declines', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_get_ai_styles') return { max_input_tokens: 8000, features: {}, acknowledged: [] };
      if (cmd === 'cmd_ai_preview') return preview();
      return undefined;
    });
    mockConfirm.mockResolvedValue(false);
    expect(await ensureAiConsent('r', { feature: 'stash' })).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalledWith('cmd_ai_acknowledge', expect.anything());
  });

  it('skips the question for acknowledged features', async () => {
    mockInvoke.mockResolvedValueOnce({ max_input_tokens: 8000, features: {}, acknowledged: ['compose'] });
    expect(await ensureAiConsent('r', { feature: 'compose', source: { kind: 'working', scope: 'all' } })).toBe(true);
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('opens the explain modal and registers palette actions', () => {
    explainCommits(['abcdef123456', '']);
    expect(activeModal()).toEqual({ name: 'ai-explain', props: { target: { kind: 'commits', shas: ['abcdef123456'] }, title: 'Commit abcdef1' } });
    for (const a of AI_ACTIONS) expect(getAction(a.id)).toBe(a);
  });
});

describe('confidenceLabel', () => {
  it('writes the badge in sentence case', () => {
    expect(confidenceLabel('high')).toBe('High confidence');
    expect(confidenceLabel('low')).toBe('Low confidence');
  });
});

describe('AI settings dirty state', () => {
  const settle = () => new Promise(r => setTimeout(r, 0));
  const answer = (model: string) => (cmd: string) => {
    if (cmd === 'cmd_get_ai_settings') return Promise.resolve({ provider: 'openrouter', model, base_url: null, template: 'conventional', has_key: true });
    if (cmd === 'cmd_ai_list_models') return Promise.resolve({ models: [{ id: 'openrouter/auto', name: 'Auto', context_length: null, free: false }], source: 'live', error: null, current_known: model === 'openrouter/auto' });
    if (cmd === 'cmd_get_ai_styles') return Promise.resolve(emptyStyles());
    return Promise.resolve(null);
  };

  async function mount(model: string) {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(answer(model));
    const { render } = await import('solid-js/web');
    const { AISettingsForm, aiFormDirty, aiFormActions } = await import('../components/modals/AISettings');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => AISettingsForm(), host);
    for (let i = 0; i < 5; i++) await settle();
    // Save is drawn by the Settings footer from these actions.
    return { host, actions: aiFormActions, aiFormDirty, done: () => { dispose(); host.remove(); } };
  }

  // A false positive would ask "Discard the AI changes?" on every tab change after opening the AI tab.
  it('is clean after a load, also with a saved model the provider no longer lists', async () => {
    for (const model of ['openrouter/auto', 'retired/model']) {
      const m = await mount(model);
      expect(m.aiFormDirty()).toBe(false);
      expect(m.actions()?.disabled).toBe(true);
      m.done();
    }
  });

  it('becomes dirty when a key is typed, and clean again on unmount', async () => {
    const m = await mount('openrouter/auto');
    const key = m.host.querySelector<HTMLInputElement>('#ai-api-key')!;
    key.value = 'sk-test';
    key.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(m.aiFormDirty()).toBe(true);
    expect(m.actions()?.disabled).toBe(false);
    expect(m.actions()?.why).toBe('Unsaved changes');
    m.done();
    expect(m.aiFormDirty()).toBe(false);
    expect(m.actions()).toBeNull();
  });
});
