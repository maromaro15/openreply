"use client";

import { memo, useMemo, useState } from "react";
import { completeness, heldReason, missingEssentials, openQuestions, photoCount } from "@/lib/catalog/intake/client/completeness";
import { blobIdsOf, isUnsaved, needsSending, wasSent } from "@/lib/catalog/intake/client/state";
import type { CardGroup, PhoneProduct } from "@/lib/catalog/intake/client/types";
import { sizeAsked } from "@/lib/catalog/intake/schema";
import { useForm, useUi } from "./form-context";
import { Icon } from "./icons";
import type { MessageKey } from "./i18n";
import { PhotoThumb } from "./photos";

type Filter = "all" | "incomplete" | "questions" | "complete";
/** The order of the shared list: what the brand has, what waits, what is being filled. */
const GROUPS: CardGroup[] = ["approved", "waiting", "draft"];

export function Hero({ items, onOpen }: { items: PhoneProduct[]; onOpen: (id: string) => void }) {
  const { t } = useForm();
  const avg = items.length ? Math.round(items.reduce((n, p) => n + completeness(p), 0) / items.length) : 0;
  const photos = items.reduce((n, p) => n + photoCount(p), 0);
  return (
    <section className="ci-hero" aria-label={t("page.title")}>
      <span className="ci-eyebrow-pill">{t("hero.eyebrow")}</span>
      <h1>
        {t("hero.h1a")}
        <mark>{t("hero.h1mark")}</mark>
        {t("hero.h1b")}
      </h1>
      <p className="ci-lead">{t("hero.lead")}</p>
      <dl className="ci-stats">
        {(
          [
            [items.length, "stat.products"],
            [`${avg}%`, "stat.complete"],
            [photos, "stat.photos"],
          ] as [string | number, MessageKey][]
        ).map(([n, label]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>{n}</dd>
          </div>
        ))}
      </dl>
      {items.length > 0 && (
        <div className="ci-strips" role="list">
          {items.map((p) => {
            const pct = completeness(p);
            return (
              <button
                key={p.id}
                type="button"
                role="listitem"
                className={`ci-strip${pct === 100 ? " ci-full" : ""}${openQuestions(p) ? " ci-q" : ""}`}
                style={{ blockSize: `${Math.max(6, pct)}%` }}
                aria-label={`${p.name.trim() || t("card.unnamed")} ${pct}%`}
                onClick={() => onOpen(p.id)}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

/** One product on the list. Memoised: typing in the editor redraws only the product being edited. */
const Card = memo(function Card({ p, lost, listOn, onOpen }: { p: PhoneProduct; lost: boolean; listOn: boolean; onOpen: (id: string) => void }) {
  const { t, opt, lang } = useUi();
  const miss = missingEssentials(p);
  const pct = completeness(p);
  const q = openQuestions(p) > 0;
  const held = lost && !heldReason(p) ? "lost" : heldReason(p);
  const sent = wasSent(p);
  const sentNow = sent && !needsSending(p);
  const dims = (sizeAsked(p.priceUnit) === "width" ? [p.width] : [p.length, p.width]).filter((d) => d.value.trim()).map((d) => `${d.value.trim()} ${opt("unit", d.unit)}`);
  const meta = [dims.join(" × "), p.price.trim() && `${p.price.trim()} ${t("f.currency")}${p.priceUnit ? ` / ${opt("priceUnit", p.priceUnit)}` : ""}`].filter(Boolean).join(" · ");
  const list = miss.slice(0, 3).map((k) => t(`miss.${k}` as MessageKey));
  const heldKey = held ? (`card.held.${held}` as MessageKey) : null;
  return (
    <button type="button" className="ci-card" onClick={() => onOpen(p.id)}>
      <span className="ci-thumb">{p.photos[0] ? <PhotoThumb id={p.photos[0]} alt="" /> : <Icon name="camera" />}</span>
      <span className="ci-cbody">
        <span className="ci-cname">{p.name.trim() || t("card.unnamed")}</span>
        <span className="ci-pills">
          {q ? (
            <span className="ci-st ci-st-ask">{t("card.question")}</span>
          ) : pct === 100 ? (
            <span className="ci-st ci-st-ok">{t("card.complete")}</span>
          ) : (
            <span className="ci-st ci-st-miss">{t("card.missingN", { n: miss.length })}</span>
          )}
          {sentNow && <span className="ci-st ci-st-ok">{t("card.sent")}</span>}
          {p.failed && <span className="ci-st ci-st-bad">{t("card.failed")}</span>}
          {sent && !sentNow && !p.failed && <span className="ci-st ci-st-ask">{t("card.changed")}</span>}
          {listOn && isUnsaved(p) && <span className="ci-st ci-st-opt">{t("card.unsaved")}</span>}
        </span>
        <span className="ci-cmeta">{meta || t("card.nothing")}</span>
        {miss.length > 0 && (
          <span className="ci-cmiss">
            {t("card.missingList", { list: list.join(lang === "ar" ? "، " : ", ") })}
            {miss.length > 3 ? t("card.moreN", { n: miss.length - 3 }) : ""}
          </span>
        )}
        {heldKey && <span className="ci-cheld">{t(heldKey)}</span>}
        <span className="ci-cbar" aria-hidden="true">
          <span style={{ inlineSize: `${pct}%` }} />
        </span>
      </span>
    </button>
  );
});

export function ProductList({ items, onOpen, onAdd }: { items: PhoneProduct[]; onOpen: (id: string) => void; onAdd: () => void }) {
  const { t, store, shared } = useForm();
  const { missing } = store;
  const listOn = shared.mode === "on";
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const counts = useMemo(
    () => ({
      all: items.length,
      incomplete: items.filter((p) => completeness(p) < 100).length,
      questions: items.filter((p) => openQuestions(p) > 0).length,
      complete: items.filter((p) => completeness(p) === 100).length,
    }),
    [items],
  );
  const needle = q.trim().toLowerCase();
  const shown = items.filter((p) => {
    if (filter === "incomplete" && completeness(p) >= 100) return false;
    if (filter === "questions" && !openQuestions(p)) return false;
    if (filter === "complete" && completeness(p) < 100) return false;
    return !needle || `${p.name} ${p.colours.map((c) => c.code).join(" ")}`.toLowerCase().includes(needle);
  });
  return (
    <section aria-labelledby="ci-list-t">
      <div className="ci-sechead">
        <h2 id="ci-list-t">{t("list.title")}</h2>
        <span className="ci-count">{items.length}</span>
      </div>
      {items.length > 0 && (
        <label className="ci-search">
          <Icon name="search" />
          <input type="search" className="ci-in" value={q} placeholder={t("list.search")} aria-label={t("list.search")} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      {items.length > 0 && (
        <div className="ci-tabs" role="group" aria-label={t("list.title")}>
          {(["all", "incomplete", "questions", "complete"] as Filter[]).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(`filter.${f}` as MessageKey)}
              <span>{counts[f]}</span>
            </button>
          ))}
        </div>
      )}
      {(listOn ? GROUPS : [null]).map((group) => {
        // A card the server never saw is a draft of this phone.
        const part = group ? shown.filter((p) => (p.sync?.group ?? "draft") === group) : shown;
        if (group && part.length === 0) return null;
        return (
          <div key={group ?? "all"} className={group ? "ci-grp" : undefined}>
            {group && (
              <h3 className="ci-grph">
                {t(`grp.${group}` as MessageKey)}
                <span className="ci-count">{part.length}</span>
              </h3>
            )}
            {group === "approved" && <p className="ci-hint">{t("grp.approved.hint")}</p>}
            <div className="ci-list">
              {part.map((p) => (
                <Card key={p.id} p={p} listOn={listOn} lost={missing.size > 0 && blobIdsOf(p).some((id) => missing.has(id))} onOpen={onOpen} />
              ))}
            </div>
          </div>
        );
      })}
      <div className="ci-list">
        {items.length === 0 && <p className="ci-empty-note">{t("list.empty")}</p>}
        {items.length > 0 && shown.length === 0 && <p className="ci-empty-note">{t("list.noMatch")}</p>}
      </div>
      <button type="button" className="ci-addbig" onClick={onAdd}>
        <span className="ci-pls">
          <Icon name="plus" />
        </span>
        {t("list.add")}
      </button>
    </section>
  );
}
