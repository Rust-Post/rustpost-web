import type { DragEvent } from "react";

/** Drag payloads. Custom types keep drops from other apps (files, text) out. */
export const EMAILS_TYPE = "application/x-rustmail-emails";
export const MAILBOX_TYPE = "application/x-rustmail-mailbox";

/**
 * What is being dragged. `dataTransfer.getData` is empty during `dragover`
 * (browsers only expose the types), so the ids also live here for the
 * duration of the drag.
 */
let current: { kind: "emails"; ids: string[] } | { kind: "mailbox"; id: string } | null = null;

export function startEmailDrag(event: DragEvent, ids: string[], label: string): void {
  current = { kind: "emails", ids };
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(EMAILS_TYPE, JSON.stringify(ids));
  event.dataTransfer.setData("text/plain", label);
  const ghost = document.createElement("div");
  ghost.textContent = label;
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    top: "-1000px",
    insetInlineStart: "0",
    padding: "6px 12px",
    borderRadius: "8px",
    font: "600 13px system-ui, sans-serif",
    background: "#2f2f2f",
    color: "#fff",
    whiteSpace: "nowrap",
  });
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage?.(ghost, 12, 12);
  requestAnimationFrame(() => ghost.remove());
}

export function startMailboxDrag(event: DragEvent, id: string, label: string): void {
  current = { kind: "mailbox", id };
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(MAILBOX_TYPE, id);
  event.dataTransfer.setData("text/plain", label);
}

export function endDrag(): void {
  current = null;
}

function has(event: DragEvent, type: string): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes(type);
}

/** The email ids of a drag, or null if it is not a drag of messages. */
export function draggedEmails(event: DragEvent): string[] | null {
  if (current?.kind === "emails") return current.ids;
  if (!has(event, EMAILS_TYPE)) return null;
  try {
    const parsed: unknown = JSON.parse(event.dataTransfer.getData(EMAILS_TYPE) || "null");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The mailbox id of a drag, or null if it is not a drag of a folder. */
export function draggedMailbox(event: DragEvent): string | null {
  if (current?.kind === "mailbox") return current.id;
  if (!has(event, MAILBOX_TYPE)) return null;
  return event.dataTransfer.getData(MAILBOX_TYPE) || "";
}
