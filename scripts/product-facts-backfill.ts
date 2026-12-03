/**
 * Moves the facts the catalog link wrote as description lines into the fact
 * columns of Product, and takes those lines out of the description
 * (docs/plan-product-fields.md, step ب). The card reads the same afterwards:
 * its lines are written from the columns (lib/catalog/facts.ts).
 *
 *   npx tsx scripts/product-facts-backfill.ts                 dry run: numbers and lists, nothing written
 *   npx tsx scripts/product-facts-backfill.ts --write         moves the cards
 *   npx tsx scripts/product-facts-backfill.ts --reword=YH,…   also moves these codes when only the wording of their lines differs
 *   npx tsx scripts/product-facts-backfill.ts --restore       the way back: writes the lines into the descriptions again (add --write)
 *
 * A card is moved only when, read from its columns, it says its description
 * character for character; any other card is left alone and listed for a
 * person. A line that is not understood stays in the description. Safe to run
 * again: a moved card is not touched, and `updatedAt` is kept, so nothing else
 * sees a change.
 */
import "dotenv/config";
import { cardDescription, FACT_COLUMNS, hasFacts, pickFacts, planFacts } from "../lib/catalog/facts";
import { prisma } from "../lib/db/client";

const write = process.argv.includes("--write");
const restore = process.argv.includes("--restore");
const reword = new Set(
  process.argv
    .find((arg) => arg.startsWith("--reword="))
    ?.slice("--reword=".length)
    .split(",")
    .filter(Boolean)
);

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`database: ${host}${pathname} (${restore ? "restore, " : ""}${write ? "WRITING" : "dry run, nothing written"})`);
  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } });
  const total = { cards: 0, moved: 0, already: 0, none: 0, review: 0, restored: 0, lines: 0, colourLines: 0, kept: 0, strays: 0 };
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
        available: true,
        category: true,
        description: true,
        strengths: true,
        updatedAt: true,
        variants: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { code: true, name: true } },
      },
    });
    if (products.length === 0) continue;
    const count = { ...total, cards: products.length, moved: 0, already: 0, none: 0, review: 0, restored: 0, lines: 0, colourLines: 0, kept: 0, strays: 0 };
    const notes: string[] = [];
    for (const product of products) {
      const title = `${product.code ?? "(no code)"} ${product.name} [${product.status}]`;
      const card = { ...product, colours: product.variants };
      const plan = planFacts(card, { reword: Boolean(product.code && reword.has(product.code)) });
      // Giving `updatedAt` its own value keeps Prisma from moving it.
      const save = (data: { description: string | null } & Partial<ReturnType<typeof pickFacts>> & { category?: string | null }) =>
        write ? prisma.product.update({ where: { id: product.id }, data: { ...data, updatedAt: product.updatedAt } }) : null;
      // The lines are in the description and say what the columns hold: filled, not yet taken out (or put back).
      const linesStillThere = plan.action === "fill" && JSON.stringify(plan.facts) === JSON.stringify(pickFacts(product));

      if (restore) {
        if (!hasFacts(product) || linesStillThere) continue;
        count.restored += 1;
        await save({ description: cardDescription(card, { wholesale: true }) });
        continue;
      }
      if (hasFacts(product) && !linesStillThere) {
        count.already += 1;
        continue;
      }
      for (const line of plan.strays) notes.push(`LOOKS LIKE A FACT, KEPT ${title}: "${line}"`);
      count.strays += plan.strays.length;
      if (plan.action === "none") count.none += 1;
      else if (plan.action === "review") {
        count.review += 1;
        notes.push(`REVIEW ${title}: ${plan.reason}`);
      } else {
        count.moved += 1;
        count.lines += plan.read.known;
        if (plan.read.colours && !plan.facts.singleColour) count.colourLines += 1;
        count.kept += (plan.free ?? "").split("\n").filter((line) => line.trim()).length;
        if (plan.reworded) notes.push(`REWORDED ${title}: ${plan.reworded}`);
        await save({ ...plan.facts, category: plan.category, description: plan.free });
      }
    }
    console.log(`\nbrand "${workspace.name}": ${count.cards} cards`);
    if (restore) console.log(`  ${write ? "lines written back into the description" : "to restore"}: ${count.restored}`);
    else {
      console.log(`  ${write ? "moved" : "to move"}: ${count.moved}, already moved: ${count.already}, nothing the link wrote: ${count.none}, for a person: ${count.review}`);
      console.log(`  lines moved into fields: ${count.lines - count.colourLines} (plus ${count.colourLines} colour lines, which are the card's own colour list)`);
      console.log(`  free-text lines kept in the description: ${count.kept}`);
    }
    for (const note of notes) console.log(`  ${note}`);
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
