import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { deleteSavedAnswer, savedAnswerPatchSchema, updateSavedAnswer } from "@/lib/questions/saved";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/** A saved answer corrected, or switched off for the bot. */
export async function PATCH(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const parsed = savedAnswerPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, parsed.error.issues[0]?.message ?? "Invalid answer");
  if (Object.keys(parsed.data).length === 0) return jsonError(400, "Nothing to change.");
  if (!(await updateSavedAnswer(context.workspaceId, (await params).id, parsed.data))) {
    return jsonError(404, "Answer not found.");
  }
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  if (!(await deleteSavedAnswer(context.workspaceId, (await params).id))) {
    return jsonError(404, "Answer not found.");
  }
  return NextResponse.json({ success: true });
}
