import { describe, expect, it } from "vitest";
import { nameKey } from "@/lib/catalog/codes";
import { toSend } from "@/lib/catalog/intake/client/completeness";
import type { Env } from "@/lib/catalog/intake/client/request";
import { adoptCard, applyList, fromWire, mergeCards, settleField, toWire } from "@/lib/catalog/intake/client/shared";
import { addProduct, blankProduct, cardOf, emptyState, isUnsaved, needsSending, readState, updateProduct } from "@/lib/catalog/intake/client/state";
import { givePin, pullList, pushAll, pushCard, type SyncDeps } from "@/lib/catalog/intake/client/sync";
import type { CardData, PhoneState, SharedCard } from "@/lib/catalog/intake/client/types";

const pid = (c: string) => c.repeat(32);
const card = (id: string, fields: Partial<CardData> = {}): CardData => ({ ...cardOf(blankProduct(id, 0)), name: `Product ${id}`, ...fields });
const shared = (id: string, version: number, fields: Partial<CardData> = {}, extra: Partial<SharedCard> = {}): SharedCard => ({
  clientId: id,
  version,
  sentVersion: null,
  group: "draft",
  data: card(id, fields),
  ...extra,
});
const colour = (code: string, extra: Partial<CardData["colours"][number]> = {}) => ({ id: `c${code}`, code, name: "", hex: "", swatch: "", photos: [], ...extra });

describe("two people change one card", () => {
  const base = card("aaaaaa", { price: "6000", photos: [pid("a")], colours: [colour("24")], faq: [{ question: "يتغسل؟", answer: "" }] });

  it("takes both changes when they are in different fields", () => {
    const { merged, kept } = mergeCards(base, { ...base, price: "6200" }, { ...base, material: "pvc", photos: [pid("a"), pid("b")] });
    expect(merged).toMatchObject({ price: "6200", material: "pvc", photos: [pid("a"), pid("b")] });
    expect(kept).toEqual({});
  });

  it("adds photos, colours and questions up: one never erases the other", () => {
    const mine = { ...base, photos: [pid("a"), pid("m")], colours: [colour("24"), colour("64")], faq: [...base.faq, { question: "شحال الضمان؟", answer: "عام" }] };
    const theirs = { ...base, photos: [pid("a"), pid("t")], colours: [colour("24", { name: "رمادي" }), colour("52")], faq: [{ question: "يتغسل؟", answer: "إيه" }] };
    const { merged, kept } = mergeCards(base, mine, theirs);
    expect(merged.photos).toEqual([pid("a"), pid("t"), pid("m")]);
    expect(merged.colours.map((c) => `${c.code}:${c.name}`)).toEqual(["24:رمادي", "52:", "64:"]);
    expect(merged.faq).toEqual([{ question: "يتغسل؟", answer: "إيه" }, { question: "شحال الضمان؟", answer: "عام" }]);
    expect(kept).toEqual({});
  });

  it("keeps what I took out taken out, and what they took out too", () => {
    const start = { ...base, photos: [pid("a"), pid("b"), pid("c")], colours: [colour("24"), colour("64")] };
    const { merged } = mergeCards(start, { ...start, photos: [pid("a"), pid("c")], colours: [colour("64")] }, { ...start, photos: [pid("a"), pid("b")] });
    expect(merged.photos).toEqual([pid("a")]);
    expect(merged.colours.map((c) => c.code)).toEqual(["64"]);
  });

  it("never overwrites in silence when both changed the same field: theirs stays, mine waits for a choice", () => {
    const { merged, kept } = mergeCards(base, { ...base, price: "6200", width: { value: "1.06", unit: "m" } }, { ...base, price: "5900" });
    expect(merged.price).toBe("5900");
    expect(merged.width).toEqual({ value: "1.06", unit: "m" });
    expect(kept).toEqual({ price: "6200" });
    // The same value from both is no clash.
    expect(mergeCards(base, { ...base, price: "6200" }, { ...base, price: "6200" }).kept).toEqual({});
  });

  it("merges a card this phone never showed the server as if both started from a blank card", () => {
    const { merged, kept } = mergeCards(undefined, card("aaaaaa", { name: "بديل الرخام", price: "6000" }), card("aaaaaa", { name: "بديل الرخام", material: "pvc", price: "6200" }));
    expect(merged).toMatchObject({ name: "بديل الرخام", material: "pvc", price: "6200" });
    expect(kept).toEqual({ price: "6000" });
  });

  it("lets the person choose, and choosing mine is a new change to save", () => {
    const p = adoptCard({ ...blankProduct("aaaaaa", 1), ...base, price: "6200", sync: { v: 1, sentV: null, group: "draft", base } }, shared("aaaaaa", 2, { ...base, price: "5900" }), {});
    expect(p.price).toBe("5900");
    expect(p.sync).toMatchObject({ v: 2, mine: { price: "6200" } });
    expect(isUnsaved(p)).toBe(false);
    expect(settleField(p, "price", "theirs")).toMatchObject({ price: "5900", sync: { mine: undefined } });
    const chosen = settleField(p, "price", "mine");
    expect(chosen.price).toBe("6200");
    expect(chosen.sync?.mine).toBeUndefined();
    expect(isUnsaved(chosen)).toBe(true);
  });
});

