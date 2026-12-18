/**
 * Sending and saving protected messages (docs/crypto.md 4.4, 5.6): the
 * webmail builds the finished message, uploads it and stores it with
 * `Email/import`, then submits it with `EmailSubmission/set`. An encrypted
 * message with Bcc recipients becomes one message for To and Cc (the Sent
 * copy) and one per Bcc recipient, each with an explicit envelope.
 */
import type { EmailAddress, Id, Identity, KeyCandidate, KeyType } from "@rustpost/jmap-client";
import { htmlDocument, htmlToText, inlineCids, prepareEmailHtml } from "../compose/html.ts";
import type { Imported } from "../compose/draft.ts";
import { isStateMismatch, moves, moveToSent, sentPatch, type SentFolders } from "../compose/moveToSent.ts";
import { fromBase64 } from "./mime/bytes.ts";
import { buildPayload, buildPgpEncrypted, buildPgpSigned, buildSmimeEnveloped, buildSmimeSigned, type BuildAttachment, type MessageFields } from "./mime/build.ts";
import { CRYPTO_RANDOM, foldBase64Header, newMessageId } from "./mime/headers.ts";
import { selectKey, type RecipientKey } from "./lookup.ts";
import type { CryptoStore } from "./store.ts";

import { DEFAULT_UPLOAD_BYTES, encodedPart, protectedSize } from "./sendLimits.ts";

export interface ProtectedAttachment {
  name: string;
  type: string;
  size: number;
  inline: boolean;
  cid?: string;
  bytes: (signal?: AbortSignal) => Promise<Uint8Array>;
}

export interface ProtectedInput {
  type: KeyType;
  sign: boolean;
  encrypt: boolean;
  /** Whether it is to be encrypted by now: one that is not does not go out then. */
  encryptNow?: () => boolean;
  identity: Identity;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  html: string;
  inReplyTo: string[] | null;
  references: string[] | null;
  attachments: ProtectedAttachment[];
  drafts: Id;
  sent: Id | undefined;
  /** The folders as they are when they are needed, later on. */
  folders?: () => SentFolders;
  /** Says that a message that went out stays in Drafts. */
  notMoved?: () => void;
  /** Reads the folders again. */
  refreshFolders?: (signal: AbortSignal) => Promise<void>;
  /** Keys the person chose in the send dialogs (a changed key kept or replaced). */
  chosen?: Map<string, KeyCandidate>;
  now?: number;
  /** The limit of one upload (`maxSizeUpload`): the whole message must fit it. */
  maxUploadBytes?: number;
}

export type CryptoProblem =
  | { kind: "noOwnKey"; type: KeyType }
  | { kind: "locked"; fingerprints: string[] }
  | { kind: "missingKeys"; addresses: string[] }
  | { kind: "keyChanged"; keys: RecipientKey[] }
  /** Built, the message would be larger than `limit`, the limit of one upload. */
  | { kind: "tooLarge"; limit: number };

export type ProtectedSendOutcome =
  /** `failed`: recipients it did not go out to. */
  | { ok: true; emailId: Id; failed: string[] }
  | { ok: false; problem: CryptoProblem }
  | { ok: false; setError: { type: string; description?: string } }
  /** `imported`: what may have gone out all the same. */
  | { ok: false; error: unknown; imported?: Imported };

const plain = (addresses: EmailAddress[]) => addresses.map(({ name, email }) => ({ name: name || null, email }));

async function bodyOf(input: ProtectedInput, signal: AbortSignal | undefined): Promise<{ text: string; html: string; attachments: BuildAttachment[] }> {
  const { html, cids } = prepareEmailHtml(input.html, inlineCids(input.attachments));
  const attachments: BuildAttachment[] = [];
  for (const attachment of input.attachments) {
    if (attachment.inline && !(attachment.cid && cids.has(attachment.cid))) continue;
    stopIfGivenUp(signal);
    attachments.push({ name: attachment.name, type: attachment.type, data: await attachment.bytes(signal), inline: attachment.inline, cid: attachment.cid });
  }
  return { text: htmlToText(html), html: htmlDocument(html), attachments };
}

function fieldsOf(input: ProtectedInput, messageId: string, date: Date): MessageFields {
  return {
    from: { name: input.identity.name || null, email: input.identity.email },
    to: plain(input.to),
    cc: plain(input.cc),
    bcc: plain(input.bcc),
    replyTo: plain(input.identity.replyTo ?? []),
    subject: input.subject,
    date,
    messageId,
    inReplyTo: input.inReplyTo,
    references: input.references,
  };
}

