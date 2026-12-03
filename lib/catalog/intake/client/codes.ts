/** The grey "ND-01" shown where the code goes; the server gives the real one. */
export const codePlaceholder = (prefix: string, n: number): string => `${prefix}-${String(n).padStart(2, "0")}`;

/** "88021" gives "88022", keeping zero padding and any suffix ("A09-x" gives "A10-x"). */
export function incCode(code: string): string {
  const m = code.match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return "";
  return m[1] + String(parseInt(m[2], 10) + 1).padStart(m[2].length, "0") + m[3];
}

/** The code after the one before it, skipping codes already used. */
export function suggestCode(codes: string[], index: number): string {
  const base = index > 0 ? codes[index - 1] : index < 0 && codes.length ? codes[codes.length - 1] : "";
  let c = incCode(base ?? "");
  for (let k = 0; c && codes.some((x, j) => j !== index && x === c) && k < 60; k++) c = incCode(c);
  return c;
}

/** One colour per line ("88021 beige"), also split on , ، ; and |. */
export function parseColourPaste(text: string): { code: string; name: string }[] {
  const out: { code: string; name: string }[] = [];
  for (const raw of text.split(/[\n,،;|]+/)) {
    const m = raw.trim().match(/^([A-Za-z]*[-\s]?\d[\w-]*)\s*[-–:.)]?\s*(.*)$/);
    if (m) out.push({ code: m[1].trim(), name: m[2].trim() });
  }
  return out;
}
