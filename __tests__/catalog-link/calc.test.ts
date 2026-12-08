import { describe, expect, it } from "vitest";
import { quote, type CalcCard } from "@/lib/catalog/calc";

// Nova-Deco's cards as they stand (docs/plan-calculator.md, section 4).
const card = (fields: Partial<CalcCard>): CalcCard => ({
  price: null,
  priceUnit: null,
  lengthValue: null,
  lengthUnit: null,
  widthValue: null,
  widthUnit: null,
  sellBy: null,
  qtyPerUnit: null,
  ...fields,
});
const ND09 = card({
  price: "19500",
  priceUnit: "roll",
  lengthValue: "15",
  lengthUnit: "m",
  widthValue: "90",
  widthUnit: "cm",
});
const ND01 = card({
  price: "6200",
  priceUnit: "roll",
  lengthValue: "3",
  lengthUnit: "m",
  widthValue: "1,06",
  widthUnit: "m",
});
const ND02 = card({
  price: "650",
  priceUnit: "piece",
  lengthValue: "70",
  lengthUnit: "cm",
  widthValue: "70",
  widthUnit: "cm",
});
const ND06 = card({
  price: "5200",
  priceUnit: "sheet",
  lengthValue: "3",
  lengthUnit: "m",
  widthValue: "1,20",
  widthUnit: "m",
});
const ND03 = card({
  price: "4500",
  priceUnit: "sheet",
  lengthValue: "3",
  lengthUnit: "m",
  widthValue: "1,2",
  widthUnit: "m",
});
const ND14 = card({
  price: "8500",
  priceUnit: "carton",
  lengthValue: "91",
  lengthUnit: "m",
  widthValue: "12",
  widthUnit: "cm",
});
const ND13 = card({
  price: "4000",
  priceUnit: "sqm",
  lengthValue: "1,22",
  lengthUnit: "m",
  widthValue: "14",
  widthUnit: "cm",
  sellBy: "carton",
  qtyPerUnit: "2,69 متر مربع",
});
const ND11 = card({
  price: "3000",
  priceUnit: "sqm",
  lengthValue: "20",
  lengthUnit: "m",
  widthValue: "4",
  widthUnit: "m",
  sellBy: "roll",
  qtyPerUnit: "80 متر مربع",
});
const ND08 = card({
  price: "1050",
  priceUnit: "sqm",
  lengthValue: "25",
  lengthUnit: "m",
  widthValue: "2",
  widthUnit: "m",
  sellBy: "roll",
  qtyPerUnit: "50 متر مربع",
});
const ND05 = card({
  price: "2800",
  priceUnit: "sqm",
  lengthValue: "20",
  lengthUnit: "m",
  widthValue: "1",
  widthUnit: "m",
  sellBy: "roll",
  qtyPerUnit: "20 متر مربع",
});
const ND04 = card({
  price: "700",
  priceUnit: "linear_m",
  widthValue: "5",
  widthUnit: "cm",
});

const room = (said: string, length: string, width: string) => ({
  heard: [said],
  measure: { length, width },
});

