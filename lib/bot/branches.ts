/**
 * "Where are you?" (the owner, 2026-12-08): the bot answers with the shop's
 * branch, never a person. The branches are entries of the knowledge base,
 * kind BRANCH (title: name, content: address, plus wilaya, town, Google Maps
 * link, directions video and position).
 *
 * - One branch: its address, its Maps link, its video, a friendly line.
 * - Several: which wilaya the customer is in, then the nearest branch only
 *   (same wilaya first, else by distance). Not understood: asked once more,
 *   then every branch in short.
 * - Sent once per conversation, again only when the customer asks again.
 *
 * Pure: what the Page said before comes in as text, as Messenger stores it
 * and as "try the bot" keeps it, so both read the same state.
 */
import type { KnowledgeEntry } from "@/app/generated/prisma/client";
import { PICTURE_WORD } from "./answer";
import { normalizeWilaya, wilayaList } from "./order";

export interface Branch {
  id: string;
  /** Its name, else its town or wilaya (lib/bot/knowledge.ts). */
  title: string;
  address: string;
  wilaya: number | null;
  city: string | null;
  mapsUrl: string | null;
  videoUrl: string | null;
  latitude: number | null;
  longitude: number | null;
}

type BranchEntry = Pick<
  KnowledgeEntry,
  "id" | "kind" | "title" | "content" | "isActive" | "wilaya" | "city" | "mapsUrl" | "videoUrl" | "latitude" | "longitude"
>;

/** The brand's branches the bot may send: active ones with an address. */
export function branchesOf(entries: BranchEntry[]): Branch[] {
  return entries
    .filter((entry) => entry.kind === "BRANCH" && entry.isActive && entry.content.trim())
    .map((entry) => ({
      id: entry.id,
      title: entry.title.trim(),
      address: entry.content.trim(),
      wilaya: entry.wilaya,
      city: entry.city?.trim() || null,
      mapsUrl: entry.mapsUrl,
      videoUrl: entry.videoUrl,
      latitude: entry.latitude,
      longitude: entry.longitude,
    }));
}

/**
 * Each wilaya's capital (latitude, longitude), by number: where a customer of
 * that wilaya is taken to be when the nearest branch is looked for.
 */
export const WILAYA_CENTRES: Readonly<Record<number, readonly [number, number]>> = {
  1: [27.874, -0.294], 2: [36.165, 1.335], 3: [33.8, 2.865], 4: [35.877, 7.113], 5: [35.556, 6.174],
  6: [36.751, 5.056], 7: [34.85, 5.728], 8: [31.617, -2.215], 9: [36.47, 2.83], 10: [36.375, 3.902],
  11: [22.785, 5.523], 12: [35.404, 8.124], 13: [34.878, -1.315], 14: [35.371, 1.317], 15: [36.712, 4.046],
  16: [36.753, 3.059], 17: [34.673, 3.263], 18: [36.82, 5.766], 19: [36.19, 5.41], 20: [34.83, 0.152],
  21: [36.876, 6.906], 22: [35.19, -0.63], 23: [36.9, 7.766], 24: [36.462, 7.426], 25: [36.365, 6.615],
  26: [36.264, 2.753], 27: [35.931, 0.089], 28: [35.706, 4.542], 29: [35.397, 0.14], 30: [31.95, 5.325],
  31: [35.697, -0.633], 32: [33.683, 1.017], 33: [26.483, 8.467], 34: [36.073, 4.761], 35: [36.766, 3.477],
  36: [36.767, 8.313], 37: [27.674, -8.147], 38: [35.607, 1.811], 39: [33.368, 6.867], 40: [35.436, 7.143],
  41: [36.286, 7.951], 42: [36.589, 2.448], 43: [36.45, 6.264], 44: [36.264, 1.968], 45: [33.267, -0.317],
  46: [35.297, -1.14], 47: [32.49, 3.674], 48: [35.737, 0.556], 49: [29.263, 0.231], 50: [21.33, 0.95],
  51: [34.42, 5.07], 52: [30.13, -2.17], 53: [27.197, 2.483], 54: [19.567, 5.767], 55: [33.106, 6.064],
  56: [24.554, 9.484], 57: [33.95, 5.92], 58: [30.58, 2.88],
};

