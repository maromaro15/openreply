/**
 * «جرّب الربط» (test: the keys work, then the rates and offices are read)
 * and «حدّث الآن» (refresh: the rates and offices read again). Neither
 * changes the shop: not noted for the agency owner (lib/agency/shop-changes.ts).
 */
import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { prisma } from "@/lib/db/client";
import { takeWorkspaceQuota } from "@/lib/limits/rate-limit";
import { refreshConnection, testConnection, viewOf } from "@/lib/delivery/store";
import { DeliveryError } from "@/lib/delivery/types";

export const dynamic = "force-dynamic";

/** Each press calls the company: bounded per brand. */
const PRESSES_PER_HOUR = 30;

export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  if (action !== "test" && action !== "refresh") return jsonError(404, "Not found");
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const connection = await prisma.deliveryConnection.findFirst({ where: { id, workspaceId: context.workspaceId } });
  if (!connection) return jsonError(404, "Not found");
  if (!(await takeWorkspaceQuota("delivery-page", context.workspaceId, PRESSES_PER_HOUR)).allowed) {
    return jsonError(429, "Too many tries this hour. Try again later.");
  }
  if (action === "test") {
    const tested = await testConnection(connection);
    if (!tested.ok) return NextResponse.json({ success: true, data: { ok: false, error: tested.error, connection: viewOf(await reread(id)) } });
  }
  try {
    // The person pressing sees the result: no Telegram alert.
    const refreshed = await refreshConnection(await reread(id), { alert: false });
    return NextResponse.json({ success: true, data: { ok: true, connection: viewOf(refreshed) } });
  } catch (error) {
    // The reason is already kept on the connection, in Darija (lastError).
    const fresh = await reread(id);
    return NextResponse.json({
      success: true,
      data: { ok: false, error: fresh.lastError ?? (error instanceof DeliveryError ? error.kind : "error"), connection: viewOf(fresh) },
    });
  }
}

const reread = (id: string) => prisma.deliveryConnection.findUniqueOrThrow({ where: { id } });
