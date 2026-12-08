/**
 * Replays a stored conversation on the bot as it is now (docs/bot-map.md, section 5.2).
 *
 * The customer's and the team's messages come back at their real times; the
 * bot's own answers of that day are left out and the bot answers again, turn
 * by turn. The real turn code runs (lib/facebook/bot-reply.ts) on a disposable
 * PostgreSQL schema with the real Gemini. Nothing is sent to Facebook or to
 * Telegram: the sends are captured.
 *
 * The bot answers where it would have held the conversation: the turns the
 * team answered within the delay for the bot's return stay the team's, and the
 * messages a customer wrote while the bot waited for that delay are one turn.
 * REPLAY_EVERY_TURN=1 asks the bot at every customer turn instead, to read
 * more of its words; the report still says who would have held each turn.
 *
 * Skipped unless REPLAY_DUMP, TEST_DATABASE_URL and GOOGLE_API_KEY are set.
 * REPLAY_DUMP is the conversation's export (its messages, the brand's bot
 * settings, knowledge base and catalog): it holds a customer's words, so it
 * stays out of the repository. REPLAY_OUT: where the report is written.
 * The knowledge base and the catalog are those of the export's day, not of
 * the conversation's.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "../../app/generated/prisma/client";

const dumpPath = process.env.REPLAY_DUMP;
const databaseUrl = process.env.TEST_DATABASE_URL;
const ready = Boolean(dumpPath && databaseUrl && process.env.GOOGLE_API_KEY);

type DumpMessage = {
  id: string;
  direction: "INBOUND" | "OUTBOUND";
  author: "CUSTOMER" | "BOT" | "HUMAN" | "CAMPAIGN";
  mid: string | null;
  text: string | null;
  transcript: string | null;
  transcriptStatus: string | null;
  attachmentType: string | null;
  imageAnalysis: Record<string, unknown> | null;
  sentAt: string;
};
type Dump = {
  pageName: string;
  settings: Record<string, unknown> & { askOwnerEnabled: boolean; askOwnerMessage: string };
  knowledge: unknown[];
  catalog: { attributes: unknown[]; products: { description: string | null }[]; savedFaq: unknown[] };
  voiceExamples: { customerText: string; replyText: string }[];
  voiceCorrections: { wrong: string; right: string[] }[];
  messages: DumpMessage[];
};

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../../app/generated/prisma/client").PrismaClient,
  dump: undefined as unknown as Record<string, never>,
  sent: [] as string[],
  pictures: [] as string[],
  asked: [] as { question: string; about: string | null }[],
  answers: [] as { model: string | null; ms: number; error: string | null; attempts: number }[],
  queued: [] as Record<string, unknown>[],
}));
const dump = () => state.dump as unknown as Dump;

vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/facebook/graph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/graph")>()),
  sendMessage: async (_page: string, _token: string, message: { text?: string }) => {
    state.sent.push(message.text ?? "");
    return { recipient_id: "replay", message_id: `m_replay_${randomBytes(6).toString("hex")}` };
  },
}));
vi.mock("@/lib/facebook/pages", () => ({ pageToken: () => "PAGE_TOKEN" }));
vi.mock("@/lib/facebook/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/queue")>()),
  getFacebookQueue: () => ({ add: async (_name: string, data: Record<string, unknown>) => void state.queued.push(data) }),
}));
vi.mock("@/lib/alerts/dispatch", () => ({ enqueueHandoffAlerts: async () => 0 }));
vi.mock("@/lib/facebook/bot-actions-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/bot-actions-send")>()),
  sendBotActions: async (_conversation: unknown, actions: unknown[]) => void state.pictures.push(`actions: ${JSON.stringify(actions)}`),
  sendProductPicture: async (_conversation: unknown, productId: string) => {
    state.pictures.push(`picture of ${productId}`);
    return true;
  },
}));
vi.mock("@/lib/catalog/bot", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/catalog/bot")>();
  return {
    ...original,
    // The brand's catalog as exported, through what the bot is not shown today.
    loadCatalogForBot: async () => ({
      ...dump().catalog,
      products: dump().catalog.products.map((product) => ({ ...product, description: original.withoutWholesale(product.description) })),
    }),
  };
});
vi.mock("@/lib/bot/knowledge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bot/knowledge")>()),
  getBotSettings: async () => dump().settings,
  listKnowledge: async () => dump().knowledge,
}));
vi.mock("@/lib/questions/ask", async (importOriginal) => {
  const { handoffText } = await import("../../lib/bot/classify");
  return {
    ...(await importOriginal<typeof import("../../lib/questions/ask")>()),
    askOwnerSetup: async () =>
      dump().settings.askOwnerEnabled ? { token: "replay", recipients: [{ chatId: "0", label: "replay" }], waitMessage: dump().settings.askOwnerMessage } : null,
    // The questions this replay already put to the owner: none of them is answered while it runs.
    openQuestions: async () => state.asked.map((item, index) => ({ id: `q_${index}`, question: item.question, about: item.about, waiting: true })),
    askOwner: async (input: { output: unknown; partial: string | undefined; setup: { waitMessage: string } }) => {
      const ask = ((input.output ?? {}) as { ask_shop?: { question?: string; product?: string } }).ask_shop ?? {};
      state.asked.push({ question: ask.question ?? "", about: ask.product || null });
      return { kind: "asked" as const, text: handoffText(input.partial, input.setup.waitMessage) };
    },
  };
});
vi.mock("@/lib/bot/answer", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/bot/answer")>();
  return {
    ...original,
    answerCustomer: async (...args: Parameters<typeof original.answerCustomer>) => {
      const answer = await original.answerCustomer(...args);
      state.answers.push({ model: answer.model, ms: answer.ms, error: answer.error, attempts: answer.attempts });
      return answer;
    },
  };
});

import { getGeminiChatModel } from "../../lib/ai/env";
import { processBotReplyJob } from "../../lib/facebook/bot-reply";
import type { FacebookBotReplyJob } from "../../lib/facebook/queue";

const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "prisma", "migrations");
const schema = `replay_${randomBytes(4).toString("hex")}`;
/** Messages closer than this are one turn: the bot waits a few seconds for the customer to finish. */
const TURN_GAP_MS = 15_000;
let sql: Client;

