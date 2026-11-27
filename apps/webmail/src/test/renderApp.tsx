import { render } from "@testing-library/react";
import { VirtuosoMockContext } from "react-virtuoso";
import { vi } from "vitest";
import { App } from "../App.tsx";
import { MockServer } from "../mock/server.ts";
import { reloadSettings } from "../settings.ts";

/** Renders the whole app against the in-process mock server. */
export function renderApp({ signedIn = false, locale }: { signedIn?: boolean; locale?: string } = {}) {
  const storage = new Map<string, string>();
  if (signedIn) storage.set("rustmail.mock.signedIn", "1");
  const server = new MockServer({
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
  const view = render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 3000, itemHeight: 86 }}>
      <App locale={locale} />
    </VirtuosoMockContext.Provider>,
  );
  return { ...view, server, fetchMock };
}
