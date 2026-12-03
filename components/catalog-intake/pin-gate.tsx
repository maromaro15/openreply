"use client";

import { useState } from "react";
import { useForm } from "./form-context";

/** The code of the shared list, asked once on this phone before anything of the brand is shown. */
export function PinGate() {
  const { t, shared } = useForm();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enter = async () => {
    if (busy || pin.length !== 6) return;
    setBusy(true);
    setError(null);
    const out = await shared.enter(pin);
    setBusy(false);
    if (out.ok) return;
    setPin("");
    const code = out.failure.code;
    if (code === "wrong_pin") setError(t("pin.wrong", { n: out.left ?? 0 }));
    else if (code === "pin_blocked") setError(t("pin.blocked", { m: Math.max(1, Math.ceil((out.waitSeconds ?? 900) / 60)) }));
    else if (code === "link_off") setError(t("err.link_off"));
    else setError(t("pin.trouble"));
  };

  return (
    <main className="ci-main">
      <form
        className="ci-fc ci-pin"
        onSubmit={(e) => {
          e.preventDefault();
          void enter();
        }}
      >
        <h1>{t("pin.title")}</h1>
        <p className="ci-hint">{t(shared.pinChanged ? "pin.changed" : "pin.lead")}</p>
        <label htmlFor="ci-pin" className="ci-sr">
          {t("pin.label")}
        </label>
        <input
          id="ci-pin"
          className="ci-in ci-pin-in"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
          dir="ltr"
          maxLength={6}
          placeholder="••••••"
          aria-describedby={error ? "ci-pin-e" : undefined}
          aria-invalid={error ? true : undefined}
          autoFocus
        />
        {error && (
          <p id="ci-pin-e" className="ci-pin-e" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="ci-cta" disabled={busy || pin.length !== 6}>
          {busy ? t("pin.checking") : t("pin.enter")}
        </button>
      </form>
    </main>
  );
}
