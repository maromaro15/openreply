import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import { Prisma } from "../../app/generated/prisma/client";

const NOW = new Date("2026-11-25T12:00:00Z");

const s = vi.hoisted(() => ({
  conversation: {} as Record<string, unknown>,
  page: {} as Record<string, unknown>,
  settings: null as null | Record<string, unknown>,
  latestMid: "m_in_2" as string | null,
  claimed: null as null | { id: string },
  lastOutbound: null as null | { sentAt: Date },
  pending: [] as Record<string, unknown>[],
  history: [] as Record<string, unknown>[],
  botRepliesLastHour: 0,
  fresh: null as null | Record<string, unknown>,
}));

const db = vi.hoisted(() => ({
  facebookConversation: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  facebookMessage: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  facebookPage: { findUnique: vi.fn(), update: vi.fn() },
  facebookCampaign: { findFirst: vi.fn() },
  facebookConversationEvent: { create: vi.fn() },
  botSettings: { findUnique: vi.fn() },
  knowledgeEntry: { findMany: vi.fn() },
  product: { findMany: vi.fn() },
  productAttribute: { findMany: vi.fn() },
  // The owner's saved answers (change 4): none, unless a test says so.
  savedAnswer: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));
const graph = vi.hoisted(() => ({ sendMessage: vi.fn(), getMessengerProfileName: vi.fn() }));
const ai = vi.hoisted(() => ({ generateJson: vi.fn() }));
const queue = vi.hoisted(() => ({ add: vi.fn() }));
const pictures = vi.hoisted(() => ({ sendBotActions: vi.fn(), sendProductPicture: vi.fn(), sendChoiceCards: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/facebook/graph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/graph")>()),
  ...graph,
}));
vi.mock("@/lib/ai/gemini", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ai/gemini")>()),
  ...ai,
}));
vi.mock("@/lib/facebook/pages", () => ({ pageToken: () => "PAGE_TOKEN" }));
vi.mock("@/lib/facebook/bot-actions-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/bot-actions-send")>()),
  ...pictures,
}));
vi.mock("@/lib/facebook/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/queue")>()),
  getFacebookQueue: () => queue,
}));

import { FacebookApiError } from "../../lib/facebook/graph";
import { GeminiError } from "../../lib/ai/gemini";
import {
  AI_RETRY_DELAY_MS,
  MAX_BOT_REPLIES_PER_HOUR,
  MAX_TRANSCRIPT_WAITS,
  processBotReplyJob,
  TRANSCRIPT_WAIT_MS,
} from "../../lib/facebook/bot-reply";
import { processMessageJob } from "../../lib/facebook/messages";
import { dispatchFacebookJob } from "../../lib/facebook/worker";
import { SYSTEM_REASONS } from "../../lib/bot/classify";
import { GUARD_REASONS } from "../../lib/bot/guard";
import { botReplyJobId, type FacebookBotReplyJob, type FacebookMessageJob } from "../../lib/facebook/queue";

const PAGE = { id: "fp_1", pageId: "1001", name: "Lina Outlet", workspaceId: "ws_a", status: "ACTIVE", accessToken: "enc", botEnabled: true };

function inbound(mid: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `msg_${mid}`,
    direction: "INBOUND",
    author: "CUSTOMER",
    origin: null,
    mid,
    text: "شحال الروبة؟",
    attachmentType: null,
    attachmentUrl: null,
    transcript: null,
    transcriptStatus: null,
    sendStatus: null,
    sentAt: new Date("2026-11-25T11:59:50Z"),
    ...overrides,
  };
}

function job(overrides: Partial<FacebookBotReplyJob> = {}, attemptsMade = 0) {
  return {
    id: "fbr_1",
    name: "fb-bot-reply",
    attemptsMade,
    opts: { attempts: 3 },
    data: { facebookPageId: "fp_1", conversationId: "conv_1", triggerMid: "m_in_2", ...overrides },
  } as unknown as Job<FacebookBotReplyJob>;
}

