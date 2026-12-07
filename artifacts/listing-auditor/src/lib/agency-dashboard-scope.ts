/** Billing owner or Account Admin in explicit account-overview mode (agency rollup). */
export function isAgencyAccountOverviewDashboard(
  isBillingAccountOwner: boolean,
  agencyAccountOverviewActive: boolean,
  canAccountAdminView = false,
): boolean {
  return (isBillingAccountOwner || canAccountAdminView) && agencyAccountOverviewActive;
}

/** Paths that should omit x-workspace-id and use account-scoped list APIs in agency overview. */
export function pathUsesAgencyAccountWideApiScope(path: string): boolean {
  const p = path.split("?")[0] ?? path;
  if (p === "/" || p === "/dashboard") return true;
  if (p === "/products" || p.startsWith("/products/")) return true;
  if (p === "/archive") return true;
  if (p === "/recent-projects") return true;
  if (p === "/projects") return true;
  if (p.startsWith("/projects/")) return false;
  return false;
}
