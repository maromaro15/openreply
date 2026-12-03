"use client";

import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { registerSheet } from "./sheet-history";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * A full-screen dialog: focus moves in when it opens and back to where it came
 * from when it closes, Tab stays inside, Escape closes it, the page behind
 * does not scroll. The page behind is made `inert` by the caller.
 */
export function Sheet({
  labelledBy,
  onEscape,
  className = "",
  zIndex,
  history = true,
  children,
}: {
  labelledBy: string;
  onEscape: () => void;
  className?: string;
  zIndex: number;
  /** false: the sheet is the page itself (the dashboard's form), so "back" leaves the page as it would any other. */
  history?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Read while rendering: once this sheet is committed, the page behind goes inert and drops focus.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const el = ref.current;
    (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el)?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = prev;
      // After the page behind stops being inert.
      requestAnimationFrame(() => opener?.isConnected && opener.focus({ preventScroll: true }));
    };
  }, [opener]);

  // Back button / swipe-back closes this sheet (the top one) rather than the page.
  const close = useRef(onEscape);
  useEffect(() => {
    close.current = onEscape;
  });
  useEffect(() => (history ? registerSheet({ close: () => close.current() }) : undefined), [history]);

  // On a phone the keyboard may cover the field being typed in: bring it into view.
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
    setTimeout(() => t.isConnected && t.scrollIntoView({ block: "center", behavior: "auto" }), 300);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onEscape();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const list = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div ref={ref} className={`ci-sheet ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1} style={{ zIndex }} onKeyDown={onKeyDown} onFocus={onFocus}>
      {children}
    </div>
  );
}
