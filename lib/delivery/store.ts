/**
 * A brand's delivery companies: their keys, their rates and offices as last
 * read, and every call to them (docs/delivery-providers.md).
 *
 * - Keys are stored encrypted (lib/meta/oauth encryptToken) and leave the
 *   server as their last four characters only.
 * - Every call goes through callCompany: our limit of calls a minute per
 *   brand and company (Redis), one more try after a second when the company
 *   did not answer, a line in OperationalEvent (brand, company, kind,
 *   success, time), and the connection's state.
 * - When the company stops answering or refuses the keys, the brand's
 *   Telegram recipients and the agency owner hear about it, at most once an
 *   hour per connection (lib/catalog/intake/alert.ts sendChangeAlert).
 * - Rates and offices: read once a day (/api/cron/delivery-refresh) or from
 *   the page's button, kept in the row. Parcels: read when asked, kept five
 *   minutes in Redis.
 */
import { createHash } from "node:crypto";
import type { DeliveryConnection, Prisma } from "@/app/generated/prisma/client";
import { wilayaList } from "@/lib/bot/order";
import { sendChangeAlert } from "@/lib/catalog/intake/alert";
import { prisma } from "@/lib/db/client";
import { takeWorkspaceQuota } from "@/lib/limits/rate-limit";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { getRedisConnection } from "@/lib/queue/client";
import { deliveryAdapter, deliveryAdapters } from "./providers";
import { DeliveryError, type Credentials, type DeliveryAdapter, type DeliveryOffice, type DeliveryRate, type Parcel } from "./types";

export const TRACK_CACHE_SECONDS = 300;
/** Rates read longer ago than this are read again before the bot quotes them. */
export const RATES_MAX_AGE_MS = 7 * 24 * 3_600_000;
const ALERT_EVERY_MS = 3_600_000;
const RETRY_DELAY_MS = 1_000;

export type CallKind = "rates" | "offices" | "track" | "phone" | "test";

// ─── Keys ───────────────────────────────────────────────────────────────────

function credentialsOf(connection: Pick<DeliveryConnection, "credentials">): Credentials {
  try {
    const value = JSON.parse(decryptToken(connection.credentials)) as unknown;
    return value && typeof value === "object" ? (value as Credentials) : {};
  } catch {
    return {};
  }
}

const hintOf = (value: string) => value.slice(-4);

/** What the page shows of a connection: never a key, only its last four characters. */
export interface ConnectionView {
  id: string;
  provider: string;
  name: string;
  fields: { key: string; label: string; help: string; hint: string | null }[];
  isDefault: boolean;
  status: DeliveryConnection["status"];
  lastError: string | null;
  lastCheckedAt: string | null;
  ratesUpdatedAt: string | null;
  officesUpdatedAt: string | null;
  /** With the wilaya's names, for the page's table. */
  rates: (DeliveryRate & { arabic: string; french: string })[];
  offices: number;
}

export function viewOf(connection: DeliveryConnection): ConnectionView {
  const adapter = deliveryAdapter(connection.provider);
  const hints = (connection.hints ?? {}) as Record<string, string>;
  return {
    id: connection.id,
    provider: connection.provider,
    name: adapter?.name ?? connection.provider,
    fields: (adapter?.fields ?? []).map((field) => ({ ...field, hint: hints[field.key] ?? null })),
    isDefault: connection.isDefault,
    status: connection.status,
    lastError: connection.lastError,
    lastCheckedAt: connection.lastCheckedAt?.toISOString() ?? null,
    ratesUpdatedAt: connection.ratesUpdatedAt?.toISOString() ?? null,
    officesUpdatedAt: connection.officesUpdatedAt?.toISOString() ?? null,
    rates: ratesOf(connection).map((rate) => {
      const wilaya = wilayaList()[rate.wilaya - 1];
      return { ...rate, arabic: wilaya?.arabic ?? "", french: wilaya?.name.replace(/^\d+ - /, "") ?? "" };
    }),
    offices: officesOf(connection).length,
  };
}

export const listConnections = (workspaceId: string) =>
  prisma.deliveryConnection.findMany({ where: { workspaceId }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });

/**
 * Saves a brand's keys for a company. A field left empty keeps the key
 * already saved, so the page never needs to show one. The first company is
 * the default one. Throws a plain Error with a message for the page.
 */
