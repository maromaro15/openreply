/**
 * The media section of a product (docs/plan-shop-page.md, phase 1): photos and
 * videos in their original quality, each tied to a colour, plus links to videos
 * on the internet.
 *
 * The bytes live on the server's disk under MEDIA_DIR, in a folder per shop and
 * per product, named by the system: "<colour code>-<kind>-<nn>.<ext>". Only the
 * list is in the database. Every name shown or downloaded is built again from
 * the product's current code and colours, so a code changed later never shows
 * a stale name, even before the files on disk are renamed (phase 4).
 *
 * Nothing here is public: original photos keep their EXIF (a customer's house
 * may carry its GPS position), so they are read through the dashboard only.
 */
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, open, readFile, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { prisma } from "@/lib/db/client";
import { readIntEnv } from "@/lib/facebook/env";
import { cleanFileName, storeProductImage } from "./images";
import { fileSafe, zipEnd, zipEntry } from "./intake/client/photo-files";

export const MEDIA_KINDS = ["PHOTO", "INSTALLED", "INSTALL_VIDEO", "DEMO_VIDEO", "LINK"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export type FileKind = Exclude<MediaKind, "LINK">;

/** The kind's word in a file name: "8801-مركب-01.jpg". */
export const KIND_WORD: Record<FileKind, string> = {
  PHOTO: "صورة",
  INSTALLED: "مركب",
  INSTALL_VIDEO: "تركيب",
  DEMO_VIDEO: "عرض",
};

export const isFileKind = (value: unknown): value is FileKind => typeof value === "string" && value in KIND_WORD;

export const MAX_LINKS_PER_PRODUCT = 50;

export function mediaDir(): string {
  return path.resolve(process.env.MEDIA_DIR?.trim() || path.join(process.cwd(), "data", "media"));
}

/** MEDIA_MAX_FILE_MB, 1024 by default: one 4K phone video of a few minutes. */
export function maxFileBytes(): number {
  return readIntEnv("MEDIA_MAX_FILE_MB", 1024, { min: 1, max: 3500 }) * 1024 * 1024;
}

/** MEDIA_MAX_SHOP_GB, 15 by default: what one shop may put on the server's disk. */
export function maxShopBytes(): number {
  return readIntEnv("MEDIA_MAX_SHOP_GB", 15, { min: 1, max: 500 }) * 1024 ** 3;
}

// ─── Type from the bytes ────────────────────────────────────────────────────

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/**
 * The type from the first bytes (32 are enough), never from the name or the
 * browser's word: a photo (JPEG, PNG, WebP, HEIC) or a video (MP4, MOV, WebM).
 */
export function sniffMedia(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii(bytes, 1, 4) === "PNG" && bytes[0] === 0x89) return "image/png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video/webm";
  const box = ascii(bytes, 4, 8);
  if (box === "ftyp") {
    const brand = ascii(bytes, 8, 12);
    if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) return "image/heic";
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  // Older QuickTime files start with another box.
  if (["moov", "mdat", "wide", "free"].includes(box)) return "video/quicktime";
  return null;
}

export const isVideo = (mime: string | null) => !!mime?.startsWith("video/");

// ─── Names ──────────────────────────────────────────────────────────────────

/** "8801-مركب-01.jpg"; a file of every colour is "عام-…". */
export function mediaFileName(kind: FileKind, seq: number, colourCode: string | null, mimeType: string): string {
  const colour = fileSafe(colourCode ?? "") || "عام";
  return `${colour}-${KIND_WORD[kind]}-${String(seq).padStart(2, "0")}.${EXTENSIONS[mimeType] ?? "bin"}`;
}

/** The product's folder: its code, or a temporary name while it has none. */
export function productFolder(product: { id: string; code: string | null }): string {
  return fileSafe(product.code ?? "") || `بلا-كود-${product.id.slice(-6)}`;
}

