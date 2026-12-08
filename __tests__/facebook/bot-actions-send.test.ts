import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Sending the bot's pictures and comparisons (PLAN.md 6.14). */
const db = vi.hoisted(() => ({
  product: { findMany: vi.fn(), findFirst: vi.fn() },
  productAttribute: { findMany: vi.fn() },
  facebookMessage: { create: vi.fn(), updateMany: vi.fn() },
}));
const send = vi.hoisted(() => ({ sendTemplateMessage: vi.fn(), sendMessage: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/facebook/graph", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/graph")>()),
  sendMessage: send.sendMessage,
}));
vi.mock("@/lib/facebook/pages", () => ({ pageToken: () => "PAGE_TOKEN" }));
vi.mock("@/lib/facebook/templates-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/facebook/templates-send")>()),
  sendTemplateMessage: send.sendTemplateMessage,
}));

import { FacebookApiError } from "../../lib/facebook/graph";
import { decodePostbackPayload } from "../../lib/facebook/postbacks";
import { colourQuestion, loadActionProducts, sendBotActions, sendProductPicture, sentPictures } from "../../lib/facebook/bot-actions-send";

const conversation = {
  id: "conv_1", workspaceId: "ws_a", psid: "psid_1",
  page: { id: "fp_1", pageId: "1001", accessToken: "enc" },
} as never;
const PRODUCT = {
  id: "prod_wp", name: "Papier peint 3D", code: "WP-12", price: "1200 DA", available: true, landingUrl: "https://shop.example/wp",
  attributes: { thickness: 3 }, mainImage: { publicId: "M".repeat(32) },
  variants: [
    { code: "12-04", name: "Gris", available: true, image: { publicId: "G".repeat(32) } },
    { code: "12-01", name: "Blanc", available: true, image: { publicId: "B".repeat(32) } },
  ],
  media: [] as unknown[],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://app.lina.dz/");
  db.productAttribute.findMany.mockResolvedValue([{ key: "thickness", label: "السمك", type: "NUMBER", options: [], unit: "mm" }]);
  db.product.findMany.mockResolvedValue([PRODUCT]);
  db.facebookMessage.create.mockImplementation(async () => ({ id: `row_${db.facebookMessage.create.mock.calls.length}` }));
  db.facebookMessage.updateMany.mockResolvedValue({ count: 1 });
  send.sendTemplateMessage.mockResolvedValue({ messageId: "m_t1" });
  send.sendMessage.mockResolvedValue({ recipient_id: "psid_1", message_id: "m_txt" });
});
afterEach(() => vi.unstubAllEnvs());

