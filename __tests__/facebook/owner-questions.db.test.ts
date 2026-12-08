/**
 * Questions to the brand owner on Telegram (docs/plan-change-4.md), on a real
 * PostgreSQL; Gemini, Graph and Telegram mocked.
 *
 * What rests on the database: one question however often a job runs, the
 * first answer winning, each waiting buyer getting it once, one reminder,
 * one handoff when nobody answered, a kept answer showing on its own
 * category's products only, and a question closing when a person of the
 * team answers the buyer themselves.
 *
 * The tests share one brand and run in order: each builds on the questions
 * the ones before it left.
 *
 * Skipped unless TEST_DATABASE_URL points at a disposable database.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Job } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../app/generated/prisma/client";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
const graph = vi.hoisted(() => ({ sendMessage: vi.fn(), getMessengerProfileName: vi.fn() }));
vi.mock("@/lib/facebook/graph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/graph")>()),
  ...graph,
}));
const ai = vi.hoisted(() => ({ generateJson: vi.fn() }));
vi.mock("@/lib/ai/gemini", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ai/gemini")>()),
  ...ai,
}));
const queue = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("@/lib/facebook/pages", () => ({ pageToken: () => "PAGE_TOKEN" }));
vi.mock("@/lib/facebook/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/queue")>()),
  getFacebookQueue: () => queue,
}));
const telegram = vi.hoisted(() => ({ telegramSendMessage: vi.fn(), telegramAnswerCallback: vi.fn(), telegramEditMessage: vi.fn() }));
vi.mock("@/lib/alerts/telegram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/alerts/telegram")>()),
  ...telegram,
}));
vi.mock("@/lib/alerts/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/alerts/settings")>()),
  telegramBotToken: async () => "TG_TOKEN",
}));

import type { TelegramIncomingMessage, TelegramUpdate } from "../../lib/alerts/telegram";
import { DEFAULT_ASK_OWNER_MESSAGE } from "../../lib/bot/knowledge";
import { loadCatalogForBot } from "../../lib/catalog/bot";
import { normalizeCode } from "../../lib/catalog/codes";
import { processBotReplyJob } from "../../lib/facebook/bot-reply";
import { FacebookApiError } from "../../lib/facebook/graph";
import { handOffConversation } from "../../lib/facebook/handoff";
import { sendHumanReply } from "../../lib/facebook/human-reply";
import { processMessageJob } from "../../lib/facebook/messages";
import {
  OWNER_ANSWER_JOB,
  OWNER_HANDOFF_JOB,
  OWNER_REMIND_JOB,
  OWNER_TEAM_JOB,
  ownerJobId,
  type FacebookBotReplyJob,
  type FacebookMessageJob,
  type OwnerQuestionJob,
} from "../../lib/facebook/queue";
import { HANDOFF_DELAY_MS, REMINDER_DELAY_MS, STILL_WAITING_MESSAGE, TEAM_NO_TEXT } from "../../lib/questions/ask";
import {
  answerText,
  processOwnerAnswerJob,
  processOwnerHandoffJob,
  processOwnerRemindJob,
  processOwnerTeamJob,
  reminderDelayMs,
  unansweredReason,
} from "../../lib/questions/jobs";
import { deleteSavedAnswer, listQuestionsAndAnswers, updateSavedAnswer } from "../../lib/questions/saved";
import { handleOwnerUpdate, hasLiveQuestion, questionWorkspaces } from "../../lib/questions/telegram";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "prisma", "migrations");
const schema = `owner_questions_${randomBytes(4).toString("hex")}`;
const HOUR = 60 * 60_000;
/** 11:00 in Algeria: reminders go out. */
const DAY = new Date("2026-11-30T10:00:00Z");
/** 23:00 in Algeria: they wait for 08:00. */
const NIGHT = new Date("2026-11-30T22:00:00Z");
let sql: Client;
let seq = 0;

function message(data: Partial<FacebookMessageJob> & Pick<FacebookMessageJob, "psid">, page = { id: "fp_a", pageId: "1001" }) {
  seq += 1;
  return {
    id: `msg_job_${seq}`,
    name: "fb-message",
    data: {
      facebookPageId: page.id,
      pageId: page.pageId,
      kind: "message",
      mid: `m_${seq}`,
      text: "سلام",
      attachments: [],
      sentAt: new Date(Date.now() + seq).toISOString(),
      ...data,
    },
  } as unknown as Job<FacebookMessageJob>;
}

