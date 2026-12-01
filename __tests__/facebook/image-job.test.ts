import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";

/**
 * The photo job (PLAN.md 6.13): download, the first reading (what it is, its
 * codes, the products it could be), then the pictures of those products; the
 * result is written over PENDING only, with what the reading cost, and a
 * failure leaves the message for a person.
 */
const db = vi.hoisted(() => ({
  facebookMessage: { findUnique: vi.fn(), updateMany: vi.fn() },
  product: { findMany: vi.fn() },
}));
const io = vi.hoisted(() => ({ download: vi.fn(), read: vi.fn(), match: vi.fn(), find: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/ai/image-download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ai/image-download")>()),
  downloadCustomerImage: io.download,
}));
vi.mock("@/lib/ai/vision", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ai/vision")>()),
  readImageCodes: io.read,
  matchProductImage: io.match,
}));
vi.mock("@/lib/catalog/products", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/catalog/products")>()),
  findByCodeKey: io.find,
}));

import { GeminiError } from "../../lib/ai/gemini";
import { ImageDownloadError } from "../../lib/ai/image-download";
import { meter, parseImageAnalysis, processRecognizeJob, recognizedProductIds } from "../../lib/facebook/image-recognition";
import type { FacebookRecognizeJob } from "../../lib/facebook/queue";

const job = (attemptsMade = 0) =>
  ({ id: "fbi_msg_1", data: { messageId: "msg_1" }, attemptsMade, opts: { attempts: 3 } }) as unknown as Job<FacebookRecognizeJob>;
const saved = () => db.facebookMessage.updateMany.mock.calls.map(([args]) => args.data.imageAnalysis);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("GOOGLE_API_KEY", "AIza-test");
  db.facebookMessage.findUnique.mockResolvedValue({
    id: "msg_1",
    workspaceId: "ws_a",
    attachmentType: "image",
    attachmentUrl: "https://cdn.example/p.jpg?sig=secret",
    imageAnalysis: { status: "PENDING" },
  });
  db.facebookMessage.updateMany.mockResolvedValue({ count: 1 });
  io.download.mockResolvedValue({ bytes: Buffer.from([0xff, 0xd8, 0xff, 1]), mimeType: "image/jpeg", size: 4 });
  io.read.mockResolvedValue({ kind: "product", codes: ["WP 12"], candidateIds: [], description: "grey 3d wallpaper" });
  io.find.mockResolvedValue([{ productId: "prod_wp", name: "Papier peint 3D", variant: null }]);
  db.product.findMany.mockResolvedValue([]);
});

afterEach(() => vi.unstubAllEnvs());

