/**
 * What the two public routes share: the JSON refusals (always `no-store`, and
 * never any data about the brand or its products), and the gate in front of
 * both. An unknown, a turned-off and a malformed link get the same answer.
 */
import { NextResponse } from "next/server";
import { getRequestIp } from "@/lib/tracking/server";
import { resolveCatalogLink } from "./links";
import { takeIntakeQuota, takeUnknownTokenQuota, type IntakeLimit } from "./limits";
import type { IntakeErrorCode } from "./schema";

const STATUS = {
  link_off: 404,
  invalid: 400,
  too_large: 413,
  not_an_image: 415,
  unreadable_image: 422,
  missing_images: 409,
  brand_full: 409,
  rate_limited: 429,
  busy: 503,
} as const satisfies Record<IntakeErrorCode, number>;

/** `{ error, ...extra }` with the status of that error. */
export function intakeError(
  error: IntakeErrorCode,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) {
  return NextResponse.json({ error, ...extra }, { status: STATUS[error], headers: { "Cache-Control": "no-store", ...headers } });
}

export function intakeJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refusal(limit: Exclude<IntakeLimit, { ok: true }>) {
  return limit.error === "busy"
    ? intakeError("busy", {}, { "Retry-After": "5" })
    : intakeError("rate_limited", {}, { "Retry-After": String(limit.retryAfter) });
}

export type PublicLink = NonNullable<Awaited<ReturnType<typeof resolveCatalogLink>>>;

/** The link the request names, with its rate limit taken, or the response to send instead. */
export async function openPublicLink(
  request: Request,
  token: string,
  route: "images" | "submit"
): Promise<PublicLink | Response> {
  const ip = getRequestIp(request);
  const link = await resolveCatalogLink(token);
  if (!link) {
    const limit = await takeUnknownTokenQuota(ip);
    return limit.ok ? intakeError("link_off") : refusal(limit);
  }
  const limit = await takeIntakeQuota(route, link.linkId, ip);
  return limit.ok ? link : refusal(limit);
}
