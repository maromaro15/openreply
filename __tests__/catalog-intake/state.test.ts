import { describe, expect, it } from "vitest";
import { otherHolderOf, sharedColourCodes } from "@/lib/catalog/intake/client/colours";
import { heldReason, completeness, missingEssentials, photoCount, splitReady } from "@/lib/catalog/intake/client/completeness";
import { codePlaceholder, incCode, parseColourPaste, suggestCode } from "@/lib/catalog/intake/client/codes";
import { hashString, randomId } from "@/lib/catalog/intake/client/ids";
import {
  addOption,
  addProduct,
  collectGarbage,
  contentHash,
  duplicateProduct,
  emptyState,
  needsSending,
  readState,
  removeProduct,
  restoreProduct,
  trashBlobs,
  updateProduct,
  TRASH_MS,
} from "@/lib/catalog/intake/client/state";

describe("ids", () => {
  it("makes ids the schema accepts", () => {
    expect(randomId(8)).toMatch(/^[a-z0-9]{8}$/);
    expect(randomId(16)).toMatch(/^[a-z0-9]{16}$/);
  });
  it("hashes deterministically", () => {
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
  });
});

describe("state", () => {
  it("adds products with a growing auto number that is never reused", () => {
    let s = emptyState();
    const a = addProduct(s, "aaaaaaaa");
    const b = addProduct(a.state, "bbbbbbbb");
    expect([a.product.ac, b.product.ac]).toEqual([1, 2]);
    s = removeProduct(b.state, "bbbbbbbb", 1);
    expect(addProduct(s, "cccccccc").product.ac).toBe(3);
  });

  it("removes a product to the trash and restores it at its place", () => {
    let s = addProduct(emptyState(), "aaaaaaaa").state;
    s = updateProduct(s, "aaaaaaaa", { photos: ["p1", "p2"] });
    s = addProduct(s, "bbbbbbbb").state;
    const p = s.items[0];
    const gone = removeProduct(s, "aaaaaaaa", 10);
    expect(gone.items.map((x) => x.id)).toEqual(["bbbbbbbb"]);
    expect(gone.trash.map((t) => t[0])).toEqual(["p1", "p2"]);
    const back = restoreProduct(gone, p, 0);
    expect(back.items.map((x) => x.id)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    // the restored blobs are referenced again, so housekeeping un-trashes them
    expect(collectGarbage(back, 10 + TRASH_MS * 2).state.trash).toEqual([]);
    expect(collectGarbage(back, 10 + TRASH_MS * 2).remove).toEqual([]);
  });

  it("deletes trashed blobs after 24 h and forgets their upload record", () => {
    let s = trashBlobs({ ...emptyState(), uploaded: { old: "X".repeat(32), keep: "Y".repeat(32) } }, ["old"], 1000);
    let r = collectGarbage(s, 1000 + TRASH_MS - 1);
    expect(r.remove).toEqual([]);
    r = collectGarbage(s, 1000 + TRASH_MS + 1);
    expect(r.remove).toEqual(["old"]);
    expect(Object.keys(r.state.uploaded)).toEqual(["keep"]);
    s = r.state;
    expect(s.trash).toEqual([]);
  });

  it("duplicates after the original with no code, no sent mark and a new colour id", () => {
    let s = addProduct(emptyState(), "aaaaaaaa").state;
    s = updateProduct(s, "aaaaaaaa", {
      name: "Floor",
      code: "X1",
      colours: [{ id: "c1", code: "1", name: "", hex: "", swatch: "", photos: [] }],
      sent: { hash: "h", status: "created", code: "ND-01", at: 1 },
    });
    s = addProduct(s, "bbbbbbbb").state;
    const { state, product } = duplicateProduct(s, "aaaaaaaa", "(copy)", "dddddddd");
    expect(state.items.map((p) => p.id)).toEqual(["aaaaaaaa", "dddddddd", "bbbbbbbb"]);
    expect(product).toMatchObject({ name: "Floor (copy)", code: "", sent: undefined });
    expect(product?.colours[0].id).not.toBe("c1");
    expect(state.items[0].colours[0].id).toBe("c1");
  });

  it("remembers added options once, case-insensitively", () => {
    let s = addOption(emptyState(), "material", " Zinc ");
    s = addOption(s, "material", "zinc");
    s = addOption(s, "material", "");
    expect(s.opts).toEqual({ material: ["Zinc"] });
  });

  it("reads stored junk without throwing", () => {
    expect(readState(null).items).toEqual([]);
    expect(readState({ items: "x" }).items).toEqual([]);
    const s = readState({
      items: [{ id: "bad id" }, { id: "aaaaaaaa", name: 5, photos: ["p", 3], length: { value: "2", unit: "yd" }, colours: [null, { code: "9", hex: "nope" }] }],
      seq: 4,
    });
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ name: "", photos: ["p"], length: { value: "2", unit: "m" } });
    expect(s.items[0].colours).toHaveLength(1);
    expect(s.items[0].colours[0].hex).toBe("");
    expect(s.seq).toBeGreaterThanOrEqual(4);
  });
});

