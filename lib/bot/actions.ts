/**
 * The optional actions next to the bot's text reply (PLAN.md 6.14): send the
 * pictures of some colours of a product, or compare a few products in a
 * carousel.
 *
 * The model only names things; this module checks every name against the
 * brand's catalog and keeps only what it can verify. Nothing is sent that the
 * catalog does not have, and everything dropped is listed with a reason for
 * the logs.
 *
 * Pure functions: no database, no network, no environment.
 */
import { normalizeCode } from "@/lib/catalog/codes";

// ─── What the model may ask for ─────────────────────────────────────────────

/** The `actions` property of the model's answer (Gemini's OpenAPI subset). */
export const ACTIONS_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "ARRAY",
  description:
    "optional pictures to send after your reply; an empty list when none is needed or when handoff is true",
  items: {
    type: "OBJECT",
    properties: {
      type: {
        type: "STRING",
        enum: ["send_colours", "send_photos", "compare", "send_location", "delivery_price", "track_parcel"],
        description:
          "send_colours: one picture per colour of one product; send_photos: the photos of one colour (or of the product) not sent yet, a few at a time; compare: one carousel card per product, for a customer hesitating between products or when you are not sure which one they mean; send_location: the shop's address, map and directions video; delivery_price: the delivery company's prices to the customer's place; track_parcel: where the customer's parcel is",
      },
      product: {
        type: "STRING",
        description: "send_colours and send_photos: the product's name or code exactly as in the PRODUCT CATALOG; empty for compare",
      },
      colours: {
        type: "ARRAY",
        items: { type: "STRING" },
        description:
          "send_colours: the colour codes as in the PRODUCT CATALOG, or an empty list for all its colours; send_photos: the one colour's code, or an empty list for the product's general photos; empty for compare",
      },
      products: {
        type: "ARRAY",
        items: { type: "STRING" },
        description: "compare: two or more product names or codes exactly as in the PRODUCT CATALOG; empty otherwise",
      },
    },
    required: ["type"],
    propertyOrdering: ["type", "product", "colours", "products"],
  },
};

// ─── What the catalog offers ────────────────────────────────────────────────

export interface ActionProduct {
  id: string;
  name: string;
  code: string | null;
  price: string | null;
  available: boolean;
  /** The product page, for the carousel's details button. */
  landingUrl: string | null;
  /** The main picture's public path, or null. */
  imagePath: string | null;
  /** "Label: value" of its first attributes, already formatted, in template order. */
  highlights: string[];
  variants: { code: string; name: string | null; available: boolean; imagePath: string | null }[];
  /**
   * The media section's photos that have a copy for the bot, in order (01 first): a colour's
   * (`variantCode`) or the product's own (null). Installed photos are at customers' homes,
   * their copies without EXIF or GPS.
   */
  photos?: { variantCode: string | null; kind: PhotoKind; seq: number; imagePath: string }[];
}

export type PhotoKind = "PHOTO" | "INSTALLED";

export type ActionCard = {
  title: string;
  subtitle: string | null;
  imagePath: string;
  productId: string;
  variantCode: string | null;
  landingUrl: string | null;
  /** A photo of send_photos: from an angle, or installed at a customer's. */
  kind?: PhotoKind;
};

export type ActionPlan =
  | { type: "colours"; productId: string; cards: ActionCard[] }
  | { type: "compare"; cards: ActionCard[] }
  /**
   * One colour's photos (or the product's), sent one by one at full size. `colour`: the colour's
   * title, or the product's name; `first`: none of its photos went out before; `more`: how many
   * are left for the next time.
   */
  | { type: "photos"; productId: string; colour: string; first: boolean; more: number; cards: ActionCard[] };

export type DroppedAction = { reason: string; detail: string };

export const ACTION_LIMITS = {
  imagesPerReply: 20,
  comparePerReply: 1,
  compareMin: 2,
  compareMax: 10,
  coloursMax: 20,
  /** One colour's photos in one reply: enough to see it, not a flood (the owner, 2026-12-07). */
  photosPerReply: 4,
} as const;

/** Messenger's generic template cuts titles and subtitles past this. */
const CARD_TEXT_MAX = 80;
/** More actions than this is junk: the rest is not even read. */
const MAX_ACTIONS_READ = 10;
/** Names and codes are short: past this a value is a sentence, not a name. */
const MAX_NAME_LENGTH = 200;
/** How much of an untrusted value a drop's detail repeats. */
const DETAIL_MAX = 60;

// ─── Plain text ─────────────────────────────────────────────────────────────

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/** One line, trimmed, without control or invisible characters. */
function oneLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .split(LINE_BREAK)
    .map((line) => line.replace(/[\p{Cc}\p{Cf}]/gu, "").trim())
    .filter(Boolean)
    .join(" / ");
}

/** At most `max` characters (code points), with "…" when cut. */
function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

function detail(value: unknown): string {
  return cut(oneLine(value), DETAIL_MAX);
}

/**
 * Text as names are compared: lower case, without accents, Arabic
 * diacritics, tatweel or invisible marks, one spelling for hamza, taa
 * marbuta and alef maqsura, ASCII digits, and punctuation as one space
 * ("Lambris PVC-3D" is "lambris pvc 3d"). The same folding as the catalog's
 * prompt, so a name the model copied from it matches.
 */
