// Graph header menus: the hidden / soloed refs list and the graph options menu.
import { For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { MenuHeader, MenuItem, MenuSep, MenuShell } from './GraphMenu';
import { refDisplayName, type GraphRefPrefs } from './graphPrefs';

interface HiddenRefsMenuProps {
  prefs:   GraphRefPrefs;
  x:       number;
  y:       number;
  onShow:  (entry: string) => void;
  onStopSolo: () => void;
  onShowStashes: () => void;
  onShowAll: () => void;
  onClose: () => void;
}

export function HiddenRefsMenu(props: HiddenRefsMenuProps): JSX.Element {
  const act = (fn: () => void) => () => { props.onClose(); fn(); };
  const p = props.prefs;
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader kind="Graph" title="Hidden refs" sub="Commits only reachable from hidden refs are not shown" />
      <Show when={p.solo.length}>
        <MenuItem label={`Stop solo: ${p.solo.map(refDisplayName).join(', ')}`} onClick={act(props.onStopSolo)} />
      </Show>
      <For each={p.hidden}>
        {(h) => <MenuItem label={`Show ${refDisplayName(h)}`} onClick={act(() => props.onShow(h))} />}
      </For>
      <Show when={p.hideStashes}>
        <MenuItem label="Show stashes" onClick={act(props.onShowStashes)} />
      </Show>
      <Show when={!p.solo.length && !p.hidden.length && !p.hideStashes}>
        <div class="gmenu-empty">Nothing is hidden.</div>
      </Show>
      <MenuSep />
      <MenuItem label="Show all" onClick={act(props.onShowAll)} disabled={!p.solo.length && !p.hidden.length && !p.hideStashes} />
    </MenuShell>
  );
}

export interface GraphOption {
  label:     string;
  hint?:     string;
  disabled?: boolean;
  /** A toggle: shows a check mark when on. */
  checked?:  boolean;
  title?:    string;
  run:       () => void;
}

/** The graph "⋯" menu: groups of options separated by lines. */
export function GraphOptionsMenu(props: { groups: GraphOption[][]; x: number; y: number; onClose: () => void }): JSX.Element {
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <For each={props.groups.filter(g => g.length)}>
        {(group, i) => (
          <>
            <Show when={i() > 0}><MenuSep /></Show>
            <For each={group}>
              {(o) => <MenuItem label={o.label} hint={o.hint} disabled={o.disabled} checked={o.checked} title={o.title} onClick={() => { props.onClose(); o.run(); }} />}
            </For>
          </>
        )}
      </For>
    </MenuShell>
  );
}
