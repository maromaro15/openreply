import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  context: null as null | {
    userId: string;
    workspaceId: string;
    role: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
    workspace: { id: string; name: string };
  },
}));
const db = vi.hoisted(() => ({
  botSettings: { findUnique: vi.fn(), upsert: vi.fn() },
  knowledgeEntry: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  facebookPage: { findMany: vi.fn() },
  facebookCampaign: { findFirst: vi.fn() },
  product: { findMany: vi.fn() },
  productAttribute: { findMany: vi.fn() },
  // The owner's saved answers (change 4): none, unless a test says so.
  savedAnswer: { findMany: vi.fn() },
}));
const ai = vi.hoisted(() => ({ generateJson: vi.fn() }));

vi.mock("@/lib/workspace-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/workspace-access")>()),
  getCurrentWorkspaceContext: async () => state.context,
}));
vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/ai/gemini", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ai/gemini")>()),
  ...ai,
}));
vi.mock("@/lib/auth", () => ({ getCurrentUserId: async () => state.context?.userId ?? null }));
// No Redis here: the limit itself is pinned in security-fixes.test.ts.
vi.mock("@/lib/limits/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/limits/rate-limit")>()),
  takeWorkspaceQuota: async () => ({ allowed: true, retryAfter: 0 }),
}));

import { GET as getSettings, PUT as putSettings } from "../../app/api/bot/settings/route";
import { GET as listEntries, POST as addEntry } from "../../app/api/bot/knowledge/route";
import { DELETE as deleteEntry, PATCH as patchEntry } from "../../app/api/bot/knowledge/[id]/route";
import { POST as tryBot } from "../../app/api/bot/test/route";
import { GeminiError } from "../../lib/ai/gemini";
import { SYSTEM_REASONS } from "../../lib/bot/classify";

const BASE = "http://localhost:3000/api/bot";
const params = (id: string) => ({ params: Promise.resolve({ id }) });

function request(url: string, method = "GET", body?: unknown, origin = "http://localhost:3000") {
  return new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json", Origin: origin },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function as(role: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER") {
  state.context = { userId: "u", workspaceId: "ws_a", role, workspace: { id: "ws_a", name: "Maison Lina" } };
}

const ENTRY = { kind: "DELIVERY", title: "Alger", content: "24 h", price: "400 DA", isActive: true };

