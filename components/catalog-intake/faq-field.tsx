"use client";

import { useRef } from "react";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import type { PhoneFaq } from "@/lib/catalog/intake/client/types";
import { useForm } from "./form-context";
import { Icon } from "./icons";
import type { MessageKey } from "./i18n";

const SUGGESTIONS: MessageKey[] = ["faq.s1", "faq.s2", "faq.s3", "faq.s4", "faq.s5", "faq.s6"];

/** Questions customers ask, each with an answer; suggestions fill in the usual ones. */
export function FaqField({ value, onChange }: { value: PhoneFaq[]; onChange: (v: PhoneFaq[]) => void }) {
  const { t } = useForm();
  const list = useRef<HTMLDivElement>(null);
  const full = value.length >= INTAKE_LIMITS.faqPerProduct;
  const focusAnswer = (i: number) => requestAnimationFrame(() => list.current?.querySelectorAll<HTMLTextAreaElement>("textarea")[i]?.focus());
  const set = (i: number, patch: Partial<PhoneFaq>) => onChange(value.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const used = new Set(value.map((q) => q.question.trim()));
  return (
    <div>
      <div className="ci-faqs" ref={list}>
        {value.map((q, i) => (
          <div className="ci-faq" key={i}>
            <input className="ci-in" maxLength={300} value={q.question} placeholder={t("faq.q")} aria-label={t("faq.q")} onChange={(e) => set(i, { question: e.target.value })} />
            <textarea className="ci-in ci-area" rows={2} maxLength={1000} value={q.answer} placeholder={t("faq.a")} aria-label={t("faq.a")} onChange={(e) => set(i, { answer: e.target.value })} />
            <button type="button" className="ci-xbtn" aria-label={t("faq.remove")} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
      {!full && (
        <div className="ci-chips">
          {SUGGESTIONS.map((k) => ({ k, text: t(k) }))
            .filter(({ text }) => !used.has(text))
            .map(({ k, text }) => (
              <button
                key={k}
                type="button"
                className="ci-chip ci-sug"
                onClick={() => {
                  onChange([...value, { question: text, answer: "" }]);
                  focusAnswer(value.length);
                }}
              >
                {text}
              </button>
            ))}
          <button
            type="button"
            className="ci-chip ci-plus"
            onClick={() => {
              onChange([...value, { question: "", answer: "" }]);
              requestAnimationFrame(() => list.current?.querySelectorAll<HTMLInputElement>("input")[value.length]?.focus());
            }}
          >
            {t("faq.another")}
          </button>
        </div>
      )}
    </div>
  );
}
