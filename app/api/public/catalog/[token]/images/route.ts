import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { publicImagePath, storeProductImage } from "@/lib/catalog/images";
import { enterUpload, processIntakeImage, sniffIntakeImage } from "@/lib/catalog/intake/image";
import { intakeError, intakeJson, openPublicLink } from "@/lib/catalog/intake/public";
import { INTAKE_LIMITS } from "@/lib/catalog/intake/schema";
import { prisma } from "@/lib/db/client";
import { readCappedBody } from "@/lib/limits/capped-body";

type RouteProps = { params: Promise<{ token: string }> };

export const dynamic = "force-dynamic";

/** Room for the multipart boundaries and headers. */
const MULTIPART_OVERHEAD = 64 * 1024;
/** Photos waiting for a product, per brand, of the 3000 images it can hold. */
const MAX_ORPHAN_IMAGES = 1500;

/**
 * One photo from the shop owner's phone (multipart field `file`). Its type is
 * read from the bytes, it is re-encoded as a JPEG at most 1600 px wide with
 * nothing of the original left (no EXIF, no GPS), and only that is stored, as
 * an orphan image the next send attaches to its product. The token in the
 * path is the credential: there is no session.
 */
export async function POST(request: NextRequest, { params }: RouteProps) {
  const link = await openPublicLink(request, (await params).token, "images");
  if (link instanceof Response) return link;

  // Before the body is read: a full server refuses without holding another 10 MB.
  const leave = enterUpload();
  if (!leave) return intakeError("busy", {}, { "Retry-After": "3" });
  try {
    return await receive(request, link.workspaceId);
  } finally {
    leave();
  }
}

async function receive(request: NextRequest, workspaceId: string) {
  let body: Uint8Array | null;
  try {
    body = await readCappedBody(request, INTAKE_LIMITS.imageMaxBytes + MULTIPART_OVERHEAD);
  } catch {
    // The phone went away while sending.
    return intakeError("invalid", { issues: [{ path: "", message: "The upload was cut off." }] });
  }
  if (!body) return intakeError("too_large");
  const form = await new Response(body as Uint8Array<ArrayBuffer>, {
    headers: { "Content-Type": request.headers.get("content-type") ?? "" },
  })
    .formData()
    .catch(() => null);
  body = null;
  const file = form?.get("file");
  if (!(file instanceof File)) return intakeError("invalid", { issues: [{ path: "file", message: "Send the photo as the field file." }] });
  if (file.size > INTAKE_LIMITS.imageMaxBytes) return intakeError("too_large");

  const original = Buffer.from(await file.arrayBuffer());
  if (!sniffIntakeImage(original)) return intakeError("not_an_image");
  const processed = await processIntakeImage(original);
  if (!processed) return intakeError("unreadable_image");

  // The same photo sent again (a retry after a dropped answer) is not stored twice.
  const sha256 = createHash("sha256").update(processed.bytes).digest("hex");
  const known = await prisma.productImage.findFirst({
    where: { workspaceId, productId: null, sha256 },
    select: { publicId: true },
  });
  if (known) return intakeJson({ id: known.publicId, url: publicImagePath(known.publicId) }, 201);

  // A link holder cannot fill the brand's whole image allowance with photos no card uses.
  if ((await prisma.productImage.count({ where: { workspaceId, productId: null } })) >= MAX_ORPHAN_IMAGES) {
    return intakeError("brand_full");
  }
  const stored = await storeProductImage(workspaceId, { bytes: processed.bytes, fileName: file.name, productId: null });
  if (!stored.ok) return intakeError(stored.error === "too_many" ? "brand_full" : "too_large");
  return intakeJson({ id: stored.image.publicId, url: stored.image.path }, 201);
}
