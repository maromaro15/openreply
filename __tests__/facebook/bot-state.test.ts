import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCustomer, rewriteRequest, withPictureWord } from "../../lib/bot/answer";
import { GeminiError } from "../../lib/ai/gemini";
import { readCustomer } from "../../lib/bot/classify";
import { GUARD_REASONS } from "../../lib/bot/guard";
import { BOT_RESPONSE_SCHEMA, buildSystemInstruction, guardSources, type PromptInput } from "../../lib/bot/prompt";
import { DEFAULT_PERSONA, DEFAULT_PLAYBOOK } from "../../lib/bot/persona";
import { isOrderReady } from "../../lib/bot/persona-store";
import type { OrderDraft } from "../../lib/bot/order";

/**
 * Phase 11 in the bot's answer: the customer's state and order details it
 * reports, one rewrite when the guard refuses a reply, the persona and the
 * order in the prompt, and when an order is ready for a person.
 */
const INPUT: PromptInput = {
  businessName: "Maison Lina",
  pageName: "Lina Outlet",
  instructions: null,
  knowledge: [{ kind: "PRODUCT", title: "Robe Kabyle", content: "S à XL", price: "4500 DA", isActive: true }],
  campaign: { name: "Promo", botContext: "Robe pour les fêtes", landingUrl: "https://shop.example/robe" },
  history: [
    { from: "page", by: "campaign", text: "Salam! Tous les détails ici 👇" },
    { from: "customer", text: "c'est 4000 DA ? mon numéro 0550123456" },
    { from: "page", by: "bot", text: "Le prix est 4500 DA." },
    { from: "page", by: "person", text: "Livraison 48h à Oran." },
  ],
};

const answer = (fields: Record<string, unknown>) => ({
  handoff: false,
  category: "NONE",
  reason: "",
  customer_state: "NEUTRAL",
  order: { product: "", colour: "", quantity: "", wilaya: "", name: "", phone: "", address: "" },
  reply: "",
  ...fields,
});

const generated = (data: unknown) => ({ data, result: { text: "", finishReason: "STOP", usage: null } });

beforeEach(() => {
  vi.stubEnv("GOOGLE_API_KEY", "AIza-test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("what the model reads of the customer", () => {
  it("takes a known state and an order object, whatever it decided", () => {
    expect(readCustomer(answer({ customer_state: "READY_TO_BUY", order: { wilaya: "Oran" } }))).toEqual({
      customerState: "READY_TO_BUY",
      order: { wilaya: "Oran" },
      actions: [],
    });
    expect(readCustomer(answer({ handoff: true, category: "COMPLAINT", customer_state: "ANGRY" })).customerState).toBe("ANGRY");
  });

  it("ignores an unknown state or a malformed order, without costing the answer", () => {
    expect(readCustomer(answer({ customer_state: "EXCITED", order: ["Oran"] }))).toEqual({ customerState: null, order: null, actions: [] });
    expect(readCustomer(null)).toEqual({ customerState: null, order: null, actions: [] });
    expect(readCustomer("text")).toEqual({ customerState: null, order: null, actions: [] });
  });
});

describe("the guard's two sources", () => {
  it("counts the shop's words (knowledge, campaign, the team) apart from the customer and the bot", () => {
    const sources = guardSources(INPUT, ["Robe Kabyle | 4500 DA"]);
    expect(sources.brand).toEqual(
      expect.arrayContaining([
        "Robe Kabyle | 4500 DA",
        "Maison Lina",
        "Robe pour les fêtes",
        "https://shop.example/robe",
        "Salam! Tous les détails ici 👇",
        "Livraison 48h à Oran.",
      ])
    );
    expect(sources.brand).not.toContain("c'est 4000 DA ? mon numéro 0550123456");
    expect(sources.brand).not.toContain("Le prix est 4500 DA.");
    expect(sources.conversation).toEqual(["c'est 4000 DA ? mon numéro 0550123456", "Le prix est 4500 DA."]);
  });
});

describe("the two models (docs/bot-map.md, section 9)", () => {
  const good = generated(answer({ reply: "Le prix est 4500 DA." }));
  const late = () => new GeminiError("Gemini did not answer in time", "unavailable");

  it("asks the pinned chat model first, thinking little, for 12 seconds and once", async () => {
    const generate = vi.fn().mockResolvedValue(good);
    const result = await answerCustomer(INPUT, { generate });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ model: "gemini-3.8-flash", thinking: "low", timeoutMs: 12_000, maxAttempts: 1 });
    expect(result).toMatchObject({ decision: { kind: "reply" }, model: "gemini-3.8-flash", attempts: 1 });
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it("when it does not answer in time, the fallback model answers with what is left of the 45 seconds", async () => {
    const generate = vi.fn().mockRejectedValueOnce(late()).mockResolvedValueOnce(good);
    const result = await answerCustomer(INPUT, { generate });
    const second = generate.mock.calls[1][0];
    expect(second).toMatchObject({ model: "gemini-3.5-flash-lite", thinking: "low", maxAttempts: 1 });
    expect(second.timeoutMs).toBeGreaterThan(30_000);
    expect(second.timeoutMs).toBeLessThanOrEqual(45_000);
    expect(second.systemInstruction).toBe(generate.mock.calls[0][0].systemInstruction);
    expect(result).toMatchObject({ decision: { kind: "reply", text: "Le prix est 4500 DA." }, model: "gemini-3.5-flash-lite", error: null });
  });

  it("a rewrite is asked of the model that answered", async () => {
    const generate = vi
      .fn()
      .mockRejectedValueOnce(late())
      .mockResolvedValueOnce(generated(answer({ reply: "Oui, 4000 DA." })))
      .mockResolvedValueOnce(good);
    const result = await answerCustomer(INPUT, { generate });
    expect(generate.mock.calls.map(([options]) => options.model)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"]);
    expect(result).toMatchObject({ decision: { kind: "reply" }, attempts: 2, model: "gemini-3.5-flash-lite" });
  });

  it("both silent: a handoff that says so, and no model", async () => {
    const generate = vi.fn().mockRejectedValue(late());
    const result = await answerCustomer(INPUT, { generate });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ decision: { kind: "handoff", category: "OTHER", source: "system", detail: "unavailable" }, model: null });
  });

  it("an answer the other model would give the same way is not asked twice", async () => {
    const generate = vi.fn().mockRejectedValue(new GeminiError("Gemini did not return valid JSON", "invalid_response"));
    expect((await answerCustomer(INPUT, { generate })).decision).toMatchObject({ kind: "handoff", detail: "invalid_response" });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("with GEMINI_FALLBACK_MODEL=none, the chat model alone has the 45 seconds; both names can be set", async () => {
    vi.stubEnv("GEMINI_FALLBACK_MODEL", "none");
    const generate = vi.fn().mockRejectedValue(late());
    await answerCustomer(INPUT, { generate });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ model: "gemini-3.8-flash", timeoutMs: 45_000 });

    vi.stubEnv("GEMINI_CHAT_MODEL", "models/gemini-a");
    vi.stubEnv("GEMINI_FALLBACK_MODEL", "gemini-b");
    generate.mockClear();
    await answerCustomer(INPUT, { generate });
    expect(generate.mock.calls.map(([options]) => options.model)).toEqual(["gemini-a", "gemini-b"]);
  });
});

