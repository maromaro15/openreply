/**
 * What the review screen shows of the drafts sent through the catalog link,
 * and "approve all". Every query is scoped to the brand and to drafts of the
 * link: nothing here can read or approve another brand's product, or a card
 * that is already live.
 */
import { cleanAttributeValues, listAttributes, type AttributeValue } from "@/lib/catalog/attributes";
import { approveDraft, readDraftNote, type DraftError } from "@/lib/catalog/drafts";
import { cardDescription } from "@/lib/catalog/facts";
import { publicImagePath } from "@/lib/catalog/images";
import { prisma } from "@/lib/db/client";
import { productsOfCards } from "./shared";
import { MAX_PENDING_DRAFTS } from "./submit";

export type ReviewDraft = {
  id: string;
  name: string;
  code: string | null;
  price: string | null;
  available: boolean;
  landingUrl: string | null;
  /** The facts and the shop owner's text: what the bot will read once approved. */
  description: string | null;
  howToUse: string | null;
  strengths: string[];
  comparisons: string | null;
  suitableFor: string | null;
  objections: { question: string; answer: string }[];
  /** The brand's template attributes this card has a value for. */
  attributes: { key: string; label: string; value: AttributeValue }[];
  /** The reviewer's note (never read by the bot) and the code the draft could not take. */
  sourceNote: { sentence: string | null; clash: { code: string; holder: string } | null };
  /** Public URL paths. `variantId` is set on a colour's own photos. */
  images: { id: string; url: string; variantId: string | null }[];
  mainImageUrl: string | null;
  variants: { id: string; code: string; name: string | null; hex: string | null; imageUrl: string | null; photos: string[] }[];
  /** A changed version of a card that is already approved. */
  isRevision: boolean;
  approved: { id: string; name: string; code: string | null } | null;
  createdAt: string;
};

/** Newest first. At most MAX_PENDING_DRAFTS: a brand cannot hold more of them. */
export async function listReviewDrafts(workspaceId: string): Promise<ReviewDraft[]> {
  const [template, rows] = await Promise.all([
    listAttributes(workspaceId),
    prisma.product.findMany({
      where: { workspaceId, status: "DRAFT", source: "CATALOG_LINK" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MAX_PENDING_DRAFTS,
      include: {
        // Never the bytes.
        images: {
          where: { workspaceId },
          select: { id: true, publicId: true, variantId: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
        mainImage: { select: { publicId: true } },
        variants: {
          where: { workspaceId },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          include: { image: { select: { publicId: true } } },
        },
      },
    }),
  ]);

  const refs = rows.flatMap((row) => (row.sourceRef ? [row.sourceRef] : []));
  const approvedRows = refs.length
    ? await prisma.product.findMany({
        where: { workspaceId, status: { not: "DRAFT" }, sourceRef: { in: refs } },
        orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
        select: { id: true, name: true, code: true, sourceRef: true },
      })
    : [];
  const approvedByRef = new Map<string, { id: string; name: string; code: string | null }>();
  for (const row of approvedRows) {
    if (row.sourceRef && !approvedByRef.has(row.sourceRef)) {
      approvedByRef.set(row.sourceRef, { id: row.id, name: row.name, code: row.code });
    }
  }

  // A change to a product the link did not make: the card of the shared list says which product.
  const orphans = refs.filter((ref) => !approvedByRef.has(ref));
  const edited = await productsOfCards(workspaceId, orphans.map((ref) => ref.slice(ref.lastIndexOf(":") + 1)));
  if (edited.size) {
    const products = await prisma.product.findMany({
      where: { workspaceId, status: { not: "DRAFT" }, id: { in: [...edited.values()] } },
      select: { id: true, name: true, code: true },
    });
    for (const ref of orphans) {
      const product = products.find((row) => row.id === edited.get(ref.slice(ref.lastIndexOf(":") + 1)));
      if (product) approvedByRef.set(ref, product);
    }
  }

  const labels = new Map(template.map((attribute) => [attribute.key, attribute.label]));
  return rows.map((row) => {
    const note = readDraftNote(row.sourceNote);
    const approved = row.sourceRef ? (approvedByRef.get(row.sourceRef) ?? null) : null;
    const urlOf = new Map(row.images.map((image) => [image.id, publicImagePath(image.publicId)]));
    return {
      id: row.id,
      name: row.name,
      code: row.code,
      price: row.price,
      available: row.available,
      landingUrl: row.landingUrl,
      description: cardDescription({ ...row, colours: row.variants }, { wholesale: true }),
      howToUse: row.howToUse,
      strengths: row.strengths,
      comparisons: row.comparisons,
      suitableFor: row.suitableFor,
      objections: readObjections(row.objections),
      attributes: Object.entries(cleanAttributeValues(template, row.attributes).values).map(([key, value]) => ({
        key,
        label: labels.get(key) ?? key,
        value,
      })),
      sourceNote: { sentence: note.sentence, clash: note.clash },
      images: row.images.map((image) => ({
        id: image.id,
        url: publicImagePath(image.publicId),
        variantId: image.variantId,
      })),
      mainImageUrl: row.mainImage
        ? publicImagePath(row.mainImage.publicId)
        : (row.images[0] ? publicImagePath(row.images[0].publicId) : null),
      variants: row.variants.map((variant) => ({
        id: variant.id,
        code: variant.code,
        name: variant.name,
        hex: variant.hex,
        imageUrl: variant.image ? publicImagePath(variant.image.publicId) : null,
        photos: row.images.filter((image) => image.variantId === variant.id).map((image) => urlOf.get(image.id)!),
      })),
      isRevision: approved !== null,
      approved,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

function readObjections(value: unknown): { question: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const { question, answer } = item as Record<string, unknown>;
    return typeof question === "string" && typeof answer === "string" ? [{ question, answer }] : [];
  });
}

export const APPROVE_ALL_MAX = 500;

export type ApproveAllResult = {
  approved: number;
  skipped: { id: string; name: string; reason: DraftError }[];
};

/**
 * Approves the given ids that are drafts of the catalog link in this brand;
 * any other id (another brand's, a live card, a draft from a post) is skipped
 * silently, as if it were not there. A draft saved without its code because
 * another card holds it is skipped too ("code_clash"): approving it would
 * publish a second card for a product the brand already has, and that one is
 * for a person to merge.
 */
export async function approveAllDrafts(workspaceId: string, ids: string[]): Promise<ApproveAllResult> {
  const unique = [...new Set(ids)].slice(0, APPROVE_ALL_MAX);
  const result: ApproveAllResult = { approved: 0, skipped: [] };
  if (unique.length === 0) return result;
  const drafts = await prisma.product.findMany({
    where: { id: { in: unique }, workspaceId, status: "DRAFT", source: "CATALOG_LINK" },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, sourceNote: true },
  });
  for (const draft of drafts) {
    if (readDraftNote(draft.sourceNote).clash) {
      result.skipped.push({ id: draft.id, name: draft.name, reason: "code_clash" });
      continue;
    }
    const outcome = await approveDraft(workspaceId, draft.id);
    if (outcome.ok) result.approved += 1;
    else result.skipped.push({ id: draft.id, name: draft.name, reason: outcome.error });
  }
  return result;
}
