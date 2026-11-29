/**
 * The server's `crypto.*` description codes (docs/crypto.md 5.9) and the
 * Worker's error codes, mapped to messages in one table (section 7.8).
 */
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { SetError } from "@rustpost/jmap-client";
import { CryptoError } from "./protocol.ts";
import { CryptoSetError } from "./store.ts";

const CODES: Record<string, MessageDescriptor> = {
  "crypto.noOwnAddress": msg`This key doesn't contain any of your addresses.`,
  "crypto.secretInPublic": msg`This is a secret key. Import it under “My keys”, not as a public key.`,
  "crypto.unprotectedSecret": msg`The server copy of a secret key must be protected with a passphrase.`,
  "crypto.fingerprintMismatch": msg`This is a different key than the one it should replace.`,
  "crypto.cannotEncrypt": msg`This key can't be used for encryption.`,
  "crypto.notEmailCert": msg`This certificate isn't valid for email (it lacks email protection or your address).`,
  "crypto.invalidKey": msg`This isn't a key or certificate that can be read.`,
  "crypto.noUserIdForEmail": msg`This key doesn't contain that address.`,
  "crypto.escrowDisabled": msg`Your administrator doesn't allow keeping secret keys on the server.`,
  "crypto.keyserverDisabled": msg`Your administrator doesn't allow key server lookups.`,
  "crypto.lookupDisabled": msg`Key lookups are turned off.`,
};

const WORKER: Record<string, MessageDescriptor> = {
  wrongPassphrase: msg`Wrong passphrase.`,
  notSecret: msg`This file holds no secret key. Import public keys under “Correspondents' keys”.`,
  needsPassphrase: msg`This key isn't protected. Choose a passphrase for it.`,
  invalidKey: msg`This isn't a key or certificate that can be read.`,
  legacyEncryption: msg`This file uses old encryption that this webmail can't open.`,
  noKey: msg`The file holds no private key.`,
  noCertificate: msg`The file holds no certificate for its private key.`,
  notPkcs12: msg`This isn't a PKCS #12 file (.p12, .pfx).`,
  locked: msg`Unlock your key first.`,
  decryptFailed: msg`The message could not be decrypted with your key.`,
  malformed: msg`The protected part of this message is damaged.`,
  tooLarge: msg`Too large to decrypt in the browser (over 64 MB).`,
  noRecipients: msg`There is no key to encrypt to.`,
  workerFailed: msg`The encryption component stopped. Reload the page.`,
};

export function setErrorMessage(error: SetError): MessageDescriptor {
  if (error.description && CODES[error.description]) return CODES[error.description]!;
  switch (error.type) {
    case "alreadyExists":
      return msg`You already have this key.`;
    case "tooLarge":
      return msg`This key or certificate is too large.`;
    case "overQuota":
      return msg`You have reached the limit of keys.`;
    case "forbidden":
      return msg`This isn't allowed on this server.`;
    case "notFound":
      return msg`This key no longer exists.`;
    default:
      return msg`The change could not be saved. Try again.`;
  }
}

/** Any error of the crypto code paths, as a message. */
export function cryptoErrorMessage(error: unknown): MessageDescriptor {
  if (error instanceof CryptoSetError) return setErrorMessage(error.setError);
  if (error instanceof CryptoError && WORKER[error.code]) return WORKER[error.code]!;
  return msg`Something went wrong. Try again.`;
}
