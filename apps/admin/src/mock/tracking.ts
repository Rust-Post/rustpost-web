import {
  LOG_LEVELS,
  TRACE_DIRECTIONS,
  TRACE_STATUSES,
  type AttemptTls,
  type Delivery,
  type LogLine,
  type Trace,
  type TraceEvent,
  type TraceSummary,
  type Verdict,
} from "../api/tracking.ts";
import type { FieldError } from "../api/types.ts";
import { SERVER_HOSTNAME } from "./data.ts";

/**
 * The mock's tracking center and log ("Tracking center and logs" in
 * docs/admin-api.md): sample traces of every kind spread over the last 30
 * days, the search with its role scoping, and a log buffer that keeps
 * getting new lines.
 */

/** What the mock server tells this module about the signed-in admin. */
export interface TrackingActor {
  serverAdmin: boolean;
  manages: (domain: string) => boolean;
}

export interface MockTrackingOptions {
  now: () => number;
  /** New log lines appear as time passes (the dev mock; tests add lines themselves). */
  liveLog?: boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function problem(status: number, code: string, title: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ type: "about:blank", title, status, code, ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

function invalid(field: string): Response {
  const errors: FieldError[] = [{ field, code: "value.invalid" }];
  return problem(422, "request.invalid", "Invalid request", { errors });
}

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** A deterministic pseudo-random number in [0, 1). */
function noise(n: number, salt: number): number {
  const x = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function pick<T>(list: readonly T[], n: number): T {
  return list[((n % list.length) + list.length) % list.length]!;
}

function hex(value: number, width: number): string {
  return Math.abs(Math.floor(value)).toString(16).padStart(width, "0").slice(-width);
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// ── Sample traces ──────────────────────────────────────────────────────────

interface Remote {
  domain: string;
  helo: string;
  ip: string;
  mx: string;
  people: string[];
  /** What DANE says about its MX host (docs/dane.md 3). */
  tlsPolicy: "dane" | "dane-encrypt-only" | "opportunistic";
}

/** Other mail systems, on documentation addresses (RFC 5737, RFC 3849). */
const REMOTES: Remote[] = [
  { domain: "partner.example", helo: "mx1.partner.example", ip: "198.51.100.24", mx: "mx1.partner.example", people: ["marta.keller", "purchasing", "s.okoye"], tlsPolicy: "dane" },
  { domain: "university.example", helo: "smtp.university.example", ip: "2001:db8:40::25", mx: "mail.university.example", people: ["registrar", "j.alvarez", "library"], tlsPolicy: "opportunistic" },
  { domain: "shop.example", helo: "out-7.mailer.shop.example", ip: "203.0.113.80", mx: "inbound.shop.example", people: ["orders", "support", "newsletter"], tlsPolicy: "opportunistic" },
  { domain: "cityhall.example", helo: "relay.cityhall.example", ip: "198.51.100.140", mx: "mx.cityhall.example", people: ["permits", "info", "t.nguyen"], tlsPolicy: "dane-encrypt-only" },
];

/**
 * The TLS of a session with `remote`. DANE decides it where the domain uses
 * it: the certificate matched (`dane`), or was not checked (`dane-encrypt-only`).
 */
function remoteTls(remote: Remote, otherwise: AttemptTls): { tls: AttemptTls; tlsPolicy: string } {
  if (remote.tlsPolicy === "dane") return { tls: { version: "TLSv1.3", verified: true }, tlsPolicy: "dane" };
  if (remote.tlsPolicy === "dane-encrypt-only") return { tls: { version: "TLSv1.3", verified: null }, tlsPolicy: "dane-encrypt-only" };
  return { tls: otherwise, tlsPolicy: "opportunistic" };
}

const SUSPECTS = [
  { domain: "win-prizes.example", helo: "host-203-0-113-66.dyn.example", ip: "203.0.113.66" },
  { domain: "cheap-meds.example", helo: "[192.0.2.199]", ip: "192.0.2.199" },
  { domain: "invoice-update.example", helo: "mail.invoice-update.example", ip: "192.0.2.45" },
];

const LOCALS = [
  "ana@example.org",
  "kenji@acme.example",
  "lucia@example.org",
  "jonas@rustpost.test",
  "bruno@example.org",
  "amara@acme.example",
  "chloe@example.org",
  "ops@rustpost.test",
  "eva@acme.example",
  "david@example.org",
];

const SUBJECTS = [
  "Quarterly figures for review",
  "Re: Meeting on Thursday",
  "Your order has shipped",
  "Invoice 2026-1187",
  "Minutes of the board meeting",
  "Re: Contract draft, second round",
  "Welcome to the team",
  "Photos from the workshop",
  "Reminder: timesheets are due",
  "Fwd: Building access on Saturday",
];

const SPAM_SUBJECTS = ["You have WON a prize!!!", "Cheap watches, 90% off today", "Urgent: confirm your account now", "Final notice about your invoice"];

interface Seed {
  n: number;
  /** When the message arrived or was submitted. */
  at: number;
  now: number;
}

type Scenario = (seed: Seed) => Trace;

function traceId(n: number): string {
  return `0193${hex(0xa1b20000 + n * 7919, 8)}${hex(0x51f00000 + n * 104_729, 8)}${hex(0xabcdef000000 + n * 1_299_709, 12)}`;
}

const queueId = (n: number) => hex(0x4f2a0000 + n * 40_503, 8);
const messageId = (n: number, domain: string) => `${hex(0x9e3779b1 + n * 2_654_435, 10)}.${1000 + n}@${domain}`;
const mailSize = (n: number) => 1800 + Math.round(noise(n, 5) * 240_000);

function base(seed: Seed, direction: "inbound" | "outbound", fields: Partial<Trace> & Pick<Trace, "status" | "sender" | "recipients">): Trace {
  return {
    id: traceId(seed.n),
    time: iso(seed.at),
    direction,
    subject: pick(SUBJECTS, seed.n),
    messageId: messageId(seed.n, fields.sender ? domainOf(fields.sender) : "mailer.example"),
    size: mailSize(seed.n),
    spamScore: null,
    queueId: null,
    source: "smtp",
    client: null,
    account: null,
    verdict: null,
    deliveries: [],
    events: [],
    ...fields,
  };
}

function cleanVerdict(domain: string, score = 0): Verdict {
  return {
    action: "accept",
    reason: null,
    score,
    tests: [],
    spf: { result: "pass", domain },
    dkim: [{ result: "pass", domain, selector: "s2026" }],
    dmarc: { result: "pass", domain, policy: "reject" },
    dnsbl: null,
  };
}

function inboundDelivered({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n);
  const recipient = pick(LOCALS, n);
  const tls = n % 5 !== 3;
  const verdict = cleanVerdict(remote.domain);
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender: `${pick(remote.people, n)}@${remote.domain}`,
      recipients: [recipient],
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls },
      verdict,
      deliveries: [{ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "inbox" },
      ],
    },
  );
}

/** A message for mailboxes in two domains: a domain admin sees only their own recipient. */
function inboundTwoDomains({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 1);
  const recipients = ["ana@example.org", "kenji@acme.example"];
  const verdict = { ...cleanVerdict(remote.domain, 1.5), tests: [{ name: "MISSING_DATE", score: 1.5 }] };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender: `${pick(remote.people, n)}@${remote.domain}`,
      recipients,
      subject: "Joint project: kickoff agenda",
      spamScore: 1.5,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict,
      deliveries: recipients.map((recipient) => ({ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null })),
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 1.5 },
        ...recipients.map((recipient): TraceEvent => ({ time: iso(at + 1000), kind: "delivered", recipient, mailbox: "inbox" })),
      ],
    },
  );
}

