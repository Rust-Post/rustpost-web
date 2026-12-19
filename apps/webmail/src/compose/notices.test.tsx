import { useLingui } from "@lingui/react";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { tooLargeNotice } from "./notices.ts";

function Notice({ passes }: { passes: "message" | "upload" | null }) {
  const { i18n } = useLingui();
  return <p>{i18n._(tooLargeNotice(passes, { message: "9.5 MB", upload: "48 MB" }))}</p>;
}

it("names the limit the controller says holds the message back (third review of #27)", async () => {
  render(
    <LocaleProvider>
      <Notice passes="upload" />
      <Notice passes="message" />
    </LocaleProvider>,
  );
  expect(await screen.findByText("Signed or encrypted, the message would be larger than 48 MB. Remove some attachments or images.")).toBeInTheDocument();
  expect(screen.getByText("Some attachments or images do not fit in the 9.5 MB limit per message. Remove some of them.")).toBeInTheDocument();
});
