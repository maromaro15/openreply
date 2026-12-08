/**
 * What every delivery company's adapter gives the bot and the Delivery page
 * (docs/delivery-providers.md says how to add a company). The bot and the
 * page never see a company's own ids, words or statuses: only these shapes,
 * our wilaya numbers (lib/delivery/places.ts) and our statuses below.
 */

/** A parcel's status in our words; each adapter maps its company's statuses to these. */
export const PARCEL_STATUSES = [
  /** The order is registered, being confirmed or prepared at the shop. */
  "PREPARING",
  /** Handed to the company, on its way between wilayas. */
  "IN_TRANSIT",
  /** Arrived in the customer's wilaya. */
  "IN_WILAYA",
  /** At an office, waiting for the customer to collect it. */
  "AT_OFFICE",
  /** Out with the delivery person. */
  "OUT_FOR_DELIVERY",
  /** The delivery person could not reach the customer, or it was postponed. */
  "DELIVERY_ATTEMPT",
  "DELIVERED",
  /** On its way back to the shop. */
  "RETURNING",
  "RETURNED",
  "CANCELLED",
  /** A status this adapter does not know yet. */
  "UNKNOWN",
] as const;
export type ParcelStatus = (typeof PARCEL_STATUSES)[number];

export interface DeliveryRate {
  wilaya: number;
  /** Dinars, or null when this company does not deliver there that way. */
  home: number | null;
  office: number | null;
}

export interface DeliveryOffice {
  /** The company's id for it. */
  id: string;
  name: string;
  wilaya: number | null;
  address: string;
  latitude: number | null;
  longitude: number | null;
  phone: string | null;
}

/** What the bot may tell anyone who has the code or the phone: never the name, address or amount. */
export interface Parcel {
  trackingCode: string;
  status: ParcelStatus;
  /** The company's own word for it, for the logs and the owner, never for the customer. */
  companyStatus: string;
  wilaya: number | null;
  /** The office it waits at, when it is at one. */
  office: DeliveryOffice | null;
  /** When it was created, for telling several parcels apart. */
  createdAt: string | null;
  updatedAt: string | null;
}

/** One credential field of a company, as the Delivery page asks for it. */
export interface CredentialField {
  key: string;
  label: string;
  /** Where the shop owner finds it, in their words. */
  help: string;
}

export type Credentials = Record<string, string>;

export interface DeliveryAdapter {
  id: string;
  name: string;
  fields: CredentialField[];
  /** Calls a minute this company allows one merchant, kept a little under its limit. */
  callsPerMinute: number;
  getRates(credentials: Credentials): Promise<DeliveryRate[]>;
  listOffices(credentials: Credentials): Promise<DeliveryOffice[]>;
  /** The parcel, or null when the company has no parcel with this code. */
  trackParcel(credentials: Credentials, code: string): Promise<Parcel | null>;
  /** The phone in national form (0550123456); newest first. */
  findParcelsByPhone(credentials: Credentials, phone: string): Promise<Parcel[]>;
  /** Throws a DeliveryError when the keys do not work. */
  testConnection(credentials: Credentials): Promise<void>;
  /** Does this text look like one of this company's tracking codes? */
  looksLikeCode(text: string): boolean;
}

export type DeliveryErrorKind =
  /** The keys are wrong, expired or disabled. */
  | "auth"
  /** No answer in time, a network failure, or a server error. */
  | "unreachable"
  /** Our own limit of calls for this company, or the company's. */
  | "rate_limit"
  /** An answer we cannot read. */
  | "bad_response";

export class DeliveryError extends Error {
  constructor(
    readonly kind: DeliveryErrorKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "DeliveryError";
  }
}