describe("one rewrite when the guard refuses a reply", () => {
  it("asks once, with the reason, and sends the rewritten reply", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce(generated(answer({ reply: "Oui, 4000 DA." })))
      .mockResolvedValueOnce(generated(answer({ reply: "Le prix est 4500 DA.", customer_state: "PRICE_ONLY" })));
    const result = await answerCustomer(INPUT, { generate });
    expect(result.decision).toEqual({ kind: "reply", text: "Le prix est 4500 DA." });
    expect(result.attempts).toBe(2);
    expect(result.customerState).toBe("PRICE_ONLY");
    const retry = generate.mock.calls[1][0];
    expect(retry.contents).toHaveLength(3);
    expect(retry.contents[1]).toEqual({ role: "model", parts: [{ text: expect.stringContaining("4000 DA") }] });
    expect(retry.contents[2].role).toBe("user");
    expect(retry.contents[2].parts[0].text).toContain(GUARD_REASONS.price);
    expect(retry.contents[2].parts[0].text).toContain("4000");
    expect(retry.systemInstruction).toBe(generate.mock.calls[0][0].systemInstruction);
  });

  it("hands off when the rewrite is refused too", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce(generated(answer({ reply: "Oui, 4000 DA." })))
      .mockResolvedValueOnce(generated(answer({ reply: "Pour vous, 3900 DA." })));
    const result = await answerCustomer(INPUT, { generate });
    expect(result.decision).toMatchObject({ kind: "handoff", category: "NOT_IN_KB", source: "guard" });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("keeps the guard's handoff when the rewrite cannot be had", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce(generated(answer({ reply: "Oui, 4000 DA.", customer_state: "PRICE_ONLY" })))
      .mockRejectedValueOnce(new Error("network"));
    const result = await answerCustomer(INPUT, { generate });
    expect(result.decision).toMatchObject({ kind: "handoff", source: "guard" });
    expect(result.customerState).toBe("PRICE_ONLY");
  });

  it("never asks again for the model's own handoff, or for a good reply", async () => {
    const generate = vi.fn().mockResolvedValue(generated(answer({ handoff: true, category: "COMPLAINT", reason: "زعفان" })));
    expect((await answerCustomer(INPUT, { generate })).decision).toMatchObject({ category: "COMPLAINT", source: "model" });
    generate.mockResolvedValue(generated(answer({ reply: "Le prix est 4500 DA, livraison 48h à Oran." })));
    expect((await answerCustomer(INPUT, { generate })).attempts).toBe(1);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("tells the model the detail it must drop", () => {
    expect(rewriteRequest({ kind: "handoff", category: "NOT_IN_KB", reason: GUARD_REASONS.link, source: "guard", detail: "evil.example" })).toContain(
      "evil.example"
    );
  });
});

describe("the persona and the order in the prompt", () => {
  it("puts the persona sections under the strict rules, with the default playbook", () => {
    const text = buildSystemInstruction(INPUT);
    expect(text.indexOf("STRICT RULES")).toBeLessThan(text.indexOf("## WHO YOU ARE"));
    expect(text.indexOf("## WHO YOU ARE")).toBeLessThan(text.indexOf("## KNOWLEDGE BASE"));
    expect(text).toContain(DEFAULT_PLAYBOOK.slice(0, 80));
  });

  it("shows the order details only when the goal collects them", () => {
    const order = { fields: ["WILAYA", "PHONE"] as ("WILAYA" | "PHONE")[], draft: null };
    expect(buildSystemInstruction({ ...INPUT, order })).toContain("## ORDER DETAILS");
    expect(buildSystemInstruction({ ...INPUT, order, persona: { ...DEFAULT_PERSONA, goal: "ANSWER_ONLY" } })).not.toContain(
      "## ORDER DETAILS"
    );
    expect(buildSystemInstruction({ ...INPUT, order: { fields: [], draft: null } })).not.toContain("## ORDER DETAILS");
  });

  it("asks for the customer's state, then the decision, the order, the reply and the pictures", () => {
    expect(BOT_RESPONSE_SCHEMA.propertyOrdering).toEqual(["customer_state", "handoff", "category", "reason", "order", "reply", "actions"]);
    expect(BOT_RESPONSE_SCHEMA.properties.customer_state.enum).toContain("READY_TO_BUY");
    expect(BOT_RESPONSE_SCHEMA.required).toEqual(expect.arrayContaining(["customer_state", "order"]));
  });
});

describe("when an order is ready for a person", () => {
  const complete: OrderDraft = {
    productId: "p1",
    productName: "Papier peint",
    variantCode: null,
    values: { WILAYA: "31 - Oran", PHONE: "0550123456" },
    problems: {},
  };
  const settings = (goal: "SELL" | "ANSWER_ONLY", orderFields: ("WILAYA" | "PHONE")[]) => ({
    persona: { ...DEFAULT_PERSONA, goal },
    orderFields,
  });

  it("when every detail the brand asks for is there", () => {
    expect(isOrderReady(settings("SELL", ["WILAYA", "PHONE"]), "READY_TO_BUY", complete)).toBe(true);
    expect(isOrderReady(settings("SELL", ["WILAYA", "PHONE"]), "READY_TO_BUY", { ...complete, values: { WILAYA: "31 - Oran" } })).toBe(
      false
    );
    expect(isOrderReady(settings("SELL", ["WILAYA", "PHONE"]), "READY_TO_BUY", null)).toBe(false);
  });

  it("as soon as the customer is ready to buy, when the bot collects nothing", () => {
    expect(isOrderReady(settings("ANSWER_ONLY", ["WILAYA"]), "READY_TO_BUY", null)).toBe(true);
    expect(isOrderReady(settings("ANSWER_ONLY", ["WILAYA"]), "HESITANT", complete)).toBe(false);
    expect(isOrderReady(settings("SELL", []), "READY_TO_BUY", null)).toBe(true);
  });
});

describe("an empty reply next to pictures", () => {
  const pictures = [{ type: "send_colours", product: "كورنيار", colours: [] }];
  it("gets a short word, so the pictures go out instead of a person being called", () => {
    expect(withPictureWord({ handoff: false, reply: "", actions: pictures }, false)).toMatchObject({ reply: "تفضل.", actions: pictures });
    expect(withPictureWord({ handoff: false, reply: "  ", actions: [{ type: "compare", products: ["A", "B"] }] }, true)).toMatchObject({ reply: "Voilà." });
  });
  it("the colours' list too: the code writes it after the word", () => {
    expect(withPictureWord({ handoff: false, reply: "", actions: [{ type: "list_colours", product: "كورنيار" }] }, false)).toMatchObject({ reply: "تفضل." });
  });
  it("the delivery lines too, only when a company is connected", () => {
    const track = { handoff: false, reply: "", actions: [{ type: "track_parcel" }] };
    expect(withPictureWord(track, false, true)).toMatchObject({ reply: "تفضل." });
    expect(withPictureWord(track, false)).toBe(track);
  });
  it("stays as it is otherwise: words already, no pictures, or a handoff", () => {
    for (const output of [
      { handoff: false, reply: "مليح.", actions: pictures },
      { handoff: false, reply: "", actions: [] },
      { handoff: true, reply: "", actions: pictures },
    ]) {
      expect(withPictureWord(output, false)).toBe(output);
    }
  });
});
