import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { NoteKind } from "@rustpost/jmap-client";

/** The notes folder's label; the server's name for it ("IA", "IA 2") is not shown. */
export const NOTES_FOLDER_LABEL: MessageDescriptor = msg({ message: "AI", context: "notes folder" });

export const NOTE_KIND_LABELS: Record<NoteKind, MessageDescriptor> = {
  brief: msg({ message: "Brief", context: "note kind" }),
  summary: msg({ message: "Summary", context: "note kind" }),
  note: msg({ message: "Note", context: "note kind" }),
  tasks: msg({ message: "Tasks", context: "note kind" }),
};

/** The tabs of the notes folder, after "All". */
export const NOTE_TAB_LABELS: Record<NoteKind, MessageDescriptor> = {
  brief: msg({ message: "Briefs", context: "note tab" }),
  summary: msg({ message: "Summaries", context: "note tab" }),
  note: msg({ message: "Notes", context: "note tab" }),
  tasks: msg({ message: "Tasks", context: "note tab" }),
};
