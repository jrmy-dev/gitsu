import LIcon from "./icons/LIcon";

export default function FinalCTA() {
  function copyBrew() {
    navigator.clipboard.writeText("winget install gitsu");
  }

  return (
    <section className="cta-final" id="download">
      <div className="wrap">
        <h2 className="reveal">Prêt à oublier <span className="accent">git reflog ?</span></h2>
        <p className="reveal">Téléchargez Gitsu pour Windows, macOS ou Linux. Gratuit. Open source. Pas de compte requis.</p>
        <div className="cta-row reveal">
          <a className="btn primary lg" href="#">
            {LIcon.download(14)}
            <span>Télécharger pour Windows</span>
          </a>
          <a className="btn lg" href="#">
            {LIcon.github(14)}
            <span>Voir sur GitHub</span>
          </a>
        </div>
        <div className="install-cmd reveal">
          <span className="prompt">$</span>
          <span>winget install gitsu</span>
          <button className="copy" title="Copier" onClick={copyBrew}>{LIcon.copy(11)}</button>
        </div>
      </div>
    </section>
  );
}
