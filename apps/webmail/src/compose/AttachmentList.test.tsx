import { act, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { AttachmentList } from "./AttachmentList.tsx";
import type { DraftAttachment, Measure } from "./draft.ts";

const part = (name: string, size: number, extra: Partial<DraftAttachment> = {}): DraftAttachment => ({ key: name, name, type: "application/pdf", size, status: "ready", loaded: size, inline: false, ...extra });

/** What the controller tells when both limits are 50 MB, as in these tests. */
const measureOf = (total: number, waiting = 0, sealed: { encrypt: boolean } | null = null): Measure => ({
  total,
  limit: 50_000_000,
  of: sealed ? (sealed.encrypt ? "encrypted" : "signed") : "message",
  over: total > 50_000_000 || waiting > 0,
});

async function renderList(attachments: DraftAttachment[], totalBytes: number, waiting = 0, onRetry: (key: string) => void = () => {}, sealed: { encrypt: boolean } | null = null) {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList attachments={attachments} maxBytes={50_000_000} measure={measureOf(totalBytes, waiting, sealed)} maxTotalBytes={50_000_000} waiting={waiting} onRemove={() => {}} onRetry={onRetry} />
      </ThemeRoot>
    </LocaleProvider>,
  );
  // The catalog loads first.
  await screen.findByRole("status");
  return screen.queryByRole("list", { name: "Attachments" });
}

it("says the parts are over the limit even with one file listed (an image brought back into the body)", async () => {
  // 45 MB listed, and a 10 MB image in the body that is not.
  const list = await renderList([part("plan.pdf", 45_000_000)], 55_000_000);
  expect(list).toHaveAccessibleDescription("52 MB of 48 MB per message");
});

