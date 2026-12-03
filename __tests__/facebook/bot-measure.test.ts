import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCustomer, type Calculator } from "../../lib/bot/answer";
import { SYSTEM_REASONS } from "../../lib/bot/classify";
import { chooseText, isPostChoice, measureAnswer, readMeasure } from "../../lib/bot/measure";
import { botResponseSchema, buildSystemInstruction, type PromptInput } from "../../lib/bot/prompt";
import { questionHtml } from "../../lib/questions/ask";

/**
 * The calculator in the bot's answer (docs/plan-calculator.md): the model
 * reads the buyer's sizes into `measure`, the code computes and writes the
 * sentence, and a card that cannot say goes to the shop owner.
 */
const ROLL = {
  price: "19500",
  priceUnit: "roll",
  lengthValue: "15",
  lengthUnit: "m",
  widthValue: "90",
  widthUnit: "cm",
  sellBy: null,
  qtyPerUnit: null,
};
const CARTON = { ...ROLL, price: "8500", priceUnit: "carton", lengthValue: "91", widthValue: "12" };
const PRODUCTS: Calculator["products"] = [
  { id: "p9", name: "طابي مضاد الانزلاق", code: "ND-09", calc: ROLL },
  { id: "p14", name: "باركي اللاصق", code: "ND-14", calc: CARTON },
  {
    id: "a",
    name: "مربعات لاصقة",
    code: "ND-02",
    calc: { ...ROLL, price: "650", priceUnit: "piece", lengthValue: "70", lengthUnit: "cm", widthValue: "70" },
  },
  {
    id: "b",
    name: "مربعات لاصقة",
    code: null,
    calc: { ...ROLL, price: "700", priceUnit: "piece", lengthValue: "50", lengthUnit: "cm", widthValue: "70" },
  },
];
const CALCULATOR: Calculator = { products: PRODUCTS, french: false };

const input = (said: string): PromptInput => ({
  businessName: "Nova Deco",
  pageName: "Nova Deco",
  instructions: null,
  knowledge: [],
  campaign: null,
  history: [{ from: "customer", text: said }],
  catalogSection: "## PRODUCT CATALOG\n…",
  measure: true,
});

const answer = (fields: Record<string, unknown>) => ({
  handoff: false,
  category: "NONE",
  reason: "",
  customer_state: "INTERESTED",
  order: {},
  reply: "",
  ...fields,
});
const measure = (fields: Record<string, string>) => ({ product: "", count: "", length: "", width: "", area: "", ...fields });
const generated = (data: unknown) => vi.fn().mockResolvedValue({ data, result: { text: "", finishReason: "STOP", usage: null } });

beforeEach(() => vi.stubEnv("GOOGLE_API_KEY", "AIza-test"));
afterEach(() => vi.unstubAllEnvs());

