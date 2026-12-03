/**
 * The photo a shop owner uploads is re-encoded with real sharp on real tiny
 * images made here: upright, at most 1600 px, on white, as a JPEG with nothing
 * of the original left, and a decode that fails is refused, not stored.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { enterUpload, MAX_INPUT_PIXELS, MAX_UPLOADS_IN_FLIGHT, processIntakeImage, sniffIntakeImage } from "../../lib/catalog/intake/image";

const solid = (width: number, height: number, channels: 3 | 4 = 3, background: string | object = "#336699") =>
  sharp({ create: { width, height, channels, background } });

describe("sniffIntakeImage", () => {
  const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(12)]);

  it("accepts JPEG, PNG, WebP and HEIC/HEIF by the first bytes", async () => {
    expect(sniffIntakeImage(await solid(4, 4).jpeg().toBuffer())).toBe(true);
    expect(sniffIntakeImage(await solid(4, 4).png().toBuffer())).toBe(true);
    expect(sniffIntakeImage(await solid(4, 4).webp().toBuffer())).toBe(true);
    expect(sniffIntakeImage(ftyp("heic"))).toBe(true);
    expect(sniffIntakeImage(ftyp("mif1"))).toBe(true);
  });

  it.each([
    ["an SVG", "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"],
    ["HTML", "<!doctype html><script>alert(1)</script>"],
    ["a GIF", "GIF89a\u0001\u0000\u0001\u0000"],
    ["a PDF", "%PDF-1.7"],
    ["a ZIP", "PK\u0003\u0004"],
    ["an AVIF", "\u0000\u0000\u0000\u0018ftypavif\u0000\u0000\u0000\u0000"],
    ["nothing", ""],
  ])("refuses %s, whatever it is called", (_name, content) => {
    expect(sniffIntakeImage(Buffer.from(content, "latin1"))).toBe(false);
  });
});

describe("processIntakeImage", () => {
  it("re-encodes as a JPEG and removes EXIF, GPS and everything else of the original", async () => {
    const marker = "SECRET-GPS-MARKER-12345";
    const original = await solid(64, 48)
      .jpeg()
      .withExif({ IFD0: { ImageDescription: marker }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "36/1 45/1 0/1" } })
      .toBuffer();
    expect(original.includes(Buffer.from(marker))).toBe(true);
    expect((await sharp(original).metadata()).exif).toBeDefined();

    // Bytes appended after the image end are not part of the pixels either.
    const withTrailer = Buffer.concat([original, Buffer.from("TRAILING-SECRET-PAYLOAD")]);
    const processed = await processIntakeImage(withTrailer);
    expect(processed).not.toBeNull();
    const out = processed!.bytes;
    expect(out.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(out.includes(Buffer.from(marker))).toBe(false);
    expect(out.includes(Buffer.from("TRAILING-SECRET-PAYLOAD"))).toBe(false);
    expect(out.includes(Buffer.from("Exif"))).toBe(false);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it("turns the picture upright by its EXIF orientation", async () => {
    const sideways = await solid(200, 100).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const processed = await processIntakeImage(sideways);
    expect([processed!.width, processed!.height]).toEqual([100, 200]);
    expect((await sharp(processed!.bytes).metadata()).orientation).toBeUndefined();
  });

  it("fits inside 1600 px and never enlarges", async () => {
    const big = await processIntakeImage(await solid(3200, 2000).jpeg().toBuffer());
    expect([big!.width, big!.height]).toEqual([1600, 1000]);
    const tall = await processIntakeImage(await solid(900, 2400).png().toBuffer());
    expect([tall!.width, tall!.height]).toEqual([600, 1600]);
    const small = await processIntakeImage(await solid(120, 80).png().toBuffer());
    expect([small!.width, small!.height]).toEqual([120, 80]);
  });

  it("lays a transparent picture on white", async () => {
    const transparent = await solid(10, 10, 4, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer();
    const { data } = await sharp((await processIntakeImage(transparent))!.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((value) => value >= 250)).toBe(true);
  });

  it("reads WebP and PNG too", async () => {
    expect(await processIntakeImage(await solid(8, 8).webp().toBuffer())).not.toBeNull();
    expect(await processIntakeImage(await solid(8, 8).png().toBuffer())).not.toBeNull();
  });

  it("refuses a picture with more pixels than the limit (a decompression bomb) without decoding it", async () => {
    const side = Math.ceil(Math.sqrt(MAX_INPUT_PIXELS)) + 50;
    const bomb = await solid(side, side).png({ compressionLevel: 9 }).toBuffer();
    // A few hundred KB of file for more than 40 million pixels.
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    expect(await processIntakeImage(bomb)).toBeNull();
  }, 60_000);

  it("refuses what it cannot decode: a HEIC this build has no decoder for, a cut file, noise with an image's first bytes", async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64, 1)]);
    expect(sniffIntakeImage(heic)).toBe(true);
    expect(await processIntakeImage(heic)).toBeNull();

    const jpeg = await solid(300, 300).jpeg().toBuffer();
    expect(await processIntakeImage(jpeg.subarray(0, 40))).toBeNull();
    expect(await processIntakeImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]))).toBeNull();
  });

  it("handles several at once one after the other, and a failure does not stop the next", async () => {
    const good = await solid(20, 20).jpeg().toBuffer();
    const results = await Promise.all([
      processIntakeImage(good),
      processIntakeImage(Buffer.from([0xff, 0xd8, 0xff, 0x00])),
      processIntakeImage(good),
    ]);
    expect(results.map((result) => result !== null)).toEqual([true, false, true]);
  });
});

describe("enterUpload", () => {
  it("lets 6 uploads in, no more, and gives a place back once, however often it is released", () => {
    expect(MAX_UPLOADS_IN_FLIGHT).toBe(6);
    expect(MAX_INPUT_PIXELS).toBe(25_000_000);
    const leaves = Array.from({ length: 6 }, () => enterUpload());
    expect(leaves.every(Boolean)).toBe(true);
    expect(enterUpload()).toBeNull();
    leaves[0]!();
    leaves[0]!();
    const again = enterUpload();
    expect(again).not.toBeNull();
    expect(enterUpload()).toBeNull();
    again!();
    leaves.slice(1).forEach((leave) => leave!());
    expect(enterUpload()).not.toBeNull();
  });
});
