/**
 * Choosing a recipient's key (docs/crypto.md 7.2, 7.5) and the Autocrypt
 * recommendation (Autocrypt Level 1 §2.4). Pure functions over `KeyLookup`
 * results, so they are tested as tables.
 */
import type { AutocryptState, KeyCandidate, KeyLookup, KeyType } from "@rustpost/jmap-client";

export type RecipientStatus = "ready" | "verified" | "missing" | "expired" | "changed" | "checking";

export interface RecipientKey {
  address: string;
  status: RecipientStatus;
  /** The key to encrypt to (for `changed`: the new one). */
  chosen: KeyCandidate | null;
  /** For `changed`: the pinned key that differs. */
  pinned: KeyCandidate | null;
}

const isActive = (candidate: KeyCandidate) => candidate.status === "active" && candidate.canEncrypt;
const newest = (list: KeyCandidate[]) => [...list].sort((a, b) => (b.fetchedAt ?? "").localeCompare(a.fetchedAt ?? ""))[0] ?? null;

/** Peer keys pinned by a send to a looked-up key (source `lookup`, section 7.5). */
function isPin(candidate: KeyCandidate, lookup: KeyLookup, pinnedIds: Set<string>): boolean {
  void lookup;
  return candidate.source === "peer" && candidate.peerKeyId !== null && pinnedIds.has(candidate.peerKeyId);
}

/**
 * Section 7.2: a verified peer key; else the local user's default key; else
 * the newest active key among peer, contact, directory and WKD candidates,
 * in that order of preference; else the key-server candidate. Then section
 * 7.5: a different key than the active pin is `changed`.
 */
export function selectKey(lookup: KeyLookup | undefined, type: KeyType, pinnedIds: Set<string> = new Set()): RecipientKey {
  const address = lookup?.address ?? "";
  if (!lookup) return { address, status: "checking", chosen: null, pinned: null };
  const all = lookup.candidates.filter((candidate) => candidate.type === type);
  const active = all.filter(isActive);
  const pins = active.filter((candidate) => isPin(candidate, lookup, pinnedIds));
  const fresh = active.filter((candidate) => !isPin(candidate, lookup, pinnedIds));
  const verified = active.find((candidate) => candidate.verified);
  if (verified) return { address, status: "verified", chosen: verified, pinned: null };
  // The server lists the local user's default key first.
  const local = fresh.find((candidate) => candidate.source === "local");
  if (local) return { address, status: "ready", chosen: local, pinned: null };
  let chosen: KeyCandidate | null = null;
  for (const source of ["peer", "contact", "directory", "wkd"] as const) {
    chosen = newest(fresh.filter((candidate) => candidate.source === source));
    if (chosen) break;
  }
  chosen ??= newest(fresh.filter((candidate) => candidate.source === "vks"));
  const pin = pins[0] ?? null;
  if (pin) {
    if (chosen && chosen.fingerprint !== pin.fingerprint) return { address, status: "changed", chosen, pinned: pin };
    return { address, status: "ready", chosen: pin, pinned: null };
  }
  if (chosen) return { address, status: "ready", chosen, pinned: null };
  if (all.length > 0) return { address, status: "expired", chosen: null, pinned: null };
  return { address, status: "missing", chosen: null, pinned: null };
}

export type AutocryptRecommendation = "disable" | "discourage" | "available" | "encrypt";

const DAY = 86_400_000;

/**
 * Level 1 §2.4 for one recipient, from its key and Autocrypt state and the
 * user's own preference (`encryptByDefault` means mutual).
 */
export function autocryptRecommendation(key: RecipientKey, autocrypt: AutocryptState | null, ownMutual: boolean): AutocryptRecommendation {
  if (!key.chosen || (key.status !== "ready" && key.status !== "verified")) return "disable";
  if (!autocrypt) return "available";
  const lastSeen = new Date(autocrypt.lastSeen).getTime();
  const timestamp = new Date(autocrypt.autocryptTimestamp).getTime();
  // A key only from Autocrypt that has not been seen in a header for 35 days is stale.
  if (key.chosen.source === "peer" && timestamp < lastSeen - 35 * DAY) return "discourage";
  if (ownMutual && autocrypt.preferEncrypt === "mutual") return "encrypt";
  return "available";
}

/** The whole message's recommendation: the weakest of its recipients'. */
export function combinedRecommendation(list: AutocryptRecommendation[]): AutocryptRecommendation {
  if (list.length === 0) return "disable";
  const order: AutocryptRecommendation[] = ["disable", "discourage", "available", "encrypt"];
  return list.reduce((worst, item) => (order.indexOf(item) < order.indexOf(worst) ? item : worst), "encrypt" as AutocryptRecommendation);
}
