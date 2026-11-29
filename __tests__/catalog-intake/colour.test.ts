import { describe, expect, it } from "vitest";
import {
  analyse,
  COLOUR_NAMES,
  lab,
  nameOf,
  nearestNames,
  safeHex,
  samplePatch,
  squareAround,
  suggestName,
  swatchCrop,
  tapToUV,
} from "@/lib/catalog/intake/client/colour";

const px = (rgb: number[], n: number) => Array.from({ length: n }, () => [...rgb, 255]).flat();

describe("colour maths", () => {
  it("has 27 names in both languages", () => {
    expect(COLOUR_NAMES).toHaveLength(27);
    expect(new Set(COLOUR_NAMES.map((c) => c.fr)).size).toBe(27);
  });
  it("converts to Lab (white and black)", () => {
    expect(lab("#ffffff")[0]).toBeCloseTo(100, 0);
    expect(lab("#000000")[0]).toBeCloseTo(0, 0);
  });
  it("falls back on a bad hex", () => {
    expect(safeHex("red")).toBe("#d8cbbd");
    expect(safeHex("#AABBCC")).toBe("#AABBCC");
  });
  it("names the nearest colour in either language", () => {
    expect(nameOf("#d6c3a3", "ar")).toBe("بيج");
    expect(nameOf("#d6c3a3", "fr")).toBe("Beige");
    expect(nearestNames("#161616", "fr", 3)[0]).toBe("Noir");
    expect(nearestNames("#161616", "fr", 3)).toHaveLength(3);
  });
  it("finds the dominant colour of a patch", () => {
    const data = [...px([200, 30, 30], 80), ...px([20, 20, 200], 20)];
    const a = analyse(data);
    expect(a.hex).toBe("#c81e1e");
    expect(a.second).toBe("#1414c8");
  });
  it("ignores a small second colour and handles an empty patch", () => {
    expect(analyse([...px([10, 200, 10], 95), ...px([0, 0, 0], 5)]).second).toBeUndefined();
    expect(analyse([]).hex).toBe("#d8cbbd");
    expect(analyse(px([128, 128, 128], 400)).hex).toBe("#808080");
  });
  it("suggests one name, or two joined in the page language", () => {
    expect(suggestName({ hex: "#d6c3a3" }, "fr")).toBe("Beige");
    expect(suggestName({ hex: "#d6c3a3", second: "#6e4a2f" }, "fr")).toBe("Beige avec Marron");
    expect(suggestName({ hex: "#d6c3a3", second: "#6e4a2f" }, "ar")).toBe("بيج مع بني");
    expect(suggestName({ hex: "#d6c3a3", second: "#d5c2a2" }, "fr")).toBe("Beige");
  });
});

describe("tap to pixel", () => {
  it("centres a square on the tap and keeps it inside the image", () => {
    expect(squareAround(0.5, 0.5, 1000, 800, 100)).toEqual({ x: 450, y: 350, size: 100 });
    expect(squareAround(0, 0, 1000, 800, 100)).toEqual({ x: 0, y: 0, size: 100 });
    expect(squareAround(1, 1, 1000, 800, 100)).toEqual({ x: 900, y: 700, size: 100 });
    expect(squareAround(0.5, 0.5, 50, 40, 100).size).toBe(40);
  });
  it("sizes the sample patch at 8% of the short side, at least 16", () => {
    expect(samplePatch(0.5, 0.5, 1600, 1000).size).toBe(80);
    expect(samplePatch(0.5, 0.5, 100, 100).size).toBe(16);
  });
  it("sizes the swatch crop between 120 and 480", () => {
    expect(swatchCrop(0.5, 0.5, 1600, 1000).size).toBe(180);
    expect(swatchCrop(0.5, 0.5, 400, 400).size).toBe(120);
    expect(swatchCrop(0.5, 0.5, 4000, 4000).size).toBe(480);
  });
  it("turns a tap into 0..1 and rejects outside taps", () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(tapToUV(110, 70, rect)).toEqual({ u: 0.5, v: 0.5 });
    expect(tapToUV(5, 70, rect)).toBeNull();
    expect(tapToUV(110, 130, rect)).toBeNull();
    expect(tapToUV(1, 1, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
});
