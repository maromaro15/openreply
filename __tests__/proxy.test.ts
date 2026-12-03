import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

const open = (path: string, cookie?: string) =>
  proxy(new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined));

describe("the sign-in redirects", () => {
  it("sends a signed-in visitor of /login to the dashboard", () => {
    expect(open("/login", "authjs.session-token=x").headers.get("location")).toBe("http://localhost/dashboard");
  });

  it("shows /login when the dashboard found no session behind the cookie, instead of sending back for ever", () => {
    expect(open("/login?expired=1", "authjs.session-token=dead").headers.get("location")).toBeNull();
  });

  it("asks a visitor with no cookie to sign in", () => {
    expect(open("/dashboard").headers.get("location")).toBe("http://localhost/login?callbackUrl=%2Fdashboard");
  });
});