/** The shop's folder: its name, and the end of its id so two shops of the same name never share one. */
export function shopFolder(workspace: { id: string; name: string }): string {
  return `${fileSafe(workspace.name) || "محل"}-${workspace.id.slice(-6)}`;
}

/** Inside MEDIA_DIR, or null: a stored path can never reach outside it. */
export function absolutePath(relative: string): string | null {
  const root = mediaDir();
  const full = path.resolve(root, relative);
  return full.startsWith(root + path.sep) ? full : null;
}

// ─── Reading ────────────────────────────────────────────────────────────────

export type MediaItem = {
  id: string;
  kind: MediaKind;
  variantId: string | null;
  /** The name the system gives it, from the product's code and colours as they are now. */
  name: string;
  url: string | null;
  mimeType: string | null;
  size: number | null;
  createdAt: string;
};

type Row = Awaited<ReturnType<typeof readRows>>[number];

function readRows(workspaceId: string, productId: string) {
  return prisma.productMedia.findMany({
    where: { workspaceId, productId },
    orderBy: [{ kind: "asc" }, { seq: "asc" }, { createdAt: "asc" }],
    include: { variant: { select: { code: true } } },
  });
}

const itemOf = (row: Row): MediaItem => ({
  id: row.id,
  kind: row.kind as MediaKind,
  variantId: row.variantId,
  name: row.kind === "LINK" || !row.mimeType ? (row.url ?? "") : mediaFileName(row.kind as FileKind, row.seq, row.variant?.code ?? null, row.mimeType),
  url: row.url,
  mimeType: row.mimeType,
  size: row.size,
  createdAt: row.createdAt.toISOString(),
});

/** The product's media, or null when the product is not the brand's. */
export async function listMedia(workspaceId: string, productId: string): Promise<{ folder: string; items: MediaItem[] } | null> {
  const product = await prisma.product.findFirst({ where: { id: productId, workspaceId }, select: { id: true, code: true } });
  if (!product) return null;
  await adoptImages(workspaceId, productId);
  return { folder: productFolder(product), items: (await readRows(workspaceId, productId)).map(itemOf) };
}

/** One file of the brand, with its absolute path and the name to download it under. */
export async function readMediaFile(workspaceId: string, id: string) {
  const row = await prisma.productMedia.findFirst({ where: { id, workspaceId }, include: { variant: { select: { code: true } } } });
  if (!row?.path || !row.mimeType) return null;
  const full = absolutePath(row.path);
  return full ? { id: row.id, full, mimeType: row.mimeType, size: row.size ?? 0, name: itemOf(row).name } : null;
}

// ─── Writing ────────────────────────────────────────────────────────────────

export type StoreMediaError = "unknown_product" | "unknown_colour" | "empty" | "too_large" | "shop_full" | "not_media";

async function findTarget(workspaceId: string, productId: string, variantId: string | null) {
  const product = await prisma.product.findFirst({ where: { id: productId, workspaceId }, select: { id: true, code: true } });
  if (!product) return { error: "unknown_product" as const };
  let colourCode: string | null = null;
  if (variantId) {
    const variant = await prisma.productVariant.findFirst({ where: { id: variantId, productId }, select: { code: true } });
    if (!variant) return { error: "unknown_colour" as const };
    colourCode = variant.code;
  }
  return { product, colourCode };
}

async function shopBytes(workspaceId: string): Promise<number> {
  const sum = await prisma.productMedia.aggregate({ where: { workspaceId }, _sum: { size: true } });
  return sum._sum.size ?? 0;
}

/**
 * Streams one upload to disk, in its original quality, under the name the
 * system gives it. The body is never held in memory: it is written as it
 * comes, its size and CRC counted on the way, and refused past the limit.
 */