/** Removes what an attempt left in Drafts. Its answer does not wait for that. */
function tidyUp(store: CryptoStore, ids: Id[]): void {
  if (ids.length > 0) store.client.call("Email/set", { accountId: store.accountId, destroy: ids }, AbortSignal.timeout(30_000)).catch(() => {});
}

/** Recipients' keys for this message, chosen by the rule of section 7.2 (remote lookups included). */
export async function recipientKeys(store: CryptoStore, type: KeyType, addresses: string[], signal?: AbortSignal): Promise<Map<string, RecipientKey>> {
  if (store.getState().peersStatus === "idle") await store.loadPeers().catch(() => {});
  stopIfGivenUp(signal);
  const pins = new Set(store.getState().peers.filter((peer) => peer.source === "lookup").map((peer) => peer.id));
  const lookups = await store.lookup(addresses, true);
  return new Map(addresses.map((address) => [address.toLowerCase(), selectKey(lookups.get(address.toLowerCase()), type, pins)]));
}

/** The browser decides: every chosen key is parsed again here (section 4.3). */
async function stillUsable(store: CryptoStore, type: KeyType, candidate: KeyCandidate): Promise<boolean> {
  try {
    if (type === "openpgp") {
      const [key] = (await store.crypto.call("inspectOpenpgp", { data: candidate.publicKey })).keys;
      return Boolean(key && !key.info.revoked && key.info.canEncrypt && (!key.info.expiresAt || new Date(key.info.expiresAt) > new Date()));
    }
    const { info } = await store.crypto.call("inspectCertificate", { der: fromBase64(candidate.publicKey) });
    return info.canEncrypt && info.emailProtection && new Date(info.notAfter) > new Date();
  } catch {
    return false;
  }
}

async function autocryptField(store: CryptoStore, from: string, publicKey: string): Promise<string | undefined> {
  const settings = store.getState().settings;
  if (!settings.autocryptSend) return undefined;
  const { keydata } = await store.crypto.call("autocryptKeydata", { publicKey, address: from });
  if (!keydata) return undefined;
  return foldBase64Header("Autocrypt", `addr=${from}; ${settings.encryptByDefault ? "prefer-encrypt=mutual; " : ""}keydata=`, keydata);
}

/** Before anything is asked of the server: an attempt that was given up must not act any more. */
function stopIfGivenUp(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Given up", "AbortError");
}

async function upload(store: CryptoStore, bytes: Uint8Array, signal: AbortSignal | undefined): Promise<Id> {
  stopIfGivenUp(signal);
  const answer = await store.client.upload(new Blob([bytes.slice() as Uint8Array<ArrayBuffer>], { type: "message/rfc822" }), "message/rfc822", { signal });
  return answer.blobId;
}

interface Built {
  main: Uint8Array;
  /** One message per Bcc recipient of an encrypted message. */
  bccCopies: { address: string; bytes: Uint8Array }[];
}