function modelSays(output: Record<string, unknown>) {
  ai.generateJson.mockResolvedValue({ data: output, result: { text: "", finishReason: "STOP", usage: null } });
}

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "7" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("GOOGLE_API_KEY", "AIza-test");
  s.page = { ...PAGE };
  s.conversation = {
    id: "conv_1",
    workspaceId: "ws_a",
    facebookPageId: "fp_1",
    psid: "psid_1",
    mode: "BOT",
    needsHuman: false,
    sourceCampaignId: null,
    lastInboundAt: new Date("2026-11-25T11:59:50Z"),
    focusProductIds: [] as string[],
  };
  s.settings = {
    workspaceId: "ws_a",
    enabled: true,
    businessName: "Maison Lina",
    instructions: null,
    handoffMessage: "نرجعولك",
    // A row as the database gives it, with phase 11's defaults.
    personaName: null,
    personaStyle: null,
    dialect: null,
    goal: "SELL",
    goalNotes: null,
    playbook: null,
    orderFields: ["WILAYA", "COLOUR", "QUANTITY", "NAME", "PHONE"],
  };
  s.latestMid = "m_in_2";
  s.claimed = null;
  s.lastOutbound = null;
  s.pending = [inbound("m_in_1", { text: "salam" }), inbound("m_in_2")];
  s.history = [...s.pending].reverse();
  s.botRepliesLastHour = 0;
  s.fresh = null;

  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  db.facebookConversation.findUnique.mockImplementation(async (args: { include?: unknown; select?: Record<string, boolean> }) => {
    if (args.include) return { ...s.conversation, page: s.page };
    if (args.select?.lastInboundAt) return s.fresh ?? s.conversation;
    return { workspaceId: "ws_a", mode: (s.fresh ?? s.conversation).mode, needsHuman: (s.fresh ?? s.conversation).needsHuman };
  });
  db.facebookConversation.updateMany.mockResolvedValue({ count: 1 });
  db.facebookConversation.update.mockResolvedValue({});
  db.facebookMessage.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
    if ("replyToMid" in args.where) return s.claimed;
    if (args.where.direction === "INBOUND") return s.latestMid ? { mid: s.latestMid } : null;
    return s.lastOutbound;
  });
  db.facebookMessage.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
    args.where.direction === "INBOUND" ? s.pending : s.history
  );
  db.facebookMessage.count.mockImplementation(async () => s.botRepliesLastHour);
  db.facebookMessage.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "out_1", ...data }));
  db.facebookMessage.update.mockResolvedValue({});
  db.facebookMessage.updateMany.mockResolvedValue({ count: 1 });
  db.facebookMessage.deleteMany.mockResolvedValue({ count: 1 });
  db.facebookPage.findUnique.mockImplementation(async () => ({ status: s.page.status }));
  db.facebookPage.update.mockResolvedValue({});
  db.facebookConversationEvent.create.mockResolvedValue({ id: "evt_1" });
  db.botSettings.findUnique.mockImplementation(async () => s.settings);
  db.knowledgeEntry.findMany.mockResolvedValue([
    { id: "k1", kind: "PRODUCT", title: "Robe Kabyle", content: "S à XL", price: "4500 DA", isActive: true, sortOrder: 0, createdAt: NOW },
  ]);
  db.facebookCampaign.findFirst.mockResolvedValue(null);
  db.product.findMany.mockResolvedValue([]);
  db.productAttribute.findMany.mockResolvedValue([]);
  db.savedAnswer.findMany.mockResolvedValue([]);
  graph.sendMessage.mockResolvedValue({ recipient_id: "psid_1", message_id: "m_out_1" });
  modelSays({ handoff: false, category: "NONE", reason: "", reply: "السعر 4500 DA" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("scheduling the bot's turn (the debounce)", () => {
  const message = (overrides: Partial<FacebookMessageJob> = {}) =>
    ({
      id: "fbm_1",
      name: "fb-message",
      data: {
        facebookPageId: "fp_1",
        pageId: "1001",
        kind: "message",
        psid: "psid_1",
        mid: "m_in_9",
        text: "prix?",
        attachments: [],
        sentAt: NOW.toISOString(),
        ...overrides,
      },
    }) as unknown as Job<FacebookMessageJob>;

  beforeEach(() => {
    db.facebookPage.findUnique.mockResolvedValue({ ...PAGE });
    db.facebookConversation.findUnique.mockResolvedValue({ ...s.conversation, userName: "Amina" });
    db.facebookMessage.create.mockResolvedValue({ id: "msg_9" });
  });

  it("queues the bot a few seconds after each message, once per message", async () => {
    await processMessageJob(message());
    expect(queue.add).toHaveBeenCalledWith(
      "fb-bot-reply",
      { facebookPageId: "fp_1", conversationId: "conv_1", triggerMid: "m_in_9" },
      { jobId: botReplyJobId("conv_1", "m_in_9"), delay: 7000 }
    );
    vi.stubEnv("BOT_DEBOUNCE_MS", "3000");
    await processMessageJob(message({ mid: "m_in_10" }));
    expect(queue.add.mock.calls[1][2]).toMatchObject({ delay: 3000 });
  });

  it.each([
    ["the bot is off for the brand", () => (s.settings = { ...s.settings, enabled: false })],
    ["the bot is off on the Page", () => db.facebookPage.findUnique.mockResolvedValue({ ...PAGE, botEnabled: false })],
    ["the Page token died", () => db.facebookPage.findUnique.mockResolvedValue({ ...PAGE, status: "TOKEN_INVALID" })],
    [
      "a person has the conversation",
      () => db.facebookConversation.findUnique.mockResolvedValue({ ...s.conversation, mode: "HUMAN", userName: "A" }),
    ],
  ])("stays silent when %s", async (_case, setup) => {
    setup();
    await processMessageJob(message());
    expect(queue.add.mock.calls.map(([name]) => name)).not.toContain("fb-bot-reply");
  });

  it("with a person, only queues the bot's return for when nobody answers in time", async () => {
    db.facebookConversation.findUnique.mockResolvedValue({ ...s.conversation, mode: "HUMAN", userName: "A" });
    await processMessageJob(message());
    expect(queue.add.mock.calls).toEqual([
      ["fb-bot-resume", { facebookPageId: "fp_1", conversationId: "conv_1", triggerMid: "m_in_9" }, expect.objectContaining({ delay: 10 * 60_000 })],
    ]);
  });
});

describe("the bot's reply", () => {
  it("answers everything since the Page last spoke, claimed on the latest message", async () => {
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(ai.generateJson.mock.calls[0][0].contents[0].parts[0].text).toContain("Customer: salam\nCustomer: شحال الروبة؟");
    expect(db.facebookMessage.create).toHaveBeenCalledWith({
      data: {
        workspaceId: "ws_a",
        conversationId: "conv_1",
        direction: "OUTBOUND",
        author: "BOT",
        origin: "OPENREPLY",
        replyToMid: "m_in_2",
        text: "السعر 4500 DA",
        sendStatus: "PENDING",
      },
    });
    expect(graph.sendMessage).toHaveBeenCalledWith("1001", "PAGE_TOKEN", {
      psid: "psid_1",
      text: "السعر 4500 DA",
      metadata: "openreply:out_1",
    });
    expect(db.facebookMessage.update).toHaveBeenCalledWith({
      where: { id: "out_1" },
      data: expect.objectContaining({ sendStatus: "SENT", mid: "m_out_1" }),
    });
  });

  it("an earlier message's job steps aside for the latest one", async () => {
    await expect(processBotReplyJob(job({ triggerMid: "m_in_1" }))).resolves.toBe("superseded");
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it("never replies twice to one message: an existing claim, or a lost race on it", async () => {
    s.claimed = { id: "out_0" };
    await expect(processBotReplyJob(job())).resolves.toBe("duplicate");
    expect(ai.generateJson).not.toHaveBeenCalled();

    s.claimed = null;
    db.facebookMessage.create.mockRejectedValueOnce(uniqueViolation());
    await expect(processBotReplyJob(job())).resolves.toBe("duplicate");
    expect(graph.sendMessage).not.toHaveBeenCalled();
  });

  it("stays silent with a person, with the bot off, or with the window closed", async () => {
    s.conversation.mode = "HUMAN";
    await expect(processBotReplyJob(job())).resolves.toBe("not_bot");
    s.conversation.mode = "BOT";
    s.settings = { ...s.settings, enabled: false };
    await expect(processBotReplyJob(job())).resolves.toBe("disabled");
    s.settings = { ...s.settings, enabled: true };
    s.page.botEnabled = false;
    await expect(processBotReplyJob(job())).resolves.toBe("disabled");
    s.page.botEnabled = true;
    s.conversation.lastInboundAt = new Date(NOW.getTime() - 24 * 3_600_000 + 4 * 60_000);
    await expect(processBotReplyJob(job())).resolves.toBe("window_closed");
    expect(ai.generateJson).not.toHaveBeenCalled();
    expect(graph.sendMessage).not.toHaveBeenCalled();
  });

  it("does not talk over a person who took the conversation while the model was thinking", async () => {
    s.fresh = { mode: "HUMAN", needsHuman: false, lastInboundAt: s.conversation.lastInboundAt };
    await expect(processBotReplyJob(job())).resolves.toBe("not_bot");
    expect(graph.sendMessage).not.toHaveBeenCalled();
    expect(db.facebookMessage.create).not.toHaveBeenCalled();
  });

  it("ignores a sticker or a like, without asking the model", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "sticker" })];
    await expect(processBotReplyJob(job())).resolves.toBe("sticker_only");
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it("keeps the campaign's context for a conversation that started from a comment", async () => {
    s.conversation.sourceCampaignId = "camp_1";
    db.facebookCampaign.findFirst.mockResolvedValue({
      id: "camp_1",
      name: "Robe Kabyle",
      botContext: "Robe pour les fêtes",
      landingUrl: "https://shop.example/robe",
      addUtm: false,
    });
    await processBotReplyJob(job());
    expect(db.facebookCampaign.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "camp_1", workspaceId: "ws_a" } }));
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).toContain("Robe pour les fêtes");
  });
});

