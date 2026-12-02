/**
 * Turns the simple products left in the knowledge base (the old "Products"
 * tab, gone with docs/plan-product-fields.md, step د) into product cards:
 * the name, the price and the text, available as long as the entry was in
 * use. The entry goes in the same transaction as its card
 * (convertKnowledgeProduct), so the bot never reads the product twice.
 *
 *   npx tsx scripts/knowledge-products-convert.ts            dry run: the list, nothing written
 *   npx tsx scripts/knowledge-products-convert.ts --write    converts
 *
 * Safe to run again: a converted entry is gone. An entry that cannot become
 * a card (a brand at its product limit) is kept and listed; the bot goes on
 * reading it from the knowledge base.
 */
import "dotenv/config";
import { convertKnowledgeProduct } from "../lib/catalog/products";
import { prisma } from "../lib/db/client";

const write = process.argv.includes("--write");

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`database: ${host}${pathname} (${write ? "WRITING" : "dry run, nothing written"})`);
  const entries = await prisma.knowledgeEntry.findMany({
    where: { kind: "PRODUCT" },
    orderBy: [{ workspaceId: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, workspaceId: true, title: true, isActive: true },
  });
  const brands = await prisma.workspace.findMany({ where: { id: { in: entries.map((entry) => entry.workspaceId) } }, select: { id: true, name: true } });
  const brandOf = new Map(brands.map((brand) => [brand.id, brand.name]));
  let converted = 0;
  let kept = 0;
  for (const entry of entries) {
    const title = `"${brandOf.get(entry.workspaceId)}": ${entry.title.trim()}${entry.isActive ? "" : " (not available)"}`;
    if (!write) {
      console.log(`  to convert ${title}`);
      continue;
    }
    const result = await convertKnowledgeProduct(entry.workspaceId, entry.id);
    if (result.ok) converted += 1;
    else {
      kept += 1;
      console.log(`  KEPT ${title}: ${result.error}`);
    }
  }
  console.log(`simple products in the knowledge base: ${entries.length}${write ? `, converted: ${converted}, kept: ${kept}` : ""}`);
}

main()
  .catch((error) => {
    console.error(String(error).slice(0, 400));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