async function build(store: CryptoStore, input: ProtectedInput, keys: { own: { fingerprint: string; publicKey: string }; recipients: Map<string, KeyCandidate> }, signal: AbortSignal | undefined): Promise<Built> {
  const now = input.now ?? Date.now();
  const date = new Date(now);
  const fields = fieldsOf(input, newMessageId(input.identity.email, now, CRYPTO_RANDOM), date);
  const body = await bodyOf(input, signal);
  const from = input.identity.email.toLowerCase();
  if (input.type === "openpgp") {
    const autocrypt = await autocryptField(store, from, keys.own.publicKey);
    if (!input.encrypt) {
      const payload = buildPayload(fields, body, { hp: "clear" });
      const signature = await store.crypto.call("signOpenpgp", { data: payload, fingerprint: keys.own.fingerprint });
      return { main: buildPgpSigned(fields, payload, signature, { bcc: true, autocrypt }), bccCopies: [] };
    }
    // RFC 9788 §11.4: no Bcc in the inner header fields of any copy.
    const inner = { ...fields, bcc: [] };
    const payload = buildPayload(inner, body, { hp: "cipher", outerSubject: "[...]" });
    const visible = [...input.to, ...input.cc].map((address) => keys.recipients.get(address.email.toLowerCase())!.publicKey);
    const signWith = input.sign ? keys.own.fingerprint : null;
    const armored = (await store.crypto.call("encryptOpenpgp", { data: payload, recipients: [...visible, keys.own.publicKey], signWith })).armored;
    const main = buildPgpEncrypted(fields, armored, { subject: "[...]", bcc: true, autocrypt });
    const bccCopies = [];
    for (const address of input.bcc) {
      const copyFields = { ...inner, messageId: newMessageId(input.identity.email, now, CRYPTO_RANDOM) };
      const copyPayload = buildPayload(copyFields, body, { hp: "cipher", outerSubject: "[...]" });
      const key = keys.recipients.get(address.email.toLowerCase())!.publicKey;
      const copyArmored = (await store.crypto.call("encryptOpenpgp", { data: copyPayload, recipients: [key], signWith })).armored;
      bccCopies.push({ address: address.email, bytes: buildPgpEncrypted(copyFields, copyArmored, { subject: "[...]", autocrypt }) });
    }
    return { main, bccCopies };
  }
  // S/MIME: the outer subject stays readable unless the user hides it (hcp_no_confidentiality, section 4.4).
  const outerSubject = store.getState().settings.smimeHideSubject ? "[...]" : input.subject;
  if (!input.encrypt) {
    const payload = buildPayload(fields, body, { hp: "clear" });
    const { p7s } = await store.crypto.call("signSmime", { data: payload, fingerprint: keys.own.fingerprint });
    return { main: buildSmimeSigned(fields, payload, p7s, { bcc: true }), bccCopies: [] };
  }
  const inner = { ...fields, bcc: [] };
  const wrap = async (payloadFields: MessageFields) => {
    const payload = buildPayload(payloadFields, body, { hp: "cipher", outerSubject });
    if (!input.sign) return payload;
    const { p7s } = await store.crypto.call("signSmime", { data: payload, fingerprint: keys.own.fingerprint });
    return buildSmimeSigned(null, payload, p7s);
  };
  const certificate = (candidate: KeyCandidate) => fromBase64(candidate.publicKey);
  const visible = [...input.to, ...input.cc].map((address) => certificate(keys.recipients.get(address.email.toLowerCase())!));
  const { der } = await store.crypto.call("encryptSmime", { data: await wrap(inner), recipients: [...visible, fromBase64(keys.own.publicKey)] });
  const main = buildSmimeEnveloped(fields, der, { subject: outerSubject, bcc: true });
  const bccCopies = [];
  for (const address of input.bcc) {
    const copyFields = { ...inner, messageId: newMessageId(input.identity.email, now, CRYPTO_RANDOM) };
    const encrypted = await store.crypto.call("encryptSmime", { data: await wrap(copyFields), recipients: [certificate(keys.recipients.get(address.email.toLowerCase())!)] });
    bccCopies.push({ address: address.email, bytes: buildSmimeEnveloped(copyFields, encrypted.der, { subject: outerSubject }) });
  }
  return { main, bccCopies };
}

/**
 * Checks, builds, uploads, stores and submits. Problems come back for the
 * composer's dialogs. `asked`: the state that the submission asks for
 * (DraftController, rule 9).
 */