beforeEach(() => {
  vi.clearAllMocks();
  as("ADMIN");
  db.botSettings.findUnique.mockResolvedValue(null);
  // The row as the database returns it, with phase 11's defaults.
  db.botSettings.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
    personaName: null,
    personaStyle: null,
    dialect: null,
    goal: "SELL",
    goalNotes: null,
    playbook: null,
    orderFields: ["WILAYA", "COLOUR", "QUANTITY", "NAME", "PHONE"],
    ...create,
  }));
  db.knowledgeEntry.findMany.mockResolvedValue([
    { id: "k2", ...ENTRY, kind: "FAQ", title: "Paiement ?", content: "À la livraison", price: null, sortOrder: 0, createdAt: new Date() },
    // A simple product from before the catalog: no longer written, still read until it is turned into a card.
    { id: "k1", kind: "PRODUCT", title: "Robe Kabyle", content: "S à XL", price: "4500 DA", isActive: true, sortOrder: 0, createdAt: new Date() },
  ]);
  db.knowledgeEntry.count.mockResolvedValue(2);
  db.knowledgeEntry.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "k3", ...data }));
  db.knowledgeEntry.updateMany.mockResolvedValue({ count: 1 });
  db.knowledgeEntry.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "k_b" ? null : { id: where.id, ...ENTRY, kind: "FAQ", wilaya: null, city: null, latitude: null, longitude: null }
  );
  db.knowledgeEntry.deleteMany.mockResolvedValue({ count: 1 });
  db.facebookPage.findMany.mockResolvedValue([{ id: "fp_1", name: "Lina Outlet", status: "ACTIVE", botEnabled: true }]);
  db.product.findMany.mockResolvedValue([]);
  db.productAttribute.findMany.mockResolvedValue([]);
  db.savedAnswer.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/api/bot/settings", () => {
  it("starts off, with «نرجعولك», and says whether the AI is configured, to every member", async () => {
    as("MEMBER");
    vi.stubEnv("GOOGLE_API_KEY", "");
    const body = await (await getSettings(request(`${BASE}/settings`))).json();
    expect(body.data).toMatchObject({
      role: "MEMBER",
      settings: { enabled: false, businessName: null, instructions: null, handoffMessage: "نرجعولك" },
      ai: { configured: false, model: "gemini-3.8-flash" },
      pages: [{ id: "fp_1", name: "Lina Outlet", botEnabled: true }],
    });
    expect(db.facebookPage.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws_a", status: { not: "DISCONNECTED" } });
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    expect((await (await getSettings(request(`${BASE}/settings`))).json()).data.ai.configured).toBe(true);
    expect(JSON.stringify(await (await getSettings(request(`${BASE}/settings`))).json())).not.toContain("AIza");
  });

  it("saves for this brand only, never for the read-only client", async () => {
    const response = await putSettings(
      request(`${BASE}/settings`, "PUT", {
        enabled: true,
        businessName: "Maison Lina",
        instructions: "بالدارجة",
        handoffMessage: "نرجعولك خويا",
        resumeAfterMinutes: 45,
      })
    );
    expect(response.status).toBe(200);
    // Left out: the defaults (the busy message, 3 messages in a row, asking the owner off).
    const saved = {
      enabled: true,
      businessName: "Maison Lina",
      instructions: "بالدارجة",
      handoffMessage: "نرجعولك خويا",
      busyMessage: "الفريق مشغول ضرك، نتصلو بيك من بعد",
      resumeAfterMinutes: 45,
      resumeAfterMessages: 3,
      askOwnerEnabled: false,
      askOwnerMessage: "نتأكد لك من عند المسؤول ونرد عليك هنا. وإذا عندك سؤال آخر راني معاك.",
    };
    expect(db.botSettings.upsert).toHaveBeenCalledWith({
      where: { workspaceId: "ws_a" },
      create: { workspaceId: "ws_a", ...saved },
      update: saved,
    });

    as("VIEWER");
    expect((await putSettings(request(`${BASE}/settings`, "PUT", { enabled: true, handoffMessage: "x" }))).status).toBe(403);
  });

  it("refuses an empty handoff message, a cross-site request and an anonymous one", async () => {
    expect((await putSettings(request(`${BASE}/settings`, "PUT", { enabled: true, handoffMessage: "  " }))).status).toBe(400);
    expect(
      (await putSettings(request(`${BASE}/settings`, "PUT", { enabled: true, handoffMessage: "x" }, "https://evil.example"))).status
    ).toBe(403);
    state.context = null;
    expect((await getSettings(request(`${BASE}/settings`))).status).toBe(401);
    expect(db.botSettings.upsert).not.toHaveBeenCalled();
  });
});

