/**
 * The bot and the brand's delivery company (the owner, 2026-12-08): the
 * price of delivery to a wilaya, and where a customer's parcel is. The
 * model only raises delivery_price or track_parcel; the code asks the
 * company and writes every number and every status itself, in fixed words,
 * so nothing is ever made up. When the company cannot be asked, the plan
 * says so and the caller asks the shop's owner on Telegram, like any other
 * question the bot cannot answer.
 *
 * - "شحال التوصيل لسطيف؟": the office and home prices, then the sale goes
 *   on (the model's own words follow). The place is read with typos, in
 *   French, by number or by commune; not understood, asked again once with
 *   an example. A place the company does not serve is said plainly.
 * - "وين وصلت طلبيتي؟": the tracking code is asked for, or the phone the
 *   order was made with (the order's phone is tried first). Several parcels
 *   on one phone: which one? A parcel at an office: its name, address and
 *   Google Maps link. A wrong code: said kindly, checked again. Every
 *   tracking answer ends with how to ask again.
 * - By phone, only what the company says of the parcel's way (status,
 *   wilaya, office), never the name, address or amount: anyone can type a
 *   phone number. At most five phones an hour per conversation.
 *
 * What the Page said before comes in as text, as Messenger stores it and as
 * "try the bot" keeps it, so both read the same state.
 */
import { fold, languageOf } from "@/lib/bot/branches";
import { normalizeDigits } from "@/lib/bot/guard";
import { normalizePhone } from "@/lib/bot/order";
import { findPlace, placeName, wilayaName, wilayaOf, type Place } from "./places";
import { takeWorkspaceQuota } from "@/lib/limits/rate-limit";
import type { BotDelivery } from "./store";
import type { DeliveryRate, Parcel, ParcelStatus } from "./types";

type Language = "ar" | "fr";

// ─── The words ──────────────────────────────────────────────────────────────

/** Every rates answer starts with it: «already sent for this wilaya» is read from it. */
export const RATES_MARK = "🚚";
/** Every tracking answer ends with it (the owner's words). */
export const TRACK_FOOTER = { ar: "اكتبلنا «طلبيتي» وقتما تحب تعرف وين وصلت 📦", fr: "Écrivez-nous « ma commande » quand vous voulez savoir où elle en est 📦" } as const;

