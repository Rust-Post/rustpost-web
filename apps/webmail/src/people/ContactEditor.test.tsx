import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { ContactEditor } from "./ContactEditor.tsx";
import { emptyDraft, type ContactDraft } from "./requests.ts";

it("keeps a label that holds a comma (made by another client) when another label is removed", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<(draft: ContactDraft) => void>();
  render(
    <LocaleProvider>
      <ThemeRoot>
        <ContactEditor title="Edit contact" initial={{ ...emptyDraft(), given: "Zoe", displayName: "Zoe", labels: ["Friends, family", "Work"] }} books={null} busy={false} error={null} onSave={onSave} onCancel={() => {}} />
      </ThemeRoot>
    </LocaleProvider>,
  );
  const editor = await screen.findByRole("dialog", { name: "Edit contact" });
  const work = within(editor).getByRole("button", { name: "Work" });
  await user.click(within(work).getByTestId("CancelIcon"));
  await user.click(within(editor).getByRole("button", { name: "Save" }));
  expect(onSave.mock.calls[0]![0].labels).toEqual(["Friends, family"]);
});
