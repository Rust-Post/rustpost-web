/**
 * The Mozilla email roots shipped with the webmail (NSS certdata.txt with
 * email trust, MPL-2.0; regenerate with tools/update-smime-roots.mjs). In
 * their own chunk, loaded on the first S/MIME verification.
 */
import { fromBase64 } from "../mime/bytes.ts";
import data from "./roots.generated.json";

export interface ShippedRoot {
  label: string;
  sha256: string;
  der: string;
}

export function shippedRootList(): ShippedRoot[] {
  return (data as { roots: ShippedRoot[] }).roots;
}

export function shippedRoots(): Uint8Array[] {
  return shippedRootList().map((root) => fromBase64(root.der));
}
