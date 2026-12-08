/**
 * ZR Express, its current platform (https://docs.zrexpress.app, read
 * 2026-12-08): https://api.zrexpress.app/api/v1, the merchant's tenant id in
 * X-Tenant and a token from their portal (API Rest → Token API) in
 * X-Api-Key. Tokens expire (7 to 365 days): a refused token is "auth".
 *
 * The older Procolis API (procolis.com) has no official documentation, no
 * offices and no search by phone: not supported (the owner, 2026-12-08).
 *
 * Not settled by the docs, read leniently until the first live call:
 * the delivery type names in the rates ("home", "pickup-point" or the
 * like), the phone format of the search (both national and +213 are tried),
 * and whether a parcel's state comes as a slug or a display name (both are
 * mapped).
 */
import { normalizeWilaya, normalizePhone } from "@/lib/bot/order";
import { fetchJson, isRecord, numberOrNull, statusKey, text } from "../http";
import type { Credentials, DeliveryAdapter, DeliveryOffice, DeliveryRate, Parcel, ParcelStatus } from "../types";

export const ZR_BASE_URL = "https://api.zrexpress.app/api/v1";

const headers = (credentials: Credentials) => ({
  "X-Tenant": credentials.tenant ?? "",
  "X-Api-Key": credentials.apiKey ?? "",
});

const call = (credentials: Credentials, path: string, body?: unknown) =>
  fetchJson(`${ZR_BASE_URL}${path}`, { method: body === undefined ? "GET" : "POST", headers: headers(credentials), body });

/**
 * ZR Express's workflow states and situations (docs: "Gets a list of
 * workflows"), by statusKey, to ours. Names in English are the display
 * names the docs' example shows ("OutForDelivery").
 */
export const ZR_STATUSES: Readonly<Record<string, ParcelStatus>> = {
  commanderecue: "PREPARING",
  entraitement: "PREPARING",
  appelconfirmation: "PREPARING",
  commandeconfirmee: "PREPARING",
  enpreparation: "PREPARING",
  pretaexpedier: "PREPARING",
  enattentedechange: "PREPARING",
  dispatch: "IN_TRANSIT",
  verswilaya: "IN_TRANSIT",
  intransit: "IN_TRANSIT",
  shipped: "IN_TRANSIT",
  enlivraison: "IN_WILAYA",
  confirmeaubureau: "AT_OFFICE",
  sortieenlivraison: "OUT_FOR_DELIVERY",
  outfordelivery: "OUT_FOR_DELIVERY",
  livre: "DELIVERED",
  livree: "DELIVERED",
  delivered: "DELIVERED",
  encaisse: "DELIVERED",
  recouvert: "DELIVERED",
  retour: "RETURNING",
  enretour: "RETURNING",
  returning: "RETURNING",
  retourne: "RETURNED",
  returned: "RETURNED",
  reinjectedanslestock: "RETURNED",
  remboursementreinjecte: "RETURNED",
  annule: "CANCELLED",
  annulee: "CANCELLED",
  commandeannulee: "CANCELLED",
  cancelled: "CANCELLED",
  canceled: "CANCELLED",
};

/** Situations of "out for delivery" that mean it did not reach the customer this time. */
const ATTEMPT_SITUATIONS = /^(?:nerepondpas\d*|injoignable|reporte|reporteraunedateulterieure|communeerronee|appeltelephonique|changementbureau)$/;

function statusOf(parcel: Record<string, unknown>, office: boolean): { status: ParcelStatus; companyStatus: string } {
  const state = isRecord(parcel.state) ? parcel.state : {};
  const situation = isRecord(parcel.situation) ? parcel.situation : {};
  const name = text(state.name) || text(state.slug);
  const situationName = text(situation.slug) || text(situation.name);
  const companyStatus = [name, situationName].filter(Boolean).join(" / ") || "?";
  const situationKey = statusKey(situationName);
  if (/^commandeannulee$|^annule/.test(situationKey)) return { status: "CANCELLED", companyStatus };
  let status = ZR_STATUSES[statusKey(name)] ?? ZR_STATUSES[statusKey(text(state.description))] ?? "UNKNOWN";
  if (status === "UNKNOWN" && /retour/.test(statusKey(name))) status = "RETURNING";
  // At the office for a parcel to collect there; for one going home, it reached the wilaya's hub.
  if (status === "AT_OFFICE" && !office) status = "IN_WILAYA";
  if (status === "OUT_FOR_DELIVERY" && ATTEMPT_SITUATIONS.test(situationKey)) status = "DELIVERY_ATTEMPT";
  if (parcel.isReturn === true && status !== "RETURNED" && status !== "CANCELLED") status = "RETURNING";
  return { status, companyStatus };
}

const isOfficeType = (type: string) => /pickup|desk|bureau|office|relay|point/.test(statusKey(type));

function parcelOf(value: unknown): Parcel | null {
  if (!isRecord(value)) return null;
  const trackingCode = text(value.trackingNumber);
  if (!trackingCode) return null;
  const address = isRecord(value.deliveryAddress) ? value.deliveryAddress : {};
  const office = isOfficeType(text(value.deliveryType));
  const { status, companyStatus } = statusOf(value, office);
  const hubId = text(address.hubId);
  return {
    trackingCode,
    status,
    companyStatus,
    wilaya: normalizeWilaya(text(address.city) || text(address.cityName))?.number ?? null,
    office: hubId ? { id: hubId, name: text(address.hubName), wilaya: null, address: "", latitude: null, longitude: null, phone: null } : null,
    createdAt: text(value.createdAt) || null,
    updatedAt: text(value.lastStateUpdateAt) || null,
  };
}

