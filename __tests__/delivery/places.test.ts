/** The one list of places every company maps to: typos, French, numbers, communes. */
import { describe, expect, it } from "vitest";
import { findPlace, placeName } from "@/lib/delivery/places";

const wilaya = (text: string, numbers = false) => {
  const place = findPlace(text, { numbers });
  return place && place.kind !== "ambiguous" ? place.wilaya : place?.kind ?? null;
};

describe("findPlace", () => {
  it.each([
    ["سطيف", 19],
    ["سطبف", 19],
    ["Stif", 19],
    ["Constantin", 25],
    ["tizi ouzo", 15],
    ["Alger", 16],
  ])("«%s» is wilaya %s", (text, expected) => {
    expect(wilaya(text)).toBe(expected);
  });

  it("reads a lone number only in a message about delivery", () => {
    expect(wilaya("19", true)).toBe(19);
    expect(wilaya("التوصيل ل 19", true)).toBe(19);
    expect(wilaya("نحب 19", false)).toBeNull();
    expect(wilaya("نحب 2 و 19", true)).toBeNull();
  });

  it("finds a commune and names it with its wilaya", () => {
    const place = findPlace("bir el djir");
    expect(place).toMatchObject({ kind: "commune", wilaya: 31 });
    expect(place && place.kind !== "ambiguous" && placeName(place, "fr")).toMatch(/\(Oran\)$/);
    expect(findPlace("Bab El Oued")).toMatchObject({ kind: "commune", wilaya: 16 });
  });

  it("asks which one when a commune's name is in several wilayas", () => {
    const place = findPlace("العلمة");
    expect(place?.kind).toBe("ambiguous");
    expect(place?.kind === "ambiguous" && place.options.map((option) => option.wilaya).sort()).toEqual(expect.arrayContaining([19]));
    expect(findPlace("عين البيضاء ورقلة")).toMatchObject({ kind: "commune", wilaya: 30 });
  });

  it("does not take the words of the question for a place", () => {
    expect(findPlace("شحال التوصيل؟", { numbers: true })).toBeNull();
    expect(findPlace("prix de la livraison", { numbers: true })).toBeNull();
  });
});
