import { NextResponse, type NextRequest } from "next/server";
import { requireWorkspace } from "@/lib/agency/http";
import { listQuestionsAndAnswers } from "@/lib/questions/saved";

export const dynamic = "force-dynamic";

/** The questions waiting for the brand owner on Telegram, and the answers kept for the next customers. */
export async function GET(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  return NextResponse.json({
    success: true,
    data: { role: context.role, ...(await listQuestionsAndAnswers(context.workspaceId)) },
  });
}
