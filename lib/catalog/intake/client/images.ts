import { INTAKE_LIMITS } from "../schema";
import { fitSize, orientedSize, readJpegMeta } from "./image-meta";

type Decoded = { src: CanvasImageSource; w: number; h: number; done: () => void };

/**
 * Decodes a picture no bigger than `maxSide` x `maxArea`. A JPEG's header says
 * its size, so a 48 MP photo is decoded straight to the small size and never
 * at full size; other formats fall back to a normal decode.
 */
async function decode(file: Blob, maxSide: number, maxArea = Infinity): Promise<Decoded> {
  try {
    const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    const meta = readJpegMeta(head);
    const opts: ImageBitmapOptions = { imageOrientation: "from-image" };
    if (meta) {
      const o = orientedSize(meta);
      const f = fitSize(o.w, o.h, maxSide, maxArea);
      if (f.scale < 1) Object.assign(opts, { resizeWidth: f.w, resizeHeight: f.h, resizeQuality: "high" });
    }
    const b = await createImageBitmap(file, opts);
    return { src: b, w: b.width, h: b.height, done: () => b.close?.() };
  } catch {
    const u = URL.createObjectURL(file);
    try {
      const im = await new Promise<HTMLImageElement>((ok, no) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => no(new Error("decode"));
        i.src = u;
      });
      return { src: im, w: im.naturalWidth, h: im.naturalHeight, done: () => URL.revokeObjectURL(u) };
    } catch (e) {
      URL.revokeObjectURL(u);
      throw e;
    }
  }
}

/** Gives the memory of a canvas back right away (phones keep it until the next collection otherwise). */
export function releaseCanvas(c: HTMLCanvasElement) {
  c.width = c.height = 0;
}

/** The picture drawn on white (so transparency never turns black), longest side `max`. */
async function draw(d: Decoded, max: number, quality: number): Promise<Blob | null> {
  const { w: W, h: H } = fitSize(d.w, d.h, max);
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.drawImage(d.src, 0, 0, W, H);
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", quality));
  releaseCanvas(c);
  return blob;
}

/** A photo as the phone keeps it: a 1600 px JPEG for sending and a 280 px one for the screen. */
export async function prepPhoto(file: Blob): Promise<{ full: Blob; th: Blob }> {
  const d = await decode(file, INTAKE_LIMITS.imageMaxSide);
  try {
    const full = await draw(d, INTAKE_LIMITS.imageMaxSide, 0.85);
    const th = await draw(d, 280, 0.8);
    if (!full || !th) throw new Error("blob");
    return { full, th };
  } finally {
    d.done();
  }
}

/** Loads a picture for the colour studio's canvas: at most 1600 px on a side and 2.5 MP, so a very tall image stays small. */
export async function loadForSampling(file: Blob): Promise<{ canvas: HTMLCanvasElement; W: number; H: number }> {
  const d = await decode(file, 1600, 2_500_000);
  try {
    const { w: W, h: H } = fitSize(d.w, d.h, 1600, 2_500_000);
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("canvas");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, W, H);
    g.drawImage(d.src, 0, 0, W, H);
    return { canvas, W, H };
  } finally {
    d.done();
  }
}
