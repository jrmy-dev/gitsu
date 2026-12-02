/// <reference types="node" />
import { defineConfig } from "vite";
import solidPlugin from "vite-plugin-solid";
// @ts-ignore — vitest types are dev-only
import type { UserConfig as VitestConfig } from "vitest/config";

const isTauri = process.env.TAURI_ENV_DEBUG !== undefined || process.env.TAURI_ENV_TARGET_TRIPLE !== undefined;

export default defineConfig({
  plugins: [solidPlugin()],
  clearScreen: false,
  // The Rust crate (and its multi-GB target dir) is rebuilt by Tauri, not served by Vite.
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: ["es2021", "chrome100", "safari13"],
    minify: isTauri && process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
  test: {
    environment: "jsdom",
    globals: true,
  },
} as VitestConfig);
