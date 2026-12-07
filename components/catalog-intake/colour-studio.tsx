"use client";

import { ltr } from "@/lib/catalog/bidi";
import { useCallback, useEffect, useRef, useState } from "react";
import { suggestCode } from "@/lib/catalog/intake/client/codes";
import { analyse, nearestNames, safeHex, samplePatch, suggestName, swatchCrop, tapToUV, type NameLang } from "@/lib/catalog/intake/client/colour";
import { applyDraft, discardedBlobs, draftOf, hasSample, isDuplicateCode, isEmptyDraft, nextIncompleteColour, otherHolderOf, type ColourDraft } from "@/lib/catalog/intake/client/colours";
import { randomId } from "@/lib/catalog/intake/client/ids";
import { loadForSampling, releaseCanvas } from "@/lib/catalog/intake/client/images";
import { trashBlobs, updateProduct } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import { openMedia } from "./media-section";
import { PhotoGrid, usePhotoAdder, usePhotoUrl } from "./photos";
import { productGallery } from "@/lib/catalog/intake/client/photo-files";
import { Sheet } from "./sheet";

type Sampler = { canvas: HTMLCanvasElement; W: number; H: number };
type Tap = { u: number; v: number };

function cropToBlob(src: HTMLCanvasElement, x: number, y: number, size: number, out: number, quality: number): Promise<Blob | null> {
  const c = document.createElement("canvas");
  c.width = c.height = out;
  c.getContext("2d")?.drawImage(src, x, y, size, size, 0, 0, out, out);
  return new Promise((res) =>
    c.toBlob((b) => {
      releaseCanvas(c);
      res(b);
    }, "image/jpeg", quality),
  );
}