/** Kilometres between two points, on the sphere. */
function distance([lat1, lng1]: readonly [number, number], [lat2, lng2]: readonly [number, number]): number {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(a));
}

function positionOf(branch: Branch): readonly [number, number] | null {
  if (branch.latitude !== null && branch.longitude !== null) return [branch.latitude, branch.longitude];
  return branch.wilaya ? (WILAYA_CENTRES[branch.wilaya] ?? null) : null;
}

/** The branch for a customer of this wilaya: one in it first, else the closest to its capital. */
export function nearestBranch(branches: Branch[], wilaya: number): Branch {
  const same = branches.find((branch) => branch.wilaya === wilaya);
  const centre = WILAYA_CENTRES[wilaya];
  if (same || !centre) return same ?? branches[0];
  const far = (branch: Branch) => {
    const position = positionOf(branch);
    return position ? distance(centre, position) : Infinity;
  };
  return branches.reduce((best, branch) => (far(branch) < far(best) ? branch : best));
}

// ─── Reading the customer ───────────────────────────────────────────────────

export const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}ـ]/gu, "")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();

/**
 * A question about where the shop is, in Darija, Arabic, French or English.
 * The model's send_location catches other ways to ask; this is the code's own
 * guarantee for the common ones, so they never reach a person. Not the
 * customer giving their own address («العنوان: حي 500 مسكن»).
 */
const WHERE = new RegExp(
  [
    // وين راكم، فين المحل، واين كاين الحانوت، وين جايين، وين تقعدو
    String.raw`(?:^|\s)(?:وين|فين|واين|اين|أين)\s*(?:راكم|راكو|رانا|راهو|راهي|كاين|كاينين|جايين|جاي|موجودين|تقعدو|تبيعو|المحل|محلكم|الحانوت|حانوتكم|المغازه|البلاصه|بلاصتكم|الماغازان|يقع|تقع|نلقاكم|نجيكم|نجي)`,
    // العنوان؟ عنوانكم، عنوان المحل، عطيني العنوان، واش هو العنوان، الموقع تاعكم
    String.raw`عنوانكم|عنوان (?:المحل|الحانوت|المغازه|تاعكم)|(?:عطيني|ابعثلي|بعثلي|عاودلي|عاود|واش هو|واشنو|اعطيني|نحب|حاب) (?:ال)?(?:عنوان|لوكاليزاسيون|موقع|لادريس)|^(?:ال)?عنوان\s*[؟?]?$|العنوان تاعكم|الموقع تاعكم|موقعكم|بلاصتكم|لوكاليزاسيون|لادريس`,
    // كيفاش نوصل ليكم، كيف نجي للمحل
    String.raw`(?:كيفاش|كيف|كفاش|شلون) (?:نوصل|نجي|نلحق|نلقاكم|نروح)`,
    // Darija in Latin letters
    String.raw`\b(?:win|fin|wine|wayn)\s*(?:rakom|rakoum|rakou|rakum|kayen|kaynin|l?ma?h[a]?l|l?magasin|l?hanout|jayin|tb[i3]ou)\b|\bkifach\s+nousel|\bkifah\s+nousel`,
    // French
    String.raw`\b(?:vous\s+)?[eê]tes[-\s]+(?:vous\s+)?(?:situ[eé]s?\s+)?o[uù]\b|\bo[uù]\s+(?:[eê]tes|est|se\s+(?:trouve|situe)|vous\s+trouvez|[eê]tes-vous|se\s+trouvent)|\bc'?\s*est\s+o[uù]\b|\bvotre\s+(?:adresse|magasin|boutique|showroom|localisation)|\badresse\s+(?:du|de\s+votre|exacte)|\bl'?adresse\s*\?|\blocalisation\b|\bcomment\s+(?:venir|arriver|vous\s+trouver|aller)`,
    // English
    String.raw`\bwhere\s+(?:are|is|r)\s+(?:you|u|your|the)\b|\byour\s+(?:address|location|shop|store)\b|\b(?:address|location)\s*\?|\bwhere\s+.*located\b|\bhow\s+(?:do|can)\s+i\s+(?:get|come|reach|find)\b|\bdirections\b`,
  ].join("|"),
  "iu"
);

export function isLocationQuestion(text: string): boolean {
  return WHERE.test(fold(text));
}

