/**
 * The pictures of one product as files: their names (the product's code, then
 * the colour's code and name) and a ZIP of them all, built in the browser.
 */

export type ViewerPhoto = { id: string; name: string };

type Colour = { code: string; name: string; swatch: string; photos: string[] };

/** Safe in a file name on a phone and a Mac. */
export function fileSafe(text: string): string {
  return text
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function colourLabel(colour: Colour): string {
  const code = colour.code.trim();
  const name = colour.name.trim();
  if (!name || name.toLowerCase() === code.toLowerCase()) return code || name;
  return code ? `${code}-${name}` : name;
}

/** Every picture of the product once: its own first, then each colour's, named for the downloads. */
export function productGallery(product: { code: string; name: string; photos: string[]; colours: Colour[] }): { base: string; photos: ViewerPhoto[] } {
  const base = fileSafe(product.code || product.name) || "photos";
  const seen = new Set<string>();
  const photos: ViewerPhoto[] = [];
  const add = (ids: string[], label: string | null) => {
    const fresh = ids.filter((id) => id && !seen.has(id));
    fresh.forEach((id, i) => {
      seen.add(id);
      const n = label === null || fresh.length > 1 ? `_${i + 1}` : "";
      photos.push({ id, name: `${base}${label ? `_${fileSafe(label)}` : ""}${n}` });
    });
  };
  add(product.photos, null);
  for (const colour of product.colours) add([colour.swatch, ...colour.photos], colourLabel(colour));
  return { base, photos };
}

export function extensionOf(type: string): string {
  return type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The local header and central directory entry of one stored (uncompressed) file at `offset`. UTF-8 name (flag bit 11). */
export function zipEntry(name: Uint8Array, crc: number, size: number, offset: number): { local: Uint8Array<ArrayBuffer>; central: Uint8Array<ArrayBuffer> } {
  const local = new Uint8Array(30 + name.length);
  const l = new DataView(local.buffer);
  l.setUint32(0, 0x04034b50, true);
  l.setUint16(4, 20, true);
  l.setUint16(6, 0x0800, true);
  l.setUint16(12, 0x21, true); // 1 January 1980: no date is kept
  l.setUint32(14, crc >>> 0, true);
  l.setUint32(18, size, true);
  l.setUint32(22, size, true);
  l.setUint16(26, name.length, true);
  local.set(name, 30);
  const central = new Uint8Array(46 + name.length);
  const c = new DataView(central.buffer);
  c.setUint32(0, 0x02014b50, true);
  c.setUint16(4, 20, true);
  c.setUint16(6, 20, true);
  c.setUint16(8, 0x0800, true);
  c.setUint16(14, 0x21, true);
  c.setUint32(16, crc >>> 0, true);
  c.setUint32(20, size, true);
  c.setUint32(24, size, true);
  c.setUint16(28, name.length, true);
  c.setUint32(42, offset, true);
  central.set(name, 46);
  return { local, central };
}

/** The end record, after `count` central entries of `centralSize` bytes that start at `offset`. */
export function zipEnd(count: number, centralSize: number, offset: number): Uint8Array<ArrayBuffer> {
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, count, true);
  e.setUint16(10, count, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  return end;
}

/**
 * A ZIP that stores the files as they are: pictures are compressed already.
 * UTF-8 names, so Arabic colour names stay readable.
 * shortcut: no ZIP64, so 4 GB at most; a product's pictures are a few MB.
 */
export function zipStored(files: { name: string; data: Uint8Array }[]): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const file of files) {
    const entry = zipEntry(encoder.encode(file.name), crc32(file.data), file.data.length, offset);
    parts.push(entry.local, new Uint8Array(file.data));
    central.push(entry.central);
    offset += entry.local.length + file.data.length;
  }
  const centralSize = central.reduce((sum, entry) => sum + entry.length, 0);
  return new Blob([...parts, ...central, zipEnd(files.length, centralSize, offset)], { type: "application/zip" });
}
