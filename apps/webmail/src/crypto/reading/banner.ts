/** Which banner a read result gets (docs/crypto.md 7.3, the banner table). */
import type { ReadReport } from "./pipeline.ts";

export type BannerKind =
  | "verified"
  | "unverified"
  | "encryptedUnsigned"
  | "mismatch"
  | "unknownKey"
  | "invalid"
  | "untrusted"
  | "badCertificate"
  | "revoked"
  | "expired"
  | "tampered"
  | "partial"
  | "cannotDecrypt"
  | "tooLarge"
  | "uncheckable";

export type BannerTone = "success" | "neutral" | "warning" | "error";

export interface BannerModel {
  kind: BannerKind;
  tone: BannerTone;
  encrypted: boolean;
  signer: string | null;
  signerAddress: string | null;
}

const TONES: Record<BannerKind, BannerTone> = {
  verified: "success",
  unverified: "neutral",
  encryptedUnsigned: "neutral",
  mismatch: "warning",
  unknownKey: "neutral",
  invalid: "error",
  untrusted: "warning",
  badCertificate: "warning",
  revoked: "warning",
  expired: "warning",
  tampered: "error",
  partial: "warning",
  cannotDecrypt: "error",
  tooLarge: "neutral",
  uncheckable: "neutral",
};

export function bannerFor(report: ReadReport): BannerModel | null {
  const base = { encrypted: report.encrypted, signer: report.signature?.signerName ?? null, signerAddress: report.signature?.signerAddress ?? null };
  const of = (kind: BannerKind): BannerModel => ({ ...base, kind, tone: TONES[kind] });
  if (report.outcome === "tooLarge") return of("tooLarge");
  if (report.outcome === "failed") return of("cannotDecrypt");
  if (report.outcome !== "ok") return null;
  if (report.tampered) return of("tampered");
  const signature = report.signature;
  let kind: BannerKind;
  if (!signature) kind = report.encrypted ? "encryptedUnsigned" : "tampered";
  else if (signature.status === "invalid") kind = signature.error === "charset" ? "uncheckable" : "invalid";
  else if (signature.status === "revoked") kind = "revoked";
  else if (signature.status === "expired") kind = "expired";
  else if (signature.status === "unknownKey") kind = "unknownKey";
  else if (signature.status === "badCertificate") kind = "badCertificate";
  else if (!signature.matchesFrom) kind = "mismatch";
  else if (signature.status === "untrusted") kind = "untrusted";
  else kind = signature.verified ? "verified" : "unverified";
  // A clean result on part of the message still says only part is protected.
  if (report.partial && (TONES[kind] === "success" || TONES[kind] === "neutral")) kind = "partial";
  return of(kind);
}
