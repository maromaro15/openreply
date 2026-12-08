/**
 * A product's facts as fields, and the description lines the catalog link has
 * always written for them. One place for both directions: `factLines` writes
 * the lines from the fields, `readFacts` reads them back, and `planFacts` says
 * whether a card's description gives its fields without losing a character.
 * Pure: no database.
 *
 * The bot answers in Arabic, so every id turns into the Arabic label of the
 * old form (a value the shop owner typed passes through as written), whatever
 * language the form was in. The lines and their order are those of the old
 * form's CSV export. Their words are a shopkeeper's, never a technical term
 * ("متر طولي"): the bot repeats what it reads to the buyer.
 */
import { sellDetailsAsked, sizeAsked } from "@/lib/catalog/intake/schema";

/** Arabic label of each option id, as the old form showed them. */
export const LABELS = {
  priceUnit: { piece: "حبة", sheet: "فاية", sqm: "متر مربع", linear_m: "المتر (نقصّو للزبون)", roll: "رولو كامل", carton: "كرطون" },
  /** "السعر: N دج <this>". */
  priceUnitPhrase: {
    piece: "للحبة",
    sheet: "للفاية",
    sqm: "للمتر المربع",
    linear_m: "للمتر (نقصّو للزبون قد ما يحب)",
    roll: "للرولو كامل",
    carton: "للكرطون",
  },
  /** "<this>: 3 متر × 1.2 متر", for a unit that has a size of its own. */
  sizeOf: { piece: "مقاس الحبة", sheet: "مقاس الفاية", roll: "مقاس الرولو", carton: "مقاس الكرطون" },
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

/** How "stands water" and "stands heat" are worded: "no" is a description line, the others are strengths. */
export const RESISTANCE = {
  water: { yes: "يقاوم الماء", some: "يقاوم الماء شوية", no: "ما يقاومش الماء" },
  heat: { yes: "يقاوم الحرارة", some: "يقاوم الحرارة شوية", no: "ما يقاومش الحرارة" },
} as const;

/**
 * The fact columns of Product, as the form sends them: a known id ("pvc",
 * "linear_m") or what the shop owner typed. A size is the number as typed and
 * its unit id.
 */
export type ProductFacts = {
  priceUnit: string | null;
  lengthValue: string | null;
  lengthUnit: string | null;
  widthValue: string | null;
  widthUnit: string | null;
  thicknessValue: string | null;
  thicknessUnit: string | null;
  material: string | null;
  look: string[];
  sellBy: string | null;
  qtyPerUnit: string | null;
  /** A plain number, like the price. Never given to the bot. */
  wholesalePrice: string | null;
  wholesaleMin: string | null;
  availability: string | null;
  water: string | null;
  heat: string | null;
  warranty: string | null;
  singleColour: boolean;
};

/** A card that says nothing. */
export const noFacts = (): ProductFacts => ({
  priceUnit: null,
  lengthValue: null,
  lengthUnit: null,
  widthValue: null,
  widthUnit: null,
  thicknessValue: null,
  thicknessUnit: null,
  material: null,
  look: [],
  sellBy: null,
  qtyPerUnit: null,
  wholesalePrice: null,
  wholesaleMin: null,
  availability: null,
  water: null,
  heat: null,
  warranty: null,
  singleColour: false,
});

/** The fact columns, for a Prisma `select`. */
export const FACT_COLUMNS = {
  priceUnit: true,
  lengthValue: true,
  lengthUnit: true,
  widthValue: true,
  widthUnit: true,
  thicknessValue: true,
  thicknessUnit: true,
  material: true,
  look: true,
  sellBy: true,
  qtyPerUnit: true,
  wholesalePrice: true,
  wholesaleMin: true,
  availability: true,
  water: true,
  heat: true,
  warranty: true,
  singleColour: true,
} satisfies Record<keyof ProductFacts, true>;

const FACT_KEYS = Object.keys(FACT_COLUMNS) as (keyof ProductFacts)[];

/** The fact fields of a row that holds more than them. */
export function pickFacts(row: ProductFacts): ProductFacts {
  return Object.fromEntries(FACT_KEYS.map((key) => [key, row[key]])) as ProductFacts;
}

/** Whether the card holds any fact: one made by hand in the dashboard holds none. */
export function hasFacts(facts: ProductFacts): boolean {
  return FACT_KEYS.some((key) => (Array.isArray(facts[key]) ? facts[key].length > 0 : Boolean(facts[key])));
}

const MAX_DESCRIPTION = 4000;
const SEP = "، ";
/** A price as the link saves it: `String(number)`. */
const PLAIN_NUMBER = String.raw`\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const PLAIN_PRICE = new RegExp(`^${PLAIN_NUMBER}$`);

type Labels = Readonly<Record<string, string>>;

/** Known id: its Arabic label. Anything else is what the shop owner typed. */
export function label(map: Labels, id: string): string {
  return Object.hasOwn(map, id) ? map[id] : id;
}

/** The other way: a label gives its id, anything else is what the shop owner typed. */
export function idOf(map: Labels, text: string): string {
  return Object.keys(map).find((id) => map[id] === text) ?? text;
}

/** At most `max` characters, without cutting a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  let out = "";
  for (const char of chars) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out.trimEnd()}…`;
}

