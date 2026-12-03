/**
 * The phone's side of the shared list: how a card of the server and this
 * phone's own version of it become one. Pure.
 *
 * Two people may change the same card. What each changed is found by comparing
 * with the version both started from (`base`): a field only one of them
 * changed takes that change; photos, colours, choices and questions add up; a
 * field both changed keeps the other person's value in the card and this
 * phone's aside (`mine`), until the person here chooses.
 */
import { INTAKE_LIMITS } from "../schema";
import { serverPhotoId } from "./ids";
import { blankProduct, blobIdsOf, cardOf, isUnsaved, trashBlobs } from "./state";
import type { CardData, PhoneColour, PhoneFaq, PhoneProduct, PhoneState, SharedCard, SyncMark } from "./types";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The card with the server's photo ids, or null while one of its photos is not uploaded yet. */
export function toWire(p: PhoneProduct, uploaded: Record<string, string>): CardData | null {
  let missing = false;
  const ref = (id: string) => {
    const known = serverPhotoId(id, uploaded);
    if (!known) missing = true;
    return known ?? "";
  };
  const card = cardOf(p);
  const data: CardData = {
    ...card,
    photos: card.photos.map(ref),
    colours: card.colours.map((c) => ({
      ...c,
      // As in a send: a colour with photos is shown by its first photo, its crop stays on the phone.
      swatch: c.swatch && c.photos.length === 0 ? ref(c.swatch) : "",
      photos: c.photos.map(ref),
    })),
  };
  return missing ? null : data;
}

/** A card of the server with this phone's own id for every photo it holds itself, so one photo is one id here. */
export function fromWire(data: CardData, uploaded: Record<string, string>): CardData {
  const mineOf = new Map(Object.entries(uploaded).map(([blobId, publicId]) => [publicId, blobId]));
  const ref = (id: string) => mineOf.get(id) ?? id;
  return {
    ...data,
    photos: data.photos.map(ref),
    colours: data.colours.map((c) => ({ ...c, swatch: c.swatch ? ref(c.swatch) : "", photos: c.photos.map(ref) })),
  };
}

/** What they have, plus what I added, minus what I took out. */
function mergeSet(base: string[], mine: string[], theirs: string[], max: number): string[] {
  const added = mine.filter((x) => !base.includes(x) && !theirs.includes(x));
  const removed = new Set(base.filter((x) => !mine.includes(x)));
  return [...theirs.filter((x) => !removed.has(x)), ...added].slice(0, max);
}

/** The same for a list of rows that have a key (a colour's code, a question's text); a row both hold is merged by `both`. */
function mergeRows<T>(base: T[], mine: T[], theirs: T[], key: (row: T) => string, both: (b: T | undefined, m: T, t: T) => T, max: number): T[] {
  const find = (rows: T[], k: string) => rows.find((row) => key(row) === k);
  const out = theirs.flatMap((t) => {
    const k = key(t);
    const m = find(mine, k);
    // Mine no longer has it and the starting version did: I took it out.
    if (!m) return find(base, k) ? [] : [t];
    return [both(find(base, k), m, t)];
  });
  for (const m of mine) {
    const k = key(m);
    if (!find(theirs, k) && !find(base, k)) out.push(m);
  }
  return out.slice(0, max);
}

const colourKey = (c: PhoneColour) => (c.code.trim() || c.name.trim()).toLowerCase() || c.id;
const faqKey = (q: PhoneFaq) => q.question.trim().toLowerCase();
/** Inside one row, my change wins: the row is small and both are looking at the same thing. */
const pick = <T,>(b: T | undefined, m: T, t: T): T => (b !== undefined && same(b, m) ? t : m);

const SETS = ["photos", "look", "places", "features", "install"] as const;
const SET_MAX: Record<(typeof SETS)[number], number> = { photos: INTAKE_LIMITS.photosPerProduct, look: 12, places: 15, features: 20, install: 10 };

/**
 * `mine` and `theirs` as one card, both started from `base` (a blank card when
 * this phone's card was never on the list). `kept` holds my value of every
 * field both changed: the card itself carries theirs.
 */
