"use client";

/**
 * The questions the bot sent to the brand owner on Telegram, and the answers
 * it keeps for the next customers (docs/plan-change-4.md, section 6). An
 * answer is given on Telegram; here it is corrected, switched off or deleted.
 */
import { canEditShop } from "@/lib/agency/client-paths";
import { useEffect, useState } from "react";
import { bidiSafe, ltr } from "@/lib/bidi";
import type { FbI18n } from "@/lib/facebook/i18n";

type OpenQuestion = {
  id: string;
  question: string;
  productName: string | null;
  colour: string | null;
  category: string | null;
  remindedAt: string | null;
  createdAt: string;
  waiting: number;
};

type SavedAnswer = {
  id: string;
  question: string;
  answer: string;
  isActive: boolean;
  category: string | null;
  productName: string | null;
  scope: "product" | "category" | "brand";
};

type Data = { role: string; open: OpenQuestion[]; saved: SavedAnswer[] };

const inputClass = "block w-full rounded border border-border bg-surface px-3 py-2 text-sm text-foreground disabled:opacity-60";

function AnswerForm({
  initial,
  busy,
  onSubmit,
  onCancel,
  t,
}: {
  initial: SavedAnswer;
  busy: boolean;
  onSubmit: (draft: { question: string; answer: string; isActive: boolean }) => void;
  onCancel: () => void;
  t: FbI18n["t"];
}) {
  const [draft, setDraft] = useState({ question: initial.question, answer: initial.answer, isActive: initial.isActive });
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft.question.trim()) return setProblem(t("Write the question or worry."));
        if (!draft.answer.trim()) return setProblem(t("Write the answer."));
        onSubmit({ question: draft.question.trim(), answer: draft.answer.trim(), isActive: draft.isActive });
      }}
    >
      <label className="block space-y-1 text-sm">
        <span className="text-muted">{t("Question")}</span>
        <input
          value={draft.question}
          maxLength={300}
          dir="auto"
          onChange={(event) => setDraft({ ...draft, question: event.target.value })}
          className={inputClass}
        />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted">{t("Answer")}</span>
        <textarea
          value={draft.answer}
          maxLength={1000}
          rows={3}
          dir="auto"
          onChange={(event) => setDraft({ ...draft, answer: event.target.value })}
          className={inputClass}
        />
      </label>
      <label className="flex items-center gap-2 text-sm text-foreground">
        <input type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} />
        {t("Used by the bot")}
      </label>
      {problem && (
        <p role="alert" className="text-sm text-error">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-60"
        >
          {busy ? t("Saving…") : t("Save changes")}
        </button>
        <button type="button" onClick={onCancel} className="rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-hover">
          {t("Cancel")}
        </button>
      </div>
    </form>
  );
}

export default function OwnerAnswers({ t }: { t: FbI18n["t"] }) {
  const [data, setData] = useState<Data | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/bot/answers", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled) return;
        if (payload?.success) setData(payload.data);
        else setError(t("Could not load the answers."));
      })
      .catch(() => {
        if (!cancelled) setError(t("Could not load the answers."));
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, t]);

  async function call(id: string, method: "PATCH" | "DELETE", body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/bot/answers/${id}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) setError(t("Something went wrong. Please try again."));
      return response.ok;
    } catch {
      setError(t("Could not reach the server. Please try again."));
      return false;
    } finally {
      setBusy(false);
      setReloadKey((key) => key + 1);
    }
  }

  const canEdit = canEditShop(data?.role);
  const scopeOf = (answer: SavedAnswer) =>
    answer.scope === "product"
      ? t("For the product «{name}»", { name: answer.productName ?? "" })
      : answer.scope === "category"
        ? t("For the category «{category}»", { category: answer.category ?? "" })
        : t("For the whole brand");

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        {t("Questions the bot sent to Telegram, and the answers it keeps for the next customers. A wrong answer is corrected here.")}
      </p>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {!data ? (
        !error && <p className="text-sm text-muted">{t("Loading…")}</p>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-foreground">{t("Waiting for an answer")}</h2>
            {data.open.length === 0 ? (
              <p className="text-sm text-muted">{t("No question is waiting.")}</p>
            ) : (
              <ul className="space-y-2">
                {data.open.map((question) => (
                  <li key={question.id} className="space-y-1 rounded border border-border p-3">
                    <p dir="auto" className="text-sm font-medium text-foreground">
                      {question.question}
                    </p>
                    <p dir="auto" className="text-xs text-muted">
                      {/* A dashed colour code keeps its order next to Arabic (lib/bidi.ts). */}
                      {[question.productName, question.colour ? ltr(question.colour) : null, question.category].filter(Boolean).join(" · ")}
                    </p>
                    <p className="text-xs text-muted">
                      {t("{count} waiting", { count: question.waiting })}
                      {" · "}
                      {new Date(question.createdAt).toLocaleString()}
                      {question.remindedAt && <span className="ms-2 text-warning">{t("Reminder sent")}</span>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-foreground">{t("Saved answers")}</h2>
            {data.saved.length === 0 ? (
              <p className="text-sm text-muted">{t("No saved answer yet.")}</p>
            ) : (
              <ul className="space-y-2">
                {data.saved.map((answer) => (
                  <li key={answer.id} className="rounded border border-border p-3">
                    {editing === answer.id ? (
                      <AnswerForm
                        initial={answer}
                        busy={busy}
                        t={t}
                        onCancel={() => setEditing(null)}
                        onSubmit={(draft) => void call(answer.id, "PATCH", draft).then((ok) => ok && setEditing(null))}
                      />
                    ) : (
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <p dir="auto" className="text-xs text-muted">
                            {scopeOf(answer)}
                          </p>
                          <p dir="auto" className="text-sm font-medium text-foreground">
                            {answer.question}
                          </p>
                          <p dir="auto" className="whitespace-pre-wrap text-sm text-muted">
                            {bidiSafe(answer.answer)}
                          </p>
                          {!answer.isActive && <p className="text-xs text-warning">{t("Not used by the bot")}</p>}
                        </div>
                        {canEdit && (
                          <div className="flex shrink-0 flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => setEditing(answer.id)}
                              className="rounded border border-border px-3 py-1.5 text-xs text-foreground hover:bg-surface-hover"
                            >
                              {t("Edit")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (confirm(t("Delete «{title}»?", { title: answer.question }))) void call(answer.id, "DELETE");
                              }}
                              className="rounded border border-error/40 px-3 py-1.5 text-xs text-error hover:bg-error/10 disabled:opacity-60"
                            >
                              {t("Delete")}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
