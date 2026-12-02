/**
 * Which of a post's models the buyer means (docs/plan-calculator.md, 7.3).
 * The code decides, never the model: a model is confirmed only when the
 * buyer's own message points at one and only one of them. Pure.
 */
import { isPostChoice } from "@/lib/bot/measure";
import { cardCm, writtenNumbers } from "./calc";
import { mentionedProductIds, type CatalogProduct } from "./prompt";

/** A buyer's message: its words and the products its photo was recognised as. */
export type BuyerMessage = { text: string; photoIds: string[] };

/** Each number of the text as centimetres it may be: with no unit, as centimetres or as metres. */
function lengthsOf(text: string): number[][] {
  return writtenNumbers([text]).map(({ value, unit }) => {
    if (unit === "m") return [Math.round(value * 100)];
    if (unit === "cm") return [Math.round(value)];
    if (unit === "mm") return [Math.round(value / 10)];
    return [Math.round(value), Math.round(value * 100)];
  });
}

/** The text gives the model's length and width as two of its numbers: "50 على 70" for 50 × 70 cm. */
function sizeSaid(product: CatalogProduct, lengths: number[][]): boolean {
  const card = product.calc;
  const length = card && cardCm(card.lengthValue, card.lengthUnit);
  const width = card && cardCm(card.widthValue, card.widthUnit);
  if (!length || !width) return false;
  return lengths.some((first, i) => first.includes(length) && lengths.some((second, j) => j !== i && second.includes(width)));
}

/**
 * The model the buyer chose, or null. The newest message that points at one
 * model alone wins: a photo of it, its name or code (a «نحب هذا» tap writes
 * the name), or its size. `likedNow`: the product of a «نحب هذا» tap in the
 * newest message, for two models whose names are the same.
 */
export function chosenModel(models: CatalogProduct[], messages: BuyerMessage[], likedNow: string | null = null): string | null {
  const ids = new Set(models.map((model) => model.id));
  const only = (found: string[]) => {
    const fitting = [...new Set(found.filter((id) => ids.has(id)))];
    return fitting.length === 1 ? fitting[0] : null;
  };
  for (const [index, message] of [...messages].reverse().entries()) {
    const named = mentionedProductIds(models, [message.text]);
    if (index === 0 && likedNow && named.includes(likedNow)) return likedNow;
    const lengths = lengthsOf(message.text);
    const chosen = only(message.photoIds) ?? only(named) ?? only(models.filter((model) => sizeSaid(model, lengths)).map((model) => model.id));
    if (chosen) return chosen;
  }
  return null;
}

/** A post's model as the prompt names it: two models may share a name, never a code. */
const modelLabel = (model: CatalogProduct) => (model.code ? `${model.name} (${model.code})` : model.name);

/**
 * A campaign's post with several models, in a conversation: the one chosen,
 * the full cards to show, what the prompt says, and the question to ask
 * before a choice (with how many times it was asked). Null for one model or
 * none. Shared by Messenger and the "try the bot" box.
 */
export function postModels(
  productIds: string[],
  products: CatalogProduct[],
  messages: { from: "customer" | "page"; text: string; photoIds?: string[] }[],
  likedNow: string | null = null
) {
  const models = productIds.flatMap((id) => products.filter((product) => product.id === id));
  if (models.length < 2) return null;
  const said = messages.filter((message) => message.from === "customer").map((message) => ({ text: message.text, photoIds: message.photoIds ?? [] }));
  const picked = models.find((model) => model.id === chosenModel(models, said, likedNow));
  const ids = models.map((model) => model.id);
  return {
    chosen: picked?.id ?? null,
    cardIds: picked ? [picked.id] : ids,
    prompt: { names: models.map(modelLabel), chosen: picked ? modelLabel(picked) : null },
    choose: picked
      ? undefined
      : { productIds: ids, asked: messages.filter((message) => message.from === "page" && isPostChoice(message.text)).length },
  };
}
