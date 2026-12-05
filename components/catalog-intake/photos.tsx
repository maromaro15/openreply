"use client";

import { useCallback, useEffect, useState } from "react";
import { isServerPhoto, randomId } from "@/lib/catalog/intake/client/ids";
import { prepPhoto } from "@/lib/catalog/intake/client/images";
import type { PhotoDb } from "@/lib/catalog/intake/client/photo-db";
import type { ViewerPhoto } from "@/lib/catalog/intake/client/photo-files";
import { useForm, useUi } from "./form-context";
import { Icon } from "./icons";
import { PhotoViewer } from "./photo-viewer";

const urlCache = new WeakMap<PhotoDb, Map<string, string>>();

/** Object URL of a stored photo's thumbnail (or the swatch); null while loading, "" when it is gone. */
export function usePhotoUrl(id: string, kind: "th" | "full" = "th"): string | null {
  const { photos: db } = useUi();
  const ck = `${kind}:${id}`;
  // A photo of the shared list is the server's: its public address, nothing to read from the phone.
  const remote = isServerPhoto(id) ? `/api/public/media/${id}` : null;
  const [url, setUrl] = useState<string | null>(() => urlCache.get(db)?.get(ck) ?? null);
  useEffect(() => {
    if (remote) return;
    let live = true;
    const cache = urlCache.get(db) ?? new Map<string, string>();
    urlCache.set(db, cache);
    const hit = cache.get(ck);
    if (hit) {
      // Cached object URL: nothing to wait for.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUrl(hit);
      return;
    }
    db.get(id).then(
      (rec) => {
        if (!live) return;
        const blob = kind === "full" ? rec?.full : (rec?.th ?? rec?.full);
        if (!blob) return setUrl("");
        const u = URL.createObjectURL(blob);
        cache.set(ck, u);
        setUrl(u);
      },
      // The storage failed: not the same as "gone", so leave the tile loading.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [db, id, ck, kind, remote]);
  return remote ?? url;
}

/** Thumbnail of a stored photo, or a placeholder when it is gone. */
export function PhotoThumb({ id, alt, className }: { id: string; alt: string; className?: string }) {
  const { t } = useUi();
  const url = usePhotoUrl(id);
  // The address of a photo that no longer loads (deleted on the server).
  const [broken, setBroken] = useState<string | null>(null);
  if (url === "" || (url && broken === url)) {
    const gone = t(url === "" ? "ph.gone" : "ph.goneServer");
    return (
      <span className={`ci-ph-empty ci-ph-gone ${className ?? ""}`} role="img" aria-label={gone}>
        <span aria-hidden="true">!</span>
        <small>{gone}</small>
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt={alt} className={className} loading="lazy" onError={() => setBroken(url)} /> : <span className={`ci-ph-empty ${className ?? ""}`} aria-hidden="true" />;
}

/**
 * Prepares picked files (decode, JPEG 1600 px + 280 px thumbnail), stores them
 * and returns their new ids. Tells the shop owner what happened.
 */
export function usePhotoAdder() {
  const { store, t, toast } = useForm();
  const { photos, markPhotoDbDegraded, refreshMissing } = store;
  return useCallback(
    async (files: File[], room: number, max: number): Promise<string[]> => {
      // No filtering by name or type: the decoder decides what is a picture.
      const picked = files;
      if (room <= 0) {
        toast({ text: t("ph.limit", { max }) });
        return [];
      }
      const take = picked.slice(0, room);
      const ids: string[] = [];
      let failed = false;
      for (let i = 0; i < take.length; i++) {
        toast({ text: take.length > 1 ? t("ph.preparingN", { i: i + 1, n: take.length }) : t("ph.preparing") });
        try {
          const rec = await prepPhoto(take[i]);
          const id = "p" + randomId(10);
          await photos.put(id, rec);
          ids.push(id);
        } catch {
          failed = true;
        }
      }
      if (ids.length) {
        try {
          void navigator.storage?.persist?.();
        } catch {}
        if (!(await photos.usable())) markPhotoDbDegraded();
        refreshMissing();
      }
      if (failed || !ids.length) toast({ text: t("ph.unreadable") });
      else if (picked.length > room) toast({ text: t("ph.addedLimit", { n: ids.length, max }) });
      else toast({ text: ids.length > 1 ? t("ph.addedN", { n: ids.length }) : t("ph.added") });
      return ids;
    },
    [photos, markPhotoDbDegraded, refreshMissing, t, toast],
  );
}

export function PhotoGrid({
  ids,
  max,
  showMain,
  gallery,
  onAdd,
  onRemove,
}: {
  ids: string[];
  max: number;
  showMain: boolean;
  /** All the product's pictures, named: a tapped one opens among them. */
  gallery?: { base: string; photos: ViewerPhoto[] };
  onAdd: (ids: string[]) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useForm();
  const add = usePhotoAdder();
  const [open, setOpen] = useState<{ base: string; photos: ViewerPhoto[]; start: number } | null>(null);
  const view = (id: string, i: number) => {
    const start = gallery?.photos.findIndex((photo) => photo.id === id) ?? -1;
    // A picture just added is not in the product's list yet: this grid's own then.
    if (gallery && start > -1) setOpen({ ...gallery, start });
    else setOpen({ base: gallery?.base ?? "photos", photos: ids.map((pid, j) => ({ id: pid, name: `${gallery?.base ?? "photo"}_${j + 1}` })), start: i });
  };
  return (
    <div className="ci-phg">
      {open && <PhotoViewer photos={open.photos} start={open.start} base={open.base} onClose={() => setOpen(null)} />}
      {ids.map((id, i) => (
        <div className="ci-ph" key={id}>
          <button type="button" className="ci-phb" aria-label={t("pv.open", { n: i + 1 })} onClick={() => view(id, i)}>
            <PhotoThumb id={id} alt={t("ph.alt", { n: i + 1 })} />
          </button>
          {showMain && i === 0 && <span className="ci-phm">{t("ph.main")}</span>}
          <button type="button" className="ci-phx" aria-label={t("ph.remove", { n: i + 1 })} onClick={() => onRemove(i)}>
            <Icon name="x" />
          </button>
        </div>
      ))}
      {ids.length < max && (
        <label className="ci-ph ci-ph-add">
          <span className="ci-pls">
            <Icon name="plus" />
          </span>
          <span>{ids.length ? t("ph.another") : t("ph.add")}</span>
          <input
            type="file"
            className="ci-vh"
            accept="image/*"
            multiple
            onChange={async (e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (!files.length) return;
              const got = await add(files, max - ids.length, max);
              if (got.length) onAdd(got);
            }}
          />
        </label>
      )}
    </div>
  );
}
