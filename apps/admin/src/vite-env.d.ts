/// <reference types="vite/client" />

/** True only in `npm run dev:mock`; production builds compile the mock away. */
declare const __RUSTPOST_MOCK__: boolean;

interface ImportMetaEnv {
  /** Where "Open webmail" points; the server root by default. */
  readonly VITE_WEBMAIL_URL?: string;
}

declare module "*.po" {
  import type { Messages } from "@lingui/core";
  export const messages: Messages;
}
