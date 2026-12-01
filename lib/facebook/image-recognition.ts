/**
 * A customer's photo, read in its own job (PLAN.md 6.13): downloaded at once
 * (Messenger's links are temporary), then read in two steps. First what it
 * is, the codes written on it (looked up in the brand's catalog) and which
 * of the brand's products it could show; then, when no code settles it, the
 * pictures of those products. The result is kept on the message with what
 * the reading cost; the bot waits for it, then answers, asks, or hands off.
 *
 * The photo itself is never stored.
 */
import type { Job } from "bullmq";
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { getGoogleApiKey } from "@/lib/ai/env";
import { GeminiError, generateJson } from "@/lib/ai/gemini";
import { downloadCustomerImage, ImageDownloadError } from "@/lib/ai/image-download";
import {
  getGeminiVisionModel,
  getImageMatchMaxCandidates,
  MAX_LISTED_PRODUCTS,
  matchProductImage,
  readImageCodes,
  type ImageInput,
} from "@/lib/ai/vision";
import { findByCodeKey } from "@/lib/catalog/products";
import {
  recognitionFromImageMatch,
  recognitionFromKind,
  recognizeFromCodes,
  type Recognition,
} from "@/lib/catalog/recognize";
import { FB_RECOGNIZE_JOB, getFacebookQueue, recognizeJobId, type FacebookRecognizeJob } from "./queue";

export const IMAGE = "image";
const RECOGNIZE_ATTEMPTS = 3;

/**
 * What reading one photo cost, as Google counted it: the real numbers, to
 * price with the rates of the day. Thinking is billed as output, on top of
 * `outputTokens`.
 */
export interface ImageUsage {
  model: string;
  requests: number;
  promptTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
}

export type ImageAnalysis =
  | { status: "PENDING" }
  | {
      status: "DONE";
      recognition: Recognition;
      usage?: ImageUsage;
      /** The question the bot itself sent about this photo: «تقصد…؟», or the code written in the post. */
      asked?: "confirm" | "code";
    }
  | { status: "FAILED"; error: string };

/** The stored JSON, read tolerantly: anything unknown is no analysis. */
export function parseImageAnalysis(value: unknown): ImageAnalysis | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { status, recognition, error, usage, asked } = value as Record<string, unknown>;
  if (status === "PENDING") return { status };
  if (status === "FAILED") return { status, error: typeof error === "string" ? error : "" };
  if (status === "DONE" && recognition && typeof recognition === "object" && "kind" in recognition) {
    return {
      status,
      recognition: recognition as Recognition,
      ...(usage && typeof usage === "object" ? { usage: usage as ImageUsage } : {}),
      ...(asked === "confirm" || asked === "code" ? { asked } : {}),
    };
  }
  return null;
}

/** Products a recognised photo points at, for the bot's full cards. */
export function recognizedProductIds(analysis: ImageAnalysis | null): string[] {
  if (analysis?.status !== "DONE") return [];
  const { recognition } = analysis;
  if (recognition.kind === "match" || recognition.kind === "unsure") return [recognition.productId];
  if (recognition.kind === "ambiguous" || recognition.kind === "close") return recognition.options.map((option) => option.productId);
  return [];
}

/** The model's requests, counted as they go: what the reading of one photo used. */
export function meter(generate: typeof generateJson = generateJson): { usage: ImageUsage; generate: typeof generateJson } {
  const usage: ImageUsage = { model: getGeminiVisionModel(), requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 };
  return {
    usage,
    generate: async (options) => {
      const out = await generate(options);
      usage.requests += 1;
      usage.promptTokens += out.result.usage?.promptTokens ?? 0;
      usage.outputTokens += out.result.usage?.outputTokens ?? 0;
      usage.thoughtsTokens += out.result.usage?.thoughtsTokens ?? 0;
      return out;
    },
  };
}

/** Safe to call twice: the job ID is the message's. */
export async function queueImageRecognition(messageId: string): Promise<void> {
  await getFacebookQueue().add(
    FB_RECOGNIZE_JOB,
    { messageId },
    { jobId: recognizeJobId(messageId), attempts: RECOGNIZE_ATTEMPTS, backoff: { type: "exponential", delay: 15_000 } }
  );
}