function foldName(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}ـ]/gu, "")
    .replace(/ٱ/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/(?![0-9])\p{Nd}/gu, (digit) => normalizeCode(digit))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function codeKey(text: string): string {
  return normalizeCode(foldName(text));
}

function stringList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ─── Finding things in the catalog ──────────────────────────────────────────

type Variant = ActionProduct["variants"][number];

interface Catalog {
  byName: Map<string, ActionProduct[]>;
  byCode: Map<string, ActionProduct>;
}

function indexCatalog(products: ActionProduct[]): Catalog {
  const byName = new Map<string, ActionProduct[]>();
  const byCode = new Map<string, ActionProduct>();
  for (const product of Array.isArray(products) ? products : []) {
    if (!product || typeof product.id !== "string") continue;
    const name = foldName(oneLine(product.name));
    if (name) byName.set(name, [...(byName.get(name) ?? []), product]);
    const code = codeKey(oneLine(product.code));
    if (code && !byCode.has(code)) byCode.set(code, product);
  }
  return { byName, byCode };
}

/** Not found; `candidates` when several products share the name. */
type Found<T> = { item: T } | { reason: string; candidates?: T[] };

/**
 * By its exact name (folded), then by its code in any spelling. A name
 * several products share: the one this conversation is about (`preferred`,
 * its full cards), when only one of them is.
 */
function findProduct(catalog: Catalog, raw: unknown, preferred: string[] = []): Found<ActionProduct> {
  const text = oneLine(raw);
  if (!text || text.length > MAX_NAME_LENGTH) return { reason: "unknown_product" };
  const named = catalog.byName.get(foldName(text)) ?? [];
  if (named.length === 1) return { item: named[0] };
  const coded = catalog.byCode.get(codeKey(text));
  if (coded) return { item: coded };
  const shown = named.filter((product) => preferred.includes(product.id));
  if (shown.length === 1) return { item: shown[0] };
  // Two products with one name and no code to tell them apart: the caller decides.
  return named.length > 1 ? { reason: "ambiguous_product", candidates: shown.length ? shown : named } : { reason: "unknown_product" };
}

/** How many of the asked colours (all its colours when none is asked) have a picture. */
function picturedColours(product: ActionProduct, asked: unknown[]): number {
  if (asked.length === 0) return stringList(product.variants).filter((variant) => imageOf((variant as Variant)?.imagePath)).length;
  return asked.filter((colour) => {
    const found = findVariant(product, colour);
    return "item" in found && imageOf(found.item.imagePath) !== null;
  }).length;
}

/**
 * Colours asked of a name several cards share (copies of one product, the
 * same colour codes): the card with the most of them in pictures, then the
 * one this conversation names first. A comparison still refuses the name.
 */
function mostPictured(candidates: ActionProduct[], asked: unknown[], preferred: string[]): ActionProduct {
  const rank = (product: ActionProduct) => (preferred.includes(product.id) ? preferred.indexOf(product.id) : preferred.length);
  return [...candidates].sort((a, b) => picturedColours(b, asked) - picturedColours(a, asked) || rank(a) - rank(b))[0];
}

/** Among the product's colours: by code in any spelling, then by exact name, then "code name". */
function findVariant(product: ActionProduct, raw: unknown): Found<Variant> {
  const text = oneLine(raw);
  if (!text || text.length > MAX_NAME_LENGTH) return { reason: "unknown_colour" };
  const variants = stringList(product.variants).filter(
    (variant): variant is Variant => Boolean(variant) && typeof (variant as Variant).code === "string"
  );
  const key = codeKey(text);
  const coded = variants.find((variant) => key && codeKey(oneLine(variant.code)) === key);
  if (coded) return { item: coded };
  const folded = foldName(text);
  const named = variants.filter((variant) => folded && foldName(oneLine(variant.name)) === folded);
  if (named.length === 1) return { item: named[0] };
  if (named.length > 1) return { reason: "ambiguous_colour" };
  // The index writes "12 (Beige)": the model may copy both.
  const both = variants.find(
    (variant) => oneLine(variant.name) && foldName(`${oneLine(variant.code)} ${oneLine(variant.name)}`) === folded
  );
  return both ? { item: both } : { reason: "unknown_colour" };
}

function imageOf(path: unknown): string | null {
  const text = oneLine(path);
  return text ? text : null;
}

// ─── Cards ──────────────────────────────────────────────────────────────────

/** A colour's title on its card: "<code> <name>". */
/** A colour as the customer reads it: «code name», the code once when its name is the same word («ابيض», not «ابيض ابيض»). */
export function colourLabel(code: string, name: string | null | undefined): string {
  const oneCode = oneLine(code);
  const oneName = oneLine(name);
  return oneName && foldName(oneName) !== foldName(oneCode) ? `${oneCode} ${oneName}` : oneCode;
}

function colourTitle(variant: Variant): string {
  return cut(colourLabel(variant.code, variant.name), CARD_TEXT_MAX);
}

function colourCard(product: ActionProduct, variant: Variant, imagePath: string): ActionCard {
  return {
    title: colourTitle(variant),
    subtitle: cut(oneLine(product.name), CARD_TEXT_MAX) || null,
    imagePath,
    productId: product.id,
    variantCode: variant.code,
    landingUrl: oneLine(product.landingUrl) || null,
  };
}

