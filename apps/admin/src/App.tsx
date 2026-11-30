import { ThemeRoot } from "@rustpost/ui";
import { lazy, Suspense } from "react";
import { AuthGate } from "./auth/session.tsx";
import { LocaleProvider, useLocale } from "./i18n/i18n.tsx";
import { isSetupPath } from "./router.tsx";
import { useSettings } from "./settings.ts";
import { Loading } from "./shell/Loading.tsx";
import { ToastProvider } from "./shell/toasts.tsx";

/** The first-run wizard (docs/setup.md), which needs no session; only the setup mode serves its API. */
const SetupWizard = lazy(() => import("./setup/SetupWizard.tsx"));

function Themed() {
  const { dir } = useLocale();
  const { theme, density } = useSettings();
  return (
    <ThemeRoot dir={dir} mode={theme} density={density} cacheKey="rma">
      <ToastProvider>
        {isSetupPath() ? (
          <Suspense fallback={<Loading />}>
            <SetupWizard />
          </Suspense>
        ) : (
          <AuthGate />
        )}
      </ToastProvider>
    </ThemeRoot>
  );
}

export function App({ locale }: { locale?: string }) {
  return (
    <LocaleProvider locale={locale}>
      <Themed />
    </LocaleProvider>
  );
}
