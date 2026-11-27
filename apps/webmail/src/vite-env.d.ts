/// <reference types="vite/client" />

/** True only in `npm run dev:mock`; production builds compile the mock away. */
declare const __RUSTPOST_MOCK__: boolean;

declare module "*.po" {
  import type { Messages } from "@lingui/core";
  export const messages: Messages;
}
