-- Change 4: buyers' questions answered by the brand owner on Telegram.
-- Additive only: defaulted columns on this branch's BotSettings, a nullable
-- column on this branch's Product, and four new tables with their indexes and
-- foreign keys. No row is changed: an older card's category is read from its
-- description line (lib/questions/saved.ts).


-- AlterTable
ALTER TABLE "BotSettings" ADD COLUMN     "askOwnerEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "askOwnerMessage" TEXT NOT NULL DEFAULT 'نتأكد لك من عند المسؤول ونرد عليك هنا. وإذا عندك سؤال آخر راني معاك.';

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "category" TEXT;

-- CreateTable
CREATE TABLE "OwnerQuestion" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "productId" TEXT,
    "productName" TEXT,
    "colour" TEXT,
    "category" TEXT,
    "question" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "answer" TEXT,
    "answeredByChatId" TEXT,
    "answeredByName" TEXT,
    "answeredAt" TIMESTAMP(3),
    "remindedAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerQuestionWaiter" (
    "id" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "buyerText" TEXT NOT NULL,
    "delivery" TEXT NOT NULL DEFAULT 'PENDING',
    "toldWaitingAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerQuestionWaiter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerQuestionMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "messageId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnerQuestionMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedAnswer" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "category" TEXT,
    "productId" TEXT,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "questionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OwnerQuestion_dedupeKey_key" ON "OwnerQuestion"("dedupeKey");

-- CreateIndex
CREATE INDEX "OwnerQuestion_workspaceId_status_idx" ON "OwnerQuestion"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "OwnerQuestionWaiter_conversationId_idx" ON "OwnerQuestionWaiter"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerQuestionWaiter_questionId_conversationId_key" ON "OwnerQuestionWaiter"("questionId", "conversationId");

-- CreateIndex
CREATE INDEX "OwnerQuestionMessage_questionId_idx" ON "OwnerQuestionMessage"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerQuestionMessage_workspaceId_chatId_messageId_key" ON "OwnerQuestionMessage"("workspaceId", "chatId", "messageId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedAnswer_questionId_key" ON "SavedAnswer"("questionId");

-- CreateIndex
CREATE INDEX "SavedAnswer_workspaceId_isActive_idx" ON "SavedAnswer"("workspaceId", "isActive");

-- AddForeignKey
ALTER TABLE "OwnerQuestionWaiter" ADD CONSTRAINT "OwnerQuestionWaiter_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "OwnerQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerQuestionMessage" ADD CONSTRAINT "OwnerQuestionMessage_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "OwnerQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

