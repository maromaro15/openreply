/**
 * The old pictures move into the media section (docs/plan-shop-page.md, phase 1-b):
 *
 * 1. A colour whose only picture is the colour studio's zoomed square (square,
 *    480 px at most) has it marked as a swatch: shown as the colour's chip,
 *    never as a photo. The bot keeps sending it until the colour gets a photo.
 * 2. Every other picture of a product that is not a draft becomes a file of
 *    its media section, in its colour, the main ones first (01). The picture
 *    stays the bot's copy: nothing is copied in the database.
 * 3. A photo put in the media section before this change gets its bot copy,
 *    and so does every installed photo (2026-12-07): the bot sends them too,
 *    and the copy has no EXIF, so no GPS of the customer's home.
 *
 *   npx tsx scripts/media-from-images.ts           dry run: the counts, nothing written
 *   npx tsx scripts/media-from-images.ts --write   marks the swatches and writes the files
 *
 * Safe to run again: a picture with a file already, or marked, is skipped.
 * Needs the media folder (MEDIA_DIR, else ./data/media) of the app.
 */
import "dotenv/config";
import sharp from "sharp";
import { prisma } from "../lib/db/client";
import { adoptImages, makeBotCopy, mediaDir, syncBotImages } from "../lib/catalog/media";

const write = process.argv.includes("--write");
const SWATCH_MAX = 480;

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`database: ${host}${pathname}, media: ${mediaDir()} (${write ? "WRITING" : "dry run, nothing written"})`);

  const variants = await prisma.productVariant.findMany({ select: { id: true, imageId: true } });
  let swatches = 0;
  for (const variant of variants) {
    const images = await prisma.productImage.findMany({
      where: { OR: [{ variantId: variant.id }, ...(variant.imageId ? [{ id: variant.imageId }] : [])] },
      select: { id: true, data: true, isSwatch: true },
    });
    if (images.length !== 1 || images[0].isSwatch) continue;
    const { width, height } = await sharp(Buffer.from(images[0].data)).metadata();
    if (!width || width !== height || width > SWATCH_MAX) continue;
    swatches += 1;
    if (write) await prisma.productImage.update({ where: { id: images[0].id }, data: { isSwatch: true, variantId: variant.id } });
  }
  console.log(`colours whose only picture is the zoomed square: ${swatches}`);

  const products = await prisma.product.findMany({ where: { status: { not: "DRAFT" } }, select: { id: true, workspaceId: true } });
  const waiting = await prisma.productImage.count({
    where: { productId: { in: products.map((product) => product.id) }, isSwatch: false, media: { is: null } },
  });
  console.log(`products: ${products.length}, pictures without a media file: ${waiting}${write ? "" : " (the squares above among them)"}`);
  const uncopied = await prisma.productMedia.count({ where: { kind: { in: ["PHOTO", "INSTALLED"] }, imageId: null, path: { not: null } } });
  console.log(`media photos (angles and installed) without a bot copy: ${uncopied}`);
  if (!write) return;
  let added = 0;
  for (const product of products) added += await adoptImages(product.workspaceId, product.id);
  const left = await prisma.productImage.count({
    where: { productId: { in: products.map((product) => product.id) }, isSwatch: false, media: { is: null } },
  });
  console.log(`files written: ${added}, pictures still without a file: ${left}`);

  const kinds = { in: ["PHOTO", "INSTALLED"] };
  const bare = await prisma.productMedia.findMany({ where: { kind: kinds, imageId: null, path: { not: null } } });
  for (const row of bare) await makeBotCopy(row.workspaceId, row).catch((error) => console.warn(`no copy for one photo: ${(error as Error).message.slice(0, 80)}`));
  for (const productId of new Set(bare.map((row) => row.productId))) {
    await syncBotImages(bare.find((row) => row.productId === productId)!.workspaceId, productId);
  }
  const still = await prisma.productMedia.count({ where: { kind: kinds, imageId: null, path: { not: null } } });
  console.log(`media photos given a bot copy: ${bare.length - still} of ${bare.length} (none for a HEIC)`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
