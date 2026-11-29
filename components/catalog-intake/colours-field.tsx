"use client";

import { useState } from "react";
import { parseColourPaste } from "@/lib/catalog/intake/client/codes";
import { safeHex } from "@/lib/catalog/intake/client/colour";
import { randomId } from "@/lib/catalog/intake/client/ids";
import type { PhoneColour, PhoneProduct } from "@/lib/catalog/intake/client/types";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import { PhotoThumb } from "./photos";

/** The product's colours as tiles, a "paste the codes" box and the "one colour only" switch. */
export function ColoursField({
  product,
  onChange,
  onOpenStudio,
  labelledBy,
}: {
  product: PhoneProduct;
  onChange: (patch: Partial<PhoneProduct>) => void;
  onOpenStudio: (index: number) => void;
  labelledBy: string;
}) {
  const { t, toast } = useForm();
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const colours = product.colours;
  const atLimit = colours.length >= INTAKE_LIMITS.coloursPerProduct;

  const convert = () => {
    const parsed = parseColourPaste(text);
    if (!parsed.length) return toast({ text: t("col.pasteNone") });
    const next: PhoneColour[] = colours.map((c) => ({ ...c }));
    let added = 0;
    let updated = 0;
    for (const { code, name } of parsed) {
      const hit = next.find((c) => c.code === code);
      if (hit) {
        if (name && hit.name !== name) {
          hit.name = name;
          updated++;
        }
      } else if (next.length < INTAKE_LIMITS.coloursPerProduct) {
        next.push({ id: randomId(), code, name, hex: "", swatch: "", photos: [] });
        added++;
      }
    }
    onChange({ colours: next, singleColour: false });
    setText("");
    setPaste(false);
    toast({ text: updated ? t("col.pasteToastUpd", { n: added, m: updated }) : t("col.pasteToast", { n: added }) });
  };

  return (
    <div>
      <div className="ci-pcg" role="group" aria-labelledby={labelledBy}>
        {colours.map((c, i) => (
          <button type="button" key={c.id} className="ci-pcl" onClick={() => onOpenStudio(i)} aria-label={t("st.colourOf", { code: c.code || t("st.noCode") })}>
            <span className="ci-pcs" style={!c.swatch && c.hex ? { background: safeHex(c.hex) } : undefined} data-empty={!c.swatch && !c.hex ? "true" : undefined}>
              {c.swatch ? <PhotoThumb id={c.swatch} alt="" /> : !c.hex ? <Icon name="camera" /> : null}
              {c.photos.length > 0 && <span className="ci-pcb">{c.photos.length}</span>}
            </span>
            <span className="ci-pcc">{c.code || "—"}</span>
            <span className="ci-pcn">{c.name || t("col.noName")}</span>
          </button>
        ))}
        {!atLimit && (
          <button type="button" className="ci-pcl ci-pcl-add" onClick={() => onOpenStudio(-1)}>
            <span className="ci-pcs ci-pls">
              <Icon name="plus" />
            </span>
            <span className="ci-pcn">{t("col.new")}</span>
          </button>
        )}
      </div>
      <p className="ci-hint">{colours.length === 0 ? t("col.hintFirst") : colours.some((c) => !c.swatch && !c.hex) ? t("col.hintStripes") : ""}</p>
      <div className="ci-chips">
        <button type="button" className="ci-chip" aria-pressed={paste} onClick={() => setPaste((v) => !v)}>
          {t("col.paste")}
        </button>
        <button type="button" className="ci-chip" aria-pressed={product.singleColour} onClick={() => onChange({ singleColour: !product.singleColour })}>
          {product.singleColour && <Icon name="tick" />}
          {t("col.single")}
        </button>
      </div>
      {paste && (
        <div className="ci-pastebox">
          <textarea className="ci-in ci-area ci-ltr" dir="ltr" rows={4} value={text} placeholder={t("col.paste.ph")} aria-label={t("col.paste")} onChange={(e) => setText(e.target.value)} />
          <p className="ci-hint">{t("col.paste.hint")}</p>
          <button type="button" className="ci-btn ci-sm" onClick={convert}>
            {t("col.paste.go")}
          </button>
        </div>
      )}
    </div>
  );
}