export async function saveConnection(
  workspaceId: string,
  provider: string,
  values: Record<string, string>,
  options: { isDefault?: boolean } = {}
): Promise<DeliveryConnection> {
  const adapter = deliveryAdapter(provider);
  if (!adapter) throw new Error("Unknown delivery company.");
  const existing = await prisma.deliveryConnection.findUnique({ where: { workspaceId_provider: { workspaceId, provider } } });
  const credentials: Credentials = existing ? credentialsOf(existing) : {};
  const hints: Record<string, string> = { ...((existing?.hints ?? {}) as Record<string, string>) };
  for (const field of adapter.fields) {
    const value = (values[field.key] ?? "").trim();
    if (value) {
      credentials[field.key] = value;
      hints[field.key] = hintOf(value);
    }
    if (!credentials[field.key]) throw new Error(`Missing: ${field.label}`);
  }
  const others = await prisma.deliveryConnection.count({ where: { workspaceId, provider: { not: provider } } });
  const isDefault = options.isDefault ?? existing?.isDefault ?? others === 0;
  const data = {
    credentials: encryptToken(JSON.stringify(credentials)),
    hints,
    isDefault,
    // New keys: tried again before anything is believed.
    status: "UNTESTED" as const,
    lastError: null,
  };
  const saved = await prisma.$transaction(async (tx) => {
    if (isDefault) await tx.deliveryConnection.updateMany({ where: { workspaceId, provider: { not: provider } }, data: { isDefault: false } });
    return tx.deliveryConnection.upsert({
      where: { workspaceId_provider: { workspaceId, provider } },
      create: { workspaceId, provider, ...data },
      update: data,
    });
  });
  return saved;
}

export async function setDefaultConnection(workspaceId: string, id: string): Promise<boolean> {
  const connection = await prisma.deliveryConnection.findFirst({ where: { id, workspaceId } });
  if (!connection) return false;
  await prisma.$transaction([
    prisma.deliveryConnection.updateMany({ where: { workspaceId }, data: { isDefault: false } }),
    prisma.deliveryConnection.update({ where: { id }, data: { isDefault: true } }),
  ]);
  return true;
}

/** Removes a company; the oldest one left becomes the default. */
export async function deleteConnection(workspaceId: string, id: string): Promise<boolean> {
  const deleted = await prisma.deliveryConnection.deleteMany({ where: { id, workspaceId } });
  if (deleted.count === 0) return false;
  const left = await listConnections(workspaceId);
  if (left.length > 0 && !left.some((connection) => connection.isDefault)) {
    await prisma.deliveryConnection.update({ where: { id: left[0].id }, data: { isDefault: true } });
  }
  return true;
}

// ─── Calls ──────────────────────────────────────────────────────────────────

