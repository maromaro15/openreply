/**
 * Products sent through the catalog link, waiting for the owner. `?brand=<id>`
 * (from the Brands screen and the Telegram alert) switches to that brand first,
 * the way the Messenger inbox does with `?workspace=`.
 */
import CatalogReview from "@/components/facebook/catalog-review";
import { resolveInboxLink } from "@/lib/facebook/inbox-link";
import { getCurrentWorkspaceContext, hasWorkspaceRole } from "@/lib/workspace-access";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function CatalogReviewPage({ searchParams }: { searchParams: SearchParams }) {
  const context = await getCurrentWorkspaceContext();
  const { brand } = await searchParams;
  const link = await resolveInboxLink({ workspace: brand }, context);
  return (
    <CatalogReview
      switchToWorkspaceId={link.switchToWorkspaceId}
      linkForeign={link.linkForeign}
      canManage={context ? hasWorkspaceRole(context.role, "MEMBER") : false}
    />
  );
}
