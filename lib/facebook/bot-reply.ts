/**
 * The bot's reply to a conversation, in the Facebook worker.
 *
 * Queued a few seconds after each message (BOT_DEBOUNCE_MS); only the job
 * of the latest message goes on, and answers everything the person wrote
 * since the Page last spoke. It answers only when:
 *   - the bot is on for the brand and for the Page, and the Page works;
 *   - the conversation is with the bot (a person never gets talked over);
 *   - the 24-hour window is open, with 5 minutes to spare;
 *   - fewer than 20 automatic replies went out in the last hour.
 *
 * The reply row is written before the send, unique on the message it
 * answers, so a retried or duplicated job can never reply twice. Anything
 * the bot cannot answer safely is handed to a person: the handoff message
 * goes out once and the team is alerted.
 *
 * One exception, when the brand turned it on: an answer that is simply not
 * in the knowledge base is asked to the brand owner on Telegram, and the
 * conversation stays with the bot (lib/questions/ask.ts).
 *
 * A photo the bot recognised by its picture alone is never answered at once:
 * the bot first asks «تقصد…؟» in fixed words of its own, with the product's
 * catalogue picture, and the model is not called. It asks once for a
 * product, and never about one the customer confirmed, named or ordered; a
 * bare «لا» gets a request for the code, also without the model. A photo it
 * did not recognise gets a request for the code written in the post, once. A
 * payment receipt or a problem with an order goes to a person.
 *
 * When the AI service does not answer, the turn is put back once, half a
 * minute later, before a person is called. The handoff sentence is said
 * once: not again until someone from the team has written.
 */
import type { Job } from "bullmq";
import { Prisma, type FacebookConversation, type FacebookMessage, type FacebookPage } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { getBotHistoryMessages, getBotMaxFullCards } from "@/lib/ai/env";
import { enqueueHandoffAlerts } from "@/lib/alerts/dispatch";
import { answerCustomer, PICTURE_WORD } from "@/lib/bot/answer";
import { loadVoiceForBot } from "@/lib/voice/store";
import { handoffText, SYSTEM_REASONS, type BotDecision } from "@/lib/bot/classify";
import { getBotSettings, listKnowledge, type BotSettingsView } from "@/lib/bot/knowledge";
import { mergeOrder, parseOrderDraft, type OrderDraft } from "@/lib/bot/order";
import { goalCollectsOrder, type CustomerStateValue } from "@/lib/bot/persona";
import { isOrderReady } from "@/lib/bot/persona-store";
import { photoQuestion, recognitionPromptLine, yesOrNo, type PhotoAnswer, type Recognition } from "@/lib/catalog/recognize";
import { IMAGE, parseImageAnalysis, recognizedProductIds } from "./image-recognition";
import { loadActionProducts, PICTURES, publicBaseUrl, sendBotActions, sendChoiceCards, sendProductPicture, sentPictures } from "./bot-actions-send";
import { colourReply, planActions, speaksOfColours } from "@/lib/bot/actions";
import { asksLocation, branchesOf, locationAnswers, pictureActions, planLocation, withLocation } from "@/lib/bot/branches";
import { sizeAndPrice } from "@/lib/bot/measure";
import { postModels } from "@/lib/catalog/models";
import { ltrCodes } from "@/lib/catalog/bidi";
import { loadCatalogForBot, rememberFocus } from "@/lib/catalog/bot";
import {
  buildCatalogSection,
  catalogReferenceTexts,
  mentionedProductIds,
  selectCardProducts,
} from "@/lib/catalog/prompt";
import type { PromptMessage } from "@/lib/bot/prompt";
import { landingUrlFor } from "./comments";
import { isUniqueViolation, messagePreview, touchLastMessage } from "./conversations";
import { messageMetadata } from "./echoes";
import { FacebookApiError, sendMessage } from "./graph";
import { handOffConversation } from "./handoff";
import { askOwner, askOwnerSetup, openQuestions } from "@/lib/questions/ask";
import { aboutParcel, deliveryAnswers, deliveryAsks, phoneSearches, planDelivery, ratesSaid, withDelivery, withoutDeliveryActions } from "@/lib/delivery/bot";
import { botDelivery } from "@/lib/delivery/store";
import { pageToken } from "./pages";
import { botReplyJobId, FB_BOT_REPLY_JOB, getFacebookQueue, type FacebookBotReplyJob } from "./queue";
import { isBotWindowOpen } from "./window";

export const MAX_BOT_REPLIES_PER_HOUR = 20;
/** A voice message being transcribed: wait for it, 5 s at a time, 3 minutes at most. */
export const TRANSCRIPT_WAIT_MS = 5_000;
export const MAX_TRANSCRIPT_WAITS = 36;
const HOUR_MS = 60 * 60 * 1000;
/** The AI service did not answer: the turn is tried again once, this long after, before a person is called. */
export const AI_RETRY_DELAY_MS = 30_000;
export const MAX_AI_RETRIES = 1;
/** The failures waiting can mend (lib/ai/gemini.ts): no answer in time, the network, the quota. */
const AI_RETRY_KINDS = new Set(["unavailable", "network", "rate_limited"]);
/** How far back «تقصد…؟» is looked for, so that it is asked once for a product in a conversation. */
const PHOTO_TRAIL_MESSAGES = 200;
/** A photo the customer said is not the product the code saw: asked about like one it did not recognise. */
const NOT_RECOGNISED: Recognition = { kind: "none", codes: [], description: "" };
/** Attachments the bot cannot read: a person looks at them. */
const STICKER = "sticker";
const AUDIO = "audio";

