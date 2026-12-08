"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserEnv } from "@/lib/catalog/intake/client/browser-env";
import type { Failure } from "@/lib/catalog/intake/client/request";
import { isUnsaved } from "@/lib/catalog/intake/client/state";
import { deleteCard, givePin, pullList, pushAll, type PinOutcome, type SyncDeps } from "@/lib/catalog/intake/client/sync";
import type { CatalogStore } from "./use-catalog-store";

export type Shared = {
  /** "off": the link has no shared list (it only sends). "wait": not known yet. "pin": the code is asked first. "on": the list is live. */
  mode: "off" | "wait" | "pin" | "on";
  /** The list was read at least once on this page. */
  ready: boolean;
  /** Why the last read or save did not go through; null when all is well. */
  trouble: Failure["code"] | null;
  /** Products this phone held that the first save put on the list (said once). */
  imported: number;
  /** The brand changed the code since this phone gave it. */
  pinChanged: boolean;
  enter: (pin: string) => Promise<PinOutcome>;
  /** Reads the list again, then saves what is left. */
  refresh: () => Promise<void>;
  /** Saves everything now; true when nothing is left unsaved. */
  flush: () => Promise<boolean>;
  /** Deletes a draft from the list. False when it could not be (it was sent, or the server did not answer). */
  remove: (id: string) => Promise<boolean>;
};

/** How long after the last keystroke a card is saved. */
const SAVE_AFTER_MS = 1000;
const RETRY_AFTER_MS = 20_000;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/**
 * The shared list of a link that has a code: asks the code once per phone,
 * reads the list when the page opens and when it comes back to the front, and
 * saves each card a second after the last change (and when the page is
 * hidden). What cannot be saved stays on the phone and is tried again.
 */
export function useShared(store: CatalogStore, token: string, storageKey: string, enabled: boolean): Shared {
  const passKey = `ci:${storageKey}:pass`;
  // undefined: not read from the phone yet.
  const [pass, setPass] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [trouble, setTrouble] = useState<Failure["code"] | null>(null);
  const [imported, setImported] = useState(0);
  const [pinChanged, setPinChanged] = useState(false);
  const seen = useRef(false);
  const busy = useRef(false);
  const again = useRef<{ pull: boolean } | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loaded = store.state !== null;
  // These four never change while the page lives (the store object itself does, at every keystroke).
  const { read: readState, update, flush: saveLocal, photos } = store;

  useEffect(() => {
    // The pass can only be read in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (enabled) setPass(read(passKey));
  }, [enabled, passKey]);

  const deps = useCallback(
    (): SyncDeps | null =>
      pass
        ? { env: browserEnv(), token, pass, read: readState, update, getBlob: async (id) => (await photos.get(id))?.full ?? null }
        : null,
    [pass, token, readState, update, photos],
  );

  /** One round at a time: read (when asked), then save. A round asked for meanwhile runs right after. */
  const round = useCallback(
    async (pull: boolean): Promise<void> => {
      if (busy.current) {
        again.current = { pull: pull || !!again.current?.pull };
        return;
      }
      const d = deps();
      if (!d) return;
      busy.current = true;
      if (retry.current) clearTimeout(retry.current);
      retry.current = null;
      try {
        for (let next: { pull: boolean } | null = { pull }; next; next = again.current) {
          again.current = null;
          let failure: Failure | null = null;
          // Counted before the first read: what this phone held and the list never saw.
          const own = next.pull && !seen.current ? d.read().items.filter((p) => !p.sync).length : 0;
          if (next.pull) failure = await pullList(d);
          if (!failure) {
            if (next.pull) {
              seen.current = true;
              setReady(true);
            }
            const out = await pushAll(d);
            failure = out.failure;
            if (own && out.saved) {
              setImported(Math.min(own, out.saved));
              // Their place on the list (waiting, approved) is the server's to say.
              failure ??= await pullList(d);
            }
          }
          saveLocal();
          if (failure?.code === "pin_required") {
            try {
              localStorage.removeItem(passKey);
            } catch {}
            setPinChanged(true);
            setPass(null);
            return;
          }
          setTrouble(failure && failure.code !== "cancelled" ? failure.code : null);
          if (failure && !again.current) retry.current = setTimeout(() => void round(true), RETRY_AFTER_MS);
        }
      } finally {
        busy.current = false;
      }
    },
    [deps, saveLocal, passKey],
  );

  // When the list comes on (the page opened with the pass, or the code was just given), and whenever the page comes back.
  useEffect(() => {
    if (!pass || !loaded) return;
    void round(true);
    // Back to the front: read what the others did. Hidden: save now, the page may not come back.
    const turned = () => void round(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", turned);
    return () => {
      document.removeEventListener("visibilitychange", turned);
      if (retry.current) clearTimeout(retry.current);
    };
  }, [pass, loaded, round]);

  // A second after the last change, what changed is saved.
  const unsaved = useMemo(() => (pass && ready ? (store.state?.items.filter(isUnsaved).length ?? 0) : 0), [pass, ready, store.state]);
  const stamp = store.state?.items;
  useEffect(() => {
    if (!unsaved) return;
    const timer = setTimeout(() => void round(false), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [unsaved, stamp, round]);

  const enter = useCallback(
    async (pin: string) => {
      const out = await givePin(browserEnv(), token, pin);
      if (out.ok) {
        try {
          localStorage.setItem(passKey, out.pass);
        } catch {}
        setPinChanged(false);
        setPass(out.pass);
      }
      return out;
    },
    [token, passKey],
  );

  const refresh = useCallback(() => round(true), [round]);

  const flush = useCallback(async () => {
    // A round already running is waited for by asking for one more and polling the flag: rounds are short.
    await round(false);
    for (let i = 0; busy.current && i < 600; i += 1) await new Promise((res) => setTimeout(res, 100));
    return !readState().items.some(isUnsaved);
  }, [round, readState]);

  const remove = useCallback(
    async (id: string) => {
      const d = deps();
      return !!d && (await deleteCard(d, id)) === "deleted";
    },
    [deps],
  );

  const mode: Shared["mode"] = !enabled ? "off" : pass === undefined ? "wait" : pass ? "on" : "pin";
  return useMemo(
    () => ({ mode, ready, trouble, imported, pinChanged, enter, refresh, flush, remove }),
    [mode, ready, trouble, imported, pinChanged, enter, refresh, flush, remove],
  );
}
