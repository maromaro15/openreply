import { NextResponse, type NextRequest } from "next/server";
import { requireWorkspace } from "@/lib/agency/http";
import { listReviewDrafts } from "@/lib/catalog/intake/review";

export const dynamic = "force-dynamic";

/** The drafts the brand's catalog link received, newest first, for the review screen. */
export async function GET(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  return NextResponse.json({ success: true, products: await listReviewDrafts(context.workspaceId) });
}
