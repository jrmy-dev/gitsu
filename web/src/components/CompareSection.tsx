import LIcon from "./icons/LIcon";

type CellVal = "yes" | "no" | "partial" | string;

const ROWS: [string, CellVal, CellVal, CellVal, CellVal][] = [
  ["Graph DAG performant",         "yes",     "yes",      "partial",  "partial"],
  ["Résolveur 3-way intégré",      "yes",     "yes",      "no",       "yes"],
  ["Rebase interactif drag-drop",  "yes",     "yes",      "no",       "partial"],
  ["IA — commit messages",         "yes",     "yes",      "no",       "no"],
  ["IA — résumés de PR",           "yes",     "no",       "no",       "no"],
  ["Recherche sémantique",         "yes",     "no",       "no",       "no"],
  ["Provider local (Ollama)",      "yes",     "no",       "no",       "no"],
  ["Open source",                  "yes",     "no",       "yes",      "no"],
  ["Prix",                         "Gratuit", "4,95 €/m", "Gratuit",  "Gratuit"],
];

function Cell({ v }: { v: CellVal }) {
  if (v === "yes")     return <span className="yes">{LIcon.check(14)}</span>;
  if (v === "no")      return <span className="no">—</span>;
  if (v === "partial") return <span className="partial">≈</span>;
  return <>{v}</>;
}

export default function CompareSection() {
  return (
    <section className="compare">
      <div className="wrap">
        <div className="section-head reveal">
          <span className="eyebrow">Comparaison</span>
          <h2>Pourquoi pas <span className="accent">les autres ?</span></h2>
          <p>Ce qu'on fait que les autres ne font pas — ou font payer.</p>
        </div>
        <div className="compare-table reveal">
          <table>
            <thead>
              <tr>
                <th></th>
                <th className="us">Gitsu</th>
                <th>GitKraken</th>
                <th>GitHub Desktop</th>
                <th>SourceTree</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r, i) => (
                <tr key={i}>
                  <td className="feat">{r[0]}</td>
                  <td className="us"><Cell v={r[1]}/></td>
                  <td><Cell v={r[2]}/></td>
                  <td><Cell v={r[3]}/></td>
                  <td><Cell v={r[4]}/></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
