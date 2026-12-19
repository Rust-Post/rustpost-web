import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_KEY_PASSPHRASE } from "../mock/crypto.ts";
import { MAILBOX } from "../test/mockClient.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { LocaleProvider } from "../i18n/i18n.tsx";
import { ThemeRoot } from "../theme/ThemeRoot.tsx";
import { SecurityBanner } from "./reading/SecurityBanner.tsx";
import type { BannerKind, BannerModel } from "./reading/banner.ts";
import { exportSecret, generateKey } from "./openpgp/index.ts";
import { folders, header } from "../test/shell.ts";

afterEach(() => vi.unstubAllGlobals());

const FAST = { passes: 1, parallelism: 1, memoryExponent: 10 };
const composer = () => document.querySelector<HTMLElement>("[data-composer]")!;
const editorOf = (root: HTMLElement) => (within(root).getByRole("textbox", { name: "Message body" }) as HTMLElement & { editor: Editor }).editor;
const banner = () => document.querySelector<HTMLElement>("[data-security-banner]");

async function openMessage(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  const list = await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(await within(list).findByRole("option", { name }));
}

async function openEncryptionPage(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("listbox", { name: /Messages in Inbox/ });
  await user.click(header().getByRole("button", { name: "Settings" }));
  await user.click(await within(await screen.findByRole("navigation", { name: "Settings sections" })).findByRole("button", { name: "Encryption" }));
  const page = await screen.findByRole("region", { name: "Encryption" });
  await within(page).findByRole("heading", { name: "My OpenPGP keys" }, { timeout: 20_000 });
  return page;
}

describe("every banner state (docs/crypto.md 7.3)", () => {
  const texts: [BannerKind, boolean, string, "status" | "alert"][] = [
    ["verified", true, "Encrypted · Signed by Ana García <ana@example.org>", "status"],
    ["verified", false, "Signed by Ana García <ana@example.org>", "status"],
    ["unverified", false, "Signed by ana@example.org · key not verified", "status"],
    ["encryptedUnsigned", true, "Encrypted · not signed: the sender is not proven", "status"],
    ["mismatch", false, "Signed by a different address: ana@example.org", "status"],
    ["unknownKey", false, "Signed with an unknown key", "status"],
    ["invalid", false, "The signature is not valid: this message may have been changed", "alert"],
    ["untrusted", false, "Signed with a certificate that is not trusted", "status"],
    ["revoked", false, "Signed with a key that was revoked", "status"],
    ["expired", false, "Signed with a key that had expired", "status"],
    ["tampered", false, "This message's protection was removed or changed in transit", "alert"],
    ["partial", false, "Only part of this message is protected", "status"],
    ["cannotDecrypt", true, "This message cannot be decrypted", "alert"],
    ["tooLarge", true, "Too large to decrypt in the browser (over 64 MB)", "status"],
  ];
  it.each(texts)("%s (encrypted: %s)", async (kind, encrypted, text, role) => {
    const tone = kind === "invalid" || kind === "tampered" || kind === "cannotDecrypt" ? "error" : "neutral";
    const model: BannerModel = { kind, tone, encrypted, signer: "Ana García", signerAddress: "ana@example.org" };
    render(
      <LocaleProvider locale="en">
        <ThemeRoot>
          <SecurityBanner model={model} onDetails={() => {}} />
        </ThemeRoot>
      </LocaleProvider>,
    );
    expect(await screen.findByRole(role)).toHaveTextContent(text);
    expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument();
  });
});

