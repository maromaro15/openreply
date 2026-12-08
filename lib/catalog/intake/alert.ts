/**
 * The alert a send through the catalog link raises: "products wait for your
 * review". It goes to two groups, de-duplicated by channel and address: the
 * brand's own default recipients (with the brand's bot), and the agency
 * owner's, found in the owner's home workspace (the oldest one they own, made
 * at their first sign-in) with that workspace's bot. The second group is how
 * the owner hears about it when the brand never set up Telegram.
 *
 * Sent right away from the web process, like the "send a test alert" button,
 * and logged as one AlertDelivery per recipient.
 */
import type { AlertRecipient } from "@/app/generated/prisma/client";
import { randomUUID } from "node:crypto";
import { deliver, type Message } from "@/lib/alerts/dispatch";
import { isAlertEmailConfigured } from "@/lib/alerts/email";
import { telegramBotToken } from "@/lib/alerts/settings";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { isUniqueViolation } from "@/lib/facebook/conversations";
import { claimKey } from "./lock";

const SEND_TIMEOUT_MS = 8_000;
/** One alert per link in this long: a shop owner pressing send all afternoon is one piece of news. */
const ALERT_EVERY_SECONDS = 600;

/** The owner's home workspace: the oldest one they own. */
async function ownerWorkspaceId(ownerId: string): Promise<string | null> {
  const home = await prisma.workspace.findFirst({ where: { ownerId }, orderBy: { createdAt: "asc" }, select: { id: true } });
  return home?.id ?? null;
}

const defaultRecipients = (workspaceId: string) =>
  prisma.alertRecipient.findMany({
    where: { workspaceId, isActive: true, isDefault: true },
    orderBy: { createdAt: "asc" },
  });

/** Whether the recipient could receive anything: a Telegram one needs its brand's bot, an email one needs email set up. */
async function canReceive(workspaceId: string, recipients: AlertRecipient[]): Promise<boolean> {
  if (recipients.some((recipient) => recipient.channel === "EMAIL") && isAlertEmailConfigured()) return true;
  if (!recipients.some((recipient) => recipient.channel === "TELEGRAM")) return false;
  return (await telegramBotToken(workspaceId)) !== null;
}

/**
 * Whether at least one recipient would get the alert, per group: the brand's
 * own, and the owner's (for the brand card's "will the alert reach you" hint).
 */
export async function catalogAlertTargets(workspaceId: string): Promise<{ brand: boolean; owner: boolean }> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { ownerId: true } });
  const brand = await canReceive(workspaceId, await defaultRecipients(workspaceId));
  if (!workspace) return { brand, owner: false };
  const home = await ownerWorkspaceId(workspace.ownerId);
  if (!home || home === workspaceId) return { brand, owner: brand };
  return { brand, owner: await canReceive(home, await defaultRecipients(home)) };
}

const addressOf = (recipient: AlertRecipient) =>
  `${recipient.channel}:${(recipient.channel === "TELEGRAM" ? recipient.telegramChatId : recipient.email)?.trim().toLowerCase() ?? recipient.id}`;

/**
 * Who hears about a brand's news: its own default recipients (with its bot)
 * and the agency owner's (with the home workspace's bot), each address once.
 */
async function alertTargets(workspaceId: string, ownerId: string): Promise<{ workspaceId: string; recipient: AlertRecipient }[]> {
  const home = await ownerWorkspaceId(ownerId);
  const groups = [workspaceId, ...(home && home !== workspaceId ? [home] : [])];
  const seen = new Set<string>();
  const targets: { workspaceId: string; recipient: AlertRecipient }[] = [];
  for (const groupId of groups) {
    for (const recipient of await defaultRecipients(groupId)) {
      const address = addressOf(recipient);
      if (seen.has(address)) continue;
      seen.add(address);
      targets.push({ workspaceId: groupId, recipient });
    }
  }
  return targets;
}

