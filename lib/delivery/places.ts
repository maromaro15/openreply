/**
 * Our one list of places for delivery: the 58 wilayas of lib/bot/order.ts
 * (law 19-12 numbering, with the spellings customers use) and their 1541
 * communes. Every delivery adapter maps its own wilaya and commune ids from
 * and to these: the bot and the page only ever speak of our numbers.
 *
 * communes.json: [wilaya, French name, Arabic name, latitude, longitude],
 * from kossa/algerian-cities (MIT License, Copyright (c) Kouceyla),
 * https://github.com/kossa/algerian-cities.
 *
 * What a customer writes is read in this order:
 *   1. a wilaya or a commune spelled as we know it («سطيف», "Stif", "19",
 *      «العلمة», "Bab El Oued, Alger");
 *   2. else the closest spelling, one letter off in a word of five letters
 *      or more (four when the place is all the message says), two in one
 *      of nine («سطبف», "Constantin", "Tizi Ouzo").
 * A commune whose name several wilayas share («عين البيضاء») is ambiguous
 * unless the wilaya is written too.
 *
 * Pure: no database, no network.
 */
import { findWilaya } from "@/lib/bot/branches";
import { normalizeWilaya, placeKey, wilayaList, wilayaSpellings } from "@/lib/bot/order";
import communesData from "./communes.json";

export interface Commune {
  wilaya: number;
  french: string;
  arabic: string;
  latitude: number;
  longitude: number;
}

export type Place =
  | { kind: "wilaya"; wilaya: number }
  | { kind: "commune"; wilaya: number; commune: Commune }
  /** The same name in several wilayas, or two spellings as close: which one? */
  | { kind: "ambiguous"; options: { wilaya: number; commune: Commune | null }[] };

export const COMMUNES: readonly Commune[] = (communesData as [number, string, string, number, number][]).map(
  ([wilaya, french, arabic, latitude, longitude]) => ({ wilaya, french, arabic, latitude, longitude })
);

/** Each commune by the key of its French and its Arabic name. */
const COMMUNES_BY_KEY = new Map<string, Commune[]>();
for (const commune of COMMUNES) {
  for (const key of new Set([placeKey(commune.french), placeKey(commune.arabic)])) {
    if (!key) continue;
    COMMUNES_BY_KEY.set(key, [...(COMMUNES_BY_KEY.get(key) ?? []), commune]);
  }
}

/** Each wilaya by the key of every spelling. */
const WILAYA_KEYS: { key: string; wilaya: number }[] = wilayaSpellings().flatMap(({ number, spellings }) =>
  [...new Set(spellings.map(placeKey))].filter(Boolean).map((key) => ({ key, wilaya: number }))
);

/** Words of a delivery question that are no place, never read as a misspelt one. */
const NOT_PLACES = new Set(
  [
    "توصيل", "التوصيل", "ليفريزون", "شحال", "قداش", "بشحال", "سعر", "السعر", "ثمن", "الثمن", "سومة", "السومة",
    "المكتب", "مكتب", "البيرو", "الدار", "للدار", "الدومسيل", "دومسيل", "ولاية", "بلدية", "طلبية", "طلبيتي",
    "livraison", "prix", "combien", "tarif", "tarifs", "bureau", "domicile", "stopdesk", "maison", "wilaya",
    "commune", "delivery", "price", "office", "home", "chhal", "ch7al", "9adach", "9edach", "lprix", "taswil",
    "tawsil", "livrezon", "livraizon", "salam", "slm", "bonjour", "merci", "السلام", "عليكم", "سلام",
  ].map(placeKey)
);

/** Optimal string alignment distance: insertions, deletions, substitutions and swapped neighbours. */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2][j - 2] + 1);
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > max) return max + 1;
    rows.push(row);
  }
  return rows[a.length][b.length];
}

/**
 * How many letters a word of this length may be off: none under five, or
 * under four in a message of a few words (the place alone: «سطبف»).
 */
function tolerance(length: number, alone = false): number {
  return length >= 9 ? 2 : length >= 5 || (alone && length >= 4) ? 1 : 0;
}

/** «لسطيف», «ولسطيف», «بوهران»: the little words glued before an Arabic name. */
const GLUED = /^(?:و?[لبف]|و)(?=\p{Script=Arabic}{3,})/u;

