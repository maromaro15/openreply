"use client";

/**
 * «التوصيل»: the brand's delivery companies (lib/delivery). The shop's owner
 * types a company's keys, tries the connection, reads the rates the bot
 * gives customers, and picks the main company. Keys never come back to the
 * screen: their last four characters only.
 */
import { useEffect, useState } from "react";
import type { FbI18n } from "@/lib/facebook/i18n";
import { useFbI18n } from "@/lib/facebook/i18n/client";

type Field = { key: string; label: string; help: string };
type Company = { id: string; name: string; fields: Field[] };
type Rate = { wilaya: number; home: number | null; office: number | null; arabic: string; french: string };
type Connection = {
  id: string;
  provider: string;
  name: string;
  fields: (Field & { hint: string | null })[];
  isDefault: boolean;
  status: "UNTESTED" | "OK" | "FAILING" | "AUTH_FAILED";
  lastError: string | null;
  ratesUpdatedAt: string | null;
  rates: Rate[];
  offices: number;
};
type Data = { companies: Company[]; connections: Connection[] };
type Note = { ok: boolean; text: string } | null;

const card = "space-y-3 rounded border border-border p-4";
const input = "block w-full rounded border border-border bg-surface px-3 py-2 text-sm text-foreground disabled:opacity-60";
const button =
  "rounded border border-border px-3 py-2 text-xs font-medium text-foreground hover:bg-surface-hover disabled:opacity-60";
const primary = "rounded bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-60";

const STATUS = {
  OK: { label: "Working", className: "bg-success/10 text-success" },
  UNTESTED: { label: "Not tried yet", className: "bg-surface text-muted" },
  FAILING: { label: "Not answering", className: "bg-warning/10 text-warning" },
  AUTH_FAILED: { label: "Keys refused", className: "bg-error/10 text-error" },
} as const;

async function send(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  return { ok: response.ok && Boolean(payload?.success), data: payload?.data, error: payload?.error as string | undefined };
}

function NoteLine({ note }: { note: Note }) {
  if (!note) return null;
  return (
    <p role="status" dir="auto" className={`rounded px-2 py-1.5 text-xs ${note.ok ? "bg-success/10 text-success" : "bg-error/10 text-error"}`}>
      {note.text}
    </p>
  );
}

/** The keys of one company: a new one, or new keys for one already saved (an empty field keeps the saved key). */
function KeysForm({ company, saved, onDone, t }: { company: Company; saved: Connection | null; onDone: (note: Note) => void; t: FbI18n["t"] }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const hint = (key: string) => saved?.fields.find((field) => field.key === key)?.hint ?? null;
  const complete = company.fields.every((field) => values[field.key]?.trim() || hint(field.key));

  async function save() {
    setBusy(true);
    setNote(null);
    const result = await send("/api/delivery", "POST", { provider: company.id, values }).catch(() => null);
    if (!result?.ok) {
      setBusy(false);
      setNote({ ok: false, text: result?.error ?? t("Something went wrong. Please try again.") });
      return;
    }
    // Saved: tried at once, so the owner knows whether the keys work.
    const id = (result.data as Data).connections.find((connection) => connection.provider === company.id)?.id;
    const tried = id ? await send(`/api/delivery/${id}/test`, "POST").catch(() => null) : null;
    setBusy(false);
    setValues({});
    onDone(tried?.data?.ok ? { ok: true, text: t("The connection works.") } : { ok: false, text: tried?.data?.error ?? t("Something went wrong. Please try again.") });
  }

  return (
    <div className="space-y-3">
      {company.fields.map((field) => (
        <label key={field.key} className="block space-y-1 text-sm text-foreground">
          <span className="font-medium">{field.label}</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            value={values[field.key] ?? ""}
            onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
            placeholder={hint(field.key) ? t("Saved: …{hint}", { hint: hint(field.key)! }) : ""}
            disabled={busy}
            className={input}
          />
          <span className="block text-xs text-muted" dir="auto">
            {field.help}
            {hint(field.key) ? ` ${t("Leave empty to keep the saved key.")}` : ""}
          </span>
        </label>
      ))}
      <NoteLine note={note} />
      <button type="button" disabled={busy || !complete} onClick={() => void save()} className={`${primary} w-full sm:w-auto`}>
        {busy ? t("Please wait…") : t("Save and test the connection")}
      </button>
    </div>
  );
}