describe("reading protected mail against the mock", () => {
  it("unlocks in the reading pane, shows the decrypted message, and the list shows its real subject", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, server: { crypto: { samples: true } } });
    await openMessage(user, /Ana García, Encrypted message/);
    const panel = await screen.findByRole("region", { name: "This message is encrypted" }, { timeout: 20_000 });
    await user.type(within(panel).getByLabelText("Passphrase"), `${DEMO_KEY_PASSPHRASE}{Enter}`);
    await waitFor(() => expect(banner()).toHaveAttribute("data-security-banner", "verified"), { timeout: 30_000 });
    expect(screen.getByRole("heading", { name: "Salary review — confidential" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Ana García, Salary review — confidential/ })).toBeInTheDocument();
    await user.click(within(banner()!).getByRole("button", { name: "Details" }));
    const details = await screen.findByRole("dialog", { name: "Security details" });
    expect(within(details).getByText("Subject: [...]")).toBeInTheDocument();
    expect(within(details).getByText("A user of this server")).toBeInTheDocument();
  }, 60_000);

  it("marks a WKD signer as verified from the details", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: { samples: true } } });
    await openMessage(user, /Signed release notes 4\.2/);
    await waitFor(() => expect(banner()).toHaveAttribute("data-security-banner", "unverified"), { timeout: 30_000 });
    await user.click(within(banner()!).getByRole("button", { name: "Details" }));
    const details = await screen.findByRole("dialog", { name: "Security details" });
    await user.click(within(details).getByRole("button", { name: "Mark as verified" }));
    await waitFor(() => expect(banner()).toHaveAttribute("data-security-banner", "verified"), { timeout: 30_000 });
    expect(server.crypto!.peers.map((peer) => [peer.email, peer.verified])).toEqual([["bo@remote.test", true]]);
  }, 60_000);
});

