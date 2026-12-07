/** Selling with the pictures (the owner, 2026-12-07): every colour at once, then one colour's photos a few at a time, never twice. */
import { describe, expect, it } from "vitest";
import {
  ACTION_LIMITS,
  colourReply,
  photoWords,
  planActions,
  sentPictureKeys,
  sentText,
  type ActionPlan,
  type ActionProduct,
} from "../../lib/bot/actions";
import { buildSystemInstruction } from "../../lib/bot/prompt";

const photo = (variantCode: string | null, kind: "PHOTO" | "INSTALLED", seq: number) => ({
  variantCode,
  kind,
  seq,
  imagePath: `/api/public/media/${variantCode ?? "all"}-${kind}-${seq}`,
});

/** Seven angles and two installed photos for its first colour, one of each for the second. */
const PARQUET: ActionProduct = {
  id: "p-spc",
  name: "باركي س ب س",
  code: "ND-13",
  price: "4000",
  available: true,
  landingUrl: null,
  imagePath: "/api/public/media/all-PHOTO-1",
  highlights: [],
  variants: [
    { code: "PSPS-1", name: "بني", available: true, imagePath: "/api/public/media/PSPS-1-PHOTO-1" },
    { code: "PSPS-2", name: "رمادي", available: true, imagePath: "/api/public/media/PSPS-2-PHOTO-1" },
    { code: "PSPS-3", name: null, available: true, imagePath: "/uploads/old-swatch.jpg" },
  ],
  photos: [
    ...[1, 2, 3, 4, 5, 6, 7].map((seq) => photo("PSPS-1", "PHOTO", seq)),
    photo("PSPS-1", "INSTALLED", 1),
    photo("PSPS-1", "INSTALLED", 2),
    photo("PSPS-2", "PHOTO", 1),
    photo("PSPS-2", "INSTALLED", 1),
    photo(null, "PHOTO", 1),
  ],
};
const GLUED: ActionProduct = { ...PARQUET, id: "p-glued", name: "باركي اللاصق", code: "ND-14", photos: [], variants: [] };
const products = [PARQUET, GLUED];

const photosOf = (actions: unknown, sent = new Set<string>()) =>
  planActions(actions, products, [], sent).plans.find((plan): plan is Extract<ActionPlan, { type: "photos" }> => plan.type === "photos");
const titles = (plan: { cards: { title: string }[] } | undefined) => plan?.cards.map((card) => card.title);
/** What the conversation keeps of a plan, as Messenger stores it (lib/facebook/bot-actions-send.ts). */
const keep = (plan: { cards: { title: string }[] }) => plan.cards.map((card) => sentText(PARQUET.name, [card.title]));

describe("one colour's photos (send_photos)", () => {
  const brown = [{ type: "send_photos", product: "ND-13", colours: ["psps 1"] }];

  it("the angles first, 01 first, and one installed photo, at most four", () => {
    expect(ACTION_LIMITS.photosPerReply).toBe(4);
    const plan = photosOf(brown);
    expect(titles(plan)).toEqual(["PSPS-1 بني — صورة 1", "PSPS-1 بني — صورة 2", "PSPS-1 بني — صورة 3", "PSPS-1 بني — مركّب 1"]);
    expect(plan).toMatchObject({ productId: "p-spc", colour: "PSPS-1 بني", first: true, more: 5 });
    expect(plan?.cards.map((card) => card.kind)).toEqual(["PHOTO", "PHOTO", "PHOTO", "INSTALLED"]);
  });

  it("never sends again what the conversation sent: the colour's card is its photo 01", () => {
    // Its card went out with the other colours (send_colours): the photos start at 02.
    const afterCards = sentPictureKeys([sentText(PARQUET.name, ["PSPS-1 بني", "PSPS-2 رمادي"])], products);
    expect(titles(photosOf(brown, afterCards))).toEqual(["PSPS-1 بني — صورة 2", "PSPS-1 بني — صورة 3", "PSPS-1 بني — صورة 4", "PSPS-1 بني — مركّب 1"]);

    // «More photos»: the next ones, until none is left.
    const first = photosOf(brown, afterCards)!;
    const sent = sentPictureKeys([sentText(PARQUET.name, ["PSPS-1 بني", "PSPS-2 رمادي"]), ...keep(first)], products);
    const second = photosOf(brown, sent)!;
    expect(titles(second)).toEqual(["PSPS-1 بني — صورة 5", "PSPS-1 بني — صورة 6", "PSPS-1 بني — صورة 7", "PSPS-1 بني — مركّب 2"]);
    expect(second).toMatchObject({ first: false, more: 0 });
    const all = sentPictureKeys([...sent].map((key) => key.split("|")[1]).map((title) => sentText(PARQUET.name, [title])).concat(keep(second)), products);
    expect(photosOf(brown, all)).toBeUndefined();
    expect(planActions(brown, products, [], all).dropped).toEqual([{ reason: "all_sent", detail: "باركي س ب س" }]);
  });

  it("a colour without a photo in the media section: its own picture; no colour named: the product's, then every colour's", () => {
    expect(titles(photosOf([{ type: "send_photos", product: "باركي س ب س", colours: ["PSPS-3"] }]))).toEqual(["PSPS-3 — صورة 1"]);
    const plan = photosOf([{ type: "send_photos", product: "ND-13", colours: [] }]);
    expect(plan?.colour).toBe("باركي س ب س");
    expect(titles(plan)?.[0]).toBe("باركي س ب س — صورة 1");
    expect(plan?.cards).toHaveLength(4);
  });

  it("one send_photos per reply, and an unknown colour is dropped", () => {
    const { plans, dropped } = planActions(
      [...brown, { type: "send_photos", product: "ND-13", colours: ["PSPS-2"] }, { type: "send_photos", product: "ND-13", colours: ["PSPS-9"] }],
      products
    );
    expect(plans).toHaveLength(1);
    expect(dropped.map((drop) => drop.reason)).toEqual(["extra_photos", "extra_photos"]);
    expect(planActions([{ type: "send_photos", product: "ND-13", colours: ["PSPS-9"] }], products).dropped[0].reason).toBe("unknown_colour");
  });

  it("the shop's words around them: before, before the installed ones, and whether they like it", () => {
    const plan = photosOf(brown)!;
    expect(photoWords(plan, false)).toEqual({
      intro: "هاو PSPS-1 بني من قريب، هكا يبان من كل زاوية 👇",
      installed: "وهكا يبان مركّب عند واحد من الزبائن 👇",
      question: "عجبك PSPS-1 بني؟ عندي صور أخرى تاعو، نبعثهملك؟",
    });
    expect(photoWords({ ...plan, first: false, more: 0 }, false)).toMatchObject({ intro: "هادو صور أخرى تاع PSPS-1 بني 👇", question: "عجبك PSPS-1 بني؟" });
    expect(photoWords({ ...plan, cards: plan.cards.filter((card) => card.kind === "INSTALLED") }, false)).toMatchObject({
      intro: "هاو PSPS-1 بني مركّب عند الزبائن 👇",
      installed: null,
    });
    expect(photoWords(plan, true).question).toBe("Le PSPS-1 بني vous plaît ? J'ai d'autres photos, je vous les envoie ?");
  });
});

