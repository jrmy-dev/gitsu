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
import { startExitMotion } from "./utils/exitMotion";

startExitMotion();
render(() => <App />, document.getElementById("root") as HTMLElement);
