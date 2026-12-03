/**
 * A question the bot cannot answer goes to the brand owner on Telegram,
 * instead of the whole conversation going to a person
 * (docs/plan-change-4.md, sections 3 and 5).
 *
 * The bot tells the buyer it is checking and keeps the conversation. The
 * question is sent once to each of the brand's Telegram recipients; a second
 * buyer with the same question joins the wait without a second message.
 * What happens to the answer is ./telegram.ts (reading it) and ./jobs.ts
 * (sending it, the reminder, the handoff when nobody answers).
 *
 * One question per bot turn: its row is unique on the conversation and the
 * message that triggered the turn, so a retried job never asks twice.
 */
import type { OwnerQuestion } from "@/app/generated/prisma/client";
import { telegramBotToken } from "@/lib/alerts/settings";
import { escapeTelegramHtml, telegramSendMessage } from "@/lib/alerts/telegram";
import { handoffText } from "@/lib/bot/classify";
import { ltr } from "@/lib/catalog/bidi";
import { normalizeCode } from "@/lib/catalog/codes";
import type { CatalogProduct } from "@/lib/catalog/prompt";
import { prisma } from "@/lib/db/client";
import { isUniqueViolation } from "@/lib/facebook/conversations";
import { getFacebookQueue, OWNER_ANSWER_JOB, OWNER_REMIND_JOB, OWNER_TEAM_JOB, ownerJobId } from "@/lib/facebook/queue";
import { categoryKey } from "./saved";

/** Said once to a buyer who asks again before the answer came. */
export const STILL_WAITING_MESSAGE = "مازلت نستنى الجواب من عند المسؤول، كي يجي نبعثهولك هنا.";
export const REMINDER_DELAY_MS = 30 * 60_000;
/** After the reminder, before the waiting conversations go to a person. */
export const HANDOFF_DELAY_MS = 30 * 60_000;
/** The open questions the model is shown, to tell a repeated question from a new one. */
const MAX_OPEN_SHOWN = 20;
/**
 * A buyer who still waits for the owner's answer: from the start (PENDING), or again after a
 * recipient said the team's message was not the answer (REOPENED: sent even to a conversation a
 * person holds, and never closed again by what the team writes).
 */
export const WAITING = ["PENDING", "REOPENED"];
/** Who answered, when a person of the team wrote to the buyer themselves. */
export const TEAM_NAME = "الفريق";
/** Kept as the answer when what the team sent had no words (a photo, a voice note): nothing to keep. */
export const TEAM_NO_TEXT = "(مرفق بلا كتابة)";

export interface AskSetup {
  token: string;
  recipients: { chatId: string; label: string }[];
  waitMessage: string;
}

export interface OpenQuestion {
  id: string;
  question: string;
  /** The product it is about, as the buyer's bot is told. */
  about: string | null;
  /** This conversation already waits for it. */
  waiting: boolean;
}

/**
 * Who a question goes to: the brand's active Telegram recipients routed to
 * NOT_IN_KB, or its default ones when none is. One message per chat.
 */
export async function questionRecipients(workspaceId: string): Promise<AskSetup["recipients"]> {
  const telegram = { workspaceId, isActive: true, channel: "TELEGRAM" as const, telegramChatId: { not: null } };
  const routed = await prisma.alertRecipient.findMany({
    where: { ...telegram, routes: { some: { category: "NOT_IN_KB", workspaceId } } },
    orderBy: { createdAt: "asc" },
  });
  const rows = routed.length
    ? routed
    : await prisma.alertRecipient.findMany({ where: { ...telegram, isDefault: true }, orderBy: { createdAt: "asc" } });
  return [...new Map(rows.map((row) => [row.telegramChatId!, { chatId: row.telegramChatId!, label: row.label }])).values()];
}

