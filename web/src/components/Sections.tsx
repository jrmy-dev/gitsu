import type { ReactNode } from "react";
import { Crop, LaneMark } from "./Marks";
import { DownloadButton } from "./Download";
import { REPO_URL } from "../release";

export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap grid">
        <div className="hero-copy">
          <p className="kicker">
            <LaneMark animate />
            desktop Git client · MIT license
          </p>
          <h1 id="hero-title">Your Git history, drawn the way it actually is.</h1>
          <p className="lead">
            Gitsu draws every branch, merge and stash as a graph you can walk with the keyboard,
            and handles the jobs that usually take a long command — staging a single line,
            reordering commits, resolving a conflict — without a terminal. Free, no account.
          </p>
          <div className="hero-actions">
            <DownloadButton />
            <a className="hero-secondary" href={REPO_URL}>Read the source on GitHub</a>
          </div>
        </div>
        <div className="hero-shot">
          <div className="frame">
            <img
              src="/shots/graph-dark.png"
              width={2000}
              height={1125}
              fetchPriority="high"
              alt="The Gitsu window: branches of the repository on the left, the commit graph with branch and tag labels in the middle, the selected commit's diff below it, and staged files with the commit message field on the right."
            />
          </div>
        </div>
      </div>
    </section>
  );
}

const SHOT = { w: 2000, h: 1125 };
// The graph area of /shots/graph-dark.png; marker positions are percentages of it.
const GRAPH_REGION = { x: 300, y: 180, w: 800, h: 540 };
const NOTES = [
  {
    x: 29.6, y: 9.1,
    title: "Uncommitted work",
    text: "The dashed WIP row sums up the working tree: here one staged file, one modified, one untracked.",
  },
  {
    x: 39.9, y: 12.6,
    title: "Stashes",
    text: "A stash sits right above the commit it was taken from, on its own lane.",
  },
  {
    x: 29.8, y: 77.4,
    title: "The checked-out branch",
    text: "It keeps the left lane, straight down. Newer branches open beside it instead of pushing it aside.",
  },
  {
    x: 30, y: 50.7,
    title: "Merges",
    text: "A smaller solid dot where a branch rejoins the main lane.",
  },
  {
    x: 23.5, y: 62,
    title: "Local and remote together",
    text: "A branch and its copy on the server, on the same commit, share one label. A branch that only exists on the server is drawn dashed.",
  },
];

