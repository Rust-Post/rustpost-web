# RustPost Web

The webmail and the admin console for RustPost (the `rustpost-server`
repository), built with React, MUI and Vite. Both are static single-page apps:
Node.js is only the build toolchain, and the RustPost server serves the built
files.

**The first release, 0.1.0-alpha.1, is an alpha.** It works, but it still
needs testing and may have bugs. You do not install this repository on its
own: the image of [rustpost-server](https://github.com/Rust-Post/rustpost-server/releases)
contains both apps.

The webmail reads, writes and sends mail, and has calendars, people, rules,
encryption, junk mail preferences, new-mail notifications, connected AI
assistants and settings.

The admin console (served under `/admin/`) manages the server's TLS
certificate (built-in ACME, upload, key rotation), manages domains, checks their DNS
records live and rotates their DKIM keys, and manages users (passwords,
quota, disabling, aliases, admin roles) and aliases. Server admins also
configure the inbound filter under "Antispam": the switch, thresholds and
signal weights, DNS blocklists (presets for well-known lists, a test that
explains a refused resolver, and a lookup tool), allowed and blocked
senders, and the content filter: its engine and rules, phishing and link
lists (downloaded ones included), classifiers and their training, reputation
and campaigns, an optional Rspamd, local models, statistics, a message test,
and export and import. The Quarantine page releases or deletes held
messages, and a domain's page sets its spam thresholds and its blocked
attachment types. The tracking center answers "what happened to this message": search the traces the server keeps
by time, sender, recipient, direction, outcome, subject or Message-ID, and
read a message's timeline in plain language (who sent it, SPF/DKIM/DMARC and
the spam tests that fired, where it was delivered or why it was refused,
every delivery attempt with the remote server's reply). The search lives in
the URL (`/admin/tracking?sender=…&trace=…`), so it can be shared. The Logs
page follows the log of the server process that answers, with level, text
and module filters, pause and copy. Server admins see everything; domain
admins see only their domains (their mail in the tracking center and the
quarantine, and no Logs page).

### First-run setup wizard

`/admin/setup` is the wizard a server without a configuration serves
(`docs/setup.md` in the server repository): database, host name and first
domain, message storage (a directory or an S3 bucket, each with a test),
TLS certificate, first administrator, then a review; finishing shows the DNS
records to publish. It is part of the console build (a lazily loaded chunk),
so the server image needs nothing new, and it runs outside the sign-in: it
talks only to `/api/setup/*`, with the one-time token from the server's log
as a bearer token. The link carries the token in the URL fragment
(`/admin/setup#token=…`), which never reaches the server's logs; the page
moves it to session storage and out of the address bar. In mock mode open
`/admin/setup#token=demo-setup-token`; a database URL containing `fail`,
the S3 bucket `missing` and a certificate path containing `wrong` show the
error paths.

## Layout

| Path | What |
|---|---|
| `apps/webmail` | The webmail SPA (Vite + React 19 + MUI 9 + Lingui) |
| `apps/admin` | The admin console SPA, built with `base: "/admin/"` |
| `packages/ui` | Shared design: Material 3 tonal theme, Emotion cache with CSP nonce and RTL, brand (logo, name mark), page header, empty state, confirm dialog, copy button (used by the console; the webmail uses only the brand, from `@rustpost/ui/brand`, and moves to the rest later) |
| `packages/jmap-client` | Typed JMAP client: session, batched calls with result references, errors, polling, auth API |
| `packages/i18n` | Locale resolution and text direction |
| `locales/` | Lingui `.po` catalogs, `messages.po` (webmail) and `admin.po` (console): `en` (source), `es` (complete), `pseudo` |

The contracts with the server are `docs/web-api.md` and `docs/admin-api.md`
in the server repository.

## Development

Requires Node.js 22.19 or later and npm.

```sh
npm ci
npm run dev:mock   # webmail with an in-browser mock server, http://localhost:5173
npm run dev        # webmail against a real server (see below)
```

**Mock mode** (`npm run dev:mock`, or `VITE_MOCK=1`) answers the web API
contract inside the browser with about 60 sample messages. Sign in as
`demo@rustpost.test` with password `demo`. Attachments and inline images are
served by a dev-server middleware that, like the real server, needs the session
cookie. A new message arrives after about 75 seconds to show polling. The mock
is compiled out of production builds (`npm run build` checks it).

**Against a server**, `npm run dev` proxies `/api`, `/jmap` and `/.well-known`
to `RUSTPOST_DEV_SERVER` (default `https://localhost:8443`, self-signed
certificates accepted). The proxy rewrites `Origin` to the server's own, so the
CSRF origin check passes.

### Admin console

```sh
npm run dev:admin:mock   # or: npm run dev:mock -w @rustpost/admin → http://localhost:5175/admin/
npm run dev:admin        # against a real server, proxying /api to RUSTPOST_DEV_SERVER
npm run build -w @rustpost/admin   # apps/admin/dist, to the server's admin_root
npm run e2e:admin        # Playwright smoke tests against the mock
```

The admin mock implements the whole admin contract in the browser: 3 domains,
40 users, aliases, mixed admin roles and one disabled user. Sign in as
`admin@rustpost.test` / `admin` (server admin), `lucia@example.org` / `demo`
(domain admin of example.org) or `ana@example.org` / `demo` (no admin role:
shows the "no access" page). The mock also plays DNS: `rustpost.test` has
every record right, `example.org` a steady mix of warnings, missing records
and a failed lookup, and `acme.example` shows other problems on every "Check
again", so that all statuses and explanations come up; a domain you add has
nothing published. A DKIM key you create is missing on the first check and
found from the second one on, so activating it right away shows the "not in
DNS yet" path. For Antispam the mock plays the blocklists' DNS as a server
behind a public resolver sees it: Spamhaus refuses the query (127.255.255.254)
until the blocklist has a Data Query Service key, Barracuda never answers, a
custom zone containing `wild`, `missing`, `slow` or `v4only` misbehaves in
that way, and the lookup tool lists addresses ending in `.66` and the domain
`spam.example`.
The tracking center has about 130 traces over the last 30
days, the newest minutes old, with one of every kind: delivered, junk with a
scored verdict, rejected by DMARC or as spam, recipients refused before DATA
(unknown, relaying denied, blocklisted client), deferred, and outbound mail
delivered to a remote or a local mailbox, waiting for the next attempt,
bounced with its notice, still queued, or with mixed outcomes per recipient.
Domain admins get the contract's scoping, including the recipients of other
domains being left out. The log gets a new line every second or two. "Open webmail" links to `/` (override with
`VITE_WEBMAIL_URL`).

In all modes the dev server sends `index.html` with the same
Content-Security-Policy and a fresh nonce per response, as the server does, so
CSP problems show up during development.

## Checks

```sh
npm run lint         # ESLint: typescript-eslint, react-hooks, lingui/no-unlocalized-strings
npm run typecheck
npm test             # Vitest + Testing Library, and node:test for packages/i18n
npm run i18n:check   # lingui extract, then fail if Spanish has untranslated messages
npm run build        # production builds to apps/webmail/dist and apps/admin/dist, then checks the output
npm run e2e          # Playwright smoke tests of both apps against their mocks (npx playwright install chromium first)
```

`npm run build` also verifies the output against the server contract: the
`__CSP_NONCE__` placeholders, no inline scripts, every asset under `/assets/`,
no `eval`, and no mock code (the console's assets live under `/admin/assets/`).
Set `SCREENSHOT_DIR` to keep the e2e screenshots somewhere else than
`apps/*/test-results/screens`.

## Brand

An administrator can replace the name, colours and logos of an installation
on the console's **Branding** page (server `docs/branding.md`). The server
writes them into `index.html`; `packages/ui/src/brand/branding.ts` reads them.
Behind a dev server the page comes from Vite, so RustPost's own look shows
until something is saved in the console. The rest of this section is about
RustPost's own brand.

The owner's artwork, used as supplied (never redrawn or vectorized):

- `apps/*/public/`: `favicon.ico`, `icon-32.png`, `icon-192.png` and
  `icon-512.png` as supplied; `apple-touch-icon.png` and `icon-maskable-*.png`
  are the same icons flattened on white (iOS and maskable icons need an
  opaque background; the crab sits well inside the maskable safe zone). Each
  app has its own `site.webmanifest`, scoped to `/` or `/admin/`.
- `packages/ui/src/brand/`: `crab-64.png` and `crab-128.png` are `icon-1024.png`
  with its transparent padding cropped (`magick icon-1024.png -crop
  512x512+256+256 -resize 64x64`); `logo-480.png` and `logo-960.png` are the
  logo trimmed to its content, whitened (`-white-threshold 98.5%`), resized and
  reduced to 128 colours. The full logo has an opaque white background, so it
  only appears on the light sign-in card; elsewhere the crab sits next to the
  name set in text.
- Colours (`brand.ts`): orange `#ba4403` and navy `#111d30` sampled from the
  wordmark; the orange also seeds the Material 3 palette.

## Translations

Every user-visible string must go through a Lingui catalog; ESLint fails
otherwise. After changing text, run `npm run i18n:extract` and translate the
new entries in `locales/*/messages.po` (webmail) or `locales/*/admin.po`
(console and `packages/ui`). Spanish must stay complete in both. The
pseudo-locale is offered only in development builds.

Right-to-left layout works without a right-to-left language: the text
direction comes from the locale's script (`packages/i18n`), styles use logical
properties and Emotion flips the rest (`@mui/stylis-plugin-rtl`). Tests check
it with `pseudo-x-rtl`, English laid out right to left, which development and
test builds accept as a saved setting and no language menu offers. Adding a
right-to-left language is adding its catalog and its tag to `SUPPORTED_LOCALES`.

## Security notes

HTML email is sanitized with DOMPurify (all rewrites happen in sanitizer
hooks) and shown in an `<iframe sandbox="allow-popups
allow-popups-to-escape-sandbox">` via `srcdoc`, never with `allow-scripts`.
Remote images and remote CSS URLs are removed. The iframe also carries its own
restrictive meta CSP (`img-src data:`). Inline `cid:` images are fetched by the
page from the JMAP download URL and embedded as `data:` URLs, because the
sandboxed frame has an opaque origin and the browser does not send the
`SameSite=Strict` session cookie for its requests.

## License

GNU Affero General Public License v3.0 or later. See [LICENSE](LICENSE).
