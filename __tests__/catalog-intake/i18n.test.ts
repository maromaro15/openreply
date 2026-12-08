import { describe, expect, it } from "vitest";
import { MESSAGES, OPTION_LABELS, optionLabel, translate } from "@/components/catalog-intake/i18n";

describe("form dictionary", () => {
  it("has the same keys and the same placeholders in both languages", () => {
    expect(Object.keys(MESSAGES.fr).sort()).toEqual(Object.keys(MESSAGES.ar).sort());
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const k of Object.keys(MESSAGES.ar) as (keyof typeof MESSAGES.ar)[]) {
      expect(holes(MESSAGES.fr[k]), k).toBe(holes(MESSAGES.ar[k]));
      expect(MESSAGES.fr[k].includes("|"), k).toBe(MESSAGES.ar[k].includes("|"));
      expect(MESSAGES.fr[k].trim(), k).not.toBe("");
    }
  });
  it("has a label for every option id in both languages", () => {
    for (const lang of ["ar", "fr"] as const) for (const table of Object.values(OPTION_LABELS[lang])) for (const label of Object.values(table)) expect(label).toBeTruthy();
    expect(Object.keys(OPTION_LABELS.fr.material)).toEqual(Object.keys(OPTION_LABELS.ar.material));
  });
  it("fills placeholders and picks the plural form", () => {
    expect(translate("fr", "send.ready", { n: 1 })).toBe("1 produit prêt à envoyer");
    expect(translate("fr", "send.ready", { n: 3 })).toBe("3 produits prêts à envoyer");
    expect(translate("ar", "send.uploading", { i: 3, n: 14 })).toBe("صورة 3 من 14");
  });
  it("shows what the shop owner typed when it is not a known id", () => {
    expect(optionLabel("fr", "material", "pvc")).toBe("PVC");
    expect(optionLabel("fr", "material", "Zinc")).toBe("Zinc");
    expect(optionLabel("ar", "material", "constructor")).toBe("constructor");
    expect(optionLabel("ar", "availability", "low_stock")).toBe("قليل");
  });
});