describe("quote: the examples of the plan", () => {
  it.each([
    ["ND-09 floor 8.3 × 6.3", ND09, room("الأرض 8.3 على 6.3", "8.3", "6.3"), 5, 97500],
    ["ND-01 wall 5 × 2.5", ND01, room("الحيط 5 على 2.5", "5", "2.5"), 5, 31000],
    ["ND-01 wall 4 × 2.8", ND01, room("الحيط 4 على 2.8", "4", "2.8"), 4, 24800],
    ["ND-02 wall 4 × 2.8", ND02, room("الحيط 4 على 2.8", "4", "2.8"), 24, 15600],
    ["ND-06 wall 4.5 × 2.7", ND06, room("الحيط 4.5 على 2.7", "4.5", "2.7"), 4, 20800],
    ["ND-03 wall 4 × 2.8", ND03, room("الحيط 4 على 2.8", "4", "2.8"), 4, 18000],
    ["ND-13 room 4.2 × 3.5", ND13, room("البيت 4.2 على 3.5", "4.2", "3.5"), 6, 64560],
    ["ND-11 room 4.2 × 3.5", ND11, room("البيت 4.2 على 3.5", "4.2", "3.5"), 16.8, 50400],
    ["ND-11 room 5 × 4.5", ND11, room("البيت 5 على 4.5", "5", "4.5"), 36, 108000],
    ["ND-08 room 4.2 × 3.5", ND08, room("البيت 4.2 على 3.5", "4.2", "3.5"), 16.8, 17640],
    ["ND-05 corridor 8.3 × 1", ND05, room("الكولوار 8.3 على 1", "8.3", "1"), 8.3, 23240],
  ])("%s", (_, product, { heard, measure }, quantity, total) => {
    expect(quote(product, measure, heard)).toMatchObject({
      kind: "computed",
      quantity,
      total,
    });
  });

  it("ND-04 by the metre: 4 corners of 2.7 m", () => {
    expect(quote(ND04, { count: "4", length: "2.7" }, ["4 زوايا، كل وحدة 2.7 متر"])).toEqual({
      kind: "computed",
      quantity: 10.8,
      total: 7560,
      text: "4 × 2.7 متر، يعني 10.8 متر. المجموع 7560 دج.",
    });
  });

  it("a count of whole units: 3 rolls", () => {
    expect(quote(ND01, { count: "3" }, ["نحب 3 رولوات"])).toEqual({
      kind: "computed",
      quantity: 3,
      total: 18600,
      text: "3 رولوات × 6200 دج. المجموع 18600 دج.",
    });
  });

  it("the shopkeeper's sentences", () => {
    const text = (product: CalcCard, said: string, length: string, width: string) => {
      const result = quote(product, { length, width }, [said]);
      return result.kind === "computed" ? result.text : result;
    };
    expect(text(ND09, "8.3 على 6.3", "8.3", "6.3")).toBe(
      "على حساب 8.3 × 6.3 متر، يلزمك 5 رولوات: 10 شرائط تاع 6.3 متر، وكل رولو يعطي زوج شرائط. المجموع 97500 دج."
    );
    expect(text(ND01, "5 على 2.5", "5", "2.5")).toBe(
      "على حساب 5 × 2.5 متر، يلزمك 5 رولوات: 5 شرائط تاع 2.5 متر، وكل رولو يعطي شريط واحد. المجموع 31000 دج."
    );
    expect(text(ND02, "4 على 2.8", "4", "2.8")).toBe("على حساب 4 × 2.8 متر، يلزمك 24 حبة (6 × 4). المجموع 15600 دج.");
    expect(text(ND06, "4.5 على 2.7", "4.5", "2.7")).toBe("على حساب 4.5 × 2.7 متر، يلزمك 4 فايات (4 × 1). المجموع 20800 دج.");
    expect(text(ND13, "4.2 على 3.5", "4.2", "3.5")).toBe(
      "على حساب 4.2 × 3.5 متر، يعني 14.7 متر مربع، يلزمك 6 كراطن (الكرطون فيه 2,69 متر مربع). المجموع 64560 دج."
    );
    expect(text(ND11, "4.2 على 3.5", "4.2", "3.5")).toBe(
      "على حساب 4.2 × 3.5 متر، نقصّولك 4.2 متر من الرولو اللي عرضو 4 متر، يعني 16.8 متر مربع. المجموع 50400 دج."
    );
    expect(text(ND08, "4.2 على 3.5", "4.2", "3.5")).toBe(
      "على حساب 4.2 × 3.5 متر، نقصّولك زوج شرائط تاع 4.2 متر من الرولو اللي عرضو 2 متر، يعني 16.8 متر مربع. المجموع 17640 دج."
    );
  });

  it("in French when the buyer writes French", () => {
    const result = quote(ND09, { length: "8,3", width: "6,3" }, ["ma pièce fait 8,3 sur 6,3"], true);
    expect(result).toMatchObject({
      kind: "computed",
      text: "Pour 8.3 × 6.3 m, il vous faut 5 rouleaux : 10 bandes de 6.3 m, 2 bandes par rouleau. Total : 97500 DA.",
    });
  });
});

