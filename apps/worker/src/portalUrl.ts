import { customerPortalHost } from "@logaxp/db";

export interface PortalAddress {
  scheme: string;
  /** Portals live at <workspace slug>.<baseDomain>. */
  baseDomain: string;
  /** Employee portals live at <workspace slug>.<employeeBaseDomain>. */
  employeeBaseDomain?: string;
}

/**
 * A link that signs a customer in to their workspace's portal and then opens
 * `next`. The one-time token is carried in the fragment.
 */
export function portalSignInUrl(
  portal: PortalAddress,
  workspaceSlug: string,
  token: string,
  next: string,
  desk: "customer" | "employee" = "customer",
  /** The workspace's own domain for its customer help center, when it has one. */
  customDomain?: string | null,
): string {
  const fragment = new URLSearchParams({ token, next }).toString();
  // An employee's link opens the employee portal, never the customer help center.
  const host =
    desk === "employee"
      ? `${workspaceSlug}.${portal.employeeBaseDomain ?? "team.localhost:4301"}`
      : customerPortalHost(workspaceSlug, portal.baseDomain, customDomain);
  return `${portal.scheme}://${host}/sign-in#${fragment}`;
}
