/** The reading pipeline's view of the crypto store: own keys, lookups, anchors. */
import type { CryptoStore } from "../store.ts";
import { fromBase64 } from "../mime/bytes.ts";
import type { OwnPgpKey, ReadDeps, SignerCandidate } from "./pipeline.ts";

const ownKeyIds = new WeakMap<CryptoStore, Map<string, Promise<OwnPgpKey>>>();
const inspected = new Map<string, Promise<{ emails: string[]; userIds: string[] }>>();

export function readDepsFor(store: CryptoStore): ReadDeps {
  let cache = ownKeyIds.get(store);
  if (!cache) {
    cache = new Map();
    ownKeyIds.set(store, cache);
  }
  const keyCache = cache;
  return {
    crypto: store.crypto,
    ownOpenpgp: async () => {
      await store.load();
      return Promise.all(
        store.ownKeys("openpgp").map((key) => {
          let entry = keyCache.get(key.fingerprint + key.publicKey.length);
          if (!entry) {
            entry = store.crypto.call("inspectOpenpgp", { data: key.publicKey }).then((result) => ({ fingerprint: key.fingerprint, keyIds: result.keys[0]?.info.keyIds ?? [], userIds: key.userIds }));
            keyCache.set(key.fingerprint + key.publicKey.length, entry);
          }
          return entry;
        }),
      );
    },
    ownSmime: () => store.ownKeys("smime").map((key) => ({ fingerprint: key.fingerprint, der: fromBase64(key.publicKey), subject: key.userIds[0] ?? "" })),
    isUnlocked: (fingerprint) => store.isUnlocked(fingerprint),
    signerKeys: async (address, type) => {
      const found = await store.lookup([address], false);
      let lookup = found.get(address.toLowerCase());
      // Nothing known locally: ask the remote sources too (WKD), as the composer does.
      if (!lookup?.candidates.some((candidate) => candidate.type === type)) lookup = (await store.lookup([address], true)).get(address.toLowerCase());
      return (lookup?.candidates ?? []).filter((candidate) => candidate.type === type) as SignerCandidate[];
    },
    keysByFingerprint: async (fingerprints) => (await store.lookupFingerprints(fingerprints)).flatMap((lookup) => lookup.candidates) as SignerCandidate[],
    anchors: () => store.trustAnchors(),
    trustedCertificates: (address) =>
      store
        .getState()
        .peers.filter((peer) => peer.type === "smime" && peer.verified && peer.email === address.toLowerCase())
        .map((peer) => fromBase64(peer.publicKey)),
    intermediates: () =>
      store
        .getState()
        .peers.filter((peer) => peer.type === "smime")
        .flatMap((peer) => peer.chain.map(fromBase64)),
    inspectPgp: (publicKey) => {
      let entry = inspected.get(publicKey);
      if (!entry) {
        entry = store.crypto.call("inspectOpenpgp", { data: publicKey }).then((result) => ({ emails: result.keys[0]?.info.emails ?? [], userIds: result.keys[0]?.info.userIds ?? [] }));
        inspected.set(publicKey, entry);
      }
      return entry;
    },
  };
}
