/**
 * From what was read on a customer's photo to a product of the catalogue.
 *
 * Pure: the catalogue lookup is given (findByCodeKey bound to a workspace),
 * so this decides without a database. Only exact matches after normalisation
 * count, and any doubt becomes a question to the customer: a misread digit
 * must never turn into a confident price for the wrong colour. A product
 * recognised by its picture alone is always a question first.
 */
import type { ImageMatch, ImageReading } from "@/lib/ai/vision";
import { MAX_CODE_LENGTH, normalizeCode } from "./codes";
import type { CodeMatch } from "./products";

/** findByCodeKey bound to a workspace. */
export type CodeLookup = (codeKey: string) => Promise<CodeMatch[]>;

export type Recognition =
  | {
      kind: "match";
      via: "code" | "image";
      productId: string;
      productName: string;
      variant: { id: string; code: string; name: string | null } | null;
      codes: string[];
    }
  | {
      kind: "ambiguous";
      options: { productId: string; productName: string; variantCode: string | null; variantName: string | null }[];
      codes: string[];
    }
  /** One product, by its picture alone: the customer is asked before anything is said about it. */
  | { kind: "unsure"; via: "image"; productId: string; productName: string; codes: string[] }
  /** Two products the pictures cannot tell apart. */
  | { kind: "close"; options: { productId: string; productName: string }[]; codes: string[] }
  | { kind: "none"; codes: string[]; description: string }
  /** Not a product to look up: a payment receipt, a problem with an order, the customer's own room, anything else. */
  | { kind: "other"; what: "receipt" | "problem" | "place" | "other"; codes: string[]; description: string };

export const MAX_AMBIGUOUS_OPTIONS = 5;
const MAX_LOOKUPS = 20;

// ─── By code ────────────────────────────────────────────────────────────────

/**
 * The product the codes name. Each code is looked up by its normalised key;
 * keys of one character ("1", "A") are skipped, they match too much.
 *
 * - One product, with at most one of its colours: a match.
 * - Several products, or several colours of one: ambiguous (at most 5).
 * - Nothing: null.
 *
 * Colour numbers repeat from product to product, so when a product's own code
 * is also on the photo, a colour key that names that product and others is
 * taken for that product's colour only. A code naming only another product
 * still counts, and makes the answer ambiguous.
 */
export async function recognizeFromCodes(codes: string[], lookup: CodeLookup): Promise<Recognition | null> {
  const read = codes.filter((code): code is string => typeof code === "string");
  const keys: string[] = [];
  for (const code of read) {
    const key = normalizeCode(code);
    if (key.length < 2 || key.length > MAX_CODE_LENGTH || keys.includes(key)) continue;
    keys.push(key);
    if (keys.length >= MAX_LOOKUPS) break;
  }
  if (keys.length === 0) return null;

  const perKey = await Promise.all(keys.map((key) => lookup(key)));
  const byProductCode = new Set(perKey.flat().filter((match) => !match.variant).map((match) => match.productId));
  const matches = perKey.flatMap((found) => {
    if (byProductCode.size === 0) return found;
    const named = found.filter((match) => byProductCode.has(match.productId));
    return named.length > 0 ? named : found;
  });
  if (matches.length === 0) return null;

  // Distinct (product, colour) pairs, in order of first appearance. A product
  // matched by its own code adds nothing once one of its colours matched.
  const products = new Map<string, { name: string; variants: Map<string, NonNullable<CodeMatch["variant"]>> }>();
  for (const match of matches) {
    let entry = products.get(match.productId);
    if (!entry) {
      entry = { name: match.name, variants: new Map() };
      products.set(match.productId, entry);
    }
    if (match.variant && !entry.variants.has(match.variant.id)) entry.variants.set(match.variant.id, match.variant);
  }

  const codesRead = [...read];
  if (products.size === 1) {
    const [[productId, entry]] = [...products];
    if (entry.variants.size <= 1) {
      const [variant] = [...entry.variants.values()];
      return {
        kind: "match",
        via: "code",
        productId,
        productName: entry.name,
        variant: variant ? { id: variant.id, code: variant.code, name: variant.name } : null,
        codes: codesRead,
      };
    }
  }

  const options: Extract<Recognition, { kind: "ambiguous" }>["options"] = [];
  for (const [productId, entry] of products) {
    if (entry.variants.size === 0) {
      options.push({ productId, productName: entry.name, variantCode: null, variantName: null });
    }
    for (const variant of entry.variants.values()) {
      options.push({ productId, productName: entry.name, variantCode: variant.code, variantName: variant.name });
    }
  }
  return { kind: "ambiguous", options: options.slice(0, MAX_AMBIGUOUS_OPTIONS), codes: codesRead };
}

// ─── By image ───────────────────────────────────────────────────────────────

/** An image that is no product to look up (a receipt, a damaged parcel, anything else), or null. */
export function recognitionFromKind(reading: ImageReading): Recognition | null {
  if (reading.kind !== "receipt" && reading.kind !== "problem" && reading.kind !== "other") return null;
  return { kind: "other", what: reading.kind, codes: [...reading.codes], description: reading.description };
}

