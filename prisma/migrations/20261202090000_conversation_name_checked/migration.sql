-- The inbox shows a Messenger customer's real name. Meta may refuse or be
-- slow the first time it is asked, so the name is asked again while it is
-- missing, at most twice a day: this is when it was last asked.
-- Additive only: one nullable column on this branch's FacebookConversation.

-- AlterTable
ALTER TABLE "FacebookConversation" ADD COLUMN     "userNameCheckedAt" TIMESTAMP(3);