/** What asking needs, or null: the brand left it off, or has no Telegram bot or recipient (the handoff stays). */
export async function askOwnerSetup(
  workspaceId: string,
  settings: { askOwnerEnabled: boolean; askOwnerMessage: string }
): Promise<AskSetup | null> {
  if (!settings.askOwnerEnabled) return null;
  const recipients = await questionRecipients(workspaceId);
  if (recipients.length === 0) return null;
  const token = await telegramBotToken(workspaceId);
  return token ? { token, recipients, waitMessage: settings.askOwnerMessage } : null;
}

/** The brand's open questions about these products, their categories, or the shop itself; the oldest first. */
export async function openQuestions(
  workspaceId: string,
  conversationId: string,
  cards: { id: string; category?: string | null }[]
): Promise<OpenQuestion[]> {
  const rows = await prisma.ownerQuestion.findMany({
    where: { workspaceId, status: "OPEN" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
    include: { waiters: { where: { conversationId }, select: { id: true } } },
  });
  const ids = new Set(cards.map((card) => card.id));
  const categories = new Set(cards.map((card) => categoryKey(card.category)).filter(Boolean));
  return rows
    .filter((row) => (row.productId ? ids.has(row.productId) || categories.has(categoryKey(row.category)) : !row.productName))
    .slice(0, MAX_OPEN_SHOWN)
    .map((row) => ({ id: row.id, question: row.question, about: row.productName, waiting: row.waiters.length > 0 }));
}

/** The model's `ask_shop`, read leniently: a malformed one never costs the buyer their answer. */
export function readAskShop(output: unknown): { question: string; product: string; colour: string; sameAs: number } {
  const raw = output && typeof output === "object" && !Array.isArray(output) ? (output as Record<string, unknown>).ask_shop : null;
  const fields = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const line = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
  return {
    question: line(fields.question, 300),
    product: line(fields.product, 200),
    colour: line(fields.colour, 60),
    sameAs: typeof fields.same_as === "number" && Number.isInteger(fields.same_as) ? fields.same_as : 0,
  };
}

const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** The catalog product and colour the model named, when the catalog has them. */
function aboutOf(asked: { product: string; colour: string }, products: CatalogProduct[]) {
  const product = asked.product ? (products.find((candidate) => sameName(candidate.name, asked.product)) ?? null) : null;
  const variant = asked.colour ? product?.variants.find((candidate) => normalizeCode(candidate.code) === normalizeCode(asked.colour)) : undefined;
  return {
    productId: product?.id ?? null,
    // A product the catalog does not have is still named to the owner; nothing is kept for it (./telegram.ts).
    productName: product?.name ?? (asked.product || null),
    colour: variant ? [variant.code, variant.name].filter(Boolean).join(" ") : asked.colour || null,
    category: product?.category?.trim() || null,
  };
}

/**
 * The question as a recipient reads it: the product, the colour, the category, then the buyer's own words.
 * `closed` is who settled it: the message then says so instead of asking for an answer.
 */
export function questionHtml(
  question: Pick<OwnerQuestion, "productName" | "colour" | "category">,
  buyerText: string,
  closed?: string,
  note?: string
): string {
  const line = (label: string, value: string | null) => (value ? `${label}: ${escapeTelegramHtml(value)}` : null);
  return [
    "❓ <b>سؤال من زبون</b>",
    line("المنتوج", question.productName),
    // A code with a dash stays whole after Arabic letters (lib/catalog/bidi.ts).
    line("اللون", question.colour ? ltr(question.colour) : null),
    line("الفئة", question.category),
    "",
    `«${escapeTelegramHtml(buyerText)}»`,
    ...(note ? [`ℹ️ ${escapeTelegramHtml(note)}`] : []),
    "",
    closed ? `✓ <b>تسكّر</b>: ${escapeTelegramHtml(closed)}` : "جاوب بـ Reply على هذي الرسالة.",
  ]
    .filter((part) => part !== null)
    .join("\n");
}

/**
 * The question to every recipient that does not have it yet. One failing
 * chat never holds up the others. Returns how many chats hold it now.
 */
async function sendQuestion(setup: AskSetup, question: OwnerQuestion, buyerText: string, note?: string): Promise<number> {
  const held = new Set(
    (await prisma.ownerQuestionMessage.findMany({ where: { questionId: question.id }, select: { chatId: true } })).map((row) => row.chatId)
  );
  for (const { chatId } of setup.recipients) {
    if (held.has(chatId)) continue;
    try {
      const { messageId } = await telegramSendMessage(setup.token, { chatId, html: questionHtml(question, buyerText, undefined, note) });
      if (messageId) {
        await prisma.ownerQuestionMessage.create({ data: { workspaceId: question.workspaceId, questionId: question.id, chatId, messageId } });
      }
      held.add(chatId);
    } catch (error) {
      console.error(`[Owner questions] ${question.id} not sent to a recipient:`, error instanceof Error ? error.message : error);
    }
  }
  return held.size;
}

export type AskOutcome =
  /** Asked, or joined a question already waiting: what the buyer is told now. */
  | { kind: "asked"; text: string }
  /** The buyer asked again before the answer came: told once that it is awaited; `text` is null when nothing is left to say. */
  | { kind: "waiting"; text: string | null }
  /** No recipient could be reached: the conversation goes to a person, as before. */
  | { kind: "unreachable" };

/** What the bot could answer, without the waiting message the model ended it with. */
function withoutMessage(partial: string | undefined, message: string): string {
  return (partial ?? "")
    .split(message)
    .join("")
    .replace(/[\s،,.:؛-]+$/u, "")
    .trim();
}

export async function askOwner(input: {
  setup: AskSetup;
  conversation: { id: string; workspaceId: string };
  triggerMid: string;
  /** The model's JSON, with its `ask_shop`. */
  output: unknown;
  /** What the bot could answer, already passed by the guard. */
  partial: string | undefined;
  /** The buyer's unanswered words, as written. */
  buyerText: string;
  /** The open questions the model was shown, in the order it saw them. */
  open: OpenQuestion[];
  products: CatalogProduct[];
  /** A line for the owner under the question: what the card lacks for the bot to answer alone. */
  note?: string;
}): Promise<AskOutcome> {
  const { setup, conversation, output, partial, open } = input;
  const buyerText = input.buyerText.trim().slice(0, 1000);
  const asked = readAskShop(output);
  const asking = { kind: "asked" as const, text: handoffText(partial, setup.waitMessage) };

  // The same question as one already waiting: no second message to the recipients.
  const same = asked.sameAs > 0 ? open[asked.sameAs - 1] : undefined;
  if (same) {
    const where = { questionId_conversationId: { questionId: same.id, conversationId: conversation.id } };
    const waiter = await prisma.ownerQuestionWaiter.findUnique({ where });
    if (waiter) {
      const said = withoutMessage(partial, setup.waitMessage);
      // Told once that the answer is still awaited, never a second time.
      const first = await prisma.ownerQuestionWaiter.updateMany({ where: { id: waiter.id, toldWaitingAt: null }, data: { toldWaitingAt: new Date() } });
      return { kind: "waiting", text: first.count === 1 ? handoffText(said || undefined, STILL_WAITING_MESSAGE) : said || null };
    }
    try {
      await prisma.ownerQuestionWaiter.create({ data: { questionId: same.id, conversationId: conversation.id, buyerText } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    // Answered in the same second: this buyer was not among the ones the answer went to.
    const now = await prisma.ownerQuestion.findUnique({ where: { id: same.id }, select: { status: true } });
    if (now?.status === "ANSWERED") {
      await getFacebookQueue().add(OWNER_ANSWER_JOB, { questionId: same.id }, { jobId: ownerJobId("answer", same.id, conversation.id) });
    }
    return asking;
  }

  const dedupeKey = `${conversation.id}:${input.triggerMid}`;
  let question = await prisma.ownerQuestion.findUnique({ where: { dedupeKey } });
  if (!question) {
    try {
      question = await prisma.ownerQuestion.create({
        data: {
          workspaceId: conversation.workspaceId,
          ...aboutOf(asked, input.products),
          question: asked.question || buyerText.slice(0, 300),
          dedupeKey,
          waiters: { create: { conversationId: conversation.id, buyerText } },
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      question = await prisma.ownerQuestion.findUniqueOrThrow({ where: { dedupeKey } });
    }
  }
  // A retried job, after the question was answered or handed off: nothing more to send.
  if (question.status !== "OPEN") return asking;

  if ((await sendQuestion(setup, question, buyerText, input.note)) === 0) {
    await prisma.ownerQuestion.updateMany({ where: { id: question.id, status: "OPEN" }, data: { status: "HANDED_OFF" } });
    return { kind: "unreachable" };
  }
  await getFacebookQueue().add(
    OWNER_REMIND_JOB,
    { questionId: question.id },
    { jobId: ownerJobId("remind", question.id), delay: REMINDER_DELAY_MS }
  );
  return asking;
}

// ─── A person answered the buyer first ──────────────────────────────────────

/**
 * A person of the team answered the buyer themselves, from the inbox or on
 * the Page: this buyer waits for the owner no longer. A question nobody else
 * waits for is closed with what the person wrote, so neither the reminder
 * nor the handoff follows, and its recipients are told (./jobs.ts). Nothing
 * is kept on its own: a person's message is not always the answer.
 *
 * Never throws: the person's reply went out whatever happens here.
 */
export async function closeForTeamReply(conversationId: string, text: string | null | undefined): Promise<void> {
  try {
    const waiting = await prisma.ownerQuestionWaiter.findMany({
      where: { conversationId, delivery: "PENDING", question: { status: "OPEN" } },
      select: { id: true, questionId: true },
    });
    for (const waiter of waiting) {
      await prisma.ownerQuestionWaiter.updateMany({ where: { id: waiter.id, delivery: "PENDING" }, data: { delivery: "TEAM" } });
      // Another buyer still waits for the owner's answer: the question stays open for them.
      if ((await prisma.ownerQuestionWaiter.count({ where: { questionId: waiter.questionId, delivery: { in: WAITING } } })) > 0) continue;
      // Only a question still open: an owner's answer in the same second wins, and is told the usual way.
      const closed = await prisma.ownerQuestion.updateMany({
        where: { id: waiter.questionId, status: "OPEN" },
        data: { status: "TEAM_ANSWERED", answer: text?.trim().slice(0, 1000) || TEAM_NO_TEXT, answeredByName: TEAM_NAME, answeredAt: new Date() },
      });
      if (closed.count === 1) {
        await getFacebookQueue().add(OWNER_TEAM_JOB, { questionId: waiter.questionId }, { jobId: ownerJobId("team", waiter.questionId) });
      }
    }
  } catch (error) {
    console.error("[Owner questions] A team reply did not close its question:", error instanceof Error ? error.message : error);
  }
}

/**
 * A recipient says what the team wrote was not the answer (a "سلام" closed
 * the question): it is open again. The buyers the team's message took off
 * the wait are back on it, whatever was kept from that message is dropped,
 * and the reminder runs anew, so the question cannot be lost in silence.
 * False when the question was not one a team reply closed.
 */
export async function reopenQuestion(question: Pick<OwnerQuestion, "id" | "workspaceId">, now = new Date()): Promise<boolean> {
  const opened = await prisma.ownerQuestion.updateMany({
    where: { id: question.id, workspaceId: question.workspaceId, status: "TEAM_ANSWERED" },
    data: { status: "OPEN", answer: null, answeredByChatId: null, answeredByName: null, answeredAt: null, remindedAt: null },
  });
  if (opened.count !== 1) return false;
  await prisma.ownerQuestionWaiter.updateMany({ where: { questionId: question.id, delivery: "TEAM" }, data: { delivery: "REOPENED" } });
  await prisma.savedAnswer.deleteMany({ where: { questionId: question.id, workspaceId: question.workspaceId } });
  const round = String(now.getTime());
  await getFacebookQueue().add(
    OWNER_REMIND_JOB,
    { questionId: question.id, round },
    { jobId: ownerJobId("remind", question.id, round), delay: REMINDER_DELAY_MS }
  );
  return true;
}
