import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import { PageHeader } from "@rustpost/ui";
import type { MouseEvent } from "react";
import { useSession } from "../auth/session.tsx";
import { useLinkProps, type AntispamSection } from "../router.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { BlocklistsPanel } from "./BlocklistsPanel.tsx";
import { GeneralPanel } from "./GeneralPanel.tsx";
import { SendersPanel } from "./SendersPanel.tsx";

type TabKey = "general" | AntispamSection;
const SCROLL_BUTTONS = "auto" as const;

/**
 * The inbound filter: general settings, DNS blocklists, and allowed and
 * blocked senders. The filter is the server's, so only server admins get
 * here; to anyone else the page does not exist.
 */
export function AntispamPage({ section }: { section?: AntispamSection }) {
  const { t } = useLingui();
  const { can } = useSession();
  const link = useLinkProps();
  if (!can.serverAdmin) return <NotFoundPage />;
  const current: TabKey = section ?? "general";
  const tabs: { key: TabKey; label: string }[] = [
    { key: "general", label: t`General` },
    { key: "blocklists", label: t`Blocklists (RBL)` },
    { key: "senders", label: t`Allowed and blocked senders` },
  ];

  return (
    <>
      <PageHeader
        title={t`Antispam`}
        description={t`How this server verifies and filters the mail it receives. Changes apply right away, without a restart.`}
      />
      <Box sx={{ borderBottom: 1, borderColor: "divider", mb: 3 }}>
        <Tabs value={current} variant="scrollable" scrollButtons={SCROLL_BUTTONS} allowScrollButtonsMobile aria-label={t`Antispam sections`}>
          {tabs.map((tab) => {
            const { href, onClick } = link({ page: "antispam", section: tab.key === "general" ? undefined : tab.key });
            return (
              <Tab
                key={tab.key}
                value={tab.key}
                label={tab.label}
                component="a"
                href={href}
                onClick={(event: MouseEvent) => onClick(event)}
                sx={{ textTransform: "none", fontWeight: 600, minHeight: 48 }}
              />
            );
          })}
        </Tabs>
      </Box>
      {current === "general" && <GeneralPanel />}
      {current === "blocklists" && <BlocklistsPanel />}
      {current === "senders" && <SendersPanel />}
    </>
  );
}