function errorOf(error: unknown): DeliveryError {
  return error instanceof DeliveryError ? error : new DeliveryError("bad_response", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
}

/** One line of the logs: the brand, the company, the kind of call, whether it worked. Never throws. */
async function logCall(connection: DeliveryConnection, kind: CallKind, ms: number, error: DeliveryError | null): Promise<void> {
  const ok = error === null;
  await prisma.operationalEvent
    .create({
      data: {
        workspaceId: connection.workspaceId,
        source: "DELIVERY",
        level: ok ? "INFO" : "WARNING",
        message: `${connection.provider} ${kind} ${ok ? "ok" : `failed: ${error.kind}`}`,
        payload: { provider: connection.provider, kind, ok, ms, ...(error ? { error: error.kind, detail: error.message } : {}) },
      },
    })
    .catch((failure) => console.error("[delivery] call not logged:", failure instanceof Error ? failure.message : failure));
}

/** In Darija, for the page and the alert: what went wrong, never a key. */
export function errorText(error: DeliveryError, company: string): string {
  if (error.kind === "auth") return `${company} رفضت المفاتيح: غالطين، ولا فات وقتهم، ولا تحبسو. دير Token جديد وحطو في صفحة التوصيل.`;
  if (error.kind === "unreachable") return `${company} ما جاوبتش (${error.message}).`;
  if (error.kind === "rate_limit") return `بزاف تاع الطلبات لـ ${company} في دقيقة، نعاودو من بعد.`;
  return `${company} جاوبت بحاجة ما فهمناهاش (${error.message}).`;
}

/** The company stopped answering or refused the keys: the brand and the agency owner are told, at most once an hour. */
async function alertDown(connection: DeliveryConnection, adapter: DeliveryAdapter, error: DeliveryError): Promise<void> {
  const since = new Date(Date.now() - ALERT_EVERY_MS);
  const claimed = await prisma.deliveryConnection.updateMany({
    where: { id: connection.id, OR: [{ alertedAt: null }, { alertedAt: { lt: since } }] },
    data: { alertedAt: new Date() },
  });
  if (claimed.count === 0) return;
  await sendChangeAlert({
    workspaceId: connection.workspaceId,
    who: adapter.name,
    whoLabel: "الشركة",
    title: "🚚 الربط مع شركة التوصيل ما يخدمش",
    changes: [
      errorText(error, adapter.name),
      "البوت ما يعطي حتى سعر ولا حالة طلبية حتى يرجع الربط: يسقسيكم في Telegram ولا يخلّي الزبون للفريق.",
    ],
    open: "صفحة التوصيل",
    path: "/facebook/delivery",
  }).catch((failure) => console.error("[delivery] alert not sent:", failure instanceof Error ? failure.message : failure));
}

/**
 * One call to the company, with our limit, one more try when it did not
 * answer, the log line and the connection's state. `alert: false` for the
 * page's "try the connection" button: the person pressing it sees the result.
 */
export async function callCompany<T>(
  connection: DeliveryConnection,
  kind: CallKind,
  run: (adapter: DeliveryAdapter, credentials: Credentials) => Promise<T>,
  options: { alert?: boolean } = {}
): Promise<T> {
  const adapter = deliveryAdapter(connection.provider);
  const started = Date.now();
  let failure: DeliveryError | null = null;
  try {
    if (!adapter) throw new DeliveryError("bad_response", `unknown company ${connection.provider}`);
    const quota = await takeWorkspaceQuota(`delivery:${connection.provider}`, connection.workspaceId, adapter.callsPerMinute, 60);
    if (!quota.allowed) throw new DeliveryError("rate_limit", "our limit of calls a minute");
    const credentials = credentialsOf(connection);
    try {
      return await run(adapter, credentials);
    } catch (error) {
      if (!(error instanceof DeliveryError) || error.kind !== "unreachable") throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return await run(adapter, credentials);
    }
  } catch (error) {
    failure = errorOf(error);
    throw failure;
  } finally {
    await logCall(connection, kind, Date.now() - started, failure);
    const status = failure === null ? "OK" : failure.kind === "auth" ? "AUTH_FAILED" : failure.kind === "rate_limit" ? null : "FAILING";
    if (status && (status !== connection.status || failure)) {
      await prisma.deliveryConnection
        .update({
          where: { id: connection.id },
          data: { status, lastCheckedAt: new Date(), lastError: failure && adapter ? errorText(failure, adapter.name) : null },
        })
        .catch(() => undefined);
      connection.status = status;
    }
    if (failure && adapter && options.alert !== false && (failure.kind === "auth" || failure.kind === "unreachable")) {
      await alertDown(connection, adapter, failure);
    }
  }
}

// ─── Rates and offices ──────────────────────────────────────────────────────

function ratesOf(connection: Pick<DeliveryConnection, "rates">): DeliveryRate[] {
  return Array.isArray(connection.rates) ? (connection.rates as unknown as DeliveryRate[]) : [];
}

function officesOf(connection: Pick<DeliveryConnection, "offices">): DeliveryOffice[] {
  return Array.isArray(connection.offices) ? (connection.offices as unknown as DeliveryOffice[]) : [];
}

/** The page's button: are the keys right? Nothing else is read. */
export async function testConnection(connection: DeliveryConnection): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await callCompany(connection, "test", (adapter, credentials) => adapter.testConnection(credentials), { alert: false });
    return { ok: true };
  } catch (error) {
    const adapter = deliveryAdapter(connection.provider);
    return { ok: false, error: errorText(errorOf(error), adapter?.name ?? connection.provider) };
  }
}

/**
 * Reads the rates and the offices again and keeps them. Each is kept on its
 * own: offices that fail leave the new rates saved. Throws the first failure.
 */
export async function refreshConnection(connection: DeliveryConnection, options: { alert?: boolean } = {}): Promise<DeliveryConnection> {
  let first: unknown = null;
  const data: Prisma.DeliveryConnectionUpdateInput = {};
  try {
    const rates = await callCompany(connection, "rates", (adapter, credentials) => adapter.getRates(credentials), options);
    // An empty list is no news: the old rates stay rather than the bot quoting nothing.
    if (rates.length > 0) Object.assign(data, { rates: rates as unknown as Prisma.InputJsonValue, ratesUpdatedAt: new Date() });
  } catch (error) {
    first = error;
  }
  if (!first) {
    try {
      const offices = await callCompany(connection, "offices", (adapter, credentials) => adapter.listOffices(credentials), options);
      Object.assign(data, { offices: offices as unknown as Prisma.InputJsonValue, officesUpdatedAt: new Date() });
    } catch (error) {
      first = error;
    }
  }
  const saved = Object.keys(data).length
    ? await prisma.deliveryConnection.update({ where: { id: connection.id }, data })
    : await prisma.deliveryConnection.findUniqueOrThrow({ where: { id: connection.id } });
  if (first) throw first;
  return saved;
}

/** Every brand's every company, once a day. One that fails does not stop the others. */
export async function refreshAll(): Promise<{ ok: number; failed: number }> {
  const known = new Set(deliveryAdapters().map((adapter) => adapter.id));
  const connections = await prisma.deliveryConnection.findMany({ where: { provider: { in: [...known] } } });
  let ok = 0;
  for (const connection of connections) {
    try {
      await refreshConnection(connection);
      ok++;
    } catch {
      // Logged and alerted in callCompany.
    }
  }
  return { ok, failed: connections.length - ok };
}

