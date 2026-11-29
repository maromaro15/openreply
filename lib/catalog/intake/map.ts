/**
 * What a product sent from the phone becomes on the brand's card. Pure.
 *
 * The bot answers in Arabic, so every id turns into the Arabic label of the
 * old form (a value the shop owner typed passes through as written), whatever
 * language the form was in. The description's fact lines and their order are
 * those of the old form's CSV export. Their words are a shopkeeper's, never a
 * technical term ("متر طولي"): the bot repeats what it reads to the buyer.
 */
import { isWebLink, MAX_STRENGTHS } from "@/lib/catalog/products";
import { sellDetailsAsked, sizeAsked, type IntakeProduct } from "./schema";

/** Arabic label of each option id, as the old form showed them. */
export const LABELS = {
  priceUnit: { piece: "حبة", sqm: "متر مربع", linear_m: "المتر (نقصّو للزبون)", roll: "رولو كامل", carton: "كرطون" },
  /** "السعر: N دج <this>". */
  priceUnitPhrase: {
    piece: "للحبة",
    sqm: "للمتر المربع",
    linear_m: "للمتر (نقصّو للزبون قد ما يحب)",
    roll: "للرولو كامل",
    carton: "للكرطون",
  },
  /** "<this>: 3 متر × 1.2 متر", for a unit that has a size of its own. */
  sizeOf: { piece: "مقاس الحبة", roll: "مقاس الرولو", carton: "مقاس الكرطون" },
  availability: { in_stock: "متوفر", low_stock: "قليل", out_of_stock: "ماكانش", on_order: "بالطلب" },
  material: { pvc: "PVC", spc: "SPC", wpc: "WPC", vinyl: "فينيل", aluminium: "ألومنيوم", wood: "خشب", mdf: "MDF" },
  category: { wall_decor: "ديكور حيط", floor: "أرضية", ceiling: "سقف", accessory: "إكسسوار وتشطيب" },
  dimUnit: { cm: "سم", m: "متر", mm: "مم" },
  look: { marble: "رخامي", wood: "خشبي", stone: "حجري", plain: "سادة", glossy: "لامع", matte: "مطفي", "3d": "3D" },
  sellBy: { piece: "حبة", carton: "كرطون", roll: "رولو كامل", sqm: "متر مربع", linear_m: "المتر (نقصّو للزبون)" },
  place: {
    wall: "حيط",
    floor: "أرضية",
    ceiling: "سقف",
    bathroom: "حمام",
    kitchen: "مطبخ",
    living_room: "صالون",
    bedroom: "غرفة نوم",
    shops: "محلات",
    outdoor: "خارج",
  },
  feature: {
    self_adhesive: "يتلصق وحدو",
    no_dust: "بلا غبرة",
    no_glue: "بلا كولة",
    no_mason: "ما يحتاجش بنّاي",
    anti_humidity: "ضد الرطوبة",
    heat_insulation: "عازل للحرارة",
    sound_insulation: "عازل للصوت",
    easy_clean: "ساهل التنظيف",
    no_peel: "ما يتقشرش",
  },
  install: { glue: "لصق", clips: "كليبس", screws: "براغي", interlock: "تعشيق" },
  warranty: {
    none: "بلا ضمان",
    "6_months": "6 أشهر",
    "1_year": "عام",
    "2_years": "عامين",
    "5_years": "5 سنين",
    "10_years": "10 سنين",
  },
} as const;

const MAX_DESCRIPTION = 4000;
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

/** Known id: its Arabic label. Anything else is what the shop owner typed. */
function label(map: Readonly<Record<string, string>>, id: string): string {
  return Object.hasOwn(map, id) ? map[id] : id;
}

const oneLine = (text: string) => text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

/** At most `max` characters, without cutting a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  let out = "";
  for (const char of chars) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out.trimEnd()}…`;
}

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

/** "3 متر", as typed. */
function dimText(dim: Dim): string {
  return `${dim.value} ${label(LABELS.dimUnit, dim.unit)}`;
}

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

