import { describe, expect, it } from "vitest";
import type { CalcCard } from "@/lib/catalog/calc";
import { chosenModel, postModels } from "@/lib/catalog/models";
import type { CatalogProduct } from "@/lib/catalog/prompt";

/** Which of a post's models the buyer means: the code decides (docs/plan-calculator.md, 7.3). */
const card = (lengthValue: string, widthValue: string): CalcCard => ({
  price: "650",
  priceUnit: "piece",
  lengthValue,
  lengthUnit: "cm",
  widthValue,
  widthUnit: "cm",
  sellBy: null,
  qtyPerUnit: null,
});
const product = (id: string, name: string, code: string | null, calc: CalcCard): CatalogProduct => ({
  id,
  name,
  code,
  price: calc.price,
  available: true,
  landingUrl: null,
  description: null,
  howToUse: null,
  attributes: {},
  strengths: [],
  comparisons: null,
  suitableFor: null,
  objections: [],
  variants: [],
  related: [],
  calc,
});
const BIG = product("a", "مربعات لاصقة 70×70", "ND-02", card("70", "70"));
const SMALL = product("b", "مربعات لاصقة 50×70", null, card("50", "70"));
const MODELS = [BIG, SMALL];
const said = (...texts: string[]) => texts.map((text) => ({ text, photoIds: [] }));

describe("the model the buyer chose", () => {
  it("none yet: a price question names no model", () => {
    expect(chosenModel(MODELS, said("شحال السعر؟"))).toBeNull();
  });

  it("by its code, its name, or a «نحب هذا» tap", () => {
    expect(chosenModel(MODELS, said("نحب ND-02"))).toBe("a");
    for (const text of ["nd02", "ND 2", "شحال nd-2؟"]) expect(chosenModel(MODELS, said(text))).toBe("a");
    expect(chosenModel(MODELS, said("👍 نحب هذا: مربعات لاصقة 50×70"))).toBe("b");
  });

  it("by its size, in centimetres or metres, either way round", () => {
    expect(chosenModel(MODELS, said("نحب لي 50 على 70"))).toBe("b");
    expect(chosenModel(MODELS, said("70 سم على 50 سم"))).toBe("b");
    expect(chosenModel(MODELS, said("0.7 م × 0.7 م"))).toBe("a");
    // One size only fits both: nothing chosen.
    expect(chosenModel(MODELS, said("عرض 70"))).toBeNull();
  });

  it("by a photo known for sure", () => {
    expect(chosenModel(MODELS, [{ text: "", photoIds: ["b"] }])).toBe("b");
    expect(chosenModel(MODELS, [{ text: "", photoIds: ["a", "b"] }])).toBeNull();
  });

  it("the newest message that points at one wins", () => {
    expect(chosenModel(MODELS, said("ND-02", "لا، نحب 50 على 70", "شحال؟"))).toBe("b");
  });

  it("two models with the same name: the tap's own product", () => {
    const twins = [product("x", "مربعات لاصقة", "ND-02", card("70", "70")), product("y", "مربعات لاصقة", null, card("50", "70"))];
    const tap = said("👍 نحب هذا: مربعات لاصقة");
    expect(chosenModel(twins, tap)).toBeNull();
    expect(chosenModel(twins, tap, "y")).toBe("y");
    // A tap on an older message is not this turn's.
    expect(chosenModel(twins, [...tap, ...said("شحال؟")], "y")).toBeNull();
  });
});

describe("a post's models in a conversation", () => {
  const ids = MODELS.map((model) => model.id);
  it("one model or none: nothing to choose", () => {
    expect(
      postModels(
        ["a"],
        MODELS,
        said("شحال؟").map((m) => ({ from: "customer" as const, ...m }))
      )
    ).toBeNull();
  });

  it("before the choice: every model's card, and the times the question was asked", () => {
    const post = postModels(ids, MODELS, [
      { from: "customer", text: "شحال السعر؟" },
      { from: "page", text: "عندنا زوج موديلات في هذا المنشور: … أنهي تحب؟" },
      { from: "customer", text: "شحال؟" },
    ]);
    expect(post).toEqual({
      chosen: null,
      cardIds: ["a", "b"],
      prompt: { names: ["مربعات لاصقة 70×70 (ND-02)", "مربعات لاصقة 50×70"], chosen: null },
      choose: { productIds: ["a", "b"], asked: 1 },
    });
  });

  it("a code in the first message: that model at once, never «أنهي تحب؟»", () => {
    const post = postModels(ids, MODELS, [{ from: "customer", text: "شحال nd 2؟" }]);
    expect(post).toMatchObject({ chosen: "a", cardIds: ["a"], prompt: { chosen: "مربعات لاصقة 70×70 (ND-02)" }, choose: undefined });
  });

  it("after it: that model alone, and no question", () => {
    const post = postModels(ids, MODELS, [{ from: "customer", text: "نحب 50 على 70" }]);
    expect(post).toMatchObject({ chosen: "b", cardIds: ["b"], prompt: { chosen: "مربعات لاصقة 50×70" }, choose: undefined });
  });
});
