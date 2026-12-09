import { render } from "@testing-library/react";
import { StrictMode } from "react";
import { VirtuosoMockContext } from "react-virtuoso";
import { vi } from "vitest";
import { App } from "../App.tsx";
import { MockServer, type MockServerOptions } from "../mock/server.ts";
import { resetVacationStores } from "../settings/out-of-office/vacation.ts";
import { resetScriptsStores } from "../settings/rules/store.ts";
import { resetJmapSession } from "../settings/session.ts";
import { reloadSettings } from "../settings/store.ts";

/** Renders the whole app against the in-process mock server; `strict` in React's strict mode, as main.tsx does. */
export function renderApp({
  signedIn = false,
  locale,
  strict = false,
  server: serverOptions = {},
}: { signedIn?: boolean; locale?: string; strict?: boolean; server?: MockServerOptions } = {}) {
  const storage = new Map<string, string>();
  if (signedIn) storage.set("rustpost.mock.signedIn", "1");
  const server = new MockServer({
    serveSampleBlobs: true,
    ...serverOptions,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => void storage.set(key, value),
      removeItem: (key) => void storage.delete(key),
    },
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return (await server.handle(url, init)) ?? new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  reloadSettings();
  resetJmapSession();
  resetScriptsStores();
  resetVacationStores();
  const app = (
    <VirtuosoMockContext.Provider value={{ viewportHeight: 3000, itemHeight: 86 }}>
      <App locale={locale} />
    </VirtuosoMockContext.Provider>
  );
  const view = render(strict ? <StrictMode>{app}</StrictMode> : app);
  return { ...view, server, fetchMock };
}

/** The JMAP method calls the app sent, in order (for request-shape assertions). */
export function jmapCalls(server: MockServer): [string, Record<string, unknown>, string][] {
  return server.requests.flatMap((request) => request.methodCalls);
}
