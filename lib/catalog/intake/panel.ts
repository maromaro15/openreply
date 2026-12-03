/**
 * The catalog link's form opened from the dashboard: one product, read into
 * the form's fields and saved straight to its card. No draft, no review and no
 * link: the person is a member of the brand.
 *
 * The form's own fields go through the same mapping as a send from a phone
 * (./map), so a card says the same whichever side wrote it. What the form has
 * no field for comes beside it (`PanelSave`): the status, the code, the
 * brand's attributes, the alternatives, a colour's own price, and how-to-use
 * text written by hand. Anything else the card holds is left as it is.
 */
import { z } from "zod";
import { blobIdsOf } from "./client/state";
import type { CardData, PhoneProduct } from "./client/types";
import { MAX_CODE_LENGTH } from "@/lib/catalog/codes";
import { parsePrice } from "@/lib/catalog/facts";
import {
  createProduct,
  MAX_RELATED,
  MAX_VARIANTS,
  PRODUCT_STATUSES,
  productInputSchema,
  updateProduct,
  type ProductResult,
} from "@/lib/catalog/products";
import { prisma } from "@/lib/db/client";
import { mapIntakeProduct } from "./map";
import { PANEL_LIMITS, panelProductSchema } from "./schema";
import { cardFromProduct, cardIdOfProduct, productSelect } from "./shared";
import { colourImageRows, placeImages, usedPhotoIds } from "./submit";

/** What the form shows for a product, and what the dashboard keeps beside it. */
export type PanelForm = { card: CardData; left: { price: string; howToUse: string } };

async function readRow(workspaceId: string, productId: string) {
  return prisma.product.findFirst({ where: { id: productId, workspaceId }, select: productSelect });
}

export async function panelForm(workspaceId: string, productId: string): Promise<PanelForm | null> {
  const row = await readRow(workspaceId, productId);
  if (!row) return null;
  const { data, left } = cardFromProduct(cardIdOfProduct(productId), row, PANEL_LIMITS);
  return { card: data, left };
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((value) => value || null);

export const panelSaveSchema = z.object({
  /** The product as the form holds it (`buildProductPayload` with PANEL_LIMITS). */
  form: panelProductSchema,
  status: z.enum(PRODUCT_STATUSES),
  code: optionalText(MAX_CODE_LENGTH),
  /** Written by hand, under the form's own "how it is fitted" line. */
  howToUse: optionalText(4000),
  attributes: z.record(z.string(), z.unknown()).default({}),
  related: z
    .array(z.object({ productId: z.string().trim().min(1).max(100), note: optionalText(100) }))
    .max(MAX_RELATED)
    .default([]),
  /** One per colour of `form`, in its order: what the form does not ask about a colour. */
  colours: z
    .array(z.object({ price: optionalText(100), available: z.boolean().default(true) }))
    .max(MAX_VARIANTS)
    .default([]),
});

export type PanelSave = z.infer<typeof panelSaveSchema>;

export type PanelResult = ProductResult | { ok: false; error: "invalid"; detail: string };

/** Saves the form as the product itself (`productId` null: a new one). `save` comes from panelSaveSchema. */
export async function savePanel(workspaceId: string, productId: string | null, save: PanelSave): Promise<PanelResult> {
  const product = save.form;
  const before = productId ? await readRow(workspaceId, productId) : null;
  if (productId && !before) return { ok: false, error: "not_found" };
  const mapped = mapIntakeProduct(product);
  if (product.landingUrl && !mapped.landingUrl) return { ok: false, error: "invalid", detail: "Use an http or https link." };
  if (product.faq.some((pair) => !pair.answer?.trim())) return { ok: false, error: "invalid", detail: "Write both the worry and its answer." };

  // Only the brand's own pictures, loose or already this product's.
  const publicIds = usedPhotoIds(product);
  const rows = await prisma.productImage.findMany({
    where: { workspaceId, publicId: { in: publicIds }, OR: [{ productId: null }, ...(productId ? [{ productId }] : [])] },
    select: { id: true, publicId: true },
  });
  const rowOf = new Map(rows.map((row) => [row.publicId, row.id]));
  const unknown = publicIds.find((id) => !rowOf.has(id));
  if (unknown) return { ok: false, error: "unknown_image", detail: unknown };
  const imageOf = (publicId: string) => rowOf.get(publicId) ?? null;
  const colourRows = await colourImageRows(workspaceId, product, imageOf, []);

  const input = productInputSchema.safeParse({
    name: mapped.name,
    code: save.code,
    // A price written in words ("on request") stays until a number replaces it.
    price: mapped.price ?? (before?.price && !parsePrice(before.price) ? before.price : null),
    available: mapped.available,
    status: save.status,
    landingUrl: mapped.landingUrl,
    description: mapped.description,
    facts: mapped.facts,
    howToUse: [mapped.howToUse, save.howToUse].filter(Boolean).join("\n") || null,
    attributes: save.attributes,
    strengths: mapped.strengths,
    comparisons: mapped.comparisons,
    suitableFor: mapped.suitableFor,
    category: mapped.category,
    objections: mapped.objections,
    variants: mapped.colours.map((colour, index) => ({
      code: colour.code,
      name: colour.name,
      available: save.colours[index]?.available ?? true,
      price: save.colours[index]?.price ?? null,
      imageId: colourRows[index][0] ?? null,
    })),
    related: save.related,
    mainImageId: product.photos.length ? imageOf(product.photos[0]) : null,
  });
  if (!input.success) return { ok: false, error: "invalid", detail: input.error.issues[0]?.message ?? "Invalid product" };

  const saved = productId ? await updateProduct(workspaceId, productId, input.data) : await createProduct(workspaceId, input.data);
  if (!saved.ok) return saved;
  await placeImages({
    workspaceId,
    productId: saved.product.id,
    photoRows: product.photos.map((id) => imageOf(id)!),
    colours: mapped.colours,
    colourRows,
    // A picture the form could not show (a card with more than it holds) is not the form's to delete.
    shown: before ? shownRows(before) : [],
  });
  return saved;
}

/** The image rows the form showed for this product. */
function shownRows(row: NonNullable<Awaited<ReturnType<typeof readRow>>>): string[] {
  const shown = new Set(blobIdsOf(cardFromProduct("x", row, PANEL_LIMITS).data as PhoneProduct));
  return row.images.filter((image) => shown.has(image.publicId)).map((image) => image.id);
}
