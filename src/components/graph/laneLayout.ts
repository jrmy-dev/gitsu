// Pure lane allocator for the commit graph.
//
// Input rows must be in display order (children before parents, i.e. the
// topological order produced by the backend revwalk). Each row describes the
// line segments drawn inside its own horizontal band, so rows can be rendered
// independently and still connect seamlessly:
//
//   top ─┬──────────────  y = 0
//        │  through lanes run straight from top to bottom
//   mid ─●── joins (lanes ending here) curve from the top into the node,
//        │   forks (extra parents) curve from the node down into their lane
//   bot ─┴──────────────  y = rowHeight
//
// A lane is "waiting" for a sha once a child has promised a line to it; the
// commit lands on the smallest waiting lane and every other waiting lane joins
// into it. Lane 0 is reserved for the first-parent chain of `mainTip` (WIP or
// HEAD) so the checked-out line stays straight on the left.
//
// Parents outside the loaded window keep their lane open down to the last row
// (`danglingLanes`), where the renderer fades the lines out: the history does
// continue below, and freeing those lanes early would visually connect
// unrelated commits.
//
// Rows only depend on the rows above them, so a history loaded page by page is
// laid out incrementally (`LaneAllocator.append`) with the same result as one
// pass over all rows.

export interface LayoutInput {
  sha:     string;
  parents: string[];
}

export interface RowLayout {
  lane:    number;
  /** A line enters the node from above on its own lane. */
  top:     boolean;
  /** The node's own lane continues below (the commit has a first parent). */
  bottom:  boolean;
  /** Lanes passing straight through this row (never the node lane). */
  through: number[];
  /** Lanes that end here, curving from the row top into the node. */
  joins:   number[];
  /** Lanes the node curves into at the row bottom (2nd+ parents). */
  forks:   number[];
}

export interface GraphLayout {
  rows:          RowLayout[];
  laneCount:     number;
  /** Lanes still open below the last row (parents outside the window). */
  danglingLanes: number[];
}

export interface LayoutOptions {
  /** Sha whose first-parent chain is pinned to lane 0 (WIP row or HEAD). */
  mainTip?: string | null;
}

export function computeLaneLayout(input: LayoutInput[], opts: LayoutOptions = {}): GraphLayout {
  const a = new LaneAllocator(opts.mainTip ?? null);
  a.append(input);
  return a.layout();
}

/** Lane allocation that can be continued when more rows (the next page) are loaded. */
export class LaneAllocator {
  readonly mainTip: string | null;
  /** Rows laid out so far, in input order. */
  readonly rows: RowLayout[] = [];
  /** Shas of the rows laid out so far (to check that new input extends them). */
  readonly shas: string[] = [];
  /** Parents of those rows: the same SHAs can come back with other parents (a WIP row after a checkout). */
  private readonly parentKeys: string[] = [];
  private readonly lanes: Array<string | null> = [];     // lane -> sha it waits for
  private readonly waiting = new Map<string, number[]>(); // sha  -> lanes waiting for it
  private readonly chain = new Set<string>();
  /** Next sha of the main chain, not loaded yet. */
  private chainNext: string | null;
  private chainLeft = 0;
  private laneCount = 0;

  constructor(mainTip: string | null) {
    this.mainTip = mainTip;
    this.chainNext = mainTip;
  }

  /**
   * The main tip is not among the rows yet: lane 0 was not reserved above it, so rows that
   * reach it must be laid out again from the top instead of appended.
   */
  get tipPending(): boolean {
    return this.mainTip !== null && this.chain.size === 0;
  }

  /** True when `input` starts with exactly the rows laid out so far (same SHAs and parents). */
  extends(input: readonly LayoutInput[]): boolean {
    if (input.length < this.shas.length) return false;
    for (let i = this.shas.length - 1; i >= 0; i--) {
      if (input[i].sha !== this.shas[i] || input[i].parents.join(' ') !== this.parentKeys[i]) return false;
    }
    return true;
  }

  layout(): GraphLayout {
    const danglingLanes: number[] = [];
    for (let l = 0; l < this.lanes.length; l++) if (this.lanes[l] != null) danglingLanes.push(l);
    // A new array per call: consumers compare layouts by identity.
    return { rows: this.rows.slice(), laneCount: this.laneCount, danglingLanes };
  }

  /** Lays out `input` rows after the ones already placed. */
  append(input: readonly LayoutInput[]): void {
    const { lanes, waiting, chain, rows } = this;
    const n = input.length;

    // Extend the main tip's first-parent chain through the new rows.
    if (this.chainNext) {
      const firstParent = new Map<string, string | undefined>();
      for (let i = 0; i < n; i++) firstParent.set(input[i].sha, input[i].parents[0]);
      let cur: string | undefined = this.chainNext;
      while (cur && firstParent.has(cur) && !chain.has(cur)) {
        chain.add(cur);
        this.chainLeft++;
        cur = firstParent.get(cur);
      }
      this.chainNext = cur && !chain.has(cur) ? cur : null;
    }

    const wait = (lane: number, sha: string) => {
      lanes[lane] = sha;
      const w = waiting.get(sha);
      if (w) { w.push(lane); if (w.length > 1) w.sort((a, b) => a - b); }
      else waiting.set(sha, [lane]);
    };

    // Lane 0 stays reserved while the main chain still has rows to place.
    const freeLane = (exclude: number): number => {
      let l = this.chainLeft > 0 ? 1 : 0;
      while (l < lanes.length && (lanes[l] != null || l === exclude)) l++;
      while (lanes.length <= l) lanes.push(null);
      return l;
    };

    let laneCount = this.laneCount;
    for (let i = 0; i < n; i++) {
      const { sha, parents } = input[i];

      const ws = waiting.get(sha) ?? [];
      if (ws.length) {
        waiting.delete(sha);
        for (const l of ws) lanes[l] = null;
      }

      let lane: number;
      let top: boolean;
      let joins: number[];
      if (chain.has(sha)) {
        lane = 0;
        top = ws.includes(0);
        joins = ws.filter(l => l !== 0);
        this.chainLeft--;
      } else if (ws.length) {
        lane = ws[0];
        top = true;
        joins = ws.slice(1);
      } else {
        lane = freeLane(-1);
        top = false;
        joins = [];
      }

      const through: number[] = [];
      for (let l = 0; l < lanes.length; l++) if (lanes[l] != null && l !== lane) through.push(l);

      let bottom = false;
      const forks: number[] = [];
      for (let p = 0; p < parents.length; p++) {
        const ps = parents[p];
        if (p === 0) { wait(lane, ps); bottom = true; continue; }
        if (parents.indexOf(ps) !== p) continue; // duplicate parent entry
        const existing = waiting.get(ps);
        if (existing && existing.length) {
          const target = existing.find(l => l !== lane) ?? existing[0];
          if (target !== lane) forks.push(target);
          continue;
        }
        const l = freeLane(lane);
        wait(l, ps);
        forks.push(l);
      }

      rows.push({ lane, top, bottom, through, joins, forks });
      this.shas.push(sha);
      this.parentKeys.push(parents.join(' '));

      if (lane + 1 > laneCount) laneCount = lane + 1;
      for (const l of forks) if (l + 1 > laneCount) laneCount = l + 1;
      for (const l of through) if (l + 1 > laneCount) laneCount = l + 1;
      for (const l of joins) if (l + 1 > laneCount) laneCount = l + 1;

      // Trim trailing empty lanes so freeLane stays cheap.
      while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
    }
    this.laneCount = laneCount;
  }
}
