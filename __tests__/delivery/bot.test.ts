/**
 * The bot's delivery answers (lib/delivery/bot.ts) with the fake company:
 * prices, tracking by code and by phone, several parcels, the office, a
 * wrong code, the company down. No model and no network.
 */
import { describe, expect, it } from "vitest";
import { findCode, findPhone, isRatesQuestion, isTrackingQuestion, planDelivery, ratesSaid, TRACK_FOOTER, withDelivery, type DeliveryTurnInput } from "@/lib/delivery/bot";
import { fakeDelivery } from "@/lib/delivery/providers/fake";
import type { BotDelivery } from "@/lib/delivery/store";
import type { Parcel } from "@/lib/delivery/types";

async function answer<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, value: await run() };
  } catch (error) {
    return { ok: false as const, why: (error as Error).message };
  }
}

/** The fake company as the bot sees it; tenant "down" never answers. */
function company(tenant = "shop", track?: (code: string) => Promise<Parcel | null>): BotDelivery {
  const keys = { tenant, apiKey: "key" };
  return {
    company: "Fake Express",
    looksLikeCode: (text) => fakeDelivery.looksLikeCode(text),
    rate: (wilaya) => answer(async () => (await fakeDelivery.getRates(keys)).find((rate) => rate.wilaya === wilaya) ?? null),
    track: (code) => answer(() => (track ?? ((value: string) => fakeDelivery.trackParcel(keys, value)))(code)),
    byPhone: (phone) => answer(() => fakeDelivery.findParcelsByPhone(keys, phone)),
  };
}

const turn = (customerText: string, pageTexts: string[] = [], more: Partial<DeliveryTurnInput> = {}): DeliveryTurnInput => ({
  customerText,
  pageTexts,
  modelAsked: { rates: false, track: false },
  takePhoneSearch: async () => true,
  ...more,
});

const lines = async (input: DeliveryTurnInput, delivery = company()) => {
  const plan = await planDelivery(input, delivery);
  return plan?.kind === "reply" ? plan.lines : plan;
};

