/**
 * The catalog form opened from the dashboard, on a real PostgreSQL: a card is
 * read into the form's fields and saved straight back (lib/catalog/intake/panel.ts).
 * What matters most: opening a card and pressing "save" changes nothing of it,
 * whoever made it, and nothing the form has no field for is lost.
 * Skipped unless TEST_DATABASE_URL points at a disposable database; runs in a
 * schema it drops at the end.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import sharp from "sharp";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../app/generated/prisma/client";

const state = vi.hoisted(() => ({ db: undefined as unknown as import("../../app/generated/prisma/client").PrismaClient }));

vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import { createAttribute } from "../../lib/catalog/attributes";
import { cardDescription } from "../../lib/catalog/facts";
import { storeProductImage } from "../../lib/catalog/images";
import { buildProductPayload } from "../../lib/catalog/intake/client/payload";
import { blankProduct } from "../../lib/catalog/intake/client/state";
import type { PhoneProduct } from "../../lib/catalog/intake/client/types";
import { panelForm, panelSaveSchema, savePanel } from "../../lib/catalog/intake/panel";
import { PANEL_LIMITS } from "../../lib/catalog/intake/schema";
import { createProduct, getProduct, productInputSchema } from "../../lib/catalog/products";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "prisma", "migrations");
const schema = `catalog_panel_${randomBytes(4).toString("hex")}`;
let sql: Client;
const ids = { brand: "", other: "" };

async function photo(color: string, workspaceId = ids.brand): Promise<string> {
  const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).jpeg().toBuffer();
  const stored = await storeProductImage(workspaceId, { bytes });
  if (!stored.ok) throw new Error(stored.error);
  return stored.image.publicId;
}

/** The page's side: what it reads when it opens a product. */
async function open(productId: string) {
  const [form, product] = [await panelForm(ids.brand, productId), await getProduct(ids.brand, productId)];
  if (!form || !product) throw new Error("no such product");
  return { form, product };
}

type Side = { status?: string; code?: string; howToUse?: string; attributes?: object; related?: object[]; colours?: object[] };

/** The body the page's "save" sends (components/catalog-intake/panel-form.tsx), after `card` changed the form's fields. */
function body({ form, product }: Awaited<ReturnType<typeof open>>, card: Partial<PhoneProduct> = {}, side: Side = {}) {
  const now = { ...form.card, ac: 1, ...card } as PhoneProduct;
  return panelSaveSchema.parse({
    form: buildProductPayload(now, {}, PANEL_LIMITS),
    status: product.status,
    code: product.code ?? "",
    howToUse: form.left.howToUse,
    attributes: product.attributes,
    related: product.related.map((related) => ({ productId: related.productId, note: related.note ?? "" })),
    colours: now.colours.map((colour) => {
      const was = product.variants[form.card.colours.findIndex((held) => held.id === colour.id)];
      return { price: was?.price ?? "", available: was?.available ?? true };
    }),
    ...side,
  });
}

const press = async (productId: string, card?: Partial<PhoneProduct>, side?: Side) => savePanel(ids.brand, productId, body(await open(productId), card, side));

/** A new product typed in the form. */
function fresh(card: Partial<PhoneProduct>, side: Side = {}) {
  return panelSaveSchema.parse({
    form: buildProductPayload({ ...blankProduct("abc123", 1), name: "Lambris", ...card }, {}, PANEL_LIMITS),
    status: "ACTIVE",
    ...side,
  });
}

/** Everything of a card that a save could move. */
async function row(id: string) {
  const found = await state.db.product.findUniqueOrThrow({
    where: { id },
    include: { variants: { orderBy: { sortOrder: "asc" } }, images: { select: { id: true, publicId: true, variantId: true } }, related: true },
  });
  found.images.sort((a, b) => a.publicId.localeCompare(b.publicId));
  // A save writes the alternatives again: the same ones, as new rows.
  const related = found.related.map(({ relatedId, note }) => ({ relatedId, note }));
  return JSON.parse(JSON.stringify({ ...found, related }, (key, value) => (key === "updatedAt" ? undefined : value))) as Omit<typeof found, "related"> & { related: typeof related };
}

const said = async (id: string) => {
  const found = await row(id);
  return cardDescription({ ...found, colours: found.variants }, { wholesale: true });
};

const idOf = (saved: Awaited<ReturnType<typeof savePanel>>) => {
  if (!saved.ok) throw new Error(`not saved: ${saved.error} ${"detail" in saved ? saved.detail : ""}`);
  return saved.product.id;
};