/** A bounce from another server: the envelope sender is empty. */
function inboundBounce({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 2);
  const recipient = pick(LOCALS, n + 2);
  const verdict: Verdict = { ...cleanVerdict(remote.domain), spf: { result: "pass", domain: remote.helo }, dmarc: { result: "pass", domain: remote.domain, policy: "none" } };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender: "",
      recipients: [recipient],
      subject: "Undelivered Mail Returned to Sender",
      messageId: messageId(n, remote.domain),
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict,
      deliveries: [{ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "inbox" },
      ],
    },
  );
}

function inboundJunkScored({ n, at, now }: Seed): Trace {
  const suspect = pick(SUSPECTS, n);
  const recipient = pick(LOCALS, n + 3);
  const helo = suspect.helo.startsWith("[") ? { name: "HELO_IP", score: 1.5 } : { name: "HELO_UNRESOLVED", score: 1 };
  const tests = [{ name: "SPF_SOFTFAIL", score: 1.5 }, { name: "NO_DKIM", score: 1 }, { name: "NO_RDNS", score: 1.5 }, helo, { name: "MISSING_MESSAGE_ID", score: 1 }];
  const score = tests.reduce((sum, test) => sum + test.score, 0);
  const verdict: Verdict = {
    action: "junk",
    reason: "score",
    score,
    tests,
    spf: { result: "softfail", domain: suspect.domain },
    dkim: [],
    dmarc: { result: "none", domain: suspect.domain, policy: "none" },
    dnsbl: null,
  };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "junk",
      sender: `promo@${suspect.domain}`,
      recipients: [recipient],
      subject: pick(SPAM_SUBJECTS, n),
      messageId: null,
      spamScore: score,
      client: { ip: suspect.ip, helo: suspect.helo, tls: false },
      verdict,
      deliveries: [{ recipient, status: "junk", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: suspect.ip, helo: suspect.helo, tls: false },
        { time: iso(at + 2000), kind: "filtered", recipient: null, action: "junk", score },
        { time: iso(at + 2000), kind: "delivered", recipient, mailbox: "junk" },
      ],
    },
  );
}

/** Forged mail in the name of a domain whose DMARC policy is "quarantine". */
function inboundJunkDmarc({ n, at, now }: Seed): Trace {
  const forged = pick(REMOTES, n);
  const suspect = pick(SUSPECTS, n + 1);
  const recipient = pick(LOCALS, n + 4);
  const tests = [{ name: "DMARC_FAIL", score: 4 }, { name: "SPF_FAIL", score: 3 }];
  const verdict: Verdict = {
    action: "junk",
    reason: "dmarc-quarantine",
    score: 7,
    tests,
    spf: { result: "fail", domain: forged.domain },
    dkim: [{ result: "fail", domain: forged.domain, selector: "s2026" }],
    dmarc: { result: "fail", domain: forged.domain, policy: "quarantine" },
    dnsbl: null,
  };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "junk",
      sender: `${pick(forged.people, n)}@${forged.domain}`,
      recipients: [recipient],
      subject: "Please update the bank details on file",
      spamScore: 7,
      client: { ip: suspect.ip, helo: suspect.helo, tls: true },
      verdict,
      deliveries: [{ recipient, status: "junk", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: suspect.ip, helo: suspect.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "junk", score: 7 },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "junk" },
      ],
    },
  );
}

/** Forged mail in the name of one of our own domains, whose policy is "reject". */
function inboundRejectedDmarc({ n, at, now }: Seed): Trace {
  const suspect = pick(SUSPECTS, n + 2);
  const recipient = pick(LOCALS, n);
  const forged = domainOf(recipient);
  const reply = "550 5.7.1 message rejected: it fails the DMARC policy of the sender's domain";
  const verdict: Verdict = {
    action: "reject",
    reason: "dmarc-reject",
    score: 8.5,
    tests: [{ name: "DMARC_FAIL", score: 4 }, { name: "SPF_FAIL", score: 3 }, { name: "NO_RDNS", score: 1.5 }],
    spf: { result: "fail", domain: forged },
    dkim: [],
    dmarc: { result: "fail", domain: forged, policy: "reject" },
    dnsbl: null,
  };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "rejected",
      sender: `ceo@${forged}`,
      recipients: [recipient],
      subject: "Urgent wire transfer needed today",
      spamScore: 8.5,
      client: { ip: suspect.ip, helo: suspect.helo, tls: false },
      verdict,
      deliveries: [{ recipient, status: "rejected", reply, nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: suspect.ip, helo: suspect.helo, tls: false },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "reject", score: 8.5 },
        { time: iso(at + 1000), kind: "rejected", recipient: null, stage: "data", reason: "dmarc", reply },
      ],
    },
  );
}

