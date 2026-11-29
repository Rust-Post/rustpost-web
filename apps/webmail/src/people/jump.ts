import type { LetterIndexEntry } from "@rustpost/jmap-client";

/**
 * The alphabetical jump bar's arithmetic (contacts.md 7.1): letters come
 * from `ContactIndex/get` with the query position of their first card, so a
 * jump is a scroll to that position and the list loads the window there.
 */

/** The size of a list window: one `ContactCard/query` page. */
export const PAGE_SIZE = 100;

/** The letter whose cards contain this position, or null (before the first letter, or no index). */
export function letterAt(letters: LetterIndexEntry[], position: number): LetterIndexEntry | null {
  let low = 0;
  let high = letters.length - 1;
  let found: LetterIndexEntry | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const entry = letters[middle]!;
    if (entry.position <= position) {
      found = entry;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/** True when this position is the first card of its letter: the row shows the letter above it. */
export function startsLetter(letters: LetterIndexEntry[], position: number): LetterIndexEntry | null {
  const entry = letterAt(letters, position);
  return entry && entry.position === position ? entry : null;
}

/** The first positions of the pages a visible range needs, aligned to `PAGE_SIZE`. */
export function pagesFor(start: number, end: number, total: number, pageSize = PAGE_SIZE): number[] {
  if (total <= 0 || end < start) return [];
  const first = Math.max(0, Math.floor(start / pageSize) * pageSize);
  const last = Math.min(total - 1, end);
  const pages: number[] = [];
  for (let position = first; position <= last; position += pageSize) pages.push(position);
  return pages;
}

/** A button of the bar: one letter, or a run of letters ("A–C") when the bar is short. */
export interface JumpTarget {
  label: string;
  letters: LetterIndexEntry[];
  /** Where a click scrolls: the first card of the first letter. */
  position: number;
  /** Cards under the button. */
  count: number;
}

/**
 * Fits the letters into `slots` buttons. With room for every letter, one
 * button each; otherwise consecutive letters are merged into runs of nearly
 * equal size, labelled with their first and last letter.
 */
export function jumpTargets(letters: LetterIndexEntry[], slots: number): JumpTarget[] {
  if (letters.length === 0) return [];
  const room = Math.max(1, Math.floor(slots));
  if (letters.length <= room) {
    return letters.map((entry) => ({ label: entry.letter, letters: [entry], position: entry.position, count: entry.count }));
  }
  const size = Math.ceil(letters.length / room);
  const targets: JumpTarget[] = [];
  for (let index = 0; index < letters.length; index += size) {
    const run = letters.slice(index, index + size);
    const first = run[0]!;
    const last = run[run.length - 1]!;
    targets.push({
      label: run.length === 1 ? first.letter : `${first.letter}–${last.letter}`,
      letters: run,
      position: first.position,
      count: run.reduce((sum, entry) => sum + entry.count, 0),
    });
  }
  return targets;
}

/** The target that holds a position, for marking the current one. */
export function targetAt(targets: JumpTarget[], position: number): JumpTarget | null {
  let found: JumpTarget | null = null;
  for (const target of targets) {
    if (target.position <= position) found = target;
    else break;
  }
  return found;
}

/**
 * Type-ahead in the list: the letter that a key press names, matched against
 * the server's letters. Letters are compared accent- and case-insensitively,
 * since the server folds its sort keys (section 2.9).
 */
export function letterForKey(letters: LetterIndexEntry[], key: string): LetterIndexEntry | null {
  if (Array.from(key).length !== 1) return null;
  const folded = foldLetter(key);
  if (!/\p{L}|\p{N}/u.test(key)) return letters.find((entry) => entry.letter === "#") ?? null;
  if (/\p{N}/u.test(key)) return letters.find((entry) => entry.letter === "#") ?? null;
  return letters.find((entry) => foldLetter(entry.letter) === folded) ?? null;
}

function foldLetter(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleUpperCase();
}
