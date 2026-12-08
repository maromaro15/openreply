"use client";

import { useForm } from "./form-context";

export function Toast() {
  const { toastState, dismissToast } = useForm();
  return (
    <div className="ci-toast-wrap" role="status" aria-live="polite">
      {toastState && (
        <div className="ci-toast">
          <span>{toastState.text}</span>
          {toastState.action && (
            <button
              type="button"
              className="ci-toast-act"
              onClick={() => {
                toastState.action?.run();
                dismissToast();
              }}
            >
              {toastState.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
