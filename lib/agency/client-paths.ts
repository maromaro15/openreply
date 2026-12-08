/**
 * What a brand owner (VIEWER) may open: their inbox (conversations,
 * handoffs) and its statistics, read only. Everything else is refused on the
 * server, not only hidden: requireWorkspace (lib/agency/http.ts) for the
 * API, the dashboard layout for the pages. No imports: the browser uses it too.
 */
export const CLIENT_API_PATHS = ["/api/facebook/conversations", "/api/facebook/stats"];
export const CLIENT_PAGE_PATHS = ["/facebook/inbox", "/facebook/stats"];
export const CLIENT_HOME = "/facebook/inbox";
/** What a shop owner (MEMBER) opens: the client's pages, plus the shop's own (docs/plan-shop-page.md, phase 1-c). */
export const SHOP_PAGE_PATHS = [...CLIENT_PAGE_PATHS, "/facebook/campaigns", "/facebook/products", "/facebook/knowledge", "/facebook/voice", "/facebook/delivery"];

function under(paths: string[], pathname: string): boolean {
  return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export function isClientApiPath(pathname: string): boolean {
  return under(CLIENT_API_PATHS, pathname);
}

export function isClientPagePath(pathname: string): boolean {
  return under(CLIENT_PAGE_PATHS, pathname);
}

/** Whether a page is closed to this role: the client and the shop owner each have their own pages. */
export function isPageOffLimits(role: string | null | undefined, pathname: string): boolean {
  if (role === "VIEWER") return !isClientPagePath(pathname);
  if (role === "MEMBER") return !under(SHOP_PAGE_PATHS, pathname);
  return false;
}

/**
 * Who changes the shop's own things (products, media, campaigns, knowledge,
 * brand voice): every role but the read-only client. The technical settings
 * (Pages, alerts, members, keys) stay with owners and admins.
 */
export function canEditShop(role: string | null | undefined): boolean {
  return role === "OWNER" || role === "ADMIN" || role === "MEMBER";
}