function inboundRejectedSpam({ n, at, now }: Seed): Trace {
  const suspect = pick(SUSPECTS, n);
  const recipient = pick(LOCALS, n + 5);
  const reply = "550 5.7.1 message rejected as spam";
  const tests = [
    { name: "DNSBL_LISTED", score: 4 },
    { name: "SPF_FAIL", score: 3 },
    { name: "NO_DKIM", score: 1 },
    { name: "MISSING_FROM", score: 2 },
    { name: "MISSING_DATE", score: 1.5 },
    { name: "BULK_SENDER", score: 0.5 },
  ];
  const score = tests.reduce((sum, test) => sum + test.score, 0);
  const verdict: Verdict = {
    action: "reject",
    reason: "score",
    score,
    tests,
    spf: { result: "fail", domain: suspect.domain },
    dkim: [],
    dmarc: { result: "none", domain: suspect.domain, policy: "none" },
    dnsbl: "zen.blocklist.example",
  };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "rejected",
      sender: `bounce-${1000 + n}@${suspect.domain}`,
      recipients: [recipient],
      subject: pick(SPAM_SUBJECTS, n + 1),
      spamScore: score,
      client: { ip: suspect.ip, helo: suspect.helo, tls: false },
      verdict,
      deliveries: [{ recipient, status: "rejected", reply, nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: suspect.ip, helo: suspect.helo, tls: false },
        { time: iso(at + 2000), kind: "filtered", recipient: null, action: "reject", score },
        { time: iso(at + 2000), kind: "rejected", recipient: null, stage: "data", reason: "spam", reply },
      ],
    },
  );
}

/** A recipient refused before DATA: a trace without a message. */
function refusedAtRcpt(reason: "unknown_recipient" | "relay_denied" | "dnsbl"): Scenario {
  return ({ n, at, now }) => {
    const remote = reason === "unknown_recipient" ? pick(REMOTES, n) : pick(SUSPECTS, n);
    const sender = reason === "unknown_recipient" ? `${pick(pick(REMOTES, n).people, n)}@${remote.domain}` : `info@${remote.domain}`;
    const recipient =
      reason === "unknown_recipient"
        ? `${pick(["accounting", "old.employee", "anna", "helpdesk"], n)}@${pick(["example.org", "acme.example", "rustpost.test"], n)}`
        : reason === "relay_denied"
          ? `victim${n}@elsewhere.example`
          : pick(LOCALS, n + 1);
    const reply =
      reason === "unknown_recipient"
        ? `550 5.1.1 <${recipient}>: no such user here`
        : reason === "relay_denied"
          ? `550 5.7.1 <${recipient}>: relaying denied`
          : `550 5.7.1 client ${remote.ip} is listed by zen.blocklist.example`;
    return base(
      { n, at, now },
      "inbound",
      {
        status: "rejected",
        sender,
        recipients: [recipient],
        subject: null,
        messageId: null,
        size: null,
        client: { ip: remote.ip, helo: remote.helo, tls: reason === "unknown_recipient" },
        deliveries: [{ recipient, status: "rejected", reply, nextAttemptAt: null }],
        events: [
          { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: reason === "unknown_recipient" },
          { time: iso(at), kind: "rejected", recipient, stage: "rcpt", reason, reply },
        ],
      },
    );
  };
}

function inboundDeferred({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 3);
  const recipient = pick(LOCALS, n + 6);
  const reply = "451 4.3.0 temporary storage failure, try again later";
  return base(
    { n, at, now },
    "inbound",
    {
      status: "deferred",
      sender: `${pick(remote.people, n)}@${remote.domain}`,
      recipients: [recipient],
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict: cleanVerdict(remote.domain),
      deliveries: [{ recipient, status: "deferred", reply, nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 3000), kind: "deferred", recipient, reply },
      ],
    },
  );
}

const CLIENT_IPS = ["192.0.2.31", "2001:db8:77::1c", "192.0.2.118"];

/** The start of every outbound trace: who handed the message in, and its place in the queue. */
function outbound(seed: Seed, sender: string, recipients: string[], web: boolean, fields: Partial<Trace> & Pick<Trace, "status" | "deliveries">, later: TraceEvent[]): Trace {
  const { n, at } = seed;
  const ip = pick(CLIENT_IPS, n);
  const id = queueId(n);
  return base(seed, "outbound", {
    sender,
    recipients,
    queueId: id,
    source: web ? "web" : "smtp",
    client: web ? null : { ip, helo: `[${ip}]`, tls: true },
    account: sender,
    ...fields,
    events: [
      { time: iso(at), kind: "submitted", recipient: null, account: sender, source: web ? "web" : "smtp", clientIp: web ? null : ip, tls: true },
      { time: iso(at), kind: "queued", recipient: null, queueId: id },
      ...later,
    ],
  });
}

function outboundRemote({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n);
  const sender = pick(LOCALS, n);
  const recipient = `${pick(remote.people, n + 1)}@${remote.domain}`;
  const reply = `250 2.0.0 OK: queued as ${hex(0x7c0000 + n * 911, 6).toUpperCase()}`;
  return outbound({ n, at, now }, sender, [recipient], n % 3 === 1, { status: "delivered", deliveries: [{ recipient, status: "delivered", reply, nextAttemptAt: null }] }, [
    {
      time: iso(at + 4000),
      kind: "attempt",
      recipient,
      result: "delivered",
      local: false,
      remoteHost: remote.mx,
      remoteIp: remote.ip,
      ...remoteTls(remote, { version: "TLSv1.3", verified: true }),
      reply,
      nextAttemptAt: null,
    },
  ]);
}

function outboundLocal({ n, at, now }: Seed): Trace {
  const sender = pick(LOCALS, n);
  const recipient = pick(LOCALS, n + 3);
  const reply = "250 2.0.0 delivered to the mailbox";
  return outbound({ n, at, now }, sender, [recipient], true, { status: "delivered", deliveries: [{ recipient, status: "delivered", reply, nextAttemptAt: null }] }, [
    { time: iso(at + 1000), kind: "attempt", recipient, result: "delivered", local: true, remoteHost: null, remoteIp: null, tls: null, tlsPolicy: null, reply, nextAttemptAt: null },
  ]);
}

function outboundQueued({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 1);
  const sender = pick(LOCALS, n + 2);
  const recipients = [`${pick(remote.people, n)}@${remote.domain}`, `${pick(remote.people, n + 1)}@${remote.domain}`];
  return outbound(
    { n, at, now },
    sender,
    recipients,
    false,
    { status: "queued", deliveries: recipients.map((recipient) => ({ recipient, status: "queued", reply: null, nextAttemptAt: null })) },
    [],
  );
}

