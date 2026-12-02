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
  { generate = generateJson }: { generate?: typeof generateJson } = {}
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
    const data = correctedOutput(first.data, input);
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