/** Price, then highlights, " · " between them; whole parts only, so no price is cut in half. */
function compareSubtitle(product: ActionProduct): string | null {
  const parts = [oneLine(product.price), ...stringList(product.highlights).map(oneLine)].filter(Boolean);
  let subtitle = "";
  for (const part of parts) {
    const next = subtitle ? `${subtitle} · ${part}` : part;
    if (Array.from(next).length > CARD_TEXT_MAX) {
      // Only a first part longer than the whole line is cut, so the card still says something.
      if (!subtitle) subtitle = cut(part, CARD_TEXT_MAX);
      break;
    }
    subtitle = next;
  }
  return subtitle || null;
}

function compareCard(product: ActionProduct, imagePath: string): ActionCard {
  return {
    title: cut(oneLine(product.name), CARD_TEXT_MAX) || cut(oneLine(product.code), CARD_TEXT_MAX),
    subtitle: compareSubtitle(product),
    imagePath,
    productId: product.id,
    variantCode: null,
    landingUrl: oneLine(product.landingUrl) || null,
  };
}

// ─── What the conversation already sent ─────────────────────────────────────

/**
 * How a sent picture is written down: in the stored row of a carousel
 * ("<product>: <title> · <title>") or of one photo ("<product>: <title>"),
 * which the inbox shows and the model reads back as "[sent pictures: …]".
 */
export function sentText(productName: string, titles: string[]): string {
  return `${oneLine(productName)}: ${titles.join(" · ")}`;
}

/**
 * The pictures a conversation already sent, from those texts: "<product id>|<title>",
 * or "*|<title>" for a carousel written before the product's name was (2026-12-07).
 */
export function sentPictureKeys(texts: string[], products: ActionProduct[]): Set<string> {
  const keys = new Set<string>();
  const named = [...(Array.isArray(products) ? products : [])]
    .map((product) => ({ id: product.id, prefix: `${oneLine(product.name)}: ` }))
    .filter((product) => product.prefix.length > 2)
    // The longest name first: «باركي س ب س» before «باركي».
    .sort((a, b) => b.prefix.length - a.prefix.length);
  for (const raw of texts) {
    const text = oneLine(raw);
    if (!text) continue;
    const product = named.find((candidate) => text.startsWith(candidate.prefix));
    const titles = (product ? text.slice(product.prefix.length) : text).split(" · ");
    for (const title of titles) if (title.trim()) keys.add(`${product?.id ?? "*"}|${title.trim()}`);
  }
  return keys;
}

const wasSent = (sent: Set<string>, productId: string, title: string) => sent.has(`${productId}|${title}`) || sent.has(`*|${title}`);


/**
 * The photos of send_photos: the colour's (the product's general ones when no
 * colour is named, then every colour's), the angles before the installed
 * ones, each in its order. Without a photo in the media section, the colour's
 * own picture. Those the conversation sent are left out: by their title, and
 * the colour's picture when its card went out.
 */
function photoPlan(product: ActionProduct, variant: Variant | null, sent: Set<string>): Extract<ActionPlan, { type: "photos" }> | { reason: string } {
  const variants = variantsOf(product);
  const photos = Array.isArray(product.photos) ? product.photos : [];
  const ofColour = (code: string | null) =>
    photos.filter((photo) => (code === null ? photo.variantCode === null : photo.variantCode !== null && codeKey(oneLine(photo.variantCode)) === codeKey(oneLine(code))));
  const groups: { variant: Variant | null; photos: typeof photos }[] = variant
    ? [{ variant, photos: ofColour(variant.code) }]
    : [{ variant: null, photos: ofColour(null) }, ...variants.map((each) => ({ variant: each, photos: ofColour(each.code) }))];
  const candidates: (ActionCard & { kind: PhotoKind; title: string })[] = [];
  for (const group of groups) {
    const own = group.photos.length
      ? group.photos
      : group.variant && imageOf(group.variant.imagePath)
        ? [{ variantCode: group.variant.code, kind: "PHOTO" as const, seq: 1, imagePath: imageOf(group.variant.imagePath)! }]
        : [];
    const head = group.variant ? colourTitle(group.variant) : oneLine(product.name);
    const cardSent = group.variant !== null && wasSent(sent, product.id, head);
    for (const kind of ["PHOTO", "INSTALLED"] as const) {
      for (const photo of own.filter((each) => each.kind === kind && imageOf(each.imagePath))) {
        // " — ", not " · ": a carousel's titles are joined by " · " (sentText).
        const title = cut(`${head} — ${kind === "INSTALLED" ? "مركّب" : "صورة"} ${photo.seq}`, CARD_TEXT_MAX);
        const imagePath = imageOf(photo.imagePath)!;
        // The colour's card was this very picture.
        if (wasSent(sent, product.id, title) || (cardSent && imagePath === imageOf(group.variant?.imagePath))) continue;
        candidates.push({ title, subtitle: cut(oneLine(product.name), CARD_TEXT_MAX) || null, imagePath, productId: product.id, variantCode: group.variant?.code ?? null, landingUrl: oneLine(product.landingUrl) || null, kind });
      }
    }
  }
  const any = groups.some((group) => group.photos.length || (group.variant && imageOf(group.variant.imagePath)));
  if (!candidates.length) return { reason: any ? "all_sent" : "no_image" };
  // At most photosPerReply, one of them installed when the colour has one: they sell the most (the owner, 2026-12-07).
  const angles = candidates.filter((card) => card.kind === "PHOTO");
  const installed = candidates.filter((card) => card.kind === "INSTALLED");
  const max = ACTION_LIMITS.photosPerReply;
  const takeInstalled = Math.min(installed.length, Math.max(installed.length ? 1 : 0, max - angles.length));
  const takeAngles = Math.min(angles.length, max - takeInstalled);
  const cards = [...angles.slice(0, takeAngles), ...installed.slice(0, takeInstalled)];
  const head = variant ? colourTitle(variant) : oneLine(product.name);
  const first = ![...sent].some((key) => key.startsWith(`${product.id}|${head} — `));
  return { type: "photos", productId: product.id, colour: head, first, more: candidates.length - cards.length, cards };
}

