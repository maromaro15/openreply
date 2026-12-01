import { sizeAsked } from "../schema";
import { blobIdsOf, needsSending } from "./state";
import type { PhoneProduct } from "./types";

/** The essentials the completeness ring counts (advisory, as in the old form); the size ones follow the price unit. */
export const ESSENTIALS = [
  "name",
  "photos",
  "price",
  "priceUnit",
  "length",
  "width",
  "availability",
  "material",
  "colours",
  "category",
] as const;
export type Essential = (typeof ESSENTIALS)[number];

export function hasEssential(p: PhoneProduct, key: Essential): boolean {
  switch (key) {
    case "photos":
      return p.photos.length > 0;
    case "colours":
      return p.singleColour || p.colours.some((c) => c.code.trim() || c.name.trim());
    case "length":
    case "width":
      return p[key].value.trim() !== "";
    default:
      return p[key].trim() !== "";
  }
}

/** The essentials asked of this product: by the metre no length, by the square metre no size at all. */
export function essentialsOf(p: Pick<PhoneProduct, "priceUnit">): Essential[] {
  const asked = sizeAsked(p.priceUnit);
  const skipped: Essential[] = asked === "optional" ? ["length", "width"] : asked === "width" ? ["length"] : [];
  return ESSENTIALS.filter((k) => !skipped.includes(k));
}

export function missingEssentials(p: PhoneProduct): Essential[] {
  return essentialsOf(p).filter((k) => !hasEssential(p, k));
}

export function completeness(p: PhoneProduct): number {
  const all = essentialsOf(p).length;
  return Math.round(((all - missingEssentials(p).length) / all) * 100);
}

/** A question the shop owner has not answered yet. */
export const openQuestions = (p: PhoneProduct): number => p.faq.filter((q) => q.question.trim() && !q.answer.trim()).length;

export type HeldReason = "name" | "photo" | "both" | "lost";

/** Required to send: a name and at least one photo. null means ready. */
export function heldReason(p: PhoneProduct, missing?: ReadonlySet<string>): HeldReason | null {
  const noName = !p.name.trim();
  const noPhoto = p.photos.length === 0;
  if (noName && noPhoto) return "both";
  if (noName) return "name";
  if (noPhoto) return "photo";
  // A photo that is gone from the phone has to be replaced before the product can go.
  return missing?.size && blobIdsOf(p).some((id) => missing.has(id)) ? "lost" : null;
}

/** Product photos plus every colour's photos (swatches are not counted). */
export const photoCount = (p: PhoneProduct): number => p.photos.length + p.colours.reduce((n, c) => n + c.photos.length, 0);

export function splitReady(items: PhoneProduct[], missing?: ReadonlySet<string>) {
  const ready: PhoneProduct[] = [];
  const held: { product: PhoneProduct; reason: HeldReason }[] = [];
  for (const p of items) {
    const reason = heldReason(p, missing);
    if (reason) held.push({ product: p, reason });
    else ready.push(p);
  }
  return { ready, held };
}

/** What a send takes: ready, changed since the last send, and one of the chosen ones when some are chosen. */
export function toSend(items: PhoneProduct[], missing?: ReadonlySet<string>, only?: ReadonlySet<string>): PhoneProduct[] {
  return splitReady(items, missing).ready.filter((p) => needsSending(p) && (!only?.size || only.has(p.id)));
}

/** How many held-back products there are for each reason, for the line on the send card. */
export function heldCounts(held: { reason: HeldReason }[]): Record<HeldReason, number> {
  const c: Record<HeldReason, number> = { name: 0, photo: 0, both: 0, lost: 0 };
  for (const h of held) c[h.reason]++;
  return c;
}