/**
 * What the photo shows, within one brand's catalog. A receipt or a problem
 * with an order is no product to look up. Else its written codes first (an
 * exact match only), then the pictures of the products it could be: those
 * the first step chose by their names, or all of them in a small catalog.
 */
export async function recognizeImage(
  workspaceId: string,
  image: ImageInput,
  generate: typeof generateJson = generateJson
): Promise<Recognition> {
  // Only products with a picture: the second step compares pictures.
  const products = await prisma.product.findMany({
    where: { workspaceId, status: "ACTIVE", mainImageId: { not: null } },
    select: { id: true, name: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_LISTED_PRODUCTS,
  });
  const reading = await readImageCodes(image, { generate, products });
  const notProduct = recognitionFromKind(reading);
  // A receipt's numbers are not product codes.
  if (notProduct && reading.kind !== "other") return notProduct;
  const byCode = await recognizeFromCodes(reading.codes, (key) => findByCodeKey(workspaceId, key));
  if (byCode) return byCode;
  if (notProduct) return notProduct;

  // In a catalog that fits in one comparison, every product is compared: names alone can mislead.
  const chosen =
    reading.kind === "product" && products.length <= getImageMatchMaxCandidates()
      ? products.map((product) => product.id)
      : reading.candidateIds;
  if (chosen.length === 0) return recognitionFromImageMatch({ candidateIds: [] }, [], reading);

  // Only the chosen products' pictures are read from the database.
  const rows = await prisma.product.findMany({
    where: { workspaceId, id: { in: chosen } },
    select: { id: true, name: true, mainImage: { select: { data: true, mimeType: true } } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const candidates = chosen.flatMap((id) => {
    const row = byId.get(id);
    if (!row?.mainImage) return [];
    const data = row.mainImage.data;
    return [
      {
        id,
        label: row.name,
        image: { bytes: Buffer.from(data.buffer, data.byteOffset, data.byteLength), mimeType: row.mainImage.mimeType },
      },
    ];
  });
  const match = await matchProductImage(image, candidates, { generate });
  return recognitionFromImageMatch(
    match,
    candidates.map((candidate) => ({ id: candidate.id, name: candidate.label })),
    reading
  );
}

/** Gemini errors worth another try later. */
function retryable(error: GeminiError): boolean {
  return error.kind === "rate_limited" || error.kind === "unavailable" || error.kind === "network";
}

export async function processRecognizeJob(job: Job<FacebookRecognizeJob>): Promise<"recognized" | "failed" | "skipped"> {
  const message = await prisma.facebookMessage.findUnique({
    where: { id: job.data.messageId },
    select: { id: true, workspaceId: true, attachmentType: true, attachmentUrl: true, imageAnalysis: true },
  });
  if (!message || message.attachmentType !== IMAGE || parseImageAnalysis(message.imageAnalysis)?.status !== "PENDING") {
    return "skipped";
  }

  // Written only over PENDING: a retry never undoes a result.
  const save = async (analysis: ImageAnalysis) => {
    await prisma.facebookMessage.updateMany({
      where: { id: message.id, imageAnalysis: { path: ["status"], equals: "PENDING" } },
      data: { imageAnalysis: analysis as unknown as Prisma.InputJsonValue },
    });
  };
  const fail = async (error: string) => {
    await save({ status: "FAILED", error });
    return "failed" as const;
  };

  if (!getGoogleApiKey()) return fail("The AI service is not configured (GOOGLE_API_KEY).");
  if (!message.attachmentUrl) return fail("The photo came without a link.");

  let image: ImageInput;
  try {
    const downloaded = await downloadCustomerImage(message.attachmentUrl);
    image = { bytes: downloaded.bytes, mimeType: downloaded.mimeType };
  } catch (error) {
    if (error instanceof ImageDownloadError) return fail(error.message);
    throw error;
  }

  try {
    const counted = meter();
    const recognition = await recognizeImage(message.workspaceId, image, counted.generate);
    await save({ status: "DONE", recognition, usage: counted.usage });
    return "recognized";
  } catch (error) {
    if (!(error instanceof GeminiError)) throw error;
    // A busy or unreachable service: BullMQ tries again, then it is a failure.
    if (retryable(error) && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
    return fail(`The AI service could not read the photo (${error.kind}).`);
  }
}