describe("handing the conversation to a person", () => {
  function expectHandoff(category: string, reason: string) {
    expect(db.facebookConversation.updateMany).toHaveBeenCalledWith({
      where: { id: "conv_1", mode: "BOT" },
      data: expect.objectContaining({
        mode: "HUMAN",
        modeReason: "BOT_HANDOFF",
        needsHuman: true,
        handoffCategory: category,
        handoffReason: reason,
      }),
    });
    expect(db.facebookConversationEvent.create).toHaveBeenCalledWith({
      data: { workspaceId: "ws_a", conversationId: "conv_1", type: "HANDOFF", category, reason },
      select: { id: true },
    });
  }

  it("when the model asks for it: the category, the reason, and «نرجعولك» once", async () => {
    modelSays({ handoff: true, category: "WHOLESALE_ORDER", reason: "يحب 50 حبة", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("WHOLESALE_ORDER", "يحب 50 حبة");
    expect(db.facebookMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ author: "BOT", replyToMid: "m_in_2", text: "نرجعولك" }),
    });
    expect(graph.sendMessage).toHaveBeenCalledTimes(1);
    expect(graph.sendMessage.mock.calls[0][2]).toMatchObject({ text: "نرجعولك" });
  });

  it("answers what it knows, then hands off the rest with «نرجعولك», in one message", async () => {
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "التوصيل لسطيف", reply: "كاين من S حتى XL، وعلى التوصيل لسطيف" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("NOT_IN_KB", "التوصيل لسطيف");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["كاين من S حتى XL، وعلى التوصيل لسطيف\nنرجعولك"]);
  });

  it("back after nobody from the team answered: the same one sentence, and the team is alerted", async () => {
    s.conversation = { ...s.conversation, modeReason: "AUTO_RESUME" } as typeof s.conversation;
    s.settings = { ...s.settings, busyMessage: "الفريق مشغول ضرك، نتصلو بيك من بعد" } as typeof s.settings;
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "سؤال على الضمان", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("NOT_IN_KB", "سؤال على الضمان");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["نرجعولك"]);
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).toContain("«نرجعولك»");
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).not.toContain("الفريق مشغول");
  });

  it("says the handoff sentence once: not again until someone from the team has written", async () => {
    // The bot's last word with the sentence is newer than anything the team wrote.
    s.lastOutbound = { author: "BOT", sentAt: new Date("2026-11-25T11:50:00Z") } as typeof s.lastOutbound;
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "سؤال على الضمان", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("NOT_IN_KB", "سؤال على الضمان");
    expect(graph.sendMessage).not.toHaveBeenCalled();
    const asked = db.facebookMessage.findFirst.mock.calls.map(([args]) => (args as { where: Record<string, unknown> }).where).find((where) => "OR" in where);
    expect(asked).toEqual({
      conversationId: "conv_1",
      direction: "OUTBOUND",
      sendStatus: "SENT",
      OR: [{ author: "HUMAN" }, { author: "BOT", text: { contains: "نرجعولك" } }],
    });

    // What the bot could answer still goes out, without the sentence after it.
    vi.clearAllMocks();
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "التوصيل لسطيف", reply: "كاين من S حتى XL، وعلى التوصيل لسطيف" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["كاين من S حتى XL، وعلى التوصيل لسطيف"]);

    // Someone from the team wrote since: the next handoff says it again.
    vi.clearAllMocks();
    s.lastOutbound = { author: "HUMAN", sentAt: new Date("2026-11-25T11:55:00Z") } as typeof s.lastOutbound;
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "سؤال على الضمان", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["نرجعولك"]);
  });

  it("when the guard stops an invented price: NOT_IN_KB, and the price never goes out", async () => {
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "السعر 3900 DA" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("NOT_IN_KB", GUARD_REASONS.number);
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["نرجعولك"]);
  });

  it("when Gemini does not answer: the turn comes back once, half a minute later, in silence; then OTHER", async () => {
    ai.generateJson.mockRejectedValue(new GeminiError("overloaded", "unavailable", 503));
    await expect(processBotReplyJob(job())).resolves.toBe("waiting_ai");
    // The chat model, then the fallback one, each tried once.
    expect(ai.generateJson.mock.calls.map(([options]) => options.model)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
    expect(queue.add.mock.calls).toEqual([
      [
        "fb-bot-reply",
        { facebookPageId: "fp_1", conversationId: "conv_1", triggerMid: "m_in_2", aiRetries: 1 },
        { jobId: `${botReplyJobId("conv_1", "m_in_2")}_ai1`, delay: AI_RETRY_DELAY_MS },
      ],
    ]);
    expect(graph.sendMessage).not.toHaveBeenCalled();
    expect(db.facebookConversation.updateMany).not.toHaveBeenCalled();

    // The second failure calls a person.
    await expect(processBotReplyJob(job({ aiRetries: 1 }))).resolves.toBe("handed_off");
    expectHandoff("OTHER", SYSTEM_REASONS.aiUnavailable);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("an answer waiting cannot mend (unusable, refused) calls a person at once", async () => {
    ai.generateJson.mockRejectedValue(new GeminiError("not JSON", "invalid_response"));
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("OTHER", SYSTEM_REASONS.invalidAnswer);
    expect(ai.generateJson).toHaveBeenCalledTimes(1);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("for an image or a video, without asking the model", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "image", attachmentUrl: "https://cdn/x.jpg" })];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("OTHER", SYSTEM_REASONS.attachment);
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it("for a voice message that was not transcribed: AUDIO_FAILED", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "audio", transcriptStatus: "FAILED" })];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("AUDIO_FAILED", SYSTEM_REASONS.audio);
  });

  it("waits while a voice message is being transcribed, then answers it", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "audio", transcriptStatus: "PENDING" })];
    await expect(processBotReplyJob(job())).resolves.toBe("waiting_transcript");
    expect(queue.add).toHaveBeenCalledWith(
      "fb-bot-reply",
      { facebookPageId: "fp_1", conversationId: "conv_1", triggerMid: "m_in_2", waits: 1 },
      { jobId: `${botReplyJobId("conv_1", "m_in_2")}_w1`, delay: TRANSCRIPT_WAIT_MS }
    );
    expect(ai.generateJson).not.toHaveBeenCalled();
    expect(db.facebookConversationEvent.create).not.toHaveBeenCalled();
  });

  it("stops waiting after 3 minutes: the voice message then counts as not transcribed", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "audio", transcriptStatus: "PENDING" })];
    await expect(processBotReplyJob(job({ waits: MAX_TRANSCRIPT_WAITS }))).resolves.toBe("handed_off");
    expectHandoff("AUDIO_FAILED", SYSTEM_REASONS.audio);
    expect(queue.add).not.toHaveBeenCalledWith("fb-bot-reply", expect.anything(), expect.anything());
  });

  it("answers a transcribed voice message like a typed one", async () => {
    s.pending = [inbound("m_in_2", { text: null, attachmentType: "audio", transcript: "شحال الروبة", transcriptStatus: "DONE" })];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(ai.generateJson.mock.calls[0][0].contents[0].parts[0].text).toContain(
      "Customer (voice message, transcribed): شحال الروبة"
    );
  });

  it(`after ${MAX_BOT_REPLIES_PER_HOUR} automatic replies in an hour`, async () => {
    s.botRepliesLastHour = MAX_BOT_REPLIES_PER_HOUR;
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("OTHER", SYSTEM_REASONS.tooManyReplies);
  });

  it("not when a person took it first: no event, no message", async () => {
    modelSays({ handoff: true, category: "COMPLAINT", reason: "غاضب", reply: "" });
    db.facebookConversation.findUnique.mockImplementation(async (args: { include?: unknown }) =>
      args.include ? { ...s.conversation, page: s.page } : { workspaceId: "ws_a", mode: "HUMAN", needsHuman: false }
    );
    await expect(processBotReplyJob(job())).resolves.toBe("not_bot");
    expect(db.facebookConversationEvent.create).not.toHaveBeenCalled();
    expect(graph.sendMessage).not.toHaveBeenCalled();
  });
});

