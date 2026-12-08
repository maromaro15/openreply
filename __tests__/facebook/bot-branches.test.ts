/** "Where are you?" (the owner, 2026-12-08): the shop's address, map and video by the code, the nearest branch, never a person. */
import { describe, expect, it } from "vitest";
import {
  asksLocation,
  branchesOf,
  findWilaya,
  isLocationQuestion,
  locationAnswers,
  nearestBranch,
  pictureActions,
  planLocation,
  withLocation,
  type Branch,
} from "../../lib/bot/branches";
import { PICTURE_WORD } from "../../lib/bot/answer";
import { actionsPromptSection } from "../../lib/bot/actions";
import { formatKnowledgeBase } from "../../lib/bot/knowledge";

const MAPS = "https://maps.app.goo.gl/kr7kefx3u5gFKMwf8?g_st=iw";
const VIDEO = "https://www.facebook.com/share/r/1J8gdTx5Vx/?mibextid=wwXIfr";

const branch = (id: string, wilaya: number, city: string, extra: Partial<Branch> = {}): Branch => ({
  id,
  title: city,
  address: `حي المحل، ${city}`,
  wilaya,
  city,
  mapsUrl: `${MAPS}&${id}`,
  videoUrl: null,
  latitude: null,
  longitude: null,
  ...extra,
});

const EULMA: Branch = {
  id: "eulma",
  title: "العلمة",
  address: "حي الهواري بومدين، العلمة، سطيف",
  wilaya: 19,
  city: "العلمة",
  mapsUrl: MAPS,
  videoUrl: VIDEO,
  latitude: null,
  longitude: null,
};
const ALGER = branch("alger", 16, "الجزائر");
const ORAN = branch("oran", 31, "وهران");
const SEVERAL = [EULMA, ALGER, ORAN];

const plan = (customerText: string, branches: Branch[], pageTexts: string[] = [], modelAsked = false, wilayaHints?: string[]) =>
  planLocation({ branches, customerText, pageTexts, modelAsked, wilayaHints });

describe("the question", () => {
  it.each([
    "وين راكم؟",
    "السلام خويا وين المحل تاعكم",
    "فين راكم",
    "العنوان؟",
    "عطيني العنوان",
    "كيفاش نوصل ليكم",
    "win rakom khoya",
    "Vous êtes où ?",
    "vous êtes situés où",
    "Où se trouve votre magasin ?",
    "c'est où exactement",
    "votre adresse svp",
    "Where are you located?",
    "what's your address",
    "send me the location?",
  ])("reads «%s» as asking where the shop is", (text) => {
    expect(isLocationQuestion(text)).toBe(true);
  });

  it.each(["العنوان: حي 500 مسكن، سطيف", "شحال الباركي؟", "انا من وهران", "nheb nchri 3 rouleaux", "C'est combien ?", "How much is it?", "rouge ou bleu ?"])(
    "«%s» is not the question",
    (text) => {
      expect(isLocationQuestion(text)).toBe(false);
    }
  );

  it("finds the wilaya in a sentence, never in a bare quantity", () => {
    expect(findWilaya("انا من سطيف")).toBe(19);
    expect(findWilaya("rani f wahran")).toBe(31);
    expect(findWilaya("16")).toBe(16);
    expect(findWilaya("nheb 3 rouleaux")).toBeNull();
    expect(findWilaya("مارانيش عارف")).toBeNull();
  });
});