describe("/api/bot/knowledge", () => {
  it("lists the brand's entries by kind, with the size the bot reads", async () => {
    as("MEMBER");
    const body = await (await listEntries(request(`${BASE}/knowledge`))).json();
    expect(db.knowledgeEntry.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws_a" });
    expect(body.data.entries.map((entry: { kind: string }) => entry.kind)).toEqual(["PRODUCT", "FAQ"]);
    expect(body.data.size).toEqual({ chars: expect.any(Number), warnAt: 60_000 });
  });

  it("adds an entry to the active brand", async () => {
    const response = await addEntry(request(`${BASE}/knowledge`, "POST", { ...ENTRY, price: " 400 DA " }));
    expect(response.status).toBe(201);
    expect(db.knowledgeEntry.create).toHaveBeenCalledWith({
      data: { workspaceId: "ws_a", ...ENTRY },
    });
  });

  it.each([
    [{ ...ENTRY, title: "  " }],
    [{ ...ENTRY, kind: "PROMO" }],
    // A product is a card of the catalog: the knowledge base's old kind is no longer written.
    [{ ...ENTRY, kind: "PRODUCT" }],
    [{ ...ENTRY, content: "x".repeat(4001) }],
  ])("validates the entry (%#)", async (body) => {
    expect((await addEntry(request(`${BASE}/knowledge`, "POST", body))).status).toBe(400);
    expect(db.knowledgeEntry.create).not.toHaveBeenCalled();
  });

  it("caps the size of a knowledge base", async () => {
    db.knowledgeEntry.count.mockResolvedValue(500);
    expect((await addEntry(request(`${BASE}/knowledge`, "POST", ENTRY))).status).toBe(400);
  });

  it("changes only the fields sent", async () => {
    await patchEntry(request(`${BASE}/knowledge/k1`, "PATCH", { isActive: false }), params("k1"));
    expect(db.knowledgeEntry.updateMany).toHaveBeenCalledWith({ where: { id: "k1", workspaceId: "ws_a" }, data: { isActive: false } });
    await patchEntry(request(`${BASE}/knowledge/k1`, "PATCH", { price: "" }), params("k1"));
    expect(db.knowledgeEntry.updateMany).toHaveBeenLastCalledWith({ where: { id: "k1", workspaceId: "ws_a" }, data: { price: null } });
    expect((await patchEntry(request(`${BASE}/knowledge/k1`, "PATCH", {}), params("k1"))).status).toBe(400);
  });

  it("never reaches another brand's entry", async () => {
    db.knowledgeEntry.updateMany.mockResolvedValue({ count: 0 });
    db.knowledgeEntry.deleteMany.mockResolvedValue({ count: 0 });
    expect((await patchEntry(request(`${BASE}/knowledge/k_b`, "PATCH", { title: "x" }), params("k_b"))).status).toBe(404);
    expect((await deleteEntry(request(`${BASE}/knowledge/k_b`, "DELETE"), params("k_b"))).status).toBe(404);
    expect(db.knowledgeEntry.deleteMany).toHaveBeenCalledWith({ where: { id: "k_b", workspaceId: "ws_a" } });
  });

  describe("a branch (where customers come)", () => {
    const BRANCH = {
      kind: "BRANCH",
      title: "",
      content: "حي الهواري بومدين، العلمة، سطيف",
      price: null,
      isActive: true,
      wilaya: 19,
      city: "العلمة",
      mapsUrl: "https://maps.app.goo.gl/kr7kefx3u5gFKMwf8?g_st=iw",
      videoUrl: "",
      latitude: null,
      longitude: null,
    };

    it("is added with its wilaya, town and links; without a name, its town names it", async () => {
      as("MEMBER");
      expect((await addEntry(request(`${BASE}/knowledge`, "POST", BRANCH))).status).toBe(201);
      expect(db.knowledgeEntry.create).toHaveBeenCalledWith({
        data: { workspaceId: "ws_a", ...BRANCH, title: "العلمة", videoUrl: null },
      });
    });

    it.each([
      [{ content: " " }],
      [{ wilaya: null }],
      [{ wilaya: 59 }],
      [{ mapsUrl: "http://maps.example/x" }],
      [{ videoUrl: "javascript:alert(1)" }],
      [{ latitude: 36.1 }],
    ])("needs its address and wilaya, safe links and both coordinates (%#)", async (change) => {
      expect((await addEntry(request(`${BASE}/knowledge`, "POST", { ...BRANCH, ...change }))).status).toBe(400);
      expect(db.knowledgeEntry.create).not.toHaveBeenCalled();
    });

    it("is changed whole: a name taken away gives back its town's; its wilaya cannot be taken away", async () => {
      db.knowledgeEntry.findFirst.mockResolvedValue({ id: "k9", ...BRANCH, title: "المحل الكبير" });
      await patchEntry(request(`${BASE}/knowledge/k9`, "PATCH", { title: "", mapsUrl: "" }), params("k9"));
      expect(db.knowledgeEntry.updateMany).toHaveBeenCalledWith({ where: { id: "k9", workspaceId: "ws_a" }, data: { title: "العلمة", mapsUrl: null } });
      expect((await patchEntry(request(`${BASE}/knowledge/k9`, "PATCH", { wilaya: null }), params("k9"))).status).toBe(400);
      expect((await patchEntry(request(`${BASE}/knowledge/k9`, "PATCH", { content: "" }), params("k9"))).status).toBe(400);
    });

    it("another kind never takes a branch's fields, nor loses its title", async () => {
      await patchEntry(request(`${BASE}/knowledge/k2`, "PATCH", { wilaya: 19, mapsUrl: "https://x.example" }), params("k2"));
      expect((await patchEntry(request(`${BASE}/knowledge/k2`, "PATCH", { title: "" }), params("k2"))).status).toBe(400);
      expect(db.knowledgeEntry.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ wilaya: 19 }) }));
    });

    it("the list carries the 58 wilayas for its form", async () => {
      const body = await (await listEntries(request(`${BASE}/knowledge`))).json();
      expect(body.data.wilayas).toHaveLength(58);
      expect(body.data.wilayas[18]).toEqual({ number: 19, arabic: "سطيف" });
    });
  });

  it("is read-only for the client", async () => {
    as("VIEWER");
    expect((await addEntry(request(`${BASE}/knowledge`, "POST", ENTRY))).status).toBe(403);
    expect((await patchEntry(request(`${BASE}/knowledge/k1`, "PATCH", { title: "x" }), params("k1"))).status).toBe(403);
    expect((await deleteEntry(request(`${BASE}/knowledge/k1`, "DELETE"), params("k1"))).status).toBe(403);
  });
});

