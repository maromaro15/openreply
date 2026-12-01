"use client";

import { memo, useMemo, useState } from "react";
import { completeness, heldReason, missingEssentials, openQuestions, photoCount, toSend } from "@/lib/catalog/intake/client/completeness";
import { blobIdsOf, isUnsaved, needsSending, wasSent } from "@/lib/catalog/intake/client/state";
import type { CardGroup, PhoneProduct } from "@/lib/catalog/intake/client/types";
import { sizeAsked } from "@/lib/catalog/intake/schema";
import { useForm, useUi } from "./form-context";
import { Icon, type IconName } from "./icons";
import type { MessageKey, Translate } from "./i18n";
import { PhotoThumb } from "./photos";

type Filter = "all" | "incomplete" | "questions" | "complete";
/** The three parts of the shared list, as its tabs: what the brand has, what waits, what is being filled. */
const GROUPS: CardGroup[] = ["approved", "waiting", "draft"];
const TAG_ICON: Record<CardGroup, IconName> = { approved: "tick", waiting: "clock", draft: "pen" };
const groupOf = (p: PhoneProduct): CardGroup => p.sync?.group ?? "draft"; // a card the server never saw is a draft of this phone

/** What a card is on the shared list, in its part's colour. `text` says something else in that colour (an edit not sent yet, an edit under review). */
export function StatusTag({ group, text }: { group: CardGroup; text?: string }) {
  const { t } = useUi();
  return (
    <span className="ci-tagst" data-g={group}>
      <Icon name={TAG_ICON[group]} />
      {text ?? t(`tag.${group}` as MessageKey)}
    </span>
  );
}

