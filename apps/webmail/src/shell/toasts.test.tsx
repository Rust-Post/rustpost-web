import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { ToastProvider, useToast, type ShowToast } from "./toasts.tsx";

function renderToasts() {
  let show: ShowToast | null = null;
  function Grab() {
    show = useToast();
    return null;
  }
  render(
    <LocaleProvider>
      <ThemeRoot>
        <ToastProvider>
          <Grab />
        </ToastProvider>
      </ThemeRoot>
    </LocaleProvider>,
  );
  return async (message: string, options?: Parameters<ShowToast>[1]) => {
    // The catalog loads first.
    await vi.waitFor(() => expect(show).not.toBeNull());
    act(() => show!(message, options));
  };
}

it("shows a lasting toast again after a toast with an action, until it is dismissed", async () => {
  const show = renderToasts();
  await show("It is still in Drafts", { lasting: true });
  expect(await screen.findByText("It is still in Drafts")).toBeInTheDocument();
  await show("Moved", { action: { label: "Undo", onClick: () => {} } });
  expect(await screen.findByText("Moved")).toBeInTheDocument();
  act(() => screen.getByRole("button", { name: "Dismiss" }).click());
  expect(await screen.findByText("It is still in Drafts")).toBeInTheDocument();
  await show("Saved");
  await show("Archived", { action: { label: "Undo", onClick: () => {} } });
  act(() => screen.getByRole("button", { name: "Dismiss" }).click());
  expect(await screen.findByText("It is still in Drafts")).toBeInTheDocument();
  // It does not go away by itself.
  await new Promise((resolve) => setTimeout(resolve, 7000));
  expect(screen.getByText("It is still in Drafts")).toBeInTheDocument();
  // The others wait their turn.
  act(() => screen.getByRole("button", { name: "Dismiss" }).click());
  expect(await screen.findByText("Saved")).toBeInTheDocument();
}, 20_000);
