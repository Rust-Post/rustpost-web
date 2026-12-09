import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { vi } from "vitest";
import { App } from "../App.tsx";
import { MockAdminServer } from "../mock/server.ts";
import { resetRouter } from "../router.tsx";
import { reloadSettings } from "../settings.ts";

export interface RenderOptions {
  /** Start with a session for this account (any mock account). */
  signedInAs?: string;
  locale?: string;
  /** App path to open, e.g. `/users`. */
  path?: string;
  /** Answer some requests differently (return null to let the mock answer). */
  intercept?: (url: string, init: RequestInit) => Response | null;
  /** Render in React's StrictMode, as the real build does (`main.tsx`). */
  strict?: boolean;
}

/** Renders the whole console against the in-process mock server. */
export function renderApp({ signedInAs, locale, path = "/", intercept, strict = false }: RenderOptions = {}) {
  const server = new MockAdminServer();
  if (signedInAs) server.signInAs(signedInAs);
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const replaced = intercept?.(url, init);
    if (replaced) return replaced;
    return (await server.handle(url, init)) ?? new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  reloadSettings();
  // Vitest serves from "/", the real build from "/admin/"; follow BASE_URL.
  window.history.replaceState(null, "", `${import.meta.env.BASE_URL.replace(/\/$/, "")}${path}`);
  resetRouter();
  const user = userEvent.setup();
  const app = <App locale={locale} />;
  const view = render(strict ? <StrictMode>{app}</StrictMode> : app);
  /** Requests sent so far, as `METHOD path?query`. */
  const requests = () =>
    fetchMock.mock.calls.map(([input, init]) => {
      const url = new URL(String(input), "http://x");
      return `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}${url.search}`;
    });
  return { ...view, server, fetchMock, user, requests };
}

/** Signs in through the login form. */
export async function signIn(user: ReturnType<typeof userEvent.setup>, username: string, password: string) {
  await user.type(await screen.findByLabelText("Username"), username);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

/** The body rows of a table, without the header and loading placeholders. */
export function bodyRows(tableName: string) {
  const table = screen.getByRole("table", { name: tableName });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .filter((row) => !row.querySelector(".MuiSkeleton-root"));
}

export function problem(status: number, code: string, extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ type: "about:blank", title: code, status, code, ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}