describe("changed since sent", () => {
  it("is true until sent, false after, true again after an edit", () => {
    let s = addProduct(emptyState(), "aaaaaaaa").state;
    s = updateProduct(s, "aaaaaaaa", { name: "A" });
    let p = s.items[0];
    expect(needsSending(p)).toBe(true);
    p = { ...p, sent: { hash: contentHash(p), status: "created", code: "ND-01", at: 5 } };
    expect(needsSending(p)).toBe(false);
    expect(needsSending({ ...p, name: "B" })).toBe(true);
    expect(needsSending({ ...p, colours: [{ id: "c", code: "1", name: "", hex: "", swatch: "", photos: [] }] })).toBe(true);
    // the sent mark itself and the placeholder number are not content
    expect(contentHash({ ...p, ac: 99 })).toBe(contentHash(p));
  });
});

describe("the same colour code in two products", () => {
  const colour = (code: string) => ({ id: code, code, name: "", hex: "", swatch: "", photos: [] });
  const items = [
    { id: "a", name: "ورق الجدران", colours: [colour("8801"), colour("8805")] },
    { id: "b", name: " ", colours: [colour("88-01"), colour("")] },
    { id: "c", name: "Sol", colours: [colour("9000")] },
  ];
  it("is found the way the bot compares codes, with the products that hold it", () => {
    expect(sharedColourCodes(items)).toEqual([{ code: "8801", products: ["ورق الجدران", ""] }]);
    expect(sharedColourCodes([items[0], items[2]])).toEqual([]);
  });
  it("names the other product while a colour is typed, never the product itself", () => {
    expect(otherHolderOf(items, "b", "٨٨٠١")?.name).toBe("ورق الجدران");
    expect(otherHolderOf(items, "a", "8805")).toBeNull();
    expect(otherHolderOf(items, "c", " ")).toBeNull();
  });
});

describe("completeness", () => {
  it("counts the ten essentials", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    expect(completeness(product)).toBe(0);
    expect(missingEssentials(product)).toHaveLength(10);
    const full = {
      ...product,
      name: "A",
      photos: ["p"],
      price: "5",
      priceUnit: "roll",
      length: { value: "3", unit: "m" as const },
      width: { value: "1", unit: "m" as const },
      availability: "in_stock",
      material: "pvc",
      category: "floor",
      singleColour: true,
    };
    expect(completeness(full)).toBe(100);
    expect(completeness({ ...full, singleColour: false })).toBe(90);
    expect(completeness({ ...full, singleColour: false, colours: [{ id: "c", code: "", name: "beige", hex: "", swatch: "", photos: [] }] })).toBe(100);
  });
  it("asks for the size by what the price is for", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    const sizes = (priceUnit: string) => missingEssentials({ ...product, priceUnit }).filter((k) => k === "length" || k === "width");
    expect(sizes("roll")).toEqual(["length", "width"]);
    // By the metre the shop cuts the length; by the square metre the size is optional.
    expect(sizes("linear_m")).toEqual(["width"]);
    expect(sizes("sqm")).toEqual([]);
    expect(completeness({ ...product, priceUnit: "sqm" })).toBe(13);
  });
  it("requires a name and a photo to send, the rest is advisory", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    expect(heldReason(product)).toBe("both");
    expect(heldReason({ ...product, name: " A " })).toBe("photo");
    expect(heldReason({ ...product, photos: ["p"] })).toBe("name");
    expect(heldReason({ ...product, name: "A", photos: ["p"] })).toBeNull();
    const r = splitReady([product, { ...product, id: "bbbbbbbb", name: "A", photos: ["p"] }]);
    expect(r.ready.map((p) => p.id)).toEqual(["bbbbbbbb"]);
    expect(r.held[0].reason).toBe("both");
  });
  it("counts colour photos but not swatches", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    expect(photoCount({ ...product, photos: ["a"], colours: [{ id: "c", code: "1", name: "", hex: "", swatch: "w", photos: ["b", "c"] }] })).toBe(3);
  });
});

describe("codes", () => {
  it("builds the placeholder", () => {
    expect(codePlaceholder("ND", 3)).toBe("ND-03");
    expect(codePlaceholder("ND", 100)).toBe("ND-100");
  });
  it("increments codes keeping padding and suffix", () => {
    expect(incCode("88021")).toBe("88022");
    expect(incCode("A009")).toBe("A010");
    expect(incCode("12-x")).toBe("13-x");
    expect(incCode("abc")).toBe("");
  });
  it("suggests the next unused code", () => {
    expect(suggestCode(["100", "101"], -1)).toBe("102");
    expect(suggestCode(["100", "102"], 1)).toBe("101");
    expect(suggestCode([], -1)).toBe("");
  });
  it("parses pasted colour lists", () => {
    expect(parseColourPaste("88021 بيج\n88022 - رمادي، 88023; AB-12: Blue | nonsense")).toEqual([
      { code: "88021", name: "بيج" },
      { code: "88022", name: "رمادي" },
      { code: "88023", name: "" },
      { code: "AB-12", name: "Blue" },
    ]);
  });
});

