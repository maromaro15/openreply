/**
 * The photo a shop owner uploads, made safe before it is stored: decoded with
 * a pixel limit, turned upright by its EXIF orientation, fitted inside
 * 1600 px, laid on white and re-encoded as a JPEG. Everything the original
 * carried (EXIF, GPS, thumbnails, embedded profiles, any bytes appended to the
 * file) is gone, because only the re-encoded pixels are kept; the original is
 * never stored.
 */
import sharp from "sharp";
import { sniffCustomerImageMime } from "@/lib/ai/image-download";
import { INTAKE_LIMITS } from "./schema";

/** Decoded, a picture takes 4 bytes a pixel in memory: 25 MP is 100 MB, and the most a 4 GB server should be asked for. */
export const MAX_INPUT_PIXELS = 25_000_000;

/** Uploads in the server's hands at once (read, decoded or waiting for their turn), counted before the body is read. */
export const MAX_UPLOADS_IN_FLIGHT = 6;
let inFlight = 0;

/**
 * A place for one upload (2 are processed one after the other, up to 4 wait)
 * or null when the server is full: the caller answers "busy" without reading
 * the body, so a flood of 10 MB bodies can never be held in memory at once.
 * Call the returned function when done, in a `finally`.
 */
export function enterUpload(): (() => void) | null {
  if (inFlight >= MAX_UPLOADS_IN_FLIGHT) return null;
  inFlight += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlight -= 1;
  };
}

// One image at a time: libvips would otherwise use every core of a 1 vCPU server.
sharp.concurrency(1);

/** JPEG, PNG, WebP or HEIC/HEIF by the first bytes alone, never by the name or the browser's word. */
export function sniffIntakeImage(bytes: Uint8Array): boolean {
  return sniffCustomerImageMime(bytes) !== null;
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs `work` after every earlier call has finished, whatever became of it. */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = queue.then(work, work);
  queue = turn.catch(() => undefined);
  return turn;
}

export type ProcessedImage = { bytes: Buffer; width: number; height: number };

/**
 * The stored JPEG of an upload, or null when it cannot be decoded: a HEIC the
 * build has no decoder for, a truncated file, a pixel bomb.
 */
export function processIntakeImage(bytes: Uint8Array): Promise<ProcessedImage | null> {
  return inTurn(async () => {
    try {
      const { data, info } = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
        .rotate()
        .resize({
          width: INTAKE_LIMITS.imageMaxSide,
          height: INTAKE_LIMITS.imageMaxSide,
          fit: "inside",
          withoutEnlargement: true,
        })
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb")
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      return { bytes: data, width: info.width, height: info.height };
    } catch {
      return null;
    }
  });
}
