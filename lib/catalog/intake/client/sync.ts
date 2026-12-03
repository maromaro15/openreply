/**
 * The phone's talk with the shared list: give the code, read the list, save a
 * card, delete a draft. Everything the phone learns goes into its own state at
 * once, so a closed page loses nothing: what did not reach the server is still
 * on the phone and is saved the next time.
 */
import { serverPhotoId } from "./ids";
import { neededBlobs } from "./payload";
import { requestJson, DEFAULT_DELAYS, type Env, type Failure } from "./request";
import { uploadTimeoutMs } from "./send";
import { adoptCard, applyList, markSaved, toWire } from "./shared";
import { cardOf, isUnsaved, needsSending, readProduct } from "./state";
import type { CardGroup, PhoneProduct, PhoneState, SharedCard } from "./types";

export type SyncDeps = {
  env: Env;
  token: string;
  /** What the phone got for the right code. */
  pass: string;
  read: () => PhoneState;
  update: (fn: (s: PhoneState) => PhoneState) => void;
  /** A photo (full size) from the phone's storage; null when it is gone. */
  getBlob: (id: string) => Promise<Blob | null>;
  signal?: AbortSignal;
  delays?: number[];
};

const api = (token: string, path: string) => `/api/public/catalog/${encodeURIComponent(token)}/${path}`;
const TIMEOUT_MS = 30_000;
const GROUPS: CardGroup[] = ["draft", "waiting", "approved"];

/** One card of the server's answer, or null when it is not what the server promises. */
export function parseCard(raw: unknown): SharedCard | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { clientId, version, sentVersion, group, pending, data, current } = raw as Record<string, unknown>;
  if (typeof clientId !== "string" || typeof version !== "number" || typeof data !== "object" || data === null) return null;
  const read = readProduct({ ...data, id: clientId }, 0);
  if (!read) return null;
  return {
    clientId,
    version,
    sentVersion: typeof sentVersion === "number" ? sentVersion : null,
    group: GROUPS.find((g) => g === group) ?? "draft",
    pending: pending === true || undefined,
    data: cardOf(read),
    current: typeof current === "string" && current ? current : undefined,
  };
}

export type PinOutcome = { ok: true; pass: string } | { ok: false; failure: Failure; left?: number; waitSeconds?: number };

/** Gives the six digits; the right ones come back as the pass to keep. */
export async function givePin(env: Env, token: string, pin: string, signal?: AbortSignal): Promise<PinOutcome> {
  let waitSeconds: number | undefined;
  const r = await requestJson(
    {
      ...env,
      fetch: async (url, init) => {
        const res = await env.fetch(url, init);
        waitSeconds = Number(res.headers.get("retry-after")) || undefined;
        return res;
      },
    },
    api(token, "pin"),
    () => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) }),
    { delays: [2000], timeoutMs: TIMEOUT_MS, signal },
  );
  if (r.ok) return typeof r.value.pass === "string" ? { ok: true, pass: r.value.pass } : { ok: false, failure: { code: "unknown" } };
  const left = typeof r.failure.body?.left === "number" ? r.failure.body.left : undefined;
  return { ok: false, failure: r.failure, left, waitSeconds };
}

/** Reads the list into the phone's state. Null when it went well. */
export async function pullList(d: SyncDeps): Promise<Failure | null> {
  const r = await requestJson(d.env, api(d.token, "list"), () => ({ method: "GET", headers: { "x-catalog-pass": d.pass } }), {
    delays: d.delays ?? DEFAULT_DELAYS,
    timeoutMs: TIMEOUT_MS,
    signal: d.signal,
  });
  if (!r.ok) return r.failure;
  if (!Array.isArray(r.value.cards)) return { code: "unknown" };
  const cards = r.value.cards.map(parseCard).filter((card): card is SharedCard => card !== null);
  d.update((s) => applyList(s, cards, Date.now()));
  return null;
}

const replace = (s: PhoneState, id: string, fn: (p: PhoneProduct) => PhoneProduct): PhoneState => ({
  ...s,
  items: s.items.map((p) => (p.id === id ? fn(p) : p)),
});

export type PushOutcome = "saved" | "nothing" | "held" | Failure;

/**
 * Saves one card of this phone: its photos first, then the card on the version
 * it was built on. When someone saved it since, the two are merged here and
 * the result is saved on the new version. "held": one of its photos is gone
 * from the phone or the server cannot read it, so the card waits for a new photo.
 */
