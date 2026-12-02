/**
 * The catalog as the bot gets it: a brand's active products and attribute
 * template, loaded once per answer, shaped for lib/catalog/prompt.ts, and
 * the conversation's "focus" (the products it is about) kept up to date.
 */
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { activeSavedAnswers, answersFor, brandAnswers, productCategory } from "@/lib/questions/saved";
import { cardDescription } from "./facts";
import type { CatalogAttribute, CatalogProduct } from "./prompt";

/** More than a brand can hold (MAX_PRODUCTS): the index has its own size cap. */
const MAX_LOADED = 2000;
/** The products a conversation remembers being about. */
export const MAX_FOCUS_PRODUCTS = 5;

function attributeValues(value: Prisma.JsonValue): Record<string, string | number | boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const values: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") values[key] = item;
  }
  return values;
}

function objectionList(value: Prisma.JsonValue): { question: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const { question, answer } = item as Record<string, unknown>;
    return typeof question === "string" && typeof answer === "string" ? [{ question, answer }] : [];
  });
}

/**
 * The wholesale price is the team's to give: its fields are never handed to
 * the bot (`cardDescription` below). This is the net under that, for a card
 * whose lines are still in its description, or typed there by hand: the bot
 * can neither quote the price nor pass the guard with it.
 */
export function withoutWholesale(description: string | null): string | null {
  if (!description) return description;
  const kept = description.split("\n").filter((line) => !/^\s*(?:سعر الجملة|أقل كمية للجملة)\s*:/.test(line));
  return kept.join("\n").trim() || null;
}

export async function loadCatalogForBot(workspaceId: string): Promise<{
  attributes: CatalogAttribute[];
  products: CatalogProduct[];
  /** The owner's saved answers about the shop itself, as questions of the knowledge base. */
  savedFaq: ReturnType<typeof brandAnswers>;
}> {
  const [attributes, products, saved] = await Promise.all([
    prisma.productAttribute.findMany({
      where: { workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { key: true, label: true, type: true, unit: true },
    }),
    prisma.product.findMany({
      // Drafts are not approved yet and archived products are gone: the
      // bot knows neither.
      where: { workspaceId, status: "ACTIVE" },
      // A very large index is cut at its end: what can be sold now comes first.
      orderBy: [{ available: "desc" }, { name: "asc" }, { id: "asc" }],
      take: MAX_LOADED,
      include: {
        variants: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
        related: { include: { related: { select: { id: true, name: true, status: true } } } },
      },
    }),
    activeSavedAnswers(workspaceId),
  ]);

  return {
    attributes,
    savedFaq: brandAnswers(saved),
    products: products.map((product) => ({
      id: product.id,
      name: product.name,
      // A product from the catalog link carries an internal code (ND-01…) no buyer has ever seen: buyers know the colours' codes.
      code: product.source === "CATALOG_LINK" ? null : product.code,
      price: product.price,
      available: product.available,
      landingUrl: product.landingUrl,
      category: productCategory(product),
      // The facts' lines are written from their fields, as the catalog link used to write them into the description.
      description: withoutWholesale(cardDescription({ ...product, colours: product.variants }, { wholesale: false })),
      howToUse: product.howToUse,
      attributes: attributeValues(product.attributes),
      strengths: product.strengths,
      comparisons: product.comparisons,
      suitableFor: product.suitableFor,
      // The owner's answers from Telegram, kept for this product or its category, read like the card's own.
      objections: [...objectionList(product.objections), ...answersFor(saved, product)],
      variants: product.variants.map((variant) => ({
        code: variant.code,
        name: variant.name,
        available: variant.available,
        price: variant.price,
      })),
      related: product.related
        .filter((relation) => relation.related.status === "ACTIVE")
        .map((relation) => ({ id: relation.related.id, name: relation.related.name, note: relation.note })),
      calc: {
        price: product.price,
        priceUnit: product.priceUnit,
        lengthValue: product.lengthValue,
        lengthUnit: product.lengthUnit,
        widthValue: product.widthValue,
        widthUnit: product.widthUnit,
        sellBy: product.sellBy,
        qtyPerUnit: product.qtyPerUnit,
        colourPrices: product.variants.some((variant) => variant.price && variant.price !== product.price),
      },
    })),
  };
}

/** The newest first, without repeats, MAX_FOCUS_PRODUCTS at most. */
export function mergeFocus(newest: string[], previous: string[]): string[] {
  return [...new Set([...newest, ...previous])].slice(0, MAX_FOCUS_PRODUCTS);
}

/** Remember what the conversation is about, for the next answers. */
export async function rememberFocus(conversationId: string, newest: string[], previous: string[]): Promise<string[]> {
  const focus = mergeFocus(newest, previous);
  if (focus.join() !== previous.join()) {
    await prisma.facebookConversation.update({ where: { id: conversationId }, data: { focusProductIds: focus } });
  }
  return focus;
}