// ─── For the bot ────────────────────────────────────────────────────────────

/** The answer of a company to the bot: what it said, or that it could not be asked. */
export type Answer<T> = { ok: true; value: T } | { ok: false; why: string };

/** What the bot may ask a brand's delivery companies (lib/delivery/bot.ts reads it). */
export interface BotDelivery {
  /** The default company's name. */
  company: string;
  looksLikeCode(text: string): boolean;
  /** The default company's rate for a wilaya: null when it does not deliver there. */
  rate(wilaya: number): Promise<Answer<DeliveryRate | null>>;
  /** The default company first, then the others: null when none has this code. */
  track(code: string): Promise<Answer<Parcel | null>>;
  /** Every company's parcels for this phone, newest first. */
  byPhone(phone: string): Promise<Answer<Parcel[]>>;
}

/** Changes with every save of the keys (a fresh encryption): what was read with the old keys is not given. */
const keysOf = (connection: DeliveryConnection) => createHash("sha256").update(connection.credentials).digest("hex").slice(0, 12);

async function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
  const redis = getRedisConnection();
  try {
    const hit = await Promise.race([redis.get(key), new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))]);
    if (hit) return JSON.parse(hit) as T;
  } catch {
    // No cache: the company is asked.
  }
  const value = await read();
  await redis.set(key, JSON.stringify(value), "EX", TRACK_CACHE_SECONDS).catch(() => undefined);
  return value;
}

/** The office a parcel waits at, with its address and position from the kept list. */
function withOffice(parcel: Parcel, offices: DeliveryOffice[]): Parcel {
  if (!parcel.office) return parcel;
  const known = offices.find((office) => office.id === parcel.office!.id);
  return known ? { ...parcel, office: { ...known, name: known.name || parcel.office.name } } : parcel;
}

const why = (error: unknown) => errorOf(error).message;

/**
 * The brand's delivery companies for the bot, or null when it has none it
 * can use. `alert: false` for "try the bot", which sends no alert.
 */
export async function botDelivery(workspaceId: string, options: { alert?: boolean } = {}): Promise<BotDelivery | null> {
  const known = new Set(deliveryAdapters().map((adapter) => adapter.id));
  const connections = (await listConnections(workspaceId)).filter((connection) => known.has(connection.provider));
  if (connections.length === 0) return null;
  const main = connections.find((connection) => connection.isDefault) ?? connections[0];
  const adapters = connections.map((connection) => deliveryAdapter(connection.provider)!);
  return {
    company: deliveryAdapter(main.provider)!.name,
    looksLikeCode: (text) => adapters.some((adapter) => adapter.looksLikeCode(text)),

    async rate(wilaya) {
      let rates = ratesOf(main);
      const fresh = main.ratesUpdatedAt && Date.now() - main.ratesUpdatedAt.getTime() < RATES_MAX_AGE_MS;
      if (!fresh || rates.length === 0) {
        try {
          rates = ratesOf(await refreshConnection(main, options));
        } catch (error) {
          // Never quoted from rates that old or missing.
          return { ok: false, why: why(error) };
        }
      }
      return { ok: true, value: rates.find((rate) => rate.wilaya === wilaya && (rate.home !== null || rate.office !== null)) ?? null };
    },

    async track(code) {
      const clean = code.trim().toUpperCase();
      let failed: string | null = null;
      for (const connection of [main, ...connections.filter((other) => other !== main)]) {
        try {
          const parcel = await cached(`delivery:track:${connection.id}:${keysOf(connection)}:${clean}`, () =>
            callCompany(connection, "track", (adapter, credentials) => adapter.trackParcel(credentials, clean), options)
          );
          if (parcel) return { ok: true, value: withOffice(parcel, officesOf(connection)) };
        } catch (error) {
          failed ??= why(error);
        }
      }
      // Not found anywhere it could be asked; a company that could not be asked may have it.
      return failed ? { ok: false, why: failed } : { ok: true, value: null };
    },

    async byPhone(phone) {
      const key = createHash("sha256").update(phone).digest("hex").slice(0, 32);
      const found: Parcel[] = [];
      for (const connection of connections) {
        try {
          const parcels = await cached(`delivery:phone:${connection.id}:${keysOf(connection)}:${key}`, () =>
            callCompany(connection, "phone", (adapter, credentials) => adapter.findParcelsByPhone(credentials, phone), options)
          );
          found.push(...parcels.map((parcel) => withOffice(parcel, officesOf(connection))));
        } catch (error) {
          return { ok: false, why: why(error) };
        }
      }
      return { ok: true, value: found.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")) };
    },
  };
}
