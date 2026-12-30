import { getBranding } from "@rustpost/ui/brand";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

async function boot() {
  if (__RUSTPOST_MOCK__) {
    // Dev-only: the constant is false in production builds, so this import
    // and the whole mock are removed from the bundle.
    const { installMock } = await import("./mock/install.ts");
    installMock();
  }
  // Before the first paint: the title, the icon and the colours of this server.
  getBranding();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing #root");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
