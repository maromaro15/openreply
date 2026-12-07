import { describe, expect, it } from "vitest";
import { cleanLink, mediaFileName, parseRange, productFolder, shopFolder, sniffMedia } from "@/lib/catalog/media";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part)).concat(Array(32).fill(0)));

describe("media of a product", () => {
  it("reads the type from the bytes", () => {
    expect(sniffMedia(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMedia(bytes([0x89], "PNG"))).toBe("image/png");
    expect(sniffMedia(bytes("RIFF", [0, 0, 0, 0], "WEBP"))).toBe("image/webp");
    expect(sniffMedia(bytes([0, 0, 0, 0x18], "ftypheic"))).toBe("image/heic");
    expect(sniffMedia(bytes([0, 0, 0, 0x14], "ftypqt  "))).toBe("video/quicktime");
    expect(sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom"))).toBe("video/mp4");
    expect(sniffMedia(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe("video/webm");
    expect(sniffMedia(bytes("<html><script>"))).toBeNull();
    expect(sniffMedia(bytes("GIF89a"))).toBeNull();
    expect(sniffMedia(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });

  it("names files by colour code, kind and number", () => {
    expect(mediaFileName("INSTALLED", 1, "8801", "image/jpeg")).toBe("8801-مركب-01.jpg");
    expect(mediaFileName("INSTALL_VIDEO", 12, null, "video/quicktime")).toBe("عام-تركيب-12.mov");
    expect(mediaFileName("PHOTO", 3, "a/b", "image/png")).toBe("a-b-صورة-03.png");
    expect(productFolder({ id: "cm1234567890", code: "ND-07" })).toBe("ND-07");
    expect(productFolder({ id: "cm1234567890", code: null })).toBe("بلا-كود-567890");
    expect(shopFolder({ id: "cmabcdefXYZ123", name: "Nova-Deco" })).toBe("Nova-Deco-XYZ123");
    expect(shopFolder({ id: "cmabcdefXYZ123", name: "../.." })).toBe("..-..-XYZ123");
  });

  it("answers byte ranges the way Safari asks for them", () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange("bytes=0-1", 100)).toEqual({ start: 0, end: 1 });
    expect(parseRange("bytes=10-", 100)).toEqual({ start: 10, end: 99 });
    expect(parseRange("bytes=-20", 100)).toEqual({ start: 80, end: 99 });
    expect(parseRange("bytes=0-500", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=100-", 100)).toBe("bad");
    expect(parseRange("items=0-1", 100)).toBeNull();
  });

  it("keeps only web links", () => {
    expect(cleanLink("https://youtu.be/x")).toBe("https://youtu.be/x");
    expect(cleanLink("javascript:alert(1)")).toBeNull();
    expect(cleanLink("not a url")).toBeNull();
  });
});
