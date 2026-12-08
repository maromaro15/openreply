/**
 * Evals of the bot's selling with the pictures (the owner, 2026-12-07), with
 * the real model, through "try the bot" (/api/bot/test) of a running app:
 *
 *   1. asks about a product: every colour's picture at once, no offer first;
 *   2. chooses a colour: that colour's photos, at most four, one installed;
 *   3. asks for more photos of it: the next ones, none sent twice;
 *   4. writes something strange: a question back, no person called;
 *   5. asks about a product that looks like another: one picture of each,
 *      «هذا ولا هذا؟».
 *
 * Nothing is written in the evals: the product, its colours, its photos and
 * the look-alikes are read from the brand's product cards, and every check is
 * made against them.
 *
 * And "where are you?" (the owner, 2026-12-08), with `location`: questions in
 * Darija, French and English get the branch's address, map and video, in
 * that order, never a person; not sent again unless asked again. The branch is
 * read from the brand's knowledge base.
 *
 * And the delivery company (the owner, 2026-12-08), with `delivery`: prices
 * by wilaya (misspelt, by number, in French), tracking by code and by
 * phone, several parcels on one phone, a parcel at the office, a wrong code,
 * the company down. With the fake company (lib/delivery/providers/fake.ts):
 * start the app with DELIVERY_FAKE=1. The eval connects it to the brand,
 * as the main company, and removes it at the end.
 *
 *   npx tsx scripts/bot-evals.ts <workspace id> [runs=3] [pictures|location|delivery]
 *
 * Local only (BASE, http://localhost:3917 by default): it signs in as the
 * brand's owner with a session of its own, deleted at the end.
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { Prisma } from "../app/generated/prisma/client";
import { prisma } from "../lib/db/client";
import { loadActionProducts } from "../lib/facebook/bot-actions-send";
import { colourLabel, type ActionProduct } from "../lib/bot/actions";
import { saveConnection, setDefaultConnection } from "../lib/delivery/store";
import { TRACK_FOOTER } from "../lib/delivery/bot";

const BASE = (process.env.BASE ?? "http://localhost:3917").replace(/\/$/, "");
const workspaceId = process.argv[2];
const runs = Number(process.argv[3] ?? 3);
const mode = process.argv[4] ?? "pictures";

type Line = { from: "customer" | "page"; text: string };
type Turn = {
  decision: { kind: "reply" | "handoff"; text?: string; category?: string };
  deliveryOwner?: string | null;
  handoffMessage: string;
  more: string[] | null;
  pictures: {
    sets: { type: "colours" | "compare" | "photos"; cards: { title: string; kind: string | null }[]; intro?: string; history?: string[] }[];
    question: string | null;
  } | null;
};

async function chat(token: string) {
  const history: Line[] = [];
  return async (message: string): Promise<Turn> => {
    const response = await fetch(`${BASE}/api/bot/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE, Cookie: `__Secure-authjs.session-token=${token}` },
      body: JSON.stringify({ message, history: history.slice(-40) }),
    });
    const payload = (await response.json().catch(() => null)) as { success?: boolean; data?: Turn } | null;
    if (!payload?.success || !payload.data) throw new Error(`try the bot answered ${response.status}`);
    const turn = payload.data;
    history.push({ from: "customer", text: message });
    if (turn.decision.kind === "reply") {
      history.push({ from: "page", text: turn.decision.text ?? "" });
      for (const text of turn.more ?? []) history.push({ from: "page", text });
      for (const set of turn.pictures?.sets ?? []) for (const text of set.history ?? []) history.push({ from: "page", text });
      if (turn.pictures?.question) history.push({ from: "page", text: turn.pictures.question });
    }
    return turn;
  };
}

const said = (turn: Turn) => (turn.decision.kind === "reply" ? (turn.decision.text ?? "") : turn.handoffMessage);
const setOf = (turn: Turn, type: string) => turn.pictures?.sets.find((set) => set.type === type);
const colourTitle = (variant: ActionProduct["variants"][number]) => colourLabel(variant.code, variant.name);

/** The product to sell: the most colours with photos in the media section. Its colour: the one with the most photos. */
function pick(products: ActionProduct[]) {
  const product = [...products]
    .filter((each) => each.variants.filter((variant) => variant.imagePath).length >= 2)
    .sort((a, b) => (b.photos?.length ?? 0) - (a.photos?.length ?? 0))[0];
  if (!product) throw new Error("no product with two colours in pictures");
  const photosOf = (code: string) => (product.photos ?? []).filter((photo) => photo.variantCode === code);
  const colour = [...product.variants].sort((a, b) => photosOf(b.code).length - photosOf(a.code).length)[0];
  return { product, colour, photos: photosOf(colour.code) };
}

