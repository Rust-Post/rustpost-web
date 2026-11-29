import type { EmailAddress, Id } from "@rustpost/jmap-client";
import { createContext, use } from "react";

/** Opens composers. Provided by `ComposeProvider` inside the mail module. */
export interface ComposeApi {
  newMessage: (to?: EmailAddress[], cc?: EmailAddress[]) => void;
  reply: (id: Id, all: boolean) => void;
  forward: (id: Id) => void;
  editDraft: (id: Id) => void;
}

export const ComposeContext = createContext<ComposeApi | null>(null);

export function useCompose(): ComposeApi {
  const value = use(ComposeContext);
  if (!value) throw new Error("useCompose outside ComposeProvider");
  return value;
}
