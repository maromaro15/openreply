"use client";

/**
 * The review screen of the products sent through the brand's catalog link.
 *
 * "Accept all" is the one shortcut: it stays hidden until the owner has
 * scrolled to the end of the list (a sentinel after the last card), asks for
 * confirmation with the count, and sends exactly the ids on screen. The
 * server still takes only drafts of the catalog link.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { selectWorkspace } from "@/lib/agency/actions";
import type { ReviewDraft } from "@/lib/catalog/intake/review";
import { translateReason } from "@/lib/facebook/i18n";
import { useFbI18n } from "@/lib/facebook/i18n/client";
import CatalogReviewCard from "./catalog-review-card";
import PhotoLightbox from "./catalog-review-lightbox";

type Skipped = { id: string; name: string; reason: string; message: string };
type Outcome = { approved: number; skipped: Skipped[] };

export default function CatalogReview({
  switchToWorkspaceId,
  linkForeign,
  canManage,
}: {
  /** `?brand=` named another brand of this user: switch to it first. */
  switchToWorkspaceId: string | null;
  linkForeign: boolean;
  canManage: boolean;
}) {
  const { t } = useFbI18n();
  const [switching, setSwitching] = useState(Boolean(switchToWorkspaceId));
  const [switchFailed, setSwitchFailed] = useState(false);
  const [drafts, setDrafts] = useState<ReviewDraft[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string>>(new Set());

  // A link for another brand: switch, then reload this screen in that brand.
  useEffect(() => {
    if (!switchToWorkspaceId) return;
    let cancelled = false;
    selectWorkspace(switchToWorkspaceId)
      .then((result) => {
        if (cancelled) return;
        if (result.ok) window.location.replace("/facebook/products/review");
        else {
          setSwitchFailed(true);
          setSwitching(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setSwitchFailed(true);
        setSwitching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [switchToWorkspaceId]);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/catalog/intake/drafts", { cache: "no-store" });
      if (response.status === 403) {
        setDenied(true);
        return;
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        setLoadFailed(true);
        return;
      }
      const list = payload.products as ReviewDraft[];
      // A card the owner has not been shown yet: the end of the list is not reached any more.
      if (list.some((draft) => !seen.current.has(draft.id))) setReachedEnd(false);
      seen.current = new Set(list.map((draft) => draft.id));
      setDrafts(list);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    if (switching || linkForeign) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the list once the brand is the right one
    void load();
  }, [switching, linkForeign, load]);

  const count = drafts?.length ?? 0;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || reachedEnd || count === 0) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setReachedEnd(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [reachedEnd, count]);

  function gone(id: string) {
    setDrafts((current) => (current ? current.filter((draft) => draft.id !== id) : current));
  }

  async function approveAll() {
    if (!drafts || approving) return;
    // Exactly what is on screen now, and nothing else.
    const ids = drafts.map((draft) => draft.id);
    setApproving(true);
    setApproveError(null);
    try {
      const response = await fetch("/api/catalog/intake/approve-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        setApproveError(payload?.error ? translateReason(t, payload.error) : t("Something went wrong. Please try again."));
        return;
      }
      setOutcome({ approved: payload.approved, skipped: payload.skipped });
      setConfirming(false);
      await load();
    } catch {
      setApproveError(t("Could not reach the server. Please try again."));
    } finally {
      setApproving(false);
    }
  }

  if (linkForeign || switchFailed) {
    return (
      <p role="alert" className="text-sm text-error">
        {linkForeign ? t("This link is for a brand you are not a member of.") : t("Could not switch brand. Please try again.")}
      </p>
    );
  }
  if (switching) return <div className="panel h-32 rounded" aria-busy />;
  if (denied) return <p className="text-sm text-muted">{t("You do not have access to this screen.")}</p>;
  if (loadFailed && !drafts) return <p className="text-sm text-error">{t("Could not load the products.")}</p>;
  if (!drafts) return <div className="panel h-48 rounded" aria-busy />;

  return (
    <div className="mx-auto max-w-3xl min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          {t("The bot reads none of these until you accept them.")}
        </p>
        <Link href="/facebook/products?status=DRAFT" className="text-sm text-foreground underline underline-offset-2">
          {t("All the drafts")}
        </Link>
      </div>

      {outcome && (
        <section role="status" className="panel space-y-2 rounded p-4 text-sm">
          <p className="font-semibold text-foreground">{t("{count} accepted", { count: outcome.approved })}</p>
          {outcome.skipped.length > 0 && (
            <>
              <p className="text-warning">{t("{count} not accepted, they need you:", { count: outcome.skipped.length })}</p>
              <ul className="space-y-1">
                {outcome.skipped.map((item) => (
                  <li key={item.id} className="break-words text-foreground" dir="auto">
                    <Link href={`/facebook/products/${item.id}`} className="font-medium underline underline-offset-2">
                      {item.name}
                    </Link>
                    <span className="text-muted"> — {translateReason(t, item.message)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button
            type="button"
            onClick={() => setOutcome(null)}
            className="rounded border border-border px-3 py-1.5 text-sm text-muted hover:text-foreground"
          >
            {t("Close")}
          </button>
        </section>
      )}

      {drafts.length === 0 ? (
        <div className="panel rounded p-6 text-sm text-muted">
          {t("Nothing waiting. Products your shop owners send through the catalog link show up here.")}
        </div>
      ) : (
        <>
          <ul className="space-y-4">
            {drafts.map((draft) => (
              <li key={draft.id} className="min-w-0">
                <CatalogReviewCard
                  draft={draft}
                  canManage={canManage}
                  locked={approving}
                  onOpenPhoto={setPhoto}
                  onGone={gone}
                />
              </li>
            ))}
          </ul>

          <div ref={sentinel} aria-hidden className="h-px" />

          {canManage && !reachedEnd && (
            <p className="text-center text-xs text-muted">{t("Scroll to the end of the list to accept them all at once.")}</p>
          )}
          {canManage && reachedEnd && (
            <section className="panel space-y-3 rounded p-4">
              {confirming ? (
                <div className="space-y-3">
                  <p className="text-sm font-semibold text-foreground">
                    {t("Accept {count} products? The bot starts using them.", { count: drafts.length })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={approving}
                      onClick={() => void approveAll()}
                      className="min-h-10 rounded bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
                    >
                      {approving ? t("Working…") : t("Yes, accept them")}
                    </button>
                    <button
                      type="button"
                      disabled={approving}
                      onClick={() => setConfirming(false)}
                      className="min-h-10 rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-hover disabled:opacity-50"
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setApproveError(null);
                    setConfirming(true);
                  }}
                  className="min-h-10 w-full rounded bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:bg-accent-hover sm:w-auto"
                >
                  {t("Accept all")}
                </button>
              )}
              {approveError && (
                <p role="alert" className="text-sm text-error" dir="auto">
                  {approveError}
                </p>
              )}
            </section>
          )}
        </>
      )}

      <PhotoLightbox url={photo} onClose={() => setPhoto(null)} />
    </div>
  );
}
