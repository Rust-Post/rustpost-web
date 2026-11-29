import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import CalendarMonthIcon from "@mui/icons-material/CalendarMonth";
import CalendarMonthOutlinedIcon from "@mui/icons-material/CalendarMonthOutlined";
import MailIcon from "@mui/icons-material/Mail";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import PeopleIcon from "@mui/icons-material/People";
import PeopleOutlineIcon from "@mui/icons-material/PeopleOutlined";
import type { SvgIconComponent } from "@mui/icons-material";
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

/**
 * Everything the left rail shows comes from this list. Calendar, Contacts or
 * Tasks are added here, with no change to the shell.
 */
export interface ShellModule {
  id: string;
  label: MessageDescriptor;
  icon: SvgIconComponent;
  activeIcon: SvgIconComponent;
  status: "available" | "coming-soon";
  component?: LazyExoticComponent<ComponentType>;
}

export const MODULES: ShellModule[] = [
  {
    id: "mail",
    label: msg`Mail`,
    icon: MailOutlineIcon,
    activeIcon: MailIcon,
    status: "available",
    component: lazy(() => import("../mail/MailModule.tsx")),
  },
  {
    id: "calendar",
    label: msg`Calendar`,
    icon: CalendarMonthOutlinedIcon,
    activeIcon: CalendarMonthIcon,
    status: "available",
    component: lazy(() => import("../calendar/CalendarModule.tsx")),
  },
  {
    id: "people",
    label: msg`People`,
    icon: PeopleOutlineIcon,
    activeIcon: PeopleIcon,
    status: "available",
    component: lazy(() => import("../people/PeopleModule.tsx")),
  },
];
