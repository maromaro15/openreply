import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { jsonError, requireWorkspace } from "@/lib/agency/http";
import { deleteMedia, fileStream, parseRange, readMediaFile, thumbnail } from "@/lib/catalog/media";

type RouteProps = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/**
 * One file of the media section, for the dashboard only. `?thumb=1` gives a
 * small WebP of a photo; `?download=1` saves it under the system's name.
 * Ranges are answered: Safari plays a video only through them.
 */
export async function GET(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request);
  if (context instanceof Response) return context;
  const file = await readMediaFile(context.workspaceId, (await params).id);
  if (!file) return jsonError(404, "الملف ماكاش.");
  const query = request.nextUrl.searchParams;
  const base = {
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  if (query.has("thumb")) {
    if (!file.mimeType.startsWith("image/")) return jsonError(404, "No thumbnail.");
    const thumb = await thumbnail(file.id, file.full);
    if (!thumb) return jsonError(404, "No thumbnail.");
    return new Response(Readable.toWeb(createReadStream(thumb)) as ReadableStream<Uint8Array>, { headers: { ...base, "Content-Type": "image/webp" } });
  }

  const headers: Record<string, string> = { ...base, "Content-Type": file.mimeType, "Accept-Ranges": "bytes" };
  if (query.has("download")) {
    headers["Content-Disposition"] = `attachment; filename="media"; filename*=UTF-8''${encodeURIComponent(file.name)}`;
  }
  const range = parseRange(request.headers.get("range"), file.size);
  if (range === "bad") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${file.size}` } });
  if (range) {
    return new Response(fileStream(file.full, range.start, range.end), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`, "Content-Length": String(range.end - range.start + 1) },
    });
  }
  return new Response(fileStream(file.full), { headers: { ...headers, "Content-Length": String(file.size) } });
}

export async function DELETE(request: NextRequest, { params }: RouteProps) {
  const context = await requireWorkspace(request, "MEMBER");
  if (context instanceof Response) return context;
  if (!(await deleteMedia(context.workspaceId, (await params).id))) return jsonError(404, "الملف ماكاش.");
  return NextResponse.json({ success: true });
}
