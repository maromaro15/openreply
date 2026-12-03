import { INTAKE_LIMITS, type FormLimits, type IntakeProductInput } from "../schema";
import { safeHex } from "./colour";
import { serverPhotoId } from "./ids";
import { blobIdsOf } from "./state";
import type { Dim, PhoneProduct } from "./types";

const clip = (s: string, max: number) => s.trim().slice(0, max);
const opt = (s: string, max: number) => clip(s, max) || undefined;
/** Arabic-Indic and Persian digits and the Arabic decimal mark to the ones the server reads; the rest stays as typed. */
export function normDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".");
}
const num = (s: string, max: number) => opt(normDigits(s), max);
const dimOf = (d: Dim) => (d.value.trim() ? { value: clip(normDigits(d.value), 12), unit: d.unit } : undefined);
const uniq = (a: (string | undefined)[]): string[] => [...new Set(a.filter((x): x is string => !!x))];
const list = (a: string[], max: number, each = 60) => a.map((x) => clip(x, each)).filter(Boolean).slice(0, max);
const YSN = ["yes", "some", "no"] as const;
const AVL = ["in_stock", "low_stock", "out_of_stock", "on_order"] as const;

export type SubmitBody = { sendId: string; locale: "ar" | "fr"; products: IntakeProductInput[] };

/** Blob ids the product needs on the server (photos, colour photos, swatches), no repeats. */
export const neededBlobs = (p: PhoneProduct): string[] => {
  // A colour with photos is shown by its first photo on the server: its swatch crop is not sent (the hex still is).
  const swatches = new Set(p.colours.filter((c) => c.photos.length > 0 && c.swatch).map((c) => c.swatch));
  return [...new Set(blobIdsOf(p))].filter((id) => !swatches.has(id) || p.photos.includes(id));
};

/** Blob ids of the product with no server id yet. */
export const blobsToUpload = (p: PhoneProduct, uploaded: Record<string, string>): string[] =>
  neededBlobs(p).filter((id) => !serverPhotoId(id, uploaded));

/**
 * The product as the server wants it. Every blob must already have a server id
 * (`uploaded`); returns null when one is missing. Text is trimmed and cut to
 * the schema's lengths so a long note never fails the whole send. `limits`:
 * the link's, or the dashboard's own (PANEL_LIMITS).
 */
export function buildProductPayload(p: PhoneProduct, uploaded: Record<string, string>, limits: FormLimits = INTAKE_LIMITS): IntakeProductInput | null {
  if (blobsToUpload(p, uploaded).length) return null;
  const ref = (id: string) => serverPhotoId(id, uploaded);
  const usedCodes = new Set<string>();
  // A colour with neither a code nor a name says nothing: left out. A name alone serves as its code.
  const named = p.colours.filter((c) => c.code.trim() || c.name.trim());
  const colours = named.slice(0, limits.coloursPerProduct).map((c) => {
    const base = clip(c.code, 40) || clip(c.name, 40);
    let code = base;
    for (let n = 2; usedCodes.has(code.toLowerCase()); n++) code = `${base.slice(0, 36)}-${n}`;
    usedCodes.add(code.toLowerCase());
    return {
      code,
      name: opt(c.name, 80),
      hex: c.hex ? safeHex(c.hex) : undefined,
      swatch: c.swatch && c.photos.length === 0 ? ref(c.swatch) : undefined,
      photos: uniq(c.photos.map(ref)).slice(0, limits.photosPerColour),
    };
  });
  return {
    clientId: p.id,
    name: clip(p.name, 200),
    photos: uniq(p.photos.map(ref)).slice(0, limits.photosPerProduct),
    price: num(p.price, 20),
    priceUnit: opt(p.priceUnit, 60),
    length: dimOf(p.length),
    width: dimOf(p.width),
    availability: (AVL as readonly string[]).includes(p.availability) ? (p.availability as (typeof AVL)[number]) : undefined,
    material: opt(p.material, 60),
    category: opt(p.category, limits.category),
    singleColour: p.singleColour && colours.length === 0,
    colours,
    look: list(p.look, 12),
    thickness: dimOf(p.thickness),
    sellBy: opt(p.sellBy, 60),
    qtyPerUnit: opt(p.qtyPerUnit, 120),
    wholesalePrice: num(p.wholesalePrice, 20),
    wholesaleMin: opt(p.wholesaleMin, 120),
    places: list(p.places, 15),
    water: (YSN as readonly string[]).includes(p.water) ? (p.water as (typeof YSN)[number]) : undefined,
    heat: (YSN as readonly string[]).includes(p.heat) ? (p.heat as (typeof YSN)[number]) : undefined,
    features: list(p.features, 20, limits.feature),
    install: list(p.install, 10),
    warranty: opt(p.warranty, 60),
    description: opt(p.description, limits.description),
    forWhom: opt(p.forWhom, limits.forWhom),
    comparison: opt(p.comparison, limits.comparison),
    faq: p.faq
      .filter((q) => q.question.trim())
      .slice(0, limits.faqPerProduct)
      .map((q) => ({ question: clip(q.question, 300), answer: opt(q.answer, 1000) })),
    landingUrl: opt(p.landingUrl, limits.landingUrl),
    privateNote: opt(p.privateNote, 1000),
  };
}

export function buildSubmitBody(
  products: PhoneProduct[],
  uploaded: Record<string, string>,
  sendId: string,
  locale: "ar" | "fr",
): SubmitBody | null {
  const built = products.slice(0, INTAKE_LIMITS.productsPerSend).map((p) => buildProductPayload(p, uploaded));
  if (!built.length || built.some((b) => !b)) return null;
  return { sendId, locale, products: built as IntakeProductInput[] };
}
