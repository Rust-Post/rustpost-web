import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { SvgIconComponent } from "@mui/icons-material";
import CalendarMonthOutlinedIcon from "@mui/icons-material/CalendarMonthOutlined";
import DrawOutlinedIcon from "@mui/icons-material/DrawOutlined";
import DevicesOtherOutlinedIcon from "@mui/icons-material/DevicesOtherOutlined";
import EventBusyOutlinedIcon from "@mui/icons-material/EventBusyOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import PhoneIphoneOutlinedIcon from "@mui/icons-material/PhoneIphoneOutlined";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import ReportGmailerrorredOutlinedIcon from "@mui/icons-material/ReportGmailerrorredOutlined";
import RuleOutlinedIcon from "@mui/icons-material/RuleOutlined";
import { CONTACTS_CAPABILITY, CRYPTO_CAPABILITY, hasAccountCapability, SIEVE_CAPABILITY, VACATION_CAPABILITY, type Me, type Session } from "@rustpost/jmap-client";
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { connectedAppsParams } from "./connected-apps/link.ts";

/**
 * The settings area (sieve.md 7.1). Adding a page is one entry here and a
 * component in the feature's own directory; nothing else in the shell
 * changes. The component is the module's default export, or mapped from a
 * named one with `lazy(() => import(…).then((m) => ({ default: m.Page })))`.
 */
export type SettingsGroup = "general" | "mail" | "calendar" | "security";

export interface SettingsPageProps {
  /** Values passed to openSettings, e.g. a draft rule. */
  params?: Readonly<Record<string, unknown>>;
  /** A page with unsaved changes says so; the sheet asks before leaving it. */
  setDirty(dirty: boolean): void;
}

export interface SettingsPage {
  id: string; // stable; used by openSettings
  label: MessageDescriptor; // msg`Rules`
  icon: SvgIconComponent;
  group: SettingsGroup;
  order: number; // within the group
  component: LazyExoticComponent<ComponentType<SettingsPageProps>>;
  /** Shown only when this returns true (capability checks). */
  available?(session: Session): boolean;
  /** Shown only when this returns true for the signed-in account (features `Me` announces). */
  offered?(me: Me): boolean;
  /**
   * The params a link to this page (link.ts) gives it, checked. Anyone can
   * write such a link, and a page reads its params as the values the app
   * passed it (a draft rule is an object): so a page without this gets no
   * params from a link, and a page with it gets only what this returns.
   */
  fromLink?(params: Readonly<Record<string, string>>): Readonly<Record<string, unknown>> | undefined;
}

/** Group headings, in the order the navigation shows them. */
export const SETTINGS_GROUPS: readonly [SettingsGroup, MessageDescriptor][] = [
  ["general", msg({ message: "General", context: "settings group" })],
  ["mail", msg({ message: "Mail", context: "settings group" })],
  ["calendar", msg({ message: "Calendar", context: "settings group" })],
  ["security", msg({ message: "Security", context: "settings group" })],
];

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  {
    id: "general",
    label: msg`Display and language`,
    icon: PaletteOutlinedIcon,
    group: "general",
    order: 10,
    component: lazy(() => import("./general/GeneralPage.tsx")),
  },
  {
    id: "people",
    label: msg`People`,
    icon: PeopleOutlineIcon,
    group: "general",
    order: 20,
    component: lazy(() => import("../people/PeopleSettings.tsx").then((module) => ({ default: module.PeopleSettingsPage }))),
    available: (session) => hasAccountCapability(session, CONTACTS_CAPABILITY),
  },
  {
    id: "apple-devices",
    label: msg`iPhone and iPad`,
    icon: PhoneIphoneOutlinedIcon,
    group: "general",
    order: 30,
    component: lazy(() => import("./apple-devices/AppleDevicesPage.tsx")),
    offered: (me) => Boolean(me.appleProfileUrl),
  },
  {
    id: "mail",
    label: msg({ message: "Layout", context: "settings page" }),
    icon: MailOutlineIcon,
    group: "mail",
    order: 10,
    component: lazy(() => import("./mail/MailPage.tsx")),
  },
  {
    id: "signatures",
    label: msg`Name and signature`,
    icon: DrawOutlinedIcon,
    group: "mail",
    order: 20,
    component: lazy(() => import("./signatures/SignaturesPage.tsx")),
  },
  {
    id: "rules",
    label: msg`Rules`,
    icon: RuleOutlinedIcon,
    group: "mail",
    order: 30,
    component: lazy(() => import("./rules/RulesPage.tsx")),
    available: (session) => hasAccountCapability(session, SIEVE_CAPABILITY),
  },
  {
    id: "junk",
    label: msg`Junk email`,
    icon: ReportGmailerrorredOutlinedIcon,
    group: "mail",
    order: 35,
    component: lazy(() => import("./junk/JunkPage.tsx")),
  },
  {
    id: "out-of-office",
    label: msg`Out of office`,
    icon: EventBusyOutlinedIcon,
    group: "mail",
    order: 40,
    component: lazy(() => import("./out-of-office/OutOfOfficePage.tsx")),
    available: (session) => hasAccountCapability(session, VACATION_CAPABILITY),
  },
  {
    id: "calendar",
    label: msg({ message: "Calendar", context: "settings page" }),
    icon: CalendarMonthOutlinedIcon,
    group: "calendar",
    order: 10,
    component: lazy(() => import("../calendar/CalendarSettings.tsx").then((module) => ({ default: module.CalendarSettingsPage }))),
  },
  {
    id: "encryption",
    label: msg`Encryption`,
    icon: LockOutlinedIcon,
    group: "security",
    order: 10,
    component: lazy(() => import("../crypto/settings/EncryptionPage.tsx")),
    available: (session) => hasAccountCapability(session, CRYPTO_CAPABILITY),
  },
  {
    id: "connected-apps",
    label: msg`Connected apps`,
    icon: DevicesOtherOutlinedIcon,
    group: "security",
    order: 20,
    component: lazy(() => import("./connected-apps/ConnectedAppsPage.tsx")),
    offered: (me) => me.mcp === true,
    fromLink: connectedAppsParams,
  },
];

/** The params a link gives `page`: only what the page's own fromLink accepts. */
export function linkedParams(page: string, params: Readonly<Record<string, string>>, pages: readonly SettingsPage[] = SETTINGS_PAGES): Readonly<Record<string, unknown>> | undefined {
  return pages.find((candidate) => candidate.id === page)?.fromLink?.(params);
}

/** The pages this session offers, in navigation order. */
export function visiblePages(session: Session | null, me: Me, pages: readonly SettingsPage[] = SETTINGS_PAGES): SettingsPage[] {
  const groupIndex = (group: SettingsGroup) => SETTINGS_GROUPS.findIndex(([id]) => id === group);
  return pages
    .filter((page) => !page.offered || page.offered(me))
    .filter((page) => !page.available || (session !== null && page.available(session)))
    .sort((a, b) => groupIndex(a.group) - groupIndex(b.group) || a.order - b.order);
}
