/**
 * Answers the brand owner gave on Telegram, kept for the next buyers
 * (docs/plan-change-4.md, section 6).
 *
 * An answer is kept for a category's products (the usual case), for one
 * product, or for the whole brand when the question was about the shop
 * itself. The bot reads a product's answers on its card, under "Known
 * questions and worries", and the brand's among the knowledge base's
 * questions: both are what the guard checks a reply against, so an answer's
 * numbers pass like any other fact the shop wrote.
 */
import { z } from "zod";
import type { KnowledgeEntry, SavedAnswer } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";

/** More than a brand will ever answer by hand. */
const MAX_SAVED_ANSWERS = 500;

/**
 * A card's category: its own column. The description's "الفئة:" line is read only for a card whose
 * lines are still in its description (scripts/product-facts-backfill.ts has not moved it yet).
 */
export function productCategory(product: { category?: string | null; description?: string | null }): string | null {
  const own = product.category?.trim();
  if (own) return own;
  return /(?:^|\n)[ \t]*الفئة[ \t]*:[ \t]*([^\n]+)/.exec(product.description ?? "")?.[1].trim() || null;
}

/** Two ways of writing one category are one category. */
export function categoryKey(category: string | null | undefined): string {
  return (category ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

type Kept = Pick<SavedAnswer, "category" | "productId" | "question" | "answer">;

/** The saved answers that belong on this product's card: its own, and its category's. */
export function answersFor(saved: Kept[], product: { id: string; category?: string | null; description?: string | null }) {
  const category = categoryKey(productCategory(product));
  return saved
    .filter((row) => (row.productId ? row.productId === product.id : Boolean(row.category) && categoryKey(row.category) === category))
    .map(({ question, answer }) => ({ question, answer }));
}

/** The answers about the shop itself, as questions of the knowledge base. */
export function brandAnswers(saved: Kept[]): Pick<KnowledgeEntry, "kind" | "title" | "content" | "price" | "isActive">[] {
  return saved
    .filter((row) => !row.productId && !row.category)
    .map((row) => ({ kind: "FAQ" as const, title: row.question, content: row.answer, price: null, isActive: true }));
}

export function activeSavedAnswers(workspaceId: string): Promise<SavedAnswer[]> {
  return prisma.savedAnswer.findMany({
    where: { workspaceId, isActive: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_SAVED_ANSWERS,
  });
}

// ─── The dashboard's list ───────────────────────────────────────────────────

export const savedAnswerPatchSchema = z
  .object({
    question: z.string().trim().min(1, "Write the question.").max(300),
    answer: z.string().trim().min(1, "Write the answer.").max(1000),
    isActive: z.boolean(),
  })
  .partial();

/** The open questions and the saved answers, with the product's name where there is one. */
export async function listQuestionsAndAnswers(workspaceId: string) {
  const [open, saved] = await Promise.all([
    prisma.ownerQuestion.findMany({
      where: { workspaceId, status: "OPEN" },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, question: true, productName: true, colour: true, category: true, remindedAt: true, createdAt: true, _count: { select: { waiters: true } } },
    }),
    prisma.savedAnswer.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: MAX_SAVED_ANSWERS }),
  ]);
  const productIds = [...new Set(saved.flatMap((row) => (row.productId ? [row.productId] : [])))];
  const names = new Map(
    productIds.length
      ? (await prisma.product.findMany({ where: { workspaceId, id: { in: productIds } }, select: { id: true, name: true } })).map(
          (product) => [product.id, product.name] as const
        )
      : []
  );
  return {
    open: open.map(({ _count, ...question }) => ({ ...question, waiting: _count.waiters })),
    saved: saved.map((row) => ({
      id: row.id,
      question: row.question,
      answer: row.answer,
      isActive: row.isActive,
      category: row.productId ? null : row.category,
      productName: row.productId ? (names.get(row.productId) ?? null) : null,
      scope: row.productId ? ("product" as const) : row.category ? ("category" as const) : ("brand" as const),
      createdAt: row.createdAt,
    })),
  };
}

/** Only within the brand: another brand's answer is simply not found. */
export async function updateSavedAnswer(workspaceId: string, id: string, patch: z.infer<typeof savedAnswerPatchSchema>): Promise<boolean> {
  return (await prisma.savedAnswer.updateMany({ where: { id, workspaceId }, data: patch })).count === 1;
}

export async function deleteSavedAnswer(workspaceId: string, id: string): Promise<boolean> {
  return (await prisma.savedAnswer.deleteMany({ where: { id, workspaceId } })).count === 1;
}
