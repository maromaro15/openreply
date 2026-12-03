/**
 * A product's facts as fields. A card the link saved before the fields existed
 * holds its facts as description lines: every answer of the form is read back
 * from its line into the same field, the card reads the same once moved, and
 * a card whose lines do not come back character for character is left alone.
 */
import { describe, expect, it } from "vitest";
import {
  cardDescription,
  cardLines,
  noFacts,
  planFacts,
  readFacts,
  type FactsSource,
  type ProductFacts,
} from "../../lib/catalog/facts";
import { factsOf, mapIntakeProduct } from "../../lib/catalog/intake/map";
import {
  AVAILABILITY,
  DIM_UNITS,
  intakeProductSchema,
  LOOKS,
  MATERIALS,
  PRICE_UNITS,
  SELL_BY,
  sellDetailsAsked,
  sizeAsked,
  WARRANTY,
  YES_SOME_NO,
  type IntakeProductInput,
} from "../../lib/catalog/intake/schema";

const PHOTO = "A".repeat(32);
const FREE = "التوصيل لكل الولايات.\nسطر ثاني: فيه نقطتين";

const product = (fields: Partial<IntakeProductInput> = {}) =>
  intakeProductSchema.parse({ clientId: "abc123", name: "Lambris", photos: [PHOTO], ...fields });

/** A card as the link saved it before the fields existed: everything in the description, no field. */
function saved(fields: Partial<IntakeProductInput> = {}): FactsSource {
  const mapped = mapIntakeProduct(product(fields));
  return {
    description: cardDescription({ ...mapped.facts, ...mapped }, { wholesale: true }),
    price: mapped.price,
    available: mapped.available,
    category: mapped.category,
    strengths: mapped.strengths,
    colours: mapped.colours,
  };
}

function filled(card: FactsSource, options?: { reword?: boolean }) {
  const plan = planFacts(card, options);
  if (plan.action !== "fill") throw new Error(`${plan.action}: ${"reason" in plan ? plan.reason : card.description}`);
  return plan;
}

function reviewed(card: FactsSource, options?: { reword?: boolean }): string {
  const plan = planFacts(card, options);
  if (plan.action !== "review") throw new Error(`expected a review, got ${plan.action}`);
  return plan.reason;
}

/** The moved card, as the bot (`wholesale: false`) or the team reads it. */
function read(card: FactsSource, plan: ReturnType<typeof filled>, wholesale: boolean) {
  return cardDescription({ ...plan.facts, price: card.price, category: plan.category, colours: card.colours, description: plan.free }, { wholesale });
}

/** What the card's lines and strengths say of the form's answers: the rest was never written. */
function spoken(fields: Partial<IntakeProductInput>): ProductFacts {
  const sent = product(fields);
  const facts = factsOf(sent);
  if (sizeAsked(sent.priceUnit) === "width") Object.assign(facts, { lengthValue: null, lengthUnit: null });
  if (!sellDetailsAsked(sent.priceUnit)) Object.assign(facts, { sellBy: null, qtyPerUnit: sent.priceUnit === "carton" ? facts.qtyPerUnit : null });
  if (sent.colours.length) facts.singleColour = false;
  // A card that is out of stock without saying so (the switch in the dashboard) has no word for it.
  if (sent.availability === undefined && fields.availability === undefined) facts.availability = "in_stock";
  return facts;
}

const FULL: Partial<IntakeProductInput> = {
  category: "floor",
  length: { value: "3", unit: "m" },
  width: { value: "1,2", unit: "m" },
  thickness: { value: "8", unit: "mm" },
  material: "pvc",
  look: ["marble", "زليج"],
  sellBy: "linear_m",
  qtyPerUnit: "10 حبات (2 م²)",
  wholesalePrice: "3 900",
  wholesaleMin: "5 كراطن",
  warranty: "2_years",
  features: ["no_dust"],
  description: FREE,
};

const WHOLESALE_LINE = /^(?:سعر الجملة|أقل كمية للجملة):/;

