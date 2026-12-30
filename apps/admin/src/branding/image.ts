import { MAX_IMAGE_BYTES } from "../api/branding.ts";
import type { Slot } from "./controller.ts";

/**
 * A chosen picture becomes a PNG here, in the browser: the server takes
 * nothing else, because an SVG can carry script (server docs/branding.md).
 */

export interface PreparedImage {
  /** `data:image/png;base64,…`: shown in the preview and, without its head, sent. */
  url: string;
  width: number;
  height: number;
}

export type ImageProblem = "type" | "size" | "unreadable";

export class ImageError extends Error {
  readonly reason: ImageProblem;
  constructor(reason: ImageProblem) {
    super(reason);
    this.name = "ImageError";
    this.reason = reason;
  }
}

export const ACCEPTED = "image/png,image/svg+xml,image/jpeg,image/webp";
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

/** Three times the largest size they show at. */
const BOX: Record<Slot, { width: number; height: number }> = {
  logo: { width: 900, height: 288 },
  logoDark: { width: 900, height: 288 },
  icon: { width: 256, height: 256 },
};

/** The size a picture is drawn at: whole, inside the box; only vectors are enlarged. */
export function fit(source: { width: number; height: number }, box: { width: number; height: number }, enlarge: boolean) {
  const scale = Math.min(box.width / source.width, box.height / source.height, enlarge ? Infinity : 1);
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

/** CSS pixels in each absolute unit of length. */
const UNITS: Record<string, number> = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };

/** A length in pixels; 0 when it is missing or depends on what surrounds the picture. */
function pixels(length: string | null): number {
  const match = /^\s*\+?([\d.]+(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc)?\s*$/i.exec(length ?? "");
  return match ? Number(match[1]) * UNITS[(match[2] ?? "px").toLowerCase()]! : 0;
}

/**
 * Gives an SVG the size it will be drawn at. Browsers disagree on one with
 * only a `viewBox`, and draw one with a small size blurred when enlarged.
 */
export function sizeSvg(text: string, box: { width: number; height: number }): string {
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.localName !== "svg" || parsed.querySelector("parsererror")) throw new ImageError("unreadable");
  const view = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const own = { width: pixels(svg.getAttribute("width")), height: pixels(svg.getAttribute("height")) };
  const source = view.length === 4 && view[2]! > 0 && view[3]! > 0 ? { width: view[2]!, height: view[3]! } : own;
  if (!(source.width > 0) || !(source.height > 0)) throw new ImageError("unreadable");
  if (!svg.hasAttribute("viewBox")) svg.setAttribute("viewBox", `0 0 ${source.width} ${source.height}`);
  const size = fit(source, box, true);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  return new XMLSerializer().serializeToString(parsed);
}

async function decode(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new ImageError("unreadable");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The bytes a base64 data URL holds. */
export function dataUrlBytes(url: string): number {
  const base64 = url.slice(url.indexOf(",") + 1);
  return (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
}

export async function prepareImage(file: Blob, slot: Slot): Promise<PreparedImage> {
  if (!ACCEPTED.split(",").includes(file.type)) throw new ImageError("type");
  if (file.size > MAX_SOURCE_BYTES) throw new ImageError("size");
  const box = BOX[slot];
  const source = file.type === "image/svg+xml" ? new Blob([sizeSvg(await file.text(), box)], { type: file.type }) : file;
  const image = await decode(source);
  if (!image.naturalWidth || !image.naturalHeight) throw new ImageError("unreadable");
  let drawn = fit({ width: image.naturalWidth, height: image.naturalHeight }, box, false);
  // A detailed photo may not fit as a PNG: smaller until it does.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    // The symbol is square, whatever the picture is.
    const side = Math.max(drawn.width, drawn.height);
    const canvas = document.createElement("canvas");
    canvas.width = slot === "icon" ? side : drawn.width;
    canvas.height = slot === "icon" ? side : drawn.height;
    const context = canvas.getContext("2d");
    if (!context) throw new ImageError("unreadable");
    context.drawImage(image, (canvas.width - drawn.width) / 2, (canvas.height - drawn.height) / 2, drawn.width, drawn.height);
    let url: string;
    try {
      url = canvas.toDataURL("image/png");
    } catch {
      // An SVG with foreign content taints the canvas in some browsers.
      throw new ImageError("unreadable");
    }
    if (!url.startsWith("data:image/png;base64,")) throw new ImageError("unreadable");
    if (dataUrlBytes(url) <= MAX_IMAGE_BYTES) return { url, width: canvas.width, height: canvas.height };
    drawn = fit(drawn, { width: drawn.width * 0.7, height: drawn.height * 0.7 }, false);
  }
  throw new ImageError("size");
}