describe("one branch", () => {
  it("its address, then the Maps link, then the video, then a friendly line: each its own message", () => {
    expect(plan("وين راكم؟", [EULMA])).toEqual({
      kind: "branch",
      branchId: "eulma",
      lines: [
        "📍 العنوان: حي الهواري بومدين، العلمة، سطيف",
        `🗺️ الموقع في Google Maps:\n${MAPS}`,
        `🎥 فيديو كيفاش توصل للمحل:\n${VIDEO}`,
        "مرحبا بيك في أي وقت 🙏 تحتاج حاجة أخرى؟",
      ],
    });
  });

  it("in the customer's language, and without the links it does not have", () => {
    expect(plan("Vous êtes où ?", [EULMA])?.lines[0]).toBe("📍 Adresse : حي الهواري بومدين، العلمة، سطيف");
    expect(plan("Where are you?", [EULMA])?.lines.at(-1)).toBe("You're welcome anytime 🙏 Anything else you need?");
    expect(plan("وين راكم", [{ ...EULMA, mapsUrl: null, videoUrl: null }])?.lines).toHaveLength(2);
  });
});

describe("several branches: the nearest one only", () => {
  it("asks the wilaya first", () => {
    expect(plan("وين راكم؟", SEVERAL)).toEqual({ kind: "ask", lines: ["عندنا أكثر من محل 😊 من أي ولاية راك، باش نبعثلك عنوان أقرب واحد ليك؟"] });
  });

  it("the answer to its question: the branch of that wilaya, with its name", () => {
    const asked = plan("وين راكم؟", SEVERAL)!.lines;
    const sent = plan("انا من وهران", SEVERAL, asked);
    expect(sent).toMatchObject({ kind: "branch", branchId: "oran" });
    expect(sent!.lines[0]).toBe("📍 وهران: حي المحل، وهران");
  });

  it("no branch in that wilaya: the closest one", () => {
    expect(nearestBranch(SEVERAL, 34).id).toBe("eulma"); // Bordj Bou Arreridj
    expect(nearestBranch(SEVERAL, 13).id).toBe("oran"); // Tlemcen
    expect(nearestBranch(SEVERAL, 35).id).toBe("alger"); // Boumerdès
    expect(plan("rani f bordj bou arreridj", SEVERAL, plan("win rakom", SEVERAL)!.lines)).toMatchObject({ branchId: "eulma" });
  });

  it("a branch's own coordinates count before its wilaya's capital", () => {
    // In wilaya 19 on paper, but placed near Oran: Tlemcen goes to it.
    const placed = [ALGER, { ...EULMA, latitude: 35.6, longitude: -0.7 }];
    expect(nearestBranch(placed, 13).id).toBe("eulma");
  });

  it("the town or wilaya in the question itself, or known from the order: no question asked", () => {
    expect(plan("rani f setif, win rakom?", SEVERAL)).toMatchObject({ branchId: "eulma" });
    expect(plan("انا من العلمة، وين المحل؟", SEVERAL)).toMatchObject({ branchId: "eulma" });
    expect(plan("وين المحل تاعكم في وهران", SEVERAL)).toMatchObject({ branchId: "oran" });
    expect(plan("وين راكم؟", SEVERAL, [], false, ["16 - Alger"])).toMatchObject({ branchId: "alger" });
  });

  it("not understood: asked once more, then every branch in short", () => {
    const first = plan("وين راكم؟", SEVERAL)!.lines;
    const again = plan("مارانيش عارف", SEVERAL, first);
    expect(again).toEqual({ kind: "ask", lines: ["سمحلي ما فهمتش الولاية 🙏 قولي غير اسمها ولا رقمها، مثلا: سطيف ولا 19."] });
    const list = plan("بلاد بعيدة", SEVERAL, [...first, ...again!.lines]);
    expect(list?.kind).toBe("list");
    expect(list?.lines).toEqual([
      "هادو المحلات تاعنا:",
      `📍 العلمة: حي الهواري بومدين، العلمة، سطيف\n${MAPS}`,
      `📍 الجزائر: حي المحل، الجزائر\n${MAPS}&alger`,
      `📍 وهران: حي المحل، وهران\n${MAPS}&oran`,
      "مرحبا بيك في أي وقت 🙏 تحتاج حاجة أخرى؟",
    ]);
  });

  it("a message after its question that is about something else, with no wilaya: still asked again, not a person", () => {
    expect(plan("شحال الباركي؟", SEVERAL, plan("وين راكم؟", SEVERAL)!.lines)?.kind).toBe("ask");
  });
});

