/**
 * The bot's settings and knowledge base, one per brand (workspace).
 *
 * The whole knowledge base goes into every prompt, so the bot never answers
 * from a partial view. Inactive entries stay out.
 *
 * Products are cards of the catalog (lib/catalog). The knowledge base once
 * held simple ones, kind PRODUCT: that kind can no longer be written and has
 * no tab. One left from before is still read by the bot, available or not,
 * until scripts/knowledge-products-convert.ts turns it into a card, so no
 * product is lost between a release and the script.
 */
import { z } from "zod";
import type { KnowledgeEntry, KnowledgeEntryKind } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { wilayaList } from "./order";
import { personaOf, type BotPersonaView } from "./persona-store";

export const KNOWLEDGE_KINDS = ["PRODUCT", "DELIVERY", "FAQ", "RULE", "INFO", "BRANCH"] as const satisfies readonly KnowledgeEntryKind[];

export const DEFAULT_HANDOFF_MESSAGE = "نرجعولك";
export const DEFAULT_BUSY_MESSAGE = "الفريق مشغول ضرك، نتصلو بيك من بعد";
/** What a buyer is told while the brand owner is asked on Telegram (change 4). */
export const DEFAULT_ASK_OWNER_MESSAGE = "نتأكد لك من عند المسؤول ونرد عليك هنا. وإذا عندك سؤال آخر راني معاك.";
export const DEFAULT_RESUME_AFTER_MINUTES = 10;
export const DEFAULT_RESUME_AFTER_MESSAGES = 3;
/** Past this size the interface warns: long prompts are slower and costlier. */
export const KNOWLEDGE_WARN_CHARS = 60_000;
/** Hard stop, far above what a shop needs. */
export const KNOWLEDGE_MAX_CHARS = 200_000;
export const MAX_KNOWLEDGE_ENTRIES = 500;

const text = (max: number) => z.string().trim().max(max);

export const botSettingsSchema = z.object({
  enabled: z.boolean(),
  businessName: text(120).nullable().default(null),
  instructions: text(4000).nullable().default(null),
  handoffMessage: text(640).min(1, "Write the message sent when the bot hands over."),
  busyMessage: text(640).min(1, "Write the message sent when the team is busy.").default(DEFAULT_BUSY_MESSAGE),
  /** 0 turns that way of coming back off. At most a day, and 50 messages. */
  resumeAfterMinutes: z.number().int().min(0).max(1440).default(DEFAULT_RESUME_AFTER_MINUTES),
  resumeAfterMessages: z.number().int().min(0).max(50).default(DEFAULT_RESUME_AFTER_MESSAGES),
  /** Off unless the brand turns it on: a question the bot cannot answer goes to the owner on Telegram. */
  askOwnerEnabled: z.boolean().default(false),
  askOwnerMessage: text(640).min(1, "Write the message sent while the owner is asked.").default(DEFAULT_ASK_OWNER_MESSAGE),
});

export type BotSettingsInput = z.infer<typeof botSettingsSchema>;

/** A link the customer opens: https, nothing else. */
const link = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === "" || /^https:\/\/[^\s/]+\.[^\s]+$/i.test(value), "Links start with https://.")
  .nullable();

/** A branch's own fields (kind BRANCH); null on every other kind. */
const branchFields = {
  wilaya: z.number().int().min(1).max(58).nullable(),
  city: text(120).nullable(),
  mapsUrl: link,
  videoUrl: link,
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
};

export const knowledgeEntrySchema = z
  .object({
    // A product is added as a card of the catalog: the old kind is read, never written.
    kind: z.enum(KNOWLEDGE_KINDS).exclude(["PRODUCT"]),
    // A branch's name is optional: its town or wilaya stands for it (branchTitle).
    title: text(200).default(""),
    content: text(4000).default(""),
    price: text(100).nullable().default(null),
    isActive: z.boolean().default(true),
    wilaya: branchFields.wilaya.default(null),
    city: branchFields.city.default(null),
    mapsUrl: branchFields.mapsUrl.default(null),
    videoUrl: branchFields.videoUrl.default(null),
    latitude: branchFields.latitude.default(null),
    longitude: branchFields.longitude.default(null),
  })
  .superRefine((entry, issues) => {
    if (entry.kind !== "BRANCH" && !entry.title) issues.addIssue({ code: "custom", path: ["title"], message: "Give the entry a title." });
    if (entry.kind === "BRANCH" && !entry.content) issues.addIssue({ code: "custom", path: ["content"], message: "Write the branch's address." });
    if (entry.kind === "BRANCH" && !entry.wilaya) issues.addIssue({ code: "custom", path: ["wilaya"], message: "Choose the branch's wilaya." });
    if ((entry.latitude === null) !== (entry.longitude === null)) {
      issues.addIssue({ code: "custom", path: ["latitude"], message: "Give both the latitude and the longitude, or neither." });
    }
  });

