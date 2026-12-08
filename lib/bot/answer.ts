/**
 * One bot answer: prompt, Gemini, then the code's decision. Shared by the
 * Messenger worker and the "try the bot" box, which sends nothing.
 *
 * Any failure of the AI service ends in a handoff, never in silence and
 * never in a guess.
 */
import { getGeminiChatModel, getGeminiFallbackModel, getGoogleApiKey } from "@/lib/ai/env";
import { GeminiError, generateJson, type GenerateOptions } from "@/lib/ai/gemini";
import { decide, readCustomer, SYSTEM_REASONS, type BotDecision } from "./classify";
import { checkReply, type GuardSources } from "./guard";
import { chooseText, measureAnswer, namesProduct, readMeasure, suitsQuestion, type Measured, type MeasureProduct } from "./measure";
import { knowledgeTexts } from "./knowledge";
import type { CustomerStateValue } from "./persona";
import { botResponseSchema, buildBotRequest, guardSources, type PromptInput } from "./prompt";
import { applyCorrections } from "@/lib/voice/select";

/** The model's JSON with the brand's dictionary applied to its reply, before the guard reads it. */
export function correctedOutput(data: unknown, input: Pick<PromptInput, "voice">): unknown {
  const corrections = input.voice?.corrections ?? [];
  if (corrections.length === 0 || !data || typeof data !== "object" || Array.isArray(data)) return data;
  const output = data as Record<string, unknown>;
  return typeof output.reply === "string" ? { ...output, reply: applyCorrections(output.reply, corrections) } : data;
}

/**
 * An empty reply next to pictures or the colours' list it asked for: a short word instead, so the
 * pictures go out rather than a person being called (production, 2026-12-03:
 * «إيه» to «نبعثلك التصاور؟», and the model wrote nothing).
 */
export function withPictureWord(data: unknown, french: boolean, delivery = false): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const output = data as Record<string, unknown>;
  // The delivery lines only when a company is connected: else nothing would follow the word.
  const sent = delivery ? [...ACTIONS_SENT, "delivery_price", "track_parcel"] : ACTIONS_SENT;
  const pictures = Array.isArray(output.actions) && output.actions.some((action) => sent.includes((action as { type?: unknown } | null)?.type as string));
  if (output.handoff === true || !pictures || (typeof output.reply === "string" && output.reply.trim())) return data;
  return { ...output, reply: french ? PICTURE_WORD.fr : PICTURE_WORD.ar };
}

const ACTIONS_SENT = ["list_colours", "send_colours", "send_photos", "compare", "send_location"];

/** The short word of an empty reply next to an action: the shop's address and the delivery lines go out without it (lib/bot/branches.ts, lib/delivery/bot.ts). */
export const PICTURE_WORD = { ar: "تفضل.", fr: "Voilà." } as const;

export interface BotAnswer {
  decision: BotDecision;
  /** What the model read of the customer, even when it handed off. */
  customerState: CustomerStateValue | null;
  order: Record<string, unknown> | null;
  /** Pictures or comparisons the model asked for, unchecked. */
  actions: unknown[];
  /** The model's JSON as it came (the rewrite's, after one), for the "try the bot" box. */
  modelOutput: unknown;
  /** Why the AI call failed, when it did. */
  error: string | null;
  /** 2 when the guard refused the first reply and the model was asked to rewrite it. */
  attempts: number;
  /** The model that wrote the answer: the fallback one when the chat model did not answer in time. Null when none did. */
  model: string | null;
  /** Time spent waiting for the models, in milliseconds. */
  ms: number;
  /** What the calculator made of the model's `measure` (./measure.ts), when it gave one. */
  measured?: Measured;
}

/** The catalog for the calculator: on when given (`measure` in the prompt input). */
export type Calculator = {
  products: MeasureProduct[];
  /** The products the model was shown in full: a name is looked for there first. */
  preferred?: string[];
  /** The buyer writes French: the fixed sentences are in French. */
  french: boolean;
  /**
   * The post's models, before the buyer chose one (lib/catalog/models.ts):
   * which one is asked before any price, `asked` times so far.
   */
  choose?: { productIds: string[]; asked: number };
};

/** Categories the calculator never overrides: a person must answer them. */
const KEPT_HANDOFFS = new Set(["WHOLESALE_ORDER", "COMPLAINT", "OTHER"]);

/**
 * The answer when the model gave a `measure`: the code's sentence, then what
 * the model could answer of the rest (passed by the guard), or the owner
 * asked about the card. Null: no measure, or a handoff that must stand.
 */
const record = (data: unknown) => (data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {});

