import type { IntakeResultStatus } from "../schema";
import { buildSubmitBody, blobsToUpload } from "./payload";
import { requestJson, DEFAULT_DELAYS, type Env, type Failure } from "./request";
import type { PhoneProduct } from "./types";

export type SendProgress =
  | { phase: "uploading"; done: number; total: number; product: string; waitMs?: number }
  | { phase: "submitting"; waitMs?: number };

export type SendDeps = {
  env: Env;
  token: string;
  locale: "ar" | "fr";
  sendId: string;
  /** Reads a photo (full size) from the phone's storage; null when it is gone. */
  getBlob: (id: string) => Promise<Blob | null>;
  /** The server ids known so far (blob id to server id). */
  getUploaded: () => Record<string, string>;
  /** Called after each photo reached the server, before the next one starts: persist it. */
  onUploaded: (blobId: string, publicId: string) => void;
  /** Called when the server says it no longer holds some photos: forget them. */
  onForget: (publicIds: string[]) => void;
  onProgress: (p: SendProgress) => void;
  /** On the shared list: the saved version of each card being sent, so the list knows what the send held. */
  versions?: Record<string, number>;
  signal?: AbortSignal;
  delays?: number[];
  timeoutMs?: number;
};

export type SendResult = { clientId: string; status: IntakeResultStatus; code: string | null };

export type SendOutcome =
  | { ok: true; results: SendResult[]; held: { clientId: string; reason: "lost_photo" }[] }
  | { ok: false; failure: Failure; held: { clientId: string; reason: "lost_photo" }[] };

/** 30 s plus 1 s per 5 KB (very slow data), at most 10 minutes. */
export const uploadTimeoutMs = (bytes: number): number => Math.min(600_000, 30_000 + Math.ceil(bytes / 5000) * 1000);
const SUBMIT_TIMEOUT_MS = 180_000;

/** The `results` of a submit answer, or null when the body is not what the server promises. */
export function parseResults(body: Record<string, unknown>): SendResult[] | null {
  if (body.ok !== true || !Array.isArray(body.results)) return null;
  const out: SendResult[] = [];
  for (const r of body.results) {
    if (!r || typeof r !== "object") return null;
    const { clientId, status, code } = r as Record<string, unknown>;
    if (typeof clientId !== "string" || typeof status !== "string") return null;
    out.push({ clientId, status: status as SendResult["status"], code: typeof code === "string" ? code : null });
  }
  return out;
}

const api = (token: string, path: string) => `/api/public/catalog/${encodeURIComponent(token)}/${path}`;

/**
 * Sends the given (ready, changed) products: photos first, one at a time,
 * then one submit. Progress is saved photo by photo through `onUploaded`, so
 * closing the page mid-way loses nothing and pressing send again resumes.
 */
export async function runSend(products: PhoneProduct[], d: SendDeps): Promise<SendOutcome> {
  const delays = d.delays ?? DEFAULT_DELAYS;
  const lost = new Set<string>(); // blob ids missing from the phone
  const heldIds = new Set<string>();

  const uploadAll = async (): Promise<Failure | null> => {
    const todo: { blobId: string; product: string }[] = [];
    const seen = new Set<string>();
    for (const p of products) {
      if (heldIds.has(p.id)) continue;
      for (const id of blobsToUpload(p, d.getUploaded())) {
        if (seen.has(id)) continue;
        seen.add(id);
        todo.push({ blobId: id, product: p.name });
      }
    }
    for (let i = 0; i < todo.length; i++) {
      const { blobId, product } = todo[i];
      d.onProgress({ phase: "uploading", done: i, total: todo.length, product });
      let blob: Blob | null;
      try {
        blob = await d.getBlob(blobId);
      } catch {
        // The phone's storage failed: that says nothing about the photo, so nothing is held back as lost.
        return { code: "storage" };
      }
      if (!blob) {
        lost.add(blobId);
        continue;
      }
      const r = await requestJson(
        d.env,
        api(d.token, "images"),
        () => {
          const form = new FormData();
          form.append("file", blob, "photo.jpg");
          return { method: "POST", body: form };
        },
        {
          delays,
          timeoutMs: d.timeoutMs ?? uploadTimeoutMs(blob.size),
          signal: d.signal,
          onWait: (w) => d.onProgress({ phase: "uploading", done: i, total: todo.length, product, waitMs: w.ms }),
        },
      );
      if (r.ok) {
        const id = typeof r.value.id === "string" ? r.value.id : "";
        if (!id) return { code: "unknown" };
        d.onUploaded(blobId, id);
        continue;
      }
      // A photo the server cannot read is the photo's problem: hold its products back, go on with the rest.
      if (r.failure.code === "unreadable_image" || r.failure.code === "not_an_image" || r.failure.code === "too_large") {
        lost.add(blobId);
        continue;
      }
      return r.failure;
    }
    d.onProgress({ phase: "uploading", done: todo.length, total: todo.length, product: "" });
    return null;
  };

  const markHeld = () => {
    for (const p of products) if (!heldIds.has(p.id) && [...lost].some((id) => p.photos.includes(id) || p.colours.some((c) => c.swatch === id || c.photos.includes(id)))) heldIds.add(p.id);
  };
  const heldList = () => [...heldIds].map((clientId) => ({ clientId, reason: "lost_photo" as const }));

  for (let round = 0; round < 2; round++) {
    const fail = await uploadAll();
    markHeld();
    if (fail) return { ok: false, failure: fail, held: heldList() };
    const sendable = products.filter((p) => !heldIds.has(p.id));
    if (!sendable.length) return { ok: true, results: [], held: heldList() };
    const body = buildSubmitBody(sendable, d.getUploaded(), d.sendId, d.locale);
    if (!body) return { ok: false, failure: { code: "unknown" }, held: heldList() };
    d.onProgress({ phase: "submitting" });
    const r = await requestJson(
      d.env,
      api(d.token, "submit"),
      () => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(d.versions ? { ...body, versions: d.versions } : body) }),
      { delays, timeoutMs: d.timeoutMs ?? SUBMIT_TIMEOUT_MS, signal: d.signal, onWait: (w) => d.onProgress({ phase: "submitting", waitMs: w.ms }) },
    );
    if (r.ok) {
      const results = parseResults(r.value);
      return results ? { ok: true, results, held: heldList() } : { ok: false, failure: { code: "unknown" }, held: heldList() };
    }
    // Too big a request body is not a "photo too heavy" problem.
    if (r.failure.code === "too_large") return { ok: false, failure: { ...r.failure, code: "submit_too_large" }, held: heldList() };
    if (r.failure.code === "missing_images" && round === 0) {
      const ids = Array.isArray(r.failure.body?.missing) ? (r.failure.body.missing as string[]) : [];
      d.onForget(ids);
      continue;
    }
    return { ok: false, failure: r.failure, held: heldList() };
  }
  return { ok: false, failure: { code: "missing_images" }, held: heldList() };
}