describe("the calculator in the bot's answer", () => {
  it("the code's sentence goes out, not the model's", async () => {
    const generate = generated(answer({ measure: measure({ product: "طابي مضاد الانزلاق", length: "8.3", width: "6.3" }) }));
    const result = await answerCustomer(input("الأرض 8.3 على 6.3 شحال يلزمني؟"), { generate, calculator: CALCULATOR });
    expect(result.decision).toEqual({
      kind: "reply",
      // Then whether it suits them, before any order detail (2026-12-03).
      text: "على حساب 8.3 × 6.3 متر، يلزمك 5 رولوات: 10 شرائط تاع 6.3 متر، وكل رولو يعطي زوج شرائط. المجموع 97500 دج. يناسبك؟",
    });
    expect(result.attempts).toBe(1);
  });

  it("asks whether it suits them only when the model said nothing else", async () => {
    const french = await answerCustomer(input("8.3 sur 6.3 ?"), {
      generate: generated(answer({ measure: measure({ product: "ND-09", length: "8.3", width: "6.3" }) })),
      calculator: { ...CALCULATOR, french: true },
    });
    expect(french.decision).toMatchObject({ text: expect.stringMatching(/Total : 97500 DA\. Ça vous convient \?$/) });
    // The model asks the next order detail of a decided customer: no second question.
    const next = "من أنهي ولاية راك؟";
    const decided = await answerCustomer(input("نحب نطلب، الأرض 8.3 على 6.3"), {
      generate: generated(answer({ reply: next, measure: measure({ product: "ND-09", length: "8.3", width: "6.3" }) })),
      calculator: CALCULATOR,
    });
    expect(decided.decision).toMatchObject({ text: expect.stringMatching(/المجموع 97500 دج\.\nمن أنهي ولاية راك؟$/) });
    expect(JSON.stringify(decided.decision)).not.toContain("يناسبك");
  });

  it("asks which reading of a number without a unit", async () => {
    const generate = generated(answer({ measure: measure({ product: "ND-09", length: "83", width: "63" }) }));
    const result = await answerCustomer(input("طولها83 وعرضها 63"), { generate, calculator: CALCULATOR });
    expect(result.decision).toEqual({ kind: "reply", text: "تقصد 8.3 متر على 6.3 متر، ولا 83 سم على 63 سم؟" });
  });

  it("keeps what the model answered of the rest, never its own count", async () => {
    const extra = "التوصيل لكل الولايات.";
    const withWords = generated(answer({ reply: extra, measure: measure({ product: "ND-09", length: "8.3", width: "6.3" }) }));
    const said = input("8.3 على 6.3، وتوصلو لوهران؟");
    const knowing = { ...said, instructions: extra };
    expect((await answerCustomer(knowing, { generate: withWords, calculator: CALCULATOR })).decision).toMatchObject({
      text: expect.stringMatching(/^على حساب 8\.3.*\nالتوصيل لكل الولايات\.$/),
    });
    const counting = generated(answer({ reply: "يلزمك 4 رولوات.", measure: measure({ product: "ND-09", length: "8.3", width: "6.3" }) }));
    expect((await answerCustomer(said, { generate: counting, calculator: CALCULATOR })).decision).toMatchObject({
      text: expect.stringMatching(/^على حساب/),
    });
  });

  it("a card that cannot say: the owner is asked, with the line for them", async () => {
    const generate = generated(answer({ measure: measure({ product: "باركي اللاصق", length: "4.2", width: "3.5" }) }));
    const result = await answerCustomer(input("البيت 4.2 على 3.5"), { generate, calculator: CALCULATOR });
    expect(result.decision).toEqual({
      kind: "handoff",
      category: "NOT_IN_KB",
      reason: "البطاقة ما فيهاش شحال في الكرطون: زيدها باش البوت يحسب وحدو.",
      source: "model",
    });
    expect(result.modelOutput).toMatchObject({ ask_shop: { product: "باركي اللاصق", same_as: 0 } });
    expect(
      questionHtml(
        { productName: "باركي اللاصق", colour: null, category: null },
        "البيت 4.2 على 3.5",
        undefined,
        result.measured?.kind === "owner" ? result.measured.why : ""
      )
    ).toContain("ℹ️ البطاقة ما فيهاش شحال في الكرطون");
  });

  it("a wholesale handoff stands, a custom order does not", async () => {
    const sizes = measure({ product: "ND-09", length: "8.3", width: "6.3" });
    const wholesale = generated(answer({ handoff: true, category: "WHOLESALE_ORDER", reason: "جملة", measure: sizes }));
    expect((await answerCustomer(input("8.3 على 6.3 بالجملة"), { generate: wholesale, calculator: CALCULATOR })).decision).toMatchObject({
      kind: "handoff",
      category: "WHOLESALE_ORDER",
    });
    const custom = generated(answer({ handoff: true, category: "CUSTOM_ORDER", reason: "على المقاس", measure: sizes }));
    expect((await answerCustomer(input("8.3 على 6.3"), { generate: custom, calculator: CALCULATOR })).decision).toMatchObject({ kind: "reply" });
  });

  it("a name two different cards share: which one, with each one's size and price", async () => {
    const generate = generated(answer({ measure: measure({ product: "مربعات لاصقة", length: "4", width: "2.8" }) }));
    const result = await answerCustomer(input("الحيط 4 على 2.8 بالمربعات"), { generate, calculator: CALCULATOR });
    expect(result.measured).toEqual({ kind: "choose", productIds: ["a", "b"] });
    expect(result.decision).toEqual({
      kind: "reply",
      text: "عندنا زوج موديلات بهذا الاسم: مربعات لاصقة (70 سم × 70 سم، 650 دج للحبة)، ومربعات لاصقة (50 سم × 70 سم، 700 دج للحبة). أنهي تحب؟",
    });
  });

  it("no measure, or the calculator off: the answer as before", async () => {
    const generate = generated(answer({ reply: "مرحبا" }));
    expect((await answerCustomer(input("سلام"), { generate, calculator: CALCULATOR })).decision).toEqual({ kind: "reply", text: "مرحبا" });
    const sizes = generated(answer({ reply: "", measure: measure({ product: "ND-09", length: "8.3", width: "6.3" }) }));
    expect((await answerCustomer(input("8.3 على 6.3"), { generate: sizes })).measured).toBeUndefined();
  });
});

