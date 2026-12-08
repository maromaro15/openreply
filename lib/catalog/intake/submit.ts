/**
 * Saving what a shop owner sent through the brand's catalog link, as drafts.
 *
 * Each product has a stable key (`sourceRef`, from the phone's own id), so
 * sending it again finds the same card:
 *  - a draft with that key waits: it is replaced with this version;
 *  - only cards that were approved have it: they are never touched. If the
 *    send is the same card, nothing is written; if it changed, a second
 *    draft (a "revision") waits next to it, for a person to merge or approve;
 *  - nobody has it: a new draft.
 * A draft is never ACTIVE here: only a person approves it, so the bot never
 * reads what the link received until then.
 *
 * Cards are written with createProduct / updateProduct, so validation, the
 * brand's scoping and the unique codes stay in one place. What those do not
 * know (a colour's hex, which photo belongs to which colour, the full
 * reviewer note) is written right after, in one transaction of its own.
 * shortcut: the two writes are not one transaction; a failure in the second
 * leaves a draft that the next send of the same product completes.
 */
import { z } from "zod";
import type { Prisma } from "@/app/generated/prisma/client";
import { codeKeyOf, normalizeCode } from "@/lib/catalog/codes";
import { draftNote, readDraftNote } from "@/lib/catalog/drafts";
import { cardDescription, FACT_COLUMNS } from "@/lib/catalog/facts";
import { MAX_IMAGES_PER_WORKSPACE, newPublicId } from "@/lib/catalog/images";
import { createProduct, productInputSchema, updateProduct, type ProductInput } from "@/lib/catalog/products";
import { prisma } from "@/lib/db/client";
import { mapIntakeProduct, type MappedProduct } from "./map";
import { productsOfCards } from "./shared";
import {
  INTAKE_LIMITS,
  intakeProductSchema,
  intakeSubmitSchema,
  type IntakeProduct,
  type IntakeResultStatus,
  type IntakeSubmit,
  type IntakeSubmitResponse,
} from "./schema";

/** Drafts from the link a brand can have waiting at once. */
export const MAX_PENDING_DRAFTS = 500;

export type SubmitLink = { linkId: string; workspaceId: string; codePrefix: string };

export type SubmitOutcome =
  | {
      ok: true;
      response: IntakeSubmitResponse;
      /** Products that now wait for review because of this send (created + updated + revision). */
      changed: number;
    }
  | { ok: false; error: "missing_images"; missing: string[] }
  | { ok: false; error: "brand_full" };

export const sourceRefOf = (linkId: string, clientId: string) => `catalog:${linkId}:${clientId}`;

/** The photos a product really uses: its own, each colour's, and each colour's swatch. */
export function usedPhotoIds(product: IntakeProduct): string[] {
  const ids = [...product.photos];
  for (const colour of product.colours) {
    ids.push(...colour.photos);
    if (colour.swatch) ids.push(colour.swatch);
  }
  return [...new Set(ids)];
}

type ImageRow = { id: string; publicId: string; productId: string | null; sha256: string };

class ImageGone extends Error {}

/** The brand's next free "<prefix>-NN": no product and no colour holds that code. Never reuses a lower number. */
export async function nextFreeCode(workspaceId: string, prefix: string): Promise<string> {
  const prefixKey = normalizeCode(prefix);
  const where = { workspaceId, codeKey: { startsWith: prefixKey } };
  const [products, variants] = await Promise.all([
    prisma.product.findMany({ where, select: { codeKey: true } }),
    prisma.productVariant.findMany({ where, select: { codeKey: true } }),
  ]);
  const taken = new Set<number>();
  for (const { codeKey } of [...products, ...variants]) {
    const rest = codeKey?.slice(prefixKey.length) ?? "";
    if (/^\d{1,9}$/.test(rest)) taken.add(Number(rest));
  }
  let next = 1;
  while (taken.has(next)) next += 1;
  return `${prefix}-${String(next).padStart(2, "0")}`;
}

/** The list gives way, never the rest of the reviewer's note. */
const MAX_SHARED_LINE = 400;