import { applyDraft, discardedBlobs, draftOf, isDuplicateCode, isEmptyDraft, nextIncompleteColour } from "@/lib/catalog/intake/client/colours";
import type { PhoneColour } from "@/lib/catalog/intake/client/types";

const col = (code: string, over: Partial<PhoneColour> = {}): PhoneColour => ({ id: `id${code}`, code, name: "", hex: "", swatch: "", photos: [], ...over });

describe("colour studio drafts", () => {
  it("drops an empty draft and keeps one with only a name", () => {
    expect(isEmptyDraft(draftOf([], -1))).toBe(true);
    expect(isEmptyDraft({ ...draftOf([], -1), name: "Beige" })).toBe(false);
    // a sample or photos alone are not a colour: it needs a code or a name
    expect(isEmptyDraft({ ...draftOf([], -1), hex: "#aabbcc", swatch: "w", photos: ["p"] })).toBe(true);
  });
  it("flags a code already used by another colour of the product", () => {
    const l = [col("1"), col("2")];
    expect(isDuplicateCode(l, -1, "2")).toBe(true);
    expect(isDuplicateCode(l, 1, "2")).toBe(false);
    expect(isDuplicateCode(l, 0, " 2 ")).toBe(true);
    expect(isDuplicateCode(l, -1, "")).toBe(false);
    expect(isDuplicateCode([col("AB-1")], -1, "ab-1")).toBe(true);
  });
  it("adds a new colour and trashes what was let go, not what is kept", () => {
    const l = [col("1", { swatch: "w1", photos: ["a", "b"] })];
    const d = { ...draftOf(l, 0), swatch: "w2", photos: ["a"], removed: ["w1", "b", "a"] };
    const r = applyDraft(l, d);
    expect(r.colours[0]).toMatchObject({ id: "id1", swatch: "w2", photos: ["a"] });
    expect(r.trash.sort()).toEqual(["b", "w1"]);
    const added = applyDraft(l, { ...draftOf(l, -1), code: " 7 ", name: "Gris" });
    expect(added.colours).toHaveLength(2);
    expect(added.index).toBe(1);
    expect(added.colours[1]).toMatchObject({ code: "7", name: "Gris" });
  });
  it("finds the next colour still missing a sample or a name", () => {
    const l = [col("1", { hex: "#aaaaaa", name: "a" }), col("2", { hex: "#aaaaaa", name: "b" }), col("3", { name: "c" }), col("4", { hex: "#111111", name: "d" })];
    expect(nextIncompleteColour(l, 0)).toBe(2);
    expect(nextIncompleteColour(l, 2)).toBe(-1);
    expect(nextIncompleteColour(l, -1)).toBe(-1);
  });
});

describe("review fixes (state)", () => {
  it("gives a blob let go twice a fresh 24 h, once in the trash", () => {
    const s = trashBlobs(trashBlobs(emptyState(), ["a", "b"], 1000), ["a"], 5000);
    expect(s.trash).toEqual([["b", 1000], ["a", 5000]]);
  });
  it("caches the content hash per product object and ignores the failed mark", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    expect(contentHash({ ...product, failed: true })).toBe(contentHash(product));
    expect(contentHash(product)).toBe(contentHash(product));
  });
  it("clears the refused mark when the product is edited", () => {
    let s = addProduct(emptyState(), "aaaaaaaa").state;
    s = { ...s, items: s.items.map((p) => ({ ...p, failed: true })) };
    expect(updateProduct(s, "aaaaaaaa", { name: "x" }).items[0].failed).toBeUndefined();
  });
  it("holds a product whose photo is gone from the phone", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    const p = { ...product, name: "A", photos: ["p1"] };
    expect(heldReason(p, new Set(["p1"]))).toBe("lost");
    expect(heldReason(p, new Set(["other"]))).toBeNull();
    expect(splitReady([p], new Set(["p1"])).held[0].reason).toBe("lost");
  });
});

describe("studio cancel", () => {
  it("throws away only what the draft made", () => {
    const l = [col("1", { swatch: "w1", photos: ["a"] })];
    const orig = draftOf(l, 0);
    const d = { ...orig, swatch: "w2", photos: ["a", "n"], removed: ["w1", "x"] };
    expect(discardedBlobs(orig, d).sort()).toEqual(["n", "w2", "x"]);
    expect(discardedBlobs(orig, orig)).toEqual([]);
  });
});

import { heldCounts } from "@/lib/catalog/intake/client/completeness";
describe("held-back counts", () => {
  it("counts each reason", () => {
    const { product } = addProduct(emptyState(), "aaaaaaaa");
    const h = [{ product, reason: "name" as const }, { product, reason: "lost" as const }, { product, reason: "name" as const }];
    expect(heldCounts(h)).toEqual({ name: 2, photo: 0, both: 0, lost: 1 });
  });
});