describe("the Encryption page (docs/crypto.md 7.4)", () => {
  it("creates a key that stays in this browser only after the backup is downloaded", async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const { server } = renderApp({ signedIn: true, server: { crypto: { noDemoKey: true, argon2: FAST } } });
    const page = await openEncryptionPage(user);
    expect(within(page).getByText(/You have no OpenPGP key yet/)).toBeInTheDocument();
    await user.click(within(page).getByRole("button", { name: "Create key" }));
    const dialog = await screen.findByRole("dialog", { name: "Create an OpenPGP key" });
    expect(within(dialog).getByRole("checkbox", { name: "demo@rustpost.test" })).toBeChecked();
    await user.type(within(dialog).getByLabelText("Passphrase"), "short");
    expect(within(dialog).getByText("Too short: use at least 12 characters")).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("Passphrase"));
    await user.type(within(dialog).getByLabelText("Passphrase"), "correct horse battery staple");
    await user.type(within(dialog).getByLabelText("Repeat the passphrase"), "correct horse battery staple");
    expect(within(dialog).getByText("You'll need this to read your encrypted mail. We can't recover it.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    const backup = await screen.findByRole("dialog", { name: "Download a backup" }, { timeout: 30_000 });
    expect(within(backup).getByRole("button", { name: "Done" })).toBeDisabled();
    await user.click(within(backup).getByRole("button", { name: "Download secret key" }));
    await waitFor(() => expect(within(backup).getByRole("button", { name: "Done" })).toBeEnabled(), { timeout: 30_000 });
    expect(saved[0]).toMatch(/^[0-9A-F]{40}-secret\.asc$/);
    await user.click(within(backup).getByRole("button", { name: "Download revocation certificate" }));
    expect(saved[1]).toMatch(/-revocation\.asc$/);
    await user.click(within(backup).getByRole("button", { name: "Done" }));
    const created = server.crypto!.keys[0]!;
    expect(created).toMatchObject({ type: "openpgp", addresses: ["demo@rustpost.test"], hasSecretKeyOnServer: false, isDefault: true, algorithm: "ed25519+cv25519" });
    expect(within(page).getByText("Default")).toBeInTheDocument();
  }, 90_000);

  it("imports a secret key from a file under a new passphrase, with a server copy", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: { noDemoKey: true, argon2: FAST } } });
    const key = await generateKey({ name: "Demo", emails: ["demo@rustpost.test", "someone@else.test"], expiresIn: 0, passphrase: "file passphrase", argon2: FAST });
    const { unlock } = await import("./openpgp/index.ts");
    const armored = await exportSecret(await unlock(key.secret, "file passphrase"), "file passphrase");
    const page = await openEncryptionPage(user);
    await user.click(within(page).getByRole("button", { name: "Import key" }));
    const dialog = await screen.findByRole("dialog", { name: "Import an OpenPGP key" });
    await user.upload(within(dialog).getByTestId("crypto-file-input"), new File([armored], "demo.asc", { type: "application/pgp-keys" }));
    expect(await within(dialog).findByText("not your address", { exact: false })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Passphrase of the file"), "file passphrase");
    await user.click(within(dialog).getByRole("checkbox", { name: /Keep a copy on the server/ }));
    await user.click(within(dialog).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(server.crypto!.keys).toHaveLength(1), { timeout: 30_000 });
    expect(server.crypto!.keys[0]).toMatchObject({ fingerprint: key.info.fingerprint, hasSecretKeyOnServer: true, addresses: ["demo@rustpost.test"] });
  }, 90_000);

  it("refuses a public key and points to correspondents' keys", async () => {
    const user = userEvent.setup();
    renderApp({ signedIn: true, server: { crypto: { argon2: FAST } } });
    const key = await generateKey({ name: "Bo", emails: ["bo@remote.test"], expiresIn: 0, passphrase: "x", argon2: FAST });
    const page = await openEncryptionPage(user);
    await user.click(within(page).getByRole("button", { name: "Import key" }));
    const dialog = await screen.findByRole("dialog", { name: "Import an OpenPGP key" });
    await user.click(within(dialog).getByLabelText("Or paste the key"));
    await user.paste(key.publicArmored);
    expect(await within(dialog).findByText("This is a public key. Public keys of other people go under “Correspondents' keys”.")).toBeInTheDocument();
  }, 60_000);

  it("exports the public key, then revokes the key after unlocking it", async () => {
    const user = userEvent.setup();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const { server } = renderApp({ signedIn: true, server: { crypto: { argon2: FAST } } });
    const page = await openEncryptionPage(user);
    const row = await within(page).findByRole("listitem");
    await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Export public key" }));
    expect(saved).toEqual([`${server.crypto!.keys[0]!.fingerprint}.asc`]);
    await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
    const revoke = await screen.findByRole("dialog", { name: "Revoke this key?" });
    await user.click(within(revoke).getByRole("radio", { name: "The key was compromised" }));
    await user.click(within(revoke).getByRole("button", { name: "Revoke" }));
    const unlock = await screen.findByRole("dialog", { name: "Unlock your keys" });
    await user.type(within(unlock).getByLabelText("Passphrase"), `${DEMO_KEY_PASSPHRASE}{Enter}`);
    await waitFor(() => expect(server.crypto!.keys[0]!.status).toBe("revoked"), { timeout: 30_000 });
    expect(await within(page).findByText("Revoked")).toBeInTheDocument();
    expect(within(page).getByText("The key is revoked. Create a new one to keep signing and encrypting.")).toBeInTheDocument();
  }, 90_000);

  it("changes preferences through CryptoSettings/set", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
    const page = await openEncryptionPage(user);
    await user.click(within(page).getByRole("switch", { name: "Sign messages by default" }));
    await waitFor(() => expect(jmapCalls(server).some(([name, args]) => name === "CryptoSettings/set" && JSON.stringify(args).includes('"signByDefault":true'))).toBe(true));
    expect(within(page).queryByRole("switch", { name: "Look up keys on keys.openpgp.org" })).toBeInTheDocument();
  }, 60_000);
});