/**
 * The colour codes of a card that another product of the brand also holds, as
 * one line of the reviewer's note; null when there is none. A buyer who writes
 * such a code could mean either product, so the reviewer reads it before
 * approving. Never said to the phone: it would tell what the brand's catalog holds.
 */
async function sharedColourLine(workspaceId: string, codes: string[], ownIds: string[]): Promise<string | null> {
  const keys = [...new Set(codes.map((code) => normalizeCode(code)).filter(Boolean))];
  if (keys.length === 0) return null;
  const rows = await prisma.productVariant.findMany({
    where: { workspaceId, codeKey: { in: keys }, product: { workspaceId, status: { not: "ARCHIVED" }, id: { notIn: ownIds } } },
    orderBy: [{ codeKey: "asc" }, { product: { name: "asc" } }],
    take: 20,
    select: { code: true, product: { select: { name: true } } },
  });
  if (rows.length === 0) return null;
  const items = rows.map((row) => `${row.code} («${row.product.name.replace(/\s+/g, " ").trim()}»)`);
  const line = `نفس كود اللون في منتوج آخر: ${items.join("، ")}`;
  return line.length > MAX_SHARED_LINE ? `${line.slice(0, MAX_SHARED_LINE - 1)}…` : line;
}

type CodeDecision = { code: string | null; clash: { code: string; holder: string } | null };

/**
 * The code the draft is saved with. A code someone else holds is not taken:
 * the draft is saved without one and the clash is noted, so the review screen
 * offers the merge. No code at all gets the next free one of the brand.
 */
async function decideCode(input: {
  workspaceId: string;
  codePrefix: string;
  typed: string | null;
  draft: { id: string; code: string | null; sourceNote: string | null } | null;
  /** The code of the approved card this is a revision of. */
  approvedCode: string | null;
}): Promise<CodeDecision> {
  const { workspaceId, draft } = input;
  const candidate =
    input.typed ?? draft?.code ?? readDraftNote(draft?.sourceNote).clash?.code ?? input.approvedCode ?? null;
  const key = codeKeyOf(candidate);
  if (!candidate || !key) return { code: await nextFreeCode(workspaceId, input.codePrefix), clash: null };
  const holder = await prisma.product.findFirst({
    where: {
      workspaceId,
      ...(draft ? { id: { not: draft.id } } : {}),
      OR: [{ codeKey: key }, { variants: { some: { workspaceId, codeKey: key } } }],
    },
    select: { name: true },
  });
  return holder ? { code: null, clash: { code: candidate, holder: holder.name } } : { code: candidate, clash: null };
}

/** The card's own fields, as a plain comparable value. */
function comparable(card: {
  name: string;
  price: string | null;
  available: boolean;
  landingUrl: string | null;
  description: string | null;
  howToUse: string | null;
  strengths: string[];
  comparisons: string | null;
  suitableFor: string | null;
  objections: { question: string; answer: string }[];
  variants: { code: string; name: string | null; hex: string | null }[];
  photos: string[];
}): string {
  return JSON.stringify({
    ...card,
    variants: card.variants
      .map((variant) => ({ code: normalizeCode(variant.code), name: variant.name ?? null, hex: variant.hex?.toLowerCase() ?? null }))
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
    photos: [...new Set(card.photos)].sort(),
  });
}

function asObjections(value: Prisma.JsonValue): { question: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const { question, answer } = item;
    return typeof question === "string" && typeof answer === "string" ? [{ question, answer }] : [];
  });
}