export function asciiDigits(text: string): string {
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

/** "3 متر", as typed; nothing without both the number and the unit. */
function dimText(value: string | null, unit: string | null): string[] {
  return value && unit ? [`${value} ${label(LABELS.dimUnit, unit)}`] : [];
}

/**
 * The description lines of the facts, in the old form's order. The price and
 * the category have columns of their own: they are given, not part of `facts`.
 */
export function factLines(facts: ProductFacts, price: string | null, category: string | null): string[] {
  const lines: string[] = [];
  const unit = facts.priceUnit;
  if (price) {
    const phrase = unit ? (Object.hasOwn(LABELS.priceUnitPhrase, unit) ? label(LABELS.priceUnitPhrase, unit) : `/ ${unit}`) : "";
    lines.push(`السعر: ${price} دج${phrase ? ` ${phrase}` : ""}`);
  } else if (unit) {
    lines.push(`السعر على: ${label(LABELS.priceUnit, unit)}`);
  }
  if (facts.availability && facts.availability !== "in_stock") lines.push(`التوفر: ${label(LABELS.availability, facts.availability)}`);
  if (category) lines.push(`الفئة: ${category}`);
  // The form's own rule, held here too: a phone with an older page may still send what is no longer asked.
  const asked = sizeAsked(unit);
  const size = [...(asked === "width" ? [] : dimText(facts.lengthValue, facts.lengthUnit)), ...dimText(facts.widthValue, facts.widthUnit)];
  const sizeTitle = asked === "width" ? "العرض" : unit && Object.hasOwn(LABELS.sizeOf, unit) ? label(LABELS.sizeOf, unit) : "المقاس";
  if (size.length) lines.push(`${sizeTitle}: ${size.join(" × ")}`);
  lines.push(...dimText(facts.thicknessValue, facts.thicknessUnit).map((text) => `السمك: ${text}`));
  if (facts.material) lines.push(`المادة: ${label(LABELS.material, facts.material)}`);
  if (facts.look.length) lines.push(`الشكل: ${facts.look.map((id) => label(LABELS.look, id)).join(SEP)}`);
  if (sellDetailsAsked(unit)) {
    const sell = facts.sellBy ? label(LABELS.sellBy, facts.sellBy) : "";
    if (sell) lines.push(`يتباع بـ: ${sell}${facts.qtyPerUnit ? ` (${facts.qtyPerUnit})` : ""}`);
    else if (facts.qtyPerUnit) lines.push(`شحال في الوحدة: ${facts.qtyPerUnit}`);
  } else if (unit === "carton" && facts.qtyPerUnit) {
    // What the calculator divides by: the square metres or pieces in a carton.
    lines.push(`شحال في الوحدة: ${facts.qtyPerUnit}`);
  }
  if (facts.wholesalePrice) lines.push(`سعر الجملة: ${facts.wholesalePrice} دج${facts.wholesaleMin ? ` (أقل كمية: ${facts.wholesaleMin})` : ""}`);
  else if (facts.wholesaleMin) lines.push(`أقل كمية للجملة: ${facts.wholesaleMin}`);
  if (facts.water === "no") lines.push(RESISTANCE.water.no);
  if (facts.heat === "no") lines.push(RESISTANCE.heat.no);
  if (facts.warranty) lines.push(`الضمان: ${label(LABELS.warranty, facts.warranty)}`);
  return lines;
}

/** A colour as its line names it. */
export type FactColour = { code: string; name?: string | null };

function colourLine(colours: FactColour[], singleColour: boolean, shown: number): string | null {
  if (colours.length === 0) return singleColour ? "لون واحد" : null;
  const items = colours.slice(0, shown).map((colour) => [colour.code, colour.name].filter(Boolean).join(" "));
  return `الألوان (${colours.length}): ${items.join(SEP)}${shown < colours.length ? "…" : ""}`;
}

/** Fact lines, the colours' line, then the free text, in 4000 characters: the free text is what gives way. */
export function describe(facts: string[], colours: FactColour[], singleColour: boolean, freeText: string | null | undefined): string | null {
  let shown = colours.length;
  const lines = () => {
    const colourText = colourLine(colours, singleColour, shown);
    return colourText ? [...facts, colourText] : facts;
  };
  // A pathological colour list is cut by whole colours, never mid-line.
  while (lines().join("\n").length > MAX_DESCRIPTION && shown > 1) shown -= 1;
  const out = lines();
  const free = freeText?.replace(/\r\n?/g, "\n").trim() ?? "";
  const text = out.join("\n");
  if (free) {
    const room = MAX_DESCRIPTION - text.length - (text ? 1 : 0);
    if (room > 1) out.push(clip(free, room));
  }
  const joined = out.join("\n");
  return joined ? joined.slice(0, MAX_DESCRIPTION) : null;
}

/** What a card's description is written from. A Product row with its colours fits. */
export type FactsCard = ProductFacts & {
  price: string | null;
  category: string | null;
  /** The shop owner's free text. */
  description: string | null;
  colours: FactColour[];
};

/**
 * The description as the bot and the team read it: the facts' lines, the
 * colours' line, then the free text. A card that holds no fact (one made by
 * hand in the dashboard, or one whose lines are still in its description) has
 * no lines: its description is its text. `wholesale: false` is the bot's
 * reading, which never holds the wholesale price.
 */
export function cardDescription(card: FactsCard, { wholesale }: { wholesale: boolean }): string | null {
  if (!hasFacts(card)) return card.description;
  return describe(cardLines(card, { wholesale }), card.colours, card.singleColour, card.description);
}

/** The fact lines of a card as it stands; none for a card that holds no fact. */
export function cardLines(card: Omit<FactsCard, "description" | "colours">, { wholesale }: { wholesale: boolean }): string[] {
  if (!hasFacts(card)) return [];
  const facts = wholesale ? card : { ...card, wholesalePrice: null, wholesaleMin: null };
  // A price typed by hand in the dashboard ("4 500 دج") is said as its number.
  const price = card.price && PLAIN_PRICE.test(card.price) ? card.price : parsePrice(card.price);
  return factLines(facts, price, card.category);
}

/** What a description's leading lines say. */
export type FactsRead = {
  facts: ProductFacts;
  /** The number of the "السعر:" line. */
  price: string | null;
  /** The words of the "الفئة:" line. */
  category: string | null;
  /** The colours' line, as written. Its colours are the card's own list, not a field. */
  colours: string | null;
  /** How many leading lines were read. */
  known: number;
  /** Everything after them: the free text. */
  free: string;
};

/** The first day's wording (2026-11-29, before "plain unit words"): still read, never written. */
const OLD_UNIT_PHRASE: Labels = { linear_m: "للمتر الطولي", roll: "للرولو" };
const OLD_UNIT: Labels = { linear_m: "متر طولي", roll: "رولو" };

/** A unit's id from today's label or the first day's; anything else is what the shop owner typed. */
function unitOf(map: Labels, old: Labels, text: string): string {
  const id = idOf(map, text);
  return id === text ? idOf(old, text) : id;
}

const PRICE_LINE = new RegExp(`^السعر: (${PLAIN_NUMBER}) دج(?: (.+))?$`);
const WHOLESALE_LINE = new RegExp(`^سعر الجملة: (${PLAIN_NUMBER}) دج(?: \\(أقل كمية: (.+)\\))?$`);
const SIZE_LINE = new RegExp(`^(العرض|المقاس|${Object.values(LABELS.sizeOf).join("|")}): (.+)$`);
const DIM = new RegExp(`^(.+) (${Object.values(LABELS.dimUnit).join("|")})$`);
const COLOURS_LINE = /^الألوان \(\d+\): ./;
const ONE_COLOUR = "لون واحد";

function readDim(text: string): [value: string, unit: string] | null {
  const match = DIM.exec(text);
  return match ? [match[1], idOf(LABELS.dimUnit, match[2])] : null;
}

/** "<title>: <rest>": the rest, or null for another line. */
function after(title: string, line: string): string | null {
  return line.startsWith(`${title}: `) && line.length > title.length + 2 ? line.slice(title.length + 2) : null;
}

/** Where the bracket that the text's last ")" closes was opened, or -1. */
function bracketStart(text: string): number {
  let depth = 0;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    if (text[index] === ")") depth += 1;
    else if (text[index] === "(" && --depth === 0) return index;
  }
  return -1;
}

