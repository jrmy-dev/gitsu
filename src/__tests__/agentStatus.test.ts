import { describe, expect, it } from 'vitest';
import {
  cardStatus, cardStatusLabel, cardStatusTone, reduceStatuses, splitArgs, type AgentState, type StatusMap,
} from '../utils/agentStatus';

const T1 = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
const T2 = '2b4e28ba-2fa1-11d2-883f-0016d3cca427';
const st = (terminal: string, at: number, status: AgentState['status']): AgentState => ({ terminal, session_id: 's', cwd: '/w', status, at });

describe('agent status reducer', () => {
  it('keeps the latest status per terminal', () => {
    let m: StatusMap = {};
    m = reduceStatuses(m, { type: 'update', state: st(T1, 10, { kind: 'running' }) });
    m = reduceStatuses(m, { type: 'update', state: st(T1, 20, { kind: 'tool', tool: 'Bash' }) });
    m = reduceStatuses(m, { type: 'update', state: st(T1, 15, { kind: 'idle' }) });
    expect(m[T1].status).toEqual({ kind: 'tool', tool: 'Bash' });
    m = reduceStatuses(m, { type: 'snapshot', states: [st(T1, 5, { kind: 'stopped' }), st(T2, 1, { kind: 'idle' })] });
    expect(m[T1].status.kind).toBe('tool');
    expect(m[T2].status.kind).toBe('idle');
    const same = reduceStatuses(m, { type: 'forget', terminal: 'nope' });
    expect(same).toBe(m);
    m = reduceStatuses(m, { type: 'forget', terminal: T1 });
    expect(Object.keys(m)).toEqual([T2]);
  });
});

describe('card status', () => {
  it('derives from the agent session and its live status', () => {
    expect(cardStatus(null, null)).toEqual({ kind: 'none' });
    expect(cardStatus({ exitCode: null }, null)).toEqual({ kind: 'started' });
    expect(cardStatus({ exitCode: null }, { kind: 'permission', message: 'Allow Bash?' })).toEqual({ kind: 'permission', message: 'Allow Bash?' });
    expect(cardStatus({ exitCode: 0 }, { kind: 'running' })).toEqual({ kind: 'stopped' });
    expect(cardStatus({ exitCode: -1 }, null)).toEqual({ kind: 'stopped' });
    expect(cardStatus({ exitCode: 3 }, { kind: 'idle' })).toEqual({ kind: 'error', message: 'Exited with code 3' });
  });

  it('labels and tones', () => {
    expect(cardStatusLabel({ kind: 'tool', tool: 'Edit' })).toBe('Using Edit');
    expect(cardStatusLabel({ kind: 'waiting', message: 'x' })).toBe('Waiting for input');
    expect(cardStatusTone({ kind: 'permission', message: '' })).toBe('attention');
    expect(cardStatusTone({ kind: 'error', message: '' })).toBe('error');
    expect(cardStatusTone({ kind: 'started' })).toBe('busy');
    expect(cardStatusTone({ kind: 'none' })).toBe('muted');
  });
});

describe('custom agent arguments', () => {
  it('split like a command line, quotes grouping words', () => {
    expect(splitArgs(`--model "big model" -v 'a b'`)).toEqual(['--model', 'big model', '-v', 'a b']);
    expect(splitArgs('   ')).toEqual([]);
  });
});
