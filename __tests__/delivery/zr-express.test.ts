/**
 * The ZR Express adapter on recorded answers, shaped as docs.zrexpress.app
 * shows them: no call leaves the machine (fetch is replaced).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZR_BASE_URL, zrExpress } from "@/lib/delivery/providers/zr-express";
import { DeliveryError } from "@/lib/delivery/types";

const KEYS = { tenant: "tenant-0000-1111", apiKey: "secret-token-abcd" };

type Recorded = { status?: number; body?: unknown };
/** Replaces fetch: each "METHOD /path" answers with its recorded body; the requests are kept. */
function record(answers: Record<string, Recorded | Recorded[]>) {
  const calls: { method: string; path: string; headers: Record<string, string>; body: unknown }[] = [];
  const queues = new Map(Object.entries(answers).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace(ZR_BASE_URL, "");
      const method = init.method ?? "GET";
      calls.push({ method, path, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const queue = queues.get(`${method} ${path}`);
      const answer = queue && queue.length > 1 ? queue.shift()! : queue?.[0];
      if (!answer) return new Response(JSON.stringify({ title: "Not Found" }), { status: 404 });
      return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status ?? 200 });
    })
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const RATES = {
  rates: [
    {
      toTerritoryId: "t-19",
      toTerritoryCode: 19,
      toTerritoryName: "Sétif",
      toTerritoryLevel: "wilaya",
      deliveryPrices: [
        { deliveryType: "home", price: 700 },
        { deliveryType: "pickup-point", price: 450 },
      ],
    },
    { toTerritoryId: "t-16", toTerritoryCode: 16, toTerritoryLevel: "wilaya", deliveryPrices: [{ deliveryType: "Domicile", price: "500" }] },
    // A commune line ZR's territories do not place, and a wilaya the list does not have yet: left out.
    { toTerritoryId: "c-1", toTerritoryCode: 1901, toTerritoryLevel: "commune", deliveryPrices: [{ deliveryType: "home", price: 1 }] },
    { toTerritoryId: "t-62", toTerritoryCode: 62, toTerritoryLevel: "wilaya", deliveryPrices: [{ deliveryType: "home", price: 1 }] },
  ],
};

const parcel = (overrides: Record<string, unknown>) => ({
  trackingNumber: "DZ-SE-20261202-00012",
  deliveryType: "pickup-point",
  state: { name: "Confirmé au bureau" },
  situation: null,
  deliveryAddress: { city: "Sétif", hubId: "hub-1", hubName: "Bureau Sétif" },
  customer: { name: "Not shown", phone: { number1: "0550000001" } },
  amount: 4500,
  createdAt: "2026-12-02T09:00:00Z",
  ...overrides,
});