const given = (text: string | null, take: (text: string) => void) => text !== null && (take(text), true);

/**
 * One reader per kind of line, in the order `factLines` writes them. Each
 * fills `read` and says true only for a line it understands whole.
 */
const READERS: ((line: string, read: FactsRead) => boolean)[] = [
  (line, read) => {
    if (given(after("السعر على", line), (text) => (read.facts.priceUnit = unitOf(LABELS.priceUnit, OLD_UNIT, text)))) return true;
    const priced = PRICE_LINE.exec(line);
    if (!priced) return false;
    const phrase = priced[2];
    let unit: string | null = null;
    if (phrase) {
      const id = unitOf(LABELS.priceUnitPhrase, OLD_UNIT_PHRASE, phrase);
      if (id !== phrase) unit = id;
      else if (phrase.startsWith("/ ") && phrase.length > 2) unit = phrase.slice(2);
      else return false;
    }
    read.price = priced[1];
    read.facts.priceUnit = unit;
    return true;
  },
  (line, read) => given(after("التوفر", line), (text) => (read.facts.availability = idOf(LABELS.availability, text))),
  (line, read) => given(after("الفئة", line), (text) => (read.category = text)),
  (line, read) => {
    const match = SIZE_LINE.exec(line);
    const dims = match ? match[2].split(" × ").map(readDim) : [];
    const [first, second] = dims;
    if (!match || !first || dims.length > 2 || (dims.length === 2 && !second)) return false;
    if (match[1] === "العرض") {
      if (second) return false;
      [read.facts.widthValue, read.facts.widthUnit] = first;
      return true;
    }
    // One number under a two-sided title cannot say which side it is; it is written back the same either way.
    [read.facts.lengthValue, read.facts.lengthUnit] = first;
    if (second) [read.facts.widthValue, read.facts.widthUnit] = second;
    return true;
  },
  (line, read) => {
    const dim = readDim(after("السمك", line) ?? "");
    if (dim) [read.facts.thicknessValue, read.facts.thicknessUnit] = dim;
    return dim !== null;
  },
  (line, read) => given(after("المادة", line), (text) => (read.facts.material = idOf(LABELS.material, text))),
  (line, read) => given(after("الشكل", line), (text) => (read.facts.look = text.split(SEP).map((item) => idOf(LABELS.look, item)))),
  (line, read) => {
    if (given(after("شحال في الوحدة", line), (text) => (read.facts.qtyPerUnit = text))) return true;
    const sold = after("يتباع بـ", line);
    if (sold === null) return false;
    // A label may hold brackets itself ("المتر (نقصّو للزبون)"): the quantity is the last bracket, unless the whole is a label.
    const labels: string[] = [...Object.values(LABELS.sellBy), ...Object.values(OLD_UNIT)];
    const open = labels.includes(sold) || !sold.endsWith(")") ? -1 : bracketStart(sold);
    const bracketed = open > 1 && sold[open - 1] === " ";
    read.facts.sellBy = unitOf(LABELS.sellBy, OLD_UNIT, bracketed ? sold.slice(0, open - 1) : sold);
    read.facts.qtyPerUnit = bracketed ? sold.slice(open + 1, -1) : null;
    return true;
  },
  (line, read) => {
    if (given(after("أقل كمية للجملة", line), (text) => (read.facts.wholesaleMin = text))) return true;
    const match = WHOLESALE_LINE.exec(line);
    if (!match) return false;
    read.facts.wholesalePrice = match[1];
    read.facts.wholesaleMin = match[2] ?? null;
    return true;
  },
  (line, read) => line === RESISTANCE.water.no && ((read.facts.water = "no"), true),
  (line, read) => line === RESISTANCE.heat.no && ((read.facts.heat = "no"), true),
  (line, read) => given(after("الضمان", line), (text) => (read.facts.warranty = idOf(LABELS.warranty, text))),
  (line, read) => {
    if (line !== ONE_COLOUR && !COLOURS_LINE.test(line)) return false;
    read.colours = line;
    read.facts.singleColour = line === ONE_COLOUR;
    return true;
  },
];

