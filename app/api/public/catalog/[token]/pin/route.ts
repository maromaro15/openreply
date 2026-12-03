import type { NextRequest } from "next/server";
import { catalogPass, hashCatalogPin, PIN_PATTERN, sameSecret } from "@/lib/catalog/intake/links";
import { pinMissed, pinPassed, pinWait } from "@/lib/catalog/intake/limits";
import { intakeError, intakeJson, openPublicLink } from "@/lib/catalog/intake/public";
import { readCappedBody } from "@/lib/limits/capped-body";
import { getRequestIp } from "@/lib/tracking/server";

type RouteProps = { params: Promise<{ token: string }> };

export const dynamic = "force-dynamic";

/**
 * The code of the shared list (`{ pin }`, six digits), asked once per phone.
 * The right one answers with the pass the phone sends from then on; a wrong
 * one is counted, and after five the address waits 15 minutes. The answer
 * never says anything about the brand.
 */
export async function POST(request: NextRequest, { params }: RouteProps) {
  const link = await openPublicLink(request, (await params).token, "pin");
  if (link instanceof Response) return link;
  // A link without a code has no shared list: the same answer as a link that is off.
  if (!link.pinHash) return intakeError("link_off");

  const raw = await readCappedBody(request, 1024).catch(() => null);
  let pin: unknown;
  try {
    pin = raw ? (JSON.parse(new TextDecoder().decode(raw)) as { pin?: unknown } | null)?.pin : null;
  } catch {
    pin = null;
  }
  if (typeof pin !== "string" || !PIN_PATTERN.test(pin)) {
    return intakeError("invalid", { issues: [{ path: "pin", message: "Send the six digits of the code." }] });
  }

  const ip = getRequestIp(request);
  const wait = await pinWait(link.linkId, ip);
  if (wait === "unavailable") return intakeError("busy", {}, { "Retry-After": "5" });
  if (wait > 0) return intakeError("pin_blocked", {}, { "Retry-After": String(wait) });
  if (!sameSecret(hashCatalogPin(link.linkId, pin), link.pinHash)) {
    return intakeError("wrong_pin", { left: await pinMissed(link.linkId, ip) });
  }
  await pinPassed(link.linkId, ip);
  return intakeJson({ ok: true, pass: catalogPass(link.linkId, link.pinHash) });
}
