/**
 * An Excel/CSV import publishes a draft whose code it reuses, because the
 * import is a person's decision. A draft from the catalog link is the shop
 * owner's words, waiting for the brand's review: the import may fill it, never
 * publish it.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ prisma: {} }));

import { noFacts } from "../../lib/catalog/facts";
import { mergeUpdate } from "../../lib/catalog/import/apply";
import type { ImportColumns } from "../../lib/catalog/import/catalog";
import { productInputSchema, type ProductDetail } from "../../lib/catalog/products";

const existing = (overrides: Partial<ProductDetail>): ProductDetail => ({
  id: "p1",
  status: "DRAFT",
  source: "POST",
  sourceRef: "ref",
  name: "Lambris",
  code: "WP-1",
  price: null,
  available: true,
  landingUrl: null,
  description: null,
  facts: noFacts(),
  howToUse: null,
  attributes: {},
  strengths: [],
  comparisons: null,
  suitableFor: null,
  category: null,
  objections: [],
  mainImage: null,
  images: [],
  variants: [],
  related: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

const columns: ImportColumns = { fields: new Set(["price"]), attributes: new Set() };
const row = productInputSchema.parse({ name: "Lambris", code: "WP-1", price: "900" });

describe("mergeUpdate and drafts", () => {
  it("still publishes the draft of a post, as before: the import is a person's decision", () => {
    expect(mergeUpdate(existing({ source: "POST" }), row, columns).status).toBe("ACTIVE");
    expect(mergeUpdate(existing({ source: "IMPORT" }), row, columns).status).toBe("ACTIVE");
  });

  it("keeps a draft of the catalog link a draft, and still fills its fields", () => {
    const merged = mergeUpdate(existing({ source: "CATALOG_LINK" }), row, columns);
    expect(merged.status).toBe("DRAFT");
    expect(merged.price).toBe("900");
  });

  it("changes no other state", () => {
    expect(mergeUpdate(existing({ status: "ARCHIVED", source: "CATALOG_LINK" }), row, columns).status).toBe("ARCHIVED");
    expect(mergeUpdate(existing({ status: "ACTIVE", source: "CATALOG_LINK" }), row, columns).status).toBe("ACTIVE");
  });
});