/**
 * Reads the lines the link wrote at the top of a description, each kind once
 * and in its order. It stops at the first line it does not understand:
 * that line and everything after it are the free text, kept as written.
 */
export function readFacts(description: string | null | undefined): FactsRead {
  const read: FactsRead = { facts: noFacts(), price: null, category: null, colours: null, known: 0, free: "" };
  const lines = description ? description.split("\n") : [];
  let from = 0;
  for (; read.known < lines.length; read.known += 1) {
    const line = lines[read.known];
    const reader = READERS.findIndex((readLine, index) => index >= from && readLine(line, read));
    if (reader < 0) break;
    from = reader + 1;
  }
  read.free = lines.slice(read.known).join("\n");
  return read;
}

/** A free-text line that starts like one of the link's own: worth a person's look, never moved. */
const FACT_LIKE = new RegExp(
  `^\\s*(?:(?:السعر(?: على)?|التوفر|الفئة|العرض|المقاس|${Object.values(LABELS.sizeOf).join("|")}|السمك|المادة|الشكل|يتباع بـ|شحال في الوحدة|سعر الجملة|أقل كمية للجملة|الضمان)\\s*:` +
    `|الألوان \\(\\d+\\)\\s*:|${ONE_COLOUR}\\s*$|${RESISTANCE.water.no}\\s*$|${RESISTANCE.heat.no}\\s*$)`
);

