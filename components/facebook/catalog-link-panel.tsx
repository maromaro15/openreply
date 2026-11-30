"use client";

/**
 * A brand's catalog link, from its card on the Brands screen: make it, copy
 * it, turn it off, replace it, choose the code prefix of the products it
 * brings, and see whether the Telegram alert will reach anyone.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useFbI18n } from "@/lib/facebook/i18n/client";
import { useI18n } from "@/lib/i18n/provider";
import { CODE_PREFIX_INPUT, normalizePrefix } from "./catalog-review-helpers";

type LinkInfo = { enabled: boolean; url: string; codePrefix: string; hasPin: boolean; createdAt: string; lastUsedAt: string | null };
type State = { link: LinkInfo | null; pending: number; alerts: { brand: boolean; owner: boolean } };
type Action =
  | { action: "create" | "rotate" | "enable" | "disable" }
  | { action: "prefix"; codePrefix: string }
  | { action: "pin"; pin: string | null };

const smallButton =
  "min-h-9 rounded border border-border px-3 py-1.5 text-sm font-medium text-muted hover:text-foreground disabled:opacity-50";

export default function CatalogLinkPanel({
  workspaceId,
  onOpenReview,
}: {
  workspaceId: string;
  /** Selects the brand and opens its review screen. */
  onOpenReview: () => void;
}) {
  const { t } = useFbI18n();
  const { locale } = useI18n();
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [prefix, setPrefix] = useState("");
  const [pin, setPin] = useState("");
  const urlInput = useRef<HTMLInputElement>(null);
  const endpoint = `/api/agency/workspaces/${encodeURIComponent(workspaceId)}/catalog-link`;

  const apply = useCallback((payload: State) => {
    setState({ link: payload.link, pending: payload.pending, alerts: payload.alerts });
    setPrefix(payload.link?.codePrefix ?? "");
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint, { cache: "no-store" })
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled) return;
        if (payload?.success) apply(payload);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint, apply]);

  async function send(body: Action) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) setError(t("Something went wrong. Please try again."));
      else {
        apply(payload);
        setPin("");
        setConfirmRotate(false);
        setCopied(false);
      }
    } catch {
      setError(t("Could not reach the server. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard (an insecure page): select it so the owner can copy by hand.
      urlInput.current?.select();
    }
  }

  if (failed) return <p className="text-sm text-error">{t("Could not load the catalog link.")}</p>;
  if (!state) return <div className="h-24 rounded bg-surface-hover" aria-busy />;

  const { link, pending, alerts } = state;
  const prefixValid = CODE_PREFIX_INPUT.test(prefix);

  return (
    <div className="space-y-3 rounded border border-border bg-background p-3 text-sm">
      <p className="text-xs text-muted">
        {t("Send this link to the shop owner. They fill in their products from their phone, and you review them here.")}
      </p>

      {!link ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void send({ action: "create" })}
          className="min-h-10 rounded bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
        >
          {busy ? t("Working…") : t("Create the link")}
        </button>
      ) : (
        <>
          <p className={link.enabled ? "font-medium text-success" : "font-medium text-warning"}>
            {link.enabled ? t("The link is on") : t("The link is off: the shop owner cannot send anything")}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              ref={urlInput}
              readOnly
              value={link.url}
              dir="ltr"
              aria-label={t("Catalog link")}
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 rounded border border-border bg-surface px-3 py-2 text-sm text-foreground"
            />
            <button type="button" onClick={() => void copy(link.url)} className={smallButton}>
              {copied ? t("Copied") : t("Copy")}
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void send({ action: link.enabled ? "disable" : "enable" })}
              className={smallButton}
            >
              {link.enabled ? t("Turn it off") : t("Turn it on")}
            </button>
            {!confirmRotate && (
              <button type="button" disabled={busy} onClick={() => setConfirmRotate(true)} className={smallButton}>
                {t("New link")}
              </button>
            )}
          </div>
          {confirmRotate && (
            <div className="space-y-2 rounded border border-warning/40 bg-warning/10 p-3">
              <p className="text-foreground">{t("The old link stops working. Make a new one?")}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void send({ action: "rotate" })}
                  className="min-h-9 rounded bg-accent px-3 py-1.5 text-sm font-semibold text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
                >
                  {busy ? t("Working…") : t("Yes, make a new link")}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmRotate(false)} className={smallButton}>
                  {t("Cancel")}
                </button>
              </div>
            </div>
          )}

          <form
            className="space-y-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (prefixValid && prefix !== link.codePrefix) void send({ action: "prefix", codePrefix: prefix });
            }}
          >
            <label htmlFor={`prefix-${workspaceId}`} className="block text-xs text-muted">
              {t("Code prefix of the new products")}
            </label>
            <div className="flex gap-2">
              <input
                id={`prefix-${workspaceId}`}
                value={prefix}
                onChange={(event) => setPrefix(normalizePrefix(event.target.value))}
                maxLength={6}
                dir="ltr"
                className="w-28 rounded border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground"
              />
              <button
                type="submit"
                disabled={busy || !prefixValid || prefix === link.codePrefix}
                className={smallButton}
              >
                {t("Save")}
              </button>
            </div>
          </form>

          <form
            className="space-y-1 border-t border-border pt-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (/^\d{6}$/.test(pin)) void send({ action: "pin", pin });
            }}
          >
            <label htmlFor={`pin-${workspaceId}`} className="block text-xs font-semibold text-foreground">
              {t("Code of the shared list (6 digits)")}
            </label>
            <p className={link.hasPin ? "text-xs text-success" : "text-xs text-muted"}>
              {link.hasPin
                ? t("The shared list is on: whoever opens the link and knows the code sees the brand's products and can add to them. Every change still waits for your review.")
                : t("No code: the link only sends products and shows nothing. Set a code and give it to the shop owner to turn the shared list on.")}
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                id={`pin-${workspaceId}`}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                dir="ltr"
                placeholder={link.hasPin ? "••••••" : "000000"}
                className="w-28 rounded border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground"
              />
              <button type="submit" disabled={busy || !/^\d{6}$/.test(pin)} className={smallButton}>
                {link.hasPin ? t("Change the code") : t("Save")}
              </button>
              {link.hasPin && (
                <button type="button" disabled={busy} onClick={() => void send({ action: "pin", pin: null })} className={smallButton}>
                  {t("Remove the code")}
                </button>
              )}
            </div>
            {link.hasPin && <p className="text-xs text-muted">{t("A new code makes every phone ask for it again.")}</p>}
          </form>

          <p className="text-xs text-muted">
            {t("Last used")}:{" "}
            {link.lastUsedAt
              ? new Date(link.lastUsedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
              : t("Never")}
          </p>

          <div className="space-y-1 border-t border-border pt-2 text-xs">
            <p className="font-semibold text-foreground">{t("Telegram alert when products arrive")}</p>
            <p className={alerts.brand ? "text-success" : "text-muted"}>
              {alerts.brand ? t("It reaches the brand's Telegram.") : t("The brand has no Telegram connected: it gets no alert.")}
            </p>
            <p className={alerts.owner ? "text-success" : "text-warning"}>
              {alerts.owner
                ? t("It reaches you.")
                : t("It does not reach you: add your Telegram under Alerts in your main workspace.")}
            </p>
          </div>
        </>
      )}

      {pending > 0 && (
        <button type="button" onClick={onOpenReview} className="text-sm font-medium text-foreground underline underline-offset-2">
          {t("{count} waiting for review", { count: pending })}
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}
