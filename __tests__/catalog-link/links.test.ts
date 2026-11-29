import { describe, expect, it } from "vitest";
import {
  buildCatalogUrl,
  CODE_PREFIX_PATTERN,
  defaultCodePrefix,
  generateCatalogToken,
  hashCatalogToken,
  isCatalogToken,
} from "../../lib/catalog/intake/links";

describe("catalog link tokens", () => {
  it("are 43 characters of 256 random bits, different every time", () => {
    const a = generateCatalogToken();
    expect(a).toHaveLength(43);
    expect(isCatalogToken(a)).toBe(true);
    expect(generateCatalogToken()).not.toBe(a);
  });

  it("are looked up by their SHA-256, never stored as they are", () => {
    const hash = hashCatalogToken("abc");
    expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hashCatalogToken("abd")).not.toBe(hash);
  });

  it("refuse the wrong shapes", () => {
    for (const bad of ["", "short", "x".repeat(44), `${"a".repeat(42)}/`, `${"a".repeat(42)} `]) {
      expect(isCatalogToken(bad)).toBe(false);
    }
  });

  it("make /catalog/<token> on the app's origin, with or without a trailing slash", () => {
    expect(buildCatalogUrl("T", "https://amitec-reply.tech")).toBe("https://amitec-reply.tech/catalog/T");
    expect(buildCatalogUrl("T", "https://amitec-reply.tech/")).toBe("https://amitec-reply.tech/catalog/T");
  });
});

describe("defaultCodePrefix", () => {
  it.each([
    ["Nova Deco", "ND"],
    ["nova deco store", "NDS"],
    ["مكتبة النور", "P"],
    ["Déco 2000", "D"],
    ["", "P"],
    ["A B C D E F G H", "ABCDEF"],
  ])("%s gives %s", (name, prefix) => {
    expect(defaultCodePrefix(name)).toBe(prefix);
    expect(CODE_PREFIX_PATTERN.test(prefix)).toBe(true);
  });

  it("accepts only 1 to 6 capital letters and digits as a prefix", () => {
    for (const ok of ["P", "ND", "AB12", "ABCDEF"]) expect(CODE_PREFIX_PATTERN.test(ok)).toBe(true);
    for (const bad of ["", "nd", "ABCDEFG", "A-B", "A B", "ن"]) expect(CODE_PREFIX_PATTERN.test(bad)).toBe(false);
  });
});
