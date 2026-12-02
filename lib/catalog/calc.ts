/**
 * The calculator: how many units a buyer needs for their sizes, and the
 * total. The model only reads the sizes from the buyer's words (`Measure`);
 * this checks they were said, computes in whole centimetres (in floats
 * 2.1 / 0.7 is 3.0000000000000004, and its ceiling 4), and writes the
 * sentence the buyer gets. Pure: no database.
 *
 * The rule comes from the card's "السعر على" (priceUnit), by the owner's
 * decisions (docs/plan-calculator.md, section 5): rolls by strips, never
 * joined end to end; pieces and sheets in rows × columns; cartons whole; a
 * product cut from a roll is paid on the roll's whole width; no waste added.
 * What the card cannot answer goes to the shop owner (`owner`).
 */
import { asciiDigits, parsePrice } from "./facts";

/** The card's fields the calculator reads. A Product row fits. */
export type CalcCard = {
  price: string | null;
  priceUnit: string | null;
  lengthValue: string | null;
  lengthUnit: string | null;
  widthValue: string | null;
  widthUnit: string | null;
  sellBy: string | null;
  qtyPerUnit: string | null;
  /** A colour priced apart from the card. */
  colourPrices?: boolean;
};

/** What the model read, each number as the buyer wrote it. */
export type Measure = {
  count?: string | null;
  length?: string | null;
  width?: string | null;
  area?: string | null;
};

export type Quote =
  /** The sentence the buyer gets. */
  | { kind: "computed"; quantity: number; total: number; text: string }
  /** A fixed question to the buyer: which reading of a number, or the sizes. */
  | { kind: "ask"; text: string }
  /** The card cannot say: the shop owner is asked, `why` is the line for them. */
  | { kind: "owner"; why: string };

type Unit = "m" | "cm" | "mm";
type Written = { value: number; unit: Unit | null; decimal: boolean };

const AFTER = String.raw`(?![\p{L}])`;
// A number, then maybe its unit. A unit glued to a word ("4 مع 3") is no unit.
const NUMBER = new RegExp(
  String.raw`(\d+(?:[.,]\d+)?)\s*(?:` +
    String.raw`(?<cm>(?:سم|cm|(?:سنتي|سانتي|سونتي|صونتي|centim)\p{L}*)${AFTER})|` +
    String.raw`(?<mm>(?:مم|ملم|mm|millim\p{L}*)${AFTER})|` +
    String.raw`(?<m>(?:متر|مترو|م|m|m[eè]tres?)${AFTER})` +
    ")?",
  "giu"
);

/** Every number of the texts, in order, with the unit written after it. */
export function writtenNumbers(texts: string[]): Written[] {
  const out: Written[] = [];
  for (const text of texts) {
    for (const match of asciiDigits(text).replace(/٫/g, ".").matchAll(NUMBER)) {
      const { cm, mm, m } = match.groups ?? {};
      out.push({
        value: Number(match[1].replace(",", ".")),
        unit: cm ? "cm" : mm ? "mm" : m ? "m" : null,
        decimal: /[.,]/.test(match[1]),
      });
    }
  }
  return out;
}

/** Darija and French words for a count the buyer did not write in digits. */
const COUNT_WORDS: Record<number, RegExp> = {
  1: /(?:^|[^\p{L}])(?:واحد|وحدة|une?)(?![\p{L}])/iu,
  2: /(?:^|[^\p{L}])(?:زوج|جوج|deux)(?![\p{L}])/iu,
  3: /(?:^|[^\p{L}])(?:ثلاث|ثلاثة|تلاتة|تلت|trois)(?![\p{L}])/iu,
  4: /(?:^|[^\p{L}])(?:ربعة|أربعة|اربعة|quatre)(?![\p{L}])/iu,
  5: /(?:^|[^\p{L}])(?:خمسة|cinq)(?![\p{L}])/iu,
};

const same = (a: number, b: number) => Math.round(a * 1000) === Math.round(b * 1000);

/**
 * A number of the model's as the conversation wrote it: the unit is the
 * buyer's, never the model's. Absent, or not in the conversation: null.
 */
function said(field: string | null | undefined, heard: Written[]): Written | null {
  const [read] = writtenNumbers([field ?? ""]);
  if (!read) return null;
  const seen = heard.filter((written) => same(written.value, read.value));
  return seen.findLast((written) => written.unit) ?? seen.at(-1) ?? null;
}

