/**
 * A customer's photo or voice message, for the inbox.
 *
 * Meta's links to them stop working after a few days (their `oe` parameter
 * says when). So the inbox never holds one: it asks this app, which sends
 * the browser to the link it has, or to a fresh one read from the message
 * itself once the old one is past its time.
 */
import { prisma } from "@/lib/db/client";
import { getMessageAttachmentUrl } from "./graph";
import { pageToken } from "./pages";

/** What the inbox plays or shows inside the conversation. */
export const INLINE_MEDIA = ["image", "audio"];

/** Where the inbox asks for a message's photo or audio. */
export function mediaPath(message: { id: string; conversationId: string; attachmentType: string | null; attachmentUrl: string | null }): string | null {
  if (!message.attachmentUrl || !message.attachmentType || !INLINE_MEDIA.includes(message.attachmentType)) return null;
  return `/api/facebook/conversations/${message.conversationId}/messages/${message.id}/media`;
}

/** True once Meta's link is past its time, or within a minute of it. A link that names no time is taken as good. */
export function linkExpired(url: string, now = Date.now()): boolean {
  // A file this app serves itself (a product photo the bot sent).
  if (url.startsWith("/")) return false;
  let expiry: string | null;
  try {
    expiry = new URL(url).searchParams.get("oe");
  } catch {
    return true;
  }
  if (!expiry) return false;
  const until = parseInt(expiry, 16) * 1000;
  return !Number.isFinite(until) || until < now + 60_000;
}

/** The link to send the browser to, within the brand; null when there is none any more. */
export async function freshMediaUrl(workspaceId: string, conversationId: string, messageId: string): Promise<string | null> {
  const message = await prisma.facebookMessage.findFirst({
    where: { id: messageId, conversationId, workspaceId },
    select: { id: true, mid: true, attachmentUrl: true, conversation: { select: { page: true } } },
  });
  if (!message?.attachmentUrl) return null;
  if (!linkExpired(message.attachmentUrl)) return message.attachmentUrl;
  const { page } = message.conversation;
  if (!message.mid || page.status !== "ACTIVE" || !page.accessToken) return null;
  try {
    const url = await getMessageAttachmentUrl(message.mid, pageToken(page));
    if (!url) return null;
    // Kept: the next ones to open the conversation do not ask Meta again.
    await prisma.facebookMessage.updateMany({ where: { id: message.id }, data: { attachmentUrl: url } });
    return url;
  } catch (error) {
    console.warn("[Facebook] No fresh link for an attachment:", error instanceof Error ? error.message : error);
    return null;
  }
}
