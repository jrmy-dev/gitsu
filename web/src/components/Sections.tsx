import { useRef, type CSSProperties, type ReactNode } from "react";
import counts from "virtual:feature-counts";
import { LaneMark } from "./Marks";
import { DownloadButton } from "./Download";
import { HeroGraph } from "./HeroGraph";
import { REPO_URL } from "../release";
import { SHOTS, SHOT_SIZE } from "../shots";
import { useCountUp, usePointerTilt, useScrollProgress } from "../motion";

export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <p className="kicker">
            <LaneMark animate />
            Gitsu 1.0 · desktop Git client · MIT license
          </p>
          <h1 id="hero-title">Your Git history, drawn the way it actually is.</h1>
          <p className="lead">
            A free, local-first Git client for Windows, macOS and Linux. A graph you can walk
            with the keyboard, a three-way merge tool, interactive rebase, pull request review
            and terminal agents, in one window. No account, no subscription.
          </p>
          <div className="hero-actions">
            <DownloadButton />
            <a className="text-link" href={REPO_URL}>
              Read the source on GitHub <span aria-hidden="true">→</span>
            </a>
          </div>
        </div>
        <HeroGraph />
      </div>
    </section>
  );
}

/** The real app, full width, settling flat as it scrolls into place. */
export function Showcase() {
  const scene = useScrollProgress<HTMLDivElement>();
  const tilt = usePointerTilt<HTMLDivElement>(2);
  return (
    <section className="showcase" aria-label="The Gitsu window">
      <div className="wrap">
        <div className="showcase-scene" ref={scene}>
          <div className="tilt" ref={tilt}>
            <figure className="showcase-frame frame">
              <picture>
                <source srcSet={SHOTS.graphLight.src} media="(prefers-color-scheme: light)" />
                <img
                  src={SHOTS.graphDark.src}
                  alt={SHOTS.graphDark.alt}
                  width={SHOT_SIZE.w}
                  height={SHOT_SIZE.h}
                  fetchPriority="high"
                  decoding="async"
                />
              </picture>
              <span className="glare" aria-hidden="true" />
            </figure>
          </div>
        </div>
      </div>
    </section>
  );
}

