"use client";

import { useState, type ReactNode } from "react";
import { completeness, hasEssential, missingEssentials, type Essential } from "@/lib/catalog/intake/client/completeness";
import { settleField } from "@/lib/catalog/intake/client/shared";
import { blankProduct, cardOf, duplicateProduct, isUnsaved, removeProduct, restoreProduct, trashBlobs, updateProduct } from "@/lib/catalog/intake/client/state";
import type { CardData, Dim, PhoneProduct } from "@/lib/catalog/intake/client/types";
import { nameKey } from "@/lib/catalog/codes";
import { productGallery } from "@/lib/catalog/intake/client/photo-files";
import { PRICE_UNITS, sizeAsked } from "@/lib/catalog/intake/schema";
import { ColoursField } from "./colours-field";
import { ExtraSections } from "./extra-sections";
import { DimField, FieldCard, Hint, Label, NumberField, SelectField, Seg, TextField, type Mark } from "./fields";
import { useForm } from "./form-context";
import type { MessageKey, OptionField } from "./i18n";
import { Icon } from "./icons";
import { openMedia } from "./media-section";
import { PhotoGrid, PhotoThumb } from "./photos";
import { metaLine, StatusTag } from "./product-list";
import { Sheet } from "./sheet";

const mark = (p: PhoneProduct, ...keys: Essential[]): Mark => (keys.every((k) => hasEssential(p, k)) ? "done" : "missing");

/** The label of each field two people can both change, and the choices' dictionary where it has one. */
const FIELD: Partial<Record<keyof CardData, { label: MessageKey; options?: OptionField }>> = {
  name: { label: "f.name" },
  price: { label: "f.price" },
  priceUnit: { label: "f.priceUnit", options: "priceUnit" },
  length: { label: "f.length" },
  width: { label: "f.width" },
  availability: { label: "f.availability", options: "availability" },
  material: { label: "f.material", options: "material" },
  category: { label: "f.category", options: "category" },
  singleColour: { label: "f.colours" },
  thickness: { label: "f.thickness" },
  sellBy: { label: "f.sellBy", options: "sellBy" },
  qtyPerUnit: { label: "f.qty" },
  wholesalePrice: { label: "f.wprice" },
  wholesaleMin: { label: "f.wmin" },
  water: { label: "f.water", options: "yesSomeNo" },
  heat: { label: "f.heat", options: "yesSomeNo" },
  warranty: { label: "f.warranty", options: "warranty" },
  description: { label: "f.description" },
  forWhom: { label: "f.forWhom" },
  comparison: { label: "f.comparison" },
  landingUrl: { label: "f.landingUrl" },
  privateNote: { label: "f.private" },
};

// "No, another product": the pairs the person said are two products, so the question is not asked again.
// ponytail: kept until the page is reloaded; a mark on the card if asking once more after a reload annoys.
const notTwins = new Set<string>();