export async function sendProtected(store: CryptoStore, input: ProtectedInput, signal?: AbortSignal, asked?: string): Promise<ProtectedSendOutcome> {
  await store.load();
  const own = store.defaultKey(input.type);
  if (!own || !store.usable(own)) return { ok: false, problem: { kind: "noOwnKey", type: input.type } };
  if (input.sign && !store.isUnlocked(own.fingerprint)) return { ok: false, problem: { kind: "locked", fingerprints: [own.fingerprint.toUpperCase()] } };
  // Not even built when it would not fit: encrypting it takes long.
  const limit = input.maxUploadBytes ?? DEFAULT_UPLOAD_BYTES;
  // What goes into it: the files, and the images the body still shows (bodyOf).
  const { cids } = prepareEmailHtml(input.html, inlineCids(input.attachments));
  const encoded = input.attachments.filter((attachment) => !attachment.inline || (attachment.cid && cids.has(attachment.cid))).reduce((sum, attachment) => sum + encodedPart(attachment.size, attachment.name), 0);
  if (protectedSize(encoded, { encrypt: input.encrypt, type: input.type }) > limit) return { ok: false, problem: { kind: "tooLarge", limit } };

  const recipients = new Map<string, KeyCandidate>();
  if (input.encrypt) {
    const addresses = [...input.to, ...input.cc, ...input.bcc].map((address) => address.email.toLowerCase());
    stopIfGivenUp(signal);
    const keys = await recipientKeys(store, input.type, addresses, signal);
    stopIfGivenUp(signal);
    const missing: string[] = [];
    const changed: RecipientKey[] = [];
    for (const address of addresses) {
      const chosenByUser = input.chosen?.get(address);
      const key = keys.get(address)!;
      if (chosenByUser) {
        recipients.set(address, chosenByUser);
        continue;
      }
      if (key.status === "changed") changed.push(key);
      else if (key.chosen && (key.status === "ready" || key.status === "verified") && (await stillUsable(store, input.type, key.chosen))) recipients.set(address, key.chosen);
      else missing.push(address);
    }
    if (missing.length > 0) return { ok: false, problem: { kind: "missingKeys", addresses: missing } };
    if (changed.length > 0) return { ok: false, problem: { kind: "keyChanged", keys: changed } };
  }

  /** What is in Drafts on account of this attempt, and what of it may go out. */
  let imported: Id[] = [];
  let submitting: Imported | null = null;
  const mayGoOn = () => {
    stopIfGivenUp(signal);
    // Encrypt was turned on meanwhile: not in the clear.
    if (!input.encrypt && input.encryptNow?.()) throw new Error("to be encrypted");
  };
  try {
    const built = await build(store, input, { own: { fingerprint: own.fingerprint, publicKey: own.publicKey }, recipients }, signal);
    mayGoOn();
    // The estimate leaves room for the body; a body that took more is told here, not by the server's refusal.
    if ([built.main, ...built.bccCopies.map((copy) => copy.bytes)].some((bytes) => bytes.length > limit)) return { ok: false, problem: { kind: "tooLarge", limit } };
    const mainBlob = await upload(store, built.main, signal);
    const copies = await Promise.all(built.bccCopies.map(async (copy) => ({ address: copy.address, blobId: await upload(store, copy.bytes, signal) })));
    const accountId = store.accountId;
    const keywords = { $draft: true as const, $seen: true as const };
    const emails: Record<string, { blobId: Id; mailboxIds: Record<Id, true>; keywords: Record<string, true> }> = { d1: { blobId: mainBlob, mailboxIds: { [input.drafts]: true }, keywords } };
    copies.forEach((copy, index) => (emails[`b${index + 1}`] = { blobId: copy.blobId, mailboxIds: { [input.drafts]: true }, keywords }));
    const mailFrom = { email: input.identity.email, parameters: null };
    const visible = [...input.to, ...input.cc].map((address) => ({ email: address.email, parameters: null }));
    // Stored first, so that what went out is known when there is no answer to sending it.
    mayGoOn();
    const response = await store.client.call("Email/import", { accountId, emails }, signal);
    imported = Object.values(response.created ?? {}).map(({ id }) => id);
    const refused = Object.keys(emails).find((key) => !response.created?.[key]);
    if (refused) {
      tidyUp(store, imported);
      return { ok: false, setError: response.notCreated?.[refused] ?? { type: "serverFail" } };
    }
    mayGoOn();
    const idOf = (key: string) => response.created![key]!.id;
    const main = idOf("d1");

    const create: Record<string, { identityId: Id; emailId: Id; envelope?: { mailFrom: typeof mailFrom; rcptTo: typeof visible } }> = {};
    const separate = copies.length > 0;
    if (visible.length > 0 || !separate) create.s1 = { identityId: input.identity.id, emailId: main, ...(separate ? { envelope: { mailFrom, rcptTo: visible } } : {}) };
    copies.forEach((copy, index) => (create[`s${index + 2}`] = { identityId: input.identity.id, emailId: idOf(`b${index + 1}`), envelope: { mailFrom, rcptTo: [{ email: copy.address, parameters: null }] } }));
    // What the server is asked to do once it sent it: without a Sent folder, no move.
    const patch = sentPatch(input);
    const batch = store.client.batch();
    const submit = batch.call("EmailSubmission/set", {
      accountId,
      ...(asked === undefined ? {} : { ifInState: asked }),
      create,
      onSuccessUpdateEmail: create.s1 ? { "#s1": patch } : {},
      onSuccessDestroyEmail: copies.map((_, index) => `#s${index + 2}`),
    });
    submitting = { main, submitted: Object.values(create).map(({ emailId, envelope }) => ({ emailId, to: (envelope?.rcptTo ?? visible).map(({ email }) => email) })) };
    const result = await batch.send(signal);
    const submission = result.get(submit);
    const followed = result.implicit(submit, "Email/set");
    const keys = Object.keys(create);
    if (!keys.some((key) => submission.created?.[key])) {
      // The message did not go out: remove what was stored, keep the composer open (section 5.6).
      tidyUp(store, imported);
      return { ok: false, setError: submission.notCreated?.[keys[0]!] ?? { type: "serverFail" } };
    }
    // It went out, at least to some: nothing after this may hold up the answer, or the person would send it again.
    // Submitting `d1` moves it to Sent. With Bcc recipients only, or when To and Cc or the move were refused, it goes there on its own.
    const folders = input.folders ?? (() => input);
    if (!create.s1 || !(main in (followed?.updated ?? {})) || !moves(patch)) moveToSent(store.client, accountId, main, folders, AbortSignal.timeout(30_000), input.refreshFolders).catch(() => input.notMoved?.());
    // The server removes the copies for Bcc that it sent, if it gets to it.
    tidyUp(store, imported.filter((id) => id !== main && !followed?.destroyed?.includes(id)));
    const failed = [
      ...(create.s1 && !submission.created?.s1 ? visible.map((address) => address.email) : []),
      ...copies.filter((_, index) => !submission.created?.[`s${index + 2}`]).map((copy) => copy.address),
    ];
    // Pin looked-up keys (section 7.5); local users' keys are never pinned.
    for (const [address, candidate] of recipients) {
      if (["wkd", "vks", "contact", "directory"].includes(candidate.source)) {
        void store.savePeer({ type: input.type, email: address, publicKey: candidate.publicKey, chain: candidate.chain, source: "lookup" }).catch(() => {});
      }
    }
    return { ok: true, emailId: main, failed };
  } catch (error) {
    if (submitting && !isStateMismatch(error)) return { ok: false, error, imported: submitting };
    tidyUp(store, imported);
    return { ok: false, error };
  }
}

