// AI entry points shared by menus, panels and the command palette: explain, compose,
// recompose, and the one-time "what will be sent" confirmation per feature.
import { invoke } from '@tauri-apps/api/core';
import { registerActions, type AppAction } from './registry';
import { openModal } from '../stores/appStore';
import { activeRepoId, getActiveRepo, selectedCommitSha } from '../stores/repoStore';
import { multiSelected } from '../components/graph/selection';
import { isWorktreeWipSha, WIP_SHA } from '../components/graph/graphModel';
import { confirm } from '../components/ConfirmDialog';
import { toastError } from '../utils/errorHandler';
import { AI_FEATURES, describePayload, type AiFeature, type AIStyles, type PayloadSummary } from '../utils/aiStyles';
import type { ComposeSource } from '../utils/aiCompose';

/** Mirrors Rust `ExplainTarget`. */
export type ExplainTarget =
  | { kind: 'commits'; shas: string[] }
  | { kind: 'stash'; index: number }
  | { kind: 'working'; scope?: 'staged' | 'unstaged' | 'all' }
  | { kind: 'branch'; name: string; base?: string | null };

/** Mirrors Rust `AiRequest`. */
export type AiRequest =
  | { feature: 'commit'; template?: string }
  | { feature: 'pr'; base_sha: string; head_sha: string }
  | { feature: 'explain'; target: ExplainTarget }
  | { feature: 'compose'; source: ComposeSource }
  | { feature: 'stash' }
  | { feature: 'conflict'; path: string; content?: string | null };

export interface ExplainModalProps { target: ExplainTarget; title: string }
export interface ComposeModalProps { source: ComposeSource }

let acknowledged: Set<string> | null = null;

async function acknowledgedFeatures(): Promise<Set<string>> {
  if (acknowledged) return acknowledged;
  try {
    const styles = await invoke<AIStyles>('cmd_get_ai_styles');
    acknowledged = new Set(styles.acknowledged ?? []);
  } catch {
    acknowledged = new Set();
  }
  return acknowledged;
}

/** Forgets the cached acknowledgements (after saving AI settings). */
export function resetAiConsentCache(): void {
  acknowledged = null;
}

/**
 * Before a feature first sends anything: shows what will be sent (file count, size, files
 * left out as secrets) and asks to continue. Later uses go straight through.
 */
export async function ensureAiConsent(repoId: string, request: AiRequest): Promise<boolean> {
  const feature = request.feature as AiFeature;
  if ((await acknowledgedFeatures()).has(feature)) return true;
  let summary: PayloadSummary;
  try {
    summary = await invoke<PayloadSummary>('cmd_ai_preview', { repoId, request });
  } catch (e) {
    toastError(e, 'AI request not possible');
    return false;
  }
  if (summary.acknowledged) {
    acknowledged?.add(feature);
    return true;
  }
  const label = AI_FEATURES.find(f => f.id === feature)?.label ?? 'This AI feature';
  const { message, detail } = describePayload(summary, label);
  const ok = await confirm({ title: 'Send to the AI provider?', message, detail, confirmLabel: 'Send', focusCancel: true });
  if (!ok) return false;
  try {
    await invoke('cmd_ai_acknowledge', { feature });
    acknowledged?.add(feature);
  } catch (e) {
    toastError(e, 'Could not save the confirmation');
  }
  return true;
}

// ── Entry points (also used by the graph and sidebar menus) ──────────────────

export function explain(target: ExplainTarget, title: string): void {
  openModal('ai-explain', { target, title } satisfies ExplainModalProps);
}

export function explainCommits(shas: string[]): void {
  const list = shas.filter(Boolean);
  if (!list.length) return;
  explain({ kind: 'commits', shas: list }, list.length === 1 ? `Commit ${list[0].slice(0, 7)}` : `${list.length} commits`);
}

export function explainStash(index: number): void {
  explain({ kind: 'stash', index }, `stash@{${index}}`);
}

export function explainWorking(scope: 'staged' | 'unstaged' | 'all' = 'all'): void {
  explain({ kind: 'working', scope }, scope === 'all' ? 'Working changes' : `${scope[0].toUpperCase()}${scope.slice(1)} changes`);
}

export function explainBranch(name: string, base?: string | null): void {
  explain({ kind: 'branch', name, base: base ?? null }, `Branch ${name}`);
}

export function composeCommits(scope: 'staged' | 'all' = 'all'): void {
  openModal('ai-compose', { source: { kind: 'working', scope } } satisfies ComposeModalProps);
}

/** Recomposes the unpushed commits above `base` (default: the first pushed commit or merge below HEAD). */
export function recomposeCommits(base: string | null = null): void {
  openModal('ai-compose', { source: { kind: 'range', base } } satisfies ComposeModalProps);
}

// ── Palette ──────────────────────────────────────────────────────────────────

function repoReady(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  if (r.missing) return 'The repository folder was not found';
  return true;
}

function selectedCommits(): string[] {
  const multi = multiSelected();
  const list = multi.length ? multi : [selectedCommitSha()].filter((s): s is string => !!s);
  return list.filter(s => s !== WIP_SHA && !isWorktreeWipSha(s));
}

const R = { needsRepo: true, enabled: repoReady } as const;

export const AI_ACTIONS: AppAction[] = [
  { id: 'ai.explainWorking', title: 'AI: Explain working changes', category: 'Working tree', keywords: ['ai', 'summary', 'describe', 'diff'], ...R, run: () => explainWorking('all') },
  { id: 'ai.explainStaged', title: 'AI: Explain staged changes', category: 'Working tree', keywords: ['ai', 'summary', 'describe'], ...R, run: () => explainWorking('staged') },
  { id: 'ai.composeWorking', title: 'AI: Compose commits from working changes…', category: 'Commit', keywords: ['ai', 'split', 'atomic', 'group'], ...R, run: () => composeCommits('all') },
  { id: 'ai.composeStaged', title: 'AI: Compose commits from staged changes…', category: 'Commit', keywords: ['ai', 'split', 'atomic', 'group'], ...R, run: () => composeCommits('staged') },
  { id: 'ai.recompose', title: 'AI: Recompose unpushed commits…', category: 'Commit', keywords: ['ai', 'rewrite', 'split', 'squash', 'clean up history'], ...R, run: () => recomposeCommits(null) },
  {
    id: 'ai.explainCommits', title: 'AI: Explain selected commits', category: 'History', keywords: ['ai', 'summary', 'describe'], needsRepo: true,
    enabled: () => {
      const ready = repoReady();
      if (ready !== true) return ready;
      return selectedCommits().length > 0 || 'Select a commit in the graph first';
    },
    run: () => explainCommits(selectedCommits()),
  },
  {
    id: 'ai.explainBranch', title: 'AI: Explain current branch', category: 'Branch', keywords: ['ai', 'summary', 'describe', 'compare'], needsRepo: true,
    enabled: () => {
      const ready = repoReady();
      if (ready !== true) return ready;
      return !!getActiveRepo()?.branch || 'HEAD is detached';
    },
    run: () => { const b = getActiveRepo()?.branch; if (b && activeRepoId()) explainBranch(b); },
  },
  { id: 'ai.styles', title: 'AI: Styles and instructions…', category: 'Application', keywords: ['ai', 'message', 'presets', 'language', 'prompt'], run: () => openModal('ai-settings', 'styles') },
];

let registered = false;

export function registerAiActions(): void {
  if (registered) return;
  registered = true;
  registerActions(AI_ACTIONS);
}

registerAiActions();
