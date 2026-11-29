"use client";

import { useState } from "react";
import { completeness, hasEssential, missingEssentials, type Essential } from "@/lib/catalog/intake/client/completeness";
import { codePlaceholder } from "@/lib/catalog/intake/client/codes";
import { duplicateProduct, removeProduct, restoreProduct, trashBlobs, updateProduct } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import { ColoursField } from "./colours-field";
import { ExtraSections } from "./extra-sections";
import { DimField, FieldCard, Hint, Label, NumberField, SelectField, Seg, TextField, type Mark } from "./fields";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import { PhotoGrid } from "./photos";
import { Sheet } from "./sheet";

const mark = (p: PhoneProduct, ...keys: Essential[]): Mark => (keys.every((k) => hasEssential(p, k)) ? "done" : "missing");

/** The full-screen sheet for one product: the essentials first, then the optional sections. */
export function ProductEditor({
  product,
  nextIncomplete,
  onClose,
  onOpen,
  onOpenStudio,
}: {
  product: PhoneProduct;
  /** The next product that still lacks essentials, or null. */
  nextIncomplete: PhoneProduct | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onOpenStudio: (index: number) => void;
}) {
  const { t, store, toast, codePrefix } = useForm();
  const [sure, setSure] = useState(false);
  const p = product;
  const set = (patch: Partial<PhoneProduct>) => store.update((s) => updateProduct(s, p.id, patch));
  const pct = completeness(p);
  const missing = missingEssentials(p).length;

  const next = () => {
    if (nextIncomplete) {
      if (!missing) toast({ text: t("ed.toastNextDone") });
      onOpen(nextIncomplete.id);
    } else {
      onClose();
      toast({ text: t("ed.toastAllDone") });
    }
  };

  const del = () => {
    if (!sure) {
      setSure(true);
      setTimeout(() => setSure(false), 3500);
      return;
    }
    const index = store.read().items.findIndex((x) => x.id === p.id);
    const gone = p;
    store.update((s) => removeProduct(s, p.id, Date.now()));
    onClose();
    toast({ text: t("ed.delToast"), action: { label: t("undo"), run: () => store.update((s) => restoreProduct(s, gone, index)) } });
  };

  const dup = () => {
    let id = "";
    store.update((s) => {
      const r = duplicateProduct(s, p.id, t("ed.dupSuffix"));
      id = r.product?.id ?? "";
      return r.state;
    });
    if (id) {
      onOpen(id);
      toast({ text: t("ed.dupToast") });
    }
  };

  const removePhoto = (i: number) => {
    const gone = p.photos[i];
    store.update((s) => trashBlobs(updateProduct(s, p.id, { photos: p.photos.filter((_, j) => j !== i) }), [gone], Date.now()));
    toast({
      text: t("ph.removed"),
      action: {
        label: t("undo"),
        run: () =>
          store.update((s) => {
            const cur = s.items.find((x) => x.id === p.id);
            if (!cur || cur.photos.includes(gone) || cur.photos.length >= INTAKE_LIMITS.photosPerProduct) return s;
            const photos = [...cur.photos];
            photos.splice(Math.min(i, photos.length), 0, gone);
            return updateProduct(s, p.id, { photos });
          }),
      },
    });
  };

  const placeholder = codePlaceholder(codePrefix, p.ac);

  return (
    <Sheet labelledBy="ci-ed-t" zIndex={30} onEscape={onClose} className="ci-ed">
      <header className="ci-sh">
        <button type="button" className="ci-rb" onClick={onClose} aria-label={t("ed.back")}>
          <Icon name="back" flip />
        </button>
        <div className="ci-sht">
          <h2 id="ci-ed-t" tabIndex={-1} data-autofocus>
            {p.name.trim() || t("ed.new")}
          </h2>
          <p>{missing ? t("ed.subMissing", { n: missing }) : t("ed.subDone")}</p>
        </div>
        <div className="ci-ring" style={{ background: `conic-gradient(var(--ci-acc) ${pct * 3.6}deg, var(--ci-line) 0)` }} role="img" aria-label={`${pct}%`}>
          <span>{pct}</span>
        </div>
      </header>

      <div className="ci-sb">
        <div className="ci-wrap">
          <div className="ci-step">
            <div className="ci-steph">
              <span className="ci-tag">{t("ed.mainTag")}</span>
              <h3>{t("ed.mainTitle")}</h3>
            </div>

            <FieldCard icon="tag" label={t("f.name")} mark={mark(p, "name")} labelId="ci-l-name">
              <TextField id="ci-name" value={p.name} onChange={(v) => set({ name: v })} placeholder={t("f.name.ph")} maxLength={200} />
            </FieldCard>

            <FieldCard icon="camera" label={t("f.photos")} mark={mark(p, "photos")} labelId="ci-l-photos">
              <Hint>{t("f.photos.hint", { max: INTAKE_LIMITS.photosPerProduct })}</Hint>
              <PhotoGrid
                ids={p.photos}
                max={INTAKE_LIMITS.photosPerProduct}
                showMain
                onAdd={(got) => store.update((s) => updateProduct(s, p.id, { photos: [...(s.items.find((x) => x.id === p.id)?.photos ?? []), ...got].slice(0, INTAKE_LIMITS.photosPerProduct) }))}
                onRemove={removePhoto}
              />
            </FieldCard>

            <FieldCard icon="cash" label={t("f.price")} mark={mark(p, "price", "priceUnit")} labelId="ci-l-price">
              <div className="ci-two">
                <div>
                  <Label htmlFor="ci-price">{t("f.price.label")}</Label>
                  <NumberField id="ci-price" value={p.price} onChange={(v) => set({ price: v })} suffix={t("f.currency")} />
                </div>
                <div>
                  <Label htmlFor="ci-punit">{t("f.priceUnit")}</Label>
                  <SelectField id="ci-punit" field="priceUnit" value={p.priceUnit} onChange={(v) => set({ priceUnit: v })} />
                </div>
              </div>
            </FieldCard>

            <FieldCard icon="ruler" label={t("f.size")} mark={mark(p, "length", "width")} labelId="ci-l-size">
              <div className="ci-two">
                <div>
                  <Label htmlFor="ci-len">{t("f.length")}</Label>
                  <DimField id="ci-len" label={t("f.length")} value={p.length} onChange={(v) => set({ length: v })} />
                </div>
                <div>
                  <Label htmlFor="ci-wid">{t("f.width")}</Label>
                  <DimField id="ci-wid" label={t("f.width")} value={p.width} onChange={(v) => set({ width: v })} />
                </div>
              </div>
            </FieldCard>

            <FieldCard icon="check" label={t("f.availability")} mark={mark(p, "availability")} labelId="ci-l-avail">
              <Seg field="availability" value={p.availability} onChange={(v) => set({ availability: v })} labelledBy="ci-l-avail" />
            </FieldCard>

            <FieldCard icon="box" label={t("f.material")} mark={mark(p, "material")} labelId="ci-l-mat">
              <SelectField id="ci-mat" field="material" value={p.material} onChange={(v) => set({ material: v })} />
            </FieldCard>

            <FieldCard icon="palette" label={t("f.colours")} mark={mark(p, "colours")} labelId="ci-l-col">
              <ColoursField product={p} onChange={set} onOpenStudio={onOpenStudio} labelledBy="ci-l-col" />
            </FieldCard>

            <FieldCard icon="grid" label={t("f.category")} mark={mark(p, "category")} labelId="ci-l-cat">
              <SelectField id="ci-cat" field="category" value={p.category} onChange={(v) => set({ category: v })} />
            </FieldCard>
          </div>

          <FieldCard icon="hash" label={t("f.code")} mark="optional" labelId="ci-l-code">
            <TextField id="ci-code" ltr maxLength={40} autoCapitalize="characters" value={p.code} onChange={(v) => set({ code: v })} placeholder={placeholder} describedBy="ci-code-h" />
            <Hint id="ci-code-h">{t("f.code.hint", { prefix: codePrefix })}</Hint>
            {p.sent?.code && <p className="ci-sentcode">{t("ed.sentCode", { code: p.sent.code })}</p>}
          </FieldCard>

          <ExtraSections product={p} set={set} />

          <div className="ci-edact">
            <button type="button" className="ci-btn" onClick={dup}>
              <Icon name="copy" />
              {t("ed.dup")}
            </button>
            <button type="button" className="ci-btn ci-danger" onClick={del}>
              <Icon name="trash" />
              {sure ? t("ed.delSure") : t("ed.del")}
            </button>
          </div>
        </div>
      </div>

      <footer className="ci-sf">
        <button type="button" className="ci-btn" onClick={onClose}>
          {t("ed.prev")}
        </button>
        <button type="button" className="ci-cta" onClick={next}>
          {nextIncomplete ? (
            <>
              {t("ed.next")}
              <small>{nextIncomplete.name.trim() || t("card.unnamed")}</small>
            </>
          ) : (
            t("ed.nextDone")
          )}
        </button>
      </footer>
    </Sheet>
  );
}