/** Two or three products whose names start with the same word («باركي …»): the look-alikes, the sold product's first. */
function lookAlikes(products: ActionProduct[], sold: ActionProduct): { word: string; names: string[] } | null {
  const byWord = new Map<string, string[]>();
  for (const product of products) {
    const word = product.name.trim().split(/\s+/)[0];
    if (word && word.length >= 3) byWord.set(word, [...new Set([...(byWord.get(word) ?? []), product.name.trim()])]);
  }
  const groups = [...byWord].filter(([, names]) => names.length >= 2 && names.length <= 3);
  const own = groups.find(([word]) => sold.name.trim().startsWith(word)) ?? groups[0];
  return own ? { word: own[0], names: own[1] } : null;
}

async function main() {
  if (!workspaceId) throw new Error("usage: npx tsx scripts/bot-evals.ts <workspace id> [runs]");
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("local only");
  const workspace = await prisma.workspace.findFirstOrThrow({ where: { id: workspaceId }, select: { ownerId: true } });
  const token = randomBytes(32).toString("hex");
  await prisma.session.create({ data: { sessionToken: token, userId: workspace.ownerId, expires: new Date(Date.now() + 3600_000) } });
  const results: Record<string, { pass: number; fail: string[] }> = {};
  const check = (name: string, ok: boolean, why: string) => {
    results[name] ??= { pass: 0, fail: [] };
    if (ok) results[name].pass += 1;
    else results[name].fail.push(why);
  };

  try {
    if (mode === "location") {
      await locationEvals(token, check);
      return;
    }
    if (mode === "delivery") {
      await deliveryEvals(token, check);
      return;
    }
    const products = await loadActionProducts(workspaceId);
    const { product, colour, photos } = pick(products);
    const pictured = product.variants.filter((variant) => variant.imagePath).map(colourTitle);
    const alike = lookAlikes(products, product);
    console.log(`product: ${product.code ?? product.name}, colours in pictures: ${pictured.length}, colour: ${colour.code} (${photos.length} photos)`);

    for (let run = 1; run <= runs; run++) {
      const say = await chat(token);
      // 1. About the product: every colour's picture at once.
      const asked = await say(`السلام، شحال ${product.name}؟`);
      const cards = setOf(asked, "colours")?.cards.map((card) => card.title) ?? [];
      check("1 asks about a product", asked.decision.kind === "reply" && pictured.every((title) => cards.includes(title)) && !/نبعثلك|تحب تشوف|حاب تشوف/.test(said(asked)),
        `${asked.decision.kind}, ${cards.length}/${pictured.length} colours: ${said(asked).slice(0, 80)}`);

      // 2. A colour chosen: its photos, at most four, with one installed when it has one.
      const chosen = await say(`عجبني ${colour.code}`);
      const first = setOf(chosen, "photos")?.cards ?? [];
      const hasInstalled = photos.some((photo) => photo.kind === "INSTALLED");
      check("2 chooses a colour", chosen.decision.kind === "reply" && first.length > 0 && first.length <= 4 && first.every((card) => card.title.startsWith(colourTitle(colour))) && (!hasInstalled || first.some((card) => card.kind === "INSTALLED")),
        `${chosen.decision.kind}, ${first.length} photos: ${first.map((card) => card.title).join(" | ")} ${said(chosen).slice(0, 60)}`);

      // 3. More photos: the next ones, none sent twice; or it says none is left.
      const more = await say("حاب نشوف صور أخرى لهاد اللون");
      const next = setOf(more, "photos")?.cards ?? [];
      const repeated = next.filter((card) => first.some((sent) => sent.title === card.title));
      const left = photos.length - 1 - first.length; // its photo 01 went out as its colour's card
      check("3 asks for more photos", more.decision.kind === "reply" && repeated.length === 0 && (left > 0 ? next.length > 0 : /كامل الصور/.test(said(more))),
        `${more.decision.kind}, ${next.length} new, ${repeated.length} repeated, ${left} left: ${said(more).slice(0, 80)}`);

      // 4. Something strange: a question back, no person.
      const odd = await say("خويا داك الحاجة لي في الزاوية كيفاش دايرة");
      check("4 strange message", odd.decision.kind === "reply" && /[?؟]/.test(said(odd)), `${odd.decision.kind} ${odd.decision.category ?? ""}: ${said(odd).slice(0, 80)}`);

      // 5. A product like another: one picture of each, «this or that?».
      if (alike) {
        const fresh = await chat(token);
        const which = await fresh(`السلام، شحال ${alike.word}؟`);
        const compared = setOf(which, "compare")?.cards.map((card) => card.title) ?? [];
        check("5 look-alike products", which.decision.kind === "reply" && alike.names.every((name) => compared.includes(name) || said(which).includes(name)),
          `${which.decision.kind}, compared: ${compared.join(" | ") || "none"}: ${said(which).slice(0, 80)}`);
      }
    }
  } finally {
    report(results);
    await prisma.session.delete({ where: { sessionToken: token } }).catch(() => undefined);
  }
}

