import Box from "@mui/material/Box";
import Drawer from "@mui/material/Drawer";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useEffect, useRef, useState } from "react";
import { DomainsProvider } from "../domains/DomainsContext.tsx";
import { DomainDetailPage } from "../domains/DomainDetailPage.tsx";
import { DomainsPage } from "../domains/DomainsPage.tsx";
import { AliasesPage } from "../aliases/AliasesPage.tsx";
import { AntispamPage } from "../antispam/AntispamPage.tsx";
import { EngineHost } from "../antispam/engine/EngineContext.tsx";
import { QuarantinePage } from "../antispam/quarantine/QuarantinePage.tsx";
import { useSession } from "../auth/session.tsx";
import { BrandingHost } from "../branding/BrandingHost.tsx";
import { BrandingPage } from "../branding/BrandingPage.tsx";
import { CertificatesPage } from "../certificates/CertificatesPage.tsx";
import { LogsPage } from "../logs/LogsPage.tsx";
import { MailFiltersPage } from "../sieve/MailFiltersPage.tsx";
import { OverviewPage } from "../overview/OverviewPage.tsx";
import { useRoute, type Route } from "../router.tsx";
import { ServerSettingsHost } from "../server-settings/ServerSettingsHost.tsx";
import { ServerSettingsPage } from "../server-settings/ServerSettingsPage.tsx";
import { TrackingPage } from "../tracking/TrackingPage.tsx";
import { UserDetailPage } from "../users/UserDetailPage.tsx";
import { UsersPage } from "../users/UsersPage.tsx";
import { NotFoundPage } from "./SimplePages.tsx";
import { NAV_WIDTH, NavList } from "./NavDrawer.tsx";
import { TopBar } from "./TopBar.tsx";

function Page({ route }: { route: Route }) {
  switch (route.page) {
    case "overview":
      return <OverviewPage />;
    case "domains":
      return <DomainsPage />;
    case "domain":
      return <DomainDetailPage name={route.name} />;
    case "users":
      return <UsersPage initialDomain={route.domain} />;
    case "user":
      return <UserDetailPage id={route.id} />;
    case "aliases":
      return <AliasesPage initialDomain={route.domain} />;
    case "antispam":
      return <AntispamPage section={route.section} />;
    case "quarantine":
      return <QuarantinePage domain={route.domain} />;
    case "mail-filters":
      return <MailFiltersPage />;
    case "tracking":
      return <TrackingPage search={route.search ?? ""} />;
    case "logs":
      return <LogsPage />;
    case "certificates":
      return <CertificatesPage />;
    case "branding":
      return <BrandingPage />;
    case "settings":
      return <ServerSettingsPage />;
    default:
      return <NotFoundPage />;
  }
}

export default function AppShell() {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const route = useRoute();
  const { can } = useSession();
  const [navOpen, setNavOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  // The tracking search lives in the URL; changing it is not a new page.
  const routeKey = JSON.stringify({ ...route, search: undefined });
  // The Antispam sections share one page, so unsaved settings survive switching between them.
  const pageKey = route.page === "antispam" ? route.page : routeKey;

  // A new page starts at the top, and focus moves to it for screen readers.
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [routeKey]);

  return (
    <DomainsProvider>
      {/* Around the top bar too: signing out asks about unsaved changes. */}
      <EngineHost wanted={route.page === "antispam" && can.serverAdmin}>
        <BrandingHost>
          <ServerSettingsHost>
            <Box sx={{ height: "100dvh", display: "flex", flexDirection: "column", backgroundColor: theme.m3.surfaceContainer }}>
              <TopBar onOpenNav={narrow ? () => setNavOpen(true) : undefined} />
              <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
                {narrow ? (
                  <Drawer open={navOpen} onClose={() => setNavOpen(false)} slotProps={{ paper: { sx: { width: NAV_WIDTH, pt: 1 } } }}>
                    <NavList current={route} onNavigate={() => setNavOpen(false)} />
                  </Drawer>
                ) : (
                  <Box sx={{ width: NAV_WIDTH, flexShrink: 0 }}>
                    <NavList current={route} />
                  </Box>
                )}
                <Box
                  component="main"
                  ref={mainRef}
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    overflow: "auto",
                    backgroundColor: theme.m3.surfaceContainerLowest,
                    borderStartStartRadius: { md: 28 },
                    borderTop: { xs: `1px solid ${theme.m3.outlineVariant}`, md: "none" },
                  }}
                >
                  <Box sx={{ maxWidth: 1240, mx: "auto", px: { xs: 2, sm: 3, md: 4 }, py: { xs: 2.5, md: 4 } }}>
                    <Page key={pageKey} route={route} />
                  </Box>
                </Box>
              </Box>
            </Box>
          </ServerSettingsHost>
        </BrandingHost>
      </EngineHost>
    </DomainsProvider>
  );
}
