import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { freshMediaUrl } from "@/lib/facebook/media";

type RouteProps = { params: Promise<{ id: string; messageId: string }> };

export const dynamic = "force-dynamic";

/**
 * A message's photo or voice message, for the inbox: a redirect to Meta's
 * link, renewed when the one this app holds has expired. Only within the
 * active brand: a message of another brand is simply not found.
 */
export async function GET(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const { id, messageId } = await params;
  const url = await freshMediaUrl(context.workspaceId, id, messageId);
  if (!url) return jsonError(404, "This attachment is not available any more.");
  const response = NextResponse.redirect(new URL(url, request.url), 302);
  // The same person opening the conversation again within minutes does not ask twice.
  response.headers.set("Cache-Control", "private, max-age=300");
  return response;
}
