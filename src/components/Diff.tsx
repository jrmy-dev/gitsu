import { createSignal, createEffect, onCleanup, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  EditorView, ViewPlugin, Decoration, DecorationSet,
  ViewUpdate, lineNumbers, keymap
} from '@codemirror/view';
import { EditorState, RangeSetBuilder } from '@codemirror/state';
import { defaultKeymap } from '@codemirror/commands';
import { diffMode, setDiffMode, blameOn, setBlameOn } from '../stores/repoStore';
import type { HunkDTO, LineDTO, BlameLineDTO, FileChangeDTO } from '../types';

// ── Theme ──────────────────────────────────────────────────────────────────────
const gitsuTheme = EditorView.theme({
  '&': {
    background: 'transparent',
    color: 'var(--fg-2)',
    fontFamily: "'Geist Mono', monospace",
    fontSize: '11.5px',
  },
  '.cm-scroller': { overflow: 'auto', lineHeight: '20px' },
  '.cm-gutters': {
    background: 'var(--bg)',
    border: 'none',
    borderRight: '1px solid var(--border)',
    color: 'var(--fg-4)',
    minWidth: '44px',
    fontSize: '11px',
    fontFamily: "'Geist Mono', monospace",
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px', textAlign: 'right' },
  '.cm-line': { padding: '0 8px' },
  '.cm-activeLine': { background: 'transparent' },
  '.line-add': { background: 'rgba(43,122,61,0.15)', color: 'var(--added)' },
  '.line-del': { background: 'rgba(201,62,62,0.15)', color: 'var(--removed)' },
}, { dark: true });

// ── Decorations ────────────────────────────────────────────────────────────────
const addMark = Decoration.line({ class: 'line-add' });
const delMark = Decoration.line({ class: 'line-del' });

function buildDecorations(view: EditorView, lines: LineDTO[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (let i = 0; i < lines.length; i++) {
    const kind = lines[i]?.kind;
    if (kind === 'add' || kind === 'del') {
      const line = view.state.doc.line(i + 1);
      if (kind === 'add') builder.add(line.from, line.from, addMark);
      else                builder.add(line.from, line.from, delMark);
    }
  }
  return builder.finish();
}

function diffDecorationPlugin(lines: LineDTO[]) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = buildDecorations(view, lines); }
      update(update: ViewUpdate) {
        if (update.docChanged) this.decorations = buildDecorations(update.view, lines);
      }
    },
    { decorations: v => v.decorations }
  );
}

function hunksToText(hunks: HunkDTO[]): { text: string; lines: LineDTO[] } {
  const allLines: LineDTO[] = [];
  for (const hunk of hunks) allLines.push(...hunk.lines);
  return { text: allLines.map(l => l.content).join('\n'), lines: allLines };
}

// ── Component ──────────────────────────────────────────────────────────────────
interface DiffProps {
  repoId:      string | null;
  selectedSha: string | null;
}

