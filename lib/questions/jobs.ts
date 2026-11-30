/**
 * What follows a question put to the brand owner (docs/plan-change-4.md):
 * the answer sent to every buyer waiting for it, the one reminder, the
 * handoff to a person when nobody answered, and the word to the recipients
 * when a person of the team answered the buyer first. Four jobs of the
 * Facebook queue.
 *
 * Each buyer gets the answer once: the waiter's row is claimed (PENDING to
 * SENDING) before anything leaves, like a bot reply, so a retried job never
 * sends twice. A send Facebook did not take at all frees the claim.
 */
import type { Job } from "bullmq";
import type { OwnerQuestion, OwnerQuestionWaiter } from "@/app/generated/prisma/client";
import { telegramBotToken } from "@/lib/alerts/settings";
import { telegramSendMessage } from "@/lib/alerts/telegram";
import { getBotSettings } from "@/lib/bot/knowledge";
import { prisma } from "@/lib/db/client";
import { handOffLater, sendBotNotice } from "@/lib/facebook/bot-reply";
import { getFacebookQueue, OWNER_HANDOFF_JOB, OWNER_REMIND_JOB, ownerJobId, type OwnerQuestionJob } from "@/lib/facebook/queue";
import { isBotWindowOpen } from "@/lib/facebook/window";
import { HANDOFF_DELAY_MS, WAITING } from "./ask";
import { tellTeamAnswered } from "./telegram";

/** The buyer's question, then the owner's words as written: no model, so nothing can be added. */
export function answerText(buyerText: string, answer: string): string {
  const asked = buyerText.replace(/\s+/g, " ").trim();
  return `على سؤالك: "${asked.length > 300 ? `${asked.slice(0, 299)}…` : asked}" ← ${answer.trim()}`;
}

/** The colour codes of the question's product, kept left to right in what is sent (lib/catalog/bidi.ts). */
async function codesOf(question: Pick<OwnerQuestion, "workspaceId" | "productId">): Promise<string[]> {
  if (!question.productId) return [];
  const variants = await prisma.productVariant.findMany({
    where: { workspaceId: question.workspaceId, productId: question.productId },
    select: { code: true },
  });
  return variants.map((variant) => variant.code);
}

type Delivery = "sent" | "skipped" | "unconfirmed" | "failed" | "retry";

/** The answer to one waiting buyer, when the conversation is still the bot's and the Page may write to them. */
async function deliver(question: OwnerQuestion, waiter: OwnerQuestionWaiter, codes: string[]): Promise<Delivery> {
  const settle = (delivery: string, from = waiter.delivery) =>
    prisma.ownerQuestionWaiter.updateMany({ where: { id: waiter.id, delivery: from }, data: { delivery } });
  // A recipient sent the question back after the team's message did not answer it: they asked for this send.
  const reopened = waiter.delivery === "REOPENED";
  const conversation = await prisma.facebookConversation.findUnique({ where: { id: waiter.conversationId }, include: { page: true } });
  const page = conversation?.page;
  if (
    !conversation ||
    !page ||
    // A person talks with the buyer now: the answer is kept, not sent.
    (!reopened && (conversation.mode !== "BOT" || conversation.needsHuman)) ||
    page.status !== "ACTIVE" ||
    !page.accessToken ||
    !page.botEnabled ||
    // Past the 24 hours the Page cannot write: the bot answers from the saved answer when the buyer comes back.
    !isBotWindowOpen(conversation.lastInboundAt) ||
    !(await getBotSettings(conversation.workspaceId)).enabled
  ) {
    await settle("SKIPPED");
    return "skipped";
  }
  if ((await settle("SENDING")).count !== 1) return "skipped";
  const result = await sendBotNotice(conversation, answerText(waiter.buyerText, question.answer ?? ""), codes);
  if (result === "retry") {
    await settle(waiter.delivery, "SENDING");
    return "retry";
  }
  await settle(result === "sent" ? "SENT" : result === "unconfirmed" ? "UNCONFIRMED" : "FAILED", "SENDING");
  return result;
}