/** The full-screen colour studio: one colour at a time, picked from a photo or by hand. */
export function ColourStudio({
  product,
  index,
  onClose,
  onOpenIndex,
  onOpenProduct,
  mediaHome = false,
}: {
  product: PhoneProduct;
  index: number;
  onClose: () => void;
  onOpenIndex: (i: number) => void;
  /** Leaves this colour and opens another product: the one that already holds the code. */
  onOpenProduct: (id: string) => void;
  /** The colour's photos live in the media section (dashboard): a button leads there instead of the grid. */
  mediaHome?: boolean;
}) {
  const { t, lang, store, toast } = useForm();
  const [d, setD] = useState<ColourDraft>(() => draftOf(product.colours, index));
  // What the colour was when the studio opened (or was last saved): Cancel goes back to it.
  const original = useRef<ColourDraft>(draftOf(product.colours, index));
  const [sampler, setSampler] = useState<Sampler | null>(null);
  const [view, setView] = useState<"photo" | "card">(() => (hasSample(draftOf(product.colours, index)) ? "card" : "photo"));
  const [taps, setTaps] = useState<Tap[]>([]);
  const [lettersCode, setLettersCode] = useState(() => /\D/.test(d.code));
  const [sure, setSure] = useState(false);
  const [dupShown, setDupShown] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [sug, setSug] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The photo the colour is being picked from: it becomes the colour's first photo when it has none.
  const sourceFile = useRef<File | null>(null);
  const addPhotos = usePhotoAdder();
  const wrapRef = useRef<HTMLDivElement>(null);
  const isNew = d.index < 0;
  const codes = product.colours.map((c) => c.code);
  const suggested = !d.code ? suggestCode(codes, d.index) : "";
  const dup = isDuplicateCode(product.colours, d.index, d.code);
  // Another product of the list already has the code: asked at once, never blocking. "Go on here" quiets it for that code.
  const [stay, setStay] = useState("");
  const holder = d.code.trim() !== stay ? otherHolderOf(store.read().items, product.id, d.code) : null;
  const storedPreview = usePhotoUrl(d.swatch || "", "full");
  const chipImage = previewUrl || (d.swatch ? storedPreview : "");
  const showPhotoView = view === "photo" && !!sampler;
  const nameLang: NameLang = lang;
  const nextIdx = nextIncompleteColour(product.colours, d.index);

  // Draw the photo and the earlier taps on the visible canvas, sharp at any pixel ratio.
  const draw = useCallback(() => {
    const cv = canvasRef.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap || !sampler) return;
    const cs = getComputedStyle(wrap);
    const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) || 320;
    const maxH = Math.min(window.innerHeight * 0.5, 500);
    let ch = (w * sampler.H) / sampler.W;
    let cw = w;
    if (ch > maxH) {
      ch = maxH;
      cw = (ch * sampler.W) / sampler.H;
    }
    const r = window.devicePixelRatio || 1;
    cv.style.width = `${cw}px`;
    cv.style.height = `${ch}px`;
    cv.width = Math.round(cw * r);
    cv.height = Math.round(ch * r);
    const g = cv.getContext("2d");
    if (!g) return;
    g.drawImage(sampler.canvas, 0, 0, cv.width, cv.height);
    for (const tp of taps) {
      g.beginPath();
      g.arc(tp.u * cv.width, tp.v * cv.height, 5 * r, 0, Math.PI * 2);
      g.fillStyle = "rgba(255,255,255,.9)";
      g.fill();
      g.lineWidth = 1.5 * r;
      g.strokeStyle = "rgba(20,25,30,.7)";
      g.stroke();
    }
  }, [sampler, taps]);

  useEffect(() => {
    if (showPhotoView) draw();
  }, [showPhotoView, draw]);
  useEffect(() => {
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [draw]);

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const s = await loadForSampling(file);
      sourceFile.current = file;
      setSampler(s);
      setTaps([]);
      setView("photo");
    } catch {
      toast({ text: t("st.loadFail") });
    }
  };

  const onPick = async (clientX: number, clientY: number) => {
    const cv = canvasRef.current;
    if (!cv || !sampler) return;
    const uv = tapToUV(clientX, clientY, cv.getBoundingClientRect());
    if (!uv) return;
    const { W, H, canvas } = sampler;
    const p = samplePatch(uv.u, uv.v, W, H);
    const small = document.createElement("canvas");
    small.width = small.height = 20;
    const sg = small.getContext("2d", { willReadFrequently: true });
    if (!sg) return;
    sg.drawImage(canvas, p.x, p.y, p.size, p.size, 0, 0, 20, 20);
    const a = analyse(sg.getImageData(0, 0, 20, 20).data);
    const sug = suggestName(a, nameLang);
    const e = swatchCrop(uv.u, uv.v, W, H);
    const [full, th] = await Promise.all([cropToBlob(canvas, e.x, e.y, e.size, e.size, 0.88), cropToBlob(canvas, e.x, e.y, e.size, 80, 0.72)]);
    if (!full || !th) return;
    const id = "w" + randomId(10);
    await store.photos.put(id, { full, th });
    if (!(await store.photos.usable())) store.markPhotoDbDegraded();
    setPreviewUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(full);
    });
    setTaps((x) => [...x, uv]);
    setD((cur) => ({ ...cur, hex: a.hex, swatch: id, removed: cur.swatch ? [...cur.removed, cur.swatch] : cur.removed, name: cur.name.trim() ? cur.name : sug }));
    setSug(sug);
    setView("card");
    // The whole photo is kept too, once, as the colour's main photo: the bot sends it, never the zoomed square.
    const file = sourceFile.current;
    if (file && !d.photos.length) {
      sourceFile.current = null;
      const got = await addPhotos([file], 1, INTAKE_LIMITS.photosPerColour);
      if (got.length) setD((cur) => (cur.photos.length ? cur : { ...cur, photos: got }));
    }
  };

  const pickHex = (hex: string) => {
    const s = suggestName({ hex }, nameLang);
    setPreviewUrl("");
    setSug(s);
    setD((cur) => ({ ...cur, hex, swatch: "", removed: cur.swatch ? [...cur.removed, cur.swatch] : cur.removed, name: cur.name.trim() ? cur.name : s }));
    setView("card");
  };

  // "ok" saved, "empty" nothing worth keeping (a colour needs a code or a name), "dup" blocked by a repeated code.
  const persist = (silent: boolean): "ok" | "empty" | "dup" => {
    if (isEmptyDraft(d)) {
      // The sample or photos made in this session go with it.
      const junk = discardedBlobs(original.current, d);
      if (junk.length) store.update((s) => trashBlobs(s, junk, Date.now()));
      return "empty";
    }
    if (dup) {
      if (!silent) {
        setDupShown(true);
        toast({ text: t("st.dupToast") });
      }
      return "dup";
    }
    const r = applyDraft(product.colours, d);
    store.update((s) => trashBlobs(updateProduct(s, product.id, { colours: r.colours, singleColour: false }), r.trash, Date.now()));
    const saved = { ...d, index: r.index, removed: [] as string[] };
    original.current = saved;
    setD(saved);
    return "ok";
  };
  const save = () => persist(false);

  // The page may be closed or hidden with the draft open: keep it (a colour in a tab that is hidden is not lost).
  const latest = useRef(persist);
  useEffect(() => {
    latest.current = persist;
  });
  useEffect(() => {
    const keep = () => {
      latest.current(true);
      store.flush();
    };
    const hidden = () => document.visibilityState === "hidden" && keep();
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [store]);

  /** Throws the draft away: a new colour is not added, an existing one stays as it was. */
  const cancel = () => {
    const junk = discardedBlobs(original.current, d);
    if (junk.length) store.update((s) => trashBlobs(s, junk, Date.now()));
    onClose();
  };

  const done = () => {
    const r = save();
    if (r === "dup") return;
    onClose();
    if (r === "ok") toast({ text: t("st.saved", { code: ltr(d.code.trim()) || d.name.trim() }) });
  };

  const saveNext = () => {
    const wasNew = isNew;
    const r = save();
    if (r === "dup") return;
    if (r === "ok") toast({ text: t("st.saved", { code: ltr(d.code.trim()) || d.name.trim() }) });
    onOpenIndex(wasNew ? -1 : nextIdx);
  };

  const del = () => {
    if (!sure) {
      setSure(true);
      toast({ text: t("st.deleteSure") });
      return;
    }
    const c = product.colours[d.index];
    const list = product.colours.filter((_, j) => j !== d.index);
    store.update((s) => trashBlobs(updateProduct(s, product.id, { colours: list }), [c?.swatch ?? "", ...(c?.photos ?? []), ...d.photos, d.swatch, ...d.removed], Date.now()));
    onClose();
    toast({ text: t("st.deleted", { code: ltr(c?.code ?? "") }) });
  };

  const names = [
    ...new Set(
      [sug, ...(hasSample(d) && d.hex ? nearestNames(d.hex, nameLang, 3) : [t("st.name.fb1"), t("st.name.fb2"), t("st.name.fb3"), t("st.name.fb4"), t("st.name.fb5")])].filter(Boolean),
    ),
  ]
    .filter((n) => n !== d.name)
    .slice(0, 4);

  const fileBtn = (label: string, icon: "image") => (
    <label className="ci-btn ci-sm">
      <Icon name={icon} />
      {label}
      <input
        type="file"
        className="ci-vh"
        accept="image/*"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void loadFile(f);
        }}
      />
    </label>
  );
  const hexBtn = (label: string) => (
    <label className="ci-btn ci-sm">
      <Icon name="palette" />
      {label}
      <input type="color" className="ci-vh" value={safeHex(d.hex)} onChange={(e) => pickHex(e.target.value)} />
    </label>
  );

  const title = isNew ? t("st.new") : t("st.title", { code: d.code || t("st.noCode") });
  const product_ = product.name || t("st.productFallback");

  return (
    <Sheet labelledBy="ci-stu-t" zIndex={35} onEscape={done} className="ci-stu">
      <header className="ci-sh">
        <button type="button" className="ci-rb" onClick={done} aria-label={t("ed.back")}>
          <Icon name="back" flip />
        </button>
        <div className="ci-sht">
          <h2 id="ci-stu-t" tabIndex={-1} data-autofocus>
            {title}
          </h2>
          <p>{isNew ? t("st.subNew", { n: product.colours.length, product: product_ }) : t("st.subOf", { i: d.index + 1, n: product.colours.length, product: product_ })}</p>
        </div>
        <div className="ci-shact">
          <button type="button" className="ci-btn ci-sm" onClick={cancel}>
            {t("cancel")}
          </button>
          {!isNew && (
            <button type="button" className={`ci-rb${sure ? " ci-sure" : ""}`} onClick={del} aria-label={t("st.delete")}>
              <Icon name="trash" />
            </button>
          )}
        </div>
      </header>
      <div className="ci-sb">
        <div className="ci-wrap">
          {showPhotoView ? (
            <>
              <div className="ci-pickwrap" ref={wrapRef}>
                <canvas ref={canvasRef} className="ci-scv" aria-label={t("st.canvas")} onClick={(e) => void onPick(e.clientX, e.clientY)} />
              </div>
              <p className="ci-hint">{t("st.tapHint", { code: d.code })}</p>
              <div className="ci-sacts">
                {fileBtn(t("st.otherPhoto"), "image")}
                {hexBtn(t("st.manual"))}
                {hasSample(d) && (
                  <button type="button" className="ci-btn ci-sm" onClick={() => setView("card")}>
                    {t("st.backSample")}
                  </button>
                )}
              </div>
            </>
          ) : hasSample(d) ? (
            <>
              <div
                className="ci-pchip"
                style={chipImage ? { backgroundImage: `url(${chipImage})`, backgroundSize: "cover", backgroundPosition: "center" } : { background: safeHex(d.hex) }}
              >
                <span className="ci-plab">
                  <b>{d.code || "?"}</b>
                  <span>{d.name}</span>
                </span>
              </div>
              <div className="ci-sacts">
                {sampler && (
                  <button type="button" className="ci-btn ci-sm" onClick={() => setView("photo")}>
                    <Icon name="image" />
                    {t("st.changeFromPhoto")}
                  </button>
                )}
                {fileBtn(sampler ? t("st.otherPhoto") : t("st.fromPhoto"), "image")}
                {hexBtn(t("st.manual"))}
              </div>
            </>
          ) : (
            <>
              <label className="ci-pchip ci-empty">
                <span>
                  <span className="ci-pls">
                    <Icon name="camera" />
                  </span>
                  <b>{t("st.emptyTitle")}</b>
                  <small>{t("st.emptyHint")}</small>
                </span>
                <input
                  type="file"
                  className="ci-vh"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    void loadFile(f);
                  }}
                />
              </label>
              <div className="ci-sacts">{hexBtn(t("st.manualOnly"))}</div>
            </>
          )}

          <label className="ci-lbl" htmlFor="ci-scode">
            {t("st.code")}
          </label>
          <input
            id="ci-scode"
            className="ci-in ci-code ci-ltr"
            dir="ltr"
            maxLength={40}
            value={d.code}
            inputMode={lettersCode ? "text" : "numeric"}
            placeholder={suggested || "88021"}
            autoComplete="off"
            autoCapitalize="characters"
            aria-invalid={dup && dupShown ? true : undefined}
            aria-describedby={dup && dupShown ? "ci-sdup" : undefined}
            onChange={(e) => {
              setD({ ...d, code: e.target.value });
              setDupShown(false);
            }}
          />
          <div className="ci-crow">
            {suggested && (
              <button type="button" className="ci-chip ci-sug" onClick={() => setD({ ...d, code: suggested })}>
                {t("st.codeNext", { code: suggested })}
              </button>
            )}
            <button type="button" className="ci-chip" onClick={() => setLettersCode((v) => !v)}>
              {lettersCode ? t("st.codeDigits") : t("st.codeLetters")}
            </button>
          </div>
          {dup && dupShown && (
            <p className="ci-warn" id="ci-sdup" role="alert">
              {t("st.dup")}
            </p>
          )}
          {holder && (
            <div className="ci-dup" role="status">
              <h4>
                <Icon name="warn" />
                {t("dup.code", { code: ltr(d.code.trim()), name: holder.name.trim() || t("card.unnamed") })}
              </h4>
              <div className="ci-dupact">
                <button
                  type="button"
                  className="ci-act ci-go"
                  onClick={() => {
                    const junk = discardedBlobs(original.current, d);
                    if (junk.length) store.update((s) => trashBlobs(s, junk, Date.now()));
                    onOpenProduct(holder.id);
                  }}
                >
                  {t("dup.code.open")}
                </button>
                <button type="button" className="ci-act" onClick={() => setStay(d.code.trim())}>
                  {t("dup.code.stay")}
                </button>
              </div>
            </div>
          )}
          <p className="ci-hint">{t("st.code.ex")}</p>

          <label className="ci-lbl" htmlFor="ci-sname">
            {t("st.name")}
          </label>
          <input id="ci-sname" className="ci-in" maxLength={80} value={d.name} autoComplete="off" aria-describedby="ci-sname-h" onChange={(e) => setD({ ...d, name: e.target.value })} />
          <p className="ci-hint" id="ci-sname-h">
            {t("st.name.ph")}
          </p>
          {names.length > 0 && (
            <div className="ci-crow">
              {names.map((n) => (
                <button type="button" key={n} className="ci-chip ci-sug" onClick={() => setD({ ...d, name: n })}>
                  {n}
                </button>
              ))}
            </div>
          )}

          <div className="ci-lbl" id="ci-sph">
            {t("st.photos")} <span className="ci-st ci-st-opt">{t("optional")}</span>
          </div>
          {mediaHome ? (
            <>
              <p className="ci-hint">{t("st.inMedia")}</p>
              <button
                type="button"
                className="ci-btn ci-sm"
                onClick={() => {
                  done();
                  openMedia(d.code.trim());
                }}
              >
                {t("st.toMedia")}
              </button>
            </>
          ) : (
            <>
              <p className="ci-hint">{t("st.photosHint")}</p>
              <PhotoGrid
                ids={d.photos}
                max={INTAKE_LIMITS.photosPerColour}
                showMain={false}
                gallery={productGallery(product)}
                onAdd={(got) => setD((cur) => ({ ...cur, photos: [...cur.photos, ...got].slice(0, INTAKE_LIMITS.photosPerColour) }))}
                onRemove={(i) => setD((cur) => ({ ...cur, photos: cur.photos.filter((_, j) => j !== i), removed: [...cur.removed, cur.photos[i]] }))}
              />
            </>
          )}
        </div>
      </div>
      <footer className="ci-sf">
        <button type="button" className="ci-btn" onClick={done}>
          {t("st.done")}
        </button>
        <button type="button" className="ci-cta" onClick={saveNext}>
          {isNew ? t("st.saveNew") : nextIdx > -1 ? t("st.saveNext", { code: product.colours[nextIdx].code || t("st.noCode") }) : t("st.saveNewAfter")}
        </button>
      </footer>
    </Sheet>
  );
}
