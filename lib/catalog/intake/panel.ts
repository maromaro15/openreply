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
import { normalizeCode } from "@/lib/catalog/codes";
import { adoptImages, syncBotImages } from "@/lib/catalog/media";
import { prisma } from "@/lib/db/client";
import { mapIntakeProduct } from "./map";
import { PANEL_LIMITS, panelProductSchema } from "./schema";
import { cardFromProduct, cardIdOfProduct, productSelect, shortId } from "./shared";
import { colourImageRows, placeImages, swatchRowsOf, usedPhotoIds } from "./submit";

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
  // A saved product that is not a draft keeps its pictures in the media section: the form shows none and changes none.
  const mediaOwned = !!before && before.status !== "DRAFT";
  if (mediaOwned) await keepRenamedColours(workspaceId, before, product.colours);
  const held = mediaOwned ? await prisma.productVariant.findMany({ where: { workspaceId, productId: productId! }, select: { codeKey: true, imageId: true } }) : [];
  const colourRows = mediaOwned ? product.colours.map(() => []) : await colourImageRows(workspaceId, product, imageOf, []);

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
      imageId: mediaOwned ? (held.find((row) => row.codeKey === normalizeCode(colour.code))?.imageId ?? null) : (colourRows[index][0] ?? null),
    })),
    related: save.related,
    mainImageId: mediaOwned ? before.mainImageId : product.photos.length ? imageOf(product.photos[0]) : null,
  });
  if (!input.success) return { ok: false, error: "invalid", detail: input.error.issues[0]?.message ?? "Invalid product" };

  const saved = productId ? await updateProduct(workspaceId, productId, input.data) : await createProduct(workspaceId, input.data);
  if (!saved.ok) return saved;
  if (mediaOwned) await placeColourExtras(workspaceId, saved.product.id, product, mapped.colours, imageOf);
  else {
    await placeImages({
      workspaceId,
      productId: saved.product.id,
      photoRows: product.photos.map((id) => imageOf(id)!),
      colours: mapped.colours,
      colourRows,
      swatchRows: swatchRowsOf(product, imageOf, colourRows),
      // A picture the form could not show (a card with more than it holds) is not the form's to delete.
      shown: before ? shownRows(before) : [],
    });
  }
  if (saved.product.status !== "DRAFT") {
    await adoptImages(workspaceId, saved.product.id);
    await syncBotImages(workspaceId, saved.product.id);
  }
  return saved;
}

type Before = NonNullable<Awaited<ReturnType<typeof readRow>>>;

/**
 * A colour whose code changed in the form is the same colour: its row takes
 * the new code before the save, so its media and its picture stay with it
 * (the save matches colours by code, and would make a new one).
 */
async function keepRenamedColours(workspaceId: string, before: Before, colours: PanelSave["form"]["colours"]) {
  const keys = new Set(before.variants.map((variant) => normalizeCode(variant.code)));
  for (const colour of colours) {
    const row = colour.id ? before.variants.find((variant) => shortId(variant.id) === colour.id) : undefined;
    const codeKey = normalizeCode(colour.code);
    if (!row || !codeKey || normalizeCode(row.code) === codeKey || keys.has(codeKey)) continue;
    await prisma.productVariant.updateMany({ where: { id: row.id, workspaceId, productId: before.id }, data: { code: colour.code, codeKey } });
    keys.delete(normalizeCode(row.code));
    keys.add(codeKey);
  }
}

/**
 * What the form still says about a colour of a product whose pictures are in
 * the media section: its hex, its swatch (the chip, never a photo), and the
 * full photo the colour was picked from when the colour has no photo yet (it
 * becomes its photo 01 through adoptImages).
 */
async function placeColourExtras(
  workspaceId: string,
  productId: string,
  product: PanelSave["form"],
  colours: ReturnType<typeof mapIntakeProduct>["colours"],
  imageOf: (publicId: string) => string | null
) {
  const rows = await prisma.productVariant.findMany({
    where: { workspaceId, productId },
    select: { id: true, codeKey: true, media: { where: { kind: "PHOTO" }, select: { id: true }, take: 1 } },
  });
  for (const [index, colour] of colours.entries()) {
    const own = rows.find((row) => row.codeKey === normalizeCode(colour.code));
    if (!own) continue;
    await prisma.productVariant.updateMany({ where: { id: own.id, productId, workspaceId }, data: { hex: colour.hex } });
    const form = product.colours[index];
    const swatch = form?.swatch ? imageOf(form.swatch) : null;
    if (swatch) {
      // Only a new one (loose): the colour's older swatches go.
      const moved = await prisma.productImage.updateMany({ where: { id: swatch, workspaceId, productId: null }, data: { productId, variantId: own.id, isSwatch: true } });
      if (moved.count) {
        await prisma.productImage.deleteMany({ where: { workspaceId, productId, variantId: own.id, isSwatch: true, media: { is: null }, NOT: { id: swatch } } });
        // A colour with no photo shows its swatch to the bot until it gets one.
        await prisma.productVariant.updateMany({ where: { id: own.id, OR: [{ imageId: null }, { image: { isSwatch: true } }] }, data: { imageId: swatch } });
      }
    }
    const first = form?.photos[0] ? imageOf(form.photos[0]) : null;
    if (first && !own.media.length) {
      await prisma.productImage.updateMany({ where: { id: first, workspaceId, productId: null }, data: { productId, variantId: own.id } });
    }
  }
}

/** The image rows the form showed for this product. */
function shownRows(row: NonNullable<Awaited<ReturnType<typeof readRow>>>): string[] {
  const shown = new Set(blobIdsOf(cardFromProduct("x", row, PANEL_LIMITS).data as PhoneProduct));
  return row.images.filter((image) => shown.has(image.publicId)).map((image) => image.id);
}