const WORDS = {
  ar: {
    rate: (place: string) => `${RATES_MARK} التوصيل لـ${place}:`,
    office: (price: string) => `🏢 للمكتب: ${price}`,
    home: (price: string) => `🏠 للدار: ${price}`,
    noOffice: "🏢 للمكتب: ما كاينش مكتب تمّا، غير للدار",
    noHome: "🏠 للدار: ما كاينش، غير للمكتب",
    notServed: (place: string) => `${RATES_MARK} سمحلي، التوصيل ما يوصلش لـ${place} دروك 🙏`,
    askPlace: "باش نقولك سعر التوصيل، لأي ولاية؟ قولّي اسمها ولا رقمها، ولا البلدية 😊",
    againPlace: "سمحلي ما فهمتش البلاصة 🙏 قولّي غير اسم الولاية ولا رقمها، مثلا: سطيف ولا 19.",
    which: (options: string[]) => `هذي البلدية كاينة في أكثر من ولاية: ${options.join(" ولا ")}؟`,
    dinars: "دج",
    askCode: "باش نشوفلك وين وصلت طلبيتك، ابعثلي كود التتبّع (كيما DZ-…)، ولا نمرة التيليفون اللي درت بيها الطلبية 📦",
    notFoundCode: (code: string) => `ما لقيتش طلبية بالكود ${code} 🙏 تأكد منو وعاود ابعثهولي، ولا ابعثلي نمرة التيليفون اللي درت بيها الطلبية.`,
    notFoundPhone: "ما لقيتش طلبية بهذي النمرة 🙏 تأكد منها، ولا ابعثلي كود التتبّع.",
    badCode: "هذا الكود ما يشبهش لكود التتبّع 🙏 تأكد منو (مكتوب في الرسالة ولا الورقة تاع الطلبية) وعاود ابعثهولي، ولا ابعثلي نمرة التيليفون.",
    tooMany: "سمحلي، جرّبنا بزاف نمرات 🙏 ابعثلي كود التتبّع، ولا عاود من بعد شوية.",
    several: (count: number) => `لقيت ${count} طلبيات بهذي النمرة. أنهي وحدة؟`,
    option: (index: number, date: string, code: string) => `${index}. طلبية ${date}: ${code}`,
    parcel: (code: string) => `📦 الطلبية ${code}:`,
    status: {
      PREPARING: "راهي تتحضّر، مازال ما خرجتش للتوصيل.",
      IN_TRANSIT: "🚚 راهي في الطريق.",
      IN_WILAYA: "📍 وصلت لولايتك، قريب تخرج للتوصيل.",
      AT_OFFICE: "🏢 راهي في المكتب، تقدر تروح تديها:",
      OUT_FOR_DELIVERY: "🛵 خرجت مع الليفرور، راهو جايك. خلّي التيليفون قريب منك.",
      DELIVERY_ATTEMPT: "📞 الليفرور حاول يوصلك وما قدرش. خلّي التيليفون مفتوح، يعاود يعيطلك.",
      DELIVERED: "✅ وصلت وتسلّمت.",
      RETURNING: "↩️ راهي راجعة للمحل.",
      RETURNED: "↩️ رجعت للمحل.",
      CANCELLED: "❌ تلغات.",
    } satisfies Record<Exclude<ParcelStatus, "UNKNOWN">, string>,
    inWilaya: (wilaya: string) => `📍 وصلت لولايتك (${wilaya})، قريب تخرج للتوصيل.`,
    maps: "🗺️ في Google Maps:",
  },
  fr: {
    rate: (place: string) => `${RATES_MARK} Livraison pour ${place} :`,
    office: (price: string) => `🏢 Au bureau : ${price}`,
    home: (price: string) => `🏠 À domicile : ${price}`,
    noOffice: "🏢 Au bureau : pas de bureau là-bas, à domicile seulement",
    noHome: "🏠 À domicile : non, au bureau seulement",
    notServed: (place: string) => `${RATES_MARK} Désolé, la livraison n'arrive pas à ${place} pour le moment 🙏`,
    askPlace: "Pour vous donner le prix de la livraison, c'est pour quelle wilaya ? Son nom, son numéro ou la commune 😊",
    againPlace: "Désolé, je n'ai pas compris le lieu 🙏 Dites-moi juste le nom de la wilaya ou son numéro, par exemple : Sétif ou 19.",
    which: (options: string[]) => `Cette commune existe dans plusieurs wilayas : ${options.join(" ou ")} ?`,
    dinars: "DA",
    askCode: "Pour voir où en est votre commande, envoyez-moi le code de suivi (comme DZ-…), ou le numéro de téléphone de la commande 📦",
    notFoundCode: (code: string) => `Je ne trouve pas de commande avec le code ${code} 🙏 Vérifiez-le et renvoyez-le moi, ou envoyez le numéro de téléphone de la commande.`,
    notFoundPhone: "Je ne trouve pas de commande avec ce numéro 🙏 Vérifiez-le, ou envoyez-moi le code de suivi.",
    badCode: "Ce code ne ressemble pas à un code de suivi 🙏 Vérifiez-le et renvoyez-le moi, ou envoyez le numéro de téléphone.",
    tooMany: "Désolé, trop de numéros essayés 🙏 Envoyez-moi le code de suivi, ou réessayez un peu plus tard.",
    several: (count: number) => `J'ai trouvé ${count} commandes avec ce numéro. Laquelle ?`,
    option: (index: number, date: string, code: string) => `${index}. Commande du ${date} : ${code}`,
    parcel: (code: string) => `📦 Commande ${code} :`,
    status: {
      PREPARING: "en préparation, pas encore partie.",
      IN_TRANSIT: "🚚 en route.",
      IN_WILAYA: "📍 arrivée dans votre wilaya, bientôt en livraison.",
      AT_OFFICE: "🏢 au bureau, vous pouvez aller la récupérer :",
      OUT_FOR_DELIVERY: "🛵 en livraison, le livreur arrive. Gardez votre téléphone près de vous.",
      DELIVERY_ATTEMPT: "📞 le livreur a essayé de vous joindre sans succès. Gardez votre téléphone ouvert, il va rappeler.",
      DELIVERED: "✅ livrée.",
      RETURNING: "↩️ en retour vers le magasin.",
      RETURNED: "↩️ retournée au magasin.",
      CANCELLED: "❌ annulée.",
    } satisfies Record<Exclude<ParcelStatus, "UNKNOWN">, string>,
    inWilaya: (wilaya: string) => `📍 arrivée dans votre wilaya (${wilaya}), bientôt en livraison.`,
    maps: "🗺️ Sur Google Maps :",
  },
} as const;