describe("«where are you?»: the shop's branch, never a person", () => {
  const BRANCH = {
    id: "b1", kind: "BRANCH", title: "العلمة", content: "حي الهواري بومدين، العلمة، سطيف", price: null, isActive: true,
    wilaya: 19, city: "العلمة", mapsUrl: "https://maps.app.goo.gl/x", videoUrl: "https://www.facebook.com/share/r/y/",
    latitude: null, longitude: null, sortOrder: 0, createdAt: NOW,
  };
  const LINES = [
    "📍 العنوان: حي الهواري بومدين، العلمة، سطيف",
    "🗺️ الموقع في Google Maps:\nhttps://maps.app.goo.gl/x",
    "🎥 فيديو كيفاش توصل للمحل:\nhttps://www.facebook.com/share/r/y/",
    "مرحبا بيك في أي وقت 🙏 تحتاج حاجة أخرى؟",
  ];

  beforeEach(() => {
    db.knowledgeEntry.findMany.mockResolvedValue([BRANCH]);
    s.pending = [inbound("m_in_1", { text: "salam" }), inbound("m_in_2", { text: "وين راكم؟" })];
    s.history = [...s.pending].reverse();
  });

  it("the address, the map, the video and a friendly line, in that order, even when the model would hand off", async () => {
    modelSays({ handoff: true, category: "NOT_IN_KB", reason: "العنوان", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(LINES);
    expect(db.facebookConversation.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ mode: "HUMAN" }) }));
    expect(db.facebookConversationEvent.create).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: "HANDOFF" }) }));
  });

  it("the model's answer to the rest of the message first, when it asked for the address itself", async () => {
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "أهلا بيك خويا 😊", actions: [{ type: "send_location", product: "", colours: [] }] });
    await processBotReplyJob(job());
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["أهلا بيك خويا 😊", ...LINES]);
  });

  it("sent already in the conversation: not again on the model's own idea", async () => {
    s.pending = [inbound("m_in_2", { text: "مليح يعطيك الصحة" })];
    s.history = [
      s.pending[0],
      ...LINES.map((text, index) => ({ ...inbound(`m_out_${index}`, { text }), direction: "OUTBOUND", author: "BOT", sendStatus: "SENT" })).reverse(),
      inbound("m_in_1", { text: "وين راكم؟" }),
    ];
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "بالسلامة 🙏", actions: [{ type: "send_location", product: "", colours: [] }] });
    await processBotReplyJob(job());
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["بالسلامة 🙏"]);
  });

  it("a complaint still goes to a person", async () => {
    modelSays({ handoff: true, category: "COMPLAINT", reason: "طلبية ناقصة", reply: "" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
  });
});

describe("when the send fails", () => {
  it("an unconfirmed send is kept UNCONFIRMED and never retried", async () => {
    graph.sendMessage.mockRejectedValue(new FacebookApiError("socket hang up", "ambiguous"));
    await expect(processBotReplyJob(job())).resolves.toBe("unconfirmed");
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith({
      where: { id: "out_1", sendStatus: "PENDING" },
      data: { sendStatus: "UNCONFIRMED", error: "socket hang up" },
    });
  });

  it("Facebook out of reach: the claim is freed and the job retried; on the last try, a person is called", async () => {
    graph.sendMessage.mockRejectedValue(new FacebookApiError("getaddrinfo ENOTFOUND", "unreachable"));
    await expect(processBotReplyJob(job({}, 0))).rejects.toMatchObject({ kind: "unreachable" });
    expect(db.facebookMessage.deleteMany).toHaveBeenCalledWith({ where: { id: "out_1", sendStatus: "PENDING" } });
    expect(db.facebookConversationEvent.create).not.toHaveBeenCalled();

    vi.clearAllMocks();
    db.facebookConversation.updateMany.mockResolvedValue({ count: 1 });
    db.facebookMessage.deleteMany.mockResolvedValue({ count: 1 });
    db.facebookConversationEvent.create.mockResolvedValue({ id: "evt_1" });
    await expect(processBotReplyJob(job({}, 2))).resolves.toBe("handed_off");
    expect(db.facebookConversationEvent.create.mock.calls[0][0].data).toMatchObject({
      category: "OTHER",
      reason: SYSTEM_REASONS.facebookUnreachable,
    });
    // Facebook cannot be reached: the handoff message is not tried.
    expect(graph.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("a dead token marks the Page and calls a person", async () => {
    graph.sendMessage.mockRejectedValue(new FacebookApiError("Session expired", "token_invalid", 190));
    await expect(processBotReplyJob(job())).resolves.toBe("failed");
    expect(db.facebookPage.update).toHaveBeenCalledWith({
      where: { id: "fp_1" },
      data: { status: "TOKEN_INVALID", lastError: "Session expired" },
    });
    expect(db.facebookConversationEvent.create.mock.calls[0][0].data).toMatchObject({ reason: SYSTEM_REASONS.tokenInvalid });
  });

  it("runs in the Facebook worker", async () => {
    s.conversation.mode = "HUMAN";
    await expect(dispatchFacebookJob(job() as never)).resolves.toBe("not_bot");
  });
});

describe("the product catalog", () => {
  // Rows as lib/catalog/bot.ts loads them: active products, with colours and alternatives.
  const row = (fields: Record<string, unknown>) => ({
    code: null,
    price: null,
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
    ...fields,
  });
  const WALLPAPER = row({
    id: "prod_wp",
    name: "Papier peint 3D",
    code: "WP-12",
    price: "1200 DA",
    attributes: { thickness: 3 },
    strengths: ["يتغسل بالماء"],
    objections: [{ question: "يدوم؟", answer: "ضمان 5 سنين" }],
    variants: [{ code: "12-04", name: "Gris", available: true, price: null }],
    related: [{ note: "أرخص", related: { id: "prod_lp", name: "Lambris PVC", status: "ACTIVE" } }],
  });
  const LAMBRIS = row({ id: "prod_lp", name: "Lambris PVC", code: "LP-7", price: "900 DA", strengths: ["ضد الرطوبة"] });
  const instruction = () => ai.generateJson.mock.calls[0][0].systemInstruction as string;
  const focusSaved = () =>
    db.facebookConversation.update.mock.calls.filter(([args]) => "focusProductIds" in (args as { data: object }).data);

  beforeEach(() => {
    db.productAttribute.findMany.mockResolvedValue([{ key: "thickness", label: "السمك", type: "NUMBER", unit: "mm" }]);
    db.product.findMany.mockResolvedValue([LAMBRIS, WALLPAPER]);
  });

  it("lists every active product, and gives the full card of the one the customer names", async () => {
    s.pending = [inbound("m_in_2", { text: "شحال wp 12؟" })];
    s.history = [...s.pending];
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "سعرو 1200 DA، وعندو ضمان 5 سنين" });

    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(db.product.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "ws_a", status: "ACTIVE" } }));
    expect(instruction()).toContain("## PRODUCT CATALOG");
    expect(instruction()).toContain("- Lambris PVC | code: LP-7 | price: 900 DA");
    expect(instruction()).toContain("#### Papier peint 3D");
    expect(instruction()).toContain("- السمك: 3 mm");
    expect(instruction()).not.toContain("ضد الرطوبة");
    // Its card was shown: the guard lets its numbers through.
    expect(graph.sendMessage.mock.calls[0][2]).toMatchObject({ text: "سعرو 1200 DA، وعندو ضمان 5 سنين" });
    expect(focusSaved()).toEqual([[{ where: { id: "conv_1" }, data: { focusProductIds: ["prod_wp"] } }]]);
  });

  it("never shows the wholesale price the catalog form wrote in the description, and stops it in a reply", async () => {
    db.product.findMany.mockResolvedValue([
      row({ id: "prod_spc", name: "Parquet SPC", price: "12500", description: "السعر: 12500 دج للكرطون\nسعر الجملة: 9800 دج (أقل كمية: 10 كرطون)\nالضمان: 5 سنين" }),
    ]);
    s.pending = [inbound("m_in_2", { text: "شحال parquet spc بالجملة؟" })];
    s.history = [...s.pending];
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "بالجملة 9800 دج" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expect(instruction()).toContain("السعر: 12500 دج للكرطون");
    expect(instruction()).toContain("الضمان: 5 سنين");
    expect(instruction()).not.toContain("9800");
    expect(instruction()).not.toContain("سعر الجملة");
    expect(graph.sendMessage.mock.calls.map((call) => call[2].text).join(" ")).not.toContain("9800");
  });

  it("stops a number that only a card not shown holds", async () => {
    modelSays({ handoff: false, category: "NONE", reason: "", reply: "عندو ضمان 5 سنين" });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expect(instruction()).not.toContain("#### Papier peint 3D");
    expect(graph.sendMessage.mock.calls.map(([, , message]) => (message as { text?: string }).text)).not.toContain(
      "عندو ضمان 5 سنين"
    );
  });

  it("shows the campaign's product and the remembered ones, and saves an unchanged focus once", async () => {
    s.conversation.sourceCampaignId = "camp_1";
    s.conversation.focusProductIds = ["prod_lp"];
    db.facebookCampaign.findFirst.mockResolvedValue({
      id: "camp_1",
      name: "Promo",
      botContext: null,
      landingUrl: "https://shop.example/promo",
      addUtm: false,
      productId: "prod_wp",
    });
    await processBotReplyJob(job());
    expect(instruction()).toContain("#### Papier peint 3D");
    expect(instruction()).toContain("#### Lambris PVC");
    expect(focusSaved()).toEqual([]);
  });

  it("gives the card of an alternative the Page suggested, on the next answer", async () => {
    s.history = [
      inbound("m_in_1", { text: "عندكم حاجة للحمام؟" }),
      { ...inbound("m_out_1", { text: "عندنا Lambris PVC" }), direction: "OUTBOUND", author: "BOT" },
      inbound("m_in_2", { text: "واش مزاياه؟" }),
    ].reverse();
    s.pending = [inbound("m_in_2", { text: "واش مزاياه؟" })];
    await processBotReplyJob(job());
    expect(instruction()).toContain("#### Lambris PVC");
    expect(instruction()).toContain("ضد الرطوبة");
  });

  it("does without a catalog: no section at all", async () => {
    db.product.findMany.mockResolvedValue([]);
    db.productAttribute.findMany.mockResolvedValue([]);
    await processBotReplyJob(job());
    expect(instruction()).not.toContain("## PRODUCT CATALOG");
    expect(focusSaved()).toEqual([]);
  });
});