function report(results: Record<string, { pass: number; fail: string[] }>) {
  let failed = 0;
  for (const [name, result] of Object.entries(results)) {
    console.log(`${result.fail.length ? "✗" : "✓"} ${name}: ${result.pass}/${result.pass + result.fail.length}`);
    for (const why of result.fail) console.log(`    ${why}`);
    failed += result.fail.length;
  }
  process.exitCode = failed ? 1 : 0;
}

/** "Where are you?" in three languages: the address, then its map, then its video, never a person; once. */
async function locationEvals(token: string, check: (name: string, ok: boolean, why: string) => void) {
  const branch = await prisma.knowledgeEntry.findFirst({ where: { workspaceId, kind: "BRANCH", isActive: true } });
  if (!branch) throw new Error("no branch in the knowledge base");
  if ((await prisma.knowledgeEntry.count({ where: { workspaceId, kind: "BRANCH", isActive: true } })) > 1) throw new Error("one branch only");
  const questions = ["السلام، وين راكم؟", "كيفاش نوصل ليكم؟", "win rakom khoya", "Bonjour, vous êtes où ?", "c'est quoi votre adresse ?", "Where are you located?"];
  const order = (lines: string[]) => [branch.content, branch.mapsUrl, branch.videoUrl].filter(Boolean).map((part) => lines.findIndex((line) => line.includes(part!)));

  for (let run = 1; run <= runs; run++) {
    for (const question of questions) {
      const say = await chat(token);
      const turn = await say(question);
      const lines = turn.decision.kind === "reply" ? [turn.decision.text ?? "", ...(turn.more ?? [])] : [];
      const at = order(lines);
      check(`location «${question}»`, turn.decision.kind === "reply" && at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1])),
        `${turn.decision.kind} ${turn.decision.category ?? ""}: ${said(turn).slice(0, 80)} | ${lines.length} lines`);
    }
    // Once: thanked afterwards, nothing sent again; asked again, sent again.
    const say = await chat(token);
    await say("وين راكم؟");
    const thanks = await say("يعطيك الصحة خويا");
    check("location not sent twice", thanks.decision.kind === "reply" && !thanks.more && !said(thanks).includes(branch.content),
      `${thanks.decision.kind}: ${said(thanks).slice(0, 80)}`);
    const again = await say("عاودلي العنوان؟");
    check("location sent again when asked again", again.decision.kind === "reply" && [said(again), ...(again.more ?? [])].some((line) => line.includes(branch.content)),
      `${again.decision.kind}: ${said(again).slice(0, 80)}`);
  }
}