/** The message's runs of one to four words, longest first, without the bare numbers; each also without a glued «ل», «و», «ب». */
function windowsOf(text: string): string[] {
  const words = text.split(/[\s,،.!?؟:;()«»"'\-/]+/u).filter(Boolean);
  const windows: string[] = [];
  for (const size of [4, 3, 2, 1]) {
    for (let start = 0; start + size <= words.length; start++) {
      const window = words.slice(start, start + size);
      if (window.every((word) => /^\d+$/.test(word))) continue;
      windows.push(window.join(" "));
      const bare = window.join(" ").replace(GLUED, "");
      if (bare !== windows.at(-1)) windows.push(bare);
    }
  }
  return windows;
}

const toCommune = (wilaya: number, commune: Commune): Place => ({ kind: "commune", wilaya, commune });

/** Communes named exactly in the message, longest names first. */
function exactCommunes(text: string): Commune[] {
  const found: Commune[] = [];
  for (const window of windowsOf(text)) {
    const key = placeKey(window);
    if (key.length < 3 || NOT_PLACES.has(key)) continue;
    for (const commune of COMMUNES_BY_KEY.get(key) ?? []) if (!found.includes(commune)) found.push(commune);
  }
  return found;
}

/** The closest spellings, when nothing is written exactly. */
function closest(text: string): Place | null {
  let bestDistance = Infinity;
  let best: { wilaya: number; commune: Commune | null }[] = [];
  const consider = (distance: number, option: { wilaya: number; commune: Commune | null }) => {
    if (distance < bestDistance) {
      bestDistance = distance;
      best = [option];
    } else if (distance === bestDistance && !best.some((known) => known.wilaya === option.wilaya && known.commune === option.commune)) {
      best.push(option);
    }
  };
  const alone = text.trim().split(/\s+/).length <= 3;
  for (const window of windowsOf(text)) {
    const key = placeKey(window);
    const allowed = tolerance(key.length, alone);
    if (allowed === 0 || NOT_PLACES.has(key)) continue;
    for (const { key: known, wilaya } of WILAYA_KEYS) {
      const distance = editDistance(key, known, allowed);
      if (distance <= allowed && distance <= tolerance(known.length, alone)) consider(distance, { wilaya, commune: null });
    }
    for (const [known, communes] of COMMUNES_BY_KEY) {
      const distance = editDistance(key, known, allowed);
      if (distance <= allowed && distance <= tolerance(known.length, alone)) for (const commune of communes) consider(distance, { wilaya: commune.wilaya, commune });
    }
  }
  if (best.length === 0) return null;
  // A wilaya and its own commune of the same name («وهران» the city) are one place: the wilaya.
  const wilayas = new Set(best.map((option) => option.wilaya));
  if (wilayas.size === 1) {
    const wilaya = best[0].wilaya;
    const communes = best.filter((option) => option.commune);
    return best.some((option) => !option.commune) || communes.length !== 1 ? { kind: "wilaya", wilaya } : toCommune(wilaya, communes[0].commune!);
  }
  return best.length <= 4 ? { kind: "ambiguous", options: best } : null;
}

/**
 * The place a customer wrote, or null. `numbers`: a lone wilaya number in a
 * sentence counts («التوصيل ل 19»), for a message known to be about
 * delivery; elsewhere a bare number is a quantity or a size.
 */
export function findPlace(text: string, options: { numbers?: boolean } = {}): Place | null {
  const value = text.slice(0, 300);
  const wilaya = findWilaya(value);
  const communes = exactCommunes(value);
  // «Bab El Oued» is a commune of Algiers, not the wilaya of El Oued: a commune whose name holds the wilaya's.
  const wilayaKeys = WILAYA_KEYS.filter((entry) => entry.wilaya === wilaya).map((entry) => entry.key);
  const holding = communes.filter(
    (commune) => commune.wilaya !== wilaya && [commune.french, commune.arabic].map(placeKey).some((key) => wilayaKeys.some((known) => key !== known && key.includes(known)))
  );
  if (wilaya && holding.length === 0) {
    // "Bir El Djir, Oran": the commune when the wilaya is its own.
    const inside = communes.filter((commune) => commune.wilaya === wilaya && placeKey(commune.french) !== placeKey(wilayaList()[wilaya - 1].name.replace(/^\d+ - /, "")));
    return inside.length === 1 ? toCommune(wilaya, inside[0]) : { kind: "wilaya", wilaya };
  }
  if (holding.length > 0) communes.splice(0, communes.length, ...holding);
  if (communes.length > 0) {
    // The longest name written wins («عين البيضاء» over «البيضاء»); several wilayas share it: which one?
    const longest = Math.max(...communes.map((commune) => placeKey(commune.arabic).length));
    const named = communes.filter((commune) => placeKey(commune.arabic).length === longest || communes.length === 1);
    const wilayas = [...new Set(named.map((commune) => commune.wilaya))];
    if (wilayas.length === 1) return toCommune(wilayas[0], named[0]);
    return { kind: "ambiguous", options: named.map((commune) => ({ wilaya: commune.wilaya, commune })) };
  }
  if (options.numbers) {
    const numbers = [...new Set((normalizeDigitsOnly(value).match(/(?<!\d)\d{1,2}(?!\d)/g) ?? []).map(Number))].filter((n) => n >= 1 && n <= 58);
    if (numbers.length === 1) return { kind: "wilaya", wilaya: numbers[0] };
  }
  return closest(value);
}

function normalizeDigitsOnly(text: string): string {
  return text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

/** «سطيف» / "Sétif" for a wilaya number. */
export function wilayaName(wilaya: number, language: "ar" | "fr"): string {
  const entry = wilayaList()[wilaya - 1];
  if (!entry) return String(wilaya);
  return language === "ar" ? entry.arabic : entry.name.replace(/^\d+ - /, "");
}

/** The place as the customer reads it: «العلمة (سطيف)», «سطيف». */
export function placeName(place: Exclude<Place, { kind: "ambiguous" }>, language: "ar" | "fr"): string {
  const wilaya = wilayaName(place.wilaya, language);
  if (place.kind === "wilaya") return wilaya;
  const commune = language === "ar" ? place.commune.arabic : place.commune.french;
  return placeKey(commune) === placeKey(wilaya) ? wilaya : `${commune} (${wilaya})`;
}

/** The wilaya of a free text («16 - Alger», «سطيف»), as order drafts keep it. */
export function wilayaOf(text: string | null | undefined): number | null {
  return text ? (normalizeWilaya(text)?.number ?? null) : null;
}