/**
 * The image match as a recognition. A picture alone never names a product for
 * sure: one candidate is a question («تقصد…؟»), two are a request for the
 * code, none is not recognised (or the customer's own room).
 */
export function recognitionFromImageMatch(
  match: ImageMatch,
  candidates: { id: string; name: string }[],
  reading: ImageReading
): Recognition {
  const found = match.candidateIds.flatMap((id) => candidates.find((entry) => entry.id === id) ?? []);
  const codes = [...reading.codes];
  if (found.length === 1) return { kind: "unsure", via: "image", productId: found[0].id, productName: found[0].name, codes };
  if (found.length > 1) {
    return { kind: "close", options: found.slice(0, 2).map((entry) => ({ productId: entry.id, productName: entry.name })), codes };
  }
  if (reading.kind === "place") return { kind: "other", what: "place", codes, description: reading.description };
  return { kind: "none", codes, description: reading.description };
}

// ─── For the bot's prompt ───────────────────────────────────────────────────

const MAX_QUOTED = 80;
// Line breaks, control characters, bidi overrides: a value stays on its line.
const NOT_ON_A_LINE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu;

/** A catalogue value inside «»: one line, bounded, and unable to close its quotes. */
function quoted(value: string): string {
  const line = value.replace(NOT_ON_A_LINE, " ").replace(/[«»]/g, '"').replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  const text = chars.length > MAX_QUOTED ? `${chars.slice(0, MAX_QUOTED - 1).join("").trimEnd()}…` : line;
  return `«${text || "?"}»`;
}

function colourOf(code: string | null, name: string | null): string {
  return [code, name].filter((part): part is string => !!part && part.trim() !== "").join(" ");
}

function joinOr(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** One English line for the bot's prompt. Every catalogue value is quoted, so no digit stands outside «». */
export function recognitionPromptLine(recognition: Recognition): string {
  switch (recognition.kind) {
    case "match": {
      const colour = recognition.variant ? colourOf(recognition.variant.code, recognition.variant.name) : "";
      return `The customer's photo shows the product ${quoted(recognition.productName)}${colour ? ` (colour ${quoted(colour)})` : ""}.`;
    }
    case "ambiguous": {
      const options = recognition.options.map((option) => {
        const colour = colourOf(option.variantCode, option.variantName);
        return quoted(colour ? `${option.productName}, colour ${colour}` : option.productName);
      });
      return `The customer's photo could be ${joinOr(options)}: ask which one before answering.`;
    }
    case "unsure":
      return `The customer's photo may show ${quoted(recognition.productName)}, and the customer is asked to confirm it: it is that product only once they say so. If they say it is not, ask for the code written in the post and suggest no other product. The photo does not tell the colour: ask for the colour or its code in writing when the answer depends on it.`;
    case "close":
      return `The customer's photo could be ${joinOr(recognition.options.map((option) => quoted(option.productName)))} and the pictures cannot tell which: the customer is asked for the code written in the post. Without a code, hand off.`;
    case "none":
      return "The product in the customer's photo was not recognised: the customer is asked for the code written in the post. Without a code or a product name, hand off.";
    case "other":
      if (recognition.what === "receipt") return "The customer's photo is a payment receipt: a person checks it.";
      if (recognition.what === "problem") return "The customer's photo shows a problem with what they received: a person looks at it.";
      if (recognition.what === "place") {
        return "The customer's photo shows their own room or wall, not a product of the shop: guess no product from it. Answer what they wrote, or ask which product they are asking about.";
      }
      return "The customer's photo does not show a product: do not comment on it. Answer what they wrote, or ask how you can help.";
  }
}

// ─── The bot's own words ────────────────────────────────────────────────────

/**
 * What the bot says about a photo by itself, in fixed words: the model is not
 * asked, so no price and no detail of a product the customer did not confirm
 * can be in it. Null when the photo needs no question from the code.
 */
export function photoQuestion(recognition: Recognition, french = false): { ask: "confirm" | "code"; text: string } | null {
  switch (recognition.kind) {
    case "unsure": {
      const name = quoted(recognition.productName);
      return { ask: "confirm", text: french ? `Vous parlez de ${name} ?` : `تقصد ${name}؟` };
    }
    case "close": {
      const [a, b] = recognition.options.map((option) => quoted(option.productName));
      return {
        ask: "code",
        text: french
          ? `Je n'arrive pas à distinguer ${a} et ${b} sur la photo. Envoyez-moi le code écrit dans la publication.`
          : `ما قدرتش نفرّق بين ${a} و${b} من الصورة. ابعثلي الكود المكتوب في المنشور.`,
      };
    }
    case "none":
      return {
        ask: "code",
        text: french
          ? "Je n'ai pas reconnu le produit sur la photo. Envoyez-moi le code écrit dans la publication."
          : "ما عرفتش المنتوج من الصورة. ابعثلي الكود المكتوب في المنشور.",
      };
    default:
      return null;
  }
}
