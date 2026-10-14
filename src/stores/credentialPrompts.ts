import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Requests emitted by the backend while a user-initiated fetch / pull / push / clone waits
// for an answer (see src-tauri/src/git/prompt.rs). Shown one at a time, oldest first.

interface Base { id: string; /** Warning only: nothing waits for an answer. */ notice: boolean }

export type CredentialRequest = Base & (
  | { kind: 'credentials'; host: string; url: string; username: string; rejected: boolean; can_remember: boolean }
  | { kind: 'passphrase'; key_path: string; rejected: boolean }
  | { kind: 'unknown_host_key'; host: string; port: number; key_type: string; fingerprint: string; other_key_types: string[] }
  | {
      kind: 'changed_host_key'; host: string; port: number; key_type: string; fingerprint: string;
      known_fingerprint: string; known_hosts_path: string; fix_command: string;
    }
  | { kind: 'certificate'; host: string; fingerprint: string; subject: string | null; issuer: string | null }
);

/** For trust prompts any answer means "trust"; `null` cancels. */
export interface CredentialAnswer { username?: string; secret?: string; remember?: boolean }

export function enqueueRequest(queue: CredentialRequest[], req: CredentialRequest): CredentialRequest[] {
  return queue.some(r => r.id === req.id) ? queue : [...queue, req];
}

export function removeRequest(queue: CredentialRequest[], id: string): CredentialRequest[] {
  return queue.some(r => r.id === id) ? queue.filter(r => r.id !== id) : queue;
}

const [queue, setQueue] = createSignal<CredentialRequest[]>([]);

export const pendingRequests = queue;
export const currentRequest = () => queue()[0] ?? null;
export const isCredentialPromptOpen = () => queue().length > 0;

export function receiveRequest(req: CredentialRequest) {
  setQueue(q => enqueueRequest(q, req));
}

/** The backend gave up waiting (operation cancelled or timed out). */
export function closeRequest(id: string) {
  setQueue(q => removeRequest(q, id));
}

/** Removes the dialog at once, then delivers the answer (notices expect none). */
export async function respond(req: CredentialRequest, answer: CredentialAnswer | null): Promise<void> {
  closeRequest(req.id);
  if (req.notice) return;
  try {
    await invoke('cmd_answer_credential_request', { id: req.id, answer });
  } catch {
    // The request already expired on the backend side: nothing is waiting any more.
  }
}

export async function listenCredentialRequests(): Promise<() => void> {
  const offRequest = await listen<CredentialRequest>('credential-request', e => receiveRequest(e.payload));
  const offClosed = await listen<{ id: string }>('credential-request-closed', e => closeRequest(e.payload.id));
  return () => { offRequest(); offClosed(); };
}
