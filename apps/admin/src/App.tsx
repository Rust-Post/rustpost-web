import { ThemeRoot } from "@rustmail/ui";
import { AuthGate } from "./auth/session.tsx";
import { LocaleProvider, useLocale } from "./i18n/i18n.tsx";
import { useSettings } from "./settings.ts";
import { ToastProvider } from "./shell/toasts.tsx";

function Themed() {
  const { dir } = useLocale();
  const { theme, density } = useSettings();
  return (
    <ThemeRoot dir={dir} mode={theme} density={density} cacheKey="rma">
      <ToastProvider>
        <AuthGate />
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
