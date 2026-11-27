import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ServerResponse } from "node:http";
import type { Plugin } from "vite";

/** The policy the RustPost server sends with `index.html` (docs/web-api.md). */
export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function newNonce(): string {
  return randomBytes(16).toString("base64");
}

function sendHtml(res: ServerResponse, html: string, placeholder: string) {
  const nonce = newNonce();
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", contentSecurityPolicy(nonce));
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(html.replaceAll(placeholder, nonce));
}

/**
 * Serves `index.html` the way the server does for `/admin/*`: a fresh nonce
 * per response, substituted for the placeholder, and the same
 * Content-Security-Policy. Paths outside the base redirect to it.
 */
export function devCsp(placeholder: string, base: string): Plugin {
  const isPage = (method: string | undefined, pathname: string) =>
    method === "GET" && !path.extname(pathname) && !pathname.startsWith("/@") && !/^\/api\b/.test(pathname);

  return {
    name: "rustpost:dev-csp",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.originalUrl ?? req.url ?? "/", "http://localhost");
        const accepts = req.headers.accept?.includes("text/html") ?? false;
        if (!isPage(req.method, url.pathname) || !accepts) {
          next();
          return;
        }
        if (!url.pathname.startsWith(base) && url.pathname + "/" !== base) {
          res.statusCode = 302;
          res.setHeader("Location", base);
          res.end();
          return;
        }
        readFile(path.join(server.config.root, "index.html"), "utf8")
          .then((source) => server.transformIndexHtml(url.pathname, source, req.originalUrl))
          .then((html) => sendHtml(res, html, placeholder))
          .catch(next);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.originalUrl ?? req.url ?? "/", "http://localhost");
        if (!isPage(req.method, url.pathname)) {
          next();
          return;
        }
        readFile(path.join(server.config.root, server.config.build.outDir, "index.html"), "utf8")
          .then((html) => sendHtml(res, html, placeholder))
          .catch(next);
      });
    },
  };
}
