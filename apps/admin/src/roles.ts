import type { AdminMe, Grant } from "./api/types.ts";

export const SERVER_SCOPE = "*";

export function isServerAdmin(grants: readonly Grant[]): boolean {
  return grants.some((grant) => grant.role === "server_admin");
}

/** Domains a domain admin manages (server admins manage all). */
export function grantedDomains(grants: readonly Grant[]): string[] {
  return [...new Set(grants.filter((grant) => grant.role === "domain_admin").map((grant) => grant.scope))].sort();
}

export interface Permissions {
  serverAdmin: boolean;
  /** For domain admins: the domains they manage. Null for server admins. */
  domains: string[] | null;
  canManageDomains: boolean;
  canEditGrants: boolean;
  manages: (domain: string) => boolean;
}

export function permissions(me: AdminMe): Permissions {
  const serverAdmin = isServerAdmin(me.grants);
  const domains = serverAdmin ? null : grantedDomains(me.grants);
  return {
    serverAdmin,
    domains,
    canManageDomains: serverAdmin,
    canEditGrants: serverAdmin,
    manages: (domain) => serverAdmin || (domains ?? []).includes(domain.toLowerCase()),
  };
}

export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

export function localPart(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 0 ? address : address.slice(0, at);
}