const asks = (pick: (words: (typeof WORDS)[Language]) => string) => [pick(WORDS.ar), pick(WORDS.fr)];
const PLACE_ASKS = [...asks((words) => words.askPlace), ...asks((words) => words.againPlace)];
const CODE_ASKS = [
  ...asks((words) => words.askCode),
  ...asks((words) => words.notFoundPhone),
  ...asks((words) => words.badCode),
  ...asks((words) => words.tooMany),
];
const isPlaceAsk = (text: string) => PLACE_ASKS.includes(text) || text.startsWith(WORDS.ar.which([]).split(":")[0]) || text.startsWith(WORDS.fr.which([]).split(":")[0]);
const isCodeAsk = (text: string) => CODE_ASKS.includes(text) || /^(?:ما لقيتش طلبية بالكود|Je ne trouve pas de commande avec le code)/.test(text);
const isWhichParcel = (text: string) => /^(?:لقيت \d+ طلبيات بهذي النمرة|J'ai trouvé \d+ commandes avec ce numéro)/.test(text);

/** 400 → «400 دج». */
function money(amount: number, language: Language): string {
  return `${Math.round(amount)} ${WORDS[language].dinars}`;
}

/** The rate, one message: the place, then the office and home prices. */
export function rateText(rate: DeliveryRate, place: string, language: Language): string {
  const words = WORDS[language];
  return [
    words.rate(place),
    rate.office !== null ? words.office(money(rate.office, language)) : words.noOffice,
    rate.home !== null ? words.home(money(rate.home, language)) : words.noHome,
  ].join("\n");
}

const mapsUrl = (latitude: number, longitude: number) => `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;

/** A parcel's status, then its office, each its own message, then the footer. */
export function parcelLines(parcel: Parcel, language: Language): string[] {
  const words = WORDS[language];
  const status =
    parcel.status === "IN_WILAYA" && parcel.wilaya
      ? words.inWilaya(wilayaName(parcel.wilaya, language))
      : words.status[parcel.status as Exclude<ParcelStatus, "UNKNOWN">];
  const lines = [`${words.parcel(parcel.trackingCode)} ${status}`];
  const office = parcel.status === "AT_OFFICE" ? parcel.office : null;
  if (office) {
    lines.push([`🏢 ${office.name}`, office.address ? `📍 ${office.address}` : ""].filter(Boolean).join("\n"));
    if (office.latitude !== null && office.longitude !== null) lines.push(`${words.maps}\n${mapsUrl(office.latitude, office.longitude)}`);
  }
  return [...lines, TRACK_FOOTER[language]];
}

// ─── Reading the customer ───────────────────────────────────────────────────

/**
 * A question about the price of delivery, or whether the shop delivers
 * somewhere, in Darija, Arabic, French, English or Darija in Latin letters.
 * The model's delivery_price catches other ways to ask.
 */
const RATES = new RegExp(
  [
    String.raw`(?:شحال|قداش|بشحال|بقداش|كم|بكم|ثمن|سعر|سومه|السومه|حق|واش هو)\s*(?:\S+\s+){0,2}(?:ال)?(?:توصيل|ليفريزون|ليفرازون|livraison)`,
    String.raw`(?:ال)?(?:توصيل|ليفريزون|ليفرازون)\s+(?:ل|لـ|الى|إلى|نحو|ل\S+|بشحال|شحال|قداش)`,
    String.raw`(?:توصلو|توصلوا|تبعثو|تبعثوا|كاين توصيل|تليفريو)\s*(?:ل|لـ|الى|حتى)`,
    String.raw`(?:ال)?(?:توصيل|ليفريزون)\s*[؟?]$`,
    String.raw`\b(?:prix|tarifs?|frais|co[uû]t)\s+(?:de\s+(?:la\s+)?)?livraison|\blivraison\s+(?:[àa]|vers|pour|sur|combien|c'?est\s+combien)\b|\bcombien\s+(?:la|pour\s+la|co[uû]te\s+la)\s+livraison|\bvous\s+livrez\b|\blivrez[-\s]vous\b`,
    String.raw`\b(?:delivery|shipping)\s+(?:fee|price|cost|to)\b|\bhow\s+much\s+(?:is\s+)?(?:the\s+)?(?:delivery|shipping)\b|\bdo\s+you\s+deliver\b`,
    String.raw`\b(?:ch7al|chhal|chal|9dach|9adach|9edach|bch7al|bchhal)\s+(?:\S+\s+)?(?:taswil|tawsil|twsil|livraison|livraizon|livrezon|l?livraison)\b|\b(?:taswil|tawsil|livraison)\s+(?:l|li|el)\b`,
  ].join("|"),
  "iu"
);