function descriptionFacts(product: IntakeProduct, price: string | null): string[] {
  const lines: string[] = [];
  const unit = product.priceUnit;
  if (price) {
    const phrase = unit ? (Object.hasOwn(LABELS.priceUnitPhrase, unit) ? label(LABELS.priceUnitPhrase, unit) : `/ ${unit}`) : "";
    lines.push(`السعر: ${price} دج${phrase ? ` ${phrase}` : ""}`);
  } else if (unit) {
    lines.push(`السعر على: ${label(LABELS.priceUnit, unit)}`);
  }
  if (product.availability && product.availability !== "in_stock") {
    lines.push(`التوفر: ${LABELS.availability[product.availability]}`);
  }
  if (product.category) lines.push(`الفئة: ${label(LABELS.category, product.category)}`);
  // The form's own rule, held here too: a phone with an older page may still send what is no longer asked.
  const asked = sizeAsked(unit);
  const size = (asked === "width" ? [product.width] : [product.length, product.width]).flatMap((dim) => (dim ? [dimText(dim)] : []));
  const sizeTitle = asked === "width" ? "العرض" : unit && Object.hasOwn(LABELS.sizeOf, unit) ? label(LABELS.sizeOf, unit) : "المقاس";
  if (size.length) lines.push(`${sizeTitle}: ${size.join(" × ")}`);
  if (product.thickness) lines.push(`السمك: ${dimText(product.thickness)}`);
  if (product.material) lines.push(`المادة: ${label(LABELS.material, product.material)}`);
  if (product.look.length) lines.push(`الشكل: ${product.look.map((id) => label(LABELS.look, id)).join(SEP)}`);
  if (sellDetailsAsked(unit)) {
    const sell = product.sellBy ? label(LABELS.sellBy, product.sellBy) : "";
    if (sell) lines.push(`يتباع بـ: ${sell}${product.qtyPerUnit ? ` (${product.qtyPerUnit})` : ""}`);
    else if (product.qtyPerUnit) lines.push(`شحال في الوحدة: ${product.qtyPerUnit}`);
  }
  const wholesale = parsePrice(product.wholesalePrice);
  if (wholesale) lines.push(`سعر الجملة: ${wholesale} دج${product.wholesaleMin ? ` (أقل كمية: ${product.wholesaleMin})` : ""}`);
  else if (product.wholesaleMin) lines.push(`أقل كمية للجملة: ${product.wholesaleMin}`);
  if (product.water === "no") lines.push("ما يقاومش الماء");
  if (product.heat === "no") lines.push("ما يقاومش الحرارة");
  if (product.warranty) lines.push(`الضمان: ${label(LABELS.warranty, product.warranty)}`);
  return lines;
}

function colourLine(colours: IntakeProduct["colours"], singleColour: boolean, shown: number): string | null {
  if (colours.length === 0) return singleColour ? "لون واحد" : null;
  const items = colours.slice(0, shown).map((colour) => [colour.code, colour.name].filter(Boolean).join(" "));
  return `الألوان (${colours.length}): ${items.join(SEP)}${shown < colours.length ? "…" : ""}`;
}

/** Fact lines, then the free text, in 4000 characters: the free text is what gives way. */
function descriptionOf(facts: string[], colours: IntakeProduct["colours"], product: IntakeProduct): string | null {
  let shown = colours.length;
  const lines = () => {
    const colourText = colourLine(colours, product.singleColour, shown);
    return colourText ? [...facts, colourText] : facts;
  };
  // A pathological colour list is cut by whole colours, never mid-line.
  while (lines().join("\n").length > MAX_DESCRIPTION && shown > 1) shown -= 1;
  const out = lines();
  const free = product.description?.replace(/\r\n?/g, "\n").trim() ?? "";
  const text = out.join("\n");
  if (free) {
    const room = MAX_DESCRIPTION - text.length - (text ? 1 : 0);
    if (room > 1) out.push(clip(free, room));
  }
  const joined = out.join("\n");
  return joined ? joined.slice(0, MAX_DESCRIPTION) : null;
}

function strengthsOf(product: IntakeProduct): string[] {
  const resistance: string[] = [];
  if (product.water === "yes") resistance.push("يقاوم الماء");
  else if (product.water === "some") resistance.push("يقاوم الماء شوية");
  if (product.heat === "yes") resistance.push("يقاوم الحرارة");
  else if (product.heat === "some") resistance.push("يقاوم الحرارة شوية");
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

  return {
    name: product.name,
    code: product.code?.trim() || null,
    price,
    available: product.availability !== "out_of_stock",
    landingUrl: landing && isWebLink(landing) ? landing : null,
    description: descriptionOf(descriptionFacts(product, price), product.colours, product),
    howToUse: product.install.length ? `التركيب: ${product.install.map((id) => label(LABELS.install, id)).join(SEP)}` : null,
    strengths: strengthsOf(product),
    comparisons: product.comparison?.trim() || null,
    suitableFor: suitable.length ? suitable.join("\n").slice(0, 2000) : null,
    category: product.category ? label(LABELS.category, product.category).slice(0, 80) : null,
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