describe("the customer's state and the order (phase 11)", () => {
  const emptyOrder = { product: "", colour: "", quantity: "", wilaya: "", name: "", phone: "", address: "" };
  const says = (fields: Record<string, unknown>) =>
    modelSays({
      customer_state: "NEUTRAL",
      handoff: false,
      category: "NONE",
      reason: "",
      reply: "",
      ...fields,
      order: { ...emptyOrder, ...((fields.order as object) ?? {}) },
    });
  const savedDraft = () =>
    db.facebookConversation.update.mock.calls
      .map(([args]) => (args as { data: { orderDraft?: unknown } }).data)
      .find((data) => "orderDraft" in data)?.orderDraft;
  const expectHandoff = (category: string, reason: string) =>
    expect(db.facebookConversation.updateMany).toHaveBeenCalledWith({
      where: { id: "conv_1", mode: "BOT" },
      data: expect.objectContaining({ mode: "HUMAN", needsHuman: true, handoffCategory: category, handoffReason: reason }),
    });

  it("records the customer's state on the message it answered and on the conversation", async () => {
    says({ customer_state: "HESITANT", reply: "واش اللي شاغلك فيها؟" });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith({
      where: { conversationId: "conv_1", mid: "m_in_2", direction: "INBOUND" },
      data: { customerState: "HESITANT" },
    });
    expect(db.facebookConversation.update).toHaveBeenCalledWith({
      where: { id: "conv_1" },
      data: { customerState: "HESITANT" },
    });
  });

  it("merges the order details the customer gives, and keeps asking while some are missing", async () => {
    says({ customer_state: "READY_TO_BUY", reply: "مليح، واش هو اسمك ورقم الهاتف؟", order: { wilaya: "wahran", quantity: "زوج" } });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(savedDraft()).toMatchObject({ values: { WILAYA: "31 - Oran", QUANTITY: "2" } });
    expect(db.facebookConversation.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ handoffCategory: "ORDER_READY" }) })
    );
  });

  it("shows the persona and the order so far to the model", async () => {
    s.settings = { ...s.settings, personaName: "ليلى من فريق Maison Lina" };
    s.conversation.orderDraft = { productId: null, productName: null, variantCode: null, values: { WILAYA: "31 - Oran" }, problems: {} };
    says({ reply: "شحال من حبة؟" });
    await processBotReplyJob(job());
    const instruction = ai.generateJson.mock.calls[0][0].systemInstruction as string;
    expect(instruction).toContain("Your name: ليلى من فريق Maison Lina");
    expect(instruction).toContain("- Wilaya: «31 - Oran»");
    expect(instruction).toContain("- Phone number: missing");
  });

  it("hands a complete order to a person after the reply thanked the customer, without a second message", async () => {
    s.settings = { ...s.settings, orderFields: ["WILAYA", "PHONE"] };
    says({ customer_state: "READY_TO_BUY", reply: "يعطيك الصحة، نتصلو بيك باش نأكدو", order: { wilaya: "16", phone: "0550 12 34 56" } });
    await expect(processBotReplyJob(job())).resolves.toBe("order_ready");
    expect(savedDraft()).toMatchObject({ values: { WILAYA: "16 - Alger", PHONE: "0550123456" } });
    expectHandoff("ORDER_READY", SYSTEM_REASONS.orderReady);
    expect(db.facebookConversationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: "HANDOFF", category: "ORDER_READY", reason: SYSTEM_REASONS.orderReady }),
      select: { id: true },
    });
    expect(graph.sendMessage).toHaveBeenCalledTimes(1);
    expect(graph.sendMessage.mock.calls[0][2]).toMatchObject({ text: "يعطيك الصحة، نتصلو بيك باش نأكدو" });
  });

  it("with «answer only», collects nothing and hands a customer ready to buy to a person", async () => {
    s.settings = { ...s.settings, goal: "ANSWER_ONLY" };
    says({ customer_state: "READY_TO_BUY", reply: "واحد من الفريق يتصل بيك باش يأكد", order: { wilaya: "Oran" } });
    await expect(processBotReplyJob(job())).resolves.toBe("order_ready");
    expect(savedDraft()).toBeUndefined();
    expectHandoff("ORDER_READY", SYSTEM_REASONS.readyToBuy);
  });

  it("a retry after the reply went out still hands a complete order to a person, once and silently", async () => {
    s.settings = { ...s.settings, orderFields: ["WILAYA"] };
    s.claimed = { id: "out_1" };
    s.conversation.customerState = "READY_TO_BUY";
    s.conversation.orderDraft = { productId: null, productName: null, variantCode: null, values: { WILAYA: "16 - Alger" }, problems: {} };
    await expect(processBotReplyJob(job())).resolves.toBe("order_ready");
    expectHandoff("ORDER_READY", SYSTEM_REASONS.orderReady);
    expect(graph.sendMessage).not.toHaveBeenCalled();
    expect(ai.generateJson).not.toHaveBeenCalled();

    // Without a complete order, a retry only notes the duplicate.
    vi.clearAllMocks();
    s.conversation.orderDraft = null;
    await expect(processBotReplyJob(job())).resolves.toBe("duplicate");
    expect(db.facebookConversation.updateMany).not.toHaveBeenCalled();
  });

  it("a complete order outranks a refused reply; the model's own handoff keeps its category", async () => {
    s.settings = { ...s.settings, orderFields: ["WILAYA"] };
    says({ customer_state: "READY_TO_BUY", reply: "عندك تخفيض خاص بيك", order: { wilaya: "Oran" } });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("ORDER_READY", SYSTEM_REASONS.orderReady);
    // The reply was refused: the customer gets the handoff message instead.
    expect(graph.sendMessage.mock.calls[0][2]).toMatchObject({ text: "نرجعولك" });

    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
    db.facebookConversation.updateMany.mockResolvedValue({ count: 1 });
    db.facebookConversationEvent.create.mockResolvedValue({ id: "evt_2" });
    says({ handoff: true, category: "COMPLAINT", reason: "الكولي وصل مكسور", customer_state: "ANGRY", order: { wilaya: "Oran" } });
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expectHandoff("COMPLAINT", "الكولي وصل مكسور");
  });
});

