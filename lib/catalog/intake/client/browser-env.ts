import type { Env } from "./request";

/** The real browser behind `Env`. */
export function browserEnv(): Env {
  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done);
    });
  return {
    fetch: (url, init) => fetch(url, init),
    sleep,
    isOnline: () => navigator.onLine !== false,
    waitOnline: (signal) =>
      new Promise<void>((resolve) => {
        if (navigator.onLine !== false || signal?.aborted) return resolve();
        const done = () => {
          window.removeEventListener("online", done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        window.addEventListener("online", done);
        signal?.addEventListener("abort", done);
      }),
  };
}
