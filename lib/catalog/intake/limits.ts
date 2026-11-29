/**
 * Rate limits of the public catalog routes. They have no login to lean on, so
 * unlike the other limits they fail closed: Redis not answering refuses the
 * request ("busy") instead of letting everyone through. Counted per link and
 * per client address (hashed), so one shop owner's phone cannot starve the
 * others and one address cannot hammer every link.
 */
import { hashClickIp } from "@/lib/tracking/server";
import { HOUR_SECONDS, takeWorkspaceQuota, type Quota } from "@/lib/limits/rate-limit";

export const INTAKE_RATE = {
  images: { perLink: 1500, perIp: 1500 },
  submit: { perLink: 30, perIp: 20 },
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
export async function takeIntakeQuota(route: "images" | "submit", linkId: string, ip: string | null): Promise<IntakeLimit> {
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