/** Whether a card that is already approved (or archived) is, field for field and photo for photo, what this send holds. */
async function sameAsApproved(
  workspaceId: string,
  approvedIds: string[],
  mapped: MappedProduct,
  photoHashes: string[]
): Promise<boolean> {
  const sent = comparable({
    name: mapped.name,
    price: mapped.price,
    available: mapped.available,
    landingUrl: mapped.landingUrl,
    // The card as it reads, facts and free text: the same on a card whose lines are still in its description.
    description: cardDescription({ ...mapped.facts, ...mapped }, { wholesale: true }),
    howToUse: mapped.howToUse,
    strengths: mapped.strengths,
    comparisons: mapped.comparisons,
    suitableFor: mapped.suitableFor,
    objections: mapped.objections,
    variants: mapped.colours,
    photos: photoHashes,
  });
  const rows = await prisma.product.findMany({
    where: { workspaceId, id: { in: approvedIds } },
    select: {
      name: true,
      codeKey: true,
      price: true,
      available: true,
      landingUrl: true,
      description: true,
      ...FACT_COLUMNS,
      category: true,
      howToUse: true,
      strengths: true,
      comparisons: true,
      suitableFor: true,
      objections: true,
      variants: { where: { workspaceId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { code: true, name: true, hex: true } },
      images: { where: { workspaceId }, select: { sha256: true } },
    },
  });
  return rows.some((row) => {
    const codeSame = !mapped.code || codeKeyOf(mapped.code) === row.codeKey;
    return (
      codeSame &&
      comparable({
        name: row.name,
        price: row.price,
        available: row.available,
        landingUrl: row.landingUrl,
        description: cardDescription({ ...row, colours: row.variants }, { wholesale: true }),
        howToUse: row.howToUse,
        strengths: row.strengths,
        comparisons: row.comparisons,
        suitableFor: row.suitableFor,
        objections: asObjections(row.objections),
        variants: row.variants,
        photos: row.images.map((image) => image.sha256),
      }) === sent
    );
  });
}

/** A new unattached row with the bytes of `id` (a brand's own row), or throws. */
export async function copyImageRow(workspaceId: string, id: string): Promise<string> {
  if ((await prisma.productImage.count({ where: { workspaceId } })) >= MAX_IMAGES_PER_WORKSPACE) {
    throw new Error("The brand holds as many images as it can.");
  }
  const source = await prisma.productImage.findFirst({
    where: { id, workspaceId },
    select: { data: true, mimeType: true, size: true, sha256: true, fileName: true, isSwatch: true },
  });
  if (!source) throw new ImageGone(id);
  const copy = await prisma.productImage.create({
    data: { workspaceId, productId: null, publicId: newPublicId(), ...source },
    select: { id: true },
  });
  return copy.id;
}

/**
 * Of these products, the ones this link made (any status) and the ones a card
 * of the shared list edits. Their photos are the link's to use: another
 * product of the link may be given a copy of them. A photo on anything else
 * is not.
 */
async function linkOwned(workspaceId: string, linkId: string, productIds: (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(productIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Set();
  const [rows, cards] = await Promise.all([
    prisma.product.findMany({
      where: { workspaceId, id: { in: ids }, sourceRef: { startsWith: `catalog:${linkId}:` } },
      select: { id: true },
    }),
    prisma.catalogCard.findMany({ where: { workspaceId, productId: { in: ids } }, select: { productId: true } }),
  ]);
  return new Set([...rows.map((row) => row.id), ...cards.map((card) => card.productId as string)]);
}

/**
 * Photo ids of this send as image rows the draft may hold. An orphan or the
 * draft's own photo is used as it is. A photo that sits on another card of
 * this link (the approved one of a revision, or another product of the same
 * send that uses the same picture) cannot be on two cards, so the draft gets
 * its own copy of the bytes (or the copy it already has: same sha256).
 */
async function usableImages(
  workspaceId: string,
  linkId: string,
  draftId: string | null,
  publicIds: string[]
): Promise<Map<string, string>> {
  const rows: ImageRow[] = await prisma.productImage.findMany({
    where: { workspaceId, publicId: { in: publicIds } },
    select: { id: true, publicId: true, productId: true, sha256: true },
  });
  const byPublicId = new Map(rows.map((row) => [row.publicId, row]));
  const siblingIds = await linkOwned(workspaceId, linkId, rows.map((row) => row.productId));
  const own = draftId
    ? await prisma.productImage.findMany({ where: { workspaceId, productId: draftId }, select: { id: true, sha256: true } })
    : [];
  const copies = new Map<string, string>();
  const usable = new Map<string, string>();
  for (const publicId of publicIds) {
    const row = byPublicId.get(publicId);
    // Gone, or not this brand's, or on a card this link did not make.
    if (!row || (row.productId !== null && row.productId !== draftId && !siblingIds.has(row.productId))) {
      throw new ImageGone(publicId);
    }
    if (row.productId === null || row.productId === draftId) {
      usable.set(publicId, row.id);
      continue;
    }
    const known = own.find((image) => image.sha256 === row.sha256)?.id ?? copies.get(row.sha256);
    if (known) {
      usable.set(publicId, known);
      continue;
    }
    const copyId = await copyImageRow(workspaceId, row.id);
    copies.set(row.sha256, copyId);
    usable.set(publicId, copyId);
  }
  return usable;
}

type Environment = { link: SubmitLink };

/**
 * The image rows of each colour: its photos, else its swatch (the bot's
 * picture until the colour gets a photo, marked in `swatchRowsOf`). A row carries
 * one variantId and sits once in the product's photo strip, so a picture that
 * is already a product photo, or another colour's, gives the colour a row of
 * its own (same bytes). `held`: the product's rows before this save; a copy it
 * already has is found again by its hash, so sending the same card twice makes
 * no new row.
 */
export async function colourImageRows(
  workspaceId: string,
  product: IntakeProduct,
  imageOf: (publicId: string) => string | null,
  held: { id: string; sha256: string }[]
): Promise<string[][]> {
  const taken = new Set(product.photos.map((id) => imageOf(id)!));
  const used = [...new Set(usedPhotoIds(product).map((id) => imageOf(id)!))];
  const shaOf = new Map(
    (await prisma.productImage.findMany({ where: { workspaceId, id: { in: used } }, select: { id: true, sha256: true } })).map((row) => [
      row.id,
      row.sha256,
    ])
  );
  const colourRows: string[][] = [];
  for (const colour of product.colours) {
    const rows: string[] = [];
    for (const publicId of colour.photos.length ? colour.photos : colour.swatch ? [colour.swatch] : []) {
      const base = imageOf(publicId)!;
      const row = taken.has(base)
        ? (held.find((image) => image.sha256 === shaOf.get(base) && !taken.has(image.id))?.id ?? (await copyImageRow(workspaceId, base)))
        : base;
      taken.add(row);
      rows.push(row);
    }
    colourRows.push(rows);
  }
  return colourRows;
}

/**
 * Each colour's swatch row, or null: kept apart from the photos (never a media
 * file). A colour with no photo has it as its only row; a swatch that is also
 * a photo is a photo.
 */
export function swatchRowsOf(product: IntakeProduct, imageOf: (publicId: string) => string | null, colourRows: string[][]): (string | null)[] {
  const photos = new Set([...product.photos.map(imageOf), ...colourRows.filter((_, index) => product.colours[index].photos.length).flat()]);
  return product.colours.map((colour, index) => {
    if (!colour.photos.length) return colourRows[index][0] ?? null;
    const row = colour.swatch ? imageOf(colour.swatch) : null;
    return row && !photos.has(row) ? row : null;
  });
}

/**
 * After the card is written: its pictures become its own, each colour gets its
 * rows and its hex, and the pictures taken out of the card go. `onlyDraft`:
 * nothing happens once a person approved the card. `shown`: the rows the form
 * could show; a picture it could not show (over its limit) is never deleted.
 */
export async function placeImages(input: {
  workspaceId: string;
  productId: string;
  photoRows: string[];
  colours: MappedProduct["colours"];
  colourRows: string[][];
  /** Each colour's swatch row, or null. */
  swatchRows?: (string | null)[];
  onlyDraft?: boolean;
  shown?: string[];
}): Promise<void> {
  const { workspaceId, productId, colourRows } = input;
  const swatchRows = input.swatchRows ?? [];
  const keep = [...new Set([...input.photoRows, ...colourRows.flat(), ...swatchRows.filter((id): id is string => !!id)])];
  const known = input.shown ? { id: { in: [...new Set([...input.shown, ...keep])] } } : {};
  await prisma.$transaction(
    async (tx) => {
      // Approved in the meantime: its photos and colours are a person's now.
      if (input.onlyDraft && (await tx.product.count({ where: { id: productId, workspaceId, status: "DRAFT" } })) !== 1) return;
      await tx.productImage.updateMany({ where: { workspaceId, id: { in: keep }, productId: null }, data: { productId } });
      const held = await tx.productImage.count({ where: { workspaceId, productId, id: { in: keep } } });
      if (held !== keep.length) throw new ImageGone("taken");
      // Photos the owner took out of the card go (a media file's copy is the media section's).
      await tx.productImage.deleteMany({ where: { workspaceId, productId, ...known, media: { is: null }, NOT: { id: { in: keep } } } });
      await tx.productImage.updateMany({ where: { workspaceId, productId, ...known, media: { is: null } }, data: { variantId: null, isSwatch: false } });
      const colours = await tx.productVariant.findMany({ where: { workspaceId, productId }, select: { id: true, codeKey: true } });
      for (const [index, colour] of input.colours.entries()) {
        const own = colours.find((row) => row.codeKey === normalizeCode(colour.code));
        if (!own) continue;
        await tx.productVariant.updateMany({ where: { id: own.id, productId, workspaceId }, data: { hex: colour.hex } });
        if (colourRows[index].length) {
          await tx.productImage.updateMany({
            where: { workspaceId, productId, id: { in: colourRows[index] } },
            data: { variantId: own.id },
          });
        }
        const swatch = swatchRows[index];
        if (swatch) await tx.productImage.updateMany({ where: { workspaceId, productId, id: swatch }, data: { variantId: own.id, isSwatch: true } });
      }
    },
    { maxWait: 5_000, timeout: 20_000 }
  );
}

async function processProduct(
  env: Environment,
  product: IntakeProduct,
  retried = false
): Promise<{ status: IntakeResultStatus; code: string | null }> {
  const { workspaceId, linkId, codePrefix } = env.link;
  const ref = sourceRefOf(linkId, product.clientId);
  // A card opened from a product the link did not make: that product is the approved one this send is a change to.
  const edited = (await productsOfCards(workspaceId, [product.clientId])).get(product.clientId);
  const siblings = await prisma.product.findMany({
    where: { workspaceId, OR: [{ sourceRef: ref }, ...(edited ? [{ id: edited, status: { not: "DRAFT" as const } }] : [])] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, status: true, code: true, sourceNote: true },
  });
  const draft = siblings.find((row) => row.status === "DRAFT") ?? null;
  const approved = siblings.filter((row) => row.status !== "DRAFT");
  const revision = !draft && approved.length > 0;
  const mapped = mapIntakeProduct(product, { revision });

  const publicIds = usedPhotoIds(product);
  // Before anything is copied: an unchanged card writes nothing, not even a photo.
  if (revision) {
    const hashes = await prisma.productImage.findMany({
      where: { workspaceId, publicId: { in: publicIds } },
      select: { sha256: true },
    });
    if (await sameAsApproved(workspaceId, approved.map((row) => row.id), mapped, hashes.map((row) => row.sha256))) {
      return { status: "unchanged", code: approved[0]?.code ?? null };
    }
  }
  const usable = await usableImages(workspaceId, linkId, draft?.id ?? null, publicIds);

  const existing = draft
    ? await prisma.product.findFirst({
        where: { id: draft.id, workspaceId },
        select: { attributes: true, related: { where: { workspaceId }, select: { relatedId: true, note: true } } },
      })
    : null;

  const imageOf = (publicId: string) => usable.get(publicId) ?? null;

  const held = draft
    ? await prisma.productImage.findMany({ where: { workspaceId, productId: draft.id }, select: { id: true, sha256: true } })
    : [];
  const colourRows = await colourImageRows(workspaceId, product, imageOf, held);
  const variants = mapped.colours.map((colour, index) => ({
    code: colour.code,
    name: colour.name,
    available: true,
    price: null,
    imageId: colourRows[index][0] ?? null,
  }));

  const sharedLine = await sharedColourLine(
    workspaceId,
    mapped.colours.map((colour) => colour.code),
    siblings.map((row) => row.id)
  );
  const noteSentence = sharedLine ? `${mapped.noteSentence}\n${sharedLine}` : mapped.noteSentence;

  let decision: CodeDecision = { code: null, clash: null };
  let saved: Awaited<ReturnType<typeof createProduct>> | null = null;
  // A code taken between the check and the write is decided again, a few times.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    decision = await decideCode({
      workspaceId,
      codePrefix,
      typed: mapped.code,
      draft,
      approvedCode: revision ? (approved[0]?.code ?? null) : null,
    });
    const input: ProductInput = productInputSchema.parse({
      name: mapped.name,
      code: decision.code,
      price: mapped.price,
      available: mapped.available,
      status: "DRAFT",
      landingUrl: mapped.landingUrl,
      description: mapped.description,
      facts: mapped.facts,
      howToUse: mapped.howToUse,
      // What a person added to the draft in review stays; the form only owns what it sent.
      attributes: (existing?.attributes ?? {}) as Record<string, unknown>,
      strengths: mapped.strengths,
      comparisons: mapped.comparisons,
      suitableFor: mapped.suitableFor,
      category: mapped.category,
      objections: mapped.objections,
      variants,
      related: existing?.related.map((relation) => ({ productId: relation.relatedId, note: relation.note })) ?? [],
      mainImageId: imageOf(product.photos[0]),
    });
    // The note, with the code-clash line, goes in this first write: a draft that lost its
    // code to a clash can never exist without saying so (approve-all skips it by that line).
    const sourceNote = draftNote(noteSentence, decision.clash);
    saved = draft
      ? await updateProduct(workspaceId, draft.id, input, { onlyStatus: "DRAFT", sourceNote })
      : await createProduct(workspaceId, input, { source: "CATALOG_LINK", sourceRef: ref, sourceNote });
    if (saved.ok || saved.error !== "duplicate_code") break;
  }
  // Approved since it was read: this is now a card that was approved, so the revision path decides.
  if (draft && saved && !saved.ok && saved.error === "not_found" && !retried) return processProduct(env, product, true);
  if (!saved?.ok) throw new Error(saved ? `The card was refused: ${saved.error}` : "The card was not saved.");

  await placeImages({
    workspaceId,
    productId: saved.product.id,
    photoRows: product.photos.map((id) => imageOf(id)!),
    colours: mapped.colours,
    colourRows,
    swatchRows: swatchRowsOf(product, imageOf, colourRows),
    onlyDraft: true,
  });

  return { status: draft ? "updated" : revision ? "revision" : "created", code: saved.product.code ?? decision.clash?.code ?? null };
}