/**
 * An encrypted draft (section 5.6): encrypted to the sender's own key only,
 * the toggles inside as `X-RustPost-Draft`, stored with `Email/import`. The
 * draft controller destroys the previous version. No unlock is needed.
 */
export async function saveEncryptedDraft(store: CryptoStore, input: ProtectedInput, signal?: AbortSignal): Promise<{ ok: true; draftId: Id } | { ok: false; problem: CryptoProblem } | { ok: false; setError: { type: string } }> {
  await store.load();
  const own = store.defaultKey(input.type);
  if (!own) return { ok: false, problem: { kind: "noOwnKey", type: input.type } };
  const now = input.now ?? Date.now();
  const fields = fieldsOf(input, newMessageId(input.identity.email, now, CRYPTO_RANDOM), new Date(now));
  const body = await bodyOf(input, signal);
  const marker = `X-RustPost-Draft: v=1; sign=${input.sign ? 1 : 0}; encrypt=1; type=${input.type}`;
  const payload = buildPayload(fields, body, { hp: "cipher", outerSubject: "[...]", extra: [marker] });
  let bytes: Uint8Array;
  if (input.type === "openpgp") {
    const { armored } = await store.crypto.call("encryptOpenpgp", { data: payload, recipients: [own.publicKey], signWith: null });
    bytes = buildPgpEncrypted(fields, armored, { subject: "[...]", bcc: true });
  } else {
    const { der } = await store.crypto.call("encryptSmime", { data: payload, recipients: [fromBase64(own.publicKey)] });
    bytes = buildSmimeEnveloped(fields, der, { subject: "[...]", bcc: true });
  }
  const limit = input.maxUploadBytes ?? DEFAULT_UPLOAD_BYTES;
  if (bytes.length > limit) return { ok: false, problem: { kind: "tooLarge", limit } };
  const blobId = await upload(store, bytes, signal);
  stopIfGivenUp(signal);
  const response = await store.client.call(
    "Email/import",
    { accountId: store.accountId, emails: { d1: { blobId, mailboxIds: { [input.drafts]: true }, keywords: { $draft: true, $seen: true } } } },
    // Not given up any more: the answer, late as it is, tells which draft it stored.
  );
  const created = response.created?.d1;
  if (!created) return { ok: false, setError: response.notCreated?.d1 ?? { type: "serverFail" } };
  return { ok: true, draftId: created.id };
}

export { draftMarker } from "./compose/original.ts";
