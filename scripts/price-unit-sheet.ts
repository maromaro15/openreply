/**
 * «فاية» became a unit of the list (docs/plan-calculator.md, decision 6):
 * the cards where the shop owner typed it get the unit's id, `sheet`, so the
 * bot's calculator can count them like pieces. Their card then reads
 * "السعر: 4500 دج للفاية" and "مقاس الفاية: …"; the numbers are the same.
 *
 *   npx tsx scripts/price-unit-sheet.ts            dry run: the list, nothing written
 *   npx tsx scripts/price-unit-sheet.ts --write    one update for all of them
 *   npx tsx scripts/price-unit-sheet.ts --undo     back to the typed word
 *
 * Safe to run again: a card already on `sheet` is not typed any more.
 */
import "dotenv/config";
import { prisma } from "../lib/db/client";

const TYPED = "فاية";
const write = process.argv.includes("--write");
const undo = process.argv.includes("--undo");
const [from, to] = undo ? ["sheet", TYPED] : [TYPED, "sheet"];

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`database: ${host}${pathname} (${write || undo ? "WRITING" : "dry run, nothing written"})`);
  const cards = await prisma.product.findMany({
    where: { priceUnit: from },
    select: { code: true, name: true },
  });
  for (const card of cards) console.log(`  ${card.code ?? "(no code)"} ${card.name}`);
  if (write || undo) {
    const { count } = await prisma.product.updateMany({
      where: { priceUnit: from },
      data: { priceUnit: to },
    });
    console.log(`"${from}" → "${to}": ${count} cards`);
  } else console.log(`cards on "${from}": ${cards.length}`);
}

main()
  .catch((error) => {
    console.error(String(error).slice(0, 400));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
