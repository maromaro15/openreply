/**
 * What a product from the phone becomes on the card: Arabic whatever the
 * form's language, the old CSV's lines in the old order, and a note for the
 * reviewer that cannot pass for the code-clash line.
 */
import { describe, expect, it } from "vitest";
import { draftNote, readDraftNote } from "../../lib/catalog/drafts";
import { productInputSchema } from "../../lib/catalog/products";
import { cardDescription } from "../../lib/catalog/facts";
import { mapIntakeProduct, parsePrice, readFeatures, readHowToUse, readSuitable, type MappedProduct } from "../../lib/catalog/intake/map";
import { intakeProductSchema, type IntakeProductInput } from "../../lib/catalog/intake/schema";

const PHOTO = "A".repeat(32);
const PHOTO_B = "B".repeat(32);
const PHOTO_C = "C".repeat(32);

const product = (fields: Partial<IntakeProductInput> = {}) =>
  intakeProductSchema.parse({ clientId: "abc123", name: "Lambris", photos: [PHOTO], ...fields });

/** The card as it reads: the facts' lines, written from its fields, then the free text. The description used to hold all of it. */
const said = (mapped: MappedProduct) => cardDescription({ ...mapped.facts, ...mapped }, { wholesale: true });

describe("parsePrice", () => {
  it.each([
    ["4500", "4500"],
    ["4 500", "4500"],
    ["1,200", "1200"],
    ["12,500 دج", "12500"],
    ["1.200", "1200"],
    ["1.200,50", "1200.5"],
    ["1,200.50", "1200.5"],
    ["1,234,567", "1234567"],
    ["1.234.567,89", "1234567.89"],
    ["3,5", "3.5"],
    ["3.5", "3.5"],
    ["0,25", "0.25"],
    ["٣٫٥", "3.5"],
    ["١٢٬٥٠٠", "12500"],
    ["۱۲٬۵۰۰", "12500"],
    ["12\u2009500", "12500"],
    ["abc", null],
    ["3500", "3500"],
    ["3 500 دج", "3500"],
    ["4,5", "4.5"],
    ["٣٥٠٠", "3500"],
    ["0", null],
    ["-5", "5"],
    ["abc", null],
    ["", null],
    [undefined, null],
  ])("%s gives %s", (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });
});