export async function storeMedia(
  workspaceId: string,
  productId: string,
  input: {
    body: ReadableStream<Uint8Array> | null;
    declaredSize: number;
    kind: FileKind;
    variantId: string | null;
    fileName: string | null;
    /** An existing picture of the product this file is made from: it is the bot's copy already. */
    imageId?: string | null;
  }
): Promise<{ ok: true; item: MediaItem } | { ok: false; error: StoreMediaError }> {
  const target = await findTarget(workspaceId, productId, input.variantId);
  if ("error" in target) return { ok: false, error: target.error! };
  const max = maxFileBytes();
  if (input.declaredSize > max) return { ok: false, error: "too_large" };
  const used = await shopBytes(workspaceId);
  if (used + Math.max(input.declaredSize, 0) > maxShopBytes()) return { ok: false, error: "shop_full" };
  if (!input.body) return { ok: false, error: "empty" };

  const root = mediaDir();
  await mkdir(path.join(root, ".tmp"), { recursive: true });
  const tmp = path.join(root, ".tmp", randomBytes(12).toString("hex"));
  const handle = await open(tmp, "wx");
  let size = 0;
  let crc = 0;
  let head = new Uint8Array(0);
  let failed: StoreMediaError | null = null;
  try {
    for await (const chunk of Readable.fromWeb(input.body as import("node:stream/web").ReadableStream<Uint8Array>) as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      if (size > max || used + size > maxShopBytes()) {
        failed = size > max ? "too_large" : "shop_full";
        break;
      }
      if (head.length < 32) head = Buffer.concat([head, chunk.subarray(0, 32 - head.length)]);
      crc = crc32(chunk, crc);
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
  const mimeType = failed ? null : size === 0 ? null : sniffMedia(head);
  if (failed || !mimeType) {
    await unlink(tmp).catch(() => undefined);
    return { ok: false, error: failed ?? (size === 0 ? "empty" : "not_media") };
  }

  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true, name: true } });
  const folder = path.join(shopFolder(workspace), productFolder(target.product));
  await mkdir(path.join(root, folder), { recursive: true });
  const last = await prisma.productMedia.aggregate({
    where: { productId, variantId: input.variantId, kind: input.kind },
    _max: { seq: true },
  });
  // A hard link never replaces a file: a name taken meanwhile (two uploads at
  // once) moves on to the next number.
  let seq = (last._max.seq ?? 0) + 1;
  let relative = "";
  for (;; seq++) {
    relative = path.join(folder, mediaFileName(input.kind, seq, target.colourCode, mimeType));
    try {
      await link(tmp, path.join(root, relative));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || seq > 9999) {
        await unlink(tmp).catch(() => undefined);
        throw error;
      }
    }
  }
  await unlink(tmp).catch(() => undefined);
  try {
    const row = await prisma.productMedia.create({
      data: {
        workspaceId,
        productId,
        variantId: input.variantId,
        kind: input.kind,
        seq,
        path: relative,
        mimeType,
        size,
        crc32: crc | 0,
        fileName: cleanFileName(input.fileName),
        imageId: input.imageId ?? null,
      },
      include: { variant: { select: { code: true } } },
    });
    // Installed photos too: they sell the most, and the copy has no EXIF, so no GPS of the customer's home.
    if (!input.imageId && (input.kind === "PHOTO" || input.kind === "INSTALLED")) {
      await makeBotCopy(workspaceId, row).catch((error) => console.error("[media] bot copy failed:", error));
    }
    await syncBotImages(workspaceId, productId);
    return { ok: true, item: itemOf(row) };
  } catch (error) {
    await unlink(path.join(root, relative)).catch(() => undefined);
    throw error;
  }
}

/** Photos bigger than this get no bot copy: decoding one would take too much of a small server. */
const MAX_COPY_BYTES = 40 * 1024 * 1024;

/**
 * The bot's copy of a new photo, from an angle or installed at a customer's:
 * 1600 px, JPEG, no EXIF and so no GPS (`processIntakeImage`),
 * public by its publicId so Messenger can fetch it. None for a HEIC the server
 * cannot decode: the bot takes the next photo.
 */