/**
 * Photo ids of the send that this brand does not hold for these products:
 * gone (deleted, pruned), another brand's, or on a card this link did not
 * make. A photo on another card of the link is fine: it gets a copy.
 */
async function missingPhotos(link: SubmitLink, products: IntakeProduct[], refs: Map<string, Set<string>>) {
  const publicIds = [...new Set(products.flatMap(usedPhotoIds))];
  const rows = await prisma.productImage.findMany({
    where: { workspaceId: link.workspaceId, publicId: { in: publicIds } },
    select: { publicId: true, productId: true },
  });
  const byPublicId = new Map(rows.map((row) => [row.publicId, row.productId]));
  const ours = await linkOwned(link.workspaceId, link.linkId, rows.map((row) => row.productId));
  const missing = new Set<string>();
  for (const product of products) {
    const allowed = refs.get(sourceRefOf(link.linkId, product.clientId)) ?? new Set<string>();
    for (const publicId of usedPhotoIds(product)) {
      const owner = byPublicId.get(publicId);
      if (owner === undefined || (owner !== null && !allowed.has(owner) && !ours.has(owner))) missing.add(publicId);
    }
  }
  return [...missing];
}

/** Saves a send. See the file's comment; `submit` is already parsed by `intakeSubmitSchema`. */
export async function submitCatalog(link: SubmitLink, submit: IntakeSubmit): Promise<SubmitOutcome> {
  const { workspaceId, linkId } = link;
  const refs = [...new Set(submit.products.map((product) => sourceRefOf(linkId, product.clientId)))];
  const existing = await prisma.product.findMany({
    where: { workspaceId, sourceRef: { in: refs } },
    select: { id: true, status: true, sourceRef: true },
  });
  const idsByRef = new Map<string, Set<string>>();
  const withDraft = new Set<string>();
  for (const row of existing) {
    if (!row.sourceRef) continue;
    if (!idsByRef.has(row.sourceRef)) idsByRef.set(row.sourceRef, new Set());
    idsByRef.get(row.sourceRef)!.add(row.id);
    if (row.status === "DRAFT") withDraft.add(row.sourceRef);
  }

  const missing = await missingPhotos(link, submit.products, idsByRef);
  if (missing.length) return { ok: false, error: "missing_images", missing };

  const waiting = await prisma.product.count({ where: { workspaceId, status: "DRAFT", source: "CATALOG_LINK" } });
  // An upper bound: a product already approved and unchanged adds none.
  if (waiting + refs.filter((ref) => !withDraft.has(ref)).length > MAX_PENDING_DRAFTS) {
    return { ok: false, error: "brand_full" };
  }

  const env: Environment = { link };

  const results: IntakeSubmitResponse["results"] = [];
  let changed = 0;
  for (const product of submit.products) {
    try {
      const outcome = await processProduct(env, product);
      if (outcome.status !== "unchanged" && outcome.status !== "failed") changed += 1;
      results.push({ clientId: product.clientId, ...outcome });
    } catch (error) {
      console.error("[catalog-link] a product was not saved:", error instanceof Error ? error.message : error);
      results.push({ clientId: product.clientId, status: "failed", code: null });
    }
  }

  await prisma.catalogLink.updateMany({ where: { id: linkId, workspaceId }, data: { lastUsedAt: new Date() } });
  return { ok: true, response: { ok: true, results }, changed };
}

