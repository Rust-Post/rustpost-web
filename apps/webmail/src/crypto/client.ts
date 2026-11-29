/**
 * The page's side of the crypto Worker RPC (docs/crypto.md 7.1). The Worker
 * starts on first use; in unit tests (no Worker in jsdom) the same handler
 * runs in-process.
 */
import { CryptoError, type CryptoErrorShape, type CryptoOps, type HostOps, type OpName, type UnlockStatus, type WorkerMessage, type WorkerRequest } from "./protocol.ts";

export type HostImplementation = { [M in keyof HostOps]: (args: HostOps[M]["args"]) => Promise<HostOps[M]["result"]> };

interface Transport {
  call(op: OpName, args: unknown): Promise<unknown>;
  terminate(): void;
}

function workerTransport(host: () => HostImplementation, onStatus: (status: UnlockStatus) => void): Transport {
  const worker = new Worker(new URL("./worker/index.ts", import.meta.url), { type: "module", name: "rustpost-crypto" });
  let nextId = 0;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;
    if (message.kind === "status") {
      onStatus(message.status);
    } else if (message.kind === "host") {
      const implementation = host()[message.method] as (args: unknown) => Promise<unknown>;
      implementation(message.args).then(
        (result) => worker.postMessage({ kind: "hostResult", id: message.id, ok: true, result } satisfies WorkerRequest),
        (error: unknown) => worker.postMessage({ kind: "hostResult", id: message.id, ok: false, error: String(error) } satisfies WorkerRequest),
      );
    } else {
      const entry = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.ok) entry?.resolve(message.result);
      else entry?.reject(new CryptoError(message.error));
    }
  };
  worker.onerror = (event) => {
    for (const entry of waiting.values()) entry.reject(new CryptoError({ code: "workerFailed", message: event.message }));
    waiting.clear();
  };
  return {
    call: (op, args) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ kind: "call", id, op, args } satisfies WorkerRequest);
      }),
    terminate: () => worker.terminate(),
  };
}

function inProcessTransport(host: () => HostImplementation, onStatus: (status: UnlockStatus) => void): Transport {
  const handler = import("./worker/handler.ts").then(({ createHandler }) =>
    createHandler({ call: (method, args) => host()[method](args), status: onStatus }),
  );
  return {
    call: async (op, args) => {
      try {
        // Structured clone, as postMessage would do.
        return structuredClone(await (await handler).handle(op, structuredClone(args)));
      } catch (error) {
        if (error instanceof CryptoError) throw new CryptoError({ code: error.code, message: error.message, keyIds: error.keyIds } satisfies CryptoErrorShape);
        throw error;
      }
    },
    terminate: () => void handler.then((value) => value.lock()),
  };
}

export class CryptoClient {
  #transport: Transport | null = null;
  #host: HostImplementation = { pkiFetch: async (requests) => requests.map((request) => ({ id: request.id, status: "error", data: null })) };
  #status: UnlockStatus = { unlocked: [], locksAt: null };
  #listeners = new Set<() => void>();

  /** The page answers the Worker's PKI fetches (through `CryptoPki/fetch`). */
  setHost(host: HostImplementation): void {
    this.#host = host;
  }

  getStatus = (): UnlockStatus => this.#status;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #setStatus(status: UnlockStatus) {
    this.#status = status;
    for (const listener of this.#listeners) listener();
  }

  #ensure(): Transport {
    if (!this.#transport) {
      const onStatus = (status: UnlockStatus) => this.#setStatus(status);
      const host = () => this.#host;
      // The test build runs the handler in-process (jsdom has no Worker); every other build uses the Worker,
      // and the in-process path is compiled away.
      this.#transport = import.meta.env.MODE === "test" ? inProcessTransport(host, onStatus) : workerTransport(host, onStatus);
    }
    return this.#transport;
  }

  async call<K extends OpName>(op: K, args: CryptoOps[K]["args"]): Promise<CryptoOps[K]["result"]> {
    const result = (await this.#ensure().call(op, args)) as CryptoOps[K]["result"];
    if (op === "unlock") this.#setStatus((result as CryptoOps["unlock"]["result"]).status);
    else if (op === "lock" || op === "status" || op === "setUnlockMinutes") this.#setStatus(result as UnlockStatus);
    return result;
  }

  /** Drops every unlocked key (Lock now, sign-out, session expiry). */
  async lock(): Promise<void> {
    if (!this.#transport) return;
    await this.call("lock", {});
  }

  /** Stops the Worker; the next call starts a fresh one (tests, sign-out). */
  reset(): void {
    this.#transport?.terminate();
    this.#transport = null;
    this.#setStatus({ unlocked: [], locksAt: null });
  }
}

let shared: CryptoClient | null = null;

export function cryptoClient(): CryptoClient {
  shared ??= new CryptoClient();
  return shared;
}
