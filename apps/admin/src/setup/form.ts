import { LETS_ENCRYPT_STAGING } from "../api/tls.ts";
import type { Answers, SetupState, StorageAnswer, TlsAnswer } from "./api.ts";

/** The wizard's form and how it becomes the answers the API takes. No interface text here. */

export type Backend = "fs" | "s3";
export type TlsMode = "files" | "selfSigned" | "acme";

/** The setup API's field names, as its field errors use them. */
export const FIELDS = {
  url: "database.url",
  hostname: "server.hostname",
  domain: "server.domain",
  path: "storage.path",
  bucket: "storage.bucket",
  cert: "tls.cert",
  key: "tls.key",
  contact: "tls.contact",
  agreeTerms: "tls.agreeTerms",
  email: "admin.email",
  password: "admin.password",
  confirm: "admin.confirm",
} as const;

/** The answers as typed, all strings until they are sent. */
export interface SetupForm {
  url: string;
  hostname: string;
  domain: string;
  backend: Backend;
  path: string;
  bucket: string;
  region: string;
  endpoint: string;
  prefix: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  tlsMode: TlsMode;
  cert: string;
  key: string;
  /** ACME: an address for the authority, optional. */
  acmeContact: string;
  /** ACME: Let's Encrypt's staging service, for tests. */
  acmeStaging: boolean;
  agreeTerms: boolean;
  email: string;
  name: string;
  password: string;
  confirm: string;
}

/** The local part an administrator address is suggested with. */
export const ADMIN_LOCAL_PART = "admin";

export const STEPS = ["database", "server", "storage", "tls", "admin", "summary"] as const;
export type StepName = (typeof STEPS)[number];


export function initialForm(state: SetupState): SetupForm {
  const { defaults } = state;
  return {
    url: defaults.storeUrl,
    hostname: defaults.hostname,
    domain: defaults.domain,
    backend: "fs",
    path: defaults.blobPath,
    bucket: "",
    region: "",
    endpoint: "",
    prefix: "",
    forcePathStyle: false,
    accessKeyId: "",
    secretAccessKey: "",
    tlsMode: "files",
    cert: defaults.tlsCert,
    key: defaults.tlsKey,
    acmeContact: "",
    acmeStaging: false,
    agreeTerms: false,
    email: defaults.domain ? `${ADMIN_LOCAL_PART}@${defaults.domain}` : "",
    name: "",
    password: "",
    confirm: "",
  };
}

const blank = (value: string) => (value.trim() ? value.trim() : undefined);

export function storageAnswer(form: SetupForm): StorageAnswer {
  if (form.backend === "fs") return { backend: "fs", path: form.path.trim() };
  return {
    backend: "s3",
    bucket: form.bucket.trim(),
    region: blank(form.region),
    endpoint: blank(form.endpoint),
    prefix: blank(form.prefix),
    forcePathStyle: form.forcePathStyle ? true : undefined,
    accessKeyId: blank(form.accessKeyId),
    secretAccessKey: form.secretAccessKey ? form.secretAccessKey : undefined,
  };
}

/** Where the summary says message bodies go. */
export function storageLocation(form: SetupForm): string {
  if (form.backend === "fs") return form.path;
  const prefix = form.prefix ? `/${form.prefix}` : "";
  const endpoint = form.endpoint ? ` (${form.endpoint})` : "";
  return `${S3_SCHEME}${form.bucket}${prefix}${endpoint}`;
}

const S3_SCHEME = "s3://";

export function tlsAnswer(form: SetupForm): TlsAnswer {
  if (form.tlsMode === "selfSigned") return { mode: "selfSigned" };
  if (form.tlsMode === "acme") {
    return {
      mode: "acme",
      contact: blank(form.acmeContact) ?? null,
      // What the administrator ticked now: the server refuses an ACME answer without it.
      agreeTerms: form.agreeTerms,
      ...(form.acmeStaging ? { directory: LETS_ENCRYPT_STAGING } : {}),
    };
  }
  return { mode: "files", cert: form.cert.trim(), key: form.key.trim() };
}

/**
 * What a TLS check was made for: its answer belongs to these values only
 * (another service, other files or another host name need a check of their own).
 */
export function tlsCheckKey(form: SetupForm): string {
  const acme = form.tlsMode === "acme" ? form.acmeStaging : null;
  const files = form.tlsMode === "files" ? [form.cert.trim(), form.key.trim()] : null;
  return JSON.stringify([form.hostname.trim(), form.tlsMode, acme, files]);
}

export function answers(form: SetupForm): Answers {
  return {
    database: { url: form.url.trim() },
    server: { hostname: form.hostname.trim(), domain: form.domain.trim() },
    storage: storageAnswer(form),
    tls: tlsAnswer(form),
    admin: { email: form.email.trim(), password: form.password, name: blank(form.name) },
  };
}
