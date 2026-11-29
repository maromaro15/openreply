"use client";

/**
 * A photo, enlarged. A native modal dialog: Escape closes it, Tab stays
 * inside it, and the focus goes back to the photo that was tapped.
 */
import { useEffect, useRef } from "react";
import { useFbI18n } from "@/lib/facebook/i18n/client";

export default function PhotoLightbox({ url, onClose }: { url: string | null; onClose: () => void }) {
  const { t } = useFbI18n();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (url && !element.open) element.showModal();
    else if (!url && element.open) element.close();
  }, [url]);

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      // A tap on the dark area (the dialog itself, not the photo) closes it.
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
      aria-label={t("Photo")}
      className="m-auto max-h-[94dvh] max-w-[96vw] bg-transparent p-0 backdrop:bg-black/80"
    >
      {url && (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, any size */}
          <img src={url} alt="" className="max-h-[90dvh] max-w-[96vw] rounded object-contain" />
          <button
            type="button"
            autoFocus
            onClick={() => dialog.current?.close()}
            className="absolute end-2 top-2 min-h-11 rounded bg-surface px-4 py-2 text-sm font-semibold text-foreground shadow-card"
          >
            {t("Close")}
          </button>
        </div>
      )}
    </dialog>
  );
}
