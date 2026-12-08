/**
 * What a shop owner's phone sends through a brand's catalog link, and the
 * limits both sides hold to. No imports but zod: the browser and the server
 * both load it.
 *
 * Choices travel as stable ids ("sqm", "in_stock"), never as the Arabic or
 * French label, so switching the form's language changes nothing here. A
 * value the shop owner typed themself ("another material…") travels as
 * written: any string that is not a known id.
 */
import { z } from "zod";

export const INTAKE_LIMITS = {
  productsPerSend: 200,
  photosPerProduct: 5,
  coloursPerProduct: 40,
  photosPerColour: 6,
  faqPerProduct: 20,
  /** What the server accepts for one photo, before it resizes it. */
  imageMaxBytes: 10 * 1024 * 1024,
  /** Longest side after resizing, on the phone and again on the server. */
  imageMaxSide: 1600,
  /** The longest texts. */
  description: 2000,
  forWhom: 600,
  comparison: 2000,
  landingUrl: 500,
  /** A feature or a category the shop owner typed. */
  feature: 60,
  category: 60,
} as const;

export type FormLimits = { [K in keyof typeof INTAKE_LIMITS]: number };

/**
 * The same form opened from the dashboard: what the card itself can hold
 * (lib/catalog/products.ts), so a card made there, by an import or by a draft
 * is never cut by its own form.
 */
export const PANEL_LIMITS: FormLimits = {
  ...INTAKE_LIMITS,
  photosPerProduct: 30,
  coloursPerProduct: 60,
  faqPerProduct: 30,
  description: 4000,
  forWhom: 2000,
  comparison: 4000,
  landingUrl: 2000,
  feature: 300,
  category: 80,
};

export const PRICE_UNITS = ["piece", "sheet", "sqm", "linear_m", "roll", "carton"] as const;
export const AVAILABILITY = ["in_stock", "low_stock", "out_of_stock", "on_order"] as const;
export const MATERIALS = ["pvc", "spc", "wpc", "vinyl", "aluminium", "wood", "mdf"] as const;
export const CATEGORIES = ["wall_decor", "floor", "ceiling", "accessory"] as const;
export const DIM_UNITS = ["cm", "m", "mm"] as const;
export const LOOKS = ["marble", "wood", "stone", "plain", "glossy", "matte", "3d"] as const;
export const SELL_BY = ["piece", "carton", "roll", "sqm", "linear_m"] as const;
export const PLACES = [
  "wall",
  "floor",
  "ceiling",
  "bathroom",
  "kitchen",
  "living_room",
  "bedroom",
  "shops",
  "outdoor",
] as const;
export const YES_SOME_NO = ["yes", "some", "no"] as const;
export const FEATURES = [
  "self_adhesive",
  "no_dust",
  "no_glue",
  "no_mason",
  "anti_humidity",
  "heat_insulation",
  "sound_insulation",
  "easy_clean",
  "no_peel",
] as const;
export const INSTALL = ["glue", "clips", "screws", "interlock"] as const;
export const WARRANTY = ["none", "6_months", "1_year", "2_years", "5_years", "10_years"] as const;

/**
 * What the size question asks, by the unit the price is for. Sold by the metre
 * the shop cuts the length, so only the width is asked; by the square metre
 * the size is optional; anything else (a roll, a carton, a piece…) has a
 * length and a width.
 */
export function sizeAsked(priceUnit: string | null | undefined): "both" | "width" | "optional" {
  return priceUnit === "linear_m" ? "width" : priceUnit === "sqm" ? "optional" : "both";
}

/** "Sold by" and "how much in a unit" only say something new when the price is by the metre or the square metre. */
export function sellDetailsAsked(priceUnit: string | null | undefined): boolean {
  return priceUnit === "sqm" || priceUnit === "linear_m";
}

/**
 * Text pasted from a chat app carries invisible direction marks, and a code
 * that only looks like another one would slip past the clash check. Format
 * characters go; line breaks and other control characters become a space.
 */
const oneLine = (value: string) => value.replace(/\p{Cf}+/gu, "").replace(/\p{Cc}+/gu, " ");
/** The same, keeping line breaks: for the few fields written as paragraphs. */
const paragraphs = (value: string) =>
  value
    .replace(/\r\n?/g, "\n")
    .replace(/\p{Cf}+/gu, "")
    .replace(/[^\P{Cc}\n]+/gu, " ");

const text = (max: number) => z.string().overwrite(oneLine).trim().max(max);
const optionalText = (max: number) => text(max).optional();
const optionalParagraphs = (max: number) => z.string().overwrite(paragraphs).trim().max(max).optional();

/** A known id, or what the shop owner typed. */
const choice = text(60).min(1);
const choices = (max: number, each = choice) => z.array(each).max(max).default([]);

/** The id the upload route returned for a photo (ProductImage.publicId). */
export const photoRefSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

/** A number as typed ("3", "4.5", "0,6") and its unit. */
const dimension = z.object({
  value: text(12).min(1),
  unit: z.enum(DIM_UNITS),
});

const colourSchema = (limits: FormLimits) =>
  z.object({
    /** The shop's own colour number ("88021"). Unique inside the product. */
    code: text(40).min(1),
    name: optionalText(80),
    /** The colour picked from a photo in the colour studio. */
    hex: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    /** A crop of the photo around the picked point. */
    swatch: photoRefSchema.optional(),
    /** The form's id of the colour: in the dashboard, a colour whose code changed is still the same colour. */
    id: z.string().max(40).optional(),
    photos: z.array(photoRefSchema).max(limits.photosPerColour).default([]),
  });

