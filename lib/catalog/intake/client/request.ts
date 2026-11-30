import type { IntakeErrorCode } from "../schema";

/** The browser things a request needs, injected so tests run with fake clocks and a fake network. */
export type Env = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  isOnline: () => boolean;
  /** Resolves when the phone is back online (or the signal aborts). */
  waitOnline: (signal?: AbortSignal) => Promise<void>;
};

export type Failure = {
  code: IntakeErrorCode | "network" | "unknown" | "cancelled" | "storage" | "submit_too_large";
  status?: number;
  /** The parsed JSON body of the refusal, when there was one. */
  body?: Record<string, unknown>;
};

export type Outcome<T> = { ok: true; value: T } | { ok: false; failure: Failure };

export type RetryOptions = {
  /** Pauses before the 2nd, 3rd... attempt. */
  delays: number[];
  timeoutMs: number;
  signal?: AbortSignal;
  /** Called before a pause, so the screen can say "trying again in 5 s". */
  onWait?: (info: { attempt: number; ms: number; reason: Failure["code"] }) => void;
};

export const DEFAULT_DELAYS = [2000, 5000, 15000];
const MAX_RETRY_AFTER_MS = 120_000;
const KNOWN: IntakeErrorCode[] = [
  "link_off",
  "invalid",
  "too_large",
  "not_an_image",
  "unreadable_image",
  "missing_images",
  "brand_full",
  "pin_required",
  "wrong_pin",
  "pin_blocked",
  "conflict",
  "sent",
  "rate_limited",
  "busy",
];

const retryable = (f: Failure) =>
  f.code === "network" || f.code === "rate_limited" || f.code === "busy" || (f.status !== undefined && f.status >= 500);

async function attemptOnce(env: Env, url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Outcome<Record<string, unknown>> & { retryAfterMs?: number }> {
  const ctl = new AbortController();
  const onOuter = () => ctl.abort();
  outer?.addEventListener("abort", onOuter);
  // The sleep ends early when ctl aborts (request done), so only a real timeout aborts the request.
  void env.sleep(timeoutMs, ctl.signal).then(() => ctl.abort(), () => {});
  try {
    const res = await env.fetch(url, { ...init, signal: ctl.signal, cache: "no-store" });
    let parsed = true;
    const body = (await res.json().catch(() => ((parsed = false), {}))) as Record<string, unknown>;
    // A 200 that is not JSON is not a success: something between the phone and the server answered.
    if (res.ok) return parsed && body && typeof body === "object" ? { ok: true, value: body } : { ok: false, failure: { code: "unknown", status: res.status } };
    const raw = typeof body.error === "string" ? body.error : "";
    const code = (KNOWN as string[]).includes(raw) ? (raw as IntakeErrorCode) : res.status === 429 ? "rate_limited" : "unknown";
    const ra = Number(res.headers.get("retry-after"));
    return {
      ok: false,
      failure: { code, status: res.status, body },
      retryAfterMs: Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, MAX_RETRY_AFTER_MS) : undefined,
    };
  } catch {
    if (outer?.aborted) return { ok: false, failure: { code: "cancelled" } };
    return { ok: false, failure: { code: "network" } };
  } finally {
    ctl.abort(); // stops the timeout's sleep
    outer?.removeEventListener("abort", onOuter);
  }
}

/**
 * One request that is tried again on network errors, timeouts, 5xx, 429 and
 * 503, waiting 2 s, 5 s, 15 s (or the server's Retry-After when longer).
 * While the phone is offline it waits for the connection without using up an
 * attempt. Other refusals (4xx) come back at once.
 */
export async function requestJson(env: Env, url: string, makeInit: () => RequestInit | Promise<RequestInit>, opts: RetryOptions): Promise<Outcome<Record<string, unknown>>> {
  let last: Failure = { code: "network" };
  for (let attempt = 0; attempt <= opts.delays.length; attempt++) {
    if (opts.signal?.aborted) return { ok: false, failure: { code: "cancelled" } };
    if (!env.isOnline()) {
      await env.waitOnline(opts.signal);
      if (opts.signal?.aborted) return { ok: false, failure: { code: "cancelled" } };
    }
    const r = await attemptOnce(env, url, await makeInit(), opts.timeoutMs, opts.signal);
    if (r.ok) return r;
    last = r.failure;
    if (last.code === "cancelled" || !retryable(last)) return r;
    if (attempt === opts.delays.length) break;
    // A request that failed because the phone dropped offline is not the server's fault: do not count it.
    if (!env.isOnline()) {
      attempt--;
      continue;
    }
    const ms = Math.max(opts.delays[attempt], r.retryAfterMs ?? 0);
    opts.onWait?.({ attempt: attempt + 1, ms, reason: last.code });
    await env.sleep(ms, opts.signal).catch(() => {});
  }
  return { ok: false, failure: last };
}
