import { describe, expect, it } from "vitest";
import { bidiSafe, ltr, withoutBidiMarks } from "@/lib/bidi";

const LRM = "‎";
const RLM = "‏";

describe("numbers and codes inside Arabic text", () => {
  it("marks one code once", () => {
    expect(ltr("88-01")).toBe(`${LRM}88-01`);
    expect(ltr(ltr("88-01"))).toBe(`${LRM}88-01`);
    expect(ltr("")).toBe("");
  });

  it("marks every number made of several groups: phone, price, code, size", () => {
    expect(bidiSafe("اتصل بنا على 0550 12 34 56")).toBe(`اتصل بنا على ${LRM}0550 12 34 56`);
    expect(bidiSafe("الرقم +213 550 12 34 56 كل يوم")).toBe(`الرقم ${LRM}+213 550 12 34 56 كل يوم`);
    expect(bidiSafe("السعر 4 500 دج")).toBe(`السعر ${LRM}4 500 دج`);
    expect(bidiSafe("اللون 88-01 بني")).toBe(`اللون ${LRM}88-01 بني`);
    expect(bidiSafe("رقم الطلب 16-245-778901")).toBe(`رقم الطلب ${LRM}16-245-778901`);
    expect(bidiSafe("المقاس 3.5 x 2.6 متر")).toBe(`المقاس ${LRM}3.5 x 2.6 متر`);
    expect(bidiSafe("التوصيل في 24-48 ساعة")).toBe(`التوصيل في ${LRM}24-48 ساعة`);
  });

  it("leaves alone what already reads right", () => {
    // One group, and codes that start with a Latin letter.
    expect(bidiSafe("السعر 1500 دج")).toBe("السعر 1500 دج");
    expect(bidiSafe("رقم التتبع DZ-SE-20261202-00012 والكود ND-05")).toBe("رقم التتبع DZ-SE-20261202-00012 والكود ND-05");
    // Links and e-mail addresses, exactly as written.
    expect(bidiSafe("شوفو هنا https://example.com/p/12-34 و shop@example.com")).toBe("شوفو هنا https://example.com/p/12-34 و shop@example.com");
    // A text without Arabic.
    expect(bidiSafe("Livraison 24-48 h, tel 0550 12 34 56")).toBe("Livraison 24-48 h, tel 0550 12 34 56");
    expect(bidiSafe("")).toBe("");
  });

  it("marks a number sent alone, which an Arabic screen would flip", () => {
    expect(bidiSafe("0550 12 34 56")).toBe(`${LRM}0550 12 34 56`);
    expect(bidiSafe("+213 550 12 34 56")).toBe(`${LRM}+213 550 12 34 56`);
    expect(bidiSafe("1500")).toBe("1500");
  });

  it("keeps an Arabic line right to left when it starts with a number or a code", () => {
    expect(bidiSafe("0550 12 34 56 هذا رقم المحل")).toBe(`${RLM}${LRM}0550 12 34 56 هذا رقم المحل`);
    expect(bidiSafe("ND-05 متوفر في المحل")).toBe(`${RLM}ND-05 متوفر في المحل`);
    // Line by line.
    expect(bidiSafe("مرحبا\n0550 12 34 56 للطلب\nMerci")).toBe(`مرحبا\n${RLM}${LRM}0550 12 34 56 للطلب\nMerci`);
  });

  it("gives the same text when run twice, and the marks come off again", () => {
    const text = "0550 12 34 56 رقمنا، اللون 88-01 بـ 4 500 دج\nالتوصيل 24-48 ساعة";
    const safe = bidiSafe(text);
    expect(bidiSafe(safe)).toBe(safe);
    expect(bidiSafe(`كود ${ltr("88-01")}`)).toBe(`كود ${LRM}88-01`);
    expect(withoutBidiMarks(safe)).toBe(text);
  });
});
