import type { Email, EmailAddress, EmailBodyPart, Identity, Mailbox, MailboxRole } from "@rustpost/jmap-client";
import { MOCK_BLOBS } from "./blobs.ts";

export const ACCOUNT_ID = "A7c2f9d1";
export const ME: EmailAddress = { name: "Demo User", email: "demo@rustpost.test" };

/** The demo user's addresses: the primary one first, then an alias. */
export function identities(): Identity[] {
  return [
    {
      id: "I1",
      name: ME.name ?? "",
      email: ME.email,
      replyTo: null,
      bcc: null,
      textSignature: "Demo User\nRustPost demo · demo@rustpost.test",
      htmlSignature: "<p><strong>Demo User</strong><br>RustPost demo · demo@rustpost.test</p>",
      mayDelete: false,
    },
    {
      id: "I2",
      name: "RustPost Support",
      email: "support@rustpost.test",
      replyTo: null,
      bcc: null,
      textSignature: "",
      htmlSignature: "",
      mayDelete: false,
    },
  ];
}

const MAILBOXES: [id: string, name: string, role: MailboxRole | null, sortOrder: number, parentId?: string][] = [
  ["Mi1n8x", "INBOX", "inbox", 1],
  ["Ms3n7t", "Sent", "sent", 2],
  ["Md2r4f", "Drafts", "drafts", 3],
  ["Ma9r1c", "Archive", "archive", 4],
  ["Mj6k2p", "Junk", "junk", 5],
  ["Mt5r3h", "Trash", "trash", 6],
  ["Mp0r7y", "Proyectos", null, 10],
  ["Mc1l3n", "Clientes", null, 10, "Mp0r7y"],
  ["Mr4c8t", "Receipts", null, 11],
];

/** The notes folder (docs/virtual-folders.md): "IA" to the server, shown by its own label; only assistants write to it. */
export const NOTES_MAILBOX_ID = "Mn0t3s";
const NOTES_MAILBOX: (typeof MAILBOXES)[number] = [NOTES_MAILBOX_ID, "IA", null, 7];

/** `notes: false` leaves the notes folder out, as on a server without the notes capability. */
export function mailboxes({ notes = true }: { notes?: boolean } = {}): Mailbox[] {
  return [...MAILBOXES, ...(notes ? [NOTES_MAILBOX] : [])].map(([id, name, role, sortOrder, parentId]) => {
    const isNotes = id === NOTES_MAILBOX_ID;
    return {
      id,
      name,
      parentId: parentId ?? null,
      role,
      sortOrder,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: {
        mayReadItems: true,
        // Only an assistant puts mail in the notes folder, and it has no subfolders.
        mayAddItems: !isNotes,
        mayRemoveItems: true,
        maySetSeen: true,
        maySetKeywords: true,
        mayCreateChild: !isNotes,
        // Special folders cannot be renamed, moved or deleted (webmail v2 contract); the notes folder can be deleted.
        mayRename: role === null && !isNotes,
        mayDelete: role === null,
        maySubmit: true,
      },
      isSubscribed: true,
      ...(notes ? { isNotes } : {}),
    };
  });
}

const box = (role: MailboxRole | "projects" | "clients" | "receipts") =>
  ({
    inbox: "Mi1n8x",
    sent: "Ms3n7t",
    drafts: "Md2r4f",
    archive: "Ma9r1c",
    junk: "Mj6k2p",
    trash: "Mt5r3h",
    projects: "Mp0r7y",
    clients: "Mc1l3n",
    receipts: "Mr4c8t",
  })[role];