/** Sends `message` to every target, one AlertDelivery each; a `dedupeKey` already used for a recipient sends nothing again. */
async function sendToTargets(
  targets: { workspaceId: string; recipient: AlertRecipient }[],
  message: Message,
  dedupeKey: (recipientId: string) => string
): Promise<{ sent: number; failed: number }> {
  const outcomes = await Promise.all(
    targets.map(async ({ workspaceId, recipient }): Promise<"sent" | "failed" | "skipped"> => {
      let deliveryId: string;
      try {
        const delivery = await prisma.alertDelivery.create({
          data: {
            workspaceId,
            recipientId: recipient.id,
            channel: recipient.channel,
            category: null,
            conversationId: null,
            dedupeKey: dedupeKey(recipient.id),
            attempts: 1,
          },
          select: { id: true },
        });
        deliveryId = delivery.id;
      } catch (error) {
        // This send already alerted this recipient.
        if (isUniqueViolation(error)) return "skipped";
        console.error("[alerts] could not log an alert:", error instanceof Error ? error.message : error);
        return "failed";
      }
      try {
        await deliver(workspaceId, recipient, message, { timeoutMs: SEND_TIMEOUT_MS });
        await prisma.alertDelivery.update({ where: { id: deliveryId }, data: { status: "SENT", sentAt: new Date() } });
        return "sent";
      } catch (error) {
        await prisma.alertDelivery
          .update({
            where: { id: deliveryId },
            data: { status: "FAILED", error: (error instanceof Error ? error.message : "Unknown error").slice(0, 500) },
          })
          .catch(() => undefined);
        return "failed";
      }
    })
  );
  return {
    sent: outcomes.filter((outcome) => outcome === "sent").length,
    failed: outcomes.filter((outcome) => outcome === "failed").length,
  };
}

const appLink = (path: string) => `${getBaseUrl().replace(/\/$/, "")}${path}`;

/**
 * Alerts the people who review `workspaceId`'s catalog that `count` products
 * wait. Never throws for a send that fails: that is logged in AlertDelivery.
 * A `sendId` already alerted sends nothing again.
 * shortcut: no retry on a failed send, move to the alert queue if alerts get missed.
 */
export async function sendCatalogAlert(input: {
  linkId: string;
  workspaceId: string;
  sendId: string;
  count: number;
}): Promise<{ sent: number; failed: number }> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { name: true, ownerId: true },
  });
  if (!workspace) return { sent: 0, failed: 0 };
  // Redis failing here sends anyway: a missed alert costs more than a second one.
  if ((await claimKey(`catalog-alert:${input.linkId}`, ALERT_EVERY_SECONDS)) === "taken") return { sent: 0, failed: 0 };
  const content = {
    brandName: workspace.name,
    count: input.count,
    link: appLink(`/facebook/products/review?brand=${encodeURIComponent(input.workspaceId)}`),
  };
  return sendToTargets(
    await alertTargets(input.workspaceId, workspace.ownerId),
    { kind: "catalog", content },
    (recipientId) => `catalog:${input.linkId}:${input.sendId}:${recipientId}`
  );
}

/**
 * What a shop owner changed in the dashboard (lib/agency/shop-changes.ts), to
 * the same people as the catalog alert. Never throws for a send that fails.
 */
export async function sendChangeAlert(input: {
  workspaceId: string;
  who: string;
  changes: string[];
  /** Other news in the same shape (lib/delivery/store.ts): its title, labels and page. */
  title?: string;
  whoLabel?: string;
  open?: string;
  path?: string;
}): Promise<{ sent: number; failed: number }> {
  const workspace = await prisma.workspace.findUnique({ where: { id: input.workspaceId }, select: { name: true, ownerId: true } });
  if (!workspace || !input.changes.length) return { sent: 0, failed: 0 };
  const batch = randomUUID();
  const { title, whoLabel, open } = input;
  return sendToTargets(
    await alertTargets(input.workspaceId, workspace.ownerId),
    {
      kind: "change",
      content: { brandName: workspace.name, who: input.who, changes: input.changes, link: appLink(input.path ?? "/facebook/products"), title, whoLabel, open },
    },
    (recipientId) => `change:${batch}:${recipientId}`
  );
}
