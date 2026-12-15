import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const FEATURES_MD = fileURLToPath(new URL("../FEATURES.md", import.meta.url));
const VIRTUAL_ID = "virtual:feature-counts";
const RESOLVED_ID = "\0" + VIRTUAL_ID;

/**
 * Counts the entries of FEATURES.md at build time, so the numbers on the page are the
 * registry's own and never typed by hand. Only the feature sections count: everything
 * from "Not planned" on (removed items, bug fixes, the how-to template) is left out.
 */
export function countFeatures(markdown: string) {
  const body = markdown.split(/^## Not planned/m)[0];
  return {
    complete: (body.match(/^- \[x\] ✅/gm) ?? []).length,
    partial: (body.match(/^- \[ \] 🚧/gm) ?? []).length,
  };
}

function featureCounts(): Plugin {
  return {
    name: "gitsu-feature-counts",
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      this.addWatchFile(FEATURES_MD);
      const counts = countFeatures(readFileSync(FEATURES_MD, "utf8"));
      return `export default ${JSON.stringify(counts)};`;
    },
  };
}

export default defineConfig({
  plugins: [featureCounts()],
  // The app's PostCSS/Tailwind config one folder up is not for this page.
  css: { postcss: {} },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        legal: fileURLToPath(new URL("./legal.html", import.meta.url)),
      },
    },
  },
});