const people = {
  lucia: { name: "Lucía Fernández", email: "lucia.fernandez@acme-iberia.es" },
  marco: { name: "Marco Rossi", email: "marco@brindlemoor.example" },
  priya: { name: "Priya Natarajan", email: "priya.n@quillfern-labs.example" },
  javier: { name: "Javier Morales", email: "jmorales@hosting-sur.es" },
  emma: { name: "Emma Thompson", email: "emma.thompson@pellmoor.example" },
  carmen: { name: "Carmen Ruiz", email: "carmen.ruiz@ayto-valencia.es" },
  sofia: { name: "Sofía Herrera", email: "sofia@cafe-la-esquina.mx" },
  daniel: { name: "Daniel Okafor", email: "daniel.okafor@wrenhollow.example" },
  ops: { name: "RustPost Ops", email: "ops@rustpost.test" },
  github: { name: "Forge Notifications", email: "notifications@forge.example" },
  news: { name: "The Rust Weekly", email: "newsletter@rustweekly.example" },
  travel: { name: "Viajes Mediterráneo", email: "reservas@viajesmed.example" },
  bank: { name: "Banco Horizonte", email: "avisos@bancohorizonte.example" },
  shop: { name: "Librería Atlántida", email: "pedidos@libreria-atlantida.example" },
  ana: { name: "Ana López", email: "ana.lopez@acme-iberia.es" },
  hr: { name: "People Team", email: "people@brindlemoor.example" },
  kenji: { name: "Kenji Watanabe", email: "kenji@wrenhollow.example" },
  spam: { name: "Prize Department", email: "winner@claim-now.example" },
  spam2: { name: "Soporte Técnico", email: "seguridad@banco-h0rizonte.example" },
};

interface Spec {
  mailbox: Parameters<typeof box>[0];
  from: EmailAddress;
  to?: EmailAddress[];
  cc?: EmailAddress[];
  subject: string;
  /** Minutes before now. */
  ago: number;
  text?: string;
  html?: string;
  unread?: boolean;
  flagged?: boolean;
  draft?: boolean;
  /** Category keywords the server's classifier would set (lower case, as the server stores them). */
  keywords?: string[];
  attachments?: string[];
  inline?: { blob: string; cid: string }[];
}

const m = (hours: number) => Math.round(hours * 60);
const d = (days: number, hour = 10) => days * 24 * 60 + hour * 7;

function newsletterHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>The Rust Weekly</title>
<style>
  body{margin:0;background:#f4efe9}
  .wrap{max-width:620px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;font-family:Georgia,serif}
  .masthead{background:#2b1d16;color:#f6d8c8;padding:24px 32px;font:700 22px/1.2 Arial,sans-serif;letter-spacing:.02em}
  .masthead small{display:block;font-weight:400;font-size:13px;color:#d1b3a3;margin-top:4px}
  .hero{width:100%;display:block;background:url(https://cdn.rustweekly.example/hero-bg.jpg)}
  .item{padding:20px 32px;border-bottom:1px solid #eee3dc}
  .item h2{font:700 18px/1.3 Arial,sans-serif;margin:0 0 6px;color:#8f3a1e}
  .item p{margin:0;color:#4a3f3a;font-size:15px;line-height:1.55}
  .cta{display:inline-block;margin:24px 32px;padding:12px 20px;background:#b5532f;color:#fff !important;border-radius:999px;text-decoration:none;font:700 14px Arial,sans-serif}
  .foot{padding:16px 32px 28px;color:#8b7d76;font:12px/1.5 Arial,sans-serif}
</style></head><body>
<div class="wrap">
  <div class="masthead">The Rust Weekly <small>Issue 612 · Systems, safety and speed</small></div>
  <img class="hero" src="https://cdn.rustweekly.example/issue-612/hero.png" width="620" height="220" alt="Issue 612 header">
  <div class="item"><h2>Async closures land in stable</h2><p>After years of design work, async closures are stable. We look at what changes for library authors and how to migrate your executors.</p></div>
  <div class="item"><h2>Faster builds with the parallel front end</h2><p>Benchmarks from three large workspaces show 20–35% faster cold builds. Here is how to turn it on today.</p></div>
  <div class="item"><h2>Interview: running mail at scale</h2><p>An operator explains how they moved two million mailboxes to a Rust stack without downtime.</p></div>
  <a class="cta" href="https://rustweekly.example/issues/612">Read the full issue</a>
  <div class="foot">You are receiving this because you subscribed at rustweekly.example.
  <a href="https://rustweekly.example/unsubscribe?u=8f2c">Unsubscribe</a>
  <img src="https://track.rustweekly.example/open.gif?u=8f2c" width="1" height="1" alt=""></div>
</div></body></html>`;
}

function travelHtml(): string {
  return `<html><head><style>
  .t{font-family:Arial,Helvetica,sans-serif;color:#1f2a30;max-width:600px;margin:auto}
  .band{background:#0f5c73;color:#fff;padding:18px 24px;border-radius:10px 10px 0 0;font-size:20px;font-weight:bold}
  .box{border:1px solid #d5e3e8;border-top:0;padding:20px 24px;border-radius:0 0 10px 10px}
  table.trip{width:100%;border-collapse:collapse;margin:12px 0}
  table.trip td{padding:8px 0;border-bottom:1px solid #edf3f5;font-size:14px}
  table.trip td.k{color:#5a6b73;width:40%}
  .btn{background:#e8a33d;color:#1f2a30;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold}
</style></head><body><div class="t">
  <div class="band">¡Tu viaje a Valencia está confirmado!</div>
  <div class="box">
   <img src="https://img.viajesmed.example/valencia-playa.jpg" width="550" height="200" alt="Playa de la Malvarrosa">
   <p>Hola Demo, gracias por reservar con nosotros. Estos son los detalles de tu reserva:</p>
   <table class="trip">
    <tr><td class="k">Localizador</td><td><b>VMD-48213</b></td></tr>
    <tr><td class="k">Hotel</td><td>Hotel Las Arenas, Valencia</td></tr>
    <tr><td class="k">Entrada</td><td>jueves, 4 de diciembre de 2026</td></tr>
    <tr><td class="k">Salida</td><td>domingo, 7 de diciembre de 2026</td></tr>
    <tr><td class="k">Huéspedes</td><td>2 adultos</td></tr>
   </table>
   <p><a class="btn" href="https://viajesmed.example/reservas/VMD-48213">Gestionar mi reserva</a></p>
   <p style="color:#5a6b73;font-size:12px">Viajes Mediterráneo S.L. · Calle de la Paz 12, Valencia</p>
  </div></div></body></html>`;
}

function inlineLogoHtml(): string {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;color:#222">
  <p><img src="cid:Logo@Libreria-Atlantida" width="120" height="40" alt="Librería Atlántida"></p>
  <h2 style="color:#b5532f;margin:16px 0 8px">Tu pedido está en camino</h2>
  <p>Hola, tu pedido <b>#LA-20931</b> salió hoy de nuestro almacén.</p>
  <table style="border-collapse:collapse;width:100%;margin:12px 0">
    <tr style="background:#faf1ec"><td style="padding:8px">«Cien años de soledad», G. García Márquez</td><td style="padding:8px;text-align:right">18,90 €</td></tr>
    <tr><td style="padding:8px">«The Rust Programming Language», 3.ª ed.</td><td style="padding:8px;text-align:right">42,50 €</td></tr>
    <tr style="border-top:2px solid #b5532f"><td style="padding:8px"><b>Total</b></td><td style="padding:8px;text-align:right"><b>61,40 €</b></td></tr>
  </table>
  <p><img src="cid:hero@libreria-atlantida" width="560" height="200" alt="Novedades de diciembre"></p>
  <p style="font-size:12px;color:#777">Seguimiento: <a href="https://envios.example/track/LA-20931">envios.example/track/LA-20931</a></p>
</div>`;
}

function phishingHtml(): string {
  return `<div style="font-family:Arial"><h2>Su cuenta ha sido bloqueada</h2>
  <p>Hemos detectado actividad inusual. Verifique su identidad en las próximas 24 horas.</p>
  <form action="https://banco-h0rizonte.example/login"><input name="password" placeholder="Contraseña"><button>Verificar</button></form>
  <p><a href="javascript:alert('pwned')">Verificar ahora</a></p>
  <script>document.location='https://banco-h0rizonte.example/'</script>
  <img src="x" onerror="alert(1)">
  <svg onload="alert(2)"><circle r="4"></circle></svg>
  <p style="background:url(https://banco-h0rizonte.example/pixel.png)">Banco Horizonte · Atención al cliente</p></div>`;
}

const SPECS: Spec[] = [
  // Inbox: today
  { mailbox: "inbox", from: people.lucia, cc: [people.ana], subject: "Revisión del contrato de hosting 2027", ago: 12, unread: true, flagged: true, keywords: ["rp-work", "rp-invoices", "rp-actionrequired"], attachments: ["Bx1a7f"], text: "Hola,\n\nTe adjunto la factura de noviembre y el borrador del contrato para 2027. ¿Podemos revisarlo el jueves a las 10:00?\n\nLos cambios principales:\n- Ampliamos el almacenamiento a 4 TB.\n- El SLA pasa a 99,95 %.\n- Precio congelado durante 12 meses.\n\nUn saludo,\nLucía" },
  { mailbox: "inbox", from: people.github, subject: "[rustpost/server] Fix IMAP IDLE timeout handling (#482)", ago: 38, unread: true, keywords: ["rp-development"], text: "Kenji Watanabe pushed 2 commits.\n\n  a1f9c3e  Reset IDLE timer on any client activity\n  7bd2e10  Add regression test for 29-minute timeout\n\nView it on the forge: https://forge.example/rustpost/server/pull/482\n\nYou are receiving this because you were mentioned." },
  { mailbox: "inbox", from: people.news, subject: "Issue 612: async closures, faster builds and mail at scale", ago: 95, unread: true, keywords: ["rp-promotions"], html: newsletterHtml() },
  { mailbox: "inbox", from: people.priya, to: [ME, people.daniel], subject: "Q3 report: numbers for the board", ago: m(3), flagged: true, keywords: ["rp-work", "rp-finance"], attachments: ["Bq3r9c", "Bc4h2t"], text: "Hi both,\n\nAttached is the Q3 report with the traffic chart. Highlights:\n\n• Revenue up 18% quarter over quarter\n• Churn down to 2.1%\n• Support tickets per customer down a third\n\nCan you sanity-check the chart before Friday? The board deck locks on Monday.\n\nThanks,\nPriya" },
  { mailbox: "inbox", from: people.marco, subject: "Re: Re: Re: Planning the offsite in Valencia", ago: m(5), unread: true, attachments: ["Bp7o1s"], text: "Great, so it's settled: Thursday to Sunday. I booked the hotel by the beach (see the photo from last year).\n\nOn Fri, 21 Nov, Emma Thompson wrote:\n> Thursday works for me if we can finish by Sunday lunch.\n>\n> On Thu, 20 Nov, Marco Rossi wrote:\n>> What about the first weekend of December?\n" },
  { mailbox: "inbox", from: people.shop, subject: "Tu pedido #LA-20931 está en camino", ago: m(7), keywords: ["rp-shopping"], html: inlineLogoHtml(), inline: [{ blob: "Bl0g0n", cid: "Logo@Libreria-Atlantida" }, { blob: "Bh3r0b", cid: "hero@libreria-atlantida" }] },
  // Yesterday and this week
  { mailbox: "inbox", from: people.travel, subject: "Confirmación de reserva VMD-48213 · Valencia", ago: d(1, 9), keywords: ["rp-travel"], html: travelHtml() },
  { mailbox: "inbox", from: people.emma, subject: "Re: Re: Planning the offsite in Valencia", ago: d(1, 14), text: "Thursday works for me if we can finish by Sunday lunch.\n\nEmma" },
  { mailbox: "inbox", from: people.javier, subject: "Mantenimiento programado del servidor mx2", ago: d(1, 18), unread: true, text: "Buenas,\n\nEl sábado de 02:00 a 04:00 (hora peninsular) reiniciaremos mx2 para aplicar actualizaciones del kernel. El correo entrante se encolará en mx1, no esperamos pérdida de mensajes.\n\nJavier Morales\nHosting Sur" },
  { mailbox: "inbox", from: people.daniel, subject: "Lunch & learn: property-based testing", ago: d(2), text: "Hey! I'm running a 30-minute lunch & learn on property-based testing with proptest next Wednesday. Bring your own lunch, I'll bring the shrinking examples.\n\nDaniel" },
  { mailbox: "inbox", from: people.carmen, subject: "Licencia de obras: documentación pendiente", ago: d(2, 16), flagged: true, keywords: ["rp-actionrequired"], text: "Estimado/a vecino/a:\n\nPara continuar con la tramitación de su expediente 2026/OBR/3381 necesitamos el plano de planta firmado por el técnico. Puede presentarlo en la sede electrónica.\n\nAtentamente,\nCarmen Ruiz\nAyuntamiento de Valencia" },
  { mailbox: "inbox", from: people.hr, subject: "Holiday calendar for 2027", ago: d(3), text: "Hi everyone,\n\nThe 2027 holiday calendar is now in the handbook. Remember to book your summer days before the end of February.\n\nThe People Team" },
  { mailbox: "inbox", from: people.sofia, subject: "¿Café el viernes?", ago: d(3, 12), unread: true, keywords: ["rp-personal"], text: "¡Hola! Estoy en Madrid el viernes por la tarde. ¿Te apetece un café en la esquina de siempre? 😊\n\nSofía" },
  { mailbox: "inbox", from: people.kenji, subject: "Benchmarks for the new blob store", ago: d(4), attachments: ["Bc4h2t"], text: "Ran the blob store benchmarks on the test box: p99 write latency went from 41 ms to 12 ms with the new chunker. Chart attached.\n\nKenji" },
  { mailbox: "inbox", from: people.bank, subject: "Su extracto de noviembre ya está disponible", ago: d(5), keywords: ["rp-finance"], text: "Estimado cliente:\n\nSu extracto mensual ya está disponible en la banca en línea. Por su seguridad, nunca le pediremos sus claves por correo electrónico.\n\nBanco Horizonte" },
  { mailbox: "inbox", from: people.ops, subject: "Weekly deliverability report", ago: d(6), text: "Messages delivered: 182,331\nBounced: 0.4%\nMarked as spam: 0.02%\n\nDKIM, SPF and DMARC: all passing.\n\n— RustPost Ops" },
  // Older this year
  { mailbox: "inbox", from: people.ana, subject: "Fotos de la cena de equipo", ago: d(9), attachments: ["Bp7o1s"], text: "¡Qué buena noche! Os paso la foto de grupo. Si alguien quiere el original en alta resolución, que me avise." },
  { mailbox: "inbox", from: people.priya, subject: "Re: Hiring plan for the platform team", ago: d(12), text: "Agreed on two backend roles first. I'll draft the job posts this week.\n\nPriya" },
  { mailbox: "inbox", from: people.github, subject: "[rustpost/web] Release v0.1.0-alpha.3", ago: d(15), text: "A new release is available: v0.1.0-alpha.3\n\nhttps://forge.example/rustpost/web/releases/v0.1.0-alpha.3" },
  { mailbox: "inbox", from: people.emma, subject: "Conference talk accepted!", ago: d(18), flagged: true, text: "Our talk on scaling JMAP got accepted for the spring conference in London. Time to write slides…\n\nEmma" },
  { mailbox: "inbox", from: people.marco, subject: "Planning the offsite in Valencia", ago: d(22), text: "What about the first weekend of December? Valencia should still be warm-ish.\n\nMarco" },
  { mailbox: "inbox", from: people.javier, subject: "Renovación de certificados TLS", ago: d(30), text: "Los certificados de mail.ejemplo.es se renovaron automáticamente. Caducan el 23 de febrero." },
  { mailbox: "inbox", from: people.news, subject: "Issue 611: the borrow checker, explained with trains", ago: d(33), html: newsletterHtml().replace("Issue 612", "Issue 611") },
  { mailbox: "inbox", from: people.daniel, subject: "Code review guidelines draft", ago: d(41), text: "First draft of the review guidelines is in the wiki. Comments welcome until Friday." },
  { mailbox: "inbox", from: people.lucia, subject: "Presupuesto aprobado", ago: d(55), text: "Buenas noticias: el comité aprobó el presupuesto del proyecto. Arrancamos en enero." },
  { mailbox: "inbox", from: people.kenji, subject: "Notes from the storage sync", ago: d(70), text: "- PostgreSQL backend passes the conformance suite\n- SQLite: WAL checkpoint tuning pending\n- Blob GC: design doc next week" },
  // Last year
  { mailbox: "inbox", from: people.sofia, subject: "¡Feliz año nuevo!", ago: d(330), text: "¡Que el año que viene venga cargado de cosas buenas! Un abrazo fuerte." },
  { mailbox: "inbox", from: people.emma, subject: "Welcome aboard", ago: d(400), text: "Welcome to the team! Your laptop arrives Monday; ping me with any questions." },

  // Sent
  { mailbox: "sent", from: ME, to: [people.lucia], subject: "Re: Revisión del contrato de hosting 2027", ago: 5, text: "¡Gracias, Lucía! El jueves a las 10:00 me va perfecto." },
  { mailbox: "sent", from: ME, to: [people.marco, people.emma], subject: "Re: Re: Planning the offsite in Valencia", ago: d(1, 15), text: "Thursday to Sunday works. Marco, can you book the hotel?" },
  { mailbox: "sent", from: ME, to: [people.priya], subject: "Re: Q3 report: numbers for the board", ago: m(2), text: "Looks great. One typo on slide 4; otherwise ship it." },
  { mailbox: "sent", from: ME, to: [people.sofia], subject: "Re: ¿Café el viernes?", ago: d(3, 13), text: "¡Claro! ¿A las 18:00?" },
  { mailbox: "sent", from: ME, to: [people.javier], subject: "Consulta sobre el plan de copias", ago: d(8), text: "Hola Javier, ¿las copias diarias incluyen también los adjuntos grandes?" },
  { mailbox: "sent", from: ME, to: [people.daniel], subject: "Re: Lunch & learn: property-based testing", ago: d(2, 11), text: "Count me in!" },
  { mailbox: "sent", from: ME, to: [people.hr], subject: "Vacation request: 22 Dec – 2 Jan", ago: d(20), text: "Hi, I'd like to request 22 Dec to 2 Jan off. Thanks!" },
  { mailbox: "sent", from: ME, to: [people.ana], subject: "Agenda para la reunión del lunes", ago: d(27), text: "1. Estado del proyecto\n2. Presupuesto\n3. Próximos pasos" },

  // Drafts
  { mailbox: "drafts", from: ME, to: [people.carmen], subject: "Documentación expediente 2026/OBR/3381", ago: d(2, 17), draft: true, text: "Buenos días, adjunto el plano firmado por" },
  { mailbox: "drafts", from: ME, to: [people.emma], subject: "Slides outline for the JMAP talk", ago: d(10), draft: true, text: "1. Why JMAP\n2. Our architecture\n3. Scaling lessons\n4. Demo" },
  { mailbox: "drafts", from: ME, to: [], subject: "", ago: d(1, 20), draft: true, text: "Ideas para el blog: migraciones sin cortes, GAL para pymes…" },

  // Archive
  { mailbox: "archive", from: people.priya, subject: "Q2 report", ago: d(95), attachments: ["Bq3r9c"], text: "Q2 report attached." },
  { mailbox: "archive", from: people.lucia, subject: "Factura octubre", ago: d(35), keywords: ["rp-invoices"], attachments: ["Bx1a7f"], text: "Adjunto la factura de octubre." },
  { mailbox: "archive", from: people.marco, subject: "Onboarding checklist", ago: d(120), text: "Here's the onboarding checklist we discussed." },
  { mailbox: "archive", from: people.javier, subject: "Alta del dominio ejemplo.es", ago: d(140), text: "El dominio ya está dado de alta y los registros MX apuntan a mx1 y mx2." },
  { mailbox: "archive", from: people.kenji, subject: "Design doc: blob deduplication", ago: d(150), text: "Design doc for content-addressed blob storage is ready for review." },
  { mailbox: "archive", from: people.ana, subject: "Acta de la reunión de septiembre", ago: d(80), text: "Os paso el acta. Revisad los puntos de acción." },
  { mailbox: "archive", from: people.emma, subject: "Travel receipts", ago: d(100), attachments: ["Bx1a7f"], text: "Receipts from the Berlin trip attached." },
  { mailbox: "archive", from: people.daniel, subject: "Postmortem: queue backlog on 3 Sep", ago: d(84), text: "Root cause: a stuck DNS resolver. Action items in the doc." },

  // Junk
  { mailbox: "junk", from: people.spam2, subject: "URGENTE: verifique su cuenta en 24 horas", ago: d(1, 3), unread: true, html: phishingHtml() },
  { mailbox: "junk", from: people.spam, subject: "Congratulations! You have won a $1,000 gift card", ago: d(2, 5), unread: true, html: '<div style="text-align:center;font-family:Impact,sans-serif"><h1 style="color:#d00">YOU WON!!!</h1><img src="https://claim-now.example/giftcard.png" width="400" height="200" alt="Gift card"><p><a href="https://claim-now.example/claim">CLAIM NOW</a></p></div>' },
  { mailbox: "junk", from: { name: "Crypto Insider", email: "alpha@moonshot.example" }, subject: "This coin will 100x by Friday", ago: d(4, 2), text: "Not financial advice. Buy now." },
  { mailbox: "junk", from: { name: "Pharmacy Online", email: "deals@pills.example" }, subject: "Discount meds, no prescription", ago: d(6, 4), text: "Best prices online." },

  // Trash
  { mailbox: "trash", from: people.github, subject: "[rustpost/server] CI failed on main", ago: d(3, 8), text: "Build #1182 failed: clippy warnings in rp-imap." },
  { mailbox: "trash", from: people.news, subject: "Issue 610: zero-copy parsing", ago: d(40), html: newsletterHtml().replace("Issue 612", "Issue 610") },
  { mailbox: "trash", from: people.shop, subject: "Últimos días: 20 % en novela negra", ago: d(12), text: "Solo hasta el domingo." },
  { mailbox: "trash", from: people.hr, subject: "Reminder: benefits enrolment", ago: d(25), text: "Enrolment closes next Friday." },
  { mailbox: "trash", from: people.bank, subject: "Nueva tarjeta enviada", ago: d(60), text: "Su nueva tarjeta llegará en 3–5 días laborables." },

  // Custom folders
  { mailbox: "projects", from: people.ana, subject: "Proyecto GAL: requisitos", ago: d(14), flagged: true, text: "Requisitos iniciales para la libreta global de direcciones:\n- Sincronización con LDAP\n- Búsqueda por nombre y departamento\n- Fotos de perfil" },
  { mailbox: "projects", from: people.lucia, subject: "Proyecto migración: calendario", ago: d(16), unread: true, text: "Propuesta de calendario: piloto en enero, migración completa en marzo." },
  { mailbox: "projects", from: people.daniel, subject: "Load testing results", ago: d(19), attachments: ["Bc4h2t"], text: "10k concurrent IMAP sessions on one node, 38% CPU. Chart attached." },
  { mailbox: "clients", from: people.carmen, subject: "Reunión de seguimiento del proyecto municipal", ago: d(8, 11), text: "Les propongo vernos el martes a las 12:00 en el ayuntamiento para revisar el avance." },
  { mailbox: "receipts", from: people.shop, subject: "Factura del pedido #LA-20817", ago: d(45), attachments: ["Bx1a7f"], text: "Gracias por tu compra. Adjuntamos la factura." },
  { mailbox: "receipts", from: people.travel, subject: "Recibo de pago VMD-47002", ago: d(110), text: "Pago recibido: 412,00 €." },
  { mailbox: "receipts", from: { name: "Cloud Hosting", email: "billing@cloudhost.example" }, subject: "Your invoice for October", ago: d(36), attachments: ["Bx1a7f"], text: "Your invoice for October is attached. Amount due: $84.00." },
];

function part(partId: string, type: string, size: number, extra: Partial<EmailBodyPart> = {}): EmailBodyPart {
  return {
    partId,
    blobId: `G${partId}`,
    size,
    name: null,
    type,
    charset: type.startsWith("text/") ? "utf-8" : null,
    disposition: null,
    cid: null,
    ...extra,
  };
}

function htmlToPreview(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style[^>]*>/gi, " ")
    .replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ")
    .replace(/<title[\s\S]*?<\/title[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildEmails(now = Date.now()): Email[] {
  return SPECS.map((spec, index) => {
    const id = `E${(index + 1).toString(36).padStart(3, "0")}k${(index * 7919) % 997}`;
    const receivedAt = new Date(now - spec.ago * 60_000);
    receivedAt.setSeconds(0, 0);
    const keywords: Email["keywords"] = {};
    if (!spec.unread) keywords.$seen = true;
    if (spec.flagged) keywords.$flagged = true;
    if (spec.draft) keywords.$draft = true;
    for (const keyword of spec.keywords ?? []) keywords[keyword] = true;

    const bodyValues: Email["bodyValues"] = {};
    const textBody: EmailBodyPart[] = [];
    const htmlBody: EmailBodyPart[] = [];
    if (spec.html) {
      const text = htmlToPreview(spec.html);
      bodyValues["1"] = { value: text, isEncodingProblem: false, isTruncated: false };
      bodyValues["2"] = { value: spec.html, isEncodingProblem: false, isTruncated: false };
      textBody.push(part(`${id}-1`, "text/plain", text.length));
      htmlBody.push(part(`${id}-2`, "text/html", spec.html.length));
      textBody[0]!.partId = "1";
      htmlBody[0]!.partId = "2";
    } else {
      const text = spec.text ?? "";
      bodyValues["1"] = { value: text, isEncodingProblem: false, isTruncated: false };
      textBody.push({ ...part(`${id}-1`, "text/plain", text.length), partId: "1" });
      htmlBody.push({ ...part(`${id}-1`, "text/plain", text.length), partId: "1" });
    }

    const attachments: EmailBodyPart[] = [];
    (spec.inline ?? []).forEach((inline, n) => {
      const blob = MOCK_BLOBS.find((candidate) => candidate.id === inline.blob)!;
      attachments.push({
        partId: `${3 + n}`,
        blobId: blob.id,
        size: blob.size,
        name: blob.name,
        type: blob.type,
        charset: null,
        disposition: "inline",
        cid: `<${inline.cid}>`,
      });
    });
    (spec.attachments ?? []).forEach((blobId, n) => {
      const blob = MOCK_BLOBS.find((candidate) => candidate.id === blobId)!;
      attachments.push({
        partId: `${10 + n}`,
        blobId: blob.id,
        size: blob.size,
        name: blob.name,
        type: blob.type,
        charset: null,
        disposition: "attachment",
        cid: null,
      });
    });

    const previewSource = spec.html ? htmlToPreview(spec.html) : (spec.text ?? "");
    const to = spec.to ?? [ME];
    return {
      id,
      blobId: `M${id}`,
      threadId: `T${id}`,
      mailboxIds: { [box(spec.mailbox)]: true },
      keywords,
      size: (spec.html ?? spec.text ?? "").length + attachments.reduce((sum, a) => sum + a.size, 0) + 800,
      receivedAt: receivedAt.toISOString(),
      messageId: [`${id}@mock.rustpost.test`],
      inReplyTo: null,
      references: null,
      sender: null,
      from: [spec.from],
      to,
      cc: spec.cc ?? null,
      bcc: null,
      replyTo: null,
      subject: spec.subject,
      sentAt: receivedAt.toISOString(),
      hasAttachment: (spec.attachments ?? []).length > 0,
      preview: previewSource.replace(/\s+/g, " ").trim().slice(0, 256),
      textBody,
      htmlBody,
      attachments,
      bodyValues,
    } satisfies Email;
  });
}

/** A message that "arrives" while the demo is open, to show polling. */
export function arrivingEmail(now = Date.now()): Email {
  const [email] = buildEmails(now);
  return {
    ...email!,
    id: "Enew01",
    blobId: "MEnew01",
    threadId: "TEnew01",
    mailboxIds: { [box("inbox")]: true },
    keywords: {},
    from: [people.ops],
    cc: null,
    subject: "Polling works: this message arrived while you were reading",
    preview: "The webmail asks the server for changes every 30 seconds and when the window regains focus.",
    bodyValues: {
      "1": {
        value:
          "The webmail asks the server for changes every 30 seconds and when the window regains focus. It compares the state strings and only redraws what changed.\n\n— RustPost Ops",
        isEncodingProblem: false,
        isTruncated: false,
      },
    },
    textBody: [part("Enew01-1", "text/plain", 160, { partId: "1" })],
    htmlBody: [part("Enew01-1", "text/plain", 160, { partId: "1" })],
    attachments: [],
    hasAttachment: false,
    receivedAt: new Date(now).toISOString(),
  };
}
