/**
 * The public routes' rate limits: counted per link and per address, and they
 * fail CLOSED, unlike the dashboard's other limits.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  down: false,
  hang: false,
}));

vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => ({
    multi: () => {
      let key = "";
      const chain = {
        incr(k: string) {
          key = k;
          return chain;
        },
        expire() {
          return chain;
        },
        async exec() {
          if (redis.down) throw new Error("ECONNREFUSED");
          if (redis.hang) return new Promise(() => undefined);
          const next = (redis.counts.get(key) ?? 0) + 1;
          redis.counts.set(key, next);
          return [[null, next], [null, 1]];
        },
      };
      return chain;
    },
  }),
}));

import { clientNetwork, INTAKE_RATE, takeIntakeQuota, takeUnknownTokenQuota } from "../../lib/catalog/intake/limits";

beforeEach(() => {
  redis.counts.clear();
  redis.down = false;
  redis.hang = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("takeIntakeQuota", () => {
  it("lets a send through until the link's hourly limit, then says when to come back", async () => {
    for (let i = 0; i < INTAKE_RATE.submit.perIp; i += 1) {
      expect(await takeIntakeQuota("submit", "link_1", `10.0.0.${i}`)).toEqual({ ok: true });
    }
    // 21 different addresses, so only the link's own counter can be what runs out.
    let refused: Awaited<ReturnType<typeof takeIntakeQuota>> = { ok: true };
    for (let i = 0; i < INTAKE_RATE.submit.perLink; i += 1) refused = await takeIntakeQuota("submit", "link_1", `10.1.${i}.1`);
    expect(refused).toMatchObject({ ok: false, error: "rate_limited" });
    expect(refused.ok === false && refused.error === "rate_limited" && refused.retryAfter).toBeGreaterThan(0);
  });

  it("limits one address across every link", async () => {
    for (let i = 0; i < INTAKE_RATE.submit.perIp; i += 1) {
      expect(await takeIntakeQuota("submit", `link_${i}`, "9.9.9.9")).toEqual({ ok: true });
    }
    expect(await takeIntakeQuota("submit", "link_other", "9.9.9.9")).toMatchObject({ ok: false, error: "rate_limited" });
    // Another address is not touched.
    expect(await takeIntakeQuota("submit", "link_other", "8.8.8.8")).toEqual({ ok: true });
  });

  it("counts photos and sends apart", async () => {
    for (let i = 0; i < INTAKE_RATE.submit.perIp; i += 1) await takeIntakeQuota("submit", `l${i}`, "7.7.7.7");
    expect(await takeIntakeQuota("submit", "lx", "7.7.7.7")).toMatchObject({ ok: false });
    expect(await takeIntakeQuota("images", "lx", "7.7.7.7")).toEqual({ ok: true });
  });

  it("is BUSY, not open, when Redis is down or does not answer", async () => {
    redis.down = true;
    expect(await takeIntakeQuota("images", "link_1", "1.1.1.1")).toEqual({ ok: false, error: "busy" });
    expect(await takeUnknownTokenQuota("1.1.1.1")).toEqual({ ok: false, error: "busy" });
    redis.down = false;
    redis.hang = true;
    vi.useFakeTimers();
    const pending = takeIntakeQuota("submit", "link_1", "1.1.1.1");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toEqual({ ok: false, error: "busy" });
    vi.useRealTimers();
  });
});

describe("takeUnknownTokenQuota", () => {
  it("allows 60 wrong tokens from one address, then 429", async () => {
    for (let i = 0; i < INTAKE_RATE.unknownToken.max; i += 1) {
      expect(await takeUnknownTokenQuota("5.5.5.5")).toEqual({ ok: true });
    }
    expect(await takeUnknownTokenQuota("5.5.5.5")).toMatchObject({ ok: false, error: "rate_limited" });
    expect(await takeUnknownTokenQuota("6.6.6.6")).toEqual({ ok: true });
  });
});

describe("client networks", () => {
  it("keys an IPv6 client by its /64 and IPv4-mapped ones as IPv4", () => {
    expect(clientNetwork("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:0db8:0001:0002::/64");
    expect(clientNetwork("2001:db8:1:2::1")).toBe("2001:0db8:0001:0002::/64");
    expect(clientNetwork("2001:DB8::5")).toBe("2001:0db8:0000:0000::/64");
    expect(clientNetwork("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(clientNetwork("1.2.3.4")).toBe("1.2.3.4");
    expect(clientNetwork(null)).toBeNull();
  });

  it("counts every address of a /64 as one client, and allows 1500 photos an hour", async () => {
    expect(INTAKE_RATE.images).toEqual({ perLink: 1500, perIp: 1500 });
    for (let i = 0; i < INTAKE_RATE.submit.perIp; i += 1) {
      expect(await takeIntakeQuota("submit", `l${i}`, `2001:db8:1:2:0:0:0:${i + 1}`)).toEqual({ ok: true });
    }
    expect(await takeIntakeQuota("submit", "lx", "2001:db8:1:2:ffff::9")).toMatchObject({ ok: false });
    expect(await takeIntakeQuota("submit", "lx", "2001:db8:1:3::9")).toEqual({ ok: true });
  });
});
