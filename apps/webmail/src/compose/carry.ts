import { NetworkError } from "@rustpost/jmap-client";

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

/** A download that gets no bytes for this long is given up (rule 11 of the draft). */
export const DOWNLOAD_IDLE_MS = 60_000;

/**
 * Downloads the bytes of a carried part. It is given up when no bytes arrive
 * for `idleMs` (counted from the request until the first ones), however long the whole takes: the parts of a forward download
 * together and share the line, so a time limit for the whole would cut short a
 * download that is slow but moving (rule 11 of the draft). Without a limit, one
 * that stalls would hold the message back for good. `signal` gives it up at
 * once: the part was removed, or the composer is gone. Either way it ends
 * then, whether or not the transport gives up.
 */
export async function downloadPart(url: string, init: RequestInit, signal?: AbortSignal, idleMs = DOWNLOAD_IDLE_MS): Promise<Blob> {
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  const given = new Promise<never>((_resolve, reject) => {
    if (controller.signal.aborted) reject(controller.signal.reason);
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  given.catch(() => {});
  let idle: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(new NetworkError(new Error("no bytes in time"))), idleMs);
  };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let finished = false;
  try {
    wait();
    const response = await Promise.race([fetch(url, { ...init, signal: controller.signal }), given]);
    if (!response.ok) throw new Error(`download failed: ${response.status}`);
    const type = response.headers.get("content-type") ?? "";
    if (!response.body) {
      const blob = await Promise.race([response.blob(), given]);
      finished = true;
      return blob;
    }
    reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), given]);
      if (done) break;
      chunks.push(value as Uint8Array<ArrayBuffer>);
      // Only bytes start the limit again: the headers alone do not.
      wait();
    }
    finished = true;
    return new Blob(chunks, { type });
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener("abort", stop);
    // Given up, or an error answer: the rest of its bytes are not wanted, and nothing else would end it.
    if (!finished) {
      controller.abort();
      void reader?.cancel().catch(() => {});
    }
  }
}
