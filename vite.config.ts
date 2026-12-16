/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const host = process.env.TAURI_DEV_HOST;
const monacoEsm = fileURLToPath(new URL("./node_modules/monaco-editor/esm/vs", import.meta.url));

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: [
      // Bare "monaco-editor" -> API only; features are pulled in by src/monaco-core.ts.
      { find: /^monaco-editor$/, replacement: `${monacoEsm}/editor/editor.api.js` },
      { find: /^monaco-esm\/(.*)$/, replacement: `${monacoEsm}/$1` },
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: {
    // Tests check the English text; the app picks French from the system language.
    setupFiles: ["src/test-setup.ts"],
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
});
