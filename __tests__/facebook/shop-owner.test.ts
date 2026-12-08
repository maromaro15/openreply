/** The shop owner (MEMBER) works on the shop, not on the technical settings (docs/plan-shop-page.md, phase 1-c). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ role: "MEMBER" as string }));
const db = vi.hoisted(() => ({
  product: { findFirst: vi.fn() },
  productImage: { findFirst: vi.fn() },
  productMedia: { findFirst: vi.fn() },
  facebookCampaign: { findFirst: vi.fn() },
}));
const note = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ getCurrentUserId: async () => "u" }));
vi.mock("@/lib/workspace-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace-access")>()),
  getCurrentWorkspaceContext: async () => ({ userId: "u", workspaceId: "ws_a", workspace: {}, role: state.role }),
}));
vi.mock("@/lib/agency/shop-changes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agency/shop-changes")>()),
  noteShopChange: note,
}));

import { requireWorkspace } from "@/lib/agency/http";
import { canEditShop, isPageOffLimits } from "@/lib/agency/client-paths";
import { describeChange } from "@/lib/agency/shop-changes";
import { buildChangeTelegramAlert } from "@/lib/alerts/message";
import { shopNavSections } from "@/lib/navigation";

const call = (method: string, path: string) =>
  requireWorkspace(new NextRequest(`http://localhost:3000${path}`, { method, headers: { Origin: "http://localhost:3000" } }), "MEMBER");

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "MEMBER";
});

describe("the gate", () => {
  it("lets the shop owner change the shop, and notes each change for the alert", async () => {
    expect(await call("PATCH", "/api/catalog/products/p1")).toMatchObject({ role: "MEMBER" });
    expect(note).toHaveBeenCalledTimes(1);
    await call("GET", "/api/catalog/products/p1");
    expect(note).toHaveBeenCalledTimes(1);
  });

  it("keeps the technical settings for owners and admins", async () => {
    const refused = await requireWorkspace(new NextRequest("http://localhost:3000/api/facebook/pages", { method: "POST" }), "ADMIN");
    expect((refused as Response).status).toBe(403);
    expect(note).not.toHaveBeenCalled();
  });

  it("notes nothing for an admin, and still refuses every change of the read-only client", async () => {
    state.role = "ADMIN";
    await call("PATCH", "/api/catalog/products/p1");
    state.role = "VIEWER";
    expect(((await call("PATCH", "/api/catalog/products/p1")) as Response).status).toBe(403);
    expect(note).not.toHaveBeenCalled();
  });
});

describe("what the alert says", () => {
  it("names the product and the campaign, and leaves replies to customers out", async () => {
    db.product.findFirst.mockResolvedValue({ code: "ND-08", name: "ورق جدران" });
    db.facebookCampaign.findFirst.mockResolvedValue({ name: "عرض الصيف" });
    db.productMedia.findFirst.mockResolvedValue({ productId: "p1" });
    expect(await describeChange("ws_a", "PATCH", "/api/catalog/products/p1")).toBe("بدّل المنتوج «ND-08 ورق جدران»");
    expect(await describeChange("ws_a", "DELETE", "/api/catalog/products/p1")).toBe("مسح المنتوج «ND-08 ورق جدران»");
    expect(await describeChange("ws_a", "POST", "/api/catalog/products/p1/media")).toBe("بدّل الصور والفيديوهات تاع المنتوج «ND-08 ورق جدران»");
    expect(await describeChange("ws_a", "PATCH", "/api/catalog/media/m1")).toBe("بدّل الصور والفيديوهات تاع المنتوج «ND-08 ورق جدران»");
    expect(db.product.findFirst).toHaveBeenCalledWith({ where: { id: "p1", workspaceId: "ws_a" }, select: { name: true, code: true } });
    expect(await describeChange("ws_a", "POST", "/api/facebook/campaigns")).toBe("زاد حملة");
    expect(await describeChange("ws_a", "PATCH", "/api/facebook/campaigns/c1")).toBe("بدّل الحملة «عرض الصيف»");
    expect(await describeChange("ws_a", "PUT", "/api/voice/examples/e1")).toBe("بدّل صوت البراند");
    expect(await describeChange("ws_a", "POST", "/api/facebook/conversations/c1/messages")).toBeNull();
    expect(await describeChange("ws_a", "POST", "/api/bot/test")).toBeNull();
    // The studio's upload before saving is not a change; deleting a picture is.
    expect(await describeChange("ws_a", "POST", "/api/catalog/images")).toBeNull();
    db.productImage.findFirst.mockResolvedValue({ productId: "p1" });
    expect(await describeChange("ws_a", "DELETE", "/api/catalog/images/i1")).toBe("مسح صورة من المنتوج «ND-08 ورق جدران»");
  });

  it("lists every change, up to twenty lines", () => {
    const changes = Array.from({ length: 23 }, (_, i) => `بدّل المنتوج «ND-${i}»`);
    const { html, button } = buildChangeTelegramAlert({ brandName: "Nova-Deco", who: "Karim", changes, link: "https://amitec-reply.tech/facebook/products" });
    expect(html).toContain("Nova-Deco");
    expect(html).toContain("• بدّل المنتوج «ND-19»");
    expect(html).not.toContain("«ND-20»");
    expect(html).toContain("• +3 حوايج أخرى");
    expect(button?.url).toBe("https://amitec-reply.tech/facebook/products");
  });
});

describe("what the shop owner sees", () => {
  it("opens the shop's pages and is sent away from the settings", () => {
    for (const path of ["/facebook/inbox", "/facebook/products/p1", "/facebook/campaigns", "/facebook/knowledge", "/facebook/voice", "/facebook/delivery", "/facebook/stats"]) {
      expect(isPageOffLimits("MEMBER", path)).toBe(false);
    }
    for (const path of ["/facebook/pages", "/facebook/alerts", "/settings", "/agency", "/dashboard", "/integrations"]) {
      expect(isPageOffLimits("MEMBER", path)).toBe(true);
    }
    expect(isPageOffLimits("VIEWER", "/facebook/products")).toBe(true);
    expect(isPageOffLimits("ADMIN", "/facebook/pages")).toBe(false);
    expect(shopNavSections[0].items.map((item) => item.href)).toEqual([
      "/facebook/inbox",
      "/facebook/campaigns",
      "/facebook/products",
      "/facebook/stats",
      "/facebook/knowledge",
      "/facebook/voice",
      "/facebook/delivery",
    ]);
  });

  it("edits the shop with every role but the client", () => {
    expect(["OWNER", "ADMIN", "MEMBER"].every(canEditShop)).toBe(true);
    expect(canEditShop("VIEWER")).toBe(false);
    expect(canEditShop(null)).toBe(false);
  });
});
