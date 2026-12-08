import { type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { productZip } from "@/lib/catalog/media";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/** «تحميل الكل»: every file of the product in one ZIP, written while it is sent. */
export async function GET(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request);
  if (context instanceof Response) return context;
  const zip = await productZip(context.workspaceId, (await params).id);
  if (!zip) return jsonError(404, "المنتوج ماكاش.");
  if (zip === "too_large") return jsonError(413, "أكثر من 4 GB: حمّلهم وحدة بوحدة.");
  return new Response(zip.body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zip.size),
      "Content-Disposition": `attachment; filename="media.zip"; filename*=UTF-8''${encodeURIComponent(zip.name)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
