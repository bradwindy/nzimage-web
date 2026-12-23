import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";
import { firstImagesScript } from "./lib/first-images.ts";
import { noFlashScript } from "./lib/no-flash.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

/** Inlines the scripts that must run before the app loads into index.html's <head>. */
function headScripts(): Plugin {
  const scripts = `<script>${noFlashScript}</script>\n    <script>${firstImagesScript}</script>`;
  return {
    name: "head-scripts",
    transformIndexHtml: (html) => html.replace("<!--head-scripts-->", () => scripts),
  };
}

/**
 * Inlines index.html's stylesheet, so the loading screen paints as soon as the HTML arrives. The
 * dialogs' and fonts' CSS stays in separate files that load with them.
 */
function inlineCss(): Plugin {
  return {
    name: "inline-css",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        return html.replace(/<link rel="stylesheet"[^>]*href="\/([^"]+)"[^>]*>/g, (_, fileName: string) => {
          const css = bundle?.[fileName];
          if (css?.type !== "asset") throw new Error(`inline-css: ${fileName} is not in the bundle`);
          delete bundle![fileName];
          return `<style>${css.source.toString().trim()}</style>`;
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [headScripts(), inlineCss()],
  resolve: {
    alias: [{ find: /^@\/(.*)$/, replacement: `${root}$1` }],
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
    // Browsers without <link rel="modulepreload"> just load those files a little later.
    modulePreload: { polyfill: false },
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
