"use client";

/**
 * The media section of a product in the dashboard (docs/plan-shop-page.md,
 * phase 1): its photos and videos in their original quality, by kind, each
 * tied to a colour, and links to videos on the internet. Every change is saved
 * at once, apart from the form's "save". The words are in Darija.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaItem, MediaKind } from "@/lib/catalog/media";
import { Icon } from "./icons";

type Colour = { id: string; code: string; name: string | null };
type FileKind = Exclude<MediaKind, "LINK">;

const SECTIONS: { kind: FileKind; title: string; accept: string }[] = [
  { kind: "PHOTO", title: "صور المنتوج", accept: "image/*,video/*" },
  { kind: "INSTALLED", title: "مركّب عند زبون", accept: "image/*,video/*" },
  { kind: "INSTALL_VIDEO", title: "فيديو طريقة التركيب", accept: "video/*" },
  { kind: "DEMO_VIDEO", title: "فيديو عرض", accept: "video/*" },
];

const isVideo = (item: MediaItem) => !!item.mimeType?.startsWith("video/");
const fileUrl = (item: MediaItem) => `/api/catalog/media/${item.id}`;
/** "MQ1-مركب-01": without the extension, which would jump to the wrong end of a right-to-left line. */
const shownName = (item: MediaItem) => item.name.replace(/\.[a-z0-9]+$/i, "");
const extension = (item: MediaItem) => /\.([a-z0-9]+)$/i.exec(item.name)?.[1].toUpperCase() ?? "";

/** One file, as it is, with the share sent so far; the server's answer at the end. */
function send(url: string, file: File, onProgress: (share: number) => void): Promise<{ item?: MediaItem; error?: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    xhr.onload = () => {
      let payload: { success?: boolean; error?: string; data?: { item: MediaItem } } | null = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // Handled below.
      }
      if (xhr.status < 300 && payload?.success && payload.data) resolve({ item: payload.data.item });
      else resolve({ error: payload?.error ?? "ما طلعش. عاود جرّب." });
    };
    xhr.onerror = () => resolve({ error: "ما وصلناش للسيرفر. عاود جرّب." });
    xhr.send(file);
  });
}

/**
 * Opens the media section on a colour (its code; "" for «عام») and scrolls to it: the form's buttons
 * where the old photo fields were. Waits for the colour studio to close and the editor to settle.
 */
export function openMedia(code: string) {
  setTimeout(() => window.dispatchEvent(new CustomEvent("ci-media-open", { detail: code })), 400);
}

