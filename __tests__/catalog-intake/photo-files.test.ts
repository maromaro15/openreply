import { describe, expect, it } from "vitest";
import { crc32, fileSafe, productGallery, zipStored } from "@/lib/catalog/intake/client/photo-files";

describe("a product's pictures as files", () => {
  it("names each picture by the product's code, then the colour's code and name, once each", () => {
    const { base, photos } = productGallery({
      code: "ND-28",
      name: "طابي",
      photos: ["a", "b"],
      colours: [
        { code: "TIM-1", name: "أزرق", swatch: "", photos: ["c", "d"] },
        { code: "اسود", name: "اسود", swatch: "", photos: ["e", "a"] },
      ],
    });
    expect(base).toBe("ND-28");
    expect(photos).toEqual([
      { id: "a", name: "ND-28_1" },
      { id: "b", name: "ND-28_2" },
      { id: "c", name: "ND-28_TIM-1-أزرق_1" },
      { id: "d", name: "ND-28_TIM-1-أزرق_2" },
      { id: "e", name: "ND-28_اسود" },
    ]);
  });

  it("falls back on the product's name and keeps names safe", () => {
    expect(productGallery({ code: "", name: "a/b: c", photos: ["x"], colours: [] }).photos).toEqual([{ id: "x", name: "a-b- c_1" }]);
    expect(fileSafe('  x?"y  ')).toBe("x--y");
  });

  it("writes a ZIP whose entries carry the bytes, their checksum and UTF-8 names", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const data = new Uint8Array([1, 2, 3, 4]);
    const bytes = new Uint8Array(await zipStored([{ name: "ND-28_أزرق.jpg", data }, { name: "b.jpg", data }]).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const name = new TextEncoder().encode("ND-28_أزرق.jpg");
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);
    expect(view.getUint32(14, true)).toBe(crc32(data));
    expect([...bytes.slice(30 + name.length, 34 + name.length)]).toEqual([1, 2, 3, 4]);
    // The central directory starts where the end record says.
    expect(view.getUint32(view.getUint32(end + 16, true), true)).toBe(0x02014b50);
  });
});
