import { useEffect, useRef, useState, type ReactNode } from "react";
import { LaneMark } from "./Marks";
import { SHOTS, SHOT_SIZE, type Shot } from "../shots";
import { scrollBehavior, usePointerTilt } from "../motion";

interface Group {
  id: string;
  tab: string;
  title: string;
  intro: string;
  points: ReactNode[];
  shot: Shot;
}

const GROUPS: Group[] = [
  {
    id: "history",
    tab: "History & graph",
    title: "A graph that stays readable on a big repository",
    intro: "The checked-out branch keeps the left lane, newer branches open beside it, and you decide what the graph shows.",
    points: [
      <>Hide, show or <strong>solo</strong> branches, remotes, tags and stashes; commits only they reach drop out of the drawing.</>,
      <>Pin any branch to the left lane instead of HEAD.</>,
      <>Search the whole history, not just what's loaded: message, author, SHA prefix, or <code>file:</code> paths. Filter by author.</>,
      <>Columns you choose, reorder and resize: author with avatar, date, SHA, lines changed.</>,
      <>No history cap: pages load as you scroll. Each worktree with uncommitted work gets its own WIP row.</>,
      <>Signed commits are marked in the graph; hover for verified, unverified or bad.</>,
    ],
    shot: SHOTS.graphSearch,
  },
  {
    id: "staging",
    tab: "Staging & commits",
    title: "Commit exactly what you meant to",
    intro: "Everyday work, down to the line, with the checks Git would run from the terminal.",
    points: [
      <>Stage, unstage or discard a hunk, or only the lines you select. Line endings are kept.</>,
      <>Changes as a list or a tree; filter, then stage, discard or stash a whole folder.</>,
      <>Conventional Commits, Gitmoji or free-form; co-authors; your <code>commit.template</code>.</>,
      <>Git hooks run as with the CLI (<code>pre-commit</code>, <code>commit-msg</code>, <code>pre-push</code>…), with a <em>Skip hooks</em> switch for <code>--no-verify</code>.</>,
      <>Commits and tags signed with GPG, X.509 or SSH. Keys can be generated from Settings.</>,
      <>Edit and save a file without leaving the diff. Syntax highlighting, image diffs, Markdown preview.</>,
    ],
    shot: SHOTS.stagingLines,
  },
  {
    id: "merging",
    tab: "Merge, rebase & conflicts",
    title: "Conflicts you can see coming, and a merge tool when they come",
    intro: "Merging, rebasing and rewriting history from the graph, with the plan shown before anything moves.",
    points: [
      <>A built-in <strong>three-way merge tool</strong>: take either side, both, or single lines, then edit the result.</>,
      <><strong>Conflict prediction</strong>: the status bar warns that your branch will conflict with main, computed in memory without touching your files.</>,
      <>Interactive rebase with pick, reword, <strong>edit</strong>, squash, fixup and drop. An <code>edit</code> stop lets you amend or split the commit.</>,
      <>Reword, move, fixup, squash or drop commits right from the graph.</>,
      <>Drag a branch onto another: the menu offers only the merge, rebase, fast-forward or push that applies.</>,
      <>Undo and redo, each saying what it will move. A commit you've already pushed is never undone.</>,
    ],
    shot: SHOTS.mergeTool,
  },
  {
    id: "power",
    tab: "Power tools",
    title: "Every action a keystroke away",
    intro: "For the jobs that usually send you back to the terminal or the docs.",
    points: [
      <>Command palette (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>P</kbd>) with every action; every shortcut can be rebound.</>,
      <>File history across renames, and blame for any file at any commit.</>,
      <>An activity log of every operation, Git command and hook run, with its output.</>,
      <><code>git bisect run</code>: give a test command, Gitsu checks out commits until it finds the first bad one.</>,
      <>Worktrees, submodules, GitFlow, sparse checkout, patches, and Git LFS with LFS-aware diffs.</>,
      <>Credential prompts for HTTPS passwords, SSH passphrases, unknown host keys and certificates; remembered passwords go to Git's credential helper.</>,
    ],
    shot: SHOTS.palette,
  },
  {
    id: "integrations",
    tab: "Integrations",
    title: "Pull requests and issues without switching windows",
    intro: "GitHub, GitLab and Bitbucket, with a personal access token kept in your system keychain. Self-hosted GitHub Enterprise and GitLab servers too.",
    points: [
      <>Review pull requests in the app: checks, conversation, line comments, approve or request changes, merge.</>,
      <>Create pull requests as drafts, with reviewers, labels and your repository's template.</>,
      <>Issues: filter, comment, and create a branch straight from one.</>,
      <>Launchpad: the pull requests and issues waiting on you, across every connected account.</>,
      <>Pull request and CI pills next to branches; links to commits and to selected lines.</>,
    ],
    shot: SHOTS.prView,
  },
  {
    id: "ai-tools",
    tab: "AI",
    title: "AI when you ask for it, with your own provider",
    intro: "Off until you configure a provider. The first time you use each feature, it shows what it is about to send and asks first.",
    points: [
      <>Explain a commit, a range of commits, a branch, a stash or your working changes.</>,
      <><strong>Compose</strong>: split your changes into separate commits with messages, review the split, then apply.</>,
      <>Conflict suggestions per block, with an explanation and a confidence. Nothing is written until you save.</>,
      <>Commit messages, pull request descriptions, release notes and stash messages.</>,
      <>Anthropic, OpenAI or OpenRouter with your key, or Ollama on your machine. <a href="#ai">What is sent →</a></>,
    ],
    shot: SHOTS.aiCompose,
  },
  {
    id: "agents",
    tab: "Terminal & agents",
    title: "A terminal per repository, an agent per worktree",
    intro: "Run coding agents side by side, each on its own branch in its own folder, and see which one needs you.",
    points: [
      <>Terminal sessions per repository tab, with autocomplete for <code>git</code> commands, branches and files.</>,
      <>New agent session: a worktree on a new branch, your setup commands, then the agent in its own terminal.</>,
      <>Claude Code, Codex, Gemini CLI, OpenCode, GitHub Copilot CLI, Cursor Agent, or any command you give it.</>,
      <>Live status for Claude Code (working, waiting for input, needs permission) through local hooks you install from Settings.</>,
      <>Each agent's card shows its branch, changed files, ahead/behind and its pull request's checks.</>,
    ],
    shot: SHOTS.terminalAgents,
  },
];

