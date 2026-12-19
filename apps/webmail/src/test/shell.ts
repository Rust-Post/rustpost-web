import { screen, within } from "@testing-library/react";

/*
 * The regions of the app's frame, to look up the frame's own controls in.
 *
 * A role query over the whole page works out whether every candidate is
 * hidden and what its accessible name is. In the mail view that means every
 * row of the message list, and jsdom resolves the styles of each one and of its
 * ancestors: about half a second on a developer machine, and several seconds
 * on a CI runner, for each query. The same query inside the region that holds
 * the control takes a few milliseconds.
 *
 * Each helper looks the region up again when called, so a frame built anew
 * (after a change of account, for example) is found too. Inside `waitFor`,
 * call it in the callback, not before.
 *
 * `hidden` also finds the region while a modal dialog hides it from the
 * accessibility tree; pass `hidden` to the query inside it as well.
 */

type Options = { hidden?: boolean };

/** The header: search, keyboard shortcuts, Settings and the account menu. */
export const header = ({ hidden = false }: Options = {}) => within(screen.getByRole("banner", { hidden }));

/** The rail of apps: Mail, Calendar, People and Admin. */
export const apps = ({ hidden = false, name = "Apps" }: Options & { name?: string } = {}) =>
  within(screen.getByRole("navigation", { name, hidden }));

/** The folder pane: New message, New folder and the folders. */
export const folders = ({ hidden = false, name = "Folders" }: Options & { name?: string } = {}) =>
  within(screen.getByRole("navigation", { name, hidden }));
