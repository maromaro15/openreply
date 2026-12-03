import { describe, expect, it } from "vitest";
import {
  CODE_PREFIX_INPUT,
  countLabel,
  descriptionLines,
  formatPrice,
  ownerNoteLines,
  normalizePrefix,
  safeHex,
} from "@/components/facebook/catalog-review-helpers";

describe("catalog review helpers", () => {
  it("splits the description into its facts", () => {
    expect(descriptionLines("A\n\n  B  \r\nC")).toEqual(["A", "B", "C"]);
    expect(descriptionLines(null)).toEqual([]);
  });

  it("lets only plain hex colours into a style", () => {
    expect(safeHex("#ff5a1f")).toBe("#ff5a1f");
    expect(safeHex("#FFF")).toBe("#FFF");
    expect(safeHex("red; background:url(x)")).toBeNull();
    expect(safeHex("#12")).toBeNull();
    expect(safeHex(null)).toBeNull();
  });

  it("normalizes the code prefix like the server wants it", () => {
    expect(normalizePrefix("nd-1 2")).toBe("ND12");
    expect(normalizePrefix("abcdefghi")).toBe("ABCDEF");
    expect(CODE_PREFIX_INPUT.test(normalizePrefix("x y"))).toBe(true);
    expect(CODE_PREFIX_INPUT.test("")).toBe(false);
  });

  it("marks a cut-short count", () => {
    expect(countLabel(200, true)).toBe("200+");
    expect(countLabel(3, false)).toBe("3");
  });

  it("adds the currency to a bare price only", () => {
    expect(formatPrice("850")).toBe("850 دج");
    expect(formatPrice("12500.5")).toBe("12500.5 دج");
    expect(formatPrice("850 دج")).toBe("850 دج");
    expect(formatPrice("من 800 إلى 900")).toBe("من 800 إلى 900");
    expect(formatPrice("")).toBeNull();
  });

  it("drops the origin line from the owner's note", () => {
    expect(ownerNoteLines("من رابط الكاتالوج")).toEqual([]);
    expect(ownerNoteLines("من رابط الكاتالوج: تعديل على منتج مقبول")).toEqual([]);
    expect(ownerNoteLines("من رابط الكاتالوج\nملاحظة خاصة: x\nأسئلة بلا جواب: y")).toEqual([
      "ملاحظة خاصة: x",
      "أسئلة بلا جواب: y",
    ]);
  });
});
