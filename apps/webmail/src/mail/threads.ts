import type { Id } from "@rustpost/jmap-client";
import type { ListEmail } from "./store.ts";

/** The rows of the message list: one per email, or one per thread in conversation view. */
export interface ThreadRows {
  /** Row ids in display order: each is the newest email of its group. */
  ids: Id[];
  grouped: boolean;
  /** How many emails of the list a row stands for. */
  size: (rowId: Id) => number;
  /** Row ids to every email they stand for (what commands act on). */
  expand: (rowIds: Id[]) => Id[];
}

/**
 * Groups the list by `threadId` when conversation view is on. The list is
 * newest first, so the first email of each thread becomes its row. With one
 * email per thread (the v1 server) the rows are exactly the emails.
 */
export function threadRows(ids: Id[], emails: Record<Id, Pick<ListEmail, "threadId">>, grouped: boolean): ThreadRows {
  if (!grouped) {
    return { ids, grouped: false, size: () => 1, expand: (rowIds) => rowIds };
  }
  const members = new Map<Id, Id[]>();
  const rowOf = new Map<Id, Id>();
  const rows: Id[] = [];
  for (const id of ids) {
    const thread = emails[id]?.threadId ?? id;
    const row = rowOf.get(thread);
    if (row) {
      members.get(row)!.push(id);
    } else {
      rowOf.set(thread, id);
      members.set(id, [id]);
      rows.push(id);
    }
  }
  return {
    ids: rows,
    grouped: true,
    size: (rowId) => members.get(rowId)?.length ?? 1,
    expand: (rowIds) => [...new Set(rowIds.flatMap((rowId) => members.get(rowId) ?? [rowId]))],
  };
}
