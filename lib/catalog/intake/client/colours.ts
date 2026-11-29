import { normalizeCode } from "@/lib/catalog/codes";
import { randomId } from "./ids";
import type { PhoneColour, PhoneProduct } from "./types";

/** What the colour studio is editing. `index` -1 is a colour not added yet. */
export type ColourDraft = {
  index: number;
  code: string;
  name: string;
  hex: string;
  swatch: string;
  photos: string[];
  /** Blob ids the shop owner let go of while editing (old swatch, removed photos). */
  removed: string[];
};

export function draftOf(colours: PhoneColour[], index: number): ColourDraft {
  const c = index >= 0 ? colours[index] : undefined;
  return { index, code: c?.code ?? "", name: c?.name ?? "", hex: c?.hex ?? "", swatch: c?.swatch ?? "", photos: [...(c?.photos ?? [])], removed: [] };
}

export const hasSample = (d: Pick<ColourDraft, "swatch" | "hex">): boolean => !!(d.swatch || d.hex);

/** A colour with neither a code nor a name is never saved, whatever else it holds. */
export const isEmptyDraft = (d: ColourDraft): boolean => !d.code.trim() && !d.name.trim();

/** Codes are compared without case, as the payload does. */
export function isDuplicateCode(colours: PhoneColour[], index: number, code: string): boolean {
  const c = code.trim().toLowerCase();
  return !!c && colours.some((x, j) => j !== index && x.code.trim().toLowerCase() === c);
}

/** The name ("" when it has none) of another product of the list that already holds this colour code, or null. */
export function otherHolderOf(items: Pick<PhoneProduct, "id" | "name" | "colours">[], productId: string, code: string): string | null {
  const key = normalizeCode(code);
  if (!key) return null;
  const holder = items.find((p) => p.id !== productId && p.colours.some((c) => normalizeCode(c.code) === key));
  return holder ? holder.name.trim() : null;
}

/**
 * Colour codes that more than one product of the list holds, with those
 * products' names. Compared as the server and the bot compare codes
 * ("88-01" is "8801"): a buyer who writes such a code could mean either.
 */
export function sharedColourCodes(items: Pick<PhoneProduct, "id" | "name" | "colours">[]): { code: string; products: string[] }[] {
  const byKey = new Map<string, { code: string; ids: Set<string>; products: string[] }>();
  for (const p of items) {
    for (const c of p.colours) {
      const key = normalizeCode(c.code);
      if (!key) continue;
      const hit = byKey.get(key) ?? { code: c.code.trim(), ids: new Set<string>(), products: [] };
      if (!hit.ids.has(p.id)) {
        hit.ids.add(p.id);
        hit.products.push(p.name.trim());
      }
      byKey.set(key, hit);
    }
  }
  return [...byKey.values()].filter((hit) => hit.ids.size > 1).map(({ code, products }) => ({ code, products }));
}

/** Blobs the draft made that the saved colour does not hold: nothing refers to them once the draft is thrown away. */
export function discardedBlobs(original: ColourDraft, d: ColourDraft): string[] {
  const had = new Set([original.swatch, ...original.photos]);
  return [...new Set([d.swatch, ...d.photos, ...d.removed])].filter((id) => id && !had.has(id));
}

/** The colours with the draft saved (added or replaced), and the blobs to put in the trash. */
export function applyDraft(colours: PhoneColour[], d: ColourDraft): { colours: PhoneColour[]; trash: string[]; index: number } {
  const next: PhoneColour = {
    id: d.index >= 0 ? colours[d.index].id : randomId(),
    code: d.code.trim(),
    name: d.name.trim(),
    hex: d.hex,
    swatch: d.swatch,
    photos: [...d.photos],
  };
  const list = [...colours];
  let index = d.index;
  if (index >= 0) list[index] = next;
  else {
    list.push(next);
    index = list.length - 1;
  }
  const keep = new Set([next.swatch, ...next.photos]);
  return { colours: list, trash: d.removed.filter((id) => id && !keep.has(id)), index };
}

/** The next colour after `index` still lacking a sample or a name, or -1. */
export function nextIncompleteColour(colours: PhoneColour[], index: number): number {
  if (index < 0) return -1;
  for (let j = index + 1; j < colours.length; j++) if (!(colours[j].swatch || colours[j].hex) || !colours[j].name.trim()) return j;
  return -1;
}