/** A product in one line under its name: its size and its price. */
export function metaLine(p: PhoneProduct, t: Translate, opt: (field: "unit" | "priceUnit", value: string) => string): string {
  const dims = (sizeAsked(p.priceUnit) === "width" ? [p.width] : [p.length, p.width]).filter((d) => d.value.trim()).map((d) => `${d.value.trim()} ${opt("unit", d.unit)}`);
  return [dims.join(" × "), p.price.trim() && `${p.price.trim()} ${t("f.currency")}${p.priceUnit ? ` / ${opt("priceUnit", p.priceUnit)}` : ""}`].filter(Boolean).join(" · ");
}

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
const Card = memo(function Card({ p, lost, onOpen }: { p: PhoneProduct; lost: boolean; onOpen: (id: string) => void }) {
  const { t, opt, lang } = useUi();
  const miss = missingEssentials(p);
  const pct = completeness(p);
  const q = openQuestions(p) > 0;
  const held = lost && !heldReason(p) ? "lost" : heldReason(p);
  const sent = wasSent(p);
  const sentNow = sent && !needsSending(p);
  const meta = metaLine(p, t, opt);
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

/**
 * One product of the shared list: what it is (its tag and its colour) and the
 * one thing to do with it: send it when it is ready and changed, else finish
 * a draft or edit a product. While several are being chosen, a tap chooses.
 */
const ListCard = memo(function ListCard({
  p,
  lost,
  sendable,
  picked,
  onOpen,
  onSend,
  onToggle,
}: {
  p: PhoneProduct;
  lost: boolean;
  sendable: boolean;
  /** null: nobody is choosing. */
  picked: boolean | null;
  onOpen: (id: string) => void;
  onSend: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const { t, opt, lang } = useUi();
  const group = groupOf(p);
  // "Cannot be sent" is only said of a card that has something to send: a live product nobody touched is not waiting for a send.
  const held = group !== "draft" && !needsSending(p) ? null : lost && !heldReason(p) ? "lost" : heldReason(p);
  const miss = group === "draft" ? missingEssentials(p) : [];
  const picking = picked !== null;
  return (
    <article className="ci-pc" data-g={group} data-picked={picked || undefined} data-off={(picking && !sendable) || undefined}>
      <button
        type="button"
        className="ci-pcmain"
        role={picking ? "checkbox" : undefined}
        aria-checked={picking ? !!picked : undefined}
        disabled={picking && !sendable}
        onClick={() => (picking ? onToggle(p.id) : onOpen(p.id))}
      >
        <span className="ci-thumb">{p.photos[0] ? <PhotoThumb id={p.photos[0]} alt="" /> : <Icon name="camera" />}</span>
        <span className="ci-cbody">
          <span className="ci-cname">{p.name.trim() || t("card.unnamed")}</span>
          <StatusTag group={group} />
          {/* A change of a sent card that nobody sent yet; else, an edit of a live product still under review. */}
          {group !== "draft" && needsSending(p) ? <StatusTag group="draft" text={t("tag.edited")} /> : p.sync?.pending ? <StatusTag group="waiting" text={t("tag.pending")} /> : null}
          {held ? <span className="ci-cheld">{t(`card.held.${held}` as MessageKey)}</span> : <span className="ci-cmeta">{metaLine(p, t, opt) || t("card.nothing")}</span>}
          {!held && miss.length > 0 && (
            <span className="ci-cmiss">
              {t("card.missingList", { list: miss.slice(0, 3).map((k) => t(`miss.${k}` as MessageKey)).join(lang === "ar" ? "، " : ", ") })}
              {miss.length > 3 ? t("card.moreN", { n: miss.length - 3 }) : ""}
            </span>
          )}
          {p.failed && <span className="ci-cheld">{t("card.failed")}</span>}
          {isUnsaved(p) && <span className="ci-cmeta">{t("card.unsaved")}</span>}
        </span>
      </button>
      {picking ? (
        <span className="ci-pick" aria-hidden="true">
          <Icon name="tick" />
        </span>
      ) : sendable ? (
        <button type="button" className="ci-act ci-go" onClick={() => onSend(p.id)}>
          <Icon name="send" flip />
          {t("send.button")}
        </button>
      ) : (
        <button type="button" className="ci-act" onClick={() => onOpen(p.id)}>
          {group !== "draft" && <Icon name="pen" />}
          {t(group === "draft" ? "card.finish" : "card.edit")}
        </button>
      )}
    </article>
  );
});

/** The brand's shared list: its three parts as tabs, a search over all of them, and each card's own button. */
function SharedList({
  items,
  onOpen,
  onAdd,
  onSend,
  picked,
  onPick,
}: {
  items: PhoneProduct[];
  onOpen: (id: string) => void;
  onAdd: () => void;
  onSend: (id: string) => void;
  picked: ReadonlySet<string> | null;
  onPick: (picked: ReadonlySet<string> | null) => void;
}) {
  const { t, store } = useForm();
  const { missing } = store;
  const [q, setQ] = useState("");
  const [chosenTab, setTab] = useState<CardGroup | null>(null);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g, items.filter((p) => groupOf(p) === g).length])) as Record<CardGroup, number>, [items]);
  // It opens on the brand's products; a brand that has none yet opens on what is being filled.
  const tab = chosenTab ?? (["approved", "draft", "waiting"] as const).find((g) => counts[g] > 0) ?? "approved";
  const sendable = useMemo(() => new Set(toSend(items, missing).map((p) => p.id)), [items, missing]);
  const needle = q.trim().toLowerCase();
  // A search looks in the three parts at once: "is it there already?" has one answer.
  const shown = needle
    ? GROUPS.flatMap((g) => items.filter((p) => groupOf(p) === g && `${p.name} ${p.colours.map((c) => c.code).join(" ")}`.toLowerCase().includes(needle)))
    : items.filter((p) => groupOf(p) === tab);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPick(next);
  };
  const canPick = sendable.size > 1 && shown.some((p) => sendable.has(p.id));
  return (
    <section aria-labelledby="ci-list-t">
      <div className="ci-sechead">
        <h2 id="ci-list-t">{t("list.title")}</h2>
        <button type="button" className="ci-new" onClick={onAdd}>
          <Icon name="plus" />
          {t("list.new")}
        </button>
      </div>
      <label className="ci-search">
        <Icon name="search" />
        <input type="search" className="ci-in" value={q} placeholder={t("list.search")} aria-label={t("list.search")} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!needle && (
        <div className="ci-secs" role="group" aria-label={t("list.title")}>
          {GROUPS.map((g) => (
            <button key={g} type="button" className="ci-sec" data-g={g} aria-pressed={tab === g} onClick={() => setTab(g)}>
              <b>{counts[g]}</b>
              <span>{t(`grp.${g}` as MessageKey)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="ci-secnote">
        <span>{picked ? t("pick.hint") : needle ? t("list.found", { n: shown.length }) : t(`grp.${tab}.hint` as MessageKey)}</span>
        {picked ? (
          <button type="button" className="ci-link" onClick={() => onPick(null)}>
            {t("pick.cancel")}
          </button>
        ) : (
          canPick && (
            <button type="button" className="ci-link" onClick={() => onPick(new Set())}>
              {t("pick.start")}
            </button>
          )
        )}
      </div>
      <div className="ci-list">
        {shown.map((p) => (
          <ListCard
            key={p.id}
            p={p}
            lost={missing.size > 0 && blobIdsOf(p).some((id) => missing.has(id))}
            sendable={sendable.has(p.id)}
            picked={picked ? picked.has(p.id) : null}
            onOpen={onOpen}
            onSend={onSend}
            onToggle={toggle}
          />
        ))}
        {shown.length === 0 && <p className="ci-empty-note">{t(needle ? "list.noMatch" : "grp.empty")}</p>}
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

type ListProps = {
  items: PhoneProduct[];
  onOpen: (id: string) => void;
  onAdd: () => void;
  /** Sends this product alone. */
  onSend: (id: string) => void;
  /** The products chosen to go together; null while nobody is choosing. */
  picked: ReadonlySet<string> | null;
  onPick: (picked: ReadonlySet<string> | null) => void;
};

/** The products: the brand's shared list when the link has a code, else what this phone holds. */
export function ProductList(props: ListProps) {
  const { shared } = useForm();
  return shared.mode === "on" ? <SharedList {...props} /> : <PhoneList {...props} />;
}

function PhoneList({ items, onOpen, onAdd }: ListProps) {
  const { t, store } = useForm();
  const { missing } = store;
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
      <div className="ci-list">
        {shown.map((p) => (
          <Card key={p.id} p={p} lost={missing.size > 0 && blobIdsOf(p).some((id) => missing.has(id))} onOpen={onOpen} />
        ))}
      </div>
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