/**
 * What the code says around one colour's photos, in the shop's words (the
 * owner, 2026-12-07): before them, before the installed ones, and after them,
 * whether they like it and, when some are left, whether to send the rest.
 */
export function photoWords(plan: Extract<ActionPlan, { type: "photos" }>, french: boolean): { intro: string; installed: string | null; question: string } {
  const name = plan.colour;
  const hasInstalled = plan.cards.some((card) => card.kind === "INSTALLED");
  const hasAngles = plan.cards.some((card) => card.kind !== "INSTALLED");
  if (french) {
    return {
      intro: !hasAngles ? `Voici le ${name} posé chez nos clients 👇` : plan.first ? `Voici le ${name} de près, sous plusieurs angles 👇` : `Voici d'autres photos du ${name} 👇`,
      installed: hasInstalled && hasAngles ? "Et voici comment il rend posé chez un client 👇" : null,
      question: plan.more > 0 ? `Le ${name} vous plaît ? J'ai d'autres photos, je vous les envoie ?` : `Le ${name} vous plaît ?`,
    };
  }
  return {
    intro: !hasAngles ? `هاو ${name} مركّب عند الزبائن 👇` : plan.first ? `هاو ${name} من قريب، هكا يبان من كل زاوية 👇` : `هادو صور أخرى تاع ${name} 👇`,
    installed: hasInstalled && hasAngles ? "وهكا يبان مركّب عند واحد من الزبائن 👇" : null,
    question: plan.more > 0 ? `عجبك ${name}؟ عندي صور أخرى تاعو، نبعثهملك؟` : `عجبك ${name}؟`,
  };
}

// ─── The plan ───────────────────────────────────────────────────────────────

interface Action {
  type: unknown;
  product: unknown;
  colours: unknown;
  products: unknown;
}

function asAction(value: unknown): Action | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return { type: record.type, product: record.product, colours: record.colours, products: record.products };
}

/**
 * The model's actions, checked against the brand's active products.
 *
 * - send_colours: the product by its exact name (folded: case, accents,
 *   Arabic letter variants) or its code in any spelling; each colour by its
 *   code in any spelling, or its exact name, among that product's colours.
 *   An empty list means all its colours. One card per colour with a picture:
 *   title "<code> <name>", subtitle the product's name. At most coloursMax.
 *   The old list_colours is the same (2026-12-07: the pictures go without
 *   being offered first).
 * - send_photos: the same lookup, then one colour's photos the conversation
 *   has not sent (photoPlan), at most photosPerReply; only the first of a reply.
 * - compare: the same lookup for each product; one card per product with a
 *   picture: title its name, subtitle its price and highlights (" · ", cut
 *   to 80). Kept only with at least compareMin products, at most compareMax;
 *   only the first compare of a reply.
 * - At most imagesPerReply cards in all: the later ones are dropped.
 * - Duplicates (in an action, already in an earlier one, or already sent in
 *   the conversation, `sent`) are removed.
 *
 * Everything dropped is listed with a reason. Never throws on junk.
 */
