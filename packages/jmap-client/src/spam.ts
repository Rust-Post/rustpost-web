import { Http, type HttpOptions } from "./http.ts";

/** How readily the content filter sends this user's mail to Junk: low +2, normal 0, high −1.5 on the Junk threshold. */
export type SpamSensitivity = "low" | "normal" | "high";

export const SPAM_SENSITIVITIES: readonly SpamSensitivity[] = ["low", "normal", "high"];

/**
 * The signed-in user's content filter preferences (web-api.md "Spam
 * preferences"). A domain policy may forbid them: they are then saved but
 * not used. None of them ever makes a message be refused.
 */
export interface SpamPreferences {
  sensitivity: SpamSensitivity;
  /** False: messages that would be held in quarantine go to Junk instead. */
  quarantine: boolean;
  /**
   * In answers, the account these preferences belong to; in a save, the
   * account the page was loaded for, which the server checks (409
   * `preferences.account_changed` when another sign-in replaced it).
   */
  accountId?: string;
}

/** What the server answers when the user saved nothing. */
export const DEFAULT_SPAM_PREFERENCES: Readonly<SpamPreferences> = Object.freeze({ sensitivity: "normal", quarantine: true });

/**
 * The preferences in a server answer. A field the answer leaves out has its
 * default, as on the server; a value of the wrong kind is not an answer.
 */
export function spamPreferencesFrom(value: unknown): SpamPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("spam preferences: not an object");
  const { sensitivity = DEFAULT_SPAM_PREFERENCES.sensitivity, quarantine = DEFAULT_SPAM_PREFERENCES.quarantine } = value as Partial<Record<keyof SpamPreferences, unknown>>;
  if (!SPAM_SENSITIVITIES.includes(sensitivity as SpamSensitivity)) throw new TypeError("spam preferences: unknown sensitivity");
  if (typeof quarantine !== "boolean") throw new TypeError("spam preferences: quarantine is not a boolean");
  const { accountId } = value as { accountId?: unknown };
  return typeof accountId === "string" ? { sensitivity: sensitivity as SpamSensitivity, quarantine, accountId } : { sensitivity: sensitivity as SpamSensitivity, quarantine };
}

/** `/api/spam/preferences`: the cookie session's own preferences. */
export class SpamPreferencesApi {
  readonly #http: Http;

  constructor(options: HttpOptions = {}) {
    this.#http = new Http(options);
  }

  async get(signal?: AbortSignal): Promise<SpamPreferences> {
    return spamPreferencesFrom(await this.#http.get<unknown>("/api/spam/preferences", signal));
  }

  /**
   * Saves both preferences; resolves to what the server stored. 400
   * `request.invalid` for a value it does not know; 409
   * `preferences.account_changed` when `accountId` is not the signed-in
   * account.
   */
  async put(preferences: SpamPreferences, signal?: AbortSignal): Promise<SpamPreferences> {
    const body: SpamPreferences = { sensitivity: preferences.sensitivity, quarantine: preferences.quarantine };
    if (preferences.accountId !== undefined) body.accountId = preferences.accountId;
    return spamPreferencesFrom(await this.#http.put<unknown>("/api/spam/preferences", body, signal));
  }
}
