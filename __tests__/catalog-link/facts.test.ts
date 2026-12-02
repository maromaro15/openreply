/**
 * A product's facts as fields: every answer of the form gives a line that is
 * read back into the same field, and a card's fields are filled from its
 * description only when the lines come back character for character.
 */
import { describe, expect, it } from "vitest";
import { planFacts, readFacts, type FactsSource, type ProductFacts } from "../../lib/catalog/facts";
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

/** The card the link saves for a product, as the backfill finds it in the database. */
function saved(fields: Partial<IntakeProductInput> = {}): FactsSource {
  const mapped = mapIntakeProduct(product(fields));
  return { description: mapped.description, price: mapped.price, category: mapped.category, strengths: mapped.strengths, colours: mapped.colours };
}

function filled(card: FactsSource) {
  const plan = planFacts(card);
  if (plan.action !== "fill") throw new Error(`${plan.action}: ${"reason" in plan ? plan.reason : card.description}`);
  return plan;
}

function reviewed(card: FactsSource): string {
  const plan = planFacts(card);
  if (plan.action !== "review") throw new Error(`expected a review, got ${plan.action}`);
  return plan.reason;
}

/** What the card's lines and strengths say of the form's answers: the rest was never written. */
function spoken(fields: Partial<IntakeProductInput>): ProductFacts {
  const sent = product(fields);
  const facts = factsOf(sent);
  if (sizeAsked(sent.priceUnit) === "width") Object.assign(facts, { lengthValue: null, lengthUnit: null });
  if (!sellDetailsAsked(sent.priceUnit)) Object.assign(facts, { sellBy: null, qtyPerUnit: null });
  if (facts.availability === "in_stock") facts.availability = null;
  if (sent.colours.length) facts.singleColour = false;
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

describe("the form's answers, written as lines and read back", () => {
  it.each([...PRICE_UNITS, "فاية", undefined])("a full card priced by %s comes back field for field", (priceUnit) => {
    for (const price of ["4500", undefined]) {
      for (const availability of [...AVAILABILITY, undefined]) {
        for (const stands of [...YES_SOME_NO, undefined]) {
          const fields = { ...FULL, price, priceUnit, availability, water: stands, heat: stands };
          const plan = filled(saved(fields));
          expect(plan.facts).toEqual(spoken(fields));
          expect(plan.read.free).toBe(FREE);
          expect(plan.strays).toEqual([]);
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
    expect(plan.read.free).toBe(`${FREE}\nالضمان: عام على التركيب`);
    expect(plan.strays).toEqual(["الضمان: عام على التركيب"]);
  });

  it("a price or a category changed on the card since", () => {
    expect(reviewed({ ...card, price: "4700" })).toBe("the price line says 4500, the price field holds 4700");
    expect(reviewed({ ...card, price: null })).toContain("holds nothing");
    expect(reviewed({ ...card, category: "سقف" })).toBe('the category line says "أرضية", the category field holds "سقف"');
  });

  it("fills an empty category column from the line", () => {
    expect(filled({ ...card, category: null }).category).toBe("أرضية");
  });

  it("a colour added since, lines moved, or a word changed by hand", () => {
    expect(reviewed({ ...card, colours: [...card.colours, { code: "2" }] })).toContain('the fields give "الألوان (2): 1 أبيض، 2"');
    expect(reviewed({ ...card, description: [lines[1], lines[0], ...lines.slice(2)].join("\n") })).toMatch(/^line 1: /);
    expect(reviewed({ ...card, description: card.description!.replace("المادة: PVC", "المادة: pvc") })).toContain('the fields give "المادة: PVC"');
    expect(reviewed({ ...card, description: `${card.description}\n` })).toMatch(/^line \d+: /);
  });

  it("reads the first day's wording and shows today's next to it", () => {
    const old = { ...card, description: "السعر: 5000 دج للرولو\nالمقاس: 3 متر × 1.20 متر\nيتباع بـ: رولو", price: "5000", category: null, colours: [] };
    expect(readFacts(old.description).facts).toMatchObject({ priceUnit: "roll", lengthValue: "3", widthValue: "1.20", sellBy: "roll" });
    expect(reviewed(old)).toBe('line 1: the description has "السعر: 5000 دج للرولو", the fields give "السعر: 5000 دج للرولو كامل"');
  });

  it("gives the same answer when asked again", () => {
    expect(planFacts(card)).toEqual(planFacts(card));
  });
});
