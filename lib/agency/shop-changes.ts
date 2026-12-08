/**
 * What a shop owner (MEMBER) changes in the dashboard reaches the agency owner
 * on Telegram (docs/plan-shop-page.md, phase 1-c). Every change is written to
 * a Redis list; the first one of a quiet spell starts a timer, and when it
 * ends one alert lists them all, so ten photos are one message, not ten.
 * Replies to customers in the inbox and trying the bot are not changes.
 * ponytail: noted when the request comes in, so a change the server refuses
 * (rare: the screens check first) is listed too. Noting on success would
 * take a line in every route.
 * No log in the dashboard: the list is deleted once sent.
 */
import { prisma } from "@/lib/db/client";
import { sendChangeAlert } from "@/lib/catalog/intake/alert";
import { bounded, claimKey } from "@/lib/catalog/intake/lock";
import { getRedisConnection } from "@/lib/queue/client";
import type { WorkspaceContext } from "@/lib/workspace-access";

/** Changes made within this long of the first one go out together. */
export const CHANGE_WINDOW_SECONDS = 120;

const NOT_CHANGES = [/^\/api\/facebook\/conversations(\/|$)/, /^\/api\/bot\/test$/, /^\/api\/catalog\/import\/preview$/, /^\/api\/delivery\/[^/]+\/(?:test|refresh)$/];

const named = (name: string | null | undefined) => (name ? ` «${name}»` : "");

async function productLabel(workspaceId: string, id: string): Promise<string> {
  const product = await prisma.product.findFirst({ where: { id, workspaceId }, select: { name: true, code: true } });
  return named(product ? [product.code, product.name].filter(Boolean).join(" ") : null);
}

/** One short line in Darija, or null when the request changes nothing of the shop. Read before the change: a deleted product still has its name. */
export async function describeChange(workspaceId: string, method: string, pathname: string): Promise<string | null> {
  if (NOT_CHANGES.some((pattern) => pattern.test(pathname))) return null;
  const parts = pathname.replace(/^\/api\//, "").split("/");
  const verb = method === "POST" ? "زاد" : method === "DELETE" ? "مسح" : "بدّل";

  if (parts[0] === "catalog") {
    if (parts[1] === "products" && parts[2]) {
      const name = await productLabel(workspaceId, parts[2]);
      if (parts[3] === "media") return `بدّل الصور والفيديوهات تاع المنتوج${name}`;
      if (parts[3] === "draft") return `قبل المنتوج${name}`;
      return `${verb} المنتوج${name}`;
    }
    if (parts[1] === "products") return "زاد منتوج جديد";
    if (parts[1] === "media" && parts[2]) {
      const media = await prisma.productMedia.findFirst({ where: { id: parts[2], workspaceId }, select: { productId: true } });
      return `بدّل الصور والفيديوهات تاع المنتوج${media ? await productLabel(workspaceId, media.productId) : ""}`;
    }
    if (parts[1] === "intake") return "قبل كامل المنتوجات اللي كانو يستناو";
    if (parts[1] === "import") return "زاد منتوجات من ملف";
    if (parts[1] === "attributes") return "بدّل خانات المنتوجات";
    if (parts[1] === "images" && parts[2]) {
      const image = await prisma.productImage.findFirst({ where: { id: parts[2], workspaceId }, select: { productId: true } });
      return `مسح صورة من المنتوج${image?.productId ? await productLabel(workspaceId, image.productId) : ""}`;
    }
    // An upload alone (the colour studio's, before saving): the product's save is the change.
    if (parts[1] === "images") return null;
    return `بدّل حاجة في المنتوجات (${parts[1]})`;
  }
  if (parts[0] === "facebook" && parts[1] === "campaigns") {
    if (!parts[2]) return "زاد حملة";
    const campaign = await prisma.facebookCampaign.findFirst({ where: { id: parts[2], workspaceId }, select: { name: true } });
    return `${verb} الحملة${named(campaign?.name)}`;
  }
  if (parts[0] === "voice" || (parts[0] === "bot" && parts[1] === "persona")) return "بدّل صوت البراند";
  if (parts[0] === "bot" && parts[1] === "settings") return "بدّل إعدادات البوت ومعلومات المحل";
  if (parts[0] === "bot" && parts[1] === "answers") return "بدّل الأجوبة المحفوظة";
  if (parts[0] === "bot" || parts[0] === "knowledge") return "بدّل قاعدة المعرفة";
  // Never the keys themselves: which change only.
  if (parts[0] === "delivery") return !parts[1] ? "بدّل مفاتيح شركة التوصيل" : method === "DELETE" ? "نحّى شركة توصيل" : "بدّل شركة التوصيل الأساسية";
  return `بدّل حاجة في اللوحة (${parts.slice(0, 2).join("/")})`;
}

const listKey = (context: Pick<WorkspaceContext, "workspaceId" | "userId">) => `shop-changes:${context.workspaceId}:${context.userId}`;

/** Sends what the list holds, then empties it. */
export async function flushShopChanges(context: Pick<WorkspaceContext, "workspaceId" | "userId">): Promise<void> {
  const key = listKey(context);
  const [[, items]] = (await getRedisConnection().multi().lrange(key, 0, -1).del(key).exec()) as [[unknown, string[]], unknown];
  if (!items?.length) return;
  // The same line twice (a product saved three times) is said once.
  const changes = [...new Set(items)];
  const user = await prisma.user.findUnique({ where: { id: context.userId }, select: { name: true, email: true } });
  await sendChangeAlert({ workspaceId: context.workspaceId, who: user?.name || user?.email || "صاحب المحل", changes });
}

/**
 * Notes one change of a MEMBER. Never throws and never slows the request:
 * the caller does not wait for it.
 * ponytail: the timer lives in the web process; a restart within the window
 * leaves the list in Redis, sent with the next change. A queue job if that
 * ever matters.
 */
export async function noteShopChange(context: WorkspaceContext, request: Request): Promise<void> {
  try {
    const label = await describeChange(context.workspaceId, request.method, new URL(request.url).pathname);
    if (!label) return;
    const key = listKey(context);
    await bounded(getRedisConnection().multi().rpush(key, label).expire(key, 86_400).exec());
    if ((await claimKey(`${key}:timer`, CHANGE_WINDOW_SECONDS)) !== "claimed") return;
    setTimeout(() => {
      flushShopChanges(context).catch((error) => console.error("[shop-changes] alert failed:", error instanceof Error ? error.message : error));
    }, CHANGE_WINDOW_SECONDS * 1000).unref?.();
  } catch (error) {
    console.error("[shop-changes] not noted:", error instanceof Error ? error.message : error);
  }
}