describe("a customer's photo (phase 12)", () => {
  const photo = (imageAnalysis: unknown, text: string | null = "بشحال؟") =>
    inbound("m_in_2", { text, attachmentType: "image", attachmentUrl: "https://cdn/p.jpg", imageAnalysis });
  const product = {
    id: "prod_wp", name: "Papier peint 3D", code: "WP-12", price: "1200 DA", available: true, landingUrl: null,
    description: null, howToUse: null, attributes: {}, strengths: ["يتغسل بالماء"], comparisons: null, suitableFor: null,
    objections: [], variants: [], related: [],
  };

  beforeEach(() => {
    db.product.findMany.mockResolvedValue([product]);
  });

  it("waits while the photo is being read", async () => {
    s.pending = [photo({ status: "PENDING" })];
    await expect(processBotReplyJob(job())).resolves.toBe("waiting_transcript");
    expect(queue.add).toHaveBeenCalledWith(
      "fb-bot-reply",
      expect.objectContaining({ waits: 1 }),
      expect.objectContaining({ jobId: `${botReplyJobId("conv_1", "m_in_2")}_w1` })
    );
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it("answers from the card of the product it recognised", async () => {
    s.pending = [photo({ status: "DONE", recognition: { kind: "match", via: "code", productId: "prod_wp", productName: "Papier peint 3D", variant: null, codes: ["WP 12"] } })];
    s.history = [...s.pending];
    modelSays({ customer_state: "PRICE_ONLY", handoff: false, category: "NONE", reason: "", reply: "سعرو 1200 DA", order: {} });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    const { systemInstruction, contents } = ai.generateJson.mock.calls[0][0];
    expect(contents[0].parts[0].text).toContain("[sent a photo] The customer's photo shows the product «Papier peint 3D»");
    expect(contents[0].parts[0].text).toContain("بشحال؟");
    expect(systemInstruction).toContain("#### Papier peint 3D");
  });

  it("hands a photo it could not read to a person", async () => {
    s.pending = [photo({ status: "FAILED", error: "The photo is too large." })];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    expect(db.facebookConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ handoffCategory: "OTHER", handoffReason: SYSTEM_REASONS.attachment }) })
    );
    expect(ai.generateJson).not.toHaveBeenCalled();
  });
});

