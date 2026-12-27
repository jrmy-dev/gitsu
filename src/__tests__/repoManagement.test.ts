import { describe, expect, it } from 'vitest';
import {
  IDLE_BULK, bulkCounts, bulkReducer, filterLibrary, hasNoRemote, nextBulkItem, sortLibrary, withRemotes,
  type BulkState, type RepoSummary,
} from '../utils/repoManagement';
import { pathKey } from '../utils/shellUtils';
import { columnsFor, registerWorkspaceColumn } from '../components/workspaceColumns';

const repo = (name: string, path = `C:\\src\\${name}`) => ({ name, path });
const summary = (path: string, s: Partial<RepoSummary>): RepoSummary => ({
  path, available: true, branch: 'main', dirty: false, changes: 0, ahead: 0, behind: 0, last_fetch: null, ...s,
});

describe('repository management view', () => {
  const list = [repo('web'), repo('Api'), repo('gitsu', 'D:\\work\\gitsu'), repo('docs')];

  it('leaves repositories without a remote out of Fetch all and Pull all', () => {
    const summaries = {
      [pathKey(list[0].path)]: summary(list[0].path, { remotes: 0 }),
      [pathKey(list[1].path)]: summary(list[1].path, { remotes: 2 }),
      // An older backend sends no count: unknown keeps the repository in.
      [pathKey(list[2].path)]: summary(list[2].path, {}),
    };
    expect(withRemotes(list, summaries).map(r => r.name)).toEqual(['Api', 'gitsu', 'docs']);
    expect(hasNoRemote(summaries[pathKey(list[0].path)])).toBe(true);
    expect(hasNoRemote(summaries[pathKey(list[2].path)])).toBe(false);
    expect(hasNoRemote(undefined)).toBe(false);
  });

  it('filters by every word of name or path', () => {
    expect(filterLibrary(list, '').length).toBe(4);
    expect(filterLibrary(list, 'API').map(r => r.name)).toEqual(['Api']);
    expect(filterLibrary(list, 'work gitsu').map(r => r.name)).toEqual(['gitsu']);
    expect(filterLibrary(list, 'src d').map(r => r.name)).toEqual(['docs']);
  });

  it('sorts by name, path or attention needed', () => {
    expect(sortLibrary(list, 'name').map(r => r.name)).toEqual(['Api', 'docs', 'gitsu', 'web']);
    expect(sortLibrary(list, 'path').map(r => r.name)).toEqual(['Api', 'docs', 'web', 'gitsu']);
    const summaries = {
      [pathKey(list[0].path)]: summary(list[0].path, { behind: 2 }),
      [pathKey(list[2].path)]: summary(list[2].path, { dirty: true, changes: 3 }),
      [pathKey(list[3].path)]: summary(list[3].path, { available: false }),
    };
    expect(sortLibrary(list, 'status', summaries).map(r => r.name)).toEqual(['docs', 'gitsu', 'web', 'Api']);
    // The input is not reordered.
    expect(list[0].name).toBe('web');
  });
});

describe('bulk operations', () => {
  const start = (): BulkState => bulkReducer(IDLE_BULK, { type: 'start', op: 'pull', repos: [repo('a'), repo('b'), repo('c'), repo('a')] });

  it('runs repositories one by one and records each outcome', () => {
    let s = start();
    expect(s.items.map(i => i.status)).toEqual(['pending', 'pending', 'pending']);
    const a = nextBulkItem(s)!;
    s = bulkReducer(s, { type: 'item-start', path: a.path });
    // A second bulk operation cannot start meanwhile.
    expect(bulkReducer(s, { type: 'start', op: 'fetch', repos: [repo('z')] })).toBe(s);
    s = bulkReducer(s, { type: 'item-done', path: a.path, message: 'Fast-forwarded' });
    const b = nextBulkItem(s)!;
    expect(b.name).toBe('b');
    s = bulkReducer(s, { type: 'item-failed', path: b.path, error: 'diverged' });
    s = bulkReducer(s, { type: 'item-skipped', path: nextBulkItem(s)!.path, message: 'busy' });
    expect(nextBulkItem(s)).toBeNull();
    s = bulkReducer(s, { type: 'finish' });
    expect(bulkCounts(s)).toEqual({ done: 1, failed: 1, skipped: 1, total: 3, finished: 3 });
    expect(s.items[1].message).toBe('diverged');
    expect(bulkReducer(s, { type: 'dismiss' })).toEqual(IDLE_BULK);
  });

  it('cancel stops after the repository in progress', () => {
    let s = start();
    s = bulkReducer(s, { type: 'item-start', path: s.items[0].path });
    s = bulkReducer(s, { type: 'cancel' });
    expect(nextBulkItem(s)).toBeNull();
    s = bulkReducer(s, { type: 'item-done', path: s.items[0].path });
    s = bulkReducer(s, { type: 'finish' });
    expect(s.items.map(i => i.status)).toEqual(['done', 'skipped', 'skipped']);
    expect(s.running).toBe(false);
    // Dismissing a running operation is refused.
    expect(bulkReducer(start(), { type: 'dismiss' }).running).toBe(true);
  });
});

describe('workspace overview columns', () => {
  it('keeps a column with a check only for the workspaces it applies to', async () => {
    registerWorkspaceColumn({ id: 'hosted-test', label: 'Hosted', width: '1fr', render: () => null, shownFor: async paths => paths.includes('C:\\src\\web') });
    registerWorkspaceColumn({ id: 'broken-test', label: 'Broken', width: '1fr', render: () => null, shownFor: () => Promise.reject(new Error('offline')) });
    const ids = async (paths: string[]) => (await columnsFor(paths)).map(c => c.id);
    expect(await ids(['C:\\src\\web'])).toEqual(['name', 'branch', 'status', 'sync', 'hosted-test']);
    // Columns without a check always show; a failed check hides its column.
    expect(await ids(['C:\\src\\docs'])).toEqual(['name', 'branch', 'status', 'sync']);
  });
});
