import type { Email, EmailBodyPart, NoteKind } from "@rustpost/jmap-client";
import { ME, NOTES_MAILBOX_ID } from "./data.ts";
import { MOCK_OAUTH_CLAUDE, MOCK_OAUTH_REGISTERED } from "./oauth.ts";

/** The sender the server sets on every note (docs/virtual-folders.md 5): nobody's domain. */
export const ASSISTANT_ADDRESS = "assistant@rustpost.invalid";

/** What the server records next to a note's message (the `note` row). */
export interface MockNote {
  emailId: string;
  kind: NoteKind;
  key: string | null;
  clientId: string;
  clientName: string;
  createdAt: string;
  about: string[];
  sources: string[];
}

const PREFIX: Record<NoteKind, string> = { brief: "Brief", summary: "Summary", note: "Note", tasks: "Tasks" };

const CLAUDE = { id: MOCK_OAUTH_CLAUDE, name: "Claude" };
const HELPER = { id: MOCK_OAUTH_REGISTERED, name: "Inbox Helper" };

interface NoteSpec {
  kind: NoteKind;
  client: { id: string; name: string };
  key?: string;
  title: string;
  /** Minutes before now. */
  ago: number;
  unread?: boolean;
  /** Subjects of sample messages. */
  about?: string[];
  sources?: string[];
  /** Markdown, as the assistant wrote it. */
  body: string;
}

const HOSTING = "Revisión del contrato de hosting 2027";
const OFFSITE = "Re: Re: Re: Planning the offsite in Valencia";
const Q3 = "Q3 report: numbers for the board";

