import { request } from "./http.ts";

/** The server-wide settings (server docs/server-settings.md). */
export interface ServerSettings {
  failedLogins: { perUser: number; perClient: number; windowMinutes: number };
  connectionsPerClient: { imap: number; smtp: number; submission: number; managesieve: number };
  trustedNetworks: { network: string; note: string }[];
  trustMicrosoft: boolean;
  maxRecipientsPerHour: number;
}

export interface StoredServerSettings extends ServerSettings {
  /** 0 until the first save. */
  revision: number;
  /** When they were last saved (RFC 3339), or null. */
  updatedAt: string | null;
}

export interface UpdateServerSettings extends ServerSettings {
  /** The revision the change was made from: another one gets 409 `settings.changed`. */
  expectedRevision: number;
}

/** How the node that answers was started: its configuration file. */
export interface ServerInfo {
  hostname: string;
  version: string;
  listeners: { service: string; address: string }[];
  database: { host: string; name: string };
  blobs: { backend: string; location: string };
  tls: string;
  queueWorker: boolean;
  features: { name: string; enabled: boolean }[];
}

export const MAX_NETWORKS = 200;
export const MAX_NOTE = 200;

/** Something in between may answer 200 with a body that isn't the server's. */
function expectShape<T>(ok: (value: T) => boolean) {
  return (value: T): T => {
    let good = false;
    try {
      good = ok(value);
    } catch {
      // A part that is missing altogether.
    }
    if (!good) throw new Error("unexpected answer");
    return value;
  };
}

const numbers = (group: object, names: string[]) => names.every((name) => typeof (group as Record<string, unknown>)[name] === "number");
const texts = (group: object, names: string[]) => names.every((name) => typeof (group as Record<string, unknown>)[name] === "string");

const settings = expectShape<StoredServerSettings>(
  (s) =>
    numbers(s, ["revision", "maxRecipientsPerHour"]) &&
    numbers(s.failedLogins, ["perUser", "perClient", "windowMinutes"]) &&
    numbers(s.connectionsPerClient, ["imap", "smtp", "submission", "managesieve"]) &&
    typeof s.trustMicrosoft === "boolean" &&
    s.trustedNetworks.every((row) => texts(row, ["network", "note"])),
);
const info = expectShape<ServerInfo>(
  (i) =>
    texts(i, ["hostname", "version", "tls"]) &&
    texts(i.database, ["host", "name"]) &&
    texts(i.blobs, ["location"]) &&
    i.listeners.every((listener) => texts(listener, ["service", "address"])) &&
    typeof i.queueWorker === "boolean" &&
    i.features.every((feature) => texts(feature, ["name"]) && typeof feature.enabled === "boolean"),
);

export const serverSettingsApi = {
  get: (signal?: AbortSignal) => request<StoredServerSettings>("GET", "/api/admin/settings", undefined, signal).then(settings),
  update: (body: UpdateServerSettings, signal?: AbortSignal) =>
    request<StoredServerSettings>("PUT", "/api/admin/settings", body, signal).then(settings),
  info: (signal?: AbortSignal) => request<ServerInfo>("GET", "/api/admin/server", undefined, signal).then(info),
};