describe("photo ids", () => {
  it("travel as the server's ids and come back as this phone's own", () => {
    const uploaded = { plocal00001: pid("x") };
    const p = { ...blankProduct("aaaaaa", 1), photos: ["plocal00001", pid("s")], colours: [colour("24", { swatch: "plocal00001" })] };
    const wire = toWire(p, uploaded)!;
    expect(wire.photos).toEqual([pid("x"), pid("s")]);
    expect(wire.colours[0].swatch).toBe(pid("x"));
    expect(fromWire(wire, uploaded).photos).toEqual(["plocal00001", pid("s")]);
    // A photo that is not uploaded yet: no card to save.
    expect(toWire({ ...p, photos: ["pnotyet0001"] }, uploaded)).toBeNull();
  });
});

describe("reading the list", () => {
  it("adds the server's cards, keeps this phone's own, and drops what was deleted elsewhere", () => {
    let s = addProduct(emptyState(), "local1").state;
    s = { ...s, items: [...s.items, { ...blankProduct("gone01", 2), sync: { v: 3, sentV: null, group: "draft" as const } }, { ...blankProduct("edited", 3), name: "mine", sync: { v: 1, sentV: null, group: "draft" as const, base: card("edited") } }], seq: 3 };
    const next = applyList(s, [shared("srv001", 2, { price: "100" }, { group: "approved", current: "السمك 3 مم" })], 0);
    expect(next.items.map((p) => p.id)).toEqual(["local1", "edited", "srv001"]);
    // A card with changes of its own that the list lost is a new card of this phone.
    expect(next.items[1].sync).toBeUndefined();
    expect(next.items[2]).toMatchObject({ price: "100", ac: 4, sync: { v: 2, group: "approved", current: "السمك 3 مم" } });
    // Reading the same list again changes nothing.
    const again = applyList(next, [shared("srv001", 2, { price: "100" }, { group: "approved", current: "السمك 3 مم" })], 0);
    expect(again.items[2]).toBe(next.items[2]);
  });

  it("knows what is left to send: a live product nobody touched has nothing, a card saved after the last send has", () => {
    const at = (v: number, sentV: number | null) => needsSending({ ...blankProduct("aaaaaa", 1), sync: { v, sentV, group: "approved" } });
    expect(at(0, null)).toBe(false);
    expect(at(1, null)).toBe(true);
    expect(at(2, 2)).toBe(false);
    expect(at(3, 2)).toBe(true);
  });

  it("keeps the version to merge with from the first change on, through a reload", () => {
    const s: PhoneState = { ...emptyState(), items: [{ ...blankProduct("aaaaaa", 1), price: "6000", sync: { v: 2, sentV: null, group: "draft" } }] };
    const edited = updateProduct(updateProduct(s, "aaaaaa", { price: "6100" }), "aaaaaa", { price: "6200" });
    expect(edited.items[0].sync?.base?.price).toBe("6000");
    const back = readState(JSON.parse(JSON.stringify(edited)));
    expect(back.items[0].sync).toMatchObject({ v: 2, base: { price: "6000" } });
    expect(back.items[0].price).toBe("6200");
  });
});