describe("/api/bot/test", () => {
  const ask = (body: unknown) => tryBot(request(`${BASE}/test`, "POST", body));

  it("answers from the saved knowledge base, without sending or storing anything", async () => {
    as("MEMBER");
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    ai.generateJson.mockResolvedValue({
      data: { handoff: false, category: "NONE", reason: "", reply: "السعر 4500 DA" },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const body = await (await ask({ message: "شحال الروبة؟", history: [{ from: "customer", text: "salam" }] })).json();
    expect(body.data).toEqual({
      decision: { kind: "reply", text: "السعر 4500 DA" },
      handoffMessage: "نرجعولك",
      error: null,
      // The model said nothing of the customer's state or order here.
      customerState: null,
      order: null,
      orderLines: [],
      orderReady: null,
      pictures: null,
      attempts: 1,
      // No size was read: the calculator had nothing to say.
      measured: null,
      voiceExamples: 0,
      // No branch was asked about.
      more: null,
      deliveryOwner: null,
    });
    const prompt = ai.generateJson.mock.calls[0][0];
    expect(prompt.systemInstruction).toContain("Robe Kabyle | Price: 4500 DA");
    expect(prompt.contents[0].parts[0].text).toContain("Customer: salam\nCustomer: شحال الروبة؟");
    expect(db.botSettings.upsert).not.toHaveBeenCalled();
    expect(db.knowledgeEntry.create).not.toHaveBeenCalled();
  });

  it("«where are you?»: the branch's address, map and video, never a person, even when the model would hand off", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    db.knowledgeEntry.findMany.mockResolvedValue([
      {
        id: "b1", kind: "BRANCH", title: "العلمة", content: "حي الهواري بومدين، العلمة، سطيف", price: null, isActive: true,
        wilaya: 19, city: "العلمة", mapsUrl: "https://maps.app.goo.gl/x", videoUrl: "https://www.facebook.com/share/r/y/",
        latitude: null, longitude: null, sortOrder: 0, createdAt: new Date(),
      },
    ]);
    ai.generateJson.mockResolvedValue({
      data: { handoff: true, category: "NOT_IN_KB", reason: "no address", reply: "" },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const body = await (await ask({ message: "وين راكم؟" })).json();
    expect(body.data.decision).toEqual({ kind: "reply", text: "📍 العنوان: حي الهواري بومدين، العلمة، سطيف" });
    expect(body.data.more).toEqual([
      "🗺️ الموقع في Google Maps:\nhttps://maps.app.goo.gl/x",
      "🎥 فيديو كيفاش توصل للمحل:\nhttps://www.facebook.com/share/r/y/",
      "مرحبا بيك في أي وقت 🙏 تحتاج حاجة أخرى؟",
    ]);
    expect(body.data.pictures).toBeNull();

    // Sent already in this conversation: the model's next answer is left alone.
    ai.generateJson.mockResolvedValue({
      data: { handoff: false, category: "NONE", reason: "", reply: "مرحبا", actions: [{ type: "send_location", product: "", colours: [] }] },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const history = [{ from: "customer", text: "وين راكم؟" }, { from: "page", text: body.data.decision.text }, ...body.data.more.map((text: string) => ({ from: "page", text }))];
    const next = await (await ask({ message: "مليح، يعطيك الصحة", history })).json();
    expect(next.data.more).toBeNull();
  });

  it("shows the handoff the bot would make, with the guard's reason", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    ai.generateJson.mockResolvedValue({
      data: { handoff: false, category: "NONE", reason: "", reply: "السعر 3900 DA" },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const body = await (await ask({ message: "شحال؟" })).json();
    expect(body.data.decision).toMatchObject({ kind: "handoff", category: "NOT_IN_KB", source: "guard" });
  });

  it("hands everything to a person when the AI is not configured or fails", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "");
    expect((await (await ask({ message: "salam" })).json()).data).toMatchObject({
      decision: { kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.aiMissing },
      error: "missing_key",
    });
    expect(ai.generateJson).not.toHaveBeenCalled();

    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    ai.generateJson.mockRejectedValue(new GeminiError("Quota exceeded", "rate_limited", 429));
    expect((await (await ask({ message: "salam" })).json()).data).toMatchObject({
      decision: { kind: "handoff", category: "OTHER", reason: SYSTEM_REASONS.aiUnavailable },
      error: "rate_limited: Quota exceeded",
    });
  });

  it("shows the pictures it would send, and says when Messenger could not fetch them", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
    db.product.findMany.mockResolvedValue([
      {
        id: "prod_wp", name: "Papier peint 3D", code: "WP-12", price: "1200 DA", available: true, landingUrl: null,
        description: null, howToUse: null, attributes: {}, strengths: [], comparisons: null, suitableFor: null,
        objections: [], related: [], mainImage: null,
        variants: [{ code: "12-04", name: "Gris", available: true, image: { publicId: "G".repeat(32) } }],
      },
    ]);
    ai.generateJson.mockResolvedValue({
      data: {
        customer_state: "INTERESTED", handoff: false, category: "NONE", reason: "", order: {}, reply: "هاهم الألوان",
        actions: [{ type: "send_colours", product: "WP-12", colours: [] }],
      },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const { data } = await (await ask({ message: "وريني الألوان" })).json();
    expect(data.pictures).toMatchObject({
      onMessenger: false,
      button: "نحب هذا",
      sets: [{ type: "colours", cards: [{ title: "12-04 Gris", imagePath: `/api/public/media/${"G".repeat(32)}` }] }],
      // Then which one, as on Messenger after the colours.
      question: "واش من لون عجبك؟ اضغط «نحب هذا» تحت الصورة تاعو، ولا قولي الكود.",
    });

    // That question once: the model's own «which colour?» goes (production, 2026-12-03).
    ai.generateJson.mockResolvedValue({
      data: {
        customer_state: "INTERESTED", handoff: false, category: "NONE", reason: "", order: {}, reply: "كاين الرمادي. واشنهي لا كولور اللي حبيت؟",
        actions: [{ type: "send_colours", product: "WP-12", colours: [] }],
      },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    expect((await (await ask({ message: "وريني الألوان" })).json()).data.decision.text).toBe("كاين الرمادي.");

    // Nothing to show with a handoff, even when the model asked for pictures.
    ai.generateJson.mockResolvedValue({
      data: { handoff: true, category: "COMPLAINT", reason: "colis cassé", reply: "", actions: [{ type: "send_colours", product: "WP-12", colours: [] }] },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    expect((await (await ask({ message: "الكولي وصل مكسور" })).json()).data.pictures).toBeNull();
  });

  it("a campaign's post with two models: which one first, with their pictures, sizes and prices", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "AIza-x");
    const model = (id: string, name: string, widthValue: string, publicId: string) => ({
      id, name, code: null, price: "1050", available: true, landingUrl: null, description: null, howToUse: null,
      attributes: {}, strengths: [], comparisons: null, suitableFor: null, objections: [], related: [], variants: [],
      priceUnit: "sqm", lengthValue: "25", lengthUnit: "m", widthValue, widthUnit: "m", sellBy: "roll", qtyPerUnit: null, look: [],
      mainImage: { publicId },
    });
    db.product.findMany.mockResolvedValue([model("m2", "Moquette 2 m", "2", "A".repeat(32)), model("m4", "Moquette 4 m", "4", "B".repeat(32))]);
    db.facebookCampaign.findFirst.mockResolvedValue({
      id: "camp_1", name: "Moquette", botContext: null, landingUrl: "https://shop.example/moquette", addUtm: false, productId: "m2",
      products: [{ productId: "m2" }, { productId: "m4" }],
    });
    ai.generateJson.mockResolvedValue({
      data: { handoff: false, category: "NONE", reason: "", reply: "", choose_model: true },
      result: { text: "", finishReason: "STOP", usage: null },
    });
    const { data } = await (await ask({ message: "شحال السعر؟", campaignId: "camp_1" })).json();
    expect(db.facebookCampaign.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "camp_1", workspaceId: "ws_a" } }));
    expect(data.decision).toEqual({
      kind: "reply",
      text: "عندنا زوج موديلات في هذا المنشور: Moquette 2 m (25 متر × 2 متر، 1050 دج للمتر المربع)، وMoquette 4 m (25 متر × 4 متر، 1050 دج للمتر المربع). أنهي تحب؟",
    });
    // Models to choose from: the choice is the question, none after.
    expect(data.pictures.question).toBeNull();
    expect(data.pictures.sets).toEqual([
      {
        type: "compare",
        cards: [
          { title: "Moquette 2 m", subtitle: "25 متر × 2 متر، 1050 دج للمتر المربع", imagePath: `/api/public/media/${"A".repeat(32)}`, kind: null },
          { title: "Moquette 4 m", subtitle: "25 متر × 4 متر، 1050 دج للمتر المربع", imagePath: `/api/public/media/${"B".repeat(32)}`, kind: null },
        ],
        // What the browser keeps for the next message, as Messenger stores it.
        history: ["[sent pictures: Moquette 2 m · Moquette 4 m]"],
      },
    ]);
    expect(ai.generateJson.mock.calls[0][0].systemInstruction).toContain("## THE POST'S MODELS");
  });

  it("validates the question", async () => {
    expect((await ask({ message: "" })).status).toBe(400);
    expect((await ask({ message: "x".repeat(1001) })).status).toBe(400);
    expect((await ask({ message: "ok", history: Array(41).fill({ from: "customer", text: "x" }) })).status).toBe(400);
  });
});
