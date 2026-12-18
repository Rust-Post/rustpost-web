/**
 * The parts a forwarded or reopened message carries, in the order of the
 * message: its attachments as they come, each image the body shows in its
 * place among them, and then the images the body shows that are not
 * attachments. Rule 10 of the draft lets parts in in this order, so which
 * of them fit does not depend on how they are listed. (A part whose size
 * turns out other than it said can still find its room taken.)
 *
 * `referenced` are the images the body shows, `images` what became of each of
 * them (same index), `file` what a part that is not one of them becomes, or
 * null to leave it out. `keyOf` tells the same part apart from another: an
 * inline image can be listed both as an attachment and in the body, as two
 * objects. Each part is carried once.
 */
export function inMessageOrder<P, T>(attachments: readonly P[], referenced: readonly P[], images: readonly T[], file: (part: P) => T | null, keyOf: (part: P) => unknown = (part) => part): T[] {
  const ordered: T[] = [];
  const carried = new Set<unknown>();
  const imageOf = new Map<unknown, number>();
  referenced.forEach((part, index) => {
    if (!imageOf.has(keyOf(part))) imageOf.set(keyOf(part), index);
  });
  const carry = (part: P, what: T | null | undefined) => {
    if (carried.has(keyOf(part))) return;
    carried.add(keyOf(part));
    if (what !== undefined && what !== null) ordered.push(what);
  };
  for (const part of attachments) {
    const index = imageOf.get(keyOf(part));
    carry(part, index === undefined ? file(part) : images[index]);
  }
  referenced.forEach((part, index) => carry(part, images[index]));
  return ordered;
}

/**
 * How long the bytes of a carried part may take to arrive: a minute, and a
 * second more for each 100 kB, so that a slow line is not cut short (rule 11
 * of the draft). Without it, a download that stalls would hold the message
 * back for good.
 */
export function downloadTimeLimit(size: number): number {
  return 60_000 + Math.ceil(Math.max(0, size) / 100_000) * 1000;
}
