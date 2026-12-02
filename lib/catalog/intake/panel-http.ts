import { NextResponse } from "next/server";
import { PRODUCT_ERRORS } from "@/lib/catalog/errors";
import { getProduct } from "@/lib/catalog/products";
import { panelForm, panelSaveSchema, savePanel } from "./panel";

/** Saves what the dashboard's form sent and answers with the card as it is now, for the form to show. */
export async function panelResponse(workspaceId: string, productId: string | null, body: unknown, status: number) {
  const parsed = panelSaveSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { success: false, error: "Invalid product", detail: issue ? `${issue.path.join(".")}: ${issue.message}` : null, issues: parsed.error.issues },
      { status: 400 }
    );
  }
  const result = await savePanel(workspaceId, productId, parsed.data);
  if (!result.ok) {
    if (result.error === "invalid") return NextResponse.json({ success: false, error: result.detail }, { status: 400 });
    const failure = PRODUCT_ERRORS[result.error];
    return NextResponse.json(
      { success: false, code: result.error, error: failure.message, detail: result.detail ?? null },
      { status: failure.status }
    );
  }
  // Read again: the pictures and the colours' own rows are placed after the card is written.
  const id = result.product.id;
  const [product, form] = await Promise.all([getProduct(workspaceId, id), panelForm(workspaceId, id)]);
  return NextResponse.json({ success: true, data: { product: product ?? result.product, form } }, { status });
}
