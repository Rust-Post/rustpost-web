/**
 * Web Locks as the browser keeps them: one holder per name and a line; a
 * grant runs its callback a moment later, whatever happened meanwhile; a wait
 * is given up by its signal; a steal takes the lock at once and tells the
 * page that held it a moment later.
 */
export function fakeLocks() {
  interface Holder {
    id: number;
    stolen: () => void;
  }
  const holders = new Map<string, Holder>();
  const queues = new Map<string, { id: number; grant: () => void }[]>();
  let ids = 0;
  const next = (name: string) => {
    if (holders.has(name)) return;
    queues.get(name)?.shift()?.grant();
  };
  const locks = {
    request: (name: string, options: { signal?: AbortSignal; steal?: boolean }, callback: () => Promise<void> | void) =>
      new Promise<void>((resolve, reject) => {
        const id = ++ids;
        let done = false;
        const grant = () => {
          holders.set(name, {
            id,
            stolen: () => {
              done = true;
              setTimeout(() => reject(new DOMException("stolen", "AbortError")), 0);
            },
          });
          // The callback runs even if the lock was stolen meanwhile (Web Locks 4.4).
          setTimeout(() => {
            void Promise.resolve(callback()).then(() => {
              if (holders.get(name)?.id === id) {
                holders.delete(name);
                next(name);
              }
              if (!done) resolve();
              done = true;
            });
          }, 0);
        };
        if (options.steal) {
          holders.get(name)?.stolen();
          holders.delete(name);
          grant();
          return;
        }
        options.signal?.addEventListener("abort", () => {
          const queue = queues.get(name) ?? [];
          const at = queue.findIndex((waiter) => waiter.id === id);
          if (at >= 0) {
            queue.splice(at, 1);
            reject(new DOMException("aborted", "AbortError"));
          }
        });
        queues.set(name, [...(queues.get(name) ?? []), { id, grant }]);
        next(name);
      }),
  };
  return { locks, holder: (name: string) => holders.get(name)?.id };
}

/** Puts the fake on `navigator` until `remove` is called. */
export function installFakeLocks() {
  const fake = fakeLocks();
  Object.defineProperty(navigator, "locks", { configurable: true, value: fake.locks });
  return { ...fake, remove: () => void Reflect.deleteProperty(navigator, "locks") };
}