/** A wilaya named somewhere in the message («انا من سطيف», «f wahran», «wilaya 19»), or null. */
export function findWilaya(text: string): number | null {
  const whole = normalizeWilaya(text);
  if (whole) return whole.number;
  const words = text.split(/[\s,،.!?؟:;()«»"'\-]+/u).filter(Boolean);
  for (const size of [3, 2, 1]) {
    for (let start = 0; start + size <= words.length; start++) {
      const window = words.slice(start, start + size);
      // A bare number in a sentence is a quantity or a size, not a wilaya.
      if (window.every((word) => /^\d+$/.test(word))) continue;
      const found = normalizeWilaya(window.join(" "));
      if (found) return found.number;
    }
  }
  return null;
}

/** A branch whose town or name the customer wrote («انا من العلمة»). */
function branchNamed(branches: Branch[], text: string): Branch | null {
  const said = ` ${fold(text)} `;
  return (
    branches.find((branch) =>
      [branch.city, branch.title].some((name) => {
        const folded = name ? fold(name) : "";
        return folded.length >= 3 && said.includes(folded);
      })
    ) ?? null
  );
}

// ─── The words ──────────────────────────────────────────────────────────────

export type Language = "ar" | "fr" | "en";

/** Arabic letters: Arabic; Latin with English words: English; else French, like the rest of the bot's fixed words. */
export function languageOf(text: string): Language {
  if (/\p{Script=Arabic}/u.test(text)) return "ar";
  return /\b(?:where|your|you|shop|store|address|location|how|get|the|is|are|located|directions)\b/i.test(text) ? "en" : "fr";
}

const WORDS = {
  ar: {
    address: "📍 العنوان: ",
    maps: "🗺️ الموقع في Google Maps:\n",
    video: "🎥 فيديو كيفاش توصل للمحل:\n",
    welcome: "مرحبا بيك في أي وقت 🙏 تحتاج حاجة أخرى؟",
    ask: "عندنا أكثر من محل 😊 من أي ولاية راك، باش نبعثلك عنوان أقرب واحد ليك؟",
    again: "سمحلي ما فهمتش الولاية 🙏 قولي غير اسمها ولا رقمها، مثلا: ",
    or: " ولا ",
    list: "هادو المحلات تاعنا:",
  },
  fr: {
    address: "📍 Adresse : ",
    maps: "🗺️ Sur Google Maps :\n",
    video: "🎥 La vidéo pour venir au magasin :\n",
    welcome: "Bienvenue à tout moment 🙏 Vous avez besoin d'autre chose ?",
    ask: "Nous avons plusieurs magasins 😊 Vous êtes dans quelle wilaya, pour que je vous envoie l'adresse du plus proche ?",
    again: "Désolé, je n'ai pas compris la wilaya 🙏 Dites-moi juste son nom ou son numéro, par exemple : ",
    or: " ou ",
    list: "Voici nos magasins :",
  },
  en: {
    address: "📍 Address: ",
    maps: "🗺️ On Google Maps:\n",
    video: "🎥 Video showing how to get here:\n",
    welcome: "You're welcome anytime 🙏 Anything else you need?",
    ask: "We have several shops 😊 Which wilaya are you in, so I can send you the nearest one?",
    again: "Sorry, I didn't get the wilaya 🙏 Just tell me its name or number, for example: ",
    or: " or ",
    list: "Here are our shops:",
  },
} as const;

const ASKS = Object.values(WORDS).flatMap((words) => [words.ask, words.again]);
const isAsk = (text: string) => ASKS.some((ask) => text.startsWith(ask));
/** Every line of a branch's address starts with the pin: «already sent» is read from it. */
const PIN = "📍";

/** One branch: its address, Maps link, video and a friendly line, each its own message. */
export function branchLines(branch: Branch, language: Language, several: boolean): string[] {
  const words = WORDS[language];
  return [
    several ? `${PIN} ${branch.title}: ${branch.address}` : `${words.address}${branch.address}`,
    ...(branch.mapsUrl ? [`${words.maps}${branch.mapsUrl}`] : []),
    ...(branch.videoUrl ? [`${words.video}${branch.videoUrl}`] : []),
    words.welcome,
  ];
}

function listLines(branches: Branch[], language: Language): string[] {
  const words = WORDS[language];
  return [
    words.list,
    ...branches.map((branch) => [`${PIN} ${branch.title}: ${branch.address}`, branch.mapsUrl].filter(Boolean).join("\n")),
    words.welcome,
  ];
}

function againLine(branches: Branch[], language: Language): string {
  const words = WORDS[language];
  const wilaya = wilayaList()[(branches.find((branch) => branch.wilaya)?.wilaya ?? 16) - 1];
  const name = language === "ar" ? wilaya.arabic : wilaya.name.replace(/^\d+ - /, "");
  return `${words.again}${name}${words.or}${wilaya.number}.`;
}

// ─── The plan ───────────────────────────────────────────────────────────────

export interface LocationInput {
  branches: Branch[];
  /** The customer's message(s) this turn. */
  customerText: string;
  /** What the Page said before this turn, oldest first. */
  pageTexts: string[];
  /** The model asked for it (send_location). */
  modelAsked: boolean;
  /** Wilayas known otherwise: the model's reading of this turn, the order draft's. */
  wilayaHints?: (string | null | undefined)[];
}

export type LocationPlan =
  | { kind: "branch"; branchId: string; lines: string[] }
  | { kind: "ask"; lines: string[] }
  | { kind: "list"; lines: string[] };

/** What the bot sends about where the shop is this turn, or null: no branch, nothing asked, or sent already. */
export function planLocation(input: LocationInput): LocationPlan | null {
  const { branches, customerText, pageTexts } = input;
  if (branches.length === 0) return null;
  const asked = isLocationQuestion(customerText);
  // Our «which wilaya?» was the Page's last word: this message answers it.
  const answering = branches.length > 1 && pageTexts.length > 0 && isAsk(pageTexts[pageTexts.length - 1]);
  if (!asked && !answering && !input.modelAsked) return null;
  // Sent already, and the customer did not ask again: the model's own idea, not sent twice.
  if (!asked && !answering && pageTexts.some((text) => text.startsWith(PIN))) return null;

  const language = languageOf(customerText);
  if (branches.length === 1) return { kind: "branch", branchId: branches[0].id, lines: branchLines(branches[0], language, false) };

  const named = branchNamed(branches, customerText);
  const wilaya =
    findWilaya(customerText) ??
    (input.wilayaHints ?? []).map((hint) => (hint ? normalizeWilaya(hint)?.number : null)).find((number) => number) ??
    null;
  const branch = named ?? (wilaya ? nearestBranch(branches, wilaya) : null);
  if (branch) return { kind: "branch", branchId: branch.id, lines: branchLines(branch, language, true) };

  // How many times in a row it asked already.
  let tries = 0;
  if (answering) for (let index = pageTexts.length - 1; index >= 0 && isAsk(pageTexts[index]); index--) tries++;
  if (tries === 0) return { kind: "ask", lines: [WORDS[language].ask] };
  if (tries === 1) return { kind: "ask", lines: [againLine(branches, language)] };
  return { kind: "list", lines: listLines(branches, language) };
}

// ─── Around the model's answer ──────────────────────────────────────────────

const isLocationAction = (action: unknown) => (action as { type?: unknown } | null)?.type === "send_location";

/** The model asked for the shop's address. */
export function asksLocation(actions: unknown[]): boolean {
  return actions.some(isLocationAction);
}

/** The model's actions for the pictures' code, without send_location. */
export function pictureActions(actions: unknown[]): unknown[] {
  return actions.filter((action) => !isLocationAction(action));
}

/** A handoff the address answers instead: not knowing it, or anything unclear. A complaint or an order stays with a person. */
export function locationAnswers(decision: { kind: string; category?: string }): boolean {
  return decision.kind === "reply" || decision.category === "NOT_IN_KB" || decision.category === "OTHER";
}

/**
 * The messages of the turn: the model's own words first when it asked for the
 * address itself (they answer the rest of the message), never the short word
 * of an empty reply; then the address, map, video and friendly line.
 */
export function withLocation(reply: string | null, plan: LocationPlan, modelAsked: boolean): string[] {
  const own = reply?.trim();
  const keep = modelAsked && own && !Object.values(PICTURE_WORD).includes(own as never);
  return [...(keep ? [own] : []), ...plan.lines];
}
