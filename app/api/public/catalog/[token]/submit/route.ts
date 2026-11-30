import type { NextRequest } from "next/server";
import { sendCatalogAlert } from "@/lib/catalog/intake/alert";
import { intakeError, intakeJson, openPublicLink } from "@/lib/catalog/intake/public";
import { takeLock } from "@/lib/catalog/intake/lock";
import { markCardsSent } from "@/lib/catalog/intake/shared";
import { submitCatalogChecked } from "@/lib/catalog/intake/submit";
import { readCappedBody } from "@/lib/limits/capped-body";

type RouteProps = { params: Promise<{ token: string }> };

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const LOCK_SECONDS = 120;

/**
 * The products a shop owner sends, saved as drafts for the brand's review. The
 * token in the path is the credential. The answer says what happened to each
 * product the phone sent and nothing else: no product, brand or code that the
 * phone did not send is ever returned.
 */
export async function POST(request: NextRequest, { params }: RouteProps) {
  const link = await openPublicLink(request, (await params).token, "submit");
  if (link instanceof Response) return link;

  let raw: Uint8Array | null;
  try {
    raw = await readCappedBody(request, MAX_BODY_BYTES);
  } catch {
    // The phone went away while sending.
    return intakeError("invalid", { issues: [{ path: "", message: "The request was cut off." }] });
  }
  if (!raw) return intakeError("too_large");
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return intakeError("invalid", { issues: [{ path: "", message: "The body is not JSON." }] });
  }

  // One send per link at a time: two at once (a retry, a second phone) would
  // both see "no draft yet" and each make one.
  const lock = await takeLock(`catalog-submit:${link.linkId}`, LOCK_SECONDS);
  if (!lock.ok) return intakeError("busy", {}, { "Retry-After": "5" });
  let outcome: Awaited<ReturnType<typeof submitCatalogChecked>>;
  try {
    outcome = await submitCatalogChecked(link, json);
  } finally {
    await lock.release();
  }
  if (!outcome.ok) {
    if (outcome.error === "invalid") return intakeError("invalid", { issues: outcome.issues });
    return outcome.error === "missing_images"
      ? intakeError("missing_images", { missing: outcome.missing })
      : intakeError("brand_full");
  }

  // The shared list remembers which version of each card this send held (`versions`, from a phone that has the list).
  await markCardsSent(
    link.workspaceId,
    outcome.response.results.flatMap((result) => (result.status === "failed" ? [] : [result.clientId])),
    (json as { versions?: unknown }).versions
  ).catch((error) => console.error("[catalog-link] sent marks not saved:", error instanceof Error ? error.message : error));

  if (outcome.changed > 0) {
    try {
      await sendCatalogAlert({
        linkId: link.linkId,
        workspaceId: link.workspaceId,
        sendId: (json as { sendId: string }).sendId,
        count: outcome.changed,
      });
    } catch (error) {
      // The products are saved: a failed alert never fails the request.
      console.error("[catalog-link] alert failed:", error instanceof Error ? error.message : error);
    }
  }
  return intakeJson(outcome.response);
}
