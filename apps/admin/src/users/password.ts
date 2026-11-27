/** The server's minimum (422 `password.weak` below it). */
export const MIN_PASSWORD_LENGTH = 10;

export type Strength = 0 | 1 | 2 | 3 | 4;

/**
 * A rough strength estimate for the hint under the field: 0 empty, 1 too
 * short for the server, then fair, good, strong. Length counts most.
 */
export function passwordStrength(password: string): Strength {
  if (!password) return 0;
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) return 1;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  const repeats = /(.)\1{3,}/.test(password) || new Set(password).size < length / 3;
  if (repeats) return 2;
  if (length >= 20 || (length >= 14 && classes >= 3)) return 4;
  if (length >= 12 && classes >= 2) return 3;
  return 2;
}

// No look-alikes (0/O, 1/l/I) so a password read aloud or copied by hand works.
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_!@#%+=?";

/** A random password from the browser's CSPRNG (rejection sampling, no bias). */
export function generatePassword(
  length = 20,
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (bytes) => crypto.getRandomValues(bytes),
): string {
  const limit = 256 - (256 % ALPHABET.length);
  let out = "";
  while (out.length < length) {
    for (const byte of random(new Uint8Array(new ArrayBuffer(length * 2)))) {
      if (byte < limit && out.length < length) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}