/** Still being retried: one attempt reached nobody, the next one got a 4xx. */
function outboundDeferred({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 2);
  const sender = pick(LOCALS, n + 4);
  const recipient = `${pick(remote.people, n)}@${remote.domain}`;
  const second = Math.min(at + 9 * MINUTE, now - MINUTE);
  const next = second + 22 * MINUTE;
  const reply = "451 4.7.1 greylisted, please try again in a few minutes";
  return outbound({ n, at, now }, sender, [recipient], false, { status: "deferred", deliveries: [{ recipient, status: "deferred", reply, nextAttemptAt: iso(next) }] }, [
    {
      time: iso(at + 32_000),
      kind: "attempt",
      recipient,
      result: "deferred",
      local: false,
      remoteHost: null,
      remoteIp: null,
      tls: null,
      // The host was tried, but didn't answer.
      tlsPolicy: remoteTls(remote, null).tlsPolicy,
      reply: null,
      nextAttemptAt: iso(second),
    },
    {
      time: iso(second),
      kind: "attempt",
      recipient,
      result: "deferred",
      local: false,
      remoteHost: remote.mx,
      remoteIp: remote.ip,
      ...remoteTls(remote, { version: "TLSv1.2", verified: null }),
      reply,
      nextAttemptAt: iso(next),
    },
  ]);
}

function outboundBounced({ n, at, now }: Seed): Trace {
  const remote = pick(REMOTES, n + 3);
  const sender = pick(LOCALS, n + 1);
  const recipient = `former.colleague@${remote.domain}`;
  const reply = `550 5.1.1 <${recipient}>: recipient address rejected: user unknown`;
  return outbound({ n, at, now }, sender, [recipient], n % 2 === 0, { status: "bounced", deliveries: [{ recipient, status: "bounced", reply, nextAttemptAt: null }] }, [
    {
      time: iso(at + 5000),
      kind: "attempt",
      recipient,
      result: "bounced",
      local: false,
      remoteHost: remote.mx,
      remoteIp: remote.ip,
      ...remoteTls(remote, false),
      reply,
      nextAttemptAt: null,
    },
    { time: iso(at + 6000), kind: "dsn", recipient, notice: "failure", to: sender },
  ]);
}

/** Retried for days, with a delay notice on the way, and given up in the end. */
function outboundExpired({ n, at, now }: Seed): Trace {
  const sender = pick(LOCALS, n + 5);
  const recipient = `office@unreachable-${n}.example`;
  const reply = "451 4.4.1 connection timed out";
  const attempts = [30_000, 15 * MINUTE, HOUR, 4 * HOUR, 12 * HOUR, 2 * DAY].filter((offset) => at + offset < now - HOUR);
  const last = Math.min(at + 3 * DAY, now - 30 * MINUTE);
  const events: TraceEvent[] = attempts.map((offset, index) => ({
    time: iso(at + offset),
    kind: "attempt",
    recipient,
    result: "deferred",
    local: false,
    remoteHost: null,
    remoteIp: null,
    tls: null,
    tlsPolicy: "opportunistic",
    reply,
    nextAttemptAt: iso(Math.min(at + (attempts[index + 1] ?? 3 * DAY), last)),
  }));
  if (attempts.length > 3) events.splice(4, 0, { time: iso(at + 4 * HOUR + 1000), kind: "dsn", recipient, notice: "delay", to: sender });
  events.push(
    { time: iso(last), kind: "attempt", recipient, result: "bounced", local: false, remoteHost: null, remoteIp: null, tls: null, tlsPolicy: "opportunistic", reply, nextAttemptAt: null },
    { time: iso(last + 1000), kind: "dsn", recipient, notice: "failure", to: sender },
  );
  return outbound({ n, at, now }, sender, [recipient], false, { status: "bounced", deliveries: [{ recipient, status: "bounced", reply, nextAttemptAt: null }] }, events);
}

/** Three recipients, three outcomes: a remote one, a local one and one that waits. */
function outboundMixed({ n, at, now }: Seed): Trace {
  const [first, second] = [pick(REMOTES, n), pick(REMOTES, n + 1)];
  const sender = "lucia@example.org";
  const remote = `${pick(first.people, n)}@${first.domain}`;
  const local = "kenji@acme.example";
  const waiting = `${pick(second.people, n)}@${second.domain}`;
  const next = Math.max(at + 20 * MINUTE, now + 11 * MINUTE);
  const accepted = "250 2.0.0 OK";
  const stored = "250 2.0.0 delivered to the mailbox";
  const busy = "421 4.3.2 system not accepting network messages";
  return outbound(
    { n, at, now },
    sender,
    [remote, local, waiting],
    false,
    {
      status: "deferred",
      subject: "Agenda for the partner meeting",
      deliveries: [
        { recipient: remote, status: "delivered", reply: accepted, nextAttemptAt: null },
        { recipient: local, status: "delivered", reply: stored, nextAttemptAt: null },
        { recipient: waiting, status: "deferred", reply: busy, nextAttemptAt: iso(next) },
      ],
    },
    [
      { time: iso(at + 1000), kind: "attempt", recipient: local, result: "delivered", local: true, remoteHost: null, remoteIp: null, tls: null, tlsPolicy: null, reply: stored, nextAttemptAt: null },
      {
        time: iso(at + 4000),
        kind: "attempt",
        recipient: remote,
        result: "delivered",
        local: false,
        remoteHost: first.mx,
        remoteIp: first.ip,
        ...remoteTls(first, { version: "TLSv1.3", verified: false }),
        reply: accepted,
        nextAttemptAt: null,
      },
      {
        time: iso(at + 6000),
        kind: "attempt",
        recipient: waiting,
        result: "deferred",
        local: false,
        remoteHost: second.mx,
        remoteIp: second.ip,
        ...remoteTls(second, { version: "TLSv1.3", verified: true }),
        reply: busy,
        nextAttemptAt: iso(next),
      },
    ],
  );
}

/**
 * DANE ruled the only MX host out: its signed TLSA records don't match the
 * certificate it presents (a key change done wrong), so the message waits.
 */
function outboundDaneFailed({ n, at, now }: Seed): Trace {
  const sender = pick(LOCALS, n);
  const recipient = "escrow@notary.example";
  const host = "mx.notary.example";
  const reply = `451 4.7.5 TLS handshake with ${host} failed: the certificate matches no TLSA record`;
  const times = [at + 3000, at + 16 * MINUTE, at + 76 * MINUTE].filter((time) => time < now - MINUTE);
  const next = Math.max(at + 5 * HOUR, now + 25 * MINUTE);
  return outbound(
    { n, at, now },
    sender,
    [recipient],
    false,
    { status: "deferred", subject: "Signed deed, final version", deliveries: [{ recipient, status: "deferred", reply, nextAttemptAt: iso(next) }] },
    times.map((time, index) => ({
      time: iso(time),
      kind: "attempt",
      recipient,
      result: "deferred",
      local: false,
      // No connection the first time: the TLSA lookup failed before it.
      remoteHost: index === 0 ? null : host,
      remoteIp: index === 0 ? null : "203.0.113.25",
      tls: null,
      // The policy holds the reason; the first time it came from the TLSA lookup.
      tlsPolicy: index === 0 ? `dane-fail: TLSA lookup for _25._tcp.${host} failed: SERVFAIL` : `dane-fail: ${reply}`,
      reply: index === 0 ? `451 4.7.5 ${host} cannot be used: TLSA lookup for _25._tcp.${host} failed: SERVFAIL` : reply,
      nextAttemptAt: iso(times[index + 1] ?? next),
    })),
  );
}

