/**
 * What a product sent from the phone becomes on the brand's card. Pure.
 *
 * The description's fact lines, their Arabic words and their order live in
 * lib/catalog/facts.ts, which also reads them back.
 */
import { clip, idOf, label, LABELS, parsePrice, RESISTANCE, type ProductFacts } from "@/lib/catalog/facts";
import { isWebLink, MAX_STRENGTHS } from "@/lib/catalog/products";
import type { IntakeProduct } from "./schema";

export { LABELS, parsePrice };

/** Under the column's 3000 once the code-clash line is added. */
const MAX_NOTE = 2200;
const MAX_QUESTIONS_LINE = 1500;
const SEP = "، ";

export type MapContext = {
  /** The card is already approved and this is a changed version of it. */
  revision?: boolean;
};

export type MappedColour = {
  code: string;
  name: string | null;
  hex: string | null;
  /** Public photo ids, the colour's own. */
  photos: string[];
  /** The swatch crop's public photo id. */
  swatch: string | null;
};

export type MappedProduct = {
  name: string;
  /** What the shop owner typed; null: the server gives one. */
  code: string | null;
  price: string | null;
  available: boolean;
  landingUrl: string | null;
  /** The shop owner's free text. The facts' lines are written from `facts` when the card is read (lib/catalog/facts.ts). */
  description: string | null;
  facts: ProductFacts;
  howToUse: string | null;
  strengths: string[];
  comparisons: string | null;
  suitableFor: string | null;
  /** The form's category, in Arabic: the card's own column. */
  category: string | null;
  objections: { question: string; answer: string }[];
  colours: MappedColour[];
  /** Public photo ids in order; the first is the main picture. */
  photos: string[];
  /** The reviewer's note, without the code-clash line (submit adds it with draftNote). Never given to the bot. */
  noteSentence: string;
};

const oneLine = (text: string) => text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

/** How the chips of "where it goes" and "how it is fitted" are written on the card. */
const PLACES_LINE = "يتحط في: ";
const INSTALL_LINE = "التركيب: ";

/** The form's answers as the card's fact fields (the columns of Product). */
export function factsOf(product: IntakeProduct): ProductFacts {
  return {
    priceUnit: product.priceUnit ?? null,
    lengthValue: product.length?.value ?? null,
    lengthUnit: product.length?.unit ?? null,
    widthValue: product.width?.value ?? null,
    widthUnit: product.width?.unit ?? null,
    thicknessValue: product.thickness?.value ?? null,
    thicknessUnit: product.thickness?.unit ?? null,
    material: product.material ?? null,
    look: product.look,
    sellBy: product.sellBy ?? null,
    qtyPerUnit: product.qtyPerUnit || null,
    wholesalePrice: parsePrice(product.wholesalePrice),
    wholesaleMin: product.wholesaleMin || null,
    // Unanswered is in stock, as `available` reads it: a card the form saved always holds a fact, so its lines are always written.
    availability: product.availability ?? "in_stock",
    water: product.water ?? null,
    heat: product.heat ?? null,
    warranty: product.warranty ?? null,
    singleColour: product.singleColour,
  };
}

function strengthsOf(product: IntakeProduct): string[] {
  const resistance: string[] = [];
  if (product.water === "yes" || product.water === "some") resistance.push(RESISTANCE.water[product.water]);
  if (product.heat === "yes" || product.heat === "some") resistance.push(RESISTANCE.heat[product.heat]);
  // The water and heat strengths are never the ones that give way.
  const features = product.features.slice(0, MAX_STRENGTHS - resistance.length).map((id) => label(LABELS.feature, id));
  return [...features, ...resistance].map((item) => clip(item, 300));
}

