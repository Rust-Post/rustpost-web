import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";
import { devCsp } from "./tools/csp-plugin.ts";

const NONCE_PLACEHOLDER = "__CSP_NONCE__";
/** The server serves the console under this path (docs/admin-api.md). */
const BASE = "/admin/";

export default defineConfig(({ mode, command }) => {
  const mock = mode === "mock" || process.env.VITE_MOCK === "1";
  if (mock && command === "build") {
    throw new Error("Mock mode is for the dev server only; it must never be built.");
  }
  const target = process.env.RUSTMAIL_DEV_SERVER ?? "https://localhost:8443";
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    secure: false, // the dev server uses a self-signed certificate
    configure: (server) => {
      // The server rejects a foreign Origin (csrf.bad_origin); present its own.
      server.on("proxyReq", (request) => {
        if (request.getHeader("origin")) request.setHeader("origin", new URL(target).origin);
      });
    },
  };

  return {
    base: BASE,
    define: {
      __RUSTMAIL_MOCK__: JSON.stringify(mock),
    },
    plugins: [
      babel({
        plugins: ["@lingui/babel-plugin-lingui-macro"],
        // Also packages/ui/src, whose components use the Lingui macros.
        include: /[\\/]src[\\/].*\.[jt]sx?$/,
      }),
      react(),
      lingui(),
      devCsp(NONCE_PLACEHOLDER, BASE),
    ],
    resolve: {
      // packages/ui is linked source: make sure it shares the app's React,
      // Emotion, MUI and Lingui instances (one context each).
      dedupe: ["react", "react-dom", "@emotion/react", "@mui/material", "@lingui/core", "@lingui/react"],
    },
    html: { cspNonce: NONCE_PLACEHOLDER },
    build: {
      outDir: "dist",
      assetsDir: "assets",
      assetsInlineLimit: 0,
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
    server: {
      port: 5175,
      proxy: mock ? undefined : { "/api": proxy },
    },
    preview: { port: 4175 },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
      css: false,
      testTimeout: 20_000,
      // Its ESM build uses extensionless imports that Node cannot resolve.
      server: { deps: { inline: ["@material/material-color-utilities"] } },
    },
  };
});
