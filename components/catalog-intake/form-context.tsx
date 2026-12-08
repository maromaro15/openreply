"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PhotoDb } from "@/lib/catalog/intake/client/photo-db";
import { loadLang, saveLang } from "@/lib/catalog/intake/client/persist";
import { INTAKE_LIMITS, type FormLimits } from "@/lib/catalog/intake/schema";
import { optionLabel, translate, type Lang, type MessageKey, type OptionField, type Translate } from "./i18n";
import type { CatalogStore } from "./use-catalog-store";
import type { Shared } from "./use-shared";

export type ToastInput = { text: string; action?: { label: string; run: () => void } };

/** The parts that do not change while the shop owner types: list cards read only these, so they are not redrawn per keystroke. */
type Ui = {
  lang: Lang;
  dir: "rtl" | "ltr";
  t: Translate;
  /** Label of a choice (known id or typed text). */
  opt: (field: OptionField, value: string) => string;
  photos: PhotoDb;
};

type Ctx = Ui & {
  setLang: (l: Lang) => void;
  store: CatalogStore;
  /** The link's shared list (mode "off" when the link has none). */
  shared: Shared;
  token: string;
  brandName: string;
  /** How much a product holds: the link's limits, or the dashboard's. */
  limits: FormLimits;
  /** Opened from the dashboard: one product, saved straight to its card. */
  panel: boolean;
  toast: (t: ToastInput) => void;
  toastState: ToastInput | null;
  dismissToast: () => void;
};

const UiCtx = createContext<Ui | null>(null);
const FormCtx = createContext<Ctx | null>(null);

export function useForm(): Ctx {
  const c = useContext(FormCtx);
  if (!c) throw new Error("useForm outside FormProvider");
  return c;
}

export function useUi(): Ui {
  const c = useContext(UiCtx);
  if (!c) throw new Error("useUi outside FormProvider");
  return c;
}

export function FormProvider({
  store,
  shared,
  token,
  brandName,
  limits = INTAKE_LIMITS,
  panel = false,
  lang: fixedLang,
  children,
}: {
  store: CatalogStore;
  shared: Shared;
  token: string;
  brandName: string;
  limits?: FormLimits;
  panel?: boolean;
  /** The dashboard's own language, when the form has it; else the one this browser remembers. */
  lang?: Lang;
  children: ReactNode;
}) {
  const [lang, setLangState] = useState<Lang>(fixedLang ?? "ar");
  const [toastState, setToast] = useState<ToastInput | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // The remembered language can only be read in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!fixedLang) setLangState(loadLang());
  }, [fixedLang]);

  useEffect(() => {
    const el = document.documentElement;
    const before = { lang: el.lang, dir: el.dir };
    return () => {
      el.lang = before.lang;
      el.dir = before.dir;
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    saveLang(l);
  }, []);

  const toast = useCallback((t: ToastInput) => {
    setToast(t);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), t.action ? 4500 : 2600);
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);

  const photos = store.photos;
  const ui = useMemo<Ui>(
    () => ({
      lang,
      dir: lang === "ar" ? "rtl" : "ltr",
      t: (key: MessageKey, vars) => translate(lang, key, vars),
      opt: (field, v) => optionLabel(lang, field, v),
      photos,
    }),
    [lang, photos],
  );
  const value = useMemo<Ctx>(
    () => ({ ...ui, setLang, store, shared, token, brandName, limits, panel, toast, toastState, dismissToast }),
    [ui, setLang, store, shared, token, brandName, limits, panel, toast, toastState, dismissToast],
  );
  return (
    <UiCtx.Provider value={ui}>
      <FormCtx.Provider value={value}>{children}</FormCtx.Provider>
    </UiCtx.Provider>
  );
}
