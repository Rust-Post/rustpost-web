import { deflateSync } from "node:zlib";
import type { Plugin } from "vite";
import { MOCK_BLOBS, MOCK_SESSION_COOKIE, MOCK_UPLOAD_PATH, type MockBlob } from "../src/mock/blobs.ts";

/**
 * Dev-server stand-in for `GET /jmap/download/...` in mock mode. Downloads are
 * real navigations and image loads, which an in-page fetch interceptor cannot
 * answer, so this middleware generates the sample files. Like the real server
 * it needs the session cookie (set by the in-browser mock at login) and sends
 * the download safety headers.
 */
export function mockDownloads(): Plugin {
  /**
   * Bytes the in-page mock stored for an account (its uploads, and the
   * attachments delivered to it), by "accountId/blobId": a download of them
   * works under that account's address only, as blobs are per account.
   */
  const uploaded = new Map<string, { type: string; body: Buffer }>();
  return {
    name: "rustpost:mock-downloads",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const signedIn = (req.headers.cookie ?? "").split(/;\s*/).includes(`${MOCK_SESSION_COOKIE}=1`);
        const target = (req.url ?? "").startsWith(MOCK_UPLOAD_PATH) ? /^([^/]+)\/([^/?]+)$/.exec((req.url ?? "").slice(MOCK_UPLOAD_PATH.length)) : null;
        const store = target ? `${decodeURIComponent(target[1] ?? "")}/${decodeURIComponent(target[2] ?? "")}` : null;
        if (store !== null && req.method === "PUT") {
          if (!signedIn) {
            res.statusCode = 401;
            res.end();
            return;
          }
          const chunks: Buffer[] = [];
          req.on("data", (data: Buffer) => chunks.push(data));
          req.on("end", () => {
            uploaded.set(store, { type: String(req.headers["content-type"] ?? "application/octet-stream"), body: Buffer.concat(chunks) });
            res.statusCode = 204;
            res.end();
          });
          return;
        }
        const match = /^\/jmap\/download\/([^/]+)\/([^/]+)\/([^/?]+)/.exec(req.url ?? "");
        if (!match) {
          next();
          return;
        }
        if (!signedIn) {
          res.statusCode = 401;
          res.setHeader("Content-Type", "application/problem+json");
          res.end(JSON.stringify({ type: "about:blank", title: "Authentication required", status: 401, code: "auth.required" }));
          return;
        }
        const blobId = decodeURIComponent(match[2] ?? "");
        const upload = uploaded.get(`${decodeURIComponent(match[1] ?? "")}/${blobId}`);
        if (upload) {
          const name = decodeURIComponent(match[3] ?? "attachment");
          res.setHeader("Content-Type", new URL(req.url ?? "", "http://x").searchParams.get("type") ?? upload.type);
          res.setHeader("Content-Length", upload.body.length);
          res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Security-Policy", "sandbox");
          res.end(upload.body);
          return;
        }
        const blob = MOCK_BLOBS.find((candidate) => candidate.id === blobId);
        if (!blob) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/problem+json");
          res.end(JSON.stringify({ type: "about:blank", title: "Not found", status: 404, code: "not_found" }));
          return;
        }
        const type = new URL(req.url ?? "", "http://x").searchParams.get("type") ?? blob.type;
        const body = blob.kind === "pdf" ? pdf(blob) : blob.kind === "ics" ? ics() : png(blob);
        res.setHeader("Content-Type", type);
        res.setHeader("Content-Length", body.length);
        res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(blob.name)}`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "sandbox");
        res.end(body);
      });
    },
  };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** A soft diagonal gradient with a few bars, so it reads as a picture or chart. */
function png(blob: MockBlob): Buffer {
  const width = blob.width ?? 200;
  const height = blob.height ?? 100;
  const [from, to] = (blob.colors ?? ["#888888", "#cccccc"]).map(rgb) as [
    [number, number, number],
    [number, number, number],
  ];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const t = (x / width + y / height) / 2;
      const bar = Math.floor(x / (width / 8));
      const barTop = height * (0.25 + 0.5 * Math.abs(Math.sin(bar * 1.7)));
      const inBar = x % Math.floor(width / 8) > width / 40 && y > barTop;
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) {
        const base = from[c]! + (to[c]! - from[c]!) * t;
        raw[offset + c] = Math.round(inBar ? base * 0.75 + 255 * 0.25 : base);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A one-page PDF with a few lines of Helvetica. */
function pdf(blob: MockBlob): Buffer {
  const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const text = (blob.lines ?? [blob.name])
    .map((line, index) => `BT /F1 ${index === 0 ? 20 : 12} Tf 72 ${720 - index * 28} Td (${escape(line)}) Tj ET`)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** A sample iTIP request, for the invitation attachment of the mock emails. */
function ics(): Buffer {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//RustPost//Mock//EN",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:sample@mock.rustpost.test",
    "DTSTAMP:20261201T090000Z",
    "DTSTART:20261201T100000Z",
    "DTEND:20261201T110000Z",
    "SUMMARY:Sample invitation",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return Buffer.from(`${lines.join("\r\n")}\r\n`, "utf8");
}
