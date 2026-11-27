import { createContext, use, useMemo, type ReactNode } from "react";
import { adminApi } from "../api/admin.ts";
import type { Domain } from "../api/types.ts";
import { useSession } from "../auth/session.tsx";
import { useLoad } from "../components/useLoad.ts";

interface DomainsValue {
  /** Full domain objects; server admins only (the list endpoint is theirs). */
  domains: Domain[] | null;
  /** Names the signed-in admin manages, for pickers and filters. */
  names: string[];
  loading: boolean;
  error: unknown;
  reload: () => void;
}

const DomainsContext = createContext<DomainsValue | null>(null);

export function useDomains(): DomainsValue {
  const value = use(DomainsContext);
  if (!value) throw new Error("useDomains outside DomainsProvider");
  return value;
}

/**
 * The domains the admin may manage. Server admins load the list; a domain
 * admin's domains are the scopes of their grants (GET /domains is for
 * server admins).
 */
export function DomainsProvider({ children }: { children: ReactNode }) {
  const { can } = useSession();
  const loaded = useLoad(
    async (signal) => (can.serverAdmin ? (await adminApi.domains({}, signal)).items : null),
    can.serverAdmin ? "server" : "scoped",
  );
  const { data, error, reload } = loaded;
  const loading = can.serverAdmin && loaded.loading;

  const value = useMemo<DomainsValue>(() => {
    const names = can.serverAdmin ? (data ?? []).map((domain) => domain.name).sort() : (can.domains ?? []);
    return { domains: data, names, loading, error, reload };
  }, [can, data, loading, error, reload]);

  return <DomainsContext value={value}>{children}</DomainsContext>;
}
