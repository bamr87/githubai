// githubai's web UI, built twice from one source:
//   vite build                  dist/web/      the tab `githubai serve` serves at / (base "/", hashed assets)
//   vite build --mode webview   dist/webview/  the VS Code panel's bundle: base "./", one script and one stylesheet
//                                              under fixed names (webview.js, webview.css) the extension loads
// Both copy the repository's public/ (the feedback widget) beside the page. `npm run dev` serves on :5173 and
// proxies /api and /health to a core on :4400 (GITHUBAI_CORE_URL to change it). Base-path discipline from the hub's
// tools/console/web/vite.config.ts: every in-app link goes through the router, every file URL through BASE_URL.
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const CORE = process.env.GITHUBAI_CORE_URL ?? "http://127.0.0.1:4400";
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => {
  const webview = mode === "webview";
  return {
    base: webview ? "./" : "/",
    publicDir: here("../../public"),
    plugins: [react(), tailwindcss()],
    build: {
      outDir: webview ? "dist/webview" : "dist/web",
      emptyOutDir: true,
      // Every asset is a file under the page's own origin: no data: URL for the CSP to allow.
      assetsInlineLimit: 0,
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
      rolldownOptions: {
        input: here(webview ? "./webview.html" : "./index.html"),
        ...(webview
          ? {
              output: {
                codeSplitting: false,
                entryFileNames: "webview.js",
                assetFileNames: (asset: { names?: string[] }) =>
                  asset.names?.some((n) => n.endsWith(".css")) ? "webview.css" : "assets/[name]-[hash][extname]",
              },
            }
          : {}),
      },
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: {
        // Dev only: the core's Host and Origin guards see the core's own origin, as a tab it served would send.
        "/api": {
          target: CORE,
          changeOrigin: true,
          configure: (proxy) => proxy.on("proxyReq", (req) => req.setHeader("origin", CORE)),
        },
        "/health": { target: CORE, changeOrigin: true },
      },
    },
  };
});
