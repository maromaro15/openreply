/** Reads the size and EXIF orientation of a JPEG from its first bytes, so a huge photo is never decoded at full size. */
export function readJpegMeta(b: Uint8Array): { w: number; h: number; orientation: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let orientation = 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) orientation = exifOrientation(b, i + 10, i + 2 + len) ?? orientation;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], orientation };
    }
    i += 2 + len;
  }
  return null;
}

function exifOrientation(b: Uint8Array, tiff: number, end: number): number | null {
  if (tiff + 8 > b.length) return null;
  const le = b[tiff] === 0x49;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > Math.min(end, b.length)) return null;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > b.length) return null;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return null;
}

/** Size to draw at: the longest side at most `maxSide` and the area at most `maxArea`, never enlarged. */
export function fitSize(w: number, h: number, maxSide: number, maxArea = Infinity): { w: number; h: number; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxArea / (w * h)));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

/** Size after the EXIF orientation is applied (orientations 5 to 8 turn the picture on its side). */
export const orientedSize = (m: { w: number; h: number; orientation: number }) => (m.orientation >= 5 && m.orientation <= 8 ? { w: m.h, h: m.w } : { w: m.w, h: m.h });
