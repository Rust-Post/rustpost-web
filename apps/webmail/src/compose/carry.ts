/**
 * The parts a forwarded or reopened message carries, in the order of the
 * message: its attachments as they come, each image the body shows in its
 * place among them, and then the images the body shows that are not
 * attachments. Rule 10 of the draft lets parts in in this order, so a part
 * never loses its place to one that came after it.
 *
 * `referenced` are the images the body shows, `images` what became of each of
 * them (same index), `file` what a part that is not one of them becomes, or
 * null to leave it out.
 */
export function inMessageOrder<P, T>(attachments: readonly P[], referenced: readonly P[], images: readonly T[], file: (part: P) => T | null): T[] {
  const ordered: T[] = [];
  for (const part of attachments) {
    const index = referenced.indexOf(part);
    const carried = index >= 0 ? images[index] : file(part);
    if (carried !== undefined && carried !== null) ordered.push(carried);
  }
  referenced.forEach((part, index) => {
    if (!attachments.includes(part) && images[index] !== undefined) ordered.push(images[index]!);
  });
  return ordered;
}
