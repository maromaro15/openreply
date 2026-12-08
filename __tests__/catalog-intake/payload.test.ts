import { describe, expect, it } from "vitest";
import { intakeSubmitSchema } from "@/lib/catalog/intake/schema";
import { blobsToUpload, buildProductPayload, buildSubmitBody, normDigits } from "@/lib/catalog/intake/client/payload";
import { blankProduct } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";

const pid = (c: string) => c.repeat(32);

function full(): PhoneProduct {
  return {
    ...blankProduct("abcd1234", 1),
    name: "  Flooring SPC ",
    code: "",
    photos: ["b1", "b2", "b1"],
    price: "4 500,5",
    priceUnit: "sqm",
    length: { value: "3", unit: "m" },
    width: { value: "", unit: "m" },
    availability: "low_stock",
    material: "Zinc (typed)",
    category: "floor",
    colours: [
      { id: "c1", code: "88021", name: "Beige", hex: "#d6c3a3", swatch: "w1", photos: ["b3"] },
      { id: "c2", code: "88021", name: "Dup", hex: "", swatch: "", photos: [] },
      { id: "c3", code: "", name: "", hex: "", swatch: "", photos: [] },
    ],
    look: ["marble"],
    thickness: { value: "4.5", unit: "mm" },
    water: "yes",
    heat: "",
    features: ["no_dust"],
    faq: [
      { question: "Washable?", answer: "Yes" },
      { question: "  ", answer: "x" },
      { question: "Bathroom?", answer: "" },
    ],
    landingUrl: "https://example.com/p",
    privateNote: "p".repeat(5000),
    description: "d".repeat(5000),
  };
}
const uploaded = { b1: pid("a"), b2: pid("b"), b3: pid("c"), w1: pid("d") };

describe("payload", () => {
  it("builds a product the submit schema accepts", () => {
    const body = buildSubmitBody([full()], uploaded, "send12345", "fr");
    expect(body).not.toBeNull();
    const parsed = intakeSubmitSchema.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    if (!parsed.success) return;
    const p = parsed.data.products[0];
    expect(p.name).toBe("Flooring SPC");
    expect(p.photos).toEqual([pid("a"), pid("b")]);
    expect(p.length).toEqual({ value: "3", unit: "m" });
    expect(p.width).toBeUndefined();
    expect(p.faq).toEqual([
      { question: "Washable?", answer: "Yes" },
      { question: "Bathroom?", answer: undefined },
    ]);
    expect(p.description).toHaveLength(2000);
    expect(p.privateNote).toHaveLength(1000);
    expect(p.heat).toBeUndefined();
    expect(p.colours.map((c) => c.code)).toEqual(["88021", "88021-2"]); // the one with neither code nor name is left out
    expect(p.colours[0]).toMatchObject({ hex: "#d6c3a3", photos: [pid("c")] });
    expect(p.colours[0].swatch).toBe(pid("d")); // kept as the colour's chip, even with a photo
    expect(p.singleColour).toBe(false);
  });

  it("refuses to build while a photo has no server id", () => {
    const p = full();
    expect(blobsToUpload(p, { b1: pid("a") }).sort()).toEqual(["b2", "b3", "w1"]);
    expect(buildProductPayload(p, { b1: pid("a") })).toBeNull();
    expect(buildSubmitBody([p], { b1: pid("a") }, "send12345", "ar")).toBeNull();
  });

  it("sends 'one colour only' only when no colour was added", () => {
    const base = { ...blankProduct("abcd1234", 1), name: "A", photos: ["b1"], singleColour: true };
    expect(buildProductPayload(base, uploaded)?.singleColour).toBe(true);
    expect(buildProductPayload({ ...base, colours: full().colours.slice(0, 1) }, uploaded)?.singleColour).toBe(false);
  });

  it("caps photos and colours at the schema limits", () => {
    const p: PhoneProduct = {
      ...blankProduct("abcd1234", 1),
      name: "A",
      photos: Array.from({ length: 9 }, (_, i) => `x${i}`),
      colours: Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, code: `${i}`, name: "", hex: "", swatch: "", photos: [] })),
    };
    const map = Object.fromEntries(p.photos.map((id) => [id, pid("z")]));
    expect(intakeSubmitSchema.safeParse(buildSubmitBody([p], map, "send12345", "ar")).success).toBe(true);
  });

  it("names a colour by its name when it has no code, and compares codes without case", () => {
    const p: PhoneProduct = {
      ...blankProduct("abcd1234", 1),
      name: "A",
      photos: ["b1"],
      colours: [
        { id: "1", code: "", name: "Beige", hex: "", swatch: "", photos: [] },
        { id: "2", code: "beige", name: "", hex: "", swatch: "", photos: [] },
      ],
    };
    expect(buildProductPayload(p, { b1: pid("a") })?.colours?.map((c) => c.code)).toEqual(["Beige", "beige-2"]);
  });

  it("turns Arabic keyboard digits into ASCII and leaves the rest as typed", () => {
    expect(normDigits("٤٥٠٠٫٥")).toBe("4500.5");
    expect(normDigits("۱۲۳")).toBe("123");
    expect(normDigits("4 500,5 DA")).toBe("4 500,5 DA");
    const p: PhoneProduct = { ...blankProduct("abcd1234", 1), name: "A", photos: ["b1"], price: "٤٥٠٠", wholesalePrice: "٣٫٥", length: { value: "٣", unit: "m" } };
    const out = buildProductPayload(p, { b1: pid("a") });
    expect([out?.price, out?.wholesalePrice, out?.length?.value]).toEqual(["4500", "3.5", "3"]);
  });

  it("sends a server photo id once when two blobs map to the same one", () => {
    const p: PhoneProduct = { ...blankProduct("abcd1234", 1), name: "A", photos: ["b1", "b2"] };
    expect(buildProductPayload(p, { b1: pid("a"), b2: pid("a") })?.photos).toEqual([pid("a")]);
  });
});

describe("colour swatch", () => {
  it("is uploaded and sent even when the colour has photos (the chip; the bot sends the photos)", () => {
    const p: PhoneProduct = {
      ...blankProduct("abcd1234", 1),
      name: "A",
      photos: ["b1"],
      colours: [
        { id: "1", code: "1", name: "", hex: "#aabbcc", swatch: "w1", photos: ["b3"] },
        { id: "2", code: "2", name: "", hex: "#112233", swatch: "w2", photos: [] },
      ],
    };
    expect(blobsToUpload(p, {}).sort()).toEqual(["b1", "b3", "w1", "w2"]);
    const out = buildProductPayload(p, { b1: pid("a"), b3: pid("c"), w1: pid("d"), w2: pid("e") });
    expect(out?.colours?.[0]).toMatchObject({ hex: "#aabbcc", swatch: pid("d"), photos: [pid("c")] });
    expect(out?.colours?.[1].swatch).toBe(pid("e"));
  });
});
