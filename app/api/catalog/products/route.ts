import { NextResponse, type NextRequest } from "next/server";
import { requireWorkspace } from "@/lib/agency/http";
import { panelResponse } from "@/lib/catalog/intake/panel-http";
import { listProducts } from "@/lib/catalog/products";

export const dynamic = "force-dynamic";

const STATUSES = ["ACTIVE", "DRAFT", "ARCHIVED"] as const;

/** `?search=&status=&available=true|false&cursor=&take=` (take: 1 to 200, 50 by default). */
export async function GET(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const params = request.nextUrl.searchParams;
  const status = params.get("status");
  const available = params.get("available");
  const take = Number.parseInt(params.get("take") ?? "", 10);
  const result = await listProducts(context.workspaceId, {
    search: params.get("search"),
    status: (STATUSES as readonly string[]).includes(status ?? "") ? (status as (typeof STATUSES)[number]) : null,
    available: available === "true" ? true : available === "false" ? false : null,
    cursor: params.get("cursor"),
    take: Number.isFinite(take) ? Math.min(Math.max(take, 1), 200) : undefined,
  });
  return NextResponse.json({ success: true, data: { role: context.role, ...result } });
}

/** A new product, as the catalog form sends it from the dashboard (lib/catalog/intake/panel.ts). */
export async function POST(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  return panelResponse(context.workspaceId, null, await request.json().catch(() => null), 201);
}
