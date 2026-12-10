import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";
import { noFlashScript } from "./lib/no-flash.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

// The app's components import from "react"; Preact's compat layer stands in for React at ~4 KB.
const preactCompat = {
  "react-dom/test-utils": "preact/test-utils",
  "react-dom/client": "preact/compat/client",
  "react-dom": "preact/compat",
  "react/jsx-runtime": "preact/jsx-runtime",
  "react/jsx-dev-runtime": "preact/jsx-dev-runtime",
  react: "preact/compat",
};

/** Inlines the no-flash theme script into index.html's <head> (see lib/no-flash.ts). */
function noFlash(): Plugin {
  return {
    name: "no-flash",
    transformIndexHtml: (html) => html.replace("<!--no-flash-->", `<script>${noFlashScript}</script>`),
  };
}

export default defineConfig({
  plugins: [noFlash()],
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: `${root}$1` },
      ...Object.entries(preactCompat).map(([find, replacement]) => ({
        find: new RegExp(`^${find}$`),
        replacement,
      })),
    ],
  },
  oxc: {
    jsx: { runtime: "automatic", importSource: "preact" },
  },
  build: {
    // The Worker serves static assets from out/ (wrangler.jsonc).
    outDir: "out",
    // Never inline fonts as data: URIs: the CSP's font-src is 'self' only.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    emptyOutDir: true,
    rollupOptions: {
      input: { main: `${root}index.html`, notFound: `${root}404.html` },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    // One jsdom per worker, reused by every file it runs, instead of one per file (jsdom set-up
    // was 58% of the run). Files still get their own module graph.
    pool: "vmThreads",
    // window.localStorage is a single MemoryStorage instance shared across every test in a file
    // (see vitest.setup.ts); restoreMocks undoes any vi.spyOn(window.localStorage, ...) after
    // each test so a spy in one test can't leak into the next.
    clearMocks: true,
    restoreMocks: true,
    // Load Testing Library through Vite so it shares the app's one copy of Preact. Left to Node,
    // it gets a second copy whose unmount skips the app's hook cleanups.
    server: { deps: { inline: [/@testing-library\/preact/] } },
  },
});