function ShotImage({ shot, lazy = true }: { shot: Shot; lazy?: boolean }) {
  return (
    <img
      src={shot.src}
      alt={shot.alt}
      width={SHOT_SIZE.w}
      height={SHOT_SIZE.h}
      loading={lazy ? "lazy" : undefined}
      decoding="async"
    />
  );
}

export function Tour() {
  const [active, setActive] = useState(0);
  // Stage images get a src once their group (or the one before it) is reached.
  const [primed, setPrimed] = useState(() => new Set([0, 1]));
  const articles = useRef<Array<HTMLElement | null>>([]);
  const stage = usePointerTilt<HTMLDivElement>();

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const i = Number((e.target as HTMLElement).dataset.index);
          setActive(i);
          setPrimed((prev) => (prev.has(i + 1) ? prev : new Set(prev).add(i).add(i + 1)));
        }
      },
      { rootMargin: "-38% 0px -52% 0px" },
    );
    articles.current.forEach((a) => a && io.observe(a));
    return () => io.disconnect();
  }, []);

  const go = (i: number) => {
    articles.current[i]?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    setPrimed((prev) => new Set(prev).add(i));
  };

  return (
    <section id="features" className="section tour-section" aria-labelledby="features-title">
      <div className="wrap">
        <header className="section-head" data-reveal>
          <p className="kicker"><LaneMark /> what's inside</p>
          <h2 id="features-title">Seven rooms, one window</h2>
          <p className="lead">
            Grouped the way a working day goes. Each item is in FEATURES.md with its limits, if
            it has any.
          </p>
        </header>

        <div className="tour">
          <div className="tour-groups">
            {GROUPS.map((g, i) => (
              <article
                key={g.id}
                id={g.id}
                className="tour-group"
                data-index={i}
                data-active={i === active}
                ref={(el) => { articles.current[i] = el; }}
                aria-labelledby={`${g.id}-title`}
              >
                <p className="tour-num" aria-hidden="true">{String(i + 1).padStart(2, "0")} · {g.tab}</p>
                <h3 id={`${g.id}-title`}>{g.title}</h3>
                <p className="tour-intro">{g.intro}</p>
                <ul className="tour-points">
                  {g.points.map((p, k) => <li key={k}>{p}</li>)}
                </ul>
                <figure className="tour-inline-shot frame">
                  <ShotImage shot={g.shot} />
                </figure>
              </article>
            ))}
          </div>

          <div className="tour-stage">
            <nav className="tour-tabs" aria-label="Feature groups">
              {GROUPS.map((g, i) => (
                <button
                  key={g.id}
                  type="button"
                  className="tour-tab"
                  aria-current={i === active ? "true" : undefined}
                  onClick={() => go(i)}
                >
                  {g.tab}
                </button>
              ))}
            </nav>
            <div className="tilt" ref={stage}>
              <div className="tour-frame frame" style={{ aspectRatio: `${SHOT_SIZE.w} / ${SHOT_SIZE.h}` }}>
                {GROUPS.map((g, i) =>
                  primed.has(i) ? (
                    <div key={g.id} className="tour-slide" data-on={i === active} aria-hidden={i !== active}>
                      <ShotImage shot={g.shot} lazy={false} />
                    </div>
                  ) : null,
                )}
                <span className="glare" aria-hidden="true" />
              </div>
            </div>
            <p className="tour-caption" aria-hidden="true">{GROUPS[active].shot.alt}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
