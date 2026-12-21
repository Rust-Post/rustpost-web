import { describe, expect, it } from "vitest";
import { MockEngine, defaultDocument, validateDocument } from "./engine.ts";

const engine = () =>
  new MockEngine({
    now: () => Date.UTC(2026, 0, 1),
    domains: () => ["example.org"],
    hasAddress: () => true,
    thresholds: () => ({ junk: 5, reject: 15 }),
    senders: () => [],
    traceIds: () => [],
  });

async function rules(text: string): Promise<string[]> {
  const raw = `Subject: Verify\nContent-Type: text/html\n\n${text}`;
  const answer = await engine().handle({ serverAdmin: true, manages: () => true }, "POST", ["analyze"], { raw }, new URLSearchParams(), null);
  const body = (await answer.json()) as { engine: { signals: { rule: string }[] } };
  return body.engine.signals.map((signal) => signal.rule);
}

describe("the mock's link mismatch", () => {
  it.each(["https://www.paypal.com", "https://www.paypal.com/"])("is found when the link text reads %s", async (shown) => {
    expect(await rules(`<a href="https://paypa1-secure.example/x">${shown}</a> your password`)).toContain("URL_HREF_MISMATCH");
  });

  it("is not found when the text only starts like the address", async () => {
    expect(await rules(`<a href="https://paypa1-secure.example/x">https://www.paypal.com.evil.example</a>`)).not.toContain("URL_HREF_MISMATCH");
  });
});

describe("the mock's downloaded lists", () => {
  const withFeeds = (feeds: unknown) => ({ ...defaultDocument(), urls: { ...defaultDocument().urls, feeds } });
  const fields = (feeds: unknown) => validateDocument(withFeeds(feeds)).map((error) => `${error.field} ${error.code}`);
  const feed = { name: "Feed", url: "https://lists.example/a.txt", enabled: true, action: "junk", refreshMinutes: 60 };

  it("refuses lists that are not an array instead of throwing", () => {
    expect(fields(null)).toEqual(["urls.feeds value.invalid"]);
    expect(fields({})).toEqual(["urls.feeds value.invalid"]);
  });

  it("refuses a name, an action or an on switch of another type", () => {
    expect(fields([{ ...feed, name: 123 }])).toEqual(["urls.feeds[0].name value.invalid"]);
    expect(fields([{ ...feed, action: "weekly" }])).toEqual(["urls.feeds[0].action value.invalid"]);
    expect(fields([{ ...feed, enabled: "yes" }])).toEqual(["urls.feeds[0].enabled value.invalid"]);
    expect(fields(["https://lists.example/a.txt"])).toEqual(["urls.feeds[0] value.invalid"]);
  });

  it("gives a list's missing fields their defaults, as the server does", async () => {
    expect(fields([{ name: "Feed", url: "https://lists.example/a.txt" }])).toEqual([]);
    const mock = engine();
    const admin = { serverAdmin: true, manages: () => true };
    const shown = (await (await mock.handle(admin, "GET", ["settings"], {}, new URLSearchParams(), null)).json()) as { version: number };
    const settings = withFeeds([{ name: "Feed", url: "https://lists.example/a.txt" }]);
    const answer = await mock.handle(admin, "PUT", ["settings"], { settings, expectedVersion: shown.version }, new URLSearchParams(), null);
    expect(answer.status).toBe(200);
    expect(mock.document.urls.feeds).toEqual([{ name: "Feed", url: "https://lists.example/a.txt", enabled: true, action: "junk", refreshMinutes: 60 }]);
  });

  it("checks each field at its bounds as the server does", () => {
    const at = (patch: Record<string, unknown>) => fields([{ ...feed, ...patch }]);
    expect(at({ name: "  " })).toEqual(["urls.feeds[0].name value.invalid"]);
    expect(at({ name: "n".repeat(64) })).toEqual([]);
    expect(at({ name: "n".repeat(65) })).toEqual(["urls.feeds[0].name value.invalid"]);
    expect(at({ refreshMinutes: 15 })).toEqual([]);
    expect(at({ refreshMinutes: 1440 })).toEqual([]);
    expect(at({ refreshMinutes: 14 })).toEqual(["urls.feeds[0].refreshMinutes value.range"]);
    expect(at({ refreshMinutes: 1441 })).toEqual(["urls.feeds[0].refreshMinutes value.range"]);
    expect(at({ url: "https://user:pw@lists.example/a.txt" })).toEqual(["urls.feeds[0].url feed.url_invalid"]);
    expect(at({ url: "http://lists.example/a.txt" })).toEqual(["urls.feeds[0].url feed.url_invalid"]);
    // 2048 bytes, not characters.
    const base = "https://lists.example/";
    expect(at({ url: base + "a".repeat(2048 - base.length) })).toEqual([]);
    expect(at({ url: base + "\u00e9".repeat(1100) })).toEqual(["urls.feeds[0].url feed.url_invalid"]);
    expect(at({ extra: 1 })).toEqual(["urls.feeds[0] field.unknown"]);
  });

  it("refuses duplicate addresses as the server compares them, and more than ten lists", () => {
    expect(fields([feed, { ...feed, name: "Again", url: "HTTPS://LISTS.example/a.txt" }])).toEqual(["urls.feeds[1].url feed.duplicate"]);
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...feed, url: `https://lists.example/${index}.txt` }));
    expect(fields(many(10))).toEqual([]);
    expect(fields(many(11))).toEqual(["urls.feeds list.too_long"]);
  });

  it("accepts the analyzer's own controls", () => {
    expect(validateDocument({ ...defaultDocument(), analyzers: { "url-feeds": { enabled: false, multiplier: 2 } } })).toEqual([]);
  });
});