describe("quote: what is asked, of the buyer or of the shop owner", () => {
  it("a number above 15 without a unit is asked, both readings", () => {
    expect(quote(ND09, { length: "83", width: "63" }, ["طولها83 وعرضها 63"])).toEqual({
      kind: "ask",
      text: "تقصد 8.3 متر على 6.3 متر، ولا 83 سم على 63 سم؟",
    });
    expect(quote(ND09, { length: "420", width: "350" }, ["420 على 350"])).toEqual({ kind: "ask", text: "تقصد 4.2 متر على 3.5 متر؟" });
  });

  it("the unit written is followed, whatever the model wrote", () => {
    expect(quote(ND02, { length: "420", width: "280" }, ["420 سم على 280 سم"])).toMatchObject({ kind: "computed", quantity: 24 });
    expect(quote(ND02, { length: "4 م", width: "2.8 م" }, ["4 على 2.8"])).toMatchObject({ kind: "computed", quantity: 24 });
    expect(quote(ND09, { length: "83 سم", width: "63 سم" }, ["طولها 83 وعرضها 63"])).toMatchObject({ kind: "ask" });
  });

  it("the answer to the question is read from the page's own question", () => {
    const heard = ["طولها83 وعرضها 63", "تقصد 8.3 متر على 6.3 متر، ولا 83 سم على 63 سم؟", "الأولى"];
    expect(quote(ND09, { length: "8.3", width: "6.3" }, heard)).toMatchObject({
      kind: "computed",
      total: 97500,
    });
  });

  it("a comma, Arabic digits and the Arabic decimal mark", () => {
    expect(quote(ND09, { length: "8,3", width: "6,3" }, ["8,3 على 6,3"])).toMatchObject({ total: 97500 });
    expect(quote(ND09, { length: "8.3", width: "6.3" }, ["٨٫٣ على ٦٫٣"])).toMatchObject({ total: 97500 });
  });

  it("a number the buyer never wrote is not computed on", () => {
    expect(quote(ND09, { length: "8.3", width: "6.3" }, ["الأرض 83 على 63"])).toEqual({
      kind: "ask",
      text: "عطيني الطول والعرض بالمتر باش نحسبلك.",
    });
  });

  it("a count in words: زوج", () => {
    expect(quote(ND01, { count: "2" }, ["نحب زوج رولوات"])).toMatchObject({
      kind: "computed",
      total: 12400,
    });
  });

  it("one size only, where two are needed", () => {
    expect(quote(ND02, { length: "4" }, ["الحيط 4 متر"])).toMatchObject({
      kind: "ask",
    });
  });

  it("2.1 / 0.7 is 3 pieces a row, not 4", () => {
    const tile = card({
      price: "100",
      priceUnit: "piece",
      lengthValue: "70",
      lengthUnit: "cm",
      widthValue: "70",
      widthUnit: "cm",
    });
    expect(quote(tile, { length: "2.1", width: "0.7" }, ["2.1 على 0.7"])).toMatchObject({ quantity: 3, total: 300 });
  });

  it("a wall taller than the roll goes to the shop owner", () => {
    expect(quote(ND01, { length: "4", width: "3.2" }, ["الحيط 4 على 3.2"])).toMatchObject({ kind: "owner" });
  });

  it("a unit typed by hand goes to the shop owner", () => {
    expect(quote({ ...ND03, priceUnit: "فاية" }, { length: "4", width: "2.8" }, ["4 على 2.8"])).toEqual({
      kind: "owner",
      why: "«السعر على» مكتوبة باليد («فاية»): اختار وحدة من القائمة باش البوت يحسب وحدو.",
    });
  });

  it("a carton without its contents goes to the shop owner (ND-14)", () => {
    expect(quote(ND14, { length: "4.2", width: "3.5" }, ["البيت 4.2 على 3.5"])).toEqual({
      kind: "owner",
      why: "البطاقة ما فيهاش شحال في الكرطون: زيدها باش البوت يحسب وحدو.",
    });
  });

  it("a colour with its own price goes to the shop owner", () => {
    expect(quote({ ...ND02, colourPrices: true }, { length: "4", width: "2.8" }, ["4 على 2.8"])).toMatchObject({ kind: "owner" });
  });

  it("an area alone is enough for cartons", () => {
    expect(quote(ND13, { area: "20" }, ["عندي 20 متر مربع"])).toMatchObject({
      kind: "computed",
      quantity: 8,
    });
  });
});

describe("quote: the plural", () => {
  it("1, 2, 2 to 10 and above 10", () => {
    const count = (n: number) => {
      const result = quote(ND01, { count: String(n) }, [`نحب ${n}`]);
      return result.kind === "computed" ? result.text.split(" × ")[0] : "";
    };
    expect([1, 2, 5, 12].map(count)).toEqual(["رولو واحد", "زوج رولوات", "5 رولوات", "12 رولو"]);
  });
});
