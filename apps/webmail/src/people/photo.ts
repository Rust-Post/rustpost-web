/**
 * Contact photos are made small in the browser before they are uploaded
 * (contacts.md 7.4): the chosen square is drawn into a canvas of at most
 * 512 × 512 pixels and encoded as JPEG. Canvas output carries no EXIF.
 */

import type { Id, JmapClient } from "@rustpost/jmap-client";

export const JPEG = "image/jpeg";
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 256 * 1024;

/** Each attempt in order, until one fits in 256 KiB. */
export const ATTEMPTS: readonly { size: number; quality: number }[] = [
  { size: 512, quality: 0.85 },
  { size: 512, quality: 0.7 },
  { size: 384, quality: 0.7 },
];

/** A square of the source picture, in its pixels. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

export interface Picture {
  width: number;
  height: number;
  close?: () => void;
}

export interface CanvasLike {
  getContext(kind: "2d"): { drawImage(image: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void; fillStyle?: unknown; fillRect?(x: number, y: number, w: number, h: number): void } | null;
  toBlob(callback: (blob: Blob | null) => void, type: string, quality: number): void;
}

/** What the browser provides; tests pass stubs. */
export interface PhotoEnvironment {
  decode(file: Blob): Promise<Picture>;
  canvas(width: number, height: number): CanvasLike;
}

export class PhotoError extends Error {
  readonly reason: "notImage" | "tooLarge" | "unreadable";
  constructor(reason: "notImage" | "tooLarge" | "unreadable") {
    super(reason);
    this.name = "PhotoError";
    this.reason = reason;
  }
}

/** `createImageBitmap` applies EXIF orientation by default in current browsers. */
export const browserPhotoEnvironment: PhotoEnvironment = {
  decode: async (file) => {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      throw new PhotoError("unreadable");
    }
  },
  canvas: (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as CanvasLike;
  },
};

/** Checks the chosen file before it is decoded. */
export function checkSource(file: Pick<Blob, "type" | "size">): void {
  if (!file.type.startsWith("image/")) throw new PhotoError("notImage");
  if (file.size > MAX_SOURCE_BYTES) throw new PhotoError("tooLarge");
}

/** The centred square of a picture: the starting crop. */
export function centredCrop(picture: Pick<Picture, "width" | "height">): Crop {
  const size = Math.min(picture.width, picture.height);
  return { x: Math.round((picture.width - size) / 2), y: Math.round((picture.height - size) / 2), size };
}

/** Keeps a crop inside the picture. */
export function clampCrop(crop: Crop, picture: Pick<Picture, "width" | "height">): Crop {
  const size = Math.max(1, Math.min(crop.size, picture.width, picture.height));
  return {
    x: Math.round(Math.min(Math.max(0, crop.x), picture.width - size)),
    y: Math.round(Math.min(Math.max(0, crop.y), picture.height - size)),
    size: Math.round(size),
  };
}

function encode(canvas: CanvasLike, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError("unreadable"))), "image/jpeg", quality);
  });
}

/**
 * Draws the crop into a square canvas and encodes it, retrying smaller until
 * the JPEG fits. A picture smaller than an attempt is not scaled up.
 */
export async function renderPhoto(picture: Picture, crop: Crop, environment: PhotoEnvironment = browserPhotoEnvironment): Promise<Blob> {
  const square = clampCrop(crop, picture);
  for (const attempt of ATTEMPTS) {
    const size = Math.min(attempt.size, square.size);
    const canvas = environment.canvas(size, size);
    const context = canvas.getContext("2d");
    if (!context) throw new PhotoError("unreadable");
    // A white backdrop: transparent PNG areas would turn black in JPEG.
    if (context.fillRect) {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, size, size);
    }
    context.drawImage(picture, square.x, square.y, square.size, square.size, 0, 0, size, size);
    const blob = await encode(canvas, attempt.quality);
    if (blob.size <= MAX_PHOTO_BYTES) return blob.type === "image/jpeg" ? blob : new Blob([blob], { type: "image/jpeg" });
  }
  throw new PhotoError("tooLarge");
}

/** Fetches a contact photo (`Y<card>`) as an object URL; null for anything that is not an image. */
export async function fetchPhoto(client: JmapClient, accountId: Id, blobId: Id, type: string): Promise<string | null> {
  try {
    const session = await client.session();
    const url = client.downloadUrl(session, accountId, blobId, "photo", type);
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!/^image\/(jpeg|png|gif|webp)$/.test(blob.type || type)) return null;
    return URL.createObjectURL(blob.type ? blob : new Blob([blob], { type }));
  } catch {
    return null;
  }
}

/** The whole path from a chosen file, with the centred crop. */
export async function preparePhoto(file: Blob, crop?: Crop, environment: PhotoEnvironment = browserPhotoEnvironment): Promise<Blob> {
  checkSource(file);
  const picture = await environment.decode(file);
  try {
    return await renderPhoto(picture, crop ?? centredCrop(picture), environment);
  } finally {
    picture.close?.();
  }
}