describe("a post with several models", () => {
  const POST: Calculator = { ...CALCULATOR, choose: { productIds: ["a", "b"], asked: 0 } };
  const QUESTION =
    "عندنا زوج موديلات في هذا المنشور: مربعات لاصقة (70 سم × 70 سم، 650 دج للحبة)، ومربعات لاصقة (50 سم × 70 سم، 700 دج للحبة). أنهي تحب؟";

  it("the model raised choose_model: the code's question, with each model's size and price", async () => {
    const generate = generated(answer({ choose_model: true, reply: "" }));
    const result = await answerCustomer(input("شحال السعر؟"), { generate, calculator: POST });
    expect(result.decision).toEqual({ kind: "reply", text: QUESTION });
    expect(result.measured).toEqual({ kind: "choose", productIds: ["a", "b"] });
    expect(isPostChoice(QUESTION)).toBe(true);
  });

  it("one model's price, or a total for one, before the choice: the question instead", async () => {
    const price = generated(answer({ reply: "السعر 650 دج للحبة." }));
    expect((await answerCustomer(input("شحال السعر؟"), { generate: price, calculator: POST })).decision).toEqual({ kind: "reply", text: QUESTION });
    const total = generated(answer({ measure: measure({ product: "ND-02", length: "4", width: "2.8" }) }));
    expect((await answerCustomer(input("الحيط 4 على 2.8"), { generate: total, calculator: POST })).decision).toEqual({
      kind: "reply",
      text: QUESTION,
    });
  });

  it("what is not about one model is answered as usual", async () => {
    const generate = generated(answer({ reply: "نوصلو لكل الولايات." }));
    const said = { ...input("توصلو لوهران؟"), instructions: "نوصلو لكل الولايات." };
    expect((await answerCustomer(said, { generate, calculator: POST })).decision).toEqual({ kind: "reply", text: "نوصلو لكل الولايات." });
  });

  it("asked twice already: a person answers", async () => {
    const generate = generated(answer({ choose_model: true }));
    const result = await answerCustomer(input("شحال؟"), { generate, calculator: { ...POST, choose: { productIds: ["a", "b"], asked: 2 } } });
    expect(result.decision).toEqual({ kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.modelUnclear, source: "system" });
  });

  it("choose_model only in the schema while no model is chosen, and the models in the prompt", () => {
    const models = { names: ["مربعات لاصقة (ND-02)", "مربعات لاصقة"], chosen: null };
    expect(botResponseSchema({ models }).properties).toHaveProperty("choose_model");
    expect(botResponseSchema({ models: { ...models, chosen: "مربعات لاصقة (ND-02)" } }).properties).not.toHaveProperty("choose_model");
    expect(buildSystemInstruction({ ...input("x"), models })).toContain("set choose_model to true");
    expect(buildSystemInstruction({ ...input("x"), models: { ...models, chosen: "مربعات لاصقة (ND-02)" } })).toContain(
      "The customer chose «مربعات لاصقة (ND-02)»"
    );
  });
});

describe("what the model is asked for", () => {
  it("measure in the schema and its section in the prompt, only when on", () => {
    expect(botResponseSchema({ measure: true }).properties).toHaveProperty("measure");
    expect(botResponseSchema({}).properties).not.toHaveProperty("measure");
    expect(buildSystemInstruction(input("x"))).toContain("## QUANTITIES AND TOTALS");
    expect(buildSystemInstruction({ ...input("x"), measure: false })).not.toContain("## QUANTITIES AND TOTALS");
    expect(buildSystemInstruction(input("x"))).toContain(
      "How much of a catalog product a customer needs for their wall, floor or room is not a custom order."
    );
  });

  it("reads measure leniently: nothing without a product and a number", () => {
    expect(readMeasure({ measure: measure({ product: "ND-09" }) })).toBeNull();
    expect(readMeasure({ measure: "8.3" })).toBeNull();
    expect(readMeasure({})).toBeNull();
    expect(
      measureAnswer({ measure: measure({ product: "غير موجود", length: "4" }) }, { products: PRODUCTS, heard: ["4"], french: false })
    ).toBeNull();
  });

  it("the which-model question in French", () => {
    expect(chooseText(PRODUCTS.slice(2), { french: true, post: true })).toBe(
      "Nous avons 2 modèles dans cette publication : مربعات لاصقة (70 cm × 70 cm, 650 DA) ; مربعات لاصقة (50 cm × 70 cm, 700 DA). Lequel voulez-vous ?"
    );
  });
});
