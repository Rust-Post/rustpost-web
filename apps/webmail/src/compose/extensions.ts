import { Extension, mergeAttributes, Node as TiptapNode, type Editor, type Extensions } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";

/** Names used with the editor API (marks, nodes, focus targets); never shown. */
export const MARKS = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  bulletList: "bulletList",
  orderedList: "orderedList",
  blockquote: "blockquote",
  link: "link",
  text: "text",
} as const;
export const FOCUS_START = "start" as const;
export const FOCUS_END = "end" as const;
export const LINK_PLACEHOLDER = "https://";

/** The signature block, so it can be swapped when the From address changes. */
export const Signature = TiptapNode.create({
  name: "signature",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: "div[data-signature]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-signature": "", class: "rp-signature" }), 0],
});

/**
 * Images only from our own local previews (pasted or carried inline images,
 * which have a Content-ID). Anything else that arrives as HTML is dropped.
 */
export const InlineImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      cid: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-cid"),
        renderHTML: (attributes: { cid?: string | null }) => (attributes.cid ? { "data-cid": attributes.cid } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'img[src^="blob:"][data-cid]' }];
  },
  onUpdate() {
    takeOutRemoved(this.editor);
  },
}).configure({ inline: true, allowBase64: false });

/** The Content-IDs of the images whose attachments were removed. */
const removed = new WeakMap<Editor, Set<string>>();

/** Takes the image with this Content-ID out of the body, when its attachment is removed. Undo does not bring it back. */
export function removeImage(editor: Editor, cid: string): void {
  removed.set(editor, new Set(removed.get(editor)).add(cid));
  takeOutRemoved(editor);
}

function takeOutRemoved(editor: Editor): void {
  const cids = removed.get(editor);
  if (!cids) return;
  const found: { pos: number; size: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === InlineImage.name && cids.has(node.attrs.cid as string)) found.push({ pos, size: node.nodeSize });
  });
  if (found.length === 0) return;
  const tr = editor.state.tr;
  for (const { pos, size } of found.reverse()) tr.delete(pos, pos + size);
  editor.view.dispatch(tr.setMeta("addToHistory", false));
}

/** Ctrl+Enter sends the message (Composer.tsx): the editor would put a line break into it first. */
const SendShortcut = Extension.create({
  name: "sendShortcut",
  priority: 1000,
  addKeyboardShortcuts: () => ({ "Ctrl-Enter": () => true, "Meta-Enter": () => true }),
});

/** The editor's features: TipTap's MIT core only (no Pro extensions). */
export function editorExtensions(placeholder: string): Extensions {
  return [
    StarterKit.configure({
      heading: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: "https",
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
        isAllowedUri: (url, context) => /^(https?:|mailto:)/i.test(url) && context.defaultValidate(url),
      },
    }),
    SendShortcut,
    InlineImage,
    Signature,
    Placeholder.configure({ placeholder }),
  ];
}

/** Normalizes what a person types as a link: bare domains get https, addresses get mailto. */
export function normalizeLink(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (/^(https?:|mailto:)/i.test(value)) return value;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null; // other schemes (javascript:, data:) are refused
  return `https://${value}`;
}

