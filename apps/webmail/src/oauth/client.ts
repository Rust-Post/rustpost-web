import type { OAuthClientKind } from "@rustpost/jmap-client";

/**
 * The host that publishes a client, when the server verified it: the id of a
 * `metadata` client is the https address of the document its name came from
 * (docs/mcp.md 4.2). The host is the fact; the name in the document is a
 * claim. Null for a registered client, and for an id that is not plainly an
 * https address, which is then no better than a registered one.
 */
export function publisherHost(client: { kind: OAuthClientKind; id?: unknown }): string | null {
  if (client.kind !== "metadata" || typeof client.id !== "string") return null;
  try {
    const url = new URL(client.id);
    return url.protocol === "https:" && url.host && !url.username && !url.password ? url.host : null;
  } catch {
    return null;
  }
}
