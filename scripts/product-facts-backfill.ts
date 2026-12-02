/**
 * Fills the fact columns of Product from the description lines the catalog
 * link wrote (docs/plan-product-fields.md, step أ). No description is changed.
 *
 *   npx tsx scripts/product-facts-backfill.ts            dry run: numbers and lists, nothing written
 *   npx tsx scripts/product-facts-backfill.ts --write    fills the columns
 *
 * A card is filled only when its lines, written again from the fields, give
 * its description back character for character (lib/catalog/facts.ts); any
 * other card is left alone and listed for a person. Safe to run again: a card
 * whose columns already hold these values is not written, and `updatedAt` is
 * kept, so nothing else sees a change.
 */
import "dotenv/config";
import { planFacts, type ProductFacts } from "../lib/catalog/facts";
import { prisma } from "../lib/db/client";

const write = process.argv.includes("--write");

const FACT_COLUMNS = {
  priceUnit: true,
  lengthValue: true,
  lengthUnit: true,
  widthValue: true,
  widthUnit: true,
  thicknessValue: true,
  thicknessUnit: true,
  material: true,
  look: true,
  sellBy: true,
  qtyPerUnit: true,
  wholesalePrice: true,
  wholesaleMin: true,
  availability: true,
  water: true,
  heat: true,
  warranty: true,
  singleColour: true,
} satisfies Record<keyof ProductFacts, true>;

const same = (held: ProductFacts, facts: ProductFacts) =>
  (Object.keys(FACT_COLUMNS) as (keyof ProductFacts)[]).every((key) => JSON.stringify(held[key]) === JSON.stringify(facts[key]));

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`database: ${host}${pathname} (${write ? "WRITING" : "dry run, nothing written"})`);
  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } });
  const total = { cards: 0, filled: 0, already: 0, none: 0, review: 0, lines: 0, colourLines: 0, kept: 0, strays: 0 };
  for (const workspace of workspaces) {
    const products = await prisma.product.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { createdAt: "asc" },
      select: {
        ...FACT_COLUMNS,
        id: true,
        name: true,
        code: true,
        status: true,
        price: true,
        category: true,
        description: true,
        strengths: true,
        updatedAt: true,
        variants: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { code: true, name: true } },
      },
    });
    if (products.length === 0) continue;
    const count = { ...total, cards: products.length, filled: 0, already: 0, none: 0, review: 0, lines: 0, colourLines: 0, kept: 0, strays: 0 };
    const review: string[] = [];
    const strays: string[] = [];
    for (const product of products) {
      const title = `${product.code ?? "(no code)"} ${product.name} [${product.status}]`;
      const plan = planFacts({ ...product, colours: product.variants });
      for (const line of plan.strays) strays.push(`${title}: "${line}"`);
      if (plan.action === "none") count.none += 1;
      else if (plan.action === "review") review.push(`${title}: ${plan.reason}`);
      else {
        const { facts, category, read } = plan;
        count.lines += read.known;
        if (read.colours && !facts.singleColour) count.colourLines += 1;
        count.kept += read.free.split("\n").filter((line) => line.trim()).length;
        if (same(product, facts) && product.category === category) count.already += 1;
        else {
          count.filled += 1;
          // Giving `updatedAt` its own value keeps Prisma from moving it.
          if (write) await prisma.product.update({ where: { id: product.id }, data: { ...facts, category, updatedAt: product.updatedAt } });
        }
      }
    }
    count.review = review.length;
    count.strays = strays.length;
    console.log(`\nbrand "${workspace.name}": ${count.cards} cards`);
    console.log(`  ${write ? "filled" : "to fill"}: ${count.filled}, already filled: ${count.already}, nothing the link wrote: ${count.none}, for a person: ${count.review}`);
    console.log(`  lines read into fields: ${count.lines - count.colourLines} (plus ${count.colourLines} colour lines, which are the card's own colour list)`);
    console.log(`  free-text lines kept as they are: ${count.kept}`);
    for (const line of review) console.log(`  REVIEW ${line}`);
    for (const line of strays) console.log(`  LOOKS LIKE A FACT, KEPT ${line}`);
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += count[key];
  }
  console.log(`\nall brands: ${JSON.stringify(total)}`);
}

main()
  .catch((error) => {
    console.error(String(error).slice(0, 400));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