describe("delivery prices", () => {
  it("gives the office and home prices of a wilaya, in Darija", async () => {
    expect(await lines(turn("شحال التوصيل لسطيف؟"))).toEqual(["🚚 التوصيل لـسطيف:\n🏢 للمكتب: 700 دج\n🏠 للدار: 900 دج"]);
  });

  it("reads a misspelt wilaya, a French name and a wilaya number", async () => {
    expect((await lines(turn("شحال التوصيل لسطبف")))?.toString()).toContain("سطيف");
    expect(await lines(turn("livraison pour Constantine combien ?"))).toEqual(["🚚 Livraison pour Constantine :\n🏢 Au bureau : 300 DA\n🏠 À domicile : 500 DA"]);
    expect((await lines(turn("التوصيل ل 16 بشحال")))?.toString()).toContain("🏠 للدار: 600 دج");
  });

  it("asks the wilaya like a seller, once more with an example, then lets the model answer", async () => {
    const [ask] = (await lines(turn("شحال التوصيل؟"))) as string[];
    expect(ask).toContain("لأي ولاية");
    expect((await lines(turn("19", [ask])))?.toString()).toContain("سطيف");
    const [again] = (await lines(turn("ههه", [ask]))) as string[];
    expect(again).toContain("مثلا: سطيف ولا 19");
    expect(await lines(turn("ههه", [ask, again]))).toBeNull();
    // Still asking the price: the owner is asked, never silence.
    expect(await lines(turn("شحال التوصيل لعندنا؟", [ask, again]))).toMatchObject({ kind: "owner", topic: "rates" });
    // A whole sentence after our question: they moved on.
    expect(await lines(turn("عندكم اللون الأحمر في هذا الموديل؟", [ask]))).toBeNull();
  });

  it("uses the order's wilaya when they ask without naming one", async () => {
    expect((await lines(turn("شحال التوصيل؟", [], { wilayaHints: ["19 - Sétif"] })))?.toString()).toContain("سطيف");
  });

  it("asks which one for a commune in several wilayas", async () => {
    const [which] = (await lines(turn("شحال التوصيل للعلمة"))) as string[];
    expect(which).toMatch(/^هذي البلدية كاينة في أكثر من ولاية: .*سطيف/);
  });

  it("never tells the shop's own wilaya it is not delivered: the owner answers", async () => {
    const plan = await planDelivery(turn("التوصيل لجانت شحال؟", [], { homeWilayas: [56] }), company());
    expect(plan).toMatchObject({ kind: "owner", topic: "rates" });
    expect(plan?.kind === "owner" && plan.note).toContain("ولاية المحل");
    // Another wilaya than the shop's: said plainly as before.
    expect(await lines(turn("التوصيل لجانت شحال؟", [], { homeWilayas: [19] }))).toEqual(["🚚 سمحلي، التوصيل ما يوصلش لـجانت دروك 🙏"]);
    // The shop's wilaya with a price: the price.
    expect((await lines(turn("شحال التوصيل لسطيف؟", [], { homeWilayas: [19] })))?.toString()).toContain("🏢 للمكتب: 700 دج");
  });

  it("says plainly where the company does not deliver, or only at home", async () => {
    expect(await lines(turn("التوصيل لجانت شحال؟"))).toEqual(["🚚 سمحلي، التوصيل ما يوصلش لـجانت دروك 🙏"]);
    expect((await lines(turn("شحال التوصيل لإليزي"))) as string[]).toEqual([expect.stringContaining("ما كاينش مكتب تمّا")]);
  });

  it("follows the model's delivery_price, and stays quiet otherwise", async () => {
    expect((await lines(turn("ولسطيف؟", [], { modelAsked: { rates: true, track: false } })))?.toString()).toContain("للمكتب");
    expect(await lines(turn("عندكم اللون الأحمر؟"))).toBeNull();
  });

  it("gives the company's prices to the knowledge base for the next turns", () => {
    expect(ratesSaid(["سلام", "🚚 التوصيل لـسطيف:\n🏢 للمكتب: 700 دج\n🏠 للدار: 900 دج"])).toEqual([
      { kind: "DELIVERY", title: "التوصيل لـسطيف", content: "", price: "🏢 للمكتب: 700 دج، 🏠 للدار: 900 دج", isActive: true },
    ]);
  });

  it("puts the prices first, then the model's own words, never the short word of an empty reply", () => {
    const plan = { kind: "reply" as const, topic: "rates" as const, lines: ["🚚 …"] };
    expect(withDelivery("تحب تكمل الطلبية؟", plan, ["تفضل."])).toEqual(["🚚 …", "تحب تكمل الطلبية؟"]);
    expect(withDelivery("تفضل.", plan, ["تفضل."])).toEqual(["🚚 …"]);
    expect(withDelivery("وعليكم السلام، مرحبا بيك! تحب نسجلك الطلبية؟", plan, [])).toEqual(["وعليكم السلام، مرحبا بيك!", "🚚 …", "تحب نسجلك الطلبية؟"]);
    expect(withDelivery("وعليكم السلام!", plan, [])).toEqual(["وعليكم السلام!", "🚚 …"]);
    // Elsewhere the code's line ends the turn: the footer, or the question the next message answers.
    expect(withDelivery("لحظة نشوفلك.", { kind: "reply", topic: "track", lines: ["📦 …", TRACK_FOOTER.ar] }, [])).toEqual(["لحظة نشوفلك.", "📦 …", TRACK_FOOTER.ar]);
    expect(withDelivery("مرحبا!", { kind: "reply", topic: "rates", lines: ["لأي ولاية؟"] }, [])).toEqual(["مرحبا!", "لأي ولاية؟"]);
    expect(withDelivery("وعليكم السلام! ابعثلي رقم الهاتف ولا كود التتبع.", { kind: "reply", topic: "track", lines: ["ابعثلي الكود"] }, [])).toEqual(["وعليكم السلام!", "ابعثلي الكود"]);
  });
});