// ── Mail filters (docs/sieve.md 3.9) ──────────────────────────────────────

/** A newsletter the recipient's rules file into a folder. */
function inboundFiledByRules({ n, at, now }: Seed): Trace {
  const recipient = "ana@example.org";
  const sender = "newsletter@shop.example";
  const remote = REMOTES[2]!;
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender,
      recipients: [recipient],
      subject: "This week at the shop: winter sale",
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict: cleanVerdict(remote.domain),
      deliveries: [{ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "sieve", recipient, script: "rustpost-rules", result: "filed", mailboxes: [{ path: "Newsletters", role: null }], notes: [], error: null, steps: 14 },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "other", path: "Newsletters" },
      ],
    },
  );
}

/** A forward by the rules and an out-of-office reply. */
function inboundForwardedWithReply({ n, at, now }: Seed): Trace {
  const recipient = "kenji@acme.example";
  const remote = REMOTES[0]!;
  const sender = `purchasing@${remote.domain}`;
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender,
      recipients: [recipient],
      subject: "Invoice 2026-1204 for November",
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict: cleanVerdict(remote.domain),
      deliveries: [{ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "sieve", recipient, script: "rustpost-rules", result: "kept", mailboxes: [{ path: "INBOX", role: "inbox" }], notes: [], error: null, steps: 9 },
        { time: iso(at + 1000), kind: "redirected", recipient, to: ["accounting@acme.example"], queueId: queueId(n) },
        { time: iso(at + 1000), kind: "autoreply", recipient, source: "vacation_response", to: sender, sent: true, reason: null, queueId: queueId(n + 1) },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "inbox", path: "INBOX" },
      ],
    },
  );
}

/** A hand-written script that discards the message: nothing is stored. */
function inboundDiscardedByScript({ n, at, now }: Seed): Trace {
  const recipient = "bruno@example.org";
  const remote = REMOTES[3]!;
  const sender = `info@${remote.domain}`;
  return base(
    { n, at, now },
    "inbound",
    {
      status: "discarded",
      sender,
      recipients: [recipient],
      subject: "Road works on Calle Mayor",
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict: cleanVerdict(remote.domain),
      deliveries: [{ recipient, status: "discarded", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "sieve", recipient, script: "roundcube", result: "discarded", mailboxes: [], notes: [], error: null, steps: 6 },
        { time: iso(at + 1000), kind: "autoreply", recipient, source: "script", to: sender, sent: false, reason: "not_stored", queueId: null },
      ],
    },
  );
}

/** The same script failing: the message is kept, the error is recorded. */
function inboundScriptError({ n, at, now }: Seed): Trace {
  const recipient = "bruno@example.org";
  const remote = REMOTES[1]!;
  const sender = `j.alvarez@${remote.domain}`;
  return base(
    { n, at, now },
    "inbound",
    {
      status: "delivered",
      sender,
      recipients: [recipient],
      subject: "[seminar] Slides for Tuesday",
      spamScore: 0,
      client: { ip: remote.ip, helo: remote.helo, tls: true },
      verdict: cleanVerdict(remote.domain),
      deliveries: [{ recipient, status: "delivered", reply: "250 2.0.0 message accepted", nextAttemptAt: null }],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: remote.ip, helo: remote.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "accept", score: 0 },
        { time: iso(at + 1000), kind: "sieve", recipient, script: "roundcube", result: "error", mailboxes: [{ path: "INBOX", role: "inbox" }], notes: ["missing_mailbox"], error: 'line 6, column 5: folder "Lists/" does not exist', steps: 4 },
        { time: iso(at + 1000), kind: "delivered", recipient, mailbox: "inbox", path: "INBOX" },
      ],
    },
  );
}

/** Mail-filter traces, between the recent ones and the history (their own numbers keep the others unchanged). */
const FILTERED: [minutesAgo: number, scenario: Scenario][] = [
  [640, inboundFiledByRules],
  [655, inboundForwardedWithReply],
  [680, inboundDiscardedByScript],
  [705, inboundScriptError],
];

/** The content filter's part of a trace (`verdict.engine`), for two recipients that fare differently. */
function engineVerdict(recipients: [string, string], shadow: boolean): Verdict["engine"] {
  const signals = [
    { rule: "URL_LOOKALIKE", analyzer: "urls", category: "phishing", score: 3, explanation: "a link goes to a domain that imitates paypal.com", evidence: ["https://paypa1-secure.example/…"], durationMs: 0.4 },
    { rule: "URL_HREF_MISMATCH", analyzer: "urls", category: "phishing", score: 2, explanation: "a link shows one address and goes to another", durationMs: 0.1 },
    { rule: "CREDENTIAL_REQUEST", analyzer: "heuristics", category: "content", score: 1.5, explanation: "the text asks for a password", durationMs: 0.3 },
    { rule: "URL_ENCODED_HOST", analyzer: "urls", category: "url", score: 1, explanation: "a link hides its host in percent encoding", durationMs: 0.1, suppressed: "group" },
    { rule: "BAYES_SPAM", analyzer: "bayes", category: "bayes", score: 3.6, explanation: "the Bayesian classifier rates it spam (98%)", durationMs: 1.2 },
  ];
  const policy = (quarantine: number | null) => ({ junkThreshold: 5, rejectThreshold: 12, quarantineThreshold: quarantine, contentReject: false });
  const decision = (disposition: string, quarantine: number | null) => ({ disposition, reason: "score", authScore: 1, contentScore: 10.1, total: 11.1, policy: policy(quarantine) });
  const categories = { phishing: 5, content: 1.5, bayes: 3.6 };
  return {
    mode: shadow ? "shadow" : "native",
    observe: false,
    plan: { primary: "native", shadow: shadow ? "rspamd" : null, tempfail: false, rspamd_failed: false },
    elapsedMs: 18.4,
    truncated: false,
    rspamdScore: shadow ? 6.2 : null,
    analyzers: [
      { analyzer: "heuristics", status: { status: "ok" }, durationMs: 0.9, facts: null },
      { analyzer: "urls", status: { status: "ok" }, durationMs: 0.7, facts: null },
      { analyzer: "url-lists", status: { status: "timeout" }, durationMs: 3000, facts: null },
      { analyzer: "bayes", status: { status: "ok" }, durationMs: 1.2, facts: { probability: 0.98, scope: "domain" } },
      ...(shadow ? [{ analyzer: "rspamd", status: { status: "ok" }, durationMs: 41.5, facts: { score: 6.2, requiredScore: 15, action: "add header" } }] : []),
    ],
    signals,
    recipients: [
      {
        rcpt: recipients[0],
        disposition: "quarantine",
        decision: decision("quarantine", 9),
        contentScore: 10.1,
        positive: 10.1,
        negative: 0,
        categories,
        ...(shadow ? { shadow: { side: "rspamd", disposition: "junk", total: 7.2, contentScore: 6.2, signals: [{ rule: "RSPAMD_SCORE", analyzer: "rspamd", category: "rspamd", score: 6.2, explanation: "Rspamd's score for the message", durationMs: 41.5 }] } } : {}),
      },
      { rcpt: recipients[1], disposition: "junk", decision: decision("junk", null), contentScore: 10.1, positive: 10.1, negative: 0, categories },
    ],
    disagreements: shadow ? [0] : [],
  };
}