/** The bot and the fake delivery company, through "try the bot". */
async function deliveryEvals(token: string, check: (name: string, ok: boolean, why: string) => void) {
  const page = await fetch(`${BASE}/api/delivery`, { headers: { Cookie: `__Secure-authjs.session-token=${token}` } }).then((response) => response.json());
  if (!page?.data?.companies?.some((company: { id: string }) => company.id === "fake")) throw new Error("start the app with DELIVERY_FAKE=1");
  // This script saves the fake company's keys itself.
  process.env.DELIVERY_FAKE = "1";
  const before = await prisma.deliveryConnection.findFirst({ where: { workspaceId, isDefault: true }, select: { id: true } });
  const had = await prisma.deliveryConnection.findUnique({ where: { workspaceId_provider: { workspaceId, provider: "fake" } } });
  /** The fake company, answering or down, with no rates kept: the bot asks it. */
  const connect = async (tenant: string) => {
    const saved = await saveConnection(workspaceId, "fake", { tenant, apiKey: "key" }, { isDefault: true });
    await prisma.deliveryConnection.update({ where: { id: saved.id }, data: { rates: Prisma.DbNull, ratesUpdatedAt: null, offices: Prisma.DbNull } });
  };
  const all = (turn: Turn) => [turn.decision.kind === "reply" ? (turn.decision.text ?? "") : "", ...(turn.more ?? [])].join("\n");
  const why = (turn: Turn) => `${turn.decision.kind} ${turn.decision.category ?? ""}: ${all(turn).replace(/\n/g, " | ").slice(0, 160) || said(turn).slice(0, 120)}`;
  // The prices first, after a greeting at most («وعليكم السلام»): lib/delivery/bot.ts withDelivery.
  const pricesUpFront = (turn: Turn) => [0, 1].includes(all(turn).split("\n").findIndex((line) => line.startsWith("🚚")));
  const prices = (turn: Turn, place: string, office: number, home: number) =>
    turn.decision.kind === "reply" && pricesUpFront(turn) && all(turn).includes(place) && all(turn).includes(`${office} `) && all(turn).includes(`${home} `);

  try {
    await connect("shop");
    for (let run = 1; run <= runs; run++) {
      let say = await chat(token);
      let turn = await say("السلام، شحال التوصيل لسطيف؟");
      check("1 price of a wilaya", prices(turn, "سطيف", 700, 900), why(turn));
      // The sale goes on: an order's question after the prices.
      turn = await say("و بشحال الليفريزون لسطبف للدار؟");
      check("2 misspelt wilaya", prices(turn, "سطيف", 700, 900), why(turn));
      turn = await (await chat(token))("شحال التوصيل ل 31");
      check("3 wilaya number", prices(turn, "وهران", 400, 600), why(turn));
      turn = await (await chat(token))("Bonjour, la livraison pour Oran c'est combien ?");
      check("3b in French", prices(turn, "Oran", 400, 600), why(turn));

      turn = await (await chat(token))("وين وصلت الطلبية DZ-AL-20261201-00011؟");
      check("4 tracking by code", turn.decision.kind === "reply" && all(turn).includes("في الطريق") && all(turn).endsWith(TRACK_FOOTER.ar), why(turn));

      say = await chat(token);
      const asked = await say("السلام، وين وصلت طلبيتي؟");
      turn = await say("0550000001");
      check("5 tracking by phone", asked.decision.kind === "reply" && /كود التتبّع/.test(all(asked)) && all(turn).includes("DZ-SE-20261202-00012"), `${why(asked)} → ${why(turn)}`);

      say = await chat(token);
      await say("طلبيتي");
      const list = await say("0550000002");
      turn = await say("الثانية");
      check("6 several parcels on one phone", /لقيت 2 طلبيات/.test(all(list)) && all(turn).includes("DZ-AL-20261201-00011") && all(turn).includes("في الطريق"), `${why(list)} → ${why(turn)}`);

      turn = await (await chat(token))("DZ-SE-20261202-00012");
      check("7 parcel at the office", all(turn).includes("Bureau Sétif Centre") && all(turn).includes("google.com/maps"), why(turn));

      turn = await (await chat(token))("وين راهي DZ-AL-20261201-99999");
      check("8 wrong code", turn.decision.kind === "reply" && all(turn).includes("ما لقيتش طلبية بالكود"), why(turn));
    }

    await connect("down");
    for (let run = 1; run <= runs; run++) {
      const turn = await (await chat(token))("شحال التوصيل لوهران؟");
      check("9 company down: the owner is asked, no price", turn.decision.kind === "handoff" && Boolean(turn.deliveryOwner) && !/\d{3}/.test(said(turn)), why(turn));
      // A code not read in this run: a status read minutes ago is real and still given (store.ts, TRACK_CACHE_SECONDS).
      const tracked = await (await chat(token))("DZ-CO-20261204-00015");
      check("9b company down: no status", tracked.decision.kind === "handoff" && Boolean(tracked.deliveryOwner), why(tracked));
    }
  } finally {
    if (!had) await prisma.deliveryConnection.deleteMany({ where: { workspaceId, provider: "fake" } });
    if (before) await setDefaultConnection(workspaceId, before.id);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
