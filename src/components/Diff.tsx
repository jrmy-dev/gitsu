import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon } from '../icons';
import type { DiffMode } from '../App';
import { BlameGutter } from './BlameGutter';

// ─── Diff parser types ────────────────────────────────────────────────────────

interface DiffLine {
  aNum: number | null;
  bNum: number | null;
  type: '+' | '-' | ' ';
  code: string;
}

interface DiffHunk {
  header: string;
  ctx: string;
  lines: DiffLine[];
}

interface DiffFile {
  path: string;
  name: string;
  stat: 'A' | 'M' | 'D' | 'R';
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

// ─── Diff parser ──────────────────────────────────────────────────────────────

function parseDiff(raw: string): DiffFile[] {
  if (!raw.trim()) return [];
  const fileChunks = raw.split(/(?=^diff --git )/m).filter(s => s.startsWith('diff --git'));
  return fileChunks.map(chunk => {
    const lines = chunk.split('\n');
    const pathMatch = lines[0].match(/diff --git a\/.+ b\/(.+)/);
    const fullPath = pathMatch?.[1] ?? 'unknown';
    const parts = fullPath.split('/');
    const name = parts.pop() ?? fullPath;
    const path = parts.length ? parts.join('/') + '/' : '';

    let stat: 'A' | 'M' | 'D' | 'R' = 'M';
    if (chunk.includes('\nnew file mode')) stat = 'A';
    else if (chunk.includes('\ndeleted file mode')) stat = 'D';
    else if (chunk.includes('\nrename to ')) stat = 'R';

    const hunkChunks = chunk.split(/(?=^@@)/m).filter(s => s.startsWith('@@'));
    let additions = 0, deletions = 0;
    const hunks: DiffHunk[] = hunkChunks.map(hc => {
      const hlines = hc.split('\n');
      const hdrLine = hlines[0];
      const hunkMatch = hdrLine.match(/^(@@ .+? @@)(.*)/);
      const header = hunkMatch?.[1] ?? hdrLine;
      const ctx = hunkMatch?.[2]?.trim() ?? '';
      let aLine = 1, bLine = 1;
      const hdrRange = header.match(/-(\d+).*\+(\d+)/);
      if (hdrRange) { aLine = parseInt(hdrRange[1]); bLine = parseInt(hdrRange[2]); }

      const diffLines: DiffLine[] = [];
      for (const l of hlines.slice(1)) {
        if (!l.length) continue;
        const sym = l[0];
        const code = l.slice(1);
        if (sym === '+') {
          diffLines.push({ aNum: null, bNum: bLine++, type: '+', code });
          additions++;
        } else if (sym === '-') {
          diffLines.push({ aNum: aLine++, bNum: null, type: '-', code });
          deletions++;
        } else {
          diffLines.push({ aNum: aLine++, bNum: bLine++, type: ' ', code });
        }
      }
      return { header, ctx, lines: diffLines };
    });

    return { path, name, stat, additions, deletions, hunks };
  });
}

// ─── Line renderer ────────────────────────────────────────────────────────────

function DiffLineRow(props: { line: DiffLine; mode: 'inline' | 'split'; side?: 'left' | 'right' }): JSX.Element {
  const t = props.line.type;
  const cls = t === '+' ? 'add' : t === '-' ? 'rem' : 'ctx';
  const sym = t === '+' ? '+' : t === '-' ? '−' : '';
  if (props.mode === 'inline') {
    return (
      <div class={`row ${cls}`}>
        <div class="ln">{props.line.aNum ?? ''}</div>
        <div class="ln">{props.line.bNum ?? ''}</div>
        <div class="sym">{sym}</div>
        <div class="code">{props.line.code}</div>
      </div>
    );
  }
  if (props.side === 'left' && t === '+') return <></>;
  if (props.side === 'right' && t === '-') return <></>;
  return (
    <div class={`row ${cls}`}>
      <div class="ln">{props.side === 'left' ? (props.line.aNum ?? '') : (props.line.bNum ?? '')}</div>
      <div class="sym">{sym}</div>
      <div class="code">{props.line.code}</div>
    </div>
  );
}

// ─── Main Diff component ──────────────────────────────────────────────────────

interface DiffProps {
  repoId: string;
  selectedCommit: string | null;
  mode: DiffMode;
  onMode: (m: DiffMode) => void;
}

export function Diff(props: DiffProps): JSX.Element {
  const [files, setFiles] = createSignal<DiffFile[]>([]);
  const [activeIdx, setActiveIdx] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [showBlame, setShowBlame] = createSignal(false);

  createEffect(async () => {
    const commit = props.selectedCommit;
    const repoId = props.repoId;
    if (!commit || !repoId) { setFiles([]); return; }
    setLoading(true); setError(null);
    try {
      let raw = '';
      if (commit === 'WIP') {
        raw = await invoke<string>('cmd_get_workdir_diff', { repoId });
      } else {
        try {
          raw = await invoke<string>('cmd_get_diff', { repoId, fromSha: `${commit}^`, toSha: commit });
        } catch {
          raw = await invoke<string>('cmd_get_diff', { repoId, fromSha: '', toSha: commit });
        }
      }
      if (props.repoId !== repoId || props.selectedCommit !== commit) return;
      const parsed = parseDiff(raw);
      setFiles(parsed);
      setActiveIdx(0);
    } catch (e: unknown) {
      if (props.repoId !== repoId || props.selectedCommit !== commit) return;
      const msg = String(e);
      if (msg.includes('revspec') || msg.toLowerCase().includes('object not found')) {
        setFiles([]);
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  });

  const active = () => files()[activeIdx()];

  const statStyle = (stat: string) => ({
    background: stat === 'A' ? 'oklch(0.32 0.06 150 / 0.5)' : stat === 'D' ? 'oklch(0.32 0.06 25 / 0.5)' : 'oklch(0.32 0.06 80 / 0.5)',
    color: stat === 'A' ? 'var(--add)' : stat === 'D' ? 'var(--rem)' : 'var(--mod)',
    width: '13px', height: '13px', 'border-radius': '3px',
    display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center',
    'font-size': '9px', 'font-weight': '700', 'margin-right': '6px',
  });

  return (
    <div class="diff-wrap">
      <div class="diff-tabs">
        <For each={files().slice(0, 5)}>{(f, i) => (
          <div
            class={`diff-tab${activeIdx() === i() ? ' active' : ''}`}
            onClick={() => setActiveIdx(i())}
          >
            <span style={statStyle(f.stat)}>{f.stat}</span>
            <span>{f.name}</span>
            <span class="stat-add">+{f.additions}</span>
            <span class="stat-rem">−{f.deletions}</span>
          </div>
        )}</For>
        <div class="diff-toolbar">
          <div class="seg" style={{ display: "inline-flex", background: "var(--bg-2)", border: "1px solid var(--line)", "border-radius": "6px", padding: "2px" }}>
            <button
              onClick={() => props.onMode('inline')}
              style={{ background: props.mode === 'inline' ? 'var(--bg-3)' : 'transparent', color: props.mode === 'inline' ? 'var(--fg-0)' : 'var(--fg-1)', border: 0, padding: '3px 9px', 'font-size': '11.5px', 'border-radius': '4px', cursor: 'pointer' }}
            >Inline</button>
            <button
              onClick={() => props.onMode('split')}
              style={{ background: props.mode === 'split' ? 'var(--bg-3)' : 'transparent', color: props.mode === 'split' ? 'var(--fg-0)' : 'var(--fg-1)', border: 0, padding: '3px 9px', 'font-size': '11.5px', 'border-radius': '4px', cursor: 'pointer' }}
            >Split</button>
          </div>
          <button
            class="icon-btn-sm"
            title="Toggle blame"
            onClick={() => setShowBlame(!showBlame())}
            style={{ color: showBlame() ? 'var(--accent)' : 'var(--fg-2)' }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <rect x="2" y="2" width="12" height="12" rx="1"/>
              <line x1="6" y1="2" x2="6" y2="14"/>
              <line x1="2" y1="6" x2="14" y2="6"/>
            </svg>
          </button>
          <button class="icon-btn-sm" title="More">{Icon.more(13)}</button>
        </div>
      </div>

      <div class="diff-body">
        <Show when={!props.selectedCommit && !loading()}>
          <div style={{ padding: "24px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "12px", "text-align": "center" }}>
            Select a commit to view diff
          </div>
        </Show>
        <Show when={loading()}>
          <div style={{ padding: "12px 14px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
            Loading…
          </div>
        </Show>
        <Show when={error()}>
          <div style={{ padding: "12px 14px", color: "var(--rem)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
            {error()}
          </div>
        </Show>
        <Show when={active()}>
          {(f) => (
            <For each={f().hunks}>{(hunk) => (
              <>
                <div class="diff-hunk-head">
                  <span style={{ color: "var(--accent)" }}>{hunk.header}</span>
                  <span class="ctx">{hunk.ctx}</span>
                </div>
                <Show when={props.mode === 'inline'}>
                  <div style={{ display: 'flex' }}>
                    <Show when={showBlame() && f() && props.selectedCommit && props.selectedCommit !== 'WIP'}>
                      <BlameGutter
                        repoId={props.repoId}
                        filePath={f().path + f().name}
                        sha={props.selectedCommit ?? undefined}
                        lineCount={Math.max(...hunk.lines.map(l => l.bNum || l.aNum || 0), 0)}
                      />
                    </Show>
                    <div class="diff-inline">
                      <For each={hunk.lines}>{(ln) => (
                        <DiffLineRow line={ln} mode="inline"/>
                      )}</For>
                    </div>
                  </div>
                </Show>
                <Show when={props.mode === 'split'}>
                  <div class="diff-split">
                    <div class="pane">
                      <div style={{ display: 'flex' }}>
                        <Show when={showBlame() && f() && props.selectedCommit && props.selectedCommit !== 'WIP'}>
                          <BlameGutter
                            repoId={props.repoId}
                            filePath={f().path + f().name}
                            sha={props.selectedCommit ?? undefined}
                            lineCount={Math.max(...hunk.lines.map(l => l.aNum || 0), 0)}
                          />
                        </Show>
                        <div class="diff-inline" style={{ "grid-template-columns": "44px 22px 1fr" }}>
                          <For each={hunk.lines}>{(ln) => <DiffLineRow line={ln} mode="split" side="left"/>}</For>
                        </div>
                      </div>
                    </div>
                    <div class="pane">
                      <div style={{ display: 'flex' }}>
                        <Show when={showBlame() && f() && props.selectedCommit && props.selectedCommit !== 'WIP'}>
                          <BlameGutter
                            repoId={props.repoId}
                            filePath={f().path + f().name}
                            sha={props.selectedCommit ?? undefined}
                            lineCount={Math.max(...hunk.lines.map(l => l.bNum || 0), 0)}
                          />
                        </Show>
                        <div class="diff-inline" style={{ "grid-template-columns": "44px 22px 1fr" }}>
                          <For each={hunk.lines}>{(ln) => <DiffLineRow line={ln} mode="split" side="right"/>}</For>
                        </div>
                      </div>
                    </div>
                  </div>
                </Show>
              </>
            )}</For>
          )}
        </Show>
      </div>
    </div>
  );
}