/** `version`: changes on every save of the product, so the list is read again (pictures moved in, new colours). */
export function MediaSection({ productId, colours, canEdit, version }: { productId: string; colours: Colour[]; canEdit: boolean; version?: unknown }) {
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [colour, setColour] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number; share: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState("");
  /** The id of the file open in the viewer. */
  const [open, setOpen] = useState<string | null>(null);
  const base = `/api/catalog/products/${encodeURIComponent(productId)}/media`;

  // Read again after a deletion or a new order: the numbers in the names change.
  const reload = useCallback(
    () =>
      fetch(base, { cache: "no-store" })
        .then((response) => response.json())
        .then((payload) => setItems(payload?.success ? payload.data.items : []))
        .catch(() => setItems((current) => current ?? [])),
    [base]
  );
  useEffect(() => {
    void reload();
  }, [reload, version]);

  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const code = (event as CustomEvent<string>).detail;
      const found = code ? colours.find((c) => c.code.trim().toLowerCase() === code.toLowerCase()) : null;
      if (code && !found) setProblem("هاد اللون مازال ما تحفظش. اضغط «حفظ التغييرات» باش يبان هنا.");
      else {
        setProblem(null);
        setColour(found?.id ?? "");
      }
      root.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener("ci-media-open", onOpen);
    return () => window.removeEventListener("ci-media-open", onOpen);
  }, [colours]);

  const colourLabel = (id: string | null) => {
    const found = colours.find((c) => c.id === id);
    return found ? [found.code, found.name].filter(Boolean).join(" ") : "كل الألوان";
  };
  const inColour = (item: MediaItem, id: string) => (item.variantId ?? "") === id;
  const countOf = (id: string) => (items ?? []).filter((item) => inColour(item, id)).length;
  // Only the colour picked is shown, so the colours never mix.
  const mine = (items ?? []).filter((item) => inColour(item, colour));
  const files = mine.filter((item) => item.kind !== "LINK");
  const links = mine.filter((item) => item.kind === "LINK");
  // The viewer goes through the colour's files in the order the sections show them.
  const ordered = SECTIONS.flatMap((section) => files.filter((item) => item.kind === section.kind));

  /** Moves a file inside its kind: to `to` (0 is the first, the main one). */
  async function move(item: MediaItem, to: number) {
    const group = ordered.filter((other) => other.kind === item.kind).map((other) => other.id);
    const order = group.filter((id) => id !== item.id);
    order.splice(Math.max(0, Math.min(to, order.length)), 0, item.id);
    setProblem(null);
    const response = await fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order }) }).catch(() => null);
    const payload = await response?.json().catch(() => null);
    if (payload?.success) setItems(payload.data.items);
    else setProblem(payload?.error ?? "ما وصلناش للسيرفر. عاود جرّب.");
  }

  async function upload(kind: FileKind, list: FileList | null) {
    if (!list?.length) return;
    const chosen = [...list];
    setProblem(null);
    const failed: string[] = [];
    for (const [index, file] of chosen.entries()) {
      setProgress({ done: index, total: chosen.length, share: 0 });
      const query = new URLSearchParams({ kind, name: file.name, ...(colour ? { variantId: colour } : {}) });
      const result = await send(`${base}?${query}`, file, (share) => setProgress({ done: index, total: chosen.length, share }));
      if (result.item) setItems((current) => [...(current ?? []), result.item!]);
      else failed.push(`${file.name}: ${result.error}`);
    }
    setProgress(null);
    if (failed.length) setProblem(failed.join("\n"));
  }

  async function remove(item: MediaItem) {
    if (!window.confirm(item.kind === "LINK" ? "نحّي هاد الرابط؟" : `نحّي ${item.name}؟`)) return;
    const response = await fetch(`/api/catalog/media/${item.id}`, { method: "DELETE" }).catch(() => null);
    if (response?.ok || response?.status === 404) await reload();
    else setProblem("ما تنحّاش. عاود جرّب.");
  }

  async function addLink() {
    setProblem(null);
    const response = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: link, variantId: colour || null }),
    }).catch(() => null);
    const payload = await response?.json().catch(() => null);
    if (payload?.success) {
      setItems((current) => [...(current ?? []), payload.data.item]);
      setLink("");
    } else setProblem(payload?.error ?? "ما وصلناش للسيرفر. عاود جرّب.");
  }

  return (
    <div className="ci-extra ci-media" dir="rtl" lang="ar" ref={root}>
      <div className="ci-extrah">
        <span className="ci-eyebrow">الميديا</span>
        <h3>صور وفيديوهات المنتوج</h3>
        <p>تتحفظ بالجودة الأصلية. الاسم يديرو النظام: كود اللون - النوع - الرقم.</p>
      </div>

      <div className="ci-media-colour">
        <span>اختار اللون:</span>
        <div className="ci-media-chips" role="group" aria-label="الألوان">
          {[{ id: "", label: "عام (كل الألوان)" }, ...colours.map((c) => ({ id: c.id, label: [c.code, c.name].filter(Boolean).join(" ") }))].map((chip) => (
            <button key={chip.id || "all"} type="button" aria-pressed={colour === chip.id} onClick={() => setColour(chip.id)}>
              <bdi>{chip.label}</bdi>
              <span data-empty={countOf(chip.id) === 0}>{countOf(chip.id)}</span>
            </button>
          ))}
        </div>
        <p className="ci-media-here">
          راك تشوف وتزيد في: <b>{colourLabel(colour || null)}</b>
        </p>
      </div>

      {progress && (
        <p className="ci-media-progress" role="status">
          يطلع {progress.done + 1} من {progress.total}… {Math.round(progress.share * 100)}%
          <progress max={1} value={progress.share} />
        </p>
      )}
      {problem && (
        <p className="ci-banner" role="alert" style={{ margin: 0, whiteSpace: "pre-line" }}>
          <Icon name="warn" />
          {problem}
        </p>
      )}
      {items === null && <p className="ci-loading">نحمّلو…</p>}

      {items !== null &&
        SECTIONS.map((section) => {
          const mine = files.filter((item) => item.kind === section.kind);
          return (
            <section key={section.kind} className="ci-media-sec">
              <h4>
                {section.title} <span className="ci-count">{mine.length}</span>
              </h4>
              <div className="ci-media-grid">
                {mine.map((item) => (
                  <div key={item.id} className="ci-media-tile">
                    <button type="button" className="ci-media-open" onClick={() => setOpen(item.id)} aria-label={`كبّر ${item.name}`}>
                      {item === mine.find((other) => other.kind === item.kind) && <span className="ci-media-main">الرئيسية</span>}
                      {isVideo(item) ? (
                        <>
                          <video src={`${fileUrl(item)}#t=0.1`} preload="metadata" muted playsInline />
                          <span className="ci-media-play" aria-hidden="true">▶</span>
                        </>
                      ) : (
                        <>
                          {/* Seen when no small picture can be made (a HEIC): the image covers it otherwise. */}
                          <span className="ci-media-ext" aria-hidden="true">{extension(item)}</span>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`${fileUrl(item)}?thumb=1`} alt="" loading="lazy" onError={(event) => (event.currentTarget.style.visibility = "hidden")} />
                        </>
                      )}
                    </button>
                    <span className="ci-media-name" dir="rtl">
                      {shownName(item)}
                    </span>
                    {canEdit && (
                      <button type="button" className="ci-media-del" onClick={() => void remove(item)} aria-label={`نحّي ${item.name}`}>
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {canEdit && (
                  <label className="ci-media-add" aria-disabled={!!progress}>
                    <input type="file" multiple accept={section.accept} disabled={!!progress} onChange={(event) => {
                      void upload(section.kind, event.target.files);
                      event.target.value = "";
                    }} />
                    <span aria-hidden="true">+</span>
                    زيد
                  </label>
                )}
              </div>
            </section>
          );
        })}

      {items !== null && (
        <section className="ci-media-sec">
          <h4>
            روابط فيديوهات من الإنترنت <span className="ci-count">{links.length}</span>
          </h4>
          <ul className="ci-media-links">
            {links.map((item) => (
              <li key={item.id}>
                <a href={item.url ?? undefined} target="_blank" rel="noopener noreferrer" dir="ltr">
                  {item.url}
                </a>
                {canEdit && (
                  <button type="button" className="ci-media-del" onClick={() => void remove(item)} aria-label="نحّي الرابط">
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="ci-addrow" style={{ gridTemplateColumns: "1fr auto" }}>
              <input className="ci-in ci-ltr" type="url" inputMode="url" placeholder="https://…" value={link} onChange={(event) => setLink(event.target.value)} />
              <button type="button" className="ci-btn" disabled={!link.trim()} onClick={() => void addLink()}>
                زيد
              </button>
            </div>
          )}
        </section>
      )}

      {items !== null && (items ?? []).length > 0 && (
        <a className="ci-btn ci-media-zip" href={`${base}/zip`} download>
          تحميل الكل (ZIP): كل الألوان، فولدر لكل لون
        </a>
      )}

      {open !== null && ordered.some((item) => item.id === open) && (
        <Viewer
          items={ordered}
          index={ordered.findIndex((item) => item.id === open)}
          colourLabel={colourLabel}
          onMove={(index) => setOpen(ordered[index].id)}
          onClose={() => setOpen(null)}
          onReorder={canEdit ? move : undefined}
        />
      )}
    </div>
  );
}

function Viewer({
  items,
  index,
  colourLabel,
  onMove,
  onClose,
  onReorder,
}: {
  items: MediaItem[];
  index: number;
  colourLabel: (id: string | null) => string;
  onMove: (index: number) => void;
  onClose: () => void;
  onReorder?: (item: MediaItem, to: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const item = items[index];
  // Its place among the files of its own kind: the order the bot will follow.
  const group = items.filter((other) => other.kind === item.kind);
  const place = group.indexOf(item);
  const go = (step: number) => onMove((index + step + items.length) % items.length);

  useEffect(() => {
    dialog.current?.showModal();
    // The "close" button, not the video: a focused video wears the focus ring around the whole picture.
    dialog.current?.querySelector<HTMLButtonElement>(".ci-cta")?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="ci-media-viewer"
      dir="rtl"
      onClose={onClose}
      onKeyDown={(event) => {
        // In a right-to-left page the next one is on the left.
        if (event.key === "ArrowLeft") go(1);
        if (event.key === "ArrowRight") go(-1);
      }}
    >
      <div className="ci-media-stage">
        {isVideo(item) ? (
          <video key={item.id} src={fileUrl(item)} controls playsInline autoPlay />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={item.id} src={fileUrl(item)} alt={item.name} />
        )}
      </div>
      <div className="ci-media-bar">
        <span dir="rtl">
          <bdi dir="rtl">{shownName(item)}</bdi> · <bdi>{colourLabel(item.variantId)}</bdi> · {index + 1}/{items.length}
        </span>
        <div>
          {items.length > 1 && (
            <>
              <button type="button" className="ci-btn" onClick={() => go(-1)} aria-label="اللي قبل">
                →
              </button>
              <button type="button" className="ci-btn" onClick={() => go(1)} aria-label="اللي من بعد">
                ←
              </button>
            </>
          )}
          <a className="ci-btn" href={`${fileUrl(item)}?download=1`} download>
            تحميل
          </a>
        </div>
        {onReorder && group.length > 1 && (
          <div className="ci-media-order">
            <span>الترتيب: {place + 1} من {group.length}</span>
            <button type="button" className="ci-btn" disabled={place === 0} onClick={() => onReorder(item, 0)}>
              ⭐ خليها الرئيسية
            </button>
            <button type="button" className="ci-btn" disabled={place === 0} onClick={() => onReorder(item, place - 1)}>
              قدّمها
            </button>
            <button type="button" className="ci-btn" disabled={place === group.length - 1} onClick={() => onReorder(item, place + 1)}>
              أخّرها
            </button>
          </div>
        )}
        <div>
          <button type="button" className="ci-cta" onClick={() => dialog.current?.close()}>
            سكّر
          </button>
        </div>
      </div>
    </dialog>
  );
}