/** Phishing the content filter held for one recipient and sent to Junk for the other, who opted out of quarantine. */
function inboundQuarantined({ n, at, now }: Seed): Trace {
  const suspect = pick(SUSPECTS, n);
  const recipients: [string, string] = [pick(LOCALS, n), pick(LOCALS, n + 1)];
  const verdict: Verdict = {
    action: "quarantine",
    reason: "score",
    score: 11.1,
    tests: [{ name: "NO_DKIM", score: 1 }],
    spf: { result: "pass", domain: suspect.domain },
    dkim: [],
    dmarc: { result: "none", domain: suspect.domain, policy: "none" },
    dnsbl: null,
    engine: engineVerdict(recipients, n % 2 === 0),
  };
  return base(
    { n, at, now },
    "inbound",
    {
      status: "junk",
      sender: `billing@${suspect.domain}`,
      recipients,
      subject: "Your account is limited",
      spamScore: 11.1,
      client: { ip: suspect.ip, helo: suspect.helo, tls: true },
      verdict,
      deliveries: [
        { recipient: recipients[0], status: "quarantined", reply: "250 2.0.0 message accepted", nextAttemptAt: null },
        { recipient: recipients[1], status: "junk", reply: "250 2.0.0 message accepted", nextAttemptAt: null },
      ],
      events: [
        { time: iso(at), kind: "received", recipient: null, clientIp: suspect.ip, helo: suspect.helo, tls: true },
        { time: iso(at + 1000), kind: "filtered", recipient: null, action: "quarantine", score: 11.1 },
        { time: iso(at + 1000), kind: "quarantined", recipient: recipients[0] },
        { time: iso(at + 1000), kind: "delivered", recipient: recipients[1], mailbox: "junk" },
      ],
    },
  );
}

/** Traces of the content filter, after the DANE ones. */
const CONTENT: [minutesAgo: number, scenario: Scenario][] = [
  [714, inboundQuarantined],
  [716, inboundQuarantined],
];

/** DANE traces, after the mail-filter ones and with their own numbers like them. */
const DANE: [minutesAgo: number, scenario: Scenario][] = [[712, outboundDaneFailed]];

/** The newest traces: one of every kind within the last hours. */
const RECENT: [minutesAgo: number, scenario: Scenario][] = [
  [2, outboundQueued],
  [6, outboundRemote],
  [11, inboundDelivered],
  [19, outboundDeferred],
  [27, inboundJunkScored],
  [33, refusedAtRcpt("unknown_recipient")],
  [41, outboundMixed],
  [48, inboundRejectedDmarc],
  [55, outboundLocal],
  [75, inboundRejectedSpam],
  [95, refusedAtRcpt("dnsbl")],
  [130, inboundDeferred],
  [170, outboundBounced],
  [220, refusedAtRcpt("relay_denied")],
  [290, inboundTwoDomains],
  [350, inboundBounce],
  [420, inboundJunkDmarc],
  [500, inboundDelivered],
  [600, outboundRemote],
];

/** Older traces: everything that is not waiting for anything any more. */
const HISTORY: Scenario[] = [
  inboundDelivered,
  outboundRemote,
  inboundJunkScored,
  outboundLocal,
  inboundDelivered,
  inboundRejectedDmarc,
  outboundRemote,
  refusedAtRcpt("unknown_recipient"),
  inboundRejectedSpam,
  outboundBounced,
  inboundTwoDomains,
  inboundDelivered,
  refusedAtRcpt("dnsbl"),
  refusedAtRcpt("relay_denied"),
  inboundJunkDmarc,
  outboundRemote,
  outboundExpired,
  inboundBounce,
  inboundDelivered,
  outboundLocal,
];

const HISTORY_COUNT = 110;

/** Every sample trace, newest first. */
export function buildTraces(now: number): Trace[] {
  const traces = RECENT.map(([minutes, scenario], n) => scenario({ n, at: now - minutes * MINUTE - 17_000, now }));
  traces.push(...FILTERED.map(([minutes, scenario], index) => scenario({ n: 900 + index, at: now - minutes * MINUTE - 17_000, now })));
  traces.push(...DANE.map(([minutes, scenario], index) => scenario({ n: 950 + index, at: now - minutes * MINUTE - 17_000, now })));
  traces.push(...CONTENT.map(([minutes, scenario], index) => scenario({ n: 960 + index, at: now - minutes * MINUTE - 17_000, now })));
  for (let index = 0; index < HISTORY_COUNT; index += 1) {
    const age = 12 * HOUR + (29.5 * DAY - 12 * HOUR) * (index / (HISTORY_COUNT - 1)) ** 1.4;
    const n = RECENT.length + index;
    traces.push(pick(HISTORY, index)({ n, at: now - Math.round(age / 1000) * 1000, now }));
  }
  return traces;
}

// ── Sample log ─────────────────────────────────────────────────────────────

type LineSeed = Pick<LogLine, "level" | "target" | "message" | "fields">;

