// Copies the app screenshots that `pnpm screenshots` writes to docs/assets/ into
// public/shots/, under the names the landing page uses. A scene that has not been
// captured yet is filled from an existing screenshot so the page always builds; the
// real file replaces it as soon as it lands in docs/assets/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, "../../docs/assets");
const OUT = path.resolve(here, "../public/shots");

// Final file name -> existing screenshot used until it is captured.
const SCENES = {
  "graph-dark": "graph-dark",
  "graph-light": "graph-light",
  "graph-search": "graph-dark",
  "staging-lines": "graph-dark",
  "merge-tool": "conflicts",
  "palette": "graph-dark",
  "pr-view": "graph-dark",
  "ai-compose": "graph-dark",
  "terminal-agents": "graph-dark",
};

fs.mkdirSync(OUT, { recursive: true });
const placeholders = [];
for (const [name, fallback] of Object.entries(SCENES)) {
  const real = path.join(SRC, `${name}.png`);
  const stand = path.join(SRC, `${fallback}.png`);
  const target = path.join(OUT, `${name}.png`);
  if (fs.existsSync(real)) {
    fs.copyFileSync(real, target);
  } else if (fs.existsSync(stand)) {
    fs.copyFileSync(stand, target);
    placeholders.push(name);
  } else if (!fs.existsSync(target)) {
    console.error(`sync-shots: no source for ${name}.png in ${SRC}`);
    process.exitCode = 1;
  }
}
if (placeholders.length) {
  console.log(`sync-shots: placeholders for ${placeholders.join(", ")} (not in docs/assets yet)`);
}
