"use client";

import { useCallback, useRef, useState } from "react";
import { toSend } from "@/lib/catalog/intake/client/completeness";
import { browserEnv } from "@/lib/catalog/intake/client/browser-env";
import { randomId } from "@/lib/catalog/intake/client/ids";
import type { Failure } from "@/lib/catalog/intake/client/request";
import { runSend, type SendProgress, type SendResult } from "@/lib/catalog/intake/client/send";
import { contentHash, isUnsaved } from "@/lib/catalog/intake/client/state";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import { useForm } from "./form-context";

export type SendRow = { id: string; name: string; status: SendResult["status"] | "lost"; code: string | null };
export type SendErrorCode = Failure["code"] | "none_sent";

export type SendUi =
  | { kind: "idle" }
  | { kind: "running"; progress: SendProgress | null; batch: { i: number; n: number } }
  | { kind: "done"; rows: SendRow[] }
  | { kind: "error"; code: SendErrorCode; rows: SendRow[] };

/** A send id older than this is not reused: a lost answer from days ago must not silence the alert for new products. */
export const SEND_ID_MAX_AGE_MS = 30 * 60 * 1000;

/** Sends what is ready and changed, or only the chosen ones of those (200 products per request): photos one at a time, then the products. Everything it learns is saved as it goes. */
export function useSend() {
  const { store, shared, token, lang } = useForm();
  const [ui, setUi] = useState<SendUi>({ kind: "idle" });
  const ctl = useRef<AbortController | null>(null);

  const start = useCallback(async (only?: string[]): Promise<boolean> => {
    if (ctl.current) return false;
    const c = new AbortController();
    ctl.current = c;
    // On the shared list a card is saved before it is sent, so the list knows which version the send held.
    if (shared.mode === "on") {
      setUi({ kind: "running", progress: null, batch: { i: 1, n: 1 } });
      await shared.flush();
    }
    const snap = store.read();
    const todo = toSend(snap.items, store.missing, only && new Set(only));
    if (!todo.length) {
      ctl.current = null;
      setUi({ kind: "idle" });
      return false;
    }
    // The saved version of each card (one still unsaved goes without: it stays "changed" until it is saved and sent again).
    const versions = Object.fromEntries(todo.flatMap((p) => (p.sync && !isUnsaved(p) && p.sync.v > 0 ? [[p.id, p.sync.v] as const] : [])));
    const hashes = new Map(todo.map((p) => [p.id, contentHash(p)]));
    const names = new Map(todo.map((p) => [p.id, p.name.trim()]));
    // One id per send, kept until it succeeds (and for 30 minutes): a retry after closing the page alerts the owner once.
    const now0 = Date.now();
    const reuse = snap.pendingSendId && snap.pendingSendAt !== undefined && now0 - snap.pendingSendAt < SEND_ID_MAX_AGE_MS;
    const sendId = reuse ? (snap.pendingSendId as string) : randomId(16);
    if (!reuse) store.update((s) => ({ ...s, pendingSendId: sendId, pendingSendAt: now0 }));
    store.flush();
    const batches: (typeof todo)[] = [];
    for (let i = 0; i < todo.length; i += INTAKE_LIMITS.productsPerSend) batches.push(todo.slice(i, i + INTAKE_LIMITS.productsPerSend));
    setUi({ kind: "running", progress: null, batch: { i: 1, n: batches.length } });
    const heldRows = (held: { clientId: string }[]): SendRow[] => held.map((h) => ({ id: h.clientId, name: names.get(h.clientId) ?? "", status: "lost", code: null }));
    const rows: SendRow[] = [];
    try {
      for (let b = 0; b < batches.length; b++) {
        const out = await runSend(batches[b], {
          env: browserEnv(),
          token,
          locale: lang,
          sendId,
          versions: shared.mode === "on" ? versions : undefined,
          signal: c.signal,
          getBlob: async (id) => (await store.photos.get(id))?.full ?? null,
          getUploaded: () => store.read().uploaded,
          onUploaded: (blobId, publicId) => {
            store.update((s) => ({ ...s, uploaded: { ...s.uploaded, [blobId]: publicId } }));
            store.flush();
          },
          onForget: (publicIds) =>
            store.update((s) => ({ ...s, uploaded: Object.fromEntries(Object.entries(s.uploaded).filter(([, v]) => !publicIds.includes(v))) })),
          onProgress: (progress) => setUi({ kind: "running", progress, batch: { i: b + 1, n: batches.length } }),
        });
        if (!out.ok) {
          setUi({ kind: "error", code: out.failure.code, rows: [...rows, ...heldRows(out.held)] });
          return false;
        }
        // This batch is in: mark it now, so a later batch failing loses nothing.
        const now = Date.now();
        store.update((s) => ({
          ...s,
          items: s.items.map((p) => {
            const r = out.results.find((x) => x.clientId === p.id);
            const hash = hashes.get(p.id);
            if (!r || !hash) return p;
            if (r.status === "failed") return { ...p, failed: true };
            const v = versions[p.id];
            // On the list: sent at this version, and (unless nothing changed) waiting for review. A product of the brand stays one: its edit waits.
            const waits = r.status === "unchanged" ? {} : p.sync?.group === "approved" ? { pending: true } : { group: "waiting" as const };
            const sync = p.sync && v !== undefined ? { ...p.sync, sentV: v, ...waits } : p.sync;
            return { ...p, failed: undefined, sync, sent: { hash, status: r.status, code: r.code, at: now } };
          }),
        }));
        store.flush();
        rows.push(...out.results.map((r) => ({ id: r.clientId, name: names.get(r.clientId) ?? "", status: r.status, code: r.code })), ...heldRows(out.held));
      }
      store.update((s) => ({ ...s, pendingSendId: undefined, pendingSendAt: undefined }));
      const ok = rows.some((r) => r.status !== "failed" && r.status !== "lost");
      if (ok) setUi({ kind: "done", rows });
      else setUi({ kind: "error", code: rows.some((r) => r.status === "failed") ? "invalid" : "none_sent", rows });
      return ok;
    } finally {
      ctl.current = null;
      store.flush();
      // Where each card stands now (waiting, a changed version…) is the server's to say.
      if (shared.mode === "on") void shared.refresh();
    }
  }, [store, shared, token, lang]);

  const stop = useCallback(() => ctl.current?.abort(), []);
  const reset = useCallback(() => setUi({ kind: "idle" }), []);
  return { ui, start, stop, reset };
}

export type Send = ReturnType<typeof useSend>;