describe("when it says nothing", () => {
  it("no branch: the bot as before", () => {
    expect(plan("وين راكم؟", [])).toBeNull();
    expect(plan("وين راكم؟", [], [], true)).toBeNull();
  });

  it("nothing asked", () => {
    expect(plan("شحال الباركي؟", [EULMA])).toBeNull();
  });

  it("sent already: not again on the model's own idea, again when the customer asks again", () => {
    const sent = plan("وين راكم؟", [EULMA])!.lines;
    expect(plan("واش عندكم توصيل؟", [EULMA], ["سلام", ...sent], true)).toBeNull();
    expect(plan("عاودلي العنوان؟", [EULMA], sent)?.lines).toEqual(sent);
    expect(plan("وين راكم؟", [EULMA], sent)?.lines).toEqual(sent);
  });

  it("the model asked, nothing sent yet: sent", () => {
    expect(plan("نحب نجي نشوف بعيني", [EULMA], [], true)?.kind).toBe("branch");
  });
});

describe("around the model's answer: never a person", () => {
  it("a handoff for not knowing, or anything unclear, is answered by the address; a complaint is not", () => {
    expect(locationAnswers({ kind: "reply" })).toBe(true);
    expect(locationAnswers({ kind: "handoff", category: "NOT_IN_KB" })).toBe(true);
    expect(locationAnswers({ kind: "handoff", category: "OTHER" })).toBe(true);
    expect(locationAnswers({ kind: "handoff", category: "COMPLAINT" })).toBe(false);
  });

  it("the model's own words first when it asked and answered the rest; never its short word", () => {
    const branchPlan = plan("وين راكم؟", [EULMA])!;
    expect(withLocation("الباركي بـ 4000 دج.", branchPlan, true)).toEqual(["الباركي بـ 4000 دج.", ...branchPlan.lines]);
    expect(withLocation(PICTURE_WORD.ar, branchPlan, true)).toEqual(branchPlan.lines);
    expect(withLocation("ما عنديش العنوان، نسقسي.", branchPlan, false)).toEqual(branchPlan.lines);
  });

  it("send_location is the code's: out of the pictures' actions", () => {
    const actions = [{ type: "send_location", product: "", colours: [] }, { type: "send_colours", product: "ND-13", colours: [] }];
    expect(asksLocation(actions)).toBe(true);
    expect(pictureActions(actions)).toEqual([actions[1]]);
    expect(asksLocation([actions[1]])).toBe(false);
  });

  it("the model is told to ask for it and never to write an address or hand off", () => {
    expect(actionsPromptSection()).toContain("send_location");
    expect(actionsPromptSection()).toMatch(/never write an address[^]*never hand off/i);
  });
});

describe("the branches in the knowledge base", () => {
  const entry = (extra: object) => ({
    id: "b1",
    kind: "BRANCH" as const,
    title: "العلمة",
    content: "حي الهواري بومدين",
    isActive: true,
    wilaya: 19,
    city: "العلمة",
    mapsUrl: MAPS,
    videoUrl: VIDEO,
    latitude: null,
    longitude: null,
    ...extra,
  });

  it("only the active ones with an address", () => {
    expect(branchesOf([entry({}), entry({ id: "b2", isActive: false }), entry({ id: "b3", content: " " }), entry({ id: "b4", kind: "INFO" })]).map((b) => b.id)).toEqual(["b1"]);
  });

  it("the prompt names them without the address or the links: the code sends those", () => {
    const text = formatKnowledgeBase([
      { kind: "BRANCH", title: "العلمة", content: "حي الهواري بومدين", price: null, isActive: true, wilaya: 19, city: "العلمة" },
    ]);
    expect(text).toContain("send_location");
    expect(text).toContain("العلمة");
    expect(text).not.toContain("حي الهواري بومدين");
    expect(text).not.toContain("https://");
  });
});
