/**
 * The catalog link's shared list on a real PostgreSQL, through the real route
 * handlers: the six-digit code and what a wrong one costs, the same list from
 * two phones, a save that never overwrites someone else's in silence, what the
 * list holds (products, and nothing else of the brand), a change to an
 * approved product that waits for review, and what the link may delete.
 * Skipped unless TEST_DATABASE_URL points at a disposable database; runs in a
 * schema it drops at the end.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import sharp from "sharp";
import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../app/generated/prisma/client";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../../app/generated/prisma/client").PrismaClient,
  userId: "agency" as string | null,
  redis: new Map<string, string>(),
}));

vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUserId: async () => state.userId,
  auth: async () => (state.userId ? { user: { id: state.userId } } : null),
}));
vi.mock("@/lib/catalog/intake/alert", () => ({
  sendCatalogAlert: async () => undefined,
  catalogAlertTargets: async () => ({ brand: false, owner: false }),
}));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => {
    const redis = {
      async get(key: string) {
        return state.redis.get(key) ?? null;
      },
      async ttl(key: string) {
        return state.redis.has(key) ? 900 : -2;
      },
      async del(key: string) {
        return state.redis.delete(key) ? 1 : 0;
      },
      async set(key: string, value: string) {
        if (state.redis.has(key)) return null;
        state.redis.set(key, value);
        return "OK";
      },
      async eval(...args: unknown[]) {
        const [key, mine] = args.slice(2) as [string, string];
        if (state.redis.get(key) !== mine) return 0;
        state.redis.delete(key);
        return 1;
      },
      multi: () => {
        const work: (() => number)[] = [];
        const chain = {
          incr(key: string) {
            work.push(() => {
              const next = Number(state.redis.get(key) ?? 0) + 1;
              state.redis.set(key, String(next));
              return next;
            });
            return chain;
          },
          expire() {
            work.push(() => 1);
            return chain;
          },
          async exec() {
            return work.map((run) => [null, run()]);
          },
        };
        return chain;
      },
    };
    return redis;
  },
}));

import { approveDraft, mergeDraft } from "../../lib/catalog/drafts";
import { createCatalogLink, setCatalogLinkPin } from "../../lib/catalog/intake/links";
import { listReviewDrafts } from "../../lib/catalog/intake/review";
import { cardIdOfProduct } from "../../lib/catalog/intake/shared";
import { blankProduct } from "../../lib/catalog/intake/client/state";
import { createProduct, productInputSchema } from "../../lib/catalog/products";
import { pruneOrphanImages } from "../../lib/facebook/maintenance";
import { POST as imagesPost } from "../../app/api/public/catalog/[token]/images/route";
import { POST as submitPost } from "../../app/api/public/catalog/[token]/submit/route";
import { POST as pinPost } from "../../app/api/public/catalog/[token]/pin/route";
import { GET as listGet } from "../../app/api/public/catalog/[token]/list/route";
import { DELETE as cardDelete, PUT as cardPut } from "../../app/api/public/catalog/[token]/cards/[clientId]/route";
import { POST as linkPost } from "../../app/api/agency/workspaces/[id]/catalog-link/route";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "prisma", "migrations");
const schema = `catalog_shared_${randomBytes(4).toString("hex")}`;
let sql: Client;

const PIN = "482915";
const ids = { brandA: "", brandB: "" };
const tokens = { A: "", B: "" };
let pass = "";
let ipCounter = 0;
const freshIp = () => `10.30.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
const rnd = () => randomBytes(5).toString("hex");
const tokenOf = (url: string) => url.split("/").pop()!;
const api = (token: string, rest: string) => `http://localhost/api/public/catalog/${token}/${rest}`;

type Card = { clientId: string; version: number; sentVersion: number | null; group: string; pending?: boolean; data: Record<string, unknown>; current?: string };

async function givePin(token: string, pin: string, ip = freshIp()) {
  const response = await pinPost(
    new NextRequest(api(token, "pin"), { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify({ pin }) }),
    { params: Promise.resolve({ token }) }
  );
  return { response, body: (await response.json()) as { ok?: boolean; pass?: string; error?: string; left?: number } };
}

async function list(token: string, withPass: string | null = pass) {
  const response = await listGet(
    new NextRequest(api(token, "list"), { headers: { "x-forwarded-for": freshIp(), ...(withPass ? { "x-catalog-pass": withPass } : {}) } }),
    { params: Promise.resolve({ token }) }
  );
  return { response, body: (await response.json()) as { ok?: boolean; error?: string; cards: Card[] } };
}

const cardOf = async (clientId: string) => (await list(tokens.A)).body.cards.find((card) => card.clientId === clientId);

async function save(clientId: string, base: number, data: Record<string, unknown>, extra: Record<string, unknown> = {}, token = tokens.A, withPass = pass) {
  const response = await cardPut(
    new NextRequest(api(token, `cards/${clientId}`), {
      method: "PUT",
      headers: { "x-forwarded-for": freshIp(), "x-catalog-pass": withPass },
      body: JSON.stringify({ base, data, ...extra }),
    }),
    { params: Promise.resolve({ token, clientId }) }
  );
  return { response, body: (await response.json()) as { ok?: boolean; error?: string; version?: number; data?: Record<string, unknown> } };
}

async function remove(clientId: string) {
  const response = await cardDelete(
    new NextRequest(api(tokens.A, `cards/${clientId}`), { method: "DELETE", headers: { "x-forwarded-for": freshIp(), "x-catalog-pass": pass } }),
    { params: Promise.resolve({ token: tokens.A, clientId }) }
  );
  return { response, body: (await response.json()) as { ok?: boolean; error?: string } };
}

async function photo(color: string): Promise<string> {
  const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).jpeg().toBuffer();
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], "photo.jpg", { type: "image/jpeg" }));
  const response = await imagesPost(
    new NextRequest(api(tokens.A, "images"), { method: "POST", body: form, headers: { "x-forwarded-for": freshIp() } }),
    { params: Promise.resolve({ token: tokens.A }) }
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function send(products: Record<string, unknown>[], versions: Record<string, number>) {
  const response = await submitPost(
    new NextRequest(api(tokens.A, "submit"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
      body: JSON.stringify({ sendId: `s${rnd()}`, locale: "ar", products, versions }),
    }),
    { params: Promise.resolve({ token: tokens.A }) }
  );
  return (await response.json()) as { ok?: boolean; error?: string; results: { clientId: string; status: string }[] };
}

/** A card as a phone holds it. */
const card = (clientId: string, fields: Record<string, unknown> = {}) => ({ ...blankProduct(clientId, 1), name: `Product ${clientId}`, ...fields });