export function planActions(
  raw: unknown,
  products: ActionProduct[],
  /** The products this conversation is about: a name several products share is one of these. */
  preferred: string[] = [],
  /** What the conversation already sent (sentPictureKeys). */
  sent: Set<string> = new Set()
): { plans: ActionPlan[]; dropped: DroppedAction[] } {
  const plans: ActionPlan[] = [];
  const dropped: DroppedAction[] = [];
  if (raw === null || raw === undefined) return { plans, dropped };
  if (!Array.isArray(raw)) {
    dropped.push({ reason: "not_a_list", detail: typeof raw });
    return { plans, dropped };
  }
  if (raw.length > MAX_ACTIONS_READ) {
    dropped.push({ reason: "too_many_actions", detail: `${raw.length - MAX_ACTIONS_READ} not read` });
  }

  const catalog = indexCatalog(products);
  const sentColours = new Set<string>();
  let images = 0;
  let compares = 0;
  let photoPlans = 0;

  /** The cards that still fit under the reply's image limit; the rest is dropped. */
  const fit = (cards: ActionCard[], what: string): ActionCard[] => {
    const room = Math.max(0, ACTION_LIMITS.imagesPerReply - images);
    if (cards.length > room) {
      dropped.push({ reason: "image_limit", detail: `${cards.length - room} of ${what}` });
    }
    return cards.slice(0, room);
  };

  for (const value of raw.slice(0, MAX_ACTIONS_READ)) {
    const action = asAction(value);
    if (!action) {
      dropped.push({ reason: "not_an_action", detail: Array.isArray(value) ? "a list" : detail(String(value)) });
      continue;
    }

    if (action.type === "send_photos") {
      if (photoPlans >= 1) {
        dropped.push({ reason: "extra_photos", detail: detail(action.product) });
        continue;
      }
      photoPlans += 1;
      const colour = stringList(action.colours)[0];
      const found = findProduct(catalog, action.product, preferred);
      if ("reason" in found && !found.candidates) {
        dropped.push({ reason: found.reason, detail: detail(action.product) });
        continue;
      }
      const product = "item" in found ? found.item : mostPictured(found.candidates ?? [], colour === undefined ? [] : [colour], preferred);
      const variant = colour === undefined || !oneLine(colour) ? null : findVariant(product, colour);
      if (variant && "reason" in variant) {
        dropped.push({ reason: variant.reason, detail: `${detail(product.name)}: ${detail(colour)}` });
        continue;
      }
      const plan = photoPlan(product, variant ? variant.item : null, sent);
      if ("reason" in plan) {
        dropped.push({ reason: plan.reason, detail: detail(product.name) });
        continue;
      }
      const room = fit(plan.cards, detail(product.name));
      plan.more += plan.cards.length - room.length;
      plan.cards = room;
      if (plan.cards.length) {
        images += plan.cards.length;
        plans.push(plan);
      }
      continue;
    }

    if (action.type === "send_colours" || action.type === "list_colours") {
      const asked = action.type === "list_colours" ? [] : stringList(action.colours);
      const found = findProduct(catalog, action.product, preferred);
      if ("reason" in found && !found.candidates) {
        dropped.push({ reason: found.reason, detail: detail(action.product) });
        continue;
      }
      const product = "item" in found ? found.item : mostPictured(found.candidates ?? [], asked, preferred);
      const variants: Variant[] = [];
      if (asked.length === 0) {
        for (const variant of stringList(product.variants) as Variant[]) {
          if (variant && typeof variant.code === "string" && imageOf(variant.imagePath)) variants.push(variant);
        }
      } else {
        for (const colour of asked) {
          const variant = findVariant(product, colour);
          if ("reason" in variant) dropped.push({ reason: variant.reason, detail: `${detail(product.name)}: ${detail(colour)}` });
          else variants.push(variant.item);
        }
      }

      let cards: ActionCard[] = [];
      for (const variant of variants) {
        const key = `${product.id}\u0000${codeKey(oneLine(variant.code))}`;
        const label = `${detail(product.name)}: ${detail(variant.code)}`;
        const imagePath = imageOf(variant.imagePath);
        if (sentColours.has(key)) dropped.push({ reason: "duplicate", detail: label });
        else if (wasSent(sent, product.id, colourTitle(variant))) dropped.push({ reason: "already_sent", detail: label });
        else if (!imagePath) dropped.push({ reason: "no_image", detail: label });
        else {
          sentColours.add(key);
          cards.push(colourCard(product, variant, imagePath));
        }
      }
      if (cards.length > ACTION_LIMITS.coloursMax) {
        dropped.push({ reason: "too_many_colours", detail: `${cards.length - ACTION_LIMITS.coloursMax} of ${detail(product.name)}` });
        cards = cards.slice(0, ACTION_LIMITS.coloursMax);
      }
      cards = fit(cards, detail(product.name));
      if (cards.length) {
        images += cards.length;
        plans.push({ type: "colours", productId: product.id, cards });
      } else if (asked.length === 0 && variants.length === 0) {
        // "All its colours" of a product whose colours have no picture; any other empty plan already says why.
        dropped.push({ reason: "no_image", detail: detail(product.name) });
      }
      continue;
    }

    if (action.type === "compare") {
      if (compares >= ACTION_LIMITS.comparePerReply) {
        dropped.push({ reason: "extra_compare", detail: stringList(action.products).map(detail).join(", ") });
        continue;
      }
      compares += 1;
      const seen = new Set<string>();
      let cards: ActionCard[] = [];
      for (const name of stringList(action.products)) {
        const found = findProduct(catalog, name, preferred);
        if ("reason" in found) {
          dropped.push({ reason: found.reason, detail: detail(name) });
          continue;
        }
        const product = found.item;
        const imagePath = imageOf(product.imagePath);
        if (seen.has(product.id)) dropped.push({ reason: "duplicate", detail: detail(name) });
        else if (!imagePath) dropped.push({ reason: "no_image", detail: detail(product.name) });
        else {
          seen.add(product.id);
          cards.push(compareCard(product, imagePath));
        }
      }
      if (cards.length > ACTION_LIMITS.compareMax) {
        dropped.push({ reason: "too_many_products", detail: `${cards.length - ACTION_LIMITS.compareMax} not compared` });
        cards = cards.slice(0, ACTION_LIMITS.compareMax);
      }
      cards = fit(cards, "the comparison");
      // One card is not a comparison.
      if (cards.length < ACTION_LIMITS.compareMin) {
        dropped.push({ reason: "too_few_products", detail: cards.map((card) => card.title).join(", ") });
        continue;
      }
      images += cards.length;
      plans.push({ type: "compare", cards });
      continue;
    }

    dropped.push({ reason: "unknown_type", detail: detail(typeof action.type === "string" ? action.type : typeof action.type) });
  }

  return { plans, dropped };
}

