import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jmap } from "../api.ts";
import { resetJmapSession, useJmapSession } from "./session.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  jmap.forgetSession();
  resetJmapSession();
});

const session = (accountId: string) =>
  new Response(JSON.stringify({ accounts: { [accountId]: {} }, primaryAccounts: { "urn:ietf:params:jmap:mail": accountId } }), {
    headers: { "Content-Type": "application/json" },
  });

describe("the shared JMAP session", () => {
  it("does not keep a session that was on its way when it was reset, which may be the account's before", async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve))),
    );
    jmap.forgetSession();
    resetJmapSession();

    const first = renderHook(() => useJmapSession());
    await waitFor(() => expect(answers).toHaveLength(1));
    // Sign-out, or another account: what was asked for until now is forgotten.
    act(() => resetJmapSession());
    await act(async () => {
      answers[0]!(session("A1"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(first.result.current).toBeNull();
    first.unmount();

    // The next reader asks again and gets the session of whoever is signed in then.
    const second = renderHook(() => useJmapSession());
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]!(session("A2")));
    await waitFor(() => expect(second.result.current?.primaryAccounts["urn:ietf:params:jmap:mail"]).toBe("A2"));
  });
});
