import type { NextRequest } from "next/server";
import { intakeError, intakeJson, openSharedList } from "@/lib/catalog/intake/public";
import { deleteCard, saveCard } from "@/lib/catalog/intake/shared";
import { readCappedBody } from "@/lib/limits/capped-body";

type RouteProps = { params: Promise<{ token: string; clientId: string }> };

export const dynamic = "force-dynamic";

/** A card is text only (its photos are ids): far under this. */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * Saves one card of the shared list: `{ base, data, sent? }`, `base` being the
 * version the phone built on (0 for a card the server never held). When
 * someone saved it since, nothing is written and the 409 carries the card as
 * it is now. Saving a card changes no product: only a send makes a draft.
 */
export async function PUT(request: NextRequest, { params }: RouteProps) {
  const { token, clientId } = await params;
  const link = await openSharedList(request, token, "cards");
  if (link instanceof Response) return link;

  let raw: Uint8Array | null;
  try {
    raw = await readCappedBody(request, MAX_BODY_BYTES);
  } catch {
    return intakeError("invalid", { issues: [{ path: "", message: "The request was cut off." }] });
  }
  if (!raw) return intakeError("too_large");
  let body: { base?: unknown; data?: unknown; sent?: unknown } | null;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    body = null;
  }
  const base = body?.base;
  if (!body || typeof base !== "number" || !Number.isInteger(base) || base < 0) {
    return intakeError("invalid", { issues: [{ path: "base", message: "Send { base, data }." }] });
  }

  const outcome = await saveCard(link, clientId, { base, data: body.data, sent: body.sent === true });
  if (outcome.ok) return intakeJson({ ok: true, version: outcome.version });
  if (outcome.error === "conflict") return intakeError("conflict", { version: outcome.version, data: outcome.data });
  return outcome.error === "invalid"
    ? intakeError("invalid", { issues: [{ path: "data", message: "This is not a card of the form." }] })
    : intakeError(outcome.error);
}

/** Deletes a draft that was never sent. A card that was sent, or a product of the brand, is not the link's to delete. */
export async function DELETE(request: NextRequest, { params }: RouteProps) {
  const { token, clientId } = await params;
  const link = await openSharedList(request, token, "cards");
  if (link instanceof Response) return link;
  const outcome = await deleteCard(link, clientId);
  return outcome.ok ? intakeJson({ ok: true }) : intakeError("sent");
}
