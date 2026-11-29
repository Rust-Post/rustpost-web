import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";
import { devCsp } from "./tools/csp-plugin.ts";
import { mockDownloads } from "./tools/mock-downloads.ts";
import { thirdPartyNotices } from "./tools/third-party-notices.ts";

const NONCE_PLACEHOLDER = "__CSP_NONCE__";

export default defineConfig(({ mode, command }) => {
  const mock = mode === "mock" || process.env.VITE_MOCK === "1";
  if (mock && command === "build") {
    throw new Error("Mock mode is for the dev server only; it must never be built.");
  }
  const notices = thirdPartyNotices();
  const target = process.env.RUSTPOST_DEV_SERVER ?? "https://localhost:8443";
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
    base: "/",
    define: {
      __RUSTPOST_MOCK__: JSON.stringify(mock),
    },
    plugins: [
      babel({
        plugins: ["@lingui/babel-plugin-lingui-macro"],
        include: /[\\/]src[\\/].*\.[jt]sx?$/,
      }),
      react(),
      lingui(),
      devCsp(NONCE_PLACEHOLDER),
      ...(mock ? [mockDownloads()] : []),
      notices.collect(),
      notices.emit(),
    ],
    resolve: {
      // The brand comes from packages/ui, linked source: make sure it shares
      // the app's React, Emotion and MUI instances (one context each).
      dedupe: ["react", "react-dom", "@emotion/react", "@mui/material"],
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
      port: 5173,
      proxy: mock ? undefined : { "/api": proxy, "/jmap": proxy, "/.well-known": proxy },
    },
    worker: {
      // The crypto Worker splits OpenPGP.js's lazy chunks (Argon2), which needs ES module workers.
      format: "es",
      plugins: () => [notices.collect()],
    },
    test: {
      environment: "jsdom",
      // OpenPGP.js's lightweight build is browser-only; Node gets the full build of the same version.
      alias: { "openpgp/lightweight": "openpgp" },
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
      css: false,
      // Full user flows (compose, send, organize, calendar) take 5-20 s on shared CI
      // runners; waitFor already allows 10 s, so the test limit must be above it.
      testTimeout: 60_000,
      // Its ESM build uses extensionless imports that Node cannot resolve.
      server: { deps: { inline: ["@material/material-color-utilities"] } },
    },
  };
});
