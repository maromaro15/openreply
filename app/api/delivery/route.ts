/**
 * The brand's delivery companies (lib/delivery/store.ts), for the «التوصيل»
 * page: the shop's owner (MEMBER) reads and changes them. Keys go in, never
 * out: the page gets their last four characters.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { deliveryAdapters } from "@/lib/delivery/providers";
import { listConnections, saveConnection, viewOf } from "@/lib/delivery/store";

export const dynamic = "force-dynamic";

const saveSchema = z.object({
  provider: z.string().min(1).max(40),
  values: z.record(z.string(), z.string().max(2000)),
  isDefault: z.boolean().optional(),
});

async function list(workspaceId: string) {
  return {
    companies: deliveryAdapters().map(({ id, name, fields }) => ({ id, name, fields })),
    connections: (await listConnections(workspaceId)).map(viewOf),
  };
}

export async function GET(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  return NextResponse.json({ success: true, data: await list(context.workspaceId) });
}

/** Saves a company's keys: an empty field keeps the key already saved. */
export async function POST(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const parsed = saveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "Invalid request");
  try {
    await saveConnection(context.workspaceId, parsed.data.provider, parsed.data.values, { isDefault: parsed.data.isDefault });
  } catch (error) {
    return jsonError(400, error instanceof Error ? error.message : "Invalid request");
  }
  return NextResponse.json({ success: true, data: await list(context.workspaceId) });
}
