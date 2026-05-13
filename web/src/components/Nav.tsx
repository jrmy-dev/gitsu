import LIcon from "./icons/LIcon";
import GitsuMark from "./icons/GitsuMark";

export default function Nav() {
  return (
    <nav className="nav">
      <div className="nav-inner">
        <a className="brand" href="#">
          <GitsuMark size={22}/>
          gitsu<span className="dot">.</span>
        </a>
        <div className="links">
          <a href="#features">Fonctionnalités</a>
          <a href="#ai">IA</a>
          <a href="#showcase">Aperçu</a>
          <a href="#compare">Comparer</a>
          <a href="#faq">FAQ</a>
        </div>
        <div className="nav-right">
          <button className="ghost-btn">{LIcon.github(14)}</button>
          <a className="btn primary" href="#download">
            {LIcon.download(13)}
            <span>Télécharger</span>
          </a>
        </div>
      </div>
    </nav>
  );
}