/** What the model answered of the rest, kept before the code's sentence: without a digit, and passed by the guard. */
function keptWords(output: Record<string, unknown>, sources: GuardSources): string {
  const said = typeof output.reply === "string" ? output.reply.trim() : "";
  // Without a digit: a count or a price of its own beside the code's could contradict it.
  return said && !/\p{Nd}/u.test(said) && !checkReply(said, sources) ? said : "";
}

/**
 * Before the buyer chose one of the post's models: which one, in the code's
 * words, when the model raised choose_model, measured one of them, or wrote
 * one of their prices (decision 10). Asked twice already: a person answers.
 */
function postChoice(data: unknown, calculator: Calculator, sources: GuardSources) {
  const choose = calculator.choose;
  if (!choose) return null;
  const output = record(data);
  if (output.handoff === true && KEPT_HANDOFFS.has(String(output.category))) return null;
  const models = choose.productIds.flatMap((id) => calculator.products.filter((product) => product.id === id));
  const measured = readMeasure(data)?.product;
  const said = typeof output.reply === "string" ? output.reply : "";
  const numbers = said.match(/\d[\d\s.,]*\d|\d/g)?.map((number) => number.replace(/\D/g, "")) ?? [];
  const priced = models.some((model) => model.calc?.price && numbers.includes(model.calc.price.replace(/\D/g, "")));
  if (output.choose_model !== true && !priced && !(measured && models.some((model) => namesProduct(model, measured)))) return null;
  if (choose.asked >= 2) {
    const decision: BotDecision = { kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.modelUnclear, source: "system" };
    return { decision, modelOutput: data };
  }
  const kept = keptWords(output, sources);
  const text = [kept, chooseText(models, { french: calculator.french, post: true })].filter(Boolean).join("\n");
  const measuredChoice: Measured = { kind: "choose", productIds: models.map((model) => model.id) };
  return { decision: { kind: "reply", text } as BotDecision, measured: measuredChoice, modelOutput: data };
}

function measuredAnswer(data: unknown, calculator: Calculator, input: PromptInput, sources: GuardSources) {
  const output = record(data);
  if (output.handoff === true && KEPT_HANDOFFS.has(String(output.category))) return null;
  const measured = measureAnswer(data, { ...calculator, heard: input.history.map((message) => message.text) });
  if (!measured) return null;
  const kept = keptWords(output, sources);
  // The code's sentence first: the model's words after it often end with a question.
  const reply = (text: string): BotDecision => ({ kind: "reply", text: [text, kept].filter(Boolean).join("\n") });
  if (measured.kind === "reply") {
    // A total with nothing else to say: whether it suits them, before the order details.
    const text = measured.quote.kind === "computed" && !kept ? `${measured.text} ${suitsQuestion(calculator.french)}` : measured.text;
    return { decision: reply(text), measured, modelOutput: data };
  }
  if (measured.kind === "choose") {
    const products = measured.productIds.flatMap((id) => calculator.products.filter((product) => product.id === id));
    return { decision: reply(chooseText(products, { french: calculator.french, post: false })), measured, modelOutput: data };
  }
  // The card cannot say: the owner is asked about it, like any question the catalog does not answer.
  const decision: BotDecision = { kind: "handoff", category: "NOT_IN_KB", reason: measured.why, source: "model", ...(kept ? { partial: kept } : {}) };
  return { decision, measured, modelOutput: { ...output, ask_shop: { question: "", product: measured.productName, colour: "", same_as: 0 } } };
}

/** The chat model gets this long to answer; then the fallback model is asked. */
export const CHAT_FIRST_TIMEOUT_MS = 12_000;
/** The customer never waits longer than this for one answer, both models together. */
export const CHAT_TIMEOUT_MS = 45_000;

type ChatOptions = GenerateOptions & { responseSchema: Record<string, unknown> };

/**
 * One answer from the models, each call timed in the log. The chat model
 * first, thinking little: its default thinking alone took 11 to 44 seconds
 * (docs/bot-map.md, section 9). When it does not answer in time, or Google
 * is down or over quota for it, the fallback model answers with what is left
 * of the 45 seconds.
 */
async function generateChat(generate: typeof generateJson, options: ChatOptions): Promise<{ data: unknown; model: string }> {
  const started = Date.now();
  const ask = async (model: string, timeoutMs: number) => {
    const from = Date.now();
    const seconds = () => ((Date.now() - from) / 1000).toFixed(1);
    try {
      const out = await generate({ ...options, model, timeoutMs, maxAttempts: 1 });
      const usage = out.result?.usage;
      console.log(
        `[Bot] ${model} answered in ${seconds()}s (prompt ${usage?.promptTokens ?? "?"}, out ${usage?.outputTokens ?? "?"}, thoughts ${usage?.thoughtsTokens ?? 0})`
      );
      return { data: out.data, model };
    } catch (error) {
      console.warn(`[Bot] ${model} gave no answer after ${seconds()}s: ${error instanceof GeminiError ? error.kind : "error"}`);
      throw error;
    }
  };
  const fallback = getGeminiFallbackModel();
  if (!fallback || fallback === options.model) return ask(options.model, CHAT_TIMEOUT_MS);
  try {
    return await ask(options.model, CHAT_FIRST_TIMEOUT_MS);
  } catch (error) {
    // A refused request or an answer that cannot be used would be the same from the other model.
    if (!(error instanceof GeminiError) || !error.retryable) throw error;
    return ask(fallback, Math.max(1_000, CHAT_TIMEOUT_MS - (Date.now() - started)));
  }
}

