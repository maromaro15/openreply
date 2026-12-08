/**
 * The bot's optional actions (PLAN.md 6.14), sent after its text reply:
 * colour cards and product comparisons as Messenger generic templates, each
 * card with a «نحب هذا» button. lib/bot/actions.ts checked every item
 * against the catalog; this loads what it needs and sends.
 *
 * Messenger fetches the pictures itself, so they must be on the public,
 * https domain of the deployment: on localhost nothing is sent.
 */
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { isButtonUrl } from "@/lib/alerts/message";
import { photoWords, planActions, sentPictureKeys, sentText, type ActionCard, type ActionPlan, type ActionProduct, type PhotoKind } from "@/lib/bot/actions";
import { cleanAttributeValues } from "@/lib/catalog/attributes";
import { publicImagePath } from "@/lib/catalog/images";
import type { FacebookConversation, FacebookPage } from "@/app/generated/prisma/client";
import { messageMetadata } from "./echoes";
import { FacebookApiError, sendMessage } from "./graph";
import { pageToken } from "./pages";
import { encodeLikePayload } from "./postbacks";
import { buildGenericTemplates, buildImageAttachment, sendTemplateMessage, type TemplateCard } from "./templates-send";

type Conversation = FacebookConversation & { page: FacebookPage };

import { LIKE_BUTTON } from "@/lib/bot/labels";
export { LIKE_BUTTON };
export const DETAILS_BUTTON = "التفاصيل";
/** How a sent set of cards is stored: the inbox and the model's history read it. */
export const PICTURES = "template";
/** After the colours' pictures: which one (the owner, 2026-12-03). */
export function colourQuestion(french: boolean): string {
  return french
    ? `Quelle couleur vous plaît ? Appuyez sur «${LIKE_BUTTON}» sous sa photo, ou dites-moi son code.`
    : `واش من لون عجبك؟ اضغط «${LIKE_BUTTON}» تحت الصورة تاعو، ولا قولي الكود.`;
}
/** The first attributes a comparison card shows. */
const HIGHLIGHTS = 2;

/** The brand's active products as the planner needs them: pictures and highlights. */
export async function loadActionProducts(workspaceId: string): Promise<ActionProduct[]> {
  const [template, products] = await Promise.all([
    prisma.productAttribute.findMany({
      where: { workspaceId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { key: true, label: true, type: true, options: true, unit: true },
    }),
    prisma.product.findMany({
      where: { workspaceId, status: "ACTIVE" },
      take: 2000,
      select: {
        id: true,
        name: true,
        code: true,
        price: true,
        available: true,
        landingUrl: true,
        attributes: true,
        mainImage: { select: { publicId: true } },
        variants: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: { code: true, name: true, available: true, image: { select: { publicId: true } } },
        },
        // The media section's photos with a copy for the bot (lib/catalog/media.ts), 01 first.
        media: {
          where: { kind: { in: ["PHOTO", "INSTALLED"] }, imageId: { not: null } },
          orderBy: [{ seq: "asc" }, { createdAt: "asc" }],
          select: { kind: true, seq: true, variant: { select: { code: true } }, image: { select: { publicId: true } } },
        },
      },
    }),
  ]);
  return products.map((product) => {
    const values = cleanAttributeValues(template, product.attributes).values;
    const highlights = template
      .filter((attribute) => values[attribute.key] !== undefined)
      .slice(0, HIGHLIGHTS)
      .map((attribute) => {
        const value = values[attribute.key];
        const text = typeof value === "boolean" ? (value ? "✓" : "✗") : String(value);
        return `${attribute.label}: ${text}${attribute.unit && typeof value === "number" ? ` ${attribute.unit}` : ""}`;
      });
    const photos = (product.media ?? []).flatMap((media) =>
      media.image ? [{ variantCode: media.variant?.code ?? null, kind: media.kind as PhotoKind, seq: media.seq, imagePath: publicImagePath(media.image.publicId) }] : []
    );
    const variants = product.variants.map((variant) => ({
      code: variant.code,
      name: variant.name,
      available: variant.available,
      imagePath: variant.image ? publicImagePath(variant.image.publicId) : null,
    }));
    // No main picture: the product's first photo, else a colour's (its «this or that?» card needs one).
    const firstPhoto = photos.find((photo) => photo.kind === "PHOTO" && !photo.variantCode) ?? photos.find((photo) => photo.kind === "PHOTO");
    return {
      id: product.id,
      name: product.name,
      code: product.code,
      price: product.price,
      available: product.available,
      landingUrl: product.landingUrl,
      imagePath: product.mainImage
        ? publicImagePath(product.mainImage.publicId)
        : (firstPhoto?.imagePath ?? variants.find((variant) => variant.imagePath)?.imagePath ?? null),
      highlights,
      variants,
      photos,
    };
  });
}