describe.skipIf(!databaseUrl)("The catalog form in the dashboard, on PostgreSQL", () => {
  beforeAll(async () => {
    // The media files the save writes (pictures adopted into the media section) go to a throwaway folder.
    process.env.MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "media-test-"));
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
    ids.brand = (await state.db.workspace.create({ data: { name: "Brand", ownerId: "agency" } })).id;
    ids.other = (await state.db.workspace.create({ data: { name: "Other brand", ownerId: "agency" } })).id;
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
    await db.productVariant.updateMany({ data: { imageId: null } });
    await db.product.updateMany({ data: { mainImageId: null } });
    await db.productImage.deleteMany({});
    await db.product.deleteMany({});
    await db.productAttribute.deleteMany({});
  });

  it("makes a new product the card the link would have made, live at once, with what only the dashboard asks", async () => {
    const [p1, p2, c1] = [await photo("#101010"), await photo("#202020"), await photo("#303030")];
    const id = idOf(
      await savePanel(
        ids.brand,
        null,
        fresh(
          {
            price: "4 500",
            priceUnit: "roll",
            length: { value: "3", unit: "m" },
            width: { value: "1.2", unit: "m" },
            photos: [p1, p2],
            material: "pvc",
            category: "wall_decor",
            colours: [
              { id: "c1", code: "88021", name: "بيج", hex: "#AABBCC", swatch: "", photos: [c1] },
              { id: "c2", code: "88022", name: "", hex: "", swatch: "", photos: [] },
            ],
            places: ["wall"],
            install: ["glue"],
            water: "yes",
            description: "يجي في كرطون.",
          },
          { code: "WP-1", howToUse: "نظّف الحيط قبل.", colours: [{ price: "5000", available: false }, {}] }
        )
      )
    );
    const made = await row(id);
    expect(made).toMatchObject({
      status: "ACTIVE",
      source: "MANUAL",
      code: "WP-1",
      price: "4500",
      priceUnit: "roll",
      lengthValue: "3",
      widthValue: "1.2",
      material: "pvc",
      category: "ديكور حيط",
      water: "yes",
      description: "يجي في كرطون.",
      howToUse: "التركيب: لصق\nنظّف الحيط قبل.",
      suitableFor: "يتحط في: حيط",
    });
    expect(await said(id)).toBe(
      ["السعر: 4500 دج للرولو كامل", "الفئة: ديكور حيط", "مقاس الرولو: 3 متر × 1.2 متر", "المادة: PVC", "الألوان (2): 88021 بيج، 88022", "يجي في كرطون."].join("\n")
    );
    expect(made.variants.map((colour) => [colour.code, colour.price, colour.available, colour.hex])).toEqual([
      ["88021", "5000", false, "#aabbcc"],
      ["88022", null, true, null],
    ]);
    // The first photo is the main one; the colour's photo is its own.
    const of = (publicId: string) => made.images.find((image) => image.publicId === publicId)!;
    expect(made.images).toHaveLength(3);
    expect(made.mainImageId).toBe(of(p1).id);
    expect(of(c1).variantId).toBe(made.variants[0].id);
    expect(made.variants[0].imageId).toBe(of(c1).id);
    expect([of(p1).variantId, of(p2).variantId]).toEqual([null, null]);
  });

  it("changes nothing of a card when it is opened and saved as it is", async () => {
    const [p1, p2, c1, c2] = [await photo("#111111"), await photo("#222222"), await photo("#333333"), await photo("#444444")];
    const other = idOf(await savePanel(ids.brand, null, fresh({ name: "Plinthe" })));
    const id = idOf(
      await savePanel(
        ids.brand,
        null,
        fresh(
          {
            price: "1200",
            priceUnit: "linear_m",
            width: { value: "60", unit: "cm" },
            thickness: { value: "0,6", unit: "mm" },
            photos: [p1, p2],
            availability: "low_stock",
            material: "خيزران",
            category: "ستائر",
            colours: [{ id: "c1", code: "A-1", name: "Gris", hex: "#808080", swatch: "", photos: [c1, c2] }],
            look: ["marble", "مخملي"],
            sellBy: "roll",
            qtyPerUnit: "25 متر",
            wholesalePrice: "900",
            wholesaleMin: "10 رولو",
            places: ["wall", "خزانة"],
            forWhom: "للمحلات\nوالمكاتب",
            water: "some",
            heat: "no",
            features: ["self_adhesive", "خفيف"],
            install: ["glue", "بالمسامير"],
            warranty: "1_year",
            description: "سطر أول\n\nسطر ثاني",
            comparison: "أخف من الخشب",
            faq: [{ question: "واش يتغسل؟", answer: "إيه\nبالماء" }],
            landingUrl: "https://shop.test/p/1",
          },
          { code: "A", howToUse: "نظّف الحيط قبل.", related: [{ productId: other, note: "إذا خلص" }], colours: [{ price: "1300", available: false }] }
        )
      )
    );
    const before = await row(id);
    expect(before.related).toHaveLength(1);
    expect(await press(id)).toMatchObject({ ok: true });
    expect(await row(id)).toEqual(before);
    // And again: the second time reads what the first one wrote.
    await press(id);
    expect(await row(id)).toEqual(before);
  });

  it("keeps what the form has no field for on a card made elsewhere: a price in words, text written by hand, the brand's attributes", async () => {
    const finish = await createAttribute(ids.brand, { label: "Finition", type: "TEXT", unit: null, options: [] });
    const [main, extra, chosen] = [await photo("#515151"), await photo("#626262"), await photo("#737373")];
    const imageId = async (publicId: string) => (await state.db.productImage.findUniqueOrThrow({ where: { publicId } })).id;
    const made = await createProduct(
      ids.brand,
      productInputSchema.parse({
        name: "Tapis",
        code: "TP-9",
        price: "على الطلب",
        description: "سجاد يدوي.\nكل قطعة وحدها.",
        howToUse: "ينفض مرة في الأسبوع.",
        suitableFor: "للصالونات الكبيرة",
        strengths: ["صوف طبيعي"],
        attributes: { [finish!.key]: "Mat" },
        // The old editor's way: a colour shown by one of the product's own pictures.
        variants: [{ code: "R1", name: "Rouge", price: "على الطلب", imageId: await imageId(chosen) }],
        mainImageId: await imageId(main),
      })
    );
    const id = idOf(made);
    await state.db.productImage.updateMany({ where: { publicId: { in: [main, extra, chosen] } }, data: { productId: id } });
    const before = await row(id);

    const { form } = await open(id);
    expect(form.card).toMatchObject({ price: "", photos: [main, extra], description: "سجاد يدوي.\nكل قطعة وحدها.", forWhom: "للصالونات الكبيرة", features: ["صوف طبيعي"] });
    expect(form.card.colours).toMatchObject([{ code: "R1", name: "Rouge", photos: [chosen] }]);
    expect(form.left).toEqual({ price: "على الطلب", howToUse: "ينفض مرة في الأسبوع." });

    await press(id);
    const after = await row(id);
    // The form answers "in stock" for every card: the one fact a card made by hand gains.
    expect(after).toEqual({ ...before, availability: "in_stock", images: after.images });
    expect(after.images.map((image) => image.publicId)).toEqual(before.images.map((image) => image.publicId));
    expect(after.variants[0].imageId).toBe(await imageId(chosen));
    expect(after.mainImageId).toBe(await imageId(main));

    // A number typed in the price box replaces the words.
    await press(id, { price: "18000" });
    expect((await row(id)).price).toBe("18000");
    expect((await open(id)).form.left.price).toBe("");
  });

  it("reads a card whose facts are still lines of its description, and saving it moves them to the fields without changing what the card says", async () => {
    const description = ["السعر: 4500 دج للحبة", "التوفر: قليل", "المادة: PVC", "الألوان (1): 7 أبيض", "يجي في كرطون."].join("\n");
    const id = idOf(
      await createProduct(ids.brand, productInputSchema.parse({ name: "Panneau", price: "4500", description, variants: [{ code: "7", name: "أبيض" }] }))
    );
    expect(await said(id)).toBe(description);
    expect((await open(id)).form.card).toMatchObject({ price: "4500", priceUnit: "piece", availability: "low_stock", material: "pvc", description: "يجي في كرطون." });

    await press(id);
    expect(await row(id)).toMatchObject({ description: "يجي في كرطون.", priceUnit: "piece", availability: "low_stock", material: "pvc" });
    expect(await said(id)).toBe(description);
  });

  it("leaves the pictures of a saved card to the media section: the form removes none, and each one has its media file", async () => {
    const colourPhotos = await Promise.all(Array.from({ length: PANEL_LIMITS.photosPerColour + 2 }, (_, index) => photo(`#0000${(index + 16).toString(16)}`)));
    const [p1, p2] = [await photo("#a1a1a1"), await photo("#b2b2b2")];
    const id = idOf(
      await savePanel(ids.brand, null, fresh({ photos: [p1, p2], colours: [{ id: "c1", code: "1", name: "", hex: "", swatch: "", photos: colourPhotos.slice(0, PANEL_LIMITS.photosPerColour) }] }))
    );
    // Two more pictures of the colour than the form holds (an import, the old editor).
    const colour = (await row(id)).variants[0].id;
    await state.db.productImage.updateMany({ where: { publicId: { in: colourPhotos.slice(-2) } }, data: { productId: id, variantId: colour } });

    const { form } = await open(id);
    // The second product photo and the colour's first photo are taken out in the old fields: nothing is deleted.
    await press(id, { photos: [p1], colours: [{ ...form.card.colours[0], photos: form.card.colours[0].photos.slice(1) }] });
    const left = await state.db.productImage.findMany({ where: { productId: id }, include: { media: true } });
    expect(left).toHaveLength(2 + PANEL_LIMITS.photosPerColour + 2);
    expect(left.every((image) => image.media?.kind === "PHOTO")).toBe(true);
    expect(left.filter((image) => image.variantId === colour)).toHaveLength(PANEL_LIMITS.photosPerColour + 2);
    // The bot still sends the first ones: the product's first photo, the colour's first photo.
    const saved = await row(id);
    expect(left.find((image) => image.id === saved.mainImageId)?.publicId).toBe(p1);
    expect(left.find((image) => image.id === saved.variants[0].imageId)?.publicId).toBe(colourPhotos[0]);
  });

  it("saves the status, the code, the attributes, the alternatives and a colour's own price beside the form", async () => {
    const size = await createAttribute(ids.brand, { label: "Taille", type: "CHOICE", unit: null, options: ["S", "M"] });
    const other = idOf(await savePanel(ids.brand, null, fresh({ name: "Plinthe" })));
    const id = idOf(await savePanel(ids.brand, null, fresh({ colours: [{ id: "c1", code: "1", name: "", hex: "", swatch: "", photos: [] }] })));
    expect(
      await press(id, {}, { status: "ARCHIVED", code: "LB-2", attributes: { [size!.key]: "M", unknown: "x" }, related: [{ productId: other, note: "" }], colours: [{ price: "950", available: false }] })
    ).toMatchObject({ ok: true });
    const saved = await getProduct(ids.brand, id);
    expect(saved).toMatchObject({ status: "ARCHIVED", code: "LB-2", attributes: { [size!.key]: "M" }, related: [{ productId: other, note: null }] });
    expect(saved!.variants).toMatchObject([{ code: "1", price: "950", available: false }]);
    // A code another product holds, an alternative of another brand: refused, and nothing is written.
    const clash = idOf(await savePanel(ids.brand, null, fresh({ name: "Corniche" })));
    expect(await press(clash, { name: "Changed" }, { code: "lb-2" })).toMatchObject({ ok: false, error: "duplicate_code" });
    const foreign = idOf(await createProduct(ids.other, productInputSchema.parse({ name: "Elsewhere" })));
    expect(await press(clash, { name: "Changed" }, { related: [{ productId: foreign, note: "" }] })).toMatchObject({ ok: false, error: "unknown_related" });
    expect((await row(clash)).name).toBe("Corniche");
  });

  it("refuses what the form itself would not send, and a picture that is not this card's to use", async () => {
    const id = idOf(await savePanel(ids.brand, null, fresh({})));
    const before = await row(id);
    expect(await press(id, { landingUrl: "javascript:alert(1)" })).toEqual({ ok: false, error: "invalid", detail: "Use an http or https link." });
    expect(await press(id, { faq: [{ question: "واش يتغسل؟", answer: " " }] })).toEqual({ ok: false, error: "invalid", detail: "Write both the worry and its answer." });
    // Another brand's picture, one that does not exist, and one that is another product's.
    const taken = await photo("#c3c3c3");
    idOf(await savePanel(ids.brand, null, fresh({ name: "Plinthe", photos: [taken] })));
    for (const publicId of [await photo("#d4d4d4", ids.other), "Z".repeat(32), taken]) {
      expect(await press(id, { photos: [publicId] })).toMatchObject({ ok: false, error: "unknown_image" });
    }
    expect(await savePanel(ids.brand, "missing", body(await open(id)))).toEqual({ ok: false, error: "not_found" });
    expect(await savePanel(ids.other, id, body(await open(id)))).toEqual({ ok: false, error: "not_found" });
    expect(await row(id)).toEqual(before);
  });
});
