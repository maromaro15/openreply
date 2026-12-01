import { DIM_UNITS } from "../schema";
import { hashString, randomId } from "./ids";
import type { CardData, CardGroup, Dim, DimUnit, PhoneColour, PhoneProduct, PhoneState, SyncMark } from "./types";

export const TRASH_MS = 24 * 60 * 60 * 1000;

export const emptyState = (): PhoneState => ({ v: 1, items: [], opts: {}, seq: 0, trash: [], uploaded: {} });

const dim = (unit: DimUnit): Dim => ({ value: "", unit });

export function blankProduct(id: string, ac: number): PhoneProduct {
  return {
    id,
    ac,
    name: "",
    code: "",
    photos: [],
    price: "",
    priceUnit: "",
    length: dim("m"),
    width: dim("m"),
    availability: "",
    material: "",
    category: "",
    singleColour: false,
    colours: [],
    look: [],
    thickness: dim("mm"),
    sellBy: "",
    qtyPerUnit: "",
    wholesalePrice: "",
    wholesaleMin: "",
    places: [],
    water: "",
    heat: "",
    features: [],
    install: [],
    warranty: "",
    description: "",
    forWhom: "",
    comparison: "",
    faq: [],
    landingUrl: "",
    privateNote: "",
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readDim(v: unknown, fallback: DimUnit): Dim {
  if (!isObj(v)) return dim(fallback);
  const unit = (DIM_UNITS as readonly string[]).includes(str(v.unit)) ? (v.unit as DimUnit) : fallback;
  return { value: str(v.value), unit };
}

function readColour(v: unknown): PhoneColour | null {
  if (!isObj(v)) return null;
  return {
    id: str(v.id) || randomId(),
    code: str(v.code),
    name: str(v.name),
    hex: /^#[0-9a-f]{6}$/i.test(str(v.hex)) ? str(v.hex) : "",
    swatch: str(v.swatch),
    photos: strs(v.photos),
  };
}

/** The card of a product: what travels to the server, nothing that only this phone knows. */
export function cardOf(p: PhoneProduct): CardData {
  const { ac: _ac, sent: _sent, failed: _failed, sync: _sync, ...card } = p;
  void [_ac, _sent, _failed, _sync];
  return card;
}

const GROUPS: CardGroup[] = ["draft", "waiting", "approved"];

function readSync(v: unknown): SyncMark | undefined {
  if (!isObj(v) || typeof v.v !== "number") return undefined;
  const base = readProduct(v.base, 0);
  const mine = isObj(v.mine) && Object.keys(v.mine).length ? (v.mine as Partial<CardData>) : undefined;
  return {
    v: v.v,
    sentV: typeof v.sentV === "number" ? v.sentV : null,
    group: GROUPS.find((g) => g === v.group) ?? "draft",
    pending: v.pending === true || undefined,
    current: str(v.current) || undefined,
    base: base ? cardOf(base) : undefined,
    mine,
  };
}

/** Rebuilds a product from stored JSON, dropping anything of the wrong type. */
export function readProduct(v: unknown, fallbackAc: number): PhoneProduct | null {
  if (!isObj(v) || !/^[a-z0-9]{6,16}$/.test(str(v.id))) return null;
  const b = blankProduct(str(v.id), typeof v.ac === "number" ? v.ac : fallbackAc);
  const sent = isObj(v.sent) && typeof v.sent.hash === "string" ? v.sent : null;
  return {
    ...b,
    name: str(v.name),
    code: str(v.code),
    photos: strs(v.photos),
    price: str(v.price),
    priceUnit: str(v.priceUnit),
    length: readDim(v.length, "m"),
    width: readDim(v.width, "m"),
    availability: str(v.availability),
    material: str(v.material),
    category: str(v.category),
    singleColour: v.singleColour === true,
    colours: (Array.isArray(v.colours) ? v.colours : []).map(readColour).filter((c): c is PhoneColour => !!c),
    look: strs(v.look),
    thickness: readDim(v.thickness, "mm"),
    sellBy: str(v.sellBy),
    qtyPerUnit: str(v.qtyPerUnit),
    wholesalePrice: str(v.wholesalePrice),
    wholesaleMin: str(v.wholesaleMin),
    places: strs(v.places),
    water: str(v.water),
    heat: str(v.heat),
    features: strs(v.features),
    install: strs(v.install),
    warranty: str(v.warranty),
    description: str(v.description),
    forWhom: str(v.forWhom),
    comparison: str(v.comparison),
    faq: (Array.isArray(v.faq) ? v.faq : [])
      .filter(isObj)
      .map((q) => ({ question: str(q.question), answer: str(q.answer) })),
    landingUrl: str(v.landingUrl),
    privateNote: str(v.privateNote),
    failed: v.failed === true ? true : undefined,
    sync: readSync(v.sync),
    sent: sent
      ? {
          hash: str(sent.hash),
          status: (str(sent.status) || "created") as NonNullable<PhoneProduct["sent"]>["status"],
          code: typeof sent.code === "string" ? sent.code : null,
          at: typeof sent.at === "number" ? sent.at : 0,
        }
      : undefined,
  };
}

/** Reads what localStorage held. Anything unusable gives an empty state, never a throw. */
export function readState(raw: unknown): PhoneState {
  if (!isObj(raw) || !Array.isArray(raw.items)) return emptyState();
  const seen = new Set<string>();
  const items: PhoneProduct[] = [];
  raw.items.forEach((it, i) => {
    const p = readProduct(it, i + 1);
    if (p && !seen.has(p.id)) {
      seen.add(p.id);
      items.push(p);
    }
  });
  const opts: Record<string, string[]> = {};
  if (isObj(raw.opts)) for (const [k, v] of Object.entries(raw.opts)) opts[k] = strs(v);
  const uploaded: Record<string, string> = {};
  if (isObj(raw.uploaded)) for (const [k, v] of Object.entries(raw.uploaded)) if (typeof v === "string") uploaded[k] = v;
  const trash = (Array.isArray(raw.trash) ? raw.trash : []).filter(
    (t): t is [string, number] => Array.isArray(t) && typeof t[0] === "string" && typeof t[1] === "number",
  );
  return {
    v: 1,
    items,
    opts,
    seq: Math.max(typeof raw.seq === "number" ? raw.seq : 0, items.reduce((m, p) => Math.max(m, p.ac), 0)),
    trash,
    uploaded,
    pendingSendId: typeof raw.pendingSendId === "string" ? raw.pendingSendId : undefined,
    pendingSendAt: typeof raw.pendingSendAt === "number" ? raw.pendingSendAt : undefined,
  };
}

/** A new empty product at the end of the list. */
export function addProduct(s: PhoneState, id = randomId()): { state: PhoneState; product: PhoneProduct } {
  const seq = s.seq + 1;
  const product = blankProduct(id, seq);
  return { state: { ...s, seq, items: [...s.items, product] }, product };
}

/** A card of the shared list that this phone changed and the server has not got yet (or one it never saw). */
export const isUnsaved = (p: PhoneProduct): boolean => !p.sync || p.sync.base !== undefined;

export function updateProduct(s: PhoneState, id: string, patch: Partial<PhoneProduct>): PhoneState {
  return {
    ...s,
    items: s.items.map((p) => {
      if (p.id !== id) return p;
      // The first change since the server's version keeps that version aside: a merge compares with it.
      const sync = p.sync && !p.sync.base ? { ...p.sync, base: cardOf(p) } : p.sync;
      // Editing a product clears the "refused" mark: it is a new version.
      return { ...p, failed: undefined, sync, ...patch };
    }),
  };
}

/** A copy right after the original, with no code and no sent mark. Photo blobs are shared; the trash keeps them while either card uses them. */
export function duplicateProduct(s: PhoneState, id: string, suffix: string, newId = randomId()) {
  const i = s.items.findIndex((p) => p.id === id);
  if (i < 0) return { state: s, product: null };
  const seq = s.seq + 1;
  const src = s.items[i];
  const copy: PhoneProduct = {
    ...structuredClone(src),
    id: newId,
    ac: seq,
    code: "",
    name: `${src.name} ${suffix}`.trim(),
    sent: undefined,
    sync: undefined,
  };
  copy.colours = copy.colours.map((c) => ({ ...c, id: randomId() }));
  const items = [...s.items.slice(0, i + 1), copy, ...s.items.slice(i + 1)];
  return { state: { ...s, seq, items }, product: copy };
}

export function blobIdsOf(p: PhoneProduct): string[] {
  const ids = [...p.photos];
  for (const c of p.colours) {
    ids.push(...c.photos);
    if (c.swatch) ids.push(c.swatch);
  }
  return ids;
}

/** Puts blob ids in the trash (24 h undo window), skipping empty ones. */
export function trashBlobs(s: PhoneState, ids: string[], now: number): PhoneState {
  const fresh = new Set(ids.filter(Boolean));
  if (!fresh.size) return s;
  // A blob let go again after an undo gets a new 24 h, not what was left of the first.
  return { ...s, trash: [...s.trash.filter(([id]) => !fresh.has(id)), ...[...fresh].map((id): [string, number] => [id, now])] };
}

/** Removes a product; its blobs go to the trash so "undo" can bring it back whole. */
export function removeProduct(s: PhoneState, id: string, now: number): PhoneState {
  const p = s.items.find((x) => x.id === id);
  if (!p) return s;
  return trashBlobs({ ...s, items: s.items.filter((x) => x.id !== id) }, blobIdsOf(p), now);
}

/** Puts a removed product back at its old position. */
export function restoreProduct(s: PhoneState, p: PhoneProduct, index: number): PhoneState {
  if (s.items.some((x) => x.id === p.id)) return s;
  const items = [...s.items];
  // It was deleted from the shared list too: it comes back as a card the server never saw.
  items.splice(Math.min(index, items.length), 0, { ...p, sync: undefined });
  return { ...s, items };
}

export function addOption(s: PhoneState, field: string, value: string): PhoneState {
  const v = value.trim().slice(0, 60);
  if (!v) return s;
  const list = s.opts[field] ?? [];
  if (list.some((x) => x.toLowerCase() === v.toLowerCase())) return s;
  return { ...s, opts: { ...s.opts, [field]: [...list, v] } };
}

export function referencedBlobs(s: PhoneState): Set<string> {
  const r = new Set<string>();
  for (const p of s.items) blobIdsOf(p).forEach((id) => r.add(id));
  return r;
}

/**
 * Trash housekeeping. A trashed blob that is referenced again (undo, duplicate)
 * leaves the trash; one older than 24 h is deleted for good (`remove`), along
 * with its upload record.
 */
export function collectGarbage(s: PhoneState, now: number): { state: PhoneState; remove: string[] } {
  const refs = referencedBlobs(s);
  const remove: string[] = [];
  const trash = s.trash.filter(([id, t]) => {
    if (refs.has(id)) return false;
    if (now - t > TRASH_MS) {
      remove.push(id);
      return false;
    }
    return true;
  });
  if (!remove.length && trash.length === s.trash.length) return { state: s, remove };
  const uploaded = { ...s.uploaded };
  remove.forEach((id) => delete uploaded[id]);
  return { state: { ...s, trash, uploaded }, remove };
}

/** What counts as "changed since the last send": every field the server gets, nothing transient. */
const hashCache = new WeakMap<PhoneProduct, string>();
export function contentHash(p: PhoneProduct): string {
  // Products are replaced, never mutated, so the hash is cached by identity (typing in one does not rehash the rest).
  const hit = hashCache.get(p);
  if (hit) return hit;
  const h = hashString(JSON.stringify(cardOf(p)));
  hashCache.set(p, h);
  return h;
}

/** Sent at some point, from this phone or (on the shared list) from any. */
export const wasSent = (p: PhoneProduct): boolean => !!p.sent || (p.sync?.sentV ?? null) !== null;

export function needsSending(p: PhoneProduct): boolean {
  // Not on the shared list: this phone's own record of what it sent.
  if (!p.sync) return p.sent?.hash !== contentHash(p);
  if (p.sync.base) return true;
  // On the list: whatever was saved after the last send. A card read from a live product that nobody touched (0) has nothing to send.
  return p.sync.sentV === null ? p.sync.v > 0 : p.sync.v > p.sync.sentV;
}