function noteOf(product: IntakeProduct, revision: boolean): string {
  const lines = [revision ? "من رابط الكاتالوج: تعديل على منتج مقبول" : "من رابط الكاتالوج"];
  // One line each: a private note must never look like the clash line.
  const priv = oneLine(product.privateNote ?? "");
  if (priv) lines.push(`ملاحظة خاصة: ${priv}`);
  const unanswered = product.faq.filter((pair) => !pair.answer?.trim()).map((pair) => oneLine(pair.question));
  if (unanswered.length) lines.push(clip(`أسئلة بلا جواب: ${unanswered.join(" • ")}`, MAX_QUESTIONS_LINE));
  return lines.join("\n").slice(0, MAX_NOTE);
}

/** `product` is already parsed by `intakeProductSchema` (defaults applied). */
export function mapIntakeProduct(product: IntakeProduct, context: MapContext = {}): MappedProduct {
  const price = parsePrice(product.price);
  const place = product.places.map((id) => label(LABELS.place, id));
  const suitable = [place.length ? `${PLACES_LINE}${place.join(SEP)}` : "", product.forWhom?.trim() ?? ""].filter(Boolean);
  const landing = product.landingUrl?.trim() ?? "";
  const category = product.category ? label(LABELS.category, product.category) : null;

  return {
    name: product.name,
    code: product.code?.trim() || null,
    price,
    available: product.availability !== "out_of_stock",
    landingUrl: landing && isWebLink(landing) ? landing : null,
    description: product.description?.replace(/\r\n?/g, "\n").trim() || null,
    facts: factsOf(product),
    howToUse: product.install.length ? `${INSTALL_LINE}${product.install.map((id) => label(LABELS.install, id)).join(SEP)}` : null,
    strengths: strengthsOf(product),
    comparisons: product.comparison?.trim() || null,
    suitableFor: suitable.length ? suitable.join("\n").slice(0, 2000) : null,
    category: category?.slice(0, 80) ?? null,
    objections: product.faq.flatMap((pair) =>
      pair.answer?.trim() ? [{ question: pair.question, answer: pair.answer.trim() }] : []
    ),
    colours: product.colours.map((colour) => ({
      code: colour.code,
      name: colour.name?.trim() || null,
      hex: colour.hex?.toLowerCase() ?? null,
      photos: colour.photos,
      swatch: colour.swatch ?? null,
    })),
    photos: product.photos,
    noteSentence: noteOf(product, context.revision === true),
  };
}

// ─── The way back: a card opened in the form ────────────────────────────────

/**
 * The chips a first line of `mapIntakeProduct` was written from, and the text
 * under it. A text that does not start with such a line (typed by hand, or too
 * long to be choices) is all "rest".
 */
function chipsOf(text: string | null, prefix: string, labels: Readonly<Record<string, string>>, max: number): { ids: string[]; rest: string } {
  const [first, ...others] = (text ?? "").split("\n");
  const items = first.startsWith(prefix) ? first.slice(prefix.length).split(SEP).map((item) => item.trim()) : [];
  const chips = items.length > 0 && items.length <= max && items.every((item) => item.length > 0 && item.length <= 60);
  return chips ? { ids: items.map((item) => idOf(labels, item)), rest: others.join("\n").trim() } : { ids: [], rest: (text ?? "").trim() };
}

/** "Where it goes" and "who it is for", out of the card's `suitableFor`. */
export const readSuitable = (text: string | null) => chipsOf(text, PLACES_LINE, LABELS.place, 15);

/** "How it is fitted", out of the card's `howToUse`; `rest` is what a person wrote under it. */
export const readHowToUse = (text: string | null) => chipsOf(text, INSTALL_LINE, LABELS.install, 10);

/** The form's features out of the card's strengths: the water and heat ones are the answers to their own questions. */
export function readFeatures(strengths: string[], facts: Pick<ProductFacts, "water" | "heat">): string[] {
  const rest = [...strengths];
  for (const [answer, words] of [[facts.heat, RESISTANCE.heat], [facts.water, RESISTANCE.water]] as const) {
    const at = answer === "yes" || answer === "some" ? rest.lastIndexOf(words[answer]) : -1;
    if (at >= 0) rest.splice(at, 1);
  }
  return rest.map((item) => idOf(LABELS.feature, item));
}