export function isRatesQuestion(text: string): boolean {
  return RATES.test(fold(text));
}

/**
 * The customer asks where their order is. «طلبيتي» alone counts (the
 * footer tells them to write it); a buyer making an order («نحب ندير
 * طلبية») does not.
 */
const TRACKING = new RegExp(
  [
    String.raw`^(?:وين\s+)?(?:طلبيتي|الطلبيه تاعي|طلبيتنا|كوليتي|الكوليه تاعي|الكوليس تاعي|كومونديتي|الكوموند تاعي|سلعتي)\s*[؟?!.]*$`,
    String.raw`(?:وين|فين|واين|كيفاش راهي|واش صرا|علاش ما|ما زال ما|مازال ما|وقتاش)\s*(?:\S+\s+){0,2}(?:طلبيتي|الطلبيه|طلبيتنا|كوليتي|الكوليه|الكوليس|كومونديتي|الكوموند|سلعتي|السلعه تاعي|الطرد|طردي|الباكيه)`,
    String.raw`(?:طلبيتي|الطلبيه تاعي|كوليتي|الكوليس تاعي|الكوموند تاعي|سلعتي|طردي)\s*(?:\S+\s+){0,2}(?:وين|ما وصلت|ماوصلتش|ما وصلتش|ما جاتش|وصلت|راهي|تعطلت|تأخرت|تاخرت)`,
    String.raw`(?:كود|رقم|كود ال|نمرة)\s*(?:ال)?(?:تتبع|تراكينغ|سوفي)|(?:ال)?تتبع\s+(?:ال)?(?:طلبيه|كوليس|طرد)`,
    String.raw`^(?:ma\s+commande|mon\s+colis|tolbiti|tolbti|commande\s+dyali|commande\s+ta3i|colis\s+(?:ta3i|dyali))\s*[?!.]*$`,
    String.raw`\b(?:o[uù]\s+(?:est|en\s+est)\s+(?:ma|mon)\s+(?:commande|colis)|suivi\s+(?:de\s+)?(?:ma\s+|mon\s+|la\s+|du\s+)?(?:commande|colis)|code\s+de\s+suivi|suivre\s+(?:ma|mon)\s+(?:commande|colis)|ma\s+commande\s+(?:est|n'?est|arrive|toujours))\b`,
    String.raw`\b(?:where\s+is\s+my\s+(?:order|parcel|package)|track(?:ing)?\s+(?:my\s+)?(?:order|parcel|package|number|code)|my\s+order\s+status)\b`,
    String.raw`\b(?:win|fin|wayn)\s+(?:wslat|weslat|rahi|raha)\s+(?:tolbiti|tolbti|commande|lcommande|colis|lcolis|sel3a|sal3ti)\b`,
  ].join("|"),
  "iu"
);

export function isTrackingQuestion(text: string): boolean {
  return TRACKING.test(fold(text));
}

