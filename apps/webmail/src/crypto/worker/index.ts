/// <reference lib="webworker" />
/**
 * The crypto Worker (docs/crypto.md 7.1): a module Worker served from
 * /assets/. It holds OpenPGP.js, PKI.js, the unlocked keys and the unlock
 * timer, and answers the page's typed RPC (`crypto/client.ts`).
 */
import { CryptoError, type HostOps, type WorkerMessage, type WorkerRequest } from "../protocol.ts";
import { createHandler } from "./handler.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let hostId = 0;

const post = (message: WorkerMessage) => scope.postMessage(message);

const handler = createHandler({
  call: <M extends keyof HostOps>(method: M, args: HostOps[M]["args"]) =>
    new Promise<HostOps[M]["result"]>((resolve, reject) => {
      const id = ++hostId;
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      post({ kind: "host", id, method, args });
    }),
  status: (status) => post({ kind: "status", status }),
});

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (message.kind === "hostResult") {
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if (message.ok) waiting?.resolve(message.result);
    else waiting?.reject(new Error(message.error ?? "host call failed"));
    return;
  }
  handler.handle(message.op, message.args).then(
    (result) => post({ kind: "result", id: message.id, ok: true, result }),
    (error: unknown) => {
      const shape = error instanceof CryptoError ? { code: error.code, message: error.message, keyIds: error.keyIds } : { code: "internal", message: error instanceof Error ? error.message : String(error) };
      post({ kind: "result", id: message.id, ok: false, error: shape });
    },
  );
};
