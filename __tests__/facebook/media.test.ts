/**
 * A customer's photo or voice message in the inbox (lib/facebook/media.ts):
 * the link this app holds is used while it is good, and renewed from the
 * message once Meta's time on it has passed. Only within the brand.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ facebookMessage: { findFirst: vi.fn(), updateMany: vi.fn() } }));
vi.mock("@/lib/db/client", () => ({ prisma: db }));
const graph = vi.hoisted(() => ({ getMessageAttachmentUrl: vi.fn() }));
vi.mock("@/lib/facebook/graph", () => graph);
vi.mock("@/lib/facebook/pages", () => ({ pageToken: () => "PAGE_TOKEN" }));

import { freshMediaUrl, linkExpired, mediaPath } from "../../lib/facebook/media";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const oe = (iso: string) => Math.floor(Date.parse(iso) / 1000).toString(16);
const GOOD = `https://cdn.fbsbx.com/v/a.mp4?oe=${oe("2026-12-03T00:00:00Z")}`;
const PAST = `https://cdn.fbsbx.com/v/a.mp4?oe=${oe("2026-11-30T11:00:00Z")}`;
const PAGE = { status: "ACTIVE", accessToken: "enc" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db.facebookMessage.updateMany.mockResolvedValue({ count: 1 });
});

describe("a message's photo or voice message", () => {
  it("only a photo or a voice message with a link is shown inside the conversation", () => {
    const message = { id: "msg_1", conversationId: "conv_1", attachmentUrl: GOOD };
    expect(mediaPath({ ...message, attachmentType: "image" })).toBe("/api/facebook/conversations/conv_1/messages/msg_1/media");
    expect(mediaPath({ ...message, attachmentType: "audio" })).toBe("/api/facebook/conversations/conv_1/messages/msg_1/media");
    expect(mediaPath({ ...message, attachmentType: "video" })).toBeNull();
    expect(mediaPath({ ...message, attachmentType: "sticker" })).toBeNull();
    expect(mediaPath({ ...message, attachmentType: "image", attachmentUrl: null })).toBeNull();
    expect(mediaPath({ ...message, attachmentType: null })).toBeNull();
  });

  it("reads when Meta's link stops working from the link itself", () => {
    expect(linkExpired(GOOD, NOW)).toBe(false);
    expect(linkExpired(PAST, NOW)).toBe(true);
    // Within a minute of its time: the browser would get there too late.
    expect(linkExpired(`https://cdn.fbsbx.com/a?oe=${oe("2026-11-30T12:00:30Z")}`, NOW)).toBe(true);
    // No time in it, or a file of this app: nothing says it is past.
    expect(linkExpired("https://scontent.test/p.jpg", NOW)).toBe(false);
    expect(linkExpired("/api/public/catalog-image/abc", NOW)).toBe(false);
    expect(linkExpired("not a link", NOW)).toBe(true);
    expect(linkExpired("https://cdn.fbsbx.com/a?oe=zz", NOW)).toBe(true);
  });

  it("a link still good is used as it is: Meta is not asked", async () => {
    db.facebookMessage.findFirst.mockResolvedValue({ id: "msg_1", mid: "m_1", attachmentUrl: GOOD, conversation: { page: PAGE } });
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBe(GOOD);
    // Looked up inside the brand and the conversation.
    expect(db.facebookMessage.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "msg_1", conversationId: "conv_1", workspaceId: "ws_a" } }));
    expect(graph.getMessageAttachmentUrl).not.toHaveBeenCalled();
  });

  it("a link past its time is renewed from the message, and the new one is kept", async () => {
    db.facebookMessage.findFirst.mockResolvedValue({ id: "msg_1", mid: "m_1", attachmentUrl: PAST, conversation: { page: PAGE } });
    graph.getMessageAttachmentUrl.mockResolvedValue(GOOD);
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBe(GOOD);
    expect(graph.getMessageAttachmentUrl).toHaveBeenCalledWith("m_1", "PAGE_TOKEN");
    expect(db.facebookMessage.updateMany).toHaveBeenCalledWith({ where: { id: "msg_1" }, data: { attachmentUrl: GOOD } });
  });

  it("nothing to show: another brand's message, no link, a Page that is disconnected, or Meta refusing", async () => {
    db.facebookMessage.findFirst.mockResolvedValue(null);
    await expect(freshMediaUrl("ws_b", "conv_1", "msg_1")).resolves.toBeNull();
    db.facebookMessage.findFirst.mockResolvedValue({ id: "msg_1", mid: "m_1", attachmentUrl: null, conversation: { page: PAGE } });
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBeNull();
    db.facebookMessage.findFirst.mockResolvedValue({ id: "msg_1", mid: "m_1", attachmentUrl: PAST, conversation: { page: { ...PAGE, status: "TOKEN_INVALID" } } });
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBeNull();
    db.facebookMessage.findFirst.mockResolvedValue({ id: "msg_1", mid: "m_1", attachmentUrl: PAST, conversation: { page: PAGE } });
    graph.getMessageAttachmentUrl.mockRejectedValue(new Error("refused"));
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBeNull();
    graph.getMessageAttachmentUrl.mockResolvedValue(null);
    await expect(freshMediaUrl("ws_a", "conv_1", "msg_1")).resolves.toBeNull();
    expect(db.facebookMessage.updateMany).not.toHaveBeenCalled();
  });
});