const SPECS: NoteSpec[] = [
  {
    kind: "brief",
    client: CLAUDE,
    key: "brief-hosting-2027",
    title: "Contract review with Lucía, Thursday 10:00",
    ago: 30,
    unread: true,
    about: [HOSTING],
    sources: [HOSTING, "Re: Revisión del contrato de hosting 2027", "Factura octubre"],
    body: "**What:** the 2027 hosting contract with Acme Iberia.\n\n**Changes Lucía proposes:**\n\n- Storage grows to 4 TB.\n- The SLA goes up to 99.95 %.\n- The price stays frozen for 12 months.\n\n**To decide:** whether the frozen price is worth a two-year term.",
  },
  {
    kind: "brief",
    client: CLAUDE,
    title: "Valencia offsite, Thursday to Sunday",
    ago: 2 * 24 * 60,
    about: [OFFSITE],
    sources: [OFFSITE, "Re: Re: Planning the offsite in Valencia", "Confirmación de reserva VMD-48213 · Valencia"],
    body: "Marco booked the hotel by the beach. Emma needs to finish by Sunday lunch.\n\nBooking **VMD-48213**, Hotel Las Arenas, two adults.",
  },
  {
    kind: "summary",
    client: CLAUDE,
    key: "daily-summary",
    title: "Your day",
    ago: 60,
    unread: true,
    sources: ["[rustpost/server] Fix IMAP IDLE timeout handling (#482)", "Issue 612: async closures, faster builds and mail at scale", Q3, "Mantenimiento programado del servidor mx2"],
    body: "- Kenji pushed the IDLE timeout fix (#482).\n- Priya wants the Q3 chart checked before Friday.\n- mx2 restarts on Saturday from 02:00 to 04:00; no mail should be lost.\n- The Rust Weekly is out: async closures are stable.",
  },
  {
    kind: "summary",
    client: HELPER,
    title: "Week 49 in your inbox",
    ago: 4 * 24 * 60,
    sources: ["Holiday calendar for 2027", "¿Café el viernes?", "Benchmarks for the new blob store"],
    body: "Three threads need nothing from you; Sofía is waiting for an answer about Friday.",
  },
  {
    kind: "note",
    client: CLAUDE,
    title: "Q3 report: numbers to check",
    ago: 150,
    about: [Q3],
    sources: [Q3, "Re: Q3 report: numbers for the board"],
    body: "Revenue is up 18 % quarter over quarter, but the chart on slide 4 still shows the Q2 scale.",
  },
  {
    kind: "note",
    client: HELPER,
    title: "Certificates renew on 23 February",
    ago: 5 * 24 * 60,
    about: ["Renovación de certificados TLS"],
    sources: ["Renovación de certificados TLS"],
    body: "The certificates of mail.ejemplo.es renewed by themselves and expire on 23 February.",
  },
  {
    kind: "tasks",
    client: CLAUDE,
    key: "tasks-this-week",
    title: "Before Friday",
    ago: 240,
    unread: true,
    sources: [Q3, "Licencia de obras: documentación pendiente", "Holiday calendar for 2027"],
    body: "☐ Check the Q3 chart for Priya\n☐ Send the signed floor plan for file 2026/OBR/3381\n☑ Read the 2027 holiday calendar\n☐ Book summer days before the end of February",
  },
  {
    kind: "tasks",
    client: CLAUDE,
    title: "Offsite preparation",
    ago: 3 * 24 * 60,
    about: [OFFSITE],
    sources: [OFFSITE, "Re: Re: Planning the offsite in Valencia"],
    body: "☑ Agree on the dates\n☐ Prepare the agenda\n☐ Book the team dinner",
  },
];

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A small stand-in for the server's Markdown rendering: paragraphs, lists and bold. */
function render(markdown: string): string {
  return markdown
    .split(/\n{2,}/)
    .map((block) => {
      const inline = (text: string) => escape(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      const lines = block.split("\n");
      if (lines.every((line) => line.startsWith("- "))) return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join("")}</ul>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("\n");
}

function bodyPart(partId: string, type: string, size: number): EmailBodyPart {
  return { partId, blobId: null, size, name: null, type, charset: "utf-8", disposition: null, cid: null };
}

/**
 * The sample notes, as the server writes them: messages in the notes folder
 * from the assistant, with the kind as a keyword and a subject prefix, and
 * the records that say who wrote them and what they are about.
 */
export function buildNotes(now: number, emails: readonly Email[]): { emails: Email[]; notes: MockNote[] } {
  const idOf = (subject: string) => emails.find((email) => email.subject === subject)?.id;
  const ids = (subjects: string[] = []) => subjects.map(idOf).filter((id): id is string => id !== undefined);
  const built = SPECS.map((spec, index) => {
    const id = `Enote${index + 1}`;
    const receivedAt = new Date(now - spec.ago * 60_000);
    receivedAt.setSeconds(0, 0);
    const sources = ids(spec.sources);
    const footer = `--\nWritten by ${spec.client.name} through MCP.${sources.length > 0 ? `\nBased on: ${(spec.sources ?? []).join(", ")}` : ""}`;
    const text = `${spec.body}\n\n${footer}`;
    const html = `${render(spec.body)}\n<hr><p><small>${escape(footer.slice(3)).replace(/\n/g, "<br>")}</small></p>`;
    const email: Email = {
      id,
      blobId: `M${id}`,
      threadId: `T${id}`,
      mailboxIds: { [NOTES_MAILBOX_ID]: true },
      keywords: { [`$${spec.kind}`]: true, ...(spec.unread ? {} : { $seen: true }) },
      size: text.length + html.length + 600,
      receivedAt: receivedAt.toISOString(),
      messageId: [`${id}@rustpost.invalid`],
      inReplyTo: null,
      references: null,
      sender: null,
      from: [{ name: `${spec.client.name} (assistant)`, email: ASSISTANT_ADDRESS }],
      to: [ME],
      cc: null,
      bcc: null,
      replyTo: null,
      subject: `[${PREFIX[spec.kind]}] ${spec.title}`,
      sentAt: receivedAt.toISOString(),
      hasAttachment: false,
      // From the Markdown, marks and all, as the server takes it.
      preview: spec.body.replace(/\s+/g, " ").trim().slice(0, 256),
      textBody: [bodyPart("1", "text/plain", text.length)],
      htmlBody: [bodyPart("2", "text/html", html.length)],
      attachments: [],
      bodyValues: {
        "1": { value: text, isEncodingProblem: false, isTruncated: false },
        "2": { value: html, isEncodingProblem: false, isTruncated: false },
      },
    };
    const note: MockNote = {
      emailId: id,
      kind: spec.kind,
      key: spec.key ?? null,
      clientId: spec.client.id,
      clientName: spec.client.name,
      createdAt: receivedAt.toISOString(),
      about: ids(spec.about),
      sources,
    };
    return { email, note };
  });
  return { emails: built.map(({ email }) => email), notes: built.map(({ note }) => note) };
}