const envelopeSchema = intakeSubmitSchema.extend({
  products: z.array(z.unknown()).min(1).max(INTAKE_LIMITS.productsPerSend),
});

const CLIENT_ID = /^[a-z0-9]{6,16}$/;

/**
 * A whole send as the route receives it: the envelope must be right (`null`
 * when it is not, with the issues), but each product is judged on its own, so
 * one bad field costs that product only. A product that is not valid comes back
 * `failed` with the reasons, the others are saved.
 */
export async function submitCatalogChecked(
  link: SubmitLink,
  body: unknown
): Promise<SubmitOutcome | { ok: false; error: "invalid"; issues: { path: string; message: string }[] }> {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) {
    return {
      ok: false,
      error: "invalid",
      issues: envelope.error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    };
  }
  const { products, ...head } = envelope.data;
  const slots: IntakeSubmitResponse["results"] = new Array(products.length);
  const valid: { index: number; product: IntakeProduct }[] = [];
  products.forEach((raw, index) => {
    const parsed = intakeProductSchema.safeParse(raw);
    if (parsed.success) return valid.push({ index, product: parsed.data });
    const id = (raw as { clientId?: unknown } | null)?.clientId;
    slots[index] = {
      clientId: typeof id === "string" && CLIENT_ID.test(id) ? id : "",
      status: "failed",
      code: null,
      issues: parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    };
  });
  if (valid.length === 0) return { ok: true, response: { ok: true, results: slots }, changed: 0 };

  const outcome = await submitCatalog(link, { ...head, products: valid.map((item) => item.product) });
  if (!outcome.ok) return outcome;
  outcome.response.results.forEach((result, i) => {
    slots[valid[i].index] = result;
  });
  return { ...outcome, response: { ok: true, results: slots } };
}
