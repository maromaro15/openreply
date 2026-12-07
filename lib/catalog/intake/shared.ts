/**
 * The shared list behind a brand's catalog link: the same cards for every
 * phone that opens the link and knows the code. A card is kept as the form
 * holds it (JSON); a product nobody saved a card for is read into the form's
 * fields from its own (`cardFromProduct`, which the dashboard's form uses too).
 *
 * Nothing here makes or changes a product: a card only becomes a draft for
 * review when it is sent (submit.ts), and an approved product is never
 * touched or deleted from the link. Every query is scoped to the link's brand,
 * and the list holds products and nothing else of the brand.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { blankProduct, blobIdsOf, readProduct } from "./client/state";
import type { CardData, CardGroup, Dim, DimUnit, PhoneProduct, SharedCard } from "./client/types";
import { cardDescription, FACT_COLUMNS, hasFacts, idOf, LABELS, noFacts, parsePrice, pickFacts, planFacts } from "@/lib/catalog/facts";
import { readFeatures, readHowToUse, readSuitable } from "./map";
import { DIM_UNITS, INTAKE_LIMITS, photoRefSchema, type FormLimits } from "./schema";

/** Cards a brand can hold: far above any real catalog, far below what would hurt. */
export const MAX_CARDS = 1000;
/** A card as JSON: the longest texts of the form together stay well under it. */
export const MAX_CARD_CHARS = 64_000;

const CLIENT_ID = /^[a-z0-9]{6,16}$/;
const refPrefix = (linkId: string) => `catalog:${linkId}:`;

/** The card id of a product the link did not make: always the same for that product, and it says nothing about it. */
export function cardIdOfProduct(productId: string): string {
  return `x${createHash("sha256").update(productId).digest("hex").slice(0, 15)}`;
}

const isPhotoRef = (id: string) => photoRefSchema.safeParse(id).success;

/** The card out of what a phone sent: wrong types dropped, phone-only marks gone, only server photo ids kept. Null when it is no card. */
export function cleanCard(raw: unknown, clientId: string): CardData | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const read = readProduct({ ...raw, id: clientId }, 0);
  if (!read) return null;
  const { ac: _ac, sent: _sent, failed: _failed, sync: _sync, ...card } = read;
  void [_ac, _sent, _failed, _sync];
  return {
    ...card,
    photos: card.photos.filter(isPhotoRef),
    colours: card.colours.map((colour) => ({
      ...colour,
      swatch: isPhotoRef(colour.swatch) ? colour.swatch : "",
      photos: colour.photos.filter(isPhotoRef),
    })),
  };
}

const photoIdsOf = (card: CardData) => [...new Set(blobIdsOf(card as PhoneProduct))];

export type ProductRow = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

