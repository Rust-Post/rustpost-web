/**
 * A model test of DraftController's rules (see its doc comment): a fake server
 * answers in any order, late, or never, before or after it acted, while a
 * person writes, attaches, sends, discards and closes.
 *
 * The person's message is kept here, apart from the controller's state, so a
 * part the controller forgets is noticed.
 */
import { MethodError, ProblemError, type JmapClient, type KeyType } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { inputFor } from "../crypto/compose/protectedHooks.ts";
import { identities } from "../mock/data.ts";
import { recipient } from "./addresses.ts";
import { encodedPart, protectedSize } from "../crypto/sendLimits.ts";
import { DEFAULT_MAX_UPLOAD, DraftController, PROGRESS_MS, UPLOAD_IDLE_MS, type CloseOutcome, type DraftAttachment, type ProtectedHooks } from "./draft.ts";
import { inlineCids, prepareEmailHtml } from "./html.ts";

const SEEDS = 500;
const STEPS = 40;
/** What the parts of one message may add up to (rule 10), and the size of a big file. */
const LIMIT = 70_000_000;
/** Uploads at once: few, so that some wait their turn (rule 11). */
const SLOTS = 2;
const BIG = 30_000_000;
/** Encrypted drafts the controller asked to save over the estimate, with the parts the reopened draft held. */
let heldSaved = 0;
/** Encrypted drafts refused once built, as too large. */
let builtTooLarge = 0;

/** A part that, with a one-byte image, makes an encrypted message of `type` just over the limit by the estimate. */
function overEstimate(type: KeyType): number {
  const size = (bytes: number) => protectedSize(encodedPart(bytes, "carried.pdf") + encodedPart(1, "carried.png"), { encrypt: true, type });
  let low = 1;
  let high = DEFAULT_MAX_UPLOAD;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size(middle) <= DEFAULT_MAX_UPLOAD + 200_000) low = middle;
    else high = middle - 1;
  }
  if (size(low) <= DEFAULT_MAX_UPLOAD) throw new Error("the part is not over the limit by the estimate");
  return low;
}
/** A file that says it has `size` bytes, without them. */
const fakeBlob = (size: number, type = "application/octet-stream") => Object.defineProperty(new Blob(["x"], { type }), "size", { value: size });
/** What the blobs of a create add up to: the fake server names a blob after its size. */
const sizeOf = (create: Create) => create.attachments.reduce((sum, part) => sum + Number(part.blobId.slice(1)), 0);

function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, pick: <T>(list: T[]): T => list[Math.floor(next() * list.length)]! };
}

const mismatch = () => new MethodError("X/set", "c0", { type: "stateMismatch" });

const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

/** What a message holds: its text, its files by name and its images by Content-ID. */
interface Content {
  text: string;
  files: string[];
  images: string[];
}

const same = (a: Content, b: Content) => JSON.stringify(a) === JSON.stringify(b);