export type KnowledgeEntryInput = z.infer<typeof knowledgeEntrySchema>;

/** No defaults here: a field left out of a PATCH must stay as it is. */
export const knowledgePatchSchema = z
  .object({
    // Empty only for a branch (updateKnowledgeEntry checks the kind).
    title: text(200),
    content: text(4000),
    price: text(100).nullable(),
    isActive: z.boolean(),
    ...branchFields,
  })
  .partial();

/** A branch without a name goes by its town, else its wilaya («سطيف»). */
function branchTitle(entry: { title?: string; city?: string | null; wilaya?: number | null }): string {
  return entry.title || entry.city || (entry.wilaya ? (wilayaList()[entry.wilaya - 1]?.arabic ?? "") : "");
}

/** Only a branch keeps the branch fields; empty links are none. */
function entryData<T extends Partial<KnowledgeEntryInput>>(kind: KnowledgeEntryKind, input: T): T {
  const data: Record<string, unknown> = { ...input };
  if (input.price !== undefined) data.price = input.price || null;
  // Only a branch has them: another kind never writes them; an empty one is none.
  for (const field of Object.keys(branchFields)) {
    if (kind !== "BRANCH" || data[field] === undefined) delete data[field];
    else if (data[field] === "") data[field] = null;
  }
  return data as T;
}

export interface BotSettingsView extends BotPersonaView {
  enabled: boolean;
  businessName: string | null;
  instructions: string | null;
  handoffMessage: string;
  busyMessage: string;
  resumeAfterMinutes: number;
  resumeAfterMessages: number;
  askOwnerEnabled: boolean;
  askOwnerMessage: string;
}

export async function getBotSettings(workspaceId: string): Promise<BotSettingsView> {
  const row = await prisma.botSettings.findUnique({ where: { workspaceId } });
  return {
    enabled: row?.enabled ?? false,
    businessName: row?.businessName ?? null,
    instructions: row?.instructions ?? null,
    handoffMessage: row?.handoffMessage ?? DEFAULT_HANDOFF_MESSAGE,
    busyMessage: row?.busyMessage ?? DEFAULT_BUSY_MESSAGE,
    resumeAfterMinutes: row?.resumeAfterMinutes ?? DEFAULT_RESUME_AFTER_MINUTES,
    resumeAfterMessages: row?.resumeAfterMessages ?? DEFAULT_RESUME_AFTER_MESSAGES,
    askOwnerEnabled: row?.askOwnerEnabled ?? false,
    askOwnerMessage: row?.askOwnerMessage ?? DEFAULT_ASK_OWNER_MESSAGE,
    ...personaOf(row),
  };
}

export async function saveBotSettings(workspaceId: string, input: BotSettingsInput): Promise<BotSettingsView> {
  const data = {
    enabled: input.enabled,
    businessName: input.businessName || null,
    instructions: input.instructions || null,
    handoffMessage: input.handoffMessage,
    busyMessage: input.busyMessage,
    resumeAfterMinutes: input.resumeAfterMinutes,
    resumeAfterMessages: input.resumeAfterMessages,
    askOwnerEnabled: input.askOwnerEnabled,
    askOwnerMessage: input.askOwnerMessage,
  };
  const row = await prisma.botSettings.upsert({
    where: { workspaceId },
    create: { workspaceId, ...data },
    update: data,
  });
  return {
    enabled: row.enabled,
    businessName: row.businessName,
    instructions: row.instructions,
    handoffMessage: row.handoffMessage,
    busyMessage: row.busyMessage,
    resumeAfterMinutes: row.resumeAfterMinutes,
    resumeAfterMessages: row.resumeAfterMessages,
    askOwnerEnabled: row.askOwnerEnabled,
    askOwnerMessage: row.askOwnerMessage,
    ...personaOf(row),
  };
}

const KIND_ORDER = Object.fromEntries(KNOWLEDGE_KINDS.map((kind, index) => [kind, index])) as Record<
  KnowledgeEntryKind,
  number
>;

