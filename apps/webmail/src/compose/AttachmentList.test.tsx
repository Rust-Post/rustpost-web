import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { AttachmentList } from "./AttachmentList.tsx";
import type { DraftAttachment } from "./draft.ts";

const part = (name: string, size: number, extra: Partial<DraftAttachment> = {}): DraftAttachment => ({ key: name, name, type: "application/pdf", size, status: "ready", loaded: size, inline: false, ...extra });

async function renderList(attachments: DraftAttachment[], totalBytes: number) {
  render(
    <LocaleProvider>
      <ThemeRoot>
        <AttachmentList attachments={attachments} maxBytes={50_000_000} totalBytes={totalBytes} maxTotalBytes={50_000_000} onRemove={() => {}} />
      </ThemeRoot>
    </LocaleProvider>,
  );
  // The catalog loads first.
  return screen.findByRole("list", { name: "Attachments" });
}

it("says the parts are over the limit even with one file listed (an image brought back into the body)", async () => {
  // 45 MB listed, and a 10 MB image in the body that is not.
  const list = await renderList([part("plan.pdf", 45_000_000)], 55_000_000);
  expect(list).toHaveAccessibleDescription("1 attachment, 52 MB of 48 MB");
});

it("says nothing of the limit for one file under it", async () => {
  const list = await renderList([part("plan.pdf", 1_000_000)], 1_000_000);
  expect(list).toHaveAccessibleDescription("");
  // The live region is there from the start, empty, so its first change is heard.
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});
