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
  /** Where the card stands on the server's shared list; absent on a card the server never saw. */
  sync?: SyncMark;
};

/** Which part of the shared list a card is in. */
export type CardGroup = "draft" | "waiting" | "approved";

/** A card as it travels between a phone and the server: nothing that only one phone knows. Its photos are the server's ids. */
export type CardData = Omit<PhoneProduct, "ac" | "sent" | "failed" | "sync">;

/** One card of the shared list, as the server gives it. */
export type SharedCard = {
  clientId: string;
  /** 0: read from the product itself, nobody saved a card for it yet. */
  version: number;
  /** The version the last send held; null when it was never sent. */
  sentVersion: number | null;
  group: CardGroup;
  /** A product of the brand whose edit waits for review. */
  pending?: boolean;
  data: CardData;
  /** What the product says today that the form cannot put back in its fields. */
  current?: string;
};

export type SyncMark = {
  /** The server version this phone's card is built on. */
  v: number;
  sentV: number | null;
  group: CardGroup;
  pending?: boolean;
  current?: string;
  /** The card as the server had it at `v`, kept only while this phone's card differs: what a merge compares with. */
  base?: CardData;
  /** Fields someone else changed too: their value is in the card, this phone's is kept here until the person chooses. */
  mine?: Partial<CardData>;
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
