// Commit signature statuses: fetched in batches (requests made in the same tick share one
// backend call; the graph asks for its visible rows once the scrolling settles) and cached per
// repository tab and commit id (a fork may trust other keys). The backend caches too and verifies a few at a time.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { SignatureInfo } from '../utils/signing';

/** Most commit ids `cmd_get_signature_statuses` accepts in one call. */
export const MAX_PER_CALL = 1000;
const BATCH = 200;
// Past this, the cache starts over (the backend still has the statuses): the graph of a huge
// history scrolled end to end would otherwise copy an ever larger record on every batch.
const MAX_CACHED = 50_000;
const [statuses, setStatuses] = createSignal<Record<string, SignatureInfo>>({});
const waiting = new Map<string, Set<string>>();
/** Status keys asked to the backend and not answered yet. */
const inFlight = new Set<string>();
// Bumped when the statuses are forgotten: answers to older requests are dropped, since they
// were computed with the keys and allowed signers of before.
let epoch = 0;
const [generation, setGeneration] = createSignal(0);
/** Changes whenever the statuses are forgotten, for views that request them by themselves. */
export const signatureGeneration = generation;

export function statusKey(repoId: string, sha: string): string {
  return `${repoId}:${sha.toLowerCase()}`;
}
let scheduled = false;

const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * The commit ids of `shas` worth asking for: full ids only, each once, none already known or
 * requested (`isKnown`), at most `limit`.
 */
export function shasToRequest(shas: readonly string[], isKnown: (sha: string) => boolean, limit = MAX_PER_CALL): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const sha of shas) {
    if (out.length >= limit) break;
    const key = sha.toLowerCase();
    if (seen.has(key) || !FULL_ID.test(sha) || isKnown(sha)) continue;
    seen.add(key);
    out.push(sha);
  }
  return out;
}

const isKnownIn = (repoId: string) => (sha: string) => {
  const key = statusKey(repoId, sha);
  return key in statuses() || inFlight.has(key);
};

async function fetchStatuses(repoId: string, shas: string[]): Promise<void> {
  const gen = epoch;
  const keys = shas.map(s => statusKey(repoId, s));
  for (const k of keys) inFlight.add(k);
  try {
    const infos = await invoke<SignatureInfo[]>('cmd_get_signature_statuses', { repoId, shas });
    // Results stay keyed by the repository they were asked for, so a tab switched meanwhile
    // never shows them; only a reset makes them stale.
    if (gen !== epoch || !Array.isArray(infos)) return;
    const full = Object.keys(statuses()).length > MAX_CACHED;
    const next = full ? {} : { ...statuses() };
    for (const info of infos) next[statusKey(repoId, info.sha)] = info;
    setStatuses(next);
    if (full) setGeneration(g => g + 1);
  } catch {
    // Statuses are decoration: a failed batch leaves the badges empty.
  } finally {
    if (gen === epoch) for (const k of keys) inFlight.delete(k);
  }
}

async function flush(): Promise<void> {
  scheduled = false;
  const batches = [...waiting.entries()];
  waiting.clear();
  for (const [repoId, set] of batches) {
    const shas = shasToRequest([...set], isKnownIn(repoId), Infinity);
    for (let i = 0; i < shas.length; i += BATCH) await fetchStatuses(repoId, shas.slice(i, i + BATCH));
  }
}

/** Asks for the status of `sha` (a full commit id) unless already known or requested. */
export function requestSignature(repoId: string, sha: string): void {
  if (isKnownIn(repoId)(sha) || waiting.get(repoId)?.has(sha)) return;
  if (!waiting.has(repoId)) waiting.set(repoId, new Set());
  waiting.get(repoId)!.add(sha);
  if (!scheduled) {
    scheduled = true;
    queueMicrotask(() => void flush());
  }
}

/**
 * Asks at once, in one backend call, for the statuses of `shas` not known or requested yet
 * (the visible rows of the graph once the scrolling settles).
 */
export function requestSignatures(repoId: string, shas: readonly string[]): Promise<void> {
  const missing = shasToRequest(shas, isKnownIn(repoId));
  return missing.length ? fetchStatuses(repoId, missing) : Promise.resolve();
}

export function signatureOf(repoId: string, sha: string): SignatureInfo | undefined {
  return statuses()[statusKey(repoId, sha)];
}

/** Forgets every status here and in the backend (keys imported, allowed signers changed). */
export async function clearSignatures(): Promise<void> {
  epoch++;
  await invoke('cmd_clear_signature_cache').catch(() => {});
  // Again: requests made while the backend was clearing may have been answered from its old cache.
  epoch++;
  inFlight.clear();
  setStatuses({});
  setGeneration(g => g + 1);
}