it("says nothing of the limit for one file under it", async () => {
  const list = await renderList([part("plan.pdf", 1_000_000)], 1_000_000);
  expect(list).toHaveAccessibleDescription("");
  // The live region is there from the start, empty, so its first change is heard.
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("says the parts are over the limit when only images in the body are, with nothing listed", async () => {
  // Two ready images in the body are not listed.
  const image = (name: string) => part(name, 30_000_000, { inline: true, cid: `${name}@rustpost` });
  const list = await renderList([image("a"), image("b")], 60_000_000);
  expect(list).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("57 MB of 48 MB per message");
});

it("has its live region before the first file, so the first change is heard", async () => {
  await renderList([], 0);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

it("says how many files wait, as the composer counts them", async () => {
  const list = await renderList([part("a.pdf", 30_000_000), part("b.pdf", 30_000_000, { status: "error", error: "overTotal" })], 30_000_000, 1);
  expect(list).toHaveAccessibleDescription("29 MB of 48 MB per message · 1 file waits for room: remove another one");
});

it("says which uploads wait their turn, without a progress bar", async () => {
  const list = await renderList([part("a.pdf", 10, { status: "uploading", loaded: 5 }), part("b.pdf", 10, { status: "uploading", loaded: 0, queued: true })], 20);
  const items = within(list!).getAllByRole("listitem");
  expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(["a.pdf, Uploading, 50%", "b.pdf, Waiting to upload"]);
  expect(items[1]!.querySelector(".MuiLinearProgress-root")).toBeNull();
});

it("offers to try again a failed upload whose bytes are kept, and only that one", async () => {
  const onRetry = vi.fn();
  const list = await renderList([part("kept.pdf", 10, { status: "error", error: "failed", retry: true }), part("gone.pdf", 10, { status: "error", error: "failed" })], 0, 0, onRetry);
  expect(within(list!).queryByRole("button", { name: "Try gone.pdf again" })).toBeNull();
  await userEvent.setup().click(within(list!).getByRole("button", { name: "Try kept.pdf again" }));
  expect(onRetry).toHaveBeenCalledWith("kept.pdf");
  // The button goes once the part is tried again: the focus stays on the file.
  expect(within(list!).getByRole("button", { name: "Remove kept.pdf" })).toHaveFocus();
});

it("keeps the focus in the list when the part tried again leaves it (an image that comes in at once)", async () => {
  function Live() {
    const [parts, setParts] = useState([part("pic.png", 10, { type: "image/png", inline: true, cid: "pic@rustpost", status: "error", error: "failed", retry: true })]);
    return (
      <AttachmentList attachments={parts} maxBytes={50_000_000} measure={measureOf(0)} maxTotalBytes={50_000_000} waiting={0} onRemove={() => {}} onRetry={() => setParts([{ ...parts[0]!, status: "ready", error: undefined, retry: undefined }])} />
    );
  }
  render(
    <LocaleProvider>
      <ThemeRoot>
        <Live />
      </ThemeRoot>
    </LocaleProvider>,
  );
  await userEvent.setup().click(await screen.findByRole("button", { name: "Try pic.png again" }));
  expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it("says about how large the encrypted message is, even with one file", async () => {
  const list = await renderList([part("plan.pdf", 20_000_000)], 39_000_000, 0, () => {}, { encrypt: true });
  expect(list).toHaveAccessibleDescription("About 37 MB of 48 MB once encrypted");
});

it("says which limit a waiting file waits for (second review of #27)", async () => {
  const list = await renderList(
    [part("plan.pdf", 20_000_000), part("more.pdf", 6_000_000, { status: "error", error: "overTotal", waitsFor: "message", loaded: 0 }), part("scan.pdf", 6_000_000, { status: "error", error: "overTotal", waitsFor: "upload", loaded: 0 })],
    39_000_000,
    2,
    () => {},
    { encrypt: true },
  );
  expect(within(list!).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual([
    "plan.pdf, 19 MB",
    "more.pdf, Waiting: the message would pass 48 MB",
    "scan.pdf, Waiting: encrypted, the message would pass 48 MB",
  ]);
});

it("tells the size as the controller measures it, against the limit it names (third review of #27)", async () => {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList
          attachments={[part("a.bin", 6_000_000), part("b.bin", 6_000_000, { status: "error", error: "overTotal", waitsFor: "message", loaded: 0 }), part("i.png", 3_000_000, { status: "error", error: "overTotal", waitsFor: "body", inline: true, loaded: 0 })]}
          maxBytes={50_000_000}
          measure={{ total: 6_000_000, limit: 10_000_000, of: "message", over: true }}
          maxTotalBytes={10_000_000}
          waiting={1}
          onRemove={() => {}}
          onRetry={() => {}}
        />
      </ThemeRoot>
    </LocaleProvider>,
  );
  const list = await screen.findByRole("list", { name: "Attachments" });
  expect(list).toHaveAccessibleDescription("5.7 MB of 9.5 MB per message · 1 file waits for room: remove another one");
  expect(within(list).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual(["a.bin, 5.7 MB", "b.bin, Waiting: the message would pass 9.5 MB", "i.png, Waiting: not in the message"]);
});

it("tells an encrypted message against the limit the controller names, not the limit of the message (third review of #27)", async () => {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList attachments={[part("plan.pdf", 20_000_000)]} maxBytes={50_000_000} measure={{ total: 39_000_000, limit: 50_000_000, of: "encrypted", over: false }} maxTotalBytes={100_000_000} waiting={0} onRemove={() => {}} onRetry={() => {}} />
      </ThemeRoot>
    </LocaleProvider>,
  );
  expect(await screen.findByRole("list", { name: "Attachments" })).toHaveAccessibleDescription("About 37 MB of 48 MB once encrypted");
});

it("says it of a signed message too", async () => {
  const list = await renderList([part("plan.pdf", 20_000_000)], 27_000_000, 0, () => {}, { encrypt: false });
  expect(list).toHaveAccessibleDescription("About 26 MB of 48 MB once signed");
});

describe("an image tried again that comes in later (second review of #32)", () => {
  /** A failed image whose new try ends when the test says, with a field outside the list to move the focus to. */
  async function later() {
    let arrive: () => void = () => {};
    function Live() {
      const [parts, setParts] = useState([part("pic.png", 10, { type: "image/png", inline: true, cid: "pic@rustpost", status: "error", error: "failed", retry: true }), part("doc.pdf", 10)]);
      arrive = () => setParts((now) => [{ ...now[0]!, status: "ready", error: undefined }, ...now.slice(1)]);
      return (
        <>
          <input aria-label="Subject" />
          <AttachmentList attachments={parts} maxBytes={50_000_000} measure={measureOf(0)} maxTotalBytes={50_000_000} waiting={0} onRemove={() => {}} onRetry={() => setParts((now) => [{ ...now[0]!, status: "uploading", error: undefined, retry: undefined }, ...now.slice(1)])} />
        </>
      );
    }
    render(
      <LocaleProvider>
        <ThemeRoot>
          <Live />
        </ThemeRoot>
      </LocaleProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Try pic.png again" }));
    expect(screen.getByRole("button", { name: "Remove pic.png" })).toHaveFocus();
    // Its upload ends after anything the click left to do.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { user, arrive: () => act(() => arrive()) };
  }

  it("keeps the focus in the list when its row leaves it", async () => {
    const { arrive } = await later();
    arrive();
    expect(screen.queryByRole("listitem", { name: /^pic\.png/ })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("leaves the focus on another file of the list the person moved to", async () => {
    const { arrive } = await later();
    act(() => screen.getByRole("button", { name: "Remove doc.pdf" }).focus());
    arrive();
    expect(screen.getByRole("button", { name: "Remove doc.pdf" })).toHaveFocus();
  });

  it("keeps the focus in the list also when the browser blurs the row as it goes, as Chrome does", async () => {
    const { arrive } = await later();
    const removeChild = Node.prototype.removeChild;
    const spy = vi.spyOn(Node.prototype, "removeChild").mockImplementation(function (this: Node, child) {
      const active = document.activeElement;
      if (active && child.contains(active)) active.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      return removeChild.call(this, child) as never;
    });
    try {
      arrive();
    } finally {
      spy.mockRestore();
    }
    expect(screen.queryByRole("listitem", { name: /^pic\.png/ })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("leaves the focus where the person took it meanwhile", async () => {
    const { user, arrive } = await later();
    await user.click(screen.getByRole("textbox", { name: "Subject" }));
    arrive();
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveFocus();
  });

  it("leaves the focus where the person took it as the image comes in", async () => {
    const { arrive } = await later();
    act(() => screen.getByRole("textbox", { name: "Subject" }).focus());
    arrive();
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveFocus();
  });

  it("leaves the focus out of the list when the person clicked where nothing takes it", async () => {
    const { user, arrive } = await later();
    await user.click(document.body);
    expect(document.activeElement).toBe(document.body);
    arrive();
    expect(document.activeElement).toBe(document.body);
  });
});

it("says a file within the announced limit that the server refused is too large for the server, not over the limit (review of #32)", async () => {
  const list = await renderList([part("scan.pdf", 30_000_000, { status: "error", error: "tooLarge", loaded: 0 }), part("video.mp4", 60_000_000, { status: "error", error: "tooLarge", loaded: 0 })], 0);
  expect(within(list!).getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual(["scan.pdf, Too large for the server", "video.mp4, Larger than the 48 MB limit"]);
});