describe("a photo without a code: the bot asks in its own fixed words", () => {
  const usage = { model: "gemini-flash-latest", requests: 2, promptTokens: 4500, outputTokens: 60, thoughtsTokens: 200 };
  const photo = (recognition: unknown, overrides: Record<string, unknown> = {}) =>
    inbound("m_in_2", { text: null, attachmentType: "image", attachmentUrl: "https://cdn/p.jpg", imageAnalysis: { status: "DONE", recognition, usage }, ...overrides });
  const row = (fields: Record<string, unknown>) => ({
    code: null, price: null, available: true, landingUrl: null, description: null, howToUse: null, attributes: {},
    strengths: [], comparisons: null, suitableFor: null, objections: [], variants: [], related: [], ...fields,
  });
  const WP = row({ id: "prod_wp", name: "Papier peint 3D", code: "WP-12", price: "1200 DA" });
  const LP = row({ id: "prod_lp", name: "Lambris PVC", code: "LP-7", price: "900 DA" });
  const UNSURE = { kind: "unsure", via: "image", productId: "prod_wp", productName: "Papier peint 3D", codes: [] };
  const CLOSE = { kind: "close", options: [{ productId: "prod_wp", productName: "Papier peint 3D" }, { productId: "prod_lp", productName: "Lambris PVC" }], codes: [] };
  const NONE = { kind: "none", codes: ["99"], description: "a grey roll" };
  const other = (what: string) => ({ kind: "other", what, codes: [], description: "" });
  const said = () => graph.sendMessage.mock.calls.map(([, , message]) => (message as { text: string }).text);
  const marks = () => db.facebookMessage.update.mock.calls.filter(([args]) => "imageAnalysis" in (args as { data: object }).data);
  const handedOff = (category: string, reason: string) =>
    expect(db.facebookConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ handoffCategory: category, handoffReason: reason }) })
    );

  beforeEach(() => {
    db.product.findMany.mockResolvedValue([WP, LP]);
    pictures.sendProductPicture.mockResolvedValue(true);
  });

  it("one product from the picture: «تقصد…؟» with its catalogue picture, no price, and the model is not asked", async () => {
    s.pending = [photo(UNSURE)];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("asked_photo");
    expect(ai.generateJson).not.toHaveBeenCalled();
    expect(said()).toEqual(["تقصد «Papier peint 3D»؟"]);
    expect(said().join(" ")).not.toMatch(/1200|900|DA/);
    // Claimed on the customer's message, like any reply: never sent twice.
    expect(db.facebookMessage.create).toHaveBeenCalledWith({ data: expect.objectContaining({ replyToMid: "m_in_2", author: "BOT", text: "تقصد «Papier peint 3D»؟" }) });
    expect(pictures.sendProductPicture).toHaveBeenCalledWith(expect.objectContaining({ id: "conv_1", psid: "psid_1" }), "prod_wp");
    expect(graph.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(pictures.sendProductPicture.mock.invocationCallOrder[0]);
    // The photo remembers what was asked, with what its reading cost.
    expect(marks()).toEqual([[{ where: { id: "msg_m_in_2" }, data: { imageAnalysis: { status: "DONE", recognition: UNSURE, usage, asked: "confirm" } } }]]);
  });

  it("two close products: «هذا ولا هذا؟» with a picture of each, or the code written in the post", async () => {
    s.pending = [photo(CLOSE)];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("asked_photo");
    expect(said()).toEqual(["ما قدرتش نفرّق بين «Papier peint 3D» و«Lambris PVC» من الصورة: هذا ولا هذا؟ اضغط «نحب هذا» تحت الصورة تاعو، ولا ابعثلي الكود المكتوب في المنشور."]);
    expect(pictures.sendProductPicture).not.toHaveBeenCalled();
    expect(pictures.sendChoiceCards).toHaveBeenCalledWith(expect.objectContaining({ id: "conv_1" }), CLOSE.options.map((option) => ({ productId: option.productId, subtitle: "" })));
    expect(ai.generateJson).not.toHaveBeenCalled();
    expect(marks()[0][0]).toMatchObject({ data: { imageAnalysis: { asked: "code" } } });
  });

  it("nothing recognised: asks for the code once; a second unknown photo goes to a person", async () => {
    s.pending = [photo(NONE)];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("asked_photo");
    expect(said()).toEqual(["ما عرفتش المنتوج من الصورة. ابعثلي الكود المكتوب في المنشور."]);
    expect(marks()[0][0]).toMatchObject({ data: { imageAnalysis: { asked: "code" } } });

    vi.clearAllMocks();
    const first = inbound("m_in_1", { text: null, attachmentType: "image", imageAnalysis: { status: "DONE", recognition: NONE, asked: "code" } });
    s.pending = [photo(CLOSE)];
    s.history = [s.pending[0], first];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    handedOff("OTHER", SYSTEM_REASONS.photoUnknown);
    expect(said()).toEqual(["نرجعولك"]);
    expect(ai.generateJson).not.toHaveBeenCalled();

    // A product the next picture points at is still asked about.
    vi.clearAllMocks();
    s.pending = [photo(UNSURE)];
    s.history = [s.pending[0], first];
    await expect(processBotReplyJob(job())).resolves.toBe("asked_photo");
    expect(said()).toEqual(["تقصد «Papier peint 3D»؟"]);
  });

  it("speaks French to a customer who writes in Latin letters", async () => {
    s.pending = [photo(UNSURE)];
    s.history = [s.pending[0], inbound("m_in_1", { text: "Bonjour, c'est combien ?" })];
    await processBotReplyJob(job());
    expect(said()).toEqual(["Vous parlez de «Papier peint 3D» ?"]);

    vi.clearAllMocks();
    s.pending = [photo(NONE)];
    s.history = [s.pending[0], inbound("m_in_1", { text: "bonjour" }), inbound("m_in_0", { text: "سلام" })];
    await processBotReplyJob(job());
    expect(said()).toEqual(["Je n'ai pas reconnu le produit sur la photo. Envoyez-moi le code écrit dans la publication."]);
  });

  it("leaves the turn to the model when the customer names a product in writing with the photo", async () => {
    s.pending = [photo(UNSURE, { text: "شحال Lambris PVC؟" })];
    s.history = [...s.pending];
    modelSays({ customer_state: "PRICE_ONLY", handoff: false, category: "NONE", reason: "", reply: "سعرو 900 DA", order: {} });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(ai.generateJson).toHaveBeenCalledTimes(1);
    expect(pictures.sendProductPicture).not.toHaveBeenCalled();
    expect(marks()).toEqual([]);
  });

  it("leaves the turn to the model when a written code named the product in another photo of the turn", async () => {
    const coded = inbound("m_in_1", {
      text: null,
      attachmentType: "image",
      imageAnalysis: { status: "DONE", recognition: { kind: "match", via: "code", productId: "prod_wp", productName: "Papier peint 3D", variant: null, codes: ["WP 12"] } },
    });
    s.pending = [coded, photo(NONE)];
    s.history = [...s.pending].reverse();
    modelSays({ customer_state: "PRICE_ONLY", handoff: false, category: "NONE", reason: "", reply: "سعرو 1200 DA", order: {} });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(said()).toEqual(["سعرو 1200 DA"]);
  });

  it("a payment receipt goes to a person at once, and so does a problem with an order, as a complaint", async () => {
    s.pending = [photo(other("receipt"))];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    handedOff("OTHER", SYSTEM_REASONS.receipt);
    expect(said()).toEqual(["نرجعولك"]);
    expect(ai.generateJson).not.toHaveBeenCalled();

    vi.clearAllMocks();
    s.pending = [photo(other("problem"), { text: "وصلتني مكسورة" })];
    s.history = [...s.pending];
    await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
    handedOff("COMPLAINT", SYSTEM_REASONS.orderProblem);
    expect(ai.generateJson).not.toHaveBeenCalled();
  });

  it("guesses no product from the customer's own room or from anything else: the model answers what they wrote", async () => {
    for (const [what, line] of [
      ["place", "their own room or wall, not a product of the shop: guess no product from it"],
      ["other", "does not show a product: do not comment on it"],
    ]) {
      vi.clearAllMocks();
      s.pending = [photo(other(what), { text: "واش عندكم؟" })];
      s.history = [...s.pending];
      modelSays({ customer_state: "NEUTRAL", handoff: false, category: "NONE", reason: "", reply: "على أي منتوج تسقسي؟", order: {} });
      await expect(processBotReplyJob(job())).resolves.toBe("replied");
      expect(ai.generateJson.mock.calls[0][0].contents[0].parts[0].text).toContain(line);
      expect(pictures.sendProductPicture).not.toHaveBeenCalled();
    }
  });

  it("after «إيه», the model answers with the card of the product the bot asked about", async () => {
    const asked = inbound("m_in_1", { text: null, attachmentType: "image", imageAnalysis: { status: "DONE", recognition: UNSURE, asked: "confirm" } });
    const question = { id: "out_0", direction: "OUTBOUND", author: "BOT", origin: "OPENREPLY", mid: "m_out_0", text: "تقصد «Papier peint 3D»؟", attachmentType: null, sendStatus: "SENT", sentAt: new Date("2026-11-25T11:59:40Z") };
    s.pending = [inbound("m_in_2", { text: "إيه بشحال؟" })];
    s.history = [s.pending[0], question, asked];
    modelSays({ customer_state: "PRICE_ONLY", handoff: false, category: "NONE", reason: "", reply: "سعرو 1200 DA", order: {} });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    const { systemInstruction, contents } = ai.generateJson.mock.calls[0][0];
    expect(systemInstruction).toContain("#### Papier peint 3D");
    expect(contents[0].parts[0].text).toContain("may show «Papier peint 3D», and the customer is asked to confirm it");
    expect(contents[0].parts[0].text).toContain("تقصد «Papier peint 3D»؟");
    expect(said()).toEqual(["سعرو 1200 DA"]);
  });

  describe("asked once for a product", () => {
    const earlier = (mid: string, minute: number, fields: Record<string, unknown>) =>
      inbound(mid, { sentAt: new Date(`2026-11-25T11:${minute}:00Z`), ...fields });
    const askedPhoto = earlier("m_in_a", 40, { text: null, attachmentType: "image", imageAnalysis: { status: "DONE", recognition: UNSURE, asked: "confirm" } });
    const question = { id: "out_q", direction: "OUTBOUND", author: "BOT", origin: "OPENREPLY", mid: "m_out_q", text: "تقصد «Papier peint 3D»؟", attachmentType: null, sendStatus: "SENT", sentAt: new Date("2026-11-25T11:41:00Z") };
    const transcript = () => ai.generateJson.mock.calls[0][0].contents[0].parts[0].text as string;

    it("a later photo of a product the customer confirmed goes to the model, without the question", async () => {
      s.pending = [photo(UNSURE)];
      s.history = [s.pending[0], earlier("m_in_b", 42, { text: "اييه" }), question, askedPhoto];
      modelSays({ handoff: false, category: "NONE", reason: "", reply: "واش من لون تحب؟" });
      await expect(processBotReplyJob(job())).resolves.toBe("replied");
      expect(said()).toEqual(["واش من لون تحب؟"]);
      expect(pictures.sendProductPicture).not.toHaveBeenCalled();
      expect(marks()).toEqual([]);
      // Both photos read as the confirmed product.
      expect(transcript().match(/the product they already named or confirmed in this conversation/g)).toHaveLength(2);
      expect(transcript()).not.toContain("is asked to confirm it");
    });

    it("nor a photo of a product the customer named in writing before", async () => {
      s.pending = [photo(UNSURE)];
      s.history = [s.pending[0], earlier("m_in_b", 42, { text: "بشحال papier peint 3D ؟" })];
      await expect(processBotReplyJob(job())).resolves.toBe("replied");
      expect(said()).toEqual(["السعر 4500 DA"]);
      expect(transcript()).toContain("the product they already named or confirmed in this conversation");
    });

    it("nor a photo of a product they were asked about and answered neither yes nor no", async () => {
      s.pending = [photo(UNSURE)];
      s.history = [s.pending[0], earlier("m_in_b", 42, { text: "وين راكم؟" }), question, askedPhoto];
      await expect(processBotReplyJob(job())).resolves.toBe("replied");
      expect(said()).toEqual(["السعر 4500 DA"]);
      expect(transcript()).toContain("They were already asked once whether they mean it: do not ask it again.");
    });

    it("a bare «لا»: the code is asked for without the model; the next photo of that product goes to a person", async () => {
      const no = inbound("m_in_2", { text: "لا لا" });
      s.pending = [no];
      s.history = [no, question, askedPhoto];
      await expect(processBotReplyJob(job())).resolves.toBe("asked_photo");
      expect(ai.generateJson).not.toHaveBeenCalled();
      expect(said()).toEqual(["ما عرفتش المنتوج من الصورة. ابعثلي الكود المكتوب في المنشور."]);

      vi.clearAllMocks();
      const codeAsked = { ...question, id: "out_c", mid: "m_out_c", text: "ما عرفتش المنتوج من الصورة. ابعثلي الكود المكتوب في المنشور.", sentAt: new Date("2026-11-25T11:43:00Z") };
      s.pending = [photo(UNSURE)];
      s.history = [s.pending[0], codeAsked, earlier("m_in_b", 42, { text: "لا لا" }), question, askedPhoto];
      await expect(processBotReplyJob(job())).resolves.toBe("handed_off");
      handedOff("OTHER", SYSTEM_REASONS.photoUnknown);
      expect(ai.generateJson).not.toHaveBeenCalled();
    });

    it("a «لا» that answers a person from the team is the model's to read", async () => {
      const team = { ...question, id: "out_t", mid: "m_out_t", author: "HUMAN", text: "نبعثلك الصور؟", sentAt: new Date("2026-11-25T11:42:00Z") };
      const no = inbound("m_in_2", { text: "لا" });
      s.pending = [no];
      s.history = [no, team, question, askedPhoto];
      await expect(processBotReplyJob(job())).resolves.toBe("replied");
      expect(ai.generateJson).toHaveBeenCalledTimes(1);
    });
  });

  it("a question that did not go through is handled as any reply, and nothing is marked", async () => {
    s.pending = [photo(UNSURE)];
    s.history = [...s.pending];
    graph.sendMessage.mockRejectedValue(new FacebookApiError("timeout", "ambiguous"));
    await expect(processBotReplyJob(job())).resolves.toBe("unconfirmed");
    expect(pictures.sendProductPicture).not.toHaveBeenCalled();
    expect(marks()).toEqual([]);

    vi.clearAllMocks();
    graph.sendMessage.mockRejectedValue(new FacebookApiError("down", "unreachable"));
    await expect(processBotReplyJob(job())).rejects.toThrow("down");
    expect(db.facebookMessage.deleteMany).toHaveBeenCalledWith({ where: { id: "out_1", sendStatus: "PENDING" } });
  });
});