describe("composing protected mail against the mock", () => {
  it("shows each recipient's key, blocks a send with a missing key, and sends Bcc copies separately", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(folders().getByRole("button", { name: "New message" }));
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    await user.type(within(root).getByRole("combobox", { name: "To" }), "bo@remote.test, eva@other.test, ");
    await user.click(within(root).getByRole("button", { name: "Bcc" }));
    await user.type(within(root).getByRole("combobox", { name: "Bcc" }), "cy@remote.test, ");
    // Encryption goes on before the secret is written: a draft autosaved
    // earlier would rightly be plain, and slow runners autosave sooner.
    await user.click(within(root).getByRole("button", { name: "Encrypt" }));
    expect(within(root).getByRole("button", { name: "Encrypt" })).toHaveAttribute("aria-pressed", "true");
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Lab access");
    act(() => editorOf(root).commands.setContent("<p>The door code is 4711.</p>"));
    expect(await within(root).findByRole("button", { name: "eva@other.test, no encryption key" }, { timeout: 20_000 })).toBeInTheDocument();
    expect(within(root).getByRole("button", { name: "bo@remote.test, encryption key found (their domain)" })).toBeInTheDocument();
    await user.click(within(root).getByRole("button", { name: "Send" }));
    const blocked = await screen.findByRole("dialog", { name: "1 recipient has no encryption key: eva@other.test" }, { timeout: 20_000 });
    expect(server.submissions).toHaveLength(0);
    await user.click(within(blocked).getByRole("button", { name: "Remove them" }));
    expect(await screen.findByText("Message sent", undefined, { timeout: 30_000 })).toBeInTheDocument();
    const submit = jmapCalls(server).find(([name]) => name === "EmailSubmission/set")![1] as { create: Record<string, { envelope?: { rcptTo: { email: string }[] } }> };
    expect(Object.values(submit.create).map((create) => create.envelope?.rcptTo.map((address) => address.email))).toEqual([["bo@remote.test"], ["cy@remote.test"]]);
    expect(server.emails.some((email) => email.mailboxIds[MAILBOX.sent] && email.security === "pgp-encrypted")).toBe(true);
    // Nothing went out in plain text, and no plain draft was ever stored.
    expect(jmapCalls(server).some(([name, args]) => name === "Email/set" && JSON.stringify(args).includes("4711"))).toBe(false);
  }, 90_000);

  it("saves encrypted drafts with Email/import, never in plain text", async () => {
    const user = userEvent.setup();
    const { server } = renderApp({ signedIn: true, server: { crypto: {} } });
    await screen.findByRole("listbox", { name: /Messages in Inbox/ });
    await user.click(folders().getByRole("button", { name: "New message" }));
    await waitFor(() => expect(composer()).toBeTruthy());
    const root = composer();
    await user.click(await within(root).findByRole("button", { name: "Encrypt" }, { timeout: 20_000 }));
    await user.type(within(root).getByRole("textbox", { name: "Subject" }), "Secret plans");
    act(() => editorOf(root).commands.setContent("<p>Nobody may read this.</p>"));
    await user.click(within(root).getByRole("button", { name: "Save and close" }));
    expect(await screen.findByText("Draft saved in Drafts", undefined, { timeout: 30_000 })).toBeInTheDocument();
    const draft = server.emails.find((email) => email.mailboxIds[MAILBOX.drafts] && email.security === "pgp-encrypted")!;
    expect(draft.subject).toBe("[...]");
    expect(jmapCalls(server).filter(([name]) => name === "Email/import")).toHaveLength(1);
    expect(jmapCalls(server).some(([name, args]) => name === "Email/set" && JSON.stringify(args).includes("Nobody may read"))).toBe(false);

    // Reopen: read it (unlock), then edit it — the composer comes back encrypted.
    await user.click(screen.getByRole("treeitem", { name: /Drafts/ }));
    await user.click(await screen.findByRole("option", { name: /Encrypted message/ }));
    const panel = await screen.findByRole("region", { name: "This message is encrypted" }, { timeout: 20_000 });
    await user.type(within(panel).getByLabelText("Passphrase"), `${DEMO_KEY_PASSPHRASE}{Enter}`);
    await screen.findByRole("heading", { name: "Secret plans" }, { timeout: 30_000 });
    await user.click(within(screen.getByRole("article")).getByRole("button", { name: "Edit draft" }));
    await waitFor(() => expect(within(composer()).getByRole("textbox", { name: "Subject" })).toHaveValue("Secret plans"), { timeout: 20_000 });
    expect(within(composer()).getByRole("button", { name: "Encrypt" })).toHaveAttribute("aria-pressed", "true");
  }, 90_000);
});
