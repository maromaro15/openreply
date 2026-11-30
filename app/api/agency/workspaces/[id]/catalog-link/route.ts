import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isWorkspaceId } from "@/lib/agency/active-workspace";
import { isSameOrigin, jsonError } from "@/lib/agency/http";
import { getCurrentUserId } from "@/lib/auth";
import { catalogAlertTargets } from "@/lib/catalog/intake/alert";
import {
  CODE_PREFIX_PATTERN,
  countPendingCatalogDrafts,
  createCatalogLink,
  getCatalogLinkView,
  rotateCatalogLink,
  setCatalogLinkEnabled,
  setCatalogLinkPin,
  setCatalogLinkPrefix,
  type CatalogLinkView,
} from "@/lib/catalog/intake/links";
import { prisma } from "@/lib/db/client";
import { hasWorkspaceRole } from "@/lib/workspace-access";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create") }),
  z.object({ action: z.literal("rotate") }),
  z.object({ action: z.literal("enable") }),
  z.object({ action: z.literal("disable") }),
  z.object({
    action: z.literal("prefix"),
    codePrefix: z.string().trim().toUpperCase().regex(CODE_PREFIX_PATTERN, "Use 1 to 6 letters or digits."),
  }),
  // The code that opens the shared list; null takes it away (the link only sends again).
  z.object({ action: z.literal("pin"), pin: z.string().regex(/^\d{6}$/, "Use six digits.").nullable() }),
]);

/**
 * The role is read from the membership row of the workspace NAMED IN THE PATH,
 * not from the active brand: the agency page manages every brand from one
 * screen. Not a member, or not an admin there: the same 404, so the answer
 * does not say which brands exist.
 */
async function adminOf(workspaceId: string): Promise<{ userId: string } | Response> {
  const userId = await getCurrentUserId();
  if (!userId) return jsonError(401, "Unauthorized");
  const membership = isWorkspaceId(workspaceId)
    ? await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: { role: true },
      })
    : null;
  if (!membership || !hasWorkspaceRole(membership.role, "ADMIN")) return jsonError(404, "Brand not found.");
  return { userId };
}

/** The link is a secret: no cache, and every answer says so, refusals included. */
function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function answer(workspaceId: string, link: CatalogLinkView | null) {
  const [pending, alerts] = await Promise.all([countPendingCatalogDrafts(workspaceId), catalogAlertTargets(workspaceId)]);
  return NextResponse.json({ success: true, link, pending, alerts });
}

/** The brand's catalog link (null when it has none), how many drafts wait, and whether the Telegram alert would reach anyone. */
export async function GET(request: NextRequest, props: RouteProps) {
  return noStore(await read(request, props));
}

async function read(_request: NextRequest, { params }: RouteProps) {
  const { id } = await params;
  const who = await adminOf(id);
  if (who instanceof Response) return who;
  return answer(id, await getCatalogLinkView(id));
}

/** `{ action: "create" | "rotate" | "enable" | "disable" }`, `{ action: "prefix", codePrefix }` or `{ action: "pin", pin }`. */
export async function POST(request: NextRequest, props: RouteProps) {
  return noStore(await write(request, props));
}

async function write(request: NextRequest, { params }: RouteProps) {
  if (!isSameOrigin(request)) return jsonError(403, "Invalid request origin.");
  const { id } = await params;
  const who = await adminOf(id);
  if (who instanceof Response) return who;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError(400, "Send { action: create | rotate | enable | disable }, { action: prefix, codePrefix } or { action: pin, pin }.");
  }

  const body = parsed.data;
  if (body.action === "create") {
    const workspace = await prisma.workspace.findUnique({ where: { id }, select: { name: true } });
    if (!workspace) return jsonError(404, "Brand not found.");
    return answer(id, await createCatalogLink(id, workspace.name, who.userId));
  }
  const link =
    body.action === "rotate"
      ? await rotateCatalogLink(id)
      : body.action === "prefix"
        ? await setCatalogLinkPrefix(id, body.codePrefix)
        : body.action === "pin"
          ? await setCatalogLinkPin(id, body.pin)
          : await setCatalogLinkEnabled(id, body.action === "enable");
  if (!link) return jsonError(404, "This brand has no catalog link yet.");
  return answer(id, link);
}
