"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isServerPhoto } from "@/lib/catalog/intake/client/ids";
import { PhotoDb } from "@/lib/catalog/intake/client/photo-db";
import { loadState, photoDbName, saveState, stateKeyName, type SaveResult } from "@/lib/catalog/intake/client/persist";
import { collectGarbage, readState, referencedBlobs, trashBlobs } from "@/lib/catalog/intake/client/state";
import type { PhoneState } from "@/lib/catalog/intake/client/types";

export type CatalogStore = {
  /** null until the phone's saved state has been read. */
  state: PhoneState | null;
  /** Changes the state: the new value is saved shortly after (250 ms), and at once when the page is hidden. */
  update: (fn: (s: PhoneState) => PhoneState) => void;
  /** The state as of right now (also between renders). */
  read: () => PhoneState;
  /** Saves immediately. */
  flush: () => void;
  saveStatus: SaveResult;
  photos: PhotoDb;
  /** True when photos could not be written to IndexedDB. */
  photoDbDegraded: boolean;
  markPhotoDbDegraded: () => void;
  /** Photos the product cards refer to that are no longer on this phone. */
  missing: ReadonlySet<string>;
  /** Looks again at which photos are on the phone. */
  refreshMissing: () => void;
};

const NONE: ReadonlySet<string> = new Set();

/**
 * The phone-side store: state in localStorage (debounced, flushed on pagehide
 * and when the tab is hidden), photos in IndexedDB. `storageKey` names both;
 * it comes from the link's id, so a new token for the same brand keeps the
 * work. When another tab writes the state, this tab adopts it.
 */
export function useCatalogStore(storageKey: string): CatalogStore {
  const [key] = useState(() => storageKey);
  const [photos] = useState(() => new PhotoDb(photoDbName(key)));
  const [state, setState] = useState<PhoneState | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveResult>("ok");
  const [photoDbDegraded, setDegraded] = useState(false);
  const [missing, setMissing] = useState<ReadonlySet<string>>(NONE);
  const ref = useRef<PhoneState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!ref.current || !dirty.current) return;
    dirty.current = false;
    const r = saveState(key, ref.current);
    setSaveStatus(r);
    if (r !== "ok") dirty.current = true;
  }, [key]);

  const refreshMissing = useCallback(() => {
    // A failed read says nothing about the photos: keep what was known.
    photos.keys().then(
      (keys) => {
        const have = new Set(keys);
        if (!ref.current) return;
        // A photo that came with the shared list lives on the server, not here.
        const gone = [...referencedBlobs(ref.current)].filter((id) => !have.has(id) && !isServerPhoto(id));
        setMissing(gone.length ? new Set(gone) : NONE);
      },
      () => {},
    );
  }, [photos]);

  useEffect(() => {
    const loaded = loadState(key);
    const { state: clean, remove } = collectGarbage(loaded, Date.now());
    remove.forEach((id) => void photos.del(id));
    ref.current = clean;
    dirty.current = clean !== loaded;
    // One-time hydration from localStorage: the server cannot read it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(clean);
    if (dirty.current) flush();
    // Photos stored but referenced by nothing (a colour studio left half way) get the same 24 h grace, then go.
    void photos.keys().then(
      (keys) => {
        const seen = new Set([...referencedBlobs(clean), ...clean.trash.map(([id]) => id)]);
        const stray = keys.filter((k) => !seen.has(k));
        if (stray.length && ref.current) {
          ref.current = trashBlobs(ref.current, stray, Date.now());
          dirty.current = true;
          setState(ref.current);
          flush();
        }
        refreshMissing();
      },
      () => {},
    );
    const hide = () => document.visibilityState === "hidden" && flush();
    // Another tab of this link wrote: take its state instead of overwriting it with ours.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== stateKeyName(key) || e.storageArea !== localStorage || !e.newValue) return;
      try {
        const next = readState(JSON.parse(e.newValue));
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        dirty.current = false;
        ref.current = next;
        setState(next);
        refreshMissing();
      } catch {}
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, [key, photos, flush, refreshMissing]);

  const update = useCallback(
    (fn: (s: PhoneState) => PhoneState) => {
      if (!ref.current) return;
      const next = fn(ref.current);
      if (next === ref.current) return;
      ref.current = next;
      dirty.current = true;
      setState(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 250);
    },
    [flush],
  );

  const read = useCallback(() => ref.current as PhoneState, []);
  const markPhotoDbDegraded = useCallback(() => setDegraded(true), []);

  return useMemo(
    () => ({ state, update, read, flush, saveStatus, photos, photoDbDegraded, markPhotoDbDegraded, missing, refreshMissing }),
    [state, update, read, flush, saveStatus, photos, photoDbDegraded, markPhotoDbDegraded, missing, refreshMissing],
  );
}
