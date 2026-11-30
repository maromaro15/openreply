/** Small Redis locks for the public catalog routes, with the same bounded wait as the rate limits. */
import { randomBytes } from "node:crypto";
import { getRedisConnection } from "@/lib/queue/client";

const REDIS_TIMEOUT_MS = 1500;
const RELEASE_IF_OURS = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis did not answer")), REDIS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** `SET key value NX EX seconds`: "claimed", "taken" by someone else, or "unavailable" (Redis down or silent). */
export async function claimKey(key: string, seconds: number, value = "1"): Promise<"claimed" | "taken" | "unavailable"> {
  try {
    const reply = await bounded(getRedisConnection().set(key, value, "EX", seconds, "NX"));
    return reply === "OK" ? "claimed" : "taken";
  } catch (error) {
    console.error("[catalog-link] redis unavailable:", error instanceof Error ? error.message : error);
    return "unavailable";
  }
}

export type Lock = { ok: true; release: () => Promise<void> } | { ok: false; reason: "held" | "unavailable" };

/** A lock that expires by itself after `seconds`, and is released only if it is still ours. */
export async function takeLock(key: string, seconds: number): Promise<Lock> {
  const mine = randomBytes(12).toString("hex");
  const claimed = await claimKey(key, seconds, mine);
  if (claimed !== "claimed") return { ok: false, reason: claimed === "taken" ? "held" : "unavailable" };
  return {
    ok: true,
    release: async () => {
      try {
        await bounded(getRedisConnection().eval(RELEASE_IF_OURS, 1, key, mine));
      } catch {
        // It expires by itself.
      }
    },
  };
}
