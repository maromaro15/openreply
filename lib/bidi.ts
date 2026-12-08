/**
 * Numbers and codes inside Arabic text, kept left to right where the text is
 * shown or sent (Messenger, Instagram, the app's screens).
 *
 * In a right-to-left line a number made of several groups shows its groups
 * swapped: "0550 12 34 56" reads "56 34 12 0550", "4 500" reads "500 4",
 * "88-01" reads "01-88", "+213 550…" puts the + at the end. Its digits count
 * as numbers that sit inside the Arabic, and each space or sign between them
 * takes the line's direction. A left-to-right mark (LRM) before the number
 * turns its digits and signs into one left-to-right piece. A code or a word
 * that starts with a Latin letter ("ND-05", "DZ-SE-2026…") needs none.
 *
 * A line that is Arabic but would begin with such a mark (or a Latin code)
 * gets a right-to-left mark (RLM) first: Messenger and Instagram choose a
 * line's direction from its first letter, and the mark keeps it Arabic.
 *
 * Added only where a text is shown or sent, never stored: saved texts stay
 * as written, so what the bot reads back, lookups by code and the guard see
 * the same letters as before.
 */
const LRM = "‎";
const RLM = "‏";

/** One code or number, ready to stand in a sentence. */
export function ltr(code: string): string {
  return code && !code.startsWith(LRM) ? LRM + code : code;
}

// A link or an e-mail address is left exactly as it is.
const UNTOUCHED = /(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
// A number that goes on past a space or a sign: it starts with a digit (or a +),
// is not the tail of a code ("ND-05", "DZ-SE-2026…"), and has at least two groups.
// One marked already is read whole, with its mark, so nothing inside it is marked again.
const SPACE = "[ \\u00A0\\u202F]";
const SIGN = "[-\\u2013/.,:\\u00D7*+]";
const RUN = new RegExp(
  `(?<![\\p{L}\\p{N}\\u200E\\-\\u2013/.,:+])\\u200E?\\+?[0-9]+(?:(?:${SPACE}?${SIGN}${SPACE}?|${SPACE})[0-9A-Za-z]+)+`,
  "gu"
);
const ARABIC_LETTER = /\p{Script=Arabic}/u;
const STRONG = /[\p{L}‎‏]/u;

const mark = (text: string) => text.replace(RUN, ltr);

function markRuns(line: string): string {
  let out = "";
  let last = 0;
  for (const kept of line.matchAll(UNTOUCHED)) {
    out += mark(line.slice(last, kept.index)) + kept[0];
    last = kept.index + kept[0].length;
  }
  return out + mark(line.slice(last));
}

/**
 * One line: its numbers marked, and an RLM first when it is Arabic but would
 * start left to right. A line in Latin letters only is left as it is; a line
 * with no letter at all (a phone number sent alone) is marked too, since an
 * Arabic screen would show it right to left.
 */
function bidiLine(line: string): string {
  if (!ARABIC_LETTER.test(line) && /\p{L}/u.test(line)) return line;
  const marked = markRuns(line);
  const arabic = (marked.match(/\p{Script=Arabic}/gu) ?? []).length;
  const latin = (marked.match(/\p{Script=Latin}/gu) ?? []).length;
  const first = marked.match(STRONG)?.[0];
  const startsRtl = first !== undefined && (first === RLM || ARABIC_LETTER.test(first));
  return arabic > latin && !startsRtl ? RLM + marked : marked;
}

/** The text as it should be shown or sent: every number and code left to right in its Arabic lines. */
export function bidiSafe(text: string): string {
  if (!text) return text;
  return text.split("\n").map(bidiLine).join("\n");
}

/** A text that came back from Messenger, without the marks bidiSafe added. */
export function withoutBidiMarks(text: string): string {
  return text.replace(/[‎‏]/g, "");
}