export type BotReplyOutcome =
  | "ignored"
  | "disabled"
  | "not_bot"
  | "superseded"
  | "duplicate"
  | "window_closed"
  | "nothing_to_answer"
  | "sticker_only"
  | "waiting_transcript"
  /** The AI service did not answer: the turn comes back in half a minute. */
  | "waiting_ai"
  | "replied"
  /** The bot asked about a photo in its own fixed words («تقصد…؟», or the code of the post). */
  | "asked_photo"
  /** The brand owner was asked on Telegram; the customer was told to wait. */
  | "asked_owner"
  /** The customer asked again what the owner has not answered yet, and was already told so. */
  | "waiting_owner"
  | "order_ready"
  | "handed_off"
  | "unconfirmed"
  | "failed";

type Conversation = FacebookConversation & { page: FacebookPage };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

/**
 * Where «تقصد…؟» stands for each product of a conversation (oldest message
 * first), read by the code so that it holds when the model is down. The
 * first words the customer writes after the question are its answer when
 * they are a bare yes or no; anything else leaves the product "asked".
 * `refusals`: the messages that said no.
 */
export function photoAnswers(messages: FacebookMessage[]): { known: Map<string, PhotoAnswer>; refusals: Set<string> } {
  const known = new Map<string, PhotoAnswer>();
  const refusals = new Set<string>();
  let waiting: string | null = null;
  let questionSent = false;
  for (const message of messages) {
    if (message.direction !== "INBOUND") {
      if (waiting && message.author === "BOT" && message.sendStatus !== "FAILED") questionSent = true;
      // A person from the team spoke after the question: what the customer says next answers them.
      if (message.author === "HUMAN") waiting = null;
      continue;
    }
    const analysis = message.attachmentType === IMAGE ? parseImageAnalysis(message.imageAnalysis) : null;
    if (analysis?.status === "DONE" && analysis.asked === "confirm" && analysis.recognition.kind === "unsure") {
      waiting = analysis.recognition.productId;
      questionSent = false;
      if (!known.has(waiting)) known.set(waiting, "asked");
      continue;
    }
    const said = message.text ?? message.transcript;
    if (!waiting || !questionSent || !said) continue;
    const answer = yesOrNo(said);
    if (answer) known.set(waiting, answer);
    if (answer === "no") refusals.add(message.id);
    waiting = null;
  }
  return { known, refusals };
}

/** The conversation as the model reads it. Failed sends never reached the person. */
export function toPromptMessages(messages: FacebookMessage[], known?: Map<string, PhotoAnswer>): PromptMessage[] {
  const result: PromptMessage[] = [];
  for (const message of messages) {
    if (message.direction === "INBOUND") {
      if (message.attachmentType === AUDIO) {
        result.push(
          message.transcript
            ? { from: "customer", text: message.transcript, voice: true }
            : { from: "customer", text: "[sent a voice message that could not be transcribed]" }
        );
        if (message.text) result.push({ from: "customer", text: message.text });
        continue;
      }
      if (message.attachmentType === IMAGE) {
        // What the code read from the photo, in the line the model must act on.
        const analysis = parseImageAnalysis(message.imageAnalysis);
        let seen = "";
        if (analysis?.status === "DONE") {
          const answer = analysis.recognition.kind === "unsure" ? known?.get(analysis.recognition.productId) : undefined;
          // The photo the question was asked about keeps its line until the customer answers.
          seen = ` ${recognitionPromptLine(analysis.recognition, answer === "asked" && analysis.asked === "confirm" ? undefined : answer)}`;
        }
        result.push({ from: "customer", text: `[sent a photo]${seen}` });
        if (message.text) result.push({ from: "customer", text: message.text });
        continue;
      }
      if (message.text) result.push({ from: "customer", text: message.text });
      else if (message.attachmentType === STICKER) result.push({ from: "customer", text: "[sent a sticker]" });
      else if (message.attachmentType) result.push({ from: "customer", text: `[sent a ${message.attachmentType}]` });
      continue;
    }
    if (message.sendStatus === "FAILED" || message.sendStatus === "PENDING") continue;
    const by = message.author === "BOT" ? "bot" : message.author === "CAMPAIGN" ? "campaign" : "person";
    // The pictures sent after a reply (phase 13), or a picture a person sent.
    if (message.attachmentType === PICTURES) {
      result.push({ from: "page", by, text: `[sent pictures: ${message.text ?? ""}]` });
      continue;
    }
    if (message.attachmentType === IMAGE) {
      // The bot's photos keep what they show ("<product>: <colour> · صورة 2").
      result.push({ from: "page", by, text: message.text ? `[sent a picture: ${message.text}]` : "[sent a picture]" });
      continue;
    }
    if (message.text) result.push({ from: "page", by, text: message.text });
  }
  return result;
}

type TurnPhoto = { message: FacebookMessage; recognition: Recognition };

/**
 * The photo of a turn the bot asks about by itself: the newest one that needs
 * a question. None when a written code named a product in one of the turn's
 * photos: the model answers that, as it answers a code typed by the customer.
 */
function photoToAsk(photos: TurnPhoto[]): TurnPhoto | null {
  if (photos.some(({ recognition }) => recognition.kind === "match" || recognition.kind === "ambiguous")) return null;
  return [...photos].reverse().find(({ recognition }) => photoQuestion(recognition) !== null) ?? null;
}

/** The customer's last written message is in Latin letters: the bot's own words are in French. */
function writesFrench(messages: FacebookMessage[]): boolean {
  const last = [...messages].reverse().find((message) => message.direction === "INBOUND" && /\p{L}/u.test(message.text ?? ""));
  return !!last?.text && /\p{Script=Latin}/u.test(last.text) && !/\p{Script=Arabic}/u.test(last.text);
}

