import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** "Continue with Google" joins the owner's account only with an address Google verified. */
// NextAuth() itself cannot load under vitest (next/server); the config is what is tested.
vi.mock("next-auth", () => ({ default: () => ({ handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }) }));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/workspace", () => ({ ensureWorkspaceForUser: vi.fn(), getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/agency/active-workspace", () => ({ findSelectedMembership: vi.fn() }));
vi.mock("@/lib/agency/sign-in", () => ({ isInvitedToAWorkspace: async () => false }));

async function loadAuth(keys: boolean) {
  vi.resetModules();
  vi.stubEnv("AUTH_GOOGLE_ID", keys ? "id" : "");
  vi.stubEnv("AUTH_GOOGLE_SECRET", keys ? "secret" : "");
  return import("../lib/auth");
}

type SignInArgs = Parameters<NonNullable<Awaited<ReturnType<typeof loadAuth>>["authConfig"]["callbacks"]["signIn"]>>[0];
const attempt = (email: string, provider: string, verified?: boolean) =>
  ({ user: { email }, account: { provider }, profile: verified === undefined ? undefined : { email_verified: verified } }) as unknown as SignInArgs;

beforeEach(() => vi.stubEnv("ALLOWED_EMAILS", "owner@example.com"));
afterEach(() => vi.unstubAllEnvs());

describe("Google sign-in", () => {
  it("is offered only once both keys are set", async () => {
    expect((await loadAuth(false)).GOOGLE_SIGN_IN).toBe(false);
    const auth = await loadAuth(true);
    expect(auth.GOOGLE_SIGN_IN).toBe(true);
    expect(auth.authConfig.providers.map((p) => (p as { id: string }).id)).toContain("google");
  });

  it("lets in a verified, allowed address and nothing else", async () => {
    const signIn = (await loadAuth(true)).authConfig.callbacks.signIn;
    expect(await signIn(attempt("owner@example.com", "google", true))).toBe(true);
    expect(await signIn(attempt("owner@example.com", "google", false))).toBe(false);
    expect(await signIn(attempt("owner@example.com", "google"))).toBe(false);
    expect(await signIn(attempt("other@example.com", "google", true))).toBe(false);
  });

  it("leaves the magic link as it was", async () => {
    const signIn = (await loadAuth(true)).authConfig.callbacks.signIn;
    expect(await signIn(attempt("owner@example.com", "resend"))).toBe(true);
    expect(await signIn(attempt("other@example.com", "resend"))).toBe(false);
  });
});