function Count({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useCountUp(ref, value);
  return <span ref={ref}>{value}</span>;
}

/** Numbers read from FEATURES.md at build time; nothing here is typed by hand. */
export function Facts() {
  return (
    <section className="facts" aria-label="Gitsu in numbers">
      <div className="wrap">
        <dl className="facts-list" data-reveal>
          <div className="fact">
            <dt>features complete</dt>
            <dd className="fact-num"><Count value={counts.complete} /></dd>
            <dd className="fact-note">Each one listed in <a href={`${REPO_URL}/blob/main/FEATURES.md`}>FEATURES.md</a>, checked against the code.</dd>
          </div>
          <div className="fact">
            <dt>still partial</dt>
            <dd className="fact-num"><Count value={counts.partial} /></dd>
            <dd className="fact-note">Usable, with the missing part written next to it.</dd>
          </div>
          <div className="fact">
            <dt>platforms</dt>
            <dd className="fact-num">3</dd>
            <dd className="fact-note">Windows, macOS (Intel and Apple Silicon) and Linux.</dd>
          </div>
          <div className="fact">
            <dt>accounts to create</dt>
            <dd className="fact-num">0</dd>
            <dd className="fact-note">Free and MIT-licensed. Nothing to sign in to.</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

const COMMANDS: Array<{ cmd: string; text: ReactNode }> = [
  { cmd: "git add -p", text: <>Stage a hunk or only the lines you tick, straight from the diff. Unstaging and discarding work the same way.</> },
  { cmd: "git rebase -i", text: <>Drag commits into order, then pick, reword, edit, squash, fixup or drop. Local changes are stashed and put back for you.</> },
  { cmd: "git mergetool", text: <>Built in: both sides and the result in one view, conflict by conflict. Your own external tool is one setting away.</> },
  { cmd: "git log --follow", text: <>File history that follows renames, with the file's diff in each commit and blame one click away.</> },
  { cmd: "git bisect run", text: <>Give a test command; each commit's exit code marks it good, bad or skipped until the culprit is found.</> },
  { cmd: "git push --force-with-lease", text: <>A force push refuses to overwrite commits someone else pushed that you haven't fetched yet.</> },
  { cmd: "git stash push -- <paths>", text: <>Stash only the files you pick. If applying a stash conflicts, <strong>the stash is kept</strong> instead of dropped.</> },
  { cmd: "git worktree add", text: <>Another branch in a sibling folder, opened as its own tab, without setting your work aside.</> },
  { cmd: "git reflog · git reset", text: <>Undo says what will move before it moves it, Redo puts it back, and neither touches a commit you've pushed.</> },
];

export function CommandLedger() {
  return (
    <section id="commands" className="section" aria-labelledby="commands-title">
      <div className="wrap grid">
        <header className="ledger-head" data-reveal>
          <p className="kicker"><LaneMark /> commands</p>
          <h2 id="commands-title">The commands you won't have to type</h2>
          <p className="lead">
            Each row is a Git operation Gitsu runs for you, with the safety checks that are easy
            to forget by hand.
          </p>
        </header>
        <dl className="ledger">
          {COMMANDS.map((c, i) => (
            <div className="ledger-row" key={c.cmd} data-reveal style={{ "--i": i % 3 } as CSSProperties}>
              <dt>{c.cmd}</dt>
              <dd>{c.text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

const LOCAL: Array<{ title: string; text: ReactNode }> = [
  {
    title: "No Gitsu server",
    text: <>There is no backend to sign in to. Gitsu talks to your Git remotes, to the hosting accounts you connect, to the AI provider you configure, and to GitHub's releases to check for updates. That last one can be switched off in Settings.</>,
  },
  {
    title: "No telemetry",
    text: <>No usage data, no crash reports sent anywhere. Author avatars are drawn on your machine from the e-mail address; no image service is called.</>,
  },
  {
    title: "Secrets stay in your keychain",
    text: <>Hosting tokens and AI keys go to Windows Credential Manager, macOS Keychain or Secret Service on Linux, never to a settings file.</>,
  },
  {
    title: "Plain Git underneath",
    text: <>libgit2 and your installed Git work on the repository as it is. Close Gitsu and the command line sees the same branches, commits and stashes you left.</>,
  },
];

export function LocalFirst() {
  return (
    <section id="local" className="section local" aria-labelledby="local-title">
      <div className="wrap grid">
        <header className="local-head" data-reveal>
          <p className="kicker"><LaneMark /> local-first</p>
          <h2 id="local-title">Nothing goes through a Gitsu server, because there isn't one</h2>
        </header>
        <ul className="local-list">
          {LOCAL.map((l, i) => (
            <li key={l.title} className="local-card" data-reveal style={{ "--i": i } as CSSProperties}>
              <h3>{l.title}</h3>
              <p>{l.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const SENT: Array<{ button: string; sent: string }> = [
  { button: "Suggest with AI", sent: "The staged diff, to propose a commit message" },
  { button: "Generate description", sent: "Subjects and diffs of the pull request's commits (up to five)" },
  { button: "Release notes", sent: "Commit messages since the previous tag" },
  { button: "Explain with AI", sent: "The commit, commits, branch, stash or working changes you picked" },
  { button: "Compose commits", sent: "Your working changes split into files and hunks, to propose commits" },
  { button: "Suggest resolution with AI", sent: "The conflict blocks of one file, base version included, with nearby lines" },
  { button: "Generate", sent: "In the stash dialog: the changes being stashed, to propose a stash message" },
];

export function AiPolicy() {
  return (
    <section id="ai" className="section night ai" aria-labelledby="ai-title">
      <div className="wrap grid">
        <div className="ai-copy" data-reveal>
          <p className="kicker"><LaneMark /> AI</p>
          <h2 id="ai-title">AI only sees your code when you click</h2>
          <p>
            Nothing leaves your machine until you press one of the buttons listed here. The
            rest of Gitsu works with no provider configured.
          </p>
          <ul className="ai-rules">
            <li><strong>Your provider, your key.</strong> Anthropic, OpenAI or OpenRouter, or Ollama running locally with no key at all.</li>
            <li><strong>Asked once, shown in full.</strong> Before a feature's first use, Gitsu lists the provider, model, endpoint, files and size it is about to send.</li>
            <li><strong>Secrets left out.</strong> <code>.env</code> files, keys, certificates and credential files are never sent, by any feature.</li>
            <li><strong>Capped.</strong> Every prompt fits a budget you set, 8,000 input tokens by default.</li>
          </ul>
        </div>
        <div className="sent-wrap" data-reveal>
          <table className="sent">
            <caption>What gets sent, button by button</caption>
            <thead>
              <tr>
                <th scope="col">button</th>
                <th scope="col">what's sent</th>
              </tr>
            </thead>
            <tbody>
              {SENT.map((r) => (
                <tr key={r.button}>
                  <th scope="row">{r.button}</th>
                  <td>{r.sent}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

const LIMITS: ReactNode[] = [
  <>Installers aren't code-signed yet: SmartScreen on Windows and Gatekeeper on macOS ask for confirmation on first launch.</>,
  <>Gitsu tells you when a new version is out, but until releases are signed, installing it means downloading it from the releases page.</>,
  <>Pull request review, issues, Launchpad and self-hosted servers follow the services' APIs but haven't been exercised against live accounts yet.</>,
  <>Bitbucket works with access tokens, not app passwords. Bitbucket Data Center isn't supported, and forking from the app isn't there yet.</>,
  <>Agent sessions can't answer Claude Code's permission prompts from Gitsu, and agents other than Claude Code only report running or stopped.</>,
  <>Workspaces group repositories and fetch or pull them together, but don't show a combined history yet.</>,
  <>Git hooks don't run during cherry-picks, reverts, stash operations or a plain rebase onto a branch (interactive rebase runs them).</>,
  <>Diffs, blame and history read files as UTF-8; other encodings are only decoded in the file view.</>,
  <>Repositories inside WSL open, but haven't been tested on a real WSL installation.</>,
  <>No Git LFS file locking, and no Jira, Trello or Azure DevOps integration.</>,
];

export function Limits() {
  return (
    <section id="limits" className="section limits" aria-labelledby="limits-title">
      <div className="wrap grid">
        <div className="limits-body">
          <header data-reveal>
            <p className="kicker"><LaneMark /> before you switch</p>
            <h2 id="limits-title">What Gitsu 1.0 still doesn't do</h2>
            <p className="lead">
              Better to know before you trust it with a work repository.
            </p>
          </header>
          <ul className="limits-list">
            {LIMITS.map((l, i) => (
              <li key={i} data-reveal style={{ "--i": i % 4 } as CSSProperties}>{l}</li>
            ))}
          </ul>
          <p data-reveal>
            The full list, feature by feature, is kept in{" "}
            <a href={`${REPO_URL}/blob/main/FEATURES.md`}>FEATURES.md</a>.
          </p>
        </div>
      </div>
    </section>
  );
}
