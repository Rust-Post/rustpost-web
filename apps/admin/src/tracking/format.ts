import { MONO_STACK } from "@rustpost/ui";

/** Formatting shared by the tracking center and the log. `locale` is the Intl locale. */

/** Monospace text that may break anywhere: addresses, ids, SMTP replies, log lines. */
export const monoText = { fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere", wordBreak: "break-word" } as const;

/** A date with the time to the second, for the steps of a trace. */
export function formatMoment(iso: string, locale: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

/** A spam score always shows one decimal: 6.5, 0.0. */
export function formatScore(score: number, locale: string): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(score);
}

/** The time of a log line to the millisecond: 10:00:00.123. */
export function formatLogTime(iso: string, locale: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23" }).format(date);
}

/** A filter field that shares its row and wraps on narrow screens. */
export const fieldSx = { flex: "1 1 200px", minWidth: 0 };

/** Text for screen readers only. The sizes are strings: in `sx`, the number 1 means 100%. */
export const srOnly = { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" } as const;
