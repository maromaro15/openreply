"use client";

import { useEffect, useState } from "react";
import { sharedColourCodes } from "@/lib/catalog/intake/client/colours";
import { heldCounts, photoCount, splitReady, toSend } from "@/lib/catalog/intake/client/completeness";
import { needsSending } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import type { MessageKey } from "./i18n";
import type { Send, SendRow } from "./use-send";

const ERR: Record<string, MessageKey> = {
  link_off: "err.link_off",
  invalid: "err.invalid",
  too_large: "err.too_large",
  not_an_image: "err.not_an_image",
  unreadable_image: "err.unreadable_image",
  missing_images: "err.missing_images",
  brand_full: "err.brand_full",
  rate_limited: "err.rate_limited",
  busy: "err.busy",
  network: "err.network",
  storage: "err.storage",
  submit_too_large: "err.submit_too_large",
  none_sent: "send.noneSent",
};

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOnline(navigator.onLine !== false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

function Rows({ rows }: { rows: SendRow[] }) {
  const { t } = useForm();
  return (
    <ul className="ci-res">
      {rows.map((r) => (
        <li key={r.id} data-status={r.status}>
          <b>{r.name || t("card.unnamed")}</b>
          <span>{t(`send.res.${r.status}` as MessageKey)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The send card: what is ready, the button, live progress, and what happened. With products chosen on the list, the button sends those only. */
export function SendCard({ items, send, picked, onSent }: { items: PhoneProduct[]; send: Send; picked: ReadonlySet<string> | null; onSent: () => void }) {
  const { t, lang, store, shared: list } = useForm();
  const { ui, start, stop, reset } = send;
  const online = useOnline();
  // Held back: only what would have gone. A live product of the list that nobody changed is not counted.
  const held = splitReady(items, store.missing).held.filter((h) => needsSending(h.product));
  const all = toSend(items, store.missing);
  // While products are being chosen, the button sends the chosen ones (none chosen: nothing).
  const going = !picked ? all : picked.size ? toSend(items, store.missing, picked) : [];
  const photos = items.reduce((n, p) => n + photoCount(p), 0);
  const running = ui.kind === "running";
  // Said before the send, never blocking: one colour code in two products leaves the bot unable to tell which one a buyer means.
  const shared = sharedColourCodes(items)
    .map((s) => `${s.code} (${s.products.map((name) => `«${name || t("card.unnamed")}»`).join(lang === "ar" ? " و" : " et ")})`)
    .join(lang === "ar" ? "، " : ", ");
  const prog = running ? ui.progress : null;
  const pct = prog?.phase === "uploading" && prog.total ? Math.round((prog.done / prog.total) * 100) : prog?.phase === "submitting" ? 100 : 0;

  return (
    <section className="ci-send" id="ci-send" aria-labelledby="ci-send-t">
      <h2 id="ci-send-t">{t("send.title")}</h2>
      {items.length === 0 ? (
        <p className="ci-sinfo">{t("send.empty")}</p>
      ) : (
        <p className="ci-sinfo">
          {picked ? t("send.picked", { n: going.length, of: all.length }) : all.length > 0 ? t("send.ready", { n: all.length }) : t("send.nothingNew")}
          {" · "}
          {t("send.photosInfo", { n: photos })}
          {held.length > 0 && (
            <>
              <br />
              {[t("send.heldPrefix"), (["name", "photo", "both", "lost"] as const).filter((r) => heldCounts(held)[r]).map((r) => t(`send.held.${r}` as MessageKey, { n: heldCounts(held)[r] })).join(" · ")].join(" ")}
            </>
          )}
        </p>
      )}

      {running && (
        <div className="ci-prog" role="status" aria-live="polite">
          {ui.kind === "running" && ui.batch.n > 1 && (
            <p>
              <b>{t("send.batch", { i: ui.batch.i, n: ui.batch.n })}</b>
            </p>
          )}
          {prog?.phase === "uploading" && prog.total > 0 && (
            <p>
              <b>{t("send.uploading", { i: Math.min(prog.done + 1, prog.total), n: prog.total })}</b>
              {prog.product && <span> · {t("send.uploadingFor", { name: prog.product })}</span>}
            </p>
          )}
          {prog?.phase === "submitting" && <p>{t("send.submitting")}</p>}
          {!prog && <p>{t("send.submitting")}</p>}
          <div className="ci-pbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ inlineSize: `${pct}%` }} />
          </div>
          {!online && <p className="ci-pnote">{t("send.offline")}</p>}
          {online && prog?.waitMs ? <p className="ci-pnote">{t("send.retryIn", { s: Math.ceil(prog.waitMs / 1000) })}</p> : null}
          <button type="button" className="ci-btn ci-dk2" onClick={stop}>
            {t("send.stop")}
          </button>
        </div>
      )}

      {!running && shared && (
        <div className="ci-alert" role="status">
          <p>{t("send.sharedCodes", { list: shared })}</p>
        </div>
      )}

      {!running && (
        <button
          type="button"
          className="ci-cta ci-cta-send"
          disabled={going.length === 0}
          onClick={() => void start(picked ? going.map((p) => p.id) : undefined).then((ok) => ok && onSent())}
        >
          <Icon name="send" flip />
          {ui.kind === "error"
            ? t("send.retry")
            : picked
              ? t("send.buttonPicked", { n: going.length })
              : list.mode === "on" && all.length
                ? t("send.buttonAll", { n: all.length })
                : t("send.button")}
        </button>
      )}

      {ui.kind === "error" && (
        <div className="ci-alert" role="alert">
          <p>{ui.code === "cancelled" ? t("send.stopped") : t(ERR[ui.code] ?? "err.unknown")}</p>
          <p>{t("err.saved")}</p>
          {ui.rows.length > 0 && <Rows rows={ui.rows} />}
        </div>
      )}
      {ui.kind === "done" && (
        <div className="ci-done" role="status">
          <h3>{t("send.doneTitle", { n: ui.rows.filter((r) => r.status !== "lost" && r.status !== "failed" && r.status !== "unchanged").length })}</h3>
          <p>{t("send.doneNote")}</p>
          <Rows rows={ui.rows} />
          <button type="button" className="ci-btn ci-dk2 ci-sm" onClick={reset}>
            {t("ok")}
          </button>
        </div>
      )}
      <p className="ci-snote">{t("send.note")}</p>
    </section>
  );
}