/** Runs of one to four of the message's pieces, glued with dashes: "DZ SE 20261202 00012" is one code. */
function codeCandidates(text: string): string[] {
  const pieces = normalizeDigits(text).split(/[\s,،.!?؟:;()«»"'/]+/u).filter(Boolean);
  const candidates: string[] = [];
  for (let start = 0; start < pieces.length; start++) {
    for (let size = 1; size <= 4 && start + size <= pieces.length; size++) candidates.push(pieces.slice(start, start + size).join("-"));
  }
  return candidates;
}

/** A tracking code of one of the brand's companies in the message, upper case, or null. */
export function findCode(text: string, looksLikeCode: (value: string) => boolean): string | null {
  const found = codeCandidates(text).find((candidate) => looksLikeCode(candidate));
  return found ? found.toUpperCase().replace(/-+/g, "-") : null;
}

/** Something written like an attempt at a code: letters and digits together, six or more. */
function looksLikeCodeAttempt(text: string): boolean {
  return normalizeDigits(text)
    .split(/\s+/)
    .some((word) => word.length >= 6 && /\d/.test(word) && /[a-z]/i.test(word));
}

/** An Algerian phone number in the message, national form, or null. */
export function findPhone(text: string): string | null {
  for (const match of normalizeDigits(text).match(/(?:\+|00)?\d[\d\s.\-]{7,16}\d/g) ?? []) {
    const phone = normalizePhone(match);
    if (phone && /^0[567]/.test(phone)) return phone;
  }
  return null;
}

const ORDINALS: Record<string, number> = {
  الاولي: 1, الاول: 1, اللوله: 1, اللولي: 1, الاوله: 1, premiere: 1, premier: 1, first: 1, "1ere": 1,
  الثانيه: 2, الثاني: 2, deuxieme: 2, second: 2, "2eme": 2,
  الثالثه: 3, الثالث: 3, troisieme: 3, third: 3, "3eme": 3,
};

/** Which of the listed parcels the customer chose: «2», «الثانية», the end of its code, or null. */
function chosenParcel(text: string, codes: string[]): string | null {
  const said = fold(normalizeDigits(text)).replace(/[^\p{L}\p{N}\s-]/gu, " ");
  for (const code of codes) {
    const tail = code.split("-").pop() ?? "";
    if (tail.length >= 3 && new RegExp(`(?:^|\\D)${tail}(?:\\D|$)`).test(said)) return code;
  }
  const number = /^\s*(?:n|no|num|رقم)?\s*(\d)\s*$/.exec(said)?.[1];
  if (number && codes[Number(number) - 1]) return codes[Number(number) - 1];
  for (const word of said.split(/\s+/)) {
    const index = ORDINALS[word];
    if (index && codes[index - 1]) return codes[index - 1];
  }
  return null;
}

// ─── The plan ───────────────────────────────────────────────────────────────

export interface DeliveryTurnInput {
  /** The customer's message(s) this turn. */
  customerText: string;
  /** What the Page said before this turn, oldest first. */
  pageTexts: string[];
  /** The model raised delivery_price / track_parcel. */
  modelAsked: { rates: boolean; track: boolean };
  /** Wilayas known otherwise: the model's reading of this turn, the order draft's. */
  wilayaHints?: (string | null | undefined)[];
  /** The order draft's phone, tried before asking for a code. */
  phoneHint?: string | null;
  /** The wilayas of the shop's branches: never told "it does not deliver there". */
  homeWilayas?: number[];
  /** One more phone search for this conversation this hour, or false. */
  takePhoneSearch: () => Promise<boolean>;
}

export type DeliveryPlan =
  /** Messages to send, each its own. */
  | { kind: "reply"; topic: "rates" | "track"; lines: string[] }
  /** The company could not be asked, or said something the bot cannot word: the shop's owner answers. */
  | { kind: "owner"; topic: "rates" | "track"; note: string };

const down = (topic: "rates" | "track", company: string, why: string): DeliveryPlan => ({
  kind: "owner",
  topic,
  note: `🚚 ${company} ما جاوبتش (${why}). البوت ما عطى حتى رقم ولا حالة: جاوبو أنتوما الزبون.`,
});

/**
 * The customer's language: their words, without codes and phones; a message
 * of a code or a number alone is answered in the language the Page spoke.
 */
function languageFor(text: string, pageTexts: string[]): Language {
  const words = text.replace(/\S*\d\S*/g, " ");
  if (/\p{Script=Arabic}/u.test(words)) return "ar";
  if (/\p{Script=Latin}{2,}/u.test(words)) return languageOf(words) === "ar" ? "ar" : "fr";
  const last = pageTexts.at(-1) ?? "";
  return /\p{Script=Latin}/u.test(last) && !/\p{Script=Arabic}/u.test(last) ? "fr" : "ar";
}

/** The first wilaya the hints name (the order draft's), as a place. */
function placeFromHints(hints: (string | null | undefined)[]): Place | null {
  const wilaya = hints.map((hint) => wilayaOf(hint)).find((number) => number);
  return wilaya ? { kind: "wilaya", wilaya } : null;
}

async function planRates(input: DeliveryTurnInput, company: BotDelivery, language: Language, asked: boolean): Promise<DeliveryPlan | null> {
  const words = WORDS[language];
  const place = findPlace(input.customerText, { numbers: true }) ?? (asked ? placeFromHints(input.wilayaHints ?? []) : null);
  if (place?.kind === "ambiguous") {
    const options = place.options.map((option) =>
      option.commune ? placeName({ kind: "commune", wilaya: option.wilaya, commune: option.commune }, language) : wilayaName(option.wilaya, language)
    );
    return { kind: "reply", topic: "rates", lines: [words.which(options)] };
  }
  if (!place) {
    // Answering our «which wilaya?» with a whole sentence: they moved on, the model answers.
    if (!asked && input.customerText.trim().split(/\s+/).length > 3) return null;
    // How many times in a row it asked already.
    let tries = 0;
    for (let index = input.pageTexts.length - 1; index >= 0 && isPlaceAsk(input.pageTexts[index]); index--) tries++;
    // Still asking the price after two tries: the owner answers, never silence.
    if (tries >= 2) return asked ? { kind: "owner", topic: "rates", note: `🚚 الزبون يسقسي على سعر التوصيل والبوت ما فهمش البلاصة («${input.customerText.trim().slice(0, 80)}»). جاوبو أنتوما الزبون.` } : null;
    return { kind: "reply", topic: "rates", lines: [tries === 0 ? words.askPlace : words.againPlace] };
  }
  const answer = await company.rate(place.wilaya);
  if (!answer.ok) return down("rates", company.company, answer.why);
  const name = placeName(place, language);
  // No price for the shop's own wilaya is the company's list missing it, not "no delivery": the owner answers.
  if (!answer.value && input.homeWilayas?.includes(place.wilaya)) {
    return {
      kind: "owner",
      topic: "rates",
      note: `🚚 الزبون يسقسي على التوصيل لـ${placeName(place, "ar")}، ولاية المحل، و${company.company} ما عطاتش سعر ليها. جاوبو أنتوما الزبون.`,
    };
  }
  return { kind: "reply", topic: "rates", lines: [answer.value ? rateText(answer.value, name, language) : words.notServed(name)] };
}

async function parcelsReply(found: Parcel[], language: Language, company: string): Promise<DeliveryPlan> {
  const words = WORDS[language];
  if (found.length === 0) return { kind: "reply", topic: "track", lines: [words.notFoundPhone] };
  if (found.length === 1) return parcelPlan(found[0], language, company);
  const shown = found.slice(0, 5);
  const date = (parcel: Parcel) => (parcel.createdAt ? new Date(parcel.createdAt).toLocaleDateString(language === "ar" ? "fr-DZ" : "fr-FR", { day: "numeric", month: "numeric" }) : "—");
  return {
    kind: "reply",
    topic: "track",
    lines: [[words.several(shown.length), ...shown.map((parcel, index) => words.option(index + 1, date(parcel), parcel.trackingCode))].join("\n")],
  };
}

function parcelPlan(parcel: Parcel, language: Language, company: string): DeliveryPlan {
  if (parcel.status === "UNKNOWN") {
    return {
      kind: "owner",
      topic: "track",
      note: `🚚 الطلبية ${parcel.trackingCode} عند ${company} حالتها «${parcel.companyStatus}»، والبوت ما يعرفش معناها. جاوبو أنتوما الزبون.`,
    };
  }
  return { kind: "reply", topic: "track", lines: parcelLines(parcel, language) };
}

async function byPhone(phone: string, input: DeliveryTurnInput, company: BotDelivery, language: Language): Promise<DeliveryPlan> {
  if (!(await input.takePhoneSearch())) return { kind: "reply", topic: "track", lines: [WORDS[language].tooMany] };
  const answer = await company.byPhone(phone);
  if (!answer.ok) return down("track", company.company, answer.why);
  return parcelsReply(answer.value, language, company.company);
}

async function byCode(code: string, company: BotDelivery, language: Language): Promise<DeliveryPlan> {
  const answer = await company.track(code);
  if (!answer.ok) return down("track", company.company, answer.why);
  return answer.value ? parcelPlan(answer.value, language, company.company) : { kind: "reply", topic: "track", lines: [WORDS[language].notFoundCode(code)] };
}

async function planTracking(input: DeliveryTurnInput, company: BotDelivery, language: Language): Promise<DeliveryPlan | null> {
  const text = input.customerText;
  const last = input.pageTexts[input.pageTexts.length - 1] ?? "";
  const asked = isTrackingQuestion(text) || input.modelAsked.track;
  const code = findCode(text, (value) => company.looksLikeCode(value));
  if (code) return byCode(code, company, language);

  // Our «which one?»: the customer's choice, by its number or the end of its code.
  if (isWhichParcel(last)) {
    const chosen = chosenParcel(text, findCodes(last, company));
    if (chosen) return byCode(chosen, company, language);
  }
  const answering = isCodeAsk(last);
  const phone = findPhone(text);
  if (phone && (asked || answering || isWhichParcel(last))) return byPhone(phone, input, company, language);
  if (answering && looksLikeCodeAttempt(text)) return { kind: "reply", topic: "track", lines: [WORDS[language].badCode] };
  if (!asked) return null;
  // The phone the order was made with, before asking.
  if (input.phoneHint) {
    const hinted = normalizePhone(input.phoneHint);
    if (hinted && /^0[567]/.test(hinted)) {
      const plan = await byPhone(hinted, input, company, language);
      if (!(plan.kind === "reply" && plan.lines[0] === WORDS[language].notFoundPhone)) return plan;
    }
  }
  return { kind: "reply", topic: "track", lines: [WORDS[language].askCode] };
}

/** Every code of the brand's companies in a text, in order. */
function findCodes(text: string, company: BotDelivery): string[] {
  // Each numbered line of our list ends with its code («1. طلبية 03/12: DZ-…»).
  return [...text.matchAll(/^\s*\d+\.\s.*?(\S+)\s*$/gm)].map((match) => match[1].replace(/[()]/g, "")).filter((value) => company.looksLikeCode(value));
}

/**
 * What the bot says about delivery this turn, or null: nothing asked, or
 * nothing the code can add (the model's answer stands).
 */
export async function planDelivery(input: DeliveryTurnInput, company: BotDelivery): Promise<DeliveryPlan | null> {
  const language = languageFor(input.customerText, input.pageTexts);
  const last = input.pageTexts[input.pageTexts.length - 1] ?? "";
  const tracking =
    isTrackingQuestion(input.customerText) ||
    input.modelAsked.track ||
    isCodeAsk(last) ||
    isWhichParcel(last) ||
    findCode(input.customerText, (value) => company.looksLikeCode(value)) !== null;
  if (tracking) {
    const plan = await planTracking(input, company, language);
    if (plan) return plan;
  }
  const askedRates = isRatesQuestion(input.customerText) || input.modelAsked.rates;
  if (askedRates || isPlaceAsk(last)) return planRates(input, company, language, askedRates);
  return null;
}

// ─── Around the model's answer ──────────────────────────────────────────────

const typeOf = (action: unknown) => (action as { type?: unknown } | null)?.type;

/** What the model raised. */
export function deliveryAsks(actions: unknown[]): { rates: boolean; track: boolean } {
  return { rates: actions.some((action) => typeOf(action) === "delivery_price"), track: actions.some((action) => typeOf(action) === "track_parcel") };
}

/** The model's actions for the pictures' code, without the delivery ones. */
export function withoutDeliveryActions(actions: unknown[]): unknown[] {
  return actions.filter((action) => typeOf(action) !== "delivery_price" && typeOf(action) !== "track_parcel");
}

/** A handoff the delivery answer replaces: not knowing it, or anything unclear. A complaint or a complete order stays with a person. */
export function deliveryAnswers(decision: { kind: string; category?: string }): boolean {
  return decision.kind === "reply" || decision.category === "NOT_IN_KB" || decision.category === "OTHER";
}

/**
 * The messages of the turn, with the model's own words when it wrote some,
 * never the short word of an empty reply. After the prices, they go on with
 * the sale (a greeting stays before the prices); anywhere else they come
 * first, so the turn ends on the code's own line: the tracking footer, or
 * the question the next message answers (read back from the Page's last message).
 */
export function withDelivery(reply: string | null, plan: Extract<DeliveryPlan, { kind: "reply" }>, fillers: readonly string[]): string[] {
  const own = reply?.trim();
  if (!own || fillers.includes(own)) return plan.lines;
  const sentences = own.match(/[^.!?؟\n]+[.!?؟]*\s*/g) ?? [own];
  if (plan.topic === "rates" && plan.lines[0].startsWith(RATES_MARK)) {
    const greeting = GREETS.test(sentences[0]) ? sentences[0].trim() : "";
    const sale = sentences.slice(greeting ? 1 : 0).join("").trim();
    return [...(greeting ? [greeting] : []), ...plan.lines, ...(sale ? [sale] : [])];
  }
  // The code asks for the code, the phone or the place itself: not the model too.
  const rest = sentences.filter((sentence) => !ASKS_ITSELF.test(sentence)).join("").trim();
  return rest ? [rest, ...plan.lines] : plan.lines;
}

const GREETS = /^\s*(?:وعليكم|السلام|سلام|مرحبا|أهلا|اهلا|صباح|مساء|bonjour|bonsoir|salam|salut|hello|hi)(?!\p{L})/iu;

/** A sentence of the model that asks for what the code asks: the tracking code, the phone, the place. */
const ASKS_ITSELF = /كود|رقم|نمر|تيليفون|تلفون|هاتف|ولاي|بلدي|\bcode\b|num[ée]ro|t[ée]l[ée]phone|wilaya|commune/i;

/** The customer asks about a parcel: tracking goes before "where is the shop?" («وين راهي DZ-…»). */
export function aboutParcel(text: string, company: Pick<BotDelivery, "looksLikeCode">): boolean {
  return isTrackingQuestion(text) || findCode(text, (value) => company.looksLikeCode(value)) !== null;
}

/**
 * The rates this conversation was given, as knowledge entries: the model
 * may total them in an order's summary, and the guard knows the numbers
 * come from the shop. Read back from the Page's own messages.
 */
export function ratesSaid(pageTexts: string[]): { kind: "DELIVERY"; title: string; content: string; price: string; isActive: true }[] {
  return pageTexts
    .filter((text) => text.startsWith(RATES_MARK) && /\d/.test(text))
    .map((text) => {
      const [title, ...prices] = text.split("\n");
      return { kind: "DELIVERY" as const, title: title.replace(RATES_MARK, "").replace(/[:：]\s*$/, "").trim(), content: "", price: prices.join("، "), isActive: true as const };
    });
}

/** At most five phone searches an hour per conversation (the owner, 2026-12-08): anyone can type a number. */
export const PHONE_SEARCHES_PER_HOUR = 5;

export function phoneSearches(workspaceId: string, conversationKey: string): () => Promise<boolean> {
  return async () => (await takeWorkspaceQuota(`delivery-phone:${conversationKey}`, workspaceId, PHONE_SEARCHES_PER_HOUR)).allowed;
}
