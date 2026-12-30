import { useCallback, useSyncExternalStore, type MouseEvent } from "react";

/**
 * A tiny history router for the console's handful of pages. Paths are
 * relative to the app base (`/admin/`), so `/users/42` is `/admin/users/42`.
 */
export type Route =
  | { page: "overview" }
  | { page: "domains" }
  | { page: "domain"; name: string }
  | { page: "users"; domain?: string }
  | { page: "user"; id: string }
  | { page: "aliases"; domain?: string }
  | { page: "antispam"; section?: AntispamSection }
  /** Messages the content filter holds (docs/spam-engine.md 6). */
  | { page: "quarantine"; domain?: string }
  /** Server defaults of users' mail filters (docs/sieve.md 6.2). */
  | { page: "mail-filters" }
  /** `search` is the query string of the tracking search, without `?` (tracking/query.ts). */
  | { page: "tracking"; search?: string }
  | { page: "logs" }
  /** The server's TLS certificate (server docs/acme.md, section 11). */
  | { page: "certificates" }
  /** The name, colours and logos of the web apps (server docs/branding.md). */
  | { page: "branding" }
  | { page: "settings" }
  | { page: "not-found" };

/** The parts of the Antispam area after "General", each with its own path. */
export const ANTISPAM_SECTIONS = [
  "blocklists",
  "senders",
  "content",
  "rules",
  "links",
  "classifiers",
  "training",
  "reputation",
  "rspamd",
  "classify",
  "stats",
  "test",
  "backup",
] as const;
export type AntispamSection = (typeof ANTISPAM_SECTIONS)[number];

function isAntispamSection(value: string): value is AntispamSection {
  return (ANTISPAM_SECTIONS as readonly string[]).includes(value);
}

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/** The app-relative path of the current location. */
function currentPath(): string {
  const path = window.location.pathname;
  if (BASE && (path === BASE || path.startsWith(`${BASE}/`))) return path.slice(BASE.length) || "/";
  return path;
}

/** The first-run setup wizard lives at `/admin/setup`, outside the signed-in console. */
export function isSetupPath(): boolean {
  return typeof window !== "undefined" && currentPath().replace(/\/+$/, "") === "/setup";
}

export function parseRoute(location: string): Route {
  const [path = "/", search = ""] = location.split("?");
  const domain = new URLSearchParams(search).get("domain") || undefined;
  const parts = path.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const [first, second, ...rest] = parts;
  if (rest.length > 0) return { page: "not-found" };
  if (!first) return { page: "overview" };
  if (first === "domains") return second ? { page: "domain", name: second } : { page: "domains" };
  if (first === "users") return second ? { page: "user", id: second } : { page: "users", domain };
  if (first === "aliases" && !second) return { page: "aliases", domain };
  if (first === "antispam") {
    if (!second) return { page: "antispam" };
    return isAntispamSection(second) ? { page: "antispam", section: second } : { page: "not-found" };
  }
  if (first === "quarantine" && !second) return { page: "quarantine", domain };
  if (first === "mail-filters" && !second) return { page: "mail-filters" };
  if (first === "tracking" && !second) return { page: "tracking", search: search || undefined };
  if (first === "logs" && !second) return { page: "logs" };
  if (first === "certificates" && !second) return { page: "certificates" };
  if (first === "branding" && !second) return { page: "branding" };
  if (first === "settings" && !second) return { page: "settings" };
  return { page: "not-found" };
}

export function pathFor(route: Route): string {
  switch (route.page) {
    case "overview":
      return "/";
    case "domain":
      return `/domains/${encodeURIComponent(route.name)}`;
    case "user":
      return `/users/${encodeURIComponent(route.id)}`;
    case "not-found":
      return "/";
    case "antispam":
      return route.section ? `/antispam/${route.section}` : "/antispam";
    case "users":
    case "aliases":
    case "quarantine":
      return route.domain ? `/${route.page}?domain=${encodeURIComponent(route.domain)}` : `/${route.page}`;
    case "tracking":
      return route.search ? `/tracking?${route.search}` : "/tracking";
    default:
      return `/${route.page}`;
  }
}

/** The full URL path (with the base) for a link's `href`. */
export function href(route: Route): string {
  return `${BASE}${pathFor(route)}`;
}

const listeners = new Set<() => void>();
let snapshot = typeof window === "undefined" ? "/" : currentPath() + window.location.search;

function refresh() {
  const next = currentPath() + window.location.search;
  if (next !== snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener("popstate", refresh);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", refresh);
  };
}

export function navigate(route: Route, { replace = false } = {}): void {
  const url = href(route);
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
  refresh();
  window.scrollTo?.({ top: 0 });
}

/** Re-reads the location; tests use it after changing `history` directly. */
export function resetRouter(): void {
  refresh();
}

export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  return parseRoute(path);
}

/** Props for an `<a>` (or MUI `component="a"`) that navigates in-app. */
export function useLinkProps(): (route: Route) => { href: string; onClick: (event: MouseEvent) => void } {
  return useCallback(
    (route: Route) => ({
      href: href(route),
      onClick: (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(route);
      },
    }),
    [],
  );
}
