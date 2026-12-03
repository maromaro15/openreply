import type { NextRequest } from "next/server";
import { intakeJson, openSharedList } from "@/lib/catalog/intake/public";
import { listShared } from "@/lib/catalog/intake/shared";

type RouteProps = { params: Promise<{ token: string }> };

export const dynamic = "force-dynamic";

/**
 * The brand's shared list, for a phone that gave the code: its products, what
 * waits for review and the drafts, as cards of the form. Products only: no
 * conversation, customer, setting or answer of the brand is ever part of it.
 */
export async function GET(request: NextRequest, { params }: RouteProps) {
  const link = await openSharedList(request, (await params).token, "list");
  if (link instanceof Response) return link;
  return intakeJson({ ok: true, cards: await listShared(link) });
}
