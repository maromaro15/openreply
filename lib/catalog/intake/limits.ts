/**
 * Rate limits of the public catalog routes. They have no login to lean on, so
 * unlike the other limits they fail closed: Redis not answering refuses the
 * request ("busy") instead of letting everyone through. Counted per link and
 * per client address (hashed), so one shop owner's phone cannot starve the
 * others and one address cannot hammer every link.
 */
import { hashClickIp } from "@/lib/tracking/server";
import { HOUR_SECONDS, takeWorkspaceQuota, type Quota } from "@/lib/limits/rate-limit";
import { getRedisConnection } from "@/lib/queue/client";
import { bounded } from "./lock";

export const INTAKE_RATE = {
  images: { perLink: 1500, perIp: 1500 },
  submit: { perLink: 30, perIp: 20 },
  /** Reading the shared list: when the page opens and when it comes back to the front. */
  list: { perLink: 1200, perIp: 600 },
  /** Saving a card: about once a second while someone types. */
  cards: { perLink: 6000, perIp: 2400 },
  pin: { perLink: 120, perIp: 30 },
  /** Requests naming a token that matches no link, per address. */
  unknownToken: { max: 60, windowSeconds: 600 },
} as const;

export type IntakeLimit = { ok: true } | { ok: false; error: "rate_limited"; retryAfter: number } | { ok: false; error: "busy" };

function verdict(quotas: Quota[]): IntakeLimit {
  if (quotas.some((quota) => quota.unavailable)) return { ok: false, error: "busy" };
  const refused = quotas.filter((quota) => !quota.allowed);
  if (refused.length === 0) return { ok: true };
  return { ok: false, error: "rate_limited", retryAfter: Math.max(...refused.map((quota) => quota.retryAfter)) };
}

/** An IPv6 client owns its whole /64, so a new address inside it is not a new client; IPv4-mapped is IPv4. */
export function clientNetwork(ip: string | null): string | null {
  if (!ip) return null;
  const address = ip.trim().replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) return mapped[1];
  if (!address.includes(":")) return address;
  const [head, tail] = address.split("::");
  const front = head ? head.split(":") : [];
  const back = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((group) => group.toLowerCase().padStart(4, "0")).join(":")}::/64`;
}

/** A request without a readable address shares one bucket: it is the stricter side. */
const ipKey = (ip: string | null) => hashClickIp(clientNetwork(ip)) ?? "no-address";

/** Counts one request of a known link against the link's limit and the address's. */
export type IntakeRoute = "images" | "submit" | "list" | "cards" | "pin";

export async function takeIntakeQuota(route: IntakeRoute, linkId: string, ip: string | null): Promise<IntakeLimit> {
  const rate = INTAKE_RATE[route];
  const quotas = await Promise.all([
    takeWorkspaceQuota(`catalog-${route}-link`, linkId, rate.perLink, HOUR_SECONDS, true),
    takeWorkspaceQuota(`catalog-${route}-ip`, ipKey(ip), rate.perIp, HOUR_SECONDS, true),
  ]);
  return verdict(quotas);
}

/** Counts one request that named an unknown, off or malformed token: guessing is slowed to a crawl. */
export async function takeUnknownTokenQuota(ip: string | null): Promise<IntakeLimit> {
  const { max, windowSeconds } = INTAKE_RATE.unknownToken;
  return verdict([await takeWorkspaceQuota("catalog-unknown-token", ipKey(ip), max, windowSeconds, true)]);
}

/**
 * Wrong tries of the shared list's code. Five from one address close the code
 * to that address for 15 minutes; 30 in an hour from anywhere close it to
 * every new phone for the rest of the hour, so a million guesses take years.
 * A phone that already gave the right code is never asked again, so neither
 * limit can lock the shop owner out of the list.
 */
export const PIN_TRIES = { perIp: 5, blockSeconds: 15 * 60, perLink: 30 } as const;

const pinKeys = (linkId: string, ip: string | null) => ({
  ip: `catalog-pin:${linkId}:${ipKey(ip)}`,
  link: `catalog-pin:${linkId}:all:${Math.floor(Date.now() / (HOUR_SECONDS * 1000))}`,
});

/** Seconds until this address may try the code again (0: now), or "unavailable" when Redis does not answer. */
export async function pinWait(linkId: string, ip: string | null): Promise<number | "unavailable"> {
  const keys = pinKeys(linkId, ip);
  try {
    const redis = getRedisConnection();
    const [mine, all, left] = await bounded(Promise.all([redis.get(keys.ip), redis.get(keys.link), redis.ttl(keys.ip)]));
    if (Number(mine) >= PIN_TRIES.perIp) return Math.max(1, left);
    if (Number(all) >= PIN_TRIES.perLink) return HOUR_SECONDS - (Math.floor(Date.now() / 1000) % HOUR_SECONDS);
    return 0;
  } catch (error) {
    console.error("[catalog-link] redis unavailable:", error instanceof Error ? error.message : error);
    return "unavailable";
  }
}

/** Counts a wrong try; says how many this address has left before it is closed out. */
export async function pinMissed(linkId: string, ip: string | null): Promise<number> {
  const keys = pinKeys(linkId, ip);
  try {
    const reply = await bounded(
      getRedisConnection()
        .multi()
        .incr(keys.ip)
        .expire(keys.ip, PIN_TRIES.blockSeconds)
        .incr(keys.link)
        .expire(keys.link, HOUR_SECONDS)
        .exec()
    );
    return Math.max(0, PIN_TRIES.perIp - Number(reply?.[0]?.[1] ?? PIN_TRIES.perIp));
  } catch {
    return 0;
  }
}

/** The right code: this address starts again from five tries. */
export async function pinPassed(linkId: string, ip: string | null): Promise<void> {
  try {
    await bounded(getRedisConnection().del(pinKeys(linkId, ip).ip));
  } catch {
    // It expires by itself.
  }
}
