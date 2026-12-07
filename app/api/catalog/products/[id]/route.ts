import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { panelForm } from "@/lib/catalog/intake/panel";
import { panelResponse } from "@/lib/catalog/intake/panel-http";
import { syncMediaNames } from "@/lib/catalog/media";
import { deleteProduct, getProduct, setProductStatus } from "@/lib/catalog/products";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const { id } = await params;
  const [product, form] = await Promise.all([getProduct(context.workspaceId, id), panelForm(context.workspaceId, id)]);
  if (!product || !form) return jsonError(404, "Product not found.");
  return NextResponse.json({ success: true, data: { role: context.role, product, form } });
}

/** The whole card, as the catalog form sends it from the dashboard. */
export async function PUT(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const { id } = await params;
  const response = await panelResponse(context.workspaceId, id, await request.json().catch(() => null), 200);
  // A new product or colour code renames the media files on the disk.
  if (response.ok) await syncMediaNames(context.workspaceId, id).catch((error) => console.error("[media] rename failed:", error));
  return response;
}

const STATUSES = ["ACTIVE", "DRAFT", "ARCHIVED"] as const;

/** `{ status }`: approve a draft, archive, or bring back. */
export async function PATCH(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const body = (await request.json().catch(() => null)) as { status?: unknown } | null;
  const status = body?.status;
  if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) {
    return jsonError(400, "Send { status: ACTIVE | DRAFT | ARCHIVED }.");
  }
  if (!(await setProductStatus(context.workspaceId, (await params).id, status as (typeof STATUSES)[number]))) {
    return jsonError(404, "Product not found.");
  }
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  if (!(await deleteProduct(context.workspaceId, (await params).id))) return jsonError(404, "Product not found.");
  return NextResponse.json({ success: true });
}