export async function pushCard(d: SyncDeps, id: string): Promise<PushOutcome> {
  const delays = d.delays ?? DEFAULT_DELAYS;
  const find = () => d.read().items.find((p) => p.id === id);
  for (let round = 0; round < 4; round += 1) {
    const p = find();
    if (!p || !isUnsaved(p)) return round ? "saved" : "nothing";

    for (const blobId of neededBlobs(p)) {
      if (serverPhotoId(blobId, d.read().uploaded)) continue;
      let blob: Blob | null;
      try {
        blob = await d.getBlob(blobId);
      } catch {
        return { code: "storage" };
      }
      if (!blob) return "held";
      const photo = blob;
      const r = await requestJson(
        d.env,
        api(d.token, "images"),
        () => {
          const form = new FormData();
          form.append("file", photo, "photo.jpg");
          return { method: "POST", body: form };
        },
        { delays, timeoutMs: uploadTimeoutMs(photo.size), signal: d.signal },
      );
      if (!r.ok) {
        const code = r.failure.code;
        return code === "unreadable_image" || code === "not_an_image" || code === "too_large" ? "held" : r.failure;
      }
      const publicId = typeof r.value.id === "string" ? r.value.id : "";
      if (!publicId) return { code: "unknown" };
      d.update((s) => ({ ...s, uploaded: { ...s.uploaded, [blobId]: publicId } }));
    }

    const now = find();
    const data = now && toWire(now, d.read().uploaded);
    if (!now || !data) return "held";
    // A card this phone sent before the list existed says so, once: the list then knows it has nothing new to send.
    const sent = !now.sync && !!now.sent && !needsSending(now);
    const r = await requestJson(
      d.env,
      api(d.token, `cards/${id}`),
      () => ({
        method: "PUT",
        headers: { "content-type": "application/json", "x-catalog-pass": d.pass },
        body: JSON.stringify({ base: now.sync?.v ?? 0, data, ...(sent ? { sent: true } : {}) }),
        // The page may be closing: let the save finish.
        keepalive: true,
      }),
      { delays, timeoutMs: TIMEOUT_MS, signal: d.signal },
    );
    if (r.ok) {
      const version = typeof r.value.version === "number" ? r.value.version : 0;
      if (!version) return { code: "unknown" };
      d.update((s) =>
        replace(s, id, (x) => {
          const saved = markSaved(x, data, version, s.uploaded);
          return sent && saved.sync ? { ...saved, sync: { ...saved.sync, sentV: version, group: "waiting" } } : saved;
        }),
      );
      if (!isUnsaved(find() ?? now)) return "saved";
      continue;
    }
    if (r.failure.code !== "conflict") return r.failure;
    const theirs = parseCard({
      clientId: id,
      version: r.failure.body?.version,
      data: r.failure.body?.data,
      sentVersion: now.sync?.sentV ?? null,
      group: now.sync?.group ?? "draft",
      current: now.sync?.current,
    });
    if (!theirs) return { code: "unknown" };
    d.update((s) => replace(s, id, (x) => adoptCard(x, theirs, s.uploaded)));
  }
  // Someone saves faster than this phone can merge: the next round tries again.
  return { code: "busy" };
}

/** Saves every card that is not on the server as this phone has it. Stops at the first failure that is not one card's own. */
export async function pushAll(d: SyncDeps): Promise<{ saved: number; held: number; failure: Failure | null }> {
  let saved = 0;
  let held = 0;
  let failure: Failure | null = null;
  for (const { id } of d.read().items.filter(isUnsaved)) {
    if (d.signal?.aborted) return { saved, held, failure: { code: "cancelled" } };
    const out = await pushCard(d, id);
    if (out === "saved") saved += 1;
    else if (out === "held") held += 1;
    else if (out !== "nothing") {
      failure = out;
      // The card itself was refused: the others may still go.
      if (out.code !== "invalid" && out.code !== "too_large") break;
    }
  }
  return { saved, held, failure };
}

/** Deletes a draft from the shared list. "sent": it is not the link's to delete. */
export async function deleteCard(d: SyncDeps, id: string): Promise<"deleted" | Failure> {
  const r = await requestJson(d.env, api(d.token, `cards/${id}`), () => ({ method: "DELETE", headers: { "x-catalog-pass": d.pass } }), {
    delays: [2000],
    timeoutMs: TIMEOUT_MS,
    signal: d.signal,
  });
  return r.ok ? "deleted" : r.failure;
}
