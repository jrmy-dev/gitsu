/* @refresh reload */
import { render } from "solid-js/web";

import "./style.css";
import "./App.css";
import "./styles/fileviews.css";
import "./styles/workfiles.css";
import "./styles/mergetool.css";
import App from "./App";
import "./styles/polish.css";
import "./styles/forms.css";
import "./styles/shell.css";
import "./styles/layout.css";
import "./styles/dialogContent.css";
import "./styles/palettes.css";
// Last on purpose: contrast-theme overrides must win over every sheet above.
import "./styles/forced.css";
import { startExitMotion } from "./utils/exitMotion";
import { applyMotion } from "./utils/motion";
import { initTooltips } from "./utils/tooltips";

// The OS preference holds until the saved Motion setting loads (loadAppSettings applies it).
applyMotion("system");
startExitMotion();
render(() => <App />, document.getElementById("root") as HTMLElement);
initTooltips();
