import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn(() => Promise.resolve(null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...(args as [])) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import {
  enqueueRequest, removeRequest, receiveRequest, closeRequest, respond,
  currentRequest, pendingRequests, isCredentialPromptOpen, type CredentialRequest,
} from '../stores/credentialPrompts';

const pass = (id: string, notice = false): CredentialRequest => ({ id, notice, kind: 'passphrase', key_path: '/k', rejected: false });

describe('credential prompt queue', () => {
  beforeEach(() => {
    for (const r of pendingRequests()) closeRequest(r.id);
    invoke.mockClear();
  });

  it('keeps arrival order and ignores duplicate ids', () => {
    let q = enqueueRequest([], pass('a'));
    q = enqueueRequest(q, pass('b'));
    q = enqueueRequest(q, pass('a'));
    expect(q.map(r => r.id)).toEqual(['a', 'b']);
    expect(removeRequest(q, 'a').map(r => r.id)).toEqual(['b']);
    expect(removeRequest(q, 'missing')).toBe(q);
  });

  it('shows the oldest request first and moves on once answered', async () => {
    receiveRequest(pass('a'));
    receiveRequest(pass('b'));
    expect(isCredentialPromptOpen()).toBe(true);
    expect(currentRequest()?.id).toBe('a');
    await respond(currentRequest()!, { secret: 'pw' });
    expect(invoke).toHaveBeenCalledWith('cmd_answer_credential_request', { id: 'a', answer: { secret: 'pw' } });
    expect(currentRequest()?.id).toBe('b');
    await respond(currentRequest()!, null);
    expect(invoke).toHaveBeenLastCalledWith('cmd_answer_credential_request', { id: 'b', answer: null });
    expect(isCredentialPromptOpen()).toBe(false);
  });

  it('drops requests the backend closed and never answers notices', async () => {
    receiveRequest(pass('a'));
    receiveRequest(pass('n', true));
    closeRequest('a');
    expect(currentRequest()?.id).toBe('n');
    await respond(currentRequest()!, null);
    expect(invoke).not.toHaveBeenCalled();
    expect(currentRequest()).toBeNull();
  });

  it('survives an answer to an expired request', async () => {
    invoke.mockImplementationOnce(() => Promise.reject('expired'));
    receiveRequest(pass('a'));
    await expect(respond(currentRequest()!, null)).resolves.toBeUndefined();
    expect(isCredentialPromptOpen()).toBe(false);
  });
});