describe("parcel tracking", () => {
  it("asks for the code or the phone", async () => {
    const [ask] = (await lines(turn("وين وصلت طلبيتي؟"))) as string[];
    expect(ask).toContain("كود التتبّع");
    expect(await lines(turn("طلبيتي"))).toEqual([ask]);
    expect(isTrackingQuestion("ma commande")).toBe(true);
    expect(isTrackingQuestion("نحب ندير طلبية")).toBe(false);
  });

  it("gives the status of a code, with the footer", async () => {
    const said = (await lines(turn("DZ-AL-20261201-00011"))) as string[];
    expect(said).toEqual(["📦 الطلبية DZ-AL-20261201-00011: 🚚 راهي في الطريق.", TRACK_FOOTER.ar]);
  });

  it("gives the office's name, address and Google Maps link", async () => {
    const said = (await lines(turn("وين راهي dz-se-20261202-00012"))) as string[];
    expect(said[0]).toContain("راهي في المكتب");
    expect(said[1]).toBe("🏢 Bureau Sétif Centre\n📍 Cité 1014 logements، Sétif");
    expect(said[2]).toContain("https://www.google.com/maps/search/?api=1&query=36.1911,5.4137");
    expect(said.at(-1)).toBe(TRACK_FOOTER.ar);
  });

  it("finds the parcel by phone, and asks which one when there are several", async () => {
    const ask = "باش نشوفلك وين وصلت طلبيتك، ابعثلي كود التتبّع (كيما DZ-…)، ولا نمرة التيليفون اللي درت بيها الطلبية 📦";
    expect(((await lines(turn("0550 00 00 01", [ask]))) as string[])[0]).toContain("DZ-SE-20261202-00012");
    const [list] = (await lines(turn("0550000002", [ask]))) as string[];
    expect(list).toMatch(/^لقيت 2 طلبيات بهذي النمرة\. أنهي وحدة؟\n1\. .*DZ-OR-20261203-00013.*\n2\. .*DZ-AL-20261201-00011/);
    expect(((await lines(turn("2", [ask, list]))) as string[])[0]).toContain("DZ-AL-20261201-00011: 🚚 راهي في الطريق");
    expect(((await lines(turn("الأولى", [ask, list]))) as string[])[0]).toContain("DZ-OR-20261203-00013: 🛵");
  });

  it("tries the order's phone before asking", async () => {
    expect(((await lines(turn("وين وصلت طلبيتي", [], { phoneHint: "0550000001" }))) as string[])[0]).toContain("DZ-SE-20261202-00012");
  });

  it("says kindly when a code or a phone finds nothing", async () => {
    expect(await lines(turn("DZ-AL-20261201-99999"))).toEqual([expect.stringContaining("ما لقيتش طلبية بالكود DZ-AL-20261201-99999")]);
    const ask = "باش نشوفلك وين وصلت طلبيتك، ابعثلي كود التتبّع (كيما DZ-…)، ولا نمرة التيليفون اللي درت بيها الطلبية 📦";
    expect(await lines(turn("ABC123XYZ", [ask]))).toEqual([expect.stringContaining("ما يشبهش لكود التتبّع")]);
    expect(await lines(turn("0661234567", [ask]))).toEqual([expect.stringContaining("ما لقيتش طلبية بهذي النمرة")]);
  });

  it("searches five phones an hour at most", async () => {
    const ask = "باش نشوفلك وين وصلت طلبيتك، ابعثلي كود التتبّع (كيما DZ-…)، ولا نمرة التيليفون اللي درت بيها الطلبية 📦";
    expect(await lines(turn("0550000001", [ask], { takePhoneSearch: async () => false }))).toEqual([expect.stringContaining("جرّبنا بزاف نمرات")]);
  });

  it("answers in French to French", async () => {
    expect((await lines(turn("où est ma commande DZ-OR-20261203-00013 ?"))) as string[]).toEqual([
      expect.stringContaining("en livraison"),
      TRACK_FOOTER.fr,
    ]);
  });
});

describe("when the company cannot answer", () => {
  it("never makes up a price or a status: the owner is asked", async () => {
    const down = company("down");
    expect(await planDelivery(turn("شحال التوصيل لسطيف؟"), down)).toMatchObject({ kind: "owner", topic: "rates" });
    expect(await planDelivery(turn("DZ-AL-20261201-00011"), down)).toMatchObject({ kind: "owner", topic: "track" });
  });

  it("hands a status it cannot word to the owner", async () => {
    const odd = company("shop", async (code) => ({ trackingCode: code, status: "UNKNOWN", companyStatus: "Perdu", wilaya: null, office: null, createdAt: null, updatedAt: null }));
    expect(await planDelivery(turn("DZ-AL-20261201-00011"), odd)).toMatchObject({ kind: "owner", note: expect.stringContaining("Perdu") });
  });
});

describe("reading the customer", () => {
  it("finds codes, phones and price questions", () => {
    expect(findCode("الكود DZ SE 20261202 00012 عافاك", (text) => fakeDelivery.looksLikeCode(text))).toBe("DZ-SE-20261202-00012");
    expect(findPhone("نمرتي ٠٥٥٠ ٠٠ ٠٠ ٠١")).toBe("0550000001");
    expect(findPhone("+213 550 00 00 01")).toBe("0550000001");
    expect(isRatesQuestion("بقداش الليفريزون لوهران")).toBe(true);
    expect(isRatesQuestion("vous livrez à Oran ?")).toBe(true);
    expect(isRatesQuestion("chhal taswil l setif")).toBe(true);
    expect(isRatesQuestion("شحال السعر تاع هذا؟")).toBe(false);
  });
});
