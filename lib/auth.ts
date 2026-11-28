import NextAuth, { type NextAuthConfig } from "next-auth";
import Nodemailer from "next-auth/providers/nodemailer";
import Resend from "next-auth/providers/resend";
import Google from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/db/client";
import { ensureWorkspaceForUser, getWorkspaceMembership } from "@/lib/workspace";
import { isEmailAllowedToSignIn } from "@/lib/env";
import { findSelectedMembership } from "@/lib/agency/active-workspace";
import { isInvitedToAWorkspace } from "@/lib/agency/sign-in";

type AdapterPrismaClient = Parameters<typeof PrismaAdapter>[0];

const emailFrom = process.env.EMAIL_FROM ?? "Amitec Reply <login@example.com>";
// Setting EMAIL_SERVER switches magic links to your own SMTP server, for
// self-hosters who do not want a third-party mail service. Resend stays the
// default, so an existing deployment is unaffected.
const smtpServer = process.env.EMAIL_SERVER;

/**
 * Provider id the login form has to sign in with. It differs per transport,
 * so it is derived here rather than hardcoded at the call site.
 */
export const EMAIL_PROVIDER_ID = smtpServer ? "nodemailer" : "resend";

/** "Continue with Google" shows once its OAuth keys are in the .env. */
export const GOOGLE_SIGN_IN = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);

export const authConfig = {
  adapter: PrismaAdapter(prisma as unknown as AdapterPrismaClient),
  providers: [
    smtpServer
      ? Nodemailer({ server: smtpServer, from: emailFrom })
      : Resend({
          apiKey: process.env.RESEND_API_KEY ?? "missing-resend-api-key",
          from: emailFrom,
        }),
    ...(GOOGLE_SIGN_IN
      ? [
          Google({
            clientId: process.env.AUTH_GOOGLE_ID,
            clientSecret: process.env.AUTH_GOOGLE_SECRET,
            // Joins the account the magic link made for the same address:
            // signIn below only lets addresses Google has verified through.
            allowDangerousEmailAccountLinking: true,
          }),
        ]
      : []),
  ],
  callbacks: {
    // Runs before the magic link is sent, so a blocked address never receives
    // one, and again when the link is verified.
    async signIn({ user, account, profile }) {
      // An address Google has not verified could be anyone's.
      if (account?.provider === "google" && profile?.email_verified !== true) return false;
      if (isEmailAllowedToSignIn(user?.email)) return true;
      // With ALLOWED_EMAILS set, people a workspace owner or admin invited
      // can still sign in, so brand teams need no .env change.
      return isInvitedToAWorkspace(user?.email);
    },
    async session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
      }
      return session;
    },
  },
  events: {
    async createUser({ user }) {
      if (user.id) {
        await ensureWorkspaceForUser(user.id, user.email);
      }
    },
  },
  pages: {
    signIn: "/login",
    verifyRequest: "/verify-request",
  },
  session: {
    strategy: "database",
  },
  trustHost: true,
  secret: process.env.NEXTAUTH_SECRET,
} satisfies NextAuthConfig;

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);

export async function getCurrentUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

export async function getCurrentWorkspaceId(): Promise<string | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  // The brand picked in the workspace switcher, when the user belongs to it.
  // A brand owner (VIEWER) gets nothing here: the routes that use it (Instagram, DM logs,
  // automations, diagnostics) are the team's. Their inbox and statistics go through
  // requireWorkspace (lib/agency/http.ts), which lets them read those alone.
  const selected = await findSelectedMembership(userId);
  if (selected) return selected.role === "VIEWER" ? null : selected.workspaceId;

  const membership = await getWorkspaceMembership(userId);
  if (membership) return membership.role === "VIEWER" ? null : membership.workspace.id;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });

  const createdWorkspace = await ensureWorkspaceForUser(userId, user?.email);
  return createdWorkspace.id;
}
