import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { planActions, promisesPictures, replyWithoutPictures, withoutColourQuestion } from "@/lib/bot/actions";
import { answerCustomer } from "@/lib/bot/answer";
import { handoffText, SYSTEM_REASONS, type BotDecision } from "@/lib/bot/classify";
import { getBotMaxFullCards } from "@/lib/ai/env";
import { getBotSettings, listKnowledge } from "@/lib/bot/knowledge";
import { mergeOrder, orderSummary, parseOrderDraft } from "@/lib/bot/order";
import { goalCollectsOrder } from "@/lib/bot/persona";
import { isOrderReady } from "@/lib/bot/persona-store";
import { loadCatalogForBot } from "@/lib/catalog/bot";
import { postModels } from "@/lib/catalog/models";
import { sizeAndPrice } from "@/lib/bot/measure";
import { prisma } from "@/lib/db/client";
import { landingUrlFor } from "@/lib/facebook/comments";
import { loadVoiceForBot } from "@/lib/voice/store";
import { BOT_TEST_LIMIT_PER_HOUR, rateLimitedResponse, takeWorkspaceQuota } from "@/lib/limits/rate-limit";
import { colourQuestion, LIKE_BUTTON, loadActionProducts, publicBaseUrl } from "@/lib/facebook/bot-actions-send";
import {
  buildCatalogSection,
  catalogReferenceTexts,
  mentionedProductIds,
  selectCardProducts,
} from "@/lib/catalog/prompt";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  message: z.string().trim().min(1).max(1000),
  /** The test conversation so far, kept by the browser. */
  history: z
    .array(z.object({ from: z.enum(["customer", "page"]), text: z.string().trim().min(1).max(2000) }))
    .max(20)
    .default([]),
  /** The order details collected so far in this test, as this route returned them. */
  order: z.unknown().optional(),
  /** The campaign whose post the customer would come from, as on Messenger. */
  campaignId: z.string().trim().max(64).optional(),
});

/**
 * "Try the bot": the answer the bot would give with the saved settings,
 * persona and knowledge base, the customer's state it reads, the order
 * details it collects, and the pictures it would send. Nothing is sent on
 * Messenger, nothing is stored, and no alert goes out.
 */
