import type { JSX } from 'solid-js';
import { Icon } from '../icons';

interface GraphToolbarProps {
  filter: string;
  onFilter: (v: string) => void;
  commitCount: number;
}

export function GraphToolbar(props: GraphToolbarProps): JSX.Element {
  return (
    <div class="graph-toolbar">
      <div class="filter">
        {Icon.search(11)}
        <input
          placeholder="Filter commits, branches, authors…"
          value={props.filter}
          onInput={e => props.onFilter(e.currentTarget.value)}
        />
      </div>
      <div class="seg" role="tablist">
        <button class="on">All</button>
        <button>Local</button>
        <button>Current</button>
      </div>
      <div class="spacer"/>
      <div class="info">
        <span>{props.commitCount > 0 ? `${props.commitCount} commits` : ''}</span>
      </div>
    </div>
  );
}
