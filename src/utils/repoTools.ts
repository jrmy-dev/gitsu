// Pure helpers for worktrees, submodules, GitFlow, sparse checkout and automated bisect.
import type { WorktreeInfo } from '../types';
import { validateRefName } from './refNames';

// ── Worktrees ────────────────────────────────────────────────────────────────

/** Local branch checked out in a worktree ("feat/x"), or null when detached. */
export function worktreeBranch(wt: Pick<WorktreeInfo, 'branch' | 'is_detached'>): string | null {
  if (wt.is_detached || !wt.branch.startsWith('refs/heads/')) return null;
  return wt.branch.slice('refs/heads/'.length);
}

/** Folder name for a worktree of `ref`: path separators and spaces become dashes. */
export function worktreeLeaf(ref: string): string {
  const leaf = ref.trim().replace(/^refs\/(heads|remotes|tags)\//, '').replace(/[\\/\s:]+/g, '-').replace(/^-+|-+$/g, '');
  return leaf || 'worktree';
}

/** Suggested folder next to the repository: `<parent>/<repo>-<ref>`. */
export function suggestWorktreePath(repoPath: string, ref: string): string {
  const trimmed = repoPath.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const parent = cut > 0 ? trimmed.slice(0, cut) : trimmed;
  const name = cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
  return `${parent}${sep}${name}-${worktreeLeaf(ref)}`;
}

/** Paths as git and the UI print them can differ in separators, case (Windows) and a trailing slash. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** A 40 / 64 hex SHA (a commit picked in the graph), as opposed to a branch name. */
export function looksLikeSha(ref: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(ref.trim());
}

// ── Sparse checkout ──────────────────────────────────────────────────────────

/** One pattern per line; blank lines and `#` comments dropped. */
export function parsePatterns(text: string): string[] {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

/** Cone mode takes directories only: why `pattern` is not one, or null. */
export function conePatternProblem(pattern: string): string | null {
  if (/[*?[\]!]/.test(pattern)) return `"${pattern}": cone mode takes folders, not wildcards or negations`;
  if (pattern.includes('..')) return `"${pattern}": ".." is not allowed`;
  return null;
}

// ── GitFlow ──────────────────────────────────────────────────────────────────

export type FlowKind = 'feature' | 'release' | 'hotfix' | 'support';

export interface GitFlowConfig {
  main_branch: string;
  develop_branch: string;
  feature_prefix: string;
  release_prefix: string;
  hotfix_prefix: string;
  support_prefix: string;
  version_tag_prefix: string;
}

export interface FlowBranch { kind: FlowKind; name: string; branch: string }

export interface GitFlowStatus {
  initialized: boolean;
  config: GitFlowConfig;
  branches: FlowBranch[];
  current: FlowBranch | null;
  /** A finish stopped on conflicts; `completed`: its merge or rebase was completed since. */
  pending: { kind: FlowKind; name: string; step: string; completed: boolean } | null;
}

export interface FinishOptions { tag_message?: string | null; delete_branch: boolean; rebase: boolean }

export interface FinishResult { done: boolean; paused: string | null; conflicts: string[]; message: string }

export const FLOW_KINDS: FlowKind[] = ['feature', 'release', 'hotfix', 'support'];

export function flowPrefix(cfg: GitFlowConfig, kind: FlowKind): string {
  return { feature: cfg.feature_prefix, release: cfg.release_prefix, hotfix: cfg.hotfix_prefix, support: cfg.support_prefix }[kind];
}

export function flowLabel(kind: FlowKind): string {
  return kind[0].toUpperCase() + kind.slice(1);
}

/** The branch a start creates from, unless the user picks another one. */
export function flowBase(cfg: GitFlowConfig, kind: FlowKind): string {
  return kind === 'feature' || kind === 'release' ? cfg.develop_branch : cfg.main_branch;
}

/** Why `name` cannot be started as a `kind` branch, or null. */
export function flowNameProblem(cfg: GitFlowConfig, kind: FlowKind, name: string): string | null {
  if (!name.trim()) return `Enter a ${kind} name`;
  const err = validateRefName(`${flowPrefix(cfg, kind)}${name.trim()}`, 'branch');
  return err ? err.replace(/^Branch name/, 'Name') : null;
}

/** Problems of an init form: branch names and prefixes. */
export function gitflowConfigProblem(cfg: GitFlowConfig): string | null {
  for (const [label, b] of [['Main', cfg.main_branch], ['Develop', cfg.develop_branch]] as const) {
    const err = validateRefName(b, 'branch');
    if (err) return `${label} branch: ${err}`;
  }
  if (cfg.main_branch.trim() === cfg.develop_branch.trim()) return 'The main and develop branches must be different';
  for (const kind of FLOW_KINDS) {
    const p = flowPrefix(cfg, kind);
    if (!p.trim()) return `${flowLabel(kind)} prefix is required`;
    if (validateRefName(`${p}x`, 'branch')) return `${flowLabel(kind)} prefix "${p}" is not valid`;
  }
  if (cfg.version_tag_prefix && validateRefName(`${cfg.version_tag_prefix}1`, 'tag')) return 'Version tag prefix is not valid';
  return null;
}

/** What a finish will do, in order (shown before running it). */
export function finishPlan(cfg: GitFlowConfig, kind: FlowKind, name: string, opts: FinishOptions): string[] {
  const branch = `${flowPrefix(cfg, kind)}${name}`;
  const steps: string[] = [];
  if (kind === 'feature') {
    if (opts.rebase) steps.push(`Rebase ${branch} on ${cfg.develop_branch}`);
    steps.push(`Merge ${branch} into ${cfg.develop_branch} (no fast-forward)`);
  } else if (kind === 'release' || kind === 'hotfix') {
    steps.push(`Merge ${branch} into ${cfg.main_branch} (no fast-forward)`);
    steps.push(`Tag ${cfg.main_branch} as ${cfg.version_tag_prefix}${name}`);
    steps.push(`Merge ${branch} into ${cfg.develop_branch} (no fast-forward)`);
  }
  if (opts.delete_branch) steps.push(`Delete ${branch}`);
  steps.push(`Check out ${cfg.develop_branch}`);
  return steps;
}

// ── Automated bisect ─────────────────────────────────────────────────────────

export interface BisectRunStepDTO {
  tested_sha: string;
  verdict: 'good' | 'bad' | 'skip';
  exit_code: number | null;
  output: string;
}

/** "abc1234 good (exit 0)". */
export function describeRunStep(step: BisectRunStepDTO): string {
  const code = step.exit_code === null ? 'no exit code' : `exit ${step.exit_code}`;
  return `${step.tested_sha.slice(0, 7)} ${step.verdict} (${code})`;
}

/** A paused GitFlow finish continues by itself only once its own merge / rebase was completed. */
export function shouldResumeFlow(status: Pick<GitFlowStatus, 'pending'>): boolean {
  return !!status.pending?.completed;
}