describe("the list's three parts", () => {
  it("keeps a product of the brand in its part while its edit waits, through the phone's storage", () => {
    const live = shared("aaaaaa", 2, {}, { group: "approved", sentVersion: 2, pending: true });
    const s = applyList(emptyState(), [live, shared("bbbbbb", 1, {}, { group: "waiting", sentVersion: 1 })], 0);
    expect(s.items.map((p) => [p.sync?.group, p.sync?.pending])).toEqual([["approved", true], ["waiting", undefined]]);
    expect(readState(JSON.parse(JSON.stringify(s))).items[0].sync).toMatchObject({ group: "approved", pending: true });
    // The review is over: the mark goes with the next read.
    expect(applyList(s, [{ ...live, pending: undefined }, shared("bbbbbb", 1, {}, { group: "waiting", sentVersion: 1 })], 0).items[0].sync?.pending).toBeUndefined();
  });

  it("sends everything that is ready and changed, or only the chosen ones of those", () => {
    const ready = { ...blankProduct("aaaaaa", 1), name: "A", photos: [pid("a")] };
    const other = { ...blankProduct("bbbbbb", 2), name: "B", photos: [pid("b")] };
    const noPhoto = { ...blankProduct("cccccc", 3), name: "C" };
    const items = [ready, other, noPhoto];
    expect(toSend(items).map((p) => p.id)).toEqual(["aaaaaa", "bbbbbb"]);
    expect(toSend(items, undefined, new Set(["bbbbbb", "cccccc"])).map((p) => p.id)).toEqual(["bbbbbb"]);
    // Nothing chosen is "everything": the callers decide what an empty choice means.
    expect(toSend(items, undefined, new Set())).toHaveLength(2);
  });

  it("reads two spellings of one name as the same product", () => {
    expect(nameKey(" بديل  ورق الجدران ")).toBe(nameKey("بديل ورق الجدرانْ"));
    expect(nameKey("ألواح PVC - 3D")).toBe(nameKey("الواح pvc 3d"));
    expect(nameKey("ستارة")).toBe(nameKey("ستاره"));
    expect(nameKey("بديل الرخام")).not.toBe(nameKey("بديل الخشب"));
    expect(nameKey(" - ")).toBe("");
  });
});

