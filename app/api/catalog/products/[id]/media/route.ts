import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { addMediaLink, cleanLink, isFileKind, listMedia, reorderMedia, storeMedia } from "@/lib/catalog/media";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/** In the dashboard's words (docs/plan-shop-page.md: the interface is in Darija). */
const ERRORS = {
  unknown_product: "المنتوج ماكاش.",
  unknown_colour: "اللون ماكاش في هاد المنتوج.",
  empty: "الملف فارغ.",
  too_large: "الملف كبير بزاف.",
  shop_full: "البلاصة تاع هاد المحل كملت.",
  not_media: "غير الصور (JPEG، PNG، WebP، HEIC) والفيديوهات (MP4، MOV، WebM).",
  too_many: "بزاف روابط في هاد المنتوج.",
} as const;

function refused(error: keyof typeof ERRORS) {
  const status = error === "unknown_product" ? 404 : error === "too_large" || error === "shop_full" ? 413 : 400;
  return NextResponse.json({ success: false, code: error, error: ERRORS[error] }, { status });
}

export async function GET(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request);
  if (context instanceof Response) return context;
  const media = await listMedia(context.workspaceId, (await params).id);
  if (!media) return refused("unknown_product");
  return NextResponse.json({ success: true, data: media });
}

/**
 * One file as the raw body (`?kind=PHOTO&variantId=…&name=IMG_1.jpg`), kept as
 * it is; or, as JSON `{ url, variantId }`, a link to a video on the internet.
 */
export async function POST(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const productId = (await params).id;

  if (request.headers.get("content-type")?.startsWith("application/json")) {
    const body = await request.json().catch(() => null);
    const url = cleanLink(body?.url);
    if (!url) return jsonError(400, "الرابط ماشي صحيح.");
    const variantId = typeof body?.variantId === "string" && body.variantId ? body.variantId : null;
    const result = await addMediaLink(context.workspaceId, productId, { url, variantId });
    if (!result.ok) return refused(result.error);
    return NextResponse.json({ success: true, data: { item: result.item } }, { status: 201 });
  }

  const query = request.nextUrl.searchParams;
  const kind = query.get("kind");
  if (!isFileKind(kind)) return jsonError(400, "Unknown kind.");
  const result = await storeMedia(context.workspaceId, productId, {
    body: request.body,
    declaredSize: Number(request.headers.get("content-length") ?? 0) || 0,
    kind,
    variantId: query.get("variantId") || null,
    fileName: query.get("name"),
  });
  if (!result.ok) return refused(result.error);
  return NextResponse.json({ success: true, data: { item: result.item } }, { status: 201 });
}

/** `{ order: [ids] }`: the files of one colour and kind in their new order; the first is the main one. */
export async function PATCH(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  const body = await request.json().catch(() => null);
  const order = Array.isArray(body?.order) && body.order.every((id: unknown) => typeof id === "string") ? (body.order as string[]) : null;
  if (!order?.length || !(await reorderMedia(context.workspaceId, (await params).id, order))) return jsonError(400, "الترتيب ماشي صحيح. حدّث الصفحة وعاود.");
  const media = await listMedia(context.workspaceId, (await params).id);
  return NextResponse.json({ success: true, data: media });
}