/** The bot job the last stored message queued. */
function queuedBotJob(): Job<FacebookBotReplyJob> {
  const [name, data] = queue.add.mock.calls.at(-1)!;
  expect(name).toBe("fb-bot-reply");
  return { id: "fbr", name, data, attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job<FacebookBotReplyJob>;
}

function ownerJob(questionId: string, attemptsMade = 0): Job<OwnerQuestionJob> {
  return { id: "oq", data: { questionId }, attemptsMade, opts: { attempts: 3 } } as unknown as Job<OwnerQuestionJob>;
}

/** The model does not know: it reports the question for the shop's owner. */
function notKnown(askShop: { question?: string; product?: string; colour?: string; same_as?: number } = {}) {
  ai.generateJson.mockResolvedValue({
    data: {
      handoff: true,
      category: "NOT_IN_KB",
      reason: "ما كاينش في المعلومات",
      reply: "",
      ask_shop: { question: "", product: "", colour: "", same_as: 0, ...askShop },
    },
    result: { text: "", finishReason: "STOP", usage: null },
  });
}

let updateId = 5000;
function chatOf(id: string, type = "private") {
  return { id, title: null, type, username: null };
}
/** A message of a recipient to the brand's bot. */
function tgMessage(chatId: string, text: string | null, extra: Partial<TelegramIncomingMessage> = {}, type = "private"): TelegramUpdate {
  updateId += 1;
  return {
    updateId,
    chat: chatOf(chatId, type),
    message: { messageId: updateId, date: 0, text, fromUsername: null, voice: null, audio: null, fromName: "Amine", ...extra },
  };
}
/** A pressed button under one of the bot's messages. */
function tgButton(chatId: string, data: string, repliedText: string | null = null): TelegramUpdate {
  updateId += 1;
  return { updateId, chat: chatOf(chatId), message: null, callback: { id: `cb_${updateId}`, data, messageId: 77, fromName: "Amine", repliedText } };
}

const answer = (update: TelegramUpdate, workspaceId = "ws_a") => handleOwnerUpdate(workspaceId, "TG_TOKEN", update);
/** What the bot wrote on Telegram: chat and text, in order. */
const told = () => telegram.telegramSendMessage.mock.calls.map(([, sent]) => [sent.chatId, sent.html] as [string, string]);

describe.skipIf(!databaseUrl)("Questions to the brand owner on PostgreSQL", () => {
  beforeAll(async () => {
    sql = new Client({ connectionString: databaseUrl });
    await sql.connect();
    await sql.query(`CREATE SCHEMA "${schema}"`);
    await sql.query(`SET search_path TO "${schema}"`);
    for (const dir of readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()) {
      await sql.query(readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8"));
    }
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }, { schema }) });
    state.db = db;
    await db.user.create({ data: { id: "owner", email: "owner@agency.test" } });
    for (const [workspace, page, pageId] of [
      ["ws_a", "fp_a", "1001"],
      ["ws_b", "fp_b", "2002"],
    ]) {
      await db.workspace.create({ data: { id: workspace, name: workspace, ownerId: "owner" } });
      await db.facebookPage.create({ data: { id: page, workspaceId: workspace, pageId, name: page, accessToken: "enc" } });
    }
    // Brand A asks its owner; brand B left it off (the default).
    await db.botSettings.create({ data: { workspaceId: "ws_a", enabled: true, askOwnerEnabled: true } });
    await db.botSettings.create({ data: { workspaceId: "ws_b", enabled: true } });
    await db.product.createMany({
      data: [
        { id: "p_wall1", workspaceId: "ws_a", name: "ورق جدران فاخر", price: "3500 DA", category: "ورق جدران" },
        // An older card: its category is still a line of its description.
        { id: "p_wall2", workspaceId: "ws_a", name: "ورق جدران كلاسيك", price: "2500 DA", description: "رولو 10 متر\nالفئة: ورق جدران" },
        { id: "p_floor", workspaceId: "ws_a", name: "باركي", price: "1800 DA", category: "أرضيات" },
      ],
    });
    await db.productVariant.create({
      data: { workspaceId: "ws_a", productId: "p_wall1", code: "88-01", codeKey: normalizeCode("88-01"), name: "بني" },
    });
    await db.alertRecipient.createMany({
      data: [
        { id: "r_111", workspaceId: "ws_a", channel: "TELEGRAM", label: "Amine", telegramChatId: "111", isDefault: true },
        { id: "r_222", workspaceId: "ws_a", channel: "TELEGRAM", label: "Lina", telegramChatId: "222", isDefault: true },
        { id: "r_333", workspaceId: "ws_a", channel: "TELEGRAM", label: "Gone", telegramChatId: "333", isDefault: true, isActive: false },
        { id: "r_mail", workspaceId: "ws_a", channel: "EMAIL", label: "Mail", email: "team@shop.test", isDefault: true },
        { id: "r_b", workspaceId: "ws_b", channel: "TELEGRAM", label: "Other brand", telegramChatId: "111", isDefault: true },
      ],
    });
  }, 60_000);

  afterAll(async () => {
    await state.db?.$disconnect();
    if (sql) {
      await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    }
  });

  let telegramSeq = 100;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("GOOGLE_API_KEY", "AIza-test");
    graph.getMessengerProfileName.mockResolvedValue(null);
    let n = 0;
    graph.sendMessage.mockImplementation(async () => {
      n += 1;
      return { recipient_id: "x", message_id: `m_out_${seq}_${n}` };
    });
    telegram.telegramSendMessage.mockImplementation(async () => ({ messageId: (telegramSeq += 1) }));
    telegram.telegramAnswerCallback.mockResolvedValue(undefined);
    telegram.telegramEditMessage.mockResolvedValue(undefined);
    notKnown();
  });

  async function buyerAsks(psid: string, text: string, page = { id: "fp_a", pageId: "1001" }) {
    await processMessageJob(message({ psid, text }, page));
    return processBotReplyJob(queuedBotJob());
  }

  async function conversationOf(psid: string, facebookPageId = "fp_a") {
    return state.db.facebookConversation.findUniqueOrThrow({
      where: { facebookPageId_psid: { facebookPageId, psid } },
      include: { messages: { orderBy: [{ sentAt: "asc" }, { createdAt: "asc" }] }, events: true },
    });
  }
  const botTexts = async (psid: string) =>
    (await conversationOf(psid)).messages.filter((row) => row.author === "BOT").map((row) => row.text);

  /** A question by its wording, with the buyers waiting and the Telegram messages that carry it. */
  async function questionOf(question: string) {
    return state.db.ownerQuestion.findFirstOrThrow({
      where: { question },
      include: { waiters: { orderBy: { createdAt: "asc" } }, messages: { orderBy: { createdAt: "asc" } } },
    });
  }
  /** The bot's message that carries a question in a chat: what a recipient replies to. */
  async function askedIn(questionId: string, chatId: string) {
    return (await state.db.ownerQuestionMessage.findFirstOrThrow({ where: { questionId, chatId }, orderBy: { createdAt: "asc" } })).messageId;
  }
  /** The owner's answers each product's card carries. */
  async function keptOn() {
    const catalog = await loadCatalogForBot("ws_a");
    return Object.fromEntries(catalog.products.map((product) => [product.id, product.objections.map((entry) => entry.answer)]));
  }

  const WASHABLE = "واش ورق الجدران الفاخر يتغسل بالماء؟";
  const WASHABLE_ANSWER = "إيه يتغسل بالماء والصابون";

  it("a question the bot cannot answer goes to the brand's Telegram recipients, and the buyer stays with the bot", async () => {
    notKnown({ question: WASHABLE, product: "ورق جدران فاخر", colour: "88-01" });
    await processMessageJob(message({ psid: "p_1", text: "واش ورق جدران فاخر 88-01 يتغسل بالماء؟" }));
    const job = queuedBotJob();
    await expect(processBotReplyJob(job)).resolves.toBe("asked_owner");
    // The model was offered the way to ask.
    expect(JSON.stringify(ai.generateJson.mock.calls.at(-1))).toContain("ask_shop");

    const conversation = await conversationOf("p_1");
    expect(conversation).toMatchObject({ mode: "BOT", needsHuman: false });
    expect(conversation.events.filter((event) => event.type === "HANDOFF")).toEqual([]);
    expect(await botTexts("p_1")).toEqual([DEFAULT_ASK_OWNER_MESSAGE]);

    const question = await questionOf(WASHABLE);
    expect(question).toMatchObject({
      workspaceId: "ws_a",
      status: "OPEN",
      productId: "p_wall1",
      productName: "ورق جدران فاخر",
      colour: "88-01 بني",
      category: "ورق جدران",
      answer: null,
    });
    expect(question.waiters).toEqual([
      expect.objectContaining({ conversationId: conversation.id, delivery: "PENDING", buyerText: "واش ورق جدران فاخر 88-01 يتغسل بالماء؟" }),
    ]);
    // One message per active Telegram recipient: not the one switched off, not the email one.
    expect(telegram.telegramSendMessage.mock.calls.map(([token, sent]) => [token, sent.chatId])).toEqual([
      ["TG_TOKEN", "111"],
      ["TG_TOKEN", "222"],
    ]);
    const html = told()[0][1];
    expect(html).toContain("المنتوج: ورق جدران فاخر");
    // The dashed code keeps its order after Arabic letters.
    expect(html).toContain("اللون: ‎88-01 بني");
    expect(html).toContain("الفئة: ورق جدران");
    expect(html).toContain("«واش ورق جدران فاخر 88-01 يتغسل بالماء؟»");
    expect(question.messages.map((row) => row.chatId)).toEqual(["111", "222"]);
    expect(queue.add).toHaveBeenCalledWith(
      OWNER_REMIND_JOB,
      { questionId: question.id },
      { jobId: ownerJobId("remind", question.id), delay: REMINDER_DELAY_MS }
    );

    // The same job run again: nothing is asked or said twice.
    telegram.telegramSendMessage.mockClear();
    await expect(processBotReplyJob(job)).resolves.toBe("duplicate");
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();
    expect(await state.db.ownerQuestion.count()).toBe(1);
    expect(await botTexts("p_1")).toEqual([DEFAULT_ASK_OWNER_MESSAGE]);
  });

  it("other buyers with the same question join the wait: the recipients get no second message", async () => {
    notKnown({ question: "يتغسل؟", product: "ورق جدران فاخر", same_as: 1 });
    await expect(buyerAsks("p_2", "ورق جدران فاخر يتغسل ولا لا؟")).resolves.toBe("asked_owner");
    // The model was shown the question that already waits.
    expect(JSON.stringify(ai.generateJson.mock.calls.at(-1))).toContain(WASHABLE);
    await expect(buyerAsks("p_3", "ورق جدران فاخر نغسلو عادي؟")).resolves.toBe("asked_owner");
    await expect(buyerAsks("p_4", "ورق جدران فاخر يتحمل الماء؟")).resolves.toBe("asked_owner");

    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();
    expect(await state.db.ownerQuestion.count()).toBe(1);
    expect((await questionOf(WASHABLE)).waiters).toHaveLength(4);
    expect(await botTexts("p_2")).toEqual([DEFAULT_ASK_OWNER_MESSAGE]);

    // Asking again before the answer came: told once that it is awaited, then nothing.
    await expect(buyerAsks("p_2", "ورق جدران فاخر، جاوبوني")).resolves.toBe("asked_owner");
    expect(await botTexts("p_2")).toEqual([DEFAULT_ASK_OWNER_MESSAGE, STILL_WAITING_MESSAGE]);
    await expect(buyerAsks("p_2", "ورق جدران فاخر ؟؟")).resolves.toBe("waiting_owner");
    expect(await botTexts("p_2")).toEqual([DEFAULT_ASK_OWNER_MESSAGE, STILL_WAITING_MESSAGE]);
    expect((await questionOf(WASHABLE)).waiters).toHaveLength(4);
    expect(await conversationOf("p_2")).toMatchObject({ mode: "BOT", needsHuman: false });
  });

  it("only the brand's active recipients answer, and an answer is asked in writing", async () => {
    const question = await questionOf(WASHABLE);
    const in222 = await askedIn(question.id, "222");

    await state.db.alertRecipient.update({ where: { id: "r_222" }, data: { isActive: false } });
    await expect(answer(tgMessage("222", "إيه", { replyToMessageId: in222 }))).resolves.toMatchObject({ outcome: "ignored" });
    await state.db.alertRecipient.update({ where: { id: "r_222" }, data: { isActive: true } });
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();

    // A voice note: no text to send to the buyer.
    await answer(tgMessage("222", null, { replyToMessageId: in222 }));
    expect(told()).toEqual([["222", expect.stringContaining("اكتبلي الجواب كتابة")]]);

    // Another brand's bot, reading a Reply to a message that is not its own: not an answer.
    await expect(answer(tgMessage("111", "إيه", { replyToMessageId: await askedIn(question.id, "111") }), "ws_b")).resolves.toBeNull();

    expect(await questionOf(WASHABLE)).toMatchObject({ status: "OPEN", answer: null });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("the first answer wins, is kept for the category, and a second answer changes nothing", async () => {
    const question = await questionOf(WASHABLE);
    const first = tgMessage("111", WASHABLE_ANSWER, { replyToMessageId: await askedIn(question.id, "111"), fromName: "Amine" });
    await expect(answer(first)).resolves.toMatchObject({ outcome: "answered" });

    expect(await questionOf(WASHABLE)).toMatchObject({
      status: "ANSWERED",
      answer: WASHABLE_ANSWER,
      answeredByChatId: "111",
      answeredByName: "Amine",
    });
    expect(queue.add.mock.calls).toEqual([[OWNER_ANSWER_JOB, { questionId: question.id }, { jobId: ownerJobId("answer", question.id) }]]);
    expect(await state.db.savedAnswer.findMany()).toEqual([
      expect.objectContaining({ workspaceId: "ws_a", category: "ورق جدران", productId: null, question: WASHABLE, answer: WASHABLE_ANSWER, isActive: true }),
    ]);
    // The other recipient reads who answered, and what, under the question; the one who answered reads where it
    // was kept, with the two buttons.
    const [in111, in222] = [await askedIn(question.id, "111"), await askedIn(question.id, "222")];
    expect(told()).toEqual([
      ["222", `✓ جاوب عليه Amine:\n«${WASHABLE_ANSWER}»`],
      ["111", expect.stringContaining("تحفظ لكل منتوجات الفئة «ورق جدران»")],
    ]);
    expect(telegram.telegramSendMessage.mock.calls[0][1]).toMatchObject({ replyTo: in222 });
    // The question is closed in both chats: its own message says who answered instead of asking for an answer.
    const closed = telegram.telegramEditMessage.mock.calls.map(([, edit]) => [edit.chatId, edit.messageId, edit.html]);
    expect(closed).toEqual([
      ["111", in111, expect.stringContaining("تسكّر</b>: جاوب عليه Amine")],
      ["222", in222, expect.stringContaining("تسكّر</b>: جاوب عليه Amine")],
    ]);
    expect(closed[1][2]).toContain("«واش ورق جدران فاخر 88-01 يتغسل بالماء؟»");
    expect(closed[1][2]).not.toContain("جاوب بـ Reply");
    expect(telegram.telegramSendMessage.mock.calls[1][1]).toMatchObject({
      replyTo: first.message!.messageId,
      choices: [
        { text: "لهذا المنتوج برك", data: `oq:p:${question.id}` },
        { text: "ما تحفظوش", data: `oq:n:${question.id}` },
      ],
    });

    // A second answer, from the other recipient.
    vi.clearAllMocks();
    await answer(tgMessage("222", "لا ما يتغسلش", { replyToMessageId: await askedIn(question.id, "222"), fromName: "Lina" }));
    expect(told()).toEqual([["222", expect.stringContaining("تجاوب من قبل")]]);
    expect(queue.add).not.toHaveBeenCalled();
    // The first update read again after a crash: nothing is kept twice.
    await answer(first);
    expect(await questionOf(WASHABLE)).toMatchObject({ status: "ANSWERED", answer: WASHABLE_ANSWER, answeredByChatId: "111" });
    expect(await state.db.savedAnswer.count()).toBe(1);
  });

  it("the answer reaches each waiting buyer once: not one who is with a person, not one past the 24 hours", async () => {
    const question = await questionOf(WASHABLE);
    const [one, two, three, four] = await Promise.all(["p_1", "p_2", "p_3", "p_4"].map((psid) => conversationOf(psid)));
    await state.db.facebookConversation.update({ where: { id: three.id }, data: { mode: "HUMAN", needsHuman: true } });
    await state.db.facebookConversation.update({ where: { id: four.id }, data: { lastInboundAt: new Date(Date.now() - 25 * HOUR) } });

    // Facebook cannot be reached: nothing is marked sent, and the job is tried again.
    graph.sendMessage.mockRejectedValueOnce(new FacebookApiError("Network down", "unreachable"));
    await expect(processOwnerAnswerJob(ownerJob(question.id))).rejects.toThrow();
    const deliveries = async () =>
      Object.fromEntries((await questionOf(WASHABLE)).waiters.map((waiter) => [waiter.conversationId, waiter.delivery]));
    expect(await deliveries()).toEqual({ [one.id]: "PENDING", [two.id]: "SENT", [three.id]: "SKIPPED", [four.id]: "SKIPPED" });

    await expect(processOwnerAnswerJob(ownerJob(question.id, 1))).resolves.toBe("sent 1 of 1");
    expect(await deliveries()).toEqual({ [one.id]: "SENT", [two.id]: "SENT", [three.id]: "SKIPPED", [four.id]: "SKIPPED" });
    // Each buyer reads their own question, then the owner's words as written.
    expect((await botTexts("p_1")).at(-1)).toBe(answerText("واش ورق جدران فاخر 88-01 يتغسل بالماء؟", WASHABLE_ANSWER));
    expect((await botTexts("p_2")).at(-1)).toBe(answerText("ورق جدران فاخر يتغسل ولا لا؟", WASHABLE_ANSWER));
    expect(await botTexts("p_3")).toEqual([DEFAULT_ASK_OWNER_MESSAGE]);
    expect(await botTexts("p_4")).toEqual([DEFAULT_ASK_OWNER_MESSAGE]);
    // The code inside the buyer's own words leaves with its left-to-right mark.
    expect(graph.sendMessage.mock.calls.some((call) => JSON.stringify(call).includes("‎88-01"))).toBe(true);

    // Run again: nobody gets it twice.
    graph.sendMessage.mockClear();
    await expect(processOwnerAnswerJob(ownerJob(question.id))).resolves.toBe("sent 0 of 0");
    expect(graph.sendMessage).not.toHaveBeenCalled();
    expect(await conversationOf("p_1")).toMatchObject({ mode: "BOT", needsHuman: false });
  });

  it("a kept answer shows on its category's products only, and the buttons narrow it or drop it", async () => {
    const question = await questionOf(WASHABLE);
    expect(await keptOn()).toEqual({ p_wall1: [WASHABLE_ANSWER], p_wall2: [WASHABLE_ANSWER], p_floor: [] });

    // Where an answer is kept is the choice of the person who gave it.
    await answer(tgButton("222", `oq:n:${question.id}`));
    expect(await state.db.savedAnswer.count()).toBe(1);

    await answer(tgButton("111", `oq:p:${question.id}`));
    expect(await keptOn()).toEqual({ p_wall1: [WASHABLE_ANSWER], p_wall2: [], p_floor: [] });
    expect(telegram.telegramEditMessage).toHaveBeenCalledWith("TG_TOKEN", expect.objectContaining({ chatId: "111", messageId: 77 }));

    await answer(tgButton("111", `oq:n:${question.id}`));
    expect(await keptOn()).toEqual({ p_wall1: [], p_wall2: [], p_floor: [] });
    expect(await state.db.savedAnswer.count()).toBe(0);
    // Every press is acknowledged, or Telegram keeps the button spinning.
    expect(telegram.telegramAnswerCallback).toHaveBeenCalledTimes(3);
  });

  const FRIDAY = "واش تخدمو نهار الجمعة؟";
  const CURTAINS = "عندكم ستائر؟";
  const WATERPROOF = "الباركي يقاوم الماء؟";

  it("without a Reply, a person's own chat answers its one open question; a group, a command or a running interview does not", async () => {
    notKnown({ question: FRIDAY });
    await expect(buyerAsks("p_5", "واش تخدمو نهار الجمعة؟")).resolves.toBe("asked_owner");
    const question = await questionOf(FRIDAY);
    expect(question).toMatchObject({ status: "OPEN", productId: null, productName: null, category: null });
    vi.clearAllMocks();

    await expect(answer(tgMessage("111", "إيه نخدمو", {}, "supergroup"))).resolves.toBeNull();
    await expect(answer(tgMessage("111", "/start"))).resolves.toBeNull();
    const interview = await state.db.knowledgeInterview.create({ data: { workspaceId: "ws_a", chatId: "111", status: "ACTIVE", productIds: [] } });
    await expect(answer(tgMessage("111", "إيه نخدمو"))).resolves.toBeNull();
    await state.db.knowledgeInterview.delete({ where: { id: interview.id } });
    expect(await questionOf(FRIDAY)).toMatchObject({ status: "OPEN", answer: null });

    await expect(answer(tgMessage("111", "نخدمو من السبت للخميس"))).resolves.toMatchObject({ outcome: "answered" });
    expect(await questionOf(FRIDAY)).toMatchObject({ status: "ANSWERED", answer: "نخدمو من السبت للخميس" });
    // About the shop itself: kept among the brand's own questions, which every answer reads.
    expect((await loadCatalogForBot("ws_a")).savedFaq).toEqual([
      { kind: "FAQ", title: FRIDAY, content: "نخدمو من السبت للخميس", price: null, isActive: true },
    ]);
    expect(told().at(-1)).toEqual(["111", expect.stringContaining("تحفظ في معلومات البراند")]);
  });

  it("with several questions open, the bot asks which one, and the pressed button links the answer", async () => {
    notKnown({ question: CURTAINS, product: "ستائر" });
    await expect(buyerAsks("p_6", "عندكم ستائر؟")).resolves.toBe("asked_owner");
    notKnown({ question: WATERPROOF, product: "باركي" });
    await expect(buyerAsks("p_7", "باركي يقاوم الماء؟")).resolves.toBe("asked_owner");
    const [curtains, waterproof] = [await questionOf(CURTAINS), await questionOf(WATERPROOF)];
    // A product the catalog does not have is still named to the owner.
    expect(curtains).toMatchObject({ productId: null, productName: "ستائر" });
    expect(waterproof).toMatchObject({ productId: "p_floor", category: "أرضيات" });
    vi.clearAllMocks();

    await answer(tgMessage("111", "إيه كاين"));
    expect(telegram.telegramSendMessage.mock.calls.map(([, sent]) => sent)).toEqual([
      expect.objectContaining({
        chatId: "111",
        html: "على أي سؤال هذا الجواب؟",
        choices: [
          { text: CURTAINS, data: `oq:a:${curtains.id}` },
          { text: WATERPROOF, data: `oq:a:${waterproof.id}` },
        ],
      }),
    ]);
    expect(await questionOf(CURTAINS)).toMatchObject({ status: "OPEN", answer: null });

    // A button whose answer Telegram no longer carries: asked again, nothing recorded.
    await answer(tgButton("111", `oq:a:${waterproof.id}`));
    expect(telegram.telegramAnswerCallback).toHaveBeenLastCalledWith("TG_TOKEN", expect.any(String), expect.stringContaining("ما لقيتش الجواب"));
    expect(await questionOf(WATERPROOF)).toMatchObject({ status: "OPEN", answer: null });

    vi.clearAllMocks();
    await answer(tgButton("111", `oq:a:${curtains.id}`, "إيه كاين"));
    expect(await questionOf(CURTAINS)).toMatchObject({ status: "ANSWERED", answer: "إيه كاين", answeredByChatId: "111" });
    expect(queue.add).toHaveBeenCalledWith(OWNER_ANSWER_JOB, { questionId: curtains.id }, { jobId: ownerJobId("answer", curtains.id) });
    // An answer about a product the catalog does not have never becomes a fact about the whole shop.
    expect(await state.db.savedAnswer.count({ where: { questionId: curtains.id } })).toBe(0);
    expect(told().at(-1)).toEqual(["111", expect.stringContaining("ما تحفظش")]);
    expect(await questionOf(WATERPROOF)).toMatchObject({ status: "OPEN", answer: null });
  });

  it("the dashboard lists what waits and what is kept, and only the brand itself corrects or deletes an answer", async () => {
    const listed = await listQuestionsAndAnswers("ws_a");
    expect(listed.open).toEqual([
      expect.objectContaining({ question: WATERPROOF, productName: "باركي", category: "أرضيات", waiting: 1, remindedAt: null }),
    ]);
    expect(listed.saved).toEqual([
      expect.objectContaining({ question: FRIDAY, answer: "نخدمو من السبت للخميس", scope: "brand", productName: null, category: null, isActive: true }),
    ]);
    expect(await listQuestionsAndAnswers("ws_b")).toEqual({ open: [], saved: [] });

    const { id } = listed.saved[0];
    await expect(updateSavedAnswer("ws_b", id, { answer: "مغلوق" })).resolves.toBe(false);
    await expect(deleteSavedAnswer("ws_b", id)).resolves.toBe(false);
    await expect(updateSavedAnswer("ws_a", id, { answer: "نخدمو كل يوم ماعدا الجمعة" })).resolves.toBe(true);
    // The corrected answer is what the bot reads from now on.
    expect((await loadCatalogForBot("ws_a")).savedFaq.map((entry) => entry.content)).toEqual(["نخدمو كل يوم ماعدا الجمعة"]);
    // Switched off: kept in the list, no longer read by the bot.
    await expect(updateSavedAnswer("ws_a", id, { isActive: false })).resolves.toBe(true);
    expect((await loadCatalogForBot("ws_a")).savedFaq).toEqual([]);
    expect((await listQuestionsAndAnswers("ws_a")).saved).toEqual([expect.objectContaining({ id, isActive: false })]);
    await expect(deleteSavedAnswer("ws_a", id)).resolves.toBe(true);
    expect((await listQuestionsAndAnswers("ws_a")).saved).toEqual([]);
  });

  it("two answers in the same instant: one wins, one goes to the buyer, one is kept", async () => {
    const question = await questionOf(WATERPROOF);
    const [in111, in222] = [await askedIn(question.id, "111"), await askedIn(question.id, "222")];
    await Promise.all([
      answer(tgMessage("111", "إيه يقاوم", { replyToMessageId: in111, fromName: "Amine" })),
      answer(tgMessage("222", "لا ما يقاومش", { replyToMessageId: in222, fromName: "Lina" })),
    ]);
    const settled = await questionOf(WATERPROOF);
    expect(settled.status).toBe("ANSWERED");
    expect(["إيه يقاوم", "لا ما يقاومش"]).toContain(settled.answer);
    expect(queue.add.mock.calls.filter(([name]) => name === OWNER_ANSWER_JOB)).toHaveLength(1);
    expect(await state.db.savedAnswer.findMany({ where: { questionId: question.id } })).toEqual([
      expect.objectContaining({ category: "أرضيات", productId: null, answer: settled.answer }),
    ]);
    expect(told().filter(([, html]) => html.includes("تجاوب من قبل"))).toHaveLength(1);
  });

  it("reminders go out from 08:00 to 21:00 in Algeria", () => {
    expect(reminderDelayMs(new Date("2026-11-30T07:00:00Z"))).toBe(0); // 08:00
    expect(reminderDelayMs(new Date("2026-11-30T19:59:00Z"))).toBe(0); // 20:59
    expect(reminderDelayMs(new Date("2026-11-30T20:00:00Z"))).toBe(11 * HOUR); // 21:00, until 08:00
    expect(reminderDelayMs(new Date("2026-11-30T23:30:00Z"))).toBe(7.5 * HOUR); // 00:30
    expect(reminderDelayMs(new Date("2026-11-30T06:59:00Z"))).toBe(60_000); // 07:59
  });

  const WARRANTY = "الكلاسيك فيه ضمان؟";

  it("one reminder after 30 minutes, in the day; with still no answer the waiting buyers go to a person, once", async () => {
    notKnown({ question: WARRANTY, product: "ورق جدران كلاسيك" });
    await expect(buyerAsks("p_8", "ورق جدران كلاسيك فيه ضمان؟")).resolves.toBe("asked_owner");
    notKnown({ question: WARRANTY, product: "ورق جدران كلاسيك", same_as: 1 });
    await expect(buyerAsks("p_9", "ورق جدران كلاسيك عندو ضمان؟")).resolves.toBe("asked_owner");
    const question = await questionOf(WARRANTY);
    // The category of an older card is read from its description.
    expect(question).toMatchObject({ productId: "p_wall2", category: "ورق جدران" });
    expect(question.waiters).toHaveLength(2);
    const job = ownerJob(question.id);
    vi.clearAllMocks();

    // At night the reminder waits for the morning.
    await expect(processOwnerRemindJob(job, NIGHT)).resolves.toBe("postponed");
    expect(queue.add.mock.calls).toEqual([
      [OWNER_REMIND_JOB, { questionId: question.id }, { jobId: ownerJobId("remind", question.id, "morning"), delay: 9 * HOUR }],
    ]);
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();
    expect((await questionOf(WARRANTY)).remindedAt).toBeNull();

    vi.clearAllMocks();
    await expect(processOwnerRemindJob(job, DAY)).resolves.toBe("reminded");
    expect(telegram.telegramSendMessage.mock.calls.map(([, sent]) => [sent.chatId, sent.replyTo])).toEqual([
      ["111", await askedIn(question.id, "111")],
      ["222", await askedIn(question.id, "222")],
    ]);
    expect(told()[0][1]).toContain("تذكير");
    expect(queue.add.mock.calls).toEqual([
      [OWNER_HANDOFF_JOB, { questionId: question.id }, { jobId: ownerJobId("handoff", question.id), delay: HANDOFF_DELAY_MS }],
    ]);
    expect((await questionOf(WARRANTY)).remindedAt).toEqual(DAY);
    // Never a second reminder.
    vi.clearAllMocks();
    await expect(processOwnerRemindJob(job, DAY)).resolves.toBe("skipped");
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();

    // Thirty minutes later, still no answer. One of the two buyers is already with a person.
    const [eight, nine] = [await conversationOf("p_8"), await conversationOf("p_9")];
    await handOffConversation(nine.id, { category: "OTHER", reason: "طلب إنسان" });
    await expect(processOwnerHandoffJob(job)).resolves.toBe("handed off 1 of 2");
    expect(await questionOf(WARRANTY)).toMatchObject({ status: "HANDED_OFF", answer: null });
    const handedOff = await conversationOf("p_8");
    expect(handedOff).toMatchObject({
      mode: "HUMAN",
      needsHuman: true,
      handoffCategory: "NOT_IN_KB",
      handoffReason: unansweredReason(WARRANTY),
    });
    expect(handedOff.events.filter((event) => event.type === "HANDOFF")).toHaveLength(1);
    // The buyer is told a person takes over, as on any handoff.
    expect(graph.sendMessage).toHaveBeenCalledTimes(1);
    expect(handedOff.messages.filter((row) => row.author === "BOT")).toHaveLength(2);
    // The one a person already had: no second handoff, no second message.
    const untouched = await conversationOf("p_9");
    expect(untouched).toMatchObject({ handoffCategory: "OTHER", handoffReason: "طلب إنسان" });
    expect(untouched.events.filter((event) => event.type === "HANDOFF")).toHaveLength(1);
    expect((await questionOf(WARRANTY)).waiters.map((waiter) => waiter.delivery)).toEqual(["HANDED_OFF", "HANDED_OFF"]);

    // The job run again: nothing more.
    graph.sendMessage.mockClear();
    await expect(processOwnerHandoffJob(job)).resolves.toBe("handed off 0 of 0");
    expect(graph.sendMessage).not.toHaveBeenCalled();
    expect((await conversationOf("p_8")).events.filter((event) => event.type === "HANDOFF")).toHaveLength(1);
    expect(eight.id).toBe(handedOff.id);

    // A late answer, by Reply to the reminder: kept for the next buyer, sent to nobody.
    vi.clearAllMocks();
    const reminder = (await questionOf(WARRANTY)).messages.filter((row) => row.chatId === "111").at(-1)!.messageId;
    expect(reminder).not.toBe(await askedIn(question.id, "111"));
    await answer(tgMessage("111", "إيه فيه عام ضمان", { replyToMessageId: reminder }));
    expect(await questionOf(WARRANTY)).toMatchObject({ status: "HANDED_OFF", answer: "إيه فيه عام ضمان" });
    expect(queue.add).not.toHaveBeenCalled();
    expect(told().at(-1)).toEqual(["111", expect.stringContaining("الزبون راهو مع الفريق")]);
    expect(await keptOn()).toMatchObject({ p_wall1: ["إيه فيه عام ضمان"], p_wall2: ["إيه فيه عام ضمان"] });
    await expect(processOwnerAnswerJob(job)).resolves.toBe("skipped");
    expect(graph.sendMessage).not.toHaveBeenCalled();
  });

  it("an answer that came first stops the reminder and the handoff", async () => {
    const question = await questionOf(WASHABLE);
    await expect(processOwnerRemindJob(ownerJob(question.id), DAY)).resolves.toBe("skipped");
    await expect(processOwnerHandoffJob(ownerJob(question.id))).resolves.toBe("skipped");
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(await questionOf(WASHABLE)).toMatchObject({ status: "ANSWERED" });
    expect(await conversationOf("p_1")).toMatchObject({ mode: "BOT", needsHuman: false });
  });

  it("when no recipient can be reached, the conversation goes to a person as before", async () => {
    telegram.telegramSendMessage.mockRejectedValue(new Error("Telegram is down"));
    notKnown({ question: "واش كاين توصيل لتمنراست؟" });
    await expect(buyerAsks("p_10", "واش كاين توصيل لتمنراست؟")).resolves.toBe("handed_off");
    expect(await conversationOf("p_10")).toMatchObject({ mode: "HUMAN", needsHuman: true, handoffCategory: "NOT_IN_KB" });
    expect(await questionOf("واش كاين توصيل لتمنراست؟")).toMatchObject({ status: "HANDED_OFF" });
    expect(queue.add.mock.calls.filter(([name]) => name === OWNER_REMIND_JOB)).toEqual([]);
  });

  const OVER_TILES = "الباركي يتركّب فوق الزليج؟";
  const OVER_TILES_ANSWER = "إيه يتركّب فوق الزليج عادي";

  it("a person of the team answers in the inbox: the question closes, the recipients are told, and nothing is kept until one of them asks", async () => {
    notKnown({ question: OVER_TILES, product: "باركي" });
    await expect(buyerAsks("p_20", "الباركي نركّبو فوق الزليج؟")).resolves.toBe("asked_owner");
    const question = await questionOf(OVER_TILES);
    const conversation = await conversationOf("p_20");
    const [in111, in222] = [await askedIn(question.id, "111"), await askedIn(question.id, "222")];
    const reply = (text: string) => sendHumanReply({ workspaceId: "ws_a", userId: "owner", conversationId: conversation.id, text });
    const teamJobs = () => queue.add.mock.calls.filter(([name]) => name === OWNER_TEAM_JOB);
    vi.clearAllMocks();

    await expect(reply(OVER_TILES_ANSWER)).resolves.toMatchObject({ ok: true });
    expect(await questionOf(OVER_TILES)).toMatchObject({
      status: "TEAM_ANSWERED",
      answer: OVER_TILES_ANSWER,
      answeredByName: "الفريق",
      answeredByChatId: null,
      waiters: [expect.objectContaining({ conversationId: conversation.id, delivery: "TEAM" })],
    });
    expect(teamJobs()).toEqual([[OWNER_TEAM_JOB, { questionId: question.id }, { jobId: ownerJobId("team", question.id) }]]);
    // A person's message is not always the answer: nothing is kept on its own.
    expect(await state.db.savedAnswer.count({ where: { questionId: question.id } })).toBe(0);
    // What the person writes next changes nothing.
    await expect(reply("مرحبا بيك")).resolves.toMatchObject({ ok: true });
    expect(await questionOf(OVER_TILES)).toMatchObject({ answer: OVER_TILES_ANSWER });
    expect(teamJobs()).toHaveLength(1);

    // Every recipient reads it under the question, with the button that keeps it.
    await expect(processOwnerTeamJob(ownerJob(question.id))).resolves.toBe("told");
    const note = {
      html: `✓ جاوب عليه الفريق في المحادثة:\n«${OVER_TILES_ANSWER}»`,
      choices: [
        { text: "احفظ هذا الجواب", data: `oq:s:${question.id}` },
        { text: "مازال ما تجاوبش، رجّع السؤال", data: `oq:r:${question.id}` },
      ],
    };
    expect(telegram.telegramSendMessage.mock.calls.map(([, sent]) => sent)).toEqual([
      { chatId: "111", replyTo: in111, ...note },
      { chatId: "222", replyTo: in222, ...note },
    ]);
    expect(telegram.telegramEditMessage.mock.calls.map(([, edit]) => [edit.chatId, edit.messageId])).toEqual([
      ["111", in111],
      ["222", in222],
    ]);
    expect(telegram.telegramEditMessage.mock.calls[0][1].html).toContain("تسكّر</b>: جاوب عليه الفريق في المحادثة");

    // Neither the reminder nor the handoff follows.
    vi.clearAllMocks();
    await expect(processOwnerRemindJob(ownerJob(question.id), DAY)).resolves.toBe("skipped");
    await expect(processOwnerHandoffJob(ownerJob(question.id))).resolves.toBe("skipped");
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();

    // An answer written on Telegram afterwards: the question is settled, nothing is sent or kept.
    await answer(tgMessage("222", "لا", { replyToMessageId: in222 }));
    expect(told()).toEqual([["222", expect.stringContaining(`تجاوب من قبل: «${OVER_TILES_ANSWER}»`)]]);
    expect(queue.add).not.toHaveBeenCalled();
    expect(await state.db.savedAnswer.count({ where: { questionId: question.id } })).toBe(0);

    // "Keep this answer": kept for the category, and whoever pressed chooses where from then on.
    vi.clearAllMocks();
    await answer(tgButton("222", `oq:s:${question.id}`));
    expect(await state.db.savedAnswer.findMany({ where: { questionId: question.id } })).toEqual([
      expect.objectContaining({ category: "أرضيات", productId: null, question: OVER_TILES, answer: OVER_TILES_ANSWER, isActive: true }),
    ]);
    expect(await questionOf(OVER_TILES)).toMatchObject({ status: "TEAM_ANSWERED", answeredByChatId: "222" });
    expect(telegram.telegramEditMessage).toHaveBeenCalledWith("TG_TOKEN", {
      chatId: "222",
      messageId: 77,
      html: expect.stringContaining("تحفظ لكل منتوجات الفئة «أرضيات»"),
      choices: [
        { text: "لهذا المنتوج برك", data: `oq:p:${question.id}` },
        { text: "ما تحفظوش", data: `oq:n:${question.id}` },
      ],
    });
    expect((await keptOn()).p_floor).toContain(OVER_TILES_ANSWER);
    // The other recipient presses the same button: it is kept already.
    await answer(tgButton("111", `oq:s:${question.id}`));
    expect(telegram.telegramAnswerCallback).toHaveBeenLastCalledWith("TG_TOKEN", expect.any(String), "تحفظ من قبل.");
    expect(await state.db.savedAnswer.count({ where: { questionId: question.id } })).toBe(1);
    await answer(tgButton("222", `oq:n:${question.id}`));
    expect(await state.db.savedAnswer.count({ where: { questionId: question.id } })).toBe(0);
  });

  it("a person answers on the Page itself: a question another buyer waits for stays open, and an answer without words offers nothing to keep", async () => {
    const GLUE = "واش الباركي يحتاج غراء؟";
    notKnown({ question: GLUE, product: "باركي" });
    await expect(buyerAsks("p_21", "الباركي يحتاج غراء؟")).resolves.toBe("asked_owner");
    const question = await questionOf(GLUE);
    const first = await conversationOf("p_21");
    // A second buyer waits for the same answer.
    await processMessageJob(message({ psid: "p_22", text: "سلام" }));
    const second = await conversationOf("p_22");
    await state.db.ownerQuestionWaiter.create({ data: { questionId: question.id, conversationId: second.id, buyerText: "يحتاج غراء؟" } });
    const teamJobs = () => queue.add.mock.calls.filter(([name]) => name === OWNER_TEAM_JOB);
    vi.clearAllMocks();

    // Someone answers the first buyer from Meta Business Suite: it comes back as an echo.
    await expect(processMessageJob(message({ psid: "p_21", kind: "echo", text: "لا، يتركّب بلا غراء", appId: "424242" }))).resolves.toBe("human_reply");
    expect(await conversationOf("p_21")).toMatchObject({ mode: "HUMAN", needsHuman: false });
    let settled = await questionOf(GLUE);
    expect(settled).toMatchObject({ status: "OPEN", answer: null });
    expect(Object.fromEntries(settled.waiters.map((waiter) => [waiter.conversationId, waiter.delivery]))).toEqual({
      [first.id]: "TEAM",
      [second.id]: "PENDING",
    });
    expect(teamJobs()).toEqual([]);

    // The last buyer who waits gets a photo from the team: closed, with nothing to keep.
    await processMessageJob(
      message({ psid: "p_22", kind: "echo", text: undefined, attachments: [{ type: "image", url: "https://cdn.test/a.jpg" }], appId: "424242" })
    );
    settled = await questionOf(GLUE);
    expect(settled).toMatchObject({ status: "TEAM_ANSWERED", answer: TEAM_NO_TEXT });
    expect(teamJobs()).toHaveLength(1);
    await expect(processOwnerTeamJob(ownerJob(question.id))).resolves.toBe("told");
    expect(told()).toEqual([
      ["111", expect.stringContaining("بعث مرفق بلا كتابة")],
      ["222", expect.stringContaining("بعث مرفق بلا كتابة")],
    ]);
    // Nothing to keep, but the question can still be sent back.
    expect(telegram.telegramSendMessage.mock.calls.map(([, sent]) => sent.choices)).toEqual(
      Array(2).fill([{ text: "مازال ما تجاوبش، رجّع السؤال", data: `oq:r:${question.id}` }])
    );
    await answer(tgButton("111", `oq:s:${question.id}`));
    expect(await state.db.savedAnswer.count({ where: { questionId: question.id } })).toBe(0);
  });

  it("\"not answered yet\" sends the question back: it is open again, reminded again, and the owner's answer reaches the buyers a person holds", async () => {
    const GLUE = "واش الباركي يحتاج غراء؟";
    const question = await questionOf(GLUE);
    const [in111, in222] = [await askedIn(question.id, "111"), await askedIn(question.id, "222")];
    const deliveries = async () => (await questionOf(GLUE)).waiters.map((waiter) => waiter.delivery);

    await answer(tgButton("111", `oq:r:${question.id}`));
    expect(await questionOf(GLUE)).toMatchObject({ status: "OPEN", answer: null, answeredByName: null, remindedAt: null });
    expect(await deliveries()).toEqual(["REOPENED", "REOPENED"]);
    // The reminder runs anew, under an ID of its own: the first round's finished jobs are kept by the queue.
    const [, reminder, options] = queue.add.mock.calls.find(([name]) => name === OWNER_REMIND_JOB)!;
    expect(reminder).toEqual({ questionId: question.id, round: expect.stringMatching(/^\d+$/) });
    expect(options).toEqual({ jobId: ownerJobId("remind", question.id, reminder.round), delay: REMINDER_DELAY_MS });
    // The one who pressed reads it under the team's words; the question asks for an answer again in both chats; the other is told.
    const edits = telegram.telegramEditMessage.mock.calls.map(([, edit]) => [edit.chatId, edit.messageId, edit.html]);
    expect(edits).toEqual([
      ["111", 77, expect.stringContaining("السؤال رجع مفتوح")],
      ["111", in111, expect.stringContaining("جاوب بـ Reply على هذي الرسالة")],
      ["222", in222, expect.stringContaining("جاوب بـ Reply على هذي الرسالة")],
    ]);
    expect(edits[2][2]).not.toContain("تسكّر");
    expect(telegram.telegramSendMessage.mock.calls.map(([, sent]) => sent)).toEqual([
      { chatId: "222", replyTo: in222, html: expect.stringContaining("Amine رجّع السؤال"), choices: undefined },
    ]);
    // Pressed again, or by the other recipient: nothing more.
    vi.clearAllMocks();
    await answer(tgButton("222", `oq:r:${question.id}`));
    expect(queue.add).not.toHaveBeenCalled();
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();

    // What the team writes next does not close it a second time.
    await processMessageJob(message({ psid: "p_21", kind: "echo", text: "مرحبا بيك", appId: "424242" }));
    expect(await questionOf(GLUE)).toMatchObject({ status: "OPEN", answer: null });
    expect(await deliveries()).toEqual(["REOPENED", "REOPENED"]);
    // The first round's handoff, still queued, does not cut the new wait short.
    await expect(processOwnerHandoffJob(ownerJob(question.id))).resolves.toBe("skipped");
    expect(await questionOf(GLUE)).toMatchObject({ status: "OPEN" });

    // The new round's reminder, then its own handoff job.
    vi.clearAllMocks();
    const again = { ...ownerJob(question.id), data: reminder } as Job<OwnerQuestionJob>;
    await expect(processOwnerRemindJob(again, DAY)).resolves.toBe("reminded");
    expect(queue.add.mock.calls).toEqual([
      [OWNER_HANDOFF_JOB, reminder, { jobId: ownerJobId("handoff", question.id, reminder.round), delay: HANDOFF_DELAY_MS }],
    ]);

    // The owner answers: both buyers get it, though a person holds their conversations.
    vi.clearAllMocks();
    await answer(tgMessage("222", "لا، يتركّب بلا غراء", { replyToMessageId: in222, fromName: "Lina" }));
    expect(await questionOf(GLUE)).toMatchObject({ status: "ANSWERED", answer: "لا، يتركّب بلا غراء", answeredByChatId: "222" });
    expect(await conversationOf("p_21")).toMatchObject({ mode: "HUMAN" });
    await expect(processOwnerAnswerJob(ownerJob(question.id))).resolves.toBe("sent 2 of 2");
    expect(await deliveries()).toEqual(["SENT", "SENT"]);
    expect((await botTexts("p_21")).at(-1)).toBe(answerText("الباركي يحتاج غراء؟", "لا، يتركّب بلا غراء"));
    // An answered question is not sent back.
    await answer(tgButton("111", `oq:r:${question.id}`));
    expect(await questionOf(GLUE)).toMatchObject({ status: "ANSWERED" });
  });

  it("a brand that left it off hands off as before, and only brands with a question are read on Telegram", async () => {
    await expect(buyerAsks("p_b1", "واش تبيعو بالجملة؟", { id: "fp_b", pageId: "2002" })).resolves.toBe("handed_off");
    expect(JSON.stringify(ai.generateJson.mock.calls.at(-1))).not.toContain("ask_shop");
    expect(await conversationOf("p_b1", "fp_b")).toMatchObject({ mode: "HUMAN", needsHuman: true, handoffCategory: "NOT_IN_KB" });
    expect(await state.db.ownerQuestion.count({ where: { workspaceId: "ws_b" } })).toBe(0);
    expect(telegram.telegramSendMessage).not.toHaveBeenCalled();

    expect(await questionWorkspaces()).toEqual(["ws_a"]);
    expect(await hasLiveQuestion("ws_a")).toBe(true);
    expect(await hasLiveQuestion("ws_b")).toBe(false);
    // A day after the last question was settled, its buttons are no longer read.
    await state.db.ownerQuestion.updateMany({ where: { status: "OPEN" }, data: { status: "HANDED_OFF" } });
    expect(await hasLiveQuestion("ws_a", new Date(Date.now() + 25 * HOUR))).toBe(false);
  });
});