// ─── A reply that speaks of pictures none of which goes out ─────────────────

/** «ها هي», «هادو هما», «بعثتلك», «voici»…: words that show something, or say it is sent. */
const PRESENTS =
  /(?<!\p{L})[وف]?(ها ?هي|ها ?هو|ها ?هم|هادو|هاذو|هذو|هادي هي|هاذي هي|هذه هي|هذي هي|بعثتلك|بعثت لك|بعتتلك|راني باعث|راني نبعث|نبعثلك|نبعث لك|نبعتلك|أرسلت لك|ارسلت لك)|voici|voilà|voila|ci-dessous|je vous (envoie|ai envoyé)/iu;
/** What would be shown: pictures, or the colours. */
const PICTURED = /صور|صورة|تصاور|تصويرة|ألوان|الوان|كولورات|photo|image|couleurs/i;

/**
 * The reply shows pictures or says they are sent: a sentence with «ها هي»,
 * «هادو هما», «voici»… and pictures or colours in it («ها هي كامل الألوان»),
 * or any such sentence when the model asked for pictures (`asked`). The rule
 * for every reply when none goes out (the owner, 2026-12-03), not one sentence.
 */
export function promisesPictures(text: string, asked = false): boolean {
  return text.split(/[.!?؟\n]+/).some((sentence) => PRESENTS.test(sentence) && (asked || PICTURED.test(sentence)));
}

const COLOUR = /لون|ألوان|الوان|كولور|couleur|colou?r/i;
const WHICH = /واش ?من|واشنهي|اشمن|أنهي|انهي|أينا|اينا|عجب|حب|تختار|quel|lequel|laquelle|préf|pref|pla[iî]t|aime|which|choisi/i;

/**
 * The reply without its own «which colour?» question: the code asks it after
 * the colours' pictures (colourQuestion), so the customer reads it once (the
 * owner, 2026-12-03). A reply that is only that question stays as it is.
 */
export function withoutColourQuestion(text: string): string {
  return dropColourQuestion(text) || text;
}

/** The text without its sentences that name two colours or more: the code writes them all (production, 2026-12-03). */
function withoutColourNames(text: string, variants: Variant[]): string {
  const names = [...new Set(variants.map((variant) => foldName(oneLine(variant.name))).filter((name) => name.length >= 3))];
  const names2 = (sentence: string) => names.filter((name) => foldName(sentence).includes(name)).length >= 2;
  return (text.match(/[^.!?؟\n]+[.!?؟]*\s*/g) ?? []).filter((sentence) => !names2(sentence)).join("").trim();
}

/** The text without its questions that offer pictures («نبعثلك التصاور؟», «حاب تشوف الصور؟»): the code offers them, or not. */
function withoutOffer(text: string): string {
  const offers = (sentence: string) => /[?؟]\s*$/.test(sentence) && (PRESENTS.test(sentence) || /صور|صورة|تصاور|تصويرة|photo|image/i.test(sentence));
  return (text.match(/[^.!?؟\n]+[.!?؟]*\s*/g) ?? []).filter((sentence) => !offers(sentence)).join("").trim();
}

/** The text without its «which colour?» sentences: "" when that was all of it. */
function dropColourQuestion(text: string): string {
  const drop = (sentence: string) => {
    if (!/[?؟]\s*$/.test(sentence) || !COLOUR.test(sentence) || !WHICH.test(sentence)) return sentence;
    // «الرمادي والبيج، واش من لون عجبك؟»: the colours stay, the question goes.
    const cut = Math.max(sentence.lastIndexOf("،"), sentence.lastIndexOf(","));
    return cut > 0 && WHICH.test(sentence.slice(cut)) ? `${sentence.slice(0, cut).trimEnd()}. ` : "";
  };
  return (text.match(/[^.!?؟\n]+[.!?؟]*\s*/g) ?? []).map(drop).join("").trim();
}

/**
 * The reply, unless it says pictures are here while none goes out: then the
 * code's own words, with the product's colours in writing (the owner,
 * 2026-12-03). The product is the one the model asked pictures of, else the
 * first one this conversation is about.
 */
export function replyWithoutPictures(
  reply: string,
  { actions, products, preferred = [], french }: { actions: unknown; products: ActionProduct[]; preferred?: string[]; french: boolean }
): string {
  if (!promisesPictures(reply, stringList(actions).length > 0)) return reply;
  const asked = stringList(actions).map(asAction).find((action) => action?.type === "send_colours");
  const found = asked ? findProduct(indexCatalog(products), asked.product, preferred) : null;
  const product = found && "item" in found ? found.item : products.find((candidate) => candidate.id === preferred[0]);
  const colours = product ? colourList(variantsOf(product), french) : "";
  if (french) {
    const none = "Je n'ai pas de photos à vous envoyer pour le moment.";
    return product && colours ? `${none} Les couleurs de ${oneLine(product.name)} : ${colours}. Laquelle vous plaît ?` : none;
  }
  const none = "سمحلي، ما عنديش الصور نبعثهملك درك.";
  return product && colours ? `${none} الألوان اللي كاينين في ${oneLine(product.name)}: ${colours}. واش من لون يعجبك؟` : none;
}

// ─── Every colour in writing ────────────────────────────────────────────────

