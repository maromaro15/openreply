import { describe, expect, it, vi } from "vitest";
import { requestJson, type Env } from "@/lib/catalog/intake/client/request";
import { parseResults, runSend, uploadTimeoutMs, type SendProgress } from "@/lib/catalog/intake/client/send";
import { blankProduct } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct } from "@/lib/catalog/intake/client/types";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const pid = (c: string) => c.repeat(32);

type Script = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fake clock-free environment: sleeps resolve at once (recorded), a request timeout waits for its abort. */
function makeEnv(script: Script, opts: { online?: () => boolean; waitOnline?: () => Promise<void>; fireTimeout?: () => boolean } = {}) {
  const sleeps: number[] = [];
  const env: Env = {
    fetch: async (url, init) => {
      const r = script(url, init);
      return r;
    },
    sleep: (ms, signal) => {
      if (ms === 60_000)
        return new Promise<void>((res) => {
          signal?.addEventListener("abort", () => res());
          if (opts.fireTimeout?.()) setTimeout(res, 0);
        });
      sleeps.push(ms);
      return Promise.resolve();
    },
    isOnline: opts.online ?? (() => true),
    waitOnline: opts.waitOnline ?? (() => Promise.resolve()),
  };
  return { env, sleeps };
}
const opts = { delays: [2000, 5000, 15000], timeoutMs: 60_000 };

describe("requestJson", () => {
  it("retries a network error with the backoff, then succeeds", async () => {
    let n = 0;
    const { env, sleeps } = makeEnv(() => {
      if (++n < 3) throw new TypeError("offline");
      return json(201, { id: "ok" });
    });
    const r = await requestJson(env, "/x", () => ({ method: "POST" }), opts);
    expect(r).toMatchObject({ ok: true, value: { id: "ok" } });
    expect(sleeps).toEqual([2000, 5000]);
  });

  it("gives up after the last delay with a network failure", async () => {
    const { env, sleeps } = makeEnv(() => {
      throw new TypeError("offline");
    });
    const r = await requestJson(env, "/x", () => ({}), opts);
    expect(r).toEqual({ ok: false, failure: { code: "network" } });
    expect(sleeps).toEqual([2000, 5000, 15000]);
  });

  it("honours Retry-After on 429 when it is longer", async () => {
    let n = 0;
    const { env, sleeps } = makeEnv(() => (++n === 1 ? json(429, { error: "rate_limited" }, { "retry-after": "30" }) : json(200, {})));
    expect((await requestJson(env, "/x", () => ({}), opts)).ok).toBe(true);
    expect(sleeps).toEqual([30_000]);
  });

  it("retries 5xx and busy but not a 4xx refusal", async () => {
    let n = 0;
    const a = makeEnv(() => (++n === 1 ? json(503, { error: "busy" }) : json(200, {})));
    expect((await requestJson(a.env, "/x", () => ({}), opts)).ok).toBe(true);
    n = 0;
    const b = makeEnv(() => (n++, json(422, { error: "unreadable_image" })));
    const r = await requestJson(b.env, "/x", () => ({}), opts);
    expect(r).toMatchObject({ ok: false, failure: { code: "unreadable_image", status: 422 } });
    expect(n).toBe(1);
  });

  it("times out a hanging request and tries again", async () => {
    let n = 0;
    const { env } = makeEnv(
      (_u, init) => {
        if (++n === 1) return new Promise<Response>((_res, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("a", "AbortError"))));
        return json(200, { done: true });
      },
      { fireTimeout: () => n === 1 || n === 0 },
    );
    const r = await requestJson(env, "/x", () => ({}), opts);
    expect(r).toMatchObject({ ok: true });
    expect(n).toBe(2);
  });

  it("waits for the connection while offline without spending an attempt", async () => {
    let online = false;
    let waited = 0;
    const { env } = makeEnv(() => json(200, { ok: 1 }), {
      online: () => online,
      waitOnline: async () => {
        waited++;
        online = true;
      },
    });
    expect((await requestJson(env, "/x", () => ({}), opts)).ok).toBe(true);
    expect(waited).toBe(1);
  });

  it("stops when cancelled", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { env } = makeEnv(() => json(200, {}));
    expect(await requestJson(env, "/x", () => ({}), { ...opts, signal: ctl.signal })).toEqual({ ok: false, failure: { code: "cancelled" } });
  });
});

