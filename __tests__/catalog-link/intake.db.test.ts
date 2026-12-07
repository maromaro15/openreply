/**
 * The catalog link end to end on a real PostgreSQL, through the real route
 * handlers: the secret link and what it never reveals, photos re-encoded and
 * stored as orphans, products saved as drafts (never live), a re-send that
 * changes nothing twice, an approved card that is never overwritten, codes
 * given and refused, every query kept inside the link's brand, the alert, the
 * agency's link route and "approve all". Skipped unless TEST_DATABASE_URL
 * points at a disposable database; runs in a schema it drops at the end.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import sharp from "sharp";
import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../app/generated/prisma/client";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../../app/generated/prisma/client").PrismaClient,
  userId: null as string | null,
  cookie: undefined as string | undefined,
  redisDown: false,
  counts: new Map<string, number>(),
  keys: new Map<string, string>(),
  telegram: [] as { token: string; chatId: string; text: string; ok: boolean }[],
  telegramFails: new Set<string>(),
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
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "openreply-workspace" && state.cookie ? { name, value: state.cookie } : undefined),
    set: () => {},
  }),
}));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => ({
    async set(key: string, value: string) {
      if (state.redisDown) throw new Error("ECONNREFUSED");
      if (state.keys.has(key)) return null;
      state.keys.set(key, value);
      return "OK";
    },
    async eval(...args: unknown[]) {
      const [key, mine] = args.slice(2) as [string, string];
      if (state.keys.get(key) !== mine) return 0;
      state.keys.delete(key);
      return 1;
    },
    multi: () => {
      let key = "";
      const chain = {
        incr(k: string) {
          key = k;
          return chain;
        },
        expire() {
          return chain;
        },
        async exec() {
          if (state.redisDown) throw new Error("ECONNREFUSED");
          const next = (state.counts.get(key) ?? 0) + 1;
          state.counts.set(key, next);
          return [[null, next], [null, 1]];
        },
      };
      return chain;
    },
  }),
}));

import { saveTelegramBot, createRecipient } from "../../lib/alerts/settings";
import { createAttribute } from "../../lib/catalog/attributes";
import { approveDraft, readDraftNote } from "../../lib/catalog/drafts";
import { loadCatalogForBot } from "../../lib/catalog/bot";
import { cardDescription, noFacts } from "../../lib/catalog/facts";
import { catalogAlertTargets, sendCatalogAlert } from "../../lib/catalog/intake/alert";
import { enterUpload } from "../../lib/catalog/intake/image";
import { updateProduct, productInputSchema } from "../../lib/catalog/products";
import { createCatalogLink, resolveCatalogLink, rotateCatalogLink, setCatalogLinkEnabled } from "../../lib/catalog/intake/links";
import { listReviewDrafts } from "../../lib/catalog/intake/review";
import { getWorkspaceSummaries } from "../../lib/agency/workspaces";
import { POST as imagesPost } from "../../app/api/public/catalog/[token]/images/route";
import { POST as submitPost } from "../../app/api/public/catalog/[token]/submit/route";
import { GET as linkGet, POST as linkPost } from "../../app/api/agency/workspaces/[id]/catalog-link/route";
import { GET as draftsGet } from "../../app/api/catalog/intake/drafts/route";
import { POST as approveAllPost } from "../../app/api/catalog/intake/approve-all/route";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "prisma", "migrations");
const schema = `catalog_link_${randomBytes(4).toString("hex")}`;
let sql: Client;

const BOT_TOKEN = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi_-123";
const ids = { home: "", brandA: "", brandB: "" };
const tokens = { A: "", B: "" };
let ipCounter = 0;
const freshIp = () => `10.20.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
const rnd = () => randomBytes(5).toString("hex");

const jpeg = (color: string, width = 40, height = 30) =>
  sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();

const tokenOf = (url: string) => url.split("/").pop()!;
const props = (token: string) => ({ params: Promise.resolve({ token }) });

async function upload(token: string, bytes: Buffer | string = "#336699", name = "photo.jpg", ip = freshIp()) {
  const file = typeof bytes === "string" ? await jpeg(bytes) : bytes;
  const form = new FormData();
  form.append("file", new File([new Uint8Array(file)], name, { type: "image/jpeg" }));
  const request = new NextRequest(`http://localhost/api/public/catalog/${token}/images`, {
    method: "POST",
    body: form,
    headers: { "x-forwarded-for": ip },
  });
  return imagesPost(request, props(token));
}

async function photo(token: string, color = "#336699"): Promise<string> {
  const response = await upload(token, color);
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

type Item = Record<string, unknown>;
type SendBody = {
  ok?: boolean;
  error?: string;
  missing: string[];
  issues: { path: string; message: string }[];
  results: { clientId: string; status: string; code: string | null }[];
};

async function send(token: string, products: Item[], extra: Record<string, unknown> = {}, ip = freshIp()) {
  const request = new NextRequest(`http://localhost/api/public/catalog/${token}/submit`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ sendId: `s${rnd()}`, locale: "ar", products, ...extra }),
  });
  const response = await submitPost(request, props(token));
  return { response, body: (await response.json()) as SendBody };
}

const item = (clientId: string, photos: string[], extra: Item = {}): Item => ({ clientId, name: `Product ${clientId}`, photos, ...extra });

function asUser(userId: string | null, cookie?: string) {
  state.userId = userId;
  state.cookie = cookie;
}

const dashboard = (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method,
    body: init.body,
    headers: { "content-type": "application/json", ...init.headers },
  });

describe.skipIf(!databaseUrl)("The catalog link on PostgreSQL", () => {
  beforeAll(async () => {
    // The media files the save writes (pictures adopted into the media section) go to a throwaway folder.
    process.env.MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "media-test-"));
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
    const db = state.db;
    for (const [id, email] of [
      ["agency", "agency@test.dev"],
      ["admin_b", "admin.b@test.dev"],
      ["member_a", "member.a@test.dev"],
      ["viewer_a", "viewer.a@test.dev"],
      ["stranger", "stranger@test.dev"],
    ]) {
      await db.user.create({ data: { id, email } });
    }
    // The owner's home workspace comes first (the oldest), then the brands.
    ids.home = (await db.workspace.create({ data: { name: "Agency home", ownerId: "agency", createdAt: new Date("2026-01-01") } })).id;
    ids.brandA = (await db.workspace.create({ data: { name: "Nova Deco", ownerId: "agency", createdAt: new Date("2026-02-01") } })).id;
    ids.brandB = (await db.workspace.create({ data: { name: "Other Brand", ownerId: "agency", createdAt: new Date("2026-03-01") } })).id;
    for (const workspaceId of Object.values(ids)) {
      await db.workspaceMember.create({ data: { workspaceId, userId: "agency", role: "OWNER" } });
    }
    await db.workspaceMember.create({ data: { workspaceId: ids.brandB, userId: "admin_b", role: "ADMIN" } });
    await db.workspaceMember.create({ data: { workspaceId: ids.brandA, userId: "member_a", role: "MEMBER" } });
    await db.workspaceMember.create({ data: { workspaceId: ids.brandA, userId: "viewer_a", role: "VIEWER" } });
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
    state.counts.clear();
    state.keys.clear();
    state.redisDown = false;
    state.telegram = [];
    state.telegramFails = new Set();
    asUser("agency");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { chat_id: string; text: string };
        const ok = !state.telegramFails.has(body.chat_id);
        state.telegram.push({ token: String(url).split("/bot")[1].split("/")[0], chatId: body.chat_id, text: body.text, ok });
        return new Response(
          JSON.stringify(ok ? { ok: true, result: { message_id: 7 } } : { ok: false, error_code: 400, description: "Bad Request: chat not found" }),
          { status: ok ? 200 : 400 }
        );
      })
    );
    await db.alertDelivery.deleteMany({});
    await db.alertRecipient.deleteMany({});
    await db.alertSettings.deleteMany({});
    await db.productVariant.updateMany({ data: { imageId: null } });
    await db.product.updateMany({ data: { mainImageId: null } });
    await db.productImage.deleteMany({});
    await db.productVariant.deleteMany({});
    await db.product.deleteMany({});
    await db.productAttribute.deleteMany({});
    await db.catalogLink.deleteMany({});
    tokens.A = tokenOf((await createCatalogLink(ids.brandA, "Nova Deco", "agency")).url);
    tokens.B = tokenOf((await createCatalogLink(ids.brandB, "Other Brand", "agency")).url);
  });

  // ─── The link ────────────────────────────────────────────────────────────

  describe("the link", () => {
    it("is found by its token, keeps no clear token, and its prefix comes from the brand name", async () => {
      expect(await resolveCatalogLink(tokens.A)).toEqual({
        linkId: expect.any(String),
        workspaceId: ids.brandA,
        brandName: "Nova Deco",
        codePrefix: "ND",
        pinHash: null,
      });
      const row = await state.db.catalogLink.findUniqueOrThrow({ where: { workspaceId: ids.brandA } });
      expect(JSON.stringify(row)).not.toContain(tokens.A);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("answers null for unknown, malformed, empty and turned-off tokens, and for a rotated-away one", async () => {
      expect(await resolveCatalogLink("x".repeat(43))).toBeNull();
      expect(await resolveCatalogLink("../../etc/passwd")).toBeNull();
      expect(await resolveCatalogLink("")).toBeNull();
      expect(await resolveCatalogLink("a".repeat(5000))).toBeNull();
      await setCatalogLinkEnabled(ids.brandA, false);
      expect(await resolveCatalogLink(tokens.A)).toBeNull();
      await setCatalogLinkEnabled(ids.brandA, true);
      expect(await resolveCatalogLink(tokens.A)).not.toBeNull();
      const rotated = await rotateCatalogLink(ids.brandA);
      expect(await resolveCatalogLink(tokens.A)).toBeNull();
      expect(await resolveCatalogLink(tokenOf(rotated!.url))).toMatchObject({ workspaceId: ids.brandA });
      // A link turned off and then replaced comes back on: it was asked for to be used.
      await setCatalogLinkEnabled(ids.brandA, false);
      const fresh = await rotateCatalogLink(ids.brandA);
      expect(fresh!.enabled).toBe(true);
      expect(await resolveCatalogLink(tokenOf(fresh!.url))).not.toBeNull();
      // The same row: still one link for the brand.
      expect(await state.db.catalogLink.count({ where: { workspaceId: ids.brandA } })).toBe(1);
    });

    it("gives a second create the link that exists", async () => {
      const first = await createCatalogLink(ids.brandA, "Nova Deco", "agency");
      const second = await createCatalogLink(ids.brandA, "Nova Deco", "agency");
      expect(second.url).toBe(first.url);
    });

    it("answers an unknown, an off and a malformed link with the very same 404, for both routes", async () => {
      await setCatalogLinkEnabled(ids.brandB, false);
      const offToken = tokens.B;
      const answers: string[] = [];
      for (const token of ["z".repeat(43), offToken, "not-a-token", "a".repeat(300)]) {
        const submit = () =>
          submitPost(
            new NextRequest(`http://localhost/api/public/catalog/${token}/submit`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
              body: JSON.stringify({ sendId: "sendid0001", locale: "ar", products: [item("aaaaaa", ["A".repeat(32)])] }),
            }),
            props(token)
          );
        for (const call of [() => upload(token), submit]) {
          const response = await call();
          expect(response.status).toBe(404);
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(response.headers.get("set-cookie")).toBeNull();
          answers.push(await response.text());
        }
      }
      expect(new Set(answers.map((text) => text.replace(/\s/g, ""))).size).toBe(1);
      expect(JSON.parse(answers[0])).toEqual({ error: "link_off" });
    });

    it("slows guessing: the 61st unknown token from one address is 429", async () => {
      const ip = "203.0.113.9";
      let last = 0;
      for (let i = 0; i < 61; i += 1) last = (await upload("q".repeat(43), "#000000", "p.jpg", ip)).status;
      expect(last).toBe(429);
    });

    it("refuses with 503 busy, and writes nothing, when the limit counter is down", async () => {
      state.redisDown = true;
      const response = await upload(tokens.A);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "busy" });
      expect(await state.db.productImage.count()).toBe(0);
      const sent = await send(tokens.A, [item("aaaaaa", ["A".repeat(32)])]);
      expect(sent.response.status).toBe(503);
      expect(await state.db.product.count()).toBe(0);
    });

    it("limits the 31st send of a link in an hour (429 with Retry-After)", async () => {
      let last: Response | null = null;
      for (let i = 0; i < 31; i += 1) last = (await send(tokens.A, [item("aaaaaa", ["A".repeat(32)])], {}, freshIp())).response;
      expect(last!.status).toBe(429);
      expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
    });
  });

  // ─── Photos ──────────────────────────────────────────────────────────────

  describe("photos", () => {
    it("stores the re-encoded JPEG as an orphan of the link's brand, with no EXIF, never the original", async () => {
      const original = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#aa5500" } })
        .jpeg()
        .withExif({ IFD0: { ImageDescription: "GPS-MARKER-XYZ" } })
        .toBuffer();
      const response = await upload(tokens.A, original, "../../IMG_0001.jpg");
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = (await response.json()) as { id: string; url: string };
      expect(body.url).toBe(`/api/public/media/${body.id}`);

      const row = await state.db.productImage.findUniqueOrThrow({ where: { publicId: body.id } });
      expect(row).toMatchObject({ workspaceId: ids.brandA, productId: null, mimeType: "image/jpeg", fileName: "IMG_0001.jpg" });
      expect(Buffer.from(row.data).includes(Buffer.from("GPS-MARKER-XYZ"))).toBe(false);
      const meta = await sharp(Buffer.from(row.data)).metadata();
      expect([meta.width, meta.height, meta.exif]).toEqual([1600, 1067, undefined]);
      expect(row.size).toBeLessThan(original.length);
    });

    it("returns the photo it already holds when the same one is sent again", async () => {
      const first = await photo(tokens.A, "#112233");
      const again = await photo(tokens.A, "#112233");
      expect(again).toBe(first);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(1);
    });

    it("keeps each brand's photos apart, even the same picture", async () => {
      const a = await photo(tokens.A, "#445566");
      const b = await photo(tokens.B, "#445566");
      expect(a).not.toBe(b);
      expect((await state.db.productImage.findUniqueOrThrow({ where: { publicId: b } })).workspaceId).toBe(ids.brandB);
    });

    it("tells by the bytes, not the name: HTML, SVG and a script called .jpg are 415, nothing is stored", async () => {
      for (const [content, name] of [
        ["<!doctype html><script>alert(1)</script>", "x.jpg"],
        ["<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", "x.png"],
        ["GIF89a....", "x.jpg"],
        ["", "empty.jpg"],
      ] as const) {
        const response = await upload(tokens.A, Buffer.from(content), name);
        expect(response.status).toBe(415);
        expect(await response.json()).toEqual({ error: "not_an_image" });
      }
      expect(await state.db.productImage.count()).toBe(0);
    });

    it("answers 422 for a HEIC this server cannot decode and for a cut file, and stores nothing", async () => {
      const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64, 1)]);
      expect((await upload(tokens.A, heic, "IMG.HEIC")).status).toBe(422);
      expect((await upload(tokens.A, (await jpeg("#abcdef", 300, 300)).subarray(0, 50))).status).toBe(422);
      expect(await state.db.productImage.count()).toBe(0);
    });

    it("refuses a body over the limit (413) and a request that is not multipart (400)", async () => {
      const big = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/images`, {
        method: "POST",
        body: new Uint8Array(10 * 1024 * 1024 + 70 * 1024),
        headers: { "content-type": "multipart/form-data; boundary=x", "x-forwarded-for": freshIp() },
      });
      expect((await imagesPost(big, props(tokens.A))).status).toBe(413);
      const plain = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/images`, {
        method: "POST",
        body: "hello",
        headers: { "content-type": "text/plain", "x-forwarded-for": freshIp() },
      });
      const response = await imagesPost(plain, props(tokens.A));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("invalid");
    });
  });

  // ─── Sending products ────────────────────────────────────────────────────

  describe("a send", () => {
    it("saves each product as a DRAFT of the link, with its photos, colours, hex and codes, and the bot reads none of it", async () => {
      await createAttribute(ids.brandA, { label: "الطول والعرض (300-cm x 106-cm)", type: "TEXT", unit: null, options: [] });
      const [p1, p2, c1, c2, swatch] = [
        await photo(tokens.A, "#101010"),
        await photo(tokens.A, "#202020"),
        await photo(tokens.A, "#303030"),
        await photo(tokens.A, "#404040"),
        await photo(tokens.A, "#505050"),
      ];
      const { response, body } = await send(tokens.A, [
        item("aaaaaa", [p1, p2], {
          price: "3 500",
          priceUnit: "sqm",
          length: { value: "3", unit: "m" },
          width: { value: "106", unit: "cm" },
          colours: [
            { code: "88021", name: "رمادي", hex: "#AABBCC", photos: [c1, c2] },
            { code: "88022", hex: "#112233", swatch, photos: [] },
          ],
          privateNote: "من عند الجار",
          faq: [{ question: "واش يتغسل؟" }],
        }),
        item("bbbbbb", [p2 === p1 ? p1 : await photo(tokens.A, "#606060")]),
      ]);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(body).toEqual({
        ok: true,
        results: [
          { clientId: "aaaaaa", status: "created", code: "ND-01" },
          { clientId: "bbbbbb", status: "created", code: "ND-02" },
        ],
      });

      const first = await state.db.product.findFirstOrThrow({
        where: { workspaceId: ids.brandA, sourceRef: { endsWith: ":aaaaaa" } },
        include: { variants: { orderBy: { sortOrder: "asc" } }, images: true },
      });
      expect(first).toMatchObject({
        status: "DRAFT",
        source: "CATALOG_LINK",
        code: "ND-01",
        price: "3500",
        available: true,
      });
      expect(first.sourceRef).toMatch(/^catalog:[^:]+:aaaaaa$/);
      // The size has its own fields: the brand's attribute named like it is no longer filled from the link.
      expect(first.attributes).toEqual({});
      // The facts are the card's own fields; the description keeps the shop owner's free text only (none here).
      expect(first).toMatchObject({
        description: null,
        priceUnit: "sqm",
        lengthValue: "3",
        lengthUnit: "m",
        widthValue: "106",
        widthUnit: "cm",
        availability: "in_stock",
      });
      expect(cardDescription({ ...first, colours: first.variants }, { wholesale: false })).toBe(
        "السعر: 3500 دج للمتر المربع\nالمقاس: 3 متر × 106 سم\nالألوان (2): 88021 رمادي، 88022"
      );
      expect(first.sourceNote).toContain("ملاحظة خاصة: من عند الجار");
      expect(first.sourceNote).toContain("أسئلة بلا جواب: واش يتغسل؟");
      // All five photos hang on the card; the first is the main one.
      expect(first.images).toHaveLength(5);
      const byId = new Map(first.images.map((image) => [image.id, image]));
      expect(byId.get(first.mainImageId!)!.publicId).toBe(p1);
      // Colours: hex kept, each colour's photos tagged, the first one is its picture, the swatch when it has no photos.
      const [grey, blue] = first.variants;
      expect([grey.code, grey.hex, blue.code, blue.hex]).toEqual(["88021", "#aabbcc", "88022", "#112233"]);
      const tagged = (variantId: string) => first.images.filter((image) => image.variantId === variantId).map((image) => image.publicId).sort();
      expect(tagged(grey.id)).toEqual([c1, c2].sort());
      expect(byId.get(grey.imageId!)!.publicId).toBe(c1);
      expect(tagged(blue.id)).toEqual([swatch]);
      expect(byId.get(blue.imageId!)!.publicId).toBe(swatch);

      // Never live: nobody approved them, so the bot has none of them.
      expect((await loadCatalogForBot(ids.brandA)).products).toHaveLength(0);
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA, status: "ACTIVE" } })).toBe(0);
      expect(await state.db.catalogLink.findUniqueOrThrow({ where: { workspaceId: ids.brandA } })).toMatchObject({ lastUsedAt: expect.any(Date) });
    });

    it("sent again, changes nothing twice: the same draft is updated, not duplicated, and the codes stay", async () => {
      const p = await photo(tokens.A);
      const v = await photo(tokens.A, "#777777");
      const colours = [{ code: "1", hex: "#010203", photos: [v] }];
      const first = await send(tokens.A, [item("aaaaaa", [p], { colours })]);
      expect(first.body.results[0]).toMatchObject({ status: "created", code: "ND-01" });
      const second = await send(tokens.A, [item("aaaaaa", [p], { colours, price: "99" })]);
      expect(second.body.results[0]).toEqual({ clientId: "aaaaaa", status: "updated", code: "ND-01" });
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);
      expect(await state.db.productVariant.count({ where: { workspaceId: ids.brandA } })).toBe(1);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(2);
      const row = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      expect(row).toMatchObject({ price: "99", status: "DRAFT" });
      const colour = await state.db.productVariant.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      expect(colour.hex).toBe("#010203");
      expect(await state.db.productImage.count({ where: { variantId: colour.id } })).toBe(1);
    });

    it("drops the photos and colours taken out of a draft", async () => {
      const [a, b] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      await send(tokens.A, [item("aaaaaa", [a, b], { colours: [{ code: "1", photos: [] }, { code: "2", photos: [] }] })]);
      await send(tokens.A, [item("aaaaaa", [a], { colours: [{ code: "2", photos: [] }] })]);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(1);
      const colours = await state.db.productVariant.findMany({ where: { workspaceId: ids.brandA } });
      expect(colours.map((colour) => colour.code)).toEqual(["2"]);
    });

    it("keeps what a person added to the draft in review (alternatives, other attributes)", async () => {
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p])]);
      const draft = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      const other = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Other", status: "ACTIVE" } });
      await state.db.productRelation.create({ data: { workspaceId: ids.brandA, productId: draft.id, relatedId: other.id, note: "cheaper" } });
      await send(tokens.A, [item("aaaaaa", [p], { price: "5" })]);
      expect(await state.db.productRelation.count({ where: { productId: draft.id } })).toBe(1);
    });

    it("never writes anything when a photo is not the brand's (409 missing_images with the ids), whichever brand it belongs to", async () => {
      const mine = await photo(tokens.A, "#111111");
      const theirs = await photo(tokens.B, "#999999");
      const gone = "Z".repeat(32);
      const { response, body } = await send(tokens.A, [item("aaaaaa", [mine]), item("bbbbbb", [theirs]), item("cccccc", [mine], { colours: [{ code: "1", photos: [gone] }] })]);
      expect(response.status).toBe(409);
      expect(body.error).toBe("missing_images");
      expect(body.missing.sort()).toEqual([gone, theirs].sort());
      expect(await state.db.product.count()).toBe(0);
      // Brand B's photo is still brand B's and still unattached.
      expect(await state.db.productImage.findUniqueOrThrow({ where: { publicId: theirs } })).toMatchObject({ workspaceId: ids.brandB, productId: null });
    });

    it("gives a photo that sits on another product of this link its own copy (the same picture twice)", async () => {
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p])]);
      const { response, body } = await send(tokens.A, [item("bbbbbb", [p])]);
      expect([response.status, body.results[0].status]).toEqual([200, "created"]);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(2);
    });

    it("assigns the next free code, skipping every number a product or a colour already holds", async () => {
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Old", code: "ND-01", codeKey: "ND01", status: "ARCHIVED" } });
      const holder = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Has colour", code: "X-1", codeKey: "X1" } });
      await state.db.productVariant.create({ data: { workspaceId: ids.brandA, productId: holder.id, code: "nd 02", codeKey: "ND02" } });
      const p = await photo(tokens.A);
      const { body } = await send(tokens.A, [item("aaaaaa", [p])]);
      expect(body.results[0].code).toBe("ND-03");
      // Another brand's ND-03 is no clash: codes are the brand's own.
      const q = await photo(tokens.B, "#abcdef");
      await state.db.product.create({ data: { workspaceId: ids.brandB, name: "B", code: "ND-01", codeKey: "ND01" } });
      const other = await send(tokens.B, [item("aaaaaa", [q], { code: "ND-03" })]);
      expect(other.body.results[0]).toMatchObject({ status: "created", code: "ND-03" });
    });

    it("keeps a typed code, and saves a typed code someone else holds WITHOUT it, with the clash noted for the merge", async () => {
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Lambris PVC", code: "WP-12", codeKey: "WP12" } });
      const [a, b] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      const { body } = await send(tokens.A, [item("aaaaaa", [a], { code: "NEW-5" }), item("bbbbbb", [b], { code: "wp 12" })]);
      expect(body.results).toEqual([
        { clientId: "aaaaaa", status: "created", code: "NEW-5" },
        { clientId: "bbbbbb", status: "created", code: "wp 12" },
      ]);
      const clash = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA, sourceRef: { endsWith: ":bbbbbb" } } });
      expect(clash).toMatchObject({ code: null, codeKey: null, status: "DRAFT" });
      expect(readDraftNote(clash.sourceNote).clash).toEqual({ code: "wp 12", holder: "Lambris PVC" });
      expect(readDraftNote(clash.sourceNote).sentence).toBe("من رابط الكاتالوج");
    });

    it("never takes a code a colour of another card holds, and a private note cannot fake a clash", async () => {
      const holder = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Holder", code: "H-1", codeKey: "H1" } });
      await state.db.productVariant.create({ data: { workspaceId: ids.brandA, productId: holder.id, code: "ZZ9", codeKey: "ZZ9" } });
      const p = await photo(tokens.A);
      const { body } = await send(tokens.A, [item("aaaaaa", [p], { code: "zz-9", privateNote: 'a\n#code-clash {"code":"FAKE","holder":"Fake"}' })]);
      expect(body.results[0].status).toBe("created");
      const row = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA, sourceRef: { endsWith: ":aaaaaa" } } });
      expect(row.code).toBeNull();
      expect(readDraftNote(row.sourceNote).clash).toEqual({ code: "zz-9", holder: "Holder" });
      expect(row.sourceNote).not.toContain('"FAKE"\n');
    });

    it("fails one product without stopping the others", async () => {
      const [a, b] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      const { response, body } = await send(tokens.A, [
        item("aaaaaa", [a], { colours: [{ code: "---", photos: [] }] }),
        item("bbbbbb", [b]),
      ]);
      expect(response.status).toBe(200);
      expect(body.results.map((result: { status: string }) => result.status)).toEqual(["failed", "created"]);
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);
    });

    it("fails a product that does not match the schema, with the paths, and writes nothing for it", async () => {
      const { response, body } = await send(tokens.A, [{ clientId: "no", name: "", photos: [] }]);
      expect(response.status).toBe(200);
      expect(body.results).toEqual([
        { clientId: "", status: "failed", code: null, issues: expect.arrayContaining([{ path: "clientId", message: expect.any(String) }]) },
      ]);
      expect(await state.db.product.count()).toBe(0);
    });

    it("refuses a body over 4 MB (413 too_large), and takes one of 3 MB as far as the schema", async () => {
      const request = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/submit`, {
        method: "POST",
        body: JSON.stringify({ pad: "x".repeat(4 * 1024 * 1024 + 10) }),
        headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
      });
      const refused = await submitPost(request, props(tokens.A));
      expect([refused.status, await refused.json()]).toEqual([413, { error: "too_large" }]);
      const large = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/submit`, {
        method: "POST",
        body: JSON.stringify({ pad: "x".repeat(3 * 1024 * 1024) }),
        headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
      });
      expect((await submitPost(large, props(tokens.A))).status).toBe(400);
    });

    it("answers a clean 400, not a 500, when the phone drops the connection mid-body", async () => {
      const broken = () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
            controller.error(new Error("aborted"));
          },
        });
      for (const route of ["submit", "images"] as const) {
        const request = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/${route}`, {
          method: "POST",
          body: broken(),
          duplex: "half",
          headers: { "content-type": route === "images" ? "multipart/form-data; boundary=x" : "application/json", "x-forwarded-for": freshIp() },
        } as unknown as ConstructorParameters<typeof NextRequest>[1]);
        const response = await (route === "submit" ? submitPost : imagesPost)(request, props(tokens.A));
        expect([response.status, (await response.json()).error]).toEqual([400, "invalid"]);
      }
    });

    it("answers 409 brand_full at 500 waiting drafts, writing nothing", async () => {
      await state.db.product.createMany({
        data: Array.from({ length: 499 }, (_, i) => ({
          workspaceId: ids.brandA,
          name: `d${i}`,
          status: "DRAFT" as const,
          source: "CATALOG_LINK" as const,
          sourceRef: `catalog:old:${i}`,
        })),
      });
      const [a, b] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      const full = await send(tokens.A, [item("aaaaaa", [a]), item("bbbbbb", [b])]);
      expect(full.response.status).toBe(409);
      expect(full.body).toEqual({ error: "brand_full" });
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(499);
      // One more still fits.
      expect((await send(tokens.A, [item("aaaaaa", [a])])).body.results[0].status).toBe("created");
    });

    it("never returns a product, a brand or a code the phone did not send", async () => {
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "SECRET-EXISTING", code: "ND-01", codeKey: "ND01", description: "SECRET-TEXT" } });
      const p = await photo(tokens.A);
      const { body } = await send(tokens.A, [item("aaaaaa", [p], { code: "nd-01" })]);
      const text = JSON.stringify(body);
      expect(text).not.toContain("SECRET");
      expect(text).not.toContain("Nova Deco");
      expect(text).not.toContain(ids.brandA);
    });
  });

  // ─── Approved cards are never overwritten ─────────────────────────────────

  describe("a colour code that another product of the brand holds", () => {
    it("is said to the reviewer in the note, never to the phone, and a card never names itself", async () => {
      const [p1, p2] = [await photo(tokens.A, "#a1a1a1"), await photo(tokens.A, "#b2b2b2")];
      const first = item(`s${rnd()}`, [p1], { colours: [{ code: "CLR-551", name: "أسود", photos: [] }] });
      const second = item(`s${rnd()}`, [p2], { colours: [{ code: "clr 551", photos: [] }, { code: "CLR-552", photos: [] }] });
      await send(tokens.A, [first]);
      const sent = await send(tokens.A, [second]);
      // The same card again: its own draft is not "another product".
      await send(tokens.A, [{ ...second, name: "Renamed" }]);
      expect(sent.body.results.map((result) => Object.keys(result).sort())).toEqual([["clientId", "code", "status"]]);

      const noteOf = async (clientId: unknown) =>
        (
          await state.db.product.findFirstOrThrow({
            where: { workspaceId: ids.brandA, sourceRef: { endsWith: `:${String(clientId)}` } },
            select: { sourceNote: true },
          })
        ).sourceNote ?? "";
      expect(await noteOf(first.clientId)).not.toContain("نفس كود اللون");
      expect((await noteOf(second.clientId)).split("\n").filter((line) => line.startsWith("نفس كود اللون"))).toEqual([
        `نفس كود اللون في منتوج آخر: CLR-551 («${String(first.name)}»)`,
      ]);
    });
  });

  describe("a card that was approved", () => {
    async function approvedCard(extra: Item = {}) {
      const p = await photo(tokens.A, "#111111");
      const c = await photo(tokens.A, "#222222");
      const payload = item("aaaaaa", [p], { price: "100", colours: [{ code: "1", name: "Red", hex: "#ff0000", photos: [c] }], ...extra });
      expect((await send(tokens.A, [payload])).body.results[0].status).toBe("created");
      const draft = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      expect(await approveDraft(ids.brandA, draft.id)).toEqual({ ok: true });
      return { payload, p, c, id: draft.id };
    }

    it("sent again unchanged writes nothing at all", async () => {
      const { payload, id } = await approvedCard();
      const before = await state.db.product.findUniqueOrThrow({ where: { id } });
      const { body } = await send(tokens.A, [payload]);
      expect(body.results[0]).toEqual({ clientId: "aaaaaa", status: "unchanged", code: "ND-01" });
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(2);
      expect((await state.db.product.findUniqueOrThrow({ where: { id } })).updatedAt).toEqual(before.updatedAt);
    });

    it("saved before the facts were fields (its lines still in its description), the bot reads the same card and a resend still writes nothing", async () => {
      const { payload, id } = await approvedCard({ priceUnit: "roll", material: "pvc", wholesalePrice: "80", description: "كلام حر" });
      const moved = await state.db.product.findUniqueOrThrow({ where: { id }, include: { variants: true } });
      expect(moved).toMatchObject({ priceUnit: "roll", material: "pvc", wholesalePrice: "80", description: "كلام حر" });
      const botReads = async () => (await loadCatalogForBot(ids.brandA)).products[0].description;
      const now = await botReads();
      expect(now).toBe("السعر: 100 دج للرولو كامل\nالمادة: PVC\nالألوان (1): 1 Red\nكلام حر");
      // The card as the link saved it before: everything in the description, the wholesale line too, and no field.
      const old = cardDescription({ ...moved, colours: moved.variants }, { wholesale: true });
      expect(old).toContain("سعر الجملة: 80 دج");
      await state.db.product.update({ where: { id }, data: { ...noFacts(), description: old } });
      expect(await botReads()).toBe(now);
      expect((await send(tokens.A, [payload])).body.results[0].status).toBe("unchanged");
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);
    });

    it("changed, becomes a second draft ('revision'); the live card keeps every field and photo, and its code is not taken", async () => {
      const { payload, p, c, id } = await approvedCard();
      const { body } = await send(tokens.A, [{ ...payload, name: "Renamed", price: "250" }]);
      expect(body.results[0]).toMatchObject({ clientId: "aaaaaa", status: "revision" });

      const live = await state.db.product.findUniqueOrThrow({ where: { id }, include: { images: true, variants: true } });
      expect(live).toMatchObject({ status: "ACTIVE", name: "Product aaaaaa", price: "100", code: "ND-01" });
      expect(live.images.map((image) => image.publicId).sort()).toEqual([p, c].sort());
      expect(live.variants).toHaveLength(1);

      const drafts = await state.db.product.findMany({ where: { workspaceId: ids.brandA, status: "DRAFT" }, include: { images: true } });
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({ name: "Renamed", price: "250", source: "CATALOG_LINK", sourceRef: live.sourceRef, code: null });
      expect(readDraftNote(drafts[0].sourceNote)).toEqual({
        sentence: "من رابط الكاتالوج: تعديل على منتج مقبول",
        clash: { code: "ND-01", holder: "Product aaaaaa" },
      });
      // Its own copies of the photos, not the live card's rows.
      expect(drafts[0].images).toHaveLength(2);
      expect(drafts[0].images.some((image) => image.publicId === p || image.publicId === c)).toBe(false);
      // The bot still reads only the old live card.
      const loaded = (await loadCatalogForBot(ids.brandA)).products;
      expect(loaded.map((product) => product.name)).toEqual(["Product aaaaaa"]);

      // Sent once more: the revision is updated, a third card is not made.
      const again = await send(tokens.A, [{ ...payload, name: "Renamed twice" }]);
      expect(again.body.results[0].status).toBe("updated");
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(2);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(4);
    });

    it("counts a changed photo as a change", async () => {
      const { payload } = await approvedCard();
      const other = await photo(tokens.A, "#33aa33");
      const { body } = await send(tokens.A, [{ ...payload, photos: [other] }]);
      expect(body.results[0].status).toBe("revision");
    });

    it("lists a revision for review with the approved card it changes", async () => {
      const { payload, id } = await approvedCard();
      await send(tokens.A, [{ ...payload, name: "Renamed" }]);
      const [review] = await listReviewDrafts(ids.brandA);
      expect(review).toMatchObject({ name: "Renamed", isRevision: true, approved: { id, name: "Product aaaaaa", code: "ND-01" } });
      expect(review.sourceNote.clash).toEqual({ code: "ND-01", holder: "Product aaaaaa" });
    });
  });

  // ─── Review data and approve all ─────────────────────────────────────────

  describe("review", () => {
    it("lists the brand's drafts of the link only, newest first, in the shape the screen needs", async () => {
      await createAttribute(ids.brandA, { label: "الطول", type: "TEXT", unit: null, options: [] });
      const [p, c] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      const pb = await photo(tokens.B, "#333333");
      await send(tokens.A, [item("aaaaaa", [p], { length: { value: "3", unit: "m" }, colours: [{ code: "9", name: "Blue", hex: "#0000ff", photos: [c] }], faq: [{ question: "q?", answer: "yes" }] })]);
      await send(tokens.B, [item("aaaaaa", [pb])]);
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "From a post", status: "DRAFT", source: "POST" } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await send(tokens.A, [item("bbbbbb", [await photo(tokens.A, "#444444")], { name: "Newest" })]);

      asUser("agency", ids.brandA);
      const response = await draftsGet(dashboard("/api/catalog/intake/drafts"));
      expect(response.status).toBe(200);
      const { products } = (await response.json()) as { products: Awaited<ReturnType<typeof listReviewDrafts>> };
      expect(products.map((product) => product.name)).toEqual(["Newest", "Product aaaaaa"]);
      const first = products[1];
      expect(first).toMatchObject({
        code: "ND-01",
        isRevision: false,
        approved: null,
        objections: [{ question: "q?", answer: "yes" }],
        // The size is a fact of the card, not a value of the brand's attribute of that name.
        attributes: [],
        mainImageUrl: `/api/public/media/${p}`,
        sourceNote: { sentence: "من رابط الكاتالوج", clash: null },
      });
      expect(first.description).toContain("المقاس: 3 متر");
      expect(first.images).toHaveLength(2);
      expect(first.images.find((image) => image.variantId)!.url).toBe(`/api/public/media/${c}`);
      expect(first.variants).toEqual([
        { id: expect.any(String), code: "9", name: "Blue", hex: "#0000ff", imageUrl: `/api/public/media/${c}`, photos: [`/api/public/media/${c}`] },
      ]);
      // Not another brand's photo or product.
      expect(JSON.stringify(products)).not.toContain(pb);
    });

    it("is for members of the active brand only: a stranger gets 401, a brand owner (viewer) 403", async () => {
      asUser(null);
      expect((await draftsGet(dashboard("/api/catalog/intake/drafts"))).status).toBe(401);
      asUser("viewer_a", ids.brandA);
      expect((await draftsGet(dashboard("/api/catalog/intake/drafts"))).status).toBe(403);
      asUser("member_a", ids.brandA);
      expect((await draftsGet(dashboard("/api/catalog/intake/drafts"))).status).toBe(200);
      // A forged cookie naming a brand the user is not in selects nothing of it.
      asUser("member_a", ids.brandB);
      const drafts = await (await draftsGet(dashboard("/api/catalog/intake/drafts"))).json();
      expect(drafts.products).toEqual([]);
    });

    it("approves only the drafts of the link in this brand, skipping the rest silently and the clashing ones with their reason", async () => {
      const photos = [];
      for (const color of ["#101010", "#202020", "#303030", "#404040"]) photos.push(await photo(tokens.A, color));
      const pb = await photo(tokens.B, "#505050");
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Taken", code: "WP-1", codeKey: "WP1" } });
      await send(tokens.A, [
        item("aaaaaa", [photos[0]]),
        item("bbbbbb", [photos[1]]),
        item("cccccc", [photos[2]], { code: "wp 1" }),
      ]);
      await send(tokens.B, [item("aaaaaa", [pb])]);
      const mine = await state.db.product.findMany({ where: { workspaceId: ids.brandA, source: "CATALOG_LINK" }, orderBy: { createdAt: "asc" } });
      const theirs = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandB } });
      const fromPost = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Post draft", status: "DRAFT", source: "POST" } });
      const live = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Live", status: "ACTIVE", source: "CATALOG_LINK" } });
      const clash = mine.find((row) => row.sourceRef!.endsWith(":cccccc"))!;

      asUser("agency", ids.brandA);
      const response = await approveAllPost(
        dashboard("/api/catalog/intake/approve-all", {
          method: "POST",
          body: JSON.stringify({ ids: [...mine.map((row) => row.id), theirs.id, fromPost.id, live.id, "nonsense", mine[0].id] }),
        })
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({ success: true, approved: 2 });
      expect(body.skipped).toEqual([{ id: clash.id, name: clash.name, reason: "code_clash", message: expect.any(String) }]);

      const status = async (id: string) => (await state.db.product.findUniqueOrThrow({ where: { id } })).status;
      expect(await status(mine[0].id)).toBe("ACTIVE");
      expect(await status(mine[1].id)).toBe("ACTIVE");
      expect(await status(clash.id)).toBe("DRAFT");
      expect(await status(theirs.id)).toBe("DRAFT");
      expect(await status(fromPost.id)).toBe("DRAFT");
    });

    it("needs a member of the active brand who is not the read-only client, a same-origin request and 1 to 500 ids", async () => {
      const body = JSON.stringify({ ids: ["x"] });
      // The shop owner (MEMBER) approves too (docs/plan-shop-page.md, phase 1-c).
      asUser("member_a", ids.brandA);
      expect((await approveAllPost(dashboard("/api/catalog/intake/approve-all", { method: "POST", body }))).status).not.toBe(403);
      asUser("viewer_a", ids.brandA);
      expect((await approveAllPost(dashboard("/api/catalog/intake/approve-all", { method: "POST", body }))).status).toBe(403);
      asUser("agency", ids.brandA);
      expect(
        (await approveAllPost(dashboard("/api/catalog/intake/approve-all", { method: "POST", body, headers: { origin: "https://evil.test" } }))).status
      ).toBe(403);
      for (const bad of [{ ids: [] }, { ids: Array.from({ length: 501 }, (_, i) => `i${i}`) }, { ids: "x" }, {}]) {
        expect((await approveAllPost(dashboard("/api/catalog/intake/approve-all", { method: "POST", body: JSON.stringify(bad) }))).status).toBe(400);
      }
    });
  });

  // ─── The agency's link route ─────────────────────────────────────────────

  describe("the brand's link management route", () => {
    const get = (id: string) => linkGet(dashboard(`/api/agency/workspaces/${id}/catalog-link`), { params: Promise.resolve({ id }) });
    const post = (id: string, body: unknown, headers: Record<string, string> = {}) =>
      linkPost(dashboard(`/api/agency/workspaces/${id}/catalog-link`, { method: "POST", body: JSON.stringify(body), headers }), {
        params: Promise.resolve({ id }),
      });

    it("shows the link, how many drafts wait and whether an alert would reach anyone", async () => {
      await send(tokens.A, [item("aaaaaa", [await photo(tokens.A)])]);
      const body = await (await get(ids.brandA)).json();
      expect(body).toMatchObject({
        success: true,
        link: { enabled: true, codePrefix: "ND", url: expect.stringContaining(`/catalog/${tokens.A}`), lastUsedAt: expect.any(String) },
        pending: 1,
        alerts: { brand: false, owner: false },
      });
    });

    it("works on the brand named in the path, not the active one, for an admin there", async () => {
      asUser("admin_b", ids.brandB);
      expect((await get(ids.brandB)).status).toBe(200);
      // Active brand is B, but A is not theirs.
      expect((await get(ids.brandA)).status).toBe(404);
      expect((await post(ids.brandA, { action: "rotate" })).status).toBe(404);
      // The owner acts on A while B is the active brand.
      asUser("agency", ids.brandB);
      expect((await get(ids.brandA)).status).toBe(200);
      expect((await post(ids.brandA, { action: "disable" })).status).toBe(200);
      expect(await resolveCatalogLink(tokens.A)).toBeNull();
    });

    it("refuses a plain member, a viewer, a stranger, a signed-out caller and a foreign origin", async () => {
      asUser("member_a", ids.brandA);
      expect((await get(ids.brandA)).status).toBe(404);
      expect((await post(ids.brandA, { action: "rotate" })).status).toBe(404);
      asUser("viewer_a", ids.brandA);
      expect((await get(ids.brandA)).status).toBe(404);
      asUser("stranger");
      expect((await get(ids.brandA)).status).toBe(404);
      asUser(null);
      expect((await get(ids.brandA)).status).toBe(401);
      asUser("agency");
      expect((await post(ids.brandA, { action: "rotate" }, { origin: "https://evil.test" })).status).toBe(403);
      expect((await get("../etc")).status).toBe(404);
      expect(await resolveCatalogLink(tokens.A)).not.toBeNull();
    });

    it("creates (once), rotates, turns off and on, and changes the prefix", async () => {
      await state.db.catalogLink.deleteMany({ where: { workspaceId: ids.brandA } });
      expect((await (await get(ids.brandA)).json()).link).toBeNull();
      expect((await post(ids.brandA, { action: "rotate" })).status).toBe(404);
      const created = await (await post(ids.brandA, { action: "create" })).json();
      expect(created.link).toMatchObject({ enabled: true, codePrefix: "ND" });
      const again = await (await post(ids.brandA, { action: "create" })).json();
      expect(again.link.url).toBe(created.link.url);

      const rotated = await (await post(ids.brandA, { action: "rotate" })).json();
      expect(rotated.link.url).not.toBe(created.link.url);
      expect(await resolveCatalogLink(tokenOf(created.link.url))).toBeNull();
      expect(await resolveCatalogLink(tokenOf(rotated.link.url))).not.toBeNull();

      expect((await (await post(ids.brandA, { action: "disable" })).json()).link.enabled).toBe(false);
      expect(await resolveCatalogLink(tokenOf(rotated.link.url))).toBeNull();
      expect((await (await post(ids.brandA, { action: "enable" })).json()).link.enabled).toBe(true);

      expect((await (await post(ids.brandA, { action: "prefix", codePrefix: "nv2" })).json()).link.codePrefix).toBe("NV2");
      for (const bad of ["", "TOOLONG1", "A-B", "ن"]) {
        expect((await post(ids.brandA, { action: "prefix", codePrefix: bad })).status).toBe(400);
      }
      expect((await post(ids.brandA, { action: "nonsense" })).status).toBe(400);
    });

    it("uses the new prefix for the next codes", async () => {
      await post(ids.brandA, { action: "prefix", codePrefix: "ZZ" });
      const { body } = await send(tokens.A, [item("aaaaaa", [await photo(tokens.A)])]);
      expect(body.results[0].code).toBe("ZZ-01");
    });
  });

  // ─── The summary count ───────────────────────────────────────────────────

  it("counts only the drafts of the link in the brand's own summary", async () => {
    await send(tokens.A, [item("aaaaaa", [await photo(tokens.A)])]);
    await send(tokens.B, [item("aaaaaa", [await photo(tokens.B)])]);
    await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Post", status: "DRAFT", source: "POST" } });
    const summaries = await getWorkspaceSummaries([ids.brandA, ids.brandB]);
    expect([summaries[ids.brandA].catalogPending, summaries[ids.brandB].catalogPending]).toEqual([1, 1]);
  });

  // ─── The alert ───────────────────────────────────────────────────────────

  describe("the alert", () => {
    const BOT_B = "987654321:ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrq_-987";

    async function recipients() {
      await saveTelegramBot(ids.brandA, BOT_TOKEN, "brand_bot");
      await createRecipient(ids.brandA, { channel: "TELEGRAM", label: "Shop", telegramChatId: "111", isDefault: true, isActive: true });
      await createRecipient(ids.brandA, { channel: "TELEGRAM", label: "Not default", telegramChatId: "999", isDefault: false, isActive: true });
      await createRecipient(ids.brandA, { channel: "TELEGRAM", label: "Off", telegramChatId: "998", isDefault: true, isActive: false });
      await saveTelegramBot(ids.home, BOT_B, "owner_bot");
      await createRecipient(ids.home, { channel: "TELEGRAM", label: "Owner", telegramChatId: "222", isDefault: true, isActive: true });
      // The same person listed in both: told once, by the brand's bot.
      await createRecipient(ids.home, { channel: "TELEGRAM", label: "Shop again", telegramChatId: "111", isDefault: true, isActive: true });
      // Another brand's people are never told.
      await createRecipient(ids.brandB, { channel: "TELEGRAM", label: "B", telegramChatId: "333", isDefault: true, isActive: true });
    }

    it("tells the brand's and the owner's default recipients, once each, with each one's own bot", async () => {
      await recipients();
      const p = await photo(tokens.A);
      const sendId = "sendidaaa1";
      const { response } = await send(tokens.A, [item("aaaaaa", [p], { name: "<b>Lambris</b>" })], { sendId });
      expect(response.status).toBe(200);
      expect(state.telegram.map((call) => [call.chatId, call.token]).sort()).toEqual([
        ["111", BOT_TOKEN],
        ["222", BOT_B],
      ]);
      const text = state.telegram[0].text;
      expect(text).toContain("كاتالوج جديد");
      expect(text).toContain("Nova Deco");
      expect(text).toContain("1 منتوج يستنى المراجعة");
      expect(text).toContain(`/facebook/products/review?brand=${ids.brandA}`);

      const rows = await state.db.alertDelivery.findMany({ orderBy: { createdAt: "asc" } });
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({ category: null, conversationId: null, eventId: null, isTest: false, status: "SENT", channel: "TELEGRAM" });
        expect(row.dedupeKey).toMatch(/^catalog:[^:]+:sendidaaa1:/);
      }
      expect(rows.map((row) => row.workspaceId).sort()).toEqual([ids.brandA, ids.home].sort());
    });

    it("sends nothing new for the same send id, and nothing when no product waits (unchanged)", async () => {
      await recipients();
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p])], { sendId: "sendidbbb1" });
      expect(state.telegram).toHaveLength(2);
      await send(tokens.A, [item("aaaaaa", [p], { price: "9" })], { sendId: "sendidbbb1" });
      expect(state.telegram).toHaveLength(2);
      expect(await state.db.alertDelivery.count()).toBe(2);
      // Approved and sent again unchanged: no draft waits, so nobody is told.
      const draft = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      await approveDraft(ids.brandA, draft.id);
      await send(tokens.A, [item("aaaaaa", [p], { price: "9" })], { sendId: "sendidccc1" });
      expect(state.telegram).toHaveLength(2);
    });

    it("logs a failed send, never fails the request, and still reaches the others", async () => {
      await recipients();
      state.telegramFails.add("111");
      const { response, body } = await send(tokens.A, [item("aaaaaa", [await photo(tokens.A)])]);
      expect(response.status).toBe(200);
      expect(body.results[0].status).toBe("created");
      const rows = await state.db.alertDelivery.findMany();
      expect(rows.map((row) => row.status).sort()).toEqual(["FAILED", "SENT"]);
      expect(rows.find((row) => row.status === "FAILED")!.error).toMatch(/chat not found/);
      expect(JSON.stringify(rows)).not.toContain(BOT_TOKEN);
    });

    it("reaches the owner when the brand has no Telegram, and says who would be reached", async () => {
      expect(await catalogAlertTargets(ids.brandA)).toEqual({ brand: false, owner: false });
      await saveTelegramBot(ids.home, BOT_B, "owner_bot");
      await createRecipient(ids.home, { channel: "TELEGRAM", label: "Owner", telegramChatId: "222", isDefault: true, isActive: true });
      expect(await catalogAlertTargets(ids.brandA)).toEqual({ brand: false, owner: true });
      const { response } = await send(tokens.A, [item("aaaaaa", [await photo(tokens.A)])]);
      expect(response.status).toBe(200);
      expect(state.telegram.map((call) => call.chatId)).toEqual(["222"]);
      // A recipient without a bot cannot be reached.
      await state.db.alertSettings.deleteMany({ where: { workspaceId: ids.home } });
      expect(await catalogAlertTargets(ids.brandA)).toEqual({ brand: false, owner: false });
    });

    it("does nothing for a brand that does not exist", async () => {
      expect(await sendCatalogAlert({ linkId: "l", workspaceId: "nope", sendId: "x", count: 1 })).toEqual({ sent: 0, failed: 0 });
    });
  });

  // ─── Hardening ───────────────────────────────────────────────────────────

  describe("hardening", () => {
    it("refuses a seventh upload in flight with 503 busy and Retry-After 3, before reading its body", async () => {
      const leaves = Array.from({ length: 6 }, () => enterUpload());
      expect(leaves.every(Boolean)).toBe(true);
      let read = false;
      const request = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/images`, {
        method: "POST",
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              read = true;
              controller.close();
            },
          },
          { highWaterMark: 0 }
        ),
        duplex: "half",
        headers: { "content-type": "multipart/form-data; boundary=x", "x-forwarded-for": freshIp() },
      } as unknown as ConstructorParameters<typeof NextRequest>[1]);
      const response = await imagesPost(request, props(tokens.A));
      expect([response.status, response.headers.get("retry-after"), await response.json()]).toEqual([503, "3", { error: "busy" }]);
      expect(read).toBe(false);
      leaves.forEach((leave) => leave!());
      // The places come back, also after a refused upload.
      expect((await upload(tokens.A)).status).toBe(201);
    });

    it("releases its place when an upload fails", async () => {
      for (let i = 0; i < 8; i += 1) expect((await upload(tokens.A, Buffer.from("<html>"), "x.jpg")).status).toBe(415);
      expect((await upload(tokens.A)).status).toBe(201);
    });

    it("turns away a send while another of the same link runs (503 busy, Retry-After 5), and not another link's", async () => {
      const link = await resolveCatalogLink(tokens.A);
      state.keys.set(`catalog-submit:${link!.linkId}`, "someone-else");
      const p = await photo(tokens.A);
      const busy = await send(tokens.A, [item("aaaaaa", [p])]);
      expect([busy.response.status, busy.response.headers.get("retry-after")]).toEqual([503, "5"]);
      expect(await state.db.product.count()).toBe(0);
      const other = await send(tokens.B, [item("aaaaaa", [await photo(tokens.B)])]);
      expect(other.response.status).toBe(200);
      // A lock that is not ours is never released by us; ours is, so the next send goes through.
      expect(state.keys.get(`catalog-submit:${link!.linkId}`)).toBe("someone-else");
      state.keys.clear();
      expect((await send(tokens.A, [item("aaaaaa", [p])])).response.status).toBe(200);
      expect([...state.keys.keys()].some((key) => key.startsWith("catalog-submit:"))).toBe(false);
    });

    it("makes two sends at the same moment one draft, not two", async () => {
      const p = await photo(tokens.A);
      const [one, two] = await Promise.all([send(tokens.A, [item("aaaaaa", [p])]), send(tokens.A, [item("aaaaaa", [p])])]);
      expect([one.response.status, two.response.status].sort()).toEqual([200, 503]);
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(1);
    });

    it("gives a photo used by two products of one send its own copy for each, and a resend still works", async () => {
      const shared = await photo(tokens.A, "#808080");
      const { body } = await send(tokens.A, [item("aaaaaa", [shared]), item("bbbbbb", [shared], { colours: [{ code: "1", photos: [shared] }] })]);
      expect(body.results.map((r) => r.status)).toEqual(["created", "created"]);
      const rows = await state.db.productImage.findMany({ where: { workspaceId: ids.brandA } });
      // Product a's photo, product b's photo, and b's colour photo (the same file again, its own row).
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((row) => row.productId)).size).toBe(2);
      expect(new Set(rows.map((row) => row.publicId)).size).toBe(3);
      const again = await send(tokens.A, [item("aaaaaa", [shared]), item("bbbbbb", [shared], { colours: [{ code: "1", photos: [shared] }] })]);
      expect(again.response.status).toBe(200);
      expect(again.body.results.map((r) => r.status)).toEqual(["updated", "updated"]);
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(3);
    });

    it("gives a colour its own photo row when the file is also a product photo or another colour's, and stays idempotent", async () => {
      const [shared, other] = [await photo(tokens.A, "#123123"), await photo(tokens.A, "#321321")];
      const payload = item("aaaaaa", [shared, other], {
        colours: [
          { code: "1", photos: [shared] },
          { code: "2", photos: [shared] },
          { code: "3", swatch: shared, photos: [] },
          { code: "4", photos: [other] },
        ],
      });
      const read = () =>
        state.db.product.findFirstOrThrow({
          where: { workspaceId: ids.brandA },
          // In the order the app reads them: without it PostgreSQL may return the rows in any order.
          include: { images: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] }, variants: { orderBy: { sortOrder: "asc" } } },
        });
      expect((await send(tokens.A, [payload])).body.results[0].status).toBe("created");
      const check = async () => {
        const card = await read();
        const own = card.images.filter((image) => !image.variantId);
        // The product's photo strip is as sent: the two photos, in order, the first the main one.
        expect(own.map((image) => image.publicId)).toEqual([shared, other]);
        expect(card.mainImageId).toBe(own[0].id);
        for (const variant of card.variants) {
          const mine = card.images.filter((image) => image.variantId === variant.id);
          expect(mine).toHaveLength(1);
          expect(variant.imageId).toBe(mine[0].id);
          expect(mine[0].sha256).toBe(own[variant.code === "4" ? 1 : 0].sha256);
        }
        return card;
      };
      const first = await check();
      expect(first.images).toHaveLength(6);
      // Sent again, nothing is added; approved and sent again, nothing changes.
      expect((await send(tokens.A, [payload])).body.results[0].status).toBe("updated");
      expect((await check()).images).toHaveLength(6);
      await approveDraft(ids.brandA, first.id);
      expect((await send(tokens.A, [payload])).body.results[0].status).toBe("unchanged");
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(6);
      // Rejecting a draft removes every row.
      const draft = await send(tokens.A, [{ ...payload, clientId: "bbbbbb" }]);
      expect(draft.body.results[0].status).toBe("created");
      const copy = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA, sourceRef: { endsWith: ":bbbbbb" } } });
      await state.db.product.delete({ where: { id: copy.id } });
      expect(await state.db.productImage.count({ where: { workspaceId: ids.brandA } })).toBe(6);
    });

    it("never copies a photo of a card the link did not make", async () => {
      const mine = await photo(tokens.A, "#111111");
      const manual = await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Manual", status: "ACTIVE" } });
      await state.db.productImage.updateMany({ where: { publicId: mine }, data: { productId: manual.id } });
      const { response, body } = await send(tokens.A, [item("aaaaaa", [mine])]);
      expect([response.status, body.missing]).toEqual([409, [mine]]);
    });

    it("does not turn an approved card back into a draft when it is approved before the write", async () => {
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p])]);
      const draft = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA } });
      await approveDraft(ids.brandA, draft.id);
      const input = productInputSchema.parse({ name: "Changed by a late write", status: "DRAFT" });
      expect(await updateProduct(ids.brandA, draft.id, input, { onlyStatus: "DRAFT" })).toEqual({ ok: false, error: "not_found" });
      expect(await state.db.product.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({ status: "ACTIVE", name: "Product aaaaaa" });
      // Through a send, it is the revision path.
      const { body } = await send(tokens.A, [item("aaaaaa", [p], { name: "Changed" })]);
      expect(body.results[0].status).toBe("revision");
      expect(await state.db.product.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({ status: "ACTIVE", name: "Product aaaaaa" });
    });

    it("stops taking photos when the brand holds 1500 that no card uses (409 brand_full)", async () => {
      const bytes = await jpeg("#010101");
      await state.db.productImage.createMany({
        data: Array.from({ length: 1500 }, (_, i) => ({
          workspaceId: ids.brandA,
          publicId: `o${String(i).padStart(31, "0")}`,
          mimeType: "image/jpeg",
          size: bytes.length,
          sha256: `h${i}`,
          data: new Uint8Array(bytes),
        })),
      });
      const full = await upload(tokens.A, "#fafafa");
      expect([full.status, await full.json()]).toEqual([409, { error: "brand_full" }]);
      // Another brand is not affected.
      expect((await upload(tokens.B, "#fafafa")).status).toBe(201);
    });

    it("judges each product alone: a bad one fails with its reasons, the rest are saved", async () => {
      const [a, b] = [await photo(tokens.A, "#111111"), await photo(tokens.A, "#222222")];
      const gone = "Z".repeat(32);
      const { response, body } = await send(tokens.A, [
        item("aaaaaa", [a]),
        { clientId: "badbad", name: "", photos: [b] },
        { clientId: "NOT VALID", name: "x", photos: [] },
        "not even an object" as unknown as Item,
        // Its missing photo belongs to a product that is not valid: it does not count.
        { clientId: "worse1", name: "", photos: [gone] },
        item("cccccc", [b]),
      ]);
      expect(response.status).toBe(200);
      expect(body.results.map((r) => [r.clientId, r.status])).toEqual([
        ["aaaaaa", "created"],
        ["badbad", "failed"],
        ["", "failed"],
        ["", "failed"],
        ["worse1", "failed"],
        ["cccccc", "created"],
      ]);
      expect(body.results[1]).toMatchObject({ code: null, issues: [{ path: "name", message: expect.any(String) }] });
      expect(await state.db.product.count({ where: { workspaceId: ids.brandA } })).toBe(2);
    });

    it("still refuses a wrong envelope as a whole (400 invalid)", async () => {
      for (const bad of [{ products: [] }, { products: "x" }, { sendId: "x", locale: "ar", products: [{}] }, { locale: "en" }]) {
        const request = new NextRequest(`http://localhost/api/public/catalog/${tokens.A}/submit`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
          body: JSON.stringify(bad),
        });
        expect((await submitPost(request, props(tokens.A))).status).toBe(400);
      }
      const tooMany = await send(tokens.A, Array.from({ length: 201 }, (_, i) => item(`p${String(i).padStart(5, "0")}`, ["A".repeat(32)])));
      expect(tooMany.response.status).toBe(400);
    });

    it("writes the clash note in the very first write, whole, even when it is long", async () => {
      await state.db.product.create({ data: { workspaceId: ids.brandA, name: "Holder", code: "WP-1", codeKey: "WP1" } });
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p], { code: "wp1", privateNote: "ن".repeat(1000), faq: Array.from({ length: 20 }, (_, i) => ({ question: `${i}`.padEnd(300, "؟") })) })]);
      const row = await state.db.product.findFirstOrThrow({ where: { workspaceId: ids.brandA, sourceRef: { endsWith: ":aaaaaa" } } });
      expect(readDraftNote(row.sourceNote).clash).toEqual({ code: "wp1", holder: "Holder" });
      // Updated: the note is replaced by the same call, still whole.
      await send(tokens.A, [item("aaaaaa", [p], { code: "wp1", privateNote: "ن".repeat(1000) })]);
      const again = await state.db.product.findFirstOrThrow({ where: { id: row.id } });
      expect(readDraftNote(again.sourceNote).clash).toEqual({ code: "wp1", holder: "Holder" });
    });

    it("alerts a link once in ten minutes, however many sends", async () => {
      await saveTelegramBot(ids.brandA, BOT_TOKEN, "b");
      await createRecipient(ids.brandA, { channel: "TELEGRAM", label: "Shop", telegramChatId: "111", isDefault: true, isActive: true });
      const p = await photo(tokens.A);
      await send(tokens.A, [item("aaaaaa", [p])]);
      await send(tokens.A, [item("aaaaaa", [p], { price: "5" })]);
      await send(tokens.A, [item("bbbbbb", [await photo(tokens.A, "#999999")])]);
      expect(state.telegram).toHaveLength(1);
      // Another link has its own turn.
      await createRecipient(ids.brandB, { channel: "TELEGRAM", label: "B", telegramChatId: "333", isDefault: true, isActive: true });
      await saveTelegramBot(ids.brandB, BOT_TOKEN, "b");
      await send(tokens.B, [item("aaaaaa", [await photo(tokens.B)])]);
      expect(state.telegram.map((call) => call.chatId)).toEqual(["111", "333"]);
    });

    it("alerts anyway when Redis fails at the throttle", async () => {
      await saveTelegramBot(ids.brandA, BOT_TOKEN, "b");
      await createRecipient(ids.brandA, { channel: "TELEGRAM", label: "Shop", telegramChatId: "111", isDefault: true, isActive: true });
      const link = await resolveCatalogLink(tokens.A);
      state.redisDown = true;
      expect(await sendCatalogAlert({ linkId: link!.linkId, workspaceId: ids.brandA, sendId: "sendidzzz1", count: 1 })).toEqual({ sent: 1, failed: 0 });
    });

    it("says no-store on every answer of the link route, refusals included", async () => {
      const call = (id: string) => linkGet(dashboard(`/api/agency/workspaces/${id}/catalog-link`), { params: Promise.resolve({ id }) });
      expect((await call(ids.brandA)).headers.get("cache-control")).toBe("no-store");
      expect((await call("nope")).headers.get("cache-control")).toBe("no-store");
      asUser(null);
      expect((await call(ids.brandA)).headers.get("cache-control")).toBe("no-store");
      asUser("agency");
      const post = await linkPost(dashboard(`/api/agency/workspaces/${ids.brandA}/catalog-link`, { method: "POST", body: "{}" }), {
        params: Promise.resolve({ id: ids.brandA }),
      });
      expect([post.status, post.headers.get("cache-control")]).toEqual([400, "no-store"]);
    });
  });
});
