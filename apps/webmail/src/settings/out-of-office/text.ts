import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { VacationResponse } from "@rustpost/jmap-client";
import { dateTimeFormat } from "../../calendar/format.ts";
import { vacationActive } from "./vacation.ts";

/** "On until 4 Jan", "On from 20 Dec", "On", "Off" for the account menu. */
export function vacationStatus(i18n: I18n, value: VacationResponse | null, locale: string, zone: string, now = Date.now()): string {
  if (!value?.isEnabled) return i18n._(msg`Off`);
  const day = (iso: string) => dateTimeFormat(locale, { day: "numeric", month: "short", timeZone: zone }).format(new Date(iso));
  if (value.toDate && Date.parse(value.toDate) <= now) return i18n._(msg`Off`);
  if (value.fromDate && Date.parse(value.fromDate) > now) {
    const date = day(value.fromDate);
    return i18n._(msg`On from ${date}`);
  }
  if (value.toDate) {
    const date = day(value.toDate);
    return i18n._(msg`On until ${date}`);
  }
  return i18n._(msg`On`);
}

/** The Mail bar: "Automatic replies are on until 4 January" (sieve.md 7.7). */
export function vacationBarText(i18n: I18n, value: VacationResponse, locale: string, zone: string): string {
  if (!value.toDate) return i18n._(msg`Automatic replies are on`);
  const date = dateTimeFormat(locale, { day: "numeric", month: "long", timeZone: zone }).format(new Date(value.toDate));
  return i18n._(msg`Automatic replies are on until ${date}`);
}

export { vacationActive };