/** What the model is told when the guard refused its reply: once, then a person answers. */
export function rewriteRequest(decision: Extract<BotDecision, { kind: "handoff" }>): string {
  const what = decision.detail ? `${decision.reason} (${decision.detail})` : decision.reason;
  return [
    `Your reply was not sent: ${what}`,
    "Write it again without that, using only the knowledge base, the catalog and the shop's instructions, or hand off.",
    "Answer with the same JSON.",
  ].join(" ");
}

export async function answerCustomer(
  input: PromptInput,
  { generate = generateJson, calculator }: { generate?: typeof generateJson; calculator?: Calculator } = {}
): Promise<BotAnswer> {
  if (!getGoogleApiKey()) {
    return {
      decision: { kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.aiMissing, source: "system" },
      customerState: null,
      order: null,
      actions: [],
      modelOutput: null,
      error: "missing_key",
      attempts: 0,
      model: null,
      ms: 0,
    };
  }

  const request = buildBotRequest(input);
  const options: ChatOptions = {
    model: getGeminiChatModel(),
    systemInstruction: request.systemInstruction,
    contents: request.contents,
    responseSchema: botResponseSchema(input),
    thinking: "low",
  };

  const sources = guardSources(input, knowledgeTexts(input.knowledge));
  const started = Date.now();
  try {
    const first = await generateChat(generate, options);
    const data = withPictureWord(correctedOutput(first.data, input), calculator?.french ?? false, Boolean(input.delivery));
    // Which of the post's models, before any price or total of one of them.
    const chose = calculator ? postChoice(data, calculator, sources) : null;
    if (chose) {
      // No pictures of the model's own: the models' cards follow the question.
      const read = { ...readCustomer(data), actions: [] };
      return { ...chose, ...read, error: null, attempts: 1, model: first.model, ms: Date.now() - started };
    }
    // The buyer's sizes: the code computes and writes, the model's own reply is only what it adds.
    const measured = calculator && input.measure ? measuredAnswer(data, calculator, input, sources) : null;
    if (measured) {
      return { ...measured, ...readCustomer(data), error: null, attempts: 1, model: first.model, ms: Date.now() - started };
    }
    const decision = decide(data, sources);
    if (decision.kind === "handoff" && decision.source === "guard") {
      // One chance to rewrite, told why; refused again, a person answers.
      try {
        const retried = await generateChat(generate, {
          ...options,
          // The model that answered writes it again: no second wait for one that did not.
          model: first.model,
          contents: [
            ...options.contents,
            { role: "model", parts: [{ text: JSON.stringify(data) }] },
            { role: "user", parts: [{ text: rewriteRequest(decision) }] },
          ],
        });
        const retry = correctedOutput(retried.data, input);
        return {
          decision: decide(retry, sources),
          ...readCustomer(retry),
          modelOutput: retry,
          error: null,
          attempts: 2,
          model: retried.model,
          ms: Date.now() - started,
        };
      } catch {
        // The rewrite could not be had: the guard's handoff stands.
        return { decision, ...readCustomer(data), modelOutput: data, error: null, attempts: 2, model: first.model, ms: Date.now() - started };
      }
    }
    return { decision, ...readCustomer(data), modelOutput: data, error: null, attempts: 1, model: first.model, ms: Date.now() - started };
  } catch (error) {
    const kind = error instanceof GeminiError ? error.kind : "unavailable";
    const reason =
      kind === "missing_key"
        ? SYSTEM_REASONS.aiMissing
        : kind === "blocked"
          ? SYSTEM_REASONS.aiBlocked
          : kind === "invalid_response"
            ? SYSTEM_REASONS.invalidAnswer
            : SYSTEM_REASONS.aiUnavailable;
    return {
      decision: { kind: "handoff", category: "OTHER", reason, source: "system", detail: kind },
      customerState: null,
      order: null,
      actions: [],
      modelOutput: null,
      error: error instanceof Error ? `${kind}: ${error.message}` : kind,
      attempts: 1,
      model: null,
      ms: Date.now() - started,
    };
  }
}