/**
 * What the person sent that nobody answered yet. The bot's last answer covers
 * the messages up to the one it was claimed on, by Meta's clock, not by when
 * the answer left: a message written while the bot was thinking still waits.
 * A person's or a campaign's message covers everything before it. The bot's
 * pictures answer nothing by themselves.
 */
async function pendingMessages(conversationId: string): Promise<FacebookMessage[]> {
  const [lastClaim, lastOther] = await Promise.all([
    prisma.facebookMessage.findFirst({
      where: { conversationId, direction: "OUTBOUND", author: "BOT", replyToMid: { not: null }, sendStatus: { not: "FAILED" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { replyToMid: true },
    }),
    prisma.facebookMessage.findFirst({
      where: { conversationId, direction: "OUTBOUND", author: { not: "BOT" }, sendStatus: { not: "FAILED" } },
      orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
      select: { sentAt: true },
    }),
  ]);
  const answered = lastClaim?.replyToMid
    ? await prisma.facebookMessage.findFirst({
        where: { conversationId, direction: "INBOUND", mid: lastClaim.replyToMid },
        select: { sentAt: true },
      })
    : null;
  const cutoffs = [answered?.sentAt, lastOther?.sentAt].filter((date): date is Date => date instanceof Date);
  const cutoff = cutoffs.length ? new Date(Math.max(...cutoffs.map((date) => date.getTime()))) : null;
  return prisma.facebookMessage.findMany({
    where: {
      conversationId,
      direction: "INBOUND",
      ...(cutoff ? { sentAt: { gt: cutoff } } : {}),
    },
    orderBy: [{ sentAt: "asc" }, { createdAt: "asc" }],
    take: 50,
  });
}

/** The newest message the person sent: the one whose job answers everything before it. */
async function latestInboundMid(conversationId: string): Promise<string | null> {
  const latest = await prisma.facebookMessage.findFirst({
    where: { conversationId, direction: "INBOUND" },
    orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { mid: true },
  });
  return latest?.mid ?? null;
}

/** A complete order goes to a person, told apart by the brand's goal. */
function orderReadyHandoffOf(settings: BotSettingsView) {
  const reason =
    goalCollectsOrder(settings.persona.goal) && settings.orderFields.length > 0
      ? SYSTEM_REASONS.orderReady
      : SYSTEM_REASONS.readyToBuy;
  return { kind: "handoff", category: "ORDER_READY", reason, source: "system" } as const;
}

/**
 * Send one bot message, claimed on the trigger. Outcome of the send only.
 * `codes`: the catalog's codes, kept left to right in what leaves (lib/catalog/bidi.ts);
 * the stored row keeps the text as written.
 */
async function sendClaimed(
  conversation: Conversation,
  /** null: a message the bot sends on its own, whose caller holds its own claim. */
  triggerMid: string | null,
  text: string,
  codes: string[] = []
): Promise<{ status: "sent" } | { status: "duplicate" } | { status: "error"; error: FacebookApiError; rowId: string }> {
  let row: FacebookMessage;
  try {
    row = await prisma.facebookMessage.create({
      data: {
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        direction: "OUTBOUND",
        author: "BOT",
        origin: "OPENREPLY",
        replyToMid: triggerMid,
        text,
        sendStatus: "PENDING",
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { status: "duplicate" };
    throw error;
  }

  try {
    const result = await sendMessage(conversation.page.pageId, pageToken(conversation.page), {
      psid: conversation.psid,
      text: ltrCodes(text, codes),
      metadata: messageMetadata(row.id),
    });
    const sentAt = new Date();
    try {
      await prisma.facebookMessage.update({
        where: { id: row.id },
        data: { sendStatus: "SENT", mid: result.message_id ?? undefined, sentAt, error: null },
      });
    } catch (error) {
      // Its echo got there first with the same mid.
      if (!isUniqueViolation(error)) throw error;
      await prisma.facebookMessage.update({ where: { id: row.id }, data: { sendStatus: "SENT", sentAt, error: null } });
    }
    await touchLastMessage(conversation.id, sentAt, messagePreview(text), "OUTBOUND");
    return { status: "sent" };
  } catch (error) {
    const fbError =
      error instanceof FacebookApiError ? error : new FacebookApiError(errorText(error), "ambiguous");
    return { status: "error", error: fbError, rowId: row.id };
  }
}

/**
 * A message the bot sends outside its turn (the owner's answer to a waiting
 * buyer, the handoff message when nobody answered): there is no trigger to
 * claim, so the caller makes sure it is sent once. "retry": nothing left,
 * and it may be tried again.
 */
export async function sendBotNotice(
  conversation: Conversation,
  text: string,
  codes: string[] = []
): Promise<"sent" | "unconfirmed" | "retry" | "failed"> {
  const sent = await sendClaimed(conversation, null, text, codes);
  if (sent.status === "sent") return "sent";
  if (sent.status === "duplicate") return "failed";
  if (sent.error.kind === "unreachable" || sent.error.kind === "rate_limit") {
    await prisma.facebookMessage.deleteMany({ where: { id: sent.rowId, sendStatus: "PENDING" } });
    return "retry";
  }
  await settle(sent.rowId, sent.error);
  if (sent.error.kind === "token_invalid") await markTokenInvalid(conversation.page, sent.error);
  return sent.error.kind === "ambiguous" ? "unconfirmed" : "failed";
}

/** Record a send that did not go through. SENT, set by an echo, stays. */
async function settle(rowId: string, error: FacebookApiError) {
  await prisma.facebookMessage.updateMany({
    where: { id: rowId, sendStatus: "PENDING" },
    data: { sendStatus: error.kind === "ambiguous" ? "UNCONFIRMED" : "FAILED", error: error.message },
  });
}

async function markTokenInvalid(page: FacebookPage, error: FacebookApiError) {
  await prisma.facebookPage.update({
    where: { id: page.id },
    data: { status: "TOKEN_INVALID", lastError: error.message },
  });
}

/**
 * The shop's handoff sentence is said once: true while the bot's last word
 * with it is newer than anything a person from the team wrote.
 */
async function handoffSaid(conversationId: string, message: string): Promise<boolean> {
  const last = await prisma.facebookMessage.findFirst({
    where: {
      conversationId,
      direction: "OUTBOUND",
      sendStatus: "SENT",
      OR: [{ author: "HUMAN" }, { author: "BOT", text: { contains: message } }],
    },
    orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
    select: { author: true },
  });
  return last?.author === "BOT";
}

/** Hand the conversation to a person, then tell the customer once. */
async function handOff(
  conversation: Conversation,
  triggerMid: string,
  decision: Extract<BotDecision, { kind: "handoff" }>,
  settings: BotSettingsView,
  { tellCustomer = true, codes = [] }: { tellCustomer?: boolean; codes?: string[] } = {}
): Promise<BotReplyOutcome> {
  const handoff = await handOffConversation(conversation.id, {
    category: decision.category,
    reason: decision.reason,
  });
  if (!handoff) return "not_bot";
  if (decision.detail) {
    console.log(`[Facebook bot] ${conversation.id} handed off (${decision.source}): ${decision.detail}`);
  }
  // The team is called first. A failure here must not undo the handoff: the
  // worker's hourly sweep queues alerts that were missed.
  await enqueueHandoffAlerts(handoff.eventId).catch((error) => {
    console.error(`[Facebook bot] Alerts for ${handoff.eventId} not queued:`, error instanceof Error ? error.message : error);
  });

  const fresh = await prisma.facebookPage.findUnique({ where: { id: conversation.page.id }, select: { status: true } });
  if (!tellCustomer || fresh?.status !== "ACTIVE" || !isBotWindowOpen(conversation.lastInboundAt)) {
    return "handed_off";
  }
  // Already told and nobody from the team wrote since: only what the bot could answer goes out, if anything.
  const text = (await handoffSaid(conversation.id, settings.handoffMessage))
    ? (decision.partial?.trim() ?? "")
    : handoffText(decision.partial, settings.handoffMessage);
  if (!text) return "handed_off";
  const sent = await sendClaimed(conversation, triggerMid, text, codes);
  if (sent.status === "error") {
    // The conversation is with a person and they are alerted: no retry.
    await settle(sent.rowId, sent.error);
    if (sent.error.kind === "token_invalid") await markTokenInvalid(conversation.page, sent.error);
  }
  return "handed_off";
}

/**
 * The same handoff outside a bot turn: nobody answered a waiting buyer's
 * question in time (lib/questions/jobs.ts). The conversation goes to a
 * person, the team is alerted, and the customer gets the handoff message if
 * the 24-hour window is still open. False when a person already has it.
 */
export async function handOffLater(
  conversationId: string,
  handoff: { category: "NOT_IN_KB"; reason: string }
): Promise<boolean> {
  const conversation = await prisma.facebookConversation.findUnique({ where: { id: conversationId }, include: { page: true } });
  if (!conversation) return false;
  const done = await handOffConversation(conversationId, handoff);
  if (!done) return false;
  await enqueueHandoffAlerts(done.eventId).catch((error) => {
    console.error(`[Facebook bot] Alerts for ${done.eventId} not queued:`, error instanceof Error ? error.message : error);
  });
  const { page } = conversation;
  if (page.status !== "ACTIVE" || !page.accessToken || !isBotWindowOpen(conversation.lastInboundAt)) return true;
  const { handoffMessage } = await getBotSettings(conversation.workspaceId);
  if (await handoffSaid(conversationId, handoffMessage)) return true;
  // The conversation is with a person and they are alerted: a failed send is not tried again.
  await sendBotNotice(conversation, handoffMessage);
  return true;
}

/**
 * What the model read of the customer, kept whatever happens next: their
 * state on the message it answered and on the conversation (the inbox
 * badge), and the order details collected so far.
 */
async function recordCustomer(
  conversation: Conversation,
  triggerMid: string,
  state: CustomerStateValue | null,
  draft: OrderDraft | null,
  previousDraft: OrderDraft | null
): Promise<void> {
  const data: Prisma.FacebookConversationUpdateInput = {};
  if (state && state !== conversation.customerState) data.customerState = state;
  if (JSON.stringify(draft) !== JSON.stringify(previousDraft)) {
    data.orderDraft = draft ? (draft as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
  }
  if (Object.keys(data).length > 0) await prisma.facebookConversation.update({ where: { id: conversation.id }, data });
  if (state) {
    await prisma.facebookMessage.updateMany({
      where: { conversationId: conversation.id, mid: triggerMid, direction: "INBOUND" },
      data: { customerState: state },
    });
  }
}

export async function processBotReplyJob(job: Job<FacebookBotReplyJob>): Promise<BotReplyOutcome> {
  const { conversationId, triggerMid, facebookPageId } = job.data;
  const conversation = await prisma.facebookConversation.findUnique({
    where: { id: conversationId },
    include: { page: true },
  });
  if (!conversation || conversation.facebookPageId !== facebookPageId) return "ignored";
  const page = conversation.page;
  if (page.status !== "ACTIVE" || !page.accessToken || !page.botEnabled) return "disabled";
  const settings = await getBotSettings(conversation.workspaceId);
  if (!settings.enabled) return "disabled";
  if (conversation.mode !== "BOT" || conversation.needsHuman) return "not_bot";

  // The debounce: a newer message has its own job, which answers both.
  if ((await latestInboundMid(conversationId)) !== triggerMid) return "superseded";

  // A retry, or a stalled job run again, after the reply was claimed.
  const claimed = await prisma.facebookMessage.findFirst({
    where: { conversationId, replyToMid: triggerMid },
    select: { id: true },
  });
  if (claimed) {
    // The reply went out and the job stopped before a complete order reached
    // a person: it still does, without a second message to the customer.
    if (isOrderReady(settings, conversation.customerState, parseOrderDraft(conversation.orderDraft))) {
      const outcome = await handOff(conversation, triggerMid, orderReadyHandoffOf(settings), settings, { tellCustomer: false });
      return outcome === "not_bot" ? "duplicate" : "order_ready";
    }
    return "duplicate";
  }

  if (!isBotWindowOpen(conversation.lastInboundAt)) return "window_closed";

  const pending = await pendingMessages(conversationId);
  if (pending.length === 0) return "nothing_to_answer";
  if (pending.every((message) => !message.text && message.attachmentType === STICKER)) return "sticker_only";

  // A voice message still being transcribed: come back once it is, rather
  // than answer without it. After the last wait it counts as not transcribed.
  const waits = job.data.waits ?? 0;
  const stillReading = (message: FacebookMessage) =>
    (message.attachmentType === AUDIO && message.transcriptStatus === "PENDING") ||
    (message.attachmentType === IMAGE && parseImageAnalysis(message.imageAnalysis)?.status === "PENDING");
  if (waits < MAX_TRANSCRIPT_WAITS && pending.some(stillReading)) {
    await getFacebookQueue().add(
      FB_BOT_REPLY_JOB,
      { ...job.data, waits: waits + 1 },
      { jobId: `${botReplyJobId(conversationId, triggerMid)}_w${waits + 1}`, delay: TRANSCRIPT_WAIT_MS }
    );
    return "waiting_transcript";
  }

  const handoffBy = (category: "OTHER" | "AUDIO_FAILED" | "COMPLAINT", reason: string) =>
    handOff(conversation, triggerMid, { kind: "handoff", category, reason, source: "system" }, settings);

  // A photo the code could read goes to the model; a video, a file, or a
  // photo that could not be read goes to a person.
  if (
    pending.some(
      (message) =>
        (message.attachmentType && ![STICKER, AUDIO, IMAGE].includes(message.attachmentType)) ||
        (message.attachmentType === IMAGE && parseImageAnalysis(message.imageAnalysis)?.status !== "DONE")
    )
  ) {
    return handoffBy("OTHER", SYSTEM_REASONS.attachment);
  }
  if (pending.some((message) => message.attachmentType === AUDIO && message.transcriptStatus !== "DONE")) {
    return handoffBy("AUDIO_FAILED", SYSTEM_REASONS.audio);
  }
  // The photos of this turn, as the code read them. A payment receipt or a
  // problem with an order is a person's to look at, at once.
  const photos = pending.flatMap((message): TurnPhoto[] => {
    const analysis = message.attachmentType === IMAGE ? parseImageAnalysis(message.imageAnalysis) : null;
    return analysis?.status === "DONE" ? [{ message, recognition: analysis.recognition }] : [];
  });
  const whats = photos.map(({ recognition }) => (recognition.kind === "other" ? recognition.what : null));
  if (whats.includes("receipt")) return handoffBy("OTHER", SYSTEM_REASONS.receipt);
  if (whats.includes("problem")) return handoffBy("COMPLAINT", SYSTEM_REASONS.orderProblem);
  const lastHour = await prisma.facebookMessage.count({
    // One per turn: the reply or handoff it claimed (`replyToMid`), with any pictures it sent.
    where: { conversationId, author: "BOT", direction: "OUTBOUND", replyToMid: { not: null }, sentAt: { gte: new Date(Date.now() - HOUR_MS) } },
  });
  if (lastHour >= MAX_BOT_REPLIES_PER_HOUR) return handoffBy("OTHER", SYSTEM_REASONS.tooManyReplies);

  const [knowledge, recent, campaign, catalog] = await Promise.all([
    listKnowledge(conversation.workspaceId),
    prisma.facebookMessage.findMany({
      where: { conversationId },
      orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
      take: getBotHistoryMessages(),
    }),
    conversation.sourceCampaignId
      ? prisma.facebookCampaign.findFirst({
          where: { id: conversation.sourceCampaignId, workspaceId: conversation.workspaceId },
          include: { products: { orderBy: { position: "asc" }, select: { productId: true } } },
        })
      : Promise.resolve(null),
    loadCatalogForBot(conversation.workspaceId),
  ]);

  // Oldest first, as the conversation reads.
  const history = [...recent].reverse();
  const previousDraft = parseOrderDraft(conversation.orderDraft);
  // Where «تقصد…؟» stands for each product: the customer's bare yes or no, read
  // by the code. A product they named in writing, the team named, or the order
  // holds counts as confirmed. With a photo to ask about, the look goes further
  // back than the messages the model reads.
  const trail = photos.some(({ recognition }) => recognition.kind === "unsure")
    ? [
        ...(await prisma.facebookMessage.findMany({
          where: { conversationId },
          orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
          take: PHOTO_TRAIL_MESSAGES,
        })),
      ].reverse()
    : history;
  const { known, refusals } = photoAnswers(trail);
  const written = trail
    .filter((message) => message.direction === "INBOUND" || message.author === "HUMAN")
    .map((message) => message.text ?? message.transcript ?? "");
  for (const id of [previousDraft?.productId, ...mentionedProductIds(catalog.products, written)]) {
    if (id && known.get(id) !== "no") known.set(id, "yes");
  }

  // The products this conversation is about: the campaign's, the ones named
  // so far, the ones named now, by the customer or by the Page (an
  // alternative the bot suggested gets its card on the next answer). Their
  // full cards go to the model.
  const messages = toPromptMessages(history, known);
  // The products of the customer's photos first: the most recent signals.
  const fromPhotos = history.flatMap((message) => recognizedProductIds(parseImageAnalysis(message.imageAnalysis)));
  const mentioned = [
    ...new Set([
      ...fromPhotos.reverse(),
      ...mentionedProductIds(catalog.products, messages.map((message) => message.text)),
    ]),
  ].filter((id) => catalog.products.some((product) => product.id === id));
  // The post's models, when the campaign shows several: the one the buyer
  // chose, by the code (lib/catalog/models.ts), or none yet. A «نحب هذا» tap
  // put its product first in the focus.
  const liked = pending.at(-1)?.text?.startsWith("👍") ? (conversation.focusProductIds[0] ?? null) : null;
  // ponytail: the choice is read in the messages the bot reads back (BOT_HISTORY_MESSAGES); older, it is asked again.
  const post = postModels(
    (campaign?.products ?? []).map(({ productId }) => productId),
    catalog.products,
    history.map((message) => {
      const analysis = parseImageAnalysis(message.imageAnalysis);
      // A photo counts only when known for sure, not when it only looks like one.
      const photoIds = analysis?.status === "DONE" && analysis.recognition.kind === "match" ? [analysis.recognition.productId] : [];
      return { from: message.direction === "INBOUND" ? "customer" : "page", text: message.text ?? message.transcript ?? "", photoIds };
    }),
    liked
  );
  const focus = await rememberFocus(conversation.id, mentioned, conversation.focusProductIds);
  const cards = selectCardProducts(
    catalog.products,
    { campaignProductId: post ? null : (campaign?.productId ?? null), campaignProductIds: post?.cardIds, focusIds: focus, mentionedIds: mentioned },
    getBotMaxFullCards()
  );

  const codes = catalog.products.flatMap((product) => [product.code ?? "", ...product.variants.map((variant) => variant.code)]);
  const orderReadyHandoff = orderReadyHandoffOf(settings);

  /**
   * Send the turn's one message, claimed on the trigger, then `afterSent`.
   * A send that did not go through ends as it must: tried again, or with a person.
   */
  const deliver = async (text: string, orderReady: boolean, afterSent: () => Promise<BotReplyOutcome>): Promise<BotReplyOutcome> => {
    const sent = await sendClaimed(conversation, triggerMid, text, codes);
    if (sent.status === "sent") return afterSent();
    if (sent.status === "duplicate") return "duplicate";

    const error = sent.error;
    if (error.kind === "ambiguous") {
      // It may have been delivered: never sent a second time.
      await settle(sent.rowId, error);
      if (orderReady) await handOff(conversation, triggerMid, orderReadyHandoff, settings, { tellCustomer: false });
      return "unconfirmed";
    }
    if (error.kind === "unreachable" || error.kind === "rate_limit") {
      // Nothing went out: free the claim and let BullMQ try again later.
      await prisma.facebookMessage.deleteMany({ where: { id: sent.rowId, sendStatus: "PENDING" } });
      if (job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw error;
      return handOff(
        conversation,
        triggerMid,
        orderReady
          ? orderReadyHandoff
          : { kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.facebookUnreachable, source: "system" },
        settings,
        { tellCustomer: false }
      );
    }
    await settle(sent.rowId, error);
    if (error.kind === "token_invalid") await markTokenInvalid(page, error);
    // Refused for good (the window, the person's settings, a dead token...): a
    // person takes over, and a complete order still reaches the team. Telling
    // the customer would be refused the same way.
    await handOff(
      conversation,
      triggerMid,
      orderReady
        ? orderReadyHandoff
        : {
            kind: "handoff",
            category: "OTHER",
            reason: error.kind === "token_invalid" ? SYSTEM_REASONS.tokenInvalid : SYSTEM_REASONS.replyRefused,
            source: "system",
          },
      settings,
      { tellCustomer: false }
    );
    return "failed";
  };

  // A bare «لا» to «تقصد…؟»: the bot asks for the code in its own words, without the model.
  if (pending.length === 1 && refusals.has(pending[0].id)) {
    const question = photoQuestion(NOT_RECOGNISED, writesFrench(history));
    if (question) return deliver(question.text, false, async () => "asked_photo");
  }

  // A photo known by its picture alone, or not known: the bot asks in fixed
  // words, without the model, so no price goes out before the customer
  // answers. Not when the customer named a product in writing with the photo,
  // and not about a product already confirmed or asked about once: the model
  // answers that photo.
  const asking = photoToAsk(
    photos.filter(({ recognition }) => !(recognition.kind === "unsure" && ["yes", "asked"].includes(known.get(recognition.productId) ?? "")))
  );
  if (asking && mentionedProductIds(catalog.products, pending.map((message) => message.text ?? message.transcript ?? "")).length === 0) {
    // The customer said an earlier photo was not this product: the code is asked for instead.
    const refused = asking.recognition.kind === "unsure" && known.get(asking.recognition.productId) === "no";
    const question = photoQuestion(refused ? NOT_RECOGNISED : asking.recognition, writesFrench(history));
    if (question) {
      // The code was asked for once and another photo is unknown: a person takes over.
      // ponytail: "once" is within the messages the bot reads back (BOT_HISTORY_MESSAGES), not for ever.
      const askedBefore =
        refusals.size > 0 ||
        history.some((message) => {
          const analysis = parseImageAnalysis(message.imageAnalysis);
          return analysis?.status === "DONE" && analysis.asked === "code";
        });
      if (question.ask === "code" && askedBefore) return handoffBy("OTHER", SYSTEM_REASONS.photoUnknown);
      return deliver(question.text, false, async () => {
        await prisma.facebookMessage.update({
          where: { id: asking.message.id },
          data: { imageAnalysis: { ...(asking.message.imageAnalysis as Prisma.JsonObject), asked: question.ask } },
        });
        if (asking.recognition.kind === "unsure" && question.ask === "confirm") {
          await sendProductPicture(conversation, asking.recognition.productId);
        }
        // Two products alike: one picture of each, «هذا ولا هذا؟», chosen with the eyes (the owner, 2026-12-07).
        if (asking.recognition.kind === "close") {
          await sendChoiceCards(conversation, asking.recognition.options.map((option) => ({ productId: option.productId, subtitle: "" })));
        }
        return "asked_photo";
      });
    }
  }
  // Asking the brand owner on Telegram, when the brand turned it on and has someone to ask.
  const ask = await askOwnerSetup(conversation.workspaceId, settings);
  const open = ask ? await openQuestions(conversation.workspaceId, conversationId, cards) : [];
  const voice = await loadVoiceForBot(
    conversation.workspaceId,
    messages.filter((message) => message.from === "customer").map((message) => message.text)
  );
  // What the Page said, and the customer's words this turn, as the code's planners read them.
  const pageTexts = history.filter((message) => message.direction === "OUTBOUND" && message.text && message.sendStatus !== "FAILED").map((message) => message.text!);
  const customerText = pending.map((message) => message.text ?? message.transcript ?? "").filter(Boolean).join("\n");
  // The brand's delivery company: its prices and parcels, asked by the code (lib/delivery/bot.ts).
  const delivery = await botDelivery(conversation.workspaceId).catch((error) => {
    console.error(`[Facebook bot] ${conversationId}: delivery companies not read:`, error instanceof Error ? error.message : error);
    return null;
  });
  const answer = await answerCustomer({
    businessName: settings.businessName,
    pageName: page.name,
    instructions: settings.instructions,
    // With the owner's saved answers about the shop itself, and the delivery prices this conversation was given.
    knowledge: [...knowledge, ...catalog.savedFaq, ...(delivery ? ratesSaid(pageTexts) : [])],
    campaign: campaign
      ? { name: campaign.name, botContext: campaign.botContext, landingUrl: landingUrlFor(campaign) }
      : null,
    history: messages,
    catalogSection: buildCatalogSection(catalog.products, cards, catalog.attributes),
    catalogReference: catalogReferenceTexts(catalog.products, cards, catalog.attributes),
    persona: settings.persona,
    order: { fields: settings.orderFields, draft: previousDraft },
    handoffMessage: settings.handoffMessage,
    voice,
    ...(ask ? { askShop: { waitMessage: ask.waitMessage, open } } : {}),
    // The buyer's sizes: the model reads them, the code computes (lib/catalog/calc.ts).
    measure: catalog.products.length > 0,
    ...(post ? { models: post.prompt } : {}),
    ...(delivery ? { delivery: { company: delivery.company } } : {}),
  }, {
    calculator: {
      products: catalog.products,
      preferred: post?.chosen ? [post.chosen] : cards.map((card) => card.id),
      french: writesFrench(history),
      ...(post?.choose ? { choose: post.choose } : {}),
    },
  });
  if (answer.error) console.warn(`[Facebook bot] ${conversationId}: ${answer.error}`);
  else console.log(`[Facebook bot] ${conversationId}: ${answer.model} answered, ${(answer.ms / 1000).toFixed(1)}s in all`);
  // The customer wrote again while the model was thinking: that message's own
  // job answers both, so this answer is dropped before anything is stored or sent.
  if ((await latestInboundMid(conversationId)) !== triggerMid) return "superseded";

  // The AI service did not answer, the fallback model included: the turn is put
  // back once before a person is called, and the customer hears nothing meanwhile.
  const aiRetries = job.data.aiRetries ?? 0;
  if (
    answer.decision.kind === "handoff" &&
    answer.decision.source === "system" &&
    AI_RETRY_KINDS.has(answer.decision.detail ?? "") &&
    aiRetries < MAX_AI_RETRIES
  ) {
    await getFacebookQueue().add(
      FB_BOT_REPLY_JOB,
      { ...job.data, aiRetries: aiRetries + 1 },
      { jobId: `${botReplyJobId(conversationId, triggerMid)}_ai${aiRetries + 1}`, delay: AI_RETRY_DELAY_MS }
    );
    return "waiting_ai";
  }

  // The order details the customer gave, merged and checked by the code:
  // the model only reports them.
  const draft =
    goalCollectsOrder(settings.persona.goal) && answer.order
      ? // An order with nothing in it yet is no order: nothing is stored.
        parseOrderDraft(mergeOrder(previousDraft, answer.order, { products: catalog.products, focusIds: focus }))
      : previousDraft;
  await recordCustomer(conversation, triggerMid, answer.customerState, draft, previousDraft);
  const orderReady = isOrderReady(settings, answer.customerState, draft);

  // "Where are you?": the shop's branch, never a person (lib/bot/branches.ts).
  const wilayaHints = [typeof answer.order?.wilaya === "string" ? answer.order.wilaya : null, previousDraft?.values.WILAYA];
  const branches = branchesOf(knowledge);
  const location = planLocation({
    branches,
    customerText,
    pageTexts,
    modelAsked: asksLocation(answer.actions),
    wilayaHints,
  });
  const locating = location !== null && locationAnswers(answer.decision) && !(delivery && aboutParcel(customerText, delivery));
  // Delivery prices and parcels: the company's own figures in fixed words, never the model's.
  const deliveryPlan =
    delivery && !locating && deliveryAnswers(answer.decision)
      ? await planDelivery(
          {
            customerText,
            pageTexts,
            modelAsked: deliveryAsks(answer.actions),
            wilayaHints,
            phoneHint: draft?.values.PHONE ?? null,
            homeWilayas: branches.flatMap((branch) => (branch.wilaya ? [branch.wilaya] : [])),
            takePhoneSearch: phoneSearches(conversation.workspaceId, conversationId),
          },
          delivery
        )
      : null;
  // What the model could say besides, guard-checked: kept next to the code's answer.
  const own = answer.decision.kind === "reply" ? answer.decision.text : (answer.decision.partial ?? null);

  // What goes to the customer: the model's reply, or, once the owner is asked, the waiting message.
  let reply = answer.decision.kind === "reply" ? answer.decision.text : null;
  let askedOwner = false;
  // The address, map and video after the first message, each its own message.
  let more: string[] = [];
  if (locating) {
    [reply, ...more] = withLocation(reply, location, asksLocation(answer.actions));
  } else if (deliveryPlan?.kind === "reply") {
    [reply, ...more] = withDelivery(own, deliveryPlan, Object.values(PICTURE_WORD));
  } else if (deliveryPlan?.kind === "owner") {
    // The company did not answer, or said what the bot cannot word: never a made-up
    // price or status. The owner is asked on Telegram, else a person answers.
    const partial = own && !(Object.values(PICTURE_WORD) as string[]).includes(own) ? own : undefined;
    const asked = ask
      ? await askOwner({ setup: ask, conversation, triggerMid, output: answer.modelOutput, partial, buyerText: customerText.replace(/\n/g, " / "), open, products: catalog.products, note: deliveryPlan.note })
      : null;
    if (!asked || asked.kind === "unreachable") {
      return handOff(conversation, triggerMid, { kind: "handoff", category: "OTHER", reason: deliveryPlan.note, source: "system", partial }, settings, { codes });
    }
    if (asked.text === null) return "waiting_owner";
    reply = asked.text;
    askedOwner = true;
  } else if (answer.decision.kind === "handoff") {
    // The answer is simply not known: the owner is asked and the conversation
    // stays here. Only the model's own NOT_IN_KB: a reply the guard refused,
    // or any other reason, goes to a person as before.
    const asked =
      ask && answer.decision.source === "model" && answer.decision.category === "NOT_IN_KB"
        ? await askOwner({
            setup: ask,
            conversation,
            triggerMid,
            output: answer.modelOutput,
            partial: answer.decision.partial,
            buyerText: pending.map((message) => message.text ?? message.transcript ?? "").filter(Boolean).join(" / "),
            open,
            products: catalog.products,
            // Why the calculator could not answer from the card, for the owner to fix it.
            note: answer.measured?.kind === "owner" ? answer.measured.why : undefined,
          })
        : null;
    if (!asked || asked.kind === "unreachable") {
      // A complete order outranks a refused reply or a failure: a person
      // confirms it. The model's own reasons (a complaint, wholesale...) stay.
      const decision = orderReady && answer.decision.source !== "model" ? orderReadyHandoff : answer.decision;
      return handOff(conversation, triggerMid, decision, settings, { codes });
    }
    if (asked.text === null) return "waiting_owner";
    reply = asked.text;
    askedOwner = true;
  }
  if (reply === null) return "ignored";
  // It speaks of colours or pictures: every colour in writing with its code,
  // the pictures that can go out, and the code's own questions (colourReply).
  const cardIds = cards.map((card) => card.id);
  // The pictures this conversation sent, never sent again.
  // ponytail: read from the messages the bot reads back (BOT_HISTORY_MESSAGES), not the whole thread.
  let already = new Set<string>();
  // ponytail: a turn with the address or a delivery answer sends no pictures; the customer asks again for them.
  const actions = locating || deliveryPlan ? [] : withoutDeliveryActions(pictureActions(answer.actions));
  if (!askedOwner && !locating && !deliveryPlan && speaksOfColours(reply, actions)) {
    const products = await loadActionProducts(conversation.workspaceId);
    already = sentPictures(history, products);
    const canSend = publicBaseUrl() !== null;
    const plans = canSend ? planActions(actions, products, cardIds, already).plans : [];
    // ponytail: if every picture then fails to send, the customer gets no «which colour?» after them.
    reply = colourReply(reply, { actions, products, plans, preferred: cardIds, french: writesFrench(history), canSend, sent: already });
  }

  // The model took a few seconds: is the conversation still the bot's?
  const fresh = await prisma.facebookConversation.findUnique({
    where: { id: conversationId },
    select: { mode: true, needsHuman: true, lastInboundAt: true },
  });
  if (!fresh || fresh.mode !== "BOT" || fresh.needsHuman) return "not_bot";
  if (!isBotWindowOpen(fresh.lastInboundAt)) return "window_closed";

  return deliver(reply, orderReady, async () => {
    // The rest of the address, in order; one that does not go through stops the others.
    for (const line of more) if ((await sendBotNotice(conversation, line, codes)) !== "sent") break;
    // The pictures or the comparison it asked for, after its words.
    if (actions.length && !askedOwner) await sendBotActions(conversation, actions, cardIds, writesFrench(history), already);
    // Several models fit: their pictures, each with its size and price, to choose from.
    if (answer.measured?.kind === "choose") {
      const fitting = answer.measured.productIds.flatMap((id) => catalog.products.filter((product) => product.id === id));
      await sendChoiceCards(conversation, fitting.map((product) => ({ productId: product.id, subtitle: sizeAndPrice(product.calc, writesFrench(history)) })));
    }
    if (!orderReady) return askedOwner ? "asked_owner" : "replied";
    // The reply thanked the customer: the team is told, the customer is not again.
    await handOff(conversation, triggerMid, orderReadyHandoff, settings, { tellCustomer: false });
    return "order_ready";
  });
}
