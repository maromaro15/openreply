/**
 * The model's `measure` (the buyer's sizes for one catalog product, as they
 * wrote them) turned into what the buyer gets: the calculator's sentence or
 * its question, both written by the code, or a question for the shop owner
 * when the card cannot say (docs/plan-calculator.md). Pure.
 */
import { quote, type CalcCard, type Measure, type Quote } from "@/lib/catalog/calc";
import { normalizeCode } from "@/lib/catalog/codes";
import { label, LABELS } from "@/lib/catalog/facts";

/** The JSON shape the model fills, when the calculator is on. */
export const MEASURE_SCHEMA = {
  type: "OBJECT",
  description:
    "only when the customer asks how much they need, or what it costs, for their own sizes or for a number of units of ONE catalog product; otherwise every field empty",
  properties: {
    product: {
      type: "STRING",
      description: "the exact catalog name of that product; empty when none",
    },
    count: {
      type: "STRING",
      description: "how many units, pieces or lengths the customer said, as written; else empty",
    },
    length: {
      type: "STRING",
      description: "the first size the customer gave, or the length they want: digits and unit exactly as written; else empty",
    },
    width: {
      type: "STRING",
      description: "the second size the customer gave: digits and unit exactly as written; else empty",
    },
    area: {
      type: "STRING",
      description: "the area in square metres, when the customer gave only that, as written; else empty",
    },
  },
  required: ["product", "count", "length", "width", "area"],
} as const;

export const MEASURE_SECTION = `## QUANTITIES AND TOTALS
The system computes how many units a customer needs and the total; you never do.
- When the customer gives the sizes of their wall, floor or room, a length, an area or a number of units of ONE catalog product and wants to know how many they need or what it costs, fill measure: the product's exact catalog name, and each number exactly as the customer wrote it (digits, comma or point, and the unit if they wrote one). Never convert or compute. Set handoff to false and category to NONE, and leave reply empty, unless the customer also asked something else you can answer: then answer only that in reply. The system writes the quantity and the total before it, and asks whether it suits them when your reply is empty.
- When the customer already said they want to order, write in reply, without any number, only the next order detail to ask: the system then does not ask whether it suits them.
- Sizes without the product: ask which product. A total without sizes: ask for the length and the width.
- Never write a quantity, an area or a total yourself.
- Large quantities for resale stay WHOLESALE_ORDER.`;

/** A catalog product as the calculator needs it. */
export type MeasureProduct = {
  id: string;
  name: string;
  code: string | null;
  calc?: CalcCard;
};

export type Measured =
  /** The calculator's sentence or question, before what the model could answer of the rest. */
  | { kind: "reply"; text: string; productId: string; quote: Quote }
  /** The card cannot say: the shop owner is asked about this product. */
  | { kind: "owner"; productId: string; productName: string; why: string }
  /** The name fits several products that do not compute the same: which one, first. */
  | { kind: "choose"; productIds: string[] };

/** The model's `measure`, read leniently: null when it named no product. */
export function readMeasure(output: unknown): (Measure & { product: string }) | null {
  const raw = output && typeof output === "object" && !Array.isArray(output) ? (output as Record<string, unknown>).measure : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fields = raw as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 60) : "");
  const measure = {
    product: text(fields.product),
    count: text(fields.count),
    length: text(fields.length),
    width: text(fields.width),
    area: text(fields.area),
  };
  return measure.product && (measure.count || measure.length || measure.width || measure.area) ? measure : null;
}

const fold = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
/** The model wrote this product's catalog name or its code. */
export const namesProduct = (product: MeasureProduct, name: string) =>
  fold(product.name) === fold(name) || (product.code !== null && normalizeCode(product.code) === normalizeCode(name));
const sameCard = (a?: CalcCard, b?: CalcCard) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What the buyer gets for the model's `measure`, or null when there is none.
 * `heard` is the conversation's texts, the newest last; `preferred` the
 * products the model was shown in full, looked at first for the name.
 */
export function measureAnswer(
  output: unknown,
  {
    products,
    preferred = [],
    heard,
    french,
  }: {
    products: MeasureProduct[];
    preferred?: string[];
    heard: string[];
    french: boolean;
  }
): Measured | null {
  const measure = readMeasure(output);
  if (!measure) return null;
  const named = (product: MeasureProduct) => namesProduct(product, measure.product);
  const shown = products.filter((product) => preferred.includes(product.id) && named(product));
  const matches = shown.length ? shown : products.filter(named);
  if (matches.length === 0) return null;
  // The same card twice (a copy with and without a code) computes the same: either one.
  if (matches.some((product) => !sameCard(product.calc, matches[0].calc)))
    return { kind: "choose", productIds: matches.map((product) => product.id) };
  const product = matches[0];
  if (!product.calc) return null;
  const result = quote(product.calc, measure, heard, french);
  if (result.kind === "owner")
    return {
      kind: "owner",
      productId: product.id,
      productName: product.name,
      why: result.why,
    };
  return {
    kind: "reply",
    text: result.text,
    productId: product.id,
    quote: result,
  };
}

const FR_UNITS: Record<string, string> = { cm: "cm", m: "m", mm: "mm" };

/** "70 سم × 70 سم، 650 دج للحبة": a model's size and price from its own card. */
export function sizeAndPrice(card: CalcCard | undefined, french: boolean): string {
  if (!card) return "";
  const dim = (value: string | null, unit: string | null) =>
    value && unit ? `${value} ${french ? (FR_UNITS[unit] ?? unit) : label(LABELS.dimUnit, unit)}` : null;
  const width = dim(card.widthValue, card.widthUnit);
  const length = card.priceUnit === "linear_m" ? null : dim(card.lengthValue, card.lengthUnit);
  const size = length && width ? `${length} × ${width}` : width ? `${french ? "largeur" : "عرض"} ${width}` : "";
  const unit = card.priceUnit;
  const phrase = !unit ? "" : Object.hasOwn(LABELS.priceUnitPhrase, unit) ? label(LABELS.priceUnitPhrase, unit) : `/ ${unit}`;
  const price = card.price ? (french ? `${card.price} DA` : `${card.price} دج${phrase ? ` ${phrase}` : ""}`) : "";
  return [size, price].filter(Boolean).join(french ? ", " : "، ");
}

/**
 * The fixed question before any price or total, when several models fit:
 * each with its size and price, from its own card (decision 10).
 */
export function chooseText(products: MeasureProduct[], { french, post }: { french: boolean; post: boolean }): string {
  const items = products.map((product) => {
    const details = sizeAndPrice(product.calc, french);
    const name = product.name.replace(/\s+/g, " ").trim();
    return details ? `${name} (${details})` : name;
  });
  const count = products.length;
  if (french) return `Nous avons ${count} modèles ${post ? "dans cette publication" : "sous ce nom"} : ${items.join(" ; ")}. Lequel voulez-vous ?`;
  const models = count <= 10 ? "موديلات" : "موديل";
  return `عندنا ${count === 2 ? "زوج" : count} ${models} ${post ? "في هذا المنشور" : "بهذا الاسم"}: ${items.join("، و")}. أنهي تحب؟`;
}

/** After the quantity and the total: whether it suits the buyer, before any order detail. */
export const suitsQuestion = (french: boolean) => (french ? "Ça vous convient ?" : "يناسبك؟");

/** The bot's own which-model question about a post, as chooseText writes it: counted before a person is called. */
export const isPostChoice = (text: string) => /(في هذا المنشور|dans cette publication) ?:/.test(text);