function variantsOf(product: ActionProduct): Variant[] {
  return stringList(product.variants).filter(
    (variant): variant is Variant => Boolean(variant) && typeof (variant as Variant).code === "string" && oneLine((variant as Variant).code) !== ""
  );
}

/** "1 بني، 2 أبيض، أبيض، …": every colour, its code then its name (once when they are the same word). */
function colourList(variants: Variant[], french: boolean): string {
  return variants
    .map((variant) => colourLabel(variant.code, variant.name))
    .join(french ? ", " : "، ");
}

/** «كاين 12 لون», «13 couleurs»: a reply that counts the colours. */
const COUNTS_COLOURS = /\p{N}+\s*(?:لون|ألوان|الوان|كولور|كولورات|couleurs?|colou?rs?)(?!\p{L})/iu;

/** The reply may need the catalog's colours: it asks for some, says pictures are here, or counts colours. */
export function speaksOfColours(reply: string, actions: unknown): boolean {
  return stringList(actions).length > 0 || promisesPictures(reply) || COUNTS_COLOURS.test(reply);
}

/**
 * The reply as it goes out with the colours the customer asked about (the
 * owner, 2026-12-03): never a count or a few names without the rest.
 *
 * - Says pictures are here while none goes out: replyWithoutPictures.
 * - send_colours: the pictures go out (planActions); the colours asked that
 *   have none are written by code and name. None went out: all in writing.
 * - send_photos: the code introduces the photos and asks after them
 *   (photoWords). Asked for more when every photo went out: it says so.
 * - Counts colours with nothing asked: the list of the product this
 *   conversation is about.
 *
 * The model's own «which colour?» goes when the code asks a question.
 */
export function colourReply(
  reply: string,
  {
    actions,
    products,
    plans,
    preferred = [],
    french,
    canSend,
    sent = new Set(),
  }: {
    actions: unknown;
    products: ActionProduct[];
    plans: readonly { type: ActionPlan["type"]; productId?: string }[];
    preferred?: string[];
    french: boolean;
    canSend: boolean;
    /** What the conversation already sent (sentPictureKeys). */
    sent?: Set<string>;
  }
): string {
  const asked = stringList(actions).map(asAction).filter((action): action is Action => action !== null);
  const say = (ar: string, fr: string) => (french ? fr : ar);
  const catalog = indexCatalog(products);
  const productOf = (action: Action, colours: unknown[]) => {
    const found = findProduct(catalog, action.product, preferred);
    return "item" in found ? found.item : found.candidates ? mostPictured(found.candidates, colours, preferred) : null;
  };

  // More photos of a colour whose every photo went out: said so, not a person called (the owner, 2026-12-07).
  const photos = asked.find((action) => action.type === "send_photos");
  if (photos && canSend && !plans.some((plan) => plan.type === "photos")) {
    const colour = stringList(photos.colours)[0];
    const product = productOf(photos, colour === undefined ? [] : [colour]);
    const variant = product && oneLine(colour) ? findVariant(product, colour) : null;
    const plan = product && !(variant && "reason" in variant) ? photoPlan(product, variant && "item" in variant ? variant.item : null, sent) : null;
    if (product && plan && "reason" in plan && plan.reason === "all_sent") {
      const name = variant && "item" in variant ? colourTitle(variant.item) : oneLine(product.name);
      const kept = withoutPresenting(dropColourQuestion(reply));
      return [kept, say(`هادو كامل الصور اللي عندي تاع ${name}. عجبك؟`, `Ce sont toutes les photos que j'ai du ${name}. Il vous plaît ?`)].filter(Boolean).join("\n");
    }
  }
  if (plans.length === 0 && promisesPictures(reply, asked.length > 0)) return replyWithoutPictures(reply, { actions, products, preferred, french });
  const pictured = plans.some((plan) => plan.type === "colours" || plan.type === "photos");
  const targets = asked.flatMap((action) => {
    if (action.type !== "list_colours" && action.type !== "send_colours") return [];
    const colours = action.type === "list_colours" ? [] : stringList(action.colours);
    const product = productOf(action, colours);
    return product ? [{ product, colours, asked: true }] : [];
  });
  const about = products.find((product) => product.id === preferred[0]);
  if (targets.length === 0 && about && COUNTS_COLOURS.test(reply)) targets.push({ product: about, colours: [], asked: false });

  const lines: string[] = [];
  let asks = false;
  const written: Variant[] = [];
  const done = new Set<string>();
  for (const { product, colours, asked: showing } of targets) {
    const all = variantsOf(product);
    if (all.length === 0 || done.has(product.id)) continue;
    done.add(product.id);
    const name = oneLine(product.name);
    const wanted = colours.length
      ? colours.flatMap((colour) => {
          const found = findVariant(product, colour);
          return "item" in found ? [found.item] : [];
        })
      : all;
    const without = wanted.filter((variant) => !imageOf(variant.imagePath));
    if (plans.some((plan) => plan.type === "colours" && plan.productId === product.id)) {
      if (without.length) lines.push(say(`هادو ما عندهمش صورة: ${colourList(without, false)}.`, `Sans photo : ${colourList(without, true)}.`));
      continue;
    }
    // Every picture asked already went out in this conversation: nothing to write again.
    if (canSend && wanted.length && wanted.every((variant) => imageOf(variant.imagePath) && wasSent(sent, product.id, colourTitle(variant)))) continue;
    if (wanted.length === 0) continue;
    // Pictures were meant to go out: it says none can. Only counted colours: the list alone.
    const none = showing && without.length === wanted.length ? say("ما عنديش تصاور الألوان درك. ", "Je n'ai pas encore les photos des couleurs. ") : "";
    lines.push(
      none +
        say(`الألوان تاع ${name}: ${colourList(wanted, false)}. واش من لون يعجبك؟`, `Les couleurs de ${name} : ${colourList(wanted, true)}. Laquelle vous plaît ?`)
    );
    asks = true;
    written.push(...wanted);
  }
  // The code asks which colour, or whether they like it: not the model too, and it never offers pictures first.
  const base = asks ? dropColourQuestion(withoutColourNames(withoutOffer(reply), written)) : pictured ? withoutColourQuestion(withoutOffer(reply)) : reply;
  return [base, ...lines].filter(Boolean).join("\n");
}

