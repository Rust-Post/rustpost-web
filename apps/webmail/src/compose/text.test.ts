import type { Email } from "@rustpost/jmap-client";
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { AddressBook, parseAddresses, SeenAddressSource } from "./addresses.ts";
import { editorExtensions, normalizeLink, removeImage } from "./extensions.ts";
import { cleanPastedHtml, htmlToText, inlineCids, prepareEmailHtml, shownCids } from "./html.ts";
import { forwardSubject, quotedBody, replyQuoteHtml, replyRecipients, replySubject, threadingHeaders } from "./quote.ts";
import { signatureHtml } from "./signature.ts";

const WORD_PASTE = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15">
<style>p.MsoNormal{margin:0cm;font-family:"Calibri"}</style><!--[if gte mso 9]><xml><o:OfficeDocumentSettings></o:OfficeDocumentSettings></xml><![endif]--></head>
<body lang=ES style='tab-interval:35.4pt'><!--StartFragment-->
<p class=MsoNormal style='margin-bottom:0cm'><b><span style='font-size:14.0pt;color:#C00000'>Agenda</span></b><o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>Presupuesto <span style='font-style:italic'>2027</span><o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>Calendario<o:p></o:p></p>
<p class=MsoNormal>Ver <a href="https://example.org/plan" class=MsoHyperlink style='color:blue'>el plan</a> y <a href="javascript:alert(1)">esto</a>.<o:p></o:p></p>
<!--EndFragment--></body></html>`;

describe("paste cleaning", () => {
  it("strips Office markup, classes, styles and conditional comments and keeps meaning", () => {
    const html = cleanPastedHtml(WORD_PASTE);
    expect(html).not.toMatch(/class=|style=|<o:p|mso-|<style|<meta|<xml|\[if/i);
    expect(html).toContain("<b>");
    expect(html).toMatch(/<ul><li>Presupuesto <span><em>2027<\/em><\/span><\/li><li>Calendario<\/li><\/ul>/);
    expect(html).toContain('<a href="https://example.org/plan">el plan</a>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("·");
  });

  it("drops pasted images and scripts", () => {
    const html = cleanPastedHtml('<p>Hi<img src="file:///C:/x.png"><script>alert(1)</script></p>');
    expect(html).toBe("<p>Hi</p>");
  });

  it("removes comments that only appear once another comment is gone", () => {
    expect(cleanPastedHtml("<!<!-- x -->[if !supportLists]><span>1.</span><![endif]><p>kept</p>")).toBe("<p>kept</p>");
    expect(cleanPastedHtml("<!-<!-- x -->-[if gte mso 9]><p>office only</p><![endif]--><p>kept</p>")).toBe("<p>kept</p>");
  });

  it("does not let split tags turn into scripts", () => {
    const html = cleanPastedHtml("<p>a<scr<script>ipt>alert(1)</scr</script>ipt>b</p>");
    expect(html).not.toMatch(/<script/i);
    expect(html).toBe("<p>aipt&gt;alert(1)ipt&gt;b</p>");
  });
});

describe("signature HTML", () => {
  it("drops style elements, including ones split around another, and keeps the rest", () => {
    const html = signatureHtml({
      htmlSignature: "<style>p{color:red}</style><p>Ana <b>Pérez</b></p><sty<style>x{}</style>le>p{}</style><p>Sales</p>",
      textSignature: "",
    });
    expect(html).not.toMatch(/<style/i);
    expect(html).toContain("<p>Ana <b>Pérez</b></p>");
    expect(html).toContain("<p>Sales</p>");
  });

  it("falls back to the text signature", () => {
    expect(signatureHtml({ htmlSignature: "", textSignature: "Ana\nSales" })).toBe("<p>Ana<br>Sales</p>");
  });
});

describe("plain-text alternative", () => {
  it("keeps paragraphs, lists, quotes and link targets", () => {
    const text = htmlToText(
      '<p>Hola <strong>Ana</strong>,</p><ul><li>uno</li><li>dos</li></ul><ol><li>first</li></ol><p>Ver <a href="https://x.org">el plan</a> o <a href="mailto:a@b.es">a@b.es</a>.<br>Línea 2</p><blockquote><p>Citado</p></blockquote>',
    );
    expect(text).toBe("Hola Ana,\n\n- uno\n- dos\n\n1. first\n\nVer el plan <https://x.org> o a@b.es.\nLínea 2\n\n> Citado");
  });

  it("points inline images at their parts and drops local-only previews", () => {
    const { html, cids } = prepareEmailHtml('<p><img src="blob:x/1" data-cid="a1@rustpost"><img src="blob:x/2"></p>', ["a1@rustpost", "unused@rustpost"]);
    expect(html).toBe('<p><img src="cid:a1@rustpost"></p>');
    expect([...cids]).toEqual(["a1@rustpost"]);
  });

  it("lists the Content-IDs of inline parts only", () => {
    expect(inlineCids([{ inline: false, cid: "a@c" }, { inline: true, cid: "b@c" }, { inline: true }])).toEqual(["b@c"]);
  });

  it("drops inline images whose part is not going out", () => {
    const html = '<p><img src="blob:x/1" data-cid="a1@rustpost"><img src="https://x.example/a.png" data-cid="a2@rustpost"></p>';
    expect(prepareEmailHtml(html, [])).toEqual({ html: "<p></p>", cids: new Set() });
    expect(prepareEmailHtml(html, ["A1@rustpost"])).toEqual({ html: "<p></p>", cids: new Set() });
    expect(prepareEmailHtml('<p><img src="https://x.example/a.png" data-cid=""><img src=" CID:a1@rustpost"></p>', ["a1@rustpost"])).toEqual({ html: "<p></p>", cids: new Set() });
    expect(prepareEmailHtml('<p><img src="blob:x/1" alt=" &lt;b&gt;Chart "><img src="blob:x/2" alt=" "></p>', []).html).toBe("<p>[&lt;b&gt;Chart]</p>");
  });

  it("drops inline images whose Content-ID could not travel in a header", () => {
    for (const cid of ['a"b@c', "a<b@c", "a>b@c", "a b@c", "a\u0001b@c", "a\u007fb@c", "a\u0085b@c"]) {
      const image = document.createElement("img");
      image.setAttribute("src", "blob:x/1");
      image.setAttribute("data-cid", cid);
      expect(prepareEmailHtml(`<p>${image.outerHTML}</p>`, [cid]), JSON.stringify(cid)).toEqual({ html: "<p></p>", cids: new Set() });
    }
    expect(prepareEmailHtml(`<p><img src="blob:x/1" data-cid="o'k@c"></p>`, ["o'k@c"])).toEqual({ html: `<p><img src="cid:o'k@c"></p>`, cids: new Set(["o'k@c"]) });
  });

  it("normalizes links and refuses dangerous schemes", () => {
    expect(normalizeLink("example.org")).toBe("https://example.org");
    expect(normalizeLink("ana@example.org")).toBe("mailto:ana@example.org");
    expect(normalizeLink("javascript:alert(1)")).toBeNull();
    expect(normalizeLink("  ")).toBeNull();
  });
});

const original: Email = {
  id: "E7",
  blobId: "B7",
  threadId: "T7",
  mailboxIds: { M1: true },
  keywords: {},
  size: 1,
  receivedAt: "2026-11-20T10:00:00Z",
  messageId: ["m3@example.org"],
  inReplyTo: ["m2@example.org"],
  references: ["m1@example.org", "m2@example.org"],
  sender: null,
  from: [{ name: "Marco", email: "marco@example.org" }],
  to: [
    { name: "Demo", email: "DEMO@rustpost.test" },
    { name: "Emma", email: "emma@example.org" },
  ],
  cc: [
    { name: null, email: "support@rustpost.test" },
    { name: "Kenji", email: "kenji@example.org" },
    { name: "Emma again", email: "emma@example.org" },
  ],
  bcc: null,
  replyTo: null,
  subject: "RE: Re: Fwd: Offsite",
  sentAt: null,
  hasAttachment: false,
  preview: "",
  textBody: [{ partId: "1", blobId: null, size: 1, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
  htmlBody: [{ partId: "2", blobId: null, size: 1, name: null, type: "text/html", charset: "utf-8", disposition: null, cid: null }],
  attachments: [],
  bodyValues: {
    "1": { value: "Hi", isEncodingProblem: false, isTruncated: false },
    "2": {
      value: '<style>p{color:red}</style><p onclick="x()">Hi <img src="https://tracker.example/p.gif"><img src="cid:logo"></p><script>alert(1)</script><a href="javascript:x">bad</a>',
      isEncodingProblem: false,
      isTruncated: false,
    },
  },
};

const own = [{ email: "demo@rustpost.test" }, { email: "support@rustpost.test" }];

describe("images in the editor", () => {
  const image = (cid: string) => `<img src="blob:x/${cid}" data-cid="${cid}">`;
  const editorWith = (content: string) => new Editor({ extensions: editorExtensions(""), content });

  it("shownCids names the images the editor keeps, and no others", () => {
    const html = `<p>${image("a@c")}<img src="https://x.example/p.gif" data-cid="b@c"><img src="blob:x/1"><img src="cid:d@c" data-cid="d@c"></p>`;
    expect([...shownCids(html)]).toEqual(["a@c"]);
    const editor = editorWith(html);
    expect([...shownCids(editor.getHTML())]).toEqual(["a@c"]);
    editor.destroy();
  });

  it("removeImage takes out every copy of one image, and Undo does not bring it back", () => {
    const editor = editorWith(`<p>One ${image("a@c")} two ${image("b@c")} three ${image("a@c")}${image("a@c")} four</p>`);
    removeImage(editor, "a@c");
    expect(editor.getText()).toBe("One  two  three  four");
    expect([...shownCids(editor.getHTML())]).toEqual(["b@c"]);
    editor.commands.undo();
    expect([...shownCids(editor.getHTML())]).toEqual(["b@c"]);
    editor.destroy();
  });

  it("Undo brings back an image deleted from the body, until its attachment is removed", () => {
    const editor = editorWith(`<p>One ${image("a@c")} two ${image("b@c")}</p>`);
    editor.commands.selectAll();
    editor.commands.deleteSelection();
    expect([...shownCids(editor.getHTML())]).toEqual([]);
    removeImage(editor, "a@c");
    editor.commands.undo();
    expect([...shownCids(editor.getHTML())]).toEqual(["b@c"]);
    editor.destroy();

    const other = editorWith(`<p>One ${image("a@c")} two ${image("b@c")}</p>`);
    other.commands.selectAll();
    other.commands.deleteSelection();
    removeImage(other, "a@c");
    removeImage(other, "b@c");
    other.commands.undo();
    expect([...shownCids(other.getHTML())]).toEqual([]);
    expect(other.getText()).toContain("One");
    other.destroy();
  });
});

describe("reply and forward", () => {
  it("adds Re: and Fwd: without stacking prefixes", () => {
    expect(replySubject("RE: Re: Fwd: Offsite")).toBe("Re: Fwd: Offsite");
    expect(replySubject("Re: Re: Re: Planning")).toBe("Re: Planning");
    expect(replySubject("AW: Termin")).toBe("Re: Termin");
    expect(replySubject(null)).toBe("Re:");
    expect(forwardSubject("Fwd: FW: Report")).toBe("Fwd: Report");
    expect(forwardSubject("Re: Report")).toBe("Fwd: Re: Report");
  });

  it("threads replies with In-Reply-To and References", () => {
    expect(threadingHeaders(original)).toEqual({
      inReplyTo: ["m3@example.org"],
      references: ["m1@example.org", "m2@example.org", "m3@example.org"],
    });
    expect(threadingHeaders({ messageId: ["only@x"], references: null, inReplyTo: null })).toEqual({ inReplyTo: ["only@x"], references: ["only@x"] });
  });

  it("replies to the sender, and reply all leaves out every own address", () => {
    expect(replyRecipients(original, own, false)).toEqual({ to: [{ name: "Marco", email: "marco@example.org" }], cc: [] });
    expect(replyRecipients(original, own, true)).toEqual({
      to: [
        { name: "Marco", email: "marco@example.org" },
        { name: "Emma", email: "emma@example.org" },
      ],
      cc: [{ name: "Kenji", email: "kenji@example.org" }],
    });
    expect(replyRecipients({ ...original, replyTo: [{ name: "List", email: "list@example.org" }] }, own, false).to).toEqual([
      { name: "List", email: "list@example.org" },
    ]);
  });

  it("quotes sanitized HTML: no scripts, handlers, remote images or unresolved inline images", () => {
    const quote = replyQuoteHtml("On Friday, Marco wrote:", quotedBody(original));
    expect(quote).toMatch(/^<p>On Friday, Marco wrote:<\/p><blockquote>/);
    expect(quote).not.toMatch(/<script|onclick|tracker\.example|<img|javascript:|<style/);
    expect(quote).toContain("Hi");
  });

  it("keeps inline images that are carried along, marked with their new Content-ID", () => {
    const quote = quotedBody(original, new Map([["logo", { url: "blob:local/1", cid: "n1@rustpost" }]]));
    expect(quote).toContain('<img src="blob:local/1" data-cid="n1@rustpost">');
  });

  it("ignores markers written by the sender", () => {
    for (const forged of ["data:image/png;rp-cid,%E0", "data:image/png;rp-cid,logo"]) {
      const email: Email = { ...original, bodyValues: { ...original.bodyValues, "2": { value: `<p>Hi <img src="cid:logo"><img src="${forged}"></p>`, isEncodingProblem: false, isTruncated: false } } };
      expect(quotedBody(email, new Map([["logo", { url: "blob:local/1", cid: "n1@rustpost" }]]))).toBe('<p>Hi <img src="blob:local/1" data-cid="n1@rustpost"></p>');
    }
  });

  it("does not reuse a received Content-ID that would not survive the trip back", () => {
    for (const received of ["Image001.PNG@01DA", "a\u0085b@c"]) {
      const email: Email = { ...original, bodyValues: { ...original.bodyValues, "2": { value: `<p><img src="cid:${received}"></p>`, isEncodingProblem: false, isTruncated: false } } };
      const quote = quotedBody(email, new Map([[received.toLowerCase(), { url: "blob:local/1", cid: "n1@rustpost" }]]));
      expect(prepareEmailHtml(quote, ["n1@rustpost"])).toEqual({ html: '<p><img src="cid:n1@rustpost"></p>', cids: new Set(["n1@rustpost"]) });
    }
  });

  it("quotes plain text as paragraphs, escaped", () => {
    const text: Email = { ...original, htmlBody: [], bodyValues: { "1": { value: "a <b>\n\nc", isEncodingProblem: false, isTruncated: false } } };
    expect(quotedBody(text)).toBe("<p>a &#60;b&#62;</p><p>c</p>");
  });
});

describe("addresses", () => {
  it("parses lists with names, quotes and separators, and flags invalid ones", () => {
    expect(parseAddresses('"López, Ana" <ana@acme.es>; bob@x.org,\nnot-an-address')).toEqual([
      { name: "López, Ana", email: "ana@acme.es", valid: true },
      { name: null, email: "bob@x.org", valid: true },
      { name: null, email: "not-an-address", valid: false },
    ]);
  });

  it("suggests seen addresses by name or address, accent-insensitive, and survives a failing source", async () => {
    const seen = new SeenAddressSource(() => [
      { name: "Lucía Fernández", email: "lucia@acme.es" },
      { name: null, email: "lucia@acme.es" },
      { name: "Marco Rossi", email: "marco@brindlemoor.example" },
    ]);
    const failing = { id: "directory", search: () => Promise.reject(new Error("down")) };
    const book = new AddressBook([failing, seen]);
    // Each answer is tagged with the source that gave it, for forgetting and expanding.
    expect(await book.search("luc")).toEqual([{ name: "Lucía Fernández", email: "lucia@acme.es", sourceId: "seen" }]);
    expect(await book.search("ross")).toEqual([{ name: "Marco Rossi", email: "marco@brindlemoor.example", sourceId: "seen" }]);
    expect(await book.search("zzz")).toEqual([]);
  });
});