describe("mapIntakeProduct", () => {
  it("writes the facts in Arabic, in the old order, then the free text", () => {
    const mapped = mapIntakeProduct(
      product({
        price: "3 500",
        priceUnit: "sqm",
        availability: "low_stock",
        category: "wall_decor",
        length: { value: "3", unit: "m" },
        width: { value: "106", unit: "cm" },
        thickness: { value: "4.5", unit: "mm" },
        material: "pvc",
        look: ["marble", "glossy"],
        sellBy: "roll",
        qtyPerUnit: "5 م² في الرولو",
        wholesalePrice: "3000",
        wholesaleMin: "10 رولو",
        water: "no",
        heat: "no",
        warranty: "2_years",
        colours: [{ code: "88021", name: "رمادي", photos: [] }, { code: "88022", photos: [] }],
        description: "ينفع للحيط",
      })
    );
    expect(said(mapped)!.split("\n")).toEqual([
      "السعر: 3500 دج للمتر المربع",
      "التوفر: قليل",
      "الفئة: ديكور حيط",
      "المقاس: 3 متر × 106 سم",
      "السمك: 4.5 مم",
      "المادة: PVC",
      "الشكل: رخامي، لامع",
      "يتباع بـ: رولو كامل (5 م² في الرولو)",
      "سعر الجملة: 3000 دج (أقل كمية: 10 رولو)",
      "ما يقاومش الماء",
      "ما يقاومش الحرارة",
      "الضمان: عامين",
      "الألوان (2): 88021 رمادي، 88022",
      "ينفع للحيط",
    ]);
  });

  it("keeps what the shop owner typed as written, and says the unit when there is no price", () => {
    const mapped = mapIntakeProduct(
      product({ priceUnit: "carton", material: "bambou", category: "ستائر", look: ["كريستال"], sellBy: "طقم" })
    );
    expect(mapped.price).toBeNull();
    expect(said(mapped)).toContain("السعر على: كرطون");
    expect(said(mapped)).toContain("المادة: bambou");
    expect(said(mapped)).toContain("الفئة: ستائر");
    expect(said(mapped)).toContain("الشكل: كريستال");
    // "Sold by" is only asked when the price is by the metre or the square metre.
    expect(said(mapped)).not.toContain("يتباع بـ");
  });

  it("words the size and the sale by what the price is for, in a shopkeeper's words", () => {
    const dims = { length: { value: "3", unit: "m" as const }, width: { value: "1.2", unit: "m" as const } };
    // A whole roll has a length and a width; "sold by" would only repeat the price.
    const roll = mapIntakeProduct(product({ price: "6000", priceUnit: "roll", ...dims, sellBy: "roll", qtyPerUnit: "1" }));
    expect(said(roll)!.split("\n")).toEqual(["السعر: 6000 دج للرولو كامل", "مقاس الرولو: 3 متر × 1.2 متر"]);
    // By the metre the shop cuts the length: only the width is a fact, and a typed "sold by" is kept as written.
    const metre = mapIntakeProduct(product({ price: "1500", priceUnit: "linear_m", ...dims, sellBy: "طقم" }));
    expect(said(metre)!.split("\n")).toEqual([
      "السعر: 1500 دج للمتر (نقصّو للزبون قد ما يحب)",
      "العرض: 1.2 متر",
      "يتباع بـ: طقم",
    ]);
    expect(`${said(roll)}${said(metre)}`).not.toContain("طولي");
  });

  it("is in stock and without a TEXT line by default, and out of stock is not available", () => {
    expect(mapIntakeProduct(product()).available).toBe(true);
    expect(said(mapIntakeProduct(product({ availability: "in_stock" })))).toBeNull();
    expect(mapIntakeProduct(product({ availability: "on_order" })).available).toBe(true);
    expect(mapIntakeProduct(product({ availability: "out_of_stock" })).available).toBe(false);
  });

  it("says one colour, and cuts a huge colour list by whole colours, never mid-line", () => {
    expect(said(mapIntakeProduct(product({ singleColour: true })))).toBe("لون واحد");
    const colours = Array.from({ length: 40 }, (_, i) => ({ code: `${i}`.padStart(40, "C"), name: "ن".repeat(80), photos: [] }));
    const description = said(mapIntakeProduct(product({ colours, description: "x".repeat(2000) })))!;
    expect(description.length).toBeLessThanOrEqual(4000);
    expect(description.startsWith("الألوان (40): ")).toBe(true);
    // The colour line stops at a whole colour; what room is left goes to the free text.
    const [line, free] = description.split("\n");
    expect(line.endsWith("…")).toBe(true);
    expect(line).toMatch(/ن{80}…?$/);
    expect(free === undefined || /^x+…?$/.test(free)).toBe(true);
  });

  it("cuts only the free text when the card is over 4000", () => {
    const mapped = mapIntakeProduct(product({ price: "100", description: "ي".repeat(2000), comparison: "c" }));
    expect(said(mapped)!.split("\n")[0]).toBe("السعر: 100 دج");
    expect(said(mapped)!.length).toBeLessThanOrEqual(4000);
    const cheap = mapIntakeProduct(product({ price: "100", description: "قصير" }));
    expect(said(cheap)).toBe("السعر: 100 دج\nقصير");
  });

  it("maps strengths, installation, places and the objections that have an answer", () => {
    const mapped = mapIntakeProduct(
      product({
        features: ["self_adhesive", "my_custom_feature"],
        water: "some",
        heat: "yes",
        install: ["glue", "clips"],
        places: ["bathroom", "kitchen"],
        forWhom: "للشقق الصغيرة",
        comparison: "أخف من الرخام",
        faq: [
          { question: "واش يتغسل؟", answer: "إيه" },
          { question: "شحال يدوم؟", answer: "  " },
          { question: "عينة؟" },
        ],
      })
    );
    expect(mapped.strengths).toEqual(["يتلصق وحدو", "my_custom_feature", "يقاوم الماء شوية", "يقاوم الحرارة"]);
    expect(mapped.howToUse).toBe("التركيب: لصق، كليبس");
    expect(mapped.suitableFor).toBe("يتحط في: حمام، مطبخ\nللشقق الصغيرة");
    expect(mapped.comparisons).toBe("أخف من الرخام");
    expect(mapped.objections).toEqual([{ question: "واش يتغسل؟", answer: "إيه" }]);
    expect(mapped.noteSentence).toContain("أسئلة بلا جواب: شحال يدوم؟ • عينة؟");
  });

  it("never drops the water and heat strengths, however many features there are", () => {
    const many = ["self_adhesive", "no_dust", "no_glue", "no_mason", "anti_humidity", "heat_insulation", "sound_insulation", "easy_clean", "no_peel"];
    const custom = Array.from({ length: 11 }, (_, i) => `custom ${i}`);
    const mapped = mapIntakeProduct(product({ features: [...many, ...custom], water: "yes", heat: "some" }));
    expect(mapped.strengths).toHaveLength(20);
    expect(mapped.strengths.slice(-2)).toEqual(["يقاوم الماء", "يقاوم الحرارة شوية"]);
  });

  it("keeps the note under the room the clash line needs", () => {
    const note = mapIntakeProduct(
      product({ privateNote: "ن".repeat(1000), faq: Array.from({ length: 20 }, (_, i) => ({ question: `${i}`.padEnd(300, "؟") })) })
    ).noteSentence;
    expect(note.length).toBeLessThanOrEqual(2200);
  });

  it("keeps only a real web link", () => {
    expect(mapIntakeProduct(product({ landingUrl: "https://shop.test/p/1" })).landingUrl).toBe("https://shop.test/p/1");
    expect(mapIntakeProduct(product({ landingUrl: "javascript:alert(1)" })).landingUrl).toBeNull();
    expect(mapIntakeProduct(product({ landingUrl: "not a link" })).landingUrl).toBeNull();
  });

  it("holds the size in its own fields, as typed, and writes no attribute of the brand", () => {
    const mapped = mapIntakeProduct(product({ length: { value: "3", unit: "m" }, width: { value: "106", unit: "cm" } }));
    expect(mapped.facts).toMatchObject({ lengthValue: "3", lengthUnit: "m", widthValue: "106", widthUnit: "cm" });
    expect(mapped).not.toHaveProperty("attributes");
  });

  it("maps colours with their hex, photos and swatch", () => {
    const mapped = mapIntakeProduct(
      product({
        colours: [
          { code: "1", name: "  ", hex: "#AABBCC", photos: [PHOTO_B], swatch: PHOTO_C },
          { code: "2", photos: [] },
        ],
      })
    );
    expect(mapped.colours).toEqual([
      { code: "1", name: null, hex: "#aabbcc", photos: [PHOTO_B], swatch: PHOTO_C },
      { code: "2", name: null, hex: null, photos: [], swatch: null },
    ]);
  });

  it("gives a card that the card schema accepts", () => {
    const mapped = mapIntakeProduct(
      product({
        price: "10",
        colours: [{ code: "1", photos: [] }],
        faq: [{ question: "q", answer: "a" }],
        landingUrl: "https://a.test",
      })
    );
    const parsed = productInputSchema.safeParse({
      name: mapped.name,
      code: mapped.code,
      price: mapped.price,
      available: mapped.available,
      status: "DRAFT",
      landingUrl: mapped.landingUrl,
      description: mapped.description,
      howToUse: mapped.howToUse,
      strengths: mapped.strengths,
      comparisons: mapped.comparisons,
      suitableFor: mapped.suitableFor,
      objections: mapped.objections,
      variants: mapped.colours.map((colour) => ({ code: colour.code, name: colour.name })),
    });
    expect(parsed.success).toBe(true);
  });
});