export function GraphAnatomy() {
  return (
    <section id="graph" className="section night" aria-labelledby="graph-title">
      <div className="wrap grid">
        <div className="anatomy-head">
          <p className="kicker"><LaneMark /> the graph</p>
          <h2 id="graph-title">What the graph tells you before you read a single log line</h2>
          <p className="lead">
            All, Local and Current narrow the history; search dims the commits that don't match
            instead of breaking the drawing apart.
          </p>
        </div>
        <figure className="figure">
          <Crop
            src="/shots/graph-dark.png"
            source={SHOT}
            region={GRAPH_REGION}
            alt="Close-up of the commit graph: branch labels on the left, coloured lanes and commit nodes, commit messages on the right, with numbered markers explained alongside."
          />
          {NOTES.map((n, i) => (
            <span key={n.title} className="marker" style={{ left: `${n.x}%`, top: `${n.y}%` }} aria-hidden="true">
              {i + 1}
            </span>
          ))}
        </figure>
        <ol className="notes">
          {NOTES.map((n, i) => (
            <li key={n.title}>
              <span className="num" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
              <p><strong>{n.title}.</strong> {n.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const COMMANDS: Array<{ cmd: string; text: ReactNode }> = [
  {
    cmd: "git add -p",
    text: <>Stage a hunk, or only the lines you tick, straight from the diff. Unstaging works the same way.</>,
  },
  {
    cmd: "git commit --amend",
    text: <>Leave the message alone and it comes back byte for byte. The original author is kept.</>,
  },
  {
    cmd: "git rebase -i",
    text: <>Drag commits to reorder them, then pick, reword, squash, fixup or drop. Gitsu won't start while you have uncommitted changes.</>,
  },
  {
    cmd: "git cherry-pick",
    text: <>Right-click any commit in the graph. If it conflicts, resolution opens in the same window.</>,
  },
  {
    cmd: "git switch --track",
    text: <>Double-click a remote branch to create the local branch that tracks it, and check it out.</>,
  },
  {
    cmd: "git stash pop",
    text: <>If applying the stash conflicts, <strong>the stash is kept</strong> instead of dropped.</>,
  },
  {
    cmd: "git bisect",
    text: <>Good, bad or skip: Gitsu checks out the next commit to test, then puts you back on your branch once the culprit is found.</>,
  },
  {
    cmd: "git push --force-with-lease",
    text: <>A force push refuses to overwrite commits someone else pushed that you haven't fetched yet.</>,
  },
  {
    cmd: "git worktree add",
    text: <>Open another branch in a sibling folder without setting your work aside.</>,
  },
  {
    cmd: "git reflog · git reset",
    text: <>Undo tells you what will move before it moves it, and refuses to undo a commit you've already pushed.</>,
  },
];

export function CommandLedger() {
  return (
    <section id="commands" className="section" aria-labelledby="commands-title">
      <div className="wrap grid">
        <div className="ledger-head">
          <p className="kicker"><LaneMark /> commands</p>
          <h2 id="commands-title">The commands you won't have to type</h2>
          <p className="lead">
            Each row is a Git operation Gitsu runs for you, with the safety checks that are easy to
            forget by hand.
          </p>
        </div>
        <dl className="ledger">
          {COMMANDS.map((c) => (
            <div className="ledger-row" key={c.cmd}>
              <dt>{c.cmd}</dt>
              <dd>{c.text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export function Conflicts() {
  return (
    <section id="conflicts" className="section conflicts" aria-labelledby="conflicts-title">
      <div className="wrap grid">
        <div className="conflicts-shot">
          <div className="frame">
            <Crop
              src="/shots/conflicts.png"
              source={SHOT}
              region={{ x: 280, y: 95, w: 1440, h: 940 }}
              alt="Resolving a merge conflict in conflict.txt: the current branch's version, the common base and the incoming version side by side, with the choices Ours, Theirs, Both and Edit."
            />
          </div>
        </div>
        <div className="conflicts-copy">
          <p className="kicker"><LaneMark /> conflicts</p>
          <h2 id="conflicts-title">One conflict at a time, all three versions in view</h2>
          <p>
            Each conflicted file opens with your version, the common base and the incoming
            version. Keep one, the other, both, or fix it by hand. Merges, cherry-picks and
            reverts finish from the same window.
          </p>
          <dl className="sides">
            <dt>merge</dt>
            <dd>“Ours” is your branch, “theirs” is the one you're merging in.</dd>
            <dt>rebase</dt>
            <dd>The roles flip, and Gitsu says so in plain words: the target branch on one side, the commit being replayed on the other.</dd>
          </dl>
        </div>
      </div>
    </section>
  );
}

export function AiPolicy() {
  return (
    <section id="ai" className="section" aria-labelledby="ai-title">
      <div className="wrap grid">
        <div className="ai-copy">
          <p className="kicker"><LaneMark /> AI</p>
          <h2 id="ai-title">AI only sees your code when you click</h2>
          <p>
            Nothing leaves your machine until you press one of the three buttons listed here. The
            rest of Gitsu works with no provider configured.
          </p>
          <p className="providers">
            Anthropic, OpenAI or OpenRouter with your own key, or Ollama running locally with no
            key at all. Keys live in the system keychain: Windows Credential Manager, macOS
            Keychain, or Secret Service on Linux.
          </p>
        </div>
        <div className="sent-wrap">
          <table className="sent">
            <caption>What gets sent, and how much</caption>
            <thead>
              <tr>
                <th scope="col">button</th>
                <th scope="col">what's sent</th>
                <th scope="col">cap</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Suggest with AI</th>
                <td>The diff of staged files, to propose a commit message</td>
                <td className="limit">6,000 bytes</td>
              </tr>
              <tr>
                <th scope="row">Generate description</th>
                <td>A summary of the pull request's commits</td>
                <td className="limit">4,000 bytes</td>
              </tr>
              <tr>
                <th scope="row">Release notes</th>
                <td>Commit messages since the previous tag</td>
                <td className="limit">8,000 bytes</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

export function Limits() {
  return (
    <section id="limits" className="section night limits" aria-labelledby="limits-title">
      <div className="wrap grid">
        <div className="limits-body">
          <p className="kicker"><LaneMark /> before you switch</p>
          <h2 id="limits-title">What Gitsu doesn't do yet</h2>
          <p className="lead">
            This is version 0.1. Better to know before you trust it with a work repository.
          </p>
          <ul className="limits-list">
            <li>The <code>edit</code> action of interactive rebase isn't supported; the others are.</li>
            <li>You can't create a new repository from the app, only open or clone one.</li>
            <li>History search matches keywords; it doesn't go through AI.</li>
            <li>Bitbucket works with access tokens, not app passwords.</li>
            <li>A conflicted Git LFS file is resolved as its pointer, without the content.</li>
            <li>Installers aren't signed yet: SmartScreen on Windows and Gatekeeper on macOS ask for confirmation on first launch.</li>
          </ul>
          <p>
            The full list, feature by feature, is kept in{" "}
            <a href={`${REPO_URL}/blob/main/FEATURES.md`}>FEATURES.md</a>.
          </p>
        </div>
      </div>
    </section>
  );
}
