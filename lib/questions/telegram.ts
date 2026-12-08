/**
 * The brand owner's side, on Telegram (docs/plan-change-4.md, sections 4 and 6):
 * reading an answer, finding the question it answers, keeping it, and the
 * buttons under the bot's messages.
 *
 * Which question an answer is for:
 *   - a Reply to a question (or to its reminder) names it exactly;
 *   - without a Reply, in a person's own chat with one question open, it is
 *     that one; with several open, the bot asks which, with a button each;
 *   - in a group a Reply is needed: whatever else is written there is not
 *     an answer.
 * Only the brand's active Telegram recipients answer. The first answer wins,
 * by one conditional update, so two answers in the same second are never
 * both sent to the buyer.
 *
 * A settled question is closed in every chat that holds it: its own message
 * says who answered, and the others read the answer under it. When a person
 * of the team answered the buyer themselves, nothing is kept until a
 * recipient presses "keep this answer".
 *
 * Whatever is not an answer goes on to the voice interview, as before.
 */
import type { OwnerQuestion, SavedAnswer } from "@/app/generated/prisma/client";
import {
  escapeTelegramHtml,
  telegramAnswerCallback,
  telegramEditMessage,
  telegramSendMessage,
  type TelegramCallback,
  type TelegramUpdate,
} from "@/lib/alerts/telegram";
import { prisma } from "@/lib/db/client";
import { isUniqueViolation } from "@/lib/facebook/conversations";
import { getFacebookQueue, OWNER_ANSWER_JOB, ownerJobId } from "@/lib/facebook/queue";
import { handleInterviewUpdate, type HandleOptions, type HandleResult } from "@/lib/knowledge/interview-run";
import { questionHtml, reopenQuestion, TEAM_NO_TEXT } from "./ask";

/** After a question is settled its buttons may still be pressed: the bot is read this long. */
const BUTTON_WINDOW_MS = 24 * 60 * 60_000;
const MAX_ANSWER_CHARS = 1000;
/** Telegram shows about this much of a button's label. */
const BUTTON_LABEL_CHARS = 48;

const LINES = {
  writeIt: "اكتبلي الجواب كتابة من فضلك، بـ Reply على السؤال.",
  which: "على أي سؤال هذا الجواب؟",
  lost: "ما لقيتش الجواب. عاود ابعثو بـ Reply على السؤال.",
  already: (answer: string) => `هذا السؤال تجاوب من قبل: «${answer}»\nإذا الجواب غالط، بدّلو من لوحة التحكم.`,
  byOther: (name: string, answer: string) => `✓ جاوب عليه ${name}:\n«${answer}»`,
  byTeam: (answer: string) => `✓ جاوب عليه الفريق في المحادثة:\n«${answer}»`,
  byTeamNoText: "✓ جاوب عليه الفريق في المحادثة (بعث مرفق بلا كتابة).",
  closedBy: (name: string) => `جاوب عليه ${name}`,
  closedByTeam: "جاوب عليه الفريق في المحادثة",
  keepIt: "احفظ هذا الجواب",
  keptBefore: "تحفظ من قبل.",
  reopenIt: "مازال ما تجاوبش، رجّع السؤال",
  reopened: "↩️ السؤال رجع مفتوح: واش كتب الفريق ماهوش الجواب. جاوب بـ Reply على رسالة السؤال.",
  reopenedBy: (name: string) => `↩️ ${name} رجّع السؤال: مازال ما تجاوبش. جاوب بـ Reply على رسالة السؤال.`,
  sent: "✓ الجواب راهو رايح للزبون.",
  notSent: "الزبون راهو مع الفريق، فالجواب ما يتبعثلوش.",
  keptCategory: (category: string) => `تحفظ لكل منتوجات الفئة «${category}»: المرة الجاية البوت يجاوب بيه وحدو.`,
  keptProduct: (name: string) => `تحفظ للمنتوج «${name}» برك: المرة الجاية البوت يجاوب بيه وحدو.`,
  keptBrand: "تحفظ في معلومات البراند: المرة الجاية البوت يجاوب بيه وحدو.",
  notKept: "ما تحفظش: ما عرفتش المنتوج في الكاتالوغ. راح لهذا الزبون برك.",
  forgotten: "ما تحفظش. الجواب راح لهذا الزبون برك.",
  productOnly: "لهذا المنتوج برك",
  dontKeep: "ما تحفظوش",
};

const handled = (outcome: HandleResult["outcome"] = "answered"): HandleResult => ({ outcome, committed: false });

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Never throws: a message that could not go out must not undo what was stored. */
async function say(token: string, message: Parameters<typeof telegramSendMessage>[1]): Promise<void> {
  try {
    await telegramSendMessage(token, message);
  } catch (error) {
    console.error("[Owner questions] Telegram message failed:", describe(error));
  }
}

