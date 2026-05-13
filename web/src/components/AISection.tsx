import { type ReactNode } from "react";
import LIcon from "./icons/LIcon";
import AIComposer from "./AIComposer";
import Providers from "./Providers";

function AIFeat({ icon, title, desc }: { icon: ReactNode; title: string; desc: string }) {
  return (
    <div className="ai-feat">
      <span className="ico">{icon}</span>
      <div>
        <h4>{title}</h4>
        <p>{desc}</p>
      </div>
    </div>
  );
}

export default function AISection() {
  return (
    <section className="ai-section">
      <div className="wrap">
        <div className="ai-grid">
          <div className="ai-left reveal">
            <span className="eyebrow">IA · gratuit avec votre clé</span>
            <h2>Des messages de commit <span className="accent">que vous n'auriez pas écrits.</span></h2>
            <p>
              Branchez Anthropic, OpenAI, OpenRouter ou un Ollama local. Le diff staged passe au modèle, le subject arrive en streaming, le body suit. Pas de cloud Gitsu — votre clé, leur API.
            </p>

            <div className="ai-features">
              <AIFeat icon={LIcon.spark(13)} title="Génération de messages de commit"
                      desc="Conventional, gitmoji ou freeform. Streaming SSE, regénérable en un clic."/>
              <AIFeat icon={LIcon.pr(13)} title="Résumés de PR"
                      desc="Diff complet + commits → description structurée, copiable directement."/>
              <AIFeat icon={LIcon.search(13)} title="Recherche sémantique"
                      desc="« le commit qui touche au cache LRU » → 3 résultats classés par similarité."/>
            </div>

            <a className="btn primary lg" href="#download">Essayer maintenant {LIcon.arrow(14)}</a>
          </div>

          <div className="ai-right reveal">
            <AIComposer/>
          </div>
        </div>

        <Providers/>
      </div>
    </section>
  );
}
