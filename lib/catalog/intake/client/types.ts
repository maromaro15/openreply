import type { DIM_UNITS, IntakeResultStatus } from "../schema";

export type DimUnit = (typeof DIM_UNITS)[number];
/** A number as typed and its unit. `value` empty means "not given". */
export type Dim = { value: string; unit: DimUnit };

export type PhoneColour = {
  id: string;
  /** The shop's own colour number ("88021"). */
  code: string;
  name: string;
  /** Picked in the studio, from a photo or by hand. */
  hex: string;
  /** Blob id of the swatch crop (kept in IndexedDB, never in localStorage). */
  swatch: string;
  /** Blob ids of this colour's own photos. */
  photos: string[];
};

export type PhoneFaq = { question: string; answer: string };

/** What the last successful send said about a product. */
export type SentMark = { hash: string; status: IntakeResultStatus; code: string | null; at: number };

/** Choices hold a schema id ("sqm") or what the shop owner typed. "" means not answered. */
export type PhoneProduct = {
  /** Also the `clientId` sent to the server. */
  id: string;
  /** Number behind the "ND-NN" placeholder. */
  ac: number;
  name: string;
  code: string;
  photos: string[];
  price: string;
  priceUnit: string;
  length: Dim;
  width: Dim;
  availability: string;
  material: string;
  category: string;
  singleColour: boolean;
  colours: PhoneColour[];
  look: string[];
  thickness: Dim;
  sellBy: string;
  qtyPerUnit: string;
  wholesalePrice: string;
  wholesaleMin: string;
  places: string[];
  water: string;
  heat: string;
  features: string[];
  install: string[];
  warranty: string;
  description: string;
  forWhom: string;
  comparison: string;
  faq: PhoneFaq[];
  landingUrl: string;
  privateNote: string;
  sent?: SentMark;
  /** The last send refused this product: it stays "to send" until a send succeeds. */
  failed?: boolean;
};

export type PhoneState = {
  v: 1;
  items: PhoneProduct[];
  /** Options the shop owner added, per field, shared by every product. */
  opts: Record<string, string[]>;
  seq: number;
  /** Blob ids no longer referenced, with the time they were let go (undo window, then deleted). */
  trash: [string, number][];
  /** blob id -> id the server gave the uploaded photo. */
  uploaded: Record<string, string>;
  /** The id of a send that is not finished: a retry after closing the page reuses it. */
  pendingSendId?: string;
  /** When `pendingSendId` was made (ms): after 30 minutes it is not reused. */
  pendingSendAt?: number;
};