type Reading = { cm: number; shown: string; french: string };
type Dim = { readings: Reading[]; sure: boolean };

const num = (value: number) => String(Number(value.toFixed(2)));
const metres = (cm: number): Reading => ({
  cm,
  shown: `${num(cm / 100)} متر`,
  french: `${num(cm / 100)} m`,
});
const centimetres = (cm: number): Reading => ({
  cm,
  shown: `${cm} سم`,
  french: `${cm} cm`,
});

/**
 * A size in centimetres. The unit written is followed; with none, a decimal
 * or a whole number up to 15 is metres (decision 5), and a bigger one is
 * asked: 83 is 8.3 m or 83 cm, 20 is 20 m or 20 cm, 420 is 4.2 m.
 */
function dim(written: Written): Dim {
  const { value, unit } = written;
  if (unit === "m" || (!unit && (written.decimal || value <= 15))) return { readings: [metres(Math.round(value * 100))], sure: true };
  if (unit === "cm") return { readings: [centimetres(Math.round(value))], sure: true };
  if (unit === "mm") return { readings: [centimetres(Math.round(value / 10))], sure: true };
  if (value >= 100) return { readings: [metres(Math.round(value))], sure: false };
  const asMetres = value % 10 === 0 ? value * 100 : value * 10;
  return {
    readings: [metres(Math.round(asMetres)), centimetres(Math.round(value))],
    sure: false,
  };
}

/** A card's size in centimetres, or null. */
export function cardCm(value: string | null, unit: string | null): number | null {
  const [read] = writtenNumbers([value ?? ""]);
  if (!read || !read.value) return null;
  const factor = unit === "m" ? 100 : unit === "cm" ? 1 : unit === "mm" ? 0.1 : null;
  return factor === null ? null : Math.round(read.value * factor);
}

/** "2,69 متر مربع" → square centimetres; "10 حبات" → pieces. Anything else: null. */
function perUnit(text: string | null): { cm2: number } | { pieces: number } | null {
  const [read] = writtenNumbers([text ?? ""]);
  if (!read || !read.value) return null;
  const rest = asciiDigits(text ?? "").toLowerCase();
  if (/متر\s*مربع|م\s*2|م²|m\s*2|m²/.test(rest)) return { cm2: Math.round(read.value * 10000) };
  if (/حب|قطع|pi[eè]ce/.test(rest) && Number.isInteger(read.value)) return { pieces: read.value };
  return null;
}

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

/**
 * Strips across the surface, each as long as one side, never joined end to
 * end, the way that takes the fewest units (`byArea`: the fewest square
 * metres, for a product cut from a roll as long as needed). Null when a strip
 * is longer than the unit both ways. `unitLength` null: no limit.
 */
function strips(a: number, b: number, unitLength: number | null, unitWidth: number, byArea = false) {
  let best: {
    units: number;
    strips: number;
    length: number;
    perUnit: number;
    cm2: number;
  } | null = null;
  for (const [length, across] of [
    [a, b],
    [b, a],
  ]) {
    const count = ceilDiv(across, unitWidth);
    const per = unitLength === null ? Infinity : Math.floor(unitLength / length);
    if (per < 1) continue;
    const found = {
      units: per === Infinity ? 0 : ceilDiv(count, per),
      strips: count,
      length,
      perUnit: per,
      cm2: count * length * unitWidth,
    };
    if (!best || (byArea ? found.cm2 < best.cm2 : found.units < best.units)) best = found;
  }
  return best;
}

/** Rows × columns of a piece on the surface, the way that takes the fewest. */
function grid(a: number, b: number, l: number, w: number) {
  const one = { rows: ceilDiv(a, l), cols: ceilDiv(b, w) };
  const two = { rows: ceilDiv(a, w), cols: ceilDiv(b, l) };
  const best = one.rows * one.cols <= two.rows * two.cols ? one : two;
  return { ...best, units: best.rows * best.cols };
}

type Word = readonly [single: string, plural: string, one: string, fr: string, frPlural: string];
const WORDS = {
  roll: ["رولو", "رولوات", "رولو واحد", "rouleau", "rouleaux"],
  piece: ["حبة", "حبات", "حبة وحدة", "pièce", "pièces"],
  sheet: ["فاية", "فايات", "فاية وحدة", "plaque", "plaques"],
  carton: ["كرطون", "كراطن", "كرطون واحد", "carton", "cartons"],
  strip: ["شريط", "شرائط", "شريط واحد", "bande", "bandes"],
} satisfies Record<string, Word>;

