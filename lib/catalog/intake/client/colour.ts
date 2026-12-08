/** Colour studio maths: no DOM, so it can be tested. */

export type Lab = [number, number, number];

const FALLBACK = "#d8cbbd";
export const safeHex = (h: string | undefined): string => (/^#[0-9a-f]{6}$/i.test(h ?? "") ? (h as string) : FALLBACK);

/** sRGB hex to CIE Lab (D65). */
export function lab(h: string): Lab {
  const x = safeHex(h);
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(x.slice(i, i + 2), 16) / 255)
    .map((c) => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92));
  const X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** The 27 colour names the form suggests, with both languages. */
export const COLOUR_NAMES = [
  { ar: "أبيض", fr: "Blanc", hex: "#f5f5f2" },
  { ar: "كريمي", fr: "Crème", hex: "#efe6d2" },
  { ar: "بيج", fr: "Beige", hex: "#d6c3a3" },
  { ar: "رملي", fr: "Sable", hex: "#c2a878" },
  { ar: "ذهبي", fr: "Doré", hex: "#c9a227" },
  { ar: "أصفر", fr: "Jaune", hex: "#e8c81e" },
  { ar: "برتقالي", fr: "Orange", hex: "#e07b28" },
  { ar: "نحاسي", fr: "Cuivre", hex: "#b06a3b" },
  { ar: "أحمر", fr: "Rouge", hex: "#c62828" },
  { ar: "بوردو", fr: "Bordeaux", hex: "#7b1f2b" },
  { ar: "وردي", fr: "Rose", hex: "#e7a1b0" },
  { ar: "بنفسجي", fr: "Violet", hex: "#7b4f9e" },
  { ar: "أزرق فاتح", fr: "Bleu clair", hex: "#8fc1e3" },
  { ar: "أزرق", fr: "Bleu", hex: "#2f6db5" },
  { ar: "أزرق غامق", fr: "Bleu foncé", hex: "#1d2e5a" },
  { ar: "تركواز", fr: "Turquoise", hex: "#2bb3ad" },
  { ar: "أخضر فاتح", fr: "Vert clair", hex: "#9cc97a" },
  { ar: "أخضر", fr: "Vert", hex: "#3f8f4a" },
  { ar: "أخضر زيتي", fr: "Vert olive", hex: "#6b6f3a" },
  { ar: "خشبي فاتح", fr: "Bois clair", hex: "#c49a6c" },
  { ar: "بني فاتح", fr: "Marron clair", hex: "#a77b52" },
  { ar: "بني", fr: "Marron", hex: "#6e4a2f" },
  { ar: "بني غامق", fr: "Marron foncé", hex: "#3e2a1e" },
  { ar: "رمادي فاتح", fr: "Gris clair", hex: "#c9c9c6" },
  { ar: "رمادي", fr: "Gris", hex: "#8c8c8a" },
  { ar: "أنتراسيت", fr: "Anthracite", hex: "#3b3d40" },
  { ar: "أسود", fr: "Noir", hex: "#161616" },
] as const;

export type NameLang = "ar" | "fr";
const LABS = COLOUR_NAMES.map((c) => lab(c.hex));
const dist = (a: Lab, b: Lab) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** The nearest suggested names to a colour, best first. */
export function nearestNames(hex: string, lang: NameLang, count = 3): string[] {
  const L = lab(hex);
  return COLOUR_NAMES.map((c, i) => ({ n: c[lang], d: dist(L, LABS[i]) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, count)
    .map((x) => x.n);
}

export const nameOf = (hex: string, lang: NameLang): string => nearestNames(hex, lang, 1)[0];

type Rgb = [number, number, number];
const toHex = (c: Rgb) => "#" + c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");

/**
 * Two-cluster k-means (6 rounds) on RGBA pixel data. The bigger cluster is the
 * colour; `second` is set when the other holds at least 18% of the pixels.
 */
export function analyse(data: ArrayLike<number>): { hex: string; second?: string } {
  const px: Rgb[] = [];
  for (let i = 0; i + 3 < data.length; i += 4) px.push([data[i], data[i + 1], data[i + 2]]);
  if (!px.length) return { hex: FALLBACK };
  const mean = (a: Rgb[]): Rgb => {
    const s: Rgb = [0, 0, 0];
    a.forEach((p) => {
      s[0] += p[0];
      s[1] += p[1];
      s[2] += p[2];
    });
    return [s[0] / a.length, s[1] / a.length, s[2] / a.length];
  };
  const dd = (a: Rgb, b: Rgb) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  let c1 = mean(px);
  let c2: Rgb = [...px.reduce((m, p) => (dd(p, c1) > dd(m, c1) ? p : m), px[0])] as Rgb;
  let g1 = px;
  let g2: Rgb[] = [];
  for (let k = 0; k < 6; k++) {
    g1 = [];
    g2 = [];
    px.forEach((p) => (dd(p, c1) <= dd(p, c2) ? g1 : g2).push(p));
    if (g1.length) c1 = mean(g1);
    if (g2.length) c2 = mean(g2);
  }
  if (g2.length > g1.length) {
    [c1, c2] = [c2, c1];
    [g1, g2] = [g2, g1];
  }
  return { hex: toHex(c1), second: g2.length / px.length >= 0.18 ? toHex(c2) : undefined };
}

/** "Beige" or "Beige avec Brun" for a picked colour. */
export function suggestName(a: { hex: string; second?: string }, lang: NameLang): string {
  const n1 = nameOf(a.hex, lang);
  if (!a.second) return n1;
  const n2 = nameOf(a.second, lang);
  return n2 === n1 ? n1 : `${n1} ${lang === "ar" ? "مع" : "avec"} ${n2}`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(lo, v), hi);

/** A square of side `size` centred on the tap (u,v in 0..1), kept inside the W x H image. */
export function squareAround(u: number, v: number, W: number, H: number, size: number) {
  const s = Math.min(size, W, H);
  return { x: clamp(Math.round(u * W - s / 2), 0, W - s), y: clamp(Math.round(v * H - s / 2), 0, H - s), size: s };
}

/** The small patch whose average is the colour (8% of the short side, at least 16 px). */
export const samplePatch = (u: number, v: number, W: number, H: number) =>
  squareAround(u, v, W, H, Math.max(16, Math.round(Math.min(W, H) * 0.08)));

/** The larger crop kept as the swatch picture (18% of the short side, 120 to 480 px). */
export const swatchCrop = (u: number, v: number, W: number, H: number) =>
  squareAround(u, v, W, H, Math.min(480, Math.max(120, Math.round(Math.min(W, H) * 0.18))));

/** A tap or click position inside an element's box as 0..1, or null when it falls outside. */
export function tapToUV(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }) {
  if (!rect.width || !rect.height) return null;
  const u = (clientX - rect.left) / rect.width;
  const v = (clientY - rect.top) / rect.height;
  return u < 0 || u > 1 || v < 0 || v > 1 ? null : { u, v };
}
