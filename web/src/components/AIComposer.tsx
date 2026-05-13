import { useState, useEffect } from "react";
import LIcon from "./icons/LIcon";

const COMMIT_TARGETS = [
  {
    subject: "feat(diff): virtualize hunks for files >5k lines",
    body: "Rend uniquement les hunks visibles via un IntersectionObserver.\nMémoïse les tokens parsés entre remontages.\n\nBenchmark (diff 18k lignes) :\n  avant : 840 ms · 320 MB\n  après :  72 ms ·  41 MB\n\nCloses #418, #422.",
    files: [
      { st: "A", path: "src/diff/VirtualHunks.tsx", add: 184, rem: 0 },
      { st: "M", path: "src/diff/DiffViewer.tsx", add: 47, rem: 86 },
      { st: "M", path: "src/diff/tokenizer.ts", add: 22, rem: 4 },
    ],
  },
  {
    subject: "fix(graph): preserve column on rebased ancestors",
    body: "Le balayage de layout perdait la trace de la colonne d'origine\nlorsqu'un commit était rebasé sur un parent dans une autre lane.\n\nLe fix : mémoriser l'allocation côté parent dans une Map durable.",
    files: [
      { st: "M", path: "src/graph/Lanes.tsx", add: 31, rem: 14 },
      { st: "M", path: "src/graph/layout.ts", add: 8, rem: 3 },
    ],
  },
  {
    subject: "feat(ai): streaming commit-message suggestions via SSE",
    body: "Branche le provider registry sur EventSource. Le subject\napparaît token-par-token, le body suit dès que le LLM a terminé.\n\nCancel propre via AbortController au reset du textarea.",
    files: [
      { st: "A", path: "src/ai/StreamingClient.ts", add: 112, rem: 0 },
      { st: "M", path: "src/components/CommitBox.tsx", add: 38, rem: 22 },
    ],
  },
];

export default function AIComposer() {
  const [idx, setIdx] = useState(0);
  const [subjectTyped, setSubjectTyped] = useState("");
  const [bodyTyped, setBodyTyped] = useState("");
  const [phase, setPhase] = useState<"idle" | "typing-subject" | "typing-body" | "done">("idle");

  useEffect(() => {
    const target = COMMIT_TARGETS[idx];
    setSubjectTyped("");
    setBodyTyped("");
    setPhase("typing-subject");
    let i = 0;
    const startDelay = setTimeout(() => {
      const t1 = setInterval(() => {
        i++;
        setSubjectTyped(target.subject.slice(0, i));
        if (i >= target.subject.length) {
          clearInterval(t1);
          setTimeout(() => {
            setPhase("typing-body");
            let j = 0;
            const t2 = setInterval(() => {
              j += 2;
              setBodyTyped(target.body.slice(0, j));
              if (j >= target.body.length) {
                clearInterval(t2);
                setPhase("done");
                setTimeout(() => setIdx((k) => (k + 1) % COMMIT_TARGETS.length), 3800);
              }
            }, 18);
          }, 250);
        }
      }, 28);
    }, 400);
    return () => clearTimeout(startDelay);
  }, [idx]);

  const cur = COMMIT_TARGETS[idx];

  return (
    <div className="composer">
      <div className="composer-head">
        <span className="dot"/>
        <span>Claude Sonnet · streaming</span>
        <span style={{ marginLeft: "auto", color: "var(--fg-3)" }}>
          {phase === "done" ? "✓ généré · 1.2s" : "génération…"}
        </span>
      </div>

      <div className="file-strip">
        {cur.files.map((f, i) => (
          <div key={i} className="row">
            <span className={"st " + f.st}>{f.st}</span>
            <span className="path">{f.path}</span>
            {f.add > 0 && <span className="add">+{f.add}</span>}
            {f.rem > 0 && <span className="rem">−{f.rem}</span>}
          </div>
        ))}
        <div style={{ color: "var(--fg-3)", fontSize: 10.5, marginTop: 2 }}>
          {cur.files.length} fichiers · +{cur.files.reduce((n, f) => n + f.add, 0)} −{cur.files.reduce((n, f) => n + f.rem, 0)}
        </div>
      </div>

      <div className="message-area">
        <div className="subject">
          {subjectTyped}
          {phase === "typing-subject" && <span className="typing-cursor"/>}
        </div>
        <div className="body-txt">
          {bodyTyped}
          {phase === "typing-body" && <span className="typing-cursor"/>}
        </div>
      </div>

      <div className="composer-foot">
        <span className="meta">conventional · 72ch</span>
        <span className="meta" style={{ marginLeft: 4 }}>·</span>
        <span className="meta">{subjectTyped.length}/72</span>
        <div className="right">
          <button className="btn-ai">
            {LIcon.spark(11)}
            <span>Re-générer</span>
          </button>
          <button className="btn-commit">Commit</button>
        </div>
      </div>
    </div>
  );
}
