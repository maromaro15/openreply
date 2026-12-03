"use client";

/**
 * One product sent through the catalog link, for the owner to decide on. Two
 * clearly separate parts: what the bot will read once the card is accepted,
 * and what is for the owner only (the shop's private note, questions left
 * unanswered, a code another card already holds).
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { ReviewDraft } from "@/lib/catalog/intake/review";
import { translateReason } from "@/lib/facebook/i18n";
import { useFbI18n } from "@/lib/facebook/i18n/client";
import { ltrCodes } from "@/lib/catalog/bidi";
import { descriptionLines, formatPrice, ownerNoteLines, safeHex } from "./catalog-review-helpers";

const buttonClass = "min-h-10 rounded px-4 py-2 text-sm font-semibold disabled:opacity-50";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words text-sm text-foreground" dir="auto">
        {children}
      </dd>
    </div>
  );
}

function Photos({ urls, size, onOpen }: { urls: string[]; size: string; onOpen: (url: string) => void }) {
  const { t } = useFbI18n();
  if (urls.length === 0) return null;
  // The strip scrolls by itself: the page never scrolls sideways.
  return (
    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      {urls.map((url) => (
        <button
          key={url}
          type="button"
          onClick={() => onOpen(url)}
          aria-label={t("Enlarge the photo")}
          className={`${size} shrink-0 overflow-hidden rounded border border-border bg-surface-hover`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, any size */}
          <img src={url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
        </button>
      ))}
    </div>
  );
}