function RatesTable({ rates, t }: { rates: Rate[]; t: FbI18n["t"] }) {
  const price = (amount: number | null) => (amount === null ? t("None") : t("{amount} DA", { amount }));
  return (
    <details className="rounded border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-foreground">{t("See the rates ({count} wilayas)", { count: rates.length })}</summary>
      <div className="max-h-96 overflow-y-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-surface text-xs text-muted">
            <tr>
              <th className="px-3 py-1.5 text-start font-medium">{t("Wilaya")}</th>
              <th className="px-3 py-1.5 text-end font-medium">{t("To the office")}</th>
              <th className="px-3 py-1.5 text-end font-medium">{t("To the home")}</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((rate) => (
              <tr key={rate.wilaya} className="border-t border-border">
                <td className="px-3 py-1.5 text-foreground">
                  {rate.wilaya} · <span dir="auto">{rate.arabic}</span> <span className="text-xs text-muted">{rate.french}</span>
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 text-end text-foreground">{price(rate.office)}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-end text-foreground">{price(rate.home)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ConnectionCard({
  connection,
  company,
  canManage,
  onChange,
  t,
  locale,
}: {
  connection: Connection;
  company: Company | undefined;
  canManage: boolean;
  onChange: () => void;
  t: FbI18n["t"];
  locale: string;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [editing, setEditing] = useState(false);
  const status = STATUS[connection.status];
  const date = (iso: string) => new Date(iso).toLocaleString(locale === "ar" ? "ar-DZ" : "fr-FR", { dateStyle: "short", timeStyle: "short" });

  async function press(action: "test" | "refresh") {
    setBusy(true);
    setNote(null);
    const result = await send(`/api/delivery/${connection.id}/${action}`, "POST").catch(() => null);
    setBusy(false);
    if (!result?.ok) setNote({ ok: false, text: result?.error ?? t("Something went wrong. Please try again.") });
    else setNote(result.data.ok ? { ok: true, text: action === "test" ? t("The connection works.") : t("Rates updated.") } : { ok: false, text: result.data.error });
    onChange();
  }

  async function change(method: "PATCH" | "DELETE") {
    if (method === "DELETE" && !window.confirm(t("Remove {name}? The bot will stop giving its prices.", { name: connection.name }))) return;
    setBusy(true);
    await send(`/api/delivery/${connection.id}`, method).catch(() => null);
    setBusy(false);
    onChange();
  }

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-foreground">{connection.name}</h2>
        {connection.isDefault && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">{t("Main company")}</span>}
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${status.className}`}>{t(status.label)}</span>
      </div>
      {connection.status !== "OK" && connection.lastError && (
        <p dir="auto" className="text-xs text-error">
          {connection.lastError}
        </p>
      )}
      <p className="text-xs text-muted">
        {connection.ratesUpdatedAt
          ? t("Rates updated: {date} · {count} offices", { date: date(connection.ratesUpdatedAt), count: connection.offices })
          : t("Rates not read yet: press «Test the connection».")}
      </p>
      <NoteLine note={note} />
      {canManage && (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button type="button" disabled={busy} onClick={() => void press("test")} className={button}>
            {t("Test the connection")}
          </button>
          <button type="button" disabled={busy} onClick={() => void press("refresh")} className={button}>
            {t("Update now")}
          </button>
          <button type="button" disabled={busy} onClick={() => setEditing((value) => !value)} className={button}>
            {t("Change the keys")}
          </button>
          {!connection.isDefault && (
            <button type="button" disabled={busy} onClick={() => void change("PATCH")} className={button}>
              {t("Make it the main company")}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void change("DELETE")} className={button}>
            {t("Remove this company")}
          </button>
        </div>
      )}
      {canManage && editing && company && (
        <KeysForm
          company={company}
          saved={connection}
          t={t}
          onDone={(result) => {
            setEditing(false);
            setNote(result);
            onChange();
          }}
        />
      )}
      {connection.rates.length > 0 && <RatesTable rates={connection.rates} t={t} />}
    </section>
  );
}

export default function DeliveryManager({ canManage }: { canManage: boolean }) {
  const { t, locale } = useFbI18n();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState("");
  const [note, setNote] = useState<Note>(null);

  // Bumped after every change: the list is read again.
  const [version, setVersion] = useState(0);
  const load = () => setVersion((value) => value + 1);

  useEffect(() => {
    let cancelled = false;
    send("/api/delivery", "GET")
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setData(result.data as Data);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  if (failed) return <p className="text-sm text-error">{t("Something went wrong. Please try again.")}</p>;
  if (!data) return <p className="text-sm text-muted">{t("Loading…")}</p>;
  const free = data.companies.filter((company) => !data.connections.some((connection) => connection.provider === company.id));
  const chosen = free.find((company) => company.id === adding) ?? null;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="space-y-1.5 rounded border border-border bg-surface px-3 py-2 text-sm text-muted">
        <p>{t("Connect your delivery company: the bot then tells customers the delivery prices to their wilaya and where their parcel is.")}</p>
        <p>{t("When the company does not answer, the bot gives no price and no status: it asks you on Telegram. Rates are read again every day.")}</p>
        <p>{t("Your keys are kept encrypted and never shown again: only their last four characters.")}</p>
      </div>

      {data.connections.map((connection) => (
        <ConnectionCard
          key={connection.id}
          connection={connection}
          company={data.companies.find((company) => company.id === connection.provider)}
          canManage={canManage}
          onChange={load}
          t={t}
          locale={locale}
        />
      ))}

      {canManage && free.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold text-foreground">{data.connections.length ? t("Add another delivery company") : t("Add your delivery company")}</h2>
          <select value={adding} onChange={(event) => setAdding(event.target.value)} className={input}>
            <option value="">{t("Choose…")}</option>
            {free.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
          <NoteLine note={note} />
          {chosen && (
            <KeysForm
              key={chosen.id}
              company={chosen}
              saved={null}
              t={t}
              onDone={(result) => {
                setAdding("");
                setNote(result);
                load();
              }}
            />
          )}
        </section>
      )}
    </div>
  );
}