export function mergeCards(base: CardData | undefined, mine: CardData, theirs: CardData): { merged: CardData; kept: Partial<CardData> } {
  const b = base ?? cardOf(blankProduct(mine.id, 0));
  const out: Record<string, unknown> = { ...theirs };
  const kept: Record<string, unknown> = {};
  for (const key of Object.keys(mine) as (keyof CardData)[]) {
    if (key === "id") continue;
    if (key === "colours") {
      out.colours = mergeRows(b.colours, mine.colours, theirs.colours, colourKey, (cb, m, t) => ({
        id: t.id,
        code: pick(cb?.code, m.code, t.code),
        name: pick(cb?.name, m.name, t.name),
        hex: pick(cb?.hex, m.hex, t.hex),
        swatch: pick(cb?.swatch, m.swatch, t.swatch),
        photos: mergeSet(cb?.photos ?? [], m.photos, t.photos, INTAKE_LIMITS.photosPerColour),
      }), INTAKE_LIMITS.coloursPerProduct);
    } else if (key === "faq") {
      out.faq = mergeRows(b.faq, mine.faq, theirs.faq, faqKey, (qb, m, t) => ({ question: t.question, answer: pick(qb?.answer, m.answer, t.answer) }), INTAKE_LIMITS.faqPerProduct);
    } else if ((SETS as readonly string[]).includes(key)) {
      const k = key as (typeof SETS)[number];
      out[k] = mergeSet(b[k], mine[k], theirs[k], SET_MAX[k]);
    } else if (!same(mine[key], b[key]) && !same(mine[key], theirs[key])) {
      // I changed it. They did not: mine. They did too, differently: theirs stays, mine waits for a choice.
      if (same(theirs[key], b[key])) out[key] = mine[key];
      else kept[key] = mine[key];
    }
  }
  return { merged: out as CardData, kept: kept as Partial<CardData> };
}

const metaOf = (card: Pick<SharedCard, "version" | "sentVersion" | "group" | "pending" | "current">): SyncMark => ({
  v: card.version,
  sentV: card.sentVersion,
  group: card.group,
  pending: card.pending || undefined,
  current: card.current,
});

/** This phone's card after the server said how the card stands now. */
export function adoptCard(p: PhoneProduct, card: SharedCard, uploaded: Record<string, string>): PhoneProduct {
  const theirs = fromWire(card.data, uploaded);
  const meta = metaOf(card);
  if (p.sync && !p.sync.base) {
    // Nothing of my own: the server's card is the card.
    if (p.sync.v === card.version) return same(p.sync, { ...meta, mine: p.sync.mine }) ? p : { ...p, sync: { ...meta, mine: p.sync.mine } };
    return { ...p, ...theirs, sync: { ...meta, mine: p.sync.mine } };
  }
  // My changes are built on this very version: they only have to be saved.
  if (p.sync && p.sync.v === card.version) return { ...p, sync: { ...meta, base: p.sync.base, mine: p.sync.mine } };
  const { merged, kept } = mergeCards(p.sync?.base, cardOf(p), theirs);
  const mine = { ...p.sync?.mine, ...kept };
  return {
    ...p,
    ...merged,
    sync: { ...meta, base: same(merged, theirs) ? undefined : theirs, mine: Object.keys(mine).length ? mine : undefined },
  };
}

/**
 * The phone's list after reading the server's. Cards this phone never showed
 * the server stay (they are saved next); a card the list no longer has is gone,
 * unless this phone has changes on it, which make it a new card.
 */
export function applyList(s: PhoneState, cards: SharedCard[], now: number): PhoneState {
  const left = new Map(cards.map((card) => [card.clientId, card]));
  const gone: string[] = [];
  let seq = s.seq;
  const items: PhoneProduct[] = [];
  for (const p of s.items) {
    const card = left.get(p.id);
    left.delete(p.id);
    if (card) items.push(adoptCard(p, card, s.uploaded));
    else if (!p.sync) items.push(p);
    else if (isUnsaved(p)) items.push({ ...p, sync: undefined });
    else gone.push(...blobIdsOf(p));
  }
  for (const card of left.values()) {
    seq += 1;
    items.push({ ...blankProduct(card.clientId, seq), ...fromWire(card.data, s.uploaded), sync: metaOf(card) });
  }
  const unchanged = items.length === s.items.length && items.every((p, i) => p === s.items[i]);
  return unchanged ? s : trashBlobs({ ...s, seq, items }, gone, now);
}

/** After the server took this phone's card as version `version`. `saved` is what was sent: typing may have gone on since. */
export function markSaved(p: PhoneProduct, saved: CardData, version: number, uploaded: Record<string, string>): PhoneProduct {
  const sync: SyncMark = { v: version, sentV: p.sync?.sentV ?? null, group: p.sync?.group ?? "draft", pending: p.sync?.pending, current: p.sync?.current, mine: p.sync?.mine };
  const now = toWire(p, uploaded);
  return { ...p, sync: now && same(now, saved) ? sync : { ...sync, base: fromWire(saved, uploaded) } };
}

/** The person chose, for one field both changed: `take` "mine" puts this phone's value back as a new change. */
export function settleField(p: PhoneProduct, field: keyof CardData, take: "mine" | "theirs"): PhoneProduct {
  if (!p.sync?.mine || !(field in p.sync.mine)) return p;
  const { [field]: value, ...rest } = p.sync.mine;
  const mine = Object.keys(rest).length ? rest : undefined;
  if (take === "theirs") return { ...p, sync: { ...p.sync, mine } };
  return { ...p, [field]: value, sync: { ...p.sync, mine, base: p.sync.base ?? cardOf(p) } };
}