function logLine(n: number): LineSeed {
  const remote = pick(REMOTES, n);
  const suspect = pick(SUSPECTS, n);
  const user = pick(LOCALS, n);
  const port = 40_000 + Math.round(noise(n, 9) * 20_000);
  const kinds: LineSeed[] = [
    { level: "info", target: "rp_smtp::session", message: "connection accepted", fields: { peer: `${remote.ip}:${port}`, tls: "true" } },
    { level: "info", target: "rp_smtp::session", message: "message accepted", fields: { peer: `${remote.ip}:${port}`, size: String(mailSize(n)), rcpt: user } },
    { level: "info", target: "rp_antispam", message: "verdict", fields: { action: "accept", score: "0.0", from: `${pick(remote.people, n)}@${remote.domain}` } },
    { level: "debug", target: "rp_store::blob", message: "blob written", fields: { size: String(mailSize(n)), ms: String(1 + Math.round(noise(n, 4) * 30)) } },
    { level: "info", target: "rp_imap", message: "login", fields: { user, peer: `${pick(CLIENT_IPS, n)}:${port}` } },
    { level: "warn", target: "rp_smtp::session", message: "recipient refused", fields: { peer: `${suspect.ip}:${port}`, rcpt: `victim${n}@elsewhere.example`, reason: "relay_denied" } },
    { level: "info", target: "rp_smtp::queue", message: "delivery attempt", fields: { queue_id: queueId(n), rcpt: `${pick(remote.people, n)}@${remote.domain}`, host: remote.mx, result: "delivered" } },
    { level: "info", target: "rp_web", message: "request", fields: { method: "POST", path: "/jmap", status: "200", ms: String(3 + Math.round(noise(n, 6) * 60)) } },
    { level: "warn", target: "rp_web::auth", message: "login failed", fields: { user: `${pick(["admin", "info", "root", "test"], n)}@example.org`, peer: `${suspect.ip}:${port}` } },
    { level: "info", target: "rp_antispam", message: "verdict", fields: { action: "junk", score: "6.0", from: `promo@${suspect.domain}` } },
    { level: "warn", target: "rp_smtp::queue", message: "delivery deferred", fields: { queue_id: queueId(n), rcpt: `${pick(remote.people, n)}@${remote.domain}`, reply: "451 4.7.1 greylisted, please try again in a few minutes" } },
    { level: "debug", target: "rp_web", message: "session checked", fields: { user, cookie: "[redacted]" } },
    { level: "error", target: "rp_dns", message: "lookup failed", fields: { name: `_dmarc.${suspect.domain}.`, error: "request timed out" } },
    { level: "info", target: "rp_smtp::session", message: "connection closed", fields: { peer: `${remote.ip}:${port}`, messages: "1" } },
    { level: "error", target: "rp_smtp::queue", message: "delivery failed", fields: { queue_id: queueId(n), rcpt: `former.colleague@${remote.domain}`, reply: "550 5.1.1 user unknown" } },
    { level: "trace", target: "rp_store::index", message: "index flushed", fields: { entries: String(1 + Math.round(noise(n, 8) * 40)) } },
  ];
  // Mostly routine lines, with a problem now and then.
  const order = [0, 1, 2, 3, 4, 13, 6, 7, 0, 1, 2, 5, 7, 4, 9, 3, 6, 8, 13, 10, 7, 11, 0, 1, 12, 2, 15, 6, 14, 7];
  return kinds[pick(order, n)]!;
}

const STARTUP: LineSeed[] = [
  { level: "info", target: "rp_server", message: "starting", fields: { version: "0.4.0-dev", hostname: SERVER_HOSTNAME } },
  { level: "info", target: "rp_server", message: "listening", fields: { service: "smtp", addr: "[::]:25" } },
  { level: "info", target: "rp_server", message: "listening", fields: { service: "submission", addr: "[::]:587" } },
  { level: "info", target: "rp_server", message: "listening", fields: { service: "imaps", addr: "[::]:993" } },
  { level: "info", target: "rp_server", message: "listening", fields: { service: "https", addr: "[::]:443" } },
];

const LOG_CAPACITY = 2000;
const SEED_LINES = 180;

function severity(level: string): number {
  return (LOG_LEVELS as readonly string[]).indexOf(level);
}

const RFC3339 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i;

export class MockTracking {
  readonly #now: () => number;
  readonly #live: boolean;
  readonly #traces: Trace[];
  #lines: LogLine[] = [];
  #seq = 0;
  #generated = 0;
  #nodeNumber = 0x93a1b2;
  #nextLineAt: number;