// ─── Which bots are read ────────────────────────────────────────────────────

function liveWhere(now: Date) {
  return { OR: [{ status: "OPEN" }, { updatedAt: { gte: new Date(now.getTime() - BUTTON_WINDOW_MS) } }] };
}

/** The brands whose bot is read for answers: a question open, or settled within the day. */
export async function questionWorkspaces(now = new Date()): Promise<string[]> {
  const rows = await prisma.ownerQuestion.findMany({ where: liveWhere(now), select: { workspaceId: true }, distinct: ["workspaceId"], take: 500 });
  return rows.map((row) => row.workspaceId);
}

export async function hasLiveQuestion(workspaceId: string, now = new Date()): Promise<boolean> {
  return (await prisma.ownerQuestion.count({ where: { workspaceId, ...liveWhere(now) } })) > 0;
}

// ─── Keeping an answer ──────────────────────────────────────────────────────

/** Where an answer is kept by default: the category, the product when it has none, the brand for a question about the shop. */
function defaultScope(question: OwnerQuestion): { category: string | null; productId: string | null } | null {
  if (question.productId) {
    return question.category ? { category: question.category, productId: null } : { category: null, productId: question.productId };
  }
  // A product the catalog does not have: an answer about it must not become a fact about the whole shop.
  return question.productName ? null : { category: null, productId: null };
}