describe("the bot's pictures (phase 13)", () => {
  const COLOURS = [{ type: "send_colours", product: "WP-12", colours: ["12-04"] }];
  const says = (fields: Record<string, unknown>) =>
    modelSays({ customer_state: "INTERESTED", handoff: false, category: "NONE", reason: "", reply: "هاهي الألوان", order: {}, ...fields });

  beforeEach(() => {
    pictures.sendBotActions.mockResolvedValue({ sent: 1, dropped: 0 });
  });

  it("sends the pictures it asked for, after its words", async () => {
    says({ actions: COLOURS });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(pictures.sendBotActions).toHaveBeenCalledWith(expect.objectContaining({ id: "conv_1", psid: "psid_1" }), COLOURS, expect.any(Array), false, expect.any(Set));
    expect(graph.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(pictures.sendBotActions.mock.invocationCallOrder[0]);
  });

  it("never says «هاهي الصور» when no picture can go out", async () => {
    // Here the app has no public https address: Messenger could fetch no picture.
    says({ reply: "تفضل، هادو هما الصور والألوان اللي متوفرة", actions: COLOURS });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(graph.sendMessage.mock.calls[0][2].text).toMatch(/^سمحلي، ما عنديش الصور نبعثهملك درك\./);
    // Any words that show pictures, not one sentence: production's «ها هي كامل الألوان».
    says({ reply: "تفضل ها هي كامل الألوان، واش من كولور عجبتك؟", actions: COLOURS });
    await expect(processBotReplyJob(job())).resolves.toBe("replied");
    expect(graph.sendMessage.mock.calls.at(-1)?.[2].text).toMatch(/^سمحلي، ما عنديش الصور نبعثهملك درك\./);
  });

  it("sends none with a handoff, a refused reply or an empty list", async () => {
    says({ handoff: true, category: "COMPLAINT", reason: "الكولي وصل مكسور", reply: "", actions: COLOURS });
    await processBotReplyJob(job());
    says({ reply: "عندك تخفيض خاص بيك", actions: COLOURS });
    await processBotReplyJob(job());
    says({ actions: [] });
    await processBotReplyJob(job());
    expect(pictures.sendBotActions).not.toHaveBeenCalled();
  });

  it("still hands a complete order to a person after the pictures", async () => {
    s.settings = { ...s.settings, orderFields: ["WILAYA"] };
    says({ customer_state: "READY_TO_BUY", reply: "يعطيك الصحة", order: { wilaya: "16" }, actions: COLOURS });
    await expect(processBotReplyJob(job())).resolves.toBe("order_ready");
    expect(pictures.sendBotActions).toHaveBeenCalledTimes(1);
    expect(db.facebookConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ handoffCategory: "ORDER_READY" }) })
    );
  });

  it("tells the model which pictures it already sent, and counts a reply with its pictures once", async () => {
    const sentAt = new Date("2026-11-25T11:58:00Z");
    s.history = [
      ...s.pending,
      { ...inbound("m_pic_1", { text: "12-04 Gris · 12-01 Blanc", sentAt }), mid: "m_pic_1", direction: "OUTBOUND", author: "BOT", attachmentType: "template", sendStatus: "SENT" },
      { ...inbound("m_pic_2", { text: null, sentAt }), direction: "OUTBOUND", author: "BOT", attachmentType: "image", attachmentUrl: "https://app/p.jpg", sendStatus: "SENT" },
      { ...inbound("m_pic_3", { text: "x", sentAt }), direction: "OUTBOUND", author: "BOT", attachmentType: "template", sendStatus: "FAILED" },
    ].reverse();
    await processBotReplyJob(job());
    const conversationText = ai.generateJson.mock.calls[0][0].contents[0].parts[0].text as string;
    expect(conversationText).toContain("[sent pictures: 12-04 Gris · 12-01 Blanc]");
    expect(conversationText).toContain("[sent a picture]");
    expect(conversationText).not.toContain("[sent pictures: x]");
    expect(db.facebookMessage.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ author: "BOT", direction: "OUTBOUND", replyToMid: { not: null } }),
    });
  });

  it("shows the model what it may send, only for a brand with a catalog", async () => {
    await processBotReplyJob(job());
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).not.toContain("send_colours");
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
    db.facebookConversation.updateMany.mockResolvedValue({ count: 1 });
    db.product.findMany.mockResolvedValue([
      {
        id: "prod_wp", name: "Papier peint 3D", code: "WP-12", price: "1200 DA", available: true, landingUrl: null,
        description: null, howToUse: null, attributes: {}, strengths: [], comparisons: null, suitableFor: null,
        objections: [], variants: [], related: [],
      },
    ]);
    says({});
    await processBotReplyJob(job());
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).toContain("send_colours");
  });
});
