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
  const n = input.length;

  // First-parent chain of the main tip, restricted to the loaded window.
  const chain = new Set<string>();
  if (opts.mainTip) {
    const firstParent = new Map<string, string | undefined>();
    for (let i = 0; i < n; i++) firstParent.set(input[i].sha, input[i].parents[0]);
    let cur: string | undefined = opts.mainTip;
    while (cur && firstParent.has(cur) && !chain.has(cur)) {
      chain.add(cur);
      cur = firstParent.get(cur);
    }
  }
  let chainLeft = chain.size;

  const lanes: Array<string | null> = [];          // lane -> sha it waits for
  const waiting = new Map<string, number[]>();      // sha  -> lanes waiting for it
  const rows: RowLayout[] = new Array(n);
  let laneCount = 0;

  const wait = (lane: number, sha: string) => {
    lanes[lane] = sha;
    const w = waiting.get(sha);
    if (w) { w.push(lane); if (w.length > 1) w.sort((a, b) => a - b); }
    else waiting.set(sha, [lane]);
  };

  // Lane 0 stays reserved while the main chain still has rows to place.
  const freeLane = (exclude: number): number => {
    let l = chainLeft > 0 ? 1 : 0;
    while (l < lanes.length && (lanes[l] != null || l === exclude)) l++;
    while (lanes.length <= l) lanes.push(null);
    return l;
  };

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
      chainLeft--;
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

    rows[i] = { lane, top, bottom, through, joins, forks };

    if (lane + 1 > laneCount) laneCount = lane + 1;
    for (const l of forks) if (l + 1 > laneCount) laneCount = l + 1;
    for (const l of through) if (l + 1 > laneCount) laneCount = l + 1;
    for (const l of joins) if (l + 1 > laneCount) laneCount = l + 1;

    // Trim trailing empty lanes so freeLane stays cheap.
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
  }

  const danglingLanes: number[] = [];
  for (let l = 0; l < lanes.length; l++) if (lanes[l] != null) danglingLanes.push(l);

  return { rows, laneCount, danglingLanes };
}