export async function makeBotCopy(workspaceId: string, row: { id: string; productId: string; variantId: string | null; path: string | null; size: number | null; fileName: string | null }) {
  const full = row.path && absolutePath(row.path);
  if (!full || (row.size ?? 0) > MAX_COPY_BYTES) return;
  // Loaded here, not at the top: the workers import this module through products.ts.
  const { processIntakeImage } = await import("./intake/image");
  const processed = await processIntakeImage(await readFile(full));
  if (!processed) return;
  const stored = await storeProductImage(workspaceId, { bytes: processed.bytes, fileName: row.fileName, productId: row.productId });
  if (!stored.ok) return;
  await prisma.productImage.update({ where: { id: stored.image.id }, data: { variantId: row.variantId } });
  await prisma.productMedia.update({ where: { id: row.id }, data: { imageId: stored.image.id } });
}

/**
 * The bot's pictures follow the media section: a colour's picture is the copy
 * of its photo 01, the product's main picture the copy of «عام»'s photo 01. A
 * colour without a photo keeps what it has (an old swatch, or nothing), so
 * nothing the bot sends today stops before a photo replaces it.
 */
export async function syncBotImages(workspaceId: string, productId: string): Promise<void> {
  const photos = await prisma.productMedia.findMany({
    where: { workspaceId, productId, kind: "PHOTO", imageId: { not: null } },
    orderBy: [{ seq: "asc" }, { createdAt: "asc" }],
    select: { variantId: true, imageId: true, image: { select: { variantId: true } } },
  });
  const first = new Map<string | null, string>();
  for (const photo of photos) {
    const imageId = photo.imageId!;
    if (!first.has(photo.variantId)) first.set(photo.variantId, imageId);
    if (photo.image && photo.image.variantId !== photo.variantId) {
      await prisma.productImage.update({ where: { id: imageId }, data: { variantId: photo.variantId } });
    }
  }
  for (const [variantId, imageId] of first) {
    const other = { OR: [{ imageId: null }, { imageId: { not: imageId } }] };
    if (variantId) await prisma.productVariant.updateMany({ where: { id: variantId, productId, ...other }, data: { imageId } });
    else {
      await prisma.product.updateMany({
        where: { id: productId, workspaceId, OR: [{ mainImageId: null }, { mainImageId: { not: imageId } }] },
        data: { mainImageId: imageId },
      });
    }
  }
}

/**
 * Every picture of the product that has no file in the media section gets one,
 * in its colour, the main pictures first (they stay 01): the old pictures, the
 * ones a shop owner's link sent once approved, a spreadsheet import's. The
 * picture itself stays the bot's copy. Swatches are left alone. Runs whenever
 * the media section is read, so a picture written anywhere else lands here.
 * Returns how many were added.
 */