/** The public base URL Messenger can fetch from, or null (localhost, plain http). */
export function publicBaseUrl(): string | null {
  const base = getBaseUrl().trim().replace(/\/+$/, "");
  return isButtonUrl(base) ? base : null;
}

function cardsOf(plan: ActionPlan, base: string): TemplateCard[] {
  return plan.cards.map((card) => ({
    title: card.title,
    subtitle: card.subtitle,
    imageUrl: `${base}${card.imagePath}`,
    buttons: [
      { type: "postback" as const, title: LIKE_BUTTON, payload: encodeLikePayload(card.productId, card.variantCode) },
      ...(plan.type === "compare" && card.landingUrl
        ? [{ type: "web_url" as const, title: DETAILS_BUTTON, url: card.landingUrl }]
        : []),
    ],
  }));
}

type Row = { text: string | null; attachmentType: string | null; attachmentUrl?: string };

/** One photo the bot sent at full size: its row keeps what it was ("<product>: <title>"). */
const PHOTO = "image";

/**
 * The pictures this conversation already sent, read from its stored rows:
 * the carousels and the bot's photos that did not fail (sentPictureKeys).
 */
export function sentPictures(
  messages: { direction: string; attachmentType: string | null; text: string | null; sendStatus: string | null }[],
  products: ActionProduct[]
): Set<string> {
  const texts = messages
    .filter((message) => message.direction === "OUTBOUND" && message.sendStatus !== "FAILED" && message.text)
    .filter((message) => message.attachmentType === PICTURES || message.attachmentType === PHOTO)
    .map((message) => message.text!);
  return sentPictureKeys(texts, products);
}

/**
 * One stored outbound row per Messenger message, so the inbox and the echoes
 * know it. These rows answer no message (no `replyToMid`): they belong to the
 * reply that asked for them, which alone counts towards the hourly cap.
 */
async function sendTracked(conversation: Conversation, row: Row, send: (metadata: string) => Promise<string | null>) {
  const { id } = await prisma.facebookMessage.create({
    data: {
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      direction: "OUTBOUND",
      author: "BOT",
      origin: "OPENREPLY",
      text: row.text?.slice(0, 500) ?? null,
      attachmentType: row.attachmentType,
      attachmentUrl: row.attachmentUrl ?? null,
      sendStatus: "PENDING",
    },
    select: { id: true },
  });
  try {
    const messageId = await send(messageMetadata(id));
    // An echo may have marked it SENT with this mid already: never downgraded.
    await prisma.facebookMessage.updateMany({
      where: { id, sendStatus: { not: "SENT" } },
      data: { sendStatus: "SENT", sentAt: new Date(), error: null },
    });
    if (messageId) {
      await prisma.facebookMessage.updateMany({ where: { id, mid: null }, data: { mid: messageId } }).catch(() => undefined);
    }
  } catch (error) {
    await prisma.facebookMessage.updateMany({
      where: { id, sendStatus: "PENDING" },
      data: { sendStatus: "FAILED", error: error instanceof Error ? error.message.slice(0, 500) : "Send failed" },
    });
    throw error;
  }
}