export async function processOwnerAnswerJob(job: Job<OwnerQuestionJob>): Promise<string> {
  const question = await prisma.ownerQuestion.findUnique({
    where: { id: job.data.questionId },
    include: { waiters: { where: { delivery: { in: WAITING } }, orderBy: { createdAt: "asc" } } },
  });
  // Answered after it was handed off: kept for the next buyer, sent to nobody.
  if (!question?.answer || question.status !== "ANSWERED") return "skipped";
  const codes = await codesOf(question);
  const outcomes: Delivery[] = [];
  for (const waiter of question.waiters) outcomes.push(await deliver(question, waiter, codes));
  if (outcomes.includes("retry")) {
    // Facebook could not be reached: BullMQ tries again; after the last try the buyer is left without it.
    if (job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw new Error("Facebook could not be reached for an owner's answer.");
    await prisma.ownerQuestionWaiter.updateMany({ where: { questionId: question.id, delivery: { in: WAITING } }, data: { delivery: "FAILED" } });
  }
  return `sent ${outcomes.filter((outcome) => outcome === "sent").length} of ${outcomes.length}`;
}

// ─── The reminder ───────────────────────────────────────────────────────────

/**
 * Reminders go out from 08:00 to 21:00 in Algeria. Returns how long to wait:
 * 0 inside those hours, else the time left until 08:00.
 */
export function reminderDelayMs(now: Date): number {
  // ponytail: Algeria is UTC+1 all year (no daylight saving); another brand's timezone needs a setting.
  const local = new Date(now.getTime() + 60 * 60_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (minutes >= 8 * 60 && minutes < 21 * 60) return 0;
  const next = new Date(local);
  next.setUTCHours(8, 0, 0, 0);
  if (minutes >= 21 * 60) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - local.getTime();
}

const REMINDER_HTML = "⏰ <b>تذكير</b>: هذا السؤال مازال يستنى جوابك، والزبون يستنى. جاوب بـ Reply.";

export async function processOwnerRemindJob(job: Job<OwnerQuestionJob>, now = new Date()): Promise<string> {
  const question = await prisma.ownerQuestion.findUnique({ where: { id: job.data.questionId }, include: { messages: { orderBy: { createdAt: "asc" } } } });
  if (!question || question.status !== "OPEN" || question.remindedAt) return "skipped";
  const wait = reminderDelayMs(now);
  if (wait > 0) {
    // At night: the question itself went out at once, the reminder waits for the morning.
    const { round } = job.data;
    await getFacebookQueue().add(OWNER_REMIND_JOB, job.data, { jobId: ownerJobId("remind", question.id, round ? `morning_${round}` : "morning"), delay: wait });
    return "postponed";
  }
  // Queued before the reminder is marked: whatever happens next, a buyer never waits without this handoff coming.
  await getFacebookQueue().add(OWNER_HANDOFF_JOB, job.data, { jobId: ownerJobId("handoff", question.id, job.data.round), delay: HANDOFF_DELAY_MS });
  const first = await prisma.ownerQuestion.updateMany({ where: { id: question.id, status: "OPEN", remindedAt: null }, data: { remindedAt: now } });
  if (first.count !== 1) return "skipped";

  const token = await telegramBotToken(question.workspaceId);
  if (!token) return "reminded";
  // One reminder per chat, as a reply to the question, so answering either one finds it.
  const asked = new Map(question.messages.map((message) => [message.chatId, message.messageId]));
  for (const [chatId, messageId] of asked) {
    try {
      const sent = await telegramSendMessage(token, { chatId, html: REMINDER_HTML, replyTo: messageId });
      if (sent.messageId) {
        await prisma.ownerQuestionMessage.create({ data: { workspaceId: question.workspaceId, questionId: question.id, chatId, messageId: sent.messageId } });
      }
    } catch (error) {
      console.error(`[Owner questions] Reminder for ${question.id} not sent:`, error instanceof Error ? error.message : error);
    }
  }
  return "reminded";
}

// ─── Nobody answered ────────────────────────────────────────────────────────

/** Why the conversation went to a person, as the team reads it in the alert. */
export function unansweredReason(question: string): string {
  return `ما جاوب حتى واحد في Telegram على سؤال الزبون: ${question}`.slice(0, 300);
}

/**
 * Thirty minutes after the reminder with no answer: every conversation
 * waiting for the question goes to a person, the usual way. Safe to run
 * again: a conversation already handed off is left alone.
 */
export async function processOwnerHandoffJob(job: Job<OwnerQuestionJob>): Promise<string> {
  const { questionId } = job.data;
  // Only after this round's reminder: a question sent back to the owner starts its wait again, and
  // the handoff of the round before it must not cut that short.
  await prisma.ownerQuestion.updateMany({ where: { id: questionId, status: "OPEN", remindedAt: { not: null } }, data: { status: "HANDED_OFF" } });
  const question = await prisma.ownerQuestion.findUnique({ where: { id: questionId }, include: { waiters: { where: { delivery: { in: WAITING } } } } });
  // The answer came first.
  if (!question || question.status !== "HANDED_OFF") return "skipped";
  let handed = 0;
  for (const waiter of question.waiters) {
    if (await handOffLater(waiter.conversationId, { category: "NOT_IN_KB", reason: unansweredReason(question.question) })) handed += 1;
    await prisma.ownerQuestionWaiter.updateMany({ where: { id: waiter.id, delivery: { in: WAITING } }, data: { delivery: "HANDED_OFF" } });
  }
  return `handed off ${handed} of ${question.waiters.length}`;
}

// ─── A person answered the buyer first ──────────────────────────────────────

/**
 * A person of the team answered the buyer themselves and ./ask.ts closed the
 * question: every chat that holds it is told, once (the job has a fixed ID).
 */
export async function processOwnerTeamJob(job: Job<OwnerQuestionJob>): Promise<string> {
  const question = await prisma.ownerQuestion.findUnique({ where: { id: job.data.questionId } });
  if (!question || question.status !== "TEAM_ANSWERED") return "skipped";
  const token = await telegramBotToken(question.workspaceId);
  if (!token) return "skipped";
  await tellTeamAnswered(token, question);
  return "told";
}
