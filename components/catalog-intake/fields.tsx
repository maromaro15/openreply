"use client";

import { useId, useState, type ReactNode } from "react";
import { addOption } from "@/lib/catalog/intake/client/state";
import type { Dim, DimUnit } from "@/lib/catalog/intake/client/types";
import { DIM_UNITS } from "@/lib/catalog/intake/schema";
import { useForm } from "./form-context";
import { Icon, type IconName } from "./icons";
import { OPTION_LABELS, type MessageKey, type OptionField } from "./i18n";

export type Mark = "done" | "missing" | "optional" | null;

/** A white card with an icon, a label and a done/missing mark: one question of the form. */
export function FieldCard({ icon, label, mark, labelId, children }: { icon: IconName; label: string; mark: Mark; labelId?: string; children: ReactNode }) {
  const { t } = useForm();
  return (
    <section className="ci-fc" aria-labelledby={labelId}>
      <div className="ci-fch">
        <span className="ci-fci">
          <Icon name={icon} />
        </span>
        <h3 className="ci-fcl" id={labelId}>
          {label}
        </h3>
        {mark && (
          <span className={`ci-st ci-st-${mark === "done" ? "ok" : mark === "missing" ? "miss" : "opt"}`}>
            {mark === "done" ? `✓ ${t("marks.done")}` : mark === "missing" ? t("marks.missing") : t("optional")}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

export function Label({ htmlFor, children, id }: { htmlFor?: string; children: ReactNode; id?: string }) {
  return (
    <label className="ci-lbl" htmlFor={htmlFor} id={id}>
      {children}
    </label>
  );
}

export function Hint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p className="ci-hint" id={id}>
      {children}
    </p>
  );
}

export function TextField({
  value,
  onChange,
  placeholder,
  maxLength,
  ltr,
  inputMode,
  id,
  describedBy,
  autoCapitalize,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  maxLength: number;
  ltr?: boolean;
  inputMode?: "text" | "url" | "decimal" | "numeric";
  id?: string;
  describedBy?: string;
  autoCapitalize?: string;
}) {
  return (
    <input
      id={id}
      className={`ci-in${ltr ? " ci-ltr" : ""}`}
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      inputMode={inputMode}
      dir={ltr ? "ltr" : undefined}
      autoCapitalize={autoCapitalize}
      aria-describedby={describedBy}
      autoComplete="off"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function AreaField({ value, onChange, placeholder, maxLength, id, describedBy, rows = 3 }: { value: string; onChange: (v: string) => void; placeholder?: string; maxLength: number; id?: string; describedBy?: string; rows?: number }) {
  return <textarea id={id} className="ci-in ci-area" rows={rows} value={value} maxLength={maxLength} placeholder={placeholder} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} />;
}

/** A number box with a suffix ("DA"). */
export function NumberField({ value, onChange, suffix, id, maxLength = 20 }: { value: string; onChange: (v: string) => void; suffix: string; id?: string; maxLength?: number }) {
  return (
    <div className="ci-numw">
      <input id={id} className="ci-in" inputMode="decimal" dir="ltr" placeholder="0" maxLength={maxLength} value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      <span className="ci-suf">{suffix}</span>
    </div>
  );
}

/** Add-your-own row shared by selects and chip groups. */
function AddRow({ placeholder, onAdd, onCancel }: { placeholder: string; onAdd: (v: string) => void; onCancel: () => void }) {
  const { t } = useForm();
  const [v, setV] = useState("");
  const go = () => (v.trim() ? onAdd(v.trim()) : onCancel());
  return (
    <div className="ci-addrow">
      <input
        className="ci-in"
        autoFocus
        maxLength={60}
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            go();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <button type="button" className="ci-btn ci-sm" onClick={go}>
        {t("add")}
      </button>
      <button type="button" className="ci-btn ci-sm" onClick={onCancel}>
        {t("cancel")}
      </button>
    </div>
  );
}

const ids = (field: OptionField): string[] => Object.keys(OPTION_LABELS.ar[field]);

/** A dropdown of the field's choices plus the ones this phone added; "+ other…" adds one. */
export function SelectField({ field, value, onChange, id }: { field: Exclude<OptionField, "unit" | "yesSomeNo">; value: string; onChange: (v: string) => void; id?: string }) {
  const { t, opt, store } = useForm();
  const [adding, setAdding] = useState(false);
  const custom = store.state?.opts[field] ?? [];
  const known = ids(field);
  const list = [...known, ...custom.filter((c) => !known.includes(c))];
  if (value && !list.includes(value)) list.push(value);
  const what = t(`add.${field}` as MessageKey);
  return (
    <>
      <select
        id={id}
        className="ci-in ci-sel"
        value={adding ? "__add__" : value}
        onChange={(e) => (e.target.value === "__add__" ? setAdding(true) : onChange(e.target.value))}
      >
        <option value="">{t("choose")}</option>
        {list.map((v) => (
          <option key={v} value={v}>
            {opt(field, v)}
          </option>
        ))}
        <option value="__add__">+ {what}…</option>
      </select>
      {adding && (
        <AddRow
          placeholder={t("add.type", { what })}
          onCancel={() => setAdding(false)}
          onAdd={(v) => {
            store.update((s) => addOption(s, field, v));
            onChange(v);
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

/** One pill group where tapping the chosen value clears it. */
export function Seg({ field, value, onChange, labelledBy }: { field: OptionField; value: string; onChange: (v: string) => void; labelledBy: string }) {
  const { opt } = useForm();
  return (
    <div className="ci-seg" role="group" aria-labelledby={labelledBy}>
      {ids(field).map((v) => (
        <button key={v} type="button" aria-pressed={value === v} className="ci-segb" onClick={() => onChange(value === v ? "" : v)}>
          {opt(field, v)}
        </button>
      ))}
    </div>
  );
}

/** Toggle chips (several can be on), with an "other" chip that adds a choice. */
export function Multi({ field, value, onChange, labelledBy, max }: { field: Exclude<OptionField, "unit" | "yesSomeNo">; value: string[]; onChange: (v: string[]) => void; labelledBy: string; max: number }) {
  const { t, opt, store } = useForm();
  const [adding, setAdding] = useState(false);
  const custom = store.state?.opts[field] ?? [];
  const known = ids(field);
  const list = [...known, ...custom.filter((c) => !known.includes(c))];
  for (const v of value) if (!list.includes(v)) list.push(v);
  const what = t(`add.${field}` as MessageKey);
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : value.length >= max ? value : [...value, v]);
  return (
    <>
      <div className="ci-chips" role="group" aria-labelledby={labelledBy}>
        {list.map((v) => (
          <button key={v} type="button" className="ci-chip" aria-pressed={value.includes(v)} onClick={() => toggle(v)}>
            {value.includes(v) && <Icon name="tick" />}
            {opt(field, v)}
          </button>
        ))}
        <button type="button" className="ci-chip ci-plus" onClick={() => setAdding(true)}>
          + {what}
        </button>
      </div>
      {adding && (
        <AddRow
          placeholder={t("add.type", { what })}
          onCancel={() => setAdding(false)}
          onAdd={(v) => {
            store.update((s) => addOption(s, field, v));
            if (!value.includes(v)) onChange([...value, v].slice(0, max));
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

/** A number and its unit (cm, m, mm). */
export function DimField({ value, onChange, id, label }: { value: Dim; onChange: (d: Dim) => void; id?: string; label: string }) {
  const { opt } = useForm();
  const uid = useId();
  return (
    <div className="ci-dim">
      <input id={id ?? uid} className="ci-in" inputMode="decimal" dir="ltr" maxLength={12} placeholder="0" autoComplete="off" value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
      <select className="ci-in ci-sel ci-dimx" aria-label={label} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as DimUnit })}>
        {DIM_UNITS.map((u) => (
          <option key={u} value={u}>
            {opt("unit", u)}
          </option>
        ))}
      </select>
    </div>
  );
}
