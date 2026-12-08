import { describe, expect, it } from "vitest";
import { fitSize, orientedSize, readJpegMeta } from "@/lib/catalog/intake/client/image-meta";

/** A JPEG header with an EXIF orientation and a start-of-frame of w x h. */
function jpeg(w: number, h: number, orientation?: number): Uint8Array {
  const b: number[] = [0xff, 0xd8];
  if (orientation) {
    // APP1 "Exif\0\0" + little-endian TIFF with one IFD entry (0x0112)
    const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const len = body.length + 2;
    b.push(0xff, 0xe1, len >> 8, len & 255, ...body);
  }
  b.push(0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  return new Uint8Array(b);
}

describe("image size from the header", () => {
  it("reads size and orientation", () => {
    expect(readJpegMeta(jpeg(8000, 6000))).toEqual({ w: 8000, h: 6000, orientation: 1 });
    expect(readJpegMeta(jpeg(8000, 6000, 6))).toEqual({ w: 8000, h: 6000, orientation: 6 });
  });
  it("gives null for anything else", () => {
    expect(readJpegMeta(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(readJpegMeta(new Uint8Array([]))).toBeNull();
  });
  it("turns the size on its side for orientations 5 to 8", () => {
    expect(orientedSize({ w: 8000, h: 6000, orientation: 6 })).toEqual({ w: 6000, h: 8000 });
    expect(orientedSize({ w: 8000, h: 6000, orientation: 1 })).toEqual({ w: 8000, h: 6000 });
  });
  it("fits a size by longest side and by area, never enlarging", () => {
    expect(fitSize(8000, 6000, 1600)).toEqual({ w: 1600, h: 1200, scale: 0.2 });
    expect(fitSize(800, 600, 1600).scale).toBe(1);
    const tall = fitSize(1000, 20000, 1600, 2_500_000);
    expect(tall.w * tall.h).toBeLessThanOrEqual(2_500_000);
    expect(Math.max(tall.w, tall.h)).toBeLessThanOrEqual(1600);
  });
});