/** One product of the form. `minPhotos`: the link asks for a photo, a card of the dashboard may have none. */
const productSchema = (limits: FormLimits, minPhotos: number) =>
  z.object({
    /** The phone's own id for this product: sending it again updates the same draft. */
    clientId: z.string().regex(/^[a-z0-9]{6,16}$/),
    name: text(200).min(1),
    /**
     * The form no longer asks for it: the server gives the brand's next free code
     * (ND-01, ND-02…), written in the posts and read by the bot. Still read from
     * a phone that typed one before.
     */
    code: optionalText(40),
    /** The first one is the main photo. */
    photos: z.array(photoRefSchema).min(minPhotos).max(limits.photosPerProduct),

    price: optionalText(20),
    priceUnit: choice.optional(),
    length: dimension.optional(),
    width: dimension.optional(),
    availability: z.enum(AVAILABILITY).optional(),
    material: choice.optional(),
    category: text(limits.category).min(1).optional(),

    /** "It has one colour only": says the colours question was answered. */
    singleColour: z.boolean().default(false),
    colours: z.array(colourSchema(limits)).max(limits.coloursPerProduct).default([]),

    look: choices(12),
    thickness: dimension.optional(),
    sellBy: choice.optional(),
    qtyPerUnit: optionalText(120),
    wholesalePrice: optionalText(20),
    wholesaleMin: optionalText(120),
    places: choices(15),
    water: z.enum(YES_SOME_NO).optional(),
    heat: z.enum(YES_SOME_NO).optional(),
    features: choices(20, text(limits.feature).min(1)),
    install: choices(10),
    warranty: choice.optional(),

    /** Other information for the customer: the bot reads it. */
    description: optionalParagraphs(limits.description),
    forWhom: optionalParagraphs(limits.forWhom),
    comparison: optionalParagraphs(limits.comparison),
    /** A question with no answer is kept for the reviewer and never given to the bot. */
    faq: z
      .array(z.object({ question: text(300).min(1), answer: optionalParagraphs(1000) }))
      .max(limits.faqPerProduct)
      .default([]),
    /** Kept only when it is an http(s) link. */
    landingUrl: optionalText(limits.landingUrl),
    /** For the agency only: never given to the bot. */
    privateNote: optionalParagraphs(1000),
  });

export const intakeColourSchema = colourSchema(INTAKE_LIMITS);
export const intakeProductSchema = productSchema(INTAKE_LIMITS, 1);
/** The product as the dashboard's form sends it: the same fields, the card's own limits. */
export const panelProductSchema = productSchema(PANEL_LIMITS, 0);

export const intakeSubmitSchema = z.object({
  /** One per press of the send button: the same send retried alerts once. */
  sendId: z.string().regex(/^[a-z0-9]{8,32}$/),
  locale: z.enum(["ar", "fr"]),
  products: z.array(intakeProductSchema).min(1).max(INTAKE_LIMITS.productsPerSend),
});

/** A product as the form holds it before it is checked. */
export type IntakeProductInput = z.input<typeof intakeProductSchema>;
export type IntakeProduct = z.infer<typeof intakeProductSchema>;
export type IntakeColour = z.infer<typeof intakeColourSchema>;
export type IntakeSubmit = z.infer<typeof intakeSubmitSchema>;

/** What happened to one product of a send. */
export type IntakeResultStatus =
  /** A new draft waits for review. */
  | "created"
  /** The draft that was already waiting now holds this version. */
  | "updated"
  /** Already approved and changed since: a second draft waits, the approved card is untouched. */
  | "revision"
  /** Already approved and nothing changed: nothing was written. */
  | "unchanged"
  | "failed";

export type IntakeSubmitResponse = {
  ok: true;
  /** `issues` says why a `failed` product was refused as sent (a value over its limit…). */
  results: { clientId: string; status: IntakeResultStatus; code: string | null; issues?: { path: string; message: string }[] }[];
};

/** `error` of every refusal from the public routes (JSON body `{ error, ... }`). */
export type IntakeErrorCode =
  /** 404: unknown link, or one that was turned off or replaced. */
  | "link_off"
  /** 400: the body does not match the schema (`issues` lists paths). */
  | "invalid"
  /** 413 */
  | "too_large"
  /** 415: not a JPEG, PNG, WebP or HEIC by its first bytes. */
  | "not_an_image"
  /** 422: an image the server could not decode (a raw HEIC, a broken file). */
  | "unreadable_image"
  /** 409: `missing` lists photo ids the server no longer holds; upload them again. */
  | "missing_images"
  /** 409: too many products or photos are waiting for review for this brand. */
  | "brand_full"
  /** 401: the shared list wants the code first (none given yet, or the brand changed it). */
  | "pin_required"
  /** 403: not the code. `left` says how many tries remain. */
  | "wrong_pin"
  /** 429, with Retry-After: too many wrong codes. */
  | "pin_blocked"
  /** 409: someone saved the card since. `version` and `data` are the card as it is now. */
  | "conflict"
  /** 409: the card was sent, so it is not the link's to delete. */
  | "sent"
  /** 429, with Retry-After. */
  | "rate_limited"
  /** 503: try again shortly. */
  | "busy";