describe("talking to the server", () => {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  function phone(initial: PhoneState, script: (url: string, init: RequestInit) => Response) {
    let state = initial;
    const calls: { url: string; method: string; body: unknown; pass: string | null }[] = [];
    const env: Env = {
      fetch: async (url, init) => {
        const headers = new Headers(init.headers);
        calls.push({ url, method: init.method ?? "GET", body: typeof init.body === "string" ? JSON.parse(init.body) : init.body, pass: headers.get("x-catalog-pass") });
        return script(url, init);
      },
      sleep: (_ms, signal) => new Promise<void>((res) => signal?.addEventListener("abort", () => res())),
      isOnline: () => true,
      waitOnline: () => Promise.resolve(),
    };
    const deps: SyncDeps = {
      env,
      token: "tok",
      pass: "the-pass",
      read: () => state,
      update: (fn) => {
        state = fn(state);
      },
      getBlob: async (id) => (id === "plost000001" ? null : new Blob(["x"])),
      delays: [],
    };
    return { deps, calls, state: () => state };
  }

  it("gives the code and keeps the pass; a wrong one says how many tries are left", async () => {
    const ok = phone(emptyState(), () => json(200, { ok: true, pass: "abc" }));
    expect(await givePin(ok.deps.env, "tok", "123456")).toEqual({ ok: true, pass: "abc" });
    expect(ok.calls[0]).toMatchObject({ url: "/api/public/catalog/tok/pin", method: "POST", body: { pin: "123456" } });
    const wrong = phone(emptyState(), () => json(403, { error: "wrong_pin", left: 3 }));
    expect(await givePin(wrong.deps.env, "tok", "000000")).toMatchObject({ ok: false, failure: { code: "wrong_pin" }, left: 3 });
    const blocked = phone(emptyState(), () => json(429, { error: "pin_blocked" }, { "retry-after": "840" }));
    expect(await givePin(blocked.deps.env, "tok", "000000")).toMatchObject({ ok: false, failure: { code: "pin_blocked" }, waitSeconds: 840 });
  });

  it("uploads a card this phone holds: its photo first, then the card with the server's photo id", async () => {
    const start = updateProduct(addProduct(emptyState(), "mine01").state, "mine01", { name: "جديد", photos: ["plocal00001"] });
    const { deps, calls, state } = phone(start, (url) => (url.endsWith("/images") ? json(201, { id: pid("n") }) : json(200, { ok: true, version: 1 })));
    expect(await pushAll(deps)).toEqual({ saved: 1, held: 0, failure: null });
    expect(calls.map((c) => `${c.method} ${c.url.split("/tok/")[1]}`)).toEqual(["POST images", "PUT cards/mine01"]);
    expect(calls[1]).toMatchObject({ pass: "the-pass", body: { base: 0, data: { name: "جديد", photos: [pid("n")] } } });
    expect(state().items[0].sync).toMatchObject({ v: 1 });
    expect(isUnsaved(state().items[0])).toBe(false);
    // Nothing left: no request.
    expect(await pushAll(deps)).toEqual({ saved: 0, held: 0, failure: null });
    expect(calls).toHaveLength(2);
  });

  it("says a card it sent before the list existed was sent", async () => {
    const p = { ...blankProduct("old001", 1), name: "قديم" };
    const sentBefore = { ...p, sent: { hash: "", status: "created" as const, code: null, at: 1 } };
    const { contentHash } = await import("@/lib/catalog/intake/client/state");
    sentBefore.sent.hash = contentHash(sentBefore);
    const { deps, calls, state } = phone({ ...emptyState(), items: [sentBefore], seq: 1 }, () => json(200, { ok: true, version: 1 }));
    await pushAll(deps);
    expect(calls[0].body).toMatchObject({ base: 0, sent: true });
    expect(state().items[0].sync).toMatchObject({ v: 1, sentV: 1, group: "waiting" });
    expect(needsSending(state().items[0])).toBe(false);
  });

  it("merges when someone saved first, and saves the result on the new version", async () => {
    const base = card("both01", { price: "6000" });
    const start: PhoneState = { ...emptyState(), items: [{ ...blankProduct("both01", 1), ...base, material: "pvc", sync: { v: 1, sentV: null, group: "draft", base } }], seq: 1 };
    let n = 0;
    const { deps, calls, state } = phone(start, () => (n++ === 0 ? json(409, { error: "conflict", version: 2, data: card("both01", { price: "6200" }) }) : json(200, { ok: true, version: 3 })));
    expect(await pushCard(deps, "both01")).toBe("saved");
    expect(calls[1].body).toMatchObject({ base: 2, data: { price: "6200", material: "pvc" } });
    expect(state().items[0]).toMatchObject({ price: "6200", material: "pvc", sync: { v: 3 } });
  });

  it("holds back a card whose photo is gone from the phone, and stops on a refused pass", async () => {
    const lost = updateProduct(addProduct(emptyState(), "lost01").state, "lost01", { photos: ["plost000001"] });
    const a = phone(lost, () => json(500, {}));
    expect(await pushAll(a.deps)).toEqual({ saved: 0, held: 1, failure: null });
    expect(a.calls).toHaveLength(0);
    const b = phone(addProduct(addProduct(emptyState(), "one001").state, "two002").state, () => json(401, { error: "pin_required" }));
    expect((await pushAll(b.deps)).failure?.code).toBe("pin_required");
    expect(b.calls).toHaveLength(1);
  });

  it("reads the list with the pass, dropping an entry that is not a card", async () => {
    const { deps, calls, state } = phone(emptyState(), () => json(200, { ok: true, cards: [shared("srv001", 1), { clientId: "bad", version: "x" }, null] }));
    expect(await pullList(deps)).toBeNull();
    expect(calls[0]).toMatchObject({ url: "/api/public/catalog/tok/list", pass: "the-pass" });
    expect(state().items.map((p) => p.id)).toEqual(["srv001"]);
  });
});
