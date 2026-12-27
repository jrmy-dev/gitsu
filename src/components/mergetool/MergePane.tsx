// One read-only side of the merge tool (A, B or Base): the whole file split into the merge
// regions, conflict lines clickable to include them in the output.
import { For, Index, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { CodeText } from '../fileview/shared';
import { diffPrefs } from '../../stores/diffPrefs';
import type { Seg } from '../../utils/highlight';
import { applyWordRanges, wordDiffPair } from '../../utils/wordDiff';
import type { MergeRegion } from '../../utils/diff3';
import type { Resolution } from '../../utils/mergeTool';
import { Icon } from '../../icons';

export type PaneSide = 'a' | 'b' | 'base';

/** Class of a region in a pane: whether this side changed it and how it was merged. */
export function regionClass(kind: MergeRegion['kind'], side: PaneSide): string {
  if (kind === 'stable') return '';
  if (kind === 'conflict') return 'mt-conflict';
  if (side === 'base') return 'mt-auto-base';
  if (kind === 'same' || kind === side) return 'mt-auto';
  return 'mt-auto-other';
}

const display = (line: string) => line.replace(/\r?\n$/, '');

export function MergePane(props: {
  side: PaneSide;
  title: JSX.Element;
  lines: string[];
  /** Lines of the opposite side (A against B): conflict lines are compared word by word. */
  otherLines?: string[];
  segs: Seg[][] | null;
  regions: MergeRegion[];
  resolutions: (Resolution | null)[];
  current: number;
  onToggleLine?: (conflict: number, line: number) => void;
  onScroll?: (el: HTMLElement) => void;
  ref?: (el: HTMLElement) => void;
}): JSX.Element {
  const picked = (region: MergeRegion, offset: number) => {
    const res = props.resolutions[region.conflict];
    if (props.side === 'base' || !res || res.type !== 'lines') return false;
    return res[props.side].includes(offset);
  };
  const clickable = () => props.side !== 'base' && !!props.onToggleLine;

  return (
    <div class="mt-pane" classList={{ [`mt-pane-${props.side}`]: true }}>
      <div class="mt-pane-header">{props.title}</div>
      <div class="mt-pane-body" ref={el => props.ref?.(el)} onScroll={e => props.onScroll?.(e.currentTarget)}>
        <For each={props.regions}>
          {(region) => {
            const range = region[props.side];
            const isConflict = region.kind === 'conflict';
            return (
              <div
                class={`mt-block ${regionClass(region.kind, props.side)}`}
                classList={{ current: isConflict && region.conflict === props.current }}
                data-conflict={isConflict ? region.conflict : undefined}
              >
                <Show when={region.kind !== 'stable' && !isConflict && range.end === range.start}>
                  <div class="mt-gap" />
                </Show>
                <Show when={isConflict && range.end === range.start}>
                  <div class="mt-gap mt-gap-conflict">no lines on this side</div>
                </Show>
                <Show when={region.kind === 'a' || region.kind === 'b' || region.kind === 'same'}>
                  <Show when={regionClass(region.kind, props.side) === 'mt-auto' && range.end > range.start}>
                    <span class="mt-tag">merged automatically</span>
                  </Show>
                </Show>
                <Index each={props.lines.slice(range.start, range.end)}>
                  {(line, offset) => {
                    const n = range.start + offset;
                    const isPicked = () => isConflict && picked(region, offset);
                    const segs = () => {
                      const base = props.segs?.[n] ?? null;
                      if (!isConflict || !props.otherLines || props.side === 'base' || !diffPrefs().wordDiff) return base;
                      const other = props.side === 'a' ? region.b : region.a;
                      const otherLine = props.otherLines[other.start + offset];
                      if (otherLine === undefined || other.start + offset >= other.end) return base;
                      const pair = props.side === 'a'
                        ? wordDiffPair(display(line()), display(otherLine))?.a
                        : wordDiffPair(display(otherLine), display(line()))?.b;
                      return applyWordRanges(display(line()), base, pair);
                    };
                    const content = (
                      <>
                        <span class="mt-ln">{n + 1}</span>
                        <span class="mt-check" aria-hidden="true">{isPicked() ? Icon.check(10) : ''}</span>
                        <span class="mt-code"><CodeText text={display(line())} segs={segs()} /></span>
                      </>
                    );
                    return isConflict && clickable()
                      ? (
                        <button
                          type="button"
                          class="mt-line mt-line-pick"
                          classList={{ picked: isPicked() }}
                          aria-pressed={isPicked()}
                          title={isPicked() ? 'Remove this line from the output' : 'Add this line to the output'}
                          onClick={() => props.onToggleLine?.(region.conflict, offset)}
                        >{content}</button>
                      )
                      : <div class="mt-line">{content}</div>;
                  }}
                </Index>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