function contentOf(html: string, attachments: { name: string; inline: boolean; cid?: string | null }[]): Content {
  const images = [...html.matchAll(/cid:([^"]+)"/g)].map((match) => match[1]!).sort();
  return {
    text: /text \d+/.exec(html)?.[0] ?? "",
    files: attachments.filter((part) => !part.inline).map((part) => part.name).sort(),
    // An image counts when both the body and its part are there.
    images: images.filter((cid) => attachments.some((part) => part.inline && part.cid === cid)),
  };
}

/** A request on its way: the server acts on it (once), then the answer arrives. */
interface Flight {
  label: string;
  acted: boolean;
  act: () => void;
  answer: () => void;
  lose: () => void;
}

class World {
  flights: Flight[] = [];
  /** The uploads the composer still waits for: their promise has not settled. */
  uploads: { onProgress?: (loaded: number, total: number) => void; size: number }[] = [];
  /** Requests whose answer was lost before the server acted: they can still arrive. */
  late: Flight[] = [];
  /** Uploads larger than this are refused with a 413, as a proxy in front of the server may do below the size it announces. */
  proxyLimit = Infinity;
  /** The name of the part each file's bytes belong to. */
  names = new WeakMap<Blob, string>();
  /** The parts whose upload the composer heard refused with a 413. */
  refusedLarge = new Set<string>();
  /** How much smaller an encrypted message is than its estimate, which is never below it. */
  slack = 0;
  /** What the body grew beyond what the estimate allows for it (crypto/sendLimits.ts). */
  bodyBytes = 0;
  /** The reopened draft: stored encrypted with this type, it held these parts in one upload. */
  held: { type: KeyType; names: Set<string> } | null = null;
  /** The server's record of what it sent. */
  submissions: { id: string; emailId: string }[] = [];
  drafts = new Map<string, Content>();
  /** Files and images that were stored once and that nobody took out since: some draft has to hold them (rule 5). */
  owed = new Set<string>();
  #takenOut = new Set<string>();
  sent: { id: string; content: Content; expected: Content }[] = [];
  trace: string[] = [];
  #ids = 0;

  constructor(
    readonly expected: () => Content,
    /** Whether the server says no to what it was just asked to store or submit. */
    readonly refuses: () => boolean,
    /** Whether the server fails after it sent a message. */
    readonly breaks: () => boolean,
  ) {}

  submitted(emailId: string) {
    this.submissions.push({ id: `S${this.submissions.length}`, emailId });
  }

  /** The state of the record of what was sent, and that of the mail. */
  get state(): string {
    return `s${this.submissions.length}`;
  }
  #changes = 0;
  get mailState(): string {
    return `e${this.#changes}`;
  }

  newId(): string {
    return `D${++this.#ids}`;
  }

  /** What the composer showed when each version was stored. */
  shown = new Map<string, Content>();

  /** A submission that gets to the server. It sends any email that is there, in Drafts or not. */
  submit(id: string, ifInState: string, expected: Content): { created: { s1: object } } | { notCreated: { s1: { type: string } } } | Error {
    if (ifInState !== this.state) return mismatch();
    const before = this.sent.find((message) => message.id === id);
    const content = this.drafts.get(id) ?? before?.content;
    if (!content || this.refuses()) return { notCreated: { s1: { type: "forbiddenToSend" } } };
    if (before) this.failures.push("the same email was sent twice");
    this.submitted(id);
    this.sent.push({ id, content, expected });
    this.drafts.delete(id); // moved to Sent
    this.#changes++;
    return { created: { s1: {} } };
  }

  /** Broken rules seen by the server. */
  failures: string[] = [];

  request<T>(label: string, act: () => T, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      let value: T;
      let failure: unknown;
      const flight: Flight = {
        label,
        acted: false,
        act: () => {
          flight.acted = true;
          try {
            value = act();
          } catch (error) {
            failure = error;
          }
        },
        answer: () => (failure ? reject(failure as Error) : resolve(value)),
        lose: () => reject(new TypeError("network")),
      };
      // An aborted request may still reach the server, so it stays on its way.
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      this.flights.push(flight);
    });
  }

  store(content: Content): string {
    const id = this.newId();
    this.#changes++;
    this.drafts.set(id, content);
    // What the person took out before the server stored it is not missed.
    for (const part of [...content.files, ...content.images]) if (!this.#takenOut.has(part)) this.owed.add(part);
    return id;
  }

  takeOut(part: string) {
    this.#takenOut.add(part);
    this.owed.delete(part);
  }

  /** Versions that were on their way out when the person had taken parts out of the message. */
  doomed = new Set<string>();

  /** Undo: it is missed again if a draft has it that is there to stay. */
  bringBack(part: string) {
    this.#takenOut.delete(part);
    if ([...this.drafts].some(([id, draft]) => !this.doomed.has(id) && (draft.files.includes(part) || draft.images.includes(part)))) this.owed.add(part);
  }

  destroy(ids: string[]) {
    for (const id of ids) {
      if (this.sent.some((message) => message.id === id)) this.failures.push("the sent message was destroyed");
      this.drafts.delete(id);
      this.#changes++;
    }
    return ids;
  }
}

type Create = { bodyValues: { html: { value: string } }; attachments: { blobId: string; name: string; disposition: string; cid?: string }[] };
const stored = (create: Create) => contentOf(create.bodyValues.html.value, create.attachments.map((part) => ({ ...part, inline: part.disposition === "inline" })));

function fakeClient(world: World, encrypting: () => boolean) {
  const emailSet = (args: { create?: { d1: Create }; destroy?: string[] }) => {
    const content = args.create ? stored(args.create.d1) : null;
    // As the real server: the parts of one message have a limit (rule 10).
    const tooLarge = args.create ? sizeOf(args.create.d1) > LIMIT : false;
    const shown = world.expected();
    return () => {
      if (tooLarge) {
        world.failures.push(`the server was asked to store ${sizeOf(args.create!.d1)} bytes of parts`);
        return { destroyed: world.destroy(args.destroy ?? []), notCreated: { d1: { type: "tooLarge" } } };
      }
      const created = content && !world.refuses() ? { d1: { id: world.store(content) } } : undefined;
      if (created) world.shown.set(created.d1.id, shown);
      // As the real server: a refused create does not keep it from destroying.
      const destroyed = world.destroy(args.destroy ?? []);
      return { created, destroyed, notCreated: content && !created ? { d1: { type: "overQuota" } } : undefined };
    };
  };
  const inTheClear = (what: string) => {
    if (encrypting()) world.failures.push(`${what} of an encrypted message in the clear`);
  };
  return {
    upload: (blob: Blob, _type: string, options: { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void }) => {
      inTheClear("upload");
      // Rule 10: a part larger than one upload is refused before it is uploaded.
      if (blob.size > DEFAULT_MAX_UPLOAD) world.failures.push(`an upload of ${blob.size} bytes`);
      const upload = { onProgress: options.onProgress, size: blob.size };
      world.uploads.push(upload);
      const answer = world.request(
        "upload",
        () => {
          if (blob.size > world.proxyLimit) throw new ProblemError(413, {}, null);
          return { blobId: `B${blob.size}`, size: blob.size };
        },
        options.signal,
      );
      // A 413 the composer hears: an aborted upload answers AbortError instead, whatever the server said.
      answer.catch((error: unknown) => {
        if (error instanceof ProblemError && error.status === 413) world.refusedLarge.add(world.names.get(blob) ?? "?");
      });
      // Over for the composer when it settles, answered, lost or aborted: an aborted one may still reach the server.
      const over = () => void world.uploads.splice(world.uploads.indexOf(upload), 1);
      answer.then(over, over);
      return answer;
    },
    call: (name: string, args: Parameters<typeof emailSet>[0] & { ids: string[] | null; ifInState?: string }) => {
      if (name === "Email/get") return world.request("find", () => ({ state: world.mailState, list: args.ids!.filter((id) => world.drafts.has(id)).map((id) => ({ id, mailboxIds: { Mdrafts: true } })) }));
      if (name === "EmailSubmission/get") return world.request("look", () => ({ state: world.state, list: args.ids ? [] : [...world.submissions] }));
      if (args.create) inTheClear("draft");
      for (const id of args.destroy ?? []) world.doomed.add(id);
      const act = emailSet(args);
      return world.request(args.create ? "save" : "destroy", () => {
        if (args.ifInState !== undefined && args.ifInState !== world.mailState) throw mismatch();
        return act();
      });
    },
    batch: () => {
      let submit: { ifInState: string; create: { s1: { emailId: string } } };
      return {
        call: (_name: string, args: typeof submit) => (submit = args),
        send: () => {
          inTheClear("send");
          const id = submit.create.s1.emailId;
          const expected = world.shown.get(id)!;
          return world.request("send", () => {
            const answer = world.submit(id, submit.ifInState, expected);
            const broken = "created" in answer && world.breaks();
            return {
              get: () => {
                if (broken) throw new Error("serverFail");
                if (answer instanceof Error) throw answer;
                return answer;
              },
              implicit: () => ("created" in answer ? { updated: { [id]: null } } : undefined),
            };
          });
        },
      };
    },
  };
}

function fakeProtected(world: World): ProtectedHooks {
  const snapshot = (controller: DraftController) => {
    const input = inputFor(controller, () => "Mdrafts");
    return contentOf(prepareEmailHtml(input.html, inlineCids(input.attachments)).html, input.attachments);
  };
  /**
   * Rule 10: a signed or encrypted message is one upload, and the server takes none larger than its limit. It is
   * asked for by the estimate; a draft is asked for over it only with the parts the reopened draft held, encrypted
   * the same way. Answers the real size.
   */
  const fits = (controller: DraftController, encrypt: boolean, draft = false) => {
    const input = inputFor(controller, () => "Mdrafts");
    const { cids } = prepareEmailHtml(input.html, inlineCids(input.attachments));
    const parts = input.attachments.filter((part) => !part.inline || cids.has(part.cid ?? ""));
    const encoded = parts.reduce((sum, part) => sum + encodedPart(part.size, part.name), 0);
    const size = protectedSize(encoded, { encrypt, type: input.type });
    const held = draft && world.held?.type === input.type && parts.every((part) => world.held!.names.has(part.name));
    if (size > DEFAULT_MAX_UPLOAD && held) heldSaved++;
    if (size > DEFAULT_MAX_UPLOAD && !held) world.failures.push(`the server was asked to take a ${encrypt ? "n encrypted" : " signed"} message of about ${size} bytes`);
    return encrypt ? size - world.slack + world.bodyBytes : size;
  };
  return {
    save: (controller) => {
      // Built, it is refused when it really is too large (crypto/send.ts): it is not uploaded then.
      if (fits(controller, true, true) > DEFAULT_MAX_UPLOAD) {
        builtTooLarge++;
        return Promise.resolve({ ok: false as const, error: { type: "tooLarge" } });
      }
      const content = snapshot(controller);
      return world.request("encrypted save", () =>
        world.refuses() ? { ok: false as const, error: { type: "overQuota" } } : { ok: true as const, draftId: world.store(content) },
      );
    },
    send: (controller, _signal, asked) => {
      fits(controller, controller.getState().encrypt);
      // Imported already: what remains is to submit it.
      const id = world.newId();
      world.drafts.set(id, snapshot(controller));
      const expected = world.expected();
      return world
        .request("encrypted send", () => {
          const answer = world.submit(id, asked, expected);
          if ("created" in answer) return { ok: true as const, emailId: id };
          world.drafts.delete(id);
          return answer instanceof Error ? { ok: false as const, error: answer } : { ok: false as const, setError: answer.notCreated.s1 };
        })
        .catch((error: unknown) => ({ ok: false as const, error, imported: { main: id, submitted: [{ emailId: id, to: [] }] } }));
    },
  };
}

/** Runs one random story. Throws at the first broken rule. */
async function run(seed: number, stats: Record<string, number>) {
  const rng = random(seed);
  // In half of the stories nothing fails for good, so that they end without a failed attachment:
  // removing one is a change, which saves the draft again and would hide what an earlier save lacked.
  const calm = seed % 2 === 0;
  // The person's message.
  let text = "";
  let texts = 0;
  let files: string[] = [];
  let images: { cid: string; src: string }[] = [];
  let deleted: { cid: string; src: string }[] = [];
  const content = (): Content => ({ text, files: [...files].sort(), images: images.map((image) => image.cid).sort() });
  const htmlNow = () => `<p>${text}</p>${images.map(({ cid, src }) => `<img src="${src}" data-cid="${cid}">`).join("")}`;

  let healthy = false;
  const world = new World(content, () => !healthy && rng.chance(0.15), () => !healthy && !calm && rng.chance(0.15));
  // In some stories that are not calm, the server takes no big file in one upload, below what it announces.
  if (!calm && rng.chance(0.5)) world.proxyLimit = BIG - 1;
  /** The timers that are set: autosave, the time limit of each upload, the progress that is shown. */
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let handles = 0;
  const reopened = rng.chance(0.4);
  const forwarded = !reopened && rng.chance(0.5);
  // A reopened draft that is encrypted was stored encrypted, with its type; often its parts are near the limit of
  // one upload, over it by the estimate but not by their real size.
  const encrypted = rng.chance(reopened ? 0.5 : 0.2);
  const startType: KeyType = rng.pick(["openpgp", "smime"]);
  const nearLimit = reopened && encrypted && rng.chance(0.8);
  world.slack = nearLimit ? rng.pick([300_000, 900_000]) : rng.pick([0, 300_000, 900_000]);
  if (reopened || forwarded) {
    text = "text 0";
    files = ["carried.pdf"];
    images = [{ cid: "carried@rustpost", src: "blob:x/carried" }];
  }
  /** What forwarded parts said they were: one can turn out larger, or smaller, when its bytes arrive. */
  const announced = new Map<string, number>();
  /** The size of the bytes of the forwarded parts that arrived. */
  const downloaded = new Map<string, number>();
  const original = reopened ? world.store(content()) : null;
  // A message that was sent can be put back into Drafts; others were sent too.
  world.submitted("D99");
  if (original && rng.chance(0.3)) world.submitted(original);
  const controller: DraftController = new DraftController(
    {
      client: fakeClient(world, () => controller.getState().encrypt) as unknown as JmapClient,
      accountId: "A1",
      mailbox: (role) => `M${role}`,
      identities: () => identities(),
      maxAttachmentsBytes: LIMIT,
      maxConcurrentUploads: SLOTS,
      protected: fakeProtected(world),
      timers: {
        setTimeout: (fn, ms) => (timers.set(++handles, { fn, ms }), handles),
        clearTimeout: (handle) => void timers.delete(handle as number),
      },
    },
    { to: [recipient({ name: null, email: "ana@example.org" })], html: htmlNow(), draftId: original, encrypt: encrypted, cryptoType: startType },
  );
  if (reopened || forwarded) {
    // A forwarded message can carry more than one message may hold; a reopened draft cannot.
    const sizes = forwarded && !calm && rng.chance(0.7) ? [45_000_000, 45_000_000] : nearLimit ? [overEstimate(startType), 1] : [1, 1];
    // The size a part says is not always the size of its bytes; the parts of a decrypted draft are here already.
    // The second one, which waits for room, more often turns out smaller: then it fits after all.
    const actual = (size: number, waits = false) =>
      size === 1 || reopened ? size : size + rng.pick(waits ? [0, -30_000_000, -30_000_000, 20_000_000] : [0, -20_000_000, -30_000_000, 20_000_000]);
    const bytes = (name: string, size: number) => {
      const real = actual(size, name === "carried.png");
      const download = world.request(`download ${name}`, () => {
        const blob = real === 1 ? new Blob(["x"]) : fakeBlob(real);
        world.names.set(blob, name);
        return blob;
      });
      // Once its bytes are here, they say how large the part is (rule 10).
      download.then(
        (blob) => downloaded.set(name, blob.size),
        () => {},
      );
      return download;
    };
    announced.set("carried.pdf", sizes[0]!).set("carried.png", sizes[1]!);
    if (reopened && encrypted) world.held = { type: startType, names: new Set(["carried.pdf", "carried.png"]) };
    controller.addPending(
      [
        { name: "carried.pdf", type: "application/pdf", size: sizes[0]!, bytes: bytes("carried.pdf", sizes[0]!) },
        { name: "carried.png", type: "image/png", size: sizes[1]!, inline: true, cid: "carried@rustpost", previewUrl: "blob:x/carried", bytes: bytes("carried.png", sizes[1]!) },
      ],
      world.held?.type,
    );
    const refused = controller.getState().attachments.filter((attachment) => attachment.error === "overTotal").length;
    // In order, each one that fits after the ones before it (rule 10); encrypted, the message is about twice its parts.
    const { encrypt, cryptoType } = controller.getState();
    const kept: { size: number; name: string }[] = [];
    sizes.forEach((size, index) => {
      const next = [...kept, { size, name: ["carried.pdf", "carried.png"][index]! }];
      const encoded = next.reduce((sum, part) => sum + encodedPart(part.size, part.name), 0);
      // What the draft holds decides; the parts the reopened draft held, it holds (rule 10).
      const estimated = encrypt && !world.held && protectedSize(encoded, { encrypt, type: cryptoType }) > DEFAULT_MAX_UPLOAD;
      if (next.reduce((sum, part) => sum + part.size, 0) <= LIMIT && !estimated) kept.push(next.at(-1)!);
    });
    if (refused !== sizes.length - kept.length) throw new Error(`seed ${seed}: ${refused} carried parts refused, of sizes ${sizes.join(", ")}`);
  }

  let touched = false;
  /** The type the person chose last: that of the reopened draft until they switch. */
  let chosenType = startType;
  let gone = false; // sent or discarded: closing owes nothing
  let closed = false;
  let discarded = false;
  let sentBefore = 0;
  let told = 0; // how often the person heard that it went out without the last changes
  const failures: string[] = [];
  const note = (line: string) => world.trace.push(line);
  /** Where a version is: in Drafts, or in Sent when the answer to sending it was lost. */
  const versionOf = (id: string | null) => world.drafts.get(id ?? "") ?? world.sent.find((message) => message.id === id)?.content;
  const list = () => controller.getState().attachments;
  /** The parts that came in at some point, and the ones that waited, as of the last check. */
  const cameIn = new Set<string>();
  let waiting = new Set<string>();
  /** The parts may be over the limit: the person brought an image back. */
  let overAllowed = false;
  /** Sign and Encrypt as of the last check. */
  let protectedAs = "";
  /** Whether a part goes out with the message as the person sees it: a file, or an image in the body. */
  const goesOut = (part: DraftAttachment) => !part.inline || images.some(({ cid }) => cid === part.cid);
  /** Rule 10, worked out here: what came in and goes out. */
  const counted = () =>
    list()
      .filter((part) => part.status !== "error" && goesOut(part))
      .reduce((sum, part) => sum + part.size, 0);
  /** What came in and goes out; with `said`, a part larger than it said at the size it said. */
  type Out = { size: number; name: string };
  const sizesOut = (said = false): Out[] =>
    list()
      .filter((part) => part.status !== "error" && goesOut(part))
      .map((part) => ({ name: part.name, size: said ? Math.min(part.size, announced.get(part.name) ?? part.size) : part.size }));
  /** Signed or encrypted, the message is one upload built from the parts. */
  const protection = () => {
    const { sign, encrypt, cryptoType } = controller.getState();
    return sign || encrypt ? { encrypt, type: cryptoType } : null;
  };
  const sealedOf = (parts: Out[], how = protection()) =>
    how ? protectedSize(parts.reduce((sum, part) => sum + encodedPart(part.size, part.name), 0), how) : null;
  const raw = (parts: Out[]) => parts.reduce((sum, part) => sum + part.size, 0);
  /** Rule 10: these parts are more than the server takes, by themselves or in the one upload of a protected message. */
  const tooMuch = (parts: Out[]) => raw(parts) > LIMIT || (sealedOf(parts) ?? 0) > DEFAULT_MAX_UPLOAD;
  /** What the draft holds: signed only, it is stored unsigned; encrypted, it is one upload too. */
  const holding = () => {
    const { encrypt, cryptoType } = controller.getState();
    return encrypt ? { encrypt, type: cryptoType } : null;
  };
  /** The reopened draft held all of these, encrypted as the draft is now, in one upload the server took. */
  const wasHeld = (parts: Out[]) => world.held !== null && holding()?.type === world.held.type && parts.every((part) => world.held!.names.has(part.name));
  /** Rule 10: these parts are more than the draft can hold: then a part that would take them over waits. */
  const tooMuchToHold = (parts: Out[]) => raw(parts) > LIMIT || (!wasHeld(parts) && (sealedOf(parts, holding()) ?? 0) > DEFAULT_MAX_UPLOAD);

  const type = () => {
    text = `text ${++texts}`;
    touched = true;
    controller.update({ html: htmlNow() });
  };
  const add = (inline: boolean, size = 1) => {
    touched = true;
    const name = `f${list().length}-${++texts}.png`;
    const before = counted();
    const out = sizesOut();
    const blob = size === 1 ? new Blob(["x"], { type: "image/png" }) : fakeBlob(size, "image/png");
    world.names.set(blob, name);
    const [added] = controller.addFiles([{ blob, name, type: "image/png" }], inline);
    // Rule 10: refused when it is added, exactly when it would take the parts over the limit.
    const over = size <= controller.maxUploadBytes && tooMuchToHold([...out, { size, name }]);
    if (over) stats.overTotal = (stats.overTotal ?? 0) + 1;
    // Once discarded, the controller hears no more of the body: there is nothing to decide against.
    if (!discarded && (added!.error === "overTotal") !== over) failures.push(`${name} of ${size} bytes after ${before}: ${added!.error ?? added!.status}, over the limit: ${over}`);
    if (added!.inline) {
      // The composer puts it into the body, which reports the new HTML.
      images.push({ cid: added!.cid!, src: `blob:x/${added!.key}` });
      controller.update({ html: htmlNow() });
    } else files.push(name);
  };
  const deleteImage = (cid: string) => {
    touched = true;
    deleted.push(...images.filter((image) => image.cid === cid));
    images = images.filter((image) => image.cid !== cid);
    world.takeOut(cid);
    controller.update({ html: htmlNow() });
  };
  /** Brings back an image whose attachment is still there. */
  const undo = () => {
    const [back] = deleted.filter(({ cid }) => list().some((attachment) => attachment.cid === cid));
    if (!back) return;
    touched = true;
    overAllowed = true;
    deleted = deleted.filter((image) => image !== back);
    images.push(back);
    world.bringBack(back.cid);
    controller.update({ html: htmlNow() });
  };
  const remove = (attachment: DraftAttachment, fromBody: boolean) => {
    touched = true;
    if (attachment.inline && fromBody) deleteImage(attachment.cid!);
    files = files.filter((name) => attachment.inline || name !== attachment.name);
    world.takeOut(attachment.inline ? attachment.cid! : attachment.name);
    controller.removeAttachment(attachment.key);
  };
  /** Rule 12: what the person was told about the parts, until nothing holds the message (or closing it) back. */
  let telling: { closing: boolean } | null = null;
  let lastTold: string | null = null;
  /** While the person does one thing, only how it ends counts: it must not seem over halfway. */
  let acting = false;
  const judge = () => {
    if (!acting && telling && controller.unfinished(telling.closing) === null) telling = null;
  };
  controller.subscribe(judge);
  const tell = (problem: string | null, closing: boolean) => {
    if (problem !== "uploading" && problem !== "attachmentFailed" && problem !== "tooLarge") return;
    telling = { closing };
    controller.setNotice({ problem, closing });
  };
  const checkClosed = (outcome: CloseOutcome) => {
    if (!outcome.ok) {
      if ("problem" in outcome) tell(outcome.problem, true);
      stats.refused = (stats.refused ?? 0) + 1;
      if ("problem" in outcome && outcome.problem === "alreadySent") told++;
      if (!touched && !("problem" in outcome && outcome.problem === null)) failures.push("closing is refused although nobody changed anything");
      // Signed only, the draft is stored unsigned: closing is refused as too large only when the draft cannot hold it.
      if ("problem" in outcome && outcome.problem === "tooLarge" && !list().some((part) => part.error === "overTotal" && goesOut(part)) && !tooMuchToHold(sizesOut())) failures.push("closing is refused as too large although the draft holds everything");
      return;
    }
    if (outcome.untold) {
      // What the server sent, as the composer shows it.
      if (!world.sent.some((message) => same(message.content, content()))) failures.push(`closing says ${JSON.stringify(content())} was sent, which was not`);
      gone = true;
    }
    if (outcome.sent && !gone) failures.push("closing says the message was sent, sending does not");
    closed = true;
    stats.closed = (stats.closed ?? 0) + 1;
    if (gone || discarded) return;
    const draft = versionOf(controller.getState().draftId);
    const now = content();
    if (reopened && !touched && !world.drafts.has(original!)) failures.push("closing an untouched draft replaced it");
    if (!touched || !(now.text || now.files.length || now.images.length)) return;
    if (!draft || !same(draft, now)) failures.push(`closed with ${JSON.stringify(now)}, stored ${JSON.stringify(draft)}`);
  };
  const close = () =>
    void controller.close().then(checkClosed, (error) => {
      failures.push(`close threw ${String(error)}`);
    });
  const discard = () => {
    if (!rng.chance(0.1) || discarded) return;
    stats.discarded = (stats.discarded ?? 0) + 1;
    discarded = true;
    sentBefore = world.sent.length + [...world.flights, ...world.late].filter((flight) => flight.label.endsWith("send")).length;
    controller.discard().catch(() => {});
  };
  const send = () => {
    const shown = content();
    const before = world.sent.length;
    const under = controller.getState().sending; // a send before this one is on its way
    void controller.send().then((outcome) => {
      if (outcome.ok) gone = true;
      if ("problem" in outcome && outcome.problem === "alreadySent") told++;
      if ("problem" in outcome) tell(outcome.problem, false);
      if ("problem" in outcome && outcome.problem === "tooLarge") stats.refusedTooLarge = (stats.refusedTooLarge ?? 0) + 1;
      const went = outcome.ok ? world.sent.findLast(({ id }) => id === outcome.emailId) : undefined;
      if (outcome.ok && !discarded && !same(went!.content, content())) failures.push(`the composer closes with ${JSON.stringify(content())}, sent ${JSON.stringify(went!.content)}`);
      // Sent now, as it was shown, or without knowing it before, and not changed since.
      if (outcome.ok && !under && !discarded && world.sent.length === before && !same(world.sent.at(-1)?.content ?? { text: "", files: [], images: [] }, shown)) failures.push(`said to be sent: ${JSON.stringify(shown)}, which was not`);
      // What could not be stored is to be saved like any change.
      else if ("setError" in outcome || "error" in outcome) touched = true;
      stats[outcome.ok ? "sent" : "notSent"] = (stats[outcome.ok ? "sent" : "notSent"] ?? 0) + 1;
    }, (error) => {
      failures.push(`send threw ${String(error)}`);
    });
  };

  const check = () => {
    if (discarded && world.sent.length > sentBefore) failures.push("sent after it was discarded");
    for (const part of gone || discarded || world.sent.length > 0 ? [] : world.owed) {
      if (![...world.drafts.values()].some((draft) => draft.files.includes(part) || draft.images.includes(part))) failures.push(`no draft holds ${part} any more`);
    }
    if (world.sent.length > 1 + told) failures.push("sent twice");
    for (const { content: went, expected } of world.sent) {
      if (!same(went, expected)) failures.push(`sent ${JSON.stringify(went)}, shown ${JSON.stringify(expected)}`);
    }
    // Rule 10: what is over the limit is not sent or closed, and says why.
    // Rule 10. A part that came in stays in; one that waited and comes in is counted.
    for (const part of list()) {
      if (part.error === "overTotal" && part.status !== "error") failures.push(`${part.name} waits for room and is ${part.status}`);
      if (part.error === "overTotal" && cameIn.has(part.key)) failures.push(`${part.name} came in, and waits again`);
      if (part.error !== "overTotal" && waiting.has(part.key)) stats.admitted = (stats.admitted ?? 0) + 1;
      if (part.error !== "overTotal" && waiting.has(part.key) && (downloaded.get(part.name) ?? Infinity) < announced.get(part.name)!) stats.shrunkIn = (stats.shrunkIn ?? 0) + 1;
      if (part.status !== "error") cameIn.add(part.key);
      // One that failed is out: tried again, or kept here by Encrypt, it waits like any other.
      if (part.status === "error" && part.error !== "overTotal") cameIn.delete(part.key);
    }
    waiting = new Set(list().filter((part) => part.error === "overTotal").map((part) => part.key));
    // Whatever goes out and fits came in, in order: nothing waits that there is room for. Once the composer
    // is over (closed, sent, discarded), it decides nothing more.
    const held = sizesOut();
    for (const part of closed || gone || discarded ? [] : list()) {
      // A part whose bytes are here is as large as they are, whatever it said.
      const size = downloaded.get(part.name) ?? part.size;
      if (part.error !== "overTotal" || !goesOut(part)) continue;
      if (tooMuchToHold([...held, { size, name: part.name }])) continue;
      failures.push(`${part.name} waits, although its ${size} bytes fit after ${held.map((out) => out.size).join(" + ")}`);
      held.push({ size, name: part.name });
    }
    // Each waiting part says which limit it would pass after what came in, as the draft holds it; an image out
    // of the body that would fit waits only to be back. What the composer tells of the size, and which limit
    // holds the message back, are the ones worked out here.
    if (!closed && !gone && !discarded) {
      const sizesIn = sizesOut();
      const whyOf = (part: DraftAttachment) => {
        const after = [...sizesIn, { size: part.size, name: part.name }];
        if (raw(after) > LIMIT) return "message";
        if (tooMuchToHold(after)) return "upload";
        return goesOut(part) ? "message" : "body";
      };
      for (const part of list()) {
        if (part.error === "overTotal" && part.waitsFor !== whyOf(part)) failures.push(`${part.name} waits for the limit of the ${part.waitsFor ?? "?"}, not of the ${whyOf(part)}`);
      }
      const first = list().find((part) => part.error === "overTotal" && goesOut(part));
      const passes = first ? (whyOf(first) === "upload" ? "upload" : "message") : raw(sizesIn) > LIMIT ? "message" : tooMuch(sizesIn) ? "upload" : null;
      if (controller.passes() !== passes) failures.push(`the composer says the ${controller.passes()} limit holds the message back, not the ${passes}`);
      const measure = controller.measure();
      if (measure.over !== (passes !== null)) failures.push(`the composer says the parts are${measure.over ? "" : " not"} over, the limit passed is ${passes}`);
      if (passes !== null && (measure.of === "message") !== (passes === "message")) failures.push(`the composer tells the size of the ${measure.of}, while the ${passes} limit holds it back`);
      if (passes === "upload") stats.passesUpload = (stats.passesUpload ?? 0) + 1;
      if (list().some((part) => part.waitsFor === "body" && part.error === "overTotal")) stats.waitsForBody = (stats.waitsForBody ?? 0) + 1;
    }
    // The total the composer shows is the one worked out here.
    // Once it is over (discarded, sent), the controller's state stays as it was.
    if (!discarded && !gone && controller.getState().attachedBytes !== counted()) failures.push(`the composer shows ${controller.getState().attachedBytes} bytes of parts, they add up to ${counted()}`);
    if (!discarded && !gone && controller.getState().protectedBytes !== sealedOf(sizesOut())) failures.push(`the composer shows a protected message of ${controller.getState().protectedBytes} bytes, not ${sealedOf(sizesOut())}`);
    // Nothing comes in that there is no room for. Only bringing an image back, or a part larger than it said
    // (by as much as it grew), can take the parts over.
    // Sign or Encrypt turned on, by the person or by default once the message was no longer on its way, can too.
    const how = JSON.stringify(holding());
    if (how !== protectedAs) overAllowed = true;
    protectedAs = how;
    if (!tooMuchToHold(sizesOut())) overAllowed = false;
    else if (!overAllowed && tooMuchToHold(sizesOut(true))) failures.push(`the parts add up to ${counted()} bytes${protection() ? `, about ${sealedOf(sizesOut())} protected` : ""}`);
    // A part that waits and goes out holds the message back.
    if (list().some((part) => part.error === "overTotal" && goesOut(part)) && controller.unfinished() === null) failures.push("a part waits and nothing holds the message back");
    if (tooMuch(sizesOut())) stats.heldBack = (stats.heldBack ?? 0) + 1;
    if (tooMuch(sizesOut()) && protection()) stats.sealedOver = (stats.sealedOver ?? 0) + 1;
    if (wasHeld(sizesOut()) && (sealedOf(sizesOut(), holding()) ?? 0) > DEFAULT_MAX_UPLOAD) stats.heldOver = (stats.heldOver ?? 0) + 1;
    if (tooMuch(sizesOut()) && controller.unfinished() === null) failures.push(`the parts add up to ${counted()} and nothing holds the message back`);
    // Rule 12. The notice says what holds the message back now, and is over for good once nothing does.
    if (!discarded && !gone && !closed) {
      const { notice } = controller.getState();
      const expected = telling && controller.unfinished(telling.closing);
      const shown = notice && "problem" in notice ? notice.problem : null;
      if (shown !== expected) failures.push(`the composer says ${shown}, what holds the message back is ${expected}`);
      if (shown && lastTold && shown !== lastTold) stats.toldAnother = (stats.toldAnother ?? 0) + 1;
      if (lastTold && !shown) stats.toldOver = (stats.toldOver ?? 0) + 1;
      lastTold = shown;
    }
    // Rule 11. Few uploads at once, and none waits its turn while a slot is free. Each one on its way has a
    // time limit. What waits its turn is listed as uploading.
    if (!discarded && !gone && !closed) {
      const active = world.uploads.length;
      const queued = list().filter((part) => part.queued);
      if (active > SLOTS) failures.push(`${active} uploads at once`);
      if (active < SLOTS && queued.length > 0) failures.push(`${queued[0]!.name} waits its turn with ${active} uploads on their way`);
      const limits = [...timers.values()].filter((timer) => timer.ms === UPLOAD_IDLE_MS).length;
      if (limits !== active) failures.push(`${active} uploads on their way and ${limits} time limits`);
      if (queued.length > 0) stats.queued = (stats.queued ?? 0) + 1;
    }
    // A part the server refused as too large stays refused, Encrypt on or off: encrypted, it only grows.
    for (const part of list()) {
      if (!world.refusedLarge.has(part.name)) continue;
      stats.refusedLarge = (stats.refusedLarge ?? 0) + 1;
      if (part.status !== "error" || part.error !== "tooLarge") failures.push(`${part.name} was refused as too large, and is ${part.error ?? part.status}`);
    }
    for (const part of list()) {
      if (part.queued && part.status !== "uploading") failures.push(`${part.name} waits its turn and is ${part.status}`);
      if (part.retry && part.error !== "failed") failures.push(`${part.name} can be tried again and is ${part.error ?? part.status}`);
    }
    // Rule 4: only the person changes the type of a reopened encrypted draft.
    // Once discarded, the controller hears no more of what the person chooses.
    if (!discarded && world.held && controller.getState().cryptoType !== chosenType) failures.push(`the type of the reopened draft is ${controller.getState().cryptoType}, the person chose ${chosenType}`);
    failures.push(...world.failures);
    if (failures.length > 0) throw new Error(`seed ${seed}: ${failures[0]}\n  ${world.trace.join("\n  ")}`);
  };

  const person: [string, () => void][] = [
    ["type", type],
    ["type", type],
    ["paste image", () => add(true)],
    ["paste image", () => add(true)],
    ["attach", () => add(false)],
    ["delete image", () => images.length > 0 && deleteImage(rng.pick(images).cid)],
    ["remove attachment", () => list().length > 0 && remove(rng.pick(list()), true)],
    ["sign", () => ((touched = true), controller.setSecurity({ sign: !controller.getState().sign }))],
    ["default security", () => controller.setSecurity({ sign: true }, true)],
    ["encrypt", () => ((touched = true), controller.setSecurity({ encrypt: !controller.getState().encrypt }))],
    ["close", close],
    ["close", close],
    ["send", send],
    ["send", send],
    ["discard", discard],
    ["undo", undo],
    ["try again", () => {
      const failed = list().filter((part) => part.retry);
      if (failed.length === 0) return;
      const part = rng.pick(failed);
      // It comes in again like a waiting part (rule 10).
      cameIn.delete(part.key);
      stats.retried = (stats.retried ?? 0) + 1;
      controller.retryAttachment(part.key);
    }],
    ["Ctrl+S", () => void controller.save()],
  ];
  /** The server gets to everything on its way, and its answers arrive. */
  const settle = async () => {
    for (let round = 0; round < 50 && world.flights.length > 0; round++) {
      for (const flight of world.flights.splice(0)) {
        if (!flight.acted) flight.act();
        flight.answer();
      }
      await drain();
      check();
    }
  };
  /** One draft of a message that was closed, none of one that was sent or discarded: no version is left over. */
  const checkLeftOvers = async () => {
    await settle();
    if (!calm) return;
    const left = world.drafts.size;
    if (gone || discarded ? left > 0 : left > 1) throw new Error(`seed ${seed}: ${left} drafts are left\n  ${world.trace.join("\n  ")}`);
  };

  const other = (type: KeyType): KeyType => (type === "openpgp" ? "smime" : "openpgp");
  // The default type of the settings can be the other one: it does not change how a stored draft is encrypted (rule 4).
  person.push(["default type", () => controller.setSecurity({ cryptoType: other(controller.getState().cryptoType) }, true)]);
  // What the reopened draft held, it held with its type: encrypted with the other, the estimate decides again.
  if (world.held) {
    person.push(["switch type", () => {
      touched = true;
      chosenType = other(controller.getState().cryptoType);
      controller.setSecurity({ cryptoType: chosenType });
    }]);
    // A body that outgrows what the estimate allows for it: the draft, once built, can be too large after all.
    const long: [string, () => void] = ["write a long text", () => ((world.bodyBytes += 400_000), type())];
    person.push(long, long);
  }
  // Told what holds the message back, the person turns Encrypt off: what was kept here starts to upload.
  person.push(["send, then Encrypt off", () => {
    if (!controller.getState().encrypt) return;
    touched = true;
    tell(controller.unfinished(), false);
    controller.setSecurity({ encrypt: false });
  }]);
  if (!calm) {
    person.push(["paste huge image", () => add(true, 60_000_000)]);
    // Where big uploads are refused, Encrypt goes on and off more often: a refused part must stay refused either way.
    if (world.proxyLimit < BIG) {
      const encrypt = person.find(([action]) => action === "encrypt")!;
      person.push(encrypt, encrypt, encrypt);
    }
    person.push(["attach big file", () => add(false, BIG)]);
    person.push(["paste big image", () => add(true, BIG)]);
    // An image taken out of the body frees its room; bringing it back can take the parts over the limit.
    person.push([
      "make room, then undo",
      () => {
        const big = images.find(({ cid }) => list().some((part) => part.cid === cid && part.size === BIG));
        if (!big) return add(true, BIG);
        deleteImage(big.cid);
        // Three things in a row: the notice can be over after the first.
        acting = false;
        judge();
        acting = true;
        add(false, BIG);
        undo();
      },
    ]);
    // Undo can put an image back whose attachment is gone.
    person.push(["remove attachment, keep image", () => list().length > 0 && remove(rng.pick(list()), false)]);
  }

  // Some stories start where it is not known whether the stored draft went out.
  if (!calm && reopened && seed % 4 === 1) {
    await settle();
    send();
    await drain();
    // Up to the request that sends it.
    while (world.flights.length > 0 && !world.flights[0]!.label.endsWith("send")) {
      const [first] = world.flights.splice(0, 1);
      first!.act();
      first!.answer();
      await drain();
    }
    const [flight] = world.flights.splice(0);
    if (flight && rng.chance(0.5)) flight.act();
    flight?.lose();
    if (flight && !flight.acted) world.late.push(flight);
    await drain();
    for (const look of world.flights.splice(0)) look.lose();
    await drain();
    note(`the answer to sending is lost${flight?.acted ? " after it acted" : ""}`);
    check();
  }

  const due = (timer: { ms: number }) => !calm || timer.ms !== UPLOAD_IDLE_MS;
  // A discarded message stays on for a few steps: nothing the person still does may send or store it.
  let after = 4;
  for (let step = 0; step < STEPS && !closed && !gone && (!discarded || after-- > 0); step++) {
    const overdue = world.late.length > 0 && rng.chance(0.1) ? rng.pick(world.late) : null;
    if (overdue) {
      world.late.splice(world.late.indexOf(overdue), 1);
      overdue.act();
      note(`${overdue.label}: acted late`);
      check();
    }
    const flight = world.flights.length > 0 ? rng.pick(world.flights) : null;
    const sending = world.uploads.length > 0 && rng.chance(0.15) ? rng.pick(world.uploads) : null;
    if (sending) {
      // Some bytes of an upload went: its time limit starts again.
      note("upload progress");
      sending.onProgress?.(rng.pick([0.25, 0.5, 1]) * sending.size, sending.size);
      stats.progress = (stats.progress ?? 0) + 1;
    } else if (flight && rng.chance(0.55)) {
      const end = (how: "answer" | "lose") => {
        world.flights.splice(world.flights.indexOf(flight), 1);
        flight[how]();
        if (how === "lose" && !flight.acted) world.late.push(flight);
        note(`${flight.label}: ${how}${flight.acted ? " after it acted" : ""}`);
      };
      if (!calm && rng.chance(0.2)) end("lose");
      else if (!calm && flight.acted && flight.label === "send" && rng.chance(0.6)) end("lose");
      else if (!flight.acted) {
        flight.act();
        note(`${flight.label}: acted`);
        if (rng.chance(0.5)) end("answer");
      } else end("answer");
    } else if (rng.chance(0.3) && [...timers.values()].some(due)) {
      // Time passes. In calm stories no upload stalls.
      const [handle, { fn, ms }] = rng.pick([...timers].filter(([, timer]) => due(timer)));
      timers.delete(handle);
      note(ms === UPLOAD_IDLE_MS ? "an upload stalls" : ms === PROGRESS_MS ? "progress shown" : "autosave");
      if (ms === UPLOAD_IDLE_MS) stats.stalled = (stats.stalled ?? 0) + 1;
      fn();
    } else {
      const [name, act] = rng.pick(person);
      note(name);
      acting = true;
      act();
      acting = false;
      judge();
    }
    await drain();
    check();
  }
  if (closed || gone || discarded) return checkLeftOvers();

  // Rule 3: what is refused can be unblocked by removing what the list and the body show as unfinished.
  // An image that failed but is not in the body stays listed: it must not hold anything back.
  note("-- the person removes what did not arrive");
  healthy = true;
  const late = (attachment: DraftAttachment) => (calm ? attachment.status === "error" : attachment.status !== "ready");
  for (const attachment of [...list()]) {
    if (late(attachment) && (!attachment.inline || images.some(({ cid }) => cid === attachment.cid))) remove(attachment, true);
  }
  for (const { cid } of [...images]) if (!list().some((attachment) => attachment.cid === cid)) deleteImage(cid);
  // Rule 3 for rule 10: parts over the limit, and those waiting for room, are taken out until the rest fit.
  for (let round = 0; round < 20 && list().some((part) => part.error === "overTotal" || tooMuch(sizesOut())); round++) {
    const part = list().find((candidate) => candidate.error === "overTotal") ?? [...list()].reverse().find((candidate) => candidate.status !== "error" && candidate.size > 1);
    if (!part) break;
    remove(part, true);
  }
  close();
  for (let round = 0; round < 50 && !closed && !gone; round++) {
    for (const flight of world.flights.splice(0)) {
      if (!flight.acted) flight.act();
      flight.answer();
    }
    await drain();
    check();
    // The draft, once built, is too large for its long text: shortening that is the way out.
    if (!closed && world.bodyBytes > 0 && controller.getState().saveError?.type === "tooLarge") {
      note("the person shortens the text");
      stats.shortened = (stats.shortened ?? 0) + 1;
      world.bodyBytes = 0;
      type();
    }
    if (world.flights.length === 0 && !closed) close();
  }
  check();
  if (!closed && !gone) throw new Error(`seed ${seed}: the composer cannot be closed\n  ${world.trace.join("\n  ")}`);
  await checkLeftOvers();
}

describe("DraftController (model)", () => {
  it("never sends, saves or closes without something the composer shows", async () => {
    const stats: Record<string, number> = {};
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, stats);
    stats.heldSaved = heldSaved;
    stats.builtTooLarge = builtTooLarge;
    // The stories reach every ending, so the rules above were really put to the test.
    for (const ending of ["sent", "notSent", "closed", "refused", "discarded", "overTotal", "heldBack", "sealedOver", "admitted", "queued", "progress", "retried", "stalled", "refusedLarge", "passesUpload", "heldOver", "heldSaved", "builtTooLarge", "toldAnother", "toldOver"]) expect(stats[ending], ending).toBeGreaterThan(10);
    // Rarer: a forwarded part that waited, came out smaller than it said, and came in for that.
    expect(stats.shrunkIn, "shrunkIn").toBeGreaterThan(0);
  }, 120_000);
});
