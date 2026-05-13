import LIcon from "./icons/LIcon";
import FeatCard from "./FeatCard";
import MiniGraph from "./visuals/MiniGraph";
import MiniConflict from "./visuals/MiniConflict";
import MiniRebase from "./visuals/MiniRebase";
import MiniTerm from "./visuals/MiniTerm";
import MiniBlame from "./visuals/MiniBlame";
import MiniPRs from "./visuals/MiniPRs";

export default function FeaturesSection() {
  return (
    <section className="features">
      <div className="wrap">
        <div className="section-head reveal">
          <span className="eyebrow">Fonctionnalités</span>
          <h2>Tout ce que Git fait, <span className="accent">en mieux affiché.</span></h2>
          <p>Un client desktop natif qui ne vous demande pas de mémoriser <span style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}>git rebase -i --autosquash --onto</span> à 2h du matin.</p>
        </div>

        <div className="feat-grid">
          <FeatCard
            icon={LIcon.branch(18)}
            title="Graph DAG interactif"
            desc="Visualisez l'historique en lanes colorées. Cliquez pour sélectionner, glissez pour comparer. Optimisé pour 50 000+ commits."
            klass="reveal"
            visual={<MiniGraph/>}
          />
          <FeatCard
            icon={LIcon.conflict(18)}
            title="Résolveur de conflits 3-way"
            desc="Base · Ours · Theirs côte-à-côte. Accept Ours, Accept Theirs, Keep Both, ou éditez à la main. Aucune syntaxe <<<<<<< à apprendre."
            klass="reveal"
            visual={<MiniConflict/>}
          />
          <FeatCard
            icon={LIcon.rebase(18)}
            title="Rebase interactif"
            desc="Réordonnez par drag & drop. Pick · reword · squash · fixup · drop · exec. Un wizard 4 étapes qui ne vous lâche pas en plein milieu."
            klass="reveal"
            visual={<MiniRebase/>}
          />
          <FeatCard
            icon={LIcon.stash(18)}
            title="Stash management"
            desc="Stash, pop, apply, drop. Stash partiel par pathspec. Inspectez le contenu sans appliquer."
            klass="reveal"
            visual={
              <div className="mini-rebase" style={{ width: "100%" }}>
                {[
                  { msg: "WIP: rewrite diff renderer", when: "1h" },
                  { msg: "scratch: canvas-based graph", when: "hier" },
                  { msg: "experiment: lazy lanes", when: "3j" },
                ].map((s, i) => (
                  <div key={i} className="item">
                    <span className="grip">≡</span>
                    {LIcon.stash(11)}
                    <span style={{ flex: 1 }}>{s.msg}</span>
                    <span style={{ color: "var(--fg-3)", fontSize: 9.5 }}>{s.when}</span>
                  </div>
                ))}
              </div>
            }
          />
          <FeatCard
            icon={LIcon.worktree(18)}
            title="Worktrees & submodules"
            desc="Plusieurs branches checkout en parallèle, dans des dossiers séparés. Submodules en init / update / sync sans terminal."
            klass="reveal"
            visual={
              <svg width="100%" height="120" viewBox="0 0 200 120" style={{ opacity: 0.85 }}>
                <rect x="20" y="20" width="70" height="40" rx="6" fill="var(--bg-2)" stroke="var(--accent-line)" strokeWidth="1.5"/>
                <text x="55" y="44" textAnchor="middle" fill="var(--accent)" fontFamily="var(--font-mono)" fontSize="9">main</text>
                <rect x="110" y="20" width="70" height="40" rx="6" fill="var(--bg-2)" stroke="var(--line)"/>
                <text x="145" y="44" textAnchor="middle" fill="var(--fg-1)" fontFamily="var(--font-mono)" fontSize="9">feat/diff</text>
                <rect x="20" y="70" width="70" height="40" rx="6" fill="var(--bg-2)" stroke="var(--line)"/>
                <text x="55" y="94" textAnchor="middle" fill="var(--fg-1)" fontFamily="var(--font-mono)" fontSize="9">hotfix/v0.4</text>
                <rect x="110" y="70" width="70" height="40" rx="6" fill="var(--bg-2)" stroke="var(--line)"/>
                <text x="145" y="94" textAnchor="middle" fill="var(--fg-1)" fontFamily="var(--font-mono)" fontSize="9">release</text>
              </svg>
            }
          />
          <FeatCard
            icon={LIcon.terminal(18)}
            title="Terminal intégré"
            desc="xterm.js dans une dock-tab. Pour les fois où vous tenez à votre alias git zen précompilé."
            klass="reveal"
            visual={<MiniTerm/>}
          />
        </div>

        <div className="feat-grid" style={{ gridTemplateColumns: "1fr 1fr", marginTop: 16 }}>
          <FeatCard
            icon={LIcon.blame(18)}
            title="Blame inline · Bisect guidé"
            desc="Le gutter affiche l'auteur de chaque ligne avec un hover détaillé. Bisect tracé pas-à-pas — bonne / mauvaise, on calcule le mid pour vous."
            klass="reveal"
            visual={<MiniBlame/>}
          />
          <FeatCard
            icon={LIcon.pr(18)}
            title="Pull Requests · Recherche sémantique"
            desc="Listez, créez, commentez les PRs sans quitter l'app. Recherche par embeddings pour retrouver « ce commit qui touchait au cache LRU »."
            klass="reveal"
            visual={<MiniPRs/>}
          />
        </div>
      </div>
    </section>
  );
}