/** Every page of a POST search (pageNumber from 1, at most 1000 a page). */
async function searchAll(credentials: Credentials, path: string, body: Record<string, unknown>, maxPages = 10): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const { body: answer } = await call(credentials, path, { ...body, pageNumber: page, pageSize: 1000 });
    const list = isRecord(answer) && Array.isArray(answer.items) ? answer.items : [];
    items.push(...list);
    if (!isRecord(answer) || answer.hasNext !== true) break;
  }
  return items;
}

/** ZR Express's ids of the wilayas, to ours, from its rates (each line names the territory and its code). */
async function territoryCodes(credentials: Credentials): Promise<Map<string, number>> {
  const { body } = await call(credentials, "/delivery-pricing/rates");
  const rates = isRecord(body) && Array.isArray(body.rates) ? body.rates : [];
  const codes = new Map<string, number>();
  for (const rate of rates) {
    if (!isRecord(rate)) continue;
    const code = numberOrNull(rate.toTerritoryCode);
    if (code && text(rate.toTerritoryId)) codes.set(text(rate.toTerritoryId), code);
  }
  return codes;
}

export const zrExpress: DeliveryAdapter = {
  id: "zr-express",
  name: "ZR Express",
  fields: [
    {
      key: "tenant",
      label: "Tenant ID (X-Tenant)",
      help: "رقم الحساب تاعك عند ZR Express. إذا ما لقيتوش في البوابة، اطلبو من الدعم تاعهم.",
    },
    {
      key: "apiKey",
      label: "Token API (X-Api-Key)",
      help: "في بوابة ZR Express: API Rest ← Token API ← «Créer un nouveau token». خيّر 365 يوم، وانسخو: ما يبانش مرة أخرى.",
    },
  ],
  // ponytail: the docs give no limit; 60 a minute is far above what one shop's customers ask.
  callsPerMinute: 60,

  async getRates(credentials) {
    const { body } = await call(credentials, "/delivery-pricing/rates");
    if (!isRecord(body) || !Array.isArray(body.rates)) return [];
    const rates = new Map<number, DeliveryRate>();
    for (const line of body.rates) {
      if (!isRecord(line)) continue;
      const level = statusKey(text(line.toTerritoryLevel));
      if (level && level !== "wilaya") continue;
      // ponytail: our 58 wilayas; a code above 58 (the wilayas created since) is left out until our list has them.
      const wilaya = numberOrNull(line.toTerritoryCode);
      if (!wilaya || wilaya < 1 || wilaya > 58) continue;
      const rate: DeliveryRate = { wilaya, home: null, office: null };
      for (const price of Array.isArray(line.deliveryPrices) ? line.deliveryPrices : []) {
        if (!isRecord(price)) continue;
        const amount = numberOrNull(price.price);
        if (amount === null || amount < 0) continue;
        if (isOfficeType(text(price.deliveryType))) rate.office = amount;
        else if (/home|domicile|door/.test(statusKey(text(price.deliveryType)))) rate.home = amount;
      }
      rates.set(wilaya, rate);
    }
    return [...rates.values()].sort((a, b) => a.wilaya - b.wilaya);
  },

  async listOffices(credentials) {
    const [hubs, codes] = await Promise.all([searchAll(credentials, "/hubs/search", {}), territoryCodes(credentials)]);
    const offices: DeliveryOffice[] = [];
    for (const hub of hubs) {
      if (!isRecord(hub) || hub.isPickupPoint === false) continue;
      const address = isRecord(hub.address) ? hub.address : {};
      const coordinates = isRecord(address.coordinates) ? address.coordinates : {};
      const wilaya = codes.get(text(address.cityTerritoryId)) ?? normalizeWilaya(text(address.city))?.number ?? null;
      offices.push({
        id: text(hub.id),
        name: text(hub.name),
        wilaya: wilaya && wilaya <= 58 ? wilaya : null,
        address: [text(address.street), text(address.district), text(address.city)].filter(Boolean).join("، "),
        latitude: numberOrNull(coordinates.lat),
        longitude: numberOrNull(coordinates.lng),
        phone: text(hub.phone) || null,
      });
    }
    return offices.filter((office) => office.id);
  },

  async trackParcel(credentials, code) {
    const { status, body } = await call(credentials, `/parcels/${encodeURIComponent(code.trim().toUpperCase())}`);
    if (status === 404) return null;
    return parcelOf(body);
  },

  async findParcelsByPhone(credentials, phone) {
    const national = normalizePhone(phone);
    if (!national) return [];
    // Only parcels whose own number is this one: a search that matches part of a number shows nothing of anyone else.
    const digits = national.replace(/^0/, "");
    const search = async (keyword: string) => {
      const { body } = await call(credentials, "/parcels/search", {
        advancedSearch: { fields: ["customer.phone.number1"], keyword },
        pageNumber: 1,
        pageSize: 20,
        orderBy: ["createdAt desc"],
        includeProducts: false,
      });
      const items = isRecord(body) && Array.isArray(body.items) ? body.items : [];
      return items.filter((item) => {
        const customer = isRecord(item) && isRecord(item.customer) ? item.customer : {};
        const number = isRecord(customer.phone) ? text(customer.phone.number1) : "";
        return normalizePhone(number)?.replace(/^0/, "") === digits;
      });
    };
    let items = await search(national);
    if (items.length === 0 && national.startsWith("0")) items = await search(`+213${digits}`);
    return items.flatMap((item) => parcelOf(item) ?? []);
  },

  async testConnection(credentials) {
    await call(credentials, "/delivery-pricing/rates");
  },

  looksLikeCode(value) {
    return /^[A-Z]{2}-[A-Z0-9]{2,4}-\d{6,8}-\d{2,8}$/i.test(value.trim());
  },
};
