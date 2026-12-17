import DOMPurify from "dompurify";
import { escapeHtml } from "../sanitize/sanitizeHtml.ts";

function parse(html: string): Document {
  return new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
}

/** Plain text as editor HTML: paragraphs at blank lines, line breaks inside. */
export function textToHtml(text: string): string {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  return paragraphs
    .map((paragraph) => `<p>${paragraph.split("\n").map(escapeHtml).join("<br>")}</p>`)
    .join("");
}

const BLOCKS = new Set(["P", "DIV", "LI", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "TABLE", "TR", "PRE", "SECTION", "ARTICLE", "HEADER", "FOOTER"]);

/**
 * The plain-text alternative of an HTML body (the `textBody` part): blank
 * lines between paragraphs, `- ` and `1. ` for lists, `> ` for quotes, and
 * link targets after their text when they differ.
 */
export function htmlToText(html: string): string {
  const doc = parse(html);
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    lines.push(line);
    line = "";
  };
  const blankLine = () => {
    if (line) flush();
    if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
  };

  const walk = (node: Node, prefix: string) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ");
      if (!line && !text.trim()) return;
      line += line ? text : text.replace(/^\s+/, "");
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.tagName;
    if (tag === "STYLE" || tag === "SCRIPT" || tag === "HEAD" || tag === "TITLE") return;
    if (tag === "BR") {
      lines.push(prefix + line.trimEnd());
      line = "";
      return;
    }
    if (tag === "IMG") {
      const alt = node.getAttribute("alt");
      if (alt) line += `[${alt}]`;
      return;
    }
    if (tag === "HR") {
      blankLine();
      lines.push(prefix + "----");
      return;
    }
    const block = BLOCKS.has(tag);
    if (tag === "BLOCKQUOTE") {
      if (line) flush();
      const inner: string[] = htmlToText((node as HTMLElement).innerHTML).split("\n");
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push(prefix.trimEnd());
      for (const quoted of inner) lines.push(`${prefix}> ${quoted}`.trimEnd());
      lines.push("");
      return;
    }
    if (tag === "UL" || tag === "OL") {
      if (line) flush();
      let index = 1;
      for (const child of Array.from(node.children)) {
        if (child.tagName !== "LI") continue;
        const marker = tag === "OL" ? `${index++}. ` : "- ";
        const text = htmlToText((child as HTMLElement).innerHTML).split("\n").filter((value, i, all) => value !== "" || (i > 0 && i < all.length - 1));
        text.forEach((value, i) => lines.push(prefix + (i === 0 ? marker : " ".repeat(marker.length)) + value));
      }
      lines.push("");
      return;
    }
    if (block && line) flush();
    for (const child of Array.from(node.childNodes)) walk(child, prefix);
    if (tag === "A") {
      const href = node.getAttribute("href") ?? "";
      const text = (node.textContent ?? "").trim();
      const target = href.replace(/^mailto:/i, "");
      if (href && target !== text && !/^(cid|javascript):/i.test(href)) line += ` <${href}>`;
    }
    if (block) {
      if (tag === "P" || tag.startsWith("H") || tag === "PRE") blankLine();
      else if (line) flush();
    }
  };
  for (const child of Array.from(doc.body.childNodes)) walk(child, "");
  if (line) flush();
  return lines
    .map((value) => value.replace(/ /g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Word marks list paragraphs with `mso-list` in their style and a fake bullet span. */
function convertWordLists(doc: Document) {
  const paragraphs = Array.from(doc.body.querySelectorAll("p"));
  let list: HTMLElement | null = null;
  let previous: Element | null = null;
  for (const paragraph of paragraphs) {
    const style = paragraph.getAttribute("style") ?? "";
    const isItem = /mso-list:\s*l\d+/i.test(style) || /MsoListParagraph/i.test(paragraph.className);
    if (!isItem) {
      list = null;
      previous = paragraph;
      continue;
    }
    // The bullet itself is inside <span style="mso-list:Ignore"> (or a conditional comment).
    const marker = paragraph.querySelector('[style*="mso-list:Ignore" i], [style*="mso-list: Ignore" i]');
    const markerText = marker?.textContent?.trim() ?? "";
    marker?.remove();
    const ordered = /^[(]?[0-9a-zA-Z]{1,3}[.)]$/.test(markerText);
    if (!list || previous !== list || (list.tagName === "OL") !== ordered) {
      list = doc.createElement(ordered ? "ol" : "ul");
      paragraph.before(list);
    }
    const item = doc.createElement("li");
    item.innerHTML = paragraph.innerHTML.replace(/^(\s|&nbsp;)+/, "");
    list.appendChild(item);
    paragraph.remove();
    previous = list;
  }
}

const PASTE_FORBID = ["style", "meta", "link", "title", "script", "xml", "head", "o:p", "font"];

/**
 * Removes comments, including Office conditional comments and the
 * "downlevel-revealed" `<![if …]> … <![endif]>` pairs with what they wrap.
 * Repeats until nothing changes, because removing one comment can join the
 * text around it into a new one (`<!<!-- -->[if …]>`).
 */
function withoutComments(html: string): string {
  let current = html;
  let previous: string;
  do {
    previous = current;
    current = current
      .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
      .replace(/<!\[if[\s\S]*?<!\[endif\]>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  } while (current !== previous);
  return current;
}

/**
 * Cleans HTML pasted from word processors and other mail programs before the
 * editor parses it: no conditional comments, Office namespaces, classes,
 * inline styles or ids; Word's fake lists become real lists. The editor's own
 * schema then keeps only what it supports (bold, italic, underline, links,
 * lists, quotes, line breaks).
 */
export function cleanPastedHtml(html: string): string {
  // Conditional comments carry Office-only markup, sometimes outside comments.
  const withoutConditionals = withoutComments(html);
  const doc = parse(withoutConditionals.replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, ""));
  convertWordLists(doc);
  // Office namespaced elements (<o:p>, <w:sdt>, <v:shape>) and other junk.
  for (const element of Array.from(doc.body.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (tag.includes(":")) {
      if (tag === "o:p") element.replaceWith(...Array.from(element.childNodes));
      else element.remove();
    }
  }
  // Word wraps formatting in spans styled bold/italic; keep that meaning.
  for (const span of Array.from(doc.body.querySelectorAll("span[style]"))) {
    const style = span.getAttribute("style") ?? "";
    let wrapped: Element = span;
    if (/font-weight:\s*(bold|[6-9]00)/i.test(style)) {
      const strong = doc.createElement("strong");
      strong.append(...Array.from(wrapped.childNodes));
      wrapped.appendChild(strong);
      wrapped = strong;
    }
    if (/font-style:\s*italic/i.test(style)) {
      const em = doc.createElement("em");
      em.append(...Array.from(wrapped.childNodes));
      wrapped.appendChild(em);
      wrapped = em;
    }
    if (/text-decoration:[^;]*underline/i.test(style)) {
      const u = doc.createElement("u");
      u.append(...Array.from(wrapped.childNodes));
      wrapped.appendChild(u);
    }
  }
  const cleaned = DOMPurify.sanitize(doc.body.innerHTML, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [...PASTE_FORBID, "img", "svg", "math", "form", "input", "button", "iframe", "object", "embed"],
    FORBID_ATTR: ["style", "class", "id", "lang", "align", "width", "height", "bgcolor", "color", "face", "size", "dir"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:)/i,
  });
  return cleaned.replace(/(&nbsp;| )/g, " ");
}

/** The Content-IDs of the inline parts among `attachments`. */
export function inlineCids(attachments: { inline?: boolean; cid?: string }[]): string[] {
  return attachments.flatMap((attachment) => (attachment.inline && attachment.cid ? [attachment.cid] : []));
}

/** The Content-IDs of the images the editor shows: its own previews, the only images its schema takes. */
export function shownCids(html: string): Set<string> {
  // Asked many times of the same body (each change, the render, the checks before sending): parsed once.
  if (lastShown?.html !== html) {
    lastShown = { html, cids: Array.from(parse(html).body.querySelectorAll('img[src^="blob:"][data-cid]'), (image) => image.getAttribute("data-cid") ?? "") };
  }
  return new Set(lastShown.cids);
}

let lastShown: { html: string; cids: string[] } | null = null;

/** Characters a Content-ID never holds: the header wraps it in `<…>`, and it has no double quotes, spaces or controls. */
const NOT_IN_CONTENT_ID = /[<>"\s\x00-\x1f\x7f-\x9f]/;

/**
 * The HTML that leaves: inline images point at their parts by Content-ID
 * (`cid:`), and editor-only attributes are gone. `parts` are the Content-IDs
 * of the inline parts that go out with the HTML; `cids` are the ones it uses.
 *
 * 1. Every `cid:` in the result is an id from `parts`. `data-cid` is editor
 *    markup and only selects the part.
 * 2. An image without a part (a local preview, a failed upload, a `cid:`
 *    that did not come from here) is dropped, and its alt text stays as
 *    `[alt]`, the way the plain-text alternative shows images.
 * 3. A malformed Content-ID is never written, even when a part has it.
 */
export function prepareEmailHtml(html: string, parts: Iterable<string>): { html: string; cids: Set<string> } {
  const known = new Map<string, string>();
  for (const cid of parts) if (!NOT_IN_CONTENT_ID.test(cid)) known.set(cid, cid);
  const doc = parse(html);
  const cids = new Set<string>();
  for (const image of Array.from(doc.body.querySelectorAll("img"))) {
    const selector = image.getAttribute("data-cid");
    const cid = selector === null ? undefined : known.get(selector);
    if (cid) {
      image.setAttribute("src", `cid:${cid}`);
      image.removeAttribute("data-cid");
      cids.add(cid);
    } else if (selector !== null || /^\s*(blob|cid):/i.test(image.getAttribute("src") ?? "")) {
      const alt = image.getAttribute("alt")?.trim();
      if (alt) image.replaceWith(doc.createTextNode(`[${alt}]`));
      else image.remove();
    }
  }
  return { html: doc.body.innerHTML, cids };
}

/** The HTML without the elements `selector` matches, removed on the parsed tree. */
export function removeElements(html: string, selector: string): string {
  const doc = parse(html);
  for (const element of Array.from(doc.body.querySelectorAll(selector))) element.remove();
  return doc.body.innerHTML;
}

/** A whole HTML document around a body fragment, as it is stored and sent. */
export function htmlDocument(body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
}

/** True when the editor holds nothing a person typed (empty paragraphs only). */
export function isBlankHtml(html: string): boolean {
  const doc = parse(html);
  return !doc.body.textContent?.trim() && !doc.body.querySelector("img");
}
