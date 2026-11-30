/**
 * A Messenger customer's name, for the inbox.
 *
 * A thread that began with a comment has the name from the comment. One that
 * began in Messenger has to ask Meta, which may refuse (the app has no access
 * to people's profiles yet) or be slow. So the name is asked while it is
 * missing, at most twice a day per conversation: when the customer writes,
 * and when someone opens the conversation.
 */
import type { FacebookPage } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { getMessengerProfileName } from "./graph";
import { pageToken } from "./pages";

/** Meta is not asked again for the same person sooner than this. */
export const NAME_RETRY_MS = 12 * 60 * 60_000;

export async function learnCustomerName(
  conversation: { id: string; psid: string; userName: string | null },
  page: Pick<FacebookPage, "pageId" | "status" | "accessToken">,
  now = new Date()
): Promise<string | null> {
  if (conversation.userName) return conversation.userName;
  if (page.status !== "ACTIVE" || !page.accessToken) return null;
  // Claimed in the row itself: one asker at a time, and not again for half a day.
  const claimed = await prisma.facebookConversation.updateMany({
    where: {
      id: conversation.id,
      userName: null,
      OR: [{ userNameCheckedAt: null }, { userNameCheckedAt: { lt: new Date(now.getTime() - NAME_RETRY_MS) } }],
    },
    data: { userNameCheckedAt: now },
  });
  if (claimed.count !== 1) return null;
  const name = await getMessengerProfileName(conversation.psid, pageToken({ accessToken: page.accessToken }), page.pageId);
  if (!name) return null;
  await prisma.facebookConversation.updateMany({ where: { id: conversation.id, userName: null }, data: { userName: name } });
  return name;
}
