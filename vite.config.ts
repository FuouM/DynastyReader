import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import type { Plugin as PostCssPlugin } from "postcss";
import { soulwindow } from "soulwindow/vite";
import { SOULWINDOW_OPTIONS } from "./src/soulwindow-options";

const host = process.env.TAURI_DEV_HOST;

/**
 * Touch taps leave Chromium's emulated `:hover` on the tapped element until the
 * next tap elsewhere. `App.tsx` sets `<html data-input="touch">` while the last
 * pointer was a finger; this gates every `:hover` compound on that attribute.
 * `:where()` adds zero specificity, so the cascade is unchanged for mouse users.
 * Compounds on a pseudo-element (`::-webkit-scrollbar-thumb:hover`) are left as is:
 * Chromium rejects `:where()` after scrollbar pseudo-elements and would drop the rule.
 */
const TOUCH_HOVER_GUARD = ':where(:not([data-input="touch"] *))';
const touchSafeHover: PostCssPlugin = {
  postcssPlugin: "ds-touch-safe-hover",
  Rule(rule) {
    if (!rule.selector.includes(":hover") || rule.selector.includes(TOUCH_HOVER_GUARD)) return;
    rule.selector = rule.selector.replace(/:hover(?![\w-])/g, (match, offset: number, selector: string) => {
      const compoundStart = Math.max(...[" ", ">", "+", "~", ",", "("].map((c) => selector.lastIndexOf(c, offset)));
      return selector.slice(compoundStart + 1, offset).includes("::") ? match : `${match}${TOUCH_HOVER_GUARD}`;
    });
  },
};

export default defineConfig({
  clearScreen: false,
  css: {
    postcss: {
      plugins: [touchSafeHover],
    },
  },
  plugins: [
    solid(),
    // Pre-paint theme/accent script + theme-color meta; same options as src/stores/theme.ts.
    soulwindow(SOULWINDOW_OPTIONS),
    {
      name: "tauri-mock-bridge-injector",
      apply: "serve",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === "/mock-bridge.js" || req.url?.startsWith("/mock-bridge.js?")) {
            const bridgePath = path.resolve(__dirname, "tests/fixtures/mock-bridge.js");
            if (fs.existsSync(bridgePath)) {
              res.setHeader("Content-Type", "application/javascript");
              res.end(fs.readFileSync(bridgePath, "utf-8"));
              return;
            }
          }
          next();
        });
      },
      transformIndexHtml(html, ctx) {
        if (ctx.originalUrl?.includes("mock=1") || process.env.VITE_TEST_MOCK === "1") {
          // Vite appends ?t=<timestamp> to the entry after an HMR update; match it too.
          return html.replace(/<script type="module" src="\/src\/main\.tsx[^"]*"><\/script>/, (entry) => `<script src="/mock-bridge.js"></script>\n    ${entry}`);
        }
        return html;
      },
    },
  ],
  server: {
    host: host || "localhost",
    port: 1420,
    strictPort: true,
    proxy: {
      "/api-proxy/dynasty": {
        target: "https://dynasty-scans.com",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api-proxy\/dynasty/, ""),
        headers: {
          "User-Agent": "Mozilla/5.0 DynastyReader/1.0",
        },
      },
      "/api-proxy/mangadex": {
        target: "https://api.mangadex.org",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api-proxy\/mangadex/, ""),
        headers: {
          "User-Agent": "Mozilla/5.0 DynastyReader/1.0",
        },
      },
    },
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1420,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/.data/**", "**/.rust/**", "**/target/**"],
    },
  },
  build: {
    target: "es2020",
    outDir: "dist",
    sourcemap: false,
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        // Vite 8 (Rolldown) takes manualChunks as a function only.
        manualChunks(id: string) {
          if (/[\\/]node_modules[\\/](solid-js|@solidjs[\\/](web|signals))[\\/]/.test(id)) return "vendor";
          if (/[\\/]node_modules[\\/]@tauri-apps[\\/](api|plugin-dialog|plugin-log|plugin-window-state)[\\/]/.test(id)) return "tauri";
          return undefined;
        },

      },
    },
  },
});