function product(id: string, photos: string[]): PhoneProduct {
  return { ...blankProduct(id, 1), name: `P ${id}`, photos };
}

function deps(script: Script, extra: Partial<Parameters<typeof runSend>[1]> = {}) {
  const uploaded: Record<string, string> = {};
  const progress: SendProgress[] = [];
  const forgotten: string[][] = [];
  const { env } = makeEnv(script);
  return {
    uploaded,
    progress,
    forgotten,
    d: {
      env,
      token: "tok",
      locale: "ar" as const,
      sendId: "send12345",
      getBlob: async (id: string) => new Blob([id]),
      getUploaded: () => uploaded,
      onUploaded: (b: string, p: string) => void (uploaded[b] = p),
      onForget: (ids: string[]) => {
        forgotten.push(ids);
        for (const [b, p] of Object.entries(uploaded)) if (ids.includes(p)) delete uploaded[b];
      },
      onProgress: (p: SendProgress) => void progress.push(p),
      delays: [1, 1, 1],
      ...extra,
    },
  };
}

describe("runSend", () => {
  it("uploads each photo once, one at a time, then submits", async () => {
    const urls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let k = 0;
    const t = deps(async (url, init) => {
      urls.push(url);
      if (url.endsWith("/images")) {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await Promise.resolve();
        inFlight--;
        return json(201, { id: pid("abcdefgh"[k++]) });
      }
      const body = JSON.parse(String(init.body));
      return json(200, { ok: true, results: body.products.map((p: { clientId: string }) => ({ clientId: p.clientId, status: "created", code: "ND-01" })) });
    });
    t.uploaded["b1"] = pid("z"); // already uploaded earlier: not sent again
    const r = await runSend([product("aaaaaaaa", ["b1", "b2"]), product("bbbbbbbb", ["b2", "b3"])], t.d);
    expect(r).toMatchObject({ ok: true, held: [] });
    expect(urls).toEqual(["/api/public/catalog/tok/images", "/api/public/catalog/tok/images", "/api/public/catalog/tok/submit"]);
    expect(maxInFlight).toBe(1);
    expect(Object.keys(t.uploaded).sort()).toEqual(["b1", "b2", "b3"]);
    const up = t.progress.filter((p) => p.phase === "uploading");
    expect(up[0]).toMatchObject({ done: 0, total: 2, product: "P aaaaaaaa" });
  });

  it("keeps what was uploaded when the connection gives out, and resumes without re-uploading", async () => {
    let fail = true;
    const sent: string[] = [];
    const t = deps((url, init) => {
      if (url.endsWith("/images")) {
        const name = String((init.body as FormData).get("file") instanceof Blob);
        void name;
        if (fail && sent.length >= 1) throw new TypeError("offline");
        sent.push("img");
        return json(201, { id: pid(String(sent.length)) });
      }
      return json(200, { ok: true, results: [] });
    });
    const p = [product("aaaaaaaa", ["b1", "b2", "b3"])];
    const first = await runSend(p, t.d);
    expect(first).toMatchObject({ ok: false, failure: { code: "network" } });
    expect(Object.keys(t.uploaded)).toEqual(["b1"]);
    fail = false;
    const second = await runSend(p, t.d);
    expect(second.ok).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("on missing_images forgets those ids, uploads them again and retries once", async () => {
    let submits = 0;
    let k = 0;
    const t = deps((url, init) => {
      if (url.endsWith("/images")) return json(201, { id: pid("abcdef"[k++]) });
      submits++;
      if (submits === 1) return json(409, { error: "missing_images", missing: [pid("a")] });
      const body = JSON.parse(String(init.body));
      return json(200, { ok: true, results: body.products.map((p: { clientId: string }) => ({ clientId: p.clientId, status: "updated", code: null })) });
    });
    const r = await runSend([product("aaaaaaaa", ["b1", "b2"])], t.d);
    expect(r.ok).toBe(true);
    expect(t.forgotten).toEqual([[pid("a")]]);
    expect(k).toBe(3); // 2 first time + the forgotten one again
    expect(submits).toBe(2);
  });

  it("gives up if the second submit is still missing images", async () => {
    const t = deps((url) => (url.endsWith("/images") ? json(201, { id: pid("a") }) : json(409, { error: "missing_images", missing: [pid("a")] })));
    const r = await runSend([product("aaaaaaaa", ["b1"])], t.d);
    expect(r).toMatchObject({ ok: false, failure: { code: "missing_images" } });
  });

  it("holds back products whose photo is gone or unreadable and sends the others", async () => {
    let n = 0;
    const t = deps(
      (url, init) => {
        if (url.endsWith("/images")) return n++ === 0 ? json(422, { error: "unreadable_image" }) : json(201, { id: pid("c") });
        const body = JSON.parse(String(init.body));
        expect(body.products.map((p: { clientId: string }) => p.clientId)).toEqual(["cccccccc"]);
        return json(200, { ok: true, results: [{ clientId: "cccccccc", status: "created", code: "ND-01" }] });
      },
      { getBlob: async (id: string) => (id === "gone" ? null : new Blob([id])) },
    );
    const r = await runSend([product("aaaaaaaa", ["bad"]), product("bbbbbbbb", ["gone"]), product("cccccccc", ["good"])], t.d);
    expect(r.ok).toBe(true);
    expect(r.held.map((h) => h.clientId)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
  });

  it("stops at once when the link is off", async () => {
    const calls = vi.fn(() => json(404, { error: "link_off" }));
    const t = deps(calls);
    const r = await runSend([product("aaaaaaaa", ["b1", "b2"])], t.d);
    expect(r).toMatchObject({ ok: false, failure: { code: "link_off" } });
    expect(calls).toHaveBeenCalledTimes(1);
  });
});

describe("timeouts and answers", () => {
  it("scales the upload timeout with the photo size, 30 s to 10 min", () => {
    expect(uploadTimeoutMs(0)).toBe(30_000);
    expect(uploadTimeoutMs(500 * 1024)).toBe(30_000 + 103_000);
    expect(uploadTimeoutMs(1e9)).toBe(600_000);
  });
  it("reads only the answer the server promises", () => {
    expect(parseResults({ ok: true, results: [{ clientId: "a", status: "created", code: "X-1" }] })).toEqual([{ clientId: "a", status: "created", code: "X-1" }]);
    expect(parseResults({ ok: true })).toBeNull();
    expect(parseResults({ results: [] })).toBeNull();
    expect(parseResults({ ok: true, results: [{ status: "created" }] })).toBeNull();
  });
  it("treats a 200 that is not JSON as a failure", async () => {
    const { env } = makeEnv(() => new Response("<html>captive portal</html>", { status: 200 }));
    expect(await requestJson(env, "/x", () => ({}), opts)).toMatchObject({ ok: false, failure: { code: "unknown" } });
  });
  it("does not call a too-big submit a heavy photo, and a storage failure is not a lost photo", async () => {
    const a = deps((url) => (url.endsWith("/images") ? json(201, { id: pid("a") }) : json(413, { error: "too_large" })));
    expect(await runSend([product("aaaaaaaa", ["b1"])], a.d)).toMatchObject({ ok: false, failure: { code: "submit_too_large" } });
    const b = deps(() => json(200, {}), { getBlob: async () => { throw new Error("idb"); } });
    const r = await runSend([product("aaaaaaaa", ["b1"])], b.d);
    expect(r).toMatchObject({ ok: false, failure: { code: "storage" }, held: [] });
  });
  it("fails a submit whose answer is not the expected JSON", async () => {
    const t = deps((url) => (url.endsWith("/images") ? json(201, { id: pid("a") }) : json(200, { hello: 1 })));
    expect(await runSend([product("aaaaaaaa", ["b1"])], t.d)).toMatchObject({ ok: false, failure: { code: "unknown" } });
  });
});
