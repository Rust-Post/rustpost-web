import { hasAccountCapability, VACATION_CAPABILITY } from "@rustpost/jmap-client";
import { jmap } from "../../api.ts";
import { useSession } from "../../auth/session.tsx";
import { useJmapSession } from "../session.ts";
import { useVacation, vacationStore } from "./vacation.ts";

/** The signed-in user's out of office, when the account offers it. */
export function useOutOfOffice() {
  const { me } = useSession();
  const session = useJmapSession();
  const enabled = session !== null && hasAccountCapability(session, VACATION_CAPABILITY);
  const store = vacationStore(jmap, me.accountId);
  const state = useVacation(store, enabled);
  return { store, state, enabled };
}
