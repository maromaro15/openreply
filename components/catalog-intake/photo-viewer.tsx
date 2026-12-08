"use client";

/**
 * A product's pictures, full size over the page: arrows, the keyboard or a
 * swipe go from one to the next, and each can be downloaded alone or all of
 * them in one ZIP. A native modal dialog: Escape closes it and the focus goes
 * back to the picture that was tapped.
 */
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { isServerPhoto } from "@/lib/catalog/intake/client/ids";
import type { PhotoDb } from "@/lib/catalog/intake/client/photo-db";
import { extensionOf, zipStored, type ViewerPhoto } from "@/lib/catalog/intake/client/photo-files";
import { useForm, useUi } from "./form-context";
import { Icon } from "./icons";
import { usePhotoUrl } from "./photos";

/** The picture as kept: the server's bytes, or the full one on this phone. */
async function photoBlob(db: PhotoDb, id: string): Promise<Blob> {
  if (isServerPhoto(id)) {
    const response = await fetch(`/api/public/media/${id}`);
    if (!response.ok) throw new Error(`photo ${response.status}`);
    return response.blob();
  }
  const record = await db.get(id);
  if (!record?.full) throw new Error("photo gone");
  return record.full;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function PhotoViewer({ photos, start, base, onClose }: { photos: ViewerPhoto[]; start: number; base: string; onClose: () => void }) {
  const { t, dir, toast } = useForm();
  const { photos: db } = useUi();
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const [busy, setBusy] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const photo = photos[index];
  const url = usePhotoUrl(photo?.id ?? "", "full");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  const many = photos.length > 1;
  // +1 is the next picture whatever the reading direction.
  const go = (step: number) => many && setIndex((i) => (i + step + photos.length) % photos.length);

  const downloadOne = async () => {
    if (!photo || busy) return;
    setBusy(true);
    try {
      const blob = await photoBlob(db, photo.id);
      save(blob, `${photo.name}.${extensionOf(blob.type)}`);
    } catch {
      toast({ text: t("pv.failed") });
    } finally {
      setBusy(false);
    }
  };

  const downloadAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const files = [];
      for (const item of photos) {
        const blob = await photoBlob(db, item.id);
        files.push({ name: `${item.name}.${extensionOf(blob.type)}`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      save(zipStored(files), `${base}.zip`);
    } catch {
      toast({ text: t("pv.failed") });
    } finally {
      setBusy(false);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    const from = swipe.current;
    swipe.current = null;
    if (!from) return;
    const dx = e.clientX - from.x;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(e.clientY - from.y)) return;
    // The finger pushes the picture away: to the left in French brings the next one, to the right in Arabic.
    go((dx < 0 ? 1 : -1) * (dir === "rtl" ? -1 : 1));
  };

  return (
    <dialog
      ref={dialog}
      className="ci-pv"
      aria-label={t("pv.title")}
      dir={dir}
      onClose={onClose}
      // The sheet behind listens for Escape and Tab: they belong to this dialog.
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "ArrowRight") go(dir === "rtl" ? -1 : 1);
        else if (e.key === "ArrowLeft") go(dir === "rtl" ? 1 : -1);
      }}
    >
      <header className="ci-pv-top">
        <span className="ci-pv-name" dir="auto">
          {photo?.name}
          {many && <small> · {t("pv.count", { i: index + 1, n: photos.length })}</small>}
        </span>
        <button type="button" className="ci-pv-btn" autoFocus onClick={() => dialog.current?.close()}>
          <Icon name="x" />
          {t("pv.close")}
        </button>
      </header>
      <div
        className="ci-pv-stage"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (swipe.current = null)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- served by this app or read from the phone, any size */}
        {url ? <img src={url} alt={photo?.name ?? ""} draggable={false} /> : null}
        {many && (
          <>
            <button type="button" className="ci-pv-nav ci-pv-prev" aria-label={t("pv.prev")} onClick={() => go(-1)}>
              <Icon name="back" />
            </button>
            <button type="button" className="ci-pv-nav ci-pv-next" aria-label={t("pv.next")} onClick={() => go(1)}>
              <Icon name="back" />
            </button>
          </>
        )}
      </div>
      <footer className="ci-pv-bottom">
        <button type="button" className="ci-pv-btn" disabled={busy || !photo} onClick={() => void downloadOne()}>
          {t("pv.download")}
        </button>
        {many && (
          <button type="button" className="ci-pv-btn" disabled={busy} onClick={() => void downloadAll()}>
            {t("pv.downloadAll", { n: photos.length })}
          </button>
        )}
        {busy && <span className="ci-pv-busy">{t("pv.preparing")}</span>}
      </footer>
    </dialog>
  );
}