/**
 * One product's catalogue picture, after the bot's own question about it
 * («تقصد…؟»). Never throws: the question already went out, and a picture
 * that fails is only logged. False when nothing was sent (no public https
 * address, no picture).
 */
export async function sendProductPicture(conversation: Conversation, productId: string): Promise<boolean> {
  const base = publicBaseUrl();
  if (!base) return false;
  try {
    const product = await prisma.product.findFirst({
      where: { id: productId, workspaceId: conversation.workspaceId, status: "ACTIVE" },
      select: { mainImage: { select: { publicId: true } } },
    });
    if (!product?.mainImage) return false;
    const url = `${base}${publicImagePath(product.mainImage.publicId)}`;
    const token = pageToken(conversation.page);
    await sendTracked(conversation, { text: null, attachmentType: "image", attachmentUrl: url }, (metadata) =>
      sendTemplateMessage(conversation.page.pageId, token, { psid: conversation.psid, message: buildImageAttachment(url), metadata }).then(
        (result) => result.messageId
      )
    );
    return true;
  } catch (error) {
    console.warn(`[Facebook bot] ${conversation.id}: picture not sent:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Plan the model's actions against the catalog and send them. Never throws:
 * the text reply already went out, and a picture that fails is only logged.
 */
export async function sendBotActions(
  conversation: Conversation,
  rawActions: unknown,
  /** The products this conversation is about: a name several products share is one of these. */
  preferred: string[] = [],
  /** The customer writes in Latin letters: the question after the colours in French. */
  french = false,
  /** What the conversation already sent (sentPictures): never sent again. */
  already: Set<string> = new Set()
): Promise<{ sent: number; dropped: number }> {
  if (!Array.isArray(rawActions) || rawActions.length === 0) return { sent: 0, dropped: 0 };
  const base = publicBaseUrl();
  if (!base) {
    console.log(`[Facebook bot] ${conversation.id}: actions skipped, the app has no public https address`);
    return { sent: 0, dropped: rawActions.length };
  }
  let planned: ReturnType<typeof planActions>;
  let token: string;
  try {
    token = pageToken(conversation.page);
    planned = planActions(rawActions, await loadActionProducts(conversation.workspaceId), preferred, already);
  } catch (error) {
    // The reply is out and the job must go on (an order may be ready): no pictures this time.
    console.warn(`[Facebook bot] ${conversation.id}: actions skipped:`, error instanceof Error ? error.message : error);
    return { sent: 0, dropped: rawActions.length };
  }
  const { plans, dropped } = planned;
  if (dropped.length) console.log(`[Facebook bot] ${conversation.id}: actions dropped`, dropped);
  const sent = await sendPlans(conversation, token, base, plans, french);
  // The colours are out: which one, after their pictures. After one colour's photos, sendPlans asked.
  if (sent > 0 && plans.some((plan) => plan.type === "colours") && !plans.some((plan) => plan.type === "photos")) {
    const text = colourQuestion(french);
    await sendTracked(conversation, { text, attachmentType: null }, (metadata) =>
      sendMessage(conversation.page.pageId, token, { psid: conversation.psid, text, metadata }).then((result) => result.message_id ?? null)
    ).catch((error) => console.warn(`[Facebook bot] ${conversation.id}: colour question not sent:`, error instanceof Error ? error.message : error));
  }
  return { sent, dropped: dropped.length };
}

/**
 * The models to choose from, one carousel card each with the code's own
 * subtitle (size and price, lib/bot/measure.ts): «نحب هذا» confirms one.
 * A product without a picture has no card; its name is in the question.
 */
export async function sendChoiceCards(conversation: Conversation, choices: { productId: string; subtitle: string }[]): Promise<number> {
  const base = publicBaseUrl();
  if (!base || choices.length === 0) return 0;
  try {
    const token = pageToken(conversation.page);
    const products = await loadActionProducts(conversation.workspaceId);
    const cards: ActionCard[] = choices.flatMap(({ productId, subtitle }) => {
      const product = products.find((candidate) => candidate.id === productId);
      return product?.imagePath
        ? [{ title: product.name, subtitle, imagePath: product.imagePath, productId, variantCode: null, landingUrl: product.landingUrl }]
        : [];
    });
    return cards.length ? await sendPlans(conversation, token, base, [{ type: "compare", cards }]) : 0;
  } catch (error) {
    // The question is out: no pictures this time.
    console.warn(`[Facebook bot] ${conversation.id}: choice cards skipped:`, error instanceof Error ? error.message : error);
    return 0;
  }
}

/** The plans' carousels, in order; how many went out. Stops at the first failure. */
async function sendPlans(conversation: Conversation, token: string, base: string, plans: ActionPlan[], french = false): Promise<number> {
  const { pageId } = conversation.page;
  const psid = conversation.psid;
  const sendCards = (message: Parameters<typeof sendTemplateMessage>[2]["message"]) => (metadata: string) =>
    sendTemplateMessage(pageId, token, { psid, message, metadata }).then((result) => result.messageId);

  let sent = 0;
  const stop = (error: unknown) => {
    console.warn(`[Facebook bot] ${conversation.id}: actions stopped:`, error instanceof Error ? error.message : error);
    return sent;
  };
  const say = (text: string) =>
    sendTracked(conversation, { text, attachmentType: null }, (metadata) =>
      sendMessage(pageId, token, { psid, text, metadata }).then((result) => result.message_id ?? null)
    );
  for (const plan of plans) {
    if (plan.type === "photos") {
      // One colour's photos at full size, one message each, in the shop's words around them (the owner, 2026-12-07).
      const words = photoWords(plan, french);
      try {
        await say(words.intro);
        for (const card of plan.cards) {
          if (card.kind === "INSTALLED" && words.installed && card === plan.cards.find((each) => each.kind === "INSTALLED")) await say(words.installed);
          const url = `${base}${card.imagePath}`;
          await sendTracked(
            conversation,
            { text: sentText(card.subtitle ?? "", [card.title]), attachmentType: PHOTO, attachmentUrl: url },
            sendCards(buildImageAttachment(url))
          );
          sent += 1;
        }
        await say(words.question);
      } catch (error) {
        return stop(error);
      }
      continue;
    }
    const cards = cardsOf(plan, base);
    const messages = buildGenericTemplates(cards);
    let index = 0;
    for (; index < messages.length; index++) {
      const titles = messages[index].attachment.payload.elements.map((element) => (element as { title?: string }).title ?? "");
      // A colour's cards say whose they are: the conversation knows which were sent (sentPictures).
      const text = plan.type === "colours" ? sentText(plan.cards[0]?.subtitle ?? "", titles) : titles.join(" · ");
      try {
        await sendTracked(conversation, { text, attachmentType: PICTURES }, sendCards(messages[index]));
        sent += 1;
      } catch (error) {
        if (!(error instanceof FacebookApiError) || error.kind !== "invalid_request") return stop(error);
        break;
      }
    }
    if (index === messages.length) continue;
    // Meta refused a template: the remaining pictures one by one, each after its number and name.
    for (const card of cards.slice(index * 10)) {
      try {
        await sendTracked(conversation, { text: card.title, attachmentType: null }, (metadata) =>
          sendMessage(pageId, token, { psid, text: card.title, metadata }).then((result) => result.message_id ?? null)
        );
        await sendTracked(
          conversation,
          { text: null, attachmentType: "image", attachmentUrl: card.imageUrl },
          sendCards(buildImageAttachment(card.imageUrl))
        );
        sent += 1;
      } catch (error) {
        return stop(error);
      }
    }
  }
  return sent;
}
