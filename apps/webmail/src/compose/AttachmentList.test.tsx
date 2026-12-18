import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { AttachmentList } from "./AttachmentList.tsx";
import type { DraftAttachment } from "./draft.ts";

const part = (name: string, size: number, extra: Partial<DraftAttachment> = {}): DraftAttachment => ({ key: name, name, type: "application/pdf", size, status: "ready", loaded: size, inline: false, ...extra });

async function renderList(attachments: DraftAttachment[], totalBytes: number, waiting = 0) {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList attachments={attachments} maxBytes={50_000_000} totalBytes={totalBytes} maxTotalBytes={50_000_000} waiting={waiting} onRemove={() => {}} />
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