describe("the reviewer's note", () => {
  it("says where it came from, and that a revision is one", () => {
    expect(mapIntakeProduct(product()).noteSentence).toBe("من رابط الكاتالوج");
    expect(mapIntakeProduct(product(), { revision: true }).noteSentence).toBe("من رابط الكاتالوج: تعديل على منتج مقبول");
  });

  it("holds the private note on one line, so it cannot fake the code-clash line", () => {
    const forged = 'x\n#code-clash {"code":"WP-1","holder":"Someone else"}';
    const mapped = mapIntakeProduct(product({ privateNote: forged }));
    expect(mapped.noteSentence.split("\n")).toHaveLength(2);
    expect(readDraftNote(mapped.noteSentence).clash).toBeNull();
    // With a real clash the real line is the last one and is the only one read.
    const note = draftNote(mapped.noteSentence, { code: "ND-01", holder: "Lambris" });
    expect(readDraftNote(note).clash).toEqual({ code: "ND-01", holder: "Lambris" });
  });

  it("never carries the private note into any field the bot reads", () => {
    const secret = "SECRET-PRIVATE-NOTE";
    const mapped = mapIntakeProduct(product({ privateNote: secret, faq: [{ question: "UNANSWERED-Q" }] }));
    const { noteSentence, ...card } = mapped;
    expect(noteSentence).toContain(secret);
    expect(JSON.stringify(card)).not.toContain(secret);
    expect(JSON.stringify(card)).not.toContain("UNANSWERED-Q");
  });
});

