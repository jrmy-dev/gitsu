import LIcon from "./icons/LIcon";
import HeroDag from "./HeroDag";
import LogosStrip from "./LogosStrip";

export default function Hero() {
  return (
    <section className="hero">
      <div className="wrap">
        <div className="hero-grid">
          <div>
            <div className="hero-eyebrow">
              <span className="tag">v0.4</span>
              <span>Pull Requests &amp; recherche sémantique sont là</span>
            </div>
            <h1>
              Un client Git<br/>
              que vous allez <span className="accent">vraiment</span> ouvrir.
            </h1>
            <p className="lede">
              Gitsu est un client Git desktop, open source, augmenté à l'IA. Visualisez 50 000 commits sans broncher, résolvez les conflits en 3-way, et laissez Claude écrire le commit pendant que vous prenez un café.
            </p>
            <div className="cta-row">
              <a className="btn primary lg" href="#download">
                {LIcon.download(14)}
                <span>Télécharger pour Windows</span>
              </a>
              <a className="btn lg" href="#features">
                <span>Voir les fonctionnalités</span>
                {LIcon.arrow(14)}
              </a>
            </div>
            <div className="meta-row">
              <span className="item"><span className="dot"/>Windows · macOS · Linux</span>
              <span className="item">MIT</span>
              <span className="item">180 MB</span>
              <span className="item">Aucun compte</span>
            </div>
          </div>

          <div className="hero-visual">
            <HeroDag/>
          </div>
        </div>
      </div>

      <div className="wrap">
        <LogosStrip/>
      </div>
    </section>
  );
}
