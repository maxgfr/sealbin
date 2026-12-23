import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { initialFiles } from "./scripts/check-size";
import { securityMetas } from "./scripts/csp";
import { parseRelays } from "./src/core/relayList";

/** The site has its own domain (https://sealbin.maxgfr.fr/): it is served from the root. */
const BASE = "/";

/** The key-derivation worker (Argon2id of password pastes), see src/core/kdf.ts. */
const KDF_WORKER_SRC = "src/core/kdf-worker.ts";

/**
 * Lazy chunks link mode needs offline, beyond the shell: the View and Delete screens (Burn,
 * Unlock and ErrorState come with View), the link codec with pqbox (its WebAssembly does the
 * encryption and the Argon2id of password links), the key-derivation worker, and Shiki's
 * core + JS engine. Grammars and themes stay runtime-cached.
 */
const OFFLINE_LINK_MODE = [
  /^src\/ui\/screens\/(View|Delete)\.tsx$/,
  /^src\/core\/codec\.ts$/,
  /^src\/core\/kdf-worker\.ts$/,
  /^node_modules\/pqbox\//,
  /^node_modules\/shiki\/dist\/(core|engine-javascript)\.mjs$/,
];

interface ManifestChunk {
  file: string;
  src?: string;
  css?: string[];
  imports?: string[];
}

/** Files of the matching manifest chunks and their static imports. */
function chunkClosure(dist: string, patterns: RegExp[]): Set<string> {
  const manifest = JSON.parse(readFileSync(`${dist}/.vite/manifest.json`, "utf8")) as Record<
    string,
    ManifestChunk
  >;
  const files = new Set<string>();
  const seen = new Set<string>();
  const visit = (key: string) => {
    const chunk = manifest[key];
    if (seen.has(key) || !chunk) return;
    seen.add(key);
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  for (const [key, chunk] of Object.entries(manifest)) {
    if (chunk.src && patterns.some((p) => p.test(chunk.src ?? ""))) visit(key);
  }
  return files;
}
const relays = parseRelays(process.env.SEALBIN_RELAYS);

/**
 * `virtual:sealbin/kdf-worker`: the URL of the key-derivation worker. The build emits the worker
 * as one more chunk of the app's own graph (not a separate worker bundle, as `new Worker(new URL())`
 * would give), so it imports the very pqbox chunk the page uses: one copy of the WebAssembly per
 * install. `preserveSignature: "strict"` keeps shared code out of the worker's chunk, so the page
 * never imports it. The dev server serves the module as is.
 */
const KDF_WORKER_ID = "virtual:sealbin/kdf-worker";
const kdfWorker = (): Plugin => {
  let command: "build" | "serve" = "serve";
  let base = "/";
  return {
    name: "sealbin-kdf-worker",
    configResolved(config) {
      command = config.command;
      base = config.base;
    },
    resolveId: (id) => (id === KDF_WORKER_ID ? `\0${KDF_WORKER_ID}` : undefined),
    load(id) {
      if (id !== `\0${KDF_WORKER_ID}`) return;
      if (command === "serve") return `export default ${JSON.stringify(base + KDF_WORKER_SRC)};`;
      const ref = this.emitFile({
        type: "chunk",
        id: fileURLToPath(new URL(KDF_WORKER_SRC, import.meta.url)),
        name: "kdf-worker",
        preserveSignature: "strict",
      });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
};

/** Build only: the dev server keeps working (HMR needs inline scripts and its own websocket). */
const securityHeaders = (): Plugin => ({
  name: "sealbin-security-metas",
  apply: "build",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => html.replace(/<head>/, `<head>\n    ${securityMetas(relays)}`),
  },
});

export default defineConfig({
  base: BASE,
  // CodeMirror compares facets and highlighters by identity: with two copies of a package in the
  // tree, the editor's extensions register on the wrong one and the code loses its colours.
  resolve: {
    dedupe: [
      "@codemirror/language",
      "@codemirror/state",
      "@codemirror/view",
      "@lezer/common",
      "@lezer/highlight",
    ],
  },
  build: {
    manifest: true,
    // Fonts stay files: CSP `font-src 'self'` blocks data: URIs.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  plugins: [
    preact(),
    securityHeaders(),
    kdfWorker(),
    VitePWA({
      registerType: "autoUpdate",
      // Registered by src/ui/lib/sw.ts, which handles Firefox aborting it on reload.
      injectRegister: false,
      manifest: {
        name: "sealbin",
        short_name: "sealbin",
        description: "Encrypted pastebin that runs entirely in your browser.",
        start_url: BASE,
        scope: BASE,
        display: "standalone",
        background_color: "#fdfcfa",
        theme_color: "#b5482b",
        icons: [
          { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "icon-maskable.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ],
      },
      workbox: {
        // A new deploy takes over at once: a waiting worker would keep serving the old index.html,
        // whose lazy chunks are gone from the server.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // App shell (html, css, fonts, icons, entry JS closure with CodeMirror) + link mode offline.
        globPatterns: ["**/*.{html,css,woff2,svg,webmanifest}", "**/*.js"],
        // Pages of their own, always from the network: move.html copies the data of the old
        // address, about/ explains the app to visitors and search engines.
        globIgnores: ["sw.js", "workbox-*.js", "move.html", "about/**"],
        manifestTransforms: [
          (entries) => {
            const shell = new Set([
              ...initialFiles("dist"),
              ...chunkClosure("dist", OFFLINE_LINK_MODE),
            ]);
            const manifest = entries.filter((e) => !e.url.endsWith(".js") || shell.has(e.url));
            return Promise.resolve({ manifest, warnings: [] });
          },
        ],
        navigateFallback: `${BASE}index.html`,
        navigateFallbackDenylist: [
          /^\/move\.html/,
          /^\/about(\/|$)/,
          /^\/(robots\.txt|sitemap\.xml|og\.png)$/,
        ],
        runtimeCaching: [
          {
            // Lazy chunks (Shiki grammars/themes, highlight.js, marked, nostr-tools, ...), same origin only.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/assets/"),
            handler: "CacheFirst",
            options: {
              cacheName: "sealbin-lazy-chunks",
              expiration: { maxEntries: 400 },
            },
          },
        ],
      },
    }),
  ],
  define: {
    "import.meta.env.SEALBIN_RELAYS": JSON.stringify(process.env.SEALBIN_RELAYS ?? ""),
  },
});
