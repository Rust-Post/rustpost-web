import { JmapClient } from "@rustpost/jmap-client";
import { MockServer, type MockServerOptions } from "../mock/server.ts";

/** A signed-in mock server and a JMAP client that talks to it in-process. */
export function mockClient(options: MockServerOptions = {}) {
  const storage = new Map<string, string>([["rustpost.mock.signedIn", "1"]]);
  const server = new MockServer({
    serveSampleBlobs: true,
    ...options,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => void storage.set(key, value),
      removeItem: (key) => void storage.delete(key),
    },
  });
  const client = new JmapClient({
    fetch: async (url, init) => (await server.handle(url, init)) ?? new Response(null, { status: 404 }),
  });
  return { server, client };
}

export const MAILBOX = {
  inbox: "Mi1n8x",
  sent: "Ms3n7t",
  drafts: "Md2r4f",
  archive: "Ma9r1c",
  junk: "Mj6k2p",
  trash: "Mt5r3h",
  projects: "Mp0r7y",
  clients: "Mc1l3n",
  receipts: "Mr4c8t",
  notes: "Mn0t3s",
} as const;