export async function POST(request: NextRequest) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "Write a message of 1 to 1000 characters.");
  // Each try is a model call: bounded per brand.
  const quota = await takeWorkspaceQuota("bot-test", context.workspaceId, BOT_TEST_LIMIT_PER_HOUR);
  if (!quota.allowed) {
    return rateLimitedResponse("Too many bot tests this hour. Try again later.", quota.retryAfter);
  }

  const customerTexts = [
    ...parsed.data.history.filter((message) => message.from === "customer").map((message) => message.text),
    parsed.data.message,
  ];
  const [settings, knowledge, catalog, voice, campaign] = await Promise.all([
    getBotSettings(context.workspaceId),
    listKnowledge(context.workspaceId),
    loadCatalogForBot(context.workspaceId),
    loadVoiceForBot(context.workspaceId, customerTexts),
    parsed.data.campaignId
      ? prisma.facebookCampaign.findFirst({
          where: { id: parsed.data.campaignId, workspaceId: context.workspaceId },
          include: { products: { orderBy: { position: "asc" }, select: { productId: true } } },
        })
      : Promise.resolve(null),
  ]);
  // As in a conversation: what the customer and the Page said, oldest first.
  const lines = [...parsed.data.history, { from: "customer" as const, text: parsed.data.message }];
  const texts = lines.map((message) => message.text);
  const mentioned = mentionedProductIds(catalog.products, texts);
  // A post with several models: which one first, as on Messenger (lib/catalog/models.ts).
  const post = postModels(campaign?.products.map(({ productId }) => productId) ?? [], catalog.products, lines);
  const cards = selectCardProducts(
    catalog.products,
    { campaignProductId: post ? null : (campaign?.productId ?? null), campaignProductIds: post?.cardIds, mentionedIds: mentioned },
    getBotMaxFullCards()
  );
  // As on Messenger: a last message in Latin letters gets the fixed sentences in French.
  const french = /\p{Script=Latin}/u.test(parsed.data.message) && !/\p{Script=Arabic}/u.test(parsed.data.message);
  // Whatever the browser sends back is checked again, like a stored draft.
  const previousDraft = parseOrderDraft(parsed.data.order ?? null);
  const { handoffMessage } = settings;
  const answer = await answerCustomer({
    businessName: settings.businessName,
    pageName: context.workspace.name,
    instructions: settings.instructions,
    // With the owner's saved answers about the shop itself, as in a conversation.
    knowledge: [...knowledge, ...catalog.savedFaq],
    campaign: campaign ? { name: campaign.name, botContext: campaign.botContext, landingUrl: landingUrlFor(campaign) } : null,
    history: [
      ...parsed.data.history.map((message) => ({ from: message.from, by: "bot" as const, text: message.text })),
      { from: "customer" as const, text: parsed.data.message },
    ],
    catalogSection: buildCatalogSection(catalog.products, cards, catalog.attributes),
    catalogReference: catalogReferenceTexts(catalog.products, cards, catalog.attributes),
    persona: settings.persona,
    order: { fields: settings.orderFields, draft: previousDraft },
    handoffMessage,
    voice,
    // The buyer's sizes: the model reads them, the code computes, as on Messenger.
    measure: catalog.products.length > 0,
    ...(post ? { models: post.prompt } : {}),
  }, {
    calculator: {
      products: catalog.products,
      preferred: post?.chosen ? [post.chosen] : cards.map((card) => card.id),
      french,
      ...(post?.choose ? { choose: post.choose } : {}),
    },
  });

  const collects = goalCollectsOrder(settings.persona.goal);
  const order =
    collects && answer.order
      ? parseOrderDraft(mergeOrder(previousDraft, answer.order, { products: catalog.products, focusIds: mentioned }))
      : previousDraft;
  const orderReady = isOrderReady(settings, answer.customerState, order);
  const readyReason =
    collects && settings.orderFields.length > 0 ? SYSTEM_REASONS.orderReady : SYSTEM_REASONS.readyToBuy;
  // As in a conversation: a complete order outranks a refused reply.
  let decision: BotDecision =
    orderReady && answer.decision.kind === "handoff" && answer.decision.source !== "model"
      ? { kind: "handoff" as const, category: "ORDER_READY" as const, reason: readyReason, source: "system" as const }
      : answer.decision;
  // The pictures it would send after its words, checked against the catalog as on Messenger:
  // the ones the model asked for, or the models to choose from, each with its size and price.
  const choices = answer.measured?.kind === "choose" ? answer.measured.productIds : [];
  const actionProducts = decision.kind === "reply" && (answer.actions.length > 0 || choices.length > 0) ? await loadActionProducts(context.workspaceId) : [];
  const plans = choices.length
    ? [
        {
          type: "compare" as const,
          cards: choices.flatMap((id) => {
            const product = actionProducts.find((candidate) => candidate.id === id);
            const calc = catalog.products.find((candidate) => candidate.id === id)?.calc;
            return product?.imagePath ? [{ title: product.name, subtitle: sizeAndPrice(calc, french), imagePath: product.imagePath }] : [];
          }),
        },
      ].filter((plan) => plan.cards.length > 0)
    : actionProducts.length
      ? planActions(answer.actions, actionProducts, cards.map((card) => card.id)).plans
      : [];
  // As on Messenger: a reply that speaks of pictures none of which goes out says so, with the colours in writing.
  if (decision.kind === "reply" && plans.length === 0 && promisesPictures(decision.text, answer.actions.length > 0)) {
    decision = {
      ...decision,
      text: replyWithoutPictures(decision.text, {
        actions: answer.actions,
        products: actionProducts.length ? actionProducts : await loadActionProducts(context.workspaceId),
        preferred: cards.map((card) => card.id),
        french,
      }),
    };
  }
  // As on Messenger: the code asks which colour after their pictures, not the model too.
  if (decision.kind === "reply" && plans.some((plan) => plan.type === "colours")) {
    decision = { ...decision, text: withoutColourQuestion(decision.text) };
  }
  const pictures =
    plans.length > 0
      ? {
          /** Messenger fetches them itself: only from a public https address. */
          onMessenger: publicBaseUrl() !== null,
          button: LIKE_BUTTON,
          sets: plans.map((plan) => ({
            type: plan.type,
            cards: plan.cards.map(({ title, subtitle, imagePath }) => ({ title, subtitle, imagePath })),
          })),
          /** As on Messenger: after the colours' pictures, which one. */
          question: plans.some((plan) => plan.type === "colours") ? colourQuestion(french) : null,
        }
      : null;

  return NextResponse.json({
    success: true,
    data: {
      decision,
      /** What the customer would get on a handoff: the part the bot answered, then the shop's message. */
      handoffMessage: handoffText(decision.kind === "handoff" && "partial" in decision ? decision.partial : undefined, handoffMessage),
      error: answer.error,
      customerState: answer.customerState,
      /** Kept by the browser and sent back with the next message. */
      order,
      orderLines: order ? orderSummary(order, settings.orderFields).map(({ field, value }) => ({ field, value })) : [],
      orderReady: orderReady ? { reason: readyReason } : null,
      pictures,
      attempts: answer.attempts,
      /** What the calculator made of the buyer's sizes, when the model read some. */
      measured: answer.measured ?? null,
      /** The voice examples the bot was shown for this message. */
      voiceExamples: voice?.examples.length ?? 0,
    },
  });
}
