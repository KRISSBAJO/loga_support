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
): string {
  const fragment = new URLSearchParams({ token, next }).toString();
  // An employee's link opens the employee portal, never the customer help center.
  const domain = desk === "employee" ? (portal.employeeBaseDomain ?? "team.localhost:4301") : portal.baseDomain;
  return `${portal.scheme}://${workspaceSlug}.${domain}/sign-in#${fragment}`;
}