/** The count in Darija: 2 to 10 take the plural, 1 and more than 10 the singular. */
function many(count: number, word: Word, french: boolean): string {
  if (french) return `${count} ${count > 1 ? word[4] : word[3]}`;
  if (count === 1) return word[2];
  if (count === 2) return `زوج ${word[1]}`;
  return `${count} ${count <= 10 ? word[1] : word[0]}`;
}

/** A card's size as said: "90 سم", "4 متر". */
function size(cm: number, french: boolean): string {
  const reading = cm < 100 ? centimetres(cm) : metres(cm);
  return french ? reading.french : reading.shown;
}

const WHOLE_UNITS = {
  roll: WORDS.roll,
  piece: WORDS.piece,
  sheet: WORDS.sheet,
  carton: WORDS.carton,
} as const;
/** A piece, sheet or carton side longer than this is a card typed wrong. */
const MAX_PIECE_CM = 500;

/**
 * The quote for the sizes the model read. `heard` is the conversation's
 * texts, the newest last: every number must be in them.
 */
export function quote(card: CalcCard, measure: Measure, heard: string[], french = false): Quote {
  const say = (ar: string, fr: string) => (french ? fr : ar);
  const ask = (ar: string, fr: string): Quote => ({
    kind: "ask",
    text: say(ar, fr),
  });
  const missing = () => ask("عطيني الطول والعرض بالمتر باش نحسبلك.", "Donnez-moi la longueur et la largeur en mètres pour que je calcule.");
  const owner = (why: string): Quote => ({ kind: "owner", why });

  const price = Number(parsePrice(card.price) ?? 0);
  if (!price) return owner("البطاقة ما فيهاش السعر.");
  const unit = card.priceUnit;
  if (!unit) return owner("البطاقة ما فيهاش «السعر على».");
  if (!["roll", "piece", "sheet", "carton", "sqm", "linear_m"].includes(unit)) {
    return owner(`«السعر على» مكتوبة باليد («${unit}»): اختار وحدة من القائمة باش البوت يحسب وحدو.`);
  }
  if (card.colourPrices) return owner("كاين لون عندو سعرو وحدو.");

  const words = writtenNumbers(heard);
  const fields = {
    count: measure.count,
    length: measure.length,
    width: measure.width,
    area: measure.area,
  };
  const read = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, said(value, words)])) as Record<
    keyof typeof fields,
    Written | null
  >;
  // A number the model gave that the conversation does not hold is not computed on.
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (key === "count" && !read.count) {
      const [given] = writtenNumbers([fields.count ?? ""]);
      const word = given && COUNT_WORDS[given.value];
      if (word && heard.some((text) => word.test(text))) read.count = { value: given.value, unit: null, decimal: false };
    }
    if (fields[key]?.trim() && !read[key]) return missing();
  }

  const count = read.count?.value ?? null;
  if (count !== null && (!Number.isInteger(count) || count < 1)) return missing();
  const total = (amount: number) => Math.round(amount);
  const money = (amount: number) => `${total(amount)} ${say("دج", "DA")}`;
  const computed = (quantity: number, amount: number, ar: string, fr: string): Quote => ({
    kind: "computed",
    quantity,
    total: total(amount),
    text: say(`${ar} المجموع ${money(amount)}.`, `${fr} Total : ${money(amount)}.`),
  });

  const length = read.length ? dim(read.length) : null;
  const width = read.width ? dim(read.width) : null;
  // A reading to confirm first, like "تقصد…؟" of the photos.
  const dims = [length, width].filter((value): value is Dim => value !== null);
  if (dims.some((value) => !value.sure)) {
    const ways = Math.max(...dims.map((value) => value.readings.length));
    const options = Array.from({ length: ways }, (_, way) => dims.map((value) => value.readings[Math.min(way, value.readings.length - 1)]));
    const join = (list: Reading[][], key: "shown" | "french", on: string) => list.map((option) => option.map((reading) => reading[key]).join(on));
    const [ar, fr] = [join(options, "shown", " على "), join(options, "french", " sur ")];
    return ask(`تقصد ${ar.join("، ولا ")}؟`, `Vous voulez dire ${fr.join(", ou ")} ?`);
  }
  const a = length?.readings[0].cm ?? null;
  const b = width?.readings[0].cm ?? null;
  if ((a !== null && a < 1) || (b !== null && b < 1)) return missing();
  const surface = a !== null && b !== null ? `${num(a / 100)} × ${num(b / 100)}` : "";
  const on = say(`على حساب ${surface} متر،`, `Pour ${surface} m,`);
  const area = read.area ? Math.round(read.area.value * 10000) : null;
  const m2 = (cm2: number) => num(cm2 / 10000);

  const unitLength = cardCm(card.lengthValue, card.lengthUnit);
  const unitWidth = cardCm(card.widthValue, card.widthUnit);
  const word = Object.hasOwn(WHOLE_UNITS, unit) ? WHOLE_UNITS[unit as keyof typeof WHOLE_UNITS] : null;

  // Several surfaces with one size each is the team's to count.
  if (count !== null && a !== null && b !== null) return owner("الزبون عطى عدد ومقاسات مع بعض.");

  // A count of whole units: the count × the price.
  if (word && count !== null && a === null && area === null) {
    return computed(count, count * price, `${many(count, word, false)} × ${price} دج.`, `${many(count, word, true)} × ${price} DA.`);
  }

  if (unit === "roll") {
    if (a === null || b === null) return missing();
    if (!unitLength || !unitWidth) return owner("البطاقة ما فيهاش مقاس الرولو (الطول والعرض).");
    const cut = strips(a, b, unitLength, unitWidth);
    if (!cut) return owner(`المقاس أطول من الرولو (${size(unitLength, false)}): الشرائط تحتاج تلصيق.`);
    const stripText = (fr: boolean) => `${many(cut.strips, WORDS.strip, fr)} ${fr ? "de" : "تاع"} ${num(cut.length / 100)} ${fr ? "m" : "متر"}`;
    return computed(
      cut.units,
      cut.units * price,
      `${on} يلزمك ${many(cut.units, WORDS.roll, false)}: ${stripText(false)}، وكل رولو يعطي ${many(cut.perUnit, WORDS.strip, false)}.`,
      `${on} il vous faut ${many(cut.units, WORDS.roll, true)} : ${stripText(true)}, ${many(cut.perUnit, WORDS.strip, true)} par rouleau.`
    );
  }

  if (unit === "piece" || unit === "sheet") {
    if (a === null || b === null) return missing();
    if (!unitLength || !unitWidth) return owner(`البطاقة ما فيهاش مقاس ${unit === "sheet" ? "الفاية" : "الحبة"} (الطول والعرض).`);
    if (unitLength > MAX_PIECE_CM || unitWidth > MAX_PIECE_CM) return owner("مقاس الحبة في البطاقة فوق 5 متر: راجعو.");
    const laid = grid(a, b, unitLength, unitWidth);
    const unitWord = unit === "sheet" ? WORDS.sheet : WORDS.piece;
    return computed(
      laid.units,
      laid.units * price,
      `${on} يلزمك ${many(laid.units, unitWord, false)} (${laid.rows} × ${laid.cols}).`,
      `${on} il vous faut ${many(laid.units, unitWord, true)} (${laid.rows} × ${laid.cols}).`
    );
  }

  // Cartons: a price by the carton, or by the square metre sold by the carton.
  if (unit === "carton" || (unit === "sqm" && card.sellBy === "carton")) {
    const per = perUnit(card.qtyPerUnit);
    const perCm2 = per && "cm2" in per ? per.cm2 : per && unitLength && unitWidth ? per.pieces * unitLength * unitWidth : null;
    if (!perCm2) return owner("البطاقة ما فيهاش شحال في الكرطون: زيدها باش البوت يحسب وحدو.");
    const priceOf = (cartons: number) => (unit === "carton" ? cartons * price : (cartons * perCm2 * price) / 10000);
    const inside = say(`(الكرطون فيه ${card.qtyPerUnit?.trim()})`, `(${card.qtyPerUnit?.trim()} par carton)`);
    if (count !== null && a === null && area === null) {
      const bought =
        unit === "carton" ? [` × ${price} دج.`, ` × ${price} DA.`] : [`، يعني ${m2(count * perCm2)} متر مربع.`, `, soit ${m2(count * perCm2)} m².`];
      return computed(
        count,
        priceOf(count),
        `${many(count, WORDS.carton, false)} ${inside}${bought[0]}`,
        `${many(count, WORDS.carton, true)} ${inside}${bought[1]}`
      );
    }
    const need = a !== null && b !== null ? a * b : area;
    if (need === null) return missing();
    const cartons = ceilDiv(need, perCm2);
    const what = surface ? `${on} يعني ${m2(need)} متر مربع،` : `على حساب ${m2(need)} متر مربع،`;
    const whatFr = surface ? `${on} soit ${m2(need)} m²,` : `Pour ${m2(need)} m²,`;
    return computed(
      cartons,
      priceOf(cartons),
      `${what} يلزمك ${many(cartons, WORDS.carton, false)} ${inside}.`,
      `${whatFr} il vous faut ${many(cartons, WORDS.carton, true)} ${inside}.`
    );
  }

  if (unit === "sqm") {
    // Cut from a roll of a set width: the buyer pays the whole width (decision 2).
    if (unitWidth) {
      const from = say(`من الرولو اللي عرضو ${size(unitWidth, false)}`, `du rouleau de ${size(unitWidth, true)} de large`);
      if (a !== null && b === null && area === null) {
        const cm2 = a * unitWidth;
        return computed(
          Number(m2(cm2)),
          (cm2 * price) / 10000,
          `${num(a / 100)} متر ${from}، يعني ${m2(cm2)} متر مربع.`,
          `${num(a / 100)} m ${from}, soit ${m2(cm2)} m².`
        );
      }
      if (a === null || b === null) return missing();
      const cut = strips(a, b, unitLength, unitWidth, true);
      if (!cut) return owner(`المقاس أطول من الرولو (${size(unitLength ?? 0, false)}).`);
      const pieces = (fr: boolean) =>
        cut.strips === 1
          ? `${num(cut.length / 100)} ${fr ? "m" : "متر"}`
          : `${many(cut.strips, WORDS.strip, fr)} ${fr ? "de" : "تاع"} ${num(cut.length / 100)} ${fr ? "m" : "متر"}`;
      return computed(
        Number(m2(cut.cm2)),
        (cut.cm2 * price) / 10000,
        `${on} نقصّولك ${pieces(false)} ${from}، يعني ${m2(cut.cm2)} متر مربع.`,
        `${on} on vous coupe ${pieces(true)} ${from}, soit ${m2(cut.cm2)} m².`
      );
    }
    const need = a !== null && b !== null ? a * b : area;
    if (need === null) return missing();
    const what = surface ? `${on} يعني ${m2(need)} متر مربع.` : `${m2(need)} متر مربع × ${price} دج.`;
    const whatFr = surface ? `${on} soit ${m2(need)} m².` : `${m2(need)} m² × ${price} DA.`;
    return computed(Number(m2(need)), (need * price) / 10000, what, whatFr);
  }

  // By the metre: a length (× a count), or strips of the product's width (decision 2).
  if (a !== null && b === null && area === null) {
    const times = count ?? 1;
    const run = times * a;
    const ar = times > 1 ? `${times} × ${num(a / 100)} متر، يعني ${num(run / 100)} متر.` : `${num(a / 100)} متر × ${price} دج.`;
    const fr = times > 1 ? `${times} × ${num(a / 100)} m, soit ${num(run / 100)} m.` : `${num(a / 100)} m × ${price} DA.`;
    return computed(Number(num(run / 100)), (run * price) / 100, ar, fr);
  }
  if (a === null || b === null) return missing();
  if (!unitWidth) return owner("البطاقة ما فيهاش عرض المنتوج.");
  const cut = strips(a, b, null, unitWidth, true);
  if (!cut) return missing();
  const run = cut.strips * cut.length;
  return computed(
    Number(num(run / 100)),
    (run * price) / 100,
    `${on} يلزمك ${many(cut.strips, WORDS.strip, false)} تاع ${num(cut.length / 100)} متر بعرض ${size(unitWidth, false)}، يعني ${num(run / 100)} متر.`,
    `${on} il vous faut ${many(cut.strips, WORDS.strip, true)} de ${num(cut.length / 100)} m sur ${size(unitWidth, true)} de large, soit ${num(run / 100)} m.`
  );
}