/** The full-screen sheet for one product: the essentials first, then the optional sections. */
export function ProductEditor({
  product,
  nextIncomplete,
  onClose,
  onOpen,
  onOpenStudio,
  panel,
}: {
  product: PhoneProduct;
  /** The next product that still lacks essentials, or null. */
  nextIncomplete: PhoneProduct | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onOpenStudio: (index: number) => void;
  /** Opened from the dashboard: what it shows above and under the form's own fields, its own buttons, and how it deletes. */
  /** `mediaHome`: the product's pictures live in the media section below the form (docs/plan-shop-page.md, phase 1-b). */
  panel?: { top?: ReactNode; extra: ReactNode; footer: ReactNode; onDelete?: () => void; mediaHome?: boolean };
}) {
  const { t, opt, store, shared, toast, limits } = useForm();
  const [sure, setSure] = useState(false);
  const p = product;
  const sync = p.sync;
  // On the shared list a card that waits for review or is a product of the brand is not this phone's to delete.
  const held = shared.mode === "on" && sync && sync.group !== "draft" ? sync.group : null;
  // What can go from such a card: the changes nobody sent yet.
  const canDiscard = held === "approved" && !!sync && (isUnsaved(p) || (sync.v > 0 && sync.sentV === null));
  // The same name as another product of the list, however it is spelt ("ة" or "ه", a space more): said before the person goes on.
  const key = nameKey(p.name);
  const [, redraw] = useState(0);
  const found = key ? store.state?.items.find((x) => x.id !== p.id && nameKey(x.name) === key) : undefined;
  const twin = found && !notTwins.has(`${p.id}|${found.id}`) ? found : undefined;
  /** "Yes, edit the one that is there": this card goes when it holds nothing but the name. */
  const openTwin = async (id: string) => {
    const empty = !held && JSON.stringify(cardOf({ ...p, name: "" })) === JSON.stringify(cardOf(blankProduct(p.id, p.ac)));
    if (empty) {
      if (shared.mode === "on" && sync && sync.v > 0) await shared.remove(p.id);
      store.update((s) => removeProduct(s, p.id, Date.now()));
    }
    onOpen(id);
  };
  const settle = (field: keyof CardData, take: "mine" | "theirs") =>
    store.update((s) => ({ ...s, items: s.items.map((x) => (x.id === p.id ? settleField(x, field, take) : x)) }));
  /** A value as the form shows it: a choice by its label, a size with its unit. */
  const show = (field: keyof CardData, value: unknown): string => {
    const options = FIELD[field]?.options;
    if (typeof value === "boolean") return value ? "✓" : "—";
    if (typeof value === "string") return value.trim() ? (options ? opt(options, value) : value) : "—";
    const dim = value as Dim | undefined;
    return dim?.value?.trim() ? `${dim.value} ${opt("unit", dim.unit)}` : "—";
  };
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

  const del = async () => {
    if (!sure) {
      setSure(true);
      setTimeout(() => setSure(false), 3500);
      return;
    }
    if (panel) return panel.onDelete?.();
    if (shared.mode === "on" && sync) {
      // The list's own copy goes first: a card the server keeps would come back at the next read.
      const onServer = sync.v > 0 && (held ? sync.sentV === null : true);
      if (onServer && !(await shared.remove(p.id))) {
        setSure(false);
        toast({ text: t("ed.delFail") });
        return;
      }
      if (held) {
        // The product stays: the next read puts it back as the brand has it.
        store.update((s) => ({ ...s, items: s.items.filter((x) => x.id !== p.id) }));
        onClose();
        void shared.refresh();
        toast({ text: t("ed.discardToast") });
        return;
      }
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
            if (!cur || cur.photos.includes(gone) || cur.photos.length >= limits.photosPerProduct) return s;
            const photos = [...cur.photos];
            photos.splice(Math.min(i, photos.length), 0, gone);
            return updateProduct(s, p.id, { photos });
          }),
      },
    });
  };

  // The size question follows what the price is for: a whole roll has a length and a width,
  // by the metre the shop cuts the length, by the square metre the size is optional.
  const unit = PRICE_UNITS.find((u) => u === p.priceUnit);
  const asked = sizeAsked(p.priceUnit);
  const sizeLabel = asked === "width" ? t("f.width") : unit === "piece" || unit === "sheet" || unit === "roll" || unit === "carton" ? t(`f.size.${unit}`) : t("f.size");
  const sizeMark: Mark = asked === "optional" ? "optional" : asked === "width" ? mark(p, "width") : mark(p, "length", "width");

  return (
    // In the dashboard the sheet is the whole page: Escape must not leave it with unsaved changes.
    <Sheet labelledBy="ci-ed-t" zIndex={30} onEscape={panel ? () => {} : onClose} history={!panel} className="ci-ed">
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
          {panel?.top}
          {Object.entries(sync?.mine ?? {}).map(([key, value]) => {
            const field = key as keyof CardData;
            return (
              <div key={field} className="ci-clash" role="alert">
                <b>{t("ed.clash", { field: FIELD[field] ? t(FIELD[field].label) : field })}</b>
                <p dir="auto">
                  {t("ed.clash.theirs", { v: show(field, p[field]) })}
                  <br />
                  {t("ed.clash.mine", { v: show(field, value) })}
                </p>
                <div>
                  <button type="button" className="ci-btn ci-sm" onClick={() => settle(field, "theirs")}>
                    {t("ed.clash.keepTheirs")}
                  </button>
                  <button type="button" className="ci-btn ci-sm" onClick={() => settle(field, "mine")}>
                    {t("ed.clash.keepMine")}
                  </button>
                </div>
              </div>
            );
          })}
          {sync?.current && (
            <div className="ci-fc ci-cur">
              <b>{t("ed.current")}</b>
              <Hint>{t("ed.current.hint")}</Hint>
              <p dir="auto">{sync.current}</p>
            </div>
          )}
          <div className="ci-step">
            <div className="ci-steph">
              <span className="ci-tag">{t("ed.mainTag")}</span>
              <h3>{t("ed.mainTitle")}</h3>
            </div>

            <FieldCard icon="tag" label={t("f.name")} mark={mark(p, "name")} labelId="ci-l-name">
              <TextField id="ci-name" value={p.name} onChange={(v) => set({ name: v })} maxLength={200} describedBy="ci-name-h" />
              <Hint id="ci-name-h">{t("f.name.ph")}</Hint>
              {twin && (
                <div className="ci-dup" role="alert">
                  <h4>
                    <Icon name="warn" />
                    {t("dup.title")}
                  </h4>
                  <div className="ci-dupcard">
                    <span className="ci-thumb">{twin.photos[0] ? <PhotoThumb id={twin.photos[0]} alt="" /> : <Icon name="camera" />}</span>
                    <span className="ci-cbody">
                      <span className="ci-cname">{twin.name.trim()}</span>
                      {shared.mode === "on" && <StatusTag group={twin.sync?.group ?? "draft"} />}
                      <span className="ci-cmeta">{metaLine(twin, t, opt)}</span>
                    </span>
                  </div>
                  <b>{t("dup.ask")}</b>
                  <div className="ci-dupact">
                    <button type="button" className="ci-act ci-go" onClick={() => void openTwin(twin.id)}>
                      <Icon name="pen" />
                      {t("dup.yes")}
                    </button>
                    <button
                      type="button"
                      className="ci-act"
                      onClick={() => {
                        notTwins.add(`${p.id}|${twin.id}`);
                        redraw((n) => n + 1);
                      }}
                    >
                      {t("dup.no")}
                    </button>
                  </div>
                </div>
              )}
            </FieldCard>

            <FieldCard icon="camera" label={t("f.photos")} mark={mark(p, "photos")} labelId="ci-l-photos">
              {panel?.mediaHome ? (
                <>
                  <Hint>{t("f.photos.inMedia")}</Hint>
                  <button type="button" className="ci-btn ci-sm" onClick={() => openMedia("")}>
                    {t("f.photos.toMedia")}
                  </button>
                </>
              ) : (
                <>
                  <Hint>{t(limits.photosPerProduct > 10 ? "f.photos.hintMany" : "f.photos.hint", { max: limits.photosPerProduct })}</Hint>
                  <PhotoGrid
                    ids={p.photos}
                    max={limits.photosPerProduct}
                    showMain
                    gallery={productGallery(p)}
                    onAdd={(got) => store.update((s) => updateProduct(s, p.id, { photos: [...(s.items.find((x) => x.id === p.id)?.photos ?? []), ...got].slice(0, limits.photosPerProduct) }))}
                    onRemove={removePhoto}
                  />
                </>
              )}
            </FieldCard>

            <FieldCard icon="cash" label={t("f.price")} mark={mark(p, "price", "priceUnit")} labelId="ci-l-price">
              <div className="ci-two ci-two-unit">
                <div>
                  <Label htmlFor="ci-price">{t("f.price.label")}</Label>
                  <NumberField id="ci-price" value={p.price} onChange={(v) => set({ price: v })} suffix={t("f.currency")} />
                </div>
                <div>
                  <Label htmlFor="ci-punit">{t("f.priceUnit")}</Label>
                  <SelectField id="ci-punit" field="priceUnit" value={p.priceUnit} onChange={(v) => set({ priceUnit: v })} />
                </div>
              </div>
              <Hint>{t(unit ? (`f.price.ex.${unit}` as MessageKey) : "f.price.ex")}</Hint>
            </FieldCard>

            <FieldCard icon="ruler" label={sizeLabel} mark={sizeMark} labelId="ci-l-size">
              {asked === "width" ? (
                <DimField id="ci-wid" label={t("f.width")} value={p.width} onChange={(v) => set({ width: v })} />
              ) : (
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
              )}
              <Hint>{t(asked === "width" ? "f.size.ex.linear_m" : asked === "optional" ? "f.size.ex.sqm" : "f.size.ex")}</Hint>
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

          <ExtraSections product={p} set={set} />
          {panel?.extra}

          <div className="ci-edact">
            {!panel && (
              <button type="button" className="ci-btn" onClick={dup}>
                <Icon name="copy" />
                {t("ed.dup")}
              </button>
            )}
            {(panel ? panel.onDelete : !held || canDiscard) && (
              <button type="button" className="ci-btn ci-danger" onClick={() => void del()}>
                <Icon name="trash" />
                {sure ? t("ed.delSure") : t(held ? "ed.discard" : "ed.del")}
              </button>
            )}
            {held && !canDiscard && <Hint>{t(held === "waiting" ? "ed.delSent" : "ed.noDelete")}</Hint>}
          </div>
        </div>
      </div>

      <footer className="ci-sf">
        {panel ? (
          panel.footer
        ) : (
          <>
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
          </>
        )}
      </footer>
    </Sheet>
  );
}
