/**
 * A pretend delivery company with fixed data, for the tests and the local
 * evals: the bot and the page are tried end to end without calling a real
 * company. Listed only when DELIVERY_FAKE=1 (lib/delivery/providers/index.ts),
 * never in production.
 *
 * Its keys choose how it behaves: tenant "down" never answers, apiKey "bad"
 * is refused; anything else works.
 *
 * Parcels: DZ-AL-20261201-00011 on its way, DZ-SE-20261202-00012 at the
 * Sétif office, DZ-OR-20261203-00013 out for delivery, DZ-AL-20261120-00014
 * returned, DZ-CO-20261204-00015 in its wilaya. Phones: 0550000001 has one
 * parcel, 0550000002 two, any other none. Djanet (56) and In Guezzam (54)
 * are not served; Illizi (33) and Bordj Badji Mokhtar (50) at home only.
 */
import { normalizePhone } from "@/lib/bot/order";
import { DeliveryError, type Credentials, type DeliveryAdapter, type DeliveryOffice, type Parcel } from "../types";
import { zrExpress } from "./zr-express";

export const FAKE_OFFICES: DeliveryOffice[] = [
  { id: "hub-setif", name: "Bureau Sétif Centre", wilaya: 19, address: "Cité 1014 logements، Sétif", latitude: 36.1911, longitude: 5.4137, phone: null },
  { id: "hub-alger", name: "Bureau Alger Bab Ezzouar", wilaya: 16, address: "Cité Smail Yefsah، Bab Ezzouar", latitude: 36.7203, longitude: 3.1847, phone: null },
  { id: "hub-oran", name: "Bureau Oran Es Senia", wilaya: 31, address: "Route de l'aéroport، Es Senia", latitude: 35.6481, longitude: -0.6213, phone: null },
];

const parcel = (trackingCode: string, status: Parcel["status"], wilaya: number, officeId: string | null, createdAt: string): Parcel => ({
  trackingCode,
  status,
  companyStatus: status.toLowerCase(),
  wilaya,
  office: FAKE_OFFICES.find((office) => office.id === officeId) ?? null,
  createdAt,
  updatedAt: createdAt,
});

export const FAKE_PARCELS: Parcel[] = [
  parcel("DZ-AL-20261201-00011", "IN_TRANSIT", 16, null, "2026-12-01T09:00:00Z"),
  parcel("DZ-SE-20261202-00012", "AT_OFFICE", 19, "hub-setif", "2026-12-02T09:00:00Z"),
  parcel("DZ-OR-20261203-00013", "OUT_FOR_DELIVERY", 31, null, "2026-12-03T09:00:00Z"),
  parcel("DZ-AL-20261120-00014", "RETURNED", 16, null, "2026-11-20T09:00:00Z"),
  parcel("DZ-CO-20261204-00015", "IN_WILAYA", 25, null, "2026-12-04T09:00:00Z"),
];

const PHONES: Record<string, string[]> = {
  "0550000001": ["DZ-SE-20261202-00012"],
  "0550000002": ["DZ-OR-20261203-00013", "DZ-AL-20261201-00011"],
};

function check(credentials: Credentials): void {
  if (credentials.tenant === "down") throw new DeliveryError("unreachable", "no answer in 8s");
  if (credentials.apiKey === "bad") throw new DeliveryError("auth", "refused the keys (401)", 401);
}

export const fakeDelivery: DeliveryAdapter = {
  id: "fake",
  name: "Fake Express (تجربة)",
  fields: [
    { key: "tenant", label: "Tenant", help: "«down»: الشركة ما تجاوبش." },
    { key: "apiKey", label: "Token", help: "«bad»: المفتاح مرفوض." },
  ],
  callsPerMinute: 600,
  async getRates(credentials) {
    check(credentials);
    return Array.from({ length: 58 }, (_, index) => index + 1)
      .filter((wilaya) => wilaya !== 54 && wilaya !== 56)
      .map((wilaya) => {
        const home = 500 + (wilaya % 5) * 100;
        return { wilaya, home, office: wilaya === 33 || wilaya === 50 ? null : home - 200 };
      });
  },
  async listOffices(credentials) {
    check(credentials);
    return FAKE_OFFICES;
  },
  async trackParcel(credentials, code) {
    check(credentials);
    return FAKE_PARCELS.find((parcel) => parcel.trackingCode === code.trim().toUpperCase()) ?? null;
  },
  async findParcelsByPhone(credentials, phone) {
    check(credentials);
    const codes = PHONES[normalizePhone(phone) ?? ""] ?? [];
    return codes.flatMap((code) => FAKE_PARCELS.filter((parcel) => parcel.trackingCode === code));
  },
  async testConnection(credentials) {
    check(credentials);
  },
  looksLikeCode: (value) => zrExpress.looksLikeCode(value),
};