describe.skipIf(!databaseUrl)("The catalog link's shared list on PostgreSQL", () => {
  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= "0123456789abcdef".repeat(4);
    sql = new Client({ connectionString: databaseUrl });
    await sql.connect();
    await sql.query(`CREATE SCHEMA "${schema}"`);
    await sql.query(`SET search_path TO "${schema}"`);
    for (const dir of readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()) {
      await sql.query(readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8"));
    }
    state.db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }, { schema }) });
    await state.db.user.create({ data: { id: "agency", email: "agency@test.dev" } });
    ids.brandA = (await state.db.workspace.create({ data: { name: "Nova Deco", ownerId: "agency" } })).id;
    ids.brandB = (await state.db.workspace.create({ data: { name: "Other Brand", ownerId: "agency" } })).id;
    for (const workspaceId of Object.values(ids)) {
      await state.db.workspaceMember.create({ data: { workspaceId, userId: "agency", role: "OWNER" } });
    }
  }, 60_000);

  afterAll(async () => {
    await state.db?.$disconnect();
    if (sql) {
      await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    }
  });

  beforeEach(async () => {
    const db = state.db;
    state.redis.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await db.catalogCard.deleteMany({});
    await db.productVariant.updateMany({ data: { imageId: null } });
    await db.product.updateMany({ data: { mainImageId: null } });
    await db.productImage.deleteMany({});
    await db.productVariant.deleteMany({});
    await db.product.deleteMany({});
    await db.catalogLink.deleteMany({});
    tokens.A = tokenOf((await createCatalogLink(ids.brandA, "Nova Deco", "agency")).url);
    tokens.B = tokenOf((await createCatalogLink(ids.brandB, "Other Brand", "agency")).url);
    await setCatalogLinkPin(ids.brandA, PIN);
    pass = (await givePin(tokens.A, PIN)).body.pass!;
  });

  describe("the code", () => {
    it("a link without a code has no shared list at all", async () => {
      expect((await givePin(tokens.B, PIN)).response.status).toBe(404);
      expect((await list(tokens.B, pass)).response.status).toBe(404);
      expect((await save("aaaaaa", 0, card("aaaaaa"), {}, tokens.B)).response.status).toBe(404);
    });

    it("is set from the dashboard, which never gives it back", async () => {
      const response = await linkPost(
        new NextRequest(`http://localhost/api/agency/workspaces/${ids.brandB}/catalog-link`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "pin", pin: "135790" }),
        }),
        { params: Promise.resolve({ id: ids.brandB }) }
      );
      const text = await response.text();
      expect(JSON.parse(text).link.hasPin).toBe(true);
      expect(text).not.toContain("135790");
      expect(JSON.stringify(await state.db.catalogLink.findUniqueOrThrow({ where: { workspaceId: ids.brandB } }))).not.toContain("135790");
      expect((await givePin(tokens.B, "135790")).body.ok).toBe(true);
      // Taken away: the list is gone again.
      await setCatalogLinkPin(ids.brandB, null);
      expect((await givePin(tokens.B, "135790")).response.status).toBe(404);
    });

    it("opens the list only with the pass of the right code, and a new code closes it again", async () => {
      expect((await list(tokens.A, null)).response.status).toBe(401);
      expect((await list(tokens.A, "x".repeat(43))).body.error).toBe("pin_required");
      expect((await list(tokens.A)).response.status).toBe(200);
      const wrong = await givePin(tokens.A, "000000");
      expect(wrong.response.status).toBe(403);
      expect(wrong.body).toEqual({ error: "wrong_pin", left: 4 });
      await setCatalogLinkPin(ids.brandA, "111222");
      expect((await list(tokens.A)).body.error).toBe("pin_required");
      expect((await list(tokens.A, (await givePin(tokens.A, "111222")).body.pass!)).response.status).toBe(200);
    });

    it("closes the code to an address after five wrong tries, and to no one else", async () => {
      const ip = freshIp();
      for (let i = 0; i < 5; i += 1) expect((await givePin(tokens.A, "000000", ip)).response.status).toBe(403);
      const blocked = await givePin(tokens.A, PIN, ip);
      expect(blocked.response.status).toBe(429);
      expect(blocked.body.error).toBe("pin_blocked");
      expect(Number(blocked.response.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await givePin(tokens.A, PIN)).body.ok).toBe(true);
      // A phone that already has the pass is not asked anything.
      expect((await list(tokens.A)).response.status).toBe(200);
    });

    it("the pass of one brand opens nothing of another", async () => {
      await setCatalogLinkPin(ids.brandB, PIN);
      expect((await list(tokens.B, pass)).body.error).toBe("pin_required");
    });
  });

  describe("the same list from two phones", () => {
    it("shows the second phone what the first saved, and never overwrites a save in silence", async () => {
      expect((await save("draft01", 0, card("draft01", { price: "6000" }))).body).toEqual({ ok: true, version: 1 });
      const seen = await cardOf("draft01");
      expect(seen).toMatchObject({ version: 1, sentVersion: null, group: "draft", data: { name: "Product draft01", price: "6000" } });
      // The second phone saves on what it saw.
      expect((await save("draft01", 1, card("draft01", { price: "6200" }))).body).toEqual({ ok: true, version: 2 });
      // The first one still builds on version 1: refused, with the card as it is now.
      const late = await save("draft01", 1, card("draft01", { price: "6000", material: "pvc" }));
      expect(late.response.status).toBe(409);
      expect(late.body).toMatchObject({ error: "conflict", version: 2, data: { price: "6200" } });
      expect((await cardOf("draft01"))!.data.price).toBe("6200");
      // Merged on the phone and saved on the new version.
      expect((await save("draft01", 2, card("draft01", { price: "6200", material: "pvc" }))).body.version).toBe(3);
      // The same card again changes nothing.
      expect((await save("draft01", 3, card("draft01", { price: "6200", material: "pvc" }))).body.version).toBe(3);
    });

    it("keeps only a card: phone-only marks and anything that is not a server photo are dropped", async () => {
      const ref = await photo("#112233");
      await save("draft02", 0, { ...card("draft02", { photos: [ref, "plocalblob1"] }), sent: { hash: "x" }, failed: true, extra: "<script>" });
      const data = (await cardOf("draft02"))!.data;
      expect(data.photos).toEqual([ref]);
      expect(Object.keys(data)).not.toEqual(expect.arrayContaining(["sent", "failed", "extra", "ac", "sync"]));
      expect((await save("bad id!", 0, card("draft02"))).response.status).toBe(400);
      expect((await save("draft03", 0, { ...card("draft03"), description: "x".repeat(70_000) })).response.status).toBe(413);
    });
  });

  describe("what the list holds", () => {
    it("the brand's live products as cards, and nothing else of the brand", async () => {
      const made = await createProduct(
        ids.brandA,
        productInputSchema.parse({
          name: "بديل الرخام",
          code: "88021",
          price: "6000",
          description: "السمك 3 مم",
          strengths: ["ضد الرطوبة"],
          category: "ديكور حيط",
          variants: [{ code: "24", name: "رمادي" }],
          objections: [{ question: "واش يتغسل؟", answer: "إيه" }],
        })
      );
      if (!made.ok) throw new Error("not made");
      const image = await photo("#445566");
      await state.db.productImage.updateMany({ where: { publicId: image }, data: { productId: made.product.id } });
      await createProduct(ids.brandA, productInputSchema.parse({ name: "Archived one", status: "ARCHIVED" }));
      await createProduct(ids.brandA, productInputSchema.parse({ name: "A draft from a post", status: "DRAFT" }));
      await createProduct(ids.brandB, productInputSchema.parse({ name: "Another brand's" }));

      const { response, body } = await list(tokens.A);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(Object.keys(body).sort()).toEqual(["cards", "ok"]);
      expect(body.cards).toHaveLength(1);
      const [only] = body.cards;
      expect(only).toMatchObject({
        clientId: cardIdOfProduct(made.product.id),
        version: 0,
        sentVersion: null,
        group: "approved",
        data: {
          name: "بديل الرخام",
          price: "6000",
          photos: [image],
          category: "wall_decor",
          availability: "in_stock",
          colours: [{ code: "24", name: "رمادي" }],
          faq: [{ question: "واش يتغسل؟", answer: "إيه" }],
        },
      });
      expect(only.current).toContain("السمك 3 مم");
      expect(only.current).toContain("ضد الرطوبة");
      expect(Object.keys(only).sort()).toEqual(["clientId", "current", "data", "group", "sentVersion", "version"]);
      // No id of the brand or of its rows, and not the product's code.
      const text = JSON.stringify(body);
      for (const secret of [ids.brandA, made.product.id, "88021"]) expect(text).not.toContain(secret);
    });

    it("moves a card from the drafts to the review, then to the brand's products", async () => {
      const ref = await photo("#778899");
      await save("flow01", 0, card("flow01", { photos: [ref] }));
      const sent = await send([{ clientId: "flow01", name: "Product flow01", photos: [ref] }], { flow01: 1 });
      expect(sent.results).toEqual([expect.objectContaining({ clientId: "flow01", status: "created" })]);
      expect(await cardOf("flow01")).toMatchObject({ group: "waiting", version: 1, sentVersion: 1 });
      const draft = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA, status: "DRAFT" } });
      expect((await approveDraft(ids.brandA, draft.id)).ok).toBe(true);
      expect(await cardOf("flow01")).toMatchObject({ group: "approved", sentVersion: 1 });
      // A change after that is a card ahead of what was sent, until it is sent.
      await save("flow01", 1, card("flow01", { photos: [ref], price: "900" }));
      expect(await cardOf("flow01")).toMatchObject({ group: "approved", version: 2, sentVersion: 1 });
      const again = await send([{ clientId: "flow01", name: "Product flow01", photos: [ref], price: "900" }], { flow01: 2 });
      expect(again.results[0].status).toBe("revision");
      // It stays one of the brand's products: its edit is what waits.
      expect(await cardOf("flow01")).toMatchObject({ group: "approved", pending: true, version: 2, sentVersion: 2 });
      // The approved card was not touched.
      expect((await state.db.product.findUniqueOrThrow({ where: { id: draft.id } })).price).toBeNull();
    });

    it("lists what another phone sent before the list existed, and takes that phone's card when it comes", async () => {
      const ref = await photo("#a1b2c3");
      await send([{ clientId: "old001", name: "Sent long ago", photos: [ref], price: "1500" }], {});
      expect(await cardOf("old001")).toMatchObject({ version: 0, group: "waiting", data: { name: "Sent long ago", price: "1500" } });
      // The phone that made it uploads the card it kept, saying it was sent as it is.
      await save("old001", 0, card("old001", { name: "Sent long ago", photos: [ref], price: "1500", material: "pvc" }), { sent: true });
      expect(await cardOf("old001")).toMatchObject({ version: 1, sentVersion: 1, group: "waiting", data: { material: "pvc" } });
    });
  });

  describe("a change to a product the link did not make", () => {
    it("waits for review as a changed version of that product, and merging adds only what is new", async () => {
      const made = await createProduct(ids.brandA, productInputSchema.parse({ name: "بديل الزجاج", price: "4000" }));
      if (!made.ok) throw new Error("not made");
      const old = await photo("#101010");
      await state.db.productImage.updateMany({ where: { publicId: old }, data: { productId: made.product.id } });
      const clientId = cardIdOfProduct(made.product.id);
      const opened = (await cardOf(clientId))!;
      expect(opened.data.photos).toEqual([old]);

      const added = await photo("#fafafa");
      expect((await save(clientId, 0, { ...opened.data, photos: [old, added] })).body.version).toBe(1);
      expect(await cardOf(clientId)).toMatchObject({ group: "approved", version: 1, sentVersion: null });
      const sent = await send([{ clientId, name: "بديل الزجاج", price: "4000", photos: [old, added] }], { [clientId]: 1 });
      expect(sent.results[0].status).toBe("revision");
      expect(await cardOf(clientId)).toMatchObject({ group: "approved", pending: true, sentVersion: 1 });

      // The product itself is as it was: one photo, still live.
      expect(await state.db.product.findUniqueOrThrow({ where: { id: made.product.id } })).toMatchObject({ status: "ACTIVE", price: "4000" });
      expect(await state.db.productImage.count({ where: { productId: made.product.id } })).toBe(1);
      const [draft] = await listReviewDrafts(ids.brandA);
      expect(draft).toMatchObject({ isRevision: true, approved: { id: made.product.id, name: "بديل الزجاج" } });
      expect(draft.images).toHaveLength(2);

      expect((await mergeDraft(ids.brandA, draft.id, made.product.id)).ok).toBe(true);
      // Its own photo is not there twice: only the new one came.
      expect(await state.db.productImage.count({ where: { productId: made.product.id } })).toBe(2);
      expect(await cardOf(clientId)).toMatchObject({ group: "approved" });
      expect((await cardOf(clientId))?.pending).toBeUndefined();
    });
  });

  describe("what the link may delete", () => {
    it("a draft that was never sent, and never a product", async () => {
      const ref = await photo("#333333");
      await save("gone01", 0, card("gone01"));
      expect((await remove("gone01")).body).toEqual({ ok: true });
      expect(await cardOf("gone01")).toBeUndefined();
      // Gone already: the same answer.
      expect((await remove("gone01")).body).toEqual({ ok: true });

      await save("kept01", 0, card("kept01", { photos: [ref] }));
      await send([{ clientId: "kept01", name: "Product kept01", photos: [ref] }], { kept01: 1 });
      const refused = await remove("kept01");
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe("sent");
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);

      // Refused by the reviewer: the card is a draft again, to send again or to delete.
      await state.db.product.deleteMany({ where: { workspaceId: ids.brandA } });
      expect(await cardOf("kept01")).toMatchObject({ group: "draft", sentVersion: null });
      expect((await remove("kept01")).body).toEqual({ ok: true });
    });

    it("an unsent change to a live product goes, the product stays", async () => {
      const made = await createProduct(ids.brandA, productInputSchema.parse({ name: "Live one" }));
      if (!made.ok) throw new Error("not made");
      const clientId = cardIdOfProduct(made.product.id);
      await save(clientId, 0, card(clientId, { name: "Live one, renamed by mistake" }));
      expect((await remove(clientId)).body).toEqual({ ok: true });
      expect(await cardOf(clientId)).toMatchObject({ version: 0, group: "approved", data: { name: "Live one" } });
      expect(await state.db.product.count({ where: { id: made.product.id, status: "ACTIVE" } })).toBe(1);
    });
  });

  it("the daily cleanup leaves a photo a card uses, and takes one nothing uses", async () => {
    const used = await photo("#aa0000");
    const unused = await photo("#00aa00");
    await save("photo01", 0, card("photo01", { photos: [used] }));
    expect(await pruneOrphanImages(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000))).toBe(1);
    expect(await state.db.productImage.count({ where: { publicId: used } })).toBe(1);
    expect(await state.db.productImage.count({ where: { publicId: unused } })).toBe(0);
  });
});
