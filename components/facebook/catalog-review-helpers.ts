/** Small pure helpers of the catalog-link review screens. */

/** The description holds one fact per line: the lines worth showing. */
export function descriptionLines(text: string | null | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** A colour's hex when it is safe to put in a style attribute, else null. */
export function safeHex(hex: string | null | undefined): string | null {
  return hex && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex.trim()) ? hex.trim() : null;
}

/** The same rule the server holds, from a file with no server imports. */
export { CODE_PREFIX_PATTERN as CODE_PREFIX_INPUT } from "@/lib/catalog/intake/prefix";

/** What the prefix field keeps of what is typed: letters and digits, upper case, at most 6. */
export function normalizePrefix(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}

/** A count that may be cut short by the list's own limit: "200+". */
export function countLabel(count: number, more: boolean): string {
  return more ? `${count}+` : String(count);
}

/** "850" becomes "850 دج"; any other text (already with a currency, a range) stays as written. */
export function formatPrice(price: string | null | undefined): string | null {
  const text = price?.trim();
  if (!text) return null;
  return /^\d+(?:[.,]\d+)?$/.test(text) ? `${text} دج` : text;
}

// shortcut: the origin line is a literal in lib/catalog/intake/map.ts (noteOf), not exported; keep in sync until it is.
const ORIGIN_LINE = /^من رابط الكاتالوج(?::.*)?$/;

/** The lines of the reviewer note meant for the owner: the first line only says where the card came from. */
export function ownerNoteLines(sentence: string | null | undefined): string[] {
  return descriptionLines(sentence).filter((line) => !ORIGIN_LINE.test(line));
}