/** The text without its sentences that show pictures or say they are sent («ها هي…»). */
function withoutPresenting(text: string): string {
  return (text.match(/[^.!?؟\n]+[.!?؟]*\s*/g) ?? []).filter((sentence) => !PRESENTS.test(sentence)).join("").trim();
}

// ─── The prompt ─────────────────────────────────────────────────────────────

const ACTIONS_GUIDE = [
  "Next to your reply you may ask the system to send pictures, in the actions list. Leave it empty when no picture is needed, and always when handoff is true. Sell with the pictures like a shop assistant does: show without being asked, a few at a time.",
  '- send_colours: when the customer asks about a product (what it is, its price, its colours) or shows interest in it, and the conversation has not sent its colours yet ([sent pictures: …]), send them at once, without asking first whether they want to see them: put its name or code in "product" and leave "colours" empty. The system sends one picture per colour with its code and name, then asks which one they like. In your reply suggest one colour of that product in a few words, with a reason from its card if any («نقترحلك …»), and do not list or count the colours, do not offer the pictures and do not ask which one they like.',
  '- send_photos: when the customer chooses a colour (names it, gives its code, or taps «نحب هذا»: a line starting with 👍), or asks for more pictures of a colour or of the product («حاب نشوف صور أخرى», «ابعثلي صور كثر», «d\'autres photos»). Put the product\'s name or code in "product" and that one colour\'s code in "colours", or leave "colours" empty for the product as a whole. The system sends the photos of that colour the conversation has not sent yet, a few at a time, from every angle and installed at customers\' homes, introduces them, then asks whether they like it and offers the rest. In your reply write one short sentence only (confirm the colour, «مليح، اختيار مليح»), with no question. More pictures are never a reason to hand off.',
  '- compare: when the customer hesitates between products, or when you are not sure which of two or more similar products of the catalog they mean. Put their names or codes in "products": at least two, at most ten. Ask «هذا ولا هذا؟» in a few words, with what tells them apart on their cards: the customer chooses with their eyes.',
  '- send_location: when the customer asks where the shop is, for its address or how to get there («وين راكم», «وين المحل», «العنوان», «كيفاش نوصل», «où êtes-vous», "where are you"), or tells their wilaya or town after being asked which one, and the knowledge base lists the shop\'s branches. Leave "product" and "colours" empty. The system sends the right branch\'s address, its Google Maps link and its directions video, or asks which wilaya they are in. Never write an address, a map link or a video yourself, and never hand off for this. If they asked nothing else, leave your reply empty; otherwise answer only the rest of their message.',
  "Use only products and colour codes written in the PRODUCT CATALOG, copied as they are written there. Anything else is not sent.",
  "At most one compare and one send_photos per answer. Pictures the conversation already sent are never sent again: the system leaves them out.",
  "Your reply must still answer on its own, as if no picture were sent: the pictures may fail to send. Do not write that they are on their way or here («ها هي», «هادو هما», «voici»).",
].join("\n");

/**
 * The "## DELIVERY" section, for a brand with a delivery company connected
 * (lib/delivery/bot.ts answers). No digit, for the guard.
 */
export function deliveryPromptSection(company: string): string {
  return [
    "## DELIVERY",
    `The shop ships with ${company.replace(/\d/g, "")}. The system asks the company itself: you never write a delivery price, a delay, a parcel's status or an office yourself.`,
    'Next to your reply, in the actions list (leave "product" and "colours" empty):',
    "- delivery_price: when the customer asks how much delivery costs, to a wilaya, a town or in general («شحال التوصيل لسطيف», «livraison combien»), or whether you deliver somewhere. The system sends the office and home prices for their place, or asks which wilaya. Do not ask the wilaya yourself for this, and never hand off for it. If they asked nothing else, leave your reply empty; otherwise answer only the rest of their message and go on with the sale.",
    "- track_parcel: when the customer asks where their order or parcel is or what its status is, or sends a tracking code («وين وصلت طلبيتي», «طلبيتي», «ma commande»). The system asks for the tracking code or the phone, and sends the status. Do not ask for the code yourself and never hand off for it. Leave your reply empty unless they asked something else.",
    "Delivery prices the conversation already gave are in the knowledge base: you may use them in an order's summary.",
  ].join("\n");
}

/** The "## ACTIONS" section of the system instruction. It holds no digit, for the guard. */
export function actionsPromptSection(): string {
  return `## ACTIONS\n${ACTIONS_GUIDE}`;
}