describe("every colour at once (send_colours)", () => {
  it("leaves out the colours whose card the conversation sent", () => {
    const sent = sentPictureKeys([sentText(PARQUET.name, ["PSPS-1 بني"])], products);
    const { plans, dropped } = planActions([{ type: "send_colours", product: "ND-13", colours: [] }], products, [], sent);
    expect(plans[0].cards.map((card) => card.title)).toEqual(["PSPS-2 رمادي", "PSPS-3"]);
    expect(dropped).toEqual([{ reason: "already_sent", detail: "باركي س ب س: PSPS-1" }]);
  });

  it("reads the stored rows: the longest product name first, old rows without one for any product", () => {
    const keys = sentPictureKeys(["باركي س ب س: PSPS-1 بني · PSPS-2 رمادي", "باركي اللاصق: PA-1", "C1 أبيض · C2 ذهبي", ""], products);
    expect([...keys]).toEqual(["p-spc|PSPS-1 بني", "p-spc|PSPS-2 رمادي", "p-glued|PA-1", "*|C1 أبيض", "*|C2 ذهبي"]);
  });
});

describe("the reply around the photos", () => {
  const base = { products, preferred: ["p-spc"], french: false, canSend: true };

  it("the photos go out: the model's question and offer go, the code asks after them", () => {
    const plans = [{ type: "photos" as const, productId: "p-spc" }];
    const actions = [{ type: "send_photos", product: "ND-13", colours: ["PSPS-1"] }];
    expect(colourReply("مليح، اختيار مليح. حاب نبعثلك الصور؟ واش من لون عجبك؟", { ...base, actions, plans })).toBe("مليح، اختيار مليح.");
  });

  it("more photos when every one went out: it says so, never a person called", () => {
    const sent = sentPictureKeys(
      PARQUET.photos!.filter((each) => each.variantCode === "PSPS-2").map((each) => sentText(PARQUET.name, [`PSPS-2 رمادي — ${each.kind === "INSTALLED" ? "مركّب" : "صورة"} ${each.seq}`])),
      products
    );
    const actions = [{ type: "send_photos", product: "ND-13", colours: ["PSPS-2"] }];
    expect(colourReply("ها هي صور أخرى.", { ...base, actions, plans: [], sent })).toBe("هادو كامل الصور اللي عندي تاع PSPS-2 رمادي. عجبك؟");
    expect(colourReply("D'accord.", { ...base, actions, plans: [], sent, french: true })).toBe(
      "D'accord.\nCe sont toutes les photos que j'ai du PSPS-2 رمادي. Il vous plaît ?"
    );
  });
});

describe("the strict rules: ask before a person is called", () => {
  const system = buildSystemInstruction({ businessName: "Nova", pageName: "Nova", instructions: null, knowledge: [], campaign: null });

  it("asks what the customer means, twice at most, and keeps NOT_IN_KB for what it understood", () => {
    expect(system).toContain("When you do not understand what the customer means or which product they mean");
    expect(system).toContain("«ما فهمتكش مليح خويا، فهمني بالضبط واش حبيت»");
    expect(system).toContain("«تقصد الرول ولا المتر؟»");
    expect(system).toContain("send them with compare and ask «هذا ولا هذا؟»");
    expect(system).toContain("Hand off with OTHER only when your last two replies already asked them to explain");
    expect(system).toContain("that is NOT_IN_KB");
    expect(system).not.toContain("the request is unclear or risky");
  });
});
