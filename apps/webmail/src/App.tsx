import { AuthGate } from "./auth/session.tsx";
import { LocaleProvider } from "./i18n/i18n.tsx";
import { ToastProvider } from "./shell/toasts.tsx";
import { ThemeRoot } from "./theme/ThemeRoot.tsx";

export function App({ locale }: { locale?: string }) {
  return (
    <LocaleProvider locale={locale}>
      <ThemeRoot>
        <ToastProvider>
          <AuthGate />
        </ToastProvider>
      </ThemeRoot>
    </LocaleProvider>
  );
}
