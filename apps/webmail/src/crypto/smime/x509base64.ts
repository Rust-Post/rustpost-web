/** PEM or base64 to DER, without loading PKI.js (the page uses it before the Worker). */
import { fromBase64 } from "../mime/bytes.ts";

export function derFromText(text: string): Uint8Array {
  const pem = /-----BEGIN [^-]+-----([\s\S]*?)-----END [^-]+-----/.exec(text);
  return fromBase64(pem ? pem[1]! : text);
}
