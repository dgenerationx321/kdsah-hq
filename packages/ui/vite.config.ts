import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { firstLoad, FIRST_LOAD_BUDGET_KB, type BuiltFile } from "./build/budget.js";
import { tokensCss } from "./src/design/css.js";

const TOKENS_CSS = fileURLToPath(new URL("./src/design/tokens.css", import.meta.url));

/**
 * Writes `src/design/tokens.css` from `tokens.ts` before every build and dev start (the CSP allows no
 * inline style, so the tokens are a real stylesheet); a unit test fails if the committed file is stale.
 */
const tokens = (): Plugin => ({
  name: "kdsah-hq-tokens",
  buildStart() {
    const css = tokensCss();
    let current: string | undefined;
    try {
      current = readFileSync(TOKENS_CSS, "utf8");
    } catch {
      current = undefined;
    }
    if (current !== css) writeFileSync(TOKENS_CSS, css);
  },
});

/** Fails the build when the first load grows past its budget (§1.16); lazy chunks and fonts do not count. */
const budget = (): Plugin => ({
  name: "kdsah-hq-budget",
  apply: "build",
  generateBundle(_options, bundle) {
    // The first paint loads the entry chunk, every chunk it imports statically, and their styles.
    const initial = new Set<string>();
    const visit = (fileName: string): void => {
      const item = bundle[fileName];
      if (item?.type !== "chunk" || initial.has(fileName)) return;
      initial.add(fileName);
      for (const css of item.viteMetadata?.importedCss ?? []) initial.add(css);
      for (const imported of item.imports) visit(imported);
    };
    for (const item of Object.values(bundle)) {
      if (item.type === "chunk" && item.isEntry) visit(item.fileName);
    }
    const files: BuiltFile[] = [];
    for (const item of Object.values(bundle)) {
      const css = item.type === "asset" && item.fileName.endsWith(".css");
      if (item.type !== "chunk" && !css) continue;
      files.push({
        fileName: item.fileName,
        initial: initial.has(item.fileName),
        source: item.type === "chunk" ? item.code : item.source,
      });
    }
    const result = firstLoad(files);
    if (!result.ok) {
      this.error(
        `First load is ${String(result.kb)} kB gzipped, over the ${String(FIRST_LOAD_BUDGET_KB)} kB budget (${result.files.join(", ")}). Split the new code into a lazy chunk.`,
      );
    }
    this.info(
      `first load ${String(result.kb)} kB gzipped (budget ${String(FIRST_LOAD_BUDGET_KB)} kB)`,
    );
  },
});

export default defineConfig({
  plugins: [tokens(), react(), tailwindcss(), budget()],
  // The workspace's pure packages (shared, core's projections) are bundled from their TypeScript source.
  resolve: { conditions: ["@kdsah-hq/source", "module", "browser", "development|production"] },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The dashboard paints first; the office (P3-10) is a separate lazy chunk.
    target: "es2023",
    sourcemap: false,
    // Never inline files as data: URIs (the CSP's font-src is 'self' only).
    assetsInlineLimit: 0,
  },
  server: {
    // `pnpm --filter @kdsah-hq/ui dev`: the API and WebSocket of a running daemon.
    proxy: {
      "/api": "http://127.0.0.1:7420",
      "/ws": { target: "ws://127.0.0.1:7420", ws: true },
    },
  },
});