describe("ZR Express adapter", () => {
  it("reads the office and home prices per wilaya, with the keys in the headers", async () => {
    const calls = record({ "GET /delivery-pricing/rates": { body: RATES } });
    expect(await zrExpress.getRates(KEYS)).toEqual([
      { wilaya: 16, home: 500, office: null },
      { wilaya: 19, home: 700, office: 450 },
    ]);
    expect(calls[0].headers).toMatchObject({ "X-Tenant": KEYS.tenant, "X-Api-Key": KEYS.apiKey });
  });

  it("prices the wilaya the shop sends from by its communes, as ZR sends it", async () => {
    // Recorded 2026-12-08: no wilaya line for Sétif, one line per commune, no code on them.
    const commune = (id: string, home: number, office: number) => ({
      toTerritoryId: id,
      toTerritoryName: id,
      toTerritoryLevel: "commune",
      deliveryPrices: [
        { deliveryType: "pickup-point", price: office },
        { deliveryType: "home", price: home },
        { deliveryType: "return", price: 200 },
      ],
    });
    const calls = record({
      "GET /delivery-pricing/rates": {
        body: {
          rates: [
            { toTerritoryId: "t-16", toTerritoryCode: 16, toTerritoryLevel: "wilaya", deliveryPrices: [{ deliveryType: "home", price: 600 }, { deliveryType: "pickup-point", price: 450 }] },
            commune("c-eulma", 500, 380),
            commune("c-setif", 500, 380),
            commune("c-ainarnat", 550, 380),
            // A commune of a wilaya that has its own line: the wilaya line stays.
            commune("c-baraki", 1, 1),
            { toTerritoryId: "u-1", toTerritoryName: "Unknown", toTerritoryLevel: "Unknown", deliveryPrices: [{ deliveryType: "home", price: 0 }] },
          ],
        },
      },
      "POST /territories/search": [
        {
          body: {
            items: [
              { id: "t-16", code: 16, level: "wilaya", parentId: null },
              { id: "t-19", code: 19, level: "wilaya", parentId: null },
              { id: "c-baraki", code: 1601, level: "commune", parentId: "t-16" },
              { id: "c-eulma", code: 706, level: "commune", parentId: "t-19" },
            ],
            hasNext: true,
          },
        },
        { body: { items: [{ id: "c-setif", code: 700, level: "commune", parentId: "t-19" }, { id: "c-ainarnat", code: 701, level: "commune", parentId: "t-19" }], hasNext: false } },
      ],
    });
    expect(await zrExpress.getRates(KEYS)).toEqual([
      { wilaya: 16, home: 600, office: 450 },
      // Communes that differ: the highest, never less than ZR will ask.
      { wilaya: 19, home: 550, office: 380 },
    ]);
    expect(calls.filter((call) => call.path === "/territories/search")).toHaveLength(2);

    // The territories cannot be read: the wilaya lines are still given.
    record({ "GET /delivery-pricing/rates": { body: { rates: [commune("c-eulma", 500, 380), RATES.rates[1]] } }, "POST /territories/search": { status: 503 } });
    expect(await zrExpress.getRates(KEYS)).toEqual([{ wilaya: 16, home: 500, office: null }]);
  });

  it("maps a parcel's state, and an office only for a parcel to collect there", async () => {
    record({
      "GET /parcels/DZ-SE-20261202-00012": { body: parcel({}) },
      "GET /parcels/DZ-AL-20261201-00011": { body: parcel({ trackingNumber: "DZ-AL-20261201-00011", deliveryType: "home" }) },
      "GET /parcels/DZ-OR-20261203-00013": {
        body: parcel({ trackingNumber: "DZ-OR-20261203-00013", state: { name: "Sortie en livraison" }, situation: { name: "Ne répond pas 1" } }),
      },
      "GET /parcels/DZ-OR-20261203-00014": { body: parcel({ trackingNumber: "DZ-OR-20261203-00014", state: { name: "Perdu dans l'espace" } }) },
    });
    const atOffice = await zrExpress.trackParcel(KEYS, "dz-se-20261202-00012");
    expect(atOffice).toMatchObject({ status: "AT_OFFICE", wilaya: 19, office: { id: "hub-1", name: "Bureau Sétif" } });
    // Nothing of the customer leaves the adapter.
    expect(JSON.stringify(atOffice)).not.toMatch(/Not shown|4500/);
    expect((await zrExpress.trackParcel(KEYS, "DZ-AL-20261201-00011"))?.status).toBe("IN_WILAYA");
    expect((await zrExpress.trackParcel(KEYS, "DZ-OR-20261203-00013"))?.status).toBe("DELIVERY_ATTEMPT");
    expect(await zrExpress.trackParcel(KEYS, "DZ-OR-20261203-00014")).toMatchObject({ status: "UNKNOWN", companyStatus: "Perdu dans l'espace" });
  });

  it("answers null for a code it does not have", async () => {
    record({});
    expect(await zrExpress.trackParcel(KEYS, "DZ-AL-20261201-99999")).toBeNull();
  });

  it("keeps only the parcels of exactly this phone, trying +213 when the national form finds none", async () => {
    const calls = record({
      "POST /parcels/search": [
        { body: { items: [] } },
        {
          body: {
            items: [
              parcel({ customer: { phone: { number1: "+213550000001" } } }),
              parcel({ trackingNumber: "DZ-SE-20261202-00099", customer: { phone: { number1: "0550000001 9" } } }),
            ],
          },
        },
      ],
    });
    const found = await zrExpress.findParcelsByPhone(KEYS, "0550 00 00 01");
    expect(found.map((item) => item.trackingCode)).toEqual(["DZ-SE-20261202-00012"]);
    expect(calls.map((call) => (call.body as { advancedSearch: { keyword: string } }).advancedSearch.keyword)).toEqual(["0550000001", "+213550000001"]);
  });

  it("lists the pickup offices with their wilaya and position, page after page", async () => {
    record({
      "POST /territories/search": { body: { items: [{ id: "t-19", code: 19, level: "wilaya", parentId: null }], hasNext: false } },
      "POST /hubs/search": [
        { body: { items: [{ id: "hub-1", name: "Bureau Sétif", isPickupPoint: true, address: { street: "Cité 1014", city: "Sétif", cityTerritoryId: "t-19", coordinates: { lat: 36.19, lng: 5.41 } } }], hasNext: true } },
        { body: { items: [{ id: "hub-2", name: "Dépôt", isPickupPoint: false, address: {} }], hasNext: false } },
      ],
    });
    expect(await zrExpress.listOffices(KEYS)).toEqual([
      { id: "hub-1", name: "Bureau Sétif", wilaya: 19, address: "Cité 1014، Sétif", latitude: 36.19, longitude: 5.41, phone: null },
    ]);
  });

  it("turns failures into kinds, and never puts a key in a message", async () => {
    record({ "GET /delivery-pricing/rates": { status: 401, body: { title: "Unauthorized" } } });
    const refused = await zrExpress.testConnection(KEYS).catch((error) => error);
    expect(refused).toBeInstanceOf(DeliveryError);
    expect(refused.kind).toBe("auth");
    expect(refused.message).not.toContain(KEYS.apiKey);

    record({ "GET /delivery-pricing/rates": { status: 503 } });
    expect((await zrExpress.getRates(KEYS).catch((error) => error)).kind).toBe("unreachable");

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }))));
    const late = await zrExpress.getRates(KEYS).catch((error) => error);
    expect(late.kind).toBe("unreachable");
    expect(late.message).toBe("no answer in 8s");
  });

  it("knows its tracking codes", () => {
    expect(zrExpress.looksLikeCode("DZ-SE-20261202-00012")).toBe(true);
    expect(zrExpress.looksLikeCode("0550000001")).toBe(false);
    expect(zrExpress.looksLikeCode("ABC123")).toBe(false);
  });
});
