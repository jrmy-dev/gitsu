import { createEffect, For, onCleanup, Show } from 'solid-js';
import { describeRefGroup, type RefGroup } from './graphModel';
import { laneVar } from './GraphCanvas';
import { BranchPrPill } from '../hosting/BranchPrPill';
import { branchOfRefGroup } from '../../utils/hosting';
import { dragSubject, registerSubjectTarget } from '../DropMenu';
import type { DragRef } from '../../utils/dropPlan';

const MAX_VISIBLE = 1;

export function CheckIcon() {
  return (
    <svg class="ref-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 8.5 6.5 12 13 4.5" />
    </svg>
  );
}

export function LocalIcon() {
  return (
    <svg class="ref-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2.5" y="3" width="11" height="7.5" rx="1" /><path d="M1 13h14" />
    </svg>
  );
}

export function RemoteIcon() {
  return (
    <svg class="ref-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.1 2.7 2.7 0 0 0 4.5 12.5Z" />
    </svg>
  );
}

export function TagIcon() {
  return (
    <svg class="ref-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z" /><circle cx="5.5" cy="5.5" r="1" />
    </svg>
  );
}

export function StashIcon() {
  return (
    <svg class="ref-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 6h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V6ZM1.5 3h13v3h-13zM6.5 9h3" />
    </svg>
  );
}

export function RefGroupIcons(props: { group: RefGroup }) {
  const g = () => props.group;
  return (
    <>
      <Show when={g().isHead}><CheckIcon /></Show>
      <Show when={g().kind === 'branch'}><LocalIcon /></Show>
      <Show when={g().kind === 'remote' || (g().kind === 'branch' && g().remotes.length > 0)}><RemoteIcon /></Show>
      <Show when={g().kind === 'tag'}><TagIcon /></Show>
      <Show when={g().kind === 'stash'}><StashIcon /></Show>
    </>
  );
}

interface RefPillsProps {
  groups:     RefGroup[];
  lane:       number;
  onMenu:     (group: RefGroup, x: number, y: number) => void;
  onOverflow: (x: number, y: number) => void;
  /** The pinned branch points here. */
  pinned?:    boolean;
  /** Pointer over a pill (null when it leaves): the graph highlights that branch's rows. */
  onHover?:   (group: RefGroup | null) => void;
  /** Double-click: checkout. */
  onActivate: (group: RefGroup) => void;
  /** The branch a pill drags and accepts drops as (none: not draggable). */
  dragRef?:   (group: RefGroup) => DragRef | null;
}

/** Refs column cell: primary pill, "+N" overflow and a connector to the node. */
export function RefPills(props: RefPillsProps) {
  const visible  = () => props.groups.slice(0, MAX_VISIBLE);
  const hidden   = () => props.groups.length - visible().length;
  const allTitle = () => props.groups.map(describeRefGroup).join('\n');

  return (
    <div class="ref-cell" style={`--lc:${laneVar(props.lane)}`}>
      <Show when={props.pinned}>
        <span class="ref-pin" title="Pinned to the left">
          <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h4M7 2v4L4.5 9h7L9 6V2M8 9v5" /></svg>
        </span>
      </Show>
      <For each={visible()}>
        {(g) => {
          let pillEl!: HTMLSpanElement;
          const subject = () => props.dragRef?.(g) ?? null;
          createEffect(() => {
            const s = subject();
            if (s) onCleanup(registerSubjectTarget(pillEl, s));
          });
          // The pill drags the branch, not the commit of its row.
          const drag = dragSubject(subject);
          return (
          <span
            ref={pillEl}
            onMouseDown={(e) => { if (subject()) { e.stopPropagation(); drag.onMouseDown(e); } }}
            class={`ref-pill ref-pill-${g.kind}`}
            classList={{ 'ref-pill-head': g.isHead }}
            title={describeRefGroup(g)}
            onDblClick={(e) => { e.stopPropagation(); props.onActivate(g); }}
            onMouseEnter={() => props.onHover?.(g)}
            onMouseLeave={() => props.onHover?.(null)}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); props.onMenu(g, e.clientX, e.clientY); }}
          >
            <RefGroupIcons group={g} />
            <span class="ref-pill-label">{g.label}</span>
            <BranchPrPill branch={branchOfRefGroup(g)} />
          </span>
          );
        }}
      </For>
      <Show when={hidden() > 0}>
        <span
          class="ref-pill-more"
          title={allTitle()}
          onClick={(e) => { e.stopPropagation(); props.onOverflow(e.clientX, e.clientY); }}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); props.onOverflow(e.clientX, e.clientY); }}
        >
          +{hidden()}
        </span>
      </Show>
      <span class="ref-connector" />
    </div>
  );
}
