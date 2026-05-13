import { useState } from "react";
import LIcon from "./icons/LIcon";

const FAQ = [
  {
    q: "Gitsu remplace-t-il la CLI ?",
    a: "Non, il la complète. Le terminal intégré (xterm.js) est toujours là pour les rares opérations qu'on ne couvre pas — rebase --root, filter-branch et autres curiosités.",
  },
  {
    q: "Mes clés API restent locales ?",
    a: "Oui. Les clés sont stockées dans le Keychain macOS / libsecret Linux / Credential Manager Windows. Aucune télémétrie. Le diff staged part directement chez votre provider — Anthropic, OpenAI, OpenRouter ou un Ollama sur 127.0.0.1.",
  },
  {
    q: "Ça fonctionne avec quels remotes ?",
    a: "GitHub, GitLab, Bitbucket, Gitea, Codeberg, ou n'importe quel serveur git nu via SSH. L'intégration PR native couvre GitHub (gh CLI) et GitLab pour l'instant.",
  },
  {
    q: "Disponible sur Linux et Windows ?",
    a: "Oui — macOS (Intel + Apple Silicon), Linux (deb / rpm / AppImage), Windows (MSI). Build unique grâce à Tauri 2 + Rust. Le binaire fait 180 MB sur macOS.",
  },
  {
    q: "Performances sur les gros monorepos ?",
    a: "Testé sur des miroirs internes jusqu'à 250 000 commits. Le graph se charge en streaming, le diff virtualise au-delà de 5 000 lignes par fichier. Si ça rame chez vous, ouvrez un issue avec votre repo size.",
  },
  {
    q: "C'est vraiment gratuit ?",
    a: "Gratuit, open source, MIT. Vous payez seulement le provider IA que vous branchez — et un Ollama local coûte 0 €.",
  },
];

export default function FAQSection() {
  const [open, setOpen] = useState<number>(-1);

  return (
    <section className="faq">
      <div className="wrap">
        <div className="section-head reveal">
          <span className="eyebrow">FAQ</span>
          <h2>Vous vous demandez sûrement…</h2>
        </div>
        <div className="faq-grid reveal">
          {FAQ.map((item, i) => (
            <div key={i} className={"faq-item" + (open === i ? " open" : "")}>
              <button className="faq-q" onClick={() => setOpen(open === i ? -1 : i)}>
                <span>{item.q}</span>
                <span className="chev">{LIcon.chev(14)}</span>
              </button>
              {open === i && <div className="faq-a">{item.a}</div>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