  constructor(options: MockTrackingOptions) {
    this.#now = options.now;
    this.#live = options.liveLog ?? false;
    const now = this.#now();
    this.#traces = buildTraces(now);
    const first = now - SEED_LINES * 7000;
    STARTUP.forEach((line, index) => this.#push(line, first - (STARTUP.length - index) * 40));
    for (let index = 0; index < SEED_LINES; index += 1) {
      this.#push(logLine(this.#generated), first + index * 7000 + Math.round(noise(index, 3) * 5000));
      this.#generated += 1;
    }
    this.#nextLineAt = now + 1500;
  }

  /** Every trace, newest first, as a server admin gets them. */
  get traces(): readonly Trace[] {
    return this.#traces;
  }

  get node(): string {
    return `${SERVER_HOSTNAME}/${hex(this.#nodeNumber, 8)}`;
  }

  /** Test helper: the node logs a line now. */
  appendLog(line: Partial<LineSeed> = {}): LogLine {
    return this.#push({ level: "info", target: "rp_server", message: "mock line", fields: {}, ...line }, this.#now());
  }

  /** Test helper: the process restarts (or another node answers), so cursors stop being valid. */
  restartNode(): void {
    this.#nodeNumber += 0x1f3d;
    this.#lines = [];
    this.#seq = 0;
    const now = this.#now();
    STARTUP.forEach((line, index) => this.#push(line, now - (STARTUP.length - index) * 40));
  }

  #push(line: LineSeed, at: number): LogLine {
    this.#seq += 1;
    const entry: LogLine = { seq: this.#seq, time: new Date(at).toISOString(), ...line, fields: { ...line.fields } };
    this.#lines.push(entry);
    if (this.#lines.length > LOG_CAPACITY) this.#lines.splice(0, this.#lines.length - LOG_CAPACITY);
    return entry;
  }

  /** The lines the node logged since the last request. */
  #advance(): void {
    if (!this.#live) return;
    const now = this.#now();
    // After a long pause only the newest lines matter.
    if (now - this.#nextLineAt > 10 * MINUTE) this.#nextLineAt = now - 10 * MINUTE;
    while (this.#nextLineAt <= now) {
      this.#push(logLine(this.#generated), this.#nextLineAt);
      this.#generated += 1;
      this.#nextLineAt += 700 + Math.round(noise(this.#generated, 7) * 2600);
    }
  }

  /** Answers `/api/admin/tracking/…` and `/api/admin/logs`; `segments` is the path below `/api/admin`. */
  handle(actor: TrackingActor, method: string, segments: string[], params: URLSearchParams): Response {
    const notFound = () => problem(404, "not_found", "Not found");
    if (method !== "GET") return notFound();
    const [collection, section, id, ...rest] = segments;
    if (collection === "logs" && !section) {
      if (!actor.serverAdmin) return problem(403, "admin.forbidden", "Not allowed for this admin role");
      return this.#logs(params);
    }
    if (collection !== "tracking" || section !== "messages" || rest.length > 0) return notFound();
    if (!id) return this.#search(actor, params);
    const trace = this.#traces.find((candidate) => candidate.id === id);
    if (!trace) return problem(404, "not_found", "Unknown trace");
    const visible = scoped(trace, actor);
    return visible ? json(visible) : problem(403, "admin.forbidden", "Not allowed for this admin role");
  }

  #search(actor: TrackingActor, params: URLSearchParams): Response {
    const times: Record<string, number | null> = { from: null, until: null };
    for (const name of Object.keys(times)) {
      const value = params.get(name);
      if (value === null) continue;
      if (!RFC3339.test(value) || Number.isNaN(Date.parse(value))) return invalid(name);
      times[name] = Date.parse(value);
    }
    const text: Record<string, string> = {};
    for (const name of ["sender", "recipient", "messageId", "q"]) {
      const value = params.get(name) ?? "";
      if (value.length > 256) return invalid(name);
      text[name] = name === "messageId" ? value : value.toLowerCase();
    }
    const direction = params.get("direction");
    if (direction !== null && !(TRACE_DIRECTIONS as readonly string[]).includes(direction)) return invalid("direction");
    const status = params.get("status");
    if (status !== null && !(TRACE_STATUSES as readonly string[]).includes(status)) return invalid("status");
    const limitParam = Number(params.get("limit") ?? 50);
    if (!Number.isInteger(limitParam) || limitParam < 1) return invalid("limit");
    const limit = Math.min(limitParam, 500);
    const offset = decodeCursor(params.get("cursor"));
    if (offset === null) return invalid("cursor");
    const wantedId = text.messageId!.replace(/^<(.*)>$/, "$1");

    const matching = this.#traces
      .map((trace) => scoped(trace, actor))
      .filter((trace): trace is Trace => trace !== null)
      .filter((trace) => {
        const at = Date.parse(trace.time);
        if (times.from != null && at < times.from) return false;
        if (times.until != null && at >= times.until) return false;
        if (text.sender && !trace.sender.includes(text.sender)) return false;
        if (text.recipient && !trace.recipients.some((recipient) => recipient.includes(text.recipient!))) return false;
        if (direction && trace.direction !== direction) return false;
        if (status && trace.status !== status) return false;
        if (wantedId && trace.messageId !== wantedId) return false;
        if (text.q && !(trace.subject ?? "").toLowerCase().includes(text.q)) return false;
        return true;
      });
    const items = matching.slice(offset, offset + limit).map(summary);
    // No `total`: the real table is too large to count.
    return json({ items, nextCursor: offset + limit < matching.length ? encodeCursor(offset + limit) : null });
  }

  #logs(params: URLSearchParams): Response {
    const level = params.get("level");
    if (level !== null && severity(level) < 0) return invalid("level");
    const limitParam = Number(params.get("limit") ?? 200);
    if (!Number.isInteger(limitParam) || limitParam < 1) return invalid("limit");
    const limit = Math.min(limitParam, 1000);
    const target = params.get("target") ?? "";
    const q = (params.get("q") ?? "").toLowerCase();
    this.#advance();

    const matches = (line: LogLine) => {
      if (level !== null && severity(line.level) > severity(level)) return false;
      if (target && line.target !== target && !line.target.startsWith(`${target}::`)) return false;
      if (q && !line.message.toLowerCase().includes(q) && !Object.values(line.fields).some((value) => value.toLowerCase().includes(q))) return false;
      return true;
    };
    const cursor = (seq: number) => btoa(`${hex(this.#nodeNumber, 8)}:${seq}`).replace(/=+$/, "");
    const oldest = this.#lines[0]?.seq ?? this.#seq + 1;
    const since = params.get("since");
    const position = since === null ? null : this.#position(since);
    // A position is only good while the line after it is still in the buffer.
    const reset = since !== null && (position === null || position > this.#seq || position < oldest - 1);
    let items: LogLine[];
    let last = this.#seq;
    if (since === null || reset) {
      items = this.#lines.filter(matches).slice(-limit);
    } else {
      const after = this.#lines.filter((line) => line.seq > position! && matches(line));
      items = after.slice(0, limit);
      // More than `limit` new lines: the next request continues after the last one sent.
      if (after.length > limit) last = items[items.length - 1]!.seq;
    }
    return json({ node: this.node, capacity: LOG_CAPACITY, reset, nextCursor: cursor(last), items });
  }

  /** The line number a cursor of this node points at, or null. */
  #position(cursor: string): number | null {
    try {
      const match = /^([0-9a-f]{8}):(\d+)$/.exec(atob(cursor));
      return match && match[1] === hex(this.#nodeNumber, 8) ? Number(match[2]) : null;
    } catch {
      return null;
    }
  }
}

function summary(trace: Trace): TraceSummary {
  const { id, time, direction, status, sender, recipients, subject, messageId: mid, size, spamScore, queueId: queue } = trace;
  return { id, time, direction, status, sender, recipients, subject, messageId: mid, size, spamScore, queueId: queue };
}

/**
 * The trace as this admin may see it, or null. A domain admin sees traces
 * whose sender or a recipient is in their domains; when the sender is not,
 * other domains' recipients and the events about them are left out.
 */
function scoped(trace: Trace, actor: TrackingActor): Trace | null {
  if (actor.serverAdmin) return trace;
  if (trace.sender && actor.manages(domainOf(trace.sender))) return trace;
  const mine = (recipient: string) => actor.manages(domainOf(recipient));
  const recipients = trace.recipients.filter(mine);
  if (recipients.length === 0) return null;
  return {
    ...trace,
    recipients,
    deliveries: trace.deliveries.filter((delivery: Delivery) => mine(delivery.recipient)),
    events: trace.events.filter((event) => event.recipient === null || mine(event.recipient)),
  };
}

function encodeCursor(offset: number): string {
  return btoa(`t:${offset}`).replace(/=+$/, "");
}

function decodeCursor(cursor: string | null): number | null {
  if (!cursor) return 0;
  try {
    const match = /^t:(\d+)$/.exec(atob(cursor));
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}