export default function CatalogReviewCard({
  draft,
  canManage,
  locked,
  onOpenPhoto,
  onGone,
}: {
  draft: ReviewDraft;
  canManage: boolean;
  /** Another decision is running (approve all): no button works meanwhile. */
  locked: boolean;
  onOpenPhoto: (url: string) => void;
  /** The card is no longer a draft (accepted or removed). */
  onGone: (id: string) => void;
}) {
  const { t } = useFbI18n();
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<{ id: string; name: string } | null>(null);

  async function decide(action: "approve" | "reject") {
    setBusy(action);
    setError(null);
    try {
      const response = await fetch(`/api/catalog/products/${encodeURIComponent(draft.id)}/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        setError(payload?.error ? translateReason(t, payload.error) : t("Something went wrong. Please try again."));
        const target = payload?.target;
        setMergeTarget(payload?.code === "code_clash" && target && typeof target.id === "string" ? target : null);
        setConfirmRemove(false);
        return;
      }
      onGone(draft.id);
    } catch {
      setError(t("Could not reach the server. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  const own = draft.images.filter((image) => !image.variantId).map((image) => image.url);
  const photos = draft.mainImageUrl ? [draft.mainImageUrl, ...own.filter((url) => url !== draft.mainImageUrl)] : own;
  const facts = descriptionLines(draft.description);
  const disabled = locked || busy !== null;
  const { sentence, clash } = draft.sourceNote;
  const notes = ownerNoteLines(sentence);
  // A colour code with a dash stays whole inside an Arabic line ("88-01", never "01-88").
  const codes = [...draft.variants.map((variant) => variant.code), clash?.code];

  return (
    <article className="panel min-w-0 space-y-4 rounded p-4">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="min-w-0 break-words text-base font-semibold text-foreground" dir="auto">
            {draft.name}
          </h2>
          {draft.code && (
            <span className="font-mono text-xs text-muted" dir="ltr">
              {draft.code}
            </span>
          )}
        </div>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
          {draft.price && <span dir="auto">{formatPrice(draft.price)}</span>}
          <span className={draft.available ? "text-success" : "text-warning"}>
            {draft.available ? t("Available") : t("Not available")}
          </span>
        </p>
      </header>

      {draft.approved && (
        <div className="space-y-1 rounded border border-warning/40 bg-warning/10 p-3 text-sm">
          <p className="font-semibold text-foreground">{t("A change to an approved product")}</p>
          <p className="text-foreground" dir="auto">
            <Link href={`/facebook/products/${draft.approved.id}`} className="underline underline-offset-2">
              {draft.approved.name}
            </Link>
            {draft.approved.code && (
              <span className="ms-2 font-mono text-xs text-muted" dir="ltr">
                {draft.approved.code}
              </span>
            )}
          </p>
          <p className="text-xs text-muted">
            {t("If its code is already taken, accepting here does not work: press «Change it» and merge it from the product page.")}
          </p>
        </div>
      )}

      <Photos urls={photos} size="h-28 w-28" onOpen={onOpenPhoto} />

      <section aria-label={t("What the bot will read")} className="space-y-3 rounded border border-border p-3">
        <h3 className="text-xs font-semibold text-muted">{t("What the bot will read")}</h3>
        <dl className="space-y-3">
          {facts.length > 0 && (
            <Field label={t("Details")}>
              <ul className="list-disc space-y-0.5 ps-5">
                {facts.map((line, index) => (
                  <li key={index}>{ltrCodes(line, codes)}</li>
                ))}
              </ul>
            </Field>
          )}
          {draft.strengths.length > 0 && (
            <Field label={t("Strengths")}>
              <ul className="list-disc space-y-0.5 ps-5">
                {draft.strengths.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </Field>
          )}
          {draft.howToUse && <Field label={t("Installation")}>{draft.howToUse}</Field>}
          {draft.comparisons && <Field label={t("Comparison")}>{draft.comparisons}</Field>}
          {draft.suitableFor && <Field label={t("Who it suits")}>{draft.suitableFor}</Field>}
          {draft.objections.length > 0 && (
            <Field label={t("Questions and answers")}>
              <ul className="space-y-2">
                {draft.objections.map((pair, index) => (
                  <li key={index}>
                    <span className="font-medium">{pair.question}</span>
                    <br />
                    <span className="text-muted">{pair.answer}</span>
                  </li>
                ))}
              </ul>
            </Field>
          )}
          {draft.attributes.map((attribute) => (
            <Field key={attribute.key} label={attribute.label}>
              {typeof attribute.value === "boolean" ? (attribute.value ? t("Yes") : t("No")) : String(attribute.value)}
            </Field>
          ))}
          {draft.landingUrl && (
            <Field label={t("Link")}>
              <a
                href={draft.landingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline underline-offset-2"
                dir="ltr"
              >
                {draft.landingUrl}
              </a>
            </Field>
          )}
        </dl>

        {draft.variants.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-xs text-muted">{t("Colours")}</h4>
            <ul className="space-y-3">
              {draft.variants.map((variant) => {
                const hex = safeHex(variant.hex);
                return (
                  <li key={variant.id} className="space-y-1.5">
                    <p className="flex items-center gap-2 text-sm text-foreground">
                      {hex ? (
                        <span
                          className="h-5 w-5 shrink-0 rounded-full border border-border"
                          style={{ backgroundColor: hex }}
                          aria-hidden
                        />
                      ) : variant.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- served by this app, any size
                        <img src={variant.imageUrl} alt="" className="h-5 w-5 shrink-0 rounded-full border border-border object-cover" />
                      ) : null}
                      <span className="font-mono text-xs text-muted" dir="ltr">
                        {variant.code}
                      </span>
                      {variant.name && <span dir="auto">{variant.name}</span>}
                    </p>
                    <Photos urls={variant.photos} size="h-16 w-16" onOpen={onOpenPhoto} />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {(notes.length > 0 || clash) && (
        <section aria-label={t("For you only")} className="space-y-2 rounded border border-warning/40 bg-warning/10 p-3">
          <h3 className="text-xs font-semibold text-warning">{t("For you only")}</h3>
          <p className="text-xs text-muted">{t("The bot never reads this part.")}</p>
          {notes.length > 0 && (
            <ul className="space-y-0.5 text-sm text-foreground" dir="auto">
              {notes.map((line, index) => (
                <li key={index} className="break-words">
                  {ltrCodes(line, codes)}
                </li>
              ))}
            </ul>
          )}
          {clash && (
            <p className="text-sm text-foreground" dir="auto">
              {t("The code {code} is already used by «{name}», so this card was saved without it. Merge it into that product.", {
                code: clash.code,
                name: clash.holder,
              })}
            </p>
          )}
        </section>
      )}

      {canManage ? (
        <div className="space-y-2">
          {confirmRemove ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-foreground">{t("Delete this draft and its pictures?")}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void decide("reject")}
                className={`${buttonClass} bg-error text-white hover:opacity-90`}
              >
                {busy === "reject" ? t("Working…") : t("Yes, delete it")}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setConfirmRemove(false)}
                className={`${buttonClass} border border-border text-foreground hover:bg-surface-hover`}
              >
                {t("Cancel")}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => void decide("approve")}
                className={`${buttonClass} bg-accent text-accent-foreground hover:bg-accent-hover`}
              >
                {busy === "approve" ? t("Working…") : t("Accept")}
              </button>
              <Link
                href={`/facebook/products/${draft.id}`}
                className={`${buttonClass} inline-flex items-center border border-border text-foreground hover:bg-surface-hover`}
              >
                {t("Change it")}
              </Link>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setConfirmRemove(true)}
                className={`${buttonClass} border border-error/40 text-error hover:bg-error/10`}
              >
                {t("Delete")}
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-error" dir="auto">
              {error}{" "}
              {mergeTarget && (
                <Link href={`/facebook/products/${draft.id}`} className="underline underline-offset-2">
                  {t("Merge into «{name}»", { name: mergeTarget.name })}
                </Link>
              )}
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted">{t("Only owners and admins can decide on drafts.")}</p>
      )}
    </article>
  );
}
