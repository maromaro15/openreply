/** One of the brand's delivery companies: made the default, or removed. */
import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { deleteConnection, setDefaultConnection } from "@/lib/delivery/store";

export const dynamic = "force-dynamic";

export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  if (!(await setDefaultConnection(context.workspaceId, id))) return jsonError(404, "Not found");
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  if (!(await deleteConnection(context.workspaceId, id))) return jsonError(404, "Not found");
  return NextResponse.json({ success: true });
}
