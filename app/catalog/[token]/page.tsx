import { createHash } from "node:crypto";
import { notFound } from "next/navigation";
import { CatalogForm } from "@/components/catalog-intake/catalog-form";
import { resolveCatalogLink } from "@/lib/catalog/intake/links";

// The token in the path is the credential: never cache, never index, never leak it in a Referer.
export const dynamic = "force-dynamic";

export default async function CatalogPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await resolveCatalogLink(token);
  if (!link) notFound();
  // What the phone keeps is named after the link's id, not its token: a new token for the same brand finds the work again.
  // A hash of the id, so the page never carries the id itself.
  const storageKey = createHash("sha256").update(link.linkId).digest("hex").slice(0, 16);
  // Only what the form needs: the brand's name. Product codes are the brand's own business and never reach the phone's screen.
  // `shared`: the link has a code, so the form asks it and then shows the brand's shared list. The code's hash stays here.
  return <CatalogForm token={token} storageKey={storageKey} brandName={link.brandName} shared={link.pinHash !== null} />;
}