describe("the form's answers, written as lines and read back", () => {
  it.each([...PRICE_UNITS, "طقم", undefined])("a full card priced by %s comes back field for field, and reads the same once moved", (priceUnit) => {
    for (const price of ["4500", undefined]) {
      for (const availability of [...AVAILABILITY, undefined]) {
        for (const stands of [...YES_SOME_NO, undefined]) {
          const fields = { ...FULL, price, priceUnit, availability, water: stands, heat: stands };
          const card = saved(fields);
          const plan = filled(card);
          expect(plan.facts).toEqual(spoken(fields));
          expect(plan.free).toBe(FREE);
          expect(plan.strays).toEqual([]);
          expect(plan.reworded).toBeNull();
          // The team reads the card it read before; the bot reads it without the wholesale lines.
          expect(read(card, plan, true)).toBe(card.description);
          const forBot = read(card, plan, false)!;
          expect(forBot).toBe(card.description!.split("\n").filter((line) => !WHOLESALE_LINE.test(line)).join("\n"));
          expect(forBot).not.toContain("3900");
          // A moved card is not read a second time.
          expect(planFacts({ ...card, description: plan.free }).action).toBe("none");
        }
      }
    }
  });

  it.each([
    ["material", [...MATERIALS, "ورق مع ألمنيوم"]],
    ["warranty", [...WARRANTY, "3 سنين على اللون"]],
    ["sellBy", [...SELL_BY, "باكو", "باكو (صغير)"]],
  ] as const)("every choice of %s, and a typed one", (field, values) => {
    for (const value of values) {
      for (const qtyPerUnit of [undefined, "20 متر مربع"]) {
        const fields = { price: "100", priceUnit: "sqm", qtyPerUnit, [field]: value };
        const facts = filled(saved(fields)).facts;
        // Brackets the shop owner typed in the name read as a quantity: the line is the same either way.
        if (value === "باكو (صغير)" && !qtyPerUnit) expect(facts).toMatchObject({ sellBy: "باكو", qtyPerUnit: "صغير" });
        else expect(facts).toEqual(spoken(fields));
      }
    }
  });

  it("every look, every size unit, and a size with one side", () => {
    expect(filled(saved({ look: [...LOOKS, "مخطط"] })).facts.look).toEqual([...LOOKS, "مخطط"]);
    for (const unit of DIM_UNITS) {
      const size = { value: "0,6", unit };
      const fields = { priceUnit: "carton", length: size, width: size, thickness: size };
      expect(filled(saved(fields)).facts).toEqual(spoken(fields));
    }
    // One number under a two-sided title cannot say which side it was: it is kept as the length.
    expect(filled(saved({ priceUnit: "piece", width: { value: "70", unit: "cm" } })).facts).toMatchObject({
      lengthValue: "70",
      lengthUnit: "cm",
      widthValue: null,
    });
    expect(filled(saved({ priceUnit: "linear_m", length: { value: "50", unit: "m" }, width: { value: "5", unit: "cm" } })).facts).toMatchObject({
      lengthValue: null,
      widthValue: "5",
      widthUnit: "cm",
    });
  });

  it("the wholesale lines and the quantity alone", () => {
    expect(filled(saved({ wholesaleMin: "30 رولو (مختلفة الالوان)" })).facts).toMatchObject({ wholesalePrice: null, wholesaleMin: "30 رولو (مختلفة الالوان)" });
    expect(filled(saved({ wholesalePrice: "950", wholesaleMin: "30 رولو (مختلفة الالوان)" })).facts).toMatchObject({
      wholesalePrice: "950",
      wholesaleMin: "30 رولو (مختلفة الالوان)",
    });
    expect(filled(saved({ priceUnit: "sqm", qtyPerUnit: "20 متر مربع" })).facts).toMatchObject({ sellBy: null, qtyPerUnit: "20 متر مربع" });
  });

  it("the colours' line is the card's own list, cut or not, and one colour is a field", () => {
    const few = saved({ colours: [{ code: "AD8", name: "ابيض  مع رمادي" }, { code: "12" }], description: FREE });
    expect(filled(few).read.colours).toBe("الألوان (2): AD8 ابيض  مع رمادي، 12");
    const many = saved({ colours: Array.from({ length: 40 }, (_, index) => ({ code: `C${index}`.padEnd(40, "x"), name: "ن".repeat(80) })) });
    expect(filled(many).read.colours).toMatch(/^الألوان \(40\): .+…$/);
    expect(filled(saved({ singleColour: true })).facts.singleColour).toBe(true);
    expect(filled(saved({ singleColour: true, colours: [{ code: "1" }] })).facts.singleColour).toBe(false);
  });

  it("a card that says its price and nothing else is moved too: the form always says it is in stock", () => {
    const card = saved({ price: "100", description: "قصير" });
    expect(card.description).toBe("السعر: 100 دج\nقصير");
    const plan = filled(card);
    expect(plan.facts).toEqual({ ...noFacts(), availability: "in_stock" });
    expect(plan.free).toBe("قصير");
    expect(read(card, plan, false)).toBe(card.description);
  });
});

