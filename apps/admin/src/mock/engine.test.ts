import { describe, expect, it } from "vitest";
import { MockEngine } from "./engine.ts";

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
