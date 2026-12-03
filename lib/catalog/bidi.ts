/**
 * A code with a dash ("88-01") written after Arabic letters shows its halves
 * swapped ("01-88"): its digits count as Arabic numbers and the dash takes
 * the right-to-left direction. A left-to-right mark before the code keeps it
 * whole.
 *
 * Added only where a text is shown or sent (a toast, Messenger, Telegram),
 * never stored: saved codes stay as written, so lookups by code and the
 * bot's guard read the same letters as before.
 */
const LRM = "‎";

/** One code, ready to stand in a sentence. */
export function ltr(code: string): string {
  return code && !code.startsWith(LRM) ? LRM + code : code;
}

/** The text with a mark before each of these codes that holds a dash. Other codes need none. */
export function ltrCodes(text: string, codes: Iterable<string | null | undefined>): string {
  const dashed = [...new Set([...codes].map((code) => code?.trim() ?? "").filter((code) => code.includes("-")))]
    // The longest first: "88-01-A" before "88-01".
    .sort((a, b) => b.length - a.length)
    .map((code) => code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (dashed.length === 0) return text;
  // A whole code only, and never one already marked.
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}\\u200E])(?:${dashed.join("|")})(?![\\p{L}\\p{N}])`, "gu"), (code) => LRM + code);
}