export function Diff(props: DiffProps) {
  const [hunks,      setHunks]      = createSignal<HunkDTO[]>([]);
  const [files,      setFiles]      = createSignal<FileChangeDTO[]>([]);
  const [activeFile, setActiveFile] = createSignal<string | null>(null);
  const [blameData,  setBlameData]  = createSignal<BlameLineDTO[]>([]);

  let editorRef!: HTMLDivElement;
  let editorView: EditorView | null = null;

  createEffect(async () => {
    const id  = props.repoId;
    const sha = props.selectedSha;
    if (!id || !sha) { setFiles([]); setHunks([]); return; }
    try {
      const details = await invoke<{ changed_files: FileChangeDTO[] }>('cmd_get_commit_details', { repoId: id, sha });
      const changed = details.changed_files;
      if (props.repoId !== id || props.selectedSha !== sha) return;
      setFiles(changed);
      setActiveFile(changed.length > 0 ? changed[0].path : null);
    } catch {}
  });

  createEffect(async () => {
    const id   = props.repoId;
    const sha  = props.selectedSha;
    const file = activeFile();
    if (!id || !sha || !file) { setHunks([]); return; }
    try {
      const h = await invoke<HunkDTO[]>('cmd_get_commit_hunks', { repoId: id, sha, path: file });
      if (props.repoId !== id || props.selectedSha !== sha) return;
      setHunks(h);
    } catch (e: any) {
      if (/revspec|not found|Object not found/.test(e?.message ?? '')) setHunks([]);
    }
  });

  createEffect(async () => {
    if (!blameOn()) { setBlameData([]); return; }
    const id = props.repoId; const file = activeFile(); const sha = props.selectedSha;
    if (!id || !file || !sha) return;
    try {
      const b = await invoke<BlameLineDTO[]>('cmd_get_blame', { repoId: id, filePath: file, sha });
      if (props.repoId !== id || props.selectedSha !== sha) return;
      setBlameData(b);
    } catch {}
  });

  createEffect(() => {
    const hunkData = hunks();
    editorView?.destroy();
    editorView = null;
    if (!editorRef || !hunkData.length) return;
    const { text, lines } = hunksToText(hunkData);
    editorView = new EditorView({
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          lineNumbers(),
          gitsuTheme,
          diffDecorationPlugin(lines),
          keymap.of(defaultKeymap),
        ],
      }),
      parent: editorRef,
    });
  });

  onCleanup(() => editorView?.destroy());

  return (
    <div class="diff-viewer">
      <div class="diff-tabs">
        <For each={files()}>
          {(f) => (
            <button
              class="diff-tab"
              classList={{ active: activeFile() === f.path }}
              onClick={() => setActiveFile(f.path)}
            >
              <span class="diff-tab-name">{f.path.split('/').pop()}</span>
              <span class="diff-tab-adds">+{f.additions}</span>
              <span class="diff-tab-dels">−{f.deletions}</span>
            </button>
          )}
        </For>
        <div class="diff-toolbar-right">
          <button class="diff-tool-btn" onClick={() => invoke('cmd_stage_file', { repoId: props.repoId, path: activeFile() })}>
            Stage
          </button>
          <div class="diff-seg">
            <button class="diff-seg-btn" classList={{ active: diffMode() === 'inline' }} onClick={() => setDiffMode('inline')}>Inline</button>
            <button class="diff-seg-btn" classList={{ active: diffMode() === 'split'  }} onClick={() => setDiffMode('split')}>Split</button>
          </div>
          <button
            class="diff-tool-btn"
            classList={{ active: blameOn() }}
            onClick={() => setBlameOn(v => !v)}
            title="Toggle blame"
          >Blame</button>
        </div>
      </div>

      <div class="diff-body">
        {/* Hunk headers — only in inline mode */}
        <Show when={diffMode() === 'inline'}>
          <For each={hunks()}>
            {(hunk, hi) => (
              <div class="diff-hunk-header">
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
                <span class="diff-hunk-at">{hunk.header}</span>
                <button
                  class="diff-stage-hunk"
                  classList={{ staged: hunk.staged }}
                  onClick={() => invoke('cmd_stage_hunk', {
                    repoId: props.repoId,
                    path: activeFile(),
                    hunkIdx: hi(),
                  })}
                >
                  {hunk.staged ? '✓ Hunk staged' : 'Stage hunk'}
                </button>
              </div>
            )}
          </For>
        </Show>

        {/* CodeMirror editor — always in DOM, hidden in split mode */}
        <div
          class="diff-hunk-lines"
          ref={el => editorRef = el}
          style={diffMode() === 'split' ? 'display:none' : ''}
        />

        <Show when={diffMode() === 'split'}>
          <div class="diff-split">
            <div class="diff-split-pane">
              <div class="diff-split-label">Deletions</div>
            </div>
            <div class="diff-split-divider" />
            <div class="diff-split-pane">
              <div class="diff-split-label">Additions</div>
            </div>
          </div>
        </Show>
      </div>
    </div>
  );
}
