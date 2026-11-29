import { describe, expect, it } from "vitest";
import { ltr, ltrCodes } from "../../lib/catalog/bidi";

const LRM = "‎";

describe("a dashed code inside Arabic text", () => {
  it("gets a left-to-right mark before it, once", () => {
    expect(ltr("88-01")).toBe(`${LRM}88-01`);
    expect(ltr(ltr("88-01"))).toBe(`${LRM}88-01`);
    expect(ltr("")).toBe("");
  });

  it("marks the known codes that hold a dash, as whole codes only", () => {
    const codes = ["88-01", "8801", "ND-12", null, undefined, " "];
    expect(ltrCodes("اللون 88-01 بني و ND-12", codes)).toBe(`اللون ${LRM}88-01 بني و ${LRM}ND-12`);
    // A code without a dash keeps its order on its own; a longer number is another code.
    expect(ltrCodes("اللون 8801 و 188-012", codes)).toBe("اللون 8801 و 188-012");
    // Marked already: nothing is added twice.
    expect(ltrCodes(ltrCodes("كود 88-01", codes), codes)).toBe(`كود ${LRM}88-01`);
  });

  it("leaves a range or a phone number alone: only the catalog's codes are marked", () => {
    expect(ltrCodes("التوصيل في 24-48 ساعة", ["88-01"])).toBe("التوصيل في 24-48 ساعة");
    expect(ltrCodes("السعر 1500 دج", [])).toBe("السعر 1500 دج");
  });

  it("reads the longest code first", () => {
    expect(ltrCodes("كود 88-01-A", ["88-01", "88-01-A"])).toBe(`كود ${LRM}88-01-A`);
  });
});
