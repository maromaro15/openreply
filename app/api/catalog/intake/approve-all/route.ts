import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { DRAFT_ERRORS } from "@/lib/catalog/drafts";
import { APPROVE_ALL_MAX, approveAllDrafts } from "@/lib/catalog/intake/review";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ ids: z.array(z.string().trim().min(1).max(100)).min(1).max(APPROVE_ALL_MAX) });

/**
 * `{ ids }`: approves the ones that are the brand's own drafts from the catalog
 * link; any other id is skipped without a word. The skipped drafts come back
 * with the reason (a code another card holds, for one).
 */
export async function POST(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, `Send { ids: [...] } with 1 to ${APPROVE_ALL_MAX} product ids.`);

  const result = await approveAllDrafts(context.workspaceId, parsed.data.ids);
  return NextResponse.json({
    success: true,
    approved: result.approved,
    skipped: result.skipped.map((item) => ({ ...item, message: DRAFT_ERRORS[item.reason].message })),
  });
}
