"use client";

import { useForm } from "./form-context";

export function TopBar() {
  const { t, lang, setLang, brandName } = useForm();
  return (
    <header className="ci-bar">
      <span className="ci-brand" dir="auto">
        {brandName}
      </span>
      <span className="ci-bar-t">{t("page.title")}</span>
      <div className="ci-langs" role="group" aria-label={t("lang.aria")}>
        {(["ar", "fr"] as const).map((l) => (
          <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>
            {l === "ar" ? "عربية" : "FR"}
          </button>
        ))}
      </div>
    </header>
  );
}