export async function listKnowledge(workspaceId: string): Promise<KnowledgeEntry[]> {
  const entries = await prisma.knowledgeEntry.findMany({
    where: { workspaceId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  return entries.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** The branch fields may be left out by code that writes other kinds (the learning job). */
type NewEntry = Omit<KnowledgeEntryInput, keyof typeof branchFields> & Partial<Pick<KnowledgeEntryInput, keyof typeof branchFields>>;

export async function createKnowledgeEntry(workspaceId: string, input: NewEntry) {
  if ((await prisma.knowledgeEntry.count({ where: { workspaceId } })) >= MAX_KNOWLEDGE_ENTRIES) return null;
  const data = entryData(input.kind, input);
  return prisma.knowledgeEntry.create({
    data: { workspaceId, ...data, title: input.kind === "BRANCH" ? branchTitle(data) : data.title },
  });
}

/** Only within the brand: another brand's entry is simply not found. */
export async function updateKnowledgeEntry(
  workspaceId: string,
  id: string,
  patch: z.infer<typeof knowledgePatchSchema>
): Promise<boolean | "invalid"> {
  const entry = await prisma.knowledgeEntry.findFirst({ where: { id, workspaceId } });
  if (!entry) return false;
  const data = entryData(entry.kind, patch);
  if (entry.kind === "BRANCH") {
    const next = { ...entry, ...data };
    if (!next.content.trim() || !next.wilaya || (next.latitude === null) !== (next.longitude === null)) return "invalid";
    if (data.title !== undefined) data.title = branchTitle(next);
  } else if (data.title === "") return "invalid";
  const updated = await prisma.knowledgeEntry.updateMany({ where: { id, workspaceId }, data });
  return updated.count === 1;
}

export async function deleteKnowledgeEntry(workspaceId: string, id: string): Promise<boolean> {
  const deleted = await prisma.knowledgeEntry.deleteMany({ where: { id, workspaceId } });
  return deleted.count === 1;
}

// ─── As the bot reads it ────────────────────────────────────────────────────

type EntryText = Pick<KnowledgeEntry, "kind" | "title" | "content" | "price" | "isActive"> &
  Partial<Pick<KnowledgeEntry, "wilaya" | "city">>;

const SECTIONS: Record<KnowledgeEntryKind, string> = {
  PRODUCT: "Products",
  DELIVERY: "Delivery (zone | fee | time and notes)",
  FAQ: "Frequently asked questions",
  RULE: "Shop rules",
  INFO: "General information",
  BRANCH: "The shop's branches (send_location sends a branch's address, map and video: never write them yourself)",
};

function oneLine(value: string): string {
  return value.replace(/\s*\n\s*/g, " / ").trim();
}

function entryLine(entry: EntryText): string {
  switch (entry.kind) {
    case "PRODUCT": {
      const parts = [oneLine(entry.title)];
      parts.push(entry.price ? `Price: ${oneLine(entry.price)}` : "Price: not in the knowledge base");
      if (entry.content) parts.push(oneLine(entry.content));
      if (!entry.isActive) parts.push("OUT OF STOCK");
      return `- ${parts.join(" | ")}`;
    }
    case "DELIVERY":
      return `- ${[oneLine(entry.title), entry.price ? `Fee: ${oneLine(entry.price)}` : null, entry.content ? oneLine(entry.content) : null]
        .filter(Boolean)
        .join(" | ")}`;
    case "FAQ":
      return `- Q: ${oneLine(entry.title)}\n  A: ${oneLine(entry.content)}`;
    case "RULE":
      return `- ${oneLine(entry.title)}${entry.content ? `: ${oneLine(entry.content)}` : ""}`;
    case "INFO":
      return `- ${oneLine(entry.title)}${entry.content ? `: ${oneLine(entry.content)}` : ""}${entry.price ? ` (${oneLine(entry.price)})` : ""}`;
    case "BRANCH": {
      const wilaya = entry.wilaya ? wilayaList()[entry.wilaya - 1] : null;
      return `- ${[oneLine(entry.title), entry.city ? oneLine(entry.city) : null, wilaya ? `wilaya ${wilaya.number} ${wilaya.arabic}` : null].filter(Boolean).join(" | ")}`;
    }
  }
}

/** The entries the bot may use: active ones, plus unavailable products. */
export function usableEntries<T extends EntryText>(entries: T[]): T[] {
  return entries.filter((entry) => entry.isActive || entry.kind === "PRODUCT");
}

export function formatKnowledgeBase(entries: EntryText[]): string {
  const usable = usableEntries(entries);
  if (usable.length === 0) return "(The knowledge base is empty.)";
  const blocks: string[] = [];
  for (const kind of KNOWLEDGE_KINDS) {
    const lines = usable.filter((entry) => entry.kind === kind).map(entryLine);
    if (lines.length) blocks.push(`### ${SECTIONS[kind]}\n${lines.join("\n")}`);
  }
  return blocks.join("\n\n");
}

/** Every text of the knowledge base, for the guard's list of known facts. */
export function knowledgeTexts(entries: EntryText[]): string[] {
  return usableEntries(entries).flatMap((entry) => [entry.title, entry.content, entry.price ?? ""]).filter(Boolean);
}
