import type { JSX } from 'solid-js';
import { createSignal, Show, For } from 'solid-js';
import { open } from '@tauri-apps/plugin-dialog';
import { Icon } from '../../icons';

interface RecentRepo { name: string; path: string; branch: string; when: string; }

const RECENT_KEY = 'gitsu:recent-repos';

function loadRecent(): RecentRepo[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; }
}

export function saveRecent(path: string, branch: string) {
  const normalized = path.replace(/\\/g, '/');
  const name = normalized.split('/').pop() ?? path;
  const existing = loadRecent().filter(r => r.path !== path);
  const entry: RecentRepo = { name, path, branch, when: 'just now' };
  localStorage.setItem(RECENT_KEY, JSON.stringify([entry, ...existing].slice(0, 10)));
}

export function RepoPicker(props: { onClose: () => void; onOpen: (path: string) => void }): JSX.Element {
  const [tab, setTab] = createSignal<'recent' | 'browse' | 'clone' | 'init'>('recent');
  const [active, setActive] = createSignal<number | null>(null);
  const [recentList, setRecentList] = createSignal<RecentRepo[]>(loadRecent());

  const browse = async () => {
    const selected = await open({ directory: true, multiple: false, title: 'Open Git Repository' });
    if (selected && typeof selected === 'string') {
      props.onOpen(selected);
      props.onClose();
    }
  };

  const openRecent = (r: RecentRepo) => {
    props.onOpen(r.path);
    props.onClose();
  };

  const TABS = [
    ['recent', 'Recent'], ['browse', 'Browse…'], ['clone', 'Clone URL'], ['init', 'Init new'],
  ] as const;

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "660px", "max-height": "84vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Open repository</h2>
            <div class="sub">recent · browse · clone</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body" style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: 0 }}>
          <div style={{ padding: "0 18px", display: "flex", gap: "4px", "border-bottom": "1px solid var(--line)" }}>
            <For each={TABS}>{([id, lbl]) => (
              <button
                onClick={() => setTab(id)}
                style={{
                  background: "transparent", border: 0,
                  padding: "8px 12px", "font-family": "var(--font-ui)", "font-size": "12.5px",
                  color: tab() === id ? "var(--fg-0)" : "var(--fg-2)",
                  "border-bottom": "2px solid " + (tab() === id ? "var(--accent)" : "transparent"),
                  position: "relative", top: "1px", cursor: "pointer",
                }}
              >{lbl}</button>
            )}</For>
          </div>

          <div style={{ padding: "0 14px 14px" }}>
            <Show when={tab() === 'recent'}>
              <Show when={recentList().length === 0}>
                <div style={{ padding: "24px", "text-align": "center", color: "var(--fg-3)", "font-size": "12px" }}>
                  No recent repositories.
                </div>
              </Show>
              <div class="repo-list">
                <For each={recentList()}>{(r, i) => (
                  <div
                    class={`repo-row${active() === i() ? ' active' : ''}`}
                    onClick={() => { setActive(i()); }}
                    onDblClick={() => openRecent(r)}
                  >
                    <div class="icon">{Icon.folder(14)}</div>
                    <div>
                      <div class="name">{r.name}</div>
                      <div class="path">{r.path}</div>
                    </div>
                    <div class="branch">↪ {r.branch}</div>
                    <div class="when">{r.when}</div>
                  </div>
                )}</For>
              </div>
            </Show>
            <Show when={tab() === 'browse'}>
              <div class="empty-state" style={{ padding: "40px" }}>
                <div class="glyph">{Icon.folder(24)}</div>
                <h3>Choose a folder</h3>
                <p>Browse to a directory containing a .git/ folder.</p>
                <button class="btn primary" style={{ "margin-top": "8px" }} onClick={browse}>Open finder…</button>
              </div>
            </Show>
            <Show when={tab() === 'clone'}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px 4px" }}>
                <div class="field">
                  <label>Remote URL</label>
                  <input class="input mono" placeholder="https://github.com/owner/repo.git or git@…"/>
                </div>
                <div class="field">
                  <label>Local path</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input class="input mono" value="~/code/" style={{ flex: "1" }}/>
                    <button class="btn">Browse…</button>
                  </div>
                </div>
              </div>
            </Show>
            <Show when={tab() === 'init'}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px 4px" }}>
                <div class="field">
                  <label>Folder</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input class="input mono" placeholder="~/code/my-project" style={{ flex: "1" }}/>
                    <button class="btn">Browse…</button>
                  </div>
                </div>
                <div class="field">
                  <label>Initial branch</label>
                  <input class="input mono" value="main"/>
                </div>
              </div>
            </Show>
          </div>
        </div>
        <div class="foot">
          <button class="btn ghost" onClick={props.onClose}>Cancel</button>
          <div class="spacer"/>
          <button
            class="btn primary"
            disabled={tab() === 'recent' && active() === null}
            onClick={() => {
              if (tab() === 'recent' && active() !== null) openRecent(recentList()[active()!]);
              else if (tab() === 'browse') browse();
            }}
          >Open</button>
        </div>
      </div>
    </div>
  );
}