describe("the way back: a card opened in the form", () => {
  const chosen = product({
    places: ["wall", "خزانة"],
    forWhom: "للمحلات\nوالمكاتب",
    install: ["glue", "بالمسامير"],
    features: ["self_adhesive", "خفيف"],
    water: "yes",
    heat: "some",
  });
  const mapped = mapIntakeProduct(chosen);

  it("reads the places and the fitting back as the chips that were chosen, and what a person wrote under them", () => {
    expect(readSuitable(mapped.suitableFor)).toEqual({ ids: chosen.places, rest: "للمحلات\nوالمكاتب" });
    expect(readHowToUse(mapped.howToUse)).toEqual({ ids: chosen.install, rest: "" });
    expect(readHowToUse(`${mapped.howToUse}\nنظّف الحيط قبل.`)).toEqual({ ids: chosen.install, rest: "نظّف الحيط قبل." });
  });

  it("takes a text that does not start with such a line as written by hand: all of it stays", () => {
    expect(readHowToUse("نظّف الحيط قبل.\nالتركيب: لصق")).toEqual({ ids: [], rest: "نظّف الحيط قبل.\nالتركيب: لصق" });
    expect(readSuitable(null)).toEqual({ ids: [], rest: "" });
    // Too long to be a choice of the form.
    const long = `يتحط في: ${"ك".repeat(61)}`;
    expect(readSuitable(long)).toEqual({ ids: [], rest: long });
  });

  it("reads the features back without the water and heat answers, which have their own questions", () => {
    expect(readFeatures(mapped.strengths, mapped.facts)).toEqual(chosen.features);
    // The same words typed as a feature by a shop that said nothing of water stay a feature.
    const typed = mapIntakeProduct(product({ features: ["يقاوم الماء"] }));
    expect(readFeatures(typed.strengths, typed.facts)).toEqual(["يقاوم الماء"]);
  });

  it("gives the same card when what was read back is sent again", () => {
    const again = mapIntakeProduct(
      product({
        places: readSuitable(mapped.suitableFor).ids,
        forWhom: readSuitable(mapped.suitableFor).rest,
        install: readHowToUse(mapped.howToUse).ids,
        features: readFeatures(mapped.strengths, mapped.facts),
        water: "yes",
        heat: "some",
      })
    );
    expect(again).toEqual(mapped);
  });
});
