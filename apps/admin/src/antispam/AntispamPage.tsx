import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import { PageHeader } from "@rustpost/ui";
import { useEffect, type MouseEvent } from "react";
import { useSession } from "../auth/session.tsx";
import { useLinkProps, type AntispamSection } from "../router.tsx";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { BlocklistsPanel } from "./BlocklistsPanel.tsx";
import { BackupPanel } from "./engine/BackupPanel.tsx";
import { ClassifiersPanel } from "./engine/ClassifiersPanel.tsx";
import { ContentFilterPanel } from "./engine/ContentFilterPanel.tsx";
import { EngineProvider, useEngine } from "./engine/EngineContext.tsx";
import { LinksPanel } from "./engine/LinksPanel.tsx";
import { ReputationPanel } from "./engine/ReputationPanel.tsx";
import { RspamdPanel } from "./engine/RspamdPanel.tsx";
import { RulesPanel } from "./engine/RulesPanel.tsx";
import { isDirty } from "./engine/settingsController.ts";
import { StatsPanel } from "./engine/StatsPanel.tsx";
import { TestPanel } from "./engine/TestPanel.tsx";
import { TrainingPanel } from "./engine/TrainingPanel.tsx";
import { GeneralPanel } from "./GeneralPanel.tsx";
import { SendersPanel } from "./SendersPanel.tsx";

type TabKey = "general" | AntispamSection;
const SCROLL_BUTTONS = "auto" as const;

/** Asks before the page is left with unsaved content filter settings. */
function LeaveGuard() {
  const { state } = useEngine();
  const dirty = isDirty(state);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return null;
}

/**
 * The inbound filter: general settings, DNS blocklists, allowed and blocked
 * senders, and the content filter's sections. The filter is the server's,
 * so only server admins get here; to anyone else the page does not exist.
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
    { key: "content", label: t`Content filter` },
    { key: "rules", label: t`Rules` },
    { key: "links", label: t`Phishing and links` },
    { key: "classifiers", label: t`Classifiers` },
    { key: "training", label: t`Training` },
    { key: "reputation", label: t`Reputation and campaigns` },
    { key: "rspamd", label: t`Rspamd` },
    { key: "stats", label: t`Statistics` },
    { key: "test", label: t`Test a message` },
    { key: "backup", label: t`Export and import` },
  ];

  return (
    <EngineProvider>
      <LeaveGuard />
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
      {current === "content" && <ContentFilterPanel />}
      {current === "rules" && <RulesPanel />}
      {current === "links" && <LinksPanel />}
      {current === "classifiers" && <ClassifiersPanel />}
      {current === "training" && <TrainingPanel />}
      {current === "reputation" && <ReputationPanel />}
      {current === "rspamd" && <RspamdPanel />}
      {current === "stats" && <StatsPanel />}
      {current === "test" && <TestPanel />}
      {current === "backup" && <BackupPanel />}
    </EngineProvider>
  );
}