describe("a card as it reads", () => {
  const facts: ProductFacts = { ...noFacts(), priceUnit: "piece", material: "pvc", wholesalePrice: "900" };

  it("made by hand in the dashboard, it has no lines: its description is its text", () => {
    const card = { ...noFacts(), price: "4500", category: "أرضية", colours: [{ code: "1" }], description: "وصف باليد" };
    expect(cardDescription(card, { wholesale: false })).toBe("وصف باليد");
    expect(cardLines(card, { wholesale: true })).toEqual([]);
  });

  it("never hands the wholesale price to the bot", () => {
    expect(cardLines({ ...facts, price: "1200", category: null }, { wholesale: true })).toContain("سعر الجملة: 900 دج");
    expect(cardLines({ ...facts, price: "1200", category: null }, { wholesale: false }).join("\n")).not.toContain("900");
    // A card whose only fact is the wholesale price still says its other lines to the bot.
    const only = { ...noFacts(), wholesalePrice: "900", price: "1200", category: "سقف" };
    expect(cardLines(only, { wholesale: false })).toEqual(["السعر: 1200 دج", "الفئة: سقف"]);
  });

  it("says a price typed by hand in the dashboard as its number, and follows the price field", () => {
    expect(cardLines({ ...facts, price: "4 500 دج", category: null }, { wholesale: false })[0]).toBe("السعر: 4500 دج للحبة");
    expect(cardLines({ ...facts, price: "حسب الطلب", category: null }, { wholesale: false })[0]).toBe("السعر على: حبة");
    expect(cardLines({ ...facts, price: "1.125", category: null }, { wholesale: false })[0]).toBe("السعر: 1.125 دج للحبة");
  });
});

describe("a card whose lines do not come back the same is left to a person", () => {
  const card = saved({ ...FULL, price: "4500", priceUnit: "roll", colours: [{ code: "1", name: "أبيض" }] });
  const lines = card.description!.split("\n");

  it("reads nothing from a card the link did not write", () => {
    for (const description of [null, "", "كلام حر برك", "وصف\nالضمان: عام"]) {
      expect(planFacts({ ...card, description }).action).toBe("none");
    }
    expect(planFacts({ ...card, description: "وصف\nالضمان: عام" }).strays).toEqual(["الضمان: عام"]);
  });

  it("keeps a free line that looks like a fact where it is, and says so", () => {
    const plan = filled({ ...card, description: `${card.description}\nالضمان: عام على التركيب` });
    expect(plan.facts.warranty).toBe("2_years");
    expect(plan.free).toBe(`${FREE}\nالضمان: عام على التركيب`);
    expect(plan.strays).toEqual(["الضمان: عام على التركيب"]);
  });

  it("a price or a category changed on the card since", () => {
    expect(reviewed({ ...card, price: "4700" })).toBe("the price line says 4500, the price field holds 4700");
    expect(reviewed({ ...card, price: null })).toContain("holds nothing");
    expect(reviewed({ ...card, category: "سقف" })).toBe('the category line says "أرضية", the category field holds "سقف"');
    // Asking for a rewording never passes a real difference.
    expect(reviewed({ ...card, price: "4700" }, { reword: true })).toContain("4700");
  });

  it("fills an empty category column from the line, and leaves the word for out of stock unsaid", () => {
    expect(filled({ ...card, category: null }).category).toBe("أرضية");
    expect(filled({ ...card, available: false }).facts.availability).toBeNull();
  });

  it("a colour added since, lines moved, or a word changed by hand", () => {
    expect(reviewed({ ...card, colours: [...card.colours, { code: "2" }] })).toContain('the fields give "الألوان (2): 1 أبيض، 2"');
    expect(reviewed({ ...card, colours: [...card.colours, { code: "2" }] }, { reword: true })).toContain("الألوان (2)");
    expect(reviewed({ ...card, description: [lines[1], lines[0], ...lines.slice(2)].join("\n") })).toMatch(/^line 1: /);
    expect(reviewed({ ...card, description: card.description!.replace("المادة: PVC", "المادة: pvc") })).toContain('the fields give "المادة: PVC"');
    expect(reviewed({ ...card, description: `${card.description}\n` })).toMatch(/^line \d+: /);
  });

  it("reads the first day's wording, and moves it into today's words only when asked", () => {
    const old = { ...card, description: "السعر: 5000 دج للرولو\nالفئة: ديكور حيط\nالمقاس: 3 متر × 1.20 متر\nالمادة: PVC\nالألوان (1): 1 أبيض", price: "5000", category: "ديكور حيط" };
    expect(readFacts(old.description).facts).toMatchObject({ priceUnit: "roll", lengthValue: "3", widthValue: "1.20", material: "pvc" });
    const difference = 'line 1: the description has "السعر: 5000 دج للرولو", the fields give "السعر: 5000 دج للرولو كامل"';
    expect(reviewed(old)).toBe(difference);
    const plan = filled(old, { reword: true });
    expect(plan.reworded).toBe(difference);
    expect(read(old, plan, false)).toBe("السعر: 5000 دج للرولو كامل\nالفئة: ديكور حيط\nمقاس الرولو: 3 متر × 1.20 متر\nالمادة: PVC\nالألوان (1): 1 أبيض");
    // A line today's words would not say at all is more than a rewording.
    expect(reviewed({ ...old, description: `${lines[0].replace("للرولو كامل", "للرولو")}\nيتباع بـ: رولو`, price: "4500", category: null, colours: [] }, { reword: true })).toMatch(/^line 1: /);
  });

  it("gives the same answer when asked again", () => {
    expect(planFacts(card)).toEqual(planFacts(card));
  });
});