describe("the photo job", () => {
  it("recognises the product by the code written on the photo, within the brand", async () => {
    await expect(processRecognizeJob(job())).resolves.toBe("recognized");
    expect(io.find).toHaveBeenCalledWith("ws_a", "WP12");
    expect(saved()[0]).toMatchObject({ status: "DONE", recognition: { kind: "match", via: "code", productId: "prod_wp" } });
    // Written over PENDING only: a retry never undoes a result.
    expect(db.facebookMessage.updateMany.mock.calls[0][0].where).toEqual({
      id: "msg_1",
      imageAnalysis: { path: ["status"], equals: "PENDING" },
    });
  });

  const WP = { id: "prod_wp", name: "Papier peint 3D gris" };
  const LP = { id: "prod_lp", name: "Lambris PVC" };
  const picture = (product: { id: string; name: string }) => ({ ...product, mainImage: { data: new Uint8Array([1, 2]), mimeType: "image/png" } });

  it("gives the first reading the brand's product names, and compares every picture of a small catalog", async () => {
    io.read.mockResolvedValue({ kind: "product", codes: [], candidateIds: [], description: "grey 3d wallpaper" });
    db.product.findMany.mockResolvedValueOnce([WP, LP]).mockResolvedValueOnce([picture(WP), picture(LP)]);
    io.match.mockResolvedValue({ candidateIds: ["prod_wp"] });
    await processRecognizeJob(job());
    // Only products with a picture: the second step compares pictures.
    expect(db.product.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws_a", status: "ACTIVE", mainImageId: { not: null } });
    expect(io.read.mock.calls[0][1].products).toEqual([WP, LP]);
    const [, candidates] = io.match.mock.calls[0];
    expect(candidates).toEqual([
      expect.objectContaining({ id: "prod_wp", label: "Papier peint 3D gris", image: { bytes: Buffer.from([1, 2]), mimeType: "image/png" } }),
      expect.objectContaining({ id: "prod_lp" }),
    ]);
    // By its picture alone: a question to the customer, never an answer.
    expect(saved()[0]).toMatchObject({ status: "DONE", recognition: { kind: "unsure", productId: "prod_wp" } });
  });

  it("compares only the products the first reading chose in a larger catalog", async () => {
    const many = Array.from({ length: 9 }, (_, index) => ({ id: `p${index}`, name: `Product ${index}` }));
    io.read.mockResolvedValue({ kind: "product", codes: [], candidateIds: ["p7", "p2"], description: "x" });
    db.product.findMany.mockResolvedValueOnce(many).mockResolvedValueOnce([picture(many[2]), picture(many[7])]);
    io.match.mockResolvedValue({ candidateIds: ["p7", "p2"] });
    await processRecognizeJob(job());
    expect(db.product.findMany.mock.calls[1][0].where).toEqual({ workspaceId: "ws_a", id: { in: ["p7", "p2"] } });
    expect(io.match.mock.calls[0][1].map((candidate: { id: string }) => candidate.id)).toEqual(["p7", "p2"]);
    expect(saved()[0]).toMatchObject({ recognition: { kind: "close", options: [{ productId: "p7" }, { productId: "p2" }] } });
  });

  it("is not recognised when nothing was chosen, without a second request", async () => {
    const many = Array.from({ length: 9 }, (_, index) => ({ id: `p${index}`, name: `Product ${index}` }));
    io.read.mockResolvedValue({ kind: "product", codes: ["99"], candidateIds: [], description: "a chair" });
    io.find.mockResolvedValue([]);
    db.product.findMany.mockResolvedValueOnce(many);
    await processRecognizeJob(job());
    expect(io.match).not.toHaveBeenCalled();
    expect(saved()[0]).toMatchObject({ recognition: { kind: "none", codes: ["99"], description: "a chair" } });
  });

  it("looks up no code and no product on a payment receipt or a damaged parcel", async () => {
    for (const kind of ["receipt", "problem"]) {
      vi.clearAllMocks();
      db.product.findMany.mockResolvedValue([WP]);
      io.read.mockResolvedValue({ kind, codes: ["5548123297"], candidateIds: [], description: "a slip" });
      await processRecognizeJob(job());
      expect(io.find).not.toHaveBeenCalled();
      expect(io.match).not.toHaveBeenCalled();
      expect(saved()[0]).toMatchObject({ status: "DONE", recognition: { kind: "other", what: kind } });
    }
  });

  it("still reads a catalogue code on something that is no product photo, and compares nothing otherwise", async () => {
    db.product.findMany.mockResolvedValue([WP]);
    io.read.mockResolvedValue({ kind: "other", codes: ["WP 12"], candidateIds: [], description: "a price list" });
    await processRecognizeJob(job());
    expect(saved()[0]).toMatchObject({ recognition: { kind: "match", via: "code", productId: "prod_wp" } });

    db.facebookMessage.updateMany.mockClear();
    io.find.mockResolvedValue([]);
    await processRecognizeJob(job());
    expect(io.match).not.toHaveBeenCalled();
    expect(saved()[0]).toMatchObject({ recognition: { kind: "other", what: "other" } });
  });

  it("guesses no product from the customer's own room", async () => {
    io.read.mockResolvedValue({ kind: "place", codes: [], candidateIds: [], description: "an empty wall" });
    db.product.findMany.mockResolvedValueOnce([WP, LP]);
    await processRecognizeJob(job());
    expect(io.match).not.toHaveBeenCalled();
    expect(saved()[0]).toMatchObject({ recognition: { kind: "other", what: "place" } });
  });

  it("keeps what the reading cost with the result", async () => {
    await processRecognizeJob(job());
    expect(saved()[0].usage).toEqual({ model: "gemini-flash-latest", requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 });
    // The mocked readings above call no model; the counting itself:
    const counted = meter(async () => ({ data: {}, result: { text: "{}", finishReason: "STOP", usage: { promptTokens: 1600, outputTokens: 40, thoughtsTokens: 90 } } }));
    await counted.generate({ model: "m", contents: [], responseSchema: {} });
    await counted.generate({ model: "m", contents: [], responseSchema: {} });
    expect(counted.usage).toEqual({ model: "gemini-flash-latest", requests: 2, promptTokens: 3200, outputTokens: 80, thoughtsTokens: 180 });
    const none = meter(async () => ({ data: {}, result: { text: "{}", finishReason: "STOP", usage: null } }));
    await none.generate({ model: "m", contents: [], responseSchema: {} });
    expect(none.usage).toMatchObject({ requests: 1, promptTokens: 0 });
  });

  it("fails cleanly, for a person: no AI key, a link that cannot be read", async () => {
    vi.stubEnv("GOOGLE_API_KEY", "");
    await expect(processRecognizeJob(job())).resolves.toBe("failed");
    expect(saved()[0]).toEqual({ status: "FAILED", error: "The AI service is not configured (GOOGLE_API_KEY)." });
    expect(io.download).not.toHaveBeenCalled();

    vi.stubEnv("GOOGLE_API_KEY", "AIza-test");
    db.facebookMessage.updateMany.mockClear();
    io.download.mockRejectedValue(new ImageDownloadError("The photo is too large.", "too_large"));
    await expect(processRecognizeJob(job())).resolves.toBe("failed");
    expect(saved()[0]).toMatchObject({ status: "FAILED" });
    expect(JSON.stringify(saved()[0])).not.toContain("secret");
  });

  it("tries again while the AI service is busy, then fails", async () => {
    io.read.mockRejectedValue(new GeminiError("busy", "rate_limited", 429));
    await expect(processRecognizeJob(job(0))).rejects.toThrow("busy");
    expect(db.facebookMessage.updateMany).not.toHaveBeenCalled();
    await expect(processRecognizeJob(job(2))).resolves.toBe("failed");
    expect(saved()[0]).toEqual({ status: "FAILED", error: "The AI service could not read the photo (rate_limited)." });
  });

  it("skips what is not a photo being read", async () => {
    db.facebookMessage.findUnique.mockResolvedValue({ id: "msg_1", workspaceId: "ws_a", attachmentType: "image", attachmentUrl: "x", imageAnalysis: { status: "DONE", recognition: { kind: "none", codes: [], description: "" } } });
    await expect(processRecognizeJob(job())).resolves.toBe("skipped");
    db.facebookMessage.findUnique.mockResolvedValue(null);
    await expect(processRecognizeJob(job())).resolves.toBe("skipped");
  });
});

describe("reading a stored analysis", () => {
  it("is tolerant, and gives the products a photo points at", () => {
    expect(parseImageAnalysis({ status: "PENDING" })).toEqual({ status: "PENDING" });
    expect(parseImageAnalysis({ status: "WHAT" })).toBeNull();
    expect(parseImageAnalysis("x")).toBeNull();
    const ambiguous = parseImageAnalysis({
      status: "DONE",
      recognition: { kind: "ambiguous", codes: ["12"], options: [{ productId: "a" }, { productId: "b" }] },
    });
    expect(recognizedProductIds(ambiguous)).toEqual(["a", "b"]);
    expect(recognizedProductIds(parseImageAnalysis({ status: "FAILED", error: "x" }))).toEqual([]);
    const close = parseImageAnalysis({ status: "DONE", recognition: { kind: "close", codes: [], options: [{ productId: "a" }, { productId: "b" }] } });
    expect(recognizedProductIds(close)).toEqual(["a", "b"]);
    expect(recognizedProductIds(parseImageAnalysis({ status: "DONE", recognition: { kind: "other", what: "receipt" } }))).toEqual([]);
  });

  it("keeps the cost and the question the bot asked, and ignores anything else", () => {
    const usage = { model: "m", requests: 2, promptTokens: 4500, outputTokens: 60, thoughtsTokens: 200 };
    const recognition = { kind: "none", codes: [], description: "" };
    expect(parseImageAnalysis({ status: "DONE", recognition, usage, asked: "code" })).toEqual({ status: "DONE", recognition, usage, asked: "code" });
    expect(parseImageAnalysis({ status: "DONE", recognition, asked: "maybe", usage: "x" })).toEqual({ status: "DONE", recognition });
  });
});