describe("the bot's pictures", () => {
  it("a product without a main picture is shown by its first photo, else a colour's", async () => {
    const media = (code: string | null, kind: string, seq: number, id: string) => ({ kind, seq, variant: code ? { code } : null, image: { publicId: id.repeat(32) } });
    db.product.findMany.mockResolvedValue([
      { ...PRODUCT, id: "a", mainImage: null, media: [media("12-04", "PHOTO", 1, "G"), media(null, "INSTALLED", 1, "J"), media(null, "PHOTO", 1, "P")] },
      { ...PRODUCT, id: "b", mainImage: null, media: [] },
    ]);
    const [withPhoto, withColour] = await loadActionProducts("ws_a");
    expect(withPhoto.imagePath).toBe(`/api/public/media/${"P".repeat(32)}`);
    expect(withColour.imagePath).toBe(`/api/public/media/${"G".repeat(32)}`);
  });

  it("sends the colours as cards with «نحب هذا», tracked for the inbox and the echo", async () => {
    const result = await sendBotActions(conversation, [{ type: "send_colours", product: "wp 12", colours: ["12-04", "12 01"] }]);
    expect(result).toEqual({ sent: 1, dropped: 0 });
    const [pageId, token, options] = send.sendTemplateMessage.mock.calls[0];
    expect([pageId, token, options.psid, options.metadata]).toEqual(["1001", "PAGE_TOKEN", "psid_1", "openreply:row_1"]);
    const elements = options.message.attachment.payload.elements;
    expect(elements.map((element: { title: string }) => element.title)).toEqual(["12-04 Gris", "12-01 Blanc"]);
    expect(elements[0].image_url).toBe(`https://app.lina.dz/api/public/media/${"G".repeat(32)}`);
    expect(decodePostbackPayload(elements[0].buttons[0].payload)).toEqual({ kind: "like", productId: "prod_wp", variantCode: "12-04" });
    expect(elements[0].buttons[0].title).toBe("نحب هذا");
    // Stored for the inbox and the echo, answering no message: the reply alone counts towards the hourly cap.
    const row = db.facebookMessage.create.mock.calls[0][0].data;
    expect(row).toMatchObject({ author: "BOT", text: "Papier peint 3D: 12-04 Gris · 12-01 Blanc", attachmentType: "template", sendStatus: "PENDING" });
    expect(row.replyToMid).toBeUndefined();
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith({ where: { id: "row_1", mid: null }, data: { mid: "m_t1" } });
    expect(db.product.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws_a", status: "ACTIVE" });
    // Then which one, after the pictures, stored too.
    expect(send.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["واش من لون عجبك؟ اضغط «نحب هذا» تحت الصورة تاعو، ولا قولي الكود."]);
    expect(send.sendTemplateMessage.mock.invocationCallOrder[0]).toBeLessThan(send.sendMessage.mock.invocationCallOrder[0]);
    expect(db.facebookMessage.create.mock.calls[1][0].data).toMatchObject({ author: "BOT", text: colourQuestion(false), attachmentType: null });
  });

  it("one colour's photos at full size, one by one, in the shop's words, never one the conversation sent", async () => {
    const media = (code: string, kind: string, seq: number, id: string) => ({ kind, seq, variant: { code }, image: { publicId: id.repeat(32) } });
    db.product.findMany.mockResolvedValue([
      { ...PRODUCT, media: [media("12-04", "PHOTO", 1, "G"), media("12-04", "PHOTO", 2, "H"), media("12-04", "PHOTO", 3, "I"), media("12-04", "INSTALLED", 1, "J")] },
    ]);
    // The grey card went out with the colours: its photo 01 is not sent again.
    const already = sentPictures(
      [{ direction: "OUTBOUND", attachmentType: "template", text: "Papier peint 3D: 12-04 Gris · 12-01 Blanc", sendStatus: "SENT" }],
      await loadActionProducts("ws_a")
    );
    const result = await sendBotActions(conversation, [{ type: "send_photos", product: "WP-12", colours: ["12-04"] }], [], false, already);
    expect(result).toEqual({ sent: 3, dropped: 0 });
    expect(db.product.findMany.mock.calls[0][0].select.media).toMatchObject({ where: { kind: { in: ["PHOTO", "INSTALLED"] }, imageId: { not: null } } });
    const rows = db.facebookMessage.create.mock.calls.map((call) => [call[0].data.text, call[0].data.attachmentType, call[0].data.attachmentUrl]);
    expect(rows).toEqual([
      ["هاو 12-04 Gris من قريب، هكا يبان من كل زاوية 👇", null, null],
      ["Papier peint 3D: 12-04 Gris — صورة 2", "image", `https://app.lina.dz/api/public/media/${"H".repeat(32)}`],
      ["Papier peint 3D: 12-04 Gris — صورة 3", "image", `https://app.lina.dz/api/public/media/${"I".repeat(32)}`],
      ["وهكا يبان مركّب عند واحد من الزبائن 👇", null, null],
      ["Papier peint 3D: 12-04 Gris — مركّب 1", "image", `https://app.lina.dz/api/public/media/${"J".repeat(32)}`],
      ["عجبك 12-04 Gris؟", null, null],
    ]);
    // Each photo is a plain picture, not a card: the customer sees it whole.
    expect(send.sendTemplateMessage.mock.calls[0][2].message).toEqual({ attachment: { type: "image", payload: { url: `https://app.lina.dz/api/public/media/${"H".repeat(32)}`, is_reusable: true } } });
    // No «which colour?» after one colour's photos.
    expect(send.sendMessage.mock.calls.map((call) => call[2].text)).not.toContain(colourQuestion(false));
  });

  it("asks which colour in French to a customer who writes in Latin letters, and never after a comparison or nothing sent", async () => {
    await sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: [] }], [], true);
    expect(send.sendMessage.mock.calls.map((call) => call[2].text)).toEqual([colourQuestion(true)]);
    expect(colourQuestion(true)).toMatch(/^Quelle couleur vous plaît \?/);

    vi.clearAllMocks();
    db.facebookMessage.create.mockResolvedValue({ id: "row_c" });
    send.sendTemplateMessage.mockResolvedValue({ messageId: "m_t" });
    db.product.findMany.mockResolvedValue([PRODUCT, { ...PRODUCT, id: "prod_2", name: "Autre", code: "AU-1" }]);
    await sendBotActions(conversation, [{ type: "compare", products: ["WP-12", "AU-1"] }]);
    expect(send.sendMessage).not.toHaveBeenCalled();

    send.sendTemplateMessage.mockRejectedValue(new FacebookApiError("token", "token_invalid"));
    await sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: [] }]);
    expect(send.sendMessage).not.toHaveBeenCalled();
  });

  it("sends nothing from an address Messenger cannot reach", async () => {
    vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
    expect(await sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: [] }])).toEqual({ sent: 0, dropped: 1 });
    expect(send.sendTemplateMessage).not.toHaveBeenCalled();
  });

  it("falls back to single pictures, each after its number, when Meta refuses the template; stops on other errors", async () => {
    send.sendTemplateMessage
      .mockRejectedValueOnce(new FacebookApiError("bad template", "invalid_request"))
      .mockResolvedValue({ messageId: "m_x" });
    const result = await sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: ["12-04", "12-01"] }]);
    expect(result.sent).toBe(2);
    const grey = `https://app.lina.dz/api/public/media/${"G".repeat(32)}`;
    expect(send.sendMessage.mock.calls.map((call) => call[2].text)).toEqual(["12-04 Gris", "12-01 Blanc", colourQuestion(false)]);
    expect(send.sendTemplateMessage.mock.calls[1][2].message).toEqual({ attachment: { type: "image", payload: { url: grey, is_reusable: true } } });
    expect(send.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(send.sendTemplateMessage.mock.invocationCallOrder[1]);
    const rows = db.facebookMessage.create.mock.calls.map((call) => call[0].data);
    expect(rows.map((row) => [row.text, row.attachmentType, row.attachmentUrl])).toEqual([
      ["Papier peint 3D: 12-04 Gris · 12-01 Blanc", "template", null],
      ["12-04 Gris", null, null],
      [null, "image", grey],
      ["12-01 Blanc", null, null],
      [null, "image", `https://app.lina.dz/api/public/media/${"B".repeat(32)}`],
      [colourQuestion(false), null, null],
    ]);

    vi.clearAllMocks();
    db.facebookMessage.create.mockResolvedValue({ id: "row_z" });
    send.sendTemplateMessage.mockRejectedValue(new FacebookApiError("token", "token_invalid"));
    expect((await sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: [] }])).sent).toBe(0);
    expect(send.sendTemplateMessage).toHaveBeenCalledTimes(1);
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "row_z", sendStatus: "PENDING" }, data: expect.objectContaining({ sendStatus: "FAILED" }) })
    );
  });

  it("never throws, even when the catalog cannot be read: the reply is already out", async () => {
    db.product.findMany.mockRejectedValue(new Error("connection lost"));
    await expect(sendBotActions(conversation, [{ type: "send_colours", product: "WP-12", colours: [] }])).resolves.toEqual({ sent: 0, dropped: 1 });
    expect(send.sendTemplateMessage).not.toHaveBeenCalled();
  });

  it("does nothing for no actions, and drops what the catalog does not have", async () => {
    expect(await sendBotActions(conversation, [])).toEqual({ sent: 0, dropped: 0 });
    expect(await sendBotActions(conversation, [{ type: "send_colours", product: "Table basse", colours: [] }])).toEqual({ sent: 0, dropped: 1 });
    expect(send.sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe("the catalogue picture sent with the bot's own question about a photo", () => {
  beforeEach(() => db.product.findFirst.mockResolvedValue({ mainImage: { publicId: "M".repeat(32) } }));

  it("sends the product's main picture, tracked for the inbox and the echo", async () => {
    await expect(sendProductPicture(conversation, "prod_wp")).resolves.toBe(true);
    expect(db.product.findFirst.mock.calls[0][0].where).toEqual({ id: "prod_wp", workspaceId: "ws_a", status: "ACTIVE" });
    const url = `https://app.lina.dz/api/public/media/${"M".repeat(32)}`;
    const [pageId, token, options] = send.sendTemplateMessage.mock.calls[0];
    expect([pageId, token, options.psid, options.metadata]).toEqual(["1001", "PAGE_TOKEN", "psid_1", "openreply:row_1"]);
    expect(options.message).toEqual({ attachment: { type: "image", payload: { url, is_reusable: true } } });
    // It answers no message: the question before it holds the claim.
    const row = db.facebookMessage.create.mock.calls[0][0].data;
    expect(row).toMatchObject({ author: "BOT", text: null, attachmentType: "image", attachmentUrl: url, sendStatus: "PENDING" });
    expect(row.replyToMid).toBeUndefined();
  });

  it("sends nothing, and never throws: no public address, no picture, a product of another brand, a refusal from Meta", async () => {
    vi.stubEnv("NEXTAUTH_URL", "http://localhost:3917");
    await expect(sendProductPicture(conversation, "prod_wp")).resolves.toBe(false);
    vi.stubEnv("NEXTAUTH_URL", "https://app.lina.dz");
    db.product.findFirst.mockResolvedValue({ mainImage: null });
    await expect(sendProductPicture(conversation, "prod_wp")).resolves.toBe(false);
    db.product.findFirst.mockResolvedValue(null);
    await expect(sendProductPicture(conversation, "prod_other")).resolves.toBe(false);
    expect(send.sendTemplateMessage).not.toHaveBeenCalled();

    db.product.findFirst.mockResolvedValue({ mainImage: { publicId: "M".repeat(32) } });
    send.sendTemplateMessage.mockRejectedValue(new FacebookApiError("(#100) bad image", "invalid_request"));
    await expect(sendProductPicture(conversation, "prod_wp")).resolves.toBe(false);
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sendStatus: "FAILED" }) }));
  });
});