/** What the card holds today, as far as its facts go. */
export type FactsSource = {
  description: string | null;
  price: string | null;
  available: boolean;
  category: string | null;
  strengths: string[];
  /** The card's colours, in their order. */
  colours: FactColour[];
};

export type FactsPlan = (
  | { action: "none" }
  /**
   * The card's lines give `facts`; `category` fills an empty column and `free`
   * is what stays in the description. `reworded`: the lines are worded as the
   * first day wrote them, and the card will say them in today's words.
   */
  | { action: "fill"; facts: ProductFacts; category: string | null; free: string | null; read: FactsRead; reworded: string | null }
  /** The lines written again from the fields are not the card's lines: a person decides. */
  | { action: "review"; reason: string }
) & {
  /** Free-text lines that start like a fact line. They stay where they are. */
  strays: string[];
};

const stands = (strengths: string[], words: { yes: string; some: string }) =>
  strengths.includes(words.yes) ? "yes" : strengths.includes(words.some) ? "some" : null;

function firstDifference(description: string, rebuilt: string | null): string {
  const was = description.split("\n");
  const now = (rebuilt ?? "").split("\n");
  const at = was.findIndex((line, index) => line !== now[index]);
  const index = at < 0 ? was.length : at;
  const show = (line: string | undefined) => (line === undefined ? "nothing" : `"${clip(line, 120)}"`);
  return `line ${index + 1}: the description has ${show(was[index])}, the fields give ${show(now[index])}`;
}

/**
 * Whether a card's fact fields can be filled from its description: only when
 * the card, read from its fields, says the description character for
 * character. With `reword`, a card whose lines differ only in their wording
 * (the same facts read from both) is filled too. Nothing is written here.
 */
export function planFacts(card: FactsSource, { reword = false }: { reword?: boolean } = {}): FactsPlan {
  const read = readFacts(card.description);
  const strays = read.free.split("\n").filter((line) => FACT_LIKE.test(line));
  if (read.known === 0 || !card.description) return { action: "none", strays };
  if (read.price !== null && read.price !== card.price) {
    return { action: "review", reason: `the price line says ${read.price}, the price field holds ${card.price ?? "nothing"}`, strays };
  }
  if (read.category && card.category && read.category !== card.category) {
    return { action: "review", reason: `the category line says "${read.category}", the category field holds "${card.category}"`, strays };
  }
  // "No" is a description line; "yes" and "a little" were written as strengths. In stock had no line at all.
  const facts: ProductFacts = {
    ...read.facts,
    availability: read.facts.availability ?? (card.available ? "in_stock" : null),
    water: read.facts.water ?? stands(card.strengths, RESISTANCE.water),
    heat: read.facts.heat ?? stands(card.strengths, RESISTANCE.heat),
  };
  const category = card.category ?? read.category;
  const free = read.free || null;
  const rebuilt = cardDescription({ ...facts, price: card.price, category, colours: card.colours, description: free }, { wholesale: true });
  const fill = { action: "fill" as const, facts, category, free, read, strays };
  if (rebuilt === card.description) return { ...fill, reworded: null };
  const reason = firstDifference(card.description, rebuilt);
  const again = readFacts(rebuilt);
  const sameReading = JSON.stringify([again.facts, again.price, again.category, again.colours, again.free]) === JSON.stringify([read.facts, read.price, read.category, read.colours, read.free]);
  return reword && sameReading ? { ...fill, reworded: reason } : { action: "review", reason, strays };
}