export async function adoptImages(workspaceId: string, productId: string): Promise<number> {
  const loose = await prisma.productImage.findMany({
    where: { workspaceId, productId, isSwatch: false, media: { is: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, variantId: true, fileName: true, size: true },
  });
  if (!loose.length) return 0;
  const product = await prisma.product.findFirst({
    where: { id: productId, workspaceId },
    select: { status: true, mainImageId: true, variants: { select: { id: true, imageId: true } } },
  });
  // A draft's pictures are its link's until it is approved (lib/catalog/intake/submit.ts).
  if (!product || product.status === "DRAFT") return 0;
  // A picture chosen as a colour's own the old editor's way has no variantId: it is that colour's, unless it is the main one.
  const colourOf = (image: (typeof loose)[number]) =>
    image.variantId ?? (image.id === product.mainImageId ? null : (product.variants.find((variant) => variant.imageId === image.id)?.id ?? null));
  const firsts = new Set([product.mainImageId, ...product.variants.map((variant) => variant.imageId)]);
  loose.sort((a, b) => Number(firsts.has(b.id)) - Number(firsts.has(a.id)));
  let added = 0;
  for (const image of loose) {
    const row = await prisma.productImage.findUnique({ where: { id: image.id }, select: { data: true } });
    if (!row) continue;
    const bytes = Buffer.from(row.data);
    const stored = await storeMedia(workspaceId, productId, {
      body: Readable.toWeb(Readable.from([bytes])) as ReadableStream<Uint8Array>,
      declaredSize: bytes.length,
      kind: "PHOTO",
      variantId: colourOf(image),
      fileName: image.fileName,
      imageId: image.id,
    }).catch((error) => {
      // Two readers at the same moment: the other one took it (imageId is unique).
      if ((error as { code?: string }).code !== "P2002") console.error("[media] adopting a picture failed:", error);
      return null;
    });
    if (stored?.ok) added += 1;
  }
  return added;
}

/** A link to a video on the internet: http or https only, nothing that runs. */
export function cleanLink(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length > 2000) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function addMediaLink(
  workspaceId: string,
  productId: string,
  input: { url: string; variantId: string | null }
): Promise<{ ok: true; item: MediaItem } | { ok: false; error: StoreMediaError | "too_many" }> {
  const target = await findTarget(workspaceId, productId, input.variantId);
  if ("error" in target) return { ok: false, error: target.error! };
  const count = await prisma.productMedia.count({ where: { productId, kind: "LINK" } });
  if (count >= MAX_LINKS_PER_PRODUCT) return { ok: false, error: "too_many" };
  const row = await prisma.productMedia.create({
    data: { workspaceId, productId, variantId: input.variantId, kind: "LINK", seq: count + 1, url: input.url },
    include: { variant: { select: { code: true } } },
  });
  return { ok: true, item: itemOf(row) };
}

type StoredFile = { id: string; path: string | null };

/** Removes the files of rows already gone from the database (best effort: a missing file is fine). */
export async function removeFiles(files: StoredFile[]): Promise<void> {
  for (const file of files) {
    const full = file.path && absolutePath(file.path);
    if (full) await unlink(full).catch(() => undefined);
    await rm(thumbPath(file.id), { force: true }).catch(() => undefined);
  }
}

/** A product's files, read before the product is deleted so they can be removed after. */
export function mediaPathsOf(workspaceId: string, productId: string): Promise<StoredFile[]> {
  return prisma.productMedia.findMany({ where: { workspaceId, productId, path: { not: null } }, select: { id: true, path: true } });
}

/** Numbers 1, 2, 3… in the given order: the first is the main one. */
async function renumber(ids: string[]) {
  await prisma.$transaction(ids.map((id, index) => prisma.productMedia.update({ where: { id }, data: { seq: index + 1 } })));
}

export async function deleteMedia(workspaceId: string, id: string): Promise<boolean> {
  const row = await prisma.productMedia.findFirst({ where: { id, workspaceId } });
  if (!row) return false;
  const deleted = await prisma.productMedia.deleteMany({ where: { id, workspaceId } });
  if (deleted.count !== 1) return false;
  // Its copy goes too: the bot falls back on the next photo (syncBotImages below).
  if (row.imageId) await prisma.productImage.deleteMany({ where: { id: row.imageId, workspaceId } });
  await removeFiles([row]);
  // The others of its colour and kind close the gap, so 01 stays the main one.
  const rest = await prisma.productMedia.findMany({
    where: { productId: row.productId, variantId: row.variantId, kind: row.kind },
    orderBy: [{ seq: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  await renumber(rest.map((other) => other.id));
  await syncMediaNames(workspaceId, row.productId);
  await syncBotImages(workspaceId, row.productId);
  return true;
}

/**
 * Puts the files of one colour and kind in the order given (every one of
 * them, once): the first becomes 01, the main one. False when the list does
 * not match the files of that colour and kind exactly.
 */
export async function reorderMedia(workspaceId: string, productId: string, ids: string[]): Promise<boolean> {
  const first = await prisma.productMedia.findFirst({ where: { id: ids[0] ?? "", workspaceId, productId } });
  if (!first || first.kind === "LINK") return false;
  const group = await prisma.productMedia.findMany({
    where: { productId, variantId: first.variantId, kind: first.kind },
    select: { id: true },
  });
  if (group.length !== ids.length || new Set(ids).size !== ids.length || !group.every((row) => ids.includes(row.id))) return false;
  await renumber(ids);
  await syncMediaNames(workspaceId, productId);
  await syncBotImages(workspaceId, productId);
  return true;
}

/**
 * Renames the product's files on the disk to the names the system gives them
 * now (after a new order, a deletion, a new product or colour code), through
 * a temporary name first, so two files can swap names.
 * shortcut: no lock; two renames of the same product at the same moment could
 * mix up. One person edits a product in the dashboard, so that is fine for now.
 */
export async function syncMediaNames(workspaceId: string, productId: string): Promise<void> {
  const product = await prisma.product.findFirst({ where: { id: productId, workspaceId }, select: { id: true, code: true } });
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true } });
  if (!product || !workspace) return;
  const rows = await readRows(workspaceId, productId);
  // A colour deleted moves its files to «عام», where their numbers may already be taken: 1, 2, 3… again in each group.
  const next = new Map<string, number>();
  const fixes: { id: string; seq: number }[] = [];
  for (const row of rows) {
    if (row.kind === "LINK") continue;
    const group = `${row.variantId}|${row.kind}`;
    const seq = (next.get(group) ?? 0) + 1;
    next.set(group, seq);
    if (row.seq !== seq) fixes.push({ id: row.id, seq });
    row.seq = seq;
  }
  if (fixes.length) await prisma.$transaction(fixes.map((fix) => prisma.productMedia.update({ where: { id: fix.id }, data: { seq: fix.seq } })));
  const root = mediaDir();
  const moves = rows
    .filter((row) => row.path && row.mimeType)
    .map((row) => ({ row, to: path.join(shopFolder(workspace), productFolder(product), itemOf(row).name) }))
    .filter((move) => move.to !== move.row.path && absolutePath(move.row.path!) && absolutePath(move.to));
  if (!moves.length) return;
  await mkdir(path.join(root, ".tmp"), { recursive: true });
  for (const move of moves) await rename(path.join(root, move.row.path!), path.join(root, ".tmp", move.row.id));
  for (const move of moves) {
    await mkdir(path.dirname(path.join(root, move.to)), { recursive: true });
    await rename(path.join(root, ".tmp", move.row.id), path.join(root, move.to));
  }
  // Two steps here too: the paths are unique.
  await prisma.$transaction([
    ...moves.map((move) => prisma.productMedia.update({ where: { id: move.row.id }, data: { path: `.tmp/${move.row.id}` } })),
    ...moves.map((move) => prisma.productMedia.update({ where: { id: move.row.id }, data: { path: move.to } })),
  ]);
  // A folder left empty by a new product code goes.
  for (const move of moves) await rmdir(path.dirname(path.join(root, move.row.path!))).catch(() => undefined);
}

// ─── Serving ────────────────────────────────────────────────────────────────

/** A "bytes=a-b" header against a file of `size` bytes: the range, null for the whole file, "bad" when it cannot be served. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "bad" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    // The last n bytes.
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  return start > end || start >= size ? "bad" : { start, end };
}

/** By the file's id, so a rename never mixes two files' small pictures up. */
const thumbPath = (id: string) => path.join(mediaDir(), ".thumbs", `${id}.webp`);

/**
 * A small WebP of a photo for the grid, made once and kept next to it; null
 * when the photo cannot be decoded (a HEIC the build has no decoder for).
 */
export async function thumbnail(id: string, full: string): Promise<string | null> {
  const thumb = thumbPath(id);
  if (await stat(thumb).then(() => true, () => false)) return thumb;
  // Loaded here only: the workers read this module through products.ts and never make one.
  const [{ default: sharp }, { inTurn }] = await Promise.all([import("sharp"), import("./intake/image")]);
  return inTurn(async () => {
    try {
      await mkdir(path.dirname(thumb), { recursive: true });
      await sharp(full, { failOn: "error" }).rotate().resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).webp({ quality: 70 }).toFile(thumb);
      return thumb;
    } catch {
      return null;
    }
  });
}

/** A file as a web stream, from `start` to `end` included. */
export function fileStream(full: string, start?: number, end?: number): ReadableStream<Uint8Array> {
  return Readable.toWeb(createReadStream(full, { start, end })) as ReadableStream<Uint8Array>;
}

// ─── ZIP of a product ───────────────────────────────────────────────────────

/** The ZIP stays under 4 GB: no ZIP64 (see zipStored). */
const ZIP_LIMIT = 4 * 1024 ** 3 - 64 * 1024 * 1024;

/**
 * Every file of the product in one ZIP, inside a folder named for the product,
 * written as it is sent: the sizes and CRCs are known from the upload, so no
 * file is read twice and the length is known before the first byte. Links go
 * in "روابط.txt". Null when the product is not the brand's, "too_large" past 4 GB.
 */
export async function productZip(workspaceId: string, productId: string): Promise<{ name: string; size: number; body: ReadableStream<Uint8Array> } | "too_large" | null> {
  const listed = await listMedia(workspaceId, productId);
  if (!listed) return null;
  const rows = await readRows(workspaceId, productId);
  const encoder = new TextEncoder();
  const used = new Set<string>();
  /** Two files can end with one name after a merge of drafts: the second gets "(2)". */
  const unique = (name: string) => {
    let candidate = name;
    for (let n = 2; used.has(candidate); n++) candidate = name.replace(/(\.[^.]+)?$/, ` (${n})$1`);
    used.add(candidate);
    return candidate;
  };

  type Part = { name: Uint8Array; crc: number; size: number; full?: string; data?: Uint8Array };
  const parts: Part[] = [];
  for (const row of rows) {
    const full = row.path && absolutePath(row.path);
    if (!full || row.size === null || row.crc32 === null) continue;
    parts.push({ name: encoder.encode(`${listed.folder}/${fileSafe(row.variant?.code ?? "") || "عام"}/${unique(itemOf(row).name)}`), crc: row.crc32, size: row.size, full });
  }
  const links = rows.filter((row) => row.kind === "LINK" && row.url).map((row) => `${row.variant?.code ? `${row.variant.code}: ` : ""}${row.url}`);
  if (links.length) {
    const data = encoder.encode(links.join("\n") + "\n");
    parts.push({ name: encoder.encode(`${listed.folder}/روابط.txt`), crc: crc32(data), size: data.length, data });
  }

  let offset = 0;
  const centrals: Uint8Array[] = [];
  const locals: Uint8Array[] = [];
  for (const part of parts) {
    const entry = zipEntry(part.name, part.crc, part.size, offset);
    locals.push(entry.local);
    centrals.push(entry.central);
    offset += entry.local.length + part.size;
  }
  const centralSize = centrals.reduce((sum, entry) => sum + entry.length, 0);
  const total = offset + centralSize + 22;
  if (total > ZIP_LIMIT) return "too_large";
  const end = zipEnd(parts.length, centralSize, offset);

  async function* chunks(): AsyncGenerator<Uint8Array> {
    for (const [index, part] of parts.entries()) {
      yield locals[index];
      if (part.data) yield part.data;
      else {
        // The file as uploaded; a file gone from the disk would break the ZIP, so it stops here.
        let sent = 0;
        for await (const chunk of createReadStream(part.full!)) {
          sent += (chunk as Buffer).length;
          yield chunk as Buffer;
        }
        if (sent !== part.size) throw new Error("media file changed on disk");
      }
    }
    yield* centrals;
    yield end;
  }
  const body = Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>;
  return { name: `${listed.folder}.zip`, size: total, body };
}