/** Kept once per question, however many times the same update is read. */
async function keep(question: OwnerQuestion, answer: string): Promise<SavedAnswer | null> {
  const scope = defaultScope(question);
  if (!scope) return null;
  try {
    return await prisma.savedAnswer.create({
      data: { workspaceId: question.workspaceId, ...scope, question: question.question, answer, questionId: question.id },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return prisma.savedAnswer.findUnique({ where: { questionId: question.id } });
  }
}

type Choice = { text: string; data: string };

/** Where an answer was kept, and the buttons that change it. */
function whereKept(question: OwnerQuestion, saved: SavedAnswer | null): { line: string; choices: Choice[] } {
  const forget = { text: LINES.dontKeep, data: `oq:n:${question.id}` };
  if (!saved) return { line: LINES.notKept, choices: [] };
  if (saved.productId) return { line: LINES.keptProduct(question.productName ?? ""), choices: [forget] };
  if (saved.category) {
    return { line: LINES.keptCategory(saved.category), choices: [{ text: LINES.productOnly, data: `oq:p:${question.id}` }, forget] };
  }
  return { line: LINES.keptBrand, choices: [forget] };
}

/** What the person who answered reads: whether it went to the buyer, where it was kept, and the buttons to change that. */
function confirmation(question: OwnerQuestion, saved: SavedAnswer | null, delivered: boolean) {
  const kept = whereKept(question, saved);
  return { html: escapeTelegramHtml(`${delivered ? LINES.sent : LINES.notSent}\n${kept.line}`), choices: kept.choices };
}

// ─── A settled question ─────────────────────────────────────────────────────

/**
 * Every chat that holds a question learns what became of it: the question's
 * own message says who closed it instead of asking for an answer (or asks
 * again, when `closedBy` is not given: it was sent back), and `html` comes
 * as a reply to it. The chat that did it (`except`) reads its own
 * confirmation instead. Never throws.
 */
async function tellChats(
  token: string,
  question: OwnerQuestion,
  note: { closedBy?: string; html: string; choices?: Choice[]; except?: string }
): Promise<void> {
  const [messages, asker] = await Promise.all([
    prisma.ownerQuestionMessage.findMany({
      where: { questionId: question.id },
      orderBy: [{ createdAt: "asc" }, { messageId: "asc" }],
      select: { chatId: true, messageId: true },
    }),
    prisma.ownerQuestionWaiter.findFirst({ where: { questionId: question.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { buyerText: true } }),
  ]);
  // The first message a chat got is the question itself: a reminder came after it.
  const asked = new Map<string, number>();
  for (const message of messages) if (!asked.has(message.chatId)) asked.set(message.chatId, message.messageId);
  const asking = questionHtml(question, asker?.buyerText ?? question.question, note.closedBy);
  for (const [chatId, messageId] of asked) {
    await telegramEditMessage(token, { chatId, messageId, html: asking }).catch((error) =>
      console.error("[Owner questions] Question's message not updated:", describe(error))
    );
    if (chatId !== note.except) await say(token, { chatId, html: note.html, choices: note.choices, replyTo: messageId });
  }
}

/**
 * A person of the team answered the buyer themselves (./ask.ts closed the
 * question): the recipients read what was written, with the button that
 * keeps it when there is something to keep, and the one that sends the
 * question back when what was written is not the answer.
 */
export function tellTeamAnswered(token: string, question: OwnerQuestion): Promise<void> {
  const text = question.answer && question.answer !== TEAM_NO_TEXT ? question.answer : null;
  return tellChats(token, question, {
    closedBy: LINES.closedByTeam,
    html: escapeTelegramHtml(text ? LINES.byTeam(text) : LINES.byTeamNoText),
    choices: [
      // Nothing to keep without words, or about a product the catalog does not have.
      ...(text && defaultScope(question) ? [{ text: LINES.keepIt, data: `oq:s:${question.id}` }] : []),
      { text: LINES.reopenIt, data: `oq:r:${question.id}` },
    ],
  });
}

// ─── An answer ──────────────────────────────────────────────────────────────

async function recordAnswer(input: {
  workspaceId: string;
  token: string;
  chatId: string;
  questionId: string;
  text: string;
  name: string | null;
  /** The owner's message, which the bot's lines reply to. */
  replyTo?: number;
}): Promise<void> {
  const { workspaceId, token, chatId, questionId, replyTo } = input;
  const answer = input.text.trim().slice(0, MAX_ANSWER_CHARS);
  const name = input.name?.trim() || "المسؤول";
  const question = await prisma.ownerQuestion.findFirst({ where: { id: questionId, workspaceId } });
  if (!question) return;

  // The same update read again after a failure: what follows is done again, and none of it twice.
  const again = question.answer !== null && question.answeredByChatId === chatId && question.answer === answer;
  let deliver = again && question.status === "ANSWERED";
  if (question.answer !== null && !again) {
    await say(token, { chatId, html: escapeTelegramHtml(LINES.already(question.answer)), replyTo });
    return;
  }
  if (!again) {
    const data = { answer, answeredByChatId: chatId, answeredByName: name, answeredAt: new Date() };
    // The first answer wins: only a question still open is answered.
    const won = await prisma.ownerQuestion.updateMany({ where: { id: questionId, status: "OPEN", answer: null }, data: { ...data, status: "ANSWERED" } });
    deliver = won.count === 1;
    if (!deliver) {
      // Handed to a person in the meantime: kept for the next buyer, sent to nobody.
      const late = await prisma.ownerQuestion.updateMany({ where: { id: questionId, status: "HANDED_OFF", answer: null }, data });
      if (late.count !== 1) {
        const settled = await prisma.ownerQuestion.findUnique({ where: { id: questionId }, select: { answer: true } });
        await say(token, { chatId, html: escapeTelegramHtml(LINES.already(settled?.answer ?? "")), replyTo });
        return;
      }
    }
  }

  // The buyer first, then the rest.
  if (deliver) await getFacebookQueue().add(OWNER_ANSWER_JOB, { questionId }, { jobId: ownerJobId("answer", questionId) });
  const saved = await keep(question, answer);
  // The question is closed for everyone; the others read who answered, and what.
  await tellChats(token, question, { closedBy: LINES.closedBy(name), html: escapeTelegramHtml(LINES.byOther(name, answer)), except: chatId });
  await say(token, { chatId, replyTo, ...confirmation(question, saved, deliver) });
}

async function isRecipient(workspaceId: string, chatId: string): Promise<boolean> {
  return (await prisma.alertRecipient.count({ where: { workspaceId, channel: "TELEGRAM", isActive: true, telegramChatId: chatId } })) > 0;
}

// ─── A pressed button ───────────────────────────────────────────────────────

async function pressed(workspaceId: string, token: string, chatId: string, callback: TelegramCallback): Promise<HandleResult> {
  const [, action, questionId] = callback.data.split(":");
  const done = async (notice?: string) => {
    await telegramAnswerCallback(token, callback.id, notice).catch((error) => console.error("[Owner questions] Callback not answered:", describe(error)));
    return handled();
  };
  const edit = (text: string, choices: Choice[] = []) =>
    telegramEditMessage(token, { chatId, messageId: callback.messageId, html: escapeTelegramHtml(text), choices }).catch((error) =>
      console.error("[Owner questions] Message not edited:", describe(error))
    );
  const question = questionId ? await prisma.ownerQuestion.findFirst({ where: { id: questionId, workspaceId } }) : null;
  if (!question || !(await isRecipient(workspaceId, chatId))) return done();

  if (action === "a") {
    // "Which question?": the answer is the message that question was asked under.
    if (!callback.repliedText?.trim()) return done(LINES.lost);
    await edit(`${LINES.which}\n← ${question.question}`);
    await recordAnswer({ workspaceId, token, chatId, questionId: question.id, text: callback.repliedText, name: callback.fromName });
    return done();
  }
  if (action === "s") {
    // "Keep this answer", under what a person of the team wrote to the buyer.
    if (question.status !== "TEAM_ANSWERED" || !question.answer || question.answer === TEAM_NO_TEXT) return done();
    // Kept once: whoever keeps it chooses where, like the person who answers.
    const kept = await prisma.savedAnswer.findUnique({ where: { questionId: question.id } });
    if (kept && question.answeredByChatId !== chatId) return done(LINES.keptBefore);
    await prisma.ownerQuestion.updateMany({ where: { id: question.id, status: "TEAM_ANSWERED" }, data: { answeredByChatId: chatId } });
    const where = whereKept(question, await keep(question, question.answer));
    await edit(`${LINES.byTeam(question.answer)}\n${where.line}`, where.choices);
    return done();
  }
  if (action === "r") {
    // "Not answered yet", under what a person of the team wrote: the question is the owner's again.
    if (!(await reopenQuestion(question))) return done();
    await edit(LINES.reopened);
    await tellChats(token, question, { html: escapeTelegramHtml(LINES.reopenedBy(callback.fromName?.trim() || "المسؤول")), except: chatId });
    return done();
  }
  // Where the answer is kept is the choice of the person who gave it, or who kept it.
  if (question.answeredByChatId !== chatId) return done();
  if (action === "p" && question.productId) {
    await prisma.savedAnswer.updateMany({ where: { questionId: question.id, workspaceId }, data: { productId: question.productId, category: null } });
    await edit(LINES.keptProduct(question.productName ?? ""));
  } else if (action === "n") {
    await prisma.savedAnswer.deleteMany({ where: { questionId: question.id, workspaceId } });
    await edit(LINES.forgotten);
  }
  return done();
}

// ─── One update ─────────────────────────────────────────────────────────────

/** An owner's answer or button: handled here. null: not one, so the voice interview reads the update. */
export async function handleOwnerUpdate(workspaceId: string, token: string, update: TelegramUpdate): Promise<HandleResult | null> {
  const chat = update.chat;
  if (!chat) return null;
  if (update.callback) return update.callback.data.startsWith("oq:") ? pressed(workspaceId, token, chat.id, update.callback) : null;
  const message = update.message;
  if (!message) return null;
  const text = (message.text ?? "").trim();

  const linked = message.replyToMessageId
    ? await prisma.ownerQuestionMessage.findUnique({
        where: { workspaceId_chatId_messageId: { workspaceId, chatId: chat.id, messageId: message.replyToMessageId } },
        select: { questionId: true },
      })
    : null;
  const questionId = linked?.questionId ?? null;
  let open: { id: string; question: string }[] = [];
  if (!questionId) {
    // Without a Reply: only a person's own chat, and never a command.
    if (chat.type !== "private" || text.startsWith("/")) return null;
    open = await prisma.ownerQuestion.findMany({
      where: { workspaceId, status: "OPEN", messages: { some: { chatId: chat.id } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 8,
      select: { id: true, question: true },
    });
    if (open.length === 0) return null;
    // A voice interview runs in this chat: what is written there answers the interview.
    if ((await prisma.knowledgeInterview.count({ where: { workspaceId, chatId: chat.id, status: "ACTIVE" } })) > 0) return null;
  }
  // A chat that is not one of the brand's active recipients answers nothing.
  if (!(await isRecipient(workspaceId, chat.id))) return handled("ignored");
  // A voice note, a photo, a sticker: the answer is asked in writing.
  if (!text) {
    await say(token, { chatId: chat.id, html: escapeTelegramHtml(LINES.writeIt), replyTo: message.messageId });
    return handled();
  }
  if (!questionId && open.length > 1) {
    await say(token, {
      chatId: chat.id,
      html: escapeTelegramHtml(LINES.which),
      replyTo: message.messageId,
      choices: open.map((question) => ({
        text: question.question.length > BUTTON_LABEL_CHARS ? `${question.question.slice(0, BUTTON_LABEL_CHARS - 1)}…` : question.question,
        data: `oq:a:${question.id}`,
      })),
    });
    return handled();
  }
  await recordAnswer({
    workspaceId,
    token,
    chatId: chat.id,
    questionId: questionId ?? open[0].id,
    text,
    name: message.fromName ?? message.fromUsername,
    replyTo: message.messageId,
  });
  return handled();
}

/** One update of a brand's bot: an owner's answer or button first, else the voice interview's. */
export async function handleBotUpdate(
  workspaceId: string,
  token: string,
  update: TelegramUpdate,
  options: HandleOptions = {}
): Promise<HandleResult> {
  return (await handleOwnerUpdate(workspaceId, token, update)) ?? handleInterviewUpdate(workspaceId, token, update, options);
}
