/**
 * What a product sent from the phone becomes on the brand's card. Pure.
 *
 * The description's fact lines, their Arabic words and their order live in
 * lib/catalog/facts.ts, which also reads them back.
 */
import { clip, describe, factLines, label, LABELS, RESISTANCE, type ProductFacts } from "@/lib/catalog/facts";
import { isWebLink, MAX_STRENGTHS } from "@/lib/catalog/products";
import { sizeAsked, type IntakeProduct } from "./schema";

export { LABELS };

/** Under the column's 3000 once the code-clash line is added. */
const MAX_NOTE = 2200;
const MAX_QUESTIONS_LINE = 1500;
const SEP = "، ";

/** What the brand's template offers for the old form's 12th column; the card never changes the template. */
export type MapContext = {
  /** The key of a TEXT attribute whose label contains "الطول", if the brand has one. */
  lengthAttributeKey?: string | null;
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
  description: string | null;
  howToUse: string | null;
  strengths: string[];
  comparisons: string | null;
  suitableFor: string | null;
  /** The form's category, as the description's "الفئة:" line words it. */
  category: string | null;
  objections: { question: string; answer: string }[];
  attributes: Record<string, string>;
  colours: MappedColour[];
  /** Public photo ids in order; the first is the main picture. */
  photos: string[];
  /** The reviewer's note, without the code-clash line (submit adds it with draftNote). Never given to the bot. */
  noteSentence: string;
};

const oneLine = (text: string) => text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

function asciiDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
}

/**
 * The price as a plain number in text, or null. Digits may be Arabic-Indic or
 * Persian; "٫" is the decimal point; "٬" and spaces separate thousands. A lone
 * "," or "." with exactly three digits after it is a thousands separator
 * ("1,200"), with both kinds the last one is the decimal point ("1.200,50"),
 * otherwise it is the decimal point ("3,5"). Not positive: no price.
 */
export function parsePrice(value: string | null | undefined): string | null {
  if (!value) return null;
  let text = asciiDigits(value).replace(/\u066b/g, ".").replace(/[\u066c\s\u00a0\u2009\u202f]/g, "");
  text = text.replace(/[^\d.,]/g, "");
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const [decimal, thousands] = lastDot > lastComma ? [".", ","] : [",", "."];
    text = text.split(thousands).join("").replace(decimal, ".");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const mark = lastDot >= 0 ? "." : ",";
    const parts = text.split(mark);
    const grouped = parts.length > 2 || parts[parts.length - 1].length === 3;
    text = grouped ? parts.join("") : text.replace(mark, ".");
  }
  const number = Number.parseFloat(text);
  return Number.isFinite(number) && number > 0 ? String(number) : null;
}

type Dim = { value: string; unit: string };

const CM_PER_UNIT: Record<string, number> = { cm: 1, mm: 0.1, m: 100 };

/** The old `cmOf`: centimetres, or null for a value or unit it cannot read. */
function cmOf(dim: Dim): number | null {
  const factor = CM_PER_UNIT[dim.unit];
  const number = Number.parseFloat(asciiDigits(dim.value).replace(",", "."));
  if (factor === undefined || !Number.isFinite(number) || number <= 0) return null;
  return Math.round(number * factor * 100) / 100;
}

/** The old `dimsCm`: "300-cm x 106-cm", or null when neither side can be read. */
export function dimsCm(length: Dim | undefined, width: Dim | undefined): string | null {
  const parts = [length, width].flatMap((dim) => {
    const cm = dim ? cmOf(dim) : null;
    return cm === null ? [] : [`${cm}-cm`];
  });
  return parts.length ? parts.join(" x ") : null;
}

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
    availability: product.availability ?? null,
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
  const suitable = [place.length ? `يتحط في: ${place.join(SEP)}` : "", product.forWhom?.trim() ?? ""].filter(Boolean);
  const length = dimsCm(sizeAsked(product.priceUnit) === "width" ? undefined : product.length, product.width);
  const landing = product.landingUrl?.trim() ?? "";
  const category = product.category ? label(LABELS.category, product.category) : null;

  return {
    name: product.name,
    code: product.code?.trim() || null,
    price,
    available: product.availability !== "out_of_stock",
    landingUrl: landing && isWebLink(landing) ? landing : null,
    description: describe(factLines(factsOf(product), price, category), product.colours, product.singleColour, product.description),
    howToUse: product.install.length ? `التركيب: ${product.install.map((id) => label(LABELS.install, id)).join(SEP)}` : null,
    strengths: strengthsOf(product),
    comparisons: product.comparison?.trim() || null,
    suitableFor: suitable.length ? suitable.join("\n").slice(0, 2000) : null,
    category: category?.slice(0, 80) ?? null,
    objections: product.faq.flatMap((pair) =>
      pair.answer?.trim() ? [{ question: pair.question, answer: pair.answer.trim() }] : []
    ),
    attributes: context.lengthAttributeKey && length ? { [context.lengthAttributeKey]: length } : {},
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