const algiers = (date: Date) => new Date(date.getTime() + 3_600_000).toISOString().slice(11, 16);

describe.skipIf(!ready)("a stored conversation, replayed on the bot as it is now", () => {
  beforeAll(async () => {
    state.dump = JSON.parse(readFileSync(dumpPath!, "utf8"));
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
    await db.user.create({ data: { id: "owner", email: "owner@replay.test" } });
    await db.workspace.create({ data: { id: "ws_replay", name: "replay", ownerId: "owner" } });
    await db.facebookPage.create({ data: { id: "fp_replay", workspaceId: "ws_replay", pageId: "1", name: dump().pageName, accessToken: "enc" } });
    await db.facebookConversation.create({ data: { id: "conv_replay", workspaceId: "ws_replay", facebookPageId: "fp_replay", psid: "psid_replay" } });
    // The brand's own voice examples and dictionary, read by the real loader.
    if (dump().voiceExamples.length) {
      await db.voiceExample.createMany({ data: dump().voiceExamples.map(({ customerText, replyText }) => ({ workspaceId: "ws_replay", customerText, replyText })) });
    }
    if (dump().voiceCorrections.length) {
      await db.voiceCorrection.createMany({ data: dump().voiceCorrections.map(({ wrong, right }) => ({ workspaceId: "ws_replay", wrong, right })) });
    }
  }, 120_000);

  afterAll(async () => {
    await state.db?.$disconnect();
    if (sql) {
      await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    }
  });

  it(
    "answers every customer turn again",
    async () => {
      const db = state.db;
      const quietMs = Number(dump().settings.resumeAfterMinutes ?? 0) * 60_000;
      // The bot's answers of that day are left out: it answers again here.
      const messages = dump().messages.filter((message) => message.author !== "BOT" && message.author !== "CAMPAIGN");
      const time = (message: DumpMessage) => new Date(message.sentAt).getTime();
      const teamTimes = messages.filter((message) => message.direction === "OUTBOUND").map(time);
      const teamWrites = (after: number, before: number) => teamTimes.some((at) => at > after && at < before);
      const everyTurn = process.env.REPLAY_EVERY_TURN === "1";
      const turns: Record<string, unknown>[] = [];
      // Who would hold the conversation, under the rule for the bot's return.
      let holder: "bot" | "team" = "bot";
      let teamSince = 0;
      let turn: DumpMessage[] = [];
      let teamBefore: string[] = [];

      const insert = async (message: DumpMessage) => {
        const inbound = message.direction === "INBOUND";
        // A photo's «asked» mark belongs to the questions of that day: this replay asks its own.
        const analysis = message.imageAnalysis ? Object.fromEntries(Object.entries(message.imageAnalysis).filter(([key]) => key !== "asked")) : null;
        await db.facebookMessage.create({
          data: {
            id: message.id,
            workspaceId: "ws_replay",
            conversationId: "conv_replay",
            direction: message.direction,
            author: message.author,
            mid: message.mid ?? `mid_${message.id}`,
            text: message.text,
            transcript: message.transcript,
            transcriptStatus: message.transcriptStatus as never,
            attachmentType: message.attachmentType,
            imageAnalysis: (inbound ? analysis : null) as Prisma.InputJsonValue | undefined ?? undefined,
            sendStatus: inbound ? null : "SENT",
            sentAt: new Date(message.sentAt),
            createdAt: new Date(message.sentAt),
          },
        });
      };

      const play = async () => {
        if (turn.length === 0) return;
        const first = new Date(turn[0].sentAt);
        const last = new Date(turn[turn.length - 1].sentAt);
        for (const message of turn) await insert(message);

        // Who holds it: the team keeps it while it wrote less than the delay ago and answers within it.
        let who = "bot";
        const due = teamSince + quietMs;
        if (holder === "team") {
          if (quietMs <= 0 || teamWrites(last.getTime(), Math.max(due, last.getTime()))) who = "team";
          else if (due > last.getTime()) who = `bot, ${Math.ceil((due - last.getTime()) / 60_000)} min later`;
          else holder = "bot";
        }
        const customer = turn.map((message) =>
          message.attachmentType === "image"
            ? `[photo: ${JSON.stringify((message.imageAnalysis as { recognition?: unknown } | null)?.recognition ?? null).slice(0, 160)}]`
            : (message.text ?? message.transcript ?? `[${message.attachmentType}]`)
        );
        if (who === "team" && !everyTurn) {
          turns.push({ at: algiers(first), who, teamBefore, customer, outcomes: [], sent: [], pictures: [], handoff: null, askedOwner: [], answers: [] });
          turn = [];
          teamBefore = [];
          return;
        }
        // The bot's answer leaves when the delay ends, not before.
        const answeredAt = everyTurn || who === "bot" ? last.getTime() : due;
        if (!everyTurn) holder = "bot";

        // The conversation is the bot's for this turn. The 24-hour window is not what is replayed: it stays open.
        await db.facebookConversation.update({
          where: { id: "conv_replay" },
          data: { mode: "BOT", modeReason: null, needsHuman: false, handoffCategory: null, handoffReason: null, handoffAt: null, lastInboundAt: new Date() },
        });
        state.sent = [];
        state.pictures = [];
        state.answers = [];
        state.queued = [];
        const askedBefore = state.asked.length;
        const started = new Date();
        const job = (data: Record<string, unknown>) =>
          ({ id: "replay", name: "fb-bot-reply", attemptsMade: 0, opts: { attempts: 1 }, data }) as unknown as Job<FacebookBotReplyJob>;
        const outcomes = [await processBotReplyJob(job({ facebookPageId: "fp_replay", conversationId: "conv_replay", triggerMid: turn[turn.length - 1].mid ?? `mid_${turn[turn.length - 1].id}` }))];
        // The AI service did not answer: the turn comes back, as the worker would run it half a minute later.
        while (outcomes[outcomes.length - 1] === "waiting_ai" && state.queued.length) outcomes.push(await processBotReplyJob(job(state.queued.pop()!)));

        // The bot's messages take their place in the conversation's own time.
        const written = await db.facebookMessage.findMany({ where: { conversationId: "conv_replay", author: "BOT", createdAt: { gte: started } }, orderBy: { createdAt: "asc" } });
        for (const [index, row] of written.entries()) {
          const at = new Date(answeredAt + 8_000 + index);
          await db.facebookMessage.update({ where: { id: row.id }, data: { sentAt: at, createdAt: at } });
        }
        const after = await db.facebookConversation.findUniqueOrThrow({ where: { id: "conv_replay" } });
        const outcome = outcomes[outcomes.length - 1];
        // Handed to the team: the delay for the bot's return starts again from there.
        if ((outcome === "handed_off" || outcome === "order_ready") && who !== "team") {
          holder = "team";
          teamSince = answeredAt;
        }
        turns.push({
          at: algiers(first),
          who,
          teamBefore,
          customer,
          outcomes,
          sent: state.sent,
          pictures: state.pictures,
          handoff: after.handoffCategory ? { category: after.handoffCategory, reason: after.handoffReason } : null,
          askedOwner: state.asked.slice(askedBefore),
          answers: state.answers,
          order: after.orderDraft,
          customerState: after.customerState,
        });
        turn = [];
        teamBefore = [];
      };

      for (const message of messages) {
        const at = time(message);
        if (message.direction === "INBOUND") {
          const previous = turn.length ? time(turn[turn.length - 1]) : at;
          // The bot waits for the end of the team's delay: what the customer writes meanwhile is the same turn.
          const waiting = !everyTurn && holder === "team" && quietMs > 0 && at < teamSince + quietMs && !teamWrites(previous, teamSince + quietMs);
          if (at - previous > TURN_GAP_MS && !waiting) await play();
          turn.push(message);
          continue;
        }
        await play();
        await insert(message);
        teamBefore.push(message.text ?? `[${message.attachmentType ?? "attachment"}]`);
        holder = "team";
        teamSince = at;
      }
      await play();

      const all = turns.flatMap((entry) => entry.outcomes as string[]);
      const count = (outcome: string) => all.filter((value) => value === outcome).length;
      const report = {
        ranAt: new Date().toISOString(),
        everyTurn,
        turns,
        totals: {
          turns: turns.length,
          teamTurns: turns.filter((entry) => entry.who === "team").length,
          replied: count("replied"),
          askedPhoto: count("asked_photo"),
          askedOwner: count("asked_owner"),
          handedOff: count("handed_off"),
          orderReady: count("order_ready"),
          waitedForAi: count("waiting_ai"),
          fallbackAnswers: turns.flatMap((entry) => entry.answers as { model: string | null }[]).filter((answer) => answer.model && answer.model !== getGeminiChatModel()).length,
          noAnswer: turns.flatMap((entry) => entry.answers as { error: string | null }[]).filter((answer) => answer.error).length,
        },
      };
      if (process.env.REPLAY_OUT) writeFileSync(process.env.REPLAY_OUT, JSON.stringify(report, null, 2));
      else console.log(JSON.stringify(report, null, 2));
      expect(turns.length).toBeGreaterThan(0);
    },
    45 * 60_000
  );
});
