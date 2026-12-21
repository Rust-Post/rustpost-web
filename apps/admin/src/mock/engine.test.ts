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

  it("gives a list's missing fields their defaults, as the server does", () => {
    expect(fields([{ name: "Feed", url: "https://lists.example/a.txt" }])).toEqual([]);
  });

  it("accepts the analyzer's own controls", () => {
    expect(validateDocument({ ...defaultDocument(), analyzers: { "url-feeds": { enabled: false, multiplier: 2 } } })).toEqual([]);
  });
});
