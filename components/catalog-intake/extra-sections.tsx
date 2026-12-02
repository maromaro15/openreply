"use client";

import { useId, useState, type ReactNode } from "react";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";
import { sellDetailsAsked } from "@/lib/catalog/intake/schema";
import { FaqField } from "./faq-field";
import { AreaField, DimField, Hint, Label, NumberField, SelectField, Seg, TextField, Multi } from "./fields";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import type { MessageKey } from "./i18n";

const filled = (...vals: (string | string[] | boolean)[]) => vals.filter((v) => (Array.isArray(v) ? v.length > 0 : typeof v === "boolean" ? v : v.trim() !== "")).length;

/** One collapsible group of optional fields. Closed to begin with; the count says how many are filled. */
export function Group({ title, count, total, children }: { title: string; count: number; total: number; children: ReactNode }) {
  const { t } = useForm();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="ci-acc" data-open={open}>
      <button type="button" className="ci-acch" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <span className="ci-acct">{title}</span>
        <span className="ci-acccount">{t("ed.groupCount", { n: count, m: total })}</span>
        <span className="ci-accplus" aria-hidden="true">
          <Icon name="plus" />
        </span>
      </button>
      <div id={id} className="ci-accb" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

function Row({ label, htmlFor, id, hint, children }: { label: MessageKey; htmlFor?: string; id?: string; hint?: MessageKey; children: ReactNode }) {
  const { t } = useForm();
  return (
    <div className="ci-row">
      <Label htmlFor={htmlFor} id={id}>
        {t(label)}
      </Label>
      {children}
      {hint && <Hint>{t(hint)}</Hint>}
    </div>
  );
}

/** The optional information, in the old form's five sections. */
export function ExtraSections({ product: p, set }: { product: PhoneProduct; set: (patch: Partial<PhoneProduct>) => void }) {
  const { t, limits, panel } = useForm();
  // Asked only when the price is by the metre or the square metre: otherwise the price and the size already said it.
  const sell = sellDetailsAsked(p.priceUnit);
  // By the carton, how much is in one is what the bot's calculator divides by.
  const qty = sell || p.priceUnit === "carton";
  return (
    <div className="ci-extra">
      <div className="ci-extrah">
        <span className="ci-eyebrow">{t("ed.extraEyebrow")}</span>
        <h3>
          {t("ed.extraTitleA")}
          <mark>{t("ed.extraTitleMark")}</mark>
        </h3>
        <p>{t("ed.extraSub")}</p>
      </div>

      <Group title={t("g.look")} count={filled(p.look, p.thickness.value)} total={2}>
        <Row label="f.look" id="ci-l-look">
          <Multi field="look" value={p.look} onChange={(v) => set({ look: v })} labelledBy="ci-l-look" max={12} />
        </Row>
        <Row label="f.thickness" htmlFor="ci-thk" hint="f.thickness.ex">
          <DimField id="ci-thk" label={t("f.thickness")} value={p.thickness} onChange={(v) => set({ thickness: v })} />
        </Row>
      </Group>

      <Group title={t("g.sell")} count={filled(...(sell ? [p.sellBy] : []), ...(qty ? [p.qtyPerUnit] : []), p.wholesalePrice, p.wholesaleMin)}
        total={2 + Number(sell) + Number(qty)}
      >
        {sell && (
          <Row label="f.sellBy" htmlFor="ci-sell" hint="f.sellBy.hint">
            <SelectField id="ci-sell" field="sellBy" value={p.sellBy} onChange={(v) => set({ sellBy: v })} />
          </Row>
        )}
        {qty && (
          <Row label="f.qty" htmlFor="ci-qty" hint="f.qty.ph">
            <TextField id="ci-qty" value={p.qtyPerUnit} onChange={(v) => set({ qtyPerUnit: v })} maxLength={120} />
          </Row>
        )}
        <Row label="f.wprice" htmlFor="ci-wp" hint="f.wprice.ex">
          <NumberField id="ci-wp" value={p.wholesalePrice} onChange={(v) => set({ wholesalePrice: v })} suffix={t("f.currency")} />
        </Row>
        <Row label="f.wmin" htmlFor="ci-wm" hint="f.wmin.ph">
          <TextField id="ci-wm" value={p.wholesaleMin} onChange={(v) => set({ wholesaleMin: v })} maxLength={120} />
        </Row>
      </Group>

      <Group title={t("g.where")} count={filled(p.places, p.water, p.heat, p.features)} total={4}>
        <Row label="f.places" id="ci-l-places">
          <Multi field="places" value={p.places} onChange={(v) => set({ places: v })} labelledBy="ci-l-places" max={15} />
        </Row>
        <Row label="f.water" id="ci-l-water">
          <Seg field="yesSomeNo" value={p.water} onChange={(v) => set({ water: v })} labelledBy="ci-l-water" />
        </Row>
        <Row label="f.heat" id="ci-l-heat">
          <Seg field="yesSomeNo" value={p.heat} onChange={(v) => set({ heat: v })} labelledBy="ci-l-heat" />
        </Row>
        <Row label="f.features" id="ci-l-feats">
          <Multi field="features" value={p.features} onChange={(v) => set({ features: v })} labelledBy="ci-l-feats" max={20} />
        </Row>
      </Group>

      <Group title={t("g.install")} count={filled(p.install, p.warranty)} total={2}>
        <Row label="f.install" id="ci-l-inst">
          <Multi field="install" value={p.install} onChange={(v) => set({ install: v })} labelledBy="ci-l-inst" max={10} />
        </Row>
        <Row label="f.warranty" htmlFor="ci-war">
          <SelectField id="ci-war" field="warranty" value={p.warranty} onChange={(v) => set({ warranty: v })} />
        </Row>
      </Group>

      <Group
        title={t("g.faq")}
        count={filled(p.faq.some((q) => q.question.trim()) ? "x" : "", p.comparison, p.forWhom, p.landingUrl, p.description, panel ? "" : p.privateNote)}
        total={panel ? 5 : 6}
      >
        <Row label="f.faq" id="ci-l-faq" hint="f.faq.ex">
          <FaqField value={p.faq} onChange={(v) => set({ faq: v.slice(0, limits.faqPerProduct) })} />
        </Row>
        <Row label="f.comparison" htmlFor="ci-cmp" hint="f.comparison.ph">
          <AreaField id="ci-cmp" value={p.comparison} onChange={(v) => set({ comparison: v })} maxLength={limits.comparison} />
        </Row>
        <Row label="f.forWhom" htmlFor="ci-fw" hint="f.forWhom.ph">
          <AreaField id="ci-fw" rows={2} value={p.forWhom} onChange={(v) => set({ forWhom: v })} maxLength={limits.forWhom} />
        </Row>
        <Row label="f.landingUrl" htmlFor="ci-url" hint="f.landingUrl.ex">
          <TextField id="ci-url" ltr inputMode="url" value={p.landingUrl} onChange={(v) => set({ landingUrl: v })} placeholder="https://…" maxLength={limits.landingUrl} />
        </Row>
        <Row label="f.description" htmlFor="ci-desc" hint="f.description.hint">
          <AreaField id="ci-desc" rows={4} value={p.description} onChange={(v) => set({ description: v })} maxLength={limits.description} />
        </Row>
        {/* A note for whoever reviews the send: the dashboard saves the card itself, nobody reviews it. */}
        {!panel && (
          <Row label="f.private" htmlFor="ci-priv" hint="f.private.hint">
            <AreaField id="ci-priv" value={p.privateNote} onChange={(v) => set({ privateNote: v })} maxLength={1000} />
          </Row>
        )}
      </Group>
    </div>
  );
}
