import type { Identity } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { sanitizeEmailHtml } from "../sanitize/sanitizeHtml.ts";
import { isBlankHtml, removeElements, textToHtml } from "./html.ts";

/** The identity's signature as editor HTML (sanitized), or "" when it has none. */
export function signatureHtml(identity: Pick<Identity, "htmlSignature" | "textSignature"> | undefined): string {
  if (!identity) return "";
  if (identity.htmlSignature && !isBlankHtml(identity.htmlSignature)) {
    // Its CSS would style the whole message in the editor, so it stays out.
    return removeElements(sanitizeEmailHtml(identity.htmlSignature).html, "style");
  }
  if (identity.textSignature.trim()) return textToHtml(identity.textSignature);
  return "";
}

/** The signature wrapped in its block, so it can be found and replaced later. */
export function signatureBlock(identity: Pick<Identity, "htmlSignature" | "textSignature"> | undefined): string {
  const html = signatureHtml(identity);
  return html ? `<div data-signature="">${html}</div>` : "";
}

/** The body a new message, reply or forward starts with: a line to type on, the signature, then any quote. */
export function initialBody(signature: string, quote = ""): string {
  return `<p></p>${signature ? `<p></p>${signature}` : ""}${quote ? `<p></p>${quote}` : ""}`;
}

/** Replaces the signature block (after a From change), or adds one after the first paragraph. */
export function swapSignature(editor: Editor, block: string): void {
  let range: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (range) return false;
    if (node.type.name === "signature") {
      range = { from: pos, to: pos + node.nodeSize };
      return false;
    }
    return true;
  });
  const found = range as { from: number; to: number } | null;
  if (found) {
    if (block) editor.commands.insertContentAt(found, block);
    else editor.commands.deleteRange(found);
    return;
  }
  if (!block) return;
  const first = editor.state.doc.firstChild;
  editor.commands.insertContentAt(first ? first.nodeSize : 0, block);
}
