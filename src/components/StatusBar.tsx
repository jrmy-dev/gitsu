import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import type { RepoInfo } from '../types';

export function StatusBar(props: { repoInfo: RepoInfo | null }): JSX.Element {
  return (
    <div class="statusbar">
      <div class="left">
        <Show when={props.repoInfo} fallback={
          <span class="item"><span style={{ color: "var(--fg-3)" }}>No repository open</span></span>
        }>
          {(info) => (
            <>
              <span class="item accent">
                <span class="dot"/>
                <span>{info().branch}</span>
              </span>
              <span class="item">
                <span style={{ color: "var(--fg-3)" }}>idle</span>
              </span>
            </>
          )}
        </Show>
      </div>
      <div class="right">
        <span class="item">
          <span style={{ color: "var(--fg-3)" }}>Tauri 2 · Solid 1.9</span>
        </span>
        <span class="item">
          <span class="dot"/>
          <span>idle</span>
        </span>
      </div>
    </div>
  );
}
