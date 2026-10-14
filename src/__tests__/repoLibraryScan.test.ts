import { describe, it, expect, vi } from 'vitest';

type Call = { folders: string[]; refresh: boolean };
const calls: Call[] = [];
const releases: (() => void)[] = [];
const invoke = vi.fn((cmd: string, args: Call) => {
  if (cmd !== 'cmd_scan_project_folders') return Promise.resolve(null);
  calls.push({ folders: [...args.folders], refresh: args.refresh });
  return new Promise(resolve => releases.push(() => resolve(args.folders.map(folder => ({ folder, repos: [], truncated: false, error: null, scanned_at: 0 })))));
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...(args as [string, Call])) }));

import { addProjectFolder, folderScans, scanProjectFolders, scanning } from '../stores/repoLibrary';

const tick = () => new Promise(r => setTimeout(r, 0));

describe('project folder scans', () => {
  it('scans a folder added during a running scan once that scan ends', async () => {
    addProjectFolder('/work/a');
    const first = scanProjectFolders(false);
    await tick();
    expect(scanning()).not.toBeNull();
    addProjectFolder('/work/b');
    await scanProjectFolders(false);
    await scanProjectFolders(true);
    expect(calls).toHaveLength(1);
    releases.shift()!();
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ folders: ['/work/a', '/work/b'], refresh: true });
    releases.shift()!();
    await first;
    expect(folderScans().map(s => s.folder)).toEqual(['/work/a', '/work/b']);
    expect(scanning()).toBeNull();
    expect(calls).toHaveLength(2);
  });
});
