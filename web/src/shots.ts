/*
  Screenshots shown on the page. Files are copied from docs/assets/ (written by
  `pnpm screenshots` in the app repository) to public/shots/ by scripts/sync-shots.mjs,
  which fills scenes not captured yet with an existing screenshot.
  All are 2000 × 1125 (a 1600 × 900 window at 1.25 device pixel ratio).
*/

export interface Shot {
  src: string;
  alt: string;
}

export const SHOT_SIZE = { w: 2000, h: 1125 };

const shot = (name: string, alt: string): Shot => ({ src: `/shots/${name}.png`, alt });

export const SHOTS = {
  graphDark: shot(
    "graph-dark",
    "The Gitsu window: branches on the left, the commit graph with branch and tag labels in the middle, the selected commit's diff below it, and the staged files with the commit message on the right.",
  ),
  graphLight: shot("graph-light", "The same Gitsu window in the light theme."),
  graphSearch: shot(
    "graph-search",
    "The commit graph searched for \"theme\": matching commits stay bright, the others fade, with 4 results to step through.",
  ),
  stagingLines: shot(
    "staging-lines",
    "A diff with a few lines selected for staging, the list of changes, and the commit composer with a co-author.",
  ),
  mergeTool: shot(
    "merge-tool",
    "The built-in three-way merge tool: your version and the incoming version above, the editable result below, conflict 1 of 3 selected.",
  ),
  palette: shot("palette", "The command palette open over the graph, listing matching actions with their shortcuts."),
  prView: shot(
    "pr-view",
    "A pull request opened inside Gitsu: description, checks, reviewers and the conversation with a line comment.",
  ),
  aiCompose: shot(
    "ai-compose",
    "AI compose: the working changes split into three proposed commits with their messages, ready to review.",
  ),
  terminalAgents: shot(
    "terminal-agents",
    "The agents panel with one card per worktree showing the agent's status, and a terminal session running below.",
  ),
} satisfies Record<string, Shot>;
