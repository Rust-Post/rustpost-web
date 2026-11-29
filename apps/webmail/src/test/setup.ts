import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";
import { afterEach } from "vitest";
import { resetCryptoStores } from "../crypto/store.ts";
import { clearReadCache } from "../crypto/reading/cache.ts";

// The jsdom environment replaces the typed arrays with jsdom's, while
// TextEncoder, Buffer, Web Crypto and structuredClone keep making Node's;
// OpenPGP.js and PKI.js check `instanceof Uint8Array` and would reject them.
// Put Node's constructors back (structuredClone answers in Node's realm).
if (typeof window !== "undefined") {
  const node = globalThis as unknown as Record<string, unknown>;
  node.ArrayBuffer = Buffer.alloc(1).buffer.constructor;
  for (const name of ["Uint8Array", "Uint16Array", "Uint32Array", "Uint8ClampedArray", "Int8Array", "Int16Array", "Int32Array", "Float32Array", "Float64Array"]) {
    const Local = node[name] as new (length: number) => ArrayBufferView;
    node[name] = (structuredClone(new Local(1)) as object).constructor;
  }
  globalThis.TextEncoder = NodeTextEncoder as unknown as typeof TextEncoder;
  globalThis.TextDecoder = NodeTextDecoder as unknown as typeof TextDecoder;
}

// The default 1 s wait for `findBy*` and `waitFor` is too short for the
// first render of the whole app on slow CI machines.
configure({ asyncUtilTimeout: 10_000 });

// jsdom lacks these; MUI and react-virtuoso feature-detect them.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
if (typeof window !== "undefined") {
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
// ProseMirror (the editor) measures selections; jsdom has no layout.
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
Element.prototype.getClientRects ??= emptyRects;
document.elementFromPoint ??= () => null;
URL.createObjectURL ??= () => `blob:mock/${Math.random().toString(36).slice(2)}`;
URL.revokeObjectURL ??= () => {};
}

afterEach(() => {
  resetCryptoStores();
  clearReadCache();
  if (typeof window === "undefined") return;
  cleanup();
  localStorage.clear();
});