/** What `cardFromProduct` reads of a product. */
export const productSelect = {
  id: true,
  status: true,
  name: true,
  price: true,
  available: true,
  category: true,
  landingUrl: true,
  description: true,
  ...FACT_COLUMNS,
  howToUse: true,
  strengths: true,
  comparisons: true,
  suitableFor: true,
  objections: true,
  sourceRef: true,
  mainImageId: true,
  // Never the bytes.
  images: { select: { id: true, publicId: true, variantId: true, isSwatch: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  variants: {
    select: { id: true, code: true, name: true, hex: true, imageId: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  },
} satisfies Prisma.ProductSelect;

export const shortId = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 8);

const dimOf = (value: string | null, unit: string | null, fallback: DimUnit): Dim => ({
  value: value ?? "",
  unit: (DIM_UNITS as readonly string[]).includes(unit ?? "") ? (unit as DimUnit) : fallback,
});

/**
 * A product as the form holds it: every field the form has is filled from the
 * card (lib/catalog/intake/map.ts read backwards), so saving it again without
 * a change writes the same card. `limits`: the link's, or the dashboard's.
 * What a field of the form cannot hold is not in `data`: `current` is the
 * card's text as it reads today, and `left` is what the dashboard keeps beside
 * the form (a price that is not a number, how-to-use text written by hand).
 */
export function cardFromProduct(
  clientId: string,
  product: ProductRow,
  limits: FormLimits = INTAKE_LIMITS
): { data: CardData; current: string; left: { price: string; howToUse: string } } {
  const { ac: _ac, ...blank } = blankProduct(clientId, 0);
  void _ac;
  // A picture chosen as a colour's own (the old editor's way) is that colour's, unless it is the main one.
  const colourImages = new Set(product.variants.flatMap((variant) => (variant.imageId ? [variant.imageId] : [])));
  // A swatch is the colour's chip, never a photo.
  const pictures = product.images.filter((image) => !image.isSwatch);
  const own = pictures.filter((image) => image.variantId === null);
  const main = own.find((image) => image.id === product.mainImageId);
  const photos = [...(main ? [main] : []), ...own.filter((image) => image !== main && !colourImages.has(image.id))];

  // A card that was not moved yet still holds its facts as description lines: read them (lib/catalog/facts.ts).
  const source = { ...product, colours: product.variants };
  const plan = hasFacts(product) ? null : planFacts(source, { reword: true });
  const read = plan?.action === "fill" ? plan : null;
  const facts = plan ? (read?.facts ?? noFacts()) : pickFacts(product);
  const free = (read ? read.free : product.description) ?? "";
  const category = (read ? read.category : product.category) ?? "";

  const text = product.price?.trim() ?? "";
  const price = parsePrice(text) ?? "";
  const suitable = readSuitable(product.suitableFor);
  const howToUse = readHowToUse(product.howToUse);
  const objections = Array.isArray(product.objections) ? product.objections : [];
  const fits = (value: string, max: number) => (value.length <= max ? value : "");
  const data: CardData = {
    ...blank,
    name: product.name,
    price,
    priceUnit: facts.priceUnit ?? "",
    length: dimOf(facts.lengthValue, facts.lengthUnit, "m"),
    width: dimOf(facts.widthValue, facts.widthUnit, "m"),
    photos: photos.slice(0, limits.photosPerProduct).map((image) => image.publicId),
    // The `available` column is what the bot goes by: it wins over an older answer of the form.
    availability: !product.available ? "out_of_stock" : facts.availability && facts.availability !== "out_of_stock" ? facts.availability : "in_stock",
    material: facts.material ?? "",
    category: fits(idOf(LABELS.category, category), limits.category),
    singleColour: facts.singleColour,
    colours: product.variants.slice(0, limits.coloursPerProduct).map((variant) => ({
      id: shortId(variant.id),
      code: variant.code,
      name: variant.name ?? "",
      hex: /^#[0-9a-f]{6}$/i.test(variant.hex ?? "") ? (variant.hex as string) : "",
      swatch: product.images.findLast((image) => image.isSwatch && image.variantId === variant.id)?.publicId ?? "",
      photos: [...pictures.filter((image) => image.id === variant.imageId), ...pictures.filter((image) => image.variantId === variant.id && image.id !== variant.imageId)]
        .slice(0, limits.photosPerColour)
        .map((image) => image.publicId),
    })),
    look: facts.look,
    thickness: dimOf(facts.thicknessValue, facts.thicknessUnit, "mm"),
    sellBy: facts.sellBy ?? "",
    qtyPerUnit: facts.qtyPerUnit ?? "",
    wholesalePrice: facts.wholesalePrice ?? "",
    wholesaleMin: facts.wholesaleMin ?? "",
    places: suitable.ids,
    water: facts.water ?? "",
    heat: facts.heat ?? "",
    features: readFeatures(product.strengths, facts).filter((feature) => feature.length <= limits.feature),
    install: howToUse.ids,
    warranty: facts.warranty ?? "",
    description: fits(free, limits.description),
    forWhom: fits(suitable.rest, limits.forWhom),
    comparison: fits(product.comparisons ?? "", limits.comparison),
    faq: objections.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const { question, answer } = item as Record<string, unknown>;
      return typeof question === "string" && typeof answer === "string" ? [{ question, answer }] : [];
    }),
    landingUrl: fits(product.landingUrl ?? "", limits.landingUrl),
  };
  const current = [
    text && !price ? `السعر: ${text}` : "",
    cardDescription(source, { wholesale: true }) ?? "",
    product.strengths.length ? `المزايا: ${product.strengths.join("، ")}` : "",
    product.howToUse ?? "",
    product.comparisons ?? "",
    product.suitableFor ?? "",
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
  return { data, current, left: { price: price ? "" : text, howToUse: howToUse.rest } };
}

/**
 * Every card of the brand's shared list: the saved cards, and one read from
 * the product for each live product (or draft sent through this link) that has
 * none yet. A product the brand archived is not on the list.
 */
export async function listShared(link: { linkId: string; workspaceId: string }): Promise<SharedCard[]> {
  const { workspaceId } = link;
  const prefix = refPrefix(link.linkId);
  const [cards, products] = await Promise.all([
    prisma.catalogCard.findMany({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: MAX_CARDS }),
    prisma.product.findMany({
      where: {
        workspaceId,
        OR: [{ status: "ACTIVE" }, { status: "DRAFT", source: "CATALOG_LINK", sourceRef: { startsWith: prefix } }],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: MAX_CARDS,
      select: productSelect,
    }),
  ]);

  const cardOfProduct = new Map(cards.flatMap((card) => (card.productId ? [[card.productId, card.clientId] as const] : [])));
  const live = new Map<string, ProductRow>();
  const waiting = new Map<string, ProductRow>();
  for (const product of products) {
    const own = product.sourceRef?.startsWith(prefix) ? product.sourceRef.slice(prefix.length) : null;
    const clientId = own && CLIENT_ID.test(own) ? own : (cardOfProduct.get(product.id) ?? cardIdOfProduct(product.id));
    (product.status === "DRAFT" ? waiting : live).set(clientId, product);
  }
  // A live product is the brand's whatever waits on it: its edit under review is said beside it.
  const groupOf = (clientId: string): CardGroup => (live.has(clientId) ? "approved" : waiting.has(clientId) ? "waiting" : "draft");
  const pendingOf = (clientId: string) => (live.has(clientId) && waiting.has(clientId) ? { pending: true } : {});

  const list: SharedCard[] = [];
  const saved = new Set<string>();
  for (const card of cards) {
    const data = cleanCard(card.data, card.clientId);
    if (!data) continue;
    saved.add(card.clientId);
    const group = groupOf(card.clientId);
    const product = card.productId ? live.get(card.clientId) : undefined;
    list.push({
      clientId: card.clientId,
      version: card.version,
      // Its product is gone (the reviewer refused it): it is a draft to send again.
      sentVersion: group === "draft" ? null : card.sentVersion,
      group,
      ...pendingOf(card.clientId),
      data,
      ...(product ? { current: cardFromProduct(card.clientId, product).current } : {}),
    });
  }
  for (const [clientId, product] of [...waiting, ...live]) {
    if (saved.has(clientId)) continue;
    saved.add(clientId);
    const { data, current } = cardFromProduct(clientId, product);
    list.push({ clientId, version: 0, sentVersion: null, group: groupOf(clientId), ...pendingOf(clientId), data, current });
  }
  return list;
}

export type SaveOutcome =
  | { ok: true; version: number }
  | { ok: false; error: "conflict"; version: number; data: CardData }
  | { ok: false; error: "invalid" | "too_large" | "brand_full" };

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/**
 * Saves a card. `base` is the version the phone built its card on: when the
 * card has moved since, nothing is written and the answer is the card as it is
 * now, for the phone to merge with. A card nobody holds yet is made, whatever
 * `base` says (a deleted draft someone was still editing comes back).
 * `sent` is only read then: the phone says it already sent this very card.
 */
export async function saveCard(
  link: { workspaceId: string },
  clientId: string,
  input: { base: number; data: unknown; sent?: boolean }
): Promise<SaveOutcome> {
  const { workspaceId } = link;
  if (!CLIENT_ID.test(clientId)) return { ok: false, error: "invalid" };
  const data = cleanCard(input.data, clientId);
  if (!data) return { ok: false, error: "invalid" };
  if (JSON.stringify(data).length > MAX_CARD_CHARS) return { ok: false, error: "too_large" };
  const where = { workspaceId_clientId: { workspaceId, clientId } };
  const conflict = async (): Promise<SaveOutcome> => {
    const now = await prisma.catalogCard.findUnique({ where, select: { version: true, data: true } });
    const held = now ? cleanCard(now.data, clientId) : null;
    // Deleted between the two reads: the next save makes it again.
    return now && held ? { ok: false, error: "conflict", version: now.version, data: held } : { ok: false, error: "invalid" };
  };

  const existing = await prisma.catalogCard.findUnique({ where, select: { id: true, version: true, data: true } });
  if (!existing) {
    if ((await prisma.catalogCard.count({ where: { workspaceId } })) >= MAX_CARDS) return { ok: false, error: "brand_full" };
    // ponytail: every product id of the brand is read to find the one this id stands for; an index column when a brand has tens of thousands.
    const productId = /^x[0-9a-f]{15}$/.test(clientId)
      ? ((await prisma.product.findMany({ where: { workspaceId, status: { not: "DRAFT" } }, select: { id: true } })).find(
          (product) => cardIdOfProduct(product.id) === clientId
        )?.id ?? null)
      : null;
    try {
      await prisma.catalogCard.create({
        data: { workspaceId, clientId, data, version: 1, productId, sentVersion: input.sent ? 1 : null, photoIds: photoIdsOf(data) },
      });
      return { ok: true, version: 1 };
    } catch (error) {
      if (isUniqueViolation(error)) return conflict();
      throw error;
    }
  }
  if (input.base !== existing.version) return conflict();
  if (JSON.stringify(cleanCard(existing.data, clientId)) === JSON.stringify(data)) return { ok: true, version: existing.version };
  const updated = await prisma.catalogCard.updateMany({
    where: { id: existing.id, workspaceId, version: existing.version },
    data: { data, version: { increment: 1 }, photoIds: photoIdsOf(data) },
  });
  return updated.count === 1 ? { ok: true, version: existing.version + 1 } : conflict();
}

/**
 * Deletes a card that is the link's to delete: one that was never sent, or one
 * whose product is gone. A card that waits for review or belongs to a product
 * of the brand stays ("sent"); the product itself is never touched from here.
 */
export async function deleteCard(
  link: { linkId: string; workspaceId: string },
  clientId: string
): Promise<{ ok: true } | { ok: false; error: "sent" }> {
  const { workspaceId } = link;
  const card = await prisma.catalogCard.findUnique({
    where: { workspaceId_clientId: { workspaceId, clientId } },
    select: { id: true, sentVersion: true, productId: true },
  });
  if (!card) return { ok: true };
  if (card.sentVersion !== null) {
    const tied = await prisma.product.count({
      where: {
        workspaceId,
        OR: [{ sourceRef: `${refPrefix(link.linkId)}${clientId}` }, ...(card.productId ? [{ id: card.productId }] : [])],
      },
    });
    if (tied > 0) return { ok: false, error: "sent" };
  }
  await prisma.catalogCard.deleteMany({ where: { id: card.id, workspaceId } });
  return { ok: true };
}

/** After a send: each card that went through holds "sent at this version" (the one the phone sent, never a later one). */
export async function markCardsSent(workspaceId: string, clientIds: string[], versions: unknown): Promise<void> {
  const given = typeof versions === "object" && versions !== null ? (versions as Record<string, unknown>) : {};
  for (const clientId of clientIds) {
    const version = given[clientId];
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) continue;
    await prisma.catalogCard.updateMany({
      where: { workspaceId, clientId, version: { gte: version } },
      data: { sentVersion: version },
    });
  }
}

/** The approved product each of these cards edits, for the cards of products the link did not make. */
export async function productsOfCards(workspaceId: string, clientIds: string[]): Promise<Map<string, string>> {
  if (clientIds.length === 0) return new Map();
  const cards = await prisma.catalogCard.findMany({
    where: { workspaceId, clientId: { in: clientIds }, productId: { not: null } },
    select: { clientId: true, productId: true },
  });
  return new Map(cards.map((card) => [card.clientId, card.productId as string]));
}
