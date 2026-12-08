/**
 * One HTTP call to a delivery company, for the adapters: a deadline, the
 * company's answer read as JSON, and every failure turned into a
 * DeliveryError. The keys travel in the headers only and are never part of
 * an error message, so they never reach a log. Retries and the limit of
 * calls are lib/delivery/store.ts's, the same for every company.
 */
import { DeliveryError } from "./types";

export const DELIVERY_TIMEOUT_MS = 8_000;

export interface JsonAnswer {
  status: number;
  body: unknown;
}

/**
 * The answer, or a DeliveryError: no answer in time or a 5xx is
 * "unreachable", 401 and 403 "auth", 429 "rate_limit", any other 4xx but 404
 * "bad_response". A 404 comes back as it is: for a parcel it means "no such
 * code".
 */
export async function fetchJson(
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: unknown },
  timeoutMs = DELIVERY_TIMEOUT_MS
): Promise<JsonAnswer> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? "GET",
      headers: { Accept: "application/json", ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new DeliveryError("unreachable", timedOut ? `no answer in ${timeoutMs / 1000}s` : "network error");
  }
  const text = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) throw new DeliveryError("auth", `refused the keys (${response.status})`, response.status);
  if (response.status === 429) throw new DeliveryError("rate_limit", "too many calls (429)", 429);
  if (response.status >= 500) throw new DeliveryError("unreachable", `server error (${response.status})`, response.status);
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new DeliveryError("bad_response", `not JSON (${response.status})`, response.status);
    }
  }
  if (response.status >= 400 && response.status !== 404) {
    throw new DeliveryError("bad_response", `${response.status} ${problemTitle(body)}`.trim(), response.status);
  }
  return { status: response.status, body };
}

/** The short reason of an RFC 7807 answer, without the request's details. */
function problemTitle(body: unknown): string {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const title = typeof record.title === "string" ? record.title : typeof record.message === "string" ? record.message : "";
  return title.slice(0, 120);
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const text = (value: unknown): string => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

export const numberOrNull = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
};

/** Lower case, without accents or anything but letters and digits: "Sortie en livraison" is "sortieenlivraison". */
export const statusKey = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
